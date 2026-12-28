#!/usr/bin/env node
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

// medidor_energia: what the house meter really reports, read on the local network by
// Tuya Local, with no cloud. The counter stays the only fact used for the average and the alert.
const TAB = "energy_meter_tab";
const PREFIX = "energy_meter_";
const SERVER = "4126427d5e161a03";
const BROKER = "721c47f31046b8bc";
export const ENTITIES = {
  energy: "sensor.kws_306wf_t1_energy",
  power: "sensor.kws_306wf_t1_power",
  frequency: "sensor.kws_306wf_t1_frequency",
};
export const POLICY_DEFAULTS = { max_gap_min: 45, frozen_min: 180, window_min: 60, max_kw: 75 };
const source = (name) => fs.readFileSync(new URL(`./functions/energy-meter-${name}.js`, import.meta.url), "utf8").trimEnd();

export function installEnergyMeter(flows) {
  const nodes = [{
    id: TAB, type: "tab", label: "medidor_energia", disabled: false,
    info: "Confere o medidor da casa pelo contador de energia, lido pela rede local com a Tuya Local, sem internet. Tensão, corrente e potência por fase ficam nos sensores do próprio medidor. Calcula a potência média pela diferença do contador, marca a potência zero como no_data só quando a média chega a 0,1 kW e avisa uma vez quando as leituras numéricas no Home Assistant seguem sem avanço do contador; isso não prova que o medidor está conectado. Medidor desconectado continua com monitoramento_tuya. TESTE não publica nem avisa.",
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
      "max_gap_min: maior intervalo, em minutos, entre avanços do contador para calcular a média (padrão 45, 20..120; o medidor envia a cada 15).",
      "frozen_min: o aviso abre depois de mais que estes minutos de leituras numéricas no Home Assistant sem avanço do contador (padrão 180, 60..1440; maior que max_gap_min).",
      "window_min: janela da potência média, em minutos (padrão 60, 30..180).",
      "max_kw: potência média acima da qual um avanço é tratado como salto do contador (padrão 75, 5..150).",
    ].join("\n"),
  });
  inject("policy_apply", "policy", "Aplicar parâmetros", 200, 120, "policy_store",
    [{ p: "payload", v: JSON.stringify(POLICY_DEFAULTS), vt: "json" }], { once: true, onceDelay: 1 });
  fn("policy_store", "policy", "Validar e guardar parâmetros", 520, 120, source("policy"), []);

  group("read", "1. Conferir contador no Home Assistant e canais auxiliares no cache", 64, 220, 1310, 130);
  inject("tick", "read", "A cada 5 min", 180, 290, "counter", [production, property("meter_started", "", "date")], { repeat: "300", once: true, onceDelay: 60 });
  add("counter", "read", "ha-api", "Consultar contador", 425, 290, [["entities"]], {
    server: SERVER, version: 1, debugenabled: false, protocol: "http", method: "get",
    path: "/api/states/" + ENTITIES.energy, data: "", dataType: "json", responseType: "json",
    outputProperties: [{ property: "meter_live", propertyType: "msg", value: "", valueType: "results" }],
  });
  add("entities", "read", "ha-get-entities", "Potência e frequência", 680, 290, [["extract"]], {
    server: SERVER, version: 1, rules: [{
      condition: "state_object", property: "entity_id", logic: "includes", value: [ENTITIES.power, ENTITIES.frequency].join(", "), valueType: "str",
    }],
    outputType: "array", outputEmptyResults: true, outputLocationType: "msg", outputLocation: "meter_entities",
    outputResultsCount: 1, blockInputOverrides: true,
  });
  add("extract", "read", "change", "Extrair leitura", 960, 290, [["read_out"]], {
    rules: [{ t: "set", p: "meter_raw", pt: "msg", tot: "jsonata", to: `{
${Object.entries(ENTITIES).filter(([field]) => field !== "energy").map(([field, entity]) => `      "${field}": meter_entities[entity_id = "${entity}"][0].state`).join(",\n")},
      "energy": meter_live.state,
      "energy_changed_at": meter_live.last_changed
    }` }],
    action: "", property: "", from: "", to: "", reg: false,
  });
  linkOut("read_out", "read", "Leitura → conferir", 1210, 290, "check_in");

  group("gate", "2. Conferir contador, idade e canal de potência", 64, 400, 900, 130);
  linkIn("check_in", "gate", "Receber leitura real ou de TESTE", 115, 460, ["read_out", "test_out"], "check");
  fn("check", "gate", "Conferir contador e calcular média", 400, 460, source("check"), [["publish_out"]]);
  linkOut("publish_out", "gate", "Conferido → efeitos", 720, 460, "publish_in");

  group("effect", "3. Publicar e avisar, ou dry-run", 64, 580, 1010, 250);
  linkIn("publish_in", "effect", "Receber resultado", 115, 700, ["publish_out"], "effect_gate");
  add("effect_gate", "effect", "switch", "Produção ou TESTE?", 330, 700, [["publish", "alert"], ["dry_run"]], {
    property: "payload.test_mode", propertyType: "msg", rules: [{ t: "false" }, { t: "true" }],
    checkall: "false", repair: false, outputs: 2,
  });
  fn("publish", "effect", "Descoberta MQTT e estado", 620, 640, source("publish"), [["mqtt"]]);
  add("mqtt", "effect", "mqtt out", "Publicar medidor conferido", 900, 640, [], {
    topic: "", qos: "1", retain: "", respTopic: "", contentType: "application/json",
    userProps: "", correl: "", expiry: "", broker: BROKER,
  });
  fn("alert", "effect", "Aviso único: contador parado ou de volta", 660, 700, source("alert"), [["alert_out"]]);
  add("alert_out", "effect", "link out", "Aviso → monitor global", 960, 700, [], {
    mode: "link", links: ["global_observer_alert_to_dispatch_in"],
  });
  fn("dry_run", "effect", "TESTE: registrar efeito simulado", 640, 770, source("dry-run"), []);

  group("test", "4. TESTE manual sem MQTT e sem notificação real", 64, 880, 1010, 600);
  add("test_help", "test", "comment", "TESTE: siga a ordem dos números", 300, 920, [], {
    info: [
      "Relógio e leituras sintéticos; resultado no terminal dry-run.",
      "T1 reset → T2 base → T3 mais 0,30 kWh em 15 min: média 1,2 kW e canal de potência no_data.",
      "T4 mesmo valor após 3 h 5 min: frozen, aviso open. T5 repetido: sem novo aviso. T6 volta a contar: aviso close, sem média (intervalo longo).",
      "T7 medidor desconectado: offline, sem aviso daqui. T8 contador menor: counter_reset, sem média negativa.",
      "T9 Home Assistant sem conexão: a contagem para. T10 mesmo valor 3 h 5 min depois: late, sem aviso, porque a contagem recomeçou.",
    ].join("\n"),
  });
  const base = Date.parse("2026-12-26T12:00:00Z");
  const scenarios = [
    ["test_reset", "T1 reset", null, null],
    ["test_base", "T2 base", 0, 1180],
    ["test_normal", "T3 consumo normal", 15, 1180.3],
    ["test_frozen", "T4 contador parado", 200, 1180.3],
    ["test_frozen_again", "T5 parado, repetido", 205, 1180.3],
    ["test_back", "T6 voltou a contar", 210, 1184],
    ["test_offline", "T7 desconectado", 215, null],
    ["test_counter_reset", "T8 contador zerado", 225, 0.2],
    ["test_ha_lost", "T9 HA sem conexão", 230, 0.2, "lost"],
    ["test_ha_back", "T10 HA de volta, sem avanço", 415, 0.2],
  ];
  scenarios.forEach(([key, label, minutes, energy, link], index) => {
    const props = [property("test_mode", "true", "bool")];
    if (minutes === null) props.push(property("meter_event", "reset"));
    else props.push(property("meter_now", String(base + minutes * 60_000), "num"));
    if (energy !== null) props.push(property("meter_test_energy", String(energy), "num"));
    props.push(property("meter_link", link ?? "up"));
    inject(key, "test", label, 230, 980 + index * 45, "test_reading", props);
  });
  fn("test_reading", "test", "TESTE: leitura sintética", 600, 1140, source("test-reading"), [["test_out"]]);
  linkOut("test_out", "test", "TESTE → conferir", 880, 1140, "check_in");

  group("link", "5. Conexão com o Home Assistant (reinicia a contagem do aviso)", 64, 1530, 1010, 170);
  add("link_events", "link", "server-state-changed", "Eventos do contador", 210, 1590, [["link_store"]], {
    server: SERVER, version: 6, outputs: 1, exposeAsEntityConfig: "",
    entities: { entity: [ENTITIES.energy], substring: [], regex: [] },
    outputInitially: true, stateType: "str", ifState: "", ifStateType: "str", ifStateOperator: "is",
    outputOnlyOnStateChange: true, for: "0", forType: "num", forUnits: "minutes",
    ignorePrevStateNull: false, ignorePrevStateUnknown: false, ignorePrevStateUnavailable: false,
    ignoreCurrentStateUnknown: false, ignoreCurrentStateUnavailable: false, outputProperties: [],
  });
  add("link_status", "link", "status", "Status da conexão", 210, 1650, [["link_store"]], { scope: [id("link_events")] });
  fn("link_store", "link", "Guardar conexão e reiniciar contagem", 620, 1620, source("link"), []);

  const owned = (node) => node.id.startsWith(PREFIX);
  return reconcileGeneratedFlows(flows, [...flows.filter((node) => !owned(node)), ...nodes], { isOwned: owned, preserveLayout: false });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = process.argv[2] ?? new URL("../flows.json", import.meta.url);
  const output = process.argv[3] ?? input;
  const flows = JSON.parse(fs.readFileSync(input, "utf8"));
  fs.writeFileSync(output, `${JSON.stringify(installEnergyMeter(flows), null, 4)}\n`);
}
