# Exterior lighting (Node-RED)

[Português (primary)](ILUMINACAO_EXTERNA_NODERED.md) · [English](ILUMINACAO_EXTERNA_NODERED.en.md)

Flow `iluminacao_externa` (`nodered/flows.json`, tab `ce258dec9814b96b`). This
tab only controls the lights and neither queries nor receives events from Moni
Mobile. The `alarme_casa` flow also sends no commands to the lighting.

## Confirmation per operation

The canonical policy limits confirmation to an explicit 60 s window and to the
current command. Success, a valid mismatch or expiry end the expectation; old
callbacks and later manual changes do not reopen past commands. Confirmation
requires a read strictly after the emission. These contracts can be checked by
the lifecycle tests; publishing files does not prove a deploy. Deployment needs
a reread through the API, and residential operation requires natural
observation, without triggering equipment just to produce evidence.

The persisted expectation (`external_pending_v1`) also records `trigger`:
`sunset`, `sunrise` or `manual`, from `msg.source`; another origin becomes
`unrecorded` and a test command becomes `test` (05/12/2026). Because
confirmation deletes the expectation when it concludes, the command also writes
`external_last_operation_v1` (test in `external_last_operation_v1__test`, memory
only), a durable record used at operation close. Eva reads these fields in
`infrastructure_read view=automation_runs`
([incident observation](raspberry-mcp/reference/incident-observation.md)), which
judges each bulb from the Zigbee2MQTT logs without triggering anything.
Regression: `test-external-lighting-confirmation-lifecycle.mjs`.

## Result per bulb and failure notice (05/12/2026)

Group 4 of the canvas closes, only once per operation, the diagnosis of each
target (`external_operation_result_v1`). Accepted facts, only from the current
operation and within its 60 s window: a state report `zigbee2mqtt/<target>`
(retained messages are ignored) and `Publish 'set' 'state' to '<target>' failed`
in `zigbee2mqtt/bridge/logging`, with the cause (`nwk_no_route`, `mac_no_ack`,
`mac_channel_access_failure`, `delivery_failed`, `timeout`). Fresh Home
Assistant reads recorded by the confirmation complete the targets without a
Zigbee report. Per target: `confirmed`, `failed`, `mismatch` or `no_report`.

The result closes when every target answered (`all_targets_concluded`), at the
end of the window (`deadline`, a delay scheduled by the accepted command) or, 30 s
after a Node-RED start, for an operation of an earlier runtime
(`runtime_restarted`). Closing deletes the pending expectation
(`external_confirmation_expectation_v2` becomes `closed_by_target_result`), so
the flow does not stay "waiting for confirmation" indefinitely. Operations from
before the durable record are closed from `external_pending_v1`.

### Per-device alerts

Node-RED stores each sequence in `external_service_v1` in the persistent flow
context. The generator reads the enabled solar triggers. With sunrise and sunset
the fourth failure replaces the ordinary notice. With one trigger the third does.
An absent schedule leaves the limit unknown. Only one scheduled execution per
local date and trigger counts. Retries, manual commands, restart closures and
retained messages cannot advance the sequence. A confirmed run clears it.

The bridge must be online and the window uninterrupted, with live MQTT evidence.
A classified radio failure or silence through the deadline qualifies. A mismatch
and a gap in collection do not. The last notice stays in Home Assistant until
new Zigbee contact. The monitor keeps recording route and availability incidents
while suppressing repeated notices only for that device. Other devices, bridge
and security alerts remain independent. No command is repeated.

A new non-retained device announcement or a radio report with link quality
and a newer `last_seen` ends the episode. Removing the notice, cached state
and availability alone cannot do that. The flow dismisses the notice and
sends one return message. The next natural command checks the light state.
The last 32 rounds and 32 transitions are retained separately. The existing
store flushes every 120 seconds, so an abrupt power loss can lose recent writes.

For an isolated replay use TESTE 1, four pairs of TESTE 8 and 9, then TESTE 10.
The three exterior reports and one route failure exercise the same decisions
with separate test keys and dry-run terminals. Check the active targets, new
failures and excluded devices in `external_operation_result_v1.summary`.
See `test-external-lighting-target-result.mjs` and the
[read and delivery checks](raspberry-mcp/reference/incident-observation.en.md).

## Goal

Control `switch.lampada_varanda`, `switch.lampadas_garagem` and
`switch.refletores_jardim`, plus `switch.abajour_sala_de_estar`, by manual
command, sunset and sunrise. A Node-RED outage during the solar event is never
compensated with an automatic turn-on.

## Inputs and connections between flows

- The `DuloNodeHub` lives in the `integracoes_compartilhadas` tab, independent
  of the consuming flows.
- `light_dulo_hub_link_out` -> `light_dulo_hub_link_in` forwards the hub's
  messages to the "Iluminacao Externa" device in this tab.
- `alarm_dulo_hub_link_out` -> `alarm_dulo_hub_link_in` forwards the same hub's
  messages only to the "Alarme Casa" device, in the `alarme_casa` tab. There is
  no link between that tab and the lighting.
- `mobile_app_notification_action` receives the answer to the actionable
  notification used only to recover a missed sunset.

## Logic

1. A manual ON/OFF command or a real transition of `sun.sun` to `below_horizon`
   prepares the payload for the four Zigbee2MQTT targets. Both sun nodes
   report the sun position when Node-RED starts and on every `sun.sun` update. `O sol mudou
   mesmo?` compares it with the last position seen since Node-RED started: the
   same position does not operate the lights, and a sunset or sunrise that
   happened during the Home Assistant restart operates them on
   the first update after its return, every 2 minutes near the horizon.
   The memory does not survive Node-RED: starting or redeploying at night is
   not a new sunset, and the recovery asks on the phone. The regression lives in
   `nodered/tools/test-external-lighting-sun-restart.mjs`.
2. A real transition of `sun.sun` to `above_horizon` prepares an OFF command
   every day with origin `sunrise`, which goes through the same availability,
   distribution and confirmation as manual commands. This node also uses
   `outputInitially: false`, so a redeploy during the day does not simulate a new
   sunrise. Success is silent so as not to produce a daily Alexa announcement; a
   Zigbee failure follows the device policy. A fresh mismatch remains actionable.
3. Fifteen seconds after boot, the flow checks `sun.sun`. If it is already below
   the horizon and `next_setting` points to a future local date, it prepares a
   question with a unique token. The phone notification offers `Ligar` (turn on)
   and `Nao ligar` (do not turn on); Alexa asks the same question and says to
   answer on the phone. The small hours before the next sunset produce no
   question. `last_changed` does not prove the astronomical time, because it may
   change when HA restarts.
4. The question is recorded in the `persistent` context store only after Home
   Assistant accepts the notification. It is deduplicated by date and expires
   when the day changes. A `Ligar` answer still revalidates that the sun is below
   the horizon before going on. No Alexa answer triggers loads.
5. `Bloquear se rede Zigbee offline` (block if the Zigbee network is offline)
   checks the state kept from `zigbee2mqtt/bridge/state` and from the MQTT broker
   connection. If the bridge or the broker is offline, no command is published,
   no repetition is created and Alexa reports the failure.
6. When the network is available, `Distribuir para topicos Zigbee2MQTT`
   (distribute to Zigbee2MQTT topics) publishes to:
   - `zigbee2mqtt/example_exterior_light_1/set`;
   - `zigbee2mqtt/example_exterior_light_2/set`;
   - `zigbee2mqtt/example_exterior_light_3/set`;
   - `zigbee2mqtt/example_exterior_light_4/set`.
7. `Confirmar somente o comando mais recente` (confirm only the most recent
   command) waits five seconds. A new command replaces the previous expectation.
   Each callback must match the current expectation's `operation_id`, emission
   instant and limits. The trigger uses separate scopes for production and test;
   a test does not cancel the real timer. The visual policy proposes
   `confirmation_window_seconds = 60`, an integer between
   `confirmation_settle_seconds + 1` and 300 s, counted from the emission. That
   deadline is independent of the TTL of the sunset recovery question.
8. `Confirmar estados no Home Assistant` (confirm states in Home Assistant) reads
   the four targets. Confirming the command requires a valid observation strictly
   after the intent, received within the current window. A timestamp equal to the
   command stays inconclusive. An `on` state that stayed `on`, dated before the
   command, leaves confirmation `unconfirmed` on this branch.
9. Only a valid read after the command, with `on` or `off` opposite to the
   expected one, produces a mismatch notice. `unknown`, `unavailable`, absence or
   an old date stay `unconfirmed`, without a failure notice and without repeating
   the command. The general Zigbee2MQTT state does not confirm the individual
   state of a bulb. Read unavailability neither opens an incident nor produces a
   recovery when the read comes back. Within the window, inconclusive data keep
   the expectation pending and silent. A new valid mismatch ends that expectation
   and opens or keeps the real incident, without repeating the command. Full
   confirmation also ends the expectation. Expiry ends the expectation without
   classifying a physical failure or recovery. The sunset announcement uses the
   per-bulb result described in [Notices](#notices).
   After any ending, manual changes and old callbacks are ignored. Recovery from
   an earlier incident requires a new explicit intent and new observations from
   every target; it does not attribute a manual change to the old command. Legacy
   unavailability notices or old states do not become fictitious recoveries.
10. The pending record includes version, token, absolute limits and the
    runtime's volatile epoch. After a restart, the missing epoch prevents adopting
    a persisted expectation. The link is not rebuilt from time, state or notice.
    Cleanup of the expired/invalid record happens on the next callback or event;
    there is no new expiry timer or schedule. The deadline gate is authoritative
    even if the record is still in storage. The last ending is kept in
    `external_confirmation_expectation_v2`, separate in the synthetic state.

## Notices

This tab's notices call the Alexa hub with the logical target
`voice_assistant_primary`. Only the hub knows the allowlisted action
`mobile_primary/notify`. The `alarme_casa` flow has its own adapter for the same
hub, avoiding direct wires between business flows.

At sunset, the completed per-bulb result produces one announcement request for
the turn-on command. When every target confirms, the flow requests the usual
message. Otherwise, the message describes the observed result and ends with the
names of the unconfirmed lights. The separate Zigbee
failure notice still goes to the global observer. Closing the sunrise turn-off
command does not produce this announcement.

### Request through Alexa

When a request to turn the lights on or off arrives through Alexa, the same
per-bulb result is spoken in both directions, at any time, with no quiet hours.
It says the lights were turned on or off only if every bulb confirmed. Otherwise
it confirms the ones that answered and names those that failed, reported the
opposite state, did not answer or are out of service. It speaks when every bulb
has concluded or at the end of the 60 s window. A radio failure usually takes
close to 30 s.

The flow recognizes the request by the DuloNode `PowerController` directive and
records `voice_request` in the operation. The editor buttons use the same nodes
without that mark and stay silent. Tapping the device in the Alexa app or using it
in an Alexa routine produces the same directive and also speaks. The directive
does not identify the Echo device, so the answer always goes to the
`voice_assistant_primary` target. A repeated request replaces the previous one and
only the last one speaks. A Node-RED restart during the window closes the request
without speech. With the Zigbee network down, the immediate notice that the
command was not executed applies.

On the canvas, use `TESTE 1` and `TESTE 11`. Wait for the deadline for the full
confirmation, or trigger `TESTE 9` right after for the partial failure. The text is
kept in `external_lighting_last_dry_run_v1`, without Alexa or MQTT.

The hub monitors Alexa availability. See
[Alexa connector availability](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md#alexa-connector-availability).

## Relevant history

- 2026-08-11: the flow was split from `alarme_casa`; communication between the
  tabs started using explicit links.
- 2026-08-11: added blocking on an offline Zigbee bridge/broker, an Alexa notice
  without retry, confirmation only of the most recent command and a check that
  the alarm is disarmed before turning on at sunset.
- 2026-08-17: startup began re-evaluating the current sun state, and the
  DuloNodeHub got exponential retry for transient DNS failures at boot.
- 2026-08-19: all coupling with Moni Mobile was removed. The automatic
  re-evaluation at boot was replaced by confirmation on the phone, also
  announced on Alexa, only on the same local date as the missed sunset.
- 2026-12-26: the confirmation of an Alexa request now uses the per-bulb result.
  It used to require a fresh Home Assistant reading of all four bulbs and stayed
  silent when one was off the network or when the result closed first.
- 2026-10-07: added a daily turn-off at sunrise through the same canonical
  pipeline as the manual commands, with automated coverage and a dry-run test.

## Tests and maintenance

```bash
cd nodered
npm run flows:validate
npm run flows:test-external-lighting
npm run flows:test-alarm-house
```

In the canvas's test group, run `TESTE 1: reset` and then `TESTE 5: amanhecer`
(sunrise). The terminal must record `simulated: true` and `dispatched: false`,
without publishing MQTT or calling Alexa or a notification.

After changing the generating source, regenerate the flow and validate the
diff. For a function change, deploy only the changed nodes, reviewing the loaded
version and rereading afterwards. There is no need to restart the container or
trigger lights to test the classification. The specific synthetic regression is
`node --test tools/test-external-lighting-matching-state.mjs` inside `nodered`.

## Isolated validation of this proposal

The replays in `test-external-lighting-confirmation-lifecycle.mjs` cover the
eight contract cases (success, mismatch, expiry, replacement, manual action after
completion, manual action after expiry, invalid/old/equal reads and policy
limits), plus restart, legacy state and production/test isolation. No replay
calls devices, a write API, MQTT or a residential notification.

On the canvas, reset followed by the nominal and negative tests goes through the
same classification. `TESTE 6` injects a fresh mismatch; `TESTE 7` injects an
unknown state. Both keep `test_mode` up to the final gate. Silence on the unknown
branch is the expected result, not proof of physical operation.

Deploying only the reviewed fields may stop/initialize the modified nodes,
although it does not restart the Node-RED service. Earlier callbacks may
survive: the fix does not depend on `initialize`/`finalize` to cancel them and
revalidates the current token in the consumer. The window policy must be loaded
and checked before treating new commands as admitted; a missing policy fails
closed. This package does not repeat existing commands, does not trigger
lighting at boot and does not retroactively associate real notifications with
the synthetic defect.
