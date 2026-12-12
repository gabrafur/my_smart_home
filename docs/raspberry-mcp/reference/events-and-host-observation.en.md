# Events and host observation

[Português (primary)](events-and-host-observation.md) · [English](events-and-host-observation.en.md)

Thematic reference of implementation and historical acceptances. Dates identify
evidence; they are not a current authorization nor proof of current coverage.
Check the [operational index](../README.en.md) and the real capabilities before
acting.

## Event delivery and recovered update

In `maintenance_capabilities`, `events.current_observation.state` describes the
subscription. Also check `events.current_observation.delivery`: an `active`
subscription may have delivery `budget_held`, `reconciliation_required` or
`unknown`. The summary exposes only limited counters, the sanitized state of the
last send and an enumerated reason. It includes no notice content, callback or
key. Six attempts in the moving window block new sends; a wait for spacing does
not get an invented retry time. The summary does not change the limit, does not
renew the subscription and does not repeat uncertain deliveries.

`webhook_accepted` proves neither the assistant's execution nor the readiness of
a future delivery. Missing dates, a clock conflict and a collection failure keep
`unknown`. The acceptance was checked by a standard MCP client on the Raspberry
and by the real remote connector after reloading the bridge. A persistent
connection may keep using the previous module until it is renewed. The
activation had its own receipt and restarted neither the Codex daemon nor
residential services. See
[event-delivery-health.acceptance.json](../../../scripts/raspberry-mcp/event-delivery-health.acceptance.json)
and [the delivery tests](../../../scripts/raspberry-mcp/event-delivery-health.test.mjs).

The active grouped delivery uses `notification_summary_v1`. Each attempt
includes up to eight notifications and groups their revisions, with the current
state coming from a recent snapshot. Current states and new changes come before
old removals. IDs and transitions stay in the ledger, with an atomic intent and
members before the network. Removal does not prove recovery; an uncertain result
does not allow resending the members, even in another summary. Records that
leave the window get an explicit archive and reason, without silent discarding;
a full archive fails closed.

`events_status.delivery_queue` reports groups, groupable revisions, age, archive
counts and durable links. `delivery_opportunity` computes the block, the next
slot and compatibility with the subscription's validity. The same aggregates
are in `maintenance_capabilities` in the field `delivery.summary`. They are
closed projections; a failed collection does not become zero. The
`grouped_minimum_spacing_v2` cadence admits up to 144 attempts in 24 h, a limit
derived from the preserved minimum interval of ten minutes. The earlier local
ceiling of six was removed; old attempts still count, without a reset or
replay. This neither renews the subscription, changes platform limits nor
modifies the external Healthchecks heartbeat.

### Cost of reading the receipt

`delivery_receipt_query_budget_exceeded` says the local query exceeded its read
budget. It means neither a daily send limit, a lost event nor a delivery
failure. The result stays unknown; do not resend the batch to try to get a
receipt.

The query first selects the key of the authenticated principal's last dispatch,
breaking ties by time and identifier, and only then associates body and
transport. The `delivery_members` index by subscription, batch and event avoids
scanning other batches of the same subscription. The query keeps the filters,
member validation and the time and instruction limits. On a database at the
page limit, the read still works with the original budget.
`test_latest_query_cost.py` compares the results and checks the query plan with
synthetic history.

The worker imports the module at start. Swapping a file does not prove the
loaded process uses the fix. Applying it requires a graceful shutdown of the
existing worker, preservation of the records and verification through the MCP
after loading the source. An uncertain exit requires querying the same receipt;
do not repeat a signal, service start or dispatch with another key.

Reading the new fields through the real MCP client was proven; delivering a
summary in the natural cycle and the assistant's execution require separate
receipts. See the [contract and procedure](../../../scripts/raspberry-mcp/runtime-source/native-events/README.md),
the [historical summary acceptance](../../../scripts/raspberry-mcp/event-summary.acceptance.json),
the [current cadence acceptance](../../../scripts/raspberry-mcp/event-cadence.acceptance.json) and
the [summary tests](../../../scripts/raspberry-mcp/event-summary.test.mjs).

Updating an ESM module on disk does not change the import already loaded in the
persistent MCP frontend. Validating the real call can reveal that case even when
isolated tests passed. The fix needed to reload Events and reconnect only the
existing tunnel, keeping authentication and subscription. It restarted neither
Home Assistant, Node-RED, MQTT nor Codex. A rollback keeps data/members and
keeps Events stopped until a compatibility review, to prevent replay.


The Home Assistant recovery completed in the existing worker, confirmed version
and readiness and published the Compose to GitHub. The earlier failure was kept.
The later containers stage stopped before recreating services because Portainer
readiness coverage was missing; that gate stays active. See
[homeassistant-recovery.acceptance.json](../../../scripts/raspberry-mcp/homeassistant-recovery.acceptance.json).
This proves neither every integration nor a disaster restore.


## Passive observer and collection recovery

The [host fact producer](../../../scripts/host-observation/README.md) was
installed as an isolated root service: container/unit events and sanitized
resources, without remote commands or repair effects. The integration with
[Node-RED](../../../nodered/tools/HOST_OBSERVER.en.md) policies was deployed and has a
separate acceptance; the exposure of the new report through the MCP was
validated in the real client, as in the next section. The client must not infer
that coverage just because the service is active. Reconnections, a limited ring
and a missing initial inventory prevent claiming complete history.

The [atomic mode regression](../../../scripts/raspberry-mcp/procmon-observability/README.md)
records the real recovery from a persistent collection failure, keeping the
original collector and the gates. The natural cycles came back; the 10,623-second
gap stays in the evidence. That invalidates the 24 h continuity acceptance in
that window. Old failures stay historical, even after a later success.

## Host monitor and Events counts through the MCP

The existing tools accept `{"host":"raspberry"}` and stay read-only. No
parameters for commands, paths, prompts, identity or permissions were added.
The real evidence is in
[host-observation-MCP.acceptance.json](../../../scripts/raspberry-mcp/host-observation-MCP.acceptance.json).

`maintenance_capabilities.evidence.data.host_observation` projects two fixed
files: the root producer's report and the Node-RED tab's application context.
The reader opens directory/file without following symlinks, requires
owner/group/mode, rejects hardlinks, limits each read to 64 KiB and rejects a
file changed during the read. It does not run the content of these files. The
context belongs to the application user; it is neither an administrative
approval nor a chatbot identity.

| Field | Type / meaning |
| --- | --- |
| `state`, `collection_error`, `observed_at` | observation available or `unknown`, sanitized error/null and UTC |
| `producer` | time/age, sequence, ring losses, stream connection and allowlisted metrics |
| `producer.resources` | time/age, numeric or null values, errors and validity of the visual policy |
| `producer.producer_cost` | cost of the producer itself; excludes the child journal and the 24 h window |

The root reader (`health_summary.py`) only accepts in `host_observer_policy_v1`
the ten visual keys of `HOST_POLICY_BOUNDS`. The stop and crash-loop window
(`stop_confirm_ms`, `crash_loop_stops`, `crash_loop_window_ms`) lives in
`host_observer_lifecycle_policy_v1`, and the flow merges the two in
normalization. Between 18/11 and 26/11/2026 the three keys sat in the visual
policy, the reader considered it invalid and `host_observation` answered
`unknown` with `visual_policy_unavailable_or_invalid`. `test-host-observer.mjs`
now compares the written keys with the reader's.
| `NodeRED` | time/age of the last frame, sequence, observed roles and sanitized incidents |
| `NodeRED.visual_policy` | validated policy, read from the canvas; does not redefine thresholds in the MCP |
| `notification_intent_recorded` | persisted intent; does not prove delivery of the notification |
| `operational_health` | stays `unknown`: partial coverage does not prove global health |
| `*_proven` | stay false for the authorized MCP client, PC switched off, 24 h and full latency |

The context may take up to 30 s to persist. Its age is shown and a context older
than 60 s stays unknown. An instance/sequence divergence, missing/future dates,
an invalid policy and a collection failure keep `unknown`. The API exports no
messages, logs, prompts or credentials. A missing value does not become zero or
recovery. The [Node-RED](../../../nodered/tools/HOST_OBSERVER.en.md) monitor stays the
place for decisions, confirmation, lifecycle and visual limits.

`events_status` and `maintenance_capabilities.evidence.data.events.current_observation.delivery`
separate:

- `retained_event_records`: every event record still retained;
- `eligible_pending_event_records`: events selectable by the dispatcher's
  current rule: an active subscription of the same principal, an authorized
  topic, the 24 h window/subscription start and the absence of any send intent;
- `queued_event_records`: a compatible alias of the eligible count, along with
  `queued_event_records_semantics`;
- `event_count_collection_error`: null or a sanitized error; an error/missing
  evidence leaves the pending count unknown, without inferring there is no work.

In earlier versions, `queued_event_records` was the total of retained rows,
including sent events. Do not read old receipts as a real backlog. The
projection recognizes the old answer as the retained total and keeps the pending
count `null`. An inconsistent new count also stays unknown. The query uses a
read-only snapshot and does not modify IDs, intents, subscription or budget. An
uncertain/refused/accepted intent excludes the event from the pending count; it
does not become a retry. Pending does not mean available budget, an accepted
callback or execution by the authorized MCP client.

To use it: query health and errors, check origin/age and diagnose only the role
affected, through the existing tools. Follow the authorized administrative
catalog with identity, idempotency, result and reconciliation; do not repeat
uncertain effects. `budget_held` must be kept. The activation reloaded only
Events and the MCP tunnel, with per-stage receipts; it kept the same
subscription and the existing intents. No residential service or Codex daemon
was restarted. The audited sources and tests are in the public snapshot;
manifests, local policies and credentials stay private. These snapshots cannot
overwrite another server's policies without the operator reviewing the
bindings.


## Failure correlation and collector cost

The [signal/write/cost](../../../scripts/raspberry-mcp/procmon-observability/README.md)
instrumentation keeps the original collector and its limits. The host observer
records the unit's native CPU after a real transition and with a matching
identity. The [fixed auditor](../../../scripts/raspberry-mcp/procmon-observability/invocation_audit.py)
is read-only, takes no arguments and adds no new command operation to the MCP.
Its real acceptance and hashes are in
[procmon-signal-accounting.acceptance.json](../../../scripts/raspberry-mcp/procmon-signal-accounting.acceptance.json).

On 26/10/2026 the collector wrapper got an explicit 15-second envelope to finish
I/O, keeping CPU, memory, timer, handlers and durability. The unit uses
`TimeoutStartSec=20`. Two later natural cycles completed; 24 h continuity is
still pending. A fixed read-only capture is scheduled for 27/10/2026 at 23:00
UTC, even after the administrative expiry, without new admissions or repairs.
The [procmon contract](../../../scripts/raspberry-mcp/procmon-observability/README.md)
explains the limits of the evidence, tests and rollback; the historical reports
and their failed results stay preserved.


The result tells apart the observer's CPU, the process CPU up to the telemetry
and the CPU of the whole unit. Historical invocations without telemetry stay
missing; memory without a counter stays unknown. The acceptance does not replace
the cadence of durable samples, 24 h observation, latency up to the authorized
MCP client nor proof of a PC switched off. These new fields are not yet
projected by the scheduled acceptance collector; the MCP still exposes the
explicit limits of the projection already installed.
