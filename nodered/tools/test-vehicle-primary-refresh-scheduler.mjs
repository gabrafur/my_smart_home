#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

process.env.TZ = "America/Sao_Paulo";

const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const functionDir = path.join(toolsDir, "functions");
const flows = JSON.parse(
  fs.readFileSync(path.resolve(toolsDir, "../flows.json"), "utf8"),
);
assert.equal(
  flows.find((node) => node.id === "arrival_context_departure_away")?.type,
  "switch",
  "a decisão de ausência deve estar visível no contexto de chegada",
);

function source(name) {
  return fs.readFileSync(path.join(functionDir, name), "utf8");
}

const code = {
  policyConfig: source("vehicle-primary-refresh-policy-config.js"),
  policy: source("vehicle-primary-refresh-policy.js"),
  quietHours: source("vehicle-primary-refresh-quiet-hours.js"),
  accepted: source("vehicle-primary-refresh-accepted.js"),
  cacheProbeAccepted: source("vehicle-primary-cache-probe-accepted.js"),
  error: source("vehicle-primary-refresh-error.js"),
  refreshCatalog: source("vehicle-primary-refresh-notification-catalog.js"),
  providerBackoffSync: source("vehicle-primary-provider-backoff-sync.js"),
  telemetry: source("vehicle-primary-refresh-telemetry.js"),
  dispatchGuard: source("vehicle-primary-refresh-dispatch-guard.js"),
  cacheProbeGuard: source("vehicle-primary-cache-probe-dispatch-guard.js"),
  tripGuard: source("vehicle-primary-trip-dispatch-guard.js"),
  dryRun: source("vehicle-primary-dry-run-terminal.js"),
  notificationGuard: source("vehicle-primary-notification-dispatch-guard.js"),
  arrival: source("vehicle-primary-arrival-actions.js"),
  peopleRefresh: flows.find(
    (node) => node.name === "Atualizar iPhones agora?",
  )?.func,
  normalizer: flows.find((node) => node.id === "092625f2eb5cc156")?.func,
  vehicleNormalize: source("vehicle-lifecycle-normalize.js"),
  vehicleMovement: source("vehicle-lifecycle-movement.js"),
  vehicleStateLoad: source("vehicle-lifecycle-state-load.js"),
  vehicleArrivalFacts: source("vehicle-lifecycle-arrival-facts.js"),
  vehicleArrivalBuild: source("vehicle-lifecycle-arrival-build.js"),
  vehicleArrivalDedupe: source("vehicle-lifecycle-arrival-dedupe.js"),
  vehicleBlockedBuild: source("vehicle-lifecycle-blocked-build.js"),
  vehicleStateFinalize: source("vehicle-lifecycle-state-finalize.js"),
  vehicleEvidenceRead: source("vehicle-lifecycle-evidence-read.js"),
  vehicleEvidenceConfirm: source("vehicle-lifecycle-evidence-confirm.js"),
  vehicleOutput: source("vehicle-lifecycle-output.js"),
  refreshLoad: source("vehicle-refresh-state-load.js"),
  refreshFacts: source("vehicle-refresh-facts.js"),
  refreshSuppress: source("vehicle-refresh-suppress.js"),
  refreshDeparture: source("vehicle-refresh-departure-covered.js"),
  refreshWait: source("vehicle-refresh-wait-location.js"),
  refreshCache: source("vehicle-refresh-cache-build.js"),
  refreshDispatch: source("vehicle-refresh-dispatch-build.js"),
  refreshOutput: source("vehicle-refresh-output.js"),
};
const LOCATION_POLICY = {
  version: 1, owner: "node_red", complete: true,
  near_home_radius_m: 350, people_approach_radius_m: 1500, location_fresh_minutes: 15,
  source_report_fresh_minutes: 75, recency_tie_seconds: 60,
  max_gps_accuracy_m: 100, vehicle_location_fresh_minutes: 30,
  movement_threshold_m: 250, home_radius_m: 100,
  arrival_recovery_minutes: 10,
  local_excursion_minutes: 90,
  arrival_dedupe_minutes: 10, primary_home_grace_minutes: 10,
  external_cycle_confirm_seconds: 60,
  future_tolerance_seconds: 60, vehicle_signal_fresh_minutes: 5,
  vehicle_recovery_hours: 24,
};

assert.match(code.policy, /residentSecondaryReady && residentSecondaryState === "near_home"/);
assert.doesNotMatch(code.policy, /peopleContext\.best_location_away === true/);
assert.doesNotMatch(code.policy, /peopleContext\.any_tracker_away/);
assert.doesNotMatch(code.accepted, /AWAY_INTERVAL_MS|HOME_INTERVAL_MS/);
assert.doesNotMatch(code.error, /\[15 \* 60 \* 1000, 30 \* 60 \* 1000\]/);
assert.match(code.vehicleEvidenceRead, /baseline_observed_at/);
assert.match(code.vehicleEvidenceRead, /current <= Date\.now\(\) \+ futureMs/);
assert.match(code.vehicleEvidenceConfirm, /last_success_reason/);
assert.ok(code.normalizer.length < 4000);
assert.doesNotMatch(
  code.normalizer,
  /last_request_at \?\? Date\.now\(\)\) \+\s*15 \* 60 \* 1000/,
);

assert.deepEqual(
  flows.find((node) => node.id === "vehicle_primary_refresh_policy_in_v1")?.wires?.[0],
  ["vehicle_visual_refresh_command_out"],
);
assert.deepEqual(
  flows.find((node) => node.id === "vehicle_visual_refresh_result_in")?.wires?.[0],
  ["b33e117e55bdb5ed"],
);
assert.equal(flows.find((node) => node.id === "vehicle_visual_refresh_deadline")?.type, "switch");
assert.equal(flows.find((node) => node.id === "vehicle_visual_refresh_cache_needed")?.type, "switch");
const approachingConfigNode = flows.find(
  (node) => node.id === "vehicle_primary_refresh_approaching_minutes_v1",
);
assert.equal(approachingConfigNode?.topic, "approaching_interval_minutes");
assert.equal(approachingConfigNode?.payload, "5");
const arrivalArmedConfigNode = flows.find(
  (node) => node.id === "vehicle_primary_refresh_arrival_armed_minutes_v1",
);
assert.equal(arrivalArmedConfigNode?.topic, "arrival_armed_interval_minutes");
assert.equal(arrivalArmedConfigNode?.payload, "1");
const policySelectNode = flows.find(
  (node) => node.id === "vehicle_primary_refresh_policy_select_v1",
);
assert.equal(policySelectNode?.outputs, 5);
assert.deepEqual(policySelectNode?.wires?.[0], [
  "vehicle_primary_refresh_use_arrival_armed_interval_v1",
]);
assert.deepEqual(policySelectNode?.wires?.[1], [
  "vehicle_primary_refresh_use_approaching_interval_v1",
]);
const approachingIntervalNode = flows.find(
  (node) => node.id === "vehicle_primary_refresh_use_approaching_interval_v1",
);
assert.equal(
  approachingIntervalNode?.rules?.[0]?.to,
  "payload.refresh_policy_config.approaching_interval_ms",
);
assert.equal(approachingIntervalNode?.rules?.[1]?.to, "approaching");

for (const [name, body] of Object.entries(code)) {
  assert.equal(typeof body, "string", `fonte ausente: ${name}`);
  new Function(
    "msg", "node", "context", "flow", "global", "env",
    "setTimeout", "clearTimeout", body,
  );
}

function memory(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get(key) { return values.get(key); },
    set(key, value) { values.set(key, value); },
    values,
  };
}

function execute(body, { msg, store, now, logs = [], warnings = [], errors = [] }) {
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(value) { super(value === undefined ? now : value); }
    static now() { return now; }
  }
  const globals = memory({ location_policy_v1: LOCATION_POLICY });
  const sandbox = {
    msg,
    Date: FixedDate,
    flow: store,
    global: globals,
    context: memory(),
    env: {
      get(key) {
        return ({ HOME_LAT: "0", HOME_LON: "0", GATE_LAT: "0", GATE_LON: "0" })[key];
      },
    },
    node: {
      log(value) { logs.push(String(value)); },
      warn(value) { warnings.push(String(value)); logs.push(String(value)); },
      error(value) { errors.push(String(value)); logs.push(String(value)); },
      status() {},
    },
    setTimeout,
    clearTimeout,
  };
  return vm.runInNewContext(`(function () {\n${body}\n})()`, sandbox);
}

const DAY = Date.parse("2026-08-30T15:00:00Z"); // 12:00 America/Sao_Paulo
const NIGHT = Date.parse("2026-08-30T03:00:00Z"); // 00:00 America/Sao_Paulo
const BEFORE_SIX = Date.parse("2026-08-30T08:59:00Z"); // 05:59 America/Sao_Paulo
const SIX = Date.parse("2026-08-30T09:00:00Z"); // 06:00 America/Sao_Paulo
const KEY = "security_vehicle_primary_refresh_v1";
const POLICY_KEY = "vehicle_primary_refresh_policy_config_v1";

function readyContext(at) {
  return {
    ready: true,
    lighting_ready: true,
    location: { updated_at: at },
    engine_updated_at: at,
    lock_updated_at: at,
  };
}

function command(overrides = {}) {
  const primary = String(overrides.resident_primary_state ?? "").toLowerCase();
  const secondary = String(overrides.resident_secondary_state ?? "").toLowerCase();
  const primaryReady = overrides.resident_primary_ready ?? primary.length > 0;
  const secondaryReady = overrides.resident_secondary_ready ?? secondary.length > 0;
  const anyResidentAway = overrides.any_resident_away === true;
  const bothHome = primaryReady && secondaryReady &&
    primary === "home" && secondary === "home" && !anyResidentAway;
  const awayStates = new Set(["not_home", "near_home"]);
  const anyoneAwayOrApproaching =
    anyResidentAway ||
    overrides.anyone_away === true ||
    (primaryReady && awayStates.has(primary)) ||
    (secondaryReady && awayStates.has(secondary));
  const anyoneApproaching =
    (primaryReady && primary === "near_home") ||
    (secondaryReady && secondary === "near_home");
  const arrivalRestartPending = overrides.refresh_arrival_restart_pending === true;
  return {
    payload: {
      kind: "refresh_command",
      anyone_away: false,
      vehicle_primary_ready: true,
      ...overrides,
      refresh_policy_version: 1,
      refresh_policy_config: {
        arrival_armed_interval_ms: 1 * 60_000,
        approaching_interval_ms: 5 * 60_000,
        away_interval_ms: 15 * 60_000,
        home_interval_ms: 30 * 60_000,
        quiet_start_hour: 0,
        quiet_end_hour: 6,
        in_flight_lease_ms: 120_000,
        cache_probe_settle_ms: 15_000,
        provider_backoff_max_ms: 6 * 60 * 60_000,
        semantic_evidence_window_ms: 20 * 60_000,
        unknown_location_start_hour: 7,
        unknown_location_end_hour: 22,
      },
      refresh_resident_states_known: primaryReady && secondaryReady &&
        primary.length > 0 && secondary.length > 0,
      refresh_resident_primary_ready: primaryReady,
      refresh_resident_secondary_ready: secondaryReady,
      refresh_both_residents_home: bothHome,
      refresh_anyone_approaching: anyoneApproaching,
      refresh_arrival_restart_pending: arrivalRestartPending,
      refresh_anyone_away: anyoneAwayOrApproaching,
      refresh_interval_ms:
        arrivalRestartPending
          ? 1 * 60_000
          : anyoneApproaching
            ? 5 * 60_000
          : bothHome ? 30 * 60_000 : 15 * 60_000,
      refresh_interval_policy: arrivalRestartPending
        ? "arrival_armed_engine_pending"
        : bothHome
          ? "both_home"
        : anyoneApproaching
          ? "approaching"
          : anyoneAwayOrApproaching
            ? "away"
          : "presence_unknown",
    },
  };
}

function coordinator(store, now, overrides = {}) {
  const prepared = command(overrides);
  const afterQuietHours = execute(code.quietHours, {
    msg: prepared, store, now,
  });
  if (!afterQuietHours) return null;
  return runVisualCoordinator(afterQuietHours, store, now);
}

function runVisualCoordinator(input, store, now) {
  let msg = execute(code.refreshLoad, { msg: input, store, now });
  if (!msg) return null;
  msg = execute(code.refreshFacts, { msg, store, now });
  if (!msg) return null;
  const data = msg._refresh;
  if (data.flags.cache_active) {
    data.suppress_reason = "cache_probe_in_flight";
    msg = execute(code.refreshSuppress, { msg, store, now });
  } else if (data.flags.cache_settling) {
    data.suppress_reason = "cache_probe_settling";
    msg = execute(code.refreshSuppress, { msg, store, now });
  } else if (data.flags.request_active) {
    data.suppress_reason = "in_flight";
    msg = execute(code.refreshSuppress, { msg, store, now });
  } else if (data.flags.departure_covered) {
    msg = execute(code.refreshDeparture, { msg, store, now });
  } else if (!data.flags.enabled) {
    msg = execute(code.refreshWait, { msg, store, now });
  } else if (data.flags.deadline_blocked) {
    data.suppress_reason = data.flags.waiting_evidence ? "backoff" : "minimum_interval";
    msg = execute(code.refreshSuppress, { msg, store, now });
  } else if (data.flags.cache_probe_needed) {
    msg = execute(code.refreshCache, { msg, store, now });
  } else {
    msg = execute(code.refreshDispatch, { msg, store, now });
  }
  return execute(code.refreshOutput, { msg, store, now });
}

function entity(state, updatedAt, attributes = {}) {
  const timestamp = new Date(updatedAt).toISOString();
  return {
    state,
    last_changed: timestamp,
    last_updated: timestamp,
    attributes,
  };
}

function normalize(
  store,
  now,
  observedAt,
  telemetryAt = observedAt,
  { engineAt = observedAt, lockAt = observedAt, engineState = "off" } = {},
) {
  const refreshState = store.get(KEY);
  if (refreshState && !Number.isFinite(refreshState.semantic_evidence_window_ms)) {
    refreshState.semantic_evidence_window_ms = 20 * 60_000;
    store.set(KEY, refreshState);
  }
  let msg = {
      payload: {
        event: "context_snapshot",
        source: "refresh",
        trigger_state: "home",
        trigger_prev_state: "home",
        vehicle_primary: entity("home", observedAt, {
          latitude: 0,
          longitude: 0,
          gps_accuracy: 10,
        }),
        vehicle_primary_engine: entity(engineState, engineAt),
        vehicle_primary_lock: entity("locked", lockAt),
        vehicle_primary_last_updated: entity(
          new Date(telemetryAt).toISOString(),
          observedAt,
        ),
      },
    };
  msg = execute(code.vehicleNormalize, { now, store, msg });
  msg = execute(code.vehicleMovement, { now, store, msg });
  msg = execute(code.vehicleStateLoad, { now, store, msg });
  if (msg._vehicle.engine_on) {
    msg._vehicle.in_use = true;
    msg._vehicle.in_use_reason = "known_engine_on";
  } else if (msg._vehicle.engine_off) {
    msg._vehicle.in_use = false;
    msg._vehicle.in_use_reason = "known_engine_off";
  }
  msg = execute(code.vehicleArrivalFacts, { now, store, msg });
  if (msg._vehicle.facts.arrival_eligible) {
    msg = execute(code.vehicleArrivalBuild, { now, store, msg });
    msg = execute(code.vehicleArrivalDedupe, { now, store, msg });
  } else if (msg._vehicle.facts.blocked_candidate) {
    msg = execute(code.vehicleBlockedBuild, { now, store, msg });
  }
  msg = execute(code.vehicleStateFinalize, { now, store, msg });
  msg = execute(code.vehicleEvidenceRead, { now, store, msg });
  if (msg._vehicle.evidence.awaiting && msg._vehicle.evidence.confirmed) {
    msg = execute(code.vehicleEvidenceConfirm, { now, store, msg });
  }
  return execute(code.vehicleOutput, { now, store, msg });
}

const passed = [];
function scenario(name, callback) {
  callback();
  passed.push(name);
}

scenario("00 política visual aceita valores configuráveis sem duplicar decisão", () => {
  const store = memory();
  for (const [topic, payload] of [
    ["arrival_armed_interval_minutes", 1],
    ["approaching_interval_minutes", 8],
    ["away_interval_minutes", 20],
    ["home_interval_minutes", 45],
    ["quiet_start_hour", 1],
    ["quiet_end_hour", 7],
    ["in_flight_lease_seconds", 120],
    ["cache_probe_settle_seconds", 15],
    ["provider_backoff_max_hours", 6],
    ["semantic_evidence_window_minutes", 20],
    ["unknown_location_start_hour", 7],
    ["unknown_location_end_hour", 22],
  ]) {
    execute(code.policyConfig, {
      now: DAY,
      store,
      msg: { topic, payload },
    });
  }
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(store.get(POLICY_KEY)).filter(([key]) =>
        !["updated_at"].includes(key),
      ),
    ),
    {
      version: 1,
      arrival_armed_interval_minutes: 1,
      approaching_interval_minutes: 8,
      away_interval_minutes: 20,
      home_interval_minutes: 45,
      quiet_start_hour: 1,
      quiet_end_hour: 7,
      in_flight_lease_seconds: 120,
      cache_probe_settle_seconds: 15,
      provider_backoff_max_hours: 6,
      semantic_evidence_window_minutes: 20,
      unknown_location_start_hour: 7,
      unknown_location_end_hour: 22,
      complete: true,
    },
  );

  const selected = execute(code.policy, {
    now: DAY,
    store,
    msg: { payload: {
      kind: "refresh_command",
      resident_primary_state: "home",
      resident_secondary_state: "home",
      resident_primary_ready: true,
      resident_secondary_ready: true,
    } },
  });
  assert.equal(selected[0], null);
  assert.equal(selected[1], null);
  assert.equal(selected[2], null);
  assert(selected[3]);
  assert.equal(selected[3].payload.refresh_policy_config.home_interval_ms, 45 * 60_000);
  assert.equal(selected[3].payload.refresh_policy_config.arrival_armed_interval_ms, 1 * 60_000);
  assert.equal(selected[3].payload.refresh_policy_config.approaching_interval_ms, 8 * 60_000);
  assert.equal(selected[3].payload.refresh_policy_config.away_interval_ms, 20 * 60_000);

  selected[3].payload.refresh_interval_ms =
    selected[3].payload.refresh_policy_config.home_interval_ms;
  selected[3].payload.refresh_interval_policy = "both_home";
  store.set("vehicle_primary_context_v1", readyContext(DAY));
  const permitted = execute(code.quietHours, {
    now: DAY,
    store,
    msg: selected[3],
  });
  const coordinated = runVisualCoordinator(permitted, store, DAY);
  assert(coordinated[0]);
  assert.equal(store.get(KEY).interval_ms, 45 * 60_000);
  assert.equal(store.get(KEY).next_allowed_at, DAY + 45 * 60_000);

  const acceptedAt = DAY + 10_000;
  execute(code.accepted, {
    now: acceptedAt,
    store,
    msg: selected[3],
  });
  assert.equal(
    store.get(KEY).next_allowed_at,
    DAY + 45 * 60_000,
  );
  const telemetry = execute(code.telemetry, {
    now: acceptedAt,
    store,
    msg: {},
  });
  const status = JSON.parse(telemetry[0][3].payload);
  assert.equal(status.interval_minutes, 45);
  assert.equal(status.arrival_armed_interval_minutes, 1);
  assert.equal(status.approaching_interval_minutes, 8);
  assert.equal(status.away_interval_minutes, 20);
  assert.equal(status.home_interval_minutes, 45);
  assert.equal(status.quiet_start_hour, 1);
  assert.equal(status.quiet_end_hour, 7);

  const approaching = execute(code.policy, {
    now: DAY,
    store,
    msg: { payload: {
      kind: "refresh_command",
      resident_primary_state: "home",
      resident_secondary_state: "near_home",
      resident_primary_ready: true,
      resident_secondary_ready: true,
    } },
  });
  assert.equal(approaching[0], null);
  assert(approaching[1]);
  assert.equal(approaching[2], null);
  assert.equal(approaching[3], null);
  assert.equal(approaching[4], null);
  assert.equal(
    approaching[1].payload.refresh_policy_config.approaching_interval_ms,
    8 * 60_000,
  );
});

scenario("01 intervalo de 15 minutos com alguém fora", () => {
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY - 1_000),
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_success_at: DAY - 1_000,
      next_allowed_at: DAY + 15 * 60_000,
    },
  });
  const residentStates = {
    resident_primary_state: "not_home",
    resident_secondary_state: "home",
  };
  assert.equal(coordinator(store, DAY + 14 * 60_000, residentStates), null);
  assert(coordinator(store, DAY + 15 * 60_000, residentStates));
});

scenario("02 ambos em casa usam intervalo de 30 minutos", () => {
  const store = memory({ vehicle_primary_context_v1: readyContext(DAY) });
  assert(coordinator(store, DAY, {
    anyone_away: true,
    resident_primary_state: "home",
    resident_secondary_state: "home",
  }));
  const state = store.get(KEY);
  assert.equal(state.interval_ms, 30 * 60_000);
  assert.equal(state.interval_policy, "both_home");
  assert.equal(state.next_allowed_at, DAY + 30 * 60_000);
});

scenario("02a melhor localização fora seleciona intervalo de 15 minutos", () => {
  const acceptedAt = DAY;
  const store = memory({
    vehicle_primary_context_v1: readyContext(acceptedAt),
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_success_at: acceptedAt,
      last_request_at: acceptedAt,
      service_accepted_at: acceptedAt,
      next_allowed_at: acceptedAt + 30 * 60_000,
      interval_ms: 30 * 60_000,
    },
  });

  const result = coordinator(store, acceptedAt + 15 * 60_000, {
    resident_primary_state: "home",
    resident_secondary_state: "home",
    any_resident_away: true,
  });

  assert(result[0]);
  assert.equal(store.get(KEY).interval_ms, 15 * 60_000);
  assert.equal(store.get(KEY).interval_policy, "away");
});

scenario("03 ambos em casa ficam pausados entre 00h e 06h", () => {
  const store = memory({ vehicle_primary_context_v1: readyContext(NIGHT) });
  assert.equal(coordinator(store, NIGHT, {
    anyone_away: true,
    resident_primary_state: "home",
    resident_secondary_state: "home",
  }), null);
  assert.equal(store.get(KEY).reason, "quiet_hours_both_home");
});

scenario("04 not_home mantém intervalo de 15 minutos durante a madrugada", () => {
  const store = memory({ vehicle_primary_context_v1: readyContext(NIGHT) });
  assert(coordinator(store, NIGHT, {
    resident_primary_state: "not_home",
    resident_secondary_state: "home",
  }));
  assert.equal(store.get(KEY).interval_ms, 15 * 60_000);
});

scenario("05 refresh manual ignora cooldown e permanece serializado", () => {
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY),
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_success_at: DAY,
      last_request_at: DAY,
      next_allowed_at: DAY + 15 * 60_000,
    },
  });
  const first = coordinator(store, DAY + 1_000, {
    reason: "manual_force",
    force_recovery: true,
    resident_primary_state: "home",
    resident_secondary_state: "home",
  });
  assert(first[0]);
  assert(first[1]);
  assert.equal(first[2], null);
  assert.equal(store.get(KEY).last_request_at, DAY + 1_000);

  const second = coordinator(store, DAY + 2_000, {
    reason: "manual_force",
    force_recovery: true,
    resident_primary_state: "home",
    resident_secondary_state: "home",
  });
  assert.equal(second[0], null);
  assert.equal(second[2].notification.id, "vehicle_primary_refresh_blocked");
});

scenario("26 refresh manual ignora a pausa da madrugada", () => {
  const store = memory({ vehicle_primary_context_v1: readyContext(NIGHT) });
  const result = coordinator(store, NIGHT, {
    reason: "manual_force",
    force_recovery: true,
    resident_primary_state: "home",
    resident_secondary_state: "home",
  });
  assert(result[0]);
  assert.equal(store.get(KEY).interval_ms, 30 * 60_000);
});

scenario("27 política diurna começa exatamente às 06h", () => {
  const beforeStore = memory({
    vehicle_primary_context_v1: readyContext(BEFORE_SIX),
  });
  const states = {
    resident_primary_state: "home",
    resident_secondary_state: "home",
  };
  assert.equal(coordinator(beforeStore, BEFORE_SIX, states), null);

  const sixStore = memory({ vehicle_primary_context_v1: readyContext(SIX) });
  assert(coordinator(sixStore, SIX, states));
  assert.equal(sixStore.get(KEY).next_allowed_at, SIX + 30 * 60_000);
});

scenario("28 estado near_home usa intervalo de 5 minutos", () => {
  const store = memory({ vehicle_primary_context_v1: { ready: false } });
  assert(coordinator(store, NIGHT, {
    resident_primary_state: "home",
    resident_secondary_state: "near_home",
    vehicle_primary_ready: false,
  }));
  assert.equal(store.get(KEY).interval_ms, 5 * 60_000);
  assert.equal(store.get(KEY).interval_policy, "approaching");
});

scenario("28a near_home stale não acelera o refresh do veículo", () => {
  const store = memory({
    [POLICY_KEY]: {
      version: 1,
      complete: true,
      arrival_armed_interval_minutes: 1,
      approaching_interval_minutes: 5,
      away_interval_minutes: 15,
      home_interval_minutes: 30,
      quiet_start_hour: 0,
      quiet_end_hour: 6,
      in_flight_lease_seconds: 120,
      cache_probe_settle_seconds: 15,
      provider_backoff_max_hours: 6,
      semantic_evidence_window_minutes: 20,
      unknown_location_start_hour: 7,
      unknown_location_end_hour: 22,
    },
    vehicle_primary_context_v1: { ready: false },
  });
  const selected = execute(code.policy, {
    now: NIGHT,
    store,
    msg: { payload: {
      kind: "refresh_command",
      resident_primary_state: "home",
      resident_secondary_state: "near_home",
      resident_primary_ready: true,
      resident_secondary_ready: false,
      people_ready: false,
      vehicle_primary_ready: false,
      recovery_needed: true,
    } },
  });
  assert.equal(selected[0], null);
  assert.equal(selected[1], null);
  assert.equal(selected[2], null);
  assert.equal(selected[3], null);
  assert(selected[4]);
  assert.equal(selected[4].payload.refresh_anyone_approaching, false);
  assert.equal(selected[4].payload.refresh_resident_states_known, false);

  assert(coordinator(store, NIGHT, {
    resident_primary_state: "home",
    resident_secondary_state: "near_home",
    resident_primary_ready: true,
    resident_secondary_ready: false,
    people_ready: false,
    vehicle_primary_ready: false,
    recovery_needed: true,
  }));
  assert.equal(store.get(KEY).interval_ms, 15 * 60_000);
  assert.equal(store.get(KEY).interval_policy, "recovery");
});

scenario("28b chegada armada em near_home aguarda motor a cada minuto", () => {
  const store = memory({
    [POLICY_KEY]: {
      version: 1,
      complete: true,
      arrival_armed_interval_minutes: 1,
      approaching_interval_minutes: 5,
      away_interval_minutes: 15,
      home_interval_minutes: 30,
      quiet_start_hour: 0,
      quiet_end_hour: 6,
      in_flight_lease_seconds: 120,
      cache_probe_settle_seconds: 15,
      provider_backoff_max_hours: 6,
      semantic_evidence_window_minutes: 20,
      unknown_location_start_hour: 7,
      unknown_location_end_hour: 22,
    },
    people_context_v1: {
      arrival_armed: { resident_secondary: true },
    },
    vehicle_primary_context_v1: { ready: false, engine_on: false },
  });
  const selected = execute(code.policy, {
    now: NIGHT,
    store,
    msg: { payload: {
      kind: "refresh_command",
      resident_primary_state: "home",
      resident_secondary_state: "near_home",
      resident_primary_ready: true,
      resident_secondary_ready: true,
    } },
  });
  assert(selected[0]);
  assert.equal(selected[0].payload.refresh_arrival_restart_pending, true);
  const result = coordinator(store, NIGHT, {
    resident_primary_state: "home",
    resident_secondary_state: "near_home",
    vehicle_primary_ready: false,
    refresh_arrival_restart_pending: true,
  });
  assert(result);
  assert.equal(store.get(KEY).interval_ms, 1 * 60_000);
  assert.equal(store.get(KEY).interval_policy, "arrival_armed_engine_pending");

  const engineOnStore = memory({
    people_context_v1: {
      arrival_armed: { resident_secondary: true },
    },
    vehicle_primary_context_v1: { ready: true, engine_on: true },
  });
  assert(coordinator(engineOnStore, NIGHT, {
    resident_primary_state: "home",
    resident_secondary_state: "near_home",
  }));
  assert.equal(engineOnStore.get(KEY).interval_ms, 5 * 60_000);
  assert.equal(engineOnStore.get(KEY).interval_policy, "approaching");

  const localExcursionStore = memory({
    [POLICY_KEY]: store.get(POLICY_KEY),
    vehicle_primary_context_v1: { ready: false, engine_on: false },
  });
  const localSelected = execute(code.policy, {
    now: NIGHT,
    store: localExcursionStore,
    msg: { payload: {
      kind: "refresh_command",
      resident_primary_state: "home",
      resident_secondary_state: "near_home",
      resident_primary_ready: true,
      resident_secondary_ready: true,
      people_arrival_armed: { resident_secondary: false },
      people_local_excursions: {
        resident_secondary: { started_at: NIGHT - 60_000, expires_at: NIGHT + 60_000 },
      },
    } },
  });
  assert(localSelected[0]);
  assert.equal(localSelected[0].payload.refresh_arrival_restart_pending, true,
    "passeio local recebido de outro tab deve usar 1 minuto enquanto o motor consta OFF");

  const expiredSelected = execute(code.policy, {
    now: NIGHT,
    store: localExcursionStore,
    msg: { payload: {
      kind: "refresh_command",
      resident_primary_state: "home",
      resident_secondary_state: "near_home",
      resident_primary_ready: true,
      resident_secondary_ready: true,
      people_local_excursions: {
        resident_secondary: { started_at: NIGHT - 120_000, expires_at: NIGHT - 60_000 },
      },
    } },
  });
  assert(expiredSelected[1]);
  assert.equal(expiredSelected[1].payload.refresh_arrival_restart_pending, false,
    "parada curta expirada não pode manter a cadência acelerada");
});

scenario("28b1 aproximação mantém 1 min OFF e 5 min ON se o telefone vence", () => {
  const config = { version: 1, complete: true, arrival_armed_interval_minutes: 1,
    approaching_interval_minutes: 5, away_interval_minutes: 15, home_interval_minutes: 30,
    quiet_start_hour: 0, quiet_end_hour: 6, in_flight_lease_seconds: 120,
    cache_probe_settle_seconds: 15, provider_backoff_max_hours: 6,
    semantic_evidence_window_minutes: 20, unknown_location_start_hour: 7,
    unknown_location_end_hour: 22 };
  const cases = [
    { name: "retorno armado, telefone vencido, OFF", output: 0 },
    { name: "retorno armado, telefone vencido, ON", on: true, output: 1 },
    { name: "intenção expirada", age: 91, output: 2 },
    { name: "timestamp futuro", age: -2, output: 2 },
    { name: "sem ciclo externo", armed: false, output: 2 },
    { name: "carro near_home atual, OFF", armed: false, vehicleNear: true, output: 0 },
    { name: "carro near_home atual, ON", armed: false, vehicleNear: true, on: true, output: 1 },
    { name: "carro stale não prova proximidade", armed: false, vehicleNear: true, vehicleReady: false, output: 2 },
    { name: "ambos home encerra aproximação", vehicleNear: true, home: true, output: 3 },
    { name: "morador near_home atual, OFF", ready: true, armed: false, output: 0 },
    { name: "morador near_home atual, ON", ready: true, armed: false, on: true, output: 1 },
  ];
  for (const item of cases) {
    const store = memory({ [POLICY_KEY]: config,
      vehicle_primary_context_v1: { engine_state_valid: true, engine_on: item.on === true,
        near_home: item.vehicleNear === true, location: { ready: item.vehicleReady !== false } } });
    const result = execute(code.policy, { now: DAY, store, msg: { payload: {
      kind: "refresh_command", resident_primary_state: "home", resident_primary_ready: true,
      resident_secondary_state: item.home ? "home" : "near_home",
      resident_secondary_ready: item.home || item.ready === true,
      resident_secondary_updated_at: DAY - (item.age ?? 18) * 60000,
      people_arrival_armed: { resident_secondary: item.armed !== false },
      anyone_away: !item.home,
    } } });
    assert(result[item.output], item.name);
    assert.equal(result.filter(Boolean).length, 1, item.name);
    assert.equal(result[item.output].payload.refresh_arrival_restart_pending,
      item.output === 0, item.name);
    assert.equal(result[item.output].payload.refresh_anyone_approaching,
      item.output < 2, item.name);
  }
});

scenario("28c parada curta reduz cooldown de 5 para 1 minuto", () => {
  const stoppedAt = NIGHT;
  const store = memory({
    [POLICY_KEY]: {
      version: 1,
      complete: true,
      arrival_armed_interval_minutes: 1,
      approaching_interval_minutes: 5,
      away_interval_minutes: 15,
      home_interval_minutes: 30,
      quiet_start_hour: 0,
      quiet_end_hour: 6,
      in_flight_lease_seconds: 120,
      cache_probe_settle_seconds: 15,
      provider_backoff_max_hours: 6,
      semantic_evidence_window_minutes: 20,
      unknown_location_start_hour: 7,
      unknown_location_end_hour: 22,
    },
    vehicle_primary_context_v1: { ready: true, engine_on: false },
    [KEY]: {
      version: 14,
      attempts: 0,
      awaiting_evidence: false,
      last_request_at: stoppedAt,
      service_accepted_at: stoppedAt,
      last_success_at: stoppedAt,
      last_evidence_at: stoppedAt,
      last_evidence_domains: ["telemetry"],
      next_allowed_at: stoppedAt + 5 * 60_000,
      interval_ms: 5 * 60_000,
    },
  });
  const selected = execute(code.policy, {
    now: stoppedAt + 60_000,
    store,
    msg: { payload: {
      kind: "refresh_command",
      resident_primary_state: "near_home",
      resident_secondary_state: "home",
      resident_primary_ready: true,
      resident_secondary_ready: true,
      people_local_excursions: {
        resident_primary: {
          started_at: stoppedAt - 5 * 60_000,
          expires_at: stoppedAt + 85 * 60_000,
        },
      },
    } },
  });
  assert(selected[0]);
  const result = coordinator(store, stoppedAt + 60_000, selected[0].payload);
  assert(result?.[0], "o primeiro minuto após o OFF deve despachar novo refresh");
  assert.equal(store.get(KEY).interval_ms, 60_000);
  assert.equal(store.get(KEY).interval_policy, "arrival_armed_engine_pending");
  assert.equal(store.get(KEY).last_request_at, stoppedAt + 60_000);
});

scenario("29 saída reduz cooldown persistido de 30 para 15 minutos", () => {
  const acceptedAt = DAY + 10_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY),
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_request_at: DAY,
      service_accepted_at: acceptedAt,
      next_allowed_at: acceptedAt + 30 * 60_000,
      interval_ms: 30 * 60_000,
    },
  });
  const result = coordinator(store, acceptedAt + 15 * 60_000, {
    resident_primary_state: "not_home",
    resident_secondary_state: "home",
  });
  assert(result[0]);
  assert.equal(store.get(KEY).interval_ms, 15 * 60_000);
});

scenario("06 chegada e movimento entram no coordenador", () => {
  const store = memory({ vehicle_primary_context_v1: readyContext(DAY) });
  const arrival = execute(code.arrival, {
    now: DAY,
    store,
    msg: {
      payload: {
        kind: "arrival",
        source: "vehicle_primary",
        arrival_source_type: "vehicle_primary",
        arrival_stage: "approach",
        arrival_direction: "returning",
        external_cycle_confirmed: true,
        event_at: DAY,
        request_vehicle_primary_wake: true,
      },
    },
  });
  assert.equal(arrival[0].payload.kind, "refresh_command");
  assert.equal(arrival[0].payload.reason, "vehicle_primary_arrival");
  assert(coordinator(store, DAY, arrival[0].payload));

  const movementStore = memory({ vehicle_primary_context_v1: readyContext(DAY) });
  assert(coordinator(movementStore, DAY, {
    reason: "vehicle_primary_location_changed",
    force_recovery: true,
  }));
});

scenario("06a republicação da mesma chegada não repete side effects", () => {
  const store = memory();
  const first = execute(code.arrival, {
    now: DAY,
    store,
    msg: {
      payload: {
        kind: "arrival",
        source: "vehicle_primary",
        arrival_source_type: "vehicle_primary",
        arrival_stage: "home",
        arrival_direction: "returning",
        external_cycle_confirmed: true,
        event_at: DAY,
      },
    },
  });
  assert(first?.[1]);

  const duplicate = execute(code.arrival, {
    now: DAY + 1_000,
    store,
    msg: {
      payload: {
        kind: "arrival",
        source: "vehicle_primary",
        arrival_source_type: "vehicle_primary",
        arrival_stage: "home",
        arrival_direction: "returning",
        external_cycle_confirmed: true,
        event_at: DAY + 1_000,
      },
    },
  });
  assert.equal(duplicate, null);
});

scenario("07 recovery com entidade stale", () => {
  const store = memory({ vehicle_primary_context_v1: { ready: false, stale: true } });
  assert(coordinator(store, NIGHT, {
    vehicle_primary_ready: false,
    recovery_needed: true,
    reason: "stale_recovery",
  }));
});

for (const [number, state] of [["08", "unknown"], ["09", "unavailable"]]) {
  scenario(`${number} entidade ${state} falha de maneira segura`, () => {
    const store = memory({ vehicle_primary_context_v1: { ready: false, state } });
    const result = coordinator(store, NIGHT, {
      vehicle_primary_ready: false,
      recovery_needed: true,
      reason: `${state}_recovery`,
    });
    assert(result[0]);
    assert.equal(store.get(KEY).request_in_flight, true);
  });
}

for (const [number, message, expected] of [
  ["10", "401 Unauthorized", "authentication"],
  ["11", "ReadTimeout while contacting Bluelink", "timeout"],
  ["35", "HomeAssistantError: Service kia_uvo.update not found.", "integration_unavailable"],
]) {
  scenario(`${number} ${message}`, () => {
    const store = memory({
      [KEY]: {
        attempts: 1,
        awaiting_evidence: true,
        request_in_flight: true,
        next_allowed_at: DAY + 60_000,
      },
    });
    const errors = [], warnings = [];
    execute(code.error, {
      now: DAY,
      store,
      errors,
      warnings,
      msg: { error: { source: { name: "Forçar refresh" }, message } },
    });
    const state = store.get(KEY);
    assert.equal(state.last_failure_class, expected);
    // The lifecycle owns a timeout end to end; other classes still reach the observer.
    assert.deepEqual([errors.length, warnings.length], expected === "timeout" ? [0, 1] : [1, 0]);
    assert.equal(state.request_in_flight, false);
    assert.equal(coordinator(store, DAY + 1_000, { anyone_away: true }), null);
  });
}

scenario("12 restart durante cooldown", () => {
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY),
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_success_at: DAY - 60_000,
      next_allowed_at: DAY + 10 * 60_000,
    },
  });
  assert.equal(coordinator(store, DAY, { anyone_away: true }), null);
  assert.equal(store.get(KEY).state, "cooldown");
});

scenario("13 restart durante backoff", () => {
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY),
    [KEY]: {
      attempts: 4,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: DAY - 1_000,
      next_allowed_at: DAY + 8 * 60_000,
    },
  });
  assert.equal(coordinator(store, DAY, { anyone_away: true }), null);
  assert.equal(store.get(KEY).attempts, 4);
  assert.equal(store.get(KEY).state, "backoff");
});

scenario("14 duas solicitações simultâneas", () => {
  const store = memory({ vehicle_primary_context_v1: readyContext(DAY) });
  assert(coordinator(store, DAY, { anyone_away: true })[0]);
  assert.equal(coordinator(store, DAY + 1, { anyone_away: true }), null);
  assert.equal(store.get(KEY).attempts, 1);
});

scenario("15 evidência nova confirma sucesso", () => {
  const baseline = DAY - 30_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 2,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: DAY - 15_000,
      last_request_at: DAY - 15_000,
      next_allowed_at: DAY + 105_000,
      interval_ms: 15 * 60_000,
      baseline_observed_at: {
        telemetry: baseline,
      },
    },
  });
  normalize(store, DAY, DAY);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, false);
  assert.equal(state.attempts, 0);
  assert.deepEqual([...state.last_evidence_domains], ["telemetry"]);
  assert.equal(state.next_allowed_at, DAY - 15_000 + 15 * 60_000);
});

scenario("16 HTTP 200/202 aguarda evidência e preserva a falha segura", () => {
  const baseline = DAY - 30_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: true,
      last_attempt_at: DAY - 10_000,
      last_request_at: DAY - 10_000,
      next_allowed_at: DAY + 50_000,
      interval_ms: 15 * 60_000,
      engine_communication_failed: true,
      last_failure_class: "api_error",
      failure_notified_at: DAY - 20_000,
      baseline_observed_at: {
        telemetry: baseline,
      },
    },
  });
  execute(code.accepted, { now: DAY, store, msg: command() });
  const acceptedState = store.get(KEY);
  assert.equal(acceptedState.next_allowed_at, DAY - 10_000 + 15 * 60_000);
  assert.equal(acceptedState.engine_communication_failed, true);
  assert.equal(acceptedState.engine_bypass_recovery_pending ?? false, false);
  assert.equal(acceptedState.last_failure_class, "api_error");
  assert.equal(acceptedState.awaiting_evidence, true);
  assert.equal(acceptedState.last_success_at ?? 0, 0);
  assert.equal(acceptedState.last_success_reason ?? null, null);
  normalize(store, DAY + 15_000, baseline);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, true);
  assert.equal(state.last_success_at ?? 0, 0);
  assert.equal(state.state, "awaiting_evidence");
  assert.equal(state.next_allowed_at, DAY - 10_000 + 15 * 60_000);
});

scenario("16a resposta 200/202 no erro também aguarda evidência", () => {
  const store = memory({
    [KEY]: {
      attempts: 2,
      awaiting_evidence: true,
      request_in_flight: true,
      last_request_at: DAY - 5_000,
      next_allowed_at: DAY + 60_000,
      interval_ms: 30 * 60_000,
      engine_communication_failed: true,
      last_failure_class: "api_error",
      failure_notified_at: DAY - 10_000,
    },
  });
  const result = execute(code.error, {
    now: DAY,
    store,
    msg: {
      error: {
        source: { name: "Acionar wake do vehicle_primary" },
        message: "HTTP 202 Accepted",
      },
    },
  });
  assert.equal(result, null);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, true);
  assert.equal(state.last_failure_class, "api_error");
  assert.equal(state.engine_communication_failed, true);
  assert.equal(state.engine_bypass_recovery_pending ?? false, false);
  assert.equal(state.last_success_reason ?? null, null);
});

scenario("16b wake sem telemetria ativa fallback e continua pendente", () => {
  const store = memory({
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: true,
      last_request_at: DAY - 25_000,
      next_allowed_at: DAY + 15 * 60_000,
      interval_ms: 15 * 60_000,
    },
  });
  const warnings = [];
  const errors = [];
  const result = execute(code.error, {
    now: DAY,
    store,
    warnings,
    errors,
    msg: {
      error: {
        source: { name: "Forçar refresh do vehicle_primary" },
        message:
          "HomeAssistantError: Bluelink wake accepted but fresh data is pending; " +
          "bounded cached rechecks remain scheduled",
      },
    },
  });
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, true);
  assert.equal(state.last_failure_class, "no_fresh_data");
  assert.equal(state.engine_communication_failed, true);
  assert.equal(result[0], null);
  assert.deepEqual(JSON.parse(result[1].payload), {
    requested_state: "ON",
    source: "api_failure",
  });
  assert.equal(warnings.length, 1);
  assert.equal(errors.length, 0);
});

scenario("22 aceite tardio preserva o piso contado desde o despacho", () => {
  const baseline = DAY - 30_000;
  const dispatchAt = DAY;
  const acceptedAt = DAY + 26_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: true,
      last_attempt_at: dispatchAt,
      last_request_at: dispatchAt,
      next_allowed_at: dispatchAt + 15 * 60_000,
      interval_ms: 15 * 60_000,
      baseline_observed_at: {
        telemetry: baseline,
      },
    },
  });
  execute(code.accepted, { now: acceptedAt, store, msg: command() });
  const acceptedDeadline = dispatchAt + 15 * 60_000;
  assert.equal(store.get(KEY).next_allowed_at, acceptedDeadline);

  normalize(store, acceptedAt + 4_000, acceptedAt + 4_000);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, false);
  assert.equal(state.next_allowed_at, acceptedDeadline);
  assert.equal(state.cooldown_until, acceptedDeadline);
});

scenario("23 republicação de cache não confirma dado novo", () => {
  const semanticTimestamp = DAY - 30_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(semanticTimestamp),
    [KEY]: {
      attempts: 2,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: DAY - 15_000,
      last_request_at: DAY - 15_000,
      next_allowed_at: DAY + 15 * 60_000,
      baseline_observed_at: {
        telemetry: semanticTimestamp,
      },
    },
  });

  normalize(store, DAY, DAY, semanticTimestamp);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, true);
  assert.equal(state.attempts, 2);
  assert.equal(state.last_success_at ?? 0, 0);
});

scenario("24 cache atrasado posterior ao baseline não confirma wake", () => {
  const baseline = DAY - 30 * 60_000;
  const delayedCache = DAY - 10 * 60_000;
  const requestAt = DAY - 15_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: requestAt,
      last_request_at: requestAt,
      next_allowed_at: requestAt + 15 * 60_000,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  normalize(store, DAY, DAY, delayedCache);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, true);
  assert.equal(state.attempts, 1);
  assert.equal(state.last_success_at ?? 0, 0);
});

scenario("24a timestamp futuro não confirma wake", () => {
  const baseline = DAY - 10 * 60_000;
  const requestAt = DAY - 5 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: requestAt,
      last_request_at: requestAt,
      next_allowed_at: requestAt + 15 * 60_000,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  const normalized = normalize(store, DAY, DAY, DAY + 3 * 60 * 60_000);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, true);
  assert.equal(state.last_success_at ?? 0, 0);
  assert.equal(normalized[0].payload.context.telemetry_updated_at, null);
  assert.equal(normalized[0].payload.context.telemetry_timestamp_future, true);
});

scenario("25 telemetria do wake processada após seis minutos confirma sucesso", () => {
  const baseline = DAY - 10 * 60_000;
  const requestAt = DAY - 6 * 60_000;
  const delayedTelemetry = requestAt + 2 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 2,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: requestAt,
      last_request_at: requestAt,
      next_allowed_at: requestAt + 15 * 60_000,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  normalize(store, DAY, DAY, delayedTelemetry);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, false);
  assert.equal(state.attempts, 0);
  assert.equal(state.last_success_at, DAY);
});

scenario("30 telemetria nova confirma wake comum com motor sem mudança", () => {
  const baseline = DAY - 10 * 60_000;
  const requestAt = DAY - 5 * 60_000;
  const staleSignalAt = DAY - 20 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 5,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: requestAt,
      last_request_at: requestAt,
      next_allowed_at: requestAt + 30 * 60_000,
      interval_ms: 30 * 60_000,
      require_lighting_ready: false,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  const normalized = normalize(store, DAY, DAY, requestAt + 4 * 60_000, {
    engineAt: staleSignalAt,
    lockAt: staleSignalAt,
  });
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, false);
  assert.equal(state.attempts, 0);
  assert.equal(state.state, "cooldown");
  assert.deepEqual([...state.last_evidence_domains], ["telemetry"]);
  assert.equal(normalized[0].payload.context.engine_stale, false);
  assert.equal(normalized[0].payload.context.engine_state_valid, true);
  assert.equal(normalized[0].payload.context.lighting_ready, true);
  assert.equal(state.lighting_ready_after_wake, true);
  assert.equal(state.last_success_reason, "fresh_telemetry_engine_state_known");
});

scenario("31 wake da iluminação aceita estado conhecido sem exigir mudança", () => {
  const baseline = DAY - 10 * 60_000;
  const requestAt = DAY - 5 * 60_000;
  const staleSignalAt = DAY - 20 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: requestAt,
      last_request_at: requestAt,
      next_allowed_at: requestAt + 15 * 60_000,
      require_lighting_ready: true,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  const normalized = normalize(store, DAY, DAY, requestAt + 4 * 60_000, {
    engineAt: staleSignalAt,
    lockAt: staleSignalAt,
  });
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, false);
  assert.equal(state.attempts, 0);
  assert.equal(state.state, "cooldown");
  assert.equal(state.last_failure_class, null);
  assert.equal(normalized[0].payload.context.engine_stale, false);
  assert.equal(normalized[0].payload.context.engine_state_valid, true);
  assert.equal(normalized[0].payload.context.lighting_ready, true);
  assert.equal(state.lighting_ready_after_wake, true);
  assert.equal(state.last_success_reason, "fresh_telemetry_engine_state_known");
});

scenario("31a telemetria recente confirma ON sem mudança de estado", () => {
  const staleSignalAt = DAY - 3 * 60 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY - 60_000),
    [KEY]: {
      awaiting_evidence: false,
      last_failure_class: null,
      engine_communication_failed: false,
    },
  });

  const normalized = normalize(store, DAY, DAY, DAY - 60_000, {
    engineAt: staleSignalAt,
    engineState: "on",
  });
  const context = normalized[0].payload.context;
  assert.equal(context.engine_on, true);
  assert.equal(context.engine_stale, false);
  assert.equal(context.engine_state_valid, true);
  assert.equal(context.engine_communication_failed, false);
  assert.equal(context.in_use, true);
  assert.equal(context.lighting_ready, true);
  const oldProvider = normalize(memory(), DAY, DAY, DAY - 10 * 60_000, {
    engineAt: DAY, engineState: "on",
  });
  assert.equal(oldProvider[0].payload.context.engine_stale, true,
    "recibo recente não atualiza telemetria antiga do provedor");
  const futureProvider = normalize(memory(), DAY, DAY, DAY + 120_000, {
    engineAt: DAY, engineState: "on",
  });
  assert.equal(futureProvider[0].payload.context.engine_stale, true);

});

scenario("31b telemetria recente confirma OFF sem mudança de estado", () => {
  const staleSignalAt = DAY - 3 * 60 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY - 60_000),
    [KEY]: {
      awaiting_evidence: false,
      last_failure_class: null,
      engine_communication_failed: false,
    },
  });

  const normalized = normalize(store, DAY, DAY, DAY - 60_000, {
    engineAt: staleSignalAt,
    engineState: "off",
  });
  const context = normalized[0].payload.context;
  assert.equal(context.engine_on, false);
  assert.equal(context.engine_stale, false);
  assert.equal(context.engine_state_valid, true);
  assert.equal(context.engine_communication_failed, false);
  assert.equal(context.in_use, false);
  assert.equal(context.lighting_ready, true);
});

scenario("17 recuperação posterior da integração", () => {
  const baseline = DAY - 17 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: DAY - 16 * 60_000,
      last_request_at: DAY - 16 * 60_000,
      next_allowed_at: DAY,
      last_failure_class: "authentication",
      baseline_observed_at: {
        telemetry: baseline,
      },
    },
  });
  const probe = coordinator(store, DAY, {
    anyone_away: true,
    reason: "authentication_recovery",
  });
  assert.equal(probe[0], null);
  assert(probe[4]);
  const guarded = execute(code.cacheProbeGuard, {
    now: DAY,
    store,
    msg: probe[4],
  });
  assert(guarded[0]);
  assert.equal(guarded[1], null);
  execute(code.cacheProbeAccepted, {
    now: DAY,
    store,
    msg: guarded[0],
  });
  assert.equal(store.get(KEY).engine_communication_failed, undefined);
  assert.equal(store.get(KEY).engine_bypass_recovery_pending, undefined);
  assert.equal(store.get(KEY).last_failure_class, "authentication");
  normalize(store, DAY + 15_000, DAY + 15_000);
  const recovered = store.get(KEY);
  assert.equal(recovered.awaiting_evidence, false);
  assert.equal(recovered.attempts, 0);
  assert.equal(recovered.engine_communication_failed, false);
  assert.equal(recovered.engine_bypass_recovery_pending, true);
  const telemetry = execute(code.telemetry, {
    now: DAY + 16_000,
    store,
    msg: { payload: {} },
  });
  assert.deepEqual(JSON.parse(telemetry[2].payload), {
    requested_state: "OFF",
    source: "api_recovered",
  });
  assert.equal(store.get(KEY).engine_bypass_recovery_pending, false);
});

scenario("18 toda retentativa respeita o piso Bluelink de 15 minutos", () => {
  let now = DAY;
  const store = memory({ vehicle_primary_context_v1: readyContext(DAY) });
  const observed = [];
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    let coordinated = coordinator(store, now, { anyone_away: true });
    if (attempt > 1) {
      assert.equal(coordinated[0], null);
      assert(coordinated[4]);
      execute(code.cacheProbeAccepted, {
        now,
        store,
        msg: coordinated[4],
      });
      assert.equal(
        coordinator(store, now + 1_000, { anyone_away: true }),
        null,
      );
      now += 15_000;
      coordinated = coordinator(store, now, { anyone_away: true });
    }
    assert(coordinated[0]);
    assert.equal(coordinated[3], null);
    const state = store.get(KEY);
    observed.push((state.next_allowed_at - now) / 60_000);
    const serviceFailure = execute(code.error, {
      now,
      store,
      msg: { error: { source: { name: "force_refresh" }, message: "timeout" } },
    });
    assert.equal(store.get(KEY).engine_bypass_recovery_pending, false);
    if (attempt === 1) {
      assert.deepEqual(JSON.parse(serviceFailure[1].payload), {
        requested_state: "ON",
        source: "api_failure",
      });
      execute(code.refreshCatalog, { msg: serviceFailure[0], store, now });
      assert.match(serviceFailure[0].alert.title, /Erro ao atualizar veículo/);
      const guarded = execute(code.notificationGuard, {
        now,
        store,
        msg: serviceFailure[0],
      });
      assert(guarded[0]);
      assert(guarded[1]);
      assert.equal(guarded[2], null);
    } else {
      assert.equal(serviceFailure, null);
      assert.equal(store.get(KEY).engine_communication_failed, true);
    }
    now = state.next_allowed_at;
  }
  assert.deepEqual(observed, [15, 15, 15, 15, 15]);
  const saturated = store.get(KEY);
  assert.equal(saturated.attempts, 5);
  assert.equal(coordinator(store, now - 1, { anyone_away: true }), null);
});

scenario("21 stale de segurança não quebra cooldown do último wake", () => {
  const store = memory({
    vehicle_primary_context_v1: {
      ready: false,
      stale: true,
      engine_stale: true,
    },
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_success_at: DAY,
      last_request_at: DAY,
      next_allowed_at: DAY + 15 * 60_000,
    },
  });
  assert.equal(coordinator(store, DAY + 5 * 60_000, {
    vehicle_primary_ready: false,
    recovery_needed: true,
    reason: "startup_or_periodic_reconciliation",
  }), null);
  assert.equal(store.get(KEY).state, "cooldown");
  assert(coordinator(store, DAY + 15 * 60_000, {
    vehicle_primary_ready: false,
    recovery_needed: true,
    reason: "startup_or_periodic_reconciliation",
  })[0]);
});

scenario("19 dry-run percorre a fronteira final sem chamada externa", () => {
  const store = memory({
    vehicle_primary_context_v1__test: readyContext(DAY),
  });
  const coordinated = coordinator(
    store,
    DAY,
    { test_mode: true, test_now: DAY, anyone_away: true },
  );
  const guarded = execute(code.dispatchGuard, {
    now: DAY,
    store,
    msg: coordinated[0],
  });
  assert.equal(guarded[0], null);
  assert.equal(guarded[1].payload.dispatched, false);
  execute(code.dryRun, { now: DAY, store, msg: guarded[1] });
  assert.equal(store.get("vehicle_primary_last_dry_run_v1").external_call_sent, false);

  const trip = execute(code.tripGuard, {
    now: DAY,
    store,
    msg: { payload: { test_mode: true } },
  });
  assert.equal(trip[0], null);
  assert.equal(trip[1].payload.dispatched, false);
});

scenario("20 alerta real sintético chega somente ao terminal dry-run", () => {
  const store = memory();
  const guarded = execute(code.notificationGuard, {
    now: DAY,
    store,
    msg: {
      payload: {
        test_mode: true,
        side_effect: "notify:resident_primary+persistent_notification",
      },
      alert: {
        title: "TESTE — Erro ao atualizar veículo",
        message: "TESTE — HTTP diferente de 200/202.",
      },
      notification: {
        id: "vehicle_primary_refresh_failed",
        title: "TESTE — Erro ao atualizar veículo",
        message: "TESTE — HTTP diferente de 200/202.",
      },
    },
  });
  assert.equal(guarded[0], null);
  assert.equal(guarded[1], null);
  assert.equal(guarded[2].payload.notification_sent, false);
  assert.equal(guarded[2].payload.persistent_notification_created, false);
  execute(code.dryRun, { now: DAY, store, msg: guarded[2] });
  assert.equal(store.get("vehicle_primary_last_dry_run_v1").dispatched, false);
});

scenario("32 cache novo evita wake redundante no vencimento do retry", () => {
  const baseline = DAY - 20 * 60_000;
  const previousRequestAt = DAY - 16 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: previousRequestAt,
      last_request_at: previousRequestAt,
      next_allowed_at: DAY,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  const probe = coordinator(store, DAY, { anyone_away: true });
  assert.equal(probe[0], null);
  assert(probe[4]);
  execute(code.cacheProbeAccepted, {
    now: DAY,
    store,
    msg: probe[4],
  });
  normalize(store, DAY + 15_000, DAY + 15_000);
  const state = store.get(KEY);
  assert.equal(state.awaiting_evidence, false);
  assert.equal(state.attempts, 0);
  assert.equal(state.cache_probe_completed_for_request_at, null);
  assert.equal(
    coordinator(store, DAY + 15_001, { anyone_away: true }),
    null,
  );
});

scenario("32a dado passivo tardio não confirma wake antigo", () => {
  const baseline = DAY - 13 * 60 * 60_000;
  const previousRequestAt = DAY - 12 * 60 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      version: 10,
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: previousRequestAt,
      last_request_at: previousRequestAt,
      next_allowed_at: DAY,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  const probe = coordinator(store, DAY, { anyone_away: true });
  assert(probe[4]);
  execute(code.cacheProbeAccepted, {
    now: DAY,
    store,
    msg: probe[4],
  });
  normalize(store, DAY + 15_000, DAY + 15_000, DAY - 60_000);
  const afterPassiveData = store.get(KEY);
  assert.equal(afterPassiveData.awaiting_evidence, true);
  assert.equal(afterPassiveData.last_success_at ?? 0, 0);

  const wake = coordinator(store, DAY + 15_000, { anyone_away: true });
  assert(wake[0]);
  assert.equal(wake[4], null);
  assert.equal(store.get(KEY).last_request_at, DAY + 15_000);
});

scenario("33 cache antigo libera um único wake após a propagação", () => {
  const baseline = DAY - 20 * 60_000;
  const previousRequestAt = DAY - 15 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: false,
      last_attempt_at: previousRequestAt,
      last_request_at: previousRequestAt,
      next_allowed_at: DAY,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  const probe = coordinator(store, DAY, { anyone_away: true });
  execute(code.cacheProbeAccepted, {
    now: DAY,
    store,
    msg: probe[4],
  });
  normalize(store, DAY + 15_000, DAY + 15_000, baseline);
  const wake = coordinator(store, DAY + 15_000, { anyone_away: true });
  assert(wake[0]);
  assert.equal(wake[4], null);
  assert.equal(store.get(KEY).attempts, 2);
  assert.equal(
    coordinator(store, DAY + 15_001, { anyone_away: true }),
    null,
  );
});

scenario("34 erro ao reler cache adia a sondagem sem enviar wake", () => {
  const previousRequestAt = DAY - 15 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY - 20 * 60_000),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      last_attempt_at: previousRequestAt,
      last_request_at: previousRequestAt,
      next_allowed_at: DAY,
      interval_ms: 15 * 60_000,
    },
  });
  const probe = coordinator(store, DAY, { anyone_away: true });
  assert(probe[4]);
  execute(code.error, {
    now: DAY,
    store,
    msg: {
      error: {
        source: { name: "Reler cache do vehicle_primary" },
        message: "service unavailable",
      },
    },
  });
  assert.equal(store.get(KEY).next_allowed_at, DAY + 15 * 60_000);
  assert.equal(
    coordinator(store, DAY + 1_000, { anyone_away: true }),
    null,
  );
});

scenario("36 falso legado sem endpoint é reavaliado pelo cache", () => {
  const previousRequestAt = DAY - 15 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: { ready: false, state: "unavailable" },
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      last_attempt_at: previousRequestAt,
      last_request_at: previousRequestAt,
      next_allowed_at: DAY + 10 * 60_000,
      interval_ms: 15 * 60_000,
      last_failure_class: "integration_unavailable",
    },
  });

  const result = coordinator(store, DAY, {
    vehicle_primary_ready: false,
    recovery_needed: true,
    anyone_away: true,
  });
  assert.equal(result[0], null);
  assert.equal(result[3], null);
  assert(result[4]);
  const state = store.get(KEY);
  assert.equal(state.state, "probing_cache");
  assert.equal(state.reason, "pre_wake_cache_probe");
  assert.equal(state.last_failure_class ?? null, null);
  assert.equal(state.attempts, 1);
});

scenario("37 endpoint ausente informa serviço e etapa no alerta", () => {
  const store = memory({
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      request_in_flight: true,
      failure_notified_at: 0,
      next_allowed_at: DAY + 15 * 60_000,
      interval_ms: 15 * 60_000,
    },
  });

  const result = execute(code.error, {
    now: DAY,
    store,
    msg: {
      error: {
        source: { name: "Reler cache do vehicle_primary" },
        message: "HomeAssistantError: Service kia_uvo.update not found.",
      },
    },
  });
  assert.equal(store.get(KEY).last_failure_class, "integration_unavailable");
  assert.equal(store.get(KEY).engine_communication_failed, true);
  execute(code.refreshCatalog, { msg: result[0], store, now: DAY });
  assert.match(result[0].alert.title, /Endpoint Bluelink indisponível/);
  assert.match(result[0].alert.translations.en.message, /kia_uvo\.update \(cache refresh\)/);
  assert.match(result[0].alert.message, /kia_uvo\.update/);
  assert.match(result[0].alert.message, /Reler cache do vehicle_primary/);
  assert.equal(result[0].notification.id, "vehicle_primary_refresh_failed");
  assert.deepEqual(JSON.parse(result[1].payload), {
    requested_state: "ON",
    source: "api_failure",
  });
});

scenario("37a deadline do provedor bloqueia chamadas automáticas após restart", () => {
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY),
    [KEY]: { attempts: 2 },
  });
  const retryAt = DAY + 2 * 60 * 60_000;
  const bypassCommand = execute(code.providerBackoffSync, {
    now: DAY,
    store,
    msg: {
      payload: {
        state: new Date(retryAt).toISOString(),
        attributes: { status: "rate_limited" },
      },
    },
  });

  const state = store.get(KEY);
  assert.equal(state.provider_retry_at, retryAt);
  assert.equal(state.next_allowed_at, retryAt);
  assert.equal(state.last_failure_class, "provider_backoff");
  assert.equal(state.engine_communication_failed, true);
  assert.equal(coordinator(store, DAY + 1_000, { anyone_away: true }), null);
  assert.equal(store.get(KEY).state, "backoff");
  assert.equal(bypassCommand.topic, "homeassistant/vehicle_primary/engine_bypass/set");
  assert.deepEqual(JSON.parse(bypassCommand.payload), {
    requested_state: "ON",
    source: "provider_backoff",
  });

  const recoveredCommand = execute(code.providerBackoffSync, {
    now: retryAt + 1,
    store,
    msg: {
      payload: {
        state: new Date(retryAt).toISOString(),
        attributes: { status: "available" },
      },
    },
  });
  assert.equal(store.get(KEY).engine_communication_failed, true);
  assert.equal(store.get(KEY).last_failure_class, "provider_backoff");
  assert.equal(store.get(KEY).awaiting_evidence, true);
  assert.equal(recoveredCommand, null);
});

scenario("37a1 aproximação não encurta o bloqueio imposto pelo provedor", () => {
  for (const restartPending of [true, false]) {
    const retryAt = DAY + 2 * 60 * 60_000;
    const store = memory({
      vehicle_primary_context_v1: readyContext(DAY),
      [KEY]: { interval_ms: 15 * 60_000, last_request_at: DAY - 20 * 60_000 },
    });
    execute(code.providerBackoffSync, {
      now: DAY, store,
      msg: { payload: { state: new Date(retryAt).toISOString(),
        attributes: { status: "rate_limited" } } },
    });
    const result = coordinator(store, DAY + 1_000, {
      resident_primary_state: "near_home",
      resident_secondary_state: "home",
      refresh_arrival_restart_pending: restartPending,
    });
    assert.equal(result, null, "não deve consultar o provedor durante seu bloqueio");
    assert.equal(store.get(KEY).interval_ms, (restartPending ? 1 : 5) * 60_000);
    assert.equal(store.get(KEY).next_allowed_at, retryAt);
    assert.equal(store.get(KEY).provider_retry_at, retryAt);
    for (const forced of [
      { reason: "manual_force" },
      { reason: "resident_departure", resident_departure_force: true },
      { reason: "resident_arrival_confirmation", resident_arrival_force: true },
    ]) {
      const blocked = coordinator(store, DAY + 2_000, {
        resident_primary_state: "near_home", ...forced,
      });
      assert.equal(blocked?.[0] ?? null, null, "sem wake durante rate limit externo");
      assert.equal(blocked?.[4] ?? null, null, "sem releitura durante rate limit externo");
      assert.equal(store.get(KEY).next_allowed_at, retryAt);
    }
    assert.notEqual(coordinator(store, retryAt + 1, {
      resident_primary_state: "near_home", reason: "manual_force",
    }), null, "o bloqueio termina quando o prazo do provedor vence");
  }
});

scenario("37a2 liberação antecipada do provedor retoma a cadência local", () => {
  const retryAt = DAY + 2 * 60 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY),
    [KEY]: { interval_ms: 15 * 60_000, last_request_at: DAY - 20 * 60_000 },
  });
  execute(code.providerBackoffSync, {
    now: DAY, store,
    msg: { payload: { state: new Date(retryAt).toISOString(),
      attributes: { status: "rate_limited" } } },
  });
  coordinator(store, DAY + 1_000, { resident_primary_state: "near_home" });
  execute(code.providerBackoffSync, {
    now: DAY + 60_000, store,
    msg: { payload: { state: new Date(retryAt).toISOString(),
      attributes: { status: "available" } } },
  });
  assert.equal(store.get(KEY).provider_retry_at, null);
  assert.equal(store.get(KEY).next_allowed_at, DAY + 60_000);
  assert.equal(store.get(KEY).engine_communication_failed, true,
    "liberação não substitui a confirmação por telemetria nova");
  assert.notEqual(coordinator(store, DAY + 60_001, {
    resident_primary_state: "near_home",
  }), null);
  const laterDeadline = retryAt + 60_000;
  const otherProtection = memory({ [KEY]: {
    provider_retry_at: retryAt, next_allowed_at: laterDeadline,
    reason: "in_flight", awaiting_evidence: true,
  } });
  execute(code.providerBackoffSync, {
    now: DAY + 60_000, store: otherProtection,
    msg: { payload: { state: new Date(retryAt).toISOString(),
      attributes: { status: "available" } } },
  });
  assert.equal(otherProtection.get(KEY).next_allowed_at, laterDeadline,
    "liberação não remove prazo posterior de outra proteção");
});

scenario("37b backoff esperado não reabre falha global do canvas", () => {
  const store = memory({ [KEY]: { interval_ms: 15 * 60_000 } });
  const warnings = [];
  const errors = [];
  const result = execute(code.error, {
    now: DAY,
    store,
    warnings,
    errors,
    msg: {
      error: {
        source: { name: "Atualizar viagens do dia após chegada" },
        message: "HomeAssistantError: Bluelink rate limit backoff is active",
      },
    },
  });
  assert.equal(errors.length, 0);
  assert.equal(warnings.length, 1);
  assert.equal(store.get(KEY).last_failure_class, "provider_backoff");
  assert.equal(
    store.get(KEY).failure_endpoint,
    "public_bindings.call (viagens do dia)",
  );
  assert.equal(store.get(KEY).engine_communication_failed, false);
  assert.equal(result[1], null, "falha de histórico não altera o bypass do motor");
});

scenario("38 sucesso semântico mantém 30 minutos com ambos em casa", () => {
  const requestAt = DAY - 5 * 60_000;
  const baseline = DAY - 20 * 60_000;
  const staleSignalAt = DAY - 20 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      last_attempt_at: requestAt,
      last_request_at: requestAt,
      next_allowed_at: requestAt + 15 * 60_000,
      interval_ms: 15 * 60_000,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  normalize(store, DAY, DAY, DAY - 60_000, {
    engineAt: staleSignalAt,
    lockAt: staleSignalAt,
  });
  assert.equal(
    store.get("vehicle_primary_context_v1").ready,
    true,
    "OFF conhecido continua pronto mesmo com timestamp antigo",
  );

  assert.equal(coordinator(store, DAY + 30_000, {
    resident_primary_state: "home",
    resident_secondary_state: "home",
    vehicle_primary_ready: false,
    recovery_needed: true,
  }), null);
  const state = store.get(KEY);
  assert.equal(state.interval_ms, 30 * 60_000);
  assert.equal(state.interval_policy, "both_home");
  assert.equal(state.next_allowed_at, DAY + 30 * 60_000);
});

scenario("39 sucesso semântico antigo não mascara recuperação", () => {
  const lastSuccessAt = DAY - 32 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: { ready: false },
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_success_at: lastSuccessAt,
      last_request_at: lastSuccessAt,
      next_allowed_at: DAY - 60_000,
      interval_ms: 30 * 60_000,
      last_evidence_domains: ["telemetry"],
    },
  });

  const result = coordinator(store, DAY, {
    resident_primary_state: "home",
    resident_secondary_state: "home",
    vehicle_primary_ready: false,
    recovery_needed: true,
  });
  assert(result[0]);
  assert.equal(store.get(KEY).interval_ms, 15 * 60_000);
  assert.equal(store.get(KEY).interval_policy, "recovery");
});

scenario("40 telemetria passiva antiga não invalida aceite saudável", () => {
  const oldRequestAt = DAY - 12 * 60 * 60_000;
  const passiveTelemetryAt = DAY - 60_000;
  const store = memory({
    vehicle_primary_context_v1: {
      ...readyContext(DAY),
      telemetry_updated_at: passiveTelemetryAt,
    },
    [KEY]: {
      version: 9,
      attempts: 0,
      awaiting_evidence: false,
      last_request_at: oldRequestAt,
      last_attempt_at: oldRequestAt,
      last_success_at: DAY,
      next_allowed_at: DAY + 30 * 60_000,
      interval_ms: 30 * 60_000,
      last_evidence_domains: ["telemetry"],
    },
  });

  const result = coordinator(store, DAY, {
    resident_primary_state: "home",
    resident_secondary_state: "home",
  });
  assert.equal(result, null);
  const state = store.get(KEY);
  assert.equal(state.version, 14);
  assert.equal(state.awaiting_evidence, false);
  assert.equal(state.last_success_at, DAY);
  assert.equal(state.last_failure_class ?? null, null);
  assert.equal(state.reason, "scheduled_refresh");
});

scenario("41 mudança real de classe de falha gera novo alerta", () => {
  const store = memory({
    [KEY]: {
      attempts: 2,
      awaiting_evidence: true,
      failure_notified_at: DAY - 60_000,
      failure_notification_key:
        "no_fresh_data|public_bindings.call (wake do veículo)",
      last_failure_class: "no_fresh_data",
      next_allowed_at: DAY + 15 * 60_000,
      interval_ms: 15 * 60_000,
    },
  });

  const failure = execute(code.error, {
    now: DAY,
    store,
    msg: {
      error: {
        source: { name: "Acionar wake do vehicle_primary" },
        message: "request timed out",
      },
    },
  });
  assert(failure);
  assert.equal(store.get(KEY).last_failure_class, "timeout");
  assert.equal(store.get(KEY).engine_communication_failed, true);
  execute(code.refreshCatalog, { msg: failure[0], store, now: DAY });
  assert.match(failure[0].alert.message, /tempo esgotado/);
  assert.match(failure[0].alert.translations.en.message, /the request timed out/);
  assert(failure[1], "falha real deve ativar o bypass automático");

  const duplicate = execute(code.error, {
    now: DAY + 1_000,
    store,
    msg: {
      error: {
        source: { name: "Acionar wake do vehicle_primary" },
        message: "request timed out",
      },
    },
  });
  assert.equal(duplicate, null);
});

scenario("41a HTTP 403 é identificado como backoff do provedor", () => {
  const store = memory({
    [KEY]: {
      attempts: 1,
      awaiting_evidence: true,
      next_allowed_at: DAY + 15 * 60_000,
      interval_ms: 15 * 60_000,
    },
  });
  const failure = execute(code.error, {
    now: DAY,
    store,
    msg: {
      error: {
        source: { name: "Forçar refresh do vehicle_primary" },
        message:
          "HomeAssistantError: Bluelink provider denied vehicle refresh; " +
          "403 Client Error: Forbidden",
      },
    },
  });
  assert(failure);
  assert.equal(store.get(KEY).last_failure_class, "provider_backoff");
  assert.equal(store.get(KEY).engine_communication_failed, true);
  execute(code.refreshCatalog, { msg: failure[0], store, now: DAY });
  assert.match(failure[0].alert.message, /temporariamente recusado/);
  assert.match(failure[0].alert.message, /Forçar refresh/);
  assert(failure[1], "HTTP 403 deve ativar o bypass automático");
});

scenario("42 somente telemetria nova limpa detalhes e fecha alerta", () => {
  const baseline = DAY - 10 * 60_000;
  const requestAt = DAY - 5 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      version: 10,
      attempts: 2,
      awaiting_evidence: true,
      last_attempt_at: requestAt,
      last_request_at: requestAt,
      next_allowed_at: DAY + 10 * 60_000,
      baseline_observed_at: { telemetry: baseline },
      engine_communication_failed: true,
      failure_notified_at: requestAt,
      failure_notification_key:
        "no_fresh_data|public_bindings.call (wake do veículo)",
      last_failure_class: "no_fresh_data",
      failure_endpoint: "public_bindings.call (wake do veículo)",
      failure_stage: "confirmação semântica em até 20 min",
    },
  });

  execute(code.accepted, { now: DAY, store, msg: command() });
  const accepted = store.get(KEY);
  assert.equal(accepted.last_failure_class, "no_fresh_data");
  assert.equal(accepted.engine_communication_failed, true);
  assert.equal(accepted.recovery_notification_pending ?? false, false);

  normalize(store, DAY + 1_000, DAY + 1_000);
  const recovered = store.get(KEY);
  assert.equal(recovered.last_failure_class, null);
  assert.equal(recovered.failure_endpoint, null);
  assert.equal(recovered.failure_stage, null);
  assert.equal(recovered.recovery_notification_pending, true);

  const telemetry = execute(code.telemetry, {
    now: DAY + 1_000,
    store,
    msg: { payload: {} },
  });
  assert.equal(telemetry[1].notification.id, "vehicle_primary_refresh_failed");
  assert.equal(telemetry[1].notification.dismiss_only, true);
  const dismiss = execute(code.notificationGuard, {
    now: DAY + 1_000,
    store,
    msg: telemetry[1],
  });
  assert.equal(dismiss[0], null);
  assert.equal(dismiss[1], null);
  assert.equal(dismiss[2], null);
  assert.equal(dismiss[3].notification.id, "vehicle_primary_refresh_failed");
  assert.equal(store.get(KEY).recovery_notification_pending, false);
});

scenario("44 saída ignora deadline, mas não duplica o mesmo wake", () => {
  const departureAt = DAY;
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY),
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_request_at: DAY - 60_000,
      last_success_at: DAY - 60_000,
      next_allowed_at: DAY + 29 * 60_000,
      interval_ms: 30 * 60_000,
    },
  });
  const departure = {
    reason: "resident_departure",
    recovery_reason: "resident_departure",
    resident_departure_force: true,
    departure_event_at: departureAt,
    force_recovery: true,
    resident_primary_state: "not_home",
    resident_secondary_state: "home",
  };

  const first = coordinator(store, DAY + 1_000, departure);
  assert(first[0]);
  assert.equal(store.get(KEY).resident_departure_force, true);
  assert.equal(store.get(KEY).last_request_at, DAY + 1_000);

  const duplicate = coordinator(store, DAY + 2_000, departure);
  assert.equal(duplicate, null);
  assert.equal(store.get(KEY).last_request_at, DAY + 1_000);

  const phoneStore = memory({ people_context_v1: {} });
  const phoneResult = execute(code.peopleRefresh, {
    now: DAY + 1_000,
    store: phoneStore,
    msg: command(departure),
  });
  assert.equal(phoneResult, null);
  assert.equal(phoneStore.get("security_people_last_refresh_at"), undefined);
});

scenario("45 aceite sem mudança mantém espera entre saídas consecutivas", () => {
  const firstDepartureAt = DAY;
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY - 60_000),
  });
  const first = coordinator(store, firstDepartureAt, {
    reason: "resident_departure",
    recovery_reason: "resident_departure",
    resident_departure_force: true,
    departure_event_at: firstDepartureAt,
    force_recovery: true,
    resident_primary_state: "not_home",
    resident_secondary_state: "home",
  });
  assert(first[0]);
  assert.equal(first[3], null);

  execute(code.accepted, {
    now: DAY + 10_000,
    store,
    msg: { payload: {} },
  });

  const second = coordinator(store, DAY + 90_000, {
    reason: "resident_departure",
    recovery_reason: "resident_departure",
    resident_departure_force: true,
    departure_event_at: DAY + 89_000,
    force_recovery: true,
    resident_primary_state: "not_home",
    resident_secondary_state: "not_home",
  });
  assert(second[0]);
  assert.equal(second[3], null);
  assert.equal(store.get(KEY).evidence_wait_started_at, DAY);
  assert.equal(store.get(KEY).last_failure_class ?? null, null);
});

scenario("46 migração v13 reabre falso sucesso até telemetria avançar", () => {
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY - 60_000),
    [KEY]: {
      version: 13,
      attempts: 0,
      awaiting_evidence: false,
      evidence_wait_started_at: DAY,
      last_attempt_at: DAY + 90_000,
      last_request_at: DAY + 90_000,
      service_accepted_at: DAY + 100_000,
      next_allowed_at: DAY + 30 * 60_000,
      interval_ms: 15 * 60_000,
      last_success_at: DAY + 100_000,
      last_success_reason: "api_accepted_200_or_202",
      last_evidence_at: DAY - 60_000,
      last_evidence_domains: ["api"],
    },
  });
  const result = coordinator(store, DAY + 20 * 60_000, {
    resident_primary_state: "not_home",
    resident_secondary_state: "not_home",
  });
  const state = store.get(KEY);
  assert.equal(state.version, 14);
  assert.equal(state.awaiting_evidence, true);
  assert.equal(state.last_success_at, DAY - 60_000);
  assert.equal(state.last_success_reason, "previous_semantic_evidence");
  assert.deepEqual([...state.last_evidence_domains], ["telemetry"]);
  assert.equal(state.interval_policy, "recovery");
  assert(result[4], "migração vencida deve reler cache antes do novo wake");
});

scenario("47 sucesso limpa o início da espera semântica", () => {
  const baseline = DAY - 10 * 60_000;
  const requestAt = DAY - 5 * 60_000;
  const store = memory({
    vehicle_primary_context_v1: readyContext(baseline),
    [KEY]: {
      version: 11,
      attempts: 1,
      awaiting_evidence: true,
      evidence_wait_started_at: requestAt,
      last_attempt_at: requestAt,
      last_request_at: requestAt,
      next_allowed_at: DAY + 10 * 60_000,
      baseline_observed_at: { telemetry: baseline },
    },
  });

  normalize(store, DAY, DAY, DAY - 60_000);
  assert.equal(store.get(KEY).awaiting_evidence, false);
  assert.equal(store.get(KEY).evidence_wait_started_at, null);
});

scenario("48 chegada em casa ignora deadline para confirmar o carro", () => {
  const store = memory({
    vehicle_primary_context_v1: readyContext(DAY - 60_000),
    [KEY]: {
      attempts: 0,
      awaiting_evidence: false,
      last_request_at: DAY - 60_000,
      last_success_at: DAY - 60_000,
      next_allowed_at: DAY + 29 * 60_000,
      interval_ms: 30 * 60_000,
    },
  });
  const result = coordinator(store, DAY, {
    reason: "resident_arrival_confirmation",
    force_recovery: true,
    resident_arrival_force: true,
    resident_primary_state: "home",
    resident_secondary_state: "home",
  });
  assert(result?.[0], "a confirmação final deve solicitar um wake imediato");
  assert.equal(store.get(KEY).resident_arrival_force, true);
  assert.equal(store.get(KEY).reason, "resident_arrival_confirmation");
  assert.equal(store.get(KEY).last_request_at, DAY);
});

scenario("49 confirmação de chegada atravessa a pausa da madrugada", () => {
  const store = memory({ vehicle_primary_context_v1: readyContext(NIGHT) });
  const result = coordinator(store, NIGHT, {
    reason: "resident_arrival_confirmation",
    force_recovery: true,
    resident_arrival_force: true,
    resident_primary_state: "home",
    resident_secondary_state: "home",
  });
  assert(result?.[0], "a chegada deve confirmar o carro mesmo na madrugada");

  const ordinary = coordinator(memory(), NIGHT, {
    reason: "resident_arrival_confirmation",
    force_recovery: true,
    resident_primary_state: "home",
    resident_secondary_state: "home",
  });
  assert.equal(ordinary, null, "sem o gate visual explícito a pausa deve permanecer");
});


scenario("HA disconnect preserves vehicle evidence and never enables bypass", () => {
  const baseline = { request_in_flight: true, in_flight_until: DAY + 90000,
    attempts: 2, next_allowed_at: DAY + 60000, provider_retry_at: DAY + 120000,
    engine_communication_failed: false, awaiting_evidence: true };
  const messages = ["NoConnectionError", "Connection lost",
    'Error: Unrecognized error: {"type":"result","success":false,"error":{"code":3,"message":"Connection lost"}}'];
  for (const test of [false, true]) for (const message of messages) {
    const key = KEY + (test ? "__test" : "");
    const store = memory({ [KEY]: structuredClone(baseline), [key]: structuredClone(baseline) });
    const errors = [], warnings = [];
    const result = execute(code.error, { now: DAY, store, errors, warnings,
      msg: { _location_test: test, error: { source: { name: "Forçar refresh do vehicle_primary" }, message } } });
    assert.equal(result, null, "no notification or bypass side effect");
    assert.equal(errors.length, 0, "do not manufacture a second node error");
    assert.equal(warnings.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(store.get(key))), { ...baseline, request_in_flight: false, in_flight_until: null });
    if (test) assert.deepEqual(store.get(KEY), baseline, "dry-run must not alter production");
  }
});

scenario("nearby stop outside near_home keeps engine polling active", () => {
  const policy = { version: 1, complete: true, arrival_armed_interval_minutes: 1,
    approaching_interval_minutes: 5, away_interval_minutes: 15, home_interval_minutes: 30,
    quiet_start_hour: 0, quiet_end_hour: 6, in_flight_lease_seconds: 120,
    cache_probe_settle_seconds: 15, provider_backoff_max_hours: 6,
    semantic_evidence_window_minutes: 20, unknown_location_start_hour: 7, unknown_location_end_hour: 22 };
  for (const role of ["resident_primary", "resident_secondary"])
  for (const sample of [
    { distance: 500, age: 0, ready: true, on: false, expected: true },
    { distance: 500, age: 0, ready: true, on: true, expected: true },
    { distance: 1501, age: 0, ready: true, on: false, expected: false },
    { distance: null, age: 0, ready: true, on: false, expected: false },
    { distance: 500, age: 16 * 60000, ready: true, on: false, expected: false },
    { distance: 500, age: 0, ready: false, on: false, expected: false },
  ]) {
    const store = memory({ [POLICY_KEY]: policy, vehicle_primary_context_v1: {
      ...readyContext(DAY), engine_state_valid: true, engine_on: sample.on } });
    const selected = execute(code.policy, { now: DAY, store, msg: { payload: {
      kind: "refresh_command", resident_primary_state: "home", resident_secondary_state: "home",
      resident_primary_ready: true, resident_secondary_ready: true,
      [role + "_state"]: "not_home", [role + "_ready"]: sample.ready,
      [role + "_distance_m"]: sample.distance, [role + "_updated_at"]: DAY - sample.age,
      vehicle_primary_ready: true,
    } } }).find(Boolean);
    assert.equal(selected.payload.refresh_anyone_approaching, sample.expected);
    assert.equal(selected.payload.refresh_arrival_restart_pending, sample.expected && !sample.on);
    if (sample.expected) {
      assert.equal(selected.payload.refresh_proximity_source, "resident_nearby_stop");
      runVisualCoordinator(selected, store, DAY);
      assert.equal(store.get(KEY).interval_ms, (sample.on ? 5 : 1) * 60000,
        "the published coordinator must consume the selected fast interval");
    }
    assert.equal(selected.payload.kind, "refresh_command", "polling is not an arrival or light authorization");
  }
});

console.log(`vehicle_primary refresh scheduler: ${passed.length} cenários aprovados.`);
