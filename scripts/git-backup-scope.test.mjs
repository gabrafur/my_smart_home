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

test("a live edit over a release path is held and reported while the rest is backed up", () => {
  const f = fixture();
  try {
    publishPendingRelease(f);
    f.write(releaseFile, "active: unrelated\n");
    f.write("nodered/flows.json", "[1]\n");
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(f.committed(), ["nodered/flows.json"]);
    assert.equal(f.git("show", `origin/main:${releaseFile}`).stdout, "active: published\n");
    assert.equal(f.git("diff", "--cached", "--name-only").stdout, "");
    assert.equal(f.read(releaseFile), "active: unrelated\n");
    assert.match(f.log(), new RegExp("pending=live_differs " + releaseFile));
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
    const head = f.git("rev-parse", "HEAD").stdout;
    const untouched = () => {
      assert.equal(f.backup().status, 0);
      assert.equal(f.git("rev-parse", "HEAD").stdout, head);
    };
    f.write(flow, "[2]\n");
    untouched();
    f.write(flow, "[]\n");
    f.write(dash, "unreviewed\n");
    untouched();
    fs.unlinkSync(path.join(f.repo, dash));
    fs.symlinkSync("missing",path.join(f.repo,dash));
    untouched();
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
    const head=f.git("rev-parse","HEAD").stdout;
    fs.chmodSync(file,0o644);
    assert.equal(f.backup().status,0);
    assert.equal(f.git("rev-parse","HEAD").stdout,head);
    assert.match(f.log(),/pending=live_differs homeassistant\/tools\/check\.sh/);
  } finally {f.cleanup();}
});

test("backup keeps published vehicle resources pending and never publishes a live difference", () => {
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
      assert.equal(f.backup().status, 0);
      assert.equal(f.git("show", "origin/main:"+file).stdout, "published\n");
      f.write(file, "previous\n");
    }
    for (const file of [config, card]) f.write(file, "published\n");
    assert.equal(f.backup().status, 0);
  } finally { f.cleanup(); }
});

// A publication that reaches the remote from another machine, as the PC does.
function publishElsewhere(f, change, message = "feat: publish from another machine") {
  const clone = path.join(path.dirname(f.repo), "pc");
  const env = { PATH: process.env.PATH, HOME: path.dirname(f.repo), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file" };
  const git = (...args) => spawnSync("git", ["-c", "user.name=PC", "-c", "user.email=pc@example.invalid", ...args], { env, cwd: clone, encoding: "utf8" });
  fs.rmSync(clone, { recursive: true, force: true });
  assert.equal(spawnSync("git", ["clone", "-q", "-b", "main", path.join(path.dirname(f.repo), "remote.git"), clone], { env }).status, 0);
  change(clone);
  assert.equal(git("add", "-A").status, 0);
  const commit = git("commit", "--allow-empty", "-qm", message);
  assert.equal(commit.status, 0, commit.stdout + commit.stderr);
  assert.equal(git("push", "-q").status, 0);
  return git("rev-parse", "HEAD").stdout.trim();
}
const put = (root, name, body) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), body); };
const remoteFile = (f, name) => f.git("show", "origin/main:" + name).stdout;
const ledger = (f) => path.join(f.repo, ".git", "backup-release-pending");
function liveSnapshot(f) {
  const out = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(f.repo, dir), { withFileTypes: true })) {
      const name = path.join(dir, entry.name);
      if (name === ".git" || name.startsWith(".git-backup.")) continue;
      if (entry.isDirectory()) walk(name);
      else { const s = fs.lstatSync(path.join(f.repo, name)); out[name] = [s.ino, s.mode, s.mtimeMs, fs.readFileSync(path.join(f.repo, name), "utf8")]; }
    }
  };
  walk("");
  return out;
}

test("publications from another machine no longer block the next backups or touch the house", () => {
  const f = fixture();
  try {
    publishElsewhere(f, (c) => { put(c, releaseFile, "active: one\n"); put(c, "homeassistant/www/new.js", "new\n"); put(c, "docs/guide.md", "new guide\n"); fs.unlinkSync(path.join(c, "docs/old-name.md")); });
    f.write("nodered/flows.json", "[1]\n");
    const before = liveSnapshot(f);
    const first = f.backup();
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.deepEqual(liveSnapshot(f), before, "no live file was written");
    assert.deepEqual(f.committed(), ["nodered/flows.json"]);
    assert.equal(remoteFile(f, releaseFile), "active: one\n");
    assert.equal(remoteFile(f, "homeassistant/www/new.js"), "new\n", "a published addition is not deleted");
    assert.notEqual(f.git("cat-file", "-e", "origin/main:docs/old-name.md").status, 0, "a published removal is not undone");
    assert.match(f.log(), /reason=release_adopted/);

    // A second release over the same path before the first is activated.
    publishElsewhere(f, (c) => put(c, releaseFile, "active: two\n"));
    assert.equal(f.backup().status, 0);
    assert.equal(remoteFile(f, releaseFile), "active: two\n");
    assert.match(fs.readFileSync(ledger(f), "utf8"), new RegExp(releaseFile));

    // Partial activation: neither the old nor the published content.
    f.write(releaseFile, "active: partial\n");
    f.write("docs/guide.md", "draft of the author\n");
    assert.equal(f.backup().status, 0);
    assert.equal(f.git("show", "refs/backup/live:docs/guide.md").stdout, "new guide\n", "authoring work is not house state");
    assert.equal(remoteFile(f, releaseFile), "active: two\n");
    assert.match(f.log(), new RegExp("pending=live_differs " + releaseFile));

    assert.match(f.log(), /backup kept 1 live file\(s\) only on this disk oldest_days=0 reason=live_differs/);
    assert.equal(f.git("show", "refs/backup/live:" + releaseFile).stdout, "active: partial\n");
    const kept = f.git("rev-parse", "refs/backup/live").stdout;
    assert.equal(f.backup().status, 0);
    assert.equal(f.git("rev-parse", "refs/backup/live").stdout, kept, "no new version without a change");
    assert.equal(f.git("ls-remote", "origin").stdout.includes("refs/backup"), false, "local references are never pushed");

    // Complete activation releases the path; later live changes are backed up.
    f.write(releaseFile, "active: two\n");
    assert.equal(f.backup().status, 0);
    assert.match(fs.readFileSync(ledger(f), "utf8"), new RegExp("active\t.*" + releaseFile));
    f.write(releaseFile, "active: changed by the service\n");
    assert.equal(f.backup().status, 0);
    assert.equal(remoteFile(f, releaseFile), "active: changed by the service\n");

    // Undoing the activation does not undo the release.
    f.write(releaseFile, "active: previous\n");
    assert.equal(f.backup().status, 0);
    assert.equal(remoteFile(f, releaseFile), "active: changed by the service\n");

    // The whole release is active: nothing is held and the ledger is gone.
    f.write(releaseFile, "active: changed by the service\n");
    f.write("docs/guide.md", "new guide\n");
    put(f.repo, "homeassistant/www/new.js", "new\n");
    fs.unlinkSync(path.join(f.repo, "docs/old-name.md"));
    assert.equal(f.backup().status, 0);
    assert.equal(fs.existsSync(ledger(f)), false);
    assert.equal(f.git("status", "--porcelain").stdout, "");
  } finally { f.cleanup(); }
});

test("an unpublished automatic snapshot is recreated on top of a publication and kept as a reference", () => {
  const f = fixture();
  try {
    const guard = path.join(f.repo, "scripts", "run-resource-safe.sh");
    const allow = fs.readFileSync(guard, "utf8");
    fs.writeFileSync(guard, "#!/bin/sh\nexit 75\n");
    f.write("nodered/flows.json", "[1]\n");
    f.write(releaseFile, "active: service\n");
    assert.equal(f.backup().status, 75);
    const snapshot = f.git("rev-parse", "HEAD").stdout.trim();
    const published = publishElsewhere(f, (c) => put(c, releaseFile, "active: published\n"));
    fs.writeFileSync(guard, allow);
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(f.git("rev-parse", "HEAD^").stdout.trim(), published);
    assert.deepEqual(f.committed(), ["nodered/flows.json"]);
    assert.equal(remoteFile(f, releaseFile), "active: published\n", "the release is not reverted");
    assert.equal(f.read(releaseFile), "active: service\n");
    assert.equal(f.git("rev-parse", "refs/backup/superseded/" + snapshot).stdout.trim(), snapshot);
  } finally { f.cleanup(); }
});

test("somebody else's local commit, a merge in progress or a damaged ledger still needs a person", () => {
  const cases = {
    unnamed: (f) => { f.write("docs/guide.md", "author\n"); assert.equal(f.git("commit", "-qa", "--allow-empty-message", "-m", "").status, 0); },
    withdrawn: (f) => {
      f.write("nodered/flows.json", "[0]\n");
      assert.equal(f.backup().status, 0);
      const bare = path.join(path.dirname(f.repo), "remote.git");
      assert.equal(f.git("--git-dir=" + bare, "update-ref", "refs/heads/main", "refs/heads/main^").status, 0);
    },
    commit: (f) => { f.write("docs/guide.md", "author\n"); assert.equal(f.git("commit", "-qam", "docs: author work").status, 0); },
    merge: (f) => f.write(".git/MERGE_HEAD", f.git("rev-parse", "HEAD").stdout),
    ledger: (f) => f.write(".git/backup-release-pending", "release-pending v1\npending\t100644 short\tdocs/guide.md\n"),
    escape: (f) => f.write(".git/backup-release-pending", "release-pending v1\npending\tabsent\t../outside\n"),
    link: (f) => fs.symlinkSync("elsewhere", ledger(f)),
  };
  for (const [name, prepare] of Object.entries(cases)) {
    const f = fixture();
    try {
      prepare(f);
      const head = f.git("rev-parse", "HEAD").stdout;
      publishElsewhere(f, (c) => put(c, releaseFile, "active: published\n"));
      f.write("nodered/flows.json", "[1]\n");
      const result = f.backup();
      assert.equal(result.status, 1, name);
      assert.match(result.stdout, name === "merge" ? /reason=git_operation_in_progress/ : /reason=remote_diverged/, name);
      assert.equal(f.git("rev-parse", "HEAD").stdout, head, name);
      assert.equal(f.read("nodered/flows.json"), "[1]\n", name);
    } finally { f.cleanup(); }
  }
});

test("an adoption interrupted at any step is completed by the next backup", () => {
  for (const step of ["before-reference", "before-index"]) {
    const f = fixture();
    try {
      publishElsewhere(f, (c) => { put(c, releaseFile, "active: published\n"); put(c, "homeassistant/www/new.js", "new\n"); });
      const old = f.git("rev-parse", "HEAD").stdout.trim();
      // Stop the real script at the chosen point.
      const script = path.join(f.repo, "scripts", "git-backup.sh");
      const original = fs.readFileSync(script, "utf8");
      const marker = step === "before-reference" ? "  git update-ref -m \"backup: adopt" : "  log \"backup adopted";
      assert.equal(original.split(marker).length, 2, step);
      fs.writeFileSync(script, original.replace(marker, () => "  kill -9 $$\n" + marker), { mode: 0o755 });
      f.write("nodered/flows.json", "[1]\n");
      assert.equal(f.backup().signal, "SIGKILL", step);
      assert.equal(f.git("rev-parse", "HEAD").stdout.trim() === old, step === "before-reference", step);
      fs.writeFileSync(script, original, { mode: 0o755 });
      const result = f.backup();
      assert.equal(result.status, 0, step + result.stdout + result.stderr);
      assert.deepEqual(f.committed(), ["nodered/flows.json"], step);
      assert.equal(remoteFile(f, releaseFile), "active: published\n", step);
      assert.equal(remoteFile(f, "homeassistant/www/new.js"), "new\n", step);
      assert.equal(f.read(releaseFile), "active: previous\n", step);
    } finally { f.cleanup(); }
  }
});

test("the rules of a release already apply before its files are activated", () => {
  const f = fixture();
  try {
    const flag = "#!/bin/sh\ngit diff --cached --name-only | grep -qx homeassistant/www/token.js || exit 0\n" +
      "echo 'rule=x file=homeassistant/www/token.js line=1 category=y'\nexit 1\n";
    publishElsewhere(f, (c) => {
      fs.appendFileSync(path.join(c, ".gitignore"), "homeassistant/state.json\n");
      put(c, "scripts/security-scan.sh", flag);
      fs.appendFileSync(path.join(c, "scripts/git-backup-scope.conf"), "defer homeassistant/draft\n");
    });
    put(f.repo, "homeassistant/state.json", "private\n");
    put(f.repo, "homeassistant/www/token.js", "flagged\n");
    put(f.repo, "homeassistant/draft/a.yaml", "draft\n");
    put(f.repo, "homeassistant/www/ok.js", "ok\n");
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout + result.stderr + f.log());
    assert.deepEqual(f.committed(), ["homeassistant/www/ok.js"]);
  } finally { f.cleanup(); }
});

test("what a person staged survives, with or without a publication", () => {
  for (const published of [false, true]) {
    const f = fixture();
    try {
      f.git("rm", "-q", "--cached", "homeassistant/packages/host-health.yaml");
      fs.appendFileSync(path.join(f.repo, ".gitignore"), "homeassistant/packages/host-health.yaml\n");
      f.write("homeassistant/packages/host-health.yaml", "private\n");
      if (published) publishElsewhere(f, (c) => put(c, "homeassistant/www/new.js", "new\n"));
      assert.equal(f.backup().status, 0);
      assert.notEqual(f.git("cat-file", "-e", "origin/main:homeassistant/packages/host-health.yaml").status, 0);
      if (published) assert.equal(remoteFile(f, "homeassistant/www/new.js"), "new\n");
    } finally { f.cleanup(); }
  }
});

test("an open merge is never committed or discarded, even without a publication", () => {
  const f = fixture();
  try {
    f.git("checkout", "-qb", "side"); f.write("README.md", "side\n"); f.git("commit", "-qam", "side");
    f.git("checkout", "-q", "main"); f.write("README.md", "main\n"); f.git("commit", "-qam", "main");
    assert.notEqual(f.git("merge", "side").status, 0);
    const before = f.git("status", "--porcelain").stdout + f.git("rev-parse", "HEAD", "MERGE_HEAD").stdout;
    const result = f.backup();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /reason=git_operation_in_progress/);
    assert.equal(f.git("status", "--porcelain").stdout + f.git("rev-parse", "HEAD", "MERGE_HEAD").stdout, before);
  } finally { f.cleanup(); }
});

test("a lost ledger stops the backup instead of reverting the release", () => {
  const f = fixture();
  try {
    publishElsewhere(f, (c) => put(c, releaseFile, "active: published\n"));
    assert.equal(f.backup().status, 0);
    fs.unlinkSync(ledger(f));
    const result = f.backup();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /reason=backup_release_hold_drift/);
    assert.equal(remoteFile(f, releaseFile), "active: published\n");
  } finally { f.cleanup(); }
});

test("unusual names and permissions are held and released exactly", () => {
  const f = fixture();
  const names = ["homeassistant/a b ção'\".yaml", "homeassistant/[x]$(id)`*.yaml", "homeassistant/-n]\\.yaml"];
  try {
    publishElsewhere(f, (c) => { for (const n of names) put(c, n, "new\n"); fs.chmodSync(path.join(c, "README.md"), 0o755); });
    assert.equal(f.backup().status, 0);
    for (const n of names) { assert.equal(remoteFile(f, n), "new\n", n); put(f.repo, n, "new\n"); }
    fs.chmodSync(path.join(f.repo, "README.md"), 0o744);
    assert.equal(f.backup().status, 0);
    assert.equal(fs.existsSync(ledger(f)), false, f.log());
  } finally { f.cleanup(); }
});

test("a private file never leaves the house through a pending release", () => {
  const heldFile = "homeassistant/www/tok.json";
  const ignore = (c) => fs.appendFileSync(path.join(c, ".gitignore"), heldFile + "\n");
  const absent = (f) => assert.notEqual(f.git("cat-file", "-e", "origin/main:" + heldFile).status, 0);
  // Captured locally before the published rule existed.
  let f = fixture();
  try {
    const guard = path.join(f.repo, "scripts", "run-resource-safe.sh");
    const allow = fs.readFileSync(guard, "utf8");
    fs.writeFileSync(guard, "#!/bin/sh\nexit 75\n");
    put(f.repo, heldFile, "PRIVATE\n");
    assert.equal(f.backup().status, 75);
    publishElsewhere(f, ignore);
    fs.writeFileSync(guard, allow);
    f.write("nodered/flows.json", "[1]\n");
    assert.equal(f.backup().status, 0);
    absent(f);
    assert.deepEqual(f.committed(), ["nodered/flows.json"]);
    assert.equal(f.read(heldFile), "PRIVATE\n");
  } finally { f.cleanup(); }
  // Taken out of Git by the release, unchanged or changed in the house.
  f = fixture();
  try {
    put(f.repo, heldFile, "one\n");
    assert.equal(f.backup().status, 0);
    publishElsewhere(f, (c) => { ignore(c); fs.unlinkSync(path.join(c, heldFile)); });
    for (const body of ["one\n", "two\n"]) {
      put(f.repo, heldFile, body);
      f.write("nodered/flows.json", JSON.stringify([body]) + "\n");
      const result = f.backup();
      assert.equal(result.status, 0, result.stdout + result.stderr + f.log());
      absent(f);
      assert.equal(remoteFile(f, "nodered/flows.json"), JSON.stringify([body]) + "\n");
      assert.notEqual(f.git("rev-parse", "--verify", "-q", "refs/backup/live").status, 0);
    }
  } finally { f.cleanup(); }
  // An exception that the release removed no longer counts.
  f = fixture();
  try {
    f.write(".gitignore", "*.log\nhomeassistant/www/*.json\n!" + heldFile + "\n.git-backup.lock\n");
    assert.equal(f.backup().status, 0);
    publishElsewhere(f, (c) => put(c, ".gitignore", "*.log\nhomeassistant/www/*.json\n.git-backup.lock\n"));
    put(f.repo, heldFile, "PRIVATE\n");
    assert.equal(f.backup().status, 0);
    absent(f);
  } finally { f.cleanup(); }
  // Unstaged by a person after its activation, with the ledger still open.
  f = fixture();
  try {
    publishElsewhere(f, (c) => { put(c, releaseFile, "published\n"); put(c, "homeassistant/www/new.js", "new\n"); });
    f.write(releaseFile, "published\n");
    assert.equal(f.backup().status, 0);
    f.git("rm", "-q", "--cached", releaseFile);
    fs.appendFileSync(path.join(f.repo, ".gitignore"), releaseFile + "\n");
    f.write(releaseFile, "PRIVATE\n");
    assert.equal(f.backup().status, 0);
    assert.equal(remoteFile(f, releaseFile), "");
  } finally { f.cleanup(); }
});

test("files, folders and links that change kind do not stop the backup", () => {
  const f = fixture();
  try {
    put(f.repo, "homeassistant/kind/a.yaml", "a\n");
    put(f.repo, "homeassistant/plain.yaml", "plain\n");
    assert.equal(f.backup().status, 0);
    publishElsewhere(f, (c) => {
      fs.rmSync(path.join(c, "homeassistant/kind"), { recursive: true });
      fs.symlinkSync("plain.yaml", path.join(c, "homeassistant/kind"));
      fs.unlinkSync(path.join(c, "homeassistant/plain.yaml"));
      put(c, "homeassistant/plain.yaml/b.yaml", "b\n");
    });
    put(f.repo, "homeassistant/kind/new.yaml", "new\n");
    f.write("homeassistant/plain.yaml", "edited\n");
    for (const body of ["[1]\n", "[2]\n"]) {
      f.write("nodered/flows.json", body);
      const result = f.backup();
      assert.equal(result.status, 0, result.stdout + result.stderr + f.log());
      assert.equal(remoteFile(f, "nodered/flows.json"), body);
      assert.equal(remoteFile(f, "homeassistant/plain.yaml/b.yaml"), "b\n");
      assert.equal(f.git("ls-tree", "origin/main", "homeassistant/kind").stdout.slice(0, 6), "120000");
    }
  } finally { f.cleanup(); }
});

test("both scanners report, the hook gets a clean environment and an unreadable file hides nothing", () => {
  const f = fixture();
  try {
    const flag = (name) => "#!/bin/sh\ngit diff --cached --name-only | grep -qx homeassistant/www/" + name + " || exit 0\n" +
      "echo 'rule=x file=homeassistant/www/" + name + " line=1 category=y'\nexit 1\n";
    f.write("scripts/security-scan.sh", flag("a.js"));
    f.git("commit", "-qam", "test: scanner"); f.git("push", "-q");
    publishElsewhere(f, (c) => {
      put(c, "scripts/security-scan.sh", flag("b.js")); fs.appendFileSync(path.join(c, ".gitignore"), "x\n");
      put(c, releaseFile, "published\n"); put(c, "README.md", "published\n");
    });
    for (const n of ["a.js", "b.js", "ok.js"]) put(f.repo, "homeassistant/www/" + n, "x\n");
    f.write(releaseFile, "edited\n");
    f.write("README.md", "edited\n");
    fs.unlinkSync(path.join(f.repo, "README.md")); fs.mkdirSync(path.join(f.repo, "README.md"));
    fs.writeFileSync(path.join(f.repo, ".git/hooks/pre-push"), "#!/bin/sh\nenv | grep GIT_CONFIG_COUNT > ../hook-env\nexit 0\n", { mode: 0o755 });
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout + result.stderr + f.log());
    assert.deepEqual(f.committed(), ["homeassistant/www/ok.js"]);
    assert.equal(fs.readFileSync(path.join(f.repo, "../hook-env"), "utf8"), "");
    assert.equal(f.git("show", "refs/backup/live:" + releaseFile).stdout, "edited\n");
    assert.match(f.log(), /backup kept \d live file/);
  } finally { f.cleanup(); }
});

test("a file unstaged by a person stays private through empty and pending adoptions", () => {
  const heldFile = "homeassistant/www/held.json";
  for (const captured of [false, true]) {
    const f = fixture();
    try {
      const guard = path.join(f.repo, "scripts", "run-resource-safe.sh");
      const allow = fs.readFileSync(guard, "utf8");
      put(f.repo, heldFile, "one\n");
      assert.equal(f.backup().status, 0);
      if (captured) {
        put(f.repo, heldFile, "two\n");
        fs.writeFileSync(guard, "#!/bin/sh\nexit 75\n");
        assert.equal(f.backup().status, 75);
        fs.writeFileSync(guard, allow);
      }
      f.git("rm", "-q", "--cached", heldFile);
      fs.appendFileSync(path.join(f.repo, ".gitignore"), heldFile + "\n");
      put(f.repo, heldFile, "PRIVATE\n");
      publishElsewhere(f, (c) => { if (captured) put(c, releaseFile, "published\n"); }, !captured);
      for (const body of ["[1]\n", "[2]\n"]) {
        f.write("nodered/flows.json", body);
        const result = f.backup();
        assert.equal(result.status, 0, result.stdout + result.stderr + f.log());
        assert.equal(remoteFile(f, "nodered/flows.json"), body);
        assert.notEqual(f.git("cat-file", "-e", "origin/main:" + heldFile).status, 0);
      }
    } finally { f.cleanup(); }
  }
});

test("local ignore rules, large ignored folders and unusual names do not stop the backup", () => {
  const f = fixture();
  try {
    put(f.repo, "homeassistant/www/local.json", "one\n");
    assert.equal(f.backup().status, 0);
    publishElsewhere(f, (c) => {
      fs.unlinkSync(path.join(c, "homeassistant/www/local.json"));
      fs.appendFileSync(path.join(c, ".gitignore"), "homeassistant/bulk/\n");
    });
    fs.appendFileSync(path.join(f.repo, ".git/info/exclude"), "homeassistant/www/local.json\n");
    const bulk = path.join(f.repo, "homeassistant/bulk", "x".repeat(150));
    fs.mkdirSync(bulk, { recursive: true });
    for (let i = 0; i < 15000; i++) fs.writeFileSync(path.join(bulk, "y".repeat(40) + i), "");
    fs.writeFileSync(path.join(f.repo, ":(odd"), "x\n");
    f.write("nodered/flows.json", "[1]\n");
    const result = f.backup();
    assert.equal(result.status, 0, result.stdout + result.stderr + f.log());
    assert.equal(remoteFile(f, "nodered/flows.json"), "[1]\n");
    assert.equal(f.git("ls-tree", "-r", "--name-only", "origin/main", "homeassistant/bulk", "homeassistant/www/local.json").stdout, "");
  } finally { f.cleanup(); }
});

test("the recovery job never publishes over a release still to be activated", () => {
  const recovery = (f) => spawnSync("bash", ["scripts/git-backup.sh"], {
    cwd: f.repo, encoding: "utf8", env: { ...process.env, GIT_BACKUP_RECOVERY_JOB: "job" },
  });
  const held = /reason=backup_release_hold_drift/;
  const f = fixture();
  try {
    f.write(releaseFile, "previous\n");
    assert.equal(f.backup().status, 0);
    const release = publishElsewhere(f, (c) => put(c, releaseFile, "published\n"));
    assert.equal(f.backup().status, 0);
    assert.equal(recovery(f).status, 1);
    assert.match(f.log(), held);
    assert.equal(f.git("ls-remote", "origin", "refs/heads/main").stdout.slice(0, 40), release);
    // Activated: only the protected guard, absent here, still decides.
    f.write(releaseFile, "published\n");
    assert.equal(f.backup().status, 0);
    const before = f.log().match(new RegExp(held, "g")).length;
    assert.equal(recovery(f).status, 1);
    assert.equal(f.log().match(new RegExp(held, "g")).length, before);
    // The earlier operator file counts too.
    fs.writeFileSync(path.join(f.repo, ".git/backup-release-hold"), release + "\n" + releaseFile + "\n");
    assert.equal(recovery(f).status, 1);
    assert.equal(f.log().match(new RegExp(held, "g")).length, before + 1);
  } finally { f.cleanup(); }
});
