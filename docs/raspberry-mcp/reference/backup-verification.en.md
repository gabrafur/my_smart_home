# Backup verification and restore limits

[Português (primary)](backup-verification.md) · [English](backup-verification.en.md)

Thematic reference of implementation and historical acceptances. Dates
identify evidence; they are not a current authorization nor proof of current
coverage. Check the [operational index](../README.md) and the real capabilities
before acting.

## Backup verification and container input

Upload, ciphertext hash, cryptographic authentication and functional recovery
each need their own proof. The last backup producer may report success while
the independent verification ends before authenticating the file.
`credential_input_limit` with an empty stdin proves neither corruption nor a
wrong password.

In the flow `docker create` followed by `docker start --attach --interactive`,
the create needs `--interactive`. Check OpenStdin=true, Tty=false and the UID
before asking for the key. Testing only the encryption function or `docker run`
does not cover this transport. There is a regression of the full flow using
fixtures only, with no key, backup or residential mount. The audited code and
the tests are in [offsite-integrity](../../../scripts/raspberry-mcp/runtime-source/offsite-integrity/README.md).

A prepared recovery keeps the ID and receipts, requires a proven earlier failure
before encryption, cleanup and exact hashes, and blocks uncertain results.
Consumed reads are not released by deleting intents: a budget exception needs a
specific approval bound to the manifest. It grants no new MCP access and does
not renew the administrative validity. A public snapshot uses bindings; do not
install it directly over the current policy. Real authentication and exposing
the result through MCP remain separate acceptances.


## Independent acceptance of the 26/10/2026 backup

After the limited exception approved by the owner, the verification of the same
external artifact ended `verified_cleaned`: the expected ciphertext hash was
confirmed and the whole securetar v3 stream was authenticated. The temporary
copy and container were removed; the seven services kept their start times. The
earlier failure and the receipts remain preserved. This proves the integrity of
that artifact, without claiming restoration or functional recovery of the
services. Do not repeat the consumed key read or the transfer to reproduce this
acceptance.
