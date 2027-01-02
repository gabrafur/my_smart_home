#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const requestScript = path.join(scriptsDir, "request-host-daily-update.sh");
const readScript = path.join(scriptsDir, "read-host-daily-update-result.sh");
const processScript = path.join(scriptsDir, "process-daily-update-request.sh");
const requestStageScript = path.join(scriptsDir, "request-host-update-stage.sh");
const readStageScript = path.join(scriptsDir, "read-host-update-stage-result.sh");
const processStageScript = path.join(scriptsDir, "process-update-stage-request.sh");
const runScript = path.join(scriptsDir, "run-daily-host-update.sh");
const updateCodexCli = path.join(scriptsDir, "update-codex-cli.sh");
const dietpiScript = path.join(scriptsDir, "dietpi-daily-upgrade.sh");
const installBridge = path.join(scriptsDir, "install-daily-update-nodered-bridge.sh");
const installHelper = path.join(scriptsDir, "install-dietpi-daily-upgrade-helper.sh");
const requestKiaUpdate = path.join(scriptsDir, "request-host-kia-uvo-update-check.sh");
const readKiaUpdate = path.join(scriptsDir, "read-host-kia-uvo-update-result.sh");
const processKiaUpdate = path.join(scriptsDir, "process-kia-uvo-update-request.sh");
const readKiaCodexMerge = path.join(scriptsDir, "read-kia-uvo-codex-merge-result.sh");
const readKiaPromotion = path.join(scriptsDir, "read-kia-uvo-promotion-result.sh");
const requestAlexaMediaUpdate = path.join(scriptsDir, "request-host-alexa-media-update.sh");
const readAlexaMediaUpdate = path.join(scriptsDir, "read-host-alexa-media-update-result.sh");
const processAlexaMediaUpdate = path.join(scriptsDir, "process-alexa-media-update-request.sh");

function imageGitFixture(directory) {
  const root = path.join(directory, "repo");
  const remote = path.join(directory, "remote.git");
  const scripts = path.join(root, "scripts");
  const log = path.join(root, ".git-backup.log");
  const meminfo = path.join(directory, "meminfo");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(GIT_|SSH_|DAILY_|BASH_ENV$|ENV$)/.test(name)));
  Object.assign(env, {
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    DAILY_UPDATE_MEMINFO: meminfo,
    DAILY_UPDATE_READINESS_SCRIPT: path.join(directory, "readiness-report.mjs"),
    DOCKER_UPDATE_SCRIPT: path.join(scripts, "docker-auto-update.mjs"),
  });
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(path.join(root, "demo", "stack"), { recursive: true });
  fs.writeFileSync(meminfo, "MemAvailable: 4194304 kB\n");
  fs.writeFileSync(env.DOCKER_UPDATE_SCRIPT, "// Fixture entry point handled by mock-node.\n");
  fs.writeFileSync(path.join(root, ".gitignore"), "/.git-backup.*\n");
  for (const file of ["docker-compose.yml", "demo/stack/compose.yml"]) {
    fs.writeFileSync(path.join(root, file), "services: {}\n");
  }
  fs.copyFileSync(path.join(scriptsDir, "git-backup.sh"), path.join(scripts, "git-backup.sh"));
  fs.writeFileSync(path.join(scripts, "security-scan.sh"), '#!/bin/sh\n[ "${SCAN_MODE:-}" != failed ]\n');
  fs.writeFileSync(path.join(scripts, "git-publication-evidence.py"), "pass\n");
  fs.writeFileSync(path.join(scripts, "run-resource-safe.sh"), `#!/bin/sh
case "${"$"}{GUARD_MODE:-}" in
  pending) echo 'resource-safe: refusing validation; full validation requires an isolated PC or CI'; exit 1 ;;
  unavailable) exit 127 ;;
esac
`, { mode: 0o755 });
  git("init", "--template=", "--initial-branch=main", ".");
  git("init", "--template=", "--initial-branch=main", "--bare", remote);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("add", ".");
  git("commit", "-m", "fixture");
  git("remote", "add", "origin", remote);
  git("push", "origin", "main");
  return { root, remote, log, env, git };
}

test("Node-RED requests are coalesced and expose the final host result", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "daily-update-request-test-"));
  const triggerDir = path.join(fixture, "trigger");
  const updater = path.join(fixture, "update.sh");
  const calls = path.join(fixture, "calls");
  fs.mkdirSync(triggerDir);
  fs.writeFileSync(updater, `#!/bin/sh\nprintf 'called\\n' >> "${calls}"\nprintf 'dietpi_exit=0 containers_exit=0\\n' > "$DAILY_UPDATE_DETAIL_FILE"\n`);
  fs.chmodSync(updater, 0o755);
  const env = {
    ...process.env,
    DAILY_UPDATE_TRIGGER_DIR: triggerDir,
    HOST_DAILY_UPDATE_SCRIPT: updater,
  };

  const first = spawnSync(requestScript, [], { encoding: "utf8", env });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /status=accepted/);
  assert.equal(fs.statSync(path.join(triggerDir, "requested")).mode & 0o060, 0o060);
  const requestId = fs.readFileSync(path.join(triggerDir, "requested"), "utf8").trim();

  const second = spawnSync(requestScript, [], { encoding: "utf8", env });
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, new RegExp(`status=coalesced request_id=${requestId}`));

  const processed = spawnSync(processScript, [], { encoding: "utf8", env });
  assert.equal(processed.status, 0, processed.stderr);
  assert.equal(fs.readFileSync(calls, "utf8"), "called\n");
  const read = spawnSync(readScript, [], { encoding: "utf8", env });
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, new RegExp(`status=success request_id=${requestId}`));
  assert.equal(fs.statSync(path.join(triggerDir, "result")).mode & 0o060, 0o060);
  assert.match(read.stdout, /dietpi_exit=0 containers_exit=0/);
  assert.equal(spawnSync(processScript, [], { encoding: "utf8", env }).status, 0);
  assert.equal(fs.readFileSync(calls, "utf8"), "called\n");
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("staged bridges isolate off-site backup and every host update stage", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "staged-update-request-test-"));
  const triggerDir = path.join(fixture, "trigger");
  const updater = path.join(fixture, "update.sh");
  const calls = path.join(fixture, "calls");
  fs.mkdirSync(triggerDir);
  fs.writeFileSync(updater, `#!/bin/sh
printf '%s\\n' "$1" >> "${calls}"
case "$1" in
  codex-cli) echo 'stage=codex-cli stage_exit=0 codex-cli-update status=success action=current from=1.0.0 to=1.0.0 mode=production' ;;
  raspberry-vault) echo 'stage=raspberry-vault stage_exit=0 vault=current node_from=v22.1.2 node_to=v22.1.2 cli_from=2026.1.0 cli_to=2026.1.0 check=skipped rollback=not_required reason=none mode=production' ;;
  *) echo "stage=$1 stage_exit=0" ;;
esac > "$DAILY_UPDATE_DETAIL_FILE"
`);
  fs.chmodSync(updater, 0o755);
  const env = {
    ...process.env,
    DAILY_UPDATE_TRIGGER_DIR: triggerDir,
    HOST_UPDATE_STAGE_SCRIPT: updater,
  };

  for (const stage of ["offsite-backup", "dietpi", "home-assistant-core", "containers", "codex-cli", "eva-exposure", "codex-models", "tailscale", "raspberry-vault"]) {
    const requested = spawnSync(requestStageScript, [stage], { encoding: "utf8", env });
    assert.equal(requested.status, 0, requested.stderr);
    assert.match(requested.stdout, new RegExp(`stage=${stage} status=accepted`));
    const duplicate = spawnSync(requestStageScript, [stage], { encoding: "utf8", env });
    assert.equal(duplicate.status, 0, duplicate.stderr);
    assert.match(duplicate.stdout, new RegExp(`stage=${stage} status=coalesced`));
    const processed = spawnSync(processStageScript, [stage], { encoding: "utf8", env });
    assert.equal(processed.status, 0, processed.stderr);
    const read = spawnSync(readStageScript, [stage], { encoding: "utf8", env });
    assert.equal(read.status, 0, read.stderr);
    assert.match(read.stdout, new RegExp(`host-update stage=${stage} status=success`));
    assert.match(read.stdout, /stage_exit=0/);
  }
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), [
    "offsite-backup", "dietpi", "home-assistant-core", "containers", "codex-cli", "eva-exposure", "codex-models", "tailscale", "raspberry-vault",
  ]);
  assert.equal(spawnSync(requestStageScript, ["invalid"], { encoding: "utf8", env }).status, 64);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("CLI receipts are private to the invocation and incomplete or crossed success is rejected", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stage-receipts-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const updater = path.join(dir, "fixture");
  fs.writeFileSync(updater, `#!/bin/sh
test "$DAILY_UPDATE_DETAIL_FILE" != "$DAILY_UPDATE_TRIGGER_DIR/$1-detail" || exit 11
if [ -n "$RECEIPT" ]; then echo "$RECEIPT" > "$DAILY_UPDATE_DETAIL_FILE"; fi
exit "$CODE"
`, {mode:0o700});
  const cli = "stage=codex-cli stage_exit=0 codex-cli-update status=success action=updated from=1.0.0 to=1.1.0 remote_restart=completed mode=production";
  const vault = "stage=raspberry-vault stage_exit=0 vault=updated node_from=v22.1.2 node_to=v22.1.2 cli_from=2026.1.0 cli_to=2026.1.0 check=ok rollback=not_required reason=none mode=production";
  const run = (stage, receipt, expected, code=0) => {
    fs.writeFileSync(path.join(dir, stage+"-requested"), "fixture-1\n");
    fs.writeFileSync(path.join(dir, stage+"-detail"), cli);
    const r = spawnSync(processStageScript, [stage], {encoding:"utf8", env:{...process.env,
      DAILY_UPDATE_TRIGGER_DIR:dir, HOST_UPDATE_STAGE_SCRIPT:updater, RECEIPT:receipt, CODE:String(code)}});
    assert.equal(r.status, expected, r.stderr + receipt);
    const line = fs.readFileSync(path.join(dir, stage+"-result"), "utf8");
    assert.ok(line.includes("request_id=fixture-1"));
    if (expected === 70 && code === 0) assert.match(line, /status=failed .*reason=stage_receipt_invalid/);
    if (!expected) assert.ok(line.includes(receipt));
    assert.equal(fs.readdirSync(dir).some(f=>f.startsWith(".")), false);
    if (expected !== 75) {
      fs.writeFileSync(path.join(dir,stage+"-processing"),"fixture-1\n");
      const replay = spawnSync(processStageScript,[stage],{env:{...process.env,DAILY_UPDATE_TRIGGER_DIR:dir,HOST_UPDATE_STAGE_SCRIPT:updater,CODE:"11"}});
      assert.equal(replay.status,0);
      assert.equal(fs.readFileSync(path.join(dir,stage+"-result"),"utf8"),line);
      assert.equal(fs.existsSync(path.join(dir,stage+"-processing")),false);
    }
    return line;
  };
  for (const bad of ["", vault, cli+"\n"+cli, cli.replace(" remote_restart=completed",""),
    cli.replace("action=updated","action=restarted"), cli.replace("1.1.0","1.0.0"), cli.replace("1.1.0","error")]) run("codex-cli",bad,70);
  for (const bad of [cli, vault.replace("check=ok","check=failed"), vault.replace("vault=updated","vault=failed"),
      vault.replace("v22","v23"), vault.replace("cli_to=2026","cli_to=2025"),
      vault.replace("reason=none","reason=unknown")]) run("raspberry-vault",bad,70);
  run("codex-cli",cli,0);
  run("codex-cli",cli.replace("updated","restarted").replace("1.0.0","1.1.0"),0);
  run("raspberry-vault",vault,0);
  assert.match(run("raspberry-vault","stage=raspberry-vault stage_exit=70 vault=failed rollback=verified",70,70), /rollback=verified/);
  assert.match(run("codex-cli","",75,75), /status=deferred/);
  assert.equal(fs.readFileSync(path.join(dir,"codex-cli-requested"),"utf8"),"fixture-1\n");
  const crossed = path.join(dir, "codex-cli-detail");
  fs.writeFileSync(crossed, "original");
  assert.equal(spawnSync(runScript, ["raspberry-vault","--dry-run"], {env:{...process.env,DAILY_UPDATE_DETAIL_FILE:crossed}}).status,64);
  assert.equal(fs.readFileSync(crossed,"utf8"),"original");
  for (const stage of ["codex-cli","raspberry-vault"]) {
    const pending = path.join(dir,stage+"-processing");
    fs.writeFileSync(pending,"interrupted\n");
    const env = {...process.env,DAILY_UPDATE_TRIGGER_DIR:dir,HOST_UPDATE_STAGE_SCRIPT:updater,
      DAILY_UPDATE_SUDO_BIN:updater,CODEX_CLI_UPDATE_SCRIPT:updater,DAILY_UPDATE_MEMINFO:path.join(dir,"mem"),
      DAILY_UPDATE_DETAIL_FILE:path.join(dir,"detail"),CODE:"0"};
    assert.equal(spawnSync(processStageScript,[stage],{env}).status,70);
    assert.match(fs.readFileSync(path.join(dir,stage+"-result"),"utf8"),/request_id=interrupted .*maintenance_receipt_missing/);
    fs.writeFileSync(path.join(dir,"mem"),"MemAvailable: 4194304 kB\n");
    const body = (stage === "codex-cli" ? cli : vault).split(" stage_exit=0 ")[1].replace(" mode=production","");
    fs.writeFileSync(updater, "#!/bin/sh\necho '" + body + "'\necho 'status=failed'\n");
    assert.equal(spawnSync(runScript,[stage],{env}).status,70);
    assert.match(fs.readFileSync(env.DAILY_UPDATE_DETAIL_FILE,"utf8"),/reason=stage_receipt_invalid/);
    if (stage === "raspberry-vault") {
      fs.writeFileSync(updater, "#!/bin/sh\necho '" + body + " status=failed'\n");
      assert.equal(spawnSync(runScript,[stage],{env}).status,70);
    }
  }
});

test("a staged resource deferral preserves the exact stage request for retry", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "staged-update-deferred-test-"));
  const triggerDir = path.join(fixture, "trigger");
  const updater = path.join(fixture, "update.sh");
  const attempts = path.join(fixture, "attempts");
  fs.mkdirSync(triggerDir);
  fs.writeFileSync(path.join(triggerDir, "home-assistant-core-requested"), "core-request-75\n");
  fs.writeFileSync(
    updater,
    `#!/bin/sh\ncount=$(cat "${attempts}" 2>/dev/null || echo 0)\ncount=$((count + 1))\nprintf '%s\\n' "$count" > "${attempts}"\n[ "$count" -gt 1 ] || exit 75\nprintf 'stage=%s stage_exit=0\\n' "$1" > "$DAILY_UPDATE_DETAIL_FILE"\n`,
  );
  fs.chmodSync(updater, 0o755);
  const env = { ...process.env, DAILY_UPDATE_TRIGGER_DIR: triggerDir, HOST_UPDATE_STAGE_SCRIPT: updater };

  const deferred = spawnSync(processStageScript, ["home-assistant-core"], { encoding: "utf8", env });
  assert.equal(deferred.status, 75);
  assert.ok(fs.existsSync(path.join(triggerDir, "home-assistant-core-requested")));
  assert.match(fs.readFileSync(path.join(triggerDir, "home-assistant-core-result"), "utf8"), /status=deferred/);

  const retried = spawnSync(processStageScript, ["home-assistant-core"], { encoding: "utf8", env });
  assert.equal(retried.status, 0, retried.stderr);
  assert.match(fs.readFileSync(path.join(triggerDir, "home-assistant-core-result"), "utf8"), /status=success/);
  assert.ok(!fs.existsSync(path.join(triggerDir, "home-assistant-core-requested")));
  assert.ok(!fs.existsSync(path.join(triggerDir, "home-assistant-core-processing")));
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("a failed staged update is terminal and does not run another surface", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "staged-update-failure-test-"));
  const triggerDir = path.join(fixture, "trigger");
  const updater = path.join(fixture, "update.sh");
  const calls = path.join(fixture, "calls");
  fs.mkdirSync(triggerDir);
  fs.writeFileSync(path.join(triggerDir, "containers-requested"), "containers-failed\n");
  fs.writeFileSync(updater, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${calls}"\nexit 23\n`);
  fs.chmodSync(updater, 0o755);
  const env = { ...process.env, DAILY_UPDATE_TRIGGER_DIR: triggerDir, HOST_UPDATE_STAGE_SCRIPT: updater };

  const failed = spawnSync(processStageScript, ["containers"], { encoding: "utf8", env });
  assert.equal(failed.status, 23);
  assert.equal(fs.readFileSync(calls, "utf8"), "containers\n");
  assert.match(fs.readFileSync(path.join(triggerDir, "containers-result"), "utf8"), /status=failed/);
  assert.match(fs.readFileSync(path.join(triggerDir, "containers-result"), "utf8"), /exit_code=23/);
  assert.ok(!fs.existsSync(path.join(triggerDir, "containers-requested")));
  assert.ok(!fs.existsSync(path.join(triggerDir, "containers-processing")));
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("a resource deferral retains the daily update request for retry", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "daily-update-deferred-test-"));
  const triggerDir = path.join(fixture, "trigger");
  const updater = path.join(fixture, "update.sh");
  const attempts = path.join(fixture, "attempts");
  fs.mkdirSync(triggerDir);
  fs.writeFileSync(path.join(triggerDir, "requested"), "request-75\n");
  fs.writeFileSync(
    updater,
    `#!/bin/sh\ncount=$(cat "${attempts}" 2>/dev/null || echo 0)\ncount=$((count + 1))\nprintf '%s\\n' "$count" > "${attempts}"\n[ "$count" -gt 1 ] || exit 75\n`,
  );
  fs.chmodSync(updater, 0o755);
  const env = { ...process.env, DAILY_UPDATE_TRIGGER_DIR: triggerDir, HOST_DAILY_UPDATE_SCRIPT: updater };

  const deferred = spawnSync(processScript, [], { encoding: "utf8", env });
  assert.equal(deferred.status, 75);
  assert.ok(fs.existsSync(path.join(triggerDir, "requested")));
  assert.match(fs.readFileSync(path.join(triggerDir, "result"), "utf8"), /status=deferred/);

  const retried = spawnSync(processScript, [], { encoding: "utf8", env });
  assert.equal(retried.status, 0, retried.stderr);
  assert.match(fs.readFileSync(path.join(triggerDir, "result"), "utf8"), /status=success/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("a failed host update records a terminal result without an infinite retry", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "daily-update-failure-test-"));
  const triggerDir = path.join(fixture, "trigger");
  const updater = path.join(fixture, "update.sh");
  fs.mkdirSync(triggerDir);
  fs.writeFileSync(path.join(triggerDir, "requested"), "request-failed\n");
  fs.writeFileSync(updater, "#!/bin/sh\nexit 23\n");
  fs.chmodSync(updater, 0o755);
  const result = spawnSync(processScript, [], {
    encoding: "utf8",
    env: { ...process.env, DAILY_UPDATE_TRIGGER_DIR: triggerDir, HOST_DAILY_UPDATE_SCRIPT: updater },
  });
  assert.equal(result.status, 23);
  assert.match(fs.readFileSync(path.join(triggerDir, "result"), "utf8"), /status=failed/);
  assert.match(fs.readFileSync(path.join(triggerDir, "result"), "utf8"), /exit_code=23/);
  assert.ok(!fs.existsSync(path.join(triggerDir, "requested")));
  assert.ok(!fs.existsSync(path.join(triggerDir, "processing")));
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("Node-RED Kia requests run only the safe checker and expose a sanitized result", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-update-request-test-"));
  const triggerDir = path.join(fixture, "trigger");
  const fakeNode = path.join(fixture, "node");
  const fakeUpdater = path.join(fixture, "kia-uvo-safe-update.mjs");
  const calls = path.join(fixture, "calls");
  fs.mkdirSync(triggerDir);
  fs.writeFileSync(fakeUpdater, "fixture\n");
  fs.writeFileSync(fakeNode, `#!/bin/sh\nprintf '%s|%s|%s\\n' "$2" "$3" "$4" >> "${calls}"\nif [ "$2" = "status" ]; then\n  echo 'kia-uvo-update status=conflict installed_version=3.10.1 latest_version=v3.13.0 patch_state=conflict conflicts=1 checked_at=2026-08-31T13:30:04.072Z'\nfi\n`);
  fs.chmodSync(fakeNode, 0o755);
  const env = {
    ...process.env,
    DAILY_UPDATE_TRIGGER_DIR: triggerDir,
    KIA_UVO_UPDATE_NODE_BIN: fakeNode,
    KIA_UVO_UPDATE_SCRIPT: fakeUpdater,
  };

  const rejected = spawnSync(requestKiaUpdate, ["install:v3.13.0;invalid"], { encoding: "utf8", env });
  assert.equal(rejected.status, 64);
  const request = spawnSync(requestKiaUpdate, ["audit:v3.13.0"], { encoding: "utf8", env });
  assert.equal(request.status, 0, request.stderr);
  assert.match(request.stdout, /status=accepted.*mode=audit.*target=v3\.13\.0/);
  assert.equal(fs.statSync(path.join(triggerDir, "kia-uvo-requested")).mode & 0o060, 0o060);
  const upgraded = spawnSync(requestKiaUpdate, ["install:v3.13.0"], { encoding: "utf8", env });
  assert.equal(upgraded.status, 0, upgraded.stderr);
  assert.match(upgraded.stdout, /status=accepted.*mode=install.*target=v3\.13\.0.*reason=upgraded/);
  const duplicate = spawnSync(requestKiaUpdate, ["audit:v3.13.0"], { encoding: "utf8", env });
  assert.equal(duplicate.status, 0, duplicate.stderr);
  assert.match(duplicate.stdout, /status=coalesced.*mode=install.*target=v3\.13\.0/);

  const processed = spawnSync(processKiaUpdate, [], { encoding: "utf8", env });
  assert.equal(processed.status, 0, processed.stderr);
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), [
    "check|--target|v3.13.0",
    "status||",
  ]);
  const read = spawnSync(readKiaUpdate, [], { encoding: "utf8", env });
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, /status=conflict/);
  assert.match(read.stdout, /request_id=/);
  assert.match(read.stdout, /mode=install/);
  assert.match(read.stdout, /latest_version=v3\.13\.0/);
  assert.equal(fs.statSync(path.join(triggerDir, "kia-uvo-result")).mode & 0o060, 0o060);
  assert.doesNotMatch(read.stdout, /private|message=/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("Node-RED Alexa Media requests preserve the exact target and sanitize the result", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "alexa-media-update-request-test-"));
  const triggerDir = path.join(fixture, "trigger");
  const fakeNode = path.join(fixture, "node");
  const fakeUpdater = path.join(fixture, "alexa-media-safe-update.mjs");
  const calls = path.join(fixture, "calls");
  fs.mkdirSync(triggerDir);
  fs.writeFileSync(fakeUpdater, "fixture\n");
  fs.writeFileSync(fakeNode, `#!/bin/sh\nprintf '%s|%s|%s\\n' "$2" "$3" "$4" >> "${calls}"\nif [ "$2" = "status" ]; then\n  echo 'alexa-media-update status=success target=v5.16.1 patch_state=absorbed checked_at=2026-09-14T13:30:04.072Z'\nfi\n`);
  fs.chmodSync(fakeNode, 0o755);
  const env = {
    ...process.env,
    DAILY_UPDATE_TRIGGER_DIR: triggerDir,
    ALEXA_MEDIA_UPDATE_NODE_BIN: fakeNode,
    ALEXA_MEDIA_UPDATE_SCRIPT: fakeUpdater,
  };

  const rejected = spawnSync(requestAlexaMediaUpdate, ["v5.16.1;invalid"], { encoding: "utf8", env });
  assert.equal(rejected.status, 64);
  assert.ok(!fs.existsSync(path.join(triggerDir, "alexa-media-requested")));
  const request = spawnSync(requestAlexaMediaUpdate, ["v5.16.1"], { encoding: "utf8", env });
  assert.equal(request.status, 0, request.stderr);
  assert.match(request.stdout, /status=accepted target=v5\.16\.1/);
  const duplicate = spawnSync(requestAlexaMediaUpdate, ["v5.16.1"], { encoding: "utf8", env });
  assert.equal(duplicate.status, 0, duplicate.stderr);
  assert.match(duplicate.stdout, /status=coalesced target=v5\.16\.1/);

  const processed = spawnSync(processAlexaMediaUpdate, [], { encoding: "utf8", env });
  assert.equal(processed.status, 0, processed.stderr);
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), [
    "apply|--target|v5.16.1",
    "status||",
  ]);
  const read = spawnSync(readAlexaMediaUpdate, [], { encoding: "utf8", env });
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, /status=success target=v5\.16\.1/);
  assert.match(read.stdout, /request_id=/);
  assert.doesNotMatch(read.stdout, /private|patch_state/);
  assert.ok(read.stdout.endsWith(" checked_at=2026-09-14T13:30:04.072Z\n"));
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("the Kia Codex merge reader exposes a safe terminal lifecycle", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-codex-merge-result-test-"));
  const statusPath = path.join(fixture, "status.json");
  fs.writeFileSync(statusPath, JSON.stringify({
    state: "failed",
    target: "v3.12.0",
    reason: "authentication detail must not reach Node-RED",
    reason_code: "codex_authentication_failed",
    failure_stage: "codex_authentication",
    updated_at: "2026-09-09T12:00:19.820Z",
  }));
  const result = spawnSync(readKiaCodexMerge, [], {
    encoding: "utf8",
    env: { ...process.env, KIA_UVO_MERGE_STATUS_PATH: statusPath },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /state=failed target=v3\.12\.0/);
  assert.match(result.stdout, /updated_at=2026-09-09T12:00:19.820Z/);
  assert.match(result.stdout, /reason_code=codex_authentication_failed/);
  assert.match(result.stdout, /failure_stage=codex_authentication/);
  assert.doesNotMatch(result.stdout, /authentication detail/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("the Kia promotion reader exposes only the safe host lifecycle", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-promotion-result-test-"));
  const statusPath = path.join(fixture, "promotion-status.json");
  fs.writeFileSync(statusPath, JSON.stringify({
    state: "completed",
    target: "v3.12.0",
    reason: "host runtime detail must not reach Node-RED",
    reason_code: "host runtime detail must not reach Node-RED",
    updated_at: "2026-09-09T12:01:19.820Z",
  }));
  const result = spawnSync(readKiaPromotion, [], {
    encoding: "utf8",
    env: { ...process.env, KIA_UVO_PROMOTION_PUBLIC_STATUS_PATH: statusPath },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /state=completed target=v3\.12\.0/);
  assert.match(result.stdout, /updated_at=2026-09-09T12:01:19.820Z/);
  assert.doesNotMatch(result.stdout, /host runtime|reason=/);
  assert.match(result.stdout, /reason_code=none/);
  fs.writeFileSync(statusPath, JSON.stringify({ state: "applied_pending_git", target: "v3.12.0", reason_code: "working_tree_changed", reason: "private host detail" }));
  const pending = spawnSync(readKiaPromotion, [], {
    encoding: "utf8", env: { ...process.env, KIA_UVO_PROMOTION_PUBLIC_STATUS_PATH: statusPath },
  });
  assert.equal(pending.status, 0);
  assert.match(pending.stdout, /reason_code=working_tree_changed/);
  assert.doesNotMatch(pending.stdout, /private host detail/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("the host cycle runs DietPi before container reconciliation", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "daily-host-update-order-test-"));
  const calls = path.join(fixture, "calls");
  const sudo = path.join(fixture, "sudo");
  const helper = path.join(fixture, "dietpi-helper");
  const node = path.join(fixture, "node");
  const dockerUpdater = path.join(fixture, "docker-auto-update.mjs");
  const dietpiStatus = path.join(fixture, "dietpi-status");
  const detail = path.join(fixture, "detail");
  fs.writeFileSync(sudo, `#!/bin/sh\n[ "$1" = "-n" ] && shift\n"$@"\n`);
  fs.writeFileSync(helper, `#!/bin/sh\nprintf 'dietpi\\n' >> "${calls}"\n`);
  fs.writeFileSync(node, `#!/bin/sh\nprintf 'containers:%s\\n' "$*" >> "${calls}"\n`);
  fs.writeFileSync(dockerUpdater, "fixture\n");
  for (const file of [sudo, helper, node]) fs.chmodSync(file, 0o755);
  const result = spawnSync(runScript, [], {
    encoding: "utf8",
    env: {
      ...process.env,
      DAILY_UPDATE_SUDO_BIN: sudo,
      DIETPI_UPDATE_HELPER: helper,
      DAILY_UPDATE_NODE_BIN: node,
      DOCKER_UPDATE_SCRIPT: dockerUpdater,
      DIETPI_UPDATE_STATUS_FILE: dietpiStatus,
      DAILY_UPDATE_DETAIL_FILE: detail,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), [
    "dietpi",
    `containers:${dockerUpdater} daily`,
  ]);
  assert.equal(fs.readFileSync(detail, "utf8").trim(), "dietpi_exit=0 dietpi_stage=unknown containers_exit=0");
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("dry-run never invokes sudo and keeps the container updater non-mutating", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "daily-host-update-dry-run-test-"));
  const calls = path.join(fixture, "calls");
  const sudo = path.join(fixture, "sudo");
  const node = path.join(fixture, "node");
  const dockerUpdater = path.join(fixture, "docker-auto-update.mjs");
  fs.writeFileSync(sudo, `#!/bin/sh\nprintf 'sudo\\n' >> "${calls}"\nexit 99\n`);
  fs.writeFileSync(node, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${calls}"\n`);
  fs.writeFileSync(dockerUpdater, "fixture\n");
  fs.chmodSync(sudo, 0o755);
  fs.chmodSync(node, 0o755);
  const result = spawnSync(runScript, ["--dry-run"], {
    encoding: "utf8",
    env: {
      ...process.env,
      DAILY_UPDATE_SUDO_BIN: sudo,
      DAILY_UPDATE_NODE_BIN: node,
      DOCKER_UPDATE_SCRIPT: dockerUpdater,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(calls, "utf8").trim(), `${dockerUpdater} daily --dry-run`);
  assert.match(result.stdout, /dry-run: .* -n .*dietpi/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("each host stage invokes only its own updater", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "host-update-stage-isolation-test-"));
  const calls = path.join(fixture, "calls");
  const sudo = path.join(fixture, "sudo");
  const helper = path.join(fixture, "dietpi-helper");
  const node = path.join(fixture, "node");
  const imageGit = imageGitFixture(fixture);
  const dockerUpdater = imageGit.env.DOCKER_UPDATE_SCRIPT;
  const codexUpdater = path.join(fixture, "update-codex-cli.sh");
  const offsiteBackup = path.join(fixture, "offsite-backup.mjs");
  const evaHelper = path.join(fixture, "eva-exposure-helper");
  const codexModels = path.join(fixture, "codex-models.mjs");
  const tailscaleHelper = path.join(fixture, "tailscale-helper");
  fs.writeFileSync(codexModels, "fixture\n");
  fs.writeFileSync(tailscaleHelper, `#!/bin/sh\nprintf 'tailscale %s\\n' "$*" >> "${calls}"\necho 'tailscale=current from=1.106.3 to=1.106.3 backend=running serve=unchanged rollback=not_required reason=none'\n`);
  fs.chmodSync(tailscaleHelper, 0o755);
  const vaultHelper = path.join(fixture, "vault-helper");
  fs.writeFileSync(vaultHelper, `#!/bin/sh\nprintf 'raspberry-vault %s\\n' "$*" >> "${calls}"\necho 'vault=current node_from=v22.23.5 node_to=v22.23.5 cli_from=2026.11.1 cli_to=2026.11.1 check=skipped rollback=not_required reason=none'\n`);
  fs.chmodSync(vaultHelper, 0o755);
  const meminfo = path.join(fixture, "meminfo");
  fs.writeFileSync(meminfo, "MemAvailable:    4194304 kB\n");
  fs.writeFileSync(evaHelper, `#!/bin/sh\nprintf 'eva-exposure %s\\n' "$*" >> "${calls}"\necho 'exposed=3 added=1 removed=0 excluded=2 changed=true rules=0123456789ab excluded_by_reason=presence:2'\n`);
  fs.chmodSync(evaHelper, 0o755);
  fs.writeFileSync(sudo, "#!/bin/sh\n[ \"$1\" = \"-n\" ] && shift\n\"$@\"\n");
  fs.writeFileSync(helper, `#!/bin/sh\nprintf 'dietpi\\n' >> "${calls}"\n`);
  fs.writeFileSync(node, `#!/bin/sh
printf '%s\\n' "$*" >> "${calls}"
if [ "$1" = "$DAILY_UPDATE_READINESS_SCRIPT" ]; then echo readiness=ok; exit 0; fi
case "$2" in
  home-assistant-core) echo 'image_homeassistant=current' >&3 ;;
  containers) echo '[now] run: bash scripts/git-backup.sh'; bash "$(dirname -- "$1")/git-backup.sh" || exit $?; echo 'image_portainer=converged image_mosquitto=current image_matter_server=current image_appdaemon=held image_nodered=held image_zigbee2mqtt=current' >&3 ;;
esac
`);
  fs.writeFileSync(codexUpdater, `#!/bin/sh\nprintf 'codex-cli\\n' >> "${calls}"\necho 'codex-cli-update status=success action=current from=1.0.0 to=1.0.0'\n`);
  fs.writeFileSync(offsiteBackup, "fixture\n");
  for (const file of [sudo, helper, node, codexUpdater]) fs.chmodSync(file, 0o755);
  const env = {
    ...imageGit.env,
    DAILY_UPDATE_SUDO_BIN: sudo,
    DIETPI_UPDATE_HELPER: helper,
    DAILY_UPDATE_NODE_BIN: node,
    DOCKER_UPDATE_SCRIPT: dockerUpdater,
    CODEX_CLI_UPDATE_SCRIPT: codexUpdater,
    OFFSITE_BACKUP_SCRIPT: offsiteBackup,
    EVA_EXPOSURE_HELPER: evaHelper,
    CODEX_MODELS_SCRIPT: codexModels,
    TAILSCALE_UPDATE_HELPER: tailscaleHelper,
    RASPBERRY_VAULT_UPDATE_HELPER: vaultHelper,
    DAILY_UPDATE_MEMINFO: meminfo,
    DAILY_UPDATE_READINESS_SCRIPT: path.join(fixture, "readiness-report.mjs"),
  };
  for (const stage of ["offsite-backup", "dietpi", "home-assistant-core", "containers", "codex-cli", "eva-exposure", "codex-models", "tailscale", "raspberry-vault"]) {
    const result = spawnSync(runScript, [stage], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), [
    `${offsiteBackup} daily-cycle`,
    path.join(fixture, "readiness-report.mjs"),
    "dietpi",
    path.join(fixture, "readiness-report.mjs"),
    `${dockerUpdater} home-assistant-core`,
    path.join(fixture, "readiness-report.mjs"),
    `${dockerUpdater} containers`,
    path.join(fixture, "readiness-report.mjs"),
    "codex-cli",
    "eva-exposure ",
    `${codexModels} refresh`,
    "tailscale ",
    "raspberry-vault",
  ]);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("Eva exposure stage reports counts and static codes and fails closed", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "eva-exposure-stage-test-"));
  const sudo = path.join(fixture, "sudo");
  const helper = path.join(fixture, "helper");
  const detail = path.join(fixture, "detail");
  fs.writeFileSync(sudo, "#!/bin/sh\n[ \"$1\" = \"-n\" ] && shift\n\"$@\"\n");
  fs.writeFileSync(helper, "#!/bin/sh\n" +
    "if [ \"${1:-}\" = --dry-run ]; then echo 'exposed=240 added=0 removed=0 excluded=510 changed=false rules=0123456789ab excluded_by_reason=presence:150'; exit 0; fi\n" +
    "if [ -n \"$FIXTURE_DOWN\" ]; then echo 'exposed=unknown changed=false reason=home_assistant_unreachable'; exit 69; fi\n" +
    "echo 'exposed=240 added=3 removed=1 excluded=510 changed=true rules=0123456789ab excluded_by_reason=presence:150 sensor.private_name'\n");
  for (const file of [sudo, helper]) fs.chmodSync(file, 0o755);
  const run = (args, extra = {}) => spawnSync(runScript, args, {
    encoding: "utf8",
    env: { ...process.env, DAILY_UPDATE_SUDO_BIN: sudo, EVA_EXPOSURE_HELPER: helper, DAILY_UPDATE_DETAIL_FILE: detail, ...extra },
  });
  assert.equal(run(["eva-exposure"]).status, 0);
  const production = fs.readFileSync(detail, "utf8").trim();
  assert.match(production, /^stage=eva-exposure stage_exit=0 exposed=240 added=3 removed=1 excluded=510 changed=true /);
  assert.match(production, / mode=production$/);
  // Entity ids never reach the line Node-RED reads (dots are stripped).
  assert.doesNotMatch(production, /sensor\.private/);
  assert.equal(run(["eva-exposure", "--dry-run"]).status, 0);
  assert.match(fs.readFileSync(detail, "utf8"), /changed=false .* mode=dry-run/);
  assert.equal(run(["eva-exposure"], { FIXTURE_DOWN: "1" }).status, 69);
  assert.match(fs.readFileSync(detail, "utf8"), /stage_exit=69 exposed=unknown changed=false reason=home_assistant_unreachable/);
  assert.equal(run(["eva-exposure"], { EVA_EXPOSURE_HELPER: path.join(fixture, "missing") }).status, 127);
  assert.match(fs.readFileSync(detail, "utf8"), /reason=helper_unavailable/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("Codex models stage reports slugs and static codes and keeps the exit status", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "codex-models-stage-test-"));
  const node = path.join(fixture, "node");
  const detail = path.join(fixture, "detail");
  fs.writeFileSync(node, "#!/bin/sh\n" +
    "if [ \"${3:-}\" = --dry-run ]; then echo 'stage_exit=0 luna=gpt-6-luna sol=gpt-6.2-sol terra=gpt-6.1-terra config=dry_run maintenance=dry_run reason=dry_run'; exit 0; fi\n" +
    "if [ -n \"$FIXTURE_FAIL\" ]; then echo 'stage_exit=70 luna=gpt-6-luna sol=gpt-6.2-sol terra=gpt-6.1-terra config=config_current maintenance=failed maintenance_model=unknown reason=custody_chain_drift'; exit 70; fi\n" +
    "echo 'stage_exit=0 luna=gpt-6-luna sol=gpt-6.2-sol terra=gpt-6.1-terra config=config_current maintenance=updated maintenance_model=gpt-6.2-sol reason=none /home/private'\n");
  fs.chmodSync(node, 0o755);
  const run = (args, extra = {}) => spawnSync(runScript, args, {
    encoding: "utf8",
    env: { ...process.env, DAILY_UPDATE_NODE_BIN: node, CODEX_MODELS_SCRIPT: path.join(fixture, "codex-models.mjs"), DAILY_UPDATE_DETAIL_FILE: detail, ...extra },
  });
  assert.equal(run(["codex-models"]).status, 0);
  const production = fs.readFileSync(detail, "utf8").trim();
  assert.match(production, /^stage=codex-models stage_exit=0 luna=gpt-6-luna sol=gpt-6\.2-sol terra=gpt-6\.1-terra config=config_current maintenance=updated maintenance_model=gpt-6\.2-sol reason=none /);
  assert.match(production, / mode=production$/);
  assert.doesNotMatch(production, /\//);
  assert.equal(run(["codex-models", "--dry-run"]).status, 0);
  assert.match(fs.readFileSync(detail, "utf8"), /maintenance=dry_run .* mode=dry-run/);
  assert.equal(run(["codex-models"], { FIXTURE_FAIL: "1" }).status, 70);
  assert.match(fs.readFileSync(detail, "utf8"), /stage_exit=70 .*reason=custody_chain_drift mode=production/);
  fs.writeFileSync(node, "#!/bin/sh\nexit 127\n");
  assert.equal(run(["codex-models"]).status, 127);
  assert.match(fs.readFileSync(detail, "utf8"), /stage=codex-models stage_exit=127 reason=script_unavailable/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("Tailscale stage runs only the fixed Root helper and keeps versions and static codes", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "tailscale-stage-test-"));
  const sudo = path.join(fixture, "sudo");
  const calls = path.join(fixture, "calls");
  const detail = path.join(fixture, "detail");
  fs.writeFileSync(sudo, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"" + calls + "\"\n" +
    "if [ -n \"$FIXTURE_FAIL\" ]; then echo 'tailscale=failed from=1.104.7 to=1.106.3 backend=stopped serve=unknown rollback=verified reason=backend_stopped'; exit 70; fi\n" +
    "echo 'tailscale=updated from=1.104.7 to=1.106.3 backend=running serve=preserved rollback=not_required reason=none /home/private 100.64.0.1'\n");
  fs.chmodSync(sudo, 0o755);
  const run = (args, extra = {}) => spawnSync(runScript, args, {
    encoding: "utf8",
    env: { ...process.env, DAILY_UPDATE_SUDO_BIN: sudo, TAILSCALE_UPDATE_HELPER: "/usr/local/sbin/smart-home-tailscale-upgrade",
      DAILY_UPDATE_DETAIL_FILE: detail, ...extra },
  });
  assert.equal(run(["tailscale"]).status, 0);
  const production = fs.readFileSync(detail, "utf8").trim();
  assert.match(production, /^stage=tailscale stage_exit=0 tailscale=updated from=1\.104\.7 to=1\.106\.3 backend=running serve=preserved rollback=not_required reason=none /);
  assert.match(production, / mode=production$/);
  assert.doesNotMatch(production, /\/|100\.64/);
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), ["-n /usr/local/sbin/smart-home-tailscale-upgrade"]);
  assert.equal(run(["tailscale", "--dry-run"]).status, 0);
  assert.match(fs.readFileSync(detail, "utf8"), /tailscale=dry_run .* mode=dry-run/);
  assert.equal(fs.readFileSync(calls, "utf8").trim().split("\n").length, 1);
  assert.equal(run(["tailscale"], { FIXTURE_FAIL: "1" }).status, 70);
  assert.match(fs.readFileSync(detail, "utf8"), /stage_exit=70 tailscale=failed .*rollback=verified reason=backend_stopped mode=production/);
  fs.writeFileSync(sudo, "#!/bin/sh\nexit 1\n");
  assert.equal(run(["tailscale"]).status, 1);
  assert.match(fs.readFileSync(detail, "utf8"), /stage=tailscale stage_exit=1 tailscale=failed reason=helper_unavailable/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("Raspberry vault stage runs only the fixed Root helper, waits for memory and keeps versions and codes", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "vault-stage-test-"));
  const sudo = path.join(fixture, "sudo");
  const calls = path.join(fixture, "calls");
  const detail = path.join(fixture, "detail");
  const meminfo = path.join(fixture, "meminfo");
  fs.writeFileSync(meminfo, "MemAvailable:    4194304 kB\n");
  fs.writeFileSync(sudo, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"" + calls + "\"\n" +
    "if [ -n \"$FIXTURE_FAIL\" ]; then echo 'vault=failed node_from=v22.23.5 node_to=v22.23.5 cli_from=2026.11.1 cli_to=2026.12.0 check=failed rollback=verified reason=cli_check_failed'; exit 70; fi\n" +
    "echo 'vault=updated node_from=v22.23.5 node_to=v22.23.9 cli_from=2026.11.1 cli_to=2026.12.0 check=ok rollback=not_required reason=none'\n");
  fs.chmodSync(sudo, 0o755);
  const run = (args, extra = {}) => spawnSync(runScript, args, {
    encoding: "utf8",
    env: { ...process.env, DAILY_UPDATE_SUDO_BIN: sudo, RASPBERRY_VAULT_UPDATE_HELPER: "/usr/local/sbin/smart-home-raspberry-vault-upgrade",
      DAILY_UPDATE_DETAIL_FILE: detail, DAILY_UPDATE_MEMINFO: meminfo, ...extra },
  });
  assert.equal(run(["raspberry-vault"]).status, 0);
  const production = fs.readFileSync(detail, "utf8").trim();
  assert.match(production, /^stage=raspberry-vault stage_exit=0 vault=updated node_from=v22\.23\.5 node_to=v22\.23\.9 cli_from=2026\.11\.1 cli_to=2026\.12\.0 check=ok rollback=not_required reason=none mode=production$/);
  assert.doesNotMatch(production, /session|BW_SESSION|\//);
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), ["-n /usr/local/sbin/smart-home-raspberry-vault-upgrade"]);
  assert.equal(run(["raspberry-vault", "--dry-run"]).status, 0);
  assert.match(fs.readFileSync(detail, "utf8"), /vault=dry_run .* mode=dry-run/);
  assert.equal(run(["raspberry-vault"], { FIXTURE_FAIL: "1" }).status, 70);
  assert.match(fs.readFileSync(detail, "utf8"), /stage_exit=70 vault=failed .*rollback=verified reason=cli_check_failed mode=production/);
  fs.writeFileSync(meminfo, "MemAvailable:    1048576 kB\n");
  const low = run(["raspberry-vault"]);
  assert.equal(low.status, 75);
  assert.match(low.stdout, /stage=raspberry-vault deferred reason=memory_low/);
  assert.equal(fs.readFileSync(calls, "utf8").trim().split("\n").length, 2, "low memory never calls the helper");
  fs.writeFileSync(meminfo, "MemAvailable:    4194304 kB\n");
  fs.appendFileSync(sudo, "echo '/var/lib/raspberry-vault/session.key BW_SESSION=abc'\n");
  assert.equal(run(["raspberry-vault"]).status,70);
  assert.doesNotMatch(fs.readFileSync(detail,"utf8"),/session|BW_SESSION|\//);
  fs.writeFileSync(meminfo, "MemAvailable:    4194304 kB\n");
  fs.writeFileSync(sudo, "#!/bin/sh\nexit 1\n");
  assert.equal(run(["raspberry-vault"]).status, 1);
  assert.match(fs.readFileSync(detail, "utf8"), /stage=raspberry-vault stage_exit=1 vault=failed reason=helper_unavailable/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("image stage result names the static refusal code that stopped it", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "host-update-stage-reason-test-"));
  const node = path.join(fixture, "node");
  const detail = path.join(fixture, "detail");
  fs.writeFileSync(node, "#!/bin/sh\n" +
    "case \"$2\" in\n" +
    "  home-assistant-core) echo 'pulling'; echo 'Error: production update blocked reason=unsupported_icloud_core_version token=secret' >&2; exit 1 ;;\n" +
    "  containers) if [ -n \"$FIXTURE_POLICY\" ]; then echo 'Error: Política aponta para tab inexistente: private_tab' >&2; exit 1; fi; " +
    "if [ -n \"$FIXTURE_COVERAGE\" ]; then echo 'Error: Service appdaemon has no readiness probe or healthcheck; update blocked before recreation' >&2; exit 1; fi; echo 'opaque failure' >&2; exit 2 ;;\n" +
    "esac\n");
  fs.chmodSync(node, 0o755);
  const meminfo = path.join(fixture, "meminfo");
  fs.writeFileSync(meminfo, "MemAvailable: 4194304 kB\n");
  const run = (stage, extra = {}) => spawnSync(runScript, [stage], {
    encoding: "utf8",
    env: {...process.env, DAILY_UPDATE_NODE_BIN: node,
      DOCKER_UPDATE_SCRIPT: path.join(fixture, "fixture"), DAILY_UPDATE_DETAIL_FILE: detail,
      DAILY_UPDATE_MEMINFO: meminfo, ...extra},
  });
  const core = run("home-assistant-core");
  assert.equal(core.status, 1);
  assert.match(core.stdout, /pulling/);
  assert.equal(fs.readFileSync(detail, "utf8").trim(),
    "stage=home-assistant-core stage_exit=1 reason=unsupported_icloud_core_version readiness=unknown mode=production");
  assert.equal(run("containers").status, 2);
  assert.equal(fs.readFileSync(detail, "utf8").trim(), "stage=containers stage_exit=2 reason=unclassified readiness=unknown mode=production");
  const policy = run("containers", {FIXTURE_POLICY: "1"});
  assert.equal(policy.status, 1);
  assert.equal(fs.readFileSync(detail, "utf8").trim(), "stage=containers stage_exit=1 reason=nodered_policy_tab_missing readiness=unknown mode=production");
  const coverage = run("containers", {FIXTURE_COVERAGE: "1"});
  assert.equal(coverage.status, 1);
  assert.equal(fs.readFileSync(detail, "utf8").trim(), "stage=containers stage_exit=1 reason=readiness_coverage_missing readiness=unknown mode=production");
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("heavy stages wait for memory and the DietPi stage reports restarted containers", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "host-update-memory-test-"));
  const meminfo = path.join(fixture, "meminfo");
  const detail = path.join(fixture, "detail");
  const calls = path.join(fixture, "calls");
  const sudo = path.join(fixture, "sudo");
  const helper = path.join(fixture, "helper");
  const imageGit = imageGitFixture(fixture);
  const node = path.join(fixture, "node");
  const docker = path.join(fixture, "docker");
  const starts = path.join(fixture, "starts");
  fs.writeFileSync(sudo, "#!/bin/sh\n[ \"$1\" = \"-n\" ] && shift\n\"$@\"\n");
  // The helper "restarts" one of two containers, as an engine upgrade without live-restore would.
  fs.writeFileSync(helper, `#!/bin/sh\nprintf 'dietpi\\n' >> "${calls}"\nprintf 'a 2026-11-17T01:00:00Z\\nb 2026-11-17T04:04:07Z\\n' > "${starts}"\n`);
  fs.writeFileSync(node, `#!/bin/sh\ncase "$1" in *readiness*) printf '%s\\n' "${"$"}{READINESS:-readiness=degraded:zigbee2mqtt}" ;; *) printf 'node %s\\n' "$2" >> "${calls}"; echo '[now] run: bash scripts/git-backup.sh'; bash "$(dirname -- "$1")/git-backup.sh" || exit $?; echo 'image_portainer=converged image_mosquitto=current image_matter_server=current image_appdaemon=held image_nodered=held image_zigbee2mqtt=current' >&3 ;; esac\n`);
  fs.writeFileSync(docker, `#!/bin/sh\ncase "$1" in ps) printf 'a\\nb\\n' ;; inspect) cat "${starts}" ;; esac\n`);
  fs.writeFileSync(starts, "a 2026-11-17T01:00:00Z\nb 2026-11-17T01:00:00Z\n");
  for (const file of [sudo, helper, node, docker]) fs.chmodSync(file, 0o755);
  const env = {...imageGit.env, DAILY_UPDATE_SUDO_BIN: sudo, DIETPI_UPDATE_HELPER: helper, DAILY_UPDATE_NODE_BIN: node,
    DAILY_UPDATE_DOCKER_BIN: docker, DAILY_UPDATE_MEMINFO: meminfo,
    DIETPI_UPDATE_STATUS_FILE: path.join(fixture, "missing"), DAILY_UPDATE_DETAIL_FILE: detail};
  fs.writeFileSync(meminfo, "MemTotal: 8000000 kB\nMemAvailable: 1048576 kB\n");
  for (const stage of ["dietpi", "home-assistant-core", "containers"]) {
    const low = spawnSync(runScript, [stage], {encoding: "utf8", env});
    assert.equal(low.status, 75);
    assert.match(low.stdout, new RegExp(`stage=${stage} deferred reason=memory_low available_mib=1024 minimum_mib=2048`));
  }
  assert.equal(fs.existsSync(calls), false);
  fs.writeFileSync(meminfo, "MemTotal: 8000000 kB\nMemAvailable: 4194304 kB\n");
  const dpkg = path.join(fixture,"dpkg-query");
  fs.writeFileSync(dpkg,`#!/bin/sh
case "$2" in
 *Status-Want*) pass=after ;;
 *) pass=before ;;
esac
shift 2
for pkg in "$@"; do
 if [ "$pass" = before ]; then echo "$pkg=1=installed"
 else
   case "$pkg" in
    dropbear) echo "$pkg=1=hold installed" ;;
    dropbear-bin) echo "$pkg=2=hold installed" ;;
    bluez) echo "$pkg=2=install installed" ;;
    *) echo "$pkg=1=install installed" ;;
   esac
 fi
done
`,{mode:0o755});
  env.PATH=fixture+":"+process.env.PATH;
  const ok = spawnSync(runScript, ["dietpi"], {encoding: "utf8", env});
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(fs.readFileSync(detail, "utf8"), /^stage=dietpi stage_exit=0 failure_stage=unknown containers_restarted=1 readiness=degraded:zigbee2mqtt pkg_dropbear=held pkg_dropbear_bin=changed_held pkg_bluez=changed pkg_libtomcrypt1=unchanged pkg_docker_ce=[a-z_]+ pkg_docker_ce_cli=[a-z_]+ pkg_docker_ce_rootless_extras=[a-z_]+ pkg_containerd_io=[a-z_]+ pkg_docker_compose_plugin=[a-z_]+ pkg_docker_buildx_plugin=[a-z_]+ pkg_docker_model_plugin=[a-z_]+ mode=production$/m);
  const envelope="host-update stage=dietpi status=success request_id=20261218T040000Z-1234567 started_at=2026-12-18T04:00:00Z finished_at=2026-12-18T04:05:00Z ";
  assert.ok((envelope+fs.readFileSync(detail,"utf8").trim()).length<=700);
  env.READINESS = "readiness=ok";
  assert.equal(spawnSync(runScript, ["containers"], {encoding: "utf8", env}).status, 0);
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n"), ["dietpi", "node containers"]);
  assert.match(fs.readFileSync(detail,"utf8"),/image_nodered=held/);
  for (const line of ["", "image_nodered=held", "image_portainer=converged image_mosquitto=current image_matter_server=current image_appdaemon=held image_nodered=held image_zigbee2mqtt=current image_nodered=current"]) {
    fs.writeFileSync(node, "#!/bin/sh\nif [ \"$2\" = containers ]; then echo '"+line+"' >&3; fi\n");
    assert.equal(spawnSync(runScript, ["containers"], {encoding:"utf8",env}).status,70);
    assert.match(fs.readFileSync(detail,"utf8"),/reason=image_receipt_invalid/);
  }
  fs.rmSync(fixture, { recursive: true, force: true });
});

const coreStage = "home-assistant-core";
const coreConverged = "image_homeassistant=converged\n";
const containersConverged = "image_portainer=current image_mosquitto=current image_matter_server=current image_appdaemon=held image_nodered=held image_zigbee2mqtt=converged\n";
const coreCurrent = coreConverged.replace("converged", "current");
const containersCurrent = containersConverged.replace("converged", "current");

function imageStageFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "image-stage-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const repo = imageGitFixture(directory);
  const node = path.join(directory, "mock-node");
  const receipt = path.join(directory, "receipt");
  const readinessOutput = path.join(directory, "readiness-output");
  const trigger = path.join(directory, "trigger");
  fs.mkdirSync(trigger);
  fs.writeFileSync(node, `#!/bin/sh
if [ "$1" = "$DAILY_UPDATE_READINESS_SCRIPT" ]; then
  cat "$READINESS_OUTPUT"
  exit "$READINESS_STATUS"
fi
cat "$RECEIPT" >&3
if grep -aq '=converged' "$RECEIPT"; then
  echo '[fixture] run: bash scripts/git-backup.sh'
  case "$BACKUP_PROOF" in
    missing) ;;
    wrong_request) GIT_BACKUP_REQUEST_ID=20000101T000000Z-1 bash "$REPO/scripts/git-backup.sh" || exit $? ;;
    *)
      backup_status=0
      bash "$REPO/scripts/git-backup.sh" || backup_status=$?
      case "$backup_status" in
        0) ;;
        75) echo publication=deferred >&3 ;;
        *) exit "$backup_status" ;;
      esac ;;
  esac
  case "$BACKUP_PROOF" in
    removed) rm -- "$LOG" ;;
    truncated) truncate -s -1 -- "$LOG" ;;
    rotated) mv -- "$LOG" "$LOG.old"; cp -- "$LOG.old" "$LOG" ;;
  esac
  if [ -n "$COMPOSE_DRIFT" ]; then echo '# drift after Git' >> "$REPO/$COMPOSE_DRIFT"; fi
fi
if [ "$CLEANUP" = failed ]; then
  echo 'run: bash scripts/storage-maintenance.sh --apply --min-age 24'
  echo 'Error: Command failed: bash scripts/storage-maintenance.sh --apply --min-age 24' >&2
  exit 1
fi
`, { mode: 0o755 });

  const run = (stage, body, { worker = false, locked = false, readiness = "readiness=ok\n",
    readinessStatus = 0, ...extra } = {}) => {
    fs.writeFileSync(receipt, body);
    fs.writeFileSync(readinessOutput, readiness);
    const detail = path.join(trigger, stage + "-detail");
    fs.rmSync(detail, { force: true });
    const file = worker ? processStageScript : runScript;
    if (worker) fs.writeFileSync(path.join(trigger, stage + "-requested"), "20000101T040700Z-1\n");
    const result = spawnSync(locked ? "flock" : file, locked ?
      ["-n", path.join(repo.root, ".git-backup.lock"), file, stage] : [stage], {
      cwd: directory, encoding: "utf8",
      env: { ...repo.env, DAILY_UPDATE_NODE_BIN: node, DAILY_UPDATE_DETAIL_FILE: detail,
        DAILY_UPDATE_TRIGGER_DIR: trigger, HOST_UPDATE_STAGE_SCRIPT: runScript,
        REPO: repo.root, LOG: repo.log, RECEIPT: receipt, READINESS_OUTPUT: readinessOutput,
        READINESS_STATUS: String(readinessStatus), BACKUP_PROOF: "", COMPOSE_DRIFT: "",
        GUARD_MODE: "", SCAN_MODE: "", CLEANUP: "", ...extra },
    });
    assert.ifError(result.error);
    const terminal = worker ? fs.readFileSync(path.join(trigger, stage + "-result"), "utf8") : "";
    const line = fs.readFileSync(detail, "utf8");
    return { status: result.status, line, terminal, stdout: result.stdout };
  };
  return { ...repo, run };
}

test("nightly image receipts distinguish deferred publication from failed maintenance", (t) => {
  const { root, git, run } = imageStageFixture(t);
  const deferred = "publication=deferred\n";
  const published = git("rev-parse", "origin/main");
  for (const [stage, body] of [[coreStage, coreConverged], ["containers", containersConverged]]) {
    fs.appendFileSync(path.join(root, "docker-compose.yml"), "# new image\n");
    const pending = run(stage, body, { GUARD_MODE: "pending" });
    assert.equal(pending.status, 0, pending.line);
    assert.match(pending.line, /publication=deferred mode=production/);
    assert.match(pending.stdout, /^git-backup-publication=pending$/m);
    assert.notEqual(git("rev-parse", "HEAD"), published);
    assert.equal(git("rev-parse", "origin/main"), published);
    for (const invalid of [body.trimEnd(), body + deferred.trimEnd(), body + deferred + "\n",
      body + "publication=defer\0red\n", body.replace("converged", "current") + deferred]) {
      const { status, line } = run(stage, invalid, { GUARD_MODE: "pending" });
      assert.equal(status, 70, line);
      assert.match(line, /reason=image_receipt_invalid/);
    }
  }
  for (const GUARD_MODE of ["pending", "unavailable"]) {
    const failure = run("containers", containersConverged, { GUARD_MODE, CLEANUP: "failed" });
    assert.notEqual(failure.status, 0);
    assert.doesNotMatch(failure.line, /reason=validation_busy/);
    assert.match(failure.line, /reason=storage_maintenance_failed/);
  }
});

test("image worker and direct invocation refuse a skipped Git backup and an unavailable guard", (t) => {
  const { root, log, run } = imageStageFixture(t);
  fs.writeFileSync(log, "[old] backup deferred: isolated validation required reason=validation_busy\n");
  fs.appendFileSync(path.join(root, "docker-compose.yml"), "# new core image\n");
  for (const worker of [false, true]) {
    for (const [options, reason] of [
      [{ locked: true }, "git_backup_lock_busy"],
      [{ GUARD_MODE: "unavailable" }, "git_validation_guard_unavailable"],
    ]) {
      for (const [stage, receipt] of [[coreStage, coreConverged], ["containers", containersCurrent]]) {
        const { status, line, terminal } = run(stage, receipt, { worker, ...options });
        assert.equal(status, 70, line);
        assert.ok(line.includes("reason=" + reason + " "));
        assert.doesNotMatch(line, /publication=deferred| image_/);
        if (worker) assert.match(terminal, /status=failed .*exit_code=70/);
      }
    }
  }
});

test("a current image stage verifies the Git result after a failed image publication", (t) => {
  const { root, remote, git, run } = imageStageFixture(t);
  const compose = path.join(root, "docker-compose.yml");
  const demo = path.join(root, "demo/stack/compose.yml");
  const original = git("rev-parse", "HEAD");
  fs.appendFileSync(compose, "# core digest changed\n");
  fs.appendFileSync(demo, "# demo digest changed\n");
  const failed = run(coreStage, coreConverged, { SCAN_MODE: "failed" });
  assert.equal(failed.status, 1, failed.line);
  assert.match(failed.line, /reason=security_scan_failed/);
  assert.equal(git("rev-parse", "HEAD"), original);

  const refused = run(coreStage, coreCurrent, { SCAN_MODE: "failed" });
  assert.equal(refused.status, 70, refused.line);
  assert.match(refused.line, /reason=git_publication_unconfirmed/);
  assert.deepEqual(git("diff", "--name-only").split("\n"), ["demo/stack/compose.yml", "docker-compose.yml"]);

  const published = run(coreStage, coreCurrent);
  assert.equal(published.status, 0, published.line);
  assert.match(published.line, /image_homeassistant=current mode=production/);
  const head = git("rev-parse", "HEAD");
  assert.notEqual(head, original);
  assert.equal(git("--git-dir=" + remote, "rev-parse", "refs/heads/main"), head);
  assert.equal(git("diff", "HEAD", "--", "docker-compose.yml", "demo/stack/compose.yml"), "");
});

test("a current image stage rejects Compose changes left outside the backup commit", (t) => {
  const { root, log, git, run } = imageStageFixture(t);
  const scope = path.join(path.dirname(root), "scope");
  for (const compose of ["docker-compose.yml", "demo/stack/compose.yml"]) {
    fs.writeFileSync(scope, "defer " + compose + "\n");
    fs.appendFileSync(path.join(root, compose), "# live Compose drift\n");
    const result = run("containers", containersCurrent, { GIT_BACKUP_SCOPE_FILE: scope });
    assert.equal(result.status, 70, result.line);
    assert.match(result.line, /reason=git_publication_unconfirmed/);
    assert.match(fs.readFileSync(log, "utf8"), /backup finished: no changes\n$/);
    git("restore", "--", compose);
  }
});

test("Containers with current images retains a proven pending Core publication", (t) => {
  const { root, remote, git, run } = imageStageFixture(t);
  const published = git("--git-dir=" + remote, "rev-parse", "main");
  fs.appendFileSync(path.join(root, "docker-compose.yml"), "# new core image\n");
  const core = run(coreStage, coreConverged, { worker: true, GUARD_MODE: "pending" });
  assert.equal(core.status, 0, core.line);
  assert.match(core.terminal, /status=success .*image_homeassistant=converged publication=deferred mode=production/);
  const saved = git("rev-parse", "HEAD");

  const containers = run("containers", containersCurrent, { worker: true, GUARD_MODE: "pending" });
  assert.equal(containers.status, 0, containers.line);
  assert.match(containers.terminal, /status=success .*image_zigbee2mqtt=current publication=deferred mode=production/);
  assert.equal(git("rev-parse", "HEAD"), saved);
  assert.equal(git("--git-dir=" + remote, "rev-parse", "main"), published);
  assert.notEqual(saved, published);
});

test("image stage rejects Git proof loss, a receipt for another invocation, and Compose drift", (t) => {
  const { root, log, git, run } = imageStageFixture(t);
  for (const BACKUP_PROOF of ["missing", "removed", "truncated", "rotated", "wrong_request"]) {
    fs.writeFileSync(log, "[old] backup finished: no changes\n");
    fs.appendFileSync(path.join(root, "docker-compose.yml"), "# pending digest\n");
    const result = run(coreStage, coreConverged, { BACKUP_PROOF, GUARD_MODE: "pending" });
    assert.equal(result.status, 70, result.line);
    assert.match(result.line, /reason=git_publication_unconfirmed/);
  }
  for (const COMPOSE_DRIFT of ["docker-compose.yml", "demo/stack/compose.yml"]) {
    const result = run("containers", containersConverged, { COMPOSE_DRIFT });
    assert.equal(result.status, 70, result.line);
    assert.match(result.line, /reason=git_publication_unconfirmed/);
    git("restore", "--", COMPOSE_DRIFT);
  }
});

test("readiness must exit zero and return one exact line before an image stage can succeed", (t) => {
  const { log, run } = imageStageFixture(t);
  for (const [readiness, readinessStatus, diagnostic] of [
    ["readiness=ok\n", 1, "unknown"],
    ["readiness=ok\nother\n", 0, "unknown"],
    ["readiness=ok\n\n", 0, "unknown"],
    ["readiness=ok\r\n", 0, "unknown"],
    ["readiness=ok!\n", 0, "unknown"],
    ["readiness=ok\0\n", 0, "unknown"],
    ["readiness=ok", 0, "unknown"],
    ["readiness=degraded:zigbee2mqtt\n", 0, "degraded:zigbee2mqtt"],
  ]) {
    for (const [stage, body] of [[coreStage, coreCurrent], ["containers", containersCurrent]]) {
      const result = run(stage, body, { readiness, readinessStatus, worker: stage === "containers" });
      assert.equal(result.status, 70, result.line);
      assert.ok(result.line.includes("reason=maintenance_return_unconfirmed readiness=" + diagnostic + " "));
      assert.doesNotMatch(result.line, / image_/);
      if (stage === "containers") assert.match(result.terminal, /status=failed .*exit_code=70/);
      assert.equal(fs.existsSync(log), false, "a current stage with invalid readiness must not invoke Git");
    }
  }
});

test("Codex CLI updater resolves an exact version and skips an already current install", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cli-update-test-"));
  const prefix = path.join(fixture, ".local");
  const bin = path.join(prefix, "bin");
  const codex = path.join(bin, "codex");
  const npm = path.join(fixture, "npm");
  const restart = path.join(fixture, "restart-codex-remote");
  const restartCalls = path.join(fixture, "restart-calls");
  const restartMarker = path.join(prefix, ".codex-cli-restart-required");
  const calls = path.join(fixture, "calls");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(codex, "#!/bin/sh\necho 'codex-cli 0.151.0'\n");
  fs.writeFileSync(
    npm,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${calls}"
if [ "$1" = "view" ]; then
  echo '0.155.1'
  exit 0
fi
cat > "${codex}" <<'EOF'
#!/bin/sh
echo 'codex-cli 0.155.1'
EOF
chmod 0755 "${codex}"
`,
  );
  fs.writeFileSync(restart, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${restartCalls}"\n`);
  fs.chmodSync(codex, 0o755);
  fs.chmodSync(npm, 0o755);
  fs.chmodSync(restart, 0o755);
  const env = {
    ...process.env,
    CODEX_CLI_NPM_BIN: npm,
    CODEX_CLI_PREFIX: prefix,
    CODEX_CLI_BIN: codex,
    CODEX_CLI_REMOTE_RESTART_BIN: restart,
    CODEX_CLI_RESTART_MARKER: restartMarker,
  };

  const updated = spawnSync(updateCodexCli, [], { encoding: "utf8", env });
  assert.equal(updated.status, 0, updated.stderr);
  assert.match(updated.stdout, /status=success action=updated from=0\.151\.0 to=0\.155\.1/);
  assert.match(updated.stdout, /remote_restart=completed/);
  assert.match(fs.readFileSync(calls, "utf8"), /install --global --prefix .* @openai\/codex@0\.155\.1/);
  assert.deepEqual(fs.readFileSync(restartCalls, "utf8").trim().split("\n"), ["--preflight-restart", "--preflight-restart", "--restart"]);
  assert.equal(fs.existsSync(restartMarker), false);

  fs.writeFileSync(calls, "");
  const current = spawnSync(updateCodexCli, [], { encoding: "utf8", env });
  assert.equal(current.status, 0, current.stderr);
  assert.match(current.stdout, /status=success action=current from=0\.155\.1 to=0\.155\.1/);
  assert.doesNotMatch(fs.readFileSync(calls, "utf8"), /install/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("Codex CLI updater retains and retries a failed App Server restart", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cli-restart-test-"));
  const prefix = path.join(fixture, ".local");
  const bin = path.join(prefix, "bin");
  const codex = path.join(bin, "codex");
  const npm = path.join(fixture, "npm");
  const restart = path.join(fixture, "restart-codex-remote");
  const restartCalls = path.join(fixture, "restart-calls");
  const restartMarker = path.join(prefix, ".codex-cli-restart-required");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(codex, "#!/bin/sh\necho 'codex-cli 0.151.0'\n");
  fs.writeFileSync(
    npm,
    `#!/bin/sh
if [ "$1" = "view" ]; then echo '0.155.1'; exit 0; fi
cat > "${codex}" <<'EOF'
#!/bin/sh
echo 'codex-cli 0.155.1'
EOF
chmod 0755 "${codex}"
`,
  );
  fs.writeFileSync(
    restart,
    `#!/bin/sh
if [ "$1" = "--preflight-restart" ]; then exit 0; fi
count=$(wc -l < "${restartCalls}" 2>/dev/null || printf 0)
printf '%s\n' "$*" >> "${restartCalls}"
[ "$count" -ge 1 ]
`,
  );
  for (const file of [codex, npm, restart]) fs.chmodSync(file, 0o755);
  const env = {
    ...process.env,
    CODEX_CLI_NPM_BIN: npm,
    CODEX_CLI_PREFIX: prefix,
    CODEX_CLI_BIN: codex,
    CODEX_CLI_REMOTE_RESTART_BIN: restart,
    CODEX_CLI_RESTART_MARKER: restartMarker,
  };

  const failed = spawnSync(updateCodexCli, [], { encoding: "utf8", env });
  assert.equal(failed.status, 71, failed.stderr);
  assert.match(failed.stdout, /status=failed failure_stage=remote-restart/);
  assert.equal(fs.existsSync(restartMarker), true);

  const retried = spawnSync(updateCodexCli, [], { encoding: "utf8", env });
  assert.equal(retried.status, 0, retried.stderr);
  assert.match(retried.stdout, /status=success action=restarted/);
  assert.match(retried.stdout, /remote_restart=completed/);
  assert.equal(fs.existsSync(restartMarker), false);
  assert.equal(fs.readFileSync(restartCalls, "utf8").trim().split("\n").length, 2);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("Codex CLI updater rolls back when the installed binary does not verify", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cli-rollback-test-"));
  const prefix = path.join(fixture, ".local");
  const bin = path.join(prefix, "bin");
  const codex = path.join(bin, "codex");
  const npm = path.join(fixture, "npm");
  const restart = path.join(fixture, "restart-codex-remote");
  const calls = path.join(fixture, "calls");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(codex, "#!/bin/sh\necho 'codex-cli 0.151.0'\n");
  fs.writeFileSync(
    npm,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${calls}"
if [ "$1" = "view" ]; then
  echo '0.155.1'
  exit 0
fi
case "$*" in
  *'@openai/codex@0.151.0'*) version='0.151.0' ;;
  *) version='0.154.0' ;;
esac
cat > "${codex}" <<EOF
#!/bin/sh
echo 'codex-cli $version'
EOF
chmod 0755 "${codex}"
`,
  );
  fs.chmodSync(codex, 0o755);
  fs.chmodSync(npm, 0o755);
  fs.writeFileSync(restart, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(restart, 0o755);

  const result = spawnSync(updateCodexCli, [], {
    encoding: "utf8",
    env: {
      ...process.env,
      CODEX_CLI_NPM_BIN: npm,
      CODEX_CLI_PREFIX: prefix,
      CODEX_CLI_BIN: codex,
      CODEX_CLI_REMOTE_RESTART_BIN: restart,
    },
  });
  assert.equal(result.status, 70, result.stderr);
  assert.match(result.stdout, /status=failed failure_stage=verify from=0\.151\.0 target=0\.155\.1/);
  const installed = spawnSync(codex, [], { encoding: "utf8" });
  assert.match(installed.stdout, /codex-cli 0\.151\.0/);
  assert.match(fs.readFileSync(calls, "utf8"), /@openai\/codex@0\.151\.0/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("the DietPi helper uses update then bounded non-removing upgrade", () => {
  const source = fs.readFileSync(dietpiScript, "utf8");
  const updateIndex = source.indexOf("APT::Update::Lock::Timeout=300");
  const upgradeIndex = source.indexOf("--with-new-pkgs");
  const dietpiUpdateIndex = source.indexOf("/boot/dietpi/dietpi-update 1");
  assert.ok(updateIndex > 0);
  assert.ok(upgradeIndex > updateIndex);
  assert.ok(dietpiUpdateIndex > upgradeIndex);
  assert.match(source, /Dpkg::Options::=--force-confold/);
  assert.match(source, /status=failed stage=dietpi-update/);
  assert.match(source, /install_stage.*= "2"/);
  assert.doesNotMatch(source, /dist-upgrade|full-upgrade|autoremove|systemctl\s+reboot|\/sbin\/reboot/);

  const installer = fs.readFileSync(installHelper, "utf8");
  assert.match(installer, /installed_repin_dir="\/usr\/local\/lib\/smart-home-dietpi-upgrade"/);
  const directoryIndex = installer.indexOf('install -d -o root -g root -m 0755 "$installed_repin_dir"');
  const modulesIndex = installer.indexOf('install -o root -g root -m 0644 "$repin_source_dir/derive.py" "$repin_source_dir/repin_docker.py" "$installed_repin_dir/"');
  const helperIndex = installer.indexOf('install -o root -g root -m 0755 "$source_helper" "$installed_helper"');
  assert.ok(directoryIndex >= 0 && modulesIndex > directoryIndex && helperIndex > modulesIndex);
  assert.match(installer, /NOPASSWD: %s ""/);
  assert.match(installer, /visudo -cf/);
});

test("DietPi revalidates the Node-RED Docker CLI binding even after an updater fails", () => {
  const source = fs.readFileSync(dietpiScript, "utf8");
  const repinCommand = "/usr/bin/python3 -I -S -B /usr/local/lib/smart-home-dietpi-upgrade/repin_docker.py";
  const runStage = source.slice(source.indexOf("run_stage() {"), source.indexOf('\necho "dietpi-update stage=apt-get-update'));
  assert.ok(runStage.includes(repinCommand));
  const script = `
set -eu
publish_status() { printf '%s\n' "$1"; }
test_repin() { echo repin_called; return "$REPIN_STATUS"; }
${runStage.replace(repinCommand, "test_repin")}
run_stage "$1" sh -c 'exit "$UPDATE_STATUS"'
`;
  for (const stage of ["apt-get-upgrade", "dietpi-update"]) {
    for (const [updateStatus, repinStatus] of [[0, 0], [42, 0], [0, 43], [42, 43]]) {
      const result = spawnSync("/bin/sh", ["-c", script, "test", stage], {
        encoding: "utf8",
        env: { ...process.env, UPDATE_STATUS: String(updateStatus), REPIN_STATUS: String(repinStatus) },
      });
      const expectedStatus = updateStatus || repinStatus;
      assert.equal(result.status, expectedStatus, result.stderr);
      assert.match(result.stdout, /stage=nodered-docker-cli-repin\nrepin_called\n/);
      if (expectedStatus) {
        const failedStage = updateStatus ? stage : "nodered-docker-cli-repin";
        assert.ok(result.stdout.includes(`status=failed stage=${failedStage} exit_code=${expectedStatus}\n`));
      }
      if (updateStatus && repinStatus) {
        assert.ok(result.stderr.includes(`stage=nodered-docker-cli-repin exit_code=${repinStatus} after_failed_stage=${stage}`));
      }
    }
  }
});

test("the cron installer migrates direct update schedules to Node-RED bridges", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "daily-update-cron-test-"));
  const bin = path.join(fixture, "bin");
  const state = path.join(fixture, "crontab");
  const triggerDir = path.join(fixture, "trigger");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    state,
    "# Smart home Docker auto update - created by Codex\n" +
      "15 4 * * * /usr/bin/node /repo/scripts/docker-auto-update.mjs daily >> /repo/daily.log 2>&1\n" +
      "*/30 * * * * /usr/bin/node /repo/scripts/docker-auto-update.mjs ha-updates >> /repo/ha.log 2>&1\n",
  );
  fs.writeFileSync(path.join(bin, "crontab"), `#!/bin/sh\nif [ "\${1:-}" = "-l" ]; then cat "$FAKE_CRONTAB_STATE"; else cp "$1" "$FAKE_CRONTAB_STATE"; fi\n`);
  fs.chmodSync(path.join(bin, "crontab"), 0o755);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_CRONTAB_STATE: state,
    DAILY_UPDATE_TRIGGER_DIR: triggerDir,
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = spawnSync(installBridge, [], { encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(fs.statSync(triggerDir).mode & 0o2770, 0o2770);
  const installed = fs.readFileSync(state, "utf8");
  assert.equal((installed.match(/BEGIN Smart home Node-RED daily update bridge/g) ?? []).length, 1);
  assert.doesNotMatch(installed, /docker-auto-update\.mjs daily/);
  assert.doesNotMatch(installed, /docker-auto-update\.mjs ha-updates/);
  assert.match(installed, /process-update-stage-request\.sh dietpi/);
  assert.match(installed, /process-update-stage-request\.sh offsite-backup/);
  assert.match(installed, /process-update-stage-request\.sh home-assistant-core/);
  assert.match(installed, /process-update-stage-request\.sh containers/);
  assert.match(installed, /process-update-stage-request\.sh codex-cli/);
  assert.match(installed, /process-update-stage-request\.sh eva-exposure/);
  assert.match(installed, /process-update-stage-request\.sh codex-models/);
  assert.match(installed, /process-update-stage-request\.sh tailscale/);
  assert.match(installed, /process-update-stage-request\.sh raspberry-vault/);
  assert.match(installed, /process-repository-dependency-update-request\.sh/);
  assert.match(installed, /process-kia-uvo-update-request\.sh/);
  assert.match(installed, /process-alexa-media-update-request\.sh/);
  assert.match(installed, /promote-kia-uvo-candidate\.mjs/);
  const maintenanceWorkers = installed.split("\n").filter((line) =>
    line.includes(".daily-maintenance.lock"));
  assert.equal(maintenanceWorkers.length, 13);
  const hacsWorkers = installed.split("\n").filter((line) =>
    line.includes(".hacs-integration-update-worker.lock"));
  assert.equal(hacsWorkers.length, 3);
  assert.ok(hacsWorkers.every((line) => line.includes("/usr/bin/flock -w 55 ")));
  assert.match(installed, /nice -n 15 .*ionice -c 3/);
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("readiness report waits for every core service and names the ones still not ready", async () => {
  const { readinessReport, CORE_SERVICES } = await import("./service-readiness-report.mjs");
  assert.deepEqual(CORE_SERVICES, ["homeassistant", "mosquitto", "nodered", "zigbee2mqtt"]);
  let clock = 0;
  const probes = [];
  const ready = new Set(["mosquitto"]);
  const probe = (service) => { probes.push(service); return ready.has(service); };
  const sleep = async (ms) => { clock += ms; if (clock >= 20000) { ready.add("homeassistant"); ready.add("nodered"); } };
  const line = await readinessReport(CORE_SERVICES, { probe, deadlineMs: 60000, intervalMs: 10000, now: () => clock, sleep });
  assert.equal(line, "readiness=degraded:zigbee2mqtt");
  // A service already ready is not probed again.
  assert.equal(probes.filter((service) => service === "mosquitto").length, 1);
  assert.equal(await readinessReport(["nodered"], { probe: () => true, now: () => 0, sleep }), "readiness=ok");
});
