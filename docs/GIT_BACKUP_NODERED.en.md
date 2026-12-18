# Git backup in Node-RED

[Português (primary)](GIT_BACKUP_NODERED.md) · [English](GIT_BACKUP_NODERED.en.md)

The daily repository backup is scheduled in the Node-RED `backup_git` tab at
**01:00 in the `TZ` time zone configured for the container**. In the current
residential installation, `TZ=America/Sao_Paulo`, so the time corresponds to
04:00 UTC. That window was chosen to avoid other routines of this house; anyone
installing the project should check the times of their own backups and updates
before enabling the host bridge. The residential installation loaded this flow
on 14/10/2026; the first automatic run in this new window still needs to be
observed. Cloning the repository neither installs the bridge nor authorizes Git
to publish changes automatically.

Before publishing a new `main` of this project, coordinate the update of the
residential checkout. The Git helper runs `fetch`, but not `pull`: when the
remote moves ahead, it refuses the backup because of divergence until the
checkout is updated. For this migration, copy and check the old policy in
`.local-secrets/` **before publishing**, following the
[restore contract](RESTORE_CONTRACT.en.md); then publish and update the checkout
before the next scheduled backup. If there is no window to finish both steps,
postpone the publication.

The canvas visually separates inputs, decisions, effects and replay. The
helper's text answer is only normalized by a small adapter; distinct `switch`
nodes show success, failure, deferral, daily/manual origin and the `test_mode`
gates. The five-minute retry and the boundaries of the worker, the two
notifications and the daily updates stay visible and unique.

The container does not get the checkout, SSH credentials, `sudo` or the Docker
socket. The flow only calls `/opt/request-host-git-backup.sh`, which creates a
request in `homeassistant/.git-backup-trigger/`, mounted in the container at
`/run/git-backup-trigger`. A minimal host worker checks that folder every minute
and runs `scripts/git-backup.sh` with lowered priority.

The idempotent installer migrates the `crontab`:

```bash
scripts/install-git-backup-nodered-bridge.sh
```

It removes entries that run `scripts/git-backup.sh` directly and keeps a managed
block only for the bridge. When the scheduled backup ends successfully, a named
link triggers the separate `atualizacoes_diarias` tab. A manual backup does not
trigger updates. If the container digests change, the update worker calls a new
backup at the end to record the reconciled Compose.

The GitHub SSH transport keeps the connection during the pre-push tests with
`ServerAliveInterval=30` and `ServerAliveCountMax=10`. Strict host key checking
stays mandatory; keepalive does not repeat the push nor replace validation or
the reconciliation of an uncertain result.

## Operation and diagnostics

- The **Executar backup agora** (run backup now) button in the tab allows a
  manual request.
- A definitive failure or a timeout without a recoverable request sends a push
  to `resident_primary`, through the logical binding `mobile_primary`, and
  creates or updates the persistent notice `git_backup_failure` in the Home
  Assistant notifications tab. The persistent notice, the acceptance of the
  mobile service call and the display on the iPhone are distinct stages: the
  first two do not prove the last. If the notice does not appear, look for
  acceptance receipts in the private history without disclosing their text; a
  missing receipt also needs investigation. Check the app's permissions/channels
  on the phone itself before blaming the flow. If the safe validation lacks
  resources, the bridge publishes `deferred`, keeps the same request on the host
  and the flow goes back to watching the retry after five minutes, without a
  false alert. The `TESTE` controls exercise the request to the worker,
  success, failure, deferral and an invalid answer. All of them go through the
  canonical gates and end with `simulated: true` and `dispatched: false`, with
  no worker, Git push, updates or notification.
- `.git-backup.log` records the script's result on the host.
- `.git-backup-request.cron.log` records failures of the bridge worker.
- Fetch or push failures get a sanitized reason (`network_unavailable`,
  `authentication_or_access`, `remote_diverged`, `validation_failed` or
  `remote_operation_failed`). The bridge includes that reason in the result
  delivered to Node-RED and in the notifications, without persisting the raw
  Git output.
- The tab does not publish or change Home Assistant state entities; it only
  creates the persistent failure notice described above.
- The **Revisão documental semanal** (weekly documentation review) sensors and
  cards still belong only to
  `homeassistant/packages/weekly_documentation_review.yaml` and to the status
  of `scripts/weekly-docs-review.mjs`.

Git covers only the public versionable files. It does not replace the private,
encrypted backup of the state of Home Assistant, Node-RED, Zigbee, MQTT, Matter
or the credentials.

On the Raspberry Pi the backup retains local commits and defers publication
with `validation_busy` and exit 75. The hook also blocks before inspecting the
worktree. Full validation and publication require an isolated runner.

### Encrypted copy while publication is deferred

The bridge records the first request ID it observes in the 01:00 local minute.
Manual requests and retries use the same command, so their origin cannot be
distinguished within that minute. Until 01:20 local time the Git worker can
admit one standalone `run-daily-host-update.sh offsite-backup` for that ID
after a fresh, explicit validation deferral. It takes the daily and offsite
locks and checks for existing work before recording the intent. The normal
stage retains its own result. A late request after admission is held.

Inspect `.local-state/offsite-backup-evidence/git-deferred-YYYY-MM-DD/`.
Match the intent, detail and result against the runtime receipt
`offsite-backup-last-success` in the private `.daily-update-trigger` directory
under `homeassistant`. If the
result is absent or uncertain, reconcile the same operation without retrying.
The copy covers private state and records the Git revision as metadata.
Keep unpublished Git objects and local protection files separately.
Repository dependency installation requires both a successful Git receipt
and a subsequent verified normal offsite receipt from the same local day.

The daily updates (DietPi, then Home Assistant Core, then containers) only start
after a verified Git backup and a verified external backup. An image update
rewrites the pin in `docker-compose.yml` and records the change with the backup
itself. If a memory note cites that file as evidence, the push validation
refuses (`evidence_changed`) and the update fails. That is what happened to Core
on 14/11 and to the containers on 09/11. That is why the memory check refuses
`docker-compose.yml` and `compose.modules.yml` as evidence.

If `pre-push` finds the canonical validation busy or resources below the safe
limit, the local commit stays pending and the worker resumes the same request in
the following minutes. A run without new changes also publishes local commits
still ahead of the remote; this avoids losing a postponed push and then blocking
the backup when `origin/main` moves ahead.

## Published Home Assistant release awaiting activation

A Home Assistant script under `/config` may run as soon as its worktree file
changes. Its YAML and templates may still be loaded from the previous
revision. When a release has already reached the remote and activation
requires separate authorization, reconcile the Git history while keeping the
exact previous runtime bytes in place. Use the residential maintenance lock
and preserve concurrent changes.

The ignored file `.git/backup-release-hold` has the previous
and published full commit SHAs on its first line, separated by a space,
followed by the exact paths, one per line. It is scoped to tracked files under
`homeassistant/packages/`, `homeassistant/custom_templates/` and
`homeassistant/tools/`. Before staging, the worker verifies that both revisions
are in the published history, that the published blobs still match `HEAD`
and that the worktree files match either revision. It excludes only files
whose bytes still match the previous revision. The Git history already
contains those bytes and the private backup captures the live files.
Drift stops the backup with `backup_release_hold_drift`. After an authorized
activation, verify the runtime and remove the local file under the same lock.

## Three results on the System panel

The `painel-sistema` panel shows three separate results: the Git copy, the
external copy and the tested restore. The **Saúde** (health) tab, section
"Backups e restauração", shows the state and freshness. The **Rede e backups**
(network and backups) tab shows one line per copy with the color of the last
attempt (green completed and recent, amber late or not completed, red failed),
its time from the date sensors `sensor.backup_{git,offsite,restore}_last_attempt`
and the reason when it did not complete. The last confirmed copy only appears
when the last attempt did not confirm. The read-only producer is
`homeassistant/tools/backup_results_status.py` (sensors
`sensor.backup_result_git`, `sensor.backup_result_offsite` and
`sensor.backup_result_restore`, package
`homeassistant/packages/backup_results.yaml`).

- It reads the producers' results and the durable receipts of the last verified
  external copy and of the last restore test. A later failure keeps the time of
  the already confirmed copy.
- A verified separate copy counts as a new attempt only if its capture started
  after the recorded stage ended. The producer checks the capture time, bundle
  digest, component count and protected remote receipt. This does not change
  the original worker result or grant permission to install updates.
- During an authorized maintenance window, the operator can pass
  `--test-files` to `offsite-backup.mjs daily-cycle` under the daily and
  offsite worker locks and the resource wrapper. This **starts a new backup**.
  It requests a file test on the same bundle after remote verification,
  retains the memory guard and skips Docker image retirement. Compare the
  copy and test hashes with `node scripts/offsite-backup.mjs restore-status`.
  A file test does not start services or verify the Recorder.
- If Docker cannot return the Zigbee2MQTT startup line, the readiness probe
  checks bounded portions of the log held open by the current bridge process.
  The log must have been created after container start. MQTT must also report
  the bridge online. An explicit stop signal still blocks readiness.
- `confirmed` requires `status=success`; for the external copy it also requires
  `remote_verified=true`. A success without that proof shows as `unconfirmed`.
- Freshness is classified by the producer; the panel only formats it. Git and
  the external copy stay `fresh` for up to 26 hours; the restore test, for up to
  32 days.
- The restore result uses the receipt of a `restore-test` to an isolated
  destination. Without a receipt, it stays `unknown` (`no_restore_evidence`).
  The external copy's nightly cycle runs that test on its own every 28 days,
  after the remote verification, over the bundle it has just captured. The
  restore goes to a canary destination in the cycle's temporary directory and is
  deleted right after. With less than 3 GiB of memory available, the test waits
  for the next night, because `/tmp` lives in RAM. A failure becomes the test's
  own receipt and does not bring down the backup; the test runs again the next
  night.
- Age and the read instant stay out of the attributes so the recorder only
  stores transitions.
