# Raspberry MCP — English summary

[Português (principal)](README.md) · [English summary](README.en.md)

The Raspberry MCP exposes bounded observations and operations of the home
server to AI clients. Authority stays in the local Root policy (fixed targets,
quotas, identities, expiry and durable receipts) whichever client connects.
The canonical, detailed documentation is in Portuguese; this page summarizes it.

## Diagnosing an installed maintenance provider

Read every page of `maintenance_read` with `view=catalog` at the same registry revision. Match the exact family and target. For a release provider, inspect `configured`, `owner_authorization_active`, `native_admission` and `interface_confirmation` separately. A value of `not_evaluated` leaves that condition open. Check the operation and revision in `maintenance_capabilities`, then inspect that revision’s preflight receipt.

Report the component, package and stage that issued a refusal. A bootstrap deadline describes that update route. A provider’s enabled flag describes its configuration. Admission also depends on the family, target and applicable confirmations.

## Capabilities and limits

The [nightly Git backup](reference/git-and-workers.md) leaves the arrival-context
and canonical-location regression tests with their author, who publishes them
with their updated evidence hashes. Runtime flow changes remain in scope.

The [closed Node-RED reader binding catalogue](reference/nodered-reader-binding.md)
can preview and replace one derived container return peer for the diagnostics
reader, or restore its own previous value. It preserves fixed targets,
confirmations, shared locks, write limits and uncertain receipts; it does not
deploy flows, restart household services or enable recurring execution. The
versioned source export includes synthetic lifecycle and transport tests;
private policies and deployment identities remain local. The reference lists
the installation dependencies and remaining reproduction limits explicitly.

The [Raspberry vault](vault.md) is a separate broker, tunnel and ChatGPT plugin for the
owner's existing Bitwarden vault, plus its own Claude connector: a second OAuth edge
(`raspberry-vault-edge` at the `/cofre` path of the same Funnel port 443, its own passphrase and authenticator) that sends
MCP straight to the vault frontend, apart from the read-only household edge. It runs the official `bw` CLI and stays unlocked: only the
session key (never the master password) is kept in a 0600 file so restarts resume it, and
it locks only on request, from Eva or Claude (`vault_lock`), Home Assistant buttons, or the terminal. It
fills credentials from the vault straight into a headless Chromium on the Raspberry that
cannot reach the LAN, and never returns passwords, TOTP, private keys or cookies. Rotation
saves the new password as pending before changing the service, so a failed vault write
stays recoverable. It has no access to household tools. The Node-RED tab
`monitoramento_cofre` watches it from a sanitized per-minute report and notifies through the
common hubs when the service or tunnel stops, a rotation cannot save, or the vault locks
after an unlock. The nightly `raspberry-vault` stage of `atualizacoes_diarias` (05:45) moves
its private Node 22 and `@bitwarden/cli` to releases at least 7 days old and puts the previous
tree back if `bw` no longer answers the same way. The Raspberry's own GitHub SSH key and `gh` token also
live in the vault: `raspberry-vault-ssh` (git's ssh) loads the key into a throwaway ssh-agent per
connection and the `gh` wrapper passes the token to that process only, reading just the items root
pinned in broker.json through the owner-only admin socket.

[Administration and portability](README.md) is the
current operational guide. Administrative objectives use the existing task
tools and an explicitly authorized profile, with the original expiry and
shared budgets preserved. Real MCP acceptance confirmed the executor's root
identity; this does not certify complete proactive operation. The optional
authenticated loopback HTTP transport was tested against the real Unix server
and remains separately deployable. It does not provide a public URL, OAuth
server, or certification for an untested chatbot. The schema template removes
private thread bindings, and the runtime source map distinguishes active code
from the older task-control candidate preserved below.

The [proactive maintenance review](reference/proactive-review.md)
inspects the host, repository and operational files on a versioned schedule and
budget, keeps a deduplicated ledger of recommendations with benefit, priority,
risk and proposed action, runs only catalogued reversible actions, and announces
changes through one stable persistent notification carried by the existing event
path. It is client-neutral and grants no repair authority.

[Existing-thread communication](reference/workspace-communication.md)
uses a separately enabled policy on the current task tools. It preserves the
recipient's profile, uses active-turn steering or idle-turn start, and refuses
unloaded threads without profile proof. Shared quotas, expiry, durable receipts
and uncertain-delivery blocking remain in force. A bounded sanitized reply must
be proven later than delivery; exact acknowledgement, turn completion and
household recovery remain separate evidence.

The [incident chain](reference/incident-chain.md) (`incident_chain_read`) ties, under one
ID, the Home Assistant notification, the task sent for it, how it finished (cause, change,
evidence and pending when the answer uses those labels) and whether the notification went
away afterwards.

The [MCP audit journal](reference/audit-resilience.md) now lives in `/run` (outside the hourly
DietPi log clear), and an `operation_unavailable` is now reported as `audit_sink_unavailable`,
`operation_broker_unreachable` or `operation_broker_refused`.

The [household router](reference/router.en.md) has its own broker: `router_read` reads the
WAN link, radios (channel configured vs in use), ports and clients (signal, new vs known,
drops); `router_action` reboots, reconnects the WAN, changes a channel or blocks a client
in two phases (prepare, owner confirms, apply), with daily budgets shared with Home
Assistant and Node-RED.

The [household lights and actions tools](reference/household-lights.en.md)
start with `ha_lights_read`/`ha_light_set` for the lights registered in a Root
policy, confirmed by readback. `ha_actions_read`/`ha_action_run` add a few
registered actions (air conditioner, PC shutdown, and a rate-limited garage-gate
pulse whose position stays unknown). `ha_entities_read`/`ha_service_call` reach
other household domains through a closed list of services per domain, with
connector confirmation, per-domain rate limits, and no automatic retry. Host
shutdown/reboot scripts, Home Assistant administration, and the raw gate relay
are denied in code; removing `generic` from the policy restores the narrower
scope.

The [Home Assistant state tool](reference/home-assistant-states.md)
(`ha_states_read`) reads, live and read-only, every entity exposed to Eva with value,
measurement time, age and availability. The list is reviewed nightly with expose as the
default ([entity exposure for Eva](../EXPOSICAO_ENTIDADES_EVA.en.md)); presence, personal
content, identifiers, alarm, locks and gate are not reachable.

The [Codex peer re-enrollment](reference/codex-peer-reenrollment.md)
service lets task control survive Codex CLI updates: every five minutes it updates
only the pinned executable hash and size, and only for the process really serving the
control socket whose binary is byte-identical to the npm registry build; the attestor
then re-attests by CAS.

[Host identity roles](reference/host-identity-roles.md) replace personal
identifiers in executable sources: `host_operator` paths come from the caller's HOME,
installer-time rendering or the sealed enrollment uid, and the PC shutdown action is
`workstation_primary`. A pinned compare-and-swap Root operator redeploys the units,
broker policy and route without restarting services, with an optional private alias for
the old action name; `make privacy-check` rejects the retired identifier by hash.

The [general Node-RED administration contract](reference/nodered-administration.md)
has a default-closed implementation with structured graph edits, opaque
revision CAS, durable intents, native guards and own-operation rollback.
Recoverable deletion retains IDs; device testing and sensitive startup effects
require separate authority. Existing diagnostic and protected-host profiles are
preserved. Read the sealed policy for actual authorization; isolated tests and
publication do not prove production deployment.

The [notification contract](reference/notifications.md) separates
current collector health from retained private text. Authorized clients link
the public revision through `legacy_reference`, then read the exact private
revision and content digest. Credential filtering remains active. Portable
reader templates require explicit local identity binding and fail closed
until composed by the installer. Snapshot reload compares immutable text
values independently of JSON object-key ordering.

The documentation now has permanent functional paths under `docs/raspberry-mcp/`:
[architecture](architecture.md), [installation and authentication](installation.md),
[tools and schemas](tools.md), [operation and recovery](operations.md)
and [document migration](migration.md). Client/model choice does not
renew local authority, budgets or executor credentials. The implemented task
backend still depends on Codex; no alternative executor is certified. Detection,
diagnosis, admitted correction and native verification each require their own
evidence. Interface confirmations and expired-lease gates remain in force.

The [Node-RED transaction acceptance](../../scripts/raspberry-mcp/nodered-controlled-deployment.acceptance.json)
also records real MCP apply, rollback and reapply, each with a complete native
dry-run, dedupe, recovery and cleanup. Only six function bodies changed; service
start times were preserved. A strict admission correction accepts the current
task's own in-progress observation while retaining every other identity, busy
and reconciliation gate. These fixed consumed transactions do not establish
natural Events consumption, integration recovery or 24-hour independence.

An optional Kia `runtime_facts` reader requires separate approval and a
Root-owned binding for the existing validator's six entity roles. Its fixed
template returns only state kinds and timestamps, with no vehicle values,
attributes, location or private IDs. Missing or revoked approval prevents the
request; these observations do not establish loaded code, provider recovery
or natural polling. See the [read-scope contract](reference/component-repair.md#indicadores-nativos-kia-com-autorização-separada).

After changing MCP event definitions, rescan the server from its ChatGPT plugin
page while preserving the existing subscription and delivery limits. A loaded
local schema and an accepted webhook do not establish the remote catalog or
an assistant run; correlate the destination's actual execution and result.
Notification source, collector observation and processing timestamps describe
different stages and must not be substituted for end-to-end latency.
The notification collector can retain those clocks per revision in an optional,
immutable SQLite receipt, separate from signed event data. Missing history,
removals, reconnect snapshots and uncertain clock ordering remain unknown;
wall-clock differences do not establish continuous 24-hour coverage.

### Resuming an existing Eva task

The bridge checks the canonical filename, device and inode of the regular history file before and after resume. The daemon can use a profile-directory alias for that file. A different file returns `registered_history_changed`. Missing file identity returns `registered_history_unconfirmed`. Both stop dispatch before the turn starts.

In the **Raspberry — Eva** project, use `codex_task_list` or the creation
receipt from `codex_task_status`. A registered task can report `notLoaded` and
`can_accept_input=false` after inactivity. If `resume_tool=codex_task_send`
and `resume_reason=fresh_preflight_required`, submit once with the **creation
task_id** and a new, recorded send operation ID. Confirm in the client as
required. The broker verifies admission, resumes the original thread, checks
its project, account, quota and effective profile, and starts one turn.
A compact native thread UUID selects a separate workspace-reference route
that refuses unloaded threads.

If the task is busy, observe its current turn. Report missing metadata, an
unverified project, a confirmed missing thread or a refused resume using the
returned reason. Preserve the existing task. On timeout or uncertain delivery,
observe `codex_task_status(kind=turn)` with the original operation ID. Record
the terminal receipt, then reconcile its exact hash. To verify continuity in
ChatGPT, compare thread, task, project and turn count before and after one
harmless send on a dedicated test task. A visible tool name alone does not
prove delivery.

**Deployment and rollback.** Run
`python3 -B scripts/raspberry-mcp/registered-resume/prepare.py` as the
unprivileged operator to verify source hashes. Use `--output` with a new
private staging directory outside the checkout. Place the five rendered files,
the source map and `activate.py` in a new root-owned directory directly under
`/root` (directory mode 0700, files 0600). From this sealed directory run
`python3 -I -S -B activate.py plan`, then `apply` once and `verify`.
The operator transaction takes the daily maintenance and broker locks,
preserves permission grants and quota limits, repins dependencies and verifies
the same live peer. It reloads systemd unit definitions without restarting
services. To revert, use `rollback` and `verify` in the same directory.
If a write is uncertain, inspect the original receipt before any further
action. The test ledger survives rollback. The
[Portuguese operator guide](reference/task-control.md#retomada-de-uma-tarefa-registrada-pela-eva)
includes the receipt states and the ChatGPT acceptance procedure.

[Eva's threads](../EVA_THREADS.md) keeps the threads Eva creates in the
"Raspberry — Eva" Codex project, separated by recorded origin (broker registry,
provenance marker or the owner's classification), never by working folder, so
they keep the project memory. The same rule applies to any AI hosting Eva
([host prompt](prompts/eva-threads.md)). Eva threads are never archived, because
the app-server cannot resume an archived thread; they are deleted after 90 idle
days, once distilled into a private ledger.

The Portuguese documents describe diagnostics, sanitized evidence, capability coverage and maintenance boundaries. Listed tools do not establish deployment or permission to modify household services.

- [Incident observation](reference/incident-observation.md) describes bounded timelines, Recorder coverage, passive infrastructure reads (including the per-lamp result the exterior-lighting flow closes) and exact delivery receipts.
- [Collector recovery](reference/collector-recovery.md) is the first autonomous maintenance procedure: fixed recovery of the read-only collectors with a plan, limits, a post-test and an incident ledger.

- [Evidence stage 2](maintenance/evidence-stage2.md)
- [Maintenance matrix](maintenance/matrix.md)
- [Maintenance stage 1](maintenance/stage1.md)
- [Operations proposals](maintenance/proposals.md)
