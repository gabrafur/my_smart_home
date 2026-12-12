import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("./host-ssd-smart/", import.meta.url));

// Runs the read-only SSD health collector suite (scripts/host-ssd-smart/test_collect.py) in canonical validation.
test("system SSD health collector passes its synthetic suite", () => {
  const result = spawnSync("python3", ["-B", "test_collect.py"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 9 tests/);
});
