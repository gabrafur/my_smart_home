import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_POLICY_PATH, SOURCES, collectEvidence, createContext, emptyLedger, evaluate, loadPolicy,
  notificationDigest, openRecommendations, readLedger, reconcile, redact, renderNotification,
  rollbackAction, runReview, updateRecommendation, validatePolicy,
} from "./proactive-maintenance-review.mjs";
import { storageIdentity, storagePeriodKey } from "./host-memory-guardian.mjs";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "proactive-maintenance-review.mjs");
// Host status files must never leak into tests, even when world-readable.
const policy = () => {
  const value = structuredClone(loadPolicy(DEFAULT_POLICY_PATH));
  value.paths.nodered_admin_drift_status = "/nonexistent-review-root/nodered-admin-drift.json";
  return value;
};
const HOUR = 3600000;
const NOW = Date.parse("2026-01-10T12:00:00Z");

const source = (id, data, error = null) => ({ id, origin: "fixture", observed_at: new Date(NOW).toISOString(), age_seconds: 0,
  revision: data ? "r".repeat(16) : null, collection_error: error, data });

const healthy = () => [
  source("host.resources", { disk_used_percent: 40, memory_available_kb: 4e6 }),
  source("host.failed_units", { failed_count: 0, families: {} }),
  source("containers.state", { total: 1, containers: [{ name: "core", state: "running", unhealthy: false, restarting: false, exit_code: null }] }),
  source("backup.git_result", { status: "success", reason: null, request_id: "x", finished_at: null, age_hours: 2 }),
  source("backup.git_history", { failures_7d: 0, reasons: {} }),
  source("updates.workers", { workers: { core: { age_hours: 3, last_run_failed: false } } }),
  source("repo.state", { ahead_of_origin_main: 0, modified: 0, untracked: 0, oldest_change_hours: null, sample_paths: [] }),
  source("logs.sizes", { total_bytes: 10, largest: [] }),
  source("executor.peer_binding", { accepted: true, state: "current", reason: null, recent: true }),
  source("workers.stale_markers", { markers: [] }),
  source("nodered_admin.chain_drift", { state: "aligned", drifted: [], age_hours: 0.5 }),
  source("ai.codex_account", { reason: "codex_usage_available", plan: "pro", usage_allowed: true, limit_reached_type: null, paid_credits_available: false, resets_at: null }),
  source("host.update_protections", { docker_live_restore: true, cgroup_memory_controller: true }),
  source("ai.client_execution_policy", { enabled: true, revoked: false, expires_at: null, expired: false, approval_recorded: true, changed_hours_ago: 50 }),
  source("nodered.admin_chain_pins", { container_matches: true, docker_binary_matches: true, reader_peer_matches: true }),
  source("zigbee.batteries", { levels: [{ name: "botao", percent: 100 }, { name: "controle", percent: null }] }),
  source("ha.unavailable_entities", { total: 3, stale_over_7_days: [] }),
  source("zigbee.devices_offline", { devices: [{ name: "lampada_varanda", mains: true, silent_minutes: 3 }, { name: "controlador_ir", mains: false, silent_minutes: 120 }] }),
  source("docker.update_recovery", { pending: false }),
  source("ci.public", { latest_conclusion: "success", latest_commit: "abc1234", consecutive_failures: 0, failing_since_commit: null, failing_since: null }),
];

const replace = (evidence, id, data, error = null) => (evidence.some((item) => item.id === id)
  ? evidence.map((item) => (item.id === id ? source(id, data, error) : item)) : [...evidence, source(id, data, error)]);

function fixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "proactive-review-"));
  fs.mkdirSync(path.join(root, "state"));
  fs.mkdirSync(path.join(root, "spool"));
  return { root, stateDir: path.join(root, "state"), spool: path.join(root, "spool"), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// Tests never touch the host spool: every policy points at the fixture.
const fixturePolicy = (fixture, change = () => {}) => {
  const value = policy();
  value.notification.spool_dir = fixture.spool;
  value.weekly_digest.enabled = false; // only the weekly digest test turns it on
  change(value);
  return value;
};
const privateNotice = (fixture) => {
  const file = path.join(fixture.spool, "eva_private_maintenance_review.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
};

test("versioned policy is valid and rejects unsafe rotation paths", () => {
  const value = policy();
  assert.equal(value.enabled, true);
  for (const bad of ["/etc/passwd", "../outside.cron.log", ".git-backup.log", "nested/.a.cron.log"]) {
    const changed = structuredClone(value);
    changed.auto_actions.catalog.rotate_worker_log.paths = [bad];
    assert.throws(() => validatePolicy(changed), /invalid_policy/);
  }
  assert.ok(!value.auto_actions.catalog.rotate_worker_log.paths.some((item) => /backup|update/.test(item)),
    "evidence logs of backup and update workers stay outside automatic rotation");
});

test("redaction removes credentials, addresses and opaque material", () => {
  const address = [203, 0, 113, 7].join(".");
  // Assembled at runtime so the fixture itself is not a credential-shaped literal.
  const credentialUrl = ["https://user", "pw@host/x"].join(":");
  const text = redact(`api_token=abc123456 Bearer abcdefghijkl user@example.org ${address} ` +
    `url ${credentialUrl} ${"A".repeat(60)}`);
  for (const leaked of ["abc123456", "abcdefghijkl", "user@example.org", address, "user:pw", "A".repeat(60)]) {
    assert.ok(!text.includes(leaked), leaked);
  }
});

test("every registered source has a unique id and a declared origin", () => {
  assert.equal(new Set(SOURCES.map((item) => item.id)).size, SOURCES.length);
  for (const item of SOURCES) assert.ok(item.origin.length > 5 && typeof item.collect === "function");
});

test("collection errors are explicit and never look like healthy data", () => {
  const value = policy();
  const ctx = createContext({ policy: value, repoRoot: "/nonexistent-review-root", now: NOW,
    run: () => ({ status: 1, stdout: "" }), procRoot: "/nonexistent-proc",
    clientPolicyPath: "/nonexistent-review-root/client-policy.json", metadataReaderPath: "/nonexistent-review-root/reader.py" });
  const evidence = collectEvidence(ctx);
  assert.equal(evidence.length, SOURCES.length);
  for (const item of evidence) {
    if (item.id === "storage.slowness_trend") {
      assert.equal(item.data.gap, "root_media_unknown");
      continue;
    }
    assert.ok(item.collection_error, item.id);
    assert.equal(item.data, null);
    assert.equal(item.revision, null);
  }
  const findings = evaluate(evidence, value);
  assert.deepEqual(findings.map((f) => f.key), ["storage.observation_gap", "review.collection_gaps"]);
});

test("healthy evidence produces no recommendation", () => {
  assert.deepEqual(evaluate(healthy(), policy()), []);
});

test("each finding carries benefit, priority, risk, action and evidence identity", () => {
  let evidence = replace(healthy(), "backup.git_result", { status: "failed", reason: "security_scan_failed", request_id: "r", finished_at: "x", age_hours: 1 });
  evidence = replace(evidence, "host.resources", { disk_used_percent: 91, memory_available_kb: 100 });
  evidence = replace(evidence, "executor.peer_binding", { accepted: false, state: "refused", reason: "live_binary_differs_from_registry", recent: true });
  evidence = replace(evidence, "logs.sizes", { total_bytes: 1, largest: [
    { name: ".vpn-health-publisher.cron.log", bytes: 9e6, regular: true }, { name: ".git-backup.log", bytes: 9e6, regular: true }] });
  const findings = evaluate(evidence, policy());
  assert.deepEqual(findings.map((f) => f.key).sort(), ["backup.git_last_failed", "executor.peer_binding_stale", "host.disk_pressure",
    "host.memory_pressure", "logs.oversized:.git-backup.log", "logs.oversized:.vpn-health-publisher.cron.log"]);
  for (const finding of findings) {
    assert.match(finding.id, /^rec-[a-f0-9]{12}$/);
    assert.ok(["P1", "P2", "P3"].includes(finding.priority));
    assert.ok(finding.benefit && finding.proposed_action && finding.risk);
    assert.ok(finding.evidence.length > 0 && finding.evidence.every((item) => item.revision));
  }
  const byKey = Object.fromEntries(findings.map((f) => [f.key, f]));
  assert.deepEqual(byKey["logs.oversized:.vpn-health-publisher.cron.log"].auto_action, { id: "rotate_worker_log", params: { path: ".vpn-health-publisher.cron.log" } });
  assert.equal(byKey["logs.oversized:.git-backup.log"].auto_action, null, "backup evidence log is recommendation-only");
});

test("live files that no backup covers are reported after three days", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "review-live-"));
  try {
    const source = SOURCES.find((item) => item.id === "backup.git_history");
    const collect = (lines) => {
      fs.writeFileSync(path.join(root, ".git-backup.log"), lines.map((line) => `[${new Date(NOW).toISOString().slice(0, 19)}+00:00] ${line}\n`).join(""));
      return source.collect({ repoRoot: root, policy: policy(), now: NOW });
    };
    const held = "backup kept 2 live file(s) only on this disk oldest_days=4 reason=live_differs";
    const keys = (history) => evaluate(replace(healthy(), "backup.git_history", history), policy()).map((f) => f.key);
    assert.deepEqual(keys(collect(["backup started", held, "backup deferred: x"])), ["backup.live_files_unpublished"]);
    assert.deepEqual(keys(collect(["backup started", held.replace("=4", "=2"), "backup finished: no changes"])), []);
    assert.deepEqual(keys(collect(["backup started", "backup could not retain 1 live file(s) reason=live_retention_failed", "backup finished: x"])),
      ["backup.live_files_unpublished"]);
    assert.deepEqual(keys(collect(["backup started", held, "backup finished: x", "backup started", "backup finished: x"])), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("a one-shot container that exited cleanly is not degraded", () => {
  const evidence = replace(healthy(), "containers.state", { total: 2, containers: [
    { name: "helper", state: "exited", unhealthy: false, restarting: false, exit_code: 0 },
    { name: "worker", state: "exited", unhealthy: false, restarting: false, exit_code: 1 }] });
  const [finding] = evaluate(evidence, policy());
  assert.equal(finding.key, "containers.degraded");
  assert.match(finding.title, /worker/);
  assert.doesNotMatch(finding.title, /helper/);
});

test("ledger deduplicates, reminds, aggravates and resolves", () => {
  const value = policy();
  const ledger = emptyLedger();
  const warn = replace(healthy(), "host.resources", { disk_used_percent: 82, memory_available_kb: 4e6 });
  const high = replace(healthy(), "host.resources", { disk_used_percent: 88, memory_available_kb: 4e6 });
  assert.deepEqual(reconcile(ledger, evaluate(warn, value), warn, value, NOW).map((a) => a.reason), ["new"]);
  assert.deepEqual(reconcile(ledger, evaluate(warn, value), warn, value, NOW + HOUR), [], "repeat is silent");
  const [record] = Object.values(ledger.recommendations);
  assert.equal(record.occurrences, 2);
  assert.deepEqual(reconcile(ledger, evaluate(high, value), high, value, NOW + 2 * HOUR).map((a) => a.reason), ["aggravated"]);
  assert.equal(record.priority, "P1");
  const later = NOW + 2 * HOUR + value.dedupe.remind_after_hours * HOUR;
  assert.deepEqual(reconcile(ledger, evaluate(high, value), high, value, later).map((a) => a.reason), ["reminder"]);
  assert.deepEqual(reconcile(ledger, [], healthy(), value, later + HOUR).map((a) => a.reason), ["resolved"]);
  assert.equal(record.status, "resolved");
  assert.deepEqual(reconcile(ledger, evaluate(warn, value), warn, value, later + 2 * HOUR).map((a) => a.reason), ["reopened"]);
  assert.deepEqual(ledger.events.map((event) => event.type), ["opened", "aggravated", "reminded", "resolved", "reopened"]);
});

test("a finding hidden by a failed source stays open instead of resolving", () => {
  const value = policy();
  const ledger = emptyLedger();
  const failing = replace(healthy(), "backup.git_result", { status: "failed", reason: "x", age_hours: 1 });
  reconcile(ledger, evaluate(failing, value), failing, value, NOW);
  const blind = replace(healthy(), "backup.git_result", null, "EACCES");
  const announcements = reconcile(ledger, evaluate(blind, value), blind, value, NOW + HOUR);
  const backup = Object.values(ledger.recommendations).find((r) => r.key === "backup.git_last_failed");
  assert.equal(backup.status, "open");
  assert.ok(!announcements.some((a) => a.id === backup.id && a.reason === "resolved"));
});

test("dismissed recommendation stays quiet until it expires or worsens", () => {
  const value = policy();
  const ledger = emptyLedger();
  const warn = replace(healthy(), "host.resources", { disk_used_percent: 82, memory_available_kb: 4e6 });
  reconcile(ledger, evaluate(warn, value), warn, value, NOW);
  const [record] = Object.values(ledger.recommendations);
  record.status = "dismissed";
  record.dismissed_until = new Date(NOW + 10 * HOUR).toISOString();
  assert.deepEqual(reconcile(ledger, evaluate(warn, value), warn, value, NOW + HOUR), []);
  assert.equal(record.status, "dismissed");
  assert.equal(openRecommendations(ledger).length, 0);
  const high = replace(healthy(), "host.resources", { disk_used_percent: 90, memory_available_kb: 4e6 });
  assert.deepEqual(reconcile(ledger, evaluate(high, value), high, value, NOW + 2 * HOUR).map((a) => a.reason), ["aggravated"]);
  assert.equal(record.status, "open");
});

test("notification is bounded, redacted and changes only with the open set", () => {
  const value = policy();
  const ledger = emptyLedger();
  const evidence = replace(healthy(), "backup.git_result", { status: "failed", reason: "token=supersecretvalue", age_hours: 1 });
  reconcile(ledger, evaluate(evidence, value), evidence, value, NOW);
  const before = notificationDigest(ledger);
  const rendered = renderNotification(ledger, value, NOW);
  assert.match(rendered.title, /1 recomendação/);
  assert.match(rendered.message, /Benefício:.*\n.*Risco da ação/);
  assert.ok(!rendered.message.includes("supersecretvalue"));
  reconcile(ledger, evaluate(evidence, value), evidence, value, NOW + HOUR);
  assert.equal(notificationDigest(ledger), before);
});

// The remaining tests drive the full run through injected evidence.
import * as review from "./proactive-maintenance-review.mjs";

function patchedRun(fixture, evidence, now, options = {}) {
  const value = options.policy ?? fixturePolicy(fixture);
  const ctx = createContext({ policy: value, repoRoot: fixture.root, now });
  const sources = evidence.map((item) => ({ id: item.id, origin: item.origin, collect: () => {
    if (item.collection_error) throw new Error(item.collection_error);
    return item.data;
  } }));
  return review.runReview({ policy: value, stateDir: fixture.stateDir, now, ctx: { ...ctx, sources }, ...options });
}

test("run persists the ledger, publishes privately once and retries a failed publication", async () => {
  const fixture = fixtureRepo();
  try {
    const sent = [];
    const send = async (servicePath, body) => { sent.push({ servicePath, body }); };
    const failing = replace(healthy(), "backup.git_result", { status: "failed", reason: "validation_failed", age_hours: 1 });
    fs.chmodSync(fixture.spool, 0o500);
    const first = await patchedRun(fixture, failing, NOW, { send });
    assert.equal(first.publication.state, "publication_failed");
    assert.equal(readLedger(fixture.stateDir).notification.pending, true);
    fs.chmodSync(fixture.spool, 0o750);
    const second = await patchedRun(fixture, failing, NOW + HOUR, { send });
    assert.deepEqual([second.publication.state, second.publication.channel], ["published", "private_spool"]);
    assert.equal(second.announcements.length, 0, "no duplicate announcement");
    const notice = privateNotice(fixture);
    assert.deepEqual(Object.keys(notice).sort(), ["created_at", "message", "notification_id", "schema_version", "title"]);
    assert.equal(notice.notification_id, "eva_private_maintenance_review");
    assert.equal(notice.created_at, new Date(NOW + HOUR).toISOString());
    assert.match(notice.message, /validation_failed/);
    assert.equal(fs.statSync(path.join(fixture.spool, "eva_private_maintenance_review.json")).mode & 0o777, 0o640);
    const third = await patchedRun(fixture, failing, NOW + 2 * HOUR, { send });
    assert.equal(third.publication.state, "unchanged");
    assert.equal(privateNotice(fixture).created_at, notice.created_at, "an unchanged set is not republished");
    // A technical finding alone never reaches Home Assistant or a phone.
    assert.deepEqual(sent, []);
    const fourth = await patchedRun(fixture, healthy(), NOW + 3 * HOUR, { send });
    assert.deepEqual(fourth.announcements.map((a) => a.reason), ["resolved"]);
    assert.equal(privateNotice(fixture), null, "recovery withdraws the private notice");
    assert.deepEqual(sent, []);
    assert.deepEqual(fs.readdirSync(fixture.spool), [], "no temporary file is left behind");
    const ledger = readLedger(fixture.stateDir);
    assert.equal(ledger.revision, 4);
    assert.equal(ledger.runs.length, 4);
    assert.equal(ledger.runs.at(-1).channel, "private_spool");
    assert.equal(fs.statSync(path.join(fixture.stateDir, "ledger.json")).mode & 0o777, 0o600);
    assert.ok(!fs.existsSync(path.join(fixture.stateDir, "lock")), "lock released after async run");
  } finally { fs.chmodSync(fixture.spool, 0o750); fixture.cleanup(); }
});

test("owner hears only about overdue priority items or explicit decisions, once, and recovery withdraws it", async () => {
  const fixture = fixtureRepo();
  try {
    const sent = [];
    const send = async (servicePath, body) => { sent.push({ servicePath, body }); };
    const failing = replace(healthy(), "backup.git_result", { status: "failed", reason: "validation_failed", age_hours: 1 });
    const first = await patchedRun(fixture, failing, NOW, { send });
    assert.equal(first.open[0].priority, "P1");
    assert.equal(first.owner_escalation.state, "unchanged");
    await patchedRun(fixture, failing, NOW + 23 * HOUR, { send });
    assert.deepEqual(sent, [], "inside the allowed time the item stays private");

    const overdue = await patchedRun(fixture, failing, NOW + 25 * HOUR, { send });
    assert.deepEqual([overdue.owner_escalation.state, overdue.owner_escalation.items], ["published", 1]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].servicePath, "/api/services/persistent_notification/create");
    assert.equal(sent[0].body.notification_id, "maintenance_owner_attention");
    assert.match(sent[0].body.message, /Sem solução há 25 h/);
    await patchedRun(fixture, failing, NOW + 30 * HOUR, { send });
    assert.equal(sent.length, 1, "the same escalated set is not repeated");
    assert.ok(readLedger(fixture.stateDir).events.some((event) => event.type === "escalated_to_owner"));

    const recovered = await patchedRun(fixture, healthy(), NOW + 31 * HOUR, { send });
    assert.equal(recovered.owner_escalation.state, "withdrawn");
    assert.equal(sent.at(-1).servicePath, "/api/services/persistent_notification/dismiss");
    assert.equal(sent.at(-1).body.notification_id, "maintenance_owner_attention");

    // A lower priority item reaches the owner only through an explicit request.
    const grown = replace(healthy(), "logs.sizes", { total_bytes: 9e6, largest: [{ path: ".kia-uvo-promotion.cron.log", bytes: 9e6 }] });
    const lower = await patchedRun(fixture, grown, NOW + 40 * HOUR, { send });
    const id = lower.open[0].id;
    assert.notEqual(lower.open[0].priority, "P1");
    await patchedRun(fixture, grown, NOW + 400 * HOUR, { send });
    assert.equal(sent.length, 2, "an old low priority item alone is not escalated");
    const marked = updateRecommendation({ stateDir: fixture.stateDir, policy: fixturePolicy(fixture), id, status: "open",
      ownerDecision: true, note: "apagar ou manter o histórico?", now: NOW + 401 * HOUR });
    assert.equal(marked.owner_decision_required, true);
    const decided = await patchedRun(fixture, grown, NOW + 402 * HOUR, { send });
    assert.equal(decided.owner_escalation.state, "published");
    assert.match(sent.at(-1).body.message, /Decisão necessária: apagar ou manter o histórico\?/);

    const failingSend = async () => { throw new Error("home_assistant_api_503"); };
    const off = fixturePolicy(fixture, (value) => { value.owner_escalation.enabled = false; });
    const disabled = await patchedRun(fixture, grown, NOW + 403 * HOUR, { send: failingSend, policy: off });
    assert.equal(disabled.owner_escalation.state, "publication_failed");
    assert.equal(readLedger(fixture.stateDir).escalation.pending, true);
    const retried = await patchedRun(fixture, grown, NOW + 404 * HOUR, { send, policy: off });
    assert.equal(retried.owner_escalation.state, "withdrawn", "disabling escalation withdraws the owner notice");
  } finally { fixture.cleanup(); }
});

test("partial Zigbee recovery updates the same owner notice once, independent of ordering and age", async () => {
  const fixture = fixtureRepo();
  try {
    const sent = [];
    const send = async (path, body) => sent.push({ path, body });
    const run = (hour, names) => patchedRun(fixture, replace(healthy(), "zigbee.devices_offline", {
      devices: names.map(name => ({ name, mains: true, silent_minutes: 60 + hour * 60 })),
    }), NOW + hour * HOUR, { send });
    await run(0, ["first", "second"]);
    await run(25, ["first", "second"]);
    await run(26, ["second", "first"]);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.title, /1 item precisa /);
    assert.match(sent[0].body.message, /first/);
    await run(27, ["second"]);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].body.notification_id, sent[0].body.notification_id);
    assert.doesNotMatch(sent[1].body.message, /first/);
    assert.match(sent[1].body.message, /second/);
    await run(28, []);
    assert.equal(sent[2].path, "/api/services/persistent_notification/dismiss");
  } finally { fixture.cleanup(); }
});

test("policy keeps the private notice out of Home Assistant by construction", () => {
  const bad = (change) => { const value = policy(); change(value); assert.throws(() => validatePolicy(value)); };
  bad((value) => { value.notification.notification_id = "proactive_maintenance_review"; });
  bad((value) => { value.notification.spool_dir = "relative/spool"; });
  bad((value) => { value.notification.channel = "mobile_push"; });
  bad((value) => { value.owner_escalation.notification_id = "eva_private_owner"; });
  bad((value) => { value.owner_escalation.priorities = ["P0"]; });
  bad((value) => { delete value.owner_escalation; });
  const legacy = policy();
  legacy.notification.channel = "home_assistant";
  legacy.notification.notification_id = "proactive_maintenance_review";
  assert.doesNotThrow(() => validatePolicy(legacy));
});

test("revocation marker and disabled policy stop the review without effects", async () => {
  const fixture = fixtureRepo();
  try {
    fs.writeFileSync(path.join(fixture.stateDir, "disabled"), "");
    assert.deepEqual(await patchedRun(fixture, healthy(), NOW), { state: "disabled", reason: "revocation_marker_present" });
    fs.unlinkSync(path.join(fixture.stateDir, "disabled"));
    const off = policy();
    off.enabled = false;
    assert.equal((await patchedRun(fixture, healthy(), NOW, { policy: off })).reason, "policy_disabled");
    assert.ok(!fs.existsSync(path.join(fixture.stateDir, "ledger.json")));
  } finally { fixture.cleanup(); }
});

test("a live lock owner makes a concurrent run report busy and a dead owner is reclaimed", async () => {
  const fixture = fixtureRepo();
  try {
    fs.writeFileSync(path.join(fixture.stateDir, "lock"), String(process.pid));
    await assert.rejects(async () => patchedRun(fixture, healthy(), NOW, { publishNotification: false }), /review_busy/);
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
    fs.writeFileSync(path.join(fixture.stateDir, "lock"), dead);
    assert.equal((await patchedRun(fixture, healthy(), NOW, { publishNotification: false })).state, "completed");
  } finally { fixture.cleanup(); }
});

test("acknowledgement links a task, is CAS protected and survives the next run", async () => {
  const fixture = fixtureRepo();
  try {
    const failing = replace(healthy(), "backup.git_result", { status: "failed", reason: "validation_failed", age_hours: 1 });
    const first = await patchedRun(fixture, failing, NOW, { publishNotification: false });
    const id = first.open[0].id;
    assert.throws(() => updateRecommendation({ stateDir: fixture.stateDir, policy: policy(), id, status: "acknowledged", expectedRevision: 99 }), /ledger_revision_changed/);
    assert.throws(() => updateRecommendation({ stateDir: fixture.stateDir, policy: policy(), id, status: "acknowledged", taskRef: "bad ref!" }), /task_ref_invalid/);
    const ack = updateRecommendation({ stateDir: fixture.stateDir, policy: policy(), id, status: "acknowledged", taskRef: "task-0123abcd", expectedRevision: 1, now: NOW });
    assert.equal(ack.ledger_revision, 2);
    const second = await patchedRun(fixture, failing, NOW + HOUR, { publishNotification: false });
    assert.deepEqual(second.open.map((r) => [r.status]), [["acknowledged"]]);
    assert.equal(readLedger(fixture.stateDir).recommendations[id].task_ref, "task-0123abcd");
    assert.equal(second.announcements.length, 0);
  } finally { fixture.cleanup(); }
});

test("catalogued log rotation applies within limits, verifies and rolls back", async () => {
  const fixture = fixtureRepo();
  try {
    const value = policy();
    const rotate = value.auto_actions.catalog.rotate_worker_log;
    Object.assign(rotate, { min_bytes: 4096, keep_bytes: 1024, max_per_run: 1 });
    value.thresholds.log_warn_bytes = 4096;
    const names = [".vpn-health-publisher.cron.log", ".codex-remote-health.cron.log"];
    const original = Array.from({ length: 400 }, (_, index) => `line ${index} ${"x".repeat(20)}`).join("\n") + "\n";
    for (const name of names) fs.writeFileSync(path.join(fixture.root, name), original);
    const evidence = () => replace(healthy(), "logs.sizes", { total_bytes: 1, largest: names.map((name) =>
      ({ name, bytes: fs.statSync(path.join(fixture.root, name)).size, regular: true })) });
    const first = await patchedRun(fixture, evidence(), NOW, { policy: value, publishNotification: false });
    assert.deepEqual(first.actions.map((a) => a.state), ["applied_verified", "refused"]);
    assert.equal(first.actions[1].reason, "run_limit");
    const rotated = fs.readFileSync(path.join(fixture.root, names[0]), "utf8");
    assert.ok(rotated.length <= 1024 && original.endsWith(rotated) && rotated.startsWith("line "));
    assert.equal(fs.readFileSync(path.join(fixture.root, names[1]), "utf8"), original);
    fs.appendFileSync(path.join(fixture.root, names[0]), "new line after rotation\n");
    const undone = rollbackAction({ stateDir: fixture.stateDir, policy: value, actionId: first.actions[0].action_id,
      ctx: createContext({ policy: value, repoRoot: fixture.root, now: NOW }) });
    assert.equal(undone.state, "rolled_back");
    assert.equal(fs.readFileSync(path.join(fixture.root, names[0]), "utf8"), `${original}new line after rotation\n`);
    assert.throws(() => rollbackAction({ stateDir: fixture.stateDir, policy: value, actionId: first.actions[0].action_id }), /action_not_reversible/);
  } finally { fixture.cleanup(); }
});

test("rotation refuses symlinks, unknown disk state and paths outside the catalog", async () => {
  const fixture = fixtureRepo();
  try {
    const value = policy();
    Object.assign(value.auto_actions.catalog.rotate_worker_log, { min_bytes: 16, keep_bytes: 8 });
    value.thresholds.log_warn_bytes = 16;
    const name = ".vpn-health-publisher.cron.log";
    fs.writeFileSync(path.join(fixture.root, "real.log"), "x".repeat(64));
    fs.symlinkSync(path.join(fixture.root, "real.log"), path.join(fixture.root, name));
    const logs = { total_bytes: 1, largest: [{ name, bytes: 64, regular: true }] };
    const linked = await patchedRun(fixture, replace(healthy(), "logs.sizes", logs), NOW, { policy: value, publishNotification: false });
    assert.deepEqual(linked.actions.map((a) => [a.state, a.reason]), [["refused", "not_a_plain_file"]]);
    const blind = replace(replace(healthy(), "logs.sizes", logs), "host.resources", null, "EIO");
    const unknown = await patchedRun(fixture, blind, NOW + HOUR, { policy: value, publishNotification: false });
    assert.deepEqual(unknown.actions.map((a) => a.reason), ["disk_state_unknown"]);
    assert.equal(fs.readFileSync(path.join(fixture.root, "real.log"), "utf8"), "x".repeat(64));
  } finally { fixture.cleanup(); }
});

test("CLI lists sources and reports an unknown source as an error", () => {
  const listed = spawnSync(process.execPath, [script, "sources", "--json"], { encoding: "utf8" });
  assert.equal(listed.status, 0);
  assert.equal(JSON.parse(listed.stdout).length, SOURCES.length);
  const unknown = spawnSync(process.execPath, [script, "evidence", "not.registered"], { encoding: "utf8" });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /source_not_registered/);
});

test("stale marker source sees per-kind in-flight markers, not only the generic one", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "review-markers-"));
  try {
    const dir = path.join(root, "homeassistant", ".storage-maintenance-trigger");
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(root, "homeassistant", ".other-trigger"));
    const old = new Date(NOW - 3 * 3600 * 1000);
    for (const name of ["build-cache-processing", "processing", "manual-trigger", ".processor.lock"]) {
      fs.writeFileSync(path.join(dir, name), "");
      fs.utimesSync(path.join(dir, name), old, old);
    }
    const source = SOURCES.find((item) => item.id === "workers.stale_markers");
    const { markers } = source.collect(createContext({ policy: loadPolicy(DEFAULT_POLICY_PATH), repoRoot: root, now: NOW }));
    assert.deepEqual(markers, [
      { trigger: ".storage-maintenance-trigger/build-cache-processing", age_minutes: 180 },
      { trigger: ".storage-maintenance-trigger", age_minutes: 180 },
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("node-red administration chain drift is announced before a deploy needs it", () => {
  let findings = evaluate(replace(healthy(), "nodered_admin.chain_drift",
    { state: "drift", drifted: ["ledger:task:drift"], age_hours: 0.2 }), policy());
  assert.deepEqual(findings.map((f) => [f.key, f.priority]), [["nodered_admin.chain_drift", "P2"]]);
  assert.match(findings[0].title, /ledger:task:drift/);
  findings = evaluate(replace(healthy(), "nodered_admin.chain_drift", { state: "aligned", drifted: [], age_hours: 7 }), policy());
  assert.deepEqual(findings.map((f) => [f.key, f.priority]), [["nodered_admin.chain_drift", "P3"]]);
});

test("chain drift source names every drifted check, including session cleanup pins", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chain-drift-"));
  const file = path.join(dir, "status.json");
  fs.writeFileSync(file, JSON.stringify({ state: "drift", checks: {
    container: { backend_address: "aligned" }, guard_pins: "aligned",
    ledger_schemas: { task: { state: "aligned" } },
    session_cleanup_pins: "drift", unrevoked_own_sessions: { count: 0, state: "aligned" } } }));
  const value = policy();
  value.paths.nodered_admin_drift_status = file;
  const source = SOURCES.find((item) => item.id === "nodered_admin.chain_drift");
  const data = source.collect(createContext({ policy: value }));
  assert.deepEqual(data.drifted, ["session_cleanup_pins:drift"]);
  const [finding] = evaluate(replace(healthy(), "nodered_admin.chain_drift", data), value);
  assert.match(finding.title, /session_cleanup_pins:drift/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Codex usage follows the installed broker even when cron has a different home", () => {
  const source = SOURCES.find((item) => item.id === "ai.codex_account");
  const calls = [];
  let result = { status: 0, stdout: JSON.stringify({ source: "fixed_codex_account_status_broker",
    state: "observed", reason: "codex_usage_available", usage_allowed: true, privateField: "ignored" }) };
  const context = (accountServiceInstalled) => createContext({
    policy: policy(), accountServiceInstalled, repoRoot: "/fixture", home: "/different",
    run(...args) { calls.push(args); return result; },
  });
  const data = source.collect(context(true));
  assert.equal(data.usage_allowed, true);
  assert.equal(Object.hasOwn(data, "privateField"), false);
  assert.deepEqual(calls[0].slice(0, 2), ["/usr/bin/sudo",
    ["-n", "-u", "raspberry-mcp", "--", "/usr/bin/nc", "-N", "-w", "10", "-U", "/run/raspberry-mcp/codex-account.sock"]]);
  assert.equal(calls[0][2].input, '{"name":"codex_account_status"}\n');
  source.collect(context(false));
  assert.deepEqual(calls[1].slice(0, 2), [process.execPath, ["/fixture/scripts/raspberry-mcp/codex-account-status/broker.cjs"]]);
  result = { status: 1, stdout: "" };
  assert.throws(() => source.collect(context(true)), /codex_account_probe_failed/);
  result = { status: 0, stdout: '{"state":"observed"}' };
  assert.throws(() => source.collect(context(true)), /codex_account_response_invalid/);
  assert.equal(calls.length, 4);
});

test("exhausted ChatGPT/Codex usage is a clear P1 finding with the reset time", () => {
  const evidence = replace(healthy(), "ai.codex_account", { reason: "codex_usage_limit_reached", plan: "prolite", usage_allowed: false,
    limit_reached_type: "rate_limit_reached", paid_credits_available: false, resets_at: "2026-11-21T12:06:20.000Z" });
  const [finding] = evaluate(evidence, policy());
  assert.equal(finding.key, "ai.codex_usage_unavailable");
  assert.equal(finding.priority, "P1");
  assert.match(finding.title, /Créditos do ChatGPT\/Codex esgotados até 21\/11\/2026, 09:06/);
  assert.match(finding.proposed_action, /tarefas Codex/);
  // An unreadable account is a collection gap, never a credits claim.
  assert.deepEqual(evaluate(replace(healthy(), "ai.codex_account", null, "codex_app_server_unreachable"), policy()).map((f) => f.key), ["review.collection_gaps"]);
});

test("a blocked update names the safety gate instead of a stale backup reason", () => {
  const evidence = replace(healthy(), "updates.workers", { workers: { core: { age_hours: 1, last_run_failed: true, last_reason: "unsupported_icloud_core_version" } } });
  const [finding] = evaluate(evidence, policy());
  assert.equal(finding.key, "updates.workers_failed");
  assert.match(finding.title, /core \(unsupported_icloud_core_version\)/);
  assert.match(finding.proposed_action, /trava de segurança/);
});

test("missing update protections are named with the concrete fix", () => {
  const findings = evaluate(replace(healthy(), "host.update_protections", { docker_live_restore: false, cgroup_memory_controller: false }), policy());
  assert.deepEqual(findings.map((f) => [f.key, f.priority]), [["host.docker_live_restore_off", "P1"], ["host.cgroup_memory_disabled", "P3"]]);
  assert.match(findings[0].proposed_action, /install-docker-live-restore\.sh/);
  assert.match(findings[1].proposed_action, /reboot autorizado/);
  assert.deepEqual(evaluate(replace(healthy(), "host.update_protections", null, "docker_live_restore_unreadable"), policy()).map((f) => f.key), ["review.collection_gaps"]);
});

test("update protections source reads docker info and the cgroup root controllers", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "protections-"));
  const controllers = path.join(dir, "cgroup.controllers");
  fs.writeFileSync(controllers, "cpuset cpu io pids\n");
  const run = (command, args) => ({ status: 0, stdout: command === "docker" && args[0] === "info" ? "true\n" : "", stderr: "" });
  const source = SOURCES.find((item) => item.id === "host.update_protections");
  const ctx = createContext({ policy: policy(), run, cgroupControllersPath: controllers });
  assert.deepEqual(source.collect(ctx), { docker_live_restore: true, cgroup_memory_controller: false });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an inactive client execution policy is a P1 that names why", () => {
  const revoked = evaluate(replace(healthy(), "ai.client_execution_policy",
    { enabled: true, revoked: true, expires_at: null, expired: false, approval_recorded: true, changed_hours_ago: 1 }), policy());
  assert.deepEqual(revoked.map((f) => [f.key, f.priority]), [["ai.client_execution_policy_inactive", "P1"]]);
  assert.match(revoked[0].title, /revogada/);
  const expired = evaluate(replace(healthy(), "ai.client_execution_policy",
    { enabled: false, revoked: false, expires_at: "2026-11-01T00:00:00.000Z", expired: true, approval_recorded: false, changed_hours_ago: 1 }), policy());
  assert.match(expired[0].title, /desativada, vencida, sem aprovação registrada/);
  assert.deepEqual(evaluate(replace(healthy(), "ai.client_execution_policy", null, "client_policy_unreadable"), policy()).map((f) => f.key), ["review.collection_gaps"]);
});

test("client policy source keeps only state fields and treats a missing revoked flag as revoked", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "client-policy-"));
  const file = path.join(dir, "client-policy.json");
  fs.writeFileSync(file, JSON.stringify({ enabled: true, revoked: false, expires_at: null, approval_sha256: "a".repeat(64),
    allowed_tools: ["PRIVATE_SENTINEL"], identity_recipe: { private_field: "PRIVATE_SENTINEL" } }));
  const source = SOURCES.find((item) => item.id === "ai.client_execution_policy");
  const ctx = createContext({ policy: policy(), clientPolicyPath: file, now: Date.now() });
  const data = source.collect(ctx);
  assert.deepEqual({ ...data, changed_hours_ago: 0 }, { enabled: true, revoked: false, expires_at: null, expired: false, approval_recorded: true, changed_hours_ago: 0 });
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_SENTINEL/);
  fs.writeFileSync(file, JSON.stringify({ enabled: true, expires_at: 1, approval_sha256: "x" }));
  assert.deepEqual([source.collect(ctx).revoked, source.collect(ctx).expired, source.collect(ctx).approval_recorded], [true, true, false]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("silent Zigbee devices are named: mains routers P1, battery devices only after 36 h", () => {
  const silent = evaluate(replace(healthy(), "zigbee.devices_offline", { devices: [
    { name: "lampada_varanda", mains: true, silent_minutes: 90 },
    { name: "controlador_ir", mains: false, silent_minutes: 2868 }] }), policy());
  assert.deepEqual(silent.map((f) => [f.key, f.priority]), [["zigbee.devices_offline", "P1"]]);
  assert.match(silent[0].title, /lampada_varanda \(rede elétrica, 1\.5 h sem contato\); controlador_ir \(bateria, 47\.8 h sem contato\)/);
  const battery = evaluate(replace(healthy(), "zigbee.devices_offline", { devices: [{ name: "controlador_ir", mains: false, silent_minutes: 2868 }] }), policy());
  assert.deepEqual(battery.map((f) => f.priority), ["P2"]);
  // The Node-RED per-device recovery exists; the finding must not claim otherwise.
  assert.match(silent[0].benefit, /Node-RED já tenta recuperar cada módulo/);
  assert.doesNotMatch(`${silent[0].benefit} ${silent[0].proposed_action}`, /só cobre o coordenador/);
});

test("a low Zigbee battery is a P2 naming device and level", () => {
  const found = evaluate(replace(healthy(), "zigbee.batteries", { levels: [{ name: "botao_portao", percent: 15 }, { name: "ir", percent: 80 }, { name: "x", percent: null }] }), policy());
  assert.deepEqual(found.map((f) => [f.key, f.priority]), [["zigbee.batteries_low", "P2"]]);
  assert.match(found[0].title, /botao_portao \(15%\)/);
  assert.doesNotMatch(found[0].title, /ir \(/);
});

test("battery source reads only device names and levels", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "batt-"));
  fs.mkdirSync(path.join(dir, "zigbee2mqtt"));
  fs.writeFileSync(path.join(dir, "zigbee2mqtt/configuration.yaml"), "network_key: PRIVATE_SENTINEL\ndevices:\n  '0x1':\n    friendly_name: botao_x\n");
  const seen = [];
  const run = (command, args) => { seen.push(args[2]); return { status: 0, stdout: "sensor.botao_x_battery|17\nsensor.botao_x_battery|bad\n" }; };
  const source = SOURCES.find((item) => item.id === "zigbee.batteries");
  const data = source.collect(createContext({ policy: policy(), repoRoot: dir, now: 1, run }));
  assert.deepEqual(data, { levels: [{ name: "botao_x", percent: 17 }, { name: "botao_x", percent: null }] });
  assert.match(seen[0], /'sensor\.botao_x_battery'/);
  assert.doesNotMatch(JSON.stringify([data, seen]), /PRIVATE_SENTINEL/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("drifted Node-RED administration pins are a P1 that names what changed", () => {
  const both = evaluate(replace(healthy(), "nodered.admin_chain_pins", { container_matches: false, docker_binary_matches: false }), policy());
  assert.deepEqual(both.map((f) => [f.key, f.priority]), [["nodered.admin_chain_pins_drift", "P1"]]);
  assert.match(both[0].title, /recriado e o binário do Docker mudou/);
  const docker = evaluate(replace(healthy(), "nodered.admin_chain_pins", { container_matches: true, docker_binary_matches: false }), policy());
  assert.match(docker[0].title, /binário do Docker mudou/);
  assert.doesNotMatch(docker[0].title, /recriado/);
});

test("a stale reader return peer is a P2 of its own", () => {
  const found = evaluate(replace(healthy(), "nodered.admin_chain_pins", { container_matches: true, docker_binary_matches: true, reader_peer_matches: false }), policy());
  assert.deepEqual(found.map((f) => [f.key, f.priority]), [["nodered.reader_peer_drift", "P2"]]);
});

test("admin chain pin source compares digests and exports only booleans", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pins-"));
  const id = "a".repeat(64);
  const binary = path.join(dir, "docker");
  fs.writeFileSync(binary, "PRIVATE_SENTINEL-binary");
  const digest = crypto.createHash("sha256").update("PRIVATE_SENTINEL-binary").digest("hex");
  const reader = path.join(dir, "reader.py");
  fs.writeFileSync(reader, `CONTAINER_ID='${id}'\nDOCKER_SHA='${digest}'\n`);
  const source = SOURCES.find((item) => item.id === "nodered.admin_chain_pins");
  const ctx = (live) => createContext({ policy: policy(), now: 1, metadataReaderPath: reader, dockerBinaryPath: binary,
    run: (command, args) => ({ status: 0, stdout: command === "systemctl" ? "127.0.0.0/8 192.0.2.9/32 ::1/128\n"
      : args[2].includes("IPAddress") ? "192.0.2.9\n" : `${live}\n` }) });
  assert.deepEqual(source.collect(ctx(id)), { container_matches: true, docker_binary_matches: true, reader_peer_matches: true });
  assert.deepEqual(source.collect(ctx("b".repeat(64))), { container_matches: false, docker_binary_matches: true, reader_peer_matches: true });
  fs.writeFileSync(reader, "nothing here\n");
  assert.throws(() => source.collect(ctx(id)), /reader_pins_not_found/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("long-unavailable entities are grouped into one P3", () => {
  const found = evaluate(replace(healthy(), "ha.unavailable_entities", { total: 5, stale_over_7_days: [
    { entity_id: "sensor.kws_306wf_t1_total_power", days: 18 }, { entity_id: "sensor.kws_306wf_t1_total_energy", days: 18 },
    { entity_id: "sensor.iphone_de_valeria_steps", days: 9 }] }), policy());
  assert.deepEqual(found.map((f) => [f.key, f.priority]), [["ha.unavailable_entities_stale", "P3"]]);
  assert.match(found[0].title, /3 entidade\(s\).*kws_306wf \(2\)/);
  assert.match(found[0].proposed_action, /kws_306wf_t1_total_power \(18 dias\)/);
});

test("unavailable entities source reads only ids and ages from the database", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unavail-"));
  const calls = [];
  const run = (command, args) => { calls.push([command, args[0]]); return { status: 0, stdout: "sensor.a_b|1000\nbad line\nlight.x|86401000\n" }; };
  const source = SOURCES.find((item) => item.id === "ha.unavailable_entities");
  const data = source.collect(createContext({ policy: policy(), repoRoot: dir, now: 10 * 86400000 + 1000, run }));
  assert.deepEqual(calls, [["sqlite3", "-readonly"]]);
  assert.deepEqual(data, { total: 2, stale_over_7_days: [{ entity_id: "sensor.a_b", days: 9 }] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("zigbee source reads names and ages only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zigbee-"));
  fs.mkdirSync(path.join(dir, "zigbee2mqtt"));
  fs.writeFileSync(path.join(dir, "zigbee2mqtt/database.db"), [
    { type: "Coordinator", ieeeAddr: "0x1" },
    { type: "Router", ieeeAddr: "0xa4c1389faad9e004", powerSource: "Mains (single phase)", lastSeen: 1000000 - 120000 },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "zigbee2mqtt/configuration.yaml"), "network_key: PRIVATE_SENTINEL\ndevices:\n  '0xa4c1389faad9e004':\n    friendly_name: refletores_jardim\n");
  const source = SOURCES.find((item) => item.id === "zigbee.devices_offline");
  const data = source.collect(createContext({ policy: policy(), repoRoot: dir, now: 1000000 }));
  assert.deepEqual(data, { devices: [{ name: "refletores_jardim", mains: true, silent_minutes: 2 }] });
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_SENTINEL|0xa4c1/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("maintenance honors the lighting episode without hiding other outages or a later failure", async () => {
  const fixture = fixtureRepo();
  try {
    const base = path.join(fixture.root, "zigbee2mqtt");
    const context = path.join(fixture.root, "nodered/context/ce258dec9814b96b/flow.json");
    fs.mkdirSync(base);
    fs.mkdirSync(path.dirname(context), { recursive: true });
    const devices = ["lamp", "other"].map((name, i) => ({
      type: "Router", ieeeAddr: "0x" + String(i + 1).padStart(16, "0"), powerSource: "Mains", lastSeen: NOW - HOUR,
    }));
    const configure = other => fs.writeFileSync(path.join(base, "configuration.yaml"), devices.map((row, i) =>
      "  '" + row.ieeeAddr + "':\n    friendly_name: " + (i ? other : "lamp")).join("\n"));
    configure("other");
    const snapshot = { state: "out_of_service", entered_at: NOW, returned_at: null, episode_id: "PRIVATE_SENTINEL_lamp" };
    const write = (row) => fs.writeFileSync(context, JSON.stringify({
      external_service_v1: { version: 1, devices: { lamp: row } },
      external_service_v1__test: { version: 1, devices: { other: { ...snapshot, episode_id: "test_other" } } },
    }));
    const sent = [];
    const source = SOURCES.find(item => item.id === "zigbee.devices_offline");
    const collect = (hour) => {
      fs.writeFileSync(path.join(base, "database.db"), devices.map(row => JSON.stringify(row)).join("\n"));
      const data = source.collect(createContext({ policy: policy(), repoRoot: fixture.root, now: NOW + hour * HOUR }));
      assert.doesNotMatch(JSON.stringify(data), /PRIVATE_SENTINEL|0x0000/);
      return data;
    };
    const run = hour => patchedRun(fixture, replace(healthy(), source.id, collect(hour)), NOW + hour * HOUR,
      { send: async (path, body) => sent.push({ path, body }) });
    await run(0);
    await run(25);
    assert.match(sent[0].body.message, /lamp/);
    write(snapshot);
    configure("lamp desk");
    assert.deepEqual(evaluate(replace(healthy(), source.id, collect(26)), policy())[0].detail.offline_devices, ["lamp desk"]);
    configure("lamp");
    assert.ok(collect(26).devices.every(row => !row.out_of_service));
    configure("other");
    await run(26);
    assert.match(sent[1].body.message, /other/);
    assert.doesNotMatch(sent[1].body.message, /lamp/);
    devices[1].lastSeen = NOW + 27 * HOUR;
    await run(27);
    await run(27.5);
    assert.equal(sent.length, 3);
    assert.equal(sent[2].path, "/api/services/persistent_notification/dismiss");
    assert.equal(sent[2].body.notification_id, sent[0].body.notification_id);
    for (const row of [{ ...snapshot, returned_at: NOW }, { ...snapshot, state: "active" },
      { ...snapshot, entered_at: NOW + 29 * HOUR }, { ...snapshot, episode_id: "wrong_target" }]) {
      write(row);
      assert.equal(collect(28).devices[0].out_of_service, undefined);
    }
    fs.writeFileSync(context, "{PRIVATE_SENTINEL");
    assert.equal(collect(28).devices[0].out_of_service, undefined);
    write(snapshot);
    devices[0].lastSeen = NOW + 28 * HOUR;
    devices[1].lastSeen = NOW + 30 * HOUR;
    const later = evaluate(replace(healthy(), source.id, collect(30)), policy());
    assert.deepEqual(later[0].detail.offline_devices, ["lamp"]);
  } finally { fixture.cleanup(); }
});

test("a pending Docker update recovery record is a P2 that names the service", () => {
  const pending = evaluate(replace(healthy(), "docker.update_recovery",
    { pending: true, status: "failed", failed_service: "appdaemon", age_hours: 6.5 }), policy());
  assert.deepEqual(pending.map((f) => [f.key, f.priority]), [["docker.update_recovery_pending", "P2"]]);
  assert.match(pending[0].title, /appdaemon.*6\.5 h/);
});

test("recovery source reports only state and ignores a missing file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recovery-"));
  const source = SOURCES.find((item) => item.id === "docker.update_recovery");
  const ctx = createContext({ policy: policy(), repoRoot: dir, now: Date.now() });
  assert.throws(() => source.collect(ctx));
  fs.mkdirSync(path.join(dir, ".local-secrets"));
  assert.deepEqual(source.collect(ctx), { pending: false });
  fs.writeFileSync(path.join(dir, ".local-secrets", "docker-update-recovery.json"),
    JSON.stringify({ status: "failed", failed_service: "appdaemon", previous_compose: "PRIVATE_SENTINEL" }));
  const data = source.collect(ctx);
  assert.deepEqual({ ...data, age_hours: 0 }, { pending: true, status: "failed", failed_service: "appdaemon", age_hours: 0 });
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_SENTINEL/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a red public CI on main is a P1 that names the first failing commit", () => {
  const findings = evaluate(replace(healthy(), "ci.public", { latest_conclusion: "failure", latest_commit: "965a33f",
    consecutive_failures: 7, failing_since_commit: "1a7c600", failing_since: "2026-11-17T01:08:19Z" }), policy());
  assert.deepEqual(findings.map((f) => [f.key, f.priority, f.bucket]), [["ci.public_red", "P1", "1a7c600"]]);
  assert.match(findings[0].title, /desde 1a7c600 \(16\/11\/2026, 22:08, 7 execução/);
  assert.deepEqual(evaluate(replace(healthy(), "ci.public", null, "command_exit_1"), policy()).map((f) => f.key), ["review.collection_gaps"]);
});

test("ci source counts consecutive failures of the public validation only", () => {
  const runs = [
    { status: "in_progress", conclusion: "", headSha: "f".repeat(40), createdAt: "2026-11-17T13:00:00Z", workflowName: "public-validation" },
    { status: "completed", conclusion: "failure", headSha: "9".repeat(40), createdAt: "2026-11-17T12:33:00Z", workflowName: "public-validation" },
    { status: "completed", conclusion: "success", headSha: "8".repeat(40), createdAt: "2026-11-17T12:00:00Z", workflowName: "dependabot" },
    { status: "completed", conclusion: "failure", headSha: "1".repeat(40), createdAt: "2026-11-17T01:08:00Z", workflowName: "public-validation" },
    { status: "completed", conclusion: "success", headSha: "a".repeat(40), createdAt: "2026-11-17T00:46:00Z", workflowName: "public-validation" },
  ];
  const run = (command) => ({ status: 0, stdout: command === "gh" ? JSON.stringify(runs) : "", stderr: "" });
  const source = SOURCES.find((item) => item.id === "ci.public");
  assert.deepEqual(source.collect(createContext({ policy: policy(), run })), { latest_conclusion: "failure", latest_commit: "9999999",
    consecutive_failures: 2, failing_since_commit: "1111111", failing_since: "2026-11-17T01:08:00Z" });
});

test("hardware source reads power data, the volt alarm and only recent kernel counts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hw-"));
  const power = path.join(dir, "proc/device-tree/chosen/power");
  fs.mkdirSync(power, { recursive: true });
  const u32 = (value) => { const buffer = Buffer.alloc(4); buffer.writeUInt32BE(value); return buffer; };
  fs.writeFileSync(path.join(power, "max_current"), u32(900));
  fs.writeFileSync(path.join(power, "usb_max_current_enable"), u32(0));
  for (const [entry, name] of [["hwmon0", "cpu_thermal"], ["hwmon3", "rpi_volt"]]) {
    fs.mkdirSync(path.join(dir, "sys/class/hwmon", entry), { recursive: true });
    fs.writeFileSync(path.join(dir, "sys/class/hwmon", entry, "name"), `${name}\n`);
  }
  fs.writeFileSync(path.join(dir, "sys/class/hwmon/hwmon3/in0_lcrit_alarm"), "1\n");
  const at = (hours) => new Date(NOW - hours * HOUR).toISOString().replace(/\.(\d{3})Z$/, ",$1000+00:00");
  const dmesg = [
    `${at(1)} hwmon hwmon3: Undervoltage detected!`,
    `${at(2)} blk_update_request: I/O error, dev sda, sector 42 PRIVATE_SENTINEL`,
    `${at(3)} usb 1-1: reset high-speed USB device number 2 using xhci-hcd`,
    `${at(30)} mmc0: timeout waiting for hardware interrupt`,
    "not a timestamped line",
  ].join("\n");
  const source = SOURCES.find((item) => item.id === "host.hardware");
  const data = source.collect(createContext({ policy: policy(), now: NOW, procRoot: path.join(dir, "proc"), sysRoot: path.join(dir, "sys"),
    run: (command) => { assert.equal(command, "dmesg"); return { status: 0, stdout: dmesg }; } }));
  assert.deepEqual(data, { max_current_ma: 900, usb_max_current_enable: 0, usb_over_current_detected: null, sd_overcurrent: null,
    undervoltage_alarm: true, kernel_24h: { undervoltage: 1, over_current: 0, storage_io_error: 1, usb_reset: 1 } });
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_SENTINEL|sda/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("hardware findings separate power faults, a limited supply and disk errors", () => {
  const hw = (change) => replace(healthy(), "host.hardware", { max_current_ma: 5000, usb_max_current_enable: 0, usb_over_current_detected: 0,
    sd_overcurrent: 0, undervoltage_alarm: false, kernel_24h: { undervoltage: 0, over_current: 0, storage_io_error: 0, usb_reset: 0 }, ...change });
  assert.deepEqual(evaluate(hw({}), policy()), []);
  const limited = evaluate(hw({ max_current_ma: 900 }), policy());
  assert.deepEqual(limited.map((f) => [f.key, f.priority]), [["host.power_supply_limited", "P2"]]);
  assert.match(limited[0].title, /900 mA/);
  const faults = evaluate(hw({ undervoltage_alarm: true, kernel_24h: { undervoltage: 2, over_current: 0, storage_io_error: 3, usb_reset: 0 } }), policy());
  assert.deepEqual(faults.map((f) => [f.key, f.priority]), [["host.power_faults", "P1"], ["host.storage_kernel_errors", "P1"]]);
  const resets = evaluate(hw({ kernel_24h: { undervoltage: 0, over_current: 0, storage_io_error: 0, usb_reset: 4 } }), policy());
  assert.deepEqual(resets.map((f) => [f.key, f.priority]), [["host.storage_kernel_errors", "P2"]]);
});

const oldStoragePeriod = "aaaaaaaaaaaaaaaa";

async function previewStorage(t, kind, readings, dailyRows) {
  const fixture = fixtureRepo();
  t.after(fixture.cleanup);
  const state = path.join(fixture.root, ".local-state", "host-memory-guardian");
  const procRoot = path.join(fixture.root, "proc");
  const sysRoot = path.join(fixture.root, "sys");
  const device = kind === "sd_card" ? "mmcblk0" : "sda";
  const node = path.join(sysRoot, "devices", kind === "usb" ? "usb2" : "mmc", device);
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(path.join(procRoot, "self"), { recursive: true });
  fs.mkdirSync(path.join(procRoot, "sys/kernel/random"), { recursive: true });
  fs.writeFileSync(path.join(procRoot, "sys/kernel/random/boot_id"), "test-boot\n");
  fs.writeFileSync(path.join(procRoot, "stat"), `btime ${(NOW - 10 * 24 * HOUR) / 1000}\n`);
  fs.writeFileSync(path.join(procRoot, "self/mountinfo"), "23 1 8:2 / / rw - ext4 /dev/root rw\n");
  if (kind) {
    const partition = path.join(node, `${device}-partition`);
    fs.mkdirSync(partition, { recursive: true });
    fs.writeFileSync(path.join(partition, "partition"), "2\n");
    fs.mkdirSync(path.join(sysRoot, "dev/block"), { recursive: true });
    fs.symlinkSync(partition, path.join(sysRoot, "dev/block/8:2"));
  }
  const period = storagePeriodKey(storageIdentity(device, { procRoot, sysRoot }));
  const sample = (minutes, write, fields = {}) => {
    const values = { storage_kind: kind, storage_device: device, storage_period: period, storage_baseline: "continuous", ...fields };
    return `host-memory-guardian status=healthy sd_write_ms=${write} blocked_tasks=0 ` +
      Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}`).join(" ") +
      ` checked_at=${new Date(NOW - minutes * 60000).toISOString()}`;
  };
  const legacy = "2026-01-08 slow=441 stalls=1 worst_write_ms=2500 worst_blocked=9";
  fs.writeFileSync(path.join(state, "result-history.log"), `${readings.map((args) => sample(...args)).join("\n")}\n`);
  fs.writeFileSync(path.join(state, "daily-storage.log"), `${[legacy, ...dailyRows(period)].join("\n")}\n`);
  const source = SOURCES.find((item) => item.id === "storage.slowness_trend");
  const value = fixturePolicy(fixture);
  const ctx = createContext({ policy: value, repoRoot: fixture.root, now: NOW, procRoot, sysRoot });
  const result = await runReview({ policy: value, stateDir: fixture.stateDir,
    ctx: { ...ctx, sources: [source] }, now: NOW, dryRun: true, publishNotification: false });
  assert.equal(result.state, "dry_run");
  assert.deepEqual(fs.readdirSync(fixture.stateDir), []);
  assert.deepEqual(fs.readdirSync(fixture.spool), []);
  const data = result.evidence[0].data;
  assert.equal(data.unattributed_last_7d.slow, 441);
  return { data, findings: result.findings };
}

test("review recommends migration for slow readings on the active SD root", async (t) => {
  const { data, findings } = await previewStorage(t, "sd_card", [[5, 10], [1, 1800]], () => []);
  assert.deepEqual(data.active_disk, { device: "mmcblk0", kind: "sd_card" });
  assert.deepEqual(data.last_7d, { slow: 1, stalls: 1, worst_write_ms: 1800 });
  assert.deepEqual(findings.map(({ key, priority }) => [key, priority]), [["storage.slowness_trend", "P2"]]);
  assert.match(findings[0].proposed_action, /migração do cartão SD em uso para SSD/);
});

test("review does not count SD or unattributed history toward an active USB SSD", async (t) => {
  const sd = { storage_kind: "sd_card", storage_device: "mmcblk0", storage_period: oldStoragePeriod };
  const { data, findings } = await previewStorage(t, "usb", [
    [8, 2300, sd], [7, 1900, sd], [3, 9000, { storage_period: undefined }], [2, 2], [1, 3],
  ], () => [
    `2026-01-10 slow=38 stalls=2 worst_write_ms=3000 worst_blocked=10 period=${oldStoragePeriod} first_at=2026-01-10T10:30:00Z last_at=2026-01-10T11:30:00Z`,
  ]);
  assert.deepEqual(data.active_disk, { device: "sda", kind: "usb" });
  assert.equal(data.recent_samples, 2);
  assert.deepEqual(data.last_7d, { slow: 0, stalls: 0, worst_write_ms: 0 });
  assert.deepEqual(findings, []);
});

test("review retains an actionable USB SSD alert and counts archived readings only once", async (t) => {
  const { data, findings } = await previewStorage(t, "usb", [[5, 700], [4, 800], [1, 2800]], (period) => [
    `2026-01-10 slow=32 stalls=1 worst_write_ms=1200 worst_blocked=1 period=${period} first_at=2026-01-10T01:30:00Z last_at=2026-01-10T11:56:00Z`,
    `2026-01-10 slow=6 stalls=0 worst_write_ms=2000 worst_blocked=1 period=${oldStoragePeriod} first_at=2026-01-10T01:30:00Z last_at=2026-01-10T11:56:00Z`,
  ]);
  assert.deepEqual(data.last_7d, { slow: 33, stalls: 1, worst_write_ms: 2800 });
  assert.deepEqual(findings.map(({ key, priority }) => [key, priority]), [["storage.active_disk_slowness", "P2"]]);
  assert.match(findings[0].title, /Disco USB do sistema lento/);
  assert.match(findings[0].proposed_action, /latência.*conexão/);
  assert.doesNotMatch(findings[0].proposed_action, /migração|troca/);
});

test("review reports an unknown root medium without proposing migration", async (t) => {
  const { data, findings } = await previewStorage(t, null, [[1, 2000, { storage_kind: "usb" }]], () => []);
  assert.equal(data.active_disk, null);
  assert.equal(data.gap, "root_media_unknown");
  assert.deepEqual(findings.map(({ key }) => key), ["storage.observation_gap"]);
  assert.match(findings[0].title, /Mídia do disco raiz não identificada/);
  assert.doesNotMatch(findings[0].proposed_action, /migração|troca/);
});

test("weak Zigbee links leave out devices already reported offline", () => {
  const evidence = replace(replace(healthy(), "zigbee.link_quality", {
    devices: [{ name: "ir", samples: 4, average_lqi: 37, minimum_lqi: 30 }, { name: "porch", samples: 9, average_lqi: 120, minimum_lqi: 99 },
      { name: "lamp", samples: 2, average_lqi: 20, minimum_lqi: 10 }],
    without_link: ["lamp", "garden"], map_age_hours: 9,
  }), "zigbee.devices_offline", { devices: [{ name: "lamp", mains: true, silent_minutes: 900 }] });
  const found = evaluate(evidence, policy());
  const weak = found.find((f) => f.key === "zigbee.weak_links");
  assert.equal(weak.title, "Sinal Zigbee fraco: ir (média 37), garden (sem rota no mapa)");
  assert.ok(found.some((f) => f.key === "zigbee.route_map_stale"));
  assert.ok(found.some((f) => f.key === "zigbee.devices_offline"));
});

test("limits headroom warns at the policy percentage", () => {
  const items = [{ id: "AGENTS.md", used: 3000, limit: 32768, percent: 9.2, test: "t" }, { id: "tab/fn", used: 1700, limit: 2000, percent: 85, test: "t" }];
  const found = evaluate(replace(healthy(), "repo.limits_headroom", { items }), policy());
  assert.deepEqual(found.map((f) => [f.key, f.priority]), [["repo.limits_headroom", "P3"]]);
  assert.match(found[0].title, /tab\/fn \(85%\)/);
  assert.doesNotMatch(found[0].title, /AGENTS/);
});

test("weekly digest goes out once on Sunday morning with open items and near misses", async () => {
  const fixture = fixtureRepo();
  try {
    const value = fixturePolicy(fixture, (item) => { item.weekly_digest.enabled = true; });
    const sent = [];
    const send = async (servicePath, body) => { sent.push([servicePath, body]); return 200; };
    const sunday = Date.parse("2026-01-11T12:23:00Z"); // 09:23 in São Paulo
    assert.equal(review.weeklyDigestKey(emptyLedger(), value, Date.parse("2026-01-11T11:00:00Z")), null, "08:00 local is too early");
    assert.equal(review.weeklyDigestKey(emptyLedger(), value, Date.parse("2026-01-10T12:23:00Z")), null, "Saturday");
    assert.equal(review.weeklyDigestKey(emptyLedger(), value, sunday), "2026-01-11");
    // Saturday: a weak link opens and a failed unit appears; Sunday: the unit is gone (near miss).
    const failed = replace(replace(healthy(), "host.failed_units", { failed_count: 1, families: { "raspberry-nodered-owner@.service": 1 } }), "repo.limits_headroom",
      { items: [{ id: "tab/fn", used: 1900, limit: 2000, percent: 95, test: "t" }] });
    const saturday = await patchedRun(fixture, failed, sunday - 20 * HOUR, { policy: value, send });
    assert.equal(saturday.weekly_digest.state, "not_due");
    const first = await patchedRun(fixture, replace(healthy(), "repo.limits_headroom", { items: [{ id: "tab/fn", used: 1900, limit: 2000, percent: 95, test: "t" }] }),
      sunday, { policy: value, send });
    assert.deepEqual(first.weekly_digest, { state: "published", open: 1, near_misses: 1 });
    const notice = sent.find(([, body]) => body.notification_id === "maintenance_weekly_digest")[1];
    assert.match(notice.message, /Pendências abertas[\s\S]*Perto do limite de publicação: tab\/fn \(95%\) \(nova nesta semana\)/);
    assert.match(notice.message, /Quase problemas da semana[\s\S]*unidade\(s\) systemd[^\n]*raspberry-nodered-owner@\.service \(1\)/);
    const again = await patchedRun(fixture, healthy(), sunday + 6 * HOUR, { policy: value, send });
    assert.equal(again.weekly_digest.state, "not_due", "only once per Sunday");
  } finally { fixture.cleanup(); }
});

test("failed systemd instances are grouped without exposing instance identifiers", () => {
  const source = SOURCES.find((item) => item.id === "host.failed_units");
  const ctx = createContext({ policy: policy(), run: (command) => {
    assert.equal(command, "systemctl");
    return { status: 0, stdout: [
      ["raspberry-nodered-owner", "id.with.periods.service loaded failed failed"].join("@"),
      ["raspberry-nodered-owner", "second.service loaded failed failed"].join("@"),
      "raspberry-mcp-collect.service loaded failed failed",
    ].join("\n") };
  } });
  assert.deepEqual(source.collect(ctx), { failed_count: 3, families: {
    "raspberry-nodered-owner@.service": 2, "raspberry-mcp-collect.service": 1,
  } });
});

test("corrected scope and family summaries refresh previous notices just once", async () => {
  const fixture = fixtureRepo();
  try {
    const data = replace(replace(healthy(), "host.failed_units", { failed_count: 1,
      families: { "raspberry-nodered-owner@.service": 1 } }), "nodered.published_gap",
    { pending: 1, missing: 0, changed: 0, extra: 1, tabs: [{ name: "backup_git", nodes: 1 }] });
    const first = await patchedRun(fixture, data, NOW);
    assert.equal(first.publication.state, "published");
    const ledger = readLedger(fixture.stateDir);
    const previous = {
      "host.failed_units": "raspberry-nodered-owner@.service",
      "nodered.published_not_deployed": "backup_git",
    };
    for (const record of openRecommendations(ledger)) {
      record.signature = crypto.createHash("sha256")
        .update(`${record.key}|${record.priority}|${previous[record.key]}`).digest("hex").slice(0, 16);
    }
    ledger.notification.digest = notificationDigest(ledger);
    fs.writeFileSync(path.join(fixture.stateDir, "ledger.json"), JSON.stringify(ledger), { mode: 0o600 });
    const refreshed = await patchedRun(fixture, data, NOW + HOUR);
    assert.equal(refreshed.publication.state, "published");
    assert.deepEqual(refreshed.announcements, []);
    assert.match(privateNotice(fixture).message, /só no arquivo local/);
    assert.match(privateNotice(fixture).message, /raspberry-nodered-owner@\.service/);
    assert.equal((await patchedRun(fixture, data, NOW + 2 * HOUR)).publication.state, "unchanged");
  } finally { fixture.cleanup(); }
});

test("a flow comparison names each kind of mismatch without claiming deployment", () => {
  const gap = { pending: 7, missing: 1, changed: 5, extra: 1, layout_only: 2, commit: "abcdef12",
    tabs: [{ name: "observabilidade_global", nodes: 6 }, { name: "monitoramento_cftv", nodes: 1 }] };
  const find = (data) => evaluate(replace(healthy(), "nodered.published_gap", data), policy()).filter((f) => f.key === "nodered.published_not_deployed");
  const [finding] = find(gap);
  assert.equal(finding.priority, "P2");
  assert.match(finding.title, /7 nó\(s\) com diferenças entre GitHub e arquivo local/);
  assert.match(finding.benefit, /1 ausentes no arquivo local, 5 com campos diferentes e 1 só no arquivo local/);
  assert.match(finding.proposed_action, /observabilidade_global \(6\), monitoramento_cftv \(1\)/);
  assert.equal(finding.auto_action, null, "a gap never deploys anything by itself");
  assert.equal(find({ ...gap, pending: 9, changed: 7 })[0].bucket, finding.bucket, "a different count alone is not news");
  assert.deepEqual(find({ ...gap, pending: 0, tabs: [] }), [], "layout-only differences are not a missing deployment");
  assert.deepEqual(find(null), []);
});

test("the Eva executor check follows the current connector and reports refusal or silence", () => {
  const source = SOURCES.find((s) => s.id === "executor.peer_binding");
  const now = Date.parse("2026-12-23T12:30:00Z");
  const collect = (status) => source.collect({
    now, policy: policy(), repoRoot: "/",
    run: (command, args) => {
      assert.deepEqual([command, ...args], ["/usr/bin/sudo", "-n", "/usr/bin/cat", "/var/lib/raspberry-eva-tasks-peer/status.json"]);
      return { status: 0, stdout: JSON.stringify(status) };
    },
  });
  const keys = (status) => evaluate(replace(healthy(), "executor.peer_binding", collect(status)), policy()).map((f) => f.key);
  const at = "2026-12-23T12:26:02+00:00";
  assert.deepEqual(keys({ at, state: "current" }), []);
  assert.deepEqual(keys({ at, state: "reenrolled" }), []);
  for (const state of ["refused", "failed", "backoff"]) assert.deepEqual(keys({ at, state, reason: "x" }), ["executor.peer_binding_stale"]);
  assert.deepEqual(keys({ at: "2026-12-23T11:00:00+00:00", state: "current" }), ["executor.peer_binding_stale"]);
  assert.throws(() => collect({ state: "current" }), /eva_peer_status_invalid/);
});
