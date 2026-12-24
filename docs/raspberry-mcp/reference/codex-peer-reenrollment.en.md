# Re-enrolling the Codex executable after an update

[Português (primary)](codex-peer-reenrollment.md) · [English](codex-peer-reenrollment.en.md)

> History: on 2026-12-24 both timers described here are disabled. The binding in
> use is checked by `raspberry-eva-tasks-peer`. See
> [Executor binding after a reboot](../operations.en.md#executor-binding-after-a-reboot)
> and do not re-enable the old ones.

The attestor `raspberry-task-peer-attest` redoes the proof of the task-control
peer every minute and pins the exact executable (`executable_sha256` and
`executable_size`) of the `app-server` process serving the socket. It handles an
app-server restart on its own. A new Codex version, installed by the nightly
`codex-cli` stage, replaces the binary: without re-enrollment, the attestor
refuses and task resumption stays blocked with `control_socket_changed` (case of
21/11/2026, Codex 0.171.0).

## What the service does

`raspberry-task-peer-reenroll.timer` runs every five minutes the fixed service
`scripts/raspberry-mcp/codex-peer-reenroll/reenroll.py`, installed as Root in
`/usr/local/lib/raspberry-task-peer-reenroll/`. It only changes
`daemon_identity.executable_sha256/executable_size` of
`/etc/raspberry-task-control/peer-attestor-enrollment.json` when, at the same
time:

- the process that really serves the socket (SO_PEERCRED) passes the same
  checks as the attestor: path, owner, group, mode, cgroup and the `app-server`
  role;
- its executable is identical, byte for byte, to the `linux-arm64` binary that
  the public npm registry publishes for the installed version. The tarball is
  downloaded on the spot and checked against the registry's sha512 `integrity`
  before the inner binary is hashed.

Nothing written by the household user (lockfile, stage result) counts as
provenance: the installed `package.json` only chooses which version to check.
Every other field of the enrollment, including the owner's approval, stays
identical. The swap is atomic, under the attestor lock, with a new check of the
peer and of the file right before. The previous enrollment stays in
`/var/lib/raspberry-task-peer-reenroll/previous/` (last ten).

The service does not write the proof: the attestor itself redoes the pin by CAS
the next minute and keeps the previous proof if anything fails. Nothing is
restarted.

## Failures and state

`/var/lib/raspberry-task-peer-reenroll/status.json` and the unit journal show
`current`, `reenrolled`, `refused` (with a reason), `failed` or `backoff`. An
unavailable registry waits 30 min before trying the same binary again; a binary
that differs from the published one (`live_binary_differs_from_registry`) waits
6 h and is never enrolled: that needs investigation, not repetition. The full
hash of the executable is only recomputed when inode, size or times change.

The enrollment may be in one of two known serializations: canonical (compact,
sorted keys), which this service writes, and `sort_keys` with `indent=2`, which
the reviewed Root releases write when they renew policies. Re-enrollment keeps
the form it finds; any other form is refused with `enrollment_serialization_unknown`.
On 14/12/2026 a Root renewal rewrote the enrollment with `indent=2`; when the
`codex-cli` stage installed 0.178.0 on 16/12, re-enrollment refused and resume was
blocked with `control_socket_changed` until the 17/12 fix.

## Installation, proof and rollback

`install.py` is the reviewed Root operator (prepare, apply, verify, status,
rollback), with the sources pinned by sha256. `verify` runs the service once and
requires `current`; `status` downloads the package from the registry and proves,
without writing, that the enrolled binary is the published one
(`provenance_confirmed`). `rollback` disables the timer and removes only the
installed files, keeping state and previous enrollments. When changing
`reenroll.py` or the units, update the pins in `install.py` and reinstall with a
new operator.

The Codex socket and `package.json` are resolved in the home of the
`host_operator`, taken from the `executable_uid` of the sealed enrollment
itself; no account is tracked. The unit is a template: `ConditionPathExists` is
rendered at install time (`RASPBERRY_HOST_OPERATOR` or `SUDO_USER`). An earlier
installation migrates with the [logical host roles](host-identity-roles.md)
operator.
