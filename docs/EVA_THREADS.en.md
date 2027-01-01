# Eva's and the owner's threads

[Português (primary)](EVA_THREADS.md) · [English](EVA_THREADS.en.md)

Eva is the owner's assistant that operates the Raspberry through the MCP. It is
used through ChatGPT Dots and Claude Duet. Provider preference and fallback
follow the [Eva rules](../.codex/instructions/eva-threads.md).
This document defines where the threads it creates live, how they keep access to
the project memory and how long each thread is kept.

Before starting proactive work, check the common source metadata.
Require an existing bound task or an exclusive reservation for the incident
and revision shared by Dots and Duet. Only the reservation holder may
create the task, once. On another holder, conflict, uncertainty or missing
guarantee, stop and reconcile using the original receipt. Before calling
any status or result tool, even after a timeout, verify the request binding
to the originating chat or incident. The lookup can return a summary.
Without that proof, do not call it.

## Where Codex threads live

The isolated account has two separate checkouts. Raspberry - Eva uses
`~/projetos/eva` and Raspberry - Codex uses `~/projetos/docker`. Each checkout
provides its own project instructions. The production directory and the
former shared project are outside the task scope.

Check the registered project ID, its single root, the working directory and
origin evidence before any action. A duplicate name, mixed installations
or a mismatch requires review. Never map legacy broker records by count.
A local project association alone does not grant communication.

On the Codex route, check task metadata first. Before continuing or reading
content, verify the originating chat receipt or authorized operational
incident and revision. Continue through codex_task_send only when
admitted and ready. Create once through codex_task_create only when absence
is confirmed. Stop on revocation or incomplete metadata. For
`notLoaded`, require the MCP to confirm the registered resume path with
fresh admission. A workspace thread ID cannot substitute for the task ID. Reconcile
uncertain delivery before any retry. See [the host instructions](raspberry-mcp/prompts/eva-threads.en.md).

## Historical shared setup (retired, do not apply)

Codex has two projects with the same root, `/mnt/data/docker`:

| Project | Content |
| --- | --- |
| Raspberry — Eva | Threads created by Eva |
| Raspberry — Geral | The owner's threads |

Because the root is the same, the folder does not say whose thread it is. The
project recorded at creation decides. The split is made by the **recorded
origin**:

1. **Owner's classification** (private file): overrides everything.
2. **Broker record**: the thread was created by `codex_task_create`, which
   already binds the Eva project and only accepts that project.
3. **Origin mark**: the first line of the first message is
   `[origem: eva | host: <ia> | motivo: <curto>]`.

Without any of these proofs, the thread belongs to the owner. In practice,
Eva's threads are the broker's `raspberry-task-…` threads; every other thread is
the owner's (owner's rule, 17/12/2026). Weaker hints (ChatGPT remote client,
`raspberry_*` clients, "Eva" in the title) do not count.

### How Codex Desktop groups remote threads

Desktop keeps the local list of remote projects (`remote-projects`) and the
explicit assignments (`thread-project-assignments`). A thread without an
assignment appears in the project whose `remotePath` matches the folder
recorded by the app-server.

With both projects pointing to `/mnt/data/docker`, a new thread without an
assignment showed up in both. To split the listing in Desktop, keep
**Raspberry — Eva** at `/mnt/data/docker` and set **Raspberry — Geral** to
`/mnt/data/docker/.`. Desktop tells the two paths apart in the listing. The
app-server records the canonical folder `/mnt/data/docker` for both, and a
thread started from inside Geral in Desktop gets an explicit assignment.

After reopening Desktop, check that the old assignments persist, that a thread
created by Eva appears in **Raspberry — Eva** after the first turn and that one
created by Desktop inside **Raspberry — Geral** appears in Geral. Keep the local
backup of the app state before adjusting the projects.

A thread opened from the phone without an explicit assignment appears in
**Raspberry — Eva** by folder match. Move it to **Raspberry — Geral** in Desktop
to record the assignment.

The folder only decides for threads without an assignment. So the listing does
not depend on it, every active Raspberry thread should have an explicit
assignment in Desktop that matches the project recorded on the server: Eva's
in **Raspberry — Eva**, the owner's and those still under review in
**Raspberry — Geral**. On 17/12/2026 the 27 active threads without an
assignment got the matching one, with the app closed and a backup of the local
state taken first.

### Historical rule for the retired Codex route

- Create threads only through the Raspberry MCP's `codex_task_create`. Do not
  open tasks through the native Codex of the app hosting it.
- If another path is unavoidable, start the first message with the origin mark
  above.
- The text ready to paste into the host AI's instructions is in
  [prompts/eva-threads.en.md](raspberry-mcp/prompts/eva-threads.en.md).

### Memory: why there is no subfolder

Every thread, Eva's or the owner's, runs in `/mnt/data/docker`. That way it
inherits `AGENTS.md`, `CLAUDE.md`, the versioned memory in `.codex/memories/`
and the private backlog, exactly like the owner's threads. A subfolder of its
own for Eva was evaluated and discarded: Claude Code's automatic memory is kept
per working directory, so Eva would lose that memory, and the broker's approved
policy pins the directory `/mnt/data/docker`.

## Organizer

For isolated projects, classification uses the owner's explicit record,
the origin marker or a broker-generated name with the expected source.
The organizer ignores legacy broker IDs. Conflicting bindings go to review
without a move or retention action. Before archiving or deleting, it checks
the live thread ID, project, path, persistence and status again. The legacy
move procedure below applies only to shared installations.

`scripts/eva-threads.py` reads the Codex state and the broker record in
read-only mode and acts through the Codex app-server:

| Command | Effect |
| --- | --- |
| `report` | Classification, misplaced threads and retention plan |
| `review` | Threads that need the owner's classification |
| `classify <id> eva\|user` | Records the owner's classification |
| `reconcile --apply` | Moves to the Eva project only threads with a proof of origin, and out of it the threads the owner classified as theirs |
| `retention --apply` | Archives and deletes according to the policy (without `--apply`, only simulates) |
| `approve-deletions` | Approves deleting the owner's threads proposed today |
| `maintain` | Reconciliation, retention, report and notices. No automatic owner approval |

Codex exposes no public method to change a thread's project. `reconcile --apply`
writes the project in the Codex state database with a comparison of the previous
value, after saving a backup of the old value. The conversation files do not
move.

Archiving and deleting go through the app-server (`thread/archive`,
`thread/delete`), which removes the conversation file and the history together.
A thread active at the moment is skipped. At most 40 actions per run; the rest
waits for the next day. After deleting, `PRAGMA incremental_vacuum` returns the
space of the Codex databases, which use incremental auto-vacuum (no full
`VACUUM` and no long lock of the app-server).

The private state lives in `.local-secrets/eva-threads/` (mode 700): the
owner's classification, deletion approvals, change backups, last report and
plan, trash and a record of each Eva thread, kept even after the thread is gone.

Cron installation: `scripts/install-eva-threads-cron.sh`.

## Retention policy

The deadlines are in `scripts/eva-threads.policy.json` (`retention_mode: apply`).

| Kind | Archive | Delete |
| --- | --- | --- |
| Eva | Never | 90 days without activity, after distilling |
| Subagents | No | 30 days without activity, with the parent also inactive for 30 days |
| Owner | 30 days without activity | Only with approval; at 180 days it becomes a proposal |

- **Eva is never archived.** Test on 29/11/2026: the app-server refuses to resume
  an archived thread ("unarchive it first"), and the sealed broker continues
  Eva's tasks by resuming the thread. Archiving frees no disk (it only moves the
  file); deleting does. The policy refuses an archive deadline for Eva.
- **Distill** before deleting: the private record keeps title, project, dates,
  the start of the request and the agent's last answer. Durable facts go to the
  versioned memory when the task ends (`scripts/memory-candidate.mjs`), as in
  any thread. A deleted conversation does not take what Eva learned with it.
- **Trash**: the conversation file stays 14 days in
  `.local-secrets/eva-threads/trash/` before being discarded.
- **Protections**: pinned threads, threads cited in the private backlog, still
  unclassified or active at the moment are never touched.
- **Disk pressure**: with less than 15% free, the archive deadlines (owner) and
  the subagent delete deadlines are halved.
- **Proposals to the owner**: when there are threads of yours proposed for
  deletion, Eva gets a private notice to ask you. If you approve,
  `approve-deletions`; the notice goes away when there are no more proposals.

## Notice to Eva

`maintain` publishes the thread rule on the MCP's private notice queue
(`eva_private_thread_rules`), which reaches clients authorized to read that queue, and withdraws it
after 7 days. A changed rule replaces the prior notice once and starts a new seven-day window. For the
rule to also apply in the host AI's fixed instructions, use the text from
[prompts/eva-threads.en.md](raspberry-mcp/prompts/eva-threads.en.md).

## Claude Code

The Codex broker does not create Claude Code sessions. A diagnostic-only
Duet connector cannot start them either. Duet requires the four task tools,
a new grant and an authorized personal worker in WSL. If tools or the worker are missing,
close the route and evaluate conversation fallback under the Eva rules.
Stop on missing consent. Before continuing, fetching or returning content,
match the chat receipt or authorized incident and revision. Without a chat,
use the private incident log and private notice queue. The Raspberry
report only inventories Claude sessions on that host.

Claude Code deletes old transcripts on its own
(`cleanupPeriodDays`, default 30 days). To follow the rule of never deleting the
owner's conversations automatically, the user settings on the host set
`cleanupPeriodDays: 3650`.
