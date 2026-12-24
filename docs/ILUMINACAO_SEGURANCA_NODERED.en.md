# Arrival context and security lighting in Node-RED

[Português (primary)](ILUMINACAO_SEGURANCA_NODERED.md) · [English](ILUMINACAO_SEGURANCA_NODERED.en.md)

The related flows are in `nodered/flows.json`, across five tabs.

| Flow | Responsibility |
| --- | --- |
| `localizacao_pessoas` | Read and normalize the resident_primary and resident_secondary trackers, verify individual external cycles, visually distinguish departure from return, detect approach and arrival, and manage iPhone refreshes. |
| `contexto_vehicle_primary` | Normalize vehicle_primary location, engine and lock, maintain `vehicle_primary_in_use`, verify the external cycle, visually distinguish departure from return, detect arrivals, update trips and manage vehicle refresh. |
| `contexto_chegadas` | Visually synchronize periodic snapshots and calculate only the joint `anyone_away` policy. Raw GPS and notifications between residents belong to their own tabs. |
| `notificacoes_chegadas_residentes` | Consume canonical arrivals from `localizacao_pessoas` and notify the other resident at `approach` or `home` at any time of day, using the published zones and lifecycle. |
| `iluminacao_seguranca` | Consume the high-level contracts and decide when to turn `switch.refletor_portao_carros` on and off, including grace periods, timeouts and relight prevention. |

This keeps trackers, coordinates, Kia refresh and trip details outside the
lighting flow.

## Architecture

```mermaid
flowchart LR
    IP[iPhones / iCloud] --> P[localizacao_pessoas]
    P -->|decisão canônica| N[notificacoes_chegadas_residentes]
    P -->|trackers MQTT canônicos| H[Mapa e painéis do Home Assistant]
    N --> M[push para o outro residente]
    K[Hyundai Bluelink] --> C[contexto_vehicle_primary]
    T[Tick de 30 s] --> O[contexto_chegadas]

    O -->|snapshot request v1| P
    O -->|snapshot request v1| C
    P -->|people-context v1| O
    C -->|vehicle_primary-context v1| O
    O -->|refresh-command v1| P
    O -->|refresh-command v1| C

    P -->|arrival v1| L[iluminacao_seguranca]
    C -->|arrival v1| L
    P -->|people-context v1| L
    C -->|vehicle_primary-context v1| L
    S[sun.sun] --> L
    L --> R[switch.refletor_portao_carros]

    P -->|arrival v1| A[alarme_desarme_chegada]
    C -->|arrival v1| A
```

Communication uses `link in` and `link out` as explicit contracts between
tabs. It requires no direct cross-tab wires, MQTT intermediary, helper
entity or hidden producer in `global context`.

## Contracts between flows

### `security.people-context.v1`

Only `localizacao_pessoas` produces this contract, which contains the following.

- Normalized `resident_primary` and `resident_secondary`
- `distance_m`, `gate_distance_m`, accuracy and validity
- `current_home` (selected and fresh tracker), `primary_home`,
  `any_tracker_home` and time the primary tracker has been home
- `anyone_away`, shortest observed distance and individual arming state
- Metadata for the transition that triggered the update
- `updated_at`, `valid`, `ready`, `stale`, `source` and `reason`. Each person
  also publishes `updated_at`, `ready` and `stale`.

### `security.vehicle_primary-context.v1`

Only `contexto_vehicle_primary` produces this contract, which contains the following.

- Distance and location validity
- `home`, `away`, `approaching_home` and `arrived_home`
- Engine, lock and the validity of those states
- `in_use` (`true`, `false` or `null` while pending), `in_use_pending`,
  `in_use_reason`, trip lifecycle and arrival arming state
- `updated_at`, `valid`, `ready`, `stale`, `reason` and `readiness_reason`

### `security.arrival.v1`

`localizacao_pessoas` or `contexto_vehicle_primary` produces this after
validating an arrival. The alarm consumes the following fields.

- `source` is `resident_primary`, `resident_secondary` or `vehicle_primary`.
- `arriving` is a list containing the source.
- `arrival_source_type` is `person` or `vehicle_primary`.
- `arrival_stage` is `approach` or `home`.
- `arrival_direction: returning` and `external_cycle_confirmed: true` are
  also required by the final lighting gate.
- `event_at` is the observation timestamp in Unix epoch milliseconds, used
  for deduplication.

### Snapshot and refresh

`contexto_chegadas` creates a `refresh_cycle_id`, requests both snapshots and
publishes `security.refresh-command.v1` after both respond in the same cycle.
`ready: false` promotes the command to recovery. The command includes `origin`,
`reason`, `issued_at` and readiness, preventing duplicates and making loops
diagnosable. Each domain owns its cooldown. Snapshots with `updated_at` older
than the cache are ignored.

The canvas owns the coordinator's adjustable parameters: 30 s schedule,
10 s timeout for the in-flight cycle (range 1–60 s) and 60 s future timestamp
tolerance (range 0–300 s). The validator rejects an invalid candidate and
preserves the last valid policy. Named switches show coalescing, monotonic
acceptance, waiting for both domains, precedence of resident departures and
the final recovery reason. The remaining functions only adapt contracts or
update the cache atomically. Numeric settings and effects stay outside them.

The controls `TESTE 1: reset coordenado` and `TESTE 2: ciclo recovery` use
separate synthetic state and pass through the real producers and consumers to
`vehicle_primary_refresh_dry_run_terminal_v1`,
`light_full_dry_run_terminal_v1` and
`resident_notifications_dry_run_terminal`, always with `simulated: true` and
`dispatched: false`.

## Entities

### People

- `device_tracker.mobile_primary_source_1` and `_source_2`
- `device_tracker.mobile_secondary_source_1` and `_source_2`
- `device_tracker.resident_primary_location` and
  `device_tracker.resident_secondary_location` (canonical MQTT results)
- calls to the mobile hub with an explicit recipient, including push and the
  `background_command` profile for `request_location_update`

Selection takes place only in the visual nodes of `localizacao_pessoas`. It
uses `location_observed_at`, which the adapter publishes from observable
state, coordinate or accuracy changes. Battery and other metadata updates
leave location freshness unchanged. Among sources with reliable, fresh
coordinates, the most recent position change always wins. Better accuracy
only breaks ties between simultaneous observations. A source with
unacceptable accuracy cannot beat a reliable alternative position. Ring
entry uses only the selected source, so an older fallback in `home` leaves a
recent position in `near_home` eligible.

The group `0. Política canônica de localização — edite os números` is the
single source of both decision radii (`home` and `near_home`) and freshness,
tie-breaking, accuracy, movement and arrival retention. Named links carry the
same policy to the vehicle and lighting tabs. Node-RED also publishes the
winning source and precomputed current position, reporting source and
reliable GPS indicators to Home Assistant. The dashboard displays those
results directly.

### vehicle_primary

- `device_tracker.vehicle_primary`
- `device_tracker.vehicle_primary_location_nodered` (canonical output for
  map and dashboard)
- `binary_sensor.vehicle_primary_engine`
- `lock.vehicle_primary_door_lock`
- `button.vehicle_primary_force_refresh`
- `button.garagem_vehicle_primary_refresh_trip_info`
- `input_button.vehicle_primary_force_refresh_now` (manual request through
  the same coordinator, bypassing the local interval while honoring in-flight
  calls and explicit blocking deadlines from the provider)
- `sensor.vehicle_primary_refresh_coordinator` (MQTT mirror of real state and
  deadlines)
- `sensor.vehicle_primary_location_since_nodered` (canonical timestamp of the
  current position)
- device entities updated by the `homeassistant.update_entity` service

### Lighting

- `sun.sun`
- `switch.refletor_portao_carros`
- notifications on residents' iPhones

## Coordinates and fallback

`HOME_LAT`, `HOME_LON`, `GATE_LAT` and `GATE_LON` come from the container
environment. Private coordinates are never versioned. The calculation accepts
GPS accuracy of up to 100 m. Without reliable coordinates, `home` and
`near_home` leave arrival unconfirmed. `not_home` can still arm return
conservatively. `unknown` and `unavailable` produce `state_valid: false`.
These cases neither generate an arrival nor clear an existing armed state.

The public alias `device_tracker.vehicle_primary` preserves native Home
Assistant data with `state_mode: passthrough`. The visual node `Classificar home
/ near_home` converts reliable coordinates to `home`, `near_home` or
`not_home` before the normalizer and canonical MQTT tracker. `away` is the
boolean derived in `security.vehicle_primary-context.v1` from reliable
coordinates first, with `not_home` as fallback. The bindings checker rejects
`home_away` in a `device_tracker` because it would erase the distinction
between `near_home` and `not_home`.

## Preserved arrival rules

- The `Raio home (m)` node classifies home and away. Distance alone never
  arms or proves an arrival.
- The return cycle is armed only by an external observation separate from the
  departure edge, in `not_home` or another zone outside `home` and
  `near_home`, or by the directional external edge `-> near_home`. A single
  jump `home -> not_home -> home` is insufficient.
- Only Node-RED calculates `near_home` when the selected source crosses the
  configured radius around the house or gate. The zones
  `zone.location_update_ring` at 1,500 m,
  `zone.location_update_notification_ring` at 700 m,
  `zone.location_update_inner_ring` at 300 m and
  `zone.location_update_gate_ring` at 160 m centered on the gate provide
  update triggers to the iOS Companion App. The inner ring covers trips that
  stay inside the outer ring and falls within the default 350 m `near_home`.
  The gate ring requests a reading just inside the floodlight's 180 m limit,
  a band that 60 s location requests often miss. The zone names and radii
  carry no authorization for effects. Node-RED still requires reliable,
  current coordinates, a return direction and an external cycle. `home`
  remains at 100 m and the floodlight uses its own gate distance limit, 180 m
  by default. The ring must stay at least 15 m inside that limit. After
  reloading zones in Home Assistant, open the Companion App on each iPhone to
  sync geofences. The reading upon crossing the ring depends on iOS. Synthetic
  tests verify event consumption, leaving actual delivery unproven. Missing
  canonical distances remain unknown during normalization. `null`, empty
  strings and booleans must never become zero meters and confirm HOME.
- When all available positions exceed the 15-minute freshness window, the
  canonical tracker publishes `unavailable`. Its diagnostic retains raw
  state, source and timestamps, while the expired `home`, `near_home` and
  coordinates stay out of current values.
- `home -> near_home` is a departure, clears prior arming and cannot count
  as an arrival.
- A subsequent `near_home -> home` bounce is blocked until an external
  cycle is confirmed. People and vehicle reach visual `BLOQUEADO` nodes
  without lighting, alarm, notification or external calls.
- Entering the 700 m notification radius from HOME after a position outside it
  and a confirmed external cycle generates `arrival_stage: approach` for
  notifications only. Arming stays active and lighting remains unauthorized.
  Coordinate updates within the same zone are also evaluated.
- Only after the external cycle can entering `near_home` or re-evaluation
  inside the configured house or gate radius publish arrival and consume
  arming. The default radius is 350 m.
- The `Raio near_home (m)` node in the group
  `0. Política canônica de localização — edite os números` holds the radius
  in meters. Edit the inject value between 50 and 1,500 m and select
  `Deploy` to apply it to people, vehicle, lighting and dashboard attributes.
- `Raio home (m)` controls only home classification. The former
  `Raio refresh rápido (m)` setting was removed because it had no impact on the
  actual cadence. iOS responds to geofences and significant changes, and
  explicit requests are reserved for recovery, capped at two per hour. The
  validator requires `home < near_home` and rejects an inconsistent
  combination while preserving the last valid policy.
- While a confirmed arrival remains armed in `near_home`, an individual
  watch requests an extraordinary update only from that resident's iPhone
  after 10 minutes. It operates outside the generic 30-minute cooldown. The
  first attempt is preventive, and the second is reserved for when engine or
  bypass becomes valid with an expired position. Push acceptance alone can
  never establish location.
- When a primary tracker has been home for over 10 min, it blocks a late
  catch-up from the secondary tracker. With no `last_changed`, the gate
  stays fail-open so it can still catch a real arrival.
- Recovery from `unknown` or `unavailable` to `near_home` or `home` reaches
  lighting only if it restores an external cycle already armed before
  unavailability. A direct return to `home` requires current position and
  rejects catch-up from a source that was already home beyond the grace period.
  The producer emits the `home` stage, carries the canonical snapshot and
  consumes the arming.
- A short `home -> near_home` departure opens a local cycle of up to 90 min
  without triggering arrival or turning on the floodlight. The flow first
  confirms `on` on departure. Only a later `off` followed by another `on`
  can authorize lighting, with the resident's current location still in
  `near_home` or already in `home`.
- When telemetry omits the stop, lighting also accepts a GPS round trip within
  the same local cycle. It requires distinct departure, outward progress and
  return observations, a peak distance from HOME of at least
  `movement_threshold_m` (250 m), outbound and inbound progress of at least
  `local_return_progress_m` (50 m, adjustable between 30 and 250 m in group 7),
  also at least the sum of the accuracy values in each pair, and duration of at
  least `external_cycle_confirm_seconds` (60 s). The trip can stay within 350 m.
  The engine must have been observed ON before the peak and remain ON, fresh
  and free of communication faults. Night, gate distance, availability,
  cooldown and final boundary remain mandatory. The contract stays
  `local_return`, with no external cycle or alarm disarm. Radial evidence
  persists with the cycle and is consumed only when lighting is authorized.
  Repeated, invalid or old snapshots cannot build a route.
  `local_return_evidence` distinguishes `gps_round_trip` from
  `engine_stop_restart`.
- Persistent local trip state survives partial startup. The initial absence of
  people context leaves the cycle open. The evidence is bounded by the configured
  expiration. It must match the same canonical cycle and a current position
  before lighting is authorized. An `off` received during a communication
  failure leaves the stop unproven. Preparing the return preserves it until
  the final boundary creates the lighting lifecycle.
- The producer closes a local trip after confirming an external zone or a
  stay in `home` beyond the `primary_home_grace_minutes` grace period
  (10 min by default). This tolerates late telemetry without reusing an old
  departure when another resident starts the vehicle. Closure, replacement
  or expiration of the cycle makes its replays ineligible.
- If a `home` snapshot arrives before the event for the same observation,
  the producer saves a candidate bounded by `arrival_recovery_minutes`
  (15 min), provided the external departure was already verified. The snapshot
  clears arming without emitting an arrival. After restart, only a directional
  transition to `home` with the same timestamp can recover the candidate,
  and the event consumes it. A long absence can establish departure without
  evidence of a local trip or a recent engine sequence.
- Pending arrivals return to canonical engine gates, including the
  contingency for `home` with expired `off`. Pending arrival from another
  resident with unavailable location does not block evaluation of a
  current local return.
- The vehicle_primary arrival updates the day's trip history. At the
  `approach` stage it also tries a one-time vehicle wake.
- Tracker attribute updates are observed even within a zone. Accumulated
  movement of at least 250 m or greater than the sum of GPS accuracy values
  requests a context refresh. It can never authorize lighting or another
  physical action on its own.
- Zone reclassification, source reporting or policy reload without
  `location_observed_at` advancing can update the display, but the directional
  cache preserves the last state that corresponds to a physical observation.
  Thus reclassification to `near_home` leaves the real
  `not_home -> near_home` edge eligible when it comes in later with new GPS.

## Notifications between residents

The `notificacoes_chegadas_residentes` tab receives only the canonical
`security.arrival.v1` transition decided in `localizacao_pessoas`. It works
from that producer's trackers and zone decisions. A confirmed arrival with
an external cycle notifies the other resident at the `approach` stage
regardless of time, sun or engine state. The `notification_approach_radius_m`
setting is visible on the people tab. It defaults to 700 m from HOME, accepts
350 to 1,500 m, and a rejection preserves the last valid value. A long return requires a
previous position outside the radius, a closer new position within it and a
confirmed external cycle. The notification-only contract stays in its flow.
Lighting retains its 350 m from the gate and the night and current engine ON
gates.

If GPS skips the 700 m entry sample, the canonical 350 m arrival remains a
fallback only when the prior position was outside 700 m. Crossing back through
350 m is not enough by itself: it sends nothing and leaves the delivery
identity available.

On a short trip, whose farthest point stayed between `near_home_radius_m`
(350 m) and 700 m, the notification goes out when the person comes back by
`notification_return_progress_m` from that point: 150 m by default, 50 to 300 m,
in group `0c`. That setting does not fire by itself: the default enters the
policy on its next update, at the latest on the next Node-RED restart, and a
value sent by hand survives restarts. The other requirements remain: confirmed external cycle, current
position, closer than the previous one and outside HOME. It can notify without
the person entering the house, when they only pass nearby or when a bend on the
way out brings them closer. This notice is an extra, one per GPS cycle, which a
position at HOME closes, and with its own identity (`:short` suffix) and delivery receipt: the `chegou` of a confirmed
HOME, the notice of a return from beyond 700 m and their retries keep the usual
rule. It is not sent when the trip already had a notice, such as the local
return, under the same identity. A new position that finds another radius
mid-trip blocks new short notices until the next one. Its text says that the person is closer
to home and that no action is needed.
Without an intermediate GPS
position, only confirmed HOME notifies the arrival.
The same persistent trip identity deduplicates 700 m and 350 m
after 10 minutes and after restart. Receipt lookup and delivery reservation
happen in the same synchronous operation. The final gate consumes each
reservation once, including when the same message follows concurrent paths.
Late service responses and failures leave newer trip reservations intact.
An attempt with an event older than the pending or accepted trip is discarded.
A legacy HOME after an accepted HOME is also deduplicated. A new canonical
trip identity can authorize another short arrival. A new departure after HOME
creates another identity. A jump directly to HOME still requires a confirmed
90 s stay before `chegou`. The confirmation window is 10 min with rechecks
every 30 s, tolerating HOME and near_home oscillation while preserving the
required continuous 90 s. Crossing the radius on departure is silent.

The `home -> near_home -> home` local return remains independent of 700 m.
It requires ON on departure, a later OFF during a stop and a new ON within
the 90-minute cycle, with current position. These signals use the provider's
telemetry observation or the engine timestamp if the provider omits it. If a
quick stop never produces an observed OFF, that local return remains unproven.
The `local_return` event also drives the notification to the other resident,
with the same stable trip identity as the people producer. Lighting replays
at `home` and `approach` stay in the lighting flow as further attempts at a
physical effect for the same arrival.

For a no-effect manual test, in group `3c` of `localizacao_pessoas`, run
`RESET`, 800 m, wait 60 s, then 900 m (departure, no notification), 650 m
(return, simulated notification) and 300 m (same trip, no new notification).
For the short trip, run `RESET`, 450 m, wait 60 s, 550 m (no notification) and
380 m (simulated notification).
This path uses normalization, lifecycle, gates and
`resident_notifications_dry_run_terminal`, with no push or device action.
Reset and synthetic memory are separate from production. The 700 m HA zone
provides another iOS trigger. Exact delivery at the boundary remains dependent
on iOS. Historical replay uses only the points the phone actually sent.

In `alarme_desarme_chegada`, confirmation is now visible on the canvas.
It validates contract, source, stage, direction and external cycle, then
shows separate armed state, pending state, in-flight delivery, cooldown,
token, expiration, cancellation and confirmation. The visual policy holds
a 60 s cooldown, 300 s real TTL, 30 s delivery window and 120 s test TTL,
all validated with explicit settings. The real pending state is promoted only
when Home Assistant accepts at least one notification. Delivery failure
leaves cooldown unarmed. The test uses isolated pending state and ends at the
dry-run terminal without sending a notification or disarm intent.

The notification policy is in the first canvas group. It holds 10-minute
delivery deduplication, 15-minute maximum age, 60-second future tolerance and
60-second service retry. Deduplication and age accept 1 to 60 minutes,
future tolerance 0 to 5 minutes and retry 10 to 600 seconds. The validator
rejects invalid configurations while preserving the last valid persistent
policy. Contract, type, direction, external cycle, stage, source, timestamp,
future, stale, reservation, duplicate, recipient, retry and production/test
are named visual decisions. Persistent state records only that Home Assistant
accepted the call. Confirmation of iOS display is separate. Real pushes
request the default sound and `time-sensitive` level so the notification
remains visible when the app is in the background. A service failure releases
the reservation and permits up to three attempts.

Synthetic tests started in `localizacao_pessoas` also enter this tab. They
go through the same validation and deduplication using isolated memory, ending
at `TESTE FINAL: nenhum push enviado` with `simulated=true` and
`dispatched=false`. The tab's own tests 1–9 are dry runs as well. The
`TESTE 10` button is the only explicit exception. It sends a single push
clearly marked `TESTE` to `mobile_secondary` to confirm the channel end to
end, leaving the light, Alexa, alarm and every other device untouched.

The name shown in the message is resolved at runtime from the resident's
private `source_alias`. The versioned flow preserves only logical roles.
If the alias is absent or invalid, the message fails closed to the role
without storing private data in the repository.

The remaining JavaScript handles structural policy validation, event
adaptation, persistent lifecycle reads and writes, text composition using the
private alias and terminal logging. The canvas owns thresholds and decisions.

The engine bypass follows the same contract. The canvas separately shows
startup, automatic activation on fault, ownership verification during recovery,
manual activation and deactivation, and rejection. API recovery therefore
turns off only a bypass acquired automatically, preserving a manual `ON`.
The former JavaScript coordinator for this rule was removed.

When a location test also satisfies lighting conditions, including with an
actuator that is `unknown`, `unavailable`, stale or unreconciled, diagnostics
go only to the dry-run terminal. Floodlight, notifications, alarm, timers
and all other devices stay untouched.
## Freshness and `vehicle_primary_in_use`

Live MQTT `ON` or `OFF` reports also refresh the floodlight's physical
observation, even when state stays the same. The topic comes from the private
binding `exterior_light.topics.security_state`
(`BINDING_SECURITY_LIGHT_STATE_TOPIC`). The adapter
`security-light-mqtt-observation.js` rejects retained messages, messages
without valid state and synthetic tests. It forwards the observation to the
same monotonic reconciliation used by Home Assistant. This path observes
state only. Home Assistant state changes still supply startup and
unavailability. Without new reports, freshness expires according to the
canonical `physical_fresh_seconds` policy. Keep the limit independent of any
observer that only listens for transitions between `on` and `off`.

The `flows:test-security` regression retains `OFF` through several report
cycles, rejects retained cache and confirms blocking after reports stop.
For operational verification, passively observe periodic reports and
reconciliation context. The existing manual controls stay dry-run.

Freshness uses `last_updated`, with `last_changed` as fallback, always in
UTC Unix epoch milliseconds.

| Signal | Window | On expiration |
| --- | ---: | --- |
| resident_primary and resident_secondary trackers | 15 min | Person is `stale`, snapshot loses readiness, and state never becomes `false` |
| vehicle_primary location | 30 min | A `stale` location stays out of lighting decisions. Resident arrival still uses only car engine and API, regardless of vehicle position |
| Engine | 5 min | Context preserves known state. Lighting requires current ON and requests recovery on expiration |
| Lock | 5 min | Signal is invalid or stale and cannot confirm current unlocking |
| Derived snapshots | Monotonic by `updated_at` | Old timestamps and future timestamps >60 s are discarded. The first value wins a conflict at the same timestamp |

Engine freshness uses the provider's telemetry timestamp when available. A
new reading can confirm an unchanged ON or OFF. A recent cache receipt
leaves an old observation unchanged. Future timestamps remain invalid.

Usage state belongs exclusively to `contexto_vehicle_primary`.

- It becomes true when the known engine state is `on`, even if the sensor
  event is old, as long as Bluelink communication is healthy.
- It becomes false when the known engine state is `off`, again without
  expiring solely by age while Bluelink communication stays healthy.
- After restart, a persisted trip is restored as `true` only if the current,
  fresh location still confirms the car is away.
- With insufficient evidence, it publishes `in_use: null` and
  `in_use_pending: true`, keeping lighting blocked. Stale state is never
  automatically converted to `false`.

Confirmed engine changes are observed symmetrically. `on` for 5 s and `off`
for 5 s go directly to the normalizer. The usage context can therefore start
or end before the next periodic snapshot while applying the same
anti-oscillation filter in both directions.

When a `not_home -> near_home` arrival happens before dark or before the
integration updates the engine, `iluminacao_seguranca` keeps the approach
intent for up to `local_excursion_minutes` (90 minutes). Replay requires the
same person in `near_home` with a current, `ready` location. Expired GPS
suspends replay and retains the intent. A current position outside both
`near_home` and `home`, or an expired deadline, cancels it. A confirmed
transition to `home` can complete the same arrival during
`arrival_recovery_minutes` (15 minutes) using the gates below. Only the
resident's own position can keep their intent alive. An entry before sunset
can therefore be retried when ambient light and engine telemetry converge,
subject to location validity and the original deadline.

Replay requires ready light conditions and `below_horizon`. The normal gate
requires `in_use=true`, a known `on` engine and healthy Bluelink communication.
The switch
`switch.garagem_vehicle_primary_bypass_do_motor_para_iluminacao_de_chegada`
offers an alternative only when an actual wake or API attempt fails. Engine
event age alone cannot authorize the bypass. During real communication
failure, the last `off` loses its validity as current evidence and automatic
bypass may allow the floodlight, deliberately accepting a possible early
activation to avoid missing an arrival. Vehicle position never authorizes
activation. For resident arrivals, that position is diagnostic only. A known
`ON` and healthy API permit the gate, while a known `OFF` and healthy API
keep it blocked. Node-RED turns the switch on automatically while the
vehicle API is failing or in backoff. If it was already on manually, the
automation leaves ownership with the resident and preserves it during recovery.
An automatic `ON` returns to `OFF` only after the API confirms recovery.
Intent is removed only after the turn-on dispatch passes every gate or
a cancellation condition occurs.

The gate receives `context.in_use` and canonical engine validity. Expired
ON leaves the effect unauthorized and the arrival pending until fresh
confirmation within the recovery window. Old vehicle position alone leaves
a current engine state valid.

`security.vehicle_primary-context.v1` retained `v1` following an audit of
actual repository consumers. Expanding `in_use` from boolean to
`true | false | null` changes the contract. All consumers are in the same set
of flows and compare strictly with `true`. The audit found no external or
legacy consumer. `null` blocks the gate and retains its separate meaning
from `false`. A future external boundary must publish a new version.

## Turning the light on

`iluminacao_seguranca` turns the floodlight on only when all of these
conditions hold.

1. A `security.arrival.v1` event carries `arrival_direction: returning` and
   `external_cycle_confirmed: true`.
2. The source is `resident_primary` or `resident_secondary`, the stage is
   `approach`, the transition is from `not_home` or another external zone
   to `near_home` or recovers an already armed external cycle, and the
   same person's current location remains `ready`, fresh and in `near_home`.
   A direct jump from an external zone or unavailability to `home` is also
   accepted with a confirmed external cycle and current position at home.
   A vehicle event, departure, `near_home -> home` bounce or malformed event
   ends at `BLOQUEADO`.
3. `sun.sun` is `below_horizon`.
4. `vehicle_primary_in_use` is true and the current engine is `on`, **or**
   the manually owned bypass is on and engine communication failed. Expired
   ON, current or old OFF, and automatically owned bypass leave automatic
   activation unauthorized, including for a direct jump to HOME. The final
   gate revalidates engine context to reject loss of evidence between gates.
5. People, sun and physical floodlight state are ready and reconciled.
   Normal activation also requires engine readiness, which only the restricted
   bypass above can waive.
6. The physical floodlight is `off` and has no active-by-arrival marker.
7. Post-shutdown suppression is inactive.

After all gates, the action writes the `security_light_lifecycle_v1`
lifecycle into the `persistent` store: `active_by_arrival`, `on_since`,
`force_off_at`, recent deduplication and `updated_at`. Events blocked by
daylight, readiness or vehicle_primary state leave the floodlight
deduplication slot available.

Only `resident_primary` or `resident_secondary` can trigger lighting. With
current engine `on`, either resident entering `near_home` triggers
evaluation regardless of vehicle location. For residents, `not_home` or
another external zone must arm the return. `unknown` and `unavailable` can
only recover an existing external arming. These recovery transitions are
available exclusively to lighting and stay out of general alarm-disarm
arrivals.

The nearby-stop exception is also limited to lighting. The
`home -> near_home` edge only opens the configurable local cycle (90 min by
default). The flow records the first `on` as departure and accepts only a
later `off`. Another `on` can then represent the return. An `off` snapshot
before the car starts leaves the return unarmed. This keeps the departure
distinct from arrival. The second `on` immediately re-evaluates the person
with current location in `near_home` or `home`.

An arrival event also carries a minimal snapshot of the canonical location
that produced it. If event and context use different links, this monotonic
evidence keeps the gate from reading the previous position for a few
milliseconds and blocking a valid entry into `near_home`.

Recovery carries the snapshot as well, including a jump directly to `home`.
The final actuation boundary revalidates the same evidence. Fixing the first
gate alone previously left the arrival exposed to a race with stale cache.
A newer cache takes precedence and expired GPS stays blocked. The
persisted engine communication failure state is checked on both
re-evaluation and at the arrival gate, even when bypass already had manual
ownership.

If the engine changes to `on` after a resident has entered `near_home`,
the confirmed engine event immediately re-evaluates arrival while that
person's external cycle remains armed and location remains current. When
position has expired, the flow requests a new reading only from that
person's phone and waits for the callback. Current `near_home` permits
re-evaluation. `home`, departure from the radius or another missing
location stay blocked. A snapshot that only repeats engine `on`, or a
resident in `near_home` without an external cycle, cannot recreate arrival.
Valid bypass activation during a verified integration failure performs the
same re-evaluation, even after the temporary 15-minute intent has expired.

`sensor.security_light_last_decision` records the last canonical decision in
Recorder (`turned_on`, blocks for daylight, engine, location or direction, or
`waiting_location_refresh)) with logical roles and timestamps only. Future
backtests can use that reason directly regardless of physical floodlight
state.

The action also calls `switch.turn_on`, notifies residents and starts the
15-minute backstop.

If a resident reaches the `home` stage while the floodlight lifecycle is
still active, the canvas schedules an extraordinary vehicle update 90 seconds
after confirmation of `home`. Only that confirmation starts the deadline,
independently of entry into `near_home` and floodlight activation. When due,
the request bypasses the periodic 30-minute deadline and night pause and
still goes through in-flight call serialization. The `home` confirmation
keeps the light on. Only a new engine `off` observation after activation
can start the shutdown grace period before the 15-minute backstop.

The first cycle that turns on the floodlight, or that would turn it on with an
`unknown`, `unavailable`, stale or unreconciled actuator, records a persistent
notification latch. While the latch is active, later arrivals suppress duplicate
`turn on` and `seria ligado` (would turn on) notices. A confirmed physical
`off` observation releases the latch. `on` retains it even if Zigbee becomes
unavailable immediately afterward.

## Turning the light off and post-arrival confirmation

| # | Condition | Effect |
| --- | --- | --- |
| 1 | Engine OFF with a current observation after activation | `off_grace_seconds` grace period (90 s), revalidated before the effect |
| 2 | Floodlight active for 15 min | Immediate when the backstop expires |

A confirmed transition of `resident_primary` or `resident_secondary` to
`home` schedules `vehicle_refresh_at` 90 seconds later in a separate pending
entry per resident. Only a resident's `home` transition creates the deadline.
The schedule remains valid even during vehicle integration unavailability
because its purpose is to request a fresh reading. A generic lock update
still goes through the 5 s filter. The backstop writes `force_off_at`.
After shutdown, `cooldown_until` prevents turning the light back on for
five minutes. Deadlines are absolute and reconstructed after restart,
independent of any in-memory `delay` on its own.

### Approach for lighting and OFF diagnostics

`near_home` remains the canonical preparation classification at 350 m. The
floodlight requires canonical access distance (`gate_distance_m`) within
`approach_radius_m`. It defaults to 180 m and is adjustable between 30 and
350 m in the lighting policy group. At 350 m, a reading from the 300 m ring
turned on the floodlight during trips through the neighborhood. Private
history over 30 days showed those trips at 205 to 322 m from the access point.
The 180 m limit excludes them, and the gate ring provides a reading at actual
arrival. Confirmed arrival in `home` remains accepted, with its radius at
100 m. Coordinates belong solely to private configuration. Intent outside
the limit remains pending and goes through the same gates again when position
changes. Missing distance blocks approach. The event carries canonical gate
distance through to the final boundary. Partial legacy events may fill in
that distance only from cache for the same observation. A new position
without distance cannot inherit an old distance. The final boundary
revalidates the position. The diagnostic publishes `waiting_approach_distance`
while waiting for the access point.

Each resident keeps their own persistent intent in
`security_light_pending_arrivals_v1` even when another resident approaches.
The singular field remains a compatible selection for replay. If GPS jumps
from approach to `home`, existing intent moves into the recovery window only
after an accepted and confirmed HOME transition for the same person, with a
current observation later than the original. This preserves the return
evidence and bounds the new window by the original deadline. A snapshot
alone, different source, old position or expired intent cannot authorize
promotion. Activation consumes all concurrent intents in that cycle.

OFF requires an observation after `on_since`, with maximum age defined in
`vehicle_signal_fresh_minutes`, no communication failure and no future
timestamp. The reference is the provider's `telemetry_updated_at`, with
`engine_updated_at` as fallback. A context, lock or GPS update alone leaves
engine evidence unchanged. Old OFF cannot authorize activation or end a
cycle that started after the observation.

Shutdown validates the engine independently of `vehicle.ready` because the
aggregate indicator also depends on GPS and inferred vehicle use. Expired
GPS or undetermined usage leave a recent OFF confirmation valid. Unknown
engine state, communication failure and old evidence still block scheduling
and the final effect.

The first valid evidence schedules a 90 s grace period. Duplicates leave the
deadline unchanged. Engine ON or loss of evidence cancels the pending item.
The deadline is persisted and reconstructed after restart, and the final
effect checks the cycle, physical availability and telemetry again. The
15-minute backstop is independent. `SECURITY_LIGHT_OFF_BLOCKED`,
`SECURITY_LIGHT_OFF_SCHEDULED` and `SECURITY_LIGHT_OFF_REQUEST` record reason,
timestamp and age of evidence. `SECURITY_LIGHT_OFF_ACCEPTED` records service
acceptance. Physical relay confirmation is separate. These records exclude
coordinates.

For a manual test, in **11. Teste OFF isolado** run **1: reset**, then
**2: rejeitar OFF antigo** (must leave OFF unscheduled), then **3: OFF novo e
carência**. Wait 90 s and check `SECURITY_LIGHT_OFF_DRY_RUN` with
`simulated: true` and `dispatched: false`. Run reset again afterward. All
state stays in `__test` keys and the device receives no call.
Regressions in `test-security-light-off-policy.mjs` cover old, future and
missing evidence, communication failure, cancellation, duplicates, restart
and backstop. Replay in `test-security-light-flow.mjs` covers the approach
limit, the jump to HOME and preservation of simultaneous per-resident intents.
## Refresh

- Base tick every 30 s, with people and vehicle_primary snapshots.
- For iPhones, iOS geofences and significant location changes produce
  responsive events. The same per-resident coordinator proactively refreshes
  position at 5 min in `near_home` and 10 min in all other situations,
  including `home`. These deadlines measure observation age, independent of
  republishing. A vehicle away by itself cannot request phone location. The
  controls are in `0c. Renovação GPS` and the approach deadline is in group
  `0b` of `localizacao_pessoas`. Validity stays at 15 min. Without a new
  position, the coordinator makes up to three requests at least 60 s apart.
  After three unanswered attempts, missing evidence stays in persistent
  diagnostics and node status, with no push or persistent notice. Best-effort
  requests without new GPS leave connection or permission failure unproven
  and may exhaust retries before position expires. Old notices for this
  condition are silently removed, leaving GPS recovery unconfirmed. Real
  service and connection errors still go to the global observer. An
  actually new and current position resets attempts and pending diagnostics.
  Service acceptance, heartbeats and positions that are newer but already
  expired leave success unconfirmed. After the burst, intervals increase from
  30 min to 1 h, 2 h and at most 4 h to avoid overloading external services.
  iOS/iCloud response remains subject to battery and delivery limits at any
  cadence. The watch for proven arrivals also requests a refresh at 5 min in
  `near_home`, or when engine or bypass becomes valid with expired position.
  It requests only from the corresponding phone. A second attempt follows
  after 1 minute without a new position, even with engine off. Each truly new
  observation restarts this watch, so it can follow a long stop near home.
  Without a response, it sends at most two probes per observation. When
  freshness expires, the canonical decision records `location_refresh_failed`
  once. Service acceptance or the same GPS position still within 15 minutes
  is insufficient for a new callback. Lighting remains blocked with an
  expired position. Ring probes, the watch and the periodic tick share
  deduplication and backoff before Companion/iCloud services, preventing
  concurrent calls. Tests use separate memory, and legacy notice removal ends
  at the central dry-run terminal. For manual verification, use synthetic
  states and reset on the people tab. To advance the clock without waiting or
  affecting production, run `node nodered/tools/test-people-proactive-refresh.mjs`.
  Replay covers 5/10 min boundaries, silent attempts, recovery, logical restart
  and isolation.
- `request_location_update` is best-effort. `public_bindings` schedules the
  mobile notification without waiting for the remote service to finish. Home
  Assistant acceptance leaves new position unproven, and the next cycle
  re-evaluates trackers. A transient disconnection or timeout updates only
  local status without producing a second error in the handler node.
  Unexpected failures still go to the observer from the original service node.
- On iOS, `Sempre` (Always) location permission is necessary. Background
  execution remains subject to iOS scheduling. If a source stops reporting,
  update and open the Companion App on the correct server, confirm
  `Localização Precisa` (Precise Location), `Atualização em 2º Plano`
  (Background App Refresh), `Dados Celulares` (Cellular Data) and
  `Notificações` (Notifications), leave the app running and reset the Push ID
  if it is absent. The dashboard only declares the source healthy again after
  an actual phone callback.
- For vehicle_primary, the policy is visible in `contexto_vehicle_primary`
  in `3. Configuração dos intervalos do veículo` and `4. Política
  visual`. The six numeric injects are the only settings, with 1 min for an
  approach in `near_home` with engine `off`, 5 min with engine `on`, 15 min
  when `not_home`, 30 min for a healthy cycle when both are `home`, and a night
  pause from 0h to 6h for that last condition. To change a value, open its
  inject, edit the number and select `Deploy`. Presence uses the same
  best-location source displayed on the map. Disagreement from a non-selected
  source stays diagnostic. An armed external arrival in `near_home` keeps
  rapid polling after the phone observation expires. Its last position still
  represents refresh intent, bounded by the canonical 90-minute window and
  without authorization for effects. The inter-tab contract carries each
  resident's actual timestamp. Current vehicle proximity can also accelerate
  polling only, while vehicle position gives no floodlight authorization.
  When both residents are currently `home`, the near band ends. An unknown
  engine keeps the 1 min cadence only with an armed external or local arrival,
  otherwise 5 min. Outside that state the vehicle's own recovery uses the away
  interval, even at home outside the night pause. An explicit provider block
  can still impose a longer backoff. The provider's deadline holds through
  cadence changes, and extraordinary and manual commands also wait for
  release. The coordinator, API acceptance and error handling and dashboard
  consume these nodes' results and telemetry directly.
- A confirmed transition by either resident from `home` to `near_home` or
  `not_home` triggers immediate vehicle_primary `force_refresh` independent
  of the periodic deadline. The command wakes the vehicle and fetches new
  state to determine whether the resident is using the car. Replayed events
  are deduplicated, and a real in-flight call remains serialized.
- A confirmed `home` arrival schedules an extraordinary update through the
  same coordinator after 90 seconds, independently of the floodlight
  lifecycle. This update bypasses the normal 30-minute interval and night
  pause. Only `home` schedules this confirmation. Bypass is a named visual
  decision on the lighting tab. The canvas is the sole scheduler for it.
- Node-RED is the sole scheduler of actual wakes. In the Brazilian backend,
  `kia_uvo` in Home Assistant only reads the Bluelink cache every 15 min.
  This poll keeps the car asleep and leaves the native force-refresh
  scheduler unused. Rate-limit responses activate progressive backoff
  from 15 min to 6 h, blocking additional wakes and rereads until the deadline.
  An early release from the provider removes the deadline it imposed. The
  local cadence is re-evaluated, and communication failure clears only with
  fresh telemetry. A later deadline imposed by another protection remains.
- Ring entry or arrival sends the request through a `link out` and `link in`
  pair back to the same persistent coordinator, the only caller of the
  binding for this path.
- A zone change or significant GPS movement requests immediate refresh
  evaluation and flags engine and context as potentially stale. The wake
  still respects the current interval of 15 or 30 min. Reference position is
  persisted only for deduplication. Logs record movement type and rounded
  distance and exclude latitude and longitude.
- The `source_reported_at` heartbeat preserves the source's actual timestamp
  through aliases. It supplies activity diagnostics and leaves
  `location_observed_at` and arrival authorization unchanged.
- Vehicle_primary refresh persists the attempt, next attempt and last
  success. It also persists `request_in_flight` with a conservative lease.
  Home Assistant keeps an additional lock on the private button. This
  coalesces simultaneous inputs and allows at most one call to reach the API.
  Actual failures use 15 min outside the night pause. With both residents
  home, 00:00–05:59 produces no automatic wake. If a call remains unfinished,
  the flow can reread cache with `kia_uvo.update`, wait 15 s, then reevaluate
  telemetry. Identical cache leaves known state valid. If the integration is
  still loading and the service is absent, the flow skips the call, schedules
  a retry in 15 min and allows rereading immediately when entities
  reappear. Success clears attempts and applies the same normal interval.
  The counter saturates at the fifth stage. Persisted `last_request_at` and
  `next_allowed_at` prevent bursts on restart. The floor is reconstructed
  from the last dispatch and extended when the call is accepted. The
  selected deadline starts when the service returns, so the next attempt
  meets the backend's internal floor even when several seconds elapse in the
  call.
- Selecting `Atualizar agora` uses `reason=manual_force` and bypasses the
  automatic deadline. The Node-RED lease and Home Assistant lock continue
  serializing calls. After manual acceptance, automatic scheduling resumes
  in 15 or 30 minutes depending on current presence. The button works during
  the night pause.
- A `public_bindings.call` response confirms only transport. The wake succeeds
  only when `sensor.vehicle_primary_last_updated_at` advances beyond the
  attempt baseline. `401 Unauthorized`, timeout and absence of fresh data
  retain backoff. BR cache polling continues restoring authentication and
  telemetry with the config entry loaded.
- Old `ON` and `OFF` remain reliable only while API communication is
  healthy. `engine_communication_failed` is set on actual call failure,
  including a wake accepted without new telemetry, and cleared only after
  confirmed semantic advancement. During failure, automatic bypass can
  override an old `OFF` to avoid missing arrival lighting.
- The legacy `homeassistant.update_entity` call alongside the
  vehicle_primary refresh still syncs both iPhone trackers, now through the
  explicit `contexto_vehicle_primary -> localizacao_pessoas` contract.
  People entities stay outside the vehicle flow.

When refresh is triggered by someone being away, the distance used to choose
30 s or 60 s considers people's trackers. Viewing both residents as stationary
now leaves GPS valid and avoids a `request_location_update` loop at every tick.

## Restart, persistence and readiness

`nodered/settings.js` keeps `memoryOnly` as the default store and offers the
named `persistent` (`localfilesystem`) store. Only intent and bounded history
opt into it. Current HA entities remain the source of physical truth. The
complete inventory is in
[`SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.en.md`](SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.en.md).
In the container, the explicit path is `/data/context`, covered by the
`./nodered:/data` volume. The settings declare cache and 120 s flush.

```mermaid
flowchart TD
    N[Node-RED startup] --> P[Restaurar lifecycle e histórico persistido]
    N --> H[Ler entidades atuais do HA]
    H --> F[Validar freshness e timestamps]
    P --> R[Reconciliar com estado físico]
    F --> R
    R --> C{people + vehicle_primary + sol + refletor ready?}
    C -->|não| B[Bloquear efeitos físicos e aguardar sinais]
    C -->|sim| D[Publicar contexts ready e retomar deadlines]
```

The `0. Startup / Reconciliação` visual group queries
`switch.refletor_portao_carros` at startup and every 60 s and watches
physical changes.

- Physical `off` with active lifecycle repairs the lifecycle without calling
  a service.
- Physical `on` with inactive lifecycle assumes a manual or unknown origin
  and leaves it on.
- Physical `on` with valid arrival lifecycle restores grace period and
  backstop.
- `unknown` or `unavailable` sets `light_reconciled: false` and blocks both
  turning on and turning off.

A physical reading must have been observed within the last 2 min. If a
recovered deadline expires during unavailability, it is blocked and becomes
eligible to schedule again as soon as a reliable physical query reconciles
state. The original absolute deadline remains fixed.

The first tick occurs after 2 s and converges as soon as HA responds. If HA
and Node-RED restart together, partial snapshots block side effects. If only
one restarts, `outputInitially` events and the periodic cycle reconstruct
the same state. Lifecycle that is corrupt, absurdly far in the future or
older than 24 h is discarded. A cooldown over 30 min is also invalidated.

## Fail-safe

- Unavailable HA, location, engine, lock, sun or floodlight makes the context
  unready, blocking activation, shutdown and new arrival announcements.
- Unavailable Bluelink keeps confirmed context only for later revalidation
  and applies retry backoff.
- An incomplete or old snapshot preserves newer snapshots and remains
  distinct from boolean false.
- Snapshots with the same timestamp and mismatched payloads preserve the
  first and raise a warning. A truly later `ready: false` snapshot takes
  precedence and drops readiness conservatively.
- A manually lit floodlight stays on. Only a lifecycle proven to come from the
  automation permits automatic shutdown.
- Trip and arrival deduplication with a 10 min TTL prevents replay after
  restart and keeps stored deduplication data bounded.

## Visual organization

## Manual engine and arrival test

In `contexto_vehicle_primary`, the manual test group retains cumulative
synthetic state isolated from real entities. Use the following sequence.

1. Run `RESETAR testes do vehicle_primary` to return the synthetic engine to
   `OFF`.
2. Select `Motor sintético do vehicle_primary → ON` or `→ OFF`.
3. Run `vehicle_primary 1/3 → not_home`, `2/3 → near_home` and
   `3/3 → home`.

In `localizacao_pessoas`, the negative sequence `NEG SAÍDA 1/2:
home → near_home` followed by `NEG SAÍDA 2/2: near_home → home (rebote)`
verifies that both events end at `BLOQUEADO: saída/rebote (sem efeitos)`.
The `iluminacao_seguranca` final gate provides a second visible defense
against events without a return direction.

The location steps for either resident and the vehicle preserve the last
selected engine state. The same scenario therefore exercises the
`vehicle_primary está em uso?` gate in `iluminacao_seguranca`. `ON` produces
`in_use=true` with known state and shows
`TESTE: vehicle_primary em uso — gate aprovado`. `OFF` produces
`in_use=false` and keeps arrival pending while the synthetic resident remains
in `near_home`. In `iluminacao_seguranca`, `TESTE: bypass ON (isolado)`
and `TESTE: bypass OFF (isolado)` exercise the switch without changing the
real state. The scenario verifies that old `ON` leaves lighting
unauthorized, that only manually owned bypass can authorize lighting during
an actual communication failure, and that known `OFF` blocks with a
healthy API. The same arrival can remain pending for up to 15 minutes and
be processed again when the sun changes to `below_horizon` or Bluelink
finishes its late update. `test_mode` then passes through floodlight
availability, deduplication and isolated lifecycle, from near_home to
`TESTE FINAL: ações simuladas — nenhum dispositivo acionado`. That terminal
records that the floodlight, two notices and the backstop would run, all with
`simulated=true` and `dispatched=false`, without calling device services.

When the vehicle approach sequence requests a wake or trip update, it also
passes through the coordinator and dispatch guards. In test mode both end at
`Terminal dry-run do vehicle_primary`, with `external_call_sent=false`,
`simulated=true` and `dispatched=false`. The public binding and Bluelink
API stay untouched.

`nodered/tools/manual-test-policy.json` declares manual coverage and safety
exceptions for all Node-RED tabs. A new tab without a strategy, evidence and
matching regression fails `flows:validate`. New or modified tabs must use
`manual_full_dry_run`. This test follows the same logic as production and
branches only at the final boundary to a terminal with no outgoing wires,
declaring `simulated=true` and `dispatched=false`. Flows ineligible for safe
manual replay stay automated and retain the reason in documentation.

Tabs follow `Eventos -> Normalização -> Contexto -> Decisão -> Ação` (events,
normalization, context, decision and action). Departure, accepted return,
recovery and blocking stay in named and visible paths. Rule changes must
keep decisions visible in nodes. Groups delimit each responsibility.
`link nodes` are used only at domain boundaries, from detection to vehicle_primary
actions, for timeout, and for manual tests. The static renderer checks
geometry using the following command.

```bash
cd nodered
FLOW_LAYOUT_DIR=/tmp/security-flow-layouts \
  node tools/render-flow-layout.mjs \
  localizacao_pessoas contexto_vehicle_primary contexto_chegadas iluminacao_seguranca
```

Current acceptance across all four tabs is zero wires over 500 px and zero
wires running right to left.

## Validation

To manually reproduce direct recovery without devices, reset the tests and
keep the synthetic engine `OFF`. Run `not_home`, wait 60 s for external
confirmation and run `near_home`. Then use `resident_primary_invalid_home`
(`unknown -> home`) and select synthetic engine `ON`. With the previously
armed cycle and sun below the horizon, pending recovery must end at
`TESTE FINAL`, with a simulated floodlight and `dispatched=false`. Repeat
after reset without arming the cycle. It must remain blocked. Automated
replays cover both residents, `unknown` and `unavailable`, arming consumption,
event and context ordering and the JSONata expression published on the canvas.

```bash
cd nodered
npm run flows:validate
npm run flows:test-security
npm run flows:test-alarm-arrival
```

`flows:test-security` runs 85 regression scenarios including invalid states,
restart, out-of-order events, concurrency, refresh failure and success,
movement within a zone, symmetric engine `on` and `off`, actual arrival replay
after delayed `off -> on`, preserving `home`, `near_home` and `not_home` with
derived `away`, bouncing on departure and the final direction gate.
`flows:test-security-recovery` adds 48 restart and recovery scenarios.
`flows:test-security-adversarial` adds 23 adversarial cases with a controlled
clock for reconciliation and deadlines. This evidence covers offline replays
of `function nodes` and structural validation. Field validation with iPhones,
the vehicle and Bluelink API is separate.

The `node nodered/tools/test-security-light-return-recovery.mjs` replay covers
48 synthetic scenarios: six startup orderings for both residents, invalid
evidence, daylight, final consumption, cycle closure, competing pending
events and returns after three hours with restart and current, expired or
unavailable engine state. Authorized cases reach the final terminal with
`simulated: true` and `dispatched: false`, with no device or notification
effects. Use this replay to exercise restarts and ordering while residential
Node-RED stays running. Existing manual controls keep using reset and a
separate synthetic context.

Historical backtests must declare window, coverage by source and simulator
assumptions. Counting physical arrivals requires evidence beyond GPS
transitions. Bounces during departure require review. A replay with fixed
historical inputs can only use observed responses to GPS or vehicle requests
and cannot attribute manual floodlight commands. Location evidence and
residential results stay private. Only synthetic regressions are versioned.

### Refresh during a return through the neighborhood

With an armed external cycle, current position outside HOME and distance
within `people_approach_radius_m` (default 1,500 m, range 350–3,000 m), the
coordinator requests position after `people_approach_refresh_seconds`
(default 60 s, range 60–300 s). The controls are in group 0c of
`localizacao_pessoas`. Missing valid distance, presence in HOME or an unarmed
cycle keeps the normal cadence. Probes share deduplication, three attempts
and backoff with other requests. Proximity keeps provider blocks and GPS
freshness unchanged.

This adds opportunities to get a position before arrival. An early notification
requires an observation, and direct jumps into HOME follow the confirmed arrival
message. Notices are independent of transport mode. Service acceptance and
presentation on the phone remain separate.

### Engine reads during nearby stops

The joint command carries each resident's canonical distance. A current
position outside HOME and within `people_approach_radius_m` (1,500 m)
maintains the vehicle polling band even outside near_home: 1 min with
known engine OFF, 5 min with engine ON. Missing distance, expired or
unavailable location leave this band inactive. Both residents in HOME end
the near band. The provider deadline, in-flight call and retry limits still
take precedence. This only changes collection of evidence. Lighting
authorization remains with its gates.

The extraordinary query 90 s after HOME also occurs when engine state is
unavailable or OFF predates arrival. Only a current provider OFF observation
(`telemetry_updated_at`, or `engine_updated_at` when absent) after arrival
and without communication failure can skip the query. A context envelope
update leaves that evidence unchanged. Historical telemetry replay uses only
observed engine states and cannot infer the ON an additional query might
have obtained.

### Safe GPS local return replay

In **12. TESTE GPS local**, run **1: reset GPS**, **2: saída 140 m**,
**3: afastar 320 m** and **4: voltar 240 m**. For the negative case, repeat
reset, departure and outward movement, ending at **NEGATIVO: oscilar 310 m**.
All data stays in `__test` keys. The synthetic engine remains ON with no
intermediate stop. The real night and availability gates still apply. When
ready, the positive case ends at `light_full_dry_run_terminal_v1` with
`simulated: true` and `dispatched: false`. The negative case produces no
arrival. The automated `test-security-light-flow.mjs` covers both residents,
serialized persistence, departure, duplicate, expired or imprecise GPS,
engine OFF, no outward movement, single consumption and manual controls
through to the terminal, with no residential effects.
