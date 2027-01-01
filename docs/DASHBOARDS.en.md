# Home Assistant dashboards

[Português (primary)](DASHBOARDS.md) · [English](DASHBOARDS.en.md)

The dashboards are split by audience and frequency of use, not by technology.
Sources live in `homeassistant/dashboards/`. Both security dashboards use storage. The other YAML dashboards are registered in
`lovelace.dashboards` of `homeassistant/configuration.yaml`.

| Dashboard | Route | Who sees it | Tabs | File |
| --- | --- | --- | --- | --- |
| Casa | `/painel-casa` (system default) | Everyone | Início, Ambientes, Alarme e presença, Rotina | `casa.yaml` |
| Home | `/casa-en` | Administrators only | Home, Rooms, Alarm and presence, Routine | `en/casa.yaml` (generated) |
| Carro | `/creta-viagens` | Everyone | Visão geral, Detalhes | `vehicle_primary.yaml` |
| Car | `/creta-en` | Administrators only | Overview, Details | `en/vehicle_primary.yaml` (generated) |
| Map | `/map` (native) | Everyone | Map | `location.yaml`, applied by `consolidated_map` |
| Chat | `/chat-assistants` | Everyone | Codex | `chat.yaml` |
| Segurança | `/painel-seguranca` | Everyone | Visão geral, Portões e acessos, Gravador e canais, Câmeras, Área externa, Área interna, Gravações | `seguranca.yaml` ([cameras](SEGURANCA_CAMERAS.en.md)) |
| Security | `/seguranca-en` | Administrators only | Overview, Gates and access, Recorder and channels, Cameras, Street side, Inside the lot, Recordings | `en/seguranca.yaml` (generated) |
| Energia, Energy | `/house-energy-pt`, `/house-energy` | Everyone | Energy, History | `energia.yaml`, `en/energia.yaml` (generated) |
| System | `/painel-sistema` | Administrators only (`require_admin`) | Health, Server, Network and backups, Batteries, Codex, RTX 4070, Zigbee | `en/sistema.yaml` (generated from `sistema.yaml`) |

The Casa dashboard is the system default (system data `frontend` ›
`core.default_panel = painel-casa`). The administrator's account uses the
English profile, with the personal default `casa-en` and the Portuguese
dashboards hidden from its sidebar; the residents use the Portuguese profile and
do not see the English copies. Energy, Calendar, To-do lists, History and
Logbook stay native.

## Languages

Native Home Assistant texts (states, menus, dialogs) follow each person's
profile language. The texts written in the dashboards do not change per user in
Lovelace, so each dashboard has a Portuguese source and an English copy:

- **Source**: `homeassistant/dashboards/*.yaml`, in Portuguese. Every change is
  made here.
- **Catalog**: `homeassistant/dashboards/i18n/en.json` — `exact` for titles,
  names and confirmations; `keep` for what is the same in both languages;
  `phrases` for Markdown/Jinja fragments; `navigation` to point links to the
  copies.
- **Generator**: `node scripts/dashboard-i18n.mjs` writes
  `homeassistant/dashboards/en/*.yaml`. `--check` (part of
  `make validate-homeassistant`) fails if the copy is out of date, if
  Portuguese text is left over or if the translation changes entities, actions,
  conditions or template logic.
- The Codex chat card picks Portuguese or English from the profile language.
- These stay as they are: texts produced by sensors and by Node-RED, entity
  names, the Map dashboard (English by project decision) and the phrases Alexa
  speaks.

## Mandatory layout

Since 2026-12-27, by the owner's decision, every new or changed dashboard follows the “Casa Vitória” layout: Sections with up to three columns, a header and badges, one title per section, half-width tiles for commands and simple values, full width for summaries and charts, and an attention section only when something is wrong. The rules below are the installed form of that layout; the checklist for anyone changing a dashboard is in `.codex/instructions/dashboards.md`. Content stays on the page the owner named.

## Design rules

On Home, Security has one card per gate, with its status and the Operate button together. The status comes from the contact sensor and tapping it leads to the details. The button asks for confirmation and names the gate. Without a confirmed reading the card shows “Unconfirmed”; without the button it shows “Control: Unavailable”. The office door and the NVR ping are status lines that do not look like buttons; the door gets an amber card when it is not closed. The same gate card appears on the home dashboard’s security tab and, for the car gate, in Rooms. The alarm stays on the security tab. Home keeps the other controls in their own sections without an additional shortcut section. Routine retains the vacuum controls, battery and mode.

The gate card is the native `entities` card, because a `tile` cannot confirm a button or act on another entity. The state text is Home Assistant's own: a contact out of place reads “Open”, although it only proves the gate is not closed.

- **`casa` theme** (`homeassistant/themes/casa.yaml`), light and dark modes,
  set as the server's default theme (`frontend.set_theme`). Blue is the
  interface color; brass marks what is lit; green, amber and red are reserved
  for states.
- **Sections layout** with the native grid: half-width tiles for commands, full
  width for climate, vacuum, alarm and lists. On the computer, the tall
  sections of Server, Codex and RTX take more than one grid row (`row_span`,
  with `dense_section_placement`), and the short ones fit beside them instead
  of leaving holes; on RTX, the accumulated total, the GPU samples and the
  explanation are sections of their own so they fit under "Agora" (now). On
  the phone, with one column, the order does not change. The values were
  measured in the browser between 1366 and 1920 px; when adding or removing a
  section in these tabs, measure again.
- **Vacuum** repeats the application screen: room map, time, area, battery,
  commands and the area cleaned over 7 days. The map is a fixed drawing without
  the position of the robot, and the house icon marks the dock. The floor plan
  stays out of Git: each language reads `robot_map.yaml` from its own folder,
  with the image as `data:`. Without that file the dashboard does not open; in a
  restore, bring it from the backup.
- **One title per section** (`heading` card); the cards below do not repeat a
  title.
- **Short names on the card**, without renaming entities: Alexa, Node-RED and
  automations keep seeing the original names.
- **A physical action confirms or opens the native dialog.** The gate asks for
  confirmation everywhere. The alarm opens the keypad that requires a code.
  The lock leads to the Car dashboard, where commands go through the
  coordinator. Restart and shutdown controls for the Raspberry and the PC are
  in System and ask for confirmation.
- **Technical open items live in System** (section “Pede atenção”, needs
  attention, only visible when something is wrong). The Casa dashboard shows
  the state of the house, not the server.
- **Health** is System's lobby: it shows the current state and leads to the
  detail tabs, in order of importance. At the top, “Pede atenção” only when
  there is an open item (a routine failed, power supply, active throttling,
  disk, car key battery, floodlights) and says since when. Then come Server
  (state and the four vital signs: CPU, temperature, memory and disk),
  Services, Backups and restore, Commands, Codex and RTX and Security diagnostics, side by
  side when there is width and stacked on the phone. Each block's title opens
  the matching tab; the header has the alarm and a security shortcut. Current indicators of
  connection, Node-RED, backup, vault and MCP appear once, in Health. Node-RED
  is green from its own running runtime and red only while the watchdog keeps
  the incident open. When a Tuya device is offline, Services gets an amber
  block "Aparelhos Tuya fora do ar" (Tuya devices offline), in the same format
  as the other services, with the confirmed count and since when; with all of
  Tuya online the block goes away. The device name and the clocks are in
  Network and backups. The four commands ask for confirmation.
- **Support tabs** bring the detail without repeating the lobby, with actions
  and states at the top of each section. **Server** opens with the routines, one
  row per routine: the color is the result of the last run (green ran as
  planned, amber skipped, partial, late or retrying, red failed), the time comes
  from the run's own time and not from `last_changed`, which a reload resets,
  and next to it is what changed or the Run button, which asks for
  confirmation. Processing, memory and storage start with the history of the
  vital signs whose current value is in the lobby; then come power and
  cooling, the emergency air conditioner (the Node-RED plan that turns on the
  office air conditioner: green ready, amber CPU above the trigger, blue holding
  the air on, red when it should have acted and did not or the air
  conditioner, the reading or Node-RED is missing; below, the rule in force
  now, the last peak above the trigger with how long it lasted and the last
  activation), system disk, disk usage per category, history comparisons and
  the diagnosis of the readings. **Network and backups** brings together Tuya
  (the offline device by name), the outage and recovery clocks, the
  Raspberry's network with local and external IP, each unit of the MCPs and
  the vault, the backups (one row per copy, with the color of the last attempt,
  its time and the reason when it did not complete, plus the schedule and size
  of the HA backup; the last confirmed copy only shows when the last attempt
  did not confirm) and the updates with each integration's logo. **Batteries**
  shows the fixed devices of the house and the car (on Sundays at 10:00 the
  `aviso_semanal_baterias` flow sends a push to the primary phone only if one
  of them is below 25% or has no reading); phones and the rest live in the
  native **Maintenance** dashboard, which the title “Todos os dispositivos”
  (all devices) opens, because the repository is public and keeps no personal
  identifiers.
- **Indicators instead of tables in System.** Percentages use a bar
  (`bar-gauge`), quantities that vary use a mini graph (`trend-graph`), and both
  sit in a row, at full width. Half width only for simple values with a short
  name. Each history graph has a single unit. Tables are limited to
  diagnostics. The color follows the data's family when everything is normal:
  blue for processing, purple for memory, indigo for storage, cyan for network,
  pink for thermal and power and dark purple for AI. Green, amber, red and gray
  are reserved for state, and batteries use the native color by charge. Each
  state color maps 1:1 to a canonical state or `binary_sensor` of the producer,
  with one tile per state and mutually exclusive `visibility`. The dashboard
  computes no threshold, freshness or classification. A gauge without a reading
  (disk growth without history, GPU with the PC off) disappears instead of
  showing “unavailable”.
- **Time in System.** A past event shows as relative (“2 hours ago”); a future
  schedule with date and time (`time_format: datetime`, like the weekly Codex
  reset and the next backup); a duration as a total (the server “up for”); and
  “since when” comes from the state's own `last_changed`, shown next to the
  state when it leaves normal. Clock rows use `time_format`, never an ISO date
  or raw UTC. A clock the producer publishes as null (for example, the VPN that
  never dropped) is hidden by a conditional row `condition: not` with
  `state: [null]`, evaluated on the server; without it the frontend would show
  the zero date (“57 years ago”).
- **External IP** comes from `packages/external_ip.yaml`: a `command_line` that
  queries an IP echo service once an hour. It is a network identifier: Eva's
  exposure rules hide every `_ip_address` entity and the dashboard's read-only
  projection omits it.
- **The gate relay shows up for no one.** `switch.rele_acionador_portao` is only
  pulsed by the Node-RED `garagem` flow. It enters no dashboard (test
  `test_gate_relay_is_never_shown_on_a_dashboard`), is hidden in the entity
  registry (`hidden_by: user`, it disappears from the automatic area pages) and
  is not exposed to Assist, so neither conversation nor voice triggers it.
  Eva's broker also refuses it. Whoever wants to open the gate uses
  `button.acionar_portao_da_garagem`, which confirms and goes through the
  flow's guards. To revert: Settings › Entities › relay › Visible, and Settings
  › Voice assistants › Expose.
- **Pedestrian gate**: the dashboard uses `button.acionar_portao_de_pedestres`,
  which Eva does not drive. Any HA user who can control the entities, or a token
  of theirs, can press the button or switch the relay on through the API, without
  the card's confirmation. Hiding is not an ACL. Before deploying, check that the
  relay is hidden and that relay and button are not exposed to Assist
  ([guide](PORTAO_PEDESTRES_BOTAO.en.md)).
- **Public roles**: people appear through the role trackers
  `device_tracker.resident_*_location`; devices with a personal name come in
  through an area card, without citing the `entity_id` in the repository.

## Energy

The native `/energy` page is generated by Home Assistant: it takes only energy and power sources, with no cards, commands, voltage or current, and its address cannot be replaced. The meter therefore has its own dashboard, for every user: `/house-energy` in English and `/house-energy-pt` in Portuguese. `homeassistant/www/energy-page-redirect.js` sends the Energy sidebar item and every `/energy` address to the copy in the language of the profile; the copies stay out of the sidebar so they do not appear twice. `/config/energy` does not change. To revert, remove the module from `extra_module_url`, show the dashboards in the sidebar and restart Home Assistant.

- **Energy**: current and average power, counter, consumption with the same native cards as `/energy`, one section per phase, power by phase over 24 h, commands and protection limits. “Attention” appears only when Node-RED or the meter reports something.
- **History**: energy by phase, power, current, voltage, power factor, frequency, temperature and the record of commands, limits and alerts. Home Assistant keeps the details for 30 days (`purge_keep_days`) and the statistics of the measurements indefinitely; the one-year chart uses the statistics.
- **Commands**: the main switch and the resets ask for confirmation, with no shortcut on hold or on the icon. The timer and the limits open the native dialog. Turning the switch off can leave the house without power, internet and automations.
- **Consumption** uses the source configured in Settings › Dashboards › Energy.
- **Eva and MCP**: `ha_states_read`, `ha_entities_read` and `ha_history_read` read the meter; the main switch is refused, limits and resets are accepted, and the timer is not callable there ([lights and commands](raspberry-mcp/reference/household-lights.en.md)).

## Office air conditioner

The air conditioner has its own section in Início and an identical one in
Ambientes › Escritório, without depending on Home Assistant's default dialog
(the owner's requests on 28 and 29/11/2026):

- the title shows the temperature measured in the room;
- **main card** (full width): mode and measured temperature; **tap turns it on
  or off** (`climate.toggle`, returns to the last mode) and **hold** opens the
  native dialog; mode buttons (off, cool, dry, fan) and target temperature with
  − and +;
- **2×2 grid of half width** right below: fan and swing as lists that show the
  current value, display light with a switch and an off timer with − and +.
  Each has a control at the bottom, so the rows have the same height, and none
  repeats the value in a state line (`hide_state`), because the control itself
  already shows it (the timer without a schedule would show as "Unknown").
- in **Início**, the section takes two columns on the computer
  (`column_span: 2`): the main card on the left and the 2×2 grid on the right,
  so the section is almost half as tall and fits next to Security. On a phone Home Assistant
  shrinks the section to one column and the order does not change.

The test `test_office_ac_is_fully_controlled_without_the_default_dialog` keeps
any of these controls from disappearing or going back to full width.

## Speaking on Alexa

The Início tab section has the text field, the **Falar agora** (speak now)
button and quick phrases ("O jantar está pronto!", "Estou chegando em casa." and
"Desce aqui, por favor."). The phrases are short statements: on 20/11/2026
Alexa read the question form "Pode descer aqui, por favor?" as another phrase,
although the hub recorded the exact text. A quick phrase only fills the field;
the button is always what speaks. The button
(`button.ler_mensagem_na_alexa`, package `alexa_text_announcements.yaml`)
publishes `alexa_text_announcement_requested` and then clears the field, which
confirms the send and avoids repeating the previous message. Target and
delivery stay in the Node-RED `hub_notificacoes_alexa` hub, which records each
accepted text in the notification history of the `alexa` channel (see
[`NODERED_NOTIFICATION_HUBS.en.md`](NODERED_NOTIFICATION_HUBS.en.md)) — the place to
check what was sent when Alexa says something else. The phrases are the same in
the English copy, because they are what Alexa speaks at home.

## Pet feeder

In the Rotina tab, **Servir ração** (serve food) opens the native dialog of the
entity `number.area_de_servico_comedouro_cachorros_manual_feed` (Tuya Local) (1 to 40 portions): choosing the amount serves the
food right away, with no other confirmation, like any HA numeric control. The
tiles next to it show whether it is serving and the last portion.

## Accounts and preferences

- **System default:** the Casa dashboard (`frontend.system_data` ›
  `core.default_panel = painel-casa`), for whoever has not chosen another.
- **Administrator (English profile):** personal default `casa-en`; sidebar with
  Home, Car, Map, Chat, System, Energy, Calendar, To-do, History, Logbook and
  Media. Overview, Casa and Carro are hidden.
- **Residents (Portuguese profile):** Casa, Carro, Mapa, Chat and the native
  dashboards. Dashboards with `require_admin` do not show up for them.
- **Theme:** `casa` as the server default, light and dark following the device.
- The owner account created at installation has no password or tokens and
  cannot be deleted by Home Assistant; it stays as it is.

Sidebar order and the personal default dashboard are each user's preferences
(Profile); the administrator does not change other people's.

## Tests

`homeassistant/tests/test_casa_dashboard.py` ensures the house controls stay on
the Casa dashboard, that the gate always confirms, that alarm and lock do not
act on a tap, that the gate relay shows on no dashboard, that server commands
only exist in System and that System and the English copies require an
administrator. `node scripts/dashboard-i18n.mjs --check` (in
`make validate-homeassistant`) ensures the English copies are up to date. The
backup, formatting, RTX and Alexa tests read `sistema.yaml` and `casa.yaml`.

## Rollback

Each change is a commit; `git revert` followed by a Home Assistant restart
restores the previous dashboards. The system default goes back to Overview in
Settings › Dashboards, and the theme in Profile › Theme or with
`frontend.set_theme` (`name: default`).
