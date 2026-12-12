# Raspberry: projects and services — stage 1

[Português (primary)](stage1.md) · [English](stage1.en.md)

> Historical reference of the stage or candidate described. The current catalog
> and admission must be checked in the [operational index](../README.en.md).

State: installed, with 16 published tools. The authorized MCP client confirmed discovery, ran six real calls and repeated the three Docker reads after the fix. This stage is partial relative to the full maintenance interface requested.

## Delivered scope

Five new tools, all read-only, keeping the eleven earlier ones:

- `maintenance_capabilities`: contract version, implemented capabilities, allowed targets and explicit gaps.
- `host_diagnostics`: a sample of CPU, memory, swap, temperature, throttling, space and inodes of the project filesystem. No time series.
- `service_diagnostics`: Docker state, healthcheck, restarts, start, OOM and exit code of Home Assistant, Node-RED or Mosquitto. Running does not prove functional readiness.
- `operation_status`: status and hashes of an existing proposal, without exposing its content or backup. It does not yet reconcile restarts with an unknown result.
- `change_validate`: syntax validation of a JavaScript proposal, without running/importing the content. Markdown and YAML still have no approved validator in this version.

The additional contract is `schema_version: 1.0.0`. Every piece of evidence carries origin, `observed_at`, age, collection error and coverage. The states are `healthy`, `failed`, `unknown` and `stale`; old data is not current health. Measurements without approved thresholds stay `unknown`, even when collection works.

The syntax result is not a persisted application gate. The earlier application tool keeps its original contract: editing a source neither deploys the configuration nor validates service behavior. No write authorization was added.

## Implementation and deployment

Additive files on the Raspberry, in `/mnt/data/docker/scripts/raspberry-mcp/`:

- `maintenance_diagnostics.py`
- `diagnostics-broker.py`
- `diagnostics-server.mjs`
- `test_maintenance_diagnostics.py`
- `diagnostics-server.test.mjs`
- `install-diagnostics.py`
- `test_install_diagnostics.py`

The installer pins hashes of the earlier version and of the new files. It refuses divergences and duplicate installation, adds two entry overrides and keeps the catalog, proposals and earlier code. If a step fails, it removes only the files it has just added, reloads the units and reopens the earlier tunnel. It does not change credentials, network, containers or automations. System access and isolation are the existing ones.

To activate the prepared version, in the authenticated personal terminal:

```text
wsl.exe ssh -t raspberry "sudo python3 -B /mnt/data/docker/scripts/raspberry-mcp/install-diagnostics.py"
```

Never send a password to the chat. Expected success: `MCP diagnostics installed; tunnel active; 16 tools. Household services unchanged.`

## Test evidence

31 tests passed on WSL and on the Raspberry: 20 of the diagnostics, 5 of the installer and 6 Node. On the Raspberry they were run sequentially through the resource protection wrapper. The preflight returned `Diagnostics preflight passed; no changes made.` The installer tests check refusal of changed hashes, existing targets and symlinks, besides a preflight without writes.

Coverage: denied targets, denied additional inputs, denied symlink, omitted private content, invalid metadata, old data, invalid CPU counter, missing healthcheck, conflicts, proposal expiry, parser without execution, unknown timeout, sequential/concurrent IDs and new stdio sessions. A temporary file went through proposal → syntax → application → hash verification → idempotent repetition → rollback.

That cycle is synthetic and validates the source editing mechanism. It does not prove deployment nor the real behavior of Home Assistant, Node-RED or Mosquitto. No residential service was used as a guinea pig.

In a direct read through authorized SSH, at 13:28:35 UTC on 19/10/2026, the new collector observed about 6.28 GB of available memory, 26.24 GB of available disk and 53.45 °C. Home Assistant and Node-RED were `running` with healthcheck `healthy`; Mosquitto was `running` without a healthcheck. All three reported a Docker restart counter of zero. Throttling collection was unavailable and was reported as unknown. That run happened outside the broker's installed sandbox; the availability of each collection inside it still needs validation.

The original `disk_space` tool was also called through the connector in this Codex/Work, with `host: raspberry`. It answered `observed_at: 2026-10-19T13:22:03.751Z`, total 62,477,467,648 bytes and available 26,244,157,440 bytes. That call does not validate the five new capabilities through the authorized MCP client.

The five preserved original tools are `service_health`, `service_versions`, `disk_space`, `backup_results` and `log_summary`.

## HTTP 409 and sessions

In this stage's real validation, the authorized MCP client did not observe HTTP 409 in six sequential calls. That does not show the intermittent failure was fixed nor cover expiry in ChatGPT.

The official tunnel-client documentation identifies HTTP 409, code -32002, `mcp_initialization_required` as a rejection of the call before the stdio initialization completes. That explains the error class, but on its own does not identify the cause observed in the authorized MCP client. The client is responsible for initialization and recovery; rejected calls do not reach the MCP process.

This stage's tests prove local routing and process reconnection. They neither prove session expiry in ChatGPT nor fix the tunnel's 409. Automatic generation of `notifications/initialized` was not enabled without evidence of need.

References: [Secure MCP Tunnels](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) and the [official tunnel-client configuration](https://github.com/openai/tunnel-client/blob/master/docs/configuration.md).

## Plugin update and validation

Use the existing connection [Raspberry: projetos e serviços](https://chatgpt.com/plugins/plugin_asdk_app_6ad60e75546c81919644fc868008f7be). After activation, refresh the tool list in the configuration, without creating another tunnel or replacing credentials.

The authorized MCP client must list 16 tools and call `maintenance_capabilities`, `host_diagnostics`, `service_diagnostics` and `disk_space` with `host: raspberry`. Check `observed_at`, age, coverage and errors. Do not run write operations just to prove they show up. The three operation capabilities require an appropriate proposal for further tests.

Update done in the existing plugin configuration: 12 read tools and four preparation/write tools. Server authorization stays `Nenhuma` (none), and the existing tunnel was kept. The authorized MCP client confirmed the 16 tools in this dot conversation and ran the six sequential reads; `disk_space` answered with `observed_at: 2026-10-19T13:27:09.815Z`, total 62,477,467,648 and available 26,244,005,888 bytes.

## Fixing the Docker collection

Collection worked over SSH, but failed inside the broker. An isolated test with the full query and socket input reproduced `returncode: 2` and a thread creation failure with `TasksMax=8`; under the same restrictions, `TasksMax=32` returned code zero and Home Assistant's healthy state. An earlier simplified query worked with both limits, so it was not enough to reproduce the failure.

Only `/etc/systemd/system/raspberry-mcp-operations@.service.d/80-diagnostics-task-budget.conf` was applied, with `TasksMax=32`. The user ran the prepared installer `fix-diagnostics-task-budget.py`, which requires three successful real queries through the socket and rolls back if any fails. It does not change user, groups, network, memory, catalog or actions; it does not restart services. The override was reread and tunnel/socket stay active. The transient units used in the investigation were collected and do not stay active.

The authorized MCP client repeated the three calls through the plugin and confirmed `collection_error: null`, `age_seconds: 0`, a restart counter of zero and no OOM in the three services. Home Assistant was observed at `2026-10-19T13:35:47 [228045 microseconds]+00:00`, Node-RED at `2026-10-19T13:35:50 [628215 microseconds]+00:00` and Mosquitto at `2026-10-19T13:35:56 [314395 microseconds]+00:00`. The first two returned `running/healthy`; Mosquitto returned `running/none`, with state `unknown`. Functional readiness stays `not_probed` in all three. There was no HTTP 409 in this repetition.

The throttling unavailability was reproduced outside the sandbox: `vcgencmd get_throttled` cannot open `/dev/vcio_gencmd`. That device is owned by root with mode 0600; the broker uses an unprivileged user and PrivateDevices. Device access was not widened nor the operating system changed to get around this limitation.

The collection failure case went through diagnosis → isolated reproduction → task budget fix → restricted administrative application → verification through the socket and the authorized MCP client. The application was done by the user with the prepared installer, not by a new deployment tool of the authorized MCP client. The autonomous per-component deployment cycle stays pending design and scope approval.

## Next stages and limits

Task/dependency inventory, paginated and sanitized logs, backup/update diagnostics, project search and diffs, a wider audit, persistence of validations and reconciliation after a timeout have not been delivered yet. There is no implicit authorization for new deploys, reloads, updates, backups with publication, restores or security changes.

Before enabling each new write operation, present targets, preconditions, effects, timeout, success and recovery for approval. A safe real deployment case can use a specific inert component, after that scope is approved. Do not equate editing a file with effective control of a service.

External observation is needed to detect a total outage of the Raspberry, but no external observer was provisioned in this stage.

The values in brackets are the fraction of a second in microseconds of the times right before them. All the original digits were kept; they are not coordinates.
