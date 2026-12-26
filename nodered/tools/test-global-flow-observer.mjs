#!/usr/bin/env node
import { withNotificationTimingSource } from "./notification-timing.mjs";

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const functionDir = path.join(here, "functions");
const flows = JSON.parse(
  fs.readFileSync(process.env.GLOBAL_OBSERVER_TEST_FLOW ?? path.resolve(here, "..", "flows.json"), "utf8"),
);
const byId = new Map(flows.map((node) => [node.id, node]));
for (const node of flows.filter((candidate) => candidate.z === "global_flow_observer_tab" && candidate.g)) {
  const owner = byId.get(node.g);
  assert.equal(owner?.type, "group", `${node.id} deve apontar para um grupo existente`);
  assert.ok(owner.nodes.includes(node.id), `${node.id} deve constar em ${owner.id}.nodes`);
}
const source = (name) => withNotificationTimingSource(fs.readFileSync(path.join(functionDir, name), "utf8"));
const code = {
  policyValidate: source("global-flow-observer-policy-validate.js"),
  policyStore: source("global-flow-observer-policy-store.js"),
  policyReject: source("global-flow-observer-policy-reject.js"),
  normalize: source("global-flow-observer-normalize.js"),
  stateSave: source("global-flow-observer-state-save.js"),
  errorMutate: source("global-flow-observer-error-mutate.js"),
  errorAlert: source("global-flow-observer-error-alert.js"),
  maintenanceGate: source("global-flow-observer-maintenance-gate.js"),
  statusUnmonitored: source("global-flow-observer-status-unmonitored.js"),
  statusFailure: source("global-flow-observer-status-failure.js"),
  statusRecovery: source("global-flow-observer-status-recovery.js"),
  evaluateExpand: source("global-flow-observer-evaluate-expand.js"),
  evaQuiet: source("global-flow-observer-eva-quiet.js"),
  evaluateClear: source("global-flow-observer-evaluate-clear.js"),
  evaluateConfirm: source("global-flow-observer-evaluate-confirm.js"),
  evaluateAlert: source("global-flow-observer-evaluate-alert.js"),
  guard: source("global-flow-observer-dispatch-guard.js"),
  internalFailure: source("global-flow-observer-internal-failure.js"),
  internalCopy: source("global-flow-observer-internal-copy.js"),
  dryRun: source("global-flow-observer-dry-run.js"),
  integrationNormalize: source("global-flow-observer-integration-normalize.js"),
  integrationSmlight: source("global-flow-observer-integration-smlight.js"),
  integrationLifecycle: source("global-flow-observer-integration-lifecycle.js"),
};
const flowNodeIds = {
  policyValidate: "global_observer_policy_validate",
  policyStore: "global_observer_policy_store",
  policyReject: "global_observer_policy_reject",
  normalize: "global_observer_ingest",
  stateSave: "global_observer_error_accepted_save",
  errorMutate: "global_observer_error_mutate",
  errorAlert: "global_observer_error_alert",
  maintenanceGate: "global_observer_maintenance_gate",
  statusUnmonitored: "global_observer_status_unmonitored",
  statusFailure: "global_observer_status_failure",
  statusRecovery: "global_observer_status_recovery",
  evaluateExpand: "global_observer_evaluate",
  evaQuiet: "global_observer_eva_quiet",
  evaluateClear: "global_observer_evaluate_clear_uncorroborated",
  evaluateConfirm: "global_observer_evaluate_confirm",
  evaluateAlert: "global_observer_evaluate_alert",
  guard: "global_observer_dispatch_guard",
  internalFailure: "global_observer_internal_failure",
  internalCopy: "global_observer_internal_copy",
  dryRun: "global_observer_dry_run_terminal",
  integrationNormalize: "global_observer_integration_normalize",
  integrationSmlight: "global_observer_integration_smlight",
  integrationLifecycle: "global_observer_integration_lifecycle",
};
for (const [name, body] of Object.entries(code)) {
  new Function("msg", "node", "flow", body);
  assert.equal(byId.get(flowNodeIds[name])?.func, body.trimEnd());
}

function memory() {
  const values = new Map();
  return {
    get(key) { return values.get(key); },
    set(key, value) { values.set(key, value); },
    values,
  };
}

function execute(body, msg, flow, events = [], globalValues = {}) {
  return vm.runInNewContext(`(function () {\n${body}\n})()`, {
    msg,
    flow,
    global: { get: (key) => globalValues[key] },
    structuredClone,
    node: {
      status(value) { events.push(["status", value]); },
      log(value) { events.push(["log", value]); },
      warn(value) { events.push(["warn", value]); },
      error(value) { events.push(["error", value]); },
    },
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    Map,
    Set,
  });
}

const DEFAULT_POLICY = {
  version: 1,
  owner: "node_red",
  complete: true,
  connection_recovery_grace_seconds: 90,
  status_confirm_seconds: 60,
  reminder_hours: 6,
  error_retention_days: 7,
  ha_corroboration_sources: 2,
};

{
  const startupFlow = memory();
  const normalizeEvents = [];
  assert.equal(execute(code.normalize, {
    error: { message: "startup", source: { id: "startup", type: "function" } },
  }, startupFlow, normalizeEvents), null);
  assert.equal(
    normalizeEvents.some(([kind]) => kind === "error" || kind === "warn"),
    false,
    "a janela anterior à política deve ficar fail-closed sem abrir incidente",
  );
  assert.ok(normalizeEvents.some(([kind, value]) =>
    kind === "status" && /aguardando política visual/.test(value?.text ?? "")));

  const evaluateEvents = [];
  assert.equal(execute(code.evaluateExpand, {}, startupFlow, evaluateEvents), null);
  assert.equal(evaluateEvents.some(([kind]) => kind === "error" || kind === "warn"), false);

  const internalEvents = [];
  const internalResult = execute(
    code.internalFailure,
    { error: {} },
    startupFlow,
    internalEvents,
  );
  assert.equal(internalResult, null);
  assert.equal(internalEvents.some(([kind]) => kind === "error" || kind === "warn"), false);
}

function ensurePolicy(flow) {
  if (!flow.get("global_observer_policy_v1")) {
    flow.set("global_observer_policy_v1", structuredClone(DEFAULT_POLICY));
  }
}
function runIngest(msg, flow) {
  ensurePolicy(flow);
  const normalized = execute(code.normalize, msg, flow);
  if (!normalized) return null;
  const data = normalized._observer_event;
  if (data.kind === "error") {
    if (data.expected_pending || data.connection_suppressed) {
      execute(code.stateSave, normalized, flow);
      return null;
    }
    const mutated = execute(code.errorMutate, normalized, flow);
    if (!mutated?._observer_event?.notification_due) return null;
    // The second output, when present, renews Eva's notice straight in her durable queue.
    // A daily update fault sends Eva's notice and an HA-only owner copy together on output 0.
    const out = execute(code.errorAlert, mutated, flow);
    const [alert, renewal] = Array.isArray(out) ? out : [out];
    const [first, panel] = [alert].flat();
    flow.renewal = renewal ?? undefined;
    flow.panel = panel;
    return first;
  }
  if (data.kind === "status") {
    if (!data.monitored) execute(code.statusUnmonitored, normalized, flow);
    else if (data.failing) execute(code.statusFailure, normalized, flow);
    else execute(code.statusRecovery, normalized, flow);
    return null;
  }
  execute(code.stateSave, normalized, flow);
  return null;
}
function runEvaluate(msg, flow) {
  ensurePolicy(flow);
  const expanded = execute(code.evaluateExpand, msg, flow);
  const alerts = [];
  for (const candidate of expanded?.[0] ?? []) {
    const data = candidate._observer_evaluation;
    if (!data.corroborated || !data.duration_met) {
      const cleared = execute(code.evaluateClear, candidate, flow);
      if (cleared) alerts.push(cleared);
      continue;
    }
    const confirmed = execute(code.evaluateConfirm, candidate, flow);
    if (confirmed?._observer_evaluation?.notification_due) {
      alerts.push(execute(code.evaluateAlert, confirmed, flow));
    }
  }
  return [alerts.length ? alerts : null];
}
// The snapshot goes through two visual steps before its lifecycle.
function executeSteps(msg, flow) {
  const clean = execute(code.integrationNormalize, msg, flow);
  return clean && execute(code.integrationSmlight, clean, flow);
}
function runIntegrationSnapshot(entries, observerNow, flow) {
  ensurePolicy(flow);
  const normalized = executeSteps({
    _global_observer_test: true,
    observer_now: observerNow,
    config_entries: entries,
  }, flow);
  return normalized
    ? execute(code.integrationLifecycle, normalized, flow)
    : null;
}

{
  const policyStore = memory();
  const atMinimum = execute(code.policyValidate, {
    topic: "status_confirm_seconds", payload: 10,
  }, policyStore);
  assert.ok(atMinimum[0], "limite inferior exato deve ser aceito");
  execute(code.policyStore, atMinimum[0], policyStore);
  const atMaximum = execute(code.policyValidate, {
    topic: "status_confirm_seconds", payload: 600,
  }, policyStore);
  assert.ok(atMaximum[0], "limite superior exato deve ser aceito");
  execute(code.policyStore, atMaximum[0], policyStore);
  const invalid = execute(code.policyValidate, {
    topic: "status_confirm_seconds", payload: 9,
  }, policyStore);
  assert.equal(invalid[0], null);
  assert.equal(invalid[1].observer_policy_rejection.preserved, true);
  execute(code.policyReject, invalid[1], policyStore);
  assert.equal(
    policyStore.get("global_observer_policy_v1").status_confirm_seconds,
    600,
    "valor inválido não pode substituir a última política válida",
  );
  const nonInteger = execute(code.policyValidate, {
    topic: "reminder_hours", payload: 1.5,
  }, policyStore);
  assert.equal(nonInteger[0], null, "valor não inteiro deve ser rejeitado");
}

const store = memory();
{
  const local = memory();
  const tab = "ea0a6aa0d24ff863";
  const source = "people_visual_primary_icloud_update";
  const now = Date.now();
  local.set("global_observer_boot_at", now - 3600000);
  const failure = (role, at) => runIngest({
    observer_now: at,
    _global_observer: { flow_id: tab, flow_label: "Localização" },
    error: { message: "synthetic timeout", source: { id: source.replace("primary", role), type: "api-call-service" } },
  }, local);
  const opened = failure("primary", now - 60000);
  assert.match(opened.alert.title, /iCloud.*principal/);
  assert.match(opened.alert.translations.en.title, /primary/);
  assert.match(failure("secondary", now - 60000).alert.title, /secundário/);
  const context = { location_policy_v1: { version: 1, complete: true, future_tolerance_seconds: 60,
    location_fresh_minutes: 10, source_report_fresh_minutes: 10, max_gps_accuracy_m: 100 } };
  const normalize = new Function("msg", "global", "node", byId.get("people_visual_normalize").func);
  const observe = (age, reportAge, provider = "2", test = false) => normalize({
    _location_test: test, payload: { resident_primary_icloud: {
      entity_id: "device_tracker.mobile_primary_source_" + provider, state: "home", last_changed: new Date(now).toISOString(),
      attributes: { latitude: 1, longitude: 2, gps_accuracy: 5,
        location_observed_at: age === null ? undefined : new Date(now - age).toISOString(),
        source_reported_at: new Date(now - reportAge).toISOString() },
    } },
  }, {
    get: key => context[key],
    set(key, value, store) { assert.equal(store, "memoryOnly"); context[key] = value; },
  }, {});
  const expand = () => execute(code.evaluateExpand, {}, local, [], context)[0]?.[0];
  const clear = msg => execute(code.evaluateClear, msg, local, [], context);
  assert.equal(expand(), undefined);
  observe(1000, 1000, "1");
  observe(1000, 1000, "2", true);
  assert.equal(expand(), undefined);
  observe(null, 1000);
  assert.equal(expand(), undefined);
  observe(-30000, 1000);
  assert.equal(expand(), undefined);
  for (const ages of [[70000, 1000], [1000, 70000]]) {
    observe(...ages);
    assert.equal(clear(expand()), null);
  }
  observe(5000, 5000);
  const queued = expand();
  assert.equal(clear({ ...queued, _global_observer_test: true }), null);
  assert.equal(failure("primary", now - 3000), null);
  assert.equal(clear(queued), null);
  observe(1000, 1000);
  const [mobile, panel] = execute(code.guard, clear(expand()), local);
  assert.equal(mobile, null);
  assert.equal(panel.payload.persistent_notification_operation, "dismiss");
  assert.equal(panel._observer_persistent_notification_id, "nodered_observabilidade_global_node_error_" + tab + "_" + source);
  assert.equal(clear(queued), null);
  assert.equal(expand(), undefined);
  assert.equal(failure("secondary", now), null);
  const repeated = failure("primary", now);
  assert.ok(repeated);
  local.set("maintenance_window_policy_v1", { maintenance_facts_max_age_seconds: 60 });
  local.set("maintenance_window_v1", { version: 1, active: true, opened_at: now - 60000, observed_at: now });
  const deferred = execute(code.maintenanceGate, repeated, local);
  assert.equal(deferred.payload.maintenance_deferred, true);
  assert.equal(deferred.payload.mobile_notification, false);
  const record = local.get("global_flow_observer_v1").errors[deferred.payload.error_key];
  assert.equal(record.notified_at, undefined);
  assert.equal(record.maintenance_deferred_at, now);
  assert.equal(clear(expand()), null);
  observe(0, 0);
  assert.equal(clear(expand()), null, "simultaneous report cannot close a maintenance alert");
  record.last_seen_at = record.maintenance_deferred_at = now - 1000;
  assert.equal(clear(expand()).payload.persistent_notification_operation, "dismiss");
}

const baseError = () => ({
  _global_observer_test: true,
  observer_now: 100_000,
  _global_observer: { flow_id: "flow_test", flow_label: "Fluxo teste" },
  error: {
    message: "synthetic timeout",
    source: { id: "node_test", type: "function", name: "Nó teste" },
  },
});
const firstError = runIngest(baseError(), store);
assert.match(firstError.alert.title, /TESTE/);
assert.match(firstError.alert.message, /Fluxo teste/);
assert.equal(runIngest(baseError(), store), null, "erro repetido deve ser deduplicado");
const tailored = runIngest({
  ...baseError(),
  observer_now: 150_000,
  error: {
    message: "RTX indisponível: listener_absent",
    source: { id: "rtx_health", type: "function", name: "Monitor RTX" },
  },
  observer_alert: { title: "RTX indisponível", message: "Recuperação manual obrigatória." },
}, store);
assert.equal(tailored.alert.title, "TESTE — RTX indisponível");
assert.equal(tailored.alert.message, "Recuperação manual obrigatória.");
const reminder = baseError();
reminder.observer_now += 6 * 60 * 60 * 1000;
assert.ok(runIngest(reminder, store), "erro persistente deve lembrar após 6 h");

const acceptedWakeStore = memory();
assert.equal(runIngest({
  _global_observer_test: true,
  observer_now: 175_000,
  _global_observer: {
    flow_id: "c22d8b12055e87f7",
    flow_label: "contexto_vehicle_primary",
  },
  error: {
    message:
      "HomeAssistantError: Bluelink wake accepted but fresh data is pending; " +
      "bounded cached rechecks remain scheduled",
    source: {
      id: "8907830bb7f6c40c",
      type: "api-call-service",
      name: "Forçar refresh do vehicle_primary",
    },
  },
}, acceptedWakeStore), null);
assert.equal(
  Object.keys(
    acceptedWakeStore.values.get("global_flow_observer_v1__test").errors,
  ).length,
  0,
  "wake aceito e ainda pendente não deve abrir incidente global",
);
// 24/11/2026: o timeout do refresh gerou dois avisos globais, embora o lifecycle
// do veículo já repita, avise e remova o próprio aviso.
const vehicleTimeout = (source, message = "Error: Vehicle refresh failed at /ccs2/carstatus: Read timed out. (read timeout=30)") => {
  const vehicleStore = memory();
  const event = (id, text, at) => ({
    _global_observer_test: true, observer_now: at,
    _global_observer: { flow_id: "c22d8b12055e87f7", flow_label: "contexto_vehicle_primary" },
    error: { message: text, source: { id, type: "api-call-service", name: "veículo" } },
  });
  runIngest(event("boot", "arranque", 0), vehicleStore); // past the startup grace
  return runIngest(event(source, message, 3_600_000), vehicleStore);
};
assert.equal(vehicleTimeout("8907830bb7f6c40c"), null);
assert.equal(vehicleTimeout("vehicle_primary_cache_probe_call_v1"), null);
// A flow that owns the notice of one node declares it; every other node still alerts.
const ownedError = (source) => {
  const ownedStore = memory();
  const event = (id, at) => ({
    _global_observer_test: true, observer_now: at, _observer_owned: ["70eb073f8191e69e"],
    _global_observer: { flow_id: "alarm_house_tab", flow_label: "alarme_casa" },
    error: { message: "Servidor Moni Mobile nao confirmou o arme", source: { id, type: "api-call-service", name: "x" } },
  });
  runIngest(event("boot", 0), ownedStore);
  return runIngest(event(source, 3_600_000), ownedStore);
};
assert.equal(ownedError("70eb073f8191e69e"), null);
assert.ok(ownedError("moni_mobile_update_after_arm"));
assert.ok(vehicleTimeout("16396e34ff530ac7"), "outro nó do veículo continua alertável");
assert.ok(vehicleTimeout("8907830bb7f6c40c", "Error: 401 unauthorized"), "autenticação continua alertável");

const statusFailure = {
  _global_observer_test: true,
  observer_now: 200_000,
  _global_observer: { flow_id: "flow_test", flow_label: "Fluxo teste" },
  status: {
    fill: "red",
    text: "disconnected",
    source: { id: "ha_test", type: "api-call-service", name: "HA teste" },
  },
};
// The HA integration emits untranslated i18n keys directly through node.status.
for (const recoveryText of ["home-assistant.status.connected", "home-assistant.status.running"]) {
  const replay = memory();
  for (const id of ["ha_first", "ha_second"]) {
    const failure = structuredClone(statusFailure);
    failure.status.text = "home-assistant.status.disconnected";
    failure.status.source.id = id;
    runIngest(failure, replay);
  }
  const recovery = structuredClone(statusFailure);
  recovery.observer_now = 215_000;
  recovery.status.fill = "green";
  recovery.status.text = recoveryText;
  runIngest(recovery, replay);
  assert.equal(Object.keys(replay.get("global_flow_observer_v1__test").status_sources).length, 0,
    `${recoveryText} must clear the shared incident`);
  assert.equal(runEvaluate({ _global_observer_test: true, observer_now: 270_000 }, replay)[0], null);
  assert.equal(runEvaluate({ _global_observer_test: true, observer_now: 22_000_000 }, replay)[0], null,
    "recovered short outage must not produce a six-hour reminder");
}
for (const text of ["home-assistant.status.connecting", "home-assistant.status.success", "running", "on"]) {
  const replay = memory();
  runIngest(structuredClone(statusFailure), replay);
  const update = structuredClone(statusFailure);
  update.status = { ...update.status, fill: "green", text };
  runIngest(update, replay);
  assert.equal(Object.keys(replay.get("global_flow_observer_v1__test").status_sources).length, 1,
    `${text} is not explicit evidence of shared recovery`);
}

const domainStatus = structuredClone(statusFailure);
domainStatus.status = {
  ...domainStatus.status,
  source: { id: "domain_test", type: "function", name: "Monitor de domínio" },
};
assert.equal(runIngest(domainStatus, store), null);
assert.equal(
  store.values.get("global_flow_observer_v1__test").status_sources["flow_test:domain_test"],
  undefined,
  "status visual de função não deve duplicar o alerta do monitor de domínio",
);

const duloStatus = {
  _global_observer_test: true,
  observer_now: 200_000,
  _global_observer: { flow_id: "shared_integrations_tab", flow_label: "integracoes_compartilhadas" },
  status: {
    fill: "red",
    text: "MQTT error",
    source: { id: "dulo_hub", type: "DuloNodeHub", name: "DuloNodeHub" },
  },
};
for (const internetState of ["offline", "recovering", "unknown", "checking"]) {
  const replay = memory();
  ensurePolicy(replay);
  const normalized = execute(code.normalize, structuredClone(duloStatus), replay, [], {
    startup_readiness_v1: { internet_state: internetState },
  });
  assert.equal(normalized._observer_event.monitored, false,
    `DuloNodeHub não deve alertar sem internet online: ${internetState}`);
  execute(code.statusUnmonitored, normalized, replay);
  assert.deepEqual(Object.keys(replay.get("global_flow_observer_v1__test").status_sources), []);
}
{
  const replay = memory();
  ensurePolicy(replay);
  const normalized = execute(code.normalize, structuredClone(duloStatus), replay, [], {
    startup_readiness_v1: { internet_state: "online" },
  });
  assert.equal(normalized._observer_event.monitored, true);
  execute(code.statusFailure, normalized, replay);
  const alerts = runEvaluate({ _global_observer_test: true, observer_now: 261_000 }, replay)[0];
  assert.equal(alerts.length, 1, "DuloNodeHub deve alertar quando a internet está online");
  assert.match(alerts[0].alert.message, /DuloNodeHub/);
}

const falsePositiveStore = memory();
for (const status of [
  ...["offline : Jan 1, 1:00 AM", "unavailable : Jan 1, 1:01 AM", "offline", "unavailable",
    "device disconnected : Jan 1, 1:02 AM", "service unavailable"].map((text) => ({
    fill: "red", text,
    source: { id: `entity_${text}`, type: "server-state-changed", name: "Estado de entidade" },
  })),
  {
    fill: "red",
    text: "true",
    source: {
      id: "cpu_threshold",
      type: "server-state-changed",
      name: "CPU acima do limite",
    },
  },
  {
    fill: "red",
    text: "Vehicle refresh failed: APIError",
    source: {
      id: "refresh_service",
      type: "api-call-service",
      name: "Atualizar veículo",
    },
  },
]) {
  assert.equal(runIngest({
    _global_observer_test: true,
    observer_now: 200_000,
    _global_observer: { flow_id: "flow_test", flow_label: "Fluxo teste" },
    status,
  }, falsePositiveStore), null);
}
assert.deepEqual(
  Object.keys(
    falsePositiveStore.values.get("global_flow_observer_v1__test").status_sources,
  ),
  [],
  "status vermelho de domínio ou erro de serviço não é queda do Home Assistant",
);

const mqttStartupStore = memory();
for (const text of ["connecting", "conectando"]) {
  assert.equal(runIngest({
    _global_observer_test: true,
    observer_now: 300_000,
    _global_observer: { flow_id: "flow_test", flow_label: "Fluxo teste" },
    status: {
      fill: "yellow",
      text,
      source: { id: `mqtt_${text}`, type: "mqtt out", name: "MQTT teste" },
    },
  }, mqttStartupStore), null);
}
assert.deepEqual(
  Object.keys(
    mqttStartupStore.values.get("global_flow_observer_v1__test").status_sources,
  ),
  [],
  "status transitório connecting não deve abrir incidente MQTT sem desconexão explícita",
);

const reconnectStore = memory();
const reconnectFailure = structuredClone(statusFailure);
reconnectFailure.observer_now = 400_000;
runIngest(reconnectFailure, reconnectStore);
const reconnectRecovered = structuredClone(reconnectFailure);
reconnectRecovered.observer_now = 410_000;
reconnectRecovered.status = {
  ...reconnectRecovered.status,
  fill: "green",
  text: "connected",
};
runIngest(reconnectRecovered, reconnectStore);
const startupReadError = {
  ...baseError(),
  observer_now: 420_000,
  error: {
    message: "entity unavailable during startup",
    source: {
      id: "startup_read",
      type: "api-current-state",
      name: "Leitura de startup",
    },
  },
};
assert.equal(
  runIngest(startupReadError, reconnectStore),
  null,
  "erros de nós HA durante reconexão não devem gerar rajada",
);
const unrelatedError = baseError();
unrelatedError.observer_now = 420_000;
assert.ok(
  runIngest(unrelatedError, reconnectStore),
  "erro de função não relacionado deve continuar alertando",
);
const postGraceError = structuredClone(startupReadError);
postGraceError.observer_now = 501_001;
assert.ok(
  runIngest(postGraceError, reconnectStore),
  "erro HA após a carência de reconexão deve voltar a alertar",
);

const legacyStore = memory();
legacyStore.set("global_flow_observer_v1__test", {
  version: 1,
  errors: { preserved: { last_seen_at: 1 } },
  status_sources: { stale: { incident_key: "connection:home_assistant" } },
  status_incidents: { stale: { kind: "home_assistant" } },
});
runEvaluate({
  _global_observer_test: true,
  observer_now: 200_000,
}, legacyStore);
const migrated = legacyStore.values.get("global_flow_observer_v1__test");
assert.equal(migrated.version, 2);
assert.deepEqual(Object.keys(migrated.status_sources), []);
assert.deepEqual(Object.keys(migrated.status_incidents), []);
assert.ok(migrated.errors.preserved, "migração deve preservar dedupe de erros");

assert.equal(runIngest(statusFailure, store), null);
const tooSoon = runEvaluate({
  _global_observer_test: true,
  observer_now: 259_000,
}, store);
assert.equal(tooSoon[0], null);
const confirmed = runEvaluate({
  _global_observer_test: true,
  observer_now: 261_000,
}, store);
assert.equal(
  confirmed[0],
  null,
  "um único nó HA não deve declarar queda da conexão compartilhada",
);
const corroboratedStatus = structuredClone(statusFailure);
corroboratedStatus.observer_now = 200_000;
corroboratedStatus._global_observer = {
  flow_id: "flow_test_2",
  flow_label: "Fluxo teste 2",
};
corroboratedStatus.status.source = {
  id: "ha_test_2",
  type: "server-state-changed",
  name: "HA teste 2",
};
runIngest(corroboratedStatus, store);
const corroborated = runEvaluate({
  _global_observer_test: true,
  observer_now: 261_000,
}, store);
assert.equal(corroborated[0].length, 1);
assert.match(corroborated[0][0].alert.title, /Home Assistant/);
const duplicate = runEvaluate({
  _global_observer_test: true,
  observer_now: 262_000,
}, store);
assert.equal(duplicate[0], null);

const recovered = structuredClone(statusFailure);
recovered.observer_now = 263_000;
recovered.status = { ...recovered.status, fill: "green", text: "connected" };
runIngest(recovered, store);
assert.deepEqual(
  Object.keys(store.values.get("global_flow_observer_v1__test").status_sources),
  [],
  "a recuperação da conexão compartilhada deve limpar todas as fontes HA",
);
const recoveredIncident = runEvaluate({
  _global_observer_test: true,
  observer_now: 264_000,
}, store);
assert.equal(recoveredIncident[0].length, 1);
assert.equal(
  recoveredIncident[0][0].payload.persistent_notification_operation,
  "dismiss",
  "a recuperação deve remover o alerta persistente confirmado",
);
assert.equal(recoveredIncident[0][0].payload.mobile_notification, false);
assert.equal(
  recoveredIncident[0][0].payload.persistent_incident_kind,
  "node_unavailable",
);
const recoveredProduction = structuredClone(recoveredIncident[0][0]);
recoveredProduction._global_observer_test = false;
recoveredProduction.payload.test_mode = false;
const recoveredDispatch = execute(code.guard, recoveredProduction, store);
assert.equal(recoveredDispatch[0], null);
assert.ok(recoveredDispatch[1]);
assert.equal(
  recoveredDispatch[1]._observer_persistent_notification_id,
  "nodered_observabilidade_global_node_unavailable_connection_home_assistant",
  "a recuperação deve remover exatamente o ID criado pela queda",
);
const newFailure = structuredClone(statusFailure);
newFailure.observer_now = 300_000;
runIngest(newFailure, store);
const newCorroboratedFailure = structuredClone(corroboratedStatus);
newCorroboratedFailure.observer_now = 300_000;
runIngest(newCorroboratedFailure, store);
const newIncident = runEvaluate({
  _global_observer_test: true,
  observer_now: 361_000,
}, store);
assert.equal(newIncident[0].length, 1, "recuperação deve liberar o próximo incidente");

const simulated = execute(code.guard, {
  _global_observer_test: true,
  payload: { test_mode: true },
  alert: { title: "TESTE", message: "simulado" },
}, store);
assert.equal(simulated[0], null);
assert.equal(simulated[1], null);
assert.ok(simulated[2]);
const delivery = execute(code.guard, {
  _global_observer_test: true,
  _observer_delivery_test: true,
  payload: {},
}, store);
assert.ok(delivery[0]);
assert.equal(delivery[1], null);
assert.equal(delivery[2], null);
assert.match(delivery[0].alert.title, /TESTE/);
assert.equal(delivery[0].payload.notification_delivery_under_test, true);

const production = execute(code.guard, {
  payload: {
    observer_kind: "node_error",
    flow_id: "flow_test",
    source_id: "node:test",
  },
  alert: { title: "Falha", message: "Falha de produção" },
}, store);
assert.ok(production[0], "produção deve seguir para o push");
assert.ok(production[1], "produção deve seguir para a notificação persistente");
assert.equal(production[2], null);
assert.equal(
  production[1]._observer_persistent_notification_id,
  "nodered_observabilidade_global_node_error_flow_test_node_test",
);

const persistentOnlyRecovery = execute(code.guard, {
  payload: {
    observer_kind: "integration_recovery",
    persistent_incident_kind: "integration_failure",
    incident_key: "config_entry_test_icloud",
    persistent_notification_operation: "dismiss",
    mobile_notification: false,
  },
  alert: { title: "Recuperada", message: "Recuperada" },
}, store);
assert.equal(persistentOnlyRecovery[0], null);
assert.ok(persistentOnlyRecovery[1], "recuperação deve remover o alerta persistente");
assert.equal(persistentOnlyRecovery[2], null);
assert.equal(
  persistentOnlyRecovery[1]._observer_persistent_notification_id,
  "nodered_observabilidade_global_integration_failure_config_entry_test_icloud",
);

for (const [domain, state, expected] of [
  ["smlight", "setup_retry", true],
  ["smlight", "setup_error", false],
  ["icloud", "setup_retry", false],
]) {
  const isolated = memory();
  ensurePolicy(isolated);
  const entries = [{ entry_id: "fixture", domain, state, disabled_by: null }];
  assert.equal(runIntegrationSnapshot(entries, 1000000, isolated), null);
  const notice = runIntegrationSnapshot(entries, 1061000, isolated)[0][0];
  assert.equal(notice.payload.mobile_notification, true);
  assert.equal(notice.observer_alert.audience, "owner");
  assert.equal(notice.alert.message.includes("aguarde a religação"), expected);
  if (expected) {
    assert.match(notice.alert.translations.en.message, /If this is the coordinator that was switched off/);
    assert.doesNotMatch(notice.alert.message, /reautenticar/);
    assert.equal(runIntegrationSnapshot(entries, 1062000, isolated), null);
    const recovered = runIntegrationSnapshot([{...entries[0], state:"loaded"}], 1063000, isolated)[0][0];
    assert.equal(recovered.payload.persistent_notification_operation, "dismiss");
    assert.equal(recovered.payload.incident_key, notice.payload.incident_key);
  }
}

// Use the actual manual inputs through normalization and the final dry-run boundary.
{
  const fixture = step => Object.fromEntries(byId.get("global_observer_test_integration_" + step).props
    .map(({p, v, vt}) => [p, vt === "json" ? JSON.parse(v) : vt === "num" ? Number(v) : v === "true"]));
  const run = (store, msg) => {
    ensurePolicy(store);
    return execute(code.integrationLifecycle, executeSteps(structuredClone(msg), store), store)?.[0];
  };
  const historyKey = "smlight_history_v1__test";
  for (const mode of ["accepted", "missing", "delayed", "stale", "other", "unknown", "restart", "earlier", "multiple", "expired", "unbound", "unrelated", "replaced", "old_receipt"]) {
    const store = memory();
    assert.equal(run(store, { ...fixture("failure"), ...(mode === "earlier" ? { _test_asked: "-" } : {}) }), undefined);
    const input = fixture("confirm");
    if (mode === "unbound") { delete input._test_bridge.entry; delete input._test_receipt.entry; }
    if (mode === "unrelated") input._test_bridge.entry = input._test_receipt.entry = "another";
    if (mode === "replaced") input._test_bridge.entry = "replacement";
    if (mode === "old_receipt") input._test_receipt.entry = "old";
    if (mode === "missing") delete input._test_receipt;
    if (mode === "delayed") input._test_receipt.issued--;
    if (mode === "stale") input._test_bridge.expires = input.observer_now;
    if (mode === "other") input._test_receipt.id = "old";
    if (mode === "unknown" || mode === "restart") delete input._test_bridge;
    if (mode === "multiple") input.config_entries.push({domain:"smlight", entry_id:"other", state:"loaded"});
    if (mode === "expired") input._test_bridge.reminder = input.observer_now;
    const [cloud, retry] = run(store, input);
    assert.equal(cloud.payload.mobile_notification, true);
    assert.equal(retry.payload.mobile_notification, mode !== "accepted", mode);
    assert.equal(retry.payload.persistent_notification_operation, "create");
    const dry = execute(code.guard, retry, store)[2];
    execute(code.dryRun, dry, store);
    const record = store.get("global_flow_observer_last_dry_run_v1");
    assert.equal(record.dispatched, false);
    assert.equal(record.mobile_requested, mode !== "accepted");
    assert.equal(run(store, input), undefined);
    const restored = fixture("recovery");
    if (mode === "accepted") Object.assign(restored, {_test_bridge:input._test_bridge, _test_receipt:input._test_receipt});
    const [, recovery] = run(store, restored);
    assert.equal(recovery.payload.mobile_notification, mode !== "accepted");
    assert.equal(recovery.payload.persistent_notification_operation, "dismiss");
  }
  // Only Home Assistant's own "cannot connect" cause belongs to the bridge outage.
  for (const change of [
    { error_reason_translation_key: "invalid_auth" }, { error_reason_translation_key: null },
    { error_reason_translation_key: undefined }, { error_reason_translation_domain: "homeassistant" },
    { error_reason_translation_domain: undefined }, { state: "setup_error" },
  ]) {
    const store = memory();
    const withCause = input => { Object.assign(input.config_entries[1], change); return input; };
    assert.equal(run(store, withCause(fixture("failure"))), undefined);
    const notice = run(store, withCause(fixture("confirm")))[1].payload;
    assert.equal(notice.mobile_notification, true, JSON.stringify(change));
    assert.equal(notice.persistent_notification_operation, "create");
  }
  // The cause changes while the outage is covered: the next scan announces it once.
  {
    const store = memory();
    run(store, fixture("failure"));
    assert.equal(run(store, fixture("confirm"))[1].payload.mobile_notification, false);
    const other = fixture("confirm");
    other.observer_now++;
    other.config_entries[1].error_reason_translation_key = "invalid_auth";
    assert.equal(run(store, other)[0].payload.mobile_notification, true);
    other.observer_now++;
    assert.equal(run(store, other), undefined);
  }
  // Recovered and failed again during the same outage: a new episode, announced even with the same receipt.
  for (const confirmedBefore of [true, false]) {
    const store = memory();
    const at = (step, time) => {
      const { _test_bridge, _test_receipt } = fixture("confirm");
      const input = { ...fixture(step), _test_bridge, _test_receipt, observer_now: time };
      Object.assign(_test_bridge, { checked: time, expires: time + 30000 });
      input.config_entries = input.config_entries.filter(entry => entry.domain === "smlight");
      return run(store, input);
    };
    assert.equal(at("recovery", 1000000), undefined);
    assert.equal(at("failure", 1030000), undefined);
    if (confirmedBefore) assert.equal(at("confirm", 1091000)[0].payload.mobile_notification, false);
    const closed = at("recovery", 1092000);
    if (confirmedBefore) assert.equal(closed[0].payload.mobile_notification, false);
    else assert.equal(closed, undefined);
    assert.equal(at("failure", 1093000), undefined);
    const again = at("confirm", 1154000);
    assert.equal(again[0].payload.mobile_notification, true, "new failure after loaded");
    assert.equal(again[0].payload.persistent_notification_operation, "create");
    assert.equal(at("confirm", 1155000), undefined, "announced once");
    assert.equal(at("recovery", 1156000)[0].payload.mobile_notification, true);
  }
  // The end of an episode survives removal, disabling and the history of another coordinator.
  const live = (store, time, coordinators, asked = time > 1000000 ? "o1" : "-") => {
    const { _test_bridge, _test_receipt } = fixture("confirm");
    // The bridge fails at 1000000, right after that scan was requested.
    Object.assign(_test_bridge, { checked: time, expires: time + 30000, outage: time > 1000000 ? "o1" : "-" });
    const cause = { error_reason_translation_domain: "smlight", error_reason_translation_key: "cannot_connect_device" };
    return run(store, { _global_observer_test: true, _test_asked: asked, _test_bridge, _test_receipt, observer_now: time,
      config_entries: [{ domain: "hue", entry_id: "steady", state: "loaded" },
        ...coordinators.map(entry => ({ domain: "smlight", ...(entry.state === "setup_retry" ? cause : {}), ...entry }))] });
  };
  const A = "test_bridge", down = "setup_retry", up = "loaded";
  for (const [name, gap] of Object.entries({
    direct: [[{ entry_id: A, state: up }]],
    removed: [[], [{ entry_id: A, state: up }]],
    "removed and failing": [[]],
    disabled: [[{ entry_id: A, state: up, disabled_by: "user" }], [{ entry_id: A, state: up }]],
    "other coordinator": [[{ entry_id: A, state: up }], [{ entry_id: A, state: up }, { entry_id: "B", state: down }],
      [{ entry_id: A, state: up }, { entry_id: "B", state: up }], [{ entry_id: A, state: up }]],
    "reloading first": [[{ entry_id: A, state: "setup_in_progress" }], [{ entry_id: A, state: up }]],
  })) {
    const store = memory();
    let time = 1000000;
    const next = list => live(store, time += 61000, list);
    live(store, 1000000, [{ entry_id: A, state: up }]);
    assert.equal(next([{ entry_id: A, state: down }]), undefined);
    assert.equal(next([{ entry_id: A, state: down }])[0].payload.mobile_notification, false, name);
    for (const list of gap) next(list);
    assert.equal(next([{ entry_id: A, state: down }]), undefined, name);
    assert.equal(next([{ entry_id: A, state: down }])[0].payload.mobile_notification, true, name);
    assert.equal(next([{ entry_id: A, state: down }]), undefined, name + ": announced once");
  }
  // Without trustworthy history there is no silence, whenever it is lost.
  for (const [name, broken] of Object.entries({
    missing: () => undefined, empty: () => ({}), "no start": r => ({ ...r, born: undefined }),
    "no failure mark": r => ({ ...r, began: undefined }), "no recovery mark": r => ({ ...r, spent: undefined }),
    "invalid mark": r => ({ ...r, spent: null }), "another coordinator": r => ({ ...r, id: "B" }),
    "no time": r => ({ ...r, at: undefined }), "not an object": () => "x",
  })) for (const recoveredBefore of [true, false]) for (const lostAt of ["before failure", "before confirmation"]) {
    const store = memory();
    let time = 1000000;
    const next = list => live(store, time += 61000, list);
    live(store, 1000000, [{ entry_id: A, state: up }]);
    if (recoveredBefore) {
      next([{ entry_id: A, state: down }]);
      assert.equal(next([{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
      next([{ entry_id: A, state: up }]);
    }
    if (lostAt === "before failure") store.set(historyKey, broken(store.get(historyKey)));
    assert.equal(next([{ entry_id: A, state: down }]), undefined);
    if (lostAt === "before confirmation") store.set(historyKey, broken(store.get(historyKey)));
    assert.equal(next([{ entry_id: A, state: down }])[0].payload.mobile_notification, true, `${name}, ${lostAt}`);
    assert.equal(next([{ entry_id: A, state: down }]), undefined, "announced once");
  }
  // Absent or disabled when the bridge failed: nobody followed it, even without an open incident.
  for (const away of [[], [{ entry_id: A, state: up, disabled_by: "user" }]]) {
    const store = memory();
    live(store, 900000, [{ entry_id: A, state: up }]);
    live(store, 960000, away);
    live(store, 1021000, away);
    assert.equal(live(store, 1082000, [{ entry_id: A, state: down }]), undefined);
    assert.equal(live(store, 1143000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, true);
    assert.equal(live(store, 1204000, [{ entry_id: A, state: down }]), undefined, "announced once");
    assert.equal(live(store, 1265000, [{ entry_id: A, state: up }])[0].payload.mobile_notification, true);
  }
  // One missed scan (restart, rollback and reapplication) ends the silence, for a failure and for a recovery.
  for (const [step, silent] of [[60000, true], [90000, true], [90001, false], [120000, false], [-1, false]]) {
    const seen = memory(), closing = memory();
    if (step > 0) {
      live(seen, 1000000, [{ entry_id: A, state: up }]);
      live(seen, 1060000, [{ entry_id: A, state: down }]);
      assert.equal(live(seen, 1060000 + step, [{ entry_id: A, state: down }])[0].payload.mobile_notification, !silent);
    }
    live(closing, 1000000, [{ entry_id: A, state: up }]);
    live(closing, 1060000, [{ entry_id: A, state: down }]);
    assert.equal(live(closing, 1120000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
    if (step < 0) closing.get(historyKey).at = 112.0002;
    assert.equal(live(closing, 1120000 + Math.abs(step), [{ entry_id: A, state: up }])[0].payload.mobile_notification, !silent);
  }
  // Rolled back and applied again in one outage: the previous version saw the recovery, this one did not.
  for (const seenRecovery of [true, false]) for (const back of [1121000, 1180000, 1240000]) {
    const store = memory();
    live(store, 1000000, [{ entry_id: A, state: up }]);
    live(store, 1060000, [{ entry_id: A, state: down }]);
    assert.equal(live(store, 1120000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
    const state = store.get("global_flow_observer_integrations_v1__test");
    state.last_scan_at = back - 500;
    if (seenRecovery) state.incidents = {};
    const pushes = [back, back + 60000, back + 120000].flatMap(at => live(store, at, [{ entry_id: A, state: down }]) ?? [])
      .filter(item => item.payload.mobile_notification);
    assert.equal(pushes.length, 1, "announced once");
  }
  // The clock goes back during the swap, even to the exact time of the last scan, or while a new failure is confirmed.
  for (const back of [0, 30000, 900000]) {
    const store = memory();
    live(store, 1000000, [{ entry_id: A, state: up }]);
    live(store, 1060000, [{ entry_id: A, state: down }]);
    assert.equal(live(store, 1120000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
    const state = store.get("global_flow_observer_integrations_v1__test");
    state.last_scan_at = 1120000 - back;
    state.incidents = {};
    const pushes = [30000, 90000, 150000].flatMap(at => live(store, 1120000 - back + at, [{ entry_id: A, state: down }]) ?? []);
    assert.deepEqual(pushes.map(item => item.payload.mobile_notification), [true], "announced once after the swap, back " + back);
    const plain = memory();
    live(plain, 9000000, [{ entry_id: A, state: down }]);
    assert.equal(live(plain, 9000000 - back + 1, [{ entry_id: A, state: down }]), undefined);
    assert.equal(live(plain, 9000000 - back + 60001, [{ entry_id: A, state: down }])[0].payload.mobile_notification, true);
  }
  // A notice kept off the phone was already confirmed. A clock that goes back does not start the wait again,
  // and a version without this rule finds the reminder overdue and tells the phone by itself.
  {
    const store = memory();
    live(store, 1000000, [{ entry_id: A, state: up }]);
    live(store, 1060000, [{ entry_id: A, state: down }]);
    assert.equal(live(store, 1120000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
    const { notified_at } = store.get("global_flow_observer_integrations_v1__test").incidents[A];
    assert.equal(notified_at, 1);
    assert.equal(live(store, 900000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, true);
    assert.equal(live(store, 960000, [{ entry_id: A, state: down }]), undefined, "announced once");
  }
  // An answer requested before the outage, or by another version, cannot place a failure inside it.
  {
    const late = memory(), swapped = memory();
    live(late, 1000000, [{ entry_id: A, state: up }]);
    live(late, 1060000, [{ entry_id: A, state: down }], "-");
    assert.equal(live(late, 1120000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, true);
    live(swapped, 1000000, [{ entry_id: A, state: up }]);
    live(swapped, 1060000, [{ entry_id: A, state: down }]);
    assert.equal(live(swapped, 1120000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
    live(swapped, 1180000, [{ entry_id: A, state: up }], null);
    live(swapped, 1240000, [{ entry_id: A, state: down }]);
    assert.equal(live(swapped, 1300000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, true);
  }
  // The reminder goes out even if the bridge stays down and covered the whole time.
  {
    const store = memory();
    live(store, 1000000, [{ entry_id: A, state: up }]);
    const pushes = [];
    const hours = store.get("global_observer_policy_v1", "persistent").reminder_hours;
    for (let at = 1060000; at <= 1060000 + hours * 3600000 + 60000; at += 60000)
      for (const { payload } of live(store, at, [{ entry_id: A, state: down }]) ?? []) pushes.push([at, payload.mobile_notification]);
    assert.deepEqual(pushes, [[1120000, false], [1060000 + hours * 3600000, true]]);
  }
  // A reminder sent by a version without this rule is not repeated, and its deadline stays.
  for (const step of [-60000, 0, 60000]) {
    const store = memory();
    live(store, 1000000, [{ entry_id: A, state: up }]);
    live(store, 1060000, [{ entry_id: A, state: down }]);
    assert.equal(live(store, 1120000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
    const state = store.get("global_flow_observer_integrations_v1__test"), incident = state.incidents[A];
    const reminder = store.get("global_observer_policy_v1", "persistent").reminder_hours * 3600000;
    const back = 1120000 + reminder + step;
    state.last_scan_at = back;
    if (step >= 0) incident.notified_at = back;
    const pushes = [60000, 120000, reminder].flatMap(at => live(store, back + at, [{ entry_id: A, state: down }]) ?? [])
      .filter(item => item.payload.mobile_notification);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].payload.integration_reminder, step >= 0);
    assert.equal(live(store, back + reminder + 60000, [{ entry_id: A, state: up }])[0].payload.mobile_notification, true);
  }
  // Many other coordinators cannot turn a new episode into silence, and the record stays bounded.
  {
    const store = memory();
    let time = 1000000;
    const next = list => live(store, time += 61000, list);
    live(store, 1000000, [{ entry_id: A, state: up }]);
    next([{ entry_id: A, state: down }]);
    assert.equal(next([{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
    next([{ entry_id: A, state: up }]);
    next(Array.from({ length: 80 }, (_, i) => ({ entry_id: "other" + i, state: down })));
    assert.deepEqual(Object.keys(store.get(historyKey)).sort(), ["at", "began", "born", "id", "open", "spent"]);
    assert.equal(next([{ entry_id: A, state: down }]), undefined);
    assert.equal(next([{ entry_id: A, state: down }])[0].payload.mobile_notification, true);
  }
  // A reload attempt alone does not end the episode, and a new outage may be covered again.
  {
    const store = memory();
    let time = 1000000;
    const next = list => live(store, time += 61000, list);
    live(store, 1000000, [{ entry_id: A, state: up }]);
    next([{ entry_id: A, state: down }]);
    assert.equal(next([{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
    assert.equal(next([{ entry_id: A, state: "setup_in_progress" }]), undefined);
    assert.equal(next([{ entry_id: A, state: down }]), undefined, "same episode stays silent");
    const older = memory();
    older.set(historyKey, { id: A, at: 100, open: false, born: "o0", began: "o0", spent: "o0" });
    live(older, 1030000, [{ entry_id: A, state: down }]);
    assert.equal(live(older, 1091000, [{ entry_id: A, state: down }])[0].payload.mobile_notification, false);
  }
  // The first scan after a restart can already be healthy. Never infer a receipt from durable state.
  for (const mode of ["restart", "lost-receipt", "lost-proof", "expired", "different-incident", "new-issuance"]) {
    const state = memory();
    run(state, fixture("failure"));
    const { _test_bridge: bridge, _test_receipt: receipt } = fixture("confirm");
    assert.equal(run(state, fixture("confirm"))[1].payload.mobile_notification, false);
    const restored = fixture("recovery");
    if (mode !== "restart") restored._test_bridge = bridge;
    if (!["restart", "lost-receipt"].includes(mode)) restored._test_receipt = receipt;
    if (mode === "expired") bridge.expires = restored.observer_now;
    if (mode === "different-incident") bridge.id = receipt.id = "new";
    if (mode === "new-issuance") bridge.issued = receipt.issued = receipt.issued + 1;
    if (mode === "lost-proof") state.set("global_flow_observer_integrations_v1__test_proof", undefined, "memoryOnly");
    const recovered = run(state, restored)[1].payload;
    assert.equal(recovered.mobile_notification, true, mode);
    assert.equal(recovered.persistent_notification_operation, "dismiss");
    assert.equal(run(state, restored), undefined);
  }
  const legacy = memory();
  run(legacy, fixture("failure"));
  const initial = fixture("confirm");
  delete initial._test_receipt;
  assert.equal(run(legacy, initial)[1].payload.mobile_notification, true);
  const prior = Object.values(legacy.get("global_flow_observer_integrations_v1__test").incidents)
    .find(item => item.domain === "smlight");
  assert.ok(prior.notified_at > 1);
  const later = fixture("confirm");
  const elapsed = legacy.get("global_observer_policy_v1", "persistent").reminder_hours * 3600000;
  later.observer_now += elapsed;
  later._test_bridge.checked = later.observer_now;
  later._test_bridge.expires = later._test_bridge.reminder = later.observer_now + 30000;
  legacy.set(historyKey, { id: "test_bridge", at: later.observer_now - 60000, open: true, born: "-", began: "test", spent: "-" });
  assert.equal(run(legacy, later)[1].payload.mobile_notification, true, "reminders always go");
  const restored = fixture("recovery");
  restored.observer_now = later.observer_now + 1000;
  assert.equal(run(legacy, restored)[1].payload.mobile_notification, true);

  const store = memory();
  run(store, fixture("failure"));
  run(store, fixture("confirm"));
  const independent = fixture("confirm");
  delete independent._test_bridge;
  independent.observer_now++;
  assert.equal(run(store, independent)[0].payload.mobile_notification, true);
  assert.equal(run(store, independent), undefined);
}

const integrationStore = memory();
ensurePolicy(integrationStore);
execute(code.integrationLifecycle, {
  _global_observer_test: true,
  _global_observer_integration_reset: true,
}, integrationStore);
const failedEntry = [{
  entry_id: "test_icloud",
  domain: "icloud",
  state: "setup_error",
  disabled_by: null,
  title: "private-account-identifier",
}];
assert.equal(
  runIntegrationSnapshot(failedEntry, 1_000_000, integrationStore),
  null,
  "primeira observação deve apenas abrir a confirmação",
);
assert.equal(
  runIntegrationSnapshot(failedEntry, 1_059_000, integrationStore),
  null,
  "falha antes do limiar deve permanecer silenciosa",
);
const integrationConfirmed = runIntegrationSnapshot(
  failedEntry,
  1_061_000,
  integrationStore,
);
assert.equal(integrationConfirmed[0].length, 1);
assert.equal(
  integrationConfirmed[0][0].payload.observer_kind,
  "integration_failure",
);
assert.match(integrationConfirmed[0][0].alert.title, /TESTE/);
assert.doesNotMatch(
  JSON.stringify(integrationConfirmed),
  /private-account-identifier/,
  "snapshot normalizado não pode encaminhar o título privado da entrada",
);
assert.equal(
  runIntegrationSnapshot(failedEntry, 1_062_000, integrationStore),
  null,
  "falha repetida deve ser deduplicada",
);
const integrationRecovered = runIntegrationSnapshot([{
  entry_id: "test_icloud",
  domain: "icloud",
  state: "loaded",
  disabled_by: null,
}], 1_063_000, integrationStore);
assert.equal(integrationRecovered[0].length, 1);
assert.equal(
  integrationRecovered[0][0].payload.observer_kind,
  "integration_recovery",
);
assert.equal(
  integrationRecovered[0][0].payload.persistent_notification_operation,
  "dismiss",
);
assert.equal(
  integrationStore.values.get("global_flow_observer_integrations_v1__test")
    .incidents.test_icloud,
  undefined,
  "loaded deve encerrar o incidente e liberar uma falha futura",
);
assert.equal(
  runIntegrationSnapshot(failedEntry, 2_000_000, integrationStore),
  null,
);
assert.ok(
  runIntegrationSnapshot(failedEntry, 2_061_000, integrationStore),
  "nova falha após recuperação deve alertar novamente",
);
const integrationDisabled = runIntegrationSnapshot([{
  entry_id: "test_icloud",
  domain: "icloud",
  state: "not_loaded",
  disabled_by: "user",
}], 2_062_000, integrationStore);
assert.equal(integrationDisabled[0][0].payload.mobile_notification, false);
assert.equal(
  integrationDisabled[0][0].payload.persistent_notification_operation,
  "dismiss",
);

const reminderIntegrationStore = memory();
assert.equal(
  runIntegrationSnapshot(failedEntry, 3_000_000, reminderIntegrationStore),
  null,
);
assert.ok(runIntegrationSnapshot(
  failedEntry,
  3_061_000,
  reminderIntegrationStore,
));
assert.equal(
  runIntegrationSnapshot(
    failedEntry,
    3_061_000 + 6 * 60 * 60 * 1000 - 1,
    reminderIntegrationStore,
  ),
  null,
);
const integrationReminder = runIntegrationSnapshot(
  failedEntry,
  3_061_000 + 6 * 60 * 60 * 1000,
  reminderIntegrationStore,
);
assert.match(integrationReminder[0][0].alert.title, /persiste/);

const internalFailureStore = memory();
ensurePolicy(internalFailureStore);
const internalFailureMessage = {
  error: {
    message: "synthetic internal failure",
    source: {
      id: "global_observer_ingest",
      type: "function",
      name: "Classificar erro ou status",
    },
  },
};
const [internalFailure, unexpectedIntegrationEvent] = execute(
  code.internalFailure,
  structuredClone(internalFailureMessage),
  internalFailureStore,
);
assert.equal(unexpectedIntegrationEvent, null);
const [internalMobile, internalPersistent] = execute(code.internalCopy, internalFailure, internalFailureStore);
assert.match(internalMobile.alert.title, /monitor global/);
assert.match(internalMobile.alert.translations.en.message, /encountered an internal error/);
assert.deepEqual(internalMobile.alert, internalPersistent.alert);
assert.equal(
  execute(
    code.internalFailure,
    structuredClone(internalFailureMessage),
    internalFailureStore,
  ),
  null,
  "falha interna repetida deve ser deduplicada",
);

const dryRunStore = memory();
execute(code.dryRun, simulated[2], dryRunStore);
assert.equal(dryRunStore.values.get("global_flow_observer_last_dry_run_v1").dispatched, false);


// Deployment removes timestamped entity evidence persisted by the old observer.
{
  const replay = memory();
  replay.set("global_flow_observer_v1", { version: 2, errors: {}, status_sources: {
    offline: { incident_key: "connection:home_assistant", status_text: "offline : Jan 1, 1:00 AM" },
    unavailable: { incident_key: "connection:home_assistant", status_text: "unavailable : Jan 1, 1:01 AM" },
    real: { incident_key: "connection:home_assistant", status_text: "home-assistant.status.disconnected" },
    mqtt: { incident_key: "connection:mqtt", status_text: "offline" },
  }, status_incidents: {} });
  execute(code.policyStore, { observer_policy_candidate: structuredClone(DEFAULT_POLICY) }, replay);
  assert.deepEqual(Object.keys(replay.get("global_flow_observer_v1").status_sources), ["real", "mqtt"]);
  execute(code.policyStore, { observer_policy_candidate: structuredClone(DEFAULT_POLICY) }, replay);
  assert.deepEqual(Object.keys(replay.get("global_flow_observer_v1").status_sources), ["real", "mqtt"]);
}

// Only a typed iCloud transport interruption with a canonical retry pending
// can defer a notification. Exhaustion still reaches the shared dry-run terminal.
for (const role of ["primary", "secondary"]) {
  const replay = memory();
  const event = (pending = true) => ({
    _global_observer_test: true, observer_now: 300_000,
    _global_observer: { flow_id: "ea0a6aa0d24ff863", flow_label: "localizacao_pessoas" },
    payload: { test_mode: true, refresh_transport_retry_pending: pending },
    error: { message: "HomeAssistantError: ICLOUD_TRANSPORT_INTERRUPTED",
      source: { id: `people_visual_${role}_icloud_update`, type: "api-call-service", name: "iCloud" } },
  });
  replay.set("global_observer_boot_at__test", 0);
  assert.equal(runIngest(event(), replay), null);
  assert.equal(runIngest(event(), replay), null, "retry must not notify");
  const exhausted = runIngest(event(false), replay);
  assert.ok(exhausted?.alert, "exhausted transport retries must alert");
  const guarded = execute(code.guard, exhausted, replay);
  assert.equal(guarded[0], null);
  assert.equal(guarded[1], null);
  execute(code.dryRun, guarded[2], replay);
  assert.equal(replay.get("global_flow_observer_last_dry_run_v1").dispatched, false);
  assert.equal(runIngest(event(false), replay), null, "dedupe survives another evaluation");
  for (const mutation of [
    msg => { delete msg.payload.refresh_transport_retry_pending; },
    msg => { msg.payload.refresh_transport_retry_pending = "true"; },
    msg => { msg.error.source.id = "unrelated_service"; },
    msg => { msg.error.message = "Request failed to iCloud"; },
    msg => { msg.error.message = "401 authentication required"; },
    msg => { msg._global_observer.flow_id = "unrelated_flow"; },
  ]) {
    const isolated = memory();
    isolated.set("global_observer_boot_at__test", 0);
    const msg = event(); mutation(msg);
    assert.ok(runIngest(msg, isolated)?.alert, "unknown/invalid/auth errors must not be hidden");
  }
}

// Restart race: the failing call precedes status=disconnected; notification
// calls time out while HA queues their delivery. All belong to one connection.
for (const recover of [true, false]) {
  const replay = memory();
  replay.set("global_observer_boot_at__test", 0);
  const lost = id => ({
    _global_observer_test: true, observer_now: 500_000,
    _global_observer: { flow_id: "synthetic_vehicle", flow_label: "Synthetic vehicle" },
    error: { source: { id, type: "api-call-service", name: "HA service" },
      message: 'Error: Unrecognized error: {"type":"result","success":false,"error":{"code":3,"message":"Connection lost"}}' },
  });
  assert.equal(runIngest(lost("service_a"), replay), null);
  const second = lost("service_b"); second.error.message = "NoConnectionError";
  assert.equal(runIngest(second, replay), null);
  const timeout = lost("synthetic_notify__hub_call");
  timeout.observer_now += 30_000;
  timeout.error.source.type = "link call";
  timeout.error.message = "timeout";
  timeout.notification = { source: "synthetic_vehicle" };
  timeout._notification_hub_context = { payload: {} };
  assert.equal(runIngest(timeout, replay), null, "known HA queue timeout is a cascade");
  const unrelated = structuredClone(timeout); delete unrelated._notification_hub_context;
  assert.ok(runIngest(unrelated, replay)?.alert, "ordinary link timeout must remain visible");
  if (recover) {
    const restored = lost("service_a"); delete restored.error;
    restored.observer_now += 45_000;
    restored.status = { source: { id: "service_a", type: "api-call-service" }, text: "home-assistant.status.running", fill: "green" };
    runIngest(restored, replay);
    assert.equal(runEvaluate({ _global_observer_test: true, observer_now: 570_000 }, replay)[0], null);
    assert.equal(Object.keys(replay.get("global_flow_observer_v1__test").status_sources).length, 0);
  } else {
    const result = runEvaluate({ _global_observer_test: true, observer_now: 570_000 }, replay);
    assert.equal(result[0].length, 1, "confirmed outage has one shared alert");
    const guarded = execute(code.guard, result[0][0], replay);
    execute(code.dryRun, guarded[2], replay);
    assert.equal(replay.get("global_flow_observer_last_dry_run_v1").dispatched, false);
  }
}

// Replay node failure and MQTT outage through the shared dry-run terminal.
for (const [tab, encoder, output] of [
  ["rtx_metrics_tab", "rtx_metrics_periods", "rtx_metrics_mqtt"],
  ["shared_integrations_tab", "bedroom_ac_encode", "bedroom_ac_transmit"],
]) {
  const memoryStore = memory();
  const annotation = { flow_id: tab, flow_label: byId.get(tab).label };
  const error = runIngest({ ...baseError(), _global_observer: annotation,
    error: { message: "synthetic failure", source: { id: encoder, type: "function", name: encoder } },
  }, memoryStore);
  const status = { _global_observer_test: true, observer_now: 200000, _global_observer: annotation,
    status: { fill: "red", text: "disconnected", source: { id: output, type: "mqtt out", name: output } } };
  runIngest(status, memoryStore);
  const alerts = runEvaluate({ _global_observer_test: true, observer_now: 261000 }, memoryStore)[0];
  assert.ok(error);
  assert.equal(alerts.length, 1);
  for (const alert of [error, ...alerts]) {
    const guarded = execute(code.guard, { ...alert, _global_observer_test: true }, memoryStore);
    assert.ok(guarded[2]);
    assert.equal(guarded[0], null);
    execute(code.dryRun, guarded[2], memoryStore);
    assert.equal(memoryStore.get("global_flow_observer_last_dry_run_v1").dispatched, false);
  }
}

// The monitor's own HA inventory follows the shared dependency lifecycle.
for (const recover of [true, false]) {
  const store = memory();
  store.set("global_observer_boot_at__test", 0);
  const event = {
    _global_observer_test: true, observer_now: 500_000,
    error: { message: "NoConnectionError", source: {
      id: "global_observer_integration_entries", type: "ha-api", name: "HA inventory"
    } }
  };
  const routed = execute(code.internalFailure, structuredClone(event), store);
  assert.equal(routed[0], null);
  assert.equal(routed[1]._global_observer.flow_id, "global_flow_observer_tab");
  assert.equal(runIngest(routed[1], store), null);
  const corroboration = structuredClone(event);
  corroboration.error.source.id = "synthetic_other_ha_node";
  assert.equal(runIngest(corroboration, store), null);
  if (recover) {
    const restored = { _global_observer_test: true, observer_now: 520_000,
      status: { source: event.error.source, text: "home-assistant.status.running", fill: "green" } };
    runIngest(execute(code.internalFailure, restored, store)[1], store);
    assert.equal(runEvaluate({ _global_observer_test: true, observer_now: 570_000 }, store)[0], null);
    assert.equal(runEvaluate({ _global_observer_test: true, observer_now: 22_170_000 }, store)[0], null);
  } else {
    const alerts = runEvaluate({ _global_observer_test: true, observer_now: 570_000 }, store)[0];
    assert.equal(alerts.length, 1);
    const guarded = execute(code.guard, alerts[0], store);
    assert.equal(guarded[0], null);
    assert.equal(guarded[1], null);
    execute(code.dryRun, guarded[2], store);
    assert.equal(store.get("global_flow_observer_last_dry_run_v1").dispatched, false);
  }
  assert.equal(store.get("global_flow_observer_internal_failure_v1"), undefined);
}
{
  const store = memory();
  store.set("global_observer_boot_at__test", 0);
  const msg = { _global_observer_test: true, observer_now: 500_000,
    error: { message: "Invalid API request", source: { id: "global_observer_integration_entries", type: "ha-api" } } };
  const result = runIngest(execute(code.internalFailure, msg, store)[1], store);
  assert.ok(result?.alert, "non-connection API failures remain actionable");
  const guarded = execute(code.guard, result, store);
  execute(code.dryRun, guarded[2], store);
  assert.equal(store.get("global_flow_observer_last_dry_run_v1").dispatched, false);
}

{
  const store = memory();
  ensurePolicy(store);
  const incident = { observer_now: 500000,
    _global_observer: { flow_id: "synthetic", flow_label: "synthetic" },
    error: { message: "synthetic failure", source: { id: "test", type: "function" } } };
  const first = execute(code.normalize, structuredClone(incident), store);
  const concurrent = execute(code.normalize, structuredClone(incident), store);
  assert.equal(execute(code.errorMutate, first, store)._observer_event.notification_due, true);
  assert.equal(execute(code.errorMutate, concurrent, store)._observer_event.notification_due, false,
    "interleaved admission cannot notify twice");
  const pending = execute(code.normalize, { ...incident, error: {
    message: "HomeAssistantError: Service public_bindings.call not found.",
    source: { id: "notification_hub_mobile_primary_simple", type: "api-call-service" },
  } }, store);
  assert.equal(pending._observer_event.expected_pending, true);
  assert.equal(pending._observer_event.kind, "error", "missing service is not a disconnected HA");
}
// The private technical notice leaves the durable queue only after a full quiet retention.
{
  assert.deepEqual(byId.get("global_observer_evaluate").wires[1], ["global_observer_eva_quiet"]);
  assert.deepEqual(byId.get("global_observer_eva_quiet").wires, [["global_observer_eva_quiet_out"]]);
  assert.deepEqual(byId.get("global_observer_eva_quiet_out").links, ["global_observer_eva_private_in"]);
  assert.deepEqual(byId.get("global_observer_error_alert").wires[1], ["global_observer_error_alert_eva_out"]);
  assert.deepEqual(byId.get("global_observer_error_alert_eva_out").links, ["global_observer_eva_private_in"]);
  assert.ok(byId.get("global_observer_eva_private_in").links.includes("global_observer_error_alert_eva_out"));
  assert.ok(byId.get("global_observer_eva_private_in").links.includes("global_observer_eva_quiet_out"));
  const DAY = 86400000, HOUR = 3600000, start = 10 * DAY;
  // `queue` stands for the durable file: the moment the open notice entered it. The real
  // exporter applies the same comparison in test-eva-private-notice.mjs.
  const opened = () => {
    const local = memory();
    ensurePolicy(local);
    local.set("global_observer_boot_at", 0);
    return { context: local, queue: null };
  };
  const fail = (home, at, id = "copy") => {
    const alert = runIngest({ observer_now: at,
      _global_observer: { flow_id: "git_backup_tab", flow_label: "synthetic" },
      error: { message: "TypeError: synthetic", source: { id, type: "function" } } }, home.context);
    if (alert?.payload.notification_audience === "eva_private") home.queue = at;
    home.renewal = alert ? home.context.renewal : undefined;
    if (home.renewal) home.queue = at;
    return alert;
  };
  const ask = (home, at) => {
    const pace = execute(code.evaluateExpand, { observer_now: at }, home.context)?.[1];
    return pace ? execute(code.evaQuiet, pace, home.context) : null;
  };
  const withdrawn = (home, at) => {
    const request = ask(home, at);
    if (!request || home.queue === null || !(home.queue < Date.parse(request.payload.withdraw_notice_before))) return false;
    home.queue = null;
    return true;
  };
  // What a stop leaves: memory is gone, and the context is the one of the last flush.
  const flush = (home) => structuredClone([...home.context.values].filter(([key]) => key !== "eva_technical_quiet_asked_v1"));
  const restart = (home, disk) => { home.context = memory(); for (const [key, value] of structuredClone(disk)) home.context.set(key, value); };

  const quiet = opened();
  assert.equal(ask(quiet, start - DAY), null);
  assert.equal(fail(quiet, start).payload.notification_audience, "eva_private");
  assert.equal(ask(quiet, start + 7 * DAY), null, "the exact limit still belongs to the incident");
  assert.equal(fail(quiet, start + 1000), null, "a deduplicated repeat sends nothing");
  assert.equal(ask(quiet, start + 7 * DAY + 1), null, "a silent repeat also keeps the notice open");
  const request = ask(quiet, start + 7 * DAY + 1001);
  assert.equal(request.payload.persistent_notification_operation, "dismiss");
  assert.equal(request.payload.incident_key, "nodered_technical_fault");
  assert.equal(request.payload.notification_audience, "eva_private");
  assert.equal(request.payload.withdraw_notice_before, new Date(start + 1001 - 96 * HOUR).toISOString());
  assert.equal(ask(quiet, start + 7 * DAY + 31000), null);
  assert.equal(withdrawn(quiet, start + 7 * DAY + 1001 + 96 * HOUR), true, "the queue closes it on a later request");

  // It comes back before or after the withdrawal: a new incident for Eva, never the owner.
  for (const tick of [false, true]) {
    const back = opened();
    ask(back, start - DAY);
    fail(back, start);
    if (tick) assert.equal(withdrawn(back, start + 7 * DAY + 97 * HOUR), true);
    const again = fail(back, start + 7 * DAY + 98 * HOUR);
    assert.equal(again.payload.audience_escalated, undefined);
    assert.equal(again.payload.notification_audience, "eva_private");
    assert.equal(withdrawn(back, start + 7 * DAY + 104 * HOUR), false, "the reopened notice counts its own retention");
  }

  // An error older than this rule, already escalated to the owner, still keeps the notice.
  const legacy = opened();
  fail(legacy, start);
  delete legacy.context.get("global_flow_observer_v1").eva_technical_seen_at;
  for (const entry of Object.values(legacy.context.get("global_flow_observer_v1").errors)) delete entry.eva_technical;
  assert.equal(ask(legacy, start + DAY), null, "an older notice waits a full retention from the first evaluation");
  for (let day = 2; day <= 12; day += 1) {
    assert.equal(fail(legacy, start + day * DAY).payload.audience_escalated, true);
    assert.equal(ask(legacy, start + day * DAY + HOUR), null, "still failing, escalated or not");
  }
  assert.equal(ask(legacy, start + 19 * DAY), null);
  assert.equal(withdrawn(legacy, start + 19 * DAY + 96 * HOUR + 1), true, "a renewed notice also waits the silent periods");

  // The notice enters the queue and the process dies before the flush, at any moment of a
  // long quiet period: also right after a clean restart, with every older request pending.
  const crashed = opened();
  ask(crashed, start);
  const disk = flush(crashed);
  restart(crashed, disk);
  const lost = start + 8 * DAY + 45000;
  assert.equal(fail(crashed, lost).payload.notification_audience, "eva_private");
  restart(crashed, disk);
  let closedAt = null;
  for (let at = lost + 30000; closedAt === null && at < lost + 13 * DAY; at += HOUR) if (withdrawn(crashed, at)) closedAt = at;
  assert.ok(closedAt > lost + 7 * DAY, "the lost notice keeps its whole retention");
  assert.ok(closedAt < lost + 12 * DAY, "and does not stay orphaned");

  // A daily failure whose first record was lost in the crash keeps the notice open.
  const daily = opened();
  ask(daily, start);
  const before = flush(daily);
  fail(daily, start + 8 * DAY);
  restart(daily, before);
  for (let hour = 1; hour <= 10 * 24; hour += 1) {
    if (hour % 24 === 0) fail(daily, start + 8 * DAY + hour * HOUR);
    assert.equal(withdrawn(daily, start + 8 * DAY + hour * HOUR + 60000), false);
  }
  // Escalated to the owner, almost quiet for the whole retention, then it repeats and the
  // process dies before the flush: only the durable queue remembers that repeat.
  const escalated = opened();
  for (let hour = 0; hour <= 48; hour += 6) fail(escalated, start + hour * HOUR);
  const calm = start + 48 * HOUR, stale = flush(escalated), repeat = calm + 7 * DAY - 60000;
  const alert = fail(escalated, repeat);
  assert.equal(alert.payload.audience_escalated, true);
  assert.equal(alert.payload.notification_audience, undefined, "the owner's alert is unchanged");
  assert.equal(escalated.renewal.payload.notification_audience, "eva_private");
  assert.equal(escalated.renewal.payload.incident_key, "nodered_technical_fault");
  assert.equal(escalated.renewal.payload.persistent_notification_operation, "create");
  assert.equal(escalated.renewal.payload.mobile_notification, false);
  assert.match(escalated.renewal.alert.message, /O proprietário também recebe este aviso\.$/);
  restart(escalated, stale);
  for (let at = repeat + 30000; at <= repeat + 7 * DAY; at += HOUR) assert.equal(withdrawn(escalated, at), false);
  assert.equal(withdrawn(escalated, repeat + 7 * DAY + 97 * HOUR), true, "and it still closes afterwards");

  // Several escalated faults share one notice: at most one renewal per reminder period.
  const shared = opened();
  for (const id of ["copy", "copy2"]) fail(shared, start, id);
  fail(shared, start + 2 * DAY);
  assert.ok(shared.renewal);
  fail(shared, start + 2 * DAY + HOUR, "copy2");
  assert.equal(shared.renewal, undefined);
  fail(shared, start + 2 * DAY + 7 * HOUR, "copy2");
  assert.ok(shared.renewal);

  // Two escalated faults: the second one is not renewed, repeats silently and is lost.
  const pair = opened();
  for (const id of ["copy", "copy2"]) fail(pair, start, id);
  const T = start + 2 * DAY;
  fail(pair, T);
  assert.ok(pair.renewal);
  fail(pair, T + 5 * HOUR, "copy2");
  assert.equal(pair.renewal, undefined);
  const pairDisk = flush(pair);
  assert.equal(fail(pair, T + 10 * HOUR, "copy2"), null, "a silent repeat");
  restart(pair, pairDisk);
  for (let at = T + 10 * HOUR + 30000; at < T + 10 * HOUR + 7 * DAY; at += HOUR) assert.equal(withdrawn(pair, at), false);
  assert.equal(withdrawn(pair, T + 7 * DAY + 107 * HOUR), true);

  // The same with a 24 h reminder, shortened to 6 h after the crash.
  const LIMIT = Number(source("global-flow-observer-policy-validate.js").match(/reminder_hours: \[\d+, (\d+)\]/)[1]);
  assert.equal(source("global-flow-observer-eva-quiet.js").match(/SILENCE_MS = 2 \* (\d+) \* 3600000/)[1], String(LIMIT), "the margin follows the longest reminder the policy admits");
  const shortened = opened(), remind = (home, hours) => { home.context.get("global_observer_policy_v1").reminder_hours = hours; };
  remind(shortened, 24);
  for (const id of ["copy", "copy2"]) fail(shortened, start, id);
  fail(shortened, T);
  assert.ok(shortened.renewal);
  fail(shortened, T + 24 * HOUR - 1000, "copy2");
  assert.equal(shortened.renewal, undefined);
  const shortenedDisk = flush(shortened);
  assert.equal(fail(shortened, T + 46 * HOUR, "copy2"), null);
  restart(shortened, shortenedDisk);
  remind(shortened, 6);
  for (let at = T + 47 * HOUR; at < T + 46 * HOUR + 7 * DAY; at += HOUR) assert.equal(withdrawn(shortened, at), false);

  // Any mix of faults, silent repeats, reminder changes, maintenance and crashes that lose the last writes:
  // the notice never leaves within a retention of the last repeat, and always leaves later.
  for (let seed = 1; seed <= 3; seed += 1) {
    let value = seed * 7919;
    const chance = (limit) => (value = (value * 48271) % 2147483647) / 2147483647 < limit;
    const home = opened();
    let last = -Infinity;
    const step = (at, active) => {
      const saved = flush(home);
      for (const id of ["copy", "copy2", "copy3"]) if (active && chance(id === "copy3" ? 0.01 : 0.15)) { fail(home, at, id); last = at; }
      // The maintenance gate forgets the last alert of a transient error it holds.
      if (chance(0.05)) for (const entry of Object.values(home.context.get("global_flow_observer_v1")?.errors ?? {})) delete entry.notified_at;
      if (chance(0.02)) remind(home, [1, 6, 24, 48][Math.floor(value / 7) % 4]);
      if (chance(0.1)) restart(home, saved);
      if (withdrawn(home, at + 30000)) assert.ok(at + 30000 - last >= 7 * DAY, `seed ${seed}: withdrawn ${(at - last) / HOUR} h after the last repeat`);
    };
    let at = start;
    for (let round = 0; round < 4; round += 1) {
      for (let hour = 0; hour < 24 * (1 + 2 * round); hour += 1) step(at += HOUR, true);
      for (let hour = 0; hour < 24 * (round % 2 ? 12 : 6); hour += 1) step(at += HOUR, false);
      if (round % 2) assert.equal(home.queue, null, `seed ${seed}: the notice was left open`);
    }
  }
  const simulated = opened();
  assert.equal(execute(code.evaluateExpand, { _global_observer_test: true, observer_now: start }, simulated.context)[1], null, "a simulation never asks");
}
// Audience rule: Eva-only for software faults she repairs through the MCP; owner otherwise.
{
  const audienceStore = memory();
  const codeFault = (flowId, extra = {}) => ({
    _global_observer_test: true, observer_now: 1_000_000,
    _global_observer: { flow_id: flowId, flow_label: "aba " + flowId },
    error: { message: "TypeError: cannot read properties of undefined", source: { id: "parse_" + flowId, type: "function", name: "Normalizar" } },
    ...extra,
  });
  const eva = runIngest(codeFault("weekly_docs_review_tab"), audienceStore);
  assert.equal(audienceStore.panel, undefined, "other technical tabs stay Eva-only");
  assert.equal(eva.payload.notification_audience, "eva_private");
  assert.equal(eva.payload.incident_key, "nodered_technical_fault");
  assert.equal(eva.payload.shadow_fallback, false);
  assert.equal(eva.payload.mobile_notification, false);
  assert.equal(eva.payload.persistent_notification_operation, "create");
  assert.equal(eva._eva_policy.delivery_mode, "exclusive");
  assert.match(eva.alert.message, /Para a Eva corrigir pelo MCP: aba weekly_docs_review_tab, nó parse_weekly_docs_review_tab/);
  const live = (m) => { const c = structuredClone(m); delete c._global_observer_test; c.payload.test_mode = false; return c; };
  const dailyStore = memory();
  const updateFault = runIngest(codeFault("daily_host_updates_tab"), dailyStore);
  const [phone, panel, , privateUpdate] = execute(code.guard, live(updateFault), memory());
  assert.equal(phone, null);
  assert.equal(panel, null);
  assert.equal(privateUpdate.payload.incident_key, "nodered_technical_fault");
  assert.match(updateFault.alert.message, /O proprietário vê só o aviso do Home Assistant, sem push, até 24 h\.$/);
  // Owner's choice: the same fault also shows in the HA panel, never as a push, before 24 h.
  const ownerCopy = dailyStore.panel;
  assert.ok(ownerCopy, "a daily update fault also creates the owner's HA notice");
  assert.equal(ownerCopy.payload.notification_audience, undefined);
  assert.equal(ownerCopy.payload.mobile_notification, false);
  assert.equal(ownerCopy.payload.flow_id, "daily_host_updates_tab");
  assert.equal(ownerCopy.alert.title, "TESTE — Atualização diária: erro técnico");
  assert.match(ownerCopy.alert.message, /A Eva já recebeu o erro para corrigir\. Sem push no celular/);
  assert.match(ownerCopy.alert.translations.en.message, /Eva has already received it to fix\. No phone push/);
  assert.doesNotMatch(ownerCopy.alert.message, /parse_daily_host_updates_tab|MCP/, "no internal ids in the owner's notice");
  const [copyPhone, copyPanel, , copyPrivate] = execute(code.guard, live(ownerCopy), memory());
  assert.equal(copyPhone, null, "no phone push before 24 h");
  assert.ok(copyPanel, "HA panel notice");
  assert.equal(copyPrivate, undefined, "the owner copy does not enter Eva's queue twice");
  assert.equal(execute(code.guard, structuredClone(ownerCopy), memory()).filter(Boolean).length, 1, "TESTE goes to the dry run only");
  const dailyLate = runIngest(codeFault("daily_host_updates_tab", { observer_now: 1_000_000 + 24 * 3600000 }), dailyStore);
  assert.equal(dailyLate.payload.audience_escalated, true);
  const [latePhone, latePanel, , latePrivate] = execute(code.guard, live(dailyLate), memory());
  assert.ok(latePhone && latePanel && !latePrivate, "escalate persistent technical faults after 24 hours");
  assert.equal(dailyStore.panel, undefined, "after escalation the owner alert itself carries push and panel");
  const [mobile, persistent, , privateOut] = execute(code.guard, live(eva), memory());
  assert.equal(mobile, null, "Eva-only fault never reaches the phone");
  assert.equal(persistent, null, "Eva-only fault never reaches the HA panel");
  assert.equal(privateOut.payload.incident_key, "nodered_technical_fault");

  const later = codeFault("weekly_docs_review_tab", { observer_now: 1_000_000 + 24 * 3600000 });
  const escalated = runIngest(later, audienceStore);
  assert.equal(escalated.payload.notification_audience, undefined, "still failing after 24 h reaches the owner");
  assert.equal(escalated.payload.audience_escalated, true);
  assert.match(escalated.alert.message, /A Eva recebe este erro desde/);
  const [escMobile, escPersistent] = execute(code.guard, live(escalated), memory());
  assert.ok(escMobile && escPersistent, "escalation keeps phone and HA panel");

  const household = runIngest(codeFault("localizacao_pessoas_tab"), audienceStore);
  assert.equal(household.payload.notification_audience, undefined, "household tab stays with the owner");
  const diagnosed = runIngest(codeFault("git_backup_tab", { observer_alert: { title: "Backup falhou", message: "Chave recusada." } }), audienceStore);
  assert.equal(diagnosed.payload.notification_audience, undefined, "a producer diagnosis without audience stays with the owner");
  const declared = runIngest(codeFault("localizacao_pessoas_tab", { error: { message: "TypeError: x", source: { id: "other", type: "function", name: "Outro" } }, observer_alert: { audience: "eva", title: "Ferramenta", message: "Falha interna." } }), audienceStore);
  assert.equal(declared.payload.notification_audience, "eva_private", "explicit producer audience wins");
  const outage = runIngest(codeFault("storage_health_tab", { error: { message: "bridge unavailable", source: { id: "sh", type: "function", name: "Ponte" } } }), audienceStore);
  assert.equal(outage.payload.notification_audience, undefined, "unavailability is not a code fault");
  assert.throws(() => runIngest(codeFault("git_backup_tab", { error: { message: "TypeError: y", source: { id: "z", type: "function", name: "Z" } }, observer_alert: { audience: "everyone" } }), audienceStore), /observer_alert_audience_invalid/);
}
console.log("Global flow observer: topology and incident lifecycle scenarios passed.");
