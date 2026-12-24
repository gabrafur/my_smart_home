#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";
import { installPeopleLocationRefresh } from "./install-people-location-refresh.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const inputPath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const outputPath = path.resolve(process.argv[3] ?? inputPath);
const functionsDir = path.join(here, "functions");
const PEOPLE_TAB = "ea0a6aa0d24ff863";
const VEHICLE_TAB = "c22d8b12055e87f7";
let flows = JSON.parse(fs.readFileSync(inputPath, "utf8"));
const originalFlows = structuredClone(flows);
const source = (name) => fs.readFileSync(path.join(functionsDir, name), "utf8").trimEnd();
const generated = new Set(flows.filter((node) =>
  node.id.startsWith("people_visual_") || node.id.startsWith("vehicle_visual_") ||
  node.id === "people_location_lifecycle_config_group_v2" ||
  node.id === "people_location_fast_refresh_radius_v1"
).map((node) => node.id));
for (const node of flows) {
  const route = node.notification_hub_wire_route;
  if (route && (generated.has(route.source) || generated.has(route.target))) {
    generated.add(node.id);
  }
}
flows = flows.filter((node) => !generated.has(node.id));
for (const node of flows) {
  for (const field of ["nodes", "scope", "links"]) {
    if (Array.isArray(node[field])) node[field] = node[field].filter((id) => !generated.has(id));
  }
  if (Array.isArray(node.wires)) {
    node.wires = node.wires.map((wire) => Array.isArray(wire)
      ? wire.filter((id) => !generated.has(id)) : wire);
  }
}
const byId = new Map(flows.map((node) => [node.id, node]));
const required = (id) => {
  const node = byId.get(id);
  if (!node) throw new Error(`Nó obrigatório ausente: ${id}`);
  return node;
};
const add = (node) => {
  flows.push(node);
  byId.set(node.id, node);
  generated.add(node.id);
  return node;
};
const moveGroup = (id, x, y) => {
  const target = required(id);
  const dx = x - target.x;
  const dy = y - target.y;
  target.x = x; target.y = y;
  for (const nodeId of target.nodes ?? []) {
    const node = required(nodeId);
    if (Number.isFinite(node.x)) node.x += dx;
    if (Number.isFinite(node.y)) node.y += dy;
  }
};
const group = (id, name, x, y, w, h, stroke = "#2563eb", fill = "#dbeafe", z = PEOPLE_TAB) =>
  add({ id, type: "group", z, name, style: {
    label: true, "label-position": "nw", color: "#1f2937", stroke,
    "stroke-opacity": "1", fill, "fill-opacity": "0.35"
  }, nodes: [], x, y, w, h });
const grouped = (g, node) => { add(node); required(g).nodes.push(node.id); return node; };
const fn = (id, g, name, file, outputs, x, y, wires) => grouped(g, {
  id, type: "function", z: PEOPLE_TAB, g, name, func: source(file), outputs,
  timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires
});
const sw = (id, g, name, property, propertyType, rules, checkall, x, y, wires) => grouped(g, {
  id, type: "switch", z: PEOPLE_TAB, g, name, property, propertyType,
  rules, checkall, repair: false, outputs: rules.length, x, y, wires
});
const linkOut = (id, g, name, target, x, y) => grouped(g, {
  id, type: "link out", z: PEOPLE_TAB, g, name, mode: "link",
  links: [target], x, y, wires: []
});
const linkIn = (id, g, name, origins, destination, x, y) => grouped(g, {
  id, type: "link in", z: PEOPLE_TAB, g, name, links: origins,
  x, y, wires: [[destination]]
});
const delay = (id, g, name, x, y, wires) => grouped(g, {
  id, type: "delay", z: PEOPLE_TAB, g, name, pauseType: "delayv",
  timeout: "60", timeoutUnits: "seconds", rate: "1", nbRateUnits: "1",
  rateUnits: "second", randomFirst: "1", randomLast: "5",
  randomUnits: "seconds", drop: false, allowrate: false, outputs: 1,
  x, y, wires
});
const inject = (id, g, name, topic, payload, x, y, destination) => grouped(g, {
  id, type: "inject", z: PEOPLE_TAB, g, name,
  props: [{ p: "payload" }, { p: "topic", vt: "str" }],
  repeat: "", crontab: "", once: true, onceDelay: "0.5",
  topic, payload: String(payload), payloadType: "num", x, y,
  wires: [[destination]]
});

required("402fd0cc609443b7").func = source("people-refresh-decide.js");
required("people_location_publish_state_v1").func = source("people-location-publish.js");
required("people_location_classify_near_home_v1").func =
  source("people-location-classify-near-home.js");
required("b35563e0f73e5b64").name =
  "3. Localização nativa + fallback dos iPhones (máx. 2/h)";
Object.assign(required("b35563e0f73e5b64"), { h: 382 });
linkIn("people_visual_arrival_refresh_in", "b35563e0f73e5b64",
  "Refresh da aproximação por morador", [
    "security_visual_people_refresh_out",
    "people_visual_wake_ring_first_out",
    "people_visual_wake_ring_second_out"
  ],
  "people_visual_arrival_refresh_dispatch", 100, 1030);
fn("people_visual_arrival_refresh_dispatch", "b35563e0f73e5b64",
  "Direcionar somente ao iPhone da chegada", "people-arrival-refresh-dispatch.js", 2,
  330, 1030, [["564fdc36031eaef8"], ["e0b7c0ecf1d8ee28"]]);
const locationRefresh = installPeopleLocationRefresh(flows);
for (const id of locationRefresh.ownedIds) generated.add(id);

const config = group(
  "people_location_lifecycle_config_group_v2",
  "0b. Tempos de lifecycle — padrão, unidade e limites no nome",
  2150, 59, 1190, 382, "#7c3aed", "#ede9fe"
);
grouped(config.id, {
  id: "people_visual_lifecycle_help", type: "comment", z: PEOPLE_TAB, g: config.id,
  name: "Valores inválidos são rejeitados; a última política válida permanece ativa para todos os consumidores.",
  info: "Dedupe: 1–60 min; graça: 1–60 min; retorno local: 15–180 min; ciclo externo: 15–600 s; sondas do anel: 15–180 s e 30–180 s; futuro: 0–300 s; sinais: 1–30 min; recovery: 1–168 h.",
  x: 2740, y: 100, wires: []
});
inject("people_visual_arrival_dedupe_config", config.id, "Dedupe chegada — 10 min [1..60]", "arrival_dedupe_minutes", 10, 2370, 160, "people_visual_lifecycle_config_left_out");
inject("people_visual_primary_home_grace", config.id, "Graça home — 10 min [1..60]", "primary_home_grace_minutes", 10, 2370, 210, "people_visual_lifecycle_config_left_out");
inject("people_visual_local_excursion", config.id, "Retorno local — 90 min [15..180]", "local_excursion_minutes", 90, 2370, 260, "people_visual_lifecycle_config_left_out");
inject("people_visual_future_tolerance", config.id, "Tolerância futura — 60 s [0..300]", "future_tolerance_seconds", 60, 2740, 160, "people_visual_lifecycle_config_middle_out");
inject("people_visual_vehicle_signal_fresh", config.id, "Sinal do veículo — 5 min [1..30]", "vehicle_signal_fresh_minutes", 5, 2740, 210, "people_visual_lifecycle_config_middle_out");
const nearHomeRefresh = inject("people_visual_near_home_refresh", config.id,
  "Refresh near_home — 5 min [3..14]", "near_home_refresh_minutes", 5,
  2740, 260, "people_visual_lifecycle_config_middle_out");
nearHomeRefresh.onceDelay = "1.6";
const refreshConfig = group("people_visual_refresh_config_group",
  "0c. Renovação GPS — idade, retry e limites por morador", 3200, 79, 1120, 342,
  "#7c3aed", "#ede9fe");
for (const [i, item] of [
  ["people_refresh_minutes", "Idade geral — 10 min [3..14]", 10],
  ["people_refresh_retry_seconds", "Retry — 60 s [60..300]", 60],
  ["people_refresh_attempts", "Tentativas rápidas — 3 [1..5]", 3],
  ["people_refresh_backoff_minutes", "Após falha — 30 min [15..60]", 30],
  ["people_refresh_backoff_max_minutes", "Espera máxima — 240 min [60..240]", 240],
  ["people_approach_radius_m", "Raio de renovação no retorno — 1500 m [350..3000]", 1500],
  ["people_approach_refresh_seconds", "GPS no retorno — 60 s [60..300]", 60],
  ["notification_approach_radius_m", "Aviso de retorno — 700 m [350..1500]", 700],
  ["notification_return_progress_m", "Recuo na volta curta — 150 m [50..300]", 150],
].entries()) {
  const [topic, name, value] = item;
  inject("people_visual_config_" + topic, refreshConfig.id, name, topic, value,
    i < 3 || i === 5 ? 3450 : 4000,
    140 + (i < 3 ? i : i === 5 ? 3 : i === 6 ? 2 : i === 7 ? 3 : i === 8 ? 4 : i - 3) * 60,
    "people_visual_refresh_config_" + (i < 3 || i === 5 ? "left" : "right") + "_out");
}
// The stored policy already supplies the default and keeps a chosen value across
// restarts. The installed deployment verifier refuses new startup sources.
required("people_visual_config_notification_return_progress_m").once = false;
for (const [side, x] of [["left", 3680], ["right", 4230]]) {
  linkOut("people_visual_refresh_config_" + side + "_out", refreshConfig.id,
    "Renovação GPS " + side + " → política", "people_location_values_route_in_v1", x, 380);
}
inject("people_visual_vehicle_recovery", config.id, "Recovery veículo — 24 h [1..168]", "vehicle_recovery_hours", 24, 3110, 160, "people_visual_lifecycle_config_right_out");
inject("people_visual_external_confirm", config.id, "Confirmar ciclo externo — 60 s [15..600]", "external_cycle_confirm_seconds", 60, 3110, 210, "people_visual_lifecycle_config_right_out");
inject("people_visual_wake_ring_delay", config.id, "1ª sonda do anel — 45 s [15..180]", "wake_ring_refresh_delay_seconds", 45, 3110, 260, "people_visual_lifecycle_config_right_out");
inject("people_visual_wake_ring_repeat", config.id, "2ª sonda após — 60 s [30..180]", "wake_ring_refresh_repeat_seconds", 60, 3110, 310, "people_visual_lifecycle_config_right_out");
linkOut("people_visual_lifecycle_config_left_out", config.id, "Tempos de chegada → política", "people_location_values_route_in_v1", 2550, 380);
linkOut("people_visual_lifecycle_config_middle_out", config.id, "Validade → política", "people_location_values_route_in_v1", 2920, 380);
linkOut("people_visual_lifecycle_config_right_out", config.id, "Recovery → política", "people_location_values_route_in_v1", 3290, 380);

required("people_location_near_home_radius_v1").payload = "350";

const policyIn = required("people_location_values_route_in_v1");
policyIn.x = 900;
policyIn.y = 300;
policyIn.links = Array.from(new Set([...(policyIn.links ?? []),
  "people_visual_lifecycle_config_left_out",
  "people_visual_lifecycle_config_middle_out",
  "people_visual_lifecycle_config_right_out"
  , "people_visual_refresh_config_left_out", "people_visual_refresh_config_right_out"
]));
policyIn.wires = [["people_visual_policy_validate"]];
const policyGroup = required("people_location_policy_group_v1");
policyGroup.x = 64;
policyGroup.y = 59;
policyGroup.w = 1510;
policyGroup.h = 342;
policyGroup.nodes = policyGroup.nodes.filter((id) => id !== "people_location_policy_apply_v1");
Object.assign(required("people_location_recovery_minutes_v1"), {
  name: "Reter chegada — 15 min", payload: "15", onceDelay: "1.5"
});
const store = required("people_location_policy_apply_v1");
store.name = "Guardar última política válida";
store.func = source("location-policy-store.js");
store.outputs = 1;
store.x = 1300;
store.y = 180;
store.wires = store.wires?.length ? store.wires : [["people_location_policy_out_v1"]];
store.g = policyGroup.id;
policyGroup.nodes.push(store.id);
fn("people_visual_policy_validate", policyGroup.id, "Validar valor, unidade e limites", "location-policy-validate.js", 2, 1140, 340,
  [["people_location_policy_apply_v1"], ["people_visual_policy_reject"]]);
fn("people_visual_policy_reject", policyGroup.id, "Rejeitar sem substituir", "location-policy-reject.js", 0, 1400, 360, []);
Object.assign(required("people_location_policy_out_v1"), { x: 1530, y: 180 });
moveGroup("global_observer_coverage__ea0a6aa0d24ff863__group", 3400, 59);

const selectionGroup = required("people_location_selection_group_v1");
selectionGroup.x = 620;
selectionGroup.y = 419;
selectionGroup.w = 1390;
selectionGroup.h = 302;

const lifecycle = required("8e1c3a19399ad44d");
lifecycle.name = "3. Lifecycle visual de presença e chegada canônica";
lifecycle.x = 2050;
lifecycle.y = 419;
lifecycle.w = 4720;
lifecycle.h = 322;
lifecycle.nodes = lifecycle.nodes.filter((id) => !generated.has(id));
Object.assign(required("people_arrival_direction_note_v1"), {
  name: "RETORNO: away→near_home; salto away→home recuperado; SAÍDA bloqueada",
  x: 2700,
  y: 700,
});
const input = required("people_location_to_normalizer_in_v1");
input.x = 2120; input.y = 560; input.wires = [["people_visual_test_adapter"]];
fn("people_visual_test_adapter", lifecycle.id, "Adaptar somente o estado sintético", "people-lifecycle-test-adapter.js", 1, 2360, 560, [["people_visual_normalize"]]);
fn("people_visual_normalize", lifecycle.id, "Normalizar decisão canônica em fatos", "people-lifecycle-normalize.js", 1, 2670, 560, [["people_visual_state_load"]]);
fn("people_visual_state_load", lifecycle.id, "Recuperar armamento e dedupe", "people-lifecycle-state-load.js", 1, 3000, 560, [["people_visual_facts"]]);
fn("people_visual_facts", lifecycle.id, "Derivar direção, proximidade e validade", "people-lifecycle-facts.js", 1, 3330, 560, [["people_visual_decision", "people_visual_wake_ring_candidate_out"]]);
const arrivalRule = '_people.is_location_event = true and _people.facts.source_ready = true and _people.facts.trigger_prev_valid = true and _people.facts.departure != true and _people.facts.stale_catchup != true and _people.facts.external_cycle_confirmed = true and (_people.facts.approach_entry = true or _people.facts.near_home = true)';
const recoveryRule = '_people.is_location_event = true and _people.facts.source_ready = true and _people.facts.trigger_prev_unavailable = true and _people.facts.stale_catchup != true and ((_people.trigger_state = "near_home" and $lookup(_people.people, _people.source).current_home != true) or (_people.trigger_state = "home" and $lookup(_people.people, _people.source).current_home = true)) and _people.facts.external_cycle_confirmed = true';
const blockedRule = '_people.is_location_event = true and _people.facts.directional_candidate = true';
sw("people_visual_decision", lifecycle.id, "Qual caminho de chegada é válido?", arrivalRule, "jsonata", [
  { t: "true" }, { t: "else" }
], "false", 3690, 480, [["people_visual_arrival_gate"], ["people_visual_recovery_gate"]]);
sw("people_visual_recovery_gate", lifecycle.id, "Recovery após unavailable é legítimo?", recoveryRule, "jsonata", [
  { t: "true" }, { t: "else" }
], "false", 3690, 560, [["people_visual_recovery_build"], ["people_visual_blocked_gate"]]);
sw("people_visual_blocked_gate", lifecycle.id, "Transição direcional foi bloqueada?", blockedRule, "jsonata", [
  { t: "true" }, { t: "else" }
], "false", 3690, 640, [["people_visual_blocked_build"], ["people_visual_unchanged_out"]]);
fn("people_visual_arrival_gate", lifecycle.id, "Montar retorno confirmado", "people-lifecycle-arrival-build.js", 1, 4070, 480, [["people_visual_arrival_dedupe"]]);
fn("people_visual_recovery_build", lifecycle.id, "Montar recovery só para iluminação", "people-lifecycle-recovery-build.js", 1, 4070, 560, [["people_visual_recovery_dedupe"]]);
fn("people_visual_blocked_build", lifecycle.id, "Registrar motivo do bloqueio", "people-lifecycle-blocked-build.js", 1, 4070, 640, [["people_visual_blocked_out"]]);
fn("people_visual_arrival_dedupe", lifecycle.id, "Deduplicar retorno pelo evento", "people-lifecycle-dedupe.js", 1, 4400, 480, [["people_visual_arrival_out"]]);
fn("people_visual_recovery_dedupe", lifecycle.id, "Deduplicar recovery pelo evento", "people-lifecycle-dedupe.js", 1, 4400, 560, [["people_visual_recovery_out"]]);
linkOut("people_visual_arrival_out", lifecycle.id, "Retorno → estado canônico", "people_visual_finalize_in", 4620, 480);
linkOut("people_visual_recovery_out", lifecycle.id, "Recovery → estado canônico", "people_visual_finalize_in", 4620, 540);
linkOut("people_visual_blocked_out", lifecycle.id, "Bloqueio → estado canônico", "people_visual_finalize_in", 4400, 640);
linkOut("people_visual_unchanged_out", lifecycle.id, "Sem chegada → estado canônico", "people_visual_finalize_in", 4070, 700);
linkIn("people_visual_finalize_in", lifecycle.id, "Convergir exatamente um caminho", [
  "people_visual_arrival_out", "people_visual_recovery_out",
  "people_visual_blocked_out", "people_visual_unchanged_out"
], "people_visual_notification_route_out", 4680, 590);
linkOut("people_visual_notification_route_out", lifecycle.id, "Avaliar aviso independente", "people_visual_notification_in", 2710, 2280);
const notifyGroup = group("people_visual_notification_group",
  "3b. Aviso de retorno — cruzar o raio para dentro, uma vez por viagem", 64, 2380, 1590, 240);
linkIn("people_visual_notification_in", notifyGroup.id, "Receber decisão de presença",
  ["people_visual_notification_route_out"], "people_visual_notification_facts", 110, 2450);
fn("people_visual_notification_facts", notifyGroup.id, "Persistir posição anterior e ciclo do aviso",
  "people-notification-facts.js", 1, 380, 2450, [["people_visual_notification_gate"]]);
sw("people_visual_notification_gate", notifyGroup.id, "Retorno confirmado dentro do raio?",
  "_people.notification_eligible", "msg", [{t:"true"}, {t:"else"}], "false",
  780, 2450, [["people_visual_notification_build"], ["people_visual_notification_done_out"]]);
fn("people_visual_notification_build", notifyGroup.id, "Montar aviso sem autorizar iluminação",
  "people-notification-build.js", 1, 1170, 2450, [["people_visual_notification_done_out"]]);
linkOut("people_visual_notification_done_out", notifyGroup.id, "Aviso avaliado → publicar contratos",
  "people_visual_notification_done_in", 1520, 2540);
linkIn("people_visual_notification_done_in", lifecycle.id, "Receber aviso avaliado",
  ["people_visual_notification_done_out"], "554cb653b2fa4504", 2735, 2170);
linkOut("people_visual_wake_ring_candidate_out", lifecycle.id,
  "Anel técnico → avaliar sondas", "people_visual_wake_ring_candidate_in", 3540, 700);
linkIn("people_visual_wake_ring_candidate_in", lifecycle.id,
  "Receber candidato do anel", ["people_visual_wake_ring_candidate_out"],
  "people_visual_wake_ring_gate", 5480, 560);
const wakeRingRule = '_people.is_location_event = true and _people.facts.source_ready = true and _people.facts.wake_ring_entry = true and _people.facts.external_cycle_confirmed = true';
sw("people_visual_wake_ring_gate", lifecycle.id,
  "Entrada nova no anel com ciclo externo confirmado?", wakeRingRule, "jsonata",
  [{ t: "true" }, { t: "else" }], "false", 5700, 560,
  [["people_visual_wake_ring_refresh_build"], []]);
fn("people_visual_wake_ring_refresh_build", lifecycle.id,
  "Preparar duas sondas atuais e limitadas", "people-wake-ring-refresh-build.js", 2,
  5980, 560, [["people_visual_wake_ring_first_delay"], ["people_visual_wake_ring_second_delay"]]);
delay("people_visual_wake_ring_first_delay", lifecycle.id,
  "Aguardar 1ª sonda configurada", 6260, 510,
  [["people_visual_wake_ring_first_out"]]);
delay("people_visual_wake_ring_second_delay", lifecycle.id,
  "Aguardar 2ª sonda configurada", 6260, 630,
  [["people_visual_wake_ring_second_out"]]);
linkOut("people_visual_wake_ring_first_out", lifecycle.id,
  "1ª sonda → refresh seletivo", "people_visual_arrival_refresh_in", 6570, 510);
linkOut("people_visual_wake_ring_second_out", lifecycle.id,
  "2ª sonda → refresh seletivo", "people_visual_arrival_refresh_in", 6570, 630);
const notifyTests = group("people_visual_notification_tests_group",
  "3c. TESTE seguro, 60 s entre passos. Longa: reset → 1 → 2 → 3 → 4 (sem duplicar). Curta: reset → 5 → 6 → 7",
  64, 2690, 1600, 400);
for (const [i, [label, meters]] of [["RESET", 20], ["1: fora", 800],
  ["2: saída", 900], ["3: retorno", 650], ["4: dedupe", 300],
  ["5: curta", 450], ["6: ponto mais longe", 550], ["7: volta curta", 380]].entries()) {
  const control = inject("people_visual_notification_test_" + i, notifyTests.id,
    label + " — " + meters + " m", i === 0 ? "reset" : "position", meters,
    230 + (i % 3) * 310, 2760 + Math.floor(i / 3) * 70,
    "people_visual_notification_test_adapter");
  control.once = false;
}
fn("people_visual_notification_test_adapter", notifyTests.id, "Preparar posição sintética cumulativa",
  "people-notification-manual-test.js", 1, 1250, 2800, [["people_visual_notification_test_out"]]);
linkOut("people_visual_notification_test_out", notifyTests.id, "Teste → normalização e decisões reais",
  "people_location_to_normalizer_in_v1", 1540, 2800);
required("people_location_to_normalizer_in_v1").links.push("people_visual_notification_test_out");
const finalizer = required("554cb653b2fa4504");
const notificationOut = required("people_location_notification_out_v1");
const peopleClassifier = required("people_location_classify_near_home_v1");
peopleClassifier.wires = (peopleClassifier.wires ?? []).map((wire) =>
  Array.isArray(wire) ? wire.filter((id) => id !== notificationOut.id) : wire
);
for (const candidate of flows.filter((node) => node.type === "group")) {
  if (candidate.id !== lifecycle.id && Array.isArray(candidate.nodes)) {
    candidate.nodes = candidate.nodes.filter((id) => id !== notificationOut.id);
  }
}
finalizer.name = "Persistir contexto e emitir contratos";
finalizer.func = source("people-lifecycle-finalize.js");
finalizer.outputs = 5; finalizer.x = 4910; finalizer.y = 590;
finalizer.wires = [
  ["487984b3aaa29663"],
  ["397c6032b3dad342"],
  ["people_lighting_tracker_recovery_arrival_out"],
  ["people_arrival_departure_blocked_v1"],
  ["people_location_notification_out_v1"],
];
for (const [id, x, y] of [
  ["487984b3aaa29663", 5230, 480],
  ["397c6032b3dad342", 5230, 520],
  ["people_location_notification_out_v1", 5230, 560],
  ["people_lighting_tracker_recovery_arrival_out", 5230, 610],
  ["people_arrival_departure_blocked_v1", 5230, 670]
]) {
  const node = required(id); node.x = x; node.y = y; node.g = lifecycle.id;
  if (!lifecycle.nodes.includes(id)) lifecycle.nodes.push(id);
}
notificationOut.name = "RETORNO confirmado → avisos de residentes";
required(PEOPLE_TAB).info = "Seleção de fontes, parâmetros, direção, armamento, dedupe, recovery e saídas são visíveis. A entrada no anel técnico não decide chegada: ela agenda duas sondas atuais e limitadas; o aviso tem raio independente de 700 m de HOME, exige posição anterior fora e retorno confirmado. A iluminação conserva 350 m do portão. JavaScript remanescente apenas normaliza estruturas e persiste contratos sem efeitos. Teste do retorno local: resete pessoas e veículo, execute NEG SAÍDA 1/2 (home → near_home), depois Motor sintético OFF e Motor sintético ON; o efeito termina no dry-run.";

const vehicleLifecycle = required("d860cb4ad0d1fd89");
vehicleLifecycle.name = "2. Lifecycle visual do veículo, chegada e confirmação de refresh";
vehicleLifecycle.x = 1940;
vehicleLifecycle.y = 620;
vehicleLifecycle.w = 6360;
vehicleLifecycle.h = 502;
vehicleLifecycle.nodes = vehicleLifecycle.nodes.filter((id) => !generated.has(id));
const vgrouped = (node) => { add(node); vehicleLifecycle.nodes.push(node.id); return node; };
const vfn = (id, name, file, outputs, x, y, wires) => vgrouped({
  id, type: "function", z: VEHICLE_TAB, g: vehicleLifecycle.id, name,
  func: source(file), outputs, timeout: 0, noerr: 0,
  initialize: "", finalize: "", libs: [], x, y, wires
});
const vsw = (id, name, property, propertyType, x, y, wires) => vgrouped({
  id, type: "switch", z: VEHICLE_TAB, g: vehicleLifecycle.id, name,
  property, propertyType, rules: [{ t: "true" }, { t: "else" }],
  checkall: "false", repair: false, outputs: 2, x, y, wires
});
const vchange = (id, name, rules, x, y, wires) => vgrouped({
  id, type: "change", z: VEHICLE_TAB, g: vehicleLifecycle.id, name,
  rules, action: "", property: "", from: "", to: "", reg: false, x, y, wires
});
const vlinkOut = (id, name, target, x, y) => vgrouped({
  id, type: "link out", z: VEHICLE_TAB, g: vehicleLifecycle.id, name,
  mode: "link", links: [target], x, y, wires: []
});
const vlinkIn = (id, name, origins, destination, x, y) => vgrouped({
  id, type: "link in", z: VEHICLE_TAB, g: vehicleLifecycle.id, name,
  links: origins, x, y, wires: [[destination]]
});
const vehicleEvents = required("c1e3fc50d8ed0093");
const vehicleEventRoute = grouped.bind(null, vehicleEvents.id);
vehicleEventRoute({
  id: "vehicle_visual_event_out", type: "link out", z: VEHICLE_TAB,
  g: vehicleEvents.id, name: "Eventos e snapshots → lifecycle",
  mode: "link", links: ["vehicle_visual_event_in"], x: 690, y: 300, wires: []
});
for (const node of flows.filter((candidate) => candidate.z === VEHICLE_TAB)) {
  if (node.id === "vehicle_visual_event_out" || !Array.isArray(node.wires)) continue;
  node.wires = node.wires.map((wire) => wire.map((id) =>
    id === "vehicle_primary_classify_near_home_v1" ? "vehicle_visual_event_out" : id));
}
for (const id of [
  "46c2142f93cfc3e1", "94164ea9e4f5c8d1", "vehicle_primary_engine_on_event_v1",
  "9bbff0058231747f", "2ff44a30d0a2cf18", "f673b02282a47d31"
]) required(id).wires = [["vehicle_visual_event_out"]];
vlinkIn("vehicle_visual_event_in", "Receber eventos e snapshots", ["vehicle_visual_event_out"],
  "vehicle_primary_classify_near_home_v1", 1960, 860);
const classifier = required("vehicle_primary_classify_near_home_v1");
classifier.func = classifier.func.replace(
  'if (state === previousState) msg.payload.event = "context_update";',
  "msg.payload.canonical_state_changed = state !== previousState;"
);
classifier.x = 2110; classifier.y = 860; classifier.wires = [["vehicle_visual_test_adapter"]];
vfn("vehicle_visual_test_adapter", "Adaptar somente o estado sintético", "vehicle-lifecycle-test-adapter.js", 1, 2390, 860, [["vehicle_visual_normalize"]]);
vfn("vehicle_visual_normalize", "Normalizar localização, motor e trava", "vehicle-lifecycle-normalize.js", 1, 2700, 860, [["vehicle_visual_movement"]]);
vfn("vehicle_visual_movement", "Calcular deslocamento e guardar observação", "vehicle-lifecycle-movement.js", 1, 3020, 860, [["vehicle_visual_state_load"]]);
vfn("vehicle_visual_state_load", "Recuperar viagem, armamento e uso", "vehicle-lifecycle-state-load.js", 1, 3340, 860, [["vehicle_visual_engine_on"]]);
vsw("vehicle_visual_engine_on", "Motor conhecido está ligado?", "_vehicle.engine_on", "msg", 3600, 760,
  [["vehicle_visual_use_engine_on"], ["vehicle_visual_engine_off"]]);
vsw("vehicle_visual_engine_off", "Motor conhecido está desligado?", "_vehicle.engine_off", "msg", 3780, 840,
  [["vehicle_visual_use_engine_off"], ["vehicle_visual_persisted_trip"]]);
vsw("vehicle_visual_persisted_trip", "Viagem persistida foi revalidada fora?",
  '_vehicle.recovery.in_use = true and _vehicle.location.ready = true and ((_vehicle.location.distance_m != null and _vehicle.location.distance_m > _vehicle.policy.home_radius_m) or (_vehicle.location.distance_m = null and _vehicle.location.state = "not_home"))',
  "jsonata", 4050, 920, [["vehicle_visual_use_persisted"], ["vehicle_visual_unlocked_home"]]);
vsw("vehicle_visual_unlocked_home", "Destravado e perto confirma fim de uso?",
  '_vehicle.lock_fresh = true and _vehicle.unlocked = true and _vehicle.location.ready = true and ((_vehicle.location.gate_distance_m != null and _vehicle.location.gate_distance_m <= _vehicle.policy.near_home_radius_m) or (_vehicle.location.distance_m != null and _vehicle.location.distance_m <= _vehicle.policy.near_home_radius_m) or (_vehicle.location.distance_m = null and _vehicle.location.gate_distance_m = null and _vehicle.location.state = "home"))',
  "jsonata", 4320, 1000, [["vehicle_visual_use_unlocked"], ["vehicle_visual_use_pending"]]);
const setUse = (id, name, value, valueType, reason, x, y, output) => {
  vchange(id, name, [
    { t: "set", p: "_vehicle.in_use", pt: "msg", to: value, tot: valueType },
    { t: "set", p: "_vehicle.in_use_reason", pt: "msg", to: reason, tot: "str" }
  ], x, y, [[output]]);
};
setUse("vehicle_visual_use_engine_on", "USO: sim — motor ligado", "true", "bool", "known_engine_on", 3780, 700, "vehicle_visual_use_engine_on_out");
setUse("vehicle_visual_use_engine_off", "USO: não — motor desligado", "false", "bool", "known_engine_off", 4050, 780, "vehicle_visual_use_engine_off_out");
setUse("vehicle_visual_use_persisted", "USO: sim — viagem revalidada", "true", "bool", "persisted_trip_revalidated_by_fresh_away_location", 4320, 860, "vehicle_visual_use_persisted_out");
setUse("vehicle_visual_use_unlocked", "USO: não — chegada destravada", "false", "bool", "fresh_home_unlocked_engine_pending", 4590, 940, "vehicle_visual_use_unlocked_out");
setUse("vehicle_visual_use_pending", "USO: pendente — evidência insuficiente", "null", "json", "insufficient_current_evidence", 4590, 1040, "vehicle_visual_use_pending_out");
vlinkOut("vehicle_visual_use_engine_on_out", "Motor ON → contexto", "vehicle_visual_in_use_in", 4000, 700);
vlinkOut("vehicle_visual_use_engine_off_out", "Motor OFF → contexto", "vehicle_visual_in_use_in", 4270, 780);
vlinkOut("vehicle_visual_use_persisted_out", "Viagem → contexto", "vehicle_visual_in_use_in", 4540, 860);
vlinkOut("vehicle_visual_use_unlocked_out", "Destravado → contexto", "vehicle_visual_in_use_in", 4810, 940);
vlinkOut("vehicle_visual_use_pending_out", "Pendente → contexto", "vehicle_visual_in_use_in", 4810, 1040);
vlinkIn("vehicle_visual_in_use_in", "Convergir evidência de uso", [
  "vehicle_visual_use_engine_on_out", "vehicle_visual_use_engine_off_out",
  "vehicle_visual_use_persisted_out", "vehicle_visual_use_unlocked_out",
  "vehicle_visual_use_pending_out"
], "vehicle_visual_arrival_facts", 4880, 860);
vfn("vehicle_visual_arrival_facts", "Derivar direção, proximidade e armamento", "vehicle-lifecycle-arrival-facts.js", 1, 5140, 860, [["vehicle_visual_arrival_gate"]]);
vsw("vehicle_visual_arrival_gate", "Retorno externo confirmado?", "_vehicle.facts.arrival_eligible", "msg", 5410, 780,
  [["vehicle_visual_arrival_build"], ["vehicle_visual_blocked_gate"]]);
vsw("vehicle_visual_blocked_gate", "Transição para casa foi bloqueada?", "_vehicle.facts.blocked_candidate", "msg", 5410, 940,
  [["vehicle_visual_blocked_build"], ["vehicle_visual_no_arrival_out"]]);
vfn("vehicle_visual_arrival_build", "Montar retorno confirmado", "vehicle-lifecycle-arrival-build.js", 1, 5680, 760, [["vehicle_visual_arrival_dedupe"]]);
vfn("vehicle_visual_arrival_dedupe", "Deduplicar pela etapa e janela", "vehicle-lifecycle-arrival-dedupe.js", 1, 5960, 760, [["vehicle_visual_arrival_out"]]);
vfn("vehicle_visual_blocked_build", "Registrar motivo do bloqueio", "vehicle-lifecycle-blocked-build.js", 1, 5680, 920, [["vehicle_visual_blocked_out"]]);
vlinkOut("vehicle_visual_arrival_out", "Retorno → estado", "vehicle_visual_arrival_result_in", 6180, 760);
vlinkOut("vehicle_visual_blocked_out", "Bloqueio → estado", "vehicle_visual_arrival_result_in", 5960, 920);
vlinkOut("vehicle_visual_no_arrival_out", "Sem chegada → estado", "vehicle_visual_arrival_result_in", 5680, 1020);
vlinkIn("vehicle_visual_arrival_result_in", "Convergir lifecycle de chegada", [
  "vehicle_visual_arrival_out", "vehicle_visual_blocked_out", "vehicle_visual_no_arrival_out"
], "vehicle_visual_state_finalize", 6240, 860);
vfn("vehicle_visual_state_finalize", "Persistir viagem e montar contexto", "vehicle-lifecycle-state-finalize.js", 1, 6480, 860, [["vehicle_visual_evidence_read"]]);
vfn("vehicle_visual_evidence_read", "Comparar telemetria com baseline do wake", "vehicle-lifecycle-evidence-read.js", 1, 6770, 860, [["vehicle_visual_awaiting_evidence"]]);
vsw("vehicle_visual_awaiting_evidence", "Wake aguarda evidência semântica?", "_vehicle.evidence.awaiting", "msg", 7060, 800,
  [["vehicle_visual_evidence_confirmed"], ["vehicle_visual_evidence_idle_out"]]);
vsw("vehicle_visual_evidence_confirmed", "Timestamp novo pertence à tentativa?", "_vehicle.evidence.confirmed", "msg", 7340, 760,
  [["vehicle_visual_evidence_confirm"], ["vehicle_visual_evidence_pending_out"]]);
vfn("vehicle_visual_evidence_confirm", "Confirmar sucesso e limpar falha", "vehicle-lifecycle-evidence-confirm.js", 1, 7620, 700, [["vehicle_visual_evidence_success_out"]]);
vlinkOut("vehicle_visual_evidence_success_out", "Sucesso → saída", "vehicle_visual_output_in", 7840, 700);
vlinkOut("vehicle_visual_evidence_pending_out", "Ainda pendente → saída", "vehicle_visual_output_in", 7620, 820);
vlinkOut("vehicle_visual_evidence_idle_out", "Sem wake pendente → saída", "vehicle_visual_output_in", 7340, 900);
vlinkIn("vehicle_visual_output_in", "Convergir confirmação do refresh", [
  "vehicle_visual_evidence_success_out", "vehicle_visual_evidence_pending_out",
  "vehicle_visual_evidence_idle_out"
], "092625f2eb5cc156", 7890, 820);
const vehicleOutput = required("092625f2eb5cc156");
vehicleOutput.name = "Persistir contexto e emitir contratos";
vehicleOutput.func = source("vehicle-lifecycle-output.js");
vehicleOutput.outputs = 4; vehicleOutput.x = 8080; vehicleOutput.y = 820;
for (const [id, x, y] of [
  ["c298447a6a2e3cef", 8260, 700],
  ["2aa1b0c2907d4017", 8260, 760],
  ["67d24b1f56447c94", 8260, 820],
  ["aa9889d5766ce5a0", 8260, 880],
  ["vehicle_primary_arrival_departure_blocked_v1", 8080, 1040],
  ["vehicle_primary_arrival_direction_note_v1", 7700, 1040]
]) {
  const node = required(id); node.x = x; node.y = y; node.g = vehicleLifecycle.id;
  if (!vehicleLifecycle.nodes.includes(id)) vehicleLifecycle.nodes.push(id);
}
moveGroup("vehicle_location_panel_group_v1", 3300, 259);
moveGroup("global_observer_coverage__c22d8b12055e87f7__group", 4350, 40);

const safetyConfig = group(
  "vehicle_visual_refresh_safety_config_group_v2",
  "3b. Proteções do refresh — padrão, unidade e limites no nome",
  5120, 40, 1510, 482, "#b45309", "#fef3c7", VEHICLE_TAB
);
const safetyInject = (id, name, topic, payload, x, y, destination) => grouped(safetyConfig.id, {
  id, type: "inject", z: VEHICLE_TAB, g: safetyConfig.id, name,
  props: [{ p: "payload" }, { p: "topic", vt: "str" }], repeat: "", crontab: "",
  once: true, onceDelay: "0.5", topic, payload: String(payload), payloadType: "num",
  x, y, wires: [[destination]]
});
grouped(safetyConfig.id, {
  id: "vehicle_visual_refresh_safety_help", type: "comment", z: VEHICLE_TAB,
  g: safetyConfig.id,
  name: "Inválidos são rejeitados; a última configuração completa permanece ativa.",
  info: "Lease 30–600 s; settle 5–120 s; backoff 1–24 h; evidência 5–60 min; janela desconhecida 0–24 h.",
  x: 5860, y: 80, wires: []
});
safetyInject("vehicle_visual_refresh_lease", "Lease em voo — 120 s [30..600]", "in_flight_lease_seconds", 120, 5380, 150, "vehicle_visual_refresh_safety_left_out");
safetyInject("vehicle_visual_refresh_settle", "Assentar cache — 15 s [5..120]", "cache_probe_settle_seconds", 15, 5380, 210, "vehicle_visual_refresh_safety_left_out");
safetyInject("vehicle_visual_refresh_backoff", "Backoff máximo — 6 h [1..24]", "provider_backoff_max_hours", 6, 5800, 150, "vehicle_visual_refresh_safety_middle_out");
safetyInject("vehicle_visual_refresh_evidence", "Evidência — 20 min [5..60]", "semantic_evidence_window_minutes", 20, 5800, 210, "vehicle_visual_refresh_safety_middle_out");
safetyInject("vehicle_visual_refresh_unknown_start", "Sem localização: início 7 h [0..23]", "unknown_location_start_hour", 7, 6220, 150, "vehicle_visual_refresh_safety_right_out");
safetyInject("vehicle_visual_refresh_unknown_end", "Sem localização: fim 22 h [1..24]", "unknown_location_end_hour", 22, 6220, 210, "vehicle_visual_refresh_safety_right_out");
for (const [id, name, x] of [
  ["vehicle_visual_refresh_safety_left_out", "Leases → política", 5580],
  ["vehicle_visual_refresh_safety_middle_out", "Backoff/evidência → política", 6000],
  ["vehicle_visual_refresh_safety_right_out", "Janela desconhecida → política", 6420]
]) {
  grouped(safetyConfig.id, { id, type: "link out", z: VEHICLE_TAB, g: safetyConfig.id,
    name, mode: "link", links: ["vehicle_visual_refresh_config_in"], x, y: 300, wires: [] });
}
const refreshConfigGroup = required("vehicle_primary_refresh_config_group_v1");
grouped(refreshConfigGroup.id, {
  id: "vehicle_visual_refresh_config_in", type: "link in", z: VEHICLE_TAB,
  g: refreshConfigGroup.id, name: "Receber proteções do refresh",
  links: ["vehicle_visual_refresh_safety_left_out", "vehicle_visual_refresh_safety_middle_out",
    "vehicle_visual_refresh_safety_right_out"], x: 1190, y: 420,
  wires: [["vehicle_primary_refresh_policy_config_apply_v1"]]
});
Object.assign(required("vehicle_primary_refresh_policy_config_apply_v1"), {
  func: source("vehicle-primary-refresh-policy-config.js")
});
Object.assign(required("vehicle_primary_refresh_policy_select_v1"), {
  func: source("vehicle-primary-refresh-policy.js")
});

const refreshDecisionGroup = group(
  "vehicle_visual_refresh_decision_group_v2",
  "10. Orquestração visual do refresh — gates, cooldown, cache e dry-run",
  64, 2080, 4140, 700, "#0f766e", "#ccfbf1", VEHICLE_TAB
);
const refreshGrouped = (node) => grouped(refreshDecisionGroup.id, node);
const rfn = (id, name, file, outputs, x, y, wires) => refreshGrouped({
  id, type: "function", z: VEHICLE_TAB, g: refreshDecisionGroup.id, name,
  func: source(file), outputs, timeout: 0, noerr: 0,
  initialize: "", finalize: "", libs: [], x, y, wires
});
const rsw = (id, name, property, propertyType, x, y, wires) => refreshGrouped({
  id, type: "switch", z: VEHICLE_TAB, g: refreshDecisionGroup.id, name,
  property, propertyType, rules: [{ t: "true" }, { t: "else" }],
  checkall: "false", repair: false, outputs: 2, x, y, wires
});
const rchange = (id, name, value, x, y, wires) => refreshGrouped({
  id, type: "change", z: VEHICLE_TAB, g: refreshDecisionGroup.id, name,
  rules: [{ t: "set", p: "_refresh.suppress_reason", pt: "msg", to: value, tot: "str" }],
  action: "", property: "", from: "", to: "", reg: false, x, y, wires
});
const rlinkOut = (id, name, x, y) => refreshGrouped({
  id, type: "link out", z: VEHICLE_TAB, g: refreshDecisionGroup.id, name,
  mode: "link", links: ["vehicle_visual_refresh_result_in"], x, y, wires: []
});
const executionGroup = required("43a2bc9c218353ae");
const policyInput = required("vehicle_primary_refresh_policy_in_v1");
policyInput.wires = [["vehicle_visual_refresh_command_out"]];
grouped(executionGroup.id, {
  id: "vehicle_visual_refresh_command_out", type: "link out", z: VEHICLE_TAB,
  g: executionGroup.id, name: "Política → orquestração visual", mode: "link",
  links: ["vehicle_visual_refresh_command_in"], x: 390, y: 680, wires: []
});
refreshGrouped({
  id: "vehicle_visual_refresh_command_in", type: "link in", z: VEHICLE_TAB,
  g: refreshDecisionGroup.id, name: "Receber comando com política",
  links: ["vehicle_visual_refresh_command_out"], x: 110, y: 2410,
  wires: [["vehicle_visual_refresh_load"]]
});
rfn("vehicle_visual_refresh_load", "Validar política e recuperar estado", "vehicle-refresh-state-load.js", 1, 330, 2410, [["vehicle_visual_refresh_facts"]]);
rfn("vehicle_visual_refresh_facts", "Derivar recovery, intervalo e gates", "vehicle-refresh-facts.js", 1, 620, 2410, [["vehicle_visual_refresh_cache_active"]]);
rsw("vehicle_visual_refresh_cache_active", "Cache probe ainda está em voo?", "_refresh.flags.cache_active", "msg", 900, 2200,
  [["vehicle_visual_refresh_reason_cache_active"], ["vehicle_visual_refresh_cache_settling"]]);
rchange("vehicle_visual_refresh_reason_cache_active", "Bloquear: cache em voo", "cache_probe_in_flight", 1170, 2160, [["vehicle_visual_refresh_suppress_cache_active"]]);
rfn("vehicle_visual_refresh_suppress_cache_active", "Calcular espera sem novo efeito", "vehicle-refresh-suppress.js", 1, 1440, 2160, [["vehicle_visual_refresh_result_cache_active"]]);
rlinkOut("vehicle_visual_refresh_result_cache_active", "Bloqueio → resultado", 1650, 2160);
rsw("vehicle_visual_refresh_cache_settling", "Cache ainda está assentando?", "_refresh.flags.cache_settling", "msg", 1170, 2280,
  [["vehicle_visual_refresh_reason_cache_settle"], ["vehicle_visual_refresh_request_active"]]);
rchange("vehicle_visual_refresh_reason_cache_settle", "Bloquear: cache assentando", "cache_probe_settling", 1440, 2240, [["vehicle_visual_refresh_suppress_cache_settle"]]);
rfn("vehicle_visual_refresh_suppress_cache_settle", "Calcular espera sem novo efeito", "vehicle-refresh-suppress.js", 1, 1710, 2240, [["vehicle_visual_refresh_result_cache_settle"]]);
rlinkOut("vehicle_visual_refresh_result_cache_settle", "Settle → resultado", 1920, 2240);
rsw("vehicle_visual_refresh_request_active", "Wake ainda está em voo?", "_refresh.flags.request_active", "msg", 1440, 2400,
  [["vehicle_visual_refresh_reason_request_active"], ["vehicle_visual_refresh_departure_covered"]]);
rchange("vehicle_visual_refresh_reason_request_active", "Bloquear: wake em voo", "in_flight", 1710, 2360, [["vehicle_visual_refresh_suppress_request_active"]]);
rfn("vehicle_visual_refresh_suppress_request_active", "Calcular espera sem novo efeito", "vehicle-refresh-suppress.js", 1, 1980, 2360, [["vehicle_visual_refresh_result_request_active"]]);
rlinkOut("vehicle_visual_refresh_result_request_active", "Wake em voo → resultado", 2190, 2360);
rsw("vehicle_visual_refresh_departure_covered", "Saída já foi coberta por refresh?", "_refresh.flags.departure_covered", "msg", 1710, 2520,
  [["vehicle_visual_refresh_departure_done"], ["vehicle_visual_refresh_enabled"]]);
rfn("vehicle_visual_refresh_departure_done", "Manter lifecycle já coberto", "vehicle-refresh-departure-covered.js", 1, 1980, 2480, [["vehicle_visual_refresh_result_departure"]]);
rlinkOut("vehicle_visual_refresh_result_departure", "Saída coberta → resultado", 2190, 2480);
rsw("vehicle_visual_refresh_enabled", "Há motivo seguro para consultar?", "_refresh.flags.enabled", "msg", 1980, 2600,
  [["vehicle_visual_refresh_deadline"], ["vehicle_visual_refresh_wait_location"]]);
rfn("vehicle_visual_refresh_wait_location", "Aguardar localização dos residentes", "vehicle-refresh-wait-location.js", 1, 2250, 2700, [["vehicle_visual_refresh_result_wait"]]);
rlinkOut("vehicle_visual_refresh_result_wait", "Aguardar → resultado", 2460, 2700);
rsw("vehicle_visual_refresh_deadline", "Intervalo mínimo ainda está ativo?", "_refresh.flags.deadline_blocked", "msg", 2250, 2580,
  [["vehicle_visual_refresh_waiting_evidence"], ["vehicle_visual_refresh_cache_needed"]]);
rsw("vehicle_visual_refresh_waiting_evidence", "Cooldown aguarda evidência?", "_refresh.flags.waiting_evidence", "msg", 2510, 2460,
  [["vehicle_visual_refresh_reason_backoff"], ["vehicle_visual_refresh_reason_minimum"]]);
rchange("vehicle_visual_refresh_reason_backoff", "Bloquear: backoff", "backoff", 2770, 2410, [["vehicle_visual_refresh_suppress_backoff"]]);
rchange("vehicle_visual_refresh_reason_minimum", "Bloquear: intervalo mínimo", "minimum_interval", 2770, 2490, [["vehicle_visual_refresh_suppress_minimum"]]);
rfn("vehicle_visual_refresh_suppress_backoff", "Calcular retry sem novo efeito", "vehicle-refresh-suppress.js", 1, 3040, 2410, [["vehicle_visual_refresh_result_backoff"]]);
rfn("vehicle_visual_refresh_suppress_minimum", "Calcular cooldown sem novo efeito", "vehicle-refresh-suppress.js", 1, 3040, 2490, [["vehicle_visual_refresh_result_minimum"]]);
rlinkOut("vehicle_visual_refresh_result_backoff", "Backoff → resultado", 3250, 2410);
rlinkOut("vehicle_visual_refresh_result_minimum", "Cooldown → resultado", 3250, 2490);
rsw("vehicle_visual_refresh_cache_needed", "Evidência pendente exige releitura de cache?", "_refresh.flags.cache_probe_needed", "msg", 2510, 2620,
  [["vehicle_visual_refresh_cache_build"], ["vehicle_visual_refresh_dispatch_build"]]);
rfn("vehicle_visual_refresh_cache_build", "Preparar cache probe protegido", "vehicle-refresh-cache-build.js", 1, 2790, 2590, [["vehicle_visual_refresh_result_cache"]]);
rfn("vehicle_visual_refresh_dispatch_build", "Preparar wake e lease", "vehicle-refresh-dispatch-build.js", 1, 2790, 2670, [["vehicle_visual_refresh_result_dispatch"]]);
rlinkOut("vehicle_visual_refresh_result_cache", "Cache probe → resultado", 3010, 2590);
rlinkOut("vehicle_visual_refresh_result_dispatch", "Wake → resultado", 3010, 2670);
const resultOrigins = ["vehicle_visual_refresh_result_cache_active", "vehicle_visual_refresh_result_cache_settle",
  "vehicle_visual_refresh_result_request_active", "vehicle_visual_refresh_result_departure",
  "vehicle_visual_refresh_result_wait", "vehicle_visual_refresh_result_backoff",
  "vehicle_visual_refresh_result_minimum", "vehicle_visual_refresh_result_cache",
  "vehicle_visual_refresh_result_dispatch"];
refreshGrouped({
  id: "vehicle_visual_refresh_result_in", type: "link in", z: VEHICLE_TAB,
  g: refreshDecisionGroup.id, name: "Convergir exatamente um resultado", links: resultOrigins,
  x: 3330, y: 2580, wires: [["b33e117e55bdb5ed"]]
});
const refreshOutput = required("b33e117e55bdb5ed");
refreshOutput.name = "Persistir lifecycle e rotear pedido";
refreshOutput.func = source("vehicle-refresh-output.js");
refreshOutput.outputs = 5; refreshOutput.x = 3540; refreshOutput.y = 2580;
refreshOutput.g = refreshDecisionGroup.id;
if (!refreshDecisionGroup.nodes.includes(refreshOutput.id)) {
  refreshDecisionGroup.nodes.push(refreshOutput.id);
}
for (const id of ["eb4b8a519ab0bc28", "vehicle_primary_manual_blocked_route_out_v1",
  "vehicle_primary_refresh_notification_requested_out_v1"]) {
  const node = required(id);
  node.g = refreshDecisionGroup.id;
  if (!refreshDecisionGroup.nodes.includes(id)) refreshDecisionGroup.nodes.push(id);
}
Object.assign(required("eb4b8a519ab0bc28"), { x: 3880, y: 2500 });
Object.assign(required("vehicle_primary_manual_blocked_route_out_v1"), { x: 3880, y: 2580 });
Object.assign(required("vehicle_primary_refresh_notification_requested_out_v1"), { x: 3880, y: 2660 });
refreshGrouped({
  id: "vehicle_visual_refresh_dispatch_out", type: "link out", z: VEHICLE_TAB,
  g: refreshDecisionGroup.id, name: "Wake → gate final", mode: "link",
  links: ["vehicle_visual_refresh_dispatch_in"], x: 3880, y: 2420, wires: []
});
refreshGrouped({
  id: "vehicle_visual_refresh_cache_out", type: "link out", z: VEHICLE_TAB,
  g: refreshDecisionGroup.id, name: "Cache → gate final", mode: "link",
  links: ["vehicle_visual_refresh_cache_in"], x: 3880, y: 2740, wires: []
});
refreshOutput.wires = [
  ["vehicle_visual_refresh_dispatch_out"], ["eb4b8a519ab0bc28"],
  ["vehicle_primary_manual_blocked_route_out_v1"],
  ["vehicle_primary_refresh_notification_requested_out_v1"],
  ["vehicle_visual_refresh_cache_out"]
];
grouped(executionGroup.id, {
  id: "vehicle_visual_refresh_dispatch_in", type: "link in", z: VEHICLE_TAB,
  g: executionGroup.id, name: "Receber wake autorizado pela política",
  links: ["vehicle_visual_refresh_dispatch_out"], x: 550, y: 720,
  wires: [["vehicle_primary_refresh_dispatch_guard_v1"]]
});
grouped(executionGroup.id, {
  id: "vehicle_visual_refresh_cache_in", type: "link in", z: VEHICLE_TAB,
  g: executionGroup.id, name: "Receber cache probe autorizado",
  links: ["vehicle_visual_refresh_cache_out"], x: 550, y: 1080,
  wires: [["vehicle_primary_cache_probe_dispatch_guard_v1"]]
});
executionGroup.nodes = executionGroup.nodes.filter((id) => id !== "b33e117e55bdb5ed" &&
  !["eb4b8a519ab0bc28", "vehicle_primary_manual_blocked_route_out_v1",
    "vehicle_primary_refresh_notification_requested_out_v1"].includes(id));

const blockedNotice = required("vehicle_primary_manual_blocked_route_in_v1");
blockedNotice.wires = [["vehicle_visual_blocked_notification_catalog"]];
grouped(executionGroup.id, {
  id: "vehicle_visual_blocked_notification_catalog", type: "change", z: VEHICLE_TAB, g: executionGroup.id,
  name: "Texto pt-BR/en", x: 765, y: 900, wires: [["vehicle_primary_manual_refresh_blocked_notification_v1"]],
  rules: [{ t: "set", p: "notification", pt: "msg", tot: "jsonata", to: `(
  /* Presentation only: the wait itself stays in seconds. */
  $wait := vehicle_notification_wait_s;
  $phrase := function($seconds, $names, $and) {(
    $n := $seconds < 60 ? $ceil($seconds) : $ceil($seconds / 60) * 60;
    $values := [$floor($n / 86400), $floor($n % 86400 / 3600), $floor($n % 3600 / 60), $n % 60];
    $parts := [$map($values, function($v, $i) { $v > 0 ? $string($v) & " " & $names[$i] & ($v = 1 ? "" : "s") })];
    $count($parts) < 2 ? $parts[0] : $join($parts[[0..$count($parts) - 2]], ", ") & $and & $parts[-1]
  )};
  $known := $type($wait) = "number" and $wait > 0;
  {
    "id":notification.id,"severity":"info","title":"Atualização do vehicle_primary não enviada",
    "message":"Já existe uma tentativa dentro da janela de proteção. Nenhuma nova consulta foi enviada" &
      ($known ? "; reavaliar em " & $phrase($wait, ["dia","hora","minuto","segundo"], " e ") : "") & ".",
    "translations":{"en":{"title":"Vehicle: refresh request held",
      "message":"A recent refresh attempt is still within its cooldown window. No new request was sent." &
        ($known ? " Check again in " & $phrase($wait, ["day","hour","minute","second"], " and ") & "." : "")}}
  }
)` }],
});

const remoteMonitor = required("vehicle_primary_remote_command_monitor_v1");
remoteMonitor.func = source("vehicle-primary-remote-command-monitor.js");
remoteMonitor.name = "Classificar resultado";
// One record and one notice per remote-command attempt: the attempt_id is
// minted before the call; every receipt (call accepted, call error, earlier
// refusal) carries it to the monitor, which also joins the HA attempt.
const remoteRequestGroup = "vehicle_primary_remote_request_group_v1";
grouped(remoteRequestGroup, {
  id: "vehicle_visual_remote_attempt_open", type: "function", z: VEHICLE_TAB, g: remoteRequestGroup,
  name: "Abrir tentativa: attempt_id antes do pedido", func: source("vehicle-primary-remote-attempt-open.js"),
  outputs: 1, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x: 1490, y: 1400,
  wires: [["vehicle_primary_remote_test_mode_v1"]],
});
const remoteNotBusy = required("vehicle_primary_remote_not_busy_v1");
remoteNotBusy.wires = [remoteNotBusy.wires[0], ["vehicle_visual_remote_attempt_open"]];
for (const id of ["vehicle_primary_remote_request_invalid_v1", "vehicle_primary_remote_request_unavailable_v1",
  "vehicle_primary_remote_request_busy_v1", "vehicle_primary_remote_request_service_failure_v1"]) {
  const rule = required(id).rules.find((item) => item.p === "payload");
  rule.to = rule.to.replace('"preconditions":payload.preconditions,,', '"preconditions":payload.preconditions,');
  if (!rule.to.includes('"attempt_id"')) {
    rule.to = rule.to.replace(/\n  "test_mode":payload\.test_mode\n\}\)$/,
      '\n  "test_mode":payload.test_mode,\n  "attempt_id":payload.attempt_id,\n  "source":"nodered"\n})');
  }
  if (!rule.to.includes('"source":"nodered"')) throw new Error(`Recibo sem attempt_id: ${id}`);
  if (rule.to.includes(",,")) throw new Error(`Recibo com JSONata inválida: ${id}`);
}
required("vehicle_primary_remote_request_accepted_v1").wires = [["vehicle_primary_remote_request_failure_out_v1"]];
required("vehicle_primary_remote_request_accepted_v1").name = "Pedido aceito: recibo para o resultado final";
required("vehicle_primary_remote_request_failure_out_v1").name = "Recibo do pedido → resultado canônico";
required("vehicle_primary_remote_request_failure_in_v1").name = "Receber recibo do pedido (attempt_id)";
const refreshError = required("vehicle_primary_api_error_log_v1");
refreshError.func = source("vehicle-primary-refresh-error.js");
for (const [originId, id, file, destination, x, y] of [
  ["vehicle_primary_refresh_notification_in_v1", "vehicle_visual_refresh_notification_catalog",
    "vehicle-primary-refresh-notification-catalog.js", "vehicle_primary_refresh_notification_guard_v1", 945, 1100],
  [remoteMonitor.id, "vehicle_visual_command_notification_catalog", "vehicle-primary-command-notification-catalog.js",
    "vehicle_primary_remote_command_guard_v1", 3860, 1410],
]) {
  const origin = required(originId);
  origin.wires = [[id]];
  grouped(origin.g, {
    id, type: "function", z: VEHICLE_TAB, g: origin.g, name: "Texto pt-BR/en", func: source(file),
    outputs: 1, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires: [[destination]],
  });
}
// The classifier stays small: confirmations go straight to the text, attempt
// evidence goes through the ledger that keeps one notice per attempt.
grouped(remoteMonitor.g, {
  id: "vehicle_visual_remote_attempt_ledger", type: "function", z: VEHICLE_TAB, g: remoteMonitor.g,
  name: "Um aviso por tentativa", func: source("vehicle-primary-remote-attempt-ledger.js"),
  outputs: 1, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x: 3620, y: 1460,
  wires: [["vehicle_visual_command_notification_catalog"]],
});
remoteMonitor.outputs = 2;
remoteMonitor.wires = [["vehicle_visual_command_notification_catalog"], ["vehicle_visual_remote_attempt_ledger"]];
required(VEHICLE_TAB).info = "Localização, evidência de uso, direção, armamento, dedupe e confirmação semântica do wake são explícitos. Funções apenas adaptam payloads, calculam distância e persistem contratos; efeitos permanecem em gates próprios.";

flows = reconcileGeneratedFlows(originalFlows, flows, {
  isOwned: (node) => generated.has(node.id),
});
fs.writeFileSync(outputPath, `${JSON.stringify(flows, null, 4)}\n`);
console.log(`Location lifecycle visual flow installed in ${outputPath}`);
