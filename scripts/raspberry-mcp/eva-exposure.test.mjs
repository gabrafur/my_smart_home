import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("./eva-exposure/", import.meta.url));

// Runs the synthetic nightly-exposure suite so canonical validation covers it.
test("nightly Eva exposure reconcile passes its synthetic suite", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_reconcile"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 10 tests/);
});

test("sudo helper accepts no argument other than --dry-run", () => {
  const result = spawnSync("sh", ["smart-home-eva-exposure-reconcile", "--policy", "/tmp/x"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 64);
  assert.match(result.stdout, /reason=usage/);
});

test("root operator pins exactly the reviewed sources of this repository", () => {
  const result = spawnSync("python3", ["-B", "install.py", "selftest"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).state, "sources_match");
});
