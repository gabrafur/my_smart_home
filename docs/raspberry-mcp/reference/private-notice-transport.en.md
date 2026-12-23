# Transport of private technical incidents

[Português (primary)](private-notice-transport.md) · [English](private-notice-transport.en.md)

The `observacao_host` canvas explicitly classifies five technical incidents for
the operator: process monitor, MCP collection, external heartbeat, bridge and
reading the host report. Other incidents keep their destinations. A private
audience is not inferred from `mobile_notification=false`, which may also stand
for a recovery or an expected condition of another domain.

The global monitor also uses the role `nodered_technical_fault` for code
failures that Eva fixes through the MCP, as in the
[alert audience](../../NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md#alert-audience).
That role has no alias in the collector: withdrawal removes the file from the
queue instead of writing a marker.

The classification goes on to the global monitor. Production produces a closed
revision in the `/data` outbox; a host consumer, with neither network nor
device access, carries that revision into the existing private queue. In
`exclusive`, the notice is neither created in Home Assistant nor sent to the
phone; `shadow` keeps the previous HA source until the replacement is proven.
The normal synthetic test ends in the shared dry-run before the outbox write.
The explicit private-delivery exception described below has its own identity.

## Visible decisions and communication with the owner

The canvas's Eva group holds validated parameters; invalid values keep the last
valid policy:

| Parameter | Default | Limits | Purpose |
| --- | --- | --- | --- |
| `delivery_mode` | `shadow` | `shadow` / `exclusive` | Keep the previous source until the replacement is proven |
| `owner_escalation_ms` | 86,400,000 ms | 3,600,000–604,800,000 ms | Tell the owner about an incident still unresolved |
| `transport_confirm_ms` | 120,000 ms | 30,000–600,000 ms | Confirm the absence of a transport receipt |
| `audit_retention_days` | 30 days | 7–90 days | Retention of the completed detailed receipts |

Every minute Node-RED re-evaluates its private incidents; the visual deadline
switch authorizes telling the owner. One durable intent per incident prevents
duplication after a restart. Recovery removes the incident's lifecycle. That
record is an intent, not a delivery confirmation: the hubs' receipts are still
needed to state that the notice was accepted or delivered.

The monitor checks revision and receipt every 30 seconds. A pending item beyond
the limit raises a domain alert to the owner, outside the private route itself.
When the exact receipt appears, the incident is closed and the notice leaves
Home Assistant (dismissed by the global observer, without a new notice on the
phone). A real read/write error uses the monitor's internal route, with dedupe
and recursion protection. A missing ack never authorizes repeating a repair:
observe the existing operation.

## Identity, custody and recovery

The private file name derives from the logical role, with the prefix
`eva_private_`. The collector holds five fixed, attested aliases: it converts
that name into the same earlier canonical Home Assistant identifier. The
`object_id` hash does not change; incidents, tasks and history keep the
original reference. No free alias supplied by the producer is accepted. The
revision binds role, sequence, predecessor, exact content and the time the
revision entered the queue.

At first `shadow` keeps the HA source and produces the private copy. A producer
may set `payload.shadow_fallback=false` to skip that HA copy: the
`observacao_host` canvas does this for all its incidents (containers, services,
resources and observation), which by the owner's decision are diagnostics for
Eva only. A planned container restart reaches neither the phone nor HA, and
does not even become an incident: a stop (`die`/`destroy` without a later
`start`) is only confirmed after `stop_confirm_ms` (5 min), except for a crash
loop (`crash_loop_stops`=3 within `crash_loop_window_ms`=15 min), which keeps
the short event confirmation; escalation after the deadline still reaches the
owner. The collector gives priority to the private content for the same
canonical ID and ignores concurrent updates or removals from the HA source
while the alias is in its custody. After proving through the assistant's
session the same `object_id`, revision/content and independent receipts, the
explicit change to `exclusive` withdraws the HA production route. Only then
withdraw the legacy HA notices through the authorized mechanism.

Recovery writes a durable tombstone in the spool: it stands for the removal of
the incident, but keeps custody of the alias. That way an old HA snapshot does
not bring the incident back after a reconnect or restart. The tombstone is not
shown as a notice. If the initial spool cannot be read, the connection refuses
the projection instead of reading absence as recovery. An explicit reversal can
release custody and restore the previous source.

Node-RED writes its context every 120 s and the queue immediately. An abrupt stop
in between leaves an open notice with no incident to close it. While a mirrored
role is healthy and has no incident, the canvas repeats a withdrawal request
every 10 min with the moment of its evidence: the last event of the role in the
current report or, for the report observation, when the report was produced. The queue
closes only a notice that entered before that evidence and writes nothing when none is
open. A report older than one already read is ignored,
and a recovery that precedes a source interruption is not evidence. When in doubt, the notice stays open until the next healthy evidence.

Node-RED writes only its outbox. The consumer reads five incident roles and one
closed test role and writes only receipts, ledger and the private queue.
Directories and files have fixed owner/group; links and open permissions are
refused. The container uses the existing `/data` volume: installing the
transport requires no network change or recreation.

The host observer's audience gate sends to Eva any `native_*`, `resource_*` or
`observation_*` incident, but only those five roles have a file in the outbox.
A role outside the list (for example `native_docker_appdaemon`, when the
external backup stops AppDaemon) ends in the exporter with
`_eva_private_result.state = not_mirrored` and a gray status, without an error.
Until 27/11/2026 it raised `eva_export_contract`, and the global monitor warned
the owner on the phone. The incident stays in `host_observation` and in the
registry, whose 24 h escalation still reaches the owner.
`test-eva-private-notice.mjs` checks that the exporter and the root consumer
have the same list.

The consumer writes the intent before the effect. If interrupted, it accepts as
already applied only the exact content of that intent; a byte mismatch requires
investigation. The ack only appears after checking the file in the spool. The
ack proves local transport, not the assistant's execution or acknowledgment.

The outbox keeps up to 64 pending revisions per role. Compaction only reaches
revisions with a matching ack. The ledger keeps completed receipts within the
explicit deadline sent by the producer; expiry keeps a count and a chained
digest of the removed records. A pending intent never expires. The limit of
8,192 detailed receipts fails closed, without discarding entries still kept.

Each role's last write keeps its own inverse. Revoking the transport and
applying the inverse requires the exact revision and a CAS of the current
content. The reversal revokes new effects; recovering the same interrupted
reversal is idempotent. Do not remove notices to simulate recovery, nor delete
ledger/receipts during a rollback.

## Tests and installation

Manual sequence on the canvas: reset → new → tick (no escalation) → expire →
tick (escalates in dry-run) → tick (dedupe) → recover. The test state is
separate from the production persistent state. Automated tests cover private
routing, escalation, restart, recovery, transport failure and dedupe.

Installation must use the reviewed fixed operator, with manifests,
beforeimages, CAS and receipts. Revalidate the current bytes and custody; keep
the interface's mandatory confirmations for the Node-RED deploy. Install the
bridge first, check the service/path and only then publish the producer. Prove
the new notice through the assistant's session and an independent receipt
before withdrawing the legacy notice. A rollback keeps outbox and ledger and
restores only its own changes. The service can be started explicitly to recover
the same intent; that creates no new residential operation.

## Real proof of the private transport

The private-delivery group offers two explicit controls, with no schedule:
`host_obs_eva_delivery_create` and `host_obs_eva_delivery_cleanup`. The first
produces a notice with title and message `TESTE`, contract
`notification_delivery_under_test` and identity `eva_private_delivery_test`.
That role has no real incident alias and never enters the registry of the five
incidents. The guard sends only to the outbox, even in shadow mode: no Home
Assistant or mobile output is triggered for this test.

Its own persistent state goes create_pending → active through the consumer's
exact receipt. Repeating a pending request keeps content and revision. Active
does not resend. The real read and acknowledgment by the assistant's session
are separate proofs; the transport receipt does not replace them. Only after
them trigger cleanup: the consumer withdraws only the test spool and keeps
audit, receipts and real tombstones. Completing cleanup_pending → complete
requires a revision whose predecessor matches the accepted creation. A restart
keeps identity and state; an uncertain operation must be queried, not
recreated.

This proof exercises producer, guard, outbox, consumer and assistant without
inventing a residential failure. It proves real transport; natural observation
and the association of the five families stay distinct evidence.
