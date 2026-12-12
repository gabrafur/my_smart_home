# Canonical Codex alerts in Node-RED

[Português (primary)](CODEX_ALERTAS_NODERED.md) · [English](CODEX_ALERTAS_NODERED.en.md)

The `alertas_codex` tab is the only source of the level and delivery decisions
of Codex alerts. Home Assistant keeps producing raw telemetry and keeps the
historical entities; `sensor.codex_nivel_de_alerta` only consumes the value
published in `input_text.codex_nivel_alerta_canonico`.

## Visual policy

The group `0. PARÂMETROS AJUSTÁVEIS DO CODEX — edite aqui`, in the top-left
corner of the tab, holds the canonical values. Double-click the block you want
to change and deploy:

- usage warning: 70%, between 10% and 95%;
- critical usage: 90%, between 20% and 100%, always above the warning;
- minimum cache efficiency: 60%, between 0% and 100%;
- minimum balance of extra credits: 10, between 1 and 100;
- critical cooldown: 1 h, between 1 h and 24 h;
- cooldown of the other alerts: 6 h, between 1 h and 48 h;
- retry of a pending delivery: 60 s, between 10 s and 600 s.

Invalid values do not replace the last valid persisted policy. The old
`input_number.codex_alerta_*` were kept for compatibility and history, but they
no longer take part in the decision and do not appear on the dashboard.

## Flow and effects

Telemetry is accumulated in isolated production and test snapshots. Visible
`switch` blocks show availability, current level, whether the summary is
enabled, the source that changed, whether there is a candidate, the cooldown and
the two final gates.

Node-RED publishes the canonical level and, when allowed, runs four effects: a
push to `mobile_primary`, an update of the last text/time and a persistent
notification. The cooldown only starts after Home Assistant accepts at least
one channel. A pending item stays persisted and is reassessed every 60 s, but
the real release interval comes from the visual policy.

## Safe test and rollback

On the canvas, run `TESTE 1: reset`, then attention, duplicate, unavailability
and summary. The events go through the real snapshot, decisions and cooldown.
The gates divert the publication and the four services to the terminal that
records `CODEX_ALERT_DRY_RUN`, `simulated: true` and `dispatched: false`.

For a rollback, restore the generator, `flows.json`, the package and the
dashboard from Git; restart Home Assistant first and then only Node-RED. No
historical entity was removed.

## Validation

```bash
cd nodered
npm run flows:update-codex-alerts
npm run flows:validate
npm run flows:validate-layout
npm run flows:render-strict -- alertas_codex
node tools/test-notification-reliability.mjs
```
