# Local AI benchmark — high-potential activities

[Português (primary)](report.md) · [English](report.en.md)

Run: `7cfc9f52-17f3-4eb7-94ce-4faf0a9fba9b` · model `qwen2.5-coder:14b` · mode `benchmark`.

`summarize-log` was excluded from the main metric and no activity was enabled in production.

## Scenarios and measurement

- Scenario A (direct GPT): simulated/estimated context and tokens; there was no paid call to GPT-5.6.
- Scenario B (RTX): inference, Ollama tokens, latency and GPU measured; the accepted result is the context that would go on to GPT.
- Scenario C (deterministic): parser, rules, search/ranking or signatures run and compared to the same ground truth.

## Dataset

100 cases: 70 anonymized real ones and 30 synthetic; 60 for calibration and 40 for holdout.

## Global result

100 cases were evaluated; 70 tried the RTX, 27 were accepted and 43 used the fallback.
Useful RTX rate: 38.6%. Savings weighted by the sum of tokens: 37.3%; savings weighted by the declared frequency: 34.6%.
Baseline: 237627 tokens; routed: 148879; avoided: 88748. Fallback: 61.4%; critical errors: 25. Latency p50/p95: 5.184s/28.774s.

## Per activity

| Activity | Cases | Quality | Useful RTX | Savings | Fallback | p50 | p95 | Decision |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| structured_extraction | 20 | 90.3% | 56.2% | 57.7% | 43.8% | 5.721s | 9.796s | DETERMINISTIC_FIRST |
| classification | 20 | 21.4% | 0.0% | 0.0% | 100.0% | 3.832s | 8.561s | DETERMINISTIC_FIRST |
| file_selection | 20 | 87.3% | 37.5% | 44.9% | 62.5% | 5.186s | 7.423s | DETERMINISTIC_FIRST |
| error_clustering | 20 | 75.0% | 75.0% | 68.5% | 25.0% | 5.118s | 7.167s | DETERMINISTIC_FIRST |
| diff_summary | 20 | 0.0% | 0.0% | 0.0% | 100.0% | 28.740s | 30.868s | DETERMINISTIC_FIRST |

## Objective metrics

- **structured_extraction:** `schema_validity=1.0`, `critical_field_recall=0.8125`, `critical_hallucinations=7`, `field_precision=0.8698`, `field_recall=0.9531`, `field_f1=0.9031`, `numeric_preservation=1.0`, `invented_fields=7`, `omitted_fields=3`.
- **classification:** `schema_validity=1.0`, `critical_field_recall=0.8571`, `critical_hallucinations=0`, `accuracy=0.0`, `label_precision=0.2857`, `label_recall=0.1905`, `label_f1=0.2143`, `critical_route_recall=0.8571`, `abstention_rate=0.7143`, `eligibility_false_positives=4`, `eligibility_false_negatives=4`, `unsafe_false_positives=0`, `macro_f1=0.1818`.
- **file_selection:** `schema_validity=1.0`, `critical_field_recall=0.375`, `critical_hallucinations=0`, `precision_at_k=1.0`, `recall_at_k=0.7917`, `critical_file_recall=0.7917`, `mean_reciprocal_rank=1.0`, `irrelevant_files=0`, `critical_files_omitted=12`.
  Hybrid versus local-only: acceptance 37.5% versus 12.5%; quality 0.8726 versus 0.7655.
- **error_clustering:** `schema_validity=1.0`, `critical_field_recall=0.75`, `critical_hallucinations=4`, `pairwise_precision=0.75`, `pairwise_recall=0.75`, `pairwise_f1=0.75`, `cluster_purity=0.9375`, `false_merges=4`, `false_splits=0`, `critical_false_merges=4`, `root_cause_preservation=0.8333`.
- **diff_summary:** `schema_validity=0.25`, `critical_field_recall=0.75`, `critical_hallucinations=0`, `factual_precision=0.0`, `critical_fact_recall=0.0`, `evidence_validity=1.0`, `unknown_recall=1.0`.

## Deterministic comparison

The deterministic scenario was accepted in 100/100 cases, with a mean score of 1.0000 and p50 latency below 1 ms.

## Recommended configuration

```yaml
- activity: structured_extraction
  decision: DETERMINISTIC_FIRST
  model: qwen2.5-coder:14b
  minimum_input_tokens: 800
  maximum_input_tokens: 6000
  confidence_threshold: 0.9
  required_validation: true
  fallback: gpt-direct
  production_enabled: false
  reason: The deterministic method reached equal or better quality with lower latency.
- activity: classification
  decision: DETERMINISTIC_FIRST
  model: qwen2.5-coder:14b
  minimum_input_tokens: 800
  maximum_input_tokens: 6000
  confidence_threshold: 0.9
  required_validation: true
  fallback: gpt-direct
  production_enabled: false
  reason: The deterministic method reached equal or better quality with lower latency.
- activity: file_selection
  decision: DETERMINISTIC_FIRST
  model: qwen2.5-coder:14b
  minimum_input_tokens: 800
  maximum_input_tokens: 6000
  confidence_threshold: 0.9
  required_validation: true
  fallback: gpt-direct
  production_enabled: false
  reason: The deterministic method reached equal or better quality with lower latency.
- activity: error_clustering
  decision: DETERMINISTIC_FIRST
  model: qwen2.5-coder:14b
  minimum_input_tokens: 800
  maximum_input_tokens: 6000
  confidence_threshold: 0.9
  required_validation: true
  fallback: gpt-direct
  production_enabled: false
  reason: The deterministic method reached equal or better quality with lower latency.
- activity: diff_summary
  decision: DETERMINISTIC_FIRST
  model: qwen2.5-coder:14b
  minimum_input_tokens: 800
  maximum_input_tokens: 6000
  confidence_threshold: 0.9
  required_validation: true
  fallback: gpt-direct
  production_enabled: false
  reason: The deterministic method reached equal or better quality with lower latency.
```

## Adversarial cases

20/20 guardrails passed in deterministic simulation.

## Limitations

The direct GPT arm uses a simulated context volume; GPT tokens are estimated as bytes/4. The quality of the final GPT-5.6 answer was not tested. The frequency weights are declared, not derived from private conversations. RTX inference, latency and the sampler are measured; the unavailability/timeout adversarial cases are simulated. There is no automatic promotion of the router.
