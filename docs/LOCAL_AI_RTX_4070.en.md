# Codex + Local AI with RTX 4070

[Português (primary)](LOCAL_AI_RTX_4070.md) · [English](LOCAL_AI_RTX_4070.en.md)

## Purpose and scope

This integration adds local inference as a **bounded first pass** for Codex.
It summarizes large bodies of non-sensitive material, classifies failures, and
performs structured diff reviews before the primary model receives context.
Codex/OpenAI remains responsible for decisions, combining evidence, security,
destructive changes, and final review.

This guide describes the operational state verified on 2026-08-16 and explains
how to reproduce it in a fork. Real addresses, users, and key paths belong in
each machine's private configuration and stay outside this repository.

Since 2026-08-26, the reusable runtime has been maintained separately in
[`gabrafur/local-ai-rtx`](https://github.com/gabrafur/local-ai-rtx).
This deployment pins a release, commit, and SHA-256 in
[`local-ai-integration/local-ai-rtx.lock.json`](../local-ai-integration/local-ai-rtx.lock.json),
installs immutable releases with `make install-local-ai-runtime`, and keeps
only integration code, policy, dashboards, and project-specific research here.
Historical datasets and harnesses are in
[`local-ai-research/`](../local-ai-research/README.md).

## Verified architecture

```text
Host Codex / DietPi
  └─ MCP local-ai-rtx + roteamento preguiçoso + telemetria privada
       │ LAN, TCP 11435
       ▼
Host Windows com GPU
  └─ portproxy do Windows (GPU_HOST:11435)
       │ loopback, TCP 11434
       ▼
WSL2 Ubuntu com systemd
  └─ Ollama
       ▼
NVIDIA GeForce RTX 4070
```

The only published endpoint is `http://GPU_HOST:11435`. Port `11434` is
internal to the Windows/WSL host and is unavailable as a LAN client endpoint.
Tailscale and ZeroTier are outside this path.

### Inference evidence

A real generation with `qwen2.5-coder:7b` recorded these measurements.

| Measurement | Baseline | During inference |
| --- | ---: | ---: |
| GPU | NVIDIA GeForce RTX 4070 | NVIDIA GeForce RTX 4070 |
| GPU utilization | 14% | 99% (later samples up to 89%) |
| VRAM used | 1,378 MiB | 6,434 MiB (later sample 6,342 MiB) |
| Approximate additional VRAM | — | 5,056 MiB / 4.94 GiB |
| Physical VRAM | 12,282 MiB | about 52% used at peak |
| `ollama ps` | no active model | `100% GPU` |
| CPU offload | — | none observed |

The first run took 11.623 s at 86.46 tok/s. A later validation measured
92.64 tok/s. These measurements confirm the entire inference path
**Codex/local-ai → remote Ollama → WSL2 → RTX 4070**.

## Components and responsibilities

| Layer | Responsibility | File or configuration |
| --- | --- | --- |
| Windows + WSL2 | keep Ollama and the GPU available | private configuration on the GPU host |
| Portproxy and firewall | publish only the restricted LAN port | private Windows rules |
| `local-ai` | run bounded tasks and emit JSON and telemetry | pinned [`local-ai-rtx`](https://github.com/gabrafur/local-ai-rtx) release |
| Codex policy | decide when a first pass adds value | `AGENTS.md` and project hook `.codex/hooks.json` |
| Bridge | expose only usage summary and job state | `ia-bridge/server.js`, `ia-bridge/usage.js` |
| Home Assistant | display Codex and RTX usage separately | `homeassistant/packages/codex_usage.yaml` and dashboard |

Available models vary by installation. The installed generator remains
`qwen2.5-coder:14b`, which satisfied all four schemas without CPU offload.
No model-based verifier has been promoted. The only new validator is the
deterministic extractive log gate in runtime 1.3.3. The initial 51.5% gross
result and the self-evaluated 23.2% run are historical. On 2026-08-24, benchmark
v4 compared `qwen3:8b` and `qwen3:14b` over 16 observations each, half of them
holdouts. Both selected the same 2/16 economically useful results, with 13.6%
weighted reduction and zero median reduction. The 14B verifier reduced false
rejections, left savings unchanged, and was slower. Neither was promoted.
The comparative record and operational reassessment are in the
[Local AI benchmark](LOCAL_AI_BENCHMARK_2026-08-16.en.md). The reassessment
restored the endpoint and compared 7B, 14B, and `qwen3.5:9b` against the same
conservative criteria. Evaluate other installed models when a task warrants
it. Automatic routing excludes installation and model changes.

## Networking, security, and startup

On the GPU host, configure Ollama in WSL to accept the intended interface
(`OLLAMA_HOST=0.0.0.0:11434` in the verified setup). Use portproxy to expose only
a separate LAN port.

```text
GPU_HOST:11435 -> 127.0.0.1:11434 -> Ollama no WSL2
```

The Windows firewall must allow TCP to `GPU_HOST:11435` only from the Codex
host (`CODEX_HOST`). Leave direct LAN rules for `11434` and rules that accept
any source disabled. Keep the port off routers, public VPNs, and the internet.

The verified WSL configuration uses `networkingMode=mirrored`, an active
firewall, DNS tunneling, auto-proxy, and `hostAddressLoopback`. Enable
`ollama.service` in WSL systemd. When the machine is on or responds to
Wake-on-LAN, an MCP call can start WSL/Ollama and restore restricted publication
without interactive sign-in.

### Native publication when Windows starts or resumes

`local-ai-integration/windows-rtx-portproxy.ps1` checks restricted publication
after the network and the Ollama loopback API become available. The installer
`local-ai-integration/install-windows-rtx-portproxy.ps1` registers the
`LocalAiRtxStartupPortproxy` task as SYSTEM, with boot, sign-in, and resume
triggers (`Power-Troubleshooter`, event 1), delayed by 30, 20, and 20 seconds
respectively. The task has no periodic schedule, Wake-on-LAN, or WSL startup.
The existing mechanism for starting and keeping WSL and Ollama active still owns
the backend.

The hook waits for up to 18 checks at five-second intervals with a two-second
timeout on the local API. It republishes only
`GPU_HOST:11435 -> 127.0.0.1:11434`, at most twice and only after verifying the
local address and the existing firewall rule restricted to the single
`CODEX_HOST`. A conflicting destination, generic address, or broad firewall
rule causes it to fail closed. A healthy listener stays intact. The script
leaves IP Helper, Tailscale, SSH, WSL, other services, the firewall, and other
proxies alone. The task times out after four minutes, runs one instance, and
does not wake the computer.

If the exact rule already exists but has lost its listener, the hook removes
and recreates only that rule. Repeating `add` with the same configuration can
report success while leaving the port absent. A removal error stops the repair.
If addition fails after removal, the hook makes one attempt to restore the
previous rule, only if it is still absent. Conflicting rules are preserved.
Tests simulate that `add` behavior, restoration, and limits without running
native commands.

Run the installer in elevated PowerShell with `-ListenAddress`,
`-ClientAddress`, and `-FirewallRuleName` from the current private
configuration. It copies the script to `%ProgramData%\LocalAiRtx`, restricts
the folder to SYSTEM and administrators, and stores backups of the script and
any previous task there. Keep the addresses and installed XML outside the
repository. To roll back, disable or remove only `LocalAiRtxStartupPortproxy`
and restore the previous backup if present. Preserve WSL keepalive and the
firewall. The task's process uses `RemoteSigned` without changing the persistent
Windows policy. The sanitized result is stored in
`windows-rtx-portproxy-status.json` in the same protected folder, with state,
reason or repair count, and timestamp. Task Scheduler records zero on success
and one on failure.

Validate without side effects using `powershell.exe -NoProfile -NonInteractive -File
local-ai-integration/windows-rtx-portproxy.test.ps1`. The integration test
should confirm a zero exit code from the task, the restricted listener, and
client access to `/api/tags` while preserving shared-service PIDs and state,
the firewall, and other rules. Observe a real resume or boot cycle separately
from the manual task run. If limited republication fails, keep MCP recovery
an explicit action. Leave IP Helper restarts out of this hook because VPN
services depend on it.

References include [Windows portproxy](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/netsh-interface)
and [event trigger delay](https://learn.microsoft.com/en-us/windows/win32/taskschd/taskschedulerschema-delay-eventtriggertype-element).

### Restricted repair orchestrated by Node-RED

The `recuperacao_rtx` tab also has its own automatic route, separate from MCP
recovery. Groups 5–8 show parameters, sources, gates, the effect, and tests.
The existing schedule checks every 60 seconds. Defaults require 90 seconds of
failure, accept observations up to 120 seconds old, and limit retries to two
attempts per incident 300 seconds apart. An offline computer, unknown or stale
source, pending operation, or uncertain result blocks the effect. The cycle
lives in persistent context. Tests use separate context and end without HTTP
or SSH.

The bridge's `POST /local-ai/repair-proxy` serves as an authenticated executor.
It requires an operation ID, fixed private configuration, a functioning
loopback backend, and the existing restricted rule. It may remove and recreate
only that same rule, keeping address and destination. It compares the proxy
table and IP Helper/Tailscale processes before and after, and checks
`/api/tags` from the bridge. Scheduling, starting or restarting WSL, Ollama,
VPN, and other services, and changes to the firewall, credentials, or power
policies are outside the executor's scope. A duplicate operation gets the
receipt. An unknown result maintains a durable reconciliation lock across
restarts. Keep the lock in place for reconciliation before attempting any
further repair.

Node-RED closes the cycle only after a fresh health observation. Repair cannot
restore availability while the computer is off or the backend is absent.
Once the attempt budget is exhausted, diagnose the specific cause. The
broader MCP recovery remains manual and separate from this path. Node-RED
owns repair decisions and retries. Keep independent repair schedules off
Windows.

Sources and regression coverage are in
`nodered/tools/install-rtx-safe-availability.mjs`,
`nodered/tools/test-rtx-safe-availability.mjs`, and
`ia-bridge/local-ai-proxy-repair{,.test}.js`. The main recovery generator
includes this path. After regeneration, run the observability, margin, layout,
and manual testing gates. Run group 8 scenarios to exercise the gates without
effects. Observe a real cycle to verify recovery after boot or resume.

## Codex client configuration

Each machine keeps its configuration outside Git, for example in
`~/.config/local-ai-rtx/config.json`. The previous path
`~/.config/codex/local-ai.json` remains only as a compatibility fallback.

```json
{
  "enabled": true,
  "endpoint": "http://GPU_HOST:11435",
  "model": "qwen2.5-coder:14b",
  "medium_analysis_min_tokens": 800,
  "preflight_command": "/opt/local-ai-rtx/local-ai-preflight.mjs",
  "recovery_command": "/opt/local-ai-rtx/recover-endpoint.mjs",
  "recovery": {
    "enabled": true,
    "attempts": 2,
    "boot_wait_seconds": 20,
    "endpoint_wait_seconds": 12,
    "wake_on_lan": {
      "mac": "MAC_PRIVADO",
      "broadcast": "BROADCAST_PRIVADO",
      "port": 9
    }
  }
}
```

Passive polling verifies availability and, when configured, probes the GPU via
SSH/WSL. It never wakes the machine. Only an invocation identified as MCP can
call the reviewed helper. It sends Wake-on-LAN and makes at most two attempts
to start the installed service and reconcile portproxy for the exact address.
If both fail, the flow uses the primary model. The helper leaves software,
firewall and listener scope, and host uptime intact. The
`LOCAL_AI_ENABLED=0`, `LOCAL_AI_ENDPOINT`, `LOCAL_AI_MODEL`, and
`LOCAL_AI_FORCE` environment variables allow local control. Reserve
`LOCAL_AI_FORCE` for diagnostics within the delegation rules.

The runtime ships `local-ai-preflight.mjs` and resolves the recovery helper
from the same immutable directory before considering an old private path.
In the container, the bridge bootstrap idempotently migrates
`preflight_command` and `recovery_command` to `/opt/local-ai-rtx`. On the host,
the installer points to the active release. Health checks therefore work
without falling back to legacy paths like `codex-local-ai/current` or checkout
paths.

Prompt submission runs no global hook or Local AI preflight. The
`UserPromptSubmit` memory hook prepares only a checkpoint and internal
context, without inference or initial confirmation. Codex starts work
immediately. When deterministic preprocessing first finds eligible material
of about 1,200 tokens or more in the conversation, the policy queries
`local_ai_status` on demand and uses the global `local-ai-rtx` MCP. It first
calls `local_ai_route`, then calls `local_ai_compress_context` only for an
eligible, beneficial route. Supported types are `summarize-document`,
`summarize-memory`, `inspect-files`, `review-diff`, `analyze-tests`,
`summarize-log`, and `classify-error`. The
`$HOME/.local/share/local-ai-rtx/current/local-ai` helper remains available for
diagnostics, tests, and recording the metadata-only `confirm-delivery`
receipt. That subcommand performs no inference. Secrets, security decisions,
migrations, destructive operations, and final review stay with the primary
model.

Contracts, schemas, bilingual documentation, and multi-file changes can also use
the RTX after deterministic preprocessing. Send an inventory of files, fields,
commands, modules, headings, and test names. Keep the full raw code out of the
request. This mapping suits documentation coverage and triage. Architecture,
security, and final approval stay with the primary model.

### Coverage for each new request

Codex loads the `AGENTS.md` chain once at session startup, while the versioned
rule requires reassessing routing on **every user request**. This applies the
policy to candidates found in later turns without adding a GPU preflight.
Total prompt size alone is insufficient. The agent must isolate a non-sensitive
body, apply deterministic tools, and call `local_ai_route` before compression.

| Candidate source | Application | Available guarantee |
| --- | --- | --- |
| Large direct `Bash` output | Automatic through `PostToolUse` | Deterministic only after `/hooks` shows `Installed = 1` and `Active = 1` |
| Nested `exec_command` in Code Mode | Reduction before output. Hook coverage depends on the client | Hook feedback does not prove replacement of the JavaScript object. Use the local formatter for large TAP output |
| Prompt text or attachment | Explicit routing by the agent under `AGENTS.md` | Policy only. `UserPromptSubmit` prepares only the memory review |
| Result from another tool or MCP | Explicit routing on the smallest non-sensitive excerpt | The `Bash` hook does not intercept this path |
| Small, structured, secret, or private content | Bypass RTX | Deterministic fallback or primary model |

### Lossless local reduction of test output

For large Node TAP suites, run
`python3 scripts/local-ai/run.py -- COMMAND [ARG ...]`, keeping the existing
resource wrapper or Make target. The formatter operates before output reaches
Codex. It uses no network, models, GPU, response cache, or log storage. Small,
unrecognized, or insufficiently compressible output passes through intact.

Only successful records with a recognized structure become
`@pass [id,nome,duration_ms,tipo]` lines. The header records columns, count,
size, and the original SHA-256. Failure messages, multiline assertions,
warnings, skips, TODOs, and unrecognized lines are passed through verbatim.
`expand_tap` in `scripts/local-ai/compact_output.py` reconstructs the output,
and the formatter verifies byte-for-byte equality before delivery. The
minimum reduction is 15% including the envelope. The threshold is 4,800 bytes
and the buffer limit is 8 MiB. Output above that limit streams in full. The
command preserves its exit code, literal arguments, and process-group
cancellation. Use the wrapper only for noninteractive, bounded commands.

The launcher uses the Python standard library to avoid starting another Node
process. The token-counting library is used only in benchmarking, outside the
runtime. See the [benchmark results and method](benchmarks/local-context-output/README.en.md).
The `o200k_base` counts apply to output text. Billing and conversation-wide
percentage savings are outside their scope. They are excluded from inference
and GPU counters and from generative compression receipts. To roll back,
run the original command without the wrapper. Hooks and the MCP runtime retain
their original behavior.

Runtime 1.3.3 historically promoted `summarize-log` with at least 3,000
estimated tokens and the `deterministic-log-anchors-v1` gate. The restricted
pivot on 2026-08-25 replaced that policy. Across 90 holdout cases, deterministic
facts preserved 100% of critical facts in an estimated 12,205 tokens, while
the deterministic arm plus local summary used 18,292. Since the local step
increased context by 49.87%, the current decision is `DETERMINISTIC_ONLY`,
with no promoted generative compression profile. Older observations remain
auditable and provide historical evidence only.

The only approved local expansion is a separate residual structured
extraction canary, disabled by default. This canary requires deterministic
parsing first, the global and independent flags, a stable bucket below 10%,
field-by-field validation against the source, and direct GPT fallback.
It runs separately from compression routing. See the
[restricted pivot decision](LOCAL_AI_RESTRICTED_PIVOT_2026-08-25.en.md).

On 2026-08-25, the operational capability was installed in a controlled
rollout. Public defaults remain `false` with rollout `0`. The effective
private override enables only `structured_extraction` at 10%. The
`local_ai_structured_extract` MCP tool runs the parser, identifies the
residual, checks the stable SHA-256 cohort, runs one inference with
`qwen2.5-coder:14b`, validates against source anchors, and either accepts the
result or falls back to GPT. The persistent breaker and kill switch fail
closed. All 21 probes, including one real inference on the RTX, were explicitly
excluded from operational metrics. With no production attempt yet, the state
is `CANARY_ACTIVE_INSUFFICIENT_OPERATIONAL_SAMPLE` and the only permitted
decision is `KEEP_AT_10_PERCENT`. See the
[sanitized canary evidence](benchmarks/local-ai-structured-extraction-canary/README.en.md).

The mixed v8 benchmark avoids extrapolating log reductions across the whole
system. With 14 pairs in seven classes and a synthetic weighted workload of
100 equivalent tasks, `gpt-5.6-terra`/`medium` consumed 1,675,620 weighted
control tokens and 1,568,475 after routing, a global saving of 6.39%. Logs
were the only eligible class, with 30.10% savings. Both arms passed 14/14
functional oracles without relevant loss or divergence. The gain came with
higher latency. For logs, average end-to-end latency rose from 6.502 to
15.660 seconds. See the [benchmark weights and limitations](LOCAL_AI_BENCHMARK_2026-08-16.en.md).

The high-potential benchmark, revised to schema v2 on 2026-08-24, excluded
`summarize-log` and evaluated 100 extraction, classification, file selection,
error grouping, and factual diff summary cases. There were 70 task attempts
and 86 inferences including the local-only selection arm. Twenty-seven
results were usable and 43 fell back. The audit distinguished 32 occurrences
of critical error categories across 25 unique cases. The deterministic arm
passed the fixture gate in 100/100 cases, but ground-truth independence
remained `INSUFFICIENT_EVIDENCE`, so this count supports no independent
comparison. The 37.35% reduction and 88,748 potentially avoided tokens are
estimates for the simulated GPT scenario. GPT-5.6 itself was unmeasured.
All classes received `DETERMINISTIC_FIRST`, none showed an operational
advantage, and production routing remained in place. See the
[full high-potential benchmark report](LOCAL_AI_HIGH_POTENTIAL_BENCHMARK_2026-08-24.en.md).

The quality-first successor on 2026-08-25 froze a new set of 100 residual
cases (25 calibration and 75 holdout), repeated the 100 old fixtures for
each model, and evaluated verification separately. It ran 983 actual
inferences with `qwen2.5-coder:14b`, `north-mini-code-1.0:q4_K_M`, and
`devstral-small-2:24b-instruct-2512-q4_K_M`. `qwen3.8:27b` was
`NOT_RUN_RUNTIME_INCOMPATIBLE`, and `qwen3-coder-next:q4_K_M` was
`NOT_RUN_RESOURCE_CONSTRAINT`. No challenger cleared every gate in any
activity. All three tied the extraction baseline at 15/15. Other classes
had critical errors and high fallback rates. Routing remains
`shadow/disabled`, with no local primary or verifier in production.
The per-activity registry is behind `LOCAL_AI_QUALITY_PIPELINE_ENABLED` and
falls back directly to GPT without a valid promotion. See the
[full quality bake-off report and hashes](LOCAL_AI_QUALITY_BAKEOFF_2026-08-25.en.md).

The `PostToolUse` hook is versioned only in this project and requires Codex
approval in `/hooks` after installation or any change. It runs only once a tool
has produced large output, independently of prompt processing and confirmation.
Approval is tied to hook content, so any change requires a new review.
See the [official Codex hooks documentation](https://learn.chatgpt.com/docs/hooks).

### Required hook approval in each client

This interactive check is required for installation and maintenance. Repeat it
after a new clone or installation, after rebuilding or updating the client
that runs Codex, and whenever `.codex/hooks.json` changes. Trust is stored in
client state. The `ai-bridge` CLI uses the volume with the container user's
`HOME`, while the VS Code extension uses the host `HOME`. Approve the hook in
each client that needs it.

For prompts sent through the bridge, open the container CLI.

```bash
cd /mnt/data/docker
docker compose exec -w /workspace ai-bridge codex
```

In the Codex CLI, run `/hooks`, review the project hook, and enable it. The
expected state is shown below.

```text
Event          Installed   Active
PostToolUse    1           1
```

The project also has `UserPromptSubmit` and `Stop` hooks for public memory
review. The first supplies internal context and the second checks the checkpoint
without generating a continuation prompt in chat. After reviewing their
definitions, confirm both show `Installed = 1` and `Active = 1`. They operate
independently of `PostToolUse` output reduction. See the
[versioned agent memory guide](MEMORIA_VERSIONADA_AGENTES.en.md) for their
contract, limits, and acceptance test.

`PreToolUse = 0` is expected because this project has no prompt preflight.
The presence of `.codex/hooks.json` alone cannot establish that a hook is
active. Use the trust review in the client interface. If the table fails to
show `PostToolUse` as installed and active, finish that review before
validating routing.

For prompts sent from the VS Code extension, open `/hooks` with the extension's
own Codex, using the host `HOME` and this checkout. Confirm the same table in
the extension client. In this checkout the launcher only locates and opens
the extension binary. Review and approval remain interactive.

```bash
cd /mnt/data/docker
./local-ai-integration/review-vscode-hooks.sh
```

After approval or an extension update, use `Developer: Reload Window` from
the command palette and open a new conversation. The `app-server` keeps the
hook set and trust state loaded during startup. An open conversation may
keep reporting `HOOK_NOT_ACTIVE` until the window reloads.

When deterministic extraction is useful on an observable Bash call, the
hook returns `continue: false` with bounded additional context. Nested call
coverage depends on the client. Current documentation allows hooks in Code
Mode and distinguishes visible feedback from the value returned to the
JavaScript promise. Keep output inside orchestration until reduction ends,
or apply the TAP formatter before output crosses the tool boundary, even
when hook feedback is visible. See the
[official hook semantics](https://learn.chatgpt.com/docs/hooks).
The `code-mode-orchestrator-v1` receipts are historical evidence. Leave
compression receipt creation disabled until a generative profile is promoted.

## Routing and audit policy

Use the RTX only when appropriate for the task. Current context compression
follows this order.

```text
ferramenta determinística -> fatos determinísticos quando aplicável -> Codex/OpenAI
```

In English, run a deterministic tool, extract deterministic facts when
applicable, and send the resulting context to Codex/OpenAI.

The pinned release's `routing.py` reproduces the decision without inference.
It uses estimated size, task type, expected compressibility, helper
compatibility, availability checked on demand, and whether deterministic tools
are sufficient. Initial values come from the helper's minimum effective
context of 8,192 tokens and the verified local benchmark. The workload suite
protects them against regressions.

| Type | Estimated minimum | Reliable raw maximum | Minimum savings | Compression |
| --- | ---: | ---: | ---: | --- |
| `classify-error` | 800 tokens | unlimited after signal filtering | 500 tokens | high |
| `analyze-tests` | 900 tokens | unlimited after signal filtering | 600 tokens | high |
| `summarize-log` | no generative route | unlimited after signal filtering | deterministic facts | high |
| `review-diff` / `inspect-files` | 1,200 tokens | 3,000 tokens | 700 tokens | medium |
| `summarize-document` | 1,200 tokens | 3,000 tokens | 700 tokens | medium |
| `summarize-memory` through MCP | 1,200 tokens | 6,000 tokens | 700 tokens | medium |

With the `qwen2.5-coder:14b` generator, all generative compression profiles
stay at `LOCAL_AI_NOT_BENEFICIAL`. They run only with `LOCAL_AI_FORCE=1` in
diagnostic benchmarks and count as zero missed opportunities.
`summarize-log` now extracts facts, signals, stack information, paths, and
critical values deterministically, without inference. Excessive truncation,
too many signals for the safe limit, or insufficient reduction returns raw
context. Past jobs with `deterministic-log-anchors-v1` remain in historical
telemetry with their original delivery evidence. Current routing uses the new
policy.

Large JSON, search, file listings, parsing, and other structured data
remain deterministic when the applicable tool solves the case. Size alone
never triggers RTX.

“Deterministic” describes the final result. Scalar values, short answers, and
structured JSON remain `DETERMINISTIC`. Text output can go through local
post-processing if it needs interpretation and meets the task's minimum and
maximum limits. Diffs, inventories, and documents above about 12,000
characters need deterministic partitioning before RTX. Processing only the
beginning and end yields no evidence of savings in the unanalyzed middle.
Tests, errors, and logs can be larger because the helper filters the raw body
and deterministically preserves the lines around signals before applying
the limit. RTX receives only selected output from `rg`, `find`, Git, or
`jq`. In the legacy MCP field `deterministic_preprocessing_available`,
`true` means deterministic processing produces a final, sufficient result.

Retention has its own gate after inference. If condensed JSON omits known
requirements, files, or critical risks, discard it and return to deterministic
evidence with zero useful savings. The P1 validation confirmed better
retention for inventories derived from schemas, modules, commands, and
tests than for long raw code blocks. Current policy incorporates that preference.

The terminal decisions are `DETERMINISTIC`, `LOCAL_AI_USED`,
`LOCAL_AI_FAILED`, `LOCAL_AI_UNAVAILABLE`, `LOCAL_AI_NOT_BENEFICIAL`,
`LOCAL_AI_SKIPPED`, `LOCAL_AI_UNNECESSARY_CALL`, and
`ROUTING_MISSED_OPPORTUNITY`. An opportunity is missed only if the task was
eligible, RTX was available, expected savings were material, and the helper
was never called. Small inputs, insufficient actual savings, and a
non-positive delta mark a call as unnecessary. Failures are recorded in the
existing failure metrics with zero savings.

Preview a decision without recording an inference.

```bash
$HOME/.local/share/local-ai-rtx/current/local-ai route analyze-tests --input-chars 32000
```

The `LOCAL_AI_ELIGIBLE` result is a preview. A normal helper call records the
final outcome as `LOCAL_AI_USED` or `LOCAL_AI_UNNECESSARY_CALL`. If a clear
opportunity is deliberately skipped, record it without supplying raw content.

```bash
$HOME/.local/share/local-ai-rtx/current/local-ai route review-diff --input-chars 24000 --outcome skipped
```

Use a controlled evaluation without network access to test unavailability
while keeping the GPU on.

```bash
$HOME/.local/share/local-ai-rtx/current/local-ai route analyze-tests --input-chars 32000 --availability unavailable
```

The memory `UserPromptSubmit` hook only prepares the checkpoint and internal
context. It makes no RTX call and needs no initial confirmation or `feito`.
The pinned runtime's `PostToolUse` detects credential patterns and reduces only
large eligible logs through deterministic extraction. Both MCP calls and
inference remain disabled in the hook while compression profiles are
unpromoted. `analyze-tests` does not activate this path. The explicit TAP
formatter handles this case without a hook change. Small outputs, sensitive
commands, and unpromoted profiles follow their original paths. Attachments
already in the prompt are outside this interception point. Never send them in
full merely to trigger routing.

The hook fails closed when it finds a secret pattern. It leaves the MCP client
uncreated and keeps the original result for the primary flow. It omits
automatic interception of other MCP outputs because those may come from
private connectors and lack the `Bash` command contract. Code Mode calls
must explicitly select and route only the non-sensitive excerpt.

Detection covers text or JSON assignments for passwords, keys, cookies,
generic tokens, `access_token`, `refresh_token`, `client_secret`, and session
IDs or tokens. Commands pointing to `.env`, private keys, authentication
storage, or private history are rejected before MCP client creation.

`local_ai_status` proves availability only. `local_ai_route` proves evaluation
and `LOCAL_AI_ELIGIBLE` proves eligibility. Actual RTX use requires a
completed `local_ai_compress_context`, a nonempty `job_id`, recorded
telemetry, and a successfully completed job. The hook's replacement context
includes this canonical metadata so the final answer can distinguish
availability, routing, and executed inference. The audit accepts the marker
as evidence for the hook's job. For Code Mode, it accepts the v1 envelope
only when the eligible route preceded compression and `job_id` and `result`
match the MCP event. A standalone MCP compression call lacks delivery evidence.

## Repository memory context

Codex loads `AGENTS.md` before work. It discovers versioned repository memory
separately from instructions. The project keeps only the canonical index
`.codex/memories/projeto/indice.md` as a lightweight entry point and selects
thematic memory once the task warrants historical context. `MEMORY.md`
remains a compatibility index. The general and installation-specific
policies are in `AGENTS.md` at the Git root. Keep that file out of
`~/.codex/AGENTS.md` and do not mount it in the bridge's `CODEX_HOME`, where
`/workspace/AGENTS.md` is already discovered as a project instruction.

Run the reproducible auditor as follows.

```bash
$HOME/.local/share/local-ai-rtx/current/local-ai memory-audit
```

It reports only observable tokens for global AGENTS (expected to be zero
in this installation), repository AGENTS, nested AGENTS, available public
memory, and local memory configuration. The platform does not expose Codex
internal instructions, the tool envelope, or private memory tokens. The
report represents these as `null`. It uses `o200k_base` if `tiktoken` is
installed and otherwise labels the character-based estimate.

The retrieval flow discovers files deterministically, without Ollama.

```text
tarefa -> índice/rg/headings -> arquivos temáticos mínimos -> avaliar tamanho
                                                    -> direto ou RTX -> JSON para Codex
```

Use the task to search the index, `rg`, and headings, take the minimum set of
thematic files, and assess their size. Send the material directly or use RTX to
produce JSON for Codex.

Retrieve through the index while keeping raw material out of the primary context.

```bash
$HOME/.local/share/local-ai-rtx/current/memory_context.py retrieve 'codex local ai' --query 'telemetria RTX'
$HOME/.local/share/local-ai-rtx/current/memory_context.py materialize 'codex local ai' --query 'telemetria RTX' \
  | $HOME/.local/share/local-ai-rtx/current/local-ai summarize-memory --memory-topic 'codex-local-ai' --context-tokens 8192
```

`summarize-memory` has a threshold of 1,200 estimated input tokens and 700
expected tokens saved. It returns JSON with current state, decisions,
constraints, bugs, root causes, configuration values, pending items,
warnings, and per-source facts. Smaller sets go directly to Codex. RTX
unavailability or failure never blocks Codex. The output is a non-authoritative
first pass. Architecture, security, and production decisions remain with Codex.

Telemetry separates `tool_output_context_avoided` (the existing counter
`openai_context_tokens_avoided`) from `memory_tokens_avoided`. Memory
savings are exclusively `memory_tokens_retrieved -
memory_tokens_sent_to_primary_model`. The full available corpus is outside
that calculation. Telemetry records `retrieval_calls`, `retrieval_skips`,
`files_found`, tokens retrieved, sent and avoided, compression,
unavailability, and overload. Overload flags large candidates beyond the
verified budget that go directly to the model, independently of any
unmeasured semantic relevance. When a historical note differs from the
current canonical source, record the decision with
`memory-route ... --canonical-conflict`. Telemetry keeps only that signal
and the reason, excluding conflicting content.

This telemetry remains available in the bridge and sensors for audits and stays
off the **Uso RTX** (RTX Usage) dashboard. The memory delta lacks the
operational waterfall's net contract, particularly the measured gate-cost
deduction. Showing it alongside **Redução útil líquida** (Net useful
reduction) implied an invalid comparison. Observable startup is a snapshot
of configuration and provides no actionable operational signal. Local Codex
configuration leaves automatic memory generation disabled to avoid a second
preload. Versioned memory and Git restoration are still available through
retrieval.

## Telemetry and dashboards

### Operational dashboard computed in Node-RED

The `uso-rtx` dashboard tab consumes only the `metricas_rtx` tab's MQTT
contract. `sensor.rtx_painel` includes availability, reasons, periods,
routing, the daily series, and bounded history. Separate numeric sensors feed
tiles and charts with pt-BR localization. Legacy `codex_*` sensors remain
for other consumers' compatibility. They are outside this dashboard's
calculations.

The bridge remains the producer of sanitized counters and delivery receipts.
Node-RED validates observation age, computes gross savings minus gate cost,
reconciles that balance against the confirmed counter, and calculates rates
only with valid denominators. Inconsistent, missing, or expired data yields
`null`. Zero attempts yields a zero balance and unsampled rates. Counters
may include deterministic CPU processing and establish neither RTX inference
nor OpenAI billing. Benchmarks and diagnostics are tracked separately from
operational attempts. The local TAP formatter is excluded from the inference
counters.

Passive probes publish `collected_at` even when state and values are unchanged.
The canvas reads HA snapshots every 2 s. Recovery, Wake-on-LAN, SSH, and Ollama
calls are outside this polling path. Visible parameters bound ages and job
counts. The validator preserves the last valid configuration. Dashboard
availability also uses the Node-RED LWT and 45 s MQTT expiry. Retained
discovery is renewed every minute. The attribute sensor is excluded from
Recorder. Numeric sensors keep history. GPU, VRAM, and power stay unsampled
when idle without artificial zeros. New charts use their own sensors and
preserve legacy history.

The live helper publishes `service_unavailable` when it receives a recent
observation of service unavailability. The normalizer reserves `unavailable`
for missing transport. The dashboard therefore distinguishes unavailable
service from “Sem sinal” (No signal). Collection failures remain `error` and
old observations remain `stale`.
`homeassistant/tests/test_codex_rtx_live.py` covers these distinctions
without accessing the GPU or service.

The layout keeps both waterfalls in tiles, **hoje · UTC** (today · UTC) and
**total preservado** (preserved total), with the same 18 stages, colors, names,
and units. Node-RED publishes `sensor.rtx_waterfall_today_*` and
`sensor.rtx_waterfall_total_*`. Approved fidelity includes faithful results
with no net gain. Overall reduction uses balance / (Codex tokens + balance),
distinct from reduction relative to attempted context. UTC day selection and
formulas run in the canvas. MQTT and cards only present values. The layout
also separates **Agora** (Now), **Evolução** (Trends), **Execuções** (Runs),
and **Amostras da GPU** (GPU Samples). Counts follow the producer's UTC
windows and individual timestamps appear in local time. Jinja is limited
to localization, tables, and labels already selected by the contract. Rates,
validity, and classification are decided upstream. Benchmark details remain
in diagnostic sensors and versioned artifacts outside the operational dashboard.

Sources include `nodered/tools/install-rtx-metrics-flow.mjs` and
`nodered/tools/functions/rtx-metrics-*.js`. Regenerate with
`npm --prefix nodered run flows:update-rtx-metrics`. The TESTE 0–5 controls
exercise actual normalization and calculations and end at the gate before
MQTT. After resetting, run the nominal, offline, stale/unknown, empty, and
invalid source cases. Repeat nominal to verify recovery. Synthetic state is
separate from production state. Regression coverage includes
`test-rtx-metrics-flow.mjs`, the global observer replay, and
`homeassistant/tests/test_chat_rtx_dashboard_layout.py`.

### Preserved telemetry contract

The helper never records prompts, diffs, source code, model output, or
credentials. In `.agent-history/` (ignored by Git), it keeps only metadata
for task, model, duration, counts, status, and GPU/VRAM samples. Schema 19
distinguishes provisional gate-approved savings from confirmed savings in
context actually used by the primary model. Confirmation requires success,
measured delta and gate cost, an independent validator, no truncation, and
one of two transports. Use either origin `post-tool-hook` or a
`code-mode-orchestrator-v1` receipt tied to an MCP job with matching input
size. CLI, direct MCP, benchmarks, and history without that tie contribute
zero confirmed savings. The receipt stores only `job_id`, task, transport,
size, and timestamp. Commands, inputs, and outputs are never persisted.
Retrospective auditing also requires the emitted envelope to have the same
`job_id` and `result` as the MCP event.

The same totals are aggregated by day, task, generator, and
generator/validator pair. Pairs without independent validation remain
identified and claim zero confirmed savings. The validator is normally a
model distinct from the generator. The only promoted exception is the
exact log gate, identified by
`verifier_model=deterministic:log-anchors-v1`, with no second inference.
Each candidate first passes task-specific deterministic validation.
Outside the extractive profile, it then passes a fidelity verifier with
a minimum score of 90%. The score measures content coverage independently of
efficiency. A faithful candidate can be discarded as
`insufficient_net_savings` if net savings after gate cost fall below the
minimum. That outcome is excluded from quality rejections. If the first
response fails, the helper runs a second complete generation with gate
feedback and keeps the full context and schema. Both generations and
verifications belong to the same job. A second rejection returns the flow to
the primary model and records `discarded` with zero useful savings. Transport
errors and invalid JSON remain technical failures.

`review-diff` uses a native, bounded JSON schema, including each finding's
`file`, `severity`, and `reason`. Long diffs previously relied on textual
compliance alone, which could consume both attempts and end in a
`RuntimeError` even with working Ollama and GPU.

For long logs, deterministic preprocessing retains the start, end, `ERROR`,
`EXCEPTION`, `FAIL`, `ASSERT`, `WARN`, `CRITICAL`, `FATAL`, `TIMEOUT`,
and one context line around each signal. It replaces only routine stretches
with count markers. The raw context size remains the baseline for savings.
Telemetry also records how many routine lines were omitted and how many
characters reached the local model. In the 1.3.3 profile, the model receives
stable IDs such as `L0001` and selects one to four routine lines. Delivered
output is reconstructed. `errors` receives up to 16 exact critical lines,
including stack or path continuation. `routine_context` receives only IDs
resolved to exact lines. Files are extracted locally and generated actions
are removed. An unknown selector, truncation, or exceeded critical limit
allows one retry, then the raw body goes through fallback with zero savings.

The bridge refreshes its own passive health probe every minute and on startup,
using the availability helper. This runs independently of prompt hooks. The
probe only checks endpoint and GPU. Model startup, artificial load, and host
restarts or reconfiguration are outside the check.

The versioned Node-RED tab `recuperacao_rtx` watches that state every minute
without triggering recovery. Only the tab's explicit manual inject can call
the bridge's authenticated `POST /local-ai/recover` endpoint. The bridge
opens a real JSON-RPC session with the `local-ai-rtx` MCP and requests
`local_ai_status`. Only then can the helper send Wake-on-LAN and make the two
bounded recovery attempts. The canvas shows health, dispatch, result, and
sanitized reasons, including missing command, unavailable SSH, WSL/Ollama
failure, portproxy, timeout, or missing listener. Concurrent requests share
the same recovery.

The cooldown between explicit requests is a visual policy validated on the
canvas. The default is **60 seconds**, accepting integers from **10 through
600 seconds**. An invalid value is rejected while retaining the last
persisted policy. Availability, explicit request, `test_mode`, cooldown
expiration, and status/alert/recovery routing are named switches. JavaScript
only normalizes the HTTP envelope, reads and persists state, and assembles
the incident. The raw producer `sensor.codex_rtx_host_reachability_raw`
checks reachability passively every 30 seconds using ICMP or the SSH port
already configured in `pc_power_*`. It never wakes or changes the machine.
On the canvas, `offline` mutes expected unavailability. Only `online` with
an unavailable endpoint raises a domain alert, visually deduplicated once
per incident. `unknown` fails silently without a `node_error`.

The tab's `TESTE` controls go through the same normalization and decision.
The final gate routes them exclusively to the dry-run terminal
(`simulated: true`, `dispatched: false`). The flow contains no SSH,
PowerShell, Wake-on-LAN, or credentials. The bridge token comes only from the
container environment. Passive polling never wakes or changes the host.
Recovery requires manual action and stays within the auditable MCP path,
with no mutable parallel routine.

This applies to remote recovery and residential polling. The native Windows
startup/resume hook above only republishes the restricted port when the backend
already responds. Remote recovery and shared-service restarts are outside that
hook's scope.

GPU probing retains `StrictHostKeyChecking=yes` and defaults to a persistent
`known_hosts` file next to `gpu_probe.ssh_key_path`. The Home Assistant
container's `$HOME` is ephemeral. Using only `/root/.ssh/known_hosts` would
degrade telemetry after container recreation even with healthy Ollama and
RTX.

The `ai-bridge` image includes `python3` because the versioned executable
`$HOME/.local/share/local-ai-rtx/current/local-ai` uses Python. Eligible
tasks submitted through Home Assistant chat can run the first RTX pass
without failing locally for lack of an interpreter.

The bridge runs the same host-installed `local-ai-rtx` server. At startup, an
idempotent bootstrap maintains a managed block in
`/home/node/.codex/config.toml` with automatic tool approval and the runtime
identified by `CODEX_LOCAL_AI_RUNTIME_DIR` mounted read-only at
`/opt/local-ai-rtx`. If the runtime is unavailable, the bridge continues
serving requests and Codex uses its normal fallback. The private runtime
directory must grant read and traverse permissions to the `docker` group.
The container cannot write its contents. IDE Codex and Home Assistant chat
therefore apply `local_ai_status`, `local_ai_route`, and
`local_ai_compress_context` without the user explicitly asking for RTX use.

The bridge exposes four local endpoints without conversation content.

| Endpoint | Data | Refresh interval in HA |
| --- | --- | --- |
| `GET /usage` | Codex usage/limits and aggregate Local AI history | 2 s |
| `GET /local-ai/live` | current job, live sample, and active chats | 1 s |
| `GET /local-ai/history` | up to 40 sanitized jobs from the last 48 hours | 30 s |
| `POST /local-ai/recover` | authenticated recovery through MCP `local_ai_status` | explicit manual inject in Node-RED |

The private directory set by `CODEX_LOCAL_AI_STATE_DIR` is the canonical
source of aggregate telemetry generated by both MCP clients. Compose mounts
it in the bridge with writes restricted to the shared group and sets
`LOCAL_AI_TELEMETRY_PATH` to the mounted file. Files use mode `0660`. The host
and bridge can record job metadata only, and other users have no access.

Dashboard health status stays separate in `.agent-history`. When periodic
probing starts, the bridge overrides `LOCAL_AI_TELEMETRY_PATH` only in the
child process so the helper derives and refreshes the local status separately
from aggregate telemetry. This keeps a read-only mount from freezing status
until it expires after two minutes, which previously showed the RTX as
unavailable even with healthy Ollama and GPU.

The administrator-only **Sistema** dashboard has two tabs.

- **Codex** (`/painel-sistema/uso-codex`) shows Codex allowance, credits, cache,
  and tokens. RTX cards appear on their own tab.
- **RTX 4070** (`/painel-sistema/uso-rtx`) shows live state, GPU, VRAM, power,
  model and task, OpenAI tokens saved through compression, and chats using RTX.

On the **Uso do Codex** (Codex Usage) tab, bridge collection updates every
two seconds. The bridge gets read-only access to its own container sessions
and to local host sessions configured by `CODEX_HOST_SESSIONS_DIR`. The
image uses `BRIDGE_UID` and `BRIDGE_GID`, derived by Compose from `REPO_UID`
and `REPO_GID`, to run as a non-root user with the checkout owner's identity.
The read-only mount then allows reading new Codex directories with mode
`0700` and files with mode `0600` while preserving permissions. When migrating
a setup where the bridge used another UID, reconcile only that UID's files
in the two authentication volumes and the bridge state directory. Preserve
contents, modes, and shared groups. Do this before starting the new image,
as history also needs to adjust modes on its own files.

If a source still denies reads (`EACCES`/`EPERM`), aggregate usage responds
with `status: degraded`, reason `session_source_unreadable`, and null totals
and analytics. Independent account limits and Local AI telemetry remain in
the contract. Reads retry on the next cycle. Publish only complete totals as
complete. Telemetry endpoints serialize their result before HTTP headers.
Other failures return JSON 500 while leaving the process, `/health`, and chat
running. The bridge checks file metadata each cycle and rereads only changed
sessions. It uses no API, prompts, or plan allowance to do this. New Codex
activity normally appears within two seconds. The dashboard treats the plan
limit percentage as current for up to two minutes after a Codex CLI limit
event. It then labels it **desatualizado** (stale) and excludes it from alerts
and projections. The last value remains visible as a historical reading.
Token totals still cover only sessions preserved in the bridge container.
Other machines and Codex clients are outside those totals.

On the **RTX 4070** tab, the job and its GPU, VRAM, and power sample are
fetched every second. Availability counts as current only if the bridge
preflight is at most two minutes old. Older observations appear as
**desatualizado** (stale).

Home Assistant receives the live endpoint observation every second and the
usage aggregate every two seconds. The tab relies on this automatic polling
instead of a manual refresh button. Such a button would repeat an imminent
poll and leave the bridge health preflight on its one-minute cadence.

On the **Codex** tab, selectors offer `gpt-5.6-luna`, `gpt-5.6-terra`, or
`gpt-5.6-sol` and a compatible reasoning level. The initial selection is
always `gpt-5.6-terra` with `medium` reasoning. Users can change both
selectors for a task. Each combination has its own Codex session to avoid
resuming context with a different model. The bridge disables `apps` only for
these runs because it has no app connectors configured. This avoids
initializing the environment's `codex_apps` MCP with expired credentials
while leaving Codex outside the bridge unaffected.

### Previous dashboard presentation (superseded by the contract above)

The RTX dashboard puts **chamadas Local AI** (Local AI calls) and **saldo líquido
equivalente** (equivalent net savings) in separate charts. Calls count task
attempts. Net savings add only the difference between received context and
results that passed the quality gate and had usage confirmed by `PostToolUse`
or the Code Mode receipt, after deducting local verifier cost. The waterfall
separates unconfirmed use from confirmed context replacement and shows
confirmation coverage. Tables below show weighted reduction by task and
generator/verifier pair. Each denominator is that segment's operational attempts.
Because tokenizers can differ, this is a conservative index without billing
significance. Failures, discards, and diagnostic benchmarks contribute zero.
The helper cannot measure overhead from the OpenAI tool/API envelope and
explicitly labels it unmeasured. The operational summary exposes at most five
recent jobs and removes endpoint details to stay within the Home Assistant
attribute limit and preserve telemetry in Recorder.

The dashboard also has **Benchmark RTX — quality-first por atividade** (RTX
Benchmark by activity). The bridge reads only the versioned, sanitized
aggregate, separate from operational telemetry, and shows 15 primary rows,
ten verifier rows, five decisions, the model inventory, resources, dataset,
and hashes. Responses, thinking, full profiles, and the 983 benchmark events
stay out of Home Assistant attributes. Labels `measured`, `estimated`, and
`not_tested` distinguish estimated GPT tokens from measurements. The historical
`summarize-log` result has its own label. Current policy is deterministic,
and all bake-off calls contribute zero to operational counters.

The separate **Pivot RTX — expansão restrita** (RTX Pivot — restricted
expansion) card reads `local_ai.benchmark_restricted_pivot`. It shows four work
streams, their decisions, models and digests, and sanitized aggregates:
residual extraction, A/B/C log comparison, deterministic/embedding/hybrid
retrieval, and the decision to skip error similarity. Cases, queries, retrieved
paths, chunks, and raw events stay out of attributes. Missing values retain
their missing state, and each result is marked `MEASURED`, `ESTIMATED`, or
`NOT_TESTED`. The benchmark declares zero operational savings and stays out
of the waterfall.

The metadata-only v6 delivery A/B reproduces the raw control and treatment
for a confirmed Code Mode job. The first observation measured 4,074 control
tokens, 149 treatment tokens, and 3,925 useful tokens, or 96.3%. That percentage
applies to the specific observation. The broader offline v5 benchmark remains
at 94.8% with 8/8 acceptances. See the
[benchmark limitations](LOCAL_AI_BENCHMARK_2026-08-16.en.md).

Beyond jobs, private telemetry stores only routing-decision metadata: type,
estimated size, eligibility, availability, reason, expected savings, and the
actual delta after a successful call. UUIDs keep aggregation idempotent across
bridge restarts and data rereads. State holds totals, recent days (at most
400), and the last 40 decisions. The private log is capped at 2 MiB. Prompts,
diffs, logs, command output, and model output stay out of this store.

The bridge no longer exposes the retrospective file as a “hoje” (today)
indicator. The sample had its own date and could remain static for days, so
it could not represent current operational counts. The dashboard uses
only terminal decisions recorded on the current UTC date.

The bridge exposes `local_ai.routing` under `GET /usage`, with daily, weekly,
monthly, and all-time totals.

- **RTX delegation rate** = eligible, available tasks that used RTX /
  eligible, available tasks.
- **Weighted context savings coverage** = useful tokens from validated results /
  estimated potential savings for eligible, available opportunities.
- **Potential tokens avoidable** estimates content independently of OpenAI
  billing. Coverage is capped at 100%, and negative deltas remain visible in
  the existing savings counter.

On the **RTX 4070** tab, **Atenção de roteamento — hoje** (Routing Attention —
today) shows only actionable signals for the UTC day. These include actual
missed opportunities, their potential tokens, confirmed unavailability,
unknown availability, and technical failures after delegation. Evaluated,
eligible, and available tasks appear in a compact context row with the
availability rate among eligible tasks. Quality rejections appear only in
**Waterfall — hoje · UTC**. Retrospective audit and global potential are
outside this section because they do not correspond to today's actionable
signals. Accumulated entities and other activity, quality, and history
sections remain separate.

**Waterfall — hoje · UTC** and **Waterfall — total preservado** use identical
stages, formulas, names, and units across different time windows. They reconcile
only attempts to replace context and show technical failures, completions
without failures, unclassified quality, gate evaluations, rejections, fidelity
approvals, faithful candidates with no net gain, approvals with or without a
measured cost, unconfirmed use, and confirmed use, without a table. Every
difference between successive stages appears as a visible outcome.

Benchmarks have a separate diagnostic counter outside operational calls and
failures. The waterfall then explicitly changes units to total attempted
context, total Codex tokens, confirmed OpenAI context avoided, local gate
cost for those results, equivalent net savings, and operational useful
reduction. Useful reduction divides net savings by the counterfactual
baseline for the same UTC window, total observed Codex tokens plus the
useful savings. The formula is `saldo útil / (tokens totais + saldo útil)`
(useful savings divided by total tokens plus useful savings). Attempted Local
AI context is outside the denominator. The conservative rule remains
`max(0, contexto evitado - tokens locais do verificador)`, meaning avoided
context minus local verifier tokens, floored at zero. Tokenizers differ,
so the balance is an estimate independent of billing. Legacy results with
unproven verifier cost or use retain provisional values for auditing and
contribute zero net savings. Fallbacks appear only in diagnostics because
their notification can overlap failures, rejections, or bypasses and cannot
be added as a separate waterfall stage.

The quality yield, gate cost coverage, and classification coverage rates
are in **Diagnóstico do gate — hoje · UTC** (Gate Diagnostics — today · UTC).
They describe measurement quality and stay outside token savings.

GPU, VRAM, and power indicators display **ociosa** (idle) when RTX is
available without ongoing inference. Numeric values appear only with an
active sample so the dashboard avoids misleading `Unavailable` states
and fabricated idle readings.

The four **Atividade ao vivo** (Live Activity) indicators are presentation
entities excluded from Recorder. Their attributes change every second and
do not provide a useful historical series. The `sensor.codex_rtx_*_historico`
sensors record GPU, VRAM, and power numerically, with units and
`state_class: measurement`. In these charts, `0` denotes the absence of an
active inference sample. It does not measure physical consumption at idle.
History remains continuous while health cards represent unavailability and
signal loss. A five-second grace period for signal loss and end of use
prevents a single polling failure from fragmenting history or briefly
switching a card to **sem sinal** (no signal). At the bottom of the tab,
**Histórico de uso da RTX — últimas 48 horas** (RTX Usage History — last
48 hours) lists sanitized jobs with delegated work, local model, yield,
content quality, duration, and equivalent net savings. Benchmarks are
omitted and discards show zero savings. Results distinguish fidelity
rejection from faithful candidates with insufficient net gain. Even a 100%
quality score can yield zero savings.

Live collection runs every two seconds with a three-second timeout. This
cadence prevents command overlap seen at the earlier one-second interval
without materially delaying the operational display.

Health cards and **Job atual / último** (Current / Last Job) use the same
low-latency state as the live section to indicate inference start and finish
immediately. Cards in sections marked **hoje** (today) read only daily
aggregates. Accumulated entities are separate for totals and seven-day charts.
Counts, savings, and quality are finalized when each decision or job ends.
GPU, VRAM, power, and job state update during execution.

**Economia útil diária — últimos 7 dias** (Daily Useful Savings — last seven
days) reads the seven preserved UTC aggregates directly from the bridge.
Earlier days appear immediately even if the Home Assistant daily entity has
too little history in Recorder. The series total reconciles with the rolling
**Últimos 7 dias** (Last Seven Days) window. **Mês atual** (Current Month)
remains a UTC calendar window, and **Total preservado** (Preserved Total)
covers all telemetry. Only jobs with `quality_accepted: true`, confirmed use,
and a delta greater than the measured verifier cost increase savings.
Discards, failures, benchmarks, and legacy results lacking provable cost
or delivery contribute zero.
`confirmed_gross_useful_context_tokens_avoided` holds confirmed delta before
the gate, and `confirmed_quality_validation_tokens` holds its cost. These
permit net reconciliation without mixing provisional results or discarded
generations.

Chats appear as short identifiers (`Codex #…`). If the caller supplies
`CODEX_CHAT_NAME` or `CODEX_THREAD_NAME`, the dashboard displays that name
instead of the identifier. It never derives names from conversation
content. This allows operational correlation without exposing prompts or
titles.

**Fluxo operacional diário — últimos 7 dias** (Daily Operational Flow — last
seven days) reads the preserved UTC series directly from the bridge without
depending on Recorder time averages. Each row shows only nonzero waterfall
outcomes: useful and measurable results, fidelity rejections, faithful
candidates without gains, technical failures, unclassified results, and
approvals without a separately measured cost. Empty days are shown as having
no activity. Net savings appear separately from gate outcomes.
Benchmarks stay out. Rejections count as zero savings without registering
infrastructure failures and reduce useful reduction using the same
conservative logic as the offline benchmark. The dashboard also reports
gate yield, cost-measurement coverage, and operational classification
coverage.

The indicator grids use two columns for readability on narrow screens. The tab
follows operational order. Infrastructure health, live activity, and today's
results and quality open the three columns, with routing attention and latest
activity just below. To balance heights, context and memory follow diagnostics
in the first column, while quality and history stay in the third. Accumulated
totals, detailed decisions, diagnostics, and physical or historical charts
appear below. Priority metrics appear once at the top. Quality rejections
appear only beside useful reduction under results and quality. Useful reduction
divides equivalent net savings by the counterfactual baseline
(`tokens totais + saldo útil`). Discards and failures enter the denominator
with zero savings. The controlled reference identifies weighted reduction,
median, sample size, generator and verifier models, and lack of end-to-end
evaluation of the primary model separately. Lower sections preserve details
and history without duplicating indicators. Routing, quality, memory, total,
decision, and history groups each include a short interpretation. Health,
live activity, and the three GPU/VRAM/power charts are self-explanatory.

**Como ler** (How to Read) text provides fixed metric definitions. Current
values and conditional notices appear outside these paragraphs. Tiles use
only Home Assistant's native semantic colors. Blue and cyan indicate flow and
infrastructure, purple routing and memory, green useful outcomes, amber cost
or uncertainty, and red failure or discard. This preserves readability in
light and dark themes without custom CSS.

The terminal decision `LOCAL_AI_QUALITY_REJECTED` records both actual and
useful savings as zero. The bridge also normalizes historical decisions and
jobs without those fields so the dashboard cannot display “não mensurada”
(unmeasured) or gross reduction as useful savings. Diagnostics detail only
the most recent attempt. Technical failures remain distinct from gate
rejections.

The view uses native `sections` layout with up to three continuous columns
and `dense_section_placement: false`. Each column stacks its cards without
gaps from tall cards in adjacent columns. On desktop, the three priority
groups stay in the first visual row. On narrow screens, native responsiveness
preserves each column's order. `test_chat_rtx_dashboard_layout.py` protects
this composition.

## Verification and diagnostics

Confirm connectivity from the Codex host without changing state.

```bash
nc -vz -w 3 GPU_HOST 11435
curl --fail --connect-timeout 5 http://GPU_HOST:11435/api/tags
$HOME/.local/share/local-ai-rtx/current/local-ai status
```

For a real test, use a non-sensitive diff or synthetic input on stdin. Watch
`nvidia-smi` and `ollama ps` in WSL during generation. Expect the model to load
with `100% GPU`, VRAM usage to increase, and GPU utilization to rise above
baseline. In Home Assistant, the RTX tab should change to
**inferência local ativa** (active local inference) and display the sample
within roughly two seconds.

| Symptom | Safe checks |
| --- | --- |
| Cannot connect to `11435` | Check the Windows listener, firewall rule, and LAN route. Test with `curl /api/tags`. |
| The portproxy rule exists and `11435` still times out | Confirm the Windows listener on `:11435`. `netsh interface portproxy show` lists rules independently of active listeners. The native hook and restricted Node-RED repair can recreate only the exact rule, preserving IP Helper and VPN dependency uptime. Keep the per-incident budget. A recent recovery observation ends the cycle without manual retry reset. Keep `11434` private. |
| MCP recovery fails | Check CI and tests for the pinned release of `local-ai-rtx`. Review private configuration without exposing MAC, endpoint, user, key, or `known_hosts`. |
| `11434` is reachable from the LAN | Disable direct exposure and keep only the restricted portproxy. |
| Ollama responds without GPU | Check `ollama ps`, `nvidia-smi`, the NVIDIA/WSL driver, and model size and quantization. |
| CPU offload | Reduce model or context size. Verify that GPU inference is complete independently of response speed. |
| RTX is absent from the dashboard | Check `GET /local-ai/live`, the private telemetry file, and the HA package sensors. |
| Code Mode shows hook feedback with raw output still present | Keep the raw JavaScript object in orchestration. Test client coverage and use `python3 scripts/local-ai/run.py` before delivering large TAP output. |
| Automatic direct `Bash` routing does not run | Identify the prompt-sending client, run `/hooks` in that same client and state, and confirm `Installed = 1` and `Active = 1` for `PostToolUse`. For the VS Code extension, reload the window and open a new conversation. |

## Reproducing the setup in a fork

1. Prepare a Windows host with an NVIDIA GPU, WSL2 Ubuntu, and Ollama. Enable
   systemd in WSL and check local inference with `nvidia-smi` and `ollama ps`.
2. Create portproxy `GPU_HOST:11435 -> 127.0.0.1:11434` and a firewall rule
   restricted to the Codex host IP. Verify `/api/tags` from the client.
3. Install a model that fits entirely in VRAM and run
   `local-ai benchmark --model <modelo>` before choosing it as default.
4. Create private `local-ai.json` on the Codex host and, if using the bridge,
   in the container's private Codex volume. Adapt preflight paths to each
   environment.
5. In every Codex client that submits prompts, run `/hooks`, review the project
   hook, and require `Installed = 1` and `Active = 1` for `PostToolUse`.
   Reload the client after approval. In VS Code, use `Developer: Reload Window`
   and start a new conversation. Keep `AGENTS.md` pointing to the global MCP.
   Leave `UserPromptSubmit` unconfigured.
6. Bring up the bridge and Home Assistant, then validate `/usage`,
   `/local-ai/live`, and both dashboard tabs.

Before publishing a fork, run `node scripts/docs-check.mjs` and
`scripts/security-scan.sh`. Keep real endpoints, firewall rules, SSH keys,
telemetry, prompts, and chat history out of version control.
