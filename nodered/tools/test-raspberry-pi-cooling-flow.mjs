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
  assert.match(info, new RegExp(`Inicia após ${RPI_COOLING.startForMinutes} minutos acima de ${c(RPI_COOLING.startAboveCelsius)} °C;`));
  assert.match(info, new RegExp(`encerra após ${RPI_COOLING.stopForMinutes} minutos abaixo de ${c(RPI_COOLING.stopBelowCelsius)} °C;`));
  assert.equal((info.match(/[0-9]+(?:,[0-9]+)? °C/g) ?? []).length, 2, "a descrição da aba cita só os dois limites da política");
}
assert.deepEqual(get("482e20c891bc1dd8").wires[0].flatMap((id) => logicalTargets(id)), ["54b8e92dac5342a4"]);
assert.deepEqual(get("0547960da622f030").wires[0], ["3fbbfda5d4519a8a"]);

// Os thresholds vêm só de raspberry-pi-cooling-policy.mjs: início perto do aviso do Home Assistant,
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
assert(RPI_COOLING.alertWarningCelsius - RPI_COOLING.startAboveCelsius <= 5, "o resfriamento começa perto do aviso");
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
  // Uma única definição: nenhum limite antigo (81,9/70 °C) sobra em nó, código ou texto do tab.
  const classifier = get("566d191a914b687b", "function").func;
  assert.equal((classifier.match(new RegExp(`temperature > ${RPI_COOLING.startAboveCelsius}\\)`, "g")) ?? []).length, 1);
  assert.equal((classifier.match(new RegExp(`temperature < ${RPI_COOLING.stopBelowCelsius}[ )]`, "g")) ?? []).length, 2);
  const tabText = JSON.stringify(flows.filter((node) => node.z === "456b32bd5d59b0d6"));
  assert.doesNotMatch(tabText, /81[.,]9|abaixo de 70 °C|< 70 °C/);
  assert.match(tabText, new RegExp(`abaixo de ${RPI_COOLING.stopBelowCelsius} °C por ${RPI_COOLING.stopForMinutes} minutos`));
}

// Temperaturas dos cenarios derivadas da politica: acima do inicio, logo abaixo da restauracao,
// bem abaixo dela e na faixa intermediaria (histerese), onde nada muda.
const HOT = RPI_COOLING.startAboveCelsius + 0.1;
const JUST_COLD = RPI_COOLING.stopBelowCelsius - 0.1;
const COLD = RPI_COOLING.stopBelowCelsius - 1;
const MIDDLE = (RPI_COOLING.startAboveCelsius + RPI_COOLING.stopBelowCelsius) / 2;

// Startup: quente inicia/reconcilia; frio com ownership retoma a janela; faixa intermediaria preserva.
for (const owner of ["off", "on"]) {
  const { result } = run("566d191a914b687b", {
    cpu_temperature: HOT,
    cooling_owner: owner,
  });
  assert(result[0]);
  assert.equal(result[0].operation, "start");
  assert.equal(result[0].start_source, "startup_reconciliation");
  assert.equal(result[1], null);
}
{
  const { result } = run("566d191a914b687b", {
    cpu_temperature: JUST_COLD,
    cooling_owner: "on",
  });
  assert.equal(result[0], null);
  assert(result[1]);
  assert.equal(result[1].operation, "stop");
}
for (const input of [
  { cpu_temperature: MIDDLE, cooling_owner: "on" },
  { cpu_temperature: MIDDLE, cooling_owner: "off" },
  { cpu_temperature: RPI_COOLING.startAboveCelsius, cooling_owner: "off" },
  { cpu_temperature: RPI_COOLING.stopBelowCelsius, cooling_owner: "on" },
]) {
  assert.equal(run("566d191a914b687b", input).result, null);
}
for (const stored_snapshot of ["", "unknown", "unavailable", "none", "null"]) {
  const { result, events } = run("566d191a914b687b", {
    cpu_temperature: COLD,
    cooling_owner: "off",
    stored_snapshot,
  });
  assert.equal(result, null);
  assert.deepEqual(events.warnings, [], `${stored_snapshot || "empty"} is a transient HA state, not corrupt JSON`);
}
{
  const { result, events } = run("566d191a914b687b", {
    cpu_temperature: COLD,
    cooling_owner: "off",
    stored_snapshot: "{malformed",
  });
  assert.equal(result, null);
  assert.equal(events.warnings.length, 1, "real malformed snapshots must remain observable");
  assert.match(events.warnings[0], /Snapshot pendente inválido/);
}
{
  const pending = { state: "cool", temperature: 23, fan_mode: "auto" };
  const flow = memoryFlow();
  const { result } = run("566d191a914b687b", {
    cpu_temperature: COLD,
    cooling_owner: "off",
    stored_snapshot: JSON.stringify(pending),
  }, flow);
  assert.equal(result[0], null);
  assert.equal(result[1], null);
  assert.equal(result[2].operation, "rollback");
  assert.deepEqual(result[2].previous_climate, pending);
  assert.equal(flow.get("rpi_emergency_cooling_operation"), "rollback");
}
{
  const pending = { state: "off", temperature: 24, fan_mode: "auto" };
  const { result } = run("566d191a914b687b", {
    cpu_temperature: HOT,
    cooling_owner: "off",
    stored_snapshot: JSON.stringify(pending),
  });
  assert.deepEqual(result[0].previous_climate, pending);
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

// Idempotencia: evento comum nao reaplica comandos quando ja existe ownership;
// startup pode reconciliar, e um lock impede duas sequencias concorrentes.
{
  const flow = memoryFlow();
  assert.equal(run("482e20c891bc1dd8", {
    cooling_owner: "on",
    start_source: "temperature_threshold",
  }, flow).result, null);
  assert.equal(flow.get("rpi_emergency_cooling_operation"), undefined);
}
{
  const flow = memoryFlow();
  const first = run("482e20c891bc1dd8", {
    cooling_owner: "on",
    start_source: "startup_reconciliation",
  }, flow).result;
  assert(first[0]);
  assert.equal(first[0].start_mode, "reconcile");
  assert.equal(flow.get("rpi_emergency_cooling_operation"), "start");
  assert.equal(run("482e20c891bc1dd8", {
    cooling_owner: "on",
    start_source: "startup_reconciliation",
  }, flow).result, null);
}
{
  const { result } = run("482e20c891bc1dd8", {
    cooling_owner: "unavailable",
    start_source: "startup_reconciliation",
  });
  assert.equal(result[0], null);
  assert.match(result[1].failure_reason, /ownership/);
}

// Climate indisponivel nunca avanca para comandos nem ownership.
{
  const { result } = run("b8c032f35ca26623", {
    climate_state: "unavailable",
    climate_entity: climate("unavailable"),
    start_mode: "acquire",
  });
  assert.equal(result[0], null);
  assert.equal(result[1], null);
  assert.match(result[2].failure_reason, /indisponível/);
}

// Snapshot comportamental: desligado e ligado capturam os campos restauraveis.
for (const original of [
  climate("off", 24, "auto"),
  climate("cool", 23, "auto"),
]) {
  const { result } = run("b8c032f35ca26623", {
    climate_state: original.state,
    climate_entity: original,
    start_mode: "acquire",
  });
  const prepared = result[0];
  assert(prepared);
  assert.equal(prepared.previous_climate.state, original.state);
  assert.equal(prepared.previous_climate.temperature, original.attributes.temperature);
  assert.equal(prepared.previous_climate.fan_mode, original.attributes.fan_mode);
  assert.equal(typeof prepared.previous_climate.captured_at, "string");
}
{
  const persisted = { state: "heat", temperature: 21, fan_mode: "low" };
  const { result } = run("b8c032f35ca26623", {
    climate_state: "cool",
    climate_entity: climate("cool", 16, "high"),
    stored_snapshot: JSON.stringify(persisted),
    start_mode: "acquire",
  });
  assert.deepEqual(result[0].previous_climate, persisted);
}

// Ownership so aparece depois de persistir snapshot e concluir mode/temp/fan.
assert.deepEqual(get("26d9d7195ce14910").wires[0], ["8c3d9e9163059731"]);
assert.deepEqual(get("8c3d9e9163059731").wires[0], ["2e77d30f5abbb9e8"]);
assert.deepEqual(get("2e77d30f5abbb9e8").wires[0], ["cc598d0965e30fe5"]);
assert.deepEqual(get("cc598d0965e30fe5").wires[0], ["a32c4cc997cdaee0"]);
assert.deepEqual(get("a32c4cc997cdaee0").wires[0], ["47cae39680ac8969"]);
assert.deepEqual(get("47cae39680ac8969").wires[0], ["c57195edaf731fea"]);
assert.deepEqual(get("c57195edaf731fea").wires[0], ["303ec8403542617c"]);
assert.deepEqual(get("303ec8403542617c").wires[0], ["bed05acc4339b69c"]);
assert.deepEqual(get("bed05acc4339b69c").wires[0], ["a6f0fa154aac7b84"]);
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

// Reconciliacao de um ownership existente nao marca de novo nem duplica a notificacao inicial.
{
  const flow = memoryFlow({ rpi_emergency_cooling_operation: "start" });
  const { result } = run("bed05acc4339b69c", { start_mode: "reconcile" }, flow);
  assert.equal(result[0], null);
  assert(result[1]);
  assert.equal(flow.get("rpi_emergency_cooling_operation"), null);
  assert.equal(get("bed05acc4339b69c").wires[1].length, 2);
  for (const target of get("bed05acc4339b69c").wires[1]) get(target, "link out");
}

// Retry e limitado a tres tentativas; falha parcial gera rollback e nunca ownership falso.
{
  const flow = memoryFlow({ rpi_emergency_cooling_operation: "start" });
  const retry = run("065453aa19652afe", {
    operation: "start",
    attempt: 1,
    failure_reason: "climate unavailable",
  }, flow).result;
  assert.equal(retry[0].attempt, 2);
  assert.equal(retry.slice(1).filter(Boolean).length, 0);
  assert.equal(flow.get("rpi_emergency_cooling_operation"), null);
}
{
  const failed = run("065453aa19652afe", {
    operation: "start",
    start_mode: "acquire",
    attempt: 3,
    control_started: true,
    snapshot_persisted: true,
    previous_climate: { state: "cool", temperature: 23, fan_mode: "auto" },
    failure_reason: "set_fan_mode falhou",
  }).result;
  assert.equal(failed[0], null);
  assert.equal(failed[1], null);
  assert.equal(failed[2].operation, "rollback");
  assert.equal(failed[3], null);
  assert(failed[4]);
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

// Encerramento: helper off bloqueia o caminho destrutivo por wiring; lock evita concorrencia.
assert.deepEqual(get("8a59f82d6ce4aadf").wires, [["6162b449cc4a318b"], []]);
{
  const flow = memoryFlow();
  assert(run("6162b449cc4a318b", { attempt: 1 }, flow).result);
  assert.equal(flow.get("rpi_emergency_cooling_operation"), "stop");
  assert.equal(run("6162b449cc4a318b", { attempt: 1 }, flow).result, null);
}

// Restauracao sobrevive a restart via input_text e cobre ar originalmente off/on.
{
  const { result } = run("3fbbfda5d4519a8a", {
    operation: "stop",
    climate_state: "cool",
    climate_entity: climate("cool", 16, "high"),
    stored_snapshot: JSON.stringify({ state: "off", temperature: 24, fan_mode: "auto" }),
  });
  assert(result[0]);
  assert.equal(result[0].restore.state, "off");
  assert.equal(result[1], null);
}
{
  const { result } = run("3fbbfda5d4519a8a", {
    operation: "stop",
    climate_state: "cool",
    climate_entity: climate("cool", 16, "high"),
    stored_snapshot: JSON.stringify({ state: "cool", temperature: 23, fan_mode: "auto" }),
  });
  assert.equal(result[0], null);
  assert.equal(result[1].restore.state, "cool");
  assert.equal(result[1].restore.temperature, 23);
  assert.equal(result[1].restore.fan_mode, "auto");
}
{
  const unavailable = run("3fbbfda5d4519a8a", {
    operation: "stop",
    climate_state: "unavailable",
  }).result;
  assert.equal(unavailable[0], null);
  assert.equal(unavailable[1], null);
  assert.match(unavailable[2].failure_reason, /indisponível/);
}
{
  const fallback = run("3fbbfda5d4519a8a", {
    operation: "stop",
    climate_state: "cool",
    climate_entity: climate("cool", 16, "high"),
    stored_snapshot: "",
  }).result[0];
  assert.equal(fallback.restore.state, "off");
  assert.equal(fallback.restore_fallback, true);
}
assert.deepEqual(run("2d4e5f16992b02a3", {
  restore: { temperature: 23 },
}).result, [{ restore: { temperature: 23 } }, null]);
assert(run("9db243616c0d9256", {
  restore: { fan_mode: "auto" },
}).result[0]);
assertAction("58fc2938de8879ce", "climate.turn_off", "climate.ar_condicionado_escritorio");
assert.equal(get("54e8149a2939446d").dataType, "jsonata");
assert.equal(get("abef0869bb9f8954").dataType, "jsonata");
assert.equal(get("94cf8f23337b9e97").dataType, "jsonata");
assertVirtualRoute(
  "58fc2938de8879ce",
  0,
  "rpi_layout_restore_off_wait_out",
  "rpi_layout_restore_wait_in",
  "d4a1580cc965ba33",
);
assert.deepEqual(get("94cf8f23337b9e97").wires[0], ["d4a1580cc965ba33"]);
assertVirtualRoute(
  "9db243616c0d9256",
  1,
  "rpi_layout_restore_fan_wait_out",
  "rpi_layout_restore_wait_in",
  "d4a1580cc965ba33",
);
assert.equal(get("d4a1580cc965ba33", "delay").timeout, "5");
assert.deepEqual(get("ff9a68d5d76c1aab").wires, [
  ["6e624c181ac580f8"],
  ["rpi_layout_restore_validation_failure_out"],
]);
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
assert.deepEqual(get("6e624c181ac580f8").wires[0], ["b9a3beb0d37aad9a"]);
assert.deepEqual(get("6e624c181ac580f8").wires[1], ["9b036ac57fe732eb"]);
assertAction(
  "9b036ac57fe732eb",
  "input_boolean.turn_off",
  "input_boolean.raspberry_pi_emergency_cooling",
);
assertAction(
  "b9a3beb0d37aad9a",
  "input_boolean.turn_off",
  "input_boolean.raspberry_pi_emergency_cooling",
);

// Falha de saida mantem ownership, revalida temperatura e termina depois de tres tentativas.
{
  const retry = run("3653df579248c807", {
    operation: "stop",
    attempt: 1,
    failure_reason: "restore falhou",
  }).result;
  assert.equal(retry[0].attempt, 2);
  assert.equal(retry[1], null);
}
{
  const finalFailure = run("3653df579248c807", {
    operation: "stop",
    attempt: 3,
    failure_reason: "restore falhou",
  }).result;
  assert.equal(finalFailure[0], null);
  assert(finalFailure[1]);
}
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
assert.equal(started.title, "Raspberry Pi - resfriamento de emergencia");
assert.equal(started.severity, "critical");
assert.match(started.message, /A CPU chegou a 74 °C/);
assert.match(started.translations.en.message, new RegExp(`below ${RPI_COOLING.stopBelowCelsius} °C for ${RPI_COOLING.stopForMinutes} minutes`));
const recovered = await coolingNotice("recovered", {
  stop_source: "temperature_window", trigger_temperature: 64, restore: { state: "off" }, restore_fallback: true,
});
assert.equal(recovered.severity, "resolved");
assert.match(recovered.translations.en.message, /turned off as a precaution/);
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
  ["rpi_layout_finalize_started_out"],
  ["rpi_layout_finalize_failure_clear_out"],
  ["rpi_layout_finalize_recovery_clear_out"],
]);
assert.deepEqual(get("80a75ea8907407b3").wires[1], ["rpi_layout_cancel_snapshot_clear_out"]);
for (const [newId, originalId] of [
  ["rpi_layout_finalize_started_out", "aa1a0d2a4b3dfd43"],
  ["rpi_layout_finalize_failure_clear_out", "b826f528fd92e2bd"],
  ["rpi_layout_finalize_recovery_clear_out", "048e2325e2e65944"],
  ["rpi_layout_cancel_snapshot_clear_out", "2721ff200d00c0f6"],
]) assert.deepEqual(get(newId).links, get(originalId).links);
assert.deepEqual(get("566d191a914b687b").wires[0], ["rpi_layout_classifier_ownership_out"]);
assert.deepEqual(get("80a75ea8907407b3").wires[0], ["rpi_layout_cancel_restore_out"]);
assert.equal(get("rpi_layout_hot_retry_in").links.includes("rpi_layout_classifier_ownership_out"), true);
assert.equal(get("rpi_layout_startup_rollback_in").links.includes("rpi_layout_cancel_restore_out"), true);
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
  "9b036ac57fe732eb",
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

console.log("Raspberry Pi emergency cooling behavior: OK");
