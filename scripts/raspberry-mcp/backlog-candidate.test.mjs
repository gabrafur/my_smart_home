import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Python suite: scripts/raspberry-mcp/backlog-candidate/test_backlog.py
test("backlog MCP contract with isolated synthetic storage", () => {
  const cwd = fileURLToPath(new URL("./backlog-candidate/", import.meta.url));
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_backlog"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Number(result.stderr.match(/Ran (\d+) tests/)?.[1]) >= 42, result.stderr);
});

import {withBacklog} from "./backlog-candidate/route.mjs";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";

test("JSON-RPC discovery, confirmation, append and readback through the broker", {timeout:10000}, async () => {
  const cwd = fileURLToPath(new URL("./backlog-candidate/", import.meta.url));
  const child = spawn("python3", ["-B", "-u", "-c", `
import backlog as b, json, sys
with b.synthetic(b"- [ ] private sample\\n") as store:
    print(json.dumps(b.public_tools()))
    for line in sys.stdin:
        print(json.dumps(store.dispatch("tools/call", json.loads(line))))
`], {cwd, stdio:["pipe","pipe","inherit"]});
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const receive = async () => JSON.parse((await lines.next()).value);
  let approved = false, calls = 0;
  const prior = async ({id}) => ({jsonrpc:"2.0", id, result:{tools:[{name:"original"}]}});
  const broker = async input => {
    calls++;
    child.stdin.write(JSON.stringify(input)+"\n");
    return receive();
  };
  const route = withBacklog(prior, {allowed:()=>true, confirm:()=>approved, broker});
  const list = {jsonrpc:"2.0",id:1,method:"tools/list"};
  const invoke = (name, args) => route({jsonrpc:"2.0", id:2, method:"tools/call",params:{name,arguments:args}});
  try {
    assert.deepEqual((await route(list)).result.tools, [{name:"original"}, ...await receive()]);
    const denied = withBacklog(prior,{allowed:()=>false, confirm:()=>true,broker});
    assert.deepEqual(await denied(list),await prior(list));
    const read = {host:"raspberry",offset:0,limit:5,state:"open",expected_sha256:""};
    const rev = (await invoke("backlog_read",read)).result.structuredContent.sha256;
    const write = {host:"raspberry",title:"Synthetic sample",description:"Review integration.",
      priority:"P3",operation_id:"a".repeat(32),expected_sha256:rev};
    assert.equal((await invoke("backlog_append",write)).error.message,"confirmation_required");
    assert.equal(calls,1);
    approved = true;
    const receipt = (await invoke("backlog_append",write)).result.structuredContent;
    assert.equal(receipt.state,"committed");
    const search = await invoke("backlog_search",{...read,query:"integration",expected_sha256:receipt.after});
    const [item] = search.result.structuredContent.items;
    const details = await invoke("backlog_get",{host:"raspberry",item_id:item.item_id,expected_sha256:receipt.after});
    assert.deepEqual(details.result.structuredContent.item,item);
    assert.equal(item.item_id,write.operation_id);
  } finally {
    const closed = once(child, "close");
    child.stdin.end();
    await closed;
  }
});
