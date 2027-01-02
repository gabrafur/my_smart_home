# Raspberry MCP

[Português (principal)](README.md) · [English](README.en.md)

The MCP exposes bounded observations and operations of the home server. The AI
client may change; authority stays in the local policy, with the same targets,
quotas, identities, validity and durable records. This documentation does not
renew grants or certify the execution of a newly connected client.

| Need | Canonical document |
| --- | --- |
| Understand boundaries, dependencies and real portability | [Architecture and authority](architecture.md) |
| Install the base or connect another client, without exposing credentials | [Installation and connection](installation.md) |
| Use Bitwarden through ChatGPT/Dots/Claude without exposing passwords (login, rotation, items, SSH, folders) | [Raspberry vault](vault.en.md) |
| See whether Claude and ChatGPT reach the house | [AI connections monitor](connection-monitor.en.md) |
| Connect Claude (app/web) through a public URL with OAuth | [Claude remote connector](remote-connector.md) and [installation prompt](prompts/instalar-conector-remoto.md) |
| Keep Eva's threads apart from the owner's and retain threads | [Eva's threads](../EVA_THREADS.md) and [instruction for the host AI](prompts/eva-threads.md) |
| Discover tools and validate arguments | [Tools and schemas](tools.md) |
| Detect, diagnose, fix, roll back and verify | [Operation and recovery](operations.en.md) |
| Understand path changes and evidence preservation | [Documentation migration](migration.md) |

The references are organized by function: [read-only base](reference/read-only-base.md),
[tasks](reference/task-control.md) (with the [Codex re-enrollment after an update](reference/codex-peer-reenrollment.md)), [logical host roles](reference/host-identity-roles.md), [coordinator observation](reference/task-observation.md),
[Git and workers](reference/git-and-workers.md), [host observation](reference/events-and-host-observation.md),
[Events protocol](reference/events-protocol.md), [notifications](reference/notifications.en.md),
[per-component repair](reference/component-repair.en.md),
[proactive review](reference/proactive-review.md),
[collector recovery and incident ledger](reference/collector-recovery.md),
[Node-RED reader binding](reference/nodered-reader-binding.en.md), [backup](reference/backup-verification.md)
and [continuity](reference/continuity.md). The [maintenance stages](maintenance/matrix.md),
[first delivery](maintenance/stage1.md), [later evidence](maintenance/evidence-stage2.md)
and [proposals](maintenance/proposals.md) record historical scopes; proposals do
not enable tools.

The [incident chain](reference/incident-chain.md) (`incident_chain_read`) ties,
under one ID, the Home Assistant notice, the task sent, how it finished (with
cause, change, evidence and open item when the answer uses those labels) and
whether the notice went away afterwards.

The [MCP audit](reference/audit-resilience.md) lives in `/run` (outside DietPi's
hourly cleanup), and an `operation_unavailable` now comes out as
`audit_sink_unavailable`, `operation_broker_unreachable` or
`operation_broker_refused`.

The [household router](reference/router.md) has its own broker: `router_read`
reads internet, radios (configured × in-use channel), ports and devices (with
signal, new × known, drops) and `router_action` reboots, reconnects the
internet, changes a channel or blocks a device in two phases (prepare, the owner
confirms, apply), with daily limits shared with Home Assistant and Node-RED.

[Communication with existing threads](reference/workspace-communication.md) is a
separate admission in the current tools, without creating replacement threads
or changing the recipient's profile. Its validity and availability are reported
by `codex_task_list`; an updated catalog does not grant that authorization.

The [household lights and actions](reference/household-lights.md) use the same
broker: `ha_lights_read`/`ha_light_set` read and switch the lights registered in
the policy, reading the real state after the command;
`ha_actions_read`/`ha_action_run` run registered actions (air conditioner, PC
shutdown and the gate pulse with its own limit and unknown position);
`ha_entities_read`/`ha_service_call` reach the other household domains through a
closed list of services, with confirmation in the connector, limits per domain
and no automatic resend. Scripts that shut down or restart the Raspberry, Home
Assistant administration and the raw gate relay are denied in code.

The [Home Assistant state](reference/home-assistant-states.md) of every entity
exposed to Eva is read live by `ha_states_read`, read-only, with value,
measurement time, age and availability. The list is reviewed every night with
expose as the default ([entity exposure for Eva](../EXPOSICAO_ENTIDADES_EVA.md));
presence, personal content, identifiers, alarm, locks and gate stay out.

The [general Node-RED administration proposal](reference/nodered-administration.en.md)
separates the graph, the effect review and the deploy admission. The candidate
code stays closed and not installed until a specific confirmation; it does not
widen the protected `observacao_host` profile or authorize tests with equipment.

The [Node-RED record archive](reference/evidence-archive.en.md) keeps the
administrative records within their limits without deleting evidence.

[Administrative approval on the phone](reference/admin-approval.en.md) brings
reviewed backup, Home Assistant, maintenance, diagnostics, deployment and access
changes to the owner, and applies only the approved plan.

The [protected per-component core](reference/component-repair.en.md#protected-core-installed-with-the-hosts-initial-profile)
already exposes real admission through the MCP for the initial `observacao_host`
profile, using the existing task tools. Other profiles, recurrence, complete
native replay and Eva's proactive execution are still separate acceptances.

The MCP transport and the client's identity are separate from the executor. The
implemented task backend is still the Codex daemon; there is no second accepted
execution backend. The `codex_*` tools and the legacy `eva-admin-` prefix remain
for compatibility, without requiring a persona or model in the client. The
optional HTTP gateway is local and does not certify access by any vendor.

Discovery, health, an accepted webhook and turn completion are different
evidence. The complete autonomous cycle requires incident correlation, admitted
execution, a receipt and functional verification of the component. Check the
real capabilities and state: MCP availability does not prove the execution
bridge is admitting work. Isolated restore results and production acceptances
are also distinct.

## Capabilities and limits

The [Raspberry vault](vault.en.md) is a separate broker, tunnel and ChatGPT plugin
for the owner's existing Bitwarden vault, plus its own Claude connector: a
second OAuth edge (`raspberry-vault-edge` at the `/cofre` path of the same
Funnel port 443, with its own passphrase and authenticator) that sends MCP
straight to the vault frontend, apart from the read-only household edge. It runs
the official `bw` CLI and stays unlocked: only the session key (never the master
password) is kept in a 0600 file so restarts resume it, and it locks only on
request, from Eva or Claude (`vault_lock`), Home Assistant buttons, or the
terminal. It fills credentials from the vault straight into a headless Chromium
on the Raspberry that cannot reach the LAN, and never returns passwords, TOTP,
private keys or cookies. Rotation saves the new password as pending before
changing the service, so a failed vault write stays recoverable. It has no
access to household tools. The Node-RED tab `monitoramento_cofre` watches it
from a sanitized per-minute report and notifies through the common hubs when the
service or tunnel stops, a rotation cannot save, or the vault locks after an
unlock. The nightly `raspberry-vault` stage of `atualizacoes_diarias` (05:45)
moves its private Node 22 and `@bitwarden/cli` to releases at least 7 days old
and puts the previous tree back if `bw` no longer answers the same way. The
Raspberry's own GitHub SSH key and `gh` token also live in the vault:
`raspberry-vault-ssh` (git's ssh) loads the key into a throwaway ssh-agent per
connection and the `gh` wrapper passes the token to that process only, reading
just the items root pinned in broker.json through the owner-only admin socket.

## Diagnosing an installed maintenance provider

Read every page of `maintenance_read` with `view=catalog` at the same registry
revision. Match the exact family and target. For a release provider, inspect
`configured`, `owner_authorization_active`, `native_admission` and
`interface_confirmation` separately. A value of `not_evaluated` leaves that
condition open. Check the operation and revision in `maintenance_capabilities`,
then inspect that revision's preflight receipt.

Report the component, package and stage that issued a refusal. A bootstrap
deadline describes that update route. A provider's enabled flag describes its
configuration. Admission also depends on the family, target and applicable
confirmations.
