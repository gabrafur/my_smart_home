# Canonical Node-RED notification hubs

[Português (primary)](NODERED_NOTIFICATION_HUBS.md) · [English](NODERED_NOTIFICATION_HUBS.en.md)

Business flows do not call phones, Alexa or `persistent_notification`
directly. The output boundary lives in three independent and visually explicit
tabs:

- `hub_notificacoes_moveis`;
- `hub_notificacoes_alexa`;
- `hub_notificacoes_persistentes_ha`.

Layout, text and language follow the [notification standard](NOTIFICACOES_PADRAO.en.md):
the producer sends plain text in pt-BR (and `translations.en`), and the mobile
and persistent hubs apply the common layout and pick each recipient's language.

The public recipient names are logical roles. Resolving them to the private
service or device stays exclusively in `public_bindings`; no new private
identifier is written to `flows.json`.

## Mobile notification hub

Canonical entry: link call `notification_hub_mobile_in`.

| Field | Required | Contract |
| --- | --- | --- |
| `msg.payload` | yes | non-empty message |
| `msg.notification.source` | yes | non-empty logical origin |
| `msg.notification.recipients` | yes | explicit list with `resident_primary`, `resident_secondary` or both |
| `msg.notification.profile` | yes | `simple`, `actionable` or `background_command` |
| `msg.notification.title` | no | text title |
| `msg.notification.data` | no | Companion App metadata kept without destructive normalization |
| `msg.notification.severity` | no | `critical`, `warning`, `resolved` or `info` ([standard](NOTIFICACOES_PADRAO.en.md)) |
| `msg.notification.translations` | no | `{ "en": { "title", "message" } }`; required in new notifications |
| `msg.notification.test_mode` | no | diverts to the dry-run terminal |
| `msg.notification.delivery_under_test` | no | allows only the push smoke test already authorized and identified as `TESTE` |

Routing is fail-closed. A missing, empty or duplicated list, or one with an
unknown role, `all`, `both` or `broadcast`, is rejected before any service.
There is no default recipient. The rejection produces
`notification_delivery.status = rejected`, a red status on the node and the
sanitized log `NOTIFICATION_HUB_REJECTED`; the message content is not included
in the log.

Profiles:

- `simple`: keeps `mobile_primary/notify_3` or `mobile_secondary/notify_2` and
  `queue: all`;
- `actionable`: keeps `notify_actionable`, including `tag`, `actions`, URL,
  sound, push, interruption level and the other keys in `notification.data`;
- `background_command`: accepts only `request_location_update` and
  `clear_notification`, keeping `queue: first`.

Conceptual examples of a Change Node before the link call:

```text
msg.payload = "Mensagem"
msg.notification = {
  "source": "meu_fluxo",
  "recipients": ["resident_primary"],
  "profile": "simple",
  "title": "Título"
}
```

Swap the list for `["resident_secondary"]` for the secondary phone. For both,
the list must be exactly explicit:

```json
{"recipients":["resident_primary","resident_secondary"]}
```

Never omit `recipients` and never create a fallback to everyone.

## Alexa notification hub

Canonical entry: link call `notification_hub_alexa_in`.

| Field | Required | Contract |
| --- | --- | --- |
| `msg.payload` | yes | non-empty text to announce |
| `msg.notification.source` | yes | logical origin |
| `msg.notification.targets` | yes | explicit list of logical targets |
| `msg.notification.mode` | yes | currently `announce` |
| `msg.notification.data` | no | additional options passed to the current binding |

The only target observed in the audit was `voice_assistant_primary`, which keeps
exactly `public_bindings` with role `mobile_primary` and action `notify`. There
is no fallback to every Alexa. A missing or unknown target is rejected without
an announcement.

The `iluminacao_externa` source uses the unqueued output. Lighting results
are discarded during a connection loss. Other sources keep their queue.
Check both outputs with `node nodered/tools/test-notification-hubs.mjs`
and use the hub dry run to test without making an announcement at home.

The **Falar na Alexa** section of the Casa dashboard (`/painel-casa/inicio`)
publishes the event `alexa_text_announcement_requested` with the typed text. The
visual adapter in the hub itself trims spaces at the ends, limits the contract
to 255 characters and pins `source=chat_dashboard`, `mode=announce` and the only
allowed target, `voice_assistant_primary`. The dashboard does not call Alexa,
`notify` or `media_player` directly.

```text
msg.payload = "Atenção: evento confirmado"
msg.notification = {
  "source": "meu_fluxo",
  "targets": ["voice_assistant_primary"],
  "mode": "announce"
}
```

## Home Assistant persistent notification hub

Canonical entry: link call `notification_hub_persistent_in`.

| Field | Required | Contract |
| --- | --- | --- |
| `msg.payload` | in `create` | non-empty message |
| `msg.notification.source` | yes | logical origin |
| `msg.notification.operation` | yes | `create` or `dismiss` |
| `msg.notification.delivery` | yes | `queued` (`queue: all`) or `immediate` (`queue: none`) |
| `msg.notification.notification_id` | yes | stable ID, also used for update/replacement and removal |
| `msg.notification.title` | in `create` | non-empty title |
| `msg.notification.severity` | no | as in the mobile hub; in HA it does not become a marker |
| `msg.notification.translations` | no | as in the mobile hub |

Create or update:

```text
msg.payload = "Detalhes do incidente"
msg.notification = {
  "source": "meu_fluxo",
  "operation": "create",
  "delivery": "queued",
  "notification_id": "meu_incidente_estavel",
  "title": "Título"
}
```

Removing uses the same ID:

```text
msg.payload = ""
msg.notification = {
  "source": "meu_fluxo",
  "operation": "dismiss",
  "delivery": "queued",
  "notification_id": "meu_incidente_estavel"
}
```

### Resolved does not stay in Home Assistant

Owner's rule (22/11/2026): when the condition that created a persistent
notification clears, the notification is removed from Home Assistant. The
resolution does a `dismiss` of the original alert and does **not** create a
persistent "recovered" notice; when the recovery notice is useful, it goes only
to the phones (and to Alexa, if enabled). In the infrastructure monitors
(`monitoramento_vpn`, `monitoramento_cofre`, `monitoramento_internet`,
`monitoramento_zigbee`, `monitoramento_tuya`), the contract with `dismiss_id` is
the resolution: the gate `Resolução? remove o alerta; senão cria` sends only the
`dismiss` to the hub. `test-infrastructure-monitoring-flows.mjs` fails if any of
those monitors goes back to creating a persistent notification on resolution.
The same holds for `storage_health` (stable ID per condition; recovery only
removes), `backup_git` (success removes `git_backup_failure`) and
`alertas_codex` (forecast and usage with one ID each; forecast recovery and usage
back to `normal` remove).

Without a resolution signal, the owner's rule (23/11/2026) is to expire after
24 h: the `expiracao_notificacoes` tab reads HA's persistent notifications every
30 min (`persistent_notification/get`) and removes through the hub, one every
2 s, those created more than 24 h ago with these IDs: one-off node error and
internal failure of the global observer
(`nodered_observabilidade_global_node_error_*`, `..._monitor_internal_error_*`),
gate relay (`portao_garagem_rele_preso`), remote command and blocked update of
the vehicle (`vehicle_primary_remote_command_failed`,
`vehicle_primary_refresh_blocked`) and Codex notices without recovery
(`codex_alert_cache_low`, `codex_alert_credits_low`, `codex_alert_daily`,
`codex_alert_test`). The list is closed in
`nodered/tools/functions/notification-expiry-select.js`;
`test-notification-expiry-flow.mjs` fails if any of those IDs gets a `dismiss`
in another flow (then it must leave the expiry).

## Return, failure and mobile confirmation

The hub returns to the link call with `msg.notification_delivery.status` equal
to `accepted`, `failed`, `rejected` or `simulated`. The payload and the
`notification` object that existed before the adapter are restored before the
return, to keep the contracts of the confirmation and retry nodes.

Mobile actions did not change. Confirmation and cancel tokens, tags and
correlation keys are still built by the business flow and passed unchanged by
the `actionable` profile. The later `mobile_app_notification_action` event is
still consumed by the same nodes and with the same tokens.

Real service failures go back to the existing local handling and publish a
sanitized alert to the global observer. If the origin is already
`observabilidade_global`, the hub suppresses the feedback to prevent recursion.
Invalid contracts do not use the mobile observer: they are only rejected, so an
invalid recipient can never produce another push.

During HA startup, the explicit answer
`HomeAssistantError: Service public_bindings.call not found.` allows up to 12
new attempts, 5 s apart, to the same recipient. Only that answer proves the
service has not run the effect yet; timeout, disconnection and other errors do
not enter that retry. The mobile link call's budget is 180 s. The observer
ignores the known intermediate error, but exhaustion stays in the normal
failure handling. The observer's deduplication queries the latest state at
admission time, including for interleaved events.

To test without a push, run `TESTE: serviço ausente → espera → dry-run` in the
mobile hub's startup group. It uses the real normalization, decision and wait,
ending in the safe gate with `simulated: true` and `dispatched: false`. The
automated replay is in `test-notification-startup-replay.mjs`.

The five monitors that used to call the legacy infrastructure subflow also keep
their common gate: `title`, `message` and `id` must be present before any
branch. If one of them is missing, mobile, Alexa, persistent creation and
dismiss are all blocked and the discard is logged. After that gate, the two
mobile recipients go through explicit, independent calls, keeping the earlier
parallel fan-out.

## Inventory and migration equivalence

The baseline audit found 44 direct-effect nodes: 14 for the primary mobile role,
8 for the secondary, 4 for Alexa, 12 persistent `create` and 6 persistent
`dismiss`. There was no `all` mobile service and no broadcast node. Four
business notices had two explicit parallel outputs and the old shared subflow,
also with two explicit outputs, was used by five callers. So there were nine
logical routes for the two residents. The two outputs of the arrivals flow do
not form a broadcast: they are symmetric, exclusive routes, chosen by who is
arriving.

Each row below keeps event, recipient, content, queue and metadata. The old IDs
stay as adapter Change Nodes; the `__hub_call` suffix identifies the call to
the hub.

| Flow | Event / old nodes | Before | After / equivalence kept |
| --- | --- | --- | --- |
| `garagem` | `gar_notify_relay_on` | HA persistent, ID `portao_garagem_rele_preso`, queued | adapter with the same ID → HA hub `create/queued`; literal title and message equal |
| `iluminacao_externa` | `9d81b75a18d482f1` | Alexa on the current target | adapter → Alexa hub `voice_assistant_primary`; `notify_text` equal |
| `iluminacao_externa` | `ext_send_recovery_mobile` | primary mobile only, actionable | adapter → mobile hub `resident_primary` only; tag and actions `confirm_action`/`cancel_action` equal |
| `alarme_casa` | `alarm_notify_alexa` | Alexa on the current target | adapter → Alexa hub; `notify_text` equal |
| `resfriamento_raspberry_pi` | start: `349bc...`, `rpi_emergency_cooling_push_primary`, `rpi_emergency_cooling_alexa_primary` | HA persistent immediate + primary mobile only + Alexa | primary phone + HA hub; Alexa announcement disabled in the current configuration |
| `resfriamento_raspberry_pi` | normalization `a240a...` | HA persistent immediate | primary mobile only (the emergency alert is removed by `5dd0...`); snapshot/fallback equal |
| `resfriamento_raspberry_pi` | failure `ab4f...` | HA persistent immediate | HA hub `create/immediate`; attempts, reason, temperature and ID equal |
| `resfriamento_raspberry_pi` | `5dd0...`, `36968...`, `4b48...` | three immediate dismisses | HA hub `dismiss/immediate`; the three IDs stay equal |
| `storage_health` | `storage_notify`, `storage_notify_secondary`, `storage_notify_persistent` | both phones + HA persistent queued | primary phone + HA hub with a stable ID (`raspberry_storage_alert` or `raspberry_storage_collection`); recovery only dismisses; secondary phone disabled |
| `localizacao_pessoas` | `564fd...` | `request_location_update` command to the primary only, queue first | mobile hub `background_command`, `resident_primary` only, queue first |
| `localizacao_pessoas` | `e0b7...` | `request_location_update` command to the secondary only, queue first | mobile hub `background_command`, `resident_secondary` only, queue first |
| `contexto_vehicle_primary` | manual refresh blocked | HA persistent immediate | HA hub `create/immediate`; `notification` object and ID equal |
| `contexto_vehicle_primary` | refresh failure | primary mobile only + HA persistent queued | independent mobile/HA hubs; `alert.title`, `alert.message` and ID equal |
| `contexto_vehicle_primary` | remote command failure | primary mobile + HA persistent queued | both phones for climate control, primary mobile for the other commands; keeps the diagnosis and the existing persistent notification |
| `contexto_vehicle_primary` | final confirmation of remote start or stop through Bluelink | both phones | deduplicated mobile notice after the provider's confirmation, without a persistent notice |
| `contexto_vehicle_primary` | refresh recovery | dismiss queued | HA hub `dismiss/queued`; ID equal |
| `iluminacao_seguranca` | floodlight on | both phones | two explicit calls, one per role; production/TESTE text equal |
| `iluminacao_seguranca` | floodlight unavailable | both phones | two explicit calls, one per role; reason and title equal |
| `alarme_desarme_chegada` | arrival confirmation | both phones, actionable | two explicit calls; tag, actions, titles and correlation equal |
| `recuperacao_rtx` | endpoint recovered | persistent dismiss queued | HA hub `dismiss/queued`; only if the global incident was opened, once per recovery, with the same ID |
| `alertas_codex` | alert accepted | primary mobile only + HA persistent queued | mobile/HA hubs; forecast and usage use one ID per condition (`codex_alert_forecast`, `codex_alert_usage`); forecast recovery and the usage level back to `normal` only dismiss; ack, retry and cooldown equal |
| `backup_git` | final failure | primary mobile only + HA persistent queued | mobile/HA hubs; ID `git_backup_failure`, ack and retry equal; a successful backup dismisses that ID |
| `notificacoes_chegadas_residentes` | `resident_secondary` approaches | secondary mobile only, actionable and time-sensitive | mobile hub `resident_primary` only; tag, sound, interruption level, dedupe and message equal |
| `notificacoes_chegadas_residentes` | `resident_primary` approaches | secondary mobile only, actionable and time-sensitive | mobile hub `resident_secondary` only; tag, sound, interruption level, dedupe and message equal |
| `notificacoes_chegadas_residentes` | smoke test requested | secondary mobile only | mobile hub `resident_secondary` only, with `delivery_under_test` and `TESTE` content; never includes the primary |
| `monitoramento_vpn` | confirmed drop/return | both + Alexa + HA persistent; dismiss on recovery | primary phone; HA persistent on the drop and only dismiss on recovery; secondary and Alexa disabled |
| `monitoramento_cofre` | confirmed failure, lock, failed rotation and return | (new on 05/12/2026) | primary phone; HA persistent on failure and only dismiss on return; secondary and Alexa disabled |
| `monitoramento_internet` | confirmed drop | both + Alexa + HA persistent | both phones + HA persistent; Alexa disabled |
| `monitoramento_internet` | confirmed recovery | both + Alexa + HA persistent + earlier dismiss | both phones + only dismiss of the drop alert; Alexa disabled |
| `monitoramento_zigbee` | drop/return/reminder | both + Alexa + HA persistent; dismiss when given | primary phone; HA persistent on drop/reminder and only dismiss on return; secondary and Alexa disabled |
| `monitoramento_tuya` | drop/return/reminder | both + Alexa + HA persistent; dismiss when given | primary phone; HA persistent on drop/reminder and only dismiss on return; secondary and Alexa disabled |
| `observabilidade_global` | confirmed incident | primary mobile only + HA persistent queued | mobile/HA hubs; smoke test, ack, queue and recursion suppression kept |
| `aviso_semanal_baterias` | Sunday 10:00, something below 25% or without a reading | (new on 11/12/2026) | primary mobile only, `simple`; one notice per ISO week; nothing to check sends no push; TESTE ends in the hub's dry-run |

## Private notification history — 7 days

Every successful service output in the three hubs also writes a JSONL line to
`nodered/notification-history/<channel>/<YYYY-MM-DDTHH>.jsonl` (UTC hour). The
directory is private, persistent in the `/data` volume and ignored by Git. It
does not depend on the Recorder or change Home Assistant's retention.

Each record contains `accepted_at`, `source` (origin flow), `channel`, logical
recipient/target, operation, profile, title, message, `data`,
`notification_id`, `_msgid` correlation and a flag for a real delivery test.
That format makes it possible to filter and replay incidents without recovering
the whole automation context. The content may contain residential data: exports
must stay private and be sanitized before sharing.

`status: accepted` means the call returned without an error, not that the phone
showed the message, Alexa spoke or someone read it. For a pair of phones there
is one line per individual acceptance, even if the other call fails.
Rejections, errors and calls still in the queue do not become accepted sends.
Background commands and removals of persistent notifications are recorded with
their profile/operation; they can be excluded in the analysis. There is no
retroactive reconstruction of sends.

The history group in each hub triggers cleanup at the start of the flow and
every 5 minutes. Retention is **7 × 24 hours**: old buckets are removed and the
boundary bucket is filtered by each line's timestamp, keeping the exact cut-off
instant. An expired record may stay until the next cycle (up to 5 minutes while
Node-RED is running); after a stop, cleanup resumes on startup. The purge does
not touch the current hour's file. Invalid JSON in the boundary bucket keeps the
file and reports a failure to the global observer. Write failures also follow
the tab's global catch, with the existing deduplication. Acceptance to the
caller does not wait for the file, avoiding resending a notification already
accepted because of a storage failure. There is a small loss window between the
external acceptance and the local write on an abrupt shutdown.

Manual test: in each hub, trigger `TESTE: registro sem escrita`. It goes through
the same serializer and ends in `simulated: true`, `dispatched: false`, without
writing to the history, sending notifications or cleaning real data. The
automated retention tests use only synthetic temporary directories:

```bash
node nodered/tools/test-notification-history.mjs
```

To query locally, use a JSONL reader on the files of the desired channel and
filter by `source`, `correlation_id` or `accepted_at`. The history is not
published on an HTTP endpoint or in Home Assistant's Logbook.

## Reconciling the delivery choices

The final column of the matrix above represents the current configuration; the
origin column keeps the migration's historical comparison. The generator keeps
the disabled channels explicitly and the tests reject reintroducing them. The
outdoor lighting recovery confirmation request ends on the phone, without an
additional Alexa announcement; the pending cancel still reaches the trigger
through a direct wire. Changes made in the editor must be reflected in the
generating source and the contracts before the next regeneration.

## Failures and required actions in the operational flows

`atualizacoes_diarias`, `revisao_documental_semanal` and
`guardiao_memoria_host` use the central observer, which forwards alerts to the
Home Assistant persistent hub and only to `resident_primary` through the mobile
hub. Successful completions and normal interventions produce no notices.

- **Updates:** execution failures, including a non-zero exit of the bridges,
  follow the error observer. Canonical HACS audit decisions, classification of
  an unknown source, firmware with automation explicitly disabled and a blocked
  dependency produce one notice per item/version. Observing an item already
  updated removes its persistent notice, without a recovery push. Confirming a
  dependency's update also closes its pending item. Firmware uses automation on
  by default; that decision closes an old approval request, without declaring
  the installation done. Real installation errors stay observable.
- **Weekly review:** `falha`, `indisponível`, the native state `unavailable` and
  a `parado` worker open an incident. `unknown` does not confirm recovery. Known
  working states close the incident without a push.
- **Memory:** failures and partial cleanup stay in the error observer.
  `pressure_no_safe_duplicate`, `pressure_no_safe_candidate` and
  `candidate_active` require intervention and open a single persistent
  incident. Waiting for observation or cooldown stays silent. A healthy state or
  recovery closes the notice without a push.

The decisions stay in the origin canvases. The **NOTIFICAÇÕES** group adapts
those decisions and keeps the lifecycle in persistent context; polling and
restart do not resend the same incident. Tests use a separate context. The new
outputs converge on `global_observer_alert_to_dispatch_in`, go through the final
gate and end in `global_observer_dry_run_terminal` when `test_mode` is on.

To test, use **TESTE 0: reset dos avisos**, run the synthetic inventory or
**TESTE: pressão sem ação segura**, repeat the scenario and then run the
recovery/healthy state. Check `simulated: true` and `dispatched: false` in the
global terminal. These tests run no updates, host commands or real sends.
`test-operational-alerts.mjs` covers the two delivery routes, repetition,
restart, recovery and silence; the additive regeneration lives in
`install-operational-alerts.mjs`, called by the global observer's generator.

## Tests and maintenance

The three tabs have manual `test_mode` controls that go through the same
validator and end in `simulated: true`, `dispatched: false`. They must never be
used to produce a real notification. The two real smoke tests that already
existed stay isolated and require `delivery_under_test`.

The TESTE gates of the mobile and Alexa hubs use
`notification.test_mode = true and $not(notification.delivery_under_test = true)`.
In JSONata, any comparison with a missing field answers false, and the earlier
form (`delivery_under_test != true`) sent the TESTE without the flag to the
phone. On 11/12/2026 that made the TESTE of the weekly battery notice reach the
owner's phone. `test-notification-hubs.mjs` now evaluates the three gates with
real JSONata: missing or `false` gives dry-run, `true` gives an explicit real
test.

Static commands:

```bash
npm --prefix nodered run flows:update-notification-hubs
npm --prefix nodered run flows:test-notification-hubs
npm --prefix nodered run flows:validate
npm --prefix nodered run flows:validate-layout
```

The generators that still build a legacy intermediate representation apply
`installNotificationHubs()` before writing the file. The validator blocks any
`public_bindings.call` with a `notify*` action outside the mobile/Alexa hubs and
any `persistent_notification.*` outside the persistent hub.

The internet, Zigbee and Tuya tabs are only regenerated through the canonical
chain `npm --prefix nodered run flows:update-infrastructure`. Each tab's
installers refuse to run alone: until 27/11/2026, running only the Tuya one
deleted about 180 production nodes (routes and hub wires created by later
steps). The chain uses `routeLikeApproved()`: it keeps each already approved
"Encurtar/Continuar" pair whose direct link still exists, does not create a pair
for a link production already draws directly and routes only new links.
`reconcileGeneratedFlows()` also ignores differences only in key order (rules,
styles). With the generator unchanged, the result is byte for byte equal to
`flows.json`, and `test-infrastructure-monitoring-flows.mjs` requires it.

Native Home Assistant notifications use a
[macro generated from the same language map](NOTIFICACOES_PADRAO.en.md#language-of-each-recipient).
The watchdog lives in `homeassistant/packages/nodered_flow_health.yaml` and
keeps the ability to alert even with Node-RED down.

## Canonical times and latency limits

The optional internal field `msg._notification_timing` goes through the request
adapters and the hubs. Its closed contract has exactly `version: 1`,
`source_observed_at`, `source_time_kind`, `first_detected_at` and
`policy_decided_at`. Times are ISO UTC or null. `source_time_kind` tells apart
`producer_occurrence`, `producer_observation` and `unknown`: the observation
time does not establish when the condition started on the equipment.

The [shared pure adapter](../nodered/tools/notification-timing.mjs) is
incorporated by the generators into the Function nodes, without extra modules in
the runtime. It validates only the structure and the order of the clocks. Each
JSONL record and hub receipt contains `timing` with the state `observed`,
`partial`, `unknown` or `clock_conflict`, a reason and the numeric intervals
`source_to_detection_ms`, `detection_to_decision_ms` and
`decision_to_accept_ms`. Missing times keep null intervals; invalid data is not
copied and does not prevent delivery. An order conflict keeps the valid times,
but keeps the intervals null. Do not read an ordered civil clock as proof that
the clock was not adjusted; the values are not monotonic durations.

`accepted_at` still marks the return of the call to Home Assistant. It does not
prove arrival on the phone/Alexa, human reading or execution by Eva. Measuring
the Events sender is another step and must not be added to these numbers to
invent an end-to-end latency. Old records stay intact, without retroactive
times. There is no change to recipients, commands, queues, confirmation
policies, deduplication or retry.

For tests without effect, use the existing failure, confirmation, healthy and
reset controls of `observacao_host`; the global terminal also records the time
metadata. The synthetic clock may advance past the real clock: in that case
`clock_conflict` and null durations are the expected result. In the three hubs,
`TESTE: registro sem escrita` goes through the serializer to its dry-run
terminal; without metadata, the expected result is `unknown`. The reviewed MCP
replay provides synthetic times and an opaque identifier to the same history
injects. The terminal emits `NOTIFICATION_HISTORY_TIMING_DRY_RUN` for
correlation, without a file or persistent test context. That consumed replay
does not authorize repeating it. Do not use the real push smoke test to validate
this metadata.

```bash
node nodered/tools/test-notification-timing.mjs
node nodered/tools/test-notification-history.mjs
```

The [sanitized acceptance](../scripts/raspberry-mcp/notification-timing.acceptance.json)
records application, rollback and reapplication through the MCP, with seven
steps of the host replay in each phase and three history terminals in the
instrumented phases. Those results prove the synthetic path and the loaded
version. Measurements of real incidents and full 24-hour coverage require
natural cycles.
