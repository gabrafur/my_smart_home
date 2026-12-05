import assert from "node:assert/strict";
import test from "node:test";

import { BROAD_LIMIT, affectedTests, commandFor } from "./affected-tests.mjs";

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
