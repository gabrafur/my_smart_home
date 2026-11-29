import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { copyTreeSync } from "./copy-tree.mjs";

const mode = (file) => fs.statSync(file).mode & 0o777;

test("copyTreeSync keeps directory and file modes of the source tree", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "copy-tree-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  fs.mkdirSync(path.join(source, "data", "nested"), { recursive: true });
  fs.writeFileSync(path.join(source, "data", "nested", "state.json"), "{}\n", { mode: 0o600 });
  fs.chmodSync(path.join(source, "data", "nested", "state.json"), 0o600);
  fs.chmodSync(path.join(source, "data", "nested"), 0o750);
  fs.chmodSync(path.join(source, "data"), 0o700);
  fs.chmodSync(source, 0o700);
  const past = new Date("2026-01-02T03:04:05Z");
  fs.utimesSync(path.join(source, "data"), past, past);

  const destination = path.join(root, "destination");
  copyTreeSync(source, destination, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });

  assert.equal(mode(destination), 0o700);
  assert.equal(mode(path.join(destination, "data")), 0o700);
  assert.equal(mode(path.join(destination, "data", "nested")), 0o750);
  assert.equal(mode(path.join(destination, "data", "nested", "state.json")), 0o600);
  assert.equal(fs.statSync(path.join(destination, "data")).mtimeMs, past.getTime());
});

test("copyTreeSync skips directories excluded by the filter", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "copy-tree-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  fs.mkdirSync(path.join(source, "__pycache__"), { recursive: true });
  fs.writeFileSync(path.join(source, "module.py"), "\n");
  const destination = path.join(root, "destination");
  copyTreeSync(source, destination, { recursive: true, filter: (candidate) => !candidate.includes("__pycache__") });
  assert.equal(fs.existsSync(path.join(destination, "__pycache__")), false);
  assert.equal(fs.existsSync(path.join(destination, "module.py")), true);
});
