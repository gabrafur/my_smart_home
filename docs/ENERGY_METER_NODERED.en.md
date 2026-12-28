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
| Voltage, current, power and power factor per phase | measured by the device and shown by the app; do not reach Home Assistant |

The integration reads phases from the `phase_a`, `phase_b` and `phase_c` fields.
The device created no entity from them, although the Tuya app shows the three
phases. Why the integration does not receive them is still open. Without voltage per phase there is no
way to announce a voltage variation or the loss of one phase.

## What the flow calculates

- **Average power**: counter difference between readings, over a stretch of up to
  one hour that ends at the last advance. It is not instantaneous power and has no value after a long gap.
- **Power channel**: `no_data` when power is 0 and the average reaches
  0.1 kW; below that, `unknown`.
- **Status**: `ok`, `late` (more than 45 min without an advance), `frozen` (more
  than 3 h without an advance, with numeric readings for all that time) or `offline`.
- **Discontinuity**: long gap, jump or lower counter. The energy of a gap is
  real, but its time is unknown. A large jump after
  weeks without updates is recorded this way; the raw history is not changed.

Every 5 minutes the flow requests the counter from the local Home Assistant API.
Power and frequency come from the cache. A disconnection or a gap over 7 minutes
between readings resets the timer. A reply more than 30 seconds after the
request or from a request made before the disconnection cannot open or close
an alert.

## Alerts

`frozen` opens a single alert to the owner and closes when the counter advances
again; a counter that goes back to zero or jumps does not close it. A restart or a
reconnection starts the 3 h again. Without an update for 30 min the sensors
become unavailable. A disconnected meter stays with `monitoramento_tuya`. A disconnection is
not treated as a power outage.

## Entities

`sensor.house_energy_meter_average_power`, `sensor.house_energy_meter_last_report`,
`sensor.house_energy_meter_status` (with details in attributes) and
`sensor.house_energy_meter_power_channel`. Consumption is shown in the native
Energy panel; readings, history and commands are at [`/house-energy`](DASHBOARDS.en.md#energy), not
on the System dashboard.

## Parameters and test

The limits are in group 0 of the flow; an invalid value keeps the last valid one.
Use injects T1 to T10 of group 4 in order: nothing is published or announced.
`npm --prefix nodered run flows:test-energy-meter` repeats the scenarios.
