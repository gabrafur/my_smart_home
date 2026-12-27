# Codex models: always the newest of the category

[Português (principal)](CODEX_MODELOS.md) · [English](CODEX_MODELOS.en.md)

Codex models are chosen by **category** (Luna, Terra, Sol, Astra), never by a fixed version:
always use the newest model of the chosen category. A nightly stage in `atualizacoes_diarias`
keeps that current without intervention.

## Explicit selection for tasks and reviews

The canonical policy in [codex-general.md](../.codex/instructions/codex-general.md)
applies to Codex and Claude Code. Before initial inference, choose the least
expensive model and proportional effort for the role (task, author, review or
verification), using the catalog and supported client controls. Do not inherit
the last UI selection automatically; Astra and Claude's highest-cost tier are
exceptional. Record the requested profile and verify the effective one.
Ordinary independent reviews use their own profile, except where the protected
contract requires parity: select a suitable common profile up front and retain
sealed verification.

Either Codex or Claude Code may validate changes, run the required tests and
perform an independent review in a separate read-only thread. Choose based on
access, evidence, cost and risk. Record the commands, results and limitations.
Keep all required checks, approvals and reviewers. Where author and reviewer
must match, select the same model and effort before authoring. A second
provider can supplement that review but cannot replace it.

The Home Assistant card starts in automatic mode. Manual category and effort
apply to one successful send. Reloading restores the draft only. The bridge
uses the visible Codex catalog and selects the newest compatible family member.
Before sending a task to Claude Code, the bridge queries its catalog and resolves
Haiku for simple tasks (low) or Sonnet for engineering and review (medium)
and high risk (high). If the profile is unavailable, the bridge stops the
request. The resolved version and effort stay fixed for the session.
The response separates requested and observed values. Missing
telemetry stays null. Session keys separate profiles. The rules in
`ia-bridge/model-routing.js` use task wording as a heuristic. They confer no
authority and cannot select Astra or Opus. Exceptional work requires a separate
deliberate choice with a technical reason in a supported client.

For the isolated Eva executor, run
`python3 scripts/raspberry-mcp/eva-routing/build.py BASE OUTPUT` on an isolated
PC with the exact reviewed offline source pair and a new output directory.
The generator checks both input hashes. Leave the historical runtime export
untouched. Review all three output files independently and use administrative
approval with a recoverable baseline, the owner's authenticated decision and readback.
Publishing Git alone does not install the executor or rebuild the bridge.

At creation preflight the executor reads `model/list` and assesses the objective
and acceptance criteria. It records the decision in the audit log before
`thread/start`. Compare `requested_profile` and `start_profile_verified` on the
same operation. Opening a thread runs no inference. An unverified start remains
distinct from a verified project binding. The registered resume must match the
pin before each explicit `turn/start`. Check the matching turn metadata to
prove execution. Preserve legacy resumes and reconcile uncertain outcomes
without replaying them.

## Local development batches

Both local launchers use [BatchLauncher](../scripts/codex_batch.py). The
trusted local adapter supplies the authenticated RPC method and project root.
Keep the socket, credentials and session receipts private. When rebuilding
a launcher, install the reviewed module beside the adapter, verify its hash
against the published commit and retain the existing connection checks.
Publishing a commit alone does not update a private installation.

| Choice at creation | Work | Family and effort |
| --- | --- | --- |
| `simple`, `verify` | Small task or bounded check | Luna / low |
| `batch` (default), `review` | Engineering or ordinary review | Terra / medium |
| `complex` | High complexity or risk | Sol / high |
| `--match AUTHOR_ID` | Protected parity | Exact author model and effort |

Pass the name and options to `BatchLauncher(call, cwd).start(name, options)`.
The launcher checks every catalog page, chooses the newest compatible visible
model and verifies the creation reply and thread readback. Save the returned
ID, path, model and effort. On an uncertain start, reconcile the ID before
retrying. Use `turn(thread_id, text)` to verify the bound profile on resume and
send both settings explicitly. A mismatch stops the turn.

For protected work, choose the common profile before starting the author.
Create a separate review thread with `--match`. Keep the required read-only
controls, reviewers and approvals. The flag only matches the profile.
Reserve `--keep-protected` (`keep_protected=True`) for continuing the same
protected work already bound to Astra. A new batch gets a fresh selection.
To diagnose unexpected Astra use, check the actual launcher, creation receipt
and turn metadata. A client can override the project default. Run
`node --test scripts/codex-batch.test.mjs` to exercise the contract offline.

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
For each run it considers the newest listed API model in each family that supports
`medium` effort and is not marked deprecated or discontinued. It prefers Luna, then
Terra, reserving Sol for when neither qualifies. This is a cost preference because
the catalog does not publish token prices. An explicit provider rejection ends the run.
The worker remembers the rejected version while it remains eligible in the catalog,
so the next run can select another family or a newer version. Without a candidate
the worker stops before launching the agent. In the worker environment,
`node scripts/weekly-docs-review.mjs --check-model` reports local selection only.

The Kia UVO merge worker uses `newestModel("terra", <reviewed pin>)`.
Agent routing in `.codex/instructions/codex-general.md`
is by category. Tests: `scripts/codex-models.test.mjs`,
`scripts/test_codex_model_reconcile_root.py`, `scripts/daily-update-request.test.mjs` and
`nodered/tools/test-codex-models-flow.mjs`; canvas order RESET → M1 → M2 → M3, all dry-run.
