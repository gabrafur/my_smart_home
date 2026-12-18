import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash, generateKeyPairSync, sign} from "node:crypto";
import {designate, scopeHash, startReviewer} from "./delegated-review.mjs";

function fixture(t, fault) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "review-"));
  t.after(() => fs.rmSync(directory, {recursive:true, force:true}));
  const sha = v => createHash("sha256").update(v).digest("hex");
  const snapshot = {author:"operator", authorThread:"author-id", policy:"a".repeat(64),
    graph:"b".repeat(64), revision:"revision", risk:sha("{}"), qualified:true,
    interfaceConfirmationRequired:true, sensitiveEffects:false, deviceTests:false, testsPassed:true,
    artifacts:Object.fromEntries(["patch","candidate","tests","manifest","effects"].map(s => [s,Buffer.from(s.repeat(32))]))};
  const plan = {operation:"d".repeat(32), planHash:"e".repeat(64), created:1000,
    deadline:500000, scopeHash:scopeHash(snapshot)};
  plan.canonical = JSON.stringify({operation_id:plan.operation, created_at:1, expires_at:500, action:"apply",
    deploy_type:"nodes", before_revision:snapshot.revision, before_sha256:snapshot.graph,
    policy_sha256:snapshot.policy, risk:{}});
  if (fault !== "bad digest") plan.planHash = sha(plan.canonical);
  const grants = {}, keys = {};
  for (const role of ["flows","controls"]) {
    keys[role] = generateKeyPairSync("ed25519");
    grants[role] = {key:keys[role].publicKey, role, policy:snapshot.policy, active:true,
      starts:0, expires:fault === "grant expired" ? 999 : 600000, independent:true, identity:"service-"+role, enrollment:"f".repeat(64)};
  }
  if (fault === "author") grants.flows.identity = snapshot.author;
  if (fault === "same key") grants.flows.key = grants.controls.key;
  if (fault === "effects") snapshot.sensitiveEffects = true;
  let time = 1000, calls = 0;
  const dependencies = {directory, clock:() => time, snapshot:() => snapshot, grants:() => grants,
    async connect({role,key}) {
      if (fault === "unavailable") throw Error("offline");
      const threadId = "thread-" + (fault === "same thread" ? "both" : role);
      const turnId = "turn-" + role;
      let answer, message;
      async function rpc(method, params) {
        if (method === "thread/start") return {thread:{id:threadId}, cwd:params.cwd, modelProvider:"openai",
          approvalPolicy:"never", sandbox:{type:fault === "writable" ? "workspaceWrite" : "readOnly",networkAccess:false}};
        assert.equal(params.threadId, threadId);
        if (method === "turn/start") {
          assert.equal(params.sandboxPolicy.type, "readOnly");
          assert.equal(fs.readdirSync(directory).length, 3);
          message = {type:"userMessage",content:params.input};
          const text = params.input[0].text;
          const checks = text.split("in order: ")[1].split(". Challenge:")[0].split(",").map((name,i) => {
            const file = Object.keys(snapshot.artifacts)[i];
            return {name, file, quote:fault === "wrong citation" ? "x".repeat(24) : file.repeat(12),
              finding:"Synthetic qualification of the check " + name};
          });
          answer = JSON.stringify({role, checks, decision:"approve", challenge:text.split("Challenge: ")[1].slice(0,64)});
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
      const session = await startReviewer(rpc, "/review");
      return {threadId, authenticatedKey:fault === "wrong channel" ? "other" : key,
        mountedHashes:() => Object.fromEntries(Object.entries(snapshot.artifacts).map(([k,v]) => [k,sha(v)])),
        assess:request => session.assess(request, bytes => {
        if (fault === "expired") time = plan.deadline;
        if (fault === "revoked") grants.controls.active = false;
        if (fault === "tampered") snapshot.artifacts.patch[0]++;
        if (fault === "plan changed") plan.planHash = "7".repeat(64);
        return sign(null, bytes, keys[fault === "forged" ? "controls" : role].privateKey);
      })};
    }};
  return {async run() {
    const review = await designate(dependencies);
    return review(() => plan, proof => {calls++; return proof;});
  }, calls:() => calls};
}

test("two bound final turns reach the isolated sink once", async t => {
  const f = fixture(t);
  assert.equal((await f.run()).receipts.length, 2);
  await assert.rejects(f.run(), /EEXIST/);
  assert.equal(f.calls(), 1);
});
for (const fault of ["bad digest","wrong channel","steered","wrong citation","grant expired","author","same key","effects","same thread","writable","unavailable",
  "expired","revoked","partial","duplicate","swapped","running","tampered","plan changed","forged"]) {
  test("refuses " + fault, async t => {
    const f = fixture(t, fault);
    await assert.rejects(f.run(), /unconfirmed|offline/);
    assert.equal(f.calls(), 0);
  });
}
