# vehicle_primary integration (kia_uvo / Hyundai Bluelink Brazil)

[Português (primary)](VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md) · [English](VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.en.md)

## Overview

`custom_components/kia_uvo` is a local fork of the HACS integration. It connects to
Hyundai Bluelink Brazil through `hyundai_kia_connect_api` (`HyundaiBlueLinkApiBR`)
to expose the location, status (engine, doors, fuel, and so on), and controls of
`vehicle_primary` as Home Assistant entities. The
[Node-RED lighting and security guide](ILUMINACAO_SEGURANCA_NODERED.en.md)
also documents how the arrival and security flow uses `vehicle_primary_*` entities.

## Current state (2026-08-31)

- The component is synchronized with upstream `kia_uvo` **3.11.0** and
  `hyundai_kia_connect_api` **4.27.2**. Promotion preserves the local changes,
  validates an initial read, and observes the next scheduled cache query before
  accepting the runtime. It leaves the polling schedule intact.
- The 4.26.x library added native support for the Brazilian `vehicle_primary`.
  It uses `/ccs2/carstatus/latest`, the CCS2 parser, and a real wake through
  `/ccs2/carstatus`. It rejects unchanged snapshots and interprets the `Date`
  field as UTC. The local monkey patches that duplicated these features were removed.
- Version 1.0.20 of the Brazilian Android app changed its `ccsp-application-id`
  and stopped using the library's fixed `deviceId`. On 2026-08-18 the backend
  invalidated that identifier. All calls returned `resCode 4002` and all
  entities became unavailable. The local compatibility layer now reproduces
  the app's minimal registration at `/spa/notifications/register`, accepts
  only a server-issued `deviceId`, saves it in the token, and retries the
  request that received 4002 once. Other 400 errors trigger neither operation.
- The remaining local extensions cover this installation's needs: today's and
  yesterday's trips, a conservative consumption estimate, odometer-driven
  tripinfo refresh, tolerance for anomalous `DTE.Unit` values, and the legacy
  fuel range alias. A narrow `Location.TimeStamp` fix also remains. API 4.26.5
  still labels this UTC clock as regional time, shifting only the location
  entity by +3 h. The reserved `OffPeakTime: {Mode: 1}` stub on combustion
  models is ignored to prevent bogus 00:00 EV schedules and warnings on each poll.
- Node-RED alone schedules real wakes. With the Brazilian backend, `kia_uvo`
  queries the server cache every 15 minutes to renew the token and keep the
  entities published. `_async_update_data` has stopped calling
  `check_and_force_update_vehicles`, including at the legacy 1440-minute
  interval. The old force-refresh options remain accepted for config entry
  compatibility. `sensor.vehicle_primary_last_scanned_at` records the last
  cache query and can advance even if the semantic snapshot stays the same.
  `sensor.vehicle_primary_last_updated_at` remains the evidence that the car
  produced new data.
- The result of `public_bindings.call` confirms service acceptance only. A wake
  succeeds when `sensor.vehicle_primary_last_updated_at` advances. Until then,
  the attempt stays pending and the bypass continues to guard against a
  communication failure.
- Node-RED sends `sensor.vehicle_primary_location_since_nodered` the time when
  the car entered its current location. The `contexto_vehicle_primary` flow
  alone holds the geographic distance and configurable threshold, so the
  dashboard can consume the result directly. The same flow publishes
  `device_tracker.vehicle_primary_location_nodered` for the map and dashboard.
  `device_tracker.vehicle_primary` feeds only the normalizer, with string
  coordinates to avoid a duplicate marker.
- The configurable groups on Node-RED's `contexto_vehicle_primary` tab control
  the schedule. By default, the interval is **5 minutes** when a resident is
  `near_home`, **15 minutes** when a resident is `not_home`, and **30 minutes**
  during healthy operation when both residents are `home`. The same numeric
  blocks hold the default pause hours (0h–6h). Double-click to edit them, then
  select Deploy. The schedule uses the same best-location selection as the map.
  An old or conflicting secondary source remains diagnostic and cannot shorten
  the interval to 15 minutes on its own. When the best location is stale,
  Node-RED recovers the phones separately and keeps the healthy vehicle wake
  schedule. While someone is `near_home`, the approach interval takes priority
  even with pending data. Outside that state, recovery uses the configured
  away interval, including at home while the wake window is active, to avoid
  extending a confirmed outage. When both residents are home, automatic wakes
  pause during the configured nighttime window. The Python coordinator holds
  a process lock and coalesces concurrent requests. Scheduled, manual, recovery,
  arrival, and movement wakes share the same persistent state and a final guard
  before the public binding. The `Atualizar agora` (Update now) button bypasses
  the cooldown and nighttime window. It still respects an in-flight request.
  After any wake, the next automatic deadline is anchored to the dispatch time
  and uses the current presence policy.
- The Brazilian backend can publish the snapshot more than two minutes after
  accepting a wake. If the library's fixed 25-second wait expires, the
  coordinator schedules six bounded `/latest` reads over the next 150 seconds.
  Those follow-up reads and the continuous 15-minute polling query only the
  cache. The follow-up reads stop as soon as the vehicle's semantic timestamp
  proves that data arrived after the request.
- The client also checks the wake endpoint's response envelope for functional
  acceptance. An HTTP 200 counts as `CRETA_WAKE_ACCEPTED` only with
  `retCode=S` and `resCode=0000`. Functional rejections now fail immediately and
  identify the `/ccs2/carstatus` endpoint, so they are distinguishable from a
  vehicle that still has not responded after 25 seconds.
- If a request stays pending, Node-RED can first call `kia_uvo.update`, which
  reads only the cache, wait 15 s for republication, and take another snapshot.
  New semantic telemetry updates the observed data. An identical cache leaves
  the known state valid and raises no failure. This probe leaves
  `last_request_at` and `attempts` unchanged. In tests it also goes through the
  dry-run terminal.
- If the backend returns `RateLimitingError`, the coordinator suspends polls,
  wakes, and delayed cache reads with progressive backoff of 15 min, 30 min,
  1 h, 2 h, 4 h, and 6 h. The state is shared across instances recreated by
  Home Assistant's setup retry. Each new coordinator honors the current
  deadline. A successful read resets the counter. The error triggers neither
  a second fallback read nor a traceback every minute.
- An HTTP 403 from the Brazilian backend follows the same backoff for wakes,
  cache reads, and trip history. The upstream Brazilian client swallows
  `/tripinfo` errors. The local layer makes them observable before the
  coordinator republishes the entities. This prevents a provider rejection
  from counting as success or causing a loop of calls from republished entities.
  If the 403 response body specifically identifies `resCode=4002`, the adapter
  registers the `deviceId` once and retries the original call before applying
  backoff.
- API 4.27.2 moved refresh token exchange to a generic implementation that
  expects attributes absent from the Brazilian client. It also prefixes
  `Bearer` where the Brazilian backend expects the raw token. The local
  compatibility layer provides the Brazilian endpoints and keeps the token in
  the required format. If refresh returns `5091`, it propagates the rate limit
  without immediately trying a full login. This prevents multiple authentication
  calls during one coordinator attempt.
- The backend may also invalidate the access token before the local
  `valid_until`. When an authenticated call receives an explicit expired-token
  `401`, the adapter renews the session and retries only the rejected HTTP
  request, once. Expiration between the preventive check and the wake therefore
  produces no false alert or full-cycle retry. An accepted wake is never sent
  again.
- Trip history loads when the integration starts, when the odometer advances,
  and when `vehicle_primary` arrives. The dashboard shows trips after a restart
  without requiring a manual button press.
- An `unknown` 12 V battery reading can be correct. When `SensorReliability=1`,
  the library deliberately discards the raw value and the dashboard says it is
  waiting for a reliable reading.

### Data flow and contracts

```text
Bluelink BR -> hyundai_kia_connect_api 4.27.2 -> coordinator kia_uvo
             -> entidades Home Assistant -> contexto_vehicle_primary (Node-RED)
             -> security.vehicle_primary-context.v1 -> chegada/iluminacao
```

`contexto_vehicle_primary` responds to zone changes and cumulative GPS movement
of at least 250 m, after subtracting the reported accuracy. Coordinates stay in
persistent context and never enter the logs. Movement requests an update.
Physical actions require additional evidence, so lighting still depends on fresh
engine data and context.

Before authenticated reads, the client uses the current Brazilian app's
application identifier. If the backend specifically returns `4002`, a lock
serializes device registration to prevent duplicates across concurrent calls.
The retry applies the new identifier to the headers and the command payload.
The Home Assistant loop saves the updated token. This recovery leaves the
car asleep and preserves the normal polling frequency.

The refresh records the state of `sensor.vehicle_primary_last_updated_at` as
its baseline. This is the semantic clock returned by Bluelink itself. Only an
advance of that clock confirms the wake. HTTP 200/202, a successful cache read,
and the end of backoff are intermediate states that leave failures and bypass
in place. A change to `last_updated` on a Home Assistant entity can also come
from a reload or republication of the same cache, so it cannot confirm a wake.
Real request failures keep a 15-minute backoff outside the nighttime pause.
Healthy operation keeps the 30-minute cycle when both residents are home. When
both are home, every automatic wake pauses from 00:00 to 05:59. A later passive
update may confirm the pending attempt and update the parking state. The counter
saturates to prevent bursts and loops. Only an explicit manual button press can
override a deadline or window. A request sets `next_allowed_at` from the dispatch
time plus the selected interval. New evidence can confirm success later while
leaving that deadline intact.
Vehicle arrivals use `location_observed_at` as their time identity, independent
of the republished entity's `last_updated`. Within ten minutes, a given arrival
stage can produce at most one wake and one trip refresh. A real transition from
`approach` to `home` is a new stage.
`request_in_flight`, its lease, and `next_allowed_at` survive a restart. The
Node-RED catch node classifies unexpected errors, releases the logical lock, and
preserves the deadline. When the Brazilian backend accepts a wake but the vehicle
publishes no changed telemetry, the expected result is to preserve the cache,
leave the attempt pending, and activate the safe fallback. Real API errors,
including transient authentication unavailability, also keep backoff and send a
deduplicated alert to `resident_primary`. Brazilian polling reevaluates
authentication within 60 seconds and keeps the config entry loaded. This lets it
recover later without a burst of requests. Post-wake checks renew authentication
before each cache read and stop if authentication fails. Reloading the config
entry cancels pending post-wake and history checks to stop the old instance from
making further queries.
Operational events use `VEHICLE_PRIMARY_LOCATION_CHANGED`,
`VEHICLE_PRIMARY_MOVEMENT_DETECTED`, `VEHICLE_PRIMARY_REFRESH_REQUESTED`,
`VEHICLE_PRIMARY_REFRESH_RETRY`, `VEHICLE_PRIMARY_NEW_DATA_RECEIVED`,
`VEHICLE_PRIMARY_TRIP_UPDATED`, and `VEHICLE_PRIMARY_API_ERROR`. They never
include coordinates or credentials.

The same persistent state, `security_vehicle_primary_refresh_v1`, now feeds
`contexto_vehicle_primary.refresh` and the MQTT sensor
`sensor.vehicle_primary_refresh_coordinator`. It publishes `state`, `reason`,
`attempt`, `last_request_at`, `last_success_at`, `next_retry_at`, and
`cooldown_until`, along with `request_in_flight`, `in_flight_until`,
`service_accepted_at`, `last_success_reason`, `lighting_ready_after_wake`,
`last_evidence_domains`, `last_failure_class`, `engine_communication_failed`,
`failure_endpoint`, and `failure_stage`. The 5 s MQTT ticker only calculates the
time remaining from these deadlines. It handles neither scheduling nor a separate
timer.
When a real call reports that `kia_uvo.update` does not exist because the config
entry failed to load, the failure is published as `integration_unavailable`.
Incomplete readiness or stale entities alone provide insufficient evidence of an
integration outage. In that state, the dashboard gives precedence to the outage
over an old wake confirmation and displays the time remaining until the next
automatic attempt. A wake with new semantic telemetry is shown as confirmed even
when engine state stays the same. The age of the specific engine event is
informational and leaves `ON`/`OFF` valid. Only a real communication or
revalidation failure marks the engine as unreliable and offers
`switch.garagem_vehicle_primary_bypass_do_motor_para_iluminacao_de_chegada`.
This switch affects arrival lighting only during the failure and always respects
a known `OFF`. The persistent Node-RED coordinator synchronizes with the
provider deadline, including on startup, to prevent automatic calls before it
expires. While the failure is active, the flow switches on the engine bypass
automatically. Recovery turns it off only if the flow turned it on. A preexisting
or later manual `ON` is preserved. On first detection of each incident, the
coordinator sends a deduplicated push to `resident_primary` and creates a
persistent Home Assistant notification. The message identifies the endpoint and
flow stage that failed. A real change in failure class or endpoint sends a new
notice. Identical repeats are deduplicated. After semantic success, the flow
clears the old details and dismisses the corresponding persistent notification.
Subsequent attempts honor the 15-minute backoff. Once the service returns, the
next cache read follows the normal cycle.
Brazilian backoff also publishes `kia_uvo_api_retry` with the UTC deadline
calculated by the integration. The timestamp sensor
`sensor.vehicle_primary_api_retry_at` restores the deadline even when the config
entry fails to finish loading. Node-RED consumes the initial state too and avoids
calling the missing service during backoff. The card therefore shows the API's
retry time independently of the Node-RED timer. A confirmed read clears the
deadline and the card returns to normal refresh messages.
The consecutive backoff level and deadline also live in Home Assistant's private
`Store`. After a restart the coordinator reconstructs the monotonic clock from
the UTC deadline and preserves the current level. The card directly uses the
sensor's `rate_limited` status and describes the deadline as the time at which a
new attempt becomes eligible. The config entry scheduler may still send the call
a few minutes later. Persistence starts at the first rate limit recorded by this
version. Earlier in-memory cycles cannot be reconstructed safely.
`input_button.vehicle_primary_force_refresh_now` enters the normal snapshot
cycle with `reason=manual_force`. It bypasses `next_allowed_at`, including during
cooldown or backoff, and sends a new wake. An in-flight attempt still blocks it.
In that one blocked case, Home Assistant immediately creates a persistent
notification explaining that it sent no new query. Dispatching the manual wake
restarts the automatic schedule at 5, 15, or 30 minutes according to current
presence.

Initial integration loading proceeds without waiting for `/tripinfo`. That
optional endpoint can respond very slowly on the Brazilian backend. Blocking on
it would prevent status entity creation and leave the dashboard showing old
restored state. At startup the coordinator records the baseline odometer and
loads today's and yesterday's trips in the background with a 120-second timeout,
a retry after 60 seconds, and per-vehicle deduplication. Odometer movement
schedules another load. A safety reconciliation runs every six hours even if
Home Assistant saw no movement. The dedicated trip button is still available for
an explicit refresh.

The `button.vehicle_primary_force_refresh` binding is an internal action target
with `expose_state: false`. It stays hidden next to the visible
`input_button.vehicle_primary_force_refresh_now` control. The
`button.garagem_vehicle_primary_refresh_trip_info` alias remains synthetic state
for reads. Neither ID accepts `button.press` directly. Node-RED calls the
allowlisted `vehicle_primary.force_refresh` and `vehicle_primary.refresh_trip_info`
actions via `public_bindings.call`, which resolves the private entities internally.
Redundant `homeassistant.update_entity` calls against synthetic aliases were
removed. Updates arrive via source entity events after the blocking service
completes.

The `sensor.vehicle_primary_refresh_coordinator` diagnostic is a native public
MQTT entity with no intermediate `public_bindings` alias. This prevents ID
conflicts and suffixes caused by initialization order. Discovery publishes a
tombstone for the temporary source topic used during migration. The dashboard
shows refresh backoff and the independent lights and horn command on separate
cards.

Arrival returns to the same coordinator through `link out`/`link in` and no longer
calls `vehicle_primary.force_refresh` directly. Final dispatch separates
production and `test_mode`. During a manual test, force refresh and tripinfo reach
the dry-run terminal with `simulated: true`, `dispatched: false`, and
`external_call_sent: false`. They never reach the binding or the Bluelink API.

The dated sections below preserve the investigation history. References to
`_force_ccs2_status_endpoint()` or `_install_br_wake_force_refresh()` describe
earlier solutions that were superseded by the upstream support described above.

## Why the history of `binary_sensor.vehicle_primary_engine` differs from the Bluelink app

**2026-07-10.** The user reported that engine history differed from actual car
use, while the Bluelink app showed it correctly. The investigation found the
following.

- `binary_sensor.vehicle_primary_engine` reads the status endpoint's `engine`
  field (`/status/latest` or `/ccs2/carstatus/latest`) on each coordinator poll.
- Historically, with `options: {}` in the config entry, the coordinator would
  automatically force a live read **once a day**
  (`DEFAULT_FORCE_REFRESH_INTERVAL = 1440` min). At other times it read
  Hyundai's server cache (`update_all_vehicles_with_cached_state`). Extra live
  reads came from `button.vehicle_primary_force_refresh` (`nodered/flows.json`,
  `contexto_vehicle_primary` flow, `vehicle_primary_force_refresh` node). The
  shared policy in `contexto_chegadas` requested periodic refresh every 15 min
  when someone was away or `near_home` and every 30 min when both residents
  were home, with a 00:00–06:00 pause in the latter case. See the refresh
  section of the [Node-RED lighting and security guide](ILUMINACAO_SEGURANCA_NODERED.en.md).
- A live check found that a manual `button.press` on
  `button.vehicle_primary_force_refresh` appeared to fetch fresh data, as the
  timestamp `sensor.vehicle_primary_last_updated_at` advanced correctly. The
  `engine` field also parsed correctly. `sensor.vehicle_primary_data` exposed
  the raw payload, and `"engine": false` matched the car's state at the time.
- The mechanism therefore appeared to work, but sampled engine state only at
  the rare moments when Node-RED forced a refresh. The
  `device_tracker.vehicle_primary_location` history for 2026-07-09 showed two
  complete trips (10:14–14:19 and 22:35–23:14). During both,
  `binary_sensor.vehicle_primary_engine` **never** recorded `on`. The Hyundai
  BR API also accepts `/location/park` only with the car stopped. It returns
  400 while moving. See
  `hyundai_kia_connect_api.HyundaiBlueLinkApiBR._get_vehicle_location`. That
  suggested reliable live status on this backend came from parking events
  rather than updates throughout the trip. Sparse samples (every few minutes,
  only while away) could miss every window in which the engine was running.

**The initial diagnosis was a sampling limitation**, possibly in the Hyundai BR
backend itself. More frequent polling would only partially mitigate it and
would raise the risk of rate limiting and 12 V battery drain, as documented in
the [Node-RED lighting and security guide](ILUMINACAO_SEGURANCA_NODERED.en.md).
Parsing and deployment appeared sound.

> **Correction (2026-08-07). The earlier conclusion was wrong.**
> `button.vehicle_primary_force_refresh` had **never forced a refresh**. The
> Brazilian implementation only reread the cached snapshot. The engine sensor
> was missing fresh data. See [History of force refresh failing to wake the car](#history-of-force-refresh-failing-to-wake-the-car-2026-08-07)
> below.
>
> The 2026-07-10 observation that a manual press fetched fresh data probably
> caught a coincidence. The backend had new data for another reason, such as
> a parking event or the phone app being opened, and the timestamp advanced
> independently of our forced refresh.

## History of force refresh failing to wake the car (2026-08-07)

**Symptom.** The user started the car and reported that
`binary_sensor.vehicle_primary_engine` stayed unchanged in both Home Assistant
and the Bluelink app.

**Diagnosis measured live with the engine running**

- Each `button.press` reached the API successfully. Updating to 3.9.0 had
  stopped the `br-ccapi` 500 errors. `sensor.vehicle_primary_last_scanned_at`
  advanced on each cycle, confirming that Home Assistant got a response.
- `sensor.vehicle_primary_last_updated_at`, the timestamp **from the vehicle**,
  stayed at 16:11:03 through four minutes of confirmed engine operation.
- **The call took 160 ms.** This was decisive. A real poll wakes the car over
  its cellular network and takes 10–30 s. A 160 ms read can only be cache.
- The user pressed refresh in the Bluelink app. `last_updated_at` jumped to
  16:17:08 and the next cycle read `engine=on`, the sensor's first transition
  in five days.

**Root cause.** `HyundaiBlueLinkApiBR.force_refresh_vehicle_state` has the
docstring "wakes up the vehicle". It only sent `GET /ccs2/carstatus/latest`
(the cached snapshot) with a `REFRESH: true` header that the Brazilian backend
ignored.

**The EU implementation already documented the protocol.**
`KiaUvoApiEU._force_refresh_vehicle_state_ccs2` gives the correct sequence for
CCS2 vehicles. `GET /ccs2/carstatus` (without `/latest`) wakes the vehicle and
returns an asynchronous command envelope. After the car reports, `/latest`
returns the fresh state. The Brazilian class had never received this method.

**Fix.** `_install_br_wake_force_refresh()` in
`custom_components/kia_uvo/coordinator.py` ports the sequence. It follows the
instance-level monkey-patch pattern that `_force_ccs2_status_endpoint` already
used. The repository tracks the custom component. A patch to `site-packages`
would be lost on the next image update.

A live check immediately after application confirmed the behavior.

```text
16:24:38  wake -> {"retCode":"S","resCode":"0000","msgId":"7c30a9c0-..."}
16:24:44  o CARRO reportou (6 s depois do wake)
16:25:03  HA leu /latest e aplicou; last_updated_at 16:17:08 -> 16:24:44
```

The call took 25 s, up from 160 ms. The `retCode: S` envelope confirms that the
backend accepted the wake command.

**Maintenance details**

- The wrapper **always** starts from `type(api)._get_vehicle_state`, the class
  function. `_async_update_data` reinstalls it on every cycle. Wrapping the
  attribute already installed on the instance would add another `sleep(25)`
  on every cycle.
- **Node-RED schedules automatic wakes using presence.** Waking the car draws
  from the 12 V battery and counts against rate limits. The interval is 5 min
  when someone is `near_home`, 15 min when someone is away, and 30 min when
  both are home. It pauses between 00:00 and 05:59 if both stay home.
  `Atualizar agora` (Update now) deliberately issues a wake during cooldown
  or the nighttime pause. The coordinator lock still rejects concurrent
  requests. Each accepted manual wake restarts the deadline using current
  presence.
- The `sleep(25)` value comes from upstream EU measurements. A possible
  refinement is `check_action_status(vehicle_id, msgId, ...)`, already used by
  this coordinator for remote commands. It would wait for completion instead
  of using a fixed value. The fixed wait worked and matched upstream, so it
  was retained.
- A wake can be accepted without fresh data. The attempt at 16:23:24 was
  accepted, but `last_updated_at` did not advance. The 16:24:38 attempt advanced
  it. The Brazilian API accepts `/location/park` only when the car is stopped
  (400 while moving), suggesting the backend is still limited while driving.
- HTTP 200/202 confirms request transport only. The attempt waits for the
  semantic `last_updated_at` to advance. If the client times out waiting for
  new data, Home Assistant preserves the cache, schedules bounded checks, and
  returns a controlled failure to Node-RED. This activates the safe bypass
  immediately. Only new telemetry clears the failure and removes the bypass.

## Remote start requires a LOCKED car (2026-08-07)

When testing the complete on/off cycle through `switch.vehicle_primary_climate`,
remote start failed silently. The call returned HTTP 200, the switch did not
latch, and the user confirmed that nothing happened at the vehicle.

**On the Brazilian backend, `retCode: "S"` means the command is queued.** The
request and immediate response looked correct.

```text
Start climate request:  {'action': 'start', 'options': {...,'igniOnDuration': 10},
                         'hvacType': 1, 'tempCode': '15H', 'unit': 'C'}
Start climate response: {'retCode': 'S', 'resCode': '0000', 'msgId': 'c35a0850-...'}
```

The actual outcome appears later in `check_action_status`, which returns
command history containing a `result` and a Portuguese message.

```text
'action': 'bluelink://control/engine/start', 'result': 'fail',
'record': '[Falha] Falha na partida remota do motor. Verifique o status do seu
           veiculo. (por exemplo, Marcha na posicao P, Porta / Porta-Mala /
           Capo trancado e fechado, Ignicao desligada, etc.)'
```

**Cause.** The car was `unlocked`. After locking it with `lock.lock` on
`lock.vehicle_primary_door_lock`, remote start worked on the first retry. The
user confirmed it at the vehicle.

**Remote start prerequisites.** Set the gear to P, turn the ignition off, and
keep the doors, trunk, and hood **locked and closed**.

**Debugging remote commands.** Verify the result beyond the immediate
`retCode`. Enable debug logging (`logger.set_level` for
`custom_components.kia_uvo` and `hyundai_kia_connect_api`) and read
`Action status response`. The `record` field says exactly which prerequisite
failed, in Portuguese. Without this evidence the only symptom is HTTP 200 with
no effect at the car.

**The full cycle was validated live and provided final evidence for the wake fix.**

```text
17:04:57  partida enviada (carro travado)
17:05:04  HA le engine=on, climate=on   (last_updated_at 17:05:04)
17:05:44  parada enviada
17:05:51  HA le engine=off, climate=off (last_updated_at 17:05:51)
```

`binary_sensor.vehicle_primary_engine` had recorded **zero transitions in five
days**. It now recorded the whole on-to-off cycle without anyone opening the
Bluelink app. The sensor had been working all along and needed fresh data.

Remote commands (`start_climate`/`stop_climate`) trigger an integration refresh
through `async_await_action_and_refresh`. Fresh data in this test came from that
path. The wake was in cooldown (409 s of 900 s) and fell back to cache as
designed.

## Fix for the trip history sensor (`sensor.garagem_vehicle_primary_day_trip_info`)

A separate path uses the **same trip history source as the Bluelink app**,
independently of the status polls that were used to reconstruct when the engine
was running. The library already implemented `/spa/vehicles/{id}/tripinfo`
through `HyundaiBlueLinkApiBR.update_day_trip_info` and
`VehicleManager.update_day_trip_info`. No entity exposed it before this change.

The following additions went into `custom_components/kia_uvo/`.

- `coordinator.py` adds `async_refresh_day_trip_info(vehicle_id)` to fetch
  tripinfo for the current day (`YYYYMMDD` in local time) and update
  `vehicle.day_trip_info`.
- `button.py` adds `button.garagem_vehicle_primary_refresh_trip_info` (key
  `refresh_trip_info`) to trigger this refresh.
- `sensor.py` adds `DayTripInfoEntity` as
  `sensor.garagem_vehicle_primary_day_trip_info`. Its state is today's trip
  count. Attributes hold the trip list (`start_time`, `drive_time_min`,
  `idle_time_min`, `distance`, `avg_speed`, `max_speed`) and the day's summary.
  In this implementation it stays `unknown` until the button has been pressed
  at least once.

**Naming.** The `vehicle_primary` device has `area_id: garagem`. New entities
inherit the area prefix in their entity IDs (`garagem_vehicle_primary_...`).
Older entities, including `vehicle_primary_force_refresh`, predate the area or
its current behavior. The different prefixes were deliberately preserved to
avoid editing the live entity registry. Use the actual entity IDs
(`garagem_vehicle_primary_*`) in new automations that refer to the trip info
button or sensor.

### When history updates

`/tripinfo` is a separate API call from normal status and location. Calling it
on the location refresh schedule would unnecessarily multiply Hyundai API
requests. Trip data changes at the end of a trip, so polling throughout the trip
adds no value. The integration queries today and yesterday in the background on
startup, after the odometer advances, and at most every six hours for
reconciliation. In addition, `nodered/flows.json` (`vehicle_primary_arrival_actions`
→ `vehicle_primary_trip_refresh`) automatically presses the button when the
vehicle arrives home, when a completed trip should naturally appear at the
endpoint. Every route preserves deduplication and keeps status entities
available while it runs.

### Live test (2026-07-10)

After a manual press of `button.garagem_vehicle_primary_refresh_trip_info`,
`sensor.garagem_vehicle_primary_day_trip_info` correctly showed the morning
trip. It began at `07:40:40`, covered 16 km, and had an average speed of 26 km/h
and a maximum of 88 km/h. `binary_sensor.vehicle_primary_engine` had never
captured that trip.

## Maintenance

When changing arrival behavior in `contexto_vehicle_primary`, keep publishing
`arrival_source_type: vehicle_primary`, `arrival_stage`,
`arrival_direction: returning`, `external_cycle_confirmed: true`, and `event_at`
in `security.arrival.v1`. `vehicle_primary_arrival_actions` depends on them.

Since the recovery phase, arrival and trip info refresh share persistent
10-minute deduplication. The trip lifecycle (`trip_active`, `trip_started_at`)
and last confirmed `vehicle_primary_in_use` survive restarts. The current
entities still take precedence. Engine and lock age are recorded after five
minutes, and location expires after 30 minutes. Known engine state remains valid
with age alone. `off` ends the lifecycle and `on` keeps it active. Age can still
request a wake. A fresh away location revalidates persisted state only while the
engine state is unknown. With insufficient evidence the contract publishes
`in_use: null` as pending.

The recovery parser rejects unexpected types (for example, `in_use: "false"`),
old versions, confirmations more than 60 s in the future, and confirmations
without a timestamp. Confirmation expires after 24 h without revalidation.
Clearing it publishes pending context without triggering physical actions.

Bluelink refresh persists `attempts`, `next_allowed_at`, and `last_success_at`.
Failures keep a 15-minute automatic backoff in any presence state outside the
nighttime pause. The healthy cycle uses 30 minutes when both residents are home.
In that case all automatic wakes pause from 00:00 to 05:59. A successful attempt
clears the counter and returns to normal cooldown. A manual press can override
both the deadline and pause, while continuing to respect in-flight requests.
The five-minute engine and lock TTL still blocks physical effects. It cannot
bypass the minimum interval or create cache calls that would count as fresh
failures. This prevents a request storm after restart and keeps an outage from
recording a false trip. Cooldown starts at dispatch and includes the time the
service takes to respond. Later telemetry confirmation preserves the deadline.

## A fork update removed the trip log sensor and it was ported back (2026-07-19)

An upstream update applied in the HACS style overwrote the local fork without a
prior commit. It brought valet mode buttons, tire pressure sensors, `drive_mode`,
and an EV/PHEV battery `device_class` fix. `hyundai_kia_connect_api` went from
4.23.1 to 4.25.2 and `manifest.json` from 3.6.0 to 3.8.0. The update silently
removed everything from the trip history fix above:
`coordinator.async_refresh_day_trip_info`, the
`button.garagem_vehicle_primary_refresh_trip_info` button, and `DayTripInfoEntity`
(`sensor.garagem_vehicle_primary_day_trip_info`).

**The changes were ported back the same day** because `nodered/flows.json`
(`vehicle_primary_trip_refresh`) still depends on that entity.
`VehicleManager.update_day_trip_info` and `Vehicle.day_trip_info` retained their
signatures in the newer library, as confirmed with `inspect.signature` inside
the container. The port copied the existing code from commit `fcefeec` onto the
new base without changing the logic. It also added the `day_trip_info` sensor
and `refresh_trip_info` button keys to `strings.json` and `translations/en.json`,
English only as in the original commit. After restart, both entities returned to
the registry with `restored: true` and their correct `friendly_name`. They stayed
`unavailable` until Hyundai's API responded again, as expected. See the endpoint
fix below.

**Lesson.** This is a local fork edited directly on the host, outside HACS
management. An updater, possibly HACS inside the container or a manual process,
can still overwrite it with upstream without going through Git. The follow-up
at the time was to investigate what applied the update to prevent another silent
loss. Periodically checking `git status` in the directory was the interim
measure.

## Fix for full `UpdateFailed` tracebacks in the log (2026-07-19)

Setup failed with `Config Not Ready: Error communicating with API: Traceback
(most recent call last): ...`. The config entry error included a complete
traceback after an HTTP 503 from the Hyundai BR API (`br-ccapi.hyundai.com.br`).
The initial diagnosis was a temporary provider outage beyond local control.

The fallback in `coordinator.py::_async_update_data` (when both force refresh
and `update_all_vehicles_with_cached_state` fail) placed `traceback.format_exc()`
inside `UpdateFailed(...)`, making the log hard to read. It omitted
`retry_after`, so the config entry used Home Assistant's longer default backoff
and could not retry quickly. The fix followed the existing token refresh
pattern (see `fcefeec`): a short message with `retry_after=60` and the full
traceback only at `_LOGGER.debug`. A live check after the fix showed that the
config entry `reason` became `Config Not Ready: Error communicating with API,
will retry in 60s: 503 Server Error: ...` in place of the full traceback.

**Correction.** The initial diagnosis above was wrong. The 503 came from
calling the wrong endpoint while Hyundai's service was available. The next
section describes that investigation.

## Root fix for the obsolete `/status/latest` endpoint on this vehicle (2026-07-19)

**Symptom.** Starting on 2026-07-14, every call to
`/spa/vehicles/{id}/status/latest`, used by both cached polls and force refresh,
returned 503 with the body
`{"resCode":"5031","resMsg":"Unavailable remote control - Service
Temporary Unavailable"}`. `get_vehicles()` (`/spa/vehicles` without an ID) and
`/location/park` still worked normally. The failure was consistent and specific
to the status endpoint. `docker logs` confirmed the last successful status read
on 2026-07-11 at 13:15 and continuous failures starting on 2026-07-14 at 04:01.
There were over 900 occurrences from 07-14 to 07-19.

**Root cause.** `HyundaiBlueLinkApiBR._get_vehicle_state` chooses between two
endpoints using the `ccuCCS2ProtocolSupport` flag that Hyundai returns in the
`/spa/vehicles` list.

```python
if not vehicle.ccu_ccs2_protocol_support:
    url = url + "/status/latest"          # flag == 0
else:
    url = url + "/ccs2/carstatus/latest"   # flag == 1
```

The flag always returned `0` for this `vehicle_primary`. A direct, read-only
GET with the saved token showed that `/ccs2/carstatus/latest` returned **200
with fresh data** for the same vehicle while `/status/latest` returned 503.
Hyundai appears to have moved this vehicle's backend, or its batch or TCU
version, to CCS2 around July 14 while still publishing the old flag. The
official app apparently works independently of the flag or uses CCS2 by
default. The library's existing username, password, and shared `device_id`
continued to work for login, vehicle listing, and control. The problem was
specific to the chosen status endpoint, with no sign of anti-abuse blocking or
session, token, or `device_id` failures.

**Fix.** `coordinator.py::_force_ccs2_status_endpoint` ran on every
`_async_update_data` and applied the following changes.

1. It set `vehicle.ccu_ccs2_protocol_support = True` to bypass the inaccurate
   Hyundai flag and always use `/ccs2/carstatus/latest`.
2. CCS2 returns a completely different nested schema. It uses
   `resMsg.state.Vehicle.Cabin.Door.Row1.Driver.Open`, for example, where the
   flat response used `resMsg.doorOpen.frontLeft`. Changing the URL alone left
   the Brazilian `_update_vehicle_properties` parser silently reading defaults
   from every `.get()`. `ApiImplType1` already had a mature, complete CCS2
   parser for regions with native CCS2, including EU and AU. Its comments cite
   GitHub issues #1538, #1786, #1783, #1232, #1652, #1205, #1187, and #1771.
   The fix used `types.MethodType` to replace the bound
   `api._update_vehicle_properties` method dynamically with a wrapper. It
   selects `resMsg["state"]["Vehicle"]` and delegates to the existing CCS2
   parser. `KiaUvoApiEU.py` confirmed that the EU library passes that level to
   `_update_vehicle_properties_ccs2`. The parser's only dependency on `self`
   is `self.data_timezone`, which the Brazilian class defines under the same
   name. The wrapper can reuse it directly.
3. The one field written by the Brazilian parser and omitted by CCS2 is
   `fuel_driving_range`. CCS2 writes the separate `total_driving_range`
   attribute. A programmatic comparison of every `vehicle.X =` assignment in
   both parsers found the difference. A one-line alias after calling the CCS2
   parser preserves `sensor.vehicle_primary_fuel_driving_range` without
   changing `sensor.py`.

**End-to-end live test.** Before the fix, a standalone script reproducing
`/ccs2/carstatus/latest` hit a separate library error, `float(None)` at
`Drivetrain.FuelSystem.DTE.Total`. This came from passing the wrong nesting
level, and selecting the correct level fixed it. After the complete fix and
restart, the config entry went from `setup_retry`, which it had been in since
07-14, to `loaded`. `sensor.vehicle_primary_fuel_level` changed from
`unavailable` to 20, `sensor.vehicle_primary_car_battery_level` showed 62,
`sensor.vehicle_primary_fuel_driving_range` showed 110.0, and
`sensor.vehicle_primary_last_updated_at` showed 2026-07-18T17:24:41Z instead of
the cached 07-11 value. `device_tracker.vehicle_primary_location` showed `home`.
There were zero errors in the logs after restart. The CCS2 parser also populates
about 65 fields the Brazilian parser never set, including tire pressure,
`drive_mode`, oil and 12 V battery alerts, and several EV fields. The upstream
`tire_pressure_*` and `drive_mode` entries in `SENSOR_DESCRIPTIONS` from the
previous section can populate when a vehicle reports those values. This
particular `vehicle_primary` leaves `drive_mode` and individual tire pressures
at `None`, as expected for fields it does not report.

**Open questions at the time.** The investigation did not establish why Hyundai
migrated this vehicle to CCS2 without updating the flag, or whether it might
happen again by returning `0` or affecting another Brazilian vehicle. Should
`ccuCCS2ProtocolSupport` return `1` in the future, setting
`_force_ccs2_status_endpoint`'s flag to `True` is a no-op.

The edit used `docker cp` and `docker exec -u 0` (see the ownership notes
above), then applied the change with `homeassistant.restart` via API. Reloading
the config entry alone leaves the custom component's Python module loaded. A
live check after reload still showed a traceback with the old format and
inconsistent line numbers because `linecache` read the new file from disk while
the old code object remained in memory.

## Recurrence (2026-08-02): the fork update removed the CCS2 fix again

The pattern from 2026-07-19 repeated. An upstream update, this time from
`hyundai_kia_connect_api` 4.25.2 to **4.25.3**, overwrote the local fork. It
removed `_force_ccs2_status_endpoint` from `coordinator.py` and the trip log
sensor from `button.py`, `sensor.py`, `strings.json`, and `translations/en.json`.
The nightly automatic backup `876aeaf` (2026-07-27) captured the broken state.
`/status/latest` began returning 503 continuously again (`resCode 5031`), and
`sensor.vehicle_primary_fuel_level` returned to `unavailable`.

**Fix.** The five files were restored verbatim from `212211a`, the last known
good backup from 2026-07-20, using `git show 212211a:<path> | docker cp`.
`manifest.json` kept version **4.25.3**, already installed in the container.
`ApiImplType1._update_vehicle_properties_ccs2` still had the same signature
`(self, vehicle, state)` in 4.25.3. `HyundaiBlueLinkApiBR` still had
`data_timezone`, so the fix was compatible without a downgrade. A live check
after `homeassistant.restart` confirmed that `sensor.vehicle_primary_fuel_level`
went from `unavailable` to `90`, `sensor.vehicle_primary_last_updated_at` had a
same-day timestamp, and no 503s remained in the logs.

**The source of the overwrite was identified on 2026-08-02.** The two earlier
notes described the source as unknown or an update outside Git. It was the
repository's own auto-updater. `scripts/docker-auto-update.mjs` in `ha-updates`
mode (cron every 30 min) listed Home Assistant `update.*` entities that looked
safe and called `update/install` on each. HACS exposes the kia_uvo update as
`update.kia_uvo_hyundai_bluelink_update`. An upstream release switches that
entity to `on`, and the watcher installed the HACS release over the local
fork, removing both the CCS2 fix and trip log. The cron was responsible for
applying the HACS update automatically.

**Historical protection (2026-08-02, superseded on 2026-09-12).**
`updateLooksSafe` in `docker-auto-update.mjs` gained a `PROTECTED_UPDATE_PATTERNS`
list (`kia_uvo`, `hyundai`, `bluelink`, `uvo`) to block automatic installation
for those entities. A substring match on entity ID plus friendly name allows
for ID changes. Unit tests confirmed that a kia_uvo update returned `false`
(skipped) while other updates still returned `true`. The list stopped being
current policy when the entire `update.*` inventory moved to visual switches in
Node-RED. The fork now changes only through its staging, overlay reconciliation,
rollback, and promotion pipeline. New versioned `custom_components` belong in
the visual HACS subflow and stay in `audit_only` until they have a dedicated
installer that covers auditing, licensing, staging, rollback, and runtime
validation. Keep that policy in the visual subflow.

**Historical diagnostic pattern.** If `vehicle_primary` became `unavailable`
again, check `git status homeassistant/custom_components/kia_uvo/` and
`grep -c _force_ccs2_status_endpoint coordinator.py`. A count of `0` indicated
the same overwrite, with kia_uvo updated manually outside the protection.
Restore from the last good backup, finding a commit that still has the
function in `git log` for `coordinator.py`, and keep `manifest.json` on the
library version installed in the container.

## Recurrence (2026-08-07): component v3.9.0, library 4.26.0, and a new policy

The integration failed again under different circumstances. The
`docker-auto-update.mjs` log recorded `no safe integration updates pending`
continuously from August 2, confirming that `PROTECTED_UPDATE_PATTERNS`
blocked cron-driven installation. This overwrite came from **HACS itself** as
kia_uvo went from `3.8.1` to **`3.9.0`** and the library from `4.25.3` to
**`4.26.0`**. Per-repository HACS `auto_update` was off (`None` in
`hacs.repositories`). The likely causes were a manual install through the UI
or a HACS state reset when the parallel **DietPi update** recreated containers.
The `homeassistant` container reached `Exit (128)` and `docker compose up`
failed with `unsupported protocol: Yunix` while the Docker runtime was updating.
The failure came from the system update, and the containers returned on their
own when that stage ended.

**Policy change requested at the time.** Keep the updated upstream release
and reapply just the two local patches. That preserves legitimate 4.26.0
improvements, including creation of 12 V battery and tire pressure entities
without a value present at setup.

**Reusable reapplication workflow.** Two idempotent patch scripts used
old-to-new anchors similar to `Edit`, followed by `docker cp` and
`docker exec -u 0`. `patch1` restored CCS2 support in `coordinator.py`: the
`types` and `ApiImplType1` imports, `self._force_ccs2_status_endpoint()` after
token refresh, and the method itself. `patch2` restored the trip log: the
`async_refresh_day_trip_info` coordinator method, `refresh_trip_info` button
description, `DayTripInfoEntity` class and append in `sensor.py`, and
translation keys. Compatibility with 4.26.0 was checked in the container
before applying the patches. `ApiImplType1._update_vehicle_properties_ccs2`
still took `(self, vehicle, state)`, `HyundaiBlueLinkApiBR` still had
`data_timezone`, and `update_day_trip_info` existed. A live check after
`homeassistant.restart` showed `fuel_level` at 65, range at 299, a same-day
`last_updated`, and **zero 503s**. The trip button returned today's trips.

**Historical state on 2026-08-07.** The `ha-updates` cron was retired and HACS
per-repository `auto_update` was `off`, closing both blind update paths. Since
2026-09-14, automatic Kia updates go only through the dedicated
`atualizacoes_diarias` path with an exact target, short-lived authorization,
staging, Codex reconciliation, backup, rollback, native polling, and validated
promotion. Direct manual installation from HACS remains outside that contract
because it can erase the local overlay.

## Dashboard, commands, and safe maintenance (updated 2026-08-16)

The `vehicle_primary-viagens` Lovelace dashboard, titled `vehicle_primary` in
`homeassistant/dashboards/vehicle_primary.yaml`, uses the native responsive
`type: sections` layout without introducing a dependency. It has sections for
overview, location, trips, 12 V battery, history, physical commands, and
diagnostics. `Atualizacao dos dados` (Data updates) shows the coordinator's
actual state, the last query, the retry or cooldown deadline, and the
`Forcar atualizacao agora` (Force update now) button.

The lock and unlock controls press `input_button.vehicle_primary_lock_now`
and `input_button.vehicle_primary_unlock_now`, respectively. These helpers
represent only explicit user intent. Visual blocks in `contexto_vehicle_primary`
validate the command, require an available lock state, reject concurrent
commands, and separate production from `test_mode` before reaching the literal
`lock` or `unlock` effect. The first helper change after a restart is also
accepted when the previous state is still `unknown`.

Unavailable state, a concurrent command, an invalid value, and service errors
all converge on the same visual notification route. Node-RED sends both the
persistent alert and the push, and handles failure and retry decisions. The
coordinator sanitizes the exception. When the provider returns JSON, it keeps
only scalar `retCode`, `resCode`, and `resMsg`, removing identifiers and tokens.
Remote commands avoid blind retries because the provider may have executed a
request whose response was lost.

Remote start and stop use `climate_on` and `climate_off`. Both residents
receive mobile result notifications. On failure, these include the reported
reason and observed conditions. Mobile confirmation requires the final state
`accepted`, the `confirmed` stage, and the time Bluelink returned its result.
The alert describes the provider's confirmation. Engine telemetry has its own
timestamp and can arrive later. The persistent failure notification continues
to use the same ID. In the remote test group, resetting and simulating a
confirmed start and a failed start takes both cases to the dry-run terminal.

On 2026-09-12, a live test validated the complete production path through the
intent helper. The status went through `requesting` and was confirmed as
`accepted`, and the canonical door lock entity reached `locked`. A transient
HTTP error before session renewal produced a persistent notification. If it
recurs, the sanitized summary now preserves the provider code for diagnosis
while keeping private data out.

The map is labeled **ultimo estacionamento** (last parked location) because
Hyundai Bluelink Brazil rejects `/location/park` while the vehicle is moving.
When the engine is running, the dashboard explicitly identifies the point as
the last confirmed parked location and shows its age. The time identifies the
parking observation and advances only with a new coordinate confirmed by the
backend.

Displayed trips come from `sensor.garagem_vehicle_primary_recent_trip_info`
and cover today and yesterday. Fuel efficiency in km/L uses the median of the
implied efficiency from paired readings of range and fuel level from the
vehicle itself. For Bluelink BR, the fuel sensor records both values from one
CCS2 response with its measurement timestamp. The estimator skips older rows
without this attribute and counts each measurement timestamp once. The nominal
tank capacity is 50 L. The displayed range comes directly from Bluelink. A separate
range estimate requires a verified consumption measurement independent of that
range. The estimator only uses fuel levels between 20% and 80% because the
whole-number, nonlinear fuel sender is
especially inaccurate near full and reserve. The estimate requires at least
five samples and an observed range of 10 percentage points. This avoids
attributing a fuel level drop hours later to a short trip, which used to give
artificially low averages. The overall estimate is a reference for the
observation window. Individual trip consumption is modeled because `/tripinfo`
does not give fuel consumption per segment. The total fuel implied by the
window average is allocated across displayed trips using distance and share of
time spent idling. Normalization preserves the window's aggregate average
across those trips, and trips with more idling receive a lower km/L estimate.
Each row labels both its efficiency and liters as modeled. When the overall
estimate criteria or required trip times are missing, the card identifies
insufficient data.

Historical trip-sensor snapshots are still merged by date and time throughout
the configured Recorder retention period, which is 30 days in this
installation. This requires no additional calls to the rate-limited
`/tripinfo` endpoint.

`button.vehicle_primary_start_hazard_lights_and_horn` calls only the official
Brazilian `/ccs2/control/hornlight` endpoint with `command=on`. The integration
documents a duration of about 30 seconds because the API offers no duration
setting. The coordinator reuses `_action_lock`, waits up to 60 s for
`check_action_status`, publishes
`sensor.garagem_vehicle_primary_remote_command_status`, and logs only
`VEHICLE_PRIMARY_REMOTE_LOCATE_REQUESTED`, `ACCEPTED`, or `FAILED`, without IDs,
tokens, or coordinates. There is a 60 s local cooldown. Lovelace requires a
press and hold followed by explicit confirmation. A tap has no effect.

### One notice per remote-command attempt (17/12/2026)

On 17/12/2026 a lock command produced two pushes: Bluelink answered `FAILED`,
the integration published `failed` on the remote-command sensor and, in the same
second, the blocking `public_bindings.call` returned the same error to the
Node-RED node that sent it. Both reached the same monitor with different
deduplication keys. The provider's action ID is deliberately redacted by the
integration, so no provider ID links the two sides.

`contexto_vehicle_primary` now opens an attempt before the call: the node
**Abrir tentativa: attempt_id antes do pedido** mints `attempt_id`, persists the
attempt (persistent context `vehicle_primary_remote_attempts_v1`; TESTE uses
`__test`) and marks the two call nodes as owned, so the global observer keeps
the error without a second alert. Every Node-RED receipt (call accepted, call
error, earlier refusal) carries `attempt_id` to **Classificar resultado**,
which sends climate confirmations straight to the text and attempt evidence to
**Um aviso por tentativa**, the owner of the record. Home Assistant evidence carries the integration's own attempt
boundary: `requested_at` when the alias exposes it, otherwise the alias
transition into `requesting` that the integration publishes once at the start
of each serialized call. That HA attempt joins a Node-RED attempt only when it
is the single HA attempt that started while that call was in flight for the same
command (`binding: attempt_lease`); anything else stays an independent record
(`ha_only`). There is no grouping by time window, vehicle or text.

The first failed source sends the only notice; the other source is appended
silently, in either order, after redelivery or after a restart. Distinct
attempts stay independent. `command_result` records only the provider's answer
(`failed`, `accepted`, `conflict`, `pending`); it never means the car is locked
or unlocked. The record is readable through MCP in
`infrastructure_read view=flow_proofs` (`vehicle_remote_command`). Limit: a
concurrent call started outside Node-RED during the same lock call can rewrite
the sensor; the result is at worst a separate notice, never a lost one. The
persistent store flushes every 120 s, so a crash inside that window can repeat
one notice.

Since 17/12/2026 the alias `sensor.garagem_vehicle_primary_remote_command_status`
passes `requested_at` through (allowlist in `bindings/private-bindings.example.json`
and in the live private file). The integration stamps it at every `requesting`,
renews it on every call and keeps it through `failed` and `accepted` of the same
call; it is only a timestamp. With it the HA key becomes `command|requested_at`,
the failure inherits the `requested_at` of its `requesting` and binds to the
Node-RED attempt even if the `requesting` event is lost; a failure re-published
with another `updated_at` stays on the same record. `public_bindings` reads the
allowlist only when Home Assistant starts (it has no reload), so the attribute
appears after the next HA restart; until then the transition into `requesting`
applies. The replay in `nodered/tools/test-vehicle-primary-dashboard-controls.mjs`
covers both paths.


### Independent range reference

For a vehicle verified as a 2023 Creta, the
[PBEV range template](../homeassistant/tools/vehicle_primary_pbev_range.jinja)
multiplies nominal fuel volume (50 L × gauge percentage ÷ 100) by the
minimum and maximum Inmetro rates for each fuel. The bounds in the
[2023 PBEV table, page 7](https://www.gov.br/inmetro/pt-br/assuntos/regulamentacao/avaliacao-da-conformidade/programa-brasileiro-de-etiquetagem/tabelas-de-eficiencia-energetica/veiculos-automotivos-pbe-veicular/pbe-veicular-2023.pdf#page=7)
cover the listed Creta variants and city/highway tests: 7.1–9.1 km/L for
ethanol and 10.1–12.6 km/L for gasoline. The helper reports the two scenarios
separately. A gauge reading outside 0–100% or an unavailable gauge yields
an unavailable reference. The ranges use laboratory references. The Bluelink
range stays in its own entity.

Create one Home Assistant Template sensor helper named
`vehicle_primary_pbev_range`, with the versioned template as its state,
and leave its unit blank because the state contains both ranges. Use the
standard [Eva exposure review](EXPOSICAO_ENTIDADES_EVA.en.md#test-and-operate)
and verify `sensor.vehicle_primary_pbev_range` through `ha_states_read`.
Check the source gauge and its measurement clock separately from the helper's
report time. This helper can be added and removed independently in Home
Assistant, without a restart.

### HACS and future versions

The notice `Installed v3.9.0 / Latest v3.10.1` had a specific cause. The code
had been synchronized and committed manually, while
`hacs.repositories[356385629]` still recorded `installed_commit=52f943d` and
`version_installed=v3.9.0`. The local manifest was already on 3.10.0. Updating
the manifest alone leaves the HACS record unchanged. The supported update
procedure runs the official installation once and reapplies the local overlay.

`scripts/kia-uvo-safe-update.mjs` represents local changes as a **versioned
upstream base plus commits in this repository**. In `check` mode it downloads
the base and target into a temporary directory, generates the local delta,
applies it to the target with `git apply`, compiles, and checks the markers.
A conflict stops this stage before it touches the installation. `apply`
requires an explicit token and target. It backs up the component and HACS
metadata, calls the official `update.install` service, reapplies the staged
files, restarts only Home Assistant, and validates entities, the library, and
HACS. It then observes the runtime for up to 18 minutes to catch the natural
15-minute poll. Promotion is accepted only when `last_scanned_at` advances
and fuel remains available, without injecting a second provider call. Any
failure restores the component and metadata and restarts the previous version.

The `atualizacoes_diarias` Node-RED tab inventories all `update.*` entities
every 30 minutes and on startup without authorizing any action. At 03:00 or
when the manual production button is pressed, a short-lived authorization
travels only with that inventory. Visual switches forward the Kia or Hyundai
entity to the Bluelink subflow with the exact `latest_version`. The coalescing
bridge requests `check --target vX.Y.Z` from the host in `audit` or `install`
mode. The Node-RED container receives no token, checkout, or Docker socket.
`audit` only records the result. In `install` mode, either `compatible` or
`conflict` starts the isolated Codex worker. The promoter calls `apply` only
after reconciling the overlay and revalidating the candidate. The former
`ha-updates` mode and direct cron were retired. State lives at
`/config/.storage/kia_uvo_safe_update` and appears as
`sensor.integracao_vehicle_primary`.

### Promotion paused by concurrent Git activity

The host handles installation and publication independently. If unrelated
files change during validation, it keeps `applied_pending_git` with
`reason_code=working_tree_changed`. If remote `main` advances, it uses
`main_behind_remote`. Another host update preserves the same checkpoint with
`host_update_in_progress`. These conditions wait for reconciliation while
preserving the installation and the files, with no node error. When promotion
resumes, it verifies the candidate bytes and commits for the protected paths
again before publishing. Real divergence, different bytes, and a failed push
remain observable failures. `git_publication_failed` denotes a failure rather
than a normal deferral. Public status exposes enumerated codes only and keeps
the host's private reason private.

On the `atualizacoes_diarias` canvas, run **reset promoção → Git ocupado →
falha da promoção segura → promoção concluída**. The controls use separate
test memory, the same parser and lifecycle, and the dry-run terminal. They
produce no update installations, Git actions, or notifications. The automated
test also reproduces a concurrent edit, local `main` falling behind, a pause
for another update, altered bytes, and resumption through commit and push in
temporary repositories. It uses no live Home Assistant instance.

Recorder engine state remains sampled telemetry. `/tripinfo` remains the
authoritative source for when the car was driven, shared with the Bluelink app.
