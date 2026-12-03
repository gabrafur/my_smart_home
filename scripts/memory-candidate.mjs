#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkPublicMemory } from "./public-memory-check.mjs";
import { digest, reconcileRecord } from "./memory-evidence.mjs";

const MAX_BATCH = 64;

function memoryTarget(root, file, tracked) {
  if (typeof file !== "string" || !/^\.codex\/memories\/[a-z0-9-]+\/[a-z0-9-]+\.md$/.test(file) ||
      file.endsWith("/indice.md") || !tracked.includes(file)) throw new Error("target must be existing indexed public memory");
  const target = path.join(root, file);
  if (fs.realpathSync(target) !== path.resolve(target)) throw new Error("memory symlink rejected");
  return target;
}

// Validates every proposed note in one corpus check, so records whose shared
// evidence changed together can be revalidated together; writes all or none.
export function applyCandidates(root, candidates, { apply = false, trackedFiles } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0 || candidates.length > MAX_BATCH)
    throw new Error(`candidate batch must hold 1 to ${MAX_BATCH} candidates`);
  const ids = candidates.map((candidate) => candidate?.id);
  if (new Set(ids).size !== ids.length) throw new Error("duplicate candidate id in batch");
  const tracked = trackedFiles ?? execFileSync("git", ["ls-files", "-z"], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).split("\0").filter(Boolean);
  const files = new Map();
  for (const candidate of candidates) {
    const file = candidate?.file;
    if (!files.has(file)) {
      const target = memoryTarget(root, file, tracked);
      const original = fs.readFileSync(target, "utf8");
      files.set(file, { target, original, proposed: original });
    }
    const entry = files.get(file);
    if (digest(entry.original) !== candidate.expected_memory_sha256) throw new Error("memory changed; rebuild candidate against current content");
    entry.proposed = reconcileRecord(entry.proposed, candidate);
  }
  const overrides = new Map([...files].map(([file, entry]) => [file, entry.proposed]));
  const result = checkPublicMemory({ repoRoot: root, trackedFiles: tracked, contentsOverrides: overrides });
  if (result.errors.length) throw new Error(`candidate rejected: ${result.errors.join("; ")}`);
  const changed = [...files.values()].filter((entry) => entry.proposed !== entry.original);
  if (!changed.length) return { changed: false, applied: false };
  if (!apply) return { changed: true, applied: false };
  // Locks in a fixed order; every file is rechecked before any rename.
  changed.sort((a, b) => a.target.localeCompare(b.target));
  const held = [];
  const temporaries = [];
  try {
    for (const entry of changed) {
      const lock = `${entry.target}.memory-lock`;
      held.push({ descriptor: fs.openSync(lock, "wx", 0o600), lock });
    }
    for (const entry of changed) {
      if (fs.readFileSync(entry.target, "utf8") !== entry.original) throw new Error("memory changed during validation");
      const temporary = `${entry.target}.memory-lock.tmp`;
      const temporaryDescriptor = fs.openSync(temporary, "wx", fs.statSync(entry.target).mode & 0o777);
      temporaries.push(temporary);
      try { fs.writeFileSync(temporaryDescriptor, entry.proposed); fs.fsyncSync(temporaryDescriptor); }
      finally { fs.closeSync(temporaryDescriptor); }
    }
    for (const entry of changed)
      if (fs.readFileSync(entry.target, "utf8") !== entry.original) throw new Error("memory changed during write");
    for (const [index, entry] of changed.entries()) fs.renameSync(temporaries[index], entry.target);
  } finally {
    for (const temporary of temporaries) if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    for (const { descriptor, lock } of held) { fs.closeSync(descriptor); fs.unlinkSync(lock); }
  }
  return { changed: true, applied: true };
}

export function applyCandidate(root, candidate, options = {}) {
  return applyCandidates(root, [candidate], options);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== "--apply")) throw new Error("usage: memory-candidate.mjs [--apply] < sanitized-candidate.json (one object or an array)");
    let candidate;
    try { candidate = JSON.parse(fs.readFileSync(0, "utf8")); }
    catch { throw new Error("invalid candidate JSON"); }
    const batch = Array.isArray(candidate) ? candidate : [candidate];
    console.log(JSON.stringify(applyCandidates(path.resolve(import.meta.dirname, ".."), batch, { apply: args.includes("--apply") })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
