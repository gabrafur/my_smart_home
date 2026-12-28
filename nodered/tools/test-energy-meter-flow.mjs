#!/usr/bin/env node
// Replays the medidor_energia tab without Home Assistant, MQTT or pushes.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { installEnergyMeter, ENTITIES, POLICY_DEFAULTS } from "./install-energy-meter-flow.mjs";

const flows = JSON.parse(fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"));
const prefix = "energy_meter_";
const byId = new Map(flows.map((node) => [node.id, node]));
const get = (key) => byId.get(prefix + key) ?? assert.fail("missing node " + key);
assert.deepEqual(installEnergyMeter(flows), flows, "generator is idempotent and keeps observer coverage");
assert.ok(byId.has("global_observer_coverage__energy_meter_tab__catch"));
assert.deepEqual(get("effect_gate").wires, [[prefix + "publish", prefix + "alert"], [prefix + "dry_run"]]);
assert.ok(byId.get("global_observer_alert_to_dispatch_in").links.includes(prefix + "alert_out"));
assert.equal(get("counter").path, "/api/states/" + ENTITIES.energy);
assert.equal(get("counter").method, "get");
assert.deepEqual(get("tick").wires, [[prefix + "counter"]]);
assert.deepEqual(get("counter").wires, [[prefix + "entities"]]);
assert.equal(get("counter").outputProperties[0].property, "meter_live");
assert.match(get("extract").rules[0].to, /"energy": meter_live.state/);
for (const entity of [ENTITIES.power, ENTITIES.frequency]) assert.ok(get("entities").rules[0].value.includes(entity));

let values = new Map();
const flow = {
  get: (key, store = "memory") => structuredClone(values.get(`${store}:${key}`)),
  set: (key, value, store = "memory") => values.set(`${store}:${key}`, structuredClone(value)),
};
const restart = () => { values = new Map([...values].filter(([key]) => key.startsWith("persistent:"))); };
let clock = 0;
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const run = (key, msg) => vm.runInNewContext(`(function(){${get(key).func}\n})()`, {
  msg, flow, env: { get: () => undefined }, Date: Clock, node: { status() {}, warn() {} },
});
const plain = (value) => JSON.parse(JSON.stringify(value));

run("policy_store", { payload: POLICY_DEFAULTS });
run("policy_store", { payload: { ...POLICY_DEFAULTS, frozen_min: 5 } });
run("policy_store", { payload: { ...POLICY_DEFAULTS, max_gap_min: 90, frozen_min: 60 } });
assert.deepEqual(plain(flow.get("energy_meter_policy_v1", "persistent")), POLICY_DEFAULTS, "rejected values keep the last");

// TESTE path through the visible injects.
const testRun = (inject) => {
  const props = Object.fromEntries(get(inject).props.map(({ p, v, vt }) =>
    [p, vt === "num" ? Number(v) : vt === "bool" ? v === "true" : v]));
  const checked = run("check", run("test_reading", props));
  if (!checked) return null;
  assert.equal(run("publish", checked), null, "TESTE never reaches MQTT");
  assert.equal(run("alert", checked), null, "TESTE never reaches the observer");
  run("dry_run", checked);
  assert.equal(flow.get("energy_meter_test_last_dry_run", "memoryOnly").dispatched, false);
  return checked.payload;
};
testRun("test_reset");
let out = testRun("test_base");
assert.deepEqual([out.status, out.average_power_kw, out.power_channel], ["ok", null, "unknown"], "one sample gives no average");
out = testRun("test_normal");
assert.deepEqual([out.average_power_kw, out.power_channel], [1.2, "no_data"], "zero power is not a reading while the counter advances");
out = testRun("test_frozen");
assert.deepEqual([out.status, out.average_power_kw, out.transition], ["frozen", null, "open"]);
assert.equal(testRun("test_frozen_again").transition, null, "one alert per incident");
out = testRun("test_back");
assert.deepEqual([out.status, out.transition, out.average_power_kw, out.discontinuity.kind], ["ok", "close", null, "gap"]);
out = testRun("test_offline");
assert.deepEqual([out.status, out.energy_kwh, out.average_power_kw, out.transition], ["offline", null, null, null]);
out = testRun("test_counter_reset");
assert.deepEqual([out.status, out.average_power_kw, out.discontinuity.kind], ["ok", null, "counter_reset"]);
assert.equal(testRun("test_ha_lost").transition, null);
out = testRun("test_ha_back");
assert.deepEqual([out.status, out.transition], ["late", null], "the count starts again when Home Assistant is back");
assert.equal(flow.get("energy_meter_state_v1", "persistent"), undefined, "TESTE never touches production state");

// Replay with fictional values: a meter silent for three weeks comes back with a large jump.
const firstReport = "2026-02-10T13:10:00.000Z";
let live = false;
const read = (iso, energy, changed = iso, power = "0.0") => {
  clock = Date.parse(iso);
  return run("check", { test_mode: false, meter_started: clock, meter_live: live ? {entity_id: ENTITIES.energy, state: energy} : undefined, meter_raw: { energy, power, frequency: "60.0", energy_changed_at: changed } });
};

assert.equal(watchWithoutLink(), null);
function watchWithoutLink() {
  let value;
  for (let i=0;i<=40;i++) value=read(new Date(i*300000).toISOString(), "100");
  assert.equal(value.payload.status,"offline");
  assert.deepEqual(flow.get("energy_meter_state_v1", "persistent").samples, []);
  return value.payload.transition;
}
live = true;
read("2026-02-10T10:10:00-03:00", "200.40");
// One reading every 5 min, as in production.
const watch = (iso, minutes, energy) => {
  let result;
  for (let minute = 5; minute <= minutes; minute += 5) result = read(new Date(Date.parse(iso) + minute * 60000).toISOString(), energy);
  return result;
};
let msg = read("2026-02-10T10:20:00-03:00", "unavailable");
assert.equal(msg.payload.status, "offline");
assert.equal(run("alert", msg), null, "monitoramento_tuya owns the offline alert");
restart();
live = true;
// The same old value after a restart is not a new report.
msg = read("2026-03-03T06:00:00-03:00", "200.40", "2026-03-03T05:59:55-03:00");
assert.deepEqual([msg.payload.status, msg.payload.transition], ["late", null], "an old cached value alone opens nothing");
watch("2026-03-03T06:00:00-03:00", 60, "200.40");
read("2026-03-03T07:05:00-03:00", "unavailable");
msg = watch("2026-03-03T07:05:00-03:00", 180, "200.40");
assert.deepEqual([msg.payload.status, msg.payload.transition], ["late", null], "time offline does not count as connected");
read("2026-03-03T10:10:00-03:00", "200.40");
msg = read("2026-03-03T10:15:00-03:00", "200.40");
assert.deepEqual([msg.payload.status, msg.payload.transition], ["frozen", "open"]);
assert.equal(msg.payload.last_report_at, firstReport);
const opened = run("alert", msg);
assert.equal(opened.payload.mobile_notification, true);
assert.equal(opened.observer_alert.audience, "owner");
assert.match(opened.observer_alert.message, /10\/02\/2026.*O que fazer:/);
assert.match(opened.observer_alert.translations.en.message, /What to do:/);
restart();
live = true;
msg = read("2026-03-03T10:20:00-03:00", "200.40");
assert.deepEqual([msg.payload.status, msg.payload.transition], ["frozen", null], "a restart neither closes nor repeats the alert");
msg = read("2026-03-03T10:25:00-03:00", "0.2");
assert.deepEqual([msg.payload.discontinuity.kind, msg.payload.transition], ["counter_reset", null], "a reset is not an advance");
msg = watch("2026-03-03T10:25:00-03:00", 240, "0.2");
assert.deepEqual([msg.payload.status, msg.payload.transition], ["frozen", null], "still the same incident");
const before = new Map(values);
msg = read("2026-03-03T14:30:00-03:00", "50000");
assert.deepEqual([msg.payload.discontinuity.kind, msg.payload.transition], ["jump", null], "an impossible rise after a gap is a jump");
values = before;
msg = read("2026-03-03T14:30:00-03:00", "200.20");
assert.deepEqual([msg.payload.average_power_kw, msg.payload.discontinuity.kind], [null, "gap"], "200 kWh never become a power peak");
assert.equal(run("alert", msg).payload.persistent_notification_operation, "dismiss");
assert.doesNotMatch(opened.observer_alert.message, /conectado/, "a number in the cache does not prove a connection");
msg = read("2026-03-03T14:45:00-03:00", "200.39");
msg = read("2026-03-03T15:00:00-03:00", "200.59");
assert.deepEqual([msg.payload.average_power_kw, msg.payload.average_span_min, msg.payload.power_channel], [0.78, 30, "no_data"]);
msg = read("2026-03-03T15:00:30-03:00", "200.60");
assert.equal(msg.payload.average_power_kw, 0.79, "the exact interval is used, not the rounded one");
msg = read("2026-03-03T15:04:00-03:00", "1500");
assert.equal(msg.payload.discontinuity.kind, "jump");
msg = read("2026-03-03T15:19:00-03:00", "1500.3", undefined, "1.25");
assert.deepEqual([msg.payload.power_channel, msg.payload.raw_power_kw], ["ok", 1.25], "a real power value is recognised");
const published = run("publish", msg);
assert.equal(published[0].length, 5, "four discovery configs and the state");
assert.deepEqual(plain(published[0].map(({ retain }) => retain)), [true, true, true, true, false], "an old state is never replayed");
assert.equal(get("mqtt").retain, "");
assert.equal(JSON.parse(published[0][0].payload).default_entity_id, "sensor.house_energy_meter_average_power");
assert.equal(JSON.parse(published[0][0].payload).expire_after, 1800, "sensors expire when the tab stops");
assert.equal(run("publish", msg)[0].length, 1, "discovery once per start");

// Home Assistant away: the cache keeps a number, so only the link state stops the count.
assert.deepEqual(get("link_status").scope, [prefix + "link_events"]);
assert.deepEqual([get("link_events").wires, get("link_status").wires], [[[prefix + "link_store"]], [[prefix + "link_store"]]]);
const status = (text) => run("link_store", { status: { text } });
const saved = new Map(values);
watch("2026-03-03T15:19:00-03:00", 170, "1500.3");
status("home-assistant.status.connected");
msg = watch("2026-03-03T18:09:00-03:00", 15, "1500.3");
assert.equal(msg.payload.transition, "open", "control: connected all the time, the alert opens");
status("home-assistant.status.disconnected");
live = false;
const prior = flow.get("energy_meter_state_v1", "persistent");
const inFlight = run("check", {test_mode:false, meter_started:clock-1,
  meter_live:{entity_id:ENTITIES.energy}, meter_raw:{energy:"1500.4"}});
assert.equal(inFlight.payload.transition,null);
for (const phase of ["connecting","connected","running"]) {
  status("home-assistant.status."+phase);
  const cached = read("2026-03-03T18:29:00-03:00", "1500.4");
  assert.deepEqual([cached.payload.energy_kwh,cached.payload.transition],[null,null]);
  assert.deepEqual(flow.get("energy_meter_state_v1", "persistent"),prior);
}
live = true;
assert.equal(read("2026-03-03T18:34:00-03:00","1500.4").payload.transition,"close");
values = new Map(saved);
watch("2026-03-03T15:19:00-03:00", 60, "1500.3");
status("home-assistant.status.disconnected");
live = false;
msg = watch("2026-03-03T16:19:00-03:00", 300, "1500.3");
assert.deepEqual([msg.payload.status, msg.payload.transition], ["offline", null], "a long outage does not blame the meter");
status("home-assistant.status.connected");
live = true; // No state-change event. A fresh REST response still proves the frozen counter.
msg = watch("2026-03-03T21:19:00-03:00", 180, "1500.3");
assert.equal(msg.payload.transition, null);
msg = watch("2026-03-04T00:19:00-03:00", 10, "1500.3");
assert.equal(msg.payload.transition, "open", "after a full count connected the alert still opens");
values = new Map(saved);
watch("2026-03-03T15:19:00-03:00", 175, "1500.3");
status("disconnected");
run("link_store", { payload: "1500.3" });
msg = watch("2026-03-03T18:14:00-03:00", 60, "1500.3");
assert.equal(msg.payload.transition, null, "a drop between two readings also restarts the count");
values = saved;
clock = Date.parse("2026-03-03T15:19:00-03:00");

// A jump during an open incident.
values.set("persistent:energy_meter_state_v1", { ...values.get("persistent:energy_meter_state_v1"), incident: { since: clock } });
msg = read("2026-03-03T15:24:00-03:00", "1900");
assert.deepEqual([msg.payload.discontinuity.kind, msg.payload.transition], ["jump", null], "a jump is a new reference, not a recovery");
msg = read("2026-03-03T15:29:00-03:00", "1900.1");
assert.equal(msg.payload.transition, "close", "a valid advance closes");

console.log("energy meter flow: structure, TESTE replay, long silence and jump, restart and alert ok");
