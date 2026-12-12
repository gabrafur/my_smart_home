# Architecture and authority of the Raspberry MCP

[Português (primary)](architecture.md) · [English](architecture.en.md)

| Layer | Contract and limit |
| --- | --- |
| AI client and model | Choose goals and interpret answers; their identity does not widen permissions |
| MCP protocol | Initialization, discovery, JSON Schema and calls; grants no administrative authority |
| Transport | Socket/relay, existing tunnel or optional gateway; authenticates access without renewing the scope |
| Protected local policy | Defines targets, bindings, hashes, validity, quotas, gates, revocation and audit |
| Executor adapter | Current task implementation through the Codex daemon, with checked identity and profile |
| Producers and effects | Natural facts stay with their producers; residential policies belong to Node-RED |

Swapping the client or its model requires no other Root grant, new quotas or
executor credentials. Transport credentials only change when the chosen
connection really requires them. A new principal requires authorization to
access the transport, without inheriting powers from a conversation. To replace
the executor, an adapter must be implemented, keeping idempotency,
reconciliation, profiles, quotas and evidence, and it must be accepted. That
swap has not been delivered yet.

The observations below describe the installation and its recorded acceptances.
The current state and admission must come from the real tools. A healthy
service with an expired lease still has no authorization to run new effects.

## Authority and operation

Authority comes only from the approved, current local policy. The MCP client
forwards administrative goals to the local executor through the existing tools;
documentation, client identity and model grant no access. The client may
request diagnosis, code fixes, a reviewed deployment and service recovery
within the goal; it is not limited to the `repair_health_summary` checker.

There is no free-shell MCP tool. The local executor has administrative access
through the already authorized account, and the API receives goals, acceptance
criteria and IDs, not commands or privilege settings. Root ownership of the
code and policies prevents a call's parameters from widening that
authorization.

The real acceptance confirmed native UID 1001 and administrative UID 0. This
proves the authority route; it does not prove the completion of every future
fix nor end-to-end proactive autonomy.

Validity, scope, quota and grants are looked up in the protected local policy.
Installing or swapping a client/model does not renew them. An expired admission
stays blocked until a specific authorization; keep existing costs and work.

Expiry closes new creations, sends, preflights and profile changes. Queries of
already registered identities and recognition of terminal hashes stay
available. These reads still validate root code and policies; a daemon query
requires the same boot and the approved peer identity. If the peer cannot be
confirmed, a send in progress keeps the stored state with an explicit
collection error. That does not make it completed. A creation reconciliation
that still depends on `resume` stays blocked. In the listing, the daemon may
stay idle and able to receive input while `adapter_send_admission=closed` and
`can_accept_input=false` show the adapter's real block. The cursor takes that
admission change into account.

## Installed components

The [exported active sources](../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json)
let you audit the task, administration, projection, Events and
instrumentation extensions. The manifest records hashes of the origin and of the
published file. The normalizations are described per file in the manifest:
private identities use markers and some time limits are disarmed with zero.
This set is a capture of sources with bindings removed, not an installer over
the active policy. Policies, credentials, databases and private receipts do not
belong to the public package. Do not copy these files directly over production
without reviewing the bindings and updating the root policy hashes.

The earlier candidate in `scripts/raspberry-mcp/task-control/` was kept. It has
a different implementation and baseline, uses `codex_threads_list` and must not
replace the active version just because it lives in the same repository.

| Component | Location / role |
| --- | --- |
| MCP frontend | `/var/lib/raspberry-mcp/root/app/`; JSON-RPC and descriptors |
| Local socket | `/run/raspberry-mcp/mcp.sock`; access through Unix permissions |
| stdio relay | `/usr/local/lib/raspberry-mcp/relay.py`; fixed target, no arguments |
| Operations broker | `raspberry-mcp-operations@.service` instances |
| Task adapter | `/usr/local/lib/raspberry-task-control/` |
| Result observer | `/usr/local/lib/raspberry-task-terminal-observer/`; limited query of registered sends, without sending or changing the ledger |
| Projections and fixed repair | `/usr/local/lib/raspberry-repair-control/` |
| Protected per-component core | `/usr/local/lib/raspberry-component-repair/`; initial profile of the host observer, jobs, CAS, validation and receipts |
| Inference executor | Existing Codex daemon on the Raspberry; subscription included |
| Administrative account | logical binding `executor_admin`; local grant with its own validity |
| Current remote transport | OpenAI Secure MCP Tunnel; existing authentication |
| Durable audit | Task database, receipts and the plan's central checkpoint |

The protocol between chatbot and MCP is independent of the client's model. The
task backend of this installation still uses the existing Codex daemon.
Swapping the client chatbot neither swaps that executor nor creates
authorization for a paid API. Swapping the executor too requires its own
adapter, review and acceptance; it is not proven in this installation.

## Observation, events and client continuation

The existing collector can publish results of registered tasks through a closed
observer. It checks the policy and the approved daemon identity, queries at most
one pending send per sample and delivers only metadata to the Events worker. It
does not create, resume, send or reconcile tasks. The worker gets neither the
daemon socket nor the project's private data.

The `task_terminal` topic requires the client's explicit opt-in and stays
separate from `ha_notification`. The migration keeps history, start, expiry
and quotas; the [protocol reference](reference/events-protocol.en.md#continuation-from-task-results)
describes the controlled transitions and the preservation of uncertain results.

The approved client policy may allow triage of a natural incident and follow-up
of a terminal. `continuation_ready` brings together scope, freshness and
approval; it does not prove admission for a new send, client execution or
repair. The client checks the exact receipt and its hash before reconciling and
tells a completed turn apart from a functional result still blocked or
incomplete. The continuation proof does not replace the proof of a spontaneous
start, an admitted effect and functional recovery. The cycle does not use a PC
browser; that browser is only an optional way to configure and check the
client.

## Open items that must not be hidden

The catalog and coverage differences recorded in earlier reports are
historical; discovery and the current capabilities decide the available
surface. The per-component core uses the already published task tools, and its
admission diagnosis was received through the real MCP. This does not enable the
twelve prototype tools nor other repair profiles. Recurrence in the
per-component core stays disabled and the task backend is still Codex. A
client's action policies on events have their own approval and admission; they
are not a maintenance schedule on the host and do not enable other profiles.

An installed file, an active admission, an isolated test and a loaded hash are
distinct proofs of runtime execution and recovery. The new specific probe
states that it is not a complete native replay. Eva's proactive cycle, 24 h
continuity, PC switched off, external backup and restore keep their own
criteria and evidence; none is inferred from the core or the MCP transport.

## Interoperability references

- [MCP: transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [MCP: tool discovery and calls](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)

The references define the protocol; they do not certify this server or a
specific client. Local evidence and the real acceptance decide what is proven.
