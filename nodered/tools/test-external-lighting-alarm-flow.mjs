import assert from "node:assert/strict";
import fs from "node:fs";

const flowsPath = process.argv[2] ?? new URL("../flows.json", import.meta.url);
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const tabId = "ce258dec9814b96b";

function getNode(id) {
  const node = byId.get(id);
  assert.ok(node, `Node ausente: ${id}`);
  return node;
}

function logicalTargets(id, seen = new Set()) {
  assert.ok(!seen.has(id), `ciclo de links: ${id}`);
  const item = getNode(id);
  if (!["link in", "link out"].includes(item.type)) return [id];
  const next = new Set([...seen, id]);
  return (item.type === "link out" ? item.links : item.wires.flat())
    .flatMap((target) => logicalTargets(target, next));
}

function resolveSingleWireTarget(source, output = 0) {
  const [targetId] = source.wires?.[output] ?? [];
  const target = getNode(targetId);
  if (target.type !== "link out") return target.id;
  assert.match(target.name, /^Encurtar:/);
  assert.equal(target.links?.length, 1);
  const linkIn = getNode(target.links[0]);
  assert.equal(linkIn.type, "link in");
  assert.match(linkIn.name, /^Continuar:/);
  assert.deepEqual(linkIn.links, [target.id]);
  assert.equal(linkIn.wires?.[0]?.length, 1);
  return linkIn.wires[0][0];
}

function compileFunction(node) {
  assert.equal(node.type, "function", `${node.id} deveria ser function`);
  return new Function(
    "msg",
    "node",
    "context",
    "flow",
    "global",
    "env",
    "setTimeout",
    "clearTimeout",
    node.func,
  );
}

for (const node of flows.filter(
  (candidate) => candidate.z === tabId && candidate.type === "function",
)) {
  compileFunction(node);
  if (node.finalize) {
    new Function("node", "context", "clearTimeout", node.finalize);
  }
}

const allIds = new Set(flows.map((node) => node.id));
for (const node of flows.filter((candidate) => candidate.z === tabId)) {
  for (const target of (node.wires || []).flat()) {
    assert.ok(allIds.has(target), `${node.id} aponta para node inexistente: ${target}`);
  }
}

const sunset = getNode("24743bc9f254d1c1");
// The restart scenarios live in test-external-lighting-sun-restart.mjs.
assert.equal(sunset.outputInitially, true, "a posição do sol precisa ser lida quando o Node-RED inicia");
assert.deepEqual(sunset.wires, [["external_visual_sun_transition"], []],
  "a leitura inicial só pode chegar às cargas depois de comparada com a última posição");

const sunrise = getNode("external_visual_sunrise");
assert.equal(sunrise.type, "server-state-changed");
assert.deepEqual(sunrise.entities.entity, ["sun.sun"]);
assert.equal(sunrise.ifState, "above_horizon");
assert.equal(sunrise.outputInitially, true);
assert.equal(sunrise.outputOnlyOnStateChange, false);
assert.equal(sunset.outputOnlyOnStateChange, false);
assert.deepEqual(sunrise.wires, [["external_visual_sun_transition"], []]);
assert.deepEqual(getNode("external_visual_sunrise_out").links, ["external_visual_sunrise_in"]);
assert.deepEqual(
  getNode("external_visual_sunrise_in").links.sort(),
  ["external_visual_sunrise_out", "external_visual_test_sunrise_out"].sort(),
);

for (const removedId of [
  "ext_sunset_alarm_check",
  "ext_alarm_armed_off",
  "ext_alarm_armed_lighting_in",
  "alarm_armed_lighting_out",
]) {
  assert.equal(byId.has(removedId), false, `${removedId} ainda acopla alarme e iluminação`);
}
for (const candidate of flows.filter((node) => node.z === tabId && node.type !== "tab")) {
  assert.doesNotMatch(
    JSON.stringify(candidate),
    /alarm_control_panel\.security_panel|moni_mobile/i,
    `${candidate.id} ainda depende do Moni Mobile`,
  );
}

const recoveryBoot = getNode("ext_sunset_recovery_boot");
assert.equal(recoveryBoot.type, "inject");
assert.equal(recoveryBoot.once, true);
assert.deepEqual(recoveryBoot.wires, [["ext_sunset_recovery_sun_check"]]);

const recoverySunCheck = getNode("ext_sunset_recovery_sun_check");
assert.equal(recoverySunCheck.entity_id, "sun.sun");
assert.equal(recoverySunCheck.halt_if, "below_horizon");
assert.deepEqual(recoverySunCheck.wires, [["ext_prepare_recovery_confirmation"], []]);

const mobileQuestion = getNode("ext_send_recovery_mobile");
const recoveryCopy = JSON.parse(getNode("external_visual_recovery_catalog").rules[0].to);
assert.match(recoveryCopy.message, /pôr do sol/);
assert.match(recoveryCopy.translations.en.message, /after today's sunset/);
assert.equal(mobileQuestion.type, "change");
const mobileQuestionContract = mobileQuestion.rules.map((rule) => String(rule.to ?? "")).join("\n");
assert.match(mobileQuestionContract, /"recipients":\["resident_primary"\]/);
assert.match(mobileQuestionContract, /"profile":"actionable"/);
assert.match(mobileQuestionContract, /confirm_action/);
assert.match(mobileQuestionContract, /cancel_action/);
assert.deepEqual(mobileQuestion.wires, [["ext_send_recovery_mobile__hub_call"]]);
assert.deepEqual(getNode("ext_send_recovery_mobile__hub_call").links, ["notification_hub_mobile_in"]);
assert.equal(
  resolveSingleWireTarget(getNode("ext_send_recovery_mobile__hub_result")),
  "ext_commit_recovery_confirmation",
);

const recoveryResponse = getNode("ext_recovery_notification_action");
assert.equal(recoveryResponse.eventType, "mobile_app_notification_action");
assert.deepEqual(recoveryResponse.wires, [["ext_validate_recovery_confirmation"]]);

const confirmSunCheck = getNode("ext_confirm_recovery_sun_check");
assert.equal(confirmSunCheck.entity_id, "sun.sun");
assert.equal(confirmSunCheck.halt_if, "below_horizon");
assert.deepEqual(confirmSunCheck.wires, [["external_visual_confirmed_sunset_out"], []]);

const recoveryValues = new Map();
const recoveryFlow = {
  get: (key) => recoveryValues.get(key),
  set: (key, value) => recoveryValues.set(key, value),
};
const recoveryEnv = { get: (key) => key === "TZ" ? "America/Sao_Paulo" : undefined };
const externalPolicy = {
  version: 1, owner: "node_red", complete: true,
  confirmation_settle_seconds: 5, confirmation_window_seconds: 60, recovery_ttl_hours: 12,
};
const recoveryGlobal = {
  get: (key) => key === "external_lighting_policy_v1" ? externalPolicy : undefined,
};
const prepareRecovery = compileFunction(getNode("ext_prepare_recovery_confirmation"));
assert.equal(prepareRecovery({
  external_now: "2026-01-02T03:30:00Z",
  sun_last_changed: "2026-01-02T03:29:00Z",
  sun_next_setting: "2026-01-02T21:00:00Z",
}, {status(){}}, {}, recoveryFlow, recoveryGlobal, recoveryEnv, setTimeout, clearTimeout), null,
"HA restart after midnight cannot masquerade as today's sunset");
const recoveryMessage = prepareRecovery(
  { sun_next_setting: new Date(Date.now() + 86400000).toISOString() },
  { status: () => {} },
  {},
  recoveryFlow,
  recoveryGlobal,
  recoveryEnv,
  setTimeout,
  clearTimeout,
);
assert.ok(recoveryMessage?.external_lighting_recovery_candidate);
assert.match(recoveryMessage.confirm_action, /^ILUMINACAO_EXTERNA_LIGAR_/);
assert.match(recoveryMessage.cancel_action, /^ILUMINACAO_EXTERNA_NAO_LIGAR_/);

const commitRecovery = compileFunction(getNode("ext_commit_recovery_confirmation"));
commitRecovery(
  recoveryMessage,
  { status: () => {} },
  {},
  recoveryFlow,
  {},
  recoveryEnv,
  setTimeout,
  clearTimeout,
);
const pendingRecovery = recoveryValues.get("external_lighting_recovery_pending_v1");
assert.equal(pendingRecovery.confirmAction, recoveryMessage.confirm_action);
assert.equal(
  recoveryValues.get("external_lighting_recovery_prompted_date_v1"),
  pendingRecovery.localDate,
);
assert.equal(
  prepareRecovery(
    { sun_next_setting: new Date(Date.now() + 86400000).toISOString() },
    { status: () => {} },
    {},
    recoveryFlow,
    recoveryGlobal,
    recoveryEnv,
    setTimeout,
    clearTimeout,
  ),
  null,
  "a pergunta não deve ser repetida no mesmo dia",
);

const validateRecovery = compileFunction(getNode("ext_validate_recovery_confirmation"));
const confirmedRecovery = validateRecovery(
  { payload: { event: { action: pendingRecovery.confirmAction } } },
  { status: () => {} },
  {},
  recoveryFlow,
  {},
  recoveryEnv,
  setTimeout,
  clearTimeout,
);
assert.equal(confirmedRecovery.external_lighting_recovery_confirmed, true);
assert.equal(recoveryValues.get("external_lighting_recovery_pending_v1"), null);

const bridgeStateInput = getNode("ext_zigbee_bridge_state_in");
assert.equal(bridgeStateInput.type, "mqtt in");
assert.equal(bridgeStateInput.topic, "zigbee2mqtt/bridge/state");
assert.deepEqual(bridgeStateInput.wires, [["ext_zigbee_bridge_state_store"]]);
const brokerStatus = getNode("ext_zigbee_broker_status");
assert.equal(brokerStatus.type, "status");
assert.deepEqual(brokerStatus.scope, ["ext_zigbee_bridge_state_in"]);
assert.deepEqual(brokerStatus.wires, [["ext_zigbee_bridge_state_store"]]);

const zigbeeStateValues = new Map();
const zigbeeFlow = {
  get: (key) => zigbeeStateValues.get(key),
  set: (key, value) => zigbeeStateValues.set(key, value),
};
const statusNode = { status: () => {} };
const storeBridgeState = compileFunction(getNode("ext_zigbee_bridge_state_store"));
storeBridgeState(
  { payload: { state: "online" } },
  statusNode,
  {},
  zigbeeFlow,
  {},
  {},
  setTimeout,
  clearTimeout,
);
assert.equal(zigbeeFlow.get("external_lighting_zigbee_state"), "online");
storeBridgeState(
  { status: { fill: "red", text: "disconnected" } },
  statusNode,
  {},
  zigbeeFlow,
  {},
  {},
  setTimeout,
  clearTimeout,
);
assert.equal(zigbeeFlow.get("external_lighting_zigbee_state"), "offline");

const zigbeeGateNode = getNode("ext_zigbee_command_gate");
assert.deepEqual(zigbeeGateNode.wires, [["external_visual_zigbee_available"]]);
assert.equal(getNode("external_visual_zigbee_available").type, "switch");
const zigbeeGate = compileFunction(zigbeeGateNode);
const blockedFacts = zigbeeGate(
  { expected_state: "on" },
  statusNode,
  {},
  zigbeeFlow,
  recoveryGlobal,
  {},
  setTimeout,
  clearTimeout,
);
assert.equal(blockedFacts._external_command.zigbee_offline, true);
const blocked = compileFunction(getNode("external_visual_command_blocked"))(
  blockedFacts, statusNode, {}, zigbeeFlow, recoveryGlobal, {}, setTimeout, clearTimeout,
);
assert.equal(blocked.zigbee_error, true);
assert.equal(blocked.cancel_confirmation, true);
assert.equal(blocked.reset, true);
assert.match(blocked.notify_text, /não será repetido/);

zigbeeFlow.set("external_lighting_zigbee_state", "online");
const allowedMessage = { _msgid: "synthetic-allowed-command", expected_state: "off" };
const allowedFacts = zigbeeGate(
  allowedMessage,
  statusNode,
  {},
  zigbeeFlow,
  recoveryGlobal,
  {},
  setTimeout,
  clearTimeout,
);
assert.equal(allowedFacts._external_command.zigbee_offline, false);
const allowed = compileFunction(getNode("external_visual_command_allowed"))(
  allowedFacts, statusNode, {}, zigbeeFlow, recoveryGlobal, {}, setTimeout, clearTimeout,
);
assert.equal(allowed, allowedMessage);
assert.equal(allowed.delay, 5000);

const commandNodes = [
  ["d940e2132bca7ecc", "on"],
  ["c7fe1a52ffe5091d", "off"],
  ["943c87e6b17f0d68", "on"],
  ["external_visual_sunrise_command", "off"],
];

for (const [id, expectedState] of commandNodes) {
  const command = getNode(id);
  const expectedRule = command.rules.find(
    (rule) => rule.t === "set" && rule.pt === "msg" && rule.p === "expected_state",
  );
  assert.equal(expectedRule?.to, expectedState, `${id}: expected_state incorreto`);
  assert.ok(
    command.rules.some(
      (rule) => rule.t === "set" && rule.pt === "msg" && rule.p === "notify_success",
    ),
    `${id}: notify_success ausente`,
  );
  assert.deepEqual(command.wires, [["ext_zigbee_command_gate"]]);
}

const sunriseCommand = getNode("external_visual_sunrise_command");
assert.ok(sunriseCommand.rules.some(
  (rule) => rule.t === "set" && rule.p === "source" && rule.to === "sunrise",
));
assert.ok(sunriseCommand.rules.some(
  (rule) => rule.t === "set" && rule.p === "payload" && rule.to === '{"state":"OFF"}',
));
const sunriseTest = getNode("external_visual_test_sunrise");
assert.equal(sunriseTest.type, "inject");
assert.ok(sunriseTest.props.some(
  (property) => property.p === "_external_lighting_test" && property.v === "true",
));
assert.deepEqual(sunriseTest.wires, [["external_visual_test_sunrise_out"]]);
assert.deepEqual(getNode("external_visual_test_sunrise_out").links, ["external_visual_sunrise_in"]);

const distributor = compileFunction(getNode("88e6fc3e56fa347c"));
const exteriorTopics = [
  { topic: "zigbee2mqtt/example_exterior_light_1/set", payload_on: "ON", payload_off: "OFF" },
  { topic: "zigbee2mqtt/example_exterior_light_2/set", payload_on: "ON", payload_off: "OFF" },
  { topic: "zigbee2mqtt/example_exterior_light_3/set", payload_on: "ON", payload_off: "OFF" },
];
const bindingGlobal = {
  get: (key) => key === "publicBindings"
    ? { roles: { exterior_light: { mqtt_topics: exteriorTopics } } }
    : undefined,
};
const distributed = distributor(
  { payload: { state: "ON" } },
  statusNode,
  {},
  {},
  bindingGlobal,
  {},
  setTimeout,
  clearTimeout,
);
assert.deepEqual(
  distributed.map((message) => message.topic),
  exteriorTopics.map((binding) => binding.topic),
);
assert.equal(distributor(
  { payload: { state: "ON" } },
  statusNode,
  {},
  {},
  { get: () => undefined },
  {},
  setTimeout,
  clearTimeout,
), null);

const confirmation = getNode("ext_wait_confirm");
assert.equal(confirmation.type, "trigger");
assert.equal(confirmation.duration, "5");
assert.equal(confirmation.units, "s");
assert.equal(confirmation.extend, true);
assert.equal(confirmation.overrideDelay, true);
assert.equal(confirmation.bytopic, "topic");
assert.equal(confirmation.topic, "external_confirmation_scope");
assert.deepEqual(confirmation.wires, [["external_visual_confirmation_mode"]]);
assert.deepEqual(
  getNode("external_visual_command_blocked").wires[0].flatMap((id) => logicalTargets(id)),
  ["external_visual_notification_mode", "ext_wait_confirm"],
);
assert.deepEqual(getNode("ext_commit_recovery_confirmation").wires, [[]]);
assert.deepEqual(getNode("external_visual_alexa_in").links, ["external_visual_alexa_out", "external_confirmation_sunset_alexa_out"]);

const buildMessage = compileFunction(getNode("ext_build_alexa_message"));
function confirmationCase(expected, states, source) {
  const store = new Map();
  const context = { get: key => store.get(key), set: (key, value) => store.set(key, value) };
  const observed = new Date().toISOString();
  const issuedAt = Date.now() - 6000;
  const pending = { version: 2, operation_id: "synthetic-confirmation", expected, issued_at: issuedAt,
    verify_after: issuedAt + 5000, expires_at: issuedAt + 60000, runtime_epoch: "synthetic-runtime" };
  store.set("external_pending_v1", pending);
  store.set("external_confirmation_epoch_v2", "synthetic-runtime");
  return buildMessage({ expected_state: expected, external_issued_at: issuedAt,
    external_operation_id: pending.operation_id, external_verify_after: pending.verify_after, external_expires_at: pending.expires_at,
    notify_success: "ok", source, payload: { observations: Object.fromEntries(
      ["lampada_varanda", "lampadas_garagem", "refletores_jardim", "abajour_sala_de_estar"]
        .map((id, i) => [id, { state: states[i], observed_at: observed }])) }
  }, { error: message => { throw new Error(message); }, status: () => {} }, {}, context, {}, {}, setTimeout, clearTimeout);
}
const success = confirmationCase("on", ["on", "on", "on", "on"]);
assert.equal(success[0].notify_text, "ok");
assert.equal(success[1], null);
const sunriseConfirmed = confirmationCase("off", ["off", "off", "off", "off"], "sunrise");
assert.deepEqual(sunriseConfirmed, [null, null], "amanhecer confirmado permanece silencioso");
for (const source of ["manual", "sunrise"]) {
  const failure = confirmationCase("off", ["off", "on", "off", "off"], source);
  assert.equal(failure[0], null);
  assert.match(failure[1].alert.message, /garagem: esperado off, encontrado on/);
  assert.match(failure[1].alert.message, /não foi repetido/);
}
const unavailable = confirmationCase("off", ["off", "unknown", "unavailable", "off"]);
assert.deepEqual(unavailable, [null, null], "leitura indisponível mantém incerteza sem aviso de falha");

const policyValues = new Map();
const policyContext = {
  get: (key) => policyValues.get(key),
  set: (key, value) => policyValues.set(key, value),
};
const validatePolicy = compileFunction(getNode("external_visual_policy_validate"));
const storePolicy = compileFunction(getNode("external_visual_policy_store"));
for (const value of [1, 30]) {
  const candidate = validatePolicy(
    { topic: "confirmation_settle_seconds", payload: value }, statusNode,
    {}, {}, policyContext, {}, setTimeout, clearTimeout,
  );
  assert.ok(candidate[0], `limite exato ${value} deve ser aceito`);
  storePolicy(candidate[0], statusNode, {}, {}, policyContext, {}, setTimeout, clearTimeout);
}
const invalidPolicy = validatePolicy(
  { topic: "confirmation_settle_seconds", payload: 0 }, statusNode,
  {}, {}, policyContext, {}, setTimeout, clearTimeout,
);
assert.equal(invalidPolicy[0], null);
assert.equal(policyValues.get("external_lighting_policy_v1").confirmation_settle_seconds, 30);
assert.deepEqual(getNode("external_visual_dry_terminal").wires, []);

console.log("External-lighting independent flow tests passed.");
