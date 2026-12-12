# Raspberry read-only MCP

[Português (primary)](read-only-base.md) · [English](read-only-base.en.md)

> Historical reference for the stage or candidate described. The current
> catalog and admission must be checked in the [operational index](../README.en.md).

> The read-only base and the historical repairs are described below. For the
> administration delegated to the authorized MCP client, the current catalog,
> the installation of an optional transport and use by other chatbots, see the
> [administration and portability manual](../README.en.md).
> The historical title of this file does not limit the authority of the active
> extensions.

## Connection validation and repair

On 2026-10-19, the private connection was installed using the existing tunnel
and MCP authentication `None`. Transport authentication stays in the tunnel
client. The five tools were listed and `disk_space` was run with
`host: raspberry` both in Codex and in the recipient dot conversation. The
result included `observed_at`; it is the snapshot time.

The repair accepts `_meta` as a protocol context object, without merging it
into the arguments, responses or audit. Extra arguments are still forbidden.
The stdio session is persistent: the relay waits for data without closing on
inactivity, and the MCP unit uses `RuntimeMaxSec=infinity`. The memory, task,
message size, rate and network isolation limits remain. The socket's connection
and I/O timeout was not removed. The session survived the old 120 s limit.

The repair applier `apply-protocol-session-repair.py` requires root, checks
hashes and fixed targets, keeps copies of the replaced files and restarts only
the tunnel. Do not reinstall the set or reapply this repair over a different
installation. The targeted tests passed: seven Node and eight Python.

The plugin offers a client confirmation policy, such as `ask_before_writes`. It
adds no tools to the server and does not prove approval in the local audit.
Keep the confirmations configured in the interface. The original contract of
five reads was kept; the historical extension below adds six tools with
limited operations and targets.

## State and limit

A dependency-free stdio implementation in `scripts/raspberry-mcp/`, tests in
`scripts/raspberry-mcp.test.mjs`. It installs no service, opens no listener,
creates no credentials, installs no tunnel and does not change Compose,
Node-RED or Home Assistant. Remote activation requires authenticated
configuration in the account and validation through ChatGPT. Operational
approval does not replace login, key or administrative access.

The inspection of the existing services found the AI bridge, the Codex remote
monitor, Raspberry health producers and backup workers. None of them was turned
into a remote terminal or reconfigured. The new adapter reads the result of the
existing backup worker; it does not trigger a backup. Codex remote access does
not mean a plugin is available in a ChatGPT conversation.

## Architecture and installation procedure

Flow: local collector → sanitized snapshot → isolated stdio MCP → tunnel-client
on the Raspberry → outbound HTTPS to OpenAI → private plugin in the ChatGPT
account.

- Provider: OpenAI Secure MCP Tunnel. Outbound destination:
  `api.openai.com:443`, path `/v1/tunnel/*`. No public ingress, public proxy,
  Tailscale, firewall change, SSH, sudo or dependency on another computer.
- Collector: fixed command `node scripts/raspberry-mcp/collect.mjs`, with the
  existing local permissions. It uses only inspect/logs of the three allowed
  containers, statfs of the project volume and the Git backup result file.
  Local access to the Docker socket is privileged even for these calls: it must
  never be granted to the MCP or to the tunnel-client.
- After approval, propose a 5-minute systemd timer for the collector, with a
  total limit of 15 seconds, low-priority CPU and 64 MiB of memory. Atomic
  publication of the snapshot to `/run/raspberry-mcp/snapshot.json`, on tmpfs,
  owned by the collector and read by the consumer; no writing by the consumer.
- MCP: systemd unit `raspberry-mcp@.service`, activated by the Unix socket
  `raspberry-mcp.socket` at `/run/raspberry-mcp/mcp.sock`; StandardInput and
  StandardOutput bound to the socket, Accept=yes. Minimal RootDirectory at
  `/var/lib/raspberry-mcp/root`, with Node and the essential libraries, code
  and snapshot mounted read-only. Its own unprivileged user,
  PrivateNetwork=yes, NoNewPrivileges=yes, empty capabilities,
  ProtectSystem=strict, a 64 MiB/32 task limit and RuntimeMaxSec=infinity. No
  checkout, home directories, Docker socket or credentials.
- Tunnel-client: unit `raspberry-mcp-tunnel.service`, its own user; stdio
  through the fixed relay `relay.py`, which connects only to the Unix socket
  above. The relay uses standard Python; it does not require installing socat
  and takes no arguments. Socket 0660 reachable only by the tunnel's private
  group. The MCP is not a child of the client and does not inherit its key.
  Only the client has outbound HTTPS to OpenAI. Neither gets Docker access.
  After approval, validate ARM64 dependencies, sandbox and units before enabling
  external polling.
- Proposed authentication: an OpenAI runtime key restricted to Tunnels Read +
  Use, bound only to the approved personal organization and workspace; no
  additional OAuth on the stdio server, which will have no network address.
  That choice lets users with access to the tunnel/plugin see the five results.
  If there is sharing, review OAuth and individual identity before widening
  access. The tunnel authenticates the transport; do not invent the end user's
  identity in the local audit.
- Secrets: entered by the operator through secure local input/a secrets
  manager; never arguments, chat, repository or logs. Credential available only
  to the tunnel-client process, not inherited by the MCP. No key was created.
- Audit: JSON on stderr, only time, known tool and result. The installer uses an
  exclusive journald namespace, a 6 MiB ceiling, files of up to 2 MiB and 7-day
  retention, without payload, request ID, output or raw error. A write failure
  ends service. The snapshot is not archived.

The local installer is ready; its presence in Git does not prove the units were
installed or that the isolation was validated on the host.

## Available contract

| Tool | Data |
| --- | --- |
| `service_health` | Docker state and healthcheck of homeassistant, nodered and mosquitto |
| `service_versions` | Numeric version from explicit image labels or tag; null when not proven |
| `disk_space` | Total and available bytes on the project filesystem |
| `backup_results` | Status and time of the Git worker's last result; offsite unknown |
| `log_summary` | Counts over up to 100 lines per service in the last 15 minutes |

All require `host: raspberry`; log_summary also requires a `service` from the
enumeration. None accepts a path, URL, IP, command, regex, free name or
additional host. The logs are a sample, not proof that there are no errors or
unique events. There is no free text, calendar messages, device data or
people's names in the answers. The output list is rebuilt even if the snapshot
contains unexpected private fields. Invalid fields become null/unknown. The
observation time goes with every answer: an old snapshot is not a live query. A
missing or invalid file returns a safe error.

Limits: 16 KiB of input per message/snapshot, 60 messages/minute per process,
sequential requests, fixed-format answers of limited size, Docker with a
1.5-second timeout and a 64 KiB buffer per call. No MCP call runs collection,
subprocesses or network. The minimal protocol implements initialize, ping,
tools/list, tools/call and notifications/initialized; it offers no resources,
prompts, writing or pagination. The audit has no arguments, raw errors or user
identity. End-to-end reading validated with the tunnel-client; that does not
cover every reconnection condition.

## Host list and expansion

| Logical host | Operations | Status |
| --- | --- | --- |
| raspberry | The five reads above | Remote reading validated on 2026-10-19 |
| workstation_primary | Possible health, version and disk | Not authorized; no implementation/access |

There is no network discovery. Each future computer requires explicit
identification, per-operation permissions, authentication method, destination
and revocation approved separately. Do not reuse credentials found. Do not wake
computers.

## Official documentation and compatibility

Sources checked on 2026-10-18:

- [Connect and test](https://developers.openai.com/plugins/deploy/connect-chatgpt).
- [Add MCP to ChatGPT](https://developers.openai.com/api/docs/guides/custom-mcp-server).
- [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels).
- [Custom GPT migration](https://learn.chatgpt.com/docs/migrate-custom-gpts).

ChatGPT web lets you add MCP as a plugin, subject to the account and workspace
permissions and security restrictions. The current documentation checked gives
no exhaustive plan matrix; do not promise availability by plan name. Remote
transport supports SSE/streaming HTTP; the tunnel also forwards to a local
stdio server. Connection authentication can use OAuth or no OAuth.

Creating/editing a tunnel requires Tunnels Read + Manage in the Platform
organization; running the client and selecting the tunnel require Read + Use.
Bind the right workspace. These permissions are separate from the permissions
to install/use ChatGPT plugins.

If the assistant is a Work conversation/flow with plugins, install and select
the plugin on that surface. If it is a legacy custom GPT, do not assume that
adding MCP to the account changes it: the Enterprise migration documentation
says to migrate to a plugin and rebuild actions. Confirm the modality and the
account before exposing any service; do not migrate the assistant without its
own authorization. The validation on 2026-10-19 included the dot conversation,
besides the call in Codex.

## Activation after approval

### Local administrative installation

The installer `scripts/raspberry-mcp/install-local.py` must be run by the
operator in their own terminal, where sudo asks for their password without
going through the chat:

```bash
cd /mnt/data/docker
sudo python3 scripts/raspberry-mcp/install-local.py
```

If the first installation stopped at the `chroot` probe with `SIGABRT`,
Debian's Node may need the external builtin `minimatch`, now included in the
isolation. Resume the partial installation with:

```sh
sudo python3 scripts/raspberry-mcp/install-local.py --resume-partial
```

Resuming requires installed code identical to the current one, root-owned files
without group/other write, restricted identities and the absence of the systemd
units. It does not adopt an installation that is already active. The probe has
a 15-second limit and shows a limited diagnosis before enabling services.

It creates only the two service users, the MCP's minimal root, a Unix socket
and the collector with a timer. It does not change the operator's groups, sudo,
firewall or residential services. It downloads no packages and does not
configure a tunnel/key. It uses the existing Docker permissions of the user who
invokes sudo for the collector; the MCP identity does not get those
permissions. Before enabling services, it checks five tools inside the chroot
and validates the systemd units. An existing installation causes a refusal,
without overwriting configuration. A pre-validation failure may leave files/users
prepared, but no service enabled; in that case review the failure before
repeating or cleaning up the artifacts.

The official client can be prepared in a private operator directory from the
official release, validating the ARM64 ZIP against SHA256SUMS of the same
release. Do not version a binary, profile, key or account configuration. Do not
use the cloudflared included in the package: the approved path is OpenAI
polling.

After the local installation, check the socket, permissions, one read call with
time and the health of the existing services. Only then configure the client
with the real tunnel_id and a restricted key, entered through hidden local
input. The child command must clear the environment before the relay; the MCP
server is started by systemd and does not inherit the client's key. The
persistent tunnel unit must be configured after checking the account; it was
not generated by the installer.

Additional installer tests (synthetic, without root):

```bash
./scripts/run-resource-safe.sh python3 -m unittest discover -s scripts/raspberry-mcp -p 'test_*.py'
```

### Connection in the account

1. Confirm the assistant's modality and the presence of Add custom MCP
   server/Tunnel in [ChatGPT Plugins](https://chatgpt.com/plugins). If
   unavailable, stop; do not substitute a public endpoint as a workaround.
2. Review the final isolation and privilege manifest, and approve the
   installation.
3. In [Platform tunnel settings](https://platform.openai.com/settings/organization/tunnels),
   create/reuse a restricted tunnel and bind the right organization/workspace.
   Enter the runtime key through a secure local interface.
4. Download the official client listed on that page, check ARM64 support and
   integrity, see `tunnel-client help quickstart`. There was no download.
5. Configure a stdio profile pointing only at the isolated server; run doctor
   and check polling. Do not use a mode that passes secrets to the child
   process.
6. ChatGPT Plugins → + → Add custom MCP server → name `Raspberry leitura` →
   Connection: Tunnel → select the real tunnel → authentication as approved →
   review the warning → Create as a plugin. Install and start a conversation
   with @plugin.
7. Check five tools; call disk_space with host raspberry. Check time and numbers
   against the snapshot. Test a disallowed host without real access.
8. Record the connection as done only after an effective query by the
   assistant.

The links above are generic official pages. The private installation link was
given in the conversation; account identifiers are not versioned here.

## Tests and rollback

`./scripts/run-resource-safe.sh node --test scripts/raspberry-mcp.test.mjs`
uses synthetic sources; it covers the list, the stdio cycle, malicious inputs,
denied hosts and services, projection, partial failures, audit, size and rate.
An authorized manual run of the collector can check the local sources, without
starting services or saving runtime in Git. Do not confuse that with a ChatGPT
test.

Before activation: removing only this change's files reverts the preparation.
After activation: stop/disable only the new timer/collector and tunnel-client,
remove/disconnect the ChatGPT plugin, revoke the key and the bindings/tunnel in
Platform, remove the tmpfs snapshot and private configuration; keep the audit
for the approved period and then delete it. Do not restart the stack or erase
residential history.

The commit must contain only sanitized code/tests/documentation of this task.
The pre-push hook requires a clean tree; concurrent changes prevent publication
until their owner resolves them. Do not stash, commit or revert them, do not
force push and do not skip the hook. CI can only be observed after a push.

## Installed operational extension

`install-operations.py` adds a stdio frontend and a private broker over a Unix
socket. The frontend stays in the chroot without access to the checkout or
Docker; the broker uses the collector's existing identity, root-owned installed
code and fixed operational commands. There is no TCP listener, downloads, new
credentials, additional host, terminal, commands or free paths.

The five original reads remain. Six additional tools:

- `project_files`: lists file IDs by category, with pagination.
- `project_read`: reads excerpts of admitted sources and their SHA256.
- `project_prepare_edit`: prepares a single text replacement with a preview.
- `service_prepare_restart`: prepares a restart of a single allowed container.
- `change_apply`: applies the prepared identifier, with a one-hour deadline.
- `change_revert`: restores an edit if the file still matches the result.

The catalog is frozen at installation from tracked files, identical to the
public HEAD and without content recognized as a credential. It includes only
Markdown directly in `docs/`, JavaScript in `nodered/tools/functions/` and YAML
directly in `homeassistant/dashboards/`. Locally modified files, untracked
files, symbolic links, hardlinks and files outside these categories are not
admitted. IDs are not paths. The edit does not accept file creation, removal,
commands, URLs or a host change. The content check is conservative, not a
universal guarantee of secret detection: the public catalog and the hash check
are the main boundary.

Applying sources does NOT regenerate flows, run tests, reload automations,
deploy, commit or push. Those steps still require the project's validators and
gates; there is no generic execution tool to get around them. The scope does not
include custom_components, private configuration, instructions, the MCP's own
code, privileged scripts or physical devices.

Restarts affect only `homeassistant`, `nodered` or `mosquitto`, one per
proposal, through a fixed Docker call. There is a brief interruption of the
chosen service. The installer and the tests do not run these restarts. There is
no global restart, exec inside a container, container creation/removal or volume
operation. An uncertain restart result is marked `outcome_unknown` and is not
repeated automatically. The next snapshot must confirm health.

Proposals and backups live in a local 0700 directory outside Git, with a limit
of 64 records and files of up to 256 KiB. When the limit is reached, new
proposals are refused: there is no automatic cleanup of backups. Edits check
hashes before the atomic swap; detected concurrent changes are kept. Reverting
also requires a matching hash. A failure after writing and before recording the
state requires local inspection, without blind repetition.

The confirmation mode belongs to the client. Keep the approved interface
configuration; it does not widen this catalog or authorize operations outside
the request. Preparation and application stay separate so the preview is shown.
The local audit records only tool, result and time; it gets no cryptographic
proof of individual approval or end-user identity.

Administrative activation, after reviewing the code and running `--check`:

```sh
sudo python3 -B /mnt/data/docker/scripts/raspberry-mcp/install-operations.py
```

The installer checks the hashes of the tested code and refuses an existing
installation. It validates the list of eleven tools in the chroot, creates
private units, does a real catalog read using the MCP identity and restarts
only the tunnel. On failure it removes the files it created and tries to
restore the original tunnel. If there is proposal state, it keeps it for
inspection. Do not reinstall blindly.

After installing, refresh the tools in the plugin and validate `project_files`,
`project_read` and `disk_space` in the recipient conversation. Do not test a
real residential mutation just to prove the tool exists. Activation is not
proven until these steps are done.

### Activation evidence on 2026-10-19

After the local administrative run of the installer, the tunnel and the
operations socket were observed active. The plugin list was refreshed to eleven
tools (seven reads, four preparation/write). Name and description were updated
to reflect projects and services, keeping the existing tunnel.

The recipient dot conversation confirmed real success in `project_files`,
`project_read` and `disk_space`. The docs category returned 69 files; reading
`docs/CONVENCAO_COMMITS.md` returned SHA256 and pagination, without reproducing
its content in the confirmation. The disk returned `observed_at`. The remote
validation did not run preparation, application, rollback or a residential
restart.

The mutations were validated with synthetic sources and services: hash
conflict, links, sensitive content, targets outside the catalog, expiry, replay
and uncertain restart result. 19 Python tests and 11 Node tests passed. Do not
confuse these tests with running mutations in the house. The full public suite
and CI were not run at this stage; there was no commit/push.

The contract of the Codex tasks extension, creation reconciliation and
restricted thread listing is in [task control](task-control.en.md).

## Reviewed public guides

The installed extension adds to the first `project_files` result of `docs`
three read-only virtual entries: the MCP index, the tool catalog and the
Node-RED reader binding reference. The IDs are derived from the fixed paths;
the earlier catalog's pagination, `total` and `next_offset` still refer to the
static entries. The three reviewed entries appear only in the first result. A
colliding ID blocks the query instead of replacing an earlier entry.

The extension requires a protected receipt with the public revision, time and
hashes of the three files. The receipt builder only reads the tree: it requires
branch `main`, HEAD and the local reference `origin/main` equal to the given
revision, compares the full bytes of each document with the Git content and
refuses links, non-regular files, multiple links, invalid content or content
above 256 KiB. It does not fetch from the network: the local reference alone
does not prove the remote has not changed since the last update. The receipt
authorizes no edits, effects or commands.

When the receipt is valid, the listing checks the three files before exposing
the entries; each `project_read` checks the hash again and returns up to 4,000
characters per page. The observation time refers to the receipt, not to the
current HEAD. If the receipt or any document is unavailable or diverges, the
earlier static list stays available, the virtual entries are not shown and
`reviewed_observation` reports an unknown state and an error; a direct read of
the reviewed ID fails closed. `project_prepare_edit` does not accept these IDs.
Updating the receipt and the sealed chain requires a reviewed deployment
procedure; no private configuration or approval is published here.
