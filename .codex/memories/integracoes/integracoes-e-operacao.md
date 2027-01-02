<!-- lang: en -->

# Integrations and operations

## Primary vehicle / Kia UVO

The local `vehicle_primary` integration, wake and refresh interval, and trip
entities are intentional. Confirm the current IDs in the configuration before
connecting them to an automation. Consult
`docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md` for current versions and
implementation details.

Manual and automatic wakes share a coordinator and the minimum interval in the
code. Keep scheduling on that coordinator. Significant movement can request a
refresh. Physical actions require additional evidence.

Node-RED alone schedules real `vehicle_primary` wakes. Home Assistant's
`kia_uvo` coordinator still queries the cache every 15 minutes to publish the
entities, with periodic force refresh disabled. When the Brazilian backend
returns a rate limit, progressive backoff ranges from 15 minutes to six hours.
Polls, wakes, and delayed cache reads make no new calls until the deadline.
Coordinator instances recreated by setup retries share this state and honor the
same deadline. The dashboard and automations require telemetry age as evidence
and keep old cached data distinct from current state.
An HTTP 403 rejection uses this same backoff across all endpoints. Optional trip
history must propagate the rejection even when the upstream library logs it and
returns normally. Internal republication must never reopen the same arrival
stage or produce a loop of calls.
Node-RED synchronizes the Home Assistant deadline even after a restart and
automatically turns on the restricted engine bypass during an API outage.
Recovery turns off only a bypass activated by the automation. A manual selection
that is already on stays on.
In library 4.27.2, generic token refresh lacks support for the Brazilian
client's attributes and bearer format. The local layer adapts that contract and
prevents a `5091` during refresh from triggering a full login during the same
attempt.
Scheduled, manual, recovery, arrival, and movement requests converge on
persistent Node-RED state. The healthy interval is 30 minutes with both residents
home and 15 minutes when someone is away or `near_home`. A confirmed failure also
uses 15-minute recovery, even with both residents home. That interval at home
applies only to recovery. With both home, automatic wakes pause from 00:00 to
05:59. A manual command can override cooldown and the nighttime pause while
still respecting a call in flight.

The return from `public_bindings.call` proves only that Home Assistant accepted
the request. A wake is confirmed when the vehicle's semantic timestamp advances
after the request and within the 20-minute causal window. The last cache query
time provides insufficient evidence. Later passive data remains valid for
parking and telemetry. It cannot mark an old or failed wake as successful or
turn the card green. The dashboard shows the time since the last wake request
and the time until the next cycle or retry separately. The no-data alert is
anchored to the start of that continuous wait. A second resident transition or a
new attempt cannot replace elapsed time with an attempt count or send the
20-minute message early.

On the Brazilian backend, a wake calls `/ccs2/carstatus` and telemetry follows
from `/latest`. HTTP 200 proves acceptance only when the envelope contains
`retCode=S` and `resCode=0000`. Publication may take longer than the initial
25-second wait. In that case six cache-only checks cover the following 150
seconds, renewing authentication before each read and sending no additional
wakes. Unloading the config entry cancels pending checks and history tasks so
the old instance cannot continue making parallel queries.

Refresh failures notify `mobile_primary` and the Home Assistant notification
panel with the class, endpoint, and stage. Deduplication uses the class plus
endpoint, suppressing identical repeats and alerting on a real change. Semantic
success clears old details and removes the persistent notification.
`integration_unavailable` specifically means that `kia_uvo.update` is absent
because the integration entry failed to load. Stale data, incomplete readiness,
and an accepted wake without new telemetry provide insufficient evidence for
that failure class.

Updates use `scripts/kia-uvo-safe-update.mjs`. `check` prepares and verifies the
new version in staging. The authorized Node-RED cycle can pass a merged and
audited candidate to the promoter. Installation requires an empty Git index, no local edits in the integration,
backup, preserved local changes, runtime validation, and rollback. The shared
reader prefers the native Marketplace record and falls back to HACS only if the
native file is absent. The legacy installer stays blocked for native records
pending review of shared rollback. Correcting the reader alone cannot prove a
full audit or authorize replay of failed receipts. See the
[update runbook](../../../docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.en.md).

## Moni Mobile and security_panel

The canonical Moni Mobile integration code is publicly available under the MIT
license, with SPDX headers on Python sources.
[`gabrafur/moni_mobile_home_assistant`](https://github.com/gabrafur/moni_mobile_home_assistant)
This monorepo keeps the YAML package and operational helper. HACS installs the
runtime integration directory, which Git ignores. Keep a single source of truth
for that code. See the current
[Moni Mobile integration guide](../../../docs/INTEGRACAO_MONI_MOBILE_INTELBRAS.en.md).

The extraction preserved the YAML schema and endpoint-based `unique_id` to
avoid duplicating the existing entity. The command code must stay text to
preserve leading zeros. In the observed legacy protocol, command authentication
uses that code. Username and password remain part of the configuration contract,
though the implemented stage sends neither. Verify the current code before
expanding or removing those fields.

The TCP client is intentionally synchronous and must stay in executor jobs.
The wire protocol requires AES-ECB with a fixed key and a fresh two-byte token
per connection. Keep credentials, tokens, and decrypted payloads out of logs,
as they can contain private events and zones. Status reads recognize the observed
partition bytes and offer a textual fallback. A valid response outside both
formats yields `unknown`. When a command is accepted, the entity publishes an
optimistic state, which polling later reconciles.

Distributions must pass unit tests, hassfest, and HACS Action with all checks
enabled before a release. Since Home Assistant 2026.3, new custom integrations
ship icons in `custom_components/<domain>/brand/`. The former
`home-assistant/brands/custom_integrations` PR route is legacy. Update smoke
tests require explicit physical-action authorization before they can arm or
disarm `security_panel`.

## MQTT credentials

Use `scripts/rotate-mqtt-password.mjs` to change MQTT credentials together
across consumers. Follow `docs/MQTT_CREDENTIAL_ROTATION.en.md`: the new user
coexists with the old one until every consumer has moved.

## Host storage

- Measure again before attributing growth to Docker. Logical sizes, shared
  layers, and filesystem changes measure different things.
- Legacy Storage Health requests and the manual button remain observe-only.
  Keep the legacy script's default cleanup categories unselected.
- The Node-RED schedule has an explicit, separate build cache route. It accepts
  immutable private records corroborated by two local sources and unused for
  30 days, with a limit of 32 records or 2 GB and one dispatch per 24 hours.
  Use exact IDs only. The scope excludes rollback images, volumes, backups,
  and databases.
- Keep the preview and receipt. An uncertain outcome requires reconciliation
  and blocks redispatch. Pruning may keep some entries for dependencies, so a
  logical selection cannot guarantee physical bytes reclaimed. Wait before
  another attempt.
- Lock contention before the cache executor starts returns 75 and defers the
  same request. This refusal means nothing dispatched. An uncertain result
  leaves the marker blocked for reconciliation and prevents replay.
- The operational source is `docs/RASPBERRY_PI_SYSTEM_HEALTH.md`. Verify tests
  and installation independently of the first scheduled cycle.

## Bluetooth, Matter, and power

Follow `docs/BLUETOOTH_MATTER.md` and `docs/CONTROLE_ENERGIA_HOME_ASSISTANT.md`
for Bluetooth, Matter, D-Bus, or power control changes. Confirm any privilege
expansion, host access, or physical action.

<!-- memory-record {"id":"permissoes-npm-e-retomada-de-imagens","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"Makefile","sha256":"d0d99cf1c5b3b87cad3ce2db3bfe01c9a9035c0aa1dffc4449d952de6e9def38"},{"file":"scripts/docker-auto-update.mjs","sha256":"f8500bb6a5071a183dfad5fb8b4d6857d2c5e9c9f135f96e8cf13f6dd8a3105f"},{"file":"scripts/docker-auto-update.test.mjs","sha256":"b542171f84ce32adc6f152f58c3584a40e9f731986630e0b1b26b1747480fa64"},{"file":"scripts/update-repository-dependency.mjs","sha256":"79c40b41e2f806b538a08264d03e838ddaa039f17e010d5b7d14e2eb73252a80"},{"file":"scripts/repository-dependency-update.test.mjs","sha256":"b7db7e9a286e73a4502ce206f06c5a7c013dcc885b0b081519f6348162eeb7d7"},{"file":"docs/CONTAINERS.md","sha256":"86d8c8e6ec43799de879f394633fd63b23f85e7339537fd1c39387dec247ab9a"},{"file":"scripts/docker-update-recovery.mjs","sha256":"13f033adbb46f0e7bedbea8947031fba819fd7ef9292763006e3069c7ad5610c"},{"file":"scripts/docker-update-recovery.test.mjs","sha256":"deae763f743f075a1aace8788bec8088684574b2371e1def32dc8708c7541e38"},{"file":"scripts/container-readiness.mjs","sha256":"4fccca5d38a54ec51738f69b6e1958fae747809c42806b024dfff18e6de52d7d"},{"file":"scripts/portainer-readiness.test.mjs","sha256":"5c20ad6f666c1c1ae57603c99fefa60bb763fb56aa9c43cc37432c03bf1b14de"},{"file":"scripts/process-repository-dependency-update-request.sh","sha256":"bbc64010ecec51dc3d2cd8ca5e874bc54063831adea47c7e9a053ad230994162"}]} -->
## npm permissions and image update recovery

Public package installations must remain readable across distinct host and
Node-RED users. Validation targets and the dependency installer set umask 022
for npm ci. The installer restores the caller's private umask even on failure.
Image validation that fails before service recreation must restore only the
Compose candidate it wrote and preserve concurrent edits. On resumption, compare
the image ID actually running in the container with the desired ID, even if the
Compose digest already matches the channel. An updated file alone cannot prove
deployment.

After recreation, every changed service must confirm readiness before the Git
backup. Failure or interruption retains a private recovery record and blocks
further reconciliation until human review. Leave data that might have been
migrated at its current version and retain images from a failed attempt. Services
without a probe or healthcheck are blocked before recreation. The worker runs
unprivileged. Gates that depend on private root state, such as the reviewed
Zigbee restore runtime, must use a readable projection, here the Docker tag,
and fail with a static reason. Reading the 0700 pin directly caused EACCES and
`reason=unclassified`. Keep a consistent snapshot of private state in addition
to the recovery record.

The recovery record uses the worker's private directory and keeps the lock for
legacy records or temporary records from an interrupted run. After readiness it
syncs a private receipt before removing the active record, keeping shared
directory permissions intact.

On the Raspberry Pi, the dependency worker preserves the request and records residential_heavy_work_deferred once per pending ID before claiming work. Repeated polls leave the receipt stable. Direct updates also defer before mutation. Audit and dry-run remain available. Successful backups alone cannot authorize an installation on this host.

If the Docker startup marker is missing, the Zigbee2MQTT readiness check can use the current process’s open log created since container startup. It still requires MQTT confirmation. Explicit stopping or missing proof blocks readiness.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-otp-somente-manual","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"homeassistant/custom_components/icloud/manual_auth.py","sha256":"a8c7100346d79a46d68b06819829999b1dca034c3113e882e57e8483ef875d2f"},{"file":"homeassistant/custom_components/icloud/config_flow.py","sha256":"b2e91c19a3f5ebbb1a0d792b74dba8eaa3c1fa8264b311cd9ca539819e9753dc"},{"file":"homeassistant/tests/test_icloud_manual_auth.py","sha256":"45ee7330688031a186f50ee5997e40e0f9199d668a48712d59dd398e481e13c6"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"0d3d77222df1cf3a8c8813d5fb91d59474d7ca1287bd2c5095b3cd2ceedb76f4"},{"file":"homeassistant/tests/test_icloud_silent_recovery.py","sha256":"a4f886c95782b44afabd6d5c009b580145454de9faf9a42b10488860f5af07e7"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/__init__.py","sha256":"a6bd4bfa538f034b4d9ced253680a9484e62489bfc84e7bc3e683674592df3fd"}]} -->
## iCloud OTP only on explicit request

The local adaptation preserves the native domain, config entry, and session.
Confirmed expiration allows one native SRP attempt with the configured password
and `pause_2fa=True`. A separate Store writes `primary_attempted` before the
effect. Restart alone keeps it set. Confirmed expiration of a previously valid
session whose last recovery token passed a later cycle, or a complete
authenticated setup, closes the recovered incident. A token rejected right after
issuance stays in the same incident and triggers no second login. Accepting only
the token or failing during load leaves the marker set. The layer blocks the
`request_2fa_code` fallback and automatic SMS even when the library calls them.
A challenge after the attempt waits for the Home Assistant interface. Requesting
a code still requires an explicit action. Opening the repair or providing an
invalid OTP sends no additional code. Preserve `.storage` and saved trust. The
repair closes only after complete setup, loaded platforms, and no remaining
challenge, for that entry alone. Revalidate the contract against the candidate
Core and pyicloud image.

During polling, a confirmed device service rejection is intercepted before the
native password form. The persisted attempt uses the configured credential and
preserves the client if recovery succeeds. Another rejection triggers no repeat
login. OTP, terms, and transport errors provide no authorization for the attempt.
The regression exercises native `keep_alive` in isolation without network
access. In Core 2026.12.1 the native setup retry creates a replacement service
that also goes through the gate and skips a repeat password login.

A location refresh can authorize renewal of the saved token. The flow persists
separate intent before the effect. An uncertain response or known OTP challenge
suspends renewal. Only complete authenticated setup clears the marker. Preparing
the screen for a challenge still awaiting delivery requires explicit form
submission and leaves code delivery manual.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-retry-de-transporte-no-setup","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"homeassistant/custom_components/icloud/__init__.py","sha256":"a6bd4bfa538f034b4d9ced253680a9484e62489bfc84e7bc3e683674592df3fd"},{"file":"homeassistant/custom_components/icloud/setup_retry.py","sha256":"b7cf4c5b39f2e0eeeb483c557486bea3cb46bed8d445abe76575dda125381e8e"},{"file":"homeassistant/tests/test_icloud_manual_auth.py","sha256":"45ee7330688031a186f50ee5997e40e0f9199d668a48712d59dd398e481e13c6"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"0d3d77222df1cf3a8c8813d5fb91d59474d7ca1287bd2c5095b3cd2ceedb76f4"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/native_bridge.py","sha256":"e5df0aa18ee10899b30952897e0bb4e5a2f337a38a04934fb2590a793d366e9e"},{"file":"homeassistant/tests/test_icloud_cached_transport.py","sha256":"8afe9be6fcfd7c094eaa3a03d00a8152ce72d47afea32fe4d7f345efe3b71868"}]} -->
## iCloud setup transport retry

Typed DNS, connection, and timeout causes, including ones wrapped by pyicloud,
become `ConfigEntryNotReady` during setup and use native backoff. Token validation
intercepts transport failures before the library's catch and preserves
`PROBE`/`VALID`. Contention defers work while keeping a temporary checkpoint
distinct from expiration. Keep-alive waits for the next cycle. The transport
path gives no authority for a primary login or OTP. Confirmed expiration uses
the documented saved-password attempt. Unknown cases, uncertain delivery, and
challenges after that attempt receive no automatic retry. Test concurrency,
persistence before the effect, restart, and absence of OTP.

<!-- /memory-record -->

<!-- memory-record {"id":"alexa-kids-polling-compartilhado","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-28","evidence":[{"file":"scripts/alexa-media-safe-update.mjs","sha256":"6cc79ac7b6c1b3bd529dd123c85cc9f6858220d157cf68c5d3c41aac778576ac"},{"file":"homeassistant/tests/test_alexa_media_amazon_kids.py","sha256":"43ad1af343a56824d14e3b5a0ab8b12cfda4eb0d4b2dfc70482763bbc2dcde1e"},{"file":"docs/DEPENDENCY_PROVENANCE.md","sha256":"02d87837c0eff3f0e5cfedeb4583d6c6e0f06acf764a36eff6f02d87d82074b2"},{"file":"scripts/integration-repository.mjs","sha256":"44d69bef13f4a22c44c7b11dc6ade64136aed394ca30c985bec0bc1f104b623e"},{"file":"scripts/integration_repository.py","sha256":"32f5d3a032e0b20cd19a9a4ca50744b722567c6f8aac529262029a5860d24afb"},{"file":"scripts/integration-repository.test.mjs","sha256":"eb1906a9e9b917141c2680cf007e4715e41ffe835d42e1b1584c050a8632f2e4"},{"file":"scripts/integration_repository_test.py","sha256":"0189925d6680d0c7caa7423d680e19a955876f0daf447a36b74b35a2f345f7c5"}]} -->
## Amazon Kids and the Alexa coordinator

`AmazonKidsState` maintains shared state per account and schedules polling every
five minutes for the sensor, switch, and select. `AmazonKidsSensor` reads that
state, disables individual polling, leaves `alexa_entity_id` undefined, and
registers a callback with automatic removal. A binary sensor joins the general
coordinator only if `alexa_entity_id` is available and the entity is enabled.
The updater contract requires preserving the upstream license as
`LICENSE.upstream`, checking its integrity, and recording the version, commit,
and tag object in the provenance manifest. Checkout and runtime reconciliation
still need verification. Before installation, the updater runs the Amazon Kids
regression against the candidate with `candidate_amazon_kids_behavior_test_failed`
as the failure code. It checks public memory against staging and the next
metadata over the committed Git tree. During pending activation, the live copy
can contain earlier memories. The gate uses the public validation code from
the same Git snapshot as the evidence. This memory cites the test so a release with identical behavior and
updated source files can pass. The manifest carries the declared version.
`async_start` schedules a background query and returns without waiting for the
network. Later platforms initialize only devices with unknown state and
revalidate selection under the lock. `async_stop` cancels that instance's timer
and pending tasks. The tests exercise the actual `async_refresh` with simulated
APIs and verify a single timer, no repeat reads of known states, initialization
of new targets, concurrency, startup without waiting for the network, and
cancellation on unload. Mocking the entire function would leave those contracts
untested.

The record adapter prefers native Marketplace and permits fallback to HACS only
when the native file is absent. Invalid schema, ambiguous identity, and an
unconfirmed installation block the operation. The backup stores only the selected
integration's record. Recovery requires Home Assistant stopped and uses a
disposable environment from the same image, without network or capabilities. It
restores only that record and preserves later changes to other integrations. An
unexpected installed version, schema change, or concurrent write blocks restore.
Isolated tests verify those refusals, preservation, and atomic writes. A household
rollback still requires its own evidence.

The test supplies the synthetic login status and a distinct login error type so the candidate exercises the actual polling logic.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-compatibilidade-antes-da-imagem","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"homeassistant/custom_components/icloud/device_owner.py","sha256":"bb8d52a2283eb2f33ba1826fd2c1bb585d7829d9099b15349ea9399cf78433b4"},{"file":"homeassistant/custom_components/icloud/upstream.json","sha256":"a939f8e47c9542a4f7458faf5c6fbd42537bb0f7499c358935db408711ff28d1"},{"file":"scripts/custom-integration-compatibility.mjs","sha256":"50c2fc2a70d15f4caf9b41e3f45d1ab2124fe518a9b7eeea370db5aa2075b38e"},{"file":"scripts/icloud-image-preflight.py","sha256":"aa13167c23936defb89fdad07460249cd38600d2fa7ecaa74b0b209a602c29aa"},{"file":"scripts/custom-integration-compatibility.test.mjs","sha256":"9ce569cc70da59087e632fb00271f8c75e17815cdca4606939a4d843c9172cdf"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"0d3d77222df1cf3a8c8813d5fb91d59474d7ca1287bd2c5095b3cd2ceedb76f4"}]} -->
## iCloud compatibility before image promotion

The iCloud adapter requires an allowlist of Core versions and a hash of the
native constructor. Before promoting an image, the updater tests compatibility
and pyicloud in isolation without household configuration. An unknown version
blocks promotion unless all native iCloud files other than translations match a
source in `REVIEWED_NATIVE_SOURCES` and pyicloud matches the version reviewed
with that source. Dry-run returns `not_checked`. The overlay manifest uses a
pyicloud range that covers only reviewed versions, because Core reinstalls any
unmet exact requirement in the container. The preflight holds the exact mapping
per Core version. The checker sets its own limits when there is no memory cgroup.
After restart, proof requires the current nonce and revision, with Home Assistant
running. `entry_waiting_user` reports incomplete setup and leaves OTP, Apple
recovery, and synchronization unconfirmed. The guard allows the regular attempt
with the configured password when permitted. OTP remains manual. Preserve upstream,
license, trust, and `validated_compatibility`.

<!-- /memory-record -->

<!-- memory-record {"id":"kia-restored-baseline-after-uncertain-promotion","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2027-01-01","evidence":[{"file":"scripts/kia-uvo-baseline-reconciliation.mjs","sha256":"a5052cf3053754cece559f777a6c46bfdab5d399c15a2698ebbaa208148f2b46"},{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md","sha256":"3f623d2ecc1a76c04e7183666bdb4c0c752f5a8ace5f5ef8abf4bbc4600e59d0"},{"file":"scripts/kia-uvo-baseline-reconciliation.test.mjs","sha256":"f02e5c215979d6ca0cf29ee0ff51d049807f94ed38d05bba3066ea3322f920a8"}]} -->
## Restored baseline after an uncertain Kia promotion

A `failed` promotion with unknown effects leaves rollback unconfirmed. A
different candidate can proceed only with a temporary root attestation of the
current state, an exact archive of the receipt, and a fresh check of files,
integration record, and loader before applying. The attestation preserves the
historical result, keeps pending applying, publication, and cleanup states
blocked, and skips replay of the terminal candidate. Only a receipt whose stage and
effect say `runtime_not_attempted` lets the same candidate be tried again, after five minutes and doubling up to one hour. Deferrals before the new
application preserve the old receipt. Installation still goes through the normal
promoter with backup and rollback. A native Marketplace record requires a reviewed
installation adapter and cannot reuse the legacy HACS rollback. Inventory includes
all upstream files, including icons with `@2x` in their names and branding, and
retains size limits, stable identity, and rejection of unsafe links and names.

<!-- /memory-record -->

<!-- memory-record {"id":"heartbeat-deadline-e-registro-duravel","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-08","evidence":[{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/README.md","sha256":"ba16546dab4be6a63d69f2f90cd104a44f97db8bfad23e47399588c72e0305c7"},{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/webhook.py","sha256":"73322b6321338ab1e1736396df406a84ba7fd41fc37a9fb169ad327bb544c6a2"},{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/history.py","sha256":"721b3621f01152f4fa396c2025076a34630294375e1606f976d0166f7413b7da"}]} -->
## Heartbeat deadline and durable record

The transport deadline covers only part of process startup and persistence. The
unit needs finite headroom to record its result. The documented drop-in limits
runtime to 30 seconds and keeps the 10-second transport deadline, CPU quota, and
no-retry policy. A service manager timeout can leave an uncertain intent without a
category. Keep that send unclassified and avoid replay. New scheduled cycles are
separate observations. An accepted HTTP result proves provider acceptance only.
An inactive oneshot service between cycles is expected. A change to headroom
alone leaves root cause and recurrence unverified.

<!-- /memory-record -->

<!-- memory-record {"id":"zigbee-backup-nao-comprova-queda","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"nodered/tools/install-zigbee-recovery-flow.mjs","sha256":"df02ec8c614f8eb4d0a394071d651fec325b930a3cd80d348adbbd21561f3bd7"},{"file":"nodered/tools/test-zigbee-coordinator-recovery.mjs","sha256":"84df6f0a0a6b55fe0ee79a8c12cbb1a7d0cdf62f29321c6300ebd439566e6102"},{"file":"scripts/zigbee-coordinator-recovery.mjs","sha256":"671d351091e18dd5fed428a14a451ea28df6991f911520d86604b436ae41f645"},{"file":"docs/ZIGBEE_COORDINATOR_RECOVERY.en.md","sha256":"0bd41fae272ba768570086d1ad5d5780b7b969bd7c7c4801775192d300173e95"}]} -->
## A failed Zigbee copy is insufficient evidence of a network outage

A snapshot blocked by `snapshot_not_healthy` or `maintenance_active` without an
outage, empty database, or radio error remains local diagnostic information and
preserves the last good copy. An unexpected copy failure has its own alert. The
outage alert requires network evidence. Recovery gates and receipt persistence
still apply. Alert deduplication uses a persistent key separate from the failure
count because branches with cloned messages can overwrite shared state. A
synthetic reset clears only the two test keys, and replay never writes a
household request.

A request may still be within its 90-second validity while telemetry exceeds the host limit of 300 seconds. Compare observation and execution times, uptime, radio errors, network identity and device counts. Verify the last good copy separately and reproduce the timing boundary with synthetic data.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-recuperacao-autorizada-no-refresh","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-17","evidence":[{"file":"nodered/tools/install-people-location-refresh.mjs","sha256":"b308e823d6dd2939cbc3c704131c0c03916452c9bc7751a8a50e22eebe8261b8"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/native_bridge.py","sha256":"e5df0aa18ee10899b30952897e0bb4e5a2f337a38a04934fb2590a793d366e9e"},{"file":"homeassistant/custom_components/icloud/manual_flow.py","sha256":"63bce8023abb5d3ee6e0f5091c3b0f34f56d4d58a79a2016dcade81b4e55605f"},{"file":"homeassistant/custom_components/public_bindings/icloud.py","sha256":"ef8e20ec360ab626256f8c1d8b4de01877faeea5c1b64d308305f4876c7277fd"},{"file":"homeassistant/tests/test_icloud_saved_session_recovery.py","sha256":"ab073a22fa3bd85400b581a0cc2f295f3e83ea63784b2ac1231ada18aca73ae4"},{"file":"homeassistant/tests/test_public_bindings_icloud_recovery.py","sha256":"bb77db3e4e0698b584b83d2dc1808bb8022c08f436dc3c1369edee3cbd7d4607"}]} -->
## iCloud recovery authorized by location refresh

The canvas sends `recover_session=true` only for the iCloud effects of the two
logical resident roles, after normal gates and outside dry-run. The binding
pins the account and removes the intent before the downstream call. Recovery
renews the saved token and reloads the entry once. A missing token uses only
the existing separate saved-password budget. An additional Store persists
`attempted` before renewal and keeps the attempt consumed after an uncertain
response or restart. Complete authenticated setup can clear it. A known
challenge returns `ICLOUD_OTP_REQUIRED` without sending a code. The manual UI
prepares the challenge only on explicit form submission. A per-entry lock keeps
both residents from renewing the same session concurrently. Isolated tests prove
acceptance of the token without password or OTP, persistent waiting for a code,
later rejection, and absence of replay.

<!-- /memory-record -->

<!-- memory-record {"id":"executor-peer-origem-de-inicializacao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-08","evidence":[{"file":"scripts/raspberry-mcp/task-list-row-errors/derive.py","sha256":"2819c4f451d682bdb3a184d2553a489e48c398b6d9707f89b3302fbb685bfecf"},{"file":"scripts/raspberry-mcp/task-list-row-errors/test_derive.py","sha256":"ca7f68f56e5b535a1530dbea001bc430635efc61588a0a119bdf1d88339d1411"},{"file":"scripts/raspberry-mcp/runtime-source/task-control/task_control.py","sha256":"725ad9ee3d7fbea6decd4585505d90b6ca9b5d33605b5303dca7d6ba006c85db"},{"file":"scripts/raspberry-mcp/runtime-source/task-control/test_admission_projection.py","sha256":"c4eb001e7154f4327e7eac4b9afaa13d316bda35a27ffa30aeb7425f59e883f5"}]} -->
## Task executor enrollment and per-row errors

Task executor enrollment pins the unit that started it. If the executor starts
from a different source after restart, the attester omits the boot proof. The
persistent policy stays valid, but creation, submission, and metadata fail closed,
and listing distinguishes `closed_peer_unconfirmed` from `closed_expired`. The
projection also distinguishes legacy transport, revocation, and disablement.
Missing peer proof leaves expiration unconfirmed. Compare the process unit with
its enrollment before renewal. A single registered thread with missing daemon
metadata keeps the listing complete. The global error reflects only the
collector, and per-thread gaps appear in `row_collection_errors`. Replacing an
adapter module requires re-pinning the policy, enrollment, and proof in the same
transaction using the same observed peer.

When a root-sealed v2 task grant is installed, it replaces the legacy policy
and uses its own deadline. An invalid v2 file or mismatched marker closes the
route and blocks fallback to the legacy policy.

<!-- /memory-record -->

<!-- memory-record {"id":"revisao-proativa-e-backup-com-trabalho-em-andamento","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-28","evidence":[{"file":"docs/GIT_BACKUP_NODERED.en.md","sha256":"7a51c231ae8f4dfb26ea55cd49f9a563ec8385c63d290fa016e824046c957ba2"},{"file":"docs/raspberry-mcp/reference/notifications.md","sha256":"1a9b297e0adfd82f6d736c5f14a16e073d41489e563004de7c8d7d7b518b6787"},{"file":"scripts/flow-delivery-gap.mjs","sha256":"0e4a95dd528020ec385422c068a4945cdd6a2e874df9bc5a743a72989cf4646d"},{"file":"scripts/git-backup-scope.conf","sha256":"ae7994c0a31b198ced0e9af5b9da789c7ba4347aaa69fb3bf9d997436dc56623"},{"file":"scripts/git-backup-scope.test.mjs","sha256":"4b4f9e03c28e86a81cf19308463652088f7a9d37226e89ee1ed7e8f6ac7654a1"},{"file":"scripts/git-backup.sh","sha256":"dbc55413c3c671627f47b584477164debe45bd987274895fdcf1050f048be63e"},{"file":"scripts/limits-headroom.mjs","sha256":"e661589bb094af1150408ee776996d487891de408527810d167849d7a5b7223b"},{"file":"scripts/proactive-maintenance-review.mjs","sha256":"871fde6b2d01483e6fe1ef2818af8ee719571c9cc5f30315508a8fd78ff8c8e6"},{"file":"scripts/proactive-maintenance-review.policy.json","sha256":"16977757dd4d34cced28b190f486b60e8516c063b5364c52a8d75c1f50ddf1b4"},{"file":"scripts/proactive-maintenance-review.test.mjs","sha256":"1bdd4ac38fa428154284a2527a98824b7944828fdb3b0b46a882aba3c4966f52"},{"file":"scripts/raspberry-mcp/codex-account-status/raspberry-codex-account-status@.service","sha256":"bb66cd72b82a5bb24c616995f00971491549f6066ed06a88201d761c9fac90c0"}]} -->
## Proactive review and backup with work in progress

The versioned policy schedules proactive maintenance review. It writes
deduplicated recommendations to a private record and announces changes through a
private notice with a stable ID, written to the operational notice queue that the
notification collector reads. Existing event routes and notification tools carry
this notice. It stays outside Home Assistant, so it produces neither a frontend
entry nor a push. The owner receives a separate, deduplicated notification only
when a listed-priority finding passes its deadline unresolved or a human decision
is requested. Only catalogued policy actions run automatically. Nightly backup
commits service-written state locally. On Raspberry Pi, pending commits stay local. A bridge request succeeds with publication=pending in the log, the external bundle carries those commits and updates proceed. Callers without a bridge request get validation_busy (75). Changes to interactive authoring paths in the
scope file are excluded only from commit preparation and stay intact for the
author to publish. A backup with only deferred changes succeeds if no commits await publication. New files that
fail the scanner are also excluded. A finding in a tracked in-scope file still
aborts the backup. Since 2026-12-05 the review also checks current negotiated by
the power supply, undervoltage and kernel disk or USB errors, the weekly trend in
slow disk reads, Zigbee signal per module, and headroom against publication size
limits. Since P2 and P3 never reach the owner on their own, the weekly summary at
09:00 Brasília time on Sundays reports outstanding items and near misses. The
arrival-context and canonical-location tests stay in the authoring scope so a
backup cannot separate test changes from their evidence hashes.

When main was published from another machine, the Git backup adopts it by moving only the branch reference and the index. It never writes a live file. Paths changed by the release stay out of staging, in a private ledger, until activated. A live file that matches neither version is also held. Neither GitHub nor the external copy has it, only the local reference refs/backup/live, and the proactive review reports it as P1 after three days. An open Git operation or a missing or invalid ledger stops the backup. Never delete the ledger, because it prevents reverting the release.

If cron and the remote operator have different home directories, a direct account probe can report the wrong subscription. When the account socket unit is installed, query the fixed service as its designated client. Check the service user and a fresh broker receipt separately from task enrollment. A transport failure is a collection gap. Never retry against the caller’s daemon.

The maintenance notice uses sorted offline Zigbee device names to refresh the same notice after partial recovery. Ordering and elapsed time alone do not trigger a new delivery. For a light already marked out of service, check the persisted Node-RED episode and the last radio contact before escalating. A later contact invalidates the old exclusion.

The binding of the Eva executor comes from the result of `raspberry-eva-tasks-peer`,
never from the proof of the old, disabled connector, which opened a false P1.

Since 23 December 2026 the review also compares the published flows with the ones
Node-RED has active and opens a P2 finding while they differ. A commit on GitHub
does not prove a deployment. It never deploys anything.

<!-- /memory-record -->

<!-- memory-record {"id":"fragilidades-apos-reinicio-e-marcadores-presos","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"scripts/systemd/raspberry-startup-lock.service","sha256":"1d44724086ee70773603d8d43fd8ebbb10b395d032f0cc65926c8e8669361ef3"},{"file":"scripts/raspberry-mcp/shared-lock-identity/derive.py","sha256":"402022a3d1274f3c0f44eb71b007139dc446e8327a3ea8a8b14c690136ff2729"},{"file":"scripts/docker-build-cache-maintenance.py","sha256":"6a59ad612a60077af86e25ba62d82e4a217409acf8bc8e94bed2904432d7ec7f"},{"file":"scripts/process-storage-maintenance-request.sh","sha256":"251c08505c9c38669fd720a2fd3559268bf3509edc312958c112186590a6207b"},{"file":"scripts/process-host-memory-guardian-request.sh","sha256":"cf512f028b2147eae9e02157a886e48b51d4f450095463e232dc04155e36e370"},{"file":"scripts/raspberry-mcp/nodered-container-identity/derive.py","sha256":"c01054689a999c51f24610d229a5486cd751a96560f6bc21e70792eb4c10dcdd"}]} -->
## Restart failures and stuck markers

Sealed policies pin shared lock identity. A lock created in tmpfs changes
identity on each boot and causes dependent reads to fail closed with a lock
identity error. The public validation lock now uses a persistent file bind
mounted over the same path at boot, and each policy needs a one-time update to
its pinned value. Node-RED administration also pins the container address,
stabilized by a private Compose override with a static address, and the exact
container identity. Each recreation, including an image update, requires a
one-time rebind before administration responds again. Recreation also invalidates
the directory pins for native session cleanup (`session_cleanup_recovery`). The
hourly drift checker reports both cases. A busy lock can block token revocation
at the end of an apply. The root-owned session cleanup timer closes its own
session through the native route within 10 minutes. An uncertain deploy blocks
new effects until root-sealed reconciliation, which preserves the receipt's
existing status. A diagnostic for a prepared authorization that expired before
execution describes that expired plan. Current access is a separate check. In
the storage worker, a processing marker warrants an alert only while the durable
receipt indicates possible dispatch. A refusal before dispatch closes the
request without replay, and read-only reconciliation clears a marker with no
pending work. The memory guardian retains bounded history of terminal results
because each request overwrites the single result. The diagnostics startup lock
in `/run` also changed identity on each boot and blocked all maintenance plans
and applies under a generic gateway error. It now uses a persistent bind-mounted
file as well. The maintenance core database cannot tolerate external readers
during an operation, and reading an absent ID yields `unknown`. It also counts
slow disk reads and locks per day, writing only when a read is slow.

<!-- /memory-record -->

<!-- memory-record {"id":"luzes-da-casa-pelo-mcp","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2027-01-01","evidence":[{"file":"scripts/raspberry-mcp/ha-lights/broker.py","sha256":"c63b359c8bdfe0411c75179c114bd423b8f208e17ab9667b774528f6e509d05f"},{"file":"scripts/raspberry-mcp/ha-lights/policy.json","sha256":"96865b2780477fb186046b6dff543c7784cda6b6f273812149d77064bfdf4c33"},{"file":"scripts/raspberry-mcp/ha-lights/lights-route.mjs","sha256":"0a20555b0f315acb974d246bd7cd21eef34a6105ac5846745d6ca5bb7a5eab90"},{"file":"scripts/raspberry-mcp/ha-lights/overlay.py","sha256":"990ff744a2dc9628737624ff7a6d2d2cb55a02531898c3b6d265d540734522f5"},{"file":"docs/raspberry-mcp/reference/household-lights.md","sha256":"87dbdce7002fef2a2d0e3be263c2108f9b465c419cd2c981dea84de0a20ef1b7"}]} -->
## Household lights through MCP

For an infrared AC missing from climate results, check `related_controls`
and list buttons with `ha_entities_read`. Dashboard MQTT commands alone
create no HA entities. Verify discovery against the button inventory.
A press timestamp cannot confirm physical state. Never retry a display toggle.

Eva controls the house through the root policy broker at the owner's request
since 2026-11-20. `ha_lights_read`/`ha_light_set` cover registered lights.
`ha_actions_read`/`ha_action_run` cover air conditioning, PC shutdown, and a
single gate pulse. `ha_entities_read`/`ha_service_call` cover other devices such
as TV, climate, blinds, vacuum, and locks within a closed list of domains and
services. Each `climate.*` row from `ha_entities_read` always includes reported
temperature (`current_temperature`) and the set temperature (`temperature`),
with `null` when the device does not report a value. It also includes the last
set value stored by `sensor.termostatos_ultima_temperatura_ajustada`
(`last_set_temperature`, useful while the device is off) and a few short
readings. The broker denies Raspberry shutdown and restart, as well as direct
control of the gate relay, which only Node-RED actuates. Each command is recorded
before dispatch, rate-limited per hour, and followed by a read of actual Home
Assistant state. Unconfirmed or uncertain results are never redispatched. Home
Assistant administration and automations are outside the scope. The broker uses
a dedicated local-only, nonadministrator Home Assistant account token and denies
administrative services and APIs. The maintenance interface gate pins the
frontend entry so the route is served by the private content module. New tools
appear after reconnecting the tunnel. A recent Recorder write can reflect a mode change alone. Report value duration
separately from sample age, which remains unknown without a timestamp.
Check `temperature_comparison` for the HA target and report
`physical_confirmation=not_confirmed` explicitly even when the target matches. Since 2026-12-04
the route accepts broker responses up to 1 MiB. Under the old 32 KiB limit, a
full `ha_entities_read` page failed at the connector with `lights_response_limit`
although the broker responded. Since 2026-12-05 the broker denies the Zigbee
pairing window (`switch.zigbee2mqtt_bridge_permit_join`) by the owner's decision.
Other SMLIGHT coordinator switches, including automatic updates, remain
controllable.

<!-- /memory-record -->

<!-- memory-record {"id":"root-helper-preserva-modo-das-politicas","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-08","evidence":[{"file":"scripts/codex-model-reconcile-root.py","sha256":"afa89a01efed09c95aa285835498c4d5a93513b4cca9ce7f42483c4da8d459f5"},{"file":"scripts/codex-models.test.mjs","sha256":"523e2aa2b3efd4eaa2c43012b3dbc375156699f9537b13eadfad43eb575e6e83"},{"file":"docs/raspberry-mcp/reference/task-control.md","sha256":"fddaa85cfabe5e0011cba9957b447e92a8c0addfb4fc6cf0b8d6f16f6315babc"}]} -->
## Sealed policy modes and the event worker

Root helpers that rewrite sealed policies must preserve the original mode with
`fchmod`. `os.open(..., mode)` under `sudo` applies umask 027 and writes 0640.
The repair policy reader requires exactly 0644. The wrong mode reduces
`maintenance_capabilities` and `codex_repair_*` to generic broker denials. The
event worker is one of the four managed sources in the client package.
Installing it outside the registered package lifecycle revokes client continuity
and blocks all event delivery to Eva. A new worker route requires a newly
registered package and a cutover by Eva.

<!-- /memory-record -->

<!-- memory-record {"id":"ancora-de-continuidade-fixa-politica-de-tarefas","category":"CONSTRAINT","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"docs/raspberry-mcp/reference/component-repair.md","sha256":"1575aae6f2d73664c0afe2fb21d2064bbeffca7bd9eb1f72a17971e438f29d7d"},{"file":"scripts/raspberry-mcp/maintenance_diagnostics.py","sha256":"cdaf8d6ba3d2c932dc78dacbbf52b7e5ccc9e3e004857bb5baa7a6545f2103ca"},{"file":"scripts/raspberry-mcp/core.mjs","sha256":"f3e476b7e4027c68b4e987d12798c93714033e34e46fa33d2dfe13c9863f69d2"}]} -->
## The continuity anchor pins the diagnostic service list

The task policy pins the hashes of `core.mjs`, `diagnostics-server.mjs`,
`evidence-server.mjs`, and `maintenance_diagnostics.py`. The continuity anchor
pins the task policy. Only the event worker and repair policy are client leaves
that can be re-pinned. Expanding the services available to `service_diagnostics`
or `log_summary` requires approved reenrollment of the anchor. Keep the route
inside that pinned contract. `operations.SERVICES` also controls restart and
must exclude read-only services.

<!-- /memory-record -->

<!-- memory-record {"id":"margem-de-io-na-manutencao-do-cartao-sd","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-03","evidence":[{"file":"scripts/raspberry-mcp/maintenance-io-budget/README.md","sha256":"72075e1f2b369cb2dfd514287d46f4151e86c9b062be861ce1663c3a41c6372d"},{"file":"scripts/raspberry-mcp/maintenance-io-budget/test_maintenance_io_budget.py","sha256":"629a61e4082cca0f660e9b83f7f8ec0ba45efd2b2685da5e9e966e4e11bfeeaa"},{"file":"homeassistant/tests/test_command_line_maintenance_headroom.py","sha256":"aee4616ec9eae246715401de85ac266e77814e936de86af8efc2b6a79dbcbaa2"}]} -->
## Collector I/O headroom during SD card maintenance

The SD card uses the mq-deadline scheduler, which serves RT and best-effort
before idle. While images are pulled and containers restart, periodic host
oneshots with `IOSchedulingClass=idle` and Home Assistant `command_line` helpers
stall for one to two minutes at interpreter startup. Host collectors use
versioned `zz-maintenance-io-budget.conf` drop-ins, with best-effort priority 7
for former idle units and `TimeoutStartSec=45`. Installation uses `daemon-reload`
and leaves services running. Each Home Assistant `command_line` declares an
explicit `command_timeout` of at least 8 s, or at least 20 s when its interval
is 30 s or longer. Each helper still owns its network deadline, and Home
Assistant prevents overlapping runs of the same entity.

<!-- /memory-record -->

<!-- memory-record {"id":"duet-paridade-de-diagnostico-com-os-dots","category":"IMPORTANT_DISCOVERY","kind":"VERIFIED_FACT","last_verified":"2027-01-02","evidence":[{"file":"scripts/raspberry-mcp/remote-edge/edge.py","sha256":"a834c76e3e2e4322b02397f181647eac89b37b9ea1c277b26b23964a887c9ef3"},{"file":"scripts/raspberry-mcp/portable-http/gateway.py","sha256":"82dd853a5ce55a2ac892f388d52e5777342e7e1f4fc5df854058f4000ac8373d"},{"file":"scripts/raspberry-mcp/remote-edge/test_parity.py","sha256":"3e11271aadec885310115ffc0453dd293f8660872ef8eae41f9eccba7b51b80f"}]} -->
## Claude Duet reads the same diagnostics as the Dots

The ChatGPT Dots (Eva) and Claude reach the same MCP socket and server. Only the
allowlists differ: `DIAGNOSTIC_TOOLS` in the edge (per identity) and in the
gateway (a single restricted key). A tool released on one side only leaves the
other assistant without the reason for a failure. `test_parity.py` requires a
decision for every Dots tool. Each layer must wait longer than the one behind it;
otherwise a slow source becomes a generic 504 and closes the session. A full page
of `ha_states_read` can exceed 256 KiB because the answer carries a text copy and
a structured copy.

The documentation snapshot can lag behind the active catalog. Use test_parity.py --dots-stdin with just the current connector tool names to check for additions or omissions. Compare results from both clients at the same observation time separately.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-no-claude-pela-porta-443","category":"IMPORTANT_DISCOVERY","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"scripts/raspberry-vault/vault_edge.py","sha256":"a3eb13c795fd1153ad0871009c6c1bc133c50cbcb1b15f0c2fa91076d06cccde"},{"file":"scripts/raspberry-vault/install.py","sha256":"c4911484216d573541a1aa64aaab660040145ee518bad7539683c40911e77003"},{"file":"scripts/raspberry-vault/tests/test_vault_edge.py","sha256":"0c52319838f6c7bc7066219f8c3cc73a49252c8de80d07b6ffe9c9dff6c1553a"},{"file":"scripts/raspberry-vault/vault_broker.py","sha256":"ae980e2ac1fb5e44923c98f12025fafbb3c06d15d050a842761b18e4ff750939"},{"file":"docs/raspberry-mcp/vault.md","sha256":"6eb72a8feef2882f0d4f48f641d72b5c1b94404e89405b76c8072b85669006c2"}]} -->
## Raspberry vault in Claude over port 443

The Raspberry vault (Bitwarden) reaches ChatGPT through the OpenAI tunnel and
Claude through a dedicated OAuth edge. The residential edge still offers only
read tools. Custom Claude connectors can reach only port 443. A URL with a
different port (8443) yields "Não houve resposta desta URL" (no response from
this URL). Funnel already serves the residential edge at `/` on 443, so the
vault edge is mounted at `/cofre`. Funnel removes the mount prefix and appends
the rest to the target. The setup also mounts the three OAuth discovery paths
with `/cofre` inserted (`oauth-protected-resource`, `oauth-authorization-server`,
and `openid-configuration`), and the edge rewrites the authorization form action
to `/cofre/authorize`. That keeps login on the vault edge. The vault edge has
its own user, port, token storage, and password with authenticator. It reuses an
installed copy of the residential OAuth code, rebuilt on each vault upgrade. To
record who locked the vault, the broker distinguishes the ChatGPT tunnel and
Claude edge by socket UID (`claude_uids`), independent of request arguments.
Plan a Claude route for each new assistant integration from the start.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-reconciliacao-de-pasta","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/raspberry-mcp/vault.md","sha256":"6eb72a8feef2882f0d4f48f641d72b5c1b94404e89405b76c8072b85669006c2"}]} -->
## Reconciling a change to a personal folder

A personal folder edit can reach the server before the CLI fails to interpret
the response. A cache read can then show the previous folder. The broker forces
synchronization and compares the complete item with the approved change before
reporting success. A consumed plan requires a new preview before proceeding
after a partial failure. Personal folder deletion uses the exact ID and name,
preserves items, and requires the ID to be absent after synchronization to
confirm the effect.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-busca-sem-pasta","category":"CONSTRAINT","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"docs/raspberry-mcp/vault.md","sha256":"6eb72a8feef2882f0d4f48f641d72b5c1b94404e89405b76c8072b85669006c2"}]} -->
## Coverage of searches for items without a folder

The broker identifies items without a folder by an absent or null `folderId`.
The first page requires successful synchronization and a complete read.
Continuation pages use the same in-memory observation even after the vault
changes. Collection failure or cursor expiry leaves the count unknown.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-cli-troca-atomica-de-geracao","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-22","evidence":[{"file":"scripts/raspberry-vault/update-root.py","sha256":"fa1ce1d986e7c6a05064f11c3b4d8ad7035afa417e0f02eeae35cd7689c556ff"},{"file":"scripts/raspberry-vault/install.py","sha256":"c4911484216d573541a1aa64aaab660040145ee518bad7539683c40911e77003"},{"file":"scripts/raspberry-vault/tests/test_update_root.py","sha256":"bdbb1fd5a7da9c4de861883972f701fffddb6c9dfa88aa15cbe7835034fde36f"},{"file":"docs/raspberry-mcp/vault.md","sha256":"6eb72a8feef2882f0d4f48f641d72b5c1b94404e89405b76c8072b85669006c2"}]} -->
## Vault CLI updates by generation

The CLI updater applies the reviewed minimum dependency versions and can rebuild
the same CLI version. Each call resolves the `cli-current` pointer to one stable
generation before opening the CLI. The switch uses an atomic link and preserves
previous trees. A failed version or lock-state check restores the previous
pointer and confirms recovery while the broker keeps running.

The private Node updater uses GNU tar with -xJf. On Debian, keep xz-utils installed explicitly. For node_extract_failed, verify the xz executable on the worker PATH and run the isolated NodeArchive test before requesting another update.

<!-- /memory-record -->

<!-- memory-record {"id":"roteador-leitura-fisica-indeterminada","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2027-01-01","evidence":[{"file":"scripts/raspberry-mcp/router/broker.py","sha256":"1f3e15732d231f8d514452d647ebd08934e857e07a638975b8b86837dbc9d1d6"},{"file":"scripts/raspberry-mcp/router/test_broker.py","sha256":"1df1b816ab5cf5fdb9830bf03c55890b224feef5e74161e23d1938ee98dc5693"},{"file":"homeassistant/tools/router_status.py","sha256":"63a2839a05fde7341636ff14bdfb2dc15d5cdf84010be415846f718f785d2c93"},{"file":"docs/raspberry-mcp/reference/router.md","sha256":"28f62da23155b7515e27b09ea1b75642dae0942b938aade1b351991a1da53724"}]} -->
## Contradiction in the router port table

When the physical table shows all ports down during a connected WAN session,
the broker returns unknown link states and explains the contradiction in
`ports_coverage`. When the discrepancy is limited to WAN, it preserves other
port observations. Home Assistant keeps the physical count unknown while any
port is indeterminate.

A WAN read requires an explicit firmware value and a valid sample. An absent or
indeterminate field leaves outage status unconfirmed. When rereading a cached
sample, preserve its original timestamp to distinguish collection resuming from
a WAN reconnection.

<!-- /memory-record -->

<!-- memory-record {"id":"bluelink-range-and-fuel-observation","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-22","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"a53eb45fa1ac4deaadbe2a659d187befaaccefe78264801364269ba7d8452a61"},{"file":"homeassistant/tests/test_vehicle_primary_consumption.py","sha256":"161b5b283d5ad787fa2fa83791a56d290711ec221d4f9c39611043507256d314"},{"file":"homeassistant/tools/vehicle_primary_pbev_range.jinja","sha256":"a760e8d98eff35b08f36b38377b6e47f9f60ce8dd72343f993892366e1172c30"},{"file":"homeassistant/dashboards/vehicle_primary.yaml","sha256":"7ad6d838d4f52cbd0616d405accbf886c31931f9e706df44b239921f25a8811a"},{"file":"homeassistant/tools/vehicle_primary_measured_range.jinja","sha256":"cb29dd5d105b0a08b70a6fcd14753626b8fa8cf06fc1d9a7e36f1989a02ad3a3"},{"file":"homeassistant/tools/vehicle_primary_bluelink_window.sql","sha256":"47ef6346ab79ff788f0019bc089453f3f4186668e7f8cbdbe5fb8ed6f9c16607"},{"file":"homeassistant/tests/test_vehicle_primary_measured_range.py","sha256":"6d1f8a7e132e12e5db738f4d652832a00d90c2fd76acd3b70ee9bbaf76e8b7e0"},{"file":"homeassistant/www/vehicle-range-card.js","sha256":"0972d04baa3446fdd8d4af30a06718506421a9a019372d07dff8ee596dda5686"},{"file":"homeassistant/tools/vehicle_primary_range_inputs.jinja","sha256":"7a636dca4c03fe463faffe068ab918acfb6f397458cb9761942537a7b89ff006"},{"file":"homeassistant/tools/vehicle_primary_range_snapshot.jinja","sha256":"21e1c1bb836f84a0695a089fb8631ef82ec8dabc1c22bfd63f3aec51b51952d8"},{"file":"homeassistant/tools/vehicle_primary_range_status.jinja","sha256":"b02b95d642c07b492f369a4276ed3ea22f5c678de5ddf2081ca809ee68616974"}]} -->
## Bluelink fuel and range from one measurement

The Brazilian CCS2 fuel sensor carries the tank percentage and range from one response in a single Recorder attribute with the provider measurement time after applying the same clock correction as the native update sensor. Older rows without this evidence cannot contribute to the paired estimate. Count repeated cached responses once. The nominal tank is 50 L. Preserve the provider range and require independent, verifiable fuel consumption before showing a separately calculated range.

An official PBEV reference can be shown as a separate laboratory-based range when the model year is verified. If the trim or fuel is uncertain, keep separate bounds by fuel across the documented city/highway scenarios. The Home Assistant Template helper uses the existing MCP exposure review.

The overview labels the provider range and the multi-version PBEV reference separately. When verified fuel consumption is missing, the independent range is explicitly missing. The legacy range-derived model is a separate diagnostic; a complete pair alone is insufficient because it also requires at least five samples over a ten-percentage-point fuel span.

For automatic range, use the odometer and fuel percentage in each raw Bluelink response. The indexed gauge history locates candidate rows. A rise of at least ten percentage points starts a new window, except after a gauge dip that no driving explains (worse than 3 km/L) and that comes back within 6 h: that reading is a provider glitch and is discarded. A new tank starts from the consumption of the previous ones, which counts as 30 L of evidence, and its own distance and liters weigh in from the first reading. Do not bring back a minimum drop nor use the new tank alone: over nine tanks (08 to 12/2026) the new tank alone missed by a median 22% after ten points and 50% after five, because the gauge stays at 100% for the first kilometers, while the blend missed by a median 7% to 8% (by 8% to 13% within the latest tank). The first tank ever uses 7.5 km/L. A change of fuel shows up gradually. Refuse a reading outside 3 to 20 km/L with a 5 L tolerance. This is a gauge estimate, independent of provider range. Dashboard photos are for comparison only. Bind the raw data entity privately when configuring the SQLite Recorder helper. Fuel, provider range and odometer shown or used by indicators come from the Node-RED coherence gate (`leituras_carro`, `sensor.vehicle_primary_*_checked`), never from a raw report that contradicts the others.

The refill forecast uses distance per calendar day including parked days, the current gauge window and the median positive pre-fill level from at least two refills. Require seven days of history without an odometer reset. Keep the legacy per-trip model separate in Details. The audit view separates provider and report times for both readings. For clients that omit attributes, use the range inputs companion sensor. Keep the summary within the 64-character MCP scalar contract.

Keep one restored range snapshot without an availability gate. Only a strictly newer valid provider observation replaces its value, inputs and computation time. The dashboard and MCP projections read that same record. Age starts at the provider observation, never at SQL processing or HA reporting. Keep stale and pending distinct from an empty history. Both refill dates use this snapshot. Show the detected refill from start_time in the Home Assistant time zone even when refill_time has no forecast. The snapshot accepts SQL `ready` and `insufficient`; the latter also needs the checked odometer to agree. The stored efficiency, distance and liters are enough to undo the blend, so the consumption brought from earlier tanks needs no field of its own. Reloading or editing the helper loses the record and the learned consumption: it restarts from 7.5 km/L, and `refilled` keeps the date taken from SQL until the next reading. A Home Assistant restart keeps the record.

<!-- /memory-record -->

<!-- memory-record {"id":"aviso-unico-por-tentativa-de-comando-remoto","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-17","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"a53eb45fa1ac4deaadbe2a659d187befaaccefe78264801364269ba7d8452a61"},{"file":"nodered/tools/functions/vehicle-primary-remote-command-monitor.js","sha256":"e1d70cf465dc20a9a98413acb6658e35045fbeb6d3bf2a9ef845ff101e586fb1"},{"file":"nodered/tools/functions/vehicle-primary-remote-attempt-open.js","sha256":"5d164ed2ea139b8579032585a3e1a5f73cb66516d51009b5f1b7d72f3841d80a"},{"file":"nodered/tools/functions/vehicle-primary-remote-attempt-ledger.js","sha256":"513eaf25ab6f16d849c752d1b69a1d2f3688046ccdf7540a5f8ef3752f6fe474"},{"file":"nodered/tools/test-vehicle-primary-dashboard-controls.mjs","sha256":"195353d20f1467b5d6a9993a939ac4c0db87536f993527d8ebfd335b196474a2"},{"file":"bindings/private-bindings.example.json","sha256":"f55db31a88dd2db6be670e35d4a85619167e4ae11f3e1a5d58d6fde1245b6db5"}]} -->
## One notice per vehicle remote-command attempt

A failed remote command reaches the Node-RED monitor twice: the integration publishes `failed` on the remote-command sensor and the blocking `public_bindings.call` returns the same error to the node that sent it. The integration redacts the provider action ID, and the public alias of the sensor exposes only command, error type, stage, reason, result stage, `updated_at` and, since 17/12/2026, `requested_at` (never `failed_at` or `accepted_at`; `public_bindings` reads its allowlist only when Home Assistant starts). The integration stamps `requested_at` at every `requesting` and keeps it through the failure of the same call. Correlate by an `attempt_id` minted before the call and carried on every Node-RED receipt; join the HA side only through its own attempt boundary (`requested_at`, key `command|requested_at`, or the alias transition into `requesting` while the attribute is absent) when it is the single HA attempt started while that call was in flight. Never join by time window, vehicle or text. The call nodes are observer-owned so the global observer does not add a third alert. A failed command result never means the vehicle is locked or unlocked.

<!-- /memory-record -->

<!-- lang: pt-BR -->

# Integrações e operação

## Veículo principal / Kia UVO

A integração local de `vehicle_primary`, o intervalo de wake/refresh e as
entidades de viagens são intencionais. Confirme os IDs atuais na configuração
antes de conectá-los a uma automação e consulte
`docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md` para versões e detalhes de implementação
vigentes.

Wakes manuais e automáticos compartilham o mesmo coordenador e o piso definido
no código; não crie timers paralelos. Movimento significativo pode solicitar
refresh, mas nunca serve sozinho como evidência para ações físicas.

O Node-RED é o único agendador de wakes reais do `vehicle_primary`. O
coordinator `kia_uvo` do Home Assistant continua consultando o cache a cada 15
minutos para publicar as entidades, mas não executa force refresh periódico.
O backend brasileiro aplica backoff progressivo de 15 minutos a 6 horas quando
retorna rate limit; durante esse prazo, polling, wakes e releituras tardias não
fazem novas chamadas. O estado é compartilhado entre recriações do coordinator
durante retry de setup, para que uma nova instância não burle o prazo. O
dashboard e as automações continuam tratando a idade da telemetria como
evidência obrigatória, sem promover cache antigo a estado atual.
Uma recusa HTTP 403 também entra nesse mesmo backoff em todos os endpoints. O
histórico opcional de viagens deve propagar a recusa mesmo que a biblioteca de
upstream a registre e retorne normalmente; republicações internas nunca podem
reabrir a mesma etapa de chegada nem formar um ciclo de chamadas.
O Node-RED sincroniza o deadline publicado pelo Home Assistant inclusive após
restart e liga automaticamente o bypass restrito do motor durante a queda da
API. A recuperação desliga somente uma ativação pertencente à automação; uma
escolha manual já ligada permanece ligada.
Na biblioteca 4.27.2, o refresh token genérico não conhece os atributos e o
formato de bearer do cliente BR. A camada local adapta esse contrato e impede
que um `5091` no refresh dispare login completo na mesma tentativa.
Agendamento, manual, recovery, chegada e movimento convergem no estado
persistente do Node-RED. O ciclo saudável usa 30 minutos quando ambos os
residentes estão em casa e 15 minutos quando algum deles está fora ou near_home.
Uma falha confirmada também usa recuperação a cada 15 minutos, mesmo com ambos
em casa; isso é exceção de recovery, não política normal de presença. Com ambos
em casa, wakes automáticos ficam suspensos entre 00:00 e 05:59. O comando manual
pode antecipar cooldown e pausa noturna, mas nunca atravessa uma chamada em voo.

O retorno de `public_bindings.call` prova somente que o Home Assistant aceitou
a chamada. Um wake só é confirmado quando o timestamp semântico do veículo
avança depois da solicitação e dentro da janela causal de 20 minutos. O instante
da última consulta ao cache não é essa evidência. Dados passivos posteriores
continuam válidos para estacionamento e telemetria, porém não podem transformar
um wake antigo ou falho em sucesso nem deixar o card verde. O dashboard deve
mostrar separadamente há quanto tempo o último wake foi solicitado e quanto
falta para o próximo ciclo ou retry. O alerta de ausência de dados ancora-se no
início contínuo dessa espera: uma segunda transição de morador ou uma nova
tentativa não pode substituir tempo decorrido por contagem de tentativas nem
antecipar a mensagem de 20 minutos.

No backend brasileiro, o wake chama `/ccs2/carstatus` e a telemetria vem depois
de `/latest`. HTTP 200 sozinho não prova aceite: o envelope precisa conter
`retCode=S` e `resCode=0000`. A publicação pode demorar mais que a espera inicial
de 25 segundos; nesse caso, seis rechecks limitados ao cache cobrem os 150
segundos seguintes, renovam autenticação antes de cada leitura e não emitem
outro wake. Ao descarregar a entrada da integração, tarefas pendentes de recheck
e histórico precisam ser canceladas para a instância antiga não continuar
consultando em paralelo.

Falhas do refresh notificam `mobile_primary` e o painel de notificações do Home
Assistant com classe, endpoint e etapa. A deduplicação usa classe mais endpoint:
repetições idênticas são silenciadas, mas uma mudança real gera novo aviso. O
sucesso semântico limpa os detalhes antigos e remove a notificação persistente.
`integration_unavailable` significa especificamente que o serviço
`kia_uvo.update` não existe porque a entrada da integração não carregou; dados
stale, readiness incompleto e wake aceito sem telemetria nova não provam essa
classe de falha.

Atualizações usam `scripts/kia-uvo-safe-update.mjs`: `check` prepara e verifica
a nova versão em staging. O ciclo autorizado do Node-RED pode encaminhar uma
candidata mesclada e auditada ao promotor; a instalação exige índice Git vazio, nenhuma edição local na integração,
backup, preservação dos deltas locais, validação de runtime e rollback.
O leitor compartilhado prefere o cadastro Marketplace nativo e só recorre ao
HACS quando o arquivo nativo está ausente. O instalador legado permanece
bloqueado para cadastro nativo até revisão do rollback compartilhado; corrigir
a leitura não comprova auditoria completa nem autoriza repetir recibos falhos.
Veja o [runbook de atualização](../../../docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md).

## Moni Mobile / security_panel

O código da integração Moni Mobile tem fonte canônica no repositório público
[`gabrafur/moni_mobile_home_assistant`](https://github.com/gabrafur/moni_mobile_home_assistant),
sob licença MIT, com cabeçalhos SPDX nos fontes Python. Este monorepo mantém o
package YAML e o helper operacional, mas o diretório de runtime da integração é
instalado pelo HACS e ignorado pelo Git; não reintroduza uma cópia rastreada que
possa divergir. O guia vigente é
[`docs/INTEGRACAO_MONI_MOBILE_INTELBRAS.md`](../../../docs/INTEGRACAO_MONI_MOBILE_INTELBRAS.md).

A extração preservou o schema YAML e o `unique_id` baseado no endpoint para não
duplicar a entidade existente. O código de comando deve permanecer texto para
preservar zeros à esquerda. No protocolo legado observado, a autenticação do
comando usa esse código; usuário e senha continuam no contrato de configuração,
mas não são transmitidos pelo estágio atualmente implementado. Confirme o
código vigente antes de ampliar ou remover esses campos.

O cliente TCP é síncrono por intenção e deve continuar em jobs do executor. O
wire protocol exige AES-ECB com chave fixa e token novo de dois bytes por
conexão; nunca registre credenciais, tokens ou payloads descriptografados, pois
eles podem conter eventos e zonas privadas. A leitura de estado reconhece os
bytes de partição observados e possui fallback textual; uma resposta válida que
não corresponda a esses formatos resulta em `unknown`. Depois de um comando
aceito, a entidade publica estado otimista e o polling posterior o reconcilia.

Distribuições devem passar testes unitários, hassfest e HACS Action sem checks
ignorados antes de uma release. Desde Home Assistant 2026.3, custom integrations
novas distribuem ícones em `custom_components/<domain>/brand/`; não abra PR em
`home-assistant/brands/custom_integrations`, que se tornou legado. Smoke tests
de atualização não incluem armar ou desarmar o `security_panel` sem autorização
explícita para a ação física.

## MQTT

Não altere credenciais manualmente em consumidores individuais. Use
`scripts/rotate-mqtt-password.mjs` e siga
`docs/MQTT_CREDENTIAL_ROTATION.md`: o usuário novo convive com o antigo até
todos os consumidores mudarem.

## Armazenamento do host

- Medir novamente antes de atribuir crescimento a Docker: tamanhos lógicos,
  camadas compartilhadas e variação do filesystem não são a mesma medida.
- Pedidos legados de Storage Health e o botão manual continuam somente
  observação; não selecionar categorias padrão do script legado para limpá-los.
- A agenda Node-RED possui rota explícita separada para cache de construção:
  registros privados, imutáveis, não usados há 30 dias, corroborados por duas
  fontes locais; até 32 registros/2 GB e um despacho por 24 horas. Usar somente IDs
  exatos. Imagens de rollback, volumes, backups e bancos ficam fora do escopo.
- Preservar prévia/recibo; resultado incerto exige reconciliação e nunca novo
  envio. A poda pode preservar parte das entradas por dependências: seleção
  lógica não é promessa de bytes físicos recuperados. Não repetir imediatamente.
- Contenção do lock anterior à entrada no executor de cache retorna 75 e adia
  o mesmo pedido. Não confundir essa recusa sem despacho com resultado incerto;
  este último conserva o marcador bloqueado para reconciliação, sem replay.
- Fonte operacional: `docs/RASPBERRY_PI_SYSTEM_HEALTH.md`. Testes e instalação
  precisam ser comprovados separadamente do primeiro ciclo da agenda.

## Bluetooth, Matter e energia

Mudanças de Bluetooth, Matter, D-Bus ou controle de energia devem seguir
`docs/BLUETOOTH_MATTER.md` e `docs/CONTROLE_ENERGIA_HOME_ASSISTANT.md`.
Confirme qualquer ampliação de privilégio, acesso ao host ou ação física.

<!-- memory-record {"id":"permissoes-npm-e-retomada-de-imagens-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"Makefile","sha256":"d0d99cf1c5b3b87cad3ce2db3bfe01c9a9035c0aa1dffc4449d952de6e9def38"},{"file":"scripts/docker-auto-update.mjs","sha256":"f8500bb6a5071a183dfad5fb8b4d6857d2c5e9c9f135f96e8cf13f6dd8a3105f"},{"file":"scripts/docker-auto-update.test.mjs","sha256":"b542171f84ce32adc6f152f58c3584a40e9f731986630e0b1b26b1747480fa64"},{"file":"scripts/update-repository-dependency.mjs","sha256":"79c40b41e2f806b538a08264d03e838ddaa039f17e010d5b7d14e2eb73252a80"},{"file":"scripts/repository-dependency-update.test.mjs","sha256":"b7db7e9a286e73a4502ce206f06c5a7c013dcc885b0b081519f6348162eeb7d7"},{"file":"docs/CONTAINERS.md","sha256":"86d8c8e6ec43799de879f394633fd63b23f85e7339537fd1c39387dec247ab9a"},{"file":"scripts/docker-update-recovery.mjs","sha256":"13f033adbb46f0e7bedbea8947031fba819fd7ef9292763006e3069c7ad5610c"},{"file":"scripts/docker-update-recovery.test.mjs","sha256":"deae763f743f075a1aace8788bec8088684574b2371e1def32dc8708c7541e38"},{"file":"scripts/container-readiness.mjs","sha256":"4fccca5d38a54ec51738f69b6e1958fae747809c42806b024dfff18e6de52d7d"},{"file":"scripts/portainer-readiness.test.mjs","sha256":"5c20ad6f666c1c1ae57603c99fefa60bb763fb56aa9c43cc37432c03bf1b14de"},{"file":"scripts/process-repository-dependency-update-request.sh","sha256":"bbc64010ecec51dc3d2cd8ca5e874bc54063831adea47c7e9a053ad230994162"}]} -->
## Permissões npm e retomada de imagens

Instalações de pacotes públicos precisam manter leitura entre os usuários distintos do host e do Node-RED. Os alvos de validação e o instalador de dependências fixam umask 022 durante npm ci; o instalador restaura a máscara privada do chamador mesmo se falhar. Uma validação de imagens que falha antes de recriar o serviço deve restaurar somente a candidata Compose que escreveu, preservando edições concorrentes. Na retomada, compare o ID da imagem realmente usada pelo container com o ID desejado, mesmo quando o digest do Compose já coincide com o canal: arquivo atualizado não comprova deploy.

Após recriação, todos os serviços alterados precisam confirmar prontidão antes do backup Git. Falha ou interrupção mantém registro privado de recuperação e bloqueia novas reconciliações até revisão humana; não fazer downgrade automático sobre dados possivelmente migrados nem limpar imagens em uma tentativa falha. Serviços sem sonda ou healthcheck são bloqueados antes da recriação. O worker roda sem privilégio: gates que dependem de estado privado do root (como o runtime revisado de restauração Zigbee) devem consultar uma projeção legível, aqui a tag Docker, e falhar com motivo estático; ler o pin 0700 diretamente produziu EACCES e `reason=unclassified`. O registro de recuperação não substitui snapshot consistente do estado privado.

O registro de recuperação usa a pasta privada do worker e mantém o bloqueio para registros legados ou temporários interrompidos. Após prontidão, sincroniza um recibo privado antes de remover o registro ativo; não amplia permissões da pasta compartilhada.

No Raspberry Pi, o worker de dependências preserva o pedido e registra residential_heavy_work_deferred uma vez por ID pendente antes de assumir o trabalho. Consultas repetidas mantêm o recibo estável. Atualizações diretas também são adiadas antes de alterações. Auditoria e simulação continuam disponíveis. Backups bem-sucedidos por si só não autorizam a instalação neste host.

Na ausência do marcador de partida do Docker, a verificação do Zigbee2MQTT pode usar o registro aberto pelo processo atual e criado desde a partida do contêiner. A confirmação MQTT continua obrigatória. Uma parada explícita ou prova ausente bloqueia a prontidão.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-otp-somente-manual-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"homeassistant/custom_components/icloud/manual_auth.py","sha256":"a8c7100346d79a46d68b06819829999b1dca034c3113e882e57e8483ef875d2f"},{"file":"homeassistant/custom_components/icloud/config_flow.py","sha256":"b2e91c19a3f5ebbb1a0d792b74dba8eaa3c1fa8264b311cd9ca539819e9753dc"},{"file":"homeassistant/tests/test_icloud_manual_auth.py","sha256":"45ee7330688031a186f50ee5997e40e0f9199d668a48712d59dd398e481e13c6"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"0d3d77222df1cf3a8c8813d5fb91d59474d7ca1287bd2c5095b3cd2ceedb76f4"},{"file":"homeassistant/tests/test_icloud_silent_recovery.py","sha256":"a4f886c95782b44afabd6d5c009b580145454de9faf9a42b10488860f5af07e7"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/__init__.py","sha256":"a6bd4bfa538f034b4d9ced253680a9484e62489bfc84e7bc3e683674592df3fd"}]} -->
## iCloud com OTP somente por ação manual

A adaptação local preserva domínio, config entry e sessão nativos. Uma expiração confirmada permite uma tentativa de SRP nativo com a senha configurada e pause_2fa=True. Um Store separado grava primary_attempted antes do efeito; reinício isolado não o libera. Expiração confirmada de uma sessão antes válida, cujo token da última recuperação já validou em ciclo posterior, ou setup autenticado completo encerra o incidente recuperado; token rejeitado logo após a emissão continua no mesmo incidente e não gera segundo login; aceitar somente o token ou falhar durante o carregamento não libera o marcador. O fallback request_2fa_code e SMS automáticos são bloqueados mesmo quando chamados pela biblioteca. Desafio após a tentativa aguarda a interface do HA; solicitar código continua exigindo ação explícita. Abrir reparo ou informar OTP inválido não envia outro código. Não apagar .storage nem confiança salva. O reparo só é encerrado após setup completo, plataformas carregadas e ausência de desafio, limitado à mesma entrada. Revalidar o contrato na imagem Core/pyicloud candidata.

No polling, uma rejeição confirmada do serviço de dispositivos é interceptada antes do formulário nativo de senha. A tentativa persistida usa a credencial já configurada e preserva o cliente quando recupera; nova rejeição não repete o login. Desafio OTP, termos e transporte não autorizam essa tentativa. A regressão executa o keep_alive nativo isolado, sem rede. No Core 2026.12.1, a nova tentativa nativa do setup cria um serviço substituto que também passa pelo gate e não repete o login com senha.

O refresh de localização pode autorizar uma renovação do token salvo, com intent separado persistido antes do efeito. Resposta incerta ou OTP conhecido suspendem a renovação; o marcador só é liberado após setup autenticado completo. Preparar a tela de um desafio ainda não entregue exige envio explícito do formulário e não solicita código automaticamente.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-retry-de-transporte-no-setup-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-24","evidence":[{"file":"homeassistant/custom_components/icloud/__init__.py","sha256":"a6bd4bfa538f034b4d9ced253680a9484e62489bfc84e7bc3e683674592df3fd"},{"file":"homeassistant/custom_components/icloud/setup_retry.py","sha256":"b7cf4c5b39f2e0eeeb483c557486bea3cb46bed8d445abe76575dda125381e8e"},{"file":"homeassistant/tests/test_icloud_manual_auth.py","sha256":"45ee7330688031a186f50ee5997e40e0f9199d668a48712d59dd398e481e13c6"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"0d3d77222df1cf3a8c8813d5fb91d59474d7ca1287bd2c5095b3cd2ceedb76f4"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/native_bridge.py","sha256":"e5df0aa18ee10899b30952897e0bb4e5a2f337a38a04934fb2590a793d366e9e"},{"file":"homeassistant/tests/test_icloud_cached_transport.py","sha256":"8afe9be6fcfd7c094eaa3a03d00a8152ce72d47afea32fe4d7f345efe3b71868"}]} -->
## Retry de transporte no setup do iCloud

Causas tipadas de DNS, conexão e timeout, inclusive encapsuladas pelo pyicloud, viram ConfigEntryNotReady no setup e usam o backoff nativo. A validação do token intercepta transporte antes do catch da biblioteca e preserva PROBE/VALID; contenção adia trabalho, sem confundir checkpoint temporário com expiração. Keep-alive aguarda o próximo ciclo. Esse caminho de transporte não autoriza login primário ou OTP. Expiração confirmada usa a tentativa com senha salva documentada; desconhecido, entrega incerta e desafio após tentativa não recebem repetição automática. Testar concorrência, persistência antes do efeito, reinício e ausência de OTP.

<!-- /memory-record -->

<!-- memory-record {"id":"alexa-kids-polling-compartilhado-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-28","evidence":[{"file":"scripts/alexa-media-safe-update.mjs","sha256":"6cc79ac7b6c1b3bd529dd123c85cc9f6858220d157cf68c5d3c41aac778576ac"},{"file":"homeassistant/tests/test_alexa_media_amazon_kids.py","sha256":"43ad1af343a56824d14e3b5a0ab8b12cfda4eb0d4b2dfc70482763bbc2dcde1e"},{"file":"docs/DEPENDENCY_PROVENANCE.md","sha256":"02d87837c0eff3f0e5cfedeb4583d6c6e0f06acf764a36eff6f02d87d82074b2"},{"file":"scripts/integration-repository.mjs","sha256":"44d69bef13f4a22c44c7b11dc6ade64136aed394ca30c985bec0bc1f104b623e"},{"file":"scripts/integration_repository.py","sha256":"32f5d3a032e0b20cd19a9a4ca50744b722567c6f8aac529262029a5860d24afb"},{"file":"scripts/integration-repository.test.mjs","sha256":"eb1906a9e9b917141c2680cf007e4715e41ffe835d42e1b1584c050a8632f2e4"},{"file":"scripts/integration_repository_test.py","sha256":"0189925d6680d0c7caa7423d680e19a955876f0daf447a36b74b35a2f345f7c5"}]} -->
## Amazon Kids e o coordenador Alexa

AmazonKidsState mantém estado compartilhado por conta e agenda polling a cada cinco minutos para sensor, switch e select. AmazonKidsSensor lê esse estado, desativa polling individual, não define alexa_entity_id e registra callback com remoção automática. A inclusão dos sensores binários no coordenador geral exige alexa_entity_id disponível e entidade habilitada. O contrato do atualizador exige preservar a licença upstream como LICENSE.upstream, verificar sua integridade e registrar versão, commit e objeto de tag no manifesto de proveniência. Essas exigências não comprovam que o checkout ou runtime estejam reconciliados. Antes da instalação, o atualizador roda o teste de regressão do Amazon Kids contra o candidato (falha: candidate_amazon_kids_behavior_test_failed) e verifica a memória pública contra o staging e os próximos metadados sobre a árvore registrada no Git. Enquanto uma implantação está pendente, a cópia ativa pode ter memórias anteriores. A verificação usa o código público de validação da mesma revisão Git que fornece as evidências. Esta memória cita esse teste, e não os arquivos do upstream, para que uma versão nova sem mudança de comportamento não bloqueie. A versão declarada pertence ao manifesto, não a esta nota. async_start agenda a consulta em segundo plano e retorna sem aguardar a rede; plataformas posteriores inicializam apenas dispositivos com estado desconhecido e revalidam a seleção sob o lock. async_stop cancela o timer e as tarefas pendentes dessa instância. Os testes atravessam async_refresh real com APIs simuladas e comprovam timer único, ausência de nova consulta de estados conhecidos, inicialização de novos alvos, concorrência, inicialização sem aguardar a rede e cancelamento no unload; um mock da função inteira não verifica esses contratos.

O adaptador de registros prefere o Marketplace nativo; só permite fallback ao HACS quando o arquivo nativo não existe. Schema inválido, identidade ambígua e instalação não confirmada bloqueiam a operação. O backup guarda somente o registro da integração selecionada. A recuperação exige Home Assistant parado e usa um ambiente descartável da mesma imagem, sem rede ou capabilities; restaura apenas esse registro e conserva as alterações posteriores de outras integrações. Versão própria inesperada, troca de schema e escrita concorrente impedem a restauração. Os testes isolados comprovam essas recusas, conservação e gravação atômica; não constituem prova de um rollback residencial.

O teste fornece o estado de login simulado e um tipo de erro de login distinto para que o candidato percorra a lógica real de consulta.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-compatibilidade-antes-da-imagem-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-24","evidence":[{"file":"homeassistant/custom_components/icloud/device_owner.py","sha256":"bb8d52a2283eb2f33ba1826fd2c1bb585d7829d9099b15349ea9399cf78433b4"},{"file":"homeassistant/custom_components/icloud/upstream.json","sha256":"a939f8e47c9542a4f7458faf5c6fbd42537bb0f7499c358935db408711ff28d1"},{"file":"scripts/custom-integration-compatibility.mjs","sha256":"50c2fc2a70d15f4caf9b41e3f45d1ab2124fe518a9b7eeea370db5aa2075b38e"},{"file":"scripts/icloud-image-preflight.py","sha256":"aa13167c23936defb89fdad07460249cd38600d2fa7ecaa74b0b209a602c29aa"},{"file":"scripts/custom-integration-compatibility.test.mjs","sha256":"9ce569cc70da59087e632fb00271f8c75e17815cdca4606939a4d843c9172cdf"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"0d3d77222df1cf3a8c8813d5fb91d59474d7ca1287bd2c5095b3cd2ceedb76f4"}]} -->
## Compatibilidade iCloud antes de promover imagem

O adaptador iCloud exige allowlist de versões Core e hash do construtor nativo. Antes de promover imagem, o atualizador testa compatibilidade e pyicloud isolados, sem configuração residencial; versão desconhecida bloqueia a promoção, salvo quando todos os arquivos nativos do iCloud (menos traduções) são idênticos a uma fonte em REVIEWED_NATIVE_SOURCES e o pyicloud é idêntico ao revisado com essa fonte, e dry-run retorna not_checked. O manifesto do overlay usa uma faixa de pyicloud que cobre só as versões revisadas, porque o Core reinstala no container um requisito exato não satisfeito; a exatidão por Core fica no preflight. O verificador fixa limites próprios quando cgroup de memória está ausente. Após restart, a prova exige nonce e revisão atuais e HA em execução. entry_waiting_user informa setup incompleto: não prova necessidade de OTP, recuperação Apple ou sincronização. O guard admite a tentativa normal com senha configurada quando permitida; OTP permanece manual. Preservar upstream, licença, confiança e validated_compatibility.

<!-- /memory-record -->

<!-- memory-record {"id":"kia-restored-baseline-after-uncertain-promotion-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2027-01-01","evidence":[{"file":"scripts/kia-uvo-baseline-reconciliation.mjs","sha256":"a5052cf3053754cece559f777a6c46bfdab5d399c15a2698ebbaa208148f2b46"},{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md","sha256":"3f623d2ecc1a76c04e7183666bdb4c0c752f5a8ace5f5ef8abf4bbc4600e59d0"},{"file":"scripts/kia-uvo-baseline-reconciliation.test.mjs","sha256":"f02e5c215979d6ca0cf29ee0ff51d049807f94ed38d05bba3066ea3322f920a8"}]} -->
## Base restaurada após promoção Kia incerta

Uma promoção failed sem efeito conhecido não comprova rollback. Uma candidata diferente pode seguir somente com atestado Root temporário do estado atual, arquivo histórico exato do recibo e nova verificação de arquivos, cadastro da integração e loader antes de aplicar. O atestado não altera o resultado histórico, não libera applying/publicação/cleanup pendentes e não repete a candidata terminal. Só um recibo com etapa e efeito `runtime_not_attempted` permite tentar de novo a mesma candidata, após cinco minutos e dobrando até uma hora. Adiamentos anteriores à nova aplicação preservam o recibo antigo. A instalação continua no promotor normal com backup e rollback; cadastro Marketplace nativo exige um adaptador de instalação revisado e não reutiliza o rollback HACS legado. O inventário inclui todos os arquivos upstream, inclusive ícones com @2x no nome, sem omitir branding; mantém limites de tamanho, identidade estável e rejeição de links e nomes inseguros.

<!-- /memory-record -->

<!-- memory-record {"id":"heartbeat-deadline-e-registro-duravel-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-08","evidence":[{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/README.md","sha256":"ba16546dab4be6a63d69f2f90cd104a44f97db8bfad23e47399588c72e0305c7"},{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/webhook.py","sha256":"73322b6321338ab1e1736396df406a84ba7fd41fc37a9fb169ad327bb544c6a2"},{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/history.py","sha256":"721b3621f01152f4fa396c2025076a34630294375e1606f976d0166f7413b7da"}]} -->
## Heartbeat: deadline e registro durável

O deadline do transporte não inclui toda a inicialização e persistência do processo. A unidade precisa de margem finita para registrar o resultado; o drop-in documentado limita a execução a 30 segundos e mantém transporte em 10 segundos, quota de CPU e ausência de retry. Timeout do gerenciador pode deixar intent incerto sem categoria: não atribuir automaticamente falha de rede nem repetir esse envio. Novos ciclos agendados são observações distintas. Resultado HTTP aceito comprova somente aceite pelo provedor; serviço oneshot inativo entre ciclos não é queda. Mudança de margem não comprova causa raiz ou eliminação de recorrência.

<!-- /memory-record -->

<!-- memory-record {"id":"zigbee-backup-nao-comprova-queda-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"nodered/tools/install-zigbee-recovery-flow.mjs","sha256":"df02ec8c614f8eb4d0a394071d651fec325b930a3cd80d348adbbd21561f3bd7"},{"file":"nodered/tools/test-zigbee-coordinator-recovery.mjs","sha256":"84df6f0a0a6b55fe0ee79a8c12cbb1a7d0cdf62f29321c6300ebd439566e6102"},{"file":"scripts/zigbee-coordinator-recovery.mjs","sha256":"671d351091e18dd5fed428a14a451ea28df6991f911520d86604b436ae41f645"},{"file":"docs/ZIGBEE_COORDINATOR_RECOVERY.en.md","sha256":"0bd41fae272ba768570086d1ad5d5780b7b969bd7c7c4801775192d300173e95"}]} -->
## Falha de cópia Zigbee não comprova queda da rede

Uma recusa de snapshot por snapshot_not_healthy ou maintenance_active, sem queda, banco vazio ou erro de rádio, permanece diagnóstico local e preserva a última cópia boa. Falha inesperada da cópia tem alerta próprio; o alerta de queda exige fatos da rede. Os gates de recuperação e a persistência dos recibos não são relaxados. A deduplicação do alerta usa chave persistente separada da contagem de falha, pois branches com mensagens clonadas podem sobrescrever o estado compartilhado. O reset sintético limpa somente as duas chaves de teste; replay nunca grava pedido residencial.

O pedido pode continuar válido por 90 segundos enquanto a telemetria ultrapassa o limite de 300 segundos do host. Compare os horários de observação e execução, tempo em atividade, erros do rádio, identidade da rede e quantidade de dispositivos. Confira a última cópia boa separadamente e reproduza o limite com dados sintéticos.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-recuperacao-autorizada-no-refresh-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-17","evidence":[{"file":"nodered/tools/install-people-location-refresh.mjs","sha256":"b308e823d6dd2939cbc3c704131c0c03916452c9bc7751a8a50e22eebe8261b8"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/native_bridge.py","sha256":"e5df0aa18ee10899b30952897e0bb4e5a2f337a38a04934fb2590a793d366e9e"},{"file":"homeassistant/custom_components/icloud/manual_flow.py","sha256":"63bce8023abb5d3ee6e0f5091c3b0f34f56d4d58a79a2016dcade81b4e55605f"},{"file":"homeassistant/custom_components/public_bindings/icloud.py","sha256":"ef8e20ec360ab626256f8c1d8b4de01877faeea5c1b64d308305f4876c7277fd"},{"file":"homeassistant/tests/test_icloud_saved_session_recovery.py","sha256":"ab073a22fa3bd85400b581a0cc2f295f3e83ea63784b2ac1231ada18aca73ae4"},{"file":"homeassistant/tests/test_public_bindings_icloud_recovery.py","sha256":"bb77db3e4e0698b584b83d2dc1808bb8022c08f436dc3c1369edee3cbd7d4607"}]} -->
## Recuperação iCloud autorizada pelo refresh de localização

O canvas envia recover_session=true somente nos efeitos iCloud das duas funções lógicas de morador, após os gates normais e fora do dry-run. O binding fixa a conta e remove a intenção antes da chamada downstream. A recuperação renova o token salvo e recarrega a entrada uma vez; falta de token usa somente o orçamento separado existente para senha salva. Um Store adicional com attempted é persistido antes da renovação e permanece consumido em resposta incerta ou reinício. Setup autenticado completo pode liberá-lo. Um desafio conhecido retorna ICLOUD_OTP_REQUIRED sem envio de código; a interface manual só prepara o desafio por envio explícito do formulário. Lock por entrada evita dois moradores renovarem a mesma sessão em paralelo. Testes isolados comprovam token aceito sem senha/OTP, espera persistente por código, rejeição posterior e ausência de replay.

<!-- /memory-record -->

<!-- memory-record {"id":"executor-peer-origem-de-inicializacao-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-08","evidence":[{"file":"scripts/raspberry-mcp/task-list-row-errors/derive.py","sha256":"2819c4f451d682bdb3a184d2553a489e48c398b6d9707f89b3302fbb685bfecf"},{"file":"scripts/raspberry-mcp/task-list-row-errors/test_derive.py","sha256":"ca7f68f56e5b535a1530dbea001bc430635efc61588a0a119bdf1d88339d1411"},{"file":"scripts/raspberry-mcp/runtime-source/task-control/task_control.py","sha256":"725ad9ee3d7fbea6decd4585505d90b6ca9b5d33605b5303dca7d6ba006c85db"},{"file":"scripts/raspberry-mcp/runtime-source/task-control/test_admission_projection.py","sha256":"c4eb001e7154f4327e7eac4b9afaa13d316bda35a27ffa30aeb7425f59e883f5"}]} -->
## Vínculo do executor de tarefas e erros de linha

A inscrição do executor de tarefas fixa a unidade que o iniciou. Depois de um reinício, se o executor subir por outra origem, o atestador não emite a prova do boot: a política persistente continua válida, mas criação, envio e metadados ficam fechados e a listagem distingue `closed_peer_unconfirmed` de `closed_expired`. A projeção também separa transporte legado, revogação e desativação; não inferir expiração a partir da ausência de prova do peer. Comparar a unidade do processo com a inscrição antes de qualquer renovação. Uma única thread registrada sem metadados do daemon não torna a listagem incompleta: o erro global reflete só o coletor e as lacunas ficam em `row_collection_errors`. Trocar um módulo do adaptador exige repinar política, inscrição e prova na mesma transação, com o mesmo peer observado.

Quando um grant v2 de tarefas selado por Root está instalado, ele substitui a política legada sem herdar o prazo dela; arquivo v2 inválido ou marcador divergente fecha a rota em vez de voltar à antiga.

<!-- /memory-record -->

<!-- memory-record {"id":"revisao-proativa-e-backup-com-trabalho-em-andamento-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-28","evidence":[{"file":"docs/GIT_BACKUP_NODERED.en.md","sha256":"7a51c231ae8f4dfb26ea55cd49f9a563ec8385c63d290fa016e824046c957ba2"},{"file":"docs/raspberry-mcp/reference/notifications.md","sha256":"1a9b297e0adfd82f6d736c5f14a16e073d41489e563004de7c8d7d7b518b6787"},{"file":"scripts/flow-delivery-gap.mjs","sha256":"0e4a95dd528020ec385422c068a4945cdd6a2e874df9bc5a743a72989cf4646d"},{"file":"scripts/git-backup-scope.conf","sha256":"ae7994c0a31b198ced0e9af5b9da789c7ba4347aaa69fb3bf9d997436dc56623"},{"file":"scripts/git-backup-scope.test.mjs","sha256":"4b4f9e03c28e86a81cf19308463652088f7a9d37226e89ee1ed7e8f6ac7654a1"},{"file":"scripts/git-backup.sh","sha256":"dbc55413c3c671627f47b584477164debe45bd987274895fdcf1050f048be63e"},{"file":"scripts/limits-headroom.mjs","sha256":"e661589bb094af1150408ee776996d487891de408527810d167849d7a5b7223b"},{"file":"scripts/proactive-maintenance-review.mjs","sha256":"871fde6b2d01483e6fe1ef2818af8ee719571c9cc5f30315508a8fd78ff8c8e6"},{"file":"scripts/proactive-maintenance-review.policy.json","sha256":"16977757dd4d34cced28b190f486b60e8516c063b5364c52a8d75c1f50ddf1b4"},{"file":"scripts/proactive-maintenance-review.test.mjs","sha256":"1bdd4ac38fa428154284a2527a98824b7944828fdb3b0b46a882aba3c4966f52"},{"file":"scripts/raspberry-mcp/codex-account-status/raspberry-codex-account-status@.service","sha256":"bb66cd72b82a5bb24c616995f00971491549f6066ed06a88201d761c9fac90c0"}]} -->
## Revisão proativa e backup com trabalho em andamento

A revisão proativa de manutenção é agendada pela política versionada, grava recomendações deduplicadas em registro privado e anuncia mudanças por um aviso privado de ID estável, gravado na fila de avisos operacionais que o coletor de notificações lê. O aviso percorre o caminho de eventos existente e é lido pelas ferramentas de notificações, mas não existe no Home Assistant: não aparece no frontend nem gera push. O proprietário só é avisado, em notificação separada e sem repetição, quando um achado de prioridade listada passa do prazo sem solução ou quando alguém pede uma decisão humana. Somente ações do catálogo da política são automáticas. O backup noturno cria commits locais do estado escrito pelos serviços. No Raspberry Pi, os commits pendentes ficam preservados: o pedido da ponte termina com sucesso e publication=pending no log, o pacote externo leva esses commits e as atualizações seguem; quem chama sem pedido da ponte recebe validation_busy (75). As mudanças em caminhos de autoria interativa listados no arquivo de escopo saem apenas da preparação do commit e ficam intactas para o autor publicar, e um backup só com mudanças adiadas termina com sucesso se não houver commits pendentes. Arquivos novos reprovados pelo scanner também ficam fora; achado em arquivo rastreado dentro do escopo continua abortando. Desde 05/12/2026 a revisão também lê a corrente negociada pela fonte, subtensão e erros de disco ou USB do kernel, a tendência semanal de lentidão do disco, o sinal Zigbee por módulo e a folga dos limites de tamanho que recusam publicação; como P2 e P3 nunca chegam sozinhos ao proprietário, aos domingos às 9 h de Brasília ela publica um resumo semanal com as pendências e os quase problemas da semana. Os testes de contexto de chegada e localização canônica ficam no escopo de autoria para que o backup não separe suas mudanças dos hashes de evidência.

Quando a main foi publicada em outra máquina, o backup Git a adota movendo apenas a referência da branch e o índice. Ele nunca grava um arquivo ativo. Os caminhos alterados pela release ficam fora do stage, em um registro privado, até a ativação. Um arquivo ativo diferente das duas versões também fica retido. Nem o GitHub nem a cópia externa o têm, só a referência local refs/backup/live, e a revisão proativa o aponta como P1 após três dias. Operação Git aberta ou registro ausente ou inválido interrompe o backup. Nunca apague o registro, pois ele impede a reversão da release.

Quando o cron e o operador remoto têm diretórios pessoais distintos, a consulta direta pode indicar a assinatura errada. Com a unidade de socket instalada, consulte o serviço fixo como o cliente designado. Confira o usuário do serviço e um recibo recente do intermediário separadamente do cadastro de tarefas. Falha de transporte é lacuna de coleta. Não repita a consulta no daemon de quem chamou.

O aviso de manutenção usa a lista ordenada dos módulos Zigbee sem contato para atualizar o mesmo aviso em recuperações parciais. Mudanças na ordem ou no tempo decorrido não justificam um novo envio. Para uma luz já marcada como fora de serviço, confira o episódio persistido pelo Node-RED e o último contato de rádio antes de escalar. Um contato posterior invalida a exclusão antiga.

O vínculo do executor da Eva é lido do resultado de `raspberry-eva-tasks-peer`, nunca da prova do conector antigo, desativado, que abria um P1 falso.

Desde 23/12/2026 a revisão também compara os fluxos publicados com os ativos no Node-RED e abre um achado P2 enquanto houver diferença. Commit no GitHub não prova implantação. Ela nunca implanta nada.

<!-- /memory-record -->

<!-- memory-record {"id":"fragilidades-apos-reinicio-e-marcadores-presos-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"scripts/systemd/raspberry-startup-lock.service","sha256":"1d44724086ee70773603d8d43fd8ebbb10b395d032f0cc65926c8e8669361ef3"},{"file":"scripts/raspberry-mcp/shared-lock-identity/derive.py","sha256":"402022a3d1274f3c0f44eb71b007139dc446e8327a3ea8a8b14c690136ff2729"},{"file":"scripts/docker-build-cache-maintenance.py","sha256":"6a59ad612a60077af86e25ba62d82e4a217409acf8bc8e94bed2904432d7ec7f"},{"file":"scripts/process-storage-maintenance-request.sh","sha256":"251c08505c9c38669fd720a2fd3559268bf3509edc312958c112186590a6207b"},{"file":"scripts/process-host-memory-guardian-request.sh","sha256":"cf512f028b2147eae9e02157a886e48b51d4f450095463e232dc04155e36e370"},{"file":"scripts/raspberry-mcp/nodered-container-identity/derive.py","sha256":"c01054689a999c51f24610d229a5486cd751a96560f6bc21e70792eb4c10dcdd"}]} -->
## Fragilidades após reinício e marcadores presos

Políticas seladas fixam a identidade das travas compartilhadas. Uma trava criada em tmpfs muda de identidade a cada boot e faz as leituras dependentes falharem fechadas com erro de identidade de trava; a trava da validação pública passou a ser um arquivo persistente vinculado sobre o mesmo caminho no boot, e cada política precisa de uma única troca do valor fixado. A administração Node-RED também fixa o endereço do contêiner, estabilizado por uma sobreposição privada da composição com endereço estático, e a identidade exata do contêiner: qualquer recriação, inclusive atualização de imagem, exige refazer esse vínculo uma vez antes de a administração voltar a responder. A recriação também invalida os pinos de diretório da limpeza nativa de sessões (`session_cleanup_recovery`); o verificador de defasagem horário acusa os dois casos. A revogação do token no fim de um apply pode ser recusada por lock ocupado: o timer Root de limpeza de sessão própria a fecha pela rota nativa em até 10 minutos. Um deploy incerto bloqueia novos efeitos até uma reconciliação selada pelo Root, que não promove o recibo. Um diagnóstico de liberação preparada que venceu sem iniciar descreve o plano vencido, não o acesso atual. No worker de armazenamento, um marcador de processamento só é alarme enquanto o recibo durável indicar despacho possível: recusa anterior ao despacho encerra o pedido sem repetição e a reconciliação somente leitura libera marcador sem pendência. O guardião de memória mantém histórico limitado dos resultados terminais porque o resultado único é sobrescrito a cada pedido. A trava de inicialização do diagnóstico em `/run` também trocava de identidade a cada boot e bloqueava todo plano e aplicação da manutenção, sob o erro genérico do gateway; ela agora também é persistente e vinculada. O banco do núcleo da manutenção não tolera leitores externos durante uma operação, e uma leitura de ID inexistente devolve `unknown`. Ele também conta por dia as leituras de disco lento e as travas, gravando só quando uma leitura é lenta.

<!-- /memory-record -->

<!-- memory-record {"id":"luzes-da-casa-pelo-mcp-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2027-01-01","evidence":[{"file":"scripts/raspberry-mcp/ha-lights/broker.py","sha256":"c63b359c8bdfe0411c75179c114bd423b8f208e17ab9667b774528f6e509d05f"},{"file":"scripts/raspberry-mcp/ha-lights/policy.json","sha256":"96865b2780477fb186046b6dff543c7784cda6b6f273812149d77064bfdf4c33"},{"file":"scripts/raspberry-mcp/ha-lights/lights-route.mjs","sha256":"0a20555b0f315acb974d246bd7cd21eef34a6105ac5846745d6ca5bb7a5eab90"},{"file":"scripts/raspberry-mcp/ha-lights/overlay.py","sha256":"990ff744a2dc9628737624ff7a6d2d2cb55a02531898c3b6d265d540734522f5"},{"file":"docs/raspberry-mcp/reference/household-lights.md","sha256":"87dbdce7002fef2a2d0e3be263c2108f9b465c419cd2c981dea84de0a20ef1b7"}]} -->
## Luzes da casa pelo MCP

Se o ar infravermelho faltar na busca por clima, consulte `related_controls`
e liste os botões em `ha_entities_read`. Comandos MQTT do painel por si só
não criam entidades no HA. Confira a descoberta no inventário de botões.
A hora do toque não confirma o estado físico. Nunca repita a alternância do visor.

A Eva controla toda a casa pelo broker da política Root (desde 20/11/2026, a pedido do proprietário): `ha_lights_read`/`ha_light_set` para as luzes registradas, `ha_actions_read`/`ha_action_run` para ar-condicionado, desligar o PC e um pulso do portão, e `ha_entities_read`/`ha_service_call` para os demais dispositivos (TV, clima, cortinas, aspirador, travas...) dentro de uma lista fechada de domínios e serviços. Cada linha de `climate.*` em `ha_entities_read` traz sempre a temperatura reportada (`current_temperature`) e a ajustada (`temperature`), `null` quando o aparelho não informa, a última ajustada guardada pelo sensor `sensor.termostatos_ultima_temperatura_ajustada` (`last_set_temperature`, útil com o aparelho desligado) e poucas leituras curtas. Negados no código: desligar ou reiniciar o próprio Raspberry e o relé do portão, que só o Node-RED aciona. Cada comando é registrado antes do envio, limitado por hora e seguido de leitura do estado real no Home Assistant. Resultado não confirmado ou incerto nunca é reenviado. Administração do HA e automações ficam fora. O broker usa o token de um usuário HA dedicado, sem administrador e só local; serviços e APIs administrativos são recusados. A entrada do frontend é fixada pelo portão de interface da manutenção, por isso a rota entra pelo módulo de conteúdo privado; ferramentas novas só aparecem após nova conexão do túnel. Uma gravação recente do Recorder pode refletir apenas mudança de modo. Informe a duração do valor separadamente da idade da amostra, desconhecida sem horário próprio. Consulte `temperature_comparison` para o ajuste do HA e informe explicitamente `physical_confirmation=not_confirmed` mesmo quando o ajuste coincidir. A rota aceita respostas do broker de até 1 MiB desde 04/12/2026; com o limite antigo de 32 KiB uma página cheia de ha_entities_read falhava no conector com lights_response_limit, embora o broker respondesse. Desde 05/12/2026 a janela de pareamento do Zigbee (switch.zigbee2mqtt_bridge_permit_join) é negada no código do broker, por decisão do proprietário; os demais switches do coordenador SMLIGHT, inclusive a atualização automática, continuam controláveis.

<!-- /memory-record -->

<!-- memory-record {"id":"root-helper-preserva-modo-das-politicas-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-08","evidence":[{"file":"scripts/codex-model-reconcile-root.py","sha256":"afa89a01efed09c95aa285835498c4d5a93513b4cca9ce7f42483c4da8d459f5"},{"file":"scripts/codex-models.test.mjs","sha256":"523e2aa2b3efd4eaa2c43012b3dbc375156699f9537b13eadfad43eb575e6e83"},{"file":"docs/raspberry-mcp/reference/task-control.md","sha256":"fddaa85cfabe5e0011cba9957b447e92a8c0addfb4fc6cf0b8d6f16f6315babc"}]} -->
## Modo das políticas seladas e worker de eventos

Helpers Root que reescrevem políticas seladas precisam preservar o modo original com `fchmod`: `os.open(..., mode)` sob `sudo` aplica a umask 027 e grava 0640. O leitor da política de reparo exige exatamente 0644; sem isso `maintenance_capabilities` e `codex_repair_*` aparecem apenas como recusa genérica do broker. O worker de eventos é uma das quatro fontes gerenciadas do pacote cliente: instalá-lo fora do ciclo de pacote registrado revoga a continuidade do cliente e bloqueia toda entrega de eventos à Eva; uma rota nova do worker exige novo pacote registrado e cutover pela Eva.

<!-- /memory-record -->

<!-- memory-record {"id":"ancora-de-continuidade-fixa-politica-de-tarefas-pt-br","category":"CONSTRAINT","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"docs/raspberry-mcp/reference/component-repair.md","sha256":"1575aae6f2d73664c0afe2fb21d2064bbeffca7bd9eb1f72a17971e438f29d7d"},{"file":"scripts/raspberry-mcp/maintenance_diagnostics.py","sha256":"cdaf8d6ba3d2c932dc78dacbbf52b7e5ccc9e3e004857bb5baa7a6545f2103ca"},{"file":"scripts/raspberry-mcp/core.mjs","sha256":"f3e476b7e4027c68b4e987d12798c93714033e34e46fa33d2dfe13c9863f69d2"}]} -->
## Lista de serviços do diagnóstico presa à âncora

A política de tarefas fixa os hashes de `core.mjs`, `diagnostics-server.mjs`, `evidence-server.mjs` e `maintenance_diagnostics.py`, e a âncora de continuidade fixa a política de tarefas; só o worker de eventos e a política de reparo são folhas de cliente que podem ser refixadas. Ampliar os serviços de `service_diagnostics` ou `log_summary` exige novo enrollment aprovado da âncora; não contorne com uma rota externa não fixada. `operations.SERVICES` também governa o restart e não deve receber serviços somente de leitura.

<!-- /memory-record -->

<!-- memory-record {"id":"margem-de-io-na-manutencao-do-cartao-sd-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-03","evidence":[{"file":"scripts/raspberry-mcp/maintenance-io-budget/README.md","sha256":"72075e1f2b369cb2dfd514287d46f4151e86c9b062be861ce1663c3a41c6372d"},{"file":"scripts/raspberry-mcp/maintenance-io-budget/test_maintenance_io_budget.py","sha256":"629a61e4082cca0f660e9b83f7f8ec0ba45efd2b2685da5e9e966e4e11bfeeaa"},{"file":"homeassistant/tests/test_command_line_maintenance_headroom.py","sha256":"aee4616ec9eae246715401de85ac266e77814e936de86af8efc2b6a79dbcbaa2"}]} -->
## Margem de I/O dos coletores durante a manutenção no cartão SD

O escalonador do cartão SD é mq-deadline, que atende RT e best-effort antes da classe idle. Durante pull de imagem e reinício de containers, oneshots periódicos do host em IOSchedulingClass=idle e helpers command_line do Home Assistant ficam parados na partida do interpretador por um a dois minutos. Os coletores do host usam drop-ins versionados zz-maintenance-io-budget.conf (best-effort prioridade 7 para os que eram idle e TimeoutStartSec=45), instalados com daemon-reload sem reiniciar serviços. Cada command_line do Home Assistant declara command_timeout explícito de pelo menos 8 s, e 20 s quando o intervalo é de 30 s ou mais; o prazo de rede continua dentro de cada helper e o Home Assistant não sobrepõe execuções da mesma entidade.

<!-- /memory-record -->

<!-- memory-record {"id":"duet-paridade-de-diagnostico-com-os-dots-pt-br","category":"IMPORTANT_DISCOVERY","kind":"VERIFIED_FACT","last_verified":"2027-01-02","evidence":[{"file":"scripts/raspberry-mcp/remote-edge/edge.py","sha256":"a834c76e3e2e4322b02397f181647eac89b37b9ea1c277b26b23964a887c9ef3"},{"file":"scripts/raspberry-mcp/portable-http/gateway.py","sha256":"82dd853a5ce55a2ac892f388d52e5777342e7e1f4fc5df854058f4000ac8373d"},{"file":"scripts/raspberry-mcp/remote-edge/test_parity.py","sha256":"3e11271aadec885310115ffc0453dd293f8660872ef8eae41f9eccba7b51b80f"}]} -->
## O Claude Duet lê os mesmos diagnósticos dos Dots

O ChatGPT Dots (Eva) e o Claude chegam ao mesmo socket e ao mesmo servidor MCP. Só mudam as listas de permissão: `DIAGNOSTIC_TOOLS` no edge (por identidade) e no gateway (uma chave restrita única). Uma ferramenta liberada só de um lado deixa o outro assistente sem o motivo da falha. `test_parity.py` exige uma decisão para cada ferramenta dos Dots. Cada camada precisa esperar mais que a de trás; senão uma fonte lenta vira um 504 genérico e fecha a sessão. Uma página cheia de `ha_states_read` pode passar de 256 KiB, porque a resposta leva uma cópia em texto e outra estruturada.

A captura da documentação pode estar defasada. Use test_parity.py --dots-stdin só com os nomes atuais do conector para conferir inclusões ou ausências. Compare separadamente os resultados dos dois clientes no mesmo instante de observação.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-no-claude-pela-porta-443-pt-br","category":"IMPORTANT_DISCOVERY","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"scripts/raspberry-vault/vault_edge.py","sha256":"a3eb13c795fd1153ad0871009c6c1bc133c50cbcb1b15f0c2fa91076d06cccde"},{"file":"scripts/raspberry-vault/install.py","sha256":"c4911484216d573541a1aa64aaab660040145ee518bad7539683c40911e77003"},{"file":"scripts/raspberry-vault/tests/test_vault_edge.py","sha256":"0c52319838f6c7bc7066219f8c3cc73a49252c8de80d07b6ffe9c9dff6c1553a"},{"file":"scripts/raspberry-vault/vault_broker.py","sha256":"ae980e2ac1fb5e44923c98f12025fafbb3c06d15d050a842761b18e4ff750939"},{"file":"docs/raspberry-mcp/vault.md","sha256":"6eb72a8feef2882f0d4f48f641d72b5c1b94404e89405b76c8072b85669006c2"}]} -->
## Cofre do Raspberry no Claude pela porta 443

O cofre do Raspberry (Bitwarden) chega ao ChatGPT pelo túnel da OpenAI e ao Claude por um edge OAuth próprio, nunca pelo edge residencial, que continua só com ferramentas de leitura. Conectores personalizados do Claude só alcançam a porta 443: uma URL com outra porta (8443) dá "Não houve resposta desta URL". Como a 443 do Funnel já serve o edge residencial em /, o edge do cofre fica no caminho /cofre. O Funnel tira o prefixo montado e acrescenta o resto ao destino, então também são montados os três endereços de descoberta OAuth com /cofre inserido (oauth-protected-resource, oauth-authorization-server e openid-configuration), e o edge reescreve a ação do formulário de autorização para /cofre/authorize; sem isso o login cairia no edge residencial. O edge tem usuário, porta, armazenamento de tokens e senha com autenticador próprios, e reaproveita o código OAuth residencial como cópia instalada, refeita a cada upgrade do cofre. O broker distingue o túnel do ChatGPT e o edge do Claude pelo UID do socket (claude_uids), nunca por argumento do pedido, para registrar quem travou o cofre. Toda integração nova de assistente deve ter o caminho do Claude planejado desde o início.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-reconciliacao-de-pasta-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/raspberry-mcp/vault.md","sha256":"6eb72a8feef2882f0d4f48f641d72b5c1b94404e89405b76c8072b85669006c2"}]} -->
## Reconciliação de uma mudança de pasta pessoal

Uma edição de pasta pessoal pode chegar ao servidor antes de o CLI falhar ao interpretar a resposta. Uma leitura do cache pode então mostrar a pasta anterior. O broker força a sincronização e compara o item completo com a mudança aprovada antes de declarar sucesso. Um plano consumido exige nova prévia para continuar após falha parcial. A exclusão de pasta pessoal usa o ID e o nome exato, preserva os itens e depende da ausência do ID após sincronização para confirmar o efeito.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-busca-sem-pasta-pt-br","category":"CONSTRAINT","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"docs/raspberry-mcp/vault.md","sha256":"6eb72a8feef2882f0d4f48f641d72b5c1b94404e89405b76c8072b85669006c2"}]} -->
## Cobertura da busca de itens sem pasta

O broker identifica itens sem pasta pelo folderId ausente ou nulo. A primeira página depende de sincronização e leitura integral bem-sucedidas. As continuações usam a mesma observação em memória, mesmo após mudanças no cofre. Falhas de coleta ou expiração do cursor não produzem contagem zero.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-cli-troca-atomica-de-geracao-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-22","evidence":[{"file":"scripts/raspberry-vault/update-root.py","sha256":"fa1ce1d986e7c6a05064f11c3b4d8ad7035afa417e0f02eeae35cd7689c556ff"},{"file":"scripts/raspberry-vault/install.py","sha256":"c4911484216d573541a1aa64aaab660040145ee518bad7539683c40911e77003"},{"file":"scripts/raspberry-vault/tests/test_update_root.py","sha256":"bdbb1fd5a7da9c4de861883972f701fffddb6c9dfa88aa15cbe7835034fde36f"},{"file":"docs/raspberry-mcp/vault.md","sha256":"6eb72a8feef2882f0d4f48f641d72b5c1b94404e89405b76c8072b85669006c2"}]} -->
## Atualização do CLI do cofre por geração

O atualizador do CLI aplica os pisos revisados de dependência e pode reconstruir a mesma versão do CLI. Cada chamada resolve o ponteiro `cli-current` para uma geração estável antes de abrir o CLI. A troca usa um link atômico e preserva as árvores anteriores. Falha na verificação de versão ou de estado de bloqueio restaura o ponteiro anterior e confirma a volta, sem reiniciar o broker.

O atualizador do Node privado usa GNU tar com -xJf. No Debian, mantenha o pacote xz-utils instalado explicitamente. Em caso de node_extract_failed, verifique o executável xz no PATH do worker e rode o teste isolado NodeArchive antes de solicitar outra atualização.

<!-- /memory-record -->

<!-- memory-record {"id":"roteador-leitura-fisica-indeterminada-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2027-01-01","evidence":[{"file":"scripts/raspberry-mcp/router/broker.py","sha256":"1f3e15732d231f8d514452d647ebd08934e857e07a638975b8b86837dbc9d1d6"},{"file":"scripts/raspberry-mcp/router/test_broker.py","sha256":"1df1b816ab5cf5fdb9830bf03c55890b224feef5e74161e23d1938ee98dc5693"},{"file":"homeassistant/tools/router_status.py","sha256":"63a2839a05fde7341636ff14bdfb2dc15d5cdf84010be415846f718f785d2c93"},{"file":"docs/raspberry-mcp/reference/router.md","sha256":"28f62da23155b7515e27b09ea1b75642dae0942b938aade1b351991a1da53724"}]} -->
## Contradição na tabela de portas do roteador

Quando a tabela física indica todas as portas desligadas durante uma sessão WAN conectada, o broker retorna estados de link desconhecidos e explica a contradição em `ports_coverage`. Se a divergência se limitar à WAN, ele conserva as observações das demais portas. O Home Assistant usa estado desconhecido para a contagem física enquanto houver uma porta indeterminada.

A leitura WAN exige um valor explícito do firmware e uma amostra válida. Campo ausente ou indeterminado não confirma queda. Ao voltar a ler uma amostra em cache, preserve o horário original para distinguir retomada da coleta de reconexão WAN.

<!-- /memory-record -->

<!-- memory-record {"id":"bluelink-range-and-fuel-observation-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-22","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"a53eb45fa1ac4deaadbe2a659d187befaaccefe78264801364269ba7d8452a61"},{"file":"homeassistant/tests/test_vehicle_primary_consumption.py","sha256":"161b5b283d5ad787fa2fa83791a56d290711ec221d4f9c39611043507256d314"},{"file":"homeassistant/tools/vehicle_primary_pbev_range.jinja","sha256":"a760e8d98eff35b08f36b38377b6e47f9f60ce8dd72343f993892366e1172c30"},{"file":"homeassistant/dashboards/vehicle_primary.yaml","sha256":"7ad6d838d4f52cbd0616d405accbf886c31931f9e706df44b239921f25a8811a"},{"file":"homeassistant/tools/vehicle_primary_measured_range.jinja","sha256":"cb29dd5d105b0a08b70a6fcd14753626b8fa8cf06fc1d9a7e36f1989a02ad3a3"},{"file":"homeassistant/tools/vehicle_primary_bluelink_window.sql","sha256":"47ef6346ab79ff788f0019bc089453f3f4186668e7f8cbdbe5fb8ed6f9c16607"},{"file":"homeassistant/tests/test_vehicle_primary_measured_range.py","sha256":"6d1f8a7e132e12e5db738f4d652832a00d90c2fd76acd3b70ee9bbaf76e8b7e0"},{"file":"homeassistant/www/vehicle-range-card.js","sha256":"0972d04baa3446fdd8d4af30a06718506421a9a019372d07dff8ee596dda5686"},{"file":"homeassistant/tools/vehicle_primary_range_inputs.jinja","sha256":"7a636dca4c03fe463faffe068ab918acfb6f397458cb9761942537a7b89ff006"},{"file":"homeassistant/tools/vehicle_primary_range_snapshot.jinja","sha256":"21e1c1bb836f84a0695a089fb8631ef82ec8dabc1c22bfd63f3aec51b51952d8"},{"file":"homeassistant/tools/vehicle_primary_range_status.jinja","sha256":"b02b95d642c07b492f369a4276ed3ea22f5c678de5ddf2081ca809ee68616974"}]} -->
## Combustível e autonomia da mesma medição do Bluelink

O sensor de combustível do CCS2 brasileiro registra o percentual do tanque e a autonomia da mesma resposta em um único atributo do Recorder com o horário de medição do provedor, aplicando a mesma correção de relógio do sensor nativo de atualização. Registros antigos sem essa evidência ficam fora do cálculo pareado. Respostas repetidas do cache contam uma vez. O tanque nominal tem 50 L. Preserve a autonomia do provedor e exija consumo independente e verificável antes de exibir uma autonomia calculada à parte.

Uma referência oficial do PBEV pode ser exibida como faixa separada de laboratório quando o ano-modelo foi verificado. Se a versão ou o combustível forem incertos, mantenha limites separados por combustível entre os cenários documentados de cidade e estrada. O ajudante Sensor Template do Home Assistant usa a revisão MCP existente.

A visão geral rotula separadamente a autonomia do provedor e a referência PBEV de várias versões. Na falta de consumo verificado, explicita a ausência da autonomia independente. O modelo legado derivado da autonomia é um diagnóstico à parte; um par completo não basta, pois também exige pelo menos cinco amostras e variação de dez pontos percentuais no tanque.

Para a autonomia automática, use o odômetro e o percentual do tanque em cada resposta bruta do Bluelink. O histórico indexado do nível localiza registros candidatos. Uma alta de pelo menos dez pontos percentuais inicia outra janela, exceto depois de uma queda do nível que nenhum trajeto explica (pior que 3 km/L) e que volta em até 6 h: essa leitura é falha do provedor e é descartada. O tanque novo parte do consumo dos anteriores, que vale 30 L de evidência, e a distância e os litros dele entram desde a primeira leitura. Não volte a exigir queda mínima nem use só o tanque novo: em nove tanques (08 a 12/2026), o tanque novo sozinho errou 22% na mediana aos dez pontos e 50% aos cinco, porque o marcador fica em 100% nos primeiros quilômetros, enquanto a mistura errou de 7% a 8% na mediana (de 8% a 13% dentro do último tanque). O primeiro tanque de todos usa 7,5 km/L. A troca de combustível aparece aos poucos. Recuse leitura fora de 3 a 20 km/L com tolerância de 5 L. Essa estimativa pelo nível do tanque independe da autonomia do provedor. Fotos do painel servem apenas para comparação. Vincule a entidade de dados brutos em configuração privada do helper SQLite do Recorder. Combustível, autonomia do provedor e hodômetro exibidos ou usados por indicadores vêm do portão de coerência do Node-RED (`leituras_carro`, `sensor.vehicle_primary_*_checked`), nunca de um relatório bruto que contradiz os outros.

A previsão de abastecimento usa distância por dia corrido incluindo dias sem uso, a janela atual do tanque e a mediana dos níveis positivos anteriores a pelo menos dois abastecimentos. Exija sete dias de histórico sem regressão do odômetro. Mantenha o modelo anterior por viagem separado em Detalhes. A conferência distingue horários do provedor e de reporte nas duas leituras. Para clientes que omitem atributos, use o sensor auxiliar das entradas do cálculo. Limite o resumo aos 64 caracteres aceitos pelo MCP.

Mantenha um único registro restaurável da autonomia sem condicionar sua disponibilidade. Só uma observação válida mais nova do provedor substitui o valor, os insumos e a hora do cálculo. O painel e as projeções do MCP leem o mesmo registro. A idade parte da observação do provedor, nunca do processamento SQL ou do reporte do HA. Diferencie dado vencido e sincronização pendente de histórico vazio. As duas datas de abastecimento usam esse registro. Mostre o abastecimento detectado em start_time no fuso do Home Assistant mesmo quando refill_time não tiver previsão. O registro aceita SQL `ready` e `insufficient`; este também exige que o hodômetro conferido coincida. O consumo, a distância e os litros guardados bastam para desfazer a mistura, então o consumo trazido dos tanques anteriores não precisa de campo próprio. Recarregar ou editar o helper perde o registro e o consumo aprendido: a conta recomeça em 7,5 km/L, e `refilled` guarda a data vinda do SQL até a próxima leitura. Reiniciar o Home Assistant preserva o registro.

<!-- /memory-record -->

<!-- memory-record {"id":"aviso-unico-por-tentativa-de-comando-remoto-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-17","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"a53eb45fa1ac4deaadbe2a659d187befaaccefe78264801364269ba7d8452a61"},{"file":"nodered/tools/functions/vehicle-primary-remote-command-monitor.js","sha256":"e1d70cf465dc20a9a98413acb6658e35045fbeb6d3bf2a9ef845ff101e586fb1"},{"file":"nodered/tools/functions/vehicle-primary-remote-attempt-open.js","sha256":"5d164ed2ea139b8579032585a3e1a5f73cb66516d51009b5f1b7d72f3841d80a"},{"file":"nodered/tools/functions/vehicle-primary-remote-attempt-ledger.js","sha256":"513eaf25ab6f16d849c752d1b69a1d2f3688046ccdf7540a5f8ef3752f6fe474"},{"file":"nodered/tools/test-vehicle-primary-dashboard-controls.mjs","sha256":"195353d20f1467b5d6a9993a939ac4c0db87536f993527d8ebfd335b196474a2"},{"file":"bindings/private-bindings.example.json","sha256":"f55db31a88dd2db6be670e35d4a85619167e4ae11f3e1a5d58d6fde1245b6db5"}]} -->
## Um aviso por tentativa de comando remoto do veículo

Um comando remoto com falha chega duas vezes ao monitor do Node-RED: a integração publica `failed` no sensor de comando remoto e o `public_bindings.call` bloqueante devolve o mesmo erro ao nó que o enviou. A integração oculta o ID da ação do provedor, e o alias público do sensor expõe só comando, tipo de erro, etapa, motivo, etapa do resultado, `updated_at` e, desde 17/12/2026, `requested_at` (nunca `failed_at` ou `accepted_at`; o `public_bindings` lê a allowlist só quando o Home Assistant inicia). A integração grava `requested_at` a cada `requesting` e o mantém na falha da mesma chamada. Correlacione por um `attempt_id` criado antes da chamada e levado em todo recibo do Node-RED; junte o lado do HA só pelo limite de tentativa dele (`requested_at`, chave `comando|requested_at`, ou a transição do alias para `requesting` enquanto o atributo faltar) quando for a única tentativa do HA iniciada enquanto aquela chamada estava em andamento. Nunca junte por janela de tempo, veículo ou texto. Os nós de chamada pertencem ao monitor, para o observador global não criar um terceiro alerta. Um resultado de comando com falha nunca significa veículo travado ou destravado.

<!-- /memory-record -->
