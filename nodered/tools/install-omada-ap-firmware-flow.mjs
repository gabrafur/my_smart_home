// Daily read-only check of the Omada EAP650 firmware inside atualizacoes_diarias
// (docs/OMADA_AP_FIRMWARE.md). It reads the versions TP-Link publishes and shows them on the
// Sistema dashboard. It never talks to an access point or controller and has no install path.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (name) => fs.readFileSync(path.join(here, "functions", `daily-update-omada-ap-${name}.js`), "utf8");
export const OMADA_AP_PREFIX = "daily_update_omada_ap_";

export function installOmadaApFirmwareFlow(nodes, previous) {
  const tab = "daily_host_updates_tab";
  const prefix = OMADA_AP_PREFIX;
  const mqtt = previous.find((n) => n.id === "storage_mqtt_state");
  const dry = nodes.find((n) => n.id === "daily_update_dry_run_in");
  if (!mqtt?.broker || !dry) throw new Error("residential MQTT or daily dry-run terminal missing");
  // Below the canvas as it is laid out today, so no approved node moves.
  const y = Math.max(...previous.filter((n) => n.z === tab && n.type === "group" && !n.id.startsWith(prefix))
    .map((n) => n.y + n.h)) + 100;
  const group = prefix + "group";
  const tests = prefix + "tests_group";
  const box = (id, name, top, h, style) => nodes.push({ id, type: "group", z: tab, name, style, nodes: [], x: 64, y: top, w: 1980, h });
  box(group, "APs Omada EAP650: versão oficial por geração de hardware → painel Sistema (só leitura)", y, 300,
    { label: true, stroke: "#0f766e", fill: "#ccfbf1", "fill-opacity": "0.2" });
  box(tests, "TESTES dos APs Omada — mesmo caminho até dry-run", y + 360, 160, { label: true, stroke: "#0891b2" });
  const put = (g, id, type, name, x, py, wires, extra = {}) => {
    nodes.find((n) => n.id === g).nodes.push(prefix + id);
    nodes.push({ id: prefix + id, type, z: tab, g, name, ...extra, x, y: py, wires: wires.map((port) => port.map((t) => prefix + t)) });
  };
  const fn = (id, name, file, x, py, wires) => put(group, id, "function", name, x, py, wires,
    { func: source(file), outputs: 1, noerr: 0, timeout: 0, initialize: "", finalize: "", libs: [] });
  const inject = (g, id, name, props, x, py, target, extra = {}) => put(g, id, "inject", name, x, py, [[target]],
    { props, repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date", ...extra });
  const isTest = { property: "_daily_update_test", propertyType: "msg", rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2 };

  put(group, "architecture", "comment", "Só leitura: versão instalada fica “sem leitura” e a atualização é feita pelo proprietário no app Omada", 760, y + 40, [], {
    info: "Todo dia às 06:40 e ao subir, lê as páginas públicas da TP-Link para o EAP650 V1, V2 e V3 (região US). A casa não tem fonte para a versão instalada nem para a geração do hardware: ninguém compara versões, nada é declarado em dia e não existe caminho de instalação. Falha na consulta mantém o último valor, com a data dele, até a primeira consulta que o encontrar com mais de 46 h, ou seja, até 72 h. Detalhes: docs/OMADA_AP_FIRMWARE.md.",
  });
  inject(group, "daily", "Todo dia às 06:40", [{ p: "payload" }], 190, y + 100, "prepare", { crontab: "40 06 * * *" });
  inject(group, "startup", "Ao subir (após 180 s)", [{ p: "payload" }], 200, y + 160, "prepare", { once: true, onceDelay: 180 });
  inject(group, "manual", "Consultar versões agora", [{ p: "payload" }], 210, y + 220, "prepare");
  put(group, "test_in", "link in", "Receber TESTE", 300, y + 270, [["prepare"]],
    { links: ["nominal", "failure"].map((id) => `${prefix}test_${id}_out`) });
  fn("prepare", "Uma consulta por geração", "prepare", 480, y + 160, [["source"]]);
  put(group, "source", "switch", "Fonte é TESTE?", 700, y + 160, [["parse"], ["fetch"]], isTest);
  put(group, "fetch", "http request", "FONTE: página oficial TP-Link", 850, y + 230, [["parse"]], {
    method: "use", ret: "txt", paytoqs: "ignore", url: "", tls: "", persist: false, proxy: "", insecureHTTPParser: false,
    authType: "", senderr: false, headers: [],
  });
  fn("parse", "Extrair versão estável", "parse", 1090, y + 160, [["join"]]);
  put(group, "join", "join", "Juntar gerações", 1290, y + 160, [["build"]], {
    mode: "auto", build: "object", property: "payload", propertyType: "msg", key: "topic", joiner: "\\n", joinerType: "str",
    useparts: false, accumulate: false, timeout: "", count: "", reduceRight: false, reduceExp: "", reduceInit: "", reduceInitType: "", reduceFixup: "",
  });
  fn("build", "Montar leitura do painel", "build", 1500, y + 160, [["gate"]]);
  put(group, "gate", "switch", "GATE FINAL: TESTE?", 1740, y + 160, [["dry_out"], ["publish"]], isTest);
  put(group, "dry_out", "link out", "TESTE → dry-run", 1890, y + 110, [], { mode: "link", links: [dry.id] });
  put(group, "publish", "mqtt out", "Publicar no HA", 1930, y + 220, [], {
    topic: "", qos: "1", retain: "", respTopic: "", contentType: "", userProps: "", correl: "", expiry: "", broker: mqtt.broker,
  });

  const page = (title) => `<title>EAP650 | Omada Network Support</title><script>["${title}"]</script>`;
  const pages = {
    v1: page("EAP650(US)_V1_1.3.13 Build 20260828"),
    v2: page("EAP650(US)_V2_1.5.6 Build 20260629"),
    v3: page("EAP650(US)_V3_1.5.6 Build 20260629"),
  };
  const testCase = (id, name, props, x) => {
    inject(tests, `test_${id}`, name, [{ p: "_daily_update_test", v: "true", vt: "bool" }, ...props], x, y + 420, `test_${id}_out`);
    put(tests, `test_${id}_out`, "link out", "→ subfluxo", x + 40, y + 480, [], { mode: "link", links: [prefix + "test_in"] });
  };
  testCase("nominal", "TESTE A1: três versões oficiais", [{ p: "omada_test_pages", v: JSON.stringify(pages), vt: "json" }], 220);
  testCase("failure", "TESTE A2: site fora do ar", [{ p: "omada_test_status", v: "503", vt: "num" }], 560);
  inject(tests, "test_reset", "RESET: somente estado de TESTE", [{ p: "payload" }], 900, y + 420, "test_reset_apply");
  put(tests, "test_reset_apply", "function", "Limpar estado de TESTE", 1180, y + 420, [], {
    func: "flow.set('omada_ap_official_v1__test', undefined, 'memoryOnly');node.status({fill:'grey',shape:'ring',text:'TESTE limpo'});return null;",
    outputs: 0, noerr: 0, timeout: 0, initialize: "", finalize: "", libs: [],
  });
  dry.links = [...new Set([...dry.links, prefix + "dry_out"])];
}
