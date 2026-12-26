#!/usr/bin/env node
// Lists, and with --run executes one at a time, the tests that read the files
// changed since origin/main (committed, staged, unstaged and untracked).
// 05/12/2026: two pushes were refused because tests in other areas read the
// changed files (a Home Assistant test read AGENTS.md, a fixture listed the
// public agent files). Running only the tests of the area being edited missed
// them; the pre-push validation found them after the commit.
//
// A test is affected when it is itself changed or when its source names the
// changed file by repository path or by file name. Names cited by more than
// BROAD_LIMIT tests (flows.json, for instance) are reported, not expanded:
// their validation is the whole area target.
//
// 17/12/2026: two more pushes were refused by tests that read their inputs
// indirectly. Two generic links cover them:
// - a root operator (`*.py` with a `FILES = {...}` table and a `selftest` verb)
//   pins sources by sha256; a change to the operator or to any repository file
//   its table names selects the test that runs that operator's `selftest`;
// - a test may declare `// affected-by: <path or folder/> ...` for inputs it
//   reads by folder or through a generated file (the Function size budget reads
//   every Function through nodered/flows.json). Declarations are not limited
//   by BROAD_LIMIT.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { randomUUID } from "node:crypto";
import { discovery, receipt } from "./affected-python.mjs";
import { records } from "./memory-evidence.mjs";
import { scanEntries } from "./privacy-check.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BROAD_LIMIT = 12;
const TEST_FILE = /(^|\/)(test-[^/]+\.mjs|[^/]+\.test\.(?:mjs|js)|test_[^/]+\.py)$/;

const git = (args, root) => {
  const result = spawnSync("git", [...args, "-z"], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed; cannot determine affected tests`);
  return result.stdout.split("\0").filter(Boolean);
};

export function changedFiles(root = REPO_ROOT, base = "origin/main") {
  return [...new Set([
    ...git(["diff", "--no-renames", "--name-only", `${base}...HEAD`], root),
    ...git(["diff", "--no-renames", "--name-only", "HEAD"], root),
    ...git(["ls-files", "--others", "--exclude-standard"], root),
  ])].sort();
}

const DECLARED = /^\s*(?:\/\/|#)\s*affected-by:\s*(.+)$/gm;

// Inputs a test declares with `affected-by:`; a value ending in "/" is a folder.
export function declaredInputs(text) {
  return [...text.matchAll(DECLARED)].flatMap((match) => match[1].trim().split(/\s+/));
}

const covers = (input, file) => (input.endsWith("/") ? file.startsWith(input) : file === input);

// Repository files an operator pins: every quoted name in its FILES table that
// resolves, beside the operator or one folder up, to a tracked file.
export function operatorPins(operator, text, tracked) {
  const table = /^FILES = \{\n([\s\S]*?)^\}/m.exec(text);
  if (!table || !/['"]selftest['"]/.test(text)) return [];
  const here = path.posix.dirname(operator);
  const known = new Set(tracked);
  const pins = new Set([operator]);
  for (const [, name] of table[1].matchAll(/'([^'\s]+)'/g)) {
    for (const base of [here, path.posix.dirname(here)]) {
      const candidate = path.posix.join(base, name);
      if (known.has(candidate)) pins.add(candidate);
    }
  }
  return [...pins];
}

// Tests that run an operator's selftest: beside its folder, naming the folder
// and the verb.
export function selftestTests(operator, testSources) {
  const here = path.posix.dirname(operator);
  const folder = `${path.posix.basename(here)}/`;
  return [...testSources].filter(([test, text]) => path.posix.dirname(test) === path.posix.dirname(here)
    && text.includes(folder) && text.includes("selftest")).map(([test]) => test);
}

// `tracked` lists every repository file: a file name alone counts only when no
// other file shares it (AGENTS.md does; install.py and deploy.py do not).
export function affectedTests(changed, testSources, tracked = changed, operators = new Map()) {
  const tests = new Set(changed.filter((file) => TEST_FILE.test(file) && testSources.has(file)));
  for (const [test, text] of testSources) {
    const inputs = declaredInputs(text);
    if (changed.some((file) => inputs.some((input) => covers(input, file)))) tests.add(test);
  }
  for (const [operator, text] of operators) {
    const pins = operatorPins(operator, text, tracked);
    if (changed.some((file) => pins.includes(file))) for (const test of selftestTests(operator, testSources)) tests.add(test);
  }
  const names = new Map();
  for (const file of new Set([...tracked, ...changed])) names.set(path.basename(file), (names.get(path.basename(file)) ?? 0) + 1);
  const broad = [];
  for (const file of changed) {
    const name = path.basename(file);
    const unique = names.get(name) === 1;
    // HA tests build paths from fragments. The demo and translated copies
    // make names like casa.yaml ambiguous outside this suite.
    const ha = file.startsWith("homeassistant/") && file.endsWith(".yaml");
    const citing = [...testSources].filter(([test, text]) => test !== file &&
      (text.includes(file) || ((unique || (ha && test.startsWith("homeassistant/tests/"))) && text.includes(name))))
      .map(([test]) => test);
    if (citing.length > BROAD_LIMIT) broad.push({ file, tests: citing.length });
    else for (const test of citing) tests.add(test);
  }
  return { tests: [...tests].sort(), broad };
}

// Joint releases need a root-owned fixture in a user namespace. Discovery
// also picks up the inherited Approval cases with an incompatible fixture.
// The canonical wrapper runs the module's explicit defaultTest selection.
export function runnerFor(test) {
  return test === "scripts/raspberry-mcp/admin-approval/test_release.py"
    ? "scripts/raspberry-mcp/admin-approval.test.mjs" : test;
}

export function commandFor(test) {
  if (test.endsWith(".py")) return discovery(test);
  if (/\.test\.m?js$/.test(test)) return ["node", ["--test", "--test-concurrency=1", test]];
  return ["node", [test]];
}

function source(root, file) {
  const target = path.join(root, file);
  // Deletions are inputs for remaining tests. Other read errors are fatal.
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`unexpected source type: ${file}`);
  return fs.readFileSync(target, "utf8");
}

function loadTestSources(root, tracked) {
  return new Map(tracked.filter((file) => TEST_FILE.test(file) && !file.includes("node_modules/"))
    .flatMap((file) => {
      const text = source(root, file);
      return text === null ? [] : [[file, text]];
    }));
}

function loadOperators(root, tracked) {
  return new Map(tracked.filter((file) => file.endsWith(".py") && !TEST_FILE.test(file))
    .flatMap((file) => {
      const text = source(root, file);
      return text?.includes("FILES = {") && text.includes("selftest") ? [[file, text]] : [];
    }));
}

// Fast development feedback only. Never used as a publication receipt.
export function quickChecks(files) {
  const checks = new Map();
  const touches = (prefix) => files.some((file) => file.startsWith(prefix));
  if (touches("docs/") || files.some((f) => f.endsWith(".md"))) {
    checks.set("docs", ["node", ["scripts/docs-check.mjs"]]);
  }
  if (touches(".codex/") || touches(".agents/") || files.includes("AGENTS.md") || files.includes("MEMORY.md")) {
    checks.set("memory", ["make", ["validate-memory"]]);
  }
  if (touches("homeassistant/dashboards/") || files.includes("scripts/dashboard-i18n.mjs")) {
    checks.set("dashboard translations", ["node", ["scripts/dashboard-i18n.mjs", "--check"]]);
  }
  if (touches("nodered/")) {
    checks.set("graph", ["npm", ["--prefix", "nodered", "run", "flows:validate"]]);
    checks.set("layout", ["npm", ["--prefix", "nodered", "run", "flows:validate-layout"]]);
  }
  if (touches("scripts/raspberry-mcp/backlog-candidate/")) {
    const suite = "scripts/raspberry-mcp/backlog-candidate.test.mjs";
    checks.set(suite, commandFor(suite));
  }
  return checks;
}

// Catch the same drift that would otherwise first be seen by pre-push.
// Never refresh a record automatically: changed evidence needs semantic review.
export function referencedByMemory(root, tracked, changed) {
  const paths = new Set(changed);
  return tracked.some(file => {
    if (!file.startsWith(".codex/memories/") || !file.endsWith(".md")) return false;
    const markdown = source(root, file);
    return markdown !== null && records(markdown).some(({ metadata }) =>
      metadata.evidence?.some(({ file }) => paths.has(file)));
  });
}

// Read only changed files present in this checkout. Never print matched data.
// This early diagnostic does not replace the staged or full publication scan.
export function changedPrivacy(root, tracked, changed) {
  const selected = new Set(changed);
  const denylist = process.env.PRIVACY_DENYLIST_FILE
    ? fs.readFileSync(process.env.PRIVACY_DENYLIST_FILE, "utf8").split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith("#"))
    : [];
  const findings = [];
  for (const file of new Set(tracked)) {
    if (!selected.has(file)) continue;
    const target = path.join(root, file);
    if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) continue;
    if (fs.realpathSync(target) !== path.join(fs.realpathSync(root), file)) throw new Error("unexpected linked input");
    findings.push(...scanEntries([{ file, buffer: fs.readFileSync(target) }], { denylist }));
  }
  return findings;
}

// A single pass for a finished diff. The quick mode remains useful while editing.
export function main(root, argv) {
  const run = argv.includes("--run");
  const quick = argv.includes("--quick");
  if (run && quick) throw new Error("choose --run or --quick");
  const files = argv.filter((arg) => !["--run", "--quick"].includes(arg));
  const changed = files.length ? files : changedFiles(root);
  if (files.some((file) => file.startsWith("-") || path.isAbsolute(file) || file.split("/").includes(".."))) {
    throw new Error("expected repository-relative paths");
  }
  const tracked = git(["ls-files", "--cached", "--others", "--exclude-standard"], root);
  const { tests, broad } = affectedTests(changed, loadTestSources(root, tracked), tracked, loadOperators(root, tracked));
  const checks = quick || run ? quickChecks(changed) : new Map();
  if (run && !checks.has("memory") && referencedByMemory(root, tracked, changed)) {
    checks.set("memory", ["node", ["scripts/public-memory-check.mjs"]]);
  }
  const aggregates = new Map([["scripts/test-all.mjs", "validate-scripts"], ["nodered/tools/test-all.mjs", "validate-node-red"]]);
  for (const test of tests) {
    if (test.startsWith("-")) throw new Error("unsafe test path");
    if (aggregates.has(test)) {
      console.error(`Suíte ampla: make ${aggregates.get(test)} em ambiente isolado.`);
      // Aggregate entry points require the canonical area target in a
      // complete run. Do not recursively run a broad suite as a unit test.
      broad.push({ file: test, target: aggregates.get(test) });
      continue;
    }
    if (!quick || changed.includes(test) || test.startsWith("homeassistant/tests/")) {
      const runner = runnerFor(test);
      checks.set(runner, commandFor(runner));
    }
  }
  console.log(JSON.stringify({ changed: changed.length, tests, broad,
    ...((quick || run) && { diagnosticOnly: quick, selected: [...checks.keys()] }) }, null, 1));
  if (!run && !quick) process.exit(0);
  if (run) {
    const issues = changedPrivacy(root, tracked, changed);
    for (const { rule, file, line } of issues) console.error(`privacy: ${rule} ${JSON.stringify(file)}:${line}`);
    if (issues.length) process.exit(1);
  }
  if (!checks.size) console.error("Nenhuma verificação selecionada. Confira os alvos da área.");
  if (quick && !checks.size) process.exit(2);
  const failed = [];
  const completed = new Set();
  const nonce = randomUUID();
  const paired = [...checks.keys()].some(file => file.endsWith(".py")) &&
    !process.env.NODE_TEST_CONTEXT && !("AFFECTED_NONCE" in process.env);
  for (const [test, [command, args]] of checks) {
    // One test at a time, at low priority, as the host safety rules require.
    if (command === "python3" && completed.has(receipt(nonce, root, [command, args], process.env))) {
      console.error(`incluído em teste anterior: ${test}`);
      continue;
    }
    const env = paired && command === "node" && args[0] === "--test"
      ? { ...process.env, AFFECTED_NONCE: nonce } : process.env;
    const start = performance.now();
    const result = spawnSync("nice", ["-n", "10", command, ...args], { cwd: root, env, encoding: "utf8", timeout: 300000 });
    const ok = result.status === 0;
    if (ok && env !== process.env) {
      for (const [, proof] of result.stdout.matchAll(/^# (affected-python-[0-9a-f]{64})$/gm)) completed.add(proof);
    }
    console.error(`${ok ? "ok  " : "FAIL"} ${test} ${Math.round(performance.now() - start)}ms`);
    if (result.error) console.error(result.error.message);
    if (!ok) { failed.push(test); console.error(String(result.stdout ?? "").slice(-1500), String(result.stderr ?? "").slice(-1500)); }
  }
  if (broad.some(item => !item.target)) console.error(`amplo: ${broad.filter(item => !item.target).map((item) => item.file).join(", ")} é lido por muitos testes; rode o alvo da área (por exemplo make validate-node-red).`);
  process.exit(failed.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(REPO_ROOT, process.argv.slice(2));
}
