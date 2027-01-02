import assert from "node:assert/strict";
import fs from "node:fs";
import yaml from "js-yaml";
import jsonata from "jsonata";

const read = name => fs.readFileSync(new URL(name, import.meta.url), "utf8");
const graph = JSON.parse(read("../flows.json"));
const get = key => graph.find(n => n.id === "bedroom_ac_" + key);
const flow = new Map();
const call = (key, msg) => new Function("msg", "flow", "node", get(key).func)(msg, flow, { status() {} });
assert.equal(get("encode").func, read("functions/bedroom-ac-encode.js").trimEnd());
assert.equal(get("request").rh, 2);
assert.equal(get("live").property, "retain");
assert.equal(get("live").rules[0].t, "false");
assert.equal(get("transmit").retain, "false");
assert.equal(get("availability").topic, "${BINDING_BEDROOM_IR_AVAILABILITY_TOPIC}");
assert.equal(get("transmit").topic, "${BINDING_BEDROOM_IR_COMMAND_TOPIC}");
assert.deepEqual(get("gate").wires, [[get("dry").id], [get("transmit").id]]);
const gate = jsonata(get("gate").property);
assert.deepEqual(get("gate").rules.map(rule => rule.v), ["test", "live"]);
assert.equal(await gate.evaluate({ retain: false }), "live");
assert.equal(await gate.evaluate({}), "invalid");
assert.equal(await gate.evaluate({ retain: true }), "invalid");
const online = jsonata(get("online").property);
online.registerFunction("flowContext", key => flow.get(key));
for (const state of [undefined, "offline", "unknown", "online"]) {
  call("state", { payload: { state } });
  assert.equal(await online.evaluate({}), state === "online");
  for (const available of [true, false]) {
    assert.equal(await online.evaluate({ test_mode: true, available }), available);
  }
}
for (const [from, to] of [["live", "online"], ["test_in", "online"], ["online", "encode"], ["encode", "unique"], ["unique", "gate"]]) {
  assert.deepEqual(get(from).wires, [[get(to).id]]);
}
assert.deepEqual(get("test_out").links, [get("test_in").id]);
for (const key of ["offline", "cool", "light", "off"]) {
  const input = get(key);
  assert.ok(input.props.some(p => p.p === "test_mode" && p.v === "true" && p.vt === "bool"));
  assert.deepEqual(input.wires, [[get("test_out").id]]);
  const msg = Object.fromEntries(input.props.map(({ p, v, vt }) => [p, vt === "bool" ? v === "true" : input.payload]));
  assert.equal(await online.evaluate(msg), key !== "offline");
  if (key === "offline") continue;
  const run = () => call("unique", call("encode", structuredClone(msg)));
  const first = run();
  assert.equal(await gate.evaluate(first), "test");
  assert.equal(run(), null);
  call("dry", first);
  assert.deepEqual(flow.get("ac_test_result"), { simulated: true, dispatched: false, intent: input.payload });
  assert.equal(flow.has("ac_last"), false);
  call("clear", {});
  assert.equal(flow.get("ac_test_last"), undefined);
}
for (const payload of ["16", "31", "22.5", 22, {}, null, "on", "LIGHT", "22 "]) {
  assert.equal(call("encode", { payload }), null);
}
const commands = [...Array.from({ length: 14 }, (_, i) => String(17 + i)), "light", "off"];
const frames = new Set();
for (const payload of commands) {
  const { timings, modulation } = call("encode", { payload }).payload.ir_code_to_send;
  assert.equal(modulation, 38000);
  assert.equal(timings.length, 199);
  assert.deepEqual(timings.slice(0, 99), timings.slice(100));
  const bits = timings.slice(3, 99).filter((_, i) => !(i % 2)).map(t => Number(t < -1000)).join("");
  const bytes = bits.match(/.{8}/g).map(s => parseInt(s, 2));
  for (const i of [0, 2, 4]) assert.equal(bytes[i] ^ bytes[i + 1], 255);
  const hex = Buffer.from(bytes).toString("hex");
  const fixtures = { 17: "b24dbf4000ff", 18: "b24dbf4010ef", 22: "b24dbf40708f", light: "b54af50aa55a", off: "b24d7b84e01f" };
  if (fixtures[payload]) assert.equal(hex, fixtures[payload]);
  frames.add(hex);
}
assert.equal(frames.size, 16);
// The sixteen buttons stay as entities; the panels show only the thermostat, which speaks to this same input.
const buttons = Object.values(JSON.parse(read("../../scripts/raspberry-mcp/ha-lights/bedroom-ac.json")).components);
assert.deepEqual(buttons.map(b => b.payload_press).sort(), [...commands].sort());
buttons.forEach(b => assert.deepEqual([b.platform, b.command_topic, b.retain], ["button", get("request").topic, false]));
const thermostat = yaml.load(read("../../homeassistant/packages/ar_quarto_principal.yaml")).mqtt.climate[0];
for (const key of ["mode_command_topic", "temperature_command_topic", "mode_state_topic", "temperature_state_topic"]) {
  assert.equal(thermostat[key], get("request").topic);
}
assert.equal(thermostat.retain, false);
for (const lang of ["", "en/"]) {
  const text = read("../../homeassistant/dashboards/" + lang + "casa.yaml");
  assert.match(text, /entity: climate\.ar_condicionado_quarto_principal\n/);
  assert.doesNotMatch(text, /button\.ar_condicionado_quarto_principal/);
  // The thermostat has no command for the light of the unit, so that one alone is published by the panel.
  const sent = [...text.matchAll(/perform_action: mqtt\.publish\n +data:\n +topic: (\S+)\n +payload: "?(\w+)"?\n +retain: (\S+)\n/g)].map(m => m.slice(1));
  assert.deepEqual(sent, [[get("request").topic, "light", "false"]]);
}
console.log("Bedroom AC: 16 IR frames, buttons, thermostat, both dashboards, availability, dedupe and dry-run OK");
