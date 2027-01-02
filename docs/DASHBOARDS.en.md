# Home Assistant dashboards

[Português (primary)](DASHBOARDS.md) · [English](DASHBOARDS.en.md)

> Installed on 02/01/2027: screens, cards and readings. The Node-RED parts described here arrive in their own deployments;
> until then, their cards show that there is no reading yet.

The dashboards are split by audience and frequency of use, not by technology.
Sources live in `homeassistant/dashboards/`. Both security dashboards use storage. The other YAML dashboards are registered in
`lovelace.dashboards` of `homeassistant/configuration.yaml`.

| Dashboard | Route | Who sees it | Tabs | File |
| --- | --- | --- | --- | --- |
| Casa | `/house-home-pt` (system default) | Everyone | Início, Cômodos e rotina, Jardins e área gourmet, Segurança | `casa.yaml` |
| Home | `/house-home` | Administrators only | Home, Rooms and routine, Gardens and gourmet area, Security | `en/casa.yaml` (generated) |
| Carro | `/house-car-pt` | Everyone | Visão geral, Combustível, Detalhes | `vehicle_primary.yaml` |
| Car | `/house-car` | Administrators only | Overview, Fuel, Details | `en/vehicle_primary.yaml` (generated) |
| Map | `/map` (native) | Everyone | Map | `location.yaml`, applied by `consolidated_map` |
| Chat | `/chat-assistants` | Everyone | Codex | `chat.yaml` |
| Câmeras | `/house-cameras-pt` | Everyone | Câmeras, Área externa, Área interna, Gravações | `seguranca.yaml` ([cameras](SEGURANCA_CAMERAS.en.md)) |
| Cameras | `/house-cameras` | Administrators only | Cameras, Street side, Inside the lot, Recordings | `en/seguranca.yaml` (generated) |
| Energia, Energy | `/house-energy-pt`, `/house-energy` | Everyone | Energy, History; Main switch and protection page | `energia.yaml`, `en/energia.yaml` (generated) |
| System | `/house-system` | Administrators only (`require_admin`) | Health, Server, Disks, Network and backups, Batteries, Codex, RTX 4070, Zigbee | `en/sistema.yaml` (generated from `sistema.yaml`) |

The Casa dashboard is the system default (system data `frontend` ›
`core.default_panel = house-home-pt`). The administrator's account uses the English profile, with
`house-home` as its personal default and the Portuguese dashboards hidden in its sidebar; residents use
the Portuguese profile and do not see the English copies. An account that still keeps the old
addresses is corrected once, by its own session, when it opens any dashboard (`moveAccountPages`, in
`house-usage-cards.js`); its other choices stay.

**Addresses.** Since 2026-12-27, by the owner's decision, addresses are always English, in both
languages. The Portuguese copy ends in `-pt` and uses the same tab paths. The test
`test_addresses_are_english_and_every_internal_link_resolves` rejects a Portuguese address or a broken
link. Changing a key leaves the old address as a 404: bookmarks and shortcuts must be redone.

**Sidebar.** The order is Home, Car, Cameras, Map, Chat, System, Energy, Calendar and, only on the
owner's account, To-do lists, today the way to the backlog list. The
native History is hidden; the native Energy item stays and opens the house page. This is a preference of each account (`frontend/set_user_data`,
key `sidebar`), not YAML: set it on both accounts after changing a key.

**Calendar.** Only `calendar.casa` stays active. The entities of the other calendars are disabled in the
registry, which stops their sync and can be undone; the integrations stay, because iCloud also provides
location.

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

## Protected layout

The owner approved this layout on 2026-12-30 and asked that it is not undone. `homeassistant/dashboards/layout.json` keeps, per page, the tabs and sections in order, the addresses and the reserved places. `homeassistant/tests/test_approved_layout.py` compares the dashboards with that contract and runs in `make validate-homeassistant`, in the mandatory validation before publishing.

- Change the contract only when the owner asks for a layout change, and say so in the commit. A red test here is not solved by fitting the contract to the dashboard.
- A new card inside an existing section does not touch the contract, except on Home, where the number is fixed. A new section or tab enters only through a reserved place or at the owner's request.
- A new dashboard also fails the test: `configuration.yaml` and the `dashboards/` folder may hold only those in the contract.
- Every plan that deploys a dashboard runs this test on the files going to the house and attaches the result. If the plan changes `layout.json`, it is at least medium risk: the reason quotes the owner's request and it proceeds only with their decision.
- In a merge conflict, or in work based on an old revision, this layout and the contract prevail.
- The camera dashboards are installed in storage mode. Before changing them, compare the tabs of the live dashboard with the contract; the test does not see an edit made directly in Home Assistant.
- The sidebar order is a preference of each account and is also outside the test.

### What to do when something new arrives

It applies to a new device, integration, reading, automation or function. Follow the order and stop at the first that fits:

1. **Reserved place.** If the item is in the list below, replace the “To be constructed” box with the cards.
2. **Automatic area.** A Zigbee sensor of the planned kinds shows up by itself. Only check its name and place.
3. **Existing section.** Use the table. It comes from `placement` in `layout.json`, and the test checks that every destination exists. Headings are quoted from the Portuguese source.
4. **Nothing fits.** Do not create a section, tab or dashboard. Show the owner a picture of the proposed place and wait for their choice. Then record it in the contract and the table, so the next similar case already has a place.

| What arrived | Where | How |
| --- | --- | --- |
| Zigbee presence or motion sensor | `/house-home-pt/security` | Enters Presence by itself |
| Zigbee smoke, gas, leak or vibration sensor | `/house-home-pt/security` | Enters Smoke, gas and leaks by itself |
| Zigbee door or window sensor | `/house-home-pt/security` | The five planned ones fill their named place; any other name enters Other doors and windows |
| Zigbee temperature, humidity, light or air sensor | `/house-home-pt/rooms` | Enters Climate and light by itself |
| Zigbee soil sensor | `/house-home-pt/garden`, “Terra dos jardins” | Enters by itself, with moisture, temperature and light of the same device |
| Sprinkler or water valve | `/house-home-pt/garden`, “Irrigação” | In the reserved places, with confirmation; days, times and decisions stay in Node-RED |
| Garden or gourmet area light | `/house-home-pt/garden`, “Luzes dos jardins”, “Luzes da área gourmet” | Enters by its area; a relay or plug needs the label Painel dos cômodos |
| Zigbee device of any kind | `/house-system/zigbee`, “Aparelhos da rede” or “Mapa da rede” | Enters the list and the map by itself; a gate relay only in the count |
| Battery of a Zigbee device | `/house-system/batteries` | Enters Other Zigbee sensors by itself |
| Light, air conditioner, fan, TV or other device of a room | `/house-home-pt/rooms`, “Escritório”, “Quarto principal”, “Salas”, “Garagem e área externa” | Enters the room of its area by itself; a new room gets its own name at the end of the tab |
| Relay, plug or switch of a room | `/house-home-pt/rooms`, “Escritório”, “Quarto principal”, “Salas”, “Garagem e área externa” | Enters by itself after the label Painel dos cômodos; never to a gate relay |
| TV, sound or other living-room device | `/house-home-pt/rooms`, “Salas” | In the reserved TV and sound place |
| Air conditioner on Home | `/house-home-pt/home`, “Ar-condicionado” | Only at the owner's request, in the same card as the others |
| Gate, lock or access button | `/house-home-pt/security`, “Portas, portões e janelas” | In the access it operates; the relay never shows |
| Alarm, siren, smoke or alarm light | `/house-home-pt/security`, “Alarme” | In Set off the alarm, with confirmation, and in the row on Home; Node-RED sets it off |
| Camera | `/house-cameras-pt/cameras`, “Área externa”, “Área interna” | Card with the last picture and full screen, plus its own page |
| Vacuum or feeder | `/house-home-pt/rooms`, “Aspirador”, “Comedouro dos cachorros” | A new function goes in the section of the device |
| House schedule or event | `/house-home-pt/rooms`, “Agenda da casa” | In the Casa calendar |
| Car reading or command | `/house-car-pt/overview`, “Estado”, “Quilometragem”, “Ações e alertas” | State and command in the overview; comparisons in Fuel; trips with a map and history in Details |
| Energy reading | `/house-energy-pt/energy`, “Agora”, “Consumo”, “Comparação das fases”, “Medidor” | Current value here; history in the History tab |
| Command that cuts the power | `/house-energy-pt/protection`, “Chave geral”, “Limites de proteção” | Only on the separate page, with confirmation |
| Person or location | `/map`, “Live locations”, “Who is where” | On the map and in the list beside it |
| Service, integration or connection | `/house-system/health`, “Serviços” | One tile with the state; details in Network and backups |
| Alexa connection or device | `/house-system/network-backups`, “Alexa” | A speaker enters the count by itself; the Services tile leads there |
| Guest network | `/house-system/network-backups`, “Rede de convidados” | Always with an hour to turn off; Node-RED decides and confirms |
| Claude or ChatGPT connection | `/house-system/ai-connections`, “O que a Eva lê”, “Conectores”, “Funções” | The test decides in Node-RED; the card only shows |
| Update or version | `/house-system/updates`, “Atualizações” | One line with status, version and time |
| Backup or restore | `/house-system/network-backups`, “Backups” | Result and time of the last run |
| Raspberry reading or routine | `/house-system/server`, “Processamento”, “Memória”, “Rotinas” | A disk reading goes to the Disks tab |
| Claude usage | `/house-system/claude`, “Limite oficial do plano”, “Alertas” | The limit covers the whole account; the tokens are only from this server |
| Work computer | `/house-system/computers`, “Computadores de trabalho” | In the private Node-RED list, up to three; the card shows it by itself |
| Codex or RTX usage | `/house-system/codex`, “Limite oficial do plano”, “Alertas” | The RTX has its own tab |
| Warning of something wrong or unusual | `/house-home-pt/home` | Badge beside the greeting, only while it lasts |

- **Rooms.** The area of the device in Home Assistant decides the room. When pairing, set the name and the area; `custom:new-in-room-card` puts the native tile in the right section (the two gate relays never enter) of Rooms. A relay or plug may also belong to a gate, so it shows only with the label “Painel dos cômodos” on the entity. Without a label or an area, only an administrator sees a notice, with no name and no button. When the device gets its own card, add the entity to `exclude` so it does not repeat; the test requires it.
- Home does not grow by itself: `home_cards` fixes how many cards each of its sections has. The default is the tab of the subject; moving up to Home is the owner's choice.
- Before adding, check whether another tab already shows the information. If it does, improve that one.
- If a section gets long, move what is used less to the device details or to a page opened by a button. Do not enlarge the screen.
- A device that left the house leaves the dashboard and, if it was the only one of its kind, the place becomes a reserved box again.
- Every new entry brings names in both languages, packing measured at 1366, 1440 and 1920 px, a phone check, history, reading through the MCP and documentation.
- A new service, connection or battery also gets its warning on Home, only while there is a problem.
- The delivery only ends when the assistants read and explain what is new: follow [what every new item must deliver](EXPOSICAO_ENTIDADES_EVA.en.md#what-every-new-item-must-deliver).

### Reserved places

Every backlog item that will have a screen already has its place, and the dashboard shows a dashed “To be constructed” box there with what will go in (owner request, 2026-12-30). The card is `custom:reserved-place-card`, right below the comment `# Espaço reservado: <name>`. When building the item, replace the box with the cards, remove the item from `reserved` and, for a section, add the heading to `pages`. Do not create a control before its entity exists. Headings are quoted from the Portuguese source.

| Place | What goes in | Where | Content |
| --- | --- | --- | --- |
| `botao-garagem-novo` | New garage button | `/house-home-pt/security`, inside “Portas, portões e janelas” | One press operates the gate, like today's button; battery and signal go here |
| `botoes-pedestres` | Two pedestrian gate buttons | `/house-home-pt/security`, inside “Portas, portões e janelas” | One press opens the gate, like today's garage button; battery and signal of each go here |
| `modo-ausencia` | Away mode | `/house-home-pt/security`, inside “Alarme” | State and button, with confirmation |
| `alarme-inicio` | Siren, lights and smoke | `/house-home-pt/home`, inside “Segurança” | Set off at once, with confirmation; stop shows while something is on |
| `alarme-acionar` | Set off the alarm | `/house-home-pt/security`, inside “Alarme” | Siren, lights and smoke, at once or by the sensors, always with confirmation |
| `alarme-externo` | Alarm with sensors and siren | `/house-home-pt/security`, inside “Alarme” | Sensors and cameras that will set off the alarm; shows which one did |
| `aspirador-agenda` | Vacuum schedule | `/house-home-pt/rooms`, inside “Aspirador” | Next and last cleaning |
| `explicacoes` | Why it happened | `/house-home-pt/rooms`, section after “Comedouro dos cachorros” | Latest automation decisions, in a short list |
| `refletor-saida` | Floodlight on the way out | `/house-home-pt/rooms`, inside “Garagem e área externa” | Stays on until the gate confirms it is closed |
| `tv-som` | TV and sound | `/house-home-pt/rooms`, inside “Salas” | TV and soundbar controls, and automatic turn-off |
| `gravacao-canais` | Recording by channel | `/house-home-pt/security`, section after “Gravador” | Each channel: recording or not, and for how long |
| `carro-agenda` | Car schedule | `/house-car-pt/overview`, inside “Último estacionamento e viagens” | Scheduled climate, charging and rain warning |
| `cameras-novas` | Cameras 09 to 15 | `/house-cameras-pt/cameras`, section after “Área externa” | One page per camera and a card outside or inside |
| `consumo-anormal` | Unusual consumption | `/house-energy-pt/energy`, section after “Potência por fase por hora · 24 h” | Warning by phase when Node-RED detects it; moves to Attention, at the top |
| `nobreak` | UPS | `/house-system/batteries`, inside “Nobreak” | Shows up here by itself once the UPS is connected to the Raspberry by USB |
| `quedas` | Outages and return | `/house-energy-pt/energy`, section after “Potência por fase por hora · 24 h” | Last outage, return and duration |
| `quedas-historico` | Outages and returns · 30 days | `/house-energy-pt/history`, section after “Temperatura do medidor por hora · 3 dias” | Outage timeline |
| `firmware-rede` | Network and camera firmware | `/house-system/updates`, inside “Atualizações” | Router, switches, access points and cameras: status and version |
| `convidados-omada` | Guests on the access points | `/house-system/network-backups`, inside “Rede de convidados” | The same network on the Omada access points, once there is a controller |
| `assistente-titular` | Assistant in charge | `/house-system/ai-connections`, inside “MCPs e cofre” | Who is in charge and the sign of life |
| `religar-raspberry` | Remote power-on | `/house-system/server`, inside “Rotinas” | Last power-on and trigger status |
| `backlog` | Backlog | `/house-system/backlog`, last tab | Every item, with state, priority and search, read-only |
| `reconhecimento` | Camera recognition | `/house-home-pt/security`, section after “Gravador” | Who appeared, on which camera and when |
| `notebooks` | Notebook power | `/house-system/health`, inside “Comandos” | Suspend, hibernate and wake, with confirmation |
| `jardim-terra` | Garden soil | `/house-home-pt/garden`, inside “Terra dos jardins” | Moisture, temperature and light of each garden show up here by themselves once the sensor is paired |
| `irrigacao-comando` | Water now | `/house-home-pt/garden`, inside “Irrigação” | Start and stop each garden, with watering time and confirmation; shows the last watering |
| `irrigacao-agenda` | Days and times | `/house-home-pt/garden`, inside “Irrigação” | Weekdays, time and watering time of each garden; shows the next one |
| `irrigacao-sensores` | Watering by the soil | `/house-home-pt/garden`, inside “Irrigação” | Waters when the soil dries, skips if it is moist or rain is coming, and says why |
| `luzes-gourmet` | Gourmet area lights | `/house-home-pt/garden`, inside “Luzes da área gourmet” | They show up here by themselves once the light is in the Área gourmet of Home Assistant |

**Automatic areas.** A new Zigbee sensor needs no dashboard change. `custom:new-sensors-card` shows by itself, with the native tile, every sensor of a kind (`device_class`) that comes from Zigbee2MQTT: **Presence**, with the light level of the same device beside it and the times of three days; **Smoke, gas and leaks**; **Other doors and windows** (Security); **Climate and light** (Rooms); **Other Zigbee sensors** (Batteries). With no sensor, the place shows the “To be constructed” box. On Home, **House alert** and **Low battery** appear only when one of these sensors reports it. The name comes from the device in Home Assistant, so name it properly when pairing. The card reads only `sensor` and `binary_sensor`: a relay, siren, light or any other command never shows up by itself and needs its own card, with confirmation.

**Doors, gates and windows.** `custom:openings-card` shows each opening as a drawing and one word, with the time of the last change, battery and signal. Amber means open; grey, not confirmed. Node-RED (`monitoramento_cftv`) decides the position and the warnings. The door and the window of the main bedroom already have a sensor (2026-12-31): `sensor_porta_quarto_principal` and `sensor_janela_quarto_principal`. Three places are ready for the ones to come. When pairing, use this name in Zigbee2MQTT and the place fills in by itself, with history and warnings: `sensor_porta_principal`, `sensor_porta_lateral`, `sensor_porta_quarto_secundario`. Give the device the area of its room too. A sensor with another name still shows up under **Other doors and windows**, without the “open for too long” warning, and also counts in the summary at the top: an open window never hides behind “Everything closed”. That sentence needs a reading from every place; while a sensor is missing, the top says “Closed where there is a sensor” and names the missing ones. In the other bedroom, if there is a sensor on the door and another on the window, the planned name goes to the door; give the window its own name, the bedroom area and the “Window” type.

**Set off the alarm.** Requested by the owner (2026-12-31): siren, lights and smoke set off at once, on Home and in Security, always with confirmation. `custom:alarm-actions-card` only calls buttons offered by Node-RED (`button.alarme_externo_sirene`, `_luzes`, `_fumaca`, `_parar` and `_testar`) and the switch of the automatic alarm (`switch.alarme_externo_automatico`), and reads `sensor.alarme_externo`, whose `active` attribute lists what is on (`siren`, `lights`, `smoke`). None of these exist yet: each button says “To be constructed” and sends nothing until its entity exists. The first tap opens the question, which expires in ten seconds; a double tap does not confirm. “Stop everything” shows while something is on or cannot be read. The automatic alarm without a reading says “not confirmed” and accepts no tap. Node-RED holds the time limit of each device, the stop on failure or restart, and the refusal of smoke with people at home. Smoke only with certified equipment installed by a professional.

**Alarm with sensors and siren.** Sources planned by the owner (2026-12-31): the eight contacts of doors, gates and windows, plus any door or window sensor installed later, which joins the count by itself, five human presence sensors with light level (garden, garage and gourmet area) and the cameras. `custom:alarm-sources-card`, in the `alarme-externo` place, shows how many sources of each kind already answer and only reads. The decision to sound it belongs to Node-RED. A camera answering on the network does not prove that it detects people: detection must be turned on and tested before the alarm relies on it.

**Doors and air conditioning.** `custom:climate-doors-card`, in Air conditioning on Home, says per room whether the unit can be turned on, from the position Node-RED publishes in `sensor.security_overview`. Any other Zigbee door or window sensor in the same area counts too. In the main bedroom both the door and the window count. The text only speaks for what has a sensor: with a sensor on the door alone, it says “door closed”. Without a sensor or a confirmation it never says so. It only informs: it does not turn on, turn off or block anything. The second bedroom and the living room appear once there is a unit in the area; the living room uses the main and the side door.

**Main bedroom air conditioning notice.** The Node-RED tab `aviso_ar_quarto` warns on the owner's phone and on Alexa when the unit is turned on with the door or the window open, or when one of them stays open for 2 minutes with the unit on. One notice per episode: closing everything or turning the unit off re-arms it. A sensor without a reading warns only on the phone, when the unit is turned on. The notice never turns on, turns off or blocks the unit. The unit receives infrared and does not answer: on means the last command sent by the house, for up to 12 hours, and the remote control is not seen. Limits are in group 0 of the tab.

**UPS.** `custom:ups-card` finds the readings of the official Network UPS Tools integration (platform `nut`) by kind, with no fixed name: state, charge, runtime, input and output voltage, load, battery health and voltage. Home Assistant creates runtime, power, battery voltage, last test and battery date disabled; enable those entities on the device. What the model does not report stays as a dash. The NUT server on the Raspberry and the safe shutdown are still to be done.

Network firmware enters only with the owner's confirmation: the access point section left System at their request on 2026-12-27, and the place allows one line per device, not the old section. Items without a screen, such as notices, voice and internal routines, reserve no place.

## Design rules

**Each thing has a single place (owner, 2026-12-27).** Início commands and summarizes; the other tabs show what Início does not. The test `test_casa_dashboard.py` refuses a gate, an air conditioner or a light repeated across tabs.

**Início.** The page starts with the greeting and the badges: residents, alarm, weather, car and consumption are always visible. Vacuum (cleaning, returning, paused or in error) and a house calendar event appear only when there is something to show. Beside them, a warning appears while something is out of the ordinary, has failed or waits for an update: internet, automations, Zigbee, Tailscale, ZeroTier, Raspberry Pi, disk, meter, unconfirmed accesses, Tuya and Zigbee devices, floodlights, Alexa, router, recorder, unidentified disk and disk check, MCP, vault, Home Assistant backup, copies and restore test, weekly review, Codex limit, RTX not responding, fuel, tires, batteries down to 25%, failed update, pending restart and updates (blue). A computer that is switched off is normal and gives no warning. Every service of the Health tab and every door or window battery has a warning on Home; `test_approved_layout.py` fails if one is missing. The warning says since when and reuses the classification of the existing sensors. A tap opens the detail; a hold opens the page, and System pages are for administrators only. Each gate has a card with the contact, the time since the last change and the **Acionar** (operate) button, always with a confirmation that names the gate. This is the only place with the buttons. Without a confirmed reading the line says “no reading” and the button stays. That line uses a `template` condition, because a `state` condition on a sensor that does not exist would hide the gate.

**Cameras and car on Início (owner, 2026-12-30).** The order is Security, Car, Cameras, Air conditioner, Rooms and Speak on Alexa. The cameras take one normal column: four live previews (01, 04, 07 and 06) on the secondary stream. A tap opens the camera page, the corner button opens full screen and the heading opens all of them. The garage full screen has the car gate button, with confirmation. Until the video starts, the last picture is shown, at most 30 minutes old ([cameras](SEGURANCA_CAMERAS.en.md#picture-while-the-video-opens)). The Car block has Lock doors and Start car + AC with the same action and confirmation as the Car dashboard; while the remote air conditioning is on, the button becomes Turn off.

**Rooms and routine.** On Início, **Cômodos** is the menu: tapping the name opens this tab and tapping the icon switches the light. The tab gathers what used to be in Rooms, in Routine and on the room pages: office air conditioner settings, bedroom, living areas, garage and outdoors, vacuum, dog feeder and calendar. The Home Assistant lists are not shown on the dashboards (owner decision, 2026-12-30); no list was deleted.

**Gardens and gourmet area.** Tab requested by the owner on 2026-12-31. `custom:garden-soil-card` shows each Zigbee soil sensor, recognised by its numeric moisture (`device_class: moisture`): moisture as a drawing and a word, a curve of up to seven days, and the temperature, light and battery of the same device. Those readings do not show up in **Climate and light** or in **Smoke, gas and leaks**; the battery stays in Batteries. The limits `dry: 30` and `wet: 70` only choose the word and are provisional: each sensor and each plant needs its own. Watering is a reserved place: weekdays, times, the maximum duration and the decision from the soil stay in Node-RED, with the water closed on failure. Garden and gourmet area lights have separate boxes, by the area of the device: `jardim` (or a name starting with it, such as `jardim_dos_fundos`) and `area_gourmet`. The garden floodlight left Rooms so it is not repeated.

**New areas.** Requested by the owner on 2026-12-31: **Externo** (`externo`), for what sits outside the house, and **Área Gourmet** (`area_gourmet`). Both already exist (checked on 2027-01-01), on the registry floors Garagem and Andar Térreo. Whatever is in Externo enters “Garagem e área externa”, in Rooms; garden and balcony keep their own areas. The identifier comes from the name at creation and does not change later; if another one exists, adjust the dashboard instead of creating a repeated area.

**Security.** First the doors, gates and windows, with status, last change, battery and signal; then the alarm, the recorder, the automatic areas and the openings of three days. Each gate has a shortcut to its camera. Radio offline and tampering appear only when they happen. The alarm can be set off here and on Home. This tab has no gate command, presence, room light or car. The room pages and the Access page no longer exist. The Overview, Gates and access and Recorder tabs, published in the old dashboard on 2026-12-28, were brought together here: radio and tampering stay covered by the warnings, and the openings are in the timeline.

The recorder lists only the cameras that did not answer. With no ping data at all, one line says so instead of listing the eight cameras.

The arrival light is shown in words in Health › Security diagnostics (macro `light_decision` in `security.jinja`); a code the dashboard does not know becomes “Unrecognized result”. A new code in the flow needs new text in the macro, and the test enforces it.

The gate state text is Home Assistant's own: a contact out of place reads “Open”, although it only proves the gate is not closed.

- **`casa` theme** (`homeassistant/themes/casa.yaml`), light and dark modes,
  set as the server's default theme (`frontend.set_theme`). Blue is the
  interface color; brass marks what is lit; green, amber and red are reserved
  for states.
- **Sections layout** with the native grid: half-width tiles for commands, full
  width for climate, vacuum, alarm and calendar. On the computer, the tall
  sections of Server, Codex and RTX take more than one grid row (`row_span`,
  with `dense_section_placement`), and the short ones fit beside them instead
  of leaving holes; on RTX, the accumulated total, the GPU samples and the
  explanation are sections of their own so they fit under "Agora" (now). On
  the phone, with one column, the order does not change. The values were
  measured in the browser between 1366 and 1920 px; when adding or removing a
  section in these tabs, measure again.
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
  disk, car key battery, floodlights) and says since when. Then come Services
  (internet, Node-RED, Tailscale and ZeroTier side by side, Zigbee), Server (state
  and the four vital signs), Backups and restore, Security diagnostics, Codex and
  RTX and Commands, side by side when there is width and stacked on the phone. Each block's title opens
  the matching tab; the header has a security shortcut. Current indicators of
  connection, Node-RED, backup, vault and MCP appear once, in Health. Node-RED
  is green from its own running runtime and red only while the watchdog keeps
  the incident open. When a Tuya device is offline, Services gets an amber
  block "Aparelhos Tuya fora do ar" (Tuya devices offline), in the same format
  as the other services, with the confirmed count and since when; with all of
  Tuya online the block goes away. The device name and the clocks are in
  Network and backups. The four commands ask for confirmation.
- **Support tabs** bring the detail without repeating the lobby, with actions
  and states at the top of each section. **Server** opens with power and
  cooling, processing and memory; the routines have one row per routine: the color is the result of the last run (green ran as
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
  the diagnosis of the readings, in words (see below). **Server** has the **Weekly review** section (ran or not, why, opportunities, what changed) and **Disks** has **Unused, to review** (size by group; nothing is deleted there). **Network and backups** always shows Tailscale and ZeroTier at the top, beside internet, Zigbee, recorder and new devices in 24 h, and **Router and Wi-Fi** in `custom:router-card` (devices by path, channels and ports, read-only), and brings together Tuya
  (the offline device by name), the outage and recovery clocks, the
  Raspberry's network with local and external IP, the backups (one row per copy, with the color of the last attempt,
  its time and the reason when it did not complete, plus the schedule and size
  of the HA backup; the last confirmed copy only shows when the last attempt
  did not confirm) and the updates with each integration's logo. **AI connections** shows whether Claude, Claude Duet, ChatGPT and Dots reach the house, by which way, how much they were used, whether the tool list is up to date, how many entities Eva reads and which have a problem, each function and the recent drops, in `custom:ai-connections-card`, and gathers each unit of the MCPs and the vault ([how it works](raspberry-mcp/connection-monitor.en.md)). **Batteries**
  opens with the UPS and shows the fixed devices of the house and the car in `custom:batteries-card`, with the 30-day drop of each disposable battery (on Sundays at 10:00 the
  `aviso_semanal_baterias` flow sends a push to the primary phone only if one
  of them is below 25% or has no reading); door and gate batteries stay in Security, with a
  summary here; phones and the rest live in the native **Maintenance** dashboard,
  which the shortcut at the end opens, because the repository is public and keeps no personal
  identifiers.
- **System with less text (2026-12-27).** The **Disks** tab gathers storage, the system disk,
  SMART and usage per category. History graphs use `statistics-graph` per hour or per day, because
  24 h of raw readings became a blur. Diagnostics-only content sits on pages opened by a button:
  History and readings, Monitor readings (with the outage clocks) and How to read these numbers
  (Codex and RTX explanations).
- **Updates on their own tab (owner, 2026-12-30).** `/house-system/updates` gathers everything in three groups: Server (apt
  packages, DietPi, routines and programs), Home (Home Assistant, containers and integrations) and Network and devices. Each line
  of `custom:update-list-card` shows the status, the installed version and when it was checked. A package held on purpose shows as
  “Pinned version”. What has no reading says so; router, switches and cameras have a reserved box.
- **Reading diagnostics in words (2026-12-27).** System's History and readings page translates the sensor codes with
  `custom_templates/diagnostics.jinja`. A code without a translation is shown as it came, so nothing is hidden; a missing
  reading shows “—”, never a green mark. “Since boot” comes from the same `vcgencmd` hexadecimal code. The age of
  the readings uses the `age` macro of `formatting.jinja`, because `relative_time()` only speaks English.
- **Claude usage (owner, 2026-12-31).** The Claude tab repeats the order of the Codex tab with `custom:claude-usage-card`: limit of the
  week and of the 5-hour session, trend, notices and tokens per day. The Home badge appears only above 90% in the week.
- **The three questions about each assistant (owner, 2026-12-31).** The first AI connections card says, for ChatGPT Dots and Claude Duet,
  whether it works, reaches all it should and does all that was asked ([what counts](raspberry-mcp/connection-monitor.en.md#the-three-questions)).
- **Connectors per application (owner, 2026-12-31).** The Connectors card shows Projects and services, Duet and Vault in ChatGPT and in Claude,
  with the last use. One cause sends a single notice ([who notifies](raspberry-mcp/connection-monitor.en.md#one-cause-one-notice)).
- **Computers (owner, 2026-12-31).** For the owner only: turns on, dims or lights the screen, hibernates and shuts down the work computers in
  `custom:work-computers-card`. Hibernation and shutdown ask for confirmation.
- **Guest network (owner, 2026-12-31).** In Network and backups, `custom:guest-network-card` turns on the network without a password for 3, 6 or
  12 hours and shows the time left and the connected devices. Turning on asks for confirmation ([how it works](raspberry-mcp/reference/router.en.md#guest-network)).
- **System order (owner, 2026-12-30).** Tabs and sections follow their importance for monitoring: Health, Server, Disks,
  Network and backups, Zigbee, Batteries, Claude, Codex, Computers and RTX. What fails first and takes more things down comes before.
- **Zigbee (2026-12-30).** Network and coordinator, the signal of each device now against its own 7-day average, with the
  curve and the lowest value (the largest drop comes first), and network drops by day and hour. The gate relays are left
  out on purpose: they appear on no dashboard.
- **Zigbee, numbers, map and log (owner, 2026-12-31).** `custom:zigbee-card` has four views: network numbers as in Zigbee2MQTT,
  map, list with the last message of each device, and log. The Node-RED tab `painel_zigbee` only listens to MQTT and publishes in
  batches: numbers and list every 5 minutes, or within 1 minute when a device drops or returns; log within 1 minute for a warning
  or error and every 5 for the rest; map after each hourly scan. No new request goes to the network. The map joins each point by
  its strongest measured signal, which may not be the route in use. A gate relay enters the count; it is “Repeater” on the map and
  “device outside the list” in the log.
- **Alexa (owner, 2026-12-31).** `custom:alexa-card`, in Network and backups, shows whether the house speaks (Alexa Media Player),
  whether it listens (DuloNode, for the voice commands) and whether the Amazon account is signed in, with the last announcement,
  the speakers and the drops. The Node-RED tab `saude_alexa` joins what the notification hub already measures; the card never makes
  Alexa speak. “Accepted by Alexa” does not prove that sound came out.
- **On, open or offline (owner, 2026-12-30).** Use `custom:day-times-card`, not the continuous band of `history-graph`: one row
  per day, from 0 to 24 h, with the count of the day and the times in words. Up to five devices per chart.
- **Month by month (owner, 2026-12-30).** `custom:month-comparison-card` compares this month so far, the previous one up to the
  same day and the average of the last six months, for energy and the car. Node-RED calculates; the card only draws. The car has
  four: kilometres, km/L, range and tank, on the **Fuel** page, which opens with the tank now and its last 30 days. The car
  overview stays as it is, without the comparisons.
- **Car history.** Kilometres per day in `custom:daily-distance-card`, with the mean and the 30 days before, fuel by hour, 12 V battery by day on a fixed 0 to 100% scale and
  the engine on over 7 days.
- **One color per subject in charts, not everything blue (owner, 31/12/2026).** Blue `#2a78d6`: distance and processing. Amber `#c98500`: energy, fuel and swap. Pink `#d0457f`: temperature and km per litre. Violet `#7a6bd8`: memory, 12 V battery and AI. Teal `#1596a6`: disk, range, frequency and signal. Orange `#d9622b`: engine running. Phases A, B and C are always blue, amber and pink; total and usual value are gray. The palette was checked for color blindness and contrast in light and dark. In custom cards use `color: <name>`; in the native chart, `color` with the code on each entity.
- **Indicators instead of tables in System.** Percentages use a bar
  (`bar-gauge`), quantities that vary use a mini graph (`trend-graph`), and both
  sit in a row, at full width. Half width only for simple values with a short
  name. Each history graph has a single unit. Tables are limited to
  diagnostics. The color follows the data's family when everything is normal:
  blue for processing, purple for memory, teal for storage, cyan for network,
  pink for thermal and power and dark purple for AI. Green, amber, red and gray
  are reserved for state, and batteries are teal while charged and amber when low. Each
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

- **Energy**: opens with the power now split by phase, the 24-hour curve, consumption today, the last-hour average and the peak; then the month, the day against the average, consumption with the same native cards as `/energy`, phase comparison (voltage, current, factor and energy), counter and hourly power by phase. “Attention” appears only when Node-RED or the meter reports something.
- **This month, the previous one and the 6-month average**: three running-total curves by day, the difference to each, the forecast and the total of each month. Node-RED does the calculation; while measured days are missing, the page says how many there are.
- **Main switch and protection**: a page opened by a button, with the main switch, timer, resets and limits. It stays off the main tab so nobody cuts the power by accident.
- **History**: daily consumption, energy by phase, hourly means of power, current, voltage, power factor, frequency, temperature and the record of commands, limits and alerts. Home Assistant keeps the details for 30 days (`purge_keep_days`) and the statistics of the measurements indefinitely; the one-year chart uses the statistics.
- **Commands**: the main switch and the resets ask for confirmation, with no shortcut on hold or on the icon. The timer and the limits open the native dialog. Turning the switch off can leave the house without power, internet and automations.
- **Consumption** uses the source configured in Settings › Dashboards › Energy.
- **Eva and MCP**: `ha_states_read`, `ha_entities_read` and `ha_history_read` read the meter; the main switch is refused, limits and resets are accepted, and the timer is not callable there ([lights and commands](raspberry-mcp/reference/household-lights.en.md)).

## Map

`location.yaml` has a single view, required by `consolidated_map`: the map at two thirds of the width, “Who is where” with one tile per resident and one for the car, the source in use with the Node-RED radii, and the source health table, with report and position kept apart. The dashboard decides nothing: freshness, source and radii come ready from Node-RED.

## Air conditioning

Início has one section with both units in the same design: mode and target temperature with − and +. Tapping the card opens Rooms and routine and tapping the icon toggles the unit. Mode and temperature are only on Início.

- **Office:** the Rooms and routine tab has fan, swing, display light and timer in a 2×2 grid, without depending on the default dialog. None repeats the value in a state line (`hide_state`).
- **Main bedroom:** `climate.ar_condicionado_quarto_principal` is an MQTT thermostat (`packages/ar_quarto_principal.yaml`) publishing to `home/bedroom/ac/intent`, the same input the Node-RED flow already uses for infrared. It shows the **last command sent**, not the state of the unit: it does not see the remote control or notice an offline emitter, and after a Home Assistant restart it is unknown until the next command. The `button.ar_condicionado_quarto_principal_*` buttons, created through MQTT discovery for the assistants, use the same topic: pressing one also updates the thermostat. They are not shown on the dashboard.

The test `test_office_ac_is_fully_controlled_without_the_default_dialog` keeps
any of these controls from disappearing or going back to full width.

## Speaking on Alexa

The Início tab section has the text field, the **Falar agora** (speak now)
button and quick phrases. There are six: Comida pronta, Estou chegando, Desce aqui,
Hora de sair, Chegou entrega and Me liga. The phrases are short statements: on 20/11/2026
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

On the Cômodos e rotina tab, `custom:feeder-card` shows the next meal, the meal plan and what was served in three days. At the top are the two dogs of the house as a vector drawing, with no photo in the file; without a connection the drawing loses its colour.
**Servir** (serve) starts at 1 portion and asks for a second press (“Confirm”) within 6 seconds; only then does it write to
`number.area_de_servico_comedouro_cachorros_manual_feed`. The plan comes from `text.comedouro_cachorros_meal_plan`, disabled by the
integration until deployment, and is read-only: times change in the Tuya app. Equal servings in a row count once, because the
device only reports a change of amount.

## Vacuum

`custom:vacuum-card` uses native commands only: clean everything, pause, clean where it stands, stop, return to base, locate,
suction, water, do not disturb and voice volume. Rooms in order, spot, area and remapping do not work yet: the integration
provides neither the live map nor the room numbers.

Below it is the room map, a fixed drawing without the position of the robot; the house icon marks the dock. The floor plan stays
out of Git: each language reads `robot_map.yaml` from its own folder, with the image as `data:`. Without that file the dashboard
does not open; in a restore, bring it from the backup.

## Accounts and preferences

- **System default:** the Casa dashboard (`frontend.system_data` ›
  `core.default_panel = house-home-pt`), for whoever has not chosen another.
- **Administrator (English profile):** personal default `house-home`; sidebar in
  the order given in "Sidebar", above. Overview, the Portuguese dashboards,
  History and the other native items outside that list are hidden.
- **Residents (Portuguese profile):** Casa, Carro, Câmeras, Mapa, Chat, Energia and
  Calendário. Dashboards with `require_admin` do not show up for them.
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
