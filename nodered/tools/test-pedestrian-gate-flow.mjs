#!/usr/bin/env node
// Replays the pedestrian gate through the wired graph. Nothing is published:
// MQTT, the delay and the notification hub are captured by the simulator.

import assert from "node:assert/strict";
import fs from "node:fs";
import jsonata from "jsonata";

const TAB = "29d64664bf8cbde8";
const PEDESTRIAN = "zigbee2mqtt/example_pedestrian_gate_relay/set";
const GARAGE = "test/garage_gate/set";
const flowSource = process.env.NODE_RED_FLOWS_SOURCE || new URL("../flows.json", import.meta.url);
const flows = JSON.parse(fs.readFileSync(flowSource, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));

const read = (msg, path) => path.split(".").reduce((value, key) => value?.[key], msg);

const guard = { state: "on", attributes: { id: "portao_pedestre_rele_preso_em_on",
  pedestrian_relay: "switch.example_pedestrian_gate_relay", software_pulse_ms: 700 } };

function world(overrides = {}) {
  const store = new Map();
  const context = { get: (key) => store.get(key), set: (key, value) => store.set(key, value) };
  const global = new Map([["publicBindings", { roles: { garage_gate: { topics: { command: GARAGE, pedestrian_command: PEDESTRIAN } } } }]]);
  if (overrides.cutoff !== undefined) global.get("publicBindings").roles.garage_gate.pedestrian_cutoff = overrides.cutoff;
  if (overrides.unbound) delete global.get("publicBindings").roles.garage_gate.topics.pedestrian_command;
  const out = { mqtt: [], waits: [], notices: [], other: [], dryRun: [], errors: [], decisions: [], visited: new Set() };

  async function run(id, input, now = 0) {
    const node = byId.get(id);
    assert.ok(node, `nó ausente: ${id}`);
    out.visited.add(id);
    const msg = structuredClone(input);
    const next = async (port, value) => {
      for (const target of node.wires?.[port] ?? []) await run(target, value, now);
    };
    switch (node.type) {
      case "function": {
        const api = { status() {}, warn() {}, log() {}, error: (text) => out.errors.push(text) };
        class Clock extends Date { static now() { return now; } }
        const result = new Function("msg", "node", "flow", "global", "Date", node.func)(msg, api, context, global, Clock);
        if (id === "gar_ped_evaluate" && result) out.decisions.push(result.decision.reason);
        if (id === "gar_ped_test_dry_run_terminal") out.dryRun.push(msg.payload);
        if (Array.isArray(result)) {
          for (const [port, value] of result.entries()) if (value) await next(port, value);
        } else if (result) await next(0, result);
        return;
      }
      case "ha-api":
        assert.deepEqual([node.protocol, node.method, node.path, node.data],
          ["http", "get", "/api/states/automation.portao_de_pedestres_seguranca_rele_preso_em_on", ""]);
        assert.deepEqual(msg.payload, {}, "never pass payload overrides to ha-api");
        assert.deepEqual(node.outputProperties, [{ property: "pedestrian_policy.watchdog", propertyType: "msg", value: "", valueType: "results" }]);
        if (overrides.disconnected) return;
        msg.pedestrian_policy.watchdog = Object.hasOwn(overrides, "watchdog") ? overrides.watchdog : guard;
        return next(0, msg);
      case "change":
        for (const rule of node.rules) {
          assert.equal(rule.t, "set");
          if (id === "gar_ped_request_age") {
            assert.equal(rule.to.split("$millis()").length, 2, "a produção usa o relógio atual");
            msg[rule.p] = await jsonata(rule.to.replace("$millis()", String(now))).evaluate(msg);
            continue;
          }
          if (rule.tot === "jsonata") { // notification hub adapter, covered by its own test
            out.notices.push(msg.notification_copy);
            return;
          }
          const [key, ...rest] = rule.to.split(".");
          const value = rule.tot === "json" ? JSON.parse(rule.to)
            : ["bool", "num"].includes(rule.tot) ? JSON.parse(rule.to)
            : rule.tot === "msg" ? read(msg, rule.to)
              : rule.tot === "global" ? read(global.get(key), rest.join(".")) : rule.to;
          const path = rule.p.split(".");
          const last = path.pop();
          path.reduce((target, part) => target[part], msg)[last] = value;
        }
        if (id === "gar_ped_policy") Object.assign(msg.pedestrian_policy, overrides.policy);
        return next(0, msg);
      case "switch": {
        const value = read(msg, node.property);
        let matched = false;
        for (const [port, rule] of node.rules.entries()) {
          const expected = rule.vt === "bool" ? rule.v === "true" : rule.v;
          const hit = rule.t === "else" ? !matched : rule.t === "neq" ? value !== expected
            : rule.t === "btwn" ? value >= Number(rule.v) && value <= read(msg, rule.v2) : value === expected;
          if (hit) { matched = true; await next(port, msg); }
        }
        return;
      }
      case "link out":
        for (const target of node.links) await run(target, msg, now);
        return;
      case "link in": case "server-events": case "mqtt in": case "inject": return next(0, msg);
      case "mqtt out":
        // A retained or queued command could replay ON when the relay reconnects.
        assert.deepEqual([node.id, node.retain, node.qos], ["gar_relay_mqtt_out", "", ""]);
        assert.deepEqual([msg.retain, msg.qos], msg.relay_role ? [false, 0] : [undefined, undefined], "sem retain nem fila");
        return void out.mqtt.push({ topic: msg.topic, payload: JSON.parse(msg.payload) });
      case "delay":
        if (id === "gar_ped_off_delay") {
          assert.ok(!("reset" in msg || "flush" in msg));
          assert.equal(msg.delay, msg.pedestrian_policy.pulse_ms);
        }
        out.waits.push(msg.delay);
        return next(0, msg);
      case "debug": return;
      default: out.other.push(node.type);
    }
  }
  return { out, context, run };
}

const event = (relay_state, requested_at_ms) => ({
  payload: {
    event_type: "portao_garagem_pulso_solicitado",
    event: { action: "pedestrian_single", origem: "botao_dashboard", watchdog_active: true, relay_state, requested_at_ms },
  },
});
const press = (w, now, relay, requestedAt = now - 200) =>
  w.run("gar_dashboard_request_in", event(relay, requestedAt), now);
const ON = { topic: PEDESTRIAN, payload: { state: "ON" } };
const OFF = { topic: PEDESTRIAN, payload: { state: "OFF" } };

// The public example has a destination but no equipment qualification.
const measured = { protection: "independent_hardware", command_topic: PEDESTRIAN, pulse_ms: 700 };
const verifiedWorld = (overrides = {}) => world({ cutoff: measured, ...overrides });
for (const cutoff of [null, {}, { command_topic: measured.command_topic, pulse_ms: 700 },
  { ...measured, protection: "on_time" }, { ...measured, pulse_ms: 0 }, { ...measured, pulse_ms: "700" },
  { ...measured, pulse_ms: 600 }, { ...measured, command_topic: "test/different/set" }]) {
  const trial = world({ cutoff });
  const message = event("off", 999_900);
  message.pedestrian_policy = { verified_pulse_ms: 700, pedestrian_cutoff: measured };
  message.payload.event.pedestrian_cutoff = measured;
  await trial.run("gar_dashboard_request_in", message, 1_000_000);
  assert.ok(trial.out.visited.has("gar_ped_blocked_terminal"));
  assert.deepEqual(trial.out.decisions, ["local_cutoff_unverified"]);
  assert.deepEqual([trial.out.mqtt, trial.out.waits, trial.out.notices, trial.out.errors], [[], [], [], []]);
  assert.equal(trial.context.get("pedestrian_gate_state_v1"), undefined);
  await press(trial, 1_000_100, "on");
  assert.deepEqual(trial.out.mqtt, [OFF]);
  assert.equal(trial.out.notices.length, 1);
}
{
  const trial = verifiedWorld({ policy: { pulse_ms: 800 } });
  await press(trial, 1_000_000, "off");
  assert.deepEqual(trial.out.decisions, ["local_cutoff_unverified"]);
  assert.deepEqual(trial.out.mqtt, []);
}

// The household uses the 700 ms software pulse and the HA OFF watchdog.
for (const cutoff of [undefined, measured]) {
  for (const flag of [undefined, null, false, 1, "true", "on"]) {
    const trial = world({ cutoff });
    const input = event("off", 999_900);
    input.payload.event.watchdog_active = flag;
    await trial.run("gar_dashboard_request_in", input, 1_000_000);
    assert.deepEqual(trial.out.decisions, ["watchdog_inactive"]);
    assert.deepEqual(trial.out.mqtt, []);
    assert.equal(trial.context.get("pedestrian_gate_state_v1"), undefined);
    input.payload.event.relay_state = "on";
    await trial.run("gar_dashboard_request_in", input, 1_000_001);
    assert.deepEqual(trial.out.mqtt, [OFF]);
  }
}
{
  const trial = world({ policy: { pulse_ms: 800 } });
  await press(trial, 1_000_000, "off");
  assert.deepEqual(trial.out.decisions, ["software_pulse_mismatch"]);
  assert.deepEqual(trial.out.mqtt, []);
}

// A matching destination permits corrective OFF independently of ON-only checks.
for (const [watchdog, reason] of [
  [{ ...guard, state: "off" }, "watchdog_inactive"],
  [{ ...guard, state: "unavailable" }, "watchdog_inactive"],
  [{ ...guard, attributes: { ...guard.attributes, software_pulse_ms: "700" } }, "software_pulse_mismatch"],
]) {
  const trial = world({ watchdog });
  await press(trial, 1_000_000, "off");
  assert.deepEqual(trial.out.decisions, [reason]);
  assert.deepEqual(trial.out.mqtt, []);
  await press(trial, 1_000_001, "ON");
  assert.ok(trial.out.visited.has("gar_ped_watchdog"));
  assert.deepEqual(trial.out.mqtt, [OFF]);
  assert.equal(trial.out.notices.length, 1);
  assert.deepEqual(trial.out.waits, []);
  assert.equal(trial.context.get("pedestrian_gate_state_v1"), undefined);
}

// Neither a forged event nor a matching cutoff record replaces a fresh mapping.
for (const watchdog of [null, undefined,
  ...[{ id: "other" }, { pedestrian_relay: "switch.other" }]
    .map(change => ({ ...guard, attributes: { ...guard.attributes, ...change } }))]) {
  for (const relay of ["on", "off"]) {
    const trial = verifiedWorld({ watchdog });
    const input = event(relay, 999_900);
    input.pedestrian_policy = { watchdog: guard };
    input.payload.event.watchdog = guard;
    await trial.run("gar_dashboard_request_in", input, 1_000_000);
    assert.ok(trial.out.visited.has("gar_ped_watchdog"));
    assert.deepEqual(trial.out.decisions, ["relay_mapping_unverified"]);
    assert.deepEqual([trial.out.mqtt, trial.out.waits, trial.out.notices], [[], [], []]);
    assert.equal(trial.context.get("pedestrian_gate_state_v1"), undefined);
  }
}

// A stale HA cache cannot substitute for an HTTP response on either path.
for (const relay of ["on", "off"]) {
  const trial = world({ disconnected: true, watchdog: guard });
  const input = event(relay, 999_900);
  Object.assign(input.payload, { path: "/wrong", method: "post", data: {}, outputProperties: [] });
  await trial.run("gar_dashboard_request_in", input, 1_000_000);
  assert.ok(trial.out.visited.has("gar_ped_watchdog"));
  assert.deepEqual([trial.out.mqtt, trial.out.waits, trial.out.notices], [[], [], []]);
}

// One press is one pulse; repeats inside the lock do nothing, even with the relay still ON.
let w = world();
const configured = JSON.parse(byId.get("gar_ped_policy").rules[0].to);
assert.equal(configured.pulse_ms, 700);
await press(w, 1_000_000, "off");
assert.deepEqual(w.out.mqtt, [ON, OFF]);
assert.deepEqual(w.out.waits, [700]);
for (const [at, relay] of [[1_000_010, "off"], [1_000_300, "on"], [1_002_000, "unavailable"], [1_004_999, "off"]]) {
  await press(w, at, relay);
}
assert.deepEqual(w.out.mqtt, [ON, OFF], "toque repetido não pode publicar nada");
assert.deepEqual(w.out.notices, []);
await press(w, 1_005_000, "off");
assert.deepEqual(w.out.mqtt, [ON, OFF, ON, OFF]);
assert.equal(w.context.get("garage_gate_state_v1"), undefined, "o portão da garagem não pode ser afetado");

// A forwarded message cannot cancel or drain the OFF timer.
w = verifiedWorld();
await w.run("gar_dashboard_request_in", { ...event("off", 999_900), reset: true, flush: true, delay: 99999 }, 1_000_000);
assert.deepEqual(w.out.mqtt, [ON, OFF]);
assert.deepEqual(w.out.waits, [700]);

// Relay unavailable, unknown or missing: no pulse, one notice, no lock.
for (const relay of ["unavailable", "unknown", "", undefined, null]) {
  w = verifiedWorld();
  await press(w, 1_000_000, relay);
  assert.deepEqual(w.out.mqtt, [], `relé ${relay} não pode pulsar`);
  assert.equal(w.out.notices.length, 1);
  assert.match(w.out.notices[0].title, /relé indisponível/);
  assert.match(w.out.notices[0].translations.en.title, /relay unavailable/);
  await press(w, 1_000_100, "off");
  assert.deepEqual(w.out.mqtt, [ON, OFF], "relé de volta libera o próximo toque");
}

// A late, undated or future request never moves the gate nor starts the lock.
for (const at of [995_999, 0, 1_000_001, undefined, null, "", "1000000", "agora", NaN]) {
  for (const relay of ["off", "on", "unavailable"]) {
    w = verifiedWorld();
    await w.run("gar_dashboard_request_in", event(relay, at), 1_000_000);
    assert.deepEqual([w.out.mqtt, w.out.waits, w.out.notices], [[], [], []], `pedido de ${at} deve ser ignorado`);
    assert.ok(w.out.visited.has("gar_ped_stale_terminal"));
    assert.equal(w.context.get("pedestrian_gate_state_v1"), undefined);
  }
}
for (const at of [996_000, 1_000_000]) {
  w = verifiedWorld();
  await press(w, 1_000_000, "off", at);
  assert.deepEqual(w.out.mqtt, [ON, OFF], "pedido de até 4 s vale");
}

// A copy of the same event never gives a second pulse: it is either inside the
// lock or already too old, even when the original arrived at the age limit.
for (const firstAge of [0, 4000]) {
  for (let delay = 0; delay <= 12_000; delay += 250) {
    w = verifiedWorld();
    const requestedAt = 1_000_000;
    await press(w, requestedAt + firstAge, "off", requestedAt);
    await press(w, requestedAt + firstAge + delay, "off", requestedAt);
    assert.deepEqual(w.out.mqtt, [ON, OFF], `cópia após ${delay} ms`);
  }
}

// Only the dashboard event of Home Assistant may pulse. The MQTT inputs of the
// garage button share the path and always carry qos and retain.
const request = (extra = {}) => ({ action: "pedestrian_single", origem: "botao_dashboard", watchdog_active: true, relay_state: "off", requested_at_ms: 999_900, ...extra });
const asEvent = (event) => ({ payload: { event_type: "portao_garagem_pulso_solicitado", event } });
for (const [input, message] of [
  ["45296e246a57590d", { topic: "test/button", qos: 0, retain: false, payload: request() }],
  ["45296e246a57590d", { topic: "test/button", qos: 2, retain: true, ...asEvent(request()) }],
  ["gar_portao_action_topic_in", { topic: "test/button/action", qos: 0, retain: false, payload: "pedestrian_single" }],
  ["gar_dashboard_request_in", { payload: request() }],
  ["gar_dashboard_request_in", asEvent(request({ origem: "automacao" }))],
  ["gar_dashboard_request_in", asEvent(request({ origem: undefined }))],
]) {
  w = verifiedWorld();
  await w.run(input, message, 1_000_000);
  assert.deepEqual([w.out.mqtt, w.out.waits, w.out.notices], [[], [], []], `origem recusada: ${input}`);
  assert.equal(w.context.get("pedestrian_gate_state_v1"), undefined);
}

// The age is checked again at the decision: waiting between the nodes expires it.
w = verifiedWorld();
await w.run("gar_ped_evaluate", { ...asEvent(request()), pedestrian_policy: { pulse_ms: 700, lockout_ms: 5000, max_request_age_ms: 4000, command_topic: PEDESTRIAN } }, 1_003_901);
assert.deepEqual(w.out.decisions, ["expired"]);
assert.equal(w.context.get("pedestrian_gate_state_v1"), undefined);
assert.deepEqual([w.out.mqtt, w.out.notices], [[], []], "pedido vencido na decisão não abre");

// A clock that steps back never replays an accepted request.
for (const step of [1, 1000, 4000, 5000, 9000, 59_000, 60_000, 61_000, 3_600_000, 86_400_000]) {
  w = verifiedWorld();
  await press(w, 1_000_000, "off", 999_900);
  await press(w, 1_000_000 + step, "off", 1_000_000 + step - 100);
  const before = w.out.mqtt.length;
  await press(w, 1_000_000, "off", 999_900);
  await press(w, 1_000_000 + step - 5000, "off", 1_000_000 + step - 5100);
  assert.equal(w.out.mqtt.length, before, `recuo de ${step} ms não repete`);
}

// The lock opens again once the clock passes the last pulse.
w = verifiedWorld();
await press(w, 2_000_000, "off");
await press(w, 1_000_000, "off");
await press(w, 2_004_999, "off");
assert.deepEqual(w.out.mqtt, [ON, OFF], "relógio atrás do último pulso não abre");
await press(w, 2_005_000, "off");
assert.deepEqual(w.out.mqtt, [ON, OFF, ON, OFF]);

// TESTE keeps its state in memory only; production keeps the lock on disk.
for (const id of ["gar_ped_test_reset_state", "gar_ped_evaluate"]) {
  const { func } = byId.get(id);
  assert.match(func, /"memoryOnly"/);
  if (id === "gar_ped_test_reset_state") assert.doesNotMatch(func, /"persistent"/);
}

// The relay state must be text; anything else counts as unavailable.
for (const relay of [["off"], { state: "off" }, 0, false, true]) {
  w = verifiedWorld();
  await press(w, 1_000_000, relay);
  assert.deepEqual(w.out.mqtt, []);
  assert.equal(w.out.notices.length, 1);
}

// Relay already ON with a verified mapping: only OFF, to the pedestrian relay.
w = verifiedWorld();
await press(w, 1_000_000, "on");
assert.ok(w.out.visited.has("gar_ped_watchdog"));
assert.deepEqual(w.out.mqtt, [OFF]);
assert.match(w.out.notices[0].title, /relé estava ligado/);

// Other actions never reach the pedestrian relay; invalid policy fails closed.
for (const action of ["pedestrian_double", "PEDESTRIAN_SINGLE", "", undefined, "probe"]) {
  w = verifiedWorld();
  await w.run("gar_dashboard_request_in", { payload: { event: { action, relay_state: "off", requested_at_ms: 0 } } });
  assert.deepEqual([w.out.mqtt, w.out.notices], [[], []], `ação ${action} deve ser ignorada`);
}
for (const invalid of [{ pulse_ms: 701 }, { pulse_ms: 750 }, { pulse_ms: 5000 }, { pulse_ms: "700" }, { lockout_ms: 100 }, { max_request_age_ms: 60_000 },
  { max_request_age_ms: 5000 }, { lockout_ms: 4000 }]) {
  w = verifiedWorld({ policy: invalid });
  await press(w, 1_000_000, "off");
  assert.deepEqual(w.out.mqtt, []);
  assert.match(w.out.errors[0], /inválida/);
}

w = verifiedWorld({ policy: { max_request_age_ms: undefined } });
await press(w, 1_000_000, "off");
assert.deepEqual(w.out.mqtt, [], "sem limite de idade, todo pedido é recusado");
assert.ok(w.out.visited.has("gar_ped_stale_terminal"));

w = verifiedWorld({ unbound: true });
await press(w, 1_000_000, "off");
assert.deepEqual(w.out.mqtt, [], "sem binding, nada é publicado");
assert.match(w.out.errors[0], /Binding MQTT do portão de pedestres ausente/);

// Each gate has its own timer and OFF. The pedestrian branch never reaches the garage ones.
w = verifiedWorld();
await press(w, 1_000_000, "off");
await press(w, 1_010_000, "on");
for (const id of ["gar_relay_pulse_on", "gar_relay_safety_delay", "gar_relay_pulse_off"]) assert.ok(!w.out.visited.has(id), id);
w = verifiedWorld();
await w.run("gar_relay_pulse_off", {});
assert.deepEqual(w.out.mqtt, [{ topic: GARAGE, payload: { state: "OFF" } }]);

// Only the native delay varies. Neither MQTT command carries a timer.
for (const pulse_ms of [100, 700, 1000, 2000]) {
  w = world({ policy: { pulse_ms }, cutoff: { ...measured, pulse_ms } });
  await press(w, 1_000_000, "off");
  assert.deepEqual(w.out.mqtt, [ON, OFF]);
  assert.deepEqual(w.out.waits, [pulse_ms]);
  for (const id of ["gar_ped_off_delay", "gar_ped_off_command"]) assert.ok(w.out.visited.has(id));
}
assert.equal(byId.get("gar_ped_off_delay").pauseType, "delayv");
for (const command_topic of [GARAGE, {}, " ", "bad/#/set", "bad/+/set", "bad/state", " bad/set"]) {
  w = verifiedWorld({ policy: { command_topic } });
  for (const relay of ["on", "off"]) await press(w, 1_000_000, relay);
  assert.deepEqual([w.out.mqtt, w.out.waits], [[], []]);
  assert.equal(w.out.errors.length, 2);
  assert.deepEqual(w.out.decisions, ["relay_mapping_unverified", "relay_mapping_unverified"]);
}
for (const command_topic of ["test/replacement/set", "zigbee2mqtt//set", "zigbee2mqtt/example_pedestrian_gate_relay/extra/set", "zigbee2mqtt/example_pedestrian_gate_relay/set/set"]) {
  w = world({ policy: { command_topic }, cutoff: { ...measured, command_topic } });
  for (const relay of ["on", "off"]) await press(w, 1_000_000, relay);
  assert.deepEqual(w.out.decisions, ["relay_mapping_unverified", "relay_mapping_unverified"]);
  assert.deepEqual([w.out.mqtt, w.out.waits, w.out.notices], [[], [], []]);
}

// Manual tests cross the real path and stop at the dry-run terminal, with or
// without the private binding.
for (const unbound of [false, true]) {
w = world({ unbound });
const tests = flows.filter((node) => node.g === "gar_group_pedestrian_tests" && node.type === "inject");
assert.equal(tests.length, 7);
const reasons = [];
for (const node of tests) {
  assert.deepEqual([node.once, node.repeat, node.crontab], [false, "", ""], `${node.id} deve ser manual`);
  const before = w.out.dryRun.length;
  await w.run(node.id, { payload: node.payloadType === "json" ? JSON.parse(node.payload) : 0 });
  reasons.push(w.out.dryRun.slice(before).map((payload) => payload.reason));
}
assert.deepEqual(reasons, [[], ["accepted"], [], ["accepted"], ["relay_unavailable"], ["relay_already_on"], []]);
assert.ok(w.out.dryRun.every((payload) => payload.simulated === true && payload.dispatched === false));
assert.deepEqual([w.out.mqtt, w.out.waits, w.out.notices, w.out.other], [[], [], [], []]);
assert.ok(!w.out.visited.has("gar_ped_watchdog"));
assert.equal(w.context.get("pedestrian_gate_state_v1"), undefined, "TESTE não pode gravar estado de produção");
}

// No automatic opening: walking back from the decision, the only sources are the
// two Zigbee inputs of the garage, the dashboard event and the manual tests.
const parents = new Map();
const connect = (from, to) => parents.set(to, [...(parents.get(to) ?? []), from]);
for (const node of flows) {
  for (const target of (node.wires ?? []).flat()) connect(node.id, target);
  if (["link out", "link call"].includes(node.type)) for (const target of node.links ?? []) connect(node.id, target);
}
const seen = new Set();
const walk = (id) => { if (!seen.has(id)) { seen.add(id); (parents.get(id) ?? []).forEach(walk); } };
walk("gar_ped_pulse_command");
const sources = [...seen].map((id) => byId.get(id)).filter((node) => !(parents.get(node.id) ?? []).length);
assert.deepEqual(sources.filter((node) => node.type !== "inject").map((node) => node.id).sort(),
  ["45296e246a57590d", "gar_dashboard_request_in", "gar_portao_action_topic_in"]);
for (const node of sources.filter(({ type }) => type === "inject")) {
  assert.ok(!node.once && !node.repeat && !node.crontab, `disparo automático: ${node.id}`);
  assert.equal(JSON.parse(node.payload).test_mode, true, `${node.id} deve ser TESTE`);
}
assert.deepEqual(flows.filter((node) => node.type !== "comment" && JSON.stringify(node).includes("topics.pedestrian_command")).map((node) => node.id),
  ["gar_ped_policy"], "só a política lê o tópico do relé");
assert.equal(flows.filter((node) => node.z === TAB && node.type === "mqtt out").length, 1);

console.log("Portão de pedestres: pulso único, bloqueio, pedido velho, relé indisponível, origem manual e dry-run passaram.");
