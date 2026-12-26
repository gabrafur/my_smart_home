# Incident chain: event, task, completion and verification

[Português (primary)](incident-chain.md) · [English](incident-chain.en.md)

`incident_chain_read` links, by the same ID, the Home Assistant notice that
started a request, the task sent because of it, how it ended and whether the
notice went away afterwards. Eva asked for it: `events_status` confirms the
webhook was received and `codex_task_status` shows the task, but the loop was
not closed.

## What the read joins

| Part | Source (read-only) |
| --- | --- |
| Event | MCP event log: `ha_notification` with `object_id`, `revision`, phase (`added`, `updated`, `removed`) and time, including the archive of already summarized events |
| Task | task-control database: task, send (`operation_id`) and audit |
| Completion | Final state of the send and the answer released by the broker filter (`state`, `summary`, `next_step`) |
| Verification | `removed` event of the same notice after completion |

The incident ID is the 64-hex `object_id` (the same as in `ha_notifications` and
`events_status`). The task link comes, in this order, from:

1. `authenticated_incident_binding`: the record `incident_binding_v1:<object>:<revision>`
   that the adapter writes before the send.
2. `identity_recipe`: the send has as its ID the 32-character suffix of the
   revision, or the task is named `eva-workspace-<32-character prefix of the object>`
   (`identity_recipe_task_only`).

## Answer report

The Eva thread instructions (`.codex/instructions/eva-threads.md`) ask for the
labels `Causa:`, `Mudou:`, `Evidência:` and `Pendência:` in the `summary`. The
read splits them into `report.cause`, `changed`, `evidence` and `pending`
(`format: labelled`). A text without labels stays available whole
(`format: free_text`). Nothing new leaves the database: the answer is the same
one the task-control filter already released (no link, IP or secret), and
`answer_withheld` still shows when it was withheld.

## Verification

| State | Meaning |
| --- | --- |
| `resolved_after_completion` | The notice was removed after the task ended |
| `resolved_before_completion` | The notice went away before the task ended |
| `still_open` | The last retained event of the notice is `added`/`updated` |
| `no_completion_yet` | No send has ended |
| `no_task_linked` | The notice exists, but no task is linked to it |
| `unknown` | There is no retained event for the notice |

The link proves where the request came from, not the cause. Removing the notice
is not functional proof either: it only shows that the monitored condition no
longer holds. Notices without a task are counted in `unlinked_notifications`,
without inventing a link.

## Arguments and limits

`incident_id` or `operation_id` filter. `window_hours` accepts 24, 72 or 168
(default 72). `offset`/`page_size` go up to 20 chains per page.

With `incident_id`, `lookup.result` answers `found_with_task`,
`found_without_task` or `not_in_window`. The last one covers only the window
read: repeat with 168 hours when `next_step` asks for it.

The read covers the current registry of Eva's tasks, the one of the old
connector and the archive of each, where results move after a day.

The broker runs per connection with a dynamic user and only the
`CAP_DAC_READ_SEARCH` capability to open the event and task databases in `ro` mode.
It has no network or write access and does not read raw thread history.

Code in [`scripts/raspberry-mcp/incident-chain/`](../../../scripts/raspberry-mcp/incident-chain/broker.py)
and Root operator `install.py` (`selftest`, `prepare`, `apply`, `verify`,
`rollback`; it wraps the MCP route by compare-and-swap, without restarting
anything).
