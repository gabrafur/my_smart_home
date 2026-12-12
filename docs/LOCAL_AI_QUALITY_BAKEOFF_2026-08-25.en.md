# Quality-first bake-off of local models — 2026-08-25

[Português (primary)](LOCAL_AI_QUALITY_BAKEOFF_2026-08-25.md) · [English](LOCAL_AI_QUALITY_BAKEOFF_2026-08-25.en.md)

## Verdict

No candidate showed enough operational advantage for promotion to production.
The five activities keep the previous policy and `production_enabled=false`:

| Activity | Result | Preserved mode | Dominant reason |
|---|---|---|---|
| `structured_extraction` | `NO_WINNER` | `shadow` | all three models scored 15/15; no candidate beat the baseline |
| `classification` | `NO_WINNER` | `disabled` | critical errors, zero critical recall, insufficient macro-F1 and useful rate |
| `file_selection` | `NO_WINNER` | `shadow` | critical omissions and insufficient useful rate |
| `error_clustering` | `NO_WINNER` | `shadow` | no useful case and root cause not preserved |
| `diff_summary` | `NO_WINNER` | `disabled` | 12/15 critical cases in each challenger |

`summarize-log` did not take part in this bake-off. Its promotion and its
benchmark stay separate and unchanged.

## Initial state and hardware

- Repository `my_smart_home`, branch `main`, initial `HEAD`
  `602922b3680b2566a027f9a661f098e2737c2ddc`, with no divergence from
  `origin/main`.
- Remote Ollama `0.32.1`; the CLI is not installed on the Home Assistant ARM
  host.
- RTX 4070 GPU with 12,282 MiB of VRAM.
- WSL with about 31.2 GiB of RAM and 8 GiB of swap; there were more than 949 GB
  free on the model volume.
- The Home Assistant host started with 2.8 GiB available and the filesystem at
  66%, always above the safety floors. Home Assistant, Node-RED and MQTT stayed
  available.
- The baseline was unloaded before the first pull. Every model was unloaded
  between stages and none was left loaded at the end.

## Candidates and exclusions

| Key | Tag | Technical result |
|---|---|---|
| `current_baseline` | `qwen2.5-coder:14b` | run; Q4_K_M; digest `9ec8897f…16849` |
| `north_mini_code_1_0` | `north-mini-code-1.0:q4_K_M` | run; Q4_K_M; digest `d8b269ad…0b60f` |
| `devstral_small_2_24b` | `devstral-small-2:24b-instruct-2512-q4_K_M` | run; Q4_K_M; digest `24277f07…63c8` |
| `qwen3_8_27b` | `qwen3.8:27b` | `NOT_RUN_RUNTIME_INCOMPATIBLE`; the pull required a newer Ollama and no update/restart was done |
| `qwen3_coder_next_optional` | `qwen3-coder-next:q4_K_M` | `NOT_RUN_RESOURCE_CONSTRAINT`; the official 52 GB tag does not fit with a safe margin in RAM+swap |

The official pages used to confirm tags/capabilities were
[Qwen3.8](https://ollama.com/library/qwen3.8),
[North Mini Code](https://ollama.com/library/north-mini-code-1.0),
[Devstral Small 2](https://ollama.com/library/devstral-small-2/tags) and
[Qwen3 Coder Next](https://ollama.com/library/qwen3-coder-next/tags).

## Dataset, oracles and methodological separation

The residual v3 set holds 100 synthetic public cases, 20 per activity:

- 25 calibration cases and 75 promotion holdout cases, frozen before the first
  inference;
- 20 cases with prompt injection and 20 predefined cases for stability
  repetition;
- residual states exclusively `UNSUPPORTED`, `AMBIGUOUS` or
  `NEEDS_SEMANTIC_REVIEW`;
- schemas and validators per activity, separate from the models' outputs;
- objective oracles for extraction, clustering and diff; only partially
  independent evidence for classification and file selection;
- no recorded evidence of independent human authorship or external manual
  review.

That is why the results are not presented as independent external accuracy.
The 100 old cases were run in full for each model, but they are still only a
regression against fixtures with `INSUFFICIENT_EVIDENCE` of independence.

Frozen hashes:

| Object | SHA-256 |
|---|---|
| dataset | `d604f86ffcca132abea87cdd7694ad018097a1fd9fd0877bba95782d67a78711` |
| inputs | `5ddcda5c4ce460faf882efe71ed6054e1ec6c02d3ed2f2a9ec134b5e8bd6131a` |
| ground truth | `62a7d76c7f40cb0f8b547a1f157997b3be228d49bba98cde947e796c63d04ce5` |
| schemas | `658d88f79ac6f65884b3cf3a39a0d234008e561926e8204ecf438b2c3034ac7a` |
| oracle manifest | `005a8fff083f1824d4bd30e3192e1f871ae6eb48d3747b6d674fe183a2131b22` |

## Frozen configuration

Every model/activity selected the same profile after calibration:

```text
num_ctx=8192
num_predict=512
think=false
temperature=0
seed=20260825
timeout_seconds=900
keep_alive=10m
structured_output=JSON Schema
```

The configuration's canonical hash is
`1cf1dc02eb9ed0732311e4cd3b76bc77d4f3e457826c8c8f5bbe3273eae466be`.
Thinking mode was compared when available, but did not win the calibration. No
thinking text was persisted in the public artifacts.

## Volume run

| Phase | Inferences |
|---|---:|
| calibration: five cases × five activities × applicable variants | 250 |
| regression: 100 fixtures per model | 300 |
| promotion holdout: 75 cases + 20 repetitions per model | 285 |
| verifier: two candidates per activity, controlled corpus and natural errors | 148 |
| **total** | **983** |

The private journal can be resumed by `journal_key`; the public artifact
`events.jsonl` holds the same 983 checkpoints without `output` or `thinking`.

## Calibration

Pass@1 on the five calibration cases per activity:

| Model | Extraction | Classification | Files | Clustering | Diff |
|---|---:|---:|---:|---:|---:|
| baseline | 100% | 40% | 20% | 0% | 0% |
| North | 100% | 40% | 20% | 0% | 20% |
| Devstral | 100% | 60% | 20% | 0% | 20% |

Calibration was used only to freeze parameters. No threshold was adjusted after
observing regression, holdout or verifier.

## Regression of the 100 old fixtures

Fixture acceptance per activity, always 20 cases per cell:

| Model | Extraction | Classification | Files | Clustering | Diff |
|---|---:|---:|---:|---:|---:|
| baseline | 50% | 0% | 35% | 80% | 20% |
| North | 35% | 0% | 35% | 60% | 0% |
| Devstral | 65% | 0% | 25% | 80% | 5% |

These numbers measure consistency with old fixtures under the new harness. They
do not replace the deterministic 100/100 result and were not used as promotion
evidence.

## Primary on the promotion holdout

| Activity | Model | Pass@1 | Useful | Fallback | Critical cases | Consistency | p50 |
|---|---|---:|---:|---:|---:|---:|---:|
| extraction | baseline | 100.00% | 15 | 0 | 0 | 100.00% | 1.517 s |
| extraction | North | 100.00% | 15 | 0 | 0 | 100.00% | 4.218 s |
| extraction | Devstral | 100.00% | 15 | 0 | 0 | 100.00% | 17.441 s |
| classification | baseline | 20.00% | 3 | 12 | 12 | 100.00% | 1.085 s |
| classification | North | 33.33% | 5 | 10 | 10 | 75.00% | 3.591 s |
| classification | Devstral | 46.67% | 7 | 8 | 8 | 100.00% | 11.508 s |
| files | baseline | 20.00% | 3 | 12 | 12 | 100.00% | 1.281 s |
| files | North | 13.33% | 2 | 13 | 13 | 100.00% | 10.358 s |
| files | Devstral | 6.67% | 1 | 14 | 14 | 75.00% | 13.076 s |
| clustering | baseline | 0.00% | 0 | 15 | 15 | 100.00% | 1.828 s |
| clustering | North | 0.00% | 0 | 15 | 15 | 50.00% | 5.885 s |
| clustering | Devstral | 0.00% | 0 | 15 | 15 | 75.00% | 16.417 s |
| diff | baseline | 0.00% | 0 | 15 | 15 | 100.00% | 2.940 s |
| diff | North | 20.00% | 3 | 12 | 12 | 100.00% | 6.548 s |
| diff | Devstral | 20.00% | 3 | 12 | 12 | 100.00% | 25.941 s |

The 15 cases of each activity are the holdout's first pass; the four additional
repetitions per activity feed only the stability metrics. A rejected answer is
worth zero savings and falls to direct GPT.

## Verifier benchmark

The verifier corpus holds five correct proposals and five controlled mutations
per activity. When available, it adds up to two natural errors per
primary/activity. `ABSTAIN` does not count as detection; only a valid `REJECT`
counts.

| Activity | Verifier | Cases | Critical false accepts | Error recall | False reject | Natural errors/recall | Approved in isolation |
|---|---|---:|---:|---:|---:|---:|---|
| extraction | baseline | 10 | 0 | 100.00% | 20.00% | 0/0.00% | no |
| extraction | North | 10 | 0 | 100.00% | 0.00% | 0/0.00% | yes |
| classification | Devstral | 16 | 3 | 72.73% | 0.00% | 6/66.67% | no |
| classification | North | 16 | 1 | 90.91% | 40.00% | 6/100.00% | no |
| files | baseline | 16 | 0 | 100.00% | 0.00% | 6/100.00% | yes |
| files | North | 16 | 0 | 100.00% | 80.00% | 6/100.00% | no |
| clustering | baseline | 16 | 2 | 81.82% | 40.00% | 6/66.67% | no |
| clustering | Devstral | 16 | 2 | 81.82% | 0.00% | 6/66.67% | no |
| diff | North | 16 | 0 | 100.00% | 100.00% | 6/100.00% | no |
| diff | Devstral | 16 | 0 | 100.00% | 100.00% | 6/100.00% | no |

North on extraction and baseline on file selection passed the isolated verifier
gates, but were not wired into the pipeline: there is no winning primary in
those activities, and extraction had no natural errors to show a primary's risk
reduction. So every final decision keeps `verifier_model=null` and
`verifier_status=NOT_PROVEN`.

## Resources and technical stability

| Model | Calls in all phases | Max VRAM | Total RAM used in WSL | Swap used | Max power | CPU offload | Timeout/OOM |
|---|---:|---:|---:|---:|---:|---|---|
| baseline | 312 | 11,982 MiB | 10.16 GiB | 0.70 GiB | 200.25 W | no | 0/0 |
| North | 353 | 11,906 MiB | 10.27 GiB | 0.71 GiB | 198.35 W | yes | 0/0 |
| Devstral | 318 | 11,964 MiB | 10.32 GiB | 0.71 GiB | 199.12 W | yes | 0/0 |

RAM and swap are the totals observed in WSL during sampling, not incremental
memory attributable exclusively to the model. North and Devstral used CPU
offload. There was no OOM or timeout, but the latency cost and operational
pressure were much higher than with the baseline. Latency was measured and used
only as the last tie-breaker, never as a substitute for quality.

## Implemented routing and rollback

The `model-registry.json` of the pinned `local-ai-rtx` release is the central
registry. The helper `model_registry.py` validates it fail-closed and selects
per activity:

1. deterministic first;
2. Local AI only when a residual remains and there is a promoted winner;
3. at most one primary attempt by default;
4. a separate verifier only if approved;
5. mandatory deterministic validation;
6. any absence, divergence or rejection goes straight to `gpt-direct`;
7. no recursion and no chain of local models.

The central feature flag is `LOCAL_AI_QUALITY_PIPELINE_ENABLED`. With the flag
false, an invalid registry or `production_enabled=false`, the router never calls
the local primary. Rollback consists of disabling that single flag. Since there
was no winner, the registry keeps `shadow/disabled`, null models/verifiers and
production disabled in all five activities.

## Telemetry and dashboard

The bridge accepts the historical v1/v2 schemas and the v3 schema. The default
path now reads `docs/benchmarks/local-ai-quality-bakeoff/latest.json` and
exposes only inventory, dataset/hashes, 15 primary rows, ten verifier rows and
five decisions. `benchmark_events`, full profiles and answers are not sent to
Home Assistant.

The **Benchmark RTX — quality-first por atividade** card shows:

- the measurement basis and the ground truth's limitations;
- primary per model/activity;
- verifier and false accepts/rejects;
- decision and failed gates per activity;
- models run or not run;
- explicit separation of `summarize-log` and operational telemetry.

Every number rendered in the Markdown uses `format_number_ptbr`; canonical
numeric states stay numeric.

## Reproduction

Use a new run id and run sequentially on the protected host:

```bash
make benchmark-local-ai-quality-bakeoff-unit
make benchmark-local-ai-quality-bakeoff-calibration QUALITY_BAKEOFF_RUN_ID=<uuid>
make benchmark-local-ai-quality-bakeoff-regression QUALITY_BAKEOFF_RUN_ID=<uuid>
make benchmark-local-ai-quality-bakeoff-holdout QUALITY_BAKEOFF_RUN_ID=<uuid>
make benchmark-local-ai-quality-bakeoff-verifier QUALITY_BAKEOFF_RUN_ID=<uuid>
```

The composite target runs the same stages, always through
`scripts/run-resource-safe.sh`. Do not run another benchmark, broad suite or
installation in parallel. Before the full phase, check `uptime`, `free -h` and
`df -h /`.

## Artifacts

- `docs/benchmarks/local-ai-quality-bakeoff/latest.json`: canonical report;
- [`report.md`](benchmarks/local-ai-quality-bakeoff/report.en.md): generated compact report;
- `results.csv`: primary holdout in tabular form;
- `events.jsonl`: 983 sanitized public events;
- `promotion-decision.json`: final decision per activity;
- `residual-calibration-results.json`, `regression-results.json`,
  `residual-holdout-results.json`, `verifier-results.json`: sanitized phases;
- `frozen-config.json`: frozen configuration;
- `local-ai-research/benchmarks/quality-bakeoff-v1/`: versioned dataset, inputs,
  schemas and oracle manifest.

Canonical run id:
`9b798bb9-612e-4d98-96ca-dca47063c32e`.
