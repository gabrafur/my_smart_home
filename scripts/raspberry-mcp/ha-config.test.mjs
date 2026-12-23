import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("the Home Assistant service account only reaches the allowed list", () => {
  const folder = fileURLToPath(new URL("./ha-config/", import.meta.url));
  const run = spawnSync("python3", ["-B", "-m", "unittest", "discover", "-s", folder, "-p", "test_*.py"], {
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(run.status, 0, run.stderr);
});
