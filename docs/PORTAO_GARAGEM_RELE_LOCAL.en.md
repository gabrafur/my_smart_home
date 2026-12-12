# Garage gate — migration to local triggering (Zigbee relay)

[Português (primary)](PORTAO_GARAGEM_RELE_LOCAL.md) · [English](PORTAO_GARAGEM_RELE_LOCAL.en.md)

## Context / problem

Triggering the gate had **high latency** (seconds) between the click (physical
Zigbee button or app) and the gate actually moving. The cause was confirmed by
investigation: the Node-RED `garagem` flow called `script.portao_garagem_acionar`
in Home Assistant, which fires `scene.turn_on` on a **Tuya scene (tap-to-run)**.
The Tuya integration (`tuya_sharing` SDK) sends **every** command/scene through
the **Tuya cloud in the US** (`apigw.tuyaus.com`) — hence the round trip of
seconds.

## Why the Tuya hardware could not stay local

The RF trigger is a **Tuya UFO-R2-RF-V2** blaster (`controlador_garagem`,
category `wnykq`) with the "garage door" as an **RF sub-device**
(`rf_garage_door`). Investigation (local keys extracted, network confirmed —
bridge at `IP_DA_BRIDGE`, protocol v3.3):

- the bridge **does not answer local status reads** (`No response`);
- the Tuya API returns **`2009 "not support this device"`** for
  specifications/functions of the bridge and the sub-device;
- the RF codes live **in the cloud** (the IR API `/v2.0/infrareds/.../remotes`
  comes back empty because it is RF, not IR).

**Verdict:** the UFO-R2 is *cloud-only*; there is no local path for the gate RF.

## Adopted solution

A **dry-contact Zigbee relay** (`rele_acionador_portao`, Tuya `TS0001`,
`_TZ3000_c8wtsv3p`) wired to the **push-button (BT)** terminals of the gate
controller, in parallel with the remote — a 100% local "virtual button" through
zigbee2mqtt. No cloud, expected latency < 100 ms.

## "Doorbell push-button" behavior (momentary pulse)

Implemented in the Node-RED `garagem` tab. The canonical generating source is
`tools/configure-garage-gate-flow.mjs`:

```
botao_portao_garagem (JSON) ─┐
botao_portao_garagem/action ──┤
dashboard button (event) ────┴─▶ adapt envelope ─▶ `single` action?
        └─▶ load visual policy ─▶ evaluate dedupe/cooldown/state
        └─▶ `pulse` decision ─▶ production/TEST gate
        └─▶ ON ─▶ delay by `msg.delay` ─▶ OFF ─▶ MQTT
```

**Important — the pulse is done in SOFTWARE, not by the device.** The `TS0001`
relay (`_TZ3000_c8wtsv3p`) only exposes an on/off `state`; it **does not honor**
the Zigbee `onWithTimedOff` (`on_time`) command. Trying `on_time` caused two
observed problems: the relay **did not go back to OFF** (it stayed on) and the
command **took seconds** (z2m kept waiting for an answer the firmware never
sends, until it timed out).

Adopted solution (fast and reliable):

- **On**: publishes `{"state":"ON"}` (simple command — immediate answer).
- **Pulse**: a `delay` node of **700 ms**.
- **Off**: publishes `{"state":"OFF"}` — closes the ~0.7 s pulse.
- **Debounce**: 900 ms by default, editable in the visual policy group.
- **Cooldown**: 1 s from the start of the last accepted pulse, shared by the
  physical and dashboard inputs and editable in the same group.
- **Pulse width**: 700 ms, given to the `delay` node by the visual policy.
- **MQTT coalescing**: 500 ms so the pulse's own echo does not stretch the
  cooldown.

> Do not use `on_time`/`onWithTimedOff` on this relay — only `state` ON/OFF
> commands.

## What was retired

Removed from the flow (the cloud scene and its error/retry handling):
`acionar_portao_garagem` (api-call-service of the scene), `catch`,
`tentar novamente ate 2x`, `aguardar antes de tentar novamente`,
`notificar erro portao`. Recoverable from git or from the backup
`/data/flows.json.bak-relay` (inside the nodered container).

`script.portao_garagem_acionar` and `scene.acionar_portao` still exist in HA but
are **no longer used** by Node-RED.

> **Update 2026-08-29:** `scene.acionar_portao` stays **disabled** in the
> registry. The dashboard button now only emits a local event; the pulse and its
> guards belong to the Node-RED `garagem` tab. See
> [`PORTAO_GARAGEM_BOTAO_PULSO.en.md`](PORTAO_GARAGEM_BOTAO_PULSO.en.md) for the
> button `button.acionar_portao_da_garagem`, the guards against a duplicate pulse
> and the rollback procedure.

> **Update 2026-11-20:** the relay appears on no dashboard, is hidden in the
> entity registry and is not exposed to Assist. No user triggers it directly;
> the path is `button.acionar_portao_da_garagem`. See
> [`DASHBOARDS.md`](DASHBOARDS.md).

## Deploy and test

Validate first with the offline replay described in
[`PORTAO_GARAGEM_BOTAO_PULSO.en.md`](PORTAO_GARAGEM_BOTAO_PULSO.en.md). It does
not publish to the broker. Any direct MQTT test moves the gate and must only be
done deliberately, with the area clear.

## Ownership of the file

`nodered/flows.json` belongs to `node-red` (uid 1000). Regenerate the tab with
the canonical script inside the container or generate an alternative file for
review; do not keep a second manual copy of the flow.
