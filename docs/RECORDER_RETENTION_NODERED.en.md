# Recorder retention in Node-RED

[Português (primary)](RECORDER_RETENTION_NODERED.md) · [English](RECORDER_RETENTION_NODERED.en.md)

The `recorder_retention` tab is the canonical source of the policy for
compacting and selectively purging history. The targets stay visible in a
`change` node and the services are still `recorder.purge_entities` and
`recorder.purge`.

## Visual parameters

| Parameter | Default | Limit | Use |
| --- | ---: | ---: | --- |
| Raw retention | 2 days | 1–14, integer | Window kept for compacted entities |
| Compact retention | 30 days | 7–180 and above raw | Global window kept after repack |
| Baseline interval | 6 h | 1–24 | Minimum frequency of reference points |
| Absolute tolerance | 0.5 | 0.1–10 | Minimum absolute numeric change |
| Relative tolerance | 1% | 0.1–10% | Minimum proportional change |
| MAD multiplier | 3 | 1–10 | Robust outlier detection |
| Warm-up | 2 days | 0–14, integer | Period before adaptive compaction applies |
| Minimum space for repack | 256 MiB | 64–4,096 MiB, integer | Avoids compaction without a relevant absolute gain |
| Minimum percentage for repack | 20% | 5–80% | Avoids compaction when free pages are a small fraction of the database |

The validator persists `recorder_retention_policy_v2`. An invalid value does not
replace the last complete policy. The baseline/change/outlier/discard decisions,
the purge plan, the queue, the rate limit of one purge every two minutes and the
five-minute wait before the repack appear separately on the canvas. Once the
queue is empty, the producer publishes the bytes and the percentage of free
SQLite pages; Node-RED only releases the repack when both minimum limits are
reached. Otherwise it ends the cycle as `repack_skipped` without running heavy
I/O.

The automatic cycle starts daily at 08:15, after the Home Assistant native
backup window (04:45–05:45) and its retry margin. This keeps backup, purge and
repack from competing for the Recorder lock.

The statistical calculation of the compact series stays in JavaScript because it
aggregates samples and computes the median/MAD; it receives every parameter from
the policy and calls no services. Production and test share the calculation and
the decisions up to the final gate. The synthetic replay ends at the dry-run
terminal and never calls the Recorder.

The deploy removes no entities and does not erase the existing cycle context.
The migration keeps the state keys and lets an already queued cycle finish under
the previous policy, without starting a purge on restart.
