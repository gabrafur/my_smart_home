# Storage audit — phase 2

[Português (primary)](storage-audit-phase-2.md) · [English](storage-audit-phase-2.en.md)

Second phase run on 2026-08-25 on the Raspberry Pi, branch `main`, from SHA
`4f55133cfbc4fe12a85bd85001cfed57a4574350`. The initial snapshot was collected
at 14:12:43 UTC before any changes. The repository was aligned with
`origin/main`, but held concurrent benchmark and frontend changes; they were
kept and excluded from this task.

This document holds no credentials, private IPs, backup content, environment
variables or private entity identifiers.

## Initial state and methodology

| Metric | Initial value |
| --- | ---: |
| Root filesystem, total | 62,477,467,648 B (58.18 GiB) |
| Root filesystem, used | 34,792,087,552 B (32.41 GiB), 59% |
| Root filesystem, available | 25,114,099,712 B (23.39 GiB) |
| Inodes used | 545,610 of 3,800,000 (14.36%) |
| Expected containers active | 9 of 9 |
| Deleted files still open, accessible scan | 0 B; 163 processes without inspection permission |

Three distinct measures were kept:

- logical size: `du -sb` or the size reported by the application;
- allocated space: `du -B1`, `stat` blocks or the allocation difference;
- net gain: `df -B1` pairs on the same filesystem.

Docker content sizes, shared layers and `df` deltas are not added together. The
application's global window started with 34,805,538,816 B used and ended, right
after the last Docker image, with 27,233,161,216 B used: a net gain of
7,572,377,600 B (7.05 GiB).

## The 4,096-byte divergence of phase 1

In the first phase, the Docker category windows added up to 4,314,742,784 B,
while the global window measured 4,314,738,688 B. The 4,096 B difference is one
ext4 block.

The original code collected `df -B1` before and after each category and took a
new collection before the next category. A runtime allocation between two
windows did not enter the category deltas, but did enter the global delta. There
was no mixing of `du`, logical size or GB rounding in that difference. The
individual file that got the block cannot be recovered retrospectively, but the
accounting cause is conclusive.

The script now:

- records the global net delta separately;
- publishes the per-category windows in an object of their own;
- always assigns 0 B to report-only categories;
- documents that independent windows do not form an exact total.

## Retired Cursor Server

Inventory before removal:

| Measure | Value |
| --- | ---: |
| Logical size | 1,302,721,242 B (1.21 GiB) |
| Allocated space | 1,368,195,072 B (1.27 GiB) |
| Files | 18,753 |
| Directories | 3,691 |
| Internal symlinks | 2 |
| Most recent modification | 2026-08-03 09:25:25 UTC |

The target resolved exactly to `/home/<user>/.cursor-server`, belonged to the
operational user, was on the root filesystem and was neither a symlink nor a
mount point. There was no associated executable, working directory, open
descriptor, process, systemd service, cron or PM2 process. The ancestor tree of
the current session pointed to VS Code Server, not Cursor.

The directory was removed depth-first with `find -P -xdev -depth -delete`,
without following symlinks. No other path containing `cursor` was changed. The
filesystem freed 1,368,190,976 B and 22,446 inodes during the window. The path
stays absent. That was a one-off action and there is no recurring deletion of
`.cursor-server` in the script.

## VS Code Server

The initial inventory measured 6,256,633,487 B logical and 6,376,259,584 B
allocated. These were kept:

- `110a328ea54b42367b803ec53ee0bf52ef26b419`, used by the current session;
- `a5b500951314efd502d07465bd138dfbd714a960`, referenced by another process
  and also kept as rollback.

Four isolated versions, without a process, open descriptor or ancestry, were
removed:

| Server commit | Logical | Allocated |
| --- | ---: | ---: |
| `c2d1b13fdc4a77628e5f3bb70173351c8f2fbad1` | 677,314,882 B | 687,718,400 B |
| `df53daabb18cd157bdb08c7f01c34df936cf12f4` | 677,303,658 B | 687,714,304 B |
| `e4c7e7b1d6d060162f4aa7f8225271b67ce1df75` | 654,680,948 B | 665,071,616 B |
| `6a44c352bd24569c417e530095901b649960f9f8` | 483,220,904 B | 493,322,240 B |

The matching launchers and CLI logs were also removed. The `vscode-versions`
window freed 2,588,340,224 B. Two extension versions listed by the `.obsolete`
file itself, with no open process, freed another 354,775,040 B. Active
extensions, settings and shared data were kept.

The `data/CachedExtensionVSIXs` cache held 11 downloads, 455,985,788 B logical.
Only those download packages were deleted; the installed extensions stayed. The
window freed 455,991,296 B.

The script's default profile now keeps every active version and at least the
two most recent versions, and removes only isolated `Stable-<commit>`
directories and cached VSIX packages. `--apply` is required, but there is no
prompt or additional authorization: that allows the periodic run already
installed.

## User caches

| Path | Application | Initial logical | Initial allocated | In use | Action |
| --- | --- | ---: | ---: | --- | --- |
| `~/.npm` | npm | 747,065,655 B | 859,832,320 B | not by the services | `npm cache verify`, `npm cache clean --force`, new verification |
| `~/.cache/pip` | pip | 16,638,993 B | 18,382,848 B | no | `python3 -m pip cache purge` |
| `~/.cache/puppeteer` | Puppeteer | 1,272,231,178 B | 1,274,875,904 B | no process in the snapshot | kept |
| `~/.cache/chromium-headless` | tool not confirmed | 40,007,296 B | 41,156,608 B | no process in the snapshot | report only |
| `~/.cache/typescript` | TypeScript | 15,199,563 B | 29,622,272 B | not proven | report only |

The official npm cache became empty and the window freed 397,529,088 B
allocated. The `_npx` directory, 375,127,174 B logical, was kept because it is
not part of the `npm cache clean` mechanism. pip removed 160 files and freed
17,051,648 B. No `node_modules`, virtual environment, `.npmrc` or global
installation was changed.

Puppeteer keeps revisions 131 and 148. Revision 131 matches the `puppeteer-core`
dependency of an installed extension; the origin of revision 148 was not
proven safely and it may support active/offline tools. Both stay report only.

## PM2 logs

PM2 keeps the daemon, but there was no active managed application. `dump.pm2`,
the dump backup, PID, sockets and configuration were kept. `logrotate` and
`pm2-logrotate` were not available, so no global npm dependency was introduced.

The script implements a safe, allowlisted `copytruncate` for `~/.pm2/pm2.log`
and `~/.pm2/logs/*.log`, with these configurable defaults:

- rotation on reaching 10,485,760 B (10 MiB);
- gzip compression;
- retention of seven files per log;
- preservation of the active file and of the restore structures.

The two large logs, 121,993,411 B and 88,038,979 B, were kept as compressed
files of 920,872 B and 4,347,243 B. The filesystem window freed 204,738,560 B. A
second run found no log above the limit.

## Tagged Docker images

Every image was related to containers and to the current Compose. Three images
had zero containers, no Compose reference, a reproducible public origin and were
not a rollback of a critical service:

| Image | Short ID | Reason | Net gain |
| --- | --- | --- | ---: |
| Mermaid CLI 11.12.0 | `bad64c9d9ad9` | documentation generation; available in the registry | 1,978,150,912 B |
| bpftrace `latest` | `ceeff3fb27b6` | amd64 diagnostics, unused on the arm64 host | 186,474,496 B |
| Watchtower 1.7.1 | `6dd50763bbd6` | legacy, absent from Compose | 21,549,056 B |

The removal used only the full IDs through Docker. There was no broad prune,
manual access to overlay/containerd or volume removal.

The local bridge images were kept as rollback, as were the bases referenced by
the Dockerfiles, small diagnostic bases and all nine runtime images. After the
action, Docker reported 15 images, nine active, 11.8 GB logical and 2.928 GB
reclaimable still subject to review.

## Home Assistant Recorder

The database was opened only with the SQLite URI `mode=ro`, a timeout and WAL
active. There was no `DELETE`, purge, `VACUUM`, schema change or change to
`purge_keep_days`. During the audit it measured about 1.20 GB, with 2,588,286
states, 1,022,019 attribute sets, 221,556 events and `freelist_count=0`.

In the seven days analyzed, the `sensor` domain produced 1,336,718 states,
`binary_sensor` 148,950 and `notify` 60,288. The recent full daily volume was
close to 220 thousand states and reached 259,487 on 2026-08-24.

| Sanitized entity or domain | States in 7 days | Approximate frequency | Impact | Recommendation |
| --- | ---: | ---: | --- | --- |
| Codex limits diagnostic 1 | 286,676 | 2.1 s | very high | raise the interval at the source or exclude from the recorder after a functional decision |
| Codex limits diagnostic 2 | 286,210 | 2.1 s | very high | same action |
| Codex exhaustion forecast | 262,437 | 2.3 s | very high | record only useful changes |
| Vehicle coordinator | 120,942 | 5.0 s | high | reduce the auxiliary sensor's frequency |
| Zigbee diagnostic, sensor | 60,544 | 10.0 s | high | keep the alert, reduce persistence/frequency |
| Zigbee diagnostic, binary | 60,544 | 10.0 s | high | record only transitions |
| Internet diagnostic, two sensors | ~20,223 each | 29.9 s | moderate | record only transitions |
| Raspberry health | 10,208 | 59.2 s | expected | keep or exclude redundant derived metrics |

The public configuration confirms `scan_interval: 2` in the Codex collector and
derived sensors that update along with it. The recommendation is to raise the
interval and/or exclude countdown diagnostics from the recorder, but that change
was not applied in this phase.

## Home Assistant backups

The seven files still have 3,309,324,288 B logical and 3,309,359,104 B
allocated:

- three compressed partial backups, from 2026-08-23 to 2026-08-25, with the
  recorder included according to the metadata;
- four database snapshots from before the migration, all from 2026-08-17.

There is no external mount nor evidence of a restorable copy outside the
Raspberry. Nothing was removed. The suggested retention, only after an external
copy and a canary restore, is three recent operational backups and one
historical milestone. The test must follow the project's backup/restore
contract, never use the Git checkout for private data.

## Automation, metrics and usage

The default profile stays dry-run. The real run asks no questions and requires
only `--apply`:

```bash
scripts/storage-maintenance.sh --dry-run
scripts/storage-maintenance.sh --apply
scripts/storage-maintenance.sh --dry-run --category all
```

The default `--apply` now includes npm/pip caches, obsolete VS Code versions,
the VSIX cache and PM2 rotation, besides the safe categories of the first phase.
Node-RED schedules this profile every six hours and creates a coalescing
request; the one-minute cron only consumes the request on the host with lowered
priority. Tagged Docker images, backups, the recorder, deleted open files,
stopped containers, Git and volumes stay report only.

The schema-1-compatible JSON was extended with sizes of VS Code, Cursor, npm,
allowlisted caches, PM2, Docker images, the recorder, backups and deleted open
files. It also records `phase2_last_maintenance_at`, the net delta and per
category deltas. The Home Assistant collector accepts only allowlisted fields
and categories; no backup name, private path or file content enters the
metrics.

## Result and open items

The individual action windows observed 7,572,791,296 B freed. The continuous
global delta was 7,572,377,600 B; the 413,696 B difference is normal filesystem
activity between the windows. The global delta, not the sum of the categories,
is the phase's operational total.

At 14:44:06 UTC the filesystem showed 27,234,074,624 B used (25.36 GiB),
32,672,112,640 B available (30.42 GiB), 46% usage and 467,566 inodes used
(12.30%). That snapshot already includes normal writes after the cleanup.

Open items:

- copy backups to an external destination, validate integrity and run a canary
  restore before any retention;
- decide functionally on reducing the noisy recorder sensors;
- review the 375 MB of `_npx` and the Puppeteer browsers without compromising
  offline use;
- keep the local rollback images while their rebuild is not formally proven;
- the scan of deleted open files is partial without `lsof`/privileges;
- run the broad public validation when the canonical lock is free.
