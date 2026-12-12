# Residual structured extraction canary

[Português (primary)](README.md) · [English](README.en.md)

This folder records only sanitized, aggregated evidence of the controlled
operational activation of 2026-08-25. The canary covers only
`structured_extraction` residuals, uses `qwen2.5-coder:14b`, a stable 10%
cohort, fail-closed validation and direct GPT fallback.

The repository defaults remain disabled, with rollout 0. The 10% activation
belongs to the private runtime and is not versioned. Probes, benchmarks and
production traffic are counted separately; the 21 probes in this package do not
change the operational sample.

Files:

- [`readiness.json`](readiness.json): readiness checks and decision limits;
- [`canary-config.json`](canary-config.json): public configuration, declared
  override and effective value, without revealing the private file;
- [`smoke-results.json`](smoke-results.json): probe results and aggregated RTX proof;
- [`latest-operational-summary.json`](latest-operational-summary.json): sanitized snapshot produced by the audit;
- [`report.md`](report.md): human report produced by the same audit.

Detailed events stay in local storage ignored by Git. Inputs, outputs, private
paths, reversible identifiers, credentials and extracted content are forbidden
in these artifacts.

To renew the operational snapshot without running inference:

```bash
make local-ai-structured-extraction-canary-audit
```

The initial state is `CANARY_ACTIVE_INSUFFICIENT_OPERATIONAL_SAMPLE`. No
progression gate can be approved before 100 audited real attempts; until then,
the decision is `KEEP_AT_10_PERCENT`.
