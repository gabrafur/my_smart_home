const assert = require("node:assert/strict");
const { copyFileSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { createRequire } = require("node:module");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { randomUUID } = require("node:crypto");
const loadRuntime = createRequire("/usr/src/node-red/package.json");
const RED = loadRuntime("node-red");
const mqtt = loadRuntime("mqtt");

const stateTopic = "zigbee2mqtt/bridge/state";
const proofTopic = "zigbee2mqtt/bridge/response/health_check";
const requestTopic = "zigbee2mqtt/bridge/request/health_check";
const observations = [];
const notices = [];
const requests = [];
const clients = [];
const accounts = new Map(readFileSync(join(__dirname, "fixture-accounts"), "utf8")
  .trim().split("\n").map((line) => line.split(" ")));
let now = 0;
let base = 0;
let trusted = true;
let maintenance = false;
let bridge;
let rogue;
let isStarted = false;
const userDir = mkdtempSync("/tmp/node-red-zigbee-preview-");
copyFileSync(join(__dirname, "flows.json"), join(userDir, "flows.json"));
writeFileSync(join(userDir, "flows_cred.json"), JSON.stringify({
  "preview.broker": { user: "collector", password: accounts.get("collector") },
}), { mode: 0o600 });

function receive(id, value) {
  RED.nodes.getNode(id).receive(value);
}

async function until(predicate, label) {
  for (let tries = 0; tries < 160; tries += 1) {
    const result = predicate();
    if (result) return result;
    await delay(25);
  }
  throw new Error(`Tempo esgotado: ${label}; últimas observações ${JSON.stringify(observations.slice(-4))}`);
}

const last = () => observations.at(-1);
async function observed(kind, action, predicate = () => true) {
  const start = observations.length;
  await action();
  return until(() => observations.slice(start).find((item) => item.kind === kind && predicate(item)), kind);
}

async function connect(username) {
  const client = mqtt.connect("mqtt://127.0.0.1:18884", {
    username, password: accounts.get(username), protocolVersion: 4, clean: true, reconnectPeriod: 0,
  });
  clients.push(client);
  await once(client, "connect");
  return client;
}

async function subscription(id, action, topic) {
  const client = RED.nodes.getNode("preview.broker").client;
  const packetType = action === "subscribe" ? "suback" : "unsuback";
  const listener = (packet) => {
    if (packet.cmd === packetType) acknowledged = true;
  };
  let acknowledged = false;
  client.on("packetreceive", listener);
  try {
    receive(id, { action, topic });
    await until(() => acknowledged, packetType);
  } finally {
    client.removeListener("packetreceive", listener);
  }
}

const tick = async (time) => {
  now = base + time;
  return observed("tick", () => receive("preview.lifecycle", { fact: { kind: "tick" } }));
};
async function reset() {
  base += 1_000_000;
  now = base;
  trusted = true;
  maintenance = false;
  await observed("reset", () => receive("preview.lifecycle", { fact: { kind: "reset" } }));
  notices.length = 0;
  requests.length = 0;
}

function publish(client, topic, value, retain = false) {
  return client.publishAsync(topic, JSON.stringify(value), { qos: 1, retain });
}

async function state(value, retain = true) {
  return observed("bridge", () => publish(bridge, stateTopic, { state: value }, retain),
    (item) => item.state === value && item.retain === false);
}

async function response(transaction, retain = false) {
  return observed("proof", () => publish(bridge, proofTopic, responsePayload(transaction), retain));
}

function responsePayload(transaction) {
  return { transaction, status: "ok", data: { healthy: true } };
}

async function disconnect() {
  return observed("status", () => receive("preview.bridge", { action: "disconnect" }),
    (item) => item.connected === false && item.text === "disconnected");
}

async function reconnect() {
  return observed("status", () => receive("preview.bridge", { action: "connect" }),
    (item) => item.connected === true);
}

async function reconnectWithCachedState() {
  return observed("bridge", reconnect, (item) => item.retain === true);
}

async function openBridge() {
  assert.equal((await state("offline")).retain, false);
  await tick(29_999);
  assert.equal(last().incident, null);
  assert.equal((await tick(30_000)).incident.bridgeDown, true);
}

async function openCandidate() {
  assert.equal((await state("online")).retain, false);
  return until(() => requests.at(-1), "health_check no broker");
}

async function ensureClosed(type, expectedId) {
  const notice = await until(() => notices.find((item) => item.type === type), type);
  assert.equal(notice.id, expectedId);
  assert.equal(last().incident, null);
  assert.equal(notices.filter((item) => item.type === type).length, 1);
  assert.ok(notices.every((item) => item.simulated === true && item.dispatched === false));
}

function pass(name, details = {}) {
  console.log(JSON.stringify({ name, ...details, simulated: true, dispatched: false }));
}

async function run() {
  bridge = await connect("bridge");
  rogue = await connect("other");
  await bridge.subscribeAsync(requestTopic, { qos: 1 });
  bridge.on("message", (topic, value, packet) => {
    assert.equal(topic, requestTopic);
    assert.equal(packet.retain, false);
    requests.push(JSON.parse(value.toString()).transaction);
  });

  RED.init({
    userDir, flowFile: "flows.json", httpAdminRoot: false, httpNodeRoot: false,
    credentialSecret: false, disableEditor: true,
    logging: { console: { level: "error", metrics: false, audit: false } },
    functionGlobalContext: { zigbeePreview: {
      now: () => now, nonce: randomUUID, authority: () => trusted, maintenance: () => maintenance,
      policy: { failure: 30_000, recovery: 60_000, startup: 180_000, reminder: 86_400_000, proofWindow: 5_000 },
      trace: (line) => observations.push(structuredClone(line)),
      notice: (notice) => notices.push(structuredClone(notice)),
    } },
  });
  await RED.start();
  isStarted = true;
  await until(() => last()?.connected, "Node-RED conectado");
  await subscription("preview.bridge", "subscribe", stateTopic);
  await subscription("preview.health", "subscribe", proofTopic);

  await reset();
  await openBridge();
  const controlId = last().incident.id;
  await tick(150_000);
  const start = await openCandidate();
  assert.equal((await response(start)).outcome, "inicio_comprovado");
  await tick(209_999);
  assert.equal(requests.length, 1);
  await tick(210_000);
  const finish = await until(() => requests[1], "segundo desafio");
  await response(start);
  assert.equal(last().incident.id, controlId);
  await response(finish);
  await ensureClosed("bridge_restored", controlId);
  await response(finish);
  assert.equal(notices.length, 2);
  pass("Retorno da ponte com duas provas recentes", { intervalMs: 150_000, qos: 1, retain: false, notices });

  await reset();
  await openBridge();
  const retainedId = last().incident.id;
  await disconnect();
  await tick(150_000);
  await publish(bridge, stateTopic, { state: "online" }, true);
  const cached = await reconnectWithCachedState();
  await tick(220_000);
  assert.equal(last().incident.id, retainedId);
  assert.equal(requests.length, 0);
  assert.equal(notices.length, 1);
  pass("Mesmo online entregue do cache", { retain: cached.retain, open: true });

  await reset();
  await openBridge();
  await tick(150_000);
  trusted = false;
  assert.equal((await state("online")).retain, false);
  await tick(220_000);
  assert.ok(last().incident.bridgeDown);
  assert.equal(requests.length, 0);
  pass("Pacote vivo com origem não atestada", { retain: false, open: true });

  await reset();
  await openBridge();
  await tick(150_000);
  const challenged = await openCandidate();
  const beforeSpoof = observations.length;
  await publish(rogue, proofTopic, responsePayload(challenged));
  assert.equal((await response("outro-nonce")).outcome, "prova_rejeitada");
  assert.equal(observations.slice(beforeSpoof).filter((o) => o.kind === "proof").length, 1);
  await subscription("preview.health", "unsubscribe", proofTopic);
  await publish(bridge, proofTopic, responsePayload(challenged), true);
  const retainedProof = await observed("proof", () => subscription("preview.health", "subscribe", proofTopic));
  assert.equal(retainedProof.retain, true);
  assert.equal(retainedProof.outcome, "prova_rejeitada");
  await tick(155_000);
  assert.equal((await response(challenged)).outcome, "prova_rejeitada");
  assert.ok(last().incident.bridgeDown);
  assert.equal(notices.length, 1);
  pass("ACL, nonce errado, resposta retida e prazo expirado", { retain: true, open: true });
  await publish(bridge, proofTopic, "", true);

  await reset();
  await openBridge();
  await tick(150_000);
  const previousEpoch = last().epoch;
  const obsolete = await openCandidate();
  await response(obsolete);
  await tick(170_000);
  await disconnect();
  await reconnectWithCachedState();
  await tick(220_000);
  assert.equal((await response(obsolete)).outcome, "prova_rejeitada");
  assert.ok(last().epoch > previousEpoch);
  assert.ok(last().incident.bridgeDown);
  assert.equal(requests.length, 1);
  assert.equal(notices.length, 1);
  pass("Nova sessão cancela prova e estabilidade antigas", { open: true });

  await reset();
  await disconnect();
  const loss = await tick(40_000);
  assert.equal(loss.incident.bridgeDown, false);
  await tick(50_000);
  await publish(bridge, stateTopic, { state: "online" }, true);
  await reconnectWithCachedState();
  await tick(110_000);
  assert.equal(last().incident.id, loss.incident.id);
  assert.equal(requests.length, 0);
  pass("Perda de observação com retorno ambíguo", { open: true });
  const recoveryStart = await openCandidate();
  await response(recoveryStart);
  await tick(170_000);
  const recoveryFinish = await until(() => requests[1], "prova final de observação");
  await response(recoveryFinish);
  await ensureClosed("observation_restored", loss.incident.id);
  pass("Perda de observação com coleta restabelecida", { notices });

  await reset();
  maintenance = true;
  await state("offline");
  await tick(30_000);
  assert.equal(last().incident, null);
  await tick(150_000);
  await state("online");
  await tick(200_000);
  assert.equal(notices.length, 0);
  pass("Proteção de manutenção", { open: false });

  await reset();
  await disconnect();
  const waiting = await tick(30_000);
  await reconnectWithCachedState();
  await state("offline");
  const confirmed = await tick(60_000);
  assert.equal(confirmed.incident.id, waiting.incident.id);
  assert.ok(confirmed.incident.bridgeDown);
  const reminderAt = confirmed.incident.reminderAt - base;
  await tick(reminderAt);
  await tick(reminderAt + 10_000);
  await until(() => notices.length === 3, "atualização e lembrete");
  assert.deepEqual(notices.map(({ type }) => type), ["observation_lost", "update_bridge_down", "reminder_bridge"]);
  assert.ok(notices.every(({ id }) => id === waiting.incident.id));
  pass("Reclassificação e lembrete mantêm o incidente", { notices });
}

run().catch((error) => {
  process.exitCode = 1;
  console.error(error);
}).finally(async () => {
  if (isStarted) await RED.stop();
  await Promise.all(clients.map((client) => client.endAsync(true)));
});
