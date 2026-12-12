// Gera o canvas isolado a partir das funções da prévia.
function adaptMqtt() {
  const isBridge = msg.topic === "zigbee2mqtt/bridge/state";
  const isProof = msg.topic === "zigbee2mqtt/bridge/response/health_check";
  if (!isBridge && !isProof) return null;
  const payload = msg.payload;
  msg.fact = {
    kind: isBridge ? "bridge" : "proof",
    retain: typeof msg.retain === "boolean" ? msg.retain : null,
    state: isBridge ? (typeof payload === "string" ? payload : payload?.state) : null,
    transaction: isProof ? payload?.transaction : null,
    healthy: isProof && payload?.status === "ok" && payload?.data?.healthy === true,
  };
  return msg;
}

function adaptStatus() {
  const text = String(msg.status?.text ?? "").split(".").pop();
  if (!["connected", "connecting", "disconnected"].includes(text)) return null;
  return { fact: { kind: "status", connected: text === "connected", text } };
}

function lifecycle() {
  const lab = global.get("zigbeePreview");
  if (!lab) return null;
  const now = lab.now();
  const policy = lab.policy;
  const fact = msg.fact;
  if (!fact) return null;
  const init = (connected, epoch, bootAt) => ({
    connected, epoch, bootAt, lossAt: now, offlineAt: null, incident: null,
    pending: null, provenOnlineAt: null, history: "unknown",
  });
  let state = flow.get("preview_lifecycle") ?? init(false, 0, now);
  let challenge = null;
  let event = null;
  let outcome = null;
  const invalidate = () => {
    state.pending = null;
    state.provenOnlineAt = null;
  };
  const sendChallenge = (stage) => {
    const transaction = lab.nonce();
    state.pending = { transaction, stage, epoch: state.epoch, expiresAt: now + policy.proofWindow };
    challenge = {
      topic: "zigbee2mqtt/bridge/request/health_check",
      payload: JSON.stringify({ transaction }), retain: false, qos: 1, preview: true,
    };
  };
  const notify = (type, evidenceAt) => {
    event = { preview: true, payload: {
      type, id: state.incident.id, persistentId: "zigbee_network_failure",
      evidenceAt, at: now,
    } };
  };

  if (fact.kind === "reset") {
    state = init(state.connected, state.epoch, now - policy.startup);
  }
  if (fact.kind === "history") state.history = fact.coverage;
  if (fact.kind === "status" && fact.connected !== state.connected) {
    state.epoch += 1;
    state.connected = fact.connected;
    state.lossAt ??= now;
    state.offlineAt = null;
    invalidate();
  }
  if (state.pending && now >= state.pending.expiresAt) {
    outcome = "prova_expirada";
    invalidate();
  }
  const authorized = lab.authority() === true;
  if (!authorized) invalidate();
  const liveSource = authorized && state.connected && fact.retain === false;
  if (fact.kind === "bridge" && liveSource && ["online", "offline"].includes(fact.state)) {
    state.lossAt = null;
    if (fact.state === "offline") {
      state.offlineAt ??= now;
      invalidate();
    } else {
      state.offlineAt = null;
      if (state.incident && !state.pending && state.provenOnlineAt === null) sendChallenge("start");
    }
  }
  if (fact.kind === "proof") {
    const pending = state.pending;
    const valid = liveSource && fact.healthy && pending && pending.epoch === state.epoch
      && pending.transaction === fact.transaction && now < pending.expiresAt;
    if (valid && pending.stage === "start") {
      state.provenOnlineAt = now;
      state.pending = null;
      state.lossAt = null;
      outcome = "inicio_comprovado";
    } else if (valid && pending.stage === "finish") {
      notify(state.incident.bridgeDown ? "bridge_restored" : "observation_restored", now);
      state.incident = null;
      state.lossAt = null;
      invalidate();
      outcome = "retorno_comprovado";
    } else {
      outcome ??= "prova_rejeitada";
    }
  }

  const afterStartup = now - state.bootAt >= policy.startup;
  const bridgeDown = state.offlineAt !== null && now - state.offlineAt >= policy.failure;
  const observationLost = state.lossAt !== null && now - state.lossAt >= policy.failure;
  if (afterStartup && !state.incident && (bridgeDown || observationLost)
      && lab.maintenance() === false && !event) {
    const evidenceAt = bridgeDown ? state.offlineAt : state.lossAt;
    state.incident = { id: `zigbee:${evidenceAt}`, bridgeDown, reminderAt: now + policy.reminder };
    notify(bridgeDown ? "bridge_down" : "observation_lost", evidenceAt);
  } else if (state.incident && bridgeDown && !state.incident.bridgeDown) {
    state.incident.bridgeDown = true;
    notify("update_bridge_down", state.offlineAt);
  }
  if (afterStartup && state.incident && !event && now >= state.incident.reminderAt) {
    state.incident.reminderAt = now + policy.reminder;
    notify(state.incident.bridgeDown ? "reminder_bridge" : "reminder_observation", now);
  }
  if (afterStartup && state.incident && authorized && state.connected && !state.pending
      && state.provenOnlineAt !== null && now - state.provenOnlineAt >= policy.recovery) {
    sendChallenge("finish");
  }
  flow.set("preview_lifecycle", state);
  return [challenge, event, { payload: {
    kind: fact.kind, retain: fact.retain, state: fact.state, text: fact.text, outcome,
    incident: state.incident, connected: state.connected, epoch: state.epoch,
    pending: state.pending?.stage ?? null, history: state.history, time: now,
  } }];
}

function report() {
  global.get("zigbeePreview")?.trace(msg.payload);
}

function dryRun() {
  global.get("zigbeePreview")?.notice({ ...msg.payload, simulated: true, dispatched: false });
}

const tab = "preview.zigbee";
const body = (fn) => fn.toString().slice(fn.toString().indexOf("{") + 2, -1);
const place = (id, type, name, x, y, wires, extra = {}) =>
  ({ id, type, name, z: tab, x, y, wires, ...extra });
const fn = (id, name, x, y, func, wires) =>
  place(id, "function", name, x, y, wires, { outputs: wires.length, func: body(func) });
const input = (id, name, y, topic, inputs) => place(id, "mqtt in", name, 220, y, [["preview.adapt"]], {
  topic, inputs, qos: "1", datatype: "auto-detect", rap: true, rh: 0, broker: "preview.broker",
});
const previewGate = (id, name, y, next) => place(id, "switch", name, 1050, y, [[next]], {
  property: "preview", propertyType: "msg", rules: [{ t: "true" }], outputs: 1,
});
const nodes = [
  { id: tab, type: "tab", label: "Prévia isolada Zigbee", disabled: false },
  { id: "preview.broker", type: "mqtt-broker", name: "Mosquitto isolado", broker: "127.0.0.1",
    port: "18884", clientid: "zigbee-preview-collector", protocolVersion: "4", cleansession: true,
    keepalive: "60", usetls: false, autoConnect: true },
  input("preview.bridge", "Estado MQTT · assinatura de teste", 100, "", 1),
  input("preview.health", "Resposta MQTT · assinatura de teste", 165, "", 1),
  place("preview.status", "status", "Conexão MQTT", 220, 235, [["preview.adapt.status"]],
    { scope: ["preview.bridge"] }),
  fn("preview.adapt", "Validar tópico, estado e RETAIN", 510, 130, adaptMqtt, [["preview.lifecycle"]]),
  fn("preview.adapt.status", "Adaptar conexão", 510, 235, adaptStatus, [["preview.lifecycle"]]),
  fn("preview.lifecycle", "Confirmar evidência e incidente", 785, 165, lifecycle,
    [["preview.probe.gate"], ["preview.notice.gate"], ["preview.trace"]]),
  previewGate("preview.probe.gate", "Sonda do laboratório?", 100, "preview.probe"),
  previewGate("preview.notice.gate", "Aviso de teste?", 165, "preview.dry"),
  place("preview.probe", "mqtt out", "Desafio no broker isolado", 1330, 100, [], {
    topic: "zigbee2mqtt/bridge/request/health_check", qos: "1", retain: "false", broker: "preview.broker",
  }),
  fn("preview.dry", "Registrar aviso simulado", 1330, 165, dryRun, [[]]),
  fn("preview.trace", "Registrar evidência e estado", 1110, 235, report, [[]]),
];
process.stdout.write(JSON.stringify(nodes, null, 2) + "\n");
