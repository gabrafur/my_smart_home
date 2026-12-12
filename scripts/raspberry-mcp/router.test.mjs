import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("./router/", import.meta.url));

// The broker suite uses a fake router in the firmware's reply format, so it needs no venv or network.
// router/router-route.test.mjs is discovered on its own by scripts/test-all.mjs.
test("household router broker passes its synthetic suite", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_broker"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const executed = /^Ran (\d+) tests in /m.exec(result.stderr);
  assert.ok(executed && Number(executed[1]) >= 22, result.stderr);
});
