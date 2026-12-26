import assert from "node:assert/strict";
import fs from "node:fs";
import jsonata from "jsonata";
import { RPI_COOLING } from "./raspberry-pi-cooling-policy.mjs";

const flows = JSON.parse(fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"));
const packageYaml = fs.readFileSync(
  new URL("../../homeassistant/packages/raspberry_pi_system_health.yaml", import.meta.url),
  "utf8",
);
const byId = new Map(flows.map((item) => [item.id, item]));

assert.equal(byId.size, flows.length, "flows.json contem IDs duplicados");

function get(id, type) {
  const value = byId.get(id);
  assert(value, `node ausente: ${id}`);
  if (type) assert.equal(value.type, type, `${id} deveria ser ${type}`);
  return value;
}

function logicalTargets(id, seen = new Set()) {
  assert.ok(!seen.has(id), `ciclo de links: ${id}`);
  const item = get(id);
  if (!["link in", "link out"].includes(item.type)) return [id];
  const next = new Set([...seen, id]);
  return (item.type === "link out" ? item.links : item.wires.flat())
    .flatMap((target) => logicalTargets(target, next));
}

function memoryFlow(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get: (key) => values.get(key),
    set: (key, value) => values.set(key, value),
  };
}

function run(id, msg, flow = memoryFlow()) {
  const item = get(id, "function");
  const events = { warnings: [], statuses: [] };
  const runtimeNode = {
    warn: (value) => events.warnings.push(value),
    error: () => {},
    status: (value) => events.statuses.push(value),
  };
  const execute = new Function("msg", "flow", "node", item.func);
  return { result: execute(msg, flow, runtimeNode), flow, events };
}

function assertAction(id, action, entityId, data = undefined) {
  const value = get(id, "api-call-service");
  assert.equal(value.action, action);
  assert.deepEqual(value.entityId, entityId ? [entityId] : []);
  if (data !== undefined) {
    assert.equal(value.dataType, "json");
    assert.deepEqual(JSON.parse(value.data), data);
  }
}

function assertVirtualRoute(sourceId, outputIndex, outputId, inputId, targetId) {
  assert.deepEqual(get(sourceId).wires[outputIndex], [outputId]);
  assert.deepEqual(get(outputId, "link out").links, [inputId]);
  assert(get(inputId, "link in").links.includes(outputId));
  assert.deepEqual(get(inputId).wires[0], [targetId]);
}

function climate(state, temperature = 23, fanMode = "auto") {
  return { state, attributes: { temperature, fan_mode: fanMode } };
}

// Todo function node precisa compilar com a assinatura real do runtime.
for (const item of flows.filter((candidate) => candidate.type === "function")) {
  new Function("msg", "flow", "node", item.func);
}

// Todo wire aponta para um node existente; grupos enumeram exatamente nodes da aba.
for (const item of flows) {
  for (const output of item.wires ?? []) {
    for (const target of output) assert(byId.has(target), `${item.id} aponta para ${target} ausente`);
  }
}
for (const groupId of [
  "c8f8e5b532232a4f",
  "5ae977feca8f9b01",
  "4afb66a093b1940d",
  "f79ed8df25162bcf",
]) {
  const group = get(groupId, "group");
  for (const memberId of group.nodes) assert.equal(get(memberId).g, groupId);
  assert(group.w <= 5000, `${groupId} excede a largura organizada do canvas`);
}
for (const item of flows.filter(
  (candidate) => candidate.z === "456b32bd5d59b0d6" && candidate.type !== "group",
)) {
  assert(item.g, `${item.id} precisa pertencer a um grupo da aba`);
  assert(get(item.g, "group").nodes.includes(item.id), `${item.id} ausente do grupo ${item.g}`);
}

assert.equal(get("456b32bd5d59b0d6", "tab").label, "resfriamento_raspberry_pi");
{
  // The canvas description states the rule in force, generated from the policy (it kept 81,9 °C / 70 °C once).
  const info = get("456b32bd5d59b0d6", "tab").info;
  const c = (value) => String(value).replace(".", ",");
  assert.match(info, new RegExp(`Inicia após ${RPI_COOLING.startForMinutes} minutos acima de ${c(RPI_COOLING.startAboveCelsius)} °C; inicia também quando o firmware registra limite térmico ou em pico acima de ${c(RPI_COOLING.peakAboveCelsius)} °C;`));
  assert.match(info, new RegExp(`encerra após ${RPI_COOLING.stopForMinutes} minutos abaixo de ${c(RPI_COOLING.stopBelowCelsius)} °C;`));
  assert.equal((info.match(/[0-9]+(?:,[0-9]+)? °C/g) ?? []).length, 3, "a descrição da aba cita só os três limites da política");
}
assert.deepEqual(get("482e20c891bc1dd8").wires[0].flatMap((id) => logicalTargets(id)), ["54b8e92dac5342a4"]);
assert.deepEqual(get("0547960da622f030").wires[0], ["3fbbfda5d4519a8a"]);

// Os thresholds vêm só de raspberry-pi-cooling-policy.mjs: início antes do aviso do Home Assistant,
// restauração bem abaixo dele (histerese). O aviso e o crítico reais são lidos do pacote do HA.
const haHealth = fs.readFileSync(new URL("../../homeassistant/packages/raspberry_pi_system_health.yaml", import.meta.url), "utf8");
const haThreshold = (name) => Number(new RegExp(`name: Raspberry Pi Temperature ${name}[\\s\\S]*?float\\(0\\) >= ([0-9.]+)`).exec(haHealth)?.[1]);
assert.equal(haThreshold("Warning"), RPI_COOLING.alertWarningCelsius);
assert.equal(haThreshold("Critical"), RPI_COOLING.alertCriticalCelsius);
// O painel Sistema observa o plano pelo Home Assistant (sensor.raspberry_pi_emergency_cooling_status);
// a regra que ele usa precisa ser a mesma desta política.
{
  const macros = fs.readFileSync(new URL("../../homeassistant/custom_templates/raspberry_health.jinja", import.meta.url), "utf8");
  const literal = /macro emergency_cooling_policy\(\) -%}\s*\{\{ (\{[^}]*\}) \| to_json \}\}/.exec(macros)?.[1];
  assert(literal, "macro emergency_cooling_policy ausente em raspberry_health.jinja");
  const watched = JSON.parse(literal.replaceAll("'", '"'));
  assert.deepEqual(
    [watched.start_above, watched.start_for_min, watched.stop_below, watched.stop_for_min],
    [RPI_COOLING.startAboveCelsius, RPI_COOLING.startForMinutes, RPI_COOLING.stopBelowCelsius, RPI_COOLING.stopForMinutes],
  );
}
assert(RPI_COOLING.startAboveCelsius < RPI_COOLING.alertWarningCelsius, "o resfriamento começa antes do aviso");
assert(RPI_COOLING.startAboveCelsius >= 66, "o início fica acima da faixa normal da CPU (99% das amostras até 65 °C)");
assert(RPI_COOLING.startAboveCelsius - RPI_COOLING.stopBelowCelsius >= RPI_COOLING.minimumHysteresisCelsius);
const hot = get("9b0dbe523189f263", "server-state-changed");
assert.deepEqual(hot.entities.entity, ["sensor.raspberry_pi_cpu_temperature"]);
assert.equal(hot.ifStateOperator, "gt");
assert.equal(hot.ifState, String(RPI_COOLING.startAboveCelsius));
assert.equal(hot.stateType, "str");
assert.equal(hot.ifStateType, "num");
assert.equal(hot.for, String(RPI_COOLING.startForMinutes));
assert.equal(hot.forUnits, "minutes");

const normal = get("213e93913539d640", "server-state-changed");
assert.equal(normal.ifStateOperator, "lt");
assert.equal(normal.stateType, "str");
assert.equal(normal.ifStateType, "num");
assert.equal(normal.ifState, String(RPI_COOLING.stopBelowCelsius));
assert.equal(normal.for, String(RPI_COOLING.stopForMinutes));
assert.equal(normal.forUnits, "minutes");
assert.equal(normal.ignoreCurrentStateUnknown, false);
assert.equal(normal.ignoreCurrentStateUnavailable, false);

// O estado bruto permanece string; somente o operando do comparador e numerico.
// Conversao via stateType/state_type=num e descontinuada no HA websocket 0.80.x.
for (const id of [
  "9b0dbe523189f263",
  "338e309762aa7a99",
  "426ce86b78602275",
  "213e93913539d640",
  "c1b98e075390aee0",
]) {
  const item = get(id);
  assert.equal(item.stateType ?? item.state_type, "str", `${id} nao deve usar state type numerico`);
}
assert.equal(get("426ce86b78602275").halt_if_type, "num");
assert.equal(get("c1b98e075390aee0").halt_if_type, "num");
assert.equal(get("426ce86b78602275").halt_if, String(RPI_COOLING.startAboveCelsius));
assert.equal(get("c1b98e075390aee0").halt_if, String(RPI_COOLING.stopBelowCelsius));
{
  // Uma única definição: nenhum limite antigo (81,9/70 °C e 72/65 °C) sobra em nó, código ou texto do tab.
  const classifier = get("566d191a914b687b", "function").func;
  assert.equal((classifier.match(new RegExp(`temperature > ${RPI_COOLING.startAboveCelsius}\\)`, "g")) ?? []).length, 1);
  assert.equal((classifier.match(new RegExp(`temperature < ${RPI_COOLING.stopBelowCelsius}[ )]`, "g")) ?? []).length, 1);
  const tabText = JSON.stringify(flows.filter((node) => node.z === "456b32bd5d59b0d6"));
  assert.doesNotMatch(tabText, /81[.,]9|abaixo de 70 °C|< 70 °C|72 °C|65 °C/);
  assert.match(tabText, new RegExp(`abaixo de ${RPI_COOLING.stopBelowCelsius} °C por ${RPI_COOLING.stopForMinutes} minutos`));
}

// Temperaturas dos cenarios derivadas da politica: acima do inicio, logo abaixo da restauracao,
// bem abaixo dela e na faixa intermediaria (histerese), onde nada muda.
const HOT = RPI_COOLING.startAboveCelsius + 0.1;
const JUST_COLD = RPI_COOLING.stopBelowCelsius - 0.1;
const COLD = RPI_COOLING.stopBelowCelsius - 1;
const MIDDLE = (RPI_COOLING.startAboveCelsius + RPI_COOLING.stopBelowCelsius) / 2;

// O comportamento completo (posse, tentativas, tempo mínimo, devolução e restart) roda em
// test-raspberry-pi-cooling-scenarios.mjs, com os nós reais; aqui ficam os contratos dos nós.
await import("./test-raspberry-pi-cooling-scenarios.mjs");
{
  const startup = (cpu_temperature, cooling_owner) => run("566d191a914b687b", { cpu_temperature, cooling_owner }).result;
  for (const owner of ["off", "on"]) assert.equal(startup(HOT, owner)[0].start_source, "startup_reconciliation");
  assert.equal(startup(JUST_COLD, "on")[1].operation, "stop");
  for (const [cpu, owner] of [[MIDDLE, "on"], [MIDDLE, "off"], [COLD, "off"], [RPI_COOLING.startAboveCelsius, "off"],
    [RPI_COOLING.stopBelowCelsius, "on"]]) assert.equal(startup(cpu, owner), null);
  assert(startup("unavailable", "on")[2].failure_reason);
  assert(startup(COLD, "unavailable")[2].failure_reason);
}
const startupTimer = get("a35f9d7d54ac6026", "trigger");
assert.equal(startupTimer.duration, "10");
assert.equal(startupTimer.units, "min");
assertVirtualRoute(
  normal.id,
  1,
  "rpi_layout_cancel_timer_out",
  "rpi_layout_cancel_timer_in",
  "29b85bea56c558c5",
);
assertVirtualRoute(
  startupTimer.id,
  0,
  "rpi_layout_startup_timer_out",
  "rpi_layout_startup_timer_in",
  "c1b98e075390aee0",
);

// A posse é registrada depois de guardar o estado anterior e antes do primeiro comando.
for (const [from, to] of [
  ["26d9d7195ce14910", "a6f0fa154aac7b84"], ["a6f0fa154aac7b84", "8c3d9e9163059731"], ["8c3d9e9163059731", "2e77d30f5abbb9e8"],
  ["2e77d30f5abbb9e8", "cc598d0965e30fe5"], ["cc598d0965e30fe5", "a32c4cc997cdaee0"], ["a32c4cc997cdaee0", "47cae39680ac8969"],
  ["47cae39680ac8969", "c57195edaf731fea"], ["c57195edaf731fea", "303ec8403542617c"], ["303ec8403542617c", "bed05acc4339b69c"],
  ["bed05acc4339b69c", "0cca7636547bd45c"],
]) assert.deepEqual(get(from).wires[0].flatMap((id) => logicalTargets(id)), [to]);
assertAction(
  "a6f0fa154aac7b84",
  "input_boolean.turn_on",
  "input_boolean.raspberry_pi_emergency_cooling",
);
assertAction(
  "2e77d30f5abbb9e8",
  "climate.set_hvac_mode",
  "climate.ar_condicionado_escritorio",
  { hvac_mode: "cool" },
);
assertAction(
  "cc598d0965e30fe5",
  "climate.set_temperature",
  "climate.ar_condicionado_escritorio",
  { temperature: 16, hvac_mode: "cool" },
);
assertAction(
  "a32c4cc997cdaee0",
  "climate.set_fan_mode",
  "climate.ar_condicionado_escritorio",
  { fan_mode: "high" },
);
{
  const confirmed = run("303ec8403542617c", {
    controlled_climate_state: "cool",
    controlled_climate_entity: climate("cool", 16, "high"),
  }).result;
  assert(confirmed[0]);
  assert.equal(confirmed[1], null);
}
for (const invalid of [
  climate("unavailable", 16, "high"),
  climate("cool", 23, "high"),
  climate("cool", 16, "auto"),
]) {
  const failed = run("303ec8403542617c", {
    controlled_climate_state: invalid.state,
    controlled_climate_entity: invalid,
  }).result;
  assert.equal(failed[0], null);
  assert.match(failed[1].failure_reason, /não confirmou/);
}

for (const retryId of ["2715a6cbdf6f5683", "7a46b455ab19f6f1", "b69a6887788d1c54"]) {
  const retry = get(retryId, "delay");
  assert.equal(retry.timeout, "60");
  assert.equal(retry.timeoutUnits, "seconds");
}
assert.deepEqual(get("2715a6cbdf6f5683").wires[0], ["426ce86b78602275"]);
assertVirtualRoute(
  "426ce86b78602275",
  0,
  "rpi_layout_hot_retry_out",
  "rpi_layout_hot_retry_in",
  "4a38415ec9862e2e",
);

// Encerramento: helper off bloqueia o caminho destrutivo por wiring.
assert.deepEqual(get("8a59f82d6ce4aadf").wires, [["6162b449cc4a318b"], ["rpi_thermal_owner_unread"]]);
assert.deepEqual(get("rpi_thermal_owner_unread", "switch").rules, [{ t: "neq", v: "off", vt: "str" }]);
assertAction("58fc2938de8879ce", "climate.turn_off", "climate.ar_condicionado_escritorio");
assert.equal(get("54e8149a2939446d").dataType, "jsonata");
assert.equal(get("abef0869bb9f8954").dataType, "jsonata");
assert.equal(get("94cf8f23337b9e97").dataType, "jsonata");
// Antes de desligar, um ar que estava desligado recupera ajuste e ventilação; todo caminho passa pela confirmação.
assertVirtualRoute("3fbbfda5d4519a8a", 0, "rpi_layout_restore_off_wait_out", "rpi_layout_restore_wait_in", "rpi_restore_was_off");
assertVirtualRoute("9db243616c0d9256", 1, "rpi_layout_restore_fan_wait_out", "rpi_layout_restore_wait_in", "rpi_restore_was_off");
assert.deepEqual(get("94cf8f23337b9e97").wires[0], ["rpi_restore_was_off"]);
assert.deepEqual(get("rpi_restore_was_off", "switch").wires, [["58fc2938de8879ce"], ["d4a1580cc965ba33"]]);
assert.deepEqual(get("58fc2938de8879ce").wires, [["d4a1580cc965ba33"]]);
assert.equal(get("d4a1580cc965ba33", "delay").timeout, "5");
assert.deepEqual(get("ff9a68d5d76c1aab").wires[0].flatMap((id) => logicalTargets(id)), ["b9a3beb0d37aad9a"]);
assertVirtualRoute(
  "ff9a68d5d76c1aab",
  1,
  "rpi_layout_restore_validation_failure_out",
  "rpi_layout_restore_failure_in",
  "3653df579248c807",
);
{
  const restoredOff = run("ff9a68d5d76c1aab", {
    restore: { state: "off", temperature: 24, fan_mode: "auto" },
    restored_climate_state: "off",
    restored_climate_entity: climate("off", 16, "high"),
  }).result;
  assert(restoredOff[0]);
  assert.equal(restoredOff[1], null);
}
{
  const restoredOn = run("ff9a68d5d76c1aab", {
    restore: { state: "cool", temperature: 23, fan_mode: "auto" },
    restored_climate_state: "cool",
    restored_climate_entity: climate("cool", 23, "auto"),
  }).result;
  assert(restoredOn[0]);
  assert.equal(restoredOn[1], null);
}
for (const restored of [
  { expectedState: "off", actualState: "cool", entity: climate("cool", 16, "high") },
  { expectedState: "cool", actualState: "cool", entity: climate("cool", 22, "auto") },
  { expectedState: "cool", actualState: "cool", entity: climate("cool", 23, "high") },
  { expectedState: "cool", actualState: "unavailable", entity: climate("unavailable") },
]) {
  const failed = run("ff9a68d5d76c1aab", {
    restore: { state: restored.expectedState, temperature: 23, fan_mode: "auto" },
    restored_climate_state: restored.actualState,
    restored_climate_entity: restored.entity,
  }).result;
  assert.equal(failed[0], null);
  assert(failed[1]);
}
assertAction(
  "b9a3beb0d37aad9a",
  "input_boolean.turn_off",
  "input_boolean.raspberry_pi_emergency_cooling",
);

assert.deepEqual(get("b69a6887788d1c54").wires[0], ["c1b98e075390aee0"]);

// Observabilidade usa IDs estaveis, evitando acumulo; catches cobrem chamadas criticas.
const notificationRules = (id) => get(id, "change").rules.map((rule) => String(rule.to ?? "")).join("\n");
assert.match(notificationRules("349bc099633fee5d"), /raspberry_pi_emergency_cooling/);
const startMobileNotification = get("rpi_emergency_cooling_push_primary", "change");
assert.match(notificationRules(startMobileNotification.id), /"recipients":\["resident_primary"\]/);
assert.match(notificationRules(startMobileNotification.id), /"profile":"simple"/);
assert.match(notificationRules(startMobileNotification.id), /cooling_notice\.title/);
assert.deepEqual(get("rpi_emergency_cooling_push_primary__hub_call", "link call").links, ["notification_hub_mobile_in"]);
assert.equal(byId.has("rpi_emergency_cooling_alexa_primary"), false);
assert.equal(byId.has("rpi_emergency_cooling_alexa_primary__hub_call"), false);
assert.deepEqual(get("adb240fe59ad2ae7", "link in").wires[0], ["rpi_cooling_notice_started"]);
assert.deepEqual(get("rpi_cooling_notice_started", "change").wires[0], [
  "349bc099633fee5d",
  "rpi_emergency_cooling_push_primary",
]);
assert.deepEqual(get("fb7ee906fa3b1033", "link in").wires[0], ["rpi_cooling_notice_recovered"]);
assert.deepEqual(get("rpi_cooling_notice_recovered", "change").wires[0], ["a240a1bb42481943"]);
assert.deepEqual(get("12141375e10fc751", "link in").wires[0], ["rpi_cooling_notice_failed"]);
assert.deepEqual(get("rpi_cooling_notice_failed", "change").wires[0], ["ab4f85af1ed94f86"]);
const coolingNotice = (kind, facts) => jsonata(get(`rpi_cooling_notice_${kind}`, "change").rules[0].to).evaluate(facts);
const started = await coolingNotice("started", { start_source: "temperature_threshold", trigger_temperature: 74 });
assert.equal(started.title, "Raspberry Pi: resfriamento de emergência");
assert.equal(started.severity, "critical");
assert.match(started.message, /A CPU chegou a 74 °C/);
assert.match(started.message, /O que fazer:/);
assert.match(started.translations.en.message, /What to do:/);
for (const [source, pt, en] of [
  ["temperature_threshold", "temperatura sustentada", "temperature threshold"],
  ["temperature_peak", "pico de temperatura", "temperature peak"],
  ["firmware_thermal_limit", "limite térmico do firmware", "firmware thermal limit"],
  ["startup_reconciliation", "conferência na inicialização", "startup check"],
  ["outra_origem", "outra_origem", "outra_origem"],
]) {
  const text = await coolingNotice("started", { start_source: source, trigger_temperature: 61.5 });
  assert(text.message.includes(`Origem: ${pt}.`), source);
  assert(text.translations.en.message.includes(`Trigger: ${en}.`), source);
  assert.equal(text.message.includes("O firmware registrou limite térmico. A CPU está em 61.5 °C"), source === "firmware_thermal_limit");
}
assert.match(started.translations.en.message, new RegExp(`below ${RPI_COOLING.stopBelowCelsius} °C for ${RPI_COOLING.stopForMinutes} minutes`));
const recovered = await coolingNotice("recovered", {
  stop_source: "temperature_window", trigger_temperature: 61, restore: { state: "cool", temperature: 23, fan_mode: "auto" }, restore_fallback: true,
});
assert.equal(recovered.severity, "resolved");
assert.match(recovered.translations.en.message, /was left on\. What to do:/);
const failed = await coolingNotice("failed", {
  failure_operation: "stop", failure_reason: "climate indisponível durante encerramento",
  trigger_temperature: 64, attempt: 3, cooling_owner: "on",
});
assert.equal(failed.severity, "critical");
assert.match(failed.translations.en.message, /restore the previous settings after 3 attempt\(s\)/);
assert.match(failed.translations.en.message, /air conditioner was unavailable when cooling stopped/);
assert.match(notificationRules("ab4f85af1ed94f86"), /raspberry_pi_emergency_cooling_failure/);
// A resolved emergency leaves no persistent notification: the recovery is a push.
assert.match(notificationRules("a240a1bb42481943"), /"recipients":\["resident_primary"\]/);
assert.doesNotMatch(notificationRules("a240a1bb42481943"), /"operation":"create"/);
assert.deepEqual(get("a240a1bb42481943__hub_call", "link call").links, ["notification_hub_mobile_in"]);
assert.match(notificationRules("4b48bc3c0c58d87c"), /raspberry_pi_emergency_cooling_recovered/);
assert.deepEqual(get("bed05acc4339b69c").wires[2], ["048e2325e2e65944"]);
assert.deepEqual(get("0cca7636547bd45c").wires, [
  ["rpi_layout_finalize_started_out", "rpi_thermal_hold_out"],
  ["rpi_layout_finalize_failure_clear_out"],
  ["rpi_layout_finalize_recovery_clear_out"],
]);
for (const [newId, originalId] of [
  ["rpi_layout_finalize_started_out", "aa1a0d2a4b3dfd43"],
  ["rpi_layout_finalize_failure_clear_out", "b826f528fd92e2bd"],
  ["rpi_layout_finalize_recovery_clear_out", "048e2325e2e65944"],
]) assert.deepEqual(get(newId).links, get(originalId).links);
assert.deepEqual(get("566d191a914b687b").wires[0], ["rpi_layout_classifier_ownership_out"]);
assert.deepEqual(get("80a75ea8907407b3").wires[0], ["rpi_layout_cancel_restore_out"]);
assert.equal(get("rpi_layout_hot_retry_in").links.includes("rpi_layout_classifier_ownership_out"), true);
assert.equal(get("rpi_layout_stop_prepare_in").links.includes("rpi_layout_cancel_restore_out"), true);
const startCatch = new Set(get("4e460c1a9e688d48", "catch").scope);
for (const id of [
  "54b8e92dac5342a4",
  "26d9d7195ce14910",
  "2e77d30f5abbb9e8",
  "cc598d0965e30fe5",
  "a32c4cc997cdaee0",
  "c57195edaf731fea",
  "a6f0fa154aac7b84",
]) assert(startCatch.has(id), `${id} precisa estar no catch de inicio`);
const stopCatch = new Set(get("ff69bc148fd602ce", "catch").scope);
for (const id of [
  "0547960da622f030",
  "58fc2938de8879ce",
  "54e8149a2939446d",
  "abef0869bb9f8954",
  "94cf8f23337b9e97",
  "feff1e28b5cf244b",
  "b9a3beb0d37aad9a",
]) assert(stopCatch.has(id), `${id} precisa estar no catch de saida`);

// O pacote mantem ownership e snapshot persistentes, sem automacoes HA duplicadas. Desde 11/12/2026 ele
// so le a disponibilidade do ar para o painel (status do plano); nenhuma acao do HA toca o equipamento.
assert.match(packageYaml, /raspberry_pi_emergency_cooling:/);
assert.match(packageYaml, /raspberry_pi_emergency_cooling_previous_climate:/);
assert.doesNotMatch(packageYaml, /id: raspberry_pi_emergency_cooling_(?:start|stop)/);
assert.doesNotMatch(packageYaml, /action: climate\.|service: climate\./);
assert.deepEqual(
  packageYaml.match(/[^\n]*climate\.ar_condicionado_escritorio[^\n]*/g).map((line) => line.trim()),
  [
    "{%- elif owner != 'off' or states('climate.ar_condicionado_escritorio') in ['unknown', 'unavailable']",
    "{%- set ac = states('climate.ar_condicionado_escritorio') -%}",
  ],
);

// 24/12/2026: o firmware registrou limite térmico sem nenhuma amostra acima de 70 °C. A flag nova ou ativa
// e o pico iniciam o mesmo caminho de ownership, com tempo mínimo ligado.
{
  const flags = get("rpi_thermal_flags", "server-state-changed");
  assert.deepEqual(flags.entities.entity, ["sensor.raspberry_pi_throttled_hex"]);
  assert.equal(flags.ifState, "");
  assert.equal(flags.outputInitially, true, "um limite ativo no deploy ou restart também age");
  assert.equal(flags.outputOnlyOnStateChange, true, "a coleta por minuto não repete tentativas");
  assert(flags.outputProperties.some((item) => item.property === "trigger_temperature" && item.valueType === "jsonata"));
  assert.deepEqual(flags.wires, [["rpi_thermal_flags_decide"]]);
  const peak = get("rpi_thermal_peak", "server-state-changed");
  assert.deepEqual(peak.entities.entity, ["sensor.raspberry_pi_cpu_temperature"]);
  assert.deepEqual([peak.ifStateOperator, peak.ifState, peak.for, peak.forUnits],
    ["gt", String(RPI_COOLING.peakAboveCelsius), String(RPI_COOLING.peakForSeconds), "seconds"]);
  assert(RPI_COOLING.peakAboveCelsius <= RPI_COOLING.alertWarningCelsius);
  assert.deepEqual(peak.wires, [["rpi_thermal_peak_prepare"], []]);
  const prepared = Object.fromEntries(get("rpi_thermal_peak_prepare", "change").rules.map((rule) => [rule.p, rule.to]));
  assert.deepEqual([prepared.operation, prepared.start_source, prepared.start_committed], ["start", "temperature_peak", "true"]);
  for (const source of ["rpi_thermal_peak_prepare", "rpi_thermal_flags_decide"]) {
    assert.deepEqual(get(source).wires[0].flatMap((id) => logicalTargets(id)), ["4a38415ec9862e2e"]);
  }

  const reading = (payload, old = payload, seen = null) => ({ payload, trigger_temperature: "61.5",
    data: { old_state: { state: old }, new_state: { attributes: { event_first_seen_at: seen ?? "None" } } } });
  const decide = (flow, payload, old, seen) => run("rpi_thermal_flags_decide", reading(payload, old, seen), flow).result;
  const stored = (flags, seenAt = null) => memoryFlow({ rpi_thermal_flags_last: { flags, seenAt } });
  // O caso real: 0x0 -> 0x80000 com a CPU já em queda.
  const flow = memoryFlow();
  assert.equal(decide(flow, "0x0"), null);
  const start = decide(flow, "0x80000", "0x0");
  assert.deepEqual([start.operation, start.start_source, start.start_committed, start.trigger_temperature, start.attempt],
    ["start", "firmware_thermal_limit", true, 61.5, 1]);
  assert.equal(decide(flow, "0x80000"), null, "a flag aderente não repete o acionamento");
  assert.equal(decide(flow, "not_supported", "0x80000"), null);
  assert.equal(decide(flow, "0x80000", "not_supported"), null, "a volta da leitura não é um limite novo");
  assert(decide(flow, "0x80008", "0x80000"), "limite ativo age mesmo com o registro antigo");
  assert.equal(decide(flow, "0x80000", "0x80008"), null);
  assert(decide(flow, "0xC0000", "0x80000"), "throttling novo sem subtensão é térmico");
  assert.equal(decide(memoryFlow(), "0x80000"), null, "sem leitura anterior, só o limite ativo age");
  assert(decide(memoryFlow(), "0x80008"), "limite ativo age já na primeira leitura");
  assert(decide(memoryFlow(), "0x80000", "0x0"), "a leitura anterior do evento serve de base");
  assert.equal(decide(stored(0), "0x10000"), null, "subtensão não liga o ar");
  assert.equal(decide(stored(0), "0x50005"), null, "throttling por subtensão não liga o ar");
  assert(decide(stored(0), "0xD000D"), "subtensão não esconde o limite térmico");
  assert(decide(stored(0x80000), "0x40004"), "novo boot com throttling ativo");
  // Mesmo registro: um boot novo (visto mais tarde) age; o mesmo boot e um restart do Node-RED, não.
  const seen = "2026-12-24T10:29:08+00:00";
  assert(decide(stored(0x80000, Date.parse(seen)), "0x80000", undefined, "2026-12-25T08:00:00+00:00"));
  assert.equal(decide(stored(0x80000, Date.parse(seen)), "0x80000", undefined, seen), null);
  assert.equal(decide(stored(0x80000), "0x80000", undefined, seen), null);
  assert(decide(stored(0xC0000, Date.parse(seen)), "0x80000"), "bit que sumiu indica boot novo");
  const unread = run("rpi_thermal_flags_decide", { ...reading("0x80000", "0x0"), trigger_temperature: "unavailable" }).result;
  assert.equal(unread.trigger_temperature, null);
  for (const trigger_temperature of [null, "unavailable"]) {
    const text = await coolingNotice("started", { start_source: "firmware_thermal_limit", trigger_temperature });
    assert.match(text.message, /^O firmware registrou limite térmico\. O ar-condicionado/);
    assert.match(text.translations.en.message, /^The firmware recorded a thermal limit\. The office/);
  }

  assert.deepEqual(get("426ce86b78602275").wires, [["rpi_layout_hot_retry_out"], ["rpi_thermal_retry_check"]]);
  assert.equal(get("a35f9d7d54ac6026").extend, true, "um limite novo renova o tempo mínimo");
  const startLock = get("482e20c891bc1dd8");
  assert.match(startLock.initialize, /flow\.set\("rpi_emergency_cooling_operation", null\)/);

  // Tempo mínimo: só origens de limite térmico, com a janela de encerramento garantida.
  assert.deepEqual(logicalTargets("rpi_thermal_hold_out"), ["rpi_thermal_hold_check"]);
  assert.deepEqual(get("rpi_thermal_hold_check", "switch").rules, [{ t: "true" }]);
  const hold = get("rpi_thermal_hold_prepare", "change").rules;
  const until = hold.find((rule) => rule.pt === "flow");
  assert.equal(until.p, "rpi_emergency_cooling_hold_until");
  const before = Date.now();
  const value = await jsonata(until.to).evaluate({});
  assert(value >= before + RPI_COOLING.stopForMinutes * 60000 && value <= Date.now() + RPI_COOLING.stopForMinutes * 60000);
  assert.equal(hold.find((rule) => rule.p === "stop_source").to, "thermal_limit_window");
  assert.equal(hold.find((rule) => rule.p === "operation").to, "stop");
  for (const p of ["failure_reason", "error", "previous_climate"]) assert(hold.some((rule) => rule.t === "delete" && rule.p === p), p);
  const cancelled = await coolingNotice("recovered", { stop_source: "start_cancelled", trigger_temperature: 60, restore: { state: "off" } });
  assert.match(cancelled.message, /^A CPU esfriou antes de o resfriamento ser confirmado/);
  assert.match(cancelled.translations.en.message, /^The CPU cooled down before/);
  for (const [facts, pt, en] of [
    [{ left_off: true }, /desligado por alguém/, /Someone turned/],
    [{ release_partial: true }, /pode ter ficado ligado\. O que fazer:/, /may still be on\. What to do:/],
    [{ release_partial: true, restore: { state: "dry", temperature: 24, fan_mode: "low" } }, /não confirmou todos.*O que fazer:/, /did not confirm all.*What to do:/],
  ]) for (const trigger_temperature of [58, null]) {
    const text = await coolingNotice("recovered", { stop_source: "temperature_window", trigger_temperature, restore: { state: "off" }, ...facts });
    assert.match(text.message, pt);
    assert.match(text.translations.en.message, en);
    assert.equal(/58 °C/.test(text.message), trigger_temperature === 58);
  }
  const unreadFailure = await coolingNotice("failed", { failure_operation: "start", failure_reason: "x", attempt: 3, cooling_owner: "on", trigger_temperature: "unavailable" });
  assert.doesNotMatch(unreadFailure.message + unreadFailure.translations.en.message, /unavailable °C/);
  const released = await coolingNotice("recovered", { stop_source: "thermal_limit_window", trigger_temperature: 58, restore: { state: "off" } });
  assert.match(released.message, /Agora está em 58 °C\./);
  assert.doesNotMatch(released.message + released.translations.en.message, /Origem|Trigger/); // phone only: must fit in 240 characters
  assert.deepEqual(logicalTargets("rpi_thermal_window_out"), ["a35f9d7d54ac6026"]);
  const holding = () => memoryFlow({ rpi_emergency_cooling_hold_until: Date.now() + 60000 });
  for (const stop_source of ["temperature_window", "thermal_limit_window"]) {
    assert.equal(run("6162b449cc4a318b", { stop_source }, holding()).result, null);
  }
  assert(run("6162b449cc4a318b", { stop_source: "temperature_window" }, memoryFlow({ rpi_emergency_cooling_hold_until: Date.now() - 1 })).result);
}

console.log("Raspberry Pi emergency cooling behavior: OK");
