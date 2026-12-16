#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { NOTIFICATION_LANGUAGES } from "./notification-format.mjs";
import { installVehicleLockReminder } from "./install-vehicle-lock-reminder-flow.mjs";

const require = createRequire(import.meta.url);
const jsonata = require("jsonata");
const flows = JSON.parse(fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"));
const prefix = "vehicle_lock_reminder_";
const byId = new Map(flows.map((node) => [node.id, node]));
const get = (key) => byId.get(prefix + key);
const schedule = get("schedule");
const tab = get("tab");
assert.equal(schedule.crontab, "30 21 * * *");
assert.equal(schedule.once, false);
assert.deepEqual(installVehicleLockReminder(flows), flows, "generator preserves its nodes and observer coverage");
const engineEntity = "binary_sensor.vehicle_primary_engine";
const lockEntity = "lock.vehicle_primary_door_lock";
assert.deepEqual(get("changes").entities.entity, [engineEntity, lockEntity]);
assert.equal(get("changes").outputOnlyOnStateChange, true);
assert.deepEqual(get("read").rules, [
  { condition: "state_object", property: "entity_id", logic: "includes", value: [engineEntity, lockEntity].join(", "), valueType: "str" },
]);
assert.equal(get("read").outputEmptyResults, true);
const snapshot = jsonata(get("snapshot").rules[0].to);
assert.deepEqual({ ...await snapshot.evaluate({ reminder_entities: [
  { entity_id: lockEntity, state: "unlocked" }, { entity_id: engineEntity, state: "off" },
] }) }, { engine: "off", lock: "unlocked" });
assert.deepEqual({ ...await snapshot.evaluate({ reminder_entities: [] }) }, {});
const mayLock = jsonata(get("still_unlocked").property);
assert.equal(await mayLock.evaluate({ reminder_reading: { engine: "off", lock: "unlocked" } }), true);
for (const [engine, lock] of [
  ["on", "unlocked"], ["unknown", "unlocked"], ["unavailable", "unlocked"], [undefined, "unlocked"],
  ["off", "locked"], ["off", "unknown"], ["off", "unavailable"], ["off", undefined],
]) {
  assert.equal(await mayLock.evaluate({ reminder_reading: { engine, lock } }), false);
}
assert.equal(get("answer_event").eventType, "mobile_app_notification_action");
const extract = jsonata(get("answer_adapter").rules.find(({ p }) => p === "reminder_action").to);
assert.equal(await extract.evaluate({ payload: { event: { action: "reply" } } }), "reply");
assert.equal(await extract.evaluate({ payload: { action: "reply" } }), "reply");
assert.equal(await extract.evaluate({ payload: { event: {} } }), undefined);
assert.deepEqual(get("mobile_hub").links, ["notification_hub_mobile_in"]);
assert.deepEqual(get("reread_gate").wires, [[prefix + "reread_out"], [prefix + "test_reread_out"]]);
assert.deepEqual(get("reread_out").links, [prefix + "read_in"]);
assert.deepEqual(get("effect_gate").rules, [{ t: "false" }, { t: "true" }]);
assert.deepEqual(get("effect_gate").wires, [[prefix + "press"], [prefix + "dry_run"]]);
assert.equal(get("press").action, "input_button.press");
assert.equal(get("press").queue, "none");
assert.equal(get("press").blockInputOverrides, true);
assert.deepEqual(get("press").entityId, ["input_button.vehicle_primary_lock_now"]);
assert.deepEqual(byId.get("vehicle_primary_lock_intent_v1").entities.entity, get("press").entityId);

const at = Date.parse("2026-08-03T00:30:10Z"); // 21:30 on August 2 in São Paulo
let now = at;
class Clock extends Date { static now() { return now; } }
const values = new Map();
const flow = {
  get: (key, store) => values.get(`${store}:${key}`),
  set: (key, value, store) => values.set(`${store}:${key}`, value),
};
const env = {
  get: (key) => key === "TZ" ? "America/Sao_Paulo" : tab.env.find(({ name }) => name === key)?.value,
};
const execute = (code, msg) => vm.runInNewContext(`(function(){${code}\n})()`, {
  msg, flow, global: flow, env, Date: Clock, structuredClone, node: { status() {}, log() {} },
});
const lifecycle = (msg) => execute(get("lifecycle").func, msg);
let sequence = 0;
const atState = (event, engine, lock, extra = {}) => lifecycle({
  _msgid: String(++sequence), reminder_event: event,
  reminder_reading: { engine, lock }, test_mode: false, ...extra,
});
const scheduled = (engine, lock) => atState("schedule", engine, lock);
const observe = (engine, lock) => atState("observe", engine, lock);
const reply = (action) => lifecycle({ reminder_event: "answer", test_mode: false, reminder_action: action });
const yesFor = (msg) => msg.reminder_token + "_LOCK";
const noFor = (msg) => msg.reminder_token + "_DECLINE";

now -= 61_000;
assert.equal(scheduled("off", "unlocked"), null, "no notice outside the configured minute");
assert.equal(observe("on", "unlocked"), null, "outside-window observations do not rearm");
now = at;
const [first, noRead] = scheduled("off", "unlocked");
assert.equal(noRead, null);
assert.equal(scheduled("off", "unlocked"), null, "one initial nightly check");
assert.equal(observe("off", "unlocked"), null, "no duplicate for the same parked cycle");

const notice = get("notice").rules.find(({ p }) => p === "notification");
const format = jsonata(notice.to);
const notification = await format.evaluate(first);
assert.equal(notification.profile, "actionable");
assert.equal(notification.severity, "warning");
assert.deepEqual(notification.recipients, ["resident_primary"]);
assert.equal(notification.test_mode, false);
assert.match(notification.title, /^Carro: /);
assert.match(notification.translations.en.title, /^Car: /);
assert.match(notification.translations.en.message, /What to do:/);
assert.deepEqual(notification.data.actions.map(({ title }) => title),
  NOTIFICATION_LANGUAGES.resident_primary === "en" ? ["Lock", "Don't lock"] : ["Travar", "Não travar"]);
assert.deepEqual(notification.data.actions.map(({ action }) => action), [yesFor(first), noFor(first)]);
assert.equal(reply("OTHER_FLOW_LOCK"), null);

const testState = (event, extra = {}) => {
  const input = { _msgid: "test-" + ++sequence, reminder_event: event, test_mode: true, reminder_now: now, ...extra };
  return lifecycle(["schedule", "observe"].includes(event) ? execute(get("test_reading").func, input) : input);
};
assert.equal(testState("observe", { reminder_test_lock: "unlocked" }), null, "changing a synthetic state is not a schedule");
const simulated = testState("schedule");
assert.ok(simulated[0], "synthetic mode has its own night/cycle");
assert.equal((await format.evaluate(simulated[0])).test_mode, true);
const syntheticConfirm = testState("answer", { reminder_choice: "LOCK" });
assert.equal(syntheticConfirm[1].reminder_event, "confirm");
const syntheticReread = execute(get("test_reading").func, syntheticConfirm[1]);
assert.equal(await mayLock.evaluate(syntheticReread), true);
assert.equal(execute(get("dry_run").func, syntheticReread), null);
assert.deepEqual(JSON.parse(JSON.stringify(flow.get(prefix + "last_dry_run", "memoryOnly"))), {
  action: "lock", simulated: true, dispatched: false,
});
assert.equal(testState("reset"), null);
assert.equal(flow.get(prefix + "last_dry_run", "memoryOnly"), null);
assert.equal(testState("answer", { reminder_choice: "LOCK" }), null);
assert.equal(testState("schedule"), null, "reset clears the synthetic lock state");

now = Date.parse("2026-08-03T04:00:00Z"); // 01:00 next civil day
assert.equal(reply(noFor(first)), null);
assert.equal(reply(yesFor(first)), null, "decline is accepted after midnight and consumes the token");
assert.equal(observe("off", "locked"), null);
assert.equal(observe("off", "unlocked"), null, "lock toggles alone do not rearm");
assert.equal(observe("on", "unlocked"), null);
assert.equal(observe("unknown", "unlocked"), null, "unknown engine does not conclude a trip");
assert.equal(observe("off", "locked"), null, "wait for the first unlock after stopping");
assert.equal(observe("off", "unavailable"), null);
const [afterUnlock] = observe("off", "unlocked");
assert.equal(observe("off", "unlocked"), null);
assert.equal(observe("on", "unlocked"), null);
assert.equal(reply(yesFor(afterUnlock)), null, "new ignition invalidates the previous prompt");
const [more] = observe("off", "unlocked");
assert.notEqual(yesFor(more), yesFor(afterUnlock));
const [noPush, confirmed] = reply(yesFor(more));
assert.equal(noPush, null);
assert.equal(confirmed.reminder_event, "confirm");
assert.equal(reply(yesFor(more)), null, "confirmation is consumed before rereading");

now = at + 24 * 60 * 60_000;
assert.equal(scheduled("on", "unlocked"), null, "defer the initial check while driving");
now += 25 * 60_000;
const [afterStop] = observe("off", "unlocked");
assert.ok(afterStop, "notify when the 21:30 trip finishes later");
now = Date.parse("2026-08-05T11:00:00Z"); // 08:00 in São Paulo
assert.equal(reply(yesFor(afterStop)), null, "unanswered prompt expires at 08:00");
assert.equal(observe("on", "unlocked"), null);
assert.equal(observe("off", "unlocked"), null, "cutoff excludes any morning prompt");

now = at + 2 * 24 * 60 * 60_000;
assert.equal(scheduled("off", "locked"), null, "a locked car at 21:30 remains quiet");
assert.equal(observe("off", "unlocked"), null, "idle unlock before a drive is not a repeat");
assert.equal(observe("on", "unlocked"), null);
assert.equal(observe("off", "unlocked")?.[0]?.reminder_event, "observe");

now = at + 3 * 24 * 60 * 60_000;
assert.equal(scheduled("unknown", "unlocked"), null, "unknown engine is not a parked car");
assert.equal(observe("off", "locked"), null, "known locked completes the initial check");
assert.equal(observe("off", "unlocked"), null, "completed initial check does not rearm");

const coverage = "global_observer_coverage__vehicle_lock_reminder_tab__";
const annotate = byId.get(coverage + "annotate");
for (const [suffix, type] of [["catch", "catch"], ["status", "status"]]) {
  const node = byId.get(coverage + suffix);
  assert.equal(node.type, type);
  assert.deepEqual(node.wires, [[annotate.id]]);
}
assert.deepEqual(byId.get(coverage + "out").links, ["global_observer_events_in"]);

const runObserver = (key, message) => execute(byId.get("global_observer_" + key).func, message);
const ingest = (message, time) => runObserver("ingest", execute(annotate.func, {
  ...message, _global_observer_test: true, observer_now: time,
}));
flow.set("global_observer_policy_v1", {
  version: 1, owner: "node_red", complete: true, connection_recovery_grace_seconds: 90,
  status_confirm_seconds: 60, reminder_hours: 6, error_retention_days: 7, ha_corroboration_sources: 2,
}, "persistent");
flow.set("global_observer_boot_at__test", 0, "memoryOnly");
const error = ingest({
  error: {
    message: "synthetic reminder failure",
    source: { id: get("lifecycle").id, type: get("lifecycle").type },
  },
}, 200_000);
const mutated = runObserver("error_mutate", error);
assert.equal(mutated._observer_event.notification_due, true);
const errorAlert = runObserver("error_alert", mutated);

function disconnect(node, time) {
  const status = ingest({ status: {
    fill: "red", text: "disconnected", source: { id: node.id, type: node.type },
  } }, time);
  assert.equal(status._observer_event.failing, true);
  runObserver("status_failure", status);
}
const evaluate = () => runObserver("evaluate", { _global_observer_test: true, observer_now: 261_000 })[0][0];
disconnect(get("read"), 200_000);
assert.equal(evaluate()._observer_evaluation.corroborated, false);
disconnect(get("answer_event"), 200_000);
const confirmedFailure = runObserver("evaluate_confirm", evaluate());
assert.equal(confirmedFailure._observer_evaluation.notification_due, true);
const connectionAlert = runObserver("evaluate_alert", confirmedFailure);
for (const alert of [errorAlert, connectionAlert]) {
  const guarded = runObserver("dispatch_guard", alert);
  assert.deepEqual([guarded[0], guarded[1]], [null, null]);
  runObserver("dry_run_terminal", guarded[2]);
  const audit = flow.get("global_flow_observer_last_dry_run_v1");
  assert.equal(audit.simulated, true);
  assert.equal(audit.dispatched, false);
}
console.log("Vehicle lock reminder: schedule, bilingual actions, nightly lifecycle and dry-run OK");

const tick = (key = "watch_tick") => {
  const props = Object.fromEntries(get(key).props.map(({ p, v, vt }) =>
    [p, vt === "num" ? Number(v) : vt === "bool" ? v === "true" : v]));
  return execute(get("watch").func, props);
};
assert.equal(get("watch").z, "global_flow_observer_tab");
assert.deepEqual(get("watch_probe").links, [prefix + "read_in"]);
assert.deepEqual(get("watch_alert").links, ["global_observer_alert_to_dispatch_in"]);
now = at + 5 * 86400000;
assert.equal(tick()[1], null);
now += 10 * 60000;
const missingSchedule = tick()[1];
assert.equal(missingSchedule.payload.reason, "schedule_missing");
assert.equal(missingSchedule.observer_alert.audience, "owner");
assert.ok(missingSchedule.alert.translations.en.message);
assert.equal(tick()[1], null);
now += 11 * 3600000;
assert.equal(tick()[1].payload.persistent_notification_operation, "dismiss");
assert.equal(tick()[0], null);
now = at + 6 * 86400000;
scheduled("off", "locked");
const probe = tick()[0];
assert.equal(probe.reminder_event, "probe");
assert.equal(lifecycle({ ...probe, reminder_reading: { engine: "off", lock: "unlocked" } }), null);
now += 10 * 60000;
assert.equal(tick()[1], null);
now += 5 * 60000;
assert.equal(tick()[1].payload.reason, "probe_missing");
assert.equal(tick()[1], null);
assert.equal(tick("watch_reset"), null);
const [testProbe, stall] = tick("watch_stall");
assert.equal(testProbe, null);
assert.equal(tick("watch_stall")[1], null);
const recovery = tick("watch_healthy")[1];
for (const incident of [stall, recovery]) {
  const paths = runObserver("dispatch_guard", runObserver("maintenance_gate", incident));
  assert.equal(paths[0], null);
  assert.equal(paths[1], null);
  runObserver("dry_run_terminal", paths[2]);
  assert.equal(flow.get("global_flow_observer_last_dry_run_v1").dispatched, false);
}
assert.equal(tick()[1], null, "synthetic recovery preserves the live incident");
lifecycle({ ...probe, reminder_reading: { engine: "on", lock: "locked" } });
assert.equal(tick()[1].payload.persistent_notification_operation, "dismiss");
assert.equal(tick()[1], null);
