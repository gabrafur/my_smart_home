#!/usr/bin/env node
// Replays sun.sun events through the installed server-state-changed controller,
// using the versioned sunset and sunrise nodes. No device or service is called.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Controller = require("../node_modules/node-red-contrib-home-assistant-websocket/dist/nodes/events-state/EventsStateController.js").default;
const flowsPath = process.argv[2] ?? new URL("../flows.json", import.meta.url);
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));

const SUNSET = "24743bc9f254d1c1";
const SUNRISE = "external_visual_sunrise";
const state = (value) => value === null ? null
  : { entity_id: "sun.sun", state: value, last_changed: "2026-01-01T00:00:00.000Z" };

async function commands(id, before, after) {
  const config = flows.find((node) => node.id === id);
  assert.ok(config, `Nó ausente: ${id}`);
  const sent = [];
  const noop = () => {};
  const controller = new Controller({
    node: { config, send: (output) => sent.push(output), on: noop, emit: noop, debug: noop },
    homeAssistant: { isHomeAssistantRunning: true },
    comparatorService: { getComparatorResult: async (operator, expected, actual) => {
      assert.equal(operator, "is");
      return expected === actual;
    } },
    transformState: {}, typedInputService: { getValue: async (value) => value },
    status: { setText: noop, setSuccess: noop, setFailed: noop },
  });
  controller.setCustomOutputs = async () => {};
  await controller.onHaEventsStateChanged({ entity_id: "sun.sun", event_type: "state_changed",
    event: { entity_id: "sun.sun", old_state: state(before), new_state: state(after) } });
  return sent.filter((output) => Array.isArray(output) && output[0]).length;
}

const cases = [
  ["pôr do sol real liga", SUNSET, "above_horizon", "below_horizon", 1],
  ["amanhecer real desliga", SUNRISE, "below_horizon", "above_horizon", 1],
  ["HA reiniciado de noite não liga", SUNSET, null, "below_horizon", 0],
  ["HA reiniciado de dia não desliga", SUNRISE, null, "above_horizon", 0],
  ["volta de unknown à noite não liga", SUNSET, "unknown", "below_horizon", 0],
  ["volta de unavailable à noite não liga", SUNSET, "unavailable", "below_horizon", 0],
  ["volta de unknown de dia não desliga", SUNRISE, "unknown", "above_horizon", 0],
  ["volta de unavailable de dia não desliga", SUNRISE, "unavailable", "above_horizon", 0],
  ["atualização sem mudança não liga", SUNSET, "below_horizon", "below_horizon", 0],
  ["amanhecer não liga", SUNSET, "below_horizon", "above_horizon", 0],
];
const failures = [];
for (const [name, id, before, after, expected] of cases) {
  const actual = await commands(id, before, after);
  if (actual !== expected) failures.push(`${name}: esperado ${expected}, obtido ${actual}`);
}
assert.deepEqual(failures, []);
console.log(`external lighting sun restart: ${cases.length} cenários aprovados`);
