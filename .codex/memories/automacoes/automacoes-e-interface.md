<!-- lang: en -->

# Automations and interface

## Arrival and security lighting

Zones, frozen trackers, cooldowns and deduplication form a single safety
contract. Before changing this behavior, consult
`docs/ILUMINACAO_SEGURANCA_NODERED.md` and
`docs/SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.md`.

- Source health and position freshness are distinct signals. The binding
  propagates `source_reported_at` through aliases and ties
  `location_observed_at` to location evidence, including the authentic iCloud
  timestamp. Republishing and startup must preserve actual GPS and Mobile
  App heartbeat timestamps. See `public_bindings/location.py` for validation.
- Phone refresh distinguishes preventive renewal per resident from probes
  tied to departure and return, while sharing deduplication and limits across
  triggers. Keep the bounded policy in place. The old unlimited 30/60-second
  general polling is obsolete. The current sources are
  `nodered/tools/functions/people-refresh-decide.js` and
  `nodered/tools/functions/people-wake-ring-refresh-build.js`.
- Push acceptance alone cannot prove an update. If Mobile App fails to
  respond while iCloud keeps reporting, the dashboard must distinguish a
  source missing a heartbeat from a position that has simply stayed the same.
  Arrival automations still require fresh `location_observed_at`.
- Decision radii live only in the visual policy group in the
  `localizacao_pessoas` tab, with `home` at 100 m and `near_home` at 350 m.
  The HA zones `location_update_ring` (1,500 m),
  `location_update_notification_ring` (700 m), `location_update_inner_ring`
  (300 m) and `location_update_gate_ring` (160 m, centered on the gate within
  the floodlight's 180 m limit) are transport geofences for iOS readings.
  Effects require separate authorization. The former inactive fast-refresh
  control at 2,000 m was removed. Consult the canonical recovery and probe
  paths before changing how often explicit requests are made.
- When no source has an observed position within the last 15 min, the
  canonical tracker publishes `unavailable` and retains the last raw state
  only for diagnosis, leaving expired coordinates out of the current location.
- A confirmed transition by either resident from `home` to `near_home` or
  `not_home` requires immediate `vehicle_primary` `force_refresh` (wake
  followed by fetching new state), with deduplication and call serialization.
- Physical arrival effects require a proven semantic external cycle from
  `not_home` or another external zone. Distance beyond the home/away threshold
  or the initial departure edge alone cannot arm arrival. The cycle needs
  a later external observation or the directional external
  `-> near_home` edge. `home -> near_home` is departure, with no immediate
  effects. For residents, it opens a 90-minute local cycle limited to
  lighting. After an `off`, only a new `on` with current location in
  `near_home` or `home` counts as return. For `vehicle_primary`, the bounce
  remains without effects.
- The gate floodlight uses only a resident's approach at night with a current
  location transition from `not_home` or another external zone to
  `near_home`, recovery of a previously armed external cycle, or a confirmed
  direct jump to `home`. It requires current engine `on`. Expired `off`
  and automatically owned bypass leave lighting unauthorized, including a
  direct jump to `home`. `vehicle_primary` position never authorizes
  activation. If engine integration is verifiably unavailable, a manually
  owned bypass can replace only that gate and never override a reliable
  `off`.
- If the engine turns on after entry, or bypass becomes valid during confirmed
  integration failure, authorization immediately re-evaluates the resident
  still armed and current in `near_home`. The event carries its own
  canonical `near_home` evidence to prevent a race with the parallel context
  update. Each resident's `home` schedules a separate extraordinary vehicle
  reading 90 s later, even without an active floodlight lifecycle. Only a
  resident's `home` starts that deadline.
- The technical button resolving `vehicle_primary.force_refresh` must stay
  out of visible state. Only the manual `input_button` feeds the coordinator.
  This keeps an internal target from appearing as a second refresh routine.

## Notification history

- The three hubs `hub_notificacoes_moveis`, `hub_notificacoes_alexa` and
  `hub_notificacoes_persistentes_ha` record every accepted call in private
  JSONL at `nodered/notification-history/<canal>/<AAAA-MM-DDTHH>.jsonl`, using
  UTC. They record logical origin, channel, recipient or target, title,
  content, operation, profile and correlation for backtests and incidents.
- History stays outside Git and Recorder. Retention is **7 × 24 hours**.
  The canvas triggers purge on startup and every 5 minutes and filters
  the boundary-hour file by timestamp. After a stop it resumes on startup.
- `accepted` proves only successful service response. Delivery, speech and
  reading require their own evidence. Each phone has an individual record
  even on partial failure. Background commands and `dismiss` use their own
  operation and profile.
- Dry-run leaves production data untouched. Writing is asynchronous to caller
  acceptance. Failures go to the observer, and abrupt termination leaves a
  small window for data loss. Old sends are never reconstructed retroactively.
- Current source is `docs/NODERED_NOTIFICATION_HUBS.md`, with retention and
  serialization regression in `nodered/tools/test-notification-history.mjs`.
  Keep residential record content out of public memory and commits.

## Operational flow alerts

- Daily updates, weekly docs review and the memory guardian notify in
  persistent HA notifications and through `resident_primary` only for
  failures and necessary actions. Normal completions and interventions
  remain silent.
- Manual pending action and pressure with no safe action use persistent
  deduplication. Recovery removes the HA notice without a new push.
  `unknown` leaves a confirmed weekly worker incident open. Tests use
  separate context and the global dry-run terminal.
- The contract and cases are in `docs/NODERED_NOTIFICATION_HUBS.md` and
  `nodered/tools/test-operational-alerts.mjs`.

## Garage gate

The TS0001 Zigbee relay requires a software pulse (`ON` followed by `OFF`).
Keep `on_time` and `onWithTimedOff` out of this path. Consult
`docs/PORTAO_GARAGEM_RELE_LOCAL.md` and
`docs/PORTAO_GARAGEM_BOTAO_PULSO.md`. The pedestrian gate shares the tab and MQTT
output, with its own delay and OFF. The 700 ms software pulse checks the HA
watchdog. Eva may not press the manual button. See
`docs/PORTAO_PEDESTRES_BOTAO.md`.

## Native Home Assistant boundary

- Common household logic belongs in Node-RED. Automations tied to the
  Home Assistant lifecycle or internal API and independent watchdogs may
  remain native.
- The allowed inventory is closed. Check `homeassistant/automations.yaml`
  and the `automation:` blocks in `homeassistant/packages/` before adding or
  migrating an entry.
- The gate relay watchdog may emit only `OFF`. Running it outside the
  runtime that makes pulses provides an independent layer of protection.
- All functional Node-RED tabs route errors and unavailability to
  `observabilidade_global`, with deduplication, a push to `resident_primary`
  and a persistent notice in Home Assistant **Notificações**. The observer
  aggregates HA and MQTT outages and suppresses the resulting node error
  cascade for 90 seconds after reconnection, while unrelated function
  failures remain alertable. A shared HA outage needs at least two
  corroborating nodes. Failures in the monitor's own central classifiers
  use an internal deduplicated, nonrecursive path to the same two channels.
  Home Assistant observes the MQTT topic nodered/status directly to detect
  loss of Node-RED after 90 seconds. The watchdog stays native so it can
  run independently of the runtime it monitors.
- Node-RED changes require coverage by the global generator and validator
  and dry-run replay. The real `TESTE` smoke test in the central channel is
  used only on request or when the delivery path itself changes. HA
  acceptance appears as `NODERED_GLOBAL_NOTIFICATION_ACCEPTED`. Presentation
  on the phone remains a manual last-mile confirmation.
- `monitoramento_vpn` receives only the sanitized state of `vpn_primary`
  from the host. It suppresses failures while `monitoramento_internet`
  is offline, confirms outage and recovery before notification and keeps
  VPN addresses, names and topology out of persistent data. The same report
  contains only each key's scope, platform and expiration. The
  `atualizacoes_diarias` tab sends notices at 14, 7, 3, 1 and 0 days to
  expiry. The operational source is `docs/VPN_HEALTH_NOTIFICATIONS.md`.

## Alarm and dashboards

- Keep the two localized security storage routes separate from the daily YAML
  dashboard. Preserve recording visibility by path. Radio availability, contact
  position, camera reachability and recording progress require separate evidence.
  See `docs/SEGURANCA_CAMERAS.en.md`.

- Moni Mobile supports arming, disarming and reading aggregate partition
  state. Individual zone entities are outside its surface. Consult
  `docs/INTEGRACAO_MONI_MOBILE_INTELBRAS.md`.
- Lovelace YAML dashboards are declared in `lovelace.dashboards` in
  `homeassistant/configuration.yaml`. Public dashboard keys use hyphens.
  For assistants and chat consult `docs/CHAT_CLAUDE_CODE_HA.md`.

## Agent chat in Home Assistant

- The `Claude Code Chat` and `Codex` agents have full host control and use an
  explicit allowlist of active human users. Administrative role alone grants
  no access. Identifiers stay in the integration's private config entry.
- Old single-user config entries migrate with access preserved. Later
  changes to the allowlist reload only the integration.
- Authorization is checked before reading history, clearing it or sending.
  Persistent conversations stay separate by agent and authenticated user.
  The local `ai-bridge` bearer token forms a second independent boundary.
- The dedicated card and Assist entities inject the same trusted context:
  authenticated username, scope bounded to the Raspberry Pi and its reachable
  resources (including Home Assistant, Node-RED, Docker and files), and
  ability to change them only when authorized by the request.
- Current sources are `homeassistant/custom_components/claude_code_chat/`
  and `docs/CHAT_CLAUDE_CODE_HA.md`.

## Reusable Lovelace patterns

In native `sections` views, a card inside a two-column `grid` occupies one
grid cell. Explanatory text that needs the full column belongs in a sibling
card to the grid in the section. This keeps responsive layout without custom
CSS and needs an indentation and layout regression test.

Markdown tables generated by Jinja need the header, separator and rows with
no blank lines between them. Use whitespace control in the loop blocks,
because a blank line ends the table and turns later rows into prose. In
narrow columns, group related fields in one cell with `<br>` before adding
horizontal scrolling. Validate the rendered template with synthetic data in
Home Assistant as well as testing the source YAML.

## Canvas preservation and regeneration

Canvases may include approved manual changes. Generators must reconcile
existing nodes and preserve approved geometry and named pairs. Visual
reorganization must leave IDs, wires and behavior intact. Explicit link
routing is a separate graph change and requires an equivalence regression
that covers shared targets. See `nodered/tools/test-canvas-wire-routing.mjs`
and `nodered/tools/test-flow-generator-stability.mjs`.

The ELK engine accepts only proposals with measurable improvement and
without regression, falling back to the baseline otherwise. Preserve
manual canvases against raw ELK output. The contract is in
`docs/node-red/ELK_LAYOUT_ENGINE.md`.

Coordinated snapshots and arrival events can arrive in different orders. A
partial update for one resident must preserve the other's event. Check the
contract in `nodered/tools/test-arrival-context-flow.mjs` and
`docs/ILUMINACAO_SEGURANCA_NODERED.md` before changing the merge.

<!-- memory-record {"id":"renovacao-gps-e-cadencia-do-veiculo","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/functions/people-refresh-decide.js","sha256":"77920e3c77009495441a8cf3968a86dca05d5b82567e0066b174d11f668b0f35"},{"file":"nodered/tools/functions/location-policy-validate.js","sha256":"4554f534d5361bd692ac19af0710cd7b2c4e2b0508b9ecc83e68d075cb624387"},{"file":"nodered/tools/functions/vehicle-primary-refresh-policy.js","sha256":"3cd79eb01b2164ae26af0f1d3c4179ebed01fa8d360843a4fbacd02282bb6cfb"},{"file":"nodered/tools/functions/vehicle-refresh-facts.js","sha256":"f62a4df41741d431b4a8b4c81c37526240d0203412d9527389350ff696c6be36"},{"file":"nodered/tools/functions/vehicle-primary-provider-backoff-sync.js","sha256":"1893c67c2cd2e84366bae5f4189a85ec5ad6d76bb10b77008668259a064b9cdb"},{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"d2c38ae6e77b84e7ff5441cdf7290659400d9893fdad472bb6a865543b147352"}]} -->
## Preventive refresh and external limits

Each resident's location requests refresh at 5 min in near_home and at 10 min elsewhere. Validity remains 15 min. An armed external cycle with a current location outside home and within people_approach_radius_m (1,500 m) requests refresh at people_approach_refresh_seconds (60 s). Proximity still respects deduplication, attempts and backoff. Tick, ring probes and arrival watch share the coordinator, with up to three attempts at 60 s spacing, silent diagnosis without a push or persistent notice for missing new GPS, then backoff at 30/60/120/240 min. Only an actually new and current position confirms success and resets attempts. Service acceptance and republishing leave it unconfirmed. iOS and iCloud responses are best-effort. Three unanswered requests can occur before GPS expires and cannot prove a connection or permission failure. Preserve expired data as stale. Old notices for this condition are silently removed while GPS recovery remains unconfirmed. Real service and connection failures still go to the observer. Visible settings are in localizacao_pessoas, groups 0b/0c. For the vehicle, current proximity or an armed return bounded by the canonical window maintains 1 min with engine OFF and 5 min with engine ON. Both residents currently home end this band. Vehicle position can accelerate polling only. The explicit provider deadline takes precedence over extraordinary or manual commands and cadence changes. An early release removes only that deadline and leaves telemetry recovery unconfirmed. The extraordinary read 90 s after home remains independent of the floodlight lifecycle. Before calling a fix active, compare the in-memory definition via the Node-RED API and observe a native cycle. A file or commit alone cannot prove deployment.

<!-- /memory-record -->

<!-- memory-record {"id":"retomada-internet-vpn-e-estabilidade-zigbee","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/NODERED_STARTUP_RECOVERY.md","sha256":"7cf47281c62147b19c06c69b80b83a316a30ac4899172eed22e4e0ef105c3f98"},{"file":"nodered/tools/install-startup-readiness.mjs","sha256":"ad3546d564edd638dc6f3d95a8ca21f2d02964fbfc99326388ef7ac536fd7861"},{"file":"nodered/tools/functions/zigbee-route-state-mutate.js","sha256":"89ebb44b42a4859643f69f0defbf5c24ffcb874e685eee0375805a03d5044d69"},{"file":"nodered/tools/functions/zigbee-route-error-normalize.js","sha256":"6c7725df3313bf2652da5d816c1e71bce10413c5a7035e9c234d4f16961cee79"},{"file":"nodered/tools/test-zigbee-startup-recovery.mjs","sha256":"110faaba37dbff5c51b301c2a27a5c37c0a2daa9a30c326a2ca611e92707776a"},{"file":"nodered/tools/install-zigbee-path-flow.mjs","sha256":"04b93516cf3a995f06a5de44bdf729e9f4bff2e71dc5946e4ff49d820d6a23b6"},{"file":"nodered/tools/test-zigbee-last-path.mjs","sha256":"f9121c61d3093d5799e8f760a5904f740e68594f0828d4f55f9bab9aecc8bd45"},{"file":"nodered/tools/install-zigbee-monitor-flow.mjs","sha256":"26aa8dd096379a023683c899760c962204280f28943b9dab74661979923d21a6"},{"file":"nodered/tools/functions/zigbee-network-state-mutate.js","sha256":"13b699b2d0d8ae0de7adf9cc6883a03a40916c973e278b79913c34375e4bbb20"},{"file":"nodered/tools/test-zigbee-monitor-flow.mjs","sha256":"56c74019d16f824887ae95b4a8a6d07ea20c7662070bc4725dbd926e63744d5d"},{"file":"nodered/tools/functions/zigbee-bridge-coverage.js","sha256":"692836bab72d9ea658abb56ff3d5f87cf207f39d5121c266350048ba3cd8aa76"},{"file":"nodered/tools/functions/zigbee-mobile-receipt.js","sha256":"ac1d70f81c5f3c49fece458c8a8d77d791322cdc54204a0226ebe094f50a320e"},{"file":"nodered/tools/functions/global-flow-observer-integration-normalize.js","sha256":"5c4a524869cd3649510d782d9efeb0d70a8cc43bf2a8742e2532d67c65fe3980"}]} -->
## Internet and VPN dependent resumption and Zigbee stability

The retomada_servicos tab consumes the canonical internet and VPN classifications and releases external tasks after 180 s of startup and 120 continuous seconds with both online. It uses monotonic uptime, rejects retained data as proof, coalesces intents by caller and revalidates decisions after release. Connection monitors and local safeguards start independently. In monitoramento_zigbee, configure success only starts verification. Recovery requires fresh data after 300 s without failure. Late errors and duplicates preserve the incident and the three-attempt limit. Startup reads in STARTUP_HA_GUARDS wait only for Home Assistant to report RUNNING, because its entities appear after the connection opens. See docs/NODERED_STARTUP_RECOVERY.md for scope, limits and tests. The bridge/logging input recognizes NWK_NO_ROUTE and MAC_NO_ACK with an identifiable device and preserves the cause through startup and retry. Manual replay traverses the real normalizer and includes the networkmap topic in synthetic responses. Persistent range or interference problems can outlast software recovery. The network cycle must feed status, alerts and all three MQTT publications. Messages from a single Function output require a nested list. Full replay rejects disconnected outputs or partial publication.

An unanswered native operation keeps its transaction reserved and blocks another attempt. Observation timeout leaves execution running. A correlated late response reconciles the request without chaining a late configure. Passive recovery from two fresh publications in the stable window is independent. It can close the radio incident while keeping an unknown operation reserved.

`node.status()` events lose the original message marker. In synthetic Zigbee paths, silence reachable status producers and mark responses before normalization, preserving production status. The regression covers the manual entrypoints and verifies absence of external effects. Physical recovery requires its own evidence.

The monitor stores paths from active forward or return tables and explicit correlated parent links, preserves history when maps are incomplete and revalidates coordinator, catalog and age on the canvas. The queue configures intermediates and destination with separate transactions, without forcing a route or opening pairing. Confirmed offline targets use the same limits. An expired or incompatible path keeps the direct attempt. The generator owns only the monitor tab and preserves the independent coordinator recovery canvas. The same hourly map feeds coverage. The best LQI per device (strongest link in either direction) becomes sensor.zigbee_coverage_<nome> and the worst of those becomes sensor.zigbee_coverage, published retained through MQTT discovery. A map with no usable link preserves the previous value and TESTE ends in dry-run. The bridge monitor distinguishes observation loss from direct bridge failure. One incident keeps both durations and the original reminder deadline. A retained state or MQTT reconnect cannot prove recovery. Scheduled map reads accept stable observation in the current MQTT session with fresh monitor checks and no open incident. Manual scans still require direct online evidence.

When loss of observation precedes a confirmed bridge outage in the same incident, timestamp the new bridge alert separately. Reusing the earlier timestamp prevents the accepted alert from covering a dependent SMLIGHT retry. Keep the reminder deadline and require a matching mobile acceptance. Test absent, stale, failed and accepted receipts.

Before setting roles.zigbee_bridge.smlight_entry_id in the private Node-RED bindings, verify the entry against the adapter of the monitored bridge. Clear it before replacing the coordinator. A single active entry cannot establish identity. Match dispatch and acceptance in volatile memory. Without a binding, keep both mobile alerts. Invalidate coverage immediately on each accepted production observation. A continuous offline sample must pass live checks again. Only a scheduled 10-second tick can refresh the 30-second monitor deadline during the same accepted outage. Keep the original issuance and earliest explicit expiry or reminder. A gap cannot revive coverage. Test across the 60-second scan and confirmation intervals. At both opening and recovery, recheck the live binding, incident, acceptance and expiry at the decision using the system clock in production. If evidence changed after normalization, send the mobile alert. On the first healthy scan, suppress a recovery push only if no independent push was requested and the current binding and live acceptance still match the same deferred incident and issuance. After restart or evidence loss, keep the recovery push. Always dismiss the matching panel incident. Silence also needs Home Assistant's structured cannot-connect cause and that coordinator active in every scan since before the outage; any other cause, a failure after a recovery, a removed or disabled entry, or a restart, over 90 s without a scan, a slow Home Assistant answer or a scan by another version (rollback) alerts the phone. Order the outage and the failure by the outage mark and by the count of 10 s cycles, never by the clock: it can go back while an answer is pending. The timer that starts the scan cannot change, so its answer decides the notices and a second read-only request, which carries the mark and the count, only follows the coordinator. A failure seen less than 30 s after the outage alerts the phone. Any state other than loaded, such as setup_in_progress, keeps a failure open: treating it as healthy silenced a failure older than the outage. Only the first notice can be silent, and it stays recorded as never sent to the phone, so an older version announces it by itself.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-lazy-manager-no-executor","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-26","evidence":[{"file":"homeassistant/custom_components/public_bindings/icloud.py","sha256":"ef8e20ec360ab626256f8c1d8b4de01877faeea5c1b64d308305f4876c7277fd"},{"file":"homeassistant/custom_components/public_bindings/__init__.py","sha256":"ed9e07df80584279bce152d60cdc05c5f3361212650353eb4022936a1ce5b4ea"},{"file":"homeassistant/tests/test_public_bindings_icloud.py","sha256":"53bb0c56e1fff70c28d791a6019fcdb54d72c1292bdc4c5b19477d2ba2124a2b"},{"file":"nodered/tools/functions/people-refresh-decide.js","sha256":"77920e3c77009495441a8cf3968a86dca05d5b82567e0066b174d11f668b0f35"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"cbe0e0f62092fd0c2315c97af5190ab55b85853cdb4a7c6593e5cc7a81426d4c"},{"file":"docs/PUBLIC_PRIVATE_BOUNDARY.md","sha256":"70ff8ee91cb244ce8e70f95d2f515f7477950ea35e8d0510348f290266fa17cc"},{"file":"nodered/tools/functions/global-flow-observer-error-alert.js","sha256":"95cbeeca67cd39e4300b6a9adc60af1e06498938736d0670bcf3cfd8b690d6e3"},{"file":"nodered/tools/functions/global-flow-observer-evaluate-expand.js","sha256":"7714f31a1faac8da21882743ed24fc66621d5fa404eb33a1f1e89acc1685c6a2"},{"file":"nodered/tools/functions/global-flow-observer-evaluate-clear.js","sha256":"975923da9cc0399368038b5247d802d80c8eadb7d57c7b3630a3b1870803ce19"},{"file":"nodered/tools/functions/people-lifecycle-normalize.js","sha256":"e89dcfd176609832a1586253812a85bae632f3bc9c81705a9ff1be9253e958ca"}]} -->
## iCloud refresh outside the event loop

Reading api.devices can perform HTTP before returning the manager. public_bindings must resolve this property and run refresh(True) together in the Home Assistant executor. Moving only the refresh method still blocks the loop. The adapter keeps failures explicit and preserves Node-RED selection and cadence policies. The regression runs the real adapter with a lazy property that rejects access in the event loop. HTTP interruption proven by ConnectionResetError (including RemoteDisconnected) in the exception chain becomes ICLOUD_TRANSPORT_INTERRUPTED, with the cause preserved. A valid session without the Find My web service (PyiCloudServiceNotActivatedException, matched by type in the chain) becomes ICLOUD_SERVICE_NOT_ACTIVATED, with no unexpected exception traceback. The adapter leaves transport retries to the Node-RED coordinator, which publishes refresh_transport_retry_pending within its visual limit. Only known iCloud nodes can defer the central alert with this code and contract. Exhaustion, absent contract, authentication and unknown failures remain alertable. Diagnostics stay recorded, and service acceptance leaves GPS freshness unchanged.

The canvas recover_session intent authorizes separate recovery after a typed rejection or missing client. Renew the stored session, reload the entry once and confirm service access. Calls for the same entry run one at a time under the lock, and the next call uses the reloaded entry. A call arriving during reload waits for it to finish. OTP blocks automation. The token stays in Home Assistant, and fallback login is disallowed outside the persisted budget.

The observer dismisses each persistent iCloud refresh alert without a push only when the provider’s explicit position and report times are fresh and newer than every failure at that profile’s node. Companion app positions and Home Assistant state changes do not establish recovery.

<!-- /memory-record -->

<!-- memory-record {"id":"historico-detalhado-falhas-node-red","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/functions/global-flow-observer-diagnostic-build.js","sha256":"7f98b5c56e2fc0c6806d7b169d11b78e656057f23c7ccabbb13ea07a2449e579"},{"file":"nodered/tools/test-failure-diagnostics.mjs","sha256":"809739055a8173c363c09eb6814c7e816b5498e397f439cee7500a5ee78a835d"}]} -->
## Detailed Node-RED failure history

The global observer records private per-occurrence diagnostics before notification gates, including repeated or suppressed errors. Domain alerts and confirmed status enter through dispatch. Message, stack, chained causes and explicit operational fields stay in JSONL outside Git, with credential patterns removed, truncation declared and retention set by error_retention_days. The push summary and deduplication state serve separate purposes from this history. Tests use an in-memory terminal. Writer failure goes only to the runtime log to avoid recursion. Details never received or dropped by earlier versions remain unavailable. Eva's private technical fault notice is withdrawn after one full retention with no repetition; that shows absence of repetition, not a confirmed fix. The queue checks the date of its own last notice, because the context may have lost the last error.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-status-nativo-home-assistant","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"nodered/tools/functions/global-flow-observer-status-recovery.js","sha256":"6e792b8f5a9399ddfc126939cb1471bb478d01ff835efc6ab31c74c7bd368663"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"cbe0e0f62092fd0c2315c97af5190ab55b85853cdb4a7c6593e5cc7a81426d4c"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/functions/global-flow-observer-policy-store.js","sha256":"b8ab97d882e1bba6dece5e7ae4b2a0e7fc24fb54ec8fc74b4933645c9e0fe1b6"},{"file":"nodered/tools/functions/global-flow-observer-status-failure.js","sha256":"57396ee52d1adfa24b7dcb27cc74a1199a5b17096860781ec44fa8d167e82320"},{"file":"nodered/tools/functions/vehicle-primary-refresh-error.js","sha256":"cdebc8860c10d477e1790acb8adabe00ba19840ce3d845ddccb9f85d3fae23cf"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"}]} -->
## Connection recovery through native status

The observer's own HA inventory source routes error and status to the central classifier. NoConnectionError from this source must stay out of internal-failure alerts. Recovery closes the shared incident. API errors without disconnection evidence remain alertable. Replay covers short and prolonged outages and dry-run delivery.

The Home Assistant integration emits the untranslated keys home-assistant.status.connected and home-assistant.status.running. The observer must recognize them as explicit recovery and close all sources of the shared connection. Ignoring them leaves expired incidents and reminders even after connectivity returns. Entity values, service success and connecting leave recovery unconfirmed. Replay covers short disconnection, recovery and absence of a reminder after six hours. Entity offline or unavailable states, even with timestamps and multiple sources, leave a shared outage unproven. Classification requires the explicit connection contract. Loading policy only removes legacy evidence from those states, preserving real incidents and MQTT. NoConnectionError, Connection lost and the websocket result envelope with code 3 and Connection lost from an HA node enter the same confirmation even before status. Timeouts from generated hub callers with a notification contract share connection grace. Ordinary links remain alertable. The vehicle handler leaves provider failure, automatic bypass and secondary node.error emission unaffected by HA disconnection. It releases only the in-flight call and preserves deadlines and evidence, with separate test state.

<!-- /memory-record -->

<!-- memory-record {"id":"diagnostico-do-guardiao-de-memoria","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-22","evidence":[{"file":"docs/HOST_MEMORY_GUARDIAN.md","sha256":"2ddfd40fe77652f561949c04d3f2a408d51949fa43d805e6d273739034afbdc5"},{"file":"nodered/tools/functions/host-memory-guardian-request-response-normalize.js","sha256":"200f887f0de213ddda0d845ee245561c117506943c7159e5d06bea8f9d8409de"},{"file":"nodered/tools/functions/host-memory-guardian-result-freshness.js","sha256":"a6295eb3229ffb6d0b5a9509a746966df401c67bb28beb2d4ba2797fde3a2d8a"},{"file":"nodered/tools/install-operational-alerts.mjs","sha256":"1ecca8ec60fac58d2f3e29302c63a66976f2abac587481033b0b35ffd3e58b93"},{"file":"nodered/tools/functions/operational-alert-lifecycle.js","sha256":"d5e613b7db68a5717b8593870e210493a1ce44043c349324f296d04bb6540eb2"},{"file":"nodered/tools/test-host-memory-guardian-flow.mjs","sha256":"24e69b5a74d38173e7bfe41e302098539fa56b6bde5708f1be31af2caec5c88e"},{"file":"nodered/tools/test-operational-alerts.mjs","sha256":"25dddc5d2ed794f83337bca73bc2cef25185a22d6ecac970853fe1e6b613248d"},{"file":"scripts/request-host-memory-guardian.sh","sha256":"27c5776eaab63db081ad941c991ea3616e8fee8e373f64a45351ca941727e8ec"},{"file":"scripts/host-memory-guardian-request.test.mjs","sha256":"86bf35226ba934f834f012b884040068cdec9ec1a8645321557d3a5a46429133"},{"file":"nodered/tools/install-host-memory-guardian-flow.mjs","sha256":"1952c552ba2dd237b6bba0c97bfff9f76e8a26744a0917b34d838f7c97f795cb"},{"file":"nodered/tools/functions/sd-card-alert-evaluate.js","sha256":"1cf84e2b75feb0b9dc9665caf5cb684ae2954902940dab8202d1409be1694e1a"},{"file":"nodered/tools/test-sd-card-alert-flow.mjs","sha256":"0bb2789c2192717f92ac92202d59559b20914e6734e3dc1b467e3a11bda360ba"},{"file":"nodered/tools/functions/operational-alert-adapt.js","sha256":"e0c7c9f3a4d074bcbb0c31a136e973edff9419fb16c8b512a16fee3e4ccea086"}]} -->
## Memory guardian correlation and lifecycle

In production, the guardian evaluates only results whose request_id belongs to requests accepted or coalesced since the current Node-RED startup. It retains the eight most recent correlations in memory so it can still accept the previous cycle's final result. A result older than startup or without correlation waits without opening a false stale_result. Worker failure, partial cleanup and a result expired by more than 600 s use an explicit incident with deduplication and recovery, protecting the legacy persistent ID. A healthy, reclaimed or terminated result closes the failure. The first recovery after migration also removes any open legacy alert once, with no repeated dismiss in later cycles. The local diagnostic uses warning and represents domain conditions separately from node_error. For investigation, check status, reason, request_id and checked_at in the sanitized result, and keep operational records out of public memory.

The bridge response preserves the sanitized reason, exit code and interruption signal. A textual ACK with nonzero rc is ineligible for correlation. Empty output, interruption and invalid response are distinct. If the old adapter dropped rc, historical timeout remains unproven.

The request uses exec to replace the intermediate shell so signals reach the helper that owns the lock. HUP, INT and TERM exit nonzero and release the lock on exit, before acceptance. The interruption test exercises this boundary. Sanitized duration helps diagnosis and leaves the source of a historical signal unproven on its own.

The processor keeps a bounded history of terminal worker results. Container request phases are outside that history, so a later healthy result or orphan marker removal cannot explain an earlier SIGTERM.

The SIGTERM in execution_interrupted comes from the exec node's 15 s limit. Observed occurrences coincided with full host stalls (late procmon timer, journal gap) on an SD card without swap. Compare the time to the timer delay before attributing it to the guardian. The canvas treats up to two such SIGTERMs per hour (≥14 s elapsed) as transient warnings without alerting. The third in the hour alerts.

Separate notices (2026-12-05): a late result between 180 and 600 s remains silent. After that, the alert title is "Guardião de memória do host sem resultado" (host memory guardian has no result) and the body clarifies that this is no indication of memory shortage. Worker failure uses "Falha no guardião de memória do host" (host memory guardian failure). "Memória do servidor exige atenção" (server memory needs attention) is reserved for actual pressure. A system disk stall can initially appear as a missing result. The alerta_cartao_sd tab opens an incident when the reading after a gap of more than 180 s observed by the same runtime is slow. A Node-RED restart is excluded. The alert uses the disk reported by the guardian, with compatibility for older SD readings, and keeps the persistent ID raspberry_pi_cartao_sd_lento for deduplication and recovery. A reading with no identified disk and no assessable metrics reports the reason in flow status. Since 2026-12-10, the guardian binds its counter baseline to boot and media and reports the reason in storage_baseline (continuous, first_sample, media_changed, boot_changed, gap, counter_reset). The tab counts a stall only on the same disk with a continuous baseline, preventing silence before a disk change from being attributed to the new disk.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-direta-da-iluminacao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-22","evidence":[{"file":"nodered/tools/install-location-lifecycle-flow.mjs","sha256":"db66eece2b5fcc87998f810411dc3543da758743ac1288ed58a6e8fb8fb85354"},{"file":"nodered/tools/functions/people-lifecycle-recovery-build.js","sha256":"a417932e8402862031b3e763d68d99189e6e7886fd66e5935b12f7c721077a87"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/functions/security-light-arrival-facts.js","sha256":"3732a42c6a768b07bb15004789a4859e0a4eabfd0a7c78715578b22fad11cdca"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Direct lighting recovery and event ordering

The producer must emit lighting recovery for unknown/unavailable -> home only with a previously armed external cycle, current position and no late catch-up. It consumes arming at home and preserves the lighting-only route. The event carries a canonical snapshot with gate_distance_m, revalidated at both the arrival gate and the final boundary. A partial legacy event fills in distance only from cache for the same observation. New data without distance cannot inherit an old measurement because independent links can deliver the event before the cache. A newer cache and expired GPS still block. The JSONata gate uses $lookup to select the resident. Test the published expression and complete path to the dry-run terminal, including producer and consumer. Persisted engine communication failure applies at the final gate too, including with manually owned bypass. These regressions verify code failures. An individual residential incident requires its own evidence.

<!-- /memory-record -->

<!-- memory-record {"id":"ciclo-local-perdido-antes-do-contexto-no-startup","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"nodered/tools/functions/security-light-local-excursion.js","sha256":"485ed84ed5c6e541484b82aa4b73e344d10454f1721aef69dc1fe9d6354549e8"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/functions/people-lifecycle-facts.js","sha256":"6efd07ca976c0ce3bc1e043bf142b0e487eecc25e5e35bcd7ce82164821ae9f2"},{"file":"nodered/tools/functions/people-lifecycle-state-load.js","sha256":"56fbad9850c223014f2ba2a90e8446403449bad48f7c94a56a88d9401e4c2665"},{"file":"nodered/tools/functions/security-light-pending-validate.js","sha256":"478c2377775ba8af0dfcc0aad21ceb33833fe9b70dc4f8f57426473502611026"},{"file":"nodered/tools/functions/security-light-replay-build.js","sha256":"6a8cc5b23318e6467d5c0d1a58ccdb053b0900064564222a8b05a5be47f422c5"},{"file":"nodered/tools/test-security-light-return-recovery.mjs","sha256":"e51c4432d9b74216a621cb05f1d159e96f9308cd6a245607f5017c6369314afd"},{"file":"nodered/tools/functions/security-light-local-gps-evidence.js","sha256":"ee2c623ae48d7045ca2aab81a4533967e40baa1f6b77311fbbcbd5460e7d4915"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Local cycle recovery and matching a long arrival

Partial startup keeps persisted local trips open. ON/OFF proof is validated and retained until the canonical cycle with a current position is found again, within local_excursion_minutes. OFF during communication failure leaves a stop unproven. Preparing a candidate preserves it until the authorized final boundary sets consumed_at. An external zone or remaining home beyond primary_home_grace_minutes ends the trip and invalidates replays. For long external trips, a home snapshot can transfer arming to home_arrival_candidates without emitting arrival. Only the directional event for the same observation can recover it within arrival_recovery_minutes, including after restart. Pending replay reuses the engine gates and does not block a current local return by another resident when the pending resident's position is unavailable. Synthetic regression covers startup permutations, cancellation, isolation and returns after hours through the dry-run terminal. Ordering for a specific residential incident requires separate evidence.

A significant GPS round trip can also prove local return without sampling the stop: three distinct observations, peak >= movement_threshold_m, outbound and return radial progress >= local_return_progress_m and the sum of accuracies, duration >= external_cycle_confirm_seconds, ON before the peak and fresh current ON. Evidence is per resident and cycle, persisted and consumed only at the final gate. The alarm and external_cycle_confirmed remain unaffected. Manual GPS replay preserves production and ends at dry-run. See docs/ILUMINACAO_SEGURANCA_NODERED.md.

<!-- /memory-record -->

<!-- memory-record {"id":"relatos-periodicos-frescor-iluminacao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"d2c38ae6e77b84e7ff5441cdf7290659400d9893fdad472bb6a865543b147352"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Physical freshness with unchanged state

Security lighting physical freshness must accept live MQTT reports of unchanged state through the exterior_light.topics.security_state binding. Home Assistant change events alone miss periodic reports. Reject retained and stateless messages, preserving monotonic reconciliation and canonical expiration after reports stop. The adapter only reports observations, leaving arrivals and devices untouched.

<!-- /memory-record -->

<!-- memory-record {"id":"adiamento-silencioso-da-promocao-kia","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md","sha256":"25755dff9e94b1b416de17cb2491883f8e6741bd14650a120b26b9431c9e12c3"},{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"aefcf76f4567495a3d712b935765e12f7acf9e11c430ad0bdfc51da7898608f4"},{"file":"nodered/tools/test-daily-host-update-flow.mjs","sha256":"28c0e7eaf86483d8eb1df0f5343be20715072d5191ae8a5beb904fadef862608"},{"file":"scripts/kia-uvo-safe-update.mjs","sha256":"45c5292fadf399204475be09cc72a13ac91de6308db5997304f086f9a30546d7"},{"file":"scripts/kia-uvo-regression-gate.test.mjs","sha256":"91e97827be9f698976378ffff34190e85ea967a1cdbb520a6565c3b0f7704e6a"},{"file":"scripts/promote-kia-uvo-candidate.mjs","sha256":"74095649ec918cdff837ad68c340c2fb1a6cfcb5f6c57deb6fc3891c084a7dd3"},{"file":"scripts/promote-kia-uvo-candidate.test.mjs","sha256":"141cbcffbfd190025d447d5f1de8ba61bd5719deaebf8cc4f847dfd603a4ca6c"},{"file":"nodered/tools/functions/daily-kia-audit-result.js","sha256":"5d84cdcc810cd2caec98a83347d16e2ac820fc3a7bf908bc02bbae9df5d0b17a"},{"file":"scripts/kia-uvo-audit-failure.mjs","sha256":"c928b3add7fba39068589d07e55722b2a89af1b57045987c05e5df3474f455b6"},{"file":"scripts/kia-uvo-audit-lifecycle.test.mjs","sha256":"cb7601cabc8e171b7e2250098128732f1b0f7760dfcb0fe1a06de4a484af76fd"},{"file":"scripts/kia-uvo-audit-result.test.mjs","sha256":"536e962ddcefb6f089ff0b6b15d96de3361c2193e250b474b6dd0d1e22705f9a"},{"file":"scripts/promote-kia-uvo-uncertain-guard.test.mjs","sha256":"e107945970b93c0b0f44ea1d6df30c5f72d8ae72226c29617eb5710074537930"},{"file":"scripts/promote-kia-uvo-stage-evidence.test.mjs","sha256":"72a9dd1b16ffdd4cde1b23f2ebeac28f75392a4241c1f3cb0e98f750f2104855"},{"file":"scripts/integration-repository.mjs","sha256":"f21321d81a5d487aacf1f82ae54d467f06a19dbf80be26c0087671ab97370b31"},{"file":"scripts/integration_repository.py","sha256":"5d7317885f555341672ac62ab5c11c48d9870abaf67ccd2e042cfda507173f94"},{"file":"scripts/integration-repository.test.mjs","sha256":"a145d1145ecf3723fde6ac1660dc519acabd786153bd5c249cb682d7407fe9d3"},{"file":"scripts/integration_repository_test.py","sha256":"3759f6c9bfd57b1eecd673a54d439243273d18e3a687c32c35b248ccd8b20eab"},{"file":"scripts/prevention.test.mjs","sha256":"7e5a2d21f88c6239d29b4666c34209d087d304034698be002de4eb48594e723e"},{"file":"scripts/kia-uvo-preflight.mjs","sha256":"5cc48b50c03d9251298e2d9172f536616c51bb222e6989a35c4428af979b4feb"},{"file":"scripts/kia-uvo-codex-merge.mjs","sha256":"21eb567463df52fa74ae002ddeb7a568c84876c9f7fa622174f5f700247cc626"},{"file":"scripts/kia-uvo-codex-merge.test.mjs","sha256":"470a9b3d8092782b89cdd396a8a39b7ac5167fe0413b42ee7bf2cfb9d47ef25e"}]} -->
## Promotion postponement and automatic publication

Kia promotion postponed by a prerequisite is expected. The updates canvas consumer stays yellow with no node.error or push. Polling time alone cannot identify an incident. Actual failures are deduplicated by state and candidate version in persistent context. Transitions and new candidates allow another evaluation, with a separate dry-run path. Automatic publication requires a clean checkout and public validation. Memory evidence about another service should use the Dockerfile, tests and guide when those already support it, keeping incidental dependence on whole Compose digests out of the record. The generator preserves approved geometry and links and has an idempotence regression. Candidate preparation runs local consumption and refresh regressions in an isolated copy before installation without external effects. Failure aborts preparation. If runtime has been validated but the promotion commit is missing, resumption requires exact paths and candidate bytes, including staged content. Upstream deletions must remain absent, and symlinks are rejected. That resumption retains the protected changes gate and leaves the installed integration in place.

Audit failure is an operational worker result, distinct from a parser exception. Its reason is a closed category without private text or stack. It preserves IDs, avoids repeating consumed failure and retains six hours of silence. Closing the alert requires a conclusive later result with valid version and checked_at, later than the failure and no future timestamp. Audit compatibility or conflict leaves installation and vehicle health unproven. Synthetic tests reach the observer dry-run gate.

An applying, unreadable or unknown receipt blocks another application. A different candidate cannot overwrite runtime_applied, applied_pending_git or main_published. A failed receipt permits a different candidate when stage and effect positively establish runtime_not_attempted or there is temporary root attestation of the current baseline. Preserve the historical receipt and recheck files, authoritative registry and loader before application. This classification describes the current attempt and leaves rollback and health unproven. A missing stage stays unknown. Git resume validation failure preserves git_publication_failed.

The registry adapter prefers the native Marketplace. It falls back to HACS only when the native file is absent. An invalid schema, ambiguous identity or unconfirmed installation blocks the operation. The backup stores only the selected integration's record. Recovery requires stopped Home Assistant and uses a disposable environment from the same image without network or capabilities. It restores only that record and preserves later edits to other integrations. An unexpected version of its own record, a schema change or a concurrent write blocks restoration. Isolated tests verify these refusals, preservation and atomic writing. A residential rollback requires separate proof. A catalog match only proves local availability. Keep model refusal distinct from candidate patch, offline import and promotion failures. A revoked-login refusal lasts only while the bridge's login file is unchanged; a new sign-in admits the next attempt. Require the worker receipt and both rollback copies before installation.

A reviewed patch can pass through the worker with its exact hash and Git tree bound to the remote acknowledgement. Release uses a separate command and only reconciles an uncertain push against the exact remote ref. Before recording an application intent, the promotion preflight verifies offline dependency bytes and imports from the active Home Assistant image.

Before runtime changes, validate the public memory against the candidate files. A stale reference postpones installation while the current runtime remains verifiable. Promotion records the reviewed component revision, the Marketplace version and later passive scan, and confirms the exact remote main tip after publication.

<!-- /memory-record -->

<!-- memory-record {"id":"assimetria-off-vencido-no-lifecycle-da-iluminacao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/functions/security-light-arrival-facts.js","sha256":"3732a42c6a768b07bb15004789a4859e0a4eabfd0a7c78715578b22fad11cdca"},{"file":"nodered/tools/functions/security-light-off-decision.js","sha256":"3f3af38d313eada74564f9ea3ccf54eb4cd181e6b50876e8ee75080edf9068f6"},{"file":"nodered/tools/functions/security-light-turn-off-if-active.js","sha256":"ae156c85acaf0c1506b69d95ae9c96bc5dc993add8de44fbf4b382202570da67"},{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"d2c38ae6e77b84e7ff5441cdf7290659400d9893fdad472bb6a865543b147352"},{"file":"nodered/tools/functions/security-light-pending-validate.js","sha256":"478c2377775ba8af0dfcc0aad21ceb33833fe9b70dc4f8f57426473502611026"},{"file":"nodered/tools/functions/security-light-arrival-pending.js","sha256":"6de9f008782df947f1aa6226c772c68228f0e9d14baf9b484fbad869693a14cf"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"},{"file":"nodered/tools/functions/security-light-off-evidence.js","sha256":"bd7e1e37fd45f99195df98e1068368b0255b3cd8c11fa5ff43c0265465296ca2"},{"file":"nodered/tools/test-security-light-off-policy.mjs","sha256":"af57e4090ab10c95cead9b68bac94877280a5a52f2e22509d2cc1001458779ff"}]} -->
## Fresh engine evidence and shutdown grace

Old OFF cannot authorize activation or end a cycle that began after the observation. Shutdown requires the provider timestamp (telemetry_updated_at, with engine_updated_at only as fallback) later than on_since, within canonical freshness and without a communication fault. The first proof schedules off_grace_seconds (90 s). The final boundary revalidates cycle, deadline, proof and physical state. Duplicates leave the deadline fixed. ON or loss of evidence cancels the pending item. Restart reconstructs the deadline and the 15 min backstop remains independent. Logs distinguish blocking, scheduling, requesting and service acceptance. Physical state confirmation requires separate evidence. Lighting uses approach_radius_m (180 m) and canonical gate_distance_m, keeps near_home at 350 m for preparation and home at 100 m. Intent outside the access threshold persists per resident and survives competing approaches. A jump to home promotes existing intent only after a confirmed transition for the same person with a current observation newer than the original, preserving the original deadline. A standalone snapshot, expired GPS or expired intent cannot authorize promotion. Activation consumes all competing pending intents. Actual coordinates and incidents stay inside private runtime.
 The OFF gate is independent of vehicle.ready. Expired GPS and pending usage inference leave recent engine evidence valid. Validate engine_state_valid, communication and timestamp both at scheduling and at the final boundary. Regressions cover ready=false without allowing invalid evidence.

<!-- /memory-record -->

<!-- memory-record {"id":"geofence-interno-e-distancias-ausentes","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"homeassistant/packages/zonas_presenca.yaml","sha256":"3f89b86dc4f1f593aa71c6988e4974b760b39ac97533d01afb53709ec82c5ee3"},{"file":"nodered/tools/functions/people-location-classify-near-home.js","sha256":"468b0790ed4f33734fb953e6be51e52e239d84eb92aac061ee77bd16c1fa452f"},{"file":"nodered/tools/functions/people-lifecycle-normalize.js","sha256":"e89dcfd176609832a1586253812a85bae632f3bc9c81705a9ff1be9253e958ca"},{"file":"nodered/tools/functions/people-lifecycle-facts.js","sha256":"6efd07ca976c0ce3bc1e043bf142b0e487eecc25e5e35bcd7ce82164821ae9f2"},{"file":"nodered/tools/test-canonical-location-flow.mjs","sha256":"39ed742565cd32a6103b5bc371e06c853a9f277e643dd5cc18186d8607780f4c"}]} -->
## Inner geofence and unknown distance

The 300 m inner technical ring complements the 1,500 m outer ring on local trips. The gate ring (160 m, centered on the access) requests a reading within the 180 m floodlight limit. Raw zone name alone cannot authorize arrival. Source selection and the canonical cycle retain gates for current position, direction and external cycle. Tests traverse both residents through notification dry-run and reject departure and absent, imprecise or expired GPS. Number() converts canonical null distance to zero and can fabricate current_home. The normalizer preserves absent, empty and boolean values as unknown. Out-of-range coordinates (|lat|>90, |lon|>180) or (0,0) without a fix are also unknown. They generate no distance or GPS output. Zone reclassification, a source report or policy reload reusing location_observed_at provides context only. It cannot arm departure, arrival, external_since or local trips. Movement requires a strictly newer physical observation. The protection must also preserve the last state tied to a new physical observation as the directional reference. If a reclassification without a fresh timestamp advances only the state cache, the next physical observation already in the same zone loses the external -> near_home edge and return can end as external_cycle_not_confirmed. Regression must cover confirmed external cycle, reclassification to near_home without timestamp advance, a new near_home observation and completion in home. Synthetic replay verifies event handling. iOS geofence delivery still requires app synchronization after the zone reload and a physical crossing.

<!-- /memory-record -->

<!-- memory-record {"id":"acendimento-com-confirmacao-atual-do-motor","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/functions/vehicle-lifecycle-normalize.js","sha256":"fc96faaeb52581a649adce15fe9b47faefff3e78bedefc80430b817cd0c6fc4f"},{"file":"nodered/tools/functions/security-light-vehicle-gate.js","sha256":"d0709073765df86103f2313d907cbef547afa4b9f36a97efbefd9088c7ded433"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"},{"file":"nodered/tools/functions/people-lifecycle-arrival-build.js","sha256":"c6c92b4b01ab100e94f0d9d35c9616c34df3252587438d4522cdd91f298852c3"},{"file":"nodered/tools/functions/people-lifecycle-recovery-build.js","sha256":"a417932e8402862031b3e763d68d99189e6e7886fd66e5935b12f7c721077a87"}]} -->
## Activation with current engine evidence

Automatic activation requires current ON, confirmed use and healthy communication. Expired OFF and automatically owned bypass leave return by car unproven. Manual bypass stays limited to communication failure. The final boundary revalidates context to block OFF, loss of freshness or failure arising after the first gate. Engine freshness uses the provider timestamp when available, allowing recent confirmation of unchanged state and rejecting a recent receipt of old or future telemetry. Advance notice depends on actual location. If no intermediate update arrives, the notice preserves confirmed HOME semantics without an invented approach.

<!-- /memory-record -->

<!-- memory-record {"id":"aviso-de-retorno-com-raio-independente","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/functions/people-notification-facts.js","sha256":"e4a5740cef23efe0146e4824fb430ca6464b8386d0a4982034a828f4328eb414"},{"file":"nodered/tools/functions/people-notification-build.js","sha256":"6ed2a7c54641e59ec7f53d7fb10071fbbc8f69b0b464a69f985862bbcf707eb3"},{"file":"nodered/tools/functions/resident-notifications-state-read.js","sha256":"fe1285734887e174208d60ca9cefe2a7b72f2cc3560c8d23c64d39808efe75c2"},{"file":"nodered/tools/test-canonical-location-flow.mjs","sha256":"39ed742565cd32a6103b5bc371e06c853a9f277e643dd5cc18186d8607780f4c"},{"file":"nodered/tools/test-resident-approach-notifications.mjs","sha256":"1c11b9b05b4b1ad2bb09ba35cddcb94d7bfa56711215c49059e05ac9a6a26057"}]} -->
## Return notification before lighting

The notification uses notification_approach_radius_m (700 m from HOME), separate from near_home and the floodlight (180 m from the gate). It requires an armed external cycle, previous position outside and a new closer observation within the radius, even without a different zone name. HOME ends the cycle and a new departure creates another identity. The notification_only contract goes only to the notification consumer. The canonical 350 m fallback requires that the same cycle saw a position outside notification_approach_radius_m and shares notification_cycle_id, with persistent deduplication past the legacy event TTL. On a short trip, with the farthest point between near_home_radius_m and the notice radius, the notice requires coming back by notification_return_progress_m (150 m, owner decision of 2026-12-23). It can notify a person who only passes nearby or bends towards home on the way out. It is an extra with its own identity (:short suffix, owner decision of 2026-12-24) and its own delivery receipt, so it never consumes or suppresses the confirmed HOME, the long return or their retries. It goes out at most once per GPS cycle, which a position at HOME closes, and not when the same identity already had a notice, such as the local return. A new position that finds another radius mid-trip blocks it until the next one. The facts node reserves it with the state just read, because a later write could restore an older snapshot and reopen a closed trip. For the same reason, the build node marks only its own cycle in the current state. Confirmed HOME remains the fallback without an intermediate GPS position. A direct jump to HOME retains stay confirmation and generates only a confirmed arrival notice. Test and production use separate memory, and the test ends without dispatch. The 700 m HA ring encourages a callback. Actual GPS delivery and iOS presentation need separate evidence from replay. The engine-based local return path preserves observed ON/OFF/ON and depends on the stop appearing in telemetry. The GPS round-trip alternative is described in Local cycle recovery.

<!-- /memory-record -->

<!-- memory-record {"id":"replays-de-iluminacao-e-evidencia-do-motor-na-volta","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/functions/resident-notifications-state-read.js","sha256":"fe1285734887e174208d60ca9cefe2a7b72f2cc3560c8d23c64d39808efe75c2"},{"file":"nodered/tools/functions/resident-notifications-state-write.js","sha256":"474c38592130a326c38e76c7a4233fdf51283fa60eabc9411fe4bfa070ea1c66"},{"file":"nodered/tools/install-security-light-visual-policy.mjs","sha256":"d60cfaa94ac40387aecaa7b00b9cf0e2c3aa572202a751192e44858d1d4c471b"},{"file":"nodered/tools/functions/vehicle-primary-refresh-policy.js","sha256":"3cd79eb01b2164ae26af0f1d3c4179ebed01fa8d360843a4fbacd02282bb6cfb"},{"file":"nodered/tools/functions/arrival-context-home-refresh-due-read.js","sha256":"49a403d7f1a7ccc4af6f42da56a1b9bfbe720436302e66fe5d3ff5248d35c691"},{"file":"nodered/tools/functions/arrival-context-home-refresh-due-select.js","sha256":"efbcb8bb32bc241e268bba5427e6b3b9f28ad8fbae44a2305cf32345cbbf84f5"},{"file":"nodered/tools/test-resident-approach-notifications.mjs","sha256":"1c11b9b05b4b1ad2bb09ba35cddcb94d7bfa56711215c49059e05ac9a6a26057"},{"file":"nodered/tools/test-arrival-context-flow.mjs","sha256":"2079b7faabaf78e720f8d61358a7776e37803244c0e945c0472626903351a42d"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"},{"file":"nodered/tools/functions/resident-notifications-delivery-ack.js","sha256":"8ffa2bfb6655936f8f8572cf289ca150c40ff58271a8a0051bb2089cabc09345"},{"file":"nodered/tools/functions/resident-notifications-delivery-failure.js","sha256":"fddad64a4ecf9e389332b3ca177a1c11ecaae7fb8ae3559ddb06b8af427dd18e"},{"file":"nodered/tools/install-resident-notifications-flow.mjs","sha256":"e50a859f3c3ef35d4557aecf9f5def93dfa1b7d41ed949f94670c9f0b5f95231"}]} -->
## Replays, atomic reservation and return engine evidence

Lighting HOME and approach replays belong to the same arrival and must stay out of the notice consumer. Only local_return takes the dedicated path, with a stable trip identity. Receipt reads and reservations must be atomic. The final boundary consumes each token once to prevent concurrent confirmations or cloned messages. Old service callbacks preserve a new trip's reservation. HOME confirmation tolerates oscillation over up to 10 min while requiring 90 continuous seconds and current location. Legacy HOME after accepted HOME is deduplicated and new canonical trips remain eligible. For engine evidence during nearby stops, current resident distance within people_approach_radius_m maintains 1 min polling with OFF and 5 min with ON, even outside near_home. Both residents in HOME close the band, and provider blocking takes precedence. Extraordinary HOME confirmation can proceed without previous ON. Unknown OFF or OFF predating arrival requires a new query. Only a current engine or provider timestamp after arrival and without communication failure can skip the query. Aggregate updated_at alone leaves proof incomplete. Replay cannot fabricate the telemetry an additional query might have returned.

<!-- /memory-record -->

<!-- memory-record {"id":"supressao-de-alertas-dependentes-da-wan","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/functions/notification-hub-failure.js","sha256":"11ab35093fa4ea5a3d9fe2f3d9ed90c9d6be1bf28334480f10470fb4e3f221a2"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"cbe0e0f62092fd0c2315c97af5190ab55b85853cdb4a7c6593e5cc7a81426d4c"},{"file":"nodered/tools/test-notification-hubs.mjs","sha256":"92ad8dab3339ba50d2aabb0a8bf714bdf16c9c23112b6182f6d25cd3e4623dd5"}]} -->
## Suppression of WAN-dependent alerts

A confirmed internet outage is the canonical incident. Mobile delivery failures during offline or recovering remain diagnostic and are returned to the caller, with no second channel alert. The unknown and checking states leave an outage unconfirmed and delivery failure alertable. WAN-dependent Dulo nodes open an incident only with internet confirmed online. In other states the observer removes dependent evidence and keeps the underlying cause as the incident. Replays cover online, offline, recovering, checking and unknown without real effects.

<!-- /memory-record -->

<!-- memory-record {"id":"dismiss-rtx-repetido-sem-incidente","category":"PROJECT_CONVENTION","kind":"VERIFIED_FACT","last_verified":"2026-12-21","evidence":[{"file":"docs/NODERED_NOTIFICATION_HUBS.md","sha256":"c0e54d14357114b1b740bda111ee441c2548c8a0f9b3641107e7bbfe28b4f56f"},{"file":"nodered/tools/functions/local-ai-rtx-alert-build.js","sha256":"52ac23fd4eaffe458e5f7ff1bf65812ae2130a1112b87124928bbad486567844"},{"file":"nodered/tools/install-local-ai-rtx-recovery-flow.mjs","sha256":"516579f79151fe15ef5ae9084fcec0a9aec9da9efd3f86953cab898603f672f7"},{"file":"nodered/tools/test-local-ai-rtx-recovery-flow.mjs","sha256":"d5cfb1936512ff5bb2f1cbab83fd5d334aaa3d3d5ae0671e61e57a799d3828ee"}]} -->
## RTX unavailability alert lifecycle

The RTX unavailability alert records in persistent context when a production incident actually opened. Endpoint availability or expected computer shutdown ends responsibility, but sends persistent_notification.dismiss only for an open marker. The marker clears before the effect and later cycles stay silent. The closure message removes reset and rtx_alert_condition before the gate so clearing deduplication leaves recovery detection intact. TESTE uses separate state and never closes a production incident.

<!-- /memory-record -->

<!-- memory-record {"id":"desligamento-diario-silencioso-iluminacao-externa","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"73f773cafcc3c784a263ad03d6c2b4145b63764235ef3e2c2f3cc4d5a9fc593d"},{"file":"nodered/tools/install-external-lighting-visual-policy.mjs","sha256":"b32de028fec21b932cc7b71d9ad0bca67c17c7df1971882cf03ba4d7978059f0"},{"file":"nodered/tools/test-external-lighting-alarm-flow.mjs","sha256":"9ae850f2ccc39e3e8d4f4dc88c44070bd42fa7b6865a7d6bf68badb5f9967835"},{"file":"nodered/tools/functions/external-lighting-confirmation-message.js","sha256":"9843b430ab6a021a20cf5c4c1325c862cf86501d527f02ebb6862a559f088a90"},{"file":"nodered/tools/test-external-lighting-matching-state.mjs","sha256":"1690a1a205a0cc0fa834dce86857fc14be53d49c0a4aba1a909c4f79f0e52979"},{"file":"nodered/tools/functions/external-lighting-pending-observation.js","sha256":"5106b2295a891c897b657c14a011eff07d970047566670f7ac1e713225f2423d"},{"file":"nodered/tools/functions/external-lighting-command-allowed.js","sha256":"3232b097857f657d9eb26a7b8da9e764685d40df76c5c37c3ef1a54029689400"},{"file":"nodered/tools/test-external-lighting-confirmation-lifecycle.mjs","sha256":"141da4fdc21b3a3d17d8076d709905fa5e39805578f5ed8ac7885931c8fa567d"},{"file":"nodered/tools/functions/external-lighting-target-close.js","sha256":"6911225a268073a172bb1877855ab5aa73a1a0cc8c37b4e50d47c97bd58ef38b"},{"file":"nodered/tools/functions/external-lighting-target-evidence.js","sha256":"81f9a046c81c4ac9c0914f02a861aab6b38645657d9d2588c16fb3394b376863"},{"file":"nodered/tools/test-external-lighting-target-result.mjs","sha256":"d0e2f1ccc13ba567ec6dcf9867f5df8b2017d257ceeb3e3662edccd70474a4fc"},{"file":"nodered/tools/functions/zigbee-lighting-notice.js","sha256":"c35902f4cde49e15cdff7b6976d1150a1c165cceb6c851c35f7666230a46a733"},{"file":"nodered/tools/functions/external-lighting-service-start.js","sha256":"f06003879fa32c66943c1be99d7b8c88d08f211c51e17b08a21068732c889abb"},{"file":"nodered/tools/functions/external-lighting-target-verdict.js","sha256":"d63bc75b67ca0dea4e74a867bbf3c69145c4ff59390cc75d481dd43bee8927ea"}]} -->
## Silent daily shutdown of outdoor lighting

The iluminacao_externa tab sends OFF on an actual transition of sun.sun to above_horizon, with outputInitially false to prevent daytime startup or redeploy from mimicking a new dawn. The command traverses canonical Zigbee availability, distribution and confirmation. Dawn success stays silent. An Alexa request, on or off, speaks the per-lamp result; editor buttons stay silent. Zigbee failure or a light still on remains alertable. Manual replay TESTE 5 goes through the same pipeline to dry-run, with no MQTT, Alexa or notifications.

Reported states that already match the target but predate the command prove neither failure nor fresh acceptance. Confirmation remains unconfirmed without a spurious failure or recovery notice. Divergent or unavailable targets remain diagnosable without retry. Only a valid later observation confirms the command. Tests keep synthetic scenarios separate from pending production operations.

A mismatch alert requires valid on/off state after the command and opposite to the target. Unknown, unavailable, missing or old readings stay unconfirmed without opening an incident or producing a failure notice. Overall Zigbee2MQTT state leaves individual state unproven. Resumption of readings leaves legacy unavailability alerts unchanged. An actual mismatch incident remains open through an inconclusive interval without repeating the same notice. Recovery requires a confirmed new command. A later manual change is outside that recovery contract.

Expectation belongs to the exact operation and has a finite configurable canvas window, with a reading strictly after dispatch. Success, valid mismatch or expiration closes it. A stale callback cannot affect a replacement operation. State events leave intents and old commands unchanged. The volatile epoch invalidates persisted pending operations after restart. A manual change outside the current expectation leaves the earlier command result unchanged. Source, generators and dry-run replay share this contract. Persisted expectation records trigger (sunset, sunrise or manual from msg.source, unrecorded for other origins and test for a test), allowing Eva to distinguish dawn from manual action without inferring it from time of day. Because confirmation clears the expectation on completion, the command also writes external_last_operation_v1 as a durable record for audit and per-target closure. The flow closes one result per lamp per operation (external_operation_result_v1) from Zigbee2MQTT reports and set failures recorded by the bridge within the current operation window. Closure occurs when every target responds, at the deadline or on the first startup after restart. An operation predating the durable record closes through its pending expectation. Closure clears the expectation to prevent indefinite confirmation wait. Count one confirmed radio failure or missed deadline per scheduled slot and device only with healthy observation. One daily slot allows three notices and two allow four. The last notice replaces ordinary alerts until fresh Zigbee contact. Route and availability monitors keep evidence and suppress only that episode. Contact clears the outage. The next natural command checks light state.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-de-monitores-apos-reinicio","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/NODERED_NOTIFICATION_HUBS.md","sha256":"c0e54d14357114b1b740bda111ee441c2548c8a0f9b3641107e7bbfe28b4f56f"},{"file":"docs/ZIGBEE_HEALTH_NOTIFICATIONS.md","sha256":"1996b6a5be25d7bf615465409426ea627f09eab2502b7e577ee7923c2fda9406"},{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"73f773cafcc3c784a263ad03d6c2b4145b63764235ef3e2c2f3cc4d5a9fc593d"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"cbe0e0f62092fd0c2315c97af5190ab55b85853cdb4a7c6593e5cc7a81426d4c"},{"file":"nodered/tools/startup-replay-harness.mjs","sha256":"27228c695f0271d60d4aaf3718850c8a2b1a1e30eaf93468374fcfb4e2c8f8f5"},{"file":"scripts/raspberry-mcp/collector-cadence/60-sampling.conf","sha256":"d372c64c478e57105968ac2480cde56364f1d0a6399f801f65186e62385c6997"},{"file":"scripts/raspberry-mcp/collector-cadence/README.md","sha256":"90eed7f34722235a70f71e4271bea950aa497758d6901f27ad77f732bc6831a1"},{"file":"scripts/raspberry-mcp/basic-snapshot-cadence.acceptance.json","sha256":"92e2c65ea496f14093d1c1aa004e04c1cc7c6dfe8d9666ab6058d5a90dd740d1"}]} -->
## Monitor recovery after restart

Zigbee recovery functions copy only JSON state without relying on global structuredClone. The Function sandbox exposes only a subset of Node.js globals. Startup replays must exercise that boundary. Remote access requires a fresh report received by the runtime and counts each checked_at once. Lighting recovery uses a future local next_setting date as sunset evidence and never infers it from last_changed. In the mobile hub, only the explicit public_bindings.call service-missing response permits a bounded retry because it proves no execution. Ambiguous failures stay under normal handling. Observer error admission rereads state to deduplicate interleaved messages.

In systemd timers, an empty assignment to a trigger directive clears the full preceding list, including the boot trigger. Cadence overrides must restore the initial trigger after reset. Relative recurrence without earlier activation may stay elapsed with an infinite next trigger. Stopping only the timer before the change avoids two initial triggers from reload and activation. TimersMonotonic may repeat the property. Preserve every value and verify separate natural publications via MCP, without fabricating a snapshot or restarting the host. A separate backup and log source keeps its own failure cause independently of the base snapshot.

<!-- /memory-record -->

<!-- memory-record {"id":"imagem-canonica-do-auxiliar-de-seguranca","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-13","evidence":[{"file":"scripts/setup-node-red-security.mjs","sha256":"d775dc5f483addbe6483d17d31e48e575b9cd52c7e256d665d115874d8beb665"},{"file":"scripts/storage-maintenance.test.mjs","sha256":"4f045cc94ac9285ebb7d8acf8a24387c2c0739827b029fd66da44042505448da"}]} -->
## Canonical Node-RED security helper image

The security helper resolves the Node-RED image directly from the canonical Compose service and requires the expected repository and SHA-256 digest. Keep the digest defined in one place so an automatic Compose update cannot leave the helper stale and block backup validation. Regression covers the current digest, another digest, absence, duplicates and unpinned references. The contract can be validated directly without executing the helper or changing credentials.

<!-- /memory-record -->

<!-- memory-record {"id":"input-button-restauracao-sem-intencao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/install-input-button-restoration-guards.mjs","sha256":"6d6ebe60ef8b512d3935dbb85b528e8eded2b4a828ffc77a721b44312dfa486d"},{"file":"nodered/tools/test-input-button-restoration.mjs","sha256":"282c1fc9ca7fd7a8cd3660c94d35c45ee67c33d69ec0917bc7cd9481d91f69b1"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"0d3d77222df1cf3a8c8813d5fb91d59474d7ca1287bd2c5095b3cd2ceedb76f4"}]} -->
## input_button restoration leaves intent unchanged

The input_button server-state-changed triggers must ignore null old_state and initial emission. Entity creation or restoration after restart can republish an old timestamp, which must leave effects unauthorized. Keep ignorePrevStateUnknown=false so the first real click from an existing helper in unknown can proceed. The install-input-button-restoration-guards generator preserves geometry. The test-input-button-restoration test uses the native controller and covers restoration, first click, duplicate, unrelated entity and disconnection without real services.

<!-- /memory-record -->

<!-- memory-record {"id":"observacao-host-fatos-e-incidentes","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-23","evidence":[{"file":"nodered/tools/HOST_OBSERVER.md","sha256":"1fbf1be8b7caa27a849626469be05265e5b09a9b02850a489961a847596060bf"},{"file":"nodered/tools/install-host-observer-flow.mjs","sha256":"be52929715b8ffdbd4adc9ef554855b0491017594401bc6d87c2f08cb3be0421"},{"file":"nodered/tools/test-host-observer.mjs","sha256":"004ecb3bd3de612a57b244563d53b077067087a52b7d04a3640a7b47250b2290"},{"file":"nodered/tools/host-observation-timing.mjs","sha256":"7af7a95b9ac119422424201204405afe5b8de278cee463a76ea078ae4ae8b8ae"},{"file":"nodered/tools/test-passive-host-reasons.mjs","sha256":"984a6cc95c3331f11a6de6369676f9f28df2d0f086ea70d44dabc74198a6ecf0"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/health_summary.py","sha256":"470c130bc22300edb7412e98c6db71d12dd888ff19f82a25a7c39d12d1bb4930"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/test_passive_timing.py","sha256":"1cdd40399050d7d64b41a266cba69e25551db986c44d415833b722e9c42fdfb4"},{"file":"nodered/tools/functions/host-observer-lifecycle.js","sha256":"d1264d5f48bd63b86afe9b47edbf4539fd7b86d07e0718d2dbf6869d1a197894"},{"file":"scripts/host-observation/README.md","sha256":"7b5ecacd6ed5a5717c74ddc5ec21e9244e698d277175bc269d3c7dfbe48b579a"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/test_health_summary.py","sha256":"2f77b503c64610480ecb250b2a2650e74403a467c5a24134f36aa92e048e192b"}]} -->
## Host observation and incident evidence

The passive producer supplies sanitized facts. Validity, thresholds, confirmation, deduplication and recovery policies belong to the observacao_host canvas. A gap in collection is an observation failure and leaves service failure unproven. Stops (die/destroy) require stop_confirm_ms (5 min) before confirmation because planned restart is routine. A crash loop (3 in 15 min) or unhealthy retains short event confirmation. Container start leaves readiness unproven and unknown preserves open incidents without inventing recovery. Baseline leaves historical events unresent. Reconnection without a new event cannot confirm an old transition. Tests use separate context through the global dry-run gate. The Switch operator for an absent value is null. isnull is unavailable in the verified runtime. Approximate replay must be backed up by official module validation and operational observation. Alert intent, channel delivery, assistant execution and total coverage require distinct evidence. By owner decision (2026-11-17), every canvas incident goes only to Eva, with no push or shadow HA copy (payload.shadow_fallback=false). The owner receives only escalation after the deadline.

Passive measurement counts known producer increments, including healthy facts, in persistent state separate from residential decisions. Unconfirmed clocks keep duration unknown. Epochs preserve prior counters and inconclusive interruptions. Bounded hourly anchors permit calculating a candidate window. Elapsed time or synthetic tests cannot establish 24-hour coverage. Sequence count cannot prove cycles the producer skipped. HA and MQTT sources, delivery and execution require their own evidence. For a compatible update, install the reader that accepts optional metadata before the producer that may publish null latency. Rollback uses the reverse order.

The invalid_reason_history history keeps closed counts and up to 16 invalid observations after recovery or restart. Migration preserves epoch and anchors and leaves old causes unattributed. covered_total allows resumption after an older producer adds counts. The difference remains unknown with no assumed cause. The projection validates totals and omits fields outside the contract. Corruption leaves history and 24-hour acceptance unverified.

Once notification intent is recorded, a transition through unknown preserves initial detection, source and notification time until recovery is observed. Only incidents still unnotified restart confirmation. Replays cover both paths to the shared dry-run terminal. This prevention preserves invalid historical timelines and retains MCP projection restrictions. An abrupt stop can lose the incident after its private notice was queued. While a role is healthy and has no incident, the canvas repeats an idempotent withdrawal to the durable queue; each request carries the moment of its evidence, and the queue closes only a notice that entered before it.

The lifecycle source retains inconsistent legacy native chronologies in legacy_history_v1 with the original intact and historical classification unknown. Quarantine requires a known role and schema. It produces no recovery or alert and leaves the same old cursor event out of new incidents. A later fault still goes through normal confirmation. An unexpected schema or future clock blocks migration. MCP projects history through closed fields in legacy_incident_observations and leaves operational health unknown. It rejects private or duplicate metadata and valid chronology incorrectly archived. Manual replay and restart tests verify the source contract. Residential deployment requires separate evidence.

Five technical observer families (process monitor, MCP collection, external heartbeat, bridge and host report reader) explicitly target Eva through the private outbox. The private audience must be declared separately from mobile_notification=false. In shadow, the previous HA source continues until replacement evidence is available. Moving to exclusive is a separate decision.

<!-- /memory-record -->

<!-- memory-record {"id":"firmware-automatico-na-versao-mais-recente","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-27","evidence":[{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"aefcf76f4567495a3d712b935765e12f7acf9e11c430ad0bdfc51da7898608f4"},{"file":"nodered/tools/install-operational-alerts.mjs","sha256":"1ecca8ec60fac58d2f3e29302c63a66976f2abac587481033b0b35ffd3e58b93"},{"file":"nodered/tools/test-firmware-auto-update.mjs","sha256":"183c0dace4a70b7dfb02ba8237472199a309dd7c7358f202f541e7e531c33dae"},{"file":"nodered/tools/test-operational-alerts.mjs","sha256":"25dddc5d2ed794f83337bca73bc2cef25185a22d6ecac970853fe1e6b613248d"},{"file":"docs/CONTAINERS.md","sha256":"86d8c8e6ec43799de879f394633fd63b23f85e7339537fd1c39387dec247ab9a"},{"file":"nodered/tools/install-coordinator-firmware-flow.mjs","sha256":"07c41b8307208c66c4bc9b190b0d0a6464d45640d1911f12829269c4af42931c"},{"file":"scripts/zigbee-firmware-maintenance.mjs","sha256":"b13c610f223d8cc48748bd68e988d56f82c7780f501cbce42a72f08d85b5c7af"},{"file":"scripts/zigbee-firmware-maintenance.test.mjs","sha256":"9e7bcd320544421689013ad2ebba7fc97dc1a775dc6308f96850c393c6b09402"},{"file":"docs/ZIGBEE_COORDINATOR_RECOVERY.md","sha256":"905ecafe9d47b194e92b17f9f2af9d1917cad9408497e4e4c645295c3d2284ce"},{"file":"scripts/zigbee-coordinator-recovery.mjs","sha256":"671d351091e18dd5fed428a14a451ea28df6991f911520d86604b436ae41f645"},{"file":"scripts/zigbee-coordinator-recovery.test.mjs","sha256":"8c5319640173c9883491abb6b771218847ebcb58f052a8031d7dfe43b39f259d"},{"file":"homeassistant/packages/zigbee_coordinator_firmware.yaml","sha256":"c0cec80df9eacae9b463c69fbc69959434a54a6c9dd0ba78e441f31855555b09"},{"file":"homeassistant/dashboards/sistema.yaml","sha256":"f3581d3fa1639958a3c117828a86550aa7096807c4cfd4034a08d9991643e329"},{"file":"scripts/raspberry-mcp/ha-states/policy.json","sha256":"ed9c7af71d04990dbb2c9cbe6026bf26ad786d352c8d7056862863c528419be2"},{"file":"docs/SLZB_COORDINATOR.md","sha256":"b9a515625f4fb2d3446484df8b46237ad8d4b9602a6f69cf5d8b5ee808c11721"}]} -->
## Automatic installation of the latest firmware

The atualizacoes_diarias canvas keeps device_firmware_auto=true. The update.* inventory sends ordinary firmware to common gates for recent candidate, available version different from installed and no installation in progress. Deduplication separates entity and version and production and TESTE namespaces. For ordinary devices, update.install receives only the entity. The Home Assistant integration selects the latest version from its configured channel without pinning a former target. The automatic decision closes any previous approval request and leaves installation completion unconfirmed. Actual failures still go to the central observer. Versioned integrations retain their dedicated path and cannot receive generic install solely because firmware appears in the name. The manual test traverses policy, inventory, normalization and gates to dry-run without acting on equipment.

SMLIGHT coordinators have their own path in the same daily window. The HA inventory identifies the target and the read-only producer queries the release channel through the installed SDK. The visual decision requires a newer stable version without downgrades, even if HA shows a beta or ignored version. The worker serializes maintenance, validates communication and backup, stops only Zigbee2MQTT, requests firmware, restores radio memory and requires a real response before confirming success. Persisted intent and an uncertain response prohibit a repeated write. Failures go to the observer and recovery closes the notice. The SDK writes firmware independently of HA, so an updated receipt requests homeassistant.update_entity once per request. SLZB stays on the Release channel, which HA also uses to offer updates. The SLZB dashboard requires login. The SDK uses the credential stored by the HA SMLIGHT integration for that host and fails closed without it. The .docker-auto-update.lock marker counts as maintenance only with a live PID and age under 6 h. An empty or old file leaves recovery eligible. Synthetic tests reach the same final gate without household effects.

On-demand request (2026-12-05): the owner authorized Eva to request coordinator updates outside the window through input_button.zigbee_coordenador_atualizar_firmware. The daily_update_coordinator_request_group accepts only a press at most 120 s old, 10 min between requests, and triggers the same inventory. coordinator_manual_authorization_v1 lasts 40 min and is consumed once per entity. All gates above still apply. The button exists in HA only after reloading input buttons or restarting HA. Eva's token cannot reload YAML.

The reviewed radio restore image is pinned by immutable ID and local tag separately from the application. Updating Zigbee2MQTT leaves that helper's library intact. A missing image blocks the change before editing Compose or recreating services. Firmware checks the helper before stopping the radio.

In the Sistema dashboard's Rede e backups detail, link Zigbee firmware to the radio identified in the Home Assistant registry, because the legacy entity name also appears on the same coordinator's Z-Wave radio. The firmware row displays installed version read-only. Coordinator backup remains separate evidence from update state.

After a Node-RED restart, the automatic inventory can install eligible firmware. A scheduled backup that pauses and resumes Node-RED can therefore reach this policy. Manual Codex CLI updates and npm audits do not use the nightly Git and copy receipt gates.

<!-- /memory-record -->

<!-- memory-record {"id":"tailscale-etapa-propria-com-hold","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":"scripts/tailscale-upgrade-root.py","sha256":"af9d58158d0ad9571d369964116ce406f7930308610ede5d555c5340bb507ca0"},{"file":"docs/VPN_HEALTH_NOTIFICATIONS.md","sha256":"1529a2dd9819ac7edd754917c22b79478defc83a97ee911ba7012f727e27c08f"}]} -->
## Tailscale has its own stage and stays on hold

The `tailscale` package deliberately stays in `apt-mark hold`, so the DietPi stage cannot change it. Only the `tailscale` stage of the atualizacoes_diarias canvas updates it through the root helper `smart-home-tailscale-upgrade`. The helper installs only a newer candidate version and requires the daemon `Running` on the new version with the same serve/funnel configuration. It reinstalls the previous version if any condition fails. Preserve the apt hold so upgrades continue to include remote access verification.

<!-- /memory-record -->

<!-- memory-record {"id":"zerotier-vpn-reserva-isolada","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":"scripts/zerotier/zerotier-one.service","sha256":"382d0a102306662ef515f5365bee549ac95633170aecc7df944b4c6bd95b40d2"},{"file":"scripts/zerotier/firewall.nft","sha256":"f0ca69a48c12e73b5b52f0a4013c3ceda52aec78200d5350ffd0bba967b3355b"},{"file":"docs/VPN_HEALTH_NOTIFICATIONS.md","sha256":"1529a2dd9819ac7edd754917c22b79478defc83a97ee911ba7012f727e27c08f"}]} -->
## ZeroTier is the isolated backup VPN

ZeroTier runs beside Tailscale with its own systemd unit in place of the packaged one, which runs as root. It has a dedicated user, network capabilities only, and does not start without the nftables table that lets TCP 22 and 8123 through. The daemon rewrites the file that limits controller routes to "any", so the unit restores it before every start. The network range and ID stay out of Git. After reinstalling or upgrading the package, confirm that the unit in use is still the one in /etc/systemd/system.

<!-- /memory-record -->

<!-- memory-record {"id":"storage-severidade-exclusiva-lembrete-diario","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"nodered/tools/install-storage-visual-policy.mjs","sha256":"33f9418ebb90c62261d4bc1c573389054a11c52a5623f1e927d1d4d12bc43cf0"},{"file":"nodered/tools/functions/storage-policy-load.js","sha256":"8af471bb822934257672ff8dfec4fe8c96364498b5fb428ccdb6e16e4a772e4a"},{"file":"nodered/tools/test-storage-health-flow.mjs","sha256":"6f039e2a5b92141364e15756d505da8723a4f1858921fd441121faed225e8261"}]} -->
## Storage exclusive severity and daily reminders

Cumulative percentage ranges require a switch with checkall=false from highest to lowest. Emitting high and warning for the same reading can reopen escalation and repeat alerts despite cooldown. Capacity and trend share the last acceptance and a 24-hour minimum interval, preserving immediate escalation and recovery. Migrate old policy while preserving state and timestamps. Regression must check the real switch and run JSONata expressions. A JavaScript model of the flow with exclusive ternaries misses runtime fan-out misconfiguration.

Since 2026-12-10, trend, coverage and categories use only samples from the current system disk (`storage_health_disk_v1` record). The slow-disk notice resets counts when the disk changes and treats partial reads as inconclusive. Disk replacement must never appear as capacity usage growth or decline.

<!-- /memory-record -->

<!-- memory-record {"id":"janela-de-manutencao-no-observador","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-27","evidence":[{"file":"nodered/tools/functions/global-flow-observer-maintenance-gate.js","sha256":"110ba7071504807fe9931c86567387c6382edc3c4f607e09142926948e3df5b8"},{"file":"nodered/tools/functions/global-flow-observer-maintenance-classify.js","sha256":"cfb7f468e2c0184459a51a953ad49db2b23a8eaa79d81a44b815de3b26c078a1"},{"file":"nodered/tools/test-maintenance-window-observer.mjs","sha256":"6527946d1df2f1e646b6ad3482053fd9830a82a1138960f2ed7488a41931d898"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/functions/global-flow-observer-maintenance-release.js","sha256":"3e664aaac33d2a7abe3ebceedc97f98c2032891348e19dc93edd378b736889ca"}]} -->
## Night maintenance is observer context

The daily maintenance lock already serializes heavy host stages. SD card I/O contention happens with periodic host collectors, so rescheduling stages cannot prevent false alerts. The global observer reads only requested/processing markers and the result line of heavy stages and treats the active window as context. Lifecycle alerts preserve immediate history and persistent notifications. Push waits for the end of the window and recovery cancels it. A transient node error without producer diagnosis skips push and leaves deduplication available for recurrence after the window. A stage failure with verified healthy core services is nonurgent. The producer marks push_timing=morning and sends the persistent notification immediately. During quiet hours, push waits for the configured morning time and sends once. Degraded, unconfirmed or absent readiness continues to send immediately. Other producer diagnostics, nontransient errors and other types also remain immediate. Unreadable or expired facts or a window beyond maximum duration allow pushes. A bridge ended by a signal is classified as interrupted.

<!-- /memory-record -->

<!-- memory-record {"id":"layout-casa-vitoria-obrigatorio","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-12-27","evidence":[{"file":".codex/instructions/dashboards.md","sha256":"04617f708cd71af41b61474bbaada03a760452bd1af815a4d5150232ddad0ca9"},{"file":"docs/DASHBOARDS.md","sha256":"b1eebef7400f1293b4b3566d7e9a4fe69a88aa84ce4e86d199d4c853c7787e0f"}]} -->
## Mandatory dashboard layout

On 2026-12-27 the owner made the "Casa Vitória" layout mandatory for every dashboard. The rules are in `.codex/instructions/dashboards.md` and, as installed, in `docs/DASHBOARDS.en.md`.

Cause: the energy meter readings were placed on the Network and backups tab of System although the request was for the Energy page, and they broke the layout of that tab. They were removed the same day. The native `/energy` page is generated by Home Assistant: it takes only energy and power sources, with no cards, commands, voltage or current, and another dashboard cannot replace its address. In that case, agree on the destination before creating anything.

The meter now has its own page for every user, `/house-energy` and its Portuguese copy `/house-energy-pt`, with an Energy tab and a History tab. The native Energy sidebar item and `/energy` addresses open it through a small frontend module, because the owner wanted the page at the address and position already in use. Dashboard addresses are always in English. The owner requires history, MCP reading, documentation and memory for everything that is added. The MCP reads the meter and its history. By the owner's decision it refuses only the main switch, which cuts the power of the house; limits and resets stay available, and the timer was never callable because the `time` domain is not registered. A limit that is too tight can still cut the power. A new switch entity is controllable by the MCP by default, so review each new actuator before it goes live.

<!-- /memory-record -->

<!-- memory-record {"id":"indicadores-tecnicos-do-painel-sistema","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-12-27","evidence":[{"file":"docs/DASHBOARDS.md","sha256":"b1eebef7400f1293b4b3566d7e9a4fe69a88aa84ce4e86d199d4c853c7787e0f"},{"file":"docs/RASPBERRY_PI_SYSTEM_HEALTH.md","sha256":"310524dc930e8f53239142e6219dc1ca57f1211978a910b3fda81ffab4da62d5"},{"file":"docs/ZIGBEE_HEALTH_NOTIFICATIONS.md","sha256":"1996b6a5be25d7bf615465409426ea627f09eab2502b7e577ee7923c2fda9406"},{"file":"homeassistant/dashboards/sistema.yaml","sha256":"f3581d3fa1639958a3c117828a86550aa7096807c4cfd4034a08d9991643e329"},{"file":"homeassistant/packages/external_ip.yaml","sha256":"3b3157b74b2cb274e0229db6c3c8ee2b518742cec87fdb033c1e05c62a167086"},{"file":"homeassistant/packages/nodered_flow_health.yaml","sha256":"d337c3a45968d7f8ffb1df7647add336f7057ce7123595b11d00b850b364d32b"},{"file":"homeassistant/packages/raspberry_pi_system_health.yaml","sha256":"a39f71f31546130381b250c30d70ffd4bbe8f083085d7e0d395663767bde56e3"},{"file":"homeassistant/tests/test_native_automation_boundary.py","sha256":"cc938278c77c2e1e8aa6342c6e101500213d02c87364923410ff68bc1b8210a3"},{"file":"homeassistant/tools/raspberry_pi_health.py","sha256":"12cb6167a50d45de9866b89b6bc90a60111cbdccddd29e98f997a60b27166773"},{"file":"scripts/host-throttling/collect.py","sha256":"c6a7673486dff166ded7863da0fa4d280dbafda7a322b458171c76c7aaf87a8d"},{"file":"scripts/host-throttling/raspberry-throttling-collect.service","sha256":"9c2d1b47909d06ce7d32df413900a27ac15e5ff351c285abe5a6f8b73d857074"},{"file":"scripts/raspberry-mcp/ha-states/policy.json","sha256":"ed9c7af71d04990dbb2c9cbe6026bf26ad786d352c8d7056862863c528419be2"}]} -->
## Technical indicators on the Sistema dashboard

In Saúde, show the current state of server, connectivity, Node-RED, backups, alarm, MCP and Bitwarden once, in order of importance: pending items, server, services, backups, the four host and PC commands with confirmation, then Codex and RTX. Each measure appears once in each relevant place, with current value in the overview and history on the detail tab. Servidor starts with routines and holds histories and measurements. Rede e backups retains times, local and external IP, restore evidence and connector service units. Baterias has its own tab. Phones remain in the native Manutenção dashboard because the repository is public. Node-RED is green from the runtime binary_sensor (running) and red from the read-only incident written by the watchdog. An off problem sensor appears grey even with color configured. The Tuya summary shows only the count in Serviços. Device name and timestamps stay in Rede e backups.

Show past events as relative time, future schedules with date and time, duration as a total and time since state change from last_changed. A routine or backup run time comes from the run's own timestamp. HA reload resets last_changed. Color represents the outcome of the last attempt. The Node-RED automatic plan (emergency air conditioning) appears as externally observed status from the HA package, with rule in effect, last peak and last activation. Its limits live in a macro that the Node-RED test compares with the policy. A producer timestamp published as null is hidden by a server-evaluated not condition for state null because the frontend renders null as date zero.

Swap occupancy measures capacity. The alert uses continuously low available RAM and corroborating PSI in a valid window within the same boot, with low RAM confirmed in a fresh window. Missing PSI or samples preserve uncertainty. The guardian and retention remove eligible temporary files or sessions, letting the kernel reclaim released pages. MCP exposes local transport units and Bitwarden session state separately. A functional test requires a read through the corresponding client.

Use the compact header, native Home badges and single-layer cards for Saúde. Put pending items before service and backup sections so they appear on the first phone screen. Show a previous backup or restore result with the validity published by its source.

Use the firmware sample timestamp to assess whether current throttling flags are fresh. When the producer does not supply a sample timestamp, leave the current reading indeterminate. Home Assistant can keep the same projected value across polls. CPU temperature has its own clock, and sticky firmware bits describe history.

The published rule needs its scoped activation before the live collector and Home Assistant projections can be evaluated together.

Firmware notifications use the trigger snapshot. A loaded legacy critical sensor may omit the cause. In that case use only the active bits of the same valid sample. The two notification automations can be reloaded individually by ID. Missing or stale readings cannot confirm recovery.

The Zigbee view uses scanned_at from the coverage map. Only show the signal age when the device value agrees with that map. A retained report can repeat an old measurement. A measurement gap alone cannot establish a device outage.

<!-- /memory-record -->

<!-- memory-record {"id":"catalogos-bilingues-dos-produtores-de-notificacao","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/NOTIFICACOES_PADRAO.md","sha256":"631b3c235b9d947b4ca01b62ee8e9edc234d4f965974de802475bbfea8c4da8d"},{"file":"nodered/tools/test-notification-format.mjs","sha256":"c2f3d7338e503b316792092e6c1f1148eca5855bdcc345c0e625975385d30fe1"}]} -->
## Bilingual notification producer catalogs

Producers compose pt-BR and English titles and messages in visual presentation steps that receive facts from decision steps. Hubs receive pt-BR as primary text, severity and translations.en and choose the version by recipient role. Operational catch diagnostics can use copy_kind and copy_facts for the observer's visual catalog. The native Home Assistant macro is generated from the same map, works without Node-RED and keeps the watchdog independent. Silent commands, notification removals and voice hub announcements fall outside this text contract. History records translation_missing whenever fallback is required.

<!-- /memory-record -->

<!-- memory-record {"id":"avisos-de-resultado-da-climatizacao-remota","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-21","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"a53eb45fa1ac4deaadbe2a659d187befaaccefe78264801364269ba7d8452a61"},{"file":"nodered/tools/functions/vehicle-primary-remote-command-dispatch-guard.js","sha256":"9d13bc36dd25586870cc6eb302d18f002045715d079d611e589fc5642f98d0d1"},{"file":"nodered/tools/functions/vehicle-primary-remote-command-monitor.js","sha256":"e1d70cf465dc20a9a98413acb6658e35045fbeb6d3bf2a9ef845ff101e586fb1"},{"file":"nodered/tools/install-notification-hubs.mjs","sha256":"2b40289b7a8763235303b15e944909c39a97c722106ecd9968a391889852df53"},{"file":"nodered/tools/test-vehicle-primary-dashboard-controls.mjs","sha256":"195353d20f1467b5d6a9993a939ac4c0db87536f993527d8ebfd335b196474a2"}]} -->
## Remote climate result notifications

In the revised flow, `climate_on` and `climate_off` send the mobile result to both resident roles. Confirmation requires final state `accepted`, stage `confirmed` and a valid Bluelink response timestamp. Engine state has its own reading and timestamp. Failures preserve the reason and persistent dashboard notice. Confirmation goes only to mobile. Tests use the same path to the dry-run terminal with no delivery or physical command. Deployment and natural delivery require their own evidence.

<!-- /memory-record -->

<!-- memory-record {"id":"anuncios-da-alexa-e-evidencia-por-alvo","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"73f773cafcc3c784a263ad03d6c2b4145b63764235ef3e2c2f3cc4d5a9fc593d"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/test-external-lighting-target-result.mjs","sha256":"d0e2f1ccc13ba567ec6dcf9867f5df8b2017d257ceeb3e3662edccd70474a4fc"},{"file":"nodered/tools/test-notification-hubs.mjs","sha256":"92ad8dab3339ba50d2aabb0a8bf714bdf16c9c23112b6182f6d25cd3e4623dd5"}]} -->
## Alexa announcements and per-target evidence

The sunset voice notice comes from the closed per-target lighting result. It states which targets were confirmed and names the failed, opposite, or unconfirmed targets. The dawn operation and closure of a pre-restart operation do not speak. The Alexa hub checks the exact configured voice service and the matching speaker state when identifiable. Two consecutive observations of the same failure open one persistent incident for the owner. An inconclusive observation leaves an open incident in place and confirmed recovery dismisses it. Home Assistant notifications supply the existing MCP observation route. A service acceptance receipt cannot prove audio playback.

<!-- /memory-record -->

<!-- memory-record {"id":"observacao-limitada-de-temporarios-do-host","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":"docs/RASPBERRY_PI_SYSTEM_HEALTH.md","sha256":"310524dc930e8f53239142e6219dc1ca57f1211978a910b3fda81ffab4da62d5"},{"file":"scripts/storage-maintenance.sh","sha256":"e189a7574aa1e0e38d778eec16c88952b950feb162f03ba101ebab43eeaeec6d"},{"file":"scripts/raspberry-mcp/runtime-source/storage-maintenance/route.mjs","sha256":"a07e73e827199526fe037b957d803c1b244fdd51a4b766f1180cdd6991764244"},{"file":"scripts/raspberry-mcp/collection-budget.test.mjs","sha256":"2a60f664dbc1240b48a689c3ae771951919b5ed68424f810ad5bf3c20deca3ae"},{"file":"homeassistant/tools/raspberry_pi_health.py","sha256":"12cb6167a50d45de9866b89b6bc90a60111cbdccddd29e98f997a60b27166773"},{"file":"homeassistant/tests/test_storage_maintenance_metrics.py","sha256":"8284cc1165be997ad0f1d89abd430e6c17cd73adbc27d721d3ca14e4f52baf68"},{"file":"nodered/tools/install-storage-visual-policy.mjs","sha256":"33f9418ebb90c62261d4bc1c573389054a11c52a5623f1e927d1d4d12bc43cf0"},{"file":"nodered/tools/test-storage-health-flow.mjs","sha256":"6f039e2a5b92141364e15756d505da8723a4f1858921fd441121faed225e8261"}]} -->
## Bounded observation of host temporary files

Reuse the existing Storage Health report to measure allocated blocks in fixed temporary scopes on the system filesystem. Bound the scan by time, entry count, depth and candidate count. Skip symlinks, mounts and the checkout. Export aggregate bytes, coverage and the original sample time. Partial measurements are lower bounds. Suggest review only when at least 500 MiB persist in the same candidates between comparable samples at least 24 hours apart. The observation expires after seven hours.

Show the same observation on the Sistema dashboard and in the MCP storage read. On an existing critical Storage Health capacity alert, a confirmed review adds instructions to ask the MCP for targeted verification and approve any cleanup separately. Maintain the existing owner mobile and Home Assistant persistent delivery routes and cooldown. The observation grants no cleanup authorization.

<!-- /memory-record -->

<!-- memory-record {"id":"home-assistant-sidebar-title-override","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"homeassistant/configuration.yaml","sha256":"9c4777bf6e07bc37131a1b14bf98946ae205c1bc5417b324476b4c77e5df6d7e"},{"file":"docs/DASHBOARDS.en.md","sha256":"1ea2bbb17ea7e36247ae57fdc402f03298cfd46aaf492a8ea1ffb713ef40a078"}]} -->
## Home Assistant sidebar title override

YAML dashboard registration supplies the sidebar title at startup. An administrator can apply the matching live title through [the frontend panel API](https://github.com/home-assistant/core/blob/2026.12.2/homeassistant/components/frontend/__init__.py#L878-L915) with `frontend/update_panel`, supplying only `url_path` and `title`. The override persists and takes precedence over the registered name. Read back the effective title with `get_panels`. After the updated YAML has been loaded, sending `title: null` removes just the title override and restores the registered default.

<!-- /memory-record -->

<!-- memory-record {"id":"vehicle-lock-reminder-silent-stall","category":"ARCHITECTURE","kind":"PROJECT_DECISION","last_verified":"2026-12-16","evidence":[{"file":"nodered/tools/functions/vehicle-lock-reminder-watchdog.js","sha256":"572f604c66cc5e632fd797c4941439e3ce99342f47da995d772f87afd4c700bd"},{"file":"nodered/tools/functions/vehicle-lock-reminder-lifecycle.js","sha256":"1ec237581bcc9c46a71614194e1982c7728bd88db6626dfe8f7d8841b2b93068"},{"file":"nodered/tools/test-vehicle-lock-reminder-flow.mjs","sha256":"adf2406521db5ffd6294af66bf1503dc4ad2f30ba952a2e9be953e425d891633"}]} -->
## Detecting a silent vehicle lock reminder stall

Runtime availability and an empty MCP error index cannot prove that a scheduled decision ran. The global observer checks a separate schedule receipt and a passive cache probe through the reminder decision path. The probe must stop before changing the outstanding prompt or requesting a command. A reply proves flow responsiveness only. Bluelink freshness and mobile delivery require separate evidence.

<!-- /memory-record -->

<!-- memory-record {"id":"node-red-automation-boundary","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":".codex/instructions/node-red.md","sha256":"8b77251be84d5d0448a8a5db474d72b69862ee9afd2aa5d88b6e7ef59e81c26c"}]} -->
## Visible automation decisions across services and hosts

The project chose native Node-RED nodes and visible decisions for household, service and server automation. A separate program in any language would split the policy between the editor and the host. The exception record identifies the technical obstacle in the flow, caller, contract and limits of the minimal helper. The canonical rule is in `.codex/instructions/node-red.md` under “Canonical boundary of data and decisions”.

For a worker-to-flow migration, test the generated nodes with unmodified worker receipts. Include deferral, duplication and stale evidence. Preserve one active producer across every intermediate state and keep unapproved files outside live mounts.

Independent review takes place in separate agent threads. A technical opinion alone cannot satisfy protected admission. Verify the delegated identity and scope before starting the plan clock.

Keep independent review outside the flow and the author account. Check both role grants before preparing the plan. Preserve operation claims on interruption and require the matching durable receipt before resuming after a self-upgrade.

<!-- /memory-record -->

<!-- memory-record {"id":"cctv-live-dashboard-through-nvr","category":"ARCHITECTURE","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"docs/SEGURANCA_CAMERAS.en.md","sha256":"d95abc39b21175faa3aa030f39e94f1d0000f14a41cea31d50db2da126d26d49"},{"file":"homeassistant/dashboards/seguranca.yaml","sha256":"0631f09418dc96cd73ee9193433df6ef9e5621fe538b24432a9892781c632da9"},{"file":"homeassistant/tests/seguranca_dashboard.test.mjs","sha256":"be76644955d52640f58656275867452b16c94c616dc8ed3ea55e200817c6bb8d"},{"file":"nodered/tools/install-cctv-monitor-flow.mjs","sha256":"a687067904bacb75053bc085ffbe08420e30576d58cb92cec22274f062f9f411"}]} -->
## Live CCTV through the NVR and the built-in go2rtc

The security dashboard reads every camera from the NVR, never from the cameras, through Generic Camera entities and the go2rtc built into Home Assistant. It relays over WebRTC without transcoding and opens RTSP only while someone watches. The mosaic uses the H.264 sub stream (`camera.cftv_NN`). The single view uses the H.265 main stream (`camera.cftv_NN_hd`), which the browser decodes. The ONVIF integration was rejected because it keeps only H.264 profiles. The NVR account has live view and playback only, and its snapshot CGI refuses it, so the entities have no still URL. Storage-mode dashboards need a hyphen in `url_path`. They are published with `lovelace/config/save` from the YAML source, so do not register the same paths in `configuration.yaml` while the storage copies exist. Generic Camera entities never become unavailable when a channel drops, so the `monitoramento_cftv` Node-RED tab alerts from Home Assistant's native Ping (ICMP) entities `binary_sensor.cftv_nvr_online` and optional `binary_sensor.cftv_NN_online`, created by the owner so the address stays out of Git. Channels are judged only while the NVR is confirmed online, an `off` counts only while the internet monitor's live state proves the local network, and `unknown` never opens or closes an incident. The mosaic tabs follow the Casa and Sistema design: a sections view with heading cards and grids shown by `visibility` media queries; the single view and Recordings use `panel` with card proportions chosen by screen so the video fits without scrolling. Recordings play an hour from the NVR through `camera.cftv_reproducao`, a Generic Camera whose RTSP `cam/playback` address is a template over `input_select.cftv_reproducao_camera` and `input_datetime.cftv_reproducao_inicio`; an open stream keeps its time, so the player is recreated by camera-specific conditionals and the Watch toggle. The owner chose that administrators and one authorized resident see Recordings; `visible` only hides a tab, since HA has no per-entity permissions, and user ids stay out of Git. Channels are grouped by area: 01–03 street side, 04–08 inside the lot (08 Área Gourmet, added 2026-12-22); a new channel needs its tile, single view and Recordings option, which the one-list dashboard tests check. See `docs/SEGURANCA_CAMERAS.en.md`.

<!-- /memory-record -->

<!-- memory-record {"id":"slot-noturno-e-horario-do-recibo","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"nodered/tools/install-git-backup-flow.mjs","sha256":"1ebdf5ce38f36b9a927712dc1d2b3324bf447efe6aa7ec115ec9f271a3fdd8a7"},{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"aefcf76f4567495a3d712b935765e12f7acf9e11c430ad0bdfc51da7898608f4"},{"file":"nodered/tools/test-daily-host-update-flow.mjs","sha256":"28c0e7eaf86483d8eb1df0f5343be20715072d5191ae8a5beb904fadef862608"}]} -->
## Nightly slot and audit receipt time

An Inject timestamp can arrive after the scheduled millisecond. The Git gate checks the actual trigger within the scheduled minute, a fresh matching receipt and the end of the copy window. It forwards the canonical slot and reserves it once, for either successful Git or the permitted copy-only deferral. A legacy npm receipt can recover the count with unknown observation time. Its reread does not become a fresh observation or replace a dated manual inventory.

<!-- /memory-record -->

<!-- lang: pt-BR -->

# Automações e interface

## Chegada e iluminação de segurança

Zonas, rastreadores congelados, cooldowns e deduplicação formam um único
contrato de segurança. Antes de mudar esse comportamento, consulte
`docs/ILUMINACAO_SEGURANCA_NODERED.md` e
`docs/SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.md`.

- Saúde da fonte e frescor da posição são sinais diferentes. O binding propaga
  `source_reported_at` através dos aliases e mantém `location_observed_at`
  ligado à evidência de localização, incluindo o timestamp autêntico do iCloud;
  republicação e startup não podem fabricar observação GPS nem heartbeat novo
  do Mobile App. Consulte `public_bindings/location.py` para a validação.
- O refresh dos telefones distingue renovação preventiva por morador de sondas
  ligadas à saída/retorno, mas compartilha dedupe e limites entre os gatilhos.
  Não restaure polling geral ilimitado de 30/60 segundos com base em memória
  antiga. As fontes atuais são
  `nodered/tools/functions/people-refresh-decide.js` e
  `nodered/tools/functions/people-wake-ring-refresh-build.js`.
- Um push aceito não comprova atualização. Se o Mobile App não responder mas o
  iCloud continuar reportando, o painel deve mostrar separadamente a fonte sem
  heartbeat e a posição apenas inalterada; automações de chegada continuam
  exigindo `location_observed_at` fresco.
- Os raios de decisão ficam somente no grupo visual de política do tab
  `localizacao_pessoas`: `home` 100 m e `near_home` 350 m. As zonas HA
  `location_update_ring` (1.500 m), `location_update_notification_ring` (700 m),
  `location_update_inner_ring` (300 m) e `location_update_gate_ring` (160 m,
  centrada no portão, dentro do limite de 180 m do refletor) são
  geofences de transporte para leituras do iOS; não autorizam efeitos. O antigo controle inativo de
  refresh rápido em 2.000 m foi removido. Consulte os caminhos canônicos de
  recovery e sondas antes de mudar a frequência dos pedidos explícitos.
- Quando nenhuma fonte tem posição observada nos últimos 15 min, o tracker
  canônico publica `unavailable` e mantém o último estado bruto apenas como
  diagnóstico, sem republicar coordenadas vencidas como localização atual.
- Uma transição confirmada de qualquer residente de `home` para `near_home` ou
  `not_home` exige `force_refresh` imediato do `vehicle_primary` (wake seguido
  da obtenção de estado novo), com deduplicação e serialização de chamadas.
- Efeitos físicos de chegada exigem um ciclo externo semântico comprovado por
  `not_home` ou outra zona externa. Distância acima do limite casa/fora nunca
  arma a chegada sozinha, nem a própria borda inicial de saída; é necessária
  uma observação externa posterior ou a borda direcional externa `-> near_home`.
  `home -> near_home` é saída e não produz efeitos imediatos. Para residentes,
  ela abre um ciclo local de 90 min restrito à iluminação; depois de um `off`,
  somente um novo `on` com localização atual em `near_home` ou `home` caracteriza
  a volta. Para `vehicle_primary`, o rebote continua sem efeitos.
- O refletor do portão usa somente a aproximação de um morador com localização
  atual de `not_home`/zona externa para `near_home` (ou recovery de ciclo externo
  já armado), inclusive salto direto confirmado para `home`, durante a noite.
  Exige motor `on` atual; `off` vencido e bypass de posse automática não
  autorizam acendimento, inclusive em salto direto para `home`.
  A posição do `vehicle_primary` nunca autoriza o acendimento. Se a integração
  do motor estiver comprovadamente indisponível, o bypass de posse manual pode
  substituir apenas esse gate; ele nunca supera um `off` confiável.
- Se o motor ligar depois da entrada, ou se o bypass se tornar válido durante
  falha comprovada da integração, a autorização reavalia imediatamente o
  morador que ainda esteja armado e atual em `near_home`.
  O evento carrega a própria evidência canônica de `near_home`, evitando corrida
  com a atualização paralela do contexto. Cada `home` de morador agenda sua
  própria leitura extraordinária do veículo 90 s mais tarde, mesmo sem
  lifecycle ativo do refletor; nem `near_home` nem a posição `home` do próprio
  carro iniciam esse prazo.
- O botão técnico que resolve `vehicle_primary.force_refresh` não deve publicar
  estado visível; somente o `input_button` manual entra no coordenador. Isso
  evita que um alvo interno pareça uma segunda rotina de atualização.

## Histórico de notificações

- Os três hubs `hub_notificacoes_moveis`, `hub_notificacoes_alexa` e
  `hub_notificacoes_persistentes_ha` registram cada chamada aceita em JSONL
  privado, em `nodered/notification-history/<canal>/<AAAA-MM-DDTHH>.jsonl`,
  usando UTC. Registram origem lógica, canal, destinatário/target, título,
  conteúdo, operação, perfil e correlação para backtests e incidentes.
- O histórico fica fora do Git e do Recorder. A retenção é de **7 × 24 horas**;
  o próprio canvas dispara purge no startup e a cada 5 minutos, filtrando o
  arquivo da hora de fronteira pelo timestamp. Após parada, retoma no startup.
- `accepted` comprova somente retorno bem-sucedido do serviço; não comprova
  entrega, fala ou leitura. Cada celular tem registro individual, mesmo em
  falha parcial. Background commands e `dismiss` têm operação/perfil próprios.
- Dry-run não grava dados de produção. A escrita não bloqueia o aceite ao
  chamador: falhas seguem o observador e há uma pequena janela de perda em
  encerramento abrupto. Não há reconstrução retroativa de envios antigos.
- Fonte atual: `docs/NODERED_NOTIFICATION_HUBS.md`; retenção e serialização
  verificadas por `nodered/tools/test-notification-history.mjs`. Nunca copie
  conteúdo residencial dos registros para memória pública ou commits.

## Alertas dos fluxos operacionais

- Atualizações diárias, revisão documental semanal e guardião de memória
  notificam no HA persistente e em `resident_primary` somente falhas e ações
  necessárias. Conclusões e intervenções normais permanecem silenciosas.
- Avisos de pendência manual e pressão sem ação segura têm dedupe persistente;
  recuperação remove o aviso no HA sem novo push. `unknown` não encerra um
  incidente confirmado do worker semanal. Testes usam contexto separado e o
  terminal dry-run global.
- Contrato e cenários: `docs/NODERED_NOTIFICATION_HUBS.md` e
  `nodered/tools/test-operational-alerts.mjs`.

## Portão da garagem

O relé Zigbee TS0001 deve receber pulso em software (`ON` seguido de `OFF`).
Não usar `on_time` ou `onWithTimedOff`. Consulte
`docs/PORTAO_GARAGEM_RELE_LOCAL.md` e
`docs/PORTAO_GARAGEM_BOTAO_PULSO.md`. O portão de pedestres divide a aba e a
saída MQTT, com espera e OFF próprios. O pulso de 700 ms por software confere
a contingência do HA. A Eva não pode acionar o botão manual. Veja
`docs/PORTAO_PEDESTRES_BOTAO.md`.

## Fronteira nativa do Home Assistant

- A lógica residencial comum pertence ao Node-RED, mas automações ligadas ao
  lifecycle/API interna do Home Assistant ou que fornecem um watchdog
  independente podem permanecer nativas.
- O inventário permitido é fechado; verifique `homeassistant/automations.yaml`
  e os blocos `automation:` de `homeassistant/packages/` antes de adicionar ou
  migrar uma entrada.
- O watchdog do relé do portão só pode emitir `OFF`. Mantê-lo fora do runtime
  que produz pulsos é uma defesa em profundidade, não duplicação de lógica.
- Todas as abas funcionais do Node-RED convergem erros e indisponibilidade no
  tab `observabilidade_global`, com dedupe, push para `resident_primary` e
  notificação persistente na aba **Notificações** do Home Assistant. O
  observador agrega quedas de HA/MQTT e suprime por 90 segundos a cascata de
  erros de seus nós após a reconexão, sem silenciar falhas de funções alheias;
  queda compartilhada do HA exige pelo menos dois nós corroborando o estado.
  Falhas nos classificadores centrais do próprio monitor usam um caminho
  interno deduplicado e não recursivo até os mesmos dois canais.
  O Home Assistant observa o tópico MQTT “nodered/status” diretamente para
  detectar a queda do próprio runtime após 90 segundos; esse watchdog permanece
  nativo porque não pode depender do componente que monitora.
- Mudanças Node-RED exigem cobertura pelo gerador/validador global e replay
  dry-run. O smoke test real marcado `TESTE` no canal central é usado somente
  quando solicitado ou quando a própria rota de entrega é alterada. O aceite
  do HA aparece como `NODERED_GLOBAL_NOTIFICATION_ACCEPTED`; apresentação no
  celular continua sendo uma confirmação manual de última milha.
- O tab `monitoramento_vpn` recebe do host somente o estado sanitizado de
  `vpn_primary`. Ele suprime falhas enquanto `monitoramento_internet` não está
  online, confirma queda e recuperação antes de notificar e nunca persiste
  endereços, nomes ou topologia da VPN. O mesmo relatório traz só escopo,
  plataforma e vencimento de cada chave; o tab `atualizacoes_diarias` avisa a
  14, 7, 3, 1 e 0 dias do vencimento. A fonte operacional é
  `docs/VPN_HEALTH_NOTIFICATIONS.md`.

## Alarme e painéis

- Mantenha as duas rotas de segurança em storage por idioma separadas do painel
  diário YAML. Preserve a visibilidade das gravações pelo caminho. Disponibilidade
  do rádio, posição do contato, alcance da câmera e avanço da gravação exigem
  evidências distintas. Veja `docs/SEGURANCA_CAMERAS.md`.

- A integração Moni Mobile cobre armar, desarmar e ler o estado agregado das
  partições. Ela não expõe entidades individuais de zona. Consulte
  `docs/INTEGRACAO_MONI_MOBILE_INTELBRAS.md`.
- Os painéis Lovelace YAML são declarados em `lovelace.dashboards` dentro de
  `homeassistant/configuration.yaml`; as chaves públicas de dashboard usam
  hífen. Para assistentes e chat, consulte `docs/CHAT_CLAUDE_CODE_HA.md`.

## Chat de agentes no Home Assistant

- Os agentes `Claude Code Chat` e `Codex` têm controle total do host e usam uma
  allowlist explícita de usuários humanos ativos. Cargo administrativo não
  concede acesso implicitamente; identificadores permanecem somente no config
  entry privado da integração.
- Config entries antigos com um único usuário são migrados preservando esse
  acesso. Alterações posteriores na allowlist recarregam apenas a integração.
- Autorização é verificada antes de histórico, limpeza ou envio, e a conversa
  persistente continua separada por agente e usuário autenticado. O bearer
  token local do `ai-bridge` forma uma segunda fronteira independente.
- Card dedicado e entidades do Assist injetam o mesmo contexto confiável: nome
  do usuário autenticado, escopo limitado ao Raspberry Pi e seus recursos
  acessíveis (incluindo Home Assistant, Node-RED, Docker e arquivos), e
  capacidade de alterá-los somente quando o pedido autorizar.
- Fontes atuais: `homeassistant/custom_components/claude_code_chat/` e
  `docs/CHAT_CLAUDE_CODE_HA.md`.

## Padrões Lovelace reutilizáveis

Em views nativas `sections`, um card dentro de um `grid` de duas colunas ocupa
uma célula desse grid. Textos explicativos que precisam preencher a coluna
inteira devem ser cards irmãos do grid na seção, não o último filho ímpar. Isso
preserva a responsividade sem CSS customizado e deve ter teste de regressão do
nível de indentação/layout.

Tabelas Markdown geradas por Jinja precisam manter cabeçalho, separador e linhas
sem linhas vazias entre eles: use controle de whitespace nos blocos do loop,
pois uma quebra vazia encerra a tabela e transforma as linhas seguintes em
texto. Em colunas estreitas, combine campos relacionados na mesma célula com
`<br>` antes de adicionar rolagem horizontal. Valide o template renderizado com
dados sintéticos no ambiente do Home Assistant, além de testar o YAML fonte.

## Preservação dos canvases e regeneração

Canvases podem conter edição manual aprovada. Geradores devem reconciliar os
nós existentes e preservar sua geometria e os pares nomeados já aprovados;
reorganização puramente visual nunca altera IDs, wires nem comportamento.
Routing explícito por links é uma mudança de grafo distinta e exige regressão
de equivalência, incluindo destinos compartilhados. Consulte
`nodered/tools/test-canvas-wire-routing.mjs` e
`nodered/tools/test-flow-generator-stability.mjs`.

O motor ELK existe, mas aceita somente propostas com melhoria mensurável e sem
regressão; caso contrário preserva o baseline. Não aplique seu resultado bruto
sobre canvases manuais. Contrato: `docs/node-red/ELK_LAYOUT_ENGINE.md`.

Snapshots coordenados e eventos de chegada podem chegar em ordens diferentes.
Uma atualização parcial de residente não pode descartar o evento de outro;
confirme o contrato em `nodered/tools/test-arrival-context-flow.mjs` e
`docs/ILUMINACAO_SEGURANCA_NODERED.md` antes de alterar o merge.

<!-- memory-record {"id":"renovacao-gps-e-cadencia-do-veiculo-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/functions/people-refresh-decide.js","sha256":"77920e3c77009495441a8cf3968a86dca05d5b82567e0066b174d11f668b0f35"},{"file":"nodered/tools/functions/location-policy-validate.js","sha256":"4554f534d5361bd692ac19af0710cd7b2c4e2b0508b9ecc83e68d075cb624387"},{"file":"nodered/tools/functions/vehicle-primary-refresh-policy.js","sha256":"3cd79eb01b2164ae26af0f1d3c4179ebed01fa8d360843a4fbacd02282bb6cfb"},{"file":"nodered/tools/functions/vehicle-refresh-facts.js","sha256":"f62a4df41741d431b4a8b4c81c37526240d0203412d9527389350ff696c6be36"},{"file":"nodered/tools/functions/vehicle-primary-provider-backoff-sync.js","sha256":"1893c67c2cd2e84366bae5f4189a85ec5ad6d76bb10b77008668259a064b9cdb"},{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"d2c38ae6e77b84e7ff5441cdf7290659400d9893fdad472bb6a865543b147352"}]} -->
## Renovação preventiva e limites externos

A localização de cada morador solicita renovação aos 5 min em near_home e aos 10 min nas demais situações; a validade permanece em 15 min. Com ciclo externo armado e posição atual fora de home até people_approach_radius_m (1.500 m), solicita aos people_approach_refresh_seconds (60 s). Proximidade não burla dedupe, tentativas ou backoff. Tick, sondas do anel e vigília de chegada compartilham o coordenador, com até três tentativas a 60 s, diagnóstico silencioso sem push nem aviso persistente por falta de GPS novo, e depois backoff de 30/60/120/240 min. Apenas posição realmente nova e atual confirma sucesso e zera tentativas; aceite de serviço e republicação não bastam. O iOS/iCloud não garante resposta; três pedidos sem callback não comprovam falha de conexão/permissão e podem ocorrer antes de vencer o GPS. Não mascarar dados vencidos. Avisos legados dessa condição são removidos silenciosamente sem declarar recuperação; erros efetivos de serviço/conexão continuam no observador. Parâmetros visíveis ficam em localizacao_pessoas, grupos 0b/0c. Para o veículo, proximidade atual ou retorno armado limitado pela janela canônica mantém 1 min com motor OFF e 5 min com motor ON; ambos os moradores atuais em home encerram essa faixa. A posição do veículo pode acelerar polling, nunca autorizar o refletor. O prazo explícito do provedor prevalece inclusive sobre comandos extraordinários/manuais e mudanças de cadência; liberação antecipada remove somente esse prazo, sem declarar a telemetria recuperada. A leitura extraordinária 90 s após home continua independente do lifecycle do refletor. Antes de afirmar que uma correção está ativa, comparar a definição em memória pela API do Node-RED e observar um ciclo nativo: arquivo ou commit não comprova deploy.

<!-- /memory-record -->

<!-- memory-record {"id":"retomada-internet-vpn-e-estabilidade-zigbee-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/NODERED_STARTUP_RECOVERY.md","sha256":"7cf47281c62147b19c06c69b80b83a316a30ac4899172eed22e4e0ef105c3f98"},{"file":"nodered/tools/install-startup-readiness.mjs","sha256":"ad3546d564edd638dc6f3d95a8ca21f2d02964fbfc99326388ef7ac536fd7861"},{"file":"nodered/tools/functions/zigbee-route-state-mutate.js","sha256":"89ebb44b42a4859643f69f0defbf5c24ffcb874e685eee0375805a03d5044d69"},{"file":"nodered/tools/functions/zigbee-route-error-normalize.js","sha256":"6c7725df3313bf2652da5d816c1e71bce10413c5a7035e9c234d4f16961cee79"},{"file":"nodered/tools/test-zigbee-startup-recovery.mjs","sha256":"110faaba37dbff5c51b301c2a27a5c37c0a2daa9a30c326a2ca611e92707776a"},{"file":"nodered/tools/install-zigbee-path-flow.mjs","sha256":"04b93516cf3a995f06a5de44bdf729e9f4bff2e71dc5946e4ff49d820d6a23b6"},{"file":"nodered/tools/test-zigbee-last-path.mjs","sha256":"f9121c61d3093d5799e8f760a5904f740e68594f0828d4f55f9bab9aecc8bd45"},{"file":"nodered/tools/install-zigbee-monitor-flow.mjs","sha256":"26aa8dd096379a023683c899760c962204280f28943b9dab74661979923d21a6"},{"file":"nodered/tools/functions/zigbee-network-state-mutate.js","sha256":"13b699b2d0d8ae0de7adf9cc6883a03a40916c973e278b79913c34375e4bbb20"},{"file":"nodered/tools/test-zigbee-monitor-flow.mjs","sha256":"56c74019d16f824887ae95b4a8a6d07ea20c7662070bc4725dbd926e63744d5d"},{"file":"nodered/tools/functions/zigbee-bridge-coverage.js","sha256":"692836bab72d9ea658abb56ff3d5f87cf207f39d5121c266350048ba3cd8aa76"},{"file":"nodered/tools/functions/zigbee-mobile-receipt.js","sha256":"ac1d70f81c5f3c49fece458c8a8d77d791322cdc54204a0226ebe094f50a320e"},{"file":"nodered/tools/functions/global-flow-observer-integration-normalize.js","sha256":"5c4a524869cd3649510d782d9efeb0d70a8cc43bf2a8742e2532d67c65fe3980"}]} -->
## Retomada dependente de internet e VPN e estabilidade Zigbee

O tab retomada_servicos consome as classificações canônicas de internet e VPN e libera tarefas externas após 180 s de startup e 120 s contínuos com ambas online. Usa uptime monotônico, rejeita retained como prova, coalesce intenções por chamador e revalida decisões depois da liberação. Monitores de conexão e proteções locais iniciam independentemente. No monitoramento_zigbee, configure ok apenas inicia verificação: recuperação exige dados novos após 300 s sem falha; erros tardios e duplicatas preservam o incidente e o limite de três tentativas. As leituras da partida em STARTUP_HA_GUARDS esperam só o Home Assistant informar RUNNING, porque as entidades surgem depois da conexão. Consulte docs/NODERED_STARTUP_RECOVERY.md para escopo, limites e testes. A entrada bridge/logging reconhece NWK_NO_ROUTE e MAC_NO_ACK com dispositivo identificável e preserva a causa durante startup/retry. O replay manual atravessa o normalizador real e inclui o tópico networkmap nas respostas sintéticas. A recuperação por software não garante corrigir alcance ou interferência persistentes. O ciclo da rede deve alimentar status, alertas e as três publicações MQTT; mensagens de uma única saída Function exigem lista aninhada. O replay completo rejeita saídas desconectadas ou publicação parcial.

Uma operação nativa sem resposta conserva sua transação e bloqueia nova tentativa; timeout de observação não cancela execução. Resposta tardia correlacionada reconcilia o pedido sem encadear configure tardio. Recuperação passiva por duas publicações frescas na janela estável é independente: pode fechar o incidente de rádio mantendo uma operação desconhecida reservada.

Eventos de `node.status()` não preservam o marcador da mensagem original. Nos caminhos sintéticos Zigbee, silencie os produtores de status alcançáveis e marque respostas antes da normalização, preservando os status de produção. A regressão percorre os pontos de entrada manuais e verifica a ausência de efeitos externos; isso não comprova recuperação física.

O monitor guarda caminhos de tabelas ativas de ida ou retorno e vínculos pai explícitos, correlacionados, preserva o histórico diante de mapas incompletos e revalida coordenador, catálogo e idade no canvas. A fila configura intermediários e destino com transações próprias, sem impor rota ou abrir pareamento; offline confirmado usa os mesmos limites. Caminho vencido ou incompatível mantém tentativa direta. O gerador possui somente o tab do monitor e preserva o canvas independente de recuperação do coordenador. O mesmo mapa horário alimenta a cobertura: melhor LQI de cada dispositivo (enlace mais forte em qualquer direção) vira sensor.zigbee_coverage_<nome> e o pior deles vira sensor.zigbee_coverage, publicados retidos por discovery MQTT; mapa sem enlace utilizável não sobrescreve o valor anterior e TESTE termina no dry-run. O monitor distingue perda de observação de queda direta da ponte. O mesmo incidente preserva as duas durações e o prazo original do lembrete. Estado retido ou reconexão MQTT não comprovam retorno. A consulta horária do mapa aceita observação estável na sessão MQTT atual com avaliações recentes e sem incidente aberto. A consulta manual ainda exige evidência direta de ponte online.

Se a perda de coleta preceder a queda confirmada da ponte no mesmo incidente, registre o horário do novo aviso da ponte. Reutilizar o horário anterior impede que o aceite cubra a falha dependente do SMLIGHT. Preserve o prazo do lembrete e exija o aceite móvel correspondente. Teste recibos ausentes, antigos, com falha e aceitos.

Antes de configurar roles.zigbee_bridge.smlight_entry_id nos vínculos privados do Node-RED, confira se a entrada corresponde ao adaptador da ponte monitorada. Remova o vínculo antes de substituir o coordenador. Uma única entrada ativa não comprova o vínculo. A emissão e o aceite devem coincidir na memória volátil. Sem vínculo, preserve o alerta e a recuperação no celular. Invalide a cobertura imediatamente a cada observação aceita em produção. Uma nova observação offline contínua precisa passar novamente pelas verificações. Só o ciclo agendado de 10 segundos pode renovar o prazo de 30 segundos do monitor durante a mesma queda notificada. Mantenha a emissão original e o primeiro vencimento explícito ou lembrete. Uma lacuna não reativa a cobertura. Teste com a varredura e a confirmação de 60 segundos. Na abertura e na recuperação, confira novamente o vínculo, o incidente, o aceite e a validade na hora da decisão usando o relógio do sistema em produção. Se a prova mudar após a normalização, envie o alerta ao celular. Na primeira leitura saudável, suprima a recuperação no celular apenas se não houve pedido móvel independente e o vínculo atual e o aceite vigente ainda corresponderem ao mesmo incidente e à mesma emissão adiada. Após reinício ou perda da prova, preserve a recuperação no celular. Sempre encerre o incidente correspondente no painel. O silêncio também exige a causa estruturada do Home Assistant de que não alcança o equipamento e esse coordenador ativo em todas as leituras desde antes da queda; outra causa, falha depois de recuperar, entrada removida ou desativada, ou reinício, mais de 90 s sem ler, resposta lenta do Home Assistant ou leitura de outra versão (volta) alertam o celular. Ordene a queda e a falha pela marca da queda e pela contagem dos ciclos de 10 s, nunca pelo relógio: ele pode recuar com uma resposta pendente. O temporizador da leitura não pode mudar; por isso a resposta dele decide os avisos, e um segundo pedido só de leitura, que leva a marca e a contagem, apenas acompanha o coordenador. Falha vista menos de 30 s depois da queda alerta o celular. Qualquer estado diferente de loaded, como setup_in_progress, mantém a falha aberta: tratá-lo como saudável calou uma falha anterior à queda. Só o primeiro aviso pode ser silencioso, e ele fica registrado como nunca enviado ao celular, para uma versão anterior avisar sozinha.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-lazy-manager-no-executor-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-26","evidence":[{"file":"homeassistant/custom_components/public_bindings/icloud.py","sha256":"ef8e20ec360ab626256f8c1d8b4de01877faeea5c1b64d308305f4876c7277fd"},{"file":"homeassistant/custom_components/public_bindings/__init__.py","sha256":"ed9e07df80584279bce152d60cdc05c5f3361212650353eb4022936a1ce5b4ea"},{"file":"homeassistant/tests/test_public_bindings_icloud.py","sha256":"53bb0c56e1fff70c28d791a6019fcdb54d72c1292bdc4c5b19477d2ba2124a2b"},{"file":"nodered/tools/functions/people-refresh-decide.js","sha256":"77920e3c77009495441a8cf3968a86dca05d5b82567e0066b174d11f668b0f35"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"cbe0e0f62092fd0c2315c97af5190ab55b85853cdb4a7c6593e5cc7a81426d4c"},{"file":"docs/PUBLIC_PRIVATE_BOUNDARY.md","sha256":"70ff8ee91cb244ce8e70f95d2f515f7477950ea35e8d0510348f290266fa17cc"},{"file":"nodered/tools/functions/global-flow-observer-error-alert.js","sha256":"95cbeeca67cd39e4300b6a9adc60af1e06498938736d0670bcf3cfd8b690d6e3"},{"file":"nodered/tools/functions/global-flow-observer-evaluate-expand.js","sha256":"7714f31a1faac8da21882743ed24fc66621d5fa404eb33a1f1e89acc1685c6a2"},{"file":"nodered/tools/functions/global-flow-observer-evaluate-clear.js","sha256":"975923da9cc0399368038b5247d802d80c8eadb7d57c7b3630a3b1870803ce19"},{"file":"nodered/tools/functions/people-lifecycle-normalize.js","sha256":"e89dcfd176609832a1586253812a85bae632f3bc9c81705a9ff1be9253e958ca"}]} -->
## Refresh iCloud fora do event loop

O acesso à propriedade api.devices pode executar HTTP antes de retornar o gerenciador. O public_bindings deve resolver essa propriedade e executar refresh(True) juntos no executor do Home Assistant; mover somente o método refresh não elimina o bloqueio. O adaptador mantém falhas explícitas e não altera as políticas de seleção ou frequência do Node-RED. A regressão executa o adaptador real com uma propriedade lazy que rejeita acesso no event loop. Interrupção HTTP comprovada por ConnectionResetError (incluindo RemoteDisconnected) na cadeia de exceções recebe o código ICLOUD_TRANSPORT_INTERRUPTED, preservando a causa. Sessão válida sem o webservice Find My (PyiCloudServiceNotActivatedException, reconhecida pelo tipo na cadeia) recebe ICLOUD_SERVICE_NOT_ACTIVATED, sem traceback de exceção inesperada. O adaptador não repete chamadas de transporte: o coordenador Node-RED publica refresh_transport_retry_pending segundo seu limite visual. Apenas os nós iCloud conhecidos podem adiar o alerta central com esse código e contrato; esgotamento, ausência do contrato, autenticação e falhas desconhecidas continuam alertáveis. O diagnóstico permanece registrado e aceite do serviço não renova GPS.

A intenção recover_session do canvas autoriza uma recuperação separada após rejeição tipada ou ausência do cliente: renovar a sessão salva, recarregar uma vez a entrada e confirmar acesso ao serviço. Chamadas da mesma entrada rodam uma de cada vez sob o lock e a seguinte usa a entrada já recarregada; uma chamada que chega durante o reload espera em vez de responder provider unavailable. OTP bloqueia a automação. O token nunca sai do Home Assistant e não há fallback de login fora do orçamento persistido.

O observador encerra o aviso persistente de atualização do iCloud por perfil, sem novo push, quando os horários explícitos da posição e do relatório da própria fonte são recentes e posteriores a todas as falhas desse nó. A posição do aplicativo e a alteração do estado no Home Assistant não comprovam recuperação.

<!-- /memory-record -->

<!-- memory-record {"id":"historico-detalhado-falhas-node-red-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/functions/global-flow-observer-diagnostic-build.js","sha256":"7f98b5c56e2fc0c6806d7b169d11b78e656057f23c7ccabbb13ea07a2449e579"},{"file":"nodered/tools/test-failure-diagnostics.mjs","sha256":"809739055a8173c363c09eb6814c7e816b5498e397f439cee7500a5ee78a835d"}]} -->
## Histórico detalhado de falhas Node-RED

O observador global grava diagnóstico privado por ocorrência antes dos gates de notificação, inclusive erros repetidos ou suprimidos. Alertas de domínio e status confirmados entram pelo dispatch. Mensagem, stack, causas encadeadas e campos operacionais explícitos ficam em JSONL fora do Git, com remoção de padrões de credenciais, truncamento declarado e retenção pela política error_retention_days. O resumo de push e o estado de dedupe não substituem esse histórico. Testes usam terminal em memória; falha do escritor segue somente ao log do runtime para evitar recursão. Detalhes nunca recebidos ou já descartados por versões antigas não são reconstruídos. O aviso privado de falha técnica da Eva é retirado depois de uma retenção inteira sem repetição; isso indica ausência de repetição, não correção confirmada. A fila confere a data do próprio último aviso, porque o contexto pode ter perdido o último erro.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-status-nativo-home-assistant-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"nodered/tools/functions/global-flow-observer-status-recovery.js","sha256":"6e792b8f5a9399ddfc126939cb1471bb478d01ff835efc6ab31c74c7bd368663"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"cbe0e0f62092fd0c2315c97af5190ab55b85853cdb4a7c6593e5cc7a81426d4c"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/functions/global-flow-observer-policy-store.js","sha256":"b8ab97d882e1bba6dece5e7ae4b2a0e7fc24fb54ec8fc74b4933645c9e0fe1b6"},{"file":"nodered/tools/functions/global-flow-observer-status-failure.js","sha256":"57396ee52d1adfa24b7dcb27cc74a1199a5b17096860781ec44fa8d167e82320"},{"file":"nodered/tools/functions/vehicle-primary-refresh-error.js","sha256":"cdebc8860c10d477e1790acb8adabe00ba19840ce3d845ddccb9f85d3fae23cf"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"}]} -->
## Recuperação da conexão por status nativo

A fonte de inventário HA do próprio observador encaminha erros e status ao classificador central; NoConnectionError nessa fonte não deve gerar alerta de falha interna. A recuperação encerra o incidente compartilhado e erros de API sem evidência de desconexão continuam alertáveis. O replay cobre queda breve, prolongada e entrega dry-run.

A integração Home Assistant emite as chaves não traduzidas home-assistant.status.connected e home-assistant.status.running. O observador deve reconhecê-las como recuperação explícita e encerrar todas as fontes da conexão compartilhada; ignorá-las mantém incidentes vencidos e lembretes mesmo com a conexão restabelecida. Valores de entidade, sucesso de serviço e connecting não comprovam recuperação. O replay cobre desconexão curta, recuperação e ausência de lembrete após seis horas. Estados de entidade offline/unavailable, inclusive com horário e múltiplas fontes, não comprovam queda compartilhada. A classificação exige o contrato explícito de conexão; carregar a política remove somente evidências legadas desses estados, preservando incidentes reais e MQTT. NoConnectionError, Connection lost e o envelope websocket de resultado com código 3 e Connection lost, emitidos por nó HA, entram na mesma confirmação mesmo antes do status. Timeouts de chamadores gerados dos hubs com contrato de notificação compartilham a carência da conexão; links comuns continuam alertáveis. O tratador do veículo não transforma desconexão do HA em falha do provedor, bypass automático ou segunda emissão de node.error; libera somente a chamada em voo e preserva deadlines e evidência, com estado de teste separado.

<!-- /memory-record -->

<!-- memory-record {"id":"diagnostico-do-guardiao-de-memoria-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-22","evidence":[{"file":"docs/HOST_MEMORY_GUARDIAN.md","sha256":"2ddfd40fe77652f561949c04d3f2a408d51949fa43d805e6d273739034afbdc5"},{"file":"nodered/tools/functions/host-memory-guardian-request-response-normalize.js","sha256":"200f887f0de213ddda0d845ee245561c117506943c7159e5d06bea8f9d8409de"},{"file":"nodered/tools/functions/host-memory-guardian-result-freshness.js","sha256":"a6295eb3229ffb6d0b5a9509a746966df401c67bb28beb2d4ba2797fde3a2d8a"},{"file":"nodered/tools/install-operational-alerts.mjs","sha256":"1ecca8ec60fac58d2f3e29302c63a66976f2abac587481033b0b35ffd3e58b93"},{"file":"nodered/tools/functions/operational-alert-lifecycle.js","sha256":"d5e613b7db68a5717b8593870e210493a1ce44043c349324f296d04bb6540eb2"},{"file":"nodered/tools/test-host-memory-guardian-flow.mjs","sha256":"24e69b5a74d38173e7bfe41e302098539fa56b6bde5708f1be31af2caec5c88e"},{"file":"nodered/tools/test-operational-alerts.mjs","sha256":"25dddc5d2ed794f83337bca73bc2cef25185a22d6ecac970853fe1e6b613248d"},{"file":"scripts/request-host-memory-guardian.sh","sha256":"27c5776eaab63db081ad941c991ea3616e8fee8e373f64a45351ca941727e8ec"},{"file":"scripts/host-memory-guardian-request.test.mjs","sha256":"86bf35226ba934f834f012b884040068cdec9ec1a8645321557d3a5a46429133"},{"file":"nodered/tools/install-host-memory-guardian-flow.mjs","sha256":"1952c552ba2dd237b6bba0c97bfff9f76e8a26744a0917b34d838f7c97f795cb"},{"file":"nodered/tools/functions/sd-card-alert-evaluate.js","sha256":"1cf84e2b75feb0b9dc9665caf5cb684ae2954902940dab8202d1409be1694e1a"},{"file":"nodered/tools/test-sd-card-alert-flow.mjs","sha256":"0bb2789c2192717f92ac92202d59559b20914e6734e3dc1b467e3a11bda360ba"},{"file":"nodered/tools/functions/operational-alert-adapt.js","sha256":"e0c7c9f3a4d074bcbb0c31a136e973edff9419fb16c8b512a16fee3e4ccea086"}]} -->
## Correlação e lifecycle do guardião de memória

O guardião só avalia em produção resultados cujo request_id pertença aos pedidos aceitos ou coalescidos desde a partida atual do Node-RED. Mantém em memória as oito correlações mais recentes para não perder o resultado final do ciclo anterior; um resultado anterior ao startup ou sem correlação fica em espera e não abre falso stale_result. Falha do worker, limpeza parcial e resultado vencido há mais de 600 s usam incidente explícito com dedupe e recuperação, preservando o ID persistente legado; resultado healthy, reclaimed ou terminated encerra a falha. A primeira recuperação após a migração também remove uma vez um alerta legado que estivesse aberto, sem repetir dismiss nos ciclos seguintes. O diagnóstico local usa warning e não representa condição de domínio como node_error. Para investigar, confira status, reason, request_id e checked_at no resultado sanitizado; nunca copie registros operacionais para a memória pública.

A resposta da ponte preserva razão sanitizada, código de saída e sinal de interrupção. Um ACK textual com rc não zero não admite correlação; saída vazia difere de interrupção e resposta inválida. Não inferir timeout histórico quando o adaptador antigo descartou rc.


O pedido substitui a shell intermediária com exec para que o sinal alcance o helper que possui o lock. HUP, INT e TERM encerram com código não zero e liberam o lock na saída, sem continuar até um aceite. O teste de interrupção exercita essa fronteira; a duração sanitizada ajuda o diagnóstico, mas não comprova por si só a origem de um sinal histórico.

O processador mantém um histórico limitado dos resultados terminais do worker; ele não registra as fases da solicitação do container, então resultado saudável posterior ou remoção de marcador órfão não explicam um SIGTERM anterior.

O SIGTERM de execution_interrupted vem do limite de 15 s do nó exec. As ocorrências observadas coincidiram com travamentos do host inteiro (timer do procmon atrasado, journal sem registros) em cartão SD sem swap; compare o horário com o atraso do timer antes de atribuir a causa ao guardião. O canvas trata até dois desses SIGTERM por hora (≥14 s decorridos) como aviso passageiro sem alerta; o terceiro na hora volta a alertar.

Avisos separados (05/12/2026): um resultado atrasado entre 180 e 600 s fica silencioso; depois disso o aviso se chama "Guardião de memória do host sem resultado" e diz que não indica falta de memória. Falha do worker usa "Falha no guardião de memória do host", e "Memória do servidor exige atenção" fica só para pressão real. Uma trava do disco do sistema pode aparecer primeiro como falta de resultado. A aba alerta_cartao_sd abre o incidente se a leitura que sucede um intervalo de mais de 180 s observado pelo mesmo runtime vier lenta; a reinicialização do Node-RED não conta como trava. O alerta usa o disco informado pelo guardião, com compatibilidade para leituras antigas do SD, e preserva o ID persistente raspberry_pi_cartao_sd_lento para deduplicação e recuperação. Uma leitura sem disco identificado e sem métricas avaliáveis mostra a causa no status do fluxo. Desde 10/12/2026 o guardião liga a base de contadores ao boot e à mídia e diz o motivo em storage_baseline (continuous, first_sample, media_changed, boot_changed, gap, counter_reset); a aba só conta travamento com o mesmo disco e base contínua, então o silêncio antes de uma troca de disco nunca vira travamento do disco novo.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-direta-da-iluminacao-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-22","evidence":[{"file":"nodered/tools/install-location-lifecycle-flow.mjs","sha256":"db66eece2b5fcc87998f810411dc3543da758743ac1288ed58a6e8fb8fb85354"},{"file":"nodered/tools/functions/people-lifecycle-recovery-build.js","sha256":"a417932e8402862031b3e763d68d99189e6e7886fd66e5935b12f7c721077a87"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/functions/security-light-arrival-facts.js","sha256":"3732a42c6a768b07bb15004789a4859e0a4eabfd0a7c78715578b22fad11cdca"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Recovery direto e ordem dos eventos da iluminação

O produtor deve emitir recovery de iluminação para unknown/unavailable -> home somente com ciclo externo previamente armado, posição atual e sem catch-up tardio; consumir o armado em home e preservar a rota exclusiva de iluminação. O evento leva snapshot canônico com gate_distance_m, revalidado tanto no gate de chegada quanto na fronteira final. Evento parcial legado só completa a distância com cache da mesma observação; dado novo sem distância não herda medida antiga: links independentes podem entregar o evento antes do cache. Cache mais recente e GPS vencido continuam bloqueando. O gate JSONata usa $lookup para selecionar o residente; testar a expressão publicada e o caminho até o terminal dry-run, não apenas eventos montados diretamente no consumidor. A falha persistida de comunicação do motor vale também no gate final, inclusive com bypass de posse manual. Essas regressões comprovam falhas do código, não a causa de um incidente residencial específico.

<!-- /memory-record -->

<!-- memory-record {"id":"ciclo-local-perdido-antes-do-contexto-no-startup-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"nodered/tools/functions/security-light-local-excursion.js","sha256":"485ed84ed5c6e541484b82aa4b73e344d10454f1721aef69dc1fe9d6354549e8"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/functions/people-lifecycle-facts.js","sha256":"6efd07ca976c0ce3bc1e043bf142b0e487eecc25e5e35bcd7ce82164821ae9f2"},{"file":"nodered/tools/functions/people-lifecycle-state-load.js","sha256":"56fbad9850c223014f2ba2a90e8446403449bad48f7c94a56a88d9401e4c2665"},{"file":"nodered/tools/functions/security-light-pending-validate.js","sha256":"478c2377775ba8af0dfcc0aad21ceb33833fe9b70dc4f8f57426473502611026"},{"file":"nodered/tools/functions/security-light-replay-build.js","sha256":"6a8cc5b23318e6467d5c0d1a58ccdb053b0900064564222a8b05a5be47f422c5"},{"file":"nodered/tools/test-security-light-return-recovery.mjs","sha256":"e51c4432d9b74216a621cb05f1d159e96f9308cd6a245607f5017c6369314afd"},{"file":"nodered/tools/functions/security-light-local-gps-evidence.js","sha256":"ee2c623ae48d7045ca2aab81a4533967e40baa1f6b77311fbbcbd5460e7d4915"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Recovery do ciclo local e chegada longa pareada

Startup parcial não encerra passeios locais persistidos: a prova ON/OFF é validada e retida até reencontrar o ciclo canônico com posição atual, respeitando a janela de local_excursion_minutes. OFF durante falha de comunicação não comprova parada. Preparar um candidato não o consome; somente a fronteira final autorizada marca consumed_at. Zona externa ou permanência em home além de primary_home_grace_minutes encerra o passeio e invalida replays. Para saídas externas longas, snapshot home pode transferir o armado para home_arrival_candidates sem emitir chegada; somente evento direcional da mesma observação a recupera dentro de arrival_recovery_minutes, inclusive após restart. Replay pendente reutiliza os gates de motor e não impede retorno local atual de outro residente quando sua própria posição está indisponível. A regressão sintética cobre permutações de startup, cancelamento, isolamento e retornos após horas até o terminal dry-run; não comprova a ordem dos eventos de um incidente residencial específico.

Uma ida/volta GPS significativa também pode provar retorno local sem amostrar a parada: três observações distintas, pico >= movement_threshold_m, progresso radial de ida e volta >= local_return_progress_m e soma das precisões, duração >= external_cycle_confirm_seconds, ON anterior ao pico e ON atual fresco. A prova é por residente/ciclo, persistida e consumida apenas no gate final. Não promove external_cycle_confirmed nem autoriza alarme. O replay manual GPS preserva produção e termina em dry-run; ver docs/ILUMINACAO_SEGURANCA_NODERED.md.

<!-- /memory-record -->

<!-- memory-record {"id":"relatos-periodicos-frescor-iluminacao-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"d2c38ae6e77b84e7ff5441cdf7290659400d9893fdad472bb6a865543b147352"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Frescor físico com estado inalterado

O frescor físico da iluminação de segurança deve aceitar relatos MQTT vivos de estado inalterado pelo binding exterior_light.topics.security_state. Eventos de mudança do Home Assistant sozinhos não representam relatos periódicos. Rejeitar retained e mensagens sem estado válido; manter a reconciliação monotônica e a expiração canônica quando cessarem os relatos. O adaptador não cria chegada nem aciona dispositivos.

<!-- /memory-record -->

<!-- memory-record {"id":"adiamento-silencioso-da-promocao-kia-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md","sha256":"25755dff9e94b1b416de17cb2491883f8e6741bd14650a120b26b9431c9e12c3"},{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"aefcf76f4567495a3d712b935765e12f7acf9e11c430ad0bdfc51da7898608f4"},{"file":"nodered/tools/test-daily-host-update-flow.mjs","sha256":"28c0e7eaf86483d8eb1df0f5343be20715072d5191ae8a5beb904fadef862608"},{"file":"scripts/kia-uvo-safe-update.mjs","sha256":"45c5292fadf399204475be09cc72a13ac91de6308db5997304f086f9a30546d7"},{"file":"scripts/kia-uvo-regression-gate.test.mjs","sha256":"91e97827be9f698976378ffff34190e85ea967a1cdbb520a6565c3b0f7704e6a"},{"file":"scripts/promote-kia-uvo-candidate.mjs","sha256":"74095649ec918cdff837ad68c340c2fb1a6cfcb5f6c57deb6fc3891c084a7dd3"},{"file":"scripts/promote-kia-uvo-candidate.test.mjs","sha256":"141cbcffbfd190025d447d5f1de8ba61bd5719deaebf8cc4f847dfd603a4ca6c"},{"file":"nodered/tools/functions/daily-kia-audit-result.js","sha256":"5d84cdcc810cd2caec98a83347d16e2ac820fc3a7bf908bc02bbae9df5d0b17a"},{"file":"scripts/kia-uvo-audit-failure.mjs","sha256":"c928b3add7fba39068589d07e55722b2a89af1b57045987c05e5df3474f455b6"},{"file":"scripts/kia-uvo-audit-lifecycle.test.mjs","sha256":"cb7601cabc8e171b7e2250098128732f1b0f7760dfcb0fe1a06de4a484af76fd"},{"file":"scripts/kia-uvo-audit-result.test.mjs","sha256":"536e962ddcefb6f089ff0b6b15d96de3361c2193e250b474b6dd0d1e22705f9a"},{"file":"scripts/promote-kia-uvo-uncertain-guard.test.mjs","sha256":"e107945970b93c0b0f44ea1d6df30c5f72d8ae72226c29617eb5710074537930"},{"file":"scripts/promote-kia-uvo-stage-evidence.test.mjs","sha256":"72a9dd1b16ffdd4cde1b23f2ebeac28f75392a4241c1f3cb0e98f750f2104855"},{"file":"scripts/integration-repository.mjs","sha256":"f21321d81a5d487aacf1f82ae54d467f06a19dbf80be26c0087671ab97370b31"},{"file":"scripts/integration_repository.py","sha256":"5d7317885f555341672ac62ab5c11c48d9870abaf67ccd2e042cfda507173f94"},{"file":"scripts/integration-repository.test.mjs","sha256":"a145d1145ecf3723fde6ac1660dc519acabd786153bd5c249cb682d7407fe9d3"},{"file":"scripts/integration_repository_test.py","sha256":"3759f6c9bfd57b1eecd673a54d439243273d18e3a687c32c35b248ccd8b20eab"},{"file":"scripts/prevention.test.mjs","sha256":"7e5a2d21f88c6239d29b4666c34209d087d304034698be002de4eb48594e723e"},{"file":"scripts/kia-uvo-preflight.mjs","sha256":"5cc48b50c03d9251298e2d9172f536616c51bb222e6989a35c4428af979b4feb"},{"file":"scripts/kia-uvo-codex-merge.mjs","sha256":"21eb567463df52fa74ae002ddeb7a568c84876c9f7fa622174f5f700247cc626"},{"file":"scripts/kia-uvo-codex-merge.test.mjs","sha256":"470a9b3d8092782b89cdd396a8a39b7ac5167fe0413b42ee7bf2cfb9d47ef25e"}]} -->
## Adiamento da promoção e publicação automática

A promoção Kia adiada por pré-requisito é estado esperado: o consumidor no canvas de atualizações mantém status amarelo, sem node.error nem push. O horário do polling não identifica incidente. Falhas reais são deduplicadas por estado e versão candidata em contexto persistente; transições e novas candidatas permitem nova avaliação, com dry-run separado. A publicação automática exige checkout limpo e validação pública: evidências de memória sobre outro serviço não devem depender incidentalmente dos digests do Compose inteiro quando Dockerfile, testes e guia já sustentam a nota. O gerador preserva geometria e links aprovados e possui regressão de idempotência. A preparação da candidata executa as regressões locais de consumo e refresh em cópia isolada antes da instalação, sem efeitos externos; falhas abortam a preparação. Se o runtime já foi validado mas ainda não há commit de promoção, a retomada exige caminhos exatos e bytes iguais à candidata, incluindo staged; arquivos removidos no upstream devem estar ausentes e symlinks são rejeitados. Essa retomada preserva o gate de alterações protegidas e não reinstala a integração.

Falha da auditoria é resultado operacional do worker, separado de exceção do parser. O motivo vem de categoria fechada, sem texto ou stack privados; mantém IDs, ausência de repetição de falha consumida e silêncio de seis horas. Encerrar o aviso exige resultado posterior conclusivo com versão e checked_at válidos, posterior à falha e não futuro. Compatibilidade ou conflito da auditoria não comprova instalação nem saúde do veículo. Testes sintéticos alcançam o gate dry-run do observador.

Recibo applying, ilegível ou desconhecido impede nova aplicação. Uma candidata diferente não sobrescreve runtime_applied, applied_pending_git ou main_published; failed permite candidata diferente com etapa e efeito positivamente runtime_not_attempted ou atestado Root temporário da base atual, preservando o recibo histórico e verificando novamente arquivos, registro autoritativo e loader antes de aplicar. Essa classificação descreve a tentativa atual, não prova rollback nem saúde. Stage ausente permanece desconhecido. Falha na validação da retomada Git preserva git_publication_failed.

O adaptador de registros prefere o Marketplace nativo; só permite fallback ao HACS quando o arquivo nativo não existe. Schema inválido, identidade ambígua e instalação não confirmada bloqueiam a operação. O backup guarda somente o registro da integração selecionada. A recuperação exige Home Assistant parado e usa um ambiente descartável da mesma imagem, sem rede ou capabilities; restaura apenas esse registro e conserva as alterações posteriores de outras integrações. Versão própria inesperada, troca de schema e escrita concorrente impedem a restauração. Os testes isolados comprovam essas recusas, conservação e gravação atômica; não constituem prova de um rollback residencial. O catálogo só prova disponibilidade local. Diferencie recusa do modelo de falhas no patch, na importação isolada e na promoção. A recusa por login revogado vale só enquanto o arquivo de login da ponte for o mesmo; um novo login libera a próxima tentativa. Exija o recibo do worker e as duas cópias de reversão antes da instalação.

Um patch revisado pode passar pelo worker com seu hash exato e sua árvore Git vinculados à confirmação remota. A publicação usa comando separado e só concilia um push incerto pela referência remota exata. Antes de registrar intenção de aplicação, o preflight da promoção verifica os bytes das dependências offline e os imports na imagem ativa do Home Assistant.

Antes de alterar o runtime, valide a memória pública com os arquivos da candidata. Evidência desatualizada adia a instalação e preserva o runtime verificável. A promoção registra a revisão analisada do componente, a versão no Marketplace e a leitura passiva posterior, e confirma o SHA exato da main remota após a publicação.

<!-- /memory-record -->

<!-- memory-record {"id":"assimetria-off-vencido-no-lifecycle-da-iluminacao-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/functions/security-light-arrival-facts.js","sha256":"3732a42c6a768b07bb15004789a4859e0a4eabfd0a7c78715578b22fad11cdca"},{"file":"nodered/tools/functions/security-light-off-decision.js","sha256":"3f3af38d313eada74564f9ea3ccf54eb4cd181e6b50876e8ee75080edf9068f6"},{"file":"nodered/tools/functions/security-light-turn-off-if-active.js","sha256":"ae156c85acaf0c1506b69d95ae9c96bc5dc993add8de44fbf4b382202570da67"},{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"d2c38ae6e77b84e7ff5441cdf7290659400d9893fdad472bb6a865543b147352"},{"file":"nodered/tools/functions/security-light-pending-validate.js","sha256":"478c2377775ba8af0dfcc0aad21ceb33833fe9b70dc4f8f57426473502611026"},{"file":"nodered/tools/functions/security-light-arrival-pending.js","sha256":"6de9f008782df947f1aa6226c772c68228f0e9d14baf9b484fbad869693a14cf"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"},{"file":"nodered/tools/functions/security-light-off-evidence.js","sha256":"bd7e1e37fd45f99195df98e1068368b0255b3cd8c11fa5ff43c0265465296ca2"},{"file":"nodered/tools/test-security-light-off-policy.mjs","sha256":"af57e4090ab10c95cead9b68bac94877280a5a52f2e22509d2cc1001458779ff"}]} -->
## Prova nova do motor e carência no desligamento

OFF antigo não autoriza acendimento nem encerra um ciclo posterior à sua observação. O desligamento exige timestamp do provedor (telemetry_updated_at; engine_updated_at somente na ausência dele), posterior a on_since, dentro da validade canônica e sem falha de comunicação. A primeira prova agenda off_grace_seconds (90 s); a fronteira final revalida ciclo, prazo, prova e estado físico. Duplicatas não prorrogam; ON ou perda da prova cancelam a pendência. Restart reconstrói o prazo; o backstop de 15 min continua independente. Logs distinguem bloqueio, agendamento, solicitação e aceite do serviço; aceite não comprova estado físico. A iluminação usa approach_radius_m (180 m) e gate_distance_m canônico, preservando near_home de 350 m para preparação e home de 100 m. Intenções fora do acesso persistem por morador; uma aproximação concorrente não substitui a outra. Um salto para home só promove a intenção existente após transição confirmada da mesma pessoa, observação atual e posterior à original, preservando o prazo original. Snapshot isolado, GPS vencido e intenção expirada não autorizam a promoção; o acendimento consome as pendências concorrentes. Coordenadas reais e incidentes ficam apenas no runtime privado.
 O gate OFF não depende de vehicle.ready: GPS vencido ou inferência de uso pendente não invalidam prova recente do motor. Validar engine_state_valid, comunicação e timestamp tanto no agendamento quanto na fronteira final; regressões cobrem ready=false sem liberar evidência inválida.

<!-- /memory-record -->

<!-- memory-record {"id":"geofence-interno-e-distancias-ausentes-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"homeassistant/packages/zonas_presenca.yaml","sha256":"3f89b86dc4f1f593aa71c6988e4974b760b39ac97533d01afb53709ec82c5ee3"},{"file":"nodered/tools/functions/people-location-classify-near-home.js","sha256":"468b0790ed4f33734fb953e6be51e52e239d84eb92aac061ee77bd16c1fa452f"},{"file":"nodered/tools/functions/people-lifecycle-normalize.js","sha256":"e89dcfd176609832a1586253812a85bae632f3bc9c81705a9ff1be9253e958ca"},{"file":"nodered/tools/functions/people-lifecycle-facts.js","sha256":"6efd07ca976c0ce3bc1e043bf142b0e487eecc25e5e35bcd7ce82164821ae9f2"},{"file":"nodered/tools/test-canonical-location-flow.mjs","sha256":"39ed742565cd32a6103b5bc371e06c853a9f277e643dd5cc18186d8607780f4c"}]} -->
## Geofence interno e distância desconhecida

O anel técnico interno de 300 m complementa o externo de 1.500 m nos trajetos locais; o anel do portão (160 m, centrado no acesso) pede leitura dentro do limite de 180 m do refletor. O nome bruto da zona não autoriza chegada: a seleção de fonte e o ciclo canônico mantêm os gates de posição atual, direção e ciclo externo. Testes atravessam ambos os moradores até a notificação dry-run e rejeitam saída, GPS ausente, impreciso ou vencido. Distância canônica null convertida com Number() vira zero e pode fabricar current_home; o normalizador preserva valores ausentes, vazios e booleanos como desconhecidos. Coordenada fora de faixa (|lat|>90, |lon|>180) ou (0,0) sem fix também é desconhecida: não gera distância nem é publicada como GPS. Reclassificação de zona, relatório da fonte ou reload de política que reutilize o mesmo location_observed_at é somente contexto: não pode armar saída, chegada, external_since nem passeio local; movimento exige observação física estritamente mais nova. A proteção precisa também preservar como referência direcional o último estado associado a uma observação física nova: se uma reclassificação sem timestamp novo avançar apenas o cache de estado, a observação física seguinte já na mesma zona perde a borda external -> near_home e o retorno pode terminar como external_cycle_not_confirmed. A regressão deve cobrir ciclo externo confirmado, reclassificação sem avanço para near_home, nova observação em near_home e conclusão em home. Não afirmar que a entrega do geofence pelo iOS foi validada por replay sintético; após reload das zonas, a sincronização do app e a passagem física continuam necessárias.

<!-- /memory-record -->

<!-- memory-record {"id":"acendimento-com-confirmacao-atual-do-motor-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/functions/vehicle-lifecycle-normalize.js","sha256":"fc96faaeb52581a649adce15fe9b47faefff3e78bedefc80430b817cd0c6fc4f"},{"file":"nodered/tools/functions/security-light-vehicle-gate.js","sha256":"d0709073765df86103f2313d907cbef547afa4b9f36a97efbefd9088c7ded433"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"},{"file":"nodered/tools/functions/people-lifecycle-arrival-build.js","sha256":"c6c92b4b01ab100e94f0d9d35c9616c34df3252587438d4522cdd91f298852c3"},{"file":"nodered/tools/functions/people-lifecycle-recovery-build.js","sha256":"a417932e8402862031b3e763d68d99189e6e7886fd66e5935b12f7c721077a87"}]} -->
## Acendimento com prova atual do motor

O acendimento automático exige ON atual, uso confirmado e comunicação saudável. OFF vencido e bypass de posse automática não comprovam retorno de carro. O bypass manual continua restrito à falha de comunicação. A fronteira final revalida o contexto para bloquear OFF, perda de frescor ou falha surgida depois do primeiro gate. O frescor do motor usa o timestamp do provedor quando presente, permitindo confirmação recente de estado inalterado e rejeitando recibo recente com telemetria antiga ou futura. A antecipação depende de localização real; sem atualização intermediária, o aviso mantém a semântica de HOME confirmado, sem inventar aproximação.

<!-- /memory-record -->

<!-- memory-record {"id":"aviso-de-retorno-com-raio-independente-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/functions/people-notification-facts.js","sha256":"e4a5740cef23efe0146e4824fb430ca6464b8386d0a4982034a828f4328eb414"},{"file":"nodered/tools/functions/people-notification-build.js","sha256":"6ed2a7c54641e59ec7f53d7fb10071fbbc8f69b0b464a69f985862bbcf707eb3"},{"file":"nodered/tools/functions/resident-notifications-state-read.js","sha256":"fe1285734887e174208d60ca9cefe2a7b72f2cc3560c8d23c64d39808efe75c2"},{"file":"nodered/tools/test-canonical-location-flow.mjs","sha256":"39ed742565cd32a6103b5bc371e06c853a9f277e643dd5cc18186d8607780f4c"},{"file":"nodered/tools/test-resident-approach-notifications.mjs","sha256":"1c11b9b05b4b1ad2bb09ba35cddcb94d7bfa56711215c49059e05ac9a6a26057"}]} -->
## Aviso de retorno antes da iluminação

O aviso usa notification_approach_radius_m (700 m de HOME), separado do near_home e do refletor (180 m do portão). Exige ciclo externo armado, posição anterior fora e observação nova mais próxima dentro do raio, inclusive sem mudança do nome da zona. HOME encerra o ciclo; nova saída cria outra identidade. O contrato notification_only segue apenas ao consumidor de avisos. O fallback canônico de 350 m exige que o mesmo ciclo tenha observado posição fora de notification_approach_radius_m e compartilha notification_cycle_id, com dedupe persistente mesmo após o TTL de eventos legados. Na volta curta, com o ponto mais distante entre near_home_radius_m e o raio de aviso, o aviso exige recuo de notification_return_progress_m (150 m, decisão do proprietário em 23/12/2026). Pode avisar quem só passa perto ou se aproxima de casa numa curva da ida. É um extra com identidade (sufixo :short, decisão do proprietário em 24/12/2026) e recibo de entrega próprios: nunca consome nem cala o HOME confirmado, a volta longa ou as novas tentativas deles. Sai no máximo uma vez por ciclo de GPS, que uma posição em HOME encerra, e não sai se a mesma identidade já teve aviso, como o de retorno local. Uma posição nova que encontra outro raio no meio da viagem o impede até a próxima. O nó de fatos faz a reserva com o estado recém-lido, porque uma gravação posterior poderia restaurar um estado antigo e reabrir uma viagem encerrada. Pelo mesmo motivo, o nó de montagem marca só o próprio ciclo no estado atual. HOME confirmado continua como fallback sem posição intermediária do GPS. Salto direto para HOME mantém confirmação de permanência; não inventa aviso antecipado. Teste e produção usam memória separada e o teste termina sem dispatch. O anel HA de 700 m incentiva callback; replay não comprova entrega de GPS nem exibição no iOS. A rota de retorno local por motor preserva ON/OFF/ON observado e depende de a parada aparecer na telemetria; a alternativa por ida/volta GPS está descrita em Recovery do ciclo local.

<!-- /memory-record -->

<!-- memory-record {"id":"replays-de-iluminacao-e-evidencia-do-motor-na-volta-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/functions/resident-notifications-state-read.js","sha256":"fe1285734887e174208d60ca9cefe2a7b72f2cc3560c8d23c64d39808efe75c2"},{"file":"nodered/tools/functions/resident-notifications-state-write.js","sha256":"474c38592130a326c38e76c7a4233fdf51283fa60eabc9411fe4bfa070ea1c66"},{"file":"nodered/tools/install-security-light-visual-policy.mjs","sha256":"d60cfaa94ac40387aecaa7b00b9cf0e2c3aa572202a751192e44858d1d4c471b"},{"file":"nodered/tools/functions/vehicle-primary-refresh-policy.js","sha256":"3cd79eb01b2164ae26af0f1d3c4179ebed01fa8d360843a4fbacd02282bb6cfb"},{"file":"nodered/tools/functions/arrival-context-home-refresh-due-read.js","sha256":"49a403d7f1a7ccc4af6f42da56a1b9bfbe720436302e66fe5d3ff5248d35c691"},{"file":"nodered/tools/functions/arrival-context-home-refresh-due-select.js","sha256":"efbcb8bb32bc241e268bba5427e6b3b9f28ad8fbae44a2305cf32345cbbf84f5"},{"file":"nodered/tools/test-resident-approach-notifications.mjs","sha256":"1c11b9b05b4b1ad2bb09ba35cddcb94d7bfa56711215c49059e05ac9a6a26057"},{"file":"nodered/tools/test-arrival-context-flow.mjs","sha256":"2079b7faabaf78e720f8d61358a7776e37803244c0e945c0472626903351a42d"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"},{"file":"nodered/tools/functions/resident-notifications-delivery-ack.js","sha256":"8ffa2bfb6655936f8f8572cf289ca150c40ff58271a8a0051bb2089cabc09345"},{"file":"nodered/tools/functions/resident-notifications-delivery-failure.js","sha256":"fddad64a4ecf9e389332b3ca177a1c11ecaae7fb8ae3559ddb06b8af427dd18e"},{"file":"nodered/tools/install-resident-notifications-flow.mjs","sha256":"e50a859f3c3ef35d4557aecf9f5def93dfa1b7d41ed949f94670c9f0b5f95231"}]} -->
## Replays, reserva atômica e prova do motor no retorno

Replays de iluminação HOME/approach não representam outra chegada e não podem entrar no consumidor de avisos. Apenas local_return atravessa a rota específica, com identidade estável do passeio. Leitura do recibo e reserva precisam ser atômicas; a fronteira final consome cada token uma vez para impedir confirmações concorrentes ou mensagens clonadas. Callbacks de serviço antigos não substituem a reserva de uma viagem nova. A confirmação HOME tolera oscilação por até 10 min, mas continua exigindo 90 s contínuos e localização atual. HOME legado após HOME aceito é deduplicado, preservando nova viagem canônica. Para obter evidência de motor durante paradas próximas, distância atual do morador dentro de people_approach_radius_m mantém polling de 1 min com OFF e 5 min com ON, mesmo fora de near_home; ambos em HOME encerram essa faixa e bloqueio do provedor prevalece. A confirmação extraordinária de HOME não exige ON anterior: OFF desconhecido ou anterior à chegada exige nova consulta. Somente timestamp próprio do motor/provedor, atual, posterior à chegada e sem falha de comunicação dispensa a consulta; updated_at agregado não é prova. Replay não pode fabricar a telemetria que uma consulta adicional teria retornado.

<!-- /memory-record -->

<!-- memory-record {"id":"supressao-de-alertas-dependentes-da-wan-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/functions/notification-hub-failure.js","sha256":"11ab35093fa4ea5a3d9fe2f3d9ed90c9d6be1bf28334480f10470fb4e3f221a2"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"cbe0e0f62092fd0c2315c97af5190ab55b85853cdb4a7c6593e5cc7a81426d4c"},{"file":"nodered/tools/test-notification-hubs.mjs","sha256":"92ad8dab3339ba50d2aabb0a8bf714bdf16c9c23112b6182f6d25cd3e4623dd5"}]} -->
## Supressão de alertas dependentes da WAN

Uma queda confirmada de internet é o incidente canônico; falhas móveis de entrega durante offline/recovering continuam diagnosticadas e retornam ao chamador, mas não geram um segundo alerta sobre o próprio canal. Estados unknown/checking não comprovam queda e mantêm a falha alertável. Nós Dulo dependentes da WAN só abrem incidente quando a internet está confirmada online; nos demais estados, o observador remove a evidência dependente em vez de duplicar a causa. Replays cobrem online, offline, recovering, checking e unknown sem produzir efeitos reais.

<!-- /memory-record -->

<!-- memory-record {"id":"dismiss-rtx-repetido-sem-incidente-pt-br","category":"PROJECT_CONVENTION","kind":"VERIFIED_FACT","last_verified":"2026-12-21","evidence":[{"file":"docs/NODERED_NOTIFICATION_HUBS.md","sha256":"c0e54d14357114b1b740bda111ee441c2548c8a0f9b3641107e7bbfe28b4f56f"},{"file":"nodered/tools/functions/local-ai-rtx-alert-build.js","sha256":"52ac23fd4eaffe458e5f7ff1bf65812ae2130a1112b87124928bbad486567844"},{"file":"nodered/tools/install-local-ai-rtx-recovery-flow.mjs","sha256":"516579f79151fe15ef5ae9084fcec0a9aec9da9efd3f86953cab898603f672f7"},{"file":"nodered/tools/test-local-ai-rtx-recovery-flow.mjs","sha256":"d5cfb1936512ff5bb2f1cbab83fd5d334aaa3d3d5ae0671e61e57a799d3828ee"}]} -->
## Lifecycle do alerta de indisponibilidade da RTX

O alerta de indisponibilidade da RTX registra em contexto persistente quando o incidente de produção foi realmente aberto. Disponibilidade do endpoint ou desligamento esperado do computador encerra a responsabilidade, mas só envia persistent_notification.dismiss quando esse marcador está aberto; o marcador é limpo antes do efeito e ciclos seguintes permanecem silenciosos. A mensagem de fechamento remove reset e rtx_alert_condition antes do gate, para que a limpeza da deduplicação não reinicialize a própria detecção de recuperação. TESTE usa estado separado e nunca fecha incidente de produção.

<!-- /memory-record -->

<!-- memory-record {"id":"desligamento-diario-silencioso-iluminacao-externa-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"73f773cafcc3c784a263ad03d6c2b4145b63764235ef3e2c2f3cc4d5a9fc593d"},{"file":"nodered/tools/install-external-lighting-visual-policy.mjs","sha256":"b32de028fec21b932cc7b71d9ad0bca67c17c7df1971882cf03ba4d7978059f0"},{"file":"nodered/tools/test-external-lighting-alarm-flow.mjs","sha256":"9ae850f2ccc39e3e8d4f4dc88c44070bd42fa7b6865a7d6bf68badb5f9967835"},{"file":"nodered/tools/functions/external-lighting-confirmation-message.js","sha256":"9843b430ab6a021a20cf5c4c1325c862cf86501d527f02ebb6862a559f088a90"},{"file":"nodered/tools/test-external-lighting-matching-state.mjs","sha256":"1690a1a205a0cc0fa834dce86857fc14be53d49c0a4aba1a909c4f79f0e52979"},{"file":"nodered/tools/functions/external-lighting-pending-observation.js","sha256":"5106b2295a891c897b657c14a011eff07d970047566670f7ac1e713225f2423d"},{"file":"nodered/tools/functions/external-lighting-command-allowed.js","sha256":"3232b097857f657d9eb26a7b8da9e764685d40df76c5c37c3ef1a54029689400"},{"file":"nodered/tools/test-external-lighting-confirmation-lifecycle.mjs","sha256":"141da4fdc21b3a3d17d8076d709905fa5e39805578f5ed8ac7885931c8fa567d"},{"file":"nodered/tools/functions/external-lighting-target-close.js","sha256":"6911225a268073a172bb1877855ab5aa73a1a0cc8c37b4e50d47c97bd58ef38b"},{"file":"nodered/tools/functions/external-lighting-target-evidence.js","sha256":"81f9a046c81c4ac9c0914f02a861aab6b38645657d9d2588c16fb3394b376863"},{"file":"nodered/tools/test-external-lighting-target-result.mjs","sha256":"d0e2f1ccc13ba567ec6dcf9867f5df8b2017d257ceeb3e3662edccd70474a4fc"},{"file":"nodered/tools/functions/zigbee-lighting-notice.js","sha256":"c35902f4cde49e15cdff7b6976d1150a1c165cceb6c851c35f7666230a46a733"},{"file":"nodered/tools/functions/external-lighting-service-start.js","sha256":"f06003879fa32c66943c1be99d7b8c88d08f211c51e17b08a21068732c889abb"},{"file":"nodered/tools/functions/external-lighting-target-verdict.js","sha256":"d63bc75b67ca0dea4e74a867bbf3c69145c4ff59390cc75d481dd43bee8927ea"}]} -->
## Desligamento diário silencioso da iluminação externa

O tab iluminacao_externa envia OFF na transição real de sun.sun para above_horizon, com outputInitially false para que startup ou redeploy durante o dia não simule um novo amanhecer. O comando percorre a disponibilidade Zigbee, distribuição e confirmação canônicas. Sucesso no amanhecer permanece silencioso; falha Zigbee ou luz ainda ligada continua alertável. Um pedido pela Alexa, de ligar ou desligar, fala o resultado por lâmpada; os botões do editor ficam em silêncio. O replay manual TESTE 5 atravessa o mesmo pipeline até o terminal dry-run, sem MQTT, Alexa ou notificação.

Estados informados que já coincidem com o alvo, mas cuja data é anterior ao comando, não provam falha nem aceite novo. A confirmação permanece unconfirmed e não emite aviso de falha ou recuperação fictícia. Destinos divergentes ou indisponíveis continuam diagnosticáveis sem retry; somente observação posterior válida confirma o comando. Testes preservam a separação entre cenário sintético e pendência de produção.

Aviso de divergência exige estado on/off válido posterior ao comando e oposto
ao alvo. Unknown, unavailable, leitura ausente ou antiga mantêm unconfirmed
sem abrir incidente ou emitir aviso de falha. O estado geral do Zigbee2MQTT
não confirma estado individual. A volta da leitura não converte aviso legado
de indisponibilidade em recuperação. Incidente real por divergência fica
aberto durante intervalo inconclusivo, sem repetir o mesmo aviso; recuperação
exige novo comando confirmado, nunca uma mudança manual posterior.

A expectativa pertence à operação exata e tem janela finita ajustável no canvas, com leitura estritamente posterior à emissão. Sucesso, divergência válida ou expiração encerram a expectativa; callback obsoleto não altera uma operação substituta. Eventos de estado não criam novas intenções nem reabrem comandos antigos. O epoch volátil invalida pendências persistidas após reinício. Alteração manual fora da expectativa vigente não é mismatch de comando anterior. A fonte, os geradores e o replay em dry-run compartilham esse contrato. A expectativa persistida grava trigger (sunset, sunrise ou manual, a partir de msg.source; outra origem vira unrecorded e teste vira test), para a leitura da Eva separar o amanhecer de um comando manual sem deduzir pelo horário. Como a confirmação apaga a expectativa ao concluir, o comando grava também external_last_operation_v1, registro durável para auditoria e fechamento por alvo. O fluxo fecha uma única vez por operação um resultado por lâmpada (external_operation_result_v1) a partir de relatos do Zigbee2MQTT e falhas de set registradas pela ponte, só dentro da janela da operação vigente: quando todos responderam, no prazo ou no primeiro início após restart; operação anterior ao registro durável fecha pela expectativa pendente. Fechar apaga a expectativa, para o fluxo não ficar aguardando confirmação indefinidamente. Conte uma falha de rádio confirmada ou prazo sem resposta por horário programado e alvo apenas com coleta saudável. Um horário diário permite três avisos e dois permitem quatro. O último aviso substitui os comuns até contato Zigbee novo. Os monitores de rota e disponibilidade preservam a evidência e suprimem apenas o episódio. O contato encerra a indisponibilidade. O próximo comando natural verifica o estado da luz.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-de-monitores-apos-reinicio-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/NODERED_NOTIFICATION_HUBS.md","sha256":"c0e54d14357114b1b740bda111ee441c2548c8a0f9b3641107e7bbfe28b4f56f"},{"file":"docs/ZIGBEE_HEALTH_NOTIFICATIONS.md","sha256":"1996b6a5be25d7bf615465409426ea627f09eab2502b7e577ee7923c2fda9406"},{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"73f773cafcc3c784a263ad03d6c2b4145b63764235ef3e2c2f3cc4d5a9fc593d"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"cbe0e0f62092fd0c2315c97af5190ab55b85853cdb4a7c6593e5cc7a81426d4c"},{"file":"nodered/tools/startup-replay-harness.mjs","sha256":"27228c695f0271d60d4aaf3718850c8a2b1a1e30eaf93468374fcfb4e2c8f8f5"},{"file":"scripts/raspberry-mcp/collector-cadence/60-sampling.conf","sha256":"d372c64c478e57105968ac2480cde56364f1d0a6399f801f65186e62385c6997"},{"file":"scripts/raspberry-mcp/collector-cadence/README.md","sha256":"90eed7f34722235a70f71e4271bea950aa497758d6901f27ad77f732bc6831a1"},{"file":"scripts/raspberry-mcp/basic-snapshot-cadence.acceptance.json","sha256":"92e2c65ea496f14093d1c1aa004e04c1cc7c6dfe8d9666ab6058d5a90dd740d1"}]} -->
## Recuperação de monitores após reinício

Funções de recuperação Zigbee copiam somente estado JSON sem depender de structuredClone global; o sandbox Function não expõe todos os globais do Node.js. Replays de startup devem reproduzir essa fronteira. O acesso remoto exige relatório fresco recebido no runtime e conta cada checked_at uma vez. A recuperação da iluminação usa next_setting em data local futura, nunca last_changed como evidência de pôr do sol. No hub móvel, somente a resposta explícita de serviço public_bindings.call ausente admite retry limitado, porque comprova ausência de execução; falhas ambíguas continuam no tratamento normal. A admissão de erro do observador relê o estado para deduplicar mensagens intercaladas.

Em timers systemd, atribuição vazia de uma diretiva de disparo limpa toda a lista anterior, inclusive o disparo de boot. Overrides de cadência precisam recolocar o disparo inicial depois do reset; uma recorrência relativa sem ativação anterior pode permanecer elapsed com próximo disparo infinito. A parada apenas do timer antes da troca evita dois disparos iniciais por reload e ativação. TimersMonotonic pode repetir a propriedade: preservar todos os valores e confirmar publicações naturais distintas pelo MCP, sem fabricar snapshot ou reiniciar o host. Fonte de backups/logs separada não herda a causa de falha do snapshot básico.

<!-- /memory-record -->

<!-- memory-record {"id":"imagem-canonica-do-auxiliar-de-seguranca-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-13","evidence":[{"file":"scripts/setup-node-red-security.mjs","sha256":"d775dc5f483addbe6483d17d31e48e575b9cd52c7e256d665d115874d8beb665"},{"file":"scripts/storage-maintenance.test.mjs","sha256":"4f045cc94ac9285ebb7d8acf8a24387c2c0739827b029fd66da44042505448da"}]} -->
## Imagem canônica do auxiliar de segurança Node-RED

O auxiliar de segurança resolve a imagem Node-RED diretamente do serviço canônico no Compose, exigindo o repositório esperado e digest SHA-256. Não deve manter uma segunda cópia literal do digest: uma atualização automática do Compose deixaria o auxiliar obsoleto e bloquearia a validação do backup. A regressão cobre o digest atual, mudança para outro digest, ausência, duplicação e referências não fixadas. Não é necessário executar o auxiliar nem alterar credenciais para validar esse contrato.

<!-- /memory-record -->

<!-- memory-record {"id":"input-button-restauracao-sem-intencao-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"nodered/tools/install-input-button-restoration-guards.mjs","sha256":"6d6ebe60ef8b512d3935dbb85b528e8eded2b4a828ffc77a721b44312dfa486d"},{"file":"nodered/tools/test-input-button-restoration.mjs","sha256":"282c1fc9ca7fd7a8cd3660c94d35c45ee67c33d69ec0917bc7cd9481d91f69b1"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"0d3d77222df1cf3a8c8813d5fb91d59474d7ca1287bd2c5095b3cd2ceedb76f4"}]} -->
## Restauração de input_button não representa intenção

Gatilhos server-state-changed de input_button precisam ignorar old_state nulo e emissão inicial. A criação/restauração da entidade após reinício pode republicar um timestamp antigo; isso não é clique e não autoriza efeitos. Manter ignorePrevStateUnknown=false permite o primeiro clique real de um helper já existente em unknown. O gerador install-input-button-restoration-guards preserva a geometria; o teste test-input-button-restoration usa o controlador nativo e cobre restauração, primeiro clique, duplicata, entidade alheia e desconexão sem serviços reais.

<!-- /memory-record -->

<!-- memory-record {"id":"observacao-host-fatos-e-incidentes-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-23","evidence":[{"file":"nodered/tools/HOST_OBSERVER.md","sha256":"1fbf1be8b7caa27a849626469be05265e5b09a9b02850a489961a847596060bf"},{"file":"nodered/tools/install-host-observer-flow.mjs","sha256":"be52929715b8ffdbd4adc9ef554855b0491017594401bc6d87c2f08cb3be0421"},{"file":"nodered/tools/test-host-observer.mjs","sha256":"004ecb3bd3de612a57b244563d53b077067087a52b7d04a3640a7b47250b2290"},{"file":"nodered/tools/host-observation-timing.mjs","sha256":"7af7a95b9ac119422424201204405afe5b8de278cee463a76ea078ae4ae8b8ae"},{"file":"nodered/tools/test-passive-host-reasons.mjs","sha256":"984a6cc95c3331f11a6de6369676f9f28df2d0f086ea70d44dabc74198a6ecf0"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/health_summary.py","sha256":"470c130bc22300edb7412e98c6db71d12dd888ff19f82a25a7c39d12d1bb4930"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/test_passive_timing.py","sha256":"1cdd40399050d7d64b41a266cba69e25551db986c44d415833b722e9c42fdfb4"},{"file":"nodered/tools/functions/host-observer-lifecycle.js","sha256":"d1264d5f48bd63b86afe9b47edbf4539fd7b86d07e0718d2dbf6869d1a197894"},{"file":"scripts/host-observation/README.md","sha256":"7b5ecacd6ed5a5717c74ddc5ec21e9244e698d277175bc269d3c7dfbe48b579a"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/test_health_summary.py","sha256":"2f77b503c64610480ecb250b2a2650e74403a467c5a24134f36aa92e048e192b"}]} -->
## Observação do host e evidência de incidentes

O produtor passivo fornece fatos sanitizados; políticas de validade, thresholds, confirmação, dedupe e recuperação pertencem ao canvas observacao_host. Ausência de coleta é falha de observação, não prova de falha dos serviços. Parada (die/destroy) só confirma após stop_confirm_ms (5 min), pois reinício planejado é rotina; loop de quedas (3 em 15 min) e unhealthy mantêm a confirmação curta de evento. Container start não comprova prontidão; unknown preserva incidentes sem fabricar recuperação. Baseline não reenvia histórico; reconexão sem evento novo não confirma uma transição antiga. Testes usam contexto separado até o gate global dry-run. O operador do Switch para valor ausente é null; isnull não existe no runtime verificado. Replay aproximado não substitui validação do módulo oficial e observação operacional. Intenção de alerta, entrega do canal, execução do assistente e cobertura completa são provas distintas. Por decisão do proprietário (17/11/2026), todo incidente do canvas vai somente à Eva: sem push e sem cópia shadow no HA (payload.shadow_fallback=false); só o escalonamento após o prazo chega ao proprietário.

A medição passiva conta incrementos conhecidos do produtor, inclusive fatos saudáveis, em estado persistente separado das decisões residenciais. Relógios não confirmados mantêm duração desconhecida; épocas preservam contadores anteriores e interrupções inconclusivas. Âncoras horárias limitadas permitem calcular uma janela candidata, sem aceitar 24h por tempo decorrido ou teste sintético. Contagem de sequência não prova ciclos que o produtor deixou de executar. Fontes HA/MQTT, entrega e execução exigem provas próprias. Atualização compatível instala o leitor que aceita metadados opcionais antes do produtor que pode publicar latência nula; reversão respeita a ordem inversa.

O histórico invalid_reason_history guarda contagens fechadas e até 16 observações inválidas após recuperação ou reinício. A migração conserva época e âncoras e mantém causas antigas sem atribuição. covered_total permite retomar após produtor antigo acrescentar contagens: a diferença fica desconhecida, sem causa presumida. A projeção valida totais e omite campos fora do contrato; corrupção não vira histórico limpo nem aceite de 24h.

Após registrar a intenção de notificação, a transição por unknown preserva primeira detecção, origem e horário da notificação até recuperação observada. Somente incidentes ainda não notificados reiniciam a confirmação. Replays cobrem ambos os caminhos até o dry-run compartilhado. A prevenção não reescreve cronologias históricas inválidas nem relaxa a projeção MCP. Uma parada abrupta pode perder o incidente depois que o aviso privado entrou na fila; enquanto o papel está saudável e sem incidente, o canvas repete um pedido idempotente de retirada à fila durável, cada pedido leva o horário da evidência, e a fila só encerra um aviso que entrou antes dela.

A fonte do lifecycle conserva cronologia nativa legada inconsistente em legacy_history_v1, com o original intacto e classificação histórica desconhecida. A quarentena exige papel e schema conhecidos; não emite recuperação nem alerta e não transforma o mesmo evento antigo do cursor em outro incidente. Uma falha posterior ainda passa pela confirmação normal. Schema inesperado ou relógio futuro não é migrado. O MCP projeta o histórico por campos fechados em legacy_incident_observations, mantendo saúde operacional desconhecida; metadados privados, duplicados ou cronologia válida indevidamente arquivada são rejeitados. O replay manual separado e os testes de restart comprovam o contrato da fonte, sem comprovar implantação residencial.

Cinco famílias técnicas do observador (monitor de processos, coleta MCP, heartbeat externo, bridge e leitura do relatório do host) têm destino explícito para a Eva pela outbox privada; a audiência privada não é deduzida de mobile_notification=false. Em shadow a fonte HA anterior continua até a prova substituta; a mudança para exclusive é decisão separada.

<!-- /memory-record -->

<!-- memory-record {"id":"firmware-automatico-na-versao-mais-recente-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-27","evidence":[{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"aefcf76f4567495a3d712b935765e12f7acf9e11c430ad0bdfc51da7898608f4"},{"file":"nodered/tools/install-operational-alerts.mjs","sha256":"1ecca8ec60fac58d2f3e29302c63a66976f2abac587481033b0b35ffd3e58b93"},{"file":"nodered/tools/test-firmware-auto-update.mjs","sha256":"183c0dace4a70b7dfb02ba8237472199a309dd7c7358f202f541e7e531c33dae"},{"file":"nodered/tools/test-operational-alerts.mjs","sha256":"25dddc5d2ed794f83337bca73bc2cef25185a22d6ecac970853fe1e6b613248d"},{"file":"docs/CONTAINERS.md","sha256":"86d8c8e6ec43799de879f394633fd63b23f85e7339537fd1c39387dec247ab9a"},{"file":"nodered/tools/install-coordinator-firmware-flow.mjs","sha256":"07c41b8307208c66c4bc9b190b0d0a6464d45640d1911f12829269c4af42931c"},{"file":"scripts/zigbee-firmware-maintenance.mjs","sha256":"b13c610f223d8cc48748bd68e988d56f82c7780f501cbce42a72f08d85b5c7af"},{"file":"scripts/zigbee-firmware-maintenance.test.mjs","sha256":"9e7bcd320544421689013ad2ebba7fc97dc1a775dc6308f96850c393c6b09402"},{"file":"docs/ZIGBEE_COORDINATOR_RECOVERY.md","sha256":"905ecafe9d47b194e92b17f9f2af9d1917cad9408497e4e4c645295c3d2284ce"},{"file":"scripts/zigbee-coordinator-recovery.mjs","sha256":"671d351091e18dd5fed428a14a451ea28df6991f911520d86604b436ae41f645"},{"file":"scripts/zigbee-coordinator-recovery.test.mjs","sha256":"8c5319640173c9883491abb6b771218847ebcb58f052a8031d7dfe43b39f259d"},{"file":"homeassistant/packages/zigbee_coordinator_firmware.yaml","sha256":"c0cec80df9eacae9b463c69fbc69959434a54a6c9dd0ba78e441f31855555b09"},{"file":"homeassistant/dashboards/sistema.yaml","sha256":"f3581d3fa1639958a3c117828a86550aa7096807c4cfd4034a08d9991643e329"},{"file":"scripts/raspberry-mcp/ha-states/policy.json","sha256":"ed9c7af71d04990dbb2c9cbe6026bf26ad786d352c8d7056862863c528419be2"},{"file":"docs/SLZB_COORDINATOR.md","sha256":"b9a515625f4fb2d3446484df8b46237ad8d4b9602a6f69cf5d8b5ee808c11721"}]} -->
## Firmware automático na versão mais recente

O canvas atualizacoes_diarias mantém device_firmware_auto=true. O inventário update.* encaminha firmware comum ao gate comum de candidato recente, versão disponível diferente da instalada e ausência de instalação em andamento. O dedupe separa entidade/versão e os espaços de produção e TESTE. Para equipamentos comuns, update.install recebe somente a entidade: a integração do Home Assistant escolhe sua versão mais recente no canal configurado, sem fixar um alvo antigo. A decisão automática encerra um pedido anterior de aprovação, mas não declara instalação concluída. Falhas reais continuam no observador central. Integrações versionadas preservam a rota dedicada e não recebem instalação genérica por também conter firmware no nome. O teste manual atravessa política, inventário, normalização e gates até dry-run; nunca aciona equipamento.

Coordenadores SMLIGHT usam uma rota própria na mesma janela diária: o inventário HA identifica o destino e o produtor somente de leitura consulta o canal release pelo SDK instalado. A decisão visual exige uma versão estável mais recente, sem downgrade, mesmo quando HA exibe beta ou versão ignorada. O worker serializa a manutenção, valida comunicação e backup, para somente Zigbee2MQTT, solicita firmware, restaura a memória do rádio e exige resposta real antes de confirmar sucesso. Intent persistido e resposta incerta não repetem a gravação; falhas convergem no observador e a recuperação encerra o aviso. Como a gravação passa pelo SDK e não pelo HA, um recibo updated pede homeassistant.update_entity uma vez por pedido; o SLZB fica no canal Release (não Release + Dev), que é o que o HA usa para oferecer atualizações. O painel do SLZB exige login; o SDK usa a credencial guardada pela integração SMLIGHT do HA para aquele host e falha fechado sem ela. O marcador .docker-auto-update.lock só conta como manutenção com PID vivo e menos de 6 h; arquivo vazio ou antigo não bloqueia a recuperação. Os testes sintéticos alcançam o mesmo gate final sem efeitos residenciais.

Pedido sob demanda (05/12/2026): o dono autorizou a Eva a pedir a atualização do coordenador fora da janela pelo input_button.zigbee_coordenador_atualizar_firmware. O grupo daily_update_coordinator_request_group aceita só pressionamento com até 120 s, 10 min entre pedidos, e dispara o mesmo inventário; a autorização coordinator_manual_authorization_v1 vale 40 min e é consumida uma vez por entidade, e todos os gates acima continuam. O botão só existe no HA após recarregar os botões de entrada ou reiniciar o HA; o token da Eva não recarrega YAML.

A imagem revisada de restauração do rádio é fixada por ID imutável e tag local, separada da aplicação. Atualizar Zigbee2MQTT não troca a biblioteca desse helper. Ausência da imagem bloqueia a mudança antes de editar Compose ou recriar serviços; firmware verifica o helper antes de parar o rádio.

No detalhamento Rede e backups do Sistema, vincule o firmware Zigbee ao rádio identificado no registro do Home Assistant, porque o nome legado da entidade também aparece no rádio Z-Wave do mesmo coordenador. A linha de firmware exibe a versão instalada em modo de leitura. O backup do coordenador continua uma evidência separada do estado de atualização.

Após o reinício do Node-RED, o inventário automático pode instalar firmware elegível. Uma cópia que pause e retome o Node-RED pode acionar essa política. A atualização manual do Codex CLI e a auditoria npm manual seguem sem os recibos de Git e cópia da sequência noturna.

<!-- /memory-record -->

<!-- memory-record {"id":"tailscale-etapa-propria-com-hold-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":"scripts/tailscale-upgrade-root.py","sha256":"af9d58158d0ad9571d369964116ce406f7930308610ede5d555c5340bb507ca0"},{"file":"docs/VPN_HEALTH_NOTIFICATIONS.md","sha256":"1529a2dd9819ac7edd754917c22b79478defc83a97ee911ba7012f727e27c08f"}]} -->
## Tailscale tem etapa própria e fica em hold

O pacote `tailscale` fica em `apt-mark hold` de propósito: a etapa DietPi não o troca. Só a etapa `tailscale` do canvas atualizacoes_diarias atualiza, pelo helper root `smart-home-tailscale-upgrade`. Ela instala só candidata mais nova, exige daemon `Running` na versão nova com a mesma configuração serve/funnel e, se algo faltar, reinstala a versão anterior. Não remova o hold para "destravar" o apt: o upgrade genérico perderia a conferência do acesso remoto.

<!-- /memory-record -->

<!-- memory-record {"id":"zerotier-vpn-reserva-isolada-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":"scripts/zerotier/zerotier-one.service","sha256":"382d0a102306662ef515f5365bee549ac95633170aecc7df944b4c6bd95b40d2"},{"file":"scripts/zerotier/firewall.nft","sha256":"f0ca69a48c12e73b5b52f0a4013c3ceda52aec78200d5350ffd0bba967b3355b"},{"file":"docs/VPN_HEALTH_NOTIFICATIONS.md","sha256":"1529a2dd9819ac7edd754917c22b79478defc83a97ee911ba7012f727e27c08f"}]} -->
## ZeroTier é a VPN reserva isolada

O ZeroTier roda ao lado do Tailscale com unidade systemd própria no lugar da que vem no pacote, que roda como root. Tem usuário dedicado, só capacidades de rede e não inicia sem a tabela nftables que deixa passar TCP 22 e 8123. O programa regrava o arquivo que limita as rotas do controlador para "qualquer", então a unidade o restaura antes de cada início. A faixa e o ID da rede ficam fora do Git. Depois de reinstalar ou atualizar o pacote, confirme que a unidade em uso ainda é a de /etc/systemd/system.

<!-- /memory-record -->

<!-- memory-record {"id":"storage-severidade-exclusiva-lembrete-diario-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"nodered/tools/install-storage-visual-policy.mjs","sha256":"33f9418ebb90c62261d4bc1c573389054a11c52a5623f1e927d1d4d12bc43cf0"},{"file":"nodered/tools/functions/storage-policy-load.js","sha256":"8af471bb822934257672ff8dfec4fe8c96364498b5fb428ccdb6e16e4a772e4a"},{"file":"nodered/tools/test-storage-health-flow.mjs","sha256":"6f039e2a5b92141364e15756d505da8723a4f1858921fd441121faed225e8261"}]} -->
## Armazenamento: severidade exclusiva e lembrete diário

Faixas cumulativas de percentual exigem switch com checkall=false, da maior para a menor: emitir high e warning na mesma leitura pode reabrir escaladas e repetir alertas apesar do cooldown. Capacidade e tendência compartilham o último aceite e intervalo mínimo de 24 horas, preservando agravamento e recuperação imediatos. Migrar política antiga sem apagar estado/horários. Regressão deve conferir o switch real e executar as expressões JSONata; um modelo JavaScript do fluxo com ternários exclusivos não detecta fan-out errado na configuração.

Desde 10/12/2026 a tendência, a cobertura e as categorias usam só amostras do disco do sistema atual (registro `storage_health_disk_v1`), e o aviso de disco lento zera as contagens quando o disco muda e não aceita leitura parcial como normal. Troca de disco nunca deve aparecer como crescimento ou queda de ocupação.

<!-- /memory-record -->

<!-- memory-record {"id":"janela-de-manutencao-no-observador-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-27","evidence":[{"file":"nodered/tools/functions/global-flow-observer-maintenance-gate.js","sha256":"110ba7071504807fe9931c86567387c6382edc3c4f607e09142926948e3df5b8"},{"file":"nodered/tools/functions/global-flow-observer-maintenance-classify.js","sha256":"cfb7f468e2c0184459a51a953ad49db2b23a8eaa79d81a44b815de3b26c078a1"},{"file":"nodered/tools/test-maintenance-window-observer.mjs","sha256":"6527946d1df2f1e646b6ad3482053fd9830a82a1138960f2ed7488a41931d898"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/functions/global-flow-observer-maintenance-release.js","sha256":"3e664aaac33d2a7abe3ebceedc97f98c2032891348e19dc93edd378b736889ca"}]} -->
## Manutenção noturna é contexto do observador

As etapas pesadas do host já são serializadas pelo lock de manutenção diária; a contenção de I/O no cartão SD ocorre com os coletores periódicos do host, então reagendar etapas não evita alertas falsos. O observador global lê somente os marcadores requested/processing e a linha de resultado das etapas pesadas e trata a janela ativa como contexto: alertas com ciclo de vida mantêm histórico e notificação persistente imediatos, o push espera o fim da janela e a recuperação o cancela. Erro de nó transitório sem diagnóstico do produtor não gera push e não consome o dedupe, para que a recorrência após a janela avise. Falha de etapa com prontidão dos serviços principais ok não é urgente: o produtor marca push_timing=morning, a notificação persistente sai na hora e, no horário de silêncio, o push espera o horário matinal parametrizado e sai uma vez; prontidão degradada, não confirmada ou ausente continua imediata. Os demais diagnósticos do produtor, erro não transitório e outros tipos continuam imediatos. Fatos ilegíveis, vencidos ou janela acima da duração máxima liberam os pushes. Ponte encerrada por sinal é classificada como interrupção.

<!-- /memory-record -->

<!-- memory-record {"id":"layout-casa-vitoria-obrigatorio-pt-br","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-12-27","evidence":[{"file":".codex/instructions/dashboards.md","sha256":"04617f708cd71af41b61474bbaada03a760452bd1af815a4d5150232ddad0ca9"},{"file":"docs/DASHBOARDS.md","sha256":"b1eebef7400f1293b4b3566d7e9a4fe69a88aa84ce4e86d199d4c853c7787e0f"}]} -->
## Layout obrigatório dos painéis

Em 27/12/2026 o proprietário tornou obrigatório o layout "Casa Vitória" em todos os painéis. As regras estão em `.codex/instructions/dashboards.md` e, como instaladas, em `docs/DASHBOARDS.md`.

Causa: as leituras do medidor de energia foram postas na aba Rede e backups do Sistema, embora o pedido fosse a página Energia, e desarrumaram a aba. Foram retiradas no mesmo dia. A página nativa `/energy` é gerada pelo Home Assistant: recebe só fontes de energia e potência, sem cartões, comandos, tensão ou corrente, e seu endereço não pode ser substituído por outro painel. Nesse caso, combine o destino antes de criar.

O medidor tem página própria para todos os usuários, `/house-energy` e a cópia em português `/house-energy-pt`, com as abas Energia e Histórico. O item Energia do menu e os endereços `/energy` a abrem por um pequeno módulo do frontend, porque o proprietário queria a página no endereço e na posição já usados. Endereços de painéis são sempre em inglês. O proprietário exige histórico, leitura pelo MCP, documentação e memória para tudo que for acrescentado. O MCP lê o medidor e o histórico dele. Por decisão do proprietário, recusa só a chave geral, que corta a luz da casa; limites e zerar continuam disponíveis, e o temporizador nunca foi acionável, porque o domínio `time` não está registrado. Um limite apertado demais ainda pode cortar a luz. Um interruptor novo nasce controlável pelo MCP, então revise cada atuador novo antes de colocá-lo em uso.

<!-- /memory-record -->

<!-- memory-record {"id":"indicadores-tecnicos-do-painel-sistema-pt-br","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-12-27","evidence":[{"file":"docs/DASHBOARDS.md","sha256":"b1eebef7400f1293b4b3566d7e9a4fe69a88aa84ce4e86d199d4c853c7787e0f"},{"file":"docs/RASPBERRY_PI_SYSTEM_HEALTH.md","sha256":"310524dc930e8f53239142e6219dc1ca57f1211978a910b3fda81ffab4da62d5"},{"file":"docs/ZIGBEE_HEALTH_NOTIFICATIONS.md","sha256":"1996b6a5be25d7bf615465409426ea627f09eab2502b7e577ee7923c2fda9406"},{"file":"homeassistant/dashboards/sistema.yaml","sha256":"f3581d3fa1639958a3c117828a86550aa7096807c4cfd4034a08d9991643e329"},{"file":"homeassistant/packages/external_ip.yaml","sha256":"3b3157b74b2cb274e0229db6c3c8ee2b518742cec87fdb033c1e05c62a167086"},{"file":"homeassistant/packages/nodered_flow_health.yaml","sha256":"d337c3a45968d7f8ffb1df7647add336f7057ce7123595b11d00b850b364d32b"},{"file":"homeassistant/packages/raspberry_pi_system_health.yaml","sha256":"a39f71f31546130381b250c30d70ffd4bbe8f083085d7e0d395663767bde56e3"},{"file":"homeassistant/tests/test_native_automation_boundary.py","sha256":"cc938278c77c2e1e8aa6342c6e101500213d02c87364923410ff68bc1b8210a3"},{"file":"homeassistant/tools/raspberry_pi_health.py","sha256":"12cb6167a50d45de9866b89b6bc90a60111cbdccddd29e98f997a60b27166773"},{"file":"scripts/host-throttling/collect.py","sha256":"c6a7673486dff166ded7863da0fa4d280dbafda7a322b458171c76c7aaf87a8d"},{"file":"scripts/host-throttling/raspberry-throttling-collect.service","sha256":"9c2d1b47909d06ce7d32df413900a27ac15e5ff351c285abe5a6f8b73d857074"},{"file":"scripts/raspberry-mcp/ha-states/policy.json","sha256":"ed9c7af71d04990dbb2c9cbe6026bf26ad786d352c8d7056862863c528419be2"}]} -->
## Indicadores técnicos do painel Sistema

Em Saúde, mostre uma vez, em ordem de importância, os estados atuais de servidor, conectividade, Node-RED, backups, alarme, MCP e Bitwarden: pendências, servidor, serviços, backups, os quatro comandos do host e PC com confirmação e, por último, Codex e RTX. Cada medida aparece uma vez: o valor atual no saguão e a história na aba de detalhe. Servidor abre com as rotinas e concentra históricos e medições. Rede e backups conserva horários, IP local e externo, evidências de restauração e unidades que sustentam os conectores. Baterias tem aba própria; celulares ficam no painel nativo Manutenção porque o repositório é público. O Node-RED fica verde pelo binary_sensor de runtime (running) e vermelho pelo incidente somente leitura escrito pelo watchdog: um sensor problem desligado fica cinza mesmo com cor. O resumo Tuya mostra só a contagem em Serviços; o nome do aparelho e os relógios ficam em Rede e backups.

Tempo segue uma regra: evento passado em relativo, agenda futura com data e hora, duração em total e desde quando pelo last_changed do estado. O horário de uma execução (rotina, backup) vem do timestamp da própria execução, nunca do last_changed, que um reload do HA zera; a cor é o resultado da última tentativa. Plano automático do Node-RED (o ar de emergência) aparece como status observado de fora pelo pacote do HA, com a regra em vigor, o último pico e o último acionamento; os limites ficam numa macro que o teste do Node-RED compara com a política. Relógio que o produtor publica como nulo fica oculto por condição not com state null, avaliada no servidor; o frontend desenha null como data zero.

A ocupação da swap é uma leitura de capacidade. O alerta usa baixa RAM disponível contínua e PSI corroborado em janela válida no mesmo boot, com baixa confirmada por nova janela. PSI e amostras ausentes preservam a incerteza. O guardião e a retenção removem temporários ou sessões elegíveis, deixando o kernel devolver páginas liberadas. O MCP expõe separadamente as unidades locais de transporte e o estado da sessão do Bitwarden; teste funcional exige uma leitura pelo cliente correspondente.

Use o cabeçalho compacto, os badges nativos da Home e os cartões de uma camada para Saúde. Coloque as pendências antes das seções de serviços e backup para que apareçam na primeira tela do celular. Resultado anterior de backup ou restauração deve aparecer junto da validade publicada pela fonte.

Use o horário da amostra do firmware para avaliar se as flags atuais de limitação estão recentes. Se o produtor não fornecer esse horário, mantenha a leitura atual indeterminada. O Home Assistant pode manter o mesmo valor projetado entre consultas. A temperatura da CPU tem relógio próprio, e os bits aderentes do firmware descrevem o histórico.

A regra publicada exige ativação no escopo correto para avaliar juntos o coletor ativo e as projeções do Home Assistant.

Os avisos de firmware usam a amostra do gatilho. Se a versão carregada do sensor crítico omitir a causa, use apenas os bits ativos da mesma amostra válida. As duas automações de aviso admitem recarga individual por ID. Leituras ausentes ou vencidas não confirmam recuperação.

A aba Zigbee usa scanned_at do mapa de cobertura. Mostre a idade do sinal apenas quando o valor do dispositivo coincidir com o mapa. Um reporte retido pode repetir uma medição antiga. Uma lacuna de medição isolada não confirma queda do dispositivo.

<!-- /memory-record -->

<!-- memory-record {"id":"catalogos-bilingues-dos-produtores-de-notificacao-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/NOTIFICACOES_PADRAO.md","sha256":"631b3c235b9d947b4ca01b62ee8e9edc234d4f965974de802475bbfea8c4da8d"},{"file":"nodered/tools/test-notification-format.mjs","sha256":"c2f3d7338e503b316792092e6c1f1148eca5855bdcc345c0e625975385d30fe1"}]} -->
## Catálogos bilíngues dos produtores de notificação

Os produtores compõem título e mensagem em pt-BR e inglês em passos visuais de apresentação que recebem os fatos das etapas de decisão. Os hubs recebem pt-BR como texto principal, severity e translations.en e escolhem a versão pelo papel do destinatário. Diagnósticos operacionais do catch podem usar copy_kind e copy_facts para o catálogo visual do observador. A macro nativa do Home Assistant é gerada do mesmo mapa, funciona sem o Node-RED e mantém o watchdog independente. Comandos silenciosos, remoções de avisos e anúncios do hub de voz ficam fora desse contrato de texto. O histórico registra translation_missing quando é necessário usar o fallback.

<!-- /memory-record -->

<!-- memory-record {"id":"avisos-de-resultado-da-climatizacao-remota-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-21","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"a53eb45fa1ac4deaadbe2a659d187befaaccefe78264801364269ba7d8452a61"},{"file":"nodered/tools/functions/vehicle-primary-remote-command-dispatch-guard.js","sha256":"9d13bc36dd25586870cc6eb302d18f002045715d079d611e589fc5642f98d0d1"},{"file":"nodered/tools/functions/vehicle-primary-remote-command-monitor.js","sha256":"e1d70cf465dc20a9a98413acb6658e35045fbeb6d3bf2a9ef845ff101e586fb1"},{"file":"nodered/tools/install-notification-hubs.mjs","sha256":"2b40289b7a8763235303b15e944909c39a97c722106ecd9968a391889852df53"},{"file":"nodered/tools/test-vehicle-primary-dashboard-controls.mjs","sha256":"195353d20f1467b5d6a9993a939ac4c0db87536f993527d8ebfd335b196474a2"}]} -->
## Avisos de resultado da climatização remota

No fluxo revisado, `climate_on` e `climate_off` enviam o resultado móvel aos dois papéis de moradores. A confirmação usa estado final `accepted`, etapa `confirmed` e horário válido do retorno do Bluelink. O estado do motor tem uma leitura e um horário próprios. Falhas preservam o motivo e o aviso persistente do painel. A confirmação segue somente ao celular. Os testes usam o mesmo caminho até o terminal dry-run, sem envio ou comando físico. A implantação e a entrega natural exigem evidência própria.

<!-- /memory-record -->

<!-- memory-record {"id":"anuncios-da-alexa-e-evidencia-por-alvo-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"73f773cafcc3c784a263ad03d6c2b4145b63764235ef3e2c2f3cc4d5a9fc593d"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"cc6357db2752064861897abbb3bfc5552733759b6a9d80400b44a252e85ac908"},{"file":"nodered/tools/test-external-lighting-target-result.mjs","sha256":"d0e2f1ccc13ba567ec6dcf9867f5df8b2017d257ceeb3e3662edccd70474a4fc"},{"file":"nodered/tools/test-notification-hubs.mjs","sha256":"92ad8dab3339ba50d2aabb0a8bf714bdf16c9c23112b6182f6d25cd3e4623dd5"}]} -->
## Anúncios Alexa e evidência por alvo

O aviso de voz no pôr do sol vem do resultado fechado por alvo da iluminação. Ele informa quais alvos confirmaram e cita os que falharam, relataram estado oposto ou ficaram sem confirmação. O comando do amanhecer e o fechamento de operação anterior ao reinício permanecem silenciosos. O hub Alexa consulta o serviço de voz configurado e o estado do alto-falante correspondente quando identificável. Duas observações consecutivas da mesma falha abrem um incidente persistente para o proprietário. Uma observação inconclusiva mantém o incidente aberto e a recuperação confirmada dispensa o aviso. As notificações do Home Assistant alimentam a observação existente no MCP. O aceite do serviço não comprova a reprodução de áudio.

<!-- /memory-record -->

<!-- memory-record {"id":"observacao-limitada-de-temporarios-do-host-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":"docs/RASPBERRY_PI_SYSTEM_HEALTH.md","sha256":"310524dc930e8f53239142e6219dc1ca57f1211978a910b3fda81ffab4da62d5"},{"file":"scripts/storage-maintenance.sh","sha256":"e189a7574aa1e0e38d778eec16c88952b950feb162f03ba101ebab43eeaeec6d"},{"file":"scripts/raspberry-mcp/runtime-source/storage-maintenance/route.mjs","sha256":"a07e73e827199526fe037b957d803c1b244fdd51a4b766f1180cdd6991764244"},{"file":"scripts/raspberry-mcp/collection-budget.test.mjs","sha256":"2a60f664dbc1240b48a689c3ae771951919b5ed68424f810ad5bf3c20deca3ae"},{"file":"homeassistant/tools/raspberry_pi_health.py","sha256":"12cb6167a50d45de9866b89b6bc90a60111cbdccddd29e98f997a60b27166773"},{"file":"homeassistant/tests/test_storage_maintenance_metrics.py","sha256":"8284cc1165be997ad0f1d89abd430e6c17cd73adbc27d721d3ca14e4f52baf68"},{"file":"nodered/tools/install-storage-visual-policy.mjs","sha256":"33f9418ebb90c62261d4bc1c573389054a11c52a5623f1e927d1d4d12bc43cf0"},{"file":"nodered/tools/test-storage-health-flow.mjs","sha256":"6f039e2a5b92141364e15756d505da8723a4f1858921fd441121faed225e8261"}]} -->
## Observação limitada de temporários do host

Reutilize o relatório do Storage Health para medir blocos alocados em escopos temporários fixos do sistema de arquivos principal. Limite a inspeção por tempo, quantidade de entradas, profundidade e quantidade de candidatos. Ignore links simbólicos, montagens e o checkout. Publique totais, cobertura e horário original da amostra. Medições parciais representam limites inferiores. Sugira revisão somente se pelo menos 500 MiB persistirem nos mesmos candidatos em amostras comparáveis separadas por pelo menos 24 horas. A observação vence em sete horas.

Mostre a mesma observação no painel Sistema e na leitura de armazenamento do MCP. No alerta crítico de capacidade existente do Storage Health, uma revisão confirmada acrescenta a orientação de pedir verificação direcionada ao MCP e aprovar eventual limpeza separadamente. Preserve os canais existentes de celular do proprietário, aviso persistente no Home Assistant e o intervalo de repetição. A observação não autoriza limpeza.

<!-- /memory-record -->

<!-- memory-record {"id":"home-assistant-sidebar-title-override-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"homeassistant/configuration.yaml","sha256":"9c4777bf6e07bc37131a1b14bf98946ae205c1bc5417b324476b4c77e5df6d7e"},{"file":"docs/DASHBOARDS.en.md","sha256":"1ea2bbb17ea7e36247ae57fdc402f03298cfd46aaf492a8ea1ffb713ef40a078"}]} -->
## Sobrescrita de título da barra lateral do Home Assistant

O registro do painel em YAML fornece o título da barra lateral na inicialização. Um administrador pode aplicar o título correspondente em tempo de execução pela [API de painéis do frontend](https://github.com/home-assistant/core/blob/2026.12.2/homeassistant/components/frontend/__init__.py#L878-L915), usando `frontend/update_panel` com apenas `url_path` e `title`. A sobrescrita persiste e tem precedência sobre o nome registrado. Confirme o título efetivo com `get_panels`. Depois que o YAML atualizado for carregado, enviar `title: null` remove somente a sobrescrita do título e restaura o padrão registrado.

<!-- /memory-record -->

<!-- memory-record {"id":"vehicle-lock-reminder-silent-stall-pt-br","category":"ARCHITECTURE","kind":"PROJECT_DECISION","last_verified":"2026-12-16","evidence":[{"file":"nodered/tools/functions/vehicle-lock-reminder-watchdog.js","sha256":"572f604c66cc5e632fd797c4941439e3ce99342f47da995d772f87afd4c700bd"},{"file":"nodered/tools/functions/vehicle-lock-reminder-lifecycle.js","sha256":"1ec237581bcc9c46a71614194e1982c7728bd88db6626dfe8f7d8841b2b93068"},{"file":"nodered/tools/test-vehicle-lock-reminder-flow.mjs","sha256":"adf2406521db5ffd6294af66bf1503dc4ad2f30ba952a2e9be953e425d891633"}]} -->
## Detecção de parada silenciosa do lembrete de travamento

A disponibilidade do runtime e um índice de erros vazio no MCP não comprovam a execução da decisão agendada. O observador global verifica um recibo próprio da agenda e uma sonda passiva pelo caminho de leitura do cache e decisão do lembrete. A sonda termina antes de alterar a pergunta pendente ou pedir um comando. A resposta comprova somente que o fluxo responde. O frescor do Bluelink e a entrega no celular exigem evidências próprias.

<!-- /memory-record -->

<!-- memory-record {"id":"node-red-automation-boundary-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-26","evidence":[{"file":".codex/instructions/node-red.md","sha256":"8b77251be84d5d0448a8a5db474d72b69862ee9afd2aa5d88b6e7ef59e81c26c"}]} -->
## Decisões visíveis nas automações de serviços e servidores

O projeto escolheu nós nativos do Node-RED e decisões visíveis para automações da casa, dos serviços e dos servidores. Um programa separado em qualquer linguagem dividiria a política entre o editor e o host. O registro de exceção identifica a inviabilidade técnica no fluxo, o chamador, o contrato e os limites do auxiliar mínimo. A regra canônica está em `.codex/instructions/node-red.md`, na seção “Fronteira canônica de dados e decisões”.

Ao transferir uma rotina do worker para o fluxo, teste os nós gerados com os recibos originais do executor. Inclua adiamento, duplicação e evidência vencida. Mantenha apenas um produtor ativo em cada estado intermediário e os arquivos sem aprovação fora dos volumes em uso.

A revisão independente ocorre em threads separadas de agentes. O parecer técnico por si só não satisfaz a admissão protegida. Confira a identidade delegada e o escopo antes de iniciar a contagem do prazo do plano.

Mantenha a revisão independente fora do fluxo e da conta autora. Confira as duas concessões antes de preparar o plano. Preserve as reservas em interrupções e exija o recibo durável correspondente antes de retomar após a atualização do próprio orquestrador.

<!-- /memory-record -->

<!-- memory-record {"id":"cctv-live-dashboard-through-nvr-pt-br","category":"ARCHITECTURE","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"docs/SEGURANCA_CAMERAS.en.md","sha256":"d95abc39b21175faa3aa030f39e94f1d0000f14a41cea31d50db2da126d26d49"},{"file":"homeassistant/dashboards/seguranca.yaml","sha256":"0631f09418dc96cd73ee9193433df6ef9e5621fe538b24432a9892781c632da9"},{"file":"homeassistant/tests/seguranca_dashboard.test.mjs","sha256":"be76644955d52640f58656275867452b16c94c616dc8ed3ea55e200817c6bb8d"},{"file":"nodered/tools/install-cctv-monitor-flow.mjs","sha256":"a687067904bacb75053bc085ffbe08420e30576d58cb92cec22274f062f9f411"}]} -->
## CFTV ao vivo pelo NVR e pelo go2rtc embutido

O painel de segurança lê todas as câmeras pelo NVR, nunca direto delas, com entidades Generic Camera e o go2rtc embutido no Home Assistant. Ele repassa por WebRTC sem transcodificar e só abre RTSP enquanto alguém assiste. O mosaico usa o fluxo secundário H.264 (`camera.cftv_NN`). A vista individual usa o fluxo principal H.265 (`camera.cftv_NN_hd`), que o navegador decodifica. A integração ONVIF foi descartada porque mantém só perfis H.264. A conta do NVR tem só visualização ao vivo e reprodução, e o snapshot CGI a recusa, por isso as entidades não têm URL de imagem estática. Painéis em modo storage exigem hífen no `url_path`. Eles são publicados com `lovelace/config/save` a partir da fonte YAML, então não registre os mesmos caminhos em `configuration.yaml` enquanto as cópias storage existirem. Entidades Generic Camera nunca ficam indisponíveis quando um canal cai, então a aba `monitoramento_cftv` do Node-RED alerta a partir das entidades nativas Ping (ICMP) do Home Assistant `binary_sensor.cftv_nvr_online` e, opcionais, `binary_sensor.cftv_NN_online`, criadas pelo proprietário para o endereço ficar fora do Git. Os canais só são julgados com o NVR confirmado online, um `off` só conta enquanto o estado ao vivo do monitor de Internet comprova a rede local, e `unknown` nunca abre nem fecha incidente. As abas de mosaico seguem o desenho dos painéis Casa e Sistema: vista em seções com títulos e grades mostradas por media query em `visibility`; a vista individual e Gravações usam `panel`, com a proporção do cartão escolhida pela tela para o vídeo caber sem rolagem. Gravações reproduz uma hora do NVR por `camera.cftv_reproducao`, Generic Camera cujo endereço RTSP `cam/playback` é um modelo sobre `input_select.cftv_reproducao_camera` e `input_datetime.cftv_reproducao_inicio`; um vídeo aberto mantém o horário, então o player é recriado por condicionais por câmera e pelo botão Assistir. O proprietário decidiu que administradores e uma pessoa autorizada veem Gravações; `visible` só esconde a aba, porque o HA não tem permissão por entidade, e ids de usuário ficam fora do Git. Os canais são agrupados por área: 01–03 área externa, 04–08 área interna (08 Área Gourmet, incluída em 22/12/2026); um canal novo precisa do bloco, da vista individual e da opção em Gravações, que os testes do painel conferem a partir de uma lista única. Veja `docs/SEGURANCA_CAMERAS.md`.

<!-- /memory-record -->

<!-- memory-record {"id":"slot-noturno-e-horario-do-recibo-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-27","evidence":[{"file":"nodered/tools/install-git-backup-flow.mjs","sha256":"1ebdf5ce38f36b9a927712dc1d2b3324bf447efe6aa7ec115ec9f271a3fdd8a7"},{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"aefcf76f4567495a3d712b935765e12f7acf9e11c430ad0bdfc51da7898608f4"},{"file":"nodered/tools/test-daily-host-update-flow.mjs","sha256":"28c0e7eaf86483d8eb1df0f5343be20715072d5191ae8a5beb904fadef862608"}]} -->
## Slot da madrugada e horário do recibo de auditoria

O horário real do Inject pode chegar após o milissegundo agendado. O gate do Git confere o disparo dentro do minuto previsto, um recibo correspondente e recente e o fim da janela de cópia. Encaminha o slot canônico e o reserva uma única vez, após sucesso do Git ou adiamento que permite só a cópia. O recibo npm legado recupera a contagem com horário de observação desconhecido. A releitura não vira observação recente nem substitui um inventário manual com data.

<!-- /memory-record -->
