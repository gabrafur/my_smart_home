import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("./maintenance-io-budget/", import.meta.url));

// Runs the drop-in contract suite so canonical validation covers it.
test("host collector drop-ins bound their runtime during maintenance", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_maintenance_io_budget"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /OK/);
});
