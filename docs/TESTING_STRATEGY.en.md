# Testing strategy

[English](TESTING_STRATEGY.en.md) · [Português](ESTRATEGIA_DE_TESTES.md)

## Authority and levels

`make validate-public` is the single complete public verification command.
The Makefile may delegate to smaller diagnostic targets, while CI,
documentation, and the scheduler do not maintain a second coverage list.

| Level | Purpose | Execution |
| --- | --- | --- |
| Unit | Pure functions, parsing, and fail-safe rules | Node Test Runner and `unittest` |
| Static | JSON, YAML, shell, Compose, links, assets, and syntax | Git-tracked checkers |
| Contract | Manifests, modules, bindings, memory, privacy, and security | fail-closed schemas and scanners |
| Home Assistant | Dashboards, Brazilian numeric formatting, RTX history, and vehicle estimate | `unittest` discovery without household runtime |
| Synthetic integration | Flows and bridge with temporary data | Node-RED and bridge aggregators |
| Restore/bootstrap/demo | Recovery, fresh clones, and logical scenarios | temporary directories, no household state |

Native process-boundary evidence runs on Linux without root and compiles the
C11 fixture with `cc` and static linking. Validation hosts need the compiler
and matching static headers/libraries (`gcc` and `libc6-dev` on Debian). A
prebuilt binary is accepted only with explicit binary and source hashes in
the test environment. Missing tooling fails validation; do not skip the test
or treat an unpublished update as successfully published.

## Discovery and categories

`npm --prefix nodered run test:all` discovers every
`nodered/tools/test-*.mjs`; only the aggregator itself is excluded. The runtime
test uses a temporary isolated Node-RED container with a synthetic flow and no
household volumes, credentials, or network. `npm --prefix ia-bridge test` uses
the Node Test Runner's recursive discovery for all relevant `*.test.js` files.

The [isolated MQTT proof preview](../nodered/tools/previews/zigbee-mqtt-proof/LEIA-ME.en.md)
exercises live and retained Zigbee state delivery through the Node-RED MQTT
node. The manual lab uses synthetic data and records alerts in dry-run mode.

Node.js tests under `scripts/` are recursively discovered by
`scripts/test-all.mjs`. Restore, bootstrap, and demo are explicit categories
run by `make restore-test`, `make bootstrap-test`, and `make demo-test`.
Independent public Local AI tests use `test_*.py` discovery.
Tests in `homeassistant/tests/` use the same discovery and load only minimal
deterministic stubs when exercising the vendored integration.

## Short development cycle

Use Node 22 and Python 3.13 on an isolated PC. Reuse the installed development
dependencies while manifests, lockfiles and runtime match. Run
`scripts/run-resource-safe.sh node scripts/affected-tests.mjs --quick` with
optional repository paths for a diagnostic pass. It selects documentation,
memory, graph and layout, dashboard translations, matching HA tests, the
backlog contract and directly changed tests. Check the selected list. An empty
selection exits 2. For a finished diff, run `--run` once without paths.
It includes the quick checks, deduplicates the selected tests, scans changed
files for privacy issues and checks public memory when evidence changes.
A Python test run inside a wrapper counts once only when that wrapper
passes and reports successful discovery for the same invocation, working
directory, command and environment. A missing or different receipt keeps
the direct test. Isolated and privileged tests stay separate.
The joint release uses its canonical wrapper even when selected alone. It runs the declared release cases with a root-owned temporary fixture. Plain discovery would also run inherited cases against the wrong fixture.
Revalidate the affected facts before refreshing evidence. Do not run both
modes on an unchanged final diff. A broad
input, indirect read or missing test needs its area check. Run full validation
once per required boundary. The publisher invokes the hook. After an uncertain
push use `observe` and verify the remote and CI before another attempt.

Before lengthy flow work, run `python3 scripts/flow_precheck.py --profile MODEL/EFFORT`
with the actual readback. Exit 2 means missing or incompatible profile.
`BatchLauncher.start_flow(name, check_pair)` selects the documented Sol profile
only if available and requires a successful real two-role probe from the
trusted caller before thread creation. No automatic upgrade. The optional
adapter needs installation in the launcher. Verify identities, grants, mounts
and current policy through the protected service.

For offline graphs add `--base FILE --sha256 MCP_GRAPH_HASH` and optionally
`--candidate FILE --rollback FILE`. Keep captures outside Git. Compare the
current revision separately. The helper checks the base digest, compares it
to local origin/main, checks node order and scope, and runs graph and layout
validators on each projection in temporary directories. If the submitted
rollback differs from the versioned engine projection it also tests the latter
and exits 1, even when the supplied graph passes. Only for iteration,
`--reuse` caches successful static checks by exact graph, base, commits, tools,
packages and runtime. Run again without reuse for final evidence. A matching
profile or valid graph cannot prove live availability, correct recovery,
complete coverage or permission. Check functional behavior, preserved nodes,
links and side effects against the reviewed plan before starting its clock.

On x64 WSL2, the two test runners use at most four child processes when at
least eight CPUs and 8 GiB free memory are available and one-minute load is
below half the CPU count. The suites still run in sequence. Set
`VALIDATION_SERIAL=1` for a serial diagnostic. Other systems stay serial.
A changed test aggregator is reported as a required area target instead of
starting a second broad suite during affected-test discovery. Verify those
targets in the complete run. The isolated pre-push and CI always run all
categories. Never count partial checks as full evidence.

## Matrices and CI

The core matrix validates only Home Assistant, Node-RED, and Mosquitto. The
full matrix enables every public profile using `.env.example`. Both run only
`docker compose ... config --quiet`; no household service is started. CI has
one canonical check, `public-validation / Canonical public validation`, which
calls only `make validate-public`.

The versioned `pre-push` hook, enabled by `make install-git-hooks`, requires a
clean worktree and runs that same canonical target before allowing `HEAD` to be
pushed. The locally validated state therefore matches the commit being sent,
and any failure blocks the push before it reaches GitHub Actions.

Git opens the SSH connection before the hook runs, and the full validation
takes several minutes on an isolated runner. Without SSH keepalive the remote drops
the idle session and the push ends with exit 141 (SIGPIPE) even though
validation passed. The host backup and `scripts/git-publication-evidence.py`
already pass `ServerAliveInterval=30`; for manual pushes over SSH, set it in
`~/.ssh/config` or with
`git config core.sshCommand 'ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=10'`.
`make install-git-hooks` warns when the SSH remote has no keepalive.

On the Raspberry the local tree sees installed components that GitHub lacks; on
17/11 that left CI red for eight runs while pre-push stayed green.
`scripts/ci-parity-run.sh` runs the same target (or another command) with
`/usr/local/lib/raspberry-*` and `/etc/raspberry-*` hidden in a private mount
namespace, as the original user. Debian's global Node modules stay visible
because Debian's node and npm load their own code from them.

## Completion criteria and handoff

Each task needs one objective and a stated completion criterion. When
continuing work from another executor, confirm the project, host, branch and
commit SHA when there is a repository, authorized scope, pre-existing state to preserve, last validated
result, and next step. A summary from another task does not transfer its
authorization.

Report only the applicable evidence layers, with the source, environment,
observation time, and limitation:

| Layer | Completion evidence | If not verified |
| --- | --- | --- |
| Configuration/API | Read back the applied state from configuration or API | Say that the change was only written or prepared |
| Code | Targeted tests and public validation/CI as appropriate | List pending checks; CI does not prove production |
| UI | Visually check the affected appearance and interaction | State that only configuration/API was read back |
| Operation | Health and outcome of a real cycle after the change | Leave pending until the scheduled cycle; do not trigger it to close the task |

Not every layer applies to every task. Do not claim that a routine is working
in production based only on configuration or tests. State pending checks,
including those dependent on access, authorization, or a future event.

Minimum handoff: **objective; project/host; branch/SHA if any; pre-existing state;
change made; evidence for applicable layers; pending checks and authorizations;
verifiable next step**. Cite public files, test/CI results, API readback, or
summarized operational state. Do not include credentials, events, private
calendars, personal identifiers, or private runtime content in handoffs or
public memory.

## Deliberate boundaries

Automation never tests against the real household: it does not read secrets,
call home endpoints, send notifications, move the gate, change the alarm,
control the vehicle, or start the stack. Physical tests and post-deployment
validation remain documented manual procedures. Before a commit, the index can
also be checked with `make validate-staged`. Git's `--no-verify` escape hatch
exists for exceptional recovery and is not part of the normal workflow.
