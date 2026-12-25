import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("a review dossier is selected only when it validates and no round is open", () => {
  const file = fileURLToPath(new URL("./nodered-dossier/test_dossier.py", import.meta.url));
  const run = spawnSync("python3", ["-B", file], { encoding: "utf8", timeout: 60000 });
  assert.equal(run.status, 0, run.stderr);
});
