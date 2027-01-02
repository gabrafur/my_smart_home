# Entity exposure for Eva

[Português (principal)](EXPOSICAO_ENTIDADES_EVA.md) · [English](EXPOSICAO_ENTIDADES_EVA.en.md)

Eva (the owner's AI assistant) reads the house through the MCP tool `ha_states_read` and
controls devices through `ha_entities_read`/`ha_service_call`
([household lights and actions](raspberry-mcp/reference/household-lights.en.md)). This guide
defines **what she can read** and how that list keeps itself current.

## Default rule: expose

Every entity of a readable domain is exposed **unless** a rule keeps it out. A new Home
Assistant entity (device, integration or sensor) joins Eva's list at the next nightly review,
with no repository change.

The executable rules live in
[`scripts/raspberry-mcp/eva-exposure/rules.json`](../scripts/raspberry-mcp/eva-exposure/rules.json).
That file is the part of this document the nightly review executes. A test
(`test_reconcile.py`) fails when a reason, domain or allowed list exists in one and is missing
from this guide or the Portuguese one.

### Readable domains

`sensor`, `binary_sensor`, `input_boolean`, `update`, `weather`, `sun`, `input_number`,
`input_select`, `input_datetime`, `calendar`, `todo` and `event`.

Actuating domains (light, switch, air conditioner, TV, cover, vacuum, lock, alarm...) already
show their state in `ha_entities_read`, so the read review marks them
`controlled_by_ha_entities_read`.

Read-only exception: Zigbee lights and switches (`light`/`switch` bound to a Zigbee2MQTT device
in the registry) can be read by exact id in `ha_states_read`, timed by the device radio contact.
They never enter the policy or any listing; see
[Home Assistant state v4](raspberry-mcp/reference/home-assistant-states.md).

To see what stays out, per entity and with the reason, use `ha_states_read view=coverage`
([v5](raspberry-mcp/reference/home-assistant-states.md)). The view only counts and explains;
it exposes nothing these rules withhold.

### Text content

Calendars and lists carry free text. Only two are exposed, and the review never adds others:

- `calendar.casa`: with `entity_id`, Eva gets the next 14 days of events with title, start and
  end only. Location and description never leave.
- `todo.shopping_list`: with `entity_id`, Eva gets the open items (title, status and due date).

### What stays out and why

| Reason | What it covers |
| --- | --- |
| `presence` | `person`, `device_tracker`, `zone`; phone, watch and earbud sensors (`iphone`, `ipad`, `airpods`, `apple_watch`, `watch_`, `_phone`, `pixel`, `galaxy`, `mobile_app`); location, distance and heading (`_location`, `_geocoded`, `_distance`, `_latitude`, `_longitude`, `_direction_of_travel`, `_zone`); any sensor of the same device as a `device_tracker`, except the vehicle (`vehicle_primary`) |
| `personal_content` | Calendars and lists other than the two above |
| `trip_content` | Car trip summaries (`_trip_info`, `_trips_m`), which may name places |
| `physical_identifier` | VIN, serial number and MAC (`vehicle_identification_number`, `_serial_number`, `_mac_address`) |
| `private_name` | Work computer other than the three curated ones (`work_computer`): its name may tell where the owner works |
| `network_identifier` | IP address (`_ip_address`) |
| `raw_internal` | Raw metrics and learned IR codes (`_metrics_raw`, `_raw`, `_ir_code`, and the raw facts of the collectors, which Node-RED sums up (`ai_connections_facts`, `claude_usage_facts`) |
| `telemetry_noise` | Internal Codex and RTX telemetry (`codex_`, `rtx_`); the Codex account has its own tool. Numeric copies of the Claude usage (`claude_week_`, `claude_session_`, `claude_tokens_`): Eva reads all of it in `sensor.claude_usage` |
| `cloud_duplicate` | Old energy meter readings from the cloud (`kws_306wf_t1_total_power`, `kws_306wf_t1_supply_frequency`): power stays at 0 while the house consumes. Eva reads those of the local meter |
| `duplicate_alias` | Entity under the car's old name when the same one exists with the `vehicle_primary` role |
| `stale_unavailable` | Unavailable for more than 7 days (dead integration) |
| `controlled_by_ha_entities_read` | Actuating domains, read through the control tool |
| `administration` | Automations (`automation`) |
| `side_effect` | `notify` and `tts`: calling them is acting |
| `assistant_internal` | `conversation`, `ai_task`, `stt`, `wake_word` |
| `free_text` | `text` and `input_text` |
| `raw_device_protocol` | `infrared` |
| `image_privacy` | `camera` and `image` |
| `domain_not_readable` | Any other domain, until it gets a rule |
| `invalid_entity_id` | Id outside the pattern the broker accepts |

Beyond the rules, the broker has a floor in code: only the readable domains above pass. A
policy naming a person, tracker, lock or alarm is refused as a whole.

### Curated seed

[`scripts/raspberry-mcp/ha-states/policy.json`](../scripts/raspberry-mcp/ha-states/policy.json)
remains the seed: its entities keep their curated label and attributes (backup results, Zigbee
network and coverage, firmware versions...). The others use `friendly_name` as the label and
the attributes allowed for their domain (for example weather temperature and humidity, update
versions).

## What every new item must deliver

Owner's decision, 2026-12-31: what the house shows, ChatGPT Dots (Eva) and Claude Duet must also read and
explain correctly. An item with a device, dashboard, flow or notice only ends when:

1. **State.** The producer publishes an entity with its own state, which tells normal, problem and no
   reading apart. No reading never becomes normal.
2. **Reason and time.** Reason, counts and times go out as simple attributes: short text, number or date.
   Lists and objects serve the dashboard only, because the MCP reading does not deliver them.
3. **Label.** If the state alone is not enough, the entity joins the curated seed with a Portuguese name and
   up to 12 attributes. Names of people, places, IPs and identifiers stay out.
4. **Command.** A new actuator has a written decision: whether the MCP may operate it, with which
   confirmation and which check afterwards. Never a gate relay.
5. **Proof.** With the normal, the problem and the no-reading case, the answers of Eva and of Duet match the
   dashboard in value, reason and time. An item with nothing new to read records that in its evidence.
6. **Record.** Guide, memory and, when the capability is new, both READMEs change together, in Portuguese
   and English.

Duet can only pass the proof after [diagnostic parity](raspberry-mcp/remote-connector.en.md#diagnostic-parity-with-dots).
Until then, check with Eva and leave the Duet part pending, without closing the item.

## Router: presence by the owner's decision

The `presence` rule above still applies to Home Assistant entities. The router's own tool
(`router_read`, [reference](raspberry-mcp/reference/router.en.md)) is an exception the
owner authorized on 2026-11-29: the client list shows every device by name, including
phones, watches and tablets. Eva can therefore tell who is connected at home and since when.

MAC and IP stay out (`client_id` is a pseudonym). The Home Assistant `sensor.roteador_*`
entities go through the nightly review like any other sensor.

## Maintenance, proof and coordinator firmware (2026-12-05)

- New `infrastructure_read` views: `mqtt_probe` (isolated functional MQTT check), `flow_proofs`
  (alarm, gate notice and Zigbee monitor against the Recorder) and `restore_linkage` (backup
  fingerprint against the restore-test fingerprint). None exposes images, credentials or message
  content.
- `collector_recovery` is the only autonomous maintenance: it recovers read-only collectors with a
  plan, limits and a post-test ([reference](raspberry-mcp/reference/collector-recovery.md)).
- Zigbee coordinator firmware: the owner authorized Eva to request the update through
  `input_button.zigbee_coordenador_atualizar_firmware` (package
  `homeassistant/packages/zigbee_coordinator_firmware.yaml`). The button only records the
  request: the Node-RED `atualizacoes_diarias` flow decides, with the same freshness, dedupe and
  in-progress gates as the automatic firmware path, and the authorization is valid once for 40 min.
- The PC action is now named `workstation_primary` (logical role, no alias).

## Nightly review

```
atualizacoes_diarias (Node-RED, 06:50)
  -> /opt/request-host-update-stage.sh eva-exposure
  -> host cron: process-update-stage-request.sh eva-exposure (maintenance lock)
  -> run-daily-host-update.sh eva-exposure
  -> sudo -n /usr/local/sbin/smart-home-eva-exposure-reconcile   (no arguments)
  -> /usr/local/lib/raspberry-eva-exposure/reconcile.py + rules.json + pinned.json
  -> /usr/local/lib/raspberry-ha-states/policy.json   (only when changed)
```

- Reads every Home Assistant state once, applies the rules and validates the generated policy
  with the broker itself before writing.
- **Fails closed**: Home Assistant down, fewer than 100 states, an invalid policy or a mass
  removal (more than 40 entities and more than 30% of the list) keep the previous policy and
  the stage fails with a static reason.
- Node-RED receives one line of counts and reasons
  (`exposed=… added=… removed=… excluded=… changed=… excluded_by_reason=…`), plus the two
  facts of the [notice subscription](#notice-subscription-expiry). Added and
  removed ids stay in `/var/lib/raspberry-eva-exposure/last-run.json` (root, 0600), with the
  previous policy in `previous-policy.json`.
- A failure raises the tab alert (global observer). A success only updates the node status.
- The broker rereads the policy on every request and the MCP route has no fixed list, so
  nothing is restarted.

### Notice subscription expiry

Eva receives the house notices only while she has a valid subscription. The same nightly line
carries `subscriptions_active` (how many subscriptions are valid now) and
`subscription_expires` (the nearest expiry, in Unix seconds). It carries no id, address or
secret. Node-RED does not read that database, which belongs to the events service, so the
host helper reads only these two facts.

At 09:00 and on startup, together with the VPN key check, the `atualizacoes_diarias` tab decides:

| Situation | Notice to the owner |
| --- | --- |
| 30, 14, 7, 3, 1 or 0 days left | once per band and date; returning to the same band with the same date restores the notice without a push |
| No valid subscription | once, critical severity |
| More than one valid subscription | once |
| Data missing or older than 36 h | once |
| The subscription is valid again | removes the notice, without a push |

The bands and the 36 h limit are in the group's `PARÂMETRO` node. The flow only warns: it does
not renew or change the subscription. The alert does not prove that Eva received or processed
the notices.

Test: use RESET and then L1 to L5 in the subscription test group. L1 raises no alert:
with a clean TESTE state it only asks to remove an open notice. L1 to L5 reach the shared dry-run, without a push.

When installing, update the host helper first and the flow second. Without a first reading the
flow waits 36 h before warning. If the stored reading is lost or ahead of the
clock, an open warning stays. After 36 h it becomes “subscription not checked”, and only a
valid reading removes it. On a host that already has the nightly review, `install.py`
refuses to install over it: replacing `reconcile.py` needs its own administrative plan.

### Test and operate

- **TESTE E1/E2/E3** (the subflow's test group): request, a result with 3 newly exposed
  entities and Home Assistant down all reach the shared dry-run without calling the host.
- **Revisar exposição agora**: runs the real stage outside the schedule.
- On the host, writing nothing: `sudo -n /usr/local/sbin/smart-home-eva-exposure-reconcile --dry-run`.
- Regressions: `scripts/raspberry-mcp/eva-exposure/test_reconcile.py`,
  `scripts/raspberry-mcp/ha-states/test_broker.py`, `states-route.test.mjs`,
  `scripts/daily-update-request.test.mjs`, `nodered/tools/test-eva-exposure-flow.mjs` and
  `nodered/tools/test-eva-lease-flow.mjs`.

### Change a rule

Edit `rules.json` and this guide (both languages) and run the tests. Then reinstall through
the root operator `scripts/raspberry-mcp/eva-exposure/install.py`: the installed rules are
root copies, and the nightly review never reads the repository. To withdraw reading urgently,
the policy accepts `enabled: false`; the next review keeps that value.

### Install and roll back

Root operator `scripts/raspberry-mcp/eva-exposure/install.py` (`selftest`, `prepare`,
`apply`, `verify`, `rollback`), one invocation per verb, with pinned hashes and
compare-and-swap on the v1 broker and route bytes. `rollback` restores the v1 broker, route
and policy and removes the helper, sudo rule and new files. The cron bridge is reinstalled
with `scripts/install-daily-update-nodered-bridge.sh`.

## Refresh the catalogue after changing a tool

The nightly review changes which entities the policy allows. A newly eligible
entity becomes available on the next request. Tool and parameter definitions load
when the MCP frontend connection opens. A persistent connection established
before deployment can keep advertising the old schema while the updated broker
already returns new fields. Refreshing the plugin's tools, reloading the browser,
or using **Reboot** in Eva can leave that tunnel connection in use.

1. Compare the catalogue from a fresh MCP connection (`tools/list`) with the
   tools Eva offers. Check when the tunnel and its frontend connection started
   relative to the deployment.
2. If the old connection persists, restart only `raspberry-mcp-tunnel.service`
   with explicit owner approval and while no MCP operation is in progress.
   Confirm that the frontend accepted a new connection with the expected catalogue.
3. Use **Refresh tools** in the installed plugin's settings. Ask Eva to make a
   real, read-only call to the capability that was missing. To verify
   `ha_states_read` pagination, request the second page using the returned cursor
   and confirm that both pages have the same `capture_id`.

If the new call reaches the broker and reports unavailable data, investigate the
source's failure code. Seeing the tool in the catalogue confirms the schema is
available. The live read confirms access and reports coverage.
