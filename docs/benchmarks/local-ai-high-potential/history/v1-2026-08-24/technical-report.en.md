# RTX benchmark of high-potential activities — 2026-08-24

[Português (primary)](technical-report.md) · [English](technical-report.en.md)

## 1. Executive verdict

The RTX must not be promoted for any activity evaluated besides
`summarize-log`. `qwen2.5-coder:14b` produced usable context in 27 of the 70
attempted tasks (38.6%), but 43 required fallback and 25 had a critical
omission or hallucination. The deterministic method passed 100/100 cases with
p50 latency below 1 ms. All five classes get `DETERMINISTIC_FIRST`, with Local
AI disabled in production.

The 88,748 estimated avoided tokens represent only accepted results in the
counterfactual. They are neither operational nor billable savings: GPT-5.6 was
not called and the quality of its final answer was not measured.
`summarize-log` was excluded from all main totals.

## 2. Activities discovered and tested

The router recognizes `review-diff`, `inspect-files`, `classify-error`,
`analyze-tests`, `summarize-document`, `summarize-memory` and `summarize-log`.
There were no implementations of their own for the other requested names; they
were added only to the harness.

| Requested name | Real name | Implementation | Input/output | Eligibility and validation | Fallback/telemetry |
| --- | --- | --- | --- | --- | --- |
| `extract-structured` | `benchmark:extract-structured` | `high_potential_benchmark.py::local_prompt` and `deterministic_extract` | test, diff, command, metric, document or event → one of six schemas | benchmark 800–6,000 tokens; schema, F1, values, names and paths | direct GPT; isolated event; class `structured_extraction` |
| `classify-task` | `benchmark:classify-task` | `local_prompt` and `deterministic_classify` | task → labels, eligibility, review, abstention and confidence | benchmark only; accuracy, macro-F1, critical route and unsafe false positive | direct GPT; class `classification` |
| `classify-diff` | `benchmark:classify-diff` | same implementation | diff → same schema | same | same |
| `triage-files` | `inspect-files` in production; alias in the benchmark | production in `local-ai.py::response_format/run_analysis`; benchmark in `local_prompt` | task/candidates → files, full-context and confidence | production not beneficial; precision@k, recall@k, critical-file recall and MRR | direct GPT; class `file_selection` |
| `select-context` | `inspect-files` in production; alias in the benchmark | same implementation | inventory → same schema | same | same |
| `cluster-errors` | approximation `classify-error`; cluster in the benchmark | `local_prompt` and `deterministic_cluster` | records/noise → clusters, representative and cause | benchmark only; pairwise F1, purity, merge/split and cause | direct GPT; class `error_clustering` |
| `deduplicate-errors` | approximation `classify-error`; dedupe in the benchmark | same implementation | same records → same schema | same | same |
| `summarize-diff` | `review-diff` in production; factual summary in the benchmark | production in `local-ai.py::response_format/run_analysis`; benchmark in `local_prompt` | diff → `observed`, `inferred`, `unknown` | production not beneficial; schema, precision, critical facts and extractive evidence | direct GPT; class `diff_summary` |

The model of every inference was `qwen2.5-coder:14b`. Every event holds
`execution_mode: benchmark`, `benchmark_run_id` and
`excluded_from_production_metrics: true`. The bridge reads only the sanitized
aggregate; answers and inputs are not persisted.

## 3. Dataset

- 100 cases, 20 per class.
- 70 real ones anonymized/derived from paths, symbols, contracts and public
  formats of the repository; 30 deterministic synthetic ones.
- 60 calibration cases and 40 holdout cases.
- 30 small or ineligible cases stayed in the global denominator.
- Frequency weights: extraction 1.20; classification 1.40; selection 1.10;
  errors 0.80; diff 1.00. Small cases get half the weight.

The dataset is in
[`local-ai-research/benchmarks/high-potential/`](../../../../../local-ai-research/benchmarks/high-potential/README.md)
and is reproduced by `python3 scripts/local-ai/high_potential_dataset.py --check`.

## 4. Global results

| Metric | Result | Basis |
| --- | ---: | --- |
| Tasks evaluated / eligible | 100 / 70 | harness/deterministic rule |
| Local inferences | 86 | measured; includes 16 local-only arms |
| Outputs accepted / rejected | 27 / 43 | schema and ground truth |
| Fallbacks / useful RTX rate | 43 / 38.6% | measured |
| Baseline / routed / avoided tokens | 237,627 / 148,879 / 88,748 | estimated as bytes/4 |
| Savings by tokens / frequency | 37.3% / 34.6% | sum and declared weights |
| Savings in the eligible stratum | 38.2% | estimated |
| Latency p50 / p95 | 5.184 s / 28.774 s | measured |
| Cumulative delta / tokens per additional second | 513.553 s / 172.812 | measured/estimated |
| Critical errors | 25 | deterministic ground truth |
| GPU observed | 86/86 inferences | remote sampler |
| GPU / VRAM / power peak | 100% / 11,768 MiB / 185.45 W | measured |

Calibration: 39 attempts, 16 accepted, 13 critical errors and 52,937 estimated
avoided tokens. Holdout: 31 attempts, 11 accepted, 12 critical errors and
35,811 estimated avoided tokens. No prompt or threshold was changed between the
sets.

## 5. Results per activity

| Activity | Cases | Quality | Useful RTX | Savings | Fallback | p50/p95 | Decision |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Structured extraction | 20 | 90.3% | 56.2% | 57.7% | 43.8% | 5.721/9.796 s | `DETERMINISTIC_FIRST` |
| Classification | 20 | 21.4% | 0.0% | 0.0% | 100.0% | 3.832/8.561 s | `DETERMINISTIC_FIRST` |
| File selection | 20 | 87.3% | 37.5% | 44.9% | 62.5% | 5.186/7.423 s | `DETERMINISTIC_FIRST` |
| Error clustering | 20 | 75.0% | 75.0% | 68.5% | 25.0% | 5.118/7.167 s | `DETERMINISTIC_FIRST` |
| Factual diff summary | 20 | 0.0% | 0.0% | 0.0% | 100.0% | 28.740/30.868 s | `DETERMINISTIC_FIRST` |

Critical metrics:

- Extraction: schema 100%, critical recall 81.2%, F1 90.3%, numeric
  preservation 100%, seven invented fields and three omitted.
- Classification: accuracy 0%, macro-F1 18.2%, critical route recall 85.7%,
  four false positives and four false negatives of eligibility.
- Selection: precision@k 100%, recall@k/critical-file recall 79.2%, MRR 1.0 and
  12 critical files omitted. The hybrid raised acceptance from 12.5% to 37.5%,
  still below the threshold.
- Errors: pairwise F1 75.0%, purity 93.8%, four critical false merges and cause
  preservation of 83.3%.
- Diffs: schema 25%, factual precision/critical recall 0%; six answers were
  invalid JSON.

## 6. Deterministic comparison

The deterministic scenario hit 100/100 ground truths, a mean score of 1.0 and
p50 below 1 ms. Parsers/regex were better at extraction; static rules at
classification; contract search/mapping at selection; normalization/signature
at clustering; and `git diff` plus observable rules at the summary.

Hybrid reranking improved selection, but did not eliminate critical omissions.
It may stay only as an offline experiment over already safe candidates.

## 7. Errors and inconsistencies

- 25 cases with a critical omission or hallucination.
- Seven invented and three omitted fields in extraction.
- Eight wrong eligibility classifications and macro-F1 of 18.2%.
- 12 omissions of critical files and four merges of different causes.
- Six diff answers with invalid JSON and no accepted factual summary.
- 37 candidates reduced tokens, but were rejected for quality; all of them
  counted zero useful savings.
- No missing sampler became zero; the 86 real inferences were `observed`.
- The 20 adversarial scenarios passed as guardrail simulations.

## 8. Recommended configuration

```yaml
activities:
  - activity: extract-structured
    decision: DETERMINISTIC_FIRST
    model: qwen2.5-coder:14b
    minimum_input_tokens: 800
    maximum_input_tokens: 6000
    confidence_threshold: 0.90
    required_validation: true
    fallback: gpt-direct
    production_enabled: false
    reason: perfect parser; RTX omitted and invented critical fields
  - activity: classify-task-and-diff
    decision: DETERMINISTIC_FIRST
    model: qwen2.5-coder:14b
    minimum_input_tokens: 800
    maximum_input_tokens: 6000
    confidence_threshold: 0.90
    required_validation: true
    fallback: gpt-direct
    production_enabled: false
    reason: macro-F1 0.182 and zero usable outputs
  - activity: triage-files-and-select-context
    decision: DETERMINISTIC_FIRST
    model: qwen2.5-coder:14b
    minimum_input_tokens: 800
    maximum_input_tokens: 6000
    confidence_threshold: 0.90
    required_validation: true
    fallback: gpt-direct
    production_enabled: false
    reason: 12 critical files omitted; hybrid failed in 62.5%
  - activity: cluster-and-deduplicate-errors
    decision: DETERMINISTIC_FIRST
    model: qwen2.5-coder:14b
    minimum_input_tokens: 800
    maximum_input_tokens: 6000
    confidence_threshold: 0.90
    required_validation: true
    fallback: gpt-direct
    production_enabled: false
    reason: four false merges; perfect deterministic signature
  - activity: summarize-diff
    decision: DETERMINISTIC_FIRST
    model: qwen2.5-coder:14b
    minimum_input_tokens: 800
    maximum_input_tokens: 6000
    confidence_threshold: 0.95
    required_validation: true
    fallback: gpt-direct
    production_enabled: false
    reason: zero useful outputs, schema 25% and p95 of 30.868 s
```

## 9. Changes made

- Harness, generator, fixtures, schemas, validators, tests and artifacts in
  `scripts/local-ai/` and `docs/benchmarks/local-ai-high-potential/`.
- Separate Make targets for unit, integration, simulated, local-ai and
  dashboard.
- The bridge exposes only the sanitized summary, separate from operational
  telemetry.
- Sensor `sensor.codex_benchmark_rtx_alto_potencial` and a card in the `uso-rtx`
  view, with basis measured/estimated/simulated/insufficient_sample and pt-BR
  numbers.

## 10. Reproducible validations

```bash
make benchmark-local-ai-high-potential-unit
make benchmark-local-ai-high-potential-integration
make benchmark-local-ai-high-potential-simulated
make benchmark-local-ai-high-potential-dashboard
make benchmark-local-ai-high-potential-local-ai
```

`make benchmark-local-ai-high-potential` runs the five stages sequentially,
with `run-resource-safe.sh` and a preflight before the real battery.

## 11. Limitations

- Measured: RTX inference, Ollama tokens, latency, GPU/VRAM/power, schemas and
  metrics against ground truth.
- Estimated: GPT tokens as bytes/4 and deltas.
- Simulated: direct GPT arm, unavailability, timeout, retry, missing sampler
  and duplicate `job_id`.
- Not tested: GPT-5.6 call/final quality, real monetary cost, operational
  traffic and alternative local models.

The weights are declared and do not come from private conversations. The result
authorizes keeping the profiles disabled, not proving future impossibility.

## 12. Artifacts

- [Markdown report](report.en.md)
- [JSON result](latest.json)
- [Per-case CSV](cases.csv)
- [Confusion matrix](classification-confusion-matrix.csv)
- [Per-activity table](activity-table.csv)
- [Benchmark events](events.jsonl)

The JSON holds the hashes and the `benchmark_run_id`
`7cfc9f52-17f3-4eb7-94ce-4faf0a9fba9b`. No prompt, input or local answer was
persisted in the result artifacts.
