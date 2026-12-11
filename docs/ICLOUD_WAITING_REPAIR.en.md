# Manual repair for a shared entry

[Português](ICLOUD_WAITING_REPAIR.md) · [English](ICLOUD_WAITING_REPAIR.en.md)

The [reauthentication candidate](../scripts/raspberry-mcp/icloud-waiting-repair-candidate/manifest.json) addresses an entry that reaches `waiting_for_user` with `delivery_unknown` and has no accessible repair form. Once the fix is loaded, Home Assistant offers one form per loaded iCloud entry, including when two presence profiles share the account. Opening the form makes no login, code or location request. Canceling keeps the entry blocked. Subsequent refreshes of that loaded entry leave the form closed.

The repository package is a candidate for enrollment. Before release, verify the base, file hashes and reverse patch against the manifest. The executor must admit the current container and image and recognize the proof format emitted by the adapter. Run `validate_icloud_deployment` against the enrolled revision and obtain interface confirmation to apply it. If the pinned container has been replaced, inspection fails before baseline comparison. The MCP diagnostic patch reports this as `sealed_container_inspection_failed`.

For acceptance, open the entry repair under **Settings → Devices & services**, confirm there is one form for the account, and cancel. Verify that the entry stays blocked. After manual reauthentication, compare each profile’s original Find My position timestamp with its previous value. Observe iCloud selection when the mobile app naturally becomes ineligible. An entity update timestamp alone cannot establish that a new position was received.

To roll back, verify the candidate file hashes and use the recovery bound to the same release through the approved route. Restore the adapter file, preserve the three authentication stores, then verify the original hash and the loaded-code proof. The test belongs to the source tree. The package installs no scheduled jobs and leaves the daily image compatibility preflight in place.

## Release of 11/12/2026

The fix was published on `main` with the same reviewed content as patch `c992dfdc…` (reverse `0e8cf2cf…`, base `ea2290c9`). Home Assistant loaded the code when Eva prepared and applied a restart of the `homeassistant` container through the MCP, using `service_prepare_restart` and `change_apply`. After startup, the shared entry's stored state was `session_valid`, with no reauthentication repair open. The iCloud trackers updated afterwards.

Do not use `deploy_icloud_manual_auth` with the October contract (`77a240c1…`). That contract writes all 24 integration files from the release sealed at the time, which would undo the fixes published since. To use that route, first seal a new contract with the current files and a succession binding to the active proof.

To resume a blocked entry manually, open iCloud under **Settings → Devices & services** and use that entry's reauthentication form. To roll back, apply the reverse patch, verify the original hash of `native_bridge.py` and restart Home Assistant through the same MCP route. Preserve the entry's three authentication stores.
