# Resuming the flows after a power outage

[Português (primary)](NODERED_STARTUP_RECOVERY.md) · [English](NODERED_STARTUP_RECOVERY.en.md)

The `retomada_servicos` tab publishes the canonical authorization to resume
external tasks. Internet and VPN are still evaluated by the existing monitors;
the coordinator consumes their states, without repeating pings, probing peers
or trying to restart the network. Gate, alarm, lighting, cooling, storage,
watchdogs and the internet/VPN monitors themselves stay independent.

## Visible policy

| Parameter | Default | Limits | Purpose |
| --- | --- | --- | --- |
| `boot_grace_s` | 180 s | 30–900 s | Minimum time since the coordinator started |
| `connection_stable_s` | 120 s | 30–600 s | Internet and VPN continuously `online` |
| `source_fresh_s` | 120 s | 60–600 s | Validity of the monitors' publication |
| `release_spacing_s` | 10 s | 1–60 s | Spacing between task classes on resume |
| `pending_ttl_s` | 1,800 s | 60–3,600 s | Maximum validity of a pending intent |
| `ha_loading_max_s` | 180 s | 30–900 s | Longest wait for a connected Home Assistant that is still loading |

Invalid values keep the last valid policy. The count uses the system's
monotonic uptime, through the native `os` module, so that the clock adjustment
after power-on does not eliminate the wait. The initial state is
`waiting_internet` or `waiting_vpn`; both online start `stabilizing`; both
deadlines met produce `ready`. A new drop or a source without a current
publication restarts the wait. `unknown`, `checking`, `recovering` and retained
messages do not authorize a resume. An MQTT loss/reconnect invalidates the
earlier observations.

The internet monitor publishes connection, attributes and classification every
cycle. The three messages use the same output of the Function node; the
regression follows that output to the dry-run terminal, preventing only the
first one from being delivered.

The contract lives in `global.startup_readiness_v1`, in the `memoryOnly` store,
and in the diagnostic MQTT topic “nodered/infrastructure/startup/state”. No
consumer rebuilds the internet or VPN health criteria. The coordinator does not
change Docker, host schedules or network services.

## Tasks that wait

The executable inventory is `STARTUP_GUARDS`, in
`nodered/tools/install-startup-readiness.mjs`:

- periodic inventory and update schedule;
- documentation review schedule and Git backup;
- vehicle refresh evaluation commands, before the lease, backoff and query
  authorization decisions;
- periodic collection of the Tuya monitor and passive RTX probing;
- the daily Codex summary.

The subflow `Aguardar internet e VPN estáveis` (wait for stable internet and
VPN) keeps one volatile intent per caller, replaced by the most recent
observation. On release, it consumes that version only once and returns to the
normal path, which re-evaluates its conditions. It keeps no physical commands to
open, disarm, lock or unlock. An expired intent is discarded; later schedules
and polling continue normally. A restart only loses these volatile intents, not
the persistent state of the incidents. There is no promise of retroactive
execution of schedules missed while the server was off.

## Reads that wait for Home Assistant

At startup, Node-RED connects before Home Assistant creates its entities. The
reads in `STARTUP_HA_GUARDS` wait only for it, regardless of internet or VPN:
arrival context (30 s), RTX metrics (2 s), storage collection (15 min) and the
history rebuild. They use the same subflow with `STARTUP_NEEDS=home_assistant`:
they keep the latest intent, without spacing or expiry, and release it as soon
as Home Assistant reports `RUNNING`.

- Connected and still loading: released after `ha_loading_max_s`.
- No connection: nothing is read. The state query fails every 5 s with
  `NoConnectionError` and feeds the shared incident of the
  [global monitor](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md), which alerts
  after its 60 s confirmation. The alert only arrives when Home Assistant
  returns. The wait goes on and the reads resume by themselves.
- The release lasts until Node-RED restarts. A restart of Home Assistant alone
  does not hold the reads, because the states stay in memory.

The other tabs were reviewed: policies, discovery, local reading of results,
notification history, local health and residential decisions start normally.
The hubs stay responsible only for delivery. Shared HA/MQTT errors during the
resume do not produce a burst per node; authentication and function errors stay
actionable. An arbitrary entity status or value no longer closes a shared
connection incident: an explicit connection status is required.

The documentation worker must stay unavailable or stopped for 60 s before
opening its incident. Recovery or `unknown` cancels the pending confirmation;
`unknown` does not close an already confirmed incident. An execution failure
stays immediate. The test timer uses a key different from the production timer.

## Zigbee

The monitor checks MQTT session coverage and the local 10 s evaluation
cycle. A gap longer than 30 s in that cycle invalidates prior evidence.
Silence on `bridge/state` has no deadline. A live device sample with link
quality proves collection only. Bridge failure requires a direct `offline`
and 30 s of stability. Recovery requires 60 s of stable collection and,
for a confirmed bridge outage, a direct `online` after the failure.
The adapter records MQTT receipt time when no source clock exists. With
a clean session it rejects retained, expired and out-of-order samples.
One episode keeps its ID, both durations and the original 24 h reminder.

To replay manually, reset test state, follow network steps 2 through 8 and
check the dry-run terminal. The monitor test also injects disconnects, new
sessions, retained messages and collection gaps without external alerts.

The Zigbee network uses its own local dependency: 180 s of startup and the
bridge online for 60 s before starting route recovery or alerting components.
It does not need the WAN or VPN to work. Component availability now requires
30 s offline or 60 s online continuously; the tick re-evaluates the
observations, without requiring another message to complete the confirmation.
Persisted incidents without a current observation produce no reminders.

The network cycle's output feeds observation, alerts and MQTT publication. The
three publications (connection, attributes and state) go through the same
Function output as a list of messages; the replay covers all three up to the
dry-run.

The `bridge/logging` input recognizes `NWK_NO_ROUTE` and `MAC_NO_ACK` in
non-retained `warning`/`error` messages, with an identifiable name or IEEE.
Both enter the same lifecycle; the original error is kept in the startup
buffer, the attempts and the alert. Generic errors, informational messages and
retained ones do not authorize recovery. There is no on/off command, factory
reset, channel change or automatic restart. Insufficient range or persistent
interference may prevent recovery through software.

A `configure` with `status: ok` starts verification; it does not close the
incident. Late failures with the same transaction stay valid. Recovery requires
300 s without a new failure and a data publication from the device itself after
that window. A retained payload, availability and `networkmap` answers are not
that proof. A new failure keeps the incident and the attempt limit. Even after
exhaustion, two new publications separated by the stable window can prove the
device's natural recovery, without starting another attempt.

The `networkmap` query gets a map; it does not prove the mesh was repaired.
Each transaction can start only one `configure`, even when receiving duplicate
maps. The stage reservation and the persistence use version comparison to
prevent concurrent messages from triggering the same attempt. The schedule
keeps a 15 min cooldown and at most three attempts per incident. An operation
without an answer stays reserved: the observation deadline neither cancels
native work nor authorizes overwriting its transaction or starting another
attempt. A late correlated answer reconciles the operation; a late map does not
trigger a new `configure`. The next retry requires a proven completion and the
cooldown met. Only opening, final exhaustion and proven recovery are emitted;
intermediate failures stay in the lifecycle without a new push.

Passive recovery through two fresh publications separated by the stable window
is independent of the completion of the native request: it can close the radio
incident while keeping an unknown transaction. A return of availability also
does not prove commands; the notice says when the route incident stays open.

Incidents and attempts survive a restart. Communication evidence is volatile and
must be renewed; a restart does not turn history into proof of health. The
persistent context flush keeps the residual window already documented in
[infrastructure monitoring](ZIGBEE_HEALTH_NOTIFICATIONS.en.md).

## Verification and operation

`flows:update-global-observer` also installs the shared policy and the callers,
keeping coverage for every tab. The Zigbee generator keeps approved geometry
and nodes of other domains. The route mutation and network read adapters go over
2,000 characters because they keep the version comparison and the history
rebuild atomic; the tests limit those two exceptions to 4,000 characters and
the other Zigbee functions to 2,000.

In the Home Assistant group, trigger reset, loading, resume after a 180 s gap
and running in order. Only the last one reaches the dry-run terminal. Probes
run every 5 s. A gap over 7 s or a reply without a valid state resets the
loading timer. The automated test also covers 180 s of continuous replies
while loading.

On the resume tab: reset, internet online, VPN online, renewal of both
observations at +120 s, offline and unknown. Check the dry-run terminal. The
tests reproduce the real decisions, including retention, freshness, restart,
coalescing, expiry and single consumption, without publishing production
readiness.

On Zigbee: reset, bridge online, communication tests 13 to 19 (13 simulates
`MAC_NO_ACK`); then 20 (still without proof), 21 (new data) and 20 again. The
error starts after the initial grace period. Button 13 goes through the same
normalizer as the real logs; buttons 15/18 include the official map response
topic to exercise the full correlation. The availability buttons now also need
the schedule with the confirmation instant. The automated replay covers the
exact limits and oscillations.

In the Zigbee test paths, the `node.status()` producers stay silent: the
Node-RED status event does not carry the original message's marker and could
change the context of the production observer. Synthetic answers also declare
`_zigbee_test` before normalization, even when invalid. The regression checks
the 21 entry points, the absence of synthetic status/notices and of external
effects, keeping the normal production status. This does not prove physical
recovery of the mesh.

```bash
node nodered/tools/test-startup-readiness.mjs
node nodered/tools/test-zigbee-startup-recovery.mjs
node nodered/tools/test-zigbee-monitor-flow.mjs
node nodered/tools/test-global-flow-observer.mjs
npm --prefix nodered run flows:validate-manual-tests
npm --prefix nodered run flows:validate-observability
npm --prefix nodered run flows:validate-layout
```

Failure tests of the affected tabs end in the global dry-run. There is no need
to send a real push to validate these changes. Before stating activation,
compare the in-memory definition through the Node-RED API and observe the
native cycles.
