# Historical handoff: privacy and recovery of the arrival flow

[Português (primary)](HANDOFF_LIMPEZA_HISTORICO_GIT.md) · [English](HANDOFF_LIMPEZA_HISTORICO_GIT.en.md)

> **Archived.** Names, times, routes and residential observations were removed.
> The current state is in the [security context](ILUMINACAO_SEGURANCA_NODERED.en.md),
> the [recovery inventory](SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.md) and
> the [sanitization case](AUDITORIA_SEGURANCA_REPO_PUBLICO.en.md).

## Context

The original work brought together two fronts that needed to stay separate:

1. remove private data from the current branch and decide how to handle the
   history;
2. make an event-driven arrival flow safe against stale state, restarts, rate
   limits and unavailable integrations.

## Preserved decisions

- flows and documentation use roles such as `resident_primary`,
  `vehicle_primary`, `exterior_light` and `security_panel`;
- distance is only auxiliary evidence; a missing binding does not authorize a
  physical effect;
- snapshots, timestamps and persisted ownership have limited validity;
- cloud integration refresh respects cooldown, backoff and deduplication;
- the public source of truth is `nodered/flows.json`; legacy generators cannot
  overwrite a newer recovery;
- rewriting Git stays destructive, optional and outside the automatic flow.

## Sanitized timeline

| Milestone | Result |
| --- | --- |
| T0 | scanner identifies metadata classes and improper paths |
| T+1 | private bindings replace public literals |
| T+2 | readiness, stale state and ownership gates are added |
| T+3 | replay covers restart, event order, retry and safe degradation |
| T+4 | canonical validation integrates security, privacy and runtime tests |

## Reproducible evidence

```bash
npm --prefix nodered run flows:validate
npm --prefix nodered run test:all
scripts/security-scan.sh
make privacy-check
```

The tests use synthetic events and roles; they do not depend on a real arrival,
coordinates, a personal notifier, map, route or residential schedule. Physical
validation stays the human responsibility of the derived installation and is not
a claim of this public repository.

## Lessons

- deterministic replay proves logic and recovery, not the behavior of a real
  device;
- side effects must fail closed until context and ownership are reconciled;
- a cloud integration is an optional input, subject to external limits;
- a public handoff must record invariants, not domestic episodes.
