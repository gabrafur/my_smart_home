# Historical case: sanitizing the public repository

[Português (primary)](AUDITORIA_SEGURANCA_REPO_PUBLICO.md) · [English](AUDITORIA_SEGURANCA_REPO_PUBLICO.en.md)

> **Archived.** This record explains a past decision. For the current contract,
> use the [privacy model](PRIVACY_MODEL.en.md), the
> [public/private boundary](PUBLIC_PRIVATE_BOUNDARY.en.md), `.gitignore` and the
> executable scanners.

## Problem

A publication review found that the tracked configuration mixed reusable code
with runtime state and persistent identifiers of one installation. Even without
a detected credential, metadata of this kind can reveal people, location,
network or hardware.

## Root cause

- old exceptions in `.gitignore` allowed Home Assistant registries;
- some flows and packages used literals where indirection should exist;
- operational documentation treated values of one installation as examples;
- removing files from HEAD did not remove objects still reachable in the
  history.

## Sanitized investigation

| Milestone | Technical evidence |
| --- | --- |
| T0 | inventory of tracked files and ignore rules |
| T+1 | HEAD scanner for credentials, coordinates, network and physical IDs |
| T+2 | separate history scan, without reproducing the values found |
| T+3 | negative tests with synthetic fixtures to prove detection |
| T+4 | validation of Compose, JSON/YAML, links and flows after the fix |

The investigation told a **rotatable secret** apart from **persistent
metadata**. The snapshot did not confirm credentials in Git, but did confirm
that private data had been tracked in the history. So the answer combined
prevention in HEAD with a separate decision about a destructive history
rewrite.

## Fix

- runtime state became fully ignored;
- specific values moved to secrets, `.env` or private bindings;
- public flows use logical roles and fail safely when the binding is missing;
- examples now use reserved values or placeholders;
- `scripts/security-scan.sh`, `scripts/privacy-check.mjs` and negative tests
  joined the canonical path `make validate-public`;
- public memory was separated from agent transcripts and runtime.

## Git history

Rewriting history is a distinct operation: it changes SHAs, requires a
non-fast-forward publication, affects clones/forks and does not revoke external
copies. The review produced an isolated, verifiable procedure, but did not make
it automatic. Any future run requires explicit authorization, a backup, a
disposable clone, a post-rewrite scan and a plan to realign consumers.

This case holds no values, names, device counts, times, routes, coordinates or
instructions that depend on the original residence.

## Current validation

```bash
scripts/security-scan.sh
make privacy-check
node scripts/docs-check.mjs
make validate-public
```

The tests confirm that forbidden files are not tracked, that malicious synthetic
fixtures are rejected, that findings do not echo values and that documentation,
bindings, memory and restore respect the public boundary.

## Lessons

1. A public repository needs a conceptual allowlist, not just a token search.
2. Runtime, agent memory and documentation have different life cycles.
3. Logical roles make code demonstrable without publishing the physical
   topology.
4. Sanitizing HEAD is not the same as cleaning the history.
5. Editorial security needs executable tests and synthetic fixtures.
