#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { currentBaselineReconciled } from "./kia-uvo-baseline-reconciliation.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const mergeStateDir = process.env.KIA_UVO_MERGE_STATE_DIR ||
  path.join(repoRoot, ".local-state/kia-uvo-merge");
const workerStatusPath = process.env.KIA_UVO_MERGE_STATUS_PATH ||
  path.join(mergeStateDir, "status.json");
const promotionStatusPath = process.env.KIA_UVO_PROMOTION_STATUS_PATH ||
  path.join(mergeStateDir, "promotion-status.json");
const promotionPublicStatusPath = process.env.KIA_UVO_PROMOTION_PUBLIC_STATUS_PATH ||
  path.join(mergeStateDir, "promotion-public-status.json");
const safeUpdater = process.env.KIA_UVO_SAFE_UPDATER ||
  path.join(scriptDir, "kia-uvo-safe-update.mjs");
const dailyUpdateTriggerDir = process.env.DAILY_UPDATE_TRIGGER_DIR ||
  path.join(repoRoot, "homeassistant/.daily-update-trigger");
const allowedPrefixes = ["homeassistant/custom_components/kia_uvo/"];
const allowedExact = new Set(["scripts/kia-uvo-upstream.json"]);

function log(message) {
  process.stdout.write(`[${new Date().toISOString()}] ${message}\n`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repoRoot,
    encoding: Object.hasOwn(options, "encoding") ? options.encoding : "utf8",
    input: options.input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: options.inherit ? "inherit" : [options.input ? "pipe" : "ignore", "pipe", "pipe"],
    env: { ...process.env, ...(options.env ?? {}) },
  });
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "").trim();
    throw new Error(`${command} ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return typeof result.stdout === "string" ? result.stdout.trim() : result.stdout;
}

function git(args, options = {}) {
  return run("git", args, options);
}

function configureGitHubSshTransport() {
  if (process.env.GIT_SSH_COMMAND?.trim()) return;
  const remote = git(["remote", "get-url", "origin"]);
  if (!/^git\x40github\.com:|^ssh:\/\/git\x40github\.com\//.test(remote)) return;
  // Git connects before the pre-push validation (10-20 min at idle priority).
  // Without keepalives the idle port-443 session was dropped and the push failed
  // after a passing validation (v4.1.0, 18/11/2026). git-backup.sh uses the same.
  // The GitHub key comes from the Raspberry vault when its ssh wrapper is installed (docs/raspberry-mcp/vault.md).
  const vaultSsh = "/usr/local/bin/raspberry-vault-ssh";
  const viaVault = fs.existsSync(vaultSsh);
  if (viaVault) process.env.GIT_SSH_VARIANT = "ssh";
  process.env.GIT_SSH_COMMAND = [
    viaVault ? vaultSsh : "ssh",
    "-o ServerAliveInterval=30",
    "-o ServerAliveCountMax=10",
    "-o BatchMode=yes",
    "-o StrictHostKeyChecking=yes",
    "-o Hostname=ssh.github.com",
    "-o HostKeyAlias=github.com",
    "-o Port=443",
  ].join(" ");
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writePublicStatus(status) {
  const publicStatus = {
    schema_version: 1,
    state: status?.state,
    target: status?.target,
    updated_at: status?.updated_at ?? status?.finished_at,
    reason_code: publicPromotionReason(status?.reason_code),
    ...promotionStageEvidence(status?.failure_stage),
  };
  const temporary = `${promotionPublicStatusPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(publicStatus)}\n`, { mode: 0o640 });
  fs.renameSync(temporary, promotionPublicStatusPath);
}

export function publicPromotionReason(value) {
  return ["working_tree_changed", "main_behind_remote", "remote_unavailable", "host_update_in_progress", "git_publication_failed", "candidate_preparation_error", "candidate_preflight_error", "candidate_memory_evidence_changed", "runtime_application_unconfirmed", "candidate_cleanup_error", "promotion_stage_unknown"].includes(value) ? value : null;
}

export class PromotionDeferred extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function assertPromotionWorkspace(actualPaths, expectedPaths) {
  if (actualPaths.some((file) => !expectedPaths.includes(file))) {
    throw new PromotionDeferred("working_tree_changed");
  }
}

export function nextPromotionStatus(previous, patch, updatedAt = new Date().toISOString()) {
  const sourceChanged = previous?.source_commit && patch?.source_commit &&
    previous.source_commit !== patch.source_commit;
  return {
    schema_version: 1,
    ...(sourceChanged ? {} : previous),
    ...patch,
    reason_code: publicPromotionReason(patch?.reason_code),
    ...promotionStageEvidence(patch?.failure_stage),
    updated_at: updatedAt,
  };
}

function writeStatus(patch) {
  let previous = {};
  try { previous = readJson(promotionStatusPath); } catch { /* first run */ }
  const next = nextPromotionStatus(previous, patch);
  fs.mkdirSync(path.dirname(promotionStatusPath), { recursive: true });
  const temporary = `${promotionStatusPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, promotionStatusPath);
  writePublicStatus(next);
  return next;
}

export function normalizeCandidateStatus(status) {
  const target = String(status?.target ?? "").trim();
  const branch = String(status?.branch ?? "").trim();
  const commit = String(status?.commit ?? "").trim();
  if (status?.state !== "success" || status?.pushed !== true) return null;
  if (!/^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?$/.test(target)) {
    throw new Error("invalid candidate target");
  }
  if (!/^codex\/kia-uvo-[a-z0-9.+-]+-\d{8}t\d{6}z$/.test(branch)) {
    throw new Error("invalid candidate branch");
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("invalid candidate commit");
  return { target, branch, commit };
}

export function isAllowedCandidatePath(file) {
  return allowedExact.has(file) || allowedPrefixes.some((prefix) => file.startsWith(prefix));
}

export function shouldResumeCandidateCleanup(promotion, candidate) {
  return promotion?.state === "main_published" &&
    promotion.source_commit === candidate.commit;
}

export function findActiveHostUpdateStage(triggerDir) {
  return ["dietpi", "home-assistant-core", "containers", "repository-dependency"]
    .find((stage) => fs.existsSync(path.join(triggerDir, `${stage}-processing`))) ?? null;
}

function readHaToken() {
  const tokenFile = process.env.KIA_UVO_HA_TOKEN_FILE ||
    path.join(repoRoot, ".local-secrets/ha-long-lived-token.txt");
  if (fs.existsSync(tokenFile)) {
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    if (token) return token;
  }
  if (process.env.HA_LONG_LIVED_TOKEN?.trim()) return process.env.HA_LONG_LIVED_TOKEN.trim();
  throw new Error("Home Assistant token is unavailable");
}

function changedPaths(commit) {
  return git(["diff-tree", "--no-commit-id", "--name-only", "-r", commit])
    .split("\n").filter(Boolean).sort();
}

function workingTreePaths() {
  // Published releases can wait for activation for days, so files outside the
  // integration never block it. Anything staged does: a commit would carry it.
  const tracked = git(["diff", "--no-renames", "--name-only"]).split("\n").filter(Boolean);
  const staged = git(["diff", "--cached", "--no-renames", "--name-only"]).split("\n").filter(Boolean);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
  return [...new Set([...staged, ...[...tracked, ...untracked].filter(isAllowedCandidatePath)])].sort();
}

function samePaths(left, right) {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

export function promotionCommitMatches(subject, paths, target, expectedPaths) {
  return subject === `fix(kia-uvo): merge upstream ${target}` &&
    samePaths([...paths].sort(), [...expectedPaths].sort());
}

function findPromotionCommit(candidate, expectedPaths) {
  return git([
    "rev-list", "--first-parent", "--max-count=64", "HEAD",
  ]).split("\n").filter(Boolean).find((commit) => promotionCommitMatches(
    git(["show", "-s", "--format=%s", commit]),
    changedPaths(commit),
    candidate.target,
    expectedPaths,
  ));
}

export function protectedComparisonBase({ resumeGit, parent, appliedCommit, verifiedUncommittedCandidate = false }) {
  if (!resumeGit) return parent;
  if (!appliedCommit && verifiedUncommittedCandidate) return parent;
  if (!appliedCommit) {
    throw new Error("runtime is applied but the promotion commit is unavailable");
  }
  return appliedCommit;
}

// A short network loss before any effect is a wait. Recording it as a failure
// would retire an approved candidate for good. Refused keys or refs still fail.
export function remoteUnavailable(message) {
  return /could not resolve host|temporary failure in name resolution|network is unreachable|no route to host|failed to connect to|connection (?:timed out|refused|reset)/i.test(message);
}

function remoteGit(args) {
  try { return git(args); }
  catch (error) {
    if (remoteUnavailable(String(error.message))) throw new PromotionDeferred("remote_unavailable");
    throw error;
  }
}

function fetchAndValidate(candidate, { resumeGit = false } = {}) {
  remoteGit([
    "fetch",
    "--no-tags",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
    `+refs/heads/${candidate.branch}:refs/remotes/origin/${candidate.branch}`,
  ]);
  const fetched = git(["rev-parse", `refs/remotes/origin/${candidate.branch}`]);
  if (fetched !== candidate.commit) throw new Error("candidate branch no longer matches worker commit");
  const remoteMain = git(["rev-parse", "refs/remotes/origin/main"]);
  const currentHead = git(["rev-parse", "HEAD"]);
  if (git(["branch", "--show-current"]) !== "main") throw new Error("active checkout is not on main");
  const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", remoteMain, currentHead], { cwd: repoRoot });
  if (ancestor.status !== 0) {
    const behind = spawnSync("git", ["merge-base", "--is-ancestor", currentHead, remoteMain], { cwd: repoRoot });
    if (behind.status === 0) throw new PromotionDeferred("main_behind_remote");
    throw new Error("local main has diverged from origin/main");
  }
  const parent = git(["rev-parse", `${candidate.commit}^`]);
  const basedOnCurrent = spawnSync("git", ["merge-base", "--is-ancestor", parent, currentHead], { cwd: repoRoot });
  if (basedOnCurrent.status !== 0) throw new Error("candidate is stale relative to main");
  const paths = changedPaths(candidate.commit);
  if (!paths.length || paths.some((file) => !isAllowedCandidatePath(file))) {
    throw new Error(`candidate paths rejected: ${paths.join(", ") || "none"}`);
  }
  if (resumeGit) assertPromotionWorkspace(workingTreePaths(), paths);
  const appliedCommit = resumeGit ? findPromotionCommit(candidate, paths) : null;
  let verifiedUncommittedCandidate = false;
  if (resumeGit && !appliedCommit && samePaths(workingTreePaths(), paths)) {
    assertCandidateContent(candidate, paths);
    verifiedUncommittedCandidate = true;
  }
  const comparisonBase = protectedComparisonBase({
    resumeGit,
    parent,
    appliedCommit,
    verifiedUncommittedCandidate,
  });
  const newerProtectedChanges = git([
    "diff",
    "--name-only",
    `${comparisonBase}..HEAD`,
    "--",
    "homeassistant/custom_components/kia_uvo",
    "scripts/kia-uvo-upstream.json",
  ]).split("\n").filter(Boolean);
  if (newerProtectedChanges.length) {
    throw new Error(`candidate is stale for protected paths: ${newerProtectedChanges.join(", ")}`);
  }
  const subject = git(["show", "-s", "--format=%s", candidate.commit]);
  if (subject !== `fix(kia-uvo): merge upstream ${candidate.target}`) {
    throw new Error("candidate commit subject does not match target");
  }
  const metadataText = git(["show", `${candidate.commit}:scripts/kia-uvo-upstream.json`]);
  const metadata = JSON.parse(metadataText);
  if (metadata.base_version !== candidate.target || !/^[0-9a-f]{40}$/.test(metadata.base_commit)) {
    throw new Error("candidate metadata does not match target");
  }
  const refs = remoteGit([
    "ls-remote",
    "https://github.com/Hyundai-Kia-Connect/kia_uvo.git",
    `refs/tags/${candidate.target}`,
    `refs/tags/${candidate.target}^{}`,
  ]).split("\n").filter(Boolean);
  const official = refs.find((line) => line.endsWith("^{}"))?.split(/\s+/)[0] ||
    refs[0]?.split(/\s+/)[0];
  if (!official || official !== metadata.base_commit) {
    throw new Error("candidate metadata is not bound to the official upstream tag");
  }
  return paths;
}

function extractCandidate(candidate, destination) {
  const archive = run("git", [
    "archive",
    candidate.commit,
    "homeassistant/custom_components/kia_uvo",
    "scripts/kia-uvo-upstream.json",
  ], { encoding: null });
  run("tar", ["-x", "-C", destination], { input: archive });
}

// The promotion commit is HEAD plus the candidate. Live files can still await
// activation, so they say nothing about the evidence that would be published.
export async function assertCandidatePublicMemory(candidateRoot, changed, root = repoRoot) {
  const published = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-published-"));
  try {
    run("tar", ["-x", "-C", published], { input: run("git", ["archive", "HEAD"], { cwd: root, encoding: null }) });
    const tracked = new Set(run("git", ["ls-tree", "-r", "-z", "--name-only", "HEAD"], { cwd: root }).split("\0").filter(Boolean));
    await assertPublishedMemory(candidateRoot, changed, published, tracked);
  } finally {
    fs.rmSync(published, { recursive: true, force: true });
  }
}

export async function assertPublishedMemory(candidateRoot, changed, root, tracked) {
  // The active checker can also await activation; use the one being published.
  const { checkPublicMemory } = await import(pathToFileURL(path.join(root, "scripts/public-memory-check.mjs")));
  const contentsOverrides = new Map();
  for (const file of changed) {
    const candidateFile = path.join(candidateRoot, file);
    const stat = fs.lstatSync(candidateFile, { throwIfNoEntry: false });
    if (!stat) {
      tracked.delete(file);
      continue;
    }
    if (!stat.isFile()) throw new Error(`candidate path is not a regular file: ${file}`);
    tracked.add(file);
    contentsOverrides.set(file, fs.readFileSync(candidateFile, "utf8"));
  }
  const { errors } = checkPublicMemory({ repoRoot: root, trackedFiles: [...tracked], contentsOverrides });
  if (errors.length) {
    log(`Kia UVO candidate blocked by public validation: ${errors.join(" | ")}`);
    throw new PromotionDeferred("candidate_memory_evidence_changed");
  }
}

export function assertCandidateContent(candidate, paths, root = repoRoot) {
  const entries = run("git", ["ls-tree", "-z", candidate.commit, "--", ...paths], { cwd: root });
  const tree = new Map(entries.split("\0").filter(Boolean).map((entry) => {
    const separator = entry.indexOf("\t");
    return [entry.slice(separator + 1), entry.slice(0, separator)];
  }));
  for (const file of paths) {
    const actualPath = path.join(root, file);
    const stat = fs.lstatSync(actualPath, { throwIfNoEntry: false });
    if (!tree.has(file)) {
      if (stat) throw new Error(`candidate deletion was not applied: ${file}`);
      continue;
    }
    if (!/^100(?:644|755) blob [0-9a-f]+$/.test(tree.get(file)) || !stat?.isFile()) {
      throw new Error(`candidate path is not a regular file: ${file}`);
    }
    const expected = run("git", ["show", `${candidate.commit}:${file}`], { cwd: root, encoding: null });
    if (!Buffer.from(expected).equals(fs.readFileSync(actualPath))) {
      throw new Error(`runtime result differs from candidate content: ${file}`);
    }
  }
}

function commitAndPush(candidate, expectedPaths) {
  const actualPaths = workingTreePaths();
  assertPromotionWorkspace(actualPaths, expectedPaths);
  if (actualPaths.length && !samePaths(actualPaths, expectedPaths)) {
    throw new Error(`runtime result differs from candidate paths: ${actualPaths.join(", ") || "none"}`);
  }
  if (actualPaths.length) {
    assertCandidateContent(candidate, actualPaths);
    git(["add", "--", ...actualPaths]);
    const subject = `fix(kia-uvo): merge upstream ${candidate.target}`;
    run("node", ["scripts/commit-message-check.mjs", "--subject", subject]);
    git(["commit", "-m", subject], { inherit: true });
  } else {
    assertCandidateContent(candidate, expectedPaths);
  }
  const componentCommit = findPromotionCommit(candidate, expectedPaths);
  if (!componentCommit) throw new Error("runtime is applied but the promotion commit is unavailable");
  const commit = git(["rev-parse", "HEAD"]);
  const remoteMain = () => git(["ls-remote", "--exit-code", "origin", "refs/heads/main"]);
  const expected = `${commit}\trefs/heads/main`;
  if (remoteMain() === expected) return { commit, component_commit: componentCommit };
  try {
    git(["push", "origin", "HEAD:main"], { inherit: true });
  } catch (error) {
    if (remoteMain() !== expected) throw error;
    return { commit, component_commit: componentCommit };
  }
  if (remoteMain() !== expected) throw new Error("Kia UVO main publication readback differs from local HEAD");
  return { commit, component_commit: componentCommit };
}

function deleteCandidateBranch(candidate) {
  const remote = git([
    "ls-remote",
    "--heads",
    "origin",
    `refs/heads/${candidate.branch}`,
  ]).split("\n").filter(Boolean);
  if (!remote.length) return true;
  const remoteCommit = remote[0].split(/\s+/)[0];
  if (remoteCommit !== candidate.commit) {
    throw new Error("candidate branch changed after main was published");
  }
  git(["push", "origin", "--delete", candidate.branch], { inherit: true });
  return true;
}

async function collectRuntimeProof(candidate) {
  const { readCandidateRuntimeProof } = await import("./kia-uvo-safe-update.mjs");
  return readCandidateRuntimeProof(candidate);
}

export function promotionRequiresReconciliation(promotion, exists = true, candidateCommit = null) {
  if (!exists) return false;
  // An interrupted application may already have effects. No new candidate or
  // scheduled request can decide its outcome. Preserve the original receipt.
  if (!promotion || typeof promotion !== "object" || Array.isArray(promotion)) return true;
  // A different candidate cannot overwrite an unfinished publication/cleanup.
  if (["runtime_applied", "applied_pending_git", "main_published"].includes(promotion.state) &&
      promotion.source_commit !== candidateCommit) return true;
  if (promotion.state === "failed" && promotion.source_commit !== candidateCommit) {
    // A terminal failure does not prove rollback. Only a positively recorded
    // failure before any runtime attempt permits a different future candidate.
    return promotionStageEvidence(promotion.failure_stage).effect_state !== "runtime_not_attempted" ||
      promotion.effect_state !== "runtime_not_attempted";
  }
  return ![
    "deferred", "runtime_applied", "applied_pending_git",
    "main_published", "completed", "failed",
  ].includes(promotion.state);
}

export function promotionStageEvidence(stage) {
  const stages = ["candidate_validation", "candidate_preflight", "candidate_extract", "runtime_apply", "git_publication", "candidate_cleanup"];
  if (!stages.includes(stage)) return { failure_stage: null, effect_state: "unknown" };
  const effect = stage === "runtime_apply" ? "runtime_outcome_unknown" :
    stage === "git_publication" ? "publication_outcome_unknown" :
    stage === "candidate_cleanup" ? "cleanup_outcome_unknown" : "runtime_not_attempted";
  return { failure_stage: stage, effect_state: effect };
}

// The same candidate may be tried again only when its receipt positively records
// that the runtime was never touched. Anything else is final. The wait starts at
// five minutes and doubles up to one hour, so a lasting fault stays cheap.
export function promotionRetryAllowed(promotion, now = Date.now()) {
  const untouched = "runtime_not_attempted";
  return promotion?.state === "failed" && promotion.effect_state === untouched &&
    promotionStageEvidence(promotion.failure_stage).effect_state === untouched &&
    now - Date.parse(promotion.finished_at) >=
      Math.min(60, 5 * 2 ** (Math.max(1, Number(promotion.failures) || 1) - 1)) * 60 * 1000;
}

export function promotionStageReason(stage) {
  const codes = { candidate_validation: "candidate_preparation_error", candidate_extract: "candidate_preparation_error",
    candidate_preflight: "candidate_preflight_error", runtime_apply: "runtime_application_unconfirmed",
    git_publication: "git_publication_failed", candidate_cleanup: "candidate_cleanup_error" };
  return Object.hasOwn(codes, stage) ? codes[stage] : "promotion_stage_unknown";
}

export async function promote({ checkOnly = false } = {}) {
  configureGitHubSshTransport();
  if (!fs.existsSync(workerStatusPath)) return false;
  const worker = readJson(workerStatusPath);
  const candidate = normalizeCandidateStatus(worker);
  if (!candidate) return false;
  let promotion = {};
  const promotionExists = fs.existsSync(promotionStatusPath);
  if (promotionExists) {
    try { promotion = readJson(promotionStatusPath); }
    catch { return false; } // Existing unreadable receipt is uncertain, not first run.
  }
  const requiresReconciliation = promotionRequiresReconciliation(promotion, promotionExists, candidate.commit);
  let reconciledBaseline = false;
  const verifyBaseline = async () => {
    try {
      return await currentBaselineReconciled({ repoRoot, candidate,
        previousRaw: fs.readFileSync(promotionStatusPath), readToken: readHaToken });
    } catch { return false; }
  };
  if (requiresReconciliation) {
    // Only a different candidate after a terminal failed attempt can use a
    // Root-attested current baseline. Applying/publication/cleanup stay blocked.
    if (promotion.state !== "failed" || promotion.source_commit === candidate.commit ||
        !(await verifyBaseline())) return false;
    reconciledBaseline = true;
  }
  if (shouldResumeCandidateCleanup(promotion, candidate)) {
    if (checkOnly) return false;
    try {
      const candidateBranchDeleted = deleteCandidateBranch(candidate);
      writeStatus({
        state: "completed",
        source_commit: candidate.commit,
        target: candidate.target,
        branch: candidate.branch,
        commit: promotion.commit,
        pushed: true,
        candidate_branch_deleted: candidateBranchDeleted,
        finished_at: new Date().toISOString(),
        reason: null,
      });
      log(`Kia UVO candidate cleanup completed target=${candidate.target}`);
      return true;
    } catch (error) {
      writeStatus({
        state: "main_published",
        source_commit: candidate.commit,
        target: candidate.target,
        branch: candidate.branch,
        commit: promotion.commit,
        pushed: true,
        reason: String(error.message).slice(0, 800),
        reason_code: "candidate_cleanup_error", failure_stage: "candidate_cleanup",
      });
      log(`Kia UVO candidate cleanup deferred target=${candidate.target}: ${error.message}`);
      throw error;
    }
  }
  if (promotion.source_commit === candidate.commit &&
      ["completed", "failed"].includes(promotion.state) && !promotionRetryAllowed(promotion)) {
    if (!checkOnly) writePublicStatus(promotion);
    return false;
  }
  const resumeGit = promotion.source_commit === candidate.commit &&
    ["runtime_applied", "applied_pending_git"].includes(promotion.state);
  const busyStage = findActiveHostUpdateStage(dailyUpdateTriggerDir);
  if (busyStage) {
    if (reconciledBaseline || checkOnly) return false; // Keep the original receipt.
    if (promotion.source_commit !== candidate.commit ||
        promotion.state !== (resumeGit ? "applied_pending_git" : "deferred") ||
        promotion.reason !== `host_update_in_progress:${busyStage}`) {
      writeStatus({
        state: resumeGit ? "applied_pending_git" : "deferred",
        source_commit: candidate.commit,
        target: candidate.target,
        reason: `host_update_in_progress:${busyStage}`,
        reason_code: "host_update_in_progress",
      });
    }
    return false;
  }
  let expectedPaths;
  let candidateRoot;
  let failureStage = "candidate_validation";
  let newRuntimeAttemptRecorded = false;
  try {
    if (!checkOnly && !resumeGit && workingTreePaths().length) {
      if (reconciledBaseline) return false;
      writeStatus({ state: "deferred", source_commit: candidate.commit, target: candidate.target, reason: "working_tree_not_clean", reason_code: "working_tree_changed" });
      return false;
    }
    if (!resumeGit && !checkOnly && (worker.preflight?.remote_acceptance !== "accepted" ||
        worker.preflight?.patch_replay !== "passed" || worker.preflight?.local_catalog !== "present" || worker.preflight?.account !== "logged_in")) {
      log("Kia UVO promotion blocked: worker acceptance missing");
      return false;
    }
    expectedPaths = fetchAndValidate(candidate, { resumeGit });
    if (checkOnly) {
      const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-promotion-check-"));
      try {
        failureStage = "candidate_extract";
        extractCandidate(candidate, temporaryRoot);
        failureStage = "candidate_preflight";
        await assertCandidatePublicMemory(temporaryRoot, expectedPaths);
        run("node", [safeUpdater, "check-candidate", "--target", candidate.target, "--candidate-root", temporaryRoot], { inherit: true });
      } finally {
        fs.rmSync(temporaryRoot, { recursive: true, force: true });
      }
      log(`Kia UVO candidate preflight passed target=${candidate.target}`);
      return true;
    }
    if (!resumeGit) {
      const baseline = git(["rev-parse", "HEAD"]);
      const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-promotion-"));
      candidateRoot = temporaryRoot;
      failureStage = "candidate_extract";
      extractCandidate(candidate, candidateRoot);
      failureStage = "candidate_preflight";
      await assertCandidatePublicMemory(candidateRoot, expectedPaths);
      run("node", [safeUpdater, "check-candidate", "--target", candidate.target, "--candidate-root", candidateRoot], { inherit: true });
      // Recheck the exact archive, old receipt, current files, HACS installed
      // metadata and live loader after candidate preparation, before any apply.
      if (reconciledBaseline && !(await verifyBaseline())) return false;
      if (git(["rev-parse", "HEAD"]) !== baseline || workingTreePaths().length) {
        throw new PromotionDeferred("working_tree_changed");
      }
      writeStatus({ state: "applying", source_commit: candidate.commit, target: candidate.target, branch: candidate.branch, reason: null });
      newRuntimeAttemptRecorded = true;
      failureStage = "runtime_apply";
      run("node", [safeUpdater, "apply-candidate", "--target", candidate.target, "--candidate-root", candidateRoot, "--candidate-commit", candidate.commit], {
        inherit: true,
        env: { HA_LONG_LIVED_TOKEN: readHaToken() },
      });
      const runtimeProof = await collectRuntimeProof(candidate);
      writeStatus({ state: "runtime_applied", source_commit: candidate.commit, target: candidate.target, branch: candidate.branch, runtime_proof: runtimeProof, reason: null });
      failureStage = "candidate_cleanup";
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
      candidateRoot = undefined;
    }
    failureStage = "git_publication";
    const publication = commitAndPush(candidate, expectedPaths);
    writeStatus({ state: "main_published", source_commit: candidate.commit, target: candidate.target, branch: candidate.branch, ...publication, pushed: true, reason: null });
    failureStage = "candidate_cleanup";
    const candidateBranchDeleted = deleteCandidateBranch(candidate);
    writeStatus({ state: "completed", source_commit: candidate.commit, target: candidate.target, branch: candidate.branch, ...publication, pushed: true, candidate_branch_deleted: candidateBranchDeleted, finished_at: new Date().toISOString(), reason: null });
    log(`Kia UVO candidate promoted target=${candidate.target} commit=${publication.commit.slice(0, 12)}`);
    return true;
  } catch (error) {
    if (checkOnly) throw error;
    if (reconciledBaseline && !newRuntimeAttemptRecorded) {
      log(`Kia UVO reconciled candidate preflight deferred target=${candidate.target} stage=${failureStage}`);
      throw error; // The original failed receipt and its Root archive survive.
    }
    const current = (() => { try { return readJson(promotionStatusPath); } catch { return {}; } })();
    if (error instanceof PromotionDeferred) {
      writeStatus({
        state: resumeGit || current.state === "runtime_applied" ? "applied_pending_git" : "deferred",
        source_commit: candidate.commit, target: candidate.target, branch: candidate.branch,
        reason: error.code, reason_code: error.code, finished_at: null,
        ...(error.code === "candidate_memory_evidence_changed" ? { failure_stage: "candidate_preflight" } : {}),
      });
      log(`Kia UVO promotion waiting target=${candidate.target} reason=${error.code}`);
      return false;
    }
    const state = current.state === "main_published"
      ? "main_published"
      : ["runtime_applied", "applied_pending_git"].includes(current.state)
        ? "applied_pending_git"
        : "failed";
    const failures = state !== "failed" ? undefined :
      current.state === "failed" && current.source_commit === candidate.commit ? (Number(current.failures) || 1) + 1 : 1;
    writeStatus({ state, failures, source_commit: candidate.commit, target: candidate.target, reason: String(error.message).slice(0, 800), reason_code: state === "applied_pending_git" ? "git_publication_failed" : promotionStageReason(failureStage), ...promotionStageEvidence(failureStage), finished_at: new Date().toISOString() });
    log(`Kia UVO candidate promotion failed target=${candidate.target}: ${error.message}`);
    throw error;
  } finally {
    if (candidateRoot) fs.rmSync(candidateRoot, { recursive: true, force: true });
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  try {
    await promote({ checkOnly: process.argv.includes("--check") });
  } catch {
    process.exitCode = 1;
  }
}
