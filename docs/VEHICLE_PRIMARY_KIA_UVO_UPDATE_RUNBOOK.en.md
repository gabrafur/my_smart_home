# Safe Hyundai / Kia Connect update runbook

[Português (primary)](VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md) · [English](VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.en.md)

## Goal

Update `custom_components/kia_uvo` without letting HACS overwrite the
vehicle_primary local delta. The upstream base is recorded in
`scripts/kia-uvo-upstream.json`; the customizations stay in this repository's
commits, without keeping a manual patch copy that could go stale.

## Audit failure diagnosis

The worker publishes `reason` in the `kia-uvo-result` result, next to the
existing status, ID, mode, target and exit code. The field accepts only
`connect_timeout`, `transport_timeout`, `dns_resolution_failed`,
`connection_failed`, `tls_verification_failed` or `audit_failed_unclassified`.
A missing or unrecognized reason stays unknown; a historical cause is not
recovered from a later attempt.

The category comes from the exception's technical code and its limited chain of
causes, never from the message text. An internal inherited descriptor carries
only that token; there is no parameter for a diagnostic path and no export of
URL, stack or credential. The temporary file has mode 0600 and is removed. The
result keeps the atomic publication and the earlier IDs. A consumed failure is
not repeated; deferral keeps the request under the existing contract.

In Node-RED, `failed`, `unavailable` and `rollback` are operational results of
the worker. They produce the notice **Verificação da integração veicular não
concluída** (vehicle integration check not completed), with a safe reason,
instead of simulating a parser exception. Invalid protocol responses are still
node errors. The notice keeps a six-hour silence and deduplication. The reason
field does not authorize a retry or installation.

Closing the notice requires a later `compatible`, `conflict` or `applied`
result, with a valid version and a `checked_at` later than the failure and not
in the future. Absence, an old or conflicting date keeps the incident open. The
closing refers to the check; it does not prove the vehicle's health, an
installed update, Eva's execution or the health of other services. The
historical generic notification is not deleted by installing this fix.

The tests `scripts/kia-uvo-audit-*.test.mjs` use synthetic workers and clocks.
Do not run `check` as a test of no effects: the real auditor can publish an
update-available event in Home Assistant. The deployment changes only the
parser and its explicit link to the observer, with a Node-RED deploy of type
`nodes`; it does not require restarting services or running an audit. Rollback
requires checking hashes and restoring producer, flow and sources of the
earlier revision, keeping receipts and requests; an uncertain result requires
reconciliation before any new attempt.

## Codex merge diagnosis and authentication

The Codex worker atomically syncs its private authentication copy at the start
of each merge. That keeps a long-running container from continuing to use the
token copied when it started. Source and destination must be protected regular
files; a symlink, open permissions, an invalid envelope or a destination outside
the worker's directory make the run fail closed.

Failures stay terminal and are not repeated automatically. The receipt and
Node-RED expose only `reason_code` and `failure_stage` from a closed vocabulary,
such as `codex_authentication_failed`, without publishing tokens, URLs, stack
or internal text. The MCP reader keeps audit, merge and promotion as distinct
steps: a patch conflict does not indicate a vehicle defect, and a running
container does not prove a candidate, promotion or the car working.

### Accepting an already reviewed patch

An operator can submit an existing reviewed patch without rerunning the merge.
Place `candidate.patch` in a private, worker-owned `reviewed/<operation-id>`
directory under the existing worker state. Run the worker commands as its
existing non-root identity. Bind the review to the exact old failure receipt.

```bash
node scripts/kia-uvo-codex-merge.mjs --review-patch vX.Y.Z OPERATION_ID PATCH_SHA256 OLD_STATUS_SHA256
```

The worker checks the official upstream, applies the patch in a disposable
clone, and records a remote acknowledgement bound to the candidate tree.
It preserves the old status and writes `review-receipt.json` without publishing.
After running the exact candidate preflight and approving its release, publish
the candidate through the same worker with the receipt hash.

```bash
node scripts/kia-uvo-codex-merge.mjs --release-reviewed vX.Y.Z OPERATION_ID PATCH_SHA256 REVIEW_RECEIPT_SHA256
```

The release reconstructs the same tree and publishes one candidate branch. An
interrupted push can only be reconciled against the expected remote ref. The
existing promoter still checks the candidate, rollback inputs and runtime.
For Kia UVO 4.3.0 (API 5.5.3) or 4.4.0 (API 5.11.0), stage the verified API and cryptography wheels in the private
`.local-state/kia-uvo-wheel-cache` directory before running the isolated loader.
The loader verifies both SHA-256 values and mounts the packages only for the
network-disabled preflight. A wheel missing from that directory can come from
`/usr/local/lib`, a target the administrative plan accepts.

The `home-assistant-candidates.yml` workflow tests the newest public Kia worker candidate and the latest stable Alexa Media version in GitHub Actions. It runs at 05:00 and 06:37 UTC, on demand and when the validator changes. Without a newer version the validation step is skipped. Check the base, source and tree in the run summary. CI never uploads home files, publishes to main or authorizes installation. Home Assistant still selects the exact version. Preserve the promoter's requirement: an empty Git index and no local edits in the integration.

The first run precedes the 03:00 Brasília time window. The second can find a candidate created during that window. Even without new candidates, the `inventory` job replays the daily inventory, firmware routes and Marketplace record recovery. It also checks the source, file list, dependency and syntax of the latest numbered Moni Mobile tag without running alarm code.

**Proposed daily window policy.** Admit only a registered source and the exact stable version after audit, backup and a recovery test. New sources wait for enrollment. On the Raspberry, identify radios by device registration and role, never by name suffix. The coordinator procedure covers core and Zigbee. Z-Wave needs its own recovery procedure. Restoring the Moni record does not recover component files. Automatic Moni installation stays blocked until full recovery and read-only alarm status checks are verified. Never actuate the alarm to test it.

## Registration after the move to Marketplace

The shared reader `scripts/kia-repository-record.mjs` first queries
`/config/.storage/marketplace.repositories`, by the integration's exact
`full_name`. Only the absence of that file allows querying the legacy
`hacs.repositories`. An invalid registration, a duplicated identity or the
integration missing from the native registration do not allow recovering an
obsolete legacy record. The output holds only the version fields already used
and `repository_source`; other records and private fields are not exported.
Audit and baseline reconciliation use the same reader.

After the migration, the old reader failed before auditing the target because
`hacs.repositories` did not exist. Fixing the read does not change the failed
receipt, does not repeat the request and does not prove a complete audit or
update. Reading the registration is passive; `check` is still subject to the
effects described above. The isolated tests cover precedence, fallback,
corruption, duplication, a missing record and protection of the fields.

Before installation the reviewed adapter snapshots only the selected
integration's record, in the native Marketplace store or the HACS fallback.
Rollback restores only that record while Home Assistant is stopped, after
checking the store, identity, permissions and current version.

## Detection

The Node-RED tab `atualizacoes_diarias` inventories every `update.*` entity
every 30 minutes and at startup. These cycles are audit only. At 03:00, or when
the manual production button is pressed, the inventory gets an ephemeral
authorization valid only for that cycle. A visual switch recognizes Bluelink and
sends only that entity to the protected subflow. The coalescing bridge does not
expose the Docker socket, token or checkout to the container; the host worker
runs a request with an exact target:

```bash
node scripts/kia-uvo-safe-update.mjs check --target vX.Y.Z
```

The target comes from the Home Assistant entity's `latest_version`, is
validated as SemVer by Node-RED and validated again by the host helper. It is
never replaced by possibly outdated HACS metadata. The check downloads the
official base and target into `/tmp`, computes the local delta, tries to apply
it to the target and runs `compileall` and the required markers. The result is
in `/config/.storage/kia_uvo_safe_update` and is shown by
`sensor.integracao_vehicle_primary`.

The other entities follow their own subflows: Core is reconciled by the
container digest, versioned HACS integrations require an audit, physical
firmware automatically installs the latest version offered by the integration,
with a recent candidate, a block during installation, dedupe and dry-run.
Unknown sources fail closed. The direct mode `docker-auto-update.mjs ha-updates`
was retired. Without authorization, the Kia result is only recorded. In an
authorized window, `compatible` and `conflict` send the exact target to the
Codex worker; it creates an isolated candidate, and the host promotes it only
with no local edits in the integration, an empty Git index, backup, rollback and full validation. Node-RED does not
call `update.install` generically.

Possible states: `compatible`, `conflict`, `applying`, `applied` and
`rollback`. `conflict` never changes the component in use.

## Protected application

The normal path is the authorized Node-RED cycle. The Codex worker reconciles
upstream with the local deltas and publishes a single candidate branch; the
promoter revalidates that candidate on the host before calling the same safe
applier. The Alexa and Kia workers share a lock, and promotion also waits for
any active DietPi, Core, container or repository dependency step.

Before any installation, `validateMerged` also runs the local consumption and
refresh regressions against an isolated copy of the candidate. A failure stops
the preparation, before `update.install` or the restart. The tests simulate the
external APIs, without querying the vehicle or touching the active
installation. New upstream imports must be represented in that simulation when
relevant; compiling alone does not prove the behaviors are kept.

The command below remains only as operational recovery or a deliberate manual
run, after reviewing the result, the diff and the tests:

```bash
HA_LONG_LIVED_TOKEN='<token only in the environment>' \
  node scripts/kia-uvo-safe-update.mjs apply --target vX.Y.Z
```

The script does not store the token. The flow:

1. repeats the whole analysis in staging;
2. creates a local backup of the component and of `hacs.repositories`;
3. calls the official Home Assistant/HACS `update.install` service;
4. reapplies the already validated local delta;
5. restarts only Home Assistant;
6. validates essential entities, fuel, buttons, library and metadata;
7. updates `scripts/kia-uvo-upstream.json` to the new base.

On the normal path, the promoter versions and publishes the sync only after
those confirmations. Never use force push.

The two public icons in the `brand/` directory of v3.21.0 were compared with
the upstream commit `3693952d537858a36cc688c8d6ffdb6d8aeae7c9`, including the
public origin metadata. The privacy checker accepts only those paths and their
exact SHA-256 hashes, keeping the upstream bytes. A content change, another
path or a new icon stays blocked and requires review. A rejection at that gate
after the runtime is applied only allows the Git resume, without reinstalling.

If the runtime was already validated and publication fails before the commit,
the resume accepts only the candidate's exact paths and compares every byte
before continuing. Upstream removals require the local file to be absent;
symlinks, leftover files and changes to the candidate's content are rejected.
Extra changes from other work pause publication without discarding them. The
comparison includes staged and unstaged changes. The resume keeps the check of
protected changes since the base and does not reinstall or restart the already
validated integration.

## Conflict and upstream absorption

Locally changed files and conflicts show up in the status JSON. If applying the
delta fails, the installed version stays intact. For each version, compare the
markers and the diff: functionality officially incorporated must be removed
from the local delta and validated using upstream.

## Promotion deferral and alerts

In the `atualizacoes_diarias` canvas, `deferred` means promotion is waiting for
a prerequisite, such as an unedited integration or another update finishing. That
state is yellow and emits no error or push. Polling may update `updated_at` on
every read; that time does not identify a new incident.

After validating the runtime, `applied_pending_git` keeps that checkpoint:
`working_tree_changed` reports staged files or local edits in the integration
(unrelated unstaged files do not block); `main_behind_remote`
reports a local main that is behind; `host_update_in_progress` reports another
host step. The wait is yellow and does not reinstall the component. The resume
only publishes when the worktree has been reconciled; it does not run reset,
stash or an automatic merge. The codes are enumerated in the bridge; private
details stay on the host.

A real failure (`failed` or `applied_pending_git` with
`reason_code=git_publication_failed`) still reaches the global observer. The
consumer deduplicates by state, reason code and candidate version in persistent
context, including after a restart; a state transition or another version
allows a new evaluation. The time stays in the diagnostic result, outside the
error's signature.

The replay `flows:test-daily-host-updates` covers repeated deferral, a real
failure, a time change, recovery, a new candidate and dry-run isolation. Use
**reset promoção → Git ocupado → falha da promoção segura → promoção
concluída** in the canvas. The promoter test uses temporary repositories and
proves resuming after concurrency, a pause for another update and a main that
is behind, without calling the updater, Home Assistant or devices. Tampered
bytes stay blocked.

Promotion resumes automatically when the prerequisites become available again.
A rejected image publication may leave the checkout changed and block that
resume. Check the public validation before repeating the update: notes about
other services must use specific evidence, such as Dockerfile, tests and the
operational guide, without depending incidentally on the hash of the whole
Compose file. Keep the evidence gate and confirm the remaining sources support
the note. The canvas generator also keeps the approved geometry and named
links; its regression covers idempotent regeneration.

## Rollback

Before installing, the script keeps:

- the complete `kia_uvo` directory;
- the `hacs.repositories` record;
- the earlier version/base;
- the Home Assistant configuration, which is never changed.

A startup failure, missing entities, unavailable fuel, a wrong library version
or diverging HACS metadata stops the process. Home Assistant is stopped,
component and metadata are restored and the earlier version is started again.
The final state is `rollback` with the cause.

## Uncertain repetition and evidence of the promotion step

An `applying`, unreadable or unknown receipt blocks application before fetch and
extraction. A different candidate also cannot overwrite `runtime_applied`,
`applied_pending_git` or `main_published`: reconcile the earlier operation
first. An earlier `failed` does not prove a rollback. Another candidate can move
forward when the recorded step and effect show `runtime_not_attempted`, or after
the explicit reconciliation of the current state described below. The same
terminal candidate stays deduplicated, without reinstallation. The exception is
a receipt with the step and effect `runtime_not_attempted`: the same candidate
is tried again with every check, after five minutes and then doubling the wait up
to one hour. A network loss before the
application is `deferred` with `remote_unavailable` and resumes on its own.

For a `failed` with an unknown effect, reconciliation requires a Root
attestation at `/var/lib/raspberry-kia-promotion-reconciliation/current.json`,
directory 0750 and file 0640, with the executor's group. The attestation is
valid for at most 24 hours and is bound to the checkout, the exact hash of the
old receipt, the commit of the different candidate, the target, the SHA-256
inventory of the restored base, the installed version and the HACS commit. The
old receipt must be kept whole in the Root `history` subdirectory, named by its
SHA-256, before issuing the attestation. There is no automatic issuing or
renewal by the promoter.

The administrative review must compare every file with the kept backup, check
HACS and the current loader, audit license, provenance and deltas of the
candidate and keep the earlier evidence. The promoter rereads files, HACS and
loader right before recording the new application; any divergence blocks. A
missing, expired or changed attestation, or one without the history file, also
blocks. `applying` states, pending publication or cleanup still require their
own reconciliation. Deferral because of a busy host, a changed checkout or an
error before the new `applying` keeps the old receipt.

That proof describes only the current base and allows the normal path of the
new candidate, with its tests, backup and rollback. The historical result and
cause stay unknown; they are not turned into success or into
`runtime_not_attempted`. Reconciliation triggers no services or vehicle. The
tests use synthetic files, receipts and WebSocket, without accessing the house.

The promoter publishes `failure_stage` and `effect_state` in closed
enumerations. A failure in `runtime_apply` stays `runtime_outcome_unknown`; Git
publication and cleanup have their own uncertainties. `runtime_not_attempted`
describes only the current attempt. A missing field in an old receipt stays
unknown; do not classify retroactively by message, mtime or new code. A
validation failure during the Git resume keeps `git_publication_failed`, so it
stays actionable by the existing consumer.

In the 26/10/2026 investigation, the log frames were correlated with the
versioned code and confirmed a timeout on the first readiness wait, before the
wait for natural polling. The Recorder recorded the six required roles as
unavailable in that interval. The 36 current files match the backup from before
the application. These proofs do not identify the internal cause of the
unavailability, nor prove the candidate's functional recovery. The installed
version is still 3.19.0 and the earlier attempt was not repeated.

The guard and its MCP projection were applied, rolled back and reapplied by
serial administrative MCP tasks, with hashes and a complete real read in each
phase. Only the diagnostic sidecar was enabled; the seven services kept their
start times. No phase ran the promoter, the updater or a call to the vehicle.
See the [sanitized acceptance](../scripts/raspberry-mcp/kia-promotion-evidence.acceptance.json).
A new rollback requires comparing the current hashes and its own bounded
package; do not reuse phases or IDs already consumed, or repeat uncertain
effects.
