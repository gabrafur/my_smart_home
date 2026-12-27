# Installing and connecting MCP clients

[Português (primary)](installation.md) · [English](installation.en.md)

## Base installation and authentication

For a new installation, review the [base installer](../../scripts/raspberry-mcp/install-local.py)
and the [historical procedure](reference/read-only-base.en.md#local-administrative-installation).
It prepares the collector, isolation and socket; it does not install every
current extension, does not configure the tunnel and does not grant the
administrative profile. Do not reapply this installer over an active
installation. The [exported sources](../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json)
document the sanitized code, without private policies or bindings.

The [Node-RED reader catalog](reference/nodered-reader-binding.en.md) includes
separate sources and synthetic tests, plus an inventory of files, units,
sockets, permissions and dependencies. Its guide tells the existing
installation apart from a reinstallation: it does not distribute private
policies or a complete installer for that catalog. Do not run the exported
modules as a way to rebuild the privileged chain.

On the local socket, the Unix identity and its permissions control access. On
the existing tunnel, authentication belongs to the transport; an MCP
authentication option `None` on that connector does not mean an unprotected
public endpoint. The optional gateway below uses a preconfigured local bearer
and does not implement OAuth. Confirm the mechanism the client really accepts
before provisioning any access.

Enter credentials directly into the client's/transport's secure storage. Use
only placeholders like `<TOKEN_DO_CLIENTE>` in the documentation; do not send
tokens through chat, process arguments, URL, Git or logs. The MCP process and
the client do not need to receive the executor's credentials, Docker or general
sudo. Keep the interface confirmations: they are independent of the local
gates.

## Installer diagnosis on an active installation

Query `maintenance_read` with `view=catalog` and go through the pages of the
same revision. Identify the exact family and target. For the publication
provider, check `configured`, `owner_authorization_active`, `native_admission`
and `interface_confirmation` separately. A `not_evaluated` field leaves that
condition open. Then check the operation and revision in
`maintenance_capabilities` and read that revision's preflight receipt.

When reporting a refusal, name the component that issued it, the package and
the stage. The bootstrap's validity describes that update route. A provider's
enable flag describes its configuration. The operation's admission also
depends on the family, the target and the applicable confirmations.

## Protected per-component core

The current installation adds a Root core with the initial profile
`observacao_host`. Its admission was read through the real MCP in
`maintenance_capabilities.evidence.data.protected_component_maintenance`.
The [contract and use](reference/component-repair.en.md#protected-core-installed-with-the-hosts-initial-profile)
separate that acceptance from application, rollback, native replay and Eva's
action.

The [sanitized sources](../../scripts/raspberry-mcp/runtime-source/component-repair/README.md)
are not an installer: private deadlines and peer are disarmed. For another
installation, an operator must produce and review policy, profile,
source/dependency hashes, authorization reference, identities, exact files,
units, limits and rollback. Each profile needs a coherent **public** snapshot
and an immutable harness; do not copy residential configuration or credentials
into fixtures. Do not copy grants, requests, sudoers, receipts or snapshots of
the Raspberry into the repository or into another chatbot.

The deployment uses `/usr/local/lib/raspberry-component-repair` for code and
`/var/lib/raspberry-component-repair` for protected state. Code is Root0644;
state/profiles/revisions/requests are Root0700/0600. Read-only public harnesses
live under a private Root0700 parent. Validation runs separately as UID65534,
without network, credentials or private data, with limited
memory/CPU/time/temporaries and the canonical validation mutex. Do not enable a
schedule by installing the core; the current recurrence is false.

The internal guard has no credentials or execution endpoint. The unit keeps
empty capabilities and uses only a read-only alias of the operations lock's
inode in a Root0700 directory. That allows lstat and correlation with
`/proc/locks` without opening another UID's private directory or granting broad
DAC/ptrace. Activation must refuse a preexisting runtime directory and check the
bind **in the real unit**, besides owner, mode, peer and flock. Do not change
the permissions of the original lock.

The SourceWriter needs both parent folders for an atomic rename; its pinned
code limits the nine allowed names. Keep that distinction in the permissions
plan, CAS sources and runtime and keep the earlier receipts. Before applying
any package, check jobs/resources/identities and beforeimages. Do not repeat
initialize, start or application after an uncertain answer.

This extension uses the existing task tools and adds only a result field to the
capabilities; it requires no new tools or Rescan. Another chatbot can consume
the same MCP, but the implemented task route still depends on the Codex
daemon/adapter. No second executor is certified by this export.

## Diagnosis with a sealed scope and daily lock protection

A divergence in the dependency pins or in the native task scope can block the
permanent Host observation provider. The deriver
`scripts/raspberry-mcp/component-passive-diagnosis/derive.py` updates the
provider and its pin in `owner-policy.json` as a pair. The MCP peer, the
enrollment and the activation receipt stay mandatory. In that state, the exact
diagnosis read reports `effect_admission: blocked` and the reason. The other
routes stay subject to the native loader. The change keeps the restricted
profile the component requires, even when Eva's broad profile is available.

The unit `raspberry-daily-maintenance-lock.service` protects the daily lock with
a bind mount of the file over itself. Install the versioned helper at
`/usr/local/lib/raspberry-shared-locks/protect-daily-maintenance-lock.py` and
enable the unit before the consumers. The helper checks the pin of the Node-RED
policy and keeps the existing inode and containment. On Linux with `open_tree`
and `move_mount`, the bind prevents hardlinks to sibling names through the
operational path. If the identity diverges, the unit fails closed. Since the
administrative sockets come after it and every socket starts before
`basic.target`, the unit uses `DefaultDependencies=no` and declares the
remaining default dependencies (`sysinit.target`, `shutdown.target`). Without
that, the implicit `After=basic.target` closes an ordering cycle and systemd
drops the socket jobs at boot. Check with
`systemd-analyze verify graphical.target` before installing a new version.
Check the mountpoint and the administrative reads after installation.

## Installing in another AI client

### Client with stdio support on the Raspberry

1. Confirm the chosen client supports MCP stdio and JSON Schema.
2. Give the connection process an unprivileged identity, authorized only to
   connect to the `raspberry-mcp` socket group. Do not grant Docker, general
   sudo, the tunnel-client's identity or read access to its credentials.
3. Configure the process below as a stdio server. The JSON wrapper format
   depends on the client; `mcpServers` is a common convention, not a universal
   key.

```json
{
  "mcpServers": {
    "raspberry": {
      "command": "/usr/bin/python3",
      "args": ["-I", "-S", "-B", "/usr/local/lib/raspberry-mcp/relay.py"]
    }
  }
}
```

4. Start `initialize`, send `notifications/initialized`, discover `tools/list`
   and test `maintenance_capabilities` with `{"host":"raspberry"}`.
5. Confirm the authorized identity and follow the
   [new client acceptance](operations.en.md#new-client-acceptance) before trusting
   fixes to the new client.

The relay is not a TCP server and takes no host, path or command from the
chatbot. The client must be able to start that process on the Raspberry. The
connection process needs no administrative privileges; the approved authority is
applied by the local executor behind the broker.

### Client on another machine

The Unix socket is not a remote address. Use an authenticated transport that
carries stdio to the relay on the Raspberry. An SSH deployment needs a
dedicated account, a key kept only on the client, host key verification and a
command forced exclusively to the relay, without terminal, forwarding or an
interactive shell. Do not reuse the account with full sudo for this connection.
Registering a new key must happen on the server by an administrator; do not copy
private keys into this project or into the chat.

No new SSH access for another chatbot was installed or validated. The current
transport is still the existing tunnel. That tunnel's effective authentication
identifies the owner, not a cryptographically exclusive identity of the
authorized MCP client or of each chatbot the owner enables.

### Hosted client that only accepts an HTTP URL

The current OpenAI tunnel is not, by that alone, a generic Streamable HTTP
endpoint for another vendor. Do not copy its private address or invent a URL.
That client will need an authenticated MCP gateway compatible with it. The
optional package [`portable-http`](../../scripts/raspberry-mcp/portable-http/gateway.py)
implements an authenticated local gateway. Initialization, listing of the 38
tools and reading of the capabilities passed against the real socket. It was not
enabled as a permanent service and does not prove a connection with an external
vendor. The preparation and activation guide is below.

That deployment must validate TLS, access identity, Origin, limits, revocation
and forwarding to the same socket without Docker access or the executor's
credentials. The local gateway uses a single bearer key per instance, without
individual client registration or revocation. If more than one client shares
the key, rotating it revokes every holder. Per-client identity and revocation
require an additional reviewed and accepted layer. Do not expose the socket or a
listener without authentication on the internet. Support for a specific vendor
can only be declared after testing in that client. The client's subscription,
availability and cost are independent of the cost restrictions of the
Raspberry's executor.

## Preparing the optional HTTP transport

This package extends the transport of an existing MCP installation. It does not
install Docker, Codex, a tunnel, NPM dependencies, a subscription or an
administrative grant. It uses only the Python standard library. Its own process
gets no sudo or Docker access. It also creates the restricted key
`/var/lib/raspberry-mcp-edgekey/token`, which only the
[remote connector](remote-connector.en.md) uses and which only reaches read-only
tools. The address is fixed at `127.0.0.1:8765/mcp` and is local only; it is
not a URL another hosted vendor can reach over the internet.

Versioned files:

- `scripts/raspberry-mcp/portable-http/gateway.py`: transport;
- `scripts/raspberry-mcp/portable-http/install.py`: root preparation without activation;
- `scripts/raspberry-mcp/portable-http/release.json`: file hashes;
- `scripts/raspberry-mcp/portable-http/raspberry-mcp-http.service`: unit;
- `scripts/raspberry-mcp/portable-http/test_gateway.py`: isolated tests.

The administrator must review these files and the manifest, check the Git HEAD
and copy the package to the root staging before running. The installation below
creates an identity without login and without sudo, root files and a new local
token. The key is not shown in the terminal or in the receipt. An earlier
installation with different files is refused; review the update before
replacing it.

```sh
sudo /usr/bin/install -d -o root -g root -m 0755 /run/raspberry-mcp-http-review
sudo /usr/bin/install -o root -g root -m 0644 scripts/raspberry-mcp/portable-http/gateway.py scripts/raspberry-mcp/portable-http/install.py scripts/raspberry-mcp/portable-http/release.json scripts/raspberry-mcp/portable-http/raspberry-mcp-http.service /run/raspberry-mcp-http-review/
sudo /usr/bin/python3 -I -S -B /run/raspberry-mcp-http-review/install.py
```

Run from the root of the reviewed checkout. These commands require local
administration; none of them asks for a password to be stored or handed to the
chatbot. The receipt is at `/var/lib/raspberry-mcp-http/install.json` and must
show `prepared_not_activated`. Do not confuse preparation with a running
service.

If the local client needs to be activated, validate the unit and then:

```sh
sudo /usr/bin/systemd-analyze verify /etc/systemd/system/raspberry-mcp-http.service
sudo /usr/bin/systemctl daemon-reload
sudo /usr/bin/systemctl enable --now raspberry-mcp-http.service
sudo /usr/bin/systemctl show raspberry-mcp-http.service --property=ActiveState,SubState,MainPID
```

The unit requires the existing socket. A port-in-use, permission or isolation
error must be fixed at its cause; it has no automatic restart. The installer
does not run these activation commands. Do not enable two listeners on the same
port.

## Configuring a compatible HTTP client

In the local client, register the Streamable HTTP transport, endpoint
`http://127.0.0.1:8765/mcp` and the header
`Authorization: Bearer <TOKEN_DO_CLIENTE>`. The placeholder is an example, not a
credential. The token is in `/var/lib/raspberry-mcp-http/token`, root 0440,
readable only by the transport's private group. The operator must transfer it
directly to the client's secure storage, without chat, repository, URL or
process arguments.

This adapter uses a preconfigured bearer; it does not implement an OAuth
server. Clients that require OAuth discovery or browser access need their own
authentication/TLS layer and are not certified by this test. Browser Origin
headers are refused. GET offers no SSE and returns 405.

The client must negotiate `2025-06-18`, send Accept with `application/json`
and `text/event-stream`, keep the returned `Mcp-Session-Id` and send it back
with `MCP-Protocol-Version` on the following calls. Notifications return 202
without a body. There are up to two sessions (one with the full key) to preserve the
existing tunnel's capacity; a session idle for 60 s is closed. A new session must query
the same durable IDs to recover results, without repeating effects.

Disconnecting or DELETE ends the transport, without cancelling work already
accepted. An HTTP 504 response after forwarding means an uncertain result:
reconcile the original IDs. The adapter never retries automatically.

To disable only this transport:

```sh
sudo /usr/bin/systemctl disable --now raspberry-mcp-http.service
```

That keeps the original MCP, its databases and the tunnel. Do not delete
receipts or reuse IDs. To rotate the key, stop this transport and replace the
local key with 32 random bytes represented by 64 lowercase hexadecimal
characters, followed by a single newline. Keep a regular file, root owner, the
transport's private group, mode 0440 and a single hard link. Update the secure
storage of the clients that will stay authorized and start again: the key is
read only at startup. Confirm the old key is refused and the new one accepted
without running operations with effects. Remove the old key from the revoked
clients. Do not rotate the tunnel key by mistake.

## Validate before trusting fixes

```sh
./scripts/run-resource-safe.sh python3 -B -m unittest discover -s scripts/raspberry-mcp/portable-http -p 'test_*.py'
```

The isolated test covers authentication, Origin, initialization, notification,
listing, expiry, limits, version, invalid framing, ambiguous JSON and timeout
without repetition. The additional administrative expiry tests run the
captured code with synthetic bindings and refuse creation/send/resume after the
time gate. In the installed code, a simulation of the time failure kept the
database hash and the terminal result without contacting the daemon; that is
not an observation of the real deadline having passed nor a change to the
production clock. The temporary acceptance against the real server proved
discovery and the configured administrative capability. The independent
administrative acceptance proved UID 0 in the executor and deduplication of
creation/send. None of these results certifies a new client account, an
external proxy or another chatbot not yet connected. Record that acceptance
when the chosen client is available.
