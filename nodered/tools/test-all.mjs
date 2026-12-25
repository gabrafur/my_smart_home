#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { capacity, runPool } from "../../scripts/validation-workers.mjs";
import { fileURLToPath } from "node:url";

const toolsDirectory = path.dirname(fileURLToPath(import.meta.url));
const excluded = new Set(["test-all.mjs"]);
const tests = fs.readdirSync(toolsDirectory)
  .filter((file) => file.startsWith("test-") && file.endsWith(".mjs") && !excluded.has(file))
  .sort();

if (tests.length === 0) {
  console.error("No public Node-RED tests discovered.");
  process.exit(1);
}

const workers = capacity();
console.log(`Node-RED test workers: ${workers}`);
const start = Date.now();
try {
  await runPool(tests, workers, async test => {
    console.log(`\n[Node-RED public test] ${test}`);
    const child = spawn(process.execPath, [path.join(toolsDirectory, test)], {
      cwd: path.dirname(toolsDirectory),
      stdio: "inherit",
    });
    const [code, signal] = await once(child, "close");
    if (code !== 0) throw new Error(signal ? `signal ${signal}` : `exit ${code}`);
  });
} catch (error) {
  console.error(`\nNode-RED public test FAILED: ${error.message}`);
  process.exit(1);
}
console.log(`Node-RED test duration: ${Date.now() - start} ms`);
console.log(`\nNode-RED public test suite passed (${tests.length} files).`);
