# Node-RED visual migration inventory

[Português (primary)](NODERED_VISUAL_MIGRATION_INVENTORY.md) · [English](NODERED_VISUAL_MIGRATION_INVENTORY.en.md)

This document records the baseline observed before the visual refactoring. It is
deliberately a migration map, not a second source of policies. The canonical
operational values must appear on the canvas and in the executable contracts;
this inventory references those places and must be updated when a step is
finished.

## Baseline and rollback

- Reference commit: `f2e1de79684243bb02746be214cc05ed94417575`.
- Initial SHA-256 of `nodered/flows.json`:
  `7f5b1f47fabbd38256ddf7eddcdba93791ef6da9027b79c2590ef126e9e2a50f`.
- Initial state: clean tree; Home Assistant, Node-RED and MQTT running; Home
  Assistant and Node-RED reporting health.
- Initial scale: 24 tabs, 1,085 nodes, 244 `function` nodes; 87 functions had at
  least 1,000 characters.
- Rollback of each step: restore only the step's files to the commit above,
  regenerate the tab from the versioned source, validate the artifact and deploy
  only Node-RED. Home Assistant's native watchdogs must not be removed before
  the replacement path has proven parity.

## Current matrix and canonical destination

| Domain / tab | Data production | Current decision and state | Effects and consumers | Duplication or risk observed | Canonical destination flow |
| --- | --- | --- | --- | --- | --- |
| `recorder_retention` | HA sensor events and daily schedule | Functions configure baseline, outlier, retention, queue and lifecycle in persistent context | `recorder.purge_entities` and `recorder.purge`; Recorder and the storage dashboard consume the result | Limits, eligibility and repack release are embedded in functions | Visual parameters; pure normalization; `switch` decisions; visible queue and final gate; common dry-run terminal |
| `revisao_documental_semanal` | Node-RED cron, HA button and the worker's sanitized status | Functions classify origin, lifecycle and failures | `exec` bridge to an isolated worker; the dashboard consumes HA helpers | Orchestration and classification still appear in functions; the generator is the versioned source | Schedule, production/test selection, success/failure and lifecycle in visual blocks; small structural parser |
| `backup_git` | Cron, manual request and the host's sanitized result | Functions classify success, failure, postponement and retry | `exec` bridge, mobile and persistent notification; `atualizacoes_diarias` receives success | Retry and notification policy spread over the tab | Visual policy, named routes, final gate, explicit confirmation and retry |
| `garagem` | Zigbee button MQTT and dashboard event | One function combines envelope, dedupe and cooldown; context keeps the last pulse | MQTT `ON/OFF`, Logbook and alert; the physical relay consumes | 900 ms dedupe, 1 s cooldown and 700 ms pulse appear in function/info/delay | Three validated visual parameters; small normalization; dedupe/cooldown/production-test and pulse in separate blocks |
| `integracoes_compartilhadas` | DuloNode hub | No policy; only shared integration and links | `alarme_casa` and `iluminacao_externa` | No functional duplication; the output contract is not explicit | Keep as shared infrastructure, with a contract comment and observability |
| `iluminacao_externa` | DuloNode, sunset, availability MQTT and mobile confirmation | Functions keep availability, the latest confirmation and startup recovery | Four MQTT topics, Alexa and mobile confirmation | Gate, fan-out and recovery mix policy with payload adaptation | Visual confirmation/recovery parameters; manual/sunset paths; availability; fan-out; confirmation; visible failure and dry-run |
| `alarme_casa` | DuloNode and confirmed disarm link | Functions keep arm/disarm intent and retry | `public_bindings.call` for the panel and Alexa | Retry and "still want it?" live in functions; there is no full dry-run manual path | Intent in `change`, decision in `switch`, visual limited retry, final gate and full replay without effect |
| `resfriamento_raspberry_pi` | HA CPU/climate/ownership sensors | Many functions control snapshot, locks, retry, restore and recovery; HA helpers persist ownership/snapshot | `climate.*` services, HA helpers and notifications | Thresholds are also decided in HA templates/automation; the tab has no full dry-run manual test | HA metrics as input; single visual policy; visible decisions/gates/retries; small adapters; health alerts consolidated in the infrastructure domain |
| `storage_health` | HA storage sensors, cron and manual button | Switches classify thresholds, hysteresis, recovery, cooldown, trend and self-care; history/categories live in an isolated calculation | MQTT discovery/state, allowlisted workers and three recipients behind one effect entry | 11.6 KiB monolith removed; eleven parameters have a single visual definition | Migrated: validated configuration, explicit decisions, privileged calls unified through links and full dry-run replay |
| `monitoramento_internet` | Visual schedule, validated policy, ICMP adapter and sanitized SSH/Codex report produced by the host | Switches decide quorum, incident, 3 failures/2 successes and eligibility/cooldown of remote recovery; short mutators persist separate states | Retained MQTT, visual fanout and a narrow request to the host worker behind final gates | Monolithic machine removed; targets and thresholds have a single visual definition; Tailscale stays exclusively in `monitoramento_vpn` | Migrated: nine parameters, explicit decisions, persistent recovery of remote access and full dry-run replay |
| `monitoramento_zigbee` | MQTT state/availability, broker status and native schedule | Switches confirm drop/return, dedupe and reminders; network/component state stays persistent | Retained MQTT and visual fanout to the three canonical hubs behind the final gates | Network/component monoliths removed; 30 s, 60 s and 24 h have a single visual definition | Migrated: three validated parameters, 19 visual decisions, persistent recovery/dedupe and full dry-run replay |
| `localizacao_pessoas` | Mobile App/iCloud trackers and coordinated snapshots | Selection, geographic classification, arrival lifecycle and refresh use long functions and persistent context; the location policy is already visual | Canonical MQTT, iPhone refresh, links to arrival/lighting/notifications | The tab is the partial standard, but selection, lifecycle and refresh still concentrate decisions in JS; dashboards still classify presentation with their own thresholds | Keep a single policy; separate adaptation, selection, geography and lifecycle; reasons and routes in `switch`; publish a canonical presentation status |
| `contexto_vehicle_primary` | Kia UVO entities, location policy, presence and manual commands | Normalization, arrival, refresh, backoff, cache probe, trips and remote commands use several functions and persistent context | `kia_uvo.update`, wake/trip bindings, MQTT and notifications; dashboards/location/lighting consume | Largest concentration of logic: functions of 34 thousand and 19 thousand characters; the visual refresh policy still ends in a monolithic coordinator | Independent sub-paths for location, refresh, backoff, commands and trips; visual policies; small state machines; one effect boundary per responsibility |
| `contexto_chegadas` | Canonical people/vehicle contexts, 30 s schedule and recovery | Named switches decide coalescing, monotonicity, completeness, resident departure, precedence and recovery; transient state is isolated per production/test | Preserved snapshot and refresh policy links for both domains | 13 thousand character monolith removed; 10 s and 60 s have a single definition in the visual policy | Migrated: two validated parameters, visual decisions, persistent departure dedupe and coordinated replay up to the consumers' dry-runs |
| `iluminacao_seguranca` | Canonical contexts and arrival, luminosity, physical state and bypass | Several long functions control decision, engine, availability, lifecycle and recovery | Floodlight, notifications, bypass MQTT and observability | Critical decisions and lifecycle live in functions of 4–10 thousand characters | Visual policy; each condition in a named block; independent gates; explicit lifecycle and timer; single production/dry-run boundary |
| `alarme_desarme_chegada` | Canonical arrival, alarm state and mobile response | Visual gates validate contract, direction, cycle, pending item, cooldown, tokens, timeout, cancel and confirmation | Two actionable notifications behind HA acceptance and a disarm intent for `alarme_casa` | 5.7 and 4 KiB validators removed; four times have a single visual definition | Migrated: four validated parameters, named decisions, token in a small adapter and full dry-run replay |
| `monitoramento_tuya` | HA registries/states and native 30 s schedule | Native split/join and switches decide failure, recovery, reminder and summary; per-device state is persistent | Retained MQTT and visual fanout to the three canonical hubs behind the final gates | 9.5 thousand character monolith removed; a 2,052-character structural adapter contains no policy | Migrated: three validated parameters, 18 visual decisions, persistent dedupe/recovery and full dry-run replay |
| `monitoramento_vpn` | Sanitized host report and canonical internet state | Switches decide suppression, health, confirmation, incident, reminder and recovery; minimal state is persistent | MQTT discovery/state and visual fanout to the three canonical hubs behind the final gates | Monolithic evaluator removed; 120 s, 60 s, 180 s and 86,400 s have a single visual definition | Migrated: four validated parameters, eight visual decisions, small adapters and full dry-run replay |
| `monitoramento_cofre` | Sanitized vault report published by the host (services, lock, rotation count) | One message per condition; switches decide failure, confirmation, new/changed/reminder alert, incident and recovery; minimal persistent state per condition | MQTT discovery/state and fanout to the mobile and persistent hubs behind the final gates | Born visual (05/12/2026); 120 s, 60 s, 180 s and 86,400 s have a single visual definition | Deployed: four validated parameters, seven visual decisions and full dry-run replay |
| `monitoramento_cftv` | Native Home Assistant Ping (ICMP) of the NVR and, optionally, of each camera; never RTSP or the NVR account | Visible policy; `online`/`offline`/`unknown` facts; one persistent incident for the NVR and one for the channels, judged only with the NVR confirmed online | Owner `domain_alert` through the global observer (phone and HA persistent, dismiss on recovery) | Born visual (21/12/2026); 180 s, 300 s and 120 s have a single visual definition | Staged, not deployed: three validated parameters, channel names, small adapters and full dry-run replay |
| `atualizacoes_diarias` | Backup success, HA `update.*` inventories, the official Codex CLI version and npm audit, manual commands and sanitized results | Switches classify DietPi, Core, other containers, Codex CLI, managed npm dependencies, Bluelink, versioned HACS, physical firmware and unknowns; small functions only adapt contracts/state | Coalescing bridges per step; Codex CLI installs an exact version, checks the binary, tries rollback and restarts only the App Server after a confirmed update; the npm update keeps the major and has rollback; `update.install` exists only at the final firmware boundary, with auto=true, a recent candidate, an in-progress block, dedupe and dry-run | Generic `ha-updates` installer and the parallel Bluelink schedule removed; Core no longer shares the same effect as the other containers | Migrated: fifteen named paths, validated parameters, canonical inventories, Core and Codex CLI isolated, fail-closed HACS and full dry-run replay |
| `alertas_codex` | Codex usage sensors/helpers in HA | A long function decides level, cooldown and summary; HA also calculates `sensor.codex_nivel_de_alerta` | Push, persistent notification and last-alert helpers | Decision duplicated between HA Jinja and Node-RED; legacy manual strategy | Node-RED calculates and publishes the canonical level; the dashboard consumes; visual parameters; full dry-run; HA keeps only telemetry/helpers |
| `guardiao_memoria_host` | Visual schedules and the worker's sanitized result | Switches decide contract, presence, duplicates, status and production/test; a short function keeps only the persistent signature | Two `exec` bridges; the host worker runs the privileged safety policy | Duplication removed from Node-RED; the process policy stays in the single safe worker | Migrated: named active parameters, explicit decisions and effects, small schema parser and replay with a duplicate |
| `recuperacao_rtx` | Passive HTTP health and explicit manual command | Switches separate availability, host state, confirmation, cooldown and lifecycle | Passive health, manual MCP recovery and central alert | The HTTP parser stays isolated; an alert recovered earlier was not closed | Migrated: visual parameters, host `online`/`offline`/`unknown`, manual-only recovery, dedupe per incident, persistent closing on recovery and full dry-run |
| `notificacoes_chegadas_residentes` | `security.arrival.v1` contract already decided by `localizacao_pessoas` and synthetic events | Switches validate contract, direction, external cycle, stage, recipient, freshness, reservation and delivery dedupe; minimal receipts persist | Two isolated mobile notifications behind the final gate, with limited retry | The `near_home`/`home` lifecycle is no longer recalculated in this tab; direct arrival at `home` now uses the same canonical decision | Migrated: four delivery/time parameters, small adapters, service confirmation and full replay always in dry-run |
| `observabilidade_global` | `catch`/`status` of every tab and explicit central alerts | Long functions classify, corroborate HA/MQTT, deduplicate and control recovery/recursion | Push to `mobile_primary` and persistent notification | The 30 s/60 s/90 s/6 h parameters and the classification live in JS | Visual severity/timing policy; small structural classification; visible decisions, dedupe, recovery and anti-recursion guard |

## Boundaries outside Node-RED

| Surface | Current role | Decision | Destination |
| --- | --- | --- | --- |
| `homeassistant/packages/nodered_flow_health.yaml` | Independent watchdog through the MQTT LWT | Offline for 90 s, recovery and notification | Stay native: the monitor cannot depend on the runtime it observes. |
| `homeassistant/packages/portao_garagem.yaml` | Independent relay watchdog | Forces only `OFF` after 5 s | Stay native as defense in depth; never emits `ON`. |
| `homeassistant/packages/portao_pedestre.yaml` | Independent pedestrian relay watchdog | Forces only `OFF` after 5 s | Stay native as defense in depth; never emits `ON`. |
| `homeassistant/automations.yaml` | TV lifecycle/internal API | Wake-on-LAN requested by HA | Stay native because it depends on the internal trigger `samsungtv.turn_on`. |
| `homeassistant/packages/raspberry_pi_system_health.yaml` | Metric production, classification and notifications | Temperature, CPU, load, memory, swap, storage and hardware thresholds | Keep metrics as the producer; migrate operational classification and notifications to a Node-RED visual policy; keep HA's native startup. |
| `homeassistant/packages/codex_usage.yaml` | Production/derivation of telemetry and helpers | Also calculates the normal/attention/critical level | Keep raw data; publish the canonical level through Node-RED and make sensors/dashboards only consume it. |
| `homeassistant/dashboards/vehicle_primary.yaml` | Presentation | Reclassifies telemetry/cache age with its own limits | Replace the Jinja limits with canonical statuses/reasons published by Node-RED. |
| `homeassistant/dashboards/location.yaml` | Map and diagnosis | Uses canonical radius/selection attributes | Keep as a consumer; remove only the duplicated decision fallback found by the audit tests. |
| `homeassistant/dashboards/sistema.yaml` (formerly `raspberry_pi_health.yaml`) | Presentation and explicit commands | Shows binary sensors classified in HA | Switch to showing Node-RED's canonical states/attributes; commands stay explicit user actions. |

## Audit of dashboards and producers

Dashboards are not canonical automation producers and so not every piece of
data shown is born in Node-RED. Home Assistant integrations, MQTT, passive
`command_line` sensors and sanitized workers keep producing raw facts; Node-RED
centralizes the operational policies and decisions; dashboards only read
entities and attributes already published. The remaining Jinja templates only
compute presentation, like readable age, percentage, color, label and bars,
without selecting a tracker, authorizing a service, applying a cooldown or
triggering an effect.

| Dashboard | Source consumed | Local logic allowed | Operational decision |
| --- | --- | --- | --- |
| `casa.yaml` | House entities, role trackers and the Alexa draft helper | Names, icons and visibility | None; gate, alarm and car use explicit actions or the native dialog |
| `chat.yaml` | Conversation integration | Chat interface | None |
| `location.yaml` | Trackers, chosen source, freshness and radii published by Node-RED | Labels, dates and formatting | None; does not recalculate distance or pick a source |
| `sistema.yaml` | Canonical infrastructure sensors, backups and Codex/RTX usage | Native cards, formatting, visibility and explicit buttons | None |
| `vehicle_primary.yaml` | State, location, refresh, commands and trips already classified | Presentation ages and labels | None; wake, backoff, cooldown and effects belong to Node-RED |

The files `homeassistant/www/codex-chat-card*.js` are interface components: they
keep a visual draft/history and send explicit user actions. They do not produce
residential data or implement automation policy.

## JavaScript and generating sources in the baseline

The 244 `function` nodes added up adaptation, normalization, decision,
configuration, state and effect responsibilities. The largest concentrations
were:

| Tab | Function | Approximate lines | Migration classification |
| --- | --- | ---: | --- |
| `contexto_vehicle_primary` | Normalize the vehicle and detect transitions | 848 | Separate normalization, geography, semantic change and lifecycle. |
| `localizacao_pessoas` | Normalize people and detect transitions | 1,181 | Separate envelope, source, selection, geography, transition and arrival. |
| `contexto_vehicle_primary` | Coordinate refresh | 530 | Keep only a minimal state machine; externalize policy and routes. |
| `contexto_chegadas` | Coordinate snapshot and refresh | 415 | Turn coordination into blocks and leave only a structural merge. |
| `iluminacao_seguranca` | Decision and context merge | 325/340 | Separate the derived state of each gate and route it visually. |
| `storage_health` | Diagnosis, trend and self-care | 188 | Separate trend calculation from action policies. |
| `monitoramento_tuya` | Failure/return per device | 207 | Externalize timers and routes; keep the device map. |
| `observabilidade_global` | Classify error/status | 244 | Externalize severity, confirmation, dedupe and effects. |

There are 50 files in `nodered/tools/functions/*.js`. They are loaded by the
observability, vehicle, security lighting, VPN, memory guardian and RTX recovery
generators, and by their tests. The other bodies are embedded in the
generators/migrators or directly in the legacy artifact.

The rebuild sources are currently incremental and overlapping:

- `install-*-flow.mjs` generators for retention, weekly review, backup, storage,
  infrastructure, vehicle, VPN, updates, Codex alerts, guardian, RTX and
  observability;
- `update-*.mjs` migrators for location, resident notifications, vehicle and
  security lighting;
- `configure-*`, `split-*`, `organize-*`, `fix-*` and `refactor-*`
  organizers/fixes for legacy tabs.

Each migrated tab must get an unambiguous idempotent source. Old fixes may stay
available for history/compatibility, but they must not overwrite the canonical
representation on the next regeneration.

## Operational values found

The baseline has visible values only in four policies (location and vehicle
refresh) and many values still embedded. The migration must cover, among
others:

- location: `home`/`near_home`/refresh radii, accuracy, freshness, recency tie,
  movement and arrival retention;
- vehicle: intervals by presence, night pause, causal window, rechecks, leases,
  command cooldowns and provider backoff;
- security: darkness, availability, grace and floodlight backstop, pending
  alarm confirmation and retries;
- infrastructure: collection cadences, number of failures/successes,
  drop/recovery confirmation, reminders and cooldowns;
- host: thermal thresholds, CPU/load/memory/swap/storage, hysteresis, retries
  and ownership;
- maintenance: schedules, polling intervals, cooldowns, queues, retention, trend
  and self-care;
- notifications: recipients, severity, confirmation, dedupe, summary and
  recovery;
- gate: dedupe, cooldown and pulse duration.

Invalid values must be rejected before replacing the last valid persistent
policy. The canvas, not this document, is the source of the default value.

## Common migration contract

Each changed domain must show, from left to right: inputs, normalization, visual
policy, decisions, safety gates, state/dedupe, effects, confirmation,
observability and tests. Remaining functions must not call effects; they get the
policy in `msg.policy`, produce a structured decision and have a test.
Production and `test_mode` share the path up to the final gate; the test ends
with `simulated: true` and `dispatched: false`.

## Verified progress of this migration

| Domain | Status | Main evidence |
| --- | --- | --- |
| `garagem` | Migrated and deployed | Visual dedupe/cooldown/pulse/coalescing policy, production/test gates, replay and strict render |
| `alarme_casa` | Migrated and deployed | Intent, retry, notice cadence and visual gates; HA scripts now emit a canonical intent |
| `alertas_codex` | Migrated and deployed | Visual thresholds/cooldowns; canonical level published by Node-RED and the dashboard only consumes |
| `recorder_retention` | Migrated and deployed | Seven validated parameters, visible compaction routes and effects; isolated MAD calculation |
| `recuperacao_rtx` | Migrated and deployed | Passive read, explicit request, cooldown and visible MCP gate; computer off stays silent, computer on with the endpoint unavailable alerts once and recovery closes the persistent alert; no automatic recovery |
| `revisao_documental_semanal` | Migrated and deployed | Origin, test, response and bridge code in switches; worker kept |
| `backup_git` | Migrated and deployed | Request, result, retry, updates and notifications in visual paths and full dry-run |
| `guardiao_memoria_host` | Migrated and deployed | Explicit schedules/timeout, 12 decision switches, isolated persistent dedupe and full replay with a duplicate; largest function under 2,000 characters |
| `notificacoes_chegadas_residentes` | Migrated and deployed | Four visual parameters, 14 named decisions, persistent lifecycle, services per recipient and every test in dry-run |
| `monitoramento_internet` | Migrated and deployed | Visual targets/quorum/timeouts/counts, persistent state, isolated ICMP, automatic and idempotent recovery of the Codex App Server and dry-run replay; Tailscale stays isolated in the VPN tab |
| `monitoramento_zigbee` | Migrated and deployed | Visual drop/return/reminder, dedupe per component, persistent state, single effect and full dry-run replay; the runtime rebuilt retained values without a false alert |
| `monitoramento_tuya` | Migrated and deployed | HA collection, split/join, timers, dedupe, summary and visible boundaries; healthy runtime after two cycles and only the structural correlator exceeds 2,000 characters |
| `contexto_chegadas` | Migrated and deployed | Schedule, coalescing, monotonic validation, precedence and recovery in visual blocks; link contracts kept, full replay and largest remaining function under 2,000 characters |
| `monitoramento_vpn` | Migrated and deployed | Four validated times, causal suppression, visual confirmation, dedupe and recovery; largest policy function removed and full dry-run replay |
| `monitoramento_cofre` | Deployed | Vault service, tunnel, publisher, rotation and lock with confirmation, dedupe, recovery and full dry-run replay |
| `monitoramento_cftv` | Staged, not deployed | NVR and channel outage/recovery with prerequisite gating, unknown handling, persistent dedupe and full dry-run replay |
| `alarme_desarme_chegada` | Migrated and deployed | Visible contract, armed state, pending item, cooldown, delivery, token, expiry, cancel and confirmation; two notifications only promote the pending item after HA acceptance and the TESTE ends without disarming |
| `storage_health` | Migrated and deployed | Eleven validated parameters, visual thresholds/hysteresis/trend/recovery/self-care, zero long or return wires and privileged workers behind the dry-run gate |
| `localizacao_pessoas` | Migrated and deployed | Lifecycle, direction, source, stale/future, dedupe and recovery separated into facts and switches; single shared policy and replay without effects |
| `contexto_vehicle_primary` | Migrated and deployed | Location, arrival, evidence, refresh and remote commands split into visual paths; dashboard intents go through availability, concurrency, production/test, effect and failure; the 19 KiB legacy coordinator was removed |
| `iluminacao_seguranca` | Migrated and deployed | Nine-parameter policy, context/replay, arrival, availability, lifecycle, recovery and bypass with explicit ownership in visual gates |
| `iluminacao_externa` | Migrated and deployed | Visible Zigbee availability, production/test and confirmation; settle and TTL validated; MQTT, push and Alexa blocked in the manual replay |
| `observabilidade_global` | Migrated and deployed | Five validated parameters; error/status, grace, corroboration, confirmation and reminder in switches; anti-recursion guard kept |
| `atualizacoes_diarias` | Migrated and deployed | DietPi → Core → other containers → Codex CLI → npm dependencies serialized; `update.*` classified visually between Bluelink, versioned HACS, firmware and unknown; remaining parsers only adapt structures and sanitized contracts |
| `resfriamento_raspberry_pi` | Audited and kept | Thresholds, windows, delays, readings, ownership, services, confirmation and rollback are named nodes; small functions keep only the recovery transaction |

## Final audit of the remaining JavaScript

After regeneration there are 562 `function` nodes; only six exceed 5,000
characters. None of them calls a residential effect or contains a second
definition of an adjustable parameter:

| Function | Technical reason to stay in JavaScript |
| --- | --- |
| `vehicle_primary` API error | Adapts heterogeneous provider exceptions, extracts endpoint/stage and updates structural evidence for the visual gates. |
| Location test coordinator | Keeps only the cumulative synthetic scenario; never runs in the production path. |
| Geographic classification of people | Geographic calculation, accuracy and normalization of multiple trackers; the radii come from the visual policy. |
| Vehicle refresh telemetry | MQTT/Home Assistant serialization of the state already decided; does not pick an interval or authorize calls. |
| Vehicle refresh facts | Consolidates persistent state and produces flags; each matching decision appears in the following switches. |
| Global observer ingestion | Normalizes heterogeneous `catch`, `status` and domain alert envelopes; severity, confirmation, dedupe and effects stay in external visual blocks. |

The legacy files that held the monolithic coordinators of vehicle refresh,
lighting merge/arrival, engine bypass and global observer ingestion/evaluation
were also removed. The new generators are idempotent, the external contracts and
IDs were kept and the canvas is the canonical representation of the
operational policies.

## Final validation and deployment

- The final artifact has 2,457 nodes, 24 tabs covered by the test manifest and
  23 functional tabs watched by the global monitor.
- The public Node-RED suite passed in 37 files. The material replays include 50
  normal scenarios, 48 recovery and 23 adversarial security scenarios, plus 57
  scenarios of the vehicle refresh scheduler.
- The 25 versioned canvases were rendered in strict mode, all without wires over
  500 px or return wires. Visual inspection also confirmed contained groups, no
  overlap and a consistent reading direction.
- The Home Assistant configuration and its 129 tests passed. The remaining
  public matrix passed the security, privacy, memory, bridge, scripts,
  scheduler, restore, bootstrap, demo, modules and Git validators.
- Node-RED and Home Assistant were restarted separately and incrementally to
  load, respectively, the flows and the HA producers/fixes. MQTT and
  Zigbee2MQTT stayed available; the HTTP interfaces of Home Assistant and
  Node-RED answered `200` after the deploy.
- The first startup check revealed a window in which the observer called
  `node.error` before loading its visual policy and emitted internal alerts. The
  gate now waits for the policy in fail-closed mode, got a dedicated regression
  and two later restarts had no burst.
- The synthetic replays stayed in dry-run. The authorized real test of the lock
  intent went through dashboard/HA, decisions and the Node-RED effect up to the
  physical `locked` confirmation; no other device was triggered by the tests.
  No entities, histories, identifiers, topics or persistent data were removed.
