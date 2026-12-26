// A receipt lives only in the TAP output of this invocation. No previous run,
// different interpreter arguments, cwd or environment can cover a direct test.
import { createHash } from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";

export function discovery(file) {
  return ["python3", ["-m", "unittest", "discover", "-s", path.dirname(file), "-p", path.basename(file)]];
}

export function receipt(nonce, cwd, command, env) {
  const input = [nonce, cwd, command, Object.entries(env).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)];
  return "affected-python-" + createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export function nestedDiscovery(t, file) {
  const { AFFECTED_NONCE: nonce, NODE_TEST_CONTEXT: context, ...env } = process.env;
  const command = discovery(file);
  const result = spawnSync(...command, { env, encoding: "utf8", timeout: 60000 });
  if (nonce && context && result.status === 0 && /^Ran [1-9]\d* tests? in /m.test(result.stderr)) {
    t.diagnostic(receipt(nonce, process.cwd(), command, env));
  }
  return result;
}
