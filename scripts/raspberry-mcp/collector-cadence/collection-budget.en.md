# Basic MCP snapshot budget

[Português (primary)](collection-budget.md) · [English](collection-budget.en.md)

The publisher imports the collector into the same Node.js process, avoiding a
second runtime within the unit's memory limit. The six permitted Docker calls
share an eight-second monotonic budget. Each call gets at most 1.5 seconds and
runs once. Exhausting the budget prevents further calls and leaves fields
without evidence unknown. The bounded read of the backup result and the
`statfs` call continue to use fixed paths.

The unit's 15-second limit also includes its `ExecStartPost`. Scheduling, disk
access, and publication can still extend total runtime beyond the Docker
budget. On failure the journal shows only bounded phases, counters, and
durations, without Docker output or exception text. These diagnostics stay
within the existing MCP contract and leave missing data unknown. Publication
still uses an exclusive temporary file and replacement by rename. A later
diagnostic failure leaves a published snapshot in place.

The isolated regression is in `../collection-budget.test.mjs`, alongside
the basic tests in `../../raspberry-mcp.test.mjs`. It accesses no Docker,
runtime files, or devices. An existing installation requires compare-and-swap
checks on both modules, pausing only the timer, letting any active collection
finish, and rolling back only those modules' own images. Then verify natural
cycles and an actual MCP read. These isolated tests cannot rule out future
timeouts.

The result observer in `ExecStartPost` enforces a single deadline from reading
sealed sources through snapshot publication. Its signal raises a dedicated
exception that collection error handlers let propagate. When the deadline
expires, the journal records only phase and duration. IDs and private
content stay out of the report. A timeout before publication leaves the
snapshot unchanged. A timeout during publication can follow the rename.
Read the same snapshot again to determine whether the write happened.
The systemd deadline remains the outer limit. Python cannot guarantee
interruption of uninterruptible I/O or a process starved of scheduling time.

The observer's drop-in is also a dependency of the task policy. Its new hash
requires transitive policy closure and renewal of the peer's native proof while
preserving identity and obtaining a real attestation. Installing only
bootstrap, configuration, and the drop-in breaks task admission.
