# Observing the coordinating task

[Português (primary)](task-observation.md) · [English](task-observation.en.md)

Thematic reference of implementation and historical acceptances. Dates identify
evidence; they are not a current authorization nor proof of current coverage.
Check the [operational index](../README.md) and the real capabilities before
acting.

## Querying the coordinating task from the MCP client

The authorized reference `coordenacao_meta` is now part of the observation,
besides `principal` and `backup`. The change fixes the earlier refusal by the
reader limited to two references; it does not create a replacement task or
repeat the authorized MCP client's send. The private identity of the
coordinator is an installation binding, represented by
`${AUTHORIZED_THREAD_ID_3}` in the public sources.

In the catalog currently available to the authorized MCP client, call:

```json
{"host":"raspberry"}
```

on the `maintenance_capabilities` tool. Read
`evidence.data.authorized_thread_observations.threads` and
`evidence.data.authorized_thread_observations.coordination_checkpoint`. This
path was already accepted by the connected MCP client, without the PC. It does
not depend on the client receiving new descriptors right away.

Clients with an updated catalog may also use `codex_thread_read` or
`codex_thread_status` with `host` and the coordinator's authorized `thread_id`,
**without `operation_id`**. The result holds current daemon metadata and
`coordination_checkpoint`. The installed `codex_task_list` includes this
reference in the pagination of the authorized inventory. The direct reader
requires the new schema; an old catalog that still enumerates two references
must use the `maintenance_capabilities` path, without forcing arguments outside
the client's schema.

The coordination summary reports declared work, declared Git revision, reserved
components, advances and pending items in enumerated fields. It lets proposals
be compared and duplication avoided, without exposing messages, prompts or logs.
`installed_source_fingerprints` holds hashes of the two fixed Events producers,
computed over root files, without exporting their content.

The report comes from a fixed file already accessible to the broker, with UID
1001, mode 0600 and at most 16 KiB; there is no path received through the API
and no new mount. When porting the installation, the operator defines this
binding together with the identities before sealing code and hashes. The
producer updates the report when it changes phase or finishes work, with real
time and revision. Do not renew the time just to look like progress. After 300
seconds, `state=unknown`, `collection_error=coordinator_report_stale` and
`scope_fresh=false`; old reservations stay visible and are not released
automatically. Absence, a read failure, an invalid schema or a future date keep
the observation unknown.

The report proves neither execution, goal completion nor authorization:
`execution_receipt`, `goal_completion_verified` and
`administrative_authority_from_report` are always false. A paused-goal
declaration is preserved too. For an effective result, check the receipts of
the matching operation; an unimplemented proposal stays a proposal.

The coordinator receives observation only through this extension, with
`adapter_send_admission=coordinator_observation_only`. Being technically able in
the daemon does not authorize sending; while it is active, the projection
reports `serial_execution_gate=busy`. The two legacy send recipients, the shared
limits, the expiry and the existing gates still apply. No query calls `resume`,
starts inference or reads raw history. `notLoaded` is not an end. Links stay
null while the integration does not provide or validate a link and its
platform.

The real acceptance observed 38 tools on the default server, while the connected
native catalog still had 31. The listing went through five pages of two items,
with nine authorized identities, without duplication. An old, unloaded identity
kept an explicit collection error; coverage stays partial. Last creation and
last execution come from the adapter's records; they are not the coordinator
thread just because it is active. The most recent execution had a completed
protocol and a blocked task result, with no new send in this fix.

The installation kept the receipts of the first refusal because of a policy pin
that had not been updated, and of the reconciliation of that pin. The chain
includes code hashes, `legacy_policy_sha256` and the dependencies of the repair
policy; updating only the source hashes is not enough. A pin is not removed to
let a call through. The later acceptance confirmed the full chain, without
restarting services. The [isolated regressions](../../../scripts/raspberry-mcp/owner-thread-access.test.mjs)
and the [sanitized public receipt](../../../scripts/raspberry-mcp/owner-thread-access.acceptance.json)
record the validated scope; private receipts stay in the central plan.

## Bounded observer of registered results

The source `registered_task_terminal_observer_v1` adds a stage to the existing
collector; it creates no timer, AI task or repair routine. It reads only the
local record and queries at most one pending send per sample. The sealed adapter
allows only `observe` of the already registered thread/turn pair. It does not
create, send, resume, reconcile or write to the ledger. The added budget is
below two seconds, with a transport timeout; a failure stays unknown.

The installation checks the policy, boot, inode, owner and peer of the approved
socket. The file visible on the host may be a placeholder: the real socket is
provided by the unit's namespace. Do not accept a new identity based on that
placeholder. A read-only socket mount does not restrict methods; the protocol
restriction depends on the fixed adapter and its hashes.

The private snapshot holds metadata and an opaque reference of the receipt;
atomic publication does not change the ledger. The worker receives only a mount
of the metadata directory, with no socket or checkout. Mounting just the file
would pin an old inode after an atomic replacement. Directory and group must
allow reading by the worker, without writing. Boot preparation creates only the
fixed directory.

Reconciled terminals are kept in a rolling 24-hour window after the start of the
scope; there is a limit of 64 results per sample. Truncation, an inconsistent
clock, a busy coordinator, a changed identity, a failed collection or a delay
stay explicit. The window does not guarantee recovering a prolonged outage. The
hash uses exactly the serialization of the native receipt. The terminal time
comes from the native result, without reusing the time of a later ledger update,
which avoids duplicate events after a query or reconciliation.

The consumer needs a separately approved recurring policy and a current backend
admission before a new send. Expiry creates no authority; revocation closes new
observation according to the fixed marker. Discovery or `continuation_ready` do
not prove the assistant executed anything. See the
[Events contract](events-protocol.md) for migration, deduplication and
verification. The sources and synthetic tests live in
`scripts/raspberry-mcp/runtime-source/task-terminal-observer/`; policies,
identities, real references and receipts stay private in the installation.
