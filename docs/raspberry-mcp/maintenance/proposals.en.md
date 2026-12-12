# Operational proposals — not enabled yet

[Português (primary)](proposals.md) · [English](proposals.en.md)

> Historical reference of the stage or candidate described. The current catalog
> and admission must be checked in the [operational index](../README.md).

This specification bounds what is missing for priority 2. It grants no
permission and is not an implementation ready to run. Each contract must have
isolated tests and approval of its scope before it is exposed to the authorized
MCP client.

## Read-only maintenance catalog

Exact candidates in the `/mnt/data/docker` project:

- `scripts/process-git-backup-request.sh`
- `scripts/git-backup.sh`
- `scripts/process-update-stage-request.sh`
- `scripts/run-daily-host-update.sh`
- `scripts/offsite-backup.mjs`
- `scripts/container-readiness.mjs`

Admission by versioned public content, a reviewed hash and refusal of external
changes, symlinks or sensitive content. Inclusion for reading must not add them
to the editable catalog. For these workers run directly from the checkout,
record the logical execution path and the observed hash; that does not prove the
worker finished a cycle. For MCP code copied into `/usr/local/lib`, compare the
source with the installed copy and record any divergence.

## Worker validation

Proposed contract `backup_worker_validate`: a temporary copy of the admitted
scripts, syntax and queue/lock tests with a fake backup executable and a
temporary trigger directory. It must block inherited credentials, Docker access
and network. It must validate success, deferred, failure, duplication and
reconciliation. Do not run `git push`, `daily-cycle`, restore or the workers
pointed at real directories. Adapting the suite to this restricted environment
is still missing.

## MCP deployment

Proposed contract `mcp_release_prepare/apply/status/revert`: only the MCP
modules of an immutable release, reviewed by hash. The preview includes
source/installed hashes, validations, exact files and any restart of the tunnel
only. Require a durable record before applying, an exclusive lock, verification
of the installed hashes, a protocol probe and one sanitized read. After a
timeout, check hashes and service before repeating. Rollback only to a preserved
earlier release, without touching credentials, data or residential services. It
needs a restricted privileged helper that is not implemented or authorized yet.

## Backups

Proposed contract `backup_retry_prepare`: it does not run a backup; it reports
the existing request, producer, lock, reason, impact and success criteria. A
later apply must coalesce the request, use the canonical worker, follow the same
identifier and not remove locks. The Git backup may commit/push; that effect and
its destination must be explicitly approved before enabling apply. Offsite may
involve network, encryption and an interruption foreseen by the producer; it
depends on a separate scope. Real restore stays blocked until there is isolated
validation and an approved recovery.

## Functional readiness

Propose fixed, bounded probes without credentials: Home Assistant local HTTP,
the Node-RED authentication endpoint and an MQTT handshake without publishing
or subscribing to topics. A refused authentication answer only proves that the
protocol answered, not an authenticated success. These probes require deciding
explicitly how to reach the service namespace without opening arbitrary
destinations. Do not use the existing MQTT helper that reads credentials. Even
a successful probe does not prove every residential automation.

## Reload and residential deployment

No generic operation will be offered. Each component must specify exact files,
validation, native API/mechanism, impact, timeout, readiness and rollback. In
Node-RED, editing a function is not the same as generating and deploying flows;
the repository's layout, dry-run and observability gates remain mandatory. Home
Assistant requires specific validation before a reload. Changes to volumes or
databases will have no automatic downgrade.
