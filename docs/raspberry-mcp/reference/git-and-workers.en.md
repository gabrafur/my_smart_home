# Git, workers and maintenance evidence

[Português (primary)](git-and-workers.md) · [English](git-and-workers.en.md)

Thematic reference of implementation and historical acceptances. Dates identify
evidence; they are not a current authorization nor proof of current coverage.
Check the [operational index](../README.en.md) and the real capabilities before
acting.

## Provenance of the Git cycles and failure history

### Interactive publication and later fix

`verified_publication` exposes an additional receipt comparing HEAD and
`origin/main`, with full SHA, origin, time, age and coverage. It does not change
`last_observed_publication`, which still means a push line of the worker, nor
turn `no_changes` into an upload. The comparison is historical, made by the
producer at the receipt's time; the MCP query does not open a connection to
GitHub.

Interactive publications use `python3 scripts/git-publication-evidence.py publish`,
with a clean checkout, the residential lock and the pre-push kept. For an upload
already completed, `observe` only compares and records: it does not repeat the
push. The worker calls the same observation after a success, even when there
were no changes. When the pre-push validation refuses the upload, `publish`
still shows the live output, but also keeps the lines naming the failure
(`not ok`, `ERROR:`, `FAILED (` and the make failures) in
`.git/publication-failures/last-push-failure.txt` (mode 0600, replaced on every
refusal) and returns `failure_summary` and `failure_lines` in the JSON. That way
a flaky test can be identified without repeating the validation; the reason
stays `push_not_confirmed_inspect_remote_no_retry`. The existing fixed log gets
its own `git publication verified` line, never a false backup success line. An
observation failure does not resend a publication.

`validation_diagnosis` recognizes only closed causes in complete cycles of the
limited log. The first cause is the remaining documentation reference to HACS:
it requires the checker's four exact errors, without exporting arbitrary logs.
`hacs-correction` requires that failure, runs the current documentation checker
and confirms HEAD/remote before linking the fix to the failure time.
`last_verified_correction` keeps that historical evidence even after a new
receipt without a fix. It proves neither permanent health, the daily cycle,
offsite nor restore. An invalid, divergent or future receipt stays unknown.

When the pre-push fails in a long TAP suite, the worker keeps in the private log
up to four failure excerpts, with up to 48 lines of 2,000 characters each, plus
the last 160 lines of output. This keeps the diagnosis of a test that failed
before hundreds of later tests. It does not export the output through the MCP,
does not rebuild already discarded diagnoses and does not show recovery. The
next natural cycle still requires success of the canonical validation.

The receipt creates neither a schedule nor a webhook topic. The current events
stay HA notifications and endings of registered tasks. After a deploy,
acceptance with Eva must query the real `backup_results`; visual access to the
catalog or a message sent by the operator is not enough to prove that read.


The `backup_results` producer uses schema `1.3.0`. `last_worker_cycle` keeps the
worker's original result; `last_observed_publication` observes publications in
the limited log and does not identify the origin of the run.
`last_scheduled_cycle` requires the canonical flow's metadata, the request
identity and times consistent with the worker. Absence, conflict or a collection
failure keeps `unknown`. The origin comes from the canonical topic and the
helper's ID, not from a cryptographic attestation of the scheduler.

The backup flow writes only sanitized metadata to the fixed file
`/data/.git-backup-health.json`, inside the already existing data volume. The
simulation does not write that file nor change the persistent context. The
schedule, the gates and the requirement of a scheduled Git success to start
offsite are kept. A manual run does not release offsite.

`known_failure_history` brings together the earlier observation kept by the
operator and up to 16 known failures of the canonical producer. This does not
rebuild a complete historical series. Private fields are discarded. The earlier
receipt, the original context and the worker's results stay kept. A later
publication does not turn an old failure into a success.

Installation requires keeping a real sanitized observation in
`/usr/local/lib/raspberry-repair-control/git-worker-baseline.json`, owned by
root, and pinning its hash in the existing policy's dependencies. That receipt
is host-specific and does not belong to the public package. The Node-RED
administrative API uses the existing credential only in memory, compares the
hash and the loaded revision, records the intent before submitting and confirms
the loaded and persisted state afterwards. An uncertain result requires a
read-only reconciliation; the deployment is not repeated. It does not require
restarting the service.

Acceptance: run the tests `test-git-backup-health.mjs` and
`test-git-backup-flow.mjs`, the pure regressions of `test_health_summary.py`,
the validation and visual inspection of the canvas; then query `backup_results`
through the real MCP client. Before the first natural result with provenance,
the scheduled cycle stays `unknown`. Only the later real cycle validates the
producer in operation. A Git success never proves an offsite upload, bundle
integrity or service recovery.

## Automatic evidence capture without widening administration

The [acceptance-observer](../../../scripts/raspberry-mcp/acceptance-observer/README.md)
component read the existing history and telemetry at eight fixed times:
25/10/2026 at 04:30, 15:20 and 20:33 UTC, 26/10 at 11:00, 16:00 and 20:00 UTC,
27/10 at 23:00 UTC and 28/10 at 10:00 UTC. All dates have passed and there will be
no new capture. Those calendars do not renew the administrative validity. It
admits no tasks, runs no repairs and does not renew the authorization. Query through the MCP:
`maintenance_capabilities`, field `evidence.data.procmon_acceptance_observation`.
Origin, age, collection failures, coverage and limits come with the answer.
Before the first real capture, the state stays `unknown`. A valid window does
not mean acceptance of the PC switched off, of every event or of the goal.

## Git wait limit and handoff recovery

The Node-RED backup executor uses a fixed environment variable
`GIT_BACKUP_REQUEST_TIMEOUT_SECONDS=600` and an outer limit of 660 seconds. The
payload does not become a command argument. The bind-mounted script stays
unchanged; the value does not come from the MCP client. The 25/10/2026 cycle
showed a request completed in 206 seconds, after the old limit of 180. The
isolated validation reproduces the wait above 180 steps without waiting real
minutes and confirms the same identifier in the result.

A bridge timeout is still a communication error, not a proven Git failure.
Query `backup_results`, correlate the identifier with the worker's result and
keep the receipts. Do not repeat Git nor invent a scheduled origin to release
offsite. The limit fix introduces no automatic retry for uncertain effects. The
scheduled origin gate and the separation between manual backup and offsite stay
the same.

The administrative recovery of 25/10 had its own receipt and a single
submission to the existing offsite worker, after the real Git publication. 13
components, cryptographic protection, the external agent's receipt, resumption
of the seven services in 64 seconds and `observe_only` retention without
deletions were confirmed. This is not acceptance of a complete automatic
canonical chain, a remote download with an independent checksum or a disaster
restore. The sanitized public evidence is in
[offsite-recovery.acceptance.json](../../../scripts/raspberry-mcp/offsite-recovery.acceptance.json).
The existing daily flow then moved on to other stages: DietPi completed and the
Home Assistant update failed before recreating the container: the worker could
not write its recovery record to the shared folder. The fix uses the private
directory already owned by the worker, keeping the locks of old records and
keeping receipts after verified readiness.

The audited sources of the administrative recoveries are in
[`queue_offsite_handoff.py`](../../../scripts/raspberry-mcp/runtime-source/administrative-recovery/queue_offsite_handoff.py),
[`apply_git_bridge_wait.py`](../../../scripts/raspberry-mcp/runtime-source/administrative-recovery/apply_git_bridge_wait.py)
and [`flow_client.cjs`](../../../scripts/raspberry-mcp/runtime-source/administrative-recovery/flow_client.cjs).
They are snapshots for review, with markers for the approved manifest and the
private Node-RED host. They are neither MCP shell tools nor an installer to
overwrite active policies. The offsite submission has an intent before the
effect, a fixed identity, a check of the completed Git, a resource/concurrency
check and an immutable receipt. After the submission, `backup_results` provides
the worker's current result; the queue receipt alone does not prove execution.

The image candidate that did not pass the Home Assistant validation stage was
kept outside the checkout for review. Compose went back to the image still
running, without restarting services in this containment. Before editing or
validating the project, check the activity of every daily stage; the existing
flow may move on after the offsite result.

## Scope of the automatic backup

The automatic backup publishes the state written by the running services. The
interactive authoring paths listed in `scripts/git-backup-scope.conf` (scripts,
documentation, memory, instructions) belong to whoever is editing them and are
published by the author. Changes found there only leave the commit preparation:
the content on disk is not changed, nothing is discarded and the backup of the
rest goes on. The log records `development_paths_deferred` and the paths left
out. The arrival context and canonical location tests stay with the author to be
published together with the memory references that check their hashes. The
backup still includes `nodered/flows.json`.

| Rule | Effect |
| --- | --- |
| `defer <prefix or file>` | Changes there stay with the author |
| `keep <file>` | A worker-written file inside a deferred prefix stays in the backup |

A backup in which only deferred changes existed ends successfully and without a
commit; the updates that depend on it go on. Work left unpublished for a long
time shows up in the [proactive review](proactive-review.md) through the
`repo.state` source. An invalid rule in the file stops the backup before any
commit, with `backup_scope_invalid`. Without the file, the earlier behavior of
staging the whole checkout applies. The recovery job uses the approved tree and
does not apply the scope.

Limit: changes in paths kept in the backup (for example Node-RED flows being
edited) can still fail validation; that failure is legitimate and is still
reported.

## New files failed by the scanner

Within the scope above, the backup stages the whole rest of the checkout. Work
in progress may leave new, still untracked files that the security scanner
fails. When every finding is in newly added files, the backup removes only those
files from staging, repeats the scanner and publishes the rest; the content on
disk is not changed and the log records `security_scan_excluded_new_files` with
the findings' metadata. A finding in an already tracked file, an unknown report
format or a recovery job still abort with `security_scan_failed`.

## Unreadable new files

A new file the backup user cannot read used to make `git add -A` abort with code
128 and bring down the whole cycle. That was the case on 11/12/2026: the
temporary file of an atomic write of the iCloud proof, created by root, blocked
the 01:00 backup and, with it, the external backup and the updates. Now that
file stays out of staging and the log records `unreadable_new_files` with the
paths. An already tracked unreadable file and a recovery job still abort. The
temporary files `/homeassistant/.mcp-icloud-proof.tmp.*` are also in
`.gitignore`.

Any command that ends the script with an error leaves in the private log the
line `backup failed: command exited with status N at line L`, instead of
stopping silently after `backup started`. The receipt stays `unknown_failure`.

The daily updates are only triggered after a successful backup. Repeated backup
failures from unfinished work suspend the updates; the
[proactive review](proactive-review.md) follows that recurrence.
