# Checked car readings (Node-RED)

[Português](LEITURAS_CARRO_NODERED.md)

The `leituras_carro` flow checks every Bluelink report before any indicator
uses it. Odometer, fuel and provider range must make sense together. A reading
that contradicts the others is held, and the last coherent value stays
published.

Why: on 17/12/2026, with the car parked, Bluelink reported 0% fuel and 0 km of
range for about 15 minutes and then went back to 37%. The calculated range got
stuck at 0 km and the next refill forecast moved to the same day.

## What is checked

| Reading | Checked against | Held when |
| --- | --- | --- |
| Odometer | time since the last accepted value | it falls by more than 5 km, or rises faster than an average of 160 km/h |
| Fuel | distance driven since the last accepted change | it drops 10 points or more with less than 1.5 km per point (worse than 3 km/L on a 50 L tank) |
| Fuel (rise) | provider range | it rises 10 points or more and the km-per-point ratio changes by more than 1.6 times, or there is no range to check it against |
| Provider range | accepted fuel | it falls outside the physical band of 3 to 20 km/L, or the km-per-point ratio changes by more than 1.6 times |

Real use and a real refill pass at once: the car drove far enough, or the
range rose with the tank.

## Confirmation

A held value is accepted only when the same new value appears in 3 distinct
reports over at least 45 minutes. If the reading returns to normal before
that, the hold clears without changing anything. The `Aceitar leituras atuais`
(accept current readings) inject accepts what the car reports now at once.

A hold is not an error and sends no notification.

## Parameters

They live in group 0 of the flow, with limits. An invalid value is rejected
and the last valid one stays.

| Parameter | Default | Range |
| --- | --- | --- |
| `drop_points` | 10 | 5–50 |
| `min_km_per_point` | 1.5 | 0.5–5 |
| `max_speed_kmh` | 160 | 80–300 |
| `odometer_tolerance_km` | 5 | 0–50 |
| `min_km_per_liter` / `max_km_per_liter` | 3 / 20 | 1–10 / 10–40 |
| `ratio_tolerance` | 1.6 | 1.1–3 |
| `confirm_minutes` / `confirm_reports` | 45 / 3 | 15–240 / 2–10 |

## Entities and MCP

| Entity | Content |
| --- | --- |
| `sensor.vehicle_primary_fuel_level_checked` | checked fuel (%) |
| `sensor.vehicle_primary_driving_range_checked` | checked Bluelink range (km) |
| `sensor.vehicle_primary_odometer_checked` | checked odometer (km) |
| `sensor.vehicle_primary_reading_check` | `ok`, `holding` or `waiting`; attributes with raw values, holds, reasons and times |
| `sensor.vehicle_primary_reading_check_held` | fields held now, or `none` |

The nightly exposure review brings the new entities to the MCP (ChatGPT/Eva
and Claude). Each value has its own entity because the MCP does not read
sensor attributes.

## Who uses the checked readings

- The range card of the car dashboard (fuel, Bluelink range and odometer) and
  the fuel chart in the history, in pt and en.
- The range snapshot checks the fuel level, the provider time and, while SQL
  reports `insufficient`, the odometer. Right after a refill it estimates with
  the consumption of the previous tanks, which counts as 30 L. The distance and
  liters of the new tank weigh in from the first reading, with no minimum drop.
  It refuses a reading outside 3 to 20 km/L with a 5 L tolerance. If you change
  fuel, the estimate adapts gradually along the tank. Editing or reloading the
  sensor loses the learned consumption: it restarts from 7.5 km/L, and the
  record keeps the refill date until the next car reading.
- The `quilometragem_carro` flow: its live reading comes from the checked
  odometer.

What does not go through the gate applies the same rule to its own data:

- The SQL window of the calculated range discards gauge dips and spikes that no
  trip explains. When the newest reading drops without distance, the window is
  `unconfirmed` until the next one.
- The long-term odometer history used by the mileage counts the longest run of
  rows that only rises. A row outside it, or one rising faster than 160 km/h,
  is discarded.

## Restarts

The accepted state and the holds live in the persistent Node-RED context. A
restart checks the current report again at startup. TESTE uses separate memory
and never publishes to MQTT.

## Manual test

Use injects T1 to T9 of group 4 in order. The result shows in the dry-run
terminal:

1. T1 clears the synthetic state.
2. T2 stores the coherent base.
3. T3 simulates the 0% glitch: the value is held. T4 returns to normal.
4. T5 is real use and T6 is a real refill; both pass at once.
5. T7 to T9 simulate an odometer jump, confirmed after 60 minutes.

The automated test is `npm --prefix nodered run flows:test-vehicle-reading-check`.

## Files

- `nodered/tools/install-vehicle-reading-check-flow.mjs` generates the flow.
- `nodered/tools/functions/vehicle-reading-*.js` holds the functions.
- `nodered/tools/test-vehicle-reading-check-flow.mjs` holds the replay.
- `homeassistant/tools/vehicle_primary_bluelink_window.sql`,
  `vehicle_primary_range_snapshot.jinja` and `vehicle_primary_pbev_range.jinja`
  are the consumers in Home Assistant.

## Rollback

To return the dashboard to raw readings, point the card and the chart back to
the original entities. To return the snapshot and the PBEV reference, change
the fuel from `sensor.vehicle_primary_fuel_level_checked` back to
`sensor.vehicle_primary_fuel_level` in the template helpers. Then remove the
`leituras_carro` tab.
