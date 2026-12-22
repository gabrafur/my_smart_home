import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("administrative approval applies only the exact approved plan", () => {
  const folder = fileURLToPath(new URL("./admin-approval/", import.meta.url));
  const run = spawnSync("python3", ["-B", "-m", "unittest", "discover", "-s", folder, "-p", "test_*.py"], {
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(run.status, 0, run.stderr);
});
