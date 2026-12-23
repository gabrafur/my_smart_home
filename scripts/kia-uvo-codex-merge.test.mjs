#!/usr/bin/env node

import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyAgentFailure,
  commitEmail,
  isAllowedMergePath,
  normalizeTarget,
  refreshCodexAuth,
  reviewedAcknowledged,
  startupStatusPatch,
} from "./kia-uvo-codex-merge.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("normalizes and validates Kia UVO merge targets", () => {
  assert.equal(normalizeTarget("3.11.0"), "v3.11.0");
  assert.equal(normalizeTarget("v3.11.0"), "v3.11.0");
  assert.throws(() => normalizeTarget("main"), /invalid target/);
  assert.throws(() => normalizeTarget("v3.11.0;touch-x"), /invalid target/);
});

test("limits Codex merge output to the Kia component and upstream metadata", () => {
  assert.equal(isAllowedMergePath("homeassistant/custom_components/kia_uvo/manifest.json"), true);
  assert.equal(isAllowedMergePath("scripts/kia-uvo-upstream.json"), true);
  assert.equal(isAllowedMergePath("docker-compose.yml"), false);
  assert.equal(isAllowedMergePath("bindings/private/example"), false);
});

test("preserves terminal status across worker restarts", () => {
  assert.equal(startupStatusPatch({ state: "success", target: "v3.11.0" }), null);
  assert.equal(startupStatusPatch({ state: "failed", target: "v3.11.0" }), null);
  assert.equal(startupStatusPatch({ state: "waiting" }).state, "waiting");
  const interrupted = startupStatusPatch({ state: "running", target: "v3.12.0" });
  assert.equal(interrupted.state, "failed");
  assert.equal(interrupted.reason, "worker_restarted");
  assert.equal(interrupted.reason_code, "worker_restarted");
  assert.equal(interrupted.failure_stage, "worker_runtime");
  assert.equal(interrupted.target, "v3.12.0");
});

test("refreshes the protected Codex auth copy atomically", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kia-auth-refresh-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source.json");
  const destinationRoot = path.join(root, "runtime");
  const destination = path.join(destinationRoot, "auth.json");
  fs.mkdirSync(destinationRoot, { mode: 0o700 });
  fs.writeFileSync(source, '{"token":"fresh-fixture"}\n', { mode: 0o600 });
  fs.writeFileSync(destination, '{"token":"stale-fixture"}\n', { mode: 0o600 });
  const digest = refreshCodexAuth(source, destination);
  assert.equal(fs.readFileSync(destination, "utf8"), '{"token":"fresh-fixture"}\n');
  // A sign-in that lands after the copy must not be blamed for the copied login's refusal.
  fs.writeFileSync(source, '{"token":"later-fixture"}\n');
  assert.equal(digest, createHash("sha256").update(fs.readFileSync(destination)).digest("hex"));
  assert.equal(fs.statSync(destination).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(destinationRoot).length, 1);
});

test("classifies only closed Codex failure categories", () => {
  assert.deepEqual(classifyAgentFailure("401 Unauthorized token_expired private detail"), {
    reason_code: "codex_authentication_failed", failure_stage: "codex_authentication",
  });
  assert.deepEqual(classifyAgentFailure("unrecognized private failure"), {
    reason_code: "codex_execution_failed", failure_stage: "codex_execution",
  });
});

test("candidate commits use the checkout's email and refuse a missing one", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kia-commit-email-"));
  const previous = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    for (const [name, value] of [["GIT_CONFIG_GLOBAL", previous.global], ["GIT_CONFIG_NOSYSTEM", previous.system]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  execFileSync("git", ["init", "-q", root]);
  assert.throws(() => commitEmail(root), /commit_email_missing/);
  execFileSync("git", ["config", "user.email", "fixture@example.invalid"], { cwd: root });
  assert.equal(commitEmail(root), "fixture@example.invalid");
});

test("a reviewed patch requires a remote reply and publication reconciles a lost acknowledgement", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kia-reviewed-worker-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, "repo");
  const state = path.join(root, "state");
  const binaries = path.join(root, "bin");
  const auth = path.join(root, "codex-home");
  const operation = "d".repeat(32);
  const review = path.join(state, "reviewed", operation);
  const target = "v4.3.0";
  const upstream = "f".repeat(40);
  const status = path.join(state, "status.json");
  const receipt = path.join(review, "review-receipt.json");
  const remote = path.join(root, "remote.git");
  const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  for (const directory of [checkout, review, binaries, auth]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const git = (...args) => execFileSync("git", args, { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const set = (file, text) => fs.writeFileSync(path.join(checkout, file), text);
  fs.mkdirSync(path.join(checkout, "scripts"));
  for (const file of ["kia-uvo-codex-merge.mjs", "kia-uvo-preflight.mjs", "codex-models.mjs", "commit-message-check.mjs"]) {
    fs.copyFileSync(new URL(file, import.meta.url), path.join(checkout, "scripts", file));
  }
  const component = "homeassistant/custom_components/kia_uvo";
  fs.mkdirSync(path.join(checkout, component), { recursive: true });
  set(`${component}/manifest.json`, '{"version":"4.2.1"}\n');
  set(`${component}/coordinator.py`, ["BR_CURRENT_APPLICATION_ID", "_install_br_client_compatibility", "async_refresh_day_trip_info", "_async_update_fuel_efficiency", "REMOTE_LOCATE_MIN_INTERVAL_S = 60", "BR_RATE_LIMIT_BACKOFF_S"].map(x => `# ${x}\n`).join(""));
  set(`${component}/sensor.py`, "# RecentTripInfoEntity\n# RemoteCommandStatusEntity\n");
  set("scripts/kia-uvo-upstream.json", '{"base_version":"v4.2.1"}\n');
  git("init", "--initial-branch=main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("add", ".");
  git("commit", "-m", "chore: create fixture");
  git("init", "--bare", remote);
  git("remote", "add", "origin", remote);
  set(`${component}/manifest.json`, '{"version":"4.3.0"}\n');
  set("scripts/kia-uvo-upstream.json", `${JSON.stringify({ base_version: target, base_commit: upstream })}\n`);
  const patch = path.join(review, "candidate.patch");
  fs.writeFileSync(patch, `${git("diff")}\n`, { mode: 0o600 });
  git("restore", "--", ".");
  fs.writeFileSync(status, '{"state":"failed","target":"v4.3.0","reason_code":"codex_execution_failed"}\n', { mode: 0o600 });
  const previous = digest(status);
  const authSource = path.join(root, "auth.json");
  fs.writeFileSync(authSource, '{"tokens":{"account_id":"fixture"}}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(binaries, "codex"), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('codex-cli 1.0.0');
else if (args.includes('--help')) console.log('--ephemeral --approve-for-me --model');
else if (args[0] === 'login') console.log('logged in');
else if (args[0] === 'debug') console.log(JSON.stringify({ models:[{ slug:'gpt-5.6-terra', visibility:'list', supported_in_api:true, supported_reasoning_levels:[{effort:'high'}] }] }));
else {
  const prompt = fs.readFileSync(0, 'utf8');
  const reply = prompt.match(/^ACK .+$/m)[0];
  fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], reply);
}
`, { mode: 0o700 });
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const pushes = path.join(root, "pushes");
  fs.writeFileSync(path.join(binaries, "git"), `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[1] === 'https://github.com/Hyundai-Kia-Connect/kia_uvo.git') {
  console.log('${upstream}\\trefs/tags/${target}');
} else {
  const run = spawnSync(${JSON.stringify(realGit)}, args, {stdio:'inherit'});
  if (run.status === 0 && args[0] === 'push') {
    fs.appendFileSync(${JSON.stringify(pushes)}, 'one\\n');
    process.exit(1);
  }
  process.exit(run.status ?? 1);
}
`, { mode: 0o700 });
  const runWorker = (...args) => spawnSync(process.execPath, ["scripts/kia-uvo-codex-merge.mjs", ...args], {
    cwd: checkout, encoding: "utf8", env: { ...process.env, PATH: `${binaries}:${process.env.PATH}`,
      CODEX_HOME: auth, CODEX_MODELS_CATALOG: path.join(root, "missing-catalog.json"), KIA_UVO_CODEX_AUTH_SOURCE: authSource,
      KIA_UVO_MERGE_STATUS_PATH: status, KIA_UVO_MERGE_PATCH_PATH: path.join(state, "published.patch"),
      KIA_UVO_MERGE_TRIGGER_PATH: path.join(state, "requested"), KIA_UVO_MERGE_PROCESSING_PATH: path.join(state, "processing"),
      KIA_UVO_MERGE_LOCK_PATH: path.join(state, "lock"), KIA_UVO_MERGE_PUSH: "true" },
  });
  const result = runWorker("--review-patch", target, operation, digest(patch), previous);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(digest(status), previous);
  assert.equal(git("ls-remote", "--heads", "origin"), "");
  const release = () => runWorker("--release-reviewed", target, operation, digest(patch), digest(receipt));
  assert.equal(release().status, 1);
  assert.equal(digest(status), previous);
  const recovered = release();
  assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
  assert.equal(fs.readFileSync(pushes, "utf8"), "one\n");
  const live = JSON.parse(fs.readFileSync(status, "utf8"));
  assert.equal(live.preflight.remote_acceptance, "accepted");
  assert.equal(git("--git-dir", remote, "log", "-1", "--format=%ae %ce", live.commit),
    "fixture@example.invalid fixture@example.invalid");
  assert.equal(live.reviewed_receipt_sha256, digest(receipt));
  assert.equal(reviewedAcknowledged({ ok: true }, "ACK", "I cannot return ACK"), false);
  assert.equal(reviewedAcknowledged({ ok: false }, "ACK", "ACK"), false);
});
