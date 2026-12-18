#!/usr/bin/env node
// Replays the quilometragem_carro tab without Home Assistant, MQTT or pushes.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { installVehicleMileage, POLICY_DEFAULTS } from "./install-vehicle-mileage-flow.mjs";
// Brasília midnight of a synthetic day, as the producer writes it (UTC-3).
const brtMidnight = (day) => `${day}T03:00:00.000Z`;

const flows = JSON.parse(fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"));
const prefix = "vehicle_mileage_";
const byId = new Map(flows.map((node) => [node.id, node]));
const get = (key) => {
  const node = byId.get(prefix + key);
  assert.ok(node, "missing node " + key);
  return node;
};
assert.deepEqual(installVehicleMileage(flows), flows, "generator is idempotent and keeps observer coverage");

// Structure: sources, recorder reads, scoped failure, effect boundary, observer route.
const ODOMETER = "sensor.garagem_vehicle_primary_odometer";
const REPORTED = "sensor.vehicle_primary_last_updated_at";
assert.deepEqual(get("changes").entities.entity, ["sensor.vehicle_primary_odometer_checked", REPORTED],
  "live readings come from the coherence gate");
assert.equal(get("changes").outputInitially, true, "a restart recomputes at once");
assert.equal(get("tick").crontab, "*/15 * * * *");
assert.equal(get("policy_apply").once, true);
assert.deepEqual(JSON.parse(get("policy_apply").props[0].v), POLICY_DEFAULTS);
for (const key of ["stats_daily", "stats_hourly"]) {
  const node = get(key);
  assert.equal(node.type, "ha-api");
  assert.equal(node.protocol, "websocket");
  assert.equal(node.dataType, "jsonata");
}
assert.deepEqual(get("stats_catch").scope, [prefix + "stats_daily", prefix + "stats_hourly"]);
assert.deepEqual(get("stats_catch").wires, [[prefix + "store"]]);
assert.deepEqual(get("effect_gate").rules, [{ t: "false" }, { t: "true" }]);
assert.deepEqual(get("effect_gate").wires, [[prefix + "publish"], [prefix + "dry_run"]]);
assert.equal(get("mqtt").retain, "true");
assert.deepEqual(get("alert_out").links, ["global_observer_alert_to_dispatch_in"]);
assert.ok(byId.get("global_observer_alert_to_dispatch_in").links.includes(prefix + "alert_out"));
assert.ok(flows.some((node) => node.id === "global_observer_coverage__vehicle_mileage_tab__catch"));
const policy = JSON.parse(fs.readFileSync(new URL("./manual-test-policy.json", import.meta.url), "utf8"));
assert.deepEqual(policy.tabs.vehicle_mileage_tab.dry_run_terminal_ids, [prefix + "dry_run"]);
for (const node of flows.filter((candidate) => candidate.z === "vehicle_mileage_tab" && candidate.type === "function")) {
  assert.ok(node.func.length <= 8000, "function budget " + node.id);
  assert.doesNotMatch(node.func, /\bstructuredClone\b|\brequire\(/, "Function sandbox globals only in " + node.id);
  assert.doesNotMatch(node.func, /api-call-service|callService|notify\./, "no direct effect in " + node.id);
}
// Runtime harness: shared stores survive a "restart"; memory can be dropped.
let values = new Map();
const flow = {
  get: (key, store = "memory") => structuredClone(values.get(`${store}:${key}`)),
  set: (key, value, store = "memory") => values.set(`${store}:${key}`, structuredClone(value)),
};
const restart = () => {
  values = new Map([...values].filter(([key]) => key.startsWith("persistent:")));
};
let clock = Date.parse("2026-08-17T18:00:00Z");
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const env = { get: (key) => ({ TZ: "America/Sao_Paulo", ODOMETER_STATISTIC: ODOMETER })[key] };
const status = [];
// Same globals as the Node-RED Function sandbox: no structuredClone or other Node APIs.
const run = (key, msg) => vm.runInNewContext(`(function(){${get(key).func}\n})()`, {
  msg, flow, env, Date: Clock, node: { status: (s) => status.push(s), warn() {} },
});
const tz = (iso) => Date.parse(iso + "-03:00");

// Policy: invalid values are rejected without replacing the last valid one.
run("policy_store", { payload: POLICY_DEFAULTS });
assert.equal(flow.get("vehicle_mileage_policy_v1", "persistent").stale_hours, 24);
run("policy_store", { payload: { ...POLICY_DEFAULTS, stale_hours: 2 } });
assert.equal(flow.get("vehicle_mileage_policy_v1", "persistent").stale_hours, 24, "rejected value keeps the last");
run("policy_store", { payload: { ...POLICY_DEFAULTS, year_baseline_date: "2026-13", year_baseline_km: "x" } });
assert.equal(flow.get("vehicle_mileage_policy_v1", "persistent").year_baseline_date, undefined);

// TESTE path: reading → normalize → synthetic history → compute → lifecycle.
const testRun = (inject) => {
  const props = Object.fromEntries(get(inject).props.map(({ p, v, vt }) =>
    [p, vt === "num" ? Number(v) : vt === "bool" ? v === "true" : v]));
  const reading = run("test_reading", props);
  const normalized = reading && run("normalize", reading);
  if (!normalized) return null;
  const [, , toTest] = run("request", normalized);
  assert.ok(toTest, "TESTE never reads the recorder");
  const computed = run("compute", run("test_stats", toTest));
  const [published, alerts] = run("lifecycle", computed);
  assert.equal(published.payload.test_mode, true);
  for (const alert of alerts ?? []) assert.equal(alert._global_observer_test, true);
  return { payload: published.payload, alerts: alerts ?? [] };
};
testRun("test_reset");
let out = testRun("test_normal");
assert.equal(out.payload.status, "partial", "history starts in June: the year is partial");
assert.equal(out.payload.reason, "history_partial");
assert.equal(out.payload.year_coverage, "partial");
assert.equal(out.payload.year_since, brtMidnight("2026-06-11"), "km counted from the first recorded day end");
assert.equal(out.payload.previous_month_coverage, "complete");
assert.equal(out.payload.previous_month_km, 1240, "July: 31 days x 40 km");
assert.equal(out.payload.month_coverage, "complete");
assert.ok(Math.abs(out.payload.month_km - 16.625 * 40) < 0.5, "August 1 00:00 to 17 at 15:00 local");
assert.ok(Math.abs(out.payload.same_period_km - 16.625 * 40) < 0.5);
assert.equal(out.payload.comparison_coverage, "complete");
assert.deepEqual(out.alerts, []);
out = testRun("test_parked");
assert.notEqual(out.payload.status, "error", "a parked car is not an error");
assert.deepEqual(out.alerts, []);
out = testRun("test_drop");
assert.notEqual(out.payload.status, "error", "a fresh drop waits for confirmation");
assert.deepEqual(out.alerts, []);
out = testRun("test_drop_confirmed");
assert.equal(out.payload.reason, "odometer_decreased");
assert.equal(out.alerts.length, 1);
assert.equal(out.alerts[0].payload.incident_key, "vehicle_mileage_odometer_decreased");
assert.equal(out.alerts[0].payload.mobile_notification, true);
assert.equal(out.alerts[0].payload.persistent_notification_operation, "create");
assert.equal(out.alerts[0].observer_alert.audience, "owner");
assert.match(out.alerts[0].observer_alert.message, /O que fazer:/);
assert.match(out.alerts[0].observer_alert.translations.en.message, /What to do:/);
assert.match(out.alerts[0].observer_alert.title, /^Carro: /);
assert.deepEqual(testRun("test_drop_confirmed").alerts, [], "one notice per incident");
out = testRun("test_recovered");
assert.equal(out.alerts.length, 1);
assert.equal(out.alerts[0].payload.mobile_notification, false, "recovery has no push");
assert.equal(out.alerts[0].payload.persistent_notification_operation, "dismiss");
assert.equal(out.alerts[0].payload.incident_key, "vehicle_mileage_odometer_decreased");
testRun("test_reset");
out = testRun("test_stale");
assert.equal(out.payload.reason, "odometer_stale");
assert.equal(out.alerts.length, 1);
out = testRun("test_unavailable");
assert.equal(out.payload.reason, "odometer_stale", "an unavailable reading does not refresh the report time");
testRun("test_reset");
out = testRun("test_stats_fail");
assert.notEqual(out.payload.status, "error");
assert.equal(out.payload.month_km, null, "no history and no reading: unavailable, never estimated");
out = testRun("test_stats_fail_confirmed");
assert.equal(out.payload.reason, "statistics_unavailable");
assert.equal(out.alerts.length, 1);
out = testRun("test_normal");
assert.equal(out.alerts[0]?.payload.persistent_notification_operation, "dismiss");
testRun("test_reset");
out = testRun("test_rollover");
assert.equal(out.payload.month_start, brtMidnight("2026-09-01"), "Brasília midnight");
assert.equal(out.payload.previous_month_start, brtMidnight("2026-08-01"));
assert.equal(out.payload.previous_month_km, 1240, "August becomes the previous month");
assert.ok(out.payload.month_km < 1, "the new month starts near zero");
const dry = vm.runInNewContext(`(function(){${get("dry_run").func}\n})()`, {
  msg: { payload: out.payload }, flow, node: { status() {} },
});
assert.equal(dry, null);
assert.deepEqual({ simulated: true, dispatched: false },
  (({ simulated, dispatched }) => ({ simulated, dispatched }))(flow.get("vehicle_mileage_test_last_dry_run", "memoryOnly")));
// The observer sends TESTE alerts to its dry-run output, never to delivery.
const guard = fs.readFileSync(new URL("./functions/global-flow-observer-dispatch-guard.js", import.meta.url), "utf8");
const routed = vm.runInNewContext(`(function(){${guard}\n})()`, { msg: testRun("test_stale")?.alerts[0] ?? {
  _global_observer_test: true, payload: { test_mode: true } }, flow, node: { status() {} } });
assert.ok(routed[2] && !routed[0] && !routed[1], "TESTE alert reaches only the observer dry-run");

// Production path with recorder-shaped answers (ms timestamps, BRT days).
values = new Map();
run("policy_store", { payload: POLICY_DEFAULTS });
const HOUR = 3_600_000;
const line = (t) => Math.round((50000 + 30 * (t - tz("2026-03-01T00:00:00")) / (24 * HOUR)) * 10) / 10;
// Provider spikes injected into the recorder answer, keyed by row end.
const spikes = new Map();
const answer = (request) => {
  const step = request.period === "day" ? 24 * HOUR : HOUR;
  const from = Math.max(Date.parse(request.start_time), tz("2026-03-01T00:00:00"));
  const rows = [];
  for (let start = from; start < Date.parse(request.end_time); start += step) {
    const end = start + step;
    rows.push({ start, end, state: line(Math.min(end, Date.parse(request.end_time))) + (spikes.get(end) ?? 0) });
  }
  return { [ODOMETER]: rows };
};
const produce = ({ odometer, reportedAt, fail = null, hang = false } = {}) => {
  const msg = run("normalize", { test_mode: false, mileage_raw: { odometer, reported_at: new Date(reportedAt).toISOString() } });
  const [toRead, toStore] = run("request", msg);
  let stored;
  if (toRead) {
    assert.deepEqual([...toRead._observer_owned], [prefix + "stats_daily", prefix + "stats_hourly"]);
    assert.equal(toRead.mileage_daily_request.type, "recorder/statistics_during_period");
    assert.deepEqual([...toRead.mileage_daily_request.statistic_ids], [ODOMETER]);
    if (hang) return null;
    stored = run("store", fail ? { ...toRead, error: { message: fail } } : {
      ...toRead, mileage_daily_result: answer(toRead.mileage_daily_request),
      mileage_hourly_result: answer(toRead.mileage_hourly_request) });
  } else {
    stored = run("store", toStore);
  }
  const [published, alerts] = run("lifecycle", run("compute", stored));
  return { payload: published.payload, alerts: alerts ?? [], read: Boolean(toRead) };
};
clock = tz("2026-12-17T18:00:00");
let live = produce({ odometer: line(clock), reportedAt: clock - 5 * 60_000 });
assert.equal(live.read, true);
assert.equal(live.payload.year_coverage, "partial", "history from March only");
assert.equal(live.payload.data_start, brtMidnight("2026-03-02"));
assert.equal(live.payload.previous_month_km, 900, "November: 30 days x 30 km");
assert.ok(Math.abs(live.payload.month_km - 16.75 * 30) < 0.5);
assert.ok(Math.abs(live.payload.comparison_pct) < 1, "same pace as the same period of November");
const publish = run("publish", { payload: live.payload });
const topics = publish[0].map(({ topic }) => topic);
assert.equal(topics.length, 9, "eight discovery configs and the state");
assert.ok(topics.includes("homeassistant/sensor/vehicle_primary_mileage_month/config"));
const month = JSON.parse(publish[0][0].payload);
assert.equal(month.default_entity_id, "sensor.vehicle_primary_mileage_month");
assert.equal(month.state_class, "measurement");
assert.equal(month.unit_of_measurement, "km");
assert.match(month.value_template, /'None'/);
for (const { payload } of publish[0].slice(0, 8)) assert.doesNotMatch(JSON.parse(payload).default_entity_id, /_distance|_location/);
assert.equal(run("publish", { payload: live.payload })[0].length, 1, "discovery once per start");
assert.equal(run("publish", { payload: { ...live.payload, test_mode: true } }), null);
clock += 10 * 60_000;
assert.equal(produce({ odometer: line(clock), reportedAt: clock }).read, false, "cache until the next compile");
clock = tz("2026-12-17T19:13:00");
assert.equal(produce({ odometer: line(clock), reportedAt: clock }).read, true, "a new hour reads again");
// Restart: the persistent state survives, the memory cache does not.
restart();
run("policy_store", { payload: POLICY_DEFAULTS });
live = produce({ odometer: line(clock), reportedAt: clock });
assert.equal(live.read, true);
assert.equal(live.payload.status, "partial");
// A small drop (cloud sample) is ignored; the highest reading stays.
const highest = flow.get("vehicle_mileage_state_v1", "persistent").highest.value;
live = produce({ odometer: highest - 1.2, reportedAt: clock + 60_000 });
assert.equal(flow.get("vehicle_mileage_state_v1", "persistent").highest.value, highest);
assert.equal(live.payload.odometer_km, Math.round(highest * 10) / 10);
// Recorder failure: one failure is silent; an hour of failures alerts once.
clock = tz("2026-12-17T20:13:00");
live = produce({ odometer: line(clock), reportedAt: clock, fail: "No connection to Home Assistant" });
assert.equal(live.payload.status, "partial", "the cache younger than 3 h still answers");
assert.deepEqual(live.alerts, []);
clock = tz("2026-12-17T21:20:00");
live = produce({ odometer: line(clock), reportedAt: clock, hang: true });
assert.equal(live, null);
clock += 6 * 60_000;
live = produce({ odometer: line(clock), reportedAt: clock });
assert.equal(live.payload.reason, "statistics_unavailable", "no answer counts as a failure");
assert.equal(live.alerts.length, 1);
assert.equal(live.alerts[0]._global_observer_test, false);
clock += 60_000;
live = produce({ odometer: line(clock), reportedAt: clock });
assert.equal(live.read, true);
assert.equal(live.alerts[0].payload.persistent_notification_operation, "dismiss");
assert.equal(live.payload.error, false);

// Month and year rollover in Brasília time, with a late report and a restart.
values = new Map();
run("policy_store", { payload: POLICY_DEFAULTS });
clock = tz("2026-12-31T23:50:00");
produce({ odometer: 60000, reportedAt: tz("2026-12-31T23:40:00") });
clock = tz("2027-01-01T00:20:00");
restart();
run("policy_store", { payload: POLICY_DEFAULTS });
// The report of 23:55 arrives after midnight: it still belongs to December.
let state = run("normalize", { test_mode: false, mileage_raw: { odometer: 60003, reported_at: new Date(tz("2026-12-31T23:55:00")).toISOString() } });
assert.equal(state.mileage.periods.month_key, "2027-01");
assert.equal(state.mileage.periods.year_start, tz("2027-01-01T00:00:00"));
assert.equal(state.mileage.periods.previous_start, tz("2026-12-01T00:00:00"));
assert.equal(state.mileage.state.before["2027-01"].value, 60003);
state = run("normalize", { test_mode: false, mileage_raw: { odometer: 60010, reported_at: new Date(tz("2027-01-01T00:15:00")).toISOString() } });
assert.equal(state.mileage.state.before["2027-01"].value, 60003, "after midnight belongs to January");
assert.equal(state.mileage.state.before["2027-02"].value, 60010);
// Without recorder rows for the boundary, the boundary record still answers.
const computed = run("compute", { mileage: { ...state.mileage, stats: { daily: [], hourly: [] } } });
assert.equal(computed.mileage.result.month_km, 7);
assert.equal(computed.mileage.result.year_km, 7);
assert.equal(computed.mileage.result.year_coverage, "complete");
assert.equal(computed.mileage.result.previous_month_coverage, "unavailable", "nothing invented for December");

// Owner baseline: an older reading makes the year start there.
const baselineMsg = structuredClone(state.mileage);
baselineMsg.state.before = {};
baselineMsg.policy = { ...POLICY_DEFAULTS, year_baseline_date: "2027-01-01", year_baseline_km: 59990 };
const withBaseline = run("compute", { mileage: { ...baselineMsg, stats: { daily: [], hourly: [] } } });
assert.equal(withBaseline.mileage.result.year_km, 20);
assert.equal(withBaseline.mileage.result.year_source, "owner_baseline");
assert.equal(withBaseline.mileage.result.year_coverage, "complete");

// Stale only counts the car's own report time, not an unchanged odometer.
values = new Map();
run("policy_store", { payload: POLICY_DEFAULTS });
clock = tz("2026-12-10T12:00:00");
live = produce({ odometer: line(clock), reportedAt: clock });
clock = tz("2026-12-11T11:00:00");
live = produce({ odometer: line(tz("2026-12-10T12:00:00")), reportedAt: tz("2026-12-11T10:30:00") });
assert.notEqual(live.payload.reason, "odometer_stale", "parked for a day with fresh reports");
clock = tz("2026-12-12T11:00:00");
live = produce({ odometer: "unavailable", reportedAt: clock });
assert.equal(live.payload.reason, "odometer_stale");
assert.match(live.alerts[0].observer_alert.message, /desde 11\/12/);

// Recorder spikes are cross-checked with the neighbouring rows and dropped.
values = new Map();
run("policy_store", { payload: POLICY_DEFAULTS });
clock = tz("2026-12-17T18:00:00");
const clean = produce({ odometer: line(clock), reportedAt: clock }).payload;
values = new Map();
run("policy_store", { payload: POLICY_DEFAULTS });
spikes.set(tz("2026-11-01T00:00:00"), 900);   // a jump at the start of November
spikes.set(tz("2026-12-01T00:00:00"), -400);  // a dip at the start of December
spikes.set(tz("2026-12-10T00:00:00"), 5000);  // a spike inside the month
const spiked = produce({ odometer: line(clock), reportedAt: clock }).payload;
spikes.clear();
for (const field of ["month_km", "previous_month_km", "same_period_km", "year_km"]) {
  // A dropped boundary row falls back to the last valid reading, one hour (1.25 km) earlier.
  assert.ok(Math.abs(spiked[field] - clean[field]) <= 1.25, `spike ignored in ${field}: ${spiked[field]} vs ${clean[field]}`);
}
assert.notEqual(spiked.reason, "calculation_inconsistent");

// The dashboards only format; the producer owns the classification.
for (const file of ["../../homeassistant/dashboards/vehicle_primary.yaml", "../../homeassistant/dashboards/en/vehicle_primary.yaml"]) {
  const dashboard = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  assert.match(dashboard, /sensor\.vehicle_primary_mileage_status/);
  assert.doesNotMatch(dashboard, /garagem_vehicle_primary_odometer[^\n]*\|\s*float[^\n]*-/, "no km arithmetic in Jinja");
}

console.log("vehicle mileage flow: structure, TESTE replay, production replay, rollover and alerts ok");
