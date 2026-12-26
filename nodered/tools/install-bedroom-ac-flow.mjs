import fs from "node:fs";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

const file = new URL("../flows.json", import.meta.url);
const flows = JSON.parse(fs.readFileSync(file, "utf8"));
const id = key => "bedroom_ac_" + key;
const z = "shared_integrations_tab";
const broker = "721c47f31046b8bc";
const nodes = [];
const instructions = "IR unidirecional. Cada temperatura liga em refrigeração. Luz alterna o painel. TESTE: reset, indisponível, 22 °C, luz e desligar. Repetir o mesmo botão em menos de um segundo testa duplicatas. Conferir o status do simulador.";
function group(key, name, x, y, w, h) {
  const owner = { id: id(key), z, type: "group", name, x, y: y + 230, w, h, nodes: [], style: { label: true, color: "#0f766e" } };
  nodes.push(owner);
  return (key, type, name, x, y, targets, fields) => {
    owner.nodes.push(id(key));
    nodes.push({ id: id(key), type, z, g: owner.id, name, x, y: y + 230,
      wires: targets.map(target => [id(target)]), ...fields });
  };
}
const fn = (func, extra = {}) => ({ func, outputs: 1, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], ...extra });
const input = group("input", "1. Ar do quarto principal • disponibilidade e pedidos manuais", 90, 40, 660, 210);
// Bind the two topics in the private deployment via the MQTT nodes' group
// environments. No device address or default command target in the public flow.
const mqtt = { broker, qos: "0", nl: false, rap: true, rh: 0, inputs: 0 };
input("availability", "mqtt in", "Moes • disponibilidade", 245, 100, ["state"],
  { ...mqtt, topic: "${BINDING_BEDROOM_IR_AVAILABILITY_TOPIC}", datatype: "json" });
input("state", "function", "Estado do emissor", 555, 100, [], fn(
  'flow.set("ac_online", msg.payload?.state === "online");\nreturn null;',
  { initialize: 'flow.set("ac_online", false);', outputs: 0 }));
input("request", "mqtt in", "Quarto • comando", 245, 190, ["live"],
  { ...mqtt, topic: "home/bedroom/ac/intent", datatype: "utf8", rh: 2 });
input("live", "switch", "Somente novos", 555, 190, ["online"],
  { property: "retain", propertyType: "msg", rules: [{ t: "false" }], checkall: "true", repair: false, outputs: 1 });
const run = group("commands", "2. Emissor online • protocolo Coolix • uma transmissão por toque", 800, 40, 1330, 290);
run("online", "switch", "Emissor online?", 950, 190, ["encode"],
  { property: "test_mode = true ? available = true : $flowContext('ac_online') = true", propertyType: "jsonata",
    rules: [{ t: "true" }], checkall: "true", repair: false, outputs: 1 });
run("encode", "function", "Codificar Coolix", 1190, 190, ["unique"],
  fn(fs.readFileSync(new URL("./functions/bedroom-ac-encode.js", import.meta.url), "utf8").trimEnd()));
run("unique", "function", "Duplicatas • 1 s", 1430, 190, ["gate"], fn(`const key = msg.test_mode === true ? "ac_test_last" : "ac_last";
const last = flow.get(key, "memoryOnly");
const now = Date.now();
if (last?.intent === msg.intent && now - last.at < 1000) return null;
flow.set(key, { intent: msg.intent, at: now }, "memoryOnly");
return msg;`));
run("gate", "switch", "Simulação?", 1650, 190, ["dry", "transmit"],
  { property: "test_mode = true ? 'test' : (retain = false ? 'live' : 'invalid')", propertyType: "jsonata",
    rules: [{ t: "eq", v: "test", vt: "str" }, { t: "eq", v: "live", vt: "str" }], checkall: "false", repair: false, outputs: 2 });
run("dry", "function", "Somente simulação", 1940, 120, [], fn(`const result = { simulated: true, dispatched: false, intent: msg.intent };
flow.set("ac_test_result", result, "memoryOnly");
node.status({ fill: "blue", shape: "dot", text: "TESTE " + result.intent });
return null;`, { outputs: 0 }));
run("transmit", "mqtt out", "Moes • emitir IR", 1940, 250, [],
  { broker, topic: "${BINDING_BEDROOM_IR_COMMAND_TOPIC}", qos: "0", retain: "false", expiry: "", respTopic: "", contentType: "", userProps: "", correl: "" });
const test = group("test", "TESTE • sem emissão IR", 90, 320, 660, 360);
for (const [key, label, payload, y] of [
  ["reset", "1. Limpar teste", "reset", 380], ["offline", "2. Indisponível", "22", 440],
  ["cool", "3. Ligar a 22 °C", "22", 500], ["light", "4. Luz", "light", 560], ["off", "5. Desligar", "off", 620],
]) {
  test(key, "inject", "TESTE " + label, 260, y, [key === "reset" ? "clear" : "test_out"],
    { once: false, repeat: "", crontab: "", onceDelay: 0.1, topic: "", payload, payloadType: "str",
      props: [{ p: "payload" }, { p: "test_mode", v: "true", vt: "bool" }, { p: "available", v: String(key !== "offline"), vt: "bool" }] });
}
test("clear", "function", "Limpar simulação", 570, 380, [], fn('flow.set("ac_test_last", undefined, "memoryOnly");\nflow.set("ac_test_result", undefined, "memoryOnly");\nreturn null;', { outputs: 0 }));
test("test_out", "link out", "Teste → pedido", 615, 530, [], { mode: "link", links: [id("test_in")] });
run("test_in", "link in", "Pedido de teste", 855, 270, ["online"], { links: [id("test_out")] });

test("instructions", "comment", "Sequência de teste", 535, 645, [], { info: instructions });

const owned = node => node.id.startsWith("bedroom_ac_");
const next = reconcileGeneratedFlows(flows, [...flows.filter(node => !owned(node)), ...nodes], { isOwned: owned });
fs.writeFileSync(file, JSON.stringify(next, null, 4) + "\n");
