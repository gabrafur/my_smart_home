#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import jsonata from "jsonata";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const functionDir = path.join(here, "functions");
const source = (name) => fs.readFileSync(path.join(functionDir, name), "utf8").replace(/\r\n/g, "\n");
const flows = JSON.parse(fs.readFileSync(process.argv[2] ?? path.resolve(here, "..", "flows.json"), "utf8"));
const byId = new Map(flows.map((entry) => [entry.id, entry]));
assert.equal(byId.size, flows.length, "o gerador não pode deixar IDs duplicados");
const node = (id) => {
  const found = byId.get(id);
  assert.ok(found, `missing node ${id}`);
  return found;
};
const logicalWireTargets = (id, output = 0) => (node(id).wires?.[output] ?? []).flatMap((targetId) => {
  const target = node(targetId);
  const generatedRoute = target.notification_hub_wire_route || /^notification_hub_wire_out_[a-f0-9]{12}$/.test(target.id);
  if (target.type !== "link out" || !generatedRoute) return [targetId];
  return (target.links ?? []).flatMap((linkInId) => node(linkInId).wires?.[0] ?? []);
});
function memory() {
  const stores = { default: new Map(), persistent: new Map(), memoryOnly: new Map() };
  return {
    get(key, store = "default") { return stores[store].get(key); },
    set(key, value, store = "default") { stores[store].set(key, structuredClone(value)); },
    stores,
  };
}
function execute(body, msg, flow) {
  const events = { errors: [], warnings: [], statuses: [] };
  const result = vm.runInNewContext(`(function () {\n${body}\n})()`, {
    msg,
    flow,
    node: {
      error(value) { events.errors.push(value); },
      warn(value) { events.warnings.push(value); },
      log() {},
      status(value) { events.statuses.push(value); },
    },
    Date,
    JSON,
    String,
    Object,
  });
  return { result, events };
}

assert.equal(node("git_backup_tab").label, "backup_git");
assert.equal(node("git_backup_schedule").crontab, "0 1 * * *");
assert.equal(node("git_backup_schedule").name, "Agenda: diariamente 01:00 (TZ do Node-RED)");
assert.deepEqual(logicalWireTargets("git_backup_schedule"), ["startup_caller_git_backup_schedule"]);
assert.deepEqual(logicalWireTargets("startup_caller_git_backup_schedule"), ["git_backup_request_out"]);
assert.equal(node("git_backup_request_gate").type, "switch");
assert.deepEqual(node("git_backup_request_gate").wires.map((_, output) => logicalWireTargets("git_backup_request_gate", output)), [
  ["git_backup_request_dry_out"],
  ["git_backup_worker_out"],
]);
assert.deepEqual(node("git_backup_request_dry_out").links, ["git_backup_dry_in"]);
assert.deepEqual(node("git_backup_worker_out").links, ["git_backup_worker_in"]);
assert.equal(node("git_backup_request").command, "/usr/bin/env GIT_BACKUP_REQUEST_TIMEOUT_SECONDS=600 /opt/request-host-git-backup.sh");
assert.equal(node("git_backup_request").timer, "660");
assert.ok(!JSON.stringify(node("git_backup_request")).includes("docker.sock"));
assert.ok(!JSON.stringify(node("git_backup_request")).includes("/mnt/data/docker"));
assert.ok(!JSON.stringify(node("git_backup_request")).includes(".ssh"));
assert.deepEqual(node("git_backup_result_out").links, ["git_backup_result_in"]);
assert.equal(node("git_backup_status_switch").type, "switch");
// A successful backup resolves an earlier failure: its persistent notice is removed.
assert.ok(node("git_backup_status_switch").wires[0].includes("git_backup_failure_clear"));
assert.match(node("git_backup_failure_clear").rules.map((rule) => String(rule.to ?? "")).join("\n"),
  /"operation":"dismiss".*"notification_id":"git_backup_failure".*"test_mode":_git_backup_test = true/);
assert.deepEqual(node("git_backup_failure_clear__hub_call").links, ["notification_hub_persistent_in"]);
assert.equal(node("git_backup_success_origin").type, "switch");
assert.equal(node("git_backup_success_gate").type, "switch");
assert.equal(node("git_backup_failure_gate").type, "switch");
assert.equal(node("git_backup_alert_build").type, "change");
assert.deepEqual(logicalWireTargets("git_backup_alert_build"), ["git_backup_failure_gate"]);
assert.deepEqual(logicalWireTargets("git_backup_error"), ["git_backup_bridge_notice"]);
assert.deepEqual(logicalWireTargets("git_backup_bridge_notice"), ["git_backup_notification_direct"]);
assert.equal(node("git_backup_deferred_gate").type, "switch");
assert.equal(node("git_backup_invalid_gate").type, "switch");
assert.deepEqual(node("git_backup_success_gate").wires.map((_, output) => logicalWireTargets("git_backup_success_gate", output)), [
  ["git_backup_dry_out"],
  ["git_backup_mark_daily_success"],
]);
assert.deepEqual(node("git_backup_failure_gate").wires.map((_, output) => logicalWireTargets("git_backup_failure_gate", output)), [
  ["git_backup_dry_out"],
  ["git_backup_notification_out"],
]);
assert.deepEqual(node("git_backup_deferred_gate").wires.map((_, output) => logicalWireTargets("git_backup_deferred_gate", output)), [
  ["git_backup_dry_out"],
  ["git_backup_retry_effect_out"],
]);
assert.deepEqual(logicalWireTargets("git_backup_notification_in"), [
  "git_backup_notify_primary",
  "git_backup_notify_persistent",
]);
assert.deepEqual(logicalWireTargets("git_backup_retry_delay"), ["git_backup_retry_out"]);
assert.equal(node("git_backup_retry_delay").timeout, "5");
assert.equal(node("git_backup_retry_delay").timeoutUnits, "minutes");
assert.match(node("git_backup_complete").property, /\$exists\(payload\.code\)/);
assert.deepEqual(node("git_backup_retry_out").links, ["git_backup_retry_in"]);
assert.deepEqual(node("git_backup_daily_update_out").links, ["daily_update_offsite_git_in"]);
assert.ok(node("git_backup_mark_daily_success").rules.some((rule) => rule.p === "payload.event" && rule.to === "git_backup_completed"));
assert.match(node("git_backup_notify_primary").rules.map((rule) => String(rule.to ?? "")).join("\n"), /"recipients":\["resident_primary"\]/);
assert.deepEqual(node("git_backup_notify_primary__hub_call").links, ["notification_hub_mobile_in"]);
assert.match(node("git_backup_notify_persistent").rules.map((rule) => String(rule.to ?? "")).join("\n"), /"notification_id":"git_backup_failure"/);
assert.deepEqual(node("git_backup_notify_persistent__hub_call").links, ["notification_hub_persistent_in"]);
assert.deepEqual(node("git_backup_test_request_out").links, ["git_backup_test_request_in"]);
assert.deepEqual(node("git_backup_test_result_out").links, ["git_backup_result_in"]);
assert.ok(!JSON.stringify(node("git_backup_test_request")).includes("git_backup_request"));
assert.ok(!JSON.stringify(node("git_backup_test_success")).includes("git_backup_request"));

const flow = memory();
const normalize = source("git-backup-result-normalize.js");
{
  const state = memory();
  const replay = node("git_backup_copy_replay").props[0].v;
  const sample = (payload = replay) => execute(normalize, {
    payload, _git_backup_test:true, topic:"scheduled", git_slot:Date.now(),
    copy_limits:JSON.parse(node("git_backup_limits").rules[0].to),
  }, state).result;
  const claim = msg => execute(node("git_backup_cycle").func,msg,state).result;
  assert.equal(claim({...sample(),git_slot:Date.now()-1200001}),null);
  assert.equal(claim(sample(replay+" exit_code=75")),null);
  assert.equal(claim(sample(replay.replace("code=75","code=1"))),null);
  assert.equal(claim(sample(replay.replace("validation_busy","maintenance_busy"))),null);
  const manual = sample();
  manual.payload.origin="manual";
  assert.equal(claim(manual),null);
  assert.equal(claim(sample()).copy_only,true);
  assert.equal(claim(sample()),null);
  const normal=sample(replay.replace("deferred","success").replace("validation_busy","none").replace("code=75","code=0"));
  assert.equal(claim(normal),null);
  assert.equal(state.stores.persistent.size,0);
  execute(node("git_backup_test_reset_state").func,{},state);
  assert.equal(claim(normal).copy_only,false);
  assert.equal(claim(sample()),null);
  assert.deepEqual(node("git_backup_copy_only").wires,[["git_backup_copy_test"],["git_backup_confirm_out"]]);
  assert.deepEqual(node("git_backup_copy_test").wires,[["git_backup_copy_dry"],["git_backup_copy_id"]]);
  assert.deepEqual(node("git_backup_copy_out").links,["daily_update_offsite_git_in"]);
  assert.equal(byId.has("git_backup_copy_exec") || byId.has("git_backup_copy_read"),false);
  assert.equal(sample("git-backup status=deferred reason=validation_busy request_id=20261218T040000Z-41 finished_at=2026-12-18T04:00:01Z").payload.bridge_deferred,true);
  const retry = msg => execute(node("git_backup_retry_limit").func,msg,state).result;
  assert.equal(retry(sample()),null);
  assert.equal(retry(retry(sample(replay.replace("validation_busy","maintenance_busy")))),null);
  const policy = JSON.parse(node("daily_update_dependency_policy").rules[0].to);
  assert.equal(policy.auto_apply,false);
  const audit = JSON.parse(node("daily_update_dependency_test_safe").props[0].v);
  const hold = msg => execute(node("daily_update_dependency_blocked").func,msg,state).result;
  const candidate = {_repository_dependency_test:true,dependency_policy:policy,payload:audit.candidates[0]};
  assert.equal(hold({...candidate}).payload.reason,"residential_heavy_work_deferred");
  assert.equal(hold({...candidate}),null);
  assert.equal(state.stores.persistent.size,0);
  hold({...candidate,_repository_dependency_test:false});
  hold({_repository_dependency_test:true,reset:true});
  assert.equal(state.get("dependency_hold","persistent").package_joi.status,"deferred");
  assert.equal(hold({...candidate}).payload.status,"deferred");
}
for (const [status, reason, testMode] of [
  ["success", "none", true],
  ["failed", "network_unavailable", true],
  ["deferred", "validation_busy", false],
]) {
  const result = execute(normalize, {
    _git_backup_test: testMode,
    payload: `git-backup status=${status} reason=${reason} request_id=test finished_at=synthetic`,
  }, flow).result;
  assert.equal(result.git_backup_status, status);
  assert.equal(result.payload.status, status);
  assert.equal(result.payload.reason, reason);
  const key = testMode ? "git_backup_last_result_v1__test" : "git_backup_last_result_v1";
  const store = testMode ? "default" : "persistent";
  assert.equal(flow.get(key, store).status, status);
}
const invalid = execute(normalize, { _git_backup_test: true, payload: "unexpected" }, flow).result;
assert.equal(invalid.git_backup_status, "invalid");
const emptyStdout = execute(normalize, { payload: "\n" }, flow);
assert.equal(emptyStdout.result, null);
assert.match(emptyStdout.events.statuses[0].text, /erro tratado separadamente/);
assert.equal(flow.get("git_backup_last_result_v1", "persistent").status, "deferred");

const format = async (id, msg) => {
  const [rule] = node(id).rules;
  assert.equal(rule.p, "alert");
  return { ...msg, alert: await jsonata(rule.to).evaluate(msg) };
};
const alert = await format("git_backup_alert_build", { payload: { status: "failed", reason: "network_unavailable" } });
assert.match(alert.alert.title, /Falha no backup Git/);
assert.match(alert.alert.message, /conexão com o GitHub estava indisponível/);
assert.equal(alert.alert.severity, "critical");
assert.equal(alert.alert.translations.en.title, "Git backup: failed");
assert.match(alert.alert.translations.en.message, /The connection to GitHub was unavailable/);
const layoutAlert = await format("git_backup_alert_build", { payload: { status: "failed", reason: "validation_node_red_layout" } });
assert.match(layoutAlert.alert.message, /organização visual obrigatória/);
assert.match(layoutAlert.alert.translations.en.message, /flow layout check failed/);
const unknownAlert = await format("git_backup_alert_build", { payload: { status: "failed", reason: "unrecognized" } });
assert.match(unknownAlert.alert.translations.en.message, /unclassified error/);
const bridgeError = execute(source("git-backup-error-build.js"), { payload: "synthetic timeout" }, flow);
assert.equal(bridgeError.events.errors.length, 1);
const bridgeAlert = await format("git_backup_bridge_notice", bridgeError.result);
assert.match(bridgeAlert.alert.message, /worker do host/);
assert.match(bridgeAlert.alert.translations.en.message, /backup request timed out/);
const invalidResult = execute(source("git-backup-invalid-result.js"), invalid, flow);
assert.equal(invalidResult.result, null);
assert.equal(invalidResult.events.warnings[0], "git_backup_result_unrecognized");

const dry = execute(source("git-backup-dry-run.js"), alert, flow);
assert.equal(dry.result, null);
assert.deepEqual(JSON.parse(JSON.stringify(flow.get("git_backup_last_dry_run_v1"))), {
  version: 1,
  simulated: true,
  dispatched: false,
  external_call_sent: false,
  notification_sent: false,
  persistent_notification_sent: false,
  status: "failed",
  completed_at: flow.get("git_backup_last_dry_run_v1").completed_at,
});
assert.match(dry.events.warnings[0], /GIT_BACKUP_DRY_RUN/);

for (const [id, file] of [
  ["git_backup_result", "git-backup-result-normalize.js"],
  ["git_backup_error", "git-backup-error-build.js"],
  ["git_backup_invalid_result", "git-backup-invalid-result.js"],
  ["git_backup_test_reset_state", "git-backup-reset-test.js"],
  ["git_backup_dry_run_terminal", "git-backup-dry-run.js"],
]) assert.equal(node(id).func, source(file).trimEnd(), `${id} deve vir da fonte canônica`);

const packageYaml = fs.readFileSync(path.join(root, "homeassistant", "packages", "weekly_documentation_review.yaml"), "utf8");
const dashboard = fs.readFileSync(path.join(root, "homeassistant", "dashboards", "sistema.yaml"), "utf8");
assert.match(packageYaml, /unique_id: weekly_documentation_review\b/);
assert.match(packageYaml, /unique_id: weekly_documentation_review_running\b/);
assert.match(dashboard, /entity: sensor\.revisao_semanal_da_documentacao\b/);
assert.match(dashboard, /entity: binary_sensor\.revisao_documental_em_execucao\b/);

console.log("Git backup: visual decisions, isolated effects, retry and complete dry-run passed.");
