import test from "node:test";
import assert from "node:assert/strict";
import { capacity, runPool } from "./validation-workers.mjs";

test("parallel validation is exclusive to idle, well provisioned x64 WSL2", () => {
  const pc = { system: "linux", architecture: "x64", kernel: "6.6-microsoft-standard-WSL2",
    cpus: 20, free: 20 * 2 ** 30, load: 0, serial: false };
  assert.equal(capacity(pc), 4);
  assert.equal(capacity({ ...pc, cpus: 8 }), 2);
  for (const change of [{ architecture: "arm64" }, { kernel: "6-rpi-v8" }, { kernel: "linux-generic" },
    { cpus: 4 }, { free: 2 ** 30 }, { load: 11 }, { serial: true }])
    assert.equal(capacity({ ...pc, ...change }), 1);
});

test("serial and parallel discovery dispatch every file exactly once", async () => {
  await assert.rejects(runPool(["a"], 0, () => {}), /invalid worker count/);
  for (const width of [1, 2, 4]) {
    let live = 0, peak = 0;
    const files = Array.from({length: 17}, (_, i) => i);
    const done = [];
    await runPool(files, width, async file => {
      peak = Math.max(peak, ++live);
      await new Promise(resolve => setImmediate(resolve));
      done.push(file);
      live--;
    });
    assert.equal(peak, width);
    assert.deepEqual(done.sort((a, b) => a - b), files);
  }
});

test("a failed child stops new work without orphaning siblings", async () => {
  const finished = [];
  await assert.rejects(runPool(["a", "b", "c"], 2, async file => {
    if (file === "a") throw new Error("exit 1");
    await new Promise(resolve => setImmediate(resolve));
    finished.push(file);
  }), /a: exit 1/);
  assert.deepEqual(finished, ["b"]);
});
