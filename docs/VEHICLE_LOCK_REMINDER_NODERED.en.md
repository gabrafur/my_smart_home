# Nightly vehicle lock reminder

[Português (primary)](LEMBRETE_TRAVAR_CARRO_NODERED.md) · [English](VEHICLE_LOCK_REMINDER_NODERED.en.md)

The `lembrete_travar_carro` tab monitors the vehicle from **21:30 to 08:00** in
`America/Sao_Paulo`. If the engine is off and the doors are unlocked at 21:30,
the mobile hub sends **Car: doors unlocked** only to `resident_primary`. If the
engine is running, the check waits until it turns off. [Mobile hub contract](NODERED_NOTIFICATION_HUBS.md#hub-de-notificações-móveis)

Every observed engine start followed by a shutdown gives the flow another
chance to ask during the overnight window. It sends a prompt if the doors
are already unlocked at shutdown or when it first sees them unlock during
that round. Unknown, unavailable, and missing readings cannot authorize a
prompt.

The check uses the latest Bluelink states reported to Home Assistant in
`binary_sensor.vehicle_primary_engine` and `lock.vehicle_primary_door_lock`
without requesting a refresh from the vehicle. The engine sensor marks the
start and end of each round. The lock reports whether the doors are unlocked,
independently of the door-ajar sensors. Delivery timing depends on when Home
Assistant receives those states.

## How to respond

Touch and hold the notification to see **Lock** and **Don't lock**. Each prompt
accepts one response and expires at 08:00 or as soon as the engine starts again.

- **Lock** makes Node-RED read the engine and lock states again. If the engine
  is still off and the lock still reports `unlocked`, Node-RED presses
  `input_button.vehicle_primary_lock_now`, the same button the vehicle
  dashboard uses. The existing command flow checks availability and concurrent
  requests and tracks the Bluelink result.
  [Vehicle remote commands](VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.en.md#dashboard-commands-and-safe-maintenance-updated-2026-08-16)
- **Don't lock** closes the current prompt and leaves the lock as it is. The
  flow can ask again if the engine starts and stops within the overnight window.

## Safe verification

Open the `lembrete_travar_carro` tab and use its **TESTE** controls.

1. Reset the scenario. Simulate a running engine, an unlocked vehicle, and
   the 21:30 schedule. The check waits. Simulate engine shutdown and check the
   simulated notification for both options and the primary recipient.
2. Simulate **Lock** and check the dry-run terminal for one lock request.
   Repeat the response to verify that the prompt has already been consumed.
3. Repeat the scenario, select **Don't lock**, and simulate another engine
   start and shutdown. Check that the new round can produce another prompt.
4. To verify the second reading, simulate a prompt, then change the lock state
   to locked or unavailable before choosing **Lock**. The command terminal stays
   silent.

The test terminals record `simulated: true` and `dispatched: false`. The
synthetic scenario uses separate state and keeps phone delivery and vehicle
requests within the simulation.

The generator keeps the schedule and the time check in the same source. After
editing it, regenerate the flow with
`npm --prefix nodered run flows:update-vehicle-lock-reminder`.

## Detecting a stalled reminder

At 21:40 the independent `observabilidade_global` tab checks whether the
reminder recorded its 21:30 decision, including when the car was already
locked. Every five minutes during the overnight window it also sends a probe
through the cache read and decision path. The probe stops before changing
the prompt or requesting a command. It verifies that the flow responds.
Fresh Bluelink data and phone delivery depend on their respective services.

If the schedule receipt is missing or the probe goes unanswered for more
than ten minutes, the monitor alerts the owner and creates a persistent Home
Assistant notice. It reports each incident once. It clears the notice when
checks return to normal or at 08:00. A missing 21:30 receipt keeps the notice
open until the window ends. If Home Assistant is offline, delivery waits for
reconnection. Home Assistant also monitors Node-RED availability via MQTT.

In MCP, use `nodered_flow_errors_read` with `vehicle_lock_reminder_tab` to
check the tab and recent errors. Use `ha_notifications` to see the persistent
notice. An empty error history alone cannot confirm execution. To test, use
the **TESTE** controls in `observabilidade_global` in this order:
**Reset → Sem resposta → Sem resposta → Recuperado**. Only the first failure
and the closure reach the simulated terminal.
