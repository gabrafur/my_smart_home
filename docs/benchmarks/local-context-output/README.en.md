# Local formatting of test output

[Português (primary)](README.md) · [English](README.en.md)

Measurement of 05/10/2026. The [aggregate](summary.json) holds only metadata; no
test output or residential data was included in the report.

| Input | Tokens before | Tokens after | Reduction |
| --- | ---: | ---: | ---: |
| Real tests during development, with failures | 2,906 | 2,228 | 23.33% |
| Real passing tests, 32 cases | 1,429 | 861 | 39.75% |
| Fixture with Unicode, multi-line failure and unknown text | 3,448 | 1,696 | 50.81% |
| Unknown format | 1,500 | 1,500 | 0% — preserved |
| Small output | 2 | 2 | 0% — preserved |

The local tokenizer was `tiktoken 0.14.0`, encoding `o200k_base`, applied to the
whole delivered text, including the header. It is not a measure of Codex
billing, of the quality of the model's answer or of reduction of the whole
conversation. The `AGENTS.md` aggregate stayed at the same 7,355 tokens in this
encoding before and after the change; the new rule did not increase that
startup cost.

Every input rebuilt the original bytes exactly. Error messages, assertions,
warnings and unknown lines stayed literal. Only the repeated representation of
TAP successes was compacted. The test with failures came from a run during the
editing of instructions; the matching checks passed after regenerating the
aggregate and respecting its limit.

The p95 time of the transformation was between 0.53 and 1.22 ms in the compacted
cases. In five alternating replay pairs per input, the median cost of the
launcher was between 16 and 43 ms. These replays do not rerun validations: they
read the same local output, with and without the wrapper. There were zero
inference calls and no change in the RTX canary rollout.

The gates defined before the final measurement required an exact rebuild, no
token growth on fallback, a minimum reduction of 15% in compacted cases, a p95
transformation below 10 ms and a median overhead below 100 ms. All passed. Text
reduction is proven on this sample; coverage of other formats, billing savings
and the quality of the model's final answer were not measured. The use is meant
for long suite output; do not add the launcher to small or interactive
commands.

Integration validation: 12 formatter tests, 32 memory/privacy tests and the
security, privacy, memory, documentation and Local AI integration checks
passed. The broad validation stopped at the classification of synthetic
fixtures of a Windows test; the marking was fixed and the affected checks were
rerun. The other broad suites were not repeated on the residential server.

## Reproduction

The runtime needs only standard Python. The benchmark's token count uses
`tiktoken==0.14.0` in an isolated temporary directory, outside the house's
dependencies. Capture the output of public tests without secrets into temporary
files. The two real inputs came from the memory, privacy and formatter tests;
counts and times may vary with the cases present and the hardware.

```bash
./scripts/run-resource-safe.sh python3 -m unittest discover -s scripts/local-ai -p 'test_*.py'
./scripts/run-resource-safe.sh python3 scripts/local-ai/benchmark_output.py /tmp/local-context-tokenizer /tmp/public-tests.tap
```

The benchmark returns non-zero if any gate fails and emits only hashes, sizes,
counts and times. The normal-use wrapper is
`python3 scripts/local-ai/run.py -- COMMAND [ARG ...]`; keep the canonical
targets and the resource limits of the original command. To undo it, leave out
the wrapper. See the [operational contract](../../LOCAL_AI_RTX_4070.en.md).
