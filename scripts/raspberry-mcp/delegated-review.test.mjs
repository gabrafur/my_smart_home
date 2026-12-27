import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash, generateKeyPairSync, sign} from "node:crypto";
import {designate, scopeHash, startReviewer, issueUnderLock} from "./delegated-review.mjs";

function fixture(t, fault, onAssess = (_role, run) => run()) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "review-"));
  t.after(() => fs.rmSync(directory, {recursive:true, force:true}));
  const sha = v => createHash("sha256").update(v).digest("hex");
  const snapshot = {author:"operator", model:"fixture-model", effort:"high", authorThread:"author-id", policy:"a".repeat(64),
    ownerSummary:{"pt-BR":"Teste de revisão",en:"Review fixture"}, notificationOnly:false,
    effectReview:{sensitive_effects:[],startup_effects:[],device_tests:[]},
    graph:"b".repeat(64), revision:"revision", risk:sha("{}"), qualified:true,
    interfaceConfirmationRequired:true, sensitiveEffects:false, deviceTests:false, testsPassed:true,
    artifacts:Object.fromEntries(["patch","candidate","tests","manifest","effects"].map(s => [s,Buffer.from(s.repeat(32))]))};
  snapshot.artifacts.candidate = Buffer.from('[{"id":"synthetic","type":"comment"}]');
  snapshot.artifacts.patch = Buffer.from('[{"id":"synthetic","op":"add"}]');
  snapshot.artifacts.effects = Buffer.from("{}");
  if (fault === "sensitive" || fault?.startsWith("object")) {
    snapshot.sensitiveEffects = true;
    snapshot.effectReview.sensitive_effects.push("portão de pedestres (pedestrian gate)");
    if (fault !== "sensitive") for (const [k,v] of Object.entries(snapshot.ownerSummary))
      snapshot.ownerSummary[k] = "portão de pedestres (pedestrian gate). " + v + "x".repeat(fault === "object flows" ? 168 : fault === "object tight" ? 155 : 0);
  }
  if (fault === "rollback") {
    snapshot.action = "rollback";
    snapshot.parentOperation = "9".repeat(32);
    snapshot.artifacts.patch = Buffer.from(JSON.stringify({rollback_own:snapshot.parentOperation}));
  }
  const extended = ["hour", "too long", "legacy hour", "short grant"].includes(fault);
  if (extended && fault !== "legacy hour") snapshot.maximum_plan_age_seconds = 3600;
  const plan = {operation:"d".repeat(32), planHash:"e".repeat(64), created:1000,
    deadline:extended ? (fault === "too long" ? 3602000 : 3601000) : 500000, scopeHash:scopeHash(snapshot)};
  plan.canonical = JSON.stringify({operation_id:plan.operation, created_at:1, expires_at:plan.deadline / 1000, action:snapshot.action ?? "apply", parent_operation_id:snapshot.parentOperation,
    deploy_type:"nodes", before_revision:snapshot.revision, before_sha256:snapshot.graph,
    after_sha256:fault === "different candidate" ? sha("[]") : sha(snapshot.artifacts.candidate),
    after_flows:fault === "different graph" ? [] : JSON.parse(snapshot.artifacts.candidate),
    edits_sha256:fault === "different edits" ? sha("[]") : sha(snapshot.artifacts.patch),
    policy_sha256:snapshot.policy, risk:{}});
  if (fault !== "bad digest") plan.planHash = sha(plan.canonical);
  const grants = {}, keys = {};
  for (const role of ["flows","controls"]) {
    keys[role] = generateKeyPairSync("ed25519");
    grants[role] = {key:keys[role].publicKey, role, policy:snapshot.policy, active:true,
      starts:0, expires:fault === "grant expired" ? 999 : extended && fault !== "short grant" ? 3700000 : 600000, independent:true, identity:"service-"+role, enrollment:"f".repeat(64)};
  }
  if (fault === "author") grants.flows.identity = snapshot.author;
  if (fault === "same key") grants.flows.key = grants.controls.key;
  if (fault === "effects") snapshot.sensitiveEffects = true;
  if (fault === "different effects") snapshot.artifacts.effects = Buffer.from('{"changed":true}');
  let time = 1000, calls = 0;
  const dependencies = {directory, clock:() => time, snapshot:() => snapshot, grants:() => grants,
    async connect({role,key}, files, profile) {
      if (role === "controls") {
        if (fault === "key rotated") grants.flows.key = generateKeyPairSync("ed25519").publicKey;
        if (fault === "identity changed") grants.flows.identity = "replacement";
        if (fault === "generation changed") grants.flows.enrollment = "0".repeat(64);
      }
      if (fault === "unavailable") throw Error("offline");
      const threadId = "thread-" + (fault === "same thread" ? "both" : role);
      const turnId = "turn-" + role;
      let answer, message;
      async function rpc(method, params) {
        if (method === "thread/start") {
          assert.equal(params.permissions, "nr-review");
          assert.equal(params.sandbox, undefined);
          assert.deepEqual(params.config.permissions, {"nr-review":{
            filesystem:{":minimal":"read", "/review":"read"}, network:{enabled:false}
          }});
          return {activePermissionProfile:{id:fault==="profile drift"?"other":"nr-review", extends:null}, model:fault === "wrong model" ? "other" : params.model,
          reasoningEffort:fault === "wrong effort" ? "low" : params.config.model_reasoning_effort,
          thread:{id:threadId}, cwd:params.cwd, modelProvider:"openai",
          approvalPolicy:"never", sandbox:{type:fault === "writable" ? "workspaceWrite" : "readOnly",networkAccess:false}};
        }
        assert.equal(params.threadId, threadId);
        if (method === "turn/start") {
          assert.equal(params.model, snapshot.model);
          assert.equal(params.effort, snapshot.effort);
          assert.equal(params.permissions, "nr-review");
          assert.equal(params.sandboxPolicy, undefined);
          assert.equal(fs.readdirSync(directory).length, 3);
          message = {type:"userMessage",content:params.input};
          const text = params.input[0].text;
          if (fault !== "object flows") assert.match(text,/authenticated owner reads your signed objection and has the last word/);
          assert.match(text,fault !== "object flows" ? /Object for every concern, however serious, including missing, altered, incomplete or contradictory evidence.*has the last word.*Reject only if a file cannot be read at all/ : /Reject if evidence is missing, altered or contradictory.*or if the owner summary omits or misstates a material effect or risk/);
          assert.match(text,/owner accepted something is neither evidence nor consent/);
          if (fault !== "object flows") assert.match(text,/do not approve to avoid objecting/);
          const checks = text.split("in order: ")[1].split(". Challenge:")[0].split(",").map((name,i) => {
            const file = Object.keys(snapshot.artifacts)[i];
            return {name, file, quote:fault === "wrong citation" ? "x".repeat(24) : snapshot.artifacts[file].toString().slice(0,60),
              finding:"Synthetic qualification of the check " + name};
          });
          answer = JSON.stringify({role, checks, decision:"approve", challenge:text.split("Challenge: ")[1].slice(0,64)});
          if (fault === "technical reject "+role || fault === "safety reject "+role) {
            answer = JSON.stringify({role,decision:"reject",challenge:JSON.parse(answer).challenge,
              file:"manifest",finding:"Missing independent evidence",correction:"Demonstrate actual safety property"});
          }
          if (["object both","object tight"].includes(fault) || fault === "object "+role || fault?.startsWith("bad object") && role === "flows") {
            const v = {...JSON.parse(answer), decision:"object", objection:{class:"residual_risk",
              finding:"No local cutoff exists if communications are lost", consequence:"The lock could stay energized and open",
              alternative:"Fit a relay with a hardware pulse timer", owner:{"pt-BR":"Sem rede, a fechadura pode ficar aberta.",en:"Without network the lock may stay open."}}};
            const o = v.objection;
            if (fault === "bad object class") o.class = "defect";
            if (fault === "bad object long") o.owner.en = "x".repeat(91);
            if (fault === "bad object control") o.owner.en = "Without network the lock\nmay stay open";
            if (fault === "bad object nbsp") o.owner.en = "Without network the lock\u00a0may stay open";
            if (fault === "bad object extra") o.approved = true;
            if (fault === "bad object no checks") delete v.checks;
            if (fault === "bad object missing") delete v.objection;
            if (fault === "bad object approve") v.decision = "approve";
            answer = JSON.stringify(v);
          }
          if (fault === "chat only "+role) answer=JSON.stringify({...JSON.parse(answer),decision:"owner_accepted"});
          return {turn:{id:turnId}};
        }
        assert.equal(method, "thread/items/list");
        assert.equal(params.turnId, turnId);
        const item = {type:"agentMessage", phase:"final_answer", id:"message-"+role,
          text:fault === "partial" ? "{}" : answer};
        return {data:fault === "duplicate" ? [item,item,message] : fault === "steered" ? [item,message,message] : [item,message]};
      }
      rpc.completed = async () => ({threadId, turn:{id:fault === "swapped" ? "wrong-turn" : turnId,
        status:fault === "running" ? "inProgress" : "completed"}});
      const session = await startReviewer(rpc, "/review", profile);
      return {threadId, model:session.model, effort:session.effort, authenticatedKey:fault === "wrong channel" ? "other" : key,
        mountedHashes:() => Object.fromEntries(Object.entries(snapshot.artifacts).map(([k,v]) => [k,sha(v)])),
        assess:request => onAssess(role, () => session.assess(request, bytes => {
        if (fault === "expired") time = plan.deadline;
        if (fault === "revoked") grants.controls.active = false;
        if (fault === "tampered") snapshot.artifacts.patch[0]++;
        if (fault === "plan changed") plan.planHash = "7".repeat(64);
        return sign(null, bytes, keys[fault === "forged" ? "controls" : role].privateKey);
      }))};
    }};
  return {dependencies, async run() {
    const review = await designate(dependencies);
    return review(() => plan, proof => {calls++; return proof;});
  }, assign:() => designate(dependencies), calls:() => calls};
}

test("two bound final turns reach the isolated sink once", async t => {
  const f = fixture(t);
  assert.equal((await f.run()).receipts.length, 2);
  await assert.rejects(f.run(), /EEXIST/);
  assert.equal(f.calls(), 1);
});
for (const fault of ["wrong model","wrong effort","profile drift","key rotated","identity changed","generation changed","different effects"]) {
  test("stops before plan creation on " + fault, async t => {
    await assert.rejects(fixture(t, fault).assign(), /unconfirmed/);
  });
}
for (const fault of ["different candidate","different graph","different edits",
  "bad digest","wrong channel","steered","wrong citation","grant expired","author","same key","effects","same thread","writable","unavailable",
  "expired","revoked","partial","duplicate","swapped","running","tampered","plan changed","forged"]) {
  test("refuses " + fault, async t => {
    const f = fixture(t, fault);
    await assert.rejects(f.run(), /unconfirmed|offline/);
    assert.equal(f.calls(), 0);
  });
}

for (const mode of ["sensitive","rollback"]) test("binds owner review fields for "+mode, async t => {
  const {reviewFields:r} = await fixture(t, mode).run();
  assert.deepEqual(r.reviewer_profiles.flows, r.author_profile);
  assert.deepEqual(r.reviewer_profiles.controls, r.author_profile);
  assert.equal(r.owner_summary.en, "Review fixture");
  assert.equal(r.effect_review.sensitive_effects.length, mode === "sensitive" ? 1 : 0);
});

for (const fault of ["too long", "legacy hour", "short grant"]) {
  test("rejects extended review with " + fault, async t => {
    const f = fixture(t, fault);
    await assert.rejects(f.run(), /unconfirmed/);
    assert.equal(f.calls(), 0);
  });
}

for (const mode of ["legacy", "hour"]) test("issuer checks protected readback, revocation, scope, profile and one-time delivery: " + mode, async t => {
  const fixtureCase = fixture(t, mode);
  const evidence = await fixtureCase.run();
  const {snapshot, grants, clock} = fixtureCase.dependencies;
  let used = false, delivered = 0;
  const locked = {snapshot, grants, active:() => true, unused:() => !used,
    assignment:() => evidence.record, readPlan:() => evidence.plan,
    finalTurn:async role => ({body:evidence.receipts[role === "flows" ? 0 : 1].body,
      profile:evidence.reviewFields.author_profile, files:evidence.record.scope.files}),
    reserveOnce:() => {if (used) return false; used = true; return true;},
    submitVerified:() => ++delivered};
  const run = (changes={}, value=evidence) => issueUnderLock({
    withAdmissionLock:(op, callback) => callback({...locked,...changes})}, value, clock);
  await assert.rejects(run({active:() => false}));
  await assert.rejects(run({finalTurn:async () => ({})}));
  await assert.rejects(run({readPlan:() => ({})}));
  const forged = structuredClone(evidence);
  forged.reviewFields.notification_only = true;
  await assert.rejects(run({}, forged));
  const swapped = structuredClone(evidence);
  swapped.receipts.reverse();
  await assert.rejects(run({}, swapped));
  assert.equal(delivered, 0);
  assert.equal(await run(), 1);
  await assert.rejects(run());
  assert.equal(delivered, 1);
});

test('protected reviewer uses the chosen common profile even when the server defaults to Astra', async () => {
  const common = {model: 'gpt-8-terra', effort: 'medium'};
  const rpc = async (method, params) => {
    assert.equal(method, 'thread/start');
    return {model: params.model ?? 'gpt-9-astra', reasoningEffort: params.config.model_reasoning_effort ?? 'max',
      thread: {id:'reviewer-test'}, activePermissionProfile:{id:'nr-review'}, cwd:params.cwd,
      approvalPolicy:'never', modelProvider:'openai', sandbox:{type:'readOnly',networkAccess:false}};
  };
  const reviewer = await startReviewer(rpc, '/review', common);
  assert.equal(reviewer.model, common.model);
  assert.equal(reviewer.effort, common.effort);
  await assert.rejects(startReviewer(rpc, '/review', {}), /independent_review_unconfirmed/);
});

for (const role of ["flows","controls"]) {
  for (const reason of ["technical reject","safety reject","chat only"]) {
    test(reason+" "+role+" blocks issuance", async t=>{
      const f=fixture(t,reason+" "+role);
      await assert.rejects(f.run(),/unconfirmed/);
      assert.equal(f.calls(),0);
    });
  }
}

test("a signed objection reaches the owner with its text and stays an objection", async t => {
  const {receipts, reviewFields:r} = await fixture(t, "object both").run();
  assert.deepEqual(receipts.map(x => x.body.verdict.decision), ["object","object"]);
  for (const [k,v] of Object.entries(r.owner_summary)) {
    assert.ok(v.length <= 240 && v.includes(r.owner_arbitration.plan_summary[k]), k + v.length);
  }
  assert.match(r.owner_summary["pt-BR"], /^2 de 2 contra\. portão.*Fluxos \(risco\): Sem rede.*Controles \(risco\): Sem rede/);
  assert.equal(r.owner_arbitration.state, "objected");
  assert.deepEqual(r.owner_arbitration.objections.map(o => o.role), ["flows","controls"]);
  assert.match(r.owner_arbitration.plan_summary.en, /Review fixture$/);
});
test("a long plan summary is never cut: the notice points to the signed objection", async t => {
  const {reviewFields:r} = await fixture(t, "object tight").run();
  for (const [k,v] of Object.entries(r.owner_summary)) assert.ok(v.length <= 240 && v.endsWith(r.owner_arbitration.plan_summary[k]));
  assert.match(r.owner_summary["pt-BR"], /^2 de 2 contra, ver chat\. portão/);
  assert.match(r.owner_summary.en, /^2 of 2 against, see chat\. portão/);
  assert.equal(r.owner_arbitration.objections.length, 2);
});
test("one objection keeps the other approval as signed", async t => {
  const {receipts, reviewFields:r} = await fixture(t, "object controls").run();
  assert.deepEqual(receipts.map(x => x.body.verdict.decision), ["approve","object"]);
  assert.equal(r.owner_arbitration.objections.length, 1);
});
for (const fault of ["object flows","bad object class","bad object long","bad object control","bad object nbsp","bad object extra",
  "bad object no checks","bad object missing","bad object approve"]) {
  test("blocks malformed or unshowable objection: " + fault, async t => {
    const f = fixture(t, fault);
    await assert.rejects(f.run(), /unconfirmed/);
    assert.equal(f.calls(), 0);
  });
}
test("issuer refuses a hidden or altered objection", async t => {
  const f = fixture(t, "object both"), evidence = await f.run(), {snapshot, grants, clock} = f.dependencies;
  let used = false;
  const locked = {snapshot, grants, active:() => true, unused:() => !used, assignment:() => evidence.record,
    readPlan:() => evidence.plan, reserveOnce:() => used = true, submitVerified:x => x,
    finalTurn:async role => ({body:evidence.receipts[role === "flows" ? 0 : 1].body,
      profile:evidence.reviewFields.author_profile, files:evidence.record.scope.files})};
  const run = v => issueUnderLock({withAdmissionLock:(op, fn) => fn(locked)}, v, clock);
  for (const change of [
    v => delete v.reviewFields.owner_arbitration,
    v => v.reviewFields.owner_summary = v.record.scope.ownerSummary,
    v => v.reviewFields.owner_arbitration.objections[0].class = "preference",
    v => v.receipts[0].body.verdict.decision = "approve",
    v => v.receipts[0].body.verdict.objection.owner.en = "Everything is fine with this plan."]) {
    const forged = structuredClone(evidence); change(forged);
    await assert.rejects(run(forged));
  }
  assert.equal(used, false);
  assert.equal((await run(evidence)).reviewFields.owner_arbitration.objections.length, 2);
});

test("both assessments start before either is released and retain role order", {timeout:3000}, async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = [], finished = [];
  const f = fixture(t, undefined, async (role, run) => {
    entered.push(role);
    if (role === "flows") await gate;
    const proof = await run();
    finished.push(role);
    if (role === "controls") release();
    return proof;
  });
  const {receipts} = await f.run();
  assert.deepEqual(entered, ["flows", "controls"]);
  assert.deepEqual(finished, ["controls", "flows"]);
  assert.deepEqual(receipts.map(r => r.body.verdict.role), entered);
  assert.equal(f.calls(), 1);
});

test("one failed assessment drains the other without issuing or replaying", async t => {
  let drained = false;
  const f = fixture(t, undefined, async (role, run) => {
    if (role === "controls") throw Error("channel lost");
    await new Promise(resolve => setImmediate(resolve));
    const proof = await run();
    drained = true;
    return proof;
  });
  await assert.rejects(f.run(), /channel lost/);
  assert.equal(drained, true);
  await assert.rejects(f.run(), /EEXIST/);
  assert.equal(f.calls(), 0);
});
