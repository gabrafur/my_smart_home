# Codex tasks and threads through the Raspberry MCP

[Português (primary)](task-control.md) · [English](task-control.en.md)

> Historical reference for the stage or candidate described. The current
> catalog and admission must be checked in the [operational index](../README.en.md).

> This document goes with the candidate kept in `task-control/`, which uses
> `codex_threads_list`. The installed version observed on 25/10/2026 uses
> `codex_task_list` and adds the administrative delegation `eva-admin-`.
> See the [current manual](../README.en.md) and the
> [provenance of the active sources](../../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json).
> Do not apply the candidate's historical manifest over the installed policy.

Current access to the coordinator uses the reference `coordenacao_meta`. Even
with an old catalog, `maintenance_capabilities({"host":"raspberry"})` exposes
the metadata and the sanitized work summary in
`evidence.data.authorized_thread_observations`. See the
[current access procedure](task-observation.en.md#querying-the-coordinating-task-from-the-mcp-client).
The summary may be out of date and does not replace execution receipts.

This extension lives in `scripts/raspberry-mcp/task-control/`. The client's
catalog only represents this version after the release is installed. The
presence of descriptors does not prove that a task ran or finished.

## Scope and reconciliation

The broker keeps the validity, boot, socket identity, personal signature,
limits and allowlist of the installed policy. It does not query other
computers. The listing covers only the threads of the existing allowlist and
the identities recorded by the adapter. The host coverage is explicitly
partial. Adding other threads requires specific approval and another policy;
the listing does not change the scope, the validity or the admission of sends.

A creation with a confirmed durable identity may be blocked for sending.
`durable_blocked` with `reason=profile_mismatch` means the profile returned by
the daemon does not match `workspaceWrite`, without network, in the fixed
project. The adapter keeps the block; it does not change the profile or
recreate the thread. `thread_not_ready` and `profile_unconfirmed` also prevent
sending.

The creation check may use `thread/resume` to inspect the profile, without
starting a turn. The **listing** uses only `thread/read` and
`thread/turns/list` with `itemsView=notLoaded`, without resume, creation,
naming, sending or reading raw items/history.

In `codex_task_send`, use the `task_id` of the record created by the adapter.
The `blocked_no_resume_profile_proof` policy describes the workspace reference
route, identified by the compacted native UUID without a matching record.
Workspace references still have no resume. The `resume_scope` field of the
registered task identifies the path that requires a new admission.

For a task with a proven project binding, the preliminary check reads durable
identity, project and account and quota availability. After the send intent is
recorded, the adapter checks the sealed admission and makes a single
`thread/resume` call with the exact ID and `excludeTurns: true`. The resume
provides no configuration. Before calling `turn/start`, it checks the effective
profile, provider, account and quota, project, idle session and, again,
admission. A `notLoaded` state admits this path when there is native metadata
of the persisted thread. Missing metadata or a lost response still closes the
send. The send receipt and the creation receipt bind task, thread and turn
without disclosing the account.

### Resuming a task registered by Eva

In the Raspberry — Eva project, `can_accept_input=false` describes the
thread's immediate readiness. The listing and the creation status say
separately whether `codex_task_send` can try to resume it. The earlier catalog
described the refusal of workspace references without making that scope
clear. The current descriptor identifies the send by the `task_id` of the
creation receipt.

| Evidence | Eva's answer |
| --- | --- |
| Verified record, durable metadata, `notLoaded`, `resume_tool=codex_task_send`, `resume_reason=fresh_preflight_required` | Request the send with the creation `task_id` and confirm in the interface. The final admission happens in the broker. |
| Unloaded workspace reference or binding without proof | State the reason and keep the existing conversation. |
| `thread_busy` | Wait for the current turn. |
| `thread_not_found` | Report the confirmed absence for the exact identity. |
| `registered_thread_metadata_unconfirmed` | Existence could not be proven. Do not test existence by resuming. |
| `registered_history_changed` or `registered_history_unconfirmed` | The bridge found another history file or could not identify it. Keep the refusal receipt. |
| `registered_resume_refused` | The daemon refused the resume before the send. Record the refusal. |
| `registered_resume_unconfirmed`, timeout or uncertain delivery | Observe `codex_task_status(kind=turn)` with the same `operation_id`. Keep the receipt and the replay block. |

The bridge checks the history before and after the resume by the canonical
name, device and inode of the regular file. Equivalent paths through the
profile directory point to the same file. The check uses only filesystem
metadata.

**Preparation and publication.** In the review checkout, as an unprivileged
user, run `python3 -B scripts/raspberry-mcp/registered-resume/prepare.py`.
It compares the five sources with the bases recorded in `SOURCE-MAP.json` and
checks the hashes of the five native files. An already applied installation
returns `installed: true`. A mix of versions requires inspecting the receipt.
The option `--output <new-directory>` materializes the five files in private
staging outside the repository. The four task modules keep the installation's
bindings. In the frontend only the list and send descriptions are replaced.

On the approved publication, an operator prepares under `/root` a new Root0700
directory. They copy into it the five rendered sources, `SOURCE-MAP.json` and
`scripts/raspberry-mcp/registered-resume/activate.py`, all Root0600. In the
sealed directory, they run `python3 -I -S -B activate.py plan`, then `apply`
once and `verify`. The plan includes beforeimages, task policy, enrollment of
the same peer, repair and component dependencies and the pin of the guard unit.
The swap uses the daily lock and the broker and attestor locks. systemd reloads
the unit definition without restarting services. The native proof checks the
same peer and the new policy. The historical installer on this page belongs to
another version.

**Acceptance in ChatGPT.** Refresh the catalog of the projects and services
connector in Eva and check both descriptors in the new session. In the
dedicated test task, keep the turn counter and observe `notLoaded` from
inactivity. Check the registered route in the listing, send a harmless message
once, observe the same ID and reconcile the terminal hash. Check the same task,
thread and project, one creation and an increment of exactly one turn. Record
the sanitized answer separately, when available.

**Rollback.** In the same Root directory,
`python3 -I -S -B activate.py rollback` checks the installed hashes by CAS and
restores the earlier sources, policy and references together. The attestor
revalidates the peer to restore the original proof. Then run `verify`. Reopen
the client's catalog and check the earlier description. The test receipts stay
in the ledger. If publication or rollback returns an uncertain result, observe
the original operation before any other attempt.

`codex_task_status` tells apart confirmed creation, a send missing from the
record, an accepted send, an `inProgress` turn, `completed`/`failed`/`interrupted`
results and uncertainty. `notLoaded` is only a daemon loading state. A send
without a receipt returns `state=not_recorded` and
`send_state=not_sent_by_adapter`; that statement is limited to the adapter.
Uncertain receipts already recorded are never sent again, including after a
restart.

When there is no receipt, the route (`scripts/raspberry-mcp/task-absence/`)
answers `state=absent` with `reason=task_not_found` or `send_not_found`, without
an MCP error; before, some clients showed this as `INVALID_ARGUMENT`. The
absence covers only the adapter's retained receipts, does not authorize
creating a task or repeating an effect, and refusals or uncertainty stay as
errors.

Since 29/11/2026 the same route also translates refusals of `codex_task_create`
and `codex_task_send` that happen before any recorded intent (validation,
`task_key` outside `^[a-z][a-z0-9-]{2,63}$`, budget, spacing, memory/disk/CPU
pressure, earlier task pending reconciliation). The client gets
`state=refused` with `reason`, `meaning`, `task_created=false` and
`instruction_sent=false`, instead of an `INVALID_ARGUMENT` without a cause.
Other codes, conflicts and uncertainty stay as errors. Installation: Root
operator `scripts/raspberry-mcp/task-absence/refusal-upgrade.py` (CAS over v1,
`rollback`).

A task's result (`answer`) is only released when the final JSON passes the
broker's filter. An `https://` link, private IP or secret in
`summary`/`next_step` holds back the whole answer (`answer_withheld=true`); that
is why the instructions for Eva's threads (`.codex/instructions/eva-threads.md`)
forbid links in that answer.

## Reply and admission of Eva's tasks

Eva's tasks go through `scripts/raspberry-mcp/eva-tasks/server.py`.
`codex_task_status` with `kind=turn` separates three facts:

- **Ending:** `state` says how the turn ended.
- **Content:** `reply.state` is `available`, `withheld` or `none`, with a `reason`
  in the last two. The text (`summary`, `next_step`) comes with the operation, turn,
  time, limits and `result_hash`, the value `codex_task_reconcile` asks for. It is
  the same before and after reconciling and after archiving.
- **Functional proof:** `functional_recovery_proven` is always `false`. Check the
  effect in the house with another read.

`maintenance_capabilities` includes `evidence.data.eva_task_admission`: whether
`create` and `send` would be accepted now, the reasons in `blocked_by`, the time of
the next send and the pending operations. It only reads and authorizes nothing.
Account, quota and conversation are checked only on request. `unknown` does not
mean open.

The repository file uses `${EVA_PROJECT_ID}` in place of the project ID.

## Incident binding and admission diagnosis

The current export in `scripts/raspberry-mcp/runtime-source/task-control/`
records the authenticated binding between object, revision and send in the
adapter's audit. The structured context keeps the source's objective,
acceptance and evidence. A diverging identity refuses the send; time, title or
ID prefix are not enough proof to fill in a missing historical binding.

The listing and the receipts expose `incident_binding`. Without an earlier
record, they return `unknown` and `no_recorded_binding`; they do not rewrite
history. The projection validates every retained binding before showing the
first and the most recent one. This binding proves the origin of the request,
not the cause or the recovery of the incident. Metadata errors of a thread stay
separate from the global collection error, keeping their recorded identity.

Communication distinguishes `closed_peer_unconfirmed`,
`closed_legacy_transport`, `closed_revoked`, `closed_disabled` and
`closed_expired`. Only comparing with a deadline that has really expired
produces the last state. Opening the workspace grants no administrative
admission; each effect still requires its own preflight and the applicable
interface confirmations.

Installing these deltas requires closing the hashes of sources, policies,
enrollment and the units that reference them, with native attestation of the
same peer, CAS and its own inverse. Do not copy this sanitized export directly
over the runtime or fabricate the peer proof. On an uncertain result, observe
the same plan and the receipts before recovering or rolling back.

## Tools and schemas

The full executable schemas are in
[`task-tools.mjs`](../../../scripts/raspberry-mcp/task-control/task-tools.mjs).
Every input object rejects additional properties. `host` is always
`raspberry`; operation/task IDs are 32 lowercase hexadecimal characters.

| MCP tool | Required fields besides `host` | Effect |
| --- | --- | --- |
| `codex_threads_list` | `limit`: integer 1–50; `cursor`: opaque string up to 512 characters or `null` | Read-only |
| `codex_task_status` | `kind`: `creation` or `turn`; `operation_id`: ID | Observation and receipt update |
| `codex_task_create` | `operation_id`: ID; `task_key`: key; `objective`: text up to 4,000 characters; `acceptance`: text up to 1,500 | Creation, without sending the objective |
| `codex_task_send` | `operation_id`: ID; `task_id`: ID; `text`: text up to 6,000 characters | Send under the existing gates |
| `codex_task_reconcile` | `operation_id`: ID; `result_hash`: hexadecimal SHA-256 | Acknowledgement of a terminal receipt; never sends |
| `codex_task_revoke` | None | Blocks new sends, keeping receipts |

The connected client may prefix these names with the plugin name.

A first page uses:

```json
{"host":"raspberry","limit":20,"cursor":null}
```

The answer includes `observed_at`, `collection_error`, `coverage`, `scope`,
`ordering`, `pagination_consistency`, `data`, `next_cursor`, `authorized_count`,
`latest_created_thread_id`, `latest_adapter_created_thread_id`,
`latest_executed_thread_id`, `latest_execution_coverage` and `automatic_retry`.
Times are Unix seconds; missing information is `null`.

Each item includes `thread_id`, `safe_title`, `origin`, `source`, `created_at`,
`last_activity`, `state`, `can_accept_input`, `task_id`, `operation_id`,
`operation_state`, `last_execution`, `observed_at` and `collection_error`.
Adapter threads also include `creation_state`. `can_accept_input` describes
the capability observed in the daemon; it does not authorize a send through the
adapter. Each item declares
`adapter_send_requires_fresh_profile_validation=true`.

Native titles stay hidden. Only fixed labels of the adapter's tasks can be
returned. `open_link=null`: this integration does not yet provide or validate
open links, so it declares no compatible platform. No URL is synthesized.

Ordering: descending activity, with ties broken by ascending ID. The cursor
binds the page limit to the authorized set. A change in that set invalidates
the cursor. Pagination is live, without a snapshot: new activity between pages
can change a thread's position. Failures keep the row with an unknown state and
an explicit error; the activity may be unknown. A failure reading the records
returns `registry_collection_failed` and `authorized_count=null`, without
trying to discover threads outside the scope.

`last_execution` describes only the last persisted turn observed and contains
ID, state and start. The last-execution indicator compares those starts, not
creation times or the absence of loading. Its coverage is limited to the last
turns of the authorized threads, with an explicit error when the collection was
not complete. An uncertain send stays uncertain even if another turn of the
thread has finished.

## Installation and validation

The installer requires the policy and the base files with exact hashes. It
keeps every authorization field and updates only the hashes of this
extension's code. It does not change databases or receipts. It backs up the
replaced files, reads them back and restores the files if the application
fails. It restarts only `raspberry-mcp-tunnel.service`; the broker stays
socket-activated.

```sh
python3 -B scripts/raspberry-mcp/task-control/install.py --check
sudo python3 -I -S -B scripts/raspberry-mcp/task-control/install.py --apply
```

`--check` does not install. If the policy, boot or validity changes, prepare
and review a new release; do not adjust the hashes automatically to get around
the gate. The root command depends on real administrative access to the host.
It is not covered by the MCP executors of other migrations or by the old
sealed helpers.

Targeted test, also discovered by `scripts/test-all.mjs`:

```sh
./scripts/run-resource-safe.sh node --test scripts/raspberry-mcp/task-control/task-rpc.test.mjs
```

The regressions cover incompatible profile, identity confirmation, uncertain
creation, uncertain send after reopening the database, turn in progress and
terminal, pagination, ordering, old/new threads, `notLoaded`, collection
failures, privacy and byte-for-byte preservation of the databases during the
listing. The installer tests use only temporary directories: they check a
preview without writing, refusal of a changed release and of an expired
validity, preservation of the authorization and rollback both after a restart
failure and after a replacement that already took effect before a sync
failure.

After installation, query through the connected MCP client the creation
receipt, the original send and every page of `codex_threads_list`. Compare
with the daemon and confirm the listing added no tasks or sends. This real
check stays mandatory even with every synthetic test passing. Do not send an
artificial turn to prove the listing.

Daemon read contract:
[official OpenAI documentation](https://learn.chatgpt.com/docs/app-server).

## Client broad policy

The client policy (`client-policy.json` of the task observer) accepts the
optional extension `broad_task_profile`, with an exact contract: profile
`danger-full-access`, `on-request` approval reviewed by the user, the project's
`cwd`, mandatory interface confirmations and no legacy administration. The
broad events worker and the maintenance's fixed installer
(`validate_client_policy_payload`) apply the same contract. Extra fields, a
different scope or non-boolean flags are refused.
`scripts/raspberry-mcp/installer-broad-policy/` derives that change in the
installer and moves only its pins: `owner-policy`, `install-enrollment`, the
package registration approval, `catalogue-manifest` and `bootstrap-manifest`,
whose domain is inert.

Swapping the policy in use follows the native cycle of the client package:

1. The current installation's own rollback by Eva, with interface
   confirmation. It returns the expired v1 policy, which counts as an inactive
   base.
2. Scoped registration of the new package, adjustment of the worker's hash
   pair in `install-enrollment` and package selection, done by a Root operator.
3. A new installation by Eva.

While the base is inactive, the client's event continuation stays stopped.

The client lifecycle marks the operation as `uncertain_observe_only` if any
exception happens after the files are written, including when confirming the
start of the services. For installation, the Root post-start observation
resolves that case. For a rollback, nothing resolved it, and the operation
blocked every new maintenance. `scripts/raspberry-mcp/client-rollback-completion/`
fixes `native_binding.py` in three places:

1. The diagnosis also records the codes of lock rechecking and sealed reading,
   so the next failure shows the real cause.
2. The status accepts an immutable Root proof of a completed rollback. It pins
   the bytes of the lifecycle, file and reference receipts. The operator only
   writes it after checking, once, that the live files and references match the
   receipts and that the three services are active.
3. That proof also stops counting the operation as pending.

Nothing is repeated or restarted.

The maintenance gateway (`cg_completed`) also accepts that proof
(`gateway_derive.py`). Without it, a proven rollback kept the delivery of the
client continuation off (`Root_standing_unconfirmed`), even with the next
installation completed.

The Events worker is one of the four managed sources of the client package
(`client_events_worker`, alongside the continuation policy and the two
projections). The gateway only attests the standing when the four live files
equal the `after_sha256` of the selected package and the worker is in the
enrollment allowlist. Installing another worker outside that lifecycle closes
the grant: `cg_state` fails with `grant_managed_four_sources_unconfirmed`,
`cg_worker` with `grant_worker_source_pin`, and `events_status` shows
`Root_standing_unconfirmed` with `last_dispatch=blocked`. That stopped delivery
from 30/11 11:08 to 02/12 22:59. The fix brought back the registered worker and
moved the pin of the client leaf in the component policy, with the `guard`
unit, restarting only `raspberry-mcp-events`. The `delivery_receipt` route
(tool `events_delivery_receipt_read`) stayed out of the installed worker. To
bring it back, it needs a new registered package and the native swap by Eva,
with interface confirmation; do not copy the worker straight to
`/usr/local/lib`.

The cause of the uncertain swaps in `tunnel_start_pending` was a race. The
events worker is `Type=simple`, and after `start` the process stays about
730 ms as `(python3)` with UID 0, before the `exec`. The lifecycle read the
worker's identity in that window and refused.
`scripts/raspberry-mcp/client-worker-start-race/` makes `post_start` wait, with
a deadline bounded by `maximum_phase_seconds`, only for those pre-`exec`
refusals. Any other refusal stays immediate.

With the continuous component runtime (closure 3a), the `job` and `validate`
units run `continuity_entry.py <anchor>`. The anchor pins the scope of the
component policy without the two leaves the client manages (worker and repair
policy). That is why `scripts/raspberry-mcp/client-reference-continuity/` makes
the recomposition of the client's references keep those units intact, instead
of refusing them. The `guard` is still repinned.

## Codex account state

`codex_account_status` (read-only) shows the usage state of the Codex/ChatGPT
account that serves `codex_task_create` and `codex_task_send`: plan, whether
included usage is available, limit reached, paid credits and reset time. The
broker (`scripts/raspberry-mcp/codex-account-status/`) runs per request as the
app-server's owner and only calls `initialize`, `account/read` and
`account/rateLimits/read`. It returns no token, email or account identifier.

`task_control` reduces the quota refusal (`included_quota_unconfirmed`) to the
generic code `task_rpc_unconfirmed`, and it was not changed because it is pinned
by the task policy and by the component anchor. So the frontend route attaches
the account state to every failure of `codex_task_create`, `codex_task_send`,
`codex_thread_send` and `codex_repair_submit`. It only sets `likely_reason`
when the refusal is the generic one; specific refusals keep their own code. The
observation comes after the refusal and does not prove the backend's reason.
