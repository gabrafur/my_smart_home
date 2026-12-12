import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Runs the synthetic Python suite so the canonical validation covers it.
test("Node-RED container identity derivation and Docker CLI repin pass synthetic tests", () => {
  const cwd = fileURLToPath(new URL("./nodered-container-identity/", import.meta.url));
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_derive", "test_repin_docker"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 12 tests/);
});
