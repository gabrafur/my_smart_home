import test from "node:test";
import assert from "node:assert/strict";
import { createHandler, parseLine, COMMAND_TOPIC } from "./ha-bridge.mjs";

test("only lock and unlock reach the broker, as pause/resume by home_assistant", async () => {
  const seen = [];
  let clock = 0;
  let refreshed = 0;
  const handle = createHandler({ request: async (r) => { seen.push(r); return { ok: true, result: {} }; },
    refresh: async () => { refreshed += 1; }, now: () => clock, log: () => {} });
  assert.deepEqual(await handle("lock"), { ok: true });
  clock += 5000;
  assert.deepEqual(await handle("unlock"), { ok: true });
  assert.deepEqual(await handle("purge_test_items"), { ok: false, error: "unknown_command" });
  assert.deepEqual(seen, [{ verb: "pause", by: "home_assistant" }, { verb: "resume", by: "home_assistant" }]);
  assert.equal(refreshed, 2);
});

test("bursts are rate limited and broker refusals are reported", async () => {
  let clock = 0;
  const handle = createHandler({ request: async () => ({ ok: false, error: "unlock_required" }), now: () => clock, log: () => {} });
  assert.deepEqual(await handle("unlock"), { ok: false, error: "unlock_required" });
  clock += 1000;
  assert.deepEqual(await handle("unlock"), { ok: false, error: "rate_limited" });
});

test("subscriber lines are parsed strictly", () => {
  assert.deepEqual(parseLine('{"command":"lock"}'), { command: "lock" });
  assert.deepEqual(parseLine('{"command":"unlock"}'), { command: "unlock" });
  assert.deepEqual(parseLine('{"command":"status"}'), { ignored: true });
  assert.deepEqual(parseLine("not json"), { ignored: true });
  assert.deepEqual(parseLine('{"ready":true}'), { ready: true });
  assert.equal(COMMAND_TOPIC, "nodered/infrastructure/vault/command");
});
