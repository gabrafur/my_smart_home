# Collector recovery and incident log

[Português (primary)](collector-recovery.md) · [English](collector-recovery.en.md)

Eva's first authorized and verifiable maintenance procedure (05/12/2026). It
recovers only the read-only collectors that feed Eva and
`household_status_read`, and records each failure in an incident log. The code
lives in `scripts/raspberry-mcp/collector-recovery/`.

## Fixed catalog

| Collector | Evidence (producer time) | Stale after | Unit |
| --- | --- | --- | --- |
| `mcp_snapshot` | `/run/raspberry-mcp/snapshot.json` | 5 min | `raspberry-mcp-collect.service` |
| `router` | `.router-status/snapshot.json` | 15 min | `raspberry-router-collect.service` |
| `throttling` | `.throttling-status/status.json` | 5 min | `raspberry-throttling-collect.service` |
| `mqtt_probe` | `/run/raspberry-mqtt-probe/result.json` | 10 min | `raspberry-mqtt-probe.service` |
| `external_heartbeat` | `/var/lib/private/raspberry-host-heartbeat/status.json` | 5 min | `raspberry-host-heartbeat.service` (observed only) |

The broker reads only the time (and, for the heartbeat, the state of the last
sample) and refuses symbolic links. The external heartbeat sends a ping with no
body and no household data; a sample the provider does not accept stays
`failing`. This tool never recovers it.

## The `collector_recovery` tool

- `step=status`: evidence of each collector, unit state, active timer, open and
  closed incidents and recorded operations.
- `step=plan` (`collector`): checks stale evidence, an open incident, a stopped
  unit, an active timer, available memory above 1 GiB, one attempt per incident,
  three per collector and six in total in 24 h, with 30 min between attempts.
  Returns a preview and an `operation_id` valid for 15 min.
- `step=apply` (`operation_id`): checks everything again, writes the intent
  (`dispatching`) before the effect, runs `reset-failed` if the unit failed,
  runs `systemctl start --no-block` on the collector's own oneshot unit (as the
  timer would) and waits up to 25 s for new evidence.
- `step=reconcile` (`operation_id`): only observes. An operation without a
  recorded outcome becomes `outcome_unknown` and blocks a new attempt until new
  evidence appears.

There is no automatic retry, other unit, timer change, device or shell. A
collector still stale after the operation is `not_recovered`, and the incident
asks for the owner.

## Incident log

`raspberry-collector-incidents.timer` runs the observation every 5 min. Each
collector has at most one open incident; repeated detections only increment
`detections`, so there is no duplicate alert. Closing records the cause of the
recovery: `evidence_fresh_after_recovery_operation`,
`evidence_fresh_attribution_unknown` (uncertain operation) or
`evidence_fresh_by_natural_run`. Incidents and blocked operations appear in the
`collectors` component of the household state.

## Isolation

Socket `/run/raspberry-mcp/collector-recovery.sock` (root:raspberry-mcp 0660, one
process per connection, up to 60 s). The service runs as root with only
`CAP_DAC_READ_SEARCH`, `ProtectSystem=strict`, writes only to
`/var/lib/raspberry-collector-recovery` and only Unix sockets.

## Installation and evidence

The operator `collector-recovery/install.py` (prepare, apply, verify, rollback)
creates new files only if absent and swaps the route by compare-and-swap. The
verification read the five collectors fresh and confirmed that a plan over a
fresh collector is refused without effect. The `apply` path is proven by the
isolated tests (`test_broker.py`: duplicate incident, uncertain operation,
pending post-test, limits and reader). Until the first real failure, there is no
production recovery to cite.
