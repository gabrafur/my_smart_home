import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("local Codex batch profile selection and readback", () => {
  const result = spawnSync("python3", ["-B", "-m", "unittest", "test_codex_batch.py"], {
    cwd: fileURLToPath(new URL(".", import.meta.url)), encoding: "utf8", timeout: 15000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
