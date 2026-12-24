#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import { runPeopleVisualEvents } from "./visual-flow-test-harness.mjs";
import { installPeopleLocationRefresh } from "./install-people-location-refresh.mjs";

const flows = JSON.parse(
  fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"),
);
const byId = new Map(flows.map((node) => [node.id, node]));
{
  const regenerated = structuredClone(flows);
  installPeopleLocationRefresh(regenerated);
  for (const node of regenerated) {
    const original = byId.get(node.id);
    if (!original) continue;
    for (const field of ["x", "y", "w", "h"]) {
      assert.deepEqual(node[field], original[field], `refresh generator preserves approved ${field}: ${node.id}`);
    }
  }
}
const LOCATION_POLICY = {
  version: 1,
  owner: "node_red",
  complete: true,
  near_home_radius_m: 350,
  location_fresh_minutes: 15,
  source_report_fresh_minutes: 75,
  recency_tie_seconds: 60,
  max_gps_accuracy_m: 100,
  vehicle_location_fresh_minutes: 30,
  movement_threshold_m: 250,
  home_radius_m: 100,
  arrival_recovery_minutes: 10,
  local_excursion_minutes: 90,
  arrival_dedupe_minutes: 10,
  primary_home_grace_minutes: 10,
  external_cycle_confirm_seconds: 60,
  wake_ring_refresh_delay_seconds: 45,
  wake_ring_refresh_repeat_seconds: 60,
  future_tolerance_seconds: 60,
  vehicle_signal_fresh_minutes: 5,
  vehicle_recovery_hours: 24,
};
const SECURITY_LIGHT_POLICY = {
  version: 1,
  owner: "node_red",
  complete: true,
  physical_fresh_seconds: 120,
  recovery_request_throttle_seconds: 30,
  off_grace_seconds: 90,
  backstop_minutes: 15,
  post_off_cooldown_minutes: 5,
  lifecycle_retention_hours: 24,
  deadline_slack_minutes: 1,
  unavailable_dedupe_seconds: 10,
  cooldown_max_minutes: 30,
};
let clock = Date.parse("2026-09-10T21:00:00.000Z");
const originalNow = Date.now;
Date.now = () => clock;

function memory(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get: (key) => values.get(key),
    set: (key, value) => values.set(key, value),
    values,
  };
}

function runtimeGlobal(policyOverrides = {}) {
  return memory({
    location_policy_v1: { ...LOCATION_POLICY, ...policyOverrides },
    security_light_policy_v1: SECURITY_LIGHT_POLICY,
    publicBindings: {
      roles: {
        resident_primary: {
          source_alias: "example_primary",
          display_name: "Example Primary",
        },
        resident_secondary: {
          source_alias: "example_secondary",
          display_name: "Example Secondary",
        },
      },
    },
  });
}

function runSecurityArrival(message, flow, globalContext = runtimeGlobal()) {
  let msg = run("security_visual_arrival_facts", message, flow, globalContext);
  if (!msg._light_arrival.direction_and_arrival_valid) {
    msg = run("security_light_arrival_direction_blocked_v1", msg, flow, globalContext);
  } else {
    msg = run("security_visual_arrival_pending", msg, flow, globalContext);
    if (msg._light_arrival.logic_ready) {
      msg = run("security_visual_arrival_ready", msg, flow, globalContext);
    } else if (msg._light_arrival.recovery_needed && msg._light_arrival.recovery_allowed) {
      msg = run("security_visual_arrival_recovery", msg, flow, globalContext);
    } else if (msg._light_arrival.recovery_needed) {
      msg = run("security_visual_arrival_throttled", msg, flow, globalContext);
    } else {
      msg = run("security_visual_arrival_pending_only", msg, flow, globalContext);
    }
  }
  return run("62f77a1ad440639d", msg, flow, globalContext);
}

function runSecurityContext(message, flow, globalContext = runtimeGlobal()) {
  let msg = run("security_visual_context_cache", message, flow, globalContext);
  msg = run("security_visual_pending_validate", msg, flow, globalContext);
  if (msg._light_context.replay_ready) {
    msg = run("security_visual_replay_build", msg, flow, globalContext);
  }
  return run("48a5f40d806f6950", msg, flow, globalContext);
}

function run(id, msg, flow = memory(), globalContext = runtimeGlobal()) {
  const target = byId.get(id);
  assert(target?.type === "function", `Function node ausente: ${id}`);
  const execute = new Function(
    "msg",
    "node",
    "context",
    "flow",
    "global",
    "env",
    "setTimeout",
    "clearTimeout",
    target.func,
  );
  return execute(
    msg,
    { warn() {}, error() {}, log() {}, status() {} },
    {},
    flow,
    globalContext,
    { get: (key) => ({ HOME_LAT: "0", HOME_LON: "0", GATE_LAT: "0", GATE_LON: "0" })[key] },
    setTimeout,
    clearTimeout,
  );
}

function runVehicleLifecycle(message, flow = memory(), globalContext = runtimeGlobal()) {
  let msg = run("vehicle_visual_test_adapter", message, flow, globalContext);
  msg = run("vehicle_visual_normalize", msg, flow, globalContext);
  msg = run("vehicle_visual_movement", msg, flow, globalContext);
  msg = run("vehicle_visual_state_load", msg, flow, globalContext);
  const data = msg._vehicle;
  const near = data.location.ready && (
    (data.location.gate_distance_m !== null &&
      data.location.gate_distance_m <= data.policy.near_home_radius_m) ||
    (data.location.distance_m !== null &&
      data.location.distance_m <= data.policy.near_home_radius_m) ||
    (data.location.distance_m === null && data.location.gate_distance_m === null &&
      data.location.state === "home")
  );
  const away = data.location.ready && (data.location.distance_m !== null
    ? data.location.distance_m > data.policy.home_radius_m
    : data.location.state === "not_home");
  if (data.engine_on) {
    data.in_use = true;
    data.in_use_reason = "known_engine_on";
  } else if (data.engine_off) {
    data.in_use = false;
    data.in_use_reason = "known_engine_off";
  } else if (data.recovery.in_use === true && away) {
    data.in_use = true;
    data.in_use_reason = "persisted_trip_revalidated_by_fresh_away_location";
  } else if (data.lock_fresh && data.unlocked && near) {
    data.in_use = false;
    data.in_use_reason = "fresh_home_unlocked_engine_pending";
  }
  msg = run("vehicle_visual_arrival_facts", msg, flow, globalContext);
  if (msg._vehicle.facts.arrival_eligible) {
    msg = run("vehicle_visual_arrival_build", msg, flow, globalContext);
    msg = run("vehicle_visual_arrival_dedupe", msg, flow, globalContext);
  } else if (msg._vehicle.facts.blocked_candidate) {
    msg = run("vehicle_visual_blocked_build", msg, flow, globalContext);
  }
  msg = run("vehicle_visual_state_finalize", msg, flow, globalContext);
  msg = run("vehicle_visual_evidence_read", msg, flow, globalContext);
  if (msg._vehicle.evidence.awaiting && msg._vehicle.evidence.confirmed) {
    msg = run("vehicle_visual_evidence_confirm", msg, flow, globalContext);
  }
  return run("092625f2eb5cc156", msg, flow, globalContext);
}

function iso(ageMs = 0) {
  return new Date(clock - ageMs).toISOString();
}

function tracker(
  entityId,
  state,
  { ageMs = 0, accuracy = 10, distanceM = 1000, coordinates = true } = {},
) {
  const attributes = {
    gps_accuracy: String(accuracy),
    location_observed_at: iso(ageMs),
    source_reported_at: iso(Math.min(ageMs, 60_000)),
  };
  if (coordinates) {
    attributes.latitude = String(distanceM / 111_200);
    attributes.longitude = "0";
  }
  return {
    entity_id: entityId,
    state,
    attributes,
    last_changed: iso(ageMs),
    last_updated: iso(Math.min(ageMs, 60_000)),
  };
}

function input(primary, fallback, source = "refresh") {
  const homePrimary = tracker("device_tracker.mobile_secondary_source_1", "home", { distanceM: 20 });
  const homeFallback = tracker("device_tracker.mobile_secondary_source_2", "home", { distanceM: 20 });
  return {
    payload: {
      event: source === "refresh" ? "context_snapshot" : "location_update",
      source,
      trigger_entity: primary.entity_id,
      trigger_state: primary.state,
      trigger_prev_state: "not_home",
      resident_primary: primary,
      resident_primary_icloud: fallback,
      resident_secondary: homePrimary,
      resident_secondary_icloud: homeFallback,
    },
  };
}

function select(message, flow = memory(), globalContext = runtimeGlobal()) {
  const normalized = run("people_location_observation_v1", message, flow, globalContext);
  const selected = run("people_location_select_v1", normalized, flow, globalContext);
  return run("people_location_classify_near_home_v1", selected, flow, globalContext);
}

const primaryId = "device_tracker.mobile_primary_source_1";
const fallbackId = "device_tracker.mobile_primary_source_2";

// Paired snapshots must emit the resident who moved, not just their wakeup source.
for (const rawZone of ["not_home", "location_update_inner_ring", "location_update_gate_ring"])
for (const wakeup of ["resident_primary", "resident_secondary", "refresh"]) {
  for (const arriving of ["resident_primary", "resident_secondary", "both"]) {
    const state = memory();
    const globals = runtimeGlobal();
    const call = (id, msg) => run(id, msg, state, globals);
    const paired = (primaryDistance, secondaryDistance, ageMs = 0) => {
      const message = input(
        tracker(primaryId, rawZone, { distanceM: primaryDistance, ageMs }),
        tracker(fallbackId, "unavailable", { coordinates: false }), wakeup,
      );
      message.payload.resident_secondary = tracker("device_tracker.mobile_secondary_source_1",
        rawZone, { distanceM: secondaryDistance, ageMs });
      message.payload.resident_secondary_icloud = tracker("device_tracker.mobile_secondary_source_2",
        "unavailable", { coordinates: false });
      return message;
    };
    runPeopleVisualEvents(call, paired(2000, 2000));
    clock += 60_000;
    runPeopleVisualEvents(call, paired(2000, 2000));
    clock += 60_000;
    const primaryDistance = arriving === "resident_secondary" ? 2000 : 300;
    const secondaryDistance = arriving === "resident_primary" ? 2000 : 300;
    const expected = arriving === "both" ? ["resident_primary", "resident_secondary"] : [arriving];
    const arrivals = runPeopleVisualEvents(call, paired(primaryDistance, secondaryDistance))
      .map((outputs) => outputs[1]).filter(Boolean);
    assert.deepEqual(arrivals.map((event) => event.payload.source).sort(), expected,
      `wakeup ${wakeup} must not consume ${arriving}'s transition`);
    for (const event of arrivals) {
      assert.equal(event.payload.arrival_stage, "approach");
      assert.equal(event.payload.arrival_previous_state, "not_home");
      assert.equal(event.payload.external_cycle_confirmed, true);
      // Continue through notification normalization, reservation and dry-run.
      event.payload.test_mode = true;
      event.policy = { version: 3, dedupe_ttl_ms: 600000, max_event_age_ms: 900000,
        future_tolerance_ms: 60000, service_retry_seconds: 60 };
      let notice = call("resident_notifications_prepare", event);
      for (const flag of ["arrival_contract_valid", "arrival_kind_valid", "arrival_returning",
        "arrival_cycle_confirmed", "arrival_event_time_valid"]) assert.equal(notice[flag], true, flag);
      notice.resident_recipient = event.payload.source === "resident_primary"
        ? "resident_secondary" : "resident_primary";
      notice = call("resident_notifications_state_read", notice);
      assert.equal(notice.notification_duplicate, false);
      notice = call("resident_notifications_state_write", notice);
      notice = call("resident_notifications_message_build", notice);
      assert.equal(call("resident_notifications_dry_run_terminal", notice), null);
      const result = state.get("resident_notifications_last_dry_run_v2__test")[notice.notification_delivery_id];
      assert.equal(result.simulated, true);
      assert.equal(result.dispatched, false);
      assert.equal(result.recipient, notice.resident_recipient);
    }
    assert.equal(runPeopleVisualEvents(call, paired(primaryDistance, secondaryDistance))
      .filter((outputs) => outputs[1]).length, 0, "paired callback must not duplicate arrivals");
    clock += 1000;
    const homes = runPeopleVisualEvents(call, paired(
      primaryDistance === 300 ? 20 : 2000, secondaryDistance === 300 ? 20 : 2000));
    assert.deepEqual(homes.map((outputs) => outputs[1]?.payload.source).filter(Boolean).sort(), expected);
    assert.ok(homes.filter((outputs) => outputs[1]).every((outputs) =>
      outputs[0].payload.confirmed_home_transition === true), "90 s refresh home trigger preserved");
  }
}

// Inner geofence is an observation source, never arrival authorization by name.
for (const scenario of ["outbound", "missing_coordinates", "bad_accuracy", "stale"]) {
  const state = memory();
  const globals = runtimeGlobal();
  const call = (id, msg) => run(id, msg, state, globals);
  const sample = (raw, options) => input(tracker(primaryId, raw, options),
    tracker(fallbackId, "unavailable", { coordinates: false }), "resident_primary");
  const startDistance = scenario === "outbound" ? 20 : 800;
  runPeopleVisualEvents(call, sample(startDistance === 20 ? "home" : "not_home", { distanceM: startDistance }));
  clock += 60_000;
  runPeopleVisualEvents(call, sample(startDistance === 20 ? "home" : "not_home", { distanceM: startDistance }));
  clock += 60_000;
  const results = runPeopleVisualEvents(call, sample("location_update_inner_ring", {
    distanceM: 300, coordinates: scenario !== "missing_coordinates",
    accuracy: scenario === "bad_accuracy" ? 999 : 10,
    ageMs: scenario === "stale" ? 16 * 60_000 : 0,
  }));
  assert.equal(results.filter((outputs) => outputs[1]).length, 0,
    `inner geofence must not authorize ${scenario}: ${JSON.stringify(results.map(x=>x[1]?.payload).filter(Boolean))}`);
}

// Reclassifying the same GPS observation cannot manufacture a trip home -> away -> home.
{
  const state = memory();
  const globals = runtimeGlobal();
  const call = (id, message) => run(id, message, state, globals);
  const sample = (distanceM, ageMs = 0) => input(
    tracker(primaryId, "home", { distanceM, ageMs }),
    tracker(fallbackId, "unavailable", { coordinates: false }),
    "resident_primary",
  );
  runPeopleVisualEvents(call, sample(20));
  clock += 11 * 60_000;
  const sameObservation = select(sample(2000, 11 * 60_000), state, globals);
  assert.equal(sameObservation.payload.trigger_prev_state, "home");
  assert.equal(sameObservation.payload.trigger_state, "not_home");
  assert.equal(sameObservation.payload.event, "context_update",
    "a zona recalculada sem GPS novo deve permanecer apenas contexto");
  assert.equal(sameObservation.payload.resident_primary_selected.attributes
    .canonical_observation_advanced, false);

  const lifecycleState = memory();
  const lifecycleCall = (id, message) => run(id, message, lifecycleState, globals);
  clock -= 11 * 60_000;
  runPeopleVisualEvents(lifecycleCall, sample(20));
  clock += 11 * 60_000;
  const replay = runPeopleVisualEvents(lifecycleCall, sample(2000, 11 * 60_000));
  assert.ok(replay.every((outputs) => !outputs[1]),
    "a reclassificacao da mesma observacao nao pode emitir chegada");
  clock += 61_000;
  const falseReturn = runPeopleVisualEvents(lifecycleCall, sample(20));
  assert.ok(falseReturn.every((outputs) => !outputs[1]),
    "a proxima posicao home nao pode completar uma viagem que nunca foi observada");
}

// A report-only reclassification must not consume the next physical return edge.
{
  const state = memory();
  const globals = runtimeGlobal();
  const call = (id, message) => run(id, message, state, globals);
  const sample = (distanceM, ageMs = 0) => input(
    tracker(primaryId, "location_update_notification_ring", { distanceM, ageMs }),
    tracker(fallbackId, "unavailable", { coordinates: false }),
    "resident_primary",
  );
  runPeopleVisualEvents(call, sample(2000));
  clock += 61_000;
  runPeopleVisualEvents(call, sample(2000));
  clock += 60_000;
  const reclassified = runPeopleVisualEvents(call, sample(300, 60_000));
  assert.ok(reclassified.every((outputs) => !outputs[1]),
    "a reclassificacao sem GPS novo nao pode publicar chegada");
  assert.equal(state.get("canonical_near_home_people_v1").resident_primary.state,
    "not_home", "a reclassificacao nao pode avancar a referencia direcional");

  clock += 60_000;
  const physicalReturn = runPeopleVisualEvents(call, sample(300));
  const arrivals = physicalReturn.map((outputs) => outputs[1]).filter(Boolean);
  assert.equal(arrivals.length, 1,
    "a observacao fisica seguinte deve preservar not_home -> near_home");
  assert.equal(arrivals[0].payload.arrival_previous_state, "not_home");
  assert.equal(arrivals[0].payload.arrival_stage, "approach");
  assert.equal(arrivals[0].payload.external_cycle_confirmed, true);
}

// Cross-resident dispatch still requires fresh evidence and a confirmed trip.
for (const [name, ageMs, elapsed] of [
  ["unconfirmed departure", 0, 1000],
  ["stale location", 16 * 60000, 17 * 60000],
  ["future location", -120000, 120000],
]) {
  const state = memory();
  const globals = runtimeGlobal();
  const call = (id, message) => run(id, message, state, globals);
  const message = input(tracker(primaryId, "not_home", { distanceM: 2000 }),
    tracker(fallbackId, "unavailable", { coordinates: false }), "resident_secondary");
  runPeopleVisualEvents(call, structuredClone(message));
  clock += elapsed;
  message.payload.resident_primary = tracker(primaryId, "near_home", { distanceM: 300, ageMs });
  const results = runPeopleVisualEvents(call, message);
  assert.ok(results.every((outputs) => !outputs[1] && !outputs[2]), name);
}

// Node-RED can interleave sibling messages between load and commit.
{
  const state = memory({ security_people_recovery_v1: {
    version: 1, arrival_armed: { resident_primary: true, resident_secondary: true },
    external_since: { resident_primary: clock - 120000, resident_secondary: clock - 120000 },
    recent_arrivals: {},
  } });
  const globals = runtimeGlobal();
  const call = (id, message) => structuredClone(run(id, message, state, globals));
  let messages = ["resident_primary", "resident_secondary"].map((role) => {
    const message = input(tracker(primaryId, "home", { distanceM: 20 }),
      tracker(fallbackId, "unavailable", { coordinates: false }), role);
    message.payload.trigger_prev_state = "not_home";
    message.payload.trigger_state = "home";
    for (const resident of ["resident_primary", "resident_secondary"]) {
      message.payload[resident + "_selected"] = message.payload[resident];
    }
    return message;
  });
  for (const id of ["people_visual_normalize", "people_visual_state_load", "people_visual_facts",
    "people_visual_arrival_gate", "people_visual_arrival_dedupe", "554cb653b2fa4504"]) {
    messages = messages.map((message) => call(id, message));
  }
  const saved = state.get("security_people_recovery_v1");
  assert.deepEqual(saved.arrival_armed, { resident_primary: false, resident_secondary: false });
  assert.equal(Object.keys(saved.recent_arrivals).length, 2);
}

{
  const controls = {
    near: byId.get("people_location_near_home_radius_v1"),
    home: byId.get("people_location_home_radius_v1"),
    localExcursion: byId.get("people_visual_local_excursion"),
  };
  assert.deepEqual(
    [controls.near.topic, controls.home.topic],
    ["near_home_radius_m", "home_radius_m"],
  );
  assert.deepEqual(
    [controls.near.payload, controls.home.payload],
    ["350", "100"],
  );
  assert.equal(controls.localExcursion.payload, "90");
  assert.equal(controls.localExcursion.topic, "local_excursion_minutes");
  assert.equal(byId.has("people_location_fast_refresh_radius_v1"), false);

  const policyContext = runtimeGlobal();
  const rejected = run(
    "people_location_policy_apply_v1",
    { topic: "near_home_radius_m", payload: 1600 },
    memory(),
    policyContext,
  );
  assert.equal(rejected, null);
  assert.equal(
    policyContext.get("location_policy_v1").near_home_radius_m,
    350,
    "um raio além do geofence técnico não pode substituir a política válida",
  );
}

{
  const legacyWakeRing = select(input(
    tracker(primaryId, "location_update_ring", { distanceM: 1450 }),
    tracker(fallbackId, "unavailable", { ageMs: 5 * 60_000, coordinates: false }),
    "resident_primary",
  ));
  assert.equal(
    legacyWakeRing.payload.trigger_state,
    "not_home",
    "o anel técnico de 1.500 m não pode antecipar near_home de 350 m",
  );
  const staleNamedZone = select(input(
    tracker(primaryId, "legacy_custom_zone", { distanceM: 1450 }),
    tracker(fallbackId, "unavailable", { ageMs: 5 * 60_000, coordinates: false }),
    "resident_primary",
  ));
  assert.equal(
    staleNamedZone.payload.trigger_state,
    "not_home",
    "um nome de zona bruto não pode escapar como estado canônico",
  );

  for (const [distanceM, expected] of [[349, "near_home"], [351, "not_home"], [650, "not_home"]]) {
    const result = select(input(
      tracker(primaryId, "location_update_ring", { distanceM }),
      tracker(fallbackId, "unavailable", { coordinates: false }),
      "resident_primary",
    ));
    assert.equal(result.payload.trigger_state, expected, `near_home at ${distanceM} m`);
  }

  const defaultBoundary = select(input(
    tracker(primaryId, "location_update_ring", { distanceM: 800 }),
    tracker(fallbackId, "unavailable", { ageMs: 5 * 60_000, coordinates: false }),
    "resident_primary",
  ));
  assert.equal(defaultBoundary.payload.trigger_state, "not_home");

  const widerBoundary = select(input(
    tracker(primaryId, "location_update_ring", { distanceM: 800 }),
    tracker(fallbackId, "unavailable", { ageMs: 5 * 60_000, coordinates: false }),
    "resident_primary",
  ), memory(), runtimeGlobal({ near_home_radius_m: 900 }));
  assert.equal(widerBoundary.payload.trigger_state, "near_home");

  const widerHome = select(input(
    tracker(primaryId, "location_update_ring", { distanceM: 120 }),
    tracker(fallbackId, "unavailable", { ageMs: 5 * 60_000, coordinates: false }),
    "resident_primary",
  ), memory(), runtimeGlobal({ home_radius_m: 150 }));
  assert.equal(widerHome.payload.trigger_state, "home");
}

{
  const selected = select(input(
    tracker(primaryId, "location_update_ring", { ageMs: 3 * 24 * 60 * 60_000, accuracy: 4 }),
    tracker(fallbackId, "home", { accuracy: 25, distanceM: 20 }),
  ));
  assert.equal(selected._canonical_locations.resident_primary.selected.entity.entity_id, fallbackId);
  assert.equal(selected._canonical_locations.resident_primary.reason, "fresh_location");
}

{
  const flow = memory();
  const changed = iso();
  const vehicleMessage = (distanceM) => ({
    payload: {
      event: "location_update",
      source: "vehicle_primary",
      trigger_state: "location_update_ring",
      trigger_prev_state: "not_home",
      vehicle_primary: tracker(
        "device_tracker.vehicle_primary",
        "location_update_ring",
        { distanceM },
      ),
      vehicle_primary_engine: { state: "on", last_updated: changed },
      vehicle_primary_lock: { state: "locked", last_updated: changed },
      vehicle_primary_last_updated: { state: changed, last_updated: changed },
    },
  });
  const far = run(
    "vehicle_primary_classify_near_home_v1",
    vehicleMessage(800),
    flow,
  );
  assert.equal(far.payload.vehicle_primary.state, "not_home");
  runVehicleLifecycle(far, flow);
  clock += 61_000;
  const near = run(
    "vehicle_primary_classify_near_home_v1",
    vehicleMessage(300),
    flow,
  );
  assert.equal(near.payload.trigger_prev_state, "not_home");
  assert.equal(near.payload.trigger_state, "near_home");
  const result = runVehicleLifecycle(near, flow);
  assert.equal(result[1].payload.arrival_stage, "approach");
}

{
  const selected = select(input(
    tracker(primaryId, "location_update_ring", { accuracy: 999 }),
    tracker(fallbackId, "home", { accuracy: 10, distanceM: 20 }),
  ));
  assert.equal(selected._canonical_locations.resident_primary.selected.entity.entity_id, fallbackId);
  assert.equal(selected._canonical_locations.resident_primary.reason, "reliable_coordinates");
}

// Replay the published selector and the MQTT message builder in memory.
{
  const minute = 60_000;
  for (const [label, appAge, icloudAge, state, expectedSource, positionValid] of [
    ['both fresh and equivalent', minute, minute, 'not_home', 'Home Assistant App', true],
    ['App expired and iCloud fresh', 16 * minute, minute, 'not_home', 'iCloud', true],
    ['both expired', 17 * minute, 16 * minute, 'not_home', 'iCloud', false],
    ['both unavailable', minute, minute, 'unavailable', 'Home Assistant App', false],
  ]) {
    const message = select(input(tracker(primaryId, state, {ageMs: appAge}),
      tracker(fallbackId, state, {ageMs: icloudAge})));
    const [messages] = run('people_location_publish_state_v1', message, memory());
    const receipt = JSON.parse(messages.find(item => item.topic === 'smart_home/location/resident_primary/attributes').payload);
    assert.equal(receipt.selected_location_source, expectedSource, label);
    assert.equal(receipt.location_fresh, positionValid, label);
    assert.equal('latitude' in receipt, positionValid, label);
  }

  const flow = memory();
  const app = tracker(primaryId, 'not_home', {ageMs: 18 * minute});
  const repeat = tracker(fallbackId, 'not_home', {ageMs: 16 * minute});
  const original = select(input(app, repeat), flow)._canonical_locations.resident_primary.selected;
  repeat.last_updated = repeat.attributes.source_reported_at = iso();
  const republished = select(input(app, repeat), flow)._canonical_locations.resident_primary.selected;
  assert.equal(republished.observed_at, original.observed_at);
  assert.equal(republished.reported_at, clock);
  assert.equal(republished.fresh, false);
}

// Out-of-range coordinates are not a position: they behave exactly like missing
// coordinates (distance unknown), never as an absurd distance from home (~10 000 km).
{
  const fallback = () => tracker(fallbackId, "unavailable", { ageMs: 5 * 60_000, coordinates: false });
  const broken = tracker(primaryId, "home", { accuracy: 10 });
  broken.attributes.latitude = "95";
  const invalid = select(input(broken, fallback(), "resident_primary"));
  const missing = select(input(tracker(primaryId, "home", { coordinates: false }), fallback(), "resident_primary"));
  assert.equal(invalid.payload.trigger_state, missing.payload.trigger_state);
  assert.doesNotMatch(JSON.stringify(invalid), /"canonical_distance_home_m":\d{6,}/);
}

// A source can move backward in observation time when the newer GPS becomes
// unreliable. Keep this visible: accepting the newer raw HOME state here would
// weaken the physical arrival gate, while consumers reject the older snapshot.
{
  const state = memory();
  select(input(
    tracker(primaryId, "not_home", { accuracy: 10, distanceM: 2000 }),
    tracker(fallbackId, "home", { ageMs: 90_000, accuracy: 10, distanceM: 20 }),
  ), state);
  const switched = select(input(
    tracker(primaryId, "home", { accuracy: 999, distanceM: 20 }),
    tracker(fallbackId, "home", { ageMs: 90_000, accuracy: 10, distanceM: 20 }),
  ), state);
  assert.equal(switched._canonical_locations.resident_primary.selected.entity.entity_id, fallbackId);
  assert.equal(switched._canonical_locations.resident_primary.selected.observed_at, clock - 90_000);
  assert.equal(switched.payload.resident_primary_selected.attributes.canonical_observation_advanced, false);
}

{
  const selected = select(input(
    tracker(primaryId, "not_home", { accuracy: 50 }),
    tracker(fallbackId, "home", { ageMs: 2 * 60_000, accuracy: 4, distanceM: 20 }),
  ));
  assert.equal(selected._canonical_locations.resident_primary.selected.entity.entity_id, primaryId);
}

{
  const selected = select(input(
    tracker(primaryId, "location_update_ring", { ageMs: 5_000, accuracy: 10 }),
    tracker(fallbackId, "home", { accuracy: 4, distanceM: 20 }),
  ));
  assert.equal(selected._canonical_locations.resident_primary.selected.entity.entity_id, fallbackId);
  assert.equal(selected._canonical_locations.resident_primary.reason, "better_accuracy_within_tie");
}

{
  const selected = select(input(
    tracker(primaryId, "home", { ageMs: 98 * 60_000, accuracy: 20, distanceM: 20 }),
    tracker(fallbackId, "unavailable", { ageMs: 55 * 60_000, coordinates: false }),
  ));
  assert.equal(selected._canonical_locations.resident_primary.selected.entity.entity_id, primaryId);
}

{
  const flow = memory();
  const before = select(input(
    tracker(primaryId, "not_home", { distanceM: 2000 }),
    tracker(fallbackId, "home", { ageMs: 5 * 60_000, distanceM: 20 }),
  ), flow);
  assert.equal(before.payload.event, "context_snapshot");
  clock += 30_000;
  const approaching = tracker(primaryId, "location_update_ring", { distanceM: 300 });
  const current = select(input(
    approaching,
    tracker(fallbackId, "home", { ageMs: 5 * 60_000, distanceM: 20 }),
    "resident_primary",
  ), flow);
  assert.equal(current.payload.trigger_prev_state, "not_home");
  assert.equal(current.payload.trigger_state, "near_home");
  assert.equal(current.payload.trigger_entity, "device_tracker.resident_primary_location");

  const published = run("people_location_publish_state_v1", structuredClone(current), flow);
  const primaryStateMessage = published[0].find(
    (message) => message.topic === "smart_home/location/resident_primary/state",
  );
  assert.equal(primaryStateMessage.payload, "near_home");
  const primaryState = JSON.parse(published[0].find(
    (message) => message.topic === "smart_home/location/resident_primary/attributes",
  ).payload);
  assert.equal(primaryState.decision_owner, "node_red");
  assert.equal(primaryState.state, "near_home");
  assert.equal(primaryState.raw_location_state, "location_update_ring");
  assert.equal(primaryState.home_radius_m, 100);
  assert.equal(primaryState.near_home_radius_m, 350);
  assert.equal(primaryState.selected_location_source, "Home Assistant App");
  assert.equal(primaryState.location_fresh_minutes, 15);
  assert.equal(primaryState.source_report_fresh_minutes, 75);
  assert.equal(primaryState.location_sources[0].position_fresh, true);
  assert.equal(primaryState.location_sources[0].reporting_fresh, true);
  assert.equal(primaryState.location_sources[0].reliable_coordinates, true);
}

{
  const stale = select(input(
    tracker(primaryId, "home", { ageMs: 25 * 60_000, distanceM: 20 }),
    tracker(fallbackId, "location_update_ring", { ageMs: 20 * 60_000, distanceM: 429 }),
    "resident_primary",
  ));
  const published = run("people_location_publish_state_v1", structuredClone(stale), memory());
  const stateMessage = published[0].find(
    (message) => message.topic === "smart_home/location/resident_primary/state",
  );
  const attributes = JSON.parse(published[0].find(
    (message) => message.topic === "smart_home/location/resident_primary/attributes",
  ).payload);
  assert.equal(stateMessage.payload, "unavailable");
  assert.equal(attributes.state, "unavailable");
  assert.equal(attributes.raw_location_state, "location_update_ring");
  assert.equal(attributes.location_fresh, false);
  assert.equal("latitude" in attributes, false);
  assert.equal("longitude" in attributes, false);
  assert.equal("gps_accuracy" in attributes, false);
}

{
  const people = byId.get("554cb653b2fa4504");
  const vehicle = byId.get("092625f2eb5cc156");
  const peopleClassifier = byId.get("people_location_classify_near_home_v1");
  const vehicleClassifier = byId.get("vehicle_primary_classify_near_home_v1");
  assert.doesNotMatch(people.func, /mergeTrackers|TRACKER_SELECTION_VERSION/);
  assert.ok(people.func.length < 4500, "persistência e merge de eventos concorrentes devem permanecer pequenos");
  assert.ok(vehicle.func.length < 4000, "finalizador do veículo deve ser pequeno");
  assert.match(byId.get("people_visual_normalize").func, /policy\.home_radius_m/);
  assert.match(byId.get("people_visual_facts").func, /external_cycle_confirm_seconds/);
  assert.match(byId.get("vehicle_visual_normalize").func, /location_policy_v1/);
  assert.match(byId.get("vehicle_visual_arrival_facts").func, /external_cycle_confirm_seconds/);
  assert.match(byId.get("vehicle_visual_movement").func, /movement_threshold_m/);
  assert.equal(byId.get("people_visual_decision").type, "switch");
  assert.equal(byId.get("vehicle_visual_engine_on").type, "switch");
  assert.equal(byId.get("vehicle_visual_evidence_confirmed").type, "switch");
  assert.match(peopleClassifier.func, /location_update_ring/);
  assert.match(vehicleClassifier.func, /location_update_ring/);
  assert.doesNotMatch(
    byId.get("402fd0cc609443b7").func,
    /people_fast_refresh_radius_m|FAST_REFRESH_RADIUS_M/,
  );
  assert.doesNotMatch(byId.get("402fd0cc609443b7").func, /nearest_distance_m <= 2000/);
  assert.equal(byId.get("4189bb901d6a15c4").outputOnlyOnStateChange, false);
  assert.equal(byId.get("bc70805a5fe2f35d").outputOnlyOnStateChange, false);
  assert.equal(byId.get("people_visual_external_confirm").topic, "external_cycle_confirm_seconds");
  assert.equal(byId.get("people_visual_external_confirm").payload, "60");
  assert.equal(byId.get("people_visual_wake_ring_delay").topic,
    "wake_ring_refresh_delay_seconds");
  assert.equal(byId.get("people_visual_wake_ring_delay").payload, "45");
  assert.equal(byId.get("people_visual_wake_ring_repeat").topic,
    "wake_ring_refresh_repeat_seconds");
  assert.equal(byId.get("people_visual_wake_ring_repeat").payload, "60");

  const flow = memory({ vehicle_primary_arrival_armed: true });
  const changed = iso();
  const rawVehicleResult = {
    payload: {
      event: "location_update",
      source: "vehicle_primary",
      trigger_state: "not_home",
      trigger_prev_state: "not_home",
      vehicle_primary: tracker("device_tracker.vehicle_primary", "not_home", { distanceM: 300 }),
      vehicle_primary_engine: { state: "on", last_updated: changed },
      vehicle_primary_lock: { state: "locked", last_updated: changed },
      vehicle_primary_last_updated: { state: changed, last_updated: changed },
    },
  };
  const classifiedVehicleResult = run(
    "vehicle_primary_classify_near_home_v1",
    rawVehicleResult,
    flow,
  );
  const vehicleResult = runVehicleLifecycle(classifiedVehicleResult, flow);
  assert.equal(vehicleResult[1].payload.arrival_stage, "approach");
  assert.equal(vehicleResult[0].payload.context.movement_threshold_m, 250);
}

{
  const flow = memory({
    people_arrival_armed: { resident_primary: true, resident_secondary: false },
  });
  select(input(
    tracker(primaryId, "not_home", { distanceM: 2000 }),
    tracker(fallbackId, "unavailable", { coordinates: false }),
    "resident_primary",
  ), flow);
  clock += 1000;
  let ring = select(input(
    tracker(primaryId, "location_update_ring", { distanceM: 1450 }),
    tracker(fallbackId, "unavailable", { coordinates: false }),
    "resident_primary",
  ), flow);
  assert.equal(ring.payload.trigger_state, "not_home",
    "anel técnico não pode se tornar near_home fora do raio canônico");
  assert.equal(ring.payload.trigger_raw_prev_state, "not_home");
  assert.equal(ring.payload.trigger_raw_state, "location_update_ring");
  assert.equal(ring.payload.event, "location_update",
    "entrada nova no anel precisa alcançar a decisão de sondas");
  ring = run("people_visual_test_adapter", ring, flow);
  ring = run("people_visual_normalize", ring, flow);
  ring = run("people_visual_state_load", ring, flow);
  ring = run("people_visual_facts", ring, flow);
  assert.equal(ring._people.facts.wake_ring_entry, true);
  assert.equal(ring._people.facts.external_cycle_confirmed, true);
  assert.equal(ring._people.facts.approach_entry, false,
    "anel técnico não pode publicar aproximação sozinho");
  const probes = run("people_visual_wake_ring_refresh_build", ring, flow);
  assert.equal(probes[0].delay, 45_000);
  assert.equal(probes[1].delay, 105_000);
  assert.deepEqual(probes.map((probe) => probe.payload.refresh_probe), [1, 2]);
  assert.ok(probes.every((probe) =>
    probe.payload.kind === "arrival_location_refresh" &&
    probe.payload.source === "resident_primary"));
  const noArrival = run("554cb653b2fa4504", structuredClone(ring), flow);
  assert.equal(noArrival[1], null,
    "anel fora de near_home não pode emitir contrato de chegada");
  const unarmed = structuredClone(ring);
  unarmed._people.facts.external_cycle_confirmed = false;
  assert.deepEqual(
    run("people_visual_wake_ring_refresh_build", unarmed, flow),
    [null, null],
    "anel sem ciclo externo confirmado não pode consultar localização",
  );
  const dryRunRing = structuredClone(ring);
  dryRunRing._people.test_mode = true;
  const dryRunProbes = run("people_visual_wake_ring_refresh_build", dryRunRing, flow);
  assert.ok(dryRunProbes.every((probe) =>
    probe.delay === 1 && probe.payload.simulated === true &&
    probe.payload.dispatched === false));

  clock += 1000;
  const repeatedRing = select(input(
    tracker(primaryId, "location_update_ring", { distanceM: 1400 }),
    tracker(fallbackId, "unavailable", { coordinates: false }),
    "resident_primary",
  ), flow);
  assert.equal(repeatedRing.payload.event, "context_update",
    "atualização dentro do mesmo anel não pode reagendar as duas sondas");
  assert.deepEqual(
    byId.get("people_visual_arrival_refresh_in").links.sort(),
    [
      "people_visual_wake_ring_first_out",
      "people_visual_wake_ring_second_out",
      "security_visual_people_refresh_out",
    ].sort(),
  );
}

{
  const flow = memory({
    people_arrival_armed: { resident_primary: true, resident_secondary: false },
  });
  select(input(
    tracker(primaryId, "not_home", { distanceM: 2000 }),
    tracker(fallbackId, "unavailable", { coordinates: false }),
    "resident_primary",
  ), flow);
  clock += 1000;
  let nearRing = select(input(
    tracker(primaryId, "location_update_ring", { distanceM: 300 }),
    tracker(fallbackId, "unavailable", { coordinates: false }),
    "resident_primary",
  ), flow);
  assert.equal(nearRing.payload.trigger_state, "near_home");
  nearRing = run("people_visual_test_adapter", nearRing, flow);
  nearRing = run("people_visual_normalize", nearRing, flow);
  nearRing = run("people_visual_state_load", nearRing, flow);
  nearRing = run("people_visual_facts", nearRing, flow);
  assert.equal(nearRing._people.facts.approach_entry, true,
    "posição atual dentro de 350 m deve continuar gerando aproximação");
  assert.equal(nearRing._people.facts.wake_ring_entry, false,
    "posição já canônica em near_home não precisa das sondas do anel");
}

{
  const sync = byId.get("555422f47d3a742b");
  assert.deepEqual(sync.wires, [["people_visual_vehicle_refresh_recheck"]]);
  assert.deepEqual(
    byId.get("people_visual_vehicle_refresh_recheck_in").wires,
    [["402fd0cc609443b7"]],
  );
  assert.equal(byId.get("402fd0cc609443b7").outputs, 3);
  assert.match(
    byId.get("people_visual_primary_icloud_update").data,
    /"role":"resident_primary","action":"refresh_location"/,
  );
  assert.match(
    byId.get("people_visual_secondary_icloud_update").data,
    /"role":"resident_secondary","action":"refresh_location"/,
  );
  for (const role of ["primary", "secondary"]) {
    const request = JSON.parse(byId.get(`people_visual_${role}_icloud_update`).data);
    assert.deepEqual(request.data, { recover_session: true }, "canonical refresh authorizes bounded saved-session recovery");
    assert.doesNotMatch(JSON.stringify(request), /password|token|verification_code/);
  }
  const notificationTab = byId.get("resident_notifications_tab");
  assert.equal(
    flows.filter((node) => node.z === notificationTab.id && node.type === "server-state-changed").length,
    0,
  );
}

{
  assert.equal(byId.get("security_light_arrival_direction_gate_v1").type, "switch");
  assert.equal(byId.get("security_visual_arrival_logic_ready").type, "switch");
  assert.equal(byId.get("security_visual_replay_ready").type, "switch");
  assert.match(byId.get("security_visual_arrival_pending").func, /arrival_recovery_ms/);
  assert.match(byId.get("security_visual_pending_validate").func, /resident_left_approach_zone/);
  assert.doesNotMatch(byId.get("security_visual_pending_validate").func, /vehicle_left_approach_zone/);
  assert.doesNotMatch(byId.get("62f77a1ad440639d").func, /arrival_recovery_minutes/);
}

{
  const start = clock;
  const flow = memory({
    people_context_v1: {
      ready: true,
      resident_secondary: {
        ready: true,
        stale: false,
        state: "near_home",
        current_home: false,
        updated_at: start,
      },
    },
    vehicle_primary_context_v1: {
      ready: false,
      lighting_ready: false,
      engine_state_valid: false,
      engine_on: null,
      in_use: null,
      location: { ready: true, stale: false, state: "near_home" },
      updated_at: start,
    },
    sun_ready: true,
    sun_below_horizon: true,
    light_reconciled: true,
    security_light_physical_state: "off",
    security_light_physical_observed_at: start,
  });
  const prepared = runSecurityArrival({
    payload: {
      kind: "arrival",
      source: "resident_secondary",
      arrival_source_type: "person",
      arrival_stage: "approach",
      arrival_previous_state: "not_home",
      arrival_direction: "returning",
      external_cycle_confirmed: true,
      event_at: start,
    },
  }, flow);
  assert.equal(prepared[0], null);
  assert.equal(
    flow.get("security_light_pending_arrival_v1").expires_at,
    start + 90 * 60_000,
  );

  clock = start + 151_000;
  const recovered = runSecurityContext({
    payload: {
      kind: "vehicle_primary_context",
      updated_at: clock,
      context: {
        ready: true,
        lighting_ready: true,
        engine_state_valid: true,
        engine_on: true,
        in_use: true,
        location: { ready: true, stale: false, state: "near_home" },
        updated_at: clock,
      },
    },
  }, flow);
  assert(recovered[2], "a chegada deve sobreviver aos 150 s de recovery do Bluelink");
  assert.equal(recovered[2].payload.arrival_replayed_after_context_recovery, true);
}

{
  const published = run("vehicle_location_panel_publish_v1", {
    payload: {
      kind: "vehicle_primary_context",
      context: {
        current_location_since: clock - 60_000,
        movement_threshold_m: 250,
        location: {
          state: "home",
          latitude: 0,
          longitude: 0,
          gps_accuracy: 12,
          updated_at: clock,
          ready: true,
          stale: false,
        },
      },
    },
  });
  assert.equal(published[0].length, 3);
  const trackerMessage = published[0].find(
    (message) => message.topic === "smart_home/location/vehicle_primary/state",
  );
  assert(trackerMessage);
  assert.equal(trackerMessage.payload, "home");
  const trackerState = JSON.parse(published[0].find(
    (message) => message.topic === "smart_home/location/vehicle_primary/attributes",
  ).payload);
  assert.equal(trackerState.state, "home");
  assert.equal(trackerState.decision_owner, "node_red");
  assert.equal(trackerState.location_fresh, true);
  assert.equal(trackerState.latitude, 0);

  const stalePublished = run("vehicle_location_panel_publish_v1", {
    payload: {
      kind: "vehicle_primary_context",
      context: {
        current_location_since: clock - 60_000,
        movement_threshold_m: 250,
        location: {
          state: "not_home",
          latitude: null,
          longitude: null,
          gps_accuracy: 0,
          updated_at: clock,
          ready: false,
          stale: true,
        },
      },
    },
  });
  assert.equal(stalePublished[0].find(
    (message) => message.topic === "smart_home/location/vehicle_primary/state",
  ).payload, "unavailable");
  const staleTracker = JSON.parse(stalePublished[0].find(
    (message) => message.topic === "smart_home/location/vehicle_primary/attributes",
  ).payload);
  assert.equal(staleTracker.state, "unavailable");
  assert.equal("latitude" in staleTracker, false);
  assert.equal("longitude" in staleTracker, false);

  const oldParkedPublished = run("vehicle_location_panel_publish_v1", {
    payload: {
      kind: "vehicle_primary_context",
      context: {
        current_location_since: clock - 3_600_000,
        movement_threshold_m: 250,
        location: {
          state: "unavailable",
          latitude: null,
          longitude: null,
          gps_accuracy: null,
          updated_at: clock,
          ready: false,
          stale: true,
        },
        last_confirmed_location: {
          state: "home",
          latitude: 0,
          longitude: 0,
          gps_accuracy: 12,
          updated_at: clock - 3_600_000,
        },
      },
    },
  });
  assert.equal(oldParkedPublished[0].find(
    (message) => message.topic === "smart_home/location/vehicle_primary/state",
  ).payload, "home");
  const oldParkedTracker = JSON.parse(oldParkedPublished[0].find(
    (message) => message.topic === "smart_home/location/vehicle_primary/attributes",
  ).payload);
  assert.equal(oldParkedTracker.state, "home");
  assert.equal(oldParkedTracker.location_fresh, false);
  assert.equal(oldParkedTracker.latitude, 0);
  assert.equal(oldParkedTracker.longitude, 0);

  const discovery = run("people_location_build_discovery_v1", {});
  const discoveryByTopic = new Map(
    discovery[0].map((message) => [message.topic, JSON.parse(message.payload)]),
  );
  assert.equal(
    discoveryByTopic.get("homeassistant/device_tracker/resident_primary_location/config")
      ?.default_entity_id,
    "device_tracker.resident_primary_location",
  );
  assert.equal(
    discoveryByTopic.get("homeassistant/device_tracker/resident_primary_location/config")
      ?.name,
    null,
  );
  assert.equal(
    discoveryByTopic.get("homeassistant/device_tracker/resident_primary_location/config")
      ?.has_entity_name,
    true,
  );
  assert.equal(
    discoveryByTopic.get("homeassistant/device_tracker/resident_primary_location/config")
      ?.device?.name,
    "Example Primary",
  );
  assert.equal(
    discoveryByTopic.get("homeassistant/device_tracker/resident_primary_location/config")
      ?.json_attributes_topic,
    "smart_home/location/resident_primary/attributes",
  );
  assert.equal(
    "value_template" in discoveryByTopic.get(
      "homeassistant/device_tracker/resident_primary_location/config",
    ),
    false,
  );
  assert.equal(
    discoveryByTopic.get("homeassistant/device_tracker/resident_secondary_location/config")
      ?.default_entity_id,
    "device_tracker.resident_secondary_location",
  );
  assert.equal(
    discoveryByTopic.get("homeassistant/device_tracker/resident_secondary_location/config")
      ?.device?.name,
    "Example Secondary",
  );
  assert.equal(
    discoveryByTopic.get(
      "homeassistant/device_tracker/vehicle_primary_location_nodered/config",
    )?.default_entity_id,
    "device_tracker.vehicle_primary_location_nodered",
  );
  assert.equal(
    discoveryByTopic.get(
      "homeassistant/device_tracker/vehicle_primary_location_nodered/config",
    )?.json_attributes_topic,
    "smart_home/location/vehicle_primary/attributes",
  );
  assert.equal(
    discoveryByTopic.get(
      "homeassistant/device_tracker/vehicle_primary_location_nodered/config",
    )?.name,
    null,
  );
  assert.equal(
    discoveryByTopic.get(
      "homeassistant/device_tracker/vehicle_primary_location_nodered/config",
    )?.has_entity_name,
    true,
  );
  assert.equal(
    discoveryByTopic.get(
      "homeassistant/device_tracker/vehicle_primary_location_nodered/config",
    )?.device?.name,
    "Creta",
  );
  assert.equal(
    discoveryByTopic.get(
      "homeassistant/sensor/vehicle_primary_location_since_nodered/config",
    )?.default_entity_id,
    "sensor.vehicle_primary_location_since_nodered",
  );
}

{
  const locationComponent = fs.readFileSync(
    new URL("../../homeassistant/custom_components/public_bindings/__init__.py", import.meta.url),
    "utf8",
  );
  const locationHelpers = fs.readFileSync(
    new URL("../../homeassistant/custom_components/public_bindings/location.py", import.meta.url),
    "utf8",
  );
  const vehicleControls = fs.readFileSync(
    new URL("../../homeassistant/packages/vehicle_primary_controls.yaml", import.meta.url),
    "utf8",
  );
  const vehicleDashboard = fs.readFileSync(
    new URL("../../homeassistant/dashboards/vehicle_primary.yaml", import.meta.url),
    "utf8",
  );
  const locationDashboard = fs.readFileSync(
    new URL("../../homeassistant/dashboards/location.yaml", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(locationComponent, /select_best_location|selection_mode/);
  assert.doesNotMatch(locationHelpers, /select_best_location/);
  assert.doesNotMatch(vehicleControls, /0\.0023|vehicle_primary_current_location_since/);
  assert.match(vehicleDashboard, /sensor\.vehicle_primary_location_since_nodered/);
  assert.match(vehicleDashboard, /device_tracker\.vehicle_primary_location_nodered/);
  assert.doesNotMatch(vehicleDashboard, /states\.device_tracker\.vehicle_primary\s/);
  assert.match(locationDashboard, /source\.reporting_fresh/);
  assert.match(locationDashboard, /source\.position_fresh/);
  assert.doesNotMatch(locationDashboard, /report_age|gps_age|4500|10800|900/);
}

// Independent notification boundary: real selection/lifecycle, both residents.
for (const role of ["resident_primary", "resident_secondary"]) {
  const state = memory();
  const globals = runtimeGlobal({ notification_approach_radius_m: 700, notification_return_progress_m: 150 });
  const call = (id, msg) => run(id, msg, state, globals);
  const step = (distance, options = {}) => {
    clock += 61000;
    const message = input(tracker(primaryId, "not_home", { distanceM: role === "resident_primary" ? distance : 20, ...options }),
      tracker(fallbackId, "unavailable", { coordinates: false }), role);
    if (role === "resident_secondary") {
      message.payload.resident_secondary = tracker("device_tracker.mobile_secondary_source_1", "not_home", { distanceM: distance, ...options });
      message.payload.resident_secondary_icloud = tracker("device_tracker.mobile_secondary_source_2", "unavailable", { coordinates: false });
    }
    return runPeopleVisualEvents(call, message);
  };
  const notices = results => results.map(row => row[4]).filter(Boolean);
  assert.equal(notices(step(20)).length, 0);
  assert.equal(notices(step(500)).length, 0, "outbound inside notification circle");
  assert.equal(notices(step(800)).length, 0, "outward crossing");
  assert.equal(notices(step(1000)).length, 0);
  const near = step(650);
  const early = notices(near);
  assert.equal(early.length, 1, "inward 700m crossing publishes notification");
  assert.equal(early[0].payload.notification_only, true);
  assert.equal(early[0].payload.source, role);
  assert.equal(near.filter(row => row[1] || row[2]).length, 0, "700m never emits lighting arrival");
  assert.equal(notices(step(600)).length, 0, "same approach once only");
  const later = notices(step(300));
  assert.equal(later.length, 1, "350m fallback still exists");
  assert.equal(later[0].payload.notification_cycle_id, early[0].payload.notification_cycle_id,
    "delivery dedupe shares identity across 700/350m");
  step(20);
  step(900);
  step(1000);
  const next = notices(step(600));
  assert.equal(next.length, 1);
  assert.notEqual(next[0].payload.notification_cycle_id, early[0].payload.notification_cycle_id);
}
for (const bad of [{ ageMs: 16 * 60000 }, { accuracy: 500 }, { coordinates: false }]) {
  const state = memory();
  const globals = runtimeGlobal({ notification_approach_radius_m: 700, notification_return_progress_m: 150 });
  const call = (id, msg) => run(id, msg, state, globals);
  const step = (distance, extra = {}) => {
    clock += 61000;
    return runPeopleVisualEvents(call, input(tracker(primaryId, "not_home", { distanceM: distance, ...extra }),
      tracker(fallbackId, "unavailable", { coordinates: false }), "resident_primary"));
  };
  step(1000); step(1100);
  assert.equal(step(650, bad).filter(row => row[4]?.payload?.notification_only).length, 0,
    "invalid GPS cannot authorize early notice");
  const home = step(20);
  assert.equal(home.filter(row => row[4]?.payload?.notification_only).length, 0,
    "direct HOME cannot fabricate anticipation");
}

// A bend inside 700 m notifies once; a later trip beyond 700 m notifies again.
for (const role of ["resident_primary", "resident_secondary"]) {
  const state = memory();
  const globals = runtimeGlobal({ notification_approach_radius_m: 700, notification_return_progress_m: 150 });
  const call = (id, msg) => run(id, msg, state, globals);
  const step = (meters) => {
    clock += 61000;
    const message = input(tracker(primaryId, "not_home", { distanceM: role === "resident_primary" ? meters : 20 }),
      tracker(fallbackId, "unavailable", { coordinates: false }), role);
    if (role === "resident_secondary") {
      message.payload.resident_secondary = tracker("device_tracker.mobile_secondary_source_1", "not_home", { distanceM: meters });
      message.payload.resident_secondary_icloud = tracker("device_tracker.mobile_secondary_source_2", "unavailable", { coordinates: false });
    }
    return runPeopleVisualEvents(call, message);
  };
  const notices = rows => rows.flatMap(row => [row[4]].flat()).filter(Boolean);
  step(20); step(180); step(400); step(500);
  const bend = step(280);
  const local = notices(bend);
  assert.equal(local.length, 1, "coming back 150 m from the farthest point notifies");
  assert.equal(local[0].payload.notification_only, true);
  assert(bend.some(row => row[1]), "the lighting arrival contract remains independent");
  assert.equal(notices([...step(360), ...step(800), ...step(1600), ...step(1000)]).length, 0);
  const returning = notices(step(650));
  assert.notEqual(returning[0].payload.notification_cycle_id, local[0].payload.notification_cycle_id,
    "the short notice must not consume the longer trip");
  assert.equal(returning.length, 1, "the actual inward crossing must still notify");
  assert.equal(returning[0].payload.notification_only, true);
  const home = notices(step(20));
  assert.equal(home.length, 1);
  assert.equal(home[0].payload.notification_cycle_id, returning[0].payload.notification_cycle_id);
  // Another short trip: early notice, then HOME with its own delivery identity.
  assert.equal(notices([...step(200), ...step(500), ...step(550)]).length, 0);
  const shortReturn = notices(step(380));
  assert.equal(shortReturn.length, 1);
  assert.equal(notices(step(360)).length, 0, "same short trip once only");
  const localHome = notices(step(20));
  assert.equal(localHome.length, 1);
  assert.equal(localHome[0].payload.arrival_stage, "home");
  assert.equal(shortReturn[0].payload.notification_cycle_id, localHome[0].payload.notification_cycle_id + ":short");
  assert.notEqual(localHome[0].payload.notification_cycle_id, home[0].payload.notification_cycle_id);
}

// Short trips: limits, invalid samples, saved cycles and rearm, both residents.
for (const role of ["resident_primary", "resident_secondary"]) {
  const journey = (overrides = {}) => {
    const state = memory();
    const globals = runtimeGlobal({ notification_approach_radius_m: 700, notification_return_progress_m: 150, ...overrides });
    const call = (id, msg) => run(id, msg, state, globals);
    const step = (meters, options = {}) => {
      clock += 61000;
      const message = input(tracker(primaryId, "not_home", { distanceM: role === "resident_primary" ? meters : 20, ...(role === "resident_primary" ? options : {}) }),
        tracker(fallbackId, "unavailable", { coordinates: false }), role);
      if (role === "resident_secondary") {
        message.payload.resident_secondary = tracker("device_tracker.mobile_secondary_source_1", "not_home", { distanceM: meters, ...options });
        message.payload.resident_secondary_icloud = tracker("device_tracker.mobile_secondary_source_2", "unavailable", { coordinates: false });
      }
      return runPeopleVisualEvents(call, message);
    };
    const walk = (...meters) => meters.flatMap(distance => step(distance))
      .flatMap(row => [row[4]].flat()).filter(item => item?.payload?.notification_only);
    return { state, globals, step, walk };
  };
  const count = (meters, overrides) => journey(overrides).walk(...meters).length;
  assert.equal(count([20, 200, 450, 550, 380, 360]), 1, "short trip notifies once");
  assert.equal(count([20, 200, 450, 550, 480, 390, 370]), 1, "progress adds up across samples");
  assert.equal(count([20, 200, 450, 550, 480, 420]), 0, "accumulated progress below the limit");
  assert.equal(count([20, 200, 450, 550, 650]), 0, "outbound trip");
  assert.equal(count([20, 200, 500, 550, 480, 540, 470, 550]), 0, "small moves at the destination");
  assert.equal(count([20, 200, 300, 340, 150]), 0, "never left near_home");
  assert.equal(count([20, 200, 500, 550, 401]), 0, "149 m is not enough");
  assert.equal(count([20, 200, 500, 550, 400]), 1, "150 m is enough");
  assert.equal(count([20, 200, 500, 550, 20]), 0, "HOME without an intermediate position is not anticipation");
  assert.equal(count([20, 200, 500, 550, 380], { notification_return_progress_m: undefined }), 0,
    "a policy saved before the parameter keeps the previous rule");
  assert.equal(count([20, 200, 500, 550, 380, 720, 690, 720, 600]), 2, "oscillation at 700 m adds no third notice");
  for (const top of [701, 800, 850, 851, 1000])
    assert.equal(count([20, 200, 500, 550, 380, top, 600]), 2, "the return beyond the radius still notifies");
  assert.equal(count([20, 300, 500, 350, 600, 690, 500]), 1, "an outbound bend notifies once");
  assert.equal(count([20, 200, 500, 550, 380, 851, 1000, 650]), 2, "a longer trip after the short notice notifies");
  assert.equal(count([20, 800, 1000, 650, 900, 1000, 650]), 1, "a long trip still notifies once");
  for (const bad of [{ ageMs: 16 * 60000 }, { accuracy: 500 }, { coordinates: false }]) {
    const trip = journey();
    trip.walk(20, 200, 500, 550);
    assert.equal(trip.step(380, bad).filter(row => row[4]?.payload?.notification_only).length, 0,
      "invalid GPS cannot authorize a short-trip notice");
  }
  const unarmed = journey({ external_cycle_confirm_seconds: 600 });
  assert.equal(unarmed.walk(20, 200, 500, 550, 380).length, 0, "unconfirmed trip");
  // Delivery through the real receipt. A local return shares the trip identity;
  // `pending` leaves it without an acknowledgement when the next notice arrives.
  const delivered = (meters, { local = false, pending = false } = {}) => {
    const trip = journey();
    const outbox = memory();
    const sent = [];
    const deliver = (payload, acknowledged = true) => {
      let msg = run("resident_notifications_prepare", { payload: structuredClone(payload) }, outbox, trip.globals);
      msg.resident_recipient = "other";
      // Each step takes 61 s, so a pending delivery needs a longer retry window here.
      msg.policy = { dedupe_ttl_ms: 600000, service_retry_seconds: pending ? 120 : 60 };
      msg = run("resident_notifications_state_read", msg, outbox, trip.globals);
      if (msg.notification_duplicate) return;
      msg = run("resident_notifications_state_write", msg, outbox, trip.globals);
      if (acknowledged) run("resident_notifications_delivery_ack", msg, outbox, trip.globals);
      sent.push(payload.arrival_stage);
    };
    const walk = distances => distances.flatMap(distance => trip.step(distance)).flatMap(row => [row[4]].flat())
      .forEach(item => item?.payload && deliver(item.payload));
    const localReturn = () => deliver({ contract: "security.arrival.v1", kind: "arrival", source: role,
      arrival_source_type: "person", arrival_stage: "local_return", arrival_direction: "returning_local_excursion",
      local_excursion_return: true, event_at: clock,
      notification_cycle_id: trip.state.get("people_notification_cycles_v1").residents[role].id }, !pending);
    if (pending) { walk(meters.slice(0, 4)); localReturn(); walk(meters.slice(4)); }
    else { walk(meters.slice(0, 2)); if (local) localReturn(); walk(meters.slice(2)); }
    return sent;
  };
  assert.deepEqual(delivered([20, 200, 500, 550, 380, 20]), ["approach", "home"], "HOME follows the short notice");
  assert.deepEqual(delivered([20, 200, 300, 500, 350, 600, 690, 20]), ["approach", "home"], "an outbound bend keeps HOME");
  // Beyond the radius the regular notice still stands for HOME, as before.
  assert.deepEqual(delivered([20, 200, 500, 550, 380, 800, 600, 20]), ["approach", "approach"], "the longer return keeps its notice");
  const local = { local: true };
  assert.deepEqual(delivered([20, 200, 500, 550, 380, 20], local), ["local_return"], "the short notice must not reopen a notified trip");
  assert.deepEqual(delivered([20, 200, 500, 550, 380, 1000, 20], local), ["local_return"], "a longer leg keeps the previous rule: one notice per trip");
  assert.deepEqual(delivered([20, 200, 500, 550, 380, 1000, 650, 20], local), ["local_return"], "the short notice changes nothing for the longer return");
  assert.equal(delivered([20, 200, 500, 550, 380], { pending: true }).join(), "local_return",
    "a pending notice of the trip also blocks the short one");
  // The short receipt is separate: a HOME of the previous trip that failed can
  // still be retried after a short notice was accepted.
  {
    const outbox = memory();
    const globals = runtimeGlobal({});
    const send = (cycle, stage, at) => {
      const msg = run("resident_notifications_prepare", { payload: { contract: "security.arrival.v1", kind: "arrival",
        source: role, arrival_source_type: "person", arrival_stage: stage, arrival_direction: "returning",
        external_cycle_confirmed: true, event_at: at, notification_cycle_id: role + ":" + cycle } }, outbox, globals);
      msg.resident_recipient = "other";
      msg.policy = { dedupe_ttl_ms: 600000, service_retry_seconds: 120 };
      return run("resident_notifications_state_read", msg, outbox, globals);
    };
    const receipts = () => outbox.get("resident_notification_delivery_v4").deliveries;
    const first = send(1, "home", clock);
    assert.equal(first.notification_duplicate, false);
    assert.equal(run("resident_notifications_delivery_failure", first, outbox, globals).notification_retry_allowed, true);
    const regular = structuredClone(receipts()[role + ":other"]);
    const extra = send("2:short", "approach", clock + 60000);
    assert.equal(extra.notification_duplicate, false);
    run("resident_notifications_delivery_ack", extra, outbox, globals);
    assert.deepEqual(receipts()[role + ":other"], regular, "the short notice leaves the regular receipt untouched");
    assert.equal(send("2:short", "approach", clock + 61000).notification_duplicate, true, "short notice once per trip");
    assert.equal(send(1, "home", clock).notification_duplicate, false, "a failed HOME can still be retried");
    assert.equal(send("1:short", "approach", clock + 1000).notification_duplicate, true, "a pending HOME blocks the short one");
    assert.equal(send("0:short", "approach", clock - 1000).notification_duplicate, true, "an older position is not announced");
  }
  // The short notice is reserved with the state just read. A HOME processed before
  // its build keeps the trip closed, and the next trip gets a new identity.
  {
    const store = memory();
    const globals = runtimeGlobal({});
    const policy = { ...globals.get("location_policy_v1"), notification_approach_radius_m: 700, notification_return_progress_m: 150 };
    const facts = meters => {
      clock += 61000;
      return run("people_visual_notification_facts", { _people: { test_mode: false, policy, armed: { [role]: true }, source: role,
        arrival: null, people: { [role]: { ready: true, stale: false, updated_at: clock, distance_m: meters, current_home: meters <= 100 } } } }, store, globals);
    };
    [20, 200, 500, 550].forEach(facts);
    const delayed = structuredClone(facts(380));
    assert.equal(delayed._people.notification_eligible, true);
    facts(20);
    const closed = structuredClone(store.get("people_notification_cycles_v1"));
    assert.equal(run("people_visual_notification_build", delayed, store, globals)._people.notification.payload.notification_cycle_id.endsWith(":short"), true);
    assert.deepEqual(store.get("people_notification_cycles_v1"), closed, "a delayed short notice cannot reopen a closed trip");
    facts(800);
    assert.notEqual(store.get("people_notification_cycles_v1").residents[role].id, closed.residents[role].id, "the next trip has a new identity");
  }
  // One message can carry a short notice of a resident and a regular one of the other.
  // Built late, it marks only its own cycle and keeps everything newer.
  {
    const store = memory();
    const globals = runtimeGlobal({});
    const policy = { ...globals.get("location_policy_v1"), notification_approach_radius_m: 700, notification_return_progress_m: 150 };
    const other = role === "resident_primary" ? "resident_secondary" : "resident_primary";
    const person = meters => ({ ready: true, stale: false, updated_at: clock, distance_m: meters, current_home: meters <= 100 });
    const facts = (mine, theirs) => {
      clock += 61000;
      return run("people_visual_notification_facts", { _people: { test_mode: false, policy, armed: { [role]: true, [other]: true }, source: role,
        arrival: null, people: { [role]: person(mine), [other]: person(theirs) } } }, store, globals);
    };
    [[20, 20], [200, 800], [550, 900]].forEach(pair => facts(...pair));
    const delayed = structuredClone(facts(380, 650));
    assert.deepEqual(delayed._people.notification_candidates.map(item => item.short), role === Object.keys(delayed._people.people)[0] ? [true, false] : [false, true]);
    facts(20, 640);
    const newer = structuredClone(store.get("people_notification_cycles_v1"));
    assert.equal(run("people_visual_notification_build", delayed, store, globals)._people.notification.length, 2);
    newer.residents[other].issued = true;
    assert.deepEqual(store.get("people_notification_cycles_v1"), newer, "a delayed mixed message marks only its own cycle");
  }
  // Changing the radius in the middle of a trip blocks the short notice until HOME.
  for (const before of [[20, 800, 1000, 650], [20, 200, 500, 550]]) {
    const changed = journey();
    changed.walk(...before);
    changed.globals.get("location_policy_v1").notification_approach_radius_m = 750;
    assert.equal(changed.walk(600, 700, 540).length, 0, "no short notice after a mid-trip radius change");
    assert.equal(changed.walk(20, 200, 500, 550, 380).length, 1, "HOME rearms it");
  }
  const resized = journey();
  assert.equal(resized.walk(20, 200, 450, 550, 380).length, 1);
  resized.globals.get("location_policy_v1").notification_approach_radius_m = 750;
  assert.equal(resized.walk(550, 580, 420).length, 0, "one short notice per trip after a radius change");
  assert.equal(resized.walk(20, 200, 500, 550, 380).length, 1, "HOME rearms it");
  const legacy = journey();
  legacy.walk(20, 200, 500, 550);
  const saved = legacy.state.get("people_notification_cycles_v1");
  delete saved.residents[role].peak_m;
  assert.equal(legacy.walk(380).length, 1, "a cycle saved before peak_m uses its last distance");
}

// Manual controls use the same lifecycle and isolated state.
{
  const state = memory();
  const globals = runtimeGlobal({ notification_approach_radius_m: 700, notification_return_progress_m: 150 });
  const call = (id, msg) => run(id, msg, state, globals);
  const step = (meters, reset = false) => {
    clock += 61000;
    const message = call("people_visual_notification_test_adapter", { payload: meters, topic: reset ? "reset" : "position" });
    // The manual adapter supplies a timestamp from Date construction.
    for (const resident of [message.payload.resident_primary_selected, message.payload.resident_secondary_selected]) {
      resident.last_changed = resident.last_updated = new Date(clock).toISOString();
      resident.attributes.location_observed_at = resident.attributes.source_reported_at = resident.last_updated;
    }
    return runPeopleVisualEvents(call, message);
  };
  step(20, true); step(800); step(900);
  const early = step(650).map(row => row[4]).filter(Boolean);
  assert.equal(early.length, 1);
  assert.equal(early[0]._location_test, true);
  assert.equal(early[0].payload.test_mode, true);
  assert.equal(state.get("people_notification_cycles_v1"), undefined);
  step(20, true);
  assert.equal(step(650).map(row => row[4]).filter(Boolean).length, 0);
  step(20, true); step(450); step(550);
  const shortTrip = step(380).map(row => row[4]).filter(Boolean);
  assert.equal(shortTrip.length, 1, "manual short trip");
  assert.equal(shortTrip[0].payload.test_mode, true);
}

Date.now = originalNow;
console.log("canonical location flow: seleção, 350 m, recovery e painéis OK");

{
  // The return distance has no startup trigger: the policy owns default and value.
  const setting = flows.find(n => n.id === "people_visual_config_notification_return_progress_m");
  assert.equal(setting.once || Boolean(setting.repeat) || Boolean(setting.crontab), false);
  const { notification_return_progress_m: _, ...saved } = LOCATION_POLICY;
  let policy = { ...saved, version: 1, complete: true };
  const validate = new Function("msg", "global",
    flows.find(n => n.id === "people_visual_policy_validate").func);
  const update = (topic, payload) => {
    const [accepted] = validate({ topic, payload }, { get: () => policy });
    if (accepted) policy = accepted.location_policy_candidate;
    return Boolean(accepted);
  };
  assert.equal(update("home_radius_m", 100), true);
  assert.equal(policy.notification_return_progress_m, 150, "an older saved policy gains the default");
  assert.equal(update("notification_return_progress_m", 200), true);
  assert.equal(update("home_radius_m", 100), true);
  assert.equal(policy.notification_return_progress_m, 200, "startup updates keep the chosen value");
  assert.equal(update("notification_return_progress_m", 301), false);
}
