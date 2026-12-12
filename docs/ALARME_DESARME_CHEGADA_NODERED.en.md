# Confirmed alarm disarm on arrival

[Português (primary)](ALARME_DESARME_CHEGADA_NODERED.md) · [English](ALARME_DESARME_CHEGADA_NODERED.en.md)

The `alarme_desarme_chegada` flow asks for confirmation through an actionable
Home Assistant notification when a real arrival of resident_primary,
resident_secondary or vehicle_primary is detected. The public binding
`alarm_control_panel.security_panel` is only disarmed after someone taps
`Desarmar` (Disarm).

## Where the arrival comes from

The flow does not duplicate GPS logic. Through a `link`, it receives only
`security.arrival.v1` contracts published by `localizacao_pessoas` and
`contexto_vehicle_primary`. These domain flows already validate:

- the origin `resident_primary`, `resident_secondary` or `vehicle_primary`;
- entry into the canonical `near_home` state, computed by Node-RED from the
  visual radii and coming from outside (`arrival_stage: approach`), or an
  arrival confirmed near home (`arrival_stage: home`);
- GPS accuracy, crossing direction and frozen iCloud/mobile_app trackers;
- the individual away cycle, so that someone already at home is not treated as
  a new arrival.

The v1 contract also requires `arrival_direction: returning`,
`external_cycle_confirmed: true` and carries `event_at` (UTC epoch in
milliseconds). The producers persist dedupe for 10 minutes, so a restart does
not republish the same arrival and does not recreate a confirmation. Stale or
not-yet-ready snapshots do not produce `security.arrival.v1`; `unknown` is never
read as absence or arrival.

The approach notice for resident_secondary is separate from the disarm command.
If the vehicle_primary context is still pending, the coordinator holds the
candidate for up to 10 min and releases it once when it can enrich it; this
avoids loss or duplication during the variable startup order.

## Conditions and disarm

1. `Validar chegada real` validates the origin, the `payload.arriving` list and
   the stage a second time.
2. `Ler estado atual do alarme` reads the entity in Home Assistant.
3. `Alarme esta armado?` only continues for `armed_away`. If it is `disarmed`,
   `unknown` or `unavailable`, no action is sent.
4. `Preparar confirmacao (5 min)` creates unique action identifiers and absorbs
   near-simultaneous events, for example resident_secondary and vehicle_primary
   entering the ring together.
5. `Pedir confirmacao no Home Assistant` makes two explicit calls to the mobile
   hub, one for `resident_primary` and another for `resident_secondary`, with
   the `actionable` profile and the buttons `Desarmar` (Disarm) and
   `Manter armado` (Keep armed).
6. `Resposta da notificacao` listens to `mobile_app_notification_action`.
   `Validar confirmacao pendente` accepts only the token of the current request
   and within the five-minute deadline. Cancellations, different tokens,
   expired answers and a second answer are ignored.
7. Only after the confirmation does the request enter, through a `link`,
   `alarm_set_desired_disarm` in the `alarme_casa` flow. This reuses the
   existing disarm, including indefinite retry, cancellation of an obsolete
   retry and success/failure notices.

The flow neither contains nor duplicates the alarm trigger code. It only
validates the arrival and the human confirmation before calling the shared
chain.

## Manual tests without devices

The location tests and the button `TESTE manual - pedir confirmação` go through
the arrival validation, the creation of the pending item, the token confirmation
and the final decision. Mobile delivery and the answer are simulated inside the
flow. The path ends in `TESTE FINAL: notificação e desarme simulados`, which
records `simulated: true` and `dispatched: false` without sending notifications,
clearing existing notifications or requesting the disarm.

Use `RESETAR teste do alarme` before repeating a scenario. The expected result at
the terminal is `TESTE FINAL: 4 ações simuladas; 0 dispositivos`.

Limitation: the pending confirmation itself and its tokens stay in volatile flow
context. After a restart it expires without being resumed; the user must wait
for a new real arrival. Persisting notification credentials/tokens is not part
of the recovery of the four security flows.

## Maintenance

The versioned `nodered/flows.json` is the source of truth. To validate:

```bash
cd nodered
npm run flows:backup
npm run flows:validate
npm run flows:test-alarm-arrival
```

Then restart the `nodered` container to load the updated file.
