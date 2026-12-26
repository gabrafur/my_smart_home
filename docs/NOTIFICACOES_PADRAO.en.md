# Notification standard (phone and Home Assistant)

[Português (primary)](NOTIFICACOES_PADRAO.md) · [English](NOTIFICACOES_PADRAO.en.md)

Owner's rule (11/12/2026): phone notifications and Home Assistant persistent
notifications follow the same layout and text standard, and every notification
exists in **Portuguese (pt-BR) and English (en)**. Each recipient gets the
version in their language; today both residents and the Home Assistant panel
use pt-BR.

The implementation lives in the Node-RED hubs
([hub contract](NODERED_NOTIFICATION_HUBS.en.md)): the producer sends plain text
and the hub applies the layout. The formatter is a pure function,
[`notification-format.mjs`](../nodered/tools/notification-format.mjs),
embedded by the generator in the hubs' validation Function nodes.

## Layout

| Part | Phone | HA persistent |
| --- | --- | --- |
| Title | `<marker> Area: subject` | `Area: subject` (no marker) |
| Body | short running text | the same text in Markdown: bold sections and a `_Origem: …_` footer |
| Time | local (`dd/mm/yyyy, HH:MM`, America/Sao_Paulo) | same |

Markers by severity (phone only):

| Marker | Severity | When |
| --- | --- | --- |
| 🔴 | `critical` | something stopped or failed and affects the house |
| 🟠 | `warning` | attention: degradation, reminder, limit getting close |
| 🟢 | `resolved` | the condition was resolved (phone only; in HA the notice is removed) |
| 🔵 | `info` | informational, no action |
| 🧪 | test | title with `TESTE` or `test_mode` |

The persistent title carries no marker because the HA panel already styles
notices and Eva's notice reader (MCP) recognizes known notices by the exact
start of the title. For the same reason the `TESTE — ` prefix is kept. The
footer and the bold sections come after the start of the message and do not
change that recognition.

The hub normalizes without changing the meaning: it removes a manual emoji from
the start of the title and body, replaces the first ` - `/` — ` of the title
with `: `, drops a final period from the title, capitalizes each line, ends the
body with punctuation and converts UTC ISO times (`2026-12-10T15:04:36Z`,
`… UTC`) to local time. In the persistent notification, `O que fazer:` (what to
do) and `Onde olhar:` (where to look) become their own bold paragraph, as do
labels at the start of a paragraph (`Ocorrência:`, `Detectado em`,
`Diagnóstico:`, `Motivo:`).

## How to write the text

- **Title:** `Area: subject`, up to ~45 characters, a short phrase without a
  final period. The area is the equipment or system (`Cofre`, `Raspberry Pi`,
  `Portão da garagem`, `Codex`); the subject states the condition (`fora do ar`,
  `travado`, `armazenamento em alerta`).
- **Body:** 1) what happened, with the value that matters; 2) the effect on the
  house, if any; 3) `O que fazer:` (`What to do:` in English) with the concrete
  action, when the resident needs to act. Complete sentences, with accents in
  Portuguese, without code jargon when there is a common word.
- **Phone limit:** 240 characters in the body, in each language, with the
  longest values. The phone cuts the rest. Keep the reason and the first
  action; the full text stays in Home Assistant. If one text cannot serve both,
  also send `mobile_message`.
- Do not write an emoji, marker or ISO time in the text: the hub takes care of
  that.
- Time in text: prefer leaving ISO for the hub to convert; if the producer
  formats it, use local `dd/mm/yyyy, HH:MM`.
- No private data (real names of people beyond the roles, addresses,
  coordinates) — the same rule as the public boundary.

## Bilingual contract

Optional fields of `msg.notification`, accepted by the mobile and persistent
hubs:

| Field | Contract |
| --- | --- |
| `severity` | `critical`, `warning`, `resolved` or `info`; also accepts the existing vocabularies (`high`→critical, `medium`→warning, `normal`/`low`→info, `recovery`→resolved). Without a valid value, the hub infers it from the title. |
| `translations.en.title` | title in English |
| `translations.en.message` | message in English (required when `translations` exists) |
| `translations["pt-BR"].mobile_message`, `translations.en.mobile_message` | short text for the phone only, in each language; without it, the phone uses the full message |

The text in `msg.payload` and `notification.title` is the pt-BR one. The hub
generates both versions (`_notification_hub_formatted["pt-BR"]` and `.en`) and
each recipient's send node picks the one in its language. Without
`translations.en`, the English version reuses the pt-BR one and the history
records `translation_missing: true`. A malformed translation never blocks the
alert: the hub uses pt-BR.

Adapters whose title comes from a simple path (`alert.title`,
`_notification_hub_shared.title`, `…payload.title`) automatically pass on
`translations` and `severity` from the same object; the producer only has to
fill them in.

### Language of each recipient

The map lives in `NOTIFICATION_LANGUAGES` of `notification-format.mjs`:

```js
resident_primary: "pt-BR", resident_secondary: "pt-BR", persistent: "pt-BR"
```

For a new resident who prefers English, map the logical role to `"en"`,
regenerate with `npm --prefix nodered run flows:update-notification-hubs` and
`node nodered/tools/generate-native-notification-languages.mjs`. Deploy the
affected nodes and reload the Home Assistant templates.

### Limit on the way to the phone

- In the global observer, `global_observer_mobile_copy` picks the short text
  when the full one does not fit. It also adds, only in Home Assistant, the
  sentence that explains why the push was held overnight or during maintenance.
- In the hub, `notification_hub_mobile_fit` is the last resort. It keeps the
  first sentence of the reason and of the action, cuts the rest and logs
  `NOTIFICATION_MOBILE_TRIMMED`. That log points to a text to shorten at the
  source.

## Rule for new notifications

Every new or materially changed notification:

1. goes through the hubs (no direct `notify`/`persistent_notification` in
   Node-RED — already validated by `flows:validate`);
2. sends the pt-BR text **and** `translations.en`, plus `severity`;
3. follows the title and body standard above, without a manual emoji;
4. gets a test: `test-notification-format.mjs` fails if a new `source` reaches
   the hubs without passing on `translations`.

The native notifications in
[`raspberry_pi_system_health.yaml`](../homeassistant/packages/raspberry_pi_system_health.yaml),
[`nodered_flow_health.yaml`](../homeassistant/packages/nodered_flow_health.yaml),
[`portao_garagem.yaml`](../homeassistant/packages/portao_garagem.yaml) and
[`codex_prompt_inbox.yaml`](../homeassistant/packages/codex_prompt_inbox.yaml)
render the title and body by the recipient's logical role or by the panel
language (`persistent`). The macro
[`notification_text`](../homeassistant/custom_templates/notification_languages.jinja)
is generated from the same map used by the hubs and runs inside Home Assistant.
The watchdog works with Node-RED unavailable. In the Codex inbox, the text the
person sent is kept as the content of the notice, with title, priority and
instructions in the panel's language.

## Producer catalogs

The pending catalog `NOTIFICATION_TRANSLATION_PENDING_SOURCES` is empty. The
producers build the text in presentation steps, with facts and values from the
decision stages. The tests of each tab and the global Function node budget still
apply.

The observer keeps `alert.translations.en` and `observer_alert.translations.en`
from domain producers. Operational diagnostics that go through the catch carry
`copy_kind` and `copy_facts` to the observer's visual catalog. The catalog keeps
node names, diagnostic codes and other technical details next to the localized
explanation. The fallback still protects the send when a translation is missing
or invalid.

The Alexa announcement of `alarme_casa` belongs to the voice hub. The location
update requests of `localizacao_pessoas` are silent Companion App commands.
Voice announcements and silent commands are outside the phone and HA text
contract.

## Tests

```bash
node nodered/tools/test-notification-format.mjs
node nodered/tools/test-notification-hubs.mjs
node nodered/tools/test-notification-history.mjs
node nodered/tools/test-mobile-notification-length.mjs
```

`test-mobile-notification-length.mjs` measures the final text of every route to
the phone and fails above 240 characters. A new route needs a case there. Native
Home Assistant notices are measured in
`homeassistant/tests/test_native_notice_localization.py`.

The hubs' `TESTE` still ends in the dry-run, now with the text formatted in both
languages; no test of this standard sends a real push.
