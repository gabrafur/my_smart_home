# Car mileage

[Português (primary)](QUILOMETRAGEM_CARRO_NODERED.md) · [English](VEHICLE_MILEAGE_NODERED.en.md)

The `quilometragem_carro` Node-RED tab (`vehicle_mileage_tab`) calculates the
kilometres driven in the **current month**, the **previous month** (and the
same period of it) and the **year**. The **Mileage** section of the Car
dashboard overview (Portuguese and English) and MCP show the result. The
calculation uses the `sensor.garagem_vehicle_primary_odometer` odometer and
never asks the car for a refresh or sends a remote command.

## How the calculation works

- Kilometres in a period = odometer at the end − odometer at the start.
- Each month and the year start at midnight in Brasília (`America/Sao_Paulo`).
- The start reading of a period is the highest reading reported up to that
  instant, at most 26 h earlier. The flow takes it from two sources and keeps
  the higher one:
  - the Home Assistant Recorder long-term statistics
    (`recorder/statistics_during_period`, daily rows for the year and hourly
    rows for the previous month);
  - the flow's own record, which keeps the highest reading reported before
    each month change.
- Each reading carries the car's own report time
  (`sensor.vehicle_primary_last_updated_at`). A 23:55 reading that arrives
  after midnight still belongs to the month in which it was taken.
- The current month ends at the highest reading received. Drops of up to 5 km
  below it are ignored, because the Bluelink cloud sometimes returns an older
  sample (this happened on 22/10 and 08/12/2026, by about 1 km).
- The history is read at most once an hour, shortly after the Recorder compiles
  the previous hour. The calculation runs on each change of the odometer or of
  the car's report time, every 15 min and right after any restart.

### Same period of the previous month

The comparison uses the same time elapsed since the start of the previous
month. For example, on 17/12 at 18:00 it covers 01/11 00:00 to 17/11 18:00.
It is shown only when the previous month has a complete history. If the same
period of the previous month had 0 km, the difference is shown in kilometres
instead of a percentage.

### Partial or unavailable history

The flow never estimates or invents values. When the history does not reach
the start of a period:

- if it starts inside the period, kilometres count from the first recorded
  reading. The period is **partial** and shows that date;
- if it starts after the period, the value is **unavailable**.

On 17/12/2026 the statistics started on 19/07/2026. The year 2026 is shown as
partial, counted from 20/07/2026 (the end of the first day with history).
November and December have a complete history.

If the owner has an older odometer reading, fill in `year_baseline_date`
(YYYY-MM-DD, Brasília time) and `year_baseline_km` in the **Aplicar
parâmetros** inject of the tab's group 0. The year then counts from that
reading and the dashboard shows "reading provided on …". Without these fields
nothing changes.

## Checked readings

The live reading comes from `sensor.vehicle_primary_odometer_checked`, from the
[`leituras_carro`](VEHICLE_READINGS_NODERED.en.md) flow, which holds an odometer
that jumps or goes back without explanation. The long-term history stays on the
raw sensor, but each row is checked against the others: the longest run of rows
that only rises counts, and a row outside it, or one rising faster than
160 km/h, is discarded. In the real history up to 18/12/2026, only the 1 km
drops of 22/10 and 08/12 were left out.

## What counts as an error

Only these conditions open an alert:

| Reason (`reason`) | When | Confirmation |
| --- | --- | --- |
| `odometer_decreased` | the reported odometer stays more than 5 km below the highest reading | 30 min in a row |
| `odometer_stale` | the car has not sent a valid odometer reading for 24 h | immediate after 24 h |
| `statistics_unavailable` | reading the history from Home Assistant fails or gets no answer | 60 min in a row |
| `calculation_inconsistent` | a period start reading is above the current odometer | 60 min in a row |

A parked car is not an error. The car keeps reporting its reading time while
parked (the longest gap seen in November and December was 3.6 h, overnight).
That is why the delay counts the reported time, not a change of the odometer.
Zero kilometres in the month, partial history and a single failed history
read do not alert either. While reading fails, a history younger than 3 h
stays in use.

The limits are visible parameters in group 0 (hours, km and minutes, with
bounds). A value outside the bounds is rejected and the last valid value stays.

## Notifications

A confirmed error goes to the global monitor as a `domain_alert` with the
`owner` audience. It sends a push to `resident_primary` and creates a
persistent Home Assistant notification, in Portuguese and English, titled
`Carro: …` with a `What to do:` part. Each reason has its own incident
(`vehicle_mileage_<reason>`) and notifies once. When the error ends, the
persistent notification is removed without a push. There is no informational
notice.

History read failures do not also raise a generic node alert: both `ha-api`
nodes are declared in `msg._observer_owned`, and the tab owns that notice.

## Entities in Home Assistant and MCP

The flow publishes through MQTT discovery, with a retained state and
availability on `nodered/status`, under the **Quilometragem do carro** device:

| Entity | State |
| --- | --- |
| `sensor.vehicle_primary_mileage_month` | km in the current month |
| `sensor.vehicle_primary_mileage_previous_month` | km in the previous month |
| `sensor.vehicle_primary_mileage_same_period` | km in the same period of the previous month |
| `sensor.vehicle_primary_mileage_month_change` | change of the month, in % |
| `sensor.vehicle_primary_mileage_year` | km in the year |
| `sensor.vehicle_primary_mileage_data_start` | start of the history used |
| `sensor.vehicle_primary_mileage_status` | `ok`, `partial`, `waiting` or `error` |
| `sensor.vehicle_primary_mileage_reason` | reason for the state |

The status sensor carries every field as attributes (coverage, start dates,
comparison in km and the time of the last reading). The dashboard only formats
these fields. The classification comes ready from Node-RED.

In MCP, the nightly exposure review publishes these entities in
`ha_states_read` for Eva (ChatGPT) and for Claude, under the default expose
rule ([entity exposure](EXPOSICAO_ENTIDADES_EVA.en.md)). Each value has its
own entity because the review does not pass sensor attributes on.

## Restarts and late readings

- The flow state (highest reading, month-change records, incident and history
  health) lives in persistent memory. The history cache lives only in memory
  and is read again after a restart.
- After a Node-RED or Home Assistant restart, the initial state trigger
  recalculates at once.
- A history read with no answer for 5 min counts as a failure.
- Unavailable or invalid readings change neither the calculation nor the time
  of the last reading.

## Manual test

Group 4 of the tab has the `T1` to `T11` injects, with a synthetic clock and
history (40 km/day since 10/06/2026). Follow the order in the comment. The
publication becomes a simulated record (`simulated: true`,
`dispatched: false`), and alerts reach the global monitor in TESTE mode,
which ends them in its dry-run. No real MQTT, service or notification is used.

The automated regression is `nodered/tools/test-vehicle-mileage-flow.mjs`. The
dashboard has `homeassistant/tests/test_vehicle_primary_mileage_dashboard.py`.

## Files

- Generator: `nodered/tools/install-vehicle-mileage-flow.mjs`
  (`npm --prefix nodered run flows:update-vehicle-mileage`).
- Functions: `nodered/tools/functions/vehicle-mileage-*.js`.
- Dashboards: `homeassistant/dashboards/vehicle_primary.yaml` and the generated
  copy `homeassistant/dashboards/en/vehicle_primary.yaml`
  (`node scripts/dashboard-i18n.mjs`).

To roll back, remove the tab and the `vehicle_mileage_*` nodes, the dashboard
section and the retained `homeassistant/sensor/vehicle_primary_mileage_*/config`
configurations (empty retained publish).
