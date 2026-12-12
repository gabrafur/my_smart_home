# Bluetooth and Matter in Home Assistant

[Português (primary)](BLUETOOTH_MATTER.md) · [English](BLUETOOTH_MATTER.en.md)

## Host requirements (Raspberry Pi / DietPi)

The onboard Bluetooth adapter (Broadcom BCM4345C0/BCM43438-BT) needs BlueZ
running on the host and the firmware loaded before the Home Assistant container
can use it through D-Bus (`/run/dbus`, already mounted in the container).

Required packages:

```bash
sudo apt-get install -y bluez pi-bluetooth firmware-brcm80211
```

After installing `firmware-brcm80211` for the first time, the kernel has already
probed `hci0` without the firmware file (it keeps the placeholder MAC
`AA:AA:AA:AA:AA:AA`). To force a reload without restarting the Raspberry:

```bash
echo serial0-0 | sudo tee /sys/bus/serial/drivers/hci_uart_bcm/unbind
sleep 1
echo serial0-0 | sudo tee /sys/bus/serial/drivers/hci_uart_bcm/bind
```

Check that it got the real MAC (no longer `AA:AA:AA:AA:AA:AA`):

```bash
hciconfig -a
```

## Requirements in docker-compose.yml

- `homeassistant`: needs `cap_add: [NET_ADMIN, NET_RAW]` and the mount
  `/run/dbus:/run/dbus:ro`. If the container existed before these lines were
  added to the compose file, it keeps running with the old permissions until it
  is recreated — `docker compose up -d homeassistant` (`restart` is not enough).
- `matter_server`: runs in `network_mode: host` with `/run/dbus` mounted. It is
  created automatically as a dependency when Home Assistant is started through
  Compose, but `depends_on` does not wait for the server to be ready.

The current container uses Python Matter Server 8.1 for compatibility with the
existing fabric. That upstream is in maintenance mode and its successor is based
on matter.js. Standalone use is not the path officially supported by Home
Assistant; do not migrate or delete `matter-server/` without a backup and a
test. See [`CONTAINERS.en.md`](CONTAINERS.en.md).

## Finishing the setup inside Home Assistant

The local Bluetooth adapter does not show up as "discovered" in the UI on its
own — it only gets a config entry when the configuration flow of the `bluetooth`
domain is started (automatically at boot, if everything is right, or manually).
If the old Bluetooth entry was left "ignored" with the placeholder MAC, it must
be removed (Settings > Devices & services > Ignored) before the new one appears.

Through the API (with a Long-Lived Access Token, kept in
`.local-secrets/ha-long-lived-token.txt`, never committed):

```bash
TOKEN=$(cat .local-secrets/ha-long-lived-token.txt)

# Bluetooth
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"handler":"bluetooth"}' \
  http://localhost:8123/api/config/config_entries/flow
# take the flow_id from the answer and confirm:
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{}' \
  http://localhost:8123/api/config/config_entries/flow/<flow_id>

# Matter (points to matter_server, which runs on the host network on port 5580)
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"handler":"matter"}' \
  http://localhost:8123/api/config/config_entries/flow
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"url":"ws://localhost:5580/ws"}' \
  http://localhost:8123/api/config/config_entries/flow/<flow_id>
```

After that, Matter/BLE devices that were stuck in "discovered" finish the setup
normally through the UI.
