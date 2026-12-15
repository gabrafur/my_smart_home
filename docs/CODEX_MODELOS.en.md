# Codex models: always the newest of the category

[Português (principal)](CODEX_MODELOS.md) · [English](CODEX_MODELOS.en.md)

Codex models are chosen by **category** (Luna, Terra, Sol, Astra), never by a fixed version:
always use the newest model of the chosen category. A nightly stage in `atualizacoes_diarias`
keeps that current without intervention.

## Nightly `codex-models` stage

At 06:55 the canvas requests the stage through the host update bridge. The host runs
`scripts/codex-models.mjs refresh`, which reads the official catalog through the installed
Codex CLI, keeps only listed API models named `gpt-<version>[.<minor>]-<category>`, writes the
newest per category to `.local-state/codex-models/current.json` (local, outside Git), moves the
default `model` of `~/.codex/config.toml` forward only inside its category, and calls the Root
helper `/usr/local/sbin/smart-home-codex-model-reconcile` (source
`scripts/codex-model-reconcile-root.py`) through `sudo -n` with no arguments. A missing or
invalid catalog, or one without Luna, Terra or Sol, fails closed and changes nothing.

## Full-access maintenance (sealed profile)

The sealed repair code accepts the enrolled model as data, but only a **Sol** slug, and resume
still requires an exact readback. The Root helper is the only automatic writer: it trusts the
catalog only as a regular, non-writable file of the repository user, requires Sol with `high`
reasoning, never downgrades, waits (`maintenance=refused`, retried next night) while a resume
is unverified or the task coordinator is busy, refuses a drifted hash chain, and rewrites the
repair policy, the component policy pin and the guard unit literal atomically with readback,
full rollback and `daemon-reload`. On 2026-12-02 maintenance moved from `gpt-6.1-sol` to
`gpt-6.2-sol` through this automatic path after the Root release `codex-model-r1`.

## Consumers and tests

Weekly documentation review queries `codex debug models` under the scheduler account.
It picks the newest listed API-enabled Terra supporting `medium` effort. If none qualifies,
it picks the newest Luna meeting the same requirements. Without a candidate it stops
before starting the agent. Remote rejection ends the run with `model_incompatible`
and no second attempt. In the worker environment,
`node scripts/weekly-docs-review.mjs --check-model` reports local selection only.

The Kia UVO merge worker uses `newestModel("terra", <reviewed pin>)`.
Agent routing in `.codex/instructions/codex-general.md`
is by category. Tests: `scripts/codex-models.test.mjs`,
`scripts/test_codex_model_reconcile_root.py`, `scripts/daily-update-request.test.mjs` and
`nodered/tools/test-codex-models-flow.mjs`; canvas order RESET → M1 → M2 → M3, all dry-run.
