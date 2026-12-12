# Local AI benchmark — high-potential activities (schema v2)

[Português (primary)](report.md) · [English](report.en.md)

Original run: `7cfc9f52-17f3-4eb7-94ce-4faf0a9fba9b` · model `qwen2.5-coder:14b` · recomputed artifact: `True`.

## 1. Revised executive verdict

In the five activities evaluated besides `summarize-log`, the RTX showed it can produce usable outputs in some cases, but did not show an incremental operational advantage over the deterministic baseline.

Of the 70 tasks sent to the local AI, 27 produced output accepted and selected in the benchmark, with a validated reduction of estimated context. That is 38.57% of attempts and 27.00% of the 100 cases. There were 43 fallbacks and 86 inferences.

The 37.35% reduction is estimated for a simulated direct-GPT scenario; it does not represent billed tokens, financial savings or a measured reduction in real GPT-5.6 calls. No activity was promoted.

## 2. Methodology and measurement bases

- **MEASURED:** local inference, local latency, Ollama tokens and GPU telemetry of the original run.
- **ESTIMATED:** GPT tokens by the approximation `UTF-8 bytes / 4`.
- **SIMULATED:** direct GPT execution; no real GPT-5.6 call took place.
- **NOT TESTED:** final quality, billing and latency of GPT-5.6.
- Ground truth: `INSUFFICIENT_EVIDENCE`. It was frozen before the inferences, but there is no versioned evidence of independent annotation or review.

## 3. Denominators

| Scope | Total cases | Eligible | RTX attempts | Inferences | Accepted | Useful rate among attempts | End-to-end coverage | Fallback |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Global | 100 | 70 | 70 | 86 | 27 | 38.57% | 27.00% | 43 |

| Activity | Total cases | Eligible | RTX attempts | Inferences | Accepted | Useful rate among attempts | End-to-end coverage | Fallback | Decision |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| structured_extraction | 20 | 16 | 16 | 16 | 9 | 56.25% | 45.00% | 7 | DETERMINISTIC_FIRST |
| classification | 20 | 14 | 14 | 14 | 0 | 0.00% | 0.00% | 14 | DETERMINISTIC_FIRST |
| file_selection | 20 | 16 | 16 | 32 | 6 | 37.50% | 30.00% | 10 | DETERMINISTIC_FIRST |
| error_clustering | 20 | 16 | 16 | 16 | 12 | 75.00% | 60.00% | 4 | DETERMINISTIC_FIRST |
| diff_summary | 20 | 8 | 8 | 8 | 0 | 0.00% | 0.00% | 8 | DETERMINISTIC_FIRST |

## 4. Critical errors

The legacy field `critical_errors=25` counted unique cases with at least one critical flag, not occurrences. The recomputation finds 32 categorical occurrences in 25 cases; per-case rate among attempts: 35.71%; occurrences per inference: 0.3721.

An occurrence is a `critical_omission` or `critical_hallucination` flag. An extra hybrid inference does not create another case. The v1 artifact did not keep complete validations for every local-only inference; so `local_inferences_with_critical_error` stays unavailable.

## 5. Comparison with the best baseline

The deterministic arm had a valid schema in 100/100, quality acceptance in 100/100, exact match in 40/100 and 0 unsupported cases. These values measure consistency with fixtures whose ground truth is `INSUFFICIENT_EVIDENCE`.

| Activity | RTX quality | Baseline quality | RTX p50 | Baseline p50 | RTX fallback | Operational advantage |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| structured_extraction | 0.9031 | 1.0000 | 5.721s | 0.000s | 43.75% | `false` |
| classification | 0.2143 | 1.0000 | 3.832s | 0.000s | 100.00% | `false` |
| file_selection | 0.8726 | 1.0000 | 5.186s | 0.000s | 62.50% | `false` |
| error_clustering | 0.7500 | 1.0000 | 5.118s | 0.000s | 25.00% | `false` |
| diff_summary | 0.0000 | 1.0000 | 28.740s | 0.000s | 100.00% | `false` |

No activity beat the best baseline under the documented criteria.

## 6. Adversarial cases

The guardrails detected and handled correctly 20/20 simulated adversarial scenarios. The model was not run in these checks; model outputs accepted/rejected: 0/0.

## 7. Operational policy

Authorized flow: `deterministic method → validation → direct GPT when ambiguous, unsupported or insufficient`. Shadow mode does not change the output used by the system nor count operational savings.

| Activity | Local AI | Unresolved fallback | Decision |
| --- | --- | --- | --- |
| structured_extraction | shadow | gpt-direct | DETERMINISTIC_FIRST |
| classification | disabled | gpt-direct | DETERMINISTIC_FIRST |
| file_selection | shadow | gpt-direct | DETERMINISTIC_FIRST |
| error_clustering | shadow | gpt-direct | DETERMINISTIC_FIRST |
| diff_summary | disabled | gpt-direct | DETERMINISTIC_FIRST |
| summarize_log | separate | separate | SEPARATE_BENCHMARK |

## 8. Limitations

There was no real GPT-5.6 call. The independence of the ground truth was not proven. The v1 artifact kept neither the raw local output nor violations for all 86 inferences, which prevents rebuilding a per-inference rate. The recomputation did not change dataset, prompts, model or validation logic and did not rerun the RTX.

## 9. Artifacts and hashes

Schema `2`; dataset `321e9ee4aae5c6df2da714797b1c22bd711fd1cc1d90657dcdbc4cbe6c8872dc`; ground truth `d7ea4ea564276c9df93c886401f75d873853bf7e3ba95da5bc1fa6d2f35751fa`; current schemas `4f459fd7e0b4282fb19aee71dbc9c2e4af7bf232bd2d627ed7cb150e94ca099a`; schemas at run time `431fd5afd048a2ec7ba97f5b84bd3196057d6b69c72950aed32a7a66f0f2fa48`; rebuilt prompts `f3fdd9b0f1bf3a6ac702ff5be840798263e6bc998dc4e3735ac883b0e12d1f5f`; rebuilt model configuration `5a0fb6add3eae6f5292adfc96f8cd80530eee5182c379d2788299db9a2ee1aee`.

v1 inference implementation `5df9c1d830a4b278431426aff6f2d98fc0daaffa882d3d6d6df8e8cf59b7f782`; recomputation implementation `61ec8f941c83b267e239e232919b61094dabffe5b1a98dd9b018bae5eab28f76`. The basis of each hash is in `artifact_hash_basis`.

v1 artifact preserved at `docs/benchmarks/local-ai-high-potential/history/v1-2026-08-24/latest.json`. `results_recomputed_from_existing_raw_artifacts=true`.
