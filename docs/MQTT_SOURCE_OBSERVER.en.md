# Native MQTT metadata observation

[Português (primary)](MQTT_SOURCE_OBSERVER.md) · [English](MQTT_SOURCE_OBSERVER.en.md)

This candidate implementation is disabled by default. Publishing the source
leaves the reader uninstalled, the plugin unloaded and MCP permissions
unchanged. Installation still requires a sealed package with apply, query,
revoke and rollback procedures, as well as specific approval from the owner.
Renewing an existing administrative authorization leaves this new permanent
access unauthorized.

## Scope and architecture

The plugin observes seven classes: `publish_in`, `publish_out`, `connect`,
`disconnect`, `subscribe`, `unsubscribe` and `client_offline`. Callbacks leave
`event_data` untouched, so they collect no topic, payload, client identity,
credentials or household content. A counter alone cannot account for all Home
Assistant events or prove notification delivery or assistant execution.

```mermaid
flowchart LR
  B[Plugin no broker] -->|datagrama não bloqueante| S[Socket mantido pelo gerenciador]
  S --> R[Leitor Root: verificar e persistir]
  R -->|relatório sanitizado| N[Política visual no Node-RED]
  N --> C[Persistir estado do consumidor]
  C -->|ACK após fsync| R
```

The producer uses `CLOCK_BOOTTIME`, a sequence number, cumulative counts and a
bounded buffer. Losses, send failures and unknown clocks remain explicit.
The reader verifies kernel-supplied credentials, the exact container, the
process, the executable, the identity of the mapped plugin file and the clock
domain. This verifies files and process bindings. It cannot attest to every
instruction executed in the broker's memory.

The production reader requires `SO_PASSPIDFD` and a single kernel-supplied
`SCM_PIDFD` alongside the credentials. It requires 64-bit Linux with `pidfs`.
An incompatible kernel blocks startup and the reader refuses to rely on a
numeric PID alone. While the sender is alive, each message repeats the process,
file and clock checks and compares the received pidfd's identifier with that of
the opened process. The reader retains just one pidfd for the last verified
source.

After the sender exits, a queued message can use this binding only if the pidfd
identifies the same previously verified task, with the same credentials and
clock domain. A source that exited before its first verification, a different
task, a missing descriptor or a reader replacement leaves the binding
unknown. The cache is held in memory only and cannot account for code changes
after the last verification. An identity failure discards the cached binding.
Only a fresh check with the source alive can recreate it. The reader closes
received descriptors even for invalid or truncated messages. This identification
makes it possible to verify a terminal message that remained queued after
process exit. Identity alone cannot prove shutdown.

Primary references are the [Linux socket UAPI](https://github.com/torvalds/linux/blob/v6.18/include/uapi/asm-generic/socket.h),
[task identity in pidfs](https://github.com/torvalds/linux/blob/v6.18/fs/pidfs.c)
and [SCM_PIDFD delivery](https://github.com/torvalds/linux/blob/v6.18/net/core/scm.c).

The manager retains the socket when the reader process is replaced. The new
process opens the same SQLite database, preserves the queue and adds the
`reader_restart` fault. Historical uncertainty survives a restart. The queue
has finite capacity, so this mechanism cannot guarantee lossless operation
during a stop of arbitrary length.

The `final` boolean, introduced in source protocol `v: 2`, remains in `v: 3`.
The plugin only tries to send it as true after closing collection, unregistering
all callbacks, acquiring the lock without waiting and confirming that every
earlier callback has finished. An atomic entry counter and gate ordering
prevent a callback paused before the lock from appearing absent. An entry
after closure collects no events. Unregistration failure, contention,
revocation, a missing clock or a lost datagram leave shutdown unproven. The
broker never waits for the reader or its ACK.

Protocol `v: 3` adds `covered_before_ns`. This watermark states that all
callbacks with timestamps before its value have already been counted. A send
timestamp alone cannot prove this because another callback might have obtained
its timestamp and paused before registering the event. The producer drains
pending drops after reading the clock and checks the entry counter before the
atomic accumulators. Unresolved concurrency yields an absent watermark,
without waiting. During shutdown, the plugin reads the watermark before closing
collection and leaves the later send timestamp outside its coverage.

Accounting state `version: 4` accepts earlier records in versions 2 and 3
and preserves counters, faults and unknown tails. `source_closed` records only
the accepted closure of that source. The next source adds no unknown tail when
the previous source was verifiably closed. Earlier uncertainties remain. An
exact duplicate of the terminal frame is idempotent. The reader refuses any
other message from that source after the terminal. The reader still accepts
source protocols `v: 1` and `v: 2` without inventing coverage watermarks for them,
and refuses a version downgrade within the same source. The last known
watermark remains valid when another frame from the same source carries no
advance. It never carries over to another source. Closure covers the collection
callbacks only. The wider broker, Home Assistant and assistant are outside
that coverage.

Closure alone cannot establish lossless operation or a 24-hour window. Those
decisions continue to depend on the counters, clock domains, durable consumer
receipts and canonical policy in Node-RED.

Version 2 of the reader status publishes the current source, its coverage
watermark and whether the kernel-verified task exists. After reader restart,
data loaded from SQLite becomes the current source only after new verified
input. The reader still accepts the prior status version with an absent horizon.
Consumer receipts include the ACK's BOOTTIME timestamp and its clock domain.
The canvas still decides age and thresholds.

In the [pinned upstream revision](https://github.com/eclipse-mosquitto/mosquitto/blob/99fa50f30e325609394c324c8ff71cfbbe95d8ab/src/mosquitto.c),
`post_shutdown_cleanup` cleans up clients and the database before unloading
plugins. That proof covers this shutdown path. A live reload, a different
binary or processes that might have existed between two sources fall outside
it. A transition without a correlated maintenance receipt leaves continuous
coverage unproven.

The `observacao_mqtt_nativa` tab handles configuration, normalization,
authorization, reader age, integrity and latency decisions, deduplication and
the final gate. The default is `enabled: false`, with an event limit of
10,000 ms. The read interval is 2 s. Canvas switch nodes perform operational
comparisons. Python and the CLI validate facts, files and the protocol.
Dashboards consume the policy results directly.

## Contracts and fixed paths

| Component | Path or contract |
| --- | --- |
| Sealed root code | `/opt/raspberry-mqtt-observation/` |
| Private root state | `/var/lib/raspberry-mqtt-observation/`, `0:0`, mode `0700` |
| Socket | `/run/raspberry-mqtt-observation/source.sock`, `0:1883`, mode `0620` |
| Plugin loaded into the broker | `/mosquitto/metadata/observer.so`, root-owned read-only file |
| Report for Node-RED | `/mnt/data/docker/nodered/.mqtt-source-observer-report/`, `0:1000`, mode `0750` |
| Consumer state and ACK | `/mnt/data/docker/nodered/.mqtt-source-observer-consumer/`, `1000:1000`, mode `0700` |
| Consumer adapter | `/data/tools/mqtt-source-observation/consumer-command.sh` |

These IDs are execution roles in the current candidate package. Another
environment requires a fresh review of identities, image, binary and mount.
Changing an ID in the MCP alone is insufficient.

The report encodes integers as decimal strings to prevent loss of precision in
JavaScript. Closed schemas reject extra fields and ambiguous formats. The
consumer prepares a proposal without writing an ACK. The canvas observes the
facts and requests the exact commit. The CLI uses `flock` and compares the base
state, then writes and syncs the state before publishing the ACK. The reader
measures the upper bound until it sees that durable ACK. Eva processing time
falls outside the measurement.

The adapter also accepts a closed checkpoint produced by the canvas for the
observation window. It writes this checkpoint to the same `state.json` as the
counters, syncing the file and directory before the ACK. Preparation returns
the last durable checkpoint as stored, independently of elapsed time. The
checkpoint binds the exact proposal, receipt and confirmed totals to a sequence
and hash of the prior record. Counters, violations, maxima and the closing
boundary cannot move backwards within a window. Opening another window
preserves the previous one in full in a history capped at eight records. When
capacity is exhausted, the consumer rejects the new record and preserves all
existing records.

Consumer state migrates to version 2 only when it receives this checkpoint.
Legacy hexadecimal proposal confirmation remains available in version 1 state.
The adapter rejects it after migration to protect the checkpoint. The new
`c1_…` argument contains size-bounded canonical JSON in base64url, with an
alphabet safe for the fixed command. It rejects paths, commands, extra fields
and free text. Installation must include `canvas_checkpoint.mjs` with the other
consumer modules. A rollback to older code must retain the migrated state.
Leave it in place without converting or silently replacing it.

Group 7 of the canvas decides the window for the seven native MQTT classes.
The visible contract requires 86,400 seconds and at most 10,000 ms latency.
A higher local limit fails acceptance. The starting point is the timestamp of
a verified ACK in the same domain and current source. The complete counters
at that instant form the baseline. Earlier faults remain in history, while the
gates evaluate new deltas, receipt ordering, clock and latencies.

When `covered_before_ns` reaches the start time plus 24 hours, the canvas
fixes the cutoff `{accepted_frames: N, covered_before_ns: T}`. The window stays
`draining` until confirmed counters cover the N frames. The cutoff stands still
while the policy waits. Elapsed time or `emitted_boottime_ns` alone cannot close
the window. Legacy send-based cutoffs remain readable, with coverage
unconfirmed. A source change without correlated maintenance remains `unknown`,
even when the previous tail ended without losses.

The durable projection receives the result only after the CLI confirms the
exact checkpoint hash for the read still in progress. A late response or a
different hash cannot publish an approved window. The projection preserves
finished results. `callback_window` represents that window and its scope, and
classification of the current receipt is independent.

Group 9 receives the explicit intent to start another window while preserving
protocol counters, faults and receipts. It waits for a new verified ACK
boundary from the current source, archives the prior record in full and
consumes the intent only after confirmation of the exact checkpoint. A resume
after fsync and before local intent cleanup preserves the existing window
with that ID. With eight prior records, the intent remains in `capacity` and
all data stays in place. Without a valid boundary, it remains in `waiting` and
a later read can satisfy it. The disabled default still applies to that read.

Version 2 of the checkpoint envelope adds `reader_observation` and
`window_request`. Version 1 records remain readable, and a new confirmation
cannot downgrade a migrated envelope. The current observation includes the
reader-verified clock and source, as well as a random consumer process ID kept
only in memory. The observation can advance while the frozen window result
stays intact. An unverifiable source yields an explicit `null` observation.
An old timestamp carries no indication of current operation.

A new identifier or higher sequence alone cannot prove resumption.
Maintenance coordination must correlate the actual stop and start of the
consumer, a root observation after startup, the durable checkpoint and the
verified broker stop. Maintenance receipts, their integration with backup and
updates and activation of this package still require acceptance. The adapter
retains `full24h_proven: false` even when it stores the canvas decision. A
component window leaves the latency of other residential events, Eva
execution, provider availability and PC autonomy unproven.

The fixed `checkpoint-prepare` and `checkpoint-commit` modes access only the
consumer's own state. They can store a decision of uncertainty after revocation
or unavailability without reading the producer report or creating, replaying
or updating an ACK. Their proposals have a domain and base-state comparison
separate from producer confirmation. They require existing history. Writing
this metadata grants neither new source access nor permission for a
residential effect.

If source preparation fails and the consumer's own history is still valid,
the CLI can return a separate proposal from that history. The fallback depends
on existing history and leaves the source unread and new producer data
unconfirmed. It lets the canvas persist uncertainty through its appropriate
final effect route. That route also goes through the `test_mode` gate. In a
test, the `checkpoint-commit` command remains unexecuted.

For manual replay, use `0 reset` before each sequence. In group 8, run
`start` → `pending` → `drain`. The second step must keep waiting, and the
third completes only the synthetic window. For each failure, repeat reset →
start → `source_unknown`, `epoch`, `clock`, `policy`, `gap`, `over`, `fault`
`legacy`, `missing`, `timing_unknown`, `reader_denied` or `reader_stale`.
The same gates and encoding reach the shared dry-run terminal with
`simulated: true` and `dispatched: false`. Synthetic facts advance 24 hours with
the duration contract intact. The replay provides only synthetic evidence for
the 24-hour window. Serialization uses only Node.js's built-in `crypto`
module, with no npm installation or network call.

After reset → start → pending → drain, use `restart` to check archiving of
the completed window. Use `restart_wait` to keep the intent pending and then
`drain` to supply the next ACK boundary. Use `capacity` to simulate a full
history and verify its preservation. These controls use group 9's same intent
input in the test namespace.

`no_events`, `no_new_receipt`, `busy`, `disabled` and `unknown` are distinct
results. Silence leaves recovery unconfirmed. Age requires explicit correlation
of the reader boot domain with Node.js `CLOCK_MONOTONIC`. A mismatched domain,
future timestamp or missing age remains unknown.

## Provenance and build

The SDK is pinned to Mosquitto 2.1.2, commit
`99fa50f30e325609394c324c8ff71cfbbe95d8ab`, tag object
`691eab38b43c16235251bf4a4c83b2b29195ba76`.
The [source manifest](../scripts/raspberry-mcp/runtime-source/mqtt-observation/native/sdk-manifest.json)
records the seven official files, the size, SHA-256 and Git object of each.
Headers stay upstream and unmodified. The preparation tool verifies their
bytes before making the build context available. It preserves the SDK
licenses and notices with the choice `EPL-2.0 OR BSD-3-Clause`. The original
observer code uses the project license.

Prepare without `sudo` in a new directory.

```sh
python3 scripts/raspberry-mcp/runtime-source/mqtt-observation/native/prepare_build.py \
  /tmp/mqtt-observer-build
```

This downloads only the seven pinned files and copies the sources and licenses
to that context. Build, installation, Docker access and service restarts are
outside this step. The Dockerfile exports `observer.so`, the fault harness
and the licenses. Its ARM64 base is pinned to the image actually used in the
isolated tests. The build receipt still needs compiler and package versions.
Future byte-for-byte reproducibility remains unverified.

Before installation, run the harness in its own container with no network, no
residential mounts and process limits. Revalidate the ABI, broker binary,
licenses, plugin SHA and broker behavior with the artifact to be installed.
A build on another architecture requires fresh native validation.

## Installation and updates

The sealed package must expose the following steps for review before approval.

1. Check the current image and container, binary, plugin, owners, modes,
   mounts, configuration baseline and existing files by comparing hashes.
2. Install the immutable root code, directories and reviewed units. The normal
   service refuses a missing SQLite database. Approved bootstrap is a separate
   and exclusive action.
3. Create a closed `mqtt_metadata_seven_classes_v1` authorization with approval
   for the source binding and explicit expiration or approved `null`. Policy
   and binding are fixed outside the MCP tools' free parameters.
4. Prepare the IPC mount and plugin configuration while preserving existing
   data, authentication and ACLs. Mosquitto loads plugins on startup.
   `SIGHUP` cannot install this plugin. A mount change requires recreating only
   the broker, with backup and rollback already prepared.
5. Validate the socket and reader before the broker, then observe natural
   traffic, consumers, persistence and ACKs. Enable the canvas policy only
   within the corresponding approval.
6. Expose only the approved sanitized projection to MCP and verify an actual
   call. The current sources, catalog or a healthy container alone cannot
   satisfy this step.

The candidate units use `LimitAS=134217728`, `CPUQuota=10%`, lowered priority,
`NoNewPrivileges` and only `CHOWN`, `DAC_READ_SEARCH` and `SYS_PTRACE` in their
capability set. The isolated capability check leaves the full systemd
isolation profile unverified. Docker's `--memory` limit alone cannot prove
effective enforcement when the host lacks the memory controller. Node.js's
maximum heap size leaves RSS without its own hard limit.

Recreating the container changes its binding. Detectable updates must go
through `atualizacoes_diarias`. Audit the candidate, preserve the configuration,
revalidate the ABI and mapped file, apply the exact binding using comparison
and observe a native cycle. The reader requires the exact container binding
and leaves changes to it explicit. Integrating this stage into the updater
and completing the sealed installer are still required for activation.

The `deployment_files.py` component prepares the transaction for the
package's static files. Its closed catalog covers 51 destinations, comprising
32 root modules, nine consumer modules and ten unit, configuration, plugin and
license files. Credentials, authorization, source binding and application data
are outside the catalog. The component records durable intent before each
write, checks the previous and subsequent hashes and refuses to replay an
interrupted application. It presents old receipts separately from current file
verification. Rollback preserves concurrent edits and retains backups. The
observation handle makes no missing lock and accepts no mutations.

This component handles static files only, leaving Docker, systemd and the
rest of installation to orchestration. Approved orchestration must close
collection, stop the new reader and restore the broker before rolling back the
static files. Read-only mounts, broker recreation, the new binding before
startup, canvas activation and MCP projection still require their own package
integration and validation.

### Maintenance receipts

`maintenance_journal.py` keeps typed facts in a root-owned snapshot with mode
`0600`, using the same transaction lock, atomic writes and fsync. Each
operation binds the approval, ID, BOOTTIME domain, sequence and hash of the
previous record. The active set holds up to 16 operations. When space is
needed, `maintenance_archive.py` preserves an operation closed as `complete`,
`cancelled` or `rescued` in an immutable root-owned file, confirms its bytes
and publishes the index before removing it from the active set. Uncertain or
`failed` operations stay active and cannot free a slot for another maintenance
operation. The v2 active file anchors the index prefix hash and length. A
missing or rolled-back index blocks new IDs. If the index was published before
an interruption, reconciliation requires an exactly matching active copy.

IDs and complete chains remain queryable after restart and approval rotation.
An archived ID cannot start a new operation. At the limit of 4,096 archived
operations, the system blocks new admissions while retaining history and
counters. Each archive file is limited to 64 KiB. An exact replay of an active
operation returns the same receipt without repeating the effect. The journal
rejects divergence, out-of-order sequences and continuation of terminated
operations. Historical archive damage must leave the system able to record
facts for an active operation needed to restore household availability.

`Journal.history_files()` returns the active snapshot, index, each archived
chain and existing plan, rescue, binding and policy receipts linked to their
IDs. It reads incrementally under the same lock, without reloading the whole
history for each file. The consumer must exhaust the generator and confirm
success before publishing the backup. Only the complete list can form a
verified snapshot. Authorizations, current policies, prepared requests,
locks and arbitrary sources remain outside this output. Historical receipts
may contain old policy bytes as evidence only. Those bytes cannot authorize
restoring a policy or reopening collection. Protected transport and restoration
into a historical namespace are described below. Their operational installation
and authorization remain separate from publication of the code.

The record includes the armed window, intents preceding the effects, source
stop and closure, ACK-confirmed cutoff, consumer stop and start, root
observation after startup and the new source with its binding and epoch.
The file preserves intents after a response failure. An uncertain result
requires reconciliation. A new authorization cannot continue an old operation.

`correlation_facts` exposes comparisons of bindings, epochs, clocks, counters,
ACKs and consumer observations. Acceptance of continuity requires additional
evidence, since JSON and hashes alone cannot attest to an actual stop or
authenticate the source. The approved executor must observe the real
processes and files and record intent before sending each effect. Node-RED
remains responsible for the operational gates. This module is limited to
recording and correlation, with no CLI, Docker, service control, schedule or
retries.

The candidate controller `maintenance_controller.py` accepts exactly four
fixed commands, to stop the source, stop the consumer, start the consumer
and start the source. Each effect requires durable intent, a sealed binding,
and a fresh identity and state check at the final boundary. Repeating a request
with existing intent allows only observation of the result. An unresolved
prior operation remains blocking even under a different ID. The controller is
used through its API and has no CLI or scheduler.

`maintenance_backend.py` verifies root and consumer code hashes, approval and
expiration, the live reader process by PID and start ticks and both container
identities. Inspection selects lifecycle fields before receiving bytes. It
requests neither environment data nor health check logs. The fixed offline
codec validates the stopped consumer without starting it for a checkpoint.

Active authorization also checks `revoked` in the runtime directory pinned
by the entrypoint. It uses the root gate descriptor, checks the directory
binding before and after reading, and rejects an invalid marker or a missing
or replaced directory. This check leaves `refresh` uncalled, markers
untouched and the grant unchanged. After external container inspection, the
executor revalidates policy, grant, revocation and installed code before
issuing the command. This covers revocations after intent or during inspection.
The static integrity check remains separate from active authority. Backing up
existing data and restoring availability retain their own profiles.

The [acceptance test for revocation at the final boundary](../scripts/raspberry-mcp/mqtt-maintenance-revocation.acceptance.json)
records 389 root tests and an exercise with real commands in two dedicated
guard containers. The four nominal commands succeeded, and both revocations
prevented dispatch. The helper had no network or Docker socket. A test bridge
permitted only inspect, stop and start for its two IDs. The subsequent closed
backup preserved the grant and restored history with the ID consumed. The
test removed all three containers, and the household lifecycle stayed
unchanged. This exercise covers the backend boundary. The complete controller,
a production protocol cycle and a functional application restore require
their own evidence.

The private `maintenance-status.json` file keeps reader facts separate from
the public observation contract. It includes the ID and hashes of the last
ACK. Because consumer persistence and the root ACK advance separately, the
final cutoff accepts the same receipt or the durable prefix proven by the exact
pending packet that root has already confirmed. In the latter case, the packet
hash, previous receipt and complete counter delta must agree. Numerically
smaller counters alone provide insufficient proof. The prefix must still
cover the new verified source. Traffic can continue during completion.

`maintenance_rebind.py` records intent and previous bytes before replacing
only the source binding. The running reader accepts the change only after
checking the journal, the same reader instance, proof of the old process's
exit and all cutoff ACKs. The next sender requires fresh attestation. This
change leaves container startup, access renewal and history unaffected.
Reconcile an uncertain write result by reading it, leaving writes incomplete
until reviewed and retaining the reader required for the proof.

`maintenance_policy.py` prepares policy for the next binding using only
root-owned, private `/etc/raspberry-mqtt-maintenance/source-candidate.json`.
The candidate requires an image, binary and plugin audit receipt tied to the
current approval, operation, journal head and BOOTTIME domain. The preparer
checks the stopped container's image and identity, the prior source closure
and consumer readiness. It changes only the source and its definition.
Approval, expiration, code and consumer stay intact. A durable receipt
preserves the previous bytes before writing. Conflicting policy changes during
final inspection are preserved. Repeating the request only observes policy,
even after an earlier failure before writing.

`source_image_audit.py` produces that receipt from the fixed root job
`/etc/raspberry-mqtt-maintenance/source-audit-job.json`. The job binds the
image, configuration and stopped container to the same operation and current
head. The producer checks the provenance of the official ARM64 image already
available, the ELF binary, plugin, pinned licenses and notices, and
configuration hashes and mounts. The test uses the locally available image and
synthetic configuration.

The ABI test runs a dedicated broker without network or household data, with
synthetic configuration and a restricted root reader. It verifies all seven
classes, source closure and the PIDFD after the sender exits. Every effect has
prior intent. The test removes the probe before issuing the candidate. Docker
uses an empty root configuration and the fixed local socket. After a lost
create response, reconciliation is limited to the operation's exact name, label,
image and mount. The test retains uncertain receipts and avoids issuing a
second audit.

The approved updater still needs to issue this job from the actual candidate
and preserve the household configuration. The controller caller supplies only
the operation and head. Arbitrary paths, containers and policies are outside
its interface.

The [isolated controller acceptance test](../scripts/raspberry-mcp/mqtt-maintenance-controller.acceptance.json)
demonstrates all four effects in dedicated containers, replacement of the
source identifier, consumer resumption and reader preservation. An earlier
attempt ended with its final cutoff unconfirmed and remains preserved. The
later integration test ran the native producer, policy preparer and common
receipt-proven cutoff. This test leaves production installation and
authorization pending. The real updater still needs to issue the job and
coordinate with the maintenance plan and recreation of the consumer itself.
The full deployment package, revocation and rollback, MCP projection and
specific approval for persistent access also remain pending.

### Time-limited backup delegation

`maintenance_plan.py` coordinates backup from the `backup_snapshot` operation
already observed by the controller. Before stopping services, it seals a
root-owned plan bound to the first receipt, approval, code and BOOTTIME domain.
Its private `backup-plan-policy.json` profile in the journal directory must
declare `maximum_duration_ns` and `observation_interval_ns`. All deadlines are
explicit. The budget starts at the initial receipt and stays fixed when the
worker resumes. A profile change or expired deadline blocks new effects and
preserves history for reviewed recovery.

Before the first effect, the plan also seals independent recovery through
`backup_rescue.py`. The root-owned `backup-rescue-policy.json` profile
declares scope, approval, code, `maximum_recovery_ns` and
`observation_interval_ns`. Its deadline is calculated once from the start of
the plan and the two budgets. The main authorization must cover that duration.
A new call leaves both the deadline and read authorization unchanged.

The candidate `backup_cli.py` helper accepts only `prepare`, `resume`,
`status`, `rescue`, `export`, `mode`, `prepare-closed`, `resume-closed` and
`export-closed`, with an operation ID. It uses fixed paths and targets and runs
outside Node-RED. `prepare` stops the source, confirms closure and ACKs, then
stops the consumer. `resume` starts the consumer, requires a fresh observation
from the same reader with the source still stopped, then starts and verifies the
source. The plan bounds polling. Existing intents never authorize replay of
commands with uncertain results.

The existing `offsite-backup.mjs` worker uses this boundary through
`mqtt-maintenance-backup.mjs`. Other services stay on the existing consistent
snapshot path. The worker requests coordinated resumption even when capture
fails and confirms it before upload or retention. A generic restart keeps
the two coordinated services out of its targets. With no observer installed,
the worker retains its previous path. An installed observer without a valid
root contract blocks the backup before any service stop.

The public root-owned contract
`/run/raspberry-mqtt-observation/backup-contract.json` must have mode `0444`
and declare version, scope, `enabled`, helper SHA and `maximum_command_ms`.
Root code remains `0644` and immutable to the worker. The bridge checks
directories, owners, modes, hashes and operation-bound responses and invokes
only the fixed Python helper without inheriting the environment. The approved
package must provide sudoers, the root profile, source authorization and
maintenance policy before the worker can gain access.

The `atualizacoes_diarias` canvas retains the decision. It permits updates only
after a protected and verified remote backup and `mqtt_coordination=verified`
or `not_installed`. A missing, unknown or failed field blocks the sequence.
For manual replay, request offsite backup `TESTE 0A`, then run success,
failure or postponement and check the shared dry-run terminal. The test
keeps the helper uncalled and real services running.

### Resumption after failure or plan expiration

If normal resumption fails, the bridge makes one recovery request for that
same plan. This route closes new telemetry with the persistent root-owned
`revoked` marker and removes the positive marker. It preserves stored
authorization. It checks the original image, binding and mounts, the plugin
SHA and code files before starting only the consumer and source. It performs
start operations on those two verified targets exclusively, leaving
telemetry closed and container, host and stack configurations intact. This work
is independent of the metadata reader and its read authorization. The main
maintenance authorization remains mandatory and can revoke recovery.

Each start requires durable intent and a fresh state comparison immediately
before the effect. Intents from normal resumption are consumed as well.
Creating another actor cannot replay an uncertain start. If a stop is
still uncertain and the service remains running, observe it again before
confirming resumption. Budget expiration, a change in target or code, or an
unresolvable result require manual recovery and remain recorded.

The journal preserves the original prefix and accepts two separate terminal
states, `cancelled` only before any effect intent, and `rescued`, tied to the
recovery receipt with telemetry closed. A normal maintenance comparison or
24-hour acceptance requires other evidence. The consumer preserves counters
and ACKs and publishes unknown integrity. The worker checks the health of
restored services and reports `house_restored_metadata_disabled`, blocking
upload and retention for that cycle.

The [isolated recovery acceptance test](../scripts/raspberry-mcp/mqtt-backup-rescue.acceptance.json)
includes actual deadline expiration, resumption of both containers, subsequent
MQTT delivery and absence of new telemetry frames after revocation. Production
activation and permissions of the installed helper remain unverified.

The [isolated backup plan acceptance test](../scripts/raspberry-mcp/mqtt-backup-plan.acceptance.json)
demonstrates all four real commands in two dedicated containers, preservation
of the reader and binding, a metadata snapshot and resumption after a
synthetic application capture failure. It leaves restoration of the seven
services and helper execution with installed production permissions
unverified. Activation still requires bootstrap of the first real offsite
copy of all 14 components, activation of reviewed historical restore,
operational validation of backups with telemetry closed, agreement on
deadlines against the downtime budget and the full installation, revocation
and rollback package with specific approval.
### Backup of existing data with closed authorization

The candidate v3 contract queries `mode` before any stop. With active
authorization it retains the coordinated plan. With disabled, expired or
revoked authorization it requires a separate root-owned
`closed-backup-policy.json` profile, absent by default and with mode `0600`.
The profile declares `schema_version: 1`, scope
`mqtt_metadata_closed_backup_v1`, `enabled: true`, its own expiration in
`expires_at`, exact approval and code manifest in `approval_sha256` and
`code_manifest_sha256`, and finite duration in `maximum_duration_ns`.
It must be included in the package and in the specific installation approval.
Collection authorization remains separate and unchanged.

`frozen_backup.py` checks installed files and records `frozen_begin` with the
original authorization hash and expiration, observed marker states and the
fixed operation deadline. It only reads evidence, with no service commands,
protocol query, grant refresh or marker writes. The existing household worker
retains the ordinary stop and resumption of all seven services. The closed
helpers only copy existing data and complete the journal. The asynchronous
copy finishes before ordinary resumption, even on failure.

The snapshot declares `consistency: closed_metadata_unknown_cut` and
`metadata_integrity: unknown`, with `full24h_proven: false`. Checksums and
SQLite verification leave protocol closure, complete delivery and coverage
unconfirmed. The operation records and preserves a residual positive marker,
since closed authorization alone cannot prove the producer has already stopped.
A grant, profile, marker or clock-domain change during capture blocks normal
completion. Transport mode must match the received manifest before publication.

The worker also returns `mqtt_coordination=unknown` in this mode, even when the
capture and backup receipts are verified. The existing Node-RED gate therefore
blocks updates that require verified active coordination. `capture_verified`
describes the artifact's integrity, while the protocol cutoff remains unknown.
The current 13-component household contract remains intact. A reviewed
transition to 14 and bootstrap of the first real copy require a dedicated
package and specific approval. The historical receipt continues to describe
exactly 13 components.

A partial capture is preserved and never recopied under the same ID. If the
response is lost, `resume-closed` can verify a complete artifact and record
`frozen_complete`. Later repeats only check the same bytes. The active rescue
path is unused. An unresolved previous household operation blocks new
admission. Closed IDs stay consumed in historical archives and after restore,
with earlier permissions kept inactive. The [isolated acceptance test](../scripts/raspberry-mcp/mqtt-closed-backup.acceptance.json)
records code tests and synthetic data. Installation, the household cycle
and the first 14-component offsite copy remain unproven by this test.

An additional exercise ran the fixed CLI and real root checks with fixture
bindings for all three authorization states. The original worker body ran
in a VM. Its stop and resumption reached seven dedicated guard-process
containers, and capture and restore of 14 components used synthetic files.
The helper had no network or Docker socket. Each case preserved grants,
rejected a fresh capture with a consumed ID and restored history with new
authorization disabled. The exercise removed all eight containers, and the
seven household containers retained their state and `StartedAt` values.
External generation, delivery and receipts were simulated. Functional
application restore requires evidence beyond guard processes. Earlier fixture
mount failures were kept, and the existing manifest and output directory gates
remained in force.

### Protected observer snapshot in backups

`backup_snapshot.py` combines the consistent copy of SQLite and consumer
state and ACK with `Journal.history_files()`. The fixed helper accepts
`export` and the same plan ID, with the paths fixed independently of the
caller. It checks the `consumer_stopped` boundary before and after capture
and retains the necessary locks. The SQLite copy uses the online backup API,
consolidates its own journal and is reread as immutable. The inventory must
cover every auxiliary WAL or SHM file. The live ledger retains its own journal
mode and counters.

The output is a stream of bounded frames with chunks of up to 32 KiB, SHA-256
for each file, explicit data roles and a final manifest. The total limit is
64 MiB and 41,136 files, including restored history. The manifest has a
16 MiB limit. The receiver requires an exact inventory, EOF and zero exit
status from the producer before publishing its local manifest. It rejects
a truncated capture, extra fields, unreviewed paths, a contract change or a
mismatched hash. The worker waits for the asynchronous capture to finish before
resuming services. A failure follows the normal recovery path.

The exporter has a 30-second deadline, a 20-second CPU limit and 2 GiB of
virtual address space. The latter lets it run the Node checkpoint validator
with a 64 MiB heap and applies to virtual memory. The continuous reader retains
its separate 128 MiB limit. The exporter streams files incrementally.
The activation package must still reconcile these deadlines with the total
downtime budget.

The root-owned v2 contract pins the hashes of the helper and component
definition in `restore/mqtt-observation-private-state.json`, and the scope and
deadline of the snapshot. The private policy must explicitly opt in to the
component. Without it, the current manifest retains the Compose components approved in the policy.
With it, `mqtt_observation_metadata` becomes one more component of the
manifest and the same complete checksum list. An installed observer without
a complete contract blocks this operation before any stop. The component's
declared source is the export generated during capture. Current authority
files cannot be substituted. Historical receipts continue to describe their
original component sets. The first real bootstrap of the new set still requires
its own procedure.

Generic restore verifies the snapshot again and writes only the artifact to
`.local-state/mqtt-observation-restored-data`. The active journal,
authorization, policies and collection state remain untouched. Recovery of
history under a new authority requires the separate step below, an empty
destination and current authorization disabled.

The native exercise used only a dedicated broker and Node-RED without network
or household data. It exercised the real CLI with fixture paths, a successful
producer exit, transport, the 14-component package, restore in staging and
equality of the copied ledger. Other application payloads were synthetic.
Resumption preserved the reader, container IDs, ACKs and controller
comparisons. Functional restore of the seven applications and continuity over
24 hours in production require separate evidence.
The [snapshot and transport acceptance test](../scripts/raspberry-mcp/mqtt-backup-snapshot.acceptance.json)
distinguishes these results from pending activation and the first real offsite
copy.

### Historical restore without reusing permissions

`restored_history.py` validates the complete artifact, internal data
inventory, active and archived chains and their receipts before writing to
the destination. It rejects historical files that are unassociated with the
declared operations. A fixed executor still needs to be connected through the
reviewed activation package. This procedure has no MCP tool taking arbitrary
paths.

The destination must be empty, with expected directories and owners and
current authorization disabled. Before copying data, restore publishes a v3
journal with `history_restore_state=pending`, the artifact hash and the current
authorization hash. This lock blocks operation admission, continuation and
export while the copy is incomplete. Data and its authorization remain
separate. Backup grants, source policies and prepared requests stay outside
the restore.

The old chains go to `restored-operation-<id>.json` and their receipts to
`restored-receipt-<tipo>-<id>.json`. The active controller names are reserved.
`restored-history.json` anchors up to 4,112 consumed IDs and 64 generations of
provenance. The v3 journal anchors this index and rejects an imported ID
before reaching the effect executor. An absent, changed or unsafe index
blocks new operations. An already admitted current operation can continue
recording its recovery if the historical index becomes unavailable. Rotation
of the active set preserves the v3 fields. A later backup includes the
imported history and preserves its original approval.

The lock changes to `complete` only after the files, SQLite and consumer
state and ACK are verified. After failure or a lost response,
`reconcile=True` checks already existing bytes. It leaves the files, intents
and collection unchanged. If the copy is incomplete, the lock remains.
If all data is durable, reconciliation can only complete the lock. After
completion, reconciliation is read-only. An authorization change or
activation during this process prevents completion.

The [historical restore acceptance test](../scripts/raspberry-mcp/mqtt-history-restore.acceptance.json)
distinguishes fixture evidence from deployment. Recovery leaves source
authentication, the seven applications, 24 hours of residential continuity
and the first real offsite copy unverified by these hashes and tests.

### Preparing the first 14-component capture

The counts below assume a policy without `nodered_flows`. With it, the baseline
is 14 and the target is 15. The baseline receipt must already prove every
component: preparation refuses a policy with `added_since_last_verified`.

The recurring path still requires a receipt compatible with the approved
coverage. `prepareMetadataBootstrap` prepares a different context for the first
capture. It validates the original 13-component policy and its expected SHA,
reads private bytes by descriptor and retains the original receipt. It adds
only the reviewed MQTT item and dependencies already present in the approved
manifest. The on-disk policy stays intact, and this step involves no remote
backup request or grant of authority.

`captureMetadataBootstrapBundle` uses the same copy and verification core,
with the snapshot tied to the planned ID. The bundle includes provenance in
`bootstrap`, with hashes of previous policy, manifest and receipt, the 13/14
counts and `authority_from_artifact: false`. The context is valid only in
the process that prepared it. A JSON copy cannot substitute for preparation.
Normal validation continues to reject incompatible historical receipts without
an override flag. Normal capture still rereads policy after copying.

The `offsite-bootstrap-state.mjs` module writes a data fence in the worker's
private directory before copying. The same ID cannot start another copy,
including in another context or destination. A failure preserves the partial
artifact. After a lost response, `reconcileMetadataBootstrapCapture` can check
only the complete artifact and its hashes. A recorded completion preserves
its inode and bytes. Reconciliation grants no upload, retry, service resumption
or policy promotion. The fence belongs to the worker and has no authority as
a privileged receipt or execution approval.

The [preparation and first capture acceptance test](../scripts/raspberry-mcp/offsite-first-metadata.acceptance.json)
distinguishes tests from household operation. An isolated root CLI produced
the snapshot, and the new path captured and restored 14 synthetic components
while preserving the 13-component policy and receipt. Staging preserved
snapshot bytes, and historical restore kept the grant disabled and the ID
consumed. The container was removed, with no service or network commands or
changes to the household lifecycle. The subsequent check with current code
reused the original export and copy. Actual encrypted delivery and the
seven applications remain outside this proof.

The single-use root actor, its binding to the immutable worker and specific
approval, the record consumed before the remote request and reconciliation
without a resend are still pending. Promotion requires a real encrypted
receipt and file restore, retention of the previous receipt, quota limits and
the canonical transition to 14. The complete package remains inactive.

### Root admission of a first remote request

`bootstrap_dispatch.py` adds admission protection to the existing root
journal. Its scope is admission. Launching and executing HTTP, Docker, service
commands or promotion require other components. The `first-backup-policy.json`
profile is absent by default. An approved profile binds one operation ID and
a separate snapshot ID to the root code, previous policy and manifest,
interpreter and closed inventory of worker files. Worker directories and files
must belong to root and deny writes to other accounts. Aliases and unlisted
files block admission. Authorization expires after at most 24 hours, with a
monotonic deadline and clock domain bound to the operation.

The future executor must call this boundary after consistent capture and
service resumption, before any remote request. The `bootstrap_remote_intent`
transition writes bundle and request hashes before returning to the caller.
Loss of a response, revocation or a change after the write leaves the ID
consumed. A new call cannot get permission to resend. The JSON receipt is a
journal fact with no transferable permission. The same executor must bind
the transition it just wrote to one actual send.

`bootstrap_report_recorded` records only the hash of the worker report, with
`independent_acceptance: false`. It can be reconciled after expiration without
reactivating the profile. Identical replays leave the journal untouched.
Remote effect, encryption, canary and promotion require other evidence.
Status remains queryable without a current profile or worker. The report
remains nonterminal for gates of other cycles and for historical archives.
The uncertainty continues blocking new operations. The existing snapshot and
historical restore preserve the new chain and leave authorization inactive.

The [root admission acceptance test](../scripts/raspberry-mcp/offsite-bootstrap-dispatch.acceptance.json)
records 409 tests, including 20 new cases. They use synthetic files and an
interpreter in an isolated root container. Cases include a lost response,
change between intent and response, expiration, inventory, backend integrity,
lock preservation and real metadata snapshot and restore with the new ID
consumed. They leave the worker, remote send and household applications
untouched. Evidence of sending through the production worker remains pending.
The launcher below prepares process binding. Deployment, upload integration,
use limits and promotion await the complete package and specific approval.

### Fixed launcher and inherited worker channel

`bootstrap_launcher.py` has a no-argument entrypoint accepted only at the
sealed path `/opt/raspberry-mqtt-observation/bootstrap_launcher.py`, as root,
with a protected regular file. Caller-controlled commands, paths and PIDs are
outside the interface. It consumes the ID in the journal before spawning the
child. A spawn failure or lost response leaves further execution unauthorized.
The launcher releases the journal lock while the child works and acquires it
only for each transition.

The child uses the profile's interpreter and root-owned tree, fixed Node.js
arguments, a clean environment and the worker UID and GID with no supplementary
groups. It inherits neither `NODE_OPTIONS`, `NODE_PATH`, add-ons nor global
module lookup. The address space limit stays at 2 GiB and the heap at 64 MiB.
The fixed `--disable-wasm-trap-handler` argument uses inline WebAssembly bounds
checks, avoiding the large virtual allocation that prevented HTTP from
initializing under that limit.
See the [Node.js documentation](https://nodejs.org/download/release/v22.17.0/docs/api/cli.html#--disable-wasm-trap-handler).
The native test checks the effective limit, allocates a small Wasm memory and
completes a single HTTP request to its own synthetic server. The launcher
obtains the pidfd, birth time, executable, arguments and credentials from the
kernel. The identity of worker and interpreter files remains sealed during
the process, including inode and dates. Even replacement with identical bytes
blocks fresh authorization. `bootstrap_worker_bound` records this witness.
Earlier chains without this phase remain readable as historical data only and
are ineligible for new admission.

The channel is an inherited private Unix socket without a network listener.
Every frame must carry `SCM_CREDENTIALS` from the original child. Descendants
cannot request authorization on its behalf. The interface accepts hashes only,
for a single admission and report, with no credentials, household payload or
commands. `offsite-bootstrap-channel.mjs` consumes the attempt before writing
and checks operation, result and expiration before returning admission to the
worker. The deadline also uses `/proc/uptime`, conservatively rounded and
compatible with root `CLOCK_BOOTTIME`. The process must be alive before and
after writing the intent, before the response that permits sending. Client
failures use fixed stage codes without returning response contents or
transport errors. A response failure leaves the attempt consumed, and those
codes grant no retry.

A report already received from the child can be recorded while the child exits
because it remains data without independent acceptance. After final
confirmation, the client closes the entire socket. Closing only the write
half would leave both sides waiting for the other. A timeout closes the channel
and leaves a worker free to finish a potentially authorized request.
An unknown state remains consumed and nonterminal. The report leaves policy
unpromoted and further cycles blocked.

The [launcher acceptance test](../scripts/raspberry-mcp/offsite-bootstrap-launcher.acceptance.json)
distinguishes 422 Python tests in an isolated root environment from five
Node client cases. It includes nine cases with real Node processes, native
credentials, a rejected descendant, exit with a pending report and one
dedicated HTTP request. The container has network `none`, empty Compose
labels and a disabled health check. It mounts neither the Docker socket nor
household data. The suite verifies container removal and preservation of all
seven household services.

The launcher still awaits installation and connection to the real upload
worker. The package must include the complete frozen dependency tree,
integration of capture, staging and single send, reconciliation and
verified operational closure, as well as an encrypted receipt, canary, quota
and promotion.

### Generation with saved Home Assistant settings

`offsite-bootstrap-upload.mjs` prepares a single authenticated session,
queries `backup/metadata_profile` and `backup/info` using the existing
readiness gate and admits only `backup/generate_with_automatic_settings` as an
effect. This [Home Assistant API](https://github.com/home-assistant/core/blob/2026.10.4/homeassistant/components/backup/websocket.py)
uses the saved password inside the producer. The worker leaves
`backup/config/info` unqueried and the password within the producer and
bypasses the daily wrapper that stops services. The comparison of public
source with the installed library was byte for byte and used neither private
configuration nor the household backup API.

Generation also triggers Home Assistant's native count-based cleanup. The
transport therefore requires a sanitized profile tied to the expected hash.
It contains a boolean for password configuration, a protected provider,
limited coverage and no day or copy-count retention limits globally or for
any agent. A missing profile, unknown coverage, active retention or any change
to the profile blocks generation. The native reader is available as a candidate
source and still needs inclusion in the sealed package. Test data provides no
evidence about household facts.

The fully serialized frame is tied to the bundle hash during root admission.
After the response, the client queries the profile again over the native
connection, completes synchronous source validation and rereads the deadlines
before writing. The session also checks its own monotonic deadline after
validation, so a blocker that prevents the timer from running still cannot
allow a late send. A lost response, duplicate authentication, changed source
or timeout blocks reconnecting and another generation.

The returned identifier leaves upload and encryption unproven. The worker
must persist its private report before sending the hash to the root journal.
The fields `independent_acceptance`, `remote_effect_proven` and
`policy_promoted` remain false. The final integration still needs to validate
the saved profile, connect capture to staging, freeze dependencies and verify
the external receipt and canary before any promotion of the 13-component
policy.

The fixed launcher environment includes `WS_NO_BUFFER_UTIL=1` and
`WS_NO_UTF_8_VALIDATE=1` and disables add-ons to prevent optional peer lookup
outside the reviewed `ws` tree. Tests inject only the transport to the
synthetic server. Root authority requires separate evidence from actual
execution. The native exercise must use the real inherited channel and journal.
The [transport acceptance test](../scripts/raspberry-mcp/offsite-bootstrap-upload.acceptance.json)
records 423 Python tests as root with no skips and 31 Node cases including
subtests. The native case connects the child with the worker UID and GID to the
root journal and its own WebSocket server, performs one generation, persists
the report with `fsync` and rejects replay. It leaves actual household backup
and saved household profile unverified.

### Candidate profile source in Home Assistant

`scripts/raspberry-mcp/runtime-source/ha-backup-profile/` is a candidate for
`custom_components/metadata_backup_profile` outside the active integrations
directory. The only method, `backup/metadata_profile`, requires an administrator
and rejects extra fields. Registration requires explicit configuration.
Importing the code leaves it inactive. The surface consists solely of the
projection, with no entities, generation actions, commands or generic paths.

The projection reads objects already loaded by the producer without opening
storage files or serializing the entire configuration. It uses only password
type and length to produce `password_configured`. The content stays
untouched and private. It selects the OneDrive entry for the agent and
aggregates retention across active and configured agents, including inherited
defaults. Unsafe values remain visible as facts to the consumer gates.
An unknown structure returns a fixed error without exception details.

Ten tests in an isolated Home Assistant image exercise real models, admin
decorators, API registration, rejection of extra arguments and password
absence from the response. Native diagnostics already permit manual
observation with secrets masked, without installing the candidate.
Installation and conditional generation with native cleanup disabled and the
backup series preserved are outside this acceptance. Existing retention
changes require an explicit decision.

## Revocation, rollback and recovery

Revocation closes authorization and removes the positive marker. The plugin
checks authorization and revocation before sending, including during shutdown.
Loss of authorization disables telemetry without changing broker callback
results. Rearming requires a deliberate, reviewed action. Renewal is manual.

To roll back, first close collection and record the result, then restore
broker configuration and mounts by comparing them with the baseline. Preserve
data, entities, history, counts, receipts and backups. Keep the host and stack
running while removing the observer. Preserve SQLite during recovery.

`recovery_data.py` copies data from the new collector only. It locks the
consumer, uses SQLite's online backup API and records checksums. Restore
rejects an existing destination and requires current authorization disabled.
It preserves the current policy and binding and leaves backup grants, prepared
proposals and source configuration untouched. It regenerates the report and
preserves snapshot failures.

Restoration of Home Assistant, Node-RED, Mosquitto, Zigbee2MQTT, Matter Server,
AppDaemon or Portainer requires a separate isolated functional test and
evidence for each application.

## Tests and acceptance

The tab provides reset and scenarios for nominal operation, duplicate, over
limit, unknown clock, loss, zero events, missing source, busy, invalid format,
disabled, closed authorization, different domain, future clock, stale reader
and missing metadata. Run reset before a new sequence. The duplicate uses
state from the nominal scenario. All scenarios use the real policy to reach
the `simulated: true`, `dispatched: false` terminal without exec, ACK, push
or residential effects. Fault and unavailability cases also use global replay.

The project tests discover the canvas and consumer through their aggregators.
Portable Python fixtures run unprivileged. Ownership fixtures run only in
an isolated root executor and show explicit skips under an ordinary account.
Run `make validate-public` through the canonical wrapper, with no concurrent
broad suites.

Production acceptance requires actual plugin and reader loading, a real MCP
call, canonical policies and values, lossless observation, measured latency by
class, updates and rollback, resource checks and continuous 24-hour coverage.
Preserve earlier gaps and maintenance interruptions. Use the natural cycle
for acceptance without generating household events or accelerating it.
