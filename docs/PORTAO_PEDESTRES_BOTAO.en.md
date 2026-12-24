# Pedestrian gate — manual button

[Português (principal)](PORTAO_PEDESTRES_BOTAO.md) · [English](PORTAO_PEDESTRES_BOTAO.en.md)

**Plain ON is blocked until an independent hardware cutoff is verified.**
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
   time and the relay state at that moment.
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
| Relay off, local cutoff unverified at the configured duration | blocked, no pulse |
| Relay off, cutoff verified and no pulse in the last 5 s | one pulse |
| Another tap in less than 5 s | blocked, nothing published |
| Request older than 4 s, without a valid time or dated in the future | ignored, nothing published |
| Unexpected event or declared origin | blocked, nothing published |
| Relay `unavailable`, `unknown` or without a state | no pulse and a notice in HA |
| Relay already on for a valid request outside the lockout | `OFF` only and a notice in HA |

The values live in the `Política: pulso 700 ms, bloqueio 5 s, validade 4 s` node
of the `5. Portão de pedestres` group: `pulse_ms` from 100 to 2,000 in 100 ms steps,
`lockout_ms` from 3,000 to 60,000 and `max_request_age_ms` from 1,000 to 10,000,
always below `lockout_ms`, so a copy of the same request never produces a second
pulse. The relay topic comes from the private binding
`garage_gate.topics.pedestrian_command`. Both command topics must be valid and distinct. Commands go out without `retain` and with QoS 0.

The time is recorded when HA processes the tap. The limit keeps a later delay,
in event delivery or in Node-RED, from opening the gate late. It does not cover
HA freezing before it processes the tap.

The limit is checked again at the decision. The lock starts before `ON`, is kept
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

## Verifying local cutoff

The delay controls the interval between commands. It cannot guarantee contact
release if the controller, network or relay fails. When a relay powers a lock
directly, a lost OFF may leave it energized. Keep ON blocked until hardware
independent of the network limits power even if the relay stays on.

In an authorized bench test, a qualified person must verify the independent cutoff with the lock isolated
and an appropriate test load. Use the same plain ON and delivery path, without
relying on a second message. Verify that the load stays de-energized after
cutoff for as long as ON persists. Record the device, firmware, destination, pulse
duration and measured interruption at the load. An earlier timed-command
test, a configured timer value or an MQTT status is insufficient.

Only after that test may the owner record `command_topic`, integer `pulse_ms`
and `protection` set to `independent_hardware` under
`roles.garage_gate.pedestrian_cutoff` in private bindings. The public example
has no clearance. Legacy two-field records fail closed. Topics and duration must
match exactly. The flow ignores claims in the event and can still send OFF
when the relay is already on. Remove the record and repeat the test and review
before changing hardware, wiring, firmware, converter, binding or timing.
The topic alone cannot identify equipment changes.

## Backup shutdown in Home Assistant

`portao_pedestre_rele_preso_em_on`, in Home Assistant, sends only `OFF`. It stays
outside Node-RED because it must work precisely when Node-RED fails in the
middle of the pulse.

- With HA, MQTT and the relay responding, `OFF` goes out in about 5 s.
- If the relay stays on, it tries again every minute. This covers a lost `OFF`,
  reloaded automations and an HA restart. The notice goes out once, not on every
  attempt; an HA restart, or the relay dropping to unavailable and coming back
  on, may repeat it.
- With MQTT, Zigbee or HA down, software guarantees nothing until they return.

## Tests without effects

The `6. Testes do portão de pedestres — dry-run` group crosses the real path up
to the last gate with separate state. It simulates verified cutoff even without
the private binding. No effects leave the test. Order: reset, accepted, repeated at
4,999 ms, released at 5,000 ms, relay unavailable, relay already on and an old
request.

```bash
node nodered/tools/test-pedestrian-gate-flow.mjs
python3 -m unittest homeassistant.tests.test_native_automation_boundary
```

The generating source is `nodered/tools/configure-garage-gate-flow.mjs`.

## Deployment

Keep installation blocked until local cutoff is proven. Submit the exact plan
to both protected reviewers and obtain both high-risk owner confirmations.
Both owner summaries must describe plain ON and the dependency on an independent
hardware cutoff. Both must explain that a valid request outside the lockout can
send only `OFF` and a notice when the relay is already on. Explain that another authorized
HA producer can mimic the dashboard event. Both summaries must also cover
the temporary block on new pulses at both gates while preserving `OFF`, draining
pending shutdowns and verifying the result before restoring use.

Authorization for the Node-RED batch and its rollback only covers the flow.
Use the separate controls for Eva, bindings, package and dashboards under
[administrative approval](raspberry-mcp/reference/admin-approval.en.md).

1. Verify Eva's denial and the private bindings of both relays. Check which
   device receives each topic in Zigbee2MQTT. Node-RED reads bindings at
   startup. Stop deployment if they are stale.
2. Preserve the active baseline and verify rollback. Use the approved procedure
   to prevent new pulses from all sources while allowing shutdowns. Wait for
   any pulse to finish. Verify no shutdown is pending and get fresh readings
   confirming both relays are off. Stop if the protection or evidence is missing.
3. Apply only the reviewed Node-RED batch. Read back the revision, nodes, relay
   states and service health. Keep pedestrian pulses blocked.
4. Verify the relay is hidden and excluded from Assist before installing the
   Home Assistant package. Verify the button is also excluded before installing
   the dashboards. Read back the HA shutdown protection and confirm it is
   active. Allow pedestrian pulses only after these checks, proof of local
   cutoff for the current installation and approval of the exact plan.
   The first pulse at home requires specific authorization and someone at the gate.

To roll back, block new pulses, drain and verify shutdowns as in step 2.
Keep new pulses blocked throughout rollback. Restore each changed component
with the relevant approvals. Before applying the reviewed inverse Node-RED batch,
confirm that the revision and full hash still match the post-deployment state.
Stop on any mismatch. Restore previous routing and disable created nodes while
keeping the same IDs, data, group memberships and both ends of each link.
Restoring the old lists alone leaves
orphaned members or asymmetric links. Verify the inverse graph, absence of an
active pedestrian route, garage behavior, both relay states and service health
before restoring use.
