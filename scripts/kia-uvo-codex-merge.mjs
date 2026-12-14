#!/usr/bin/env node

import {workerPreflight,attemptFile,reserve,settle} from "./kia-uvo-preflight.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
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
  const result = spawnSync(command, args, { cwd, encoding: "utf8", stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"], env: { ...process.env, ...(options.env || {}) } });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${(result.stderr || result.stdout || "").trim()}`);
  return (result.stdout || "").trim();
}
function git(args, cwd = repoRoot, options = {}) { return run("git", args, cwd, options); }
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
function runAgent(prompt, worktree, model) {
  const args = ["-n", lockPath, "codex", "exec", "--ephemeral", "--model", model, "--config", 'model_reasoning_effort="high"', "--approve-for-me", "-C", worktree, "-"];
  return new Promise((resolve) => {
    let settled = false;
    let stderrTail = "";
    const child = spawn("flock", args, { cwd: worktree, detached: true, env: { ...process.env, CI: "1", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "remote.origin.pushurl", GIT_CONFIG_VALUE_0: "kia-uvo-codex-push-disabled" }, stdio: ["pipe", "inherit", "pipe"] });
    activeChild = child;
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-32 * 1024);
    });
    child.stdin.on("error", (error) => log(`prompt stream closed early: ${error.message}`));
    child.stdin.end(prompt);
    const timeout = setTimeout(() => { log("Codex merge timed out; terminating"); killChild(child); }, maxRuntimeMs);
    child.once("error", (error) => { if (!settled) { settled = true; clearTimeout(timeout); activeChild = undefined; resolve({ ok: false, error, ...classifyAgentFailure(stderrTail) }); } });
    child.once("close", (code, signal) => { if (!settled) { settled = true; clearTimeout(timeout); activeChild = undefined; resolve({ ok: code === 0, code, signal, ...(code === 0 ? {} : classifyAgentFailure(stderrTail)) }); } });
  });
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
  run("python3", ["-m", "compileall", "-q", component]);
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
    git(["clone", "--no-hardlinks", repoRoot, worktree]);
    git(["remote", "set-url", "origin", remote], worktree);
    const prompt = `${fs.readFileSync(promptPath, "utf8")}\n\n## Alvo desta execução\n\n- versão: \`${target}\`\n- commit oficial da tag: \`${upstreamCommit}\`\n`;
    try {refreshCodexAuth();}
    catch {throw Object.assign(new Error("codex_auth_sync_failed"),{reason_code:"codex_auth_sync_failed", failure_stage:"codex_auth_sync"});}
    const auth=JSON.parse(fs.readFileSync(path.join(process.env.CODEX_HOME,"auth.json"),"utf8"));
    preflight=workerPreflight(newestModel("terra","gpt-5.6-terra"));
    const ticket=attemptFile(path.dirname(statusPath),preflight,auth.tokens?.account_id || auth.OPENAI_API_KEY);
    reserve(ticket);
    // Use only the existing authorized isolated candidate run, never a second agent.
    const agent = await runAgent(prompt, worktree, preflight.model);
    settle(ticket,agent);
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
    git(["-c", "user.name=Kia UVO merge worker", "-c", "user.email=kia-uvo-merge@localhost", "commit", "-m", subject], worktree);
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
  else {
    const initialPatch = startupStatusPatch(readStatus());
    if (initialPatch) updateStatus(initialPatch);
    timer = setInterval(consume, 2_000);
    await consume();
  }
}
