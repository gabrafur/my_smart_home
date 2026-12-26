import { nestedDiscovery } from "../affected-python.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("a review dossier is selected only when it validates and no round is open", t => {
  const file = fileURLToPath(new URL("./nodered-dossier/test_dossier.py", import.meta.url));
  const run = process.env.AFFECTED_NONCE && process.env.PYTHONDONTWRITEBYTECODE === "1"
    ? nestedDiscovery(t, "scripts/raspberry-mcp/nodered-dossier/test_dossier.py")
    : spawnSync("python3", ["-B", file], { encoding: "utf8", timeout: 60000 });
  assert.equal(run.status, 0, run.stderr);
});
