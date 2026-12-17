import assert from "node:assert/strict";
import test from "node:test";

import { BROAD_LIMIT, affectedTests, commandFor, declaredInputs } from "./affected-tests.mjs";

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
