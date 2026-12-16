import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Runs the synthetic Python suite so the canonical validation covers it.
test("Node-RED own admin session automatic cleanup selection passes its synthetic suite", () => {
  const cwd = fileURLToPath(new URL("./nodered-admin-session-cleanup/", import.meta.url));
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_auto_cleanup"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 3 tests/);
});

test("session cleanup leaves time for native proof within one timer interval", () => {
  const unit = readFileSync(new URL("./nodered-admin-session-cleanup/raspberry-nodered-admin-session-cleanup.service", import.meta.url), "utf8");
  const seconds = Number(unit.match(/^TimeoutStartSec=(\d+)$/m)?.[1]);
  assert.ok(seconds >= 240 && seconds < 600);
});
