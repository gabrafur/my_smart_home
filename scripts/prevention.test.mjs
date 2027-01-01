import {spawn,spawnSync} from "node:child_process";
import {EventEmitter} from "node:events";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {workerPreflight,reserve,settle,isolatedLoader,verifyBackup} from "./kia-uvo-preflight.mjs";
import {classifyAgentFailure,runAgent} from "./kia-uvo-codex-merge.mjs";
import {applyDelta} from "./kia-uvo-safe-update.mjs";
import {recoveryCoverage} from "./offsite-backup.mjs";
import {beginWindow,finishWindow,verdict} from "./maintenance-evidence.mjs";

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"maintenance-fixture-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("catalog, remote refusal and replay admission are separate",t=>{
  const run=(_,args)=>({status:0,stdout:args[0]==="debug"?JSON.stringify({models:[
    {slug:"test",visibility:"list",supported_in_api:true,supported_reasoning_levels:["high"]}]}):
    "codex-cli 1.2.3 --approve-for-me --model --ephemeral"});
  assert.throws(()=>workerPreflight("absent",run),/model_not_in_catalog/);
  assert.equal(workerPreflight("test",run).remote_acceptance,"unverified");
  const denied=classifyAgentFailure("This model is not supported for your account");
  assert.equal(denied.reason_code,"model_incompatible");
  const file=path.join(fixture(t),"refusal");
  const ticket=reserve(file);
  assert.throws(()=>reserve(file),/prior_attempt_unresolved/);
  settle(ticket,{ok:false,code:null});
  assert.throws(()=>reserve(file),/prior_attempt_unresolved/,"an interrupted agent has no known result");
  settle(ticket,{ok:false,started:true});
  assert.throws(()=>reserve(file),/prior_attempt_unresolved/);
  settle(ticket,{...denied,code:null});
  assert.throws(()=>reserve(file),/prior_attempt_unresolved/);
  settle(ticket,{...denied,ok:false,code:1});
  assert.throws(()=>reserve(file),/model_refusal_unchanged/);
  assert.throws(()=>reserve(file,"new-login"),/model_refusal_unchanged/);
});

const revoked={ok:false,code:1,...classifyAgentFailure("unexpected status 401 Unauthorized: refresh token was revoked")};
const loginDenied={reason_code:"codex_authentication_failed",failure_stage:"codex_authentication"};

test("a revoked login blocks the worker only until a new sign-in",t=>{
  assert.equal(revoked.reason_code,"codex_authentication_failed");
  const file=path.join(fixture(t),"refusal");
  settle(reserve(file,"old"),revoked,"old");
  assert.throws(()=>reserve(file,"old"),loginDenied);
  assert.throws(()=>reserve(file),loginDenied);
  const ticket=reserve(file,"new");
  assert.throws(()=>reserve(file,"new"),/prior_attempt_unresolved/);
  settle(ticket,{ok:true,code:0});
  settle(reserve(file,"new"),{ok:false,code:1},"new");
  reserve(file,"new");
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(),["refusal.1","refusal.2","refusal.3","refusal.4"],"no temporary file remains");
});

test("a receipt from the single-file format keeps its meaning",t=>{
  const file=path.join(fixture(t),"refusal"),old=value=>fs.writeFileSync(file,JSON.stringify(value));
  old({state:"pending"});
  assert.throws(()=>reserve(file,"new"),/prior_attempt_unresolved/);
  old({state:"refused",reason:"model_incompatible"});
  assert.throws(()=>reserve(file,"new"),/model_refusal_unchanged/);
  old({state:"refused",reason:"codex_authentication_failed"});
  const ticket=reserve(file,"new");
  assert.throws(()=>reserve(file,"new"),/prior_attempt_unresolved/,"it reopens one attempt at a time");
  settle(ticket,revoked,"new");
  assert.throws(()=>reserve(file,"new"),loginDenied,"and the outcome of that attempt counts");
});

test("an interruption while recording leaves the whole outcome or an unknown result",t=>{
  for(const step of ["writeFileSync","renameSync"]) for(const after of [false,true]) {
    const file=path.join(fixture(t),"refusal"),ticket=reserve(file,"old"),real=fs[step];
    const mock=t.mock.method(fs,step,(...args)=>{if(after)real(...args);throw new Error("power cut");});
    assert.throws(()=>settle(ticket,revoked,"old"),/power cut/);
    mock.mock.restore();
    if(step==="renameSync" && after) {
      assert.throws(()=>reserve(file,"old"),loginDenied);
      reserve(file,"new");
    } else assert.throws(()=>reserve(file,"new"),/prior_attempt_unresolved/);
  }
});

test("a process that was never created releases the attempt",async t=>{
  const dir=fixture(t),failure=code=>Object.assign(new Error("spawn "+code),{code});
  // Node emits EMFILE and ENFILE before the streams exist; other failures are thrown.
  const silent=()=>{const child=new EventEmitter();process.nextTick(()=>child.emit("error",failure("EMFILE")));return child;};
  const cases=[
    ["ENOENT",[path.join(dir,"absent"),"test"]],
    ["E2BIG",[dir,"x".repeat(4*1024*1024)]],
    ["EMFILE",[dir,"test",null,silent]],
    ["EAGAIN",[dir,"test",null,()=>{throw failure("EAGAIN");}]],
  ];
  for(const [code,args] of cases) {
    const file=path.join(dir,code),ticket=reserve(file,"old"),agent=await runAgent("prompt",...args);
    assert.equal(agent.error?.code,code);
    assert.deepEqual([agent.ok,agent.started,agent.reason_code],[false,false,"codex_execution_failed"]);
    settle(ticket,agent,"old");
    assert.equal(reserve(file,"old"),file+".2",code);
  }
});

test("a refusal written before an interruption is not a result",async t=>{
  const run=script=>runAgent("prompt",fixture(t),"test",null,(_,args,options)=>spawn("sh",["-c",script],{...options,stdio:["pipe","ignore","pipe"]}));
  for(const [end,denied] of [["kill -9 $$",/prior_attempt_unresolved/],["exit 1",loginDenied]]) {
    const file=path.join(fixture(t),"refusal"),ticket=reserve(file,"old");
    const agent=await run("cat >/dev/null; echo '401 Unauthorized' >&2; "+end);
    assert.equal(agent.reason_code,"codex_authentication_failed");
    settle(ticket,agent,"old");
    assert.throws(()=>reserve(file,"old"),denied);
    if(end==="exit 1") reserve(file,"new"); else assert.throws(()=>reserve(file,"new"),denied);
  }
});

test("failing to remove the temporary file does not abandon the reservation",t=>{
  const file=path.join(fixture(t),"refusal");
  const mock=t.mock.method(fs,"rmSync",()=>{throw new Error("disk error");});
  const ticket=reserve(file,"old");
  mock.mock.restore();
  settle(ticket,{ok:true},"old");
  assert.equal(reserve(file,"old"),file+".2");
});

test("an interruption while reserving never leaves half a receipt",t=>{
  for(const step of ["writeFileSync","linkSync"]) {
    const file=path.join(fixture(t),"refusal"),real=fs[step];
    const mock=t.mock.method(fs,step,(target,value,...rest)=>{
      if(step==="writeFileSync")real(target,"",...rest);
      throw new Error("power cut");
    });
    // The cleanup is skipped too, as in a real power cut.
    const cleanup=t.mock.method(fs,"rmSync",()=>{});
    assert.throws(()=>reserve(file,"new"),/power cut/);
    mock.mock.restore();cleanup.mock.restore();
    assert.equal(reserve(file,"new"),file+".1");
  }
});

test("concurrent reservations after a refused login admit exactly one attempt",{timeout:30000},async t=>{
  const file=path.join(fixture(t),"refusal"),gate=file+"-go";
  settle(reserve(file,"old"),revoked,"old");
  const module=new URL("./kia-uvo-preflight.mjs",import.meta.url).href;
  const script=`import fs from "node:fs";import {setTimeout} from "node:timers/promises";
    const {reserve}=await import(${JSON.stringify(module)});process.stdout.write("r");
    for(let i=0;i<5000 && !fs.existsSync(${JSON.stringify(gate)});i+=1)await setTimeout(2);
    try{reserve(${JSON.stringify(file)},"new");process.stdout.write("won");}catch(e){process.stdout.write(e.reason_code??"error");}`;
  const runs=Array.from({length:6},()=>{
    const child=spawn(process.execPath,["--input-type=module","-e",script],{timeout:20000,killSignal:"SIGKILL"});
    t.after(()=>child.kill("SIGKILL"));
    let out="",ready;
    const started=new Promise(resolve=>{ready=resolve;});
    child.stdout.on("data",data=>{out+=data;ready();});
    return {started,done:new Promise(resolve=>child.on("close",()=>{ready();resolve(out.slice(1));}))};
  });
  await Promise.all(runs.map(run=>run.started));
  fs.writeFileSync(gate,"");
  const results=await Promise.all(runs.map(run=>run.done));
  assert.deepEqual(results.sort(),[...Array(5).fill("prior_attempt_unresolved"),"won"]);
});

test("a stale reading cannot take the place of a newer attempt",t=>{
  const file=path.join(fixture(t),"refusal"),write=fs.writeFileSync;
  settle(reserve(file,"old"),revoked,"old");
  const link=fs.linkSync;
  t.mock.method(fs,"linkSync",(from,to)=>{
    // Another worker reserves and finishes between this one's check and reservation.
    if(!fs.existsSync(to)) write(to,JSON.stringify({state:"refused",reason:"codex_authentication_failed",login:"new"}));
    return link(from,to);
  });
  assert.throws(()=>reserve(file,"new"),/prior_attempt_unresolved/);
  assert.throws(()=>reserve(file,"new"),loginDenied);
});

test("patch conflict stays isolated and missing requirements fail before promotion",t=>{
  const dir=fixture(t);
  fs.writeFileSync(path.join(dir,"active"),"active");
  const candidate=path.join(dir,"candidate");
  fs.mkdirSync(candidate);
  fs.writeFileSync(path.join(candidate,"file"),"upstream\n");
  fs.writeFileSync(path.join(candidate,"manifest.json"),JSON.stringify({requirements:[]}));
  const delta="diff --git old/kia_uvo/file local/kia_uvo/file\n--- old/kia_uvo/file\n+++ local/kia_uvo/file\n@@ -1 +1 @@\n-base\n+patched\n";
  assert.equal(applyDelta(delta,candidate).state,"conflict");
  assert.equal(fs.readFileSync(path.join(candidate,"file"),"utf8"),"upstream\n");
  for(const status of [42,1]){
    assert.throws(()=>isolatedLoader(candidate,(_,args)=>{
      if(args[0]==="inspect")return "sha256:"+"a".repeat(64);
      assert.equal(args[args.indexOf("--network")+1],"none");
      assert.ok(!args.join(" ").includes("/config/"));
      throw Object.assign(new Error(),{status});
    }),status===42?/dependency_missing/:/load_failed/);
  }
  assert.equal(fs.readFileSync(path.join(dir,"active"),"utf8"),"active");
  fs.mkdirSync(path.join(dir,"kia_uvo"));
  assert.throws(()=>verifyBackup(candidate,dir,{}),/component_backup_mismatch/);
  fs.cpSync(candidate,path.join(dir,"kia_uvo"),{recursive:true});
  fs.writeFileSync(path.join(dir,"repository-before.json"),"{}");
  assert.throws(()=>verifyBackup(candidate,dir,{}),/marketplace_backup_mismatch/);
});

for (const [version, size] of [["5.5.3", 322525], ["5.11.0", 339187]]) {
test(`unverified offline wheels never reach the isolated loader for ${version}`, t => {
  const candidate = fixture(t);
  const cache = fixture(t);
  const filename = `hyundai_kia_connect_api-${version}-py3-none-any.whl`;
  const wheel = path.join(cache, filename);
  fs.writeFileSync(path.join(candidate, "manifest.json"), JSON.stringify({
    requirements: [`hyundai_kia_connect_api[image]==${version}`],
  }));
  const inspectOnly = (_, args) => {
    assert.equal(args[0], "inspect");
    return "sha256:" + "a".repeat(64);
  };
  const delivered = fixture(t);
  const load = () => isolatedLoader(candidate, inspectOnly, cache, delivered);
  assert.throws(load, /candidate_dependency_missing/);
  // The delivered folder is a fallback with the same hash and no-symlink rules.
  const fallback = path.join(delivered, filename);
  fs.writeFileSync(fallback, Buffer.alloc(size));
  assert.throws(load, /candidate_dependency_unverified/);
  fs.unlinkSync(fallback); fs.symlinkSync(path.join(candidate, "manifest.json"), fallback);
  assert.throws(load, /candidate_dependency_unverified/);
  fs.unlinkSync(fallback);
  fs.writeFileSync(wheel, Buffer.alloc(size));
  assert.throws(load, /candidate_dependency_unverified/);
});
}

test("copy, restore and boot require independent hash-bound receipts",()=>{
  const now=Date.parse("2025-01-02T00:00:00Z");
  const copy={bundle_sha256:"a".repeat(64),capture_verified:true,remote_verified:true,
    status:"success",finished_at:"2025-01-01T00:00:00Z",recorder_included:false};
  const other={...copy,bundle_sha256:"b".repeat(64)};
  const old=recoveryCoverage(copy,other,null,now);
  assert.equal(old.files.age_seconds,86400);
  assert.equal(old.files.reason,"different_bundle_not_covered");
  assert.equal(old.copy.external_verified,true);
  const noDB=recoveryCoverage(copy,copy,null,now);
  assert.equal(noDB.files.covers_current,true);
  assert.equal(noDB.services.reason,"recorder_missing");
  assert.equal(noDB.services.eligible,false);
  const complete={...copy,recorder_included:true};
  const proof={...other,services_healthy:true,isolated:true,recorder_verified:true,recorder_bundle_sha256:copy.bundle_sha256};
  assert.equal(recoveryCoverage(complete,copy,proof,now).services.started,false);
  assert.equal(recoveryCoverage(complete,copy,{...proof,bundle_sha256:copy.bundle_sha256},now).services.started,true);
});

test("restart coincidence, missing return and timeout never prove success",t=>{
  const directory=fixture(t);
  const window=()=>beginWindow("fixture",["homeassistant"],30,{directory,now:1000,request:"test"});
  const a=window(), b=window();
  const ok=finishWindow(a,{homeassistant:true},2000);
  assert.equal(verdict(a.plan,ok,2001),"verified");
  assert.equal(verdict(b.plan,ok,2001),"missing_link");
  assert.equal(verdict(a.plan,null,2001),"missing_link");
  assert.throws(()=>finishWindow(b,{},2000),/return_unconfirmed/);
  assert.throws(()=>finishWindow(window(),{homeassistant:true},32000),/outside_window/);
  assert.throws(()=>finishWindow(a,{},2500),/EEXIST/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory,a.plan.id+".receipt"))).state,"verified");
});

test("lost receipt closes the same alert once without dispatching another stop",t=>{
  const dir=fixture(t);
  const script=new URL("./process-update-stage-request.sh",import.meta.url);
  const request=path.join(dir,"containers-processing");
  fs.writeFileSync(request,"test-operation\n");
  const marker=path.join(dir,"invoked");
  const updater=path.join(dir,"update.sh");
  fs.writeFileSync(updater,'#!/bin/sh\ntouch "' + marker + '"\n',{mode:0o700});
  const run=()=>spawnSync("sh",[fileURLToPath(script),"containers"],{
    env:{...process.env,DAILY_UPDATE_TRIGGER_DIR:dir,HOST_UPDATE_STAGE_SCRIPT:updater}});
  assert.equal(run().status,70);
  const receipt=()=>fs.readFileSync(path.join(dir,"containers-result"),"utf8");
  const failure=receipt();
  assert.match(failure,/status=failed request_id=test-operation .*maintenance_receipt_missing/);
  assert.equal(run().status,0);
  assert.equal(receipt(),failure);
  assert.equal(fs.existsSync(marker),false);
});
