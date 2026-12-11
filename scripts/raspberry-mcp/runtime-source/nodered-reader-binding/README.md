# Closed Node-RED diagnostics reader binding

The eight modules retain their reviewed native capture provenance.
`SOURCE-MAP.json` preserves the original source hashes and observation times;
its export hashes also describe the current versioned references. Three
explicit post-capture changes add incident correlation, duplicate-effect
protection, bounded discovery and closed refusal reasons. Their normalization
notes distinguish these updates from the historical captured bytes. Neither
provenance nor a versioned reference proves current admission or installation.

Historical module docstrings saying `UNINSTALLED` or `UNACTIVATED` are retained
byte for byte. They do not describe the current runtime. Query the real MCP
capabilities for current admission and operation receipts for effects.

Run synthetic tests without root or a production policy:

```sh
python3 -I -S -B -m unittest discover -s scripts/raspberry-mcp/runtime-source/nodered-reader-binding -p 'test_*.py'
```

Tests use disposable files and simulated native adapters and sockets. They
use documentation-only address ranges, never addresses from a live policy. They
cover protected files, concurrency, duplicate requests, uncertainty, restore,
revocation, the bounded inactive-reader wait, fixed Docker metadata and
broker/transport gates. The frontend fixture preserves prior schemas and pairs
the fixed revocation action exclusively with its revocation tool. They do not
prove a live network repair, a client confirmation or autonomous execution.

The optional sealed client event policy is distinct from native admission and
server scheduling. Missing or invalid approval does not activate it; revocation
preserves operation receipts and closes further effects. A client approval
still requires each executor preflight and any confirmation the interface needs.
The native wait observes the existing reader for up to 30 seconds before an
intent; the fixed client timeout is 48 seconds, below the frontend's 50 seconds.
Neither deadline is a guarantee against OS or I/O delays. Uncertain effects
always require status and reconciliation instead of another write attempt.

See the [operator reference](../../../../docs/raspberry-mcp/reference/nodered-reader-binding.md)
for scope, installation dependencies, recovery and deployment limitations.
No policy, credential, live identifier, ledger, unit or installation approval
is distributed here. Copying these files cannot enable maintenance.

## Read-only System dashboard projection

The first page of `project_files` with category `homeassistant` advertises
two virtual read-only rows when the pinned projection is available. Use their
IDs with `project_read` and follow the returned `next_offset`. Each page
repeats the SHA-256 of the complete UTF-8 `text` and the projection IDs change
whenever the receipt changes. The catalogue's existing offsets and total still
describe its static entries. Projection reads use the existing catalogue
admission and record a server-generated `observation_id` in the audited reply.
The raw dashboard follows the original acceptance guard.

The receipt pins the SHA-256 of the Portuguese source and the generated
English derivative. For a reviewed local YAML release it identifies the Git
base and leaves the source revision and Git blobs unset. Historical Git
releases identify the exact commit and blobs. The read contains the projected
card fields and display windows of Saúde and Servidor.
Use a separate Home Assistant read to verify the effective configuration.
Projection replies identify the effective configuration as unknown because
their evidence covers the reviewed YAML source.

An offline reviewer can regenerate the local receipt with
`node scripts/raspberry-mcp/runtime-source/nodered-reader-binding/prepare_system_dashboard.mjs --reviewed-tree <git-base> <pt-sha256> <en-sha256>`.
Use the base and source hashes recorded in the receipt. The builder verifies
both files before parsing and compares both views by projected fields. The MCP
frontend reads the fixed receipt by its SHA-256 pin.

For a reviewed host-specific release, the artifact targets are
`/app/observation-route.mjs` and `/app/system-dashboard-projection.json` inside
the existing MCP chroot. The Root maintainer captures exact before-images and
checks staged hashes, file ownership and modes. Compare each installed
before-image immediately before replacement and install the receipt first.
The projection belongs to the read frontend, so the broker, native approval
and systemd drop-ins retain their existing hashes.

Accept through the official MCP client by discovering and paging both
virtual rows, checking digests, refusing a path outside the catalogue and
confirming the existing raw guard still rejects mismatches. A new connection
loads the installed JavaScript. Repeat discovery and reads from Eva and
correlate its `observation_id` when a client observation is required.
To revert, compare installed after-images, restore the previous frontend
first and restore the previous receipt state. Verify the catalogue over a
fresh connection; reconcile installed hashes when the cutover result is
uncertain.
