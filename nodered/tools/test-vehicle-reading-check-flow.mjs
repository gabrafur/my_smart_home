#!/usr/bin/env node
// Replays the leituras_carro tab without Home Assistant, MQTT or pushes.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { installVehicleReadingCheck, POLICY_DEFAULTS } from "./install-vehicle-reading-check-flow.mjs";

const flows = JSON.parse(fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"));
const prefix = "vehicle_reading_";
const byId = new Map(flows.map((node) => [node.id, node]));
const get = (key) => {
  const node = byId.get(prefix + key);
  assert.ok(node, "missing node " + key);
  return node;
};
assert.deepEqual(installVehicleReadingCheck(flows), flows, "generator is idempotent and keeps observer coverage");

// Structure: one report per refresh, effect boundary, visible policy, budgets.
assert.deepEqual(get("changes").entities.entity, [
  "sensor.garagem_vehicle_primary_odometer", "sensor.vehicle_primary_fuel_level",
  "sensor.garagem_vehicle_primary_total_driving_range", "sensor.vehicle_primary_last_updated_at"]);
assert.equal(get("changes").outputInitially, true, "a restart re-checks at once");
assert.deepEqual(get("changes").wires, [[prefix + "settle"]]);
assert.equal(get("settle").extend, true, "the 5 s wait restarts on each entity of the same refresh");
assert.equal(get("settle").op2type, "payl");
assert.equal(get("policy_apply").once, true);
assert.deepEqual(JSON.parse(get("policy_apply").props[0].v), POLICY_DEFAULTS);
assert.deepEqual(get("effect_gate").rules, [{ t: "false" }, { t: "true" }]);
assert.deepEqual(get("effect_gate").wires, [[prefix + "publish"], [prefix + "dry_run"]]);
assert.equal(get("mqtt").retain, "true");
assert.ok(flows.some((node) => node.id === "global_observer_coverage__vehicle_reading_tab__catch"));
const policyFile = JSON.parse(fs.readFileSync(new URL("./manual-test-policy.json", import.meta.url), "utf8"));
assert.deepEqual(policyFile.tabs.vehicle_reading_tab.dry_run_terminal_ids, [prefix + "dry_run"]);
for (const node of flows.filter((candidate) => candidate.z === "vehicle_reading_tab" && candidate.type === "function")) {
  assert.ok(node.func.length <= 8000, "function budget " + node.id);
  assert.doesNotMatch(node.func, /\bstructuredClone\b|\brequire\(/, "Function sandbox globals only in " + node.id);
  assert.doesNotMatch(node.func, /api-call-service|callService|notify\./, "no direct effect in " + node.id);
}

// Runtime harness: persistent context survives a "restart"; memory does not.
let values = new Map();
const flow = {
  get: (key, store = "memory") => structuredClone(values.get(`${store}:${key}`)),
  set: (key, value, store = "memory") => values.set(`${store}:${key}`, structuredClone(value)),
};
const restart = () => {
  values = new Map([...values].filter(([key]) => key.startsWith("persistent:")));
};
let clock = Date.parse("2026-12-17T22:00:00Z");
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
// Same globals as the Node-RED Function sandbox: no structuredClone or other Node APIs.
const run = (key, msg) => vm.runInNewContext(`(function(){${get(key).func}\n})()`, {
  msg, flow, env: { get: () => undefined }, Date: Clock, node: { status() {}, warn() {} },
});

run("policy_store", { payload: POLICY_DEFAULTS });
assert.equal(flow.get("vehicle_reading_policy_v1", "persistent").confirm_reports, 3);
run("policy_store", { payload: { ...POLICY_DEFAULTS, confirm_reports: 1 } });
assert.equal(flow.get("vehicle_reading_policy_v1", "persistent").confirm_reports, 3, "rejected value keeps the last");
run("policy_store", { payload: { ...POLICY_DEFAULTS, min_km_per_liter: 10, max_km_per_liter: 10 } });
assert.equal(flow.get("vehicle_reading_policy_v1", "persistent").min_km_per_liter, 3, "band must stay open");

// TESTE path through the visible injects, on its own memory-only state.
const testRun = (inject) => {
  const props = Object.fromEntries(get(inject).props.map(({ p, v, vt }) =>
    [p, vt === "num" ? Number(v) : vt === "bool" ? v === "true" : v]));
  const reading = run("test_reading", props);
  const checked = reading && run("check", reading);
  if (!checked) return null;
  assert.equal(checked.payload.test_mode, true);
  assert.equal(run("publish", checked), null, "TESTE never reaches MQTT");
  run("dry_run", checked);
  return checked.payload;
};
testRun("test_reset");
let out = testRun("test_base");
assert.deepEqual([out.status, out.fuel_level, out.driving_range, out.odometer], ["ok", 37, 170, 52955]);
out = testRun("test_glitch");
assert.deepEqual([out.status, out.fuel_level, out.driving_range], ["holding", 37, 170], "0% parked is held");
assert.equal(out.held.fuel.reason, "fuel_drop_without_distance");
assert.equal(out.held.range.reason, "range_out_of_band");
out = testRun("test_back");
assert.deepEqual([out.status, out.fuel_level, out.held_fields], ["ok", 37, "none"]);
out = testRun("test_driven");
assert.deepEqual([out.status, out.fuel_level, out.driving_range], ["ok", 33, 150], "real use is accepted");
out = testRun("test_refill");
assert.deepEqual([out.status, out.fuel_level, out.driving_range], ["ok", 100, 470], "refill with matching range at once");
out = testRun("test_jump");
assert.deepEqual([out.status, out.odometer, out.held.odometer.reason], ["holding", 52986, "odometer_jump"]);
out = testRun("test_jump_again");
assert.equal(out.status, "holding", "two reports in 30 min are not enough");
out = testRun("test_jump_confirmed");
assert.deepEqual([out.status, out.odometer, out.results.odometer], ["ok", 53886, "confirmed"]);
assert.equal(flow.get("vehicle_reading_test_last_dry_run", "memoryOnly").dispatched, false);
assert.equal(flow.get("vehicle_reading_state_v1", "persistent"), undefined, "TESTE never touches production state");

// Production replay of 17/12/2026 with Home Assistant shaped values (strings, ISO times).
const report = (iso, odometer, fuel, range, extra = {}) => {
  clock = Date.parse(iso) + 10_000;
  const msg = run("check", { test_mode: false, reading_raw: {
    odometer: String(odometer), fuel: String(fuel), range: String(range), reported_at: iso }, ...extra });
  return msg.payload;
};
out = report("2026-12-17T21:59:26+00:00", 52954.898, 37, 170);
assert.equal(out.status, "ok");
out = report("2026-12-17T22:02:55+00:00", 52954.898, 0, 0);
assert.deepEqual([out.status, out.fuel_level, out.driving_range], ["holding", 37, 170]);
out = report("2026-12-17T22:05:30+00:00", 52954.898, 0, 0);
assert.deepEqual([out.fuel_level, out.held.fuel.reports], [37, 2], "the provider repeated the glitch once");
restart();
out = report("2026-12-17T22:18:41+00:00", 52954.898, 37, 170);
assert.deepEqual([out.status, out.fuel_level, out.driving_range], ["ok", 37, 170], "held value survives a restart");
const published = run("publish", { payload: out });
assert.equal(published[0].length, 6, "five discovery configs and the state");
assert.ok(published[0].every((message) => message.retain === true));
const config = JSON.parse(published[0][0].payload);
assert.equal(config.default_entity_id, "sensor.vehicle_primary_fuel_level_checked");
assert.equal(run("publish", { payload: out })[0].length, 1, "discovery once per start");

// Small cloud drops of the odometer keep the highest reading; real trips pass.
out = report("2026-12-17T23:35:03+00:00", 52953.7, 36, 168);
assert.deepEqual([out.status, out.odometer, out.fuel_level], ["ok", 52954.9, 36]);
out = report("2026-12-18T03:00:00+00:00", 53260, 12, 50);
assert.deepEqual([out.status, out.odometer, out.fuel_level], ["ok", 53260, 12], "300 km in 3.5 h with fuel to match");
// Provider range alone contradicts the fuel: only the range is held.
out = report("2026-12-18T03:20:00+00:00", 53262, 12, 0);
assert.deepEqual([out.status, out.fuel_level, out.driving_range, out.held_fields], ["holding", 12, 50, "range"]);
// A decrease confirmed over time is accepted (for example, a replaced instrument cluster).
for (const [iso, done] of [["2026-12-18T04:00:00+00:00", false], ["2026-12-18T04:30:00+00:00", false],
  ["2026-12-18T05:00:00+00:00", true]]) {
  out = report(iso, 100, 12, 50);
  assert.equal(out.odometer === 100, done, iso);
}
// The owner can accept the current readings at once.
out = report("2026-12-18T05:10:00+00:00", 100, 60, 0, { reading_event: "accept_current" });
assert.deepEqual([out.status, out.fuel_level, out.driving_range], ["ok", 60, 0]);

console.log("vehicle reading check flow: structure, TESTE replay, 17/12 glitch, restart, trips and confirmation ok");
