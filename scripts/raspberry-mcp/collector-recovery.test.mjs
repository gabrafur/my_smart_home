import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Runs the synthetic suites of the collector recovery broker and the isolated MQTT probe in canonical validation.
// Python suite: scripts/raspberry-mcp/collector-recovery/test_broker.py
test("collector recovery keeps one incident, never repeats an uncertain operation and respects its limits", () => {
  const cwd = fileURLToPath(new URL("./collector-recovery/", import.meta.url));
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_broker"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const executed = /^Ran (\d+) tests in /m.exec(result.stderr);
  assert.ok(executed && Number(executed[1]) >= 11, result.stderr);
});

test("isolated MQTT probe proves the round trip and withheld device topics against a fake broker", () => {
  const cwd = fileURLToPath(new URL("../mqtt-probe/", import.meta.url));
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_probe"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 7 tests/);
});
