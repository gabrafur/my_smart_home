# Local AI benchmark — 2026-08-16 (updated 2026-08-24)

[Português (primary)](LOCAL_AI_BENCHMARK_2026-08-16.md) · [English](LOCAL_AI_BENCHMARK_2026-08-16.en.md)

Current decision: `qwen2.5-coder:14b` remains the installed generator. Runtime
1.3.3 promoted the extractive profile `deterministic-log-anchors-v1` only for
`summarize-log` with at least 3,000 tokens. All other operational profiles
remain disabled. The v4 suite promoted no model-based verifier. The historical
benchmark below explains the earlier choice of 7B. Later sections record each
reassessment.

Tested endpoint: `http://GPU_HOST:11435` (remote Ollama. The real address is in
private configuration). GPU: NVIDIA GeForce RTX 4070 with 12,282 MiB of VRAM.
The `local-ai-bounded-v1` suite uses four synthetic, non-sensitive cases:
diff review, test output, file excerpts, and log summarization. A case succeeds
only when the JSON conforms to the task schema.

| Model | Schemas | Aggregate throughput | Peak GPU | Peak VRAM | CPU offload | Decision |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| `qwen2.5-coder:1.5b-base` | 2/4 (50%) | 159.92 tok/s | 42% | 2,757 MiB | no | rejected due to unstable schema compliance |
| `qwen2.5-coder:7b` | 4/4 (100%) | 49.83 tok/s aggregate, 91–93 tok/s per case | 91% | 7,355 MiB | no | **selected** |
| `qwen3:8b` | 4/4 (100%) | 41.91 tok/s aggregate, 65–70 tok/s per case | 96% | 11,719 MiB | no | alternative with little VRAM headroom |
| `qwen3:14b` | 1/4 (25%) | 41.16 tok/s in the only valid case | 96% | 10,374 MiB | no | rejected due to unstable schema compliance |

The selection remained `qwen2.5-coder:7b`. It passed all schemas, was faster
than the other reliable candidate, and left roughly 4,927 MiB of headroom on
the RTX. No models were downloaded, removed, or modified.

Every `ollama ps` sample reported `100% GPU` with no CPU offload. The
dashboard metric for “OpenAI tokens avoided” estimates context reduction
(UTF-8 bytes divided by four on this host). It measures neither cost nor
tokens billed by OpenAI.

## Operational reassessment and repair — 2026-08-23

At first, the canonical preflight returned
`LOCAL_AI_UNAVAILABLE reason=endpoint_unreachable`, even though Windows, WSL,
and `ollama.service` were running. The persistent portproxy rule was correct,
but the Windows IP Helper service had not brought up the TCP listener.
Restarting that service in a detached task restored the endpoint. Restarting it
within the SSH session was unreliable because the connection closed partway
through the operation.

The durable repair is the versioned `recover-endpoint.mjs` helper, enabled
only in the machine's private configuration. On an MCP call, it can send
Wake-on-LAN and makes at most two idempotent attempts. It starts the existing
WSL/Ollama installation, reconciles only the portproxy for the exact address,
and restarts IP Helper in a detached task when necessary. It never installs
software, widens the firewall, creates a wildcard listener, or restarts the
host. Passive bridge polling does not trigger recovery.

The controlled test removed only the published rule, confirmed the endpoint
was inaccessible, and called the real MCP. Preflight restored publication
in 7.3 s and returned `LOCAL_AI_AVAILABLE`. The bridge reported availability
again. The temporary Windows task was removed after the test.

## Fresh benchmark — 2026-08-23

The same canonical suite ran all four installed models sequentially, without
downloading or removing models or permanently changing the active model.

| Model | Schemas | Aggregate throughput | Peak GPU | Peak VRAM | CPU offload |
| --- | ---: | ---: | ---: | ---: | --- |
| `qwen2.5-coder:1.5b-base` | 2/4 (50%) | 158.55 tok/s | 55% | 7,879 MiB | no |
| `qwen2.5-coder:7b` | 4/4 (100%) | 77.64 tok/s | 89% | 7,915 MiB | no |
| `qwen3:8b` | 4/4 (100%) | 49.03 tok/s | 94% | 8,991 MiB | no |
| `qwen3:14b` | 1/4 (25%) | 41.24 tok/s | 97% | 11,394 MiB | no |

The fresh result still favors `qwen2.5-coder:7b`, the fastest candidate with
4/4 schemas and the lowest peak VRAM among those candidates. The active
model was restored after the tests.

## A/B protocol for MCP

The effect of the RTX can be measured without changing the active model.
Run a paired, sequential test using only synthetic, non-sensitive fixtures.

1. Keep the primary model, reasoning effort, instructions, and output limit
   constant across isolated sessions.
2. Send raw deterministic output to the primary model in the control arm.
   Apply `local_ai_route` and `local_ai_compress_context` in the treatment arm
   and send only the structured JSON that MCP returns.
3. Alternate the order of the two conditions to reduce warm-up effects. Run
   the same cases for diffs, tests, file inventories, and logs.
4. Blindly assess retention of critical facts, correctness of conclusions, and
   fidelity to files and lines. Separately measure primary-model context
   tokens, local latency, total latency, failures, GPU, VRAM, and CPU offload.
5. Count a local failure as a treatment-arm failure without silently turning
   it into a success through fallback. Benchmarks remain excluded from the
   operational savings counter.

Conservative promotion criteria are 4/4 schemas in the benchmark, no critical
omissions, quality no more than five percentage points below the control,
at least 50% median context reduction, no more than 5% failures, no CPU
offload, and peak VRAM below 85% of the card. Run one condition at a time on
the residential host.

## A/B result — 2026-08-23

The control used raw content from four identical synthetic fixtures. Treatment
used only the JSON from real MCP calls, each with a `job_id`, recorded
telemetry, `100% GPU`, and no CPU offload. Token counts use the project's
context estimate (UTF-8 bytes divided by four), independent of billed tokens.

| Case with `qwen2.5-coder:7b` | Control | Treatment | Reduction | Local latency |
| --- | ---: | ---: | ---: | ---: |
| diff review | 2,012 | 418 | 79.2% | 6.046 s |
| test output | 2,655 | 276 | 89.6% | 4.253 s |
| file inventory | 2,181 | 234 | 89.3% | 3.590 s |
| application log | 3,165 | 106 | 96.7% | 3.218 s |
| **Total** | **10,013** | **1,034** | **89.7%** | **17.107 s** |

The reduction was 8,979 estimated tokens, with **measurable quality loss**.
The JSON met the schema in all four cases, but the review reversed the TTL
conversion, the inventory omitted a critical file, and the log summary retained
`CACHE_WRITE_TIMEOUT` only after a retry while still omitting the retry WARN and
other details. Only test analysis clearly retained all essential signals.
Schema compliance in 4/4 cases therefore cannot establish equivalent semantic
quality in 4/4 cases.

A temporary A/B with `qwen3:8b` reduced an estimated 10,013 tokens to 1,091
(89.1%). It interpreted the diff better, but was slower (28.679 s), needed a
second attempt for the file inventory, and also left the log summary incomplete.
This result prompted a deterministic gate and a second model-based verification.
Savings count only if the result passes both levels.

## A/B with a quality gate — 2026-08-23

The test installed and evaluated `qwen2.5-coder:14b` and `qwen3.5:9b` alongside
the previous 7B model. Each arm received the same four public fixtures. The
control sends 6,624 estimated raw context tokens. In treatment, output replaces
the control only when it preserves the required facts, scores at least 90% in
the fidelity verifier, and avoids at least 600 tokens. Discarded output uses
the full control context and therefore saves zero tokens.

| Model | Usable cases | Effective tokens sent to the primary model | Useful tokens avoided | Useful reduction | Local latency |
| --- | ---: | ---: | ---: | ---: | ---: |
| `qwen2.5-coder:7b` | 1/4 | 5,510 | 1,114 | 16.8% | 35.031 s |
| `qwen2.5-coder:14b` | **2/4** | **3,210** | **3,414** | **51.5%** | 80.239 s |
| `qwen3.5:9b` | 0/4 | 6,624 | 0 | 0% | 54.257 s |

The 14B model won despite higher latency. It preserved essential facts in the
test case (1,384 → 216 tokens, 1,168 useful tokens avoided) and the log case
(2,440 → 194 tokens, 2,246 useful tokens avoided). The diff and inventory were
rejected and produced no savings. The 14B model also passed 4/4 schema
benchmark cases with 36.77 tok/s aggregate, 94% peak GPU usage, 10,831 MiB of
VRAM, `100% GPU`, and no CPU offload. `qwen3.5:9b` failed to stabilize the JSON
contract and was rejected.

The current decision is to use `qwen2.5-coder:14b` and accept higher latency for
greater useful reduction. Reproduce the test with
`python3 scripts/local-ai/quality_ab.py --model <modelo>`. Benchmarks and A/B
tests are excluded from operational totals.

## A/B net of validation cost — 2026-08-23

After separating the tokens used by each verifier call, the test repeated the
same A/B with `qwen2.5-coder:14b`. Net useful savings for each approved result
now use the greater of zero and gross savings minus verifier input and output.
A discarded result still contributes zero savings. Its verification work
remains visible in the total cost of the gate.

| Metric | Result |
| --- | ---: |
| Approved, efficient cases | 1/4 |
| Control context | 6,624 tokens |
| Context actually sent to the primary model | 4,378 tokens |
| Gross savings on approved results | 2,230 tokens |
| Gate cost for the approved result | 693 local tokens |
| **Net useful tokens** | **1,537 tokens** |
| **Net useful reduction** | **23.2%** |
| Total work across all gates, including discarded results | 8,095 local tokens |
| Total local latency | 68.179 s |

Only `summarize-log` was used. Its 2,230 gross tokens minus the gate's 693
tokens gave 1,537 net useful tokens. `review-diff`, `analyze-tests`, and
`inspect-files` were discarded and therefore saved zero. The previous 51.5%
result measured the approved delta before deducting the verifier and should
no longer be used as the current rate. This self-evaluated run achieved 23.2%
across the suite without providing independent evidence. The conservative gate
remains mandatory because three quarters of the cases failed to produce reliable,
economical context.

## Offline benchmark v3 with an independent verifier — 2026-08-24

The executable was corrected to distinguish the compression benchmark from an
end-to-end Codex A/B test. It now records fixture and prompt hashes, the counting
method, the generator and verifier, repetitions, per-task results, the usable
result rate, token-weighted reduction, and the median per attempt. Neither arm
runs the primary model. The `end_to_end_primary_model_evaluated: false` field
makes that limitation explicit.

The v3 suite ran all four fixtures three times, sequentially. The generator
was `qwen2.5-coder:14b`, and the independent verifier was `qwen3:8b`. Both
were already installed. Temporary telemetry kept all 12 observations outside
operational totals.

| Metric | Result |
| --- | ---: |
| Observations | 12 |
| Approved, efficient results | 0/12 |
| Control context | 19,872 estimated tokens |
| Total work across gates | 21,516 local tokens |
| Net useful tokens | 0 |
| Weighted useful reduction | 0.0% |
| Median per attempt | 0.0% |
| Total local latency | 298.245 s |

The independent verifier rejected all observations, including the three
`summarize-log` cases. The previous 23.2% remains a historical result from a
run in which the same model acted as generator and verifier. It cannot predict
operational savings or substantiate quality independently. `qwen3:8b` was
also excluded from operational verification because enabling it would send
every result to fallback. The configured generator remained in place, and each
operational use still depends on the conservative gate and counts zero savings
when discarded.

### Operational verification of the context limit

After the A/B, a real diff review ran on 73,435 characters. The endpoint stayed
available and `qwen2.5-coder:14b` used 100% GPU, but the two generations in each
attempt were rejected before reaching the verifier. The helper could present
only 12,000 characters to the model. The attempts saved zero tokens and showed
that estimating the benefit across the entire raw diff was incorrect.

The router therefore began classifying `review-diff`, `inspect-files`, and
`summarize-document` above an estimated 3,000 tokens as
`LOCAL_AI_NOT_BENEFICIAL`. `summarize-memory` has a 6,000-token ceiling. The
caller must partition larger inputs deterministically. For logs, errors, and
tests, signal filtering now scans the raw body before applying the cutoff. This
preserves actionable lines without claiming to have analyzed arbitrarily omitted
content in the middle. Because `review-diff`, `inspect-files`, and
`analyze-tests` produced no reliable net result in this suite, operational
routing marks them `task_quality_not_validated`. `LOCAL_AI_FORCE=1` remains
reserved for the next diagnostic round. Known rejections no longer consume GPU
time or appear as missed RTX opportunities.

## Strict baseline and offline benchmark v4 — 2026-08-24

Telemetry was frozen before the changes with 302 calls and hash
`13b4ace5d25a250752e0cafd5e0ce7f8c51b4f4a10c8b8bdd475dc789255b1bb`.
Of 260 operational attempts, 146 succeeded technically, 95 were rejected on
quality, 15 failed, and four produced a faithful candidate with no net gain.
Eight passed the quality gate, but only one had a measured gate cost.
It yielded 2,234 gross tokens minus 691 gate tokens, or 1,543 provisional
tokens. The CLI call contained no evidence that the result replaced the
context delivered to the primary model. The strict operational baseline is
therefore **zero**.

Schema 18 now distinguishes savings approved by the gate from savings actually
used. Confirmed use requires a successful, measured, untruncated job, approval
by an independent verifier, and origin in `PostToolUse`, which withholds raw
output and delivers the structured context. The CLI, benchmarks, direct MCP,
and historical jobs without this link remain auditable and claim zero
confirmed operational savings.

Before the A/B, an isolated calibration ran 16 decisions per verifier,
alternating four positive and four negative candidates over two repetitions.

| Verifier | False acceptances | False rejections | Accuracy | Gate tokens | Median |
| --- | ---: | ---: | ---: | ---: | ---: |
| `qwen3:8b` | 0 | 4 | 75.0% | 6,419 | 3.829 s |
| `qwen3.5:9b` | 0 | 6 | 62.5% | 7,874 | 5.402 s |
| `qwen3:14b` | 0 | 0 | 100.0% | 6,532 | 4.710 s |

The v4 A/B used eight fixed fixtures, four development fixtures and four
holdouts, with two repetitions, an alternating deterministic order, identical
parameters, and the same `qwen2.5-coder:14b` generator. The fixture hash was
`3ad658b714c5c9498a091c49ac19a93c7553924e72c682ac62e6cb9ffee53839`.
The deterministic oracle remained separate from the model gate so false
acceptances and false rejections were observable.

| Run artifact | SHA-256 |
| --- | --- |
| Prompts | `9e8ba44add7f523bc74667e4bfe56cca7261a3d57512e80c3f67a30075d8b34e` |
| Helper | `5f876abc8ba0650cac559192e6fea21fe534e5ddd40fb3c6ef1c8f9f4011f4af` |
| Harness | `157d011bf7008e0f0452e116c23511dceb2284f76ec8f5846db0ac2ee5bfbd4e` |
| Router | `eaffb2ae9e8ca5c9aef1fa93b6074ab2e35eb7721f32d2b5c6375c667bff1a3f` |

After measurement, the router was deliberately updated to incorporate the
result. It introduced a 3,000-token minimum for logs, a preliminary check
before preflight, and bypass without inference when no independent verifier
is available. The hashes above identify the observed run. Runtime `1.3.2`
identifies the policy promoted after the experiment. Prompts, fixtures,
parameters (`num_ctx=8192`, 1,200 output tokens, temperature zero, and seed
`20260824`), and the harness remained fixed.

| Metric | `qwen3:8b` | `qwen3:14b` |
| --- | ---: | ---: |
| Observations | 16 | 16 |
| Accepted by the gate | 4 | 7 |
| Accepted and economically useful | 2 | 2 |
| False acceptances | 0 | 0 |
| False rejections | 9 | 6 |
| Control context | 30,088 | 30,088 |
| Offline net useful tokens | 4,096 | 4,096 |
| Weighted offline reduction | 13.6% | 13.6% |
| Median per attempt | 0.0% | 0.0% |
| Total latency | 401.034 s | 414.610 s |

All gains came from the two `summarize-log` observations between 3,000 and
5,999 tokens, with a 65.8% reduction in that stratum. The 14 observations below
3,000 tokens saved zero. `qwen3:14b` reduced false rejections, left the number
of economical results and net useful tokens unchanged, and added latency.
It was therefore excluded from promotion. `qwen3.5:9b` was also dropped
after its poorer calibration results.

Operational routing now checks economics before inference, disables profiles
without evidence of a net gain, and requires an independent verifier. Because
private configuration still lacks a promoted verifier, operational calls fall
back to the original context without GPU usage. This reduces wasted work and
counts as zero savings.

v4 remains an offline benchmark of compression and its gate. This environment
has no harness that runs control and treatment in isolated sessions with the
same primary model and compares final quality. Consequently,
`end_to_end_primary_model_evaluated` remains `false`, the experiment confirms zero
savings, and the 4,096 offline tokens are excluded from the operational
dashboard. Full reports remain in private local history. The repository keeps
the harness, hashes, parameters, and these sanitized aggregates for
reproducibility.

## Extractive log gate and offline benchmark v5 — 2026-08-24

The second model's cost erased much of the gain in the only profitable stratum.
For logs alone, v5 replaced that pass with an extractive contract. The RTX
selects IDs for one to four routine lines. Deterministic code injects up to
16 exact lines with signals and stack or path continuation, resolves IDs to
the source, extracts paths, and strips any generated prose, action, or file.
Truncation, selectors absent from the source, missing signals, or too many
critical lines cause rejection and preserve the raw context.

The run processed two eligible fixtures sequentially, one development fixture
and one holdout, four times apiece with `qwen2.5-coder:14b`, temperature zero,
and an 8,192-token context. The gate ran no second inference. The fixture
oracle remained separate from the gate decision.

| Metric | Result |
| --- | ---: |
| Observations | 8 |
| Accepted and economically useful | 8/8 |
| False acceptances / false rejections | 0 / 0 |
| Control context | 25,388 estimated tokens |
| Effective treatment context | 1,328 estimated tokens |
| Offline useful tokens | 24,060 |
| Inference-based validation gate | 0 tokens |
| Weighted reduction / median | 94.8% / 94.8% |
| 95% clustered bootstrap interval | 94.7–94.8% |
| Total local latency | 50.010 s |

| Run artifact | SHA-256 |
| --- | --- |
| Fixtures | `1e14c187b835bfb3ccb814383ddd2afc26da0b7921a71c068a1f1e91b539209c` |
| Prompt | `b7ac494cb658264cd3805193ff61f820def97e67a5770576a1d53923a48e1b9f` |
| Helper | `51122b79a51f6fc0d6ab59283f74098e3fe6a9703846a581847bb216a4ef5d9a` |
| Harness | `7a9f1a942c49e8d5b668461197fec5c3654779c8bbaea242b13bc1f3f89bd163` |
| Router | `45a763351531bf2bd173143fac110823aaddf6a79d54ed9230e15807aa34898f` |

The result met the experiment's promotion gates for zero false acceptances,
a positive median, and an interval lower bound above zero. The profile was
therefore promoted with the 3,000-token minimum and fail-closed fallback.
The design still excludes an end-to-end A/B with the primary model.
`end_to_end_primary_model_evaluated` and `operational_savings_proven` remain
false, and the 24,060 offline tokens are excluded from the dashboard.
Confirmed savings begin with a real job where `PostToolUse` withholds raw
output and delivers the accepted result.

The application contract was audited with the promotion. `AGENTS.md` requires
evaluation on every new request, and the skill requires `local_ai_route` before
`local_ai_compress_context`. That policy covers non-sensitive logs from the
prompt, retrieved files, or tools. The automatic guarantee is narrower.
Observable `Bash` depends on the approved hook, while Code Mode keeps nested
output within the orchestration and records a receipt linked to the job.
Regression tests cover compression at the promoted threshold, the receipt,
and the absence of an MCP call just below the threshold.

## Operational Code Mode delivery A/B v6 — 2026-08-24

v5 measured offline compression and fidelity. With the introduction of the
`code-mode-orchestrator-v1` receipt, the harness gained a metadata-only mode
that compares the counterfactual control (the same raw body) with the treatment
actually delivered and confirmed on the dashboard. It fails closed if
`job_id`, task, size, gate, or receipt disagree.

The first operational observation used a synthetic log with 220 heartbeats
and a traceback. The gate retained `RuntimeError`, `/srv/demo/worker.py`, line
42, and one exact routine line. The transcript audit linked the envelope with
the MCP result through their shared `job_id`.

| Metric | Result |
| --- | ---: |
| Operational observations | 1 |
| Raw control | 4,074 estimated tokens |
| Delivered treatment | 149 estimated tokens |
| Gate cost | 0 tokens |
| Confirmed useful tokens | 3,925 |
| **Final useful reduction** | **96.3%** |
| Use by the primary context | confirmed |
| Quality of the primary model's final answer | unevaluated |

Metadata-only reproduction for an already delivered job:

```bash
python3 scripts/local-ai/quality_ab.py --delivery-job-id <job_id>
```

The report identifies itself as `local-ai-delivery-ab-v6`, requires
`operational_savings_proven=true`, and keeps
`final_answer_quality_evaluated=false`. The 96.3% is the paired context
reduction for this observation. The broader offline evidence remains v5,
with 8/8 acceptances, 94.8% weighted reduction, and a clustered interval
of 94.7–94.8%.

## Weighted full-system A/B v8 — 2026-08-24

v8 replaced the single-class percentage as the main result. The paired suite
ran 14 synthetic tasks, two per class, with identical data, model
`gpt-5.6-terra`, `medium` reasoning, response contract, and oracle in arms
A and B. Arm A sent the raw context. Arm B called the router on every task and
replaced context only for eligible routes. Counts below come from Codex
`turn.completed.usage.input_tokens` and include shared model overhead.

The profile represents 100 equivalent tasks with weights declared before
execution: logs 18%, test outputs 18%, documentation 14%, diff review 16%,
file triage 14%, structured extraction 10%, and cases explicitly unsuitable
for RTX 10%. This is a conservative, reproducible synthetic workload. It
represents neither private conversation data nor a universal usage
distribution.

| Class | Pairs | Weight | Baseline GPT | Routed GPT | Savings | RTX use | RTX success | Mean latency A / B | Discrepancies |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Logs | 2 | 18% | 362,169 | 253,152 | 30.1% | 100% | 100% | 6.502 / 15.660 s | 0 |
| Test outputs | 2 | 18% | 280,314 | 282,186 | -0.7% | 0% | n/a | 7.638 / 7.163 s | 0 |
| Documentation | 2 | 14% | 231,224 | 231,224 | 0.0% | 0% | n/a | 5.060 / 6.102 s | 0 |
| Diff review | 2 | 16% | 267,584 | 267,584 | 0.0% | 0% | n/a | 5.671 / 5.455 s | 0 |
| File triage | 2 | 14% | 232,064 | 232,064 | 0.0% | 0% | n/a | 5.318 / 5.287 s | 0 |
| Structured extraction | 2 | 10% | 162,990 | 162,990 | 0.0% | 0% | n/a | 8.098 / 6.469 s | 0 |
| Ineligible | 2 | 10% | 139,275 | 139,275 | 0.0% | 0% | n/a | 6.748 / 5.794 s | 0 |

| Global metric | Result |
| --- | ---: |
| Pairs / logical GPT calls | 14 / 28 |
| Weighted `baseline_gpt_tokens` | 1,675,620 |
| Weighted `routed_gpt_tokens` | 1,568,475 |
| **`weighted_token_savings`** | **6.39% (6.4% rounded)** |
| **`eligible_task_token_savings`** | **30.10% (30.1% rounded)** |
| Functional passes A / B | 14/14 / 14/14 |
| Relevant losses / discrepancies / failures | 0 / 0 / 0 |
| Gate result | passed |

The -0.7% difference in test outputs is conservative noise in the runner's
total count. Context was identical and RTX was unused. The test keeps this
difference in the denominator as requested, even though removing it would
improve the result. For logs, mean end-to-end latency rose from 6.502 to
15.660 seconds. Routing and local processing accounted for 9.325 seconds.
In this corpus the promoted policy saves tokens and preserves quality at the
cost of roughly nine seconds per eligible task.

The initial v7 protocol correctly failed because the oracle marked semantically
equivalent forms as discrepancies and left structured extraction fields
unspecified. v8 normalized only explicit equivalences and reran the two pairs
in that class. Other measurements were revalidated without running a second
heavy suite on the residential host.

Full reproduction:

```bash
python3 scripts/local-ai/system_ab.py \
  --model gpt-5.6-terra \
  --reasoning medium \
  --output .agent-history/local-ai-system-ab-v8.json
```

The private report stores only synthetic fixtures and test results. The
versioned harness is `system_ab.py` in `scripts/local-ai`. The tests prove that
ineligible profiles remain in the weighted denominator.
