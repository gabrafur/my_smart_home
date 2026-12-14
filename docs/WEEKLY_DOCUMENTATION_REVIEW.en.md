# Weekly documentation review

[Português (primary)](REVISAO_DOCUMENTACAO_SEMANAL.md) · [English](WEEKLY_DOCUMENTATION_REVIEW.en.md)

The Node-RED `revisao_documental_semanal` tab is the single owner of the deep
repository review schedule and manual trigger. Its cron runs every Monday at
**05:30 in `America/Sao_Paulo`** (08:30 UTC in the canonical configuration).
The `docs-review-scheduler` Compose worker has no timer of its own: it maintains
the heartbeat/status, consumes Node-RED requests, and runs isolated Codex with
Git credentials kept outside the automation container.

The **Run** button beside the documentation review, under Routines in the Server tab, presses
`input_button.weekly_documentation_review_run`. Node-RED validates the source
and invokes the read-only `scripts/request-weekly-docs-review.sh` helper. That
helper only creates the shared trigger; execution, locking, allowlisting,
validation and commit remain under worker authority; the push belongs to the
host Git backup (see "Host publication").


The review is separated from residential maintenance: Git backup at 01:00,
followed by the host update chain after success; eligible integrations at 03:00;
and documentation review on Mondays at 05:30, after the backup and the 03:00 updates and with the Git tree normally clean (all in `America/Sao_Paulo`). The
agent normally has a three-hour limit, leaving room before the next 01:00 backup.
Scheduling reduces overlap; mutual exclusion comes from `.daily-maintenance.lock`,
shared with updates and Bluelink promotion. Git backup and review retain this
lock through validation and publication. When busy, backup reports
`deferred`/`maintenance_busy` and retains its request; review keeps its trigger
and waits without starting Codex.

## Home Assistant entity

The `homeassistant/packages/weekly_documentation_review.yaml` package creates
the sensor, running binary sensor, and Node-RED-facing `input_button`. The
**Raspberry Pi - System Health** dashboard keeps the same
`sensor.revisao_semanal_da_documentacao`, its key attributes, and **Run review
now** button. It polls every 60 seconds. The worker also writes a one-minute
heartbeat; after three minutes without
an update, the entity changes to `indisponível`.

| Displayed state | Meaning |
| --- | --- |
| `aguardando` | service is active and waiting for `next_run` |
| `executando` | Codex is reviewing the repository |
| `sucesso` | a manual run completed; the continuous service returns to `aguardando` while preserving `last_result` |
| `falha` | the process did not start, failed, or timed out |
| `ignorado` | preflight rejected the branch, synchronization, or authentication |
| `parado` | the worker received a shutdown signal |
| `indisponível` | Home Assistant could not read the status file |

A failed run returns to `aguardando` at once and leaves the failure only in
`last_result`. The `revisao_documental_semanal` tab therefore also reads the
attributes: every run with `last_result: failed` raises one alert (once per
`last_started`) with the normalized reason, such as `codex_auth_stale` or
`agent_incomplete`, and the next successful review dismisses it. Skipped runs
neither alert nor dismiss. The TESTE 3C/3D injects simulate the failure and the
recovery up to the dry-run terminal.

Attributes include the next run, previous start and finish, result, normalized
reason, final commit, and counters. The shared
`.local-state/docs-review/status.json` file contains only this metadata, is
Git-ignored, and is mounted read-only in Home Assistant. Full logs and arbitrary
error messages are never copied into the entity.

## Review scope

The versioned prompt at `scripts/weekly-docs-review.prompt.md` requires the
agent to:

- compare new commits with code, Compose, scripts, and documentation;
- keep Brazilian Portuguese primary while preserving full English parity;
- remove stale guidance, fill clone/build/restore gaps, and never add secrets
  or physical household data;
- use official sources when versions or procedures may have changed;
- run `make validate-docs-review`: documentation, JSON, YAML, the security
  scanner, privacy, and public memories; when there is a documentation diff,
  the scheduler also stages it and runs `make validate-staged`;
- inspect the final and staged diffs before the canonical
  `docs: weekly public-repository review` commit;
- avoid stack restarts, endpoint calls, notifications, and physical-device
  actions.

The routine maintains documentation in general, not only `docs/`:

- the root README (feature table, fork guide, execution boundaries, and inline
  Mermaid diagrams), `CONTRIBUTING`, `SECURITY`, the Code of Conduct, and
  third-party notices;
- the `docs/` indexes, `docs/i18n-manifest.json`, and the
  [changelog](CHANGELOG.md), appending the month's `feat`/`perf` entries and
  `fix` count;
- READMEs and Markdown guides beside code (`scripts/`, `nodered/tools/`,
  `restore/`, `local-ai-integration/`, `local-ai-research/`),
  PR/issue templates, and public memories;
- separation between current behavior and dated incident history, with the
  same facts in the Portuguese and English versions;
- a weekly comparison of tracked Markdown against the manifest and indexes,
  including historical guides and documents outside the weekly diff. Repair
  missing or stale full translations, language switches, relative links and
  translated anchors. Preserve literal examples and UI labels. Keep both
  memory sections aligned and verify evidence before updating hashes;
- personal identifiers in documentation, replaced by logical roles or
  placeholders.

The scheduler allowlist (`isAllowedReviewPath` in
`scripts/weekly-docs-review.mjs`) accepts only those paths. Code,
configuration, flows, tests, workflows, agent instructions (`AGENTS.md`,
`.codex/instructions/`), prompts, frozen benchmarks, vendored components, and
the detailed architecture diagram source/SVG (which needs the pinned Mermaid
CLI, not available in the worker) stay out; the hand-authored overview
`docs/assets/smart-home-overview.svg` may be updated. When a fix depends on those files, or a
personal identifier also exists in code, the routine completes the
documentation part and logs the masked pending item.

It never creates an empty commit. A validation failure prevents any merge or publication.
The agent deliberately runs at a detached `HEAD`, pinned to the baseline the
scheduler already compared with `origin/main`; it must not require this
temporary worktree to be checked out on `main`. On completion, the agent writes
a transient JSON receipt. A zero exit without the receipt, or a receipt that
reports a blocker, is a failure rather than `no_changes`. Even with a completed
receipt, the scheduler runs `make validate-docs-review` again before accepting either
`no_changes` or a documentation diff; this independent validation overrides the
agent's report.

### Host publication

The worker is capped at one low-priority CPU so it never competes with the house.
Within that cap the full suite (`make validate-public`) times out: on 21/11/2026,
12 of 873 tests, none about documentation, failed on timeouts. The worker
therefore runs only the documentation subset `make validate-docs-review` (docs,
JSON, YAML, security scanner, privacy, and public memories), fast-forwards the
commit into `main`, and asks the host for a Git backup
(`homeassistant/.git-backup-trigger/requested`, the same request as the Node-RED
button). The host backup publishes it, and its pre-push runs the full
`make validate-public` with the host CPU; on failure nothing reaches the remote
and the backup records the reason. The status keeps `last_publication`
(`requested`, `already_queued`, or `nightly_backup` when the request could not be
written and the nightly backup publishes instead).

## Security boundaries

The worker receives the writable workspace and credentials capable of
pushing to the Git remote, so it remains an administrative service. It does
not receive the Docker socket and must never be published or exposed.

Additional boundaries include:

- no published port;
- Codex auth and the SSH key are read-only source mounts and are copied into a
  private temporary directory;
- a short root bootstrap followed by execution as the non-root UID/GID that
  owns the checkout, with no supplementary groups; when that UID is absent
  from the image, a no-login local identity is created inside the container;
- required branch, synchronized commit, and remote authentication checks before a
  run starts;
- the shared `.git-backup.lock`, preventing overlap with update/backup scripts;
- fast-forward-only operation, with no destructive rebase, force push, or
  history rewrite;
- an agent push block scoped to the real remote URL, without contaminating the
  synthetic repositories created by validation;
- a mandatory completion receipt removed before diff calculation, preventing
  false success when the agent exits before reviewing the baseline;
- an independent scheduler rerun of `make validate-docs-review` before accepting
  even a no-change review, and the full `make validate-public` in the host
  pre-push before publication;
- a default three-hour limit that terminates the whole process group.

The SSH key needs push permission, but should be repository-specific and have
the smallest available scope. The Compose `:ro` mount protects the original
file from container writes; it does not turn a Git write credential into a
read-only credential.

## Prerequisites and configuration

Before enabling it:

1. authenticate Codex in `ai-bridge` so `codex-bridge-auth` contains
   `auth.json`. The scheduler copies the volume's current `auth.json` before
   every run, because `ai-bridge` keeps refreshing the login and an old copy
   fails with `refresh_token_reused`; that failure is reported as
   `codex_auth_stale`. The scheduler never refreshes that login (a refresh
   would rotate the refresh token and log `ai-bridge` out);
   the agent runs in Codex's `workspace-write` sandbox (bubblewrap), which
   only writes to the worktree and `/tmp`, with `approval_policy="never"`: a
   command the sandbox refuses fails instead of being escalated. Inside
   `.codex/`, only `.codex/memories` is writable, so public memory evidence can
   be revalidated when a guide changes. The container uses the seccomp
   profile `ia-bridge/seccomp/docs-review-scheduler.json` (Docker's builtin
   profile refuses the user namespace and the Pi kernel has no Landlock), runs
   the scheduler with no capabilities and hides `.local-secrets`, `.ssh`,
   `.env`, `homeassistant/secrets.yaml`, `homeassistant/.storage` and
   `nodered/flows_cred.json`. Because the sandbox has no network, the
   scheduler copies `validation/node_modules` from the checkout into the
   worktree (matching lockfiles);
2. create a dedicated SSH key with push access to the repository remote;
3. register the public key with the Git provider and keep the private key out
   of Git;
4. maintain a `known_hosts` file for the Git host;
5. run the setup helper, which preserves existing values and fills the checkout
   UID/GID plus conventional SSH paths when present:

```bash
node scripts/setup-node-red-security.mjs
```

Private `.env` variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `WEEKLY_DOCS_REVIEW_BRANCH` | `main` | allowed branch |
| `WEEKLY_DOCS_REVIEW_REMOTE` | `origin` | preflight and push remote |
| `WEEKLY_DOCS_REVIEW_TIMEOUT_MS` | `10800000` | run limit in milliseconds |
| `REPO_UID` / `REPO_GID` | checkout owner | non-root execution identity |
| `WEEKLY_DOCS_REVIEW_SSH_KEY` | no useful default | absolute private-key path |
| `WEEKLY_DOCS_REVIEW_KNOWN_HOSTS` | no useful default | absolute `known_hosts` path |

Never print `.env` values or credential contents in logs or support requests.

## Enable and validate

```bash
node scripts/weekly-docs-review.mjs --self-test
node --test scripts/weekly-docs-review.test.mjs
npm --prefix nodered run flows:update-weekly-docs-review
npm --prefix nodered run flows:test-weekly-docs-review
npm --prefix nodered run flows:render-strict -- revisao_documental_semanal
docker compose --profile automation build docs-review-scheduler
docker compose --profile automation up -d docs-review-scheduler
docker compose --profile automation logs --tail=50 docs-review-scheduler
```

The log should contain `schedule managed by Node-RED` followed by the expected
next request as an ISO timestamp. Also confirm the tab contains cron
`30 05 * * 1`. Check the checkout, branch, and Git authentication without
running a review:

```bash
docker compose --profile automation run --rm docs-review-scheduler \
  node scripts/weekly-docs-review.mjs --check
```

On the canvas, run the safe manual test in this order: **TESTE 1: reset**, then
one of **2A agendada**, **2B manual**, or **2C falha da ponte**. Every scenario
ends at **TESTE FINAL: worker bloqueado** with `simulated: true` and
`dispatched: false`; no trigger, Codex, Git, commit, or push runs.

The second command uses only temporary Git repositories and bare remotes to
prove the allowlist, mixed-diff rejection, wrong-branch handling, remote
advancement, validation/scanner failures, and no-empty-commit behavior; it
never pushes to a real remote. To
request a complete manual run,
knowing it may edit, commit, and push:

```bash
docker compose --profile automation run --rm docs-review-scheduler \
  node scripts/weekly-docs-review.mjs --run-now
```

To stop or remove only the worker:

```bash
docker compose --profile automation stop docs-review-scheduler
docker compose --profile automation rm -f docs-review-scheduler
```

## Failures and recovery

Start with:

```bash
docker compose --profile automation ps docs-review-scheduler
docker compose --profile automation logs --tail=200 docs-review-scheduler
git status --short
```

If the log reports `make: command not found`, the worker image is stale. The
full `make validate-public` remains mandatory before publication (in the host
pre-push); inside the worker use only the `make validate-docs-review` target,
never ad-hoc partial lists. Rebuild only `docs-review-scheduler`; the versioned image installs GNU
Make together with Git, SSH, Python, Node, and Docker Compose.

Local edits do not skip the review. The worker reads the committed prompt
and reviews the synchronized commit in a detached worktree. New files enter
the isolated index before the worker checks tracked links. An authentication
failure or unsynchronized branch still blocks the run.

When the primary checkout has staged, unstaged or untracked changes at
delivery, the worker saves the validated commit at
`refs/weekly-docs-review/pending` and records `deferred` / `delivery_pending`
with `last_publication` set to `pending`. It leaves the primary index and
files untouched and sends no backup request. Every minute the worker checks
whether delivery can resume, including after restart. Under the maintenance
lock it verifies the branch, remote and saved commit again. With the same
base it fast-forwards without invoking Codex again. A new synchronized base
requires a fresh review. Only after integration does it request host backup.

The service checkout must remain on `main`. On another branch the worker
itself remains healthy and waiting, but the run is recorded as
`skipped`/`unexpected_branch` to avoid mixing with interactive work.

When `last_reason` is `remote_authentication_failed`, distinguish DNS failure
from key rejection before replacing credentials. A container created while the
host had no external resolvers can retain a stale `/etc/resolv.conf` after the
host recovers. Check Git-host resolution inside `docs-review-scheduler` and, if
only that container is affected, recreate the worker alone:

```bash
docker compose --profile automation up -d --no-deps --force-recreate \
  docs-review-scheduler
```

Then confirm DNS resolution, an authenticated read from the remote without a
push, the heartbeat, and the new `next_run`. Do not restart the residential
stack to repair the worker.

This is a local schedule and depends on the Docker host and Node-RED being
available. The versioned flow keeps the cron auditable; the Compose service
keeps only the isolated execution environment and versioned prompt.
