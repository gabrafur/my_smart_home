import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import jsonata from "jsonata";
import { fileURLToPath } from "node:url";

const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const functionDir = path.join(toolsDir, "functions");
const flows = JSON.parse(
  fs.readFileSync(path.resolve(process.argv[2] ?? path.resolve(toolsDir, "../flows.json")), "utf8"),
);
const byId = new Map(flows.map((node) => [node.id, node]));
const logicalWireTargets = (id, output) => (byId.get(id)?.wires?.[output] ?? []).flatMap((targetId) => {
  const target = byId.get(targetId);
  const generatedRoute = target?.notification_hub_wire_route || /^notification_hub_wire_out_[a-f0-9]{12}$/.test(target?.id ?? "");
  if (target?.type !== "link out" || !generatedRoute) return [targetId];
  return (target.links ?? []).flatMap((linkInId) => byId.get(linkInId)?.wires?.[0] ?? []);
});

function source(name) {
  return fs.readFileSync(path.join(functionDir, name), "utf8");
}

function runtime(code, options) {
  // The result monitor is two visual steps: classifier (two outputs) → attempt ledger.
  if (Array.isArray(code)) {
    const first = runtime(code[0], options);
    const [confirmed, evidence] = first.result ?? [null, null];
    if (!evidence) return { ...first, result: confirmed };
    const second = runtime(code[1], { ...options, msg: evidence, values: Object.fromEntries(first.store) });
    return { ...second, logs: [...first.logs, ...second.logs] };
  }
  return runtimeStep(code, options);
}

function runtimeStep(code, { msg, values = {}, now }) {
  const store = new Map(Object.entries(values));
  const logs = [];
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(value) {
      super(value === undefined ? now : value);
    }
    static now() {
      return now;
    }
  }
  const sandbox = {
    msg,
    Date: FixedDate,
    flow: {
      get(key) {
        return store.get(key);
      },
      set(key, value) {
        store.set(key, value);
      },
    },
    node: {
      log(value) { logs.push(String(value)); },
      warn(value) { logs.push(String(value)); },
      error(value) { logs.push(String(value)); },
      status() {},
    },
    console,
  };
  const result = vm.runInNewContext(`(function () {\n${code}\n})()`, sandbox);
  return { result, store, logs };
}

const quietHours = source("vehicle-primary-refresh-quiet-hours.js");
const manual = source("vehicle-primary-manual-refresh.js");
const telemetry = source("vehicle-primary-refresh-telemetry.js");
const providerBackoffSync = source("vehicle-primary-provider-backoff-sync.js");
const remoteCommandMonitor = [source("vehicle-primary-remote-command-monitor.js"),
  source("vehicle-primary-remote-attempt-ledger.js")];
const remoteCommandCatalog = source("vehicle-primary-command-notification-catalog.js");
const remoteCommandGuard = source("vehicle-primary-remote-command-dispatch-guard.js");
const now = Date.parse("2026-08-17T03:00:00Z");

function refreshStatus({ raw = {}, context = {}, at = now } = {}) {
  const { result } = runtime(telemetry, {
    now: at,
    msg: {},
    values: {
      security_vehicle_primary_refresh_v1: raw,
      vehicle_primary_context_v1: context,
    },
  });
  return JSON.parse(result[0][3].payload);
}

function resolvedPolicy(overrides = {}) {
  const primary = String(overrides.resident_primary_state ?? "").toLowerCase();
  const secondary = String(overrides.resident_secondary_state ?? "").toLowerCase();
  const anyResidentAway = overrides.any_resident_away === true;
  const bothHome = primary === "home" && secondary === "home" && !anyResidentAway;
  const away = new Set(["not_home", "near_home"]);
  const anyoneAwayOrApproaching =
    anyResidentAway ||
    overrides.anyone_away === true ||
    away.has(primary) ||
    away.has(secondary);
  const anyoneApproaching =
    primary === "near_home" || secondary === "near_home";
  return {
    ...overrides,
    refresh_policy_version: 1,
    refresh_policy_config: {
      arrival_armed_interval_ms: 1 * 60_000,
      approaching_interval_ms: 5 * 60_000,
      away_interval_ms: 15 * 60_000,
      home_interval_ms: 30 * 60_000,
      quiet_start_hour: 0,
      quiet_end_hour: 6,
    },
    refresh_resident_states_known: primary.length > 0 && secondary.length > 0,
    refresh_both_residents_home: bothHome,
    refresh_anyone_approaching: anyoneApproaching,
    refresh_anyone_away: anyoneAwayOrApproaching,
    refresh_interval_ms: anyoneApproaching
      ? 5 * 60_000
      : bothHome ? 30 * 60_000 : 15 * 60_000,
    refresh_interval_policy: anyoneApproaching
      ? "approaching"
      : bothHome ? "both_home" : "away",
  };
}

{
  const failureMessage = {
    payload: {
      test_mode: true,
      state: "failed",
      attributes: {
        command: "lock",
        failure_stage: "confirmation",
        reason: "falha simulada após o aceite",
        updated_at: "test-failure",
      },
      preconditions: {
        front_left_door: { state: "off" },
        front_right_door: { state: "off" },
        back_left_door: { state: "on" },
        back_right_door: { state: "off" },
        trunk: { state: "off" },
        engine: { state: "off" },
        lock: { state: "unlocked" },
        telemetry: { state: "2026-08-17T02:45:00Z" },
      },
    },
    _vehicle_primary_remote_command_test: true,
  };
  const failure = runtime(remoteCommandMonitor, {
    now,
    msg: structuredClone(failureMessage),
  });
  runtime(remoteCommandCatalog, { msg: failure.result, now });
  assert.equal(failure.result.alert.title, "TESTE — falha no comando do Creta");
  assert.match(failure.result.alert.message, /travar as portas/);
  assert.match(failure.result.alert.message, /porta traseira esquerda aberta/);
  assert.match(failure.result.alert.message, /15 min/);
  assert.doesNotMatch(failure.result.alert.message, /Motivo informado/);
  assert.equal(failure.result.notification.id, "vehicle_primary_remote_command_failed");
  assert.match(failure.result.alert.translations.en.title, /^TESTE/);
  assert.match(failure.result.alert.translations.en.message, /rear left door open/);
  assert.match(failure.result.alert.translations.en.message, /15 minutes old/);

  const duplicate = runtime(remoteCommandMonitor, {
    now: now + 1_000,
    values: Object.fromEntries(failure.store),
    msg: structuredClone(failureMessage),
  });
  assert.equal(duplicate.result, null);

  const guarded = runtime(remoteCommandGuard, {
    now,
    msg: failure.result,
  });
  assert.equal(guarded.result[0], null);
  assert.equal(guarded.result[1], null);
  assert.equal(guarded.result[2].payload.simulated, true);
  assert.equal(guarded.result[2].payload.dispatched, false);
  assert.equal(guarded.result[2].payload.notification_sent, false);
  assert.equal(guarded.result[2].payload.persistent_notification_created, false);
}

{
  const success = runtime(remoteCommandMonitor, {
    now,
    msg: {
      payload: {
        test_mode: true,
        state: "accepted",
        attributes: { command: "unlock", updated_at: "test-success" },
      },
      _vehicle_primary_remote_command_test: true,
    },
  });
  assert.equal(success.result, null);
}

{
  const request = (command, options = {}) => ({ payload: { state: "accepted", ...options,
    attributes: { command, result_stage: "confirmed", accepted_at: "2026-08-17T02:59:00Z", ...options.attributes },
  } });
  for (const noConfirmation of [
    request("unlock"), request("climate_on", { state: "requesting" }),
    request("climate_on", { attributes: { result_stage: "awaiting_confirmation" } }),
    request("climate_on", { attributes: { accepted_at: null } }),
  ]) {
    assert.equal(runtime(remoteCommandMonitor, { now, msg: noConfirmation }).result, null);
  }

  let values = {};
  for (const command of ["climate_on", "climate_off"]) {
    const observed = runtime(remoteCommandMonitor, { now, values, msg: request(command) });
    values = Object.fromEntries(observed.store);
    assert.equal(observed.result.payload.event, "vehicle_remote_command_confirmed");
    assert.equal(observed.result.vehicle_command_notice.climate, true);
    const formatted = runtime(remoteCommandCatalog, { now, msg: observed.result }).result;
    assert.equal(formatted.alert.severity, "resolved");
    assert.match(formatted.alert.message, /O Bluelink confirmou a execução/);
    assert.match(formatted.alert.translations.en.message, /Bluelink confirmed the remote command/);
    const guarded = runtime(remoteCommandGuard, { now, msg: formatted }).result;
    assert.equal(guarded[0], formatted);
    assert.equal(guarded[1], null);
    assert.equal(guarded[2], null);
    assert.equal(runtime(remoteCommandMonitor, { now: now + 1_000, values, msg: request(command) }).result, null);
  }

  const dryMessage = runtime(remoteCommandMonitor, { now, msg: request("climate_on", { test_mode: true }) }).result;
  runtime(remoteCommandCatalog, { now, msg: dryMessage });
  const [mobile, persistent, dry] = runtime(remoteCommandGuard, { now, msg: dryMessage }).result;
  assert.equal(mobile, null);
  assert.equal(persistent, null);
  assert.match(dry.alert.title, /^TESTE/);
  assert.equal(dry.payload.side_effect, "notify:resident_primary+resident_secondary");
  assert.equal(dry.payload.dispatched, false);
}

{
  for (const failure_stage of ["preflight", "local_concurrency", "request", "confirmation", "confirmation_result"]) {
    const msg = { payload: { state: "failed", attributes: { command: "climate_on", failure_stage,
      failed_at: "2026-08-17T02:59:00Z", reason: "Bluelink returned final command status FAILED" },
      preconditions: { front_left_door: { state: "on" } },
    } };
    const observed = runtime(remoteCommandMonitor, { now, msg: structuredClone(msg) });
    assert.equal(observed.result.vehicle_command_notice.climate, true);
    assert.equal(observed.result.payload.failure_stage, failure_stage);
    const formatted = runtime(remoteCommandCatalog, { now, msg: observed.result }).result;
    assert.match(formatted.alert.message, /porta dianteira esquerda aberta/);
    assert.match(formatted.alert.message, /Bluelink returned final command status FAILED/);
    assert.match(formatted.alert.message, /O que fazer:/);
    assert.match(formatted.alert.translations.en.message, /What to do:/);
    const [mobile, persistent, dry] = runtime(remoteCommandGuard, { now, msg: formatted }).result;
    assert.equal(mobile, formatted);
    assert.equal(persistent, formatted);
    assert.equal(dry, null);
    assert.equal(runtime(remoteCommandMonitor, { now, values: Object.fromEntries(observed.store), msg }).result, null);
  }
}

{
  const { result } = runtime(manual, {
    now,
    msg: { payload: { event_type: "manual_refresh" } },
  });
  assert.equal(result.payload.kind, "refresh_tick");
  assert.equal(result.payload.reason, "manual_force");
  assert.equal(result.payload.force_recovery, true);
}

{
  const { result, store } = runtime(quietHours, {
    now,
    values: {
      vehicle_primary_context_v1: { ready: true },
      security_vehicle_primary_refresh_v1: {
        attempts: 0,
        awaiting_evidence: false,
        last_success_at: 0,
        next_allowed_at: 0,
      },
    },
    msg: { payload: {
      kind: "refresh_command",
      ...resolvedPolicy({
        anyone_away: false,
        resident_primary_state: "home",
        resident_secondary_state: "home",
      }),
    } },
  });
  assert.equal(result, null);
  assert.equal(store.get("security_vehicle_primary_refresh_v1").state, "waiting");
  assert.equal(
    store.get("security_vehicle_primary_refresh_v1").reason,
    "quiet_hours_both_home",
  );
}

{
  const { result } = runtime(telemetry, {
    now,
    values: {
      security_vehicle_primary_refresh_v1: {
        state: "backoff",
        reason: "api_error",
        attempts: 3,
        awaiting_evidence: true,
        last_attempt_at: now - 40_000,
        next_allowed_at: now + 58_000,
        last_success_reason: "fresh_telemetry_engine_state_known",
        lighting_ready_after_wake: true,
        engine_communication_failed: false,
        last_evidence_domains: ["telemetry"],
      },
      vehicle_primary_context_v1: {
        telemetry_updated_at: now - 27 * 60_000,
        cache_scanned_at: now - 16 * 60_000,
      },
    },
    msg: {},
  });
  assert.equal(result[0].length, 4);
  assert.equal(result[0][0].topic, "homeassistant/sensor/creta_refresh_coordinator/config");
  assert.equal(result[0][0].payload, "");
  assert.equal(result[0][0].retain, true);
  assert.equal(
    result[0][1].topic,
    "homeassistant/sensor/vehicle_primary_refresh_coordinator_source/config",
  );
  assert.equal(result[0][1].payload, "");
  const discovery = JSON.parse(result[0][2].payload);
  assert.equal(discovery.name, "Refresh Coordinator");
  assert.equal(discovery.object_id, "vehicle_primary_refresh_coordinator");
  assert.equal(discovery.unique_id, "vehicle_primary_refresh_coordinator");
  assert.equal(
    result[0][2].topic,
    "homeassistant/sensor/vehicle_primary_refresh_coordinator/config",
  );
  const payload = JSON.parse(result[0][3].payload);
  assert.equal(payload.state, "backoff");
  assert.equal(payload.attempt, 3);
  assert.equal(payload.remaining_seconds, 58);
  assert.equal(payload.failure_endpoint, null);
  assert.equal(payload.failure_stage, null);
  assert.equal(payload.last_success_reason, "fresh_telemetry_engine_state_known");
  assert.equal(payload.lighting_ready_after_wake, true);
  assert.equal(payload.engine_communication_failed, false);
  assert.deepEqual(payload.last_evidence_domains, ["telemetry"]);
  assert.equal(payload.refresh_health, "attention");
  assert.equal(payload.data_freshness, "healthy");
  assert.equal(payload.cache_freshness, "healthy");
}

{
  const healthyAt27Minutes = refreshStatus({
    raw: { interval_ms: 5 * 60_000 },
    context: {
      telemetry_updated_at: now - 27 * 60_000,
      cache_scanned_at: now - 20 * 60_000,
    },
  });
  assert.equal(healthyAt27Minutes.data_freshness, "healthy");
  assert.equal(healthyAt27Minutes.data_freshness_reason, "fresh");
  assert.equal(healthyAt27Minutes.cache_freshness, "healthy");

  const attention = refreshStatus({
    raw: { interval_ms: 5 * 60_000 },
    context: {
      telemetry_updated_at: now - 31 * 60_000,
      cache_scanned_at: now - 21 * 60_000,
    },
  });
  assert.equal(attention.data_freshness, "attention");
  assert.equal(attention.cache_freshness, "attention");

  const critical = refreshStatus({
    raw: { interval_ms: 5 * 60_000 },
    context: {
      telemetry_updated_at: now - 61 * 60_000,
      cache_scanned_at: now - 31 * 60_000,
    },
  });
  assert.equal(critical.data_freshness, "critical");
  assert.equal(critical.cache_freshness, "critical");

  const planned = refreshStatus({
    raw: {
      state: "waiting",
      reason: "quiet_hours_both_home",
      interval_ms: 30 * 60_000,
    },
    context: {
      telemetry_updated_at: now - 4 * 60 * 60_000,
      cache_scanned_at: now - 16 * 60_000,
    },
  });
  assert.equal(planned.data_freshness, "healthy");
  assert.equal(planned.data_freshness_reason, "planned_quiet_hours");
  assert.equal(planned.refresh_health, "healthy");

  const active = refreshStatus({
    raw: { state: "in_flight" },
    context: {
      telemetry_updated_at: now - 10 * 60_000,
      cache_scanned_at: now - 10 * 60_000,
    },
  });
  assert.equal(active.refresh_health, "active");
  assert.equal(active.refresh_health_reason, "in_progress");
}

const ids = flows.map((node) => node.id);
for (const expected of [
  "vehicle_primary_manual_refresh_button_v1",
  "vehicle_primary_refresh_telemetry_tick_v1",
  "vehicle_primary_refresh_telemetry_v1",
  "vehicle_primary_refresh_mqtt_v1",
  "vehicle_primary_manual_refresh_blocked_notification_v1",
  "vehicle_primary_refresh_notification_requested_out_v1",
  "vehicle_primary_refresh_error_notification_out_v1",
  "vehicle_primary_refresh_notification_in_v1",
  "vehicle_primary_refresh_notification_guard_v1",
  "vehicle_primary_refresh_notify_primary_v1",
  "vehicle_primary_refresh_notify_persistent_v1",
  "vehicle_primary_refresh_dismiss_persistent_v1",
  "vehicle_primary_refresh_notification_dry_run_out_v1",
  "vehicle_primary_cache_probe_dispatch_guard_v1",
  "vehicle_primary_cache_probe_call_v1",
  "vehicle_primary_cache_probe_accepted_v1",
  "vehicle_primary_remote_command_event_v1",
  "vehicle_primary_remote_command_monitor_v1",
  "vehicle_primary_remote_command_guard_v1",
  "vehicle_primary_remote_command_notify_primary_v1",
  "vehicle_primary_remote_command_notify_persistent_v1",
  "vehicle_primary_remote_command_dry_run_out_v1",
  "vehicle_primary_remote_command_test_reset_v1",
  "vehicle_primary_remote_command_test_success_v1",
  "vehicle_primary_remote_command_test_failure_v1",
  "vehicle_primary_lock_intent_v1",
  "vehicle_primary_unlock_intent_v1",
  "vehicle_primary_remote_request_command_v1",
  "vehicle_primary_remote_target_available_v1",
  "vehicle_primary_remote_not_busy_v1",
  "vehicle_primary_remote_test_mode_v1",
  "vehicle_primary_remote_effect_select_v1",
  "vehicle_primary_remote_request_call_v1",
  "vehicle_primary_remote_request_unlock_call_v1",
  "vehicle_primary_remote_request_call_catch_v1",
  "vehicle_primary_remote_request_dry_run_v1",
  "vehicle_primary_remote_request_test_available_v1",
  "vehicle_primary_remote_request_test_unavailable_v1",
]) {
  assert.equal(ids.filter((id) => id === expected).length, 1, expected);
}

const normalizer = flows.find((node) => node.id === "092625f2eb5cc156");
assert.ok(normalizer.func.length < 4000);
assert.match(normalizer.func, /data\.context\.refresh/);
assert.match(
  flows.find((node) => node.id === "vehicle_visual_normalize")?.func ?? "",
  /engine_communication_failed/,
);
assert.doesNotMatch(normalizer.func, /fresh_telemetry_engine_unreliable/);
assert.equal(flows.find((node) => node.id === "vehicle_visual_engine_on")?.type, "switch");
assert.equal(flows.find((node) => node.id === "vehicle_visual_evidence_confirmed")?.type, "switch");
assert.match(
  flows.find((node) => node.id === "vehicle_visual_evidence_confirm")?.func ?? "",
  /lighting_ready_after_wake/,
);

const refreshDecision = flows.find((node) => node.id === "b33e117e55bdb5ed");
assert.equal(refreshDecision.outputs, 5);
assert.deepEqual(refreshDecision.wires[0], ["vehicle_visual_refresh_dispatch_out"]);
assert.deepEqual(
  refreshDecision.wires[2],
  ["vehicle_primary_manual_blocked_route_out_v1"],
);
assert.deepEqual(
  flows.find((node) => node.id === "vehicle_primary_manual_blocked_route_in_v1")?.wires[0],
  ["vehicle_visual_blocked_notification_catalog"],
);
assert.deepEqual(
  refreshDecision.wires[3],
  ["vehicle_primary_refresh_notification_requested_out_v1"],
);
assert.deepEqual(
  refreshDecision.wires[4],
  ["vehicle_visual_refresh_cache_out"],
);
assert.deepEqual(
  flows.find((node) => node.id === "vehicle_visual_refresh_dispatch_in")?.wires?.[0],
  ["vehicle_primary_refresh_dispatch_guard_v1"],
);
assert.deepEqual(
  flows.find((node) => node.id === "vehicle_visual_refresh_cache_in")?.wires?.[0],
  ["vehicle_primary_cache_probe_dispatch_guard_v1"],
);

const blockedNotification = flows.find(
  (node) => node.id === "vehicle_primary_manual_refresh_blocked_notification_v1",
);
const notificationContract = (candidate) => candidate.rules.map((rule) => String(rule.to ?? "")).join("\n");
assert.equal(blockedNotification.type, "change");
assert.match(notificationContract(blockedNotification), /"operation":"create"/);
assert.match(notificationContract(blockedNotification), /"delivery":"immediate"/);
assert.deepEqual(flows.find((node) => node.id === "vehicle_primary_manual_refresh_blocked_notification_v1__hub_call")?.links, ["notification_hub_persistent_in"]);

const dispatchGuard = flows.find(
  (node) => node.id === "vehicle_primary_refresh_dispatch_guard_v1",
);
assert.deepEqual(dispatchGuard.wires, [
  ["8907830bb7f6c40c"],
  ["vehicle_primary_refresh_dry_run_out_v1"],
]);
assert.match(dispatchGuard.func, /simulated:\s*true/);
assert.match(dispatchGuard.func, /dispatched:\s*false/);

const forceRefresh = flows.find((node) => node.id === "8907830bb7f6c40c");
assert.deepEqual(forceRefresh.wires, [["vehicle_primary_refresh_accepted_v1"]]);
const cacheProbeGuard = flows.find(
  (node) => node.id === "vehicle_primary_cache_probe_dispatch_guard_v1",
);
assert.deepEqual(cacheProbeGuard.wires, [
  ["vehicle_primary_cache_probe_call_v1"],
  ["vehicle_primary_refresh_dry_run_out_v1"],
]);
assert.match(cacheProbeGuard.func, /vehicle_primary\.cache_probe/);
const cacheProbe = flows.find(
  (node) => node.id === "vehicle_primary_cache_probe_call_v1",
);
assert.equal(cacheProbe.action, "kia_uvo.update");
assert.equal(cacheProbe.queue, "all");
assert.deepEqual(cacheProbe.wires, [["vehicle_primary_cache_probe_accepted_v1"]]);
const cacheProbeAccepted = flows.find(
  (node) => node.id === "vehicle_primary_cache_probe_accepted_v1",
);
assert.match(cacheProbeAccepted.func, /cache_probe_settle_until/);
const semanticTelemetryEvent = flows.find(
  (node) => node.id === "46c2142f93cfc3e1",
);
assert.ok(
  semanticTelemetryEvent.entities.entity.includes(
    "sensor.vehicle_primary_last_updated_at",
  ),
  "o timestamp semântico precisa disparar a confirmação do wake",
);
const accepted = flows.find(
  (node) => node.id === "vehicle_primary_refresh_accepted_v1",
);
assert.match(accepted.func, /confirma somente que o Home Assistant aceitou/);
assert.match(accepted.func, /awaiting_evidence = true/);
assert.match(accepted.func, /api_accepted_awaiting_fresh_data/);
assert.doesNotMatch(accepted.func, /last_success_at = now/);
assert.doesNotMatch(accepted.func, /last_evidence_domains = \["api"\]/);

const providerBackoffState = flows.find(
  (node) => node.id === "vehicle_primary_provider_backoff_state_v1",
);
assert.deepEqual(providerBackoffState.entities.entity, [
  "sensor.vehicle_primary_api_retry_at",
]);
assert.equal(providerBackoffState.outputInitially, true);
assert.equal(providerBackoffState.outputProperties[0].valueType, "jsonata");
assert.match(providerBackoffState.outputProperties[0].value, /attributes\.status/);
assert.deepEqual(providerBackoffState.wires, [[
  "vehicle_primary_provider_backoff_sync_v1",
]]);
const providerBackoffNode = flows.find(
  (node) => node.id === "vehicle_primary_provider_backoff_sync_v1",
);
assert.equal(providerBackoffNode.func, providerBackoffSync.trimEnd());
assert.deepEqual(providerBackoffNode.wires, [[
  "vehicle_primary_provider_bypass_command_v1",
]]);
const providerBypassCommand = flows.find(
  (node) => node.id === "vehicle_primary_provider_bypass_command_v1",
);
assert.equal(providerBypassCommand.type, "mqtt out");
assert.equal(providerBypassCommand.broker, "721c47f31046b8bc");

const refreshErrorCatch = flows.find(
  (node) => node.id === "vehicle_primary_api_error_catch_v1",
);
assert(refreshErrorCatch.scope.includes("16396e34ff530ac7"));
const refreshErrorLogger = flows.find(
  (node) => node.id === "vehicle_primary_api_error_log_v1",
);
assert.equal(refreshErrorLogger.outputs, 2);
assert.deepEqual(refreshErrorLogger.wires[1], [
  "vehicle_primary_api_error_bypass_out_v1",
]);
const refreshErrorBypassOut = flows.find(
  (node) => node.id === "vehicle_primary_api_error_bypass_out_v1",
);
const refreshErrorBypassIn = flows.find(
  (node) => node.id === "vehicle_primary_api_error_bypass_in_v1",
);
assert.deepEqual(refreshErrorBypassOut.links, [
  "vehicle_primary_api_error_bypass_in_v1",
]);
assert.deepEqual(refreshErrorBypassIn.wires, [[
  "vehicle_primary_provider_bypass_command_v1",
]]);
const refreshTelemetry = flows.find(
  (node) => node.id === "vehicle_primary_refresh_telemetry_v1",
);
assert.equal(refreshTelemetry.outputs, 3);
assert.deepEqual(refreshTelemetry.wires[2], [
  "vehicle_primary_provider_bypass_command_v1",
]);

const refreshNotification = flows.find(
  (node) => node.id === "vehicle_primary_refresh_notify_primary_v1",
);
assert.equal(refreshNotification.type, "change");
assert.match(notificationContract(refreshNotification), /"recipients":\["resident_primary"\]/);
assert.match(notificationContract(refreshNotification), /"profile":"simple"/);
assert.match(notificationContract(refreshNotification), /"title":alert\.title/);
assert.deepEqual(flows.find((node) => node.id === "vehicle_primary_refresh_notify_primary_v1__hub_call")?.links, ["notification_hub_mobile_in"]);

const refreshPersistent = flows.find(
  (node) => node.id === "vehicle_primary_refresh_notify_persistent_v1",
);
assert.equal(refreshPersistent.type, "change");
assert.match(notificationContract(refreshPersistent), /"operation":"create"/);
assert.match(notificationContract(refreshPersistent), /"delivery":"queued"/);
assert.match(notificationContract(refreshPersistent), /notification_id/);
assert.deepEqual(flows.find((node) => node.id === "vehicle_primary_refresh_notify_persistent_v1__hub_call")?.links, ["notification_hub_persistent_in"]);

const refreshDismiss = flows.find(
  (node) => node.id === "vehicle_primary_refresh_dismiss_persistent_v1",
);
assert.equal(refreshDismiss.type, "change");
assert.match(notificationContract(refreshDismiss), /"operation":"dismiss"/);
assert.match(notificationContract(refreshDismiss), /"delivery":"queued"/);
const refreshNotificationGuard = flows.find(
  (node) => node.id === "vehicle_primary_refresh_notification_guard_v1",
);
assert.equal(refreshNotificationGuard.outputs, 4);
assert.deepEqual(refreshNotificationGuard.wires[3], [
  "vehicle_primary_refresh_dismiss_persistent_v1",
]);

const remoteEvent = flows.find(
  (node) => node.id === "vehicle_primary_remote_command_event_v1",
);
assert.deepEqual(remoteEvent.entities.entity, [
  "sensor.garagem_vehicle_primary_remote_command_status",
]);
assert.equal(remoteEvent.ifState, "");
assert.equal(remoteEvent.outputInitially, false);
const remoteGuard = flows.find(
  (node) => node.id === "vehicle_primary_remote_command_guard_v1",
);
assert.deepEqual(remoteGuard.wires.map((_, output) => logicalWireTargets(remoteGuard.id, output)), [
  ["vehicle_primary_remote_command_notify_primary_v1"],
  ["vehicle_primary_remote_command_notify_persistent_v1"],
  ["vehicle_primary_remote_command_dry_run_out_v1"],
]);
const remoteMobile = flows.find(
  (node) => node.id === "vehicle_primary_remote_command_notify_primary_v1",
);
assert.equal(remoteMobile.type, "change");
assert.match(notificationContract(remoteMobile), /vehicle_command_notice\.climate = true \? \["resident_primary","resident_secondary"\] : \["resident_primary"\]/);
assert.deepEqual(flows.find((node) => node.id === "vehicle_primary_remote_command_notify_primary_v1__hub_call")?.links, ["notification_hub_mobile_in"]);
const remotePersistent = flows.find(
  (node) => node.id === "vehicle_primary_remote_command_notify_persistent_v1",
);
assert.equal(remotePersistent.type, "change");
assert.match(notificationContract(remotePersistent), /"operation":"create"/);
assert.match(notificationContract(remotePersistent), /"delivery":"queued"/);
assert.match(notificationContract(remotePersistent), /notification_id/);

const lockIntent = flows.find(
  (node) => node.id === "vehicle_primary_lock_intent_v1",
);
assert.deepEqual(lockIntent.entities.entity, [
  "input_button.vehicle_primary_lock_now",
]);
assert.match(lockIntent.outputProperties[0].value, /"command":"lock"/);
assert.equal(lockIntent.ignorePrevStateNull, true);
assert.equal(lockIntent.ignorePrevStateUnknown, false);
const unlockIntent = flows.find(
  (node) => node.id === "vehicle_primary_unlock_intent_v1",
);
assert.deepEqual(unlockIntent.entities.entity, [
  "input_button.vehicle_primary_unlock_now",
]);
assert.match(unlockIntent.outputProperties[0].value, /"command":"unlock"/);
assert.equal(unlockIntent.ignorePrevStateNull, true);
assert.equal(unlockIntent.ignorePrevStateUnknown, false);
const availabilityGate = flows.find(
  (node) => node.id === "vehicle_primary_remote_target_available_v1",
);
assert.deepEqual(availabilityGate.rules.map((rule) => rule.v ?? rule.t), [
  "locked",
  "unlocked",
  "else",
]);
assert.deepEqual(availabilityGate.wires[2], [
  "vehicle_primary_remote_request_unavailable_v1",
]);
const testModeGate = flows.find(
  (node) => node.id === "vehicle_primary_remote_test_mode_v1",
);
assert.deepEqual(testModeGate.wires, [
  ["vehicle_primary_remote_request_dry_run_v1"],
  ["vehicle_primary_remote_effect_select_v1"],
]);
const remoteRequestCall = flows.find(
  (node) => node.id === "vehicle_primary_remote_request_call_v1",
);
assert.equal(remoteRequestCall.action, "public_bindings.call");
assert.deepEqual(JSON.parse(remoteRequestCall.data), {
  role: "vehicle_primary",
  action: "lock",
});
const remoteRequestUnlockCall = flows.find(
  (node) => node.id === "vehicle_primary_remote_request_unlock_call_v1",
);
assert.deepEqual(JSON.parse(remoteRequestUnlockCall.data), {
  role: "vehicle_primary",
  action: "unlock",
});
assert.deepEqual(
  flows.find((node) => node.id === "vehicle_primary_remote_request_call_catch_v1")
    .scope,
  [
    "vehicle_primary_remote_request_call_v1",
    "vehicle_primary_remote_request_unlock_call_v1",
  ],
);
assert.deepEqual(
  flows.find((node) => node.id === "vehicle_primary_remote_request_failure_in_v1")
    .wires,
  [["vehicle_primary_remote_command_monitor_v1"]],
);
const requestDryRun = flows.find(
  (node) => node.id === "vehicle_primary_remote_request_dry_run_v1",
);
assert.match(JSON.stringify(requestDryRun.rules), /simulated/);
assert.match(JSON.stringify(requestDryRun.rules), /dispatched/);

for (const [id, action] of [
  ["8907830bb7f6c40c", "force_refresh"],
  ["16396e34ff530ac7", "refresh_trip_info"],
]) {
  const node = flows.find((item) => item.id === id);
  assert.equal(node.action, "public_bindings.call");
  assert.deepEqual(JSON.parse(node.data), { role: "vehicle_primary", action });
  assert.deepEqual(node.entityId, []);
}
assert.equal(flows.some((node) => node.id === "77cf2dfe4ff36964"), false);
assert.equal(flows.some((node) => node.id === "684feca0f1585885"), false);
assert.doesNotMatch(JSON.stringify(flows), /77cf2dfe4ff36964|684feca0f1585885/);

const exampleBindings = JSON.parse(
  fs.readFileSync(new URL("../../bindings/private-bindings.example.json", import.meta.url)),
);
const vehicleServices = exampleBindings.roles.vehicle_primary.services;
assert.deepEqual(vehicleServices.force_refresh, {
  target_service: "button.press",
  target_public_entity_id: "button.vehicle_primary_force_refresh",
});
assert.deepEqual(vehicleServices.refresh_trip_info, {
  target_service: "button.press",
  target_public_entity_id: "button.garagem_vehicle_primary_refresh_trip_info",
});
assert.deepEqual(vehicleServices.unlock, {
  target_service: "lock.unlock",
  target_public_entity_id: "lock.vehicle_primary_door_lock",
});
assert.ok(
  exampleBindings.roles.vehicle_primary.entities[
    "sensor.garagem_vehicle_primary_remote_command_status"
  ].attributes.includes("failure_stage"),
);

for (const node of flows.filter((item) => item.type === "api-call-service")) {
  const serialized = JSON.stringify(node);
  if (node.action === "button.press" || node.action === "homeassistant.update_entity") {
    assert.doesNotMatch(
      serialized,
      /button\.vehicle_primary|button\.garagem_vehicle_primary|device_tracker\.vehicle_primary|binary_sensor\.vehicle_primary|lock\.vehicle_primary/,
      `ação direta em alias sintético: ${node.name}`,
    );
  }
}

// One notice per remote-command attempt (replay of the 17/12 lock failure:
// Bluelink FAILED reached HA and, in the same second, the Node-RED call error).
{
  const attemptOpen = source("vehicle-primary-remote-attempt-open.js");
  const LEDGER = "vehicle_primary_remote_attempts_v1";
  const t0 = Date.parse("2026-12-17T12:56:00Z");
  const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00");
  let values = {};
  const notices = [];
  // Persistent context survives a restart only as JSON; every step round-trips it.
  const step = (code, msg, at) => {
    const run = runtime(code, { now: at, values: JSON.parse(JSON.stringify(values)), msg });
    values = JSON.parse(JSON.stringify(Object.fromEntries(run.store)));
    return run.result;
  };
  const deliver = (msg, at) => {
    const monitored = step(remoteCommandMonitor, msg, at);
    if (!monitored) return null;
    const formatted = runtime(remoteCommandCatalog, { now: at, msg: monitored }).result;
    const [mobile, persistent, dry] = runtime(remoteCommandGuard, { now: at, msg: formatted }).result;
    notices.push({ attempt: formatted.payload.attempt_id, mobile, persistent, dry, alert: formatted.alert });
    return formatted;
  };
  const open = (command, at) => step(attemptOpen, { payload: { command, test_mode: false,
    preconditions: { telemetry: { state: iso(at - 60_000) } } } }, at).payload;
  const nodeRedFailure = (intent) => ({ payload: { entity: { state: "failed", attributes: {
    command: intent.command, failure_stage: "service_call",
    reason: "HomeAssistantError: Bluelink returned final command status FAILED", failed_at: "nr" } },
  preconditions: intent.preconditions, test_mode: false, attempt_id: intent.attempt_id, source: "nodered" } });
  const nodeRedAccepted = (intent) => ({ payload: { ...intent, request_dispatched: true } });
  const ha = (command, state, at, extra = {}) => ({ payload: { entity: { state, attributes: {
    command, updated_at: iso(at), ...(state === "failed" ? { failure_stage: "confirmation_result",
      error_type: "HomeAssistantError", reason: "Bluelink returned final command status FAILED" } : {}), ...extra } },
  preconditions: {} } });
  const record = (id) => values[LEDGER].attempts[id];

  // 1. Both sources, HA first (the real ordering): one notice, two pieces of evidence.
  const a = open("lock", t0);
  assert.match(a.attempt_id, /^nr-[a-z0-9]+-[0-9a-f]{8}$/);
  assert.equal(step(remoteCommandMonitor, ha("lock", "requesting", t0 + 400), t0 + 400), null);
  const first = deliver(ha("lock", "failed", t0 + 25_354), t0 + 25_354);
  assert.equal(first.payload.attempt_id, a.attempt_id);
  assert.equal(first.payload.evidence_source, "home_assistant");
  assert.equal(deliver(nodeRedFailure(a), t0 + 25_355), null);
  assert.equal(notices.length, 1);
  assert.equal(record(a.attempt_id).binding, "attempt_lease");
  assert.equal(record(a.attempt_id).result, "failed");
  assert.deepEqual(Object.keys(record(a.attempt_id).sources).sort(), ["home_assistant", "nodered"]);
  assert.equal(record(a.attempt_id).sources.nodered.stage, "service_call");
  assert.equal(record(a.attempt_id).sources.home_assistant.stage, "confirmation_result");
  assert.equal(record(a.attempt_id).notice.state, "sent_to_hub");
  assert.equal(record(a.attempt_id).notice.trigger_source, "home_assistant");
  assert.ok(notices[0].mobile && notices[0].persistent && !notices[0].dry);

  // 2. Both sources, Node-RED first: the HA evidence joins the same record silently.
  const b = open("lock", t0 + 600_000);
  step(remoteCommandMonitor, ha("lock", "requesting", t0 + 600_300), t0 + 600_300);
  assert.equal(deliver(nodeRedFailure(b), t0 + 620_000).payload.evidence_source, "nodered");
  assert.equal(deliver(ha("lock", "failed", t0 + 620_000), t0 + 620_100), null);
  assert.equal(notices.length, 2);
  assert.equal(record(b.attempt_id).sources.home_assistant.state, "failed");

  // 3. Duplicated and late deliveries of both sources, also after a restart.
  values = JSON.parse(JSON.stringify(values)); // restart: only persistent JSON remains
  for (const [msg, at] of [[ha("lock", "failed", t0 + 25_354), t0 + 900_000], [nodeRedFailure(a), t0 + 900_001],
    [ha("lock", "failed", t0 + 620_000), t0 + 3_600_000], [nodeRedFailure(b), t0 + 3_600_001]]) {
    assert.equal(deliver(msg, at), null);
  }
  assert.equal(notices.length, 2);

  // 4. Only one source: neither side alone loses its notice.
  const c = open("unlock", t0 + 7_200_000);
  assert.equal(deliver(nodeRedFailure(c), t0 + 7_210_000).payload.attempt_id, c.attempt_id);
  assert.equal(Object.keys(record(c.attempt_id).sources).join(), "nodered");
  const onlyHa = deliver(ha("lock", "failed", t0 + 9_000_100), t0 + 9_000_100);
  assert.match(onlyHa.payload.attempt_id, /^ha-[0-9a-f]{8}$/);
  assert.equal(record(onlyHa.payload.attempt_id).binding, "ha_only");
  assert.equal(notices.length, 4);

  // 5. Restart between the two sources: the late source still attaches, no new alert.
  const d = open("lock", t0 + 10_800_000);
  step(remoteCommandMonitor, ha("lock", "requesting", t0 + 10_800_200), t0 + 10_800_200);
  deliver(ha("lock", "failed", t0 + 10_820_000), t0 + 10_820_000);
  values = JSON.parse(JSON.stringify(values));
  assert.equal(deliver(nodeRedFailure(d), t0 + 10_900_000), null);
  assert.equal(notices.length, 5);
  assert.equal(record(d.attempt_id).sources.nodered.result, "failed");

  // 6. Two close attempts with different IDs stay independent.
  const e = open("lock", t0 + 14_400_000);
  step(remoteCommandMonitor, ha("lock", "requesting", t0 + 14_400_100), t0 + 14_400_100);
  deliver(nodeRedFailure(e), t0 + 14_401_000);
  deliver(ha("lock", "failed", t0 + 14_400_999), t0 + 14_401_001);
  const f = open("lock", t0 + 14_402_000);
  step(remoteCommandMonitor, ha("lock", "requesting", t0 + 14_402_100), t0 + 14_402_100);
  deliver(ha("lock", "failed", t0 + 14_403_000), t0 + 14_403_000);
  deliver(nodeRedFailure(f), t0 + 14_403_001);
  assert.notEqual(e.attempt_id, f.attempt_id);
  assert.deepEqual(notices.slice(-2).map((item) => item.attempt), [e.attempt_id, f.attempt_id]);
  assert.equal(notices.length, 7);
  assert.equal(record(e.attempt_id).ha_attempt_key === record(f.attempt_id).ha_attempt_key, false);

  // 7. A second HA attempt inside an already joined call is not merged into it.
  const g = open("lock", t0 + 18_000_000);
  step(remoteCommandMonitor, ha("lock", "requesting", t0 + 18_000_100), t0 + 18_000_100);
  step(remoteCommandMonitor, ha("lock", "failed", t0 + 18_000_150, { failure_stage: "local_concurrency" }), t0 + 18_000_150);
  step(remoteCommandMonitor, ha("unlock", "requesting", t0 + 18_000_200), t0 + 18_000_200);
  const other = deliver(ha("unlock", "failed", t0 + 18_000_300), t0 + 18_000_300);
  assert.notEqual(other.payload.attempt_id, g.attempt_id);

  // 8. Accepted is a provider answer only; failure never reads as a lock state.
  const h = open("lock", t0 + 21_600_000);
  assert.equal(deliver(nodeRedAccepted(h), t0 + 21_630_000), null);
  assert.equal(record(h.attempt_id).result, "accepted");
  assert.equal(record(h.attempt_id).notice.state, "none");
  for (const notice of notices) {
    assert.doesNotMatch(notice.alert.message, /\b(?:travado|destravado|trancado)\b/i);
    assert.doesNotMatch(notice.alert.translations.en.message, /\b(?:is|was|now) (?:locked|unlocked)\b/i);
    assert.match(notice.alert.message, /^Não foi possível/);
  }

  // 9. TESTE attempts use separate memory and end in the dry-run terminal.
  const before = JSON.stringify(values[LEDGER]);
  const testIntent = step(attemptOpen, { payload: { command: "lock", test_mode: true } }, t0 + 25_000_000).payload;
  const testMsg = nodeRedFailure(testIntent);
  testMsg.payload.test_mode = true;
  testMsg._vehicle_primary_remote_command_test = true;
  const dry = deliver(testMsg, t0 + 25_000_100);
  assert.equal(dry.payload.attempt_id, testIntent.attempt_id);
  assert.equal(notices.at(-1).mobile, null);
  assert.equal(notices.at(-1).persistent, null);
  assert.equal(notices.at(-1).dry.payload.dispatched, false);
  assert.equal(JSON.stringify(values[LEDGER]), before);
  assert.equal(values[`${LEDGER}__test`].attempts[testIntent.attempt_id].notice.state, "dry_run");

  // The call error is owned by this record: the global observer keeps no second alert.
  const owned = step(attemptOpen, { payload: { command: "unlock", test_mode: true } }, t0 + 26_000_000);
  assert.deepEqual([...owned._observer_owned], ["vehicle_primary_remote_request_call_v1", "vehicle_primary_remote_request_unlock_call_v1"]);
  assert.match(source("global-flow-observer-normalize.js"), /msg\._observer_owned\?\.includes\?\.\(sourceId\) === true/);

  // Wiring: the attempt opens before the test/production split and every receipt reaches the monitor.
  assert.deepEqual(byId.get("vehicle_primary_remote_not_busy_v1").wires[1], ["vehicle_visual_remote_attempt_open"]);
  assert.deepEqual(byId.get("vehicle_visual_remote_attempt_open").wires, [["vehicle_primary_remote_test_mode_v1"]]);
  assert.deepEqual(byId.get("vehicle_primary_remote_request_accepted_v1").wires, [["vehicle_primary_remote_request_failure_out_v1"]]);
  for (const id of ["vehicle_primary_remote_request_invalid_v1", "vehicle_primary_remote_request_unavailable_v1",
    "vehicle_primary_remote_request_busy_v1", "vehicle_primary_remote_request_service_failure_v1"]) {
    const expression = byId.get(id).rules.find((rule) => rule.p === "payload").to;
    assert.match(expression, /"attempt_id":payload\.attempt_id,\n  "source":"nodered"/);
    // The change node must compile: a syntax error silences every refusal notice.
    const evaluated = await jsonata(expression).evaluate({ payload: { command: "lock", test_mode: false,
      attempt_id: "nr-a-00000001", preconditions: {} }, error: { message: "x" } });
    assert.equal(evaluated.attempt_id, "nr-a-00000001");
    assert.equal(evaluated.source, "nodered");
    assert.equal(evaluated.entity.state, "failed");
  }
  assert.equal(byId.get("vehicle_visual_remote_attempt_open").func, attemptOpen.trimEnd());
  assert.equal(byId.get("vehicle_primary_remote_command_monitor_v1").func, remoteCommandMonitor[0].trimEnd());
  assert.equal(byId.get("vehicle_visual_remote_attempt_ledger").func, remoteCommandMonitor[1].trimEnd());
  assert.deepEqual(byId.get("vehicle_primary_remote_command_monitor_v1").wires,
    [["vehicle_visual_command_notification_catalog"], ["vehicle_visual_remote_attempt_ledger"]]);
  assert.deepEqual(byId.get("vehicle_visual_remote_attempt_ledger").wires, [["vehicle_visual_command_notification_catalog"]]);
}

// Same attempts once the HA alias exposes the integration's requested_at
// (stamped at every "requesting", kept through awaiting_confirmation and the
// failed/accepted states of the same call): the HA key becomes
// command|requested_at and the failure inherits the start of its attempt.
{
  const attemptOpen = source("vehicle-primary-remote-attempt-open.js");
  const LEDGER = "vehicle_primary_remote_attempts_v1";
  const t0 = Date.parse("2026-12-18T09:00:00Z");
  const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00");
  let values = {};
  const notices = [];
  const step = (code, msg, at) => {
    const run = runtime(code, { now: at, values: JSON.parse(JSON.stringify(values)), msg });
    values = JSON.parse(JSON.stringify(Object.fromEntries(run.store)));
    return run.result;
  };
  const deliver = (msg, at) => {
    const monitored = step(remoteCommandMonitor, msg, at);
    if (!monitored) return null;
    const formatted = runtime(remoteCommandCatalog, { now: at, msg: monitored }).result;
    notices.push(formatted.payload.attempt_id);
    return formatted;
  };
  const open = (command, at) => step(attemptOpen, { payload: { command, test_mode: false,
    preconditions: { telemetry: { state: iso(at - 60_000) } } } }, at).payload;
  const nodeRedFailure = (intent) => ({ payload: { entity: { state: "failed", attributes: {
    command: intent.command, failure_stage: "service_call",
    reason: "HomeAssistantError: Bluelink returned final command status FAILED", failed_at: "nr" } },
  preconditions: intent.preconditions, test_mode: false, attempt_id: intent.attempt_id, source: "nodered" } });
  // The integration's own sequence: requesting/preflight, requesting/awaiting, failed.
  const ha = (command, state, requestedAt, at, extra = {}) => ({ payload: { entity: { state, attributes: {
    command, requested_at: iso(requestedAt), updated_at: iso(at),
    result_stage: state === "failed" ? "failed" : extra.result_stage ?? "preflight",
    ...(state === "failed" ? { failure_stage: "confirmation_result", error_type: "HomeAssistantError",
      reason: "Bluelink returned final command status FAILED" } : {}), ...extra } }, preconditions: {} } });
  const record = (id) => values[LEDGER].attempts[id];

  // 1. HA first: requesting, awaiting confirmation, failed; the Node-RED receipt joins silently.
  const a = open("lock", t0);
  const ra = t0 + 300;
  assert.equal(step(remoteCommandMonitor, ha("lock", "requesting", ra, ra), ra), null);
  assert.equal(step(remoteCommandMonitor, ha("lock", "requesting", ra, ra + 2_000, { result_stage: "awaiting_confirmation" }), ra + 2_000), null);
  assert.equal(deliver(ha("lock", "failed", ra, t0 + 25_000), t0 + 25_000).payload.attempt_id, a.attempt_id);
  assert.equal(deliver(nodeRedFailure(a), t0 + 25_001), null);
  assert.equal(record(a.attempt_id).ha_attempt_key, `lock|${iso(ra)}`);
  assert.equal(record(a.attempt_id).binding, "attempt_lease");
  assert.equal(record(a.attempt_id).sources.home_assistant.started_at, iso(ra));
  assert.equal(record(a.attempt_id).sources.home_assistant.state, "failed");
  assert.equal(notices.length, 1);

  // 2. Node-RED first: the HA failure joins by requested_at, without a new notice.
  const b = open("lock", t0 + 600_000);
  const rb = t0 + 600_200;
  step(remoteCommandMonitor, ha("lock", "requesting", rb, rb), rb);
  assert.equal(deliver(nodeRedFailure(b), t0 + 620_000).payload.evidence_source, "nodered");
  assert.equal(deliver(ha("lock", "failed", rb, t0 + 620_050), t0 + 620_050), null);
  assert.equal(record(b.attempt_id).ha_attempt_key, `lock|${iso(rb)}`);
  assert.equal(record(b.attempt_id).sources.home_assistant.started_at, iso(rb));
  assert.equal(notices.length, 2);

  // 3. Two close attempts: each requested_at is its own key. The second HA
  // "requesting" is lost on purpose; its failure still binds by requested_at.
  const e = open("lock", t0 + 3_600_000);
  const re = t0 + 3_600_100;
  step(remoteCommandMonitor, ha("lock", "requesting", re, re), re);
  deliver(ha("lock", "failed", re, t0 + 3_601_000), t0 + 3_601_000);
  deliver(nodeRedFailure(e), t0 + 3_601_001);
  const f = open("lock", t0 + 3_602_000);
  const rf = t0 + 3_602_100;
  deliver(nodeRedFailure(f), t0 + 3_603_000);
  assert.equal(deliver(ha("lock", "failed", rf, t0 + 3_603_001), t0 + 3_603_001), null);
  assert.deepEqual(notices.slice(-2), [e.attempt_id, f.attempt_id]);
  assert.equal(record(e.attempt_id).ha_attempt_key, `lock|${iso(re)}`);
  assert.equal(record(f.attempt_id).ha_attempt_key, `lock|${iso(rf)}`);
  assert.equal(record(f.attempt_id).sources.home_assistant.started_at, iso(rf));
  assert.equal(notices.length, 4);

  // 4. Redelivery after a restart, including a re-published failure with a new
  // updated_at (a new signature): requested_at keeps it on the same record.
  values = JSON.parse(JSON.stringify(values));
  for (const [msg, at] of [[ha("lock", "failed", ra, t0 + 25_000), t0 + 7_200_000],
    [ha("lock", "failed", ra, t0 + 7_200_500), t0 + 7_200_500], [ha("lock", "requesting", rb, rb), t0 + 7_200_600],
    [nodeRedFailure(e), t0 + 7_200_700], [ha("lock", "failed", rf, t0 + 7_300_000), t0 + 7_300_000]]) {
    assert.equal(deliver(msg, at), null);
  }
  assert.equal(notices.length, 4);
  assert.equal(Object.keys(values[LEDGER].attempts).length, 4);
}

console.log("vehicle_primary dashboard controls: 16 cenários aprovados.");
