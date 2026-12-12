# Restricted Local AI pivot — 25/08/2026

[Português (primary)](LOCAL_AI_RESTRICTED_PIVOT_2026-08-25.md) · [English](LOCAL_AI_RESTRICTED_PIVOT_2026-08-25.en.md)

## Verdict

The pivot stops the broad search for larger generative LLMs and keeps the RTX
only where there was specific evidence:

| Line | Decision | Resulting policy |
| --- | --- | --- |
| Residual structured extraction | `PROMOTE_TO_CANARY` | 10% canary capability, off by default and with direct GPT fallback |
| `summarize-log` | `DETERMINISTIC_ONLY` | deterministic facts; no operational generative summary |
| Retrieval/reranking | `NOT_DEMONSTRATED` | deterministic search; no operational vector index |
| Error similarity | `SKIPPED` | exact signature; no semantic suggestion or auto-merge |
| General expansion | `CONTINUE_RESTRICTED` | continue only the extraction canary and future cases with a prior gate |

The canonical run is `fe45c7b8-e653-4b8b-bc31-886e3966a9c9`. The sanitized
aggregate is in `docs/benchmarks/local-ai-restricted-pivot/latest.json`; the four
subdirectories keep the dataset manifest, frozen configuration, JSON/CSV
results, sanitized events, schema, decision and report. Benchmark and shadow
declare operational savings equal to zero.

## Initial state and host protection

The work started on branch `main`, at
`661f631cd4451d67023b138c34b77ed3899c9b10`, with no divergence from the remote.
The only concurrent change was `nodered/flows.json`; it was kept out of this
scope. No model was loaded. Ollama 0.32.1 was reachable, the root filesystem was
at 46%, about 2.8 GiB of RAM was available and the local swap was at zero. Home
Assistant, Node-RED and MQTT were healthy. The initial suites passed with 138
helper tests, 25 bridge tests and 13 RTX layout tests.

The relevant models already installed included `qwen2.5-coder:14b`,
`nomic-embed-text:latest` and the historical models North Mini Code and
Devstral Small 2. The last two were not rerun. Qwen3.8 was not installed or
tested, Ollama was not updated, and there was no fine-tuning or weight
download.

The loads were sequential and went through the repository's resource wrapper.
In the first implementation of the retrieval corpus, the benchmark kept too many
snapshots and did a quadratic blob lookup. Load rose, available RAM fell to
about 232 MiB and the Node-RED probe was temporarily inconclusive. Only the
benchmark processes were ended; no service or host was restarted. Node-RED
recovered on its own. The corpus was changed to an O(n) lookup, batches of 10
cases and release per batch before the canonical run. That incident is a
limitation of the first harness, not quality evidence for or against
embeddings.

## Architecture found and resulting architecture

Before the pivot, `local-ai.py` concentrated the Ollama client, prompts,
schemas, gates, telemetry and fallback. `routing.py` decided eligibility per
profile; `quality_bakeoff.py` and `model-registry.json` kept the activities of
the quality-first bake-off. `post_tool_routing.py` could send large logs to the
promoted generative profile. `ia-bridge/usage.js`, the package
`homeassistant/packages/codex_usage.yaml` and the `chat.yaml` dashboard exposed
operational telemetry and the earlier benchmark separately.

Relevant earlier flows:

```text
structured_extraction
input -> activity selection -> local model in shadow -> gate -> direct GPT

summarize-log
log -> signal filter -> local model -> extractive gate -> context or raw

file_selection
candidates -> free generative model -> validated paths -> main GPT
```

Current flows:

```text
structured_extraction
input -> deterministic parser -> residual -> enabled canary bucket
-> qwen2.5-coder:14b with JSON Schema -> field-by-field validation against the source
-> accept or direct GPT

summarize-log
raw log -> normalization -> deterministic critical facts and snippets
-> coverage/reduction validation -> factual context or raw log -> main GPT

retrieval
query -> deterministic candidates -> main GPT

retrieval benchmark, offline only
Git snapshot -> in-memory chunks -> lexical / embedding / hybrid -> real top-k
-> metrics -> discard of the temporary vectors
```

`restricted_runtime.py` implements parser-first, the source-anchored validator
and the canary. `log_facts.py` implements the deterministic log output.
`pivot_dataset.py` and `pivot_benchmark.py` build/check datasets and artifacts.
`pivot_finalize.py` produces the aggregate. The fail-closed configuration lives
in `model-registry.json`; rollback does not require reverting a commit.

## Phase A — residual structured extraction

25 calibration cases and 100 promotion holdout cases were created, all new and
classified by the deterministic parser as `UNSUPPORTED` or `AMBIGUOUS`. The
holdout holds 20 cases of each subtype: test/build, diff/structured change,
configuration/documentation, event/telemetry and command/tool. The oracles came
from JSON, schemas, fields, codes, numbers and paths present in the source;
independence is `VERIFIED_INDEPENDENT`.

Frozen configuration: `qwen2.5-coder:14b`, digest
`9ec8897f747e246e970bc5cfdda85d22f1123dc2e3d34978a010a75968716849`,
`num_ctx=8192`, `num_predict=512`, `think=false`, `temperature=0`,
`seed=20260825`, a 900-second timeout and native JSON Schema. The runtime
accepted these parameters. Production stayed disabled.

Main hashes:

- dataset: `c083ced21b4828465f625864ba627fd48a6442f3025c826569e91881dc1fbaeb`;
- schema: `eb0ac088e592535351d98abcce2af598ec17110baacf0b94f7fe810ddb929333`;
- prompt: `89fc93681533c0a4c7500c211fe7ea1150b6eab827174882e94880f3e2119d88`;
- evaluated implementation: `ff297f451cab0e3a2bbdc4006d5b20ebb71eb9b94c3fbdc3fdbf818156478368`.

On the holdout, 100/100 outputs were accepted and useful: schema, critical
recall and numeric preservation of 100%; zero invented critical fields,
omissions, fallbacks, critical errors, technical failures, timeouts or OOM. The
median was 2.4585 s, with a peak of 11,977 MiB of VRAM, 96% GPU and 199.56 W;
there was no CPU offload. Every frozen gate passed. The decision is
`PROMOTE_TO_CANARY`, with state `OFFLINE_GATE_PASSED_CANARY_NOT_RUN`.

The canary requires the global and the independent flags, uses a stable SHA
bucket below 10%, keeps the parser first and accepts only fields present in the
source. An invalid schema, omission, changed number, invented path, forbidden
field, disabled flag or a bucket outside the rollout return to direct GPT. The
capability stays off by default in the repository.

## Controlled operational activation

On 2026-08-25, a private override enabled only structured extraction at 10%.
The operational route was published as the MCP tool
`local_ai_structured_extract`, with assignment
`structured-extraction-canary-v1`, fail-closed validation and a persistent
breaker. Generative log summary, retrieval, reranker, error similarity,
classification and diff summary stayed off. Twenty-one probes passed, including
measured inference on the RTX, rollback and stability after retry/restart; all
use `execution_mode=canary_probe` and are excluded from the real sample. The
audit found zero violations, but also zero production attempts. So the initial
observed state is `CANARY_ACTIVE_INSUFFICIENT_OPERATIONAL_SAMPLE`, with no
authorization to raise the rollout. The aggregated and sanitized artifacts are
in [`benchmarks/local-ai-structured-extraction-canary/`](benchmarks/local-ai-structured-extraction-canary/README.en.md).

## Phase B — `summarize-log`

The new dataset has 30 calibration cases and 90 holdout cases in 12 sanitized
classes: pytest, Node, Home Assistant, Docker Compose, Git, YAML, security
scanner, privacy, build/OOM, shell/timeout, truncated stack and multiple
failures. The oracles of command, exit code, counts, paths, lines, warnings,
timeouts and observed causes are independent of the model.

On the holdout:

| Arm | Critical recall | Unsupported claims | Estimated context | Estimated reduction |
| --- | ---: | ---: | ---: | ---: |
| Raw log | 100% | 0 | 109,260 tokens | 0% |
| Deterministic facts | 100% | 0 | 12,205 tokens | 88.83% |
| Facts + validated local summary | 100% | 0 | 18,292 tokens | 83.26% |

Both condensed arms preserved numbers and critical facts, without error,
omission or fallback. However, the local output was 49.87% larger than the
deterministic one, failing the frozen gate of at least 15% incremental
reduction. The benchmark measured 1,010.192 s of inference, 100% GPU,
11,894 MiB of VRAM and 199.77 W, without offload, timeout or OOM. An equivalence
test covers the 120 fixtures and requires that `log_facts.py`, used in the
runtime, produce exactly the measured deterministic contract; the holdout
reproduces the same 12,205 estimated tokens. The decision is
`DETERMINISTIC_ONLY`.

## Phase C — retrieval and reranking

The Git-derived dataset has 30 calibration cases and 150 holdout cases; all 180
use the snapshot from before the commit, passed the leakage detector and are
`SNAPSHOT_CONSISTENT`. Queries remove paths and symbols that would give away the
answer. Critical files were classified by the change's contractual need;
supporting files help the task, but their absence does not define the gate.

The corpus was chunked by symbol or structure, with a fallback of up to 80
lines, an overlap of 10 and 6,000 bytes. The lexical, embedding and RRF hybrid
arms used the same corpus and evaluated k=5, 10 and 20. No ranking can create a
path: it only orders real chunks of the snapshot.

| Method | Critical recall@10 | MRR@10 | nDCG@10 | Context@10 | `NEEDS_MORE_CONTEXT` |
| --- | ---: | ---: | ---: | ---: | ---: |
| Deterministic | 19.17% | 0.1181 | 0.1334 | 3,143.65 tokens | 90.00% |
| Embedding | 22.36% | 0.1583 | 0.1767 | 2,449.23 tokens | 84.67% |
| Hybrid | 25.56% | 0.1466 | 0.1896 | 2,969.41 tokens | 80.00% |
| Hybrid + reranker | not tested | not tested | not tested | not tested | not tested |

The hybrid improved ranking and some residual cases, but the gate required 100%
critical recall@10. At 25.56%, the mandatory decision is `NOT_DEMONSTRATED`.
There were zero invented paths and zero stale index cases. 95% bootstrap
intervals for MRR/nDCG are in the artifact. No persistent index or operational
integration was created.

The only installed and compatible embedding was `nomic-embed-text:latest`,
digest `0a109f422b47e3a30ba2b10eca18548e944e8a23073ee3f3e947efcf3c45e59f`,
Apache-2.0, 137M F16, dimension 768, on Ollama 0.32.1. There was no compatible
challenger already installed and the runtime offered no reranker; both stayed
`NOT_TESTED`, without download or update. The final run created 1,509 new
vectors in a temporary private cache, had 72,950 cache hits and 54 batches. It
took 30.984 s, peak 99% GPU, 1,892 MiB of VRAM, 131.22 W, 1,969,483,776 bytes of
remote RAM and 759,681,024 bytes of remote swap. The processor reported 100%
GPU, without offload, OOM or timeout.

## Phase D — error similarity

The frozen condition was to run only if Phase C resulted in `DEMONSTRATED`.
Since the result was `NOT_DEMONSTRATED`, the phase was recorded as
`SKIPPED_NO_RETRIEVAL_ADVANTAGE`: zero cases, zero inferences and no operational
implementation. `automatic_merge=false` is a schema and configuration
invariant. The fallback stays the exact deterministic signature.

## Integration, rollback and observability

The independent flags are:

- `LOCAL_AI_STRUCTURED_EXTRACTION_ENABLED`;
- `LOCAL_AI_SUMMARIZE_LOG_ENABLED`;
- `LOCAL_AI_RETRIEVAL_ENABLED`;
- `LOCAL_AI_RERANKER_ENABLED`;
- `LOCAL_AI_ERROR_SIMILARITY_ENABLED`.

Only extraction can select `LOCAL_PRIMARY_CANARY`, and it still requires the
existing master switch. Logs return `DETERMINISTIC_LOG_FACTS`; retrieval and
reranker return the deterministic ranking; similarity returns the exact
signature. Each disabled flag or unapproved activity reaches the same fallback
without changing the other activities. Reports and telemetry are kept on
rollback.

The bridge reads the aggregate from a configurable path, sanitizes it and
exposes `benchmark_restricted_pivot` without cases, chunks, paths or events. The
sensor `sensor.codex_pivot_rtx_restrito` keeps missing values as missing. The
**Pivot RTX — expansão restrita** card separates A/B/C/D, shows measurement
labels and uses pt-BR formatting. It does not mix benchmark with operational
telemetry, GPT usage or the number of inferences. The old schema of the
quality-first benchmark stays compatible and in a separate card.

## Stop criterion

Should we keep expanding Local AI? **Only in a restricted way.** Residual
extraction fully passed an independent holdout of 100 cases and justifies a
cautious canary. The generative log summary lost to the deterministic
extractor. Embeddings improved ranking averages, but missed most critical files
and failed the non-negotiable gate. So there is no basis for a new broad
bake-off, larger models, an Ollama update, fine-tuning, a verifier cascade, an
operational index or semantic error similarity.

## Limitations

- Extraction passed on new and independent data, but synthetic and limited to
  100 promotion cases; the real canary was not run.
- The log datasets are sanitized/synthetic, not private production logs.
- Context tokens and reduction are estimated; direct GPT, final GPT quality and
  billed tokens were neither run nor measured.
- Retrieval represents the Git history at the initial SHA and not every
  possible distribution of future tasks, although the cases are
  snapshot-consistent.
- There was no embedding challenger or compatible reranker already installed;
  no external installation or runtime update was done.
- The first retrieval harness caused transient pressure on the host before the
  batch fix. The canonical run ended stable, but that occurrence limits claims
  about the scalability of a future index.
- Error similarity was correctly skipped; no semantic quality metric was
  produced.
- Latency was measured, but not used as a promotion gate, per the contract.

## Public artifacts

- [residual structured extraction](benchmarks/local-ai-restricted-pivot/structured-extraction-promotion/report.en.md);
- [factual log validation](benchmarks/local-ai-restricted-pivot/summarize-log-validation/report.en.md);
- [retrieval and reranking](benchmarks/local-ai-restricted-pivot/retrieval-reranking/report.en.md);
- [error similarity](benchmarks/local-ai-restricted-pivot/error-similarity/report.en.md).
