import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("Eva thread origin, reconciliation and report-only retention", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "discover", "-s", "scripts", "-p", "test_eva_threads.py"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 8 tests/);
});
