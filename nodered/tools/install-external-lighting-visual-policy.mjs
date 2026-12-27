#!/usr/bin/env node

import fs from "node:fs";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const inputPath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const outputPath = path.resolve(process.argv[3] ?? inputPath);
const functionDir = path.join(here, "functions");
const TAB = "ce258dec9814b96b";
const source = (name) => fs.readFileSync(path.join(functionDir, name), "utf8").trimEnd();
let flows = JSON.parse(fs.readFileSync(inputPath, "utf8"));
const originalFlows = structuredClone(flows);
const generated = new Set(flows.filter((node) => (node.id.startsWith("external_visual_") || node.id.startsWith("external_confirmation_"))).map((node) => node.id));
flows = flows.filter((node) => !generated.has(node.id));
for (const node of flows) {
  for (const field of ["nodes", "scope", "links"]) {
    if (Array.isArray(node[field])) node[field] = node[field].filter((id) => !generated.has(id));
  }
  if (Array.isArray(node.wires)) node.wires = node.wires.map((wire) =>
    Array.isArray(wire) ? wire.filter((id) => !generated.has(id)) : wire);
}
const byId = new Map(flows.map((node) => [node.id, node]));
const required = (id) => {
  const node = byId.get(id);
  if (!node) throw new Error(`Nó obrigatório ausente: ${id}`);
  return node;
};
const add = (node) => { flows.push(node); byId.set(node.id, node); return node; };
const grouped = (groupId, node) => { add(node); required(groupId).nodes.push(node.id); return node; };
const group = (id, name, x, y, w, h, color) => add({ id, type: "group", z: TAB, name,
  style: { label: true, color }, nodes: [], x, y, w, h });
const fn = (id, groupId, name, file, outputs, x, y, wires) => grouped(groupId, {
  id, type: "function", z: TAB, g: groupId, name, func: source(file), outputs,
  timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires,
});
const sw = (id, groupId, name, property, x, y, wires) => grouped(groupId, {
  id, type: "switch", z: TAB, g: groupId, name, property, propertyType: "msg",
  rules: [{ t: "true" }, { t: "else" }], checkall: "false", repair: false,
  outputs: 2, x, y, wires,
});
const linkOut = (id, groupId, name, target, x, y) => grouped(groupId, {
  id, type: "link out", z: TAB, g: groupId, name, mode: "link", links: [target], x, y, wires: [],
});
const linkIn = (id, groupId, name, origins, destination, x, y) => grouped(groupId, {
  id, type: "link in", z: TAB, g: groupId, name, links: origins, x, y, wires: [[destination]],
});
const change = (id, groupId, name, rules, x, y, wires) => grouped(groupId, {
  id, type: "change", z: TAB, g: groupId, name, rules, x, y, wires,
});

const main = required("external_lighting_full_flow_group");
Object.assign(main, {
  name: "1. Entradas, disponibilidade, efeitos e confirmação",
  x: 64, y: -1, w: 3400, h: 562,
});
main.nodes = main.nodes.filter((id) => !generated.has(id));
for (const id of ["d940e2132bca7ecc", "c7fe1a52ffe5091d", "943c87e6b17f0d68"]) {
  required(id).wires = [["ext_zigbee_command_gate"]];
}
// Only the Alexa directive carries this path; the editor injects share these nodes and stay silent. It must run
// before the rule that replaces the payload.
for (const id of ["d940e2132bca7ecc", "c7fe1a52ffe5091d"]) {
  const node = required(id);
  node.rules = [{ t: "set", p: "voice_request", pt: "msg",
    to: "$exists(payload.components.PowerController.powerState)", tot: "jsonata" },
  ...node.rules.filter((rule) => rule.p !== "voice_request")];
}
linkIn("external_visual_test_voice_in", main.id, "Receber pedido Alexa TESTE",
  ["external_visual_test_voice_out"], "1002cd64ca2b5824", 435, 120);
const commandFacts = required("ext_zigbee_command_gate");
Object.assign(commandFacts, { name: "Ler política e disponibilidade Zigbee",
  func: source("external-lighting-command-facts.js"), outputs: 1, x: 1180, y: 160,
  wires: [["external_visual_zigbee_available"]] });
sw("external_visual_zigbee_available", main.id, "Rede Zigbee está offline?",
  "_external_command.zigbee_offline", 1430, 160,
  [["external_visual_command_blocked"], ["external_visual_command_allowed"]]);
fn("external_visual_command_allowed", main.id, "Preparar confirmação pelo tempo visual",
  "external-lighting-command-allowed.js", 1, 1680, 120,
  [["external_visual_command_mode", "external_confirmation_deadline_out"]]);
linkOut("external_confirmation_deadline_out", main.id, "Comando aceito → prazo por lâmpada",
  "external_confirmation_deadline_in", 2010, 150);
fn("external_visual_command_blocked", main.id, "Bloquear e cancelar confirmação pendente",
  "external-lighting-command-blocked.js", 1, 1830, 80,
  [["external_visual_notification_mode", "ext_wait_confirm"]]);
sw("external_visual_command_mode", main.id, "Comando de produção ou TESTE?",
  "_external_command.test_mode", 2120, 240,
  [["ext_wait_confirm"], ["88e6fc3e56fa347c", "ext_wait_confirm"]]);
sw("external_visual_notification_mode", main.id, "Aviso de produção ou TESTE?",
  "_external_command.test_mode", 2000, 260,
  [["external_visual_notification_dry_out"], ["external_visual_alexa_out"]]);

const distributor = required("88e6fc3e56fa347c");
Object.assign(distributor, { x: 2240, y: 80 });
for (const [id, x, y] of [
  ["205cde805aa5e22c", 2620, 40], ["c6d4a518b02043a0", 2630, 100],
  ["864f90600b6a19ec", 2620, 160], ["a5ae2c780bbcef08", 2630, 220],
]) Object.assign(required(id), { x, y });
const confirmation = required("ext_wait_confirm");
Object.assign(confirmation, {
  type: "trigger", name: "Aguardar confirmação mais recente — 5 s padrão",
  op1: "", op2: "", op1type: "nul", op2type: "payl", duration: "5",
  extend: true, overrideDelay: true, units: "s", reset: "", bytopic: "topic",
  topic: "external_confirmation_scope", outputs: 1, x: 2470, y: 160,
  wires: [["external_visual_confirmation_mode"]],
});
for (const field of ["func", "timeout", "noerr", "initialize", "finalize", "libs"]) delete confirmation[field];
sw("external_visual_confirmation_mode", main.id, "Confirmar em produção ou TESTE?",
  "_external_command.test_mode", 2880, 160,
  [["external_confirmation_test_observation"], ["ext_check_states"]]);
fn("external_confirmation_test_observation", main.id, "TESTE: observações sem consultar dispositivos",
  "external-lighting-test-observation.js", 1, 3230, 220, [["ext_build_alexa_message"]]);
const confirmedEntities = ['lampada_varanda', 'lampadas_garagem', 'refletores_jardim', 'abajour_sala_de_estar'];
const observationExpression = '{"expected_state":expected_state,"observations":{' + confirmedEntities.map(id =>
  '"' + id + '":{"state":$entities("switch.' + id + '").state,"observed_at":$entities("switch.' + id + '").last_reported ? $entities("switch.' + id + '").last_reported : $entities("switch.' + id + '").last_updated}'
).join(',') + '}}';
Object.assign(required("ext_check_states"), { x: 3230, y: 280,
  outputProperties: [{ property: "payload", propertyType: "msg", value: observationExpression, valueType: "jsonata" }] });
Object.assign(required("ext_build_alexa_message"), {
  func: source("external-lighting-confirmation-message.js"), x: 3510, y: 280, outputs: 2,
  wires: [["9d81b75a18d482f1"], ["external_confirmation_incident_catalog"]],
});
Object.assign(required("9d81b75a18d482f1"), { x: 3780, y: 280 });
fn("external_confirmation_incident_catalog", main.id, "Texto pt-BR/en",
  "external-lighting-incident-catalog.js", 1, 3700, 280, [["external_confirmation_incident_out"]]);
linkOut("external_confirmation_incident_out", main.id, "Confirmação → canal central",
  "global_observer_alert_to_dispatch_in", 3760, 220);
grouped(main.id, { id: "external_confirmation_state_events", type: "server-state-changed", z: TAB, g: main.id,
  name: "Reobservar destinos após evento de estado", server: required("24743bc9f254d1c1").server,
  version: 6, outputs: 1, exposeAsEntityConfig: "", entities: { entity: confirmedEntities.map(id => "switch." + id), substring: [], regex: [] },
  outputInitially: false, stateType: "str", ifState: "", ifStateType: "str", ifStateOperator: "is",
  outputOnlyOnStateChange: false, for: "0", forType: "num", forUnits: "minutes",
  ignorePrevStateNull: false, ignorePrevStateUnknown: false, ignorePrevStateUnavailable: false,
  ignoreCurrentStateUnknown: false, ignoreCurrentStateUnavailable: false, outputProperties: [],
  x: 2900, y: 520, wires: [["external_confirmation_pending"]] });
fn("external_confirmation_pending", main.id, "Reconciliar somente intenção pendente", "external-lighting-pending-observation.js", 1,
  3300, 520, [["external_confirmation_read_states"]]);
grouped(main.id, { ...structuredClone(required("ext_check_states")), id: "external_confirmation_read_states",
  name: "Reler estados sem repetir comando", x: 3700, y: 520, wires: [["external_confirmation_observed_out"]] });
linkOut("external_confirmation_observed_out", main.id, "Observações → confirmação", "external_confirmation_observed_in", 3970, 520);
linkIn("external_confirmation_observed_in", main.id, "Receber reconciliação", ["external_confirmation_observed_out"],
  "ext_build_alexa_message", 3340, 100);
const incidentInput = required("global_observer_alert_to_dispatch_in");
incidentInput.links = [...new Set([...(incidentInput.links ?? []), "external_confirmation_incident_out"])];
linkOut("external_visual_alexa_out", main.id, "Avisos → Alexa",
  "external_visual_alexa_in", 2180, 300);
linkIn("external_visual_alexa_in", main.id, "Receber aviso confirmado",
  ["external_visual_alexa_out", "external_confirmation_sunset_alexa_out"], "9d81b75a18d482f1", 3200, 420);
linkOut("external_visual_command_dry_out", main.id, "Comando TESTE → terminal",
  "external_visual_dry_in", 3115, 80);
linkOut("external_visual_notification_dry_out", main.id, "Aviso TESTE → terminal",
  "external_visual_dry_in", 2260, 280);

const recoveryPrepare = required("ext_prepare_recovery_confirmation");
required("ext_sunset_recovery_sun_check").outputProperties = [{
  property: "sun_next_setting", propertyType: "msg",
  value: '$entities("sun.sun").attributes.next_setting', valueType: "jsonata",
}];
Object.assign(recoveryPrepare, { func: source("external-lighting-recovery-prepare.js"),
  name: "Validar data e dedupe da confirmação", outputs: 1, wires: [["external_visual_recovery_mode"]] });
sw("external_visual_recovery_mode", main.id, "Pergunta de recovery: produção ou TESTE?",
  "_external_lighting_test", 1180, 360,
  [["external_visual_recovery_dry_out"], ["external_visual_recovery_catalog"]]);
change("external_visual_recovery_catalog", main.id, "Texto pt-BR/en", [{
  t: "set", p: "notification_copy", pt: "msg", tot: "json", to: JSON.stringify({
    title: "Iluminação externa",
    message: "O Node-RED voltou depois do pôr do sol de hoje. Deseja ligar as lâmpadas externas agora?",
    severity: "info", translations: { en: {
      title: "Outdoor lighting: turn on the lights?",
      message: "Node-RED came back online after today's sunset. Would you like to turn on the outdoor lights now?",
    } },
  }),
}], 1490, 420, [["ext_send_recovery_mobile"]]);
linkOut("external_visual_recovery_dry_out", main.id, "Recovery TESTE → terminal",
  "external_visual_dry_in", 1430, 340);
Object.assign(required("ext_send_recovery_mobile"), { x: 1500, y: 440 });
Object.assign(required("ext_commit_recovery_confirmation"), { x: 2300, y: 440 });
required("ext_commit_recovery_confirmation").wires = [[]];
linkIn("external_visual_test_command_in", main.id, "Receber comandos TESTE",
  ["external_visual_test_command_out"], "ext_zigbee_command_gate", 910, 260);
linkIn("external_visual_test_recovery_in", main.id, "Receber recovery TESTE",
  ["external_visual_test_recovery_out"], "ext_prepare_recovery_confirmation", 660, 360);
linkOut("external_visual_sunset_out", main.id, "Pôr do sol → comando ON",
  "external_visual_sunset_in", 520, 340);
linkOut("external_visual_confirmed_sunset_out", main.id, "Confirmação válida → comando ON",
  "external_visual_sunset_in", 1110, 520);
linkIn("external_visual_sunset_in", main.id, "Receber comando automático ON",
  ["external_visual_sunset_out", "external_visual_confirmed_sunset_out"],
  "943c87e6b17f0d68", 700, 220);
// Events are dropped while Home Assistant starts, and the initial report runs only once per Node-RED start. The periodic
// updates of the sun, every 2 minutes near the horizon, therefore also reach the comparison with the last position.
const sunReport = { outputInitially: true, outputOnlyOnStateChange: false, ignorePrevStateNull: false, ignorePrevStateUnknown: false,
  ignorePrevStateUnavailable: false,
  outputProperties: [{ property: "sun_event", propertyType: "msg", value: "", valueType: "eventData" }] };
Object.assign(required("24743bc9f254d1c1"), sunReport, { wires: [["external_visual_sun_transition"], []] });
fn("external_visual_sun_transition", main.id, "O sol mudou mesmo?", "external-lighting-sun-transition.js", 2, 430, 300,
  [["external_visual_sunset_out"], ["external_visual_sunrise_out"]]);
required("ext_confirm_recovery_sun_check").wires = [["external_visual_confirmed_sunset_out"], []];
grouped(main.id, {
  id: "external_visual_sunrise", type: "server-state-changed", z: TAB, g: main.id,
  name: "Amanhecer", server: "4126427d5e161a03", version: 6, outputs: 2,
  exposeAsEntityConfig: "", entities: { entity: ["sun.sun"], substring: [], regex: [] },
  ...sunReport, stateType: "str", ifState: "above_horizon", ifStateType: "str",
  ifStateOperator: "is", for: "0", forType: "num",
  forUnits: "minutes", ignoreCurrentStateUnknown: false,
  ignoreCurrentStateUnavailable: false, x: 290, y: 400,
  wires: [["external_visual_sun_transition"], []],
});
linkOut("external_visual_sunrise_out", main.id, "Amanhecer → comando OFF",
  "external_visual_sunrise_in", 520, 400);
linkIn("external_visual_sunrise_in", main.id, "Receber comando automático OFF",
  ["external_visual_sunrise_out", "external_visual_test_sunrise_out"],
  "external_visual_sunrise_command", 700, 300);
change("external_visual_sunrise_command", main.id, "Definir OFF no amanhecer", [
  { t: "set", p: "payload", pt: "msg", to: '{"state":"OFF"}', tot: "json" },
  { t: "set", p: "source", pt: "msg", to: "sunrise", tot: "str" },
  { t: "set", p: "notify_text", pt: "msg", to: "Amanhecer. A iluminação externa foi desligada", tot: "str" },
  { t: "set", p: "expected_state", pt: "msg", to: "off", tot: "str" },
  { t: "set", p: "notify_success", pt: "msg", to: "Amanhecer. A iluminação externa foi desligada", tot: "str" },
], 930, 320, [["ext_zigbee_command_gate"]]);

const policy = group("external_visual_policy_group", "2. Política visual — confirmação e recovery",
  64, 619, 1100, 262, "#b58b3f");
grouped(policy.id, { id: "external_visual_policy_note", type: "comment", z: TAB, g: policy.id,
  name: "Padrões e limites; inválidos preservam a última política válida.",
  info: "Acomodação: 5 s [1..30]. Janela de confirmação: 60 s [acomodação+1..300], contada desde a intenção. TTL do recovery: 12 h [1..24]; são responsabilidades independentes. Valores inteiros. Expiração e restart invalidam a expectativa sem comando ou alerta.",
  x: 550, y: 660, wires: [] });
for (const [id, name, topic, payload, y] of [
  ["external_visual_policy_settle", "Confirmação = 5 s [1..30]", "confirmation_settle_seconds", "5", 720],
  ["external_visual_policy_ttl", "TTL recovery = 12 h [1..24]", "recovery_ttl_hours", "12", 780],
  ["external_visual_policy_window", "Janela = 60 s [acomodação+1..300]", "confirmation_window_seconds", "60", 840],
]) grouped(policy.id, { id, type: "inject", z: TAB, g: policy.id, name,
  props: [{ p: "payload" }, { p: "topic", vt: "str" }], repeat: "", crontab: "",
  once: true, onceDelay: "0.2", topic, payload, payloadType: "num", x: 260, y,
  wires: [["external_visual_policy_validate"]] });
fn("external_visual_policy_validate", policy.id, "Validar valor e limites",
  "external-lighting-policy-validate.js", 2, 570, 750,
  [["external_visual_policy_store"], ["external_visual_policy_reject"]]);
fn("external_visual_policy_store", policy.id, "Guardar política canônica",
  "external-lighting-policy-store.js", 0, 850, 720, []);
fn("external_visual_policy_reject", policy.id, "Rejeitar sem substituir",
  "external-lighting-policy-reject.js", 0, 850, 790, []);

const tests = group("external_visual_test_group", "3. TESTES — pipeline real até dry-run",
  1220, 619, 1700, 342, "#4b93d1");
grouped(tests.id, { id: "external_visual_test_note", type: "comment", z: TAB, g: tests.id,
  name: "Ordem: reset; 2 e aguarde o prazo; 8 e 9 dentro da janela. TESTE sem MQTT, push ou Alexa.",
  info: "TESTE 2: pôr do sol com as quatro luzes confirmadas. TESTES 8 e 9: pôr do sol com falha de rota no abajur. TESTE 11: pedido de desligar pela Alexa; aguarde o prazo ou use o 9 para falha parcial. Confira o texto de cada anúncio na saída TESTE FINAL. Os demais cenários são independentes.",
  x: 2020, y: 660, wires: [] });
grouped(tests.id, { id: "external_visual_test_reset", type: "inject", z: TAB, g: tests.id,
  name: "TESTE 1: reset", props: [{ p: "payload" }], repeat: "", crontab: "", once: false,
  onceDelay: 0.1, topic: "", payload: "", payloadType: "date", x: 1370, y: 720,
  wires: [["external_visual_test_reset_state"]] });
fn("external_visual_test_reset_state", tests.id, "Resetar somente estado sintético",
  "external-lighting-test-reset.js", 0, 1630, 720, []);
for (const [id, name, state, y] of [
  ["external_visual_test_online", "TESTE 2: pôr do sol confirmado", "online", 780],
  ["external_visual_test_offline", "TESTE 3: Zigbee offline", "offline", 840],
]) grouped(tests.id, { id, type: "inject", z: TAB, g: tests.id, name,
  props: [{ p: "payload", v: "ON", vt: "str" }, { p: "expected_state", v: "on", vt: "str" },
    { p: "_external_lighting_test", v: "true", vt: "bool" },
    ...(state === "online" ? [{ p: "source", v: "sunset", vt: "str" }] : []),
    { p: "_external_test_zigbee_state", v: state, vt: "str" }],
  repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
  x: 1390, y, wires: [["external_visual_test_command_out"]] });
linkOut("external_visual_test_command_out", tests.id, "Comando TESTE → pipeline",
  "external_visual_test_command_in", 1680, 810);
grouped(tests.id, { id: "external_visual_test_recovery", type: "inject", z: TAB, g: tests.id,
  name: "TESTE 4: recovery pós-pôr do sol", props: [
    { p: "external_now", v: "2026-01-01T23:00:00Z", vt: "str" },
    { p: "sun_next_setting", v: "2026-01-02T21:00:00Z", vt: "str" },
    { p: "_external_lighting_test", v: "true", vt: "bool" },
  ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
  x: 2030, y: 780, wires: [["external_visual_test_recovery_out"]] });
linkOut("external_visual_test_recovery_out", tests.id, "Recovery TESTE → pipeline",
  "external_visual_test_recovery_in", 2290, 780);
grouped(tests.id, { id: "external_visual_test_sunrise", type: "inject", z: TAB, g: tests.id,
  name: "TESTE 5: amanhecer", props: [
    { p: "_external_lighting_test", v: "true", vt: "bool" },
    { p: "_external_test_zigbee_state", v: "online", vt: "str" },
  ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
  x: 2010, y: 840, wires: [["external_visual_test_sunrise_out"]] });
linkOut("external_visual_test_sunrise_out", tests.id, "Amanhecer TESTE → pipeline",
  "external_visual_sunrise_in", 2260, 840);
for (const [id, name, scenario, y] of [
  ["external_visual_test_mismatch", "TESTE 6: divergência fresca", "mismatch", 720],
  ["external_visual_test_unknown", "TESTE 7: observação desconhecida", "unknown", 780],
]) {
  grouped(tests.id, { id, type: "inject", z: TAB, g: tests.id, name,
    props: [{ p: "payload", v: "ON", vt: "str" }, { p: "expected_state", v: "on", vt: "str" },
      { p: "_external_lighting_test", v: "true", vt: "bool" }, { p: "_external_test_zigbee_state", v: "online", vt: "str" },
      { p: "_external_test_scenario", v: scenario, vt: "str" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 2610, y, wires: [[id + "_out"]] });
  linkOut(id + "_out", tests.id, "Cenário TESTE → pipeline", "external_visual_test_command_in", 2850, y);
  required("external_visual_test_command_in").links.push(id + "_out");
}
grouped(tests.id, { id: "external_visual_test_route_failure", type: "inject", z: TAB, g: tests.id,
  name: "TESTE 8: comando com falha de rota no abajur",
  props: [{ p: "payload", v: "ON", vt: "str" }, { p: "expected_state", v: "on", vt: "str" },
    { p: "_external_lighting_test", v: "true", vt: "bool" }, { p: "_external_test_zigbee_state", v: "online", vt: "str" },
    { p: "source", v: "sunset", vt: "str" },
    { p: "_external_test_scenario", v: "route_failure", vt: "str" }],
  repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
  x: 2620, y: 900, wires: [["external_visual_test_route_failure_out"]] });
linkOut("external_visual_test_route_failure_out", tests.id, "Cenário TESTE → pipeline", "external_visual_test_command_in", 2850, 900);
required("external_visual_test_command_in").links.push("external_visual_test_route_failure_out");
grouped(tests.id, { id: "external_visual_test_voice", type: "inject", z: TAB, g: tests.id,
  name: "TESTE 11: Alexa pede desligar", props: [
    { p: "payload", v: JSON.stringify({ components: { PowerController: { powerState: "OFF" } } }), vt: "json" },
    { p: "_external_lighting_test", v: "true", vt: "bool" }, { p: "_external_test_zigbee_state", v: "online", vt: "str" }],
  repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
  x: 1390, y: 900, wires: [["external_visual_test_voice_out"]] });
linkOut("external_visual_test_voice_out", tests.id, "Pedido Alexa TESTE → reconhecimento",
  "external_visual_test_voice_in", 1680, 900);
grouped(tests.id, { id: "external_visual_test_zigbee_evidence", type: "inject", z: TAB, g: tests.id,
  name: "TESTE 9: evidência Zigbee sintética",
  props: [{ p: "_external_lighting_test", v: "true", vt: "bool" }],
  repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
  x: 2020, y: 900, wires: [["external_visual_test_zigbee_evidence_out"]] });
linkOut("external_visual_test_zigbee_evidence_out", tests.id, "Evidência TESTE → resultado por lâmpada",
  "external_confirmation_test_evidence_in", 2290, 900);

// 4. Per-target result: Zigbee2MQTT facts of the last command, closed once by all answers, deadline or restart.
const targets = group("external_confirmation_target_group", "4. Resultado por lâmpada — Zigbee2MQTT, prazo e aviso",
  64, 1079, 1300, 342, "#a4a4a4");
grouped(targets.id, { id: "external_confirmation_target_note", type: "comment", z: TAB, g: targets.id,
  name: "Amanhecer + pôr do sol: 4 avisos por alvo (1 horário: 3). Sem agenda: não contar.",
  info: "Só conta rodada distinta com ponte online, coleta contínua e evidência nova. O último aviso persiste até contato Zigbee. TESTE 1, depois 8 e 9 quatro vezes, depois 10. Nenhum comando real.",
  x: 640, y: 1120, wires: [] });
for (const [id, name, topic, y] of [
  ["external_confirmation_target_reports", "Relatos de estado dos dispositivos", "zigbee2mqtt/+", 1180],
  ["external_confirmation_target_failures", "Falhas de comando do bridge", "zigbee2mqtt/bridge/logging", 1240],
]) grouped(targets.id, { id, type: "mqtt in", z: TAB, g: targets.id, name, topic, qos: "0", datatype: "auto-detect",
  broker: required("ext_zigbee_bridge_state_in").broker, nl: false, rap: true, rh: 0, inputs: 0, x: 250, y,
  wires: [["external_confirmation_target_evidence"]] });
linkIn("external_confirmation_test_evidence_in", targets.id, "Receber evidência TESTE",
  ["external_visual_test_zigbee_evidence_out"], "external_confirmation_test_evidence", 150, 1300);
fn("external_confirmation_test_evidence", targets.id, "TESTE: mensagens Zigbee2MQTT sintéticas",
  "external-lighting-target-test-evidence.js", 1, 390, 1300, [["external_confirmation_target_evidence"]]);
fn("external_confirmation_target_evidence", targets.id, "Registrar evidência do último comando",
  "external-lighting-target-evidence.js", 1, 740, 1240, [["external_confirmation_target_verdict"]]);
linkIn("external_confirmation_deadline_in", targets.id, "Receber comando aceito",
  ["external_confirmation_deadline_out"], "external_confirmation_deadline", 150, 1360);
fn("external_confirmation_deadline", targets.id, "Prazo = janela da política",
  "external-lighting-target-deadline.js", 1, 390, 1360, [["external_confirmation_deadline_wait"]]);
grouped(targets.id, { id: "external_confirmation_deadline_wait", type: "delay", z: TAB, g: targets.id,
  name: "Aguardar o fim da janela", pauseType: "delayv", timeout: "60", timeoutUnits: "seconds", rate: "1",
  nbRateUnits: "1", rateUnits: "second", randomFirst: "1", randomLast: "5", randomUnits: "seconds",
  drop: false, allowrate: false, outputs: 1, x: 700, y: 1360, wires: [["external_confirmation_target_verdict"]] });
grouped(targets.id, { id: "external_confirmation_restart_close", type: "inject", z: TAB, g: targets.id,
  name: "Início: fechar operação anterior ao restart",
  props: [{ p: "external_close_reason", v: "runtime_restarted", vt: "str" }], repeat: "", crontab: "",
  once: true, onceDelay: "30", topic: "", x: 760, y: 1300, wires: [["external_confirmation_target_verdict"]] });
fn("external_confirmation_target_verdict", targets.id, "Classificar",
  "external-lighting-target-verdict.js", 1, 960, 1300, [["external_confirmation_target_close"]]);
fn("external_confirmation_target_close", targets.id, "Fechar episódio",
  "external-lighting-target-close.js", 2, 1120, 1300,
  [["external_confirmation_target_alert_catalog"], ["external_confirmation_sunset_result_out"]]);
const scheduledTriggers = [["sunrise", "external_visual_sunrise"], ["sunset", "24743bc9f254d1c1"]]
  .filter(([, id]) => !required(id).d && required(id).wires[0].length).map(([name]) => name);
required("external_confirmation_target_close").initialize =
  `const scheduledTriggers = ${JSON.stringify(scheduledTriggers)};\n` + source("external-lighting-service-start.js");
const service = group("external_confirmation_service_group", "6. Continuidade da coleta e retorno à rede", 64, 1460, 950, 310, "#a4a4a4");
const bridge = required("ext_zigbee_bridge_state_in");
for (const [key, topic, name, y, to] of [
  ["state", "state", "Saúde da ponte", 1520, "loss"],
  ["event", "event", "Anúncio de dispositivo", 1640, "contact_out"],
]) grouped(service.id, { id: "external_confirmation_service_" + key, type: "mqtt in", z: TAB, g: service.id,
  name, topic: "zigbee2mqtt/bridge/" + topic, broker: bridge.broker, qos: "0", datatype: "auto-detect",
  nl: false, rap: true, rh: 0, inputs: 0, x: 240, y, wires: [["external_confirmation_service_" + to]] });
grouped(service.id, { id: "external_confirmation_service_status", type: "status", z: TAB, g: service.id,
  name: "Conexão das coletas", scope: ["external_confirmation_target_reports", "external_confirmation_target_failures",
    "external_confirmation_service_event", "external_confirmation_service_state"], x: 240, y: 1580,
  wires: [["external_confirmation_service_loss"]] });
fn("external_confirmation_service_loss", service.id, "Invalidar janela interrompida",
  "external-lighting-observation-loss.js", 0, 590, 1550, []);
grouped(service.id, { id: "external_confirmation_service_test", type: "inject", z: TAB, g: service.id,
  name: "TESTE 10: retorno do abajur", props: [{p:"_external_lighting_test",v:"true",vt:"bool"},
    {p:"retain",v:"false",vt:"bool"}, {p:"topic",v:"zigbee2mqtt/bridge/event",vt:"str"},
    {p:"payload",v:JSON.stringify({type:"device_announce",data:{friendly_name:"abajour_sala_de_estar"}}),vt:"json"}],
  repeat:"", crontab:"", once:false, onceDelay:0.1, x:240,y:1700,wires:[["external_confirmation_service_contact_out"]] });
linkOut("external_confirmation_service_contact_out", service.id, "Contato → evidência", "external_confirmation_contact_in", 480, 1640);
linkIn("external_confirmation_contact_in", targets.id, "Receber contato Zigbee",
  ["external_confirmation_service_contact_out"], "external_confirmation_target_evidence", 550, 1180);
fn("external_confirmation_target_alert_catalog", targets.id, "Texto pt-BR/en",
  "external-lighting-incident-catalog.js", 1, 1200, 1355, [["external_confirmation_target_alert_out"]]);
linkOut("external_confirmation_target_alert_out", targets.id, "Falha por lâmpada → canal central",
  "global_observer_alert_to_dispatch_in", 1290, 1300);
incidentInput.links = [...new Set([...(incidentInput.links ?? []), "external_confirmation_target_alert_out"])];

linkOut("external_confirmation_sunset_result_out", targets.id, "Resultado do pôr do sol → anúncio",
  "external_confirmation_sunset_result_in", 1260, 1230);
const sunsetSpeech = group("external_confirmation_sunset_group", "5. Pôr do sol e pedido pela Alexa — anúncio do resultado",
  1425, 1079, 1050, 202, "#7c3aed");
linkIn("external_confirmation_sunset_result_in", sunsetSpeech.id, "Receber resultado do pôr do sol",
  ["external_confirmation_sunset_result_out"], "external_confirmation_sunset_announcement", 1490, 1190);
fn("external_confirmation_sunset_announcement", sunsetSpeech.id, "Dizer quais luzes confirmaram ou falharam",
  "external-lighting-sunset-announcement.js", 1, 1740, 1190, [["external_confirmation_sunset_gate"]]);
sw("external_confirmation_sunset_gate", sunsetSpeech.id, "Anúncio simulado?",
  "_external_lighting_test", 2040, 1190,
  [["external_confirmation_sunset_dry_out"], ["external_confirmation_sunset_alexa_out"]]);
linkOut("external_confirmation_sunset_dry_out", sunsetSpeech.id, "Anúncio TESTE → terminal",
  "external_visual_dry_in", 2300, 1150);
linkOut("external_confirmation_sunset_alexa_out", sunsetSpeech.id, "Anúncio do pôr do sol → Alexa",
  "external_visual_alexa_in", 2300, 1230);

linkIn("external_visual_dry_in", tests.id, "Receber efeitos simulados",
  ["external_visual_command_dry_out", "external_visual_notification_dry_out", "external_visual_recovery_dry_out", "external_confirmation_sunset_dry_out"],
  "external_visual_dry_terminal", 2470, 840);
fn("external_visual_dry_terminal", tests.id, "TESTE FINAL: nenhum efeito enviado",
  "external-lighting-dry-run.js", 0, 2730, 840, []);

required(TAB).info = "Iluminação externa com comandos manuais, acionamento no pôr do sol, desligamento diário no amanhecer, disponibilidade, produção/teste e confirmação visíveis. A política visual controla settle, janela finita de confirmação e TTL de recovery independentes; funções remanescentes adaptam payloads, datas e tokens. Testes percorrem o pipeline canônico e terminam antes de MQTT, push e Alexa.";
const originalBlocked = originalFlows.find(n => n.id === "external_visual_command_blocked");
if (originalBlocked) required("external_visual_command_blocked").wires = structuredClone(originalBlocked.wires);
flows = reconcileGeneratedFlows(originalFlows, flows, {
  isOwned: node => node.z === TAB || node.id.startsWith("external_visual_") || node.id.startsWith("external_confirmation_"),
  shouldUpdate: node => node.z === TAB || node.id === TAB || node.id === "global_observer_alert_to_dispatch_in"
});
// Make room for classification when upgrading a canvas that preserved the former single step.
const writer = flows.find(node => node.id === "external_confirmation_target_close");
if (writer.x === 1060 && writer.y === 1300) writer.x = 1120;
fs.writeFileSync(outputPath, `${JSON.stringify(flows, null, 4)}\n`);
console.log(`External lighting visual policy installed in ${outputPath}`);
