# Raspberry MCP: maintenance matrix and incremental delivery

[Português (primary)](matrix.md) · [English](matrix.en.md)

> Historical reference of the stage or candidate described. The current catalog
> and admission must be checked in the [operational index](../README.md).

Survey of 19/10/2026. Authorized host: `raspberry`. Initial state: 11 tools installed; sources and services are distinct surfaces. Earlier changes in the checkout are preserved. No new write privilege is authorized by this document.

| Need | Existing / proposal | Access | Risk | Validation and coverage | Recovery |
| --- | --- | --- | --- | --- | --- |
| Discover capabilities and limits | `tools/list` / `maintenance_capabilities` | Read | Low | Versioned contract, explicit permissions and exclusions | Changes no state |
| CPU, memory, swap, temperature, throttling, disk and inodes | `disk_space` / `host_diagnostics` | Read | Low | Fixed local sources; unknown when unavailable; age and error per collection | Changes no state |
| Services, containers, restarts and readiness | `service_health`, `service_versions` / `service_diagnostics` | Read | Low | Three authorized containers; process state separate from healthcheck and functional connectivity | Changes no state |
| Tasks and dependencies | Existing workers / bounded inventory | Read | Low | MCP, Git backup and update stages identified by the code; do not inventory other hosts | Changes no state |
| Useful logs without private data | `log_summary` / `log_events` | Read | Moderate | Fixed window, pagination and deterministic categories; no raw message, personal names or URLs | Does not persist raw logs |
| Backups, updates, queues and last success | `backup_results` / `job_diagnostics` | Read | Low | Results of the existing workers; a successful run is not integrity or restoration | Does not request a backup or update |
| Projects, search and diffs | `project_files`, `project_read` / `project_search`, `project_state` | Read | Moderate | Only the approved catalog; no free paths; external changes are not exposed as a trusted source | No overwrite |
| Edit sources | `project_prepare_edit`, `change_apply`, `change_revert` | Already existing write | Moderate/high | Expected SHA, preview, previous copy and conflict; there is no full test gate or deploy yet | Reverting needs a matching hash; an ambiguous failure needs inspection |
| Validate before applying | Proposal `change_validate` | Read of the proposal / isolated process | Low if static analysis only | Syntax without running code; behavior tests need an isolated environment without network or credentials | Temporaries discarded; no residential effect |
| Query an operation after a timeout | Proposal `operation_status` | Read | Low | ID, status, target, hashes and times; never repeat an unknown result | Reconciliation, not blind repetition |
| Reload, deploy and readiness | Not exposed yet | New write, approval needed | High | Test gate bound to the hash; exact target; preconditions; functional post-check | Rollback only if reversible, without an incompatible migration |
| Individual restart | `service_prepare_restart` + `change_apply` | Already existing write | High | Only HA, Node-RED or Mosquitto; today it does not check functional readiness immediately | A restart has no undo; it is not a default fix |
| Controlled update | Existing workers, not connected to the MCP | New write, approval needed | High | Use the Node-RED orchestration; compatibility, backup and an identified candidate | Never an automatic database/volume downgrade |
| Request a backup / test a restore | Existing workers, not connected to the MCP | New write, approval needed | High | The Git backup may publish; offsite uses its own credentials; restore first in an isolated canary | Preserve production, artifacts and restore evidence |
| Trends and external observation | Not exposed yet | Persistence / external service, approval needed | Moderate | Bounded series and an independent observer; no local answer does not prove the cause of an outage | Bounded retention; no new account/network at this stage |
| MCP session and HTTP 409 | `_meta` and session repair already installed / additional tests | Read tests | Low | Sequential, bounded concurrency, reconnection and idle; tell the stdio server from the tunnel guard | Reconnect and initialize before repeating; mutations by ID |

## Stages

1. Diagnosis: implement read contracts, sanitization and synthetic tests; keep the eleven original tools.
2. Validation: prepare static analyzers and operation queries; demonstrate with an isolated fixture, without devices or the residential network.
3. Approval: present each new write capability with target, impact, timeout, preconditions, success criterion and recovery. No new deploy/update/backup is enabled by default.
4. Real safe case: pick an inert local canary target and demonstrate diagnosis → proposal → test → apply → verification → rollback. The approval must identify that target; do not use a house service as a guinea pig.
5. Authorized MCP client: update the tools of the same plugin and repeat real calls. Local tests do not replace that validation.

## Findings and limits of the survey

- There are scripts for Git backup, staged update, offsite and restore. The MCP must not replace the canonical Node-RED update orchestration.
- The existing MQTT probe reads credentials inside a container. It will not be included as simple diagnostics without reviewing and approving that access. In this first stage, unmeasured functional connectivity will be `unknown`.
- The current Git backup result contains `reason`, but the old tool does not project it. The first stage may expose only known reasons and safe IDs, without raw output.
- The eleven current tools do not offer a full inventory, trends, deploy, update or restore. An edited file does not mean a loaded configuration.
- The official tunnel-client documentation identifies the 409 `mcp_initialization_required` as a rejection before sending to the stdio child when legacy initialization is missing. The concrete cause in this installation still needs evidence; do not declare it fixed just because a repetition worked.

References: [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) and [the official client's initialization cycle](https://github.com/openai/tunnel-client/blob/master/docs/configuration.md).
