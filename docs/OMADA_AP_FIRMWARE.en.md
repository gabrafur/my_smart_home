# Omada EAP650 access point firmware

[Português (primary)](OMADA_AP_FIRMWARE.md) · [English](OMADA_AP_FIRMWARE.en.md)

The Node-RED `atualizacoes_diarias` tab checks once a day which versions TP-Link publishes for the
EAP650 and publishes the installed version, the available versions and the date of the check in
`sensor.ap_eap650_firmware`. No dashboard has a card for it. It is read-only: nothing talks to the APs or the controller, and there is no install path.

## Installed version: no reading

On 2026-12-26 no source in the house reports the installed version. Home Assistant does not have the
Omada integration, the [router](raspberry-mcp/reference/router.en.md) only sees the APs' cable, and
they are managed in the Omada app. The hardware generation (V1, V2 or V3) is not read either.

So the state is always `sem leitura` (no reading). The flow does not compare versions and never says
the APs are up to date. To find out now, open the Omada app, check the AP's version and hardware and
compare them with the row for the same generation in the entity attributes. Installation also happens there,
by the owner's decision.

## Available version

Source: `https://support.omadanetworks.com/us/product/eap650/v1/`, `/v2/` and `/v3/`. Each generation
has its own firmware. The flow reads the release note titles, such as
`EAP650(US)_V3_1.5.6 Build 20260629`, and keeps the newest one of the generation. Beta titles and
those of another model or region are ignored. The Brazilian page lists no EAP650 firmware, so the
check uses the US region: confirm the region on the AP label before installing.

- Schedule: 06:40, 180 s after Node-RED starts and the "Consultar versões agora" button on the canvas.
- Failed check: the last value stays, with its own date, until the first check that finds it older than 46 h (up to 72 h in total). Then it becomes no reading. Without a new publication for 25 h the sensor becomes unavailable.
- Final address or product other than the requested one: no reading.
- Date shown: the oldest among the versions on display.
- Page format change: no reading, without a phone notification.

The result is published through MQTT Discovery as `sensor.ap_eap650_firmware`. The `consulta`
attribute is `completa` (complete), `parcial` (partial) or `falhou` (failed).

## Before connecting a source for the installed version

The official Home Assistant TP-Link Omada integration needs an Omada controller and an account on it.
It creates `update.*` entities, and the daily routine installs by itself the physical firmware found
in that inventory. Exclude the APs from that automatic installation before enabling the integration.

## Tests

On the canvas: `RESET`, `TESTE A1` (three versions) and `TESTE A2` (site down). Both follow the same
path and stop at the dry-run. Automated regression:
`npm --prefix nodered run flows:test-omada-ap-firmware`.
