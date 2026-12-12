# MCP audit and the reason for `operation_unavailable`

[Português (primary)](audit-resilience.md) · [English](audit-resilience.en.md)

On 29/11 Eva read six pages of a dashboard (`project_read`) and the seventh came
back as `observation_unconfirmed`. The seventh call never reached the file
broker: it failed in the frontend, where the only possible code was
`operation_unavailable`. The direct proof was lost because the journal of the
`raspberry-mcp` namespace lived in `/var/log`, which on DietPi is a RAM disk
truncated every hour.

## What changed

| Part | Behavior |
| --- | --- |
| `raspberry-mcp` journal | `Storage=volatile` in `/run/log/journal` (up to 48 MiB, 7 days); it leaves the hourly cleanup, but still disappears on reboot |
| Audit line | The frontend stderr is a non-blocking socket to journald. A write waits up to 1 s when the socket is full and completes partial writes |
| Audit unavailable | A `started` line that cannot be written refuses the call with `audit_sink_unavailable` (no call runs without audit); the other lines are dropped and counted, without dropping the connection |
| Remaining `operation_unavailable` | A connection attempt to the operations socket separates `operation_broker_unreachable` (no connection now) from `operation_broker_refused` (reachable: broker busy with another call or a refusal without a code). The call is not repeated |
| Overlapping call | A failure while another call of the same connection is in the broker (it locks without waiting) becomes `operation_broker_busy`: wait for the other one and call once. Overlap with another connection is not visible here |
| `operation_status` and `change_validate` | With a well-formed `change_id`, no overlap and a reachable broker, the refusal becomes `operation_id_unknown_or_broker_busy`: the record does not exist, expired (1 h) or is unreadable, or another connection held the lock. Check the ID and, if it is right, call once. Encoding this inside the broker would require re-pinning the chain tied to the continuity anchor. Since 03/12/2026 `operation_status` returns this case as a normal answer (`state=not_found_or_busy`, `absence_proven=false`, `effect=none`), without `isError`: ChatGPT replaces any MCP error with an `INVALID_ARGUMENT` without text and Eva could not see the cause. `change_validate` still returns it as an error |
| Client closed first | Since 03/12/2026, when the client closes the connection before the answer, the `EPIPE` (or `ERR_STREAM_DESTROYED`) on stdout becomes the audit line `outcome=peer_closed` and the instance ends with status 0. Before, the sealed `maintenance-entry.mjs` wrote without handling the error and the instance died with status 1 (02/12 23:24 UTC, `raspberry-mcp` journal). Other stdout errors still bring the instance down |

The sealed files `expanded-server.mjs` and `operations.py` do not change: the
new layer lives in `scripts/raspberry-mcp/audit-resilience/availability-route.mjs`
and enters the frontend through `private-content-route.mjs`. New connections use
it; an already open connection keeps the previous code until it reconnects.

Installed by the Root operator `audit-resilience/install.py` (`selftest`,
`prepare`, `apply`, `verify`, `rollback`). `apply` restarts only the journald of
this namespace (`--relinquish-var` does not accept a namespace); journald keeps
the open logs during the restart. `verify` reads every page of `sistema.yaml`
over a new connection and checks the audit lines in the `/run` file.
