# Household router

[Português (principal)](router.md) · [English](router.en.md)

Eva (through MCP), Home Assistant and Node-RED read and act on the main router (TP-Link
Archer C6 v4) through one Root broker. The router admin password stays inside it.
Callers get sanitized views: no MAC, IP or Wi-Fi key.

The separate access point is not covered, because it is managed by the Omada app and has no API. Its Wi-Fi
clients show up on the router as **wired**, because the router only sees the AP's cable.

## Why a broker instead of "SSH"

The Archer C6 has no SSH, CLI, SNMP or official API, only the web UI. Firmware 1.14.30
speaks the "MER" protocol (`/?code=…&asyn=…`, AES body after an RSA exchange) over HTTPS
with legacy TLS renegotiation and a SHA-1 handshake. The broker uses the C80/C24 client of
`tplinkrouterc6u` 5.40.0 (same protocol family, reviewed code, hashes pinned in
`requirements.lock`). A TLS adapter scoped to the router URL lives in `mer.py`.

A generic UI passthrough would hand out the whole configuration, including the Wi-Fi password.
The broker offers closed reads and six actions instead. The sixth, `set_guest`, only serves the house ([Guest network](#guest-network)).

## Architecture

- The `raspberry-router` system user owns `/var/lib/raspberry-router` (0700). It holds the
  snapshot, the client registry (with MACs, needed to block and unblock), the action
  ledger and the pseudonym key.
- Network egress is limited to the gateway (`IPAddressAllow`, rendered by the installer).
  The repository does not store the router IP.
- The router accepts one admin session at a time. Every broker session takes one lock,
  and reads reuse a snapshot of up to 60 s. If you are logged into the web UI and the
  login fails, a read returns the last snapshot with `source: stale_cache` and
  `available: false`.
- A 5-minute timer writes `/config/.router-status/snapshot.json` for the Home Assistant
  sensors. Home Assistant scripts drop requests in `/config/.router-requests/`, and a path
  unit runs them with the same broker.

## Reading: `router_read`

| `view` | Content |
| --- | --- |
| `summary` (default) | WAN link (PPPoE, uptime, counters), radios, ports, client counts, weakest client, access-control mode |
| `clients` | paginated list (`page_size` up to 50) with `band`, `status` and `search` filters |
| `client` | one client and its online/offline events over 7 days |
| `radios`, `ports` | channel configured vs in use, width, mode and power; link, speed and duplex |
| `log` | router log with IP/MAC masked; times relative to the router boot |
| `actions` | recent actions and remaining budgets |

Every reply carries `collection.source`, `observed_at`, `age_seconds`, `available` and
`collection_error`. `signal` is the router's raw average at collection time: higher is
stronger, the unit is undocumented (not dBm; 21-63 observed), and it has no measurement timestamp of
its own. Connected time comes in minutes from the router and is converted to seconds.

`ports_coverage` describes the physical port data. If the table reports all ports down
while the WAN is connected, the broker publishes `link: null` for those ports with the
reason `router_port_table_conflicts_with_wan`. If only the WAN row conflicts, the other
port readings are preserved. Home Assistant shows an unknown count when a reported port's
link state is indeterminate.

Each client has a stable pseudonymous `client_id` and a `status`:
- `new`: first seen less than 24 h ago. `new_reason` is `first_time_seen`, or
  `random_address_new_identity` with `identity_uncertain: true`.
- `returning`: a known client that came back after dropping.
- `known`: a known client.

Each client also carries drops in 24 h and 7 days. History starts at installation.

**Presence:** by the owner's decision (2026-11-29), Eva sees every client by name,
phones included, so she can tell who is home and since when. See
[Entity exposure](../../EXPOSICAO_ENTIDADES_EVA.en.md).

## Actions: `router_action`

Two phases. `prepare` returns an `action_id`, the impact in plain words and a 10-minute
expiry. `apply` runs it only after the owner confirms.

| Action | Read-back | Budget (24 h / spacing) |
| --- | --- | --- |
| `reboot` | `sent`; becomes `confirmed` when the WAN uptime restarts | 2 / 1 h |
| `reconnect_wan` | `linkDown`, then `linkUp` (always attempted); confirmed when connected with uptime < 120 s | 4 / 10 min |
| `set_channel` (`band`, `channel` 0 = auto, `width`) | channel must be in the router's own list; config and channel in use are read back | 6 / 5 min |
| `block_client` / `unblock_client` (`client_id`) | access-control blacklist checked | 20 / 10 s |

- Each action is recorded before it is sent, sent once and read back, with no automatic retry.
- Budgets are shared by all origins.
- The Raspberry itself and the names in `protected_names` cannot be blocked.
- Blocking requires access control in blacklist mode. The broker never changes that mode.

## Home Assistant and Node-RED

Package `homeassistant/packages/roteador.yaml`:
- `sensor.roteador_*`: internet, both channels, connected clients, ports with link, last
  action and budgets.
- `script.roteador_*`: reboot, reconnect, change channel, block, unblock.

Node-RED calls those scripts with `origem: nodered`.

The status snapshot becomes unavailable after 15 minutes without collection.
WAN status requires an explicit reading from the firmware. A missing or
indeterminate value leaves the sensor unavailable. If Home Assistant reads
an observation that is still valid again, `observed_at` retains the original
sample time. The collector uses that time to establish freshness even when
`written_at` advances. Resumed collection alone does not confirm WAN reconnection.

## Guest network

The service is installed since 1 January 2027. The dashboard, the scripts and the Node-RED flow are not yet. Turning the network on was never tested on the real router. The owner asked for a button, the list of
who is connected and a network without a password, because it is temporary.

- The panel calls `script.rede_convidados` with 3, 6 or 12 hours, or 0 to turn off. The Node-RED tab `rede_convidados` keeps the hour to
  turn off, also across a restart, and calls `script.roteador_rede_convidados`.
- The broker writes only the on/off field (`bEnable`) of the 2.4 and 5 GHz networks and reads it back, one try per band. If the reading does not
  show both on, it tries to close both and tells the state of each. A closing without proof is tried again on every collection, every 5 min,
  before any other reading.
- The requests of the panel are written one at a time and served in the order they arrived. An older on never overtakes an off.
- Turning on requires the hour to turn off, at most 12 hours ahead plus 10 minutes of slack; without it the broker refuses. Turning on is limited to 40 requests in 24 h,
  20 s apart. Turning off has no limit.
- The broker keeps that hour. When it is 15 minutes past and the network does not read off on both bands, the next collection (every 5 min) turns it off. This only
  covers Node-RED or Home Assistant being down; day to day Node-RED turns it off.
- Node-RED repeats only the off command: every 5 min and, after four tries, every hour. Without confirmation in 15 min it notifies the phone once.
- `sensor.guest_network` is `on`, `on_no_end`, `off`, `turning_on`, `turning_off`, `stuck_on` or `no_reading`, with the hour to turn off and the
  count. `on_no_end` is a network turned on outside the panel. The flow does not turn it off by itself.
- The device list is in `sensor.roteador_rede_de_convidados`. It changes every 5 min, with the router collection.
- Eva and Duet read the state, the hour and the count, and the devices through `router_read`. They do not turn it on: `router_action` refuses
  `set_guest` and the control service denies both scripts.

**Before the first use**, the owner sets once, in the router app or page and on both bands: the network name, security without a password, and the
options for guests to see each other and to access the local network, both **off**. The broker neither reads nor changes those fields. Check
the isolation with a phone on the guest network: Home Assistant, the router and the cameras must not open.

A network without a password accepts anyone in range and does not encrypt the Wi-Fi. That is why it always has an hour to end.

**Omada access points.** They are left out, because the app offers the house no command. The panel keeps a reserved place for when there is a
controller. Before enabling the integration, follow the [firmware precaution](../../OMADA_AP_FIRMWARE.en.md#before-connecting-a-source-for-the-installed-version).
The guest network on them needs the same isolation and the same hour to end.

## Install and test

Root operator `scripts/raspberry-mcp/router/install.py`
(`prepare`/`apply`/`verify`/`upgrade`/`rollback`, one invocation per verb):
- `upgrade` replaces installed files only when their bytes match a known earlier release.
- It builds the venv only from local wheels whose hashes match.
- It renders the gateway into the policy and the units.
- It wraps the MCP route by compare-and-swap, with no restart.
- `enabled: false` in the installed policy stops actions and keeps reads. `revoked: true`
  stops reads too.

Tests:
- `router/test_broker.py`: fake router in the real reply format.
- `router/router-route.test.mjs`
- `homeassistant/tests/test_router_tools.py`

The real router session is validated only on the Pi (`install.py verify`).
