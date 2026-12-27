#!/usr/bin/env node
// Weekly battery notice (owner backlog F8): every Sunday at 10:00 one push lists the fixed batteries of the
// house and the car that need attention. Idempotent: regenerates only the nodes it owns.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const outputPath = path.resolve(process.argv[3] ?? sourcePath);
const functionDir = path.join(here, "functions");
const TAB = "battery_weekly_tab";
const HUB_IN = "notification_hub_mobile_in";
const SERVER = "4126427d5e161a03";
// Same devices as the Baterias view of the Sistema dashboard (homeassistant/dashboards/sistema.yaml).
export const BATTERY_WEEKLY_ENTITIES = Object.freeze({
  gate_button: "sensor.botao_portao_garagem_battery",
  ir_controller: "sensor.controlador_ir_battery",
  vacuum: "sensor.sala_de_estar_robo_aspirador_battery",
  car_12v: "sensor.vehicle_primary_car_battery_level",
  car_key: "binary_sensor.creta_smart_key_battery_warning",
});

const flows = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
const source = (name) => fs.readFileSync(path.join(functionDir, name), "utf8").trimEnd();
const owned = (node) => node.id === TAB || node.id.startsWith("battery_weekly_");
const removed = new Set(flows.filter(owned).map((node) => node.id));
const next = flows.filter((node) => !owned(node));
for (const node of next) {
  for (const field of ["nodes", "scope", "links"]) {
    if (Array.isArray(node[field])) node[field] = node[field].filter((id) => !removed.has(id));
  }
  if (Array.isArray(node.wires)) node.wires = node.wires.map((wire) => Array.isArray(wire) ? wire.filter((id) => !removed.has(id)) : wire);
}

const nodes = [];
const add = (node) => { nodes.push(node); return node.id; };
const group = (id, name, x, y, w, h, color, fill) => add({
  id, type: "group", z: TAB, name,
  style: { label: true, "label-position": "nw", color: "#1f2937", stroke: color, "stroke-opacity": "1", fill, "fill-opacity": "0.35" },
  nodes: [], x, y, w, h,
});
const groups = {
  policy: group("battery_weekly_policy_group", "0. Política: domingo 10h, abaixo de 25% ou sem leitura", 64, 20, 620, 180, "#2563eb", "#dbeafe"),
  decision: group("battery_weekly_decision_group", "1. Ler baterias, decidir e avisar pelo hub móvel", 720, 20, 1660, 180, "#0f766e", "#ccfbf1"),
  test: group("battery_weekly_test_group", "2. Teste manual — dry-run do hub", 64, 240, 620, 300, "#0891b2", "#cffafe"),
};
const grouped = (groupId, node) => {
  add(node); nodes.find((entry) => entry.id === groupId).nodes.push(node.id); return node.id;
};
const fn = (id, g, name, file, outputs, x, y, wires) => grouped(g, {
  id, type: "function", z: TAB, g, name, func: source(file), outputs,
  timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires,
});
const inject = (id, g, name, props, x, y, wires, extra = {}) => grouped(g, {
  id, type: "inject", z: TAB, g, name, props, repeat: "", crontab: "", once: false,
  onceDelay: 0.1, topic: "", x, y, wires, ...extra,
});
const linkOut = (id, g, name, targets, x, y) => grouped(g, {
  id, type: "link out", z: TAB, g, name, mode: "link", links: [targets], x, y, wires: [],
});
const linkIn = (id, g, name, origins, destination, x, y) => grouped(g, {
  id, type: "link in", z: TAB, g, name, links: origins, x, y, wires: [[destination]],
});

add({
  id: TAB, type: "tab", label: "aviso_semanal_baterias", disabled: false,
  info: "Pendência F8 do proprietário (17/11/2026, retomada em 11/12/2026): todo domingo às 10h (TZ do Node-RED), um push para resident_primary lista as baterias fixas que precisam de atenção, em vez de descobrir só depois que o aparelho morre. Casa: botão do portão, controlador IR e aspirador, abaixo de 25% ou sem leitura. Carro: bateria 12 V abaixo de 25% e aviso da chave presencial; sem leitura do carro não avisa, porque a nuvem do carro fica indisponível enquanto ele dorme. Celulares ficam de fora: carregam todo dia. Sem nada para conferir, não há push. Um aviso por semana ISO. TESTE termina no dry-run do hub.",
  env: [],
});

grouped(groups.policy, {
  id: "battery_weekly_policy_note", type: "comment", z: TAB, g: groups.policy,
  name: "Limite 25%; um aviso por semana; lista igual à aba Baterias.",
  info: "O limite fica em tools/functions/battery-weekly-evaluate.js. As entidades e o catálogo de avisos ficam em tools/install-battery-weekly-flow.mjs.",
  x: 360, y: 60, wires: [],
});
inject("battery_weekly_schedule", groups.policy, "Agenda: domingo 10:00 (TZ do Node-RED)", [{ p: "payload" }], 250, 130,
  [["battery_weekly_schedule_out"]], { crontab: "0 10 * * 0", payload: "", payloadType: "date" });
linkOut("battery_weekly_schedule_out", groups.policy, "Agenda → leitura", "battery_weekly_schedule_in", 560, 130);

linkIn("battery_weekly_schedule_in", groups.decision, "Receber agenda", ["battery_weekly_schedule_out"], "battery_weekly_read", 770, 80);
const jsonata = `{${Object.entries(BATTERY_WEEKLY_ENTITIES).map(([key, entity]) => `"${key}": $entities("${entity}")`).join(", ")}}`;
grouped(groups.decision, {
  id: "battery_weekly_read", type: "api-current-state", z: TAB, g: groups.decision,
  name: "FONTE: ler as 5 baterias da aba Baterias", server: SERVER, version: 3, outputs: 1,
  halt_if: "", halt_if_type: "str", halt_if_compare: "is", entity_id: BATTERY_WEEKLY_ENTITIES.gate_button,
  state_type: "str", blockInputOverrides: true,
  outputProperties: [{ property: "battery_readings", propertyType: "msg", value: jsonata, valueType: "jsonata" }],
  for: "0", forType: "num", forUnits: "minutes", override_topic: false, state_location: "payload",
  override_payload: "msg", entity_location: "data", override_data: "msg", x: 1010, y: 80, wires: [["battery_weekly_evaluate"]],
});
linkIn("battery_weekly_test_in", groups.decision, "Receber leituras TESTE", ["battery_weekly_test_out"], "battery_weekly_evaluate", 1160, 150);
fn("battery_weekly_evaluate", groups.decision, "Avaliar baterias da semana", "battery-weekly-evaluate.js", 1, 1370, 80, [["battery_weekly_notice_catalog"]]);
const noticeCatalog = `(
  $issues := _battery_weekly_issues;
  $test := _battery_weekly.test_mode;
  $labels := {
    "gate_button": ["Botão do portão", "Gate button"],
    "ir_controller": ["Controlador IR", "IR controller"],
    "vacuum": ["Aspirador", "Vacuum"],
    "car_12v": ["Bateria 12 V do carro", "Car 12 V battery"],
    "car_key": ["Chave presencial do carro", "Car key fob"]
  };
  $items := function($language, $dates) {
    $join($map($issues, function($issue) {
      $lookup($labels, $issue.key)[$language] & ": " & (
        $issue.kind = "low" ? $string($issue.percent) & "%" :
        $issue.kind = "warning" ? ["bateria fraca", "low battery"][$language] :
        ["sem leitura", "no reading"][$language] &
          ($dates and $issue.since != "" ? [" desde ", " since "][$language] & $issue.since : "")
      )
    }), "; ")
  };
  $titlePrefix := $test ? "TESTE — " : "";
  $bodyPrefix := $test ? "[TESTE] " : "";
  /* Without the dates when the text does not fit the phone; the dashboard shows them. */
  $fit := function($text) { $length($text(true)) <= 238 ? $text(true) : $text(false) };
  {
    "title": $titlePrefix & "Baterias da semana",
    "message": $fit(function($dates) { $bodyPrefix & "Precisam de atenção: " & $items(0, $dates) &
      ". Detalhes na aba Baterias do painel Sistema." }),
    "translations": { "en": {
      "title": $titlePrefix & "Batteries: weekly check",
      "message": $fit(function($dates) { $bodyPrefix & "Needs attention: " & $items(1, $dates) &
        ". Where to look: the Baterias tab on the Sistema dashboard." })
    } }
  }
)`;
grouped(groups.decision, {
  id: "battery_weekly_notice_catalog", type: "change", z: TAB, g: groups.decision,
  name: "Baterias · PT / EN",
  rules: [
    { t: "set", p: "_battery_weekly_notice", pt: "msg", to: noticeCatalog, tot: "jsonata" },
    { t: "set", p: "payload", pt: "msg", to: "_battery_weekly_notice.message", tot: "msg" },
    { t: "set", p: "notification", pt: "msg", tot: "jsonata",
      to: '{"source":"aviso_semanal_baterias","recipients":["resident_primary"],"profile":"simple","severity":"warning","title":_battery_weekly_notice.title,"translations":_battery_weekly_notice.translations,"test_mode":_battery_weekly.test_mode}' },
    { t: "delete", p: "_battery_weekly_notice", pt: "msg" },
    { t: "delete", p: "_battery_weekly_issues", pt: "msg" },
  ],
  action: "", property: "", from: "", to: "", reg: false,
  x: 1590, y: 80, wires: [["battery_weekly_hub_call"]],
});
grouped(groups.decision, {
  id: "battery_weekly_hub_call", type: "link call", z: TAB, g: groups.decision,
  name: "Hub móvel → resident_primary", links: [HUB_IN], linkType: "static", timeout: "180",
  x: 1810, y: 80, wires: [["battery_weekly_mode"]],
});
grouped(groups.decision, {
  id: "battery_weekly_mode", type: "switch", z: TAB, g: groups.decision, name: "Aviso real ou TESTE?",
  property: "_battery_weekly.test_mode", propertyType: "msg",
  rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
  x: 2020, y: 80, wires: [["battery_weekly_dry_run_terminal"], ["battery_weekly_result"]],
});
fn("battery_weekly_result", groups.decision, "Resultado visível do aviso", "battery-weekly-result.js", 0, 2230, 60, []);
fn("battery_weekly_dry_run_terminal", groups.decision, "TESTE FINAL: nenhum celular acionado", "battery-weekly-dry-run.js", 0, 2230, 130, []);

const entity = (state, lastChanged = "2026-12-01T12:00:00Z") => ({ state, last_changed: lastChanged });
const readings = (overrides) => JSON.stringify({
  gate_button: entity("100"), ir_controller: entity("80"), vacuum: entity("100"), car_12v: entity("61"), car_key: entity("off"),
  ...overrides,
});
inject("battery_weekly_test_reset", groups.test, "TESTE 1: zerar a semana de teste", [
  { p: "test_mode", v: "true", vt: "bool" },
  { p: "battery_weekly_reset", v: "true", vt: "bool" },
], 250, 290, [["battery_weekly_test_out"]]);
inject("battery_weekly_test_ok", groups.test, "TESTE 2: tudo em dia (sem push)", [
  { p: "test_mode", v: "true", vt: "bool" },
  { p: "battery_readings", v: readings({}), vt: "json" },
], 250, 340, [["battery_weekly_test_out"]]);
inject("battery_weekly_test_attention", groups.test, "TESTE 3: botão 18% e IR sem leitura", [
  { p: "test_mode", v: "true", vt: "bool" },
  { p: "battery_readings", v: readings({ gate_button: entity("18"), ir_controller: entity("unavailable") }), vt: "json" },
], 250, 390, [["battery_weekly_test_out"]]);
inject("battery_weekly_test_car", groups.test, "TESTE 4: 12 V 20% e chave fraca", [
  { p: "test_mode", v: "true", vt: "bool" },
  { p: "battery_readings", v: readings({ car_12v: entity("20"), car_key: entity("on") }), vt: "json" },
], 250, 440, [["battery_weekly_test_out"]]);
grouped(groups.test, {
  id: "battery_weekly_test_note", type: "comment", z: TAB, g: groups.test,
  name: "Ordem: 1, depois 2, 3 ou 4 (o 3 e o 4 avisam uma vez por semana)",
  info: "As leituras TESTE entram na mesma avaliação da produção, com semana própria em memória, e o hub móvel responde do dry-run: nenhum celular é acionado.",
  x: 330, y: 500, wires: [],
});
linkOut("battery_weekly_test_out", groups.test, "Leituras TESTE → avaliação real", "battery_weekly_test_in", 560, 390);

next.push(...nodes);
fs.writeFileSync(outputPath, `${JSON.stringify(next, null, 4)}\n`);
console.log(`Aviso semanal de baterias instalado em ${outputPath}`);
