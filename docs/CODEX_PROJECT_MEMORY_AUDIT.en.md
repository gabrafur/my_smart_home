# Persistent project memory audit

[Português (primary)](CODEX_PROJECT_MEMORY_AUDIT.md) · [English](CODEX_PROJECT_MEMORY_AUDIT.en.md)

Check on 2026-09-21, baseline `24ae93e`. This report is dated evidence, not a
runtime inventory for preload. The current contract is
[Versioned agent memory](MEMORIA_VERSIONADA_AGENTES.en.md).

## A. State found before the improvements

| Component | State | Evidence and limit |
| --- | --- | --- |
| Memory storage | PASS | Thematic Markdown in `.codex/memories/`, indexed and versioned; positive write/retrieval checked in an isolated fixture |
| Memory writer | PARTIAL | An interactive or weekly agent edits; the new `scripts/memory-candidate.mjs` validates/reconciles selected notes; it does not extract knowledge on its own |
| Memory reader | PARTIAL | Index/search by instruction; an independent session retrieved a synthetic note, but no mandatory reader injects the whole corpus into every prompt |
| Automatic capture | NOT IMPLEMENTED | At the baseline, no trigger per discovery/end of prompt promoted chats; a negative test produced no memory |
| Automatic reconciliation | PARTIAL | There is now update by ID and evidence checking, triggered explicitly by the agent; no automatic semantic dedupe of paraphrases |
| Scheduled review | PARTIAL | Node-RED schedule enabled, worker active; the last attempt failed before the review because of the Codex usage limit |
| Cross-validation | PARTIAL | Structural checker + source hashes on the new notes; drift is detectable, but semantic consistency depends on review |
| Privacy protection | PARTIAL | Public sources, denylist, scanner and negative tests; known patterns do not prove the absence of all personal data in prose |

At the baseline, there was no evidence of a complete automatic cycle per
interaction. The later acceptance of the review hook is recorded in section H.
The checker's file reading earlier presented as ready context was not proof of
retrieval/use by Codex. The result now states that limit explicitly.

## B. Proven architecture and triggers

| Step | Executor and trigger | Input -> output/persistence | Failure and proof |
| --- | --- | --- | --- |
| Startup instructions | CLI/client discovers `AGENTS.md` when starting a task | Index of `.codex/instructions/` (host protection copied, other modules read on demand) -> normative context | `public-memory-check.mjs` checks sync/limit; the client's discovery does not expand thematic links |
| HA conversation record | `ia-bridge/server.js`, when receiving/completing `/chat` | Prompt/answer -> `SharedHistoryStore` in `ia-bridge/history.js` -> private history | Write error in the bridge log; `history.test.js` tests storage; there is no call to the public memory writer |
| HA continuation | `codexExecArgs` in `ia-bridge/codex-options.js` | Conversation ID -> `exec resume` or a new run | Session continuation is not thematic consolidation or automatic sharing between tasks |
| Discovery selection | Interactive agent; now an explicit instruction to evaluate when finishing durable work | Sanitized code/test/decision -> candidate | An unconfirmed hypothesis/request cannot be promoted; compliance depends on the agent |
| Validation and persistence | `memory-candidate.mjs`, explicit invocation | Sanitized JSON + target hash + sources -> note in the existing Markdown | Checker before writing, lock, comparison and rename; privacy, concurrency and idempotence tests |
| Deduplication/update | `reconcileRecord` in `memory-evidence.mjs` | Same ID -> replacement of the note only | Duplicated IDs fail; repeating content/evidence produces zero change |
| Later verification | `public-memory-check.mjs` in `make validate-public`/pre-push/CI/review | Indexes, notes, sources -> PASS or error | `evidence_changed` when a recorded note's source changes; not semantic proof of contradiction |
| Thematic retrieval | The agent follows index and search when the task requires history | Selected memory -> context of a new run | A real independent test found the note; `memory_context.py retrieve` only selects files |
| Context restore | `ai-context-recovery.mjs`, operator command | Commit/worktree + subject -> file check | `evidence_scope: public-files-only`; the fields proving use by Codex are false |
| Periodic review | Tab `revisao_documental_semanal` -> trigger -> `weekly-docs-review.mjs` -> agent | Public sources + weekly prompt -> isolated worktree + receipt -> validation -> commit/push | The worker rejects a missing receipt, undue scope, failed validation or a changed baseline |
| Local AI/hook | `.codex/hooks.json`, `PostToolUse` of `Bash` when enabled in the client | Eligible output -> deterministic reduction/metadata | It is not an end-of-prompt hook or a writer; generative compression not promoted |

```text
prompt -> project instructions -> agent selects public evidence
       -> sanitized candidate -> checker -> canonical Markdown -> Git
new session -> instructions -> index/search -> relevant note -> use with source

HA prompt -> bridge -> private history/conversation continuation
                      [no automatic link to the public writer]

Node-RED schedule -> weekly worker -> review of public sources -> validation
               -> commit/push only with a receipt and a stable baseline
```

`AGENTS.md` is GENERATED; instruction modules and thematic memories are
CANONICAL; the thematic index is INDEX; `MEMORY.md` is COMPATIBILITY; histories,
the client's native configuration and job state are private RUNTIME. No other
fact base, embeddings or global copy of memory was created.

The discovery of `AGENTS.md` is a client mechanism documented by
[OpenAI](https://learn.chatgpt.com/docs/agent-configuration/agents-md). On the
audited host, generation and use of native memory were explicitly disabled. The
bridge configuration did not have these explicit overrides; its native defaults
were not used as proof of public persistence. Native memory and
`.codex/memories/` are different mechanisms.

## Weekly review and availability

The runtime inject was enabled with `00 03 * * 1` and timezone
`America/Sao_Paulo`, equivalent to Monday at 06:00 UTC. Worker active, schedule
controlled by Node-RED, next request expected on 2026-09-28 at 06:00 UTC.
`next_run` is a schedule forecast, not a guarantee of a successful run.

The last attempt started at 06:00:03 UTC on 2026-09-21 and ended at
06:00:07 UTC with `process_failed`. The matching log window showed the Codex
usage limit; the agent did not finish the review or publish memory. The
aggregate state showed 8 runs, 3 successes, 5 failures and 8 skips (counters of
distinct events, not a sum of completed runs). We do not reproduce the content
of private prompts/logs in this report.

The worker uses the `.git-backup.lock` lock, an isolated worktree, timeout,
allowlist, a mandatory receipt, public validation and a baseline check before
integrating. Its status and errors reach the observer through failure/action
needed routes. Inspecting timers/cron found no other memory writer. No real
weekly review was run to get around the quota or compete for the worktree.

Compose declares CPU/memory limits for the worker. Inspecting the active
container confirmed the CPU limit, but `HostConfig.Memory` was zero: the
declared memory limit was not applied to the observed runtime. That is an
operational reconciliation open item, not evidence of loss of project memory;
no service was recreated by this audit.

## Chats and recent sources available

| Source | Observed availability | Use in this audit |
| --- | --- | --- |
| Current session | Available in this task; includes recent decisions on notifications/canvases | Compared with commits, sources and tests; no transcript published |
| Shared HA history | Persisted locally; `agent-history.mjs list` returned records up to 2026-08-25 | Metadata showed it was not a sync of the recent tasks; unrelated old conversations were not imported |
| Local client sessions | Metadata of 2026-09-21 sessions available to this task | Native configuration and isolated experiments; not indexed automatically |
| Other app tasks | The listing query did not return in this audit | Coverage UNVERIFIED; we do not assume access to missing content |
| External ChatGPT chats | No sync to the public writer found | Not used; they require explicit selection of sanitized decisions and confirmation in the sources |
| Git, tests and current docs | Available and versioned | Source confirming the recent changes; behavior under concurrent editing not certified |

Private history can guide an explicitly requested review, but it is not enough
proof to promote a sentence to a fact. The right incorporation is a short note,
confirmed in code/tests or an explicit decision, in the existing subject.

## C. Problems found

| Priority | Finding | Treatment |
| --- | --- | --- |
| P0 | None identified in the inspected mechanism | Not equivalent to a complete residential security audit |
| P1 | No automatic capture and a false equivalence between checker and use by Codex | Limit proven in the negative test; checker result fixed; per-task evaluation instruction and reconciler added |
| P1 | The weekly review failed because of quota, leaving an update gap | Cause shown; not hidden or treated as success; next schedule kept |
| P2 | Guidance for operational `summarize-memory` contradicted the current pivot | Fixed in instructions, contract and memory; benchmark history reduced to sources |
| P2 | The refresh memory combined old polling and exclusive recovery | Obsolete statements removed; selective recovery and probes separated by current references |
| P2 | There was no verifiable provenance or drift detection per note | Optional records with ID, category, date and hashes, integrated into the existing gate |
| P2 | Active worker without the memory limit declared in Compose | Divergence recorded; container reconciliation outside this memory change |
| P3 | Long benchmark history duplicated in memory | Consolidated without deleting the documentation sources |
| P3 | Evidence of available files described as an agent able to operate | Fixed in the Portuguese/English restore contracts and the restore memory |

## D. Improvements made

- `memory-candidate.mjs` and `memory-evidence.mjs`: incremental reconciliation
  in the canonical storage, validation before writing and drift detection.
- `public-memory-check.mjs`: validates records/provenance in the existing gate.
- `ai-context-recovery.mjs`: declares only what the checker really proves,
  keeping `agent_context_ready` for compatibility.
- Memory instruction and `AGENTS.md` index: current compression policy and
  evaluation of durable knowledge when finishing work.
- Weekly prompt: requires revalidating the statement before renewing
  hashes/date.
- Memory/restore contract and thematic notes: limits, current sources and the
  distinction between history, public memory and native memory.

The agent remains responsible for the semantic relationship between text and
evidence. A correct hash does not make an invented statement true. IDs
deduplicate identified notes; they do not automatically detect two paraphrases
of the same concept.

## E. Tests and evidence

Test of three independent CLI runs, sequential, in a disposable synthetic
directory, without resume, using `--ephemeral`. No device, entity, residential
service or notification was triggered:

1. Run A read an artificial discovery and explained it. Zero changes in the
   copied instruction/index/memory files; marker absent from memory.
2. The transient source was removed. Run B, without getting the fact in the
   prompt, answered `knowledge_not_versioned`.
3. The reconciler validated and persisted the note in the fixture's memory.
   Run C, without getting the adapter/marker in the prompt and without reading
   scripts, read index and note, identified the right adapter and cited the
   thematic file.
4. The directory, synthetic outputs and that project's temporary registration
   in the client were removed. No marker was inserted into production memory.

| Property | Spontaneous capture A/B | Validated candidate + session C |
| --- | --- | --- |
| AUTOMATIC CAPTURE | FAIL | Not implemented; candidate prepared by the auditor |
| PERSISTENCE | FAIL | PASS |
| RETRIEVAL | FAIL | PASS |
| USE BY CODEX | FAIL | PASS |
| TEST CLEANUP | PASS | PASS |

The test proves the chain breaks at capture and that the curated path works; it
does not prove that every client/run will follow the selection instruction.
`--ephemeral` avoids contaminating native memory and does not prevent writing in
the synthetic workspace. The negative capture control refers to the public
mechanism with native generation disabled in the audited client.

Regression commands:

```bash
node --test --test-concurrency=1 scripts/memory-candidate.test.mjs scripts/memory-review.test.mjs scripts/ai-context-recovery.test.mjs scripts/public-memory-check.test.mjs
node scripts/public-memory-check.mjs
node scripts/ai-context-recovery.mjs --worktree --topics projeto,automacoes,codex-local-ai,restore
make validate-public
```

The 31 targeted tests passed, as did the public checker and the check of the
four selected subjects. The `make validate-public` run passed documentation,
security, privacy and memory, and stopped at the Node-RED generator stability
gate: `vehicle_visual_refresh_facts.func` differed from the generated flow
during a concurrent vehicle edit. That was the only difference between the
compared nodes; the audit did not overwrite it. The rest of the broad suite was
not run in that attempt. A new validation depends on reconciling that change.
The tests use public, temporary fixtures, without recording secrets. The broad
validation uses the canonical resource limiter and must happen only once per
cycle, coordinated with the other task editing the worktree.

## F. Memories reviewed

| Subject/entry | Classification found | Action |
| --- | --- | --- |
| Governance and existence of automatic learning | MISSING / UNVERIFIED | ADDED: proven boundary, provenance and limits of the checks |
| Notifications and seven-day retention | CURRENT | Kept; evidence in commits `272259d`, `d53b263` and the hub tests |
| Alerts only on failure/action | CURRENT | Kept; `test-operational-alerts.mjs` and the hub contract |
| Preservation of canvases, ELK and concurrent snapshots | MISSING | ADDED: invariants and references to the current tests/guide |
| Phone refresh frequency | STALE / CONTRADICTORY | UPDATED: removed combinations of old policies; current sources explicit |
| Codex/Local AI: compression and benchmarks | STALE / DUPLICATED | UPDATED/MERGED: current behavior and references; removed the historical numeric narrative from memory, documents kept |
| Restore: checker versus agent use | UNVERIFIED | UPDATED: file availability does not prove use in a session |
| Work practices/weekly review | CURRENT in the inspected contract | Kept; transient failure recorded only in this report |
| Integrations, security and bindings | CURRENT in the public structure; full semantics UNVERIFIED | No change; there was no retest of every integration or exposure of residential runtime |

No user file was deleted. No hypothesis was promoted automatically. The
baseline was not changed to make old memory look correct. No chat changelog was
added to the thematic memory.

## G. Answers about the baseline and the curated path

**Is memory fed automatically on every relevant discovery? NO.** There is
guidance to the agent and a periodic review; guaranteed capture and selection
per interaction are missing. The negative test confirms the gap in the audited
client.

**Does a new independent run retrieve those discoveries automatically?
PARTLY.** It retrieved the previously persisted note by following index/search,
without the fact in the prompt. Discoveries that were not persisted stayed
missing.

**Does the system improve its persistent understanding over time? PARTLY.**
Curated updates and the weekly review can improve the corpus; there is now
better reconciliation/testing, but no guaranteed autonomous learning.

The audit's completion criterion was met by the proof of the failure point
(capture) and by the positive proof of the validated path up to use in a new
session.

## H. Later requirement for review in new conversations

A `Stop` hook was implemented in the project's same hooks file, without
changing the existing Local AI routing. `scripts/memory-review.mjs` prevents a
silent close without a checkpoint and asks the agent itself to record useful
knowledge or declare there was no durable discovery. It does not import
transcripts and does not automatically promote private prose to fact.

The `memory-review.test.mjs` tests cover mandatory continuation, a persisted
change, a conversation without discovery, a new turn, an expired receipt, a
concurrent change, privacy, an evidence failure, an open item and the attempt
limit. The hook does not confuse approving the candidate with publishing to
Git.

Activation was done interactively by the user in `/hooks`, in the host CLI and
in the account that runs new sessions. A later query to the App Server
confirmed `enabled: true` and `trust: trusted` for `Stop` and `PostToolUse`.
Hook trust was neither faked nor automated.

The real test revealed two conditions the synthetic events did not cover: the
private directory had to belong to the client's user, and the sandbox returned
`EPERM` when creating piped stdin for the Git subprocess. Only
`.local-state/memory-review/` was provisioned, with mode `0700`; writer and
checkpoint now ignore stdin in the Git query, as the public checker already
did. Checkpoint errors now expose only a diagnostic code, without input or
private content. An additional regression goes through writer and checkpoint
with a real Git index, without an injected file manifest.

After the fix, an independent, ephemeral run in `workspace-write` received only
a request without durable discovery. The `Stop` event itself continued the
session, the agent checked the contract and ran the completion; the receipt was
`reviewed / no_durable_discovery` and the process exited with code zero. No
artificial note was created, no versioned file was changed by the test and
there was no residential effect.

Final state of that acceptance: `ACTIVE_REVIEW_VERIFIED` in the host CLI. The
positive proof of persisting and retrieving a note in another session is still
the isolated experiment of section E; the `Stop` smoke test proves the automatic
requirement of the review, not the perfection of the semantic selection. The
extension and the bridge require their own approval/verification.
Conversations without new knowledge should not create artificial notes.
