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
assert.deepEqual(node("daily_update_offsite_git_in").links, ["git_backup_daily_update_out","git_backup_copy_out"]);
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
  // The 06:40 Omada AP check only reads the official versions; it has no install path.
  // The 06:55 Codex models stage only moves model names forward inside each category.
  ["daily_update_inventory_apply_schedule", "daily_update_vpn_key_daily", "daily_update_eva_exposure_daily", "daily_update_codex_models_daily", "daily_update_tailscale_daily", "daily_update_vault_daily", "daily_update_omada_ap_daily"],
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
assert.equal(node("daily_update_containers_request_host").addpay, "");
assert.equal(node("daily_update_containers_read_result").command, "/opt/read-host-update-stage-result.sh containers");
assert.equal(node("daily_update_codex_cli_request_host").command, "/opt/request-host-update-stage.sh codex-cli");
assert.equal(node("daily_update_codex_cli_request_host").addpay, "");
assert.equal(node("daily_update_codex_cli_read_result").command, "/opt/read-host-update-stage-result.sh codex-cli");
assert.deepEqual(node("daily_update_codex_cli_route_test").wires, [
  ["daily_update_codex_cli_request_test_out"],
  ["daily_update_codex_cli_queue_out"],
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
assert.equal(prepare({payload:{event:"offsite_backup_completed",status:"success"}},runtimeNode,flow),null);
const preparedTest = prepare(
  { _daily_update_test: true, payload: { event: "offsite_backup_completed", status: "success", test_mode: true } },
  runtimeNode,
  flow,
);
assert.equal(preparedTest.payload.test_mode, true);

const offsiteSlot = Date.parse("2026-12-18T04:00:00Z");
const offsiteStart = Date.parse("2026-12-18T04:01:05Z");
let offsiteNow = offsiteStart;
class OffsiteClock extends Date {
  static now() { return offsiteNow; }
}
const offsiteFn = id => new Function("msg", "node", "flow", "Date", node("daily_update_" + id).func);
const prepareOffsite = (msg, node, flow) => offsiteFn("offsite_prepare")(msg, node, flow, OffsiteClock);
const offsiteErrors = [];
const offsiteRuntimeNode = { ...runtimeNode, error(value) { offsiteErrors.push(value); } };
assert.equal(prepareOffsite(
  { payload: { event: "git_backup_completed", status: "failed" } }, offsiteRuntimeNode, flow,
), null);
const parseOffsite = (msg, node, flow) => offsiteFn("offsite_parse_result")(msg, node, flow, OffsiteClock);
const ackOffsite = (msg, node, flow) => offsiteFn("offsite_request_ack")(msg, node, flow, OffsiteClock);
const doneOffsite = (msg, node, flow) => offsiteFn("offsite_request_complete")(msg, node, flow, OffsiteClock);
const gitId="20261218T040001Z-41", stageId="20261218T040100Z-42";
for (const scenario of ["normal","copy","receiptBeforeBridge","copyBeforeReturn","receiptBeforeAck","failureBeforeBridge","failureBeforeSuccess","interleavedFailures","correctedEarlyFailure","otherFailureBeforeBridge","errorExit","copyErrorExit","duplicateExit","zeroExit","lost","coalesced","wrong","wrongGit","noAck","noReturn","failure","badReceipt","reversed","late","terminal","stderr","missingBinding","badRead","badToken","interrupted","expired","lateReopen","absoluteDeadline","expiryInTransit","legacyUsed"]) {
  offsiteNow = offsiteStart;
  const local=new Map();
  const ctx={get:(k,s)=>local.get(s+k),set:(k,v,s)=>local.set(s+k,structuredClone(v))};
  const copy=["copy","copyBeforeReturn","copyErrorExit"].includes(scenario);
  const msg={copy_only:copy,git_slot:offsiteSlot,git_deadline:offsiteNow+60000,payload:{origin:"scheduled",request_id:gitId,
    event:copy?"git_backup_deferred_copy":"git_backup_completed",status:copy?"deferred":"success",
    reason:copy?"validation_busy":"none",bridge_deferred:copy}};
  const now=new Date(offsiteNow).toISOString();
  const request=prepareOffsite(structuredClone(msg),offsiteRuntimeNode,ctx);
  assert.equal(request.payload.source,copy?"git_deferred":"git_backup");
  assert.equal(prepareOffsite(structuredClone(msg),offsiteRuntimeNode,ctx),null);
  const ack=()=>ackOffsite({...request,payload:"host-update-request stage=offsite-backup status="+(scenario==="coalesced"?"coalesced":"accepted")+" request_id="+stageId},offsiteRuntimeNode,ctx);
  const done=()=>doneOffsite({...request,payload:{code:scenario==="failure"?1:0}},offsiteRuntimeNode,ctx);
  const earlyReceipt = ["receiptBeforeBridge", "copyBeforeReturn", "receiptBeforeAck", "failureBeforeBridge", "failureBeforeSuccess", "interleavedFailures", "correctedEarlyFailure", "otherFailureBeforeBridge"].includes(scenario);
  if(["reversed", "receiptBeforeAck"].includes(scenario)) done();
  if(!["noAck", "receiptBeforeBridge", "receiptBeforeAck", "failureBeforeBridge", "failureBeforeSuccess", "interleavedFailures", "correctedEarlyFailure", "otherFailureBeforeBridge"].includes(scenario)) ack();
  if(!["reversed", "noReturn"].includes(scenario) && !earlyReceipt) done();
  if(scenario==="stderr") new Function("msg","node","flow",node("daily_update_offsite_request_error").func)({...request,payload:"synthetic"},offsiteRuntimeNode,ctx);
  const restored=new Map(JSON.parse(JSON.stringify([...local])));
  if(scenario==="lost") restored.clear();
  const after={get:(k,s)=>restored.get(s+k),set:(k,v,s)=>restored.set(s+k,v)};
  let receipt="host-update stage=offsite-backup status=success request_id="+stageId+" started_at="+now+" finished_at="+now+
    " git_request="+gitId+" git_status="+(copy?"deferred":"success")+" stage=offsite-backup stage_exit=0 components=13 recorder_included=true capture_verified=true remote_verified=true protected=true reason=completed mqtt_coordination=verified readiness=ok mode=production";
  if(scenario==="reversed") receipt=receipt.replace("components=13","components=14");
  if(scenario==="wrong") receipt=receipt.replace(stageId,stageId+"2");
  if(scenario==="wrongGit") receipt=receipt.replace(gitId,gitId+"2");
  if(scenario==="badReceipt") receipt+=" success_receipt_error=unavailable";
  const contradiction = ["errorExit", "copyErrorExit", "duplicateExit", "zeroExit"].includes(scenario);
  if (scenario === "errorExit" || scenario === "copyErrorExit") receipt += " exit_code=75";
  if (scenario === "duplicateExit") receipt += " exit_code=0 exit_code=75";
  if (scenario === "zeroExit") receipt += " exit_code=0";
  if(scenario==="late") receipt=receipt.replace(now,"2020-01-01T00:00:00Z");
  if(scenario==="terminal") parseOffsite({payload:receipt.replace("status=success","status=failed"),rc:{code:0}},offsiteRuntimeNode,after);
  if(scenario==="missingBinding") receipt=receipt.replace(" git_request="+gitId,"");
  const earlyFailure = ["failureBeforeBridge", "failureBeforeSuccess", "interleavedFailures", "correctedEarlyFailure", "otherFailureBeforeBridge"].includes(scenario);
  let initialReceipt = earlyFailure ? receipt.replace("status=success", "status=failed") : receipt;
  if (scenario === "otherFailureBeforeBridge") initialReceipt = initialReceipt.replace(stageId, stageId + "8");
  const terminalReceipt = scenario === "failureBeforeBridge" ? initialReceipt : receipt;
  if (earlyReceipt) {
    if (scenario === "correctedEarlyFailure") {
      const incomplete = initialReceipt.replace("finished_at="+now, "finished_at=invalid");
      assert.equal(parseOffsite({payload:incomplete,rc:{code:0}},offsiteRuntimeNode,ctx)[1], null, scenario);
    }
    assert.equal(parseOffsite({payload:initialReceipt,rc:{code:0}},offsiteRuntimeNode,ctx)[1], null, scenario);
    if (scenario === "interleavedFailures") {
      const unrelated = initialReceipt.replace(stageId, stageId + "9");
      assert.equal(parseOffsite({payload:unrelated,rc:{code:0}},offsiteRuntimeNode,ctx)[1], null, scenario);
    }
    if (scenario !== "copyBeforeReturn") ack();
    if (scenario !== "receiptBeforeAck") done();
    // Both the first observation and the later acceptance survive a context reload.
    restored.clear();
    for (const [key, value] of local) restored.set(key, structuredClone(value));
  }
  const read = (line=terminalReceipt,rc={code:0}) => parseOffsite({payload:line,rc},offsiteRuntimeNode,after)[1];
  const stateKey = "offsite_intent_v2", displayKey = "offsite_backup_last_result_v1";
  const active = () => after.get(stateKey,"persistent");
  const display = () => after.get(displayKey,"persistent");
  const reload = () => {
    const saved = JSON.parse(JSON.stringify([...restored]));
    restored.clear();
    for (const [key, value] of saved) restored.set(key,value);
  };
  if (scenario==="badRead") assert.equal(read(receipt,{code:1}),null);
  if (scenario==="badToken") assert.equal(read(receipt+" invalid"),null);
  if (scenario==="lateReopen") offsiteNow=Date.parse("2026-12-18T19:00:00Z");
  if (scenario==="absoluteDeadline") {
    offsiteNow=Date.parse("2026-12-18T05:00:00Z");
    const finished=receipt.replace("finished_at="+now,"finished_at=2026-12-18T04:58:00Z");
    assert.equal(read(finished),null,"the cutoff allows no daytime handoff even from a fresh copy");
    assert.equal(display().status,"success");
    continue;
  }
  if (scenario==="expired") offsiteNow+=10*60_000;
  if (scenario==="legacyUsed") {
    after.set(stateKey,{...active(),phase:"verified",used:true},"persistent");
    reload();
  }
  const output=read();
  if (["failureBeforeBridge", "failureBeforeSuccess", "interleavedFailures", "correctedEarlyFailure"].includes(scenario)) {
    assert.equal(after.get("offsite_intent_v2", "persistent").phase, "blocked");
    assert.equal(parseOffsite({payload:receipt},offsiteRuntimeNode,after)[1], null, scenario);
  }
  if (["terminal","failureBeforeBridge","failureBeforeSuccess","interleavedFailures","correctedEarlyFailure"].includes(scenario)) {
    const failure=display();
    assert.equal(failure.status,"failed");
    restored.delete("persistent"+displayKey); // Interrupt between writes to the intent and display.
    reload();
    assert.equal(read(receipt),null);
    assert.deepEqual(display(),failure);
  }
  if (contradiction) {
    assert.equal(output, null, scenario);
    assert.equal(after.get("offsite_intent_v2", "persistent").phase, "blocked");
    assert.equal(after.get("offsite_backup_last_result_v1", "persistent").status, "failed");
  } else if (["normal","reversed","receiptBeforeBridge","receiptBeforeAck","otherFailureBeforeBridge","badRead","badToken","interrupted","expiryInTransit","legacyUsed"].includes(scenario)) {
    assert.ok(output, scenario);
    assert.equal(output.offsite_release,true);
    const check = msg => offsiteFn("check_offsite_check")(msg,runtimeNode,after,OffsiteClock);
    const dispatch = msg => offsiteFn("prepare_request")(msg,runtimeNode,after,OffsiteClock);
    const bridge = msg => offsiteFn("request_ack")(msg,runtimeNode,after,OffsiteClock);
    const dietpiId="20261218T040105Z-43";
    const acceptedReply="host-update-request stage=dietpi status=accepted request_id="+dietpiId;
    assert.equal(dispatch(structuredClone(output)),null,"the downstream gate must validate the bound proof");
    if (scenario==="interrupted") {
      reload(); // After proof persistence, before the first output reaches the gate.
      assert.equal(active().phase,"verified");
      assert.equal(check(read()).release,true);
      reload(); // After the gate, before its output reaches the request.
    }
    const checked=check(read());
    assert.equal(checked.release,true);
    if (scenario==="expiryInTransit") {
      offsiteNow+=10*60_000;
      assert.equal(dispatch(checked),null,"the cutoff is rechecked just before dispatch");
      continue;
    }
    const dispatched=dispatch(checked);
    assert.equal(dispatched.payload.event,"daily_update_requested");
    assert.equal(active().phase,"dispatching");
    reload(); // After dispatching, only a matching host proof or ACK can reconcile.
    assert.equal(read(),null);
    assert.equal(dispatch(checked),null);
    bridge({...dispatched,payload:acceptedReply.replace("accepted","coalesced"),rc:{code:0}});
    bridge({...dispatched,payload:acceptedReply,offsite_request:"different",rc:{code:0}});
    assert.equal(active().phase,"dispatching");
    if (scenario==="interrupted") {
      const proof="host-update stage=dietpi status=running request_id="+dietpiId+" started_at="+now+
        " offsite_request="+stageId+" git_request="+gitId;
      const dietpiRead = (payload,rc={code:0}) => offsiteFn("parse_result")({payload,rc},runtimeNode,after,OffsiteClock);
      for (const invalid of [proof.replace(stageId,stageId+"9"),proof.replace(gitId,gitId+"9"),proof+" git_request="+gitId]) {
        dietpiRead(invalid);
        assert.equal(active().phase,"dispatching");
      }
      dietpiRead(proof,{code:1});
      assert.equal(active().phase,"dispatching");
      const saved = active();
      for (const phase of ["accepted","verified","dispatching"]) {
        // The filesystem cache can roll back prior intent writes while the
        // locked worker's own receipt survives independently.
        restored.delete("persistentdaily_receipt_dietpi_v1");
        after.set(stateKey,{...saved,phase,...(phase==="accepted"?{receipt:undefined,releaseDeadline:undefined}: {})},"persistent");
        reload();
        dietpiRead(proof);
        assert.equal(active().phase,"released");
        assert.equal(after.get("daily_receipt_dietpi_v1","persistent").id,dietpiId);
      }
      after.set(stateKey,{...active(),phase:"dispatching"},"persistent"); // Crash after DietPi receipt persistence.
      reload();
      dietpiRead(proof);
    } else bridge({...dispatched,payload:acceptedReply,rc:{code:0}});
    assert.equal(active().phase,"released");
    assert.equal(after.get("daily_receipt_dietpi_v1","persistent").offsite,stageId);
  } else if(copy) {
    assert.ok(output, scenario);
    assert.equal(output.offsite_release,false);
    assert.equal(prepare(output,runtimeNode,after),null);
  } else {
    assert.equal(output,null,scenario);
    if (["expired","lateReopen"].includes(scenario)) {
      assert.equal(active().phase,"verified");
      assert.equal(display().status,"success");
    }
    if (["badReceipt","missingBinding","wrongGit","late"].includes(scenario)) {
      assert.equal(active().phase,"accepted",scenario);
      const repaired="host-update stage=offsite-backup status=success request_id="+stageId+" started_at="+now+" finished_at="+now+
        " git_request="+gitId+" git_status=success stage_exit=0 components=13 recorder_included=true capture_verified=true remote_verified=true protected=true reason=completed mqtt_coordination=verified readiness=ok mode=production";
      assert.ok(read(repaired),scenario);
    }
  }
  assert.equal(read(),null);
}
{
  const claimGitCycle = new Function("msg", "node", "flow", "Date", node("git_backup_cycle").func);
  for (const copyOnly of [false, true]) {
    const state = new Map();
    const ctx = { get: (key, store) => state.get(store+key),
      set: (key, value, store) => state.set(store+key, structuredClone(value)) };
    offsiteNow = offsiteSlot + (copyOnly ? 20*60_000-1 : 2*60_000);
    const msg = {
      git_slot: offsiteSlot + (copyOnly ? 59_999 : 1),
      copy_limits: { window: 20*60_000, fresh: 90_000 },
      payload: {
        event: copyOnly ? "git_backup_deferred_copy" : "git_backup_completed",
        status: copyOnly ? "deferred" : "success",
        reason: copyOnly ? "validation_busy" : "none", bridge_deferred: copyOnly,
        origin: "scheduled", request_id: gitId, finished_at: new Date(offsiteNow-1000).toISOString(),
      },
    };
    const bound = claimGitCycle(structuredClone(msg), offsiteRuntimeNode, ctx, OffsiteClock);
    assert.equal(bound.git_slot, offsiteSlot, "scheduler jitter uses the canonical nightly slot");
    const request = prepareOffsite(bound, offsiteRuntimeNode, ctx);
    assert.equal(request.payload.source, copyOnly ? "git_deferred" : "git_backup");
    assert.equal(claimGitCycle({...msg, payload: {...msg.payload, request_id: stageId}}, offsiteRuntimeNode, ctx, OffsiteClock),null);
    state.clear();
    assert.equal(claimGitCycle({...msg, git_slot: offsiteSlot+60_000}, offsiteRuntimeNode, ctx, OffsiteClock),null);
    assert.equal(claimGitCycle({...msg, payload: {...msg.payload, origin: "manual"}}, offsiteRuntimeNode, ctx, OffsiteClock),null);
    msg.payload.finished_at = new Date(offsiteNow-msg.copy_limits.fresh).toISOString();
    assert.equal(claimGitCycle(msg, offsiteRuntimeNode, ctx, OffsiteClock),null);
    offsiteNow = offsiteSlot+20*60_000;
    msg.payload.finished_at = new Date(offsiteNow-1000).toISOString();
    assert.equal(claimGitCycle(msg, offsiteRuntimeNode, ctx, OffsiteClock),null);
    assert.equal(state.size,0,"rejected slots and expired receipts do not reserve the cycle");
  }
  offsiteNow=offsiteStart;
}
{
  const candidate = {copy_only:false,git_slot:offsiteSlot,payload:{
    event:"git_backup_completed",status:"success",reason:"none",origin:"scheduled",request_id:gitId
  }};
  offsiteNow=offsiteSlot+20*60_000;
  assert.equal(prepareOffsite({...candidate,git_deadline:offsiteNow+1},offsiteRuntimeNode,flow),null);
  offsiteNow=offsiteStart;
  assert.equal(prepareOffsite({...candidate,git_slot:offsiteSlot-3600_000,git_deadline:offsiteNow+1},offsiteRuntimeNode,flow),null);
}
for (const [components, status] of [["13", "success"], ["14", "success"], ["12", "failed"], ["15", "failed"], ["", "failed"]]) {
  const sample = parseOffsite({ _offsite_backup_test: true,
    payload: "offsite-backup status=success request_id=count-" + components + " components=" + components
      + " capture_verified=true remote_verified=true protected=true mqtt_coordination=not_installed",
  }, offsiteRuntimeNode, flow);
  assert.equal(sample[0].payload.status, status, "components=" + components);
}
assert.deepEqual(node("daily_update_offsite_release").wires,[["daily_update_offsite_success_out"],["daily_update_offsite_copy_done"]]);
for (const state of ["verified", "failed", "unknown", ""]) {
  const sample = parseOffsite({ _offsite_backup_test: true,
    payload: "offsite-backup status=success request_id=coordination-" + (state || "missing")
      + " components=13 recorder_included=true capture_verified=true remote_verified=true protected=true"
      + (state ? " mqtt_coordination=" + state : ""),
  }, offsiteRuntimeNode, flow);
  assert.equal(sample[0].payload.status, state === "verified" ? "success" : "failed");
  assert.equal(sample[0].payload.mqtt_coordination, state || "unknown");
  assert.equal(sample[1], null, "manual result follows the shared dry-run path");
}
// Replay the physical inject through the actual wires. Only the operations
// of Node-RED's pure inject, function, link and switch nodes are simulated.
function replayDailyInject(id, editInput = () => {}) {
  const inject = node(id);
  assert.equal(inject.type,"inject");
  const msg = Object.fromEntries(inject.props.map(({p,v=inject.payload,vt=inject.payloadType}) => {
    assert.ok(["str","json","bool"].includes(vt));
    return [p, vt==="str"?v:JSON.parse(v)];
  }));
  editInput(msg);
  const visits=[inject.id], memory=new Map();
  const context={
    get(key,store="memoryOnly") { assert.equal(store,"memoryOnly"); return memory.get(key); },
    set(key,value,store="memoryOnly") { assert.equal(store,"memoryOnly"); memory.set(key,structuredClone(value)); },
  };
  const runtime={status(){},error:assert.fail,warn:assert.fail};
  const deliver = (targets,message) => {
    for (const target of targets) {
      const next = node(target);
      visits.push(next.id);
      if (next.type==="function") {
        const result = new Function("msg","node","flow",next.func)(message,runtime,context);
        const outputs = Array.isArray(result)?result:[result];
        outputs.forEach((output,index) => { if (output) deliver(next.wires[index],output); });
      } else if (next.type==="switch") {
        assert.equal(next.propertyType,"msg");
        const value=message[next.property];
        const index=next.rules.findIndex(rule=>rule.t==="else" ||
          rule.t==="true" && value===true || rule.t==="false" && value===false);
        if (index>=0) deliver(next.wires[index],message);
      } else if (next.type==="link in" || next.type==="link out") {
        deliver(next.type==="link in"?next.wires[0]:next.links,message);
      } else assert.fail("A manual update reached a side-effect node: "+next.id);
    }
  };
  deliver(inject.wires[0],msg);
  return {visits,msg,terminal:memory.get("daily_update_last_dry_run_v1")};
}

const visualOffsite = replayDailyInject("daily_update_offsite_test_success");
const gates = ["offsite_test_success","offsite_parse_result","offsite_release","check_offsite_check",
  "check_offsite_authorized","check_offsite_boundary","prepare_request","route_test",
  "request_test_out","dry_run_terminal"].map(id=>"daily_update_"+id);
assert.deepEqual(visualOffsite.visits.filter(id=>gates.includes(id)),gates);
assert.ok(!visualOffsite.visits.includes("daily_update_offsite_result_test_out"));
assert.equal(visualOffsite.terminal.simulated,true);
assert.equal(visualOffsite.terminal.dispatched,false);
assert.equal(visualOffsite.terminal.apt_commands_sent,false);
assert.equal(visualOffsite.msg.offsite_receipt_fixture.intent.phase,"dispatching");
for (const reject of [
  msg => { msg.offsite_receipt_fixture.intent.git += "9"; },
  msg => { msg.offsite_receipt_fixture.now += 10*60_000; },
  msg => { msg.rc.code=1; },
]) {
  const blocked=replayDailyInject("daily_update_offsite_test_success",reject);
  assert.ok(blocked.visits.includes("daily_update_offsite_parse_result"));
  assert.ok(!blocked.visits.includes("daily_update_prepare_request"));
  assert.equal(blocked.terminal,undefined);
}

const visualCore = replayDailyInject("daily_update_check_dietpi_valid");
const coreGates = ["check_dietpi_valid","check_dietpi_sample","check_dietpi_check","check_dietpi_authorized",
  "check_dietpi_boundary","core_prepare","core_route_test","core_request_test_out","dry_run_terminal"]
  .map(id=>"daily_update_"+id);
assert.deepEqual(visualCore.visits.filter(id=>coreGates.includes(id)),coreGates);
assert.equal(visualCore.terminal.simulated,true);
assert.equal(visualCore.terminal.dispatched,false);
assert.equal(visualCore.terminal.home_assistant_core_update_sent,false);

const offsiteFailureCount = offsiteErrors.length;
assert.deepEqual(parseOffsite({
  payload: "offsite-backup status=failed request_id=prod-fail components=13 recorder_included=true capture_verified=true remote_verified=false protected=true",
}, offsiteRuntimeNode, flow), [null, null]);
assert.equal(offsiteErrors.length, offsiteFailureCount + 1);
const offsiteSynthetic = parseOffsite({
  _offsite_backup_test: true,
  payload: "offsite-backup status=success request_id=test-ok components=13 recorder_included=true capture_verified=true remote_verified=true protected=true mqtt_coordination=verified",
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
assert.deepEqual(coreSuccess,[null,null],"a historical Core receipt has no DietPi binding");
// A compatibility gate refuses the Core image before any change: alert, and still let
// the other containers update. A real failure keeps holding them.
const coreGate = parseCore(
  { payload: "host-update stage=home-assistant-core status=failed request_id=core-gate exit_code=1 stage_exit=1 reason=unsupported_icloud_core_version" },
  runtimeNode,
  flow,
);
assert.equal(coreGate[0], null);
assert.equal(coreGate[1],null,"the compatibility exception also requires the Core worker binding");
assert.match(errors.at(-1), /host_update_stage_failed stage=home-assistant-core .* reason=unsupported_icloud_core_version/);
const readyFailure = parseCore(
  { payload: "host-update stage=home-assistant-core status=failed request_id=core-ready stage_exit=1 reason=validation_failed readiness=ok" },
  runtimeNode,
  flow,
);
assert.deepEqual(readyFailure, [null, null]);
// Services confirmed ready: not urgent, the observer may hold only the phone push until morning.
assert.equal(errorMessages.at(-1).observer_alert.push_timing, "morning");
assert.equal(errorMessages.at(-1).observer_alert.audience, "owner");
const coreFailure = parseCore(
  { payload: "host-update stage=home-assistant-core status=failed request_id=core-failed stage_exit=1 reason=validation_failed" },
  runtimeNode,
  flow,
);
assert.deepEqual(coreFailure, [null, null]);
assert.match(errors.at(-1), /reason=validation_failed/);
const parseCodexCli = new Function("msg", "node", "flow", node("daily_update_codex_cli_parse_result").func);
const alertCount = errorMessages.length;
const codexCliTestFailure = parseCodexCli(
  { _daily_update_test: true, payload: "host-update stage=codex-cli status=failed request_id=test-codex stage_exit=70 failure_stage=verify readiness=ok mode=production" },
  runtimeNode,
  flow,
);
assert.equal(codexCliTestFailure[0].payload.status, "failed");
assert.equal(codexCliTestFailure[0].payload.failure_stage, "verify");
assert.equal(codexCliTestFailure[1], null);
assert.equal(errorMessages.length, alertCount, "TESTE never sends an Eva alert");
for (const [readiness, audience, timing] of [
  ["ok", "eva", "morning"], ["unknown", "owner", "now"], ["degraded:node_red", "owner", "now"],
]) {
  const payload = "host-update stage=codex-cli status=failed request_id=codex-" + readiness +
    " stage_exit=70 failure_stage=verify readiness=" + readiness + " mode=production";
  assert.deepEqual(parseCodexCli({payload}, runtimeNode, flow), [null,null]);
  assert.equal(errorMessages.at(-1).observer_alert.audience, audience);
  assert.equal(errorMessages.at(-1).observer_alert.push_timing, timing);
}
const parseContainers = new Function("msg", "node", "flow", node("daily_update_containers_parse_result").func);
assert.deepEqual(parseContainers({
  payload:"host-update stage=containers status=failed request_id=containers-ready stage_exit=70 readiness=ok mode=production",
}, runtimeNode, flow), [null,null]);
assert.equal(errorMessages.at(-1).observer_alert.audience, "owner");
for (const slug of ["core","containers","codex_cli"]) {
  assert.doesNotMatch(node("daily_update_check_"+slug+"_check").func,/const token of/);
}
const codexCliSuccess = parseCodexCli(
  { payload: "host-update stage=codex-cli status=success request_id=codex-success stage_exit=0" },
  runtimeNode,
  flow,
);
assert.equal(codexCliSuccess[0], null);
assert.equal(codexCliSuccess[1], null,"an unbound legacy/manual result is only for display");

// Replaying a DietPi read repairs the handoff independently of health dedupe.
{
  const at=Date.parse("2026-12-18T04:05:00Z"), end=at+3*60_000;
  const dietpiId="20261218T040500Z-43", coreId="20261218T040805Z-44";
  const start=new Date(at).toISOString(), finish=new Date(end).toISOString();
  const stamps=" started_at="+start+" finished_at="+finish;
  const binding=" offsite_request="+stageId+" git_request="+gitId;
  const components=" pkg_dropbear=held pkg_dropbear_bin=held pkg_bluez=unchanged pkg_libtomcrypt1=changed pkg_docker_ce=unchanged pkg_docker_ce_cli=unchanged pkg_docker_ce_rootless_extras=unchanged pkg_containerd_io=unchanged pkg_docker_compose_plugin=unchanged pkg_docker_buildx_plugin=unchanged pkg_docker_model_plugin=unchanged";
  const receipt="host-update stage=dietpi status=success request_id="+dietpiId+stamps+binding+
    " stage=dietpi stage_exit=0 readiness=ok mode=production"+components;
  const coreStart=new Date(end+5000).toISOString();
  const coreEnd=new Date(end+6000).toISOString();
  const corePrefix="host-update stage=home-assistant-core status=";
  const coreIdent=" request_id="+coreId+" started_at="+coreStart;
  const coreBinding=" dietpi_request="+dietpiId+binding;
  const running=corePrefix+"running"+coreIdent+coreBinding;
  const terminal=corePrefix+"success"+coreIdent+" finished_at="+coreEnd+coreBinding+
    " stage=home-assistant-core stage_exit=0 readiness=ok mode=production image_homeassistant=current";
  const context = new Map();
  const store={get:(key,where)=>context.get(where+" "+key),
    set:(key,value,where)=>context.set(where+" "+key,structuredClone(value))};
  const key="daily_receipt_dietpi_v1", coreKey="daily_receipt_core_v1", claim="daily_core_handoff_v1";
  const ack={id:dietpiId,at,offsite:stageId,git:gitId,used:false};
  const get=key=>store.get(key,"persistent");
  const set=(key,value)=>store.set(key,value,"persistent");
  const step = (name,msg) => offsiteFn(name)(msg,runtimeNode,store,OffsiteClock);
  const coreRead = (payload="",code=0) => step("core_parse_result",{payload,rc:{code}});
  const dietpiRead = (payload=receipt) => step("parse_result",{payload,rc:{code:0}})[1];
  const prepareCore = msg => step("core_prepare",msg);
  const check = (message=dietpiRead()) => step("check_dietpi_check",message);
  const restart = () => {
    for (const key of context.keys()) if (key.startsWith("memoryOnly ")) context.delete(key);
  };
  const reset = () => {context.clear();set(key,ack);offsiteNow=end+60_000;};

  reset();
  assert.ok(dietpiRead()); // Crash after status persistence, before the gate.
  const status = get("host_update_dietpi_last_result_v1");
  restart();
  coreRead("",1);
  assert.equal(check().release,false,"a failed Core read after restart cannot clear the handoff");
  coreRead();
  assert.equal(check().release,true);
  assert.deepEqual(get("host_update_dietpi_last_result_v1"),status,"replay leaves the deduplicated status alone");
  restart(); // The DietPi check verified the receipt but the request has not run.
  assert.equal(get(key).used,true);
  assert.equal(check().release,false,"a fresh Core read is required after restart");
  coreRead();
  assert.equal(check(dietpiRead(receipt.replace("finished_at="+finish,"finished_at="+coreEnd))).release,false,
    "a new finish time cannot replace the already verified receipt");
  assert.equal(check(dietpiRead(receipt.replace("pkg_dropbear=held","pkg_dropbear=unchanged"))).release,false,
    "an altered receipt cannot replace the proof even with the same ID and finish time");
  const dispatched = prepareCore(check());
  assert.equal(dispatched.payload.stage,"home-assistant-core");
  assert.equal(get(claim).phase,"dispatching");
  restart();
  coreRead();
  assert.equal(check().release,false,"a lost ACK is held even if the result is still absent");
  step("core_request_ack",{...dispatched,payload:"host-update-request stage=home-assistant-core status=coalesced request_id="+coreId,rc:{code:0}});
  assert.equal(get(claim).phase,"dispatching");
  for (const rejected of [running.replace(dietpiId,dietpiId+"9"),running.replace(gitId,gitId+"9")]) {
    coreRead(rejected);
    assert.equal(get(claim).phase,"dispatching");
  }
  coreRead(running);
  assert.equal(get(claim).phase,"released");
  assert.equal(get(coreKey).id,coreId);
  assert.ok(coreRead(terminal)[1],"the exact terminal state keeps the Core→containers path intact");

  const compatibilityBlock = corePrefix+"failed"+coreIdent+" finished_at="+coreEnd+" exit_code=65"+coreBinding+
    " stage=home-assistant-core stage_exit=65 readiness=ok mode=production reason=unsupported_icloud_core_version";
  for (const outcome of [terminal, compatibilityBlock]) {
    reset();
    coreRead(running);
    assert.equal(get(coreKey).id,coreId);
    assert.deepEqual(coreRead(outcome,1),[null,null],"a failed poll cannot forward the terminal result");
    assert.equal(get(coreKey).used,false);
    assert.ok(coreRead(outcome)[1],"the verified terminal read can follow a failed read of the same outcome");
    restart(); // The parser recorded the outcome before the gate could consume it.
    assert.deepEqual(coreRead(outcome,1),[null,null]);
    const replay = coreRead(outcome)[1];
    assert.ok(replay,"a terminal result can be recovered before the gate has consumed it");
    step("containers_parse_result",{payload:"",rc:{code:0}});
    assert.equal(step("check_core_check",replay).release,true);
    assert.equal(get(coreKey).used,true);
    const afterCheck=coreRead(outcome)[1];
    assert.ok(afterCheck,"confirmation and dispatch are separate");
    const dispatch=step("containers_prepare",{...step("check_core_check",afterCheck),_msgid:"f001"});
    assert.ok(dispatch);
    const accepted="host-update-request stage=containers status=accepted request_id="+dispatch.bound_request_id+
      " parent_request="+dispatch.bound_parent+" deadline_ms="+dispatch.bound_deadline;
    step("containers_request_ack",{...dispatch,payload:accepted,rc:{code:0}});
    assert.equal(step("check_core_check",coreRead(outcome)[1]).release,false,"the accepted claim blocks another dispatch");

    for (const late of [Date.parse(coreEnd)+10*60_000,Date.parse("2026-12-18T06:00:00Z"),Date.parse("2026-12-18T19:00:00Z")]) {
      reset();
      coreRead(running);
      const proof = coreRead(outcome)[1];
      assert.ok(proof);
      offsiteNow=late;
      assert.deepEqual(coreRead(outcome),[null,null],"a pending receipt cannot release the next stage after the night window");
      assert.equal(step("check_core_check",proof).release,false,"the gate also checks the window at consumption");
      assert.equal(get(coreKey).used,false,"an expired receipt does not consume the remaining plan");
    }
  }

  reset();
  const nearCutoff = terminal.replace(coreStart,"2026-12-18T05:58:00.000Z")
    .replace(coreEnd,"2026-12-18T05:59:00.000Z");
  offsiteNow=Date.parse("2026-12-18T05:59:30Z");
  const beforeCutoff = coreRead(nearCutoff)[1];
  assert.ok(beforeCutoff,"the last minute of the night window can still release");
  offsiteNow=Date.parse("2026-12-18T06:00:00Z");
  assert.deepEqual(coreRead(nearCutoff),[null,null],"03:00 BRT closes the window even for a fresh result");
  assert.equal(step("check_core_check",beforeCutoff).release,false);

  reset();
  context.delete("persistent "+key);
  coreRead(running); // Core result arrives before DietPi acknowledgement is recovered.
  assert.equal(get(coreKey),undefined);
  coreRead("",1);
  coreRead(); // Failed or empty reads do not erase the earlier same-cycle observation.
  set(key,ack);
  assert.equal(check().release,false,"an existing running receipt forbids another signal");
  coreRead(running);
  assert.equal(get(coreKey).dietpi,dietpiId);
  assert.equal(get(claim).phase,"released");

  reset();
  assert.deepEqual(coreRead(terminal.replace(coreBinding,"")),[null,null]);
  assert.equal(check().release,false,"a same-cycle unbound Core result cannot prove the request is idle");
  for (const [finished, observe] of [
    [finish,"2026-12-18T19:00:00Z"],
    [finish,"2026-12-18T04:18:00Z"],
    ["2026-12-18T05:58:00Z","2026-12-18T06:00:00Z"],
  ]) {
    reset();
    offsiteNow=Date.parse(observe);
    coreRead();
    assert.equal(check(dietpiRead(receipt.replace("finished_at="+finish,"finished_at="+finished))).release,false);
  }
  reset();
  offsiteNow=end+9*60_000;
  coreRead();
  const checked=check();
  assert.equal(checked.release,true);
  offsiteNow=end+10*60_000;
  assert.equal(prepareCore(checked),null,"the window also closes before the bridge");

  for (const name of ["parse_result","core_parse_result","containers_parse_result","codex_cli_parse_result","check_dietpi_check"]) {
    assert.ok(Buffer.byteLength(node("daily_update_"+name).func)<=8000,name);
  }
}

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
const scheduled = node("daily_update_inventory_apply_schedule");
assert.deepEqual(scheduled.props.map(p=>p.p),["payload.source","_update_apply_authorized"]);
const timerRule = node("daily_update_inventory_parameters").rules.find(r=>r.p==="install_window_started_at");
assert.equal(timerRule.tot,"jsonata");
const timer = (await import("jsonata")).default(timerRule.to);
const windowInput = {payload:{source:scheduled.props[0].v},_update_apply_authorized:true};
const beforeWindow = Date.now();
const startedAt = await timer.evaluate(windowInput);
assert.ok(startedAt>=beforeWindow && startedAt<=Date.now());
for (const extra of [{payload:{source:"manual_install"}},{payload:{source:"boot"}},{payload:[]},
  {_ha_updates_test:true},{_update_apply_authorized:false},{_update_apply_authorized:"true"}]) {
  assert.equal(await timer.evaluate({...windowInput,install_window_started_at:100,...extra}),null);
}
const recordWindow=new Function("msg","node","flow",node("daily_update_inventory_record").func);
const windowKey="daily_inventory_window_runs_v1";
const timedWindow=(extra)=>recordWindow(normalizeInventory({
  _update_apply_authorized:true,install_window_started_at:Date.now()-25,ha_update_states:[],...extra
},runtimeNode,flow)[1],runtimeNode,flow);
timedWindow({_ha_updates_test:true});
timedWindow({install_window_started_at:undefined});
timedWindow({install_window_started_at:Date.now()+60000});
timedWindow({_update_apply_authorized:false});
assert.equal(flow.get(windowKey),undefined);
for(let i=0;i<34;i++)timedWindow({});
assert.equal(flow.get(windowKey).length,32);
assert.equal(flow.get(windowKey)[0].scope,"inventory_only");
assert.equal(flow.get(windowKey)[0].pending,0);
assert.ok(flow.get(windowKey)[0].duration_ms>=25);
const normalizedInventory = normalizeInventory({
  _ha_updates_test: true,
  _update_apply_authorized: true,
  update_observed_at: 1000,
  update_policy: policyValue,
  payload: [
    { entity_id: "update.synthetic_firmware", state: "on", last_reported:new Date(1000).toISOString(), attributes: { friendly_name: "SLZB firmware", installed_version: "1", latest_version: "2" } },
    { entity_id: "update.synthetic_hacs", state: "off", last_reported:new Date(1000).toISOString(), attributes: { friendly_name: "HACS Update", installed_version: "2", latest_version: "2" } },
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
]) {
  const timed = ["offsite","dietpi","core"].includes(slug);
  const step = (id,msg) => timed ? offsiteFn(id)(msg,runtimeNode,flow,OffsiteClock) : runStep(id,msg);
  if (timed) offsiteNow=offsiteStart;
  const base = "check_" + slug + "_";
  const prefix = slug === "dietpi" ? "" : slug + "_";
  const bound = node("daily_update_" + base + "boundary");
  assert.equal(bound.property,slug === "offsite" ? "offsite_preview_only" : slug === "dietpi" ? "dietpi_preview_only" : "_daily_update_test");
  assert.deepEqual(bound.wires,[["daily_update_"+base+"dry"],["daily_update_"+base+"out"]]);
  assert.deepEqual(node("daily_update_"+base+"out").links,["daily_update_"+next]);
  assert.deepEqual(node("daily_update_"+next).links,["daily_update_"+base+"out"]);
  for (const terminal of ["dry","hold_dry"]) assert.deepEqual(node("daily_update_"+base+terminal).links,["daily_update_dry_run_in"]);
  const id = "20000101T040100Z-23";
  const key = slug === "offsite" ? "offsite_intent_v2" : "daily_receipt_" + slug + "_v1";
  const reply = "host-update-request stage="+stage+" status=accepted request_id="+id;
  for (const [payload,code] of [[reply,1],[reply.replace("accepted","coalesced"),0],[reply+" invalid",0]]) {
    step(prefix+"request_ack",{payload,rc:{code}});
    assert.equal(flow.get(key),undefined);
  }
  const accept = () => {
    const git = "20000101T040000Z-1", offsite = "20261218T040100Z-42";
    const intent = {offsite_git:git,offsite_request:offsite,git_receipt_id:git};
    if (slug==="offsite" && !flow.get(key)) flow.set(key,{phase:"pending",git,
      day:new Date(offsiteNow).toISOString().slice(0,10),at:offsiteNow,mode:"normal"});
    if (slug==="dietpi" && !flow.get(key)) flow.set("offsite_intent_v2",{
      id:offsite,git,phase:"dispatching",dispatchedAt:offsiteNow
    });
    if (slug==="core") {
      const dietpi = flow.get("daily_receipt_dietpi_v1");
      Object.assign(intent,{dietpi_request:dietpi.id,offsite_request:dietpi.offsite,git_receipt_id:dietpi.git});
    }
    step(prefix+"request_ack",{...intent,payload:reply,rc:{code:0}});
    if (slug==="offsite") step("offsite_request_complete",{...intent,payload:{code:0}});
  };
  accept();
  const accepted = structuredClone(flow.get(key));
  assert.equal(accepted.id,id);
  const stamp = new Date(timed ? offsiteNow : Date.now()).toISOString();
  const details = {
    containers: " image_portainer=converged image_mosquitto=current image_matter_server=current image_zigbee2mqtt=current image_nodered=held image_appdaemon=held",
    core:" image_homeassistant=current",dietpi:" pkg_dropbear=held pkg_dropbear_bin=held pkg_bluez=unchanged pkg_libtomcrypt1=changed pkg_docker_ce=unchanged pkg_docker_ce_cli=unchanged pkg_docker_ce_rootless_extras=unchanged pkg_containerd_io=unchanged pkg_docker_compose_plugin=unchanged pkg_docker_buildx_plugin=unchanged pkg_docker_model_plugin=unchanged"
  };
  const dietpi = flow.get("daily_receipt_dietpi_v1");
  const binding = slug==="dietpi" || slug==="core" ? (slug==="core" ? " dietpi_request="+dietpi.id : "")+
    " offsite_request="+dietpi.offsite+" git_request="+dietpi.git : "";
  const line = "host-update stage="+stage+" status=success request_id="+id+" started_at="+stamp+
    " finished_at="+stamp+binding+" stage="+stage+" stage_exit=0"+
    (slug === "codex_cli" ? " codex-cli-update status=success action=current from=1.2.3 to=1.2.3 mode=production" : " mode=production readiness=ok")+(details[slug]??"")+
    (slug === "offsite" ? " git_request=20000101T040000Z-1 git_status=success reason=completed components=13 recorder_included=true capture_verified=true remote_verified=true protected=true mqtt_coordination=not_installed" : "");
  const gate = (stage_line,code=0) => step(base+"check",{stage_line,rc:{code}}).release;
  assert.equal(gate(line,1),false);
  if (slug==="codex_cli") for(const bad of ["","vault=current","codex-cli-update status=success action=current","codex-cli-update status=success action=updated from=1.2.3 to=1.2.4"]) {
    assert.equal(gate(line.replace("codex-cli-update status=success action=current from=1.2.3 to=1.2.3",bad)),false);
  }
  if(slug==="dietpi") assert.equal(gate(line.replace("pkg_dropbear=held","pkg_dropbear=changed_held")),false);
  if (details[slug]) {
    assert.equal(gate(line.replace(details[slug],"")),false);
    assert.equal(gate(line.replace(details[slug],details[slug]+" "+details[slug].trim())),false);
  }
  for (const bad of [line.replace(id,id+"0"),line+" stage_exit=0",line.replace("production","dry-run"),
    line.replace("stage_exit=0","stage_exit=1"),line.replace(stamp,"2000-01-01T00:00:00Z"),line+" request_id="+id]) {
    assert.equal(gate(bad),false);
  }
  if (slug !== "codex_cli") assert.equal(gate(line.replace("readiness=ok","readiness=unknown")),false);
  if (slug === "offsite") {
    for (const field of ["recorder_included=true","remote_verified=true","capture_verified=true","protected=true","components=13","mqtt_coordination=not_installed"]) {
      assert.equal(gate(line.replace(field,field+"0")),false);
    }
    assert.equal(gate(line+" success_receipt_error=1"),false);
  }
  const sample = payload => step(base+"sample",{payload,_daily_update_test:true});
  assert.equal(sample("reset"),null);
  for (const [input,expected] of [["invalid",false],["valid",true],["valid",false]]) {
    const sim = step(base+"check",sample(input));
    assert.equal(sim.release,expected);
    runStep("dry_run_terminal",slug==="dietpi" && expected ? step("core_prepare",sim) : sim);
    assert.equal(flow.get("daily_update_last_dry_run_v1").dispatched,false);
    assert.equal(flow.get("daily_update_last_dry_run_v1").simulated,true);
  }
  assert.deepEqual(flow.get(key),accepted);
  if (slug==="dietpi") step("core_parse_result",{payload:"",rc:{code:0}});
  const parsed = step(prefix+"parse_result",{payload:line,rc:{code:0}})[1];
  if (slug === "offsite") {
    assert.equal(gate(line.replace("git_status=success","git_status=deferred")),false);
    assert.equal(gate(line.replace("040000Z-1","040000Z-2")),false);
  }
  assert.equal(step(base+"check",parsed).release,true);
  assert.equal(parsed.stage_line,undefined);
  if (slug==="dietpi") assert.ok(step("core_prepare",parsed));
  accept();
  assert.equal(gate(line),slug==="offsite");

}
{
  const names=["core","containers","codex_cli"];
  const stages=["home-assistant-core","containers","codex-cli"];
  const ids=["20261218T040600Z-6","20261218T040800Z-8","20261218T041000Z-10"];
  const starts=[Date.parse("2026-12-18T04:06:00Z"),Date.parse("2026-12-18T04:08:00Z"),Date.parse("2026-12-18T04:10:00Z")];
  const ends=starts.map(t=>t+60_000);
  const deadline=i=>ends[i]+600_000;
  const dietpi="20261218T040400Z-4", offsite="20261218T040200Z-2", git="20261218T040000Z-0";
  const details=[
    " stage=home-assistant-core stage_exit=0 mode=production readiness=ok image_homeassistant=current",
    " stage=containers stage_exit=0 mode=production readiness=ok image_portainer=current image_mosquitto=current image_matter_server=current image_zigbee2mqtt=current image_nodered=held image_appdaemon=held",
    " stage=codex-cli stage_exit=0 codex-cli-update status=success action=updated from=1.2.3 to=1.2.4 remote_restart=completed mode=production",
  ];
  const iso=t=>new Date(t).toISOString();
  const binding=i=>i===0 ? " dietpi_request="+dietpi+" offsite_request="+offsite+" git_request="+git :
    " parent_request="+ids[i-1]+" deadline_ms="+deadline(i-1);
  const result=(i,status="success")=>"host-update stage="+stages[i]+" status="+status+" request_id="+ids[i]+" started_at="+iso(starts[i])+
    (status==="running"?"":" finished_at="+iso(ends[i])+(status==="failed"?" exit_code=65":""))+binding(i)+
    (status==="running"?"":status==="failed"?details[i].replace("stage_exit=0","stage_exit=65 reason=unsupported_icloud_core_version"):details[i]);
  const context=new Map();
  const storeName=scope=>scope ?? "memoryOnly";
  const memory={
    get:(key,scope)=>context.get(storeName(scope)+" "+key),
    set:(key,value,scope)=>context.set(storeName(scope)+" "+key,structuredClone(value)),
  };
  const get=key=>memory.get(key,"persistent");
  const set=(key,value)=>memory.set(key,value,"persistent");
  const step=(id,msg)=>offsiteFn(id)(structuredClone({_msgid:"f002",...msg}),runtimeNode,memory,OffsiteClock);
  const parse=(i,payload=result(i),code=0)=>step(names[i]+"_parse_result",{payload,rc:{code}});
  const check=(i,msg=parse(i)[1])=>{assert.ok(msg);return step("check_"+names[i]+"_check",msg);};
  const receipt=i=>"daily_receipt_"+names[i]+"_v1";
  const claim=i=>"daily_bound_handoff_"+names[i]+"_v1";
  const restart=()=>{for(const key of context.keys())if(key.startsWith("memoryOnly "))context.delete(key);};
  const reset=()=>{
    context.clear();
    set("daily_receipt_dietpi_v1",{id:dietpi,offsite,git,at:starts[0]-120_000,finished:starts[0]-60_000,used:true});
    offsiteNow=ends[0]+1000;
  };
  reset();
  const first=parse(0)[1];
  assert.ok(first);
  restart();
  parse(1,"",1);
  assert.equal(check(0).release,false,"after a failed read, the parent proof is retained without requesting");
  assert.equal(get(receipt(0)).receipt,result(0));
  parse(1,"");
  const ready=check(0);
  assert.equal(ready.release,true,"fresh read resumes a crash after parent confirmation");
  const sent=step("containers_prepare",ready);
  assert.equal(sent.bound_stage_args,"bound-stage containers "+ids[0]+" "+deadline(0));
  assert.equal(get(claim(1)).phase,"dispatching");
  const beforeCrash=get(claim(1));
  restart();
  offsiteNow=beforeCrash.at+60_000;
  assert.equal(check(0).release,false,"a new observation is required after the crash");
  parse(1,"");
  const resumed=step("containers_prepare",{...check(0),_msgid:"f003"});
  assert.equal(resumed.bound_request_id,sent.bound_request_id,"the poll uses the original request ID");
  assert.deepEqual(get(claim(1)),beforeCrash,"the original publication window cannot be extended");
  const reply="host-update-request stage=containers status=accepted request_id="+sent.bound_request_id+binding(1);
  for(const payload of [reply.replace(ids[0],dietpi),reply.replace(String(deadline(0)),String(deadline(0)+1)),
      reply.replace(sent.bound_request_id,ids[1]),"host-update-request stage=containers status=busy request_id=none"]) {
    step("containers_request_ack",{...sent,payload,rc:{code:0}});
    assert.equal(get(claim(1)).phase,"dispatching");
  }

  offsiteNow=starts[1]+1000;
  parse(1,result(1,"running").replace(ids[0],dietpi));
  assert.equal(get(claim(1)).phase,"dispatching");
  parse(1,result(1,"running"));
  assert.deepEqual(get(claim(1)),{phase:"released",parent:ids[0],deadline:deadline(0),at:ends[0]+1000,id:ids[1]});
  assert.equal(get(receipt(1)).bound,true);
  assert.equal(check(0).release,false,"a running child prohibits another publication");
  offsiteNow=ends[1]+1000;
  const containers=parse(1)[1];
  assert.ok(containers);
  parse(2,"");
  assert.equal(check(1,containers).release,true);
  restart();
  parse(2,"");
  const cli=step("codex_cli_prepare",check(1));
  assert.equal(cli.bound_stage_args,"bound-stage codex-cli "+ids[1]+" "+deadline(1));
  const cliAck="host-update-request stage=codex-cli status=coalesced request_id="+ids[2]+binding(2);
  step("codex_cli_request_ack",{...cli,payload:cliAck,rc:{code:0}});
  assert.equal(get(receipt(2)).id,ids[2]);
  assert.equal(get(claim(2)).phase,"released");
  assert.equal(step("codex_cli_prepare",{payload:{stage:"manual"}}).bound_stage_args,"manual-codex-cli");

  offsiteNow=ends[2]+1000;
  assert.equal(parse(2,result(2).replace(binding(2),""))[1],null,"manual result does not request npm");
  const validCli=parse(2)[1];
  assert.ok(validCli,"a read of the bound result can replace an unbound observation");
  const npm=check(2,validCli);
  assert.equal(npm.release,true);
  assert.equal(npm.npm_audit,"reserve");
  assert.match(npm.bound_parent,/20261218T041000Z-10/);

  reset();
  offsiteNow=ends[1]+1000;
  parse(1);
  assert.equal(get(receipt(1)),undefined,"a child read can precede recovery of its parent");
  assert.equal(check(0).release,false,"the current child read precludes a second effect");
  assert.ok(parse(1)[1],"re-read links the original child once the parent is recovered");
  assert.equal(get(receipt(1)).id,ids[1]);

  reset();
  const delayedFinish=deadline(0)+60_000;
  const delivered=result(1).replace(iso(ends[1]),iso(delayedFinish));
  offsiteNow=delayedFinish+1000;
  assert.equal(parse(1,delivered)[1],null,"the restarted flow first needs the parent timestamp");
  assert.equal(parse(0)[1],null,"an expired Core proof never requests new containers");
  assert.equal(get(receipt(0)).used,false);
  assert.equal(parse(1,delivered.replace(String(deadline(0)),String(deadline(0)+1)))[1],null);
  const recoveredExisting=parse(1,delivered)[1];
  assert.ok(recoveredExisting,"the host can prove it started the original child before the parent's expired cutoff");
  parse(2,"");
  assert.equal(check(1,recoveredExisting).release,true,"a fresh child result still admits its own successor");

  reset();
  parse(1,"");
  assert.equal(check(0,parse(0,result(0,"failed"))[1]).release,true,"Core compatibility stop still releases");
  for (let i=1;i<3;i++) {
    const parent=i-1;
    reset();
    offsiteNow=ends[i]+1000;
    set(receipt(parent),{id:ids[parent],at:starts[parent],finished:ends[parent],used:true,receipt:result(parent)});
    if (i===1) parse(2,"");
    const valid=parse(i)[1];
    assert.ok(valid);
    offsiteNow=deadline(i);
    if (i===2) {
      assert.equal(check(i).npm_audit,"reserve","a same-day lookup can recover a sealed audit after its deadline");
      assert.equal(check(i,valid).bound_deadline,deadline(i),"replay retains the original exclusive cutoff");
      offsiteNow=Date.parse("2026-12-18T19:00:00Z");
      assert.equal(check(i).bound_deadline,deadline(i));
      offsiteNow=Date.parse("2026-12-19T03:00:00Z");
      assert.equal(parse(i)[1],null,"past the BRT cycle even same-parent recovery stops");
    } else {
      assert.equal(parse(i)[1],null,"the relative cutoff also blocks panel replays");
      assert.equal(check(i,valid).release,false,"consumption rechecks the exclusive cutoff");
      offsiteNow=Date.parse("2026-12-18T19:00:00Z");
      assert.equal(parse(i)[1],null,"a morning receipt cannot release at 16:00 BRT");
      const late=result(i).replace(iso(ends[i]),"2026-12-18T05:59:00.000Z");
      offsiteNow=Date.parse("2026-12-18T06:00:00Z");
      assert.equal(parse(i,late)[1],null,"03:00 BRT cuts off a recent terminal receipt");
    }
  }

  for (const [i,name] of names.entries()) {
    context.clear();
    const persistent=()=>[...context.keys()].filter(key=>key.startsWith("persistent "));
    const base="check_"+name+"_";
    assert.equal(step(base+"sample",{payload:"reset",_daily_update_test:true}),null);
    const parserId="daily_update_"+name+"_parse_result";
    assert.deepEqual(resolvedWires("daily_update_"+base+"sample"),[[parserId]],"the editor button enters the real parser");
    assert.equal(node("daily_update_"+base+"boundary").property,i===2?"_daily_update_test":"bound_preview_only");
    assert.deepEqual(node("daily_update_"+base+"dry").links,["daily_update_dry_run_in"]);
    for(const [payload,expected] of [["invalid",false],["valid",true],["valid",false]]) {
      const sample=step(base+"sample",{payload,_daily_update_test:true});
      const parsed=step(name+"_parse_result",sample)[1];
      const audited=check(i,parsed);
      assert.equal(audited.release,expected);
      const final=expected&&i<2?step(names[i+1]+"_prepare",audited):audited;
      assert.equal(final._daily_update_test,true);
      if(expected&&i<2) {
        const next="daily_update_"+names[i+1];
        assert.deepEqual(node(next+"_route_test").wires[0],[next+"_request_test_out"]);
        assert.deepEqual(node(next+"_request_test_out").links,["daily_update_dry_run_in"]);
      }
      step("dry_run_terminal",final);
      assert.equal(memory.get("daily_update_last_dry_run_v1").dispatched,false);
      assert.deepEqual(persistent(),[],"synthetic controls leave persistent context untouched");
    }
  }
}
{
  assert.ok(!flows.some(entry=>entry.id==="daily_update_dependency_bound_route"));
  assert.deepEqual(resolvedWires("daily_update_dependency_source"),
    [["daily_update_dependency_normalize"],["daily_update_dependency_dispatch"]]);
  const dispatcher=node("daily_update_dependency_dispatch");
  assert.equal(dispatcher.outputs,3);
  assert.deepEqual(dispatcher.wires,[
    ["daily_update_dependency_scan"],["daily_update_dependency_normalize"],["daily_update_dependency_bound_out"],
  ],"dispatch uses local wires without creating visual bridges");
  assert.deepEqual(node("daily_update_dependency_bound_in").wires,[["daily_update_dependency_dispatch"]]);
  assert.deepEqual(node("daily_update_dependency_bound_out").links,["daily_update_bound_queue_in"]);
  const writer=node("daily_update_bound_queue_write");
  assert.deepEqual(writer.libs,[{var:"fs",module:"fs"}]);
  assert.equal(writer.outputs,3);
  for (const stage of ["containers","codex_cli"]) {
    const prefix="daily_update_"+stage;
    const legacy=prefix+"_request_host";
    assert.ok(!flows.some(n=>n.wires?.flat().includes(legacy)),"the exact old exec remains disconnected");
    assert.deepEqual(node(prefix+"_route_test").wires,[[prefix+"_request_test_out"],[prefix+"_queue_out"]]);
    assert.deepEqual(node(prefix+"_queue_out").links,["daily_update_bound_queue_in"]);
    assert.deepEqual(node(prefix+"_queue_ack_in").wires,[[prefix+"_request_ack"]]);
  }
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"bound-stage-queue-"));
  const run=new Function("msg","node","flow","Date","fs",writer.func);
  const accessed=[];
  const root="/run/daily-update-trigger";
  const mapped=file=>{
    accessed.push(file);
    assert.ok(file===root || file.startsWith(root+"/"),file);
    assert.equal(file.includes(".."),false);
    return file===root?temp:path.join(temp,path.basename(file));
  };
  let linkedHook;
  let refusePath;
  let beforeSync;
  let directorySyncs=0;
  let syncFailure=false;
  let fileSyncFailure=false;
  const localFs={constants:fs.constants,promises:{
    async open(file,...args) {
      const target=mapped(file);
      if (file.endsWith(refusePath ?? "/unused")) throw Object.assign(Error("synthetic ACL failure"),{code:"EACCES"});
      const handle=await fs.promises.open(target,...args);
      const sync=handle.sync.bind(handle);
      handle.sync=async()=>{
        await beforeSync?.(file,target);
        if ((file===root && syncFailure) || (file.startsWith(root+"/.") && fileSyncFailure)) {
          throw Object.assign(Error("synthetic I/O failure"),{code:"EIO"});
        }
        await sync();
        if (file===root) directorySyncs++;
      };
      return handle;
    },
    async link(source,target) {
      const from=mapped(source), to=mapped(target);
      if (linkedHook) await linkedHook(to);
      return fs.promises.link(from,to);
    },
    unlink:file=>fs.promises.unlink(mapped(file)),
  }};
  const state=new Map();
  const memory={get:(key,scope)=>state.get(scope+" "+key),set:(key,value,scope)=>state.set(scope+" "+key,value)};
  const parent="20261218T040600Z-60", finished=Date.parse("2026-12-18T04:07:00Z"), deadline=finished+600000;
  const binding="parent_request="+parent+" deadline_ms="+deadline;
  const claimKey="daily_bound_handoff_containers_v1", seenKey="daily_bound_seen_containers_v1";
  const intent={release:true,bound_parent:parent,bound_deadline:deadline,bound_finished:finished,payload:{stage:"home-assistant-core"}};
  const prepare=trace=>offsiteFn("containers_prepare")({...structuredClone(intent),_msgid:trace},runtimeNode,memory,OffsiteClock);
  const observe=()=>memory.set(seenKey,{at:offsiteNow,empty:true},"memoryOnly");
  const confirm=msg=>offsiteFn("containers_request_ack")(msg,runtimeNode,memory,OffsiteClock);
  let input;
  const submit=(msg=input,scope=memory)=>run(structuredClone(msg),runtimeNode,scope,OffsiteClock,localFs);
  const paths=Object.fromEntries(["requested","processing","result"].map(s=>[s,path.join(temp,"containers-"+s)]));
  const name=/^\d{8}T\d{6}Z-\d+$/;
  const idOf=response=>response?.[0]?.payload.match(/ request_id=(\S+)/)?.[1];
  const content=id=>id+"\n"+binding+"\n";
  const unqueue=()=>{for(const file of Object.values(paths))fs.rmSync(file,{force:true});};
  try {
    offsiteNow=finished+1000;
    memory.set("daily_receipt_core_v1",{id:parent,at:finished-60_000,finished,used:true,receipt:"verified"},"persistent");
    observe();
    const first=prepare("f004ac03aa00bb01");
    const original=memory.get(claimKey,"persistent");
    assert.equal(original.requestId,first.bound_request_id);
    const orphan=path.join(temp,".containers-request-"+first.bound_request_id+"-interrupted");
    fs.writeFileSync(orphan,content(first.bound_request_id));
    memory.set(seenKey,undefined,"memoryOnly");
    offsiteNow=original.at+60_000;
    assert.equal(prepare("abcd1234"),null);
    observe();
    input=prepare("abcd1234");
    assert.equal(input.bound_request_id,first.bound_request_id,"recover a crash after dispatching but before link");
    assert.deepEqual(memory.get(claimKey,"persistent"),original);
    assert.equal(await submit({...input,_daily_update_test:true}),null);
    assert.equal(await submit({...input,bound_parent:"../invalid"}),null);
    assert.deepEqual(accessed,[],"TESTE and rejected inputs never touch the queue");
    const replies=await Promise.all([submit(),submit({...input,_msgid:"beef1234"})]);
    const id=idOf(replies[0]);
    assert.match(id,name);
    assert.equal(id,first.bound_request_id);
    assert.equal(fs.readFileSync(orphan,"utf8"),content(id),"a pre-crash temp does not block or get replaced by the retry");
    fs.rmSync(orphan);
    assert.match(replies[0][0].payload,/ status=accepted /);
    assert.match(replies[1][0].payload,/ status=busy request_id=none$/);
    assert.equal(fs.readFileSync(paths.requested,"utf8"),content(id));
    assert.equal(fs.statSync(paths.requested).mode&0o777,0o660);
    assert.deepEqual(fs.readdirSync(temp),["containers-requested"]);
    const repeat=async()=>assert.match((await submit())[0].payload,new RegExp(" status=coalesced request_id="+id+" "+binding+"$"));
    await repeat();
    fs.renameSync(paths.requested,paths.processing);
    await repeat();
    fs.rmSync(paths.processing);
    const hostResult="host-update stage=containers status=success request_id="+id+
      " started_at=2026-12-18T04:07:01Z finished_at=2026-12-18T04:08:01Z "+binding+" stage=containers stage_exit=0\n";
    const longest=id.split("-")[0]+"-"+"9".repeat(39);
    fs.writeFileSync(paths.result,hostResult.replace(id,longest));
    assert.equal(idOf(await submit()),longest,"the longest allowed host ID still reconciles");
    for (const invalid of [hostResult.replace(id,longest+"9"),
        hostResult.replace(binding,"parent_request= "+binding),
        hostResult.replace(binding,binding+" parent_request="),
        hostResult.replace(binding,"deadline_ms= "+binding),
        hostResult.replace(binding,binding+" deadline_ms="),
        hostResult.replace("parent_request="+parent,"parent_request=")]) {
      fs.writeFileSync(paths.result,invalid);
      assert.match((await submit())[0].payload,/ status=busy request_id=none$/,
        "an unproven same-cycle result cannot reconcile or admit another request");
      assert.equal(fs.existsSync(paths.requested),false);
    }
    fs.writeFileSync(paths.result,hostResult);
    await repeat();
    offsiteNow=original.at+120_000;
    await repeat(); // Expiry allows confirming prior execution.
    observe();
    assert.equal(prepare("aa0455"),null,"a fresh read cannot renew an expired publication window");
    unqueue();
    assert.match((await submit())[0].payload,/ status=expired request_id=none$/);
    offsiteNow=deadline;
    assert.match((await submit())[0].payload,/ status=expired request_id=none$/);
    assert.deepEqual(fs.readdirSync(temp),[]);

    offsiteNow=original.at+65_000;
    fs.writeFileSync(paths.result,"host-update stage=containers status=running request_id=20261218T040740Z-77"+
      " started_at=2026-12-18T04:07:40Z parent_request=20261218T040000Z-1 deadline_ms="+deadline+"\n");
    assert.match((await submit())[0].payload,/ status=busy request_id=none$/);
    assert.equal(fs.existsSync(paths.requested),false,"a new unbound observation blocks publication even after the earlier empty read");
    fs.rmSync(paths.result);
    linkedHook=async target=>fs.writeFileSync(target,"foreign\n", {flag:"wx"});
    assert.match((await submit())[0].payload,/ status=busy request_id=none$/);
    assert.equal(fs.readFileSync(paths.requested,"utf8"),"foreign\n","no overwrite under a race");
    assert.deepEqual(fs.readdirSync(temp),["containers-requested"]);
    linkedHook=undefined;
    unqueue();
    fileSyncFailure=true;
    assert.equal(await submit(),null);
    assert.deepEqual(fs.readdirSync(temp),[],"a failure before publication leaves no queued effect");
    fileSyncFailure=false;
    syncFailure=true;
    assert.equal(await submit(),null,"publication with unknown durability cannot invent an ACK");
    assert.equal(fs.readFileSync(paths.requested,"utf8"),content(id));
    syncFailure=false;
    const afterLink=await submit();
    assert.equal(idOf(afterLink),id,"restart after link reconciles the originally published request");
    fs.renameSync(paths.requested,paths.processing);
    const hostReserved=await submit();
    assert.equal(idOf(hostReserved),id,"a host processing file proves the original reservation");
    assert.equal(fs.existsSync(paths.requested),false,"no new request after host reservation");
    confirm(hostReserved[0]);
    assert.equal(memory.get(claimKey,"persistent").phase,"released");
    assert.equal(await submit(),null,"an accepted request no longer enters the writer");
    unqueue();
    memory.set(claimKey,original,"persistent");
    memory.set("daily_receipt_containers_v1",undefined,"persistent");
    fs.symlinkSync("outside",paths.processing);
    assert.equal(await submit(),null,"an existing symlink cannot be followed or replaced");
    assert.equal(fs.existsSync(paths.requested),false);
    unqueue();

    const npm={...input,npm_audit:"reserve",dependency_policy:{auto_apply:false}};
    const containersId="20261218T040400Z-4", containersEnd=finished-70000, containersDeadline=containersEnd+600000;
    const stamp=time=>new Date(time).toISOString();
    const cliLine="host-update stage=codex-cli status=success request_id="+parent+
      " started_at="+stamp(finished-60000)+" finished_at="+stamp(finished)+
      " parent_request="+containersId+" deadline_ms="+containersDeadline+
      " stage=codex-cli stage_exit=0 codex-cli-update status=success action=current from=1.0.0 to=1.0.0 mode=production";
    memory.set("daily_receipt_containers_v1",{id:containersId,at:containersEnd-60000,finished:containersEnd},"persistent");
    const cliReceipt={id:parent,at:finished-60000,finished,parent:containersId,deadline:containersDeadline,bound:true,used:true,receipt:cliLine};
    memory.set("daily_receipt_codex_cli_v1",cliReceipt,"persistent");
    const dispatch=msg=>offsiteFn("dependency_dispatch")(msg,runtimeNode,memory,OffsiteClock);
    const poll=()=>{
      const parsed=offsiteFn("codex_cli_parse_result")({payload:cliLine,rc:{code:0}},runtimeNode,memory,OffsiteClock)[1];
      assert.ok(parsed);
      const gate=offsiteFn("check_codex_cli_check")(parsed,runtimeNode,memory,OffsiteClock);
      return gate.release?dispatch({...gate,dependency_policy:{auto_apply:false}}):null;
    };
    assert.deepEqual(dispatch(npm),[null,null,npm],"unsealed automatic requests go only to the writer");
    assert.equal(dispatch({...npm,_repository_dependency_test:true}),null);
    assert.equal(await submit({...npm,_repository_dependency_test:true}),null);
    const reserved=(await submit(npm))[2];
    assert.equal(reserved.npm_recorded,true);
    assert.equal(await submit(npm),null,"the durable file prohibits a second reservation");
    offsiteNow=deadline;
    assert.equal(dispatch(reserved),null,"the last gate checks again after the write");
    assert.equal(poll()[2].npm_audit,"recover","a delayed reservation can only be observed after the deadline");
    offsiteNow=original.at+65000;
    memory.set("daily_bound_npm_result_v1",{parent,deadline,projected:true},"persistent");
    assert.equal(dispatch(reserved),null,"an asynchronously confirmed result blocks a delayed exec permit");
    memory.set("daily_bound_npm_result_v1",undefined,"persistent");
    assert.equal(dispatch(reserved)[0].bound_parent,parent);
    assert.equal(dispatch(reserved),null,"an execution permit is single-use");
    const normal=msg=>offsiteFn("dependency_normalize")(msg,runtimeNode,memory,OffsiteClock);
    const valid={...reserved,rc:{code:0},payload:{version:1,status:"ok",candidates:[]}};
    const stateKey="daily_bound_npm_running_v1";
    const started=memory.get(stateKey,"memoryOnly");
    offsiteNow=started.at+90000;
    assert.equal(poll(),null,"an active audit does not project inconclusive at its runtime timeout");
    offsiteNow=started.at+120000;
    assert.equal(poll()[2].npm_audit,"recover","missing stdout can be investigated after the execution grace");
    assert.equal(normal({...valid,rc:{code:2}}),null);
    assert.equal(poll()[2].npm_audit,"recover","invalid audit output only allows reconciliation");
    memory.set(stateKey,started,"memoryOnly"); // Independent valid-result scenario for this same fixture.
    const proof=normal(valid)[2];
    assert.ok(proof);
    const capturedAt=proof.npm_observed_at;
    assert.equal(capturedAt,offsiteNow);
    const writingState=memory.get(stateKey,"memoryOnly");
    assert.equal(poll(),null,"a writer currently sealing the result is not interrupted");
    const summarize=msg=>offsiteFn("dependency_summary")(msg,runtimeNode,memory,OffsiteClock);
    const project=async(scope,request=npm)=>{
      const published=await submit(request,scope);
      assert.ok(published);
      const routed=dispatch(published[2]);
      assert.equal(routed[0],null,"the replay is never wired to the scanner");
      const projected=normal(routed[1]);
      if (projected) assert.equal(projected[0],null,"recovery does not send package candidates");
      return projected;
    };
    const loseMemory=()=>memory.set(stateKey,undefined,"memoryOnly");
    const attemptFile=path.join(temp,".npm-audit-"+parent+".attempt");
    const resultFile=path.join(temp,".npm-audit-"+parent+".result");
    const attemptInode=fs.statSync(attemptFile).ino;
    offsiteNow=deadline-1;
    assert.equal(poll(),null,"a pending writer signal is left alone during its deadline");
    offsiteNow=deadline;
    assert.equal(memory.get(stateKey,"memoryOnly").phase,"writing");
    const lookup=poll()[2];
    assert.equal(lookup.npm_audit,"recover","a lost normalization-to-writer signal becomes read-only at expiry");
    assert.equal((await project(memory,lookup))[1].payload.status,"incomplete");
    assert.deepEqual(fs.readdirSync(temp),[path.basename(attemptFile)]);
    assert.equal(fs.statSync(attemptFile).ino,attemptInode,"the lookup did not reserve or publish anything");
    assert.deepEqual(memory.get(stateKey,"memoryOnly"),writingState,"no memory reset was required to reconcile");
    loseMemory();
    assert.equal((await project())[1].payload.status,"incomplete","a crash after exec with no sealed result cannot invent success");
    assert.equal(fs.existsSync(resultFile),false);
    memory.set(stateKey,writingState,"memoryOnly");
    const restartedReader={...memory,get:(key,scope)=>scope==="memoryOnly"?undefined:memory.get(key,scope)};
    fileSyncFailure=true;
    assert.equal((await submit(proof))[2].npm_io_error,true);
    fileSyncFailure=false;
    assert.equal(fs.existsSync(resultFile),false,"a failed inode sync cannot expose a result");
    assert.deepEqual(fs.readdirSync(temp),[path.basename(attemptFile)],"a failed write leaves the original attempt and cleans its staging file");
    assert.equal(memory.get(stateKey,"memoryOnly").phase,"reconcile");
    assert.equal((await project(memory,poll()[2]))[1].payload.status,"incomplete",
      "the original live context only reads when the error happened before the result link");

    memory.set(stateKey,writingState,"memoryOnly");
    offsiteNow=capturedAt+4000;
    syncFailure=true;
    assert.equal((await submit(proof))[2].npm_io_error,true,"the publisher cannot claim success after its directory sync fails");
    assert.ok(fs.existsSync(resultFile),"the successful link may survive a failed or interrupted directory sync");
    assert.equal((await project(memory,poll()[2]))[1].payload.reason,"audit_storage_error");
    syncFailure=false;
    const viaError=(await project(memory,poll()[2]))[1].payload;
    assert.equal(viaError.candidate_count,0,"the same process reconciles its EIO through the real polling gates");
    assert.equal(viaError.observed_at,capturedAt);
    assert.ok(fs.existsSync(attemptFile));
    fs.rmSync(resultFile); // Reset this fixture case, not the live memory of the EIO test.
    memory.set(stateKey,writingState,"memoryOnly");

    let enteredFile, enteredDirectory, releaseFile, releaseDirectory, directoryHeld=false;
    const filePaused=new Promise(resolve=>{enteredFile=resolve;});
    const dirPaused=new Promise(resolve=>{enteredDirectory=resolve;});
    const finishFile=new Promise(resolve=>{releaseFile=resolve;});
    const finishDirectory=new Promise(resolve=>{releaseDirectory=resolve;});
    beforeSync=async(file,target)=>{
      if (file.startsWith(root+"/.publish-")) {
        assert.equal(JSON.parse(fs.readFileSync(target,"utf8")).id,parent,"the complete bytes exist only in staging");
        enteredFile();
        await finishFile;
      }
      if (file===root && !directoryHeld && fs.existsSync(resultFile)) {
        directoryHeld=true;
        enteredDirectory();
        await finishDirectory;
      }
    };
    const writing=submit(proof);
    await Promise.race([filePaused,writing.then(()=>assert.fail("the result was not staged"))]);
    try {
      assert.equal(fs.existsSync(resultFile),false,"the final path is absent before file sync");
      assert.equal((await project(restartedReader))[1].payload.status,"incomplete");
    } finally {releaseFile();}
    await Promise.race([dirPaused,writing.then(()=>assert.fail("the result was not linked before the directory sync"))]);
    try {
      const beforeRead=directorySyncs;
      syncFailure=true;
      assert.equal((await project(restartedReader))[1].payload.reason,"audit_storage_error",
        "the reader cannot project a result without a durable directory entry");
      assert.equal(directorySyncs,beforeRead);
      syncFailure=false;
      assert.equal((await project(restartedReader))[1].payload.candidate_count,0);
      assert.equal(directorySyncs,beforeRead+1,"the competing reader syncs the final directory entry");
    } finally {
      syncFailure=false;
      releaseDirectory();
    }
    const recorded=(await writing)[2];
    beforeSync=undefined;
    const sealed=fs.readFileSync(resultFile,"utf8");
    assert.equal(JSON.parse(sealed).rc,0);
    assert.deepEqual(fs.readdirSync(temp).sort(),[path.basename(attemptFile),path.basename(resultFile)].sort());
    assert.equal(await submit({...proof,payload:{...proof.payload,candidates:[{}]}}),null);
    assert.equal(fs.readFileSync(resultFile,"utf8"),sealed,"a duplicate result cannot replace the sealed bytes");
    const lostSignal=(await project(memory,poll()[2]))[1];
    assert.equal(lostSignal.payload.observed_at,capturedAt,
      "a lost writer signal is recoverable without restarting or clearing the same flow");
    assert.equal(dispatch(recorded),null,"a delayed nominal signal cannot emit candidates after replay");
    memory.set(stateKey,{...writingState,phase:"reconcile"},"memoryOnly");
    memory.set("daily_bound_npm_result_v1",{parent,projected:true},"persistent");
    assert.equal(dispatch(recorded),null,"an already committed projection wins over a delayed nominal result");
    memory.set("daily_bound_npm_result_v1",undefined,"persistent");
    offsiteNow=capturedAt-1;
    assert.equal(dispatch(recorded),null,"a clock rollback does not authorize a future-dated result");
    offsiteNow=capturedAt+7000;
    const nominal=normal(dispatch(recorded)[1])[1];
    assert.equal(nominal.payload.observed_at,JSON.parse(sealed).at);
    assert.equal(nominal.payload.observed_at,lostSignal.payload.observed_at,
      "one timestamp is used despite different clocks at normalization, writing, and projection");
    offsiteNow=deadline;
    const recovered=await project(memory,poll()[2]);
    assert.equal(recovered[1].payload.candidate_count,0,
      "a lost summary after nominal normalization is recoverable in the same process");
    summarize(recovered[1]);
    assert.equal(memory.get("daily_dependency_scan_v1","persistent").status,"scanned");
    const scanned=memory.get("daily_dependency_scan_v1","persistent");
    summarize({...recovered[1],payload:{...recovered[1].payload,candidate_count:2}});
    assert.deepEqual(memory.get("daily_dependency_scan_v1","persistent"),scanned,"late parallel projection cannot alter the result");
    const laterId=parent+"1", later={parent:laterId,count:7,status:"scanned",observed_at:offsiteNow};
    memory.set("daily_receipt_codex_cli_v1",{...cliReceipt,id:laterId},"persistent");
    memory.set("daily_dependency_scan_v1",later,"persistent");
    memory.set("daily_bound_npm_result_v1",{parent:laterId,projected:true},"persistent");
    const late={payload:{status:"incomplete",parent,deadline,finished,observed_at:offsiteNow}};
    summarize(late);
    assert.deepEqual(memory.get("daily_dependency_scan_v1","persistent"),later,"an old-ID message cannot change an already projected newer cycle");
    memory.set("daily_receipt_codex_cli_v1",cliReceipt,"persistent");
    const manualScan={count:2,status:"scanned",observed_at:offsiteNow};
    memory.set("daily_dependency_scan_v1",manualScan,"persistent");
    summarize(late);
    assert.deepEqual(memory.get("daily_dependency_scan_v1","persistent"),manualScan,"a later manual inventory remains authoritative when the audit is inconclusive");
    memory.set("daily_dependency_scan_v1",scanned,"persistent");
    memory.set("daily_bound_npm_result_v1",{parent,projected:true},"persistent");
    loseMemory();
    assert.equal(await project(),null,"a projected result is not emitted again");
    memory.set("daily_bound_npm_result_v1",undefined,"persistent");
    memory.set("daily_dependency_scan_v1",undefined,"persistent");
    refusePath=".result";
    assert.equal((await project())[1].payload.reason,"audit_storage_error","EACCES is distinct from a known reservation");
    refusePath=undefined;
    for (const invalid of ['{"id":', JSON.stringify({id:parent+"1",end:deadline,count:0}),
        JSON.stringify({id:parent,end:deadline,count:-1}), sealed.replace('"rc":0','"rc":2'),
        JSON.stringify({id:parent,end:deadline,count:0,status:"failed"}),
        JSON.stringify({end:deadline,id:parent,count:0}),
        JSON.stringify({id:parent,end:deadline,count:0}).replace('"count":0','"count":9,"count":0'),
        sealed.replace('"rc":0','"rc":2,"rc":0')]) {
      fs.writeFileSync(resultFile,invalid);
      assert.equal((await project())[1].payload.reason,"audit_receipt_invalid");
    }
    fs.rmSync(resultFile);
    const outside=path.join(temp,"unrelated");
    fs.writeFileSync(outside,sealed);
    fs.symlinkSync(outside,resultFile);
    assert.equal((await project())[1].payload.reason,"audit_storage_error","an otherwise valid symlink is refused");
    assert.equal(fs.readFileSync(outside,"utf8"),sealed);
    fs.rmSync(resultFile);
    for (const corruptAttempt of ['{', JSON.stringify({id:parent,end:deadline,status:"failed"}),
        JSON.stringify({end:deadline,id:parent}), JSON.stringify({id:parent,end:deadline}).replace('"id":','"id":"other","id":')]) {
      fs.writeFileSync(attemptFile,corruptAttempt);
      assert.equal((await project())[1].payload.reason,"audit_receipt_invalid","a corrupt attempt is distinct from a missing result");
    }
    fs.rmSync(attemptFile);
    assert.equal((await project())[1].payload.status,"incomplete");
    assert.equal(fs.existsSync(attemptFile),false,"after expiry, a fresh attempt cannot be created");
    fs.writeFileSync(attemptFile,JSON.stringify({id:parent,end:deadline}));
    fs.writeFileSync(resultFile,JSON.stringify({id:parent,end:deadline,count:2}));
    const legacy=(await project())[1];
    assert.equal(legacy.payload.candidate_count,2,"the published legacy receipt is also recoverable");
    assert.equal(legacy.payload.observed_at,null,"the original observation time of a legacy receipt is unknown");
    memory.set("daily_dependency_scan_v1",manualScan,"persistent");
    summarize(legacy);
    assert.deepEqual(memory.get("daily_dependency_scan_v1","persistent"),manualScan,
      "unknown receipt time cannot supersede a dated manual scan");
    memory.set("daily_dependency_scan_v1",undefined,"persistent");
    memory.set("daily_bound_npm_result_v1",undefined,"persistent");
    summarize(legacy);
    assert.equal(memory.get("daily_dependency_scan_v1","persistent").observed_at,null);
    assert.deepEqual(dispatch({_repository_dependency_manual:true,dependency_policy:{auto_apply:false}}),
      [{_repository_dependency_manual:true,dependency_policy:{auto_apply:false}},null,null]);

    const manual={_msgid:"5abc12",bound_request_id:"20261218T040900Z-501",bound_stage_args:"manual-codex-cli",
      payload:{event:"host_update_stage_requested",stage:"codex-cli",source:"manual"}};
    const manualAck=await submit(manual);
    assert.equal(manualAck[0],null);
    assert.match(manualAck[1].payload,/^host-update-request stage=codex-cli status=accepted request_id=\S+$/);
    assert.match(fs.readFileSync(path.join(temp,"codex-cli-requested"),"utf8"),/\nmode=manual\n$/);
    assert.match((await submit(manual))[1].payload,/status=busy request_id=none$/);
    assert.ok(Buffer.byteLength(writer.func)<=8000);
  } finally {
    fs.rmSync(temp,{recursive:true,force:true});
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

// Replay production receipts into sanitized MQTT packets without contacting a broker.
{
  const catalog=Object.fromEntries(node("daily_update_report_catalog").rules.map(rule=>[rule.p,JSON.parse(rule.to)]));
  const collect = new Function("msg","flow",node("daily_update_report_collect").func);
  const encode = new Function("msg","context","node",node("daily_update_report_encode").func);
  const fake = {get(){throw Error("production state touched in test")},set(){throw Error("test wrote state")}};
  const now = new Date().toISOString();
  const inventory = normalizeInventory({_ha_updates_test:true,payload:[
    {entity_id:"update.synthetic_radio",state:"on",last_reported:now,attributes:{friendly_name:"SMLIGHT Zigbee PRIVATE"}},
    {entity_id:"update.synthetic_integration",state:"unknown",attributes:{friendly_name:"Tuya PRIVATE"}}
  ]},runtimeNode,flow)[1].payload;
  const fixture={daily_update_inventory_last_v1:inventory,
    kia_uvo_promotion_last_result_v1:{state:"main_published",updated_at:now},
    host_update_containers_last_result_v1:{mode:"production",stage_exit:0,request_id:"PRIVATE",status:"success",
      finished_at:now,components:{image_nodered:"held",image_portainer:"converged"},readiness:"ok"}};
  const rows=()=>collect({...catalog,_daily_update_test:true,fixture},fake);
  const status=id=>rows().payload.find(v=>v.service===id).status;
  assert.equal(status("slzb_radio"),"pending");
  assert.equal(status("tuya"),"unavailable");
  assert.equal(status("alexa_system"),"not_exposed");
  assert.equal(status("kia_promotion"),"main_published");
  assert.equal(status("containers"),"incomplete");
  assert.equal(status("image_nodered"),"unknown");
  fixture.daily_receipt_containers_v1={id:"PRIVATE",used:true,finished:Date.parse(now)};
  assert.equal(status("image_nodered"),"held");
  assert.equal(status("image_portainer"),"converged");
  for (const [suffix,expected] of [["good","success"],["bad","failed"],["reset","unknown"]]){
    const fixture=JSON.parse(node("daily_update_report_"+suffix).props[1].v);
    const result=collect({...catalog,_daily_update_test:true,fixture},fake);
    assert.equal(result.payload.find(v=>v.service==="containers").status,expected);
  }
  const classes=node("daily_update_inventory_test").props[0];
  assert.equal(classes.vt,"jsonata");
  const entities=await (await import("jsonata")).default(classes.v).evaluate({});
  const normalized=normalizeInventory({_ha_updates_test:true,payload:entities},runtimeNode,flow);
  assert.equal(normalized[1].payload.pending,entities.filter(e=>e.state==="on").length);
  const resultDir=fs.mkdtempSync(path.join(os.tmpdir(),"alexa-bridge-"));
  try {
    const file=path.join(resultDir,"result");
    for (const suffix of [""," checked_at="+now,"_invalid"]){
      fs.writeFileSync(file,"alexa-media-update status=success target=v1.2.3 checked_at="+now+suffix+" private=PRIVATE request_id=demo\n");
      const payload=execFileSync("sh",[path.resolve(here,"../../scripts/read-host-alexa-media-update-result.sh")],
        {env:{...process.env,ALEXA_MEDIA_UPDATE_RESULT_FILE:file},encoding:"utf8"});
      assert.doesNotMatch(payload,/PRIVATE/);
      const parsed=parseAlexaMedia({_alexa_media_update_test:true,payload},runtimeNode,flow)[0].payload;
      fixture.alexa_media_update_last_result_v1=parsed;
      const packet=encode(rows(),fake,runtimeNode)[0].find(m=>m.topic==="smart_home/updates/alexa/state");
      assert.equal(JSON.parse(packet.payload).status,suffix?"unknown":"success");
    }
  } finally { fs.rmSync(resultDir,{recursive:true,force:true}); }
  const original=fixture.host_update_containers_last_result_v1;
  fixture.host_update_containers_last_result_v1={status:"running",started_at:now};
  assert.equal(status("image_nodered"),"running");
  assert.equal(rows().payload.find(r=>r.service==="image_nodered").finished_at,null);
  assert.equal(rows().payload.find(r=>r.service==="image_nodered").duration_ms,null);
  assert.equal(rows().payload.find(r=>r.service==="image_nodered").started_at,now);
  fixture.host_update_containers_last_result_v1=original;
  const packets=encode(rows(),fake,runtimeNode)[0];
  assert.equal(packets.length,84);
  const code="host_update_tailscale_last_result_v1";
  fixture[code]={status:"success",stage_exit:0,production:true,outcome:"current",to:"1.2.3",finished_at:now,started_at:new Date(Date.parse(now)-7000).toISOString()};
  const sample=()=>rows().payload.find(r=>r.service==="tailscale");
  assert.equal(sample().duration_ms,7000);
  assert.equal(sample().installed,"1.2.3");
  assert.equal(sample().status,"current");
  assert.match(sample().scheduled_at,/T08:30:00/);
  for(const when of [null,"invalid", new Date(Date.now()+100000).toISOString(),new Date(Date.now()-93700000).toISOString()]){
    fixture[code].finished_at=when;
    assert.notEqual(sample().status,"current");
    assert.equal(sample().proof,"unknown");
  }
  const tick=node("daily_update_report_tick"), out=node("daily_update_report_publish");
  assert.equal(tick.repeat,"120");
  assert.equal(tick.crontab,"");
  assert.equal(out.broker,node("storage_mqtt_state").broker);
  assert.equal(out.qos,"1");
  assert.equal(out.retain,"");
  assert.equal(out.topic,"");
  assert.deepEqual(flows.filter(n=>n.wires?.flat().includes(out.id)).map(n=>n.id),["daily_update_report_route"]);
  const history=node("storage_visual_history_fetch");
  assert.equal(history.entityId,"sensor.raspberry_pi_storage_usage");
  assert.equal(history.entityIdType,"equals");
  assert.equal(history.relativeTime,"8 days");
  assert.equal(history.useRelativeTime,true);
  assert.equal(node(history.server).type,"server");
  assert.equal(new Set(packets.map(p=>p.topic)).size,packets.length);
  assert.doesNotMatch(JSON.stringify(packets),/PRIVATE|synthetic_radio|request_id/);
  for(const packet of packets){
    assert.equal(packet._daily_update_test,true);
    if(packet.retain){
      assert.match(packet.topic,/^homeassistant\/sensor\/atualizacao_[a-z0-9_]+\/config$/);
      assert.equal(JSON.parse(packet.payload).expire_after,360);
    }else assert.match(packet.topic,/^smart_home\/updates\/[a-z0-9_]+\/state$/);
  }
  assert.deepEqual(node("daily_update_report_route").wires,[["daily_update_report_dry"],["daily_update_report_publish"]]);
  assert.equal(node("daily_update_report_tick").once,false);
  for(const id of ["eva_exposure","codex_models","vault","tailscale"]) {
    assert.match(node("daily_update_"+id+"_parse_result").func,/audience: "owner"/);
  }
  console.log("Daily status replay passed for",packets.length/2,"MCP sensor states.");
}
