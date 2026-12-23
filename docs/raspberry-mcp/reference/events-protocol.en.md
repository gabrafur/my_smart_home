# Events transport protocol and completion

[Português (primary)](events-protocol.md) · [English](events-protocol.en.md)

Thematic reference of implementation and historical acceptances. Dates identify
evidence; they are not a current authorization nor proof of current coverage.
Check the [operational index](../README.en.md) and the real capabilities before
acting.

## Payload contract of the Events summaries

`events/list` announces `smart_home.observation` with three closed
alternatives: the legacy individual event, `notification_summary_v1` and
`task_terminal_summary_v1`. The last one requires explicit opt-in to the
`task_terminal` topic; an existing HA subscription keeps its original scope.
The full schema is in `scripts/raspberry-mcp/runtime-source/frontend/events-server.mjs`,
exported as `eventPayloadSchema`. The `inputSchema` accepts one or two unique
topics from the closed set `ha_notification`/`task_terminal`. The
authenticated identity, the transport and the 600 s interval stay; the current
local limit is 144 attempts/24 h through the `grouped_minimum_spacing_v2`
cadence.

The summary holds `project`, `topic`, `source`, `delivery_kind`,
`source_observed_at`, `summary_as_of`, `notifications`, `covered_event_records`,
`remaining_notification_groups`, `recovery_proven`, `assistant_execution` and
`history_semantics`. Each group holds an opaque hash, current state/revision,
last known phase, historical ambiguity, first/last time, counts per phase, a
limited preview of transitions and the omitted count. Up to eight groups and
256 records; no title, message, credential or location in this payload.
Removal keeps recovery unproven; execution stays unknown.

The client calls `events_status` with `{"host":"raspberry"}` and checks
`frontend_payload_contract`: version, SHA256 hash of the schema and the
variants loaded in the frontend that answered. This does not prove an update of
another client's cache, webhook delivery or assistant execution. A new client
must rediscover Events; do not create an additional subscription nor swap IDs
or key to try to fix a cache. Keep the existing subscription.

The lease follows the client's request: `ttlMs: null` receives
`refreshBefore: null` and lasts until cancelled; a finite value is respected;
without the field the lease is one year, renewed by the client. It always ends
with `events/unsubscribe` or when the destination answers 401, 403 or 410. In the
status, a subscription with no expiry shows the date 9999-12-31.

When the catalog or `payloadSchema` changes, run **Rescan** of the server on
the plugin page in ChatGPT and check the announced event. Reconnecting the
frontend loads its local modules; that does not prove the remote catalog was
re-examined. The [official MCP Events documentation](https://developers.openai.com/plugins/build/mcp-events)
separates discovery, subscription, HTTP acceptance and the assistant's
response, and requires a Rescan after changes to tools or events.

Diagnose the stretches separately: validate the persisted envelope and its
`data` against the announced schema; check the plugin catalog and the task at
the destination; then correlate the real event, execution and result. `2xx`
only confirms receipt of the webhook, processed asynchronously by ChatGPT.
`assistant_run_confirmed=false` reports the absence of an execution receipt on
this server, not a failure answer issued by the platform. Permission to use
tools also does not prove the event task is active. Do not use the absence of
lines in an unavailable or truncated journal as proof that discovery or
execution did not happen. Keep the derived limit of 144 attempts/24 h, the
600 s interval, IDs and uncertain results during this check.

A natural grouped delivery was observed in the MCP and the ledger: there is a
batch and durable links of the covered events, with the webhook accepted. The
old contract still announced accepted only an individual event; the regression
reproduces that incompatibility without attributing to it a platform rejection
that was not observed. The fixed schema accepts both formats. Acceptance still
lacks proof from an authorized MCP client.

Public tests use the pure Python producer and Ajv pinned in the `validation`
lockfile; `make validate-dependencies` installs the test dependencies, without
npm scripts. The production daemon needs no Ajv. Run
`node --test --test-concurrency=1 scripts/raspberry-mcp/event-payload-contract.test.mjs`.
The tests use no PC, callback, subscription, devices or credentials.

To update this privileged frontend, check the hash chain of the task-control
and repair-control policies. Only the frontend pin and the policy's transitive
pin change; budget, deadline and approval are not renewed. Reload only the
existing MCP connection. A rollback requires comparing the bases and keeps all
Events data/intents/members, including uncertain ones. Never repeat a delivery
to test the schema or prove external consumption.

## Durable completion of the Events transport

`events_status.webhook_transport_timing` exposes the monotonic duration of the
call to the sender and the civil completion time. The additional table does not
modify the four original dispatch, ID, subscription or budget columns. It only
records an observation for an existing intent, once; a failed observation does
not release a resend. Records without an observation stay unknown, with null
times. The duration excludes queue and persistence, and does not measure the
authorized MCP client's decision or execution.

The [sanitized acceptance](../../../scripts/raspberry-mcp/event-transport-timing.acceptance.json)
records one natural measurement, 19 unknown historical completions and the
preservation of that measurement through a rollback/reapply through the real
MCP. The first helper ended without confirmation because its snapshot came
before the table was created; the later observation reconciled the effect
without repeating it. The systemd active state requires an additional worker
readiness barrier. A later reapply refusal happened before the intent because
the verifier required a field missing from the earlier receipt; the fix binds
the exact receipt hash to the original intent, keeping both. Only after proving
the absence of an effect was a new send used. No artificial event was
generated.

This rollback is compatible with the immediate base that already supports
summaries and members. Code from before summary support still requires Events
stopped and a specific review before resuming, to avoid replay. Limits,
validity and access stay as they are. An accepted delivery still requires its
own proof of assistant execution; the transport measurement concludes neither
the end-to-end latency goal nor 24-hour coverage.

## Continuation from task results

The new topic carries only an opaque 32-character `operation_id`, a
64-character result hash, the terminal state and times. It carries no text,
prompts, answers or thread identifiers. The typed summary stays separate from
the HA groups; it does not represent a residential notification or proof of
recovery. The terminal states are `completed`, `failed`, `interrupted` and
`not_dispatched`.

The migration uses the existing protocol, through the same principal and
validated callback. When the client rotates the callback while changing topics,
exact equality is still the normal rule. An already authorized migration may get
a single-use Root grant on the fixed key `subscription_handover` of the
existing record: up to 300 seconds, a pinned principal and predecessor, the
same target arguments, original start and deadline. Only HTTPS, port 443, the
same origin and path family with a terminal component of 32 hex; query and
another namespace are refused. The grant is not a public tool, a permanent
permission nor automatic adoption of another recipient.

Before the network, an atomic comparison consumes the grant and pins the hashes
of the subscription and of the new callback. The normal cryptographic
verification stays mandatory. Failure or uncertainty does not release another
attempt; concurrency or drift of the predecessor prevent the commit. The
completed state keeps the lineage and the members already covered, including
those with uncertain delivery. No receipt is deleted and no window is
restarted. Native refusal diagnosis keeps only an enumerated reason, stage,
topics and boolean comparisons of origin/family; never URL or key. The
operational authorization and its IDs stay private and do not go with this
public snapshot.

It keeps the start and deadline of the previous subscription, history, quotas
and uncertain results; the lineage prevents resending events already covered.
It accepts an update before the old cancellation and also a cancellation
followed by the new subscription within 300 seconds. Outside that proven
transition, it fails closed. No second subscription is created to get around
quotas or uncertainty. `subscription_scope` shows active topics and opaque
hashes of the subscription and its predecessor, without exporting callback or
key.

`client_execution_policy` tells approval apart from admission and execution.
The field `continuation_ready` requires an active policy, both topics and fresh
terminal evidence; it does not guarantee the backend accepts a task. The client
must query status with the exact ID and only reconcile a persisted terminal
whose real hash matches the revision. A completion notice is a request for
verification; it is not authorization to rerun the command nor to announce a
functional repair.

Local installation, remote catalog update, monitor configuration, webhook
delivery, client execution and functional verification are separate layers. For
ports and methods, see [task observation](task-observation.en.md).
