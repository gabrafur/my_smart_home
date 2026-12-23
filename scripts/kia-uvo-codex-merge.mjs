#!/usr/bin/env node

import {workerPreflight,attemptFile,reserve,settle} from "./kia-uvo-preflight.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { newestModel } from "./codex-models.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const promptPath = path.join(repoRoot, "scripts", "kia-uvo-codex-merge.prompt.md");
const triggerPath = process.env.KIA_UVO_MERGE_TRIGGER_PATH || "/run/kia-uvo-merge-trigger/requested";
const processingPath = process.env.KIA_UVO_MERGE_PROCESSING_PATH || "/run/kia-uvo-merge-trigger/processing";
const statusPath = process.env.KIA_UVO_MERGE_STATUS_PATH || "/run/kia-uvo-merge/status.json";
const patchPath = process.env.KIA_UVO_MERGE_PATCH_PATH || "/run/kia-uvo-merge/candidate.patch";
const lockPath = process.env.KIA_UVO_MERGE_LOCK_PATH || "/run/kia-uvo-merge/codex-agent.lock";
const maxRuntimeMs = Number(process.env.KIA_UVO_MERGE_TIMEOUT_MS || 3 * 60 * 60 * 1000);
const pushEnabled = process.env.KIA_UVO_MERGE_PUSH !== "false";
const codexAuthSource = process.env.KIA_UVO_CODEX_AUTH_SOURCE || "/worker-auth/codex/auth.json";
const allowedPrefixes = ["homeassistant/custom_components/kia_uvo/"];
const allowedExact = new Set(["scripts/kia-uvo-upstream.json"]);
const requiredMarkers = [
  ["coordinator.py", "BR_CURRENT_APPLICATION_ID"],
  ["coordinator.py", "_install_br_client_compatibility"],
  ["coordinator.py", "async_refresh_day_trip_info"],
  ["coordinator.py", "_async_update_fuel_efficiency"],
  ["coordinator.py", "REMOTE_LOCATE_MIN_INTERVAL_S = 60"],
  ["coordinator.py", "BR_RATE_LIMIT_BACKOFF_S"],
  ["sensor.py", "RecentTripInfoEntity"],
  ["sensor.py", "RemoteCommandStatusEntity"],
];
let activeChild;
let running = false;
let timer;

function log(message) { process.stdout.write(`[${new Date().toISOString()}] ${message}\n`); }
export function normalizeTarget(value) {
  const target = String(value || "").trim();
  const normalized = target.startsWith("v") ? target : `v${target}`;
  if (!/^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?$/.test(normalized)) throw new Error("invalid target version");
  return normalized;
}
export function isAllowedMergePath(file) {
  return allowedExact.has(file) || allowedPrefixes.some((prefix) => file.startsWith(prefix));
}
function run(command, args, cwd = repoRoot, options = {}) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", input: options.input, stdio: options.inherit ? "inherit" : [options.input ? "pipe" : "ignore", "pipe", "pipe"], env: { ...process.env, ...(options.env || {}) } });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${(result.stderr || result.stdout || "").trim()}`);
  return (result.stdout || "").trim();
}
function git(args, cwd = repoRoot, options = {}) { return run("git", args, cwd, options); }
// Temporary clones do not inherit the checkout's identity. Published candidates
// must carry the owner's email, so a missing setting stops the worker.
export function commitEmail(cwd = repoRoot) {
  const result = spawnSync("git", ["config", "--get", "user.email"], { cwd, encoding: "utf8" });
  const email = (result.stdout || "").trim();
  if (result.status !== 0 || !/^[^\s@<>]+@[^\s@<>]+$/.test(email)) {
    throw new Error("commit_email_missing");
  }
  return email;
}
function updateStatus(patch) {
  const next = { schema_version: 1, ...patch, updated_at: new Date().toISOString() };
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  const temporary = `${statusPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(next) + "\n", { mode: 0o644 });
  fs.renameSync(temporary, statusPath);
}
function readStatus() {
  try { return JSON.parse(fs.readFileSync(statusPath, "utf8")); } catch { return {}; }
}
export function startupStatusPatch(existing) {
  if (["success", "failed"].includes(existing?.state)) return null;
  if (existing?.state === "running") {
    return { ...existing, state: "failed", reason: "worker_restarted", reason_code: "worker_restarted",
      failure_stage: "worker_runtime", finished_at: new Date().toISOString() };
  }
  return { state: "waiting" };
}
export function refreshCodexAuth(source = codexAuthSource, destination = path.join(process.env.CODEX_HOME || "", "auth.json")) {
  if (!path.isAbsolute(source) || !path.isAbsolute(destination)) throw new Error("Codex auth paths must be absolute");
  const sourceStat = fs.lstatSync(source);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size < 2 || sourceStat.size > 1024 * 1024 ||
      (sourceStat.mode & 0o077) !== 0) throw new Error("Codex auth source is not a protected regular file");
  const parent = path.dirname(destination);
  const parentStat = fs.lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || parentStat.uid !== process.getuid()) {
    throw new Error("Codex auth destination is not owned by the worker");
  }
  if (fs.existsSync(destination)) {
    const destinationStat = fs.lstatSync(destination);
    if (!destinationStat.isFile() || destinationStat.isSymbolicLink() || destinationStat.uid !== process.getuid()) {
      throw new Error("Codex auth destination is not a protected regular file");
    }
  }
  const payload = fs.readFileSync(source);
  const parsed = JSON.parse(payload.toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Codex auth source has an invalid envelope");
  const temporary = path.join(parent, `.auth.json.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(temporary, payload, { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  // Of the bytes this run uses; the source may already hold a newer sign-in.
  return sha256(payload);
}
export function classifyAgentFailure(stderr = "") {
  if (/model_not_found|model_not_supported|model.{0,100}(?:not supported|not available|unavailable|does not exist|not allowed)|do not have access to (?:the )?model/i.test(stderr)) {
    return { reason_code: "model_incompatible", failure_stage: "model_compatibility" };
  }
  if (/refresh token (?:has already been|was already) used|token_expired|access token could not be refreshed|401 Unauthorized/i.test(stderr)) {
    return { reason_code: "codex_authentication_failed", failure_stage: "codex_authentication" };
  }
  return { reason_code: "codex_execution_failed", failure_stage: "codex_execution" };
}
function changedPaths(worktree) {
  const tracked = git(["diff", "--name-only", "-z", "HEAD"], worktree).split("\0").filter(Boolean);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"], worktree).split("\0").filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}
function officialCommit(target) {
  const output = git(["ls-remote", "https://github.com/Hyundai-Kia-Connect/kia_uvo.git", `refs/tags/${target}`, `refs/tags/${target}^{}`]);
  const lines = output.split("\n").filter(Boolean);
  if (!lines.length) throw new Error(`upstream tag ${target} was not found`);
  return lines.find((line) => line.endsWith("^{}"))?.split(/\s+/)[0] || lines[0].split(/\s+/)[0];
}
function killChild(child) { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } }
export function runAgent(prompt, worktree, model, replyPath = null, launch = spawn) {
  const controls = replyPath ? ["--sandbox", "read-only", "--config", 'approval_policy="never"', "--output-last-message", replyPath] : ["--approve-for-me"];
  const args = ["-n", lockPath, "codex", "exec", "--ephemeral", "--model", model, "--config", 'model_reasoning_effort="high"', ...controls, "-C", worktree, "-"];
  return new Promise((resolve) => {
    let settled = false;
    let stderrTail = "";
    let timeout;
    const failed = (error, started) => {
      if (settled) return;
      settled = true; clearTimeout(timeout); activeChild = undefined;
      resolve({ ok: false, started, error, ...classifyAgentFailure(stderrTail) });
    };
    let child;
    // A process that was never created has no pid: the launch throws or emits "error", and
    // may not even have the streams used below.
    try { child = launch("flock", args, { cwd: worktree, detached: true, env: { ...process.env, CI: "1", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "remote.origin.pushurl", GIT_CONFIG_VALUE_0: "kia-uvo-codex-push-disabled" }, stdio: ["pipe", replyPath ? "ignore" : "inherit", "pipe"] }); }
    catch (error) { failed(error, false); return; }
    child.once("error", (error) => failed(error, child.pid !== undefined));
    if (child.pid === undefined) return;
    activeChild = child;
    child.stderr.on("data", (chunk) => {
      if (!replyPath) process.stderr.write(chunk);
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-32 * 1024);
    });
    child.stdin.on("error", (error) => log(`prompt stream closed early: ${error.message}`));
    child.stdin.end(prompt);
    timeout = setTimeout(() => { log("Codex merge timed out; terminating"); killChild(child); }, maxRuntimeMs);
    child.once("close", (code, signal) => { if (!settled) { settled = true; clearTimeout(timeout); activeChild = undefined; resolve({ ok: code === 0, code, signal, ...(code === 0 ? {} : classifyAgentFailure(stderrTail)) }); } });
  });
}

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const isSha256 = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isCommit = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);

function reviewedFile(file, maximum, { privateMode = true } = {}) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 ||
        info.size < 1 || info.size > maximum || (info.mode & (privateMode ? 0o077 : 0o022))) {
      throw new Error("reviewed_file_unsafe");
    }
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}

function reviewedOperation(rawTarget, operation, expectedPatch) {
  if (process.getuid() === 0 || !/^[a-f0-9]{32}$/.test(operation) || !isSha256(expectedPatch)) {
    throw new Error("reviewed_identity_invalid");
  }
  const directory = path.join(path.dirname(statusPath), "reviewed", operation);
  const info = fs.lstatSync(directory);
  if (fs.realpathSync(directory) !== directory || !info.isDirectory() ||
      info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error("reviewed_directory_unsafe");
  const patch = reviewedFile(path.join(directory, "candidate.patch"), 2 * 1024 * 1024);
  if (sha256(patch) !== expectedPatch) throw new Error("reviewed_patch_mismatch");
  return { directory, operation, target: normalizeTarget(rawTarget), patch, expectedPatch };
}

function reviewedPrevious(expected, target) {
  const raw = reviewedFile(statusPath, 64 * 1024, { privateMode: false });
  const previous = JSON.parse(raw);
  if (sha256(raw) !== expected || previous.target !== target || previous.state !== "failed" ||
      previous.reason_code !== "codex_execution_failed" || previous.preflight ||
      fs.existsSync(triggerPath) || fs.existsSync(processingPath)) throw new Error("reviewed_previous_changed");
  return raw;
}

function recordReviewed(directory, name, value) {
  fs.writeFileSync(path.join(directory, name), `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx", flush: true });
}

function withWorkerLock(work) {
  const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o640);
  try {
    if (!fs.fstatSync(fd).isFile() || spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", fd] }).status !== 0) {
      throw new Error("reviewed_worker_busy");
    }
    return work();
  } finally { fs.closeSync(fd); }
}

function checkoutReviewed(worktree, baseline) {
  git(["clone", "--no-hardlinks", repoRoot, worktree]);
  if (git(["rev-parse", "HEAD"], worktree) !== baseline) throw new Error("reviewed_base_changed");
  git(["remote", "set-url", "origin", git(["remote", "get-url", "origin"])], worktree);
}

function replayReviewedPatch(worktree, target, upstream, patch) {
  git(["apply", "--index", "--whitespace=error-all", "-"], worktree, { input: patch });
  validateCandidate(worktree, target, upstream);
  git(["diff", "--cached", "--check"], worktree);
  return git(["write-tree"], worktree);
}

export function reviewedAcknowledged(agent, expected, reply) {
  return agent.ok === true && typeof reply === "string" && reply.trim() === expected;
}

async function reviewPatch(rawTarget, operation, expectedPatch, expectedPrevious) {
  if (!isSha256(expectedPrevious)) throw new Error("reviewed_previous_invalid");
  const { directory, target, patch } = reviewedOperation(rawTarget, operation, expectedPatch);
  const previous = reviewedPrevious(expectedPrevious, target);
  const baseline = git(["rev-parse", "HEAD"]);
  const upstream = officialCommit(target);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-review-"));
  const worktree = path.join(root, "repo");
  try {
    checkoutReviewed(worktree, baseline);
    const tree = replayReviewedPatch(worktree, target, upstream, patch);
    const acknowledgement = `ACK ${target} ${expectedPatch} ${tree}`;
    const replyPath = path.join(root, "reply.txt");
    const login = refreshCodexAuth();
    const auth = JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME, "auth.json"), "utf8"));
    const preflight = workerPreflight(newestModel("terra", "gpt-5.6-terra"));
    const attempts = attemptFile(path.dirname(statusPath), preflight, auth.tokens?.account_id || auth.OPENAI_API_KEY);
    const receipt = { schema_version: 1, operation, target, baseline, upstream, tree,
      patch_sha256: expectedPatch, previous_sha256: expectedPrevious, preflight };
    reviewedPrevious(expectedPrevious, target);
    recordReviewed(directory, "review-intent.json", receipt);
    const ticket = reserve(attempts, login);
    const agent = await runAgent(`This is a read-only remote worker acknowledgement for a locally validated Kia UVO patch. Use no tools, read no files, change nothing, and return only this exact line:\n${acknowledgement}\n`, worktree, preflight.model, replyPath);
    settle(ticket, agent, login);
    const reply = agent.ok && fs.existsSync(replyPath) ? fs.readFileSync(replyPath, "utf8") : null;
    if (!reviewedAcknowledged(agent, acknowledgement, reply)) {
      recordReviewed(directory, "review-failure.json", { ...receipt, state: "failed", reason: agent.reason_code || "review_ack_missing" });
      throw new Error(agent.reason_code || "review_ack_missing");
    }
    if (git(["rev-parse", "HEAD"], worktree) !== baseline || git(["write-tree"], worktree) !== tree ||
        git(["diff", "--name-only"], worktree) || git(["ls-files", "--others", "--exclude-standard"], worktree)) {
      throw new Error("reviewed_tree_changed");
    }
    reviewedPrevious(expectedPrevious, target);
    fs.writeFileSync(path.join(directory, "previous-worker-status.json"), previous, { mode: 0o600, flag: "wx", flush: true });
    recordReviewed(directory, "review-receipt.json", { ...receipt, state: "accepted",
      preflight: { ...preflight, remote_acceptance: "accepted", patch_replay: "passed" }, finished_at: new Date().toISOString() });
    log(`Kia UVO reviewed patch accepted for ${target} operation=${operation}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function releaseReviewed(rawTarget, operation, expectedPatch, expectedReceipt) {
  if (!pushEnabled || !isSha256(expectedReceipt)) throw new Error("reviewed_release_not_admitted");
  const { directory, target, patch } = reviewedOperation(rawTarget, operation, expectedPatch);
  const raw = reviewedFile(path.join(directory, "review-receipt.json"), 64 * 1024);
  const receipt = JSON.parse(raw);
  if (sha256(raw) !== expectedReceipt || receipt.state !== "accepted" || receipt.operation !== operation ||
      receipt.target !== target || receipt.patch_sha256 !== expectedPatch || !isSha256(receipt.previous_sha256) ||
      ![receipt.tree, receipt.upstream, receipt.baseline].every(isCommit) ||
      receipt.preflight?.remote_acceptance !== "accepted" || receipt.preflight?.patch_replay !== "passed" ||
      receipt.preflight?.local_catalog !== "present" || receipt.preflight?.account !== "logged_in") {
    throw new Error("reviewed_receipt_mismatch");
  }
  reviewedPrevious(receipt.previous_sha256, target);
  const email = commitEmail();
  if (git(["rev-parse", "HEAD"]) !== receipt.baseline || officialCommit(target) !== receipt.upstream) {
    throw new Error("reviewed_release_source_changed");
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-release-"));
  const worktree = path.join(root, "repo");
  const intentPath = path.join(directory, "release-intent.json");
  try {
    checkoutReviewed(worktree, receipt.baseline);
    if (replayReviewedPatch(worktree, target, receipt.upstream, patch) !== receipt.tree) throw new Error("reviewed_tree_changed");
    const previousIntent = fs.existsSync(intentPath) ? JSON.parse(reviewedFile(intentPath, 64 * 1024)) : null;
    const when = previousIntent?.finished_review_at || receipt.finished_at;
    const stamp = new Date(when).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "z").toLowerCase();
    const branch = `codex/kia-uvo-${target.slice(1).toLowerCase()}-${stamp}`;
    const ref = `refs/heads/${branch}`;
    const subject = `fix(kia-uvo): merge upstream ${target}`;
    run("node", ["scripts/commit-message-check.mjs", "--subject", subject], worktree);
    git(["-c", "user.name=Kia UVO merge worker", "-c", `user.email=${email}`, "commit", "-m", subject],
      worktree, { env: { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
    const commit = git(["rev-parse", "HEAD"], worktree);
    if (git(["rev-parse", "HEAD^{tree}"], worktree) !== receipt.tree) throw new Error("reviewed_tree_changed");
    const intent = { operation, receipt_sha256: expectedReceipt, branch, commit, finished_review_at: when };
    const remote = () => git(["ls-remote", "--heads", "origin", ref], worktree);
    const expectedRemote = `${commit}\t${ref}`;
    if (previousIntent) {
      if (JSON.stringify(previousIntent) !== JSON.stringify(intent) || remote() !== expectedRemote) {
        throw new Error("reviewed_publication_unconfirmed");
      }
    } else {
      if (remote()) throw new Error("reviewed_branch_already_exists");
      reviewedPrevious(receipt.previous_sha256, target);
      recordReviewed(directory, "release-intent.json", intent);
      git(["push", "origin", `HEAD:${ref}`], worktree, { inherit: true });
      if (remote() !== expectedRemote) throw new Error("reviewed_publication_unconfirmed");
    }
    reviewedPrevious(receipt.previous_sha256, target);
    fs.writeFileSync(patchPath, `${git(["format-patch", "--stdout", `${receipt.baseline}..${commit}`], worktree)}\n`, { mode: 0o640 });
    updateStatus({ state: "success", target, preflight: receipt.preflight, upstream_commit: receipt.upstream,
      operation, reviewed_receipt_sha256: expectedReceipt, commit, branch, pushed: true, patch_path: patchPath,
      finished_at: new Date().toISOString() });
    log(`Kia UVO reviewed candidate published target=${target} commit=${commit} branch=${branch}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
function validateCandidate(worktree, target, upstreamCommit) {
  const changed = changedPaths(worktree);
  if (!changed.length) throw new Error("Codex produced no merge changes");
  const rejected = changed.filter((file) => !isAllowedMergePath(file));
  if (rejected.length) throw new Error(`paths outside allowlist: ${rejected.join(", ")}`);
  for (const file of changed) {
    const candidate = path.join(worktree, file);
    if (fs.existsSync(candidate) && fs.lstatSync(candidate).isSymbolicLink()) throw new Error(`symlink rejected: ${file}`);
  }
  const component = path.join(worktree, "homeassistant/custom_components/kia_uvo");
  const manifest = JSON.parse(fs.readFileSync(path.join(component, "manifest.json"), "utf8"));
  if (normalizeTarget(manifest.version) !== target) throw new Error(`manifest version ${manifest.version} does not match ${target}`);
  const metadata = JSON.parse(fs.readFileSync(path.join(worktree, "scripts/kia-uvo-upstream.json"), "utf8"));
  if (normalizeTarget(metadata.base_version) !== target || metadata.base_commit !== upstreamCommit) throw new Error("upstream metadata does not match the official target tag");
  const missing = requiredMarkers.filter(([file, marker]) => !fs.readFileSync(path.join(component, file), "utf8").includes(marker));
  if (missing.length) throw new Error(`required local markers missing: ${missing.map(([file]) => file).join(", ")}`);
  run("python3", ["-m", "compileall", "-q", component], worktree, {
    env: { PYTHONPYCACHEPREFIX: path.join(worktree, ".git", "kia-compile-cache") },
  });
  git(["diff", "--check"], worktree);
  return changed;
}
export async function runMerge(rawTarget) {
  const target = normalizeTarget(rawTarget);
  const previous = readStatus();
  // Older worker failures did not persist model/account details. Do not
  // dispatch the same rejected job or replace its evidence on migration.
  if (previous?.target === target && previous.state === "failed" && !previous.preflight &&
      ["codex_execution_failed","worker_restarted"].includes(previous.reason_code)) {
    log("Kia UVO previous unclassified refusal requires review");
    return false;
  }
  const upstreamCommit = officialCommit(target);
  const remote = git(["remote", "get-url", "origin"]);
  const baseline = git(["rev-parse", "HEAD"]);
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-codex-merge-"));
  const worktree = path.join(temporaryRoot, "repo");
  let preflight;
  updateStatus({ state: "running", target, baseline: baseline.slice(0, 12), started_at: new Date().toISOString() });
  try {
    const email = commitEmail();
    git(["clone", "--no-hardlinks", repoRoot, worktree]);
    git(["remote", "set-url", "origin", remote], worktree);
    const prompt = `${fs.readFileSync(promptPath, "utf8")}\n\n## Alvo desta execução\n\n- versão: \`${target}\`\n- commit oficial da tag: \`${upstreamCommit}\`\n`;
    let login;
    try {login=refreshCodexAuth();}
    catch {throw Object.assign(new Error("codex_auth_sync_failed"),{reason_code:"codex_auth_sync_failed", failure_stage:"codex_auth_sync"});}
    const auth=JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME,"auth.json"),"utf8"));
    preflight=workerPreflight(newestModel("terra","gpt-5.6-terra"));
    const attempts=attemptFile(path.dirname(statusPath),preflight,auth.tokens?.account_id || auth.OPENAI_API_KEY);
    const ticket=reserve(attempts,login);
    // Use only the existing authorized isolated candidate run, never a second agent.
    const agent = await runAgent(prompt, worktree, preflight.model);
    settle(ticket,agent,login);
    preflight.remote_acceptance=agent.ok ? "accepted" :
      agent.reason_code==="model_incompatible" ? "refused" : "unverified";
    if (!agent.ok) {
      const error = new Error(`Codex failed code=${agent.code ?? "start"} signal=${agent.signal ?? "none"}${agent.error ? `: ${agent.error.message}` : ""}`);
      error.reason_code = agent.reason_code;
      error.failure_stage = agent.failure_stage;
      throw error;
    }
    if (git(["rev-parse", "HEAD"], worktree) !== baseline) throw new Error("Codex created a commit despite the worker contract");
    let changed;
    try {changed = validateCandidate(worktree, target, upstreamCommit);}
    catch(error){throw Object.assign(error,{reason_code:"candidate_validation_failed",failure_stage:"candidate_validation"});}
    git(["add", "--", ...changed], worktree);
    const subject = `fix(kia-uvo): merge upstream ${target}`;
    run("node", ["scripts/commit-message-check.mjs", "--subject", subject], worktree);
    git(["-c", "user.name=Kia UVO merge worker", "-c", `user.email=${email}`, "commit", "-m", subject], worktree);
    const commit = git(["rev-parse", "HEAD"], worktree);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "z").toLowerCase();
    const branch = `codex/kia-uvo-${target.slice(1).toLowerCase()}-${stamp}`;
    const patch = git(["format-patch", "--stdout", `${baseline}..${commit}`], worktree);
    // Reapply the exact candidate in an independent index. Verify every
    // resulting blob, without changing the checkout or active integration.
    const env = {GIT_INDEX_FILE:path.join(temporaryRoot,"replay.index")};
    const staged = path.join(temporaryRoot,"merge.patch");
    fs.writeFileSync(staged, patch + "\n", {mode:0o600,flag:"wx"});
    try {
      git(["read-tree",baseline],worktree,{env});
      git(["apply","--cached","--check",staged],worktree,{env});
      git(["apply","--cached",staged],worktree,{env});
      assert.equal(git(["write-tree"],worktree,{env}),git(["rev-parse",commit+"^{tree}"],worktree));
      preflight.patch_replay="passed";
    } catch {
      throw Object.assign(new Error("patch_conflict"),{reason_code:"patch_conflict",failure_stage:"candidate_patch"});
    }
    fs.writeFileSync(patchPath, patch + "\n", { mode: 0o640 });
    if (pushEnabled) git(["push", "origin", `HEAD:refs/heads/${branch}`], worktree, { inherit: true });
    updateStatus({ state: "success", preflight, target, upstream_commit: upstreamCommit, commit, branch: pushEnabled ? branch : null, pushed: pushEnabled, patch_path: patchPath, finished_at: new Date().toISOString() });
    log(`Kia UVO merge candidate ready target=${target} commit=${commit.slice(0, 12)} pushed=${pushEnabled} branch=${branch}`);
    return true;
  } catch (error) {
    updateStatus({ state: "failed", preflight, target, reason: String(error.message).slice(0, 800),
      reason_code: error.reason_code || "worker_failed_unclassified",
      failure_stage: error.failure_stage || "worker_runtime", finished_at: new Date().toISOString() });
    log(`Kia UVO merge failed target=${target}: ${error.message}`);
    return false;
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}
async function consume() {
  if (running || !fs.existsSync(triggerPath)) return;
  running = true;
  try {
    fs.renameSync(triggerPath, processingPath);
    const target = fs.readFileSync(processingPath, "utf8").trim();
    await runMerge(target);
  } catch (error) {
    updateStatus({ state: "failed", reason: String(error.message).slice(0, 800), finished_at: new Date().toISOString() });
    log(`cannot consume Kia UVO merge request: ${error.message}`);
  } finally {
    fs.rmSync(processingPath, { force: true });
    running = false;
  }
}
function selfTest() {
  assert.equal(normalizeTarget("3.11.0"), "v3.11.0");
  assert.equal(isAllowedMergePath("homeassistant/custom_components/kia_uvo/manifest.json"), true);
  assert.equal(isAllowedMergePath("scripts/kia-uvo-upstream.json"), true);
  assert.equal(isAllowedMergePath("docker-compose.yml"), false);
  assert.throws(() => normalizeTarget("main"));
  console.log("Kia UVO Codex merge worker self-test passed");
}
function shutdown() { if (timer) clearInterval(timer); if (activeChild) killChild(activeChild); process.exit(0); }
const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  if (process.argv.includes("--self-test")) selfTest();
  else if (process.argv.includes("--run-now")) process.exitCode = (await runMerge(process.argv.at(-1))) ? 0 : 1;
  else if (["--review-patch", "--release-reviewed"].includes(process.argv[2])) {
    try {
      if (process.argv.length !== 7) throw new Error("reviewed_arguments_invalid");
      const [mode, ...args] = process.argv.slice(2);
      if (mode === "--review-patch") await reviewPatch(...args);
      else withWorkerLock(() => releaseReviewed(...args));
    } catch (error) {
      log(`Kia UVO reviewed operation stopped: ${/^[a-z_]+$/.test(error.message) ? error.message : "reviewed_operation_failed"}`);
      process.exitCode = 1;
    }
  }
  else {
    const initialPatch = startupStatusPatch(readStatus());
    if (initialPatch) updateStatus(initialPatch);
    timer = setInterval(consume, 2_000);
    await consume();
  }
}
