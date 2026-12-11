#!/usr/bin/env node

import { restoreGeneratedWireRoutes } from "./install-notification-hubs.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const flows = restoreGeneratedWireRoutes(JSON.parse(fs.readFileSync(path.join(repoRoot, "nodered", "flows.json"), "utf8")));
const byId = new Map(flows.map((item) => [item.id, item]));
const node = (id) => {
  const found = byId.get(id);
  assert.ok(found, `missing node ${id}`);
  return found;
};

assert.equal(node("weekly_docs_review_tab").label, "revisao_documental_semanal");
assert.equal(node("weekly_docs_review_schedule").crontab, "30 05 * * 1");
assert.equal(node("daily_update_inventory_apply_schedule").crontab, "00 03 * * *", "integration maintenance retains its separate overnight window");
assert.equal(node("git_backup_schedule").crontab, "0 1 * * *");
// Schedule regeneration must leave startup gates and generated link routes intact.
const scheduleFixture = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-schedule-only-"));
try {
  const file = path.join(scheduleFixture, "flows.json");
  const original = JSON.parse(fs.readFileSync(path.join(repoRoot, "nodered", "flows.json")));
  const old = structuredClone(original);
  old.find(n => n.id === "weekly_docs_review_schedule").crontab = "00 03 * * 1";
  fs.writeFileSync(file, JSON.stringify(old));
  const generated = spawnSync(process.execPath, [path.join(here, "install-weekly-docs-review-flow.mjs"), file, file, "--schedule-only"], { encoding: "utf8" });
  assert.equal(generated.status, 0, generated.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), original);
} finally { fs.rmSync(scheduleFixture, { recursive: true, force: true }); }
// The documented pipeline (tab generator, global observer, left margin) must regenerate
// the committed flows.json byte for byte. On 30/11/2026 the generator used coordinates
// that differed from the approved geometry, the wire router found no free spot for the
// startup-gate route and the tab could only be edited node by node.
const regenerationFixture = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-regenerate-"));
try {
  const file = path.join(regenerationFixture, "flows.json");
  const committed = fs.readFileSync(path.join(repoRoot, "nodered", "flows.json"), "utf8");
  fs.writeFileSync(file, committed);
  for (const tool of ["install-weekly-docs-review-flow.mjs", "install-global-flow-observer.mjs", "apply-left-margin.mjs"]) {
    const step = spawnSync(process.execPath, [path.join(here, tool), file, file], { encoding: "utf8" });
    assert.equal(step.status, 0, `${tool}: ${step.stderr}`);
  }
  assert.equal(fs.readFileSync(file, "utf8"), committed, "regenerating the tab must reproduce flows.json");
} finally { fs.rmSync(regenerationFixture, { recursive: true, force: true }); }
assert.deepEqual(node("weekly_docs_review_schedule").wires, [["startup_caller_weekly_docs_review_schedule"]]);
assert.deepEqual(node("weekly_docs_review_schedule_out").links, ["weekly_docs_review_schedule_in"]);
assert.deepEqual(node("weekly_docs_review_schedule_in").links, ["weekly_docs_review_schedule_out"]);
assert.deepEqual(node("weekly_docs_review_manual").entities.entity, ["input_button.weekly_documentation_review_run"]);
assert.equal(node("weekly_docs_review_manual").ignorePrevStateNull, true);
assert.equal(node("weekly_docs_review_manual").ignorePrevStateUnknown, false);
assert.equal(node("weekly_docs_review_manual").ignorePrevStateUnavailable, false);
assert.equal(node("weekly_docs_review_manual").ignoreCurrentStateUnknown, true);
assert.equal(node("weekly_docs_review_manual").ignoreCurrentStateUnavailable, true);
assert.equal(node("weekly_docs_review_request").command, "/opt/request-weekly-docs-review.sh");
assert.equal(node("weekly_docs_review_request").addpay, "payload");
assert.equal(node("weekly_docs_review_request").timer, "15");
assert.ok(!JSON.stringify(node("weekly_docs_review_request")).includes("docker.sock"));
assert.ok(!JSON.stringify(node("weekly_docs_review_request")).includes("/mnt/data/docker"));
assert.ok(!JSON.stringify(node("weekly_docs_review_request")).includes(".ssh"));
assert.deepEqual(node("weekly_docs_review_test_request_out").links, ["weekly_docs_review_test_request_in"]);
assert.deepEqual(node("weekly_docs_review_test_request_in").links, ["weekly_docs_review_test_request_out"]);
assert.deepEqual(node("weekly_docs_review_track_status").wires, [["weekly_docs_review_alert_out"]]);
assert.deepEqual(node("weekly_docs_review_alert_out").links, ["global_observer_alert_to_dispatch_in"]);
assert.ok(node("global_observer_alert_to_dispatch_in").links.includes("weekly_docs_review_alert_out"));
assert.deepEqual(node("weekly_docs_review_test_worker_unavailable").wires, [["weekly_docs_review_test_worker_status_out"]]);
assert.deepEqual(node("weekly_docs_review_test_worker_recovered").wires, [["weekly_docs_review_test_worker_status_out"]]);
assert.deepEqual(node("weekly_docs_review_test_worker_status_out").links, ["weekly_docs_review_test_worker_status_in"]);
assert.deepEqual(node("weekly_docs_review_test_worker_status_in").links, [
  "weekly_docs_review_test_worker_status_out",
  "weekly_docs_review_test_run_failed_out",
  "weekly_docs_review_test_run_recovered_out",
]);
assert.deepEqual(node("weekly_docs_review_test_worker_status_in").wires, [["startup_worker_test_out"]]);
assert.deepEqual(node("weekly_docs_review_dry_run_out").links, ["weekly_docs_review_dry_run_in"]);
assert.deepEqual(node("weekly_docs_review_dry_run_in").links, ["weekly_docs_review_dry_run_out", "weekly_docs_review_error_dry_run_out"]);
assert.equal(node("weekly_docs_review_mark_manual").type, "change");
assert.equal(node("weekly_docs_review_source_switch").type, "switch");
assert.equal(node("weekly_docs_review_test_mode_switch").type, "switch");
assert.equal(node("weekly_docs_review_result_switch").type, "switch");
assert.equal(node("weekly_docs_review_error_switch").type, "switch");
assert.equal(node("weekly_docs_review_complete_switch").type, "switch");
assert.match(node("weekly_docs_review_complete_switch").property, /\$exists\(payload\.code\)/);
assert.deepEqual(node("weekly_docs_review_test_mode_switch").wires, [
  ["weekly_docs_review_dry_run_out"],
  ["weekly_docs_review_request"],
]);
assert.ok(!JSON.stringify(node("weekly_docs_review_test_scheduled")).includes("weekly_docs_review_request"));
assert.ok(!JSON.stringify(node("weekly_docs_review_test_manual")).includes("weekly_docs_review_request"));
assert.match(node("weekly_docs_review_dry_run_terminal").func, /external_call_sent: false/);
assert.match(node("weekly_docs_review_dry_run_terminal").func, /worker_started: false/);

const memory = new Map();
const flow = {
  get(key) { return memory.get(key); },
  set(key, value) { memory.set(key, value); },
};
const errors = [];
const runtimeNode = { error(value, message) { errors.push({ value, message }); }, log() {}, status() {}, warn() {} };
const invalidSource = new Function("msg", "node", "flow", node("weekly_docs_review_invalid_source").func);
assert.equal(invalidSource({ _weekly_docs_source: "invalid" }, runtimeNode, flow), null);
assert.match(errors.at(-1).value, /weekly_docs_review_invalid_source/);

const normalizeResult = new Function("msg", "node", "flow", node("weekly_docs_review_result").func);
const requested = normalizeResult(
  { payload: "Documentation review requested: source=scheduled" }, runtimeNode, flow,
);
assert.equal(requested.weekly_docs_outcome, "requested");
assert.equal(requested.weekly_docs_result.source, "scheduled");
const coalesced = normalizeResult(
  { payload: "Documentation review already pending: source=manual" }, runtimeNode, flow,
);
assert.equal(coalesced.weekly_docs_outcome, "coalesced");
const unrecognized = normalizeResult({ payload: "unexpected" }, runtimeNode, flow);
assert.equal(unrecognized.weekly_docs_outcome, "invalid");
const persistResult = new Function("msg", "node", "flow", node("weekly_docs_review_result_state").func);
assert.equal(persistResult(requested, runtimeNode, flow), null);
assert.equal(memory.get("weekly_docs_review_last_request_v1").status, "requested");

const trackStatus = new Function("msg", "node", "flow", node("weekly_docs_review_track_status").func);
const legacyCleanup = trackStatus({ payload: "aguardando" }, runtimeNode, flow);
assert.equal(legacyCleanup[0][0].payload.persistent_incident_kind, "node_error");
assert.equal(legacyCleanup[0][0].payload.persistent_notification_operation, "dismiss");
const failure = trackStatus({ payload: "falha" }, runtimeNode, flow);
assert.equal(failure[0][0].payload.observer_kind, "weekly_docs_worker_unavailable");
assert.equal(failure[0][0].payload.persistent_notification_operation, "create");
assert.equal(failure[0][0].payload.incident_key, "weekly_docs_review_worker");
const errorCount = errors.length;
assert.equal(trackStatus({ payload: "falha" }, runtimeNode, flow), null);
assert.equal(errors.length, errorCount, "lifecycle não deve criar erro de execução");
const recovery = trackStatus({ payload: "sucesso" }, runtimeNode, flow);
assert.equal(recovery[0][0].payload.observer_kind, "weekly_docs_worker_recovery");
assert.equal(recovery[0][0].payload.persistent_incident_kind, "weekly_docs_worker_unavailable");
assert.equal(recovery[0][0].payload.persistent_notification_operation, "dismiss");
assert.equal(recovery[0][0].payload.mobile_notification, false);
const testFailure = trackStatus({ payload: "indisponível", _weekly_docs_test: true }, runtimeNode, flow);
assert.equal(testFailure[0][0]._global_observer_test, true);
assert.equal(testFailure[0][0].payload.test_mode, true);
const testRecovery = trackStatus({ payload: "aguardando", _weekly_docs_test: true }, runtimeNode, flow);
assert.equal(testRecovery[0][0].payload.persistent_notification_operation, "dismiss");
assert.equal(errors.length, errorCount, "indisponibilidade esperada não deve chamar node.error");

// A failed run is visible only in last_result (the worker returns to "aguardando" at once).
assert.equal(node("weekly_docs_review_status_watch").outputOnlyOnStateChange, false);
assert.ok(node("weekly_docs_review_status_watch").outputProperties.some((item) => item.property === "data" && item.valueType === "entity"));
assert.deepEqual(node("weekly_docs_review_test_run_failed").wires, [["weekly_docs_review_test_run_failed_out"]]);
assert.deepEqual(node("weekly_docs_review_test_run_recovered").wires, [["weekly_docs_review_test_run_recovered_out"]]);
for (const id of ["weekly_docs_review_test_run_failed_out", "weekly_docs_review_test_run_recovered_out"]) {
  assert.deepEqual(node(id).links, ["weekly_docs_review_test_worker_status_in"]);
}
assert.match(node("weekly_docs_review_test_reset_state").func, /weekly_docs_review_run_incident_v1__test/);
const later = (iso) => new Date(Date.parse(iso) + 60_000).toISOString();
const runStatus = (lastResult, lastStarted, lastReason, test = false, finished = later(lastStarted)) => trackStatus({
  payload: "aguardando",
  data: { attributes: { last_result: lastResult, last_started: lastStarted, last_finished: finished, last_reason: lastReason } },
  ...(test ? { _weekly_docs_test: true } : {}),
}, runtimeNode, flow);
const runAlerts = (result) => (result?.[0] ?? []).filter((item) => String(item.payload.observer_kind).startsWith("weekly_docs_review_run_"));
const runFailed = runAlerts(runStatus("failed", "2026-11-30T08:30:08.491Z", "codex_auth_stale"));
assert.equal(runFailed.length, 1);
assert.equal(runFailed[0].payload.observer_kind, "weekly_docs_review_run_failed");
assert.equal(runFailed[0].payload.incident_key, "weekly_docs_review_run");
assert.equal(runFailed[0].payload.persistent_notification_operation, "create");
assert.equal(runFailed[0].payload.mobile_notification, true);
assert.match(runFailed[0].alert.message, /login do Codex vencido no agendador \(codex_auth_stale\)/);
assert.equal(runFailed[0].alert.copy_kind, "weekly_docs_review_run_failed");
assert.equal(runFailed[0].payload.run_reason, "codex_auth_stale");
assert.equal(runAlerts(runStatus("failed", "2026-11-30T08:30:08.491Z", "codex_auth_stale")).length, 0, "one alert per failed run");
assert.equal(runAlerts(runStatus("skipped", "2026-11-30T09:00:00.000Z", "provider_usage_limit")).length, 0, "a skipped run neither alerts nor recovers");
const nextFailure = runAlerts(runStatus("failed", "2026-11-30T10:00:00.000Z", "Error: /workspace/x failed"));
assert.equal(nextFailure[0].payload.run_reason, "motivo_nao_informado", "free text is never forwarded");
// A run that has just started still carries the previous failed result: no new alert.
assert.equal(runAlerts(runStatus("failed", "2026-11-30T10:30:00.000Z", null, false, "2026-11-30T10:05:00.000Z")).length, 0);
const runRecovered = runAlerts(runStatus("no_changes", "2026-11-30T11:00:00.000Z", ""));
assert.equal(runRecovered[0].payload.observer_kind, "weekly_docs_review_run_recovery");
assert.equal(runRecovered[0].payload.persistent_incident_kind, "weekly_docs_review_run_failed");
assert.equal(runRecovered[0].payload.persistent_notification_operation, "dismiss");
assert.equal(runRecovered[0].payload.mobile_notification, false);
assert.equal(runAlerts(runStatus("success", "2026-11-30T12:00:00.000Z", "")).length, 0);
const testRun = runAlerts(runStatus("failed", "2026-11-30T13:00:00.000Z", "codex_auth_stale", true));
assert.equal(testRun[0]._global_observer_test, true);
assert.equal(testRun[0].payload.test_mode, true);
assert.equal(memory.get("weekly_docs_review_run_incident_v1").active, false, "test mode never touches production state");
assert.equal(errors.length, errorCount, "falha de revisão é domínio, não node.error");

const dryRun = new Function("msg", "node", "flow", node("weekly_docs_review_dry_run_terminal").func);
const simulatedFailure = {
  payload: { status: "failed", detail: "synthetic bridge unavailable", source: "synthetic" },
  _weekly_docs_test: true,
  _weekly_docs_source: "manual",
};
assert.equal(dryRun(simulatedFailure, runtimeNode, flow), null);
assert.deepEqual(memory.get("weekly_docs_review_last_dry_run_v1"), {
  version: 1,
  simulated: true,
  dispatched: false,
  external_call_sent: false,
  worker_started: false,
  source: "manual",
  status: "failed",
  completed_at: memory.get("weekly_docs_review_last_dry_run_v1").completed_at,
});

const compose = fs.readFileSync(path.join(repoRoot, "docker-compose.yml"), "utf8");
assert.match(compose, /\.\/\.local-state\/docs-review-trigger:\/run\/docs-review-trigger/);
assert.match(compose, /\.\/scripts\/request-weekly-docs-review\.sh:\/opt\/request-weekly-docs-review\.sh:ro/);
assert.match(compose, /WEEKLY_DOCS_REVIEW_SCHEDULE_OWNER=node-red/);
const packageYaml = fs.readFileSync(path.join(repoRoot, "homeassistant", "packages", "weekly_documentation_review.yaml"), "utf8");
assert.match(packageYaml, /weekly_documentation_review_run:/);
assert.doesNotMatch(packageYaml, /solicitar_revisao_documental_manual/);
const dashboard = fs.readFileSync(path.join(repoRoot, "homeassistant", "dashboards", "sistema.yaml"), "utf8");
assert.match(dashboard, /perform_action: input_button\.press/);
assert.match(dashboard, /entity_id: input_button\.weekly_documentation_review_run/);
const dockerfile = fs.readFileSync(path.join(repoRoot, "ia-bridge", "Dockerfile"), "utf8");
assert.match(dockerfile, /docker-ce-cli docker-compose-plugin git make openssh-client python3/);
const entrypoint = fs.readFileSync(path.join(repoRoot, "scripts", "weekly-docs-review-entrypoint.sh"), "utf8");
assert.match(entrypoint, /install -d -m 2770[^\n]*"\$trigger_dir"/);

const triggerFixture = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-docs-trigger-test-"));
const requestScript = path.join(repoRoot, "scripts", "request-weekly-docs-review.sh");
const env = { ...process.env, WEEKLY_DOCS_REVIEW_TRIGGER_DIR: triggerFixture };
const firstRequest = spawnSync(requestScript, ["scheduled"], { encoding: "utf8", env });
assert.equal(firstRequest.status, 0, firstRequest.stderr);
assert.match(firstRequest.stdout, /requested: source=scheduled/);
assert.equal(fs.readFileSync(path.join(triggerFixture, "manual-trigger"), "utf8"), "scheduled\n");
assert.equal(fs.statSync(path.join(triggerFixture, "manual-trigger")).mode & 0o777, 0o660);
const coalescedRequest = spawnSync(requestScript, ["manual"], { encoding: "utf8", env });
assert.equal(coalescedRequest.status, 0, coalescedRequest.stderr);
assert.match(coalescedRequest.stdout, /already pending: source=manual/);
assert.equal(fs.readFileSync(path.join(triggerFixture, "manual-trigger"), "utf8"), "scheduled\n");
const invalidRequest = spawnSync(requestScript, ["invalid"], { encoding: "utf8", env });
assert.equal(invalidRequest.status, 64);
fs.rmSync(triggerFixture, { recursive: true, force: true });

console.log("Weekly documentation review Node-RED flow contracts are valid");
