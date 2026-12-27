#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";
import { installCoordinatorFirmwareFlow } from "./install-coordinator-firmware-flow.mjs";
import { installVpnKeyExpiryFlow } from "./install-vpn-key-expiry-flow.mjs";
import { installEvaExposureFlow } from "./install-eva-exposure-flow.mjs";
import { installEvaLeaseFlow } from "./install-eva-lease-flow.mjs";
import { installCodexModelsFlow } from "./install-codex-models-flow.mjs";
import { installTailscaleUpdateFlow } from "./install-tailscale-update-flow.mjs";
import { installVaultUpdateFlow } from "./install-vault-update-flow.mjs";
import { installOmadaApFirmwareFlow } from "./install-omada-ap-firmware-flow.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const outputPath = path.resolve(process.argv[3] ?? sourcePath);
const flows = JSON.parse(fs.readFileSync(sourcePath, "utf8"));

const TAB = "daily_host_updates_tab";
const SERVER = "4126427d5e161a03";
const owned = (id) => id === TAB || id.startsWith("daily_update_");
const functionNode = (id, group, name, func, outputs, x, y, wires) => ({
  id, type: "function", z: TAB, g: group, name, func, outputs,
  timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires,
});

// Git admits the copy during 01:00–01:20 BRT. The DietPi handoff can
// recover across several 60-second polls, for up to 10 minutes after the copy
// and only before 02:00 BRT of that same scheduled cycle.
const offsitePolicy = {
  copyAdmissionMs: 20 * 60_000,
  updateAfterCopyMs: 10 * 60_000,
  updateAfterSlotMs: 60 * 60_000,
};
const offsiteCycleSlot = String.raw`const cycleSlot = Date.parse(state?.day + "T01:00:00-03:00");
const scheduledIntent = state?.at >= cycleSlot && state.at < cycleSlot + ${offsitePolicy.copyAdmissionMs} &&
    (state.slot === undefined || state.slot === cycleSlot);`;

const utcReceiptTime = String.raw`const time = value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
    ? Date.parse(value) : NaN;`;

// Accept a fresh DietPi receipt before 03:00 BRT, with at most 10 minutes
// to cross the Core handoff. The Core poll runs every minute.
const coreAfterDietpiMs = 10 * 60_000;
const coreReadFreshMs = 2 * 60_000;
const containersAfterCoreMs = 10 * 60_000;
const nightlyCutoff = (value) =>
  `Date.parse(new Date(${value}-10800000).toJSON()?.slice(0,10)+"T03:00:00-03:00")`;
const coreWindow = String.raw`const day = new Date(ack.at - 10800000).toISOString().slice(0,10);
const midnight = Date.parse(day + "T00:00:00-03:00");
const deadline = Math.min(end+${coreAfterDietpiMs},midnight+10800000);`;

const coreDispatchGate = String.raw`${coreWindow}
const read = flow.get("daily_core_seen_v1" + (test ? "__test" : ""),"memoryOnly");
const handoff = flow.get("daily_core_handoff_v1" + (test ? "__test" : ""),store);
const accepted = flow.get("daily_receipt_core_v1" + (test ? "__test" : ""),store);
const mayDispatch = now < deadline && read && now >= read.at && now-read.at <= ${coreReadFreshMs} &&
    (read.empty || read.stamp < midnight) && handoff?.dietpi !== ack.id && accepted?.dietpi !== ack.id;`;

const prepareCore = String.raw`const test = msg._daily_update_test === true || msg.payload?.test_mode === true;
const fixture = test && msg.dietpi_handoff_test === true;
if (!test || fixture) {
    const store=test?"memoryOnly":"persistent", suffix=test?"__test":"";
    const ack=flow.get("daily_receipt_dietpi_v1"+suffix,store), end=msg.dietpi_finished_at;
    const now=fixture ? msg.dietpi_handoff_now : Date.now();
    if (msg.release!==true || !ack?.used || ack.id!==msg.dietpi_request || ack.finished!==end ||
        ack.offsite!==msg.offsite_request || ack.git!==msg.git_receipt_id) return null;
    ${coreDispatchGate}
    if (!mayDispatch) return null;
    flow.set("daily_core_handoff_v1"+suffix,{phase:"dispatching",dietpi:ack.id,offsite:ack.offsite,git:ack.git,at:now},store);
}
msg._daily_update_test=test;
msg.payload={version:1,event:"host_update_stage_requested",stage:"home-assistant-core",
    source:test?"manual_test":msg.payload?.stage ?? "previous_stage",test_mode:test,requested_at:new Date().toISOString()};
node.status({fill:test?"blue":"green",shape:"dot",text:test?"TESTE preparado":"Core solicitado"});
return msg;`;

const coreAck = String.raw`const store="persistent", key="daily_core_handoff_v1", handoff=flow.get(key,store);
const reply=/^host-update-request stage=home-assistant-core status=accepted request_id=([0-9]{8}T[0-9]{6}Z-[0-9]+)$/.exec(String(msg.payload ?? "").trim());
if (!reply || msg.rc?.code!==0 || msg.rc.signal || msg._daily_update_test ||
    handoff?.phase!=="dispatching" || handoff.dietpi!==msg.dietpi_request ||
    handoff.offsite!==msg.offsite_request || handoff.git!==msg.git_receipt_id) return null;
const prior=flow.get("daily_receipt_core_v1",store);
if (prior?.dietpi===handoff.dietpi && prior.id!==reply[1]) return null;
if (prior?.id!==reply[1]) flow.set("daily_receipt_core_v1",{id:reply[1],at:handoff.at,dietpi:handoff.dietpi,
    offsite:handoff.offsite,git:handoff.git,used:false},store);
flow.set(key,{...handoff,phase:"released",id:reply[1]},store);
node.status({fill:"green",shape:"dot",text:"pedido aceito"});
return null;`;

const prepareOffsiteBackupRequest = String.raw`const test = msg._offsite_backup_test === true || msg.payload?.test_mode === true;
const p = msg.payload || {}, now = Date.now();
const normal = p.event === "git_backup_completed" && p.status === "success" && p.reason === "none" && msg.copy_only === false;
const copy = p.event === "git_backup_deferred_copy" && p.status === "deferred" &&
    p.reason === "validation_busy" && p.bridge_deferred === true && msg.copy_only === true;
if (!test) {
    if ((!normal && !copy) || p.origin !== "scheduled" || !/^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(p.request_id) ||
        !Number.isSafeInteger(msg.git_deadline) || now >= msg.git_deadline || msg.git_deadline-now > 90000) {
        node.warn("offsite_invalid_git_intent"); return null;
    }
    const slot = msg.git_slot;
    if (!Number.isSafeInteger(slot)) return null;
    const day = new Date(now).toISOString().slice(0,10);
    const state = {day, slot, at:now};
    ${offsiteCycleSlot}
    if (!scheduledIntent || msg.git_deadline > cycleSlot + ${offsitePolicy.copyAdmissionMs}) return null;
    const previous = flow.get("offsite_intent_v2","persistent");
    if (previous && previous.day >= day) return null;
    msg.offsite_git = p.request_id;
    flow.set("offsite_intent_v2",{...state,git:p.request_id,mode:normal?"normal":"copy",phase:"pending"},"persistent");
}
msg._offsite_backup_test = test;
msg.payload = {version:1,event:"offsite_backup_requested",source:test?"manual_test":copy?"git_deferred":"git_backup",
    git_backup_finished_at:p.finished_at,test_mode:test};
node.status({fill:"blue",shape:"dot",text:copy?"Só cópia · Git adiado":"Aguardar aceite"});
return msg;`;

const offsiteAck = String.raw`const key="offsite_intent_v2", state=flow.get(key,"persistent");
if (!state || state.phase !== "pending" || msg.offsite_git !== state.git || msg._offsite_backup_test) return null;
const ack=/^host-update-request stage=offsite-backup status=accepted request_id=([0-9]{8}T[0-9]{6}Z-[0-9]+)$/.exec(String(msg.payload).trim());
if (ack?.[1] && ack[1] === state.id) return null;
if (!ack || Date.now()-state.at > 30000 || state.id) {
    flow.set(key,{...state,phase:"blocked"},"persistent");
    node.error("offsite_acceptance_unconfirmed",msg); return null;
}
const terminal = state.early_terminal_results?.find(result=>result.request_id===ack[1]);
const failed = terminal || state.early_terminal_request_ids?.includes(ack[1]);
flow.set(key,{...state,id:ack[1],phase:failed?"blocked":state.rc?"accepted":"pending",...(terminal?{terminal}: {})},"persistent");
if (terminal) flow.set("offsite_backup_last_result_v1",terminal,"persistent");
if (failed) return null;
node.status({fill:"blue",shape:"dot",text:"Aceito · conferir ID"});
return null;`;
const parseOffsiteBackupResult = String.raw`const test = msg._offsite_backup_test === true || msg.payload?.test_mode === true;
const fixture = test && msg._offsite_backup_test === true ? msg.offsite_receipt_fixture : undefined;
const key = "offsite_intent_v2", store = "persistent", now = fixture ? fixture.now : Date.now();
const saveIntent = value => {
    if (fixture) fixture.intent=value;
    else flow.set(key,value,store);
};
const resultKey = test ? "offsite_backup_last_result_v1__test" : "offsite_backup_last_result_v1";
const previous = test ? flow.get(resultKey) : flow.get(resultKey,store);
const state = fixture ? fixture.intent : test ? null : flow.get(key,store);
const raw = String(msg.payload ?? "").trim();
const readOk = msg.rc?.code === 0 && !msg.rc.signal;
const fields = Object.create(null);
let exact = raw.startsWith("host-update stage=offsite-backup ") && raw.length <= 700 && !/[\r\n]/.test(raw);
const exitCodes = [];
for (const token of raw.split(" ").slice(1)) {
    const pair = /^([a-z_][a-z_0-9]*)=([^ ]+)$/.exec(token);
    if (!pair) { exact=false; break; }
    const [,k,v] = pair;
    if (k==="exit_code") exitCodes.push(v);
    else if (k in fields && !(k==="stage" && v===fields[k])) exact=false;
    fields[k]=v;
}
const id = fields.request_id ?? "unknown", status = fields.status;
const components = Number(fields.components ?? NaN);
const capture = fields.capture_verified === "true";
const remote = fields.remote_verified === "true";
const protection = fields.protected === "true";
const mqtt = ["verified","not_installed","failed","unknown"].includes(fields.mqtt_coordination) ? fields.mqtt_coordination : "unknown";
const healthy = [13,14].includes(components) && capture && remote && protection && ["verified","not_installed"].includes(mqtt);
const result = {
    version:1,signature:[id,status,components,capture,remote,protection,mqtt].join(":"),
    status,request_id:id,started_at:fields.started_at ?? null,finished_at:fields.finished_at ?? null,
    components:Number.isFinite(components)?components:null,capture_verified:capture,remote_verified:remote,
    protected:protection,mqtt_coordination:mqtt,test_mode:test,observed_at:now
};
const report = result => {
    if (test) flow.set(resultKey,result); else flow.set(resultKey,result,store);
    node.status({fill:result.status==="success"?"green":result.status==="running"?"blue":result.status==="deferred"?"yellow":"red",
        shape:["success","running"].includes(result.status)?"dot":"ring",
        text:result.status==="success"?"backup externo verificado":result.status});
};
const fail = result => {
    if (!test && result.status!=="deferred") node.error("offsite_backup_blocked_updates status="+result.status+" request_id="+result.request_id,{...msg,payload:result});
};
if (test && !fixture) {
    result.status = status==="success" && (!healthy || exitCodes.length) ? "failed" : status;
    report(result);
    msg.payload=result;
    return [msg,null];
}

// The bound terminal receipt is durable independently of the status display.
// Restore the display if interrupted between the two writes.
if (state?.terminal) {
    if (previous?.signature!==state.terminal.signature) report(state.terminal);
    return [null,null];
}
if (!raw || !["running","success","failed","deferred","unavailable"].includes(status)) {
    if (raw && !test) node.error("offsite_backup_result_unrecognized",msg);
    return [null,null];
}
${offsiteCycleSlot}
const validId = /^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(id);
${utcReceiptTime}
const start = time(fields.started_at), end = time(fields.finished_at);
const collecting = state?.phase==="pending" && !state.id && now-state.at<=30000;
const matches = state?.id===id;
const timed = scheduledIntent && end>=state.at-999 && end<=now &&
    (fields.started_at===undefined || start>=state.at-999 && start<=end);
const gitMatches = fields.git_request===state?.git && fields.git_status===(state?.mode==="normal"?"success":"deferred");
const current = readOk && exact && validId && fields.stage==="offsite-backup" && timed;
const complete = status==="success" && current && healthy && fields.recorder_included==="true" &&
    ["13","14"].includes(fields.components) && fields.stage_exit==="0" && fields.reason==="completed" &&
    fields.mode==="production" && fields.readiness==="ok" && !("success_receipt_error" in fields) &&
    start>=state.at-999 && start<cycleSlot+${offsitePolicy.copyAdmissionMs} && gitMatches;
const terminal = current && (
    ["failed","deferred","unavailable"].includes(status) && (!fields.git_request || fields.git_request===state.git) ||
    complete && exitCodes.length>0
);
if (terminal && (matches || collecting)) {
    if (status==="success") {
        result.status="failed";
        result.signature += ":contradictory_exit";
    }
    if (matches) {
        saveIntent({...state,phase:"blocked",terminal:result});
        report(result);
    } else {
        const evidence = state.early_terminal_results ?? [];
        if (evidence.some(receipt=>receipt.request_id===id)) return [null,null];
        if (evidence.length===8) {
            saveIntent({...state,phase:"blocked"});
            return [null,null];
        }
        saveIntent({...state,early_terminal_results:[...evidence,result]});
    }
    fail(result);
    return [null,null];
}
if (!state) {
    // Keep the legacy failure monitor for observations without an active intent.
    if (["failed","deferred","unavailable"].includes(status) && previous?.signature!==result.signature) {
        report(result);
        fail(result);
    }
    return [null,null];
}
if (!matches) return [null,null];
if (readOk && exact && status==="running" && state.phase==="accepted" && previous?.signature!==result.signature) report(result);
if (!complete || exitCodes.length || !state.rc || !["accepted","verified","copy_done"].includes(state.phase)) return [null,null];

// A poll repeats the same fully bound receipt until the DietPi bridge accepts.
// A different success cannot replace evidence for a receipt already verified.
if (state.receipt && state.receipt!==raw) return [null,null];
const releaseDeadline = Math.min(end+${offsitePolicy.updateAfterCopyMs},cycleSlot+${offsitePolicy.updateAfterSlotMs});
const copy = state.mode==="copy";
if (!state.receipt) saveIntent({...state,phase:copy?"copy_done":"verified",receipt:raw,releaseDeadline});
if (previous?.signature!==result.signature || previous.finished_at!==result.finished_at) report(result);
if (copy && state.phase==="copy_done") return [null,null];
if (!copy && now>=releaseDeadline) {
    node.status({fill:"yellow",shape:"ring",text:"Cópia verificada · prazo de updates encerrado"});
    return [null,null];
}
msg.stage_line=raw;
msg.offsite_release=!copy;
if (fixture) msg._daily_update_test=true;
msg.payload={version:1,event:copy?"offsite_copy_only":"offsite_backup_completed",
    request_id:id,git_request:state.git,status:"success",finished_at:fields.finished_at,mqtt_coordination:mqtt,test_mode:test};
return [null,msg];`;

const prepareRequest = String.raw`const test = msg._daily_update_test === true || msg.payload?.test_mode === true;
const fixture = test && msg._offsite_backup_test === true ? msg.offsite_receipt_fixture : undefined;
if (!test || fixture) {
    const key="offsite_intent_v2", receipt=msg.payload;
    const state=fixture ? fixture.intent : flow.get(key,"persistent");
    const now=fixture ? fixture.now : Date.now();
    if (state?.phase!=="verified" || state.mode!=="normal" || state.rc!==true ||
        msg.release!==true || msg.offsite_release!==true || receipt?.event!=="offsite_backup_completed" ||
        receipt.status!=="success" || state.id!==receipt.request_id || state.git!==receipt.git_request ||
        !(now<state.releaseDeadline)) return null;
    // The bridge assigns its own ID. After this point the host receipt must
    // resolve an uncertain dispatch before the flow can release this cycle.
    const dispatching={...state,phase:"dispatching",dispatchedAt:now};
    if (fixture) fixture.intent=dispatching;
    else flow.set(key,dispatching,"persistent");
    msg.offsite_request=state.id;
    msg.git_receipt_id=state.git;
}
msg._daily_update_test = test;
msg.payload = {version:1,event:"daily_update_requested",source:test?"manual_test":"offsite_backup",
    backup_finished_at:msg.payload?.finished_at ?? null,test_mode:test};
node.status({fill:test?"blue":"green",shape:"dot",text:test?"TESTE preparado":"backup concluído; solicitando"});
return msg;`;

const dietpiReceiptStore = String.raw`const key="offsite_intent_v2", dietpiKey="daily_receipt_dietpi_v1", store="persistent";
const state=flow.get(key,store);
const accepted=flow.get(dietpiKey,store);
const matched=state && accepted?.offsite===state.id && accepted?.git===state.git;
const record = (id,at) => {
    if (!matched) flow.set(dietpiKey,{id,at,git:state.git,offsite:state.id,used:false},store);
    if (state.phase!=="released") flow.set(key,{...state,phase:"released"},store);
};`;
const dietpiAck = String.raw`${dietpiReceiptStore}
const reply = /^host-update-request stage=dietpi status=accepted request_id=([0-9]{8}T[0-9]{6}Z-[0-9]+)$/.exec(String(msg.payload ?? "").trim());
if (msg._daily_update_test || msg._offsite_backup_test || state?.phase!=="dispatching" ||
    msg.offsite_request!==state.id || msg.git_receipt_id!==state.git || msg.rc?.code!==0 || msg.rc.signal ||
    !reply || matched && accepted.id!==reply[1]) return null;
record(reply[1],state.dispatchedAt);
node.status({fill:"green",shape:"dot",text:"pedido aceito"});
return null;`;

// The locked DietPi worker binds its original stage ID to both receipts.
// Recover that ID before applying the display's signature deduplication.
const dietpiHostProof = String.raw`let resumed=false;
if (!TEST_MODE && msg.rc?.code===0 && !msg.rc.signal) {
    ${dietpiReceiptStore}
    ${offsiteCycleSlot}
    if (state?.mode==="normal" && state.rc===true && scheduledIntent &&
        ["accepted","verified","dispatching","released"].includes(state.phase)) {
        const raw=String(receipt ?? "").trim();
        const fields=Object.create(null);
        let exact=raw.startsWith("host-update stage=dietpi ") && raw.length<=1024 && !/[\r\n]/.test(raw);
        for (const item of raw.split(" ").slice(1)) {
            const pair=/^([a-z_][a-z_0-9]*)=([^ ]+)$/.exec(item);
            if (!pair) {exact=false; break;}
            const [,k,v]=pair;
            if (k in fields && !(k==="stage" && v===fields[k])) exact=false;
            fields[k]=v;
        }
        ${utcReceiptTime}
        const start=time(fields.started_at), end=time(fields.finished_at), now=Date.now();
        const deadline=state.releaseDeadline ?? cycleSlot+${offsitePolicy.updateAfterSlotMs};
        if (exact && /^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(requestId) && fields.request_id===requestId &&
            fields.stage==="dietpi" && fields.status===status && fields.offsite_request===state.id && fields.git_request===state.git &&
            start>=(state.dispatchedAt ?? state.at)-999 && start<=now && start<deadline &&
            (status==="running" || start<=end && end<=now) && (!matched || accepted.id===requestId)) {
            record(requestId,state.dispatchedAt ?? start);
            resumed=!matched;
        }
    }
}`;

const recordRequest = `const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 400);
const status = text.match(/\\bstatus=(accepted|coalesced)\\b/)?.[1];
if (!status) {
    node.error("daily_update_request_unrecognized", msg);
    node.status({ fill: "red", shape: "ring", text: "resposta inválida" });
    return null;
}
node.status({ fill: status === "accepted" ? "green" : "yellow", shape: "dot", text: status === "accepted" ? "solicitação aceita" : "solicitação coalescida" });
return null;`;

const recordExecError = `const detail = String(msg.payload ?? "indisponível").replace(/[\\r\\n]+/g, " ").slice(0, 240);
node.status({ fill: "red", shape: "ring", text: "ponte indisponível" });
node.error("daily_update_bridge_unavailable detail=" + detail, msg);
return null;`;

const recordCompletion = `const result = msg.payload;
const rawCode = result && typeof result === "object" ? result.code : result;
const code = typeof rawCode === "number" && Number.isInteger(rawCode) ? rawCode : null;
const signal = ["SIGTERM", "SIGKILL", "SIGINT"].includes(result?.signal) ? result.signal : "none";
const reason = code !== null ? "exit_status" : signal !== "none" ? "interrupted" :
    ["ETIMEDOUT", "ENOENT", "EACCES", "EAGAIN", "ENOMEM"].includes(rawCode) ? rawCode : "unknown_result";
if (code !== 0 || signal !== "none") {
    node.status({ fill: "red", shape: "ring", text: "ponte " + reason + " código " + String(code) });
    if (msg._daily_update_test !== true && msg.payload?.test_mode !== true) node.error("daily_update_bridge_exit_failed code=" + String(code) + " reason=" + reason + " signal=" + signal, { _msgid: msg._msgid });
}
return null;`;

const coreReadCompletion = String.raw`if (!msg._daily_update_test && ((msg.payload?.code ?? msg.payload)!==0 || msg.payload?.signal)) {
    const last=flow.get("daily_core_seen_v1","memoryOnly");
    flow.set("daily_core_seen_v1",{...last,at:undefined},"memoryOnly");
}
` + recordCompletion;

const offsiteError = `const state=flow.get("offsite_intent_v2","persistent");
if (state && msg.offsite_git===state.git && !msg._offsite_backup_test && ["pending","accepted"].includes(state.phase))
    flow.set("offsite_intent_v2",{...state,phase:"blocked"},"persistent");
` + recordExecError;
const offsiteCompletion = `const state = flow.get("offsite_intent_v2","persistent");
if (state?.phase === "pending" && !msg._offsite_backup_test && msg.offsite_git === state.git) {
    const ok=(msg.payload?.code ?? msg.payload) === 0 && !msg.payload?.signal && Date.now()-state.at <= 30000;
    flow.set("offsite_intent_v2",{...state,rc:ok,phase:!ok?"blocked":state.id?"accepted":"pending"},"persistent");
}
` + recordCompletion;

const finalizeRepositoryAudit = String.raw`if (msg._daily_update_test || msg._repository_dependency_test || msg.payload?.test_mode ||
    msg.dependency_policy?.auto_apply!==false) return null;
if (!msg.bound_parent) return msg._repository_dependency_manual===true?[msg,null,null]:null;
if (msg.npm_audit==="replay") return [null,msg,null];
const ack=flow.get("daily_receipt_codex_cli_v1","persistent"), now=Date.now();
const cutoff=${nightlyCutoff("ack?.at")};
const deadline=Math.min(ack?.finished+600000,cutoff);
const verified=ack?.bound && ack.used && ack.receipt && ack.id===msg.bound_parent &&
    ack.finished===msg.bound_finished && deadline===msg.bound_deadline && now>=ack.finished;
if (!verified) return null;
const known=flow.get("daily_bound_npm_result_v1","persistent");
if (known?.parent===ack.id && known.projected) return null;
if (["reserve","recover"].includes(msg.npm_audit) && msg.npm_recorded!==true)
    return msg.release===true && now<cutoff+75600000?[null,null,msg]:null;
const key="daily_bound_npm_running_v1", state=flow.get(key,"memoryOnly");
if (state?.parent!==msg.bound_parent || state.deadline!==deadline || msg.npm_recorded!==true) return null;
if (msg.npm_audit==="result" && state.phase==="reconcile" && state.at===msg.npm_observed_at && now>=state.at)
    return [null,msg,null];
if (msg.npm_audit!=="reserve" || state.phase!=="reserved" || now>=deadline) return null;
flow.set(key,{...state,phase:"running",at:now},"memoryOnly");
return [msg,null,null];`;

const normalizeRepositoryDependencyAudit = `const TEST_MODE = msg._repository_dependency_test === true;
if (msg.npm_audit==="replay") {
    if (TEST_MODE || msg._daily_update_test) return null;
    const parent=msg.bound_parent, deadline=msg.bound_deadline, now=Date.now();
    const ack=flow.get("daily_receipt_codex_cli_v1","persistent");
    if (!ack?.bound || !ack.used || !ack.receipt || ack.id!==parent || ack.finished!==msg.bound_finished ||
        deadline!==Math.min(ack.finished+600000,${nightlyCutoff("ack.at")}) || now<ack.finished ||
        now>=${nightlyCutoff("ack.at")}+75600000) return null;
    const known=flow.get("daily_bound_npm_result_v1","persistent");
    if (known?.parent===parent && known.projected===true) return null;
    const attemptValid=msg.npm_attempt===JSON.stringify({id:parent,end:deadline});
    let receipt;
    try {receipt=JSON.parse(msg.payload);} catch {}
    const fields={id:parent,end:deadline,count:receipt?.count};
    const timed=Number.isSafeInteger(receipt?.at) && receipt.at>=ack.finished &&
        receipt.at<=now && [0,1].includes(receipt.rc);
    const canonical=msg.payload===JSON.stringify(fields) ||
        timed && msg.payload===JSON.stringify({...fields,rc:receipt.rc,at:receipt.at});
    if (attemptValid && canonical && Number.isSafeInteger(receipt?.count) && receipt.count>=0 && !msg.npm_io_error) {
        const key="daily_bound_npm_running_v1", state=flow.get(key,"memoryOnly");
        if (state?.parent===parent && state.deadline===deadline)
            flow.set(key,{...state,phase:"completed"},"memoryOnly");
        return [null,{payload:{status:"scanned",candidate_count:receipt.count,parent,deadline,observed_at:receipt.at??null}}];
    }
    const missing=msg.payload===null && (attemptValid || msg.npm_attempt===null);
    const reason=msg.npm_io_error?"audit_storage_error":missing?"audit_receipt_unknown":"audit_receipt_invalid";
    const scan=flow.get("daily_dependency_scan_v1","persistent");
    if (scan?.parent===parent && scan?.reason===reason) return null;
    if (msg.npm_io_error) node.warn("repository_dependency_audit_storage_error");
    return [null,{payload:{status:"incomplete",parent,deadline,reason,observed_at:now,finished:ack.finished}}];
}
const runningKey="daily_bound_npm_running_v1";
const running=msg.bound_parent?flow.get(runningKey,"memoryOnly"):null;
const nominal=msg.npm_audit==="result" && msg.npm_recorded===true;
if (msg.bound_parent && (TEST_MODE || msg._daily_update_test || running?.parent!==msg.bound_parent ||
    running.deadline!==msg.bound_deadline || running.phase!==(nominal?"reconcile":"running"))) return null;
let report = msg.payload;
try {
    if (typeof report === "string") report = JSON.parse(report);
} catch {
    report = null;
}
if (!report || report.version!==1 || report.status!=="ok" || !Array.isArray(report.candidates)) {
    if (running) flow.set(runningKey,{...running,phase:"reconcile"},"memoryOnly");
    if (!TEST_MODE) node.error("repository_dependency_audit_unavailable",msg);
    return [null,null];
}
if (running) {
    if (![0,1].includes(msg.rc?.code) || msg.rc.signal) {
        flow.set(runningKey,{...running,phase:"reconcile"},"memoryOnly");
        return null;
    }
    if (!nominal) {
        const at=Date.now();
        if (at<msg.bound_finished) {
            flow.set(runningKey,{...running,phase:"reconcile"},"memoryOnly");
            return null;
        }
        flow.set(runningKey,{...running,phase:"writing",at},"memoryOnly");
        Object.assign(msg,{payload:report,npm_audit:"result",npm_recorded:false,npm_observed_at:at});
        return [null,null,msg];
    }
    if (running.at!==msg.npm_observed_at) return null;
    flow.set(runningKey,{...running,phase:"completed"},"memoryOnly");
}
const candidates = report.candidates.map((candidate) => ({
    payload: candidate,
    dependency_policy: msg.dependency_policy,
    _repository_dependency_test: TEST_MODE
}));
const summary = {
    payload: { version: 1, status: "scanned", candidate_count: candidates.length, test_mode: TEST_MODE,
        parent:msg.bound_parent,deadline:msg.bound_deadline,observed_at:msg.npm_observed_at },
    _repository_dependency_test: TEST_MODE
};
node.status({ fill: candidates.length ? "yellow" : "green", shape: "dot", text: candidates.length + " vulnerável(is)" });
return [candidates.length ? candidates : null, summary];`;

const prepareRepositoryDependencyRequest = `const candidate = msg.payload;
if (!candidate || typeof candidate.package !== "string" || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(candidate.package)) {
    if (!msg._repository_dependency_test) node.error("repository_dependency_candidate_invalid", msg);
    return null;
}
msg.repository_dependency = candidate;
msg.payload = candidate.package;
node.status({ fill: msg._repository_dependency_test ? "blue" : "green", shape: "dot", text: candidate.package + " elegível" });
return msg;`;

const recordRepositoryDependencyRequest = `const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 400);
const status = text.match(/\\bstatus=(accepted|coalesced|deferred)\\b/)?.[1];
if (!status) {
    node.error("repository_dependency_request_unrecognized", msg);
    return null;
}
node.status({ fill: status === "accepted" ? "green" : "yellow", shape: "dot", text: status });
return null;`;

const parseRepositoryDependencyResult = `const TEST_MODE = msg._repository_dependency_test === true;
const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 700);
if (!text) return [null, null, null];
const statusMatches = [...text.matchAll(/\\bstatus=(running|success|current|failed|deferred)\\b/g)];
const status = statusMatches.at(-1)?.[1];
const packageMatches = [...text.matchAll(/\\bpackage=([a-z0-9._-]+)\\b/g)];
const packageName = packageMatches.at(-1)?.[1] ?? "unknown";
const requestId = text.match(/\\brequest_id=([^ ]+)\\b/)?.[1] ?? "unknown";
if (!status) {
    if (!TEST_MODE) node.error("repository_dependency_result_unrecognized", msg);
    return [null, null, null];
}
const reason = [...text.matchAll(/\\breason=(nodered_dependency_validation_failed|residential_heavy_work_deferred|backup_prerequisites_missing)(?= |$)/g)].at(-1)?.[1] ?? null;
const rollback = [...text.matchAll(/\\brollback=(verified|unconfirmed|not_required)(?= |$)/g)].at(-1)?.[1] ?? null;
const result = {
    version: 1, status, package: packageName, request_id: requestId, reason, rollback,
    started_at: text.split(" ").find(t=>t.startsWith("started_at="))?.slice(11) ?? null,
    finished_at: text.split(" ").find(t=>t.startsWith("finished_at="))?.slice(12) ?? null,
    from: text.match(/\\bfrom=([^ ]+)\\b/)?.[1] ?? null,
    to: text.match(/\\bto=([^ ]+)\\b/)?.[1] ?? null,
    test_mode: TEST_MODE, observed_at: Date.now()
};
const signature = [packageName, requestId, status, result.to].join(":");
const key = TEST_MODE ? "repository_dependency_last_result_v1__test" : "repository_dependency_last_result_v1";
const previous = TEST_MODE ? flow.get(key) : flow.get(key, "persistent");
if (!TEST_MODE && previous?.signature === signature && (status !== "deferred" || previous.reason === reason)) return [null, null, null];
result.signature = signature;
if (TEST_MODE) flow.set(key, result); else flow.set(key, result, "persistent");
msg.payload = result;
node.status({ fill: status === "failed" ? "red" : status === "success" || status === "current" ? "green" : "yellow", shape: status === "failed" ? "ring" : "dot", text: packageName + ": " + status });
if (TEST_MODE) return [msg, null, null];
if (status === "failed") {
    node.error("repository_dependency_update_failed package=" + packageName + " request_id=" + requestId
        + (reason ? " reason=" + reason : "") + (rollback ? " rollback=" + rollback : ""), msg);
    return [null, null, null];
}
if (status === "success") return [null, msg, null];
if (status === "deferred" && reason) {
    node.status({fill:"yellow",shape:"ring",text:reason});
    return [null,null,null];
}
if (status === "deferred") return [null, null, msg];
return [null, null, null];`;

const recordRepositoryDependencyBlocked = `const candidate = msg.payload ?? {};
if (msg.reset === true && msg._repository_dependency_test === true) {
    flow.set("dependency_hold_test",undefined,"memoryOnly");
    node.status({fill:"grey",shape:"ring",text:"simulação limpa"});
    return null;
}
if (candidate.fix_available === true && candidate.managed_surface === "override" &&
    msg.dependency_policy?.severities?.includes(candidate.severity) && msg.dependency_policy?.auto_apply === false &&
    /^[a-z0-9][a-z0-9._-]{0,79}$/.test(candidate.package || "")) {
    const test = msg._repository_dependency_test === true;
    const key = test ? "dependency_hold_test" : "dependency_hold";
    const store = test ? "memoryOnly" : "persistent";
    const held = flow.get(key,store) || {};
    const name = "package_"+candidate.package;
    if (held[name] && held[name].signature === candidate.signature) return null;
    const item = {status:"deferred",reason:"residential_heavy_work_deferred",package:candidate.package,
        signature:candidate.signature,at:Date.now(),test_mode:test};
    held[name] = item;
    flow.set(key,held,store);
    node.status({fill:"yellow",shape:"ring",text:candidate.package+" · adiado no Raspberry"});
    msg.payload = item;
    return test ? msg : null;
}
node.status({ fill: "yellow", shape: "ring", text: String(candidate.package ?? "candidato") + " bloqueado pela política" });
if (msg._repository_dependency_test) {
    msg.payload = { version: 1, status: "policy_blocked", package: candidate.package ?? null, test_mode: true };
    return msg;
}
node.warn("repository_dependency_candidate_blocked package=" + String(candidate.package ?? "unknown"));
return null;`;

const boundStages = {
  containers: {slug:"containers",parent:"core"},
  "codex-cli": {slug:"codex_cli",parent:"containers"},
};
const requestIdPattern = String.raw`[0-9]{8}T[0-9]{6}Z-[0-9]+`;
const boundPublicationMs = 120_000;
const makeQueueRequestId = String.raw`const queueId=(at,trace)=>{
    if (typeof trace!=="string" || !/^[a-f0-9]{1,16}(?:\.[a-f0-9]{1,16})?$/i.test(trace)) return null;
    const stamp=new Date(at).toISOString().replace(/[-:]/g,"").slice(0,15)+"Z";
    return stamp+"-"+BigInt("0x"+trace.replace(".","").slice(-16)).toString();
};`;
const boundDispatchGate = (slug) => String.raw`const cutoff=${nightlyCutoff("ack?.at")};
const deadline=Math.min(ack?.finished+${containersAfterCoreMs},cutoff);
const read=flow.get("daily_bound_seen_${slug}_v1"+suffix,"memoryOnly");
const claim=flow.get("daily_bound_handoff_${slug}_v1"+suffix,store);
const child=flow.get("daily_receipt_${slug}_v1"+suffix,store);
const mayResume=!test && claim?.parent===ack.id && claim.phase==="dispatching" &&
    !claim.id && /^${requestIdPattern}$/.test(claim.requestId) && claim.deadline===deadline &&
    Number.isSafeInteger(claim.at) && now>=claim.at && now<claim.at+${boundPublicationMs};
const canDispatch=now<deadline && read && now>=read.at && now-read.at<=${coreReadFreshMs} &&
    (read.empty || read.stamp<cutoff-10800000) && (claim?.parent!==ack.id || mayResume) && child?.parent!==ack.id;`;

const prepareHostStage = (stage) => {
  const {slug,parent}=boundStages[stage];
  return String.raw`const test=msg._daily_update_test===true || msg.payload?.test_mode===true;
const fixture=test && msg.bound_handoff_test===true;
const manual=${stage === "codex-cli"} && msg.payload?.stage==="manual" && !fixture;
msg._daily_update_test=test;
${makeQueueRequestId}
if (!manual && (!test || fixture)) {
    const store=test?"memoryOnly":"persistent", suffix=test?"__test":"";
    const ack=flow.get("daily_receipt_${parent}_v1"+suffix,store);
    const now=fixture?msg.bound_handoff_now:Date.now();
    if (msg.release!==true || !ack?.used || !ack.receipt || ack.id!==msg.bound_parent ||
        ack.finished!==msg.bound_finished || !/^${requestIdPattern}$/.test(ack.id)) return null;
    ${boundDispatchGate(slug)}
    if (!canDispatch || deadline!==msg.bound_deadline || !/^\d{13}$/.test(String(deadline))) return null;
    const id=mayResume?claim.requestId:queueId(now,fixture?"f00d":msg._msgid);
    if (!id) return null;
    if (!mayResume) flow.set("daily_bound_handoff_${slug}_v1"+suffix,
        {phase:"dispatching",parent:ack.id,deadline,at:now,requestId:id},store);
    msg.bound_request_id=id;
    msg.bound_stage_args="bound-stage ${stage} "+ack.id+" "+deadline;
}
if (manual) {
    msg.bound_stage_args="manual-codex-cli";
    msg.bound_request_id=queueId(Date.now(),msg._msgid);
}
msg.payload={version:1,event:"host_update_stage_requested",stage:"${stage}",test_mode:test,
    source:test?"manual_test":manual?"manual":"previous_stage",requested_at:new Date().toISOString()};
node.status({fill:test?"blue":"green",shape:"dot",text:test?"TESTE preparado":"${stage} solicitado"});
return msg;`;
};

// Publish an existing stage request or an npm report only after syncing its
// private inode. Sync the directory after linking the final name.
const writeBoundStageRequest = String.raw`return (async () => {
if (msg._daily_update_test || msg._repository_dependency_test || msg.payload?.test_mode) return null;
const directory="/run/daily-update-trigger", f=fs.promises, c=fs.constants;
const openDirectory=()=>f.open(directory,c.O_DIRECTORY|c.O_NOFOLLOW);
const idPattern=/^\d{8}T\d{6}Z-\d{1,39}$/;
const read=async(path,limit)=>{
    let file;
    try {
        file=await f.open(path,c.O_NOFOLLOW|c.O_NONBLOCK);
        const stat=await file.stat();
        if (!stat.isFile() || stat.size>limit) throw Error();
        const bytes=Buffer.alloc(limit+1);
        const {bytesRead}=await file.read({buffer:bytes});
        if (bytesRead>limit) throw Error();
        return bytes.toString("utf8",0,bytesRead);
    } catch (error) {
        if (error.code==="ENOENT") return null;
        throw error;
    } finally {
        await file?.close();
    }
};
const publish=async(target,value,mode,inspect,permit)=>{
    const tmp=directory+"/.publish-"+Math.random().toString(36).slice(2);
    let dir,file;
    const warn=()=>node.warn("daily_bound_queue_cleanup_failed");
    try {
        dir=await openDirectory();
        file=await f.open(tmp,"wx",0o600);
        await file.writeFile(value);
        await file.chmod(mode);
        await file.sync();
        const seen=await inspect?.();
        if (seen || permit && !permit()) return seen;
        try {await f.link(tmp,target);} catch(error) {
            if (inspect && error.code==="EEXIST") return await inspect();
            throw error;
        }
        await dir.sync();
        return true;
    } finally {
        await file?.close().catch(warn);
        if (file) {
            try {await f.unlink(tmp); await dir.sync();} catch {warn();}
        }
        await dir?.close().catch(warn);
    }
};
if (msg.npm_audit) {
    const id=msg.bound_parent, end=msg.bound_deadline, key="daily_bound_npm_running_v1";
    const mode=msg.npm_audit, done=mode==="result", reserve=mode==="reserve";
    const state=flow.get(key,"memoryOnly"), at=state?.at;
    const ack=flow.get("daily_receipt_codex_cli_v1","persistent");
    if (typeof id!=="string" || !idPattern.test(id) ||
        ack?.id!==id || !ack.used || !ack.receipt || ack.finished!==msg.bound_finished ||
        end!==Math.min(ack.finished+600000,${nightlyCutoff("ack.at")}) ||
        (done ? state?.parent!==id || state.deadline!==end || state.phase!=="writing" || at!==msg.npm_observed_at ||
            ![0,1].includes(msg.rc?.code) || msg.rc.signal || !Array.isArray(msg.payload?.candidates) :
            !reserve && mode!=="recover" || msg.release!==true)) return null;
    const base=directory+"/.npm-audit-"+id;
    const replay=(attempt,payload,npm_io_error)=>[null,null,{...msg,npm_audit:"replay",npm_attempt:attempt,payload,npm_io_error}];
    let dir,file;
    try {
        if (done) {
            const receipt={id,end,count:msg.payload.candidates.length,rc:msg.rc.code,at};
            await publish(base+".result",JSON.stringify(receipt),0o600);
        } else {
            if (reserve && state?.parent===id) return null;
            dir=await openDirectory();
            const attempt=await read(base+".attempt",128), receipt=await read(base+".result",192);
            if (receipt!==null) await dir.sync();
            if (!reserve || attempt!==null || receipt!==null || Date.now()>=end) return replay(attempt,receipt);
            file=await f.open(base+".attempt","wx",0o600);
            await file.writeFile(JSON.stringify({id,end}));
            await file.sync();
            await dir.sync();
            flow.set(key,{parent:id,deadline:end,phase:"reserved"},"memoryOnly");
        }
        msg.npm_recorded=true;
    } catch(error) {
        return error.code==="EEXIST"?null:replay(null,null,true);
    } finally {
        const live=done&&flow.get(key,"memoryOnly");
        if (live?.parent===id && live.phase==="writing" && live.at===at)
            flow.set(key,{...live,phase:"reconcile"},"memoryOnly");
        try {await file?.close();} finally {await dir?.close();}
    }
    return [null,null,msg];
}
const p=msg.payload;
if (p?.event!=="host_update_stage_requested") return null;
const stage=p.stage;
if (!["containers","codex-cli"].includes(stage)) return null;
const manual=stage==="codex-cli" && p.source==="manual" && msg.bound_stage_args==="manual-codex-cli";
const store="persistent", slug=stage.replace("-","_");
const claimKey="daily_bound_handoff_"+slug+"_v1";
const claim=flow.get(claimKey,store);
const parent=msg.bound_parent, deadline=msg.bound_deadline, finished=msg.bound_finished;
const id=msg.bound_request_id;
if (typeof id!=="string" || !idPattern.test(id) || (manual ? parent!==undefined || deadline!==undefined :
    p.source!=="previous_stage" || msg.release!==true || typeof parent!=="string" ||
    !idPattern.test(parent) || !/^\d{13}$/.test(deadline) ||
    !Number.isSafeInteger(finished) || finished>Date.now() ||
    claim?.phase!=="dispatching" || claim.id || claim.parent!==parent || claim.deadline!==deadline ||
    claim.requestId!==id || !Number.isSafeInteger(claim.at))) return null;
const cutoff=manual?0:Date.parse(parent.replace(/^(\d{4})(\d\d)(\d\d).*/,"$1-$2-$3")+"T03:00:00-03:00");
if (!manual && deadline!==Math.min(finished+600000,cutoff)) return null;
const expiry=Math.min(deadline,claim?.at+${boundPublicationMs});
const canPublish=()=>{
    if (manual) return true;
    const active=flow.get(claimKey,store), now=Date.now();
    return active?.phase==="dispatching" && !active.id && active.requestId===id && active.at===claim.at &&
        active.parent===parent && active.deadline===deadline && now>=claim.at && now<expiry &&
        flow.get("daily_receipt_"+slug+"_v1",store)?.parent!==parent;
};
const binding=manual?"mode=manual":"parent_request="+parent+" deadline_ms="+deadline;
const reply=(status,id,bound=false)=>{
    msg.payload="host-update-request stage="+stage+" status="+status+" request_id="+id+(bound?" "+binding:"");
    msg.rc={code:0};
    return stage==="containers"?[msg,null]:[null,msg];
};
const busy=()=>reply("busy","none");
const lock="daily_bound_queue_pending_"+slug+"_v1";
if (flow.get(lock,"memoryOnly")) return busy();
flow.set(lock,true,"memoryOnly");
const base=directory+"/"+stage;
const request=base+"-requested", processing=base+"-processing", result=base+"-result";
const pendingId=line=>{
    const id=line?.split("\n")[0];
    return idPattern.test(id) && line===id+"\n"+binding+"\n"?id:null;
};
const resultId=line=>{
    const bound=/^host-update stage=(\S+) status=(?:running|success|failed|deferred|unavailable) request_id=(\d{8}T\d{6}Z-\d{1,39}) (.*)\n?(?![\s\S])/.exec(line);
    const links=bound?.[3].match(/(?<=^| )(?:parent_request|deadline_ms)=\S*/g);
    return bound?.[1]===stage && links?.length===2 &&
        links.join(" ")===binding?bound[2]:null;
};
const inspect=async()=>{
    const queued=await read(request,256), active=await read(processing,256);
    if (!manual) {
        const activeId=pendingId(queued) ?? pendingId(active);
        if (activeId) return reply("coalesced",activeId,true);
        const report=await read(result,701), seenId=resultId(report);
        if (seenId) return reply("coalesced",seenId,true);
        if (Date.now()>=expiry) return reply("expired","none");
        if (report!==null) {
            const started=Date.parse(/(?:^| )started_at=([^ ]+)/.exec(report)?.[1]);
            if (!(started<cutoff-10800000)) return busy();
        }
        if (!canPublish()) return busy();
    }
    return queued!==null || active!==null ? busy() : null;
};
try {
    const existing=await inspect();
    if (existing) return existing;
    const sent=await publish(request,id+"\n"+binding+"\n",0o660,inspect,canPublish);
    return sent===true?reply("accepted",id,!manual):sent||busy();
} catch (error) {
    node.error("daily_bound_queue_write_failed stage="+stage,msg);
    return null;
} finally {
    flow.set(lock,undefined,"memoryOnly");
}
})();`;

const boundAck = (stage) => {
  const {slug}=boundStages[stage];
  return String.raw`if (msg.rc?.code!==0 || msg.rc.signal || msg._daily_update_test) return null;
const raw=String(msg.payload ?? "").trim();
${stage === "codex-cli" ? String.raw`if (msg.bound_stage_args==="manual-codex-cli") {
    if (/^host-update-request stage=codex-cli status=accepted request_id=${requestIdPattern}$/.test(raw))
        node.status({fill:"green",shape:"dot",text:"pedido manual aceito"});
    return null;
}
` : ""}const reply=/^host-update-request stage=${stage} status=(accepted|coalesced) request_id=(${requestIdPattern}) parent_request=(${requestIdPattern}) deadline_ms=(\d{13})$/.exec(raw);
if (!reply) return null;
const store="persistent", key="daily_bound_handoff_${slug}_v1", receiptKey="daily_receipt_${slug}_v1";
const claim=flow.get(key,store), saved=flow.get(receiptKey,store);
const [,status,id,parent,until]=reply, deadline=Number(until);
if (claim?.phase!=="dispatching" || claim.parent!==parent || msg.bound_parent!==parent ||
    claim.deadline!==deadline || msg.bound_deadline!==deadline ||
    (claim.requestId && (claim.requestId!==msg.bound_request_id || (status==="accepted" && claim.requestId!==id))) ||
    (saved?.parent===parent && saved.id!==id)) return null;
if (saved?.id!==id) flow.set(receiptKey,{id,parent,deadline,at:claim.at,used:false},store);
flow.set(key,{...claim,phase:"released",id},store);
node.status({fill:"green",shape:"dot",text:"pedido aceito"});
return null;`;
};

const boundHostProof = (stage) => {
  const {slug,parent}=boundStages[stage];
  return String.raw`let boundRelease=false, resumed=false;
if (!TEST_MODE || fixture) {
    const raw=String(receipt ?? "").trim(), now=fixture?msg.bound_handoff_now:Date.now();
    const store=fixture?"memoryOnly":"persistent", suffix=fixture?"__test":"";
    const head=/^host-update stage=${stage} status=(running|success|failed|deferred|unavailable) request_id=(${requestIdPattern}) started_at=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z)(?: finished_at=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z)(?: exit_code=[1-9]\d{0,2})?)?(?: parent_request=(${requestIdPattern}) deadline_ms=(\d{13}))?(?: |$)/.exec(raw);
    const stamp=Date.parse(head?.[3]), readOk=msg.rc?.code===0 && !msg.rc.signal && raw.length<=700 && !/[\r\n]/.test(raw);
    const seen="daily_bound_seen_${slug}_v1"+suffix, last=flow.get(seen,"memoryOnly");
    const dated=Number.isFinite(stamp) && stamp<=now;
    const history=Number.isFinite(last?.stamp) && (!dated || stamp<last.stamp) ? last : {empty:!raw,stamp};
    flow.set(seen,{...history,at:readOk && (!raw || dated)?now:undefined},"memoryOnly");
    if (readOk && head?.[5]) {
        const [,status,id,,finish,parent,until]=head, end=Date.parse(finish), deadline=Number(until);
        const ack=flow.get("daily_receipt_${parent}_v1"+suffix,store);
        const cutoff=${nightlyCutoff("ack?.at")};
        const seenParent=flow.get("daily_bound_end_${parent}_v1"+suffix,"memoryOnly");
        const parentEnd=ack?.finished ?? (seenParent?.id===ack?.id ? seenParent?.end : undefined);
        const key="daily_receipt_${slug}_v1"+suffix, handoffKey="daily_bound_handoff_${slug}_v1"+suffix;
        const saved=flow.get(key,store), claim=flow.get(handoffKey,store);
        const exact=!/(?:^| )(?:request_id|started_at|finished_at|exit_code|parent_request|deadline_ms)=/.test(raw.slice(head[0].length));
        if (exact && dated && (status==="running"?!finish:stamp<=end && end<=now) &&
            ack?.id===parent && stamp>=parentEnd-999 && stamp<deadline &&
            deadline===Math.min(parentEnd+${containersAfterCoreMs},cutoff) &&
            (saved?.parent!==parent || saved.id===id) && (claim?.parent!==parent || !claim.id || claim.id===id)) {
            if (finish) flow.set("daily_bound_end_${slug}_v1"+suffix,{id,end},"memoryOnly");
            resumed=saved?.id!==id || saved.bound!==true;
            if (resumed) flow.set(key,{id,parent,deadline,at:saved?.id===id?saved.at:stamp,used:false,bound:true},store);
            if (claim?.phase!=="released" || claim.id!==id)
                flow.set(handoffKey,{phase:"released",parent,deadline,id,at:claim?.parent===parent?claim.at:stamp},store);
            boundRelease=status==="success" && now<${stage === "codex-cli" ? "cutoff+75600000" : `Math.min(end+${containersAfterCoreMs},cutoff)`} &&
                (saved?.id!==id || !saved.used || saved.receipt===raw);
        }
    }
}`;
};

const evidenceKeys = {
  containers: ["image_portainer","image_mosquitto","image_matter_server","image_zigbee2mqtt","image_appdaemon","image_nodered"],
  "home-assistant-core": ["image_homeassistant"],
  dietpi: ["pkg_dropbear","pkg_dropbear_bin","pkg_bluez","pkg_libtomcrypt1","pkg_docker_ce","pkg_docker_ce_cli","pkg_docker_ce_rootless_extras","pkg_containerd_io","pkg_docker_compose_plugin","pkg_docker_buildx_plugin","pkg_docker_model_plugin"]
};
const confirmComponents = (stage) => (evidenceKeys[stage] ?? []).map(name =>
  name + "=" + (name.startsWith("pkg_") ? "unchanged" : "current")).join(" ");
const coreHostProof = String.raw`let coreRelease=false, resumed=false;
if (!TEST_MODE || fixture) {
    const raw=String(receipt ?? "").trim(), now=fixture?msg.bound_handoff_now:Date.now();
    const store=fixture?"memoryOnly":"persistent", suffix=fixture?"__test":"";
    const head=/^host-update stage=home-assistant-core status=(running|success|failed|deferred|unavailable) request_id=(\S+) started_at=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z)(?: finished_at=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z)(?: exit_code=[1-9]\d{0,2})?)?(?: dietpi_request=(\S+) offsite_request=(\S+) git_request=(\S+))?(?: |$)/.exec(raw);
    const stamp=Date.parse(head?.[3]), readOk=msg.rc?.code===0 && !msg.rc.signal;
    const last=flow.get("daily_core_seen_v1"+suffix,"memoryOnly");
    const dated=Number.isFinite(stamp);
    const history=Number.isFinite(last?.stamp) && (!dated || stamp<last.stamp) ? last : {empty:!raw,stamp};
    flow.set("daily_core_seen_v1",{...history,at:readOk && (!raw || dated)?now:undefined},"memoryOnly");
    if (readOk && raw.length<=700 && !/[\r\n]/.test(raw) && head?.[5]) {
        const [,status,id,,finish,dietpi,offsite,git]=head;
        const end=Date.parse(finish);
        const ids=[id,dietpi,offsite,git].every(id=>/^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(id));
        const exact=!/(?:^| )(?:status|request_id|started_at|finished_at|exit_code|dietpi_request|offsite_request|git_request)=/.test(raw.slice(head[0].length));
        const ack=flow.get("daily_receipt_dietpi_v1"+suffix,store);
        const receiptKey="daily_receipt_core_v1"+suffix, handoffKey="daily_core_handoff_v1"+suffix;
        const previous=flow.get(receiptKey,store), handoff=flow.get(handoffKey,store);
        const cutoff=${nightlyCutoff("ack?.at")};
        if (ids && exact && stamp<=now && (status==="running" ? !finish : stamp<=end && end<=now) &&
            ack?.id===dietpi && ack.offsite===offsite && ack.git===git && stamp>=(ack.finished ?? ack.at-999) &&
            stamp<cutoff &&
            (ack.finished===undefined || stamp<ack.finished+${coreAfterDietpiMs}) &&
            (previous?.dietpi!==dietpi || previous.id===id) && (handoff?.dietpi!==dietpi || !handoff.id || handoff.id===id)) {
            if (finish) flow.set("daily_bound_end_core_v1"+suffix,{id,end},"memoryOnly");
            coreRelease=!!finish && now<Math.min(end+${containersAfterCoreMs},cutoff) &&
                (previous?.id!==id || !previous.used || previous.receipt===raw);
            resumed=previous?.id!==id || previous.bound!==true;
            if (resumed) flow.set(receiptKey,{id,at:previous?.id===id?previous.at:stamp,dietpi,offsite,git,
                used:previous?.id===id && previous.used===true,bound:true},store);
            if (handoff?.phase!=="released" || handoff.id!==id) {
                flow.set(handoffKey,{phase:"released",id,dietpi,offsite,git,at:handoff?.dietpi===dietpi?handoff.at:stamp},store);
            }
        }
    }
}`;

const parseHostStageResult = (expectedStage, label, hasNext) => `const receipt = msg.payload;
const TEST_MODE = msg._daily_update_test === true || msg.payload?.test_mode === true;
${boundStages[expectedStage] || expectedStage === "home-assistant-core" ? 'const fixture=TEST_MODE && msg.bound_handoff_test===true;\n' : ""}${boundStages[expectedStage] ? boundHostProof(expectedStage)+"\n" : ""}${expectedStage === "home-assistant-core" ? coreHostProof + "\n" : ""}const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 700);
if (!text) return [null, null];
const status = text.match(/\\bstatus=(running|success|failed|deferred|unavailable)\\b/)?.[1];
const stage = text.match(/\\bstage=([a-z-]+)\\b/)?.[1] ?? null;
const requestId = text.match(/\\brequest_id=([^ ]+)\\b/)?.[1] ?? "unknown";
const stageExit = Number(text.match(/\\bstage_exit=(\\d+)\\b/)?.[1] ?? NaN);
const failureStage = text.match(/\\bfailure_stage=([A-Za-z0-9_.-]+)\\b/)?.[1] ?? null;
${expectedStage === "home-assistant-core" ? "" : `// Static codes written by run-daily-host-update.sh: why a stage stopped and whether
// the core services were ready afterwards. Anything else is dropped, never copied.
`}const reason = text.match(/\\breason=([a-z][a-z0-9_]{0,63})(?= |$)/)?.[1] ?? null;
const readiness = text.match(/\\breadiness=(ok|unknown|degraded:[a-z0-9_,-]{1,120})(?= |$)/)?.[1] ?? null;
if (!status || stage !== "${expectedStage}") {
    if (!TEST_MODE) node.error("host_update_stage_result_unrecognized expected=${expectedStage}", msg);
    return [null, null];
}
${expectedStage === "dietpi" ? dietpiHostProof + "\n" : ""}const signature = [stage, requestId, status].join(":");
const key = TEST_MODE ? "host_update_${expectedStage}_last_result_v1__test" : "host_update_${expectedStage}_last_result_v1";
const previous = TEST_MODE ? flow.get(key) : flow.get(key, "persistent");
${["dietpi", "home-assistant-core"].includes(expectedStage) || boundStages[expectedStage] ? 'const duplicate = !TEST_MODE && previous?.signature === signature && !resumed;\n' +
    (expectedStage === "dietpi" ? 'if (duplicate && status !== "success")' :
        expectedStage === "home-assistant-core" ? "if (duplicate && !coreRelease)" : "if (duplicate && !boundRelease)") :
    'if (!TEST_MODE && previous?.signature === signature)'} return [null, null];
${expectedStage === "dietpi" ? "" : 'const field = key => text.split(" ").find(t=>t.startsWith(key+"="))?.slice(key.length+1) ?? null;\n'}const result = {
    version: 1, signature, stage, request_id: requestId, status,
    stage_exit: Number.isFinite(stageExit) ? stageExit : null,
    mode: text.split(" ").includes("mode=production") ? "production" : null,
    started_at: ${expectedStage === "dietpi" ? 'text.split(" ").find(t=>t.startsWith("started_at="))?.slice(11) ?? null' : 'field("started_at")'},
    from: ${expectedStage === "dietpi" ? 'text.split(" ").find(t=>t.startsWith("from="))?.slice(5) ?? null' : 'field("from")'},
    to: ${expectedStage === "dietpi" ? 'text.split(" ").find(t=>t.startsWith("to="))?.slice(3) ?? null' : 'field("to")'},
    action: ${expectedStage === "dietpi" ? 'text.split(" ").find(t=>t.startsWith("action="))?.slice(7) ?? null' : 'field("action")'},
    publication: text.split(" ").includes("publication=deferred") ? "deferred" : null,
    finished_at: text.match(/\\bfinished_at=([0-9T:.Z-]+)(?= |$)/)?.[1] ?? null,
    components: Object.fromEntries(${JSON.stringify(evidenceKeys[expectedStage] ?? [])}.map(k => {
        const fields = text.split(" ").filter(t=>t.startsWith(k+"="));
        const v = fields.length === 1 ? fields[0].slice(k.length+1) : "";
        return [k, ["held","converged","current","changed","changed_held","unchanged"].includes(v) ? v : "unknown"];
    })),
    failure_stage: failureStage,
    reason,
    readiness,
    test_mode: TEST_MODE,
    observed_at: Date.now()
};
if (TEST_MODE) flow.set(key, result);
else ${["dietpi", "home-assistant-core"].includes(expectedStage) || boundStages[expectedStage] ? "if (!duplicate) " : ""}flow.set(key, result, "persistent");
const failed = ["failed", "unavailable"].includes(status);
${["dietpi", "home-assistant-core"].includes(expectedStage) || boundStages[expectedStage] ? "if (!duplicate) " : ""}node.status({
    fill: failed ? "red" : status === "success" ? "green" : "yellow",
    shape: failed ? "ring" : "dot",
    text: (status === "success" ? "${label} concluído" : status + (reason ? " (" + reason + ")" : "")) +
        (readiness && readiness !== "ok" ? "; prontidão " + readiness : "")
});
msg.payload = result;
${boundStages[expectedStage] || expectedStage === "home-assistant-core" ? 'if (fixture && status==="success") {msg.stage_line=receipt;return [null,msg];}\n' : ""}if (TEST_MODE) return [msg, null];
if (failed) {
${expectedStage === "home-assistant-core" ? "" : "    // Plain-language phone alert; the node.error text below stays the diagnostics contract.\n"}    const readinessText = readiness === null ? "não informada" : readiness === "ok" ? "ok" :
        readiness === "unknown" ? "não confirmada" : "degradada (" + readiness.slice("degraded:".length) + ")";
    ${expectedStage === "home-assistant-core" ? "if (!duplicate) " : ""}msg.observer_alert = {
${expectedStage === "home-assistant-core" ? "" : "        // Services confirmed ready: not urgent, the phone push may wait for the morning.\n"}        push_timing: readiness === "ok" ? "morning" : "now",
        audience: ${expectedStage === "codex-cli" ? 'readiness === "ok" ? "eva" : "owner"' : '"owner"'},
        copy_kind: "host_update_stage",
        copy_facts: { stage, status, failureStage, reason, readiness },
        title: "Atualização noturna: etapa ${label} falhou",
        message: "A etapa ${label} da atualização noturna " + (status === "unavailable" ? "não pôde ser executada" : "terminou com falha") +
            (failureStage ? " em “" + failureStage + "”" : "") + ". Motivo informado: " + (reason ?? "não informado") +
            ". Prontidão dos serviços principais: " + readinessText +
            ". O que fazer: abra a aba atualizacoes_diarias do Node-RED e confira o resultado."${expectedStage === "home-assistant-core" ? "" : ` +
            ("${expectedStage}" === "containers" ? " Uma falha nesta etapa pode deixar um registro de recuperação do Docker que impede a próxima de rodar até ser resolvido." : "")`}
    };
    ${expectedStage === "home-assistant-core" ? "if (!duplicate) " : ""}node.error("host_update_stage_failed stage=${expectedStage} request_id=" + requestId + " failure_stage=" + String(failureStage) + " stage_exit=" + String(result.stage_exit) +
        " reason=" + String(reason ?? "none") + " readiness=" + String(readiness ?? "none"), msg);
${expectedStage !== "home-assistant-core" ? "" : `    if (coreRelease && status === "failed" && reason &&
        Number.isInteger(stageExit) && stageExit > 0 && stageExit <= 255 &&
        text.split(" ").includes("exit_code=" + stageExit) && text.split(" ").includes("stage_exit=" + stageExit) &&
        /^(unsupported_icloud_core_version|unsupported_pyicloud_version|compatibility_unconfirmed|compatibility_probe_timeout)$/.test(reason)) {
        msg.stage_line = receipt;
        msg.payload = { ...result, released_after_gate: reason };
        return [null, msg];
    }
`}    return [null, null];
}
if (status === "success" && ${hasNext ? "true" : "false"}${expectedStage === "home-assistant-core" ? " && coreRelease" : boundStages[expectedStage] ? " && boundRelease" : ""}) { msg.stage_line = receipt; return [null, msg]; }
return [null, null];`;

const prepareKiaUpdateCheck = `const TEST_MODE = msg._kia_update_test === true || msg.payload?.test_mode === true;
msg._kia_update_test = TEST_MODE;
const rawTarget = String(msg.payload?.latest_version ?? msg.payload?.target ?? (TEST_MODE ? "v3.13.0" : "")).trim();
const target = rawTarget.startsWith("v") ? rawTarget : "v" + rawTarget;
if (!/^v\\d+\\.\\d+\\.\\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(target)) {
    if (!TEST_MODE) node.error("kia_uvo_update_target_invalid", msg);
    return null;
}
const mode = msg.kia_update_mode === "install" ? "install" : "audit";
msg.kia_uvo_target = target;
msg.payload = mode + ":" + target;
node.status({
    fill: TEST_MODE ? "blue" : mode === "install" ? "green" : "yellow",
    shape: "dot",
    text: TEST_MODE ? "TESTE preparado" : mode === "install" ? "instalação segura solicitada" : "auditoria solicitada"
});
return msg;`;

const recordKiaUpdateRequest = `const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 400);
const status = text.match(/\\bstatus=(accepted|coalesced)\\b/)?.[1];
if (!status) {
    node.error("kia_uvo_update_request_unrecognized", msg);
    node.status({ fill: "red", shape: "ring", text: "resposta inválida" });
    return null;
}
node.status({ fill: status === "accepted" ? "green" : "yellow", shape: "dot", text: status === "accepted" ? "análise aceita" : "análise já pendente" });
return null;`;

const prepareAlexaMediaRequest = `const TEST_MODE = msg._ha_updates_test === true || msg.payload?.test_mode === true;
const entityId = String(msg.payload?.entity_id ?? "");
const rawTarget = String(msg.payload?.latest_version ?? "").trim();
const target = rawTarget.startsWith("v") ? rawTarget : "v" + rawTarget;
if ((!TEST_MODE && entityId !== "update.alexa_media_player_update") ||
    !/^v\\d+\\.\\d+\\.\\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(target)) {
    if (!TEST_MODE) node.error("alexa_media_update_candidate_invalid", msg);
    return null;
}
msg.alexa_media_update = { entity_id: entityId, target, test_mode: TEST_MODE };
msg.payload = target;
node.status({ fill: TEST_MODE ? "blue" : "green", shape: "dot", text: TEST_MODE ? "TESTE preparado" : "auditoria + instalação: " + target });
return msg;`;

const recordAlexaMediaRequest = `const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 400);
const status = text.match(/\\bstatus=(accepted|coalesced)\\b/)?.[1];
const target = text.match(/\\btarget=(v[0-9][A-Za-z0-9.+-]*)\\b/)?.[1] ?? "unknown";
if (!status) {
    node.error("alexa_media_update_request_unrecognized", msg);
    node.status({ fill: "red", shape: "ring", text: "resposta inválida" });
    return null;
}
node.status({ fill: status === "accepted" ? "green" : "yellow", shape: "dot", text: status + ": " + target });
return null;`;

const parseAlexaMediaResult = `const TEST_MODE = msg._alexa_media_update_test === true || msg.payload?.test_mode === true;
const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 700);
if (!text) return [null, null];
const status = text.match(/\\bstatus=(running|success|current|failed|deferred|rollback|conflict|blocked)\\b/)?.[1];
const target = text.match(/\\btarget=(v[0-9][A-Za-z0-9.+-]*)\\b/)?.[1] ?? "unknown";
const requestId = text.match(/\\brequest_id=([^ ]+)\\b/)?.[1] ?? "unknown";
if (!status) {
    if (!TEST_MODE) node.error("alexa_media_update_result_unrecognized", msg);
    return [null, null];
}
const result = { version: 1, status, target, request_id: requestId,
    checked_at: text.split(" ").find(t=>t.startsWith("checked_at="))?.slice(11) ?? null, test_mode: TEST_MODE, observed_at: Date.now() };
const signature = [status, target, requestId].join(":");
const key = TEST_MODE ? "alexa_media_update_last_result_v1__test" : "alexa_media_update_last_result_v1";
const previous = TEST_MODE ? flow.get(key) : flow.get(key, "persistent");
if (!TEST_MODE && previous?.signature === signature) return [null, null];
result.signature = signature;
if (TEST_MODE) flow.set(key, result); else flow.set(key, result, "persistent");
const failed = ["failed", "rollback", "conflict"].includes(status);
node.status({
    fill: failed ? "red" : ["success", "current"].includes(status) ? "green" : "yellow",
    shape: failed ? "ring" : "dot",
    text: target + ": " + (status === "blocked" ? "bloqueada, revisar memória pública/privacidade" : status)
});
msg.payload = result;
if (TEST_MODE) return [msg, null];
if (failed) {
    node.error("alexa_media_update_failed status=" + status + " target=" + target + " request_id=" + requestId, msg);
    return [null, null];
}
if (["success", "current"].includes(status)) return [null, msg];
return [null, null];`;

const recordKiaCodexMergeRequest = `const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 400);
const status = text.match(/\\bstatus=(accepted|coalesced)\\b/)?.[1];
const target = text.match(/\\btarget=(v?[A-Za-z0-9.+-]+)\\b/)?.[1] ?? "unknown";
if (!status) {
    node.error("kia_uvo_codex_merge_request_unrecognized", msg);
    node.status({ fill: "red", shape: "ring", text: "resposta inválida" });
    return null;
}
node.status({ fill: status === "accepted" ? "green" : "yellow", shape: "dot", text: status === "accepted" ? "Codex solicitado: " + target : "merge já pendente/concluído" });
node.log("kia_uvo_codex_merge_request status=" + status + " target=" + target);
return null;`;

const parseKiaCodexMergeResult = `const TEST_MODE = msg._kia_codex_merge_test === true || msg.payload?.test_mode === true;
const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 400);
if (!text) return null;
const state = text.match(/\\bstate=(waiting|running|success|failed|unknown)\\b/)?.[1];
const target = text.match(/\\btarget=(v?[A-Za-z0-9.+-]+)\\b/)?.[1] ?? "unknown";
const updatedAt = text.match(/\\bupdated_at=([^ ]+)\\b/)?.[1] ?? "unknown";
const reasonCode = text.match(/\\breason_code=(codex_authentication_failed|codex_auth_sync_failed|codex_execution_failed|worker_restarted|worker_failed_unclassified)\\b/)?.[1] ?? "none";
const failureStage = text.match(/\\bfailure_stage=(codex_authentication|codex_auth_sync|codex_execution|worker_runtime)\\b/)?.[1] ?? "none";
if (!state || state === "unknown") {
    if (!TEST_MODE) node.error("kia_uvo_codex_merge_result_unrecognized", msg);
    return null;
}
const result = {
    version: 1,
    state,
    target,
    reason_code: reasonCode,
    failure_stage: failureStage,
    updated_at: updatedAt,
    test_mode: TEST_MODE,
    observed_at: Date.now()
};
const signature = [result.state, result.target, result.updated_at].join(":");
const key = TEST_MODE ? "kia_uvo_codex_merge_last_result_v1__test" : "kia_uvo_codex_merge_last_result_v1";
const previous = TEST_MODE ? flow.get(key) : flow.get(key, "persistent");
if (!TEST_MODE && previous?.signature === signature) return null;
result.signature = signature;
if (TEST_MODE) flow.set(key, result);
else flow.set(key, result, "persistent");
node.status({
    fill: state === "failed" ? "red" : state === "success" ? "green" : "blue",
    shape: state === "failed" ? "ring" : "dot",
    text: state === "success" ? "candidata pronta: " + target : state + ": " + target
});
if (TEST_MODE) {
    msg.payload = result;
    return msg;
}
if (state === "failed") {
    node.error("kia_uvo_codex_merge_failed target=" + target + " reason=" + reasonCode + " stage=" + failureStage + " updated_at=" + updatedAt, msg);
}
return null;`;

const parseKiaPromotionResult = `const TEST_MODE = msg._kia_promotion_test === true || msg.payload?.test_mode === true;
const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 400);
if (!text) return null;
const state = text.match(/\\bstate=(deferred|applying|runtime_applied|applied_pending_git|main_published|completed|failed|unknown)\\b/)?.[1];
const target = text.match(/\\btarget=(v?[A-Za-z0-9.+-]+)\\b/)?.[1] ?? "unknown";
const updatedAt = text.match(/\\bupdated_at=([^ ]+)\\b/)?.[1] ?? "unknown";
if (!state || state === "unknown") {
    if (!TEST_MODE) node.error("kia_uvo_promotion_result_unrecognized", msg);
    return null;
}
const reasonCode = text.match(/\\breason_code=(working_tree_changed|main_behind_remote|host_update_in_progress|git_publication_failed)\\b/)?.[1] ?? "none";
const result = {
    version: 1,
    state,
    target,
    reason_code: reasonCode,
    updated_at: updatedAt,
    test_mode: TEST_MODE,
    observed_at: Date.now()
};
// Poll timestamps are observations, not new promotion incidents.
const signature = [result.state, result.target, result.reason_code].join(":");
const key = TEST_MODE ? "kia_uvo_promotion_last_result_v1__test" : "kia_uvo_promotion_last_result_v1";
if (TEST_MODE && msg._kia_promotion_reset === true) {
    flow.set(key, undefined);
    msg.payload = { ...result, state: "reset", would_notify: false };
    node.status({ fill: "blue", shape: "dot", text: "TESTE promoção resetado" });
    return msg;
}
const previous = TEST_MODE ? flow.get(key) : flow.get(key, "persistent");
const duplicate = previous?.state === state && previous?.target === target && (previous?.reason_code ?? "none") === reasonCode;
result.signature = signature;
if (TEST_MODE) flow.set(key, result);
else flow.set(key, result, "persistent");
const failed = state === "failed" || (state === "applied_pending_git" && reasonCode === "git_publication_failed");
const completed = state === "completed";
const waiting = state === "deferred" || state === "applied_pending_git";
const waitingLabels = {
    working_tree_changed: "worktree ocupada",
    main_behind_remote: "main local atrasada",
    host_update_in_progress: "outra atualização em andamento"
};
node.status({
    fill: failed ? "red" : waiting ? "yellow" : completed ? "green" : "blue",
    shape: failed ? "ring" : "dot",
    text: failed && state === "applied_pending_git" ? "falha Git; runtime ativo: " + target
        : completed ? "runtime e main confirmados: " + target
        : waiting ? (state === "applied_pending_git" ? "runtime ativo; Git pendente: " : "aguardando: ") + (waitingLabels[reasonCode] ?? target)
        : state === "applying" ? "validando runtime: " + target
        : state + ": " + target
});
if (TEST_MODE) {
    result.would_notify = failed && !duplicate;
    msg.payload = result;
    return msg;
}
if (failed && !duplicate) {
    msg.observer_diagnostic = { reason: "promotion_failed", status: state };
    node.error("kia_uvo_promotion_failed state=" + state + " target=" + target, msg);
}
return null;`;

const parseKiaUpdateResult = fs.readFileSync(path.join(here, "functions", "daily-kia-audit-result.js"), "utf8");

const parseResult = parseHostStageResult("dietpi", "DietPi", true);

const resetTest = `flow.set("daily_update_last_result_v1__test", undefined);
flow.set("host_update_dietpi_last_result_v1__test", undefined);
flow.set("host_update_home-assistant-core_last_result_v1__test", undefined);
flow.set("host_update_containers_last_result_v1__test", undefined);
flow.set("host_update_codex-cli_last_result_v1__test", undefined);
flow.set("repository_dependency_last_result_v1__test", undefined);
flow.set("daily_update_inventory_last_v1__test", undefined);
flow.set("kia_uvo_update_last_result_v1__test", undefined);
flow.set("kia_uvo_codex_merge_last_result_v1__test", undefined);
flow.set("kia_uvo_promotion_last_result_v1__test", undefined);
flow.set("alexa_media_update_last_result_v1__test", undefined);
flow.set("daily_update_last_dry_run_v1", {
    version: 1, reset: true, simulated: true, dispatched: false,
    completed_at: Date.now()
});
node.status({ fill: "grey", shape: "ring", text: "estado de teste resetado" });
return null;`;

const dryRunTerminal = `const result = {
    version: 1,
    simulated: true,
    dispatched: false,
    host_request_sent: false,
    apt_commands_sent: false,
    home_assistant_core_update_sent: false,
    docker_update_sent: false,
    codex_cli_update_sent: false,
    repository_dependency_update_sent: false,
    npm_install_sent: false,
    hacs_update_install_sent: false,
    alexa_media_update_requested: false,
    device_firmware_install_sent: false,
    kia_uvo_update_check_sent: false,
    kia_uvo_codex_merge_requested: false,
    codex_worker_started: false,
    git_push_sent: false,
    status: msg.payload?.status ?? msg.payload?.event ?? "request_prepared",
    completed_at: Date.now()
};
flow.set("daily_update_last_dry_run_v1", result);
node.status({ fill: "blue", shape: "dot", text: "TESTE: " + result.status + "; host bloqueado" });
return null;`;

const validateUpdatePolicy = `const policy = msg.update_policy;
const valid = policy && policy.version === 1 &&
    Number.isInteger(policy.scan_interval_minutes) && policy.scan_interval_minutes >= 5 && policy.scan_interval_minutes <= 1440 &&
    typeof policy.device_firmware_auto === "boolean" &&
    Number.isInteger(policy.coordinator_facts_max_age_seconds) && policy.coordinator_facts_max_age_seconds >= 30 && policy.coordinator_facts_max_age_seconds <= 600 &&
    Number.isInteger(policy.coordinator_inventory_max_age_minutes) && policy.coordinator_inventory_max_age_minutes >= 30 && policy.coordinator_inventory_max_age_minutes <= 120 &&
    typeof policy.versioned_hacs_auto_apply === "boolean" &&
    typeof policy.kia_uvo_auto_apply === "boolean" &&
    Number.isInteger(policy.manual_candidate_max_age_minutes) && policy.manual_candidate_max_age_minutes >= 5 && policy.manual_candidate_max_age_minutes <= 120;
const key = "daily_update_visual_policy_v1";
if (!valid) {
    const previous = flow.get(key, "persistent");
    if (!previous) {
        node.error("daily_update_visual_policy_invalid_without_previous", msg);
        return null;
    }
    msg.update_policy = previous;
    node.status({ fill: "red", shape: "ring", text: "inválido; último válido preservado" });
    return msg;
}
flow.set(key, policy, "persistent");
node.status({ fill: "green", shape: "dot", text: "política visual válida" });
return msg;`;

const normalizeUpdateInventory = `const TEST_MODE = msg._ha_updates_test === true || msg.payload?.test_mode === true;
const states = Array.isArray(msg.ha_update_states) ? msg.ha_update_states : Array.isArray(msg.payload) ? msg.payload : null;
if (!states) {
    if (!TEST_MODE) node.error("home_assistant_update_inventory_invalid", msg);
    return [null, null];
}
const observedAt = Number(msg.update_observed_at ?? Date.now());
const updates = states
    .filter((entity) => typeof entity?.entity_id === "string" && entity.entity_id.startsWith("update."))
    .map((entity) => {
        const state = String(entity.state ?? "unknown").toLowerCase();
        const friendlyName = String(entity.attributes?.friendly_name ?? entity.entity_id).slice(0, 160);
        const id=entity.entity_id.toLowerCase();
        const label=id+" "+friendlyName.toLowerCase();
        const coordinator=/slzb|smlight|coordinator|coordenador/.test(label);
        const tuya=/tuya/.test(label);
        const managed=/local[ _]?tuya|tuya[ _]?(local|vacuum[ _]?maps)|moni_mobile|hacs/.test(label);
        const features=entity.attributes?.supported_features;
        const physical=entity.attributes?.device_class==="firmware" && Number.isSafeInteger(features) && features>0 && (features&1)===1;
        const reported=typeof entity.last_reported==="string" && entity.last_reported.includes("T") &&
            /(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(entity.last_reported) ? Date.parse(entity.last_reported) : NaN;
        const fresh=Number.isFinite(reported) && reported<=observedAt && observedAt-reported<=86400000;
        const attrs=entity.attributes??{};
        const same=typeof attrs.installed_version==="string" && attrs.installed_version.length>0 &&
            attrs.installed_version===attrs.latest_version && !attrs.skipped_version;
        const item = {
            version: 1,
            entity_id: entity.entity_id,
            friendly_name: friendlyName,
            state,
            state_class: state === "on" ? (fresh && !attrs.skipped_version ? "pending" : "unknown") : state === "off" ? (same && fresh ? "current" : "unknown") : "unavailable",
            installed_version: entity.attributes?.installed_version ?? null,
            latest_version: entity.attributes?.latest_version ?? null,
            device_class: entity.attributes?.device_class ?? null,
            in_progress: entity.attributes?.in_progress === true || typeof entity.attributes?.in_progress === "number",
            // Only a real device firmware class may opt a Tuya device into the physical path.
            // A label alone must never send a managed integration to update.install.
            install_supported: physical && fresh && attrs.in_progress === false,
            reported_at: fresh ? reported : null,
            report_class: [coordinator?"slzb":"",coordinator&&/core/.test(label)?"core":"",
                coordinator&&/zigbee|radio|rádio/.test(label)?"radio":"",tuya?"tuya":""].join(" "),
            search_key: /alexa_media/.test(id) ? "alexa_media_player_update" :
                /kia_uvo/.test(id) ? "kia_uvo" : managed ? "hacs" :
                coordinator ? "slzb firmware" : tuya ? (physical ? "tuya firmware" : "tuya integration") :
                label + (entity.attributes?.device_class === "firmware" ? " firmware" : ""),
            observed_at: observedAt,
            test_mode: TEST_MODE
        };
        item.signature = [item.entity_id, item.state_class, item.installed_version, item.latest_version].join(":");
        return item;
    });
const messages = updates.map((payload) => ({
    payload,
    topic: payload.entity_id,
    firmware_dedupe_topic: (TEST_MODE ? "test:" : "production:") + payload.entity_id,
    ...(TEST_MODE ? {coordinator_test_facts:msg.coordinator_test_facts,monitor_now:msg.monitor_now} : {}),
    update_policy: msg.update_policy,
    _update_apply_authorized: msg._update_apply_authorized === true,
    _ha_updates_test: TEST_MODE,
    _kia_update_test: TEST_MODE
}));
const summary = {
    version: 1,
    offers: updates.map(u=>({id:u.entity_id+" "+u.report_class,installed:u.installed_version,available:u.latest_version,state:u.in_progress ? "running" : u.state_class})),
    total: updates.length,
    pending: updates.filter((item) => item.state_class === "pending").length,
    unavailable: updates.filter((item) => item.state_class === "unavailable").length,
    observed_at: observedAt,
    test_mode: TEST_MODE,
    apply_authorized: msg._update_apply_authorized === true
};
return [messages.length ? messages : null, { payload: summary, _ha_updates_test: TEST_MODE, install_window_started_at: msg.install_window_started_at }];`;

const recordUpdateInventory = `const summary = msg.payload;
const key = summary.test_mode ? "daily_update_inventory_last_v1__test" : "daily_update_inventory_last_v1";
if (summary.test_mode) flow.set(key, summary);
else flow.set(key, summary, "persistent");
const start = msg.install_window_started_at, end = Date.now();
if (!summary.test_mode && !msg._ha_updates_test && summary.apply_authorized === true &&
    Number.isSafeInteger(start) && start > 0 && start <= end) {
    const log = "daily_inventory_window_runs_v1", previous = flow.get(log,"persistent");
    const runs = Array.isArray(previous) ? previous.slice(-31) : [];
    runs.push({started_at:start,finished_at:end,duration_ms:end-start,scope:"inventory_only",
        total:summary.total,pending:summary.pending,unavailable:summary.unavailable});
    flow.set(log,runs,"persistent");
}
node.status({
    fill: summary.unavailable > 0 ? "yellow" : summary.pending > 0 ? "blue" : "green",
    shape: summary.unavailable > 0 ? "ring" : "dot",
    text: summary.pending + " pendente(s); " + summary.unavailable + " indisponível(is)"
});
return summary.test_mode ? msg : null;`;

const recordPendingUpdate = (kind, label) => `const item = msg.payload;
node.status({ fill: "yellow", shape: "ring", text: "${label}: " + String(item.latest_version ?? "versão desconhecida") });
node.warn("update_pending kind=${kind} entity=" + item.entity_id + " latest=" + String(item.latest_version ?? "unknown"));
return null;`;

const queueFirmwareCandidate = `const key = "daily_update_firmware_candidates_v1";
const queue = flow.get(key, "persistent") ?? [];
const candidate = msg.payload;
const next = queue.filter((item) => item.entity_id !== candidate.entity_id);
next.push(candidate);
next.sort((left, right) => String(left.entity_id).localeCompare(String(right.entity_id)));
flow.set(key, next, "persistent");
msg.firmware_queue_count = next.length;
node.status({ fill: "yellow", shape: "dot", text: next.length + " candidato(s) manual(is)" });
return msg;`;

const takeFirmwareCandidate = `const key = "daily_update_firmware_candidates_v1";
const queue = flow.get(key, "persistent") ?? [];
const candidate = queue.shift() ?? null;
flow.set(key, queue, "persistent");
msg.payload = candidate;
msg.update_policy = flow.get("daily_update_visual_policy_v1", "persistent");
node.status({ fill: candidate ? "blue" : "yellow", shape: candidate ? "dot" : "ring", text: candidate ? "candidato consumido; restam " + queue.length : "fila vazia" });
return msg;`;

const productionGroup = "daily_update_production_group";
const resultGroup = "daily_update_result_group";
const coreGroup = "daily_update_core_group";
const containersGroup = "daily_update_containers_group";
const codexCliGroup = "daily_update_codex_cli_group";
const dependencyGroup = "daily_update_repository_dependency_group";
const dependencyTestGroup = "daily_update_repository_dependency_test_group";
const offsiteBackupGroup = "daily_update_offsite_backup_group";
const testGroup = "daily_update_test_group";
const inventoryGroup = "daily_update_inventory_group";
const hacsGroup = "daily_update_hacs_group";
const alexaGroup = "daily_update_alexa_media_group";
const firmwareGroup = "daily_update_firmware_group";
const unknownGroup = "daily_update_unknown_group";
const kiaUpdateGroup = "daily_update_kia_group";
const kiaCodexGroup = "daily_update_kia_codex_group";
const nodes = [
  {
    id: TAB, type: "tab", label: "atualizacoes_diarias", disabled: false,
    info: "Orquestrador canônico de updates. Depois do backup Git, exige backup externo criptografado e verificável dos estados privados antes de executar serialmente DietPi, Home Assistant Core, demais containers e Codex CLI. Também inventaria toda entidade update.*; às 03:00, uma autorização efêmera permite atualizar Alexa Media e Kia UVO somente após auditoria de upstream, staging, backup, rollback e validação. Demais HACS versionados, firmware físico e fontes desconhecidas mantêm políticas visuais próprias. O Node-RED não recebe sudo, npm, checkout, credenciais nem socket Docker.",
    env: [],
  },
  {
    id: productionGroup, type: "group", z: TAB,
    name: "1. SUBFLUXO DietPi: atualizar host depois do backup",
    style: { label: true, color: "#4d9a6a" },
    nodes: [
      "daily_update_architecture", "daily_update_after_backup_in", "daily_update_test_request_in",
      "daily_update_prepare_request", "daily_update_route_test", "daily_update_request_host",
      "daily_update_request_ack", "daily_update_request_error", "daily_update_request_complete",
      "daily_update_request_test_out",
    ],
    x: 104, y: 39, w: 1212, h: 262,
  },
  {
    id: "daily_update_architecture", type: "comment", z: TAB, g: productionGroup,
    name: "DietPi roda somente após backup; sucesso libera o subfluxo Home Assistant Core",
    info: "A ponte coalesce solicitações. O helper root-owned limita sudo ao apt-get update/upgrade e ao dietpi-update. Não há reboot automático.",
    x: 650, y: 80, wires: [],
  },
  {
    id: "daily_update_after_backup_in", type: "link in", z: TAB, g: productionGroup,
    name: "Receber backup externo verificado", links: ["daily_update_offsite_success_out"],
    x: 145, y: 160, wires: [["daily_update_prepare_request"]],
  },
  {
    id: "daily_update_test_request_in", type: "link in", z: TAB, g: productionGroup,
    name: "Receber solicitação TESTE", links: ["daily_update_test_request_out"],
    x: 145, y: 220, wires: [["daily_update_prepare_request"]],
  },
  functionNode("daily_update_prepare_request", productionGroup, "Validar backup e preparar ciclo", prepareRequest, 1, 410, 190, [["daily_update_route_test"]]),
  {
    id: "daily_update_route_test", type: "switch", z: TAB, g: productionGroup,
    name: "Produção ou TESTE?", property: "_daily_update_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 660, y: 190, wires: [["daily_update_request_test_out"], ["daily_update_request_host"]],
  },
  {
    id: "daily_update_request_host", type: "exec", z: TAB, g: productionGroup,
    command: "/opt/request-host-update-stage.sh dietpi", addpay: "", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar ciclo ao host",
    x: 920, y: 220,
    wires: [["daily_update_request_ack"], ["daily_update_request_error"], ["daily_update_request_complete"]],
  },
  functionNode("daily_update_request_ack", productionGroup, "Registrar solicitação", recordRequest, 0, 1180, 140, []),
  functionNode("daily_update_request_error", productionGroup, "Falha segura da ponte", recordExecError, 0, 1180, 220, []),
  functionNode("daily_update_request_complete", productionGroup, "Registrar código da ponte", recordCompletion, 0, 1180, 300, []),
  {
    id: "daily_update_request_test_out", type: "link out", z: TAB, g: productionGroup,
    name: "Solicitação TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 920, y: 140, wires: [],
  },
  {
    id: resultGroup, type: "group", z: TAB,
    name: "2. SUBFLUXO DietPi: observar resultado e liberar Core",
    style: { label: true, color: "#3f7cb5" },
    nodes: [
      "daily_update_result_startup", "daily_update_result_poll", "daily_update_read_result",
      "daily_update_read_error", "daily_update_read_complete", "daily_update_test_result_in",
      "daily_update_parse_result", "daily_update_result_test_out", "daily_update_core_request_out",
    ],
    x: 54, y: 399, w: 1072, h: 192,
  },
  {
    id: "daily_update_result_startup", type: "inject", z: TAB, g: resultGroup,
    name: "Ler resultado ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "15", topic: "", payload: "", payloadType: "date",
    x: 200, y: 470, wires: [["daily_update_read_result"]],
  },
  {
    id: "daily_update_result_poll", type: "inject", z: TAB, g: resultGroup,
    name: "A cada 5 min", props: [{ p: "payload" }], repeat: "300", crontab: "",
    once: false, onceDelay: "0.1", topic: "", payload: "", payloadType: "date",
    x: 200, y: 530, wires: [["daily_update_read_result"]],
  },
  {
    id: "daily_update_read_result", type: "exec", z: TAB, g: resultGroup,
    command: "/opt/read-host-update-stage-result.sh dietpi", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado seguro",
    x: 480, y: 500,
    wires: [["daily_update_parse_result"], ["daily_update_read_error"], ["daily_update_read_complete"]],
  },
  functionNode("daily_update_read_error", resultGroup, "Falha ao ler resultado", recordExecError, 0, 800, 520, []),
  functionNode("daily_update_read_complete", resultGroup, "Código da leitura", recordCompletion, 0, 800, 600, []),
  {
    id: "daily_update_test_result_in", type: "link in", z: TAB, g: resultGroup,
    name: "Receber resultado TESTE", links: ["daily_update_test_result_out"],
    x: 480, y: 400, wires: [["daily_update_parse_result"]],
  },
  functionNode("daily_update_parse_result", resultGroup, "Normalizar resultado DietPi", parseResult, 2, 800, 440, [["daily_update_result_test_out"], ["daily_update_core_request_out"]]),
  {
    id: "daily_update_result_test_out", type: "link out", z: TAB, g: resultGroup,
    name: "Resultado TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1085, y: 420, wires: [],
  },
  {
    id: "daily_update_core_request_out", type: "link out", z: TAB, g: resultGroup,
    name: "DietPi concluído → Core", mode: "link", links: ["daily_update_core_request_in"],
    x: 1085, y: 480, wires: [],
  },
  {
    id: coreGroup, type: "group", z: TAB,
    name: "3. SUBFLUXO Home Assistant Core: imagem estável e restart isolado",
    style: { label: true, color: "#d07a3f" },
    nodes: [
      "daily_update_core_architecture", "daily_update_core_request_in", "daily_update_core_test_request_in",
      "daily_update_core_prepare", "daily_update_core_route_test", "daily_update_core_request_host",
      "daily_update_core_request_ack", "daily_update_core_request_error", "daily_update_core_request_complete",
      "daily_update_core_request_test_out", "daily_update_core_result_startup", "daily_update_core_result_poll",
      "daily_update_core_read_result", "daily_update_core_read_error", "daily_update_core_read_complete",
      "daily_update_core_test_result_in", "daily_update_core_parse_result", "daily_update_core_result_test_out",
      "daily_update_containers_request_out", "daily_update_core_pending_in",
      "daily_update_core_pending_route_test", "daily_update_core_pending_status", "daily_update_core_pending_test_out",
    ],
    x: 44, y: 659, w: 1402, h: 402,
  },
  {
    id: "daily_update_core_architecture", type: "comment", z: TAB, g: coreGroup,
    name: "Core separado: resolve apenas ghcr.io/home-assistant/home-assistant:stable",
    info: "Somente o digest do serviço homeassistant pode mudar nesta etapa. Se houver mudança, apenas esse serviço é recriado; volumes, entidades, registros e Recorder são preservados.",
    x: 900, y: 680, wires: [],
  },
  {
    id: "daily_update_core_request_in", type: "link in", z: TAB, g: coreGroup,
    name: "Receber sucesso DietPi", links: ["daily_update_core_request_out"],
    x: 85, y: 780, wires: [["daily_update_core_prepare"]],
  },
  {
    id: "daily_update_core_pending_in", type: "link in", z: TAB, g: coreGroup,
    name: "Update Core detectado", links: ["daily_update_inventory_core_out"],
    x: 85, y: 720, wires: [["daily_update_core_pending_route_test"]],
  },
  {
    id: "daily_update_core_pending_route_test", type: "switch", z: TAB, g: coreGroup,
    name: "Detecção Core é TESTE?", property: "_ha_updates_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 330, y: 720, wires: [["daily_update_core_pending_test_out"], ["daily_update_core_pending_status"]],
  },
  functionNode("daily_update_core_pending_status", coreGroup, "Registrar Core pendente", recordPendingUpdate("home_assistant_core", "aguarda backup"), 0, 610, 740, []),
  {
    id: "daily_update_core_pending_test_out", type: "link out", z: TAB, g: coreGroup,
    name: "Detecção Core TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 615, y: 700, wires: [],
  },
  {
    id: "daily_update_core_test_request_in", type: "link in", z: TAB, g: coreGroup,
    name: "Receber Core TESTE", links: ["daily_update_core_test_request_out"],
    x: 85, y: 840, wires: [["daily_update_core_prepare"]],
  },
  functionNode("daily_update_core_prepare", coreGroup, "Preparar etapa Core", prepareCore, 1, 320, 810, [["daily_update_core_route_test"]]),
  {
    id: "daily_update_core_route_test", type: "switch", z: TAB, g: coreGroup,
    name: "Core: produção ou TESTE?", property: "_daily_update_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 580, y: 810, wires: [["daily_update_core_request_test_out"], ["daily_update_core_request_host"]],
  },
  {
    id: "daily_update_core_request_host", type: "exec", z: TAB, g: coreGroup,
    command: "/opt/request-host-update-stage.sh home-assistant-core", addpay: "", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar Core ao host",
    x: 900, y: 790,
    wires: [["daily_update_core_request_ack"], ["daily_update_core_request_error"], ["daily_update_core_request_complete"]],
  },
  functionNode("daily_update_core_request_ack", coreGroup, "Registrar solicitação Core", recordRequest, 0, 1210, 720, []),
  functionNode("daily_update_core_request_error", coreGroup, "Falha segura da ponte Core", recordExecError, 0, 1220, 780, []),
  functionNode("daily_update_core_request_complete", coreGroup, "Código da ponte Core", recordCompletion, 0, 1210, 840, []),
  {
    id: "daily_update_core_request_test_out", type: "link out", z: TAB, g: coreGroup,
    name: "Core TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 865, y: 850, wires: [],
  },
  {
    id: "daily_update_core_result_startup", type: "inject", z: TAB, g: coreGroup,
    name: "Core: ler ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "25", topic: "", payload: "", payloadType: "date",
    x: 190, y: 930, wires: [["daily_update_core_read_result"]],
  },
  {
    id: "daily_update_core_result_poll", type: "inject", z: TAB, g: coreGroup,
    name: "Core: resultado a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "",
    once: false, onceDelay: "0.1", topic: "", payload: "", payloadType: "date",
    x: 210, y: 990, wires: [["daily_update_core_read_result"]],
  },
  {
    id: "daily_update_core_read_result", type: "exec", z: TAB, g: coreGroup,
    command: "/opt/read-host-update-stage-result.sh home-assistant-core", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado Core",
    x: 500, y: 960,
    wires: [["daily_update_core_parse_result"], ["daily_update_core_read_error"], ["daily_update_core_read_complete"]],
  },
  functionNode("daily_update_core_read_error", coreGroup, "Falha ao ler Core", recordExecError, 0, 790, 900, []),
  functionNode("daily_update_core_read_complete", coreGroup, "Código da leitura Core", coreReadCompletion, 0, 790, 1020, []),
  {
    id: "daily_update_core_test_result_in", type: "link in", z: TAB, g: coreGroup,
    name: "Receber resultado Core TESTE", links: ["daily_update_core_test_result_out"],
    x: 595, y: 900, wires: [["daily_update_core_parse_result"]],
  },
  functionNode("daily_update_core_parse_result", coreGroup, "Normalizar resultado Core", parseHostStageResult("home-assistant-core", "Core", true), 2, 850, 960, [["daily_update_core_result_test_out"], ["daily_update_containers_request_out"]]),
  {
    id: "daily_update_core_result_test_out", type: "link out", z: TAB, g: coreGroup,
    name: "Resultado Core TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1145, y: 930, wires: [],
  },
  {
    id: "daily_update_containers_request_out", type: "link out", z: TAB, g: coreGroup,
    name: "Core concluído (ou recusado antes de mudar) → containers", mode: "link", links: ["daily_update_containers_request_in"],
    x: 1155, y: 990, wires: [],
  },
  {
    id: containersGroup, type: "group", z: TAB,
    name: "4. Docker · Node-RED, AppDaemon, Portainer, Mosquitto, Matter e Zigbee2MQTT · respeitar retenções",
    style: { label: true, color: "#3f9d93" },
    nodes: [
      "daily_update_containers_architecture", "daily_update_containers_request_in", "daily_update_containers_test_request_in",
      "daily_update_containers_prepare", "daily_update_containers_route_test", "daily_update_containers_queue_out", "daily_update_containers_queue_ack_in", "daily_update_containers_request_host",
      "daily_update_containers_request_ack", "daily_update_containers_request_error", "daily_update_containers_request_complete",
      "daily_update_containers_request_test_out", "daily_update_containers_result_startup", "daily_update_containers_result_poll",
      "daily_update_containers_read_result", "daily_update_containers_read_error", "daily_update_containers_read_complete",
      "daily_update_containers_test_result_in", "daily_update_containers_parse_result", "daily_update_containers_result_test_out",
      "daily_update_codex_cli_request_out",
    ],
    x: 44, y: 1099, w: 1402, h: 402,
  },
  {
    id: "daily_update_containers_architecture", type: "comment", z: TAB, g: containersGroup,
    name: "Portainer, MQTT, Matter, AppDaemon, Node-RED e Zigbee2MQTT; Core não entra aqui",
    info: "Cada digest é validado antes de recriar somente os serviços alterados. A manutenção segura de storage ocorre ao final desta última etapa.",
    x: 650, y: 1140, wires: [],
  },
  {
    id: "daily_update_containers_request_in", type: "link in", z: TAB, g: containersGroup,
    name: "Receber Core concluído ou recusado antes de mudar", links: ["daily_update_containers_request_out"],
    x: 85, y: 1220, wires: [["daily_update_containers_prepare"]],
  },
  {
    id: "daily_update_containers_test_request_in", type: "link in", z: TAB, g: containersGroup,
    name: "Receber containers TESTE", links: ["daily_update_containers_test_request_out"],
    x: 85, y: 1280, wires: [["daily_update_containers_prepare"]],
  },
  functionNode("daily_update_containers_prepare", containersGroup, "Preparar etapa containers", prepareHostStage("containers"), 1, 330, 1250, [["daily_update_containers_route_test"]]),
  {
    id: "daily_update_containers_route_test", type: "switch", z: TAB, g: containersGroup,
    name: "Containers: produção ou TESTE?", property: "_daily_update_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 610, y: 1250, wires: [["daily_update_containers_request_test_out"], ["daily_update_containers_queue_out"]],
  },
  {
    id: "daily_update_containers_request_host", type: "exec", z: TAB, g: containersGroup,
    command: "/opt/request-host-update-stage.sh containers", addpay: "", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar containers ao host",
    x: 940, y: 1230,
    wires: [["daily_update_containers_request_ack"], ["daily_update_containers_request_error"], ["daily_update_containers_request_complete"]],
  },
  {
    id: "daily_update_containers_queue_out", type: "link out", z: TAB, g: containersGroup,
    name: "Pedido containers → fila", mode: "link", links: ["daily_update_bound_queue_in"], x: 1000, y: 1190, wires: [],
  },
  {
    id: "daily_update_containers_queue_ack_in", type: "link in", z: TAB, g: containersGroup,
    name: "Aceite containers", links: ["daily_update_bound_queue_containers_ack_out"], x: 1110, y: 1160,
    wires: [["daily_update_containers_request_ack"]],
  },
  functionNode("daily_update_containers_request_ack", containersGroup, "Registrar solicitação containers", recordRequest, 0, 1240, 1160, []),
  functionNode("daily_update_containers_request_error", containersGroup, "Falha segura da ponte containers", recordExecError, 0, 1250, 1220, []),
  functionNode("daily_update_containers_request_complete", containersGroup, "Código da ponte containers", recordCompletion, 0, 1240, 1280, []),
  {
    id: "daily_update_containers_request_test_out", type: "link out", z: TAB, g: containersGroup,
    name: "Containers TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 900, y: 1290, wires: [],
  },
  {
    id: "daily_update_containers_result_startup", type: "inject", z: TAB, g: containersGroup,
    name: "Containers: ler ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "35", topic: "", payload: "", payloadType: "date",
    x: 210, y: 1370, wires: [["daily_update_containers_read_result"]],
  },
  {
    id: "daily_update_containers_result_poll", type: "inject", z: TAB, g: containersGroup,
    name: "Containers: resultado a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "",
    once: false, onceDelay: "0.1", topic: "", payload: "", payloadType: "date",
    x: 230, y: 1430, wires: [["daily_update_containers_read_result"]],
  },
  {
    id: "daily_update_containers_read_result", type: "exec", z: TAB, g: containersGroup,
    command: "/opt/read-host-update-stage-result.sh containers", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado containers",
    x: 530, y: 1400,
    wires: [["daily_update_containers_parse_result"], ["daily_update_containers_read_error"], ["daily_update_containers_read_complete"]],
  },
  functionNode("daily_update_containers_read_error", containersGroup, "Falha ao ler containers", recordExecError, 0, 830, 1340, []),
  functionNode("daily_update_containers_read_complete", containersGroup, "Código da leitura containers", recordCompletion, 0, 830, 1460, []),
  {
    id: "daily_update_containers_test_result_in", type: "link in", z: TAB, g: containersGroup,
    name: "Receber resultado containers TESTE", links: ["daily_update_containers_test_result_out"],
    x: 645, y: 1340, wires: [["daily_update_containers_parse_result"]],
  },
  functionNode("daily_update_containers_parse_result", containersGroup, "Normalizar resultado containers", parseHostStageResult("containers", "Containers", true), 2, 900, 1400, [["daily_update_containers_result_test_out"], ["daily_update_codex_cli_request_out"]]),
  {
    id: "daily_update_containers_result_test_out", type: "link out", z: TAB, g: containersGroup,
    name: "Resultado containers TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1235, y: 1400, wires: [],
  },
  {
    id: "daily_update_codex_cli_request_out", type: "link out", z: TAB, g: containersGroup,
    name: "Containers concluídos → Codex CLI", mode: "link", links: ["daily_update_codex_cli_request_in"],
    x: 1240, y: 1460, wires: [],
  },
  {
    id: codexCliGroup, type: "group", z: TAB,
    name: "5. SUBFLUXO Codex CLI: versão exata, validação, restart e rollback",
    style: { label: true, color: "#5f78a8" },
    nodes: [
      "daily_update_codex_cli_architecture", "daily_update_codex_cli_request_in",
      "daily_update_codex_cli_manual", "daily_update_codex_cli_test_request",
      "daily_update_codex_cli_prepare", "daily_update_codex_cli_route_test",
      "daily_update_codex_cli_queue_out", "daily_update_codex_cli_queue_ack_in",
      "daily_update_codex_cli_request_test_out", "daily_update_codex_cli_request_host",
      "daily_update_codex_cli_request_ack", "daily_update_codex_cli_request_error",
      "daily_update_codex_cli_request_complete", "daily_update_codex_cli_result_startup",
      "daily_update_codex_cli_result_poll", "daily_update_codex_cli_read_result",
      "daily_update_codex_cli_read_error", "daily_update_codex_cli_read_complete",
      "daily_update_codex_cli_test_success", "daily_update_codex_cli_test_failure",
      "daily_update_codex_cli_parse_result", "daily_update_codex_cli_result_test_out",
      "daily_update_dependency_chain_out",
    ],
    x: 44, y: 1539, w: 1402, h: 602,
  },
  {
    id: "daily_update_codex_cli_architecture", type: "comment", z: TAB, g: codexCliGroup,
    name: "POLÍTICA: versão exata, verificar binário e reiniciar somente o App Server",
    info: "A ponte do host resolve a versão publicada no registro npm, aceita somente semver válido e instala no prefixo pessoal .local. Se a verificação do binário falhar, tenta restaurar a versão anterior. Após update confirmado, valida o dono do socket Unix, encerra somente o App Server do Codex, inicia a nova versão e confirma o listener. Um marcador privado preserva a pendência se o handoff falhar. O Node-RED recebe somente lifecycle sanitizado.",
    x: 720, y: 1580, wires: [],
  },
  {
    id: "daily_update_codex_cli_request_in", type: "link in", z: TAB, g: codexCliGroup,
    name: "Receber sucesso dos containers", links: ["daily_update_codex_cli_request_out"],
    x: 85, y: 1660, wires: [["daily_update_codex_cli_prepare"]],
  },
  {
    id: "daily_update_codex_cli_manual", type: "inject", z: TAB, g: codexCliGroup,
    name: "Atualizar Codex CLI agora", props: [{ p: "payload", v: '{"stage":"manual"}', vt: "json" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 210, y: 1720, wires: [["daily_update_codex_cli_prepare"]],
  },
  {
    id: "daily_update_codex_cli_test_request", type: "inject", z: TAB, g: codexCliGroup,
    name: "TESTE 5A: solicitar atualização", props: [
      { p: "payload", v: '{"stage":"containers","status":"success","test_mode":true}', vt: "json" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 220, y: 1780, wires: [["daily_update_codex_cli_prepare"]],
  },
  functionNode("daily_update_codex_cli_prepare", codexCliGroup, "Preparar etapa Codex CLI", prepareHostStage("codex-cli"), 1, 480, 1720, [["daily_update_codex_cli_route_test"]]),
  {
    id: "daily_update_codex_cli_route_test", type: "switch", z: TAB, g: codexCliGroup,
    name: "Codex CLI: produção ou TESTE?", property: "_daily_update_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 750, y: 1720, wires: [["daily_update_codex_cli_request_test_out"], ["daily_update_codex_cli_queue_out"]],
  },
  {
    id: "daily_update_codex_cli_request_test_out", type: "link out", z: TAB, g: codexCliGroup,
    name: "Codex CLI TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1040, y: 1660, wires: [],
  },
  {
    id: "daily_update_codex_cli_request_host", type: "exec", z: TAB, g: codexCliGroup,
    command: "/opt/request-host-update-stage.sh codex-cli", addpay: "", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar atualização Codex CLI",
    x: 1030, y: 1760,
    wires: [["daily_update_codex_cli_request_ack"], ["daily_update_codex_cli_request_error"], ["daily_update_codex_cli_request_complete"]],
  },
  {
    id: "daily_update_codex_cli_queue_out", type: "link out", z: TAB, g: codexCliGroup,
    name: "Pedido Codex CLI → fila", mode: "link", links: ["daily_update_bound_queue_in"], x: 1010, y: 1710, wires: [],
  },
  {
    id: "daily_update_codex_cli_queue_ack_in", type: "link in", z: TAB, g: codexCliGroup,
    name: "Aceite Codex CLI", links: ["daily_update_bound_queue_codex_cli_ack_out"], x: 1115, y: 1680,
    wires: [["daily_update_codex_cli_request_ack"]],
  },
  functionNode("daily_update_codex_cli_request_ack", codexCliGroup, "Registrar solicitação Codex CLI", recordRequest, 0, 1290, 1680, []),
  functionNode("daily_update_codex_cli_request_error", codexCliGroup, "Falha segura da ponte Codex CLI", recordExecError, 0, 1300, 1740, []),
  functionNode("daily_update_codex_cli_request_complete", codexCliGroup, "Código da ponte Codex CLI", recordCompletion, 0, 1290, 1800, []),
  {
    id: "daily_update_codex_cli_result_startup", type: "inject", z: TAB, g: codexCliGroup,
    name: "Codex CLI: ler ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "40", topic: "", payload: "", payloadType: "date",
    x: 200, y: 1900, wires: [["daily_update_codex_cli_read_result"]],
  },
  {
    id: "daily_update_codex_cli_result_poll", type: "inject", z: TAB, g: codexCliGroup,
    name: "Codex CLI: resultado a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "",
    once: false, onceDelay: "0.1", topic: "", payload: "", payloadType: "date",
    x: 220, y: 1960, wires: [["daily_update_codex_cli_read_result"]],
  },
  {
    id: "daily_update_codex_cli_read_result", type: "exec", z: TAB, g: codexCliGroup,
    command: "/opt/read-host-update-stage-result.sh codex-cli", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado Codex CLI",
    x: 520, y: 1930,
    wires: [["daily_update_codex_cli_parse_result"], ["daily_update_codex_cli_read_error"], ["daily_update_codex_cli_read_complete"]],
  },
  functionNode("daily_update_codex_cli_read_error", codexCliGroup, "Falha ao ler Codex CLI", recordExecError, 0, 800, 1870, []),
  functionNode("daily_update_codex_cli_read_complete", codexCliGroup, "Código da leitura Codex CLI", recordCompletion, 0, 900, 2100, []),
  {
    id: "daily_update_codex_cli_test_success", type: "inject", z: TAB, g: codexCliGroup,
    name: "TESTE 5B: atualização concluída", props: [
      { p: "payload", v: "host-update stage=codex-cli status=success request_id=test-codex-cli stage_exit=0", vt: "str" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 650, y: 2020, wires: [["daily_update_codex_cli_parse_result"]],
  },
  {
    id: "daily_update_codex_cli_test_failure", type: "inject", z: TAB, g: codexCliGroup,
    name: "TESTE 5C: validação falhou", props: [
      { p: "payload", v: "host-update stage=codex-cli status=failed request_id=test-codex-cli-failed stage_exit=70 failure_stage=verify", vt: "str" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 640, y: 2080, wires: [["daily_update_codex_cli_parse_result"]],
  },
  functionNode("daily_update_codex_cli_parse_result", codexCliGroup, "Normalizar resultado Codex CLI", parseHostStageResult("codex-cli", "Codex CLI", true), 2, 940, 1990, [["daily_update_codex_cli_result_test_out"], ["daily_update_dependency_chain_out"]]),
  {
    id: "daily_update_codex_cli_result_test_out", type: "link out", z: TAB, g: codexCliGroup,
    name: "Resultado Codex CLI TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1260, y: 1960, wires: [],
  },
  {
    id: "daily_update_dependency_chain_out", type: "link out", z: TAB, g: codexCliGroup,
    name: "Codex CLI concluído → dependências", mode: "link", links: ["daily_update_dependency_chain_in"],
    x: 1260, y: 2020, wires: [],
  },
  {
    id: "daily_update_bound_queue_group", type: "group", z: TAB,
    name: "Fila de pedidos do host · containers e Codex CLI",
    style: {label:true,color:"#536c85"}, x: 1535, y: 1120, w: 615, h: 220,
    nodes: ["daily_update_bound_queue_in","daily_update_bound_queue_write","daily_update_bound_queue_containers_ack_out",
      "daily_update_bound_queue_codex_cli_ack_out"],
  },
  {
    id: "daily_update_bound_queue_in", type: "link in", z: TAB, g: "daily_update_bound_queue_group",
    name: "Receber pedido validado", links: ["daily_update_containers_queue_out","daily_update_codex_cli_queue_out","daily_update_dependency_bound_out"],
    x: 1600, y: 1230, wires: [["daily_update_bound_queue_write"]],
  },
  {
    ...functionNode("daily_update_bound_queue_write", "daily_update_bound_queue_group",
      "Gravar pedido vinculado na fila do host", writeBoundStageRequest, 3, 1810, 1230,
      [["daily_update_bound_queue_containers_ack_out"], ["daily_update_bound_queue_codex_cli_ack_out"], ["daily_update_bound_queue_npm_out"]]),
    libs: [{var:"fs",module:"fs"}],
  },
  {
    id: "daily_update_bound_queue_containers_ack_out", type: "link out", z: TAB, g: "daily_update_bound_queue_group",
    name: "Aceite → containers", mode: "link", links: ["daily_update_containers_queue_ack_in"], x: 2050, y: 1190, wires: [],
  },
  {
    id: "daily_update_bound_queue_codex_cli_ack_out", type: "link out", z: TAB, g: "daily_update_bound_queue_group",
    name: "Aceite → Codex CLI", mode: "link", links: ["daily_update_codex_cli_queue_ack_in"], x: 2050, y: 1270, wires: [],
  },
  {
    id:"daily_update_bound_queue_npm_out",type:"link out",z:TAB,g:"daily_update_bound_queue_group",
    name:"Auditoria npm → autorização final",mode:"link",links:["daily_update_dependency_bound_in"],x:2050,y:1230,wires:[],
  },
  {
    id: testGroup, type: "group", z: TAB,
    name: "6. TESTES manuais completos sem sudo, apt, Docker, npm, firmware ou reboot",
    style: { label: true, color: "#7d6ba8" },
    nodes: [
      "daily_update_test_instructions", "daily_update_test_reset", "daily_update_test_reset_state",
      "daily_update_test_request", "daily_update_test_failure", "daily_update_test_unavailable",
      "daily_update_core_test_request", "daily_update_core_test_request_out",
      "daily_update_core_test_result", "daily_update_core_test_result_out",
      "daily_update_containers_test_request", "daily_update_containers_test_request_out",
      "daily_update_containers_test_result", "daily_update_containers_test_result_out",
      "daily_update_test_request_out", "daily_update_test_result_out", "daily_update_dry_run_in",
      "daily_update_dry_run_terminal",
    ],
    x: 44, y: 659, w: 1402, h: 602,
  },
  {
    id: "daily_update_test_instructions", type: "comment", z: TAB, g: testGroup,
    name: "TESTE: 1) reset 2) solicitação, falha ou indisponibilidade 3) confira o terminal; todos os efeitos ficam bloqueados",
    info: "Os testes entram nos mesmos validadores, roteadores e parser da produção. O terminal grava simulated=true e dispatched=false.",
    x: 660, y: 700, wires: [],
  },
  {
    id: "daily_update_test_reset", type: "inject", z: TAB, g: testGroup,
    name: "TESTE 1: reset", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 190, y: 780, wires: [["daily_update_test_reset_state"]],
  },
  functionNode("daily_update_test_reset_state", testGroup, "Resetar teste", resetTest, 0, 460, 780, []),
  {
    id: "daily_update_test_request", type: "inject", z: TAB, g: testGroup,
    name: "TESTE 2A: ciclo após backup", props: [
      { p: "payload", v: '{"event":"git_backup_completed","status":"success","test_mode":true}', vt: "json" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 220, y: 840, wires: [["daily_update_test_request_out"]],
  },
  {
    id: "daily_update_test_failure", type: "inject", z: TAB, g: testGroup,
    name: "TESTE 2B: falha DietPi", props: [
      { p: "payload", v: "host-update stage=dietpi status=failed request_id=test-failed stage_exit=100 failure_stage=dietpi-update", vt: "str" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 200, y: 900, wires: [["daily_update_test_result_out"]],
  },
  {
    id: "daily_update_test_unavailable", type: "inject", z: TAB, g: testGroup,
    name: "TESTE 2C: worker indisponível", props: [
      { p: "payload", v: "host-update stage=dietpi status=unavailable request_id=test-unavailable", vt: "str" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 220, y: 960, wires: [["daily_update_test_result_out"]],
  },
  {
    id: "daily_update_core_test_request", type: "inject", z: TAB, g: testGroup,
    name: "TESTE 3A: solicitar Core", props: [
      { p: "payload", v: '{"stage":"dietpi","status":"success","test_mode":true}', vt: "json" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 210, y: 1020, wires: [["daily_update_core_test_request_out"]],
  },
  {
    id: "daily_update_core_test_request_out", type: "link out", z: TAB, g: testGroup,
    name: "Core TESTE → subfluxo", mode: "link", links: ["daily_update_core_test_request_in"],
    x: 485, y: 1020, wires: [],
  },
  {
    id: "daily_update_core_test_result", type: "inject", z: TAB, g: testGroup,
    name: "TESTE 3B: Core concluído", props: [
      { p: "payload", v: "host-update stage=home-assistant-core status=success request_id=test-core stage_exit=0", vt: "str" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 220, y: 1080, wires: [["daily_update_core_test_result_out"]],
  },
  {
    id: "daily_update_core_test_result_out", type: "link out", z: TAB, g: testGroup,
    name: "Resultado Core TESTE → parser", mode: "link", links: ["daily_update_core_test_result_in"],
    x: 535, y: 1080, wires: [],
  },
  {
    id: "daily_update_containers_test_request", type: "inject", z: TAB, g: testGroup,
    name: "TESTE 4A: solicitar containers", props: [
      { p: "payload", v: '{"stage":"home-assistant-core","status":"success","test_mode":true}', vt: "json" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 230, y: 1140, wires: [["daily_update_containers_test_request_out"]],
  },
  {
    id: "daily_update_containers_test_request_out", type: "link out", z: TAB, g: testGroup,
    name: "Containers TESTE → subfluxo", mode: "link", links: ["daily_update_containers_test_request_in"],
    x: 545, y: 1140, wires: [],
  },
  {
    id: "daily_update_containers_test_result", type: "inject", z: TAB, g: testGroup,
    name: "TESTE 4B: containers concluídos", props: [
      { p: "payload", v: "host-update stage=containers status=success request_id=test-containers stage_exit=0", vt: "str" },
      { p: "_daily_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 240, y: 1200, wires: [["daily_update_containers_test_result_out"]],
  },
  {
    id: "daily_update_containers_test_result_out", type: "link out", z: TAB, g: testGroup,
    name: "Resultado containers TESTE → parser", mode: "link", links: ["daily_update_containers_test_result_in"],
    x: 575, y: 1200, wires: [],
  },
  {
    id: "daily_update_test_request_out", type: "link out", z: TAB, g: testGroup,
    name: "Solicitação TESTE → validador", mode: "link", links: ["daily_update_test_request_in"],
    x: 505, y: 840, wires: [],
  },
  {
    id: "daily_update_test_result_out", type: "link out", z: TAB, g: testGroup,
    name: "Resultado TESTE → parser", mode: "link", links: ["daily_update_test_result_in"],
    x: 505, y: 930, wires: [],
  },
  {
    id: "daily_update_dry_run_in", type: "link in", z: TAB, g: testGroup,
    name: "Receber efeito TESTE", links: [
      "daily_update_request_test_out", "daily_update_result_test_out",
      "daily_update_core_request_test_out", "daily_update_core_result_test_out",
      "daily_update_containers_request_test_out", "daily_update_containers_result_test_out",
      "daily_update_codex_cli_request_test_out", "daily_update_codex_cli_result_test_out",
      "daily_update_inventory_summary_test_out", "daily_update_inventory_nonpending_test_out", "daily_update_core_pending_test_out",
      "daily_update_hacs_test_out", "daily_update_unknown_test_out", "daily_update_firmware_test_out", "daily_update_firmware_queue_test_out",
      "daily_update_alexa_media_test_out", "daily_update_alexa_media_result_dry_out",
      "daily_update_kia_test_out", "daily_update_kia_result_test_out",
      "daily_update_kia_codex_result_test_out", "daily_update_kia_promotion_result_test_out",
      "daily_update_dependency_test_out", "daily_update_dependency_blocked_test_out",
      "daily_update_dependency_result_test_out", "daily_update_dependency_summary_test_out",
      "daily_update_offsite_request_test_out", "daily_update_offsite_result_test_out",
    ],
    x: 715, y: 870, wires: [["daily_update_dry_run_terminal"]],
  },
  functionNode("daily_update_dry_run_terminal", testGroup, "TESTE FINAL: host simulado", dryRunTerminal, 0, 1030, 870, []),
  {
    id: inventoryGroup, type: "group", z: TAB,
    name: "7. ORQUESTRADOR update.*: parâmetros, inventário e roteamento canônico",
    style: { label: true, color: "#2f78a8" },
    nodes: [
      "daily_update_inventory_architecture", "daily_update_inventory_schedule", "daily_update_inventory_manual",
      "daily_update_inventory_apply_schedule", "daily_update_inventory_apply_manual",
      "daily_update_inventory_test", "daily_update_inventory_parameters", "daily_update_inventory_validate_policy",
      "daily_update_inventory_schedule_gate", "daily_update_inventory_schedule_delay_value",
      "daily_update_inventory_schedule_delay", "daily_update_inventory_schedule_loop_out",
      "daily_update_inventory_schedule_loop_in",
      "daily_update_inventory_route_source", "daily_update_inventory_read_ha", "daily_update_inventory_normalize",
      "daily_update_inventory_test_snapshot_out", "daily_update_inventory_real_snapshot_out", "daily_update_inventory_snapshot_in",
      "daily_update_inventory_state", "daily_update_inventory_classify", "daily_update_inventory_record",
      "daily_update_inventory_current", "daily_update_inventory_unavailable", "daily_update_inventory_nonpending_test_out",
      "daily_update_inventory_summary_test_out", "daily_update_firmware_test_inventory_in", "daily_update_inventory_kia_out", "daily_update_inventory_firmware_out",
      "daily_update_inventory_core_out", "daily_update_inventory_alexa_out", "daily_update_inventory_hacs_out", "daily_update_inventory_unknown_out",
    ],
    x: 44, y: 2240, w: 1582, h: 702,
  },
  {
    id: "daily_update_inventory_architecture", type: "comment", z: TAB, g: inventoryGroup,
    name: "PARÂMETROS: scan 30 min; Alexa/Kia auto=true só na janela 03:00; firmware auto=true; candidato 40 min",
    info: "A varredura periódica detecta e instala firmware automaticamente. Para Alexa/Kia, a agenda diária das 03:00 ou o botão de produção concedem autorização efêmera. Alexa Media e Kia passam por auditoria, staging, backup, rollback e validação antes da instalação; demais HACS versionados continuam audit_only, Core usa stable e firmware físico instala automaticamente a versão mais recente oferecida pela integração.",
    x: 800, y: 2280, wires: [],
  },
  {
    id: "daily_update_inventory_schedule", type: "inject", z: TAB, g: inventoryGroup,
    name: "Iniciar inventário periódico ao subir", props: [
      { p: "payload.source", v: "node_red_schedule", vt: "str" },
      { p: "_update_schedule_loop", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: true, onceDelay: "20", topic: "",
    payload: "", payloadType: "date", x: 220, y: 2380, wires: [["daily_update_inventory_parameters"]],
  },
  {
    id: "daily_update_inventory_manual", type: "inject", z: TAB, g: inventoryGroup,
    name: "Inventariar agora", props: [{ p: "payload.source", v: "manual", vt: "str" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 190, y: 2440, wires: [["daily_update_inventory_parameters"]],
  },
  {
    id: "daily_update_inventory_apply_schedule", type: "inject", z: TAB, g: inventoryGroup,
    name: "03:00: auditar e instalar elegíveis", props: [
      { p: "payload.source", v: "daily_install_window", vt: "str" },
      { p: "_update_apply_authorized", v: "true", vt: "bool" },
    ], repeat: "", crontab: "00 03 * * *", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 240, y: 2500, wires: [["daily_update_inventory_parameters"]],
  },
  {
    id: "daily_update_inventory_apply_manual", type: "inject", z: TAB, g: inventoryGroup,
    name: "PRODUÇÃO: instalar elegíveis agora", props: [
      { p: "payload.source", v: "manual_install", vt: "str" },
      { p: "_update_apply_authorized", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 240, y: 2560, wires: [["daily_update_inventory_parameters"]],
  },
  {
    id: "daily_update_inventory_test", type: "inject", z: TAB, g: inventoryGroup,
    name: "TESTE: todas as classes", props: [
      { p: "payload", v: '[{"entity_id":"update.synthetic_kia_uvo","state":"on","last_reported":$now(),"attributes":{"friendly_name":"Kia UVO Hyundai Bluelink Update","installed_version":"v3.12.0","latest_version":"v3.13.0"}},{"entity_id":"update.synthetic_slzb_firmware","state":"on","last_reported":$now(),"attributes":{"friendly_name":"SLZB firmware","installed_version":"1","latest_version":"2"}},{"entity_id":"update.synthetic_home_assistant_core","state":"on","last_reported":$now(),"attributes":{"friendly_name":"Home Assistant Core Update","installed_version":"1","latest_version":"2"}},{"entity_id":"update.alexa_media_player_update","state":"on","last_reported":$now(),"attributes":{"friendly_name":"Alexa Media Player Update","installed_version":"v5.16.0","latest_version":"v5.16.1"}},{"entity_id":"update.synthetic_hacs","state":"on","last_reported":$now(),"attributes":{"friendly_name":"HACS Update","installed_version":"1","latest_version":"2"}},{"entity_id":"update.synthetic_unknown","state":"on","last_reported":$now(),"attributes":{"friendly_name":"Unknown Update","installed_version":"1","latest_version":"2"}},{"entity_id":"update.synthetic_unavailable","state":"unavailable","attributes":{"friendly_name":"Unknown unavailable"}}]', vt: "jsonata" },
      { p: "_ha_updates_test", v: "true", vt: "bool" },
      { p: "_update_apply_authorized", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 210, y: 2620, wires: [["daily_update_inventory_parameters"]],
  },
  {
    id: "daily_update_firmware_test_inventory_in", type: "link in", z: TAB, g: inventoryGroup,
    name: "Firmware TESTE: política e inventário reais", links: ["daily_update_firmware_test_effect_out"],
    x: 548, y: 2400, wires: [["daily_update_inventory_parameters"]],
  },
  {
    id: "daily_update_inventory_parameters", type: "change", z: TAB, g: inventoryGroup,
    name: "PARÂMETROS visuais de updates", info: "Coordenador: fatos do host frescos por 300 s (30–600); inventário estável por 40 min (30–120). Valores inválidos preservam a última política válida.", rules: [{
      t: "set", p: "update_policy", pt: "msg",
      to: '{"version":1,"scan_interval_minutes":30,"device_firmware_auto":true,"versioned_hacs_auto_apply":true,"kia_uvo_auto_apply":true,"manual_candidate_max_age_minutes":40,"coordinator_facts_max_age_seconds":300,"coordinator_inventory_max_age_minutes":40}', tot: "json",
    }, {
      t: "set", p: "install_window_started_at", pt: "msg", tot: "jsonata",
      to: 'payload.source = "daily_install_window" and _update_apply_authorized = true and $not($exists(_ha_updates_test)) ? $millis() : null',
    }], action: "", property: "", from: "", to: "", reg: false,
    x: 500, y: 2440, wires: [["daily_update_inventory_validate_policy"]],
  },
  functionNode("daily_update_inventory_validate_policy", inventoryGroup, "Validar e preservar último válido", validateUpdatePolicy, 1, 800, 2440, [["daily_update_inventory_route_source", "daily_update_inventory_schedule_gate"]]),
  {
    id: "daily_update_inventory_schedule_gate", type: "switch", z: TAB, g: inventoryGroup,
    name: "Agendar próxima varredura?", property: "_update_schedule_loop", propertyType: "msg",
    rules: [{ t: "true" }], checkall: "true", repair: false, outputs: 1,
    x: 1050, y: 2500, wires: [["daily_update_inventory_schedule_delay_value"]],
  },
  {
    id: "daily_update_inventory_schedule_delay_value", type: "change", z: TAB, g: inventoryGroup,
    name: "Aplicar intervalo validado (min)", rules: [{
      t: "set", p: "delay", pt: "msg",
      to: "$number(update_policy.scan_interval_minutes) * 60000", tot: "jsonata",
    }], action: "", property: "", from: "", to: "", reg: false,
    x: 1320, y: 2500, wires: [["daily_update_inventory_schedule_delay"]],
  },
  {
    id: "daily_update_inventory_schedule_delay", type: "delay", z: TAB, g: inventoryGroup,
    name: "Aguardar intervalo visual", pauseType: "delayv", timeout: "30", timeoutUnits: "minutes",
    rate: "1", nbRateUnits: "1", rateUnits: "second", randomFirst: "1", randomLast: "5",
    randomUnits: "seconds", drop: false, allowrate: false, outputs: 1,
    x: 1430, y: 2560, wires: [["daily_update_inventory_schedule_loop_out"]],
  },
  {
    id: "daily_update_inventory_schedule_loop_out", type: "link out", z: TAB, g: inventoryGroup,
    name: "Próxima varredura → parâmetros", mode: "link", links: ["daily_update_inventory_schedule_loop_in"],
    x: 1600, y: 2560, wires: [],
  },
  {
    id: "daily_update_inventory_schedule_loop_in", type: "link in", z: TAB, g: inventoryGroup,
    name: "Receber próxima varredura", links: ["daily_update_inventory_schedule_loop_out"],
    x: 85, y: 2560, wires: [["daily_update_inventory_parameters"]],
  },
  {
    id: "daily_update_inventory_route_source", type: "switch", z: TAB, g: inventoryGroup,
    name: "Fonte real ou TESTE?", property: "_ha_updates_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 1080, y: 2440, wires: [["daily_update_inventory_test_snapshot_out"], ["daily_update_inventory_read_ha"]],
  },
  {
    id: "daily_update_inventory_read_ha", type: "ha-api", z: TAB, g: inventoryGroup,
    name: "FONTE: estados update.* do HA", server: SERVER, version: 1, debugenabled: false,
    protocol: "websocket", method: "get", path: "", data: '{"type":"get_states"}', dataType: "json",
    responseType: "json", outputProperties: [{ property: "ha_update_states", propertyType: "msg", value: "", valueType: "results" }],
    x: 1360, y: 2400, wires: [["daily_update_inventory_real_snapshot_out"]],
  },
  {
    id: "daily_update_inventory_test_snapshot_out", type: "link out", z: TAB, g: inventoryGroup,
    name: "Snapshot TESTE → normalização", mode: "link", links: ["daily_update_inventory_snapshot_in"], x: 1320, y: 2480, wires: [],
  },
  {
    id: "daily_update_inventory_real_snapshot_out", type: "link out", z: TAB, g: inventoryGroup,
    name: "Snapshot HA → normalização", mode: "link", links: ["daily_update_inventory_snapshot_in"], x: 1540, y: 2400, wires: [],
  },
  {
    id: "daily_update_inventory_snapshot_in", type: "link in", z: TAB, g: inventoryGroup,
    name: "Receber snapshot para normalizar", links: ["daily_update_inventory_test_snapshot_out", "daily_update_inventory_real_snapshot_out"],
    x: 85, y: 2620, wires: [["daily_update_inventory_normalize"]],
  },
  functionNode("daily_update_inventory_normalize", inventoryGroup, "Adaptar estrutura update.*", normalizeUpdateInventory, 2, 410, 2620, [["daily_update_inventory_state"], ["daily_update_inventory_record"]]),
  {
    id: "daily_update_inventory_state", type: "switch", z: TAB, g: inventoryGroup,
    name: "ESTADO: pendente / indisponível / atual", property: "payload.state_class", propertyType: "msg",
    rules: [{ t: "eq", v: "pending", vt: "str" }, { t: "eq", v: "unavailable", vt: "str" }, { t: "eq", v: "current", vt: "str" }],
    checkall: "true", repair: false, outputs: 3, x: 720, y: 2580,
    wires: [["daily_update_inventory_classify"], ["daily_update_inventory_unavailable"], ["daily_update_inventory_current"]],
  },
  {
    id: "daily_update_inventory_classify", type: "switch", z: TAB, g: inventoryGroup,
    name: "CLASSIFICAR: Bluelink / firmware / Core / Alexa / HACS / desconhecido", property: "payload.search_key", propertyType: "msg",
    rules: [
      { t: "regex", v: "kia_uvo|hyundai|bluelink|\\buvo\\b", vt: "str", case: false },
      { t: "regex", v: "firmware|slzb", vt: "str", case: false },
      { t: "regex", v: "home_assistant_core|home assistant core", vt: "str", case: false },
      { t: "regex", v: "alexa_media_player_update|alexa media player update", vt: "str", case: false },
      { t: "regex", v: "\\bhacs\\b|tuya|moni_mobile|moni mobile|tuya_vacuum_maps|tuya vacuum maps", vt: "str", case: false },
      { t: "else" },
    ], checkall: "false", repair: false, outputs: 6, x: 1040, y: 2580,
    wires: [["daily_update_inventory_kia_out"], ["daily_update_inventory_firmware_out"], ["daily_update_inventory_core_out"], ["daily_update_inventory_alexa_out"], ["daily_update_inventory_hacs_out"], ["daily_update_inventory_unknown_out"]],
  },
  functionNode("daily_update_inventory_record", inventoryGroup, "Publicar resumo canônico", recordUpdateInventory, 1, 450, 2700, [["daily_update_inventory_summary_test_out"]]),
  functionNode("daily_update_inventory_unavailable", inventoryGroup, "Registrar fonte update indisponível", `node.status({fill:"yellow",shape:"ring",text:msg.payload.entity_id+" indisponível"}); return msg._ha_updates_test === true ? msg : null;`, 1, 750, 2660, [["daily_update_inventory_nonpending_test_out"]]),
  functionNode("daily_update_inventory_current", inventoryGroup, "Confirmar fonte update atual", `node.status({fill:"green",shape:"dot",text:"fontes atuais"}); return msg._ha_updates_test === true ? msg : null;`, 1, 750, 2720, [["daily_update_inventory_nonpending_test_out"]]),
  {
    id: "daily_update_inventory_summary_test_out", type: "link out", z: TAB, g: inventoryGroup,
    name: "Resumo TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 600, y: 2740, wires: [],
  },
  {
    id: "daily_update_inventory_nonpending_test_out", type: "link out", z: TAB, g: inventoryGroup,
    name: "Estado não pendente TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1050, y: 2740, wires: [],
  },
  ...[
    ["daily_update_inventory_kia_out", "Bluelink → subfluxo HACS", "daily_update_kia_schedule", 1510, 2480],
    ["daily_update_inventory_firmware_out", "Firmware → subfluxo físico", "daily_update_firmware_in", 1510, 2530],
    ["daily_update_inventory_core_out", "Core → subfluxo Core", "daily_update_core_pending_in", 1510, 2580],
    ["daily_update_inventory_alexa_out", "Alexa → atualização auditada", "daily_update_alexa_media_in", 1510, 2630],
    ["daily_update_inventory_hacs_out", "Demais HACS → auditoria", "daily_update_hacs_in", 1510, 2680],
    ["daily_update_inventory_unknown_out", "Desconhecido → bloqueio", "daily_update_unknown_in", 1510, 2730],
  ].map(([id, name, target, x, y]) => ({ id, type: "link out", z: TAB, g: inventoryGroup, name, mode: "link", links: [target], x, y, wires: [] })),
  {
    id: hacsGroup, type: "group", z: TAB,
    name: "8. HACS e Tuya · detectar e exigir auditoria upstream",
    style: { label: true, color: "#b68c3a" },
    nodes: ["daily_update_hacs_in", "daily_update_hacs_state", "daily_update_hacs_test_gate", "daily_update_hacs_rbe", "daily_update_hacs_pending", "daily_update_hacs_current", "daily_update_hacs_unavailable", "daily_update_hacs_test_out"],
    x: 44, y: 2820, w: 882, h: 302,
  },
  {
    id: "daily_update_hacs_in", type: "link in", z: TAB, g: hacsGroup,
    name: "Receber integração HACS", links: ["daily_update_inventory_hacs_out"], x: 85, y: 2920, wires: [["daily_update_hacs_state"]],
  },
  {
    id: "daily_update_hacs_state", type: "switch", z: TAB, g: hacsGroup,
    name: "Estado HACS pendente / indisponível / atual", property: "payload.state_class", propertyType: "msg",
    rules: [{ t: "eq", v: "pending", vt: "str" }, { t: "eq", v: "unavailable", vt: "str" }, { t: "else" }],
    checkall: "true", repair: false, outputs: 3, x: 330, y: 2920,
    wires: [["daily_update_hacs_test_gate"], ["daily_update_hacs_unavailable"], ["daily_update_hacs_current"]],
  },
  {
    id: "daily_update_hacs_test_gate", type: "switch", z: TAB, g: hacsGroup,
    name: "HACS é TESTE?", property: "_ha_updates_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 610, y: 2880, wires: [["daily_update_hacs_test_out"], ["daily_update_hacs_rbe"]],
  },
  {
    id: "daily_update_hacs_rbe", type: "rbe", z: TAB, g: hacsGroup,
    name: "Deduplicar HACS por entidade/versão", func: "rbe", gap: "", start: "", inout: "out",
    septopics: true, property: "payload.signature", topi: "topic", x: 650, y: 2940,
    wires: [["daily_update_hacs_pending"]],
  },
  functionNode("daily_update_hacs_pending", hacsGroup, "BLOQUEAR instalação cega; auditar", recordPendingUpdate("hacs_vendored", "auditoria obrigatória"), 0, 780, 3020, []),
  functionNode("daily_update_hacs_unavailable", hacsGroup, "Registrar HACS indisponível", recordPendingUpdate("hacs_unavailable", "indisponível"), 0, 470, 3000, []),
  functionNode("daily_update_hacs_current", hacsGroup, "Confirmar HACS atual", `node.status({fill:"green",shape:"dot",text:"versionado atual"}); return null;`, 0, 470, 3060, []),
  {
    id: "daily_update_hacs_test_out", type: "link out", z: TAB, g: hacsGroup,
    name: "HACS TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 825, y: 2860, wires: [],
  },
  {
    id: unknownGroup, type: "group", z: TAB,
    name: "9. SUBFLUXO desconhecido: fail closed sem update.install",
    style: { label: true, color: "#8a8a8a" },
    nodes: ["daily_update_unknown_in", "daily_update_unknown_test_gate", "daily_update_unknown_rbe", "daily_update_unknown_pending", "daily_update_unknown_test_out"],
    x: 984, y: 2820, w: 642, h: 302,
  },
  {
    id: "daily_update_unknown_in", type: "link in", z: TAB, g: unknownGroup,
    name: "Receber update desconhecido", links: ["daily_update_inventory_unknown_out"], x: 1025, y: 2920, wires: [["daily_update_unknown_test_gate"]],
  },
  {
    id: "daily_update_unknown_test_gate", type: "switch", z: TAB, g: unknownGroup,
    name: "Desconhecido é TESTE?", property: "_ha_updates_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 1260, y: 2920, wires: [["daily_update_unknown_test_out"], ["daily_update_unknown_rbe"]],
  },
  {
    id: "daily_update_unknown_rbe", type: "rbe", z: TAB, g: unknownGroup,
    name: "Deduplicar desconhecido", func: "rbe", gap: "", start: "", inout: "out",
    septopics: true, property: "payload.signature", topi: "topic", x: 1290, y: 2980,
    wires: [["daily_update_unknown_pending"]],
  },
  functionNode("daily_update_unknown_pending", unknownGroup, "BLOQUEAR e registrar para classificação", recordPendingUpdate("unknown", "classificação necessária"), 0, 1430, 3060, []),
  {
    id: "daily_update_unknown_test_out", type: "link out", z: TAB, g: unknownGroup,
    name: "Desconhecido TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1510, y: 2880, wires: [],
  },
  {
    id: alexaGroup, type: "group", z: TAB,
    name: "10. SUBFLUXO Alexa Media: tag exata, auditoria, overlay, rollback e validação",
    style: { label: true, color: "#6e78b8" },
    nodes: [
      "daily_update_alexa_media_architecture", "daily_update_alexa_media_in",
      "daily_update_alexa_media_authorized", "daily_update_alexa_media_policy",
      "daily_update_alexa_media_pending_rbe", "daily_update_alexa_media_pending",
      "daily_update_alexa_media_prepare", "daily_update_alexa_media_final_gate",
      "daily_update_alexa_media_test_out", "daily_update_alexa_media_request",
      "daily_update_alexa_media_request_ack", "daily_update_alexa_media_request_error",
      "daily_update_alexa_media_request_complete", "daily_update_alexa_media_result_startup",
      "daily_update_alexa_media_result_poll", "daily_update_alexa_media_read_result",
      "daily_update_alexa_media_read_error", "daily_update_alexa_media_read_complete",
      "daily_update_alexa_media_parse_result", "daily_update_alexa_media_result_test",
      "daily_update_alexa_media_result_test_out", "daily_update_alexa_media_result_test_in",
      "daily_update_alexa_media_result_dry_out", "daily_update_alexa_media_backup_out",
    ],
    x: 44, y: 3380, w: 1582, h: 542,
  },
  {
    id: "daily_update_alexa_media_architecture", type: "comment", z: TAB, g: alexaGroup,
    name: "Só instala na janela autorizada: resolve tag/commit, preserva licença e delta, valida staging, memória e runtime",
    info: "A varredura comum apenas registra a pendência. Às 03:00 ou pelo botão PRODUÇÃO, o host compara a base oficial byte a byte, aceita somente deltas allowlisted, valida a memória pública contra o staging e os novos metadados antes de qualquer instalação, cria backup, instala a versão exata via HACS, reaplica o staging e confirma registros, Recorder e entidades. Uma evidência pública incompatível bloqueia antes de alterar a integração e exige revisão, sem atualizar hashes automaticamente. Falhas após instalação restauram a versão anterior. Sucesso de instalação solicita backup Git; publicação só é confirmada pelo fluxo de backup.",
    x: 800, y: 3420, wires: [],
  },
  {
    id: "daily_update_alexa_media_in", type: "link in", z: TAB, g: alexaGroup,
    name: "Receber Alexa Media pendente", links: ["daily_update_inventory_alexa_out"],
    x: 85, y: 3520, wires: [["daily_update_alexa_media_authorized"]],
  },
  {
    id: "daily_update_alexa_media_authorized", type: "switch", z: TAB, g: alexaGroup,
    name: "Janela de instalação autorizada?", property: "_update_apply_authorized", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 350, y: 3520, wires: [["daily_update_alexa_media_policy"], ["daily_update_alexa_media_pending_rbe"]],
  },
  {
    id: "daily_update_alexa_media_policy", type: "switch", z: TAB, g: alexaGroup,
    name: "PARÂMETRO Alexa auto?", property: "update_policy.versioned_hacs_auto_apply", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 650, y: 3480, wires: [["daily_update_alexa_media_prepare"], ["daily_update_alexa_media_pending_rbe"]],
  },
  {
    id: "daily_update_alexa_media_pending_rbe", type: "rbe", z: TAB, g: alexaGroup,
    name: "Deduplicar pendência Alexa", func: "rbe", gap: "", start: "", inout: "out",
    septopics: true, property: "payload.signature", topi: "topic", x: 680, y: 3560,
    wires: [["daily_update_alexa_media_pending"]],
  },
  functionNode("daily_update_alexa_media_pending", alexaGroup, "Aguardar janela autorizada", recordPendingUpdate("alexa_media", "aguarda 03:00/autorização"), 0, 930, 3560, []),
  functionNode("daily_update_alexa_media_prepare", alexaGroup, "Preparar versão exata", prepareAlexaMediaRequest, 1, 920, 3480, [["daily_update_alexa_media_final_gate"]]),
  {
    id: "daily_update_alexa_media_final_gate", type: "switch", z: TAB, g: alexaGroup,
    name: "GATE FINAL: produção ou TESTE?", property: "_ha_updates_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 1190, y: 3480, wires: [["daily_update_alexa_media_test_out"], ["daily_update_alexa_media_request"]],
  },
  {
    id: "daily_update_alexa_media_test_out", type: "link out", z: TAB, g: alexaGroup,
    name: "Alexa TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1510, y: 3440, wires: [],
  },
  {
    id: "daily_update_alexa_media_request", type: "exec", z: TAB, g: alexaGroup,
    command: "/opt/request-host-alexa-media-update.sh", addpay: "payload", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Solicitar atualização auditada ao host", x: 1450, y: 3520,
    wires: [["daily_update_alexa_media_request_ack"], ["daily_update_alexa_media_request_error"], ["daily_update_alexa_media_request_complete"]],
  },
  functionNode("daily_update_alexa_media_request_ack", alexaGroup, "Registrar solicitação Alexa", recordAlexaMediaRequest, 0, 1470, 3580, []),
  functionNode("daily_update_alexa_media_request_error", alexaGroup, "Falha segura da ponte Alexa", recordExecError, 0, 1740, 3620, []),
  functionNode("daily_update_alexa_media_request_complete", alexaGroup, "Código da ponte Alexa", recordCompletion, 0, 1470, 3640, []),
  {
    id: "daily_update_alexa_media_result_startup", type: "inject", z: TAB, g: alexaGroup,
    name: "Alexa: ler ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "55", topic: "", payload: "", payloadType: "date",
    x: 200, y: 3720, wires: [["daily_update_alexa_media_read_result"]],
  },
  {
    id: "daily_update_alexa_media_result_poll", type: "inject", z: TAB, g: alexaGroup,
    name: "Alexa: resultado a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "",
    once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 220, y: 3780, wires: [["daily_update_alexa_media_read_result"]],
  },
  {
    id: "daily_update_alexa_media_read_result", type: "exec", z: TAB, g: alexaGroup,
    command: "/opt/read-host-alexa-media-update-result.sh", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado Alexa seguro", x: 510, y: 3750,
    wires: [["daily_update_alexa_media_parse_result"], ["daily_update_alexa_media_read_error"], ["daily_update_alexa_media_read_complete"]],
  },
  functionNode("daily_update_alexa_media_read_error", alexaGroup, "Falha ao ler Alexa", recordExecError, 0, 790, 3700, []),
  functionNode("daily_update_alexa_media_read_complete", alexaGroup, "Código da leitura Alexa", recordCompletion, 0, 790, 3820, []),
  functionNode("daily_update_alexa_media_parse_result", alexaGroup, "Validar resultado e solicitar backup", parseAlexaMediaResult, 2, 830, 3750, [["daily_update_alexa_media_result_dry_out"], ["daily_update_alexa_media_backup_out"]]),
  {
    id: "daily_update_alexa_media_result_test", type: "inject", z: TAB, g: alexaGroup,
    name: "TESTE: resultado sem efeito", props: [
      { p: "payload", v: "alexa-media-update status=success target=v5.16.1 request_id=test", vt: "str" },
      { p: "_alexa_media_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 1070, y: 3860, wires: [["daily_update_alexa_media_result_test_out"]],
  },
  {
    id: "daily_update_alexa_media_result_test_out", type: "link out", z: TAB, g: alexaGroup,
    name: "Resultado Alexa TESTE → parser", mode: "link", links: ["daily_update_alexa_media_result_test_in"], x: 1350, y: 3860, wires: [],
  },
  {
    id: "daily_update_alexa_media_result_test_in", type: "link in", z: TAB, g: alexaGroup,
    name: "Receber resultado Alexa TESTE", links: ["daily_update_alexa_media_result_test_out"], x: 575, y: 3860, wires: [["daily_update_alexa_media_parse_result"]],
  },
  {
    id: "daily_update_alexa_media_result_dry_out", type: "link out", z: TAB, g: alexaGroup,
    name: "Resultado Alexa TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1110, y: 3710, wires: [],
  },
  {
    id: "daily_update_alexa_media_backup_out", type: "link out", z: TAB, g: alexaGroup,
    name: "Alexa validada → backup Git", mode: "link", links: ["git_backup_request_in"], x: 1130, y: 3790, wires: [],
  },
  {
    id: firmwareGroup, type: "group", z: TAB,
    name: "11. SUBFLUXO firmware físico: versão mais recente automática; dry-run no gate final",
    style: { label: true, color: "#c45a50" },
    nodes: [
      "daily_update_firmware_architecture", "daily_update_firmware_in", "daily_update_firmware_state",
      "daily_update_firmware_auto", "daily_update_firmware_manual_test_gate", "daily_update_firmware_store",
      "daily_update_firmware_pending_rbe", "daily_update_firmware_pending", "daily_update_firmware_current", "daily_update_firmware_unavailable",
      "daily_update_firmware_manual", "daily_update_firmware_take_candidate", "daily_update_firmware_fresh",
      "daily_update_firmware_test_auto", "daily_update_firmware_final_test_gate", "daily_update_firmware_install",
      "daily_update_firmware_installed", "daily_update_firmware_test_out", "daily_update_firmware_invalid",
      "daily_update_firmware_auto_effect_out", "daily_update_firmware_candidate_in", "daily_update_firmware_dispatch_rbe", "daily_update_firmware_dedupe_in", "daily_update_firmware_dedupe_out", "daily_update_firmware_manual_effect_out",
      "daily_update_firmware_test_effect_out", "daily_update_firmware_effect_in", "daily_update_firmware_queue_test_out",
    ],
    x: 44, y: 3180, w: 1582, h: 522,
  },
  {
    id: "daily_update_firmware_architecture", type: "comment", z: TAB, g: firmwareGroup,
    name: "Firmware pode interromper Zigbee/Z-Wave; automático com proteção. Botão consome candidato visto há no máximo 40 min",
    info: "O inventário gerencia e deduplica firmware, mas não confunde equipamento físico com update de software. A automação está habilitada no parâmetro visual. Produção e TESTE compartilham frescor, versão e dedupe; o gate final bloqueia efeitos do TESTE.",
    x: 800, y: 3220, wires: [],
  },
  {
    id: "daily_update_firmware_in", type: "link in", z: TAB, g: firmwareGroup,
    name: "Receber firmware", links: ["daily_update_inventory_firmware_out"], x: 85, y: 3340, wires: [["daily_update_firmware_state"]],
  },
  {
    id: "daily_update_firmware_state", type: "switch", z: TAB, g: firmwareGroup,
    name: "Firmware pendente / indisponível / atual", property: "payload.state_class", propertyType: "msg",
    rules: [{ t: "eq", v: "pending", vt: "str" }, { t: "eq", v: "unavailable", vt: "str" }, { t: "else" }],
    checkall: "true", repair: false, outputs: 3, x: 320, y: 3340,
    wires: [["daily_update_firmware_auto"], ["daily_update_firmware_unavailable"], ["daily_update_firmware_current"]],
  },
  {
    id: "daily_update_firmware_auto", type: "switch", z: TAB, g: firmwareGroup,
    name: "PARÂMETRO firmware automático?", property: "update_policy.device_firmware_auto", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 650, y: 3300, wires: [["daily_update_firmware_auto_effect_out"], ["daily_update_firmware_manual_test_gate"]],
  },
  {
    id: "daily_update_firmware_manual_test_gate", type: "switch", z: TAB, g: firmwareGroup,
    name: "Fila manual é TESTE?", property: "_ha_updates_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 940, y: 3340, wires: [["daily_update_firmware_queue_test_out"], ["daily_update_firmware_store"]],
  },
  functionNode("daily_update_firmware_store", firmwareGroup, "Enfileirar candidato por entidade", queueFirmwareCandidate, 1, 1210, 3340, [["daily_update_firmware_pending_rbe"]]),
  {
    id: "daily_update_firmware_pending_rbe", type: "rbe", z: TAB, g: firmwareGroup,
    name: "Deduplicar aviso de firmware", func: "rbe", gap: "", start: "", inout: "out",
    septopics: true, property: "payload.signature", topi: "topic", x: 1270, y: 3400,
    wires: [["daily_update_firmware_pending"]],
  },
  functionNode("daily_update_firmware_pending", firmwareGroup, "Mostrar firmware aguardando decisão", recordPendingUpdate("device_firmware", "manual pendente"), 0, 1490, 3340, []),
  functionNode("daily_update_firmware_unavailable", firmwareGroup, "Firmware indisponível", recordPendingUpdate("device_firmware", "fonte indisponível"), 0, 650, 3420, []),
  functionNode("daily_update_firmware_current", firmwareGroup, "Firmware atual", `node.status({fill:"green",shape:"dot",text:"firmware atual"}); return null;`, 0, 620, 3480, []),
  {
    id: "daily_update_firmware_manual", type: "inject", z: TAB, g: firmwareGroup,
    name: "PRODUÇÃO: instalar firmware pendente", props: [{ p: "_firmware_manual_authorized", v: "true", vt: "bool" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 240, y: 3580, wires: [["daily_update_firmware_take_candidate"]],
  },
  functionNode("daily_update_firmware_take_candidate", firmwareGroup, "Consumir próximo candidato uma vez", takeFirmwareCandidate, 1, 540, 3580, [["daily_update_firmware_fresh"]]),
  {
    id: "daily_update_firmware_fresh", type: "switch", z: TAB, g: firmwareGroup,
    name: "Firmware comum, recente e disponível?", info: "Coordenadores SLZB/SMLIGHT ficam fora do update.install genérico: exigem backup validado e parada coordenada para preservar a rede.", property: "$exists(payload.entity_id) and $contains(payload.entity_id, /^update\\.[a-z0-9_]+$/) and payload.install_supported = true and payload.device_class = 'firmware' and payload.state_class = 'pending' and $type(payload.latest_version) = 'string' and payload.latest_version != '' and payload.latest_version != 'unknown' and payload.latest_version != 'unavailable' and payload.latest_version != payload.installed_version and payload.in_progress = false and $not($contains(payload.search_key, /slzb|smlight|coordinator|coordenador|hacs|tuya integration/)) and $not($contains($lowercase(payload.entity_id), /slzb|smlight|coordinator|coordenador|local_?tuya|tuya_?(local|vacuum_maps)|moni_mobile|hacs|alexa_media|kia_uvo/)) and $type(payload.reported_at) = 'number' and payload.reported_at <= $millis() and payload.reported_at >= $millis() - (update_policy.manual_candidate_max_age_minutes * 60000) and $number(payload.observed_at) <= $millis() and $number(payload.observed_at) >= $millis() - (update_policy.manual_candidate_max_age_minutes * 60000)", propertyType: "jsonata",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 850, y: 3580, wires: [["daily_update_firmware_manual_effect_out"], ["daily_update_firmware_invalid"]],
  },
  {
    id: "daily_update_firmware_test_auto", type: "inject", z: TAB, g: firmwareGroup,
    name: "TESTE: auto chega ao gate final", props: [
      { p: "payload", v: '[{"entity_id":"update.synthetic_device_firmware","last_reported":$now(),"state":"on","attributes":{"device_class":"firmware","supported_features":1,"installed_version":"1","latest_version":"2","in_progress":false}}]', vt: "jsonata" },
      { p: "_ha_updates_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 260, y: 3640, wires: [["daily_update_firmware_test_effect_out"]],
  },
  {
    id: "daily_update_firmware_auto_effect_out", type: "link out", z: TAB, g: firmwareGroup,
    name: "Automático → validar candidato", mode: "link", links: ["daily_update_firmware_candidate_in"], x: 900, y: 3280, wires: [],
  },
  {
    id: "daily_update_firmware_candidate_in", type: "link in", z: TAB, g: firmwareGroup,
    name: "Automático: mesmo gate de candidato", links: ["daily_update_firmware_auto_effect_out"],
    x: 625, y: 3520, wires: [["daily_update_firmware_fresh"]],
  },
  {
    id: "daily_update_firmware_dedupe_in", type: "link in", z: TAB, g: firmwareGroup,
    name: "Candidato válido: deduplicar instalação", links: ["daily_update_firmware_manual_effect_out"],
    x: 1140, y: 3420, wires: [["daily_update_firmware_dispatch_rbe"]],
  },
  {
    id: "daily_update_firmware_dedupe_out", type: "link out", z: TAB, g: firmwareGroup,
    name: "Versão nova → gate final", mode: "link", links: ["daily_update_firmware_effect_in"],
    x: 1550, y: 3420, wires: [],
  },
  {
    id: "daily_update_firmware_dispatch_rbe", type: "rbe", z: TAB, g: firmwareGroup,
    name: "Deduplicar entidade e versão", func: "rbe", gap: "", start: "", inout: "out",
    septopics: true, property: "payload.signature", topi: "firmware_dedupe_topic", x: 1340, y: 3420,
    wires: [["daily_update_firmware_dedupe_out"]],
  },
  {
    id: "daily_update_firmware_manual_effect_out", type: "link out", z: TAB, g: firmwareGroup,
    name: "Candidato válido → dedupe", mode: "link", links: ["daily_update_firmware_dedupe_in"], x: 1070, y: 3560, wires: [],
  },
  {
    id: "daily_update_firmware_test_effect_out", type: "link out", z: TAB, g: firmwareGroup,
    name: "Firmware TESTE → inventário canônico", mode: "link", links: ["daily_update_firmware_test_inventory_in"], x: 520, y: 3640, wires: [],
  },
  {
    id: "daily_update_firmware_effect_in", type: "link in", z: TAB, g: firmwareGroup,
    name: "Receber intenção de instalar", links: ["daily_update_firmware_dedupe_out"],
    x: 1095, y: 3520, wires: [["daily_update_firmware_final_test_gate"]],
  },
  {
    id: "daily_update_firmware_queue_test_out", type: "link out", z: TAB, g: firmwareGroup,
    name: "Fila manual TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1190, y: 3300, wires: [],
  },
  {
    id: "daily_update_firmware_final_test_gate", type: "switch", z: TAB, g: firmwareGroup,
    name: "GATE FINAL: produção ou TESTE?", property: "_ha_updates_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 1290, y: 3520, wires: [["daily_update_firmware_test_out"], ["daily_update_firmware_install"]],
  },
  {
    id: "daily_update_firmware_install", type: "api-call-service", z: TAB, g: firmwareGroup,
    name: "EFEITO: update.install do firmware", server: SERVER, version: 7, debugenabled: false,
    action: "update.install", floorId: [], areaId: [], deviceId: [], entityId: [], labelId: [],
    data: '{"entity_id":payload.entity_id}', dataType: "jsonata", mergeContext: "", mustacheAltTags: false,
    outputProperties: [], queue: "none", blockInputOverrides: true, domain: "update", service: "install",
    x: 1480, y: 3580, wires: [["daily_update_firmware_installed"]],
  },
  functionNode("daily_update_firmware_installed", firmwareGroup, "Registrar comando aceito", `node.status({fill:"green",shape:"dot",text:"comando enviado ao HA"}); return null;`, 0, 1460, 3640, []),
  functionNode("daily_update_firmware_invalid", firmwareGroup, "Bloquear coordenador/antigo/inválido", `node.status({fill:"yellow",shape:"ring",text:"firmware não elegível; confira o gate visual"}); return null;`, 0, 870, 3660, []),
  {
    id: "daily_update_firmware_test_out", type: "link out", z: TAB, g: firmwareGroup,
    name: "Firmware TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1510, y: 3500, wires: [],
  },
  {
    id: kiaUpdateGroup, type: "group", z: TAB,
    name: "12. SUBFLUXO HACS Bluelink: alvo exato e promoção segura autorizada",
    style: { label: true, color: "#b58b3f" },
    nodes: [
      "daily_update_kia_architecture", "daily_update_kia_schedule", "daily_update_kia_authorized",
      "daily_update_kia_auto_policy", "daily_update_kia_mode_audit", "daily_update_kia_mode_install",
      "daily_update_kia_test_request", "daily_update_kia_test_request_route_out",
      "daily_update_kia_test_request_route_in", "daily_update_kia_prepare", "daily_update_kia_route_test",
      "daily_update_kia_request_host", "daily_update_kia_request_ack", "daily_update_kia_request_error",
      "daily_update_kia_request_complete", "daily_update_kia_test_out", "daily_update_kia_result_startup",
      "daily_update_kia_result_poll", "daily_update_kia_read_result", "daily_update_kia_read_error",
      "daily_update_kia_read_complete", "daily_update_kia_parse_result", "daily_update_kia_test_result",
      "daily_update_kia_test_result_out", "daily_update_kia_test_result_in", "daily_update_kia_result_test_out",
      "daily_update_kia_codex_request_out", "daily_update_kia_audit_alert_out",
    ],
    x: 44, y: 1059, w: 1402, h: 552,
  },
  {
    id: "daily_update_kia_architecture", type: "comment", z: TAB, g: kiaUpdateGroup,
    name: "Inventário passa a versão exata; janela autorizada promove candidato compatível ou reconciliado pelo Codex",
    info: "A varredura comum executa somente staging. Às 03:00 ou pelo botão PRODUÇÃO, o alvo exato detectado pelo HA segue para o worker Codex, inclusive quando o patch aplica limpo; o host revalida, aplica com backup/rollback, confirma o runtime e então envia main.",
    x: 670, y: 1100, wires: [],
  },
  {
    id: "daily_update_kia_schedule", type: "link in", z: TAB, g: kiaUpdateGroup,
    name: "Update Bluelink detectado", links: ["daily_update_inventory_kia_out"],
    x: 85, y: 1180, wires: [["daily_update_kia_authorized"]],
  },
  {
    id: "daily_update_kia_authorized", type: "switch", z: TAB, g: kiaUpdateGroup,
    name: "Janela de instalação autorizada?", property: "_update_apply_authorized", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 350, y: 1180, wires: [["daily_update_kia_auto_policy"], ["daily_update_kia_mode_audit"]],
  },
  {
    id: "daily_update_kia_auto_policy", type: "switch", z: TAB, g: kiaUpdateGroup,
    name: "PARÂMETRO Kia auto?", property: "update_policy.kia_uvo_auto_apply", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 630, y: 1140, wires: [["daily_update_kia_mode_install"], ["daily_update_kia_mode_audit"]],
  },
  {
    id: "daily_update_kia_mode_audit", type: "change", z: TAB, g: kiaUpdateGroup,
    name: "Modo: somente auditar", rules: [{ t: "set", p: "kia_update_mode", pt: "msg", to: "audit", tot: "str" }],
    action: "", property: "", from: "", to: "", reg: false, x: 870, y: 1220, wires: [["daily_update_kia_prepare"]],
  },
  {
    id: "daily_update_kia_mode_install", type: "change", z: TAB, g: kiaUpdateGroup,
    name: "Modo: promover e instalar", rules: [{ t: "set", p: "kia_update_mode", pt: "msg", to: "install", tot: "str" }],
    action: "", property: "", from: "", to: "", reg: false, x: 870, y: 1140, wires: [["daily_update_kia_prepare"]],
  },
  {
    id: "daily_update_kia_test_request", type: "inject", z: TAB, g: kiaUpdateGroup,
    name: "TESTE: solicitação bloqueada", props: [
      { p: "payload", v: '{"source":"manual_test","latest_version":"v3.13.0","test_mode":true}', vt: "json" },
      { p: "_kia_update_test", v: "true", vt: "bool" },
      { p: "kia_update_mode", v: "install", vt: "str" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 220, y: 1300, wires: [["daily_update_kia_test_request_route_out"]],
  },
  {
    id: "daily_update_kia_test_request_route_out", type: "link out", z: TAB, g: kiaUpdateGroup,
    name: "TESTE Kia → preparação comum", mode: "link", links: ["daily_update_kia_test_request_route_in"],
    x: 480, y: 1300, wires: [],
  },
  {
    id: "daily_update_kia_test_request_route_in", type: "link in", z: TAB, g: kiaUpdateGroup,
    name: "Receber TESTE Kia na preparação", links: ["daily_update_kia_test_request_route_out"],
    x: 820, y: 1280, wires: [["daily_update_kia_prepare"]],
  },
  functionNode("daily_update_kia_prepare", kiaUpdateGroup, "Preparar alvo e modo exatos", prepareKiaUpdateCheck, 1, 1080, 1220, [["daily_update_kia_route_test"]]),
  {
    id: "daily_update_kia_route_test", type: "switch", z: TAB, g: kiaUpdateGroup,
    name: "Produção ou TESTE?", property: "_kia_update_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 1280, y: 1220, wires: [["daily_update_kia_test_out"], ["daily_update_kia_request_host"]],
  },
  {
    id: "daily_update_kia_request_host", type: "exec", z: TAB, g: kiaUpdateGroup,
    command: "/opt/request-host-kia-uvo-update-check.sh", addpay: "payload", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar check ao host",
    x: 1020, y: 1220,
    wires: [["daily_update_kia_request_ack"], ["daily_update_kia_request_error"], ["daily_update_kia_request_complete"]],
  },
  functionNode("daily_update_kia_request_ack", kiaUpdateGroup, "Registrar solicitação Kia", recordKiaUpdateRequest, 0, 1290, 1140, []),
  functionNode("daily_update_kia_request_error", kiaUpdateGroup, "Falha segura da ponte Kia", recordExecError, 0, 1300, 1220, []),
  functionNode("daily_update_kia_request_complete", kiaUpdateGroup, "Código da ponte Kia", recordCompletion, 0, 1280, 1280, []),
  {
    id: "daily_update_kia_test_out", type: "link out", z: TAB, g: kiaUpdateGroup,
    name: "Solicitação Kia TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 885, y: 1180, wires: [],
  },
  {
    id: "daily_update_kia_result_startup", type: "inject", z: TAB, g: kiaUpdateGroup,
    name: "Ler resultado ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "50", topic: "", payload: "", payloadType: "date",
    x: 200, y: 1400, wires: [["daily_update_kia_read_result"]],
  },
  {
    id: "daily_update_kia_result_poll", type: "inject", z: TAB, g: kiaUpdateGroup,
    name: "Resultado a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "",
    once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 200, y: 1460, wires: [["daily_update_kia_read_result"]],
  },
  {
    id: "daily_update_kia_read_result", type: "exec", z: TAB, g: kiaUpdateGroup,
    command: "/opt/read-host-kia-uvo-update-result.sh", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado Kia seguro",
    x: 480, y: 1430,
    wires: [["daily_update_kia_parse_result"], ["daily_update_kia_read_error"], ["daily_update_kia_read_complete"]],
  },
  functionNode("daily_update_kia_read_error", kiaUpdateGroup, "Falha ao ler resultado Kia", recordExecError, 0, 810, 1480, []),
  functionNode("daily_update_kia_read_complete", kiaUpdateGroup, "Código da leitura Kia", recordCompletion, 0, 800, 1540, []),
  functionNode("daily_update_kia_parse_result", kiaUpdateGroup, "Normalizar e rotear instalação autorizada", parseKiaUpdateResult, 3, 830, 1420, [["daily_update_kia_result_test_out"], ["daily_update_kia_codex_request_out"], ["daily_update_kia_audit_alert_out"]]),
  {
    id: "daily_update_kia_audit_alert_out", type: "link out", z: TAB, g: kiaUpdateGroup,
    name: "Falha ou conclusão da auditoria → observador", mode: "link",
    links: ["global_observer_alert_to_dispatch_in"], x: 1163, y: 1561, wires: [],
  },
  {
    id: "daily_update_kia_result_test_out", type: "link out", z: TAB, g: kiaUpdateGroup,
    name: "Resultado Kia TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1095, y: 1430, wires: [],
  },
  {
    id: "daily_update_kia_codex_request_out", type: "link out", z: TAB, g: kiaUpdateGroup,
    name: "Candidato autorizado → worker Codex", mode: "link", links: ["daily_update_kia_codex_request_in"],
    x: 1125, y: 1490, wires: [],
  },
  {
    id: "daily_update_kia_test_result", type: "inject", z: TAB, g: kiaUpdateGroup,
    name: "TESTE: conflito preservado", props: [
      { p: "payload", v: "kia-uvo-update status=conflict request_id=test mode=install installed_version=3.12.0 latest_version=v3.13.0 patch_state=conflict conflicts=1 checked_at=synthetic", vt: "str" },
      { p: "_kia_update_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 220, y: 1570, wires: [["daily_update_kia_test_result_out"]],
  },
  {
    id: "daily_update_kia_test_result_out", type: "link out", z: TAB, g: kiaUpdateGroup,
    name: "Resultado Kia TESTE → parser", mode: "link", links: ["daily_update_kia_test_result_in"],
    x: 505, y: 1570, wires: [],
  },
  {
    id: "daily_update_kia_test_result_in", type: "link in", z: TAB, g: kiaUpdateGroup,
    name: "Receber resultado Kia TESTE", links: ["daily_update_kia_test_result_out"],
    x: 595, y: 1360, wires: [["daily_update_kia_parse_result"]],
  },
  {
    id: kiaCodexGroup, type: "group", z: TAB,
    name: "13. Candidato autorizado: Codex prepara; host aplica, valida e promove",
    style: { label: true, color: "#8f6bb3" },
    nodes: [
      "daily_update_kia_codex_architecture", "daily_update_kia_codex_request_in",
      "daily_update_kia_codex_request", "daily_update_kia_codex_ack",
      "daily_update_kia_codex_error", "daily_update_kia_codex_complete",
      "daily_update_kia_codex_result_startup", "daily_update_kia_codex_result_poll",
      "daily_update_kia_codex_read_result", "daily_update_kia_codex_read_error",
      "daily_update_kia_codex_read_complete", "daily_update_kia_codex_parse_result",
      "daily_update_kia_promotion_result_startup", "daily_update_kia_promotion_result_poll",
      "daily_update_kia_promotion_read_result", "daily_update_kia_promotion_read_error",
      "daily_update_kia_promotion_read_complete", "daily_update_kia_promotion_parse_result",
      "daily_update_kia_codex_test_result", "daily_update_kia_codex_test_result_out",
      "daily_update_kia_codex_test_result_in", "daily_update_kia_codex_result_test_out",
      "daily_update_kia_promotion_test_result", "daily_update_kia_promotion_test_result_out",
      "daily_update_kia_promotion_test_result_in", "daily_update_kia_promotion_result_test_out",
    ],
    x: 64, y: 1679, w: 1252, h: 832,
  },
  {
    id: "daily_update_kia_codex_architecture", type: "comment", z: TAB, g: kiaCodexGroup,
    name: "Codex isolado publica candidata; host valida runtime antes de promover main",
    info: "A candidata do Codex não equivale a uma atualização concluída. O host revalida a candidata, instala pelo HACS, confirma a integração ativa e só então envia main e remove a branch. O Codex não recebe Docker nem token HA. TESTES: reset → Git ocupado → falha → concluído. Eles atravessam o mesmo parser e lifecycle até o dry-run; nunca solicitam instalação. Após runtime validado, worktree ocupada ou main atrasada aguardam reconciliação sem reinstalar nem apagar alterações alheias.",
    x: 660, y: 1720, wires: [],
  },
  {
    id: "daily_update_kia_codex_request_in", type: "link in", z: TAB, g: kiaCodexGroup,
    name: "Receber candidato autorizado", links: ["daily_update_kia_codex_request_out"],
    x: 145, y: 1820, wires: [["daily_update_kia_codex_request"]],
  },
  {
    id: "daily_update_kia_codex_request", type: "exec", z: TAB, g: kiaCodexGroup,
    command: "/opt/request-kia-uvo-codex-merge.sh", addpay: "payload", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Solicitar merge ao Codex",
    x: 500, y: 1820,
    wires: [["daily_update_kia_codex_ack"], ["daily_update_kia_codex_error"], ["daily_update_kia_codex_complete"]],
  },
  functionNode("daily_update_kia_codex_ack", kiaCodexGroup, "Registrar acionamento Codex", recordKiaCodexMergeRequest, 0, 840, 1780, []),
  functionNode("daily_update_kia_codex_error", kiaCodexGroup, "Falha segura da ponte Codex", recordExecError, 0, 850, 1840, []),
  functionNode("daily_update_kia_codex_complete", kiaCodexGroup, "Código da ponte Codex", recordCompletion, 0, 840, 1900, []),
  {
    id: "daily_update_kia_codex_result_startup", type: "inject", z: TAB, g: kiaCodexGroup,
    name: "Ler status Codex ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "65", topic: "", payload: "", payloadType: "date",
    x: 205, y: 1960, wires: [["daily_update_kia_codex_read_result"]],
  },
  {
    id: "daily_update_kia_codex_result_poll", type: "inject", z: TAB, g: kiaCodexGroup,
    name: "Status Codex a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "",
    once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 220, y: 2020, wires: [["daily_update_kia_codex_read_result"]],
  },
  {
    id: "daily_update_kia_codex_read_result", type: "exec", z: TAB, g: kiaCodexGroup,
    command: "/opt/read-kia-uvo-codex-merge-result.sh", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler status final do Codex",
    x: 500, y: 1990,
    wires: [["daily_update_kia_codex_parse_result"], ["daily_update_kia_codex_read_error"], ["daily_update_kia_codex_read_complete"]],
  },
  functionNode("daily_update_kia_codex_read_error", kiaCodexGroup, "Falha ao ler status Codex", recordExecError, 0, 800, 2050, []),
  functionNode("daily_update_kia_codex_read_complete", kiaCodexGroup, "Código da leitura Codex", recordCompletion, 0, 500, 2110, []),
  functionNode("daily_update_kia_codex_parse_result", kiaCodexGroup, "Normalizar falha final do Codex", parseKiaCodexMergeResult, 1, 810, 1990, [["daily_update_kia_codex_result_test_out"]]),
  {
    id: "daily_update_kia_codex_result_test_out", type: "link out", z: TAB, g: kiaCodexGroup,
    name: "Resultado Codex TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1105, y: 1990, wires: [],
  },
  {
    id: "daily_update_kia_codex_test_result", type: "inject", z: TAB, g: kiaCodexGroup,
    name: "TESTE: falha do worker Codex", props: [
      { p: "payload", v: "kia-uvo-codex-merge state=failed target=v3.12.0 updated_at=synthetic", vt: "str" },
      { p: "_kia_codex_merge_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 220, y: 2070, wires: [["daily_update_kia_codex_test_result_out"]],
  },
  {
    id: "daily_update_kia_codex_test_result_out", type: "link out", z: TAB, g: kiaCodexGroup,
    name: "Falha Codex TESTE → parser", mode: "link", links: ["daily_update_kia_codex_test_result_in"],
    x: 500, y: 2070, wires: [],
  },
  {
    id: "daily_update_kia_codex_test_result_in", type: "link in", z: TAB, g: kiaCodexGroup,
    name: "Receber falha Codex TESTE", links: ["daily_update_kia_codex_test_result_out"],
    x: 610, y: 2070, wires: [["daily_update_kia_codex_parse_result"]],
  },
  {
    id: "daily_update_kia_promotion_result_startup", type: "inject", z: TAB, g: kiaCodexGroup,
    name: "Ler promoção segura ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "70", topic: "", payload: "", payloadType: "date",
    x: 215, y: 2170, wires: [["daily_update_kia_promotion_read_result"]],
  },
  {
    id: "daily_update_kia_promotion_result_poll", type: "inject", z: TAB, g: kiaCodexGroup,
    name: "Promoção segura a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "",
    once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 205, y: 2230, wires: [["daily_update_kia_promotion_read_result"]],
  },
  {
    id: "daily_update_kia_promotion_read_result", type: "exec", z: TAB, g: kiaCodexGroup,
    command: "/opt/read-kia-uvo-promotion-result.sh", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler promoção segura",
    x: 500, y: 2200,
    wires: [["daily_update_kia_promotion_parse_result"], ["daily_update_kia_promotion_read_error"], ["daily_update_kia_promotion_read_complete"]],
  },
  functionNode("daily_update_kia_promotion_read_error", kiaCodexGroup, "Falha ao ler promoção segura", recordExecError, 0, 800, 2260, []),
  functionNode("daily_update_kia_promotion_read_complete", kiaCodexGroup, "Código da promoção segura", recordCompletion, 0, 500, 2320, []),
  functionNode("daily_update_kia_promotion_parse_result", kiaCodexGroup, "Confirmar promoção segura", parseKiaPromotionResult, 1, 810, 2200, [["daily_update_kia_promotion_result_test_out"]]),
  {
    id: "daily_update_kia_promotion_result_test_out", type: "link out", z: TAB, g: kiaCodexGroup,
    name: "Promoção TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1110, y: 2200, wires: [],
  },
  {
    id: "daily_update_kia_promotion_test_result", type: "inject", z: TAB, g: kiaCodexGroup,
    name: "TESTE: falha da promoção segura", props: [
      { p: "payload", v: "kia-uvo-promotion state=failed target=v3.12.0 updated_at=synthetic", vt: "str" },
      { p: "_kia_promotion_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
    payload: "", payloadType: "date", x: 215, y: 2410, wires: [["daily_update_kia_promotion_test_result_out"]],
  },
  {
    id: "daily_update_kia_promotion_test_result_out", type: "link out", z: TAB, g: kiaCodexGroup,
    name: "Falha promoção TESTE → parser", mode: "link", links: ["daily_update_kia_promotion_test_result_in"],
    x: 505, y: 2410, wires: [],
  },
  {
    id: "daily_update_kia_promotion_test_result_in", type: "link in", z: TAB, g: kiaCodexGroup,
    name: "Receber lifecycle promoção TESTE", links: ["daily_update_kia_promotion_test_result_out", ...["reset", "pending", "completed"].map((state) => `daily_update_kia_promotion_test_${state}_out`)],
    x: 610, y: 2410, wires: [["daily_update_kia_promotion_parse_result"]],
  },
  {
    id: "daily_update_kia_promotion_tests_group", type: "group", z: TAB,
    name: "13A. TESTE: reset → Git ocupado → falha → concluído (dry-run)",
    style: { label: true, color: "#8f6bb3" },
    nodes: ["reset", "pending", "completed"].flatMap((state) => [`daily_update_kia_promotion_test_${state}`, `daily_update_kia_promotion_test_${state}_out`]),
    x: 1380, y: 5800, w: 680, h: 230,
  },
  ...["reset", "pending", "completed"].flatMap((state, index) => {
    const y = 5860 + index * 60;
    const status = state === "pending" ? "applied_pending_git" : "completed";
    const id = `daily_update_kia_promotion_test_${state}`;
    return [{
      id, type: "inject", z: TAB, g: "daily_update_kia_promotion_tests_group",
      name: { pending: "TESTE: Git ocupado (runtime ativo)", reset: "TESTE: reset promoção", completed: "TESTE: promoção concluída" }[state],
      props: [
        { p: "payload", v: `kia-uvo-promotion state=${status} target=v3.12.0 updated_at=synthetic reason_code=${state === "pending" ? "working_tree_changed" : "none"}`, vt: "str" },
        { p: "_kia_promotion_test", v: "true", vt: "bool" },
        { p: "_kia_promotion_reset", v: String(state === "reset"), vt: "bool" },
      ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "",
      x: 1600, y, wires: [[`${id}_out`]],
    }, {
      id: `${id}_out`, type: "link out", z: TAB, g: "daily_update_kia_promotion_tests_group",
      name: `Promoção TESTE ${state} → lifecycle`, mode: "link",
      links: ["daily_update_kia_promotion_test_result_in"], x: 1980, y, wires: [],
    }];
  }),
  {
    id: dependencyGroup, type: "group", z: TAB,
    name: "14. SUBFLUXO dependências do repositório: audit, política e atualização segura",
    style: { label: true, color: "#6d8f3f" },
    nodes: [
      "daily_update_dependency_architecture", "daily_update_dependency_chain_in",
      "daily_update_dependency_manual", "daily_update_dependency_test_source_in",
      "daily_update_dependency_policy", "daily_update_dependency_source", "daily_update_dependency_dispatch",
      "daily_update_dependency_bound_in", "daily_update_dependency_bound_out",
      "daily_update_dependency_scan", "daily_update_dependency_scan_error",
      "daily_update_dependency_scan_complete", "daily_update_dependency_normalize",
      "daily_update_dependency_summary", "daily_update_dependency_summary_test_out", "daily_update_dependency_candidate_out",
      "daily_update_dependency_candidate_in", "daily_update_dependency_fix_gate",
      "daily_update_dependency_surface_gate", "daily_update_dependency_severity_gate",
      "daily_update_dependency_auto_gate", "daily_update_dependency_dedupe",
      "daily_update_dependency_prepare", "daily_update_dependency_final_gate",
      "daily_update_dependency_test_out", "daily_update_dependency_request",
      "daily_update_dependency_request_ack", "daily_update_dependency_request_error",
      "daily_update_dependency_request_complete", "daily_update_dependency_blocked",
      "daily_update_dependency_blocked_from_fix", "daily_update_dependency_blocked_from_surface",
      "daily_update_dependency_blocked_from_severity", "daily_update_dependency_blocked_from_auto",
      "daily_update_dependency_blocked_in", "daily_update_dependency_blocked_test_out", "daily_update_dependency_result_startup",
      "daily_update_dependency_result_poll", "daily_update_dependency_read_result",
      "daily_update_dependency_read_error", "daily_update_dependency_read_complete",
      "daily_update_dependency_test_result_in", "daily_update_dependency_parse_result",
      "daily_update_dependency_result_test_out", "daily_update_dependency_retry",
      "daily_update_dependency_retry_out", "daily_update_dependency_retry_in",
      "daily_update_dependency_test_reset_in",
      "daily_update_dependency_backup_out",
    ],
    x: 44, y: 5450, w: 2502, h: 722,
  },
  {
    id: "daily_update_dependency_architecture", type: "comment", z: TAB, g: dependencyGroup,
    name: "Raspberry · auditar e adiar",
    info: "A auditoria permanece ativa. Parâmetro auto_apply=false mantém o pedido por pacote em contexto persistente sem executar instalação. Reset TESTE limpa só a simulação.",
    x: 970, y: 5490, wires: [],
  },
  {
    id: "daily_update_dependency_chain_in", type: "link in", z: TAB, g: dependencyGroup,
    name: "Receber sucesso dos containers", links: ["daily_update_dependency_chain_out"],
    x: 85, y: 5570, wires: [["daily_update_dependency_policy"]],
  },
  {
    id: "daily_update_dependency_manual", type: "inject", z: TAB, g: dependencyGroup,
    name: "Verificar dependências agora", props: [{ p: "payload" },{p:"_repository_dependency_manual",v:"true",vt:"bool"}], repeat: "", crontab: "",
    once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 220, y: 5630, wires: [["daily_update_dependency_policy"]],
  },
  {
    id: "daily_update_dependency_test_source_in", type: "link in", z: TAB, g: dependencyGroup,
    name: "Receber audit TESTE", links: ["daily_update_dependency_test_source_out"],
    x: 85, y: 5690, wires: [["daily_update_dependency_policy"]],
  },
  {
    id: "daily_update_dependency_policy", type: "change", z: TAB, g: dependencyGroup,
    name: "npm · só auditoria no Pi", rules: [{ t: "set", p: "dependency_policy", pt: "msg", to: '{"version":1,"managed_surface":"override","same_major_only":true,"auto_apply":false,"severities":["low","moderate","high","critical"]}', tot: "json" }],
    action: "", property: "", from: "", to: "", reg: false, x: 500, y: 5600,
    wires: [["daily_update_dependency_source"]],
  },
  {
    id: "daily_update_dependency_source", type: "switch", z: TAB, g: dependencyGroup,
    name: "Audit real ou TESTE?", property: "_repository_dependency_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 780, y: 5600, wires: [["daily_update_dependency_normalize"], ["daily_update_dependency_dispatch"]],
  },
  {
    id:"daily_update_dependency_bound_out",type:"link out",z:TAB,g:dependencyGroup,
    name:"Selar auditoria automática",mode:"link",links:["daily_update_bound_queue_in"],x:940,y:5575,wires:[],
  },
  {
    id:"daily_update_dependency_bound_in",type:"link in",z:TAB,g:dependencyGroup,
    name:"Auditoria selada",links:["daily_update_bound_queue_npm_out"],x:780,y:5480,wires:[["daily_update_dependency_dispatch"]],
  },
  functionNode("daily_update_dependency_dispatch",dependencyGroup,"Conferir prazo da auditoria",finalizeRepositoryAudit,3,
    980,6880,[["daily_update_dependency_scan"],["daily_update_dependency_normalize"],["daily_update_dependency_bound_out"]]),
  {
    id: "daily_update_dependency_scan", type: "exec", z: TAB, g: dependencyGroup,
    command: "node /data/tools/scan-repository-dependency-audit.mjs", addpay: "", append: "", useSpawn: "false",
    timer: "90", winHide: false, oldrc: false, name: "Produzir npm audit sanitizado", x: 1060, y: 5590,
    wires: [["daily_update_dependency_normalize"], ["daily_update_dependency_scan_error"], ["daily_update_dependency_scan_complete"]],
  },
  functionNode("daily_update_dependency_scan_error", dependencyGroup, "Falha do produtor audit", recordExecError, 0, 1350, 5500, []),
  functionNode("daily_update_dependency_scan_complete", dependencyGroup, "Código do npm audit", `const code=Number(msg.payload?.code ?? msg.payload ?? -1); if (![0,1].includes(code)) node.status({fill:"red",shape:"ring",text:"audit código "+code}); return null;`, 0, 1350, 5610, []),
  functionNode("daily_update_dependency_normalize", dependencyGroup, "Normalizar contrato do audit", normalizeRepositoryDependencyAudit, 3, 1250, 5690, [["daily_update_dependency_candidate_out"], ["daily_update_dependency_summary"],["daily_update_dependency_bound_out"]]),
  functionNode("daily_update_dependency_summary", dependencyGroup, "Registrar inventário npm", `const summary=msg.payload;
if (!summary.test_mode && !msg._daily_update_test && !msg._repository_dependency_test) {
    if (summary.parent && flow.get("daily_receipt_codex_cli_v1","persistent")?.id!==summary.parent) return null;
    const key="daily_dependency_scan_v1", prior=flow.get(key,"persistent");
    const at=summary.observed_at===null && summary.parent ? null : summary.observed_at??Date.now();
    if (summary.status==="incomplete") {
        if (!summary.parent || !Number.isSafeInteger(summary.finished)) return null;
        if (prior?.parent===summary.parent ? prior.status!=="scanned" : !(prior?.observed_at>summary.finished)) {
            flow.set(key,{status:"incomplete",parent:summary.parent,reason:summary.reason,observed_at:at},"persistent");
        }
        node.status({fill:"yellow",shape:"ring",text:"auditoria inconclusiva"});
        return null;
    }
    if (Number.isSafeInteger(summary.candidate_count)) {
        const known=flow.get("daily_bound_npm_result_v1","persistent");
        if (summary.parent && known?.parent===summary.parent && known.projected) return null;
        if (!prior?.observed_at || at!==null && at>=prior.observed_at || prior.parent===summary.parent) {
            flow.set(key,{status:"scanned",parent:summary.parent,count:summary.candidate_count,observed_at:at},"persistent");
        }
        if (summary.parent) flow.set("daily_bound_npm_result_v1",
            {parent:summary.parent,deadline:summary.deadline,at,projected:true},"persistent");
    }
}
node.status({fill:summary.candidate_count?"yellow":"green",shape:"dot",text:summary.candidate_count+" candidato(s)"}); return summary.test_mode ? msg : null;`, 1, 1540, 5550, [["daily_update_dependency_summary_test_out"]]),
  {
    id: "daily_update_dependency_summary_test_out", type: "link out", z: TAB, g: dependencyGroup,
    name: "Resumo TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1810, y: 5550, wires: [],
  },
  {
    id: "daily_update_dependency_candidate_out", type: "link out", z: TAB, g: dependencyGroup,
    name: "Candidatos → política", mode: "link", links: ["daily_update_dependency_candidate_in"], x: 1510, y: 5690, wires: [],
  },
  {
    id: "daily_update_dependency_candidate_in", type: "link in", z: TAB, g: dependencyGroup,
    name: "Receber candidatos", links: ["daily_update_dependency_candidate_out"], x: 85, y: 5790,
    wires: [["daily_update_dependency_fix_gate"]],
  },
  {
    id: "daily_update_dependency_fix_gate", type: "switch", z: TAB, g: dependencyGroup,
    name: "Correção disponível?", property: "payload.fix_available", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 220, y: 5790, wires: [["daily_update_dependency_surface_gate"], ["daily_update_dependency_blocked_from_fix"]],
  },
  {
    id: "daily_update_dependency_surface_gate", type: "switch", z: TAB, g: dependencyGroup,
    name: "É override gerenciado?", property: "payload.managed_surface", propertyType: "msg",
    rules: [{ t: "eq", v: "override", vt: "str" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 480, y: 5790, wires: [["daily_update_dependency_severity_gate"], ["daily_update_dependency_blocked_from_surface"]],
  },
  {
    id: "daily_update_dependency_severity_gate", type: "switch", z: TAB, g: dependencyGroup,
    name: "Severidade reconhecida?", property: "payload.severity", propertyType: "msg",
    rules: [{ t: "regex", v: "^(low|moderate|high|critical)$", vt: "str", case: false }, { t: "else" }],
    checkall: "true", repair: false, outputs: 2, x: 760, y: 5790,
    wires: [["daily_update_dependency_auto_gate"], ["daily_update_dependency_blocked_from_severity"]],
  },
  {
    id: "daily_update_dependency_auto_gate", type: "switch", z: TAB, g: dependencyGroup,
    name: "Instalar ou adiar?", property: "dependency_policy.auto_apply", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 1040, y: 5790, wires: [["daily_update_dependency_dedupe"], ["daily_update_dependency_blocked_from_auto"]],
  },
  {
    id: "daily_update_dependency_dedupe", type: "rbe", z: TAB, g: dependencyGroup,
    name: "Deduplicar candidato", func: "rbe", gap: "", start: "", inout: "out", septopics: false,
    property: "payload.signature", topi: "topic", x: 1290, y: 5790,
    wires: [["daily_update_dependency_prepare"]],
  },
  functionNode("daily_update_dependency_prepare", dependencyGroup, "Preparar pacote", prepareRepositoryDependencyRequest, 1, 1510, 5790, [["daily_update_dependency_final_gate"]]),
  {
    id: "daily_update_dependency_final_gate", type: "switch", z: TAB, g: dependencyGroup,
    name: "GATE FINAL: produção ou TESTE?", property: "_repository_dependency_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 1770, y: 5790, wires: [["daily_update_dependency_test_out"], ["daily_update_dependency_request"]],
  },
  {
    id: "daily_update_dependency_test_out", type: "link out", z: TAB, g: dependencyGroup,
    name: "Atualização TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 2055, y: 5750, wires: [],
  },
  {
    id: "daily_update_dependency_request", type: "exec", z: TAB, g: dependencyGroup,
    command: "/opt/request-host-repository-dependency-update.sh", addpay: "payload", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Solicitar atualização ao host", x: 2040, y: 5830,
    wires: [["daily_update_dependency_request_ack"], ["daily_update_dependency_request_error"], ["daily_update_dependency_request_complete"]],
  },
  functionNode("daily_update_dependency_request_ack", dependencyGroup, "Registrar solicitação npm", recordRepositoryDependencyRequest, 0, 2360, 5790, []),
  functionNode("daily_update_dependency_request_error", dependencyGroup, "Falha segura da ponte npm", recordExecError, 0, 2360, 5850, []),
  functionNode("daily_update_dependency_request_complete", dependencyGroup, "Código da ponte npm", recordCompletion, 0, 2360, 5910, []),
  {
    id: "daily_update_dependency_blocked_from_fix", type: "link out", z: TAB, g: dependencyGroup,
    name: "Sem correção → bloqueio", mode: "link", links: ["daily_update_dependency_blocked_in"], x: 390, y: 5850, wires: [],
  },
  {
    id: "daily_update_dependency_blocked_from_surface", type: "link out", z: TAB, g: dependencyGroup,
    name: "Fora do override → bloqueio", mode: "link", links: ["daily_update_dependency_blocked_in"], x: 660, y: 5850, wires: [],
  },
  {
    id: "daily_update_dependency_blocked_from_severity", type: "link out", z: TAB, g: dependencyGroup,
    name: "Severidade inválida → bloqueio", mode: "link", links: ["daily_update_dependency_blocked_in"], x: 930, y: 5850, wires: [],
  },
  {
    id: "daily_update_dependency_blocked_from_auto", type: "link out", z: TAB, g: dependencyGroup,
    name: "Auto desligado → bloqueio", mode: "link", links: ["daily_update_dependency_blocked_in"], x: 1190, y: 5850, wires: [],
  },
  {
    id: "daily_update_dependency_blocked_in", type: "link in", z: TAB, g: dependencyGroup,
    name: "Receber bloqueio da política", links: [
      "daily_update_dependency_blocked_from_fix", "daily_update_dependency_blocked_from_surface",
      "daily_update_dependency_blocked_from_severity", "daily_update_dependency_blocked_from_auto",
    ], x: 850, y: 5910, wires: [["daily_update_dependency_blocked"]],
  },
  functionNode("daily_update_dependency_blocked", dependencyGroup, "Reter por pacote · sem retry", recordRepositoryDependencyBlocked, 1, 1080, 5910, [["daily_update_dependency_blocked_test_out"]]),
  {
    id: "daily_update_dependency_blocked_test_out", type: "link out", z: TAB, g: dependencyGroup,
    name: "Bloqueio TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1295, y: 5870, wires: [],
  },
  {
    id: "daily_update_dependency_result_startup", type: "inject", z: TAB, g: dependencyGroup,
    name: "Ler resultado ao subir", props: [{ p: "payload" }], repeat: "", crontab: "", once: true, onceDelay: "45",
    topic: "", payload: "", payloadType: "date", x: 210, y: 5990, wires: [["daily_update_dependency_read_result"]],
  },
  {
    id: "daily_update_dependency_result_poll", type: "inject", z: TAB, g: dependencyGroup,
    name: "Resultado a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "", once: false, onceDelay: 0.1,
    topic: "", payload: "", payloadType: "date", x: 220, y: 6050, wires: [["daily_update_dependency_read_result"]],
  },
  {
    id: "daily_update_dependency_read_result", type: "exec", z: TAB, g: dependencyGroup,
    command: "/opt/read-host-repository-dependency-update-result.sh", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado npm seguro", x: 510, y: 6020,
    wires: [["daily_update_dependency_parse_result"], ["daily_update_dependency_read_error"], ["daily_update_dependency_read_complete"]],
  },
  functionNode("daily_update_dependency_read_error", dependencyGroup, "Falha ao ler resultado npm", recordExecError, 0, 750, 6100, []),
  functionNode("daily_update_dependency_read_complete", dependencyGroup, "Código da leitura npm", recordCompletion, 0, 970, 6100, []),
  {
    id: "daily_update_dependency_test_result_in", type: "link in", z: TAB, g: dependencyGroup,
    name: "Receber resultado npm TESTE", links: ["daily_update_dependency_test_result_out"],
    x: 820, y: 5940, wires: [["daily_update_dependency_parse_result"]],
  },
  functionNode("daily_update_dependency_parse_result", dependencyGroup, "Normalizar resultado npm", parseRepositoryDependencyResult, 3, 1000, 6020, [["daily_update_dependency_result_test_out"], ["daily_update_dependency_backup_out"], ["daily_update_dependency_retry"]]),
  {
    id: "daily_update_dependency_result_test_out", type: "link out", z: TAB, g: dependencyGroup,
    name: "Resultado npm TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"], x: 1260, y: 5980, wires: [],
  },
  {
    id: "daily_update_dependency_retry", type: "delay", z: TAB, g: dependencyGroup,
    name: "Reconsultar após deferimento", pauseType: "delay", timeout: "75", timeoutUnits: "seconds",
    rate: "1", nbRateUnits: "1", rateUnits: "second", randomFirst: "1", randomLast: "5", randomUnits: "seconds",
    drop: false, allowrate: false, outputs: 1, x: 1320, y: 6070, wires: [["daily_update_dependency_retry_out"]],
  },
  {
    id: "daily_update_dependency_retry_out", type: "link out", z: TAB, g: dependencyGroup,
    name: "Retry → releitura", mode: "link", links: ["daily_update_dependency_retry_in"], x: 1530, y: 6070, wires: [],
  },
  {
    id: "daily_update_dependency_retry_in", type: "link in", z: TAB, g: dependencyGroup,
    name: "Receber retry", links: ["daily_update_dependency_retry_out"], x: 305, y: 6140,
    wires: [["daily_update_dependency_read_result"]],
  },
  {
    id: "daily_update_dependency_test_reset_in", type: "link in", z: TAB, g: dependencyGroup,
    name: "Receber reset TESTE", links: ["daily_update_dependency_test_reset_out"], x: 1130, y: 5730,
    wires: [["daily_update_dependency_blocked"]],
  },
  {
    id: "daily_update_dependency_backup_out", type: "link out", z: TAB, g: dependencyGroup,
    name: "Atualização concluída → backup Git", mode: "link", links: ["git_backup_request_in"], x: 1420, y: 5980, wires: [],
  },
  {
    id: dependencyTestGroup, type: "group", z: TAB,
    name: "15. TESTES da atualização de dependências: caminho completo sem npm, restart ou push",
    style: { label: true, color: "#7d6ba8" },
    nodes: [
      "daily_update_dependency_test_instructions", "daily_update_dependency_test_reset",
      "daily_update_dependency_test_reset_out",
      "daily_update_dependency_test_safe", "daily_update_dependency_test_blocked",
      "daily_update_dependency_test_source_out", "daily_update_dependency_test_result",
      "daily_update_dependency_test_result_out",
    ],
    x: 44, y: 6210, w: 1392, h: 302,
  },
  {
    id: "daily_update_dependency_test_instructions", type: "comment", z: TAB, g: dependencyTestGroup,
    name: "TESTE · reset → candidato retido → resultado simulado",
    info: "Os candidatos sintéticos atravessam normalização, política, dedupe e gate final. Nenhum npm install, restart ou push é executado.",
    x: 670, y: 6250, wires: [],
  },
  {
    id: "daily_update_dependency_test_reset", type: "inject", z: TAB, g: dependencyTestGroup,
    name: "TESTE 1: reset do dedupe", props: [{ p: "reset", v: "true", vt: "bool" },{p:"_repository_dependency_test",v:"true",vt:"bool"}], repeat: "", crontab: "",
    once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date", x: 220, y: 6330,
    wires: [["daily_update_dependency_test_reset_out"]],
  },
  {
    id: "daily_update_dependency_test_reset_out", type: "link out", z: TAB, g: dependencyTestGroup,
    name: "Reset TESTE → dedupe", mode: "link", links: ["daily_update_dependency_test_reset_in"], x: 490, y: 6330, wires: [],
  },
  {
    id: "daily_update_dependency_test_safe", type: "inject", z: TAB, g: dependencyTestGroup,
    name: "TESTE 2A: override elegível", props: [
      { p: "payload", v: '{"version":1,"status":"ok","candidates":[{"package":"joi","severity":"low","current_version":"17.13.4","declared_version":"17.13.4","managed_surface":"override","fix_available":true,"signature":"joi:test:eligible"}]}', vt: "json" },
      { p: "_repository_dependency_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 230, y: 6390, wires: [["daily_update_dependency_test_source_out"]],
  },
  {
    id: "daily_update_dependency_test_blocked", type: "inject", z: TAB, g: dependencyTestGroup,
    name: "TESTE 2B: transitive bloqueado", props: [
      { p: "payload", v: '{"version":1,"status":"ok","candidates":[{"package":"indireta","severity":"high","current_version":"1.0.0","declared_version":null,"managed_surface":"transitive","fix_available":true,"signature":"indireta:test:blocked"}]}', vt: "json" },
      { p: "_repository_dependency_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 240, y: 6450, wires: [["daily_update_dependency_test_source_out"]],
  },
  {
    id: "daily_update_dependency_test_source_out", type: "link out", z: TAB, g: dependencyTestGroup,
    name: "Audit TESTE → subfluxo", mode: "link", links: ["daily_update_dependency_test_source_in"], x: 540, y: 6420, wires: [],
  },
  {
    id: "daily_update_dependency_test_result", type: "inject", z: TAB, g: dependencyTestGroup,
    name: "TESTE 3: resultado concluído", props: [
      { p: "payload", v: "repository-dependency-update package=joi status=success request_id=test from=17.13.4 to=17.13.6", vt: "str" },
      { p: "_repository_dependency_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 850, y: 6390, wires: [["daily_update_dependency_test_result_out"]],
  },
  {
    id: "daily_update_dependency_test_result_out", type: "link out", z: TAB, g: dependencyTestGroup,
    name: "Resultado TESTE → parser", mode: "link", links: ["daily_update_dependency_test_result_in"], x: 1150, y: 6390, wires: [],
  },
  {
    id: offsiteBackupGroup, type: "group", z: TAB,
    name: "0. BACKUP EXTERNO: capturar, proteger, verificar e só então liberar updates",
    style: { label: true, color: "#7b61a8" },
    nodes: [
      "daily_update_offsite_architecture", "daily_update_offsite_git_in", "daily_update_offsite_test_request",
      "daily_update_offsite_prepare", "daily_update_offsite_route_test", "daily_update_offsite_request_host",
      "daily_update_offsite_request_ack", "daily_update_offsite_request_error", "daily_update_offsite_request_complete",
      "daily_update_offsite_request_test_out", "daily_update_offsite_result_startup", "daily_update_offsite_result_poll",
      "daily_update_offsite_read_result", "daily_update_offsite_read_error", "daily_update_offsite_read_complete",
      "daily_update_offsite_parse_result", "daily_update_offsite_result_test_out", "daily_update_offsite_success_out", "daily_update_offsite_release", "daily_update_offsite_copy_done",
      "daily_update_offsite_test_success", "daily_update_offsite_test_failure", "daily_update_offsite_test_deferred",
    ],
    x: 104, y: 8520, w: 1392, h: 542,
  },
  {
    id: "daily_update_offsite_architecture", type: "comment", z: TAB, g: offsiteBackupGroup,
    name: "Backup Git → snapshot consistente → OneDrive protegido → updates",
    info: "Git adiado permite apenas cópia. Só o ciclo normal com aceite explícito, código zero e recibo correspondente libera atualizações. O worker do host confirma os componentes da política (13, ou 14 com o arquivo de fluxos), checksums, proteção, presença remota e mqtt_coordination. Sem observador instalado, o estado é not_installed. Com ele instalado, o plano Root fixo e limitado para MQTT → drena ACKs → para Node-RED → captura → retoma Node-RED → confirma checkpoint novo → retoma MQTT → confirma a nova origem, sem depender do Node-RED durante sua parada. Somente verified ou not_installed liberam updates; estado ausente, falha ou adiamento bloqueiam. O perfil Root precisa preservar o orçamento de indisponibilidade aprovado. TESTE 0A solicita; depois use sucesso ou falha e confira o terminal dry-run compartilhado. Nenhum teste aciona serviços residenciais.",
    x: 690, y: 8560, wires: [],
  },
  {
    id: "daily_update_offsite_git_in", type: "link in", z: TAB, g: offsiteBackupGroup,
    name: "Git normal ou só cópia", links: ["git_backup_daily_update_out","git_backup_copy_out"],
    x: 145, y: 8640, wires: [["daily_update_offsite_prepare"]],
  },
  {
    id: "daily_update_offsite_test_request", type: "inject", z: TAB, g: offsiteBackupGroup,
    name: "TESTE 0A: solicitar backup", props: [
      { p: "payload", v: '{"event":"git_backup_completed","status":"success","test_mode":true}', vt: "json" },
      { p: "_offsite_backup_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 220, y: 8760, wires: [["daily_update_offsite_prepare"]],
  },
  functionNode("daily_update_offsite_prepare", offsiteBackupGroup, "Reservar normal ou só cópia", prepareOffsiteBackupRequest, 1, 450, 8670, [["daily_update_offsite_route_test"]]),
  {
    id: "daily_update_offsite_route_test", type: "switch", z: TAB, g: offsiteBackupGroup,
    name: "Backup externo: produção ou TESTE?", property: "_offsite_backup_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: 750, y: 8670, wires: [["daily_update_offsite_request_test_out"], ["daily_update_offsite_request_host"]],
  },
  {
    id: "daily_update_offsite_request_host", type: "exec", z: TAB, g: offsiteBackupGroup,
    command: "/opt/request-host-update-stage.sh offsite-backup", addpay: "", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar backup ao host",
    x: 1040, y: 8700,
    wires: [["daily_update_offsite_request_ack"], ["daily_update_offsite_request_error"], ["daily_update_offsite_request_complete"]],
  },
  functionNode("daily_update_offsite_request_ack", offsiteBackupGroup, "Exigir aceite e guardar ID", offsiteAck, 0, 1320, 8620, []),
  functionNode("daily_update_offsite_request_error", offsiteBackupGroup, "Falha segura da ponte", offsiteError, 0, 1320, 8680, []),
  functionNode("daily_update_offsite_request_complete", offsiteBackupGroup, "Confirmar retorno da ponte", offsiteCompletion, 0, 1320, 8740, []),
  {
    id: "daily_update_offsite_request_test_out", type: "link out", z: TAB, g: offsiteBackupGroup,
    name: "Pedido TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1035, y: 8620, wires: [],
  },
  {
    id: "daily_update_offsite_result_startup", type: "inject", z: TAB, g: offsiteBackupGroup,
    name: "Ler resultado ao subir", props: [{ p: "payload" }], repeat: "", crontab: "",
    once: true, onceDelay: "30", topic: "", payload: "", payloadType: "date",
    x: 200, y: 8820, wires: [["daily_update_offsite_read_result"]],
  },
  {
    id: "daily_update_offsite_result_poll", type: "inject", z: TAB, g: offsiteBackupGroup,
    name: "Resultado a cada 1 min", props: [{ p: "payload" }], repeat: "60", crontab: "",
    once: false, onceDelay: "0.1", topic: "", payload: "", payloadType: "date",
    x: 210, y: 8880, wires: [["daily_update_offsite_read_result"]],
  },
  {
    id: "daily_update_offsite_read_result", type: "exec", z: TAB, g: offsiteBackupGroup,
    command: "/opt/read-host-update-stage-result.sh offsite-backup", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado sanitizado",
    x: 500, y: 8850,
    wires: [["daily_update_offsite_parse_result"], ["daily_update_offsite_read_error"], ["daily_update_offsite_read_complete"]],
  },
  functionNode("daily_update_offsite_read_error", offsiteBackupGroup, "Falha ao ler resultado", recordExecError, 0, 790, 8790, []),
  functionNode("daily_update_offsite_read_complete", offsiteBackupGroup, "Código da leitura", recordCompletion, 0, 790, 8910, []),
  functionNode("daily_update_offsite_parse_result", offsiteBackupGroup, "Conferir Git, aceite e recibo", parseOffsiteBackupResult, 2, 850, 8850, [["daily_update_offsite_result_test_out"], ["daily_update_offsite_release"]]),
  {id:"daily_update_offsite_release",type:"switch",z:TAB,g:offsiteBackupGroup,name:"Git normal e IDs válidos?",
   property:"offsite_release",propertyType:"msg",rules:[{t:"true"},{t:"false"}],checkall:"true",repair:false,outputs:2,
   x:1140,y:8880,wires:[["daily_update_offsite_success_out"],["daily_update_offsite_copy_done"]]},
  functionNode("daily_update_offsite_copy_done",offsiteBackupGroup,"Só cópia · Git adiado",
    'node.status({fill:"yellow",shape:"dot",text:"Cópia verificada · sem updates"}); return null;',0,1370,8950,[]),
  {
    id: "daily_update_offsite_result_test_out", type: "link out", z: TAB, g: offsiteBackupGroup,
    name: "Resultado TESTE → dry-run", mode: "link", links: ["daily_update_dry_run_in"],
    x: 1135, y: 8820, wires: [],
  },
  {
    id: "daily_update_offsite_success_out", type: "link out", z: TAB, g: offsiteBackupGroup,
    name: "Backup externo verificado → DietPi", mode: "link", links: ["daily_update_after_backup_in"],
    x: 1390, y: 8880, wires: [],
  },
  {
    id: "daily_update_offsite_test_success", type: "inject", z: TAB, g: offsiteBackupGroup,
    name: "TESTE 0B: sucesso verificável", props: [
      { p: "payload", v: "host-update stage=offsite-backup status=success request_id=20000101T040100Z-2 started_at=2000-01-01T04:01:00Z finished_at=2000-01-01T04:01:05Z git_request=20000101T040000Z-1 git_status=success stage_exit=0 components=13 recorder_included=true capture_verified=true remote_verified=true protected=true reason=completed mqtt_coordination=verified readiness=ok mode=production", vt: "str" },
      { p: "_offsite_backup_test", v: "true", vt: "bool" },
      { p: "rc", v: '{"code":0}', vt: "json" },
      { p: "offsite_receipt_fixture", v: JSON.stringify({
        now: Date.parse("2000-01-01T04:01:06Z"),
        intent: {
          day:"2000-01-01",slot:Date.parse("2000-01-01T04:00:00Z"),at:Date.parse("2000-01-01T04:00:59Z"),
          id:"20000101T040100Z-2",git:"20000101T040000Z-1",mode:"normal",phase:"accepted",rc:true,used:false,
        },
      }), vt: "json" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 230, y: 8970, wires: [["daily_update_offsite_parse_result"]],
  },
  {
    id: "daily_update_offsite_test_failure", type: "inject", z: TAB, g: offsiteBackupGroup,
    name: "TESTE 0C: falha bloqueia", props: [
      { p: "payload", v: "offsite-backup status=failed request_id=test-failed components=13 recorder_included=true capture_verified=true remote_verified=false protected=true mqtt_coordination=failed", vt: "str" },
      { p: "_offsite_backup_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 500, y: 8970, wires: [["daily_update_offsite_parse_result"]],
  },
  {
    id: "daily_update_offsite_test_deferred", type: "inject", z: TAB, g: offsiteBackupGroup,
    name: "TESTE 0D: sem janela", props: [
      { p: "payload", v: "offsite-backup status=deferred request_id=test-deferred components=0 capture_verified=false remote_verified=false protected=false", vt: "str" },
      { p: "_offsite_backup_test", v: "true", vt: "bool" },
    ], repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 760, y: 8970, wires: [["daily_update_offsite_parse_result"]],
  },
];

// Keep the original approved groups intact while opening space for the four
// host stages and for the centralized update.* inventory.
const verticalShifts = new Map([
  [testGroup, 1520],
  [inventoryGroup, 620],
  [hacsGroup, 820],
  [unknownGroup, 820],
  [alexaGroup, 620],
  [firmwareGroup, 1440],
  [kiaUpdateGroup, 4120],
  [kiaCodexGroup, 4120],
  [dependencyGroup, 1220],
  [dependencyTestGroup, 1220],
]);
const inventoryDecisionIds = new Set([
  "daily_update_inventory_test_snapshot_out", "daily_update_inventory_snapshot_in",
  "daily_update_inventory_normalize", "daily_update_inventory_state", "daily_update_inventory_classify",
  "daily_update_inventory_record", "daily_update_inventory_unavailable", "daily_update_inventory_current",
  "daily_update_inventory_summary_test_out", "daily_update_inventory_nonpending_test_out",
  "daily_update_inventory_kia_out", "daily_update_inventory_firmware_out", "daily_update_inventory_core_out",
  "daily_update_inventory_alexa_out", "daily_update_inventory_hacs_out", "daily_update_inventory_unknown_out",
]);
for (const node of nodes) {
  const shift = (verticalShifts.get(node.id) ?? verticalShifts.get(node.g) ?? 0) +
    (inventoryDecisionIds.has(node.id) ? 180 : 0);
  if (shift && Number.isFinite(node.y)) node.y += shift;
}

// Preserve the manually approved canvas placement after the repository-wide
// 64 px left-margin normalization shifted this tab as a single unit.
for (const node of nodes) {
  if (node.z === TAB && Number.isFinite(node.x)) node.x += 20;
}

installCoordinatorFirmwareFlow(nodes, flows);
installVpnKeyExpiryFlow(nodes, flows);
installEvaExposureFlow(nodes);
installCodexModelsFlow(nodes);
installTailscaleUpdateFlow(nodes);
installVaultUpdateFlow(nodes);
// Keep the authorization at each handoff on the canvas. The exec node in
// non-spawn mode supplies rc on stdout. Neither stdout alone nor a coalesced
// request proves this flow owns the operation.
const handoffs = [
  ["offsite", "offsite-backup", "offsite_success_out", "after_backup_in", "Cópia externa → DietPi e pacotes do host"],
  ["dietpi", "dietpi", "core_request_out", "core_request_in", "DietPi → Home Assistant Core"],
  ["core", "home-assistant-core", "containers_request_out", "containers_request_in", "Core → imagens Docker elegíveis, inclusive Portainer"],
  ["containers", "containers", "codex_cli_request_out", "codex_cli_request_in", "Contêineres → Codex CLI"],
  ["codex_cli", "codex-cli", "dependency_chain_out", "dependency_chain_in", "Codex CLI → auditoria npm, sem instalação local"],
];
const dailyNode = (suffix) => nodes.find(n => n.id === "daily_update_" + suffix);
for (const [i, [slug, stage, from, to, label]] of handoffs.entries()) {
  const prefix = slug === "dietpi" ? "" : slug + "_";
  const base = "daily_update_check_" + slug + "_";
  const successor = {core:"containers",containers:"codex_cli",codex_cli:"npm"}[slug];
  const key = slug === "offsite" ? "offsite_intent_v2" : "daily_receipt_" + slug + "_v1";
  const group = base + "group";
  const top = 15240 + i * 320;
  const members = [];
  const add = (id, type, name, x, y, options) => {
    members.push(base + id);
    nodes.push({ id: base + id, type, z:TAB, g:group, name, x, y:top+y, ...options });
  };
  const fn = (id, name, x, y, code, targets) => {
    members.push(base + id);
    nodes.push(functionNode(base + id, group, name, code, 1, x, top+y, [targets]));
  };
  const source = dailyNode(from), target = dailyNode(to);
  source.links = [base + "in"];
  target.links = [base + "out"];
  dailyNode("dry_run_in").links.push(base + "dry");
  const ack = dailyNode(prefix + "request_ack");
  if (slug === "dietpi") ack.func = dietpiAck;
  else if (slug === "core") ack.func = coreAck;
  else if (boundStages[stage]) ack.func = boundAck(stage);
  add("in","link in","Recibo de " + stage,260,80,{links:[source.id],wires:[[base+"check"]]});
  fn("check","Conferir ID, hora e saída",600,80,String.raw`const test = msg._daily_update_test === true;
const store = test ? "memoryOnly" : "persistent";
${successor ? 'const suffix = test ? "__test" : "";\n' : ""}const key = "${key}" + ${successor ? "suffix" : '(test ? "__test" : "")'};
${successor ? 'const fixture=test && msg.bound_handoff_test===true;\n' : ""}${slug === "offsite" ? 'const fixture = test && msg._offsite_backup_test === true ? msg.offsite_receipt_fixture : undefined;\n' : ""}const ack = ${slug === "offsite" ? "fixture ? fixture.intent : " : ""}flow.get(key,store);
const raw = String(msg.stage_line ?? "").trim();
delete msg.stage_line;
const fields = Object.create(null);
let exact = raw.startsWith("host-update ") && raw.length <= ${slug === "dietpi" || successor ? 700 : 1024} && !/[\r\n]/.test(raw);
${successor ? `for (const item of raw.split(" ").slice(1)) {
${slug === "codex_cli" ? '    if (item === "codex-cli-update") continue;\n' : ""}    const pair = /^([a-z_][a-z_0-9]*)=([^ ]+)$/.exec(item);
` : `for (const token of raw.split(" ").slice(1)) {
    if (token === "codex-cli-update" && "${stage}" === "codex-cli") continue;
    const pair = /^([a-z_][a-z_0-9]*)=([^ ]+)$/.exec(token);
`}    if (!pair) { exact=false; break; }
    const [,k,v] = pair;
    if (k in fields && !(fields[k] === v && (k === "stage" || (k === "status" && "${stage}" === "codex-cli")))) exact=false;
    fields[k]=v;
}
const start = Date.parse(fields.started_at), end = Date.parse(fields.finished_at);
const now = ${slug === "offsite" ? "fixture ? fixture.now : " : slug === "dietpi" ? "test && msg.dietpi_handoff_test ? msg.dietpi_handoff_now : " : successor ? "fixture ? msg.bound_handoff_now : " : ""}Date.now();
const bound = exact && msg.rc?.code === 0 && !msg.rc.signal && fields.mode === "production" &&
    fields.stage === "${stage}" && ${slug === "offsite" ? "(test ? ack?.used === false : true) && ack?.id" : slug === "dietpi" || successor ? "ack?.id" : "ack?.used === false && ack.id"} === fields.request_id &&
    /^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(fields.request_id) &&
    start >= ack.at-999 && start <= end && end <= now && ${successor ? `(test && !fixture || ack.bound===true &&
        start<${nightlyCutoff("ack.at")} && now<${nightlyCutoff("ack.at")}${slug === "codex_cli" ? "+75600000" : ""})` :
        "new Date(ack.at).toDateString() === new Date(now).toDateString()"};
const success = fields.status === "success" && fields.stage_exit === "0" && !("exit_code" in fields);
const gate = fields.stage === "home-assistant-core" && fields.status === "failed" &&
    /^[1-9][0-9]{0,2}$/.test(fields.stage_exit) && Number(fields.stage_exit) <= 255 &&
    fields.exit_code === fields.stage_exit && fields.reason === msg.payload?.released_after_gate &&
    /^(unsupported_icloud_core_version|unsupported_pyicloud_version|compatibility_unconfirmed|compatibility_probe_timeout)$/.test(fields.reason);
const ready = fields.stage === "codex-cli" || fields.readiness === "ok";
const copy = fields.stage !== "offsite-backup" ||
    (/^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(ack?.git) && fields.reason === "completed" &&
     fields.git_status === "success" && fields.git_request === ack.git &&
     ack.phase === "verified" && ack.mode === "normal" && ack.rc === true &&
${slug === "offsite" ? "     ((test && !fixture) || (ack.receipt === raw && now < ack.releaseDeadline)) &&\n" : ""}     ["13","14"].includes(fields.components) && fields.capture_verified === "true" && fields.remote_verified === "true" &&
     fields.recorder_included === "true" && fields.protected === "true" && !("success_receipt_error" in fields) &&
     ["verified","not_installed"].includes(fields.mqtt_coordination));
const keys = ${JSON.stringify(evidenceKeys[stage] ?? [])};
const cli = fields.stage !== "codex-cli" || (() => {
    const version = v => typeof v==="string" && /^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$/.test(v);
    const same = fields.from === fields.to;
    if (!version(fields.to) || !(version(fields.from) || fields.from==="missing")) return false;
    const restart = fields.action!=="current";
    if (restart ? fields.action!==(same?"restarted":"updated") : !same) return false;
    return raw === "host-update stage=codex-cli status=success request_id="+fields.request_id+
      " started_at="+fields.started_at+" finished_at="+fields.finished_at+
${slug === "codex_cli" ? '      (test && !fixture ? "" : " parent_request="+ack?.parent+" deadline_ms="+ack?.deadline)+\n' : ""}      " stage=codex-cli stage_exit=0 codex-cli-update status=success action="+fields.action+
      " from="+fields.from+" to="+fields.to+(restart?" remote_restart=completed":"")+" mode=production";
})();
const complete = cli && keys.every(k => (k.startsWith("pkg_") ? ["held","changed","unchanged"] :
    ["held","converged","current"]).includes(fields[k]));
${slug === "offsite" ? "msg.offsite_preview_only = test && !fixture;\n" : ""}${slug === "dietpi" ? `const verified = bound && ready && copy && ((success && complete) || gate);
msg.release = false;
if (verified && (!ack.used || ack.finished===end && (!ack.receipt || ack.receipt===raw)) &&
    fields.offsite_request===ack.offsite && fields.git_request===ack.git &&
    /^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(ack.offsite) && /^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(ack.git)) {
    if (!ack.receipt) flow.set(key,{...ack,used:true,finished:end,receipt:raw},store);
    ${coreDispatchGate}
    msg.release=mayDispatch===true;
    msg.dietpi_request=ack.id;
    msg.dietpi_finished_at=end;
    msg.offsite_request=ack.offsite;
    msg.git_receipt_id=ack.git;
}
msg.dietpi_preview_only = test && !msg.dietpi_handoff_test;` :
    successor ? `const verified=bound && ready && ((success && complete) || gate) &&
    (test && !fixture || ${slug === "codex_cli" ? "" : `now<end+${containersAfterCoreMs} && `}${slug === "core" ?
        "fields.dietpi_request===ack.dietpi && fields.offsite_request===ack.offsite && fields.git_request===ack.git" :
        "fields.parent_request===ack.parent && fields.deadline_ms===String(ack.deadline)"});
msg.release=false;
if (verified && (!ack.used || ack.receipt===raw)) {
    const verifiedAck={...ack,used:true,finished:end,receipt:raw};
    if (!ack.receipt) flow.set(key,verifiedAck,store);
    {
        const ack=verifiedAck;
        ${successor === "npm" ? `const deadline=Math.min(end+${containersAfterCoreMs},${nightlyCutoff("ack.at")});
        const runningKey="daily_bound_npm_running_v1"+suffix;
        const running=flow.get(runningKey,"memoryOnly");
        const completed=flow.get("daily_bound_npm_result_v1"+suffix,store);
        const same=running?.parent===ack.id;
        const recover=same && (["reconcile","completed"].includes(running.phase) ||
            ["reserved","writing"].includes(running.phase) && now>=deadline ||
            running.phase==="running" && now-running.at>=120000);
        const projected=completed?.parent===ack.id && completed.projected===true;
        msg.release=(!test || now<deadline) && !projected && (!same || recover);
        msg.npm_audit=recover?"recover":"reserve";
        if (test && msg.release) flow.set(runningKey,{parent:ack.id,deadline},"memoryOnly");` :
        boundDispatchGate(successor)+"\n        msg.release=canDispatch===true;"}
        msg.bound_parent=ack.id;
        msg.bound_finished=end;
        msg.bound_deadline=deadline;
    }
    if (test && !fixture) msg.release=true;
}` : "msg.release = bound && ready && copy && ((success && complete) || gate);"}
if (!test && bound && success && !complete${successor ? ' && flow.get(key+"_incomplete","memoryOnly")!==raw' : ""}) {
${successor ? '    flow.set(key+"_incomplete",raw,"memoryOnly");\n' : ""}    msg.observer_alert={audience:"owner",severity:"warning",
        title:"Atualizações: recibo incompleto",
        message:"A etapa ${stage} não confirmou todos os componentes. A sequência parou. O que fazer: confira o recibo no fluxo atualizacoes_diarias antes de repetir.",
        translations:{en:{title:"Updates: incomplete receipt",message:"Stage ${stage} did not confirm every component. The sequence stopped. What to do: check the receipt in atualizacoes_diarias before retrying."}}};
    node.error("daily_update_component_receipt_missing stage=${stage}",msg);
}
${slug === "dietpi" || successor ? "" : `if (msg.release${slug === "offsite" ? " && test && !fixture" : ""}) flow.set(key,{...ack,used:true,finished:end},store);\n`}node.status({fill:msg.release?"green":"yellow",shape:msg.release?"dot":"ring",
    text:(test?"TESTE · ":"")+(msg.release?"confirmado":"sem autorização")});
${successor && successor !== "npm" ? 'msg.bound_preview_only=test && !fixture;\n' : ""}if (test${slug === "offsite" || successor ? " && !fixture" : slug === "dietpi" ? " && !msg.dietpi_handoff_test" : ""}) msg.payload={status:msg.release?"confirmed":"blocked",test_mode:true};
return msg;`,[base+"authorized"]);
  const branch = (id,name,x,y,property,yes,no) => add(id,"switch",name,x,y,{
    property,propertyType:"msg",rules:[{t:"true"},{t:"else"}],checkall:"false",repair:false,outputs:2,
    wires:[[base+yes],[base+no]]});
  branch("authorized","Liberar?",820,80,"release","boundary","hold");
  const preview = slug === "offsite" ? "offsite_preview_only" : slug === "dietpi" ? "dietpi_preview_only" :
    successor && successor !== "npm" ? "bound_preview_only" : "_daily_update_test";
  branch("boundary",preview === "_daily_update_test" ? "É teste?" : "Só prévia?",1000,70,preview,"dry","out");
  add("out","link out","Seguir para " + target.name,1150,105,{mode:"link",links:[target.id],wires:[]});
  add("dry","link out","Registrar simulação",1150,45,{mode:"link",links:["daily_update_dry_run_in"],wires:[]});
  fn("hold","Reter sem repetir",1000,160,`if (msg._daily_update_test === true) return msg;
node.status({fill:"yellow",shape:"ring",text:"verificar recibo"});
return null;`,[base+"hold_dry"]);
  add("hold_dry","link out","Simular retenção",1150,160,{mode:"link",links:["daily_update_dry_run_in"],wires:[]});
  dailyNode("dry_run_in").links.push(base+"hold_dry");
  for (const [j,mode] of ["reset","valid","invalid"].entries()) {
    add(mode,"inject",["1 · Reset","2 · Válido","3 · ID errado"][j],155,140+50*j,{
      once:false,onceDelay:0.1,repeat:"",crontab:"",topic:"",payload:mode,payloadType:"str",
      props:[{p:"payload"},{p:"_daily_update_test",v:"true",vt:"bool"}],wires:[[base+"sample"]]});
  }
  if (successor) {
    fn("sample","Simular aceite e recibo",360,190,`if (msg._daily_update_test!==true) return null;
const store="memoryOnly", key="${key}__test";
const claim="${successor === "npm" ? "daily_bound_npm_running_v1" : "daily_bound_handoff_"+successor+"_v1"}__test";
if (msg.payload==="reset") {
    flow.set(key,undefined,store);flow.set(claim,undefined,store);node.status({});return null;
}
const id="20261218T040800Z-8", parent="20261218T040500Z-5";
const now=Date.parse("2026-12-18T04:08:00Z"), stamp=new Date(now).toISOString();
const at=now-180000, deadline=at+600000, offsite="20261218T040400Z-4", git="20261218T040000Z-1";
const phase={id,at:now,parent,deadline,dietpi:parent,offsite,git,used:false,bound:true};
if (!flow.get(key,store)) flow.set(key,phase,store);
flow.set("${slug === "core" ? "daily_receipt_dietpi_v1" : "daily_receipt_"+boundStages[stage]?.parent+"_v1"}__test",
    {id:parent,at,offsite,git,used:true,receipt:"TESTE",finished:at},store);
${successor === "npm" ? "" : 'flow.set("daily_bound_seen_'+successor+'_v1__test",{empty:true,at:now},store);'}
msg.bound_handoff_test=true;
msg.bound_handoff_now=now;
msg.rc={code:0};
const idRead=msg.payload==="valid"?id:id+"2";
msg.payload="host-update stage=${stage} status=success request_id="+idRead+" started_at="+stamp+" finished_at="+stamp+
    ${slug === "core" ? '" dietpi_request="+parent+" offsite_request="+offsite+" git_request="+git' : '" parent_request="+parent+" deadline_ms="+deadline'}+
    " stage=${stage} stage_exit=0${slug === "codex_cli" ? " codex-cli-update status=success action=current from=1.0.0 to=1.0.0 mode=production" :
        " mode=production readiness=ok "+confirmComponents(stage)}";
return msg;`,[dailyNode(prefix+"parse_result").id]);
  } else fn("sample","Simular aceite e recibo",360,190,`if (msg._daily_update_test !== true) return null;
const key = "${key}__test";
${slug === "dietpi" ? `if (msg.payload === "reset") {flow.set(key,undefined,"memoryOnly");flow.set("daily_core_handoff_v1__test",undefined,"memoryOnly");node.status({});return null;}
const id="20000101T000000Z-1", now=Date.parse("2000-01-01T04:08:00Z"), stamp=new Date(now).toISOString();
if (!flow.get(key,"memoryOnly")) flow.set(key,{id,at:now,git:id,offsite:"20000101T040100Z-2",used:false},"memoryOnly");
flow.set("daily_core_seen_v1__test",{at:now,empty:true},"memoryOnly");
msg.dietpi_handoff_test=true;
msg.dietpi_handoff_now=now;` : `if (msg.payload === "reset") {flow.set(key,undefined,"memoryOnly");node.status({});return null;}
const id="20000101T000000Z-1", now=Date.now(), stamp=new Date(now).toISOString();
if (!flow.get(key,"memoryOnly")) flow.set(key,{id,at:now,git:id,used:false,phase:"verified",mode:"normal",rc:true},"memoryOnly");`}
msg.rc={code:0};
msg.stage_line="host-update stage=${stage} status=success request_id="+(msg.payload==="valid"?id:id+"2")+
    " started_at="+stamp+" finished_at="+stamp+" stage_exit=0 mode=production readiness=ok${evidenceKeys[stage] ? " "+confirmComponents(stage) : ""}"+
    " git_request="+id+"${slug === "dietpi" ? " offsite_request=20000101T040100Z-2" : " git_status=success reason=completed components=13 recorder_included=true capture_verified=true remote_verified=true protected=true mqtt_coordination=verified"}";
if ("${stage}"==="codex-cli") msg.stage_line=msg.stage_line.split(" stage_exit=")[0]+
    " stage=codex-cli stage_exit=0 codex-cli-update status=success action=current from=1.0.0 to=1.0.0 mode=production";
return msg;`,[base+"check"]);
  add("help","comment","Reset → válido → repetição bloqueada · Reset → ID errado",925,235,{wires:[]});
  nodes.push({id:group,type:"group",z:TAB,name:"Confirmação " + (i+1) + " · " + label,
    style:{label:true,stroke:"#92a9bd",fill:"#f7fafc"},nodes:members,x:64,y:top,w:1160,h:280});
}

// Existing batch bridge is the only executor. The component check is shared by
// normal and simulated receipts and only releases Codex after host readiness.
{
  const p="daily_update_report_", g=p+"group", ids=[];
  const add=(key,type,name,x,y,wires,fields={})=>{
    const id=p+key;
    ids.push(id);
    nodes.push({id,z:TAB,g,type,name,x,y:16900+y,wires:wires.map(w=>w.map(t=>p+t)),...fields});
  };
  const fn=(key,name,x,y,body,target)=>add(key,"function",name,x,y,target?[[target]]:[],{
    func:body,outputs:target?1:0,timeout:0,noerr:0,initialize:"",finalize:"",libs:[]
  });
  const sources = {
    offsite:"offsite_backup_last_result_v1",npm:"repository_dependency_last_result_v1",
    alexa:"alexa_media_update_last_result_v1",kia:"kia_uvo_update_last_result_v1",
    kia_merge:"kia_uvo_codex_merge_last_result_v1",kia_promotion:"kia_uvo_promotion_last_result_v1"
  };
  for(const [key,stage] of Object.entries({dietpi:"dietpi",core:"home-assistant-core",containers:"containers",
    codex:"codex-cli",models:"codex-models",eva:"eva-exposure",tailscale:"tailscale",vault:"vault"})){
    sources[key]="host_update_"+stage+"_last_result_v1";
  }
  const haClasses={system:".",slzb:"slzb|smlight",slzb_core:"slzb.*core",slzb_radio:"slzb.*(radio|zigbee)",
    tuya:"tuya",alexa_system:"alexa_media",kia_system:"kia_uvo",other_system:"^(?!.*(?:slzb|tuya|alexa_media|kia_uvo))"};
  const sample={sampleClock:true,daily_receipt_containers_v1:{id:"sample",used:true,finished:Date.parse("2000-01-01T00:00:00Z")},host_update_containers_last_result_v1:{request_id:"sample",status:"success",stage_exit:0,mode:"production",
    readiness:"ok",finished_at:"2000-01-01T00:00:00Z",components:{image_nodered:"held",image_portainer:"converged"}}};
  for(const [key,name,y,facts] of [["tick","MCP · 2 min",80,null],["good","TESTE · retenção",150,sample],
    ["bad","TESTE · falha",210,{sampleClock:true,host_update_containers_last_result_v1:{status:"failed"}}],["reset","TESTE · sem dados",270,{}]]){
    add(key,"inject",name,205,y,[["catalog"]],{props:facts?[{p:"_daily_update_test",v:"true",vt:"bool"},
      {p:"fixture",v:JSON.stringify(facts),vt:"json"}]:[{p:"payload"}],
      repeat:facts?"":"120",crontab:"",once:false,onceDelay:0.1,payload:"",payloadType:"date",topic:""});
  }
  add("catalog","change","Etapas, imagens e Sistema",485,150,[["collect"]],{
    action:"",property:"",from:"",to:"",reg:false,
    rules:Object.entries({sources,componentKeys:evidenceKeys,haClasses}).map(([k,v])=>({t:"set",p:k,pt:"msg",to:JSON.stringify(v),tot:"json"}))});
  fn("collect","Conferir resultados",760,150,String.raw`// Project receipts only. No entity names, identifiers or free text leave this node.
const test = msg._daily_update_test === true;
if (test && msg.fixture?.sampleClock === true) {
    const now=Date.now();
    msg.fixture.host_update_containers_last_result_v1.finished_at=new Date(now).toISOString();
    if (msg.fixture.daily_receipt_containers_v1) msg.fixture.daily_receipt_containers_v1.finished=now;
}
const get = key => test ? msg.fixture?.[key] : flow.get(key,"persistent");
const host = stage => get("host_update_"+stage+"_last_result_v1");
const rows = [];
const allowed = new Set(["success","failed","deferred","unavailable","running","current","compatible","conflict","applied","rollback","blocked","updated","unchanged","held","changed","converged","changed_held","applying","runtime_applied","applied_pending_git","main_published","pending","not_needed","completed","not_exposed","incomplete"]);
function row(service,status,when,kind="receipt",r={}){
    const time = typeof when==="string" ? Date.parse(when) : when;
    const valid = Number.isSafeInteger(time) && time>0 && time<=Date.now();
    const start=typeof r?.started_at==="string" ? Date.parse(r.started_at) : NaN;
    const measured=kind==="receipt" && status!=="running" && valid && Number.isFinite(start) && start<=time;
    const version=v=>typeof v==="string" && /^v?[0-9][A-Za-z0-9._+-]{0,48}$/.test(v)?v:null;
    const stamp=valid?new Date(time).toISOString():null;
    const fresh=valid && Date.now()-time<=93600000;
    const clock = {eva:"06:50",models:"06:55",tailscale:"05:30",vault:"05:45"}[service] ??
        (kind==="inventory" ? "03:00" : null);
    const planned = clock ? Date.parse(new Date(Date.now()-10800000).toISOString().slice(0,10)+"T"+clock+":00-03:00") : null;
    const reason=/^[a-z][a-z0-9_]{0,63}$/.test(r?.reason??"")?r.reason:null;
    const target=version(r?.to ?? r?.cli_to);
    rows.push({service,status:!fresh?"unknown":allowed.has(status)?status:"unknown",at:stamp,kind,
      installed:version(r?.installed) ?? (fresh && ["current","updated","success"].includes(status) ? target : null),
      available:version(r?.available) ?? target,
      started_at:status==="running" && valid?stamp:measured?r.started_at:null,finished_at:valid && status!=="running" && kind==="receipt"?stamp:null,duration_ms:measured?time-start:null,
      reason:!valid?"source_time_unknown":!fresh?"stale":reason,
      error:fresh && status==="failed" ? (reason && reason!=="none" ? reason : "unclassified") : null,
      publication:r?.publication==="deferred"?"deferred":null,
      scheduled_at:planned ? new Date(planned).toISOString() : null,
      next_scheduled_at:planned ? new Date(planned+(planned<=Date.now()?86400000:0)).toISOString() : null,
      next_attempt:null,proof:fresh && allowed.has(status) && status!=="incomplete"?kind:"unknown"});

}
for (const [id,key] of Object.entries(msg.sources)) {
    const r=get(key);
    let state=r?.maintenance==="refused" && r?.status==="success" ? "deferred" : r?.status ?? r?.state;
    if (id==="offsite" && state==="success"){
        const intent=get("offsite_intent_v2");
        if(!intent || intent.id!==r.request_id || !["verified","dispatching","released","copy_done"].includes(intent.phase))state="incomplete";
    }
    if (state==="success" && ["core","containers","dietpi","codex"].includes(id)) {
        const ack=get("daily_receipt_"+(id==="codex"?"codex_cli":id)+"_v1");
        if(!ack?.used || ack.id!==r.request_id || ack.finished!==Date.parse(r.finished_at)) state="incomplete";
    }
    if (state==="success" && ["models","vault","tailscale","eva"].includes(id) &&
        (!r.production || r.stage_exit!==0 || !r.finished_at)) state="incomplete";
    if (state==="success" && ["vault","tailscale","codex"].includes(id) &&
        ["current","updated"].includes(r.action ?? r.outcome)) state=r.action ?? r.outcome;
    const observed = state==="running" ? r?.started_at : r?.checked_at ?? r?.updated_at;
    row(id,state,r?.finished_at ?? observed,r?.finished_at ? "receipt" : "observed",r);
}
for (const [stage,keys] of Object.entries(msg.componentKeys)) {
    const r=host(stage);
    for (const k of keys) {
        const ack=get("daily_receipt_"+(stage==="home-assistant-core"?"core":stage)+"_v1");
        const verified=ack?.used===true && ack.id===r?.request_id && ack.finished===Date.parse(r?.finished_at);
        const outcome = verified && r?.status==="success" && r.stage_exit===0 && r.readiness==="ok" && r.finished_at && r.mode==="production"
            ? r.components?.[k] : r?.status==="deferred" ? "deferred" : r?.status==="running" ? "running" : "unknown";
        row(k,outcome,outcome==="running"?r?.started_at:r?.finished_at,outcome==="running"?"observed":"receipt",{started_at:r?.started_at,reason:r?.reason,publication:r?.publication});
    }
}
const scan=get("daily_dependency_scan_v1");
row("npm_scan",scan?.status==="incomplete"?"incomplete":scan?.count===0?"current":scan?.count>0?"pending":"unknown",
    scan?.observed_at,"observed",{reason:scan?.reason});
const ha=get("daily_update_inventory_last_v1");
const offers=ha?.offers;
for (const [service,pattern] of Object.entries(msg.haClasses)) {
    const hits=Array.isArray(offers)?offers.filter(o=>new RegExp(pattern).test(o.id)):[];
    const status=!Array.isArray(offers)?"unknown":hits.length===0?"not_exposed":
        ["unavailable","running","pending"].find(s=>hits.some(o=>o.state===s)) ??
        (hits.every(o=>o.state==="current")?"current":"unknown");
    row(service,status,ha?.observed_at,"inventory",hits.length===1?hits[0]:{});
}
const radio=get("daily_radio_receipt_v1");
row("slzb_operation",radio?.status,radio?.at);
msg.payload=rows;
return msg;`,"encode");
  fn("encode","Sensores para o MCP",1020,150,String.raw`const test = msg._daily_update_test === true;
const now=Date.now();
const last=test ? 0 : context.get("discovery","memoryOnly");
const discovery=!last || now-last>=3600000 || now<last;
const messages=[];
for(const r of msg.payload) {
    if (!/^[a-z0-9_]{2,60}$/.test(r.service)) throw Error("invalid daily sensor");
    const id="atualizacao_"+r.service;
    const topic="smart_home/updates/"+r.service+"/state";
    if(discovery) messages.push({topic:"homeassistant/sensor/"+id+"/config",retain:true,
        payload:JSON.stringify({name:id,unique_id:"daily_v1_"+id,default_entity_id:"sensor."+id,
          state_topic:topic,value_template:"{{ value_json.status }}",json_attributes_topic:topic,expire_after:360,icon:"mdi:update"})});
    // Never retain a healthy state across an outage. Preserve the time of the source.
    messages.push({topic,retain:false,payload:JSON.stringify(r)});
}
if (discovery && !test) context.set("discovery",now,"memoryOnly");
node.status({fill:test?"blue":"green",shape:"dot",text:msg.payload.length+" estados preparados"});
return [messages.map(m=>({...m,_daily_update_test:test}))];`,"route");
  add("route","switch","Teste?",1230,150,[["dry"],["publish"]],{property:"_daily_update_test",propertyType:"msg",
    rules:[{t:"true"},{t:"false"}],checkall:"false",repair:false,outputs:2});
  fn("dry","Simular sem publicar",1470,90,'msg.simulated=true;msg.dispatched=false;node.status({fill:"blue",shape:"ring",text:"TESTE sem MQTT"});return null;',null);
  const mqtt=flows.find(n=>n.id==="storage_mqtt_state");
  if(!mqtt?.broker)throw Error("missing residential MQTT");
  add("publish","mqtt out","HA → Eva / MCP",1470,210,[],{broker:mqtt.broker,topic:"",qos:"1",retain:"",
    respTopic:"",contentType:"",userProps:"",correl:"",expiry:""});
  add("guide","comment","Retenção → falha → sem dados · teste sem gravação nem MQTT",729,272,[]);
  nodes.push({id:g,type:"group",z:TAB,name:"Resultados → sensores HA → MCP · Node-RED, Docker, host, SLZB, Tuya e demais update.*",
    style:{label:true,stroke:"#497690",fill:"#eaf5ff"},nodes:ids,x:64,y:16900,w:1570,h:330});
}
installEvaLeaseFlow(nodes, flows);
installOmadaApFirmwareFlow(nodes, flows);

const replacements = new Map(nodes.map((node) => [node.id, node]));
// Preserve approved named routes when they still lead to the generated target.
// Layout overrides preserve geometry; they must not recreate obsolete wiring.
const existingById = new Map(flows.map((node) => [node.id, node]));
const isLayoutRoute = (id) => /^notification_hub_wire_(?:out|in)_[a-f0-9]{12}$/.test(id);
for (const replacement of nodes) {
  const existing = existingById.get(replacement.id);
  if (replacement.type === "group" && existing) {
    replacement.nodes.push(...existing.nodes.filter(isLayoutRoute));
  }
  if (!Array.isArray(replacement.wires) || !existing) continue;
  replacement.wires = replacement.wires.map((targets, output) => targets.map((target) => {
    return (existing.wires?.[output] ?? []).find((id) => {
      const route = existingById.get(id);
      if (!isLayoutRoute(id) || route?.type !== "link out" || route.links?.length !== 1) return false;
      const destination = existingById.get(route.links[0]);
      return destination?.type === "link in" && destination.links?.length === 1 &&
        destination.links[0] === id && destination.wires?.length === 1 &&
        destination.wires[0].length === 1 && destination.wires[0][0] === target;
    }) ?? target;
  }));
}
const liveOwnedIds = new Set(replacements.keys());
const keepReference = (id) => !owned(id) || liveOwnedIds.has(id);
const next = [];
let lastOwnedPosition = -1;
for (const existing of flows) {
  if (owned(existing.id)) {
    const replacement = replacements.get(existing.id);
    if (replacement) {
      next.push(replacement);
      replacements.delete(existing.id);
      lastOwnedPosition = next.length;
    }
    continue;
  }
  if (Array.isArray(existing.nodes)) existing.nodes = existing.nodes.filter(keepReference);
  if (Array.isArray(existing.scope)) existing.scope = existing.scope.filter(keepReference);
  if (Array.isArray(existing.wires)) existing.wires = existing.wires.map((wire) => Array.isArray(wire) ? wire.filter(keepReference) : wire);
  if (Array.isArray(existing.links)) existing.links = existing.links.filter(keepReference);
  next.push(existing);
}
if (replacements.size) {
  const firstConfig = next.findIndex((node) => node.z === undefined && !["tab", "subflow"].includes(node.type));
  const insertion = lastOwnedPosition >= 0
    ? lastOwnedPosition
    : firstConfig === -1 ? next.length : firstConfig;
  next.splice(insertion, 0, ...replacements.values());
}
const finalized = reconcileGeneratedFlows(flows, next, { isOwned: (node) => owned(node.id) });
fs.writeFileSync(outputPath, `${JSON.stringify(finalized, null, 4)}\n`);
console.log(`Installed ${nodes.length} daily host update nodes in ${outputPath}`);
