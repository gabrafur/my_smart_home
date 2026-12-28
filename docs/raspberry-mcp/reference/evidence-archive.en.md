# Node-RED record archive

[Português (Brasil)](evidence-archive.md) | **English**

`evidence_archive.py` takes out of the Node-RED administrator's active records
what can no longer change a decision. The administrator refuses new work at 2,048
session files or 1,024 connection proofs. Operations have no ceiling, but need
10 GiB of free disk. The program only
moves: it never deletes or changes a record. Moving frees the active quota.

| Record | Leaves when | Always stays |
|---|---|---|
| Operations | it has held only `plan.json` for more than 24 hours | any inspected operation or one with attestations, attempts, validation, application or uncertainty |
| Sessions | its closing was confirmed more than 7 days ago | a session without confirmation or cited by another record |
| Connection proofs | no active record cites it and it is older than 24 hours | a proof cited by an active session, operation or recovery |

The destination is `/var/lib/raspberry-nodered-admin-archive`, owned by root with
mode `0700`. The program takes the administrator's five locks without waiting and
releases them after every two seconds of work. If one is busy, it tries again a
few seconds later, up to 30 times per run. An unexpected name or
file stops everything before any move.

Commands, as root: `check` shows what would leave, `archive` moves and
`restore KIND ID` puts a record back (`operations`, `sessions` or `peer`).
Disable the timer before `restore`, or the record leaves again. An id used again
keeps both records. To the administrator, an archived operation becomes
`operation_missing`.

The `raspberry-nodered-evidence.timer` runs at 4:20 and 12:20 in Brasília, with
CPU, memory and task limits. Installation follows the
[deployment policy](../../../AGENTS.md). To revert, disable the timer and put the
records back with `restore`.
