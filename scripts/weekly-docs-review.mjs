#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compareVersions, parseSlug } from "./codex-models.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const promptPath = "scripts/weekly-docs-review.prompt.md";
const pendingRef = "refs/weekly-docs-review/pending";
const lockPath = path.join(repoRoot, ".git-backup.lock");
const maintenanceLockPath = path.join(repoRoot, ".daily-maintenance.lock");
const reviewReceiptName = ".weekly-docs-review-receipt.json";
const reviewReceiptStatuses = new Set([
  "completed",
  "privacy_blocker",
  "implementation_change_required",
  "baseline_not_installed",
]);
const statusPath = process.env.WEEKLY_DOCS_REVIEW_STATUS_PATH || "";
const triggerPath = process.env.WEEKLY_DOCS_REVIEW_TRIGGER_PATH || "";
const publicationTriggerDir = process.env.WEEKLY_DOCS_REVIEW_PUBLICATION_TRIGGER_DIR ||
  path.join(repoRoot, "homeassistant", ".git-backup-trigger");
// The container entrypoint copies the ai-bridge Codex login once, at container start. The bridge keeps
// refreshing that login and each refresh rotates the refresh token, so a copy kept for a week fails with
// refresh_token_reused. The scheduler copies the bridge's current auth.json right before every run.
const codexAuthSource = process.env.WEEKLY_DOCS_REVIEW_AUTH_SOURCE || "/scheduler-auth/codex/auth.json";
const maxRuntimeMs = integerEnv("WEEKLY_DOCS_REVIEW_TIMEOUT_MS", 3 * 60 * 60 * 1000, 60_000, 24 * 60 * 60 * 1000);
const schedule = {
  day: integerEnv("WEEKLY_DOCS_REVIEW_DAY_UTC", 1, 0, 6),
  hour: integerEnv("WEEKLY_DOCS_REVIEW_HOUR_UTC", 8, 0, 23),
  minute: integerEnv("WEEKLY_DOCS_REVIEW_MINUTE_UTC", 30, 0, 59),
};
const scheduleOwner = process.env.WEEKLY_DOCS_REVIEW_SCHEDULE_OWNER || "internal";
if (!new Set(["internal", "node-red"]).has(scheduleOwner)) {
  throw new Error("WEEKLY_DOCS_REVIEW_SCHEDULE_OWNER must be internal or node-red");
}

let scheduledTimer;
let heartbeatTimer;
let triggerTimer;
let activeChild;
let reviewInProgress = false;
let status = readStatus();

function log(message) {
  process.stdout.write(`[${new Date().toISOString()}] ${message}\n`);
}

// Hands the merged commit to the host Git backup, whose pre-push runs the full
// validate-public with the host's CPU. Same request format as Node-RED's backup button;
// an already queued or running request covers this commit too.
function requestHostPublication(directory = publicationTriggerDir) {
  try {
    if (fs.existsSync(path.join(directory, "requested")) || fs.existsSync(path.join(directory, "processing"))) {
      return "already_queued";
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const temporary = path.join(directory, `requested.tmp.${process.pid}`);
    fs.writeFileSync(temporary, `${stamp}-${process.pid}\n`, { mode: 0o660 });
    fs.renameSync(temporary, path.join(directory, "requested"));
    return "requested";
  } catch (error) {
    log(`cannot request host publication (nightly backup will publish): ${error.message}`);
    return "nightly_backup";
  }
}

function integerEnv(name, fallback, minimum, maximum) {
  const raw = process.env[name];
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function readStatus() {
  if (!statusPath) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(statusPath, "utf8"));
    if (["sigterm", "sigint"].includes(parsed.last_reason)) {
      parsed.last_reason = null;
    }
    return parsed;
  } catch {
    return {};
  }
}

function updateStatus(patch) {
  if (!statusPath) return;
  const nextStatus = {
    schema_version: 1,
    run_count: 0,
    success_count: 0,
    failure_count: 0,
    skipped_count: 0,
    ...status,
    ...patch,
    updated_at: new Date().toISOString(),
  };
  const temporaryPath = `${statusPath}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(statusPath), { recursive: true });
    fs.writeFileSync(temporaryPath, `${JSON.stringify(nextStatus)}\n`, { mode: 0o644 });
    fs.renameSync(temporaryPath, statusPath);
    status = nextStatus;
  } catch (error) {
    log(`cannot update Home Assistant status file: ${error.message}`);
    try {
      fs.rmSync(temporaryPath, { force: true });
    } catch {
      // The next update will retry. Status failures must not stop the scheduler.
    }
  }
}

function preflightReason(error) {
  const message = String(error?.message || "");
  if (message.startsWith("expected branch")) return "unexpected_branch";
  if (message.startsWith("prompt not found")) return "prompt_missing";
  if (message.startsWith("cannot authenticate")) return "remote_authentication_failed";
  if (message.includes("not synchronized")) return "remote_not_synchronized";
  return "preflight_failed";
}

export function nextWeeklyRun(now, { day, hour, minute }) {
  const candidate = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    hour,
    minute,
    0,
    0,
  ));
  candidate.setUTCDate(candidate.getUTCDate() + ((day - now.getUTCDay() + 7) % 7));
  if (candidate <= now) candidate.setUTCDate(candidate.getUTCDate() + 7);
  return candidate;
}

function gitOutput(args, cwd = repoRoot) {
  const result = spawnSync("git", ["-c", `safe.directory=${repoRoot}`, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

const reviewRootDocuments = new Set([
  "README.md", "README.pt-BR.md", "MEMORY.md", "CONTRIBUTING.md", "SECURITY.md",
  "CODE_OF_CONDUCT.md", "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.pt-BR.md",
]);
// Human documentation that lives beside code. Agent instructions (AGENTS.md,
// .codex/instructions), prompts, frozen benchmarks and vendored components stay out.
const reviewCodeSideDocumentPrefixes = [
  "local-ai-integration/", "local-ai-research/", "nodered/tools/", "restore/", "scripts/",
];

export function isAllowedReviewPath(file) {
  if (reviewRootDocuments.has(file)) return true;
  if (/^\.codex\/memories\/.+\.md$/.test(file)) return true;
  if (/^docs\/.+\.md$/.test(file)) return true;
  if (file === "docs/i18n-manifest.json") return true;
  if (/^docs\/assets\/smart-home-overview(?:\.pt-BR)?\.svg$/.test(file)) return true;
  if (/^\.github\/(?:PULL_REQUEST_TEMPLATE\.md|ISSUE_TEMPLATE\/[^/]+\.md)$/.test(file)) return true;
  if (/\.md$/.test(file) && !/\.prompt\.md$/.test(file)
      && !file.startsWith("local-ai-research/benchmarks/")
      && reviewCodeSideDocumentPrefixes.some((prefix) => file.startsWith(prefix))) return true;
  return /^docs\/assets\/generated\/.+\.(?:jpe?g|png|svg|webp)$/i.test(file);
}

function changedReviewPaths(worktree) {
  const tracked = gitOutput(["diff", "--name-only", "-z", "HEAD"], worktree)
    .split("\0").filter(Boolean);
  const untracked = gitOutput(["ls-files", "--others", "--exclude-standard", "-z"], worktree)
    .split("\0").filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}

function runChecked(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, CI: "1" } });
  if (result.status !== 0) throw new Error(`${command} validation failed`);
}

function preflight() {
  const branch = gitOutput(["branch", "--show-current"]);
  const expectedBranch = process.env.WEEKLY_DOCS_REVIEW_BRANCH || "main";
  if (branch !== expectedBranch) {
    throw new Error(`expected branch ${expectedBranch}, found ${branch || "detached HEAD"}`);
  }
  const remote = process.env.WEEKLY_DOCS_REVIEW_REMOTE || "origin";
  const remoteUrl = gitOutput(["remote", "get-url", "--push", remote]);
  try {
    gitOutput(["fetch", "--quiet", remote, expectedBranch]);
  } catch (error) {
    throw new Error(`cannot authenticate to Git remote ${remote}: ${error.message}`);
  }
  const baseline = gitOutput(["rev-parse", "HEAD"]);
  const remoteHead = gitOutput(["rev-parse", "FETCH_HEAD"]);
  if (baseline !== remoteHead) {
    throw new Error("local branch is not synchronized with the configured remote");
  }
  // Never feed local edits (including a modified or deleted prompt) to Codex.
  const prompt = gitOutput(["show", baseline + ":" + promptPath]);
  if (!prompt) throw new Error("prompt not found in baseline");
  return { baseline, expectedBranch, remote, remoteUrl, prompt };
}

function killProcessGroup(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

// The agent runs in Codex's workspace-write sandbox (no network, writes only in the
// worktree), so it cannot run `npm ci` for validation/. Copy the checkout's installed
// validation dependencies into the fresh worktree when both lockfiles match.
export function provideValidationDependencies(worktree, root = repoRoot) {
  const source = path.join(root, "validation", "node_modules");
  const target = path.join(worktree, "validation", "node_modules");
  const lock = (base) => {
    try {
      return fs.readFileSync(path.join(base, "validation", "package-lock.json"));
    } catch {
      return null;
    }
  };
  const ours = lock(root);
  if (!fs.existsSync(source) || fs.existsSync(target) || !ours || !ours.equals(lock(worktree) || Buffer.alloc(0))) {
    return "skipped";
  }
  fs.cpSync(source, target, { recursive: true, dereference: true });
  return "copied";
}

// The Codex sandbox keeps .git, .codex and .agents read-only inside writable roots, but the
// review may need to revalidate public memory evidence in .codex/memories. That directory is
// added as its own writable root; bubblewrap mounts read-only guards at .git/.codex/.agents in
// every writable root and cannot create them under the read-only .codex, so the scheduler
// creates them first (empty directories are invisible to Git) and removes them afterwards.
const memoryGuards = [".git", ".codex", ".agents"];
export function prepareMemoryRoot(worktree) {
  const memories = path.join(worktree, ".codex", "memories");
  if (!fs.existsSync(memories) || !fs.statSync(memories).isDirectory()) return null;
  for (const name of memoryGuards) fs.mkdirSync(path.join(memories, name), { recursive: true });
  return memories;
}

export function removeMemoryGuards(memories) {
  if (!memories) return;
  for (const name of memoryGuards) {
    try {
      fs.rmdirSync(path.join(memories, name));
    } catch {
      // Left by the sandbox or not empty: the review diff check still applies.
    }
  }
}

export function syncCodexAuth(source = codexAuthSource, codexHome = process.env.CODEX_HOME || "") {
  if (!codexHome || !fs.existsSync(source)) return "skipped";
  const current = fs.readFileSync(source);
  const target = path.join(codexHome, "auth.json");
  try {
    if (fs.readFileSync(target).equals(current)) return "current";
  } catch {
    // No previous copy: write it below.
  }
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, current, { mode: 0o600 });
  fs.renameSync(temporary, target);
  return "refreshed";
}

// The host catalog can contain models that the scheduler's ChatGPT account
// cannot use. Only the worker CLI can describe the local candidates here.
function reviewModel(cwd) {
  const result = spawnSync("codex", ["debug", "models"], {
    cwd, encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...authGuards },
  });
  let models;
  try {
    if (result.status === 0) models = JSON.parse(result.stdout)?.models;
  } catch { /* Report a static reason without logging account or catalog contents. */ }
  if (!Array.isArray(models)) return { reason: "model_catalog_unavailable" };
  const eligible = [];
  for (const entry of models) {
    if (entry?.visibility !== "list" || entry.supported_in_api !== true ||
        entry.deprecated === true || entry.discontinued === true ||
        !Array.isArray(entry.supported_reasoning_levels) ||
        !entry.supported_reasoning_levels.some(level => (level?.effort ?? level) === "medium")) continue;
    const parsed = parseSlug(entry.slug);
    if (parsed) eligible.push(parsed);
  }
  // The catalog has no token prices. Prefer the lighter family at the
  // reviewed effort. Never substitute an older pin after a remote refusal.
  const previous = Array.isArray(status.refused_models) ? status.refused_models : [];
  const refused = eligible.map(model => model.slug).filter(slug => previous.includes(slug));
  for (const category of ["luna", "terra", "sol"]) {
    const newest = eligible.filter(model => model.category === category)
      .sort((a, b) => compareVersions(b, a))[0];
    if (newest && !refused.includes(newest.slug)) return { model: newest.slug, refused };
  }
  return { reason: "model_incompatible", refused };
}

// Only the bridge may rotate the shared login, including during discovery.
const authGuards = {
  CODEX_REFRESH_TOKEN_URL_OVERRIDE: "http://127.0.0.1:9/weekly-docs-review-refresh-disabled",
  CODEX_REVOKE_TOKEN_URL_OVERRIDE: "http://127.0.0.1:9/weekly-docs-review-revoke-disabled",
};

function runAgent(prompt, worktree, { baseline, expectedBranch, remoteUrl }) {
  const { model, reason, refused } = reviewModel(worktree);
  if (refused) updateStatus({ refused_models: refused, last_model: model ?? null });
  if (!model) return { ok: false, reason };
  log(`weekly review model=${model} effort=medium source=worker_catalog`);
  const memoryRoot = prepareMemoryRoot(worktree);
  const args = [
    "-n", lockPath,
    "codex", "exec", "--ephemeral",
    "--model", model,
    "--config", 'model_reasoning_effort="medium"',
    // Commands stay inside the workspace-write sandbox (worktree and /tmp, no network);
    // a command the sandbox refuses fails instead of being escalated.
    "--sandbox", "workspace-write",
    "--config", 'approval_policy="never"',
    ...(memoryRoot ? ["--config", `sandbox_workspace_write.writable_roots=[${JSON.stringify(memoryRoot)}]`] : []),
    "-C", worktree, "-",
  ];
  return new Promise((resolve) => {
    let timedOut = false;
    let settled = false;
    const child = spawn("flock", args, {
      cwd: worktree,
      detached: true,
      env: {
        ...process.env,
        CI: "1",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "url.weekly-docs-review-push-disabled.pushInsteadOf",
        GIT_CONFIG_VALUE_0: remoteUrl,
        WEEKLY_DOCS_REVIEW_BASELINE: baseline,
        WEEKLY_DOCS_REVIEW_BRANCH: expectedBranch,
        WEEKLY_DOCS_REVIEW_RECEIPT: reviewReceiptName,
        ...authGuards,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    activeChild = child;
    // Keep streaming the agent output to the scheduler log, but retain a short
    // tail so a provider usage limit is reported as such, not as process_failed.
    let outputTail = "";
    let errorTail = "";
    const keep = (target) => (chunk) => {
      target.write(chunk);
      if (target === process.stderr) errorTail = (errorTail + chunk.toString("utf8")).slice(-16 * 1024);
      outputTail = (outputTail + chunk.toString("utf8")).slice(-16 * 1024);
    };
    child.stdout.on("data", keep(process.stdout));
    child.stderr.on("data", keep(process.stderr));
    child.stdin.on("error", (error) => log(`weekly review prompt stream closed early: ${error.message}`));
    child.stdin.end(prompt);
    const timeout = setTimeout(() => {
      timedOut = true;
      log(`weekly review exceeded ${maxRuntimeMs} ms; terminating process group`);
      killProcessGroup(child);
    }, maxRuntimeMs);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      activeChild = undefined;
      removeMemoryGuards(memoryRoot);
      resolve({ ok: false, reason: "process_start_failed", error });
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      removeMemoryGuards(memoryRoot);
      clearTimeout(timeout);
      activeChild = undefined;
      const failure = timedOut ? "timeout" : classifyAgentOutput(outputTail);
      // Only an explicit provider denial can quarantine this version. Never
      // retry the agent here: its worktree may already contain edits.
      if (code !== 0 && failure === "model_incompatible" &&
          errorTail.split("\n").some(isProviderModelDenial)) {
        updateStatus({ refused_models: [...refused, model] });
      }
      resolve({ ok: code === 0, reason: failure, code, signal });
    });
  });
}

function isProviderModelDenial(line) {
  if (!line.startsWith("ERROR: {")) return false;
  try {
    const { error } = JSON.parse(line.slice(7));
    return error?.type === "invalid_request_error" &&
      (["model_not_found", "model_not_supported"].includes(error.code) ||
       error.subreason === "model_not_in_accessible_catalog");
  } catch {
    return false;
  }
}

// Static reason for a failed agent run. A provider usage/credit limit is not a
// local defect: the review is skipped until the provider allows it again.
export function classifyAgentOutput(text = "") {
  if (/hit your usage limit|usage limit reached|purchase more credits|insufficient[_ ]quota|rate_limit_exceeded/i.test(text)) {
    return "provider_usage_limit";
  }
  if (/refresh_token_reused|refresh token was already used|authentication token is expired|401 Unauthorized|Failed to refresh token/i.test(text)) {
    return "codex_auth_stale";
  }
  if (/model_not_in_accessible_catalog|model_not_found|model_not_supported|model is not supported/i.test(text)) {
    return "model_incompatible";
  }
  return "process_failed";
}

function consumeReviewReceipt(worktree) {
  const receiptPath = path.join(worktree, reviewReceiptName);
  let receipt;
  try {
    const stat = fs.lstatSync(receiptPath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("receipt must be a regular file");
    receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
  } catch (error) {
    throw new Error(`agent did not produce a valid completion receipt: ${error.message}`);
  } finally {
    fs.rmSync(receiptPath, { force: true });
  }
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) ||
      !reviewReceiptStatuses.has(receipt.status)) {
    throw new Error("agent completion receipt has an invalid schema");
  }
  return receipt.status;
}

function failReview(reason, error) {
  log(`weekly review failed (${reason}): ${error?.message || "validation rejected"}`);
  updateStatus({
    state: "failed",
    last_finished: new Date().toISOString(),
    last_result: "failed",
    last_reason: reason,
    failure_count: Number(status.failure_count || 0) + 1,
  });
  return false;
}

export async function runReview() {
  const descriptor = fs.openSync(maintenanceLockPath, "a", 0o660);
  try {
    // flock uses the same open-file description as the parent. Keeping this
    // descriptor open holds the kernel lock through agent, validation and push.
    const acquired = spawnSync("flock", ["-n", "-E", "75", "3"], {
      stdio: ["ignore", "ignore", "pipe", descriptor],
    });
    if (acquired.status === 75) {
      if (status.last_reason !== "maintenance_busy") {
        log("weekly review waiting for residential maintenance");
        updateStatus({ state: "waiting", last_reason: "maintenance_busy" });
      }
      return false;
    }
    if (acquired.status !== 0) throw new Error("cannot acquire residential maintenance lock");
    return await runLockedReview();
  } finally {
    fs.closeSync(descriptor);
  }
}

function primaryDirty() {
  return Boolean(gitOutput(["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"]));
}

function deliverReview(initial, reviewCommit, pending) {
  gitOutput(["fetch", "--quiet", initial.remote, initial.expectedBranch]);
  const remoteHead = gitOutput(["rev-parse", "FETCH_HEAD"]);
  if (remoteHead !== initial.baseline) {
    return failReview("remote_advanced", new Error("remote branch changed during review"));
  }
  if (gitOutput(["branch", "--show-current"]) !== initial.expectedBranch ||
      gitOutput(["rev-parse", "HEAD"]) !== initial.baseline) {
    return failReview("main_changed_during_review", new Error("main worktree no longer matches baseline"));
  }
  if (primaryDirty()) {
    // Keep the validated object reachable after detached worktree cleanup.
    gitOutput(["update-ref", pendingRef, reviewCommit, pending]);
    log("weekly review validated; waiting for a clean primary checkout");
    updateStatus({
      state: "waiting", last_finished: new Date().toISOString(), last_result: "deferred",
      last_reason: "delivery_pending", pending_commit: reviewCommit, last_publication: "pending",
    });
    return true;
  }
  gitOutput(["merge", "--ff-only", reviewCommit]);
  if (pending) gitOutput(["update-ref", "-d", pendingRef, pending]);
  const publication = requestHostPublication();
  log(`weekly documentation review committed; host Git backup publication ${publication}`);
  updateStatus({
    state: "success", last_finished: new Date().toISOString(), last_result: "success",
    pending_commit: null, last_reason: null, last_commit: reviewCommit.slice(0, 12), last_publication: publication,
    success_count: Number(status.success_count || 0) + 1,
  });
  return true;
}

async function runLockedReview() {
  let initial;
  try {
    initial = preflight();
  } catch (error) {
    log(`weekly review skipped: ${error.message}`);
    updateStatus({
      state: "skipped",
      last_finished: new Date().toISOString(),
      last_result: "skipped",
      last_reason: preflightReason(error),
      skipped_count: Number(status.skipped_count || 0) + 1,
    });
    return false;
  }

  const { prompt } = initial;
  const pending = gitOutput(["for-each-ref", "--format=%(objectname)", pendingRef]);
  if (pending && pending === status.pending_commit &&
      gitOutput(["show", "-s", "--format=%P", pending]) === initial.baseline && !primaryDirty()) {
    try {
      return deliverReview(initial, pending, pending);
    } catch (error) {
      return failReview("validation_or_delivery_failed", error);
    }
  }

  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-docs-review-"));
  const worktree = path.join(temporaryRoot, "worktree");
  let worktreeCreated = false;
  const startedAt = new Date().toISOString();
  log("weekly documentation review started in isolated worktree");
  updateStatus({
    state: "running",
    next_run: null,
    last_started: startedAt,
    last_reason: null,
    last_exit_code: null,
    last_signal: null,
    run_count: Number(status.run_count || 0) + 1,
  });

  try {
    gitOutput(["worktree", "add", "--detach", worktree, initial.baseline]);
    worktreeCreated = true;
    try {
      log(`validation dependencies: ${provideValidationDependencies(worktree)}`);
    } catch (error) {
      log(`validation dependencies copy failed: ${error.code || "unknown"}`);
    }
    try {
      log(`codex login copy: ${syncCodexAuth()}`);
    } catch (error) {
      log(`codex login copy failed: ${error.code || "unknown"}`);
    }
    const agent = await runAgent(prompt, worktree, initial);
    if (!agent.ok && agent.reason === "provider_usage_limit") {
      log("weekly review skipped: the AI provider usage limit is exhausted");
      updateStatus({
        state: "skipped",
        last_finished: new Date().toISOString(),
        last_result: "skipped",
        last_reason: "provider_usage_limit",
        skipped_count: Number(status.skipped_count || 0) + 1,
      });
      return false;
    }
    if (!agent.ok) return failReview(agent.reason, agent.error);
    let receiptStatus;
    try {
      receiptStatus = consumeReviewReceipt(worktree);
    } catch (error) {
      return failReview("agent_incomplete", error);
    }
    if (receiptStatus !== "completed") {
      return failReview(receiptStatus, new Error(`agent reported ${receiptStatus}`));
    }
    if (gitOutput(["rev-parse", "HEAD"], worktree) !== initial.baseline) {
      return failReview("agent_created_commit", new Error("agent changed isolated HEAD"));
    }

    const changed = changedReviewPaths(worktree);
    const rejected = changed.filter((file) => !isAllowedReviewPath(file));
    if (rejected.length) {
      return failReview("unapproved_paths", new Error(`${rejected.length} path(s) outside documentation allowlist`));
    }
    for (const file of changed) {
      const candidate = path.join(worktree, file);
      if (fs.existsSync(candidate) && fs.lstatSync(candidate).isSymbolicLink()) {
        return failReview("symlink_rejected", new Error("documentation symlink is not allowed"));
      }
    }

    if (changed.length > 0) gitOutput(["add", "--", ...changed], worktree);
    // The worker is capped at one low-priority CPU to protect the house, where the full
    // suite times out (21/11/2026: 12 of 873 tests, none about docs). It runs the
    // documentation subset here; the full validate-public runs on the host in the
    // Git backup's pre-push before anything reaches the remote.
    runChecked("make", ["validate-docs-review"], worktree);
    if (changed.length === 0) {
      if (pending) gitOutput(["update-ref", "-d", pendingRef, pending]);
      log("weekly documentation review completed with no changes");
      updateStatus({
        state: "success", last_finished: new Date().toISOString(), last_result: "no_changes", pending_commit: null, last_publication: null,
        last_reason: null, success_count: Number(status.success_count || 0) + 1,
      });
      return true;
    }
    runChecked("make", ["validate-staged"], worktree);
    gitOutput(["commit", "-m", "docs: weekly public-repository review"], worktree);
    const reviewCommit = gitOutput(["rev-parse", "HEAD"], worktree);

    return deliverReview(initial, reviewCommit, pending);
  } catch (error) {
    return failReview("validation_or_delivery_failed", error);
  } finally {
    if (worktreeCreated) {
      spawnSync("git", ["-c", `safe.directory=${repoRoot}`, "worktree", "remove", "--force", worktree], {
        cwd: repoRoot, stdio: "ignore",
      });
    }
    try {
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
    } catch {
      log("temporary weekly review directory could not be removed");
    }
  }
}

async function runManagedReview(source) {
  if (reviewInProgress) {
    log(`${source} documentation review request ignored: a review is already running`);
    return false;
  }
  reviewInProgress = true;
  try {
    log(`${source} documentation review requested`);
    return await runReview();
  } finally {
    reviewInProgress = false;
  }
}

function waitingStatus() {
  const next = nextWeeklyRun(new Date(), schedule);
  return {
    state: "waiting",
    next_run: next.toISOString(),
    schedule_utc: `day=${schedule.day} ${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`,
  };
}

function scheduleNext() {
  const next = nextWeeklyRun(new Date(), schedule);
  const delay = next.getTime() - Date.now();
  log(`next weekly documentation review: ${next.toISOString()}`);
  updateStatus(waitingStatus());
  scheduledTimer = setTimeout(async () => {
    try {
      await runManagedReview("scheduled");
    } catch (error) {
      log(`weekly review failed unexpectedly: ${error.message}`);
      updateStatus({
        state: "failed",
        last_finished: new Date().toISOString(),
        last_result: "failed",
        last_reason: "unexpected_error",
        failure_count: Number(status.failure_count || 0) + 1,
      });
    } finally {
      scheduleNext();
    }
  }, delay);
}

function startNodeRedManagedSchedule() {
  const next = nextWeeklyRun(new Date(), schedule);
  log(`weekly documentation schedule managed by Node-RED; next expected request: ${next.toISOString()}`);
  updateStatus(waitingStatus());
}

function startManualTriggerWatcher() {
  if (!triggerPath) return;
  triggerTimer = setInterval(async () => {
    if (!fs.existsSync(triggerPath)) return;
    let source = "manual";
    try {
      const requestedSource = fs.readFileSync(triggerPath, "utf8").trim();
      if (requestedSource === "manual" || requestedSource === "scheduled") source = requestedSource;
      fs.rmSync(triggerPath);
    } catch (error) {
      log(`cannot consume documentation review trigger: ${error.message}`);
      return;
    }
    if (reviewInProgress) {
      log(`${source} documentation review request coalesced: a review is already running`);
      return;
    }
    try {
      await runManagedReview(source);
      if (status.last_reason === "maintenance_busy" && !fs.existsSync(triggerPath)) {
        // Retain the coalesced request; the existing watcher retries it after
        // the shared maintenance slot is released, without running Codex now.
        fs.writeFileSync(triggerPath, `${source}\n`, { mode: 0o660 });
      }
    } catch (error) {
      log(`${source} review failed unexpectedly: ${error.message}`);
      updateStatus({
        state: "failed",
        last_finished: new Date().toISOString(),
        last_result: "failed",
        last_reason: "unexpected_error",
        failure_count: Number(status.failure_count || 0) + 1,
      });
    } finally {
      updateStatus(waitingStatus());
    }
  }, 2_000);
}

function startHeartbeat() {
  let retryAfter = 0;
  heartbeatTimer = setInterval(async () => {
    // Resume under the same maintenance lock, even after a worker restart.
    // A new synchronized baseline requires a fresh review, never a blind rebase.
    const retryable = status.last_result === "deferred" ||
      ["remote_not_synchronized", "remote_authentication_failed", "unexpected_branch"].includes(status.last_reason);
    if (!reviewInProgress && status.pending_commit && retryable && Date.now() >= retryAfter) {
      try {
        if (!primaryDirty()) {
          const delivered = await runManagedReview("delivery");
          retryAfter = delivered ? 0 : Date.now() + 5 * 60_000;
        }
      } catch (error) {
        log("cannot resume documentation delivery: " + error.message);
      }
    }
    if (scheduleOwner === "node-red" && !reviewInProgress) updateStatus(waitingStatus());
    else updateStatus({});
  }, 60_000);
}

function selfTest() {
  assert.equal(
    nextWeeklyRun(new Date("2026-08-10T05:59:00Z"), schedule).toISOString(),
    "2026-08-10T08:30:00.000Z",
  );
  assert.equal(
    nextWeeklyRun(new Date("2026-08-10T08:30:00Z"), schedule).toISOString(),
    "2026-08-17T08:30:00.000Z",
  );
  assert.equal(
    nextWeeklyRun(new Date("2026-08-12T12:00:00Z"), schedule).toISOString(),
    "2026-08-17T08:30:00.000Z",
  );
  assert.ok(fs.readFileSync(path.join(repoRoot, promptPath), "utf8").includes("Português do Brasil"));
  assert.equal(isAllowedReviewPath("README.md"), true);
  assert.equal(isAllowedReviewPath("README.pt-BR.md"), true);
  assert.equal(isAllowedReviewPath("docs/PRIVACY_MODEL.md"), true);
  assert.equal(isAllowedReviewPath("docs/assets/generated/diagram.svg"), true);
  assert.equal(isAllowedReviewPath("nodered/flows.json"), false);
  assert.equal(isAllowedReviewPath("scripts/security-scan.sh"), false);
  assert.equal(isAllowedReviewPath(".github/workflows/public-validation.yml"), false);
  console.log("weekly documentation scheduler self-test passed");
}

function shutdown(signal) {
  log(`received ${signal}; stopping scheduler`);
  updateStatus({ state: "stopped", next_run: null });
  if (scheduledTimer) clearTimeout(scheduledTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (triggerTimer) clearInterval(triggerTimer);
  if (activeChild) killProcessGroup(activeChild);
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

if (process.argv.includes("--self-test")) {
  selfTest();
} else if (process.argv.includes("--print-next")) {
  console.log(nextWeeklyRun(new Date(), schedule).toISOString());
} else if (process.argv.includes("--check-model")) {
  const { model, reason } = reviewModel(repoRoot);
  console.log(model ? `model=${model} effort=medium remote=unverified` : `reason=${reason}`);
  if (!model) process.exitCode = 1;
} else if (process.argv.includes("--check")) {
  try {
    preflight();
    console.log("weekly documentation scheduler preflight passed");
  } catch (error) {
    console.error(`weekly documentation scheduler preflight failed: ${error.message}`);
    process.exitCode = 1;
  }
} else if (process.argv.includes("--run-now")) {
  process.exitCode = (await runReview()) ? 0 : status.last_reason === "maintenance_busy" ? 75 : 1;
} else {
  if (scheduleOwner === "node-red") startNodeRedManagedSchedule();
  else scheduleNext();
  startHeartbeat();
  startManualTriggerWatcher();
}
