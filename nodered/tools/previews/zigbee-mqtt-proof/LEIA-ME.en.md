# Integrated Zigbee bridge monitor preview

[Português (primary)](LEIA-ME.md) · [English](LEIA-ME.en.md)

The canvas exercises the bridge incident path in Node-RED 5.0.9. Two native
MQTT In nodes receive bridge state and the health response in Mosquitto 2.1.4.
The native Status node reports session changes. The final node records notices
with `simulated: true` and `dispatched: false`.

## How the proof works

- The test uses MQTT 3.1.1, a clean session, and QoS 1, matching the current
  flow. The same JSON, `{"state":"online"}`, published with retention enabled,
  reaches an active subscription with `msg.retain === false`. The copy the
  broker delivers after resubscription arrives with `msg.retain === true`.
- Only the `bridge` publisher can write to the two evidence topics under the
  isolated ACL. A client using another username tried to respond with the
  correct identifier. Mosquitto blocked delivery to the flow.
- The bridge's native state provides only `state`. The flow treats a live
  packet as a candidate. To establish freshness, the `health_check` response
  must come from the authorized source during the same session with
  `retain: false`, a positive result, and the unique challenge identifier
  within 5 s. The flow requires one proof at the start and a second after
  60 s. A session change or another `offline` cancels confirmation. A return
  without proof leaves the incident open.
- The response proves that the Zigbee2MQTT process responds over MQTT. The
  endpoint leaves the radio unqueried. The emulator uses the Zigbee2MQTT
  2.14.4 response format. The proof verified authorship under the lab ACL.
  Before enabling this branch in the house, prove exclusive authorship on
  the relevant topics or provide proof authenticated at the source.

## Replays

The synthetic control uses two MQTT delivery variants when the bridge returns.
The live variant closes the incident with valid proofs. The retained variant
leaves it open. The test broker supplies the `retain` values.

The collection-loss scenario leaves the incident open after an ambiguous
return and closes it as observation restored when proof is available. The
suite also covers ACL, deadline, nonce, a new session, maintenance protection,
reclassification, and reminder deduplication.

## Files and execution

- The [generator](montar.cjs) writes the canvas JSON to standard output.
- The [replay](testar.cjs) runs the canvas in Node-RED and drives scenarios with
  real MQTT. It advances the policy clock to verify deadlines without waiting
  60 s or 24 h. State exists only in the disposable instance.
- The [runner](executar.sh) uses local images. Mosquitto uses `--network none`.
  Node-RED shares only that namespace's loopback. The script avoids mounting
  production directories, generates ephemeral test credentials, and removes
  both instances on exit. The output contains one JSON result per line.

Run from the repository root.

```bash
scripts/run-resource-safe.sh bash nodered/tools/previews/zigbee-mqtt-proof/executar.sh
```
