import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {workerPreflight,reserve,settle,isolatedLoader,verifyBackup} from "./kia-uvo-preflight.mjs";
import {classifyAgentFailure} from "./kia-uvo-codex-merge.mjs";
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
  reserve(file);
  assert.throws(()=>reserve(file),/prior_attempt_unresolved/);
  settle(file,denied);
  assert.throws(()=>reserve(file),/model_refusal_unchanged/);
  assert.equal(JSON.parse(fs.readFileSync(file)).state,"refused");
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

test("unverified offline wheels never reach the isolated loader", t => {
  const candidate = fixture(t);
  const cache = fixture(t);
  const filename = "hyundai_kia_connect_api-5.5.3-py3-none-any.whl";
  const wheel = path.join(cache, filename);
  fs.writeFileSync(path.join(candidate, "manifest.json"), JSON.stringify({
    requirements: ["hyundai_kia_connect_api[image]==5.5.3"],
  }));
  const inspectOnly = (_, args) => {
    assert.equal(args[0], "inspect");
    return "sha256:" + "a".repeat(64);
  };
  assert.throws(() => isolatedLoader(candidate, inspectOnly, cache), /candidate_dependency_missing/);
  fs.writeFileSync(wheel, Buffer.alloc(322525));
  assert.throws(() => isolatedLoader(candidate, inspectOnly, cache), /candidate_dependency_unverified/);
});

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
