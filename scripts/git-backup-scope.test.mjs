import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));

// Isolated repository with a bare remote. The pre-push hook stands in for the
// canonical validation: it rejects a push whose docs/guide.md says BROKEN,
// which is what unfinished interactive work looks like to the real one.
function fixture({ scope = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "git-backup-scope-test-"));
  const env = {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file", GIT_TERMINAL_PROMPT: "0",
  };
  const repo = path.join(root, "repo");
  const remote = path.join(root, "remote.git");
  for (const dir of ["scripts", "docs", "nodered/tools", ".codex/memories", "homeassistant/packages"]) fs.mkdirSync(path.join(repo, dir), { recursive: true });
  fs.copyFileSync(path.join(scriptsDir, "git-backup.sh"), path.join(repo, "scripts", "git-backup.sh"));
  // Only the fixture's bare remote may receive these commits. Keep the real
  // residential pre-push policy out of this isolated scope test.
  fs.writeFileSync(path.join(repo, "scripts", "run-resource-safe.sh"),
    '#!/bin/sh\n[ "$1" = --pre-push ] && [ "$2" = "$PWD" ] && [ "$(git remote get-url --push --all origin)" = "$(dirname "$PWD")/remote.git" ]\n',
    { mode: 0o755 });
  if (scope) fs.copyFileSync(path.join(scriptsDir, "git-backup-scope.conf"), path.join(repo, "scripts", "git-backup-scope.conf"));
  fs.writeFileSync(path.join(repo, "scripts", "security-scan.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const write = (name, body) => fs.writeFileSync(path.join(repo, name), body);
  const git = (...args) => spawnSync("git", args, { env, cwd: repo, encoding: "utf8" });
  assert.equal(spawnSync("git", ["init", "--bare", "-q", remote], { env }).status, 0);
  assert.equal(spawnSync("git", ["init", "-q", repo], { env }).status, 0);
  git("config", "user.name", "Backup Test");
  git("config", "user.email", "backup@example.invalid");
  git("remote", "add", "origin", remote);
  write(".gitignore", ".git-backup.log\n.git-backup.lock\n");
  write("nodered/flows.json", "[]\n");
  write("homeassistant/packages/host-health.yaml", "active: previous\n");
  for (const file of locationTests) write(file, "// stable location regression\n");
  write("docs/guide.md", "stable\n");
  write("docs/old-name.md", "to be renamed\n");
  write(".codex/memories/topic.md", "record\n");
  write("scripts/alexa-media-upstream.json", "{\"version\":1}\n");
  write("README.md", "readme\n");
  git("add", ".");
  assert.equal(git("commit", "-m", "test: create scope fixture").status, 0);
  git("branch", "-M", "main");
  assert.equal(git("remote", "get-url", "--push", "--all", "origin").stdout.trim(), remote);
  assert.equal(git("push", "-u", "origin", "main").status, 0);
  fs.writeFileSync(path.join(repo, ".git", "hooks", "pre-push"),
    "#!/bin/sh\nif git show HEAD:docs/guide.md | grep -q BROKEN; then echo 'pre-push: canonical validation rejected the commit' >&2; exit 1; fi\n", { mode: 0o755 });
  return { repo, git, write,
    read: (name) => fs.readFileSync(path.join(repo, name), "utf8"),
    backup: () => spawnSync("bash", ["scripts/git-backup.sh"], { env, cwd: repo, encoding: "utf8" }),
    log: () => fs.readFileSync(path.join(repo, ".git-backup.log"), "utf8"),
    committed: () => git("show", "--name-only", "--pretty=format:", "HEAD").stdout.trim().split("\n").filter(Boolean).sort(),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const locationTests = [
  "nodered/tools/test-arrival-context-flow.mjs",
  "nodered/tools/test-canonical-location-flow.mjs",
];

function unfinishedWork(f) {
  f.write("docs/guide.md", "BROKEN half-written\n");
  f.write("scripts/wip.mjs", "// not ready\n");
  f.write(".codex/memories/topic.md", "record being revised\n");
  f.write("README.md", "readme draft\n");
  for (const file of locationTests) f.write(file, "// revised with versioned evidence\n");
  f.git("mv", "docs/old-name.md", "docs/new-name.md");
}

test("runtime state is published while unfinished interactive work stays with its author", () => {
  const f = fixture();
  try {
    unfinishedWork(f);
    f.write("nodered/flows.json", "[{\"id\":\"n1\"}]\n");
    f.write("scripts/alexa-media-upstream.json", "{\"version\":2}\n");
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(f.committed(), ["nodered/flows.json", "scripts/alexa-media-upstream.json"]);
    assert.equal(f.git("rev-list", "--count", "origin/main..HEAD").stdout.trim(), "0", "published");
    // Nothing of the interactive work was lost, staged or published.
    assert.equal(f.read("docs/guide.md"), "BROKEN half-written\n");
    assert.equal(f.read("scripts/wip.mjs"), "// not ready\n");
    assert.equal(f.read("docs/new-name.md"), "to be renamed\n");
    assert.equal(f.git("show", "HEAD:docs/guide.md").stdout, "stable\n");
    assert.equal(f.git("show", "HEAD:docs/old-name.md").stdout, "to be renamed\n", "rename is not half-published");
    assert.equal(f.git("diff", "--cached", "--name-only").stdout, "", "index left clean");
    const status = f.git("status", "--porcelain").stdout;
    for (const expected of [" M docs/guide.md", " M .codex/memories/topic.md", " M README.md", "?? scripts/wip.mjs", "?? docs/new-name.md", " D docs/old-name.md"]) {
      assert.ok(status.split("\n").includes(expected), `${expected} missing from:\n${status}`);
    }
    for (const file of locationTests) {
      assert.equal(f.read(file), "// revised with versioned evidence\n");
      assert.equal(f.git("show", "HEAD:" + file).stdout, "// stable location regression\n");
    }
    assert.match(f.log(), /backup left 8 development path\(s\) to their author reason=development_paths_deferred/);
    assert.match(f.log(), /deferred=docs\/guide\.md/);
    assert.match(f.log(), /backup finished: pushed/);
  } finally { f.cleanup(); }
});

test("only interactive changes means a successful backup with nothing to publish", () => {
  const f = fixture();
  try {
    unfinishedWork(f);
    const head = f.git("rev-parse", "HEAD").stdout;
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.git("rev-parse", "HEAD").stdout, head);
    assert.match(f.log(), /backup finished: no changes/);
    assert.doesNotMatch(result.stdout, /git-backup-reason=/);
  } finally { f.cleanup(); }
});

test("without a scope file the previous whole-tree behaviour is kept", () => {
  const f = fixture({ scope: false });
  try {
    f.write("docs/guide.md", "finished\n");
    f.write("nodered/flows.json", "[1]\n");
    assert.equal(f.backup().status, 0);
    assert.deepEqual(f.committed(), ["docs/guide.md", "nodered/flows.json"]);
  } finally { f.cleanup(); }
});

test("a validation failure in runtime state is still a failure and restores the tree", () => {
  const f = fixture({ scope: false });
  try {
    f.write("docs/guide.md", "BROKEN\n");
    const head = f.git("rev-parse", "HEAD").stdout;
    const result = f.backup();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /git-backup-reason=validation_failed/);
    assert.equal(f.git("rev-parse", "HEAD").stdout, head);
    assert.equal(f.read("docs/guide.md"), "BROKEN\n");
  } finally { f.cleanup(); }
});

test("an invalid scope rule stops the backup before anything is committed", () => {
  for (const rule of ["defer ../outside", "defer /etc", "defer :(glob)**", "publish docs/", "defer docs/ extra", "defer do*cs"]) {
    const f = fixture();
    try {
      fs.appendFileSync(path.join(f.repo, "scripts", "git-backup-scope.conf"), `${rule}\n`);
      f.git("commit", "-qam", "test: change scope");
      f.git("push", "-q");
      f.write("nodered/flows.json", "[2]\n");
      const head = f.git("rev-parse", "HEAD").stdout;
      const result = f.backup();
      assert.equal(result.status, 1, rule);
      assert.match(result.stdout, /git-backup-reason=backup_scope_invalid/, rule);
      assert.equal(f.git("rev-parse", "HEAD").stdout, head, rule);
      assert.equal(f.git("diff", "--cached", "--name-only").stdout, "", rule);
      assert.equal(f.read("nodered/flows.json"), "[2]\n", rule);
    } finally { f.cleanup(); }
  }
});

const releaseFile = "homeassistant/packages/host-health.yaml";

function publishPendingRelease(f) {
  const prior = f.git("rev-parse", "HEAD").stdout.trim();
  f.write(releaseFile, "active: published\n");
  assert.equal(f.git("commit", "-qam", "test: publish staged release").status, 0);
  assert.equal(f.git("push", "-q").status, 0);
  const release = f.git("rev-parse", "HEAD").stdout.trim();
  f.write(".git/backup-release-hold", `${prior} ${release}\n${releaseFile}\n`);
  f.write(releaseFile, "active: previous\n");
  return release;
}

test("backup preserves exact prior release bytes and still publishes other runtime changes", () => {
  const f = fixture();
  try {
    publishPendingRelease(f);
    f.write("nodered/flows.json", "[1]\n");
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(f.committed(), ["nodered/flows.json"]);
    assert.equal(f.git("show", `origin/main:${releaseFile}`).stdout, "active: published\n");
    assert.equal(f.read(releaseFile), "active: previous\n");
    assert.equal(f.git("diff", "--cached", "--name-only").stdout, "");
    assert.match(f.log(), /reason=backup_release_pending/);

    f.write(releaseFile, "active: published\n");
    f.write("nodered/flows.json", "[2]\n");
    assert.equal(f.backup().status, 0);
    assert.deepEqual(f.committed(), ["nodered/flows.json"]);
    assert.equal(f.git("show", `origin/main:${releaseFile}`).stdout, "active: published\n");
  } finally { f.cleanup(); }
});

test("backup refuses unrelated edits to a release path before staging anything", () => {
  const f = fixture();
  try {
    const release = publishPendingRelease(f);
    f.write(releaseFile, "active: unrelated\n");
    f.write("nodered/flows.json", "[1]\n");
    const result = f.backup();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /git-backup-reason=backup_release_hold_drift/);
    assert.equal(f.git("rev-parse", "HEAD").stdout.trim(), release);
    assert.equal(f.git("diff", "--cached", "--name-only").stdout, "");
    assert.equal(f.read(releaseFile), "active: unrelated\n");
  } finally { f.cleanup(); }
});

test("the versioned scope only defers known author paths and keeps worker-written files", () => {
  const rules = fs.readFileSync(path.join(scriptsDir, "git-backup-scope.conf"), "utf8").split("\n")
    .filter((line) => line && !line.startsWith("#")).map((line) => line.split(" "));
  assert.ok(rules.every((rule) => rule.length === 2 && ["defer", "keep"].includes(rule[0])));
  const deferred = rules.filter(([kind]) => kind === "defer").map(([, value]) => value);
  const runtimeRules = deferred.filter((value) => !locationTests.includes(value));
  for (const runtime of ["homeassistant/", "nodered/", "zigbee2mqtt/", "appdaemon/", "mosquitto/", "docker-compose.yml"]) {
    assert.ok(!runtimeRules.some((value) => runtime.startsWith(value) || value.startsWith(runtime)), `${runtime} must stay in the backup`);
  }
  for (const [, value] of rules.filter(([kind]) => kind === "keep")) {
    assert.ok(deferred.some((prefix) => value.startsWith(prefix)), `${value} is only meaningful inside a deferred prefix`);
    assert.ok(fs.existsSync(path.join(scriptsDir, "..", value)), `${value} exists`);
  }
});

test("resource guard shares a read-only lock without truncation and rejects contention", { skip: process.platform !== "linux" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "validation-lock-test-"));
  const lock = path.join(dir, "shared.lock");
  const guard = path.join(scriptsDir, "run-resource-safe.sh");
  const run = (...args) => spawnSync(guard, args, {
    encoding: "utf8", env: { ...process.env, RESOURCE_SAFE_LOCK_FILE: lock }
  });
  try {
    fs.writeFileSync(lock, "preserve", { mode: 0o444 });
    const nested = run(guard, "true");
    assert.equal(nested.status, 75, nested.stderr);
    assert.match(nested.stderr, /another broad validation/);
    assert.equal(fs.readFileSync(lock, "utf8"), "preserve");
    assert.equal(run("true").status, 0);
    fs.unlinkSync(lock);
    assert.equal(run("true").status, 0);
    fs.unlinkSync(lock);
    fs.symlinkSync("/dev/null", lock);
    assert.equal(run("true").status, 75);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("published dashboard additions and pending Node-RED bytes survive backup", () => {
  const f = fixture();
  try {
    const prior = f.git("rev-parse", "HEAD").stdout.trim();
    const dash = "homeassistant/dashboards/seguranca.yaml";
    const flow = "nodered/flows.json";
    fs.mkdirSync(path.dirname(path.join(f.repo, dash)), {recursive:true});
    f.write(dash, "views: []\n");
    f.write(flow, "[1]\n");
    assert.equal(f.git("add", dash, flow).status, 0);
    assert.equal(f.git("commit", "-qm", "test: publish future files").status, 0);
    assert.equal(f.git("push", "-q").status, 0);
    const release = f.git("rev-parse", "HEAD").stdout.trim();
    f.write(".git/backup-release-hold", [prior+" "+release, dash, flow, ""].join("\n"));
    fs.unlinkSync(path.join(f.repo, dash));
    f.write(flow, "[]\n");
    f.write(releaseFile, "active: local\n");
    const r=f.backup();
    assert.equal(r.status, 0, r.stdout+r.stderr);
    assert.deepEqual(f.committed(), [releaseFile]);
    assert.equal(f.git("show", "origin/main:"+flow).stdout, "[1]\n");
    assert.equal(f.git("show", "origin/main:"+dash).stdout, "views: []\n");
    assert.equal(fs.existsSync(path.join(f.repo, dash)), false);
    f.write(flow, "[2]\n");
    assert.equal(f.backup().status, 1);
    f.write(flow, "[]\n");
    f.write(dash, "unreviewed\n");
    assert.equal(f.backup().status, 1);
    fs.unlinkSync(path.join(f.repo, dash));
    fs.symlinkSync("missing",path.join(f.repo,dash));
    assert.equal(f.backup().status, 1);
  } finally { f.cleanup(); }
});

test("preserve an executable tool only while the original mode also matches", () => {
  const f=fixture();
  try {
    const tool="homeassistant/tools/check.sh";
    const file=path.join(f.repo,tool);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    f.git("config","core.filemode","true");
    f.write(tool,"echo previous\n");
    fs.chmodSync(file,0o755);
    f.git("add",tool);
    assert.equal(f.git("commit","-qm","test: add tool").status,0);
    const base=f.git("rev-parse","HEAD").stdout.trim();
    f.write(tool,"echo published\n");
    assert.equal(f.git("commit","-qam","test: change tool").status,0);
    assert.equal(f.git("push","-q").status,0);
    const next=f.git("rev-parse","HEAD").stdout.trim();
    f.write(".git/backup-release-hold",[base+" "+next,tool,""].join("\n"));
    f.write(tool,"echo previous\n");
    f.write(releaseFile,"active: local\n");
    assert.equal(f.backup().status,0);
    assert.deepEqual(f.committed(),[releaseFile]);
    fs.chmodSync(file,0o644);
    assert.equal(f.backup().status,1);
  } finally {f.cleanup();}
});

test("backup keeps published vehicle resources pending without accepting other web assets or drift", () => {
  const f = fixture();
  try {
    const config = "homeassistant/configuration.yaml";
    const card = "homeassistant/www/vehicle-range-card.js";
    const other = "homeassistant/www/unrelated.js";
    const files = [config, card, other];
    fs.mkdirSync(path.dirname(path.join(f.repo, card)), {recursive:true});
    for (const file of files) f.write(file, "previous\n");
    assert.equal(f.git("add", ...files).status, 0);
    assert.equal(f.git("commit", "-qm", "test: original vehicle resources").status, 0);
    const base = f.git("rev-parse", "HEAD").stdout.trim();
    for (const file of files) f.write(file, "published\n");
    assert.equal(f.git("commit", "-qam", "test: publish vehicle resources").status, 0);
    assert.equal(f.git("push", "-q").status, 0);
    const target = f.git("rev-parse", "HEAD").stdout.trim();
    const hold = (...names) => f.write(".git/backup-release-hold", [base+" "+target, ...names, ""].join("\n"));
    hold(config, card);
    for (const file of [config, card]) f.write(file, "previous\n");
    f.write(releaseFile, "active: changed\n");
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout+result.stderr);
    assert.deepEqual(f.committed(), [releaseFile]);
    for (const file of [config, card]) {
      assert.equal(f.git("show", "origin/main:"+file).stdout, "published\n");
      assert.equal(f.read(file), "previous\n");
      f.write(file, "unreviewed\n");
      assert.match(f.backup().stdout, /git-backup-reason=backup_release_hold_drift/);
      f.write(file, "previous\n");
    }
    hold(config, card, other);
    assert.match(f.backup().stdout, /git-backup-reason=backup_release_hold_drift/);
    hold(config, card);
    for (const file of [config, card]) f.write(file, "published\n");
    assert.equal(f.backup().status, 0);
  } finally { f.cleanup(); }
});
