import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { applyCandidate, applyCandidates } from "./memory-candidate.mjs";
import { digest, records } from "./memory-evidence.mjs";
import { checkPublicMemory } from "./public-memory-check.mjs";

import { fixture, target, source } from "./test-support/memory-fixture.mjs";

test("candidate validates before writing, persists, deduplicates and is read by a new process", (t) => {
  const f = fixture(t);
  const before = f.read();
  assert.deepEqual(applyCandidate(f.root, f.candidate(), f), { changed: true, applied: false });
  assert.equal(f.read(), before);
  assert.deepEqual(applyCandidate(f.root, f.candidate(), { ...f, apply: true }), { changed: true, applied: true });
  const persisted = f.read();
  assert.equal(records(persisted).filter((r) => r.metadata.id === "synthetic-adapter").length, 1);
  assert.equal(records(persisted).filter((r) => r.metadata.id === "synthetic-adapter-pt-br").length, 1);
  assert.deepEqual(applyCandidate(f.root, { ...f.candidate(), last_verified: "2026-09-22" }, { ...f, apply: true }), { changed: false, applied: false });
  assert.equal(f.read(), persisted);
  const observed = execFileSync(process.execPath, ["--input-type=module", "-e", "import fs from 'node:fs';process.stdout.write(fs.readFileSync(process.argv[1],'utf8'))", path.join(f.root, target)], { encoding: "utf8" });
  assert.match(observed, /synthetic adapter is blue/);
});

test("changed code invalidates evidence and a verified replacement updates the same record", (t) => {
  const f = fixture(t);
  applyCandidate(f.root, f.candidate(), { ...f, apply: true });
  fs.writeFileSync(path.join(f.root, source), 'export const adapter = "green";\n');
  const audit = checkPublicMemory({ repoRoot: f.root, trackedFiles: f.trackedFiles });
  assert.ok(audit.errors.some((e) => e.includes("evidence_changed")));
  applyCandidate(f.root, {
    ...f.candidate(), body: "The synthetic adapter is green.",
    translations: { "pt-BR": { title: "Adaptador sintético", body: "O adaptador sintético é verde." } },
  }, { ...f, apply: true });
  assert.doesNotMatch(f.read(), /synthetic adapter is blue/);
  assert.equal(records(f.read()).filter((r) => r.metadata.id === "synthetic-adapter").length, 1);
});

test("both translations share provenance and are updated as one note", (t) => {
  const f = fixture(t);
  const before = f.read();
  assert.throws(() => applyCandidate(f.root, { ...f.candidate(), translations: {} }, { ...f, apply: true }),
    /requires translations.pt-BR/);
  assert.equal(f.read(), before);
  applyCandidate(f.root, f.candidate(), { ...f, apply: true });
  const candidate = f.candidate();
  candidate.last_verified = "2026-09-22";
  candidate.translations["pt-BR"].body = "O adaptador sintético apresenta a cor azul.";
  applyCandidate(f.root, candidate, { ...f, apply: true });
  const [en, pt] = records(f.read()).filter((r) => r.metadata.id.startsWith("synthetic-adapter"));
  assert.equal(en.metadata.last_verified, candidate.last_verified);
  assert.deepEqual(pt.metadata, { ...en.metadata, id: "synthetic-adapter-pt-br" });
  assert.match(pt.body, /apresenta a cor azul/);

  for (const [replacement, error] of [
    ["", /missing Portuguese memory record/],
    [pt.raw.replace(candidate.last_verified, "2026-09-23"), /bilingual memory record metadata differ/],
  ]) {
    const contentsOverrides = new Map([[target, f.read().replace(pt.raw, replacement)]]);
    const result = checkPublicMemory({ repoRoot: f.root, trackedFiles: f.trackedFiles, contentsOverrides });
    assert.ok(result.errors.some((message) => error.test(message)));
  }
});

test("privacy, poisoning and obsolete evidence are rejected without persistence", (t) => {
  const f = fixture(t);
  const original = f.read();
  for (const change of [
    { body: "password=" + "synthetic-secret-value" },
    { body: "sk-" + "A".repeat(36) },
    { kind: "HYPOTHESIS" },
    { evidence: [{ file: source, sha256: "0".repeat(64) }] },
    { evidence: [{ file: ".agent-history/turns.jsonl", sha256: "0".repeat(64) }] },
    { file: "../outside.md" },
    { body: "<!-- nested record -->" },
  ]) {
    assert.throws(() => applyCandidate(f.root, { ...f.candidate(), ...change }, { ...f, apply: true }));
    assert.equal(f.read(), original);
  }
});

test("accidentally tracked private state is never accepted as evidence", (t) => {
  const f = fixture(t);
  f.trackedFiles.push(".local-state/private.json");
  const original = f.read();
  assert.throws(() => applyCandidate(f.root, {
    ...f.candidate(), evidence: [{ file: ".local-state/private.json", sha256: "0".repeat(64) }],
  }, { ...f, apply: true }), /private runtime|tracked public source/);
  assert.equal(f.read(), original);
});

test("stale candidate and concurrent writer preserve existing work", (t) => {
  const f = fixture(t);
  const old = f.candidate();
  fs.appendFileSync(path.join(f.root, target), "\nUser work.\n");
  assert.throws(() => applyCandidate(f.root, old, { ...f, apply: true }), /memory changed/);
  const current = f.read();
  fs.writeFileSync(path.join(f.root, target + ".memory-lock"), "busy");
  assert.throws(() => applyCandidate(f.root, f.candidate(), { ...f, apply: true }), /EEXIST/);
  assert.equal(f.read(), current);
});

test("duplicate ids and symlink evidence fail closed", (t) => {
  const f = fixture(t);
  applyCandidate(f.root, f.candidate(), { ...f, apply: true });
  const record = records(f.read()).find((r) => r.metadata.id === "synthetic-adapter");
  fs.appendFileSync(path.join(f.root, target), `\n${record.raw}\n`);
  assert.ok(checkPublicMemory({ repoRoot: f.root, trackedFiles: f.trackedFiles }).errors.some((e) => /duplicate memory id/.test(e)));
  fs.writeFileSync(path.join(f.root, target), f.read().slice(0, -record.raw.length - 2));
  fs.renameSync(path.join(f.root, source), path.join(f.root, source + ".real"));
  fs.symlinkSync(path.join(f.root, source + ".real"), path.join(f.root, source));
  assert.throws(() => applyCandidate(f.root, f.candidate(), { ...f, apply: true }), /symlink rejected/);
});

const second = ".codex/memories/integracoes/integracoes-e-operacao.md";
const secondCandidate = (f) => ({
  ...f.candidate(), file: second, id: "synthetic-adapter-two", title: "Synthetic adapter two",
  expected_memory_sha256: digest(fs.readFileSync(path.join(f.root, second))),
  body: "The second synthetic note also reads the adapter.",
});
const readSecond = (f) => fs.readFileSync(path.join(f.root, second), "utf8");

test("records sharing changed evidence are revalidated together in one batch", (t) => {
  const f = fixture(t);
  applyCandidates(f.root, [f.candidate(), secondCandidate(f)], { ...f, apply: true });
  fs.writeFileSync(path.join(f.root, source), 'export const adapter = "green";\n');
  // One at a time, each candidate is refused because the other is still stale.
  assert.throws(() => applyCandidate(f.root, f.candidate(), { ...f, apply: true }), /evidence_changed/);
  assert.throws(() => applyCandidate(f.root, secondCandidate(f), { ...f, apply: true }), /evidence_changed/);
  const batch = [{
    ...f.candidate(), body: "The synthetic adapter is green.",
    translations: { "pt-BR": { title: "Adaptador sintético", body: "O adaptador sintético é verde." } },
  }, secondCandidate(f)];
  assert.deepEqual(applyCandidates(f.root, batch, f), { changed: true, applied: false });
  assert.deepEqual(applyCandidates(f.root, batch, { ...f, apply: true }), { changed: true, applied: true });
  assert.match(f.read(), /synthetic adapter is green/);
  assert.equal(records(readSecond(f)).find((r) => r.metadata.id === "synthetic-adapter-two").metadata.evidence[0].sha256,
    digest(fs.readFileSync(path.join(f.root, source))));
  assert.deepEqual(checkPublicMemory({ repoRoot: f.root, trackedFiles: f.trackedFiles }).errors, []);
});

test("two records in the same file are reconciled from one expected digest", (t) => {
  const f = fixture(t);
  const third = { ...f.candidate(), id: "synthetic-adapter-three", title: "Synthetic adapter three" };
  assert.deepEqual(applyCandidates(f.root, [f.candidate(), third], { ...f, apply: true }), { changed: true, applied: true });
  assert.deepEqual(records(f.read()).map((r) => r.metadata.id).filter((id) => id.startsWith("synthetic")).sort(),
    ["synthetic-adapter", "synthetic-adapter-pt-br", "synthetic-adapter-three", "synthetic-adapter-three-pt-br"]);
});

test("a rejected or stale batch writes nothing in any file", (t) => {
  const f = fixture(t);
  const before = [f.read(), readSecond(f)];
  assert.throws(() => applyCandidates(f.root, [f.candidate(), { ...secondCandidate(f), body: "password=" + "synthetic-secret-value" }],
    { ...f, apply: true }));
  assert.throws(() => applyCandidates(f.root, [f.candidate(), { ...secondCandidate(f), id: "synthetic-adapter" }],
    { ...f, apply: true }), /duplicate candidate id/);
  assert.throws(() => applyCandidates(f.root, [], { ...f, apply: true }), /1 to 64/);
  const batch = [f.candidate(), secondCandidate(f)];
  fs.appendFileSync(path.join(f.root, second), "\nUser work.\n");
  assert.throws(() => applyCandidates(f.root, batch, { ...f, apply: true }), /memory changed/);
  assert.equal(f.read(), before[0]);
  const current = readSecond(f);
  fs.writeFileSync(path.join(f.root, second + ".memory-lock"), "busy");
  assert.throws(() => applyCandidates(f.root, [f.candidate(), secondCandidate(f)], { ...f, apply: true }), /EEXIST/);
  assert.equal(f.read(), before[0]);
  assert.equal(readSecond(f), current);
  assert.equal(fs.existsSync(path.join(f.root, target + ".memory-lock")), false);
});
