import test from "node:test";
import assert from "node:assert/strict";
import { collectVaultHealth, vaultState, publishVaultHealth, VAULT_HEALTH_TOPIC } from "./health-publisher.mjs";

const runner = (states) => (cmd, args) => {
  const [verb, unit] = args;
  const entry = states[unit] ?? {};
  return { status: 0, stdout: `${verb === "is-active" ? entry.active ?? "inactive" : entry.enabled ?? "disabled"}\n` };
};
const fixedNow = () => new Date("2026-12-05T12:00:00.000Z");

test("unlocked vault with active units yields a sanitized report", async () => {
  const report = await collectVaultHealth({
    now: fixedNow,
    run: runner({ "raspberry-vault-broker.service": { active: "active", enabled: "enabled" },
      "raspberry-vault-tunnel.service": { active: "active", enabled: "enabled" },
      "raspberry-vault-edge.service": { active: "active", enabled: "enabled" } }),
    query: async () => ({ ok: true, result: { unlocked: true, bw: "unlocked", unlocked_at: "x", idle_lock_at: "y",
      rotations: { pending_saved: 1, service_changed_unverified: 0, commit_failed_pending_preserved: 2 }, extra: "drop" } }),
  });
  assert.deepEqual(report, {
    schema_version: 1, checked_at: "2026-12-05T12:00:00.000Z",
    broker: { unit: "active", enabled: true }, tunnel: { unit: "active", enabled: true }, edge: { unit: "active", enabled: true },
    vault: { reachable: true, state: "unlocked", reason: null, locked_by: null },
    rotations: { pending_saved: 1, service_changed_unverified: 0, commit_failed_pending_preserved: 2 },
  });
});

test("lock states are normalized from the broker facts", () => {
  assert.equal(vaultState({ ok: true, result: { unlocked: false, bw: "unauthenticated" } }).state, "unauthenticated");
  assert.equal(vaultState({ ok: true, result: { unlocked: false, bw: "locked", expired_reason: "idle_timeout" } }).state, "session_expired");
  assert.equal(vaultState({ ok: true, result: { unlocked: false, bw: "locked", expired_reason: null } }).state, "locked");
  assert.deepEqual(vaultState(null), { reachable: false, state: "unknown", reason: "broker_unreachable", locked_by: null, rotations: null });
  const paused = vaultState({ ok: true, result: { unlocked: false, bw: "locked", expired_reason: "paused", locked_by: "home_assistant" } });
  assert.deepEqual([paused.state, paused.locked_by], ["locked", "home_assistant"]);
  assert.equal(vaultState({ ok: true, result: { unlocked: false, bw: "locked", expired_reason: "paused", locked_by: "claude" } }).locked_by, "claude");
  assert.equal(vaultState({ ok: true, result: { unlocked: false, bw: "locked", locked_by: "intruder" } }).locked_by, null);
  assert.equal(vaultState({ ok: false, error: "x" }).state, "unknown");
});

test("inactive broker is reported without querying the socket", async () => {
  let queried = false;
  const report = await collectVaultHealth({ now: fixedNow, run: runner({ "raspberry-vault-broker.service": { active: "failed" } }),
    query: async () => { queried = true; return null; } });
  assert.equal(queried, false);
  assert.equal(report.broker.unit, "failed");
  assert.equal(report.tunnel.enabled, false);
  assert.equal(report.edge.enabled, false);
  assert.equal(report.vault.state, "unknown");
});

test("publish uses the retained vault topic through the nodered container", () => {
  let seen;
  publishVaultHealth({ schema_version: 1 }, { run: (cmd, args) => { seen = [cmd, args]; return { status: 0 }; } });
  assert.equal(seen[0], "docker");
  assert.ok(seen[1].includes(`VAULT_HEALTH_TOPIC=${VAULT_HEALTH_TOPIC}`));
  assert.throws(() => publishVaultHealth({}, { run: () => ({ status: 1 }) }), /publish failed/);
});
