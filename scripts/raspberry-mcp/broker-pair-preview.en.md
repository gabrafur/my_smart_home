# Preview an isolated update of the two brokers

[Português (primary)](broker-pair-preview.md) · [English](broker-pair-preview.en.md)

Run `python3 -B scripts/raspberry-mcp/broker-pair-preview.py --rehearse`
from the candidate checkout. The rehearsal uses temporary copies and verifies
replacement, metadata preservation, cold rollback, and refusal when a target
has changed. The before-images come from pinned Git revisions. The rehearsal
works after the candidate is committed when those revisions are present in the checkout.
Run the same program with `--preview` in a context that already permits reading
both installed targets. The preview checks the four pinned SHA-256 digests, compiles
the candidates without executing them, and reads file identity and unit health.
Both modes return JSON. The program writes only to the rehearsal's temporary directory.

## Handoff to the maintainer

1. Attach the preview and rehearsal JSON to the operation shown by the approved
   executor in the interface. The proposal covers the two `broker.py` files
   identified in the preview. Approval must bind the digests to the targets.
   If the interface offers no equivalent scope and rollback, stop at the preview.
2. With the authorized maintenance lock held, confirm both targets' digests,
   metadata, and health again while both collectors are idle. Save independent
   before-images in the operator's private storage with their digests, owners,
   groups, modes, and extended attributes. Preserve receipts and broker state.
   Any mismatch blocks replacement.
3. For the approved operation, stage both files on the same filesystems as
   their targets. Verify bytes and metadata and record intent before the first
   rename. Reread each target's identity immediately before renaming and verify
   the result afterward. A rename is atomic for one file at a time. Record the
   outcome for each target in the same receipt. If interrupted or uncertain,
   consult that receipt and compare both files with the preview digests before
   deciding. Suspend the operation if the state diverges. Replacement requires
   neither starting units nor reloading systemd.
4. For cold rollback, use the same scope and compare every target with the
   reconciled state. Restore only files that still match the candidate installed
   by the operation. Check the digest and metadata against the before-image
   and record the result in the same receipt. Preserve any later changes and
   leave the receipt open if anything diverges.

## Verification after scheduled collection

- Wait for the existing timers. Confirm successful scheduled runs, loadable
  file digests, and an advancing `observed_at` in the sample. A change to
  `written_at` alone does not prove that the router was observed again.
- Through MCP, compare the `collector_recovery` `status` with the snapshot's
  `observed_at` when the currently approved profile offers that read. The call
  uses the collector observation record. Its timestamp and age must match the
  sample within rounding and the time elapsed between reads.
- Read `sensor.roteador_internet` using `ha_states_read`. If the result still
  reports `age_basis=home_assistant_last_report`, keep verification of the WAN
  age projection pending. The two-broker fix changes the collector freshness
  evidence. The clock reported by `ha_states_read` belongs to a separate reader.
- Use the isolated broker replays to verify old samples, an indeterminate WAN
  field, and an explicitly disconnected WAN. Compare a prolonged gap with the
  900-second threshold. Preserve SSD kernel alerts and the collection-gap
  diagnostic.
