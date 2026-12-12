# Process limits in recovery trials

[Português (primary)](PROCESS_BOUNDARY.md) · [English](PROCESS_BOUNDARY.en.md)

`process-boundary.c` is a Linux test helper. It comes without an MCP endpoint,
installer, or authorization of its own. It leaves backups and household
services untouched. The caller must supply a reviewed image, files, network,
deadline, and scope.

The program requires matching nonzero real, effective, and saved UIDs, with
no effective, permitted, or inheritable capabilities. It enables
`no_new_privs`, sets soft and hard limits, and adds a seccomp filter to the
existing filter.

| Profile | Target address space | Supervisor |
| --- | --- | --- |
| `probe-64m` | 64 MiB | direct execution, testing only |
| `application-2g` | 2 GiB | direct execution, single process only |
| `vm-1024m` | 1,024 MiB | separate PID 1, capped at 64 MiB |
| `vm-1280m` | 1,280 MiB | separate PID 1, capped at 64 MiB |
| `vm-1536m` | 1,536 MiB | separate PID 1, capped at 64 MiB |

The target can create threads that share memory, signals, and the thread group.
The filter rejects `fork`, `vfork`, clones without those properties, unknown
flags, and `io_uring_setup`. `clone3` returns `ENOSYS` so pthreads can fall back
to the auditable `clone`. The ABI must be little-endian AArch64 or x86-64.
The filter rejects the x32 ABI. The address space limit includes all threads
in the group and persists across `exec`.

In VM profiles, the helper creates exactly one child before installing filters
in both processes. The supervisor leaves payload execution to the child, is
non-dumpable, uses a monotonic clock, and terminates only its child after 300
seconds or upon receiving TERM/INT. The child has a CPU limit of 60 seconds
and the supervisor has a limit of four. Both cap file descriptors at 128 and
disable core dumps.

These limits cover process address space. Temporary files, kernel memory, and
external processes need separate limits and reservations for a cgroup-style
global RAM cap. The driver must disable health checks and `--init`, prevent
`docker exec`, and check both process groups, native limits, and all filters
before unpausing the VM. Use only dedicated, reviewed mounts, an isolated
network, zero capabilities, private PID and IPC namespaces, and an explicit
aggregate budget. Under resource pressure, stop only the trial.

Single-process mode cannot verify recovery of applications with children, such
as Home Assistant with its supervisor and `go2rtc`. The VM trial allows
additional processes inside the guest, bounded by VM memory. Verifying that
restored applications start and have sufficient memory requires separate
evidence.

TCG lacks QEMU's supported guest isolation security guarantees. The resource
trial uses only a reviewed public kernel and program. External containment
through namespaces, mounts, UID, capabilities, and seccomp remains
independent. Review external containment and the concrete scope before
admitting private data or applications. A guest cgroup or this test alone is
insufficient.

## Build and regression checks

```bash
cc -std=c11 -O2 -Wall -Wextra -Werror -static \
  restore/process-boundary.c -o /tmp/recovery-process-boundary
node --test scripts/service-recovery-process-boundary.test.mjs
```

The test compiles in a temporary directory when `cc` is available. A machine
without a compiler can provide `RECOVERY_BOUNDARY_TEST_BINARY`,
`RECOVERY_BOUNDARY_TEST_BINARY_SHA256`, and
`RECOVERY_BOUNDARY_TEST_SOURCE_SHA256`. Both hashes must match the explicitly
reviewed binary and the current source. Supply the compiler and any required
image in advance because the test installs or downloads neither.

The regression uses disposable local processes to check real threads, rejection
of fork and clone, inability to raise the cap, rejection of excessive
allocation, shared memory accounting, and rejection of VM profiles outside
PID 1. The x86-64 test also rejects x32 syscalls. A separate native trial uses
a build with a two-second deadline to exercise the watchdog. The normal
candidate retains its 300-second deadline.

Before running an ELF loader directly, confirm execute permission. A readable
library can still lack execute permission. Readers of `/proc/<pid>/limits`
must accept trailing spaces and verify both caps. Unix sockets must use a short
path tied to the open dedicated directory. Long names for review areas can
exceed `sun_path`.

The sanitized acceptance evidence covers only the resource boundary. File
restoration, readiness of seven services, the physical radio, and additional
key or transfer authorization remain independent stages. Guest OOM evidence
cannot verify application recovery.

See the primary references on [seccomp](https://man7.org/linux/man-pages/man2/seccomp.2.html),
[resource limits](https://man7.org/linux/man-pages/man2/getrlimit.2.html),
[clone](https://man7.org/linux/man-pages/man2/clone.2.html), and the
[QEMU security policy](https://www.qemu.org/docs/master/system/security.html).
