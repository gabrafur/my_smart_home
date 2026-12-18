#!/usr/bin/env node
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

// leituras_carro: one coherence gate for the car's readings. Every indicator
// (dashboard, calculated range, PBEV reference, mileage) reads the checked
// values, never a raw report that contradicts the others.
const TAB = "vehicle_reading_tab";
const PREFIX = "vehicle_reading_";
const SERVER = "4126427d5e161a03";
const BROKER = "721c47f31046b8bc";
const ENTITIES = {
  odometer: "sensor.garagem_vehicle_primary_odometer",
  fuel: "sensor.vehicle_primary_fuel_level",
  range: "sensor.garagem_vehicle_primary_total_driving_range",
  reported_at: "sensor.vehicle_primary_last_updated_at",
};
export const POLICY_DEFAULTS = {
  drop_points: 10, min_km_per_point: 1.5, max_speed_kmh: 160, odometer_tolerance_km: 5,
  min_km_per_liter: 3, max_km_per_liter: 20, ratio_tolerance: 1.6, confirm_minutes: 45, confirm_reports: 3,
};
const source = (name) => fs.readFileSync(new URL(`./functions/vehicle-reading-${name}.js`, import.meta.url), "utf8").trimEnd();

export function installVehicleReadingCheck(flows) {
  const nodes = [{
    id: TAB, type: "tab", label: "leituras_carro", disabled: false,
    info: "Confere cada relatório do carro antes de qualquer indicador: hodômetro contra o tempo, combustível contra a distância rodada e autonomia contra o combustível. Leitura incoerente fica retida até ser confirmada por vários relatórios. Publica os valores conferidos; TESTE não publica no MQTT.",
    env: [],
  }];
  const groups = new Map();
  const id = (name) => PREFIX + name;
  const group = (key, name, x, y, w, h) => {
    const entry = {
      id: id(key), type: "group", z: TAB, name,
      style: { label: true, "label-position": "nw", color: "#1f2937", stroke: "#0f766e" },
      nodes: [], x, y, w, h,
    };
    groups.set(key, entry);
    nodes.push(entry);
  };
  const add = (key, kind, type, name, x, y, targets, config = {}) => {
    const owner = groups.get(kind);
    owner.nodes.push(id(key));
    nodes.push({ id: id(key), type, z: TAB, g: owner.id, name, ...config, x, y,
      wires: targets.map((output) => output.map(id)) });
  };
  const inject = (key, kind, name, x, y, target, properties, config = {}) =>
    add(key, kind, "inject", name, x, y, [[target]], {
      props: properties, repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", ...config,
    });
  const fn = (key, kind, name, x, y, func, targets) =>
    add(key, kind, "function", name, x, y, targets, {
      func, outputs: Math.max(1, targets.length), timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [],
    });
  const linkOut = (key, kind, name, x, y, target) =>
    add(key, kind, "link out", name, x, y, [], { mode: "link", links: [id(target)] });
  const linkIn = (key, kind, name, x, y, origins, target) =>
    add(key, kind, "link in", name, x, y, [[target]], { links: origins.map(id) });
  const property = (p, v, vt = "str") => ({ p, v, vt });
  const production = property("test_mode", "false", "bool");

  group("policy", "0. Parâmetros visíveis (rejeição mantém o último valor válido)", 64, 20, 900, 150);
  add("policy_notes", "policy", "comment", "Limites e unidades dos parâmetros", 230, 60, [], {
    info: [
      "drop_points: queda do tanque, em pontos percentuais, que exige distância para ser aceita (padrão 10, 5..50).",
      "min_km_per_point: km mínimos rodados por ponto de queda (padrão 1,5 = 3 km/L num tanque de 50 L; 0,5..5).",
      "max_speed_kmh: velocidade média máxima entre relatórios para o hodômetro subir (padrão 160, 80..300).",
      "odometer_tolerance_km: km de tolerância do hodômetro para baixo e para cima (padrão 5, 0..50).",
      "min_km_per_liter / max_km_per_liter: faixa física da autonomia do Bluelink para o combustível aceito (padrão 3 e 20).",
      "ratio_tolerance: quanto a relação km por ponto do Bluelink pode mudar de um relatório para outro (padrão 1,6 vez, 1,1..3).",
      "confirm_minutes / confirm_reports: tempo e número de relatórios distintos que confirmam um valor retido (padrão 45 min e 3).",
    ].join("\n"),
  });
  inject("policy_apply", "policy", "Aplicar parâmetros", 200, 120, "policy_store",
    [{ p: "payload", v: JSON.stringify(POLICY_DEFAULTS), vt: "json" }], { once: true, onceDelay: 1 });
  fn("policy_store", "policy", "Validar e guardar parâmetros", 520, 120, source("policy"), []);

  group("read", "1. Gatilhos e leitura do relatório do carro", 64, 220, 1430, 190);
  add("changes", "read", "server-state-changed", "Leitura ou horário do carro mudou", 240, 270, [["settle"]], {
    server: SERVER, version: 6, outputs: 1, exposeAsEntityConfig: "",
    entities: { entity: Object.values(ENTITIES), substring: [], regex: [] },
    outputInitially: true, outputOnlyOnStateChange: true, stateType: "str",
    ifState: "", ifStateType: "str", ifStateOperator: "is", for: "0", forType: "num", forUnits: "minutes",
    ignorePrevStateNull: false, ignorePrevStateUnknown: false, ignorePrevStateUnavailable: false,
    ignoreCurrentStateUnknown: false, ignoreCurrentStateUnavailable: false,
    outputProperties: [{ property: "test_mode", propertyType: "msg", value: "false", valueType: "bool" }],
  });
  inject("accept", "read", "Aceitar leituras atuais", 540, 370, "entities",
    [production, property("reading_event", "accept_current")]);
  add("settle", "read", "trigger", "Esperar 5 s o relatório completo", 520, 270, [["entities"]], {
    op1: "", op2: "", op1type: "nul", op2type: "payl", duration: "5", extend: true, overrideDelay: false,
    units: "s", reset: "", bytopic: "all", topic: "topic", outputs: 1,
  });
  add("entities", "read", "ha-get-entities", "Ler hodômetro, combustível, autonomia e horário", 800, 320, [["extract"]], {
    server: SERVER, version: 1, rules: [{
      condition: "state_object", property: "entity_id", logic: "includes", value: Object.values(ENTITIES).join(", "), valueType: "str",
    }],
    outputType: "array", outputEmptyResults: true, outputLocationType: "msg", outputLocation: "reading_entities",
    outputResultsCount: 1, blockInputOverrides: true,
  });
  add("extract", "read", "change", "Extrair relatório", 1110, 320, [["read_out"]], {
    rules: [{ t: "set", p: "reading_raw", pt: "msg", tot: "jsonata", to: `{
${Object.entries(ENTITIES).map(([field, entity]) => `      "${field}": reading_entities[entity_id = "${entity}"][0].state`).join(",\n")}
    }` }],
    action: "", property: "", from: "", to: "", reg: false,
  });
  linkOut("read_out", "read", "Relatório → conferir", 1370, 320, "check_in");

  group("gate", "2. Conferir uma leitura com as outras", 64, 460, 900, 130);
  linkIn("check_in", "gate", "Receber relatório real ou de TESTE", 115, 520, ["read_out", "test_out"], "check");
  fn("check", "gate", "Conferir hodômetro, combustível e autonomia", 400, 520, source("check"), [["publish_out"]]);
  linkOut("publish_out", "gate", "Conferido → publicar", 720, 520, "publish_in");

  group("effect", "3. Publicar no Home Assistant ou dry-run", 64, 640, 1010, 190);
  linkIn("publish_in", "effect", "Receber resultado", 115, 700, ["publish_out"], "effect_gate");
  add("effect_gate", "effect", "switch", "Produção ou TESTE?", 330, 700, [["publish"], ["dry_run"]], {
    property: "payload.test_mode", propertyType: "msg", rules: [{ t: "false" }, { t: "true" }],
    checkall: "false", repair: false, outputs: 2,
  });
  fn("publish", "effect", "Descoberta MQTT e estado", 620, 680, source("publish"), [["mqtt"]]);
  add("mqtt", "effect", "mqtt out", "Publicar leituras conferidas", 900, 680, [], {
    topic: "", qos: "1", retain: "true", respTopic: "", contentType: "application/json",
    userProps: "", correl: "", expiry: "", broker: BROKER,
  });
  fn("dry_run", "effect", "TESTE: registrar publicação simulada", 640, 760, source("dry-run"), []);

  group("test", "4. TESTE manual sem MQTT, sem serviço e sem notificação real", 64, 880, 1010, 600);
  add("test_help", "test", "comment", "TESTE: siga a ordem dos números", 300, 920, [], {
    info: [
      "Relógio e relatórios sintéticos; resultado no terminal dry-run.",
      "T1 reset → T2 base 37% / 170 km / 52.955 km: ok.",
      "T3 falha do provedor 0% / 0 km parado: retido, segue 37% / 170 km. T4 volta 37%: ok, nada mudou.",
      "T5 consumo real 33% depois de 30 km: aceito. T6 abastecimento 100% / 470 km: aceito na hora.",
      "T7 salto do hodômetro +900 km em 15 min: retido. T8 e T9 o mesmo salto 30 e 60 min depois: confirmado.",
    ].join("\n"),
  });
  const base = Date.parse("2026-12-17T21:00:00Z");
  const at = (minutes) => String(base + minutes * 60_000);
  const scenarios = [
    ["test_reset", "T1 reset", { event: "reset" }],
    ["test_base", "T2 base coerente", { t: 0, odometer: 52955, fuel: 37, range: 170 }],
    ["test_glitch", "T3 0% e 0 km parado", { t: 15, odometer: 52955, fuel: 0, range: 0 }],
    ["test_back", "T4 leitura volta", { t: 30, odometer: 52955, fuel: 37, range: 170 }],
    ["test_driven", "T5 consumo real", { t: 90, odometer: 52985, fuel: 33, range: 150 }],
    ["test_refill", "T6 abastecimento", { t: 120, odometer: 52986, fuel: 100, range: 470 }],
    ["test_jump", "T7 salto do hodômetro", { t: 135, odometer: 53886, fuel: 100, range: 470 }],
    ["test_jump_again", "T8 salto 30 min depois", { t: 165, odometer: 53886, fuel: 100, range: 470 }],
    ["test_jump_confirmed", "T9 salto 60 min depois", { t: 195, odometer: 53886, fuel: 100, range: 470 }],
  ];
  scenarios.forEach(([key, label, s], index) => {
    const props = [property("test_mode", "true", "bool")];
    if (s.event) props.push(property("reading_event", s.event));
    if (s.t !== undefined) props.push(property("reading_now", at(s.t), "num"));
    for (const field of ["odometer", "fuel", "range"]) {
      if (s[field] !== undefined) props.push(property(`reading_test_${field}`, String(s[field]), "num"));
    }
    inject(key, "test", label, 230, 980 + index * 45, "test_reading", props);
  });
  fn("test_reading", "test", "TESTE: relatório sintético", 600, 1160, source("test-reading"), [["test_out"]]);
  linkOut("test_out", "test", "TESTE → conferir", 880, 1160, "check_in");

  const owned = (node) => node.id.startsWith(PREFIX);
  return reconcileGeneratedFlows(flows, [...flows.filter((node) => !owned(node)), ...nodes], { isOwned: owned });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = process.argv[2] ?? new URL("../flows.json", import.meta.url);
  const output = process.argv[3] ?? input;
  const flows = JSON.parse(fs.readFileSync(input, "utf8"));
  fs.writeFileSync(output, `${JSON.stringify(installVehicleReadingCheck(flows), null, 4)}\n`);
}
