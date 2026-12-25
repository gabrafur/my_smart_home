import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import { DELIVERY_STATES, compareFlows, deliveryState, readGap, summarizeGap } from "./flow-delivery-gap.mjs";

const tab = { id: "t", type: "tab", label: "avisos" };
const node = (id, extra = {}) => ({ id, type: "function", z: "t", func: "return msg;", x: 1, y: 1, wires: [[]], ...extra });

test("equal flows leave no gap, whatever the key or node order", () => {
  const reordered = { wires: [[]], y: 1, x: 1, func: "return msg;", z: "t", type: "function", id: "a" };
  assert.equal(summarizeGap(compareFlows([tab, node("a")], [reordered, tab])).pending, 0);
});

test("text changed, missing and extra nodes are named; layout is counted apart", () => {
  const gap = compareFlows([tab, node("a", { func: "new" }), node("b"), node("c", { x: 9 })], [tab, node("a"), node("c"), node("d")]);
  assert.deepEqual(gap.changed, [{ id: "a", tab: "avisos", fields: ["func"] }]);
  assert.deepEqual([gap.missing[0].id, gap.extra[0].id, gap.layout_only], ["b", "d", 1]);
  assert.deepEqual(summarizeGap(gap).tabs, [{ name: "avisos", nodes: 3 }]);
});

test("invalid flows are an error, never an empty gap", () => {
  assert.throws(() => compareFlows({}, [tab]), /flows_unreadable/);
  assert.throws(() => compareFlows([tab, tab], [tab]), /flows_invalid/);
});

test("a state needs every state before it", () => {
  assert.equal(deliveryState({}), "developed");
  assert.equal(deliveryState({ tested: true, deployed: true }), "tested", "deployment without publication or review is not accepted as proof");
  const deployed = { tested: true, published: true, reviewed: true, approved: true, deployed: true };
  assert.equal(deliveryState({ tested: true, published: true }), "published");
  assert.equal(deliveryState({ ...deployed, deployed: false }), "approved");
  assert.equal(deliveryState(deployed), "deployed");
  assert.equal(deliveryState({ ...deployed, awaiting_event: "next real alert" }), "awaiting_event");
  assert.equal(deliveryState({ ...deployed, validated: true, awaiting_event: "x" }), "validated");
  assert.equal(deliveryState({ ...deployed, blocked_reason: "review" }), "blocked");
  assert.equal(Object.keys(DELIVERY_STATES).length, 9);
});

test("the published side comes from the commit and the active side from the live file", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "delivery-gap-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root }).status, 0);
  fs.mkdirSync(path.join(root, "nodered"));
  const file = path.join(root, "nodered/flows.json");
  fs.writeFileSync(file, JSON.stringify([tab, node("a", { func: "published" })]));
  git("init", "-q"); git("add", "nodered/flows.json"); git("commit", "-qm", "flows");
  fs.writeFileSync(file, JSON.stringify([tab, node("a", { func: "still running" })]));
  assert.equal(readGap({ repoRoot: root, ref: "HEAD" }).gap.changed[0].id, "a");
  const snapshot = [tab, node("a", { func: "published" })];
  assert.equal(readGap({ repoRoot: root, ref: "HEAD", snapshot }).gap.changed.length, 0);
  assert.throws(() => readGap({ repoRoot: root, ref: "HEAD", snapshot: null }), /flows_unreadable/);
  assert.throws(() => readGap({ repoRoot: root, ref: "origin/main" }), /published_flows_unreadable/);
});
