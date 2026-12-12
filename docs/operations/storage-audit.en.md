# Raspberry Pi storage audit

[Português (primary)](storage-audit.md) · [English](storage-audit.en.md)

Audit run on 2026-08-25 on the `DietPi` host, repository `/mnt/data/docker`,
branch `main`, from SHA `602922b3680b2566a027f9a661f098e2737c2ddc`. The remote
was recorded in sanitized form as `origin` on GitHub. The checkout was clean in
the initial snapshot. No credential, environment variable, private IP, secret
or backup content was included in this document.

## Initial state and method

The first snapshot in bytes, before any cleanup in this audit, was:

| Metric | Bytes | Readable unit |
| --- | ---: | ---: |
| Root filesystem, size | 62,477,467,648 | 58.18 GiB |
| Root filesystem, used | 39,091,097,600 | 36.41 GiB (66%) |
| Root filesystem, available to the user | 20,815,089,664 | 19.38 GiB |
| Inodes used | 710,079 of 3,800,000 | 18.69% |
| `/tmp`, on a separate tmpfs | 1,642,823,680 | 1.53 GiB |

`df -hT`, `df -i`, `findmnt`, `lsblk`, `du -x`, `find -xdev`,
`docker system df -v`, `docker builder du`, Docker inspections and read-only
SQLite queries were used. `/proc`, `/sys`, `/dev` and `/run` were not walked as
data filesystems. Since the operational user cannot read the daemon's private
directories, two ephemeral containers without network, without capabilities,
with a read-only filesystem and `ro` mounts measured `/var/lib/docker` and
`/var/lib/containerd`; they were removed automatically and no residential
service was restarted.

## Ranking and diagnosis

| Path or component | Current size | Likely reason for growth | Needed at runtime? | Can be recreated? | Proposed safe action | Recoverable space | Risk |
| --- | ---: | --- | --- | --- | --- | ---: | --- |
| Docker: images | 16,930,000,000 B (15.77 GiB), logical | Updates kept the previous HA image and tool/build images | Partly | Yes, by pull/build; the local rollback would be lost | Remove only an untagged, old image without a container or other reference | 2,948,000,000 B (2.75 GiB), daemon's exclusive estimate | low to medium |
| `/var/lib/containerd` | 18,751,598,592 B (17.46 GiB), measured | Physical store of the snapshotter used by the current Docker | Yes | Managed by the daemon | Never handle directly; use only Docker commands | included in the Docker actions | critical if manual |
| Docker: build cache | 1,866,000,000 B (1.74 GiB), 1,786,000,000 B reclaimable | Repeated builds of the local images | No | Yes | `docker builder prune --max-used-space`, with a configurable ceiling | up to 866,000,000 B (825.88 MiB) with a 1 GB ceiling | low |
| `/home/<user>/.vscode-server` | 6,375,444,480 B (5.94 GiB) | Six server versions, duplicate extensions and cached VSIX | Only current versions/sessions | Yes | Manual review outside a remote session; do not automate | several GiB, not safely quantified | medium |
| `homeassistant/` | 4,568,322,048 B (4.25 GiB) | Recorder and local backups | Yes, except proven redundant backups | Partly | Keep; review the recorder and the external copy | 0 B automatically | high |
| Local Home Assistant backups | 3,309,324,288 B (3.08 GiB), 7 files | 3 daily automatic backups and 4 pre-migration snapshots | Not at runtime | Not without an external copy | Report only until a restorable external backup is proven | 0 B authorized | high |
| `home-assistant_v2.db` | 1,191,411,712 B (1.11 GiB) + WAL | 2,577,067 states in about 28 days; 30-day retention and recent history/backfills | Yes | No | Official HA purge; no direct deletion/compaction | not estimated | critical |
| `/home/<user>/.cursor-server` | 1,368,195,072 B (1.27 GiB) | Two server versions and extensions | Only the active version | Yes | Manual review outside a session | not quantified | medium |
| `/home/<user>/.cache` | 1,364,627,456 B (1.27 GiB) | Two Chromium/Puppeteer and Python caches | Partly | In general | Cleanup by tool and confirmation of use | up to ~1 GiB, not authorized | medium |
| `/home/<user>/.npm` | 859,803,648 B (819.97 MiB) | Package cache | No | Yes | Manual `npm cache verify/clean` outside the project script | up to 859,803,648 B | low to medium |
| `/tmp` (tmpfs) | 1,642,823,680 B (1.53 GiB) | Accumulated APK analysis and test fixtures | No, except active processes | Yes | Automatic only for known test prefixes, current owner, age and no reference in `/proc` | frees RAM, not the root | low |
| Persistent Node-RED | 149,106,688 B (142.20 MiB) | 91,348,992 B of npm cache and 53,989,376 B of modules | Context/flows yes; cache no | Cache yes | Only npm logs and allowlisted flow backups by retention | small in the current state | low |
| PM2 logs outside the repository | 210,190,336 B (200.45 MiB) | Logs without rotation; two files add up to ~210 MB | No | Not if history is needed | Configure `pm2-logrotate` or logrotate after reviewing the bot | ~210 MB | medium |
| Docker: JSON logs | 6,255,054 B (5.97 MiB) | Normal container output | No | No | Keep the 10 MB × 3 rotation already applied | negligible now | low |
| Zigbee2MQTT logs | 2,768,896 B (2.64 MiB) | `log_level: info`, directories per run | No | No | Monitor; do not remove coordinator/database | small | low |
| `/var/log` | 98,304 B (96 KiB), tmpfs | Volatile DietPi policy | No | No | No action | negligible | low |
| `/.journal` | 268,435,456 B (256 MiB) | Root-only file not classifiable without privilege | Unknown | Unknown | Administrative review; do not remove | 0 B authorized | high |
| Checkout `.git` | 43,753,472 B (41.73 MiB) | 31.78 MiB of loose objects and 3.20 MiB in packs | Yes for Git | Clone again | Do not run GC: small gain and there are 2,048 unreachable objects to review | < 43,753,472 B | medium |

Docker's `system df` values are logical and may share layers. The containerd
store's `du` measures apparent allocation, but mounted snapshots may show up
again in `/var/lib/docker/rootfs`; these numbers must not be added up. The
difference explains why `du /var/lib/docker` alone does not describe this host.

### Result of the safe application

After validating syntax, tests, dry-run and Docker references, the run
`--apply --max-build-cache 1GB` removed only the previous untagged Home
Assistant image and reclaimable build cache records:

| Category | Before | After | Recovered on the filesystem |
| --- | ---: | ---: | ---: |
| Untagged HA image without references | 16.93 GB logical in images | 13.99 GB logical | 2,948,206,592 B (2.75 GiB) |
| Build cache | 1.866 GB logical | 414.9 MB logical | 1,366,536,192 B (1.27 GiB) |
| Run total | 39,095,754,752 B used | 34,781,016,064 B used | 4,314,738,688 B (4.02 GiB) |

The two per-category windows added up to 4,314,742,784 B, 4,096 B above the
global delta. The implementation review proved there was no mixing with `du`
nor unit rounding: all three values came from `df -B1`, but each category
collected its own before/after pair. A concurrent allocation of one 4,096 B ext4
block happened between those windows and entered the global delta without
belonging to the individual deltas. So 4,314,738,688 B is the run's net delta;
the per-category values are independent observations and must not be added up
as an exact total. The script now records the net delta separately and forces
report-only categories to 0 B recovered.

A second identical run found zero candidates, removed zero items and recovered
0 B. The final snapshot, after the controlled Home Assistant restart and normal
service activity, was at 34,782,593,024 B used (32.39 GiB), 25,123,594,240 B
available (23.39 GiB), 59% usage and 545,521 of 3,800,000 inodes used (14.36%).
The variation of 1,576,960 B after the cleanup is normal runtime writing, not a
maintenance regression.

Home Assistant was the only container restarted, after `check_config` passed.
It came back `healthy`, the HTTP endpoint answered, and Node-RED and Zigbee2MQTT
also answered inside their own containers. The two Node-RED error records
happened exactly during Home Assistant's planned unavailability window; no new
errors appeared after HA became healthy.

### Home Assistant, Node-RED and Zigbee2MQTT

The Recorder already uses `purge_keep_days: 30`. SQLite was opened with
`mode=ro`: `page_size=4096`, `page_count=290,934`, `freelist_count=0`, 2,577,067
rows in `states`, 220,180 in `events`, 50,681 in `statistics` and 390,964 in
`statistics_short_term`. There are no free pages that justify a repack, and a
concurrent repack would be unsafe. The database grew materially relative to the
2026-08-13 audit and requires a functional investigation of the high-frequency
entities before reducing retention.

The seven HA backups go from 2026-08-17 to 2026-08-25. Since no restorable
external copy was proven, all of them were kept. The pre-migration snapshots
are historical; the three recent TARs are operational. Only after validating an
external bundle and a canary restore does it make sense to keep, for example,
the last 3 operational ones and 1 historical milestone.

The persistent Node-RED context measures 155,648 B allocated (17 files and
77,629 B of content) and shows no relevant growth. Flows, credentials, context
and `node_modules` never enter the host cleanup. Zigbee2MQTT keeps
`configuration.yaml`, `database.db`, `state.json` and `coordinator_backup.json`;
none of these files is a candidate. Its logs are small and stay only monitored.

## Permanent policy

`scripts/storage-maintenance.sh` uses `set -Eeuo pipefail`, central error
handling, timestamps, `flock` without creating a file in dry-run, allowlists,
path/symlink validation, `find -xdev`, RAM/disk limits, categories and atomic
metrics. The default is still `--dry-run`.

Low-risk automatic categories:

- `report`;
- `logs`: only rotated logs in explicit directories and outside retention;
- `temporary-files`: only known fixture prefixes, current owner, old and with no
  active `cwd`, `root` or file descriptor in `/proc`;
- `docker-images`: only untagged, old images without references. The list of
  validated images in `homeassistant/custom_components/*/upstream.json` is
  historical provenance and does not count as a reference (03/12/2026: it held
  every old HA image and the card went past the 70% warning);
- `docker-build-cache`: configurable ceiling, without touching active
  images/containers;
- `project-artifacts`: only npm logs and flow backups in two allowlists.
- `pm2-logs`: `copytruncate`, compression and seven rotations for explicit logs
  that reach 10 MiB;
- `npm-cache` and `python-cache`: only the package managers' official
  mechanisms;
- `vscode-versions`: keeps every active version and the two most recent ones;
- `vscode-cache`: only already downloaded VSIX packages, never installed
  extensions.

Report-only categories: `stopped-containers`, `git`, `developer-tools`,
`user-caches`, `docker-tagged-images`, `deleted-open-files`,
`home-assistant-recorder` and `home-assistant-backups`. `journald` and
`apt-cache` only change anything when the category is chosen with `--apply`,
the additional option `--allow-privileged-cleanup` is present and the process
is already root; the script never uses `sudo`. Volumes, overlay/containerd,
databases and persistent data have no removal code.

Examples:

```bash
scripts/storage-maintenance.sh --dry-run
scripts/storage-maintenance.sh --dry-run --category all
scripts/storage-maintenance.sh --apply
scripts/storage-maintenance.sh --apply --category docker-build-cache --max-build-cache 1GB
scripts/storage-maintenance.sh --apply --category project-artifacts --project-retention-days 30
```

The limits can be passed as arguments or through the `STORAGE_MAINTENANCE_*`
variables declared at the top of the script. Apply atomically writes
homeassistant/storage-maintenance-status.json, ignored by Git, with
total/free/used bytes, percentage, inodes, logical Docker, known logs, checkout,
development tools, caches, PM2, recorder, backups, deleted files still open,
last run, result, net delta and per-category windows. The Home Assistant
collector reads only that allowlisted schema. Compose already applies
`json-file` with `max-size=10m` and `max-file=3` to the active containers.

## Lean checkout and content kept on GitHub

The current versioned content measures only about 7.3 MB; `docs/` is
1,789,448 B and `.git` 43,753,472 B. Besides, `docs/`, `.codex/`, scripts and
tools are used by the review scheduler and the ai-bridge. So an aggressive
sparse setup in the active checkout would save little and could break
automation. The audit did not enable it on the production host.

`bootstrap/configure-raspberry-checkout.sh` offers a conservative cone profile,
idempotent and dry-run by default. It excludes content used only by CI/demo
(`.github`, `demo`, `prompts`, `validation` and editor metadata), but keeps
every directory needed by the stack and the local automation. The script refuses
a dirty working tree and never removes ignored data, so databases, backups and
secrets stay on disk.

For a new Raspberry, the real gain in history comes from a partial clone:

```bash
git clone --filter=blob:none --no-checkout <remote> my_smart_home
cd my_smart_home
git sparse-checkout init --cone
bootstrap/configure-raspberry-checkout.sh --apply
git checkout main
```

Sparse checkout only takes tracked files out of the working tree. Enabling it in
a full clone does not remove blobs already in `.git`. A file created on the
Raspberry must exist locally at least until it is added and pushed; the
alternative is creating it on another machine or in GitHub Actions. After a
push, deleting it from the working tree does not purge the history. Git LFS is
not worth it for the current files (the largest blob is under 1 MB);
Releases/Actions are preferable if large artifacts show up. Replacing the active
clone would require validating partial clone, permissions, ignored files,
binds, rollback and temporary space; it was not justified by a `.git` of only
41.73 MiB.

Commit and push work normally in a sparse checkout for the materialized paths.
Changing a file outside the profile requires including it temporarily with
`git sparse-checkout add`. `git pull` updates the whole index, but materializes
only the profile.

## Restore and limitations

Before any aggressive retention, run `make backup-plan`, produce the private
bundle outside this checkout, run `make backup-verify BACKUP_DIR=...` and do a
canary restore following `docs/INSTALACAO_RESTAURACAO_SMART_HOME.md`. Do not
send databases, backups, `.env`, `.storage`, secrets, credential flows or
personal data to GitHub.

Manual open items:

- prove an external backup and restore before reducing the 3.08 GiB kept
  locally;
- apply the recorder frequency recommendation only after a functional decision
  based on the second phase;
- review the kept `_npx` and the Puppeteer browsers before any further cleanup;
- classify `/.journal` and measure journald with administrative privilege;
- review the tagged images without containers (tools and rollback) before any
  removal;
- do not run `git gc` while the gain stays negligible and without additional
  margin for a repack.

Later results and evidence are in
[`storage-audit-phase-2.en.md`](storage-audit-phase-2.en.md).
