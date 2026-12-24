# State and recovery inventory of the security flows

[Português (primary)](SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.md) · [English](SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.en.md)

This inventory covers `localizacao_pessoas`, `contexto_vehicle_primary`,
`contexto_chegadas` and `iluminacao_seguranca`. The architectural rule is:

> Current entities represent physical truth. Persistence represents only
> intent, lifecycle and the temporal history needed for recovery.

The Node-RED default store stays `memoryOnly`. The keys explicitly marked below
use the named store `persistent` (`localfilesystem`). Every timestamp is Unix
UTC epoch in milliseconds; a timezone is applied only to the operational refresh
hours (07:00–22:00, the container's timezone).

In the Docker environment, `settings.js` is at `/data/settings.js` and
explicitly configures `dir: __dirname` + `base: "context"`: the store lives in
`/data/context`, inside the persistent bind mount `./nodered:/data`. The
in-memory cache flushes every 120 s. The directory is created by Node-RED with
the container's user; `/data` was checked as writable. Recreating the container
does not remove the store, but an abrupt crash can still lose the window that
was not flushed.

The consumers `contexto_chegadas` and `iluminacao_seguranca` reject snapshots
with an `updated_at` older than their cache or beyond the future tolerance. Each
consumer and domain keeps in memory at most one warning episode, identified by
reason, received timestamp and cache timestamp: repetitions of the same
observation produce one initial warning and one closing record, with a
repetition count, when another snapshot arrives. After six hours, a new
delivery of the same snapshot expires the episode and starts another warning;
expiry is not recorded as recovery. The record includes only those timestamps
and the domain, without coordinates. This limitation affects only the logs:
messages still go through the arrival, expiry and derived state gates; the
acceptance policy and the physical effects do not change. Since the episode is
transient, a restart may record the first warning again. The cache is also
transient and is rebuilt after the restart, following the rules below; log
deduplication does not guarantee that old observations stop being produced or
that a missing transition is recovered.

A case reproduced by `test-canonical-location-flow.mjs`: the primary source has
a newer observation, but loses GPS accuracy; the alternative source is still
fresh and has reliable coordinates, but its observation is 90 seconds older.
The current selection picks the reliable alternative, while the consumers keep
their newer caches. That choice may repeat a warning until a new reliable
observation arrives. Do not replace the observation with a raw `home` state with
inaccurate GPS nor artificially advance its timestamp: that could authorize a
physical transition without new evidence. Fixing the selection requires
additional proof for every arrival and lighting decision.

## Complete classification

| State | Flow / producer | Consumers | Current storage | Meaning and class | Derivable / transient / physical / intent / temporal | Survives? / destination | Risk if lost | Recovery, TTL and invalidation |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Entities of the four iPhones | HA; read by events/snapshot of `localizacao_pessoas` | normalizer | HA entity and `msg.payload` properties | external physical truth | derivable: no; transient in the `msg`; physical; temporal | HA survives; do not copy to persistence | false arrival from old data | validate `last_updated/last_changed`, GPS ≤100 m and 15 min freshness; stale stays unknown |
| Canonical decision of resident_primary/resident_secondary | selection and visual classification of `localizacao_pessoas` | normalizer, notifications and MQTT publication for dashboards | `canonical_location_decisions_v1` + `canonical_near_home_people_v1` persistent + retained MQTT trackers | single derived decision | derivable; temporal; earlier state needed for the transition | revalidate and replace with the current sources | dashboard and automation diverging or losing the `not_home -> near_home` edge | same visual policy for every consumer; home radius 100 m and near_home 350 m; the 1,500 m technical geofence only wakes iOS and the old inactive fast-refresh radius was removed; freshness 15 min, heartbeat 75 min, material difference 60 s and GPS ≤100 m; the dashboard consumes ready flags |
| Normalized position of resident_primary/resident_secondary | `people_normalize`, after the canonical selection | arrivals, refresh, coordinator, lighting | `people_context_v1` in flow memory and contract/msg | derived snapshot | derivable; transient; not physical; temporal | rebuild; do not persist | decisions with a partial snapshot | rebuild from the canonical decision; reject out-of-order `updated_at` |
| `people_arrival_armed` / `local_excursions` | `people_normalize` | arrival detector | memory + `security_people_recovery_v1` persistent | intent of an external crossing or a local outing | not fully derivable during a restart; temporal | persist | losing an arrival or producing a false catch-up | the external cycle still requires an observation outside; `home -> near_home` does not arm an arrival, but opens for up to 90 min a local outing restricted to lighting; it requires the departure `on`, then `off` and a new `on`; `not_home` ends the local outing and goes back to the external contract; `home` beyond the canonical grace period also ends the outing |
| Paired HOME candidate | current snapshot with a proven external departure | directional event of the same observation | `security_people_recovery_v1.home_arrival_candidates` persistent | limited transfer of the external evidence | temporal | persist for up to `arrival_recovery_minutes` | a snapshot before the event losing the long arrival | a snapshot alone emits nothing; timestamp must match; the event consumes it; expiry, departure and staying home invalidate it |
| People arrival dedupe | `people_normalize` | `security.arrival.v1` publisher | `security_people_recovery_v1.recent_arrivals` persistent | temporal history | transient; idempotence intent; temporal | persist for 10 min | duplicated arrival, light, trip or disarm | key origin/stage/state/timestamp; prune >10 min, invalid type or future >60 s; map limited by the window |
| Reservation and dedupe of arrival notices | `notificacoes_chegadas_residentes` | notify of both residents | persistent in `resident_notification_delivery_v4`, with a separate receipt (`:short` suffix) for the extra short-trip notice; tests only in memory | Home Assistant acceptance and call idempotence per recipient | partly derivable; temporal | persist acceptance; the reservation expires | duplicated call after a restart or concurrent retry | the arrival contract already carries the external cycle; each event fans out visually to `mobile_primary` and `mobile_secondary`; the origin/stage/timestamp key has a 10 min visual TTL, but acceptance and retry are isolated per recipient; v3 is migrated keeping only the recipient that existed before |
| Active location refresh per resident | `people_refresh_decide` | Companion App + Find My/iCloud through a private binding | `security_people_location_refresh_v2` persistent; `__test` only in memory | independent cooldown, attempt and semantic confirmation per resident | not physical; intent/temporal | persist production; isolate tests | location storm, requests to the wrong resident, an old cache promoted to a new position or service acceptance mistaken for an observation | only the stale resident is selected; 30 min cooldown per resident (max. 2/h); the request goes in parallel through Companion and iCloud; the iCloud route forces a Find My query and uses the `timeStamp` of the returned coordinate, rejecting `isOld`, instead of the time HA republished the state; success is only confirmed when `updated_at` advances; the vehicle refresh only reevaluates the same policy; a stationary stay at home with a heartbeat of up to 75 min does not trigger recovery; future >60 s is invalid |
| vehicle_primary location, engine and lock | HA/Bluelink; events/snapshot | radius visual classifier → `vehicle_primary_normalize` | HA entities, `msg.payload` and last state in `canonical_near_home_vehicle_v1` persistent | external physical truth + derived decision | partly derivable; physical; temporal | HA survives; reclassify from the current sources | false trip or false ending | location 30 min; engine/lock 5 min; same home/near_home radii of the single policy; unknown/stale does not become false |
| `vehicle_primary_context_v1` snapshot | `vehicle_primary_normalize` | coordinator, lighting, refresh | flow memory and contract/msg | derived snapshot | derivable; transient; temporal | rebuild; do not persist | undue gate or old snapshot | rebuild from the entities + confirmed context; `updated_at` monotonicity |
| Confirmed `vehicle_primary_in_use` | `vehicle_primary_normalize` | arrival, trip, lighting | memory + `security_vehicle_primary_recovery_v1.in_use` persistent | trip intent/context, not physical truth | partly derivable; temporal | persist the confirmation, publish only after revalidating | a stale engine `off` ending a trip | fresh `on` confirms true; fresh `off` + home confirms false; persisted true + fresh position outside confirms true; otherwise the contract publishes null/pending; confirmation TTL 24 h |
| Trip lifecycle | `vehicle_primary_normalize` | observability and post-arrival update | `trip_active`, `trip_started_at` in `security_vehicle_primary_recovery_v1` persistent | history/intent | temporal; partly derivable | persist | trip duplicated/ended by absence | recovery keeps the evidence while stale, but the current contract publishes `trip_active: false` while `in_use` is pending; TTL 24 h since the last confirmation |
| `vehicle_primary_arrival_armed` | `vehicle_primary_normalize` | arrival detector | memory + recovery persistent | external crossing lifecycle | partly derivable; temporal | persist | losing/duplicating an arrival | only a later observation in the external zone or the directional external edge `-> near_home` arms it; the departure edge itself and distance alone never arm; departure and bounce without an external cycle are blocked; a confirmed return consumes the armed state |
| vehicle_primary arrival/trip dedupe | normalizer and `vehicle_primary_arrival_actions` | wake and trip info refresh | persistent keys | temporal idempotence | transient; temporal | persist 10 min | duplicated wake/trip refresh | origin/stage/event key; TTL 10 min; overwritten on the next event |
| Bluelink retry/cooldown | `vehicle_primary_refresh_decide`/ack | refresh button | `security_vehicle_primary_refresh_v1` persistent | temporal intent | not physical; temporal | persist | storm or a retry never resumed | 5 min interval only with a resident `near_home` and location ready, 15 min with a resident confirmed outside or during recovery of unavailable location, and 30 min with both confirmed home; a stale `near_home` never speeds up the car; with both home there is a pause 00:00–05:59; a `home` arrival with the floodlight active and the engine still `on` goes past deadline/pause to confirm the final state; the counter saturates at five; acceptance anchors the interval and an absurd deadline is discarded |
| `refresh_cycle_id` and `refresh_pending` | visual cycle track in `contexto_chegadas` | snapshots/refresh | flow memory and `msg` | transient coordination | derivable; transient; temporal | discard | incomplete cycle | 30 s schedule; a cycle in flight is coalesced for 10 s; explicit recovery promotes the intent; after the exact limit it opens a new epoch; requires answers from both snapshots of the same cycle |
| Coordinator people/vehicle_primary caches | received contracts | joint policy/output | flow memory | derived snapshot | derivable; transient | rebuild | old overwriting new | switches accept the first snapshot even without a timestamp and then require a monotonic `updated_at`; future >60 s and out of order are rejected; a derived change at the same timestamp is accepted; an exact duplicate does not change the cache |
| Arrival notices to the residents | `security.arrival.v1` from the canonical lifecycle → fan-out → reservation/dedupe per recipient → notify | user | `resident_notification_delivery_v4` | external event/side effect | temporal | persist acceptance and attempts per recipient | a notification lost on one of the phones, a direct arrival at home or a duplicated call after a restart | accepts `approach` and `home`, requires `returning` and a confirmed external cycle; sends the same arrival to `mobile_primary` and `mobile_secondary`, asks for sound and `time-sensitive` level; the service's acceptance does not prove display on the device; no raw tracker feeds this tab |
| Pending lighting arrival | canonical resident arrival event after the visual direction gate | context merge and switch-on gate | `security_light_pending_arrival_v1` and `security_light_local_excursion_v1` persistent | replay intent | intent; temporal | persist for up to 15 min; local outing for 90 min | losing the switch-on while Bluelink, context or the sun converge | the external event carries a minimal snapshot of the canonical location so the entry is not lost by a race between links; the external path requires a confirmed return and a current location in `near_home`; the local path requires `home -> near_home`, an initial `on`, a later `off` and a new `on`, and accepts a current location in `near_home` or `home`; both go back through the same night, engine/bypass, availability, dedupe and cooldown gates; the local path reaches neither notices nor the alarm; a partial startup keeps the limited evidence; only the final boundary consumes the cycle; replay revalidates the canonical cycle |
| `sun_below_horizon`/`sun_ready` | HA event in `iluminacao_seguranca` | light/readiness gate | flow memory | mirrored/derived external truth | rebuildable; physical/temporal | rebuild; do not persist | switching on in daylight | `outputInitially`; a valid boolean is required |
| Physical floodlight state | `switch.refletor_portao_carros`; query/event | reconciler, gates, off | HA entity + observed state/instant in memory | external physical truth | physical; temporal | query every 60 s and on events; do not persist as truth | turning off a manual action or presuming off | only `on/off` reconcile; a future/out-of-order read and an observation older than 2 min block actions |
| Floodlight lifecycle per arrival | `light_mark_active` | recovery, off and gates | `security_light_lifecycle_v1` persistent | the automation's intent | not physical; temporal | persist | losing authorship and timers | v1 structure, TTL 24 h; requires coherent `on_since` and `force_off_at`; compared with the physical switch |
| `on_since` / `force_off_at` | `light_mark_active` | delay and recovery | persistent lifecycle + `msg.delay` | temporal backstop | intent; temporal | persist | light staying on after a restart | 15 min deadline; expired while offline triggers an immediate reevaluation; invalid discards authorship |
| `vehicle_refresh_at`, reason and source | `home` confirmation of each resident | recovery and extraordinary update of vehicle_primary | `resident_home_refresh_v2` persistent, with one record per resident | temporal confirmation | intent; temporal | persist | a second arrival overwriting or cancelling the first one's deadline | independent 90 s deadline from each `home` confirmation, never from `near_home`, from the switch-on or from the vehicle's `home` position; independent of the floodlight lifecycle and can be scheduled even with the car integration unavailable; on expiry it revalidates only the matching resident and forces a refresh through the coordinator; the confirmation does not turn off directly and cancels if that origin's condition went away |
| `cooldown_until` | `light_turn_off_if_active` | switch-on gate/reconciler | persistent lifecycle | temporal suppression | intent; temporal | persist | switching on again after a restart | 5 min deadline; expired is cleared; future >30 min is invalid |
| `light_reconciled` / `security_light_ready` | reconciler | arrival preparation/recovery | flow memory | derived readiness | derivable; transient | rebuild | a side effect during a partial startup | true only with people, vehicle_primary, sun and physical switch ready, including a physical observation in the last 2 min |
| Deadlines living in the `delay` nodes | mark/evaluate/recovery | final off | runtime/message | transient execution | derivable from the absolute deadlines | discard and rebuild | a lost timer | startup republishes the remaining time; the final off revalidates deadline and condition |
| Context/arrival/refresh `msg` | domain producers | links/consumers | Node-RED message | transient transport | derivable/event; temporal | do not persist | replay or wrong order | versioned contracts, timestamps, origin/reason and dedupe at the boundaries |
| Physical services (turn_on/off, notify, wake, trip refresh) | action nodes | HA/devices | external side effect | action, not internal state | physical/external | never persist as if executed | duplicated action | readiness + physical state + dedupe + specific ack/cooldown |

No `global context` or `node context` is used in these four flows. `node
context` also does not keep timer handles; the `delay` nodes are only means of
execution and can be rebuilt. The `msg` properties are not a source of truth
after the message ends.

## Startup ordering and convergence

The location snapshot contains both residents. The classification emits one
`location_update` message for each canonical transition found, even when the
snapshot was requested by the other resident or by the periodic refresh. All of
them go through the same direction, freshness, external cycle and dedupe gates;
the classification sends no notices and does not authorize the floodlight
directly. Paired callbacks without change do not repeat the arrival. The
finalizer keeps state deltas of the other resident already confirmed during
concurrent processing.

The replay in `test-canonical-location-flow.mjs` covers the three snapshot
origins, individual and simultaneous arrivals, repeated callbacks, the `home`
confirmation used by the 90 s refresh and the notice to the opposite recipient
up to the dry-run terminal. No push or real equipment is triggered by that
test.

Out-of-order people snapshots are discarded before updating the caches. Notice
deduplication reduces noise, but does not identify which input produced the
late snapshot. To find the origin, correlate in a short window the logical
`source`, the trigger type, the refresh cycle and the difference between
`incoming_at` and `cached_at`, without recording a physical entity, coordinate
or complete payload. Only change the producer after reproducing that order in
an isolated test.

| Order | Behavior |
| --- | --- |
| HA operational, Node-RED restarts | restores intent, reads the switch after 1 s, asks for snapshots after 2 s, revalidates and resumes deadlines |
| Node-RED operational, HA restarts | entities become unavailable, readiness drops; the reconnection's initial events and the periodic tick converge again |
| Both restart together | persistence can be read, but no effect is released before current entities and the physical switch are ready |
| Node-RED before HA | queries may fail/return unavailable; the conservative policy waits for reliable events |
| HA before Node-RED | startup reads the current state right away; an old snapshot does not beat a new read |

## Limitations and residual risks

- iCloud freshness uses the coordinate time reported by Find My and rejects the
  `isOld` mark; for the other sources it measures the observable change exposed
  by the integration. That still does not prove physical presence without
  provider error.
- A floodlight switched on by another automation cannot be told apart from a
  manual switch-on; both are conservatively kept when there is no valid
  lifecycle.
- `localfilesystem` flushes periodically, configured at 120 s. An abrupt power
  loss right after a transition can still lose the last write; physical
  reconciliation keeps that from turning into a critical action.
- The daily trips sensor remains the external source of the final history; the
  persisted lifecycle avoids duplication, but does not replace `/tripinfo`.
- The pending confirmation of the separate `alarme_desarme_chegada` flow stays
  in memory; the persistent dedupe of `security.arrival.v1` keeps it from being
  recreated on restart, but a confirmation already open is not resumed.
