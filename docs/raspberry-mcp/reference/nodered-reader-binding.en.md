# Bounded Node-RED reader binding catalog

[Português (primary)](nodered-reader-binding.md) · [English](nodered-reader-binding.en.md)

This reference describes the installed contract and the versioned sources in `scripts/raspberry-mcp/runtime-source/nodered-reader-binding/`. The provenance map records the comparison of the eight modules and the frontend composition with the installed sources; that does not prove current authorization, network health or application, nor the execution of any client. The capability adjusts the network permission of an existing diagnostic service; it does not deploy Node-RED or change its flows. The policy, network identities, approval and ledger are external and are not part of the public distribution.

## Contract and limits

The closed actions are `nodered_plan_reader_binding`, `nodered_apply_reader_binding`, `nodered_plan_restore_reader_binding`, `nodered_restore_reader_binding` and `nodered_revoke_reader_binding`. The first four use the existing application, status and reconciliation methods; the last uses only `admin_action_revoke`, which does not accept the other binding actions. The request accepts only a logical host, an enumerated action and an idempotency key in a fixed format. It accepts no command, path, network or address chosen by the caller.

The preview pins the container's instance and image, network, peer, unit hash and earlier permissions. The effect replaces only one IPv4 `/32` peer with the one derived from the reviewed container, keeping the three base entries. The systemd call changes `IPAddressAllow` as a runtime property of the fixed diagnostic service; it does not restart the service. Before writing, the code requires an inactive reader, a comparison of the current list with the preview, preserved identity, host capacity, no revocation and a persisted intent. The later check compares instance and permission again. The effect is transient within the systemd runtime; persistence or health after a restart are not guaranteed by the receipt.

There are at most four counted write attempts per 24 hours and a minimum spacing of 600 seconds. The preview expires after 900 seconds. An uncertain intent also consumes budget; there is no automatic repetition. The current policy keeps `recurring_execution_enabled: false`; the separate client events policy declares `server_scheduling_enabled: false`. The catalog declares that interface confirmation is required, but that attribute does not prove the client showed or received the confirmation: that depends on the interface and must be checked in the real integration. Authorization for an effect must not be inferred from merely discovering the catalog.

## Client events and eligibility

Discovery in `maintenance_capabilities` exposes `client_event_policy` separately from the executor's admission. The projection reports source, observation time, age, collection error, state, approval, coverage and whether there is proof of execution. A client approval does not replace admission and the native gates, nor does it prove the client performed an action. Absence, revocation or a failed check grants no approval. The policy creates no schedule on the server and does not waive the interface confirmations.

The client policy covers only a natural failure of the diagnostic reader, with identified origin and time, an age of up to 300 seconds and the collection error `NodeRED_runtime_collection_unavailable`, together with `runtime_collection_unavailable` or `socket_timeout`. The confirmation must include `project_files` discovery for the `nodered` category and offset zero. An isolated flow error, invalid identity, revocation, missing authorization, busy state, cooldown or cache expiry do not prove that eligible failure. If discovery works, the investigation proceeds without changing the binding.

In `project_files`, the static catalog may answer with `collection_error: null`
while the reader fails. Evaluate the separate `runtime_observation` object: its
source, time, age, error and reason describe the runtime collection. Success of
the static catalog does not prove the reader works. The age derives from the
source's time, without renewing it on each read; a missing, invalid or future
time produces an unknown age and an explicit error, instead of recent data. A
collection failure just observed may have age zero and an unknown application
state.

A valid `planned` plan without an uncertain result can be followed by an application with the same key, keeping the interface confirmation; the client policy limits it to one application per incident. `no_change`, a refusal or an unknown state do not authorize application. After applying, a new discovery and runtime read without error, later than the effect, are needed to claim the reader answers again; that does not demonstrate the health of the flows or the house. There is no automatic restore, restart, task or device effect from this policy.

Before the application or restore intent, the executor may observe the reader until it is inactive for at most 30 seconds and 16 queries. The wait is observational only, without restarting the reader. After it, the executor revalidates admission, the preview's deadline, identity and values before persisting the intent. If it cannot confirm inactivity or another gate fails, there is no write.

## Canonical correlation and replay protection

A current eligible failure can request the already authorized preview to get the
current target's association. Passive discovery explains this procedure in
`incident_correlation`; it does not query Docker/systemd, does not claim to know
the current instance and does not enumerate the private history. The preview
checks the same fixed target and returns an opaque key derived on the server
from the instance, the logical unit and the permission change. Time, a key
chosen by the client or a code revision of the unit do not make the same change
a new incident. The normal controls still validate the identity and the current
version.

If the preview finds the canonical operation already exists, it returns its
identifier with `existing_operation: true` and `observe_only: true`, without
creating an alias operation. The client follows that receipt; it does not apply
using a new key. The server checks the correlation again before an intent,
including when two old plans existed. An applied or restored operation gets no
other effect by switching keys. Uncertain results block new previews; status
and reconciliation stay on the original operation.

A new preview identifies the current verified association, but the correlation
does not grant the effect. A `planned` state, a valid clock, interface
confirmation and every existing gate are required. Expired plans proven to have
had no effect can get a new preview linked by
`prior_no_effect_preview_operation_id`: the earlier receipt and expiry are kept.
That does not renew an intent, does not repeat an application and does not
authorize recreating uncertain operations. The budget protection persists
across processes and also counts restores.

## Transport and trust boundaries

The native client uses a 48-second deadline, below the frontend's 50 seconds. A timeout or a lost response do not prove the absence of an effect: observe and reconcile the same operation, without automatic repetition.

The broker runs with a pinned UID and forwards the action family to the existing Unix socket client. The privileged server, started by the bootstrap and received through socket activation, uses `SO_PEERCRED` to require the client's expected UID; it validates size, framing and duplicated keys and does not return arbitrary exceptions. Frames of other families are delegated to the earlier server, whose identity is pinned. The bootstrap checks owner, mode, content and hashes of the exact set before importing verified buffers; the server and broker roles require distinct UIDs. The broker also queries the component guard through a socket, checks the root identity of the socket and the peer and fails closed for effects when the reservation cannot be confirmed.

The socket identity does not replace business authorization or interface confirmation. The UID, hash, mode and path checks are specific to the installed environment; they are not a portable authentication mechanism between machines or models.

The native adapter queries Docker through a single literal method and path to get the container's metadata, with a limited deadline and size. It checks name, Compose labels, network and listener; it discards the remaining fields, including environment, without exporting them to the MCP. **A read-only bind of a Unix socket does not restrict Docker API methods**: the boundary between the allowed method and broader access is the sealed code and its deployment, not a socket ACL. The systemd command is equally closed, run without a shell, with a verified binary and a restricted environment. There is no arbitrary command interface.

## Uncertain result, reconciliation and restore

The ledger records the intent before the command. A failure, timeout or inconclusive later check result in `outcome_unknown` or `restore_unknown`, without assuming success or repeating the write. Use status and reconciliation of the same operation: reconciliation only observes the instance and the list, and may classify the expected or the earlier value; it does not prove who made the change. If the instance changed or the list matches a foreign value, the state is kept and an investigation is needed; nothing is reapplied automatically.

To undo an applied operation, request its own recent restore preview. The restore compares the instance and the values, and returns only to the earlier value kept in that operation. An expired preview, an external change, an active reader or a conflict prevents the effect. Do not delete the ledger, locks or receipts to free an operation: that would remove evidence and concurrency and budget controls. The revoke action creates the fixed marker, closes new admissions and the client events approval, keeping ledger, history and quotas. It does not reenable the catalog nor prove the cancellation of an operation already in progress; receipts stay available for observation and recovery. The catalog query is a picture of the policy and the ledger, not a current health check of the service.

## Dependency map

| Module | Role and dependencies |
| --- | --- |
| `bootstrap.py` | Checks the bundle and the policy pin before loading the other modules; separates roles by UID. |
| `broker.py` | Composes the legacy broker, routes actions and queries the component guard. Depends on the legacy broker and the guard's socket. |
| `client.py` | Closed client of the existing executor's socket. |
| `server.py` | Root boundary with `SO_PEERCRED`, framing and delegation to the pinned legacy server. |
| `runtime.py` | Validates the external policy and hashes, connects controller, store and adapter, and projects passive admission. |
| `controller.py` | State machine, previews, quotas, reconciliation and restore rules. |
| `durable_store.py` | Protected ledger, own and shared locks, atomic writing and detection of concurrent changes. |
| `native_manager.py` | Validation of container, network, unit and dependencies; fixed Docker query and restricted systemd call. |

The deployment still depends on the diagnostic service and its two helper files, the expected unit and drop-in, the systemctl binary, the Docker socket and alias, the earlier executor and broker, the component guard, the shared lock, the protected state directory and the environment-specific hash policy. Their presence in the sources does not confirm the configuration or operation of those components.

## Installation and recovery: gaps for reproduction

This package has no public installer, complete deployment manifest, reviewed definition of the binds and units, or a public policy that can be applied. There is no reproducible instruction to create or copy the private approval, nor the pins of the current installation; do not invent them or publish their values. Copying the modules does not install or enable the capability.

Before a future deployment, it is necessary to publish and review the sources and tests of every relevant dependency, an idempotent and reversible installation procedure, a manifest of files/modes/UIDs/sockets/binds and privilege limits, and a mechanism to produce and approve the specific policy locally without exporting secrets, IPs or identifiers. The procedure must pin the hashes of the bundle, binary, dependencies and delegates, keep the earlier chain, reconcile the entry points and demonstrate rollback without erasing the ledger. It must include synthetic tests and controlled validation of the effective integration, including transport, guard, concurrency, failure after intent, reconciliation and the restore preview. Until then recovering a real installation requires the operational procedure approved for that environment; this document does not authorize generating a new policy, changing units or restarting services.

## Portability between clients and models

The contract is expressed through tools, states and confirmations, not through a specific model. A different client or model must keep the same operation key, read the preview, present the required confirmation, respect refusal and uncertain state and use status/reconciliation without automatic repetition. It must not promote catalog metadata to proof of effect or health. Interface compatibility, authentication and confirmation handling must be tested for each client; switching models grants no additional authorization and does not guarantee the interface controls are active.

## Deployment inventory and local review

This manifest records what the sources and the accessible metadata showed on the installation examined. It is a basis for local review, not an installer, authorization, automatic recipe or guarantee of reconstruction. Private values are represented by `<local>`; the authorized operator must obtain and check them on the host itself, without copying them into public documentation. Do not publish the policy, ledger, identifiers, addresses or configuration hashes. Check the effective units and their drop-ins at the time of the change: a list of files on disk does not prove which mounts and properties are active in a process.

### Fixed inventory

| Item | Path or unit | Observed or required identity |
| --- | --- | --- |
| Bundle | `/usr/local/lib/raspberry-nodered-binding/` with `bootstrap.py`, `broker.py`, `client.py`, `controller.py`, `durable_store.py`, `native_manager.py`, `runtime.py`, `server.py` | Directory root:root 0755 and modules root:root 0644 observed; identity and hash checks by the bootstrap. |
| Private policy | `/usr/local/lib/raspberry-nodered-binding/approval.json` | Pinned local file; content, configuration hashes, addresses, IDs, seeds and validity not exported. Review identity and content locally according to the access policy, without adding them to the package. |
| State | `/var/lib/raspberry-nodered-binding/` | Directory root:root 0700 observed; ledger, lock and revocation marker are protected state, not part of the distribution. The store requires protected root 0600 files and does not follow links. |
| Shared lock | `/mnt/data/docker/.daily-maintenance.lock` → `/run/raspberry-storage-inputs/daily-maintenance.lock` | Read-only bind configured in the storage drop-in. The policy pins the object's identity in the namespace; obtain and check locally the expected device/inode and UID/GID/mode, without publishing private values. The placeholder visible outside the namespace does not prove the effective bind. |
| Metrics for headroom | `/mnt/data/docker/.local-state/storage-maintenance` → `/run/raspberry-storage-inputs/metrics` | Existing storage bind; check the effective mount and local identity, without including state data. |
| Earlier delegates | `/usr/local/lib/raspberry-mcp-storage/server.py`, `/usr/local/lib/raspberry-mcp-storage/broker.py` | root:root 0644 observed; the runtime requires hashes pinned locally in the policy. The whole earlier chain must be kept. |
| Reader dependencies | `/usr/local/lib/raspberry-nodered-diagnostics/sidecar.cjs`, `/usr/local/lib/raspberry-nodered-diagnostics/root_snapshot.py` | root:root 0644 observed; hashes checked locally before inspecting or acting. |
| Target unit | `/etc/systemd/system/raspberry-nodered-diagnostics.service` | Local service user and group `raspberry-mcp`; check owner, mode, hash, effective state, general deny and permissions locally. Do not publish addresses. |
| Target's dynamic drop-in | `/run/systemd/system.control/raspberry-nodered-diagnostics.service.d/50-IPAddressAllow.conf` | When present, the code requires a format and values consistent with the systemd state; do not replace or delete it when finding foreign content. |
| Executable | `/usr/bin/systemctl` | Trusted root executable file, hash and identity pinned and checked by the adapter; the applicable hash must be checked locally. |
| Executor socket | `raspberry-admin-executor.socket` → `/run/raspberry-admin-executor.sock` | root:`raspberry-mcp`, mode 0660 observed; the server validates `SO_PEERCRED` of the expected client. |
| Guard | `raspberry-component-guard.socket` → `/run/raspberry-component-guard.sock` | root:`raspberry-mcp`, mode 0660 observed; the broker checks type, ownership, mode and the peer's root UID. |
| Docker bridge | `/run/docker.sock` → `/run/raspberry-nodered-binding-inputs/docker.sock` | Optional read-only bind in the executor unit; the socket still allows API operations according to the code that uses it. The host placeholder does not prove the bind inside the namespace. |
| systemd entries | `raspberry-admin-executor@.service` and `raspberry-mcp-operations@.service`, both with the drop-in `zzzzzzz-nodered-reader-binding.conf` | The drop-in selects the bootstrap with locally pinned hashes; root server, broker UID 1001, checked by the bootstrap. Do not publish the policy's pins. |

The executor's base unit uses a private network, address families restricted to Unix, `NoNewPrivileges` and system protections; the existing drop-ins add writable state and binds. The operations unit has its own sandbox and its other drop-ins. The diagnostic unit has other binds and functional dependencies that must be kept whole; this inventory does not authorize removing or replacing them. Check the order and effective content of every relevant drop-in, not just the file with the latest name.

### Review and recovery sequence

1. Identify locally the effective units, drop-ins, files and delegates, users, permissions, namespace mounts and applicable pins. Compare the installed code with the reviewed sources and inventory any divergence. Do not copy the policy or private values into logs, public artifacts or conversations.
2. Review the change plan and confirm the authorization that applies to the specific effect. Before acting, keep in a protected private place the code files, units and drop-ins that would be changed, their metadata and pins, and an inventory of the earlier chain. Protect the existing policy and ledger; ensure backup consistency under the environment's lock procedure. Do not overwrite or restore the ledger for convenience: that can erase recent intent and budget.
3. Prepare outside the runtime the reviewed bundle and tests, the permissions manifest and the rollback plan. Check dependencies and hash changes consistently across every entry. The specific policy and its approval must be handled locally by the authorized person in charge; no approval generator is provided here.
4. Before applying any package, check the host's health and resource margin, the absence of uncertain operations and concurrent changes. Installation and any reload must follow a reviewed procedure that keeps residential services running and limits the intervention to what is needed. This document has no executable sequence or guarantee that a change can be applied without interruption.
5. After the change, first validate the chain and the passive admission. Interface confirmation, network state and execution are distinct evidence. A preflight available only with the policy disabled does not prove the complete production path. Any check with effects requires appropriate authorization and separate planning.
6. On failure, stop new attempts. Keep receipts and evidence; if there is an uncertain intent, use status and reconciliation of the same operation and do not repeat the write. An applied change can only be restored by its own fresh restore plan, with a state comparison. If instance or value diverges, keep the condition for investigation. To roll back a code/units deployment, the operator must use reviewed private backups and a specific sequence that keeps bundle, pins, delegates and units consistent; this manifest provides no validated automatic rollback. Do not restore the ledger to an earlier point or restart host or stack as a shortcut.

### Open items for a reproducible installation

Publish and review an executable manifest and an idempotent installer, the complete definition of the services and mounts, a local provisioning and approval mechanism without private data, preservation and validation of the delegates, isolated and integration tests, consistent backup and a rehearsed rollback. Confirm the effective protection of the Docker socket and the guard's execution in the real namespace. Until there is evidence of these steps, treat the installation as host-specific and do not claim this document rebuilds it.

## No requests in the optional mounts

The Kia snapshot cannot treat the existence of an optional bind's target as proof
of a request. When the source disappears, an old empty target may keep existing
in the namespace. `root_snapshot.py` requires the read-only mount of the matching
fixed source and checks type and device; an inconsistent identity or an
indeterminate read produce unknown. A file that is really mounted and empty is
not confused with a target without a mount.

These indicators describe the mount observed when the reader started, with the
snapshot's time; they are not continuous tracking of the queue. The MCP
projection keeps that limitation explicit. Do not send an audit or repair based
only on these indicators: reconcile the receipt and the admitted origin before
any effect. The tests use synthetic files and mountinfo, without residential
requests or commands.
