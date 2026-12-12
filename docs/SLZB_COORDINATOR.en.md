# SMLIGHT SLZB-MRW10U coordinator

[Português (primary)](SLZB_COORDINATOR.md) · [English](SLZB_COORDINATOR.en.md)

The house's Zigbee coordinator is a SMLIGHT SLZB-MRW10U connected by network
cable. It has two radios: the CC2674P10 (Z-Stack) is the Zigbee coordinator
used by Zigbee2MQTT over a TCP socket; the EFR32ZG23 (Z-Wave) is not in use.
This document records how the device is configured, why, and what is still
proposed to improve coverage. Firmware updates and radio recovery are in
[ZIGBEE_COORDINATOR_RECOVERY.en.md](ZIGBEE_COORDINATOR_RECOVERY.en.md).

## Applied configuration (28/11/2026)

| Setting | Value | Reason |
| --- | --- | --- |
| Firmware channel (OTA → `fw_ch`) | **Release** | In "Release + Dev" the Home Assistant integration offered test builds as an available update. HA queries the channel chosen on the device. |
| Automatic radio update | Off | Updates are done by the protected maintenance (backup, Zigbee2MQTT stop, verified restore). |
| Time zone | `<-03>3` (Brasília) | It was on Eastern European time; night mode and the OTA check time use the device clock. |
| Statistics to the manufacturer | Off | There is no need for external telemetry. |
| Web panel login | On | Without a login, any device on the local network could change the configuration or flash firmware to the coordinator. |
| Zigbee socket IP list | Only the Raspberry Pi | Only the Pi's Zigbee2MQTT can open the coordinator socket. The web panel stays reachable on the local network, with login. |
| Fallback Wi-Fi password (Fallback AP) | On | If the network cable drops, the device opens its own Wi-Fi network; it used to be open. |
| Time servers | Kept | `pool.ntp.org` and `time.google.com`. |

None of these settings restarted the device or brought Zigbee2MQTT down.

### Where the credentials live

- The user, the panel password and the fallback Wi-Fi password live only on the
  host, in `.local-secrets/slzb-web-credentials.json` (mode 600, outside Git).
- The Home Assistant SMLIGHT integration keeps the same login (it was
  reauthenticated after enabling it).
- The firmware maintenance (`scripts/zigbee-firmware-maintenance.mjs`) runs the
  `pysmlight` SDK inside the HA container. When the device asks for a login, it
  uses the credential the SMLIGHT integration keeps for that address. The
  password lives in a single place and goes through neither arguments nor
  standard input. Without a valid credential, the query fails closed and no
  firmware is flashed.

To change the password: change it in the panel (Security), update the file in
`.local-secrets/` and reauthenticate the SMLIGHT integration in HA.

## Coverage diagnosis (28/11/2026)

Raw network map requested from Zigbee2MQTT (`bridge/request/networkmap`,
read-only):

- Network with 8 devices: 5 routers (mains-powered relays and bulbs) and 3
  battery devices.
- Channel **26**, transmit power **20 dBm** (the CC2674P10 maximum).
- The porch and garden routers show LQI 0–1 on the direct link with the
  coordinator; the gate relay sits between 60 and 100 and the car gate
  floodlight goes above 90. The farthest routers lean on the gate relay.
- Several Tuya TS0001 relays do not answer the routing table query ("Failed to
  execute routing table"). This is a known limitation of those firmwares, not a
  coordinator failure.
- The infrared controller sleeps and does not appear on any link in the map.

Node-RED already sweeps the routing tables every hour, keeps the path history
(`zigbee_paths_v1`) and uses those paths to reconfigure the routers when a
device drops, with a retry limit
(see [ZIGBEE_HEALTH_NOTIFICATIONS.en.md](ZIGBEE_HEALTH_NOTIFICATIONS.en.md)).

## Improvements made and decisions (28–29/11/2026)

### Channel: stays on 26

Before switching, the Wi-Fi scan made by the SLZB itself (the device's ESP32, at
the coordinator's location, without touching the Zigbee radio) found 7
networks, all on Wi-Fi channels 1, 2, 5 and 6. Nothing on channels 9 to 13.
Zigbee channel 26 (2480 MHz) is already in a clean band, so moving to 25 or 20
would not reduce interference. The possible gain (some chips limit power on
channel 26) is uncertain, and the risk is concrete: battery devices may need to
be paired again after a migration. Decision: **keep channel 26**. If Wi-Fi ever
shows up on channels 11–13 near the coordinator, redo the scan before deciding.

### Per-device coverage in Home Assistant

The `monitoramento_zigbee` paths flow already requests the network map every
hour. It now also publishes, through retained MQTT discovery:

- `sensor.zigbee_coverage_<device>`: the best LQI of that device (the strongest
  link with any neighbor, in any direction). With no link in the map (for
  example, without power or asleep) it stays `unknown`, never zero.
- `sensor.zigbee_coverage`: the worst of those values, with the attributes
  `weakest_device`, `devices_with_link`, `devices_without_link` and
  `scanned_at`.

A map without a usable link does not overwrite the last value. The canvas TESTE
ends in the dry-run. There is no alert for an LQI drop: the value oscillates
naturally and a real drop is already alerted by the availability monitor. The
sensors serve to compare before and after physical changes, such as the
proposal below.

First reading (29/11, 12:19 UTC): weakest point `refletores_jardim` (42),
`lampada_varanda` 51, IR controller 51, the others between 118 and 206.

### Login on the Zigbee2MQTT panel

The web panel (port 8080) requires the token configured in
`frontend.auth_token`. The token lives in
`.local-secrets/zigbee2mqtt-frontend-token.txt` (mode 600) and in the
Zigbee2MQTT configuration, which is not versioned. A connection without the
token is refused (code 4401). The copy of the previous configuration stayed in
`/var/lib/zigbee-coordinator-recovery/` (root only). The change restarted
Zigbee2MQTT once, under the daily maintenance lock; the network came back with
the same coordinator (`resumed`) and every powered device online.

### What stays physical

**One more router on the path to the porch and the garden.** A Zigbee plug
between the coordinator and those bulbs creates a better path than the current
links. Placing the SLZB higher and away from metal and the Wi-Fi router also
helps. The coverage sensors show whether the change worked.

## Power outage

What keeps the network without having to pair devices again:

- **Radio:** the CC2674P10 keeps network, keys and frame counter in the SLZB's
  internal memory, which is not lost without power.
- **Fixed identity:** channel, PAN ID, extended PAN ID and network key are in
  the Zigbee2MQTT configuration. It does not form a new network on its own; if
  the radio memory comes back empty, it restores from
  `coordinator_backup.json`.
- **Backups:** Zigbee2MQTT rewrites the coordinator backup every ~15 minutes;
  the recovery adapter keeps a validated copy (`last-good.json`) with every
  device; the `database.db` database is written atomically (temporary file and
  rename). The daily external backup takes everything off the Pi.
- **Power coming back:** routers keep the network data and rejoin on their own;
  battery devices associate again with a neighboring router. If the Pi comes up
  before the SLZB, the container has `restart: always` and the recovery adapter
  reconnects with limited retries.
- **Real evidence:** flashing the core firmware on 28/11 restarted the SLZB; the
  network came back confirmed, without pairing.

Limits: an outage can corrupt the Pi's SD card (the backups cover the restore,
but a UPS for the Pi, SLZB and router removes that risk) and some Tuya devices
go back to pairing mode after several drops in a row within a few seconds.

## Maintenance markers

The recovery adapter considers maintenance in progress when a daily or backup
lock is held, a firmware is being flashed, a radio restore is running or the
marker `.docker-auto-update.lock` exists. That marker only counts when it holds
the PID of a live process and is less than 6 hours old, the same rule the
updater itself uses. On 28/11 an empty file created by mistake (`flock -n`
creates the file) left maintenance marked as active for ~12 hours and blocked
the route sweeps and recovery. To check locks, use `ls`, `stat` or
`/proc/locks`, never `flock` on a file that may not exist.

## For Eva

The SLZB, Zigbee2MQTT and coverage entities are available to Eva through the
read-only tool `ha_states_read`, whose entity list is kept by the MCP exposure
policy.
