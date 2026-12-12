# Logical roles instead of personal identifiers

[Português (primary)](host-identity-roles.md) · [English](host-identity-roles.en.md)

Tracked executable sources do not name people, accounts or personal machines.
Two logical roles replace those values:

| Role | What it represents | Where the real value comes from |
| --- | --- | --- |
| `host_operator` | Unprivileged Linux account that runs Codex and owns the checkout and the control socket | The process's own `HOME`, `RASPBERRY_HOST_OPERATOR`/`SUDO_USER` in Root operators, or the uid pinned in the sealed enrollment |
| `workstation_primary` | The owner's main PC | Broker Root policy (`script.pc_desligar`) and the private SSH alias `workstation-primary` |

`make privacy-check` rejects, through the `retired-personal-identifier` rule, the
retired personal identifier in any tracked file. The rule publishes only the
length and the SHA-256 of the word, not the value.

## Where each value is resolved

| Component | Before | Now | Existing/new override |
| --- | --- | --- | --- |
| `scripts/codex-remote-{activity,recovery,health-publisher}.mjs` | fixed path in the home | `os.homedir()` of the cron user; refuses root without an override (`codex_operator_paths_unresolved`) | `CODEX_REMOTE_CONTROL_SOCKET`, `CODEX_REMOTE_CODEX_BIN` (unchanged) |
| `scripts/storage-maintenance.sh` | fixed home | the caller's `HOME`; as root, the home of the checkout owner; empty fails in `user-home` | `STORAGE_MAINTENANCE_USER_HOME` (unchanged) |
| `scripts/validate-on-pc.sh` | personal SSH host | alias `workstation-primary` | `VALIDATION_PC` (unchanged) |
| `codex-account-status` (broker and unit) | fixed socket and `User=`/`Group=` | the unit is a template rendered at install; the broker uses the `HOME` systemd sets for `User=` | `CODEX_APP_SERVER_CONTROL_SOCKET` (new) |
| `codex-peer-reenroll` | fixed socket and `package.json` | home of the `executable_uid` of the sealed Root enrollment; `ConditionPathExists` rendered | — |
| `ha-lights` | action target with a personal name | `workstation_primary`, with an optional private legacy alias | file `HA_LIGHTS_LEGACY_ACTION_ALIASES_FILE` |
| `probe-diagnostics-sandbox.py` | fixed `User=` | `RASPBERRY_HOST_OPERATOR` or `SUDO_USER` | — |
| `runtime-source/` (audited snapshots) | real home | marker `/home/<HOST_OPERATOR>` or fixture `/home/fixture`, recorded in `SOURCE-MAP.json` | not installable |

`scripts/raspberry-mcp/host_operator.py` resolves the account (explicit,
`RASPBERRY_HOST_OPERATOR`, then `SUDO_USER`; never root, never a fixed default)
and renders `@HOST_OPERATOR_USER@`, `@HOST_OPERATOR_GROUP@` and
`@HOST_OPERATOR_HOME@`, refusing an unknown or leftover placeholder.

## Deployed contract that changes

Units and broker policy are installed on the Raspberry from these sources; the
scripts run straight from the checkout (`codex-remote-*`,
`storage-maintenance.sh`, `validate-on-pc.sh`) change with `git pull`, without
reinstallation. For them, the result is only the same as before when they run as
`host_operator` (which is how the crons installed by
`install-codex-remote-recovery-bridge.sh` and
`install-storage-maintenance-cron.sh` run). If any job runs as root, set the
overrides before updating.

The `pc_<name>` action no longer exists in the tracked policy and route. If
Eva's instruction or another private prompt still quotes the old name, keep a
temporary alias (below) until that prompt is updated. The connector lists the
tools through `tools/list`, so a prompt that does not quote the target needs no
alias.

## Redeploy on the Raspberry (no service restart)

Prerequisites: an updated checkout in `/mnt/data/docker`, earlier evidence
captured and no MCP operation in progress. Every step runs as Root through the
reviewed operator `scripts/raspberry-mcp/host-identity/migrate.py`, with sources
pinned by SHA-256 and compare-and-swap against the exact bytes published before
(any other installed byte is refused with `installed_bytes_unexpected`).

1. Optional legacy alias, private and outside Git (only if a prompt depends on
   the old name). The file must belong to root and not be writable by group or
   others:

   ```bash
   sudo install -m 0600 -o root -g root /dev/null /etc/raspberry-ha-lights-aliases.json
   ```

   Content: `{"<old_target>": "workstation_primary"}` (up to 4 aliases, only for
   registered actions).

2. Read-only plan:

   ```bash
   sudo env HA_LIGHTS_LEGACY_ACTION_ALIASES_FILE=/etc/raspberry-ha-lights-aliases.json python3 -I -B /mnt/data/docker/scripts/raspberry-mcp/host-identity/migrate.py prepare
   ```

   Running `sudo` from the `host_operator` account, `SUDO_USER` identifies the
   account; from another session, add `RASPBERRY_HOST_OPERATOR=<account>` after
   `env`. Without an alias, leave out `HA_LIGHTS_LEGACY_ACTION_ALIASES_FILE`.
   Each file shows as `legacy`, `current` or `absent` (a not-yet-installed
   `codex-peer-reenroll` is ignored, never created).

3. Apply: the same command with `apply`. It keeps the previous images in
   `/var/lib/raspberry-mcp-host-identity/`, writes the rendered files and runs
   only `systemctl daemon-reload` (reloads unit files; restarts no service). The
   lights broker reads the policy per connection; `codex-account-status` and the
   re-enroll also run per connection/timer.

4. Verify: `verify` checks the installed bytes and asks the broker for
   `ha_actions_read`, requiring `workstation_primary` to be registered.

5. The new route applies on the frontend's next connection. Restarting
   `raspberry-mcp-tunnel.service` to force this, and refreshing the tool list in
   the connector, **requires the owner's explicit approval**; the operator does
   not do it. With an alias, old connections keep working because the installed
   policy accepts both names.

6. When the prompts use only `workstation_primary`, empty the alias file (`{}`)
   or remove the variable and run `apply` again; the operator accepts the
   previous rendering recorded in `applied-aliases.json`.

Applied on 05/12/2026 without an alias (no flow or repository source used the
old name): the six files became `current` and the broker registered
`workstation_primary`. Units whose rendering is identical to the previous bytes
(same account) count as `current`; before this fix `verify` classified them as
`legacy`.

`rollback` restores the kept previous images and runs `daemon-reload`. The
broker's limits ledger is indexed by target; the rename resets the minimum
30 s spacing only for the PC action.

## Tests

`host-identity/test_migrate.py` (resolution, rendering, aliases, pins),
`ha-lights/lights-route.test.mjs` (a rendered alias never reaches the broker),
`codex-peer-reenroll/test_reenroll.py` (home from the enrollment uid),
`codex-account-status/account-route.test.mjs`, `codex-remote-activity.test.mjs`,
`storage-maintenance.test.mjs` and `privacy-check.test.mjs`.

## Limitation

Earlier Git history still contains the identifier; cleaning the history needs a
separate, reviewed procedure with a coordinated rewrite.
