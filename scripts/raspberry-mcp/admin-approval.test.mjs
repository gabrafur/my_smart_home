import { nestedDiscovery } from "../affected-python.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const folder = fileURLToPath(new URL("./admin-approval/", import.meta.url));
const python = (prefix, file) => {
  const [command, ...args] = [...prefix, "python3", "-B", `${folder}${file}`];
  return spawnSync(command, args, { encoding: "utf8", timeout: 60000 });
};

test("administrative approval applies only the exact approved plan", t => {
  const run = process.env.AFFECTED_NONCE && process.env.PYTHONDONTWRITEBYTECODE === "1"
    ? nestedDiscovery(t, "scripts/raspberry-mcp/admin-approval/test_admin_approval.py")
    : python([], "test_admin_approval.py");
  assert.equal(run.status, 0, run.stderr);
});

// A release requires files owned by uid 0. A user namespace provides that without real root;
// GitHub runners forbid it, so CI uses its own sudo. Every path stays in a temporary folder.
test("a joint release installs its stages once and in order", () => {
  const ways = [["unshare", "-r"], ...(process.env.GITHUB_ACTIONS === "true" ? [["sudo", "-n"]] : [])];
  if (process.getuid() === 0) ways.unshift([]);
  const way = ways.find(([command, ...args]) => !command || spawnSync(command, [...args, "true"]).status === 0);
  assert.ok(way, "a user namespace is required");
  const run = python(way, "test_release.py");
  assert.equal(run.status, 0, run.stderr);
});

test("shared deployment queue preserves scope, order and receipts", () => {
  for (const filename of ["test_deployment_queue.py", "test_queue_entrypoints.py"]) {
    const run = python([], filename);
    assert.equal(run.status, 0, run.stderr);
  }
});

// Without this setting systemd kills Bash at its startup socket probe in the isolated phases.
test("denied calls return an error in every approval unit", () => {
  const unit = "raspberry-admin-approval-.service.d/50-denied-call-errno.conf";
  const settings = readFileSync(`${folder}${unit}`, "utf8").split("\n").filter(line => line && !line.startsWith("#"));
  assert.deepEqual(settings, ["[Service]", "SystemCallErrorNumber=EPERM"]);
  const program = readFileSync(`${folder}admin_approval.py`, "utf8");
  assert.match(program, /SystemCallFilter=~@network-io/);
  assert.match(program, /raspberry-admin-approval-/);
});
