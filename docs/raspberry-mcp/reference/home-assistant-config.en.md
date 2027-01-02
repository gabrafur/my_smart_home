# Home Assistant service account

[Português](home-assistant-config.md)

`raspberry-ha-config` makes a short list of configuration changes through the
Home Assistant API, so that nobody needs an administrator session in the browser
or the "Actions" screen. It uses a service account, shared by Codex and
Claude Code. The source is in `scripts/raspberry-mcp/ha-config/`.

## Commands

All require root.

| Command | Effect | When |
| --- | --- | --- |
| `state sensor.NAME` | Reads one sensor | Diagnosis |
| `template 'TITLE'` | Shows the SHA-256 of a template helper's model | Before and after a change |
| `set-template 'TITLE' PREVIOUS_SHA FILE` | Replaces the model, only if the current one has the given hash | Only in an approved plan |
| `reload-resources` | Reloads the dashboard resources (cards) | Only in an approved plan |
| `reload-templates` | Reload **all** custom Jinja templates without restarting HA | Approved plan in `apply` or `rollback` only |
| `security-views STAGE ROUTE BEFORE AFTER` | Verify, insert or remove three fixed Security views | Matching administrative plan stage only |
| `camera-dashboard STAGE ROUTE SHA` | Verify, create or remove the two camera dashboards (`house-cameras-pt`, `house-cameras`); the content comes through standard input and may not contain a device command, except the confirmed garage button in the full-screen camera | Matching administrative plan stage only |
| `front-page STAGE CARD` | Verify or change the house's first page from the removed address `painel-casa` to `house-home-pt`, and verify the registered dashboards and the address of the `house-usage-cards.js` card that the screens ask for. Another page chosen by the owner is not replaced, and rollback does not restore the removed address | Matching administrative plan stage only |
| `enroll` | Exchanges the typed password for the stored access | Only the owner, in the terminal |

Any other method or path is refused before leaving the program: no command
operates a gate, a lock, a script, MQTT or an event.

The Security command accepts only the published JSON array for the three initial views of `painel-seguranca` or `seguranca-en` on stdin. It checks the full configuration hashes on the local Home Assistant WebSocket, preserves existing views and their visibility, and reads back after saving. Avoid concurrent edits. Verify the previous version in `precheck` and the new one in `check`. Revert dashboards before reverting this program.

## Rules for the agent

- `set-template` and `reload-resources` run only from the `apply`, `check` and
  `rollback` scripts of a plan approved in
  [administrative approval](admin-approval.en.md). Being able to run them as
  root is not an approval.
- State in the plan's `reason` which AI acted. The Home Assistant log shows only
  the service account.
- List in the plan which automations and dashboards use the sensor: a changed
  model can influence them.
- The `rollback` script must accept both models, the previous and the new one,
  because it can run after a partial change.
- Never use or suggest the "Actions" screen of Home Assistant, not even for a
  test. It acts on the house at once, without
  asking for confirmation.

## Access

Home Assistant only lets administrators edit helpers, so that account is an
administrator. Whoever obtains its credential controls Home Assistant. For that
reason it stays in `/etc/raspberry-ha-config/credential.json`, readable only by
root, and this program is its only user. Never print, copy or move the file.

When creating the account, the owner chooses administrator, local network only
and an exclusive password. Then, in their authenticated terminal, they run
`sudo /usr/local/sbin/raspberry-ha-config enroll`. The password is used once and
is not stored. An agent never asks for it and cannot enroll: without a terminal
the answer is `terminal_required`.

## When access stops working

The stored access can be ended in Home Assistant: when somebody removes the
session or the account, or after 90 days without use. Home Assistant then answers
`invalid_grant`, and the program shows only `refused: home_assistant_400`,
because the body of the answer could repeat what was sent.

The same code also appears when Home Assistant refuses an invalid model in
`set-template`. To tell them apart, run `state` on a known sensor:

- `state` also answers `home_assistant_400`: the access ended. A new enrollment
  is needed.
- `state` works: the access is fine. Review the model.
- `not_enrolled`: there is no stored credential.
- `home_assistant_unavailable`: Home Assistant did not answer. Do not enroll
  again because of this.

A new enrollment requires the owner in the terminal: confirm that the account
exists, remove the old credential and run `enroll` again. While the file exists,
the answer is `already_enrolled`. Do not retry in a loop and do not switch to
another account. Keep the plan ready and tell the owner what is missing.

## Revoking

Changing the password does not end the stored access. To end it, the owner
deletes the service account in Home Assistant, which cuts off both AIs, and
then `/etc/raspberry-ha-config` is removed. Removing only the program does not
revoke the account.
