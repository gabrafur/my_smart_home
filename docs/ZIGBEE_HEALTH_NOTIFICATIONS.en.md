# Infrastructure monitoring in Node-RED

[Português (primary)](ZIGBEE_HEALTH_NOTIFICATIONS.md) ·
[English](ZIGBEE_HEALTH_NOTIFICATIONS.en.md)

The `monitoramento_zigbee`, `monitoramento_tuya`, and
`monitoramento_internet` flows in `nodered/flows.json` are the source of
availability decisions. Home Assistant exposes retained MQTT-discovery
entities and runs notification services; it no longer detects, confirms, or
closes these incidents. The former
`homeassistant/packages/zigbee_health_notifications.yaml` package was removed.

## Shared architecture and notifications

After restart, remote-access failure counting requires a fresh report received
by this runtime; each `checked_at` contributes at most once. Persisted context
and evaluations triggered by other events are not new probes. Zigbee recovery
copies its JSON state without relying on a global `structuredClone`, which is
unavailable in the Node-RED Function sandbox. Startup replays execute function
bodies in an isolated sandbox to reproduce this boundary.

The three tabs read left to right: trigger, collection, state/confirmation,
failure/recovery, notification, and retained MQTT publication. Each monitor
fans out visibly to the independent
[canonical notification hubs](NODERED_NOTIFICATION_HUBS.en.md): mobile through
two independent calls with one explicit logical recipient each, Alexa with its logical target, and Home
Assistant persistent notification. No private phone or Echo entity ID is
stored in the business flow. Recovery only dismisses the prior failure alert
through the persistent hub: a resolved condition leaves nothing in Home
Assistant, and the recovery notice reaches the phones only. Home Assistant calls use the connector's
`all` queue during short HA restarts. That connector queue does not retain a
mobile push merely because the WAN is down.

The monitor envelope is adapted to each hub contract. The hubs only validate,
route, and deliver; state, retry, and deduplication remain in the calling
monitor.

### Mobile push during a WAN outage

Node-RED can still call Home Assistant over the LAN, and the independent
persistent-notification branch creates the local alert. If a phone has an active
Home Assistant Companion Local Push/WebSocket connection on the LAN, local
delivery can work without WAN. Otherwise Mobile App delivery requires the
external push service and internet access. Home Assistant waits briefly for a
local acknowledgement before remote fallback; a failed remote request is logged
but is not kept in a durable queue for retry when WAN returns.

Recovery is a new notification. A down push that failed inside Home Assistant
is not later resent, so normally only recovery reaches the remote channel. If an
external provider had already accepted the down message, or the phone delays its
display, user-visible ordering still cannot be guaranteed. The Mobile App
contract provides no display acknowledgement or ordering control, so this is a
documented limitation rather than a custom retry mechanism.

## Internet monitor

Every 30 seconds one locked cycle pings three literal IP addresses in parallel:

- `1.1.1.1` (Cloudflare);
- `8.8.8.8` (Google);
- `9.9.9.9` (Quad9).

At least two replies are required, so DNS and one failed provider do not cause
an outage. Fixed `/bin/ping` arguments, a three-second timeout, and a volatile
execution lock limit concurrency to three processes and prevent overlapping
cycles.

The addresses were checked against the official
[Cloudflare 1.1.1.1](https://developers.cloudflare.com/1.1.1.1/),
[Google Public DNS](https://developers.google.com/speed/public-dns/), and
[Quad9](https://docs.quad9.net/services/) documentation.

The states are `online`, `checking`, `offline`, and `recovering`. Three failed
cycles confirm an outage; two successful cycles confirm recovery. A failure
during recovery returns to offline without another alert. With the current
cadence, confirmation takes about 60–90 seconds and recovery 30–60 seconds.
Checks continue every 30 seconds while offline. One incident produces one down
and one recovery notification, and recovery includes the approximate duration.

MQTT discovery exposes `binary_sensor.internet_connection` and
`sensor.internet_connection_state`, including counters, responding targets,
last valid ping, last outage, last recovery, and outage duration as attributes.

## Zigbee monitor

Bridge health comes directly from `zigbee2mqtt/bridge/state` plus MQTT broker
connection status. After a 180-second runtime startup grace: 30 seconds offline
confirms failure and 60 seconds continuously online confirms recovery.
Planned host maintenance (`maintenance_active` in `zigbee-recovery/facts.json`,
read every 15 s, trusted for 120 s) holds a new outage for up to 30 minutes
(`maintenance_hold_max_s`): a bridge that returns inside the window produces no
alert and no recovery notice. A
retained online value at startup establishes a baseline without a recovery
alert. States are exposed through `binary_sensor.zigbee_network` and
`sensor.zigbee_network_state`.

An unresolved network incident updates the same persistent alert and repeats
mobile push and Echo voice delivery every 24 hours. Recovery stops reminders.

Retained `zigbee2mqtt/.../availability` messages cover components, including
friendly names containing `/`. An offline value confirmed for 30 seconds opens one persisted incident;
duplicates are ignored. Recovery requires 60 seconds continuously online.
The bridge must also be stable, and retained online at startup stays silent.

Outage alerts and reminders carry a 24-hour diagnosis. A mains module announces
itself (`device_announce` on `zigbee2mqtt/bridge/event`) when it reboots; one that
only lost radio contact returns without announcing. `sinal` means two or more
returns and no reboot (powered, weak mesh); `energia` means only rebooted returns;
`misto` and `indefinido` mean the evidence cannot separate the causes. It is a
hint, not physical proof, and changes no incident or recovery. The
`unstable_components` attribute of `binary_sensor.zigbee_network` lists
`name:outages:returns_without_reboot`.

A periodic tick repeats the same component alert every 24 hours while it stays
offline, even when no new MQTT availability message arrives. Recovery cancels
the reminder schedule.

Notification identifiers combine a readable slug with a stable hash of the
complete friendly name. Hierarchical names remain readable and distinct names
that normalize to the same slug cannot overwrite each other's alerts.

### Sanitized target identification in MCP

`ha_notifications` keeps the original message withheld and exposes a separate
`zigbee_target`. Extraction requires a complete reviewed title/body pair and
the exact producer key computed from the original subject. The reader checks
that key again for allowed names and binds the result to `object_id` and
`revision`; titles, nearby timestamps and other incidents are not joins.

The field includes `source`, `observed_at`, `age_seconds`, `collection_error`,
`friendly_name` and `display_name`. Only a closed functional vocabulary may
appear as a friendly name. Other subjects receive an alias derived from the
notice/revision, with a null friendly name; it is not a cross-notice hardware
identifier. Addresses, long identifiers, credentials, arbitrary text, Unicode
controls and instructions remain withheld. An `address` redaction is not proof
of an actual address: the conservative rule can also match a colon-separated
clock.

Missing subjects, placeholders, legacy snapshots and removed notices remain
unknown. Failed collection, stale caches and future clocks are explicit. Age
is added after the page digest. The additive field may change that digest,
but preserves Events IDs/revisions and does not replay events on reconnection.

`device_identity_verified=false` and `name_is_unique_identity=false` are
intentional: a notice name does not authenticate hardware, and equal names do
not prove the same device. Physical diagnosis needs a further unambiguous join
in the authorized inventory. Availability, an announcement, an accepted
configure response or a producer attempt do not prove a command effect.
Identification tests are synthetic and never generate household notifications.

The native tick reevaluates observed availability, including startup and recovery
confirmation. Route recovery keeps one incident across failed attempts and late
configure errors. A successful configure response starts verification; fresh
non-retained device data after 300 seconds without another route failure is
required to announce recovery. Duplicate map responses cannot start concurrent
configure requests. Attempts remain bounded to three, with a 15-minute cooldown.
An observation timeout preserves an unanswered native transaction and blocks a
new attempt; it does not cancel the native request. A correlated late map reply
reconciles the request without starting configure. A retry requires a proved
terminal result as well as the cooldown. Passive recovery from two fresh device
publications spanning the stable window can close the radio incident while an
unknown native operation remains reserved. Availability recovery does not prove
that device commands work, and its notice identifies a still-open route incident.

The shared startup coordinator waits at least 180 seconds after startup and
120 seconds with both internet and VPN confirmed online before releasing
external tasks. Local protection and the connection monitors start independently.
See the [canonical startup contract](NODERED_STARTUP_RECOVERY.md) for scope,
parameters, queue behavior, persistence and dry-run tests.

The private Zigbee2MQTT configuration must enable availability:

```yaml
availability:
  enabled: true
```

## Tuya and LocalTuya monitor

The `monitoramento_tuya` flow does not contain a private entity list. Every 30
seconds it uses the existing Node-RED Home Assistant WebSocket connection to
read the entity registry, device registry, and current states. Enabled entities
from the `tuya`, `localtuya` and `tuya_local` platforms are grouped by device.

`button` and `event` entities are not health evidence because they commonly
remain `unknown` while their device is online. A device with no other observable
entity is skipped. A monitored device is online when at least one observable
entity is neither `unknown` nor `unavailable`. If all observable entities are
unavailable, 30 continuous seconds confirm failure and 60 continuous online
seconds confirm recovery.

Each device has its own persisted incident and deduplication state. Notification
IDs use a stable hash of the Home Assistant registry ID, while messages use the
device's current Home Assistant name. This discovers the feeder and future Tuya
devices without committing their IDs or names to the repository. A failed Home
Assistant query publishes `checking` but does not open or close device incidents,
so loss of the observation channel is not misclassified as every device failing.
Each unresolved device incident updates the same alert and repeats mobile push
and Echo voice delivery every 24 hours; confirmed recovery stops reminders.

MQTT discovery exposes `binary_sensor.tuya_devices` and
`sensor.tuya_devices_state`. Their attributes include monitored and unavailable
counts, current offline device names, platforms, thresholds, and the last
confirmed outage and recovery times.

## Persistence and restarts

`nodered/settings.js` keeps `default`/`memoryOnly` volatile. Infrastructure
monitors explicitly select the named `persistent` `localfilesystem` store, with
a 120-second flush, for incidents, timestamps, counters, and deduplication.
Execution locks and raw observations recreated by retained MQTT remain in
memory. `nodered/status` has retained birth, clean-close, and last-will values,
making the HA entities unavailable when Node-RED leaves MQTT.

An online startup does not announce recovery. An offline startup is detected
normally. A restart during a persisted incident does not duplicate failure and
can later confirm recovery. Retained discovery/state rebuilds entities after an
HA restart. Zigbee2MQTT startup transients must cross the 30-second threshold.
After a Node-RED restart during a confirmed Tuya incident, the failure is not
duplicated; only the volatile 60-second recovery-observation window restarts.
The retained MQTT attribute payload also backs up the last confirmed outage,
recovery, and duration. On startup the monitor restores those historical fields
before publishing fresh health data, so a missing flow-context file cannot
silently replace known timestamps with null values. When no incident has ever
been confirmed, Home Assistant displays an explicit no-event message instead
of `Unknown`.
The residual risk is an abrupt crash within the 120-second context flush window,
which can lose the latest transition and, in the narrow notification-before-
flush case, repeat an alert.

The worst case also includes restoring the previous incident state after a
crash immediately following a transition. A just-opened incident can then be
confirmed/notified again, or a just-closed incident can temporarily reappear,
until new observations repair state. A shorter flush reduces but cannot remove
that window.

## Validation and limitations

```bash
npm --prefix nodered run flows:validate
npm --prefix nodered run flows:test-infrastructure
npm --prefix nodered run flows:test-infrastructure-runtime
docker exec homeassistant \
  python3 -m homeassistant --script check_config --config /config
```

Static automated tests cover quorum, consecutive failures, deduplication,
oscillation, recovery, duration, second outages, persisted restart behavior,
Zigbee startup, 30/60-second thresholds, network/component 24-hour reminders,
dynamic Tuya/LocalTuya discovery, failure, recovery, reminders and query-error
behavior, and the Echo voice branch. The isolated
runtime test loads the exact Function bodies into Node-RED containers, exercises
flapping and ping concurrency/error paths, and performs real container restarts
against `localfilesystem`; it never connects to production MQTT or Home
Assistant. A safe end-to-end component test can publish retained offline then
online values to
`zigbee2mqtt/teste_monitor/availability` and clear the retained value afterward.

The built-in synthetic Zigbee replay silences reachable `node.status()`
producers: Node-RED status events do not carry the original test marker and
could otherwise update the production observer context. Synthetic response
injects declare `_zigbee_test` before normalization, including invalid replies.
Regression covers all 21 manual entry points, zero synthetic status/warning
callbacks and zero external effects, while preserving production status.
Synthetic acceptance does not establish physical mesh recovery.

Physical WAN cuts, router/coordinator restarts, and delivery to both phones
require a controlled on-site window. ICMP filtering by all three targets remains
possible. During the WAN outage, the local persistent alert can be created
immediately. Without active Local Push, the mobile push depends on WAN and may
be dropped; Home Assistant does not guarantee later delivery.

## Partial physical-validation record (2026-08-13)

| Scenario | Test type | Observed result | Evidence summary | Status |
| --- | --- | --- | --- | --- |
| Physical WAN cut | Physical | Not completed | An attempt was invalidated by a host restart and loss of the temporary observer; the user cancelled the repeat to preserve the Codex session's connectivity. | PENDING |
| Real WAN recovery | Physical | Not run | There is no corresponding valid physical outage. | PENDING |
| Real router restart | Physical | Not run | A new window that permits loss of external connectivity is required. | PENDING |
| Real Zigbee2MQTT restart | Physical | Startup transient remained below the threshold, with no incident | `bridge/state` went offline at 19:52:24 UTC and returned online at 19:52:37 UTC (about 13 seconds); the monitor entered `checking`, restored retained state, and remained online for more than 90 seconds without an alert or false recovery. | PASS |
| Delivery to resident_primary's iPhone | Physical/manual | Not observed | No confirmed physical incident crossed its threshold. | PENDING |
| Delivery to resident_secondary's iPhone | Physical/manual | Not observed | No confirmed physical incident crossed its threshold. | PENDING |
| Notification ordering | Physical/manual | Not observed | Requires a valid WAN outage and manual observations from both phones. | PENDING |

The physical deployment also showed that Home Assistant 2026.x prefixed the
device name in suggested entity IDs despite `object_id`. All four discovery
payloads now declare `default_entity_id`; after republishing, the real entities
were registered exactly as `binary_sensor.internet_connection`,
`sensor.internet_connection_state`, `binary_sensor.zigbee_network`, and
`sensor.zigbee_network_state`. An automated test protects these IDs.

This is a partial record. The `PENDING` entries above are not passes, and the
pull request must remain a draft until an observable physical window completes
WAN, router, and mobile-delivery validation.

## Coordinator recovery and protected backups

The `recuperacao_zigbee` canvas evaluates host observations every 30 seconds. It confirms general failures before requesting a bounded Zigbee2MQTT reconnection or restoring a completely missing device database. Individual unavailable devices do not restart the entire network. Recovery has a minimum 15-minute cooldown and a maximum of two attempts per day. Maintenance, unknown observations and interrupted operations block new effects.

A native host adapter publishes sanitized facts every 30 seconds. Healthy observations with recent real telemetry can request a native backup. Network identity, keys, channel, completed interviews and database membership must match. Empty or smaller databases cannot replace the last good snapshot. Private snapshots retain hashes and up to 32 versions; the canvas also provides a validated manual backup button. A stale channel mask is normalized only when the backup operating channel already matches configuration.

Disable the coordinator internal firmware updater and keep a known failed version skipped. Firmware installation must use coordinated backups and service stops. Physical failures and devices that have left the network may require manual pairing; a recovery request does not prove functional restoration. See the [Portuguese operations guide](ZIGBEE_COORDINATOR_RECOVERY.md) for installation, validation and safe replay steps.


The daily updates canvas also owns coordinator firmware updates. A read-only
producer queries the SMLIGHT release catalog through the installed SDK every
30 minutes. HA entity identity remains authoritative; development-channel or
skipped HA offers cannot hide a newer stable release. The canvas requires a
fresh stable upgrade and never downgrades. Its host worker serializes maintenance,
proves device communication, saves and validates a native backup, stops only
Zigbee2MQTT, installs the selected release, restores radio NV and verifies actual
communication. Uncertain installation responses are reconciled without resending.
Restoration support is checked before flashing. Failure alerts resolve after
confirmed recovery; physical damage and storage loss remain outside this guarantee.

The SLZB-MRW10U itself stays on the Release firmware channel (Release + Dev made
Home Assistant offer test builds), with web login, a socket IP allow-list limited
to the Raspberry Pi and a password on its fallback Wi-Fi access point. The
firmware worker reuses the login stored by the HA SMLIGHT integration, and a
verified install asks HA to re-read the firmware version at once. The hourly
network map also feeds retained `sensor.zigbee_coverage_<device>` sensors (best
neighbor LQI) and `sensor.zigbee_coverage` (the weakest one). The network stays on
channel 26 after a Wi-Fi survey found nothing above Wi-Fi channel 6, the
Zigbee2MQTT frontend requires a token, and a container-update marker only counts as
maintenance with a live PID younger than 6 hours. Power-loss protections and the
remaining physical step (an extra router toward the porch and garden) are in the
[Portuguese coordinator guide](SLZB_COORDINATOR.md).

The external LELLKI JZ-ZB-001 converter is scoped to application 5/firmware 2.0.1.
It exposes the actual startup value as read-only because this firmware rejects
writes; it does not pretend a rejected setting was applied.

The monitor also retains correlated active routing-table paths. The history
accepts uplinks and explicit, unambiguous end-device parent relations without
guessing a parent from LQI. Its visual policy defaults to hourly scans, a 24-hour path lifetime and three intermediate
routers. Incomplete scans preserve prior paths. Recovery configures those
routers before the target, with a distinct transaction per hop; stale or foreign
paths fall back to the target. Confirmed offline incidents share the same retry
budget. No fixed route, reset, removal or unattended pairing is imposed.
Fresh stable telemetry is still required, and synthetic replay ends at dry-run.

Scheduled map reads also accept stable collection in `observing`. The initial
sample identifies the MQTT session. Both the monitor tick and the last check
must be recent, with no open incident. This does not allow manual requests or
confirm bridge recovery. Run `node nodered/tools/test-zigbee-last-path.mjs`
to check the missing sample block, a simulated read after stabilization and
renewal in the same session after the interval, without MQTT dispatch.

Radio restoration uses an independently pinned, reviewed container image. The
application can update without replacing its restoration library. Missing helper
images block updates before mutation; this does not guarantee physical repair.

A read-only map request interrupted by restart may renew only after its scan
interval. A new transaction preserves the previous unknown observation; this
does not release or repeat any uncertain device configuration.
