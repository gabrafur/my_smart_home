# Recommended GitHub repository settings

[Português](GITHUB_REPOSITORY_SETTINGS.md) · [English](GITHUB_REPOSITORY_SETTINGS.en.md)

The table records the settings observed through the GitHub API on 2026-08-24.
Recheck the current settings in GitHub before applying recommendations.

## Observed and recommended state

| Area | Observed | Recommended | Why |
| --- | --- | --- | --- |
| Template repository | **on** in the previous audit | review after publishing GPL-3.0-only | this patch has not changed remote settings |
| `main` protection/ruleset | no protection or ruleset | create an active ruleset for `main` | blocks accidental force-push and deletion |
| Required pull request | not required | require for contributors; preserve an explicit owner bypass only if the direct personal workflow remains | external work is reviewed without silently changing owner practice |
| Required check | none | require **Canonical public validation** after confirming its displayed PR name | aligns merges with `make validate-public` |
| Linear history | not required | require | simplifies audit and commit-based recovery |
| Force-push/deletion | possible without a rule | block | protects history and the default branch |
| Merge strategies | merge commit, squash, and rebase on | keep **squash**; turn merge commits off; rebase optional | reduces combinations and keeps history focused |
| Delete branch on merge | off | enable | removes merged contribution branches |
| Private vulnerability reporting | enabled | keep | provides the private channel named by `SECURITY.md` |
| Actions | on; all actions allowed; SHA pinning was optional at the previous audit | pin workflows by full SHA and enforce it on GitHub | reduces supply-chain exposure |
| Default workflow permission | read; workflows cannot approve PRs | keep | least privilege |
| Dependabot alerts/security updates | enabled | keep and use the weekly CI dependency configuration below | finds vulnerabilities in lockfiles |
| Secret scanning/push protection | both enabled | keep; consider non-provider patterns/validity checks if useful | complements local scanners |
| Topics | 9 relevant topics | keep; consider `self-hosted`, `observability`, `disaster-recovery`, `mcp`, `home-automation` | improves discovery without fabricated claims |
| Description | present and accurate | keep | accurately identifies the stack and event-driven design |
| Homepage | empty | optional: a real published documentation site | do not invent a site |
| Social preview | not exposed by the checked API | upload `docs/assets/github-social-preview.png` | synthetic, legible identity |
| Releases | CalVer tags `vYYYY.MM.N`; `.github/workflows/release.yml` publishes each tag with its [changelog](CHANGELOG.md) section | tag a commit on `main` when a meaningful set of changes is validated; forks follow releases | gives forks a stable point without an artificial cadence |
| Wiki | on | turn off | versioned `docs/` is authoritative |
| Projects | on | turn off while unused publicly | removes an empty surface |
| Discussions | off | turn on with a Q&A category once the owner commits to answering fork questions; until then keep off | gives forks a place to ask without opening issues, but an unattended channel hurts more than it helps |
| Issues | on | keep | sanitized forms guide reports |

## CI dependency updates

Workflows pin each external action to the full SHA of an upstream commit.
The version comment on the same line lets Dependabot update the readable
reference as well. Keep **Require actions to be pinned to a full-length
commit SHA** enabled under Settings → Actions → General.

[Dependabot](../.github/dependabot.yml) proposes weekly updates for actions
and direct dependencies in `validation/` (minor and patch). Review the diff
and the **Canonical public validation** check before accepting. Pay particular
attention to release notes when an action changes major version. The audit
export that writes its run identifier to `main` runs only on pushes to that
branch. Node-RED continues to own runtime dependency updates through `atualizacoes_diarias`.

## Suggested `main` ruleset

1. Target the default branch and set enforcement to **Active**.
2. Block deletion and force-push; require linear history.
3. Require pull requests for external participants and one approval whenever
   another reviewer is available.
4. Require resolved conversations and an up-to-date branch before merge.
5. Require `Canonical public validation` and reject stale status.
6. If direct owner pushes remain, give bypass to that owner only—not generic
   GitHub Apps or all administrators.

The bypass is an explicit operational decision; it is not a claim of complete
branch protection. CI runs on every push to `main` and on every pull request
(against its merge result); a branch without a PR is validated only by the
local `pre-push` hook or a manual run (`workflow_dispatch`).

## Template versus fork

The owner selected [GPL-3.0-only](LICENSING_DECISION.md) for original project
work. **Use this template** was previously observed as enabled; this patch
has not verified or changed the remote setting.

A **fork** is appropriate for changes proposed back to this repository. Keep
examples synthetic, work on a branch, and follow
[CONTRIBUTING](../CONTRIBUTING.md). If using the template, validate the path
with no real data:

```bash
git clone NEW_REPOSITORY_URL smart-home
cd smart-home
make bootstrap-test
make validate-public
make demo
make demo-test
```

`make bootstrap` is a separate deliberate step: it creates missing private
templates only and cannot reproduce the original household.

## Manual UI checklist

- [ ] Review the **Template repository** setting after publishing the license.
- [ ] Settings → Rules → create and activate the ruleset above.
- [ ] Settings → General → adjust merge methods and automatic branch deletion.
- [ ] Settings → Security → keep private vulnerability reporting, Dependabot
  alerts/security updates, secret scanning, and push protection enabled.
- [ ] Settings → Actions → General → verify the full-SHA requirement and
  keep workflow permissions read-only.
- [ ] About → upload the social preview; review topics, description, homepage.
- [ ] Turn Wiki/Projects off if they remain unused; decide on Discussions (above).
- [ ] To publish a version: on `main`, move the *Unreleased* entries of the
  [changelog](CHANGELOG.md) into a `vYYYY.MM.N` section, then push that tag
  (or create the release with that new tag in the GitHub UI); the release
  workflow fills the notes from the changelog.
- [ ] Keep a few open issues labelled `good first issue`, each with scope, files, and how to validate.

Do not require a check until it has appeared on a pull request. A mistyped
context can block every merge.
