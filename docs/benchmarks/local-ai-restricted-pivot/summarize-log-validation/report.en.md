# Factual validation of `summarize-log`

[Português (primary)](report.md) · [English](report.en.md)

Decision: `DETERMINISTIC_ONLY`. The local summary preserved 100.00% of the critical facts and reached an incremental reduction of -49.87% against the deterministic extractor.

Rejected results use the deterministic output and count zero avoided tokens. The benchmark does not change operational telemetry.

Limitations: sanitized/synthetic logs, estimated context tokens and direct GPT not run.
