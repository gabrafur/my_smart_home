# Raspberry: projects and services — evidence, contract 1.1.0

[Português (primary)](evidence-stage2.md) · [English](evidence-stage2.en.md)

> Historical reference of the stage or candidate described. The current catalog
> and admission must be checked in the [operational index](../README.en.md).

## Installed delivery

The 16 tools and the four pre-existing operations were kept. This update enables no new write operations and does not change groups, device access, network, credentials, the editable catalog or broker permissions. The already validated task limit stays at 32.

`backup_results` now queries the results of the Git and offsite producers, keeping `data.git` and `data.offsite`. It adds a sanitized reason, exit code, original times, age, request/processing state, a correlatable ID derived from the request, observation of the locks and the last verifiable Git success in the limited stretch of the log. Freshness follows the producer's cadence (`freshness.policy=producer_cadence_v1`). The daily Git and offsite results stay valid for 26 h, including tolerance. The isolated restore test has a 32-day window, comprising 28 days between tests and four days of tolerance (`freshness.basis=restore_cycle_plus_tolerance`). Sources without a known cadence keep the generic 1 h window. The next retry stays unknown when the current schedule was not proven; the worker's comment about running every minute is not treated as proof of the schedule.

The Git result showed `deferred`, `reason: maintenance_busy`, code 75. There is a request in processing with mtime 19/10/2026 at 12:56:02 UTC. The last success found in the limited log was on 19/10/2026 at 12:16:03 UTC, of type `no_changes`. That evidence does not mean a proven restore nor a new data upload.

The old offsite `unknown` was fixed in the earlier collector, which did not query the offsite result. The producer holds `failed`, code 1, ended on 15/10/2026 at 04:08:13 UTC. It is an old record, not a freshly run failure. The specific reason for the run is not reported in an approved field. There is no evidence of integrity, remote copy or restore in that source; the fields stay null with an explanation. No private manifest, credential or backup file was opened.

`log_summary` keeps host/service mandatory and adds the optional arguments `window_minutes` (15, 60 or 240), `window_end`, `offset` and `expected_digest`. Up to 1,000 lines/256 KiB per service, five groups per page. On the following pages, reuse the window end and the previous digest; if the source changes, the call refuses continuity instead of combining inconsistent pages. Timestamps, category, approved component, first/last occurrence and count come with the representative excerpts. Since 02/12/2026 there are fixed templates for the vehicle's recurring messages (future timestamp corrected, update recheck exhausted) and Node-RED's (memory recovered by the guardian, out-of-order read discarded, legacy deadline removed, pending arrival cancelled), with neither the vehicle model nor values.

The messages are projections in approved formats, not raw logs with a generic attempt to remove passwords. Observed examples: `Error fetching [alvo omitido]: Invalid response; Timeout`, `Unexpected exception`, `KeyError: [chave omitida]`. Private values, exception keys, paths, URLs, names, calendars and identifiers are not copied. Unrecognized messages are counted as omitted, with time and explicit coverage. This limits investigation; widening a pattern must require a review and a privacy test.

`host_diagnostics` now explains the throttling error as the device being unavailable to the unprivileged broker with PrivateDevices. `/dev/vcio_gencmd` was observed with root:root and mode 0600; there was no privilege escalation.

The frontend adds `observed_at`, `age_seconds`, `source`, `collection_error` and `coverage` to successful structured answers. Individual results keep their own origin and age; the answer time does not replace the producer's time. Collection errors in child evidence stay explicit. The old operations got no additional deployment guarantee from receiving this envelope.

## Files and validation

Additive code in `/mnt/data/docker/scripts/raspberry-mcp/`: `maintenance_evidence.py`, `evidence-broker.py`, `evidence-server.mjs`, `install-evidence.py` and their tests. Entries installed through `90-evidence.conf` overrides; the earlier versions were kept. Installer with pinned hashes, refusal of divergences, a read-only probe and rollback of its own files on failure.

29 tests: 21 of evidence, five of installer preflight and three of protocol. They cover synthetic private data, unapproved messages, missing results, old timestamps, requests, verifiable success, pagination and rotation, timeout with process termination, output limits and preservation of the existing names/arguments. Tests on WSL and on the Raspberry with protected sequential execution. They run no real backup, update, automation or notification.

The existing plugin was updated through the authenticated interface. The authorized MCP client confirmed the minimum criterion with real calls in this dot conversation, without repeating the already approved Docker collection:

- Backups observed at `2026-10-19T13:51:30 [063719 microseconds]+00:00`: Git deferred by maintenance_busy; old offsite failed, with the origin of the earlier unknown made explicit.
- Logs: three pages (offsets 0, 5 and 10), with the same window `12:51:31 [610127 microseconds]–13:51:31 [610127 microseconds] UTC` and digest. Last page without continuation, 12 groups, 493 sampled lines, no truncation.
- Recognized excerpts: one IPP timeout; seven WebSocket Unexpected exception; seven KeyError; eight custom integration warnings; two Recorder incomplete shutdown records; one invalid enum value. Distinct groups were not treated as automatically correlated incidents.
- Six groups stay with omitted text for lack of an approved pattern; their existence, recurrence and times stay visible.
- Throttling observed at `2026-10-19T13:51:34 [579846 microseconds]+00:00`, unknown with the specific cause of unavailability to the isolated broker.
- No HTTP 409 happened in these calls of the authorized MCP client; that does not close the session investigation.

The authorized MCP client confirmed it received the reason for the deferral, the origin of the old unknown and sanitized error messages. It also pointed out that the maintenance responsible for the historical lock and the specific cause of the old offsite failure are still missing; no operational fix was applied based on inference.

## Sessions and HTTP 409

The official documentation attributes `mcp_initialization_required` to a stdio call that arrives before initialization and the corresponding notification. The guard rejects before forwarding to the server; recovery belongs to the client. The optional shim was not enabled without evidence that the caller omits the notification. Reference: [official tunnel-client configuration](https://github.com/openai/tunnel-client/blob/master/docs/configuration.md).

In this round, a first concurrent pair showed an error in `disk_space`, without a classification captured in the trial summary. It cannot be attributed to HTTP 409. A sequential call and a second concurrent pair answered normally. That does not close the investigation. Session expiry and an instrumented reproduction of the guard stay pending; no successful repetition was presented as a fix.

## Gaps that remain

- Exact operational cause of the lock being held at the moment of the deferral: the later observation of a free lock does not contradict the earlier event and does not identify its historical holder.
- Reason for the old offsite failure and history of successes/restore not present in the allowed sources.
- Full inventory of schedules and next runs, persisted trends and detailed update state.
- Catalog of maintenance sources, isolated per-component validations, functional readiness and new deployment/reload/backup maintenance tools.
- Persisted audit and full reconciliation of actions whose result is unknown.

None of these gaps automatically authorizes new access or actions. Source editing, approved syntax, administrative application and verified behavior stay distinct states.

The values in brackets are the fraction of a second in microseconds of the times right before them. All the original digits were kept; they are not coordinates.


## External backup receipts

In `backup_results.data.offsite`, the most recent result keeps the worker's
reason and may include `failed_stage` and `error_class`. Both are closed codes,
with null fields in receipts that did not publish them yet. The failure still
blocks the daily flow even if it happens after the remote proof.

`last_success` proves a consistent capture and a protected receipt of the exact
job on the remote agent. A later attempt without new proof keeps that record.
If the remote proof arrived before a failure in retention, the last result may
show a failure while `last_success` shows the new copy. Every piece of evidence
carries time, source and freshness limit. The external agent may report the
copy time with a time zone offset. The broker converts that time to UTC before
comparing it with the end of the job.

`restoration` reports the last test run to an isolated destination. A
missing receipt leaves the verification unknown. A successful structural test
covers files and components of the tested bundle, with scope
`isolated_file_restore_test`. The historical result remains visible when
the receipt exceeds 32 days. Coverage of the latest backup depends on the
digests in `restore_linkage`. Testing the services requires its own evidence.

When handling a backup notice, use the event's full object and revision to find
the linked send with `codex_task_find_incident`. Check the exact turn and its
hash with `codex_task_status`. Query `backup_results` again and require
producer evidence for the acceptance condition: a recent protected copy for
backup recovery and an explicit receipt for restore. The task's terminal
receipt records the executor's answer. A time, the notice title or a Git
success alone prove neither the link nor the recovery of the external backup.
