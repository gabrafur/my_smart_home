# Zigbee coordinator recovery and backup

[Português (primary)](ZIGBEE_COORDINATOR_RECOVERY.md) · [English](ZIGBEE_COORDINATOR_RECOVERY.en.md)

The `recuperacao_zigbee` tab is the source of the recovery decisions. The native
adapter collects sanitized facts every 30 seconds and only runs fixed
Zigbee2MQTT backup, reconnect or restore requests. It does not control devices,
does not open pairing and does not install firmware.
The interval follows the canvas's 30-second read and keeps the facts well below
the 90-second limit. Each collection reads the recent Zigbee2MQTT logs through
Docker, so it does not run more often than it is read.

## Policy and data protection

The canvas evaluates the source every 30 seconds. It waits five minutes after
the service starts and confirms a failure in observations 60 seconds apart. A
service outage, total loss of the device registry or repeated `INVALID_PARAM`
errors can request recovery. The unavailability of a single device does not
restart the whole network.

Reconnecting keeps the current database. Restoring the database is only allowed
when every device has disappeared. The adapter validates the facts, network
identity, hashes and conditions again before running. There is a minimum
cooldown of 15 minutes and at most two recoveries in 24 hours. Host
maintenance, an unknown source, an incompatible configuration and an
interrupted operation block new effects. A consumed request is not repeated.

The backup uses the native API `bridge/request/backup` and requires a
correlated answer. Only a healthy observation, with recent real telemetry, lets
it be promoted. An empty database, an incomplete interview, lost devices and an
identity change do not replace the last good copy. PAN, extended identifier,
key, coordinator address, channel and members must be consistent.

Z-Stack may leave out of the native table a router without an individual key,
even while it keeps answering. In that case, the capture may keep only its
address and binding already present in the last bundle with a valid hash, as
long as it is still a router in the current database. The native identity and
all new counters stay mandatory; old individual keys, unknown devices and an
empty native table are not filled in. `preserved_membership_count` makes this
composition explicit in the facts and the bundle. This preserves the registry;
it does not prove every device is online.

After a channel migration, Z-Stack may record the correct active channel and
keep an old mask in the backup. The adapter aligns the mask only when the
backup's active channel already matches the configuration; it never changes
keys or identity to force a restore.

The private bundles live in `/var/lib/zigbee-coordinator-recovery`, with
restricted permissions, a hash and up to 32 versions. Evidence from before the
recovery is also kept. Node-RED gets only facts and receipts in
`/data/zigbee-recovery`; the files hold neither keys nor credentials.

A backup is renewed every 15 minutes while eligible. The button **PRODUÇÃO:
validar e salvar backup agora** (production: validate and save backup now) uses
the same validations and can bring the capture forward after maintenance or
pairing. An accepted request does not prove recovery: the return depends on
later real telemetry.

For `snapshot_not_healthy`, compare the sample used for the decision with
the host check at execution. The request can remain valid for 90 seconds
while `last_seen_age_s` crosses the 300-second telemetry limit. Also check
uptime, radio errors, network identity and device counts. Preserve the last
good copy and inspect its digest and membership separately. A bridge that
is online can still have a refused snapshot. Test the boundary with synthetic
timestamps and no device calls.

## Installation and verification

In the canonical residential checkout:

```sh
sudo sh scripts/install-zigbee-coordinator-recovery.sh
sudo node nodered/tools/install-zigbee-recovery-flow.mjs
sudo node nodered/tools/install-global-flow-observer.mjs
sudo node nodered/tools/apply-left-margin.mjs
```

The host needs Node.js, Docker and `js-yaml`. Publish the flows through the
versioned Node-RED API, keeping the revision and the nodes of other tabs. The
installer neither publishes flows nor arms a recovery on its own.

Targeted validation:

```sh
scripts/run-resource-safe.sh node --test scripts/zigbee-coordinator-recovery.test.mjs
scripts/run-resource-safe.sh node nodered/tools/test-zigbee-coordinator-recovery.mjs
npm --prefix nodered run flows:validate-observability
npm --prefix nodered run flows:validate-manual-tests
npm --prefix nodered run flows:validate-layout
```

On the canvas, use RESET and the numbered tests. They go through the
production decisions up to the final gate and end with `simulated:true`,
`dispatched:false`. Do not take the house network down to test. Check the
timer, the age of the facts, `last_good_available` and a `snapshotted` receipt
from a natural cycle.

## Firmware in the daily updates

The `atualizacoes_diarias` tab decides the update at 03:00, in the existing
window, or through that tab's manual production control. The SMLIGHT internal
updater must stay off. The generic `update.install` does not install
coordinator firmware; coordinators have their own visual path.

### On-demand request (05/12/2026)

The owner authorized Eva to request the coordinator update outside 03:00. The
request is the button `input_button.zigbee_coordenador_atualizar_firmware`
(package `homeassistant/packages/zigbee_coordinator_firmware.yaml`). On the
canvas, the group `daily_update_coordinator_request_group` accepts only a press
up to 120 s old, with 10 min between requests, and triggers the same inventory
(`source=coordinator_request`). The authorization
`coordinator_manual_authorization_v1` lasts 40 min and is consumed once per
entity. All the gates above still apply: without a newer stable release, the
request ends without effect. The group's `TESTE` injects go through `test_mode`
to the dry-run terminal.

The button only exists in Home Assistant after reloading the input buttons
(Developer tools → YAML → "Input buttons") or after the next HA restart; Eva's
token is not an administrator and does not reload YAML.

The `update.*` inventory identifies the SMLIGHT entities tied to the TCP
address configured in Zigbee2MQTT. A read-only native producer queries the
**release** channel through the `pysmlight` SDK installed in Home Assistant,
every 30 minutes. It publishes the core and Zigbee radio versions, without
installing anything. This prevents the development channel or a version
skipped in Home Assistant from hiding future stable versions. It does not
change the HA integration.

Each item of `firmware-inventory.json` keeps `state_class` restricted to
`pending`, `current` or `unavailable` (`pending` only when there is a stable
release newer than the installed one) and exposes `release_relation` with
`newer_stable_available`, `same`, `installed_ahead_of_release` or `unknown`,
so a firmware installed ahead of the stable channel is not labeled pending.

When the read fails, the previous file is kept (the canvas discards it by age)
and the timer journal records only a static code:
`ZIGBEE_FIRMWARE observation_failed reason=<code>`. The SMLIGHT catalog
answering with a page that is not JSON (for example the HTML 403 from
`updates.smlight.tech` seen on 03/12/2026) becomes `vendor_catalog_unreadable`;
a missing credential, `vendor_auth_unavailable`; the rest,
`vendor_observation_unavailable` or `unclassified`. None of these cases is a
coordinator failure.

The canvas compares versions: it requires a more recent stable release, does
not downgrade and rejects development/beta. The maximum age of the host facts
(300 seconds, limits 30–600) and of the inventory (40 minutes, limits 30–120)
lives in the visual parameters, keeping the last valid value. An eligible
intent goes into a private maintenance queue. The worker uses the same lock as
the daily maintenance; a maintenance already in progress neither loses the
request nor allows simultaneous updates.

Before any installation, the adapter confirms again the current version and the
manufacturer's latest release, the registered target, the reviewed restore
implementation and a real Zigbee answer, without changing the state of the
loads. It takes a new native backup, validates identity and members and saves a
copy with a hash. Only then does it stop Zigbee2MQTT and request the firmware
through the official SDK. The URL must be in the manufacturer's HTTPS firmware
directory; the Node-RED request accepts no URL, command or credentials.

After the version is confirmed, it restores the radio memory through the
reviewed runtime, independent of the application, recovers the protected
database, restarts only Zigbee2MQTT and requires a real answer from a device to
record success. The installer pins the immutable ID of the image with
herdsman 11.2.0 in
`/var/lib/zigbee-coordinator-recovery/restore-runtime.json` and keeps the local
tag `local/zigbee-restore-runtime:reviewed`. Application updates do not replace
that runtime. A missing image blocks the update before services are swapped;
firmware also checks the helper's capability before stopping the radio. The
container updater runs without privilege and does not read the root pin
(directory 0700): it checks the tag `local/zigbee-restore-runtime:reviewed`
through Docker and, without it, stops with
`reason=reviewed_restore_runtime_unavailable`. On 2026-12-02, reading the pin
directly failed with `EACCES` and left the stage as `unclassified`. A future
revision of the helper requires its own test; it does not automatically follow
a new application library.
The Zigbee counters are preserved/advanced; never copy an old backup directly
onto an active network.

Because the firmware is flashed directly through the SDK, Home Assistant does
not learn about it and only rereads the SMLIGHT versions in its own 24-hour
query. When the receipt carries `updated`, the node "Instalação confirmada → HA
relê o firmware" (installation confirmed → HA rereads the firmware) calls
`homeassistant.update_entity` on the entity, only once per request (persistent
state `coordinator_firmware_ha_refreshed`). `pending` or `failed` receipts
trigger nothing, and the TESTE only goes to the dry-run.

The SLZB is set to the **Release** firmware channel (OTA → `fw_ch=1`), not
"Release + Dev". The HA integration queries the channel chosen on the device;
with "Release + Dev" it offered test builds as an available update. The
device's own automatic radio update stays off: updates are done by the
protected maintenance above. The device panel requires a login; the worker uses
the credential kept by the HA SMLIGHT integration. Full configuration,
credentials and coverage diagnosis: [SLZB_COORDINATOR.en.md](SLZB_COORDINATOR.en.md).

The private journal records the intent before the firmware call. A lost answer
does not repeat the installation: the next cycle only observes the version. The
core firmware may take longer than a cycle's 3 minutes of observation; the
`pending` result (`install_outcome_unknown`) is then normal and the next cycle,
one minute later, usually confirms the version and the network. That is why the
canvas only alerts on a `pending` that stays without a later result for 15
minutes (on 28/11/2026 the notice came out at 03:05 and the conclusion at
03:07). A persistent uncertain result keeps the protection and raises an alert
in the global monitor. After a confirmed recovery, the alert is closed.
Integrity failures and restore limits require intervention; no unknown
condition authorizes a new flash.

The timers `zigbee-firmware-inventory` and `zigbee-firmware-maintenance` only
produce facts and run requests admitted by the canvas. They are not a second
installation schedule. The installer enables those timers and the recovery one,
but does not install firmware on its own.

Manual test: coordinator RESET → stable (dry-run) → beta, downgrade and no
window (blocked) → RESET → busy maintenance (intent in dry-run) → failure
(alert in dry-run). The tests use synthetic entities and test context; no
firmware or residential device is triggered. Also run:

```sh
scripts/run-resource-safe.sh node --test scripts/zigbee-firmware-maintenance.test.mjs scripts/lellki-startup-behavior.test.mjs
scripts/run-resource-safe.sh node nodered/tools/test-firmware-auto-update.mjs
```

## Physical limits and behavior after a power outage

Local backups do not protect against physical loss of the storage.
Incompatible firmware, a physical defect and devices that voluntarily left the
network may require intervention or new pairing. The mechanism does not promise
to restore these cases automatically and never opens the gate as a test.

The external converter `lellki-jz-zb-001-v201.mjs` is limited to the LELLKI
JZ-ZB-001 fingerprint, application 5 and firmware 2.0.1. That firmware rejects
the Tuya attribute used by the standard converter and exposes `startUpOnOff`
read-only. The property `power_outage_memory` shows the real value
(`off`/`on`), without a write command in the interface. The idempotent
confirmation of an already existing value does not write the attribute. Do not
generalize this behavior to other firmwares.
