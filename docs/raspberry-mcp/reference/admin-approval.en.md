# Administrative approval on the phone

[Português](admin-approval.md)

Reviewed changes outside Node-RED flows use the same protected channel that
already sends Node-RED requests to the owner's phone. The
`raspberry-admin-approval` program stores the plan, asks, waits and applies. It
has no command to approve. Node-RED flows remain in
[structured administration](nodered-administration.en.md), with both reviewers.

## Domains

The notice title names the subject: `backup`, `home-assistant`, `maintenance`,
`diagnostics`, `deployment` or `access`. The program refuses a domain that does
not match the paths: system files cannot appear as backup or Home Assistant, and
the approval control itself only changes as `access`. Requests without a domain
come from the Node-RED coordinator and keep the previous text. `test` is reserved
for the channel test.

## How it works

1. `prepare FOLDER` validates `plan.json`, checks the files in `source/`,
   including the review report, and keeps a private copy. Nothing changes in the
   house.
2. `run ID` checks the current state, runs the plan's `precheck` if there is one,
   sends the notice, waits up to 15 minutes and applies only if the owner
   approves. If a request for the same plan is still open, or approved and
   unused, `run` resumes it instead of asking again. While unanswered, the same
   notice returns to the phone every minute, because a quick tap on an iPhone
   discards it.
3. `status ID` shows the state. See [Checking the state](#checking-the-state).
4. `rollback ID` puts the previous content back, if nobody changed the files
   afterwards. A change applied more than 24 hours ago needs a new plan.
5. `test medium` or `test high` sends a request labelled as a test, with no plan
   attached.

The notice carries the author's sentence and the scope computed by the program:
number and names of files, removals, running a program as administrator and
changes to the approval control.

## Guarantees

- The approval covers the exact plan content, including permissions, scripts,
  report, notice text and program version.
- Medium risk, with one confirmation, exists only for text: `.yaml` in dashboards
  and `.md` in `docs`, with no removal or permission change, outside the `access`
  and `deployment` domains. Everything else is high and displays the exact
  effect with a single authenticated confirmation or refusal for that plan.
  Requests already issued retain their original confirmation protocol.
- Only the owner's enrolled account decides, with the phone unlocked. No answer
  or an expired request means no change. A refusal closes the plan and blocks
  another one with the same effect for 24 hours.
- Only one administrative request can be pending at a time, with up to three
  requests per plan in 24 hours. `CHANNEL_DAILY` set to `None`, the default in
  this repository, omits only the global cap. Each approval is single-use.
- A refusal of the same content, even in another plan, beats an earlier approval
  that was not used yet.
- Applying takes the house's daily lock. Each swap checks what came out; if it
  was somebody else's change, it goes back and the change stops.
- A failure while applying or checking restores the previous state. When that is
  not possible, the state is `needs_person`.
- An interruption leaves the `uncertain` state. The program never retries by
  itself.
- Scripts run in their own unit, with CPU, memory, task, I/O and time limits.
  Before going back, the program confirms that the unit stopped. The end of the
  output stays in the plan's private record.

## Precheck

Use `precheck` for conditions that can fail for a moment or that make the
installation pointless: healthy services, a device reading, the state of the
house. It runs before the notice and, after the approval, before using it, with
retries for up to 2 minutes and 60 seconds per run.

- If it fails before the notice, the owner is not called.
- If it fails after the approval, nothing is installed and the approval stays
  valid until the 15 minutes end. Fix the condition and repeat `run ID`.
- A failed `check`, after installing, still reverts the change and spends the
  approval. Leave to `check` only what depends on the installation.

The `precheck` runs as administrator before any approval. The review must
guarantee that it only reads. The systemd limits stop direct file writes, but not
a deliberate action through Docker. It is not accepted in gate hold plans or in
the stages of a joint release.

## Publishing what was approved

An approved and `applied` plan also authorizes publishing the same code in Git,
with tests and documentation. The AI checks the installed hash and does not ask
again in the chat. A refusal, an expired request or `rolled_back` authorizes
nothing. Secrets, other people's work, force-push and a push that triggers
another deployment stay out.

## Checking the state

`sudo raspberry-admin-approval status ID` only reads and can be repeated.

| Answer | Meaning | What to do |
| --- | --- | --- |
| `prepared` | Nothing was applied and no request is open. It shows again when a request expires unanswered | `run`, if the plan is still valid |
| `waiting_owner:…` | A request is within its time limit. The ending shows the decision read, such as `pending` | Wait. Do not send another one |
| `declined` | The owner refused | Stop. The plan is closed |
| `applying` | The program is working | Wait and check again |
| `applied` | Applied and checked | Check the effect in the house |
| `rolled_back` | The previous content is back | Read the reason in the private record |
| `uncertain` | An interruption left no recorded result | Check the files before `rollback` |
| `needs_person` | The automatic way back failed too | A person must check the house |

`run` ends with `applied`, `rolled_back`, `needs_person`, `declined` or
`expired`. If the connection drops, use `status` first. With `waiting_owner`,
`run` resumes the same request.

## Refusal codes

A refusal is printed as `refused: code`. These are the most common:

| Code | Cause and way out |
| --- | --- |
| `plan_refused`, `summary_refused`, `file_refused`, `script_refused`, `review_missing` | The plan has a missing, invalid or oversized field. Fix it and prepare another |
| `target_refused`, `domain_refused` | The target is forbidden or does not match the domain. Do not work around it |
| `check_and_rollback_required`, `script_needs_house_lock` | The check and rollback scripts are missing, or a script uses the house lock |
| `source_changed`, `plan_changed` | The content is no longer the reviewed one. A new plan is required |
| `precheck_failed` | The precheck failed. Nothing was installed and no approval was used. Read the plan's record, fix the cause and repeat `run` |
| `baseline_changed` | A file in the house changed after preparation. Redo the baseline |
| `container_mount_needs_script` | The file is mounted by itself in a container and the plan has no `apply` |
| `request_already_active`, `request_limit` | Another request is open or the daily limit is used up. Wait |
| `plan_declined`, `plan_consumed` | The plan or the same effect was refused, or the plan was already used |
| `channel_busy`, `house_busy` | Another operation holds the channel or the house lock. Check `status` before trying again |
| `nothing_to_roll_back`, `new_plan_required` | There is no change to undo, or 24 hours have passed |

`push_unavailable: terminal_required` is not a refusal: the request stays open
on the owner's terminal.

## Limits

- Locks, secrets, triggers, databases, Zigbee2MQTT state, `.git`, `.storage` and
  the Node-RED flows are refused as targets. So are files with ACLs or extended
  attributes.
- A file mounted by itself in a container requires `apply` and `check`, because
  the container keeps reading the old version until it is recreated.
- A script cannot use the house lock, which is already taken.
- The `rollback` script can run more than once and after a partial change. Write
  it to tolerate that.
- Declare dashboard risk by the site rule in [Dashboard risk](#dashboard-risk). The program checks paths and metadata. The author and
  independent reviewer must also check the effects.
- A crash during the swap can leave `.<file>.admin-approval-<code>` in the
  folder. `rollback` removes it when it holds the content from before or after.
- Do not leave a background process with the output open: the script would wait
  until the time limit and fail.

A plan that changes Home Assistant sensor templates or reloads dashboard
resources uses the [service account](home-assistant-config.en.md) in its scripts.

If sending to the phone fails, the request stays open.
`sudo /usr/local/sbin/aprovar-nodered` shows it on the owner's authenticated
terminal.

## Dashboard risk

This rule applies only where the owner adopted it through an independently
reviewed high-risk access plan with the owner’s confirmation. Check its receipt and
the installed guide version. Without that evidence keep `high` for dashboards
with actions.

For a new `home-assistant` plan that only changes existing YAML dashboards, use
`medium`. The owner confirms once. Keep `high` only when the change:

- adds, alters or removes a **sensitive** command, its confirmation or who sees it;
- moves a sensitive command or raises the risk of tapping it by accident;
- leaves any doubt about these points.

Sensitive means gates, the door lock, the alarm, the car, access, approvals,
turning off or restarting equipment and services, and deleting data, also when
reached through a script, scene, automation or included file. Lights, ordinary
plugs, climate and media are not.

The author lists every changed command in the plan. The independent review
checks that list against the files, compares each sensitive command with the
baseline and looks at the phone and desktop previews. The plan carries no
scripts and creates or removes no files, so the program also computes `medium`.

Never reclassify existing plans or reuse approvals. If the identical Node-RED
dossier is already selected and intact, skip reinstallation.

## Switching the Node-RED dossier

Switching only the dossier the reviewers read needs no plan or approval. Use
`ssh raspberry sudo raspberry-nodered-dossier select PROFILE_SHA256 "'Claude Code'" < profile.tar.gz`.
Without an archive (`< /dev/null`), it selects an already installed dossier again.
`status` shows the selected one and whether it matches the live flow.

The command validates the dossier with the installed programs and refuses during
an open round or a deployment without a receipt. A round whose plan is still
valid stops blocking selection only after the selector verifies an expired
sealed admission and its matching validation, challenge and review evidence.
There must be no deployment intent, unresolved session or pending
confirmation. The selector checks under the same locks as the receiver,
preserves all records and restores the previous selection if validation fails. On a refusal,
fix the cause; do not change the files another way. Both reviews and the owner's
decision on the flow remain mandatory. A delivery that also installs other files
stays in one joint plan.

When admission expires without an owner request or attempt, the administrative
check records protected evidence before changing policy. Selection and recovery
check that record against the original plan, challenge and evidence. Once
verified, proceed without waiting for the old plan deadline. The record cannot
authorize deployment. A previous owner request still requires full validation.

Changing the selected dossier uses the same exclusive lock as administrative
approval. An unspent and unexpired pending or approved request holds the
selection if its plan changes the Node-RED controls or its sealed scripts
reference the selector or the selected-dossier record. An unrelated plan,
an expired request, a refusal or a consumed attempt does not reserve the
selection. The official receiver checks the same reservation when starting a
round even if its dossier is already selected. If a dependent round reserves
first, the administrative request waits before notifying the owner. Both
entry points take the administrative lock before the issuer lock and release
the locks before waiting for a person. The read-only status command remains
available. An interrupted administrative attempt keeps the selection and new
dependent reviews blocked until reconciliation. The conflict reports the exact
plan and the recovery event without assigning a deadline. Check status and use
the guarded rollback to resolve the same plan. If a request was written before
its terminal envelope, running the same plan restores the envelope under the
same ID while the decision is pending and the checked baseline and
preconditions still hold. It sends no new notice. The original deadline
continues to apply.


## Shared queue

Reserve a turn on the Raspberry before qualifying a dossier. Send JSON to
`raspberry-nodered-dossier queue` over stdin with `op=enqueue`,
`resource=nodered`, `task`, `key` and `intent_sha256`. Keep the key in the
task's private storage. Use `status`, `claim`, `progress` and `cancel` with
`id` and `key`. The `progress` operation requires `profile_sha256`,
`baseline_sha256` and `scope_sha256`. Send `delegate_pc: true` and the exact
`operation_id` to delegate protected review to the PC. To rebase a changed
scope, supply `prior_scope_sha256` and a new `operation_id`. A verified
selection can extend the qualification lease. To select, append the ID to the existing command and send a JSON
line with the key before the tar archive. The existing protected review
client uses the verified profile and author binding without the queue key.

For an administrative plan, `raspberry-admin-approval queue PLAN_ID`
derives resources from the sealed plan. Send `op=enqueue`, `task` and `key`
over stdin. Pass `id` and `key` over stdin to `run-queued PLAN_ID`.
Overlapping targets and shared Node-RED controls use the same arbitration.
An administrative plan limited to Node-RED controls can use the turn
held by the dossier qualification. The owner's decision remains tied to
the exact plan. `rebase` to a new plan keeps the turn when resources match
and no approval request was opened. Existing commands also use arbitration.

The same ID exposes state and receipt. `waiting` means a prior reservation
has the turn, `refused` in the receipt records refusal, and `completed`
requires verified effects. A refusal before selection can preserve the
turn for requalification. A possible effect stays in `reconcile` until
confirmed or reversed. The controller's existing locks guard transitions
and release before waiting for the owner. Queue states confer no review,
owner decision or permission to apply.

The receiver's sealed challenge establishes the round reservation. An
unbound relay marker carries no second turn. During adoption preserve the
installed policy and reconcile existing relays and rounds through their
official channel before starting the plan.

An explicit Node-RED turn authorizes the protected controller through a
separate, short-lived delegation. The task binds the qualified scope and exact
MCP operation before export. Export and ready carry scoped proofs, with no
queue key on the protected PC. The receiver checks the scope in the verified
manifest. A changed scope needs an explicit rebase with a new operation ID.
Existing review clients can use legacy turns and cannot consume explicit ones.
The legacy receiver binds the earliest plan that passes the full profile
verification and reuses that exact operation for every retry. Identical
creation evidence causes refusal until the attempt is reconciled.

The rollback and joint release stage entry points use the same scoped queue.
An apply script with no separately reviewed `script_targets` declaration
is treated as overlapping every resource. A declaration belongs to the
sealed plan and must cover all effects of the apply and rollback scripts.

## Plan

```json
{
  "schema": 1,
  "domain": "backup",
  "risk": "high",
  "reason": "why the change is needed",
  "baseline": "published revision and checked state",
  "summary": {"pt-BR": "até 240 caracteres", "en": "up to 240 characters"},
  "review": {"verdict": "approved", "reviewer": "reviewer", "source": "review.md", "sha256": "…"},
  "files": [{
    "path": "/mnt/data/docker/scripts/example.sh",
    "before": ["sha256", 493, 1000, 1000],
    "after": ["sha256", 493, 1000, 1000],
    "source": "example.sh"
  }],
  "scripts": {"check": {"source": "check.sh", "sha256": "…"}}
}
```

`before` and `after` hold hash, permissions, owner and group as decimal numbers.
`null` means an absent file. An `apply` script also requires `check` and
`rollback`.

High-risk access plans that replace Node-RED controls can seal one or two
canonical hashes in `rollback_flow_sha256`. Use the reviewed baseline and,
when applicable, the reviewed graph after its exact reversal. Direct rollback
checks the saved flow under the house lock before marking the plan for rollback.
Both direct and automatic recovery check it before restoring the control files.
If the forward graph is still active, keep its controls and use the protected
Node-RED reversal first.

## Exceptional decision after unfavourable reviews

Schema 3 lets the owner consider a high-risk delivery with three or more
independent unfavourable reviews. The same authenticated Home Assistant or
terminal request requires one confirmation per operation. It opens with an
alert about the negative verdicts, shows the blockers from each round in order
and lists the scope. The channel receives Portuguese and English. The
compact notice and authenticated full inspection cover character or byte
overflows. An owner decline closes the plan even after all review rounds
are complete.

### Contract for the protected WSL coordinator

Use the same fields as schema 1, with `schema: 3`, `risk: "high"` and this
`review` structure:

```json
{
  "verdict": "objected",
  "delivery_id": "<32 hex>",
  "author_id": "<32 hex>",
  "rounds": [{
    "round": 1,
    "previous_sha256": null,
    "review_id": "<32 hex>",
    "reviewer_id": "<32 hex>",
    "verdict": "objected",
    "candidate_sha256": "<64 hex>",
    "draft": {"source": "draft-1.json", "sha256": "<64 hex>"},
    "source": "review-1.md",
    "sha256": "<64 hex>",
    "objections": [{"pt-BR": "Impedimento concreto.", "en": "Specific blocker."}]
  }]
}
```

The example shows the first entry. Include all rounds of the delivery in
order, with three or more entries. Each round contains at least one blocker,
with short text in both languages. The notice fits up to 240 and 400
characters per language in the channel's two fields. The program includes
round numbers, every objection, the summary and the paths. Keep the complete
reports in `source/` with distinct names and SHA-256 of their original bytes.
Use opaque review and participant references that remain stable throughout
the delivery. Keep identity records and actual reports in the coordinator's
private area. Summaries sent to the approval channel must describe the
specific blockers without personal data or credentials.
If the original summary takes too much space, supply a faithful bilingual
`review.owner_summary` for the notice. It is bound to the owner's decision
while the sealed drafts retain their original summaries.

- Each earlier round supplies its draft in `draft.source` and SHA-256 of
  the original bytes in `draft.sha256`. Keep a schema 1 draft as reviewed.
  Projection accepts `review: null` or the exact inert marker
  `{"verdict":"approved","reviewer":"codex gpt-6.2-sol high (casa-revisao)","source":"parecer.md","sha256":"0000000000000000000000000000000000000000000000000000000000000000"}`.
  This marker identifies a draft only. Each round requires the original
  unfavourable report with its own SHA-256. To calculate `candidate_sha256`,
  project the draft to schema 3 and remove `review`. Keep every other field,
  including summary, scripts, array order and metadata. A native schema 3 draft starts
  without `review`. When the last reviewed candidate remains unchanged,
  use `draft: null` in the last round or attach its original draft. If
  the candidate changes, attach the full original last reviewed draft
  and preserve its round hash. Independent rounds may refer to identical
  drafts when only recovery evidence changed.
- For every round, `candidate_sha256` is SHA-256 of canonical JSON for
  `["admin-exception-draft-v1", delivery_id, author_id, projected_draft]`.
  Sort object keys recursively, preserve arrays, use UTF-8 without Unicode
  escapes and omit separator whitespace. The original file and the projection
  are verified with separate hashes. Historical drafts may be low or
  medium risk. Their original bytes and risk remain sealed. The final
  candidate requires high risk, and scope may stay the same or narrow
  between rounds, subject to the legacy import below.
- Starting in round two, `previous_sha256` is SHA-256 of the canonical JSON
  for the entire preceding entry in `rounds`. Include a fourth round if one
  already occurred in the history. For new deliveries, stop at the third
  review and keep the last round bound to its own draft. Keep the delivery,
  author and domain. A round may remove file paths, script
  targets or phases. Widening or replacing scope requires a chain covering the
  new scope. The general path equivalence is a standalone file addition without
  scripts at `/usr/local/lib/pc-install-<sha256>.json`. Its suffix may
  change between rounds and remains part of the exact candidate digest.
- When sealing, the controller requires three distinct objections. The
  only exceptions to the current format are legacy histories bound in
  advance to the delivery, author, review identifiers and original hashes.
  This binding limits the imports below. Never open a fourth review.
  Existing sealed plans and receipts keep their read format.
- To import three earlier deployment drafts without `script_targets`,
  keep the three original schema 1 files with the historical marker, all
  three unfavourable reports and the original identifiers. The controller
  treats those drafts only as evidence. All must use `deployment` and high
  risk. The second may add one file and the `precheck` phase. The third
  keeps the files and phases of the second. Use `review.correction` for
  the final schema 3 version, with the third baseline, all four phases and
  the actual script targets. Each target must be among the final files.
  Also check service effects. If an effect requires an external target,
  stop and report the incompatibility. Never invent targets or reviews.
  The PC coordinator checks the binding to the originals before submission.
  Keep the same delivery and stop at the third review.
- Legacy import applies to an existing history of exactly four unfavourable
  reviews with all four original schema 1 drafts sealed and carrying the
  exact marker above. The first two drafts are inert evidence. In those
  drafts, only `script_targets` may record an obsolete target strictly below
  `/mnt/data/docker/nodered/`, subject to the other path protections. Files
  under that directory, flows and approval controller targets remain blocked. The
  second draft may record the historical additions. Between the second and
  third drafts, the controller allows narrowing and accounts only for the
  move from `/mnt/data/docker/nodered/mcp-connections` to
  `/mnt/data/docker/homeassistant/.mcp-connections` when comparing script
  targets. New files, phases and other new targets remain blocked after the
  second draft. The third and fourth drafts must have the same valid scope
  under the full checks. The final candidate remains subject to those checks,
  command filters and, if corrected, the reviewed baseline and same or
  narrower scope. The comparison preserves original paths and hashes.
  Historical script references are retained as metadata only.
- Keep the full report in UTF-8 with an explicit unfavourable verdict line,
  such as `VERDICT: UNFAVOURABLE`, and a substantive body. The controller
  refuses empty text, a bare stamp and favourable or ambiguous verdicts.
  The format cannot prove authenticity or fidelity. Names in `source/` have
  1 to 64 characters from `[a-z0-9._-]` and start with a lowercase letter
  or digit.
- The protected coordinator verifies authenticity, independence from the
  author and among reviewers, the sequence of actual reviews and the fidelity
  and completeness of their summaries. It also checks that the files'
  consumers respect the scope. The controller verifies structure, distinct
  declared IDs, order, hashes, artefacts and the final candidate. The IDs
  are references issued by the coordinator. The controller cannot verify
  who issued a review or whether its summary faithfully represents it.
  Keep schema 3 submission restricted to the protected coordinator.
- After the third unfavourable review, make the feasible corrections,
  test them and submit the exact candidate for personal high-risk
  acceptance in Home Assistant. The coordinator preserves earlier
  rounds, including any historical fourth round. `prepare` can seal the
  corrected candidate with the same chain under the same `delivery_id`
  before any request or after expiry without an attempt,
  execution or effect. This includes an approved request that expired
  before application. Under the channel lock, the controller preserves
  the authenticated vote and records its binding in the closure. For
  an unanswered request it writes a create-only record that blocks late
  votes. A decline, an active request or evidence without a verifiable
  binding prevents replacement. The new candidate requires its own
  acceptance. Closures are in `expired-requests.json` and superseded
  IDs in `supersedes.json`.
  Preserve all rounds, reports and hashes. Attach the previous final
  draft if it was inline. Superseded plans remain readable. The controller
  refuses to reopen their requests or reuse another delivery's reviews.

### Changes after the last review

If the draft changes after the last report, including raising its
risk from low or medium to high, use a `review.correction` object with
four exact keys.

- `candidate_sha256` uses the same function as the rounds, over the
  final draft. Its digest must differ from the last reviewed draft's digest.
- `changes`, `checks` and `remaining` are bilingual texts of up to 400
  characters per language. Describe what changed, what was checked and
  what remains. Write “Nenhuma” and “None” where applicable.

The correction keeps or narrows targets and phases, with the same
domain, baseline and prior images for the retained files. It preserves
the reviewed afterimage's owner and group and may only reduce its
permissions. The versioned PC marker equivalence still applies to a
standalone addition in the same scope. The vote and receipt bind the
final candidate. The last round preserves the candidate actually reviewed.

| Refusal | Meaning |
| --- | --- |
| `exception_review_refused`, `exception_review_duplicate` | The chain is invalid, incomplete or uses duplicate evidence |
| `exception_candidate_changed`, `exception_scope_changed` | The draft differs from the declared hash or the scope changed between rounds |
| `exception_delivery_sealed`, `exception_request_conflict` | The delivery already has a sealed candidate or a live request overlaps |
| `exception_scope_refused`, `exception_notice_too_long` | The plan exceeds this route's scope or the message exceeds the channel's limits |

### Inspection before deciding

In schema 3 notices, the warning ends with “Version <12 hex>.”. For a
correction, the identifier follows “Changes after the last review.” and
comes from `review.correction.candidate_sha256`. When there is no correction,
it comes from the last round's `candidate_sha256`. The full notice shows
the complete `changes`, `checks` and `remaining` texts with the labels
“Changes”, “Checks” and “Risks”, in that order, between the objections
and the summary.

When the complete notice fits, the channel shows the objections and
effects directly. If either language exceeds 240 or 400 characters in
its fields, or the serialized UTF-8 JSON for both languages exceeds
3,400 bytes, the compact notice keeps the warning, effect, counts of
additions, changes, removals and script targets, and the `inspect ID HASH`
reference. For a correction, `summary` shows the warning followed by up
to 100 characters describing the effect. `facts` shows “Changes” and
“Risks” with up to 70 characters of each text, followed by the counts,
reading guidance and reference. Each excerpt trims surrounding whitespace
and ends in “…” when shortened, within its character limit. Put the most
serious risks first in short summaries. The hash binds the plan and full
notice content. In the authorized terminal, use
`sudo raspberry-admin-approval inspect ID HASH` while the request is active.
The command issues a read challenge. Decode the base64 challenge
to a temporary file in the personal terminal, sign those bytes with the
owner key and SSH namespace `admin-inspect-v1`, then paste the armored
signature encoded in base64. Authentication for inspection does not cast a
vote. The command rereads the request and shows the sealed plan, objections
and every full report. For a correction, it shows the full fields in the
plan and `last_reviewed_draft` for comparison. It excludes deployable file
and script bodies.
The coordinator must exclude credentials and secrets from reports before
sealing them.

### Scope and recovery

Schema 3 uses the usual administrative domains and destinations. It covers
file creation, replacement and removal, and script-only plans, including
service plans such as Dotts and Duet. An `apply` requires `check`, `rollback`
and `script_targets` listing the exact service resource paths. The notice
also shows those paths. The controller walks directories without following
links. The general rule requires each existing script target to be a
regular file with one link. The `precheck` runs only after authenticated approval and
checks of the binding, deadline, queue and baseline. A failed precheck leaves
the installation attempt unspent.

The connection probe installer declares four specific targets. It can
create the missing immediate parent of `probe.py` and `facts.py` under
`/usr/local/lib` after the controller checks the existing directory chain.
That directory must be absent initially and after rollback. Both installed
programs must match the installer bytes and the hashes in the sealed
check script. Keep all four targets in the plan. The controller checks the identity and
permissions of the readings directory against the installation marker.
It checks the timer link itself and the declared unit without following
the link. A changed destination or directory identity stops the operation.
This contract gives other scripts no permission to create missing parents
or use links.

The general route refuses protected Node-RED targets and joint-release
records. Only the specific controller succession and signed objection
migration operations in this guide can change their respective controls.
Native permissions and gates retain their controls. Both flow reviewers
remain mandatory.

Service scripts use the existing resource-capped administrative unit.
Under this route the process sees control paths as read-only and loses mount,
privileged debugging, module and raw I/O capabilities. The unit can still
start privileged services. Declared paths and unit protections cannot
prove the scope of indirect actions through Docker, systemd, invoked
programs or activated units. The protected coordinator must verify effects
across all four phases and those delegations. Scripts capable of changing
the approval mechanism or delegating outside the sealed scope are
inadmissible through this route.

`uncertain` and `needs_person` describe execution incidents. Application verifies
the file afterimages after `check`. Rollback stops active units, verifies
the file images and backups, restores the files and runs the sealed
`rollback` if script application started. Verify service effects within
that script and design it to tolerate partial application and repetition.
A failed rollback keeps only the affected resources reserved. If a file
has a third image, including after `applied`, ordinary rollback preserves
that image. Use the sealed correction below. The incident keeps the
affected resources reserved.

### Node-RED signed objection migration

The native `signed-low-risk-objection-v1` operation changes the routing of
signed low-risk objections. Reserve the `nodered` resource in the administrative
queue while flow reviews are idle. Check the controller, client and verifier
module versions. The high-risk access plan requires the three drafts and
unfavourable reviews, the final correction and one authenticated owner
decision in Home Assistant for this migration.

Set `kind`, `unit_before_sha256` and `unit_after_sha256` in
`nodered_migration`. The controller derives the new coordination, receiver,
selector and policy images from protected installed files. Only the policy
reference changes in the service unit. Declare the unit in `script_targets`.
For each of `precheck`, `apply`, `check` and `rollback`, attach
`nodered-<phase>.txt` containing the operation name, one space, the phase
and an LF newline. These markers contain no commands. The controller checks
all five images byte for byte, backs up the baseline and uses only its
internal implementation for installation and rollback.

After the systemd configuration reload, the authenticated coordinator
reads the policy once through the authorized MCP in each observation window.
Check the attempt, phase and deadline in the new window record. When its
matching socket record exists, send the exact JSON response on stdin to
`raspberry-admin-approval attest-mcp ID WINDOW`. Use the window filename
without the extension. The controller binds the attestation to the attempt,
the active instance, one connection and the expected policy. This records
an observation only. Check both the attestation digest and the receipt.

For missing evidence or concurrent use, suspend new submissions and inspect
`status` and `receipt` for the same ID. If recovery is necessary and the
images are still recognized, use `rollback ID` through the queue. The
rollback window needs its own observation and attestation. Preserve any
unrecognized image and stop for reconciliation. Do not use generic recovery
for this migration or repeat the original application.

The authenticated coordinator is responsible for faithfully reporting
the read. The MCP does not sign its response. Reserve the window for
this operation and compare the response digest with each phase receipt.
Record the attempt controller and any rollback controller separately.

For an applied plan, start rollback within 24 hours of the attempt.
If an on-time rollback stops, verify the start record, queue state and
hashes. Resume rollback under the same ID with a recovery observer,
even if the application already has a result. Accept only a fresh rollback
window for that attempt. If the 24 hours elapsed before rollback started
or a third image is present, preserve the evidence and keep submissions
suspended. The controller provides no automatic repair in that case.
Require a specific recovery procedure and a new owner decision before
any write.

This operation leaves the graph unchanged. Deploy each flow through
[structured administration](nodered-administration.en.md).

Before sealing this migration, verify recovery with a compatible controller.
Once the migration plan is sealed, the controller blocks a return to a
version that cannot read it, including after expiry or reversal. Reverting
the migration and downgrading its controller are separate operations.

### Approved file succession

Later plans may replace files from an exceptional request whose queue
reservation is confirmed closed. The controller verifies succession
using the exact sequence of file images, owner acceptances and recorded
queue completions. For each changed file, the live image must match the
last approved image. Missing evidence or open reconciliation keeps the
drift unresolved. A `superseded` receipt shows the chain in `successors`.
The original rollback preserves the successor. Controller changes still
respect the rollback window.

### Correcting drift or a persistent rollback failure

Prepare a new, high-risk schema 1 plan with favourable independent review.
Set `recovery: {"plan_sha256": "...", "attempt_sha256": "..."}` to the
exceptional incident plan digest and SHA-256 of canonical JSON for its
`attempt.json`, shown as `attempt_sha256` in the incident receipt. The correction may only
restore original images for files in the incident and act on the service
targets already reserved. For each divergent image, seal the observed
image in `before` and the original in `after`. The controller checks the
observed image again before replacement. If it changes, seal and approve
a new plan. Its reviewed `check` also proves the service effects. If the files and service are already restored, the correction can
contain only that `check`. Use the usual `prepare` and `run` and obtain a new
owner acceptance. The incident keeps its reconciliation reservation,
which the correction uses under the locks. The controller records each
linked correction before its precheck. Before continuing, it stops and
checks the units for all phases of the incident and earlier corrections,
including those whose launching process was interrupted. A unit that
remains active stops the correction and holds the reservation. If an
older receipt released the reservation, the controller rejoins the queue
for the same resources.

A declined or expired correction request can be closed without effect
so the original rollback may resume. Under the locks, the controller
verifies that the correction never started, attempted an effect or
changed anything, then retires the request. The vote and closure evidence
remain in history. A usable request or uncertain execution still blocks
ordinary rollback. Closing a request does not extend the original
rollback window.

Check `receipt` for the incident and the correction. Once the units stop
and the file images and effects are verified, `reconciliation.json` binds
the confirmed correction and every covered attempt. Earlier receipts keep
their original outcomes and show `reconciled_by` when covered. An
interruption before that record leaves the incident open. Prepare another
favourably reviewed correction for the same attempt with current
verification. Reversing a confirmed correction requires another reviewed
and approved plan.

Controller changes are checked again at application and rollback under both
locks. A compatible version whose `CONTINUITY_PROTOCOL` contract has passed
favourable review can preserve schema 3 incidents. A return to an incompatible
version requires closing live requests, reservations, attempts and rollback
windows. A joint release bound to an exact controller hash requires completing
its stages or clearing dependencies in the official rollback order. The
queue and the controller transition guard use the same receipt reader.
It checks the installed fields, attempt linkage, program hashes when
present and the order of attempt, result and rollback timestamps. This
covers explicit rollback with a valid `rollback-started` marker,
automatic `rolled_back` results and
reconciliation by another correction. An invalid receipt or an
unreconciled correction leaves the dependency open.

The space observation in the Duet multiphase script is still refused if it
references the protected directory. An `os.statvfs` line in an arbitrary
script cannot prove that the resolved argument and process effects are
limited to that observation. Use separately verifiable read-only
observation and submit the corrected bytes through the applicable review
route.

Schemas 1 and 2 keep the same three binding elements as the installed version,
`[plan, identities, program_hash]`. A joint release stage uses the previous
controller hash preserved in the backup for the consumed parent decision.
Before returning to a version that cannot read schema 3, close or let
exceptional requests expire and complete outstanding rollbacks. Keep the
compatible controller while its rollback window is needed. After a
downgrade, reinstall a compatible controller through the favourable-review
route to read the receipt or resume recovery. Initial adoption depends
on the installed controller. If it refuses schema 3 or exceptional
replacement, keep the candidate staged and stop deployment. Candidate
code cannot grant itself admission.

### Updating an already installed controller

A controller that already recognizes this route accepts only a
high-risk schema 3 plan in the `access` domain that replaces the
installed `PROGRAM` alone. The regular file remains `0644 root:root`.
Use `source: "admin_approval.py"` with `precheck` and `check`, without
`apply` or `script_targets`.

Before the request and at the write, the active version checks its own
pin, the sealed images and source, protocol and continuity structure.
It also enforces the locks, queue turn, existing controls and guards
for live attempts and releases. After acceptance, `precheck` and
`check` run without administrator privileges in isolated units. The
old controller still running performs the replacement and readback.
A failed check triggers an attempt to restore the verified backup
under the rollback rules.

Continuity checks and compilation read the candidate without running
it and cannot prove semantic equivalence of new code. The coordinator
verifies the successor's behaviour and retains that evidence for the
Home Assistant decision.

`receipt ID` reads the request, attempt, result and rollback without writing.
For schema 3 it preserves `review.verdict: "objected"` and the history.
The attempt records `owner_exception` with the hashes of the request, final
candidate and review history. The receipt displays `owner_override: true`
only if it finds that decision recorded in a durable attempt for the exact
request. `result` reports whether it applied, rolled back or still needs
reconciliation. An owner decline, expiry or unspent approval leaves the
decision unconsumed.

The native `sudo-mode` operation remains in schema 1 and requires high risk,
a favourable review and authenticated approval. It validates the single
authorised path, preserves content and ownership, changes mode from 0640
to 0440 and compares the effective policy. The receipt records the controller
hash and afterimage check without copying the rule contents.

### Checking the executor before requesting a replacement

For schema 3 controller replacements, a fixed probe starts unprivileged
Bash in the sandbox once the reservation gets its turn. It uses the same
restrictions as the replacement and requires an exact response within 15
seconds. No plan script runs at this point. A
`controller_executor_probe_failed` error stops delivery before a request or
attempt is recorded. Check the service before resuming with the same ID.
Resuming a recorded request skips the probe. The installed controller runs
the replacement. For the first upgrade from a version without this probe,
verify the unit in a lab before submission.

After approval the reservation and plan directory record each call to
`ready`. One call may run the isolated `precheck` several times. Evidence
covers start, end and log hashes and the links to the request, reservation,
program and plan. The queue records a start before launching the unit.

After an interruption, check `status ID`, the receipt and the original
reservation. While approval remains valid, resume under that reservation
only after checking the proof, the image and the absence of running units.
Resuming preserves the earlier results and rechecks mutable conditions.
A backup alone cannot justify `rollback` without an installation attempt.
If time runs out between intent and attempt, check the queue for evidence
of closure without installation. An interruption without that evidence
requires reconciliation. Once the
reservation and decision expire, the queue requires complete evidence and
an intact baseline to close a precheck without an attempt. An eligible
correction preserves the history and requires a new decision.

If time runs out before the unit starts, the controller records closure
without execution. An authenticated refusal of a new request can release
a reservation that has not started. Prior runs remain on file. If a new
record loses its link to the reservation, both `status` and `receipt`
report `reconcile`. Older receipts without those records remain readable.

When upgrading from a version that permits concurrent requests for
different targets, agree on an exclusive window with the other operators.
Check the queue and approved requests without attempts before reserving
and again before submission. Defer the change if another request is
active. Keep the window until the result is confirmed by its plan ID.

For `reconcile` or `precheck_closure_unproven`, preserve plan and queue
records. Check the unit and compare the files against original evidence.
If records are missing, keep the hold for administrative recovery with
original proof. Never recreate receipts, release the reservation manually
or try a different installation.

A compatible replacement can proceed during the lifetime of a spent
decision. The controller verifies the authenticated approval, the binding
to the version that used it and the applied result of the exact attempt.
The attempt must match its recorded hash when the reservation includes one.
If a later version superseded it, proof of succession is required. Only
an authenticated refusal dismisses an outstanding request.

### Isolated units and denied calls

The successor's isolated phases deny network calls with `SystemCallFilter`.
Without a defined error, systemd kills the process at its first denied call.
On the house's ARM64 host, Bash probes `socket` and `getpeername` at startup
and died with `SIGSYS` before `precheck`. A controller with this defect could
not install its own fix.

systemd applies the `raspberry-admin-approval-.service.d` folder to every unit
with that prefix, including those created by `systemd-run`. The file
`50-denied-call-errno.conf` sets `SystemCallErrorNumber=EPERM`. The calls stay
denied and now return an error. The denied list stays in the controller.
Without a filter the setting has no effect.
The executor filter also sets `EPERM` for `socket` and `getpeername`.

The file lives in `/etc/systemd/system/raspberry-admin-approval-.service.d/`,
`0644 root:root`, and needs `systemctl daemon-reload`. It enters through its
own high-risk plan in the `access` domain. Keep it installed while the active
controller, or the one in the rollback window, does not set the error in its
own filter. To recover a controller stuck at this point:

1. Confirm `sig=31` and the denied call in the kernel log.
2. Install the setting through an approved plan and check the isolated probe.
3. Open a new reservation and request another decision for the same successor
   plan. An expired approval is not valid.

## Installation

Installation is a high-risk access change. It replaces
`/usr/local/lib/raspberry-nodered-owner/owner_mobile.py`, installs
`/usr/local/lib/raspberry-admin-approval/admin_approval.py` and the
`/usr/local/sbin/raspberry-admin-approval` command, and creates
`/var/lib/raspberry-admin-approval` with mode `0700`. All belong to root.
Install the transport before the program, because the earlier version refuses
requests with a domain. Credentials, owner enrollment and systemd units do not
change. To revert, wait for open requests to expire, restore the previous `owner_mobile.py` and remove the two new files.
