# Containers, dependencies, and operations

[Português (primary)](CONTAINERS.md) · [English](CONTAINERS.en.md)

This is the current reference for `docker-compose.yml`. Compose is the source
of truth for exact digests and settings; this guide explains the rationale,
host requirements, and private files that cannot be inferred from YAML alone.

## Stack matrix

| Service | Source | Network/port | Persistence | Required private files |
| --- | --- | --- | --- | --- |
| `portainer` | digest-pinned image | `${HOST_LAN_IP}:9000` | `./portainer:/data` | full volume to restore user and state |
| `mosquitto` | digest-pinned image | `${HOST_LAN_IP}:1883` | `./mosquitto/{config,data,log}` | `config/password.txt` |
| `homeassistant` | digest-pinned image | host network, UI 8123 | `./homeassistant:/config`, read-only documentation status | `secrets.yaml`, `.storage/`, optional databases |
| `matter_server` | digest-pinned image | host network, WebSocket on `127.0.0.1:5580` | `./matter-server:/data` | full Matter fabric volume |
| `appdaemon` | digest-pinned image | host network, UI on `127.0.0.1:5050` only | runtime in `./appdaemon`, config in `./templates/appdaemon` | `.local-secrets/appdaemon-secrets.yaml` |
| `nodered` | digest-pinned image | `${HOST_LAN_IP}:1880` | `./nodered:/data`, documentation trigger | `flows_cred.json` after credentials are configured |
| `zigbee2mqtt` | digest-pinned image | `${HOST_LAN_IP}:8080` | `./zigbee2mqtt:/app/data` | `configuration.yaml`, database, coordinator backup |
| `ai-bridge` | local build | `127.0.0.1:8099` only | auth volumes and workspace | `.env` bridge token and optional OAuth token |
| `docs-review-scheduler` | worker using the same local bridge build | no published port | workspace, Codex auth, and `.local-state/docs-review` | narrow-scope SSH key and `known_hosts` outside Git |
| `kia-uvo-codex-merge` | worker using the same local bridge build | no published port | read-only checkout, Codex auth, and `.local-state/kia-uvo-merge` | narrow-scope SSH key and `known_hosts` outside Git |

Published ports use `HOST_LAN_IP`; when it is absent, they bind to loopback.
Home Assistant, AppDaemon, and Matter use host networking because they require
local discovery, D-Bus, or direct Home Assistant access.

The Zigbee2MQTT frontend may have no built-in authentication, depending on the
private `configuration.yaml`. A LAN bind is not a firewall: restrict ports
1880, 1883, 8080, and 9000 to a trusted LAN/VPN. AppDaemon, the Matter
WebSocket, and the bridge remain loopback-only.

`ai-bridge` has a 2 GiB limit (`mem_limit`), a 256 MiB reservation and
`oom_score_adj: 500`, so under memory pressure the kernel kills the bridge before
Home Assistant, Node-RED or MQTT. Without a limit it reached 3.7 GiB on an 8 GiB
host without swap. The bridge reads Codex usage limits through one persistent
`codex app-server`, recycled every 6 hours with a clean shutdown. Starting a
process every 30 seconds replayed about 160 MiB of SQLite WAL on each read and
kept the SD card busy.

## Images and versions

All external images, including the bridge base image, are pinned by digest.
Tags such as `stable` and `latest` are used only as channels checked by
`scripts/docker-auto-update.mjs`; containers are never recreated from a
mutable tag directly.

The bridge uses Node.js 22 Bookworm Slim, includes Git/SSH/GNU Make for the
documentation and Kia UVO merge workers, and pins the Claude Code and Codex CLI versions in its Dockerfile.
Debian packages still come from the official APT repository during builds, so
critical components are pinned but builds are not byte-for-byte APT snapshots.

### Matter status

The current service is Python Matter Server 8.1, temporarily retained to avoid
risking the existing fabric. Upstream is in maintenance mode and the successor
is matter.js-based. Home Assistant OS is the officially supported path;
self-managed containers require correct IPv6/mDNS networking and are used here
with that limitation understood.

Do not replace the image or delete `matter-server/` during a routine update.
Before migrating:

1. back up the Matter volume and Home Assistant;
2. confirm the target version's migration procedure;
3. test against a copy of the volume;
4. validate both Wi-Fi and Thread devices;
5. retain a Compose and volume rollback.

## Host dependencies

- Docker Engine 23+ and the Compose plugin;
- `/run/dbus` for Bluetooth;
- working IPv6 and mDNS for Matter/Thread;
- `/etc/localtime`, `/etc/os-release`, `/proc`, and `/sys` for Home Assistant
  and host metrics;
- `/usr/bin/vcgencmd` on Raspberry Pi. Remove that bind and disable dependent
  sensors on other hardware;
- `/var/run/docker.sock` for Portainer and the bridge. This socket grants
  Docker-administrative capability, so neither service should be public.

The socket GID differs between hosts. Set `DOCKER_GID` to:

```bash
stat -c '%g' /var/run/docker.sock
```

Compose adds that supplementary group to the bridge at runtime. The
documentation and Kia UVO merge workers do not receive the socket, clear every
supplementary group after a short bootstrap, and assume the non-root UID/GID
that owns the checkout. When
needed, it creates a local no-login identity so OpenSSH can resolve that UID.
No host-specific GID is baked into the image.

## Variables by service

Compose no longer uses a broad `env_file` inside containers. This prevents an
agent token from being copied into Node-RED when Node-RED does not need it.

| Variable | Consumer | Required |
| --- | --- | --- |
| `TZ` | all services | no; defaults to `America/Sao_Paulo` |
| `HOST_LAN_IP` | bridged ports | recommended; loopback if absent |
| `NODE_RED_ADMIN_*` | Node-RED | yes for a protected editor |
| `HOME_LAT/LON`, `GATE_LAT/LON` | arrival flow | no; safe fallback exists |
| `DOCKER_GID` | bridge | yes for Docker commands |
| `AI_BRIDGE_TOKEN` | bridge and HA integration | yes to use the endpoint |
| `CLAUDE_CODE_OAUTH_TOKEN` | Claude CLI | optional if auth volume is used |
| `HA_LONG_LIVED_TOKEN` | host update script | optional; prefer `.local-secrets/` |
| `WEEKLY_DOCS_REVIEW_*` | documentation worker | branch/timeout have defaults; SSH paths are required |
| `KIA_UVO_MERGE_*` | Kia UVO merge worker | timeout/push have defaults; reuses the documentation worker's restricted SSH paths |
| `REPO_UID`, `REPO_GID` | automation workers | yes; non-root checkout owner |

`ANTHROPIC_API_KEY` is explicitly blanked inside the bridge so the CLI cannot
accidentally choose API billing when OAuth is intended.

Conversation timeout is **900 seconds** in both the bridge and the Home
Assistant custom component. Compose fixes `BRIDGE_TIMEOUT_MS=900000` so an old
private `.env` value cannot restore the former five-minute window. Update both
sides together whenever this limit changes.

Requests sharing an `agent:conversation_id` are serialized, while unrelated
conversations remain parallel. The bridge persists a `pending` turn before
starting the CLI, kills the full process group on timeout, and handles a Codex
thread conflict with one retry in a fresh session. The private JSONL history
coalesces the pending and final records by turn ID.

## Service dependencies

```mermaid
flowchart TD
    MQ[mosquitto] --> Z2M[zigbee2mqtt]
    MQ --> HA[homeassistant]
    MAT[matter_server] --> HA
    MQ --> NR[nodered]
    HA --> NR
    HA --> AD[appdaemon]
    HA --> BR[ai-bridge / integration]
    NR -->|weekly/manual trigger| SCH[docs-review-scheduler worker]
    SCH --> GIT[Git remote]
    NR -->|Kia UVO conflict| KIA[kia-uvo-codex-merge worker]
    KIA -->|codex/kia-uvo-* branch| GIT
```

`depends_on` is not a health check. Home Assistant and Node-RED may need extra
time after `docker compose up -d`; inspect logs and integrations before calling
the deployment healthy.

Home Assistant uses two explicit, independent public DNS resolvers. This keeps
a recreation performed while the host `/etc/resolv.conf` is temporarily empty
from leaving every cloud integration unavailable. The container health check
validates both DNS and local port 8123; inspect `docker compose ps homeassistant`
and investigate any `unhealthy` state immediately.

## Build, pull, and startup

```bash
docker compose config --quiet
docker compose pull
docker compose build --pull ai-bridge
docker compose up -d
docker compose ps
```

The default `up -d` does not include `docs-review-scheduler` or
`kia-uvo-codex-merge`; both belong to the optional `automation` profile. Enable
them only after preparing credentials
as described in the [weekly review guide](WEEKLY_DOCUMENTATION_REVIEW.en.md).

The Kia UVO worker receives only a validated target version from Node-RED,
works in a disposable clone, limits changes to the component and upstream
metadata, and may publish only a unique `codex/kia-uvo-*` candidate branch. It
cannot change `main`, receives no Docker socket, and neither installs nor
restarts Home Assistant.
A host promotion worker revalidates that candidate and the official tag,
requires a clean up-to-date `main`, applies the integration with backup and
rollback, validates the entities and library, and only then creates the local
commit and pushes `main`. Failures before confirmation preserve the previous
version; Git failures after confirmation leave resumable state without
reinstalling the runtime. Once the `main` push is confirmed, the promoter
deletes the temporary candidate branch; a cleanup failure is retried without
reapplying the integration.

Home Assistant receives `.local-state/docs-review` read-only to expose the
routine's sensor. This operational status is regenerable, Git-ignored, and does
not belong in private backups.

The bridge build needs internet access for APT and npm. Pulling needs Docker Hub
and GHCR. On ARM64 and AMD64, manifest digests resolve the matching platform.

## Per-service validation

```bash
docker compose ps
docker compose logs --tail=100 mosquitto zigbee2mqtt
docker compose logs --tail=100 homeassistant matter_server
docker compose logs --tail=100 nodered appdaemon
docker compose logs --tail=100 portainer ai-bridge
```

- Home Assistant: `http://HOST_IP:8123` plus its in-container config check.
- Mosquitto: authenticated publish/subscribe on a test topic.
- Zigbee2MQTT: `zigbee2mqtt/bridge/state` reports `online`.
- Infrastructure monitoring: Zigbee availability is enabled and the Zigbee and
  Internet cycles are checked in Node-RED as described by the
  [dedicated guide](ZIGBEE_HEALTH_NOTIFICATIONS.en.md).
- Node-RED: editor authentication is required and flow tests pass.
- Matter: the HA integration connects to `ws://127.0.0.1:5580/ws`.
- AppDaemon: logs show no secret or app-loading errors.
- Portainer: onboarding or restored state is available only on LAN/VPN.
- Bridge: loopback `GET /health` and one authenticated test request.
- Documentation worker: logs confirm Node-RED-managed scheduling and `--check` verifies a clean tree, branch,
  and remote authentication; see the
  [weekly review guide](WEEKLY_DOCUMENTATION_REVIEW.en.md).

## Backup and restore

Git covers configuration, not runtime state. Privately and securely back up:

- `.env` and `.local-secrets/`;
- `homeassistant/secrets.yaml`, `.storage/`, selected databases and backups;
- `nodered/flows_cred.json` and authentication files;
- `mosquitto/config/password.txt` and persistent data;
- `zigbee2mqtt/configuration.yaml`, `database.db`, and
  `coordinator_backup.json`;
- `.local-secrets/appdaemon-secrets.yaml`;
- the `matter-server/` and `portainer/` directories.
- the documentation worker's dedicated SSH credential, stored outside the checkout.

Do not commit that backup, even encrypted, without an explicit key-management
and retention policy.

The public external-backup structure is in the disabled
`restore/offsite-backup-policy.example.json`. Each installation's active policy
belongs in the Git-ignored `.local-secrets/offsite-backup-policy.json` with mode
0600. Once configured and verified, it can be inspected with
`make offsite-backup-plan`, or measured without copying
data with `make offsite-backup-measure`. Home Assistant uses the official
OneDrive integration and its app folder. Other items use a dated
`private-state-v1` set inside a protected native Home Assistant backup, reusing
the same `Files.ReadWrite.AppFolder` scope; rclone remains an unconfigured
fallback only. On October 13, 2026, the protected upload of all 13 components,
download, checksums, and isolated file restore were verified. Restored services
were not started. The structural Home Assistant drill also validated the archive,
essential registries, and Recorder SQLite integrity. The persistent MQTT database
was limited to presence, checksum, and a consistent capture while the broker was
stopped because the image does not provide `mosquitto_db_dump`. Each in-use state
group keeps the manifest's stop window. See the
[restore contract](RESTORE_CONTRACT.en.md#onedrive-off-site-backup-preparation).

## Updates and rollback

```bash
node scripts/docker-auto-update.mjs daily --dry-run
sudo scripts/install-dietpi-daily-upgrade-helper.sh
scripts/install-daily-update-nodered-bridge.sh
scripts/install-storage-maintenance-cron.sh
scripts/install-git-backup-nodered-bridge.sh
```

The prepared `atualizacoes_diarias` tree receives the successful Git backup,
then requires a protected external-backup receipt for every component in the policy (13, or 14 with the
active Node-RED flows) before it runs
four independent serialized host subflows: `DietPi`, `Home Assistant Core`,
`other containers`, and `Codex CLI`. The first uses the root-owned helper for
apt and DietPi.
The second resolves only the stable Home Assistant image and recreates only
`homeassistant` when its digest changes. The third reconciles Portainer, MQTT,
Matter, AppDaemon, Node-RED, and Zigbee2MQTT, then runs safe storage maintenance.
It never reboots automatically. The other containers follow a successful Core and
also a Core refused by the compatibility gate (`unsupported_*`,
`compatibility_unconfirmed`, `compatibility_probe_timeout`), which runs before any
compose or service change; the failure alert is kept. Any other Core failure holds
them.

Before generating the copy, the worker queries `backup/info`, waits up to 180
seconds for `idle`, and only then sends exactly one `backup/generate`;
persistent startup, another active backup, a query failure, or an agent error
ends the stage with a specific diagnosis and keeps updates blocked.

A consistent capture stops seven services (about 28 seconds for containers to
return and 53 seconds for the last readiness probe in the observed run). The
chain runs at 01:00 in Node-RED's `TZ`, before the 03:00 jobs, Home Assistant's
automatic-backup window (roughly 04:45-05:45), and storage maintenance at 06:23.
The ten-minute limit and restoration priority remain. The retention registry
lives in private, writable `.local-secrets`, with a compatibility read of an
existing legacy registry.
The approved retention applies only to the Compose series created by this
routine and caps it at 90 copies or 90 days. Pruning runs only after a newly
verified external copy, preserves the newest one, and requires an exact match
against the private ID registry; earlier HA backups and other files are never
adopted. The active series is estimated at 38.4 GB, excluding the recycle bin.
Removal uses only the OneDrive recycle bin, never permanent deletion or bin
emptying; 30 days can temporarily add about 12.8 GB. At activation, both the
`deleted` quota and dry-run were zero, and no copy was removed. When space is
unavailable or any check differs, the stage fails while preserving copies and
blocking updates. `.daily-maintenance.lock` prevents backup/update concurrency.

The Codex CLI stage runs after the containers and before the repository npm
dependencies. Its host bridge resolves the published `@openai/codex` version,
accepts only a valid semver, installs that exact version into the personal
`.local` prefix, and verifies the resulting binary. If verification fails, it
attempts to restore the previous version. After a verified update, the stage
validates the owner of the App Server Unix socket, stops only that process,
starts the new version, and confirms that the listener returned. A private
marker keeps the restart pending for the next run if that handoff fails; runs
without a new version do not interrupt a healthy session. The `test_mode` path
traverses the same preparation, routing, and parser but reaches dry-run before
any registry lookup, package installation, or restart.

The same tab visually inventories every Home Assistant `update.*` entity on
startup and every 30 minutes by default. These scans are detection-only. A
daily run at 03:00, or the manual production button, creates an ephemeral
authorization that applies only to that inventory. A visual parameter validated
between 5 and 1,440 minutes feeds the native loop `delay`. Named switches route
Core, Alexa Media Player, Kia UVO/Hyundai Bluelink, other versioned HACS
integrations, physical firmware, and unknown sources to separate subflows.

The Alexa Media and Kia UVO updaters stop Home Assistant with a 120 s limit
(`scripts/home-assistant-planned-stop.mjs`); Docker's 10 s default killed it before
the recorder closed SQLite. After a confirmed update, the "Home Assistant iniciado"
notice states the restart reason and how long the stop took. The off-site backup,
image replacement and Zigbee firmware update also wait up to 120 s: Zigbee2MQTT
writes its radio backup while stopping (about 24 s, longer with silent modules).

Alexa and Bluelink always receive the exact version advertised by the Home
Assistant entity. Alexa resolves the official tag and commit, compares the
component byte for byte with the recorded base, permits only allowlisted or
upstream-absorbed local deltas, and preserves license and provenance before
installation. It then reapplies the validated staging tree, restarts only Home
Assistant, and verifies the version, entity registry, Recorder, and runtime
state; any failure restores the component and metadata. Bluelink uses safe
staging and overlay reconciliation. During an authorized window, both a clean
compatibility result and a conflict request the isolated Codex worker; the host
promotes only after backup, rollback coverage, native polling, and runtime
validation. Alexa and Bluelink workers share a lock so two versioned HACS
integrations are never changed concurrently.

Other versioned integrations remain `audit_only` and never receive a generic
`update.install`. Physical firmware automatically installs the latest version offered by its
integration in the configured channel. The 30-minute inventory uses the shared
40-minute freshness, in-progress and per-entity/version dedupe gates. The
installation command does not pin an old version. Enabling automatic updates
closes only the approval request; it does not prove installation. Failures
remain visible through the global observer. Unknown sources fail closed. Synthetic
tests follow the same gates and end in dry-run before the effect boundary.

The hidden `docker-auto-update.mjs ha-updates` mode was retired. The bridge
installer removes legacy direct schedules and keeps only one-minute coalescing
workers for DietPi, Core, other containers, Codex CLI, Alexa, Bluelink analysis,
and promotion.
Node-RED tracks the Codex candidate and the safe promotion separately:
`candidate ready` never means completed; only `completed` confirms both the
Home Assistant runtime and `main`. The host exposes only this sanitized
lifecycle to Node-RED, without internal failure detail.

Node-RED receives neither `sudo`, the checkout, nor the Docker socket. The
installed `/usr/local/sbin` helper belongs to `root`, and its sudoers rule
allows only that exact command. `scripts/docker-auto-update.mjs` remains a
bounded host adapter with separate `home-assistant-core` and `containers`
entrypoints; `daily` remains a compatible diagnostic and rollback path. Changed
digests are recorded by a final Git backup.
If validation before recreation fails, the adapter restores only the Compose
candidate it wrote, preserving concurrent edits. On retry it also compares
actual image IDs: a digest already present in the file does not prove that the
container was updated. Validation and updater npm installations use `umask 022`
only for public packages so the different host and container users can read
them; the caller's private mask is preserved outside that installation.

### Daily chain incident history

Dated records that explain the current behavior described above:

- 2026-10-14, first scheduled run: the consistent capture restarted Home
  Assistant and Backup Manager was still `blocked` when the worker requested
  generation 15 seconds later. No copy was created, retention did not run, and
  updates stayed blocked. Origin of the wait for `idle`.
- 2026-10-14: the chain moved to 01:00 in Node-RED's `TZ`.
- 2026-10-15, first automatic cycle: Git succeeded with no changes, but the
  off-site stage failed at its final retention-registry write because
  `.local-state` is root-owned. The remote copy had passed its checks; no final
  receipt, pruning, or updates followed. Origin of the `.local-secrets` registry.
- 2026-11-09 to 2026-11-17: an iCloud gate on Core blocked every other update.
  Origin of the rule that lets the other containers proceed when the
  compatibility gate refuses Core.

### Readiness and recovery after recreation

The adapter waits for every recreated service before the final Git backup.
Mosquitto requires an authenticated CONNACK from the Node-RED container without
publishing; Node-RED requires HTTP 200 on its internal login endpoint and a
current-run `Started flows` marker; Zigbee2MQTT requires current-run startup and
a read-only `bridge/state=online` subscription. Other services need a Docker
healthcheck. A missing probe is blocked before recreation.

Before `compose up`, the adapter writes a private recovery record containing the
previous/candidate Compose and image identities. Failure or interruption keeps
that record, blocks later reconciliation, skips Git backup and image cleanup,
and never automatically downgrades a possibly migrated volume. Recovery requires
human review and a compatible consistent snapshot; the record itself is not a
volume backup.
Failures in `apt`, `dietpi-update`, the bridge, or container reconciliation
raise `node.error` with a sanitized stage and are delivered to
`resident_primary` through `observabilidade_global`, using the same six-hour
deduplication as other flows.

Node-RED schedules preventive storage maintenance every six hours and creates a
coalesced host request. The cron installer keeps only the one-minute bridge
that consumes this request at reduced priority; there is no second preventive
schedule directly in crontab.

The weekly documentation review follows the same least-privilege principle:
the `revisao_documental_semanal` tab owns the cron and reacts to the dashboard
`input_button`, but receives only an allowlisted helper and trigger volume. The
separate worker retains the checkout, Codex, SSH, validation, and push.

Before applying manual cleanup, read the
[storage audit](operations/storage-audit.md) and run
`scripts/storage-maintenance.sh --dry-run`. Running without arguments never
cleans: `--apply` is mandatory, volumes and persistent data have no removal
action, and higher-risk categories remain report-only.
`--apply` does not prompt interactively and includes the recurring npm, pip,
VSIX, obsolete VS Code server, and PM2 log allowlists. Every active VS Code
version and at least the two newest versions are always preserved.

The cron installer adds an idempotent managed block that processes requests
from the Storage Health **Run** dashboard button once per minute with reduced
CPU and I/O priority. Home Assistant and Node-RED do not receive the Docker
socket.

The script discovers its repository path and no longer depends on
`/mnt/data/docker`. After the daily backup orchestrated by Node-RED, it resolves
digests, validates Compose and Node-RED, and only then recreates services; when
digests change, a final backup records them. Database, fabric, or protocol
migrations still require upstream release-note review and an external backup.

For rollback, restore both Compose and compatible volumes. Reverting only an
image digest may fail after an application migrates its database.

## Verified official references

- [Docker Engine on Debian](https://docs.docker.com/engine/install/debian/)
- [Docker Compose plugin on Linux](https://docs.docker.com/compose/install/linux/)
- [Home Assistant Container on Raspberry Pi](https://www.home-assistant.io/installation/raspberrypi-other/)
- [Home Assistant Matter integration](https://www.home-assistant.io/integrations/matter/)
- [Python Matter Server in Docker](https://github.com/matter-js/python-matter-server/blob/main/docs/docker.md)
- [Zigbee2MQTT configuration](https://www.zigbee2mqtt.io/guide/configuration/)
- [Zigbee2MQTT device availability](https://www.zigbee2mqtt.io/guide/configuration/device-availability.html)
- [Codex Scheduled tasks](https://learn.chatgpt.com/docs/automations)
