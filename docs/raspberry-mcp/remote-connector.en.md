# Claude remote connector (Tailscale Funnel + OAuth)

[Português (primary)](remote-connector.md) · [English](remote-connector.en.md)

The Claude app and web only accept a remote connector: a **public HTTPS URL** that
Anthropic's servers call, with OAuth. The tunnel serving ChatGPT is different: the
Raspberry opens an outbound connection and there is no public URL. That is why the local
transport ([`portable-http`](installation.en.md#preparing-the-optional-http-transport)), which
only listens on `127.0.0.1` and uses a fixed key, does not serve Claude on its own.

This optional package, [`remote-edge`](../../scripts/raspberry-mcp/remote-edge/edge.py), adds
the missing layer. It was activated on 2026-11-19 (see [Activation result](#activation-result)); the versioned package is still installed by `install.py` in "prepared, not activated" mode.

```
Claude (Anthropic) ──HTTPS──> Tailscale Funnel ──> edge 127.0.0.1:8766 ──> gateway 127.0.0.1:8765 ──> MCP socket
                                                    OAuth + tool list
```

## What the edge does

- Publishes the OAuth metadata, dynamic client registration, `/authorize`, `/token` and `/mcp`.
- Accepts registration only with Claude's redirects (`https://claude.ai/api/mcp/auth_callback` and
  `https://claude.com/api/mcp/auth_callback`), up to 100 clients. A client that never got a token expires
  in 1 h and is the first to be removed when the ceiling fills up; clients with a token are never removed for that.
- Requires PKCE `S256` and, if present, `resource` equal to the URL of its own `/mcp`. The owner identifies with
  a **password and a TOTP code** (authenticator). The code is valid once, even after a restart. A wrong password
  never locks anyone out (there is only a limit of 10 attempts per minute, for any caller); five code errors
  **after the password is right** block authorization for 15 minutes. That way an anonymous caller cannot lock
  the owner out. The authorization page shows how long ago the client was registered and warns when it was
  never authorized.
- Issues 1 h access and 30-day refresh, with rotation. Presenting an already used refresh revokes all of the
  client's tokens. Keeps only hashes in `/var/lib/raspberry-mcp-edge/state/store.json`.
- Does not keep the full gateway key. It uses a **restricted key** (`/var/lib/raspberry-mcp-edgekey/token`,
  created by the gateway installer) that the gateway itself limits to the read-only tools.
  If the edge is compromised, the attacker still cannot reach writes, restarts or Codex tasks.
- Forwards to the local gateway only `initialize`, `tools/list`, `tools/call`, `ping` and the `initialized`
  notification, and only these **read-only** tools: `service_health`, `service_versions`,
  `disk_space`, `backup_results`, `log_summary`, `maintenance_capabilities`, `host_diagnostics`,
  `service_diagnostics`, `operation_status`, `events_status`, `admin_action_status`.
  Editing, restarting, applying a change, Codex tasks, administrative actions and file reading
  are refused before reaching the gateway. Claude Duet has a longer list, [below](#diagnostic-parity-with-dots).
  To widen Claude's, change `ALLOWED_TOOLS` and review again (the test checks that every released tool is
  read-only in the catalog).
- At most 16 simultaneous connections (the others get 503 right away), 5 s of idleness per connection and
  `MemoryMax=96M`; password hashing runs at most 2 at a time. An attacker can still take up the connections with
  slow clients and delay login; in that case close the Funnel.
- Never repeats a call. An uncertain answer returns 504 and requires querying the original operation.
- Does not log URLs, codes, tokens or bodies. Runs without root, without Docker and without access to `/mnt/data/docker`.

## Limits

- Security depends on the password, the authenticator and keeping `/` of the Funnel's port 443 only for port 8766.
  The `/cofre` path (and the OAuth discovery with `/cofre`) belongs to the [vault](vault.en.md#claude): another edge, with its own login.
- The gateway accepts two sessions at the same time, one per identity (Claude and Claude Duet). A new `initialize`
  closes only the previous session of the same identity: two Claude conversations still take turns. A local client
  takes one of the two slots, and whoever finds none gets 503. The other two socket connections stay free for Eva.
  Calls are serialized, with up to 15 s per call; Duet's diagnostic reads wait up to 50 s, and the next call queues
  meanwhile.
- Without the Funnel (`tailscale funnel --https=443 off`) or without the service, the connector stops right away.
  `tailscale funnel reset` also closes the vault connector (`/cofre`).
- Tested against the real Claude on 2026-11-19 (see below).

## Claude Duet identity

The `/duet/mcp` path is a second connector, with its own tokens, session, call limit, receipts and revocation and
**30 read-only tools**: Claude's 11 and the 19 diagnostic tools of the Dots. It starts disabled: it answers 404 until the owner runs `edge_admin.py enable-duet`. The
authorization page shows which identity is being authorized.

- `edge_admin.py revoke duet` (or `claude`) deletes only that identity's tokens. Eva uses another path (the tunnel)
  and is not affected. `disable-duet` revokes and goes back to 404.
- `edge_admin.py calls` shows the last 50 calls: time, identity, tool and HTTP status, without arguments or answers.
- The identity is the authorized connector, not proof of which conversation called: another conversation of the same
  account using the Duet connector appears as `duet`.
- This identity is read-only. Any write needs a single action register first, delivered and reviewed separately.

## Diagnostic parity with Dots

Owner decision, 2026-12-31: Claude Duet has **the same diagnostic tools** as the ChatGPT Dots (Eva). Besides
Claude's 11, it reads:

`ha_states_read`, `ha_entities_read`, `ha_lights_read`, `ha_actions_read`, `ha_history_read`,
`ha_notifications`, `ha_notification_content`, `household_status_read`, `infrastructure_read`,
`zigbee_devices_read`, `router_read`, `incident_chain_read`, `incident_timeline_read`, `maintenance_read`,
`nodered_admin_read`, `nodered_admin_status`, `nodered_flow_errors_read`, `events_delivery_receipt_read` and
`codex_account_status`.

- **Same answer.** The Dots tunnel and the gateway talk to the same socket and the same server. Duet receives the
  value, the reason and the time unchanged.
- **Read-only.** Tools that act, steps of a change, project file reading and Codex conversations stay refused at
  the edge and at the gateway.
- **Duet only.** Claude's ordinary connector keeps its 11 tools. The edge separates the identities. There is a
  single restricted gateway key and it accepts the 30: a compromised edge could read the 30, but not act. A second
  key would not help, because the edge would hold both.
- **What now leaves the house.** Through Duet, Anthropic receives the sensor states, the network clients and the
  text of the notices, as OpenAI already does through the Dots. The authorization page says so.
- **Time and size.** Each layer waits longer than the one behind it: 40 s in the slowest route, 45 s in the gateway
  and 50 s in the edge. The source's reason arrives instead of a generic 504. An answer can have up to 1 MiB.
  `household_status_read` combines several sources: past 45 s it returns 504 and can be read again, because it does not act.
- **Receipt.** `edge_admin.py calls` records the `duet` identity. The Raspberry's internal records do not tell
  Duet from the Dots, because the server is the same.
- **New tool.** It enters both at the same time: `DIAGNOSTIC_TOOLS` in `edge.py` and in `gateway.py`, with its row
  in [Tools](tools.en.md). `test_parity.py` fails until a Dots tool is released to Duet or refused with a reason.

Acceptance in the house, after applying and enabling: Duet lists 30 tools, all with `readOnlyHint: true`
(`maintenance_read` and `ha_notification_content` are declared only by the installed server, so check there). Each
one answers in Duet and in the Dots with the same value, reason and time. Ordinary Claude keeps its 11.

## Prepare and activate

To repeat the installation with a Claude Code session, use the prompt saved in
[prompts/instalar-conector-remoto.en.md](prompts/instalar-conector-remoto.en.md). The steps below are its basis.

Prerequisites: the `portable-http` gateway (this version, which creates the restricted key and the
`raspberry-mcp-edgekey` group) installed and active
([installation](installation.en.md#preparing-the-optional-http-transport)), Funnel and HTTPS certificates
enabled in the Tailscale admin console (`funnel` attribute in the tailnet policy).

```sh
sudo /usr/bin/install -d -o root -g root -m 0755 /run/raspberry-mcp-edge-review
cd scripts/raspberry-mcp/remote-edge
sudo /usr/bin/install -o root -g root -m 0644 edge.py edge_admin.py raspberry-mcp-edge.service release.json install.py /run/raspberry-mcp-edge-review/
sudo /usr/bin/python3 -I -S -B /run/raspberry-mcp-edge-review/install.py   # receipt: prepared_not_activated
```

Credentials and URL (in the owner's terminal, never in the chat):

```sh
sudo /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp-edge/edge_admin.py set-owner
sudo /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp-edge/edge_admin.py configure https://NOME.TAILNET.ts.net
```

Activation, in this order:

```sh
sudo /usr/bin/systemd-analyze verify /etc/systemd/system/raspberry-mcp-edge.service
sudo /usr/bin/systemctl daemon-reload
sudo /usr/bin/systemctl enable --now raspberry-mcp-edge.service
curl -fsS http://127.0.0.1:8766/.well-known/oauth-authorization-server
sudo tailscale funnel --bg 8766
curl -fsS https://NOME.TAILNET.ts.net/.well-known/oauth-authorization-server
```

### Tailscale (Funnel and HTTPS)

Check before asking for any action: `tailscale status --json` must have `Self.CertDomains` and, in
`Self.Capabilities`, `https` and `funnel`. If anything is missing:

- admin console (login.tailscale.com/admin) → **DNS**: turn on MagicDNS and **Enable HTTPS**;
- **Access controls**: a `nodeAttrs` block with `"attr": ["funnel"]`. Prefer the node itself (or a tag)
  over `autogroup:member`. The policy applies to the whole tailnet: review the snippet before saving.

On 19/11/2026 the policy already had the attribute for `autogroup:member` and HTTPS was already on, so
nothing had to be saved. The console login is always the owner's.

### Password and authenticator

`set-owner` runs in the owner's terminal and shows a **Manual key** (and an `otpauth://`). It **is not a
code**: register it in an authenticator app (add account → enter setup key → time based). The app then
shows the 6-digit code the authorization page asks for; it changes every 30 s and is valid once. If the
code is refused with the right password, check the phone's automatic time. Lost the key or the password:
run `set-owner` again (it deletes the tokens and restarts the edge if active).

In Claude: Settings → Connectors → Add custom connector →
`https://NOME.TAILNET.ts.net/mcp`. Log in with the password and the authenticator code when the page opens.

## Home Assistant web access for Eva (tailnet, HTTPS)

**Disabled on 20/11/2026** at the owner's request: Eva reads the live state through the MCP
([`ha_states_read`](reference/home-assistant-states.en.md)), with no browser, no password and without
depending on a computer being on. The `eva-web` user was deactivated (not removed), port 8443 left
`tailscale serve` and the stored password was deleted. The text below is historical, for re-enabling if
needed (requires a new password).

Home Assistant only serves plain HTTP on port 8123, so an HTTPS address gave a certificate error. Since
19/11/2026 there is an HTTPS address **only on the tailnet**, at `https://<node name>.<tailnet>.ts.net:8443/` (the
name stays out of Git; `tailscale status --json`, field `Self.DNSName`). It works on any tailnet device; the
public internet does not reach 8443 (the Funnel stays only on port 443, for the Claude connector).

- **How it is published:** `tailscale serve --bg --tls-terminated-tcp=8443 tcp://127.0.0.1:8123`. Tailscale
  terminates TLS with the node certificate and passes plain TCP to Home Assistant, without HTTP headers. The
  `serve https` variant (HTTP proxy) returned 400: Home Assistant 2026.11.2 kept treating `X-Forwarded-For` as an
  unconfigured proxy even with `http.use_x_forwarded_for` and `trusted_proxies` valid in `check_config`, so the
  configuration was reverted. With plain TCP Home Assistant sees the client as `127.0.0.1`.
- **User:** `eva-web`, **without administration**, group `system-users`, `local_only` off (tailnet addresses do
  not count as local network). The password was generated on the machine and lives in
  `.local-secrets/eva-ha-web-password.txt` (mode 600, outside Git); the owner hands it to Eva through a channel
  of their own, never through chat or Git.
- **Important limit:** Home Assistant does not restrict a user per entity. Whoever logs in can trigger
  interface entities, including sensitive ones (gate, locks, alarm). Eva's access is for **reading panels**;
  triggering equipment still depends on the owner's specific authorizations, and the gate is never triggered.
- **From the Raspberry itself** the public name resolves to the Funnel and 8443 is refused; test from a tailnet
  device, or with `curl --resolve <name>:8443:$(tailscale ip -4) https://<name>:8443/`.
- **Turn off:** `sudo tailscale serve --tls-terminated-tcp=8443 off` and, if desired, remove the `eva-web` user
  in Settings → People.

## Updating an existing installation

`install.py` refuses files different from the installed ones, on purpose. To publish a new version of the
edge or the gateway: run `build_release.py` and the tests, review the diff, copy the package to the staging
in `/run` as in the installation, **stop the service**, replace the files in
`/usr/local/lib/raspberry-mcp-edge/` (or `-http/`) and the unit in `/etc/systemd/system/` checking the hashes
of `release.json`, run `daemon-reload` and start again. Edge code changes do not change credentials or tokens
(`store.json` is kept).

When updating just the units to add activation dependencies, replace the verified unit files and run
`systemctl enable raspberry-mcp-http.service raspberry-mcp-edge.service` if both services were already
enabled. This adds the links without restarting the running services. With these links, starting the MCP
socket after maintenance also starts the enabled gateway and OAuth edge. Use `disable --now` to keep a
service off across that maintenance cycle.

If Claude reports an OAuth registration error, check the gateway and edge status and the public OAuth
metadata first. A 502 from the Funnel can mean that the edge is stopped. If the MCP socket is active and
both services are meant to be enabled, `systemctl start raspberry-mcp-edge.service` starts the edge and
pulls in the gateway. Then check public discovery and registration before retrying the existing connector.

## Turn off and revoke

```sh
sudo tailscale funnel reset                                         # takes it off the internet
sudo /usr/bin/systemctl disable --now raspberry-mcp-edge.service    # stops the edge
sudo /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp-edge/edge_admin.py revoke-all   # stops, deletes clients and tokens and only restarts if it was active
```

Changing the password or the authenticator: `set-owner` again; it deletes the tokens and restarts the edge if
active. The restricted key rotates like the gateway's ([installation.md](installation.md)), in
`/var/lib/raspberry-mcp-edgekey/token`; restart the gateway and the edge afterwards.

## Validate

```sh
./scripts/run-resource-safe.sh python3 -B -m unittest discover -s scripts/raspberry-mcp/remote-edge -p 'test_*.py'
python3 scripts/raspberry-mcp/remote-edge/build_release.py   # after any change, before preparing
```

## Activation result

Activated on 2026-11-19 on the Raspberry node, following this script.

Tested and working:

- Package tests (24) and `build_release.py` without changing `release.json`.
- `portable-http` gateway installed and active only on `127.0.0.1:8765`; edge active only on `127.0.0.1:8766`.
- Tailscale: HTTPS/certificates and the `funnel` attribute present on the node; `tailscale funnel --bg 8766` exposes only port 8766.
- `.well-known/oauth-authorization-server` returned 200 through the local route and the public URL; `/mcp` without a token returned 401 on both.
- Connector added in Claude, login with password and authenticator code completed and a successful `service_health` call (homeassistant and nodered services healthy).
- The tool list exposed to Claude has only the 11 read-only ones; `change_apply` and the other write tools do not show up.

Not tested:

- A direct call of a write tool through the connector to see the refusal (they do not even appear in the list; the refusal is covered only by the unit tests).
- Expiry and refresh of the access token (1 h), revocation with `revoke-all` and the 15-minute block for code errors.
- Two simultaneous conversations and the behavior of the gateway's session limit.
- Claude reconnecting after 60 s of idleness (the gateway ends the session).

The public URL contains the tailnet name and stays out of Git.
