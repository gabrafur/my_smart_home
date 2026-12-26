# Coordination, application, and recovery

[Português (primary)](operations.md) · [English](operations.en.md)

## Operational cycle and completion criteria

1. Detect the incident through canonical producers and events or MCP
   observation. Record its source, clock, freshness, coverage, and identity.
   Missing collection remains `unknown` and gives no evidence of recovery.
2. Diagnose with `maintenance_capabilities`, `service_health`, diagnostics,
   and permitted references. Assess process activity, functional readiness,
   backup integrity, restore, and client execution separately.
3. Coordinate one operation through the durable checkpoint that records the
   objective, criteria, scope, IDs, and admission state. Check hashes, validity,
   resources, quota, locks, and current policy before admitting the effect.
4. Prepare the change and its rollback plan. Use the validation and dry run
   available for the component. In Node-RED, the test follows production
   decisions to a `simulated: true`, `dispatched: false` terminal while
   keeping synthetic state separate. A destructive plan requires its own
   approval and execution beyond a dry run.
5. Apply only the necessary, admitted effect. Preserve required interface
   confirmations and server gates. Use the published fixed operation or approved
   task adapter. MCP has no arbitrary shell.
6. Observe the same ID until there is a verified outcome. After a timeout,
   read status and receipts. Preserve uncertain outcomes and never repeat
   the effect with another ID.
7. Verify the component through its native mechanism as well as the persisted
   hash and process state. If it fails the criterion, use the planned rollback
   and verify again. Production requires its own acceptance after an isolated
   restore.
8. Record the outcome and limitations. Reconcile the exact hash only when the
   outcome is durable and reviewed. A `completed` turn leaves the objective's
   `complete` status and service recovery to be verified.

The full cycle depends on delivery to the client, executor admission, permitted
effects, and functional verification. Responses from `service_health`,
discovery, or a webhook establish only their individual results. For component
failures, state the cause and next step without bypassing authorization.

## Bridge boot, expiration, and recovery

The transport retains its 65,536-byte limit and serializes JSON responses
without unnecessary spaces. Compaction preserves objects, receipt hashes, and
audit records. Newlines continue to delimit messages. Sources and installers
in `read-catalog-release` have historical provenance. Compare the current
code, active pins, and reviewed package before reinstalling. A manifest
describes its original source revision.

`control_lease_expired`, `control_socket_changed`, and inactive admission
are safety gates. A power outage can change the boot, PID, and inode. A socket
that returns at the same path requires renewed authorization. Preserve
operations, database, plans, and receipts. Verify the exact peer and prepare
only the binding update required for administrative review. The
[reconciliation](#reconcile-control_socket_changed-without-restarting-codex)
preserves the term and scope. An expired lease requires its own renewal.
Keep the house running and the gate enabled while restoring the bridge.

### Executor binding after a reboot

Eva requests are accepted only when the process serving the Codex socket runs
the accepted executable. `raspberry-eva-tasks-peer.timer` checks this every five
minutes. After a Codex update, the check accepts the new executable only if it
is identical to the one published on npm for the installed version. In doubt it
keeps the previous one and Eva requests stay refused.

For diagnosis, read `systemctl status raspberry-eva-tasks-peer.timer` and
`sudo journalctl -u raspberry-eva-tasks-peer.service`. `current` and `reenrolled`
mean that the executor is accepted. `refused` and `failed` carry the reason. For
`backoff`, the reason is in `last_attempt`, in
`/var/lib/raspberry-eva-tasks-peer/status.json`. A network failure clears in a later check. If the executable differs
from the published one, never edit the accepted hash: find where the binary came
from and prepare the fix for administrative review. The
[proactive review](reference/proactive-review.en.md) source
`executor.peer_binding` opens a P1 recommendation when the check refuses the
current executor or has not run for over an hour. The earlier attester
(`raspberry-task-peer-attest`) is disabled and cannot restore this binding.

### Old timers

Checked on 2026-12-24. These timers still have files on the Raspberry but no
longer do any work. Do not re-enable them to fix a failure:

| Timer | Status | What applies today |
| --- | --- | --- |
| `raspberry-task-peer-attest` | Disabled | `raspberry-eva-tasks-peer`, for Eva requests |
| `raspberry-task-peer-reenroll` | Disabled | `raspberry-eva-tasks-peer`, which checks the published executable |
| `raspberry-procmon-acceptance` | Enabled, with all eight dates from October 25 to 28, 2026 in the past | `raspberry-procmon`, for continuous collection |
| `raspberry-seven-recovery-*-cleanup` | Cleanups of one recovery, with the single date of October 30, 2026. One is still enabled and four are disabled | No replacement. The work is finished |

`systemctl list-timers --all` shows the next run. A timer with an empty `NEXT`
has no future run, even when enabled. Removing the files requires its own plan
and approval.

### Shared-lock identity after a reboot

Sealed policies pin the identity of shared locks, including device, inode,
owner, group, and mode. The public validation lock used to be created on
`/tmp`, a tmpfs. Its identity changed on each boot and dependent reads and
operations failed closed with `shared_lock_identity_changed` in Node-RED
administration and `native_observation_unconfirmed` in the `shared_locks`
stage of prepared-release diagnostics.

Node-RED administration and the reader binding also require a single link to
the lock file. Coordinate publications through the canonical lock path. A hard
link in another checkout causes refusal even when device, inode, owner, group,
and mode match.

The lock is now a persistent file under `/var/lib/raspberry-shared-locks`.
`raspberry-validation-lock.service` bind mounts it over the same path before
cron starts. All consumers retain the same path and identity across reboots.
Each policy that pinned the old identity needs a one-time replacement. The
pure derivation is in `scripts/raspberry-mcp/shared-lock-identity/`. Verify
with the following commands.

```bash
mountpoint /tmp/my-smart-home-public-validation.lock
```

```bash
systemctl is-enabled raspberry-validation-lock.service
```

The `diagnostic_startup` lock
(`/run/raspberry-maintenance-startup/diagnostic-startup.lock`) had the same
problem because `/run` is also tmpfs and the maintenance `install-enrollment`
pins its identity. After the November 15 reboot, every `maintenance_prepare`
and `maintenance_apply` failed closed with `shared_lock_identity_changed`.
The gateway displays only `native_enrollment_or_operation_unconfirmed`.
It is now a persistent file under `/var/lib/raspberry-shared-locks`, bind
mounted by `raspberry-startup-lock.service` (`scripts/systemd/`).
`install-enrollment` now pins both stable lock identities.

The maintenance core opens `operations.sqlite3` with `timeout=0` and
DELETE journaling. Accessing this database directly during an operation makes
its write fail. Follow operations only through `maintenance_read`. Reading a
nonexistent ID used to return `unknown`. The gateway now responds
`state: absent` when the core has no row and the ID has no artifact journal.
Every refusal includes a `refusal_code` containing the static error literal
or the exception type name while withholding the message
(`scripts/raspberry-mcp/gateway-refusal-codes/`).

A prepared release that expired before starting still pins the old lock
identity in its plan. Its diagnostics still fail at this stage and describe
the expired plan. Check current access with the administration runtime read.

### Node-RED container address and identity

Node-RED administration pins the container's address on the Docker network.
The closed metadata reader pins the exact container identity and Compose file
label. These events break the bindings.

| Event | Runtime read symptom |
| --- | --- |
| Restart without a static address | `backend_ip_not_local_in_pinned_namespace` |
| Container recreated with a new image, network, or Compose configuration | `metadata_closed_response_required` |
| `docker-ce-cli` upgraded (the reader pins the SHA-256 of `/usr/bin/docker`) | `metadata_closed_response_required` |
| `nodered/settings.js` changed (activation and core review pin SHA-256) | `runtime_core_or_settings_drift`, then `isolated_core_context_review_incomplete` |

`metadata_closed_response_required` has multiple causes. Distinguish them
through `node scripts/proactive-maintenance-review.mjs --dry-run --json` (the
`nodered.admin_chain_pins` source exposes only booleans) or by comparing the
container ID and binary hash with the `reader.py` pins. On November 19, 2026,
both causes were present because Docker was upgraded November 16 and the
container was recreated November 19. Reads resumed after both issues were
fixed and the `settings.js` hash was repinned.

With all hashes correct, the read can still fail with
`metadata_dependencies_changed_after_peer_start`. The guard estimates the
reader's start time using `btime` from `/proc/stat` plus process lifetime.
On a Raspberry Pi without a hardware clock, `btime` can lag by tens of
seconds after a clock adjustment. When reader files are installed seconds
before startup, as during the November 19 repin at 21:34:18 with startup at
21:34:21, the estimated start at 21:33:37 predates the file changes and the
read is refused. Run `sudo systemctl restart raspberry-nodered-runtime-metadata.service`
and retry the read with the existing pins. This restored
`nodered_admin_read` on November 20, 2026. After repinning the reader, restart
it once more, late enough to account for the clock difference.

The difference grows over time. The Pi clock ran about 43 seconds fast per day,
and DietPi (`CONFIG_NTP_MODE=2`) synchronized once daily by moving the clock
back all at once. Each jump shifted `btime` back by the same amount. On
November 25, 2026, the Docker upgrade through DietPi led to a reader repin at
11:36:38 UTC. It restarted three seconds later and the read worked. The jump
of −43 seconds at 01:24 on November 26 was enough for the guard to refuse the
read. The age of `input_boolean.nodered_runtime_incident` tracks incidents
alone. Restarting the reader at 22:00 UTC on November 26 restored the read.
Waiting minutes after a repin before restarting tolerates years of daily
jumps. Since 01:46 UTC on November 27, 2026, DietPi has used
`CONFIG_NTP_MODE=4`. `systemd-timesyncd` stays active and corrects the clock
gradually, eliminating the daily jump of tens of seconds. An owner-approved
root operator ran `dietpi-set_software ntpd-mode 4`. To reverse the change,
use the same command with `2`.

A private Compose override, `docker-compose.override.yml`, keeps the address
stable. Outside Git, it defines the default network subnet, a separate
dynamic address range, and the service's fixed address. The separate range
prevents another container from taking the fixed address during startup.
Applying the override recreates the network and restarts bridged services
once. Host-network services remain outside this operation. When restoring,
recreate the override before starting the stack.

After any container recreation, refresh the binding once. The pure derivation
in `scripts/raspberry-mcp/nodered-container-identity/` replaces the identity
and label in the reader and guard. It updates only their dependent hashes
(reader policy and unit, administration policy and unit). The transaction
restarts only the metadata reader. Confirm via the administration runtime read
and check for a null `collection_error`.

Node-RED image upgrades recreate the container, so administration requires the
same step to resume. This applies to the nightly container stage.

A new Node-RED image requires additional review. Activation pins the image
digest and core version, and the isolated core review covers the
`@node-red/runtime` files of that version. On November 19, 2026, 5.0.10
changed files such as `nodes/context/localfilesystem.js`, `Flow.js`, and
`Subflow.js`. Review the new image in isolation before moving the pins.
Until then, `scripts/docker-update-holds.json` retains the Node-RED hold.
All updater modes skip listed services. Remove the entry after performing
the review and repinning the chain. `derive_image()` in
`scripts/raspberry-mcp/nodered-container-identity/derive.py` moves the image and
version pins and updates dependent hashes. The operator must prove that the
runtime package is identical or provide new evidence that the review applies.

The DietPi stage runs `repin_docker.py` after the APT package upgrade and after
the DietPi updater, including when a failure may have left a partial upgrade.
When the Docker CLI's SHA-256 matches the reader's pin, the helper returns
`aligned`. When it differs, the helper checks `docker-ce-cli` integrity with
`dpkg -V`, verifies the running container's identity and image, and uses
`derive(..., old_docker, new_docker)` to update the six sealed references. The
transaction keeps the previous configuration in private state and restarts
only the metadata reader. The `repinned` result requires a valid reader
response. A `nodered-docker-cli-repin` failure leaves the new binding
unconfirmed. Verify the MCP read with `nodered_admin_read` in the `runtime`
view.

The [DietPi updater installer](../../scripts/install-dietpi-daily-upgrade-helper.sh)
installs the helper and derivation in the fixed root-owned directory. For direct
package maintenance, run the same helper as root under
`.daily-maintenance.lock` with no arguments, and check the administration read.
For image, identity, or Compose changes, follow the procedures above.

For a new, owner-approved `settings.js`, activation
(`native-runtime-activation.json`) and core review
(`core-preservation-review.json`) store its SHA-256, the administration
policy stores each of their hashes, and the unit stores the policy hash.
Update three files at a time: file, policy, and unit. Run only
`daemon-reload`, with no restart. Verify through `nodered_admin_read`
with the `runtime` view and check for a null `collection_error`. Each step
uses a reviewed root operator, its own state, and proof that the container's
`settings.js` matches the file on disk.

The legacy diagnostic reader (`project_files` → `runtime_observation`)
has its own binding. Its policy, network, label, and return peer are pinned
in `/usr/local/lib/raspberry-nodered-binding`. On November 19, 2026, it
failed for several related reasons, and the binding plan returned only
`binding_operation_unconfirmed_inspect_existing_receipt`. To get the
underlying reason, run the manager as root in a mount namespace with the
Docker socket alias and call `Manager.inspect()` read-only. Reviewed root
operators applied these corrections without restarting services.

| Cause | Correction |
| --- | --- |
| The override recreated `docker_default` on November 15 with an ID different from the approved ID and a two-file `config_files` label | `network_id` in the approval and `COMPOSE_LABELS` in `native_manager.py` |
| systemd 257 prints `IPAddressDeny` as `::/0 0.0.0.0/0` | Compare the sets regardless of order |
| The reader unit's `zz-maintenance-startup.conf` drop-in was refused as unexpected | Accepted only with its SHA-256 pinned in `STARTUP_DROPIN_SHA256` |
| Stale return peer (`IPAddressAllow` contained the old container address) | Refreshed through the catalog (`nodered_plan_reader_binding` and `nodered_apply_reader_binding`) |

The hash of `approval.json` is also a pinned dependency in the component
guard policy (`raspberry-component-repair/policy.json`, whose hash is pinned
by `raspberry-component-guard@.service`). Replacing the approval without
repinning that hash causes the guard to fail closed on all component effects
with `component_scope_reserved_or_unconfirmed`. Calling `load()` from
`root_bootstrap.py` in observation mode reports the cause as
`root_dependency_changed`. After changing `approval.json`, update both
dependent files. After `apply`, a new `project_files` read in the
`nodered` category must return `runtime_observation` without an error.
The plan is valid for 900 seconds. The executor requires load below the
number of cores and 2 GiB of free memory. An expired plan that produced
no effect gets a new preview with a new key.

### Memory guardian result history

The guardian replaces its result file on each request. Terminal results are
also appended to `result-history.log` in the same directory, with exit
codes and retention capped at 200 lines. A later execution now preserves the
evidence of an earlier failure. Failures that predate this retention are
unrecoverable.

### Task listing row errors

A top-level `collection_error` indicates a collector failure. A registered
thread whose daemon metadata is unavailable appears in
`row_collection_errors` (count, reasons, and up to eight IDs) and keeps its
error on its own row. The adapter still lists its identity and records.
Clients can treat the listing as complete for finding existing work when
`collection_error` is null and `registered_identities_listed` is true.
See the derivation and tests under
[`task-list-row-errors`](../../scripts/raspberry-mcp/task-list-row-errors/README.md).

### Exact task lookup by incident

`codex_task_find_incident` reads only the registry of the old connector, retired
on December 22, 2026. Its `absent` says nothing about newer tasks. To find an
incident, use `incident_chain_read` with `incident_id`, which reads both
registries ([incident chain](reference/incident-chain.en.md)).

Call `codex_task_find_incident` with `host=raspberry` and both full notice
hashes, `object_id` and `revision`. The lookup checks the authenticated
binding of receipts retained in `/mnt/data/docker`, including the adapter's
historical archive. `found` identifies the thread and operation for that
revision. `related` identifies the thread of a different revision tied to
the same object. `absent` confirms that the consulted registry has no binding
for the revision. A creation candidate without a proven binding or a read
failure remains `unknown`. Lookup never starts, resumes, or dispatches a
turn. Preserve unbound threads and threads outside the registry. Dispatch
requires separate authorization.

`new_task_authorized` is always `false` because lookup grants no
authorization by itself. After an `absent` result,
`events_status.client_execution_policy` governs creation. With
`continuation_ready` true and `natural_actionable_ha_notification` in
the policy, the client can call `codex_task_create` with a `task_key`
derived using `identity_recipe` (the `eva-workspace-` prefix followed by
the first 32 characters of the `object_id`). Interface confirmations and
backend limits still apply. A device that fails to respond because of its
battery, power, or Zigbee signal, such as the table lamp on November 26, 2026,
requires the owner to fix the device physically.

`codex_task_status` returns `task_not_found` only after checking the
retained registry. A thread observed as `notLoaded` keeps that state.
Operational refusals while reading tasks, legacy references, Node-RED runtime,
and public sources come back in `state`, `reason`, and `collection_error`.
Invalid requests, missing access, and unavailable sources have distinct
states. The applicable policies continue to control validity and scope for
the legacy reader and Node-RED administration. An existing connection may
retain an older frontend version until reconnecting.

### Git validation and passive system disk observation

`backup_results.data.git.validation_receipts` returns up to eight terminal
validations from the retained backup log segment. Each entry includes the
cycle ID, stage, timestamp, test and target when recognized, and the
`git push` exit code when recorded. Test labels come from a public list.
Fields without evidence remain null. Compare the end time against the Core
stage receipt and its readiness state before attributing a failure to a
service.

`host_diagnostics.evidence.system_disk` (schema 1.2.0) identifies the disk
backing `/` from `/proc/self/mountinfo` and `/sys/dev/block`. Fields include
`device`, `kind` (`sd_card`, `usb`, `nvme`, `other`), the `error`
reason when the disk cannot be identified (`root_mount_unreadable`,
`root_mount_not_found`, `root_block_device_unresolved`), and
`agrees_with_guardian`, which compares it with the disk in the last guardian
line. Since December 10, 2026, the expected disk is the USB SSD. A result of
`sd_card` indicates that the house is running from the card again after a
rollback.

`host_diagnostics.evidence.sd_latency` exposes up to 120 passive guardian
readings with per-interval read and write averages and system disk occupancy
percentages. The field name remains for compatibility. Each reading includes
`device`, `kind`, and `storage_error` if present. Older readings lack
these fields and refer to the SD card. `sd_kernel_errors` exposes up to 32
recognized system disk errors from the current kernel buffer (`io_error`,
`timeout`, `crc_error`, `usb_reset`, `device_offline`), including the
SSD's USB port messages. If disk identification fails, `collection_error`
carries the cause. Rotated messages fall outside this coverage. Both readings
measure performance without writing to the disk.

## Storage maintenance

The [storage catalog](../../scripts/raspberry-mcp/runtime-source/storage-maintenance/README.md)
defines the observation, plan, quarantine, and recovery boundaries. Check MCP
for its actual availability. Approval of catalog activation allows only its
documented effects and leaves broad cleanup, recurring operation, backup
purging, and Codex grant changes disabled. Preserve the plan presented to the
user, interface confirmation, persisted limits, and reconciliation. Recurrence
remains disabled until its own policy is approved.

When there is an approved policy for event-driven client actions, consult its
complete projection through the catalog exposed in `disk_space`. The server
schedule and execution admission have separate states. See the
[catalog reference](../../scripts/raspberry-mcp/runtime-source/storage-maintenance/README.md#política-de-atuação-do-cliente-por-eventos)
for its identities, revocation, and limits.

## Protected per-component execution core

Read the [profile and per-component procedure](reference/component-repair.en.md#protected-core-installed-with-the-hosts-initial-profile)
before creating work. The installed core leaves the storage catalog manual and
the prototype's other components outside its scope. The initial profile
covers only `observacao_host` and recurrence remains disabled. Installed
source and `execution_active=true` confirm admission for the current
preparation. Application, rollback, and functional client execution have their
own receipts and native tests.

The root request binds the same live dispatch used by TaskBudgetPort. One
admitted turn can enqueue and observe fixed stages. Never create another turn
to bypass a reservation or uncertain result. The authorized operator reviews
sources and renders. A chatbot flag cannot substitute for that review.
Preserve the terminal result before sending the ACK.

### Revoke and disable while preserving state

Grants retain their expiration times and markers. Removing the approved
temporary administration rule prevents its reuse and blocks admission for
the component that checks it. Previously started processes may continue.
Preserve profiles, the database, reservations, and receipts after revocation.

The root-owned 0600 marker `/var/lib/raspberry-component-repair/revoked`
blocks current bootstrap startup, including the guard. **In the current
implementation, this also causes the other MCP dispatches that consult the
guard to refuse new mutations.** Stopping only
`raspberry-component-guard.socket` likewise fails closed. Both actions
affect more than the host profile. Diagnostic reads remain available, with
core admission unknown or inactive.

To remove the integration while preserving the other catalogs, prepare a
coordinated rollback of the broker and its pins before stopping the guard.
Keep the flocks and beforeimages. The current installer permits reversal
only when there are no registered component operations. If an operation
exists, observe and reconcile its IDs, use only its linked reversal when
permitted, and prepare a dedicated shutdown plan. Preserve policies for
existing operations, keep Codex running, and retain state while preparing a
valid rollback.

Verify any existing marker's identity before creating or replacing it.
Revoking a client's transport, the Storage catalog, and task delegation
are separate operations. Confirm each revocation on its own.

## Storage Health without legacy cleanup

Old Storage Health requests only update observations. The processor
`scripts/process-storage-maintenance-request.sh` explicitly selects
`--apply --category report`. In that branch, `apply` permits the small
metrics report to be written and leaves cleanup disabled. Keep this category
selection explicit rather than using defaults or `all`.

The internal script `scripts/storage-health-maintenance.sh` still accepts
`--apply` from legacy callers and always operates in `dry-run`. It logs
`requested_mode` and `cleanup_enabled=false`, keeps candidates intact, and
reads their sizes from metadata without opening content. Its
`reclaimed_bytes` is zero. Any usage decrease caused by another process is
a separate observation. Backups, context, configuration, and credentials are
preserved.

Client cleanup uses only the closed catalog and approved policy with a plan,
recoverable quarantine, limits, and interface confirmation. Health checks and
webhooks leave the legacy deletion routine inactive. The host has no new
cleanup schedule. Synthetic preservation tests are in
`scripts/storage-health-observation.test.mjs`. Natural execution and data
verification retain their own evidence.

The existing report also publishes Docker metadata for `disk_space`.
It includes four aggregates and up to five images with opaque identifiers and
inspected sizes. The producer uses at most three read-only commands, a
256-line inventory, 65,536 bytes per command, and a five-second deadline
with up to one extra second to stop its own subprocess. Aggregate precision
follows the Docker display. Image ranking uses rounded sizes and the report
gives exact bytes for the candidates inspected. Categories share data and
should be read separately without summing them.

MCP consumes only that fixed report and its sandbox has no Docker control
socket. The measurement clock survives projection. After five minutes the
data is stale, and failed collection stays unknown instead of becoming zero.
If image listing fails, preserve valid aggregates and mark coverage partial.
An absent or stale report leaves Docker health unconfirmed. For
`report`-only execution, `last_reclaimed_bytes` is zero. The filesystem-wide
difference is tracked separately and provides no cleanup evidence. Tests use
fixtures without contacting the residential daemon.

## Node-RED dependency update failure

The sanitized diagnostic recognizes the node
`daily_update_dependency_parse_result` (Normalizar resultado npm) and the
fixed reason `repository_dependency_validation_failed` when the receipt
contains exactly `reason=nodered_dependency_validation_failed`. A generic
error remains `repository_dependency_update_failed`. The sanitizer omits
package names, request identifiers, unknown text, and private data.

This reason identifies the validation stage. An unrecorded internal exception
remains unknown. A missing `rollback` field leaves reversal unconfirmed.
Reconcile the original receipt before any new repair. Leave production updates
alone when trying to reproduce the error.

Source, generated artifact, loaded functions, and installed sanitizer have
separate evidence. Publication alone confirms that the code was published.
A reviewed deployment must preserve all other nodes, properties, credentials,
and API revision, with follow-up verification and its own rollback.
Current catalog and admission still govern effects.

## Administration through the authorized MCP client

| Tool | Required fields in addition to `host=raspberry` |
| --- | --- |
| `codex_task_create` | `operation_id` (32 hex characters), `task_key` (up to 64 characters), `objective` (1–4000 characters), `acceptance` (1–1500 characters) |
| `codex_task_send` | `operation_id` (32 hex characters), `task_id` (creation ID), `text` (1–6000 characters) |
| `codex_task_status` | `operation_id` (creation or dispatch ID), `kind` (`creation` or `turn`) |
| `codex_task_reconcile` | `operation_id` (ID), `result_hash` (exact SHA-256 of the persisted result) |

For administrative delegation, the task key starts with **`eva-admin-`**.
The prefix selects the profile explicitly authorized in root policy. The client
supplies no command or configuration through the prefix. The durable registered
identity selects the profile for later dispatches. Ordinary tasks retain their
original restricted profile regardless of their text.

The executor reads `AGENTS.md` and the current private context at
`.local-state/eva-maintenance/ACTIVE-GOAL.json`, which points to the
operational checkpoint. The operator keeps that context outside Git and
includes current scope, restrictions, and operations that need reconciliation.
Sealed policies continue to govern admission, identity, quota, and validity.
Missing or contradictory context leaves observation as the only option.
Target available current checkpoints and keep validity out of prompt copies.
A change to instructions requires review of existing transitive hashes.
Every effect still requires the same profile and actual verification.

Follow this procedure for admitted tasks.

1. Record the objective, criteria, key, and distinct creation and dispatch IDs
   in the central checkpoint **before** the call that has an effect.
2. Create once and retain the creation ID and actual returned thread ID.
3. Confirm identity, durability, and readiness through status. Creation leaves
   the objective unsent and provides no inference evidence. A `notLoaded`
   thread may still be pending. `durable_ready` holds the reservation until
   the first dispatch. Reconcile a creation only for proven
   `missing_before_first_send` absence with no prior dispatches.
4. Dispatch once with the previously recorded dispatch ID and the creation ID
   as `task_id`. Request a fix, actual validation, and a sanitized receipt.
5. Check the same dispatch until its terminal state or uncertainty is proven.
   An observation timeout calls for the same ID, without creating another task.
6. Validate result content. A `completed` turn can report a `blocked` or
   `progress` task. Save the result and its hash in the checkpoint.
7. Acknowledge the exact hash with `codex_task_reconcile`. Admit more serial
   work only afterward. An identical retry returns the receipt without
   executing the effect again.

The shared limits are 48 dispatches per 24 hours, at least 60 seconds between
dispatches, serial execution, a resource check, and use of the included
subscription only. Preserve IDs through blocks, budget exhaustion, failures,
and uncertain outcomes. The separate fixed verifier keeps its existing
two-submission limit and consumed submissions.

## New client acceptance

Start with read-only acceptance. Confirm the native and administrative UIDs,
root ownership of policies, validity, and budget without restarting
services, changing privileges, or producing test events. This installation
verified the administrative route with these commands.

```sh
/usr/bin/id -u
sudo -n -u USUARIO_ADMIN_DELEGADO /usr/bin/sudo -n /usr/bin/id -u
```

`USUARIO_ADMIN_DELEGADO` represents the authorized local binding.

These commands belong to the local executor. Keep them out of MCP transport
parameters. If local authentication is unavailable, stop and report the exact
requirement. Leave passwords and Docker outside the procedure.

Also test replaying the same IDs and parameters. It must return the same
thread and turn IDs with `duplicate=true`. Keep the terminal receipt before
acknowledgment. The current acceptance used the remote MCP client for actual
creation, dispatch, result, reconciliation, and duplicate handling, with one
inference.

### Verified Node-RED application and rollback

The [sanitized receipt](../../scripts/raspberry-mcp/nodered-controlled-deployment.acceptance.json)
records application, rollback, and reapplication through real MCP tasks.
The package changes six Function-node bodies covering four host-observer
adapters, the dry-run terminal, and two published diagnostic fragments that
had yet to load. Other properties, connections, and geometry stay the same.
Each stage verified the loaded and persisted hashes and preserved the start
times of all seven residential services.

Each stage ran reset, baseline, failure, confirmation, deduplication replay,
recovery, and cleanup in the Node-RED runtime. It followed the same decision
path to the shared terminal. Correlated receipts show `simulated: true`
and `dispatched: false`. The tests did not deliver notifications. This
establishes the controlled transaction and native replay. Natural Events
delivery, ingestion by the authorized MCP client, integration recovery, and
24-hour continuity require their own evidence.

The sealed command must specify the delegated route. A numeric UID establishes
identity alone. The direct `sudo` attempt was refused before the helper and
the already-approved dedicated route executed the package. Correct the
invocation without changing sudoers or requesting a password.

A progress check can populate the result cache with `inProgress`. The
[shared gate](../../scripts/raspberry-mcp/runtime-source/administrative-recovery/scoped_task_admission.py)
admits that observation only for the expected dispatch, exact task, hash, and
turn, a closed four-field schema, and `completed_at: null`. Terminal, unknown,
or malformed results, different turns, and other pending reservations still
block. The regression reproduces the previous gate's refusal. Rollback and
reapplication receipts confirm the case at runtime. Preserve the original
applied bundle. Protocol review verifies its seal and payload before
continuing, using new IDs for dispatches proven to have been refused before
any intent. Consumed IDs remain reserved for their original actions.

The [fixed controller](../../scripts/raspberry-mcp/runtime-source/administrative-recovery/apply_nodered_dry_run_receipts.py)
and [Admin API client](../../scripts/raspberry-mcp/runtime-source/administrative-recovery/nodered_receipt_client.cjs)
sources support review of CAS, intents before each POST, execution barriers,
cleanup, and opaque session revocation. The client exposes only the required
endpoints and named synthetic injects. These artifacts document a transaction
that has already been consumed. Generic installation, repeating its stages,
or importing local policies from another server requires separate procedures
and authority.

The task result is JSON only, with `operation_id`, `project`, `state`,
`summary`, and `next_step`. `state` accepts only `checkpoint`,
`progress`, `blocked`, or `complete`. The result text rejects
`completed` and `failed` even when the external operation receipt uses
them. Multiple standalone JSON objects or free-form output can trigger
`answer_withheld`. Preserve the terminal receipt and reconcile its hash.
If you need the report, send a new checkpoint turn on the same task that
explicitly forbids tools and effects and stays within budget. Verify the
report against the component state. The legacy thread reader accepts only
registered references. Keep its allowlist in place for newly created tasks.

## Errors, updates, recovery, and revocation

- For `task_rpc_unconfirmed`, `send_unknown`, or `outcome_unknown`,
  retain the IDs and receipts and observe or reconcile the existing identity.
  Do not repeat effects.
- `not_dispatched` means the call was refused before dispatch. Handle its
  receipt and block. Success needs separate proof.
- `thread_profile_changed` means the effective session differed from the
  profile authorized at creation. Preserve the refusal and task identity.
- `thread_profile_unconfirmed` means effective-profile information is
  missing or the read belongs to another session of the same thread.
  Before dispatch, check the project and session with `thread/read` and
  `thread/resume` without overriding configuration. The persisted binding
  confirms the assignment when it was recorded. Every dispatch still needs
  current proof of readiness and authorization.
- A historical pre-dispatch step that left a profile transition uncertain
  blocks new operations until the same thread's receipt proves no dispatch
  call was made and the receipt is reconciled. An unconfirmed dispatch
  response still requires lookup by the same ID.
- On collection failure, keep `unknown` until there is evidence of recovery.
- When local and chatbot catalogs differ, diagnose connector publication.
  Server reinstallation and inference retries leave that discrepancy unresolved.
- For updates, compare current hashes and manifests, keep databases and
  receipts, require root policy, and apply only to the intended targets.
  Use installers for the current installation and keep the house running
  while loading an MCP update.
- For recovery, preserve durable state and verify services functionally.
  File restore and service restoration require separate evidence.
- For task revocation, `codex_task_revoke` blocks new admissions and
  preserves observation and receipts. A turn already running can continue.
- To revoke the administrative route, an administrator removes the temporary
  grant in `/etc/sudoers.d/<CONCESSAO_APROVADA>` and preserves receipts.
  Root processes already started can continue.
- To revoke a client, remove access for that specific transport, key, or
  account. Preserve other clients' shared subscription or tunnel. The
  current shared identity supports no chatbot-specific revocation.

<a id="reconcile-control_socket_changed-without-restarting-codex"></a>

## Reconcile `control_socket_changed` without restarting Codex

The adapter checks the socket device and inode and the PID and UID from
`SO_PEERCRED` before every RPC. A replacement daemon can publish a new inode
on the same path. The alias and service may remain available while root
authorization still refers to the old peer. The client opens one connection
per query. Keep the cache and daemon in place during this reconciliation.

Compare the listener published by the authorized profile with the origin
of the bind mount, owner, `0600` mode, process identity, process start time,
and installed executable. Read only authorized references without resuming
threads. The
[App Server documentation](https://learn.chatgpt.com/docs/app-server#read-a-stored-thread-without-resuming)
distinguishes `thread/read` from `thread/resume`. A metadata read leaves
the thread unloaded. A `notLoaded` state leaves completion and blockage
unconfirmed. Keep current state, last recorded outcome, and observation
failures distinct.

The pure helper
[`control_binding_review.py`](../../scripts/raspberry-mcp/runtime-source/administrative-recovery/control_binding_review.py)
plans only the reviewed PID and inode replacement and its pins: the legacy
policy, the legacy policy's hash in the task policy, and both hashes in the
repair catalog. It preserves approval dates, validity, boot, references,
limits, code, and future fields. It performs no socket discovery, writes,
RPC calls, or authorization renewals. Application requires a protected
root package, a preview against the original bytes, a fresh check of the
same peer, locks, and an intent recorded before replacement. Keep backups
and check state after a lost response. Leave uncertain applications and
dispatches unrepeated.

The [reconciliation acceptance](../../scripts/raspberry-mcp/control-binding-review.acceptance.json)
records two `status` and `read` rounds against the three references,
full pagination of the permitted inventory, and preservation of operation
records. A historical record without confirmed metadata remains unknown.
The binding repair keeps the grant scope fixed and leaves current execution
of each task to be verified separately.
