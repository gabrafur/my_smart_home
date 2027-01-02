# Pedestrian gate — manual button

[Português (principal)](PORTAO_PEDESTRES_BOTAO.md) · [English](PORTAO_PEDESTRES_BOTAO.en.md)

**The manual button uses a 700 ms Node-RED pulse and backup shutdown in Home Assistant.**
The Casa dashboard configuration includes
a button that asks the pedestrian gate relay for one
pulse. It follows the [garage gate](PORTAO_GARAGEM_BOTAO_PULSO.en.md) pattern.
Nothing opens this gate by itself: no schedule, arrival, Node-RED startup or
automation produces the pulse.

## Path of a request

1. The Operate button on the gate card asks for confirmation. The rest of the
   card only shows the contact sensor status and does not act.
2. `button.acionar_portao_de_pedestres` fires the
   `portao_garagem_pulso_solicitado` event with `action: pedestrian_single`, the
   time, relay state and watchdog status at that moment.
3. The Node-RED `garagem` tab checks the request. After clearance it sends
   one plain `{"state":"ON"}`. A separate native delay waits for `pulse_ms`
   (700 ms by default) and sends `{"state":"OFF"}` to the same destination.
   The flow never retries ON or asks the Zigbee firmware to time the pulse.

The garage and pedestrian gates share the event input and MQTT output. Each
gate has its own delay and shutdown command. A flow without the pedestrian
group ignores the action.

## Decisions

| Situation at the tap | Result |
|---|---|
| Relay off, watchdog disabled or settings mismatched | blocked, no pulse |
| Relay off, checks passed and no pulse in the last 5 s | one pulse |
| Another tap in less than 5 s | blocked, nothing published |
| Request older than 4 s, without a valid time or dated in the future | ignored, nothing published |
| Unexpected event or declared origin | blocked, nothing published |
| Relay `unavailable`, `unknown` or without a state | no pulse and a notice in HA |
| Relay already on for a valid request outside the lockout, with the destination verified | `OFF` only and a notice in HA |
| HA query returns no response or cannot verify the destination | no relay command and no dedicated notice |

The values live in the `Política: pulso 700 ms, bloqueio 5 s, validade 4 s` node
of the `5. Portão de pedestres` group: `pulse_ms` from 100 to 2,000 in 100 ms steps,
`lockout_ms` from 3,000 to 60,000 and `max_request_age_ms` from 1,000 to 10,000,
always below `lockout_ms`, so a copy of the same request never produces a second
pulse. The relay topic comes from the private binding
`garage_gate.topics.pedestrian_command`. Both command topics must be valid and distinct. Commands go out without `retain` and with QoS 0.

HA timestamps the tap when it processes it. Node-RED checks request age
at entry and at the decision, after the HA query when required. The 4 s
limit applies up to that decision. A subsequent queue delay can cause a
late command. There is no further check when publishing ON to MQTT.
Time spent waiting for HA to process the tap is also outside this limit.

The lock starts before `ON`, is kept
in persistent context and still holds if the clock steps back. If the last pulse
was recorded with a fast clock, the button only returns once the real time is
5 s past that pulse. A restart does not help.

The limit uses the clock time. If the clock steps back, an expired event
delivered again can look recent when no later pulse is recorded. HA does not
resend events, so there is no known source for this case.

Only the Home Assistant event with `origem: botao_dashboard` can act. The MQTT
inputs of the physical button share the tab but are refused. Anyone able to fire
events in HA can imitate the button: the origin is not a credential.

When the relay is offline, the button itself shows as unavailable. The relay
state is the command, not the lock: the gate contact cannot confirm that the lock released.

## Planned physical buttons

The owner will install two Zigbee buttons for this gate (2026-12-30). Each must work like today's garage button: a single press gives one pulse, without confirmation. There is no code for this yet: the flow only accepts the dashboard request and refuses MQTT button input. After pairing, create a separate input for each button, with the topic in a private binding, and lead both to the same decision, with the 5 s lockout shared with the dashboard. The garage button must never operate this gate, nor the other way round. This is a high-risk access change: it requires the reviewers and the owner's decision.

## Permissions

- Anyone with access to the Casa dashboard can use the button, as with the
  garage gate.
- Eva drives neither the relay nor the button: both are denied in the broker
  code ([lights and actions](raspberry-mcp/reference/household-lights.en.md)).
- Any HA user who can control the entities, or a token of theirs, can press the
  button or switch the relay on through the API, without the card's
  confirmation. Hiding is not an ACL.
- Eva's denial does not reach Assist, the HA voice assistant. The exposure of
  both must be checked before deployment.

## Software pulse

The HA package explicitly enables software mode for the pedestrian relay
at 700 ms through the automation's `pedestrian_relay` and `software_pulse_ms`
attributes. The button is available only with the automation enabled and
the relay in a known state. The event reports a boolean `watchdog_active`.

Before accepting ON or corrective OFF, Node-RED requires a fresh HTTP
response for the expected automation. Its ID must match the package and
its `pedestrian_relay` attribute must name the `switch.<device>` entity
corresponding to the loaded topic `zigbee2mqtt/<device>/set`. Verify the
mapping in Zigbee2MQTT before deployment. The response confirms the
declared destination and does not measure the physical contact.

ON also requires an enabled watchdog and 700 ms in software mode.
Corrective OFF uses the same destination check even when the automation
is disabled. A tap cannot send corrective OFF if the package is absent,
the query has no response or the mapping differs. The scheduled OFF of an
accepted ON uses the topic verified for that pulse, without another GET.

Software mode requires no hardware cutoff record. If
`roles.garage_gate.pedestrian_cutoff` exists, its three fields
`command_topic`, `pulse_ms` and `protection` set to `independent_hardware`
must match the installation. A conflicting record blocks ON. Never declare
a hardware cutoff without measuring it. Both Node-RED and HA shutdowns
rely on MQTT, Zigbee and the relay. If both fail, the lock can stay energized.

## Backup shutdown in Home Assistant

`portao_pedestre_rele_preso_em_on`, in Home Assistant, sends only `OFF`. It stays
outside Node-RED because it must work precisely when Node-RED fails in the
middle of the pulse.

- With HA, MQTT and the relay responding, `OFF` goes out in about 2 s after HA observes the relay on.
- If the relay stays on, it tries again every 10 seconds. This covers a lost `OFF`,
  reloaded automations and an HA restart. The notice goes out once, not on every
  attempt; an HA restart, or the relay dropping to unavailable and coming back
  on, may repeat it.
- With MQTT, Zigbee or HA down, software guarantees nothing until they return.

## Tests without effects

The `6. Testes do portão de pedestres — dry-run` group crosses the real path up
to the last gate with separate state. It simulates the checks without reading HA or requiring
the private binding. No effects leave the test. Order: reset, accepted, repeated at
4,999 ms, released at 5,000 ms, relay unavailable, relay already on and an old
request.

```bash
node nodered/tools/test-pedestrian-gate-flow.mjs
python3 -m unittest homeassistant.tests.test_native_automation_boundary
```

The generating source is `nodered/tools/configure-garage-gate-flow.mjs`.

## Deployment

Submit the exact plan
to both protected reviewers and obtain the owner's authenticated high-risk
decision. The summary in each language must describe plain ON, the risk of a
lock staying energized if both software shutdowns fail, and that a valid request outside the lockout,
with the destination verified, can send only `OFF` and a notice when the relay is already on. Explain that another authorized
HA producer can mimic the dashboard event. State whether the change preserves
pending shutdowns and which controls, if any, will be unavailable.

Authorization for the Node-RED batch and its rollback only covers the flow.
Use the separate controls for Eva, bindings, package and dashboards under
[administrative approval](raspberry-mcp/reference/admin-approval.en.md).

1. Verify Eva's denial and the private bindings of both relays. Check which
   device receives each topic in Zigbee2MQTT. Node-RED reads bindings at
   startup. Stop deployment if they are stale.
2. Preserve the baseline and test deployment and recovery separately. For a
   selective deployment, replay the exact change in isolation with a pending
   pulse. Verify that the timer, OFF path, MQTT output and broker survive
   and that each ON still receives OFF. Verify that the new pedestrian path
   cannot pulse before its Home Assistant backup is active. When these checks
   pass, the garage can remain available. A new request may be lost while the
   input switch is replaced. Check relay states before and after.
3. Apply only the reviewed Node-RED batch. Read back the revision, nodes, relay
   states and service health. Keep pedestrian pulses blocked.
4. Verify the relay is hidden and excluded from Assist before installing the
   Home Assistant package. Verify the button is also excluded before installing
   the dashboards. Read back the HA shutdown protection and confirm it is
   active. Allow pedestrian pulses only after these checks, verification of the pulse mode
   and target and approval of the exact plan.
   The first pulse at home requires specific authorization and someone at the gate.

A rollback that removes a timer can discard a pending OFF. Prevent new pulses
on the affected path, keep OFF available, drain pending work and verify the
relay is off before removing that timer. Keep other paths available when
their shutdowns are preserved. Restore each changed component
with the relevant approvals. Before applying the reviewed inverse Node-RED batch,
confirm that the revision and full hash still match the post-deployment state.
Stop on any mismatch. Restore previous routing and disable created nodes while
keeping the same IDs, data, group memberships and both ends of each link.
Restoring the old lists alone leaves
orphaned members or asymmetric links. Verify the inverse graph, absence of an
active pedestrian route, garage behavior, both relay states and service health
before restoring use.
