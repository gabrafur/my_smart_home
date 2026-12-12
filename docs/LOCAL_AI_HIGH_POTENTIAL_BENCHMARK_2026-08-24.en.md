# RTX benchmark of high-potential activities — methodological review

[Português (primary)](LOCAL_AI_HIGH_POTENTIAL_BENCHMARK_2026-08-24.md) · [English](LOCAL_AI_HIGH_POTENTIAL_BENCHMARK_2026-08-24.en.md)

- Date of the original inference: 24/08/2026
- Published schema: `local-ai-high-potential-v2`
- Original run: `local-ai`, `qwen2.5-coder:14b`
Scope: five classes besides `summarize-log`

This report semantically replaces the v1 version. The earlier evidence was kept
in the [v1 historical directory](benchmarks/local-ai-high-potential/history/v1-2026-08-24/README.en.md).
The migration recomputed aggregates from the per-case results and the v1
events; it did not rerun the RTX and made no GPT-5.6 calls.

## 1. Revised executive verdict

In the five activities evaluated besides `summarize-log`, the RTX showed it can
produce usable outputs in some cases, but did not show an incremental
operational advantage over the deterministic baseline.

Of the 70 tasks sent to the local AI, 27 produced output accepted and selected
in the benchmark, with a validated reduction of estimated context. That is
38.57% of attempts and an end-to-end coverage of 27.00% of the 100 cases. The
other 43 attempts required fallback. The flow made 86 inferences, because the 16
eligible file selection cases compared the local-only arm with the hybrid one.

32 categorical occurrences of critical error were found in 25 unique cases: 21
omission flags and 11 hallucination flags, with both present in seven cases.
The v1 field `critical_errors=25` was in fact a count of cases, not of
occurrences.

The accumulated local latency was 513.553 s, with p50 of 5.184 s and p95 of
28.774 s. The deterministic arm was accepted by the fixtures in 100/100 cases,
with score 1.00 and p50 stored as 0.000 s. That result is consistency with the
current ground truth; its methodological independence was not proven.

The 37.35% reduction represents estimated GPT context in the simulated
scenario. It represents neither financial savings, billed tokens nor a measured
reduction in real GPT-5.6 calls. No activity was promoted to production.

## 2. Methodology, components and measurement bases

### Components and real names

| Class | Real activities | Evaluated implementation | Production |
| --- | --- | --- | --- |
| Structured extraction | `extract-errors`, `extract-diff-symbols`, `extract-commands`, `extract-metrics`, `extract-components`, `extract-telemetry` | `high_potential_benchmark.py::deterministic_extract`, `local_prompt` | not enabled |
| Classification | `classify-task`, `classify-diff` | `high_potential_benchmark.py::deterministic_classify`, `local_prompt` | not enabled |
| File selection | `triage-files`, `select-context`; existing alias `inspect-files` | `deterministic_file_selection`, `hybrid_file_source`; `local-ai.py::response_format` | not enabled |
| Error clustering | `cluster-errors`, `deduplicate-errors`; existing alias `classify-error` | `deterministic_cluster`; `local-ai.py::response_format` | not enabled |
| Factual diff summary | `summarize-diff`; existing alias `review-diff` | `deterministic_diff`; `local-ai.py::response_format` | not enabled |

`summarize-log` enters no denominator of this benchmark and keeps its separate
evaluation.

### Data flow and sources of truth

```text
dataset.jsonl + inputs.json
  → dataset expected_output
  → deterministic_output / run_local
  → evaluate_output + per-case schema
  → aggregate + reconcile_inference_events
  → latest.json / CSV / events.jsonl / report.md
  → sanitizeHighPotentialBenchmark
  → sensor.codex_benchmark_rtx_alto_potencial
  → uso-rtx panel
  → this report
```

The dataset is the source of the cases and the ground truth. Per-case results
and events are the evidence of the inferences. `aggregate` is the source of the
metrics; the reconciliation counts a `job_id` only once and flags identity
conflicts. The v2 `latest.json` is the published source. Bridge, sensor and
panel only sanitize, carry and show that subset; they do not recompute quality.

### Evidence classification

- **MEASURED:** local inferences of the v1 run, Ollama tokens, local duration
  and GPU/VRAM/power samples.
- **ESTIMATED:** GPT context tokens as `ceil(UTF-8 bytes / 4)`.
- **SIMULATED:** direct GPT and GPT-after-routing scenarios; GPT-5.6 was not
  called.
- **NOT TESTED:** final quality, latency, billing and real tokens of GPT-5.6.
- **RECOMPUTED:** v2 names, denominators, hashes and aggregates derived from
  the v1 evidence, without new inference.

Main v2 naming:

| v1 name | Main v2 name | Note |
| --- | --- | --- |
| `avoided_gpt_tokens` | `estimated_avoided_gpt_tokens` | estimate, not tokens measured in GPT |
| `token_savings_ratio` | `estimated_gpt_context_reduction_ratio` | simulated GPT scenario |
| `weighted_token_savings` | `estimated_weighted_gpt_context_reduction` | weighted by the sum of tokens |
| `useful_rtx_rate` | `useful_rtx_rate_among_attempts` | denominator: RTX attempted |
| nonexistent | `end_to_end_useful_coverage` | denominator: all cases |
| `critical_errors` | `cases_with_critical_error` | v1 counted cases, not occurrences |

The v1 names survive only inside `legacy_metric_aliases`, marked
`deprecated=true`; CSV, bridge and panel use the v2 names.

### Provenance and independence of the ground truth

Classification: `INSUFFICIENT_EVIDENCE` for the five classes.

Concrete evidence:

- `expected_output` is built by the fixtures of
  `high_potential_dataset.py::build_dataset`; the generator does not call the
  evaluated `deterministic_*` functions;
- the harness loads the files before running any arm and the current ground
  truth is frozen by the hash
  `d7ea4ea564276c9df93c886401f75d873853bf7e3ba95da5bc1fa6d2f35751fa`;
- generator, dataset and deterministic implementation were introduced together
  in commit `be11ce933f126ce5a11a759be21ba52ca9851ef3`, after the internal
  timestamp of the v1 run;
- there is no versioned evidence of authorship date, annotation protocol,
  manual reviewer or independent authorship;
- `manual_review_evidence` and `independent_authorship_evidence` stay `null`.

So it can be stated that the fixtures existed and were loaded before the
inferences, but not that they were created or reviewed independently of the
deterministic arm. The 100/100 result cannot be presented as an independent
quality comparison.

## 3. Global and per-activity denominators

| Scope | Total cases | Eligible | RTX attempts | Inferences | Accepted/useful | Useful rate/attempts | End-to-end coverage | Fallbacks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Global | 100 | 70 | 70 | 86 | 27 | 38.57% | 27.00% | 43 |
| Extraction | 20 | 16 | 16 | 16 | 9 | 56.25% | 45.00% | 7 |
| Classification | 20 | 14 | 14 | 14 | 0 | 0.00% | 0.00% | 14 |
| File selection | 20 | 16 | 16 | 32 | 6 | 37.50% | 30.00% | 10 |
| Error clustering | 20 | 16 | 16 | 16 | 12 | 75.00% | 60.00% | 4 |
| Factual diff summary | 20 | 8 | 8 | 8 | 0 | 0.00% | 0.00% | 8 |

Published formulas:

```text
useful_rtx_rate_among_attempts = 27 / 70 = 38.57%
end_to_end_useful_coverage = 27 / 100 = 27.00%
class_eligibility_rate = 70 / 100 = 70.00%
fallback_rate_among_attempts = 43 / 70 = 61.43%
inferences_per_attempted_case = 86 / 70 = 1.2286
```

The 30 ineligible cases stay in the end-to-end denominator and contribute zero
to useful coverage. An accepted output counts as useful only when it was
selected by the benchmark, reduced the estimated context and did not trigger
fallback.

Context of the simulated scenario:

| Metric | Value | Basis |
| --- | ---: | --- |
| Direct GPT context | 237,627 tokens | ESTIMATED/SIMULATED |
| Routed GPT context | 148,879 tokens | ESTIMATED/SIMULATED |
| Potentially avoided GPT tokens | 88,748 tokens | ESTIMATED |
| Estimated reduction weighted by tokens | 37.35% | ESTIMATED/SIMULATED |
| Estimated reduction weighted by frequency | 34.61% | ESTIMATED/SIMULATED |

The global reduction is `sum(baseline) - sum(routed)` divided by the sum of the
baseline; it is not a simple mean of per-task percentages.

## 4. Critical errors

| Metric | Value | Denominator/scope |
| --- | ---: | --- |
| Critical categorical occurrences | 32 | 21 omissions + 11 hallucinations |
| Cases with at least one critical error | 25 | 25/70 attempts = 35.71% |
| Occurrences per inference | 0.3721 | 32/86 inferences |
| Individual inferences with an error | unavailable | v1 did not keep the validation of the local-only arm |
| Rejected/partial/invalid outputs | 43 | 43/70 attempts = 61.43% |

An occurrence is a violation category (`critical_omission` or
`critical_hallucination`). A case may hold two occurrences. An inference is a
local call identified by `job_id`. A hybrid case may hold two inferences, but is
still one task. Rejection and fallback are results of the selected case, not new
occurrences.

Among the 43 fallbacks, 25 results were rejected with critical flags, 12 were
`partial` and six were `invalid` for JSON/schema. The six invalid ones have no
recoverable semantic flags in v1; they were not reclassified retroactively as
omissions.

## 5. Comparison with the best baseline

The deterministic arm produced a valid schema and passed the current gate in
100/100, had critical recall 1.00 and zero `unsupported`. Strict exact match was
40/100: 20 extractions and 20 diff summaries. Classification and selection add
`confidence`; clustering uses cause IDs/labels the evaluator treats as
equivalent, but different from the expected JSON. `accepted` does not mean just
valid JSON.

These numbers stay subject to `INSUFFICIENT_EVIDENCE` for the independence of
the ground truth.

| Activity | RTX quality | Baseline quality | RTX p50 | Baseline p50 | RTX fallback | Operational advantage |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Extraction | 0.9031 | 1.0000 | 5.721 s | 0.000 s | 43.75% | no |
| Classification | 0.2143 | 1.0000 | 3.832 s | 0.000 s | 100.00% | no |
| File selection | 0.8726 | 1.0000 | 5.186 s | 0.000 s | 62.50% | no |
| Error clustering | 0.7500 | 1.0000 | 5.118 s | 0.000 s | 25.00% | no |
| Factual diff summary | 0.0000 | 1.0000 | 28.740 s | 0.000 s | 100.00% | no |

`rtx_operational_advantage` can only be true when RTX quality is not below the
baseline, there is no critical error, there is a validated reduction, p50 is at
most 10 s, fallback is at most 10%, the ground truth is provably independent and
there is a benefit the baseline does not offer. No activity met the whole set.

Operational answer: **no, the RTX did not beat the best available method in any
of the five activities.**

## 6. Adversarial cases

The guardrails detected and handled correctly the 20 simulated adversarial
scenarios. That does not mean the model answered 20 cases correctly: this
battery ran deterministic guardrails, not model outputs.

```text
adversarial_scenarios_total = 20
adversarial_guardrails_passed = 20
adversarial_model_outputs_accepted = 0
adversarial_model_outputs_rejected = 0
```

## 7. Operational policy

Authorized flow:

```text
deterministic method → validation → direct GPT if ambiguous, unsupported or insufficient
```

Inserting the RTX as an intermediate fallback was not authorized. Shadow mode is
research only: it does not change the operational output and counts no savings.

| Activity | Decision | Local AI | Production | Unresolved fallback |
| --- | --- | --- | --- | --- |
| `structured_extraction` | `DETERMINISTIC_FIRST` | `shadow` | disabled | `gpt-direct` |
| `classification` | `DETERMINISTIC_FIRST` | `disabled` | disabled | `gpt-direct` |
| `file_selection` | `DETERMINISTIC_FIRST` | `shadow` | disabled | `gpt-direct` |
| `error_clustering` | `DETERMINISTIC_FIRST` | `shadow` | disabled | `gpt-direct` |
| `diff_summary` | `DETERMINISTIC_FIRST` | `disabled` | disabled | `gpt-direct` |
| `summarize_log` | `SEPARATE_BENCHMARK` | outside this benchmark | unchanged | outside this benchmark |

## 8. Limitations

- There were no real GPT-5.6 calls; tokens, routed context and GPT reduction are
  estimated and simulated.
- The independence of the ground truth was not proven.
- v1 stored neither raw local outputs nor the full validation of the 16
  local-only calls. Individual inferences with an error cannot be counted.
- Invalid cases without output do not allow rebuilding semantic violations; a
  missing flag does not prove the absence of an omission.
- The deterministic p50 of 0.000 s reflects the artifact's resolution/rounding,
  not literally zero latency.
- The recomputation changed neither dataset, inputs, prompts, model nor gate. A
  new inference is only justified if those elements change or if an independent
  ground truth is created.

## 9. Artifacts, schema and hashes

The schema went from v1 to v2 because denominators, provenance, errors and
measurement bases changed incompatibly. The bridge keeps reading v1, keeps
unknown fields as unavailable and does not derive critical cases from
occurrences.

v2 artifacts:

- [generated v2 report](benchmarks/local-ai-high-potential/report.en.md);
- `docs/benchmarks/local-ai-high-potential/latest.json`;
- `cases.csv`, `activity-table.csv`, `classification-confusion-matrix.csv`;
- `events.jsonl`;
- schema `local-ai-research/benchmarks/high-potential/schemas/report-v2.json`.

The hashes of the recomputed artifact are published in `artifact_hashes`. The
dataset stays `321e9ee4aae5c6df2da714797b1c22bd711fd1cc1d90657dcdbc4cbe6c8872dc`
and the ground truth stays
`d7ea4ea564276c9df93c886401f75d873853bf7e3ba95da5bc1fa6d2f35751fa`. The schema
hash of the v1 run is kept separately from the current set, which includes the
report's new schema. Prompt and model configuration hashes are rebuilt from
versioned functions/constants and get that basis explicitly in
`artifact_hash_basis`; they are not presented as fields v1 measured.

```text
results_recomputed_from_existing_raw_artifacts = true
benchmark_rerun_reason = null
ground_truth_provenance.status = INSUFFICIENT_EVIDENCE
```
