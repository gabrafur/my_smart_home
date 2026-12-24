#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";
import { installZigbeePathFlow } from "./install-zigbee-path-flow.mjs";
import { installNotificationHubs } from "./install-notification-hubs.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const outputPath = path.resolve(process.argv[3] ?? sourcePath);
// Running this step alone undoes visual routes and hub wiring added by the
// later steps of the canonical chain (27/11/2026: -182 production nodes for
// Tuya). install-infrastructure-monitoring-flows.mjs runs it with this flag.
if (process.env.NODE_RED_INFRASTRUCTURE_CANONICAL !== "1") {
  throw new Error("Use npm run flows:update-infrastructure: este passo isolado desfaz nós de produção.");
}
const functionsDir = path.join(here, "functions");
const TAB = "monitoramento_zigbee_tab";
const MQTT = "721c47f31046b8bc";
const flows = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
const originalFlows = structuredClone(flows);
const readSource = (name) => fs.readFileSync(path.join(functionsDir, name), "utf8").trimEnd();
const source = (name) => ["zigbee-component-normalize.js", "zigbee-component-reminders-expand.js"].includes(name)
  ? readSource("zigbee-component-key.js") + "\n" + readSource(name)
  : readSource(name);
const owned = (node) => node.id === TAB || node.z === TAB;
const removed = new Set(flows.filter(owned).map((node) => node.id));
const next = flows.filter((node) => !owned(node));
for (const node of next) {
  for (const field of ["nodes", "scope", "links"]) {
    if (Array.isArray(node[field])) node[field] = node[field].filter((id) => !removed.has(id));
  }
  if (Array.isArray(node.wires)) node.wires = node.wires.map((wire) =>
    Array.isArray(wire) ? wire.filter((id) => !removed.has(id)) : wire
  );
}
if (!next.some((node) => node.id === MQTT)) throw new Error("Configuração MQTT ausente");

const nodes = [];
const add = (node) => { nodes.push(node); return node.id; };
const group = (id, name, x, y, w, h, stroke, fill) => add({
  id, type: "group", z: TAB, name,
  style: { label: true, "label-position": "nw", color: "#1f2937", stroke, "stroke-opacity": "1", fill, "fill-opacity": "0.35" },
  nodes: [], x, y, w, h,
});
const groups = {
  input: group("grp_zigbee_triggers", "0. Política, agenda e fontes", 64, 20, 1100, 980, "#2563eb", "#dbeafe"),
  network: group("grp_zigbee_state", "1. Rede: decisões e estado", 1200, 20, 3900, 700, "#0f766e", "#ccfbf1"),
  component: group("grp_zigbee_detect", "2. Componentes: disponibilidade, rota e recuperação", 1200, 760, 3900, 1200, "#7c3aed", "#ede9fe"),
  effect: group("grp_zigbee_notify", "3. Efeitos, estados e observabilidade", 5140, 20, 1860, 1940, "#dc2626", "#fee2e2"),
  test: group("grp_zigbee_tests", "4. Replay manual completo — dry-run", 64, 2020, 5000, 560, "#0891b2", "#cffafe"),
};
const grouped = (g, node) => { add(node); nodes.find((entry) => entry.id === g).nodes.push(node.id); return node.id; };
const fn = (id, g, name, file, outputs, x, y, wires) => grouped(g, {
  id, type: "function", z: TAB, g, name, func: source(file), outputs,
  timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires,
});
const inject = (id, g, name, props, x, y, wires, extra = {}) => grouped(g, {
  id, type: "inject", z: TAB, g, name, props, repeat: "", crontab: "", once: false,
  onceDelay: 0.1, topic: "", payload: "", payloadType: "date", x, y, wires, ...extra,
});
const sw = (id, g, name, property, propertyType, rules, x, y, wires) => grouped(g, {
  id, type: "switch", z: TAB, g, name, property, propertyType, rules,
  checkall: "true", repair: false, outputs: rules.length, x, y, wires,
});
const change = (id, g, name, rules, x, y, wires) => grouped(g, {
  id, type: "change", z: TAB, g, name, rules, action: "", property: "", from: "", to: "", reg: false, x, y, wires,
});
const linkOut = (id, g, name, targets, x, y) => grouped(g, {
  id, type: "link out", z: TAB, g, name, mode: "link", links: Array.isArray(targets) ? targets : [targets], x, y, wires: [],
});
const linkIn = (id, g, name, origins, destination, x, y) => grouped(g, {
  id, type: "link in", z: TAB, g, name, links: Array.isArray(origins) ? origins : [origins], x, y, wires: [[destination]],
});
const terminal = (id, g, name, status, x, y) => grouped(g, {
  id, type: "function", z: TAB, g, name, func: `if (msg._zigbee_test !== true) node.status(${JSON.stringify(status)});\nreturn null;`,
  outputs: 0, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires: [],
});
const policy = {
  failure_confirmation_s: 30,
  recovery_confirmation_s: 60,
  reminder_interval_h: 24,
  route_recovery_cooldown_min: 15,
  route_recovery_max_attempts: 3,
  startup_grace_s: 180,
  route_stability_s: 300,
  maintenance_hold_max_s: 1800,
};
const setAction = (action, event) => [
  { t: "set", p: "zigbee_state_action", pt: "msg", to: action, tot: "str" },
  { t: "set", p: "zigbee_event", pt: "msg", to: event, tot: "str" },
];
const setComponentAction = (action, event) => [
  { t: "set", p: "zigbee_component_action", pt: "msg", to: action, tot: "str" },
  { t: "set", p: "zigbee_component_event", pt: "msg", to: event, tot: "str" },
];

add({ id: TAB, type: "tab", label: "monitoramento_zigbee", disabled: false,
  info: "Política visual confirma queda e retorno da rede, deduplica componentes e trata NWK_NO_ROUTE e MAC_NO_ACK com alerta, consulta de rotas e reconfiguração limitada. Produção publica MQTT/notifica; todo replay termina no dry-run compartilhado.", env: [] });
grouped(groups.input, { id: "zigbee_policy_note", type: "comment", z: TAB, g: groups.input,
  name: "Padrões: startup 180 s; queda 30 s; retorno 60 s; rota estável 300 s; 3 tentativas / 15 min; manutenção segura a queda até 30 min.",
  info: "Limites: startup 30–900 s; estabilidade de rota 60–3.600 s; queda 1–300 s, retorno 1–600 s, lembrete 1–168 h, cooldown 1–1.440 min, 1–5 tentativas e manutenção 60–7.200 s. Valor inválido não substitui a última política válida.", x: 540, y: 60, wires: [] });
inject("zigbee_policy_default", groups.input, "CONFIG: aplicar política visual", [{ p: "payload", v: JSON.stringify(policy), vt: "json" }], 190, 120, [["zigbee_policy_validate"]], { once: true, onceDelay: "1" });
fn("zigbee_policy_validate", groups.input, "Validar unidades e limites", "zigbee-policy-validate.js", 1, 470, 120, [["zigbee_policy_switch"]]);
sw("zigbee_policy_switch", groups.input, "Configuração é válida?", "policy_valid", "msg", [{ t: "true" }, { t: "else" }], 760, 120, [["zigbee_policy_store"], ["zigbee_policy_reject"]]);
fn("zigbee_policy_store", groups.input, "Guardar última política válida", "zigbee-policy-store.js", 0, 1030, 90, []);
fn("zigbee_policy_reject", groups.input, "Rejeitar sem substituir", "zigbee-policy-reject.js", 0, 1030, 150, []);
grouped(groups.input, { id: "zigbee_bridge_state", type: "mqtt in", z: TAB, g: groups.input,
  name: "FONTE: zigbee2mqtt/bridge/state", topic: "zigbee2mqtt/bridge/state", qos: "1", datatype: "auto-detect",
  broker: MQTT, nl: false, rap: true, rh: 0, inputs: 0, x: 230, y: 250, wires: [["zigbee_network_observation_normalize"]] });
grouped(groups.input, { id: "zigbee_broker_status", type: "status", z: TAB, g: groups.input,
  name: "FONTE: conexão MQTT", scope: ["zigbee_bridge_state"], x: 220, y: 310, wires: [["zigbee_network_observation_normalize"]] });
linkIn("zigbee_test_network_input_in", groups.input, "Receber estado TESTE", "zigbee_test_network_input_out", "zigbee_network_observation_normalize", 370, 355);
fn("zigbee_network_observation_normalize", groups.input, "Adaptar observação MQTT", "zigbee-network-observation-normalize.js", 1, 510, 280, [["zigbee_network_observation_valid"]]);
sw("zigbee_network_observation_valid", groups.input, "Evidência MQTT válida?", "zigbee_observation_valid", "msg", [{ t: "true" }, { t: "else" }], 750, 280, [["zigbee_network_observation_store"], ["zigbee_observation_invalid"]]);
fn("zigbee_network_observation_store", groups.input, "Guardar observação e instante", "zigbee-network-observation-store.js", 1, 930, 210, [["zigbee_network_cycle_out"]]);
terminal("zigbee_observation_invalid", groups.input, "Ignorar payload desconhecido", { fill: "grey", shape: "ring", text: "observação inválida" }, 980, 320);
linkOut("zigbee_network_cycle_out", groups.input, "Observação → ciclo da rede", "zigbee_network_cycle_in", 1110, 250);
// Planned host maintenance (firmware, container updates, offsite backup)
// stops Zigbee2MQTT on purpose; the host facts say so every 30 s. Placed in
// the approved canvas coordinates (this group's layout is preserved).
inject("zigbee_maintenance_tick", groups.input, "FONTE: janela de manutenção a cada 15 s", [{ p: "payload" }], 1060, 870, [["zigbee_maintenance_read"]], { repeat: "15", once: true, onceDelay: "3" });
grouped(groups.input, { id: "zigbee_maintenance_read", type: "file in", z: TAB, g: groups.input,
  name: "Ler fatos sanitizados do host", filename: "/data/zigbee-recovery/facts.json", filenameType: "str",
  format: "utf8", chunk: false, sendError: false, encoding: "none", allProps: false, x: 1060, y: 930, wires: [["zigbee_maintenance_store"]] });
fn("zigbee_maintenance_store", groups.input, "Guardar só a janela de manutenção", "zigbee-maintenance-store.js", 0, 1060, 990, []);
inject("zigbee_tick", groups.input, "POLÍTICA: avaliar a cada 10 s", [{ p: "payload" }, { p: "zigbee_watch_tick", v: "true", vt: "bool" }], 230, 420, [["zigbee_tick_network_out", "zigbee_tick_components_out"]], { repeat: "10", once: true, onceDelay: "5" });
linkOut("zigbee_tick_network_out", groups.input, "Agenda → rede", "zigbee_network_cycle_in", 500, 400);
linkOut("zigbee_tick_components_out", groups.input, "Agenda → lembretes", "zigbee_component_reminder_in", 500, 450);
grouped(groups.input, { id: "zigbee_component_availability", type: "mqtt in", z: TAB, g: groups.input,
  name: "FONTE: .../availability", topic: "zigbee2mqtt/#", qos: "1", datatype: "auto-detect",
  broker: MQTT, nl: false, rap: true, rh: 0, inputs: 0, x: 230, y: 520, wires: [["zigbee_component_input_out"]] });
linkOut("zigbee_component_input_out", groups.input, "Disponibilidade → componentes", "zigbee_component_input_in", 500, 520);
grouped(groups.input, { id: "zigbee_devices_source", type: "mqtt in", z: TAB, g: groups.input,
  name: "FONTE: bridge/devices e catálogo de caminhos", topic: "zigbee2mqtt/bridge/devices", qos: "1", datatype: "auto-detect",
  broker: MQTT, nl: false, rap: true, rh: 0, inputs: 0, x: 220, y: 580, wires: [["zigbee_device_map_store"]] });
fn("zigbee_device_map_store", groups.input, "Mapear IEEE para nome", "zigbee-device-map-store.js", 0, 500, 580, []);
grouped(groups.input, { id: "zigbee_history_retained", type: "mqtt in", z: TAB, g: groups.input,
  name: "Recuperar histórico retained", topic: "nodered/infrastructure/zigbee/attributes", qos: "1", datatype: "auto-detect",
  broker: MQTT, nl: false, rap: true, rh: 0, inputs: 0, x: 250, y: 640, wires: [["zigbee_restore_history"]] });
fn("zigbee_restore_history", groups.input, "Restaurar somente histórico", "zigbee-history-restore.js", 0, 530, 640, []);
grouped(groups.input, { id: "zigbee_route_error_source", type: "mqtt in", z: TAB, g: groups.input,
  name: "FONTE: bridge/logging", topic: "zigbee2mqtt/bridge/logging", qos: "1", datatype: "auto-detect",
  broker: MQTT, nl: false, rap: true, rh: 0, inputs: 0, x: 220, y: 710, wires: [["zigbee_route_error_normalize"]] });
fn("zigbee_route_error_normalize", groups.input, "Reconhecer falha Zigbee", "zigbee-route-error-normalize.js", 1, 500, 710, [["zigbee_route_error_valid"]]);
sw("zigbee_route_error_valid", groups.input, "Erro contém dispositivo válido?", "zigbee_route_valid", "msg", [{ t: "true" }, { t: "else" }], 760, 710, [["zigbee_route_error_out"], ["zigbee_route_error_ignored"]]);
linkOut("zigbee_route_error_out", groups.input, "Falha de rota → recuperação", "zigbee_route_error_in", 1040, 680);
terminal("zigbee_route_error_ignored", groups.input, "Ignorar log sem rota identificável", { fill: "grey", shape: "ring", text: "log ignorado" }, 1010, 770);
grouped(groups.input, { id: "zigbee_route_response_source", type: "mqtt in", z: TAB, g: groups.input,
  name: "FONTE: resposta configure", topic: "zigbee2mqtt/bridge/response/device/configure", qos: "1", datatype: "auto-detect",
  broker: MQTT, nl: false, rap: true, rh: 0, inputs: 0, x: 230, y: 850, wires: [["zigbee_route_response_out"]] });
linkOut("zigbee_route_response_out", groups.input, "Configure → lifecycle da rota", "zigbee_route_response_in", 520, 850);
grouped(groups.input, { id: "zigbee_route_scan_response_source", type: "mqtt in", z: TAB, g: groups.input,
  name: "FONTE: resposta networkmap", topic: "zigbee2mqtt/bridge/response/networkmap", qos: "1", datatype: "auto-detect",
  broker: MQTT, nl: false, rap: true, rh: 0, inputs: 0, x: 240, y: 790, wires: [["zigbee_route_scan_response_out"]] });
linkOut("zigbee_route_scan_response_out", groups.input, "Mapa → reconfiguração limitada", "zigbee_route_scan_response_in", 530, 790);
inject("zigbee_discovery_tick", groups.input, "Publicar discovery no startup", [{ p: "payload" }], 240, 930, [["zigbee_discovery"]], { once: true, onceDelay: "2" });
fn("zigbee_discovery", groups.input, "Adaptar discovery HA", "zigbee-discovery.js", 1, 500, 930, [["zigbee_discovery_out"]]);
linkOut("zigbee_discovery_out", groups.input, "Discovery → MQTT retained", "zigbee_discovery_in", 750, 930);

linkIn("zigbee_network_cycle_in", groups.network, "Receber observação, agenda ou TESTE", ["zigbee_network_cycle_out", "zigbee_tick_network_out", "zigbee_test_network_tick_out"], "zigbee_network_policy_load", 1250, 310);
fn("zigbee_network_policy_load", groups.network, "Carregar política canônica", "zigbee-policy-load.js", 1, 1430, 310, [["zigbee_network_policy_available"]]);
sw("zigbee_network_policy_available", groups.network, "Existe política válida?", "policy_available", "msg", [{ t: "true" }, { t: "else" }], 1700, 310, [["zigbee_network_state_read"], ["zigbee_network_policy_missing"]]);
terminal("zigbee_network_policy_missing", groups.network, "Falha fechada sem política", { fill: "red", shape: "ring", text: "política indisponível" }, 1850, 240);
fn("zigbee_network_state_read", groups.network, "Ler observação e estado persistente", "zigbee-network-state-read.js", 1, 1880, 390, [["zigbee_network_raw_switch"]]);
sw("zigbee_network_raw_switch", groups.network, "Observação atual é online, offline ou desconhecida?", "zigbee_raw_state", "msg", [{ t: "eq", v: "online", vt: "str" }, { t: "eq", v: "offline", vt: "str" }, { t: "else" }], 2160, 310, [["zigbee_network_online_incident"], ["zigbee_network_offline_incident"], ["zigbee_network_offline_incident"]]);
sw("zigbee_network_online_incident", groups.network, "Existe incidente para recuperar?", "zigbee_state.incident_open", "msg", [{ t: "true" }, { t: "else" }], 2440, 190, [["zigbee_network_recovery_stable"], ["zigbee_baseline_online"]]);
sw("zigbee_network_recovery_stable", groups.network, "Online estável atingiu 60 s?", "zigbee_stable_for_ms >= policy.recovery_confirmation_s * 1000", "jsonata", [{ t: "true" }, { t: "else" }], 2720, 145, [["zigbee_recover_online"], ["zigbee_mark_recovering"]]);
change("zigbee_recover_online", groups.network, "Confirmar recuperação", setAction("recover_online", "network_recovery"), 3010, 110, [["zigbee_network_mutate_out"]]);
change("zigbee_mark_recovering", groups.network, "Aguardar estabilidade de retorno", setAction("mark_recovering", "none"), 3010, 170, [["zigbee_network_mutate_out"]]);
change("zigbee_baseline_online", groups.network, "Estabelecer baseline online", setAction("baseline_online", "none"), 2720, 235, [["zigbee_network_mutate_top_out"]]);
linkOut("zigbee_network_mutate_top_out", groups.network, "Baseline → estado", "zigbee_network_mutate_in", 3140, 235);
sw("zigbee_network_offline_incident", groups.network, "Offline/desconhecido já é incidente aberto?", "zigbee_state.incident_open", "msg", [{ t: "true" }, { t: "else" }], 2440, 410, [["zigbee_network_reminder_due"], ["zigbee_network_failure_stable"]]);
sw("zigbee_network_reminder_due", groups.network, "Lembrete de 24 h está vencido?", "zigbee_now >= zigbee_next_reminder_ms", "jsonata", [{ t: "true" }, { t: "else" }], 2720, 355, [["zigbee_network_reminder"], ["zigbee_keep_offline"]]);
change("zigbee_network_reminder", groups.network, "Registrar lembrete devido", setAction("network_reminder", "network_reminder"), 3010, 330, [["zigbee_network_mutate_out"]]);
change("zigbee_keep_offline", groups.network, "Manter incidente sem duplicar", setAction("keep_offline", "none"), 3010, 390, [["zigbee_network_mutate_out"]]);
sw("zigbee_network_failure_stable", groups.network, "Offline estável atingiu 30 s?", "zigbee_stable_for_ms >= policy.failure_confirmation_s * 1000", "jsonata", [{ t: "true" }, { t: "else" }], 2720, 475, [["zigbee_open_failure"], ["zigbee_mark_checking"]]);
change("zigbee_open_failure", groups.network, "Abrir incidente confirmado", setAction("open_failure", "network_down"), 3010, 465, [["zigbee_network_mutate_out"]]);
change("zigbee_mark_checking", groups.network, "Aguardar confirmação ou fonte", setAction("mark_checking", "none"), 2720, 555, [["zigbee_network_mutate_bottom_out"]]);
linkOut("zigbee_network_mutate_bottom_out", groups.network, "Confirmação → estado", "zigbee_network_mutate_in", 3140, 555);
linkOut("zigbee_network_mutate_out", groups.network, "Decisão → mutação de estado", "zigbee_network_mutate_in", 3270, 310);
linkIn("zigbee_network_mutate_in", groups.network, "Receber decisão", ["zigbee_network_mutate_out", "zigbee_network_mutate_top_out", "zigbee_network_mutate_bottom_out"], "zigbee_network_episode", 3380, 310);
fn("zigbee_network_episode", groups.network, "Episódio", "zigbee-network-episode.js", 1, 3700, 300, [["zigbee_network_state_mutate"]]);
fn("zigbee_network_state_mutate", groups.network, "Transição", "zigbee-network-state-mutate.js", 1, 3590, 310, [["zigbee_network_finalize"]]);
fn("zigbee_network_finalize", groups.network, "Persistir e publicar", "zigbee-network-publish-build.js", 1, 3860, 310, [["zigbee_network_effect_out"]]);
linkOut("zigbee_network_effect_out", groups.network, "Estado canônico → fronteiras", "zigbee_network_effect_in", 4130, 310);

linkIn("zigbee_component_input_in", groups.component, "Receber disponibilidade ou TESTE", ["zigbee_component_input_out", "zigbee_test_component_out"], "zigbee_component_policy_load", 1250, 910);
fn("zigbee_component_policy_load", groups.component, "Carregar política canônica", "zigbee-policy-load.js", 1, 1450, 910, [["zigbee_component_policy_available"]]);
sw("zigbee_component_policy_available", groups.component, "Existe política válida?", "policy_available", "msg", [{ t: "true" }, { t: "else" }], 1660, 910, [["zigbee_component_normalize"], ["zigbee_component_policy_missing"]]);
terminal("zigbee_component_policy_missing", groups.component, "Falha fechada sem política", { fill: "red", shape: "ring", text: "política indisponível" }, 1880, 850);
fn("zigbee_component_normalize", groups.component, "Adaptar tópico e disponibilidade", "zigbee-component-normalize.js", 1, 1870, 990, [["zigbee_component_valid"]]);
sw("zigbee_component_valid", groups.component, "É availability online/offline válido?", "zigbee_component_valid", "msg", [{ t: "true" }, { t: "else" }], 2180, 910, [["zigbee_component_state_read"], ["zigbee_component_invalid"]]);
terminal("zigbee_component_invalid", groups.component, "Ignorar tópico ou valor inválido", { fill: "grey", shape: "ring", text: "componente ignorado" }, 2470, 850);
fn("zigbee_component_state_read", groups.component, "Ler incidente do componente", "zigbee-component-state-read.js", 1, 2470, 990, [["zigbee_component_availability_switch"]]);
sw("zigbee_component_availability_switch", groups.component, "Componente está online ou offline?", "zigbee_component_availability", "msg", [{ t: "eq", v: "offline", vt: "str" }, { t: "eq", v: "online", vt: "str" }], 2630, 910, [["zigbee_component_offline_incident"], ["zigbee_component_online_incident"]]);
sw("zigbee_component_offline_incident", groups.component, "Offline já foi notificado?", "zigbee_component_current.offline", "msg", [{ t: "true" }, { t: "else" }], 2910, 840, [["zigbee_component_touch"], ["zigbee_component_open"]]);
change("zigbee_component_touch", groups.component, "Atualizar presença sem duplicar", setComponentAction("touch", "none"), 3160, 810, [["zigbee_component_mutate_out"]]);
change("zigbee_component_open", groups.component, "Abrir incidente do componente", setComponentAction("open", "down"), 3160, 870, [["zigbee_component_mutate_out"]]);
sw("zigbee_component_online_incident", groups.component, "Havia incidente para encerrar?", "zigbee_component_current.offline", "msg", [{ t: "true" }, { t: "else" }], 2910, 990, [["zigbee_component_recover"], ["zigbee_component_baseline"]]);
change("zigbee_component_recover", groups.component, "Confirmar recuperação do componente", setComponentAction("recover", "recovery"), 3180, 965, [["zigbee_component_mutate_out"]]);
change("zigbee_component_baseline", groups.component, "Estabelecer baseline disponível", setComponentAction("baseline", "none"), 3180, 1025, [["zigbee_component_mutate_out"]]);
linkIn("zigbee_component_reminder_in", groups.component, "Receber agenda de lembretes", ["zigbee_tick_components_out", "zigbee_test_component_reminder_out"], "zigbee_component_reminder_policy_load", 1250, 1160);
fn("zigbee_component_reminder_policy_load", groups.component, "Carregar política para lembretes", "zigbee-policy-load.js", 1, 1450, 1160, [["zigbee_component_reminder_policy_available"]]);
sw("zigbee_component_reminder_policy_available", groups.component, "Política de lembrete existe?", "policy_available", "msg", [{ t: "true" }, { t: "else" }], 1750, 1160, [["zigbee_component_reminders_expand"], ["zigbee_component_policy_missing"]]);
fn("zigbee_component_reminders_expand", groups.component, "Enumerar incidentes persistidos", "zigbee-component-reminders-expand.js", 1, 2050, 1160, [["zigbee_component_reminder_offline"]]);
sw("zigbee_component_reminder_offline", groups.component, "Componente ainda está offline?", "zigbee_component_current.offline", "msg", [{ t: "true" }, { t: "else" }], 2360, 1160, [["zigbee_component_reminder_due"], ["zigbee_component_no_reminder"]]);
sw("zigbee_component_reminder_due", groups.component, "Lembrete de 24 h está vencido?", "zigbee_now >= zigbee_component_next_reminder_ms", "jsonata", [{ t: "true" }, { t: "else" }], 2460, 1240, [["zigbee_component_mark_reminder"], ["zigbee_component_no_reminder"]]);
change("zigbee_component_mark_reminder", groups.component, "Registrar lembrete do componente", setComponentAction("reminder", "reminder"), 2740, 1130, [["zigbee_component_reminder_mutate_out"]]);
linkOut("zigbee_component_reminder_mutate_out", groups.component, "Lembrete → estado", "zigbee_component_mutate_in", 3140, 1130);
terminal("zigbee_component_no_reminder", groups.component, "Sem lembrete devido", { fill: "grey", shape: "ring", text: "sem lembrete" }, 2740, 1200);
linkOut("zigbee_component_mutate_out", groups.component, "Decisão → estado do componente", "zigbee_component_mutate_in", 3440, 930);
linkIn("zigbee_component_mutate_in", groups.component, "Receber mutação", ["zigbee_component_mutate_out", "zigbee_component_reminder_mutate_out"], "zigbee_component_state_mutate", 3560, 930);
fn("zigbee_component_state_mutate", groups.component, "Persistir estado por componente", "zigbee-component-state-mutate.js", 1, 3790, 930, [["zigbee_component_diagnose"]]);
fn("zigbee_component_diagnose", groups.component, "Diagnosticar energia ou sinal (24 h)", "zigbee-component-diagnose.js", 1, 4080, 930, [["zigbee_component_effect_out"]]);
linkOut("zigbee_component_effect_out", groups.component, "Evento do componente → fronteira", "zigbee_component_effect_in", 4310, 930);

linkIn("zigbee_route_error_in", groups.component, "Receber falha Zigbee", ["zigbee_route_error_out"], "zigbee_route_policy_load", 1250, 1430);
fn("zigbee_route_policy_load", groups.component, "Carregar política de recuperação", "zigbee-policy-load.js", 1, 1480, 1430, [["zigbee_route_policy_available"]]);
sw("zigbee_route_policy_available", groups.component, "Política de recuperação existe?", "policy_available", "msg", [{ t: "true" }, { t: "else" }], 1740, 1430, [["zigbee_route_state_read"], ["zigbee_route_policy_missing"]]);
terminal("zigbee_route_policy_missing", groups.component, "Falha fechada sem política", { fill: "red", shape: "ring", text: "política indisponível" }, 2010, 1370);
fn("zigbee_route_state_read", groups.component, "Ler lifecycle da rota", "zigbee-route-state-read.js", 1, 2010, 1490, [["zigbee_route_decision"]]);
sw("zigbee_route_decision", groups.component, "Abrir, repetir, esgotar ou deduplicar?", '(($exists(zigbee_route_current.pending_transaction) and zigbee_route_current.pending_transaction != null) or zigbee_route_current.native_completion_state = "pending" or zigbee_route_current.native_completion_state = "unknown") ? "duplicate" : (zigbee_route_current.incident_open != true ? "open" : (zigbee_route_deadline != null and zigbee_route_now >= zigbee_route_deadline ? (zigbee_route_current.attempts < policy.route_recovery_max_attempts ? ((zigbee_route_current.native_completion_state = "terminal" and $type(zigbee_route_current.last_terminal_transaction) = "string" and (zigbee_route_current.last_terminal_stage = "networkmap" or zigbee_route_current.last_terminal_stage = "configure") and (zigbee_route_current.last_terminal_status = "ok" or zigbee_route_current.last_terminal_status = "error")) ? "retry" : "duplicate") : (zigbee_route_current.exhaustion_notified != true ? "exhausted" : "duplicate")) : "duplicate"))', "jsonata", [{ t: "eq", v: "open", vt: "str" }, { t: "eq", v: "retry", vt: "str" }, { t: "eq", v: "exhausted", vt: "str" }, { t: "else" }], 2290, 1430, [["zigbee_route_open"], ["zigbee_route_retry"], ["zigbee_route_exhausted_out"], ["zigbee_route_touch"]]);
change("zigbee_route_open", groups.component, "Abrir incidente e tentativa 1", [
  { t: "set", p: "zigbee_route_action", pt: "msg", to: "open", tot: "str" },
  { t: "set", p: "zigbee_route_event", pt: "msg", to: "route_failure", tot: "str" },
], 2590, 1360, [["zigbee_route_state_mutate"]]);
change("zigbee_route_retry", groups.component, "Autorizar nova tentativa", [
  { t: "set", p: "zigbee_route_action", pt: "msg", to: "retry", tot: "str" },
  { t: "set", p: "zigbee_route_event", pt: "msg", to: "route_retry", tot: "str" },
], 2590, 1430, [["zigbee_route_state_mutate"]]);
change("zigbee_route_touch", groups.component, "Deduplicar durante cooldown", [
  { t: "set", p: "zigbee_route_action", pt: "msg", to: "touch", tot: "str" },
  { t: "set", p: "zigbee_route_event", pt: "msg", to: "none", tot: "str" },
], 2590, 1500, [["zigbee_route_state_mutate"]]);
fn("zigbee_route_state_mutate", groups.component, "Persistir lifecycle da rota", "zigbee-route-state-mutate.js", 1, 2920, 1430, [["zigbee_route_event_switch"]]);
sw("zigbee_route_event_switch", groups.component, "Alertar, recuperar ou encerrar?", "zigbee_route_event", "msg", [
  { t: "eq", v: "route_failure", vt: "str" }, { t: "eq", v: "route_retry", vt: "str" },
  { t: "eq", v: "route_recovery_failed", vt: "str" }, { t: "eq", v: "route_recovery", vt: "str" }, { t: "else" },
], 3220, 1430, [["zigbee_route_notification_build", "zigbee_route_recovery_request_build"], ["zigbee_route_recovery_request_build"], ["zigbee_route_notification_build"], ["zigbee_route_notification_build"], ["zigbee_route_no_event"]]);
fn("zigbee_route_notification_build", groups.component, "Catálogo de rota PT/EN", "zigbee-route-notification-build.js", 1, 3510, 1370, [["zigbee_route_diagnosis_text"]]);
fn("zigbee_route_diagnosis_text", groups.component, "Caminho da rota PT/EN", "zigbee-route-diagnosis-text.js", 1, 3840, 1370, [["zigbee_route_notification_out"]]);
linkOut("zigbee_route_notification_out", groups.component, "Alerta de rota → gate único", "zigbee_component_notification_route_in", 4070, 1370);
fn("zigbee_route_recovery_request_build", groups.component, "Montar consulta oficial de rotas", "zigbee-route-recovery-request-build.js", 1, 3520, 1490, [["zigbee_route_recovery_test_gate"]]);
sw("zigbee_route_recovery_test_gate", groups.component, "Varredura pertence a TESTE?", "_zigbee_test", "msg", [{ t: "true" }, { t: "else" }], 3820, 1490, [["zigbee_route_recovery_dry_out"], ["zigbee_route_recovery_mqtt"]]);
linkOut("zigbee_route_recovery_dry_out", groups.component, "Networkmap TESTE → dry-run", "zigbee_dry_in", 4100, 1450);
grouped(groups.component, { id: "zigbee_route_recovery_mqtt", type: "mqtt out", z: TAB, g: groups.component,
  name: "EFEITO: reconstruir mapa de rotas", topic: "", qos: "1", retain: "false", respTopic: "", contentType: "",
  userProps: "", correl: "", expiry: "", broker: MQTT, x: 4110, y: 1530, wires: [] });
terminal("zigbee_route_no_event", groups.component, "Sem novo efeito de rota", { fill: "grey", shape: "ring", text: "dedupe/cooldown" }, 4450, 1600);

linkIn("zigbee_route_scan_response_in", groups.component, "Receber mapa consultado", ["zigbee_route_scan_response_out", "zigbee_test_route_scan_response_out"], "zigbee_route_scan_policy_load", 1250, 1650);
fn("zigbee_route_scan_policy_load", groups.component, "Carregar política da varredura", "zigbee-policy-load.js", 1, 1510, 1650, [["zigbee_route_scan_policy_available"]]);
sw("zigbee_route_scan_policy_available", groups.component, "Política existe para correlacionar mapa?", "policy_available", "msg", [{ t: "true" }, { t: "else" }], 1780, 1650, [["zigbee_route_scan_response_normalize"], ["zigbee_route_scan_response_invalid"]]);
fn("zigbee_route_scan_response_normalize", groups.component, "Correlacionar mapa de rotas", "zigbee-route-response-normalize.js", 1, 2050, 1650, [["zigbee_route_scan_response_valid"]]);
sw("zigbee_route_scan_response_valid", groups.component, "Mapa pertence ao processo?", "zigbee_route_response_valid", "msg", [{ t: "true" }, { t: "else" }], 2310, 1650, [["zigbee_route_scan_response_status"], ["zigbee_route_scan_response_invalid"]]);
sw("zigbee_route_scan_response_status", groups.component, "Varredura de rotas concluiu?", 'zigbee_route_response_status = "ok" and zigbee_route_response_reconcile_only != true', "jsonata", [{ t: "true" }, { t: "else" }], 2570, 1610, [["zigbee_route_configure_request_build"], ["zigbee_route_scan_failed"]]);
fn("zigbee_route_configure_request_build", groups.component, "Montar reconfiguração do dispositivo", "zigbee-route-configure-request-build.js", 1, 2860, 1580, [["zigbee_route_configure_test_gate"]]);
sw("zigbee_route_configure_test_gate", groups.component, "Configure pertence a TESTE?", "_zigbee_test", "msg", [{ t: "true" }, { t: "else" }], 3160, 1580, [["zigbee_route_configure_dry_out"], ["zigbee_route_configure_mqtt"]]);
linkOut("zigbee_route_configure_dry_out", groups.component, "Configure TESTE → dry-run", "zigbee_dry_in", 3440, 1550);
grouped(groups.component, { id: "zigbee_route_configure_mqtt", type: "mqtt out", z: TAB, g: groups.component,
  name: "EFEITO: reconfigurar dispositivo", topic: "", qos: "1", retain: "false", respTopic: "", contentType: "",
  userProps: "", correl: "", expiry: "", broker: MQTT, x: 3460, y: 1620, wires: [] });
change("zigbee_route_scan_failed", groups.component, "Registrar falha da varredura", [
  { t: "set", p: "zigbee_route_action", pt: "msg", to: "recovery_failed", tot: "str" },
  { t: "set", p: "zigbee_route_event", pt: "msg", to: "route_recovery_failed", tot: "str" },
], 2860, 1650, [["zigbee_route_state_mutate"]]);
terminal("zigbee_route_scan_response_invalid", groups.component, "Ignorar mapa não correlacionado", { fill: "grey", shape: "ring", text: "mapa ignorado" }, 2570, 1680);

linkIn("zigbee_route_response_in", groups.component, "Receber resposta de reconfiguração", ["zigbee_route_response_out", "zigbee_test_route_response_out"], "zigbee_route_response_policy_load", 1250, 1780);
fn("zigbee_route_response_policy_load", groups.component, "Carregar política da resposta", "zigbee-policy-load.js", 1, 1510, 1780, [["zigbee_route_response_policy_available"]]);
sw("zigbee_route_response_policy_available", groups.component, "Política existe para correlacionar?", "policy_available", "msg", [{ t: "true" }, { t: "else" }], 1770, 1780, [["zigbee_route_response_normalize"], ["zigbee_route_response_invalid"]]);
fn("zigbee_route_response_normalize", groups.component, "Correlacionar resposta", "zigbee-route-response-normalize.js", 1, 2040, 1780, [["zigbee_route_response_valid"]]);
sw("zigbee_route_response_valid", groups.component, "Resposta pertence ao processo?", "zigbee_route_response_valid", "msg", [{ t: "true" }, { t: "else" }], 2300, 1780, [["zigbee_route_response_status"], ["zigbee_route_response_invalid"]]);
sw("zigbee_route_response_status", groups.component, "Reconfiguração concluiu?", 'zigbee_route_response_status = "ok" and zigbee_route_response_reconcile_only != true', "jsonata", [{ t: "true" }, { t: "else" }], 2560, 1740, [["zigbee_route_recovered"], ["zigbee_route_recovery_failed"]]);
change("zigbee_route_recovered", groups.component, "Configure aceito: aguardar evidência", [
  { t: "set", p: "zigbee_route_action", pt: "msg", to: "verify", tot: "str" },
  { t: "set", p: "zigbee_route_event", pt: "msg", to: "none", tot: "str" },
], 2840, 1710, [["zigbee_route_state_mutate"]]);
change("zigbee_route_recovery_failed", groups.component, "Registrar falha e cooldown", [
  { t: "set", p: "zigbee_route_action", pt: "msg", to: "recovery_failed", tot: "str" },
  { t: "set", p: "zigbee_route_event", pt: "msg", to: "route_recovery_failed", tot: "str" },
], 2840, 1810, [["zigbee_route_state_mutate"]]);
terminal("zigbee_route_response_invalid", groups.component, "Ignorar resposta não correlacionada", { fill: "grey", shape: "ring", text: "resposta ignorada" }, 2570, 1890);

linkIn("zigbee_network_effect_in", groups.effect, "Receber estado da rede", "zigbee_network_effect_out", "zigbee_phase_switch", 5190, 250);
nodes.find(n => n.id === "zigbee_network_effect_in").wires[0].push("zigbee_network_event_switch", "zigbee_publications_expand", "zigbee_bridge_coverage", "zigbee_smlight_beat");
fn("zigbee_bridge_coverage", groups.effect, "Queda atual para SMLIGHT", "zigbee-bridge-coverage.js", 0, 460, 2950, []);
fn("zigbee_smlight_beat", groups.effect, "Contar os ciclos de 10 s", "zigbee-smlight-beat.js", 0, 460, 3095, []);
fn("zigbee_mobile_receipt", groups.effect, "Aceite do alerta da ponte", "zigbee-mobile-receipt.js", 0, 2700, 2720, []);
sw("zigbee_phase_switch", groups.effect, "Estado canônico: online, offline ou transição?", "zigbee_state.phase", "msg", [{ t: "eq", v: "online", vt: "str" }, { t: "eq", v: "offline", vt: "str" }, { t: "else" }], 5430, 120, [["zigbee_status_online"], ["zigbee_status_offline"], ["zigbee_status_transition"]]);
terminal("zigbee_status_online", groups.effect, "OBSERVAR: rede online", { fill: "green", shape: "dot", text: "Zigbee online" }, 5690, 70);
terminal("zigbee_status_offline", groups.effect, "OBSERVAR: rede offline", { fill: "red", shape: "ring", text: "Zigbee offline" }, 5690, 120);
terminal("zigbee_status_transition", groups.effect, "OBSERVAR: confirmação", { fill: "yellow", shape: "ring", text: "confirmando Zigbee" }, 5690, 170);
sw("zigbee_network_event_switch", groups.effect, "Há queda, lembrete ou recuperação?", "zigbee_event", "msg", [{ t: "eq", v: "network_down", vt: "str" }, { t: "eq", v: "network_reminder", vt: "str" }, { t: "eq", v: "network_recovery", vt: "str" }, { t: "else" }], 5450, 300, [["zigbee_network_notification_build"], ["zigbee_network_notification_build"], ["zigbee_network_notification_build"], ["zigbee_no_notification"]]);
fn("zigbee_network_notification_build", groups.effect, "Catálogo de rede PT/EN", "zigbee-network-notification-build.js", 1, 5710, 285, [["zigbee_notification_test_gate"]]);
terminal("zigbee_no_notification", groups.effect, "Sem novo alerta", { fill: "grey", shape: "ring", text: "sem notificação nova" }, 5710, 350);
fn("zigbee_publications_expand", groups.effect, "Expandir 3 publicações MQTT", "zigbee-publications-expand.js", 1, 5440, 465, [["zigbee_publication_test_gate"]]);
sw("zigbee_publication_test_gate", groups.effect, "Publicação pertence a TESTE?", "_zigbee_test", "msg", [{ t: "true" }, { t: "else" }], 5720, 465, [["zigbee_publication_dry_out"], ["zigbee_mqtt_publish"]]);
linkOut("zigbee_publication_dry_out", groups.effect, "MQTT TESTE → dry-run", "zigbee_dry_in", 5980, 440);
linkIn("zigbee_discovery_in", groups.effect, "Receber discovery HA", "zigbee_discovery_out", "zigbee_mqtt_publish", 5720, 540);
grouped(groups.effect, { id: "zigbee_mqtt_publish", type: "mqtt out", z: TAB, g: groups.effect,
  name: "EFEITO: publicar MQTT retained", topic: "", qos: "1", retain: "true", respTopic: "", contentType: "",
  userProps: "", correl: "", expiry: "", broker: MQTT, x: 6200, y: 500, wires: [] });
linkIn("zigbee_component_effect_in", groups.effect, "Receber evento de componente", "zigbee_component_effect_out", "zigbee_component_event_switch", 5190, 760);
sw("zigbee_component_event_switch", groups.effect, "Há queda, retorno ou lembrete de componente?", "zigbee_component_event", "msg", [{ t: "eq", v: "down", vt: "str" }, { t: "eq", v: "recovery", vt: "str" }, { t: "eq", v: "reminder", vt: "str" }, { t: "else" }], 5460, 760, [["zigbee_component_notification_build"], ["zigbee_component_notification_build"], ["zigbee_component_notification_build"], ["zigbee_component_no_event"]]);
fn("zigbee_component_notification_build", groups.effect, "Catálogo de dispositivo PT/EN", "zigbee-component-notification-build.js", 1, 5750, 745, [["zigbee_component_diagnosis_text"]]);
nodes.find(n => n.id === "zigbee_component_notification_build").info = "Disponibilidade e rota são contratos independentes. O retorno de disponibilidade mantém o incidente de rota e informa quando ele segue pendente; não comprova comandos. Mesmas decisões e fronteira dry-run de produção.";
fn("zigbee_component_diagnosis_text", groups.effect, "Diagnóstico PT/EN", "zigbee-component-diagnosis-text.js", 1, 2260, 3020, [["zigbee_component_notification_route_out"]]);
linkOut("zigbee_component_notification_route_out", groups.effect, "Alerta de componente → gate único", "zigbee_component_notification_route_in", 2490, 3020);
linkIn("zigbee_component_notification_route_in", groups.effect, "Receber alerta de componente ou rota", ["zigbee_component_notification_route_out", "zigbee_route_notification_out"], "zigbee_lighting_notice", 5880, 365);
fn("zigbee_lighting_notice", groups.effect, "Aviso ativo?", "zigbee-lighting-notice.js", 1, 1000, 2935, [["zigbee_notification_test_gate"]]);
terminal("zigbee_component_no_event", groups.effect, "Componente sem transição", { fill: "grey", shape: "ring", text: "dedupe ativo" }, 5750, 820);
sw("zigbee_notification_test_gate", groups.effect, "Alerta pertence a TESTE?", "_zigbee_test", "msg", [{ t: "true" }, { t: "else" }], 6060, 300, [["zigbee_notification_dry_out"], ["zigbee_notify_effect"]]);
grouped(groups.effect, { id: "zigbee_notify_effect", type: "change", z: TAB, g: groups.effect,
  name: "Solicitar canais canônicos", rules: [], action: "", property: "", from: "", to: "", reg: false, x: 6500, y: 300, wires: [[]] });
linkOut("zigbee_notification_dry_out", groups.effect, "Alerta TESTE → dry-run", "zigbee_dry_in", 6300, 380);

grouped(groups.test, { id: "zigbee_test_note", type: "comment", z: TAB, g: groups.test,
  name: "Ordem: reset; rede 2–8; componente 9–12; rota 13–19. Todo efeito termina em dry-run.",
  info: "Os eventos sintéticos atravessam parsing, política, estado persistente isolado, limiares, dedupe, cooldown, varredura de rotas, reconfiguração, correlação de respostas e as mesmas fronteiras finais da produção.", x: 1380, y: 2060, wires: [] });
inject("zigbee_test_reset", groups.test, "TESTE 1: reset", [{ p: "_zigbee_test", v: "true", vt: "bool" }], 170, 2150, [["zigbee_test_reset_state"]]);
fn("zigbee_test_reset_state", groups.test, "Resetar apenas estado sintético", "zigbee-test-reset.js", 0, 410, 2150, []);
const t0 = Date.UTC(2026, 0, 1, 0, 0, 0);
for (const [id, name, payload, at, y] of [
  ["zigbee_test_net_online", "TESTE 2: rede online", "online", t0, 2150],
  ["zigbee_test_net_offline", "TESTE 3: iniciar offline", "offline", t0 + 10000, 2205],
  ["zigbee_test_net_online_recovery", "TESTE 6: iniciar retorno", "online", t0 + 50000, 2370],
]) inject(id, groups.test, name, [{ p: "payload", v: payload, vt: "str" }, { p: "monitor_now", v: String(at), vt: "num" }, { p: "_zigbee_test", v: "true", vt: "bool" }], 720, y, [["zigbee_test_network_input_out"]]);
linkOut("zigbee_test_network_input_out", groups.test, "Estado TESTE → mesma fonte", "zigbee_test_network_input_in", 1000, 2220);
for (const [id, name, at, y] of [
  ["zigbee_test_net_29", "TESTE 4: 29 s offline", t0 + 39000, 2260],
  ["zigbee_test_net_30", "TESTE 5: 30 s offline", t0 + 40000, 2315],
  ["zigbee_test_net_59", "TESTE 7: 59 s online", t0 + 109000, 2425],
  ["zigbee_test_net_60", "TESTE 8: 60 s online", t0 + 110000, 2480],
]) inject(id, groups.test, name, [{ p: "monitor_now", v: String(at), vt: "num" }, { p: "_zigbee_test", v: "true", vt: "bool" }], 1250, y, [["zigbee_test_network_tick_out"]]);
linkOut("zigbee_test_network_tick_out", groups.test, "Tick TESTE → mesma decisão", "zigbee_network_cycle_in", 1530, 2370);
for (const [id, name, payload, at, y] of [
  ["zigbee_test_component_down", "TESTE 9: componente offline", "offline", t0, 2150],
  ["zigbee_test_component_duplicate", "TESTE 10: offline duplicado", "offline", t0 + 1000, 2210],
  ["zigbee_test_component_up", "TESTE 12: componente online", "online", t0 + 86401000, 2425],
]) inject(id, groups.test, name, [{ p: "payload", v: payload, vt: "str" }, { p: "topic", v: "zigbee2mqtt/teste_visual/availability", vt: "str" }, { p: "monitor_now", v: String(at), vt: "num" }, { p: "_zigbee_test", v: "true", vt: "bool" }], 1910, y, [["zigbee_test_component_out"]]);
linkOut("zigbee_test_component_out", groups.test, "Componente TESTE → mesma fonte", "zigbee_component_input_in", 2220, 2220);
inject("zigbee_test_component_reminder", groups.test, "TESTE 11: lembrete após 24 h", [{ p: "monitor_now", v: String(t0 + 86400000), vt: "num" }, { p: "_zigbee_test", v: "true", vt: "bool" }], 1930, 2370, [["zigbee_test_component_reminder_out"]]);
linkOut("zigbee_test_component_reminder_out", groups.test, "Tick TESTE → lembretes", "zigbee_component_reminder_in", 2240, 2370);
const routeT0 = t0 + 200000;
const routeTestMessage = "Publish 'set' 'state' to 'teste_rota' failed: Data request failed with error: 'MAC_NO_ACK' (0xe9)";
for (const [id, name, at, y] of [
  ["zigbee_test_route_failure", "TESTE 13: MAC_NO_ACK", routeT0, 2150],
  ["zigbee_test_route_duplicate", "TESTE 14: erro duplicado", routeT0 + 1000, 2210],
  ["zigbee_test_route_retry", "TESTE 17: retry após cooldown", routeT0 + 902000, 2370],
]) inject(id, groups.test, name, [{ p: "payload", v: JSON.stringify({ level: "error", message: routeTestMessage }), vt: "json" }, { p: "monitor_now", v: String(at), vt: "num" }, { p: "_zigbee_test", v: "true", vt: "bool" }], 2630, y, [["zigbee_test_route_error_out"]]);
linkOut("zigbee_test_route_error_out", groups.test, "Erro TESTE → mesma recuperação", "zigbee_test_route_log_in", 2920, 2220);
linkIn("zigbee_test_route_log_in", groups.input, "Log TESTE → normalização real", "zigbee_test_route_error_out", "zigbee_route_error_normalize", 410, 1230);
const routeTestKey = "teste_rota_59894ed5";
for (const [id, name, transaction, at, y] of [
  ["zigbee_test_route_scan_response", "TESTE 15: mapa consultado", `nodered-zigbee-route-test-${routeTestKey}-${routeT0}`, routeT0 + 1500, 2260],
  ["zigbee_test_route_scan_retry_response", "TESTE 18: novo mapa consultado", `nodered-zigbee-route-test-${routeTestKey}-${routeT0 + 902000}`, routeT0 + 902500, 2410],
]) inject(id, groups.test, name, [{ p: "payload", v: JSON.stringify({ status: "ok", transaction }), vt: "json" }, { p: "topic", v: "zigbee2mqtt/bridge/response/networkmap", vt: "str" }, { p: "_zigbee_test", v: "true", vt: "bool" }, { p: "monitor_now", v: String(at), vt: "num" }], 3270, y, [["zigbee_test_route_scan_response_out"]]);
linkOut("zigbee_test_route_scan_response_out", groups.test, "Mapa TESTE → mesma recuperação", "zigbee_route_scan_response_in", 3570, 2320);
for (const [id, name, status, transaction, at, y] of [
  ["zigbee_test_route_failed_response", "TESTE 16: configure falhou", "error", `nodered-zigbee-route-test-${routeTestKey}-${routeT0}`, routeT0 + 2000, 2320],
  ["zigbee_test_route_success_response", "TESTE 19: configure concluiu", "ok", `nodered-zigbee-route-test-${routeTestKey}-${routeT0 + 902000}`, routeT0 + 903000, 2470],
]) inject(id, groups.test, name, [{ p: "payload", v: JSON.stringify({ status, transaction, ...(status === "error" ? { error: "NWK_NO_ROUTE" } : {}) }), vt: "json" }, { p: "topic", v: "zigbee2mqtt/bridge/response/device/configure", vt: "str" }, { p: "_zigbee_test", v: "true", vt: "bool" }, { p: "monitor_now", v: String(at), vt: "num" }], 3270, y, [["zigbee_test_route_response_out"]]);
linkOut("zigbee_test_route_response_out", groups.test, "Resposta TESTE → mesmo lifecycle", "zigbee_route_response_in", 3560, 2370);
linkIn("zigbee_dry_in", groups.test, "Receber qualquer efeito TESTE", ["zigbee_notification_dry_out", "zigbee_publication_dry_out", "zigbee_route_recovery_dry_out", "zigbee_route_configure_dry_out"], "zigbee_dry_run_terminal", 4000, 2220);
fn("zigbee_dry_run_terminal", groups.test, "TESTE FINAL: efeito bloqueado", "zigbee-dry-run.js", 0, 4270, 2220, []);

// Startup and recovery decisions stay visible and reuse the original final gates.
const settle = group("grp_zigbee_stabilization", "5. Retomada: ponte estável, confirmação e evidência real", 64, 3300, 4600, 780, "#0f766e", "#ccfbf1");
const get = id => nodes.find(n => n.id === id);
linkOut("zigbee_route_exhausted_out", groups.component, "Limite atingido → alerta final", "zigbee_route_exhausted_in", 2490, 1540);
linkIn("zigbee_route_exhausted_in", settle, "Tentativas esgotadas sem resposta", "zigbee_route_exhausted_out", "zigbee_route_exhausted", 1600, 3820);
change("zigbee_route_exhausted", settle, "Registrar esgotamento uma única vez", [
  { t: "set", p: "zigbee_route_action", pt: "msg", to: "recovery_failed", tot: "str" },
  { t: "set", p: "zigbee_route_event", pt: "msg", to: "route_recovery_failed", tot: "str" }
], 1900, 3820, [["zigbee_route_exhausted_return"]]);
linkOut("zigbee_route_exhausted_return", settle, "Esgotamento → persistência", "zigbee_route_confirm_in", 2190, 3820);
const ready = "zigbee_boot_age_ms >= policy.startup_grace_s * 1000 and zigbee_bridge_online and zigbee_bridge_stable_ms >= policy.recovery_confirmation_s * 1000";
get("zigbee_network_state_read").initialize = 'flow.set("zigbee_boot_at", Date.now(), "memoryOnly"); flow.set("zigbee_bridge_observation", undefined, "memoryOnly"); flow.set("zigbee_route_live", {}, "memoryOnly");';
// Preserve the 10 s cadence and evaluate buffered observations without new MQTT messages.
get("zigbee_tick").wires[0].push("zigbee_settle_tick_out");
linkOut("zigbee_settle_tick_out", groups.input, "Agenda → retomada", "zigbee_settle_tick_in", 750, 940);
linkIn("zigbee_settle_tick_in", settle, "Agenda e TESTE de retomada", ["zigbee_settle_tick_out", "zigbee_settle_test_tick_out"], "zigbee_route_cycle_expand", 110, 3380);
fn("zigbee_route_cycle_expand", settle, "Enumerar rotas e erros pendentes", "zigbee-route-cycle-expand.js", 1, 330, 3380, [["zigbee_settle_route_out"]]);
linkOut("zigbee_settle_route_out", settle, "Rotas → política existente", "zigbee_route_error_in", 570, 3380);
get("zigbee_route_error_in").links.push("zigbee_settle_route_out");
get("zigbee_settle_tick_in").wires[0].push("zigbee_component_cycle_expand");
fn("zigbee_component_cycle_expand", settle, "Reavaliar disponibilidade observada", "zigbee-component-cycle-expand.js", 1, 340, 3450, [["zigbee_settle_component_out"]]);
linkOut("zigbee_settle_component_out", settle, "Componentes → normalização", "zigbee_component_input_in", 580, 3450);
get("zigbee_component_input_in").links.push("zigbee_settle_component_out");
get("zigbee_route_policy_available").wires[0] = ["zigbee_route_ready_out"];
linkOut("zigbee_route_ready_out", groups.component, "Rota → estabilidade da ponte", "zigbee_route_ready_in", 1940, 1470);
linkIn("zigbee_route_ready_in", settle, "Erros e ciclos de rota", "zigbee_route_ready_out", "zigbee_route_observation", 110, 3540);
fn("zigbee_route_observation", settle, "Guardar erro até a ponte estabilizar", "zigbee-route-observation.js", 1, 340, 3540, [["zigbee_route_startup_facts"]]);
fn("zigbee_route_startup_facts", settle, "Ler idade do runtime e da ponte", "zigbee-startup-facts.js", 1, 640, 3540, [["zigbee_route_ready"]]);
sw("zigbee_route_ready", settle, "Startup 180 s e ponte online 60 s?", ready, "jsonata", [{ t: "true" }], 950, 3540, [["zigbee_route_read_out"]]);
linkOut("zigbee_route_read_out", settle, "Ponte pronta → lifecycle da rota", "zigbee_route_read_in", 1200, 3540);
linkIn("zigbee_route_read_in", groups.component, "Rota pronta", "zigbee_route_read_out", "zigbee_route_state_read", 1810, 1490);
get("zigbee_route_state_read").wires = [["zigbee_route_verify_out"]];
linkOut("zigbee_route_verify_out", groups.component, "Lifecycle → prova de recuperação", "zigbee_route_verify_in", 2190, 1520);
linkIn("zigbee_route_verify_in", settle, "Lifecycle atual", "zigbee_route_verify_out", "zigbee_route_verification_facts", 110, 3630);
fn("zigbee_route_verification_facts", settle, "Ler comunicação após janela estável", "zigbee-route-verification-facts.js", 1, 370, 3630, [["zigbee_route_verified"]]);
sw("zigbee_route_verified", settle, "Verificando + 300 s + dados novos?", 'zigbee_route_tick = true and zigbee_route_current.incident_open = true and zigbee_route_verification_started and zigbee_route_verification_age_ms >= policy.route_stability_s * 1000 and zigbee_route_live_after_window', "jsonata", [{ t: "true" }, { t: "else" }], 700, 3630, [["zigbee_route_confirm"], ["zigbee_route_decide_out"]]);
change("zigbee_route_confirm", settle, "Confirmar recuperação comprovada", [
  { t: "set", p: "zigbee_route_action", pt: "msg", to: "recovered", tot: "str" },
  { t: "set", p: "zigbee_route_event", pt: "msg", to: "route_recovery", tot: "str" }
], 1040, 3600, [["zigbee_route_confirm_out"]]);
linkOut("zigbee_route_confirm_out", settle, "Recuperação → persistência", "zigbee_route_confirm_in", 1290, 3600);
linkIn("zigbee_route_confirm_in", groups.component, "Recuperação comprovada", ["zigbee_route_confirm_out", "zigbee_route_exhausted_return"], "zigbee_route_state_mutate", 2770, 1400);
linkOut("zigbee_route_decide_out", settle, "Ainda aberto → decisão limitada", "zigbee_route_decide_in", 990, 3680);
linkIn("zigbee_route_decide_in", groups.component, "Rota ainda aberta", "zigbee_route_decide_out", "zigbee_route_decision", 2110, 1430);
get("zigbee_component_availability").wires[0].push("zigbee_live_out");
linkOut("zigbee_live_out", groups.input, "Dados MQTT → evidência de rota", "zigbee_live_in", 750, 1020);
linkIn("zigbee_live_in", settle, "Publicações e TESTE sem retained", ["zigbee_live_out", "zigbee_settle_test_live_out"], "zigbee_route_telemetry", 110, 3760);
get("zigbee_live_in").wires[0].push("zigbee_announce_store", "zigbee_network_sample");
fn("zigbee_network_sample", settle, "Amostra de coleta MQTT", "zigbee-network-sample.js", 0, 400, 3695, []);
fn("zigbee_announce_store", settle, "Guardar reinício anunciado pelo módulo", "zigbee-announce-store.js", 0, 400, 3830, []);
fn("zigbee_route_telemetry", settle, "Guardar somente dados novos do dispositivo", "zigbee-route-telemetry.js", 0, 400, 3760, []);
// Components now require continuous availability; saved incidents alone cannot recover.
get("zigbee_component_valid").wires[0] = ["zigbee_component_settle_out"];
linkOut("zigbee_component_settle_out", groups.component, "Disponibilidade → confirmação", "zigbee_component_settle_in", 2340, 940);
linkIn("zigbee_component_settle_in", settle, "Disponibilidade normalizada", "zigbee_component_settle_out", "zigbee_component_observation", 1600, 3380);
fn("zigbee_component_observation", settle, "Guardar estado e início da estabilidade", "zigbee-component-observation.js", 1, 1890, 3380, [["zigbee_component_startup_facts"]]);
fn("zigbee_component_startup_facts", settle, "Ler retomada do runtime e da ponte", "zigbee-startup-facts.js", 1, 2240, 3380, [["zigbee_component_ready"]]);
sw("zigbee_component_ready", settle, "Ponte pronta e componente estável?", ready + ' and zigbee_component_stable_ms >= (zigbee_component_availability = "offline" ? policy.failure_confirmation_s : policy.recovery_confirmation_s) * 1000', "jsonata", [{ t: "true" }], 2600, 3380, [["zigbee_component_read_out"]]);
linkOut("zigbee_component_read_out", settle, "Componente confirmado → lifecycle", "zigbee_component_read_in", 2890, 3380);
linkIn("zigbee_component_read_in", groups.component, "Disponibilidade confirmada", "zigbee_component_read_out", "zigbee_component_state_read", 2270, 1000);
// Network startup grace is explicit in its existing temporal gates.
get("zigbee_network_failure_stable").property = "zigbee_boot_age_ms >= policy.startup_grace_s * 1000 and zigbee_stable_for_ms >= policy.failure_confirmation_s * 1000 and zigbee_maintenance_hold != true";
get("zigbee_network_failure_stable").name = "Startup concluído, fora da manutenção e queda confirmada?";
get("zigbee_network_recovery_stable").property = "zigbee_boot_age_ms >= policy.startup_grace_s * 1000 and zigbee_stable_for_ms >= policy.recovery_confirmation_s * 1000";
get("zigbee_network_reminder_due").property = "zigbee_boot_age_ms >= policy.startup_grace_s * 1000 and zigbee_now >= zigbee_next_reminder_ms";
get("zigbee_component_reminder_due").property = "zigbee_component_observed_offline and zigbee_now >= zigbee_component_next_reminder_ms";
inject("zigbee_settle_test_tick", settle, "TESTE 20: avaliar estabilidade", [{ p: "monitor_now", v: String(routeT0 + 1204000), vt: "num" }, { p: "_zigbee_test", v: "true", vt: "bool" }], 1870, 3500, [["zigbee_settle_test_tick_out"]]);
linkOut("zigbee_settle_test_tick_out", settle, "Tick TESTE → mesma retomada", "zigbee_settle_tick_in", 2160, 3500);
inject("zigbee_settle_test_live", settle, "TESTE 21: dados novos após janela", [{ p: "topic", v: "zigbee2mqtt/teste_rota", vt: "str" }, { p: "payload", v: '{"state":"ON"}', vt: "json" }, { p: "monitor_now", v: String(routeT0 + 1204000), vt: "num" }, { p: "_zigbee_test", v: "true", vt: "bool" }], 1880, 3570, [["zigbee_settle_test_live_out"]]);
linkOut("zigbee_settle_test_live_out", settle, "Dados TESTE → mesma evidência", "zigbee_live_in", 2170, 3570);
grouped(settle, { id: "zigbee_settle_note", type: "comment", z: TAB, g: settle, name: "TESTE: reset → ponte online → erro → mapa → configure → 20 (silêncio) → 21 → 20 (recuperação).", info: "Retained não confirma rota. Repita MAC_NO_ACK ou NWK_NO_ROUTE durante a janela: o incidente e limite de tentativas devem continuar. Nenhum teste chama MQTT ou notificação real.", x: 2320, y: 3660, wires: [] });
installZigbeePathFlow({nodes,group,fn,inject,sw,change,linkOut,linkIn,grouped,source});
next.push(...nodes);
const desired = installNotificationHubs(next);
const reconciled=reconcileGeneratedFlows(originalFlows, desired, { isOwned: owned, shouldUpdate: node => owned(node) });
// The new path subflow owns its geometry; established canvases retain theirs.
for(const n of reconciled.filter(n=>n.id.startsWith("zigbee_path_")||n.id==="grp_zigbee_paths")){
 const generated=nodes.find(v=>v.id===n.id);if(generated)for(const key of ["x","y","w","h"])if(generated[key]!==undefined)n[key]=generated[key];
}
fs.writeFileSync(outputPath, `${JSON.stringify(reconciled, null, 4)}\n`);
console.log(`Zigbee monitor visual flow installed in ${outputPath}`);
