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

## Installation

Installation is a high-risk access change. It replaces
`/usr/local/lib/raspberry-nodered-owner/owner_mobile.py`, installs
`/usr/local/lib/raspberry-admin-approval/admin_approval.py` and the
`/usr/local/sbin/raspberry-admin-approval` command, and creates
`/var/lib/raspberry-admin-approval` with mode `0700`. All belong to root.
Install the transport before the program, because the earlier version refuses
requests with a domain. Credentials, owner enrollment and systemd units do not
change. To revert, wait for open requests to expire, restore the previous `owner_mobile.py` and remove the two new files.
