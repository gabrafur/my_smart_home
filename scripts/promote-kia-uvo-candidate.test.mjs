#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

import {
  assertCandidateContent,
  assertCandidatePublicMemory,
  findActiveHostUpdateStage,
  isAllowedCandidatePath,
  nextPromotionStatus,
  normalizeCandidateStatus,
  promotionCommitMatches,
  protectedComparisonBase,
  shouldResumeCandidateCleanup,
} from "./promote-kia-uvo-candidate.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const promotionScript = path.join(scriptDir, "promote-kia-uvo-candidate.mjs");
const mergeEntrypoint = path.join(scriptDir, "kia-uvo-codex-merge-entrypoint.sh");

test("candidate must pass public evidence verification before touching runtime", async () => {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-promotion-check-"));
  const root = path.dirname(scriptDir);
  const evidence = "docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md";
  const projected = path.join(staging, evidence);
  try {
    fs.mkdirSync(path.dirname(projected), { recursive: true });
    fs.writeFileSync(projected, execFileSync("git", ["show", `HEAD:${evidence}`], { cwd: root }));
    await assert.doesNotReject(assertCandidatePublicMemory(staging, [evidence], root));
    fs.appendFileSync(projected, "\nFixture amendment.\n");
    await assert.rejects(assertCandidatePublicMemory(staging, [evidence], root), /candidate_memory_evidence_changed/);
    fs.unlinkSync(projected);
    await assert.rejects(assertCandidatePublicMemory(staging, [evidence], root), /candidate_memory_evidence_changed/);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
});

test("live files awaiting activation do not count as candidate evidence", async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-live-evidence-"));
  const candidate = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-promotion-check-"));
  const evidence = "docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md";
  try {
    execFileSync("git", ["clone", "-q", "--shared", path.dirname(scriptDir), work]);
    fs.appendFileSync(path.join(work, evidence), "\nPrevious revision still active in the house.\n");
    fs.unlinkSync(path.join(work, "docs/GIT_BACKUP_NODERED.md"));
    fs.writeFileSync(path.join(work, "scripts/public-memory-check.mjs"),
      'export const checkPublicMemory = () => ({ errors: ["previous checker still active"] });\n');
    fs.copyFileSync(promotionScript, path.join(work, "scripts/promote-kia-uvo-candidate.mjs"));
    const active = await import(pathToFileURL(path.join(work, "scripts/promote-kia-uvo-candidate.mjs")));
    await assert.doesNotReject(active.assertCandidatePublicMemory(candidate, [], work));
  } finally {
    fs.rmSync(work, { recursive: true, force: true }); fs.rmSync(candidate, { recursive: true, force: true });
  }
});

test("Kia publication uses GitHub SSH 443 with strict host verification", () => {
  for (const file of [promotionScript, mergeEntrypoint]) {
    const source = fs.readFileSync(file, "utf8");
    assert.match(source, /Hostname=ssh\.github\.com/);
    assert.match(source, /HostKeyAlias=github\.com/);
    assert.match(source, /Port=443/);
    assert.match(source, /StrictHostKeyChecking=yes/);
  }
});

test("accepts only a successful pushed Kia UVO candidate", () => {
  const candidate = normalizeCandidateStatus({
    state: "success",
    target: "v3.11.0",
    branch: "codex/kia-uvo-3.11.0-20260831t154312z",
    commit: "dbdd9f75932bf16d71a8b9d91fc2a6ef8f85e012",
    pushed: true,
  });
  assert.equal(candidate.target, "v3.11.0");
  assert.equal(normalizeCandidateStatus({ state: "running" }), null);
  assert.throws(() => normalizeCandidateStatus({
    state: "success",
    target: "v3.11.0",
    branch: "main",
    commit: "dbdd9f75932bf16d71a8b9d91fc2a6ef8f85e012",
    pushed: true,
  }), /branch/);
});

test("promotion allowlist excludes infrastructure and secrets", () => {
  assert.equal(isAllowedCandidatePath("homeassistant/custom_components/kia_uvo/manifest.json"), true);
  assert.equal(isAllowedCandidatePath("scripts/kia-uvo-upstream.json"), true);
  assert.equal(isAllowedCandidatePath("docker-compose.yml"), false);
  assert.equal(isAllowedCandidatePath(".local-secrets/token"), false);
});

test("Kia promotion defers while another host update stage is active", () => {
  const triggerDir = fs.mkdtempSync(path.join(os.tmpdir(), "kia-promotion-stage-test-"));
  assert.equal(findActiveHostUpdateStage(triggerDir), null);
  fs.writeFileSync(path.join(triggerDir, "containers-processing"), "request\n");
  assert.equal(findActiveHostUpdateStage(triggerDir), "containers");
  fs.rmSync(triggerDir, { recursive: true, force: true });
});

test("only resumes candidate cleanup after main has been published", () => {
  const candidate = normalizeCandidateStatus({
    state: "success",
    target: "v3.11.0",
    branch: "codex/kia-uvo-3.11.0-20260831t154312z",
    commit: "dbdd9f75932bf16d71a8b9d91fc2a6ef8f85e012",
    pushed: true,
  });
  assert.equal(shouldResumeCandidateCleanup({
    state: "main_published",
    source_commit: candidate.commit,
  }, candidate), true);
  assert.equal(shouldResumeCandidateCleanup({
    state: "runtime_applied",
    source_commit: candidate.commit,
  }, candidate), false);
  assert.equal(shouldResumeCandidateCleanup({
    state: "main_published",
    source_commit: "f".repeat(40),
  }, candidate), false);
});

test("a new candidate lifecycle does not inherit stale promotion fields", () => {
  const next = nextPromotionStatus({
    source_commit: "a".repeat(40),
    state: "completed",
    commit: "b".repeat(40),
    pushed: true,
    resolution: "runtime_reconciled",
  }, {
    source_commit: "c".repeat(40),
    state: "applying",
    target: "v3.13.0",
  }, "2026-09-14T14:00:00.000Z");
  assert.deepEqual(next, {
    schema_version: 1,
    source_commit: "c".repeat(40),
    state: "applying",
    target: "v3.13.0",
    reason_code: null,
    failure_stage: null,
    effect_state: "unknown",
    updated_at: "2026-09-14T14:00:00.000Z",
  });
});

test("resume accepts a validated Kia commit before newer unrelated commits", () => {
  const expected = [
    "homeassistant/custom_components/kia_uvo/manifest.json",
    "scripts/kia-uvo-upstream.json",
  ];
  assert.equal(promotionCommitMatches(
    "fix(kia-uvo): merge upstream v3.13.0",
    [...expected].reverse(),
    "v3.13.0",
    expected,
  ), true);
  assert.equal(promotionCommitMatches(
    "fix(updates): preserve privacy in Git transport rules",
    ["scripts/promote-kia-uvo-candidate.mjs"],
    "v3.13.0",
    expected,
  ), false);
  assert.equal(protectedComparisonBase({
    resumeGit: true,
    parent: "candidate-parent",
    appliedCommit: "local-promotion-commit",
  }), "local-promotion-commit");
  assert.equal(protectedComparisonBase({
    resumeGit: false,
    parent: "candidate-parent",
    appliedCommit: null,
  }), "candidate-parent");
  assert.throws(() => protectedComparisonBase({
    resumeGit: true,
    parent: "candidate-parent",
    appliedCommit: null,
  }), /promotion commit is unavailable/);
  assert.equal(protectedComparisonBase({
    resumeGit: true,
    parent: "candidate-parent",
    appliedCommit: null,
    verifiedUncommittedCandidate: true,
  }), "candidate-parent", "verified runtime bytes can resume before the promotion commit exists");
});

test("candidate comparison supports deleted files and rejects incomplete or altered runtime bytes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kia-candidate-content-test-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (subject) => git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", subject);
  try {
    git("init", "--quiet");
    const prefix = "homeassistant/custom_components/kia_uvo/";
    fs.mkdirSync(path.join(root, prefix), { recursive: true });
    const deleted = prefix + "old.py";
    const retained = prefix + "coordinator.py";
    fs.writeFileSync(path.join(root, deleted), "old implementation\n");
    fs.writeFileSync(path.join(root, retained), "old coordinator\n");
    git("add", ".");
    commit("test: create previous integration fixture");
    fs.unlinkSync(path.join(root, deleted));
    fs.writeFileSync(path.join(root, retained), "candidate coordinator\n");
    git("add", "-A");
    commit("test: remove obsolete upstream file");
    const candidate = { commit: git("rev-parse", "HEAD") };
    assertCandidateContent(candidate, [deleted, retained], root);
    fs.writeFileSync(path.join(root, deleted), "unexpected leftover\n");
    assert.throws(() => assertCandidateContent(candidate, [deleted, retained], root), /deletion was not applied/);
    fs.unlinkSync(path.join(root, deleted));
    fs.writeFileSync(path.join(root, retained), "unrelated edit\n");
    assert.throws(() => assertCandidateContent(candidate, [deleted, retained], root), /differs from candidate/);
    fs.unlinkSync(path.join(root, retained));
    fs.symlinkSync("missing-target", path.join(root, retained));
    assert.throws(() => assertCandidateContent(candidate, [deleted, retained], root), /not a regular file/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runtime promotion waits for unrelated work and resumes Git without reinstalling", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kia-git-resume-"));
  const remote = path.join(root, "remote.git");
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  const git = (...args) => execFileSync("git", args, { cwd: work, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
    git("init", "-b", "main"); git("config", "user.email", "test@example.invalid"); git("config", "user.name", "Fixture");
    fs.mkdirSync(path.join(work, "scripts"));
    fs.copyFileSync(promotionScript, path.join(work, "scripts/promote-kia-uvo-candidate.mjs"));
    fs.copyFileSync(path.join(scriptDir, "kia-uvo-baseline-reconciliation.mjs"), path.join(work, "scripts/kia-uvo-baseline-reconciliation.mjs"));
    fs.copyFileSync(path.join(scriptDir, "kia-repository-record.mjs"), path.join(work, "scripts/kia-repository-record.mjs"));
    fs.writeFileSync(path.join(work, "scripts/commit-message-check.mjs"), "// fixture: commit message is asserted below\n");
    const component = "homeassistant/custom_components/kia_uvo/coordinator.py";
    fs.mkdirSync(path.dirname(path.join(work, component)), { recursive: true });
    fs.writeFileSync(path.join(work, component), "previous\n");
    fs.writeFileSync(path.join(work, "scripts/kia-uvo-upstream.json"), "{}\n");
    git("add", "."); git("commit", "-m", "test: create base");
    git("remote", "add", "origin", remote); git("push", "-u", "origin", "main");
    const branch = "codex/kia-uvo-3.18.0-20261016t060526z";
    git("checkout", "-b", branch);
    fs.writeFileSync(path.join(work, component), "candidate\n");
    const upstream = "a".repeat(40);
    const metadata = JSON.stringify({ base_version: "v3.18.0", base_commit: upstream });
    fs.writeFileSync(path.join(work, "scripts/kia-uvo-upstream.json"), metadata);
    git("add", "."); git("commit", "-m", "fix(kia-uvo): merge upstream v3.18.0");
    const commit = git("rev-parse", "HEAD"); git("push", "origin", branch); git("checkout", "main");
    // Simulate a successfully validated runtime, never a device operation.
    fs.writeFileSync(path.join(work, component), "candidate\n");
    fs.writeFileSync(path.join(work, "scripts/kia-uvo-upstream.json"), metadata);
    const state = path.join(root, "state"); fs.mkdirSync(state);
    fs.writeFileSync(path.join(state, "status.json"), JSON.stringify({ state: "success", pushed: true, target: "v3.18.0", branch, commit }));
    fs.writeFileSync(path.join(state, "promotion-status.json"), JSON.stringify({ state: "runtime_applied", source_commit: commit }));
    const bin = path.join(root, "bin"); fs.mkdirSync(bin);
    // Resolve the public upstream tag deterministically; other Git operations are real.
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh
if [ "$1" = ls-remote ] && [ "$2" = https://github.com/Hyundai-Kia-Connect/kia_uvo.git ]; then
  [ ! -e "$KIA_UVO_MERGE_STATE_DIR/offline" ] || { echo 'Could not resolve host: github.com' >&2; exit 128; }
  echo '${upstream} refs/tags/v3.18.0'
elif [ "$1" = push ] && [ "$3" = HEAD:main ]; then
  echo attempt >> "$KIA_TEST_PUSH_LOG"
  '${realGit}' "$@" || exit "$?"
  exit 1
else
  exec '${realGit}' "$@"
fi
`, { mode: 0o755 });
    const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH,
      KIA_UVO_MERGE_STATE_DIR: state, DAILY_UPDATE_TRIGGER_DIR: path.join(root, "triggers"),
      KIA_TEST_PUSH_LOG: path.join(root, "push-attempt.log"),
      KIA_UVO_SAFE_UPDATER: path.join(root, "must-never-be-invoked.mjs") };
    const invoke = () => execFileSync(process.execPath, [path.join(work, "scripts/promote-kia-uvo-candidate.mjs")], { cwd: work, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const status = () => JSON.parse(fs.readFileSync(path.join(state, "promotion-status.json")));
    // Unrelated edits stay on disk and out of the commit; staged ones still wait.
    fs.writeFileSync(path.join(work, "pending-release.txt"), "awaiting activation");
    fs.writeFileSync(path.join(work, "busy.txt"), "concurrent user work");
    git("add", "busy.txt");
    invoke();
    assert.equal(status().state, "applied_pending_git");
    assert.equal(status().reason_code, "working_tree_changed");
    assert.equal(fs.readFileSync(path.join(work, "busy.txt"), "utf8"), "concurrent user work");
    invoke(); // Repeated polls remain a wait, never a missing-commit failure.
    assert.equal(status().reason_code, "working_tree_changed");
    git("rm", "--cached", "--quiet", "busy.txt"); fs.unlinkSync(path.join(work, "busy.txt"));
    const stray = path.join(work, path.dirname(component), "stray.py");
    fs.writeFileSync(stray, "local edit inside the integration\n");
    invoke(); assert.equal(status().reason_code, "working_tree_changed");
    fs.unlinkSync(stray);
    fs.writeFileSync(path.join(state, "offline"), "");
    invoke(); assert.equal(status().state, "applied_pending_git");
    assert.equal(status().reason_code, "remote_unavailable");
    fs.unlinkSync(path.join(state, "offline"));
    // A competing host update must not lose the runtime-applied checkpoint.
    fs.mkdirSync(env.DAILY_UPDATE_TRIGGER_DIR);
    fs.writeFileSync(path.join(env.DAILY_UPDATE_TRIGGER_DIR, "containers-processing"), "busy");
    invoke(); assert.equal(status().state, "applied_pending_git");
    assert.equal(status().reason_code, "host_update_in_progress");
    fs.unlinkSync(path.join(env.DAILY_UPDATE_TRIGGER_DIR, "containers-processing"));
    // A remote-only documentation commit is expected coordination, not divergence.
    const peer = path.join(root, "peer");
    execFileSync("git", ["clone", "-b", "main", remote, peer], { stdio: "ignore" });
    const peerGit = (...args) => execFileSync("git", args, { cwd: peer, stdio: "ignore" });
    peerGit("config", "user.email", "test@example.invalid"); peerGit("config", "user.name", "Fixture");
    fs.writeFileSync(path.join(peer, "docs.txt"), "published docs\n");
    peerGit("add", "."); peerGit("commit", "-m", "docs: publish unrelated documentation"); peerGit("push", "origin", "main");
    invoke(); assert.equal(status().state, "applied_pending_git");
    assert.equal(status().reason_code, "main_behind_remote");
    git("merge", "--ff-only", "origin/main");
    fs.writeFileSync(path.join(work, component), "tampered\n");
    assert.throws(invoke, /Command failed/);
    assert.equal(status().reason_code, "git_publication_failed", "byte mismatch must remain an actionable failure");
    fs.writeFileSync(path.join(work, component), "candidate\n");
    invoke();
    assert.equal(status().state, "completed");
    assert.equal(status().reason_code, null);
    assert.equal(status().candidate_branch_deleted, true);
    assert.equal(git("status", "--porcelain"), "?? pending-release.txt");
    assert.equal(git("show", "-s", "--format=%s"), "fix(kia-uvo): merge upstream v3.18.0");
    assert.equal(git("rev-parse", "HEAD"), git("rev-parse", "origin/main"));
    assert.equal(status().component_commit, git("rev-parse", "HEAD"));
    assert.equal(fs.readFileSync(env.KIA_TEST_PUSH_LOG, "utf8"), "attempt\n");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
