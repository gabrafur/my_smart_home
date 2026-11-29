// fs.cpSync preserves file modes but, since Node.js 22, creates every
// destination directory with the default mode (0755 after the usual umask)
// instead of the source mode. Backup, restore and vendored-update code relies
// on 0700 directories, so copy with cpSync and then reapply each copied
// directory's mode (and, with preserveTimestamps, its times) from its source.
// scripts/offsite-backup.mjs keeps an equivalent local helper for its bundle.

import fs from "node:fs";
import path from "node:path";

function reapplyDirectoryModes(source, destination, preserveTimestamps) {
  const info = fs.lstatSync(source);
  if (!info.isDirectory() || !fs.existsSync(destination)) return;
  const target = fs.lstatSync(destination);
  if (!target.isDirectory()) return;
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (entry.isDirectory()) reapplyDirectoryModes(path.join(source, entry.name), path.join(destination, entry.name), preserveTimestamps);
  }
  if ((target.mode & 0o7777) !== (info.mode & 0o7777)) fs.chmodSync(destination, info.mode & 0o7777);
  if (preserveTimestamps) fs.utimesSync(destination, info.atime, info.mtime);
}

export function copyTreeSync(source, destination, options = {}) {
  fs.cpSync(source, destination, options);
  if (options.recursive) reapplyDirectoryModes(source, destination, options.preserveTimestamps === true);
}
