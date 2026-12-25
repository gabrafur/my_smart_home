import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("the workstation installs only the package approved in Home Assistant, once", () => {
  const file = fileURLToPath(new URL("./pc-install/test_pc_install.py", import.meta.url));
  const run = spawnSync("python3", ["-B", file], { encoding: "utf8", timeout: 60000 });
  assert.equal(run.status, 0, run.stderr);
});
