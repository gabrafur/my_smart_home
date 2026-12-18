#!/usr/bin/env node
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

// quilometragem_carro: km in the current month, the previous month and the
// year, computed from the odometer's long-term statistics in Brasília time.
const TAB = "vehicle_mileage_tab";
const PREFIX = "vehicle_mileage_";
const SERVER = "4126427d5e161a03";
const BROKER = "721c47f31046b8bc";
const ODOMETER = "sensor.garagem_vehicle_primary_odometer";
// Live readings come from the coherence gate (leituras_carro); the long-term
// statistics stay on the raw sensor, filtered for spikes in the store step.
const CHECKED = "sensor.vehicle_primary_odometer_checked";
const REPORTED = "sensor.vehicle_primary_last_updated_at";
export const POLICY_DEFAULTS = {
  stale_hours: 24, decrease_tolerance_km: 5, decrease_confirm_minutes: 30,
  statistics_confirm_minutes: 60, inconsistent_confirm_minutes: 60,
  year_baseline_date: "", year_baseline_km: "",
};
const source = (name) => fs.readFileSync(new URL(`./functions/vehicle-mileage-${name}.js`, import.meta.url), "utf8").trimEnd();

export function installVehicleMileage(flows) {
  const nodes = [{
    id: TAB, type: "tab", label: "quilometragem_carro", disabled: false,
    info: "Quilômetros do mês atual, do mês anterior (e do mesmo período dele) e do ano, pelo histórico de longo prazo do hodômetro no horário de Brasília. Só alerta em erro confirmado; carro parado não é erro. TESTE não publica no MQTT nem notifica.",
    env: [
      { name: "ODOMETER_STATISTIC", value: ODOMETER, type: "str" },
      { name: "TZ", value: "America/Sao_Paulo", type: "str" },
    ],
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
  const statsRead = (key, name, x, y, request, result, target) =>
    add(key, "calc", "ha-api", name, x, y, [[target]], {
      server: SERVER, version: 1, debugenabled: false, protocol: "websocket", method: "get", path: "",
      data: request, dataType: "jsonata", responseType: "json",
      outputProperties: [{ property: result, propertyType: "msg", value: "", valueType: "results" }],
    });

  group("policy", "0. Parâmetros visíveis (rejeição mantém o último valor válido)", 64, 20, 900, 150);
  add("policy_notes", "policy", "comment", "Limites e unidades dos parâmetros", 230, 60, [], {
    info: [
      "stale_hours: horas sem leitura válida do carro até o erro (padrão 24, 6..168).",
      "decrease_tolerance_km: queda tolerada, em km, contra a maior leitura (padrão 5, 0..50). Quedas pequenas já ocorreram quando a nuvem devolveu uma amostra antiga.",
      "decrease_confirm_minutes: minutos de queda até o erro (padrão 30, 5..240).",
      "statistics_confirm_minutes: minutos de falha na leitura do histórico até o erro (padrão 60, 15..720).",
      "inconsistent_confirm_minutes: minutos de cálculo inconsistente até o erro (padrão 60, 15..720).",
      "year_baseline_date / year_baseline_km: leitura antiga informada pelo proprietário (AAAA-MM-DD, km), vazia por padrão. Sem ela, o ano é parcial desde o início do histórico.",
    ].join("\n"),
  });
  inject("policy_apply", "policy", "Aplicar parâmetros", 200, 120, "policy_store",
    [{ p: "payload", v: JSON.stringify(POLICY_DEFAULTS), vt: "json" }], { once: true, onceDelay: 1 });
  fn("policy_store", "policy", "Validar e guardar parâmetros", 520, 120, source("policy"), []);

  group("read", "1. Gatilhos e leitura do hodômetro", 64, 220, 1210, 190);
  add("changes", "read", "server-state-changed", "Hodômetro conferido ou horário mudou", 240, 270, [["entities"]], {
    server: SERVER, version: 6, outputs: 1, exposeAsEntityConfig: "",
    entities: { entity: [CHECKED, REPORTED], substring: [], regex: [] },
    outputInitially: true, outputOnlyOnStateChange: true, stateType: "str",
    ifState: "", ifStateType: "str", ifStateOperator: "is", for: "0", forType: "num", forUnits: "minutes",
    ignorePrevStateNull: false, ignorePrevStateUnknown: false, ignorePrevStateUnavailable: false,
    ignoreCurrentStateUnknown: false, ignoreCurrentStateUnavailable: false,
    outputProperties: [{ property: "test_mode", propertyType: "msg", value: "false", valueType: "bool" }],
  });
  inject("tick", "read", "A cada 15 min • viradas e atraso", 220, 320, "entities", [production],
    { crontab: "*/15 * * * *" });
  inject("accept", "read", "Aceitar hodômetro atual", 200, 370, "entities",
    [production, property("mileage_event", "accept_current")]);
  add("entities", "read", "ha-get-entities", "Ler hodômetro conferido e horário", 560, 320, [["extract"]], {
    server: SERVER, version: 1, rules: [{
      condition: "state_object", property: "entity_id", logic: "includes", value: [CHECKED, REPORTED].join(", "), valueType: "str",
    }],
    outputType: "array", outputEmptyResults: true, outputLocationType: "msg", outputLocation: "mileage_entities",
    outputResultsCount: 1, blockInputOverrides: true,
  });
  add("extract", "read", "change", "Extrair leitura", 850, 320, [["read_out"]], {
    rules: [{ t: "set", p: "mileage_raw", pt: "msg", tot: "jsonata", to: `{
      "odometer": mileage_entities[entity_id = "${CHECKED}"][0].state,
      "reported_at": mileage_entities[entity_id = "${REPORTED}"][0].state
    }` }],
    action: "", property: "", from: "", to: "", reg: false,
  });
  linkOut("read_out", "read", "Leitura → normalizar", 1130, 320, "normalize_in");

  group("calc", "2. Normalizar, ler o histórico (no máximo uma vez por hora) e calcular", 64, 460, 1760, 390);
  linkIn("normalize_in", "calc", "Receber leitura real ou de TESTE", 115, 520, ["read_out", "test_out"], "normalize");
  fn("normalize", "calc", "Maior leitura, quedas e viradas", 330, 520, source("normalize"), [["request"]]);
  fn("request", "calc", "Histórico em cache ou nova leitura?", 640, 520, source("request"),
    [["stats_daily"], ["cache_out"], ["test_request_out"]]);
  statsRead("stats_daily", "Histórico diário do hodômetro", 960, 520, "mileage_daily_request", "mileage_daily_result", "stats_hourly");
  statsRead("stats_hourly", "Histórico horário dos meses", 1250, 520, "mileage_hourly_request", "mileage_hourly_result", "store");
  fn("store", "calc", "Guardar histórico e saúde da leitura", 1530, 520, source("stats-store"), [["store_out"]]);
  linkOut("store_out", "calc", "Histórico → calcular", 1770, 520, "compute_in");
  linkOut("cache_out", "calc", "Cache ou sem resposta → guardar", 870, 600, "cache_in");
  add("stats_catch", "calc", "catch", "Falha ao ler o histórico", 1150, 600, [["store"]], {
    scope: [id("stats_daily"), id("stats_hourly")], uncaught: false,
  });
  linkIn("cache_in", "calc", "Receber cache ou falta de resposta", 1380, 650, ["cache_out"], "store");
  linkOut("test_request_out", "calc", "TESTE → histórico sintético", 870, 650, "test_stats_in");
  linkIn("test_stats_in", "calc", "Receber pedido de TESTE", 115, 720, ["test_request_out"], "test_stats");
  fn("test_stats", "calc", "TESTE: histórico sintético", 330, 720, source("test-stats"), [["compute"]]);
  linkIn("compute_in", "calc", "Receber histórico real", 450, 800, ["store_out"], "compute");
  fn("compute", "calc", "Calcular mês, mês anterior e ano", 700, 760, source("compute"), [["lifecycle"]]);
  fn("lifecycle", "calc", "Classificar e manter incidente", 1010, 760, source("lifecycle"),
    [["publish_out"], ["alert_out"]]);
  linkOut("publish_out", "calc", "Resultado → publicar", 1250, 740, "publish_in");
  add("alert_out", "calc", "link out", "Erro ou encerramento → monitor global", 1250, 790, [], {
    mode: "link", links: ["global_observer_alert_to_dispatch_in"],
  });

  group("effect", "3. Publicar no Home Assistant ou dry-run; alertas pelo monitor global", 64, 900, 1210, 190);
  linkIn("publish_in", "effect", "Receber resultado", 115, 960, ["publish_out"], "effect_gate");
  add("effect_gate", "effect", "switch", "Produção ou TESTE?", 330, 960, [["publish"], ["dry_run"]], {
    property: "payload.test_mode", propertyType: "msg", rules: [{ t: "false" }, { t: "true" }],
    checkall: "false", repair: false, outputs: 2,
  });
  fn("publish", "effect", "Descoberta MQTT e estado", 620, 940, source("publish"), [["mqtt"]]);
  add("mqtt", "effect", "mqtt out", "Publicar sensores de quilometragem", 920, 940, [], {
    topic: "", qos: "1", retain: "true", respTopic: "", contentType: "application/json",
    userProps: "", correl: "", expiry: "", broker: BROKER,
  });
  fn("dry_run", "effect", "TESTE: registrar publicação simulada", 640, 1020, source("dry-run"), []);

  group("test", "4. TESTE manual sem MQTT, sem serviço e sem notificação real", 64, 1140, 1210, 640);
  add("test_help", "test", "comment", "TESTE: siga a ordem dos números", 300, 1180, [], {
    info: [
      "Relógio sintético; histórico sintético de 40 km/dia desde 10/06/2026. Resultados no terminal dry-run e no monitor global em dry-run.",
      "T1 reset → T2 normal (17/08 15:00): ok, ano parcial.",
      "T3 carro parado 6 h depois: mesma leitura, sem alerta.",
      "T4 queda de 50 km → T5 a queda continua 40 min depois: alerta → T6 leitura volta: encerramento sem push.",
      "T1 → T7 sem leitura há 30 h: alerta imediato. T8 hodômetro indisponível: não muda o cálculo.",
      "T1 → T9 histórico falha → T10 falha 65 min depois: alerta → T2 encerra.",
      "T1 → T11 virada de mês (01/09 00:05): agosto vira mês anterior, mês atual começa em 0.",
    ].join("\n"),
  });
  const at = (iso) => String(Date.parse(iso));
  const scenarios = [
    ["test_reset", "T1 reset", { mileage_event: "reset" }],
    ["test_normal", "T2 leitura normal", { now: "2026-08-17T18:00:00Z" }],
    ["test_parked", "T3 carro parado 6 h depois", { now: "2026-08-18T00:00:00Z", odometer_at: "2026-08-17T18:00:00Z" }],
    ["test_drop", "T4 queda de 50 km", { now: "2026-08-17T18:10:00Z", delta: "-50" }],
    ["test_drop_confirmed", "T5 queda 40 min depois", { now: "2026-08-17T18:50:00Z", delta: "-50" }],
    ["test_recovered", "T6 leitura recuperada", { now: "2026-08-17T18:55:00Z" }],
    ["test_stale", "T7 sem leitura há 30 h", { now: "2026-08-17T18:00:00Z", ago: "1800" }],
    ["test_unavailable", "T8 hodômetro indisponível", { now: "2026-08-17T18:20:00Z", unavailable: true }],
    ["test_stats_fail", "T9 histórico falha", { now: "2026-08-17T18:00:00Z", fail: true }],
    ["test_stats_fail_confirmed", "T10 falha 65 min depois", { now: "2026-08-17T19:05:00Z", fail: true }],
    ["test_rollover", "T11 virada de mês", { now: "2026-09-01T03:05:00Z" }],
  ];
  scenarios.forEach(([key, label, s], index) => {
    const props = [property("test_mode", "true", "bool")];
    if (s.mileage_event) props.push(property("mileage_event", s.mileage_event));
    if (s.now) props.push(property("mileage_now", at(s.now), "num"));
    if (s.odometer_at) props.push(property("mileage_test_odometer_at", at(s.odometer_at), "num"));
    if (s.delta) props.push(property("mileage_test_delta_km", s.delta, "num"));
    if (s.ago) props.push(property("mileage_test_reported_ago_min", s.ago, "num"));
    if (s.unavailable) props.push(property("mileage_test_unavailable", "true", "bool"));
    if (s.fail) props.push(property("test_stats_fail", "true", "bool"));
    inject(key, "test", label, 230, 1240 + index * 45, "test_reading", props);
  });
  fn("test_reading", "test", "TESTE: leitura sintética", 640, 1465, source("test-reading"), [["test_out"]]);
  linkOut("test_out", "test", "TESTE → normalizar", 920, 1465, "normalize_in");

  const owned = (node) => node.id.startsWith(PREFIX);
  return reconcileGeneratedFlows(flows, [...flows.filter((node) => !owned(node)), ...nodes], { isOwned: owned });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = process.argv[2] ?? new URL("../flows.json", import.meta.url);
  const output = process.argv[3] ?? input;
  const flows = JSON.parse(fs.readFileSync(input, "utf8"));
  fs.writeFileSync(output, `${JSON.stringify(installVehicleMileage(flows), null, 4)}\n`);
}
