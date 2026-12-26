import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";

import { runnerFor, BROAD_LIMIT, affectedTests, changedPrivacy, referencedByMemory, changedFiles, commandFor, declaredInputs, quickChecks } from "./affected-tests.mjs";

test("a test is affected by path, by a unique file name, or by being changed itself", () => {
  const sources = new Map([
    ["homeassistant/tests/test_rules.py", "rules = read('AGENTS.md')"],
    ["scripts/a.test.mjs", "import './tool.mjs'; read('scripts/raspberry-vault/install.py')"],
    ["scripts/b.test.mjs", "spawn('install.py')"],
    ["scripts/c.test.mjs", "nothing relevant"],
  ]);
  const tracked = ["AGENTS.md", "scripts/raspberry-vault/install.py", "scripts/other/install.py", ...sources.keys()];
  const { tests, broad } = affectedTests(["AGENTS.md", "scripts/raspberry-vault/install.py", "scripts/c.test.mjs"], sources, tracked);
  // install.py is not unique, so only the test naming its full path counts.
  assert.deepEqual(tests, ["homeassistant/tests/test_rules.py", "scripts/a.test.mjs", "scripts/c.test.mjs"]);
  assert.deepEqual(broad, []);
});

test("a file read by too many tests is reported instead of expanded", () => {
  const sources = new Map(Array.from({ length: BROAD_LIMIT + 1 }, (_, index) => [`nodered/tools/test-${index}.mjs`, "flows.json"]));
  const { tests, broad } = affectedTests(["nodered/flows.json"], sources, ["nodered/flows.json"]);
  assert.deepEqual(tests, []);
  assert.deepEqual(broad, [{ file: "nodered/flows.json", tests: BROAD_LIMIT + 1 }]);
});

test("each kind of test runs with its own runner", () => {
  assert.deepEqual(commandFor("scripts/x.test.mjs"), ["node", ["--test", "--test-concurrency=1", "scripts/x.test.mjs"]]);
  assert.deepEqual(commandFor("nodered/tools/test-x.mjs"), ["node", ["nodered/tools/test-x.mjs"]]);
  assert.deepEqual(commandFor("homeassistant/tests/test_x.py"), ["python3", ["-m", "unittest", "discover", "-s", "homeassistant/tests", "-p", "test_x.py"]]);
});

// 17/12/2026: the pre-push refused what affected-tests had let through twice.
const OPERATOR = `import json
FILES = {
    'reconcile.py': (LIB / 'reconcile.py', 'eva-exposure/reconcile.py', None, 'aa', 0o644),
    'diagnostics-broker.py': (DIAGNOSTICS / 'broker.py',
        'household-diagnostics/broker.py', None, 'bb', 0o644),
}
if verb == 'selftest':
    pass
`;
const operators = new Map([["scripts/raspberry-mcp/eva-exposure/install.py", OPERATOR]]);
const sources = new Map([
  ["scripts/raspberry-mcp/eva-exposure.test.mjs", 'new URL("./eva-exposure/", import.meta.url); spawn("python3", ["install.py", "selftest"])'],
  ["nodered/tools/test-function-size-budget.mjs", "// affected-by: nodered/flows.json nodered/tools/functions/\nread('../flows.json')"],
  ["scripts/other.test.mjs", "nothing relevant"],
]);
const tracked = [
  "scripts/raspberry-mcp/eva-exposure/install.py", "scripts/raspberry-mcp/eva-exposure/reconcile.py",
  "scripts/raspberry-mcp/household-diagnostics/broker.py", "scripts/raspberry-mcp/ha-states/broker.py",
  "nodered/flows.json", "nodered/tools/functions/vehicle-primary-remote-attempt-ledger.js", "docs/unrelated.md", ...sources.keys(),
];

test("a file an operator pins selects the test that runs the operator selftest", () => {
  for (const file of ["scripts/raspberry-mcp/household-diagnostics/broker.py", "scripts/raspberry-mcp/eva-exposure/reconcile.py", "scripts/raspberry-mcp/eva-exposure/install.py"]) {
    assert.deepEqual(affectedTests([file], sources, tracked, operators).tests, ["scripts/raspberry-mcp/eva-exposure.test.mjs"], file);
  }
  // Same file name, not pinned: no selection.
  assert.deepEqual(affectedTests(["scripts/raspberry-mcp/ha-states/broker.py"], sources, tracked, operators).tests, []);
  // A table without a selftest verb pins nothing.
  const noSelftest = new Map([["scripts/raspberry-mcp/eva-exposure/install.py", OPERATOR.replace("selftest", "apply")]]);
  assert.deepEqual(affectedTests(["scripts/raspberry-mcp/household-diagnostics/broker.py"], sources, tracked, noSelftest).tests, []);
});

test("a Node-RED function or flows.json selects the Function size budget, even when broad", () => {
  for (const file of ["nodered/tools/functions/vehicle-primary-remote-attempt-ledger.js", "nodered/flows.json"]) {
    assert.deepEqual(affectedTests([file], sources, tracked, operators).tests, ["nodered/tools/test-function-size-budget.mjs"], file);
  }
  const many = new Map([...sources, ...Array.from({ length: BROAD_LIMIT + 1 }, (_, index) => [`nodered/tools/test-${index}.mjs`, "flows.json"])]);
  const { tests, broad } = affectedTests(["nodered/flows.json"], many, tracked, operators);
  assert.deepEqual(tests, ["nodered/tools/test-function-size-budget.mjs"]);
  assert.equal(broad.length, 1);
  assert.deepEqual(declaredInputs("# affected-by: a/ b.json\nx"), ["a/", "b.json"]);
});

test("an unrelated file selects neither the selftest nor the size budget", () => {
  assert.deepEqual(affectedTests(["docs/unrelated.md"], sources, tracked, operators).tests, []);
});

test("HA path fragments select both languages without matching unrelated projects", () => {
  const testFile = "homeassistant/tests/test_home.py";
  const sources = new Map([[testFile, 'root / lang / "home.yaml"'], ["other.test.js", "home.yaml"]]);
  const files = ["homeassistant/dashboards/home.yaml", "homeassistant/dashboards/en/home.yaml"];
  assert.deepEqual(affectedTests(files, sources, files).tests, [testFile]);
  assert.deepEqual(affectedTests(["other.test.js"], sources).tests, ["other.test.js"]);
  assert.deepEqual(commandFor("other.test.js"), ["node", ["--test", "--test-concurrency=1", "other.test.js"]]);
});

test("quick diagnostics select each check once and keep the two dashboard languages together", () => {
  assert.deepEqual([...quickChecks(["docs/a.md", "docs/b.md"]).keys()], ["docs"]);
  assert.deepEqual([...quickChecks(["homeassistant/dashboards/en/home.yaml"]).keys()], ["dashboard translations"]);
  assert.deepEqual([...quickChecks(["nodered/tools/example.mjs"]).keys()], ["graph", "layout"]);
  assert.equal(quickChecks(["scripts/raspberry-mcp/backlog-candidate/route.mjs"]).size, 1);
});

test("missing base fails closed and Git preserves unusual names", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "affected-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, {cwd});
  git("init", "-q");
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "base");
  const file = "ação\n1.py";
  fs.writeFileSync(path.join(cwd, file), "");
  assert.throws(() => changedFiles(cwd), /cannot determine/);
  assert.deepEqual(changedFiles(cwd, "HEAD"), [file]);
});

test("an installed selector reads the requested checkout and reports broad targets separately", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "selector-"));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  execFileSync("git", ["init", "-q"], {cwd: root});
  fs.mkdirSync(path.join(root, "scripts"));
  fs.writeFileSync(path.join(root, "scripts/test-all.mjs"), "throw new Error('aggregate executed')");
  fs.writeFileSync(path.join(root, "scripts/example.test.mjs"), "// affected-by: example.md");
  const url = new URL("./affected-tests.mjs", import.meta.url);
  const script = `import {main} from ${JSON.stringify(url.href)};main(process.cwd(), ["scripts/test-all.mjs","example.md"])`;
  const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script],
    {cwd: root, stdio: ["ignore","pipe","pipe"]}));
  assert.deepEqual(result.broad, [{file: "scripts/test-all.mjs", target: "validate-scripts"}]);
  assert.ok(result.tests.includes("scripts/example.test.mjs"));
});

test("privacy and evidence are checked on the working copy before publication", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "changed-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const memo = ".codex/memories/demo/test.md";
  const tracked = [memo, "sensor.js", "old.js", "unrelated.js"];
  fs.mkdirSync(path.dirname(path.join(root, memo)), { recursive: true });
  fs.writeFileSync(path.join(root, memo),
    '<!-- memory-record {"evidence":[{"file":"sensor.js"},{"file":"old.js"}]} -->\nBody\n<!-- /memory-record -->');
  fs.writeFileSync(path.join(root, "sensor.js"), ["zigbee2mqtt", "synthetic_test", "set"].join("/"));
  assert.equal(referencedByMemory(root, tracked, ["sensor.js"]), true);
  assert.equal(referencedByMemory(root, tracked, ["old.js"]), true);
  assert.equal(referencedByMemory(root, tracked, ["unrelated.js"]), false);
  assert.deepEqual(changedPrivacy(root, tracked, ["old.js"]), []);
  const found = changedPrivacy(root, tracked, ["sensor.js"]);
  assert.ok(found.some(hit => hit.rule === "residential-device-topic"));
  assert.ok(!JSON.stringify(found).includes("synthetic_test"));
});

test("the final pass includes quick checks and executes overlapping tests once", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "overlap-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  fs.mkdirSync(path.join(root, "scripts"));
  const trace = 'require("node:fs").appendFileSync("trace", "1")';
  fs.writeFileSync(path.join(root, "scripts/docs-check.mjs"),
    'import fs from "node:fs"; fs.appendFileSync("trace", "D")');
  fs.writeFileSync(path.join(root, "demo.test.js"), '// affected-by: docs/\n' + trace);
  const module = new URL("./affected-tests.mjs", import.meta.url);
  const run = `import {main} from ${JSON.stringify(module.href)};main(process.cwd(),["--run","docs/test.md","demo.test.js"])`;
  // Node 22 skips nested --test runs inside a test worker.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  execFileSync(process.execPath, ["--input-type=module", "-e", run], { cwd: root, env, stdio: "pipe" });
  assert.equal(fs.readFileSync(path.join(root, "trace"), "utf8"), "D1");
});

test("nested Python success is scoped to this run, arguments, directory and environment", async () => {
  const { discovery, receipt } = await import("./affected-python.mjs");
  const cmd = discovery("tests/test_example.py");
  const env = { PATH: "/bin", PYTHONPATH: "one" };
  const proof = receipt("run", "/repo", cmd, env);
  assert.equal(receipt("run", "/repo", cmd, { PYTHONPATH: "one", PATH: "/bin" }), proof);
  assert.notEqual(receipt("run", "/repo", cmd, { ...env, PYTHONPATH: "two" }), proof);
  assert.notEqual(receipt("run", "/repo", ["python3", ["-I", ...cmd[1]]], env), proof);
  assert.notEqual(receipt("run", "/other", cmd, env), proof);
  assert.notEqual(receipt("retry", "/repo", cmd, env), proof);
});

test("only a successful matching nested discovery covers a direct invocation", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nested-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const file = "tests/test_probe.py";
  fs.mkdirSync(path.join(root, "tests"));
  fs.writeFileSync(path.join(root, file), [
    "import pathlib,unittest", "class Probe(unittest.TestCase):", " def test_once(self):",
    "  with pathlib.Path('trace').open('a') as f: f.write('1')"
  ].join("\n"));
  const helper = new URL("./affected-python.mjs", import.meta.url).href;
  const selector = new URL("./affected-tests.mjs", import.meta.url).href;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.AFFECTED_NONCE;
  for (const [mutation, expected] of [["", "1"], ["process.env.TEST_DIFFERENT='1';", "11"]]) {
    fs.writeFileSync(path.join(root, "trace"), "");
    fs.writeFileSync(path.join(root, "a.test.mjs"), `
      import test from "node:test";
      import { nestedDiscovery } from ${JSON.stringify(helper)};
      test("wrapper", t => {
        ${mutation}
        if (nestedDiscovery(t, "${file}").status !== 0) throw Error("failed");
      });`);
    const script = `import {main} from ${JSON.stringify(selector)};main(process.cwd(),["--run","a.test.mjs","${file}"])`;
    execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, env, stdio: "pipe" });
    assert.equal(fs.readFileSync(path.join(root, "trace"), "utf8"), expected);
  }
});

test("joint release uses its canonical isolated runner even when selected alone", () => {
  const folder = "scripts/raspberry-mcp/admin-approval";
  const release = folder + "/test_release.py";
  const wrapper = folder + ".test.mjs";
  const ordinary = folder + "/test_admin_approval.py";
  assert.equal(runnerFor(release), wrapper);
  assert.deepEqual([...new Set([wrapper, release, ordinary].map(runnerFor))], [wrapper, ordinary]);
  assert.equal(runnerFor("other/test_release.py"), "other/test_release.py");
});
