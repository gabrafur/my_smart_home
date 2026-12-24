#!/usr/bin/env node
// monitoramento_cftv: failure and recovery alerts for the NVR and the CCTV
// channels (docs/SEGURANCA_CAMERAS.en.md). The Generic Camera entities do not
// poll without a viewer, so the probe is Home Assistant's native Ping (ICMP)
// integration: binary_sensor.cftv_nvr_online and, optionally, one
// binary_sensor.cftv_NN_online per channel. The address stays in Home
// Assistant's storage; no credential, RTSP URL or address reaches the flow.
// Each tick re-reads the probes from the Home Assistant cache; the event node
// only tracks the HA connection. An NVR "off" counts only while the internet
// monitor's live state proves the local network path.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

const TAB = "cctv_monitor_tab";
const PREFIX = "cctv_monitor_";
const SERVER = "4126427d5e161a03";
const BROKER = "721c47f31046b8bc";
export const PROBE_PATTERN = "^binary_sensor\\.cftv_(nvr|0[1-9]|1[0-5])_online$";
export const PROBE_ENTITIES = ["nvr", ...Array.from({ length: 15 }, (_, i) => String(i + 1).padStart(2, "0"))]
  .map((key) => `binary_sensor.cftv_${key}_online`);
// Channel labels are the names the NVR burns into the image, already public
// in homeassistant/dashboards/seguranca.yaml.
export const CONTACTS = {
  garage: "sensor_portao_garagem_carros",
  pedestrian: "sensor_portao_entrada_pedestres",
  office: "sensor_porta_escritorio",
};
export const CONTACT_ENTITIES = Object.values(CONTACTS).flatMap(id =>
  ["contact", "radio", "battery_low", "battery"].map(k => (k === "battery" ? "sensor." : "binary_sensor.") + id + "_" + k));
export const POLICY_DEFAULTS = {
  contacts: CONTACTS, garage_s: 300, pedestrian_s: 180, office_s: 1800,
  max_gap_s: 90, max_report_s: 90000, missing_s: 3600, low_pct: 25, battery_s: 300,
  nvr_offline_confirm_s: 180,
  channel_offline_confirm_s: 300,
  recovery_confirm_s: 120,
  probe_missing_alert_s: 21600,
  uplink_fresh_s: 180,
  channels: {
    "01": "Portões Frontais", "02": "Rua Visão Esquerda", "03": "Rua Visão Direita",
    "04": "Fachada Interna", "05": "Lateral Interna", "06": "Fundos", "07": "Garagem",
    "08": "Área Gourmet",
  },
};
const source = (name) => fs.readFileSync(new URL(`./functions/cctv-monitor-${name}.js`, import.meta.url), "utf8").trimEnd();

export function installCctvMonitor(flows) {
  const nodes = [{
    id: TAB, type: "tab", label: "monitoramento_cftv", disabled: false,
    info: "Alertas de queda e retorno do NVR e dos canais do CFTV. A sonda é passiva: o Ping (ICMP) nativo do Home Assistant em binary_sensor.cftv_nvr_online e, se existir, binary_sensor.cftv_NN_online por canal, relidos do cache do HA a cada 30 s. O endereço fica no Home Assistant; nenhuma credencial, URL RTSP ou endereço chega ao fluxo. Nada aqui acorda, reconfigura ou altera o NVR ou as câmeras. on = online; off = offline só com a Internet confirmada ao vivo (prova da rede local); qualquer outro valor = unknown, que nunca abre nem fecha incidente. Canais só são julgados com o NVR confirmado online, contando o tempo a partir do retorno do NVR. Sonda do NVR sem leitura por 6 h gera um aviso de monitoramento separado. TESTE termina no dry-run do monitor global.",
    env: [],
  }];
  const groups = new Map();
  const id = (name) => PREFIX + name;
  const group = (key, name, x, y, w, h, stroke, fill) => {
    const entry = {
      id: id(key), type: "group", z: TAB, name,
      style: { label: true, "label-position": "nw", color: "#1f2937", stroke, fill, "fill-opacity": "0.35" },
      nodes: [], x, y, w, h,
    };
    groups.set(key, entry);
    nodes.push(entry);
  };
  const add = (key, kind, type, name, x, y, targets, config = {}) => {
    groups.get(kind).nodes.push(id(key));
    nodes.push({ id: id(key), type, z: TAB, g: id(kind), name, ...config, x, y,
      wires: targets.map((output) => output.map(id)) });
  };
  const inject = (key, kind, name, x, y, target, properties, config = {}) =>
    add(key, kind, "inject", name, x, y, [[target]], {
      props: properties, repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", ...config,
    });
  const fn = (key, kind, name, x, y, file, targets, outputs = targets.length) =>
    add(key, kind, "function", name, x, y, targets, {
      func: source(file), outputs, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [],
    });
  const terminal = (key, kind, name, x, y, status) =>
    add(key, kind, "function", name, x, y, [], {
      func: `node.status(${JSON.stringify(status)});\nreturn null;`,
      outputs: 0, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [],
    });
  const sw = (key, kind, name, x, y, property, rules, targets) =>
    add(key, kind, "switch", name, x, y, targets, {
      property, propertyType: "msg", rules, checkall: "true", repair: false, outputs: rules.length,
    });
  const linkOut = (key, kind, name, x, y, targets) =>
    add(key, kind, "link out", name, x, y, [], { mode: "link", links: targets.map((t) => t.includes("global_observer") ? t : id(t)) });
  const linkIn = (key, kind, name, x, y, origins, target) =>
    add(key, kind, "link in", name, x, y, [[target]], { links: origins.map(id) });
  const property = (p, v, vt = "str") => ({ p, v, vt });

  group("policy", "0. Política visível (valor inválido mantém o último válido)", 64, 20, 820, 150, "#2563eb", "#dbeafe");
  add("policy_note", "policy", "comment", "Padrões: NVR 180 s; canal 300 s; retorno 120 s; sonda 6 h; Internet 180 s", 400, 55, [], {
    info: [
      "nvr_offline_confirm_s: segundos de NVR sem resposta até o alerta (padrão 180, 60..1800).",
      "channel_offline_confirm_s: segundos de canal sem resposta, com o NVR online, até o alerta (padrão 300, 60..3600).",
      "recovery_confirm_s: segundos respondendo até encerrar o incidente (padrão 120, 30..900).",
      "probe_missing_alert_s: segundos sem leitura on/off da sonda obrigatória do NVR até o aviso de monitoramento (padrão 21600, 1800..172800).",
      "uplink_fresh_s: idade máxima, em segundos, do estado ao vivo da Internet que confirma a rede local antes de aceitar off (padrão 180, 60..900).",
      "channels: canal (01..15) → nome gravado na imagem pelo NVR. Para um canal novo, acrescente o número na fonte geradora e crie binary_sensor.cftv_NN_online.",
    ].join("\n"),
  });
  inject("policy_apply", "policy", "CONFIG: aplicar política", 200, 110, "policy_store",
    [property("payload", JSON.stringify(POLICY_DEFAULTS), "json")], { once: true, onceDelay: 1 });
  fn("policy_store", "policy", "Validar e guardar política", 520, 110, "policy", [], 0);

  group("source", "1. Sonda passiva: Ping nativo do Home Assistant e rede local", 64, 210, 820, 290, "#7c3aed", "#ede9fe");
  add("probe", "source", "server-state-changed", "Conexão com o HA (eventos das sondas)", 250, 270, [["observe"]], {
    server: SERVER, version: 6, outputs: 1, exposeAsEntityConfig: "",
    entities: { entity: [], substring: [], regex: [PROBE_PATTERN] },
    outputInitially: true, outputOnlyOnStateChange: true, stateType: "str",
    ifState: "", ifStateType: "str", ifStateOperator: "is", for: "0", forType: "num", forUnits: "minutes",
    ignorePrevStateNull: false, ignorePrevStateUnknown: false, ignorePrevStateUnavailable: false,
    ignoreCurrentStateUnknown: false, ignoreCurrentStateUnavailable: false,
    outputProperties: [
      { property: "payload", propertyType: "msg", value: "", valueType: "entityState" },
      { property: "data", propertyType: "msg", value: "", valueType: "eventData" },
      { property: "topic", propertyType: "msg", value: "", valueType: "triggerId" },
    ],
  });
  add("probe_status", "source", "status", "Conexão do Home Assistant caiu?", 250, 330, [["observe"]], {
    scope: [id("probe")],
  });
  add("uplink", "source", "mqtt in", "Internet ao vivo (prova da rede local)", 250, 390, [["observe"]], {
    topic: "nodered/infrastructure/internet/state", qos: "1", datatype: "utf8", broker: BROKER,
    nl: false, rap: true, rh: 0, inputs: 0,
  });
  fn("observe", "source", "Guardar conexão e Internet", 560, 330, "observe", [], 0);
  inject("tick", "source", "POLÍTICA: avaliar a cada 30 s", 250, 450, "read",
    [property("test_mode", "false", "bool")], { repeat: "30", once: true, onceDelay: "20" });
  add("read", "source", "ha-get-entities", "FONTE: ler sondas no cache do HA", 560, 450, [["tick_out"]], {
    server: SERVER, version: 1, rules: [{
      condition: "state_object", property: "entity_id", logic: "includes", value: [...PROBE_ENTITIES, ...CONTACT_ENTITIES].join(", "), valueType: "str",
    }],
    outputType: "array", outputEmptyResults: true, outputLocationType: "msg", outputLocation: "cctv_entities",
    outputResultsCount: 1, blockInputOverrides: true,
  });
  linkOut("tick_out", "source", "Leitura → classificar", 800, 450, ["evaluate_in"]);

  group("decision", "2. Classificar, confirmar e manter um incidente por alvo", 64, 540, 1680, 200, "#0f766e", "#ccfbf1");
  linkIn("evaluate_in", "decision", "Receber leitura ou TESTE", 115, 620, ["tick_out", "test_out"], "facts");
  fn("facts", "decision", "online, offline ou unknown", 310, 620, "facts", [["policy_available"]]);
  sw("policy_available", "decision", "Existe política válida?", 540, 620, "policy_available",
    [{ t: "true" }, { t: "else" }], [["probe_lifecycle"], ["policy_missing"]]);
  terminal("policy_missing", "decision", "Falha fechada sem política", 780, 700,
    { fill: "yellow", shape: "ring", text: "CFTV: sem política válida" });
  fn("probe_lifecycle", "decision", "Sonda do NVR tem leitura?", 770, 620, "probe-lifecycle", [["nvr_lifecycle"], ["probe_alert_out"]]);
  linkOut("probe_alert_out", "decision", "Sonda → texto", 960, 690, ["alert_in"]);
  fn("nvr_lifecycle", "decision", "Incidente do NVR", 1000, 620, "nvr-lifecycle", [["nvr_gate"], ["nvr_alert_out"]]);
  linkOut("nvr_alert_out", "decision", "NVR → texto", 1190, 690, ["alert_in"]);
  sw("nvr_gate", "decision", "NVR confirmado online?", 1230, 600, "cctv.nvr.confirmed",
    [{ t: "eq", v: "online", vt: "str" }, { t: "else" }], [["channels_lifecycle"], ["channels_wait", "access_wait"]]);
  terminal("channels_wait", "decision", "Canais aguardam o NVR", 1480, 690,
    { fill: "grey", shape: "ring", text: "CFTV: canais em espera do NVR" });
  fn("channels_lifecycle", "decision", "Incidente dos canais", 1480, 600, "channels-lifecycle", [["channels_alert_out"], ["access_out"]]);
  linkOut("channels_alert_out", "decision", "Canais → texto", 1680, 600, ["alert_in"]);

  group("deliver", "3. Texto PT/EN e entrega pelo monitor global", 1784, 540, 560, 200, "#b45309", "#ffedd5");
  linkIn("alert_in", "deliver", "Receber evento decidido", 1835, 620, ["probe_alert_out", "nvr_alert_out", "channels_alert_out"], "alert_copy");
  fn("alert_copy", "deliver", "Montar aviso bilíngue", 2040, 620, "alert-copy", [["alert_out"]]);
  linkOut("alert_out", "deliver", "Aviso → monitor global", 2260, 620, ["global_observer_alert_to_dispatch_in"]);

  group("test", "4. TESTE manual: caminho real até o dry-run do monitor global", 64, 790, 760, 820, "#0891b2", "#cffafe");
  add("test_help", "test", "comment", "TESTE: siga a ordem dos números", 300, 830, [], {
    info: [
      "Relógio sintético fixo; leituras e incidentes de TESTE ficam em memória separada. Os avisos chegam ao monitor global marcados como TESTE e terminam no dry-run (simulated: true, dispatched: false).",
      "T1 reset → T2 tudo respondendo → T3 NVR sem resposta → T4 +181 s: alerta do NVR → T5 +10 min: sem duplicata.",
      "T6 reinício do Node-RED: leituras somem, incidente fica, nada é enviado → T7 sonda indisponível: unknown, nada muda.",
      "T8 NVR responde → T9 +121 s: aviso de retorno do NVR.",
      "T10 canal 03 sem resposta → T11 +301 s: alerta do canal → T12 canal 03 responde → T13 +121 s: retorno dos canais.",
      "T14 Home Assistant sem conexão: todas as sondas ficam unknown → T15 +6 h sem leitura: aviso de monitoramento sem sonda → T16 tudo respondendo: o aviso some sem push.",
      "Cada passo simula a Internet ao vivo online; a regressão automatizada cobre a Internet não confirmada.",
    ].join("\n"),
  });
  const base = Date.parse("2026-12-21T12:00:00Z");
  const at = (seconds) => String(base + seconds * 1000);
  const scenarios = [
    ["test_reset", "T1 reset", "reset", 0],
    ["test_all_online", "T2 tudo respondendo", "state", 0, "all", "on"],
    ["test_nvr_offline", "T3 NVR sem resposta", "state", 300, "nvr", "off"],
    ["test_nvr_confirm", "T4 avaliar +181 s", "evaluate", 481],
    ["test_nvr_duplicate", "T5 avaliar +10 min", "evaluate", 1081],
    ["test_restart", "T6 reinício do Node-RED", "restart", 1100],
    ["test_probe_unknown", "T7 sonda indisponível", "state", 1150, "nvr", "unavailable"],
    ["test_nvr_online", "T8 NVR responde", "state", 1200, "nvr", "on"],
    ["test_nvr_recovery", "T9 avaliar +121 s", "evaluate", 1321],
    ["test_channel_offline", "T10 canal 03 sem resposta", "state", 1400, "03", "off"],
    ["test_channel_confirm", "T11 avaliar +301 s", "evaluate", 1701],
    ["test_channel_online", "T12 canal 03 responde", "state", 1800, "03", "on"],
    ["test_channel_recovery", "T13 avaliar +121 s", "evaluate", 1921],
    ["test_ha_lost", "T14 Home Assistant sem conexão", "ha_lost", 2000],
    ["test_probe_missing", "T15 avaliar +6 h sem sonda", "evaluate", 23600],
    ["test_probe_back", "T16 tudo respondendo", "state", 23700, "all", "on"],
  ];
  scenarios.forEach(([key, label, event, seconds, target, state], index) => {
    const props = [property("test_mode", "true", "bool"), property("cctv_test_event", event),
      property("cctv_now", at(seconds), "num")];
    if (target) props.push(property("cctv_test_target", target), property("cctv_test_state", state));
    inject(key, "test", label, 240, 890 + index * 42, "test_input", props);
  });
  fn("test_input", "test", "TESTE: leitura sintética acumulada", 540, 1205, "test-input", [["test_out"]]);
  linkOut("test_out", "test", "TESTE → classificar", 800, 1205, ["evaluate_in"]);

  linkOut("access_out", "decision", "Leituras → acessos", 1680, 643, ["access_in"]);
  linkOut("access_wait", "decision", "NVR sem dados → acessos", 1330, 690, ["access_in"]);
  group("access_group", "5. Acessos independentes e resumo de segurança", 900, 790, 1640, 380, "#047857", "#d1fae5");
  add("access_note", "access_group", "comment", "Política no grupo 0 · contatos, prazos e bateria", 1170, 840, [], {
    info: "Prazos em segundos. Não fechado (30..86400): garage_s 300, pedestrian_s 180, office_s 1800. " +
      "Lacuna máxima max_gap_s 90 (45..180). Idade do informe HA max_report_s 90000 (3600..604800). Sem leitura missing_s 3600 (300..86400). " +
      "Bateria abaixo de low_pct 25 (5..50) por battery_s 300 (60..3600). Retorno comum recovery_confirm_s. " +
      "Offline é tratado em monitoramento_zigbee. Nunca há comandos. Mudança de associação exige revisar a fonte."
  });
  linkIn("access_in", "access_group", "Leituras ou simulação", 960, 930, ["access_out", "access_wait", "sample_out"], "access");
  fn("access", "access_group", "Rádio, contato e qualidade", 1160, 930, "access", [["access_lifecycle"]]);
  fn("access_lifecycle", "access_group", "Incidentes por acesso", 1450, 930, "access-lifecycle", [["access_gate"], ["access_copy"]]);
  fn("access_copy", "access_group", "Aviso de acesso PT/EN", 1760, 1070, "access-copy", [["access_notify"]]);
  linkOut("access_notify", "access_group", "Acessos → observador", 1980, 1070, ["global_observer_alert_to_dispatch_in"]);
  sw("access_gate", "access_group", "Produção explícita?", 1760, 930, "test_mode",
    [{t:"false"}, {t:"else"}], [["access_publish"], ["access_dry"]]);
  add("access_publish", "access_group", "mqtt out", "Somente resumo no HA", 2110, 890, [], {
    topic:"nodered/security/summary", qos:"0", retain:"false", broker:BROKER, inputs:1
  });
  fn("access_dry", "access_group", "TESTE sem MQTT", 2110, 980, "access-dry", [], 0);
  group("sample_group", "6. TESTE de acessos · executar A1 a A11 em ordem", 900, 1200, 960, 610, "#0891b2", "#cffafe");
  const samples = [["reset",0,"zerar"],["unknown",0,"rádio online sem posição"],["on",10,"não fechado"],
    ["on",200,"prazo vencido"],["on",300,"sem repetição"],["off",310,"fechado"],["off",440,"retorno"],
    ["radio",470,"rádio offline"],["lost",500,"HA desconectado"],["low",830,"bateria baixa"],["normal",990,"bateria normal"]];
  samples.forEach(([step, seconds, name], i) => inject("sample_" + i, "sample_group", "A" + (i+1) + " " + name,
    1110,1270 + i*48,"simulate",[property("test_mode","true","bool"),property("payload",JSON.stringify({step,seconds}),"json")]));
  fn("simulate", "sample_group", "TESTE de pedestres", 1470,1510,"access-simulate",[["sample_out"]]);
  linkOut("sample_out","sample_group","TESTE → acessos",1720,1510,["access_in"]);

  const owned = (node) => node.id.startsWith(PREFIX);
  return reconcileGeneratedFlows(flows, [...flows.filter((node) => !owned(node)), ...nodes], { isOwned: owned });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = process.argv[2] ?? new URL("../flows.json", import.meta.url);
  const output = process.argv[3] ?? input;
  const flows = JSON.parse(fs.readFileSync(input, "utf8"));
  fs.writeFileSync(output, `${JSON.stringify(installCctvMonitor(flows), null, 4)}\n`);
  console.log("CCTV monitor flow installed");
}
