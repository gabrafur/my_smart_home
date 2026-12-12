import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("./ha-states/", import.meta.url));

// Runs the synthetic broker suite and the route test so canonical validation covers them.
// Python suite: scripts/raspberry-mcp/ha-states/test_broker.py
test("read-only Home Assistant state broker passes its synthetic suite", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_broker"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const executed = /^Ran (\d+) tests in /m.exec(result.stderr);
  assert.ok(executed && Number(executed[1]) >= 40, result.stderr);
});

test("read-only state route refuses unregistered entities", () => {
  const result = spawnSync(process.execPath, ["states-route.test.mjs"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});


test("Zigbee records and Node-RED error projections pass the synthetic suite", () => {
  const diagnostics = fileURLToPath(new URL("./household-diagnostics/", import.meta.url));
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_broker"], { cwd: diagnostics, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
