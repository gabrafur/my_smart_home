import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { parse } = require("../validation/node_modules/yaml");

test("audit export only triggers for pushes to main", () => {
  const file = new URL("../.github/workflows/local-ai-audit-export.yml", import.meta.url);
  const workflow = parse(readFileSync(file, "utf8"));

  assert.deepEqual(Object.keys(workflow.on), ["push"]);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
});
