# MQTT access rotation

[Português (primary)](MQTT_CREDENTIAL_ROTATION.md) · [English](MQTT_CREDENTIAL_ROTATION.en.md)

`scripts/rotate-mqtt-password.mjs` replaces the MQTT user and password and the
Zigbee2MQTT panel token. The new access coexists with the old one until the end, so
each stage can be undone. The script never prints passwords or passes them as
arguments.

This is an access change in the home. It requires a plan, independent review and
the authenticated owner decision described in `AGENTS.md`. Do not run it with an open Node-RED
operation or between 01:00 and 06:00.

## Who uses the access

| Program | Location | What the stage does |
| --- | --- | --- |
| Home Assistant | MQTT integration | reconfigures through the API; it tests the access before saving and does not restart |
| Zigbee2MQTT | `zigbee2mqtt/configuration.yaml` | replaces user, password and panel token; restarts once, and once more at the end |
| Node-RED | `nodered/flows_cred.json` | replaces only the broker credential; restarts once; `flows.json` does not change |
| Health publishers and vault bridge | read the Node-RED credential | nothing; the bridge returns by itself in about 15 s |
| Zigbee recovery and firmware | read the Zigbee2MQTT configuration | nothing |
| MQTT probe | its own user | stays as is |

## Stages

Run as root from the repository root. Replace `current` and `new` with the user
names; the new one uses lowercase letters, digits and `_`.

```bash
node scripts/rotate-mqtt-password.mjs check current new
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs prepare current new
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs apply home-assistant
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs apply zigbee2mqtt
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs apply node-red
node scripts/rotate-mqtt-password.mjs status
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs finish
```

1. `check` only reads. It stops if the programs use different users or passwords or
   if the panel token file is missing.
2. `prepare` keeps copies in `.local-secrets/mqtt-rotation/` and creates the new
   access with the same permissions as the old one.
3. `apply` ends only when the program reconnects to MQTT with the new user. A stage
   that failed appears under `unfinished` in `status` and can be repeated. Check the
   program before continuing; for Zigbee2MQTT, see whether the devices respond.
4. `status` shows sessions still open with the old access, including those started
   before the rotation, and connections made with it since the last stage.
5. `finish` waits three minutes after the last stage and checks the real access of the
   three programs. For Home Assistant, it opens the reconfiguration form and cancels it.
   It removes the old access only if no session uses it, and proves the broker refuses it.
   Last, it restarts Zigbee2MQTT once more. Mosquitto stops delivering the retained
   messages of a removed user, including the device announcements. Without this step,
   the next Home Assistant restart leaves those devices unavailable. Zigbee2MQTT
   publishes again the ones it does not find; battery sensors only show a state at
   their next event. `rollback` does the same when it removes the new access.

Sessions come from the Mosquitto log since the broker started. The log keeps up to
30 MB. If its beginning is gone, `finish` refuses with `broker_log_incomplete` instead of
assuming nobody uses the access. If a forgotten program used the old access, fix it. In
both cases, check again after the next normal Mosquitto restart, which the daily backup
already performs and which restarts this count.

The maintenance lock, held by every command that changes something, keeps the backup,
updates and Zigbee recovery from acting midway. If `flock` exits without a message, the
lock is busy: wait for maintenance to end.

## If it is interrupted

Ctrl-C or a dropped SSH session only takes effect with the service back. After a power
cut, a service may stay stopped: repeat the same `apply` or `finish`, or use `rollback`; all start
the services and wait for them before continuing. If `finish` still refuses, repeat it after 10 seconds. If `prepare` stops midway, use
`rollback`; if it answers `rotation_not_prepared`, nothing changed and `prepare` can
simply be repeated.

## Going back

```bash
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs rollback
```

`rollback` works at any point, even after `finish`, and can be repeated if it stops
midway. It brings the old access back,
restores each program in reverse order and removes the new one. If exposure prompted
the rotation, this reactivates the exposed access, so rotate again afterwards.

After the observation period, delete `.local-secrets/mqtt-rotation/` and the old
user's password file with authorization. Earlier backups hold the old access, which
no longer works. After restoring one of them, rotate again.

## Zigbee network key

The script does not change `network_key`. A new key creates another network and
requires pairing every device again. Someone holding the key still needs a radio near
the home. Handle that change separately, with someone at home and time to pair again.

## Verification

```bash
node --test scripts/rotate-mqtt-password.test.mjs
```
