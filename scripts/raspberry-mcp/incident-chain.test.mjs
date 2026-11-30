import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("./incident-chain/", import.meta.url));

// Synthetic stores in the real schema; incident-chain/chain-route.test.mjs is discovered on its own.
test("incident chain broker passes its synthetic suite", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_broker"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 7 tests/);
});

test("root operator pins exactly the reviewed sources of this repository", () => {
  const result = spawnSync("python3", ["-B", "install.py", "selftest"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).state, "sources_match");
});
