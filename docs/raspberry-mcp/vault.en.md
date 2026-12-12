# Raspberry vault (Bitwarden through ChatGPT, Dots and Claude)

[Português (primary)](vault.md) · [English](vault.en.md)

The vault broker lets an online client (ChatGPT, Dots and, through the same
plugin, Codex; and Claude in the app, on the web, on the phone and in Claude
Code, through its own connector) ask in natural language for a login, a change
in a service, a password rotation, a new item, an SSH key or a folder
reorganization, with the PC off. The vault is still the owner's current
Bitwarden: the Raspberry runs the official `bw` client with an in-memory-only
session, without copying or migrating the vault.

```
Dot / ChatGPT ──> plugin "Raspberry: cofre" ──> OpenAI tunnel (outbound from the Raspberry)
   ──> raspberry-vault-tunnel (own user) ──> mcp_stdio.py ──> broker.sock
   ──> raspberry-vault-broker (bw session in memory, headless Chromium, no LAN)
Claude ──> connector "Raspberry: cofre" ──> Tailscale Funnel 443 /cofre ──> raspberry-vault-edge
   (own OAuth: password + authenticator code) ──> mcp_stdio.py ──> broker.sock
```

Sources: `scripts/raspberry-vault/` ([broker](../../scripts/raspberry-vault/vault_broker.py)).
Tests: `node --test scripts/raspberry-vault.test.mjs` (unit, simulated `bw`) and,
with Chromium, `VAULT_E2E=1 python3 -B -m unittest discover -s scripts/raspberry-vault/tests`.

## Why not the official Bitwarden MCP

[`@bitwarden/mcp-server`](https://github.com/bitwarden/mcp-server) is local only
(stdio), its own README forbids exposing it on a network, it requires Node 22
and it does not list SSH items. Besides, the `get` tool hands the password to
the model. Here the remote client never gets a password, TOTP, private key or
cookie: the broker fills the field straight from the vault in the Raspberry's
browser.

## Separation of permissions

- Tunnel, plugin, user (`raspberry-vault-tunnel`) and service separate from the
  residential MCP. The "Raspberry: projetos e serviços" plugin gets no vault
  tool, and the vault does not reach Home Assistant, Node-RED, MQTT, Docker or
  Codex tasks.
- `broker.sock` (0660, group `raspberry-vault-client`) and `admin.sock` accept
  only the configured UIDs (`SO_PEERCRED`). Unlocking exists only on
  `admin.sock`, for the owner and root.
- The service has `IPAddressDeny` for loopback, LAN, tailnet (100.64/10),
  link-local and multicast. The browser also refuses those destinations and any
  scheme other than `https`. Tested on 03/12/2026: LAN and loopback blocked,
  public internet reachable.
- Claude uses a vault-only edge (`raspberry-vault-edge`, its own user, port
  8767, path `/cofre` on the Funnel and login). Claude's residential edge stays
  limited to the 11 read tools and gets no vault tool. See [Claude](#claude).

## Tools

| Group | Tools |
| --- | --- |
| State and search (metadata only) | `vault_status`, `vault_search`, `vault_folder_list` |
| Lock | `vault_lock` (only when the owner asks; there is no unlock tool) |
| Items | `vault_login_create` (password generated in the broker), `vault_item_update` (keeps the rest), `vault_ssh_key_create` (returns only the public key and the fingerprint) |
| Folders | `vault_folder_ensure`, `vault_folder_rename`, `vault_folder_delete`, `vault_organize_preview`, `vault_organize_apply` |
| Rotation | `vault_rotation_start`, `_status`, `_mark_changed`, `_commit`, `_abort` |
| Raspberry browser | `browser_open`, `browser_snapshot`, `browser_navigate`, `browser_click`, `browser_type`, `browser_press`, `browser_fill_credential`, `browser_close` |

To delete a personal folder, use the ID and the exact name of an entry in
`vault_folder_list.entries` as `folder_id` and `expected_name` in
`vault_folder_delete`. The default call does a preview. With `dry_run=false`,
the broker deletes the folder and checks it is gone after syncing. The folder's
items become unfiled. If the check fails, `folder_delete_unconfirmed` means the
list must be queried again. Item deletion is still unavailable in the MCP.

### Unfiled items

Use `vault_search({"folder_state":"unfiled"})` to list the active items with a
missing or null `folderId`. The optional `type` filter accepts `login`,
`secure_note`, `card`, `identity`, `ssh_key`, `bank_account`,
`drivers_license`, `passport` and `other`. The `folder` argument searches for
the literal name and returns `folder_not_found` when the folder does not exist.

The first call syncs and reads the complete catalog. Each item holds only `id`,
`name` and `type`. The result carries the exact total in `count`, the UTC
instant in `observed_at` and up to 25 items ordered by name and ID.
`complete: true` means full coverage of the slice. While there is a
`next_cursor`, send that value as `cursor` to continue the same observation. The
broker keeps in memory up to 16 paginated observations for up to 15 minutes. On
`cursor_expired`, start again from the filters. Failures return an error code
and `complete: false`, without total or items.

### Rules the broker enforces

- **Account and destination:** `browser_open` requires the URL's host to belong
  to the item and accepts `expected_username`. A search with two equal accounts
  returns both; the client asks.
- **Filling:** only in an `input` field of the main page, over `https`, with the
  item's host or a provider listed in the item's custom field
  `vault_broker_allowed_hosts` (for example, a legitimate single sign-on
  domain). A password only goes into a `password` field; `browser_type` refuses
  password fields.
- **Return:** the page text goes back to the client without password field
  values and with any secret used in the session replaced by `[redacted]`.
- **MFA:** the broker does not read OTP. The client asks the owner for the code
  and types it with `browser_type` in the same session, which stays open
  10 min without use (30 min max). CAPTCHA is not solved: the client reports it
  and the task stops.
- **Dot session x Raspberry:** login happens in the Raspberry's Chromium. A tab
  already open on the Dot's computer is not authenticated; the task starts over
  from `browser_open`.

### Personal folder change

The preview pins each item's revision and the identity of the existing folders
by their full path, including slashes and accents. It reports the folders to
create and is valid for 15 minutes. Apply consumes the plan once. An existing
folder that disappears or is replaced requires a new preview. An item whose
revision changed stays as `changed_since_preview`.

The broker sends the complete item with the new `folderId` through the standard
input of `bw edit item`. A CLI failure may happen after the write. The broker
forces a sync and compares the reread with the expected item, field by field,
except for the revision generated by the server. `moved` and `updated: true`
mean a verified change. A `write_error` together with that result explains a CLI
failure recovered by rereading. The same destination needs no write.

On a partial failure, read `ok: false` and `details.results`. Each row
identifies the item and the observed state. `original_state_verified` means the
reread still found the original content. `verification_mismatch` means a
divergence and `unconfirmed` means the sync or reread failed. The following
items stay as `not_attempted`. Review the synced state before approving another
preview.

### Safe rotation

1. `vault_rotation_start` generates the password and writes a hidden field
   `rotation_pending` into the item before touching the service. If the write
   fails, the service is not changed.
2. The client logs in (`browser_open` with the `rotation_id`), fills `password`
   and `new_password` in the form and calls `vault_rotation_mark_changed`.
3. It opens a new session with `credential_set=pending` and confirms the login.
4. `vault_rotation_commit` promotes the password (Bitwarden keeps the earlier
   one in the history). If that write fails, the state becomes
   `commit_failed_pending_preserved`: the new password stays in the vault's
   pending field and the commit can be repeated.

Repeating the same request (same `request_id`) returns the same rotation,
without generating another password. The record
(`/var/lib/raspberry-vault/ledger.json`) keeps only states and IDs.

## Activation (owner's actions)

The broker is already installed and active; your login and the tunnel/plugin
are what is missing.

1. One-time broker login to Bitwarden (Raspberry terminal, over SSH):

   ```sh
   raspberry-vault login
   ```

   It is the interactive `bw login`. It may ask for new device verification.

2. Unlock:

   ```sh
   raspberry-vault unlock
   raspberry-vault status
   ```

3. Create the vault tunnel at <https://platform.openai.com/settings/organization/tunnels>
   (suggested name `raspberry-vault`) and a runtime key with Tunnels Read + Use.
   Save the key without going through the chat (paste and press Ctrl-D):

   ```sh
   sudo install -o root -g root -m 0600 /dev/stdin /etc/raspberry-vault-tunnel/runtime-key
   ```

   Then copy [`tunnel-config.example.yaml`](../../scripts/raspberry-vault/tunnel-config.example.yaml)
   to `/etc/raspberry-vault-tunnel/config.yaml` (root:raspberry-vault-tunnel,
   0640), replace `TUNNEL_ID` and turn it on:

   ```sh
   sudo systemctl enable --now raspberry-vault-tunnel.service
   ```

4. In ChatGPT: Plugins → add custom MCP server → tunnel `raspberry-vault`,
   authentication None, name "Raspberry: cofre". Leave confirmation before
   writes on. The account's plugins apply to ChatGPT and Dots.

## Claude

Claude only accepts remote connectors over public HTTPS on port 443 with OAuth
(the OpenAI tunnel has no public address; a URL with `:8443` gives "Não houve
resposta desta URL", no response from this URL), so the vault got its own edge,
separate from the residential edge ([remote connector](remote-connector.en.md)):

- [`vault_edge.py`](../../scripts/raspberry-vault/vault_edge.py) reuses the
  residential edge's OAuth code (PKCE, password + TOTP, limits and lockout after
  errors), installed as `edge_base.py`, but with state in
  `/var/lib/raspberry-vault-edge`, port 127.0.0.1:8767, user
  `raspberry-vault-edge` and the `/cofre` path of the Funnel's port 443, which
  still serves the residential edge at `/`. Funnel strips the mounted prefix and
  appends the rest to the target, so the installer mounts `/cofre` and also the
  three OAuth discovery addresses with `/cofre` inserted
  (`/.well-known/oauth-protected-resource/cofre`,
  `/.well-known/oauth-authorization-server/cofre` and
  `/.well-known/openid-configuration/cofre`); the edge rewrites the
  authorization form to `/cofre/authorize`. MCP requests go straight to
  `mcp_stdio.py` and `broker.sock`, with the same tools as the ChatGPT plugin;
  none unlocks the vault or returns a password, TOTP or private key.
- The login is its own: password and authenticator code different from the
  residential edge's. Changing the password (`set-owner`) or `revoke-all` drops
  every Claude token.
- The service only talks to loopback (`IPAddressDeny=any`,
  `IPAddressAllow=localhost`) and does not read the state of the broker, the
  residential edge or the repository.

Activation (owner, once):

1. In the Raspberry terminal: `sudo raspberry-vault-edge set-owner`. Choose a
   password of at least 16 characters and add the code shown to the
   authenticator app (once only).
2. `sudo python3 -I -S -B scripts/raspberry-vault/install.py edge-enable`:
   saves the address, turns the service on and mounts `/cofre` on the Funnel.
3. In Claude: Settings → Connectors → Add custom connector, name
   "Raspberry: cofre", URL `https://<Raspberry's tailnet name>/cofre/mcp`, OAuth
   method with automatic registration (DCR) and no extra header. Authorize with
   the password and the authenticator code. The connector works in the app, on
   the web, on the phone and in Claude Code.

Turn off only Claude:
`sudo python3 -I -S -B scripts/raspberry-vault/install.py edge-disable`
(unmounts only the vault paths on the Funnel and stops the service). Forget the
clients: `sudo raspberry-vault-edge revoke-all`.

## Always unlocked, locks on request

The vault stays unlocked for the Raspberry all the time; it only locks when the
owner asks.

- The master password is never saved. After `raspberry-vault unlock`, the
  broker keeps only the Bitwarden session key in
  `/var/lib/raspberry-vault/session.key` (owner `raspberry-vault`, mode 0600)
  and recovers it when the service or the Raspberry restarts.
- There is no time lock: `/etc/raspberry-vault/broker.json` has
  `idle_lock_seconds: 0`, `max_session_seconds: 0` and `persist_session: true`;
  the installer reapplies that policy on every `upgrade`.
- **Pause (reversible lock):** the session stays saved, but the broker refuses
  requests with `vault_locked` and the Raspberry's browser is closed. It comes
  from three places, and the state says which one (`locked_by`):
  - Eva/ChatGPT: "trave o cofre" (lock the vault) → tool `vault_lock`
    (`chatgpt`). Eva does not unlock;
  - Claude: the same request and the same tool (`claude`). The broker
    identifies Claude by the edge's UID (`claude_uids` in `broker.json`), never
    by a request argument;
  - Home Assistant: buttons "Travar cofre de senhas" and "Destravar cofre de
    senhas" (`button.raspberry_vault_lock`/`button.raspberry_vault_unlock`,
    `home_assistant`);
  - terminal: `raspberry-vault pause` and `raspberry-vault resume` (`owner`).
- **Full lock:** `raspberry-vault lock` deletes the saved key and runs
  `bw lock`. From then on only `raspberry-vault unlock`, with the master
  password, reopens it; the Home Assistant button is not enough.
- The Home Assistant buttons publish `lock`/`unlock` (without retain) on the
  MQTT topic nodered/infrastructure/vault/command.
  `raspberry-vault-ha-bridge.service` (user 1001, docker group, Unix socket
  only) subscribes to that topic through the `nodered` container, calls `pause`
  or `resume` on `admin.sock` with `by=home_assistant`, accepts at most one
  command every 5 s and republishes the state right after.

## The Raspberry's own SSH key and GitHub token

The Raspberry's SSH key (`~/.ssh/id_ed25519`, used for GitHub and for the PC)
and the `gh` token live in the vault, and the owner's tools fetch them from
there on every use.

- **git and ssh:** `/usr/local/bin/raspberry-vault-ssh` asks the broker for the
  key, hands it through a pipe to a throwaway `ssh-agent` and connects through
  it; the agent ends with the connection and the key never touches the disk.
  The wrapper is used by the checkout's `core.sshCommand` (with
  `ssh.variant=ssh`), `scripts/git-backup.sh`,
  `scripts/git-publication-evidence.py`,
  `scripts/promote-kia-uvo-candidate.mjs` and `scripts/validate-on-pc.sh`.
- **gh:** `/usr/local/bin/gh` comes before `/usr/bin/gh` in the PATH and puts
  the vault token in `GH_TOKEN` for that process only. A `GH_TOKEN` already set
  is respected.
- **Who can read:** only the owner's uid, through `admin.sock`, and only the
  items root pinned in `/etc/raspberry-vault/broker.json` (`local_secrets`,
  names `github-ssh` and `github-pat`). The MCP frontend, Eva and ChatGPT do not
  have that verb. With the vault paused or locked, the read is refused.
- **Transition:** while the old files exist, the wrapper warns and uses
  `~/.ssh/id_ed25519` or `gh`'s `hosts.yml` when the vault does not answer.
  After they are deleted, push and `gh` depend on the vault being unlocked; the
  vault stays unlocked after restarts.
- **Import and pin** (vault unlocked):

  ```sh
  raspberry-vault import-ssh-key "Raspberry: SSH GitHub e PC" Raspberry < ~/.ssh/id_ed25519
  raspberry-vault import-token "Raspberry: token do gh" USUARIO https://github.com Raspberry
  sudo python3 -I -S -B scripts/raspberry-vault/install.py local-secrets github-ssh=ID github-pat=ID
  ```

  The import answers only metadata (public key and fingerprint) and does not
  duplicate an item with the same name and folder.
- **Outside this migration:** the PC shutdown SSH key used by Home Assistant and
  the copy of the key mounted in the `docs-review-scheduler` and
  `kia-uvo-codex-merge` containers (`WEEKLY_DOCS_REVIEW_SSH_KEY`) are read by
  processes without access to the broker; they stay in files until there is a
  path of their own.

## Monitoring and notifications

The Node-RED tab `monitoramento_cofre` watches the vault and notifies through the
same hubs as the other infrastructure monitors: primary phone and a persistent
notice in Home Assistant, removed when the condition clears.

- **Source:** `scripts/raspberry-vault/health-publisher.mjs`, run every minute
  by the user's cron (installed with
  `scripts/raspberry-vault/install-health-publisher-cron.sh`). The script reads
  `systemctl` and the `status` verb of `admin.sock` and publishes, retained, to
  the MQTT topic nodered/infrastructure/vault/host-health. The report has only
  facts: state of the three units (broker, ChatGPT tunnel and Claude edge),
  vault `unlocked`/`locked`/`session_expired`/`unauthenticated` and the rotation
  count. No item, account, URL or secret reaches Node-RED.
- **Notices:**

  | Condition | When it notifies | Recovery |
  | --- | --- | --- |
  | Vault service stopped | 120 s confirmed | 60 s stable |
  | Vault tunnel stopped (only when enabled) | 120 s confirmed | 60 s stable |
  | Vault connector in Claude stopped (only when enabled) | 120 s confirmed | 60 s stable |
  | Publisher not updating | report older than 180 s, plus 120 s | 60 s stable |
  | Rotation that did not save the new password | right away, and again if the count rises | right away |
  | Vault locked after having been unlocked | right away, and again if the reason changes | unlock notifies on the phone |

  The lock only notifies after the first unlock seen by the monitor; a vault
  that was never unlocked produces no notice. The notice says who locked it
  (Home Assistant, Eva, Claude or terminal) and how to undo it: a pause comes
  back through the "Destravar cofre de senhas" button; a full lock, or a restart
  without a saved session, only with `raspberry-vault unlock`. The unlock notice
  also serves as an alert: if it was not you, use "Travar cofre de senhas" or
  `raspberry-vault lock`. Open incidents repeat the notice every 24 h, except
  the lock, which stays only in the persistent notice.
- **State in Home Assistant:** `sensor.raspberry_vault_state` (diagnostic), with
  `unlocked`, `locked`, `session_expired`, `unauthenticated`, `broker_down` or
  `stale`, and the attributes `locked_by`, `tunnel` and `claude_edge`. The two
  buttons are in the configuration category of the same device.
- **Times and tests:** the four times live in the tab's policy group (validated
  limits). The TESTE group goes through failure, lock, unlock and recovery up to
  the dry-run terminal, without sending anything;
  `nodered/tools/test-vault-monitor-flow.mjs` covers the same script.
  Generator: `npm --prefix nodered run flows:update-vault-monitor`.

## Nightly update

The `raspberry-vault` step of the `atualizacoes_diarias` tab runs at 05:45 and
keeps the broker's private Node and `@bitwarden/cli` up to date, without going
through `apt` or the global `npm`.

- Node-RED requests the step through the common bridge
  (`/opt/request-host-update-stage.sh raspberry-vault`); the cron worker
  (`scripts/install-daily-update-nodered-bridge.sh`) runs
  `scripts/run-daily-host-update.sh raspberry-vault`, which waits for free
  memory and calls `sudo -n /usr/local/sbin/smart-home-raspberry-vault-upgrade`,
  a copy installed by `install.py` of
  [`update-root.py`](../../scripts/raspberry-vault/update-root.py).
- The helper only accepts versions published at least 7 days ago and never goes
  back a version: Node 22 from the official nodejs.org index, checked against
  `SHASUMS256.txt`; stable `@bitwarden/cli` from the npm registry, installed as
  `nobody` with `--ignore-scripts`. The CLI applies reviewed floors for the
  dependencies with security advisories and rebuilds the same version if the
  active tree does not pass that check. Each `bw` call resolves `cli-current` to
  a versioned tree and uses that tree until it ends. The link swap is atomic and
  keeps the earlier trees available. The helper requires the CLI to answer with
  the expected version and the same lock state. On failure, it restores the
  earlier link and confirms the state. The Node update keeps the rollback in
  `.node.prev`.
- The result carries only versions and codes (`vault`, `node_from`, `node_to`,
  `cli_from`, `cli_to`, `check`, `rollback`, `reason`). A current version is
  silent; a failure notifies through the global observer, saying whether the
  rollback was checked. The TESTE group (T1–T3 and reset) goes up to the
  dry-run; `nodered/tools/test-vault-update-flow.mjs` and
  `scripts/raspberry-vault/tests/test_update_root.py` cover the same script.

## Disable

```sh
sudo systemctl disable --now raspberry-vault-tunnel.service   # removes it from ChatGPT/Dots
sudo python3 -I -S -B scripts/raspberry-vault/install.py edge-disable   # removes it from Claude
raspberry-vault lock                                          # deletes the saved session
raspberry-vault logout                                        # removes the Raspberry's login
sudo systemctl disable --now raspberry-vault-broker.service
sh scripts/raspberry-vault/install-health-publisher-cron.sh --remove   # stops the monitor
```

Without the publisher, the tab notifies "Monitor do cofre sem atualização"
(vault monitor not updating); to turn monitoring off too, disable the
`monitoramento_cofre` tab in the Node-RED editor.

Remove everything: `sudo python3 -I -S -B scripts/raspberry-vault/install.py rollback`
(keeps `/var/lib/raspberry-vault` and the service accounts; unmounts `/cofre`
from the Funnel). Also disable the plugin in ChatGPT and the connector in
Claude.

## Everyday requests

- "Log in to service X with account Y and turn off the newsletter."
- "Rotate the password of account Y on service X; it only accepts letters and numbers, up to 20."
- "Generate a password for a new login of the test router and save it in the Infra folder."
- "Generate an SSH key pair for project X and save it in Bitwarden; show me the public key."
- "Put provider Z's items in Infra and the bank ones in Pessoal; show me only the doubtful ones."
- "Is the vault unlocked? Until when?"

## State on 03/12/2026

Installed and checked on the Raspberry: official Node 22.23.5 (SHA-256
checked), `@bitwarden/cli` 2026.11.1 (lock in
`scripts/raspberry-vault/cli-lock/`), broker active, MCP frontend reaching the
broker as the tunnel user and Chromium running inside the same sandbox. Tested
with simulated `bw` and a local service: locked and expired vault, ambiguous
account, wrong destination, LAN blocked, login and reversible change with
readback, rotation with a write failure after the change and recovery, MFA with
a relayed code, creation without duplicates, organization with preview and SSH
with a checked pair.

Dot with the PC off, proven on 04/12/2026 through the residential plugin, which
uses the same kind of tunnel: the PC left the tailnet at 23:55 UTC; the Dot
reported calling `service_versions` at 00:31:52 UTC, and the Raspberry recorded
that single call through the tunnel at 00:31:53 UTC, successful and with the PC
still offline.

Monitoring turned on on 05/12/2026: publisher in cron, `monitoramento_cofre`
tab deployed (nodes-only) and the sensor in Home Assistant, starting from a
locked vault.

Real vault tested on 05/12/2026 with items and folders "ZZ Teste Cofre
Raspberry", removed afterwards by the administrative verb `purge_test_items`. On
the same day the vault started staying unlocked with a saved session, got
locking through Eva and the Home Assistant buttons, and the nightly
`raspberry-vault` step joined `atualizacoes_diarias`.

Still on 05/12/2026 the Raspberry's SSH key and `gh` token were imported into
the vault's "Raspberry" folder (fingerprint checked, readback equal) and pinned
by root; `git ls-remote` and `gh api user` worked reading from the vault without
seeing the old files. The Home Assistant buttons locked and unlocked the vault
end to end. The old files stay on disk as a fallback until the owner authorizes
removing them.

On the night of 05/12/2026 the vault reached ChatGPT and Claude. The
`raspberry-vault-tunnel` tunnel came up with the runtime key saved by the owner
(root, 0600) and the "Raspberry: cofre" plugin (tunnel connection, no
authentication) answered a names-and-folders-only search. The Claude edge first
went on the Funnel's port 8443, which Claude refused ("Não houve resposta desta
URL"); it was moved to `/cofre` on port 443, with OAuth discovery mounted on the
same path, and the owner authorized the connector with its own password and
authenticator. A search through Claude returned only names and folders. A lock
requested by Claude shows as `claude` in the state and in the Node-RED notice.

Open: the script with an external test account requested by the Dot.
