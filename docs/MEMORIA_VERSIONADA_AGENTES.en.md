# Versioned agent memory

[Português (primary)](MEMORIA_VERSIONADA_AGENTES.md) · [English](MEMORIA_VERSIONADA_AGENTES.en.md)

This contract defines how the repository keeps reusable knowledge for Codex,
Claude Code and other agents without turning private history into public
documentation.

## Architecture and authority

Memory is a low-authority documentation layer. When there is a divergence,
this order applies:

1. current executable code and configuration;
2. tests and executable contracts;
3. current operational documentation;
4. architectural decisions in force;
5. the agents' versioned memory.

A divergence must be resolved by fixing or removing the obsolete memory. Code
must not be changed just to confirm a note. Superseded decisions only remain
when marked as historical and linked to the current source.

## Public structure

| Component | Role |
| --- | --- |
| `AGENTS.md` | generated index that Codex and Claude Code load at startup: it copies only the host protection and points to each module of `.codex/instructions/` with the situation in which it must be read |
| `.codex/instructions/*.md` | canonical sources of the current normative instructions |
| `MEMORY.md` | short compatibility index for tools and people |
| `.codex/memories/projeto/indice.md` | canonical index of the subjects |
| `.codex/memories/<subject>/<descriptive-name>.md` | reusable thematic decisions |

`.codex/instructions/` and `.codex/memories/` are explicit, limited public
exceptions inside `.codex/`. Instructions and memories do not mix: instructions
are current normative rules, while memories are low-authority retrievable
knowledge. The rest of `.codex/` is still private runtime. Each thematic memory
must be Markdown, have a descriptive kebab-case name and be listed in both
indexes.

Agent files are bilingual: the English section comes first, after the
`<!-- lang: en -->` marker, and the Portuguese section after
`<!-- lang: pt-BR -->`, with the same content. Agents work from the English
section.

## Startup context and retrieval

Repository memory is knowledge storage, not an automatic prompt payload. The
only piece always small enough for an initial lookup is the canonical index
`.codex/memories/projeto/indice.md`; `MEMORY.md` exists for compatibility and
is conceptually redundant, not another canonical source.

Rules that must apply before any retrieval live in the modules of
`.codex/instructions/`. Since Codex does not expand Markdown links when
discovering instructions, `AGENTS.md` is regenerated deterministically from
those modules and must not be edited directly. Specialized procedures triggered
on demand live in the explicitly authorized public skills in `.agents/skills/`;
none of that content should be duplicated as a thematic memory. That way memory
stays retrievable knowledge, while mandatory instructions and workflows keep
their own discovery mechanisms.

For each task, the agent must first decide whether repository history is
needed. If not, it loads no thematic memory. If so, it first uses deterministic
search (`rg`, index, names, headings and metadata), retrieves only the relevant
files or sections and prefers the current operational documentation over a
duplicated historical note.

Large retrievals follow `.agents/skills/rtx-context-optimizer/SKILL.md`. No
generative compression profile is promoted: select and reduce sources
deterministically and continue on the main model. The old guidance to run
`summarize-memory` operationally was replaced by the restricted pivot,
documented in `docs/LOCAL_AI_RTX_4070.md`.

`local-ai memory-audit` measures only the observable context. The index is
`ROUTING_ONLY`; its presence does not prove the thematic content was read.
`memory_context.py retrieve` selects public files through the index, without
inference. None of these commands extracts new discoveries from the chats.

`scripts/ai-context-recovery.mjs` checks the availability and structure of the
selected files, in a worktree or a commit. `agent_context_ready` is kept for
compatibility and means files available. The result declares
`evidence_scope: public-files-only`, and the fields for automatic capture,
semantic consistency and recovery/use by an independent Codex are `false`. A
read by the checker is not a Codex run and does not prove learning.

## What to record

Record only durable knowledge a future agent will need so it does not repeat a
mistake or break a contract:

- architectural decisions and invariants;
- work conventions;
- recurring risks and pitfalls;
- reasons for non-obvious behaviors;
- recovery procedures;
- confirmed limitations;
- the link to the operational documentation that remains the current source.

Do not use memory as a changelog, version inventory or copy of the guides.
Isolated results, temporary authorizations, unconfirmed hypotheses and
superseded details must be removed. Current versions belong to the code or the
matching operational guide, unless the version itself is an architectural
contract.

## Privacy and runtime

Use only logical roles, for example:

```text
resident_primary
resident_secondary
mobile_primary
mobile_secondary
vehicle_primary
garage_gate
exterior_light
security_panel
```

Do not record residents' names, family relationships, addresses, coordinates,
private IPs, MACs, physical or account IDs, routines, routes, credentials,
tokens, logs, payloads or real transcripts.

The automatic routines cannot read or index `.agent-history/`, `.claude/`,
non-public content of `.codex/`, `.local-secrets/` or equivalents. If a
reusable decision exists only in those places, record only:

```text
knowledge_not_versioned
```

The content must be turned manually into a sanitized public decision.

## Maintenance flow

1. Confirm the information in code, tests or current documentation.
2. Update the existing thematic file; create another only for a truly new
   subject.
3. When creating a subject, update `MEMORY.md` and the canonical index.
4. Remove versions, paths, commands and conclusions that are no longer current.
5. Run the full public validation.

```bash
make validate-public
```

## Automatic validation

`scripts/public-memory-check.mjs` uses the public list given by Git and does not
walk private directories. The checker verifies:

- presence and symmetry of the two indexes;
- no orphan thematic memories;
- relative links and referenced public paths;
- existence of the `make` targets the memory cites;
- mechanically detectable patterns of IP, MAC, coordinate, key and token;
- sync of the `AGENTS.md` index with every canonical module;
- the authority order in the Codex instruction set;
- use of the canonical instruction and memory paths in the weekly prompt;
- duplicated headings in the agent instructions;
- English and Portuguese sections in the agent files;
- no tracked files in the private runtime directories, except the canonical
  modules under `.codex/instructions/` and Markdown under `.codex/memories/`.

The negative tests live in `scripts/public-memory-check.test.mjs`. The target
`make validate-public` also runs the documentation checker, the weekly routine's
self-test and `scripts/security-scan.sh`.

Automatic detection does not prove the absence of all personal information in
natural language. That is why human review and the mandatory use of logical
roles remain part of the contract.

## Incremental candidates with evidence

The task's agent remains responsible for selecting and verifying decisions.
There is no autonomous transcript extractor. The closing hook described below
requires a review by the agent itself when it is approved and active in the
client. The weekly review is another agent, triggered by Node-RED, limited to
public sources and dependent on availability/quota. No flow turns private
history into public memory automatically.

`scripts/memory-candidate.mjs` takes a sanitized JSON candidate on stdin.
Without `--apply`, it validates and reports whether there would be a change;
with `--apply`, it updates only an existing, indexed thematic memory. It creates
no index, parallel base, commit, push, notification or schedule. Example call:

```bash
node scripts/memory-candidate.mjs < /tmp/public-memory-candidate.json
node scripts/memory-candidate.mjs --apply < /tmp/public-memory-candidate.json
```

The input can be an object or an array of up to 64 candidates. Use the array
when several notes cite the same changed source: the checker validates the whole
corpus, so, one by one, each note would be refused while the others were still
out of date. The batch validates every proposal in a single check, rejects a
repeated `id`, requires the same `expected_memory_sha256` for notes of the same
file and writes all or nothing, locking each file in a fixed order and comparing
again before the swaps. Do not edit the markers by hand to get around this
dependency.

The candidate contains `file`, `expected_memory_sha256` of the current
Markdown, a stable kebab-case `id`, `title`, `body`, `category`, `kind`,
`last_verified` (YYYY-MM-DD) and `evidence` with `{file, sha256}` objects.
Use English for `title` and `body` and provide the Portuguese title and body
in `translations["pt-BR"]`. Both versions share the evidence and verification
date. The English record uses the canonical `id`, and its Portuguese record
uses the same ID with the reserved `-pt-br` suffix. Submit one candidate per
pair, using the canonical ID.
SHA-256 hashes are of the current bytes of the versioned public sources.
Accepted categories: `LONG_LIVED_DECISION`, `ARCHITECTURE`, `CONSTRAINT`,
`IMPORTANT_DISCOVERY`, `OPERATING_PROCEDURE`, `KNOWN_FAILURE_MODE`,
`PROJECT_CONVENTION`. Only `VERIFIED_FACT` and `PROJECT_DECISION` can be
promoted; requests, unconfirmed observations and hypotheses first need
evaluation by the agent.

The note is persisted in the Markdown itself between `memory-record` markers,
with provenance and date metadata. The same `id` updates the note; identical
content/evidence causes no write or artificial renewal of the date. The update
keeps the rest of the file. The target's hash, an exclusive lock and a
comparison before the swap detect observed concurrent changes. Editors that do
not use the lock still require coordination; the filesystem offers no general
CAS.

The public checker validates the proposal before writing. It rejects private,
symbolic or unversioned sources, duplicated IDs, diverging evidence and known
secret patterns. Writing uses a temporary file and a swap by rename. The process
does not copy evidence content into the note or read conversations.

A source change produces `evidence_changed` at the mandatory gate. That means
**revalidate**, not that the memory is necessarily false. The hash detects a
change in bytes, not a semantic contradiction: the agent must compare the
statement with code/tests before updating hash/date. Age alone does not
invalidate a decision. Legacy notes without a marker keep the structural checks;
do not claim semantic coverage of the whole corpus. The scanners also do not
detect every possible secret or personal data in natural language.

The provable sequence is public discovery -> selection by the agent -> verified
candidate -> validation -> canonical Markdown -> index/search in a new session
-> use with citation. The tests in `scripts/memory-candidate.test.mjs` cover
writing, deduplication, update, drift, recovery in a new process, privacy,
idempotence and concurrency. A Node.js process is not equivalent to a Codex
session; the audit in `docs/CODEX_PROJECT_MEMORY_AUDIT.md` separately records
the test of independent sessions and the failure of automatic capture.

## Mandatory review when closing new tasks

The source and effect limitations of the injected context apply only to the
public memory review. They do not block operational queries of logs,
notification history, databases or private configuration when authorized in
the user's task. The task remains subject to the other applicable rules;
private data must not be copied into memory or other public files. The memory
review does not authorize triggering devices to produce documentation
evidence.

The `UserPromptSubmit` and `Stop` hooks in `.codex/hooks.json` call
`scripts/memory-review.mjs hook`. `UserPromptSubmit` prepares a checkpoint per
turn and delivers the guidance and the token in
`hookSpecificOutput.additionalContext`, as internal context for the agent. The
task starts normally, without an initial confirmation. Before answering the
user, the agent evaluates the discoveries, persists only verified public facts
and completes the checkpoint. `Stop` only checks the receipt of the same turn
and the current fingerprint; success returns `{}`.

None of these hooks returns `decision: block` or `reason`: in the `Stop` event,
those fields create a new prompt visible in the chat. Asking for silence inside
that prompt does not hide it. Do not use `suppressOutput`, still not implemented
according to the [official documentation](https://learn.chatgpt.com/docs/hooks).
The interface may keep showing the client's own execution indicators.

The review does not announce start, progress or success, nor publish a token or
a technical result. A real open item (`unverified`, a missing/obsolete receipt or
a validation failure) returns `continue: false`, `stopReason` and
`systemMessage`; it does not start an automatic continuation or declare success
silently. The agent must complete the review before the final answer: the
notice at `Stop` does not undo an answer already sent. The hooks do not read
`prompt`, `last_assistant_message` or `transcript_path`, and do not call another
model, network, devices or the weekly review. Semantic selection still belongs
to the agent.

The internal context provides the completion call:

```text
node scripts/memory-review.mjs complete <token> <outcome>
```

Possible results:

- `updated`: requires a change persisted in memory since the checkpoint.
- `already_current`: the useful decision is already represented; do not
  duplicate it.
- `no_durable_discovery`: a conversation without new durable knowledge; do not
  force a note.
- `unverified`: it could not be confirmed; closing flags an open item.

Every result goes through the public checker. The receipt lives only in
`.local-state/memory-review/`, outside Git, with session/turn/corpus hashes,
result and review status. It holds no raw identification, prompts, answers,
transcript paths, residential facts or memory content. The directory must exist
with mode `0700` and belong to the user who runs the client. If `.local-state/`
is administered by another user, provision only that subdirectory; do not change
the permissions of the rest of the runtime. Each session has only its most
recent checkpoint. A new turn must review again. Redelivery of the same event
keeps the checkpoint, and receipts of other turns do not authorize closing. A
memory change after the review requires completing the checkpoint again. A
missing or invalid review flags `MEMORY_REVIEW_FAILED`, without a continuation
loop or silent success. An explicit interruption by the user is not prevented.

The gate ensures a review result is required in the client where it runs; it
does not prove by code that every semantic selection is perfect or that
`already_current` was evaluated correctly. It does not guarantee a new note in
every conversation, nor should it. The goal is to keep useful confirmed
knowledge and avoid junk or poisoning.

### Activation per client

Installation has a mandatory interactive step: open `/hooks`, review the new
definition and confirm `UserPromptSubmit` and `Stop` with `Installed = 1` and
`Active = 1`. Keep `PostToolUse` also approved. Do not automate or change the
trust records. The bridge CLI, host CLI, extension and app may have different
states; a review in the wrong client does not activate the client that receives
the conversations. Reload the client/App Server through its interface procedure
and open a new task if it still keeps the earlier definition. Do not restart
residential services for this. See `docs/LOCAL_AI_RTX_4070.md` for the
per-client review and the [official hooks documentation](https://learn.chatgpt.com/docs/hooks).

Without evidence of that activation, the state is `IMPLEMENTED_NOT_ACTIVATED`,
never proven automatic capture. `scripts/memory-review.test.mjs` validates the
contract with synthetic events; the acceptance test in the client must observe
the internal context, completion before the final answer, no continuation prompt
in the chat, a useful note persisted when appropriate and recovery in another
session. Running the script manually does not prove the client delivers the
`Stop` event.

Historically, in the 2026-09-21 acceptance of the old flow with continuation,
the host CLI was approved by the right user: both hooks returned
`enabled: true` and `trust: trusted`. A new run in `workspace-write` triggered
`Stop`, continued automatically and recorded `reviewed / no_durable_discovery`,
closing without inventing a note. The internal Git query uses ignored stdin:
creating an unnecessary input pipe produced `EPERM` in that sandbox. That proof
is specific to the tested client and does not replace approval in the extension
or the bridge.

That historical acceptance does not prove activation of the current flow with
`UserPromptSubmit`; the new definition needs a review in the client used.
