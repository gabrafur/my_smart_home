# Energy meter (Node-RED)

[Português](MEDIDOR_ENERGIA_NODERED.md)

The `medidor_energia` flow checks the main house meter (KWS-306WF T1, Wi-Fi,
Tuya integration) and publishes only what it really reports.

## What the meter provides

Checked on 2026-12-26 in the Home Assistant database:

| Data | State |
| --- | --- |
| Accumulated energy | arrives every 15 minutes |
| Frequency | arrives rarely, in whole hertz |
| Total power | always 0; recorded only when Home Assistant restarted or the meter reconnected |
| Voltage, current, power and power factor per phase | do not arrive; there is no entity |

The integration reads phases from the `phase_a`, `phase_b` and `phase_c` fields.
The device created no entity from them. Without voltage per phase there is no
way to announce a voltage variation or the loss of one phase.

## What the flow calculates

- **Average power**: counter difference over the last hour. It is not
  instantaneous power and has no value after a long gap.
- **Power channel**: `no_data` when power is 0 and the counter advances.
- **Status**: `ok`, `late` (more than 45 min without an advance), `frozen` (more
  than 3 h without an advance, with the meter connected) or `offline`.
- **Discontinuity**: long gap, jump or lower counter. The energy of a gap is
  real, but its time is unknown. A large jump after
  weeks without updates is recorded this way; the raw history is not changed.

## Alerts

`frozen` opens a single alert to the owner and closes when the counter advances
again. A disconnected meter stays with `monitoramento_tuya`. A disconnection is
not treated as a power outage.

## Entities

`sensor.house_energy_meter_average_power`, `sensor.house_energy_meter_last_report`,
`sensor.house_energy_meter_status` (with details in attributes) and
`sensor.house_energy_meter_power_channel`. The panel is in System → Network and backups,
Energy meter section, which opens the native Energy panel.

## Parameters and test

The limits are in group 0 of the flow; an invalid value keeps the last valid one.
Use injects T1 to T8 of group 4 in order: nothing is published or announced.
`npm --prefix nodered run flows:test-energy-meter` repeats the scenarios.
