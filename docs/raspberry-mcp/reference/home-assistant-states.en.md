# Home Assistant state through the MCP (read-only)

[Português (primary)](home-assistant-states.md) · [English](home-assistant-states.en.md)

Eva reads the **live** value of a fixed set of Home Assistant status entities
through the `ha_states_read` tool, with no browser, no password and without
depending on any computer being on. It closes the gap between reading a panel's
configuration (YAML through the catalog) and knowing the value measured now.

Each row carries `state`, `unit`, `last_changed`, `last_updated`,
`last_reported`, `measured_at` (the sensor's last report, even without a value
change), `age_seconds`, `available` (false for `unavailable`, `unknown` or a
missing entity) and `collection_error`. Without `entity_id` it lists all; with a
registered `entity_id` it reads only that one.

The age of an `input_boolean` measures since the last change, not the last
measurement. `input_boolean.nodered_runtime_incident` only changes when
Node-RED goes down or comes back (automation on `nodered/status` in MQTT). So
`off` with an age of days means "no incident since then", not old data. The
proof that the flows are running now is `nodered_admin_read` with
`view=runtime` and a null `collection_error`.

## v5: coverage of the whole house (`view: coverage`, 04/12/2026)

The owner's request: know what Eva sees, what it does not see and why, entity by entity.
`view: "coverage"` returns one row per entity from the registry and the live states,
without opening new domains or attributes.

- Each row: `entity_id` (or `null` when withheld), `domain`, `integration` (MQTT with a
  Zigbee2MQTT `unique_id` becomes `zigbee2mqtt`), `area`, `function` (`device_class`),
  `dependencies` (cloud, local network, Zigbee radio or local), `read_path`, `status`,
  `reason`, `state`, `reported_at` and `report_age_seconds`.
- `read_path`: `ha_states_read`, `ha_states_read_by_exact_id` (Zigbee bulbs),
  `ha_entities_read`, `coverage_state_only` (camera: state only, no image, audio, URL or
  token) or `none`.
- `status`: `observed`, `no_recent_report` (no report for more than 24 h), `unavailable`,
  `unknown` and `out_of_scope`. `reason` uses the nightly review's reasons and also
  `control_denied_entity` (denied in the control tool's code),
  `disabled_in_home_assistant`, `not_in_live_states` and `pending_nightly_review`.
- Withheld: with `presence`, `personal_content`, `trip_content`, `physical_identifier`,
  `network_identifier`, `private_name`, `duplicate_alias` or `invalid_entity_id` the row comes
  out without `entity_id` and without state; `withheld_ids` gives the count. The same rule
  applies to an entity that only exists in the registry, without a live state.
- The three work computers only return values the broker foresees for each field, in every
  view. Any other text becomes `unknown` in the state and `null` in the attribute.
- `totals`, `by_domain` and `by_integration` count the whole set, not just the page.
  `domain` accepts any domain in this view, and `status` filters. Pages with
  `page_size`/`offset` and the same `capture_id` while the set and the filter do not change.
- `status` is only accepted with the view and never with `entity_id`/`entity_ids`.

Sources: the broker also mounts, read-only, `core.device_registry` and
`core.area_registry`, and reuses the installed `classify` of the nightly review
(`/usr/local/lib/raspberry-eva-exposure`) and the lights broker's domain policy, so as not
to keep a second rule. `MemoryMax` went to 96 MiB. Installation, check and rollback:
`scripts/raspberry-mcp/ha-states/upgrade-coverage-runs.py` (`prepare`, `apply`, `verify`,
`rollback`), the same operator that installs `infrastructure_read view=automation_runs`
([incident observation](incident-observation.md)) and the answer limit of
`ha_entities_read` ([lights](household-lights.en.md)).

## v4: Zigbee bulbs and switches by ID (04/12/2026)

The owner's request: Eva needs to check whether a flow triggered the right bulbs, and the
automation's last decision does not prove the triggering.

- `entity_id` or `entity_ids` accept `light.*` and `switch.*` **only** when the Home
  Assistant entity registry ties the entity to a Zigbee2MQTT device (`unique_id`
  `0x<ieee>_..._zigbee2mqtt`, platform `mqtt`, not disabled). Any other gets
  `entity_not_registered`; the gate relay gets `zigbee_actuator_denied`.
- These domains never enter the policy or the listings: `domain: switch/light` is refused,
  and a bulb ID cannot come with `domain`, `search` or `offset`.
- Each row carries `entity_id`, `label`, `state`, `available`, `last_changed`,
  `reported_at`/`report_age_seconds` (when Home Assistant got the value), `origin`
  (`zigbee2mqtt_device_last_seen`), `zigbee_device_type`, `device_last_seen_at`/
  `device_last_seen_age_seconds` (last radio contact persisted by Zigbee2MQTT),
  `confirmation` and `confirmation_reason`.
- `measured_at`/`age_seconds` are the device's radio contact, filled only with
  `confirmation: device_contact_recent`: state `on`/`off`, contact at most 1,500 s ago
  (active availability timeout of 10 min + margin) and at or after the instant of the last
  state change (5 s tolerance). Otherwise they stay `null` and `confirmation_reason` says
  why: `device_unavailable`, `device_contact_stale`, `device_last_seen_missing`,
  `no_device_contact_since_state_change`, `zigbee_device_not_in_database`,
  `zigbee_database_unavailable`, `entity_missing_in_home_assistant` or
  `home_assistant_unreachable`.
- Home Assistant's `last_reported` never counts as physical confirmation: a cache
  republished by Zigbee2MQTT or a Home Assistant restart moves it without the device
  talking. `confirmation_scope` reminds that the contact proves the radio answered after
  the change, not a reread of the `on`/`off` attribute.
- The persisted `lastSeen` value may lag behind Zigbee2MQTT's memory; it is a lower bound
  of the last contact.
- To know whether a flow **triggered** a target, compare the command time with
  `last_changed` (change to the expected state) and `device_last_seen_at`. "It is on now"
  is `state: on` with a recent confirmation; "the flow turned it on" also requires the
  change at the command time.

Sandbox: the unit mounts only two files, read-only, in `/run/ha-states-sources`
(entity registry and `zigbee2mqtt/database.db`); the rest of the checkout stays
inaccessible. Installation by compare-and-swap with
`scripts/raspberry-mcp/ha-states/upgrade-zigbee-actuators.py` (`prepare`, `apply`,
`verify`, `rollback`); only `daemon-reload`, without restarting a service. An MCP
connection opened before the deploy keeps the old route until it reconnects (see
[renewing the catalog](../../EXPOSICAO_ENTIDADES_EVA.en.md#refresh-the-catalogue-after-changing-a-tool)).
The rest of the Zigbee inventory stays in `zigbee_devices_read`.

## v3: honest freshness, meaning and pages (29/11/2026)

Eva's request: separate the query time, the last report time and the valid measurement
time.

- `reported_at`/`report_age_seconds`: when Home Assistant last got the entity
  (`last_reported`, or `last_updated`), even if the value is `unknown`.
- `measured_at`/`age_seconds` only exist when the value is valid. With `unknown`,
  `unavailable` or a missing entity, they stay `null` and `age_basis` is `no_valid_value`.
  The query time (`observed_at`) never replaces the measurement.
- `age_basis: home_assistant_last_report` says the age comes from the last report (sensors
  that report without changing the value keep a low age). `last_changed` shows since when
  the value has been the same.
- `device_class` on every row and, in `binary_sensor`, `meaning` with what `on`/`off`
  means in Home Assistant. Examples: `lock` `on` = `unlocked`; `door`/`window` `on` =
  `open`; `connectivity` `on` = `connected`.
- Pages: `page_size` (default 150, up to 300; a 300 page covers the whole exposed set in a
  single capture), `offset`/`next_offset` and `capture_id` (changes if the set or the
  filter changes between pages). `entity_ids` reads up to 50 exact entities.
- The curated seed now exposes the diagnosis of the Creta's update coordinator
  (`sensor.vehicle_primary_refresh_coordinator`): health, stage and failure class, last
  request and success, next attempt and the age of the cache and the data.

## v2: list reviewed every night (29/11/2026)

Since v2, the policy is no longer a fixed list of 23 entities: the `eva-exposure` stage of
the nightly update regenerates it with an expose-by-default rule, and the rules live in
[entity exposure for Eva](../../EXPOSICAO_ENTIDADES_EVA.en.md). Changes in v2:

- Readable domains: `sensor`, `binary_sensor`, `input_boolean`, `update`, `weather`, `sun`,
  `input_number`, `input_select`, `input_datetime`, `calendar`, `todo` and `event`.
  Person, tracker, zone, lock, alarm and camera stay refused in the code.
- The route has no fixed list (`entity_id` follows the domain pattern). Without
  `entity_id`, the listing reads every state in one call, accepts the `domain` and `search`
  filters and brings up to 150 rows, with `total`, `truncated` and the count per domain.
- With `entity_id`, `calendar.casa` brings the events of the next 14 days (title, start and
  end; no location or description) and `todo.shopping_list` the open items. The list comes
  from the broker's only POST, the read-only `todo/get_items`.
- Short values accept accented letters and small lists (for example the options of an
  `input_select`).

The text below describes v1 and still applies to the row format, attributes and
credential.

## What can be read (v1)

The root policy (`/usr/local/lib/raspberry-ha-states/policy.json`, source in
`scripts/raspberry-mcp/ha-states/policy.json`) lists the entities of the **Saúde** (health)
tab of the System panel: health, load, memory, disk, temperature and uptime of the
Raspberry; internet, VPN, Zigbee and Tuya; the Node-RED incident; the three copy results
(Git, external, tested restore) and the HA backups; pending updates; batteries.

- Only the `sensor`, `binary_sensor`, `input_boolean` and `update` domains can be
  registered. Alarm, locks, gate, people and location stay out: besides being actionable,
  their state reveals who is at home.
- Attributes only come out when the policy lists them for the entity (for example,
  `freshness` and `last_confirmed_at` of the copy results; versions of the updates;
  `unstable_components` of the Zigbee network), and only as short machine values. Free
  text becomes `[withheld]`; `friendly_name` and other attributes never come out.
- The broker only does `GET /api/states/<entity>`; there is no path to call a service. It
  uses the token of the Home Assistant non-administrator user already used by the lights,
  delivered by systemd (`LoadCredential`).

## Path

```
connector -> frontend raspberry-mcp@ -> maintenance-entry.mjs
  -> private-content-route.mjs (v4) -> states-route.mjs
  -> /run/raspberry-mcp/ha-states.sock -> raspberry-ha-states@.service
  -> Home Assistant REST on localhost
```

`private-content-route.mjs` goes from v3 (lights + the Codex account) to v4, which also
wraps the state route. `maintenance-entry.mjs`, with a pinned hash, does not change, and no
service is restarted: the frontend loads the route on every connection.

## Install, check and roll back

Reviewed root operator `scripts/raspberry-mcp/ha-states/install.py` (`prepare`, `apply`,
`verify`, `rollback`), one invocation per verb and no automatic repetition. `prepare`
requires the exact bytes of the v3 route; `apply` keeps those bytes next to the operator;
`verify` checks files, the v4 route, the socket and a real read of the 5-minute load.
`rollback` disables the socket, restores v3 and removes the new files.

Tests: `scripts/raspberry-mcp/ha-states/test_broker.py` (policy without actionable domains,
value with time and age, unavailable, withheld attributes and free text, refusal of an
unregistered entity without reading anything, Home Assistant down) and
`states-route.test.mjs` (list equal to the policy, refusals), run by
`scripts/raspberry-mcp/ha-states.test.mjs`.
