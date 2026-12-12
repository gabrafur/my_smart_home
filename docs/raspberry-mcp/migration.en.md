# Permanent paths and evidence preservation

[Português (primary)](migration.md) · [English](migration.en.md)

The permanent entry point is [README.md](README.md). Operational names carry no
dates; observation dates stay in the content or in the receipts it refers to.
Old references keep resolving through short compatibility files, without
duplicating the manual.

| Previous path in `docs/` | Destination in `docs/raspberry-mcp/` |
| --- | --- |
| [RASPBERRY_MCP_ADMIN_AND_PORTABILITY.md](../RASPBERRY_MCP_ADMIN_AND_PORTABILITY.en.md) | `README.md`, `architecture.md`, `installation.md`, `tools.md`, `operations.en.md` and thematic references |
| `RASPBERRY_READONLY_MCP.md` (removed) | `reference/read-only-base.md` |
| `RASPBERRY_CODEX_TASKS.md` (removed) | `reference/task-control.md` |
| [RASPBERRY_MCP_MAINTENANCE_MATRIX.md](../RASPBERRY_MCP_MAINTENANCE_MATRIX.en.md) | `maintenance/matrix.md` |
| [RASPBERRY_MCP_MAINTENANCE_STAGE1.md](../RASPBERRY_MCP_MAINTENANCE_STAGE1.en.md) | `maintenance/stage1.md` |
| [RASPBERRY_MCP_EVIDENCE_STAGE2.md](../RASPBERRY_MCP_EVIDENCE_STAGE2.en.md) | `maintenance/evidence-stage2.md` |
| [RASPBERRY_MCP_OPERATIONS_PROPOSAL.md](../RASPBERRY_MCP_OPERATIONS_PROPOSAL.en.md) | `maintenance/proposals.md` |

The once monolithic manual was split by headings, keeping the contracts and
evidence links per topic. Git history keeps the earlier content. The public
indexes point to the new destinations; historical memory references keep their
original hashes and must not be presented as verification of the new bytes. The
general Raspberry health documentation stays in its own
[manual](../RASPBERRY_PI_SYSTEM_HEALTH.en.md), because it also serves producers
that do not belong to the MCP.

The four maintenance files (`RASPBERRY_MCP_MAINTENANCE_MATRIX.md`,
`RASPBERRY_MCP_MAINTENANCE_STAGE1.md`, `RASPBERRY_MCP_EVIDENCE_STAGE2.md` and
`RASPBERRY_MCP_OPERATIONS_PROPOSAL.md`) cannot be removed: the documentation
index repair (`docs_snapshot_repair.py`, installed as root) reads these paths
when building `maintenance_capabilities`. Without them, the tool answers
`operation_unavailable` to every client. That is what happened from 22/11/2026
(commit `a7a8ee2`) to 26/11/2026, and during that period Eva lost the procmon
diagnostics and all of maintenance.

Sources, manifests, licenses and the README of each package stay next to the
code in `scripts/raspberry-mcp/`; the operational index references these
contracts without copying the package into `docs/`. `*-candidate` and
`runtime-source` packages still identify candidates and sanitized exports; their
location in the repository does not turn them into installers of the active
policy.

Frozen plans, approvals, IDs, receipts, backups and private state were not
renamed, deleted or archived. These artifacts have their own identity and are
needed for reconciliation. A private index may locate them without exposing
their content; any archiving must wait until the operations that reference them
are closed. A future removal of the compatibility files requires explicitly
reconciling the consumers and the historical evidence.
