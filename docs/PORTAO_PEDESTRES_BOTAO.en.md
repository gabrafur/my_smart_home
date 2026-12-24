# Pedestrian gate — manual button

[Português (principal)](PORTAO_PEDESTRES_BOTAO.md) · [English](PORTAO_PEDESTRES_BOTAO.en.md)

The Casa dashboard has a button that asks the pedestrian gate relay for one
pulse. It follows the [garage gate](PORTAO_GARAGEM_BOTAO_PULSO.en.md) pattern.
Nothing opens this gate by itself: no schedule, arrival, Node-RED startup or
automation produces the pulse.

## Path of a request

1. The Operate button on the gate card asks for confirmation. The rest of the
   card only shows the contact sensor status and does not act.
2. `button.acionar_portao_de_pedestres` fires the
   `portao_garagem_pulso_solicitado` event with `action: pedestrian_single`, the
   time and the relay state at that moment.
3. The Node-RED `garagem` tab decides and, if it accepts, publishes
   `ON → 700 ms → OFF` once. `ON` is never retried.

The event is the garage one with another action. A flow without the pedestrian
group treats the action as unknown and moves no gate. The event input, MQTT
output, delay and `OFF` adapter are the nodes that already served the garage;
the adapter picks the topic from the relay in the request and fails closed
without the pedestrian topic.

## Decisions

| Situation at the tap | Result |
|---|---|
| Relay off, no pulse in the last 5 s | one pulse |
| Another tap in less than 5 s | blocked, nothing published |
| Request older than 4 s, without a valid time or dated in the future | ignored, nothing published |
| Request that did not come from the dashboard button | blocked, nothing published |
| Relay `unavailable`, `unknown` or without a state | no pulse and a notice in HA |
| Relay already on | `OFF` only and a notice in HA |

The values live in the `Política: pulso 700 ms, bloqueio 5 s, validade 4 s` node
of the `5. Portão de pedestres` group: `pulse_ms` from 100 to 2,000,
`lockout_ms` from 3,000 to 60,000 and `max_request_age_ms` from 1,000 to 10,000,
always below `lockout_ms`, so a copy of the same request never produces a second
pulse. The relay topic comes from the private binding
`garage_gate.topics.pedestrian_command`. An invalid value or a missing binding
refuses the request. Commands go out without `retain` and with QoS 0.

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
state is the command, not the lock: no sensor shows whether the gate opened.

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

## Independent protection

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
to the last gate, with separate state, even without the private binding. Order: reset, accepted, repeated at
4,999 ms, released at 5,000 ms, relay unavailable, relay already on and an old
request.

```bash
node nodered/tools/test-pedestrian-gate-flow.mjs
python3 -m unittest homeassistant.tests.test_native_automation_boundary
```

The generating source is `nodered/tools/configure-garage-gate-flow.mjs`.

## Deployment

Mandatory order: Eva's denial, private binding, Node-RED flow, Home Assistant
package and, last, the dashboards. The button then never exists before the
denial. Node-RED reads the new binding only at startup; without it, nothing is
published.

Before the Home Assistant package, confirm in Settings that the relay is hidden
and not exposed to Assist. As soon as the package creates the button, before the
dashboards, confirm that the button is not exposed either.

Before the first pulse, confirm in Zigbee2MQTT that the relay name matches
the binding. The 700 ms width and the lock's reaction can only be confirmed
with someone at the gate and specific authorization.

To go back: remove the button from the dashboards and the package, and restore
the three changed garage nodes with an inverse lot. The pedestrian nodes are
left without an input.
