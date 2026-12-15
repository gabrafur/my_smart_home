import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { once } from "node:events";

const schedulerSource = fs.readFileSync(new URL("./weekly-docs-review.mjs", import.meta.url), "utf8");
const codexModelsSource = fs.readFileSync(new URL("./codex-models.mjs", import.meta.url), "utf8");

function command(cwd, executable, args, env = {}) {
  return spawnSync(executable, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function git(cwd, args) {
  const result = command(cwd, "git", args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function write(target, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, { mode });
}

const model = (slug, overrides = {}) => ({
  slug, visibility: "list", supported_in_api: true, supported_reasoning_levels: [{ effort: "medium" }], ...overrides,
});
const catalog = (...models) => JSON.stringify({ models });

function fixture(t, { branch = "main" } = {}) {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-review-test-"));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const repo = path.join(temporaryRoot, "repo");
  const remote = path.join(temporaryRoot, "remote.git");
  const control = path.join(temporaryRoot, "control");
  const bin = path.join(temporaryRoot, "bin");
  fs.mkdirSync(repo);
  git(repo, ["init", "-q", "-b", branch]);
  git(repo, ["config", "user.name", "Synthetic Scheduler Fixture"]);
  git(repo, ["config", "user.email", "scheduler@example.invalid"]);
  write(path.join(repo, "README.md"), "# Synthetic fixture\n");
  write(path.join(repo, "docs", "base.md"), "# Base\n");
  write(path.join(repo, "scripts", "runtime.js"), "export const safe = true;\n");
  write(path.join(repo, "scripts", "weekly-docs-review.mjs"), schedulerSource);
  write(path.join(repo, "scripts", "codex-models.mjs"), codexModelsSource);
  write(path.join(repo, "scripts", "weekly-docs-review.prompt.md"), "Português do Brasil\n");
  write(path.join(repo, "Makefile"), "validate-docs-review:\n\t@true\nvalidate-staged:\n\t@true\n");
  write(path.join(repo, ".gitignore"), ".daily-maintenance.lock\nhomeassistant/.git-backup-trigger/\n");
  fs.mkdirSync(path.join(repo, "homeassistant", ".git-backup-trigger"), { recursive: true });
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "synthetic baseline"]);
  const baseline = git(repo, ["rev-parse", "HEAD"]);
  git(temporaryRoot, ["init", "-q", "--bare", remote]);
  git(repo, ["remote", "add", "origin", remote]);
  git(repo, ["push", "-qu", "origin", branch]);

  if (branch === "main") {
    git(temporaryRoot, ["clone", "-q", remote, control]);
    git(control, ["checkout", "-q", "-b", "main", "origin/main"]);
    git(control, ["config", "user.name", "Synthetic Remote Fixture"]);
    git(control, ["config", "user.email", "remote@example.invalid"]);
  }

  write(path.join(bin, "flock"), [
    "#!/bin/sh",
    '[ "$2" != "-E" ] || exec /usr/bin/flock "$@"',
    "shift 2",
    "exec \"$@\"",
    "",
  ].join("\n"), 0o755);
  write(path.join(bin, "codex"), [
    "#!/bin/sh",
    "set -eu",
    'if [ "$1" = debug ] && [ "$2" = models ]; then',
    '  case "$CODEX_REFRESH_TOKEN_URL_OVERRIDE" in http://127.0.0.1:9/*) ;; *) exit 1 ;; esac',
    '  echo "$SCHEDULER_MODELS"',
    '  exit 0',
    'fi',
    "[ -z \"${SCHEDULER_ARGS_PATH:-}\" ] || printf '%s\\n' \"$@\" > \"$SCHEDULER_ARGS_PATH\"",
    "[ -n \"${WEEKLY_DOCS_REVIEW_BASELINE:-}\" ]",
    "[ \"$(git branch --show-current)\" = '' ]",
    "[ \"$(git rev-parse HEAD)\" = \"$WEEKLY_DOCS_REVIEW_BASELINE\" ]",
    "[ \"${WEEKLY_DOCS_REVIEW_BRANCH:-}\" = main ]",
    "[ \"${WEEKLY_DOCS_REVIEW_RECEIPT:-}\" = .weekly-docs-review-receipt.json ]",
    "[ \"${GIT_CONFIG_KEY_0:-}\" = url.weekly-docs-review-push-disabled.pushInsteadOf ]",
    "[ \"${GIT_CONFIG_VALUE_0:-}\" = \"$SCHEDULER_REMOTE\" ]",
    "[ \"$(git remote get-url --push origin)\" = weekly-docs-review-push-disabled ]",
    "case \"${SCHEDULER_SCENARIO:-no_changes}\" in",
    '  baseline_prompt) [ "$(cat)" = "Português do Brasil" ] || exit 1 ;;',
    "  allowed) printf '%s\\n' '# Reviewed' > docs/review.md ;;",
    "  validation_failure|privacy_failure|security_failure) printf '%s\\n' '# Reviewed' > docs/review.md ;;",
    "  forbidden) printf '%s\\n' 'export const changed = true;' >> scripts/runtime.js ;;",
    "  general_docs)",
    "    printf '%s\\n' '# Contributing' > CONTRIBUTING.md",
    "    mkdir -p scripts/tool .github && printf '%s\\n' '# Tool' > scripts/tool/README.md",
    "    printf '%s\\n' '## Context' > .github/PULL_REQUEST_TEMPLATE.md",
    "    printf '%s\\n' '{}' > docs/i18n-manifest.json",
    "    mkdir -p docs/assets && printf '%s\\n' '<svg/>' > docs/assets/smart-home-overview.svg",
    "    ;;",
    "  agent_instructions) printf '%s\\n' '# Instructions' > AGENTS.md ;;",
    "  prompt_doc) printf '%s\\n' 'Changed prompt' > scripts/weekly-docs-review.prompt.md ;;",
    "  frozen_benchmark) mkdir -p local-ai-research/benchmarks/x && printf '%s\\n' '# Frozen' > local-ai-research/benchmarks/x/README.md ;;",
    "  architecture_source) mkdir -p docs/assets && printf '%s\\n' 'flowchart TB' > docs/assets/smart-home-architecture.mmd ;;",
    "  vendored_doc) mkdir -p homeassistant/custom_components/x && printf '%s\\n' '# Upstream' > homeassistant/custom_components/x/README.md ;;",
    "  mixed) printf '%s\\n' '# Reviewed' > docs/review.md; printf '%s\\n' 'export const changed = true;' >> scripts/runtime.js ;;",
    "  remote_advanced)",
    "    env -u GIT_CONFIG_COUNT -u GIT_CONFIG_KEY_0 -u GIT_CONFIG_VALUE_0 git -C \"$SCHEDULER_CONTROL\" commit --allow-empty -qm 'synthetic remote advance'",
    "    env -u GIT_CONFIG_COUNT -u GIT_CONFIG_KEY_0 -u GIT_CONFIG_VALUE_0 git -C \"$SCHEDULER_CONTROL\" push -q \"$SCHEDULER_REMOTE\" HEAD:main",
    "    printf '%s\\n' '# Reviewed' > docs/review.md",
    "    ;;",
    "  no_receipt) exit 0 ;;",
    "  usage_limit) echo \"ERROR: You've hit your usage limit. Visit the provider usage page to purchase more credits.\" >&2; exit 1 ;;",
    `  model_rejected) echo 'ERROR: {"error":{"type":"invalid_request_error","code":"model_not_found"}}' >&2; exit 1 ;;`,
    "  model_mentioned) echo ERROR: model_not_found >&2; exit 1 ;;",
    "  agent_crash) echo 'synthetic agent crash' >&2; exit 1 ;;",
    "  auth_stale) echo 'ERROR: Failed to refresh token: refresh_token_reused' >&2; exit 1 ;;",
    "  deps_present) [ -f validation/node_modules/yaml/index.js ] || exit 1 ;;",
    "  memory_root) [ -d .codex/memories/.git ] && [ -d .codex/memories/.codex ] && [ -d .codex/memories/.agents ] || exit 1; printf '%s\\n' 'x' > .codex/memories/topic/note.md ;;",
    "  refresh_blocked) case \"${CODEX_REFRESH_TOKEN_URL_OVERRIDE:-}\" in http://127.0.0.1:9/*) ;; *) exit 1 ;; esac ;;",
    "  auth_current) [ \"$(cat \"$CODEX_HOME/auth.json\")\" = fresh-login ] || exit 1 ;;",
    "  blocker) printf '%s\\n' '{\"status\":\"implementation_change_required\"}' > \"$WEEKLY_DOCS_REVIEW_RECEIPT\"; exit 0 ;;",
    "  unsafe_receipt) printf '%s\\n' '{\"status\":\"arbitrary runtime text\"}' > \"$WEEKLY_DOCS_REVIEW_RECEIPT\"; exit 0 ;;",
    "esac",
    "printf '%s\\n' '{\"status\":\"completed\"}' > \"$WEEKLY_DOCS_REVIEW_RECEIPT\"",
    "exit 0",
    "",
  ].join("\n"), 0o755);
  write(path.join(bin, "make"), [
    "#!/bin/sh",
    '/usr/bin/flock -n "$SCHEDULER_MAIN_REPO/.daily-maintenance.lock" true && exit 90',
    "target=${1:-}",
    "case \"${SCHEDULER_SCENARIO:-}\" in",
    "  validation_failure|no_change_validation_failure) [ \"$target\" = validate-docs-review ] && echo synthetic-validation-failure >&2 && exit 1 ;;",
    "  privacy_failure) [ \"$target\" = validate-staged ] && echo synthetic-privacy-failure >&2 && exit 1 ;;",
    "  security_failure) [ \"$target\" = validate-staged ] && echo synthetic-security-failure >&2 && exit 1 ;;",
    "esac",
    "exit 0",
    "",
  ].join("\n"), 0o755);

  function run(scenario, extraEnv = {}) {
    const argsPath = path.join(temporaryRoot, "codex-args.txt");
    return command(repo, process.execPath, ["scripts/weekly-docs-review.mjs", "--run-now"], {
      PATH: `${bin}:${process.env.PATH}`,
      SCHEDULER_SCENARIO: scenario,
      SCHEDULER_MODELS: catalog(model("gpt-5.6-luna")),
      SCHEDULER_MAIN_REPO: repo,
      SCHEDULER_ARGS_PATH: argsPath,
      SCHEDULER_CONTROL: control,
      SCHEDULER_REMOTE: remote,
      WEEKLY_DOCS_REVIEW_STATUS_PATH: path.join(temporaryRoot, "status.json"),
      WEEKLY_DOCS_REVIEW_AUTH_SOURCE: path.join(temporaryRoot, "no-auth-source.json"),
      ...extraEnv,
    });
  }

  function remoteCount() {
    return Number(git(temporaryRoot, ["--git-dir", remote, "rev-list", "--count", branch]));
  }

  return {
    argsPath: path.join(temporaryRoot, "codex-args.txt"),
    baseline,
    branch,
    remote,
    remoteCount,
    repo,
    run,
    temporaryRoot,
  };
}

test("review uses only listed medium-capable worker models, preferring current Luna before Terra and Sol", (t) => {
  const item = fixture(t);
  const luna = model("gpt-5.6-luna");
  const excluded = [model("gpt-6.1-terra", { visibility: "hide" }),
    model("gpt-7-terra", { supported_in_api: false }),
    model("gpt-8-terra", { supported_reasoning_levels: ["high"] }), model("gpt-6-sol")];
  for (const [entries, expected] of [
    [[...excluded, luna], luna.slug],
    [[luna, model("gpt-6-luna"), model("gpt-6.1-terra"), model("gpt-7-sol")], "gpt-6-luna"],
    [[model("gpt-5.9-terra"), model("gpt-5.10-terra"), model("gpt-6-sol")], "gpt-5.10-terra"],
    [[model("gpt-6-luna", { deprecated: true }), model("gpt-6-terra", { discontinued: true }),
      model("gpt-6-sol"), model("gpt-6.2-sol"), model("gpt-7-sol", { visibility: "hide" })], "gpt-6.2-sol"],
  ]) {
    const result = item.run("no_changes", { SCHEDULER_MODELS: catalog(...entries) });
    assert.equal(result.status, 0, result.stderr);
    const args = fs.readFileSync(item.argsPath, "utf8").trim().split("\n");
    assert.equal(args[args.indexOf("--model") + 1], expected);
  }
});

test("unusable catalog blocks exec, and remote rejection is a distinct failure", (t) => {
  const item = fixture(t);
  for (const [input, reason] of [["invalid", "model_catalog_unavailable"], [catalog(), "model_incompatible"]]) {
    const result = item.run("no_changes", { SCHEDULER_MODELS: input });
    assert.equal(result.status, 1);
    assert.equal(fs.existsSync(item.argsPath), false);
    assert.match(result.stdout + result.stderr, new RegExp(reason));
  }
  const denied = item.run("model_rejected");
  assert.equal(denied.status, 1);
  assert.match(denied.stdout + denied.stderr, /model_incompatible/);
  assert.equal(item.remoteCount(), 1);
});

test("stale catalog refusals move to another family only on later runs", (t) => {
  const item = fixture(t);
  const entries = [model("gpt-5-luna"), model("gpt-6-luna"), model("gpt-6-terra"), model("gpt-6-sol")];
  const env = { SCHEDULER_MODELS: catalog(...entries) };
  const status = () => JSON.parse(fs.readFileSync(path.join(item.temporaryRoot, "status.json")));
  assert.equal(item.run("model_mentioned", env).status, 1);
  assert.deepEqual(status().refused_models, []);
  assert.equal(item.run("model_rejected", env).status, 1);
  assert.deepEqual(status().refused_models, ["gpt-6-luna"]);
  assert.equal(item.run("model_rejected", env).status, 1);
  assert.deepEqual(status().refused_models, ["gpt-6-luna", "gpt-6-terra"]);
  assert.equal(item.run("no_changes", env).status, 0);
  assert.equal(status().last_model, "gpt-6-sol");
  assert.equal(item.run("no_changes", { SCHEDULER_MODELS: catalog(...entries, model("gpt-6.1-luna")) }).status, 0);
  assert.equal(status().last_model, "gpt-6.1-luna");
  assert.equal(item.remoteCount(), 1);
});

test("keeps the agent in the workspace-write sandbox without escalation", (t) => {
  const item = fixture(t);
  const result = item.run("no_changes");
  assert.equal(result.status, 0, result.stderr);
  const args = fs.readFileSync(item.argsPath, "utf8").trim().split("\n");
  assert.equal(args[args.indexOf("--sandbox") + 1], "workspace-write");
  assert.ok(args.includes('approval_policy="never"'));
  for (const unsafe of ["--approve-for-me", "--dangerously-bypass-approvals-and-sandbox", "danger-full-access"]) {
    assert.equal(args.includes(unsafe), false, unsafe);
  }
});

test("allows a documentation-only diff, validates it and hands one commit to the host backup", (t) => {
  const item = fixture(t);
  const before = item.remoteCount();
  const result = item.run("allowed");
  assert.equal(result.status, 0, result.stderr);
  // The worker never pushes: the host Git backup's pre-push runs the full validation.
  assert.equal(item.remoteCount(), before);
  assert.equal(git(item.repo, ["log", "-1", "--format=%s"]), "docs: weekly public-repository review");
  const request = fs.readFileSync(path.join(item.repo, "homeassistant", ".git-backup-trigger", "requested"), "utf8");
  assert.match(request, /^\d{8}T\d{6}Z-\d+\n$/);
  const status = JSON.parse(fs.readFileSync(path.join(item.temporaryRoot, "status.json"), "utf8"));
  assert.equal(status.last_result, "success");
  assert.equal(status.last_publication, "requested");
});

test("does not queue a second host backup while one is pending", (t) => {
  const item = fixture(t);
  const trigger = path.join(item.repo, "homeassistant", ".git-backup-trigger");
  fs.writeFileSync(path.join(trigger, "processing"), "20261121T000000Z-1\n");
  const result = item.run("allowed");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(trigger, "requested")), false);
  const status = JSON.parse(fs.readFileSync(path.join(item.temporaryRoot, "status.json"), "utf8"));
  assert.equal(status.last_publication, "already_queued");
});

test("allows general human documentation beside code and in the repository root", (t) => {
  const item = fixture(t);
  const result = item.run("general_docs");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(item.repo, ["log", "-1", "--format=%s"]), "docs: weekly public-repository review");
  const changed = git(item.repo, ["show", "--name-only", "--format=", "HEAD"]).split("\n").sort();
  assert.deepEqual(changed, [
    ".github/PULL_REQUEST_TEMPLATE.md", "CONTRIBUTING.md", "docs/assets/smart-home-overview.svg",
    "docs/i18n-manifest.json", "scripts/tool/README.md",
  ]);
});

for (const scenario of ["forbidden", "mixed", "agent_instructions", "prompt_doc", "frozen_benchmark", "vendored_doc", "architecture_source"]) {
  test(`rejects ${scenario} diffs without publishing`, (t) => {
    const item = fixture(t);
    const before = item.remoteCount();
    const result = item.run(scenario);
    assert.equal(result.status, 1);
    assert.match(`${result.stdout}\n${result.stderr}`, /unapproved_paths/);
    assert.equal(item.remoteCount(), before);
    assert.equal(git(item.repo, ["rev-parse", "HEAD"]), item.baseline);
  });
}

test("rejects an unexpected branch before running the agent", (t) => {
  const item = fixture(t, { branch: "feature" });
  const result = item.run("allowed");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /expected branch main/);
  assert.equal(item.remoteCount(), 1);
});

test("rejects delivery when the remote advances during review", (t) => {
  const item = fixture(t);
  const result = item.run("remote_advanced");
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}\n${result.stderr}`, /remote_advanced/);
  assert.equal(git(item.repo, ["rev-parse", "HEAD"]), item.baseline);
  assert.equal(git(path.dirname(item.remote), ["--git-dir", item.remote, "log", "-1", "--format=%s", "main"]), "synthetic remote advance");
});

for (const [scenario, marker] of [
  ["validation_failure", "synthetic-validation-failure"],
  ["privacy_failure", "synthetic-privacy-failure"],
  ["security_failure", "synthetic-security-failure"],
]) {
  test(`does not publish after ${scenario}`, (t) => {
    const item = fixture(t);
    const before = item.remoteCount();
    const result = item.run(scenario);
    assert.equal(result.status, 1);
    assert.match(`${result.stdout}\n${result.stderr}`, new RegExp(marker));
    assert.equal(item.remoteCount(), before);
    assert.equal(git(item.repo, ["rev-parse", "HEAD"]), item.baseline);
  });
}

test("an agent code change is rejected by the executable allowlist", (t) => {
  const item = fixture(t);
  const result = item.run("forbidden");
  assert.equal(result.status, 1);
  assert.match(result.stdout, /unapproved_paths/);
  assert.equal(git(item.repo, ["rev-parse", "HEAD"]), item.baseline);
});

test("a no-change review creates no commit", (t) => {
  const item = fixture(t);
  const before = item.remoteCount();
  const result = item.run("no_changes");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /completed with no changes/);
  assert.equal(item.remoteCount(), before);
  assert.equal(git(item.repo, ["rev-parse", "HEAD"]), item.baseline);
});

test("a completed receipt cannot hide a failed no-change validation", (t) => {
  const item = fixture(t);
  const before = item.remoteCount();
  const result = item.run("no_change_validation_failure");
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}\n${result.stderr}`, /synthetic-validation-failure/);
  assert.match(result.stdout, /validation_or_delivery_failed/);
  assert.equal(item.remoteCount(), before);
  assert.equal(git(item.repo, ["rev-parse", "HEAD"]), item.baseline);
});

test("does not accept an agent exit zero without a completion receipt", (t) => {
  const item = fixture(t);
  const result = item.run("no_receipt");
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}\n${result.stderr}`, /agent_incomplete/);
  assert.equal(item.remoteCount(), 1);
});

test("does not accept a reported implementation blocker as no changes", (t) => {
  const item = fixture(t);
  const result = item.run("blocker");
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}\n${result.stderr}`, /implementation_change_required/);
  assert.equal(item.remoteCount(), 1);
});

test("rejects a non-allowlisted receipt status", (t) => {
  const item = fixture(t);
  const result = item.run("unsafe_receipt");
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}\n${result.stderr}`, /agent_incomplete/);
  assert.equal(item.remoteCount(), 1);
});

test("Node-RED owns the continuous schedule without starting the internal timer", async (t) => {
  const item = fixture(t);
  const child = spawn(process.execPath, ["scripts/weekly-docs-review.mjs"], {
    cwd: item.repo,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      WEEKLY_DOCS_REVIEW_SCHEDULE_OWNER: "node-red",
      WEEKLY_DOCS_REVIEW_STATUS_PATH: path.join(item.temporaryRoot, "status.json"),
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
  let deadline;
  try {
    // Wait for the scheduler's own readiness evidence, not a startup-speed budget.
    await new Promise((resolve, reject) => {
      deadline = setTimeout(() => reject(new Error(`scheduler readiness timed out: ${stderr}`)), 10_000);
      child.once("error", reject);
      child.once("close", () => reject(new Error(`scheduler exited before readiness: ${stderr}`)));
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        if (/weekly documentation schedule managed by Node-RED/.test(stdout)) resolve();
      });
    });
  } finally {
    clearTimeout(deadline);
    child.kill("SIGTERM");
    const killDeadline = setTimeout(() => child.kill("SIGKILL"), 5_000);
    await closed;
    clearTimeout(killDeadline);
  }
  assert.match(stdout, /weekly documentation schedule managed by Node-RED/);
  assert.doesNotMatch(stdout, /next weekly documentation review:/);
  assert.equal((await closed).code, 0, stderr);
});


test("shared maintenance contention defers review before Codex and releases cleanly", async (t) => {
  const item = fixture(t);
  const lock = path.join(item.repo, ".daily-maintenance.lock");
  const holder = spawn("/usr/bin/flock", ["-n", lock, "sh", "-c", "printf ready; cat"], { stdio: ["pipe", "pipe", "pipe"] });
  try {
    await once(holder.stdout, "data");
    const result = item.run("no_changes");
    assert.equal(result.status, 75, result.stderr);
    const status = JSON.parse(fs.readFileSync(path.join(item.temporaryRoot, "status.json")));
    assert.equal(status.state, "waiting");
    assert.equal(status.last_reason, "maintenance_busy");
    assert.equal(fs.existsSync(item.argsPath), false, "Codex must not run while maintenance owns the slot");
    assert.equal(git(item.repo, ["rev-parse", "HEAD"]), item.baseline);
  } finally {
    const closed = once(holder, "close"); holder.stdin.end(); await closed;
  }
  assert.equal(item.run("no_changes").status, 0, "the same request can run after maintenance releases the slot");
  assert.equal(command(item.repo, "/usr/bin/flock", ["-n", lock, "true"]).status, 0,
    "review must release its lock after completion");
});

test("Node-RED review request survives maintenance contention and executes after release", { timeout: 15000 }, async (t) => {
  const item = fixture(t);
  const trigger = path.join(item.temporaryRoot, "requested");
  const statusFile = path.join(item.temporaryRoot, "queued-status.json");
  const holder = spawn("/usr/bin/flock", ["-n", path.join(item.repo, ".daily-maintenance.lock"), "sh", "-c", "printf ready; cat"], { stdio: ["pipe", "pipe", "pipe"] });
  const holderDone = once(holder, "close");
  await once(holder.stdout, "data");
  write(trigger, "scheduled\n");
  const worker = spawn(process.execPath, ["scripts/weekly-docs-review.mjs"], {
    cwd: item.repo, stdio: ["ignore", "ignore", "pipe"], env: {
      ...process.env, PATH: path.join(item.temporaryRoot, "bin") + path.delimiter + process.env.PATH,
      SCHEDULER_MODELS: catalog(model("gpt-5.6-luna")),
      SCHEDULER_SCENARIO: "no_changes", SCHEDULER_MAIN_REPO: item.repo,
      SCHEDULER_REMOTE: item.remote, SCHEDULER_ARGS_PATH: item.argsPath,
      WEEKLY_DOCS_REVIEW_SCHEDULE_OWNER: "node-red", WEEKLY_DOCS_REVIEW_STATUS_PATH: statusFile,
      WEEKLY_DOCS_REVIEW_TRIGGER_PATH: trigger,
    },
  });
  const workerDone = once(worker, "close");
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 7000;
    while (!predicate()) {
      assert.ok(Date.now() < deadline, "worker did not reach expected state");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const status = () => { try { return JSON.parse(fs.readFileSync(statusFile)); } catch { return {}; } };
  try {
    await waitFor(() => status().last_reason === "maintenance_busy" && fs.existsSync(trigger));
    assert.equal(fs.existsSync(item.argsPath), false);
    holder.stdin.end(); await holderDone;
    await waitFor(() => status().last_result === "no_changes");
    assert.equal(fs.existsSync(trigger), false, "the retained request is consumed once after release");
    assert.equal(fs.existsSync(item.argsPath), true);
    assert.equal(item.remoteCount(), 1, "no-change review must not create a commit");
  } finally {
    holder.stdin.end(); await holderDone;
    worker.kill("SIGTERM"); await workerDone;
  }
});

test("a provider usage limit is a skipped review, not a local failure", (t) => {
  const item = fixture(t);
  const result = item.run("usage_limit");
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}\n${result.stderr}`, /usage limit is exhausted/);
  const status = JSON.parse(fs.readFileSync(path.join(path.dirname(item.argsPath), "status.json"), "utf8"));
  assert.equal(status.state, "skipped");
  assert.equal(status.last_reason, "provider_usage_limit");
  assert.equal(Number(status.failure_count || 0), 0);
  assert.equal(item.remoteCount(), 1);
  const crash = fixture(t).run("agent_crash");
  assert.match(`${crash.stdout}\n${crash.stderr}`, /weekly review failed \(process_failed\)/);
});

test("each run copies the bridge's current Codex login and names a stale login", (t) => {
  const item = fixture(t);
  const source = path.join(item.temporaryRoot, "bridge-auth.json");
  const home = path.join(item.temporaryRoot, "codex-home");
  write(source, "fresh-login", 0o600);
  write(path.join(home, "auth.json"), "week-old-login", 0o600);
  const result = item.run("auth_current", { WEEKLY_DOCS_REVIEW_AUTH_SOURCE: source, CODEX_HOME: home });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout + result.stderr, /codex login copy: refreshed/);
  assert.equal(fs.statSync(path.join(home, "auth.json")).mode & 0o777, 0o600);
  const stale = fixture(t).run("auth_stale");
  assert.match(`${stale.stdout}\n${stale.stderr}`, /weekly review failed \(codex_auth_stale\)/);
});

test("the sandboxed agent finds the checkout's validation dependencies in its worktree", (t) => {
  const item = fixture(t);
  write(path.join(item.repo, "validation", "package-lock.json"), "{}\n");
  write(path.join(item.repo, ".gitignore"), fs.readFileSync(path.join(item.repo, ".gitignore"), "utf8") + "node_modules/\n");
  git(item.repo, ["add", "."]);
  git(item.repo, ["commit", "-qm", "synthetic lockfile"]);
  git(item.repo, ["push", "-q", "origin", "main"]);
  write(path.join(item.repo, "validation", "node_modules", "yaml", "index.js"), "module.exports = {};\n");
  const result = item.run("deps_present");
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout + result.stderr, /validation dependencies: copied/);
  assert.equal(item.remoteCount(), 2, "copied dependencies are ignored and never committed");
});

test("the scheduler never lets Codex refresh the shared login", (t) => {
  const result = fixture(t).run("refresh_blocked");
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("the agent may revalidate public memory, and only inside .codex/memories", (t) => {
  const item = fixture(t);
  write(path.join(item.repo, ".codex", "memories", "topic", "note.md"), "y\n");
  git(item.repo, ["add", "."]);
  git(item.repo, ["commit", "-qm", "synthetic memory"]);
  git(item.repo, ["push", "-q", "origin", "main"]);
  const result = item.run("memory_root");
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const args = fs.readFileSync(item.argsPath, "utf8").trim().split("\n");
  const root = args.find((arg) => arg.startsWith("sandbox_workspace_write.writable_roots="));
  assert.match(root, /\/worktree\/\.codex\/memories"\]$/);
  assert.equal(args.filter((arg) => arg.startsWith("sandbox_workspace_write.")).length, 1);
});

test("weekly prompt audits the entire bilingual inventory instead of creating summaries", () => {
  const prompt = fs.readFileSync(new URL("./weekly-docs-review.prompt.md", import.meta.url), "utf8");
  for (const token of ["git ls-files", "full pair", "X.en.md", "GUIDE_SUMMARIES.en.md", "-pt-br", "âncoras"]) {
    assert.ok(prompt.includes(token), token);
  }
  assert.doesNotMatch(prompt, /entrada .summary pair/);
});

test("dirty primary checkout preserves the index and drafts and resumes validated delivery", (t) => {
  const item = fixture(t);
  const draft = path.join(item.repo, "docs/review.md");
  const base = path.join(item.repo, "docs/base.md");
  write(draft, "untracked");
  write(base, "staged");
  git(item.repo, ["add", "--", "docs/base.md"]);
  write(base, "unstaged");
  const index = git(item.repo, ["write-tree"]);
  const request = path.join(item.repo, "homeassistant/.git-backup-trigger/requested");
  const result = item.run("allowed");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(item.repo, ["rev-parse", "HEAD"]), item.baseline);
  assert.equal(git(item.repo, ["write-tree"]), index);
  assert.equal(fs.readFileSync(base, "utf8"), "unstaged");
  assert.equal(fs.readFileSync(draft, "utf8"), "untracked");
  assert.equal(fs.existsSync(request), false);
  const ref = "refs/weekly-docs-review/pending";
  const commit = git(item.repo, ["rev-parse", ref]);
  assert.equal(git(item.repo, ["show", ref + ":docs/review.md"]), "# Reviewed");
  assert.equal(git(item.repo, ["show", ref + ":docs/base.md"]), "# Base");
  fs.unlinkSync(draft);
  write(base, "# Base\n");
  git(item.repo, ["add", "--", "docs/base.md"]);
  assert.equal(item.run("agent_crash").status, 0, "resume without invoking the agent");
  assert.equal(git(item.repo, ["rev-parse", "HEAD"]), commit);
  assert.equal(git(item.repo, ["for-each-ref", ref]), "");
  assert.ok(fs.existsSync(request));
  assert.equal(item.remoteCount(), 1);
});

test("a changed baseline requires a fresh review before deferred delivery", (t) => {
  const item = fixture(t);
  write(path.join(item.repo, "README.md"), "draft");
  assert.equal(item.run("allowed").status, 0);
  git(item.repo, ["commit", "-qm", "independent change", "--", "README.md"]);
  git(item.repo, ["push", "-q", "origin", "main"]);
  assert.equal(item.run("no_changes").status, 0);
  assert.equal(git(item.repo, ["log", "-1", "--format=%s"]), "independent change");
  assert.equal(git(item.repo, ["for-each-ref", "refs/weekly-docs-review/pending"]), "");
});

test("a local prompt draft cannot change the isolated agent instructions", (t) => {
  const item = fixture(t);
  write(path.join(item.repo, "scripts/weekly-docs-review.prompt.md"), "local draft");
  const result = item.run("baseline_prompt");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /completed with no changes/);
});

test("the scheduler heartbeat resumes a deferred commit after restart", { timeout: 12000 }, async (t) => {
  const item = fixture(t);
  const draft = path.join(item.repo, "draft");
  write(draft, "unfinished");
  assert.equal(item.run("allowed").status, 0);
  const pending = git(item.repo, ["rev-parse", "refs/weekly-docs-review/pending"]);
  const clock = path.join(item.temporaryRoot, "clock.cjs");
  write(clock, "const tick = global.setInterval; global.setInterval = (fn, ms) => tick(fn, ms === 60000 ? 100 : ms);");
  const worker = spawn(process.execPath, ["--require", clock, "scripts/weekly-docs-review.mjs"], {
    cwd: item.repo, stdio: "ignore", env: {
      ...process.env, WEEKLY_DOCS_REVIEW_SCHEDULE_OWNER: "node-red",
      WEEKLY_DOCS_REVIEW_STATUS_PATH: path.join(item.temporaryRoot, "status.json"),
      PATH: path.join(item.temporaryRoot, "bin") + path.delimiter + process.env.PATH,
      SCHEDULER_SCENARIO: "agent_crash", SCHEDULER_REMOTE: item.remote,
    },
  });
  const done = once(worker, "close");
  try {
    fs.unlinkSync(draft);
    const deadline = Date.now() + 8000;
    while (!fs.existsSync(path.join(item.repo, "homeassistant/.git-backup-trigger/requested"))) {
      assert.ok(Date.now() < deadline, "heartbeat did not request publication");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(git(item.repo, ["rev-parse", "HEAD"]), pending);
    assert.equal(item.remoteCount(), 1);
  } finally {
    worker.kill("SIGTERM");
    await done;
  }
});
