# Retrieval and reranking with the RTX

[Português (primary)](report.md) · [English](report.en.md)

Decision: `NOT_DEMONSTRATED`. On the holdout of 150 snapshot-consistent cases, the hybrid reached critical recall@10 of 25.56%, MRR@10 0.1466 and nDCG@10 0.1896.

No path is generated: every ranking uses only chunks from the Git snapshot. No persistent index was created before the gate.

Limitations: historical Git workload; no challenger installed or compatible reranker; estimated tokens. The first harness put pressure on resources and was replaced by batches before the canonical run.
