#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flowsPath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));
const node = (id) => {
  const found = flows.find((entry) => entry.id === id);
  assert.ok(found, `missing node ${id}`);
  return found;
};

function resolvedWires(id) {
  return node(id).wires.map((targets) => targets.flatMap((targetId) => {
    const route = node(targetId);
    if (!/^notification_hub_wire_out_[a-f0-9]{12}$/.test(route.id)) return [targetId];
    assert.equal(route.type, "link out");
    assert.equal(route.links.length, 1);
    const destination = node(route.links[0]);
    assert.equal(destination.type, "link in");
    assert.deepEqual(destination.links, [route.id]);
    return destination.wires[0];
  }));
}

assert.equal(node("daily_host_updates_tab").label, "atualizacoes_diarias");
const generatedDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "daily-update-regeneration-"));
try {
  const generatedPath = path.join(generatedDirectory, "flows.json");
  const regenerate = (source) => {
    execFileSync(process.execPath, [path.join(here, "install-daily-host-update-flow.mjs"), source, generatedPath]);
    execFileSync(process.execPath, [path.join(here, "install-global-flow-observer.mjs"), generatedPath, generatedPath]);
    execFileSync(process.execPath, [path.join(here, "apply-left-margin.mjs"), generatedPath, generatedPath]);
  };
  regenerate(flowsPath);
  const generated = JSON.parse(fs.readFileSync(generatedPath, "utf8"));
  for (const original of flows.filter((entry) => entry.z === "daily_host_updates_tab")) {
    const rebuilt = generated.find((entry) => entry.id === original.id);
    assert.ok(rebuilt, `regeneration must preserve ${original.id}`);
    for (const field of ["x", "y", "w", "h", "wires", "links"]) {
      assert.deepEqual(rebuilt[field], original[field], `approved ${field} must survive regeneration: ${original.id}`);
    }
  }
  const first = fs.readFileSync(generatedPath, "utf8");
  regenerate(generatedPath);
  assert.equal(fs.readFileSync(generatedPath, "utf8"), first, "daily update generator must be idempotent");
} finally {
  fs.rmSync(generatedDirectory, { recursive: true, force: true });
}
assert.equal(node("git_backup_tab").label, "backup_git");
assert.deepEqual(node("git_backup_daily_update_out").links, ["daily_update_offsite_git_in"]);
assert.deepEqual(node("daily_update_offsite_git_in").links, ["git_backup_daily_update_out"]);
assert.deepEqual(node("daily_update_offsite_success_out").links, ["daily_update_check_offsite_in"]);
assert.deepEqual(node("daily_update_after_backup_in").links, ["daily_update_check_offsite_out"]);
assert.equal(node("global_observer_coverage__daily_host_updates_tab__catch").type, "catch");
assert.deepEqual(node("global_observer_coverage__daily_host_updates_tab__out").links, ["global_observer_events_in"]);
assert.equal(node("daily_update_request_host").command, "/opt/request-host-update-stage.sh dietpi");
assert.equal(node("daily_update_read_result").command, "/opt/read-host-update-stage-result.sh dietpi");
assert.equal(node("daily_update_result_poll").repeat, "300");
assert.equal(node("daily_update_result_startup").once, true);
assert.equal(node("daily_update_offsite_request_host").command, "/opt/request-host-update-stage.sh offsite-backup");
assert.equal(node("daily_update_offsite_read_result").command, "/opt/read-host-update-stage-result.sh offsite-backup");
assert.equal(node("daily_update_offsite_result_poll").repeat, "60");
assert.equal(node("daily_update_offsite_result_startup").once, true);
assert.deepEqual(
  flows.filter((entry) => entry.z === "daily_host_updates_tab" && entry.crontab).map((entry) => entry.id),
  // The 09:00 VPN key check only notifies; it never applies an update.
  // The 06:50 Eva exposure review only rewrites the read policy of ha_states_read.
  // The 06:55 Codex models stage only moves model names forward inside each category.
  ["daily_update_inventory_apply_schedule", "daily_update_vpn_key_daily", "daily_update_eva_exposure_daily", "daily_update_codex_models_daily", "daily_update_tailscale_daily", "daily_update_vault_daily"],
);
assert.equal(node("daily_update_inventory_apply_schedule").crontab, "00 03 * * *");
assert.equal(node("daily_update_inventory_apply_schedule").props.find((item) => item.p === "_update_apply_authorized").v, "true");
assert.equal(node("daily_update_inventory_schedule").crontab, "");
assert.equal(node("daily_update_inventory_schedule").once, true);
assert.equal(node("daily_update_inventory_schedule_delay").pauseType, "delayv");
assert.match(
  node("daily_update_inventory_schedule_delay_value").rules[0].to,
  /update_policy\.scan_interval_minutes.*60000/,
);
assert.deepEqual(node("daily_update_inventory_schedule_loop_out").links, ["daily_update_inventory_schedule_loop_in"]);
assert.deepEqual(node("daily_update_inventory_schedule_loop_in").links, ["daily_update_inventory_schedule_loop_out"]);
assert.equal(node("daily_update_kia_schedule").type, "link in");
assert.deepEqual(node("daily_update_kia_schedule").links, ["daily_update_inventory_kia_out"]);
assert.equal(node("daily_update_kia_request_host").command, "/opt/request-host-kia-uvo-update-check.sh");
assert.equal(node("daily_update_kia_request_host").addpay, "payload");
assert.ok(node("git_backup_daily_update_out").links.includes("daily_update_offsite_git_in"));
assert.equal(node("daily_update_kia_read_result").command, "/opt/read-host-kia-uvo-update-result.sh");
assert.equal(node("daily_update_kia_result_poll").repeat, "60");
assert.equal(node("daily_update_kia_parse_result").outputs, 3);
assert.deepEqual(node("daily_update_kia_parse_result").wires, [
  ["daily_update_kia_result_test_out"],
  ["daily_update_kia_codex_request_out"],
  ["daily_update_kia_audit_alert_out"],
]);
assert.deepEqual(node("daily_update_kia_codex_request_out").links, ["daily_update_kia_codex_request_in"]);
assert.equal(node("daily_update_kia_codex_request").command, "/opt/request-kia-uvo-codex-merge.sh");
assert.equal(node("daily_update_kia_codex_request").addpay, "payload");
assert.equal(node("daily_update_kia_codex_read_result").command, "/opt/read-kia-uvo-codex-merge-result.sh");
assert.equal(node("daily_update_kia_codex_result_poll").repeat, "60");
assert.equal(node("daily_update_kia_promotion_read_result").command, "/opt/read-kia-uvo-promotion-result.sh");
assert.equal(node("daily_update_kia_promotion_result_poll").repeat, "60");
assert.equal(node("daily_update_alexa_media_request").command, "/opt/request-host-alexa-media-update.sh");
assert.equal(node("daily_update_alexa_media_request").addpay, "payload");
assert.equal(node("daily_update_alexa_media_read_result").command, "/opt/read-host-alexa-media-update-result.sh");
assert.equal(node("daily_update_alexa_media_result_poll").repeat, "60");
assert.deepEqual(node("daily_update_alexa_media_final_gate").wires, [
  ["daily_update_alexa_media_test_out"],
  ["daily_update_alexa_media_request"],
]);
assert.deepEqual(node("daily_update_alexa_media_backup_out").links, ["git_backup_request_in"]);
assert.ok(node("git_backup_request_in").links.includes("daily_update_alexa_media_backup_out"));
assert.deepEqual(resolvedWires("daily_update_kia_route_test"), [
  ["daily_update_kia_test_out"],
  ["daily_update_kia_request_host"],
]);
assert.deepEqual(node("daily_update_kia_test_request").wires, [["daily_update_kia_test_request_route_out"]]);
assert.deepEqual(node("daily_update_kia_test_request_route_out").links, ["daily_update_kia_test_request_route_in"]);
assert.deepEqual(node("daily_update_kia_test_request_route_in").wires, [["daily_update_kia_prepare"]]);
assert.ok(!JSON.stringify([
  node("daily_update_kia_test_request"),
  node("daily_update_kia_test_result"),
]).includes("daily_update_kia_request_host"));
assert.doesNotMatch(JSON.stringify(node("daily_update_kia_request_host")), /update\.install|ha-updates/);

const serializedProduction = JSON.stringify([
  node("daily_update_request_host"),
  node("daily_update_read_result"),
  node("daily_update_core_request_host"),
  node("daily_update_core_read_result"),
  node("daily_update_containers_request_host"),
  node("daily_update_containers_read_result"),
  node("daily_update_codex_cli_request_host"),
  node("daily_update_codex_cli_read_result"),
  node("daily_update_alexa_media_request"),
  node("daily_update_alexa_media_read_result"),
]);
assert.ok(!serializedProduction.includes("docker.sock"));
assert.ok(!serializedProduction.includes("sudo"));
assert.ok(!serializedProduction.includes("apt-get"));
assert.ok(!serializedProduction.includes("/mnt/data/docker"));
assert.equal(node("daily_update_core_request_host").command, "/opt/request-host-update-stage.sh home-assistant-core");
assert.equal(node("daily_update_core_read_result").command, "/opt/read-host-update-stage-result.sh home-assistant-core");
assert.equal(node("daily_update_containers_request_host").command, "/opt/request-host-update-stage.sh containers");
assert.equal(node("daily_update_containers_read_result").command, "/opt/read-host-update-stage-result.sh containers");
assert.equal(node("daily_update_codex_cli_request_host").command, "/opt/request-host-update-stage.sh codex-cli");
assert.equal(node("daily_update_codex_cli_read_result").command, "/opt/read-host-update-stage-result.sh codex-cli");
assert.deepEqual(node("daily_update_codex_cli_route_test").wires, [
  ["daily_update_codex_cli_request_test_out"],
  ["daily_update_codex_cli_request_host"],
]);
assert.deepEqual(node("daily_update_containers_parse_result").wires, [
  ["daily_update_containers_result_test_out"],
  ["daily_update_codex_cli_request_out"],
]);
assert.deepEqual(node("daily_update_codex_cli_request_out").links, ["daily_update_check_containers_in"]);
assert.deepEqual(node("daily_update_codex_cli_parse_result").wires, [
  ["daily_update_codex_cli_result_test_out"],
  ["daily_update_dependency_chain_out"],
]);
assert.deepEqual(node("daily_update_dependency_chain_out").links, ["daily_update_check_codex_cli_in"]);
assert.equal(node("daily_update_dependency_scan").command, "node /data/tools/scan-repository-dependency-audit.mjs");
assert.equal(node("daily_update_dependency_request").command, "/opt/request-host-repository-dependency-update.sh");
assert.equal(node("daily_update_dependency_request").addpay, "payload");
assert.equal(node("daily_update_dependency_read_result").command, "/opt/read-host-repository-dependency-update-result.sh");
assert.equal(node("daily_update_dependency_fix_gate").type, "switch");
assert.equal(node("daily_update_dependency_surface_gate").rules[0].v, "override");
assert.equal(node("daily_update_dependency_severity_gate").type, "switch");
assert.equal(node("daily_update_dependency_auto_gate").type, "switch");
assert.equal(node("daily_update_dependency_dedupe").type, "rbe");
assert.deepEqual(node("daily_update_dependency_final_gate").wires, [
  ["daily_update_dependency_test_out"],
  ["daily_update_dependency_request"],
]);
assert.deepEqual(node("daily_update_dependency_backup_out").links, ["git_backup_request_in"]);
assert.ok(node("git_backup_request_in").links.includes("daily_update_dependency_backup_out"));
assert.deepEqual(node("daily_update_parse_result").wires, [
  ["daily_update_result_test_out"],
  ["daily_update_core_request_out"],
]);
assert.deepEqual(node("daily_update_core_parse_result").wires, [
  ["daily_update_core_result_test_out"],
  ["daily_update_containers_request_out"],
]);

assert.deepEqual(node("daily_update_route_test").wires, [
  ["daily_update_request_test_out"],
  ["daily_update_request_host"],
]);
assert.deepEqual(node("daily_update_test_request").wires, [["daily_update_test_request_out"]]);
assert.deepEqual(node("daily_update_test_failure").wires, [["daily_update_test_result_out"]]);
assert.deepEqual(node("daily_update_test_unavailable").wires, [["daily_update_test_result_out"]]);
assert.ok(!JSON.stringify([
  node("daily_update_test_request"),
  node("daily_update_test_failure"),
  node("daily_update_test_unavailable"),
]).includes("daily_update_request_host"));
assert.match(node("daily_update_dry_run_terminal").func, /simulated: true/);
assert.match(node("daily_update_dry_run_terminal").func, /dispatched: false/);
assert.match(node("daily_update_dry_run_terminal").func, /apt_commands_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /docker_update_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /codex_cli_update_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /repository_dependency_update_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /npm_install_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /home_assistant_core_update_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /hacs_update_install_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /device_firmware_install_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /kia_uvo_update_check_sent: false/);
assert.match(node("daily_update_dry_run_terminal").func, /kia_uvo_codex_merge_requested: false/);
assert.match(node("daily_update_dry_run_terminal").func, /codex_worker_started: false/);
assert.match(node("daily_update_dry_run_terminal").func, /git_push_sent: false/);
assert.deepEqual(node("daily_update_dry_run_terminal").wires, []);

const values = new Map();
const flow = {
  get(key) { return values.get(key); },
  set(key, value) { values.set(key, value); },
};
const statuses = [];
const errors = [];
const errorMessages = [];
const runtimeNode = {
  status(value) { statuses.push(value); },
  warn() {},
  error(value, message) { errors.push(value); errorMessages.push(message); },
};
const prepare = new Function("msg", "node", "flow", node("daily_update_prepare_request").func);
assert.equal(prepare(
  { payload: { event: "offsite_backup_completed", status: "failed" } },
  runtimeNode,
  flow,
), null);
const prepared = prepare(
  { payload: { event: "offsite_backup_completed", status: "success", finished_at: "synthetic" } },
  runtimeNode,
  flow,
);
assert.equal(prepared.payload.event, "daily_update_requested");
assert.equal(prepared.payload.source, "offsite_backup");
assert.equal(prepared._daily_update_test, false);

const preparedTest = prepare(
  { _daily_update_test: true, payload: { event: "offsite_backup_completed", status: "success", test_mode: true } },
  runtimeNode,
  flow,
);
assert.equal(preparedTest.payload.test_mode, true);

const prepareOffsite = new Function("msg", "node", "flow", node("daily_update_offsite_prepare").func);
const offsiteErrors = [];
const offsiteRuntimeNode = { ...runtimeNode, error(value) { offsiteErrors.push(value); } };
assert.equal(prepareOffsite(
  { payload: { event: "git_backup_completed", status: "failed" } }, offsiteRuntimeNode, flow,
), null);
const offsiteRequest = prepareOffsite(
  { payload: { event: "git_backup_completed", status: "success", origin: "scheduled", reason: "none", request_id: "20000101T040000Z-1", finished_at: new Date().toISOString() } }, offsiteRuntimeNode, flow,
);
assert.equal(offsiteRequest.payload.event, "offsite_backup_requested");
assert.equal(offsiteRequest.payload.source, "git_backup");
const parseOffsite = new Function("msg", "node", "flow", node("daily_update_offsite_parse_result").func);
const offsiteSuccess = parseOffsite({
  payload: "offsite-backup status=success request_id=prod-ok components=13 capture_verified=true remote_verified=true protected=true mqtt_coordination=not_installed",
}, offsiteRuntimeNode, flow);
assert.equal(offsiteSuccess[0], null);
assert.equal(offsiteSuccess[1].payload.event, "offsite_backup_completed");
assert.equal(offsiteSuccess[1].payload.mqtt_coordination, "not_installed");
for (const state of ["verified", "failed", "unknown", ""]) {
  const sample = parseOffsite({ _offsite_backup_test: true,
    payload: "offsite-backup status=success request_id=coordination-" + (state || "missing")
      + " components=13 capture_verified=true remote_verified=true protected=true"
      + (state ? " mqtt_coordination=" + state : ""),
  }, offsiteRuntimeNode, flow);
  assert.equal(sample[0].payload.status, state === "verified" ? "success" : "failed");
  assert.equal(sample[0].payload.mqtt_coordination, state || "unknown");
  assert.equal(sample[1], null, "manual result follows the shared dry-run path");
}
const offsiteFailureCount = offsiteErrors.length;
assert.deepEqual(parseOffsite({
  payload: "offsite-backup status=failed request_id=prod-fail components=13 capture_verified=true remote_verified=false protected=true",
}, offsiteRuntimeNode, flow), [null, null]);
assert.equal(offsiteErrors.length, offsiteFailureCount + 1);
const offsiteSynthetic = parseOffsite({
  _offsite_backup_test: true,
  payload: "offsite-backup status=success request_id=test-ok components=13 capture_verified=true remote_verified=true protected=true mqtt_coordination=verified",
}, offsiteRuntimeNode, flow);
assert.equal(offsiteSynthetic[0].payload.test_mode, true);
assert.equal(offsiteSynthetic[1], null);

const parse = new Function("msg", "node", "flow", node("daily_update_parse_result").func);
const testFailure = parse(
  { _daily_update_test: true, payload: "host-update stage=dietpi status=failed request_id=test stage_exit=100 failure_stage=dietpi-update" },
  runtimeNode,
  flow,
);
assert.equal(testFailure[0].payload.status, "failed");
assert.equal(testFailure[0].payload.stage_exit, 100);
assert.equal(testFailure[0].payload.failure_stage, "dietpi-update");
assert.equal(testFailure[1], null);
assert.equal(errors.length, 0, "synthetic failures must not alert production observers");

const productionFailure = parse(
  { payload: "host-update stage=dietpi status=failed request_id=prod stage_exit=100 failure_stage=dietpi-update" },
  runtimeNode,
  flow,
);
assert.deepEqual(productionFailure, [null, null]);
assert.match(errors.at(-1), /host_update_stage_failed/);
assert.match(errors.at(-1), /failure_stage=dietpi-update/);
const productionDuplicate = parse(
  { payload: "host-update stage=dietpi status=failed request_id=prod stage_exit=100 failure_stage=dietpi-update" },
  runtimeNode,
  flow,
);
assert.deepEqual(productionDuplicate, [null, null]);
assert.equal(errors.length, 1, "duplicate results must be deduplicated");
// The stage's static reason and post-stage readiness reach the error; free text never does.
const reasoned = parse(
  { payload: "host-update stage=dietpi status=failed request_id=prod-reason stage_exit=1 reason=validation_failed readiness=degraded:zigbee2mqtt detail=PRIVATE_SENTINEL" },
  runtimeNode,
  flow,
);
assert.deepEqual(reasoned, [null, null]);
assert.match(errors.at(-1), / reason=validation_failed readiness=degraded:zigbee2mqtt$/);
assert.equal(errorMessages.at(-1).observer_alert.push_timing, "now", "prontidão degradada avisa na hora");
assert.equal(errorMessages.at(-1).observer_alert.copy_kind, "host_update_stage");
assert.deepEqual(errorMessages.at(-1).observer_alert.copy_facts, {
  stage: "dietpi", status: "failed", failureStage: null, reason: "validation_failed", readiness: "degraded:zigbee2mqtt",
}, "the visual English catalog uses bounded facts");
assert.doesNotMatch(errors.at(-1), /PRIVATE_SENTINEL/);
const unsafe = parse(
  { payload: "host-update stage=dietpi status=failed request_id=prod-unsafe stage_exit=1 reason=Token/abc readiness=bad" },
  runtimeNode,
  flow,
);
assert.deepEqual(unsafe, [null, null]);
assert.match(errors.at(-1), / reason=none readiness=none$/);


const dietpiSuccess = parse(
  { payload: "host-update stage=dietpi status=success request_id=prod-success stage_exit=0" },
  runtimeNode,
  flow,
);
assert.equal(dietpiSuccess[0], null);
assert.equal(dietpiSuccess[1].payload.stage, "dietpi");
const parseCore = new Function("msg", "node", "flow", node("daily_update_core_parse_result").func);
const coreSuccess = parseCore(
  { payload: "host-update stage=home-assistant-core status=success request_id=core-success stage_exit=0" },
  runtimeNode,
  flow,
);
assert.equal(coreSuccess[1].payload.stage, "home-assistant-core");
// A compatibility gate refuses the Core image before any change: alert, and still let
// the other containers update. A real failure keeps holding them.
const coreGate = parseCore(
  { payload: "host-update stage=home-assistant-core status=failed request_id=core-gate exit_code=1 stage_exit=1 reason=unsupported_icloud_core_version" },
  runtimeNode,
  flow,
);
assert.equal(coreGate[0], null);
assert.equal(coreGate[1].payload.stage, "home-assistant-core");
assert.equal(coreGate[1].payload.released_after_gate, "unsupported_icloud_core_version");
assert.match(errors.at(-1), /host_update_stage_failed stage=home-assistant-core .* reason=unsupported_icloud_core_version/);
const readyFailure = parseCore(
  { payload: "host-update stage=home-assistant-core status=failed request_id=core-ready stage_exit=1 reason=validation_failed readiness=ok" },
  runtimeNode,
  flow,
);
assert.deepEqual(readyFailure, [null, null]);
// Services confirmed ready: not urgent, the observer may hold only the phone push until morning.
assert.equal(errorMessages.at(-1).observer_alert.push_timing, "morning");
const coreFailure = parseCore(
  { payload: "host-update stage=home-assistant-core status=failed request_id=core-failed stage_exit=1 reason=validation_failed" },
  runtimeNode,
  flow,
);
assert.deepEqual(coreFailure, [null, null]);
assert.match(errors.at(-1), /reason=validation_failed/);
const parseCodexCli = new Function("msg", "node", "flow", node("daily_update_codex_cli_parse_result").func);
const codexCliTestFailure = parseCodexCli(
  { _daily_update_test: true, payload: "host-update stage=codex-cli status=failed request_id=test-codex stage_exit=70 failure_stage=verify" },
  runtimeNode,
  flow,
);
assert.equal(codexCliTestFailure[0].payload.status, "failed");
assert.equal(codexCliTestFailure[0].payload.failure_stage, "verify");
assert.equal(codexCliTestFailure[1], null);
const codexCliSuccess = parseCodexCli(
  { payload: "host-update stage=codex-cli status=success request_id=codex-success stage_exit=0" },
  runtimeNode,
  flow,
);
assert.equal(codexCliSuccess[0], null);
assert.equal(codexCliSuccess[1].payload.stage, "codex-cli");

assert.equal(node("daily_update_inventory_read_ha").type, "ha-api");
assert.equal(node("daily_update_inventory_read_ha").data, '{"type":"get_states"}');
assert.equal(node("daily_update_inventory_state").type, "switch");
for (const id of ["daily_update_hacs_rbe", "daily_update_unknown_rbe", "daily_update_firmware_pending_rbe", "daily_update_alexa_media_pending_rbe"]) {
  assert.equal(node(id).type, "rbe");
  assert.equal(node(id).property, "payload.signature");
}
assert.equal(node("daily_update_inventory_classify").type, "switch");
assert.equal(node("daily_update_inventory_classify").outputs, 6);
const classRules = node("daily_update_inventory_classify").rules.map((rule) => rule.v ?? rule.t).join(" ");
assert.match(classRules, /bluelink/);
assert.match(classRules, /firmware/);
assert.match(classRules, /home_assistant_core/);
assert.match(classRules, /alexa_media/);
assert.match(classRules, /moni_mobile/);
assert.deepEqual(node("daily_update_inventory_classify").wires, [
  ["daily_update_inventory_kia_out"],
  ["daily_update_inventory_firmware_out"],
  ["daily_update_inventory_core_out"],
  ["daily_update_inventory_alexa_out"],
  ["daily_update_inventory_hacs_out"],
  ["daily_update_inventory_unknown_out"],
]);
const policyValue = JSON.parse(node("daily_update_inventory_parameters").rules[0].to);
assert.equal(policyValue.scan_interval_minutes, 30);
assert.equal(policyValue.device_firmware_auto, true);
assert.equal(policyValue.versioned_hacs_auto_apply, true);
assert.equal(policyValue.kia_uvo_auto_apply, true);
assert.equal(policyValue.manual_candidate_max_age_minutes, 40);
assert.deepEqual(Object.keys(policyValue).sort(), [
  "coordinator_facts_max_age_seconds", "coordinator_inventory_max_age_minutes", "device_firmware_auto", "kia_uvo_auto_apply", "manual_candidate_max_age_minutes",
  "scan_interval_minutes", "version", "versioned_hacs_auto_apply",
]);

const validatePolicy = new Function("msg", "node", "flow", node("daily_update_inventory_validate_policy").func);
const validPolicyMessage = validatePolicy({ update_policy: policyValue }, runtimeNode, flow);
assert.deepEqual(validPolicyMessage.update_policy, policyValue);
for (const boundaryPolicy of [
  { ...policyValue, scan_interval_minutes: 5 },
  { ...policyValue, scan_interval_minutes: 1440 },
  { ...policyValue, manual_candidate_max_age_minutes: 5 },
  { ...policyValue, manual_candidate_max_age_minutes: 120 },
]) {
  assert.deepEqual(validatePolicy({ update_policy: boundaryPolicy }, runtimeNode, flow).update_policy, boundaryPolicy);
}
validatePolicy({ update_policy: policyValue }, runtimeNode, flow);
for (const invalidPolicy of [
  { ...policyValue, scan_interval_minutes: 4 },
  { ...policyValue, scan_interval_minutes: 1441 },
  { ...policyValue, manual_candidate_max_age_minutes: 4 },
  { ...policyValue, manual_candidate_max_age_minutes: 121 },
  { ...policyValue, device_firmware_auto: "false" },
  { ...policyValue, versioned_hacs_auto_apply: "true" },
  { ...policyValue, kia_uvo_auto_apply: "true" },
]) {
  const rejected = validatePolicy({ update_policy: invalidPolicy }, runtimeNode, flow);
  assert.deepEqual(rejected.update_policy, policyValue, "invalid visual values must preserve the last valid policy");
}

const normalizeInventory = new Function("msg", "node", "flow", node("daily_update_inventory_normalize").func);
const normalizedInventory = normalizeInventory({
  _ha_updates_test: true,
  _update_apply_authorized: true,
  update_observed_at: 1000,
  update_policy: policyValue,
  payload: [
    { entity_id: "update.synthetic_firmware", state: "on", attributes: { friendly_name: "SLZB firmware", installed_version: "1", latest_version: "2" } },
    { entity_id: "update.synthetic_hacs", state: "off", attributes: { friendly_name: "HACS Update", installed_version: "2", latest_version: "2" } },
    { entity_id: "update.synthetic_unknown", state: "unavailable", attributes: {} },
    { entity_id: "sensor.not_an_update", state: "on", attributes: {} },
  ],
}, runtimeNode, flow);
assert.equal(normalizedInventory[0].length, 3);
assert.deepEqual(normalizedInventory[0].map((message) => message.payload.state_class), ["pending", "current", "unavailable"]);
assert.equal(normalizedInventory[1].payload.pending, 1);
assert.equal(normalizedInventory[1].payload.unavailable, 1);
assert.equal(normalizedInventory[1]._ha_updates_test, true);
assert.equal(normalizedInventory[0][0]._update_apply_authorized, true);
assert.equal(normalizedInventory[1].payload.apply_authorized, true);

const updateEffects = flows.filter((entry) => entry.z === "daily_host_updates_tab" && entry.type === "api-call-service" && entry.action === "update.install");
assert.deepEqual(updateEffects.map((entry) => entry.id), ["daily_update_firmware_install"]);
assert.deepEqual(node("daily_update_firmware_final_test_gate").wires, [
  ["daily_update_firmware_test_out"],
  ["daily_update_firmware_install"],
]);
assert.equal(node("daily_update_firmware_install").data, '{"entity_id":payload.entity_id}');
assert.match(node("daily_update_firmware_fresh").property, /manual_candidate_max_age_minutes/);
assert.match(node("daily_update_hacs_pending").func, /audit/);
assert.match(node("daily_update_alexa_media_pending").func, /aguarda 03:00/);
const queueFirmware = new Function("msg", "node", "flow", node("daily_update_firmware_store").func);
queueFirmware({ payload: { entity_id: "update.firmware_b", observed_at: 1, signature: "b:1" } }, runtimeNode, flow);
queueFirmware({ payload: { entity_id: "update.firmware_a", observed_at: 2, signature: "a:1" } }, runtimeNode, flow);
queueFirmware({ payload: { entity_id: "update.firmware_b", observed_at: 3, signature: "b:1" } }, runtimeNode, flow);
const takeFirmware = new Function("msg", "node", "flow", node("daily_update_firmware_take_candidate").func);
assert.equal(takeFirmware({}, runtimeNode, flow).payload.entity_id, "update.firmware_a");
assert.equal(takeFirmware({}, runtimeNode, flow).payload.observed_at, 3);
assert.equal(takeFirmware({}, runtimeNode, flow).payload, null);

const prepareKia = new Function("msg", "node", "flow", node("daily_update_kia_prepare").func);
const exactKiaTarget = prepareKia({
  kia_update_mode: "install",
  payload: { latest_version: "v3.13.0" },
}, runtimeNode, flow);
assert.equal(exactKiaTarget.payload, "install:v3.13.0");
assert.equal(exactKiaTarget.kia_uvo_target, "v3.13.0");
assert.equal(prepareKia({ payload: { latest_version: "invalid;target" } }, runtimeNode, flow), null);
const errorsBeforeSyntheticKia = errors.length;

const parseKia = new Function("msg", "node", "flow", node("daily_update_kia_parse_result").func);
const kiaTestConflict = parseKia(
  { _kia_update_test: true, payload: "kia-uvo-update status=conflict request_id=test mode=install installed_version=3.12.0 latest_version=v3.13.0 patch_state=conflict conflicts=1 checked_at=synthetic" },
  runtimeNode,
  flow,
);
assert.equal(kiaTestConflict[0].payload.status, "conflict");
assert.equal(kiaTestConflict[0].payload.conflicts, 1);
assert.equal(kiaTestConflict[1], null, "synthetic conflicts must not reach Codex");
assert.equal(errors.length, errorsBeforeSyntheticKia, "synthetic Kia conflicts must not alert production observers");
const kiaProductionConflict = parseKia(
  { payload: "kia-uvo-update status=conflict request_id=prod-conflict mode=install installed_version=3.12.0 latest_version=v3.13.0 patch_state=conflict conflicts=1 checked_at=synthetic" },
  runtimeNode,
  flow,
);
assert.equal(kiaProductionConflict[0], null);
assert.equal(kiaProductionConflict[1].payload, "v3.13.0");
assert.equal(kiaProductionConflict[1].kia_uvo_update.status, "conflict");
const kiaProductionCompatible = parseKia(
  { payload: "kia-uvo-update status=compatible request_id=prod-compatible mode=install installed_version=3.12.0 latest_version=v3.13.0 patch_state=applied conflicts=0 checked_at=synthetic-2" },
  runtimeNode,
  flow,
);
assert.equal(kiaProductionCompatible[1].payload, "v3.13.0");
const kiaAuditCompatible = parseKia(
  { payload: "kia-uvo-update status=compatible request_id=prod-audit mode=audit installed_version=3.12.0 latest_version=v3.13.0 patch_state=applied conflicts=0 checked_at=synthetic-3" },
  runtimeNode,
  flow,
);
assert.deepEqual(kiaAuditCompatible, [null, null, null]);
const errorsBeforeKiaFailure = errors.length;
const kiaFailed = parseKia(
  { payload: "kia-uvo-update status=failed request_id=prod-kia reason=connect_timeout" }, runtimeNode, flow,
);
assert.equal(kiaFailed[1], null, "failed audit must never start Codex");
assert.equal(kiaFailed[2].payload.observer_kind, "domain_alert");
assert.equal(kiaFailed[2].alert.copy_kind, "kia_audit_failed");
assert.deepEqual(kiaFailed[2].alert.copy_facts, { reason: "connect_timeout", status: "failed" });
assert.equal(kiaFailed[2].payload.reason, "connect_timeout");
assert.equal(errors.length, errorsBeforeKiaFailure, "worker failure is not a parser exception");
assert.equal(parseKia({ payload: "kia-uvo-update status=failed request_id=prod-kia reason=connect_timeout" }, runtimeNode, flow), null, "duplicate must not repeat an effect");
const kiaSuppressed = parseKia({ payload: "kia-uvo-update status=failed request_id=prod-kia-new reason=connect_timeout" }, runtimeNode, flow);
assert.equal(kiaSuppressed[2], null, "same audit failure remains silenced for six hours");
const priorKiaFailure = flow.get("kia_uvo_update_last_result_v1", "persistent");
flow.set("kia_uvo_update_last_result_v1", { ...priorKiaFailure, audit_failure_observed_at: Date.now() - 1000 }, "persistent");
const kiaRecovered = parseKia({ payload: "kia-uvo-update status=compatible request_id=prod-later mode=audit latest_version=v3.20.0 checked_at=" + new Date().toISOString() }, runtimeNode, flow);
assert.equal(kiaRecovered[2].payload.persistent_notification_operation, "dismiss");
assert.equal(kiaRecovered[2].payload.mobile_notification, false);
const kiaSyntheticFailure = parseKia({ _kia_update_test:true, payload: "kia-uvo-update status=failed request_id=test-failure reason=private_sentinel" }, runtimeNode, flow);
assert.equal(kiaSyntheticFailure[2]._global_observer_test, true);
assert.equal(kiaSyntheticFailure[2].payload.reason, "audit_failed_unclassified");
const kiaAuditGuard = new Function("msg", "node", "flow", node("global_observer_dispatch_guard").func);
assert.equal(kiaAuditGuard(kiaSyntheticFailure[2], runtimeNode, flow)[0], null, "synthetic audit alert must not dispatch");
assert.ok(kiaAuditGuard(kiaSyntheticFailure[2], runtimeNode, flow)[2], "synthetic failure reaches canonical dry-run boundary");
assert.deepEqual(node("daily_update_kia_audit_alert_out").links, ["global_observer_alert_to_dispatch_in"]);


const prepareAlexaMedia = new Function("msg", "node", "flow", node("daily_update_alexa_media_prepare").func);
const alexaCandidate = prepareAlexaMedia({
  payload: { entity_id: "update.alexa_media_player_update", latest_version: "v5.16.1" },
}, runtimeNode, flow);
assert.equal(alexaCandidate.payload, "v5.16.1");
assert.equal(alexaCandidate.alexa_media_update.target, "v5.16.1");
assert.equal(prepareAlexaMedia({
  payload: { entity_id: "update.unknown", latest_version: "v5.16.1" },
}, runtimeNode, flow), null);
const parseAlexaMedia = new Function("msg", "node", "flow", node("daily_update_alexa_media_parse_result").func);
const alexaTestResult = parseAlexaMedia({
  _alexa_media_update_test: true,
  payload: "alexa-media-update status=success target=v5.16.1 request_id=test",
}, runtimeNode, flow);
assert.equal(alexaTestResult[0].payload.status, "success");
assert.equal(alexaTestResult[1], null);
const errorsBeforeBlockedAlexa = errors.length;
assert.deepEqual(parseAlexaMedia({
  payload: "alexa-media-update status=blocked target=v5.16.1 request_id=blocked reason=public_memory_invalid",
}, runtimeNode, flow), [null, null]);
assert.equal(errors.length, errorsBeforeBlockedAlexa);
const blockedDryRun = parseAlexaMedia({
  _alexa_media_update_test: true,
  payload: "alexa-media-update status=blocked target=v5.16.1 request_id=synthetic",
}, runtimeNode, flow);
assert.equal(blockedDryRun[0].payload.status, "blocked");
assert.equal(blockedDryRun[1], null);
const alexaSuccess = parseAlexaMedia({
  payload: "alexa-media-update status=success target=v5.16.1 request_id=production",
}, runtimeNode, flow);
assert.equal(alexaSuccess[0], null);
assert.equal(alexaSuccess[1].payload.target, "v5.16.1");
assert.deepEqual(parseAlexaMedia({
  payload: "alexa-media-update status=rollback target=v5.16.1 request_id=rollback",
}, runtimeNode, flow), [null, null]);
assert.match(errors.at(-1), /alexa_media_update_failed status=rollback/);

const parseKiaCodexMerge = new Function("msg", "node", "flow", node("daily_update_kia_codex_parse_result").func);
const errorsBeforeSyntheticCodex = errors.length;
const kiaCodexTestFailure = parseKiaCodexMerge(
  { _kia_codex_merge_test: true, payload: "kia-uvo-codex-merge state=failed target=v3.12.0 updated_at=synthetic" },
  runtimeNode,
  flow,
);
assert.equal(kiaCodexTestFailure.payload.state, "failed");
assert.equal(kiaCodexTestFailure.payload.target, "v3.12.0");
assert.equal(kiaCodexTestFailure.payload.updated_at, "synthetic");
assert.equal(errors.length, errorsBeforeSyntheticCodex, "synthetic Codex failures must not alert production observers");
assert.equal(parseKiaCodexMerge(
  { payload: "kia-uvo-codex-merge state=failed target=v3.12.0 updated_at=synthetic" },
  runtimeNode,
  flow,
), null);
assert.match(errors.at(-1), /kia_uvo_codex_merge_failed target=v3.12.0/);
assert.equal(errorMessages.at(-1).payload, "kia-uvo-codex-merge state=failed target=v3.12.0 updated_at=synthetic");
const errorsAfterCodexFailure = errors.length;
assert.equal(parseKiaCodexMerge(
  { payload: "kia-uvo-codex-merge state=failed target=v3.12.0 updated_at=synthetic" },
  runtimeNode,
  flow,
), null);
assert.equal(errors.length, errorsAfterCodexFailure, "duplicate Codex worker failures must be deduplicated");

const parseKiaPromotion = new Function("msg", "node", "flow", node("daily_update_kia_promotion_parse_result").func);
const kiaPromotionTestFailure = parseKiaPromotion(
  { _kia_promotion_test: true, payload: "kia-uvo-promotion state=failed target=v3.12.0 updated_at=synthetic" },
  runtimeNode,
  flow,
);
assert.equal(kiaPromotionTestFailure.payload.state, "failed");
assert.equal(kiaPromotionTestFailure.payload.target, "v3.12.0");
const errorsBeforePromotionFailure = errors.length;
assert.equal(parseKiaPromotion(
  { payload: "kia-uvo-promotion state=failed target=v3.12.0 updated_at=synthetic" },
  runtimeNode,
  flow,
), null);
assert.match(errors.at(-1), /kia_uvo_promotion_failed state=failed target=v3.12.0/);
assert.equal(parseKiaPromotion(
  { payload: "kia-uvo-promotion state=failed target=v3.12.0 updated_at=synthetic" },
  runtimeNode,
  flow,
), null);
assert.equal(errors.length, errorsBeforePromotionFailure + 1, "duplicate promotion failures must be deduplicated");

// A fresh poll timestamp must never turn one pending promotion into new incidents.
const promotionErrors = errors.length;
for (let minute = 0; minute < 10; minute++) {
  parseKiaPromotion({ payload: `kia-uvo-promotion state=deferred target=v3.12.0 updated_at=poll-${minute}` }, runtimeNode, flow);
}
assert.equal(errors.length, promotionErrors, "expected deferral is silent across repeated polls");
parseKiaPromotion({ payload: "kia-uvo-promotion state=failed target=v3.12.0 updated_at=new-attempt" }, runtimeNode, flow);
assert.equal(errors.length, promotionErrors + 1, "a real failure after deferral still alerts");
const restartedPromotion = new Function("msg", "node", "flow", node("daily_update_kia_promotion_parse_result").func);
restartedPromotion({ payload: "kia-uvo-promotion state=failed target=v3.12.0 updated_at=after-restart" }, runtimeNode, flow);
assert.equal(errors.length, promotionErrors + 1, "persistent lifecycle survives runtime recreation and timestamp changes");
assert.doesNotMatch(errors.at(-1), /updated_at=/, "observer signature excludes poll timestamps");
parseKiaPromotion({ payload: "kia-uvo-promotion state=completed target=v3.12.0 updated_at=recovered" }, runtimeNode, flow);
parseKiaPromotion({ payload: "kia-uvo-promotion state=failed target=v3.13.0 updated_at=next-target" }, runtimeNode, flow);
assert.equal(errors.length, promotionErrors + 2, "another target can open a new incident");
const pendingErrors = errors.length;
for (const reason of ["working_tree_changed", "main_behind_remote", "host_update_in_progress"]) {
  for (let tick = 0; tick < 3; tick++) {
    parseKiaPromotion({ payload: `kia-uvo-promotion state=applied_pending_git target=v3.13.0 reason_code=${reason} updated_at=poll-${tick}` }, runtimeNode, flow);
  }
}
assert.equal(errors.length, pendingErrors, "expected Git waits never become node failures");
for (const state of ["reset", "pending", "completed"]) {
  const inject = node(`daily_update_kia_promotion_test_${state}`);
  const message = Object.fromEntries(inject.props.map(p => [p.p, p.vt === "bool" ? p.v === "true" : p.v]));
  const output = parseKiaPromotion(message, runtimeNode, flow);
  assert.equal(output.payload.test_mode, true);
  assert.equal(output.payload.would_notify, false);
  if (state === "pending") assert.equal(output.payload.reason_code, "working_tree_changed");
  const terminal = new Function("msg", "node", "flow", node("daily_update_dry_run_terminal").func);
  terminal(output, runtimeNode, flow);
  // The terminal records its result and never dispatches a real update.
  assert.equal(flow.get("daily_update_last_dry_run_v1").dispatched, false);
}
parseKiaPromotion({ payload: "kia-uvo-promotion state=applied_pending_git target=v3.13.0 reason_code=git_publication_failed updated_at=synthetic" }, runtimeNode, flow);
assert.equal(errors.length, pendingErrors + 1, "real publication failures remain observable after an expected wait");
// Restore the previous production lifecycle for the independent test below.
parseKiaPromotion({ payload: "kia-uvo-promotion state=completed target=v3.13.0 updated_at=synthetic" }, runtimeNode, flow);
const syntheticDeferred = parseKiaPromotion({ _kia_promotion_test: true,
  payload: "kia-uvo-promotion state=deferred target=v3.13.0 updated_at=synthetic" }, runtimeNode, flow);
assert.equal(syntheticDeferred.payload.would_notify, false);
const syntheticFailure = parseKiaPromotion({ _kia_promotion_test: true,
  payload: "kia-uvo-promotion state=failed target=v3.13.0 updated_at=synthetic" }, runtimeNode, flow);
assert.equal(syntheticFailure.payload.would_notify, true);
const syntheticDuplicate = parseKiaPromotion({ _kia_promotion_test: true,
  payload: "kia-uvo-promotion state=failed target=v3.13.0 updated_at=synthetic-next" }, runtimeNode, flow);
assert.equal(syntheticDuplicate.payload.would_notify, false);
assert.equal(errors.length, promotionErrors + 3, "dry-run evaluates the same lifecycle without production alerts");

const compose = fs.readFileSync(path.resolve(here, "..", "..", "docker-compose.yml"), "utf8");
assert.match(compose, /\.\/homeassistant\/\.daily-update-trigger:\/run\/daily-update-trigger/);
assert.match(compose, /request-host-daily-update\.sh:\/opt\/request-host-daily-update\.sh:ro/);
assert.match(compose, /read-host-daily-update-result\.sh:\/opt\/read-host-daily-update-result\.sh:ro/);
assert.match(compose, /request-host-update-stage\.sh:\/opt\/request-host-update-stage\.sh:ro/);
assert.match(compose, /read-host-update-stage-result\.sh:\/opt\/read-host-update-stage-result\.sh:ro/);
assert.match(compose, /request-host-repository-dependency-update\.sh:\/opt\/request-host-repository-dependency-update\.sh:ro/);
assert.match(compose, /read-host-repository-dependency-update-result\.sh:\/opt\/read-host-repository-dependency-update-result\.sh:ro/);
assert.match(compose, /request-host-kia-uvo-update-check\.sh:\/opt\/request-host-kia-uvo-update-check\.sh:ro/);
assert.match(compose, /read-host-kia-uvo-update-result\.sh:\/opt\/read-host-kia-uvo-update-result\.sh:ro/);
assert.match(compose, /request-host-alexa-media-update\.sh:\/opt\/request-host-alexa-media-update\.sh:ro/);
assert.match(compose, /read-host-alexa-media-update-result\.sh:\/opt\/read-host-alexa-media-update-result\.sh:ro/);
assert.match(compose, /request-kia-uvo-codex-merge\.sh:\/opt\/request-kia-uvo-codex-merge\.sh:ro/);
assert.match(compose, /read-kia-uvo-codex-merge-result\.sh:\/opt\/read-kia-uvo-codex-merge-result\.sh:ro/);
assert.match(compose, /read-kia-uvo-promotion-result\.sh:\/opt\/read-kia-uvo-promotion-result\.sh:ro/);
assert.match(compose, /\.\/\.local-state\/kia-uvo-merge-trigger:\/run\/kia-uvo-merge-trigger/);
assert.match(compose, /kia-uvo-codex-merge:/);
assert.match(compose, /KIA_UVO_MERGE_PUSH=\$\{KIA_UVO_MERGE_PUSH:-true\}/);


// Exercise the serialized nodes only. No live exec, notifications or services.
const runStep = (id, msg) => new Function("msg", "node", "flow", node("daily_update_" + id).func)(msg, runtimeNode, flow);
for (const [slug, stage, next] of [
  ["offsite","offsite-backup","after_backup_in"],["dietpi","dietpi","core_request_in"],
  ["core","home-assistant-core","containers_request_in"],["containers","containers","codex_cli_request_in"],
  ["codex_cli","codex-cli","dependency_chain_in"],
]) {
  const base = "check_" + slug + "_";
  const prefix = slug === "dietpi" ? "" : slug + "_";
  const bound = node("daily_update_" + base + "boundary");
  assert.equal(bound.property,"_daily_update_test");
  assert.deepEqual(bound.wires,[["daily_update_"+base+"dry"],["daily_update_"+base+"out"]]);
  assert.deepEqual(node("daily_update_"+base+"out").links,["daily_update_"+next]);
  assert.deepEqual(node("daily_update_"+next).links,["daily_update_"+base+"out"]);
  for (const terminal of ["dry","hold_dry"]) assert.deepEqual(node("daily_update_"+base+terminal).links,["daily_update_dry_run_in"]);
  const id = "20000101T040100Z-23";
  const key = "daily_receipt_" + slug + "_v1";
  const reply = "host-update-request stage="+stage+" status=accepted request_id="+id;
  for (const [payload,code] of [[reply,1],[reply.replace("accepted","coalesced"),0],[reply+" invalid",0]]) {
    runStep(prefix+"request_ack",{payload,rc:{code}});
    assert.equal(flow.get(key),undefined);
  }
  const accept = () => runStep(prefix+"request_ack",{payload:reply,rc:{code:0},git_receipt_id:"20000101T040000Z-1"});
  accept();
  const accepted = structuredClone(flow.get(key));
  assert.equal(accepted.id,id);
  const stamp = new Date().toISOString();
  const line = "host-update stage="+stage+" status=success request_id="+id+" started_at="+stamp+
    " finished_at="+stamp+" stage="+stage+" stage_exit=0 mode=production"+
    (slug === "codex_cli" ? " codex-cli-update status=success action=current" : " readiness=ok")+
    (slug === "offsite" ? " reason=completed components=13 capture_verified=true remote_verified=true protected=true mqtt_coordination=not_installed" : "");
  const gate = (stage_line,code=0) => runStep(base+"check",{stage_line,rc:{code}}).release;
  assert.equal(gate(line,1),false);
  for (const bad of [line.replace(id,id+"0"),line+" stage_exit=0",line.replace("production","dry-run"),
    line.replace("stage_exit=0","stage_exit=1"),line.replace(stamp,"2000-01-01T00:00:00Z"),line+" request_id="+id]) {
    assert.equal(gate(bad),false);
  }
  if (slug !== "codex_cli") assert.equal(gate(line.replace("readiness=ok","readiness=unknown")),false);
  if (slug === "offsite") {
    for (const field of ["remote_verified=true","capture_verified=true","protected=true","components=13","mqtt_coordination=not_installed"]) {
      assert.equal(gate(line.replace(field,field+"0")),false);
    }
    assert.equal(gate(line+" success_receipt_error=1"),false);
  }
  const sample = payload => runStep(base+"sample",{payload,_daily_update_test:true});
  assert.equal(sample("reset"),null);
  for (const [input,expected] of [["invalid",false],["valid",true],["valid",false]]) {
    const sim = runStep(base+"check",sample(input));
    assert.equal(sim.release,expected);
    runStep("dry_run_terminal",sim);
    assert.equal(flow.get("daily_update_last_dry_run_v1").dispatched,false);
    assert.equal(flow.get("daily_update_last_dry_run_v1").simulated,true);
  }
  assert.deepEqual(flow.get(key),accepted);
  const parsed = runStep(prefix+"parse_result",{payload:line,rc:{code:0}})[1];
  assert.equal(runStep(base+"check",parsed).release,true);
  assert.equal(parsed.stage_line,undefined);
  accept();
  assert.equal(gate(line),false);
  if (slug === "core") {
    flow.set(key,accepted);
    const refused = line.replace("status=success","status=failed").replace("stage_exit=0","exit_code=1 stage_exit=1 reason=unsupported_icloud_core_version");
    const reason = "unsupported_icloud_core_version";
    for (const [i, bad] of [
      refused.replace("exit_code=1 ", ""), refused.replace("stage_exit=1 ", ""),
      refused.replace("exit_code=1", "exit_code=2"), refused.replaceAll("=1 ", "=0 "),
      refused.replaceAll("=1 ", "=256 "), refused.replace(reason,"unsupported_unknown"),
    ].entries()) {
      const fresh = "20000101T040100Z-" + (31+i);
      const payload = bad.replace(id,fresh);
      flow.set(key,{...accepted,id:fresh,used:false});
      assert.equal(runStep(prefix+"parse_result",{payload,rc:{code:0}})[1],null);
      assert.equal(runStep(base+"check",{stage_line:payload,rc:{code:0},
        payload:{released_after_gate:payload.includes(reason)?reason:"unsupported_unknown"}}).release,false);
    }
    flow.set(key,accepted);
    assert.equal(gate(refused),false);
    assert.equal(runStep(base+"check",runStep(prefix+"parse_result",{payload:refused,rc:{code:0}})[1]).release,true);
  }
}
assert.equal(JSON.parse(node("daily_update_dependency_policy").rules[0].to).auto_apply,false);
for (const reason of ["residential_heavy_work_deferred","backup_prerequisites_missing"]) {
  const payload = "repository-dependency-update package=demo status=deferred request_id=1 reason="+reason;
  assert.deepEqual(runStep("dependency_parse_result",{payload}),[null,null,null]);
  assert.equal(flow.get("repository_dependency_last_result_v1").reason,reason);
}
for (const origin of ["manual","unknown"]) {
  assert.equal(prepareOffsite({payload:{event:"git_backup_completed",status:"success",origin,reason:"none",
    finished_at:new Date().toISOString(),request_id:"20000101T040000Z-1"}},runtimeNode,flow),null);
}
console.log("Daily host update flow contracts are valid");
