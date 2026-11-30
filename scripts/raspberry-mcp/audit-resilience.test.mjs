import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("./audit-resilience/", import.meta.url));

test("audit sink and operation_unavailable narrowing pass their suite", () => {
  const result = spawnSync(process.execPath, ["availability-route.test.mjs"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /availability route: all groups passed/);
});

test("root operator pins exactly the reviewed sources of this repository", () => {
  const result = spawnSync("python3", ["-B", "install.py", "selftest"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).state, "sources_match");
});
