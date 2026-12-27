#!/usr/bin/env node
// Replays sun.sun events through the installed Home Assistant connection and server-state-changed listeners,
// using the versioned sunset and sunrise nodes and the function that follows them. No device or service is called.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HA = "../node_modules/node-red-contrib-home-assistant-websocket/dist/";
const Controller = require(HA + "nodes/events-state/EventsStateController.js").default;
const { startListeners } = require(HA + "nodes/events-state/events.js");
const Websocket = require(HA + "homeAssistant/Websocket.js").default;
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
const settle = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(setImmediate); };

// Each session starts with the empty memory of a freshly started Node-RED. The connection, the listeners and the
// controllers are the installed ones; only the network and the node output are replaced.
function session() {
  const memory = new Map(), commands = [], bus = new EventEmitter(), noop = () => {};
  const flow = { get: (key, store) => { assert.equal(store, "memoryOnly"); return memory.get(key); },
    set: (key, value, store) => { assert.equal(store, "memoryOnly"); memory.set(key, value); } };
  const websocket = new Websocket({ heartbeatInterval: 0 }, bus);
  const homeAssistant = { websocket, get isHomeAssistantRunning() { return websocket.isHomeAssistantRunning; } };
  for (const id of [SUNSET, SUNRISE]) {
    const config = node(id);
    assert.deepEqual(config.wires, [["external_visual_sun_transition"], []]);
    const target = { config, on: noop, emit: noop, debug: noop, error: (error) => { throw error; },
      send: ([matched]) => {
        if (!matched) return;
        const output = run(matched, flow);
        if (output?.[0]) commands.push("liga");
        if (output?.[1]) commands.push("desliga");
      } };
    const status = { setText: noop, setSuccess: noop, setFailed: noop, setError: noop };
    const controller = new Controller({ node: target, homeAssistant, status,
      comparatorService: { getComparatorResult: async (operator, expected, actual) => {
        assert.equal(operator, "is");
        return expected === actual;
      } },
      transformState: {}, typedInputService: { getValue: async (value) => value } });
    controller.setCustomOutputs = async (properties, message, { eventData }) => {
      for (const item of properties) {
        assert.equal(item.valueType, "eventData");
        message[item.property] = eventData;
      }
    };
    startListeners(bus, controller, homeAssistant, target, status);
  }
  let sun = null;
  const event = async (before, after) => {
    sun = after;
    websocket.onClientEvents({ event_type: "state_changed",
      data: { entity_id: "sun.sun", old_state: state(before), new_state: state(after) } });
    await settle();
  };
  const opened = () => { websocket.onClientOpen(); websocket.states = {}; };
  const running = async () => {
    websocket.isHomeAssistantRunning = true;
    bus.emit("ha_client:services_loaded");
    bus.emit("ha_client:running");
    await settle();
  };
  return { commands, event, update: () => event(sun, sun),
    // Node-RED starts with Home Assistant already up.
    connected: async (value) => { opened(); sun = value; websocket.states = value ? { "sun.sun": state(value) } : {}; await running(); },
    // Home Assistant restarts: the sun reappears before the system is running, and that event is dropped.
    restart: async (value) => { opened(); await event(null, value); await running(); } };
}

const restart = (sun) => async (house) => {
  await house.restart(sun);
  await house.update();
  await house.update();
};
const connected = (sun) => (house) => house.connected(sun);
const event = (before, after) => (house) => house.event(before, after);
const cases = [
  ["pôr do sol real liga", [connected(DAY), event(DAY, NIGHT)], ["liga"]],
  ["amanhecer real desliga", [connected(NIGHT), event(NIGHT, DAY)], ["desliga"]],
  ["pôr do sol logo após o boot, sem leitura inicial, liga", [connected(null), event(DAY, NIGHT)], ["liga"]],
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
