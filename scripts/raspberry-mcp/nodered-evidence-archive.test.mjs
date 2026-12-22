import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("closed Node-RED records leave the active journals without being lost", () => {
  const folder = fileURLToPath(new URL("./nodered-evidence-archive/", import.meta.url));
  const run = spawnSync("python3", ["-B", "-m", "unittest", "discover", "-s", folder, "-p", "test_*.py"], {
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(run.status, 0, run.stderr);
});
