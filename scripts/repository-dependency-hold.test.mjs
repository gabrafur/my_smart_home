import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const source = path.dirname(fileURLToPath(import.meta.url));
const worker = "process-repository-dependency-update-request.sh";
const updater = "update-repository-dependency.mjs";
const request = "20261218T040000Z-51\njoi\n";

function fixture(t, pi = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dependency-hold-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  const write = (name, content) => fs.writeFileSync(file(name), content, { mode: 0o700 });
  const read = name => fs.readFileSync(file(name), "utf8");
  fs.mkdirSync(file("scripts"));
  fs.mkdirSync(file("homeassistant/.daily-update-trigger"), { recursive: true });
  fs.mkdirSync(file("nodered"));
  for (const script of [worker, updater, "run-resource-safe.sh", "request-host-repository-dependency-update.sh"]) {
    write("scripts/" + script, fs.readFileSync(path.join(source, script), "utf8")
      .replaceAll("/proc/device-tree/model", file("model"))
      .replaceAll("/sys/firmware/devicetree/base/model", file("model")));
  }
  write("model", pi ? "Raspberry Pi 5 Model B\0" : "PC");
  write("uname", "#!/bin/sh\necho generic\n");
  write("nodered/package.json", '{"overrides":{"joi":"1.0.0"}}');
  write("nodered/package-lock.json", "{}");
  write("forbidden", '#!/bin/sh\necho called >> "$ROOT/unexpected"\nexit 93\n');
  for (const command of ["git", "docker", "npm"]) fs.symlinkSync("forbidden", file(command));
  write("scripts/offsite-continuity.py", 'from pathlib import Path\nPath("unexpected").touch()\n');
  const env = { PATH: root + ":/usr/bin:/bin", ROOT: root, CI: "true",
    REPOSITORY_DEPENDENCY_NODE_BIN: process.execPath,
    REPOSITORY_DEPENDENCY_RESOURCE_SAFE_SCRIPT: file("forbidden") };
  const run = (cmd, args = [], extra = {}) => spawnSync(cmd, args, {
    cwd: root, encoding: "utf8", timeout: 4000, env: { ...env, ...extra },
  });
  const queue = "homeassistant/.daily-update-trigger/repository-dependency-";
  return { file, write, read, run, queue };
}

for (const slot of ["requested", "processing"]) {
  test("Pi retains " + slot + " and reports the deferral only once", t => {
    const { file, write, read, run, queue } = fixture(t);
    write(queue + slot, request);
    assert.equal(run(file("scripts/" + worker)).status, 75);
    const receipt = read(queue + "result");
    assert.match(receipt, /status=deferred request_id=20261218T040000Z-51 reason=residential_heavy_work_deferred exit_code=75/);
    const inode = fs.statSync(file(queue + "result")).ino;
    for (let i = 0; i < 3; i++) {
      assert.equal(run(file("scripts/" + worker)).status, 0);
      assert.equal(read(queue + slot), request);
      assert.equal(read(queue + "result"), receipt);
      assert.equal(fs.statSync(file(queue + "result")).ino, inode);
    }
    const again = run(file("scripts/request-host-repository-dependency-update.sh"), ["joi"],
      { DAILY_UPDATE_TRIGGER_DIR: file("homeassistant/.daily-update-trigger") });
    assert.match(again.stdout, /status=coalesced request_id=20261218T040000Z-51/);
    assert(!fs.existsSync(file("unexpected")));
  });
}

test("Pi blocks direct mutation but retains diagnostic audit and version selection", t => {
  const { file, write, read, run } = fixture(t);
  const args = [file("scripts/" + updater), "--package", "joi"];
  const blocked = run(process.execPath, args);
  assert.equal(blocked.status, 75, blocked.stderr);
  assert.match(blocked.stdout, /status=deferred .*reason=residential_heavy_work_deferred/);
  write("audit-only", `#!/bin/sh
case "$1" in
 audit) echo '{"vulnerabilities":{"joi":{"fixAvailable":true}}}';;
 view) echo '["1.0.1"]';;
 *) exec "$ROOT/forbidden";;
esac
`);
  const dry = run(process.execPath, [...args, "--dry-run"], { REPOSITORY_DEPENDENCY_NPM_BIN: file("audit-only") });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /status=eligible .*to=1.0.1/);
  assert.equal(read("nodered/package.json"), '{"overrides":{"joi":"1.0.0"}}');
  assert.equal(read("nodered/package-lock.json"), "{}");
  assert(!fs.existsSync(file("unexpected")));
});

test("PC continues through the existing audit", t => {
  const { file, write, run } = fixture(t, false);
  write("clean-audit", `#!/bin/sh
[ "$1" = audit ] || exec "$ROOT/forbidden"
echo '{"vulnerabilities":{}}'
`);
  const pc = run(process.execPath, [file("scripts/" + updater), "--package", "joi"],
    { REPOSITORY_DEPENDENCY_NPM_BIN: file("clean-audit") });
  assert.equal(pc.status, 0, pc.stderr);
  assert.match(pc.stdout, /status=current/);
  assert(!fs.existsSync(file("unexpected")));
});
