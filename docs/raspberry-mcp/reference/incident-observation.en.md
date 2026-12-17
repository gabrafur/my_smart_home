# Incident observation on the Raspberry

[Português (primary)](incident-observation.md) · [English](incident-observation.en.md)

The effective catalog comes from `tools/list` of a new connection. Check the
publication on the connector used for the call. The historical maintenance
table and the operation admission state have their own purposes. A listed tool
may return partial data, a refusal or a missing source.

## Timeline

`incident_timeline_read` takes `host: raspberry`, `window_end` in UTC and
`window_minutes` of 15, 60 or 240. The end of the window must be within the
last 24 hours. The answer orders the times given by the sources, with coverage
per origin:

| Source | Evidence | Limit |
| --- | --- | --- |
| Home Assistant Recorder | Starts kept in the cycle index | A Recorder start has its own time and attributes no cause |
| Node-RED | First page of classified log groups in the window | Remaining groups, sample and unclassified lines declared |
| Zigbee | Times and counts of retained drops | No device names, complete observation duration or RF diagnosis |
| Host | Docker and systemd events in the ring, recent resource sample | Evictions, stream state and clock stability declared |
| Backups | Last verified protected copy and last isolated test | Each step has its own time, bound by fingerprint when available |

The timeline does not estimate cause from proximity. The logs of a recreated
container may lose earlier events. The observer's ring is volatile. The
Recorder provides its own times, including when an older transition has already
left the ring. `log_summary` assumes `offset: 0` on the first page and keeps the
pagination anchors on the others.

`ha_history_read.interval_coverage` states the queried start and end, the
stretch before the first returned state and any invalid lines. The intervals
reflect the state continuity inferred from the record. The durations of
observed, unavailable, unknown and hidden state stay separate. For the
Raspberry load metric, the answer may include the oldest record confirmed by
the Recorder index, with the check's timestamp. The period API does not give
the oldest retained date for other entities. A gap without a removal receipt
gets no presumed cause.

## Infrastructure reads

| `infrastructure_read.view` | Evidence |
| --- | --- |
| `host` | Producer time, observed metrics, clock and ring coverage |
| `scheduled_jobs` | Last trigger and next time of the reviewed systemd timers. The last trigger does not prove success |
| `nodered_comparison` | Canonical SHA-256 loaded and saved. The calculation includes the order of the nodes in the list. `different` asks for an investigation of the configuration and, by itself, does not prove a functional change. The answer gives `not_comparable` if the runtime does not answer or the saved source changes during the read |
| `recorder_cycle` | Last cycle of the flow with a persistent marker and the result of the queue check. A queued repack still needs its own confirmation |
| `nodered_simulation` | Synthetic scenarios `queue_ready`, `queue_pending`, `metrics_missing` and `below_threshold`. The result goes through the real Recorder gate with isolated context and `dispatched: false` |
| `storage_trends` | Up to 48 recent swap samples and the limited SD latency history produced by the existing guardian |
| `backup_lineage` | Capture time, remote verification and isolated restore. The binding requires a fingerprint on both receipts |
| `eap650` | Code `no_authorized_passive_omada_source` while there is no specific, authorized source for the access point |
| `automation_runs` | Last persisted run of the external lighting, with a verdict per target from the Zigbee2MQTT logs (see below) |
| `mqtt_probe` | Last isolated functional test of Mosquitto (see below), with freshness decided by the producer |
| `flow_proofs` | The same proof model as the lighting applied to the alarm, the gate notice and the Zigbee monitor (see below) |
| `location_reserve` | Availability, clocks, freshness and location decision for two anonymous roles |
| `restore_linkage` | Fingerprint (`bundle_sha256`) of the last protected offsite backup against the one of the bundle used in the last isolated restore test |

The Node-RED comparison uses the file saved in the canonical volume. The
simulation covers only the retention repack gate. It uses fixed synthetic
inputs, opens no connections and writes no runtime state. The Zigbee tools stay
passive. The stored signal value gets no date from another event's time. Cached
battery, route incidents and drops report independent observations. None of
them identifies by itself the cause of an offline device.

`events_delivery_receipt_read` takes the opaque reference `batch_id` obtained in
`events_status` for the same authenticated identity. The indexed search
confirms the retained members and the transport result. An accepted webhook
leaves the processing and the assistant's result unknown until there are
independent receipts that can be correlated. Showing up in Recents requires
reading the Desktop interface and is not inferred from task records or from the
project binding.

The registered client package's worker does not have the `delivery_receipt`
method and answers `event_request_refused`. In that case the route uses the
`latest_delivery_receipt` from the same worker's `status` (same registry query)
and adds `served_from_latest_status_receipt` to the coverage. A `batch_id` that
is not the latest batch comes back as `delivery_receipt_batch_not_latest`. The
search for old batches comes back when a new client package brings the method
(see `task-control.md`).

### Location reserve (`location_reserve`)

`infrastructure_read` accepts `{"host":"raspberry","view":"location_reserve"}`.
The broker queries only six fixed Home Assistant aliases. It returns
`resident_primary` and `resident_secondary`, each with `companion_app` and
`icloud`. The generic states and history catalog keeps the same scope.

- `location_observed_at` is the observation clock. For iCloud, the binding uses
  the Find My timestamp when available and may keep an earlier observation. For
  the App, the clock is the change of position observed by HA, which may be an
  estimate and is not equivalent to a GPS timestamp delivered by the device.
- `source_reported_at` is the source's report kept in the binding. The ages are
  calculated separately. A republication may advance the time of the report or
  of the publication in HA. The position's age always uses
  `location_observed_at`.
- The limits come from the canonical Node-RED publication. Diagnostic
  eligibility uses availability, the age of both clocks and the position's
  quality. To associate the quality indicator with the positions read, both
  clocks must match to the millisecond precision used by Node-RED. Gaps return
  `unknown` with a static code. This diagnosis keeps the existing selection.
- `decision` is the canonical publication observed in HA, with source, reason
  and the `reported_at` given by HA. `gps_position_published` tells a usable GPS
  position apart from a canonical state that Node-RED marked as current.
  `last_persisted_decision` comes straight from the Node-RED context and holds
  the time of the last recorded decision, which may change before or after the
  HA record. That context keeps source and position, without the reason. The
  read does not combine the times of the two pieces of evidence as if they were
  the same event.

`localizacao_pessoas` ranks the two sources by freshness, quality, time and
precision. On a full tie, the App comes first. A fresh iCloud can win even with
a fresh App. The publisher marks the output unavailable if the chosen candidate
is stale or unavailable, although the decision may still keep the source's
label. `contexto_chegadas` rejects context snapshots older than its cache. The
earlier selector may choose an older observation; in `localizacao_pessoas`, that
step back does not advance the arrival reference.

**Isolated acceptance.** Run `node nodered/tools/test-canonical-location-flow.mjs`
and `node nodered/tools/test-arrival-context-flow.mjs`. Both exercise the
published functions in memory, without an MQTT broker or HA services. The
broker tests use only synthetic data.

**Acceptance with the view deployed.** Confirm the option in `tools/list` on a
new connection of the approved connector. Record a passive reference read and
wait for the natural cycle. A new iCloud position requires a
`location_observed_at` later than the reference and the start of the
acceptance, with a compatible `source_reported_at`. On a restart or doubt about
the clock's origin, confirm the binding in HA and wait for another passive
advance. A real switch decision requires a canonical publication or a persisted
decision choosing iCloud. To prove GPS delivery through the canonical route,
also check `gps_position_published` in the publication.

**Deployment and rollback.** The view uses the infrastructure route and the two
already isolated brokers. Publication requires an approved route for these
three files and for updating the connector's schema, if it keeps a fixed
catalog. The sealed iCloud adapter update route has another scope. Before an
approved deployment, record hashes and copies of the three installed files and
the connector's schema. To roll back, check the hashes of the installed
candidate, restore those versions through the same route and reread
`tools/list` and an existing view. If there is a divergence, keep the concurrent
changes and resolve the conflict before restoring.

### External lighting runs (`automation_runs`, 04/12/2026)

The owner's request: prove whether the flow switched the right lamps, without
switching anything to test. The read only uses files already written: the
persistent Node-RED context (last `pending` and the flow's confirmation), the
targets of the check node in the deployed `flows.json` and the rotated
Zigbee2MQTT logs. No command goes out.

- The run carries `operation_id`, `issued_at`, `expected` and
  `observation_complete` (false until 10 min after the command). Since
  05/12/2026 the flow records `trigger` (`sunset`, `sunrise` or `manual`) and
  the read returns `trigger_reason: recorded_by_flow`. Earlier runs, or ones
  with an origin outside that list, stay with `trigger: null`
  (`not_recorded_by_flow` or `flow_source_outside_known_triggers`); the read
  never deduces the trigger from the time.
- `command_evidence` is `zigbee2mqtt_set_receipt_not_logged`. Zigbee2MQTT does not
  log each accepted `set`, and the reports examined here carry no flow operation ID.
- The `verdict` field uses four outcomes per target.
  - `changed_state` records a transition in reports, with the expected state as the
    latest report in the 60 s window. `state_change_attribution` stays `unproven` even
    when the flow recorded a reading in the expected state.
  - `already_expected` indicates that the target had previously reported the expected
    state and repeated it during the window. `previous_basis` indicates that the earlier
    report may be a republished cache value.
  - `failed` indicates a radio failure for the same direction (`on` or `off`) without
    a final report of the expected state, or a final report of the opposite state within
    the window.
  - `insufficient_evidence` indicates a missing earlier report, a missing in-window report
    or an opposite report with unknown order relative to the issue time.
  The log has one-second resolution. A `reported_at` in the issue second does not establish
  event order. `state_after_window` keeps the latest report between 60 s and 10 min as a
  subsequent observation without affecting the operation verdict.
- While the operation has no per-target result, `flow_confirmation` reflects
  the capture of the Home Assistant confirmation (`failed`, `incident_open`,
  `awaiting_fresh_report`). `failed` and `incident_open` describe the policy for
  a divergence in the state reported to Home Assistant. In that case,
  `flow_outcome` can be `succeeded`, `failed`,
  `inconclusive_awaiting_fresh_report` (the expectation stayed open, which is
  not success), `not_recorded_for_this_operation` or `unknown`.
  `flow_confirmation_disagrees_with_device_evidence` is only true when the flow
  concluded success and a target has a `failed` verdict.
- `flow_confirmation_snapshot` keeps the capture of the same operation, with
  `source`, `scope: home_assistant_confirmation`, the producer's `observed_at`
  and `age_seconds` at read time. If the old record has no valid time, both
  time fields stay null. `role` is `outcome_fallback` while the capture is the
  summary's source and `historical` when there is a closed result. In that
  last case `flow_confirmation` stays null.
- Since 05/12/2026 the flow itself closes a result per lamp
  (`external_operation_result_v1`) and the read projects it in
  `flow_target_result`, with a closed vocabulary: `outcome` (`target_failure`,
  `target_mismatch`, `all_confirmed`, `active_confirmed`, `partial_evidence`), `close_reason`
  (`all_targets_concluded`, `deadline`, `runtime_restarted`), `closed_at`,
  `notice` (`none`, `failure_notice`, `out_of_service`, `duplicate_of_open_incident`,
  `dismissed_after_targets_confirmed`), `command_repeated` (always false) and,
  per target, `verdict` (`confirmed`, `failed`, `mismatch`, `no_report`),
  `reason` and `failure_code` (`nwk_no_route`, `mac_no_ack`, …). With a closed
  result, `flow_outcome` becomes `closed_<outcome>`. `flow_outcome_source`
  identifies the source used (`external_operation_result_v1`,
  `external_confirmation_incident_v1` or null without a record). A
  `closed_all_confirmed` contradicted by a target with `failed` turns on
  `flow_confirmation_disagrees_with_device_evidence`. A result of another
  operation or outside the vocabulary is ignored.
- In `infrastructure_read`, use `host=raspberry`, `view=automation_runs` and optionally
  `target=<device>` for one service record and its events. Without a filter,
  `target_service.by_target` and `target_service.events` project Node-RED's
  `external_service_v1`. Missing records mean unknown. The MCP never counts.
  `flow_target_result.summary` separates active, confirmed, newly failed and
  out-of-service targets while the raw verdict preserves the radio cause.
- Check entry and return by episode ID in the flow, then in the MCP response.
  Separately correlate the HA notice update or removal with the native
  `ha_notification` batch using `events_delivery_receipt_read`. Removing a notice
  cannot establish a return. Without a matching receipt delivery stays pending.
- `unattributed_state_changes_24h` keeps changes of the targets outside the
  confirmation window, without a presumed cause.
- Retention: only the last operation. The flow deletes the expectation
  (`external_pending_v1`) as soon as it concludes; since 05/12/2026 the command
  also writes `external_last_operation_v1` (operation, time, expected state and
  trigger), which the confirmation neither reads nor deletes. The read uses the
  most recent among that record, the expectation and the closed result (which
  keeps the operation even when the command is older than the durable record).
  Old runs are not rebuilt.

### MQTT functional test (`mqtt_probe`, 05/12/2026)

`raspberry-mqtt-probe.timer` runs `scripts/mqtt-probe/` with its own broker
user, confined by the ACL (`mosquitto/config/acl.txt`) to the probe topics.
Each run connects, publishes and receives with QoS 1 and confirms that a device
topic is denied to that user. The result (`ok`, `failed` with the step,
`isolation_not_proven`) and the time are in `/run/raspberry-mqtt-probe/`. In
`household_status_read`, `mosquitto` becomes `running_functional_probe_ok` with
high certainty; a failure is `critical`, an old result or unproven isolation is
`attention`. Without the probe, it goes back to reading only the container.

### Proof of the critical flows (`flow_proofs`, 05/12/2026)

The `critical_flow_records` view of the diagnostic broker projects, with closed
fields, the last decision each flow persisted in the Node-RED context: the
alarm's desired state, the gate relay pulse, the Zigbee monitor's drop and
recovery. The internal, unlisted tool `ha_flow_evidence_read` of the states
broker reads the Recorder transitions in a fixed window around that anchor
(security panel -120/+900 s, gate relay -30/+60 s, Zigbee2MQTT bridge
-900/+120 s), with a closed vocabulary.

| Flow | Confirmed when | Limit |
| --- | --- | --- |
| Alarm | The panel ends the window in the decided state | A state already equal before the decision is `panel_already_in_desired_state`; changed afterwards is unattributed |
| Gate | The relay turns on between -2 s and +10 s of the pulse and turns off right after | Without a position sensor, the gate opening cannot be proven (`not_observable_no_position_sensor`) |
| Zigbee monitor | The bridge drops in the drop's window and comes back, after that drop, near the recovery | Proximity in time is not cause (`time_proximity_is_not_causation`) |

The same view also returns `vehicle_remote_command`: the ten most recent
vehicle remote-command attempts, each with `attempt_id`, origin, command,
binding, `command_result`, the Node-RED receipt and the Home Assistant result
(stage and times only, no reason text) and the notice state
(`none`, `sent_to_hub`, `dry_run`) with its trigger source. It is a record, not
a Recorder proof.

An anchor older than the Recorder's 7 days becomes `insufficient_evidence` with
`decision_older_than_recorder_window_7d`. Nothing is switched to test; the
proof uses the next natural run.

### Link between backup and restore test (`restore_linkage`, 05/12/2026)

Reads the projected 0644 receipts of `.local-state/offsite-backup-evidence/`
with a closed list of keys. `restore_test_covers_latest_backup` requires the
same `bundle_sha256` in both; `restore_test_covers_an_older_bundle`,
`restore_test_bundle_unidentified` (a receipt older than the fingerprint
record) and `last_restore_test_failed` are the other results. The reason goes
into `offsite_backup` of the household state without changing the backup's
state. An isolated file restore is not a full recovery.

## Household state per component

`household_status_read` (02/12/2026) composes, in a single read, the existing
read-only tools: `service_health`, `host_diagnostics`, `ha_states_read`,
`backup_results`, `events_status` and `zigbee_devices_read`. Each component
(`host`, `homeassistant`, `nodered`, `mosquitto`, `zigbee2mqtt`,
`zigbee_coordinator`, `router`, `git_backup`, `offsite_backup`,
`assistant_events`, `zigbee`, `zigbee_routers`, `collectors`) carries `state`
(`ok`, `attention`, `critical` or `unknown`), `reasons`, `certainty`, `source`,
`observed_at`/`age_seconds` and `dependencies`; `overall` is the worst state and
`cause_inferred` is always false.

The route creates no limits of its own. The host uses the
`binary_sensor.raspberry_pi_*_warning`/`_critical` sensors of Home Assistant's
`raspberry_pi_system_health` package, including undervoltage and throttling
(`hardware`), and brings `sensor.raspberry_pi_throttled_hex` when `vcgencmd` is
not available to the unprivileged broker. If neither source has the bits
(`throttled_hex` = `not_supported`), the `hardware` sensors are left out, the
reason `throttling_not_observable` appears and certainty drops to medium: `off`
without bits does not prove the absence of throttling. Backups use the
cadence-based freshness of the `backup_results` producer. An unreadable source
stays `unknown`, never `ok`. A `running` service without a healthcheck is `ok`
with medium certainty.

The operations broker locks without waiting. If the client makes another call
in parallel (Eva does that), a source comes back `operation_unavailable`; the
route waits 1.5 s and reads that source once more, read-only
(`sources_retried_once`). A source that stays unreadable shows in
`sources_unavailable` with a static code. Without `host_diagnostics`, the host
carries the reason `host_diagnostics_<code>`, empty facts and at most medium
certainty (03/12/2026).

### Zigbee2MQTT, coordinator and router (03/12/2026)

Three new components follow the same rule: each decision stays with its
producer.

- `zigbee2mqtt`: the bridge's MQTT connection state
  (`binary_sensor.zigbee2mqtt_bridge_connection_state`) and the network phase of
  the Node-RED Zigbee monitor. A disconnected bridge or an `offline` phase is
  `critical`; an open network incident is `attention`. Without the monitor, a
  connected bridge stays `ok` with medium certainty. The facts carry version,
  last start, phase, last drop/recovery, open route incidents and log counts of
  the last 24 h.
- `zigbee_coordinator`: the path scan Node-RED runs every hour answers whether
  the coordinator is serving. The scan must be `ok` and no older than twice the
  interval of the producer's policy
  (`zigbee_path_policy_v1.scan_interval_min`). Adapter errors in the log of the
  last 24 h give `attention`. The facts carry the firmware read at the last
  start and the time of the last coordinator backup. Only the mtime of the
  backup is read, because the file holds the network key.
- `router`: `sensor.roteador_internet` (`conectada` → `ok`, `desconectada` →
  `critical`). Freshness is decided by `router_status.py`: an old file becomes
  `unavailable`, which here is `unknown`. Wi-Fi channels, ports with link and
  clients go in as facts.

- `zigbee_routers`: the Zigbee mesh routers (`Router` devices of
  `zigbee_devices_read`), with Zigbee2MQTT's own availability. Any offline →
  `attention` (`routers_offline`, with the names); all online → `ok`; no router
  read or unknown availability → `unknown`. Until the test
  EVA-MCP-20261203-D the counts lived inside the `zigbee` component and Eva did
  not recognize them as the router's status.

- `collectors` (05/12/2026): the freshness of each collector that feeds these
  reads, the open maintenance incidents and the recovery operations waiting for
  the owner, read from the `collector_recovery` incident ledger (see
  `collector-recovery.md`).

The details come from `infrastructure_read view=zigbee_network`, the internal
`zigbee_network` view of the diagnostic broker. It sends no command to
Zigbee2MQTT and exposes no device address.

## Deployment and verification

The existing observer runs the indexed Recorder query with a read-only
connection. On a missing index, deadline or unreachable source, the observation
stays unknown. The query and the fixed timer inventory run at a limited
cadence. The backup keeps the private receipt and publishes only approved
verification fields in `.local-state/offsite-backup-evidence`, with the
directory owned by the producer. Old receipts without a fingerprint can
establish times, but do not identify the restored copy.

Install the route and the read modules alongside the existing MCP chain,
without copying the Raspberry's manifests, permissions or credentials. Changes
to sealed dependencies require updating the matching pins, keeping identity,
scope and receipts. After the files are published, check the socket read and,
separately, refresh the catalog in the Eva client and confirm the run through
the server's receipt.
