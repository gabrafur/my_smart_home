# Continuity, cadence and passive observation

[Português (primary)](continuity.md) · [English](continuity.en.md)

Thematic reference of implementation and historical acceptances. Dates identify
evidence; they are not a current authorization nor proof of current coverage.
Check the [operational index](../README.md) and the real capabilities before
acting.

## Sixth fixed continuity capture

The acceptance schedule adds a single read-only capture at 20 UTC on
26/10/2026, without changing the collector, its instrumentation or the
criteria. The five earlier receipts stay immutable. `window-2000.json` is also
immutable: a collection failure keeps `unknown` and does not cause a repetition
or a fallback to an old success. The observed time is still that of the real
collection, including a possible late catch-up. No authority was renewed.

The audit of the previous window separated the correlated costs of the runs
from the time coverage. CPU/RSS present for every observed run does not remove
a gap longer than 60 seconds between starts. Snapshot cadence, sample
partiality, cost, latencies and the PC switched off remain separate
acceptances. The result of the new capture must be checked through the real
MCP; the schedule does not prove that the window passed.


## Recovering the basic snapshot after boot

A real `service_health` query returned `snapshot_unavailable`: the shared
snapshot was missing, with the timer active in `elapsed`, with no last trigger
and no next run. The effective configuration held only the relative 55-second
recurrence. Resetting the list in the override had removed the base unit's boot
trigger. This evidence proves the mechanism of the observed failure, without
dating the start of the historical gap.

The [canonical override](../../../scripts/raspberry-mcp/collector-cadence/60-sampling.conf)
puts the initial trigger back after the reset. A native MCP task applied the
single extra line, keeping the existing interval, accuracy, delay, producer,
authentication and limits. Only the timer was stopped and reactivated; the
collector published through its natural activations. No snapshot was
fabricated and no residential service was restarted. The `TimersMonotonic`
property may appear several times: keep every value when reading the output.

The [sanitized acceptance](../../../scripts/raspberry-mcp/basic-snapshot-cadence.acceptance.json)
records distinct natural snapshots and successful real queries to the five
diagnostics. Health, versions and disk share this snapshot; the current backup
and log routes use separate sources. Do not attribute to the last two an
earlier failure that was not queried.

The [apply/rollback procedure](../../../scripts/raspberry-mcp/collector-cadence/README.md)
keeps the previous override and the history. The old configuration is kept for
a rollback, which was not run in this acceptance. Coverage is short: it does not
prove a host reboot, 24 hours or a natural run by the assistant.

## Passive counting of events and samples

`maintenance_capabilities.evidence.data.host_observation.passive_timing` exposes
the canonical result of the [measurement group in Node-RED](../../../nodered/tools/HOST_OBSERVER.en.md#passive-measurement-and-coverage-window).
It counts events and healthy samples, besides incidents; producer sequences let
missing records be declared without turning absence into zero latency. The
projection keeps limits, conservative maximums, unknowns, epochs and earlier
counters, with up to 25 internal hourly anchors for the window. The field
`invalid_reason_history` keeps canonical reasons after recovery, with closed
counts and up to 16 recent observations. Old counts without a reason stay
unattributed. The migration and resuming after a rollback do not restart the
window or infer causes retroactively. The projection rejects inconsistent
history or private fields; it does not declare 24 h coverage from that history.
The [invalid-reason acceptance](../../../scripts/raspberry-mcp/passive-invalid-reasons.acceptance.json)
records the native replay and the migration observed without restarting the
epoch.

The [sanitized acceptance](../../../scripts/raspberry-mcp/passive-host-timing.acceptance.json)
records apply, rollback and reapply in three serial MCP tasks. Each phase
confirmed seven native steps of dry-run, dedupe, cleanup and session revocation.
Only the passive observer restarted; the start times of the seven services and
the residential policies were preserved. The hash of the projection source
changed in the existing policy, without widening access, dependencies or
validity.

The later real call proved systemd and resource counters in the short window.
The rollback stopped the measurement; the reapply opened another epoch and kept
earlier counters. Initial status queries had transient failures, kept in the
receipts, without repeating the effect and without a presumed RCA. The
measurement replay uses a separate synthetic clock; conflicts in the
notification receipts stay explicit. It does not prove a natural 24 h, Docker
latency without occurrences, HA/MQTT sources, push arrival, execution by the
authorized MCP client or restore.

For another server, follow the [compatible update/rollback order](../../../scripts/host-observation/README.md#testes-e-aceite),
review paths and allowlists and prepare new hashes/IDs and local authorization.
Do not copy this host's seals, private policies, consumed operation or validity.
The builtin `perf_hooks` reuses the existing Function configuration; it needs no
npm install or security change. The reader stays closed on the protected report
and only adds reading the public boot identifier to check the host's own clock.

## Cadence margin and later observational capture

The [procmon timer](../../../scripts/raspberry-mcp/runtime-source/procmon-observability/raspberry-procmon.timer)
uses a nominal target of 50 s after a violation measured with the previous 55 s
target; acceptance stays at 60 s. Code, envelope and history were preserved. An
MCP task changed only the timer parameter, with hash verification, an
immutable intent and the start of the seven services preserved. Later natural
samples passed the short test; the cause of the earlier delay is still unknown.
The new margin does not erase the failure or prove 24 h by configuration.

Another MCP task added 28/10/2026 at 10:00 UTC to the read-only capture job. It
keeps 27/10 at 23:00 UTC as the next activation and every earlier date and
receipt. It updated only the fixed date, the matching selection and existing
source/dependency hashes, with a reload and no restarts. No capture was brought
forward; the administrative validity stays the same. The future observational
run uses the existing scope and does not admit repairs after the administrative
authorization expires.

The [runbook and retention limits](../../../scripts/raspberry-mcp/procmon-observability/README.md#margem-do-timer-e-janela-posterior)
and the [sanitized acceptance](../../../scripts/raspberry-mcp/procmon-cadence-headroom.acceptance.json)
distinguish active configuration, short window and future capture. Another
server requires reviewing the period, retention capacity, dates and local
authorization; this host's consumed seals and operations are not transferable.
