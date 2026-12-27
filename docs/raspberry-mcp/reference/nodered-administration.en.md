# General Node-RED administration

[Português (primary)](nodered-administration.md) · [English](nodered-administration.en.md)

The administrative contract has separate implementation, validation and
installation. Publishing or importing the code does not enable access: query
`nodered_admin_read` with `view=policy` to learn the real grant. The sources and
templates live in `scripts/raspberry-mcp/nodered-admin-candidate/`, a name kept
for compatibility; the protected `observacao_host` profile stays separate.

## How to call `nodered_admin_read`

Every field is required, including the null ones; an extra or missing field is
refused with `nodered_admin_parameters_refused`. There are only four `view`
values: `policy`, `runtime`, `plan_diff` and `node_field` (there is no `node` or
`summary`).

| `view` | `operation_id` | `node_id` / `field` | `offset` / `expected_sha256` |
| --- | --- | --- | --- |
| `policy` | `null` | `null` / `null` | `0` / `null` |
| `runtime` | `null` | `null` / `null` | page (≤ 9999); 1st page `0`/`null`, following ones with `next_offset` and the snapshot's SHA |
| `plan_diff` | exact operation ID | `null` / `null` | 1st page `0`/`null`; following ones with the plan's SHA |
| `node_field` | `null` | node ID / field name | 1st page `0`/`null`; following ones with the node's SHA |

```json
{"host":"raspberry","view":"policy","operation_id":null,"node_id":null,"field":null,"offset":0,"expected_sha256":null}
```

Read the current policy and runtime separately. If the runtime reports
`metadata_closed_response_required`, check the metadata response contract.
Recheck the active revision before assuming a historical refusal still applies.

### Before preparing a plan

The versioned engine bounds the request and resulting diff independently
at 128 entries and 1 MiB each. The sealed policy selects 900 or 3600 seconds for new plans and rollbacks.
Changing the policy invalidates previous plans. Proofs and personal challenges
retain their own shorter deadlines and the 90-second execution margin. Check
the installed policy, the diff including links and groups, and the independent
proof producer before starting the clock. Test coupled changes with unmodified
worker receipts, including duplicate and deferred outcomes. If the change
requires multiple plans, each intermediate state must preserve one producer.
Refresh the base and proof after each change. Keep unapproved candidates
outside directories loaded by the live stack.

## Capability and authority

The implementation offers a single administrative contract for the flows of the
same Node-RED: reading, creating, editing, recoverable disabling, validation,
deploy and rollback. It does not require creating another component contract
for each function. Administration can be done by any authorized client; the
name Eva is not a security identity or a model dependency.

The current diagnostic access and the administrative delegation do not make the
file catalog an installer: `new_source_edits` stays disabled and
`file_apply`/`file_revert` stay blocked by `atomic_compare_replace_unavailable`.
The initial profile protects only `observacao_host`; it will not be artificially
widened to lighting.

Activation requires the owner's specific confirmation of the security delta.
After that, ordinary changes within that policy can be reviewed and admitted by
the delegated executor, without a new grant per function. The client's
interface approval stays mandatory when required. Optional MCP transport
metadata (`_meta`) is limited and discarded before application; it does not
represent a grant, review or effect approval. New effects on sensitive
equipment need specific authorization; flow administration does not authorize
switching lights, gate or locks as proof. Static analysis of JavaScript is not a
sandbox or proof of no effects.

## Proposed operations

| Tool `nodered_admin_*` | Behavior |
| --- | --- |
| `read` | Pages of up to 16 nodes, diff or reviewed public field in fragments of up to 8 KiB; snapshot/plan/node bound by hash |
| `prepare` | Creates a plan with edit by ID, node and snapshot CAS, private beforeimage, diff and effect inventory |
| `validate` | Requires isolated proofs of syntax, graph, layout, observability, installed types and canonical sources |
| `preflight` | Revalidates sources, policy, revision, locks, resources, quotas, authorization and guards; does not apply |
| `apply` | A single `nodes` deploy, API v2, with a mandatory opaque revision; durable receipt before the network |
| `status` | Queries the same receipt, including after expiry or revocation |
| `verify` | Rereads configuration and guards; does not turn uncertainty into success nor prove devices |
| `rollback` | Prepares a new inverse plan of the operation itself; requires its own validation and admission |
| `revoke` | Closes new sessions/effects, keeping history and observation |

The `policy` view of `read` reports the specific grant, the validity and the
permission for ordinary maintenance through events, without reading
credentials. That authorization is separate from the old monitor and does not
turn health into execution.

Validation consumes a Root attestation bound to the plan's full hash, the
policy and the effect inventory. The reviewed producer gathers the results of
syntax, graph, layout, observability, isolated regression, installed types and
source reconciliation. Admission adds the review of initialization and
sensitive effects. That admission's identifier references this metadata; the
confirmation required by the client happens in the MCP apply call.

### Owner confirmation by risk

The optional `owner_confirmation_v1` engine policy takes effect only after
protected enrollment. The existing approval route remains in place without it.
The independent flow and control reviewers each use the author's resolved
model and reasoning effort from a protected snapshot. The supervisor passes
that profile to `startReviewer` and the sink checks both signatures, scope
and current grants under lock before sealing the reviewed fields. Every
level still requires validation, technical review and the interface gates.

* Low risk covers comment text and exact pairs of graph hashes enrolled for
  reviewed notification copy, with no startup or sensitive effects. It
  requires no additional owner prompt.
* Medium risk requires reviewed notification-only scope and eligible nodes.
  Choose Approve or Decline on the enrolled phone.
* High risk includes rollbacks, startup and sensitive effects, and other
  changes outside that scope. Review the exact effect and choose Confirm effect or Decline.

After enrollment, run `sudo /usr/local/sbin/aprovar-nodered` from the owner
terminal if the phone is unavailable. Select the request if several are
pending. Enter SIM or RECUSAR to prepare the chosen decision, then sign it
using the enrolled key. High-risk requests issued before the change keep the
additional code. Enter alone leaves the request pending. The first decision
wins across channels. The response
window closes 90 seconds before the earliest proof or plan deadline.
Repeat validation of the same operation to read the decision. It never deploys.

Installation requires an independent administrator. Reconcile the installed
executor against its actual baseline and re-pin the reviewed changes without
replacing host-specific guards. See the [operator checklist](#owner-enrollment).

### Owner enrollment

1. Pin the separate no-login responder UID in `engine.owner_confirmation_v1.responder_uid`.
   Start `approved_copy_transitions` as an empty array. Only enroll reviewed
   [before, after] SHA-256 pairs. Install the reviewed service, socket and
   tmpfiles templates in their respective systemd directories. Create both
   protected directories with tmpfiles before socket activation.
2. Install root-owned `owner_mobile.py` in `/usr/local/lib/raspberry-nodered-owner`
   and the fixed wrapper in `/usr/local/sbin`. Restrict sudo to the owner alone.
   Require Python with aiohttp and local HA on loopback. Provision root-only
   `/etc/raspberry-nodered-owner/mobile.json` with token, owner (HA user ID),
   service (mobile_app name without domain), language (pt-BR or en) and mode.
   Use personal for the owner's account with a dedicated token and separate for
   a distinct transport account. Protect the token from agents. Verify the phone
   sends remote events with the expected user and a unique action.
   Install only the owner's dedicated Ed25519 public key as root-owned
   `terminal.pub` in the same directory. Use `assinar.py` with the private key
   on the owner's trusted terminal and paste back only the signed answer.
   Set the directory to root:root mode 0700 and both files to root:root mode
   0600. For personal mode, run the reviewed owner-install helper
   `vincular-identidades.py` as root to create or verify `identities.json`.
   For separate mode, the administrator must independently provision and
   verify both identity pins before activation. The helper only supports
   personal mode.
3. Require the independent sink to bind reviewFields to the signed scope.
   Check the policy flag, synthetic rejection cases and both channels before
   enabling effects. Revoke the grant before rollback. Keep all receipts.

### Independent review before the plan

One reviewer checks the generated graph, isolated tests, scheduling, startup,
callbacks and downstream effects. A second checks the active policy, installed
executor, evidence and admission boundaries. Both report the artifact hashes
and outstanding objections. Repeat the affected review after corrections.

Check reviewer compatibility before starting the plan clock. Compare the MCP
revision and graph hash, the full protected policy and the engine policy.
Recheck these after image, container identity or Docker CLI changes. A
reusable reviewer needs a new evidence profile for each changed scope.
Preserve old profiles for audit. Include exact file hashes and compare
field presence and JSON types as well as values. A boolean and a number can
compare equal in Python. Require the exact runtime order for the planned
graph and compare the regenerated source by unique ID.

Only the authenticated independent producer can issue the short-lived proof
for the actual plan, policy and risks. A technical opinion, a matching bundle
or terminal access alone cannot establish independent admission. Keep the
plan closed if the producer is unavailable. Review changes to the Node-RED
image separately under the [runtime procedure](../operations.en.md).

### Delegated review boundary

The reference library `scripts/raspberry-mcp/delegated-review.mjs` is inactive
without a separately operated producer. It has no grant installer, deploy tool
or admission key. The owner enrolls two different Ed25519 verification keys
for the flow and control roles with policy, expiry and revocation records.
`workstation_primary` is the trusted review host. Its administrative maintenance is
separate from the author and reviewer sessions. Keep signing keys, grants
and broker controls outside those sessions. Never
enroll keys from the proposal. Pin the authenticated channel to the enrolled
key and keep signing outside the model sandbox. Disable tools that allow
network access, steering or delegation. Provide only sanitized, immutable
files named patch, candidate, tests, manifest and effects. Verify the actual
read-only mount and hash each file at assignment and again at consumption.

Before opening a timed plan or renewing reviewer credentials, run an isolated read test for both roles using the actual CLI, helper executables, permissions, working directory and read-only mounts. Have each reviewer use its own tools to read five harmless fixture files and return their independently checked hashes. Check tool completion, the final answer and item readback. A successful RPC handshake or a mock verdict alone cannot establish file access. If a helper is missing, fix the runtime first. Preserve any rejection and reconcile its operation. Never convert a test into an admission.

Since 2026-12-24 this test accepts two profiles: `gpt-6.2-sol/high` and
`gpt-6.3-astra/medium`. Any other is refused before assignment. The author and
both reviewers must still use the same profile. Accepting another model or
effort requires changing that list, with independent review and a real test in
both roles.

### Contrary review and the owner's decision

The owner has the last word. A reviewer approves (`approve`), objects (`object`)
or rejects (`reject`):

- **`object`**: any disagreement, including missing or divergent evidence. The
  objection stays signed, never becomes an approval and goes to the owner, who
  decides once in Home Assistant for medium and high risk. High risk includes
  runtime changes beyond notices and changes with startup or sensitive effects.
  Low risk proceeds through technical review, so an objection stops the round. Before the request, show the
  owner in the chat the full text of each objection. The notice says how many
  reviewers are against.
- **`reject`**: only when a file cannot be read. It ends the round.
- If the plan summary and the warning do not fit together in the 240-character
  notice, no objection is offered and a rejection blocks again. Keep it short.

A delivery that the receiver refused, or that was interrupted, does not block the
queue: `nr-review reconcile` closes the round if the receiver confirms that it was
never admitted, keeps the evidence and removes the empty lock. For a round with an
admission, the dossier selector can proceed before plan expiry when it verifies
that the sealed admission expired, the matching review and validation are intact,
and there is no deployment intent, unresolved session or pending confirmation.
All records stay in place. A stop before a plan is bound, or a truncated record,
still needs a person.

An invalid signature, hash, binding, deadline or format still stops the round. A
chat message does not prove who wrote it, so the decision only counts in the
authenticated channel. Run at most three reviews per delivery. If disagreement
remains, stop reviewing and take the objections to the owner.

A bare REJECT blocks deployment even if all files were read. Preserve the original verdict. Report only public findings and distinguish tool failures from a content rejection without guessing its cause. Include enough prior values to reconstruct the base, tests with expected and observed results, and a trace from edited nodes to actual effects. Explain startup, in-flight callbacks, existing branches and new destinations separately. Keep the canonical risk inventory intact. Reconcile the same operation and resolve objections before submitting changed evidence for fresh review.

Use `designate` with protected adapters before preparing a plan. Require
fresh dedicated threads, a private durable journal and a trusted clock in
milliseconds. The plan adapter must call the sealed inspector for each read
and return its canonical JSON and digests. Only an independently authorized
sink may recheck the plan and grants under lock and seal an admission.
The library checks references and signatures. The reviewers must still
judge whether the cited evidence is sufficient. Block on ambiguity or
timeout. Retain the case and reconcile the same operation. Revoke the grant
at the producer, invalidate outstanding cases and use the existing MCP
revocation procedure for a live admission. Re-enroll with new keys and
repeat qualification after recovery. Synthetic tests confer no authority.

### Reading validation results

After a valid `nodered_admin_validate` request, a recognized gate can return
`state=blocked`, `ok=false`, `validated=false`, `reason` and
`automatic_retry=false`. Check status using the same `operation_id`.
The code `required_sealed_evidence_unavailable` indicates missing sealed
evidence. Check that the independent reviewer supplied the operation proofs
and that they still match the current plan, policy and risk.
Use `next_step` for diagnosis. A block grants no deployment authority.
Malformed inputs and transport failures remain errors.

### Checking the operation state

`nodered_admin_status` takes `host` and `operation_id` and returns the stored
receipt without opening a Node-RED session. It also works after expiry or
revocation. Use it after a delay or a dropped connection, before any new
attempt.

| `state` | Meaning |
| --- | --- |
| `prepared` | The plan exists and no deploy was attempted. It does not tell whether it was validated or approved |
| `rejected_without_effect` | Node-RED refused because of a revision conflict and nothing changed |
| `applied` | The deploy was checked in the loaded configuration. It does not prove the effect on devices |
| `uncertain` | The deploy was attempted and its result was not confirmed. It blocks new effects until reconciliation |

`operation_missing` means that no plan has that identifier. To compare the
loaded configuration with the plan, use `nodered_admin_verify`. It does not turn
`uncertain` into `applied`.

### Most common refusal codes

In `nodered_admin_validate`, a recognized block carries the code in `reason`. In
other refusals, the code is the text of the MCP error, which some clients show
only as `INVALID_ARGUMENT`. In the receipt of an uncertain deploy, it comes in
`collection_error`. No refusal is retried automatically.

| Code | What to do |
| --- | --- |
| `shared_lock_busy` | Another operation holds the locks. Wait and check the state |
| `global_compare_swap_conflict`, `node_compare_swap_conflict` | The flows changed after the read. Read again and prepare another plan |
| `runtime_snapshot_changed` | The flows changed between read pages. Start again from the first |
| `prepared_plan_expired`, `policy_expired_or_completion_margin` | Time ran out or the margin to finish is too short |
| `validation_required`, `required_sealed_evidence_unavailable` | The exact plan is not validated or protected evidence is missing |
| `review_profile_unconfirmed` | The author and the reviewers do not have the same recorded profile |
| `owner_confirmation_missing`, `exact_operation_admission_missing` | The owner's decision or the admission of this operation is missing |
| `deploy_spacing` | The last attempt is under 60 seconds old |
| `prior_uncertain_deploy_requires_reconciliation` | Reconcile the earlier uncertain deploy |
| `insufficient_execution_margin` | More than 22 seconds of the 45-second unit had passed before the write. Nothing was sent and no attempt was spent. Run the same plan again while it is valid |
| `token_still_accepted` (session evidence) | The revocation answered success but Node-RED still accepted the token. The channel stays blocked. Inspect before any new session |
| `owned_session_cleanup_unconfirmed` | The closing of an own session was not proven. See [automatic revocation](#automatic-revocation-of-the-own-token) |
| `unrelated_busy_uncertain_or_unknown_work` | Other work is in progress or has no known result. Resolve it first |
| `transport_outcome_unknown`, `deploy_outcome_unconfirmed` | The response was lost. Check the state and never resend |
| `nodered_admin_operation_unconfirmed` | The exact cause is not in the public list. Investigate on the server |

The read with `view=policy` shows a general block in `execution_blocker`. The
reference list is `SAFE_REASONS`, in
`scripts/raspberry-mcp/nodered-admin-candidate/gateway.py`. The installed executor
recognizes more codes, such as `operation_missing`, `permission_denied` and
`fixed_operation_timeout`, and counts component repairs in the 60-second interval.

## Compatibility of the coordination records

The guard checks the exact schema of the task, repair and workflow databases
before the deploy. Changes to the producer's DDL must update the consumer and
its hashes in the same revision. The conformance test compares the canonical DDL
of the task store with the tables and columns the guard recognizes.

When the task store gains tables already present in the installed database,
the installed guard must be updated before any preflight; otherwise the refusal
is `ledger_schema_tables_unknown`. The pure derivation
`scripts/raspberry-mcp/nodered-guard-ledger-schema/derive.py` adds only the
table entries to the `task` schema and moves the dependent pins: guard,
administrative policy (hash pinned twice) and template unit. The Root operation
first checks the columns of the real database in read-only mode and reloads
only the units; no service is restarted. That is how `history_refs` and
`profile_transitions`, created by the broad task profile, came in. The same
holds for the repair ledger: `derive_legacy` admits the new columns of
`repair_receipts` and the `repair_resume_receipts` table, created by the
explicit repair resume. Checking the guard's four ledgers against the real
database before the preflight avoids discovering one divergence at a time.

The checker `scripts/raspberry-mcp/nodered-admin-drift/check.py` runs as Root
every hour through the `raspberry-nodered-admin-drift` timer. It opens the
ledgers read-only, compares tables and columns with the guard's schema, checks
the identity, image, Compose label and address of the Node-RED container against
the pins and checks whether the policy pins the guard's current hash. The
sanitized result lives in `/var/lib/raspberry-nodered-admin-drift/status.json`:
only table names and states, never rows or credentials. The proactive review
reads that status and recommends the update before the next deploy. Docker
being unavailable results in `unknown`, never `aligned`. The checker does not
change the chain.

The same status covers two failures that used to show up only on the next
deploy:

- `session_cleanup_pins`: native session recovery pins the identity (device,
  inode, owner and mode) of each directory above the three authentication
  sources inside the container. Recreating the container, even with the same
  image, changes the overlay's device and the root's inode. Without a new
  binding, every recovery fails with `runtime_ancestor_identity_changed`. The
  new binding uses `scripts/raspberry-mcp/nodered-admin-cleanup-pins/derive.py`:
  the policy changes only in those pins, and the Root operator reads the live
  identities after checking the hashes of the three sources.
- `unrevoked_own_sessions`: own sessions with unconfirmed revocation and without
  proof of cleanup, between 30 minutes and 7 days old.

The `result_checkpoints` table keeps the hash and the terminal state of results
and the availability of the text. The guard recognizes its schema and keeps the
existing state and reconciliation projections. The rows of that checkpoint stay
out of the coordination queries. The checks of work in progress, uncertain
result and reconciliation stay mandatory.

The error `ledger_schema_tables_unknown` requires comparing the schemas and the
installed sources. The audit must report coverage, collection error, column
differences and sanitized counts under the shared locks. Each guard update must
close the references of the policy and the unit and plan recovery from a partial
publication in which those files are at different versions.

## Session closing and ephemeral processes

### Automatic revocation of the own token

Each session takes the shared locks before the login and keeps the same lease
until its token is revoked. A busy lock therefore refuses the operation before
any token exists, and no other process can take the locks between the end of the
operation and the revocation. After Node-RED confirms the revocation, the
gateway presents the same token once. The answer carries
`session_absence_verified`:

- `401` proves the absence: `true`;
- an accepted token never counts as closed: the receipt stays unconfirmed and
  the channel blocks;
- an inconclusive check keeps the confirmation of the revocation and returns
  `false`. The revocation is never resent.

A standalone `preflight` runs the local gates first, so a refusal by policy,
time, validation or quota opens no session. It is optional: `apply` repeats
every check.

Until this version is installed, the previous executor releases the locks before
revoking. From 2026-11-14 to 2026-12-26, that left 5 of 12 applies with an open
session (`shared_lock_busy`), all closed later by the timer below.

The Root timer `raspberry-nodered-admin-session-cleanup` runs every 10 minutes,
at second 20 of minutes 3, 13, 23 and so on, and closes that case through the
same native route, `RootCoordinator.recover_session_native`:

- it handles one own session at a time, with a journal of the token's
  fingerprint, from 2 minutes of age;
- it uses a finite 15-minute permission, one storage read and one revocation,
  without login or access to the flows;
- once the intent is written, it never repeats: an uncertain result is left for
  inspection;
- a refusal before that point, such as a busy lock or outdated pins, is retried
  at most three times.

The unit has 240 seconds to revoke the session and verify its absence before
recording final proof. If the service times out after HTTP confirmation,
inspect the operation journal and the proof index. Preserve the receipts and
complete the absence check through the native route with a valid permit.
Never resend a confirmed revocation.

Revoking the own token only removes access. The source lives in
`scripts/raspberry-mcp/nodered-admin-session-cleanup/` and is installed in
`/usr/local/lib/raspberry-nodered-admin-session-cleanup/`. The records live in
`/var/lib/raspberry-nodered-admin-session-cleanup/`. If the session stays
unrevoked after 30 minutes, the drift checker starts flagging it.

The shared locks are acquired as a set: contention releases every descriptor
before waiting. The operation has up to 8 seconds per acquisition and 12
seconds in total. Inside a session, the operation and the revocation reuse the
lease already held, one at a time, without a new acquisition. The separate
reserve of up to 15 seconds remains for closings outside a session.

| Deadline | Value |
| --- | --- |
| Wait for the locks | 8 seconds per acquisition, 12 in total |
| Passive peer proof | 10 seconds |
| Each HTTP request | 12 seconds |
| Latest start of the write | 22 seconds after the process starts |
| Whole unit | 45 seconds |
| Plan | up to 60 minutes, with a 90-second margin to finish |
| Interval between deploys | 60 seconds, with no daily limit |
| Automatic closing | every 10 minutes, for sessions older than 2 minutes |

**After a restart.** The nightly backup restarts Node-RED and the pins of the
container are renewed. That changes the policy, so plans prepared before it no
longer apply, and an inventory of startup sources counted earlier (for example
183 of 183) proves nothing about the new container: count again. The attempts of
the last 24 hours do not reset. They come from the journal and include rollbacks
and component repairs.

The passive proof admits at most two observations, within 10 seconds, only for
the three reviewed transient reasons of reading processes and the listener. It
does not repeat HTTP. The 12-second HTTP timeout limits blocking I/O operations.
The unit has a 45-second execution limit. Waiting for the locks, process
discovery, the proof, communication and persisting the receipts must fit in that
budget. An interruption requires querying the same receipt before deciding the
next step.

The original receipt stays authoritative and keeps its schema. An append-only
sidecar records the revocation step, a limited HTTP status, the lock wait and a
sanitized reason. A refusal before the connection is created is told apart from
a response lost after dispatch. A failure of that complementary diagnosis never
prevents writing the receipt. No token, HTTP body or credential is included.

`process_discovery.py` keeps the public core of the reviewed discovery: only
unselected descendants whose exit the kernel proves can be disregarded. The
proof uses pidfd and the exit signal, or absence confirmed by pidfd and procfs;
an isolated ENOENT is not enough. Permission errors stay strict. An unreadable
init, a changed selected owner, diverging ancestry and two live owners of the
listener keep blocking. The sealed caller provides the anchor and the reviewed
metadata reader; importing that module does not authorize adopting a process or
installing the integration. The bindings and the composition of the installed
guard stay private; the equivalence of that core is not a statement of full
equality between the runtime and this directory.

The public regressions cover live, zombie and reaped own children, the selected
owner's identity, synthetic contention, reserved budget, failure before/after
dispatch and preservation of the earlier block. Acceptance by Eva requires an
authorized read and the independent closing receipt; a success without waiting
for a lock does not prove real contention.

The inputs accept no shell, commands, paths, URLs, credentials, policies or
approval flags. Types that offer a shell, writing to a free path, module
installation or new listeners stay out of the initial candidate; existing nodes
outside the diff are kept. Changing a function's JavaScript is still a powerful
operation and requires an effect review.

## Transport, executor and data protection

The frontend uses a new fixed AF_UNIX socket on the existing private channel. It
does not widen the public network, does not change Node-RED authentication and
does not turn the current reader into a writer. The executor is a Root service
with sealed code, policy and dependencies, a closed grammar and systemd
containment; it is not a generic Root tool. That new privileged surface is an
explicit part of the activation approval, not a privilege already granted to
the candidate.

The existing Node-RED password arrives only through `LoadCredential`, without a
Home Assistant token. Sessions use read access to observe and write access to
apply, with revocation after each request. A refusal before sending is only
classified as not dispatched when proven by the exact sealed transport; a
response lost after sending stays uncertain. The underlying user has broad
administration: compromising the executor or its session can compromise the
flows. Losing the login receipt or a revocation failure closes new sessions;
revocation of a token that was never received is not claimed.

The service writes only its private journal, with Root `0600` files, without
copying a password or credential key into results. Private configuration stays
in the executor. Opaque fields are kept by hash; readable code is only exported
after an exact match with a public source reviewed by a Root catalog, without a
publicity flag provided by the client.

The initial deletion is logical: it keeps the IDs and disables the nodes/tabs.
There is no purge, volume removal, context reset, key change or credential
editing. Recovery requires evidence of the installed version; context returned
by the API may be truncated, and `{}` for a disabled node means unknown
information. It is not proof of an empty context or of full equality. The guard
separately identifies preservation by construction of Core, the credentials
ciphertext and the limits of the observation.

The backend proof is produced inline before each HTTP call, under the real
locks, bound to PID and birth, network namespace, local IP and the listening
socket owned by the process. There is no renewer, schedule, reused static proof
or automatic acceptance of a new identity. That observation does not claim
authentication; the endpoint's real response proves the login separately.

Ancestors of the five fixed files have complete reviewed identities. Group write
permission is only eligible with GID0 and an exact pin; public write, another
group with write, a symlink or a divergence stay blocked. The executor does not
change runtime permissions to pass the check. That narrow exception and the pins
are part of the specific activation confirmation.

## Transaction and recovery

Each plan records IDs, fields and before/after hashes, current revision, diff,
origin and coverage. The full array keeps order, nodes and unedited fields. The
API revision is **opaque**; SHA-256 is a separate content identity. The
revision is never omitted to force a deploy. The API answers with a conflict
when the revision changed; see [GET /flows](https://nodered.org/docs/api/admin/methods/get/flows/)
and [POST /flows](https://nodered.org/docs/api/admin/methods/post/flows/).

Shared locks stay held during preflight, intent, deploy, verification and
receipt. Native proofs are bound to the locks' unpredictable generation and to
the current PID; an old ledger read does not prove exclusion. The Node-RED
editor does not take part in these locks, which is why CAS stays mandatory.
Process comparison keeps birth, users/groups, root, namespace and mountinfo; the
normal alternation between `R` and `S` does not change identity. Both
observations must stay alive; dead processes and binding divergences stay
refused.

An uncertain intent or result blocks new effects, including with another key.
There is no retry, new deploy or automatic rollback. The uncertain receipt
records in `uncertain_stage` the step where certainty was lost:
`deploy_response`, `loaded_configuration` or `guard_after`. The error text is
not exported.

To get out of the block, there is the sealed reconciliation. A Root operator
writes `reconciliation.json` a single time in the operation's journal, bound to
the exact hashes of the plan, the intent and the receipt. It starts from a
recent `nodered_admin_verify` of the same operation, with the loaded
configuration equal to the afterimage and the credentials and context guard
approved. The record frees new operations, but the receipt stays `uncertain`:
it does not become `applied` and does not enable its own rollback. Any
divergence of producer, hash or guard keeps the block. The first use was in the
deploy `aeb3158a`, whose nodes restarted in 9 seconds while the receipt lost
certainty before the reread. The own rollback requires the revision and full
hash of the later configuration to still be equal; later changes by third
parties prevent overwriting. Rolling back a creation keeps the new nodes
disabled, with the same IDs and data. Config nodes without a proven quarantine
are not removed or presented as a successful rollback; context is not
eliminated silently.

Even `nodes` stops and starts changed nodes. `initialize`, `finalize`, timers,
catch/status, reconnections, retained messages, subflows and config node
dependencies are part of the review. A plan that can trigger sensitive
equipment cannot be admitted just on a successful syntax test.

## First repair: lighting confirmation

The canonical lighting fix lives in the Node-RED generators, functions and
tests. `lighting.patch` keeps the review artifact from before the promotion; it
must not be reapplied to sources that are already fixed. Generation, canvas and
tests stay available in an isolated public copy. The earlier diagnosis stays
reconciled and is not repeated. The association between the synthetic defect
and a real notice is still unproven.

The canonical policy uses a 60-second visual window, longer than the settling
time and limited to 300 seconds. Confirmation requires the exact pending
operation, the same emission and a strictly later read, within the window. A
replaced callback does not change state; success, a valid mismatch and expiry
close the expectation. A later manual change is not compared with an old
command. The volatile epoch invalidates a persisted expectation after a restart.
Expiry is checked on the next callback/event, without a new schedule; old or
inconclusive data does not produce a mismatch. Recovery after a mismatch
requires a new confirmed command, without attributing it to a manual change.

The new window control has configuration initialization on deploy. That must be
in the concrete plan, even without a residential command. The deploy may cancel
earlier timers of the changed nodes; it does not restart the Node-RED service.
The repair does not include running test injects in production.

## Activation and acceptance

The proposed scope lasts 48 hours from activation, limited by the existing
administrative deadline, without automatic renewal. There is no daily limit on
deploys, by the owner's decision of 26/12/2026. The field
`maximum_deploys_per_24h` stays in the policy without effect, because the
reviewer keys are signed over it. Limits: a 60-second interval, also for
rollbacks, a plan of up to 60 minutes, up to 128 nodes/1 MiB per change, with 10 GiB of free disk required to record a plan. The journal has no
ceiling on operations or total size. There is no
automatic purge of beforeimages or receipts. Native proofs have an additional
64 MiB ceiling, up to 32 lock generations per operation; the authentication
journal admits up to 1,023 sessions per grant, without deleting receipts to free
quota.

The [record archive](evidence-archive.en.md) moves plans never attempted, settled
sessions and uncited proofs out of the active folders. This frees the active quota
and keeps every record.

Before installation, the operator must close the manifest with exact hashes,
native identities, resources, public sources, policy, new files and the
frontend's reconnection. The owner confirms that delta. Installation does not
prove admission: policy, native producer, isolated proofs, guards and the
operation's approval must actually be available.

Acceptance requires a real MCP query, exact preflight and receipt, a reread of
the loaded configuration, guards and observation of a natural cycle. An
isolated test, a commit, a visible catalog or an accepted task do not prove a
fix in production. Until activation is confirmed and there is concrete
admission, nothing is applied.

Expiry or revocation of the administrative grant closes new effects and keeps
receipts. It does not automatically roll back flows already applied.

## Authority and execution blocks

A permanent policy requires `lease_kind=persistent_revocable`,
`standing_maintenance_authorized=true` and `expires_at=null`, besides the
activation and the limits validated by the executor. The proofs and admissions
of each operation keep a finite deadline. The policy query uses the same
deadline contract as the engine. Validation compares each proof with its finite
window and with the ceiling that applies to the authority, including public
review and confirmation of a sensitive effect. Finite policies keep the
original expiry.

The coordinator's reference implementation tells `authority_revocation_record`
apart from installation open items, a missing receipt and an unproven session
close. The matching MCP projection keeps `policy_revoked` for proven revocation
and returns the specific reviewed codes for the other blocks. All of them still
prevent the effect. Old adapters that offer only `revoked()` keep the refusal
with the code `legacy_authority_closed_unclassified`, without claiming a
revocation receipt exists. Arbitrary exception messages stay protected.

That classification lets the client query the right receipt and dependency. The
existence of an active policy still requires the operation's concrete admission
and the mandatory interface confirmations.

Check the hashes and the response of the installed executor before attributing
that classification to the runtime. Publishing the reference source does not
install the change.
