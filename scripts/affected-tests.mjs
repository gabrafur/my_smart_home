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

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BROAD_LIMIT = 12;
const TEST_FILE = /(^|\/)(test-[^/]+\.mjs|[^/]+\.test\.mjs|test_[^/]+\.py)$/;

const git = (args, root) => {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.split("\n").filter(Boolean) : [];
};

export function changedFiles(root = REPO_ROOT, base = "origin/main") {
  return [...new Set([
    ...git(["diff", "--name-only", `${base}...HEAD`], root),
    ...git(["diff", "--name-only", "HEAD"], root),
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
    const citing = [...testSources].filter(([test, text]) => test !== file && (text.includes(file) || (unique && text.includes(name))))
      .map(([test]) => test);
    if (citing.length > BROAD_LIMIT) broad.push({ file, tests: citing.length });
    else for (const test of citing) tests.add(test);
  }
  return { tests: [...tests].sort(), broad };
}

export function commandFor(test) {
  if (test.endsWith(".py")) return ["python3", ["-m", "unittest", "discover", "-s", path.dirname(test), "-p", path.basename(test)]];
  if (test.endsWith(".test.mjs")) return ["node", ["--test", "--test-concurrency=1", test]];
  return ["node", [test]];
}

function loadTestSources(root, tracked) {
  return new Map(tracked.filter((file) => TEST_FILE.test(file) && !file.includes("node_modules/"))
    .flatMap((file) => {
      try { return [[file, fs.readFileSync(path.join(root, file), "utf8")]]; } catch { return []; }
    }));
}

function loadOperators(root, tracked) {
  return new Map(tracked.filter((file) => file.endsWith(".py") && !TEST_FILE.test(file))
    .flatMap((file) => {
      try {
        const text = fs.readFileSync(path.join(root, file), "utf8");
        return text.includes("FILES = {") && text.includes("selftest") ? [[file, text]] : [];
      } catch { return []; }
    }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const run = process.argv.includes("--run");
  const files = process.argv.slice(2).filter((arg) => arg !== "--run");
  const changed = files.length ? files : changedFiles();
  const tracked = git(["ls-files"], REPO_ROOT);
  const { tests, broad } = affectedTests(changed, loadTestSources(REPO_ROOT, tracked), tracked, loadOperators(REPO_ROOT, tracked));
  console.log(JSON.stringify({ changed: changed.length, tests, broad }, null, 1));
  if (!run) process.exit(0);
  const failed = [];
  for (const test of tests) {
    const [command, args] = commandFor(test);
    // One test at a time, at low priority, as the host safety rules require.
    const result = spawnSync("nice", ["-n", "10", command, ...args], { cwd: REPO_ROOT, encoding: "utf8", timeout: 300000 });
    const ok = result.status === 0;
    console.error(`${ok ? "ok  " : "FAIL"} ${test}`);
    if (!ok) { failed.push(test); console.error(String(result.stdout ?? "").slice(-1500), String(result.stderr ?? "").slice(-1500)); }
  }
  if (broad.length) console.error(`amplo: ${broad.map((item) => item.file).join(", ")} é lido por muitos testes; rode o alvo da área (por exemplo make validate-node-red).`);
  process.exit(failed.length ? 1 : 0);
}
