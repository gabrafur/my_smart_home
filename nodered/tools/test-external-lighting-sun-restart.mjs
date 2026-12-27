#!/usr/bin/env node
// Replays sun.sun events through the installed server-state-changed controller,
// using the versioned sunset and sunrise nodes and the function that follows them. No device or service is called.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Controller = require("../node_modules/node-red-contrib-home-assistant-websocket/dist/nodes/events-state/EventsStateController.js").default;
const flowsPath = process.argv[2] ?? new URL("../flows.json", import.meta.url);
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));

const SUNSET = "24743bc9f254d1c1";
const SUNRISE = "external_visual_sunrise";
const node = (id) => {
  const found = flows.find((item) => item.id === id);
  assert.ok(found, `Nó ausente: ${id}`);
  return found;
};
const transition = node("external_visual_sun_transition");
assert.deepEqual(transition.wires, [["external_visual_sunset_out"], ["external_visual_sunrise_out"]]);
const run = new Function("msg", "flow", transition.func);
const DAY = "above_horizon", NIGHT = "below_horizon";
const state = (value) => value === null ? null
  : { entity_id: "sun.sun", state: value, last_changed: "2026-01-01T00:00:00.000Z" };

// Each session starts with the empty memory of a freshly started Node-RED.
function session() {
  const memory = new Map(), commands = [], noop = () => {};
  const flow = { get: (key, store) => { assert.equal(store, "memoryOnly"); return memory.get(key); },
    set: (key, value, store) => { assert.equal(store, "memoryOnly"); memory.set(key, value); } };
  const homeAssistant = { isHomeAssistantRunning: true };
  const controllers = [SUNSET, SUNRISE].map((id) => {
    const config = node(id);
    assert.equal(config.outputInitially, true, `${id} não relê o sol na reconexão`);
    assert.deepEqual(config.wires, [["external_visual_sun_transition"], []]);
    const controller = new Controller({
      node: { config, on: noop, emit: noop, debug: noop, send: ([matched]) => {
        if (!matched) return;
        const output = run(matched, flow);
        if (output?.[0]) commands.push("liga");
        if (output?.[1]) commands.push("desliga");
      } },
      homeAssistant,
      comparatorService: { getComparatorResult: async (operator, expected, actual) => {
        assert.equal(operator, "is");
        return expected === actual;
      } },
      transformState: {}, typedInputService: { getValue: async (value) => value },
      status: { setText: noop, setSuccess: noop, setFailed: noop },
    });
    controller.setCustomOutputs = async (properties, message, { eventData }) => {
      for (const item of properties) {
        assert.equal(item.valueType, "eventData");
        message[item.property] = eventData;
      }
    };
    return controller;
  });
  const deliver = async (before, after, initial = false) => {
    for (const controller of controllers) {
      await controller.onHaEventsStateChanged({ entity_id: "sun.sun", event_type: "state_changed",
        event: { entity_id: "sun.sun", old_state: state(before), new_state: state(after) } }, initial);
    }
  };
  return { commands, event: deliver, connected: (value) => deliver(value, value, true),
    running: (value) => { homeAssistant.isHomeAssistantRunning = value; } };
}

const restart = (sun) => async (house) => {
  house.running(false);
  await house.event(null, sun);
  house.running(true);
  await house.connected(sun);
};
const connected = (sun) => (house) => house.connected(sun);
const event = (before, after) => (house) => house.event(before, after);
const cases = [
  ["pôr do sol real liga", [connected(DAY), event(DAY, NIGHT)], ["liga"]],
  ["amanhecer real desliga", [connected(NIGHT), event(NIGHT, DAY)], ["desliga"]],
  ["pôr do sol logo após o boot, sem leitura inicial, liga", [event(DAY, NIGHT)], ["liga"]],
  ["HA reiniciado de noite não liga", [connected(NIGHT), restart(NIGHT)], []],
  ["HA reiniciado de dia não desliga", [connected(DAY), restart(DAY)], []],
  ["pôr do sol durante o reinício do HA liga uma vez", [connected(DAY), restart(NIGHT), restart(NIGHT)], ["liga"]],
  ["amanhecer durante o reinício do HA desliga uma vez", [connected(NIGHT), restart(DAY), restart(DAY)], ["desliga"]],
  ["HA reiniciado depois do pôr do sol não repete", [connected(DAY), event(DAY, NIGHT), restart(NIGHT)], ["liga"]],
  ["Node-RED iniciado de noite não liga", [connected(NIGHT)], []],
  ["Node-RED iniciado de dia não desliga", [connected(DAY)], []],
  ...["unknown", "unavailable", null].flatMap((lost) => [
    [`volta de ${lost} à noite não liga`, [connected(NIGHT), event(NIGHT, lost), event(lost, NIGHT)], []],
    [`volta de ${lost} de dia não desliga`, [connected(DAY), event(DAY, lost), event(lost, DAY)], []],
    [`pôr do sol durante ${lost} liga`, [connected(DAY), event(DAY, lost), event(lost, NIGHT)], ["liga"]],
    [`amanhecer durante ${lost} desliga`, [connected(NIGHT), event(NIGHT, lost), event(lost, DAY)], ["desliga"]],
  ]),
  ["atualização sem mudança não comanda", [connected(NIGHT), event(NIGHT, NIGHT)], []],
];
const failures = [];
for (const [name, steps, expected] of cases) {
  const house = session();
  for (const step of steps) await step(house);
  try { assert.deepEqual(house.commands, expected); }
  catch { failures.push(`${name}: esperado [${expected}], obtido [${house.commands}]`); }
}
assert.deepEqual(failures, []);
console.log(`external lighting sun restart: ${cases.length} cenários aprovados`);
