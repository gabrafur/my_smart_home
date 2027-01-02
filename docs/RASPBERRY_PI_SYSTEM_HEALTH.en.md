# Raspberry Pi - System Health

[Português (primary)](RASPBERRY_PI_SYSTEM_HEALTH.md) · [English](RASPBERRY_PI_SYSTEM_HEALTH.en.md)

## Environment identified

- Hardware: Raspberry Pi 5 Model B Rev 1.1
- Host operating system: Debian GNU/Linux 13 (trixie)
- Home Assistant installation: Home Assistant Core in Docker, image `ghcr.io/home-assistant/home-assistant`, with `network_mode: host`
- Configuration: `homeassistant/` in the checkout, loaded as `/config` in the container
- Supervisor: not identified; the current installation is not Home Assistant OS/Supervised
- MQTT: configured through Mosquitto and the MQTT integration already registered
- System Monitor/Glances: not found in `configuration.yaml`, packages or `core.config_entries`
- Health sensors existing before this change: there were no Raspberry Pi host sensors; there were only scripts to restart/shut down the Raspberry Pi

## Solution implemented

- Collector: `homeassistant/tools/raspberry_pi_health.py`
- Home Assistant package: `homeassistant/packages/raspberry_pi_system_health.yaml`
- Dashboard: **Servidor** tab of `homeassistant/dashboards/sistema.yaml` (dashboard `house-system`, administrators only); summary in the **Saúde** tab
- Dashboard registration: `homeassistant/configuration.yaml`
- Host mounts in the container: `docker-compose.yml`
- Emergency cooling: tab `resfriamento_raspberry_pi` in `nodered/flows.json`

The same dashboard also shows `sensor.revisao_semanal_da_documentacao`, fed by
the local, non-sensitive status of the `docs-review-scheduler` worker. The cron
and the manual button belong to the Node-RED tab `revisao_documental_semanal`;
the sensor's `entity_id`, attributes and history stay unchanged. The entity's
details are in the [weekly documentation review](REVISAO_DOCUMENTACAO_SEMANAL.md)
guide.

The collector runs every 60 seconds through `command_line` and delivers a single
JSON. The derived sensors use `template`, avoiding several separate shell calls.

## Storage Health and preventive maintenance

### End-to-end audit of 2026-08-25

The current audit, with measurements in bytes, ranking, Docker/containerd,
Recorder, backups, Git checkout, retention policy and manual open items, is in
[`operations/storage-audit.md`](operations/storage-audit.en.md). It replaces the
one-off values below as the current picture, but keeps the 2026-08-13 diagnosis
as history.

The second phase, including Cursor/VS Code, caches, PM2, tagged images and the
sanitized recorder ranking, is in
[`operations/storage-audit-phase-2.md`](operations/storage-audit-phase-2.en.md).

The host script now separates the categories `report`, `logs`, `journald`,
`apt-cache`, `temporary-files`, `docker-images`, `docker-build-cache`,
`docker-tagged-images`, `stopped-containers`, `git`, `project-artifacts`,
`pm2-logs`, `developer-tools`, `user-caches`, `npm-cache`, `python-cache`,
`vscode-versions`, `vscode-cache`, `deleted-open-files`,
`home-assistant-recorder` and `home-assistant-backups`. Dry-run is the default;
volumes, databases, context and persistent data have no removal path. Each
apply writes a non-sensitive JSON ignored by Git, consumed by the health
collector to expose Docker's logical size, known logs, checkout, development
tools, caches, PM2, recorder, backups, deleted open files, last run, result, net
delta and windows per category.

### Temporary files outside the repository

The existing Storage Health report measures allocated blocks on the system disk
in known temporary workspaces under `/var/tmp` and the publication cache.
Collection is bounded by time and entry count, skips symbolic links and mounts,
and publishes totals, coverage and observation time. A partial observation is
a lower bound. Root-only directories are outside the regular collection.

The Server dashboard and MCP `disk_space` use the same observation. The report
suggests a review when at least 500 MiB persist in the same candidates across
comparable readings at least 24 hours apart. For a critical storage alert,
Storage Health includes the review guidance in both the mobile and persistent
notifications. The observation expires after seven hours and supports a
targeted inspection. Any removal requires a separate decision.

### Files no system uses

`scripts/storage_unused_report.py` measures, at most once a day and read-only,
four groups: folders of finished work in `/home` (unchanged for 7 days), dated
installation leftovers in `/var/lib` (30 days), the npm download cache and the
trash. Folders used by a process or service are left out. It is called by
`scripts/storage-maintenance.sh`, which Node-RED already triggers; it is a
program because Node-RED cannot see the host's disk.

The result reaches `sensor.raspberry_pi_unused_files`, without folder names, and
the Disks tab adds what Docker holds unused (`custom:unused-files-card`,
“Unused, to review”). Nothing is deleted there: each removal is a separate
request, checked first. Installation leftovers may serve to undo a change.

### Diagnosis of 2026-08-13

The jump seen in the chart from about 36% to 51% was correlated with
development artifacts created between 8 and 13 August. The measurement before
the fix was:

| Component | Current/initial space | Growth evidence | Diagnosis | Action |
| --- | ---: | --- | --- | --- |
| Docker build cache | 5.033 GB; 2.159 GB reclaimable | 1.11 GB layers created 5 days ago and several 1.1 GB/287 MB layers created 2-3 days ago | main root cause: repeated builds of the local images without a cache limit | controlled `docker builder prune`; preventive routine with a minimum age of 24 h |
| Docker images | 11.53 GB; 1.384 GB initially reclaimable | untagged intermediate images, including a single 1.115 GB layer created 2 days ago | root cause factor: intermediate images left by the builds | `docker image prune` only for dangling; tagged images kept |
| Remote IDE tools in `/home/resident_primary` | 9.32 GB; VS Code Server 5.85 GB and Cursor Server 1.37 GB | new copies of servers/extensions on 7, 11 and 13 August | contributing factor outside the stack; old versions can pile up | diagnosis only; manual review so IDE sessions are not interrupted |
| Home Assistant | 319 MB | DB 111 MB + WAL ~4 MB; 3 daily backups totaling 141 MB | growth consistent with Recorder/backups, does not explain the jump | no deletion; keep Recorder at 30 days and follow it |
| Persistent Node-RED | 151 MB | 91.6 MB of npm cache, 53.4 MB of modules, 3.9 MB of backups | normal; flows/context showed no abnormal growth | allowlisted housekeeping for old backups and old npm logs |
| Zigbee2MQTT / Mosquitto | 573 KB / 418 KB persistent | Zigbee2MQTT emitted ~6.4 MB of stdout in 7 days; other logs below 50 KB | did not cause the jump | preventive Docker rotation; keep `info` |
| Journald | volatile; `/var/log` is a 50 MB tmpfs | the operational user has no permission to read the global journal | no evidence of persistent consumption; incomplete coverage | manual review with `sudo journalctl --disk-usage`; no automatic vacuum |

`docker system df -v` showed local volumes with only 44.73 MB and no reclaimable
byte. So no volume was removed. Containers wrote only 125.4 MB to their writable
layers and none showed a restart loop. The JSON logs had no rotation, but the
count of emitted bytes showed they were not the immediate cause.

An operational factor was also found: `scripts/docker-auto-update.mjs` failed
to parse the `matter_server` service when there were comments before the
`image` property. Since cleanup came after that step, a failure prevented the
housekeeping. The parser now delimits services by lines, and the safe
maintenance runs in `finally` even when pull, validation or recreate fail.

### Immediate remediation

Only official mechanisms that do not remove volumes or resources in use were
run:

```text
BEFORE
Filesystem: /dev/root on /
Used: 29,419,827,200 bytes (50%)
Free: 30,486,360,064 bytes

AFTER
Filesystem: /dev/root on /
Used: 26,145,202,176 bytes (44%)
Free: 33,760,985,088 bytes

SPACE RECOVERED: 3,274,625,024 bytes (3.05 GiB)
```

The total was 2.159 GB of build cache and 1.115 GB of dangling images.
Databases, backups, containers, tagged images, volumes and IDE caches were kept.

### Storage Health flow

The `Storage Health` tab in `nodered/flows.json` reuses
`sensor.raspberry_pi_storage_usage`, `sensor.raspberry_pi_storage_used` and
`sensor.raspberry_pi_storage_free`. It does not create copies of those entities.
Through MQTT discovery it publishes only new data:

- `sensor.raspberry_pi_raspberry_storage_status`;
- `sensor.raspberry_pi_raspberry_storage_growth_24h`;
- `sensor.raspberry_pi_raspberry_storage_growth_7d`;
- `sensor.raspberry_pi_storage_history_coverage`;
- `sensor.raspberry_pi_raspberry_storage_last_maintenance`;
- `sensor.raspberry_pi_raspberry_storage_last_reclaimed`.

`Storage Health Last Check` marks each valid evaluation, normally every 15
minutes. `Raspberry Storage Last Maintenance` and
`Raspberry Storage Last Reclaimed` change only after a real cleanup on the host,
scheduled every six hours or started by the dashboard/daily flow. The two
notions are not merged because a successful collection does not prove there was
a cleanup. The earlier IDs and topics are kept so history is not lost.

Since 10/12/2026 the occupancy history is bound to the system disk
(`sensor.raspberry_pi_system_disk`: media, device, model and capacity). The
`storage_health_disk_v1` record keeps the current disk, since when it has been
measuring and the previous disk. Samples are tagged with the disk; 24 h and 7
day growth, coverage and categories use only samples of the current disk, from
the swap on. The earlier history is kept until retention. So swapping the SD
card (62.5 GB) for the SSD (500 GB) no longer shows as a −52.8 point drop, and
going back to the SD or another disk with the same device name restarts the
measurement. The attributes `history_disk`, `history_since`,
`history_previous_disk`, `history_previous_until` and `history_reason`
(`disk_unidentified`, `insufficient_coverage_on_current_disk`) explain what the
trend covers. The maintenance states come from the authoritative attributes
`storage_maintenance_last_at` and `storage_maintenance_last_reclaimed_bytes` of
the host's metrics file. The flow republishes them on each read and after the
post-maintenance reevaluation; it does not use the partial result of Node-RED's
internal housekeeping.

The initial `raspberry_pi_` prefix is added by Home Assistant to the MQTT
entities' names because they belong to the `Raspberry Pi` device. The dashboard
uses the IDs actually registered, avoiding entity-not-found cards.

The limits live in the visual group `0. Política visual e MQTT discovery`:
normal below 70%, warning from 70% to 79.9%, high from 80% to 89.9% and critical
from 90%. Hysteresis is 3 percentage points. Repeated alerts use a shared
24-hour cooldown between capacity and trend; collection/maintenance failures use
6 hours, escalations alert immediately and going back to normal produces a
recovery notification.

The adjustable values have unit, limits and validation on the canvas:
thresholds of 1–100% in strict order, hysteresis of 0–20 pp, cooldowns of
24–48 h for capacity/trend reminders and 1–48 h in the other cases, growth of
1–50 pp/24 h and 1–80 pp/7 d, sampling of 1–120 min and retention of 2–30 days.
An invalid candidate does not replace the last policy. Raw classification,
hysteresis, recovery, escalation/reminder, trend and the self-care gate are
named decisions. The remaining JavaScript only calculates time windows/growth
and adapts MQTT attributes/topics; the allowlisted workers stay behind the
production/dry-run split.

API failures, missing/non-numeric states and metrics older than 300 seconds are
read failures. They do not change the last capacity severity, do not enter the
trend history, do not update the last valid evaluation and do not request
cleanup. The topic `smart_home/raspberry/storage/collection_status`, with its
own discovery, tells apart `ok`, `retrying` and `read_error`. The flow tries to
read again up to three times, 60 seconds apart; then it keeps the periodic
15-minute collection and alerts about the read, without claiming a disk defect.
A valid read invalidates old timers, clears pending read alerts and closes the
incident. High/critical usage is only classified with valid, recent metrics.
The settings accept a retry interval of 10–600 s, 1–5 new attempts and a maximum
age of 60–1,800 s, keeping the last valid policy.

### Service running versus last run

A service being up and a successful run are separate facts in the Sistema
dashboard. `binary_sensor.nodered_runtime` comes from the retained topic
`nodered/status` (birth/close/LWT), defined in
`homeassistant/packages/nodered_flow_health.yaml`, and says only whether the
Node-RED runtime is active.

The node `Montar contrato da execução` publishes the result of each attempt to
`sensor.raspberry_pi_storage_health_run`: `succeeded`, `retrying` or `failed`.
The state goes to `smart_home/raspberry/storage/run_state` **without retain**.
The attributes `last_attempt_at`, `last_success_at`, `consecutive_failures` and
`stale_after_min` are retained. Discovery sets `expire_after` from
`run_stale_after_min`, with a default of 35 min (two 15-min collections plus a
margin), accepting 20–240 min and never less than two samplings.

If the flow stops producing, Home Assistant itself marks the entity
`unavailable`, even with Node-RED running. No age threshold lives in the
dashboard. The Saúde tab shows `Storage Health sem resultado recente ou com
falha` (no recent result or failed) when the state is `failed` or
`unavailable`. Right after restarting HA, the state stays `unknown` until the
next collection and does not trigger that notice.
`sensor.raspberry_pi_storage_health_last_run` is still the retained timestamp of
the last valid read. In Rotinas, the Servidor tab shows the time of the last
attempt (`sensor.raspberry_pi_storage_health_last_attempt`) with the result's
color. An old error in Node-RED's diagnosis index must be read together with
that current result, and not as a current failure.

Reads made right after a joint restart of HA and Node-RED may fail with
`Entity could not be found in cache` while HA is still loading the entities. The
flow treats that as a read failure and retries in 60 s, and the global
observer's startup grace avoids a push. The error stays in the sanitized index
for up to 24 h, which is why the run result is kept separate.

Each condition has a single persistent notification in HA, with a stable ID
(`raspberry_storage_alert` for capacity/trend and `raspberry_storage_collection`
for a read failure): a new occurrence replaces the text, with the time, and
recovery only removes the notification, without leaving a "recovered" notice.
The history of each occurrence lives in `logbook.log`, associated with the
status sensor, with the Recorder's current 30-day retention. The cooldown is
only confirmed after the phone, persistent notification and Logbook
acceptances. Acceptance does not prove the phone was read. The persistent
notification and the history are distinct surfaces: dismissing the first does
not remove the Logbook record, subject to retention. Production/test split
before the three services.

For a manual replay: reset, run normality/growth and use the read failure
control four times. It only advances the synthetic clock; the retry intents end
in dry-run without a residential timer. Going back to the normal control
confirms recovery. Production context, MQTT, exec and notifications stay
isolated.

A compact sample is persisted every 15 minutes for at most eight days. It makes
it possible to calculate 24 h and 7 days without writing every minute. The
trend alert fires from +5 percentage points/24 h or +10 points/7 days, also with
a cooldown. Only samples within two hours of the desired window are accepted; an
old sample is not used as if it were 24 hours old.

The manual replays use `__test` keys only in memory and never write to the
production persistent history. Legacy entries without the explicit origin are
discarded. On start and once a day, Node-RED rebuilds the compact series with
real numeric states of `sensor.raspberry_pi_storage_usage` kept in the Recorder
and reevaluates the trends. Invalid, future or out-of-retention values are
rejected. The `Raspberry Storage History Coverage` sensor shows how many real
hours cover the series used in the calculation.

If the Recorder does not yet hold a sample close to 24 h or 7 d, the matching
window stays unavailable. Publishing zero or extrapolating over that interval
would be false data, so the MQTT availability stays `offline` until there is
enough coverage.

The flow also persists snapshots of the Docker, checkout, VS Code, Recorder,
operational TAR backups, manual database snapshots, npm cache and log
categories. The dashboard separates the two kinds of backup; manual snapshots
stay for review only and never enter automatic deletion. When it detects
accelerated growth or usage above the limit, it identifies the largest 24 h
change, automatically requests the allowlisted housekeeping, waits for the host
worker and measures again. The six-hour cooldown prevents repeated cleanups. The
manual test path uses `test_mode` up to the dry-run terminal and never calls
exec, MQTT or notifications.

While there are not enough samples yet, each trend sensor is **unavailable**
through its MQTT availability topic. The flow does not publish `unknown` on the
state topic: those sensors are numeric measurements and Home Assistant rejects
text as the value of a measurement. When the window gets a valid sample, the
flow publishes the number and marks the sensor available.

### Frequencies and observability

- light health check: 15 minutes, using states already collected by Home
  Assistant;
- Node-RED housekeeping and request for the host's safe maintenance: every six
  hours, at minute 23;
- deep inspection restricted to `/data`: Sunday at 03:43;
- host maintenance: at the end of the daily container update, including when an
  earlier step fails.

Each maintenance records start, end, mode, bytes before/after, bytes recovered
and candidates. Failures record the step and the code, stop the script and
produce an alert with a cooldown. The existing dashboard got status, inodes,
trends, last maintenance and space recovered.

The **Rodar** button next to Storage Health, in Rotinas, asks for confirmation
and triggers the native helper `input_button.storage_health_manual_run`.
Node-RED reacts to that helper's change, runs
`/opt/storage-health-maintenance.sh --apply` and creates a coalescing request in
the dedicated triggers volume, ignored by Git. In parallel, it refreshes the
reading of the existing sensors and the limits/trend evaluation. Node-RED still
has no access to the Docker socket.

Node-RED keeps the preventive schedule every six hours. The legacy/manual
requests and the health observation stay read-only. Only the marked branch of
the schedule requests the specific build cache cleanup. The existing cron is
transport: it consumes the markers and does not decide the time. The separate
cache marker is not restored for automatic repetition when a run ends
uncertain; the receipt must be reconciled first.

The dashboard uses the native responsive `sections` layout, with three columns
on desktop and one on the phone. The histories sit at the end of the page,
redistributed with the other system health groups.

The dashboard also shows the Recorder's allocated size, its percentage of the
filesystem and the bytes SQLite keeps in free pages, reclaimable by `repack`.
The percentage is still a numeric entity with `state_class: measurement`,
recorded by the Recorder and shown in the 30-day storage history. Purge and
repack belong to the canonical `recorder_retention` flow; the generic storage
routine only measures the database and never changes it. After the purge, the
flow only requests `repack` when the free pages represent at the same time at
least 256 MiB and 20% of the database. Below those limits it ends the cycle
without heavy compaction, avoiding I/O and unavailability without material gain;
the limits are visible and validated on the canvas itself.

The diagnosis separates totals from subsets. `Total lógico do Docker` is a
reference aggregate and must not be added to the image or cache rows. The
backups do not show a third total row: TAR and rollback snapshots are the two
parts. Untagged images are classified by the producer as eligible, protected by
a versioned reference or recent within the grace period; the dashboard does not
infer that policy. The reclaimable cache is the value reported by Docker and may
include shared layers that the prune correctly keeps.

### SAFE AUTO-MAINTENANCE

The internal helper `/opt/storage-health-maintenance.sh --apply` keeps call
compatibility, but keeps `cleanup_enabled=false`: it only measures. The host's
legacy request selects `--apply --category report`; it does not run the old
script's default categories. The Storage Health **Rodar** button, the webhooks
and the alerts do not start authorizing deletions.

Recurring cleanup has a separate, explicit path on the canvas:
`storage_daily_maintenance` → schedule gate → fixed command
`request-host-storage-maintenance.sh --daily-build-cache` → its own marker →
`docker-build-cache-maintenance.py --daily`. It gets no commands or paths from
messages. Node-RED still has no Docker socket and no sudo.

The host executor selects exclusively `regular` cache records that are
immutable, not shared and not used, corroborated by the Engine and by buildx. It
requires exact creation/last-use dates of at least 30 days; humanized, unknown
or inconsistent data is not enough. Limits: 32 records, 2 GB per batch and a
24-hour interval. On each operation it keeps the preview with IDs, sizes and
eligibility, revalidates under lock, records a durable intent before the effect
and checks the inventory afterwards. Deletion uses an anchored filter of the
exact IDs; never a generic `prune`, `--all`, images, containers or volumes.

There is no direct restore of removed cache. Rebuilding requires the original
sources and dependencies; an identical or offline rebuild is not promised. The
receipt separates logical bytes removed from the real filesystem change, which
may include other activity. An uncertain result blocks repetition and cannot be
bypassed with a new operation. A lock refusal before entering the executor
returns code 75 and keeps the same request for the next cycle. That case, proven
to have no dispatch, does not create a reconciliation block. Failures after
dispatch still have no repetition. The executor waits up to 25 seconds for the
maintenance lock, because the per-minute workers compete for that lock in the
same second.

The executor's exit codes form a contract with the worker:

| Code | Meaning | Effect on the request |
| --- | --- | --- |
| 0 | Done, no candidates or within the daily interval | Closed |
| 75 | Lock busy before any query | Same request on the next minute |
| 74 | Refusal proven to be before dispatch (inventory unavailable, resource pressure, expired plan) | Closed without repetition; the next schedule asks again |
| 1 | There is a dispatch intent or an uncertain result in the receipt | Marker kept until reconciliation |

The intent is written before the single allowed dispatch. So a readable receipt
outside the `dispatch_intent` and `uncertain` states proves nothing was left
pending. `--reconcile` reads only that receipt, without querying Docker or
repeating the request. The worker uses that read when it finds a
`build-cache-processing` marker: it releases the marker if nothing is pending
and keeps it, with exit 75 for the requester, if the receipt requires
reconciliation. That way the maintenance failure notice is reserved for the case
that really needs a person.

A cache record only enters the plan when every record that depends on it also
enters. The builder keeps a record while another lists it as a parent; selecting
it alone dispatched a removal that removed nothing.

Backups, snapshots, Recorder, credentials, installed tools and rollback images
stay out of that path. The MCP's npm quarantine policy stays separate, with its
own limits and confirmations. To revoke the new routine, remove the cache mark
from the scheduled inject and keep the receipts; also confirm there is no
marker/run already admitted in progress.

```bash
python3 scripts/docker-build-cache-maintenance.py --dry-run
```

The source being present or the tests passing does not prove installation or a
scheduled cycle. Check the canvas deploy, the marker transport and the
executor's receipt before declaring the full path working.

### MANUAL / REQUIRES REVIEW

These stay deliberately manual:

- removing any volume or container;
- `docker system prune -a`, `docker image prune -a` and any prune with volumes;
- removing tagged images kept for rollback;
- full removal of VS Code/Cursor and of extensions not marked as obsolete by VS
  Code itself;
- a one-off Recorder purge/repack and changing the retention policy; the
  automatic canonical cycle runs daily at 08:15, after the native backup's
  window and its retry margin, to avoid competing for the database lock;
- vacuum or a journald retention change;
- cleaning PM2 logs and npm/IDE caches outside the project's allowlists;
- any full `du` of `/`.

For troubleshooting, start with `df -h`, `df -i`, `docker system df -v`,
`docker ps -a`, the size of the logs returned by `docker inspect .LogPath`, and
Home Assistant's database and backups. With administrative privilege, add
`journalctl --disk-usage` and `du -x -d2 /var/lib/docker`. Never use manual
maintenance to mask growth without first identifying when and why it happened.

## Metrics monitored

- System packages (2026-12-30): `sensor.raspberry_host_packages` counts the pending apt updates from the markers DietPi itself writes; the host collector does not run apt. Without a marker the dashboard says “None marked”, because DietPi leaves no proof that it counted. It also carries the DietPi version, a pending restart and the time of the reading
- CPU temperature from `/sys`
- CPU usage from `/proc/stat`
- Load average 1m/5m/15m from `/proc/loadavg`
- CPU frequency from `/sys`, when available
- Total/used/available RAM from `/proc/meminfo`
- Total/used swap, when it exists
- Used/free storage on the `/config` volume (`statvfs`), which sits on the root
  filesystem and so follows the disk in use
- System disk (since 10/12/2026): the disk behind the `/config` mount in the
  container's `mountinfo`, resolved in `/host/sys/dev/block`. It publishes
  `system_disk_media` (`usb_ssd`, `usb_disk`, `sd_card`, `nvme_ssd`, `other`),
  `system_disk_device`, `system_disk_model` and, when it cannot identify it,
  `system_disk_status=unidentified` with `system_disk_reason`
  (`mountinfo_unreadable`, `config_mount_not_found`, `block_device_unresolved`).
  Entity `sensor.raspberry_pi_system_disk` (state = media code or
  `unidentified`; attributes `device`, `model`, `reason`, `collected_at`)
- Power negotiated by the firmware: `max_current` in
  `/host/sys/firmware/devicetree/base/chosen/power/` (negotiated limit in mA, not
  a measurement). `power_supply_status` is `full` (5000 mA, official 27 W
  supply), `limited` (below that: USB ports limited to 600 mA, the USB SSD must
  not be used) or `unknown` (`device_tree_power_unavailable`). Also
  `usb_over_current_detected` and `sd_overcurrent_detected`. Entities
  `sensor.raspberry_pi_power_supply_current` (mA) and
  `binary_sensor.raspberry_pi_power_supply_limited`
- System disk performance (since 10/12/2026), from the difference in
  `/proc/diskstats` between two collections of the same disk and the same boot:
  read and write rates, IOPS, average latency per completed operation and %
  busy (`sensor.raspberry_pi_system_disk_*`). `system_disk_io_status` is `ok`,
  `warming_up` (`first_sample`, `boot_or_disk_changed`, `counter_reset`,
  `sample_gap` above 300 s), `failed` (`diskstats_device_missing`) or
  `unsupported` (`device_unidentified`); outside `ok` the metrics are
  unavailable, never zero. On the USB SSD also the negotiated link speed
  (Mbit/s) and the SCSI counters `ioerr_cnt`/`iotmo_cnt`, which count every
  command refused by the device, including unsupported queries from diagnostic
  tools; on their own they do not indicate a media error
- PMIC and kernel events, read from `/run/raspberry-throttling/status.json`
  (root collector `raspberry-throttling-collect`, schema 2). PMIC:
  `input_voltage_v` (EXT5V), `pmic_temperature_c` (the PMIC's own sensor, not
  the CPU) and the currents and voltages of the internal rails.
  `pmic_rails_power_w` only exists when every rail has voltage and current from
  the same point and is the sum of the internal rails, not the input power
  (there is no input current). Kernel events since boot, filtered by the system
  disk and its USB port: USB resets, disconnections, I/O errors, timeouts and
  undervoltage, each with `*_last_seconds_ago`. Each section has a status `ok`,
  `missing`, `stale`, `failed` or `unsupported` with the reason. Memory pressure
  uses the one-minute metrics collector and has its own history. A kernel with
  `CONFIG_PSI_DEFAULT_DISABLED=y` may expose `/proc/pressure/memory` when started
  with `psi=1`. If the interface is missing, pressure measured by PSI stays
  unknown
- Recorder percentage (`sensor.raspberry_pi_recorder_storage_usage`): the
  database's logical size divided by the current size of the `/config`
  filesystem. Since 10/12/2026 the numerator is the live file
  `home-assistant_v2.db` (`numerator_source: live_database`); only without it
  does it come from a `current` maintenance snapshot (`snapshot`). The snapshot
  taken while still on the SD card is no longer used as the numerator.
  Attributes `snapshot_status` (`current`, `other_disk`, `stale` above 7 h,
  `missing`), `snapshot_reason` and `snapshot_at` describe the snapshot; without
  either source the percentage is unavailable
- Uptime and last boot from `/proc/uptime`
- Default network interface, link state, IP and RX/TX traffic
- `vcgencmd get_throttled`, when the runtime and the firmware device are
  available in the container

### SSD NVMe health (SMART)

Since 12/12/2026 the Sistema dashboard shows temperature, critical warning,
media errors and wear of the system SSD, read every 5 min by a read-only root
unit (`raspberry-ssd-smart`). Eva reads the same values through
`ha_states_read`. Producer, fields, dashboard and limitations:
[RASPBERRY_PI_SSD_HEALTH.en.md](RASPBERRY_PI_SSD_HEALTH.en.md).

### Fan connected to the board

The native one-minute collector reads the tachometer of the fan on the FAN
connector, the PWM and the kernel's thermal stage. The stage is compared with
the levels in the equipment's Device Tree. Home Assistant publishes RPM, PWM,
stage, sample time and the producer's classification. The hardware card in
Servidor shows those readings and the Saúde dashboard uses the same
classification to highlight open items. Eva gets the reading through the
`board_fan` component of `household_status_read` and can query the sensors
through `ha_states_read` and the retained numeric series through
`ha_history_read`.

Zero RPM with the stage and PWM at rest is expected. With a confirmed
ventilation request, the producer requires three consecutive samples in the
same boot, lasting at least 120 seconds, to confirm no rotation on demand. Gaps
or a reboot interrupt the series. After a confirmed failure, rest or a lost
reading keep the recovery pending until there is rotation measured on demand in
the same boot. The fan sample expires after 150 seconds. The collection keeps
the existing PWM and temperature controls.

## Severity

The limits were tuned for the Raspberry Pi 5:

- Temperature: warning `>= 75 °C for 5 min`; critical `>= 82 °C for 2 min`
- CPU: warning `>= 85% for 10 min`; critical `>= 95% for 15 min`
- Load 5m: warning `>= 1.2x cores for 10 min`; critical `>= 2x cores for 10 min`
- Memory: warning `>= 80% for 10 min`; critical `>= 90% for 5 min`
- Memory pressure: reuses from the [guardian](HOST_MEMORY_GUARDIAN.en.md) the
  reference of available RAM below **1,536 MiB and 20%**. The warning requires
  continuous low availability and PSI `some` of at least 0.01% (the smallest
  positive `avg60` reading) in eight of the last ten intervals, with at least
  ten valid minutes. The critical level applies the same rule to PSI `full`. It
  is an initial rule based on the presence of measurable waiting, without a
  severity threshold calibrated in percent. Compare seven days of PSI and
  paging, including backups, before proposing another threshold. Clearing
  requires 10 minutes of new samples without corroborated pressure. Gaps and a
  boot change invalidate the deltas and do not confirm clearing. A new OOM is
  separate evidence from the host observer. The historical identifiers
  `raspberry_pi_swap_warning` and `raspberry_pi_swap_critical` now use
  `rule_id: low_ram_sustained_psi_v1`.
- Swap occupancy: the percentage and the bytes stay as capacity information on
  the dashboard. `pswpin`/`pswpout` measure activity, and PSI measures waiting.
  With zram without a backing device, swap takes compressed RAM without writes
  to the SSD. The guardian and the system's retention recover only temporary
  files and sessions that pass the eligibility rules. The kernel frees the pages
  when the source files or processes free them.
- MCP Raspberry Projetos e Serviços: the host collector reads the states of the
  four fixed transport units (ChatGPT tunnel, Claude edge, local HTTP and local
  socket). Saúde shows the summary and, in Rede e backups, the reading and time
  of each route. Those states check the Raspberry's units. A functional test
  requires a request through the matching client. The collector's locked system
  account can read properties over the local bus within the existing
  confinement. Updating and rolling back the unit use the images checked in
  `scripts/host-throttling/install.py`.
- Bitwarden: the dashboard reuses the vault monitor's entity for the session
  and the broker, ChatGPT tunnel and Claude edge units. The reading does not log
  in or open the vault. Exposure to the MCP uses only the state, times, units
  and the count of rotation confirmation failures.
- Storage: warning `>= 70% for 5 min`; high `>= 80%` in Node-RED; critical
  `>= 90% for 2 min`
- Hardware: warning in the first hour after an undervoltage/throttling event
  appears (`throttling_event_recent`); after that the event stays only as
  history in the hex value until the next boot. Critical while the condition is
  active
- Power: warning if the supply negotiated less than 5000 mA for 2 min
  (`binary_sensor.raspberry_pi_power_supply_limited`; an `unknown` reading keeps
  the last confirmed state, never closes the incident) and warning if there was
  USB overcurrent since boot (`binary_sensor.raspberry_pi_usb_overcurrent`,
  sticky until the next boot, without recovery)
- System disk: critical if there was an I/O error, timeout or disconnection in
  the last hour, or two or more USB resets with the last one in the last hour
  (`binary_sensor.raspberry_pi_system_disk_errors`; when the kernel source is
  not `ok`, it keeps the last confirmed state)
- PMIC: warning `>= 85 °C for 5 min`
  (`binary_sensor.raspberry_pi_pmic_temperature_warning`)
- Data unavailable: without the raw collection `sensor.raspberry_pi_health`
  stays `critical` (nothing is being monitored), but the attribute
  `classification_reason` is `metrics_unavailable` instead of `thresholds`, so
  it is not confused with a hardware problem
- Partial data (since 10/12/2026): `normal` requires the disk sources
  (`system_disk_status` identified, `system_disk_io_status` ok), power supply
  (`power_supply_status` full or limited), PMIC, kernel and throttling read. With
  any missing and no limit exceeded, the state is `incomplete`,
  `classification_reason` is `partial_metrics` and `missing_sources` lists each
  source with its canonical status (for example
  `throttling:host_status_stale`). The list comes from the macro
  `custom_templates/raspberry_health.jinja`
- Expired or missing reading: the hardware, power, disk and PMIC alerts keep the
  last confirmed state while the source is not read (an open incident stays
  open; without an earlier state, they are unavailable). So the sequence
  `on → unavailable → on` does not repeat the notice, and
  `on → unavailable → off` does not become a recovery: recovery only comes from
  `on → off` with a fresh reading

All those sensors follow the same route as the other metrics: the automations
`raspberry_pi_health_problem_notification` and
`raspberry_pi_health_recovery_notification` (persistent notice with an ID per
entity and a push to both phones). On the Sistema dashboard, since 10/12/2026
the gauges have no local colors: the classification comes from the producer's
sensors and from `sensor.raspberry_pi_health` (storage: the Node-RED policy in
`sensor.raspberry_pi_raspberry_storage_status`). The dashboard shows
`classification_reason`, `missing_sources`, `throttling_status`, the origin of
the Recorder numerator and the reason for the trends' coverage
(`history_reason`); the regression lives in
`homeassistant/tests/test_system_disk_telemetry.py`.

Alerts fire on the transition to a problem and recoveries fire when things go
back to normal. That avoids spam while the condition stays active. On recovery,
Home Assistant removes the alert's persistent notification and creates no other:
the "recovered" notice goes only to the phones (owner's rule: resolved does not
stay in HA).

## Emergency cooling

Node-RED turns on `climate.ar_condicionado_escritorio` in cool mode, 16 °C and
high fan when `sensor.raspberry_pi_cpu_temperature` stays above 67 °C for 2
minutes, that is, before the 75 °C warning alert and the 82 °C critical, instead of waiting for the critical temperature. On startup,
temperature and ownership are reconciled both ways: a CPU still hot guarantees
the emergency control; if the helper is on and the CPU is already below 62 °C, a
new 10-minute normalization window starts. The range between 62 °C and 67 °C is
the hysteresis: it causes no commands, so the air conditioner does not keep
turning on and off around a single value.

Since 24/12/2026 there are two more starts, because the 2-minute window cannot see
a short peak. That day the firmware recorded a thermal limit at 10:29 UTC and no
CPU sensor sample went past 69 °C:

- **Firmware thermal limit:** `sensor.raspberry_pi_throttled_hex` shows an active
  limit or a new record. The temperature limit (bits 3 and 19) counts, and so does
  a frequency cap or throttling without undervoltage (bits 1, 2, 17 and 18).
  Undervoltage alone does not turn the air conditioner on.
- **Peak:** the CPU goes past 70 °C for 5 seconds.

Both use the same path: 16 °C (the unit's minimum), cool mode and high fan. Retries
continue even if the CPU has already cooled down, and the air conditioner stays on
for at least 10 minutes from the latest limit. The normal restoration rule applies after that. Firmware
records only clear when the Raspberry reboots. So a second peak in the same boot is
only noticed if the limit is active when it is sampled, once a minute, or if the CPU
goes past the temperature limits.
If the air conditioner is off the network, a thermal limit stays pending for 30
minutes, even across a Node-RED restart, with one attempt per minute. Without a CPU
reading, an air conditioner already running for the emergency stays on until the
reading returns.
A limit that arrives while the flow is running another operation waits 60 seconds and
tries again, up to five times.

The limits live in a single definition,
`nodered/tools/raspberry-pi-cooling-policy.mjs`, applied to the tab by
`npm --prefix nodered run flows:update-raspberry-cooling-thresholds` (nodes,
startup classifier and notification texts, without touching the layout). The
test `flows:test-raspberry-cooling` checks those limits against the Home
Assistant package's alerts: start below the warning, with at least 5 °C of
hysteresis. Until 24/12/2026 the start was 72 °C and the restoration 65 °C. The owner
asked for an earlier start: over the previous three days the mean was 59 °C, 99% of
the samples were at or below 65 °C, and 67 °C for 2 minutes would have started the
air conditioner twice; 72 °C, never. In the same period 93% of the samples were below
62 °C, and the longest wait for 10 minutes in a row below it was 144 minutes.

Before controlling the equipment, the flow checks the climate entity is
available and saves its mode, temperature and fan in
`input_text.raspberry_pi_emergency_cooling_previous_climate`. When the unit is off,
the saved set point is the last one kept by
`sensor.termostatos_ultima_temperatura_ajustada`. Only then does it turn on
`input_boolean.raspberry_pi_emergency_cooling`, and it sends the commands last. So any
failure or restart halfway leaves the helper on and goes through the same release.
With the helper off, the flow has not touched the air conditioner and ignores any
saved state.

When emergency control starts, the flow keeps the stable-ID notice in Home
Assistant's notification center and sends the same message only to the logical
role `resident_primary` through the mobile hub. In parallel, it calls the Alexa
hub with `voice_assistant_primary`. The hubs keep `queue: all` to wait for the
reconnection to Home Assistant without duplicating the cooling decision.

After 10 minutes below 62 °C, the earlier state is restored: if the air
conditioner was off, it goes back to off; if it was in use, HVAC mode,
temperature and fan mode are reapplied. The flow confirms the restored state
before releasing ownership. The snapshot lives in Home Assistant to survive a
Node-RED restart. Start or restore failures use at most three attempts, 60
seconds apart and preceded by a new temperature check. After that, the flow
creates a stable-ID persistent notification, keeps ownership and tries to release the
air conditioner again in every 10-minute window. If the unit answers and has already
left 16 °C but does not confirm some setting, the flow stops after three windows and
sends a notice.

**The flow never turns off an air conditioner that was already on.** At the end it
goes back to how it was before the trigger: mode, temperature and fan. If
someone turns it off during the emergency, it stays off (the flow cannot tell this from
a power loss of the unit). A new thermal limit still turns it on again. A unit that
was off gets its set point and fan back before being turned off. If there is no saved
state at the end, the air conditioner stays on at 23 °C with automatic fan, and the
recovery notification asks the owner to turn it off if it is not needed. That
notification goes by push to the main phone; the persistent emergency alert is
removed and no normalization notice stays in Home Assistant.

### Hot office: preventive cooling

The same tab also looks after the room, so the Raspberry does not work in a hot place.
One reading per minute of the air conditioner, the door and the emergency helper
decides everything:

- **Turns on** in cool mode at 23 °C when the temperature measured by the air
  conditioner itself stays above 28 °C for 10 minutes, with the door closed and the
  air conditioner off.
- **Gives it back** (previous set point, turned off) when the room stays below 26 °C
  for 10 minutes or the door stays open for 1 minute. Walking through the door does not
  turn it off. One hour without a temperature reading also gives it back.
- **Does not interfere** if the air conditioner is already on. If someone turns it off
  or changes the mode or temperature, the rule lets go and only applies again the next
  day, or after the room stays below 26 °C for 10 minutes. This includes someone turning
  off an air conditioner they had turned on. Changing only the fan does not count.
- **The CPU emergency has priority.** While it controls the air conditioner, this rule
  only watches. At the end the emergency restores the 23 °C and the rule decides again.
  Each one keeps its own previous state: the room's is in the persistent context
  `rpi_office_cooling_v1`. A room command sent less than 30 seconds ago makes the
  emergency wait 60 seconds, so it does not save a state that is about to change.

There is a 5-minute rest between a confirmed release and the next start. At most one
command leaves per reading: turning on and setting, or restoring the set point and turning
off, take consecutive readings, and the second only acts after reading the air
conditioner, the door and the emergency again. Each command is checked and repeated up to
three times, 2 minutes apart. The start is only repeated, and only sets the 23 °C, with the
door closed and a room reading of 26 °C or more. If the air conditioner does not confirm, the failure shows in the global
Node-RED monitor; the release is still requested every 10 minutes. If the air conditioner
loses its connection and comes back off during the start, the rule takes it as someone
turning it off and waits for the next day: in doubt, that person wins. Normal starts and
releases send no notice. A Node-RED pause longer than 3 minutes restarts the time count.

The limits live in `nodered/tools/office-cooling-policy.mjs`, applied by the same
`flows:update-raspberry-cooling-thresholds` command, and the scenarios run in
`flows:test-raspberry-cooling`.

### Following it on the dashboard

Since 11/12/2026 the Servidor tab of the Sistema dashboard has the "Ar de
emergência" block, right after Energia e refrigeração. The health package
watches the plan from outside, without touching the air conditioner:
`sensor.raspberry_pi_emergency_cooling_status` is `ready` (ready, CPU below the
trigger), `hot` (above the trigger, still within the 2-minute window),
`engaged` (the flow holds the air conditioner), `not_engaged` or `not_released`
(the CPU stayed beyond the window plus the margin of the three attempts and the
flow did not take over or did not give back the air conditioner) and `blocked`
(the air conditioner, the CPU reading, the ownership helper or Node-RED is
missing; the `reason` attribute says which). The `rule` attribute shows the rule
that applies now: the start one with the air conditioner free, the restore one
with it controlled. The margins come from
`binary_sensor.raspberry_pi_emergency_cooling_late_start` and
`..._late_release`.

Two records answer "should it have turned on?":
`sensor.raspberry_pi_emergency_cooling_last_peak` keeps the last time the CPU
went past the trigger and how long it stayed above (attribute `duration`);
`sensor.raspberry_pi_emergency_cooling_last_engaged`, the last engagement and
how long the air conditioner stayed controlled. They are trigger-based sensors,
survive a restart and started recording on 11/12/2026. A peak shorter than the
window does not engage the air conditioner by design: the one on 10/12/2026 at
23:04, right after a Home Assistant restart, stayed above for about a minute.

The limits of that observation live in `custom_templates/raspberry_health.jinja`
(`emergency_cooling_policy`); `flows:test-raspberry-cooling` fails if they
diverge from `raspberry-pi-cooling-policy.mjs`. The package only reads the air
conditioner's state; no Home Assistant action commands it. The tab has the
`automated_only` strategy, without a permanent test button, and the replay
`test-raspberry-pi-cooling-flow.mjs` runs on every publication.

Acceptance with the real air conditioner on 11/12/2026, at the owner's request:
a root operator briefly inserted a temporary inject with the reading 73.5 °C
(`start_source=teste_de_homologacao`) at the trigger's input. Then it removed it
and confirmed the runtime went back identical. Sequence (UTC):

- 16:33:52: simulated reading;
- 16:33:59: air conditioner on cool, 16 °C, high fan;
- 16:34:09: ownership on, push "Origem: teste_de_homologacao";
- 16:34:21: release by the startup reconciliation inject;
- 16:44:29: air conditioner back to the saved state (cool, 23 °C, auto);
- 16:44:39: ownership off, temperature normalized push.

"Último acionamento" (last engagement) recorded 16:34, with 10 minutes.

The release needed the reconciliation inject because of a detail of the state
node with `for` (node-red-contrib-home-assistant-websocket 0.80.3). After
firing, the node stays "active" and only starts counting again after seeing a
state outside the condition. It also does not start counting on deploy. With the
real CPU always below 65 °C (the limit then; now 62 °C), the 10-minute window did not restart on its own. In
real heating, the CPU goes above 65 °C, the node is rearmed and normalization
proceeds on its own. A future synthetic test must repeat that reconciliation
step.

## Known limitations

### `vcgencmd get_throttled`

The host has the binary `/usr/bin/vcgencmd`, but the Home Assistant container is
based on Alpine/musl, while the host binary depends on the glibc runtime, and
the firmware device `/dev/vcio` is not in the container. No `devices:` was added
to `docker-compose.yml`: it would give HA access to the firmware mailbox, and a
missing device may keep the container from starting.

Since 03/12/2026 the source is the passive host collector
`scripts/host-throttling/` (`raspberry-throttling-collect.timer`, every minute).
It runs `vcgencmd get_throttled` with a dynamic user, only with the `/dev/vcio`
device, without network, and writes the file `status.json` in
`.throttling-status/` of the Home Assistant directory
(`/config/.throttling-status/` in the container). `raspberry_pi_health.py` uses
the container's `vcgencmd` when it works and, otherwise, that file if it is up
to 5 minutes old; the attribute `throttling_source` says which (`vcgencmd`,
`host_collector`, or the reason: `host_status_missing`, `host_status_stale`,
`host_status_invalid`, `host_status_unreadable`). Without a valid source the
sensor stays `not_supported`. Since 10/12/2026 `throttling_status` is `ok` or
that reason, and without a valid reading every `*_now` and `*_occurred` bit is
null, never `false`: an unread condition is not a recovery. Installation:
`scripts/host-throttling/install.py` (Root operator, `rollback`).

Use `collected_at` on `sensor.raspberry_pi_throttled_hex` to determine the age
of the firmware sample. The timestamp on `sensor.raspberry_pi_metrics_raw`
tracks the cycle that reads CPU temperature. The projected sensor's
`last_updated` may stay fixed while the reading stays the same. An expired
firmware sample remains visible as `last_observed_hex` for diagnostics. Current
flags become unknown and health coverage is incomplete unless another rule
confirms an alert. A recent temperature can be evaluated against its own threshold.

For the [active firmware flags](https://www.raspberrypi.com/documentation/computers/os.html#get_throttled),
`0x8` indicates a thermal limit, `0x1` indicates undervoltage, and together
they indicate both conditions. `0x2` or `0x4` alone indicates limiting with
an undetermined cause. The critical notification records the cause,
hexadecimal flags, and time from the sample that triggered the alert.

The "occurred" bits (16 to 19) are sticky and only clear on reboot; the
`raspberrypi_hwmon` driver does not clear bit 19. Until 11/12/2026, a one-minute
spike at the soft temperature limit (`0x80000`) left
`binary_sensor.raspberry_pi_hardware_warning` in "Problem" for the rest of the
boot. Now `raspberry_pi_health.py` keeps in the state file the first time it sees
each bit in the current boot (`boot_id`) and publishes
`throttling_event_first_seen_at` and `throttling_event_recent`. Only a bit seen
for the first time in the last hour becomes a warning. A bit already on without a
record of the current boot (deploy in the middle of the boot or lost state) only
gets a date if the boot is less than an hour old; otherwise it stays with an
unknown time and counts only as history. Without a reading or without `boot_id`,
`throttling_event_recent` is null and the alert keeps the last state. The
recent-event notification describes the history, and its closure marks the
end of the one-hour warning window.

### Raspberry Pi offline

Home Assistant itself cannot send an alert if the whole Raspberry Pi goes down,
because it runs on the same host. This solution detects a restart when Home
Assistant comes back and monitors connectivity while it is running.

For a real Raspberry Pi unavailability alert, use an external monitor, for
example the router, Uptime Kuma, another Home Assistant or another host pinging
`IP_DO_HOST`.

#### External heartbeat (active)

There is an authenticated outbound heartbeat to Healthchecks
(`raspberry-host-heartbeat.timer`, one attempt per minute; sender and contract
in `scripts/raspberry-mcp/runtime-source/host-heartbeat/README.md`). HTTP 200
with `OK` proves only acceptance by the provider. The absence rule, recovery and
the independent notice channel live in the provider's account and are not
readable from here: checking them requires read access to the account,
authorized by the owner. On 10/12/2026 the local side was active (last run
successful) and that check was still pending. The proposal below stays as a
reference for a monitor on the local network.

#### Proposal for a monitor on the local network (not installed)

Before turning it on, agree with the owner on an always-on host independent of
the Raspberry, the reach of its network and a notification channel that does not
depend on the residential Home Assistant, Node-RED or MQTT. Reuse existing
infrastructure and accounts. Do not open administrative ports, create
credentials or sign up for a service without approval.

Initial proposal: observe every 60 seconds, with a 5-second timeout, and confirm
unavailability after three consecutive failures. Emit a single notice per
incident; confirm recovery with two successful observations and emit a single
return with the incident's duration. Persist the lifecycle in the monitor to
avoid duplicates after a restart. Scheduled maintenance must have an expiry. A
failure of the monitor/network itself is `unknown`, and does not prove the
Raspberry went off.

On a private network that is already reachable, use ICMP or a connection to a
previously authorized endpoint. From outside the network, prefer an
authenticated outbound heartbeat, without a new inbound port; installing the
sender also requires authorization. A missing heartbeat means the host **or the
network path** is unavailable; it does not tell a power outage apart from an
Internet failure. A monitor in the same place does not cover a power or Internet
outage of the whole house; record that limitation in the choice.

The independent channel must keep a limited queue/retry and mark an accepted
send separately from human receipt. Before turning it on, test with a clock and
synthetic events: transient failure, three failures, duplicate, recovery,
restart, maintenance, `unknown` and channel failure. Simulation must not send
real notifications. A delivery test and a real outage require separate
authorization. This proposal being here does not prove an active external
monitor.

### One severity and one reminder per incident

Capacity classification uses only the first applicable band, from the most
severe to the mildest. Usage above the high threshold cannot also produce a
warning branch. Capacity and trend share the last notification acceptance to
limit reminders to 24 hours; escalation and recovery stay immediate. Migrating
the earlier policy keeps persisted times and incidents, without resetting the
cooldown. Collection failures keep their own handling. Tests cover the switch's
real configuration and the JSONata expressions, plus repeated reads,
escalation, recovery and migration.
