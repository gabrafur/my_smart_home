# Communicating with existing threads

[Português (primary)](workspace-communication.md) · [English](workspace-communication.en.md)

The client may forward messages to threads of the same project and daemon when
the Root policy `workspace_thread_communication` is enabled. `codex_task_list`
reports that admission and its deadline. Approval to communicate does not
transfer execution permissions between threads and does not renew the grant.

The maintenance metadata selects the current policy by `task_policy` in
observation mode. A `raspberry-task-policy-v2` grant with
`lease_kind=persistent_revocable` may publish a null deadline for workspace, but
it only becomes eligible with a confirmed peer proof, recent evidence,
communication enabled and revocation observed as absent. An unknown schema or
lease, an unconfirmed peer and expired evidence keep the gate closed. The
administrative grant stays independent; a null workspace deadline does not
enable it.

The final projection keeps that distinction: a null deadline requires the exact
v2 schema and lease, an active canonical workspace admission and recent evidence
from that source without error; a partial failure in another domain does not
replace that diagnosis. Because the frontend keeps ESM modules in memory,
publishing the files and validating their hashes does not prove that the
process loaded the new projection. After loading through the frontend's existing
lifecycle, functional acceptance requires a real MCP answer with the eligible
workspace actions and administration closed; quotas, reconciliation and
interface confirmations still apply.

The snapshot uses the existing lock in read mode and aggregates both ledgers,
including historical sends of the legacy policy. It creates no database or
table, sends no RPC and does not renew the legacy deadline. Metadata eligibility
remains subject to the atomic preflight, the quotas, reconciliation and the
interface confirmations; it does not prove delivery, execution or functional
recovery.

Use `codex_task_send` with a new operation reference and the known UUID of the
recipient, without hyphens, in `task_id`. An existing task record with that ID
always takes priority; there is no fallback to get around its admission.
Discovery stays partial: fixed references, registered tasks and up to 64
communication references already used; it does not enumerate private
conversations.

The bridge checks the owner and the exact socket identity, a fixed project, a
persistent thread, the `openai` provider and an included signature. In the
`active` state, it sends a single `turn/steer` with `expectedTurnId`; in `idle`, a
single `turn/start` without changing model, permissions or approvals. It does not
interrupt, resume, clone or recreate the recipient. `notLoaded` is refused: the
current metadata do not prove the profile needed for a faithful resume. It does
not mean the thread is finished. Native contract:
[OpenAI App Server](https://learn.chatgpt.com/docs/app-server).

The record uses the internal namespace `workspace:<UUID>` in the existing sends
table, without creating a task. Quotas, interval, serial lock, revocation,
deadline and interface confirmations stay shared. The intent is persisted before
the send. A lost answer stays uncertain; repeating the same reference only reads
the receipt, never sends again. A pending or uncertain operation may also
prevent communication with another thread.

An acknowledged message may get a continuation in the same active turn without
waiting for it to end. Every pending send must have a verified ACK and belong to
the same recipient and the same turn; the native preflight must confirm that
turn again. The limit is eight pending messages, also keeping the policy's quota
and interval. The continuation does not change the earlier receipt or mark it as
reconciled. Reserved repair tasks, uncertain deliveries, missing ACKs and
different turns still block sending.

`codex_task_status` reads only the registered turn. A public assistant answer is
limited to 4 KiB, sanitized and exported only when its position after the
post-send boundary is proven. Secrets, addresses, authentication codes, tool
content and history stay hidden. The exact operation reference in a later answer
proves the ACK; RPC acceptance, the end of the turn and the absence of an error do
not replace it. An ACK does not prove the request was carried out or that the
house recovered functionally either.

The terminal observer exports only an opaque reference, hash, state and times;
the namespace and the thread IDs do not cross the event. Observing a terminal
records its hash, state and text availability in the additive table
`result_checkpoints`, inside the existing database and space limit. The status
publishes `central_checkpoint` when its hash matches the current receipt.
Reconciliation also ensures that record in the same transaction before the
acknowledgment; the client does not need to write a file or send a task.
Unavailable text stays unknown and `functional_recovery_proven=false`: the
checkpoint does not invent a result or prove a repair. Reconcile the exact
terminal hash. Never reconcile an active turn or use another reference to get
around an uncertain delivery.

The synthetic regressions live in the aggregators `owner-thread-access.test.mjs`
and `task-terminal-observer.test.mjs`. They use temporary databases and a
simulated transport. Installation, RPC acceptance, real ACK and functional
execution require separate proofs through the MCP interface; the tests do not
touch the house's devices.
