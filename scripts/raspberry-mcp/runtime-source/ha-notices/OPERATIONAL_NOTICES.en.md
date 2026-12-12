# Persistent operational notices

[Português (primary)](OPERATIONAL_NOTICES.md) · [English](OPERATIONAL_NOTICES.en.md)

The `operational_notices.cjs` extension recognizes the storage growth notice
and Codex projection and recovery notices. An exact title and a complete,
reviewed body yield only codes from the `operational_notice_templates.json`
catalog. The pattern uses `Área: assunto` (Area, subject), preserves `TESTE — `
in the input, and formats the storage notice's occurrence in bold and local
time. Current bodies require the producer's fixed footer. Detection still
recognizes historical formats for active notices. Source numbers and text
stay hidden. Suffixes and sections outside reviewed formats retain conservative
wording.

The storage notice reports a cleanup request. The result requires a separate
receipt. The Codex notice describes projected usage and cannot verify actual
provider quota or task completion. Coverage is limited to persistent notices,
excluding full mobile push history.

Category, legacy summary, IDs, revision, and event counters retain their
values. Reloading the current state to enrich content leaves event count,
subscription, and budget intact. The sanitizer and catalog shared with Node-RED
remain independent of this HA collector extension.

The reader also recognizes the hash of the exact public identifier
`raspberry_storage_health` used by the canonical producer. If reviewed body
tokens are absent, it displays only the producer identity and directs readers
to `storage_health` in `maintenance_capabilities`. Unknown numbers, severity,
and text remain unknown, as does any cleanup or recovery. The reader
improvement requires no collector restart and preserves the subscription, IDs,
revisions, and events. The body coverage error remains explicit.

Deploy the catalog and reader before the producer and verify all hashes and
dependencies. Restart only the notification collector, once, after closing the
dependency chain. Preserve the cache and receipts. Reconcile any uncertain
result before attempting another restart, delivery, or application. Tests
exercise Python rendering, private suffixes, legacy contracts, and revision
and event preservation.
