#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import "./test-zigbee-status-isolation.mjs";
import {replay} from "./zigbee-observation-replay.mjs";
await replay();

const flows = JSON.parse(fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const TAB = "monitoramento_zigbee_tab";
const tabNodes = flows.filter((node) => node.z === TAB);
const fixtureEntry = "a".repeat(32);
const setBinding = (shared, id) => shared.set("publicBindings", {
  roles: { zigbee_bridge: { smlight_entry_id: id } }
});
const getFunction = (id) => {
  const node = byId.get(id);
  assert.equal(node?.type, "function", `function ausente: ${id}`);
  const run = new Function("msg", "flow", "node", "global", "Date", node.func);
  return (msg, flow, node, global, time = msg.observer_now) =>
    run(msg, flow, node, global, time == null ? Date : class extends Date { static now() { return time; } });
};
function context(initial = {}) {
  const stores = {
    default: new Map(Object.entries(initial.default ?? {})),
    persistent: new Map(Object.entries(initial.persistent ?? {})),
    memoryOnly: new Map(Object.entries(initial.memoryOnly ?? {})),
  };
  return {
    stores,
    get(key, store = "default") { return stores[store].get(key); },
    set(key, value, store = "default") { stores[store].set(key, structuredClone(value)); },
  };
}
const nodeMock = { status() {}, warn() {}, error(error) { throw new Error(String(error)); } };
const globalMock = context();

assert.equal(byId.get(TAB)?.label, "monitoramento_zigbee");
assert.ok(tabNodes.length >= 100);
for (const id of [
  "zigbee_policy_switch", "zigbee_network_policy_available", "zigbee_network_raw_switch",
  "zigbee_network_online_incident", "zigbee_network_recovery_stable",
  "zigbee_network_offline_incident", "zigbee_network_reminder_due", "zigbee_network_failure_stable",
  "zigbee_network_event_switch", "zigbee_publication_test_gate",
  "zigbee_component_policy_available", "zigbee_component_valid", "zigbee_component_availability_switch",
  "zigbee_component_offline_incident", "zigbee_component_online_incident",
  "zigbee_component_reminder_offline", "zigbee_component_reminder_due",
  "zigbee_component_event_switch", "zigbee_notification_test_gate",
  "zigbee_route_error_valid", "zigbee_route_policy_available", "zigbee_route_decision",
  "zigbee_route_event_switch", "zigbee_route_recovery_test_gate",
  "zigbee_route_scan_policy_available", "zigbee_route_scan_response_valid", "zigbee_route_scan_response_status",
  "zigbee_route_configure_test_gate",
  "zigbee_route_response_policy_available", "zigbee_route_response_valid", "zigbee_route_response_status",
]) assert.equal(byId.get(id)?.type, "switch", `decisão visual ausente: ${id}`);

const validate = getFunction("zigbee_policy_validate");
const store = getFunction("zigbee_policy_store");
const load = getFunction("zigbee_network_policy_load");
const normalizeObservation = getFunction("zigbee_network_observation_normalize");
const storeObservation = getFunction("zigbee_network_observation_store");
const readNetwork = getFunction("zigbee_network_state_read");
const mutateNetwork = getFunction("zigbee_network_state_mutate");
const finalizeNetwork = getFunction("zigbee_network_finalize");
const networkNotification = getFunction("zigbee_network_notification_build");
const restore = getFunction("zigbee_restore_history");
const expandPublications = getFunction("zigbee_publications_expand");
const normalizeComponent = getFunction("zigbee_component_normalize");
const readComponent = getFunction("zigbee_component_state_read");
const mutateComponent = getFunction("zigbee_component_state_mutate");
const expandReminders = getFunction("zigbee_component_reminders_expand");
const componentNotification = getFunction("zigbee_component_notification_build");
const normalizeRouteError = getFunction("zigbee_route_error_normalize");
const readRoute = getFunction("zigbee_route_state_read");
const mutateRoute = getFunction("zigbee_route_state_mutate");
const buildRouteRequest = getFunction("zigbee_route_recovery_request_build");
const buildConfigureRequest = getFunction("zigbee_route_configure_request_build");
const normalizeRouteResponse = getFunction("zigbee_route_response_normalize");
const routeNotification = getFunction("zigbee_route_notification_build");
const dry = getFunction("zigbee_dry_run_terminal");
const defaults = {
  failure_confirmation_s: 30, recovery_confirmation_s: 60, reminder_interval_h: 24,
  route_recovery_cooldown_min: 15, route_recovery_max_attempts: 3, startup_grace_s: 180, route_stability_s: 300,
  maintenance_hold_max_s: 1800,
};
const flow = context();
let msg = validate({ payload: defaults }, flow, nodeMock, globalMock);
assert.equal(msg.policy_valid, true);
store(msg, flow, nodeMock, globalMock);
assert.deepEqual(load({}, flow, nodeMock, globalMock).policy, { version: 2, ...defaults });
for (const payload of [
  { ...defaults, failure_confirmation_s: 0 }, { ...defaults, failure_confirmation_s: 301 },
  { ...defaults, recovery_confirmation_s: 0 }, { ...defaults, recovery_confirmation_s: 601 },
  { ...defaults, reminder_interval_h: 0 }, { ...defaults, reminder_interval_h: 169 },
  { ...defaults, reminder_interval_h: 1.5 },
  { ...defaults, route_recovery_cooldown_min: 0 }, { ...defaults, route_recovery_cooldown_min: 1441 },
  { ...defaults, route_recovery_max_attempts: 0 }, { ...defaults, route_recovery_max_attempts: 6 },
  { ...defaults, maintenance_hold_max_s: 59 }, { ...defaults, maintenance_hold_max_s: 7201 },
]) assert.equal(validate({ payload }, flow, nodeMock, globalMock).policy_valid, false);
assert.equal(validate({ payload: { ...defaults, failure_confirmation_s: 1, recovery_confirmation_s: 1, reminder_interval_h: 1, route_recovery_cooldown_min: 1, route_recovery_max_attempts: 1 } }, flow, nodeMock, globalMock).policy_valid, true);
assert.equal(validate({ payload: { ...defaults, failure_confirmation_s: 300, recovery_confirmation_s: 600, reminder_interval_h: 168, route_recovery_cooldown_min: 1440, route_recovery_max_attempts: 5 } }, flow, nodeMock, globalMock).policy_valid, true);
assert.deepEqual(load({}, flow, nodeMock, globalMock).policy, { version: 2, ...defaults }, "inválido não substitui política");

let now = Date.UTC(2026, 0, 1, 0, 0, 0);
function observe(targetFlow, state, at = now, testMode = false) {
  if (!testMode && !targetFlow.get("zigbee_bridge_observation", "memoryOnly")?.connected) {
    storeObservation(normalizeObservation({ status: { text: "connected", fill: "green" }, monitor_now: at }, targetFlow), targetFlow, nodeMock, globalMock);
  }
  let current = normalizeObservation({ ...(!testMode ? { topic: "zigbee2mqtt/bridge/state", retain: false } : {}), payload: state, monitor_now: at, _zigbee_test: testMode }, targetFlow, nodeMock, globalMock);
  assert.equal(current.zigbee_observation_valid, true);
  return storeObservation(current, targetFlow, nodeMock, globalMock);
}
function networkCycle(targetFlow, at = now, testMode = false, maintenance = undefined, watch = false) {
  let current = load({ monitor_now: at, zigbee_watch_tick: watch, _zigbee_test: testMode, zigbee_test_maintenance: maintenance }, targetFlow, nodeMock, globalMock);
  current = readNetwork(current, targetFlow, nodeMock, globalMock);
  current.zigbee_event = "none";
  if (current.zigbee_raw_state === "online") {
    if (!current.zigbee_state.incident_open) current.zigbee_state_action = "baseline_online";
    else if (current.zigbee_stable_for_ms >= current.policy.recovery_confirmation_s * 1000) {
      current.zigbee_state_action = "recover_online";
      current.zigbee_event = "network_recovery";
    } else current.zigbee_state_action = "mark_recovering";
  } else {
    if (current.zigbee_state.incident_open) {
      if (current.zigbee_now >= current.zigbee_next_reminder_ms) {
        current.zigbee_state_action = "network_reminder";
        current.zigbee_event = "network_reminder";
      } else current.zigbee_state_action = "keep_offline";
    } else if (current.zigbee_stable_for_ms >= current.policy.failure_confirmation_s * 1000 && current.zigbee_maintenance_hold !== true) {
      current.zigbee_state_action = "open_failure";
      current.zigbee_event = "network_down";
    } else current.zigbee_state_action = "mark_checking";
  }
  current = getFunction("zigbee_network_episode")(current, targetFlow, nodeMock, globalMock);
  current = mutateNetwork(current, targetFlow, nodeMock, globalMock);
  return finalizeNetwork(current, targetFlow, nodeMock, globalMock);
}

observe(flow, "online", now);
let result = networkCycle(flow, now);
assert.equal(result.zigbee_state.phase, "online");
const unknownFlow = context({ persistent: { zigbee_monitor_policy_v2: { version: 2, ...defaults } } });
assert.equal(networkCycle(unknownFlow, now).zigbee_event, "none");
assert.equal(networkCycle(unknownFlow, now + 29000).zigbee_event, "none");
assert.equal(networkCycle(unknownFlow, now + 30000).zigbee_event, "network_down", "ausência de amostra por 30 s indica perda de observação");
observe(flow, "offline", now + 10000);
assert.equal(networkCycle(flow, now + 39000).zigbee_event, "none", "29 s não confirma queda");
result = networkCycle(flow, now + 40000);
assert.equal(result.zigbee_event, "network_down", "limite exato de 30 s confirma queda");
const networkDown = networkNotification(result, flow, nodeMock, globalMock).notification;
assert.equal(networkDown.id, "zigbee_network_failure");
assert.equal(networkDown.severity, "critical");
const shared = context();
setBinding(shared, fixtureEntry);
const track = getFunction("zigbee_bridge_coverage");
const receipt = getFunction("zigbee_mobile_receipt");
assert.deepEqual(byId.get("zigbee_notify_effect__mobile_call").wires, [["zigbee_mobile_receipt"]]);
assert.ok(byId.get("zigbee_network_effect_in").wires[0].includes("zigbee_bridge_coverage"));
// Node-RED has followed this coordinator since before the outage.
const historyKey = "smlight_history_v1";
// Only real ticks count, one by one, and keep the beat that first saw the outage.
{
  const globals = context(), beat = getFunction("zigbee_smlight_beat");
  assert.ok(byId.get("zigbee_network_effect_in").wires[0].includes("zigbee_smlight_beat"));
  const tick = msg => { beat({zigbee_watch_tick:true,...msg},context(),nodeMock,globals); return globals.get("zigbee_beat_v1","memoryOnly"); };
  assert.deepEqual(tick(),{count:1,outage:"-",since:1});
  tick({_zigbee_test:true}); tick({zigbee_watch_tick:undefined});
  globals.set("zigbee_bridge_outage_v1","x","memoryOnly");
  assert.deepEqual(tick(),{count:2,outage:"x",since:2});
  assert.deepEqual(tick(),{count:3,outage:"x",since:2});
}
const outageMark = globals => globals.get("zigbee_bridge_outage_v1","memoryOnly") ?? "-";
const beatCount = globals => globals.get("zigbee_beat_v1","memoryOnly")?.count ?? 100;
const setBeat = (globals, count, since = 0) => globals.set("zigbee_beat_v1",{count,outage:outageMark(globals),since},"memoryOnly");
const followed = globals => { const at = beatCount(globals); setBeat(globals,at);
  globals.set("smlight_timer_v1",{beat:at,slow:false},"memoryOnly");
  globals.set(historyKey,{id:fixtureEntry,at,open:false,born:"-",began:"-",spent:"-"},"memoryOnly"); };
// Two visual steps: clean the answer, then follow the coordinator.
const readSteps = (msg, ...rest) => {
  assert.deepEqual(byId.get("global_observer_integration_normalize").wires,[["global_observer_integration_smlight"]]);
  const clean = getFunction("global_observer_integration_normalize")(msg,...rest);
  return clean && getFunction("global_observer_integration_smlight")(clean,...rest);
};
// A failure inside the second step reaches the error that the monitor already watches.
{
  const target = context({persistent:{global_observer_policy_v1:{version:1,complete:true,status_confirm_seconds:60,reminder_hours:6}}});
  const broken = {...context(),get() { throw new Error("broken"); }};
  const msg = readSteps({payload:1,config_entries:[{entry_id:"x",domain:"hue",state:"loaded"}]},target,nodeMock,broken,2);
  assert.throws(() => getFunction("global_observer_integration_lifecycle")(msg,target,nodeMock,broken,2),/INVALID_NORMALIZED_SNAPSHOT/);
}
// The answer to the timer decides the notices, 6 beats after the last one. The second request only follows the coordinator.
const scanRead = (input, target, node, globals, wall, step = 6) => {
  const normalize = readSteps, { config_entries, observer_now } = input;
  setBeat(globals,beatCount(globals)+step);
  const [first, again] = normalize({payload:wall ?? observer_now,observer_now,config_entries:structuredClone(config_entries)},target,node,globals,wall);
  const asking = byId.get(byId.get("global_observer_integration_smlight").wires[1][0]);
  assert.equal(asking.type,"link out");
  assert.deepEqual(asking.links.map(link => byId.get(link).wires),[[["global_observer_integration_entries"]]]);
  assert.equal(normalize({...again,observer_now,config_entries},target,node,globals,wall),null,"the second answer never notifies");
  return first;
};
const unreachable = {error_reason_translation_domain:"smlight", error_reason_translation_key:"cannot_connect_device"};
// A bridge can fail during an existing loss of observation. Only its own accepted
// notification covers SMLIGHT, without postponing the incident's reminder.
{
  const sharedState = context();
  setBinding(sharedState, fixtureEntry);
  const earlier = unknownFlow.get("zigbee_network_monitor_state_v1", "persistent");
  // Without a stored deadline, a new notice must not postpone the reminder.
  {
    const lost = context(Object.fromEntries(Object.entries(unknownFlow.stores).map(([k, v]) => [k, Object.fromEntries(structuredClone(v))])));
    lost.get("zigbee_network_monitor_state_v1", "persistent").next_reminder_at = null;
    observe(lost, "offline", now + 200000);
    const reopened = networkCycle(lost, now + 230000);
    assert.equal(reopened.zigbee_event, "network_down");
    assert.equal(reopened.zigbee_state.next_reminder_at,
      new Date(Date.parse(earlier.last_notification_at) + reopened.policy.reminder_interval_h * 3600000).toISOString());
  }
  followed(sharedState);
  storeObservation(normalizeObservation({topic:"zigbee2mqtt/bridge/state",retain:false,payload:"offline",
    monitor_now:now + 200000}, unknownFlow), unknownFlow, nodeMock, sharedState);
  const outage = networkCycle(unknownFlow, now + 230000);
  assert.equal(outage.zigbee_state_action, "keep_offline");
  assert.equal(outage.zigbee_event, "network_down");
  assert.equal(outage.zigbee_state.next_reminder_at, earlier.next_reminder_at);
  const call = networkNotification(outage, unknownFlow, nodeMock, sharedState);
  track(outage, unknownFlow, nodeMock, sharedState);
  const bridge = sharedState.get("zigbee_bridge_coverage_v1", "memoryOnly");
  assert.equal(typeof outageMark(sharedState), "string");
  const coverage = () => scanRead({
    observer_now: now + 231000, config_entries: [{entry_id:fixtureEntry, domain:"smlight", state:"setup_retry", ...unreachable}]
  }, unknownFlow, nodeMock, sharedState)._integration_monitor_snapshot.entries[0].coverage;
  assert.equal(coverage(), undefined);
  sharedState.set("zigbee_mobile_receipt_v1", {id:bridge.id, since:bridge.since,
    issued:Date.parse(earlier.last_notification_at), accepted:now + 230050, entry:fixtureEntry}, "memoryOnly");
  assert.equal(coverage(), undefined);
  const delivery = {source:"monitoramento_zigbee", channel:"mobile", recipient:"resident_primary",
    accepted_at:now + 230100};
  receipt({...call, notification_delivery:{...delivery, status:"failed"}}, unknownFlow, nodeMock, sharedState);
  assert.equal(coverage(), undefined);
  receipt({...call, notification_delivery:{...delivery, status:"accepted"}}, unknownFlow, nodeMock, sharedState);
  const proof = JSON.stringify([bridge.id,bridge.since,bridge.issued,delivery.accepted_at,outageMark(sharedState)]);
  assert.deepEqual(coverage(), {until:now + 260000, proof});
  // Real normalization and lifecycle. The first scan after the gap is already healthy.
  const normalize = scanRead;
  const lifecycle = getFunction("global_observer_integration_lifecycle");
  for (const mode of ["matched","removed","changed","restart","restart-removed","restart-changed","receipt-lost","replacement","reapplied","reapplied-failure","reapplied-soon","reapplied-soon-failure","other-reminder"]) {
    const globals = context({memoryOnly:Object.fromEntries(structuredClone(sharedState.stores.memoryOnly))});
    setBinding(globals, fixtureEntry);
    followed(globals);
    const monitor = context({persistent:{global_observer_policy_v1:{version:1,complete:true,status_confirm_seconds:20,reminder_hours:6}}});
    const scan = (state, time) => {
      const input = {observer_now:now+time,config_entries:[{domain:"smlight",entry_id:fixtureEntry,state,...unreachable}]};
      const normalized = normalize(input, monitor, nodeMock, globals);
      return lifecycle(normalized,monitor,{...nodeMock,log(){}},globals)?.[0]?.[0];
    };
    assert.equal(scan("setup_retry",210000),undefined);
    // Rollback and reapplication leave a gap between scans: the kept history proves nothing.
    const gap = time => { globals.get(historyKey,"memoryOnly").at -= 6; };
    // However short the swap, the scan of the version without history voids it.
    const swap = time => { monitor.get("global_flow_observer_integrations_v1","persistent").last_scan_at = now+time-1; };
    if (mode==="reapplied-failure") gap(231000);
    if (mode==="reapplied-soon-failure") swap(231000);
    const opened = scan("setup_retry",231000);
    assert.equal(opened.payload.mobile_notification,mode.endsWith("-failure"),mode);
    if (mode==="reapplied") gap(232000);
    if (mode==="reapplied-soon") swap(232000);
    if (mode==="other-reminder") {
      swap(232000);
      monitor.get("global_flow_observer_integrations_v1","persistent").incidents[fixtureEntry].notified_at = now+231999;
      assert.equal(scan("setup_retry",232000),undefined,"already told by the other version");
    }
    if (mode.startsWith("restart")) {
      globals.stores.memoryOnly.clear();
      monitor.stores.memoryOnly.clear();
    }
    if (mode.endsWith("removed")) setBinding(globals,undefined);
    if (mode.endsWith("changed")) setBinding(globals,"b".repeat(32));
    if (mode==="receipt-lost") globals.stores.memoryOnly.delete("zigbee_mobile_receipt_v1");
    if (mode==="replacement") for (const key of ["zigbee_mobile_receipt_v1","zigbee_bridge_coverage_v1"]) {
      globals.get(key,"memoryOnly").id = "replacement";
    }
    const closed = scan("loaded",232500);
    assert.equal(closed.payload.mobile_notification,mode!=="matched",mode);
    assert.equal(closed.payload.persistent_notification_operation,"dismiss");
    assert.equal(closed.payload.incident_key,opened.payload.incident_key);
    assert.equal(scan("loaded",233000),undefined);
  }
  // Change live evidence after normalization. The message clock stays frozen.
  for (const phase of ["setup_retry","loaded"]) for (const change of [
    "intact","unbound","rebound","bridge","receipt","entry","incident","since",
    "issued","accepted","checked","expires","reminder","timeout","rollback","outage","lost-proof"
  ]) {
    if (phase === "setup_retry" && change === "lost-proof") continue;
    const globals = context({memoryOnly:Object.fromEntries(structuredClone(sharedState.stores.memoryOnly))});
    setBinding(globals, fixtureEntry);
    followed(globals);
    const monitor = context({persistent:{global_observer_policy_v1:{version:1,complete:true,status_confirm_seconds:20,reminder_hours:6}}});
    const scan = (state, time, mutate = false) => {
      let wall = now + time;
      const input = {observer_now:now + 1000000,config_entries:[{domain:"smlight",entry_id:fixtureEntry,state,...unreachable}]};
      const normalized = normalize(input,monitor,nodeMock,globals,wall);
      normalized.observer_now = now + time;
      if (mutate) {
        assert.ok(normalized._integration_monitor_snapshot.entries[0].coverage);
        const mem = globals.stores.memoryOnly;
        const b = mem.get("zigbee_bridge_coverage_v1"), r = mem.get("zigbee_mobile_receipt_v1");
        switch (change) {
          case "unbound": setBinding(globals,undefined); break;
          case "rebound": setBinding(globals,"b".repeat(32)); break;
          case "bridge": mem.delete("zigbee_bridge_coverage_v1"); break;
          case "receipt": mem.delete("zigbee_mobile_receipt_v1"); break;
          case "entry": r.entry = "b".repeat(32); break;
          case "incident": b.id = r.id = "replacement"; break;
          case "since": b.since = --r.since; break;
          case "issued": b.issued = ++r.issued; break;
          case "accepted": r.accepted++; break;
          case "checked": b.checked = wall + 1; break;
          case "expires": b.expires = wall; break;
          case "reminder": b.reminder = wall; break;
          case "timeout": wall = b.expires; break;
          case "rollback": wall--; break;
          case "outage": mem.set("zigbee_bridge_outage_v1","-"); break;
          case "lost-proof": monitor.stores.memoryOnly.clear(); break;
        }
      }
      return lifecycle(normalized,monitor,{...nodeMock,log(){}},globals,wall)?.[0]?.[0];
    };
    assert.equal(scan("setup_retry",210000),undefined);
    if (phase === "loaded") assert.equal(scan("setup_retry",231000).payload.mobile_notification,false);
    const {payload} = scan(phase,232000,true);
    assert.equal(payload.mobile_notification,change !== "intact",phase + " " + change);
    assert.equal(payload.persistent_notification_operation,phase === "loaded" ? "dismiss" : "create");
  }
  assert.equal(bridge.issued, now + 230000);
  assert.equal(bridge.entry, fixtureEntry);
  for (const alternative of [undefined,"bad","b".repeat(32),fixtureEntry]) {
    setBinding(sharedState, alternative);
    track({...outage,zigbee_event:"none",zigbee_now:now+230500}, unknownFlow, nodeMock, sharedState);
    assert.equal(coverage(),undefined,"a changed binding must not inherit an old receipt");
  }
}
// Exercise actual MQTT normalization, storage, dispatch, acceptance and both decisions.
for (const phase of ["setup_retry","loaded"]) for (const mode of [
  "before","exact","after","tick","unbounded","repeated","disconnected","online","missing","session","gap"
]) {
  const radio = context({persistent:{zigbee_monitor_policy_v2:{version:2,...defaults}}});
  const globals = context();
  setBinding(globals, fixtureEntry);
  followed(globals);
  const inject = (at, fields) => storeObservation(normalizeObservation({
    monitor_now:now+at,topic:"zigbee2mqtt/bridge/state",retain:false,...fields
  },radio,nodeMock,globals),radio,nodeMock,globals);
  inject(0,{payload:{state:"offline",...(mode === "unbounded" ? {} : {expires_at:now+35000})}});
  const down = networkCycle(radio,now+30000);
  const call = networkNotification(down,radio,nodeMock,globals);
  track(down,radio,nodeMock,globals);
  const current = () => globals.get("zigbee_bridge_coverage_v1","memoryOnly");
  const deadline = now + (mode === "unbounded" ? 60000 : 35000);
  assert.equal(current().expires,deadline);
  setBinding(globals,"b".repeat(32));
  const delivery = {status:"accepted",source:"monitoramento_zigbee",channel:"mobile",recipient:"resident_primary"};
  receipt({...call,notification_delivery:{...delivery,accepted_at:now+30050}},radio,nodeMock,globals);
  setBinding(globals,fixtureEntry);
  receipt({...call,notification_delivery:{...delivery,accepted_at:deadline}},radio,nodeMock,globals);
  assert.equal(globals.get("zigbee_mobile_receipt_v1","memoryOnly"),undefined);
  receipt({...call,notification_delivery:{status:"accepted",source:"monitoramento_zigbee",
    channel:"mobile",recipient:"resident_primary",accepted_at:now+30050}},radio,nodeMock,globals);
  const monitor = context({persistent:{global_observer_policy_v1:{version:1,complete:true,status_confirm_seconds:20,reminder_hours:6}}});
  const scan = (state,time,change) => {
    const msg = scanRead({config_entries:[{entry_id:fixtureEntry,domain:"smlight",state,...unreachable}]
    },monitor,nodeMock,globals,time);
    if (change) {
      const obs = radio.get("zigbee_bridge_observation","memoryOnly");
      if (mode === "tick" || mode === "unbounded") {
        track(networkCycle(radio,time),radio,nodeMock,globals);
        assert.equal(current().expires,deadline);
      }
      if (mode === "disconnected") inject(33000,{status:{text:"disconnected"}});
      if (mode === "online") inject(33000,{payload:"online"});
      if (mode === "repeated") inject(33000,{payload:"offline"});
      if (mode === "missing") delete obs.direct;
      if (mode === "session") obs.session = "another";
      if (mode === "gap") obs.changed_at++;
      if (["missing","session","gap","online","disconnected","repeated"].includes(mode)) {
        assert.equal(["missing","session","gap"].includes(mode) || !current(),true);
        track(down,radio,nodeMock,globals);
        assert.equal(current(),undefined,mode);
      }
      time = deadline + (mode === "before" ? -1 : mode === "after" ? 1 : 0);
      if (["missing","session","gap","online","disconnected","repeated"].includes(mode)) time = now+34000;
    }
    return getFunction("global_observer_integration_lifecycle")(msg,monitor,{...nodeMock,log(){}},globals,time)?.[0]?.[0];
  };
  assert.equal(scan("setup_retry",now+5000),undefined);
  if (phase === "loaded") assert.equal(scan("setup_retry",now+31000).payload.mobile_notification,false);
  const {payload} = scan(phase,now+32000,true);
  assert.equal(payload.mobile_notification,mode !== "before",phase + " " + mode);
  assert.equal(payload.persistent_notification_operation,phase === "loaded" ? "dismiss" : "create");
}
// Production cadence with the monitor past startup grace. Scan before the tick at a tie.
{
  const tick = Number(byId.get("zigbee_tick").repeat) * 1000;
  const scan = Number(byId.get("global_observer_integration_tick").repeat) * 1000;
  const confirm = Number(byId.get("global_observer_policy_default_confirm").payload);
  assert.deepEqual([tick,scan,confirm],[10000,60000,60]);
  for (const mode of ["continuous","no-expiry","renewed","shorter","expired","gap","lost-ack","rebound","online"]) {
    for (const offset of [0,15000,30000,45000,59999,60000]) {
      const radio = context({persistent:{zigbee_monitor_policy_v2:{version:2,...defaults}},
        memoryOnly:{zigbee_boot_at:now-300000,zigbee_bridge_observation:{tick_at:now-tick}}});
      const globals = context();
      setBinding(globals,fixtureEntry);
      followed(globals);
      const monitor = context({persistent:{global_observer_policy_v1:{
        version:1,complete:true,status_confirm_seconds:confirm,reminder_hours:6
      }}});
      const check = (state,time) => {
        const msg = scanRead({config_entries:[{entry_id:fixtureEntry,domain:"smlight",state,...unreachable}]
        },monitor,nodeMock,globals,now+time);
        return getFunction("global_observer_integration_lifecycle")(msg,monitor,
          {...nodeMock,log(){}},globals,now+time)?.[0]?.[0];
      };
      const sample = (time,state,expiry) => {
        const msg = normalizeObservation({monitor_now:now+time,topic:"zigbee2mqtt/bridge/state",
          retain:false,payload:{state,...(expiry ? {expires_at:now+expiry} : {})}},radio,nodeMock,globals);
        assert.ok(storeObservation(msg,radio,nodeMock,globals));
        assert.equal(globals.get("zigbee_bridge_coverage_v1","memoryOnly"),undefined);
        track(networkCycle(radio,now+time),radio,nodeMock,globals);
      };
      sample(0,"offline",mode === "no-expiry" ? null : mode === "expired" ? 60000 : 240000);
      const timeline = new Set([offset,offset+scan,offset+2*scan,45000]);
      for (let t=tick;t<=offset+2*scan;t+=tick) timeline.add(t);
      const covered = ["continuous","no-expiry","renewed"].includes(mode);
      let sent = 0;
      for (const t of [...timeline].sort((a,b)=>a-b)) {
        if (t === offset) assert.equal(check("setup_retry",t),undefined);
        if (t === 45000) {
          if (mode === "renewed") sample(t,"offline",300000);
          if (mode === "shorter") sample(t,"offline",60000);
          if (mode === "online") sample(t,"online",240000);
          if (mode === "lost-ack") globals.stores.memoryOnly.delete("zigbee_mobile_receipt_v1");
          if (mode === "rebound") setBinding(globals,"b".repeat(32));
        }
        if (t === offset+scan || t === offset+2*scan) {
          const opening = t === offset+scan;
          const notice = check(opening ? "setup_retry" : "loaded",t);
          const out = getFunction("global_observer_dispatch_guard")(notice,monitor,nodeMock,globals);
          assert.equal(!!out[0],!covered,[mode,offset,t].join("/"));
          assert.equal(out[1].payload.persistent_notification_operation,opening ? "create" : "dismiss");
        }
        if (!t || t%tick || (mode === "gap" && t>=40000)) continue;
        const msg = networkCycle(radio,now+t,false,undefined,true);
        track(msg,radio,nodeMock,globals);
        if (msg.zigbee_event === "network_down" && msg.zigbee_raw_state === "offline") {
          assert.equal(t,30000);
          sent++;
          const call = networkNotification(msg,radio,nodeMock,globals);
          receipt({...call,notification_delivery:{status:"accepted",source:"monitoramento_zigbee",
            channel:"mobile",recipient:"resident_primary",accepted_at:now+t+50}},radio,nodeMock,globals);
        }
        const proof = globals.get("zigbee_bridge_coverage_v1","memoryOnly");
        if (proof) {
          assert.equal(proof.issued,now+30000);
          if (mode !== "no-expiry") assert.ok(proof.expires <= now+240000);
        }
      }
      assert.equal(sent,1);
    }
  }
}
// The wall clock goes back while the bridge is down. The first failure of the outage may stay silent; one that
// follows a recovery never does. The order comes from the scans, so the size and the moment do not matter.
for (const back of [0,1,59,61,235,3600]) for (const moment of [-3,1,20,31,100,175]) for (const swapped of [false,true]) {
  const radio = context({persistent:{zigbee_monitor_policy_v2:{version:2,...defaults}},memoryOnly:{zigbee_boot_at:now-3600000}});
  const globals = context();
  setBinding(globals,fixtureEntry);
  const monitor = context({persistent:{global_observer_policy_v1:{version:1,complete:true,status_confirm_seconds:60,reminder_hours:6}}});
  const pushes = [];
  const wall = second => now + (second - (second >= moment ? back : 0)) * 1000;
  const fact = (second,fields) => storeObservation(normalizeObservation({monitor_now:wall(second),
    topic:"zigbee2mqtt/bridge/state",retain:false,...fields},radio,nodeMock,globals),radio,nodeMock,globals);
  fact(-120,{topic:undefined,status:{text:"connected",fill:"green"}});
  for (let second=-115; second<=480; second+=5) {
    if (second === 0) fact(0,{payload:"offline"});
    if (second % 10 === 0) {
      const cycle = networkCycle(radio,wall(second),false,undefined,true);
      if (cycle) {
        track(cycle,radio,nodeMock,globals);
        if (cycle.zigbee_event === "network_down" && cycle.zigbee_raw_state === "offline")
          receipt({...networkNotification(cycle,radio,nodeMock,globals),notification_delivery:{status:"accepted",source:"monitoramento_zigbee",
            channel:"mobile",recipient:"resident_primary",accepted_at:wall(second)}},radio,nodeMock,globals);
      }
    }
    if ((second + 115) % 60 === 0) {
      const state = second < 50 || (second >= 170 && second < 230) || second >= 400 ? "loaded" : "setup_retry";
      // The previous version made this scan: it leaves its own mark and no history.
      if (swapped && second === 185) {
        const kept = monitor.get("global_flow_observer_integrations_v1","persistent");
        Object.assign(kept,{last_scan_at:wall(second),incidents:{}});
        continue;
      }
      const msg = scanRead({config_entries:[{entry_id:fixtureEntry,domain:"smlight",state,...unreachable}]},monitor,nodeMock,globals,wall(second));
      for (const {payload} of getFunction("global_observer_integration_lifecycle")(msg,monitor,{...nodeMock,log(){}},globals,wall(second))?.[0] ?? [])
        if (payload.mobile_notification) pushes.push([second,payload.observer_kind]);
    }
  }
  const label = [back,moment,swapped].join("/");
  assert.equal(pushes.filter(([second,kind]) => kind === "integration_failure" && second > 230).length,1,label);
  assert.equal(pushes.filter(([second,kind]) => kind === "integration_recovery" && second > 400).length,1,label);
  if (!back) assert.equal(pushes.filter(([second]) => second < 170).length,0,"the bridge notice covers the first failure");
}
// A connection attempt read before the outage belongs to a failure that may be older than it.
for (const attempt of ["setup_in_progress","not_loaded","loaded"]) {
  const globals = context(), target = context();
  followed(globals);
  const read = state => scanRead({config_entries:[{entry_id:fixtureEntry,domain:"smlight",state,...unreachable}]},target,nodeMock,globals,now);
  read(attempt);
  globals.set("zigbee_bridge_outage_v1","mark","memoryOnly");
  read("setup_retry");
  assert.equal(globals.get(historyKey,"memoryOnly").began,attempt === "loaded" ? "mark" : "-",attempt);
}
// A lost, slow or repeated answer, uncertain beats or an outage too recent for the timer's answer go to the phone.
for (const mode of ["regular","lost","slow","slow before","few","many","stopped","young","late second","changed second"]) {
  const globals = context(), target = context();
  globals.set("zigbee_bridge_outage_v1","mark","memoryOnly");
  followed(globals);
  const normalize = readSteps;
  const read = {config_entries:[{entry_id:fixtureEntry,domain:"smlight",state:"setup_retry",...unreachable}]};
  const history = () => globals.get(historyKey,"memoryOnly");
  if (mode === "slow before") globals.get("smlight_timer_v1","memoryOnly").slow = true;
  if (mode === "lost") globals.set("smlight_request_v1","unanswered","memoryOnly");
  setBeat(globals,100+({few:4,many:8,stopped:0}[mode] ?? 6),mode === "young" ? 104 : 0);
  const [, again] = normalize({payload:now - (mode === "slow" ? 5001 : 0),...structuredClone(read)},target,nodeMock,globals,now);
  assert.equal(history()?.began,["regular","late second","changed second"].includes(mode) ? "mark" : mode === "young" ? "-" : undefined,mode);
  if (mode === "late second") {
    globals.set("smlight_request_v1","newer","memoryOnly");
    const kept = structuredClone(history());
    assert.equal(normalize({...again,...structuredClone(read)},target,nodeMock,globals,now),null);
    assert.deepEqual(history(),kept,"an old answer changes nothing");
    continue;
  }
  if (mode === "changed second") globals.set("zigbee_bridge_outage_v1","another","memoryOnly");
  assert.equal(normalize({...again,...structuredClone(read)},target,nodeMock,globals,now),null);
  assert.equal(history().born,mode === "changed second" ? "another" : ["regular","young"].includes(mode) ? "-" : "mark",mode);
}
// The store drops a fact older than the last one. A dropped "online" still ends the silence of that outage.
{
  const radio = context({persistent:{zigbee_monitor_policy_v2:{version:2,...defaults}}});
  const globals = context();
  followed(globals);
  const fact = (at,payload) => storeObservation(normalizeObservation({monitor_now:at,topic:"zigbee2mqtt/bridge/state",
    retain:false,payload},radio,nodeMock,globals),radio,nodeMock,globals);
  fact(now,"offline");
  const first = outageMark(globals);
  assert.equal(typeof first,"string");
  fact(now+1000,"offline");
  assert.equal(outageMark(globals),first,"a repeated state keeps its outage");
  assert.equal(fact(now-10000,"online"),null);
  assert.equal(outageMark(globals),"-");
  assert.equal(radio.get("zigbee_bridge_observation","memoryOnly").state,"offline");
  // Messages that never reach the store end it too: source clock ahead, expired, repeated or retained.
  for (const drop of [{payload:{state:"online",timestamp:now+9000}},{payload:{state:"online",expires_at:now-1}},
    {payload:"online",dup:true},{payload:"online",retain:true}]) {
    globals.set("zigbee_bridge_outage_v1","x","memoryOnly");
    assert.equal(normalizeObservation({monitor_now:now+1500,topic:"zigbee2mqtt/bridge/state",retain:false,...drop},radio,nodeMock,globals),null);
    assert.equal(outageMark(globals),"-");
  }
  fact(now+2000,"offline");
  assert.equal(outageMark(globals),"-","the ended outage does not come back");
}
track(result, flow, nodeMock, shared);
const evidence = shared.get("zigbee_bridge_coverage_v1","memoryOnly");
assert.equal(evidence.id, result.zigbee_state.incident_id);
const sent = structuredClone(result);
sent.notification_delivery = {status:"accepted", source:"monitoramento_zigbee", channel:"mobile",
  recipient:"resident_primary", accepted_at:now+40100};
for (const patch of [{status:"failed"}, {simulated:true}, {recipient:"resident_secondary"}, {channel:"persistent"}]) {
  receipt({...sent, notification_delivery:{...sent.notification_delivery,...patch}}, flow, nodeMock, shared);
}
receipt({...sent, _zigbee_test:true}, flow, nodeMock, shared);
assert.equal(shared.get("zigbee_mobile_receipt_v1","memoryOnly"), undefined);
receipt(sent, flow, nodeMock, shared);
assert.equal(shared.get("zigbee_mobile_receipt_v1","memoryOnly").id, evidence.id);
track({...result,zigbee_state:{...result.zigbee_state,raw_state:"unknown"}}, flow, nodeMock, shared);
assert.equal(shared.get("zigbee_bridge_coverage_v1","memoryOnly"), undefined);
assert.match(networkDown.translations.en.message, /Bridge reported offline/);
assert.equal(networkCycle(flow, now + 41000).zigbee_event, "none", "offline repetido não duplica");
result = networkCycle(flow, now + 40000 + 86400000);
assert.equal(result.zigbee_event, "network_reminder", "lembrete exato em 24 h");
const delayed = context();
receipt({...sent,notification_delivery:{...sent.notification_delivery,accepted_at:result.zigbee_now+1}}, flow, nodeMock, delayed);
assert.equal(delayed.get("zigbee_mobile_receipt_v1","memoryOnly"), undefined);
assert.equal(networkCycle(flow, now + 40001 + 86400000).zigbee_event, "none", "lembrete não duplica");
observe(flow, "online", now + 50000 + 86400000);
assert.equal(networkCycle(flow, now + 109000 + 86400000).zigbee_state.phase, "recovering");
result = networkCycle(flow, now + 110000 + 86400000);
track(result, flow, nodeMock, shared);
assert.equal(shared.get("zigbee_bridge_coverage_v1","memoryOnly"), undefined);
const late = context();
receipt(sent, flow, nodeMock, late);
assert.equal(late.get("zigbee_mobile_receipt_v1","memoryOnly"), undefined);
assert.equal(result.zigbee_event, "network_recovery", "limite exato de 60 s confirma retorno");
assert.equal(networkNotification(result, flow, nodeMock, globalMock).notification.dismiss_id, "zigbee_network_failure");
assert.equal(expandPublications(result, flow, nodeMock, globalMock)[0].length, 3);

observe(flow, "offline", now + 120000 + 86400000);
result = networkCycle(flow, now + 150000 + 86400000);
assert.equal(result.zigbee_event, "network_down");
const restarted = context({ persistent: {
  zigbee_monitor_policy_v2: flow.get("zigbee_monitor_policy_v2", "persistent"),
  zigbee_network_monitor_state_v1: flow.get("zigbee_network_monitor_state_v1", "persistent"),
  zigbee_network_monitor_history_v1: flow.get("zigbee_network_monitor_history_v1", "persistent"),
}, memoryOnly: { zigbee_bridge_observation: { state: "offline", changed_at: now + 120000 + 86400000 } } });
assert.equal(networkCycle(restarted, now + 151000 + 86400000).zigbee_event, "none", "restart não duplica queda");
observe(restarted, "online", now + 160000 + 86400000);
assert.equal(networkCycle(restarted, now + 220000 + 86400000).zigbee_event, "network_recovery");

// Planned maintenance: a stop during the host window is held, bounded, and a
// return inside the window produces neither alert nor recovery notice.
assert.match(byId.get("zigbee_network_failure_stable").property, /zigbee_maintenance_hold != true/);
const planned = context({ persistent: { zigbee_monitor_policy_v2: { version: 2, ...defaults } } });
const window = (at, active = true) => ({ active, observed_at: at });
observe(planned, "online", now, true);
networkCycle(planned, now, true);
observe(planned, "offline", now + 1000, true);
assert.equal(networkCycle(planned, now + 120000, true, window(now + 100000)).zigbee_event, "none", "manutenção segura a queda");
assert.equal(networkCycle(planned, now + 400000, true, window(now + 390000)).zigbee_state.incident_open, false);
observe(planned, "online", now + 410000, true);
let plannedResult = networkCycle(planned, now + 480000, true, window(now + 470000, false));
assert.equal(plannedResult.zigbee_event, "none", "volta dentro da manutenção não notifica");
assert.equal(plannedResult.zigbee_state.phase, "online");
observe(planned, "offline", now + 500000, true);
assert.equal(networkCycle(planned, now + 600000, true, window(now + 400000)).zigbee_event, "network_down", "fato de manutenção velho não segura");
const longPlanned = context({ persistent: { zigbee_monitor_policy_v2: { version: 2, ...defaults } } });
observe(longPlanned, "offline", now, true);
assert.equal(networkCycle(longPlanned, now + 1799000, true, window(now + 1790000)).zigbee_event, "none");
assert.equal(networkCycle(longPlanned, now + 1800000, true, window(now + 1790000)).zigbee_event, "network_down", "manutenção acima de 30 min alerta");
const afterPlanned = context({ persistent: { zigbee_monitor_policy_v2: { version: 2, ...defaults } } });
observe(afterPlanned, "offline", now, true);
assert.equal(networkCycle(afterPlanned, now + 200000, true, window(now + 190000)).zigbee_event, "none");
assert.equal(networkCycle(afterPlanned, now + 230000, true, window(now + 220000, false)).zigbee_event, "network_down", "ainda offline após a manutenção alerta");

const restored = context();
restore({ payload: { last_outage: new Date(0).toISOString(), last_recovery: new Date(120000).toISOString(), last_outage_duration_s: 120 } }, restored, nodeMock, globalMock);
assert.equal(restored.get("zigbee_network_monitor_history_v1", "persistent").last_outage_duration_s, 120);

function componentCycle(targetFlow, availability, at, testMode = false) {
  let current = load({ topic: "zigbee2mqtt/example_component/availability", payload: availability, monitor_now: at, _zigbee_test: testMode }, targetFlow, nodeMock, globalMock);
  current = normalizeComponent(current, targetFlow, nodeMock, globalMock);
  assert.equal(current.zigbee_component_valid, true);
  current = readComponent(current, targetFlow, nodeMock, globalMock);
  current.zigbee_component_event = "none";
  if (current.zigbee_component_availability === "offline") {
    current.zigbee_component_action = current.zigbee_component_current.offline ? "touch" : "open";
    if (!current.zigbee_component_current.offline) current.zigbee_component_event = "down";
  } else {
    current.zigbee_component_action = current.zigbee_component_current.offline ? "recover" : "baseline";
    if (current.zigbee_component_current.offline) current.zigbee_component_event = "recovery";
  }
  return mutateComponent(current, targetFlow, nodeMock, globalMock);
}
const componentFlow = context({ persistent: { zigbee_monitor_policy_v2: { version: 2, ...defaults } } });
result = componentCycle(componentFlow, "offline", now);
assert.equal(result.zigbee_component_event, "down");
const componentDown = componentNotification(result, componentFlow, nodeMock, globalMock).notification;
assert.match(componentDown.id, /^zigbee_component_example_component_/);
assert.match(componentDown.translations.en.message, /example_component.*went offline/);
assert.equal(componentDown.severity, "warning");
assert.equal(componentCycle(componentFlow, "offline", now + 1000).zigbee_component_event, "none", "componente duplicado é suprimido");
let reminderInput = load({ monitor_now: now + 86400000 }, componentFlow, nodeMock, globalMock);
let reminders = expandReminders(reminderInput, componentFlow, nodeMock, globalMock)[0];
assert.equal(reminders.length, 1);
result = reminders[0];
assert.equal(result.zigbee_now >= result.zigbee_component_next_reminder_ms, true);
result.zigbee_component_action = "reminder";
result.zigbee_component_event = "reminder";
result = mutateComponent(result, componentFlow, nodeMock, globalMock);
const componentReminder = componentNotification(result, componentFlow, nodeMock, globalMock).notification;
assert.match(componentReminder.title, /continua/);
assert.equal(componentReminder.id, componentDown.id, "o lembrete mantém o ID do alerta inicial");
assert.match(componentReminder.translations.en.message, /at least 24 hours/);
assert.equal(componentCycle(componentFlow, "online", now + 86401000).zigbee_component_event, "recovery");
assert.equal(componentCycle(componentFlow, "online", now + 86402000).zigbee_component_event, "none");
assert.equal(normalizeComponent({ topic: "zigbee2mqtt/example_component/state", payload: "offline" }, componentFlow, nodeMock, globalMock).zigbee_component_valid, false);
assert.equal(normalizeObservation({ payload: "unknown" }, flow, nodeMock, globalMock), null);

function routeErrorCycle(targetFlow, at, testMode = false) {
  let current = load({
    payload: { level: "error", message: "Publish 'set' 'state' to 'teste_rota' failed: NWK_NO_ROUTE (0xcd)" },
    monitor_now: at, _zigbee_test: testMode,
  }, targetFlow, nodeMock, globalMock);
  current = normalizeRouteError(current, targetFlow, nodeMock, globalMock);
  assert.equal(current.zigbee_route_valid, true);
  current = readRoute(current, targetFlow, nodeMock, globalMock);
  if (current.zigbee_route_native.unresolved) {
    current.zigbee_route_action = "touch"; current.zigbee_route_event = "none";
  } else if (!current.zigbee_route_current.incident_open) {
    current.zigbee_route_action = "open";
    current.zigbee_route_event = "route_failure";
  } else if (current.zigbee_route_native.terminal && current.zigbee_route_current.attempts < current.policy.route_recovery_max_attempts && current.zigbee_route_now >= current.zigbee_route_deadline) {
    current.zigbee_route_action = "retry";
    current.zigbee_route_event = "route_retry";
  } else {
    current.zigbee_route_action = "touch";
    current.zigbee_route_event = "none";
  }
  return mutateRoute(current, targetFlow, nodeMock, globalMock);
}
function routeResponse(targetFlow, transaction, status, at) {
  let current = load({ topic: "zigbee2mqtt/bridge/response/device/configure", payload: { status, transaction, ...(status === "error" ? { error: "NWK_NO_ROUTE" } : {}) }, monitor_now: at }, targetFlow, nodeMock, globalMock);
  current = normalizeRouteResponse(current, targetFlow, nodeMock, globalMock);
  assert.equal(current.zigbee_route_response_valid, true);
  current.zigbee_route_action = status === "ok" ? "verify" : "recovery_failed";
  current.zigbee_route_event = status === "ok" ? "none" : "route_recovery_failed";
  return mutateRoute(current, targetFlow, nodeMock, globalMock);
}
const routeFlow = context({ persistent: { zigbee_monitor_policy_v2: { version: 2, ...defaults } } });
result = routeErrorCycle(routeFlow, now, true);
assert.equal(result.zigbee_route_event, "route_failure");
assert.equal(result.zigbee_route_current.attempts, 1);
assert.match(result.zigbee_route_transaction, /^nodered-zigbee-route-test-/);
const routeDown = routeNotification(result, routeFlow, nodeMock, globalMock).notification;
assert.match(routeDown.message, /recuperação automática foi iniciada/);
assert.match(routeDown.translations.en.message, /NWK_NO_ROUTE.*Recovery started/);
let request = buildRouteRequest(structuredClone(result), routeFlow, nodeMock, globalMock);
assert.equal(request.topic, "zigbee2mqtt/bridge/request/networkmap");
assert.equal(request.payload.type, "raw");
assert.equal(request.payload.routes, true);
assert.equal(byId.get("zigbee_route_recovery_mqtt").retain, "false");
assert.equal(routeErrorCycle(routeFlow, now + 1000, true).zigbee_route_event, "none", "NWK duplicado é suprimido");
let scanResponse = normalizeRouteResponse({ topic: "zigbee2mqtt/bridge/response/networkmap", payload: { status: "ok", transaction: request.payload.transaction }, monitor_now: now + 1500 }, routeFlow, nodeMock, globalMock);
assert.equal(scanResponse.zigbee_route_response_valid, true);
let configureRequest = buildConfigureRequest(scanResponse, routeFlow, nodeMock, globalMock);
assert.equal(configureRequest.topic, "zigbee2mqtt/bridge/request/device/configure");
assert.equal(configureRequest.payload.id, "teste_rota");
assert.equal(configureRequest.payload.transaction, request.payload.transaction);
assert.equal(byId.get("zigbee_route_configure_mqtt").retain, "false");
result = routeResponse(routeFlow, configureRequest.payload.transaction, "error", now + 2000);
assert.equal(result.zigbee_route_current.phase, "failed");
assert.equal(routeNotification(result, routeFlow, nodeMock, globalMock), null, "tentativa intermediária não notifica");
assert.equal(routeErrorCycle(routeFlow, now + 899999, true).zigbee_route_event, "none", "cooldown impede retry antecipado");
result = routeErrorCycle(routeFlow, now + 902000, true);
assert.equal(result.zigbee_route_event, "route_retry");
assert.equal(result.zigbee_route_current.attempts, 2);
request = buildRouteRequest(structuredClone(result), routeFlow, nodeMock, globalMock);
scanResponse = normalizeRouteResponse({ topic: "zigbee2mqtt/bridge/response/networkmap", payload: { status: "ok", transaction: request.payload.transaction }, monitor_now: now + 902500 }, routeFlow, nodeMock, globalMock);
assert.equal(scanResponse.zigbee_route_response_valid, true);
configureRequest = buildConfigureRequest(scanResponse, routeFlow, nodeMock, globalMock);
result = routeResponse(routeFlow, configureRequest.payload.transaction, "ok", now + 903000);
assert.equal(result.zigbee_route_current.incident_open, true);
assert.equal(result.zigbee_route_event, "none");
assert.equal(routeNotification(result, routeFlow, nodeMock, globalMock), null, "configure ok não é recuperação comprovada");
const interruptedRouteFlow = context({ persistent: { zigbee_monitor_policy_v2: { version: 2, ...defaults } } });
result = routeErrorCycle(interruptedRouteFlow, now, true);
assert.equal(result.zigbee_route_current.phase, "scanning");
assert.equal(result.zigbee_route_current.next_retry_at, new Date(now + 900000).toISOString());
assert.equal(routeErrorCycle(interruptedRouteFlow, now + 899999, true).zigbee_route_event, "none", "operação sem resposta respeita cooldown");
result = routeErrorCycle(interruptedRouteFlow, now + 900001, true);
assert.equal(result.zigbee_route_event, "none", "prazo não prova término de operação nativa");
assert.equal(result.zigbee_route_current.attempts, 1);
assert.equal(result.zigbee_route_current.native_completion_state, "unknown");
assert.ok(result.zigbee_route_current.pending_transaction);
assert.equal(normalizeRouteError({ payload: { level: "error", message: "unrelated" } }, routeFlow, nodeMock, globalMock).zigbee_route_valid, false);
assert.equal(normalizeRouteResponse({ topic: "zigbee2mqtt/bridge/response/networkmap", payload: { status: "ok", transaction: "external" } }, routeFlow, nodeMock, globalMock).zigbee_route_response_valid, false);

const testFlow = context({ persistent: { zigbee_monitor_policy_v2: { version: 2, ...defaults } } });
observe(testFlow, "offline", now, true);
result = networkCycle(testFlow, now + 30000, true);
assert.equal(result._zigbee_test, true);
assert.equal(testFlow.get("zigbee_network_monitor_state_v1", "persistent"), undefined, "teste não altera produção");
dry(result, testFlow, nodeMock, globalMock);
assert.equal(testFlow.get("zigbee_monitor_last_dry_run_v1__test")?.dispatched, undefined);
assert.equal(testFlow.get("zigbee_last_dry_run_v1__test").dispatched, false);
assert.deepEqual(byId.get("zigbee_notification_test_gate").wires[0], ["zigbee_notification_dry_out"]);
assert.deepEqual(byId.get("zigbee_publication_test_gate").wires[0], ["zigbee_publication_dry_out"]);
assert.deepEqual(byId.get("zigbee_route_recovery_test_gate").wires[0], ["zigbee_route_recovery_dry_out"]);
assert.deepEqual(byId.get("zigbee_route_configure_test_gate").wires[0], ["zigbee_route_configure_dry_out"]);
assert.equal(byId.get("zigbee_mqtt_publish").retain, "true");
assert.equal(byId.get("zigbee_tick").repeat, "10");
const discovery = getFunction("zigbee_discovery")({}, flow, nodeMock, globalMock);
assert.equal(discovery[0].length, 2);
assert.match(discovery[0][0].payload, /node_red_zigbee_network/);
const maxFunctionSize = Math.max(...tabNodes.filter((node) => node.type === "function").map((node) => node.func.length));
for (const node of tabNodes.filter(n => n.type === "function")) {
  const limit = ["zigbee_route_state_mutate", "zigbee_network_state_read"].includes(node.id) ? 4000 : 2000;
  assert.ok(node.func.length < limit, `JavaScript residual grande: ${node.id} (${node.func.length})`);
}

console.log("Zigbee monitor visual flow tests passed.");
