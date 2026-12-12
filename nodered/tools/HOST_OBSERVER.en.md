# Server observation in Node-RED

[Português (primary)](HOST_OBSERVER.md) · [English](HOST_OBSERVER.en.md)

The `observacao_host` tab consumes only the protected report from the
[passive producer](../../scripts/host-observation/README.md). Node-RED keeps
validity, source classification, resource thresholds, confirmation,
deduplication, recovery, and routing to the existing global gate visible in
the flow. Repairs and commands submitted by clients are outside its scope.
Eva queries the MCP and uses its authorized operations under the same limits
and administrative validity period.

The [read-host-observation.mjs](read-host-observation.mjs) reader accepts no
arguments. It opens the fixed directory and file through descriptors without
following symlinks, requires root ownership and group and the expected modes,
rejects hard links, and limits reading to 65,536 bytes. Its closed projection
drops extra fields and rejects invalid dates, sequences, actions, and
metrics. Failures produce only a sanitized envelope. Logs, messages, private
container names, credentials, and prompts stay private. The installed
container's `/usr/local/bin/node` executable has been verified. Confirm the
path before enabling the canvas in a different installation.

## Visual policy and semantics

The policy group lists values, units, purpose, and bounds. The validation
node preserves the last valid configuration when it receives an invalid one.
Defaults are a read every 2 s, report validity of 30 s, resource validity
of 45 s, event confirmation of 5 s, and resource and observation confirmation
of 20 s. Attention thresholds are 90% CPU busy, 512 MiB available memory,
85% disk or inode usage, and 80°C. These are policy values. Measuring actual
latency requires separate evidence. Resources need two distinct samples.
Repeating a sample cannot confirm persistence. An increasing OOM counter
indicates an occurrence on the host without attributing its cause or a kill
to a specific process. The signal remains latched for investigation.

Direct unit failure, container exit or destruction, and an unhealthy
healthcheck follow the visual confirmation policy. The systemd `started`
event confirms the job's outcome. Application readiness requires more
evidence. Container `start` and `restart` events or a `starting` healthcheck
leave readiness unknown. Only a `healthy` healthcheck automatically closes
its readiness incident. Services without such a healthcheck need their own
application evidence. A missing or stale report or stream creates an
**observation** incident. Docker failure and house-wide failure require
separate evidence.

On first read or instance change, the cursor establishes a baseline and
leaves older history intact. A gap in the ring is explicit. After an observed
disconnection or reporting gap, require a new event to establish current state.
The producer has no complete initial inventory, durable cursors, or guarantee
of recovering missed events. Already notified incidents remain when evidence
becomes unknown. A pending maintenance request alone does not suppress
failures. Planned transitions and confirmation may absorb brief events.
Comprehensive intentional maintenance gating and universal coverage remain
outside this policy.

Production uses the `persistent` store. Tests use separate `__test` keys.
The lifecycle marks the incident before requesting delivery and suppresses
repeats. Once marked, an intervening `unknown` preserves first detection,
source, and notification time. Only a still-unnotified incident restarts its
confirmation window when failure recurs. This preserves
`first_seen_at <= notified_at <= last_seen_at` and avoids duplicate alerts.
The change leaves historical incidents with invalid chronology for
reconciliation and keeps the MCP projection strict. For a closed legacy
incident whose notification precedes its first detection, the lifecycle
keeps the original row in `legacy_history_v1` as uncertain history. The
migration requires a known native role, ordered dates in the remaining
fields, and a closed schema. It claims no recovery and emits no alert.
The cursor must leave the same old event out of new incidents. A later
failure still goes through normal confirmation. The MCP exposes this history
as `legacy_incident_observations` and leaves operational health unknown.
The notification mark proves local intent. Confirmation from Home Assistant,
a phone, or Eva requires its own evidence. Reconcile delivery failure through
the global channel without blind replay. Recovery removes only the associated
notice and preserves the failure history.

## Passive measurement and coverage window

The dedicated measurement group receives every normalized read and passes it
to the existing gates. Notifications, thresholds, and lifecycle remain
with those gates. The visible evidence limits are 10,000 ms for an event and
60,000 ms for a resource. Validation accepts 1,000–60,000 ms and 20,000–120,000
ms respectively and preserves the last valid settings. These evidence limits
are separate from confirmation times.

The producer publishes sample sequences, per-source totals, and stream failure
counters, including when a connection recovers between reads. The consumer
counts each increment once, including healthy events and samples with no
incident. Events dropped from the ring and unread intermediate samples enter
`missing`. Absent timestamps or metrics enter `unknown`. `expected` counts
known sequence increments. An independent count of cycles the producer should
have executed would require additional evidence. Verify actual cadence and
production gaps before accepting a 24-hour window. If there are no Docker
events, the count remains zero and provides no estimate for that source's
latency. Counting starts at the baseline without reconstructing prior
history.

The reader measures its own wall time and monotonic time and requires the
producer's boot hash to match. Each read checks clock alignment with a bound
of 1,000 ms, conservatively included in the upper limit for source-to-reader-
to-canvas latency. Unconfirmed alignment remains unknown. The canvas uses
the `perf_hooks` builtin for the monotonic window. An instance change,
consumer restart, contract change, or clock jump opens another epoch and
preserves earlier counters and inconclusive epochs. After detecting a wall
clock jump, the producer marks clock uncertainty for 60 s.

The `host_observer_timing_v1` state lives in the `persistent` store with up
to 25 cumulative hourly anchors. The window becomes a `candidate` only after
covering at least 86,400 monotonic seconds. Its deltas must match the anchors.
The 24-hour acceptance still requires verification of counts, losses,
unknowns, overruns, source failures, and gaps. Context flushes every 120 s
and covers neither raw event archiving nor transactional journaling.

`invalid_reason_history` retains counts by allowed reason and the last 16
invalid observations, with observation time (or `null`) and epoch.
Recovery preserves this record. `covered_total` ties attribution to the sum
of current and previous invalid counters. Inconsistent metadata remains
`unknown` without resetting counters or creating a clean history.

The migration records prior failures in `unattributed_prior_count` without
inferring a cause. It preserves the epoch, start, and existing anchors.
If reverting to an older producer adds counts without updating reasons,
the new version reconciles only that difference as unknown. Reason tests
cover recovery, restart, rollback, bounded retention, and corrupt input.
The MCP validates this contract and omits text and fields outside the
allowlist. This diagnostic covers observations while leaving household
alerting policy to the existing gates. Proven coverage excludes losses before
the producer and interruptions between epochs. HA/MQTT, push arrival, and Eva
execution require their own evidence.

The closed projection at
`maintenance_capabilities.evidence.data.host_observation.passive_timing`
exposes epochs, counters, maxima, and the window without raw IDs or anchors.
Its global acceptance fields remain false. The
[sanitized acceptance record](../../scripts/raspberry-mcp/passive-host-timing.acceptance.json)
distinguishes synthetic replay, MCP transaction, and natural samples.

## Replay and deployment

On the canvas, run reset → healthy (baseline) → failure → confirm (+25 s) →
confirm again (deduplication) → healthy (recovery). Repeat with high CPU, a
missing source, an old report, and an invalid report. Each replay uses the
same functions, decisions, and lifecycle up to
`global_observer_dispatch_guard`, which routes exclusively to the dry-run
terminal. Use the synthetic controls to simulate incidents. The optional
push test is independent of this tab's replay.

For legacy migration, run reset → healthy → inconsistent history.
`host_observer_incidents_v1__test.legacy_history_v1.records` should retain
the original. A repeat leaves one record and adds no failure or recovery
at the global terminal. The test leaves production context intact.

Automated runtime replay can supply a 32-hex-character `_host_test_run_id`.
Reset starts that isolated test context. Later steps advance only with the
same ID. Manual clicks remain available after resetting without an ID.
The ID goes through the same adapters and lifecycle to the shared terminal,
which records `run_id`, `source_flow_id`, and `receipt_sequence` in memory.
Production, delivery tests, and invalid traces produce no receipt.
Duplicate confirmation retains the sequence. Recovery creates the next
receipt. The client waits for fixture, incident, and terminal barriers,
cleans only test keys, and confirms their absence in the persistent store.

The replay goes through measurement with the in-memory state
`host_observer_timing_v1__test`. After healthy, failure, two confirmations,
and recovery, it should count four resource samples and two new systemd
events without double-counting the ring. Reset clears this state and the test
runtime marker while preserving production state. Notification receipts in
this scenario use synthetic future time and carry clock conflict. Delivery
timing remains unmeasured.

Run the automated check with `node nodered/tools/test-host-observer.mjs`.
Canonical test discovery includes it. Coverage includes missing or
conflicting dates, collection failure, alerts and recovery, container
startup without readiness, resources without fresh samples, OOM, cursor,
deduplication, allowlists, and context isolation. The Switch uses a closed
set of supported operators. `null` is the runtime operator, and `isnull`
is unsupported. The first approximate replay missed that error. Forty-two
isolated evaluations of the installed official module and later real
observation supplement the tests. Approximate replay establishes only
the exercised behavior. Full household runtime execution requires its own
evidence.

Regenerate with `npm --prefix nodered run flows:update-host-observer`. Then
validate layout, manual tests, and global coverage. Render and inspect the
canvas. Deployment through the Admin API reuses existing in-memory
authentication, compares revision and hashes, records intent before a
submission, and verifies loaded and persisted state. It deploys changed
nodes without restarting the service. Reconcile an uncertain result without
repeating the submission.

The final route reuses the existing notification hub and sanitized HA
notices. The Events subscription and its budget are unchanged.
`budget_held` continues to prevent additional delivery in that window.
Alert creation needs separate evidence of webhook acceptance and Eva
execution. The new report is exposed by
`maintenance_capabilities.evidence.data.host_observation`, with a closed
projection and acceptance in the real client. Full latency, a powered-off
PC, and 24-hour coverage still have independent gates.

To stop new decisions, disable only the tab through an authenticated
revision and preserve context, incidents, and receipts. The passive
producer may continue. To remove the tab from the project, also update
the generator, test policy, and global coverage. Preserve production intents
and context when reconciling uncertain effects.

See the sanitized deployment and natural ingestion evidence in
[nodered-integration.acceptance.json](../../scripts/host-observation/nodered-integration.acceptance.json).

See
[nodered-controlled-deployment.acceptance.json](../../scripts/raspberry-mcp/nodered-controlled-deployment.acceptance.json)
for MCP apply, rollback, and reapply evidence with correlated native replay.
Natural events, latency, the PC gate, and 24-hour coverage still need their
own evidence.
