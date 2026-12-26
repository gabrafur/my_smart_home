# Documentation

[Português (primary)](README.md) · [English](README.en.md)

This index separates current reference documentation from historical records.
Entity and device names in feature guides are identifiers from the versioned
configuration. Real addresses, credentials, coordinates, MAC addresses, and
physical identifiers must appear only as placeholders.

## Start here

| Document | Use it for | Portuguese |
| --- | --- | --- |
| [Technical portfolio tour](ENGINEERING_TOUR.md) | 30-second, 5-minute, and 15-minute evidence paths | [Português](ENGINEERING_TOUR.pt-BR.md) |
| [English guide summaries](GUIDE_SUMMARIES.en.md) | An overview of feature and operations guides, their contracts, and how they are tested | [Portuguese guides](README.md) |
| [Reusable components](REUSABLE_COMPONENTS.en.md) | Pieces you can use in other projects, their dependencies, and how to extract them | [Português](REUSABLE_COMPONENTS.md) |
| [Changelog](CHANGELOG.md) | Monthly features and performance changes from commits | bilingual single file |
| [Installation and restore](INSTALLATION_RESTORE.en.md) | Fresh clones, recovery, and host migration | [Português](INSTALACAO_RESTAURACAO_SMART_HOME.md) |
| [Deterministic restore contract](RESTORE_CONTRACT.en.md) | Manifest, bundle, plan/verify/apply, and AI context | [Português](RESTORE_CONTRACT.md) |
| [Bootstrap, modules, and demo](BOOTSTRAP_DEMO.en.md) | Minimum clone, optional features, and synthetic scenario | [Português](BOOTSTRAP_DEMO.md) |
| [Containers](CONTAINERS.en.md) | Images, ports, volumes, dependencies, and operations | [Português](CONTAINERS.md) |
| [Weekly documentation review](WEEKLY_DOCUMENTATION_REVIEW.en.md) | Schedule, scope, credentials, and recovery | [Português](REVISAO_DOCUMENTACAO_SEMANAL.md) |
| [Native automation boundary](HOME_ASSISTANT_NATIVE_AUTOMATIONS.en.md) | Criteria for keeping automations in Home Assistant or moving them to Node-RED | [Português](AUTOMACOES_NATIVAS_HOME_ASSISTANT.md) |
| [Public-repository security audit](AUDITORIA_SEGURANCA_REPO_PUBLICO.en.md) | Publishing, rotation, and Git history | [Português](AUDITORIA_SEGURANCA_REPO_PUBLICO.md) |
| [Bluetooth and Matter](BLUETOOTH_MATTER.en.md) | D-Bus, host networking, and commissioning | [Português](BLUETOOTH_MATTER.md) |
| [Raspberry Pi health](RASPBERRY_PI_SYSTEM_HEALTH.en.md) | Host metrics, storage read retries, per-occurrence notices, and 30-day Logbook history | [Português](RASPBERRY_PI_SYSTEM_HEALTH.md) |
| [Home Assistant dashboards](DASHBOARDS.en.md) | Casa (default, everyone), admin-only Sistema, Creta, Map and Chat: audience, views and design rules | [Português](DASHBOARDS.md) |
| [Host memory guardian](HOST_MEMORY_GUARDIAN.en.md) | Bounded memory relief for allowlisted abandoned temporary artifacts and disconnected remote-development sessions | [Português](HOST_MEMORY_GUARDIAN.md) |
| [Storage audit — phase 2](operations/storage-audit-phase-2.en.md) | Developer tools, cache, PM2, Docker cleanup, and recorder analysis | [Português](operations/storage-audit-phase-2.md) |
| [Infrastructure monitoring](ZIGBEE_HEALTH_NOTIFICATIONS.en.md) | Zigbee, Tuya, and Internet failure/recovery in Node-RED | [Português](ZIGBEE_HEALTH_NOTIFICATIONS.md) |
| [Codex remote access recovery](CODEX_REMOTE_RECOVERY.en.md) | Runbook for SSH/App Server detection, idempotent automatic recovery, and Tailscale separation | [Português](CODEX_REMOTE_RECOVERY.md) |
| [Entity exposure for Eva](EXPOSICAO_ENTIDADES_EVA.en.md) | Expose by default; exclusion rules, nightly review in atualizacoes_diarias, and fail-closed policy writes | [Português](EXPOSICAO_ENTIDADES_EVA.md) |
| [Codex models](CODEX_MODELOS.en.md) | Always the newest of the category; nightly stage in atualizacoes_diarias and the sealed maintenance profile | [Português](CODEX_MODELOS.md) |
| [Raspberry MCP administration and portability](raspberry-mcp/README.en.md) | Delegated server administration, schemas, installation, client connections and revocation; current acceptance and deployment limits are explicit | [Português](raspberry-mcp/README.md) |
| [MQTT access rotation](MQTT_CREDENTIAL_ROTATION.en.md) | Stages, rollback and who uses the access | [Português](MQTT_CREDENTIAL_ROTATION.md) |
| [Native MQTT metadata observation](MQTT_SOURCE_OBSERVER.en.md) | Opt-in source candidate: fixed seven-class metadata, visual policy, verified SDK build and data-only recovery; installation and permanent access remain separately approved | [Português](MQTT_SOURCE_OBSERVER.md) |
| [Global Node-RED failure notifications](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md) | Flow errors, runtime unavailability, and the optional mobile delivery test | [Português](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md) |
| [Canonical Node-RED notification hubs](NODERED_NOTIFICATION_HUBS.en.md) | Contracts for mobile, Alexa, and HA persistent hubs, fail-closed recipients, and the migration equivalence matrix | [Português](NODERED_NOTIFICATION_HUBS.md) |
| [Node-RED ELK layout engine](node-red/ELK_LAYOUT_ENGINE.en.md) | Runbook for dry-run planning, the visual-only allowlist, quality gates, idempotency, and safe rollback | [Português](node-red/ELK_LAYOUT_ENGINE.md) |
| [VPN health notifications](VPN_HEALTH_NOTIFICATIONS.en.md) | Runbook for sanitized host health, internet-outage suppression, and deduplicated VPN alerts | [Português](VPN_HEALTH_NOTIFICATIONS.md) |
| [Home Assistant agent bridge](CHAT_CLAUDE_CODE_HA.en.md) | Claude Code/Codex in the UI | [Português](CHAT_CLAUDE_CODE_HA.md) |
| [Codex + Local AI with RTX 4070](LOCAL_AI_RTX_4070.en.md) | Local inference, network, telemetry, and fork reproduction | [Português](LOCAL_AI_RTX_4070.md) |
| [Local AI RTX release integration](../local-ai-integration/README.md) | Lock, checksum, immutable install, and rollback | English summary |
| [Deployment-specific Local AI research](../local-ai-research/README.md) | Datasets, harnesses, and historical benchmark limits | English summary |
| [Versioned agent memory](MEMORIA_VERSIONADA_AGENTES.en.md) | Authority, privacy, maintenance, and validation of AI memory | [Português](MEMORIA_VERSIONADA_AGENTES.md) |
| [Codex project memory audit](CODEX_PROJECT_MEMORY_AUDIT.en.md) | Baseline capture gap, isolated cross-session retrieval, source-validated notes, and a Stop review checkpoint requiring client activation | [Português](CODEX_PROJECT_MEMORY_AUDIT.md) |
| [Privacy model](PRIVACY_MODEL.en.md) | Public roles, sanitization, scanning, and public memory | [Português](PRIVACY_MODEL.md) |
| [Public/private boundary](PUBLIC_PRIVATE_BOUNDARY.en.md) | Bindings, bootstrap, safe degradation, and compatibility | [Português](PUBLIC_PRIVATE_BOUNDARY.md) |
| [Testing strategy](TESTING_STRATEGY.en.md) | Levels, discovery, CI, and no-household boundaries | [Português](ESTRATEGIA_DE_TESTES.md) |
| [Dependency provenance](DEPENDENCY_PROVENANCE.en.md) | Vendored code, licenses, deltas, locks, and digests | [Português](DEPENDENCY_PROVENANCE.md) |
| [Licensing decision](LICENSING_DECISION.md) | First-party/vendored inventory, realistic options, and template contradiction | [Português](LICENSING_DECISION.pt-BR.md) |
| [GitHub repository settings](GITHUB_REPOSITORY_SETTINGS.en.md) | Observed state, template, ruleset, and manual checklist | [Português](GITHUB_REPOSITORY_SETTINGS.md) |
| [Commit convention](COMMIT_CONVENTION.en.md) | Format, types, scopes, breaking changes, and validation | [Português](CONVENCAO_COMMITS.md) |
| [Documentation assets](assets/README.en.md) | Mermaid source, SVG, social preview, and reproduction | [Português](assets/README.md) |

## Node-RED operations

The English runbooks link back to the primary Brazilian Portuguese versions.

- [Daily Git backup](GIT_BACKUP_NODERED.en.md) — first stage of the nightly chain
- [Recorder retention](RECORDER_RETENTION_NODERED.en.md) — selective history compaction and purge
- [Resume after a power loss](NODERED_STARTUP_RECOVERY.en.md) — canonical authorization to resume external tasks
- [Canonical Codex alerts](CODEX_ALERTAS_NODERED.en.md) — level and delivery of Codex usage alerts
- [Zigbee coordinator recovery](ZIGBEE_COORDINATOR_RECOVERY.en.md) — validated backup, bounded reconnection, last-good copy
- [Omada EAP650 APs](OMADA_AP_FIRMWARE.en.md) — official versions, missing installed reading and read-only daily check
- [SLZB coordinator](SLZB_COORDINATOR.en.md) — applied settings, credentials, coverage diagnosis and proposed improvements
- [Canvas style guide](node-red/CANVAS_STYLE_GUIDE.en.md) and [visual migration inventory](NODERED_VISUAL_MIGRATION_INVENTORY.en.md)
- [Manual iCloud re-authentication](ICLOUD_MANUAL_AUTH.en.md) (English) · [Português](ICLOUD_MANUAL_AUTH.md)
- [Shared iCloud entry repair and acceptance](ICLOUD_WAITING_REPAIR.en.md) · [Português](ICLOUD_WAITING_REPAIR.md)

## Feature guides

The feature guides below link to the complete English versions. The system's
primary operating language is Brazilian Portuguese.

- [External lighting in Node-RED](ILUMINACAO_EXTERNA_NODERED.en.md)
- [House alarm in Node-RED](ALARME_CASA_NODERED.en.md)
- [Arrival context and security lighting in Node-RED](ILUMINACAO_SEGURANCA_NODERED.en.md)
- [Security flow state and recovery inventory](SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.en.md)
- [Alarm disarm on arrival](ALARME_DESARME_CHEGADA_NODERED.en.md)
- [Moni Mobile / Intelbras integration](INTEGRACAO_MONI_MOBILE_INTELBRAS.en.md)
- [Hyundai/Kia integration](VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.en.md)
- [Nightly vehicle lock reminder](VEHICLE_LOCK_REMINDER_NODERED.en.md) · [Português](LEMBRETE_TRAVAR_CARRO_NODERED.md)
- [Car mileage (month, previous month and year)](VEHICLE_MILEAGE_NODERED.en.md) · [Português](QUILOMETRAGEM_CARRO_NODERED.md)
- [Checked car readings (odometer, fuel and range)](VEHICLE_READINGS_NODERED.en.md) · [Português](LEITURAS_CARRO_NODERED.md)
- [House energy meter](ENERGY_METER_NODERED.en.md) · [Português](MEDIDOR_ENERGIA_NODERED.md)
- [Hyundai/Kia safe-update runbook](VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.en.md)
- [Garage gate: local relay](PORTAO_GARAGEM_RELE_LOCAL.en.md)
- [Garage gate: pulse button](PORTAO_GARAGEM_BOTAO_PULSO.en.md)
- [Pedestrian gate: manual button](PORTAO_PEDESTRES_BOTAO.en.md)
- [Power control](CONTROLE_ENERGIA_HOME_ASSISTANT.en.md)
- [TV Wake-on-LAN](WAKE_ON_LAN_TV_SALA.en.md)

### Feature summaries

- **House alarm (`alarme_casa`).** The single place that decides, records and
  executes arm/disarm through the logical `security_panel` binding. Voice,
  CarPlay and confirmed-arrival requests converge on it; retry interval,
  warning cadence and attempt limit live in a visible parameter group that
  rejects out-of-range values while keeping the last valid one. Test injects
  use isolated synthetic state and end at a dry-run terminal.
- **Alarm disarm on arrival (`alarme_desarme_chegada`).** Consumes only
  `security.arrival.v1` contracts from the location and vehicle flows (no GPS
  logic of its own), asks for confirmation through an actionable notification,
  and disarms only after someone taps *Disarm*. Producers persist a 10-minute
  dedupe, so a restart never re-creates a confirmation; stale or `unknown`
  snapshots never count as an arrival.
- **Arrival context and security lighting.** Five tabs split people location,
  vehicle context, the joint `anyone_away` policy, resident notifications and
  the floodlight decision, so lighting never sees trackers, coordinates or
  vehicle details.
- **Garage gate pulse.** Node-RED is the only controller of the dry-contact
  relay: one accepted request produces exactly `ON → 700 ms → OFF`, never
  retries `ON`, starts the cooldown before publishing, and only sends `OFF` to
  a relay last reported `ON`. There is no position sensor, so position is never
  inferred and the relay is hidden from every dashboard.
- **Global failure observer (`observabilidade_global`).** A generator adds a
  `catch`/`status` group with a named link to every functional tab. Errors
  alert immediately with six-hour per-signature silencing; Home Assistant and
  MQTT node errors are suppressed while the shared connection is down and for
  90 seconds after reconnection, and only explicit disconnection text opens a
  shared incident. Alerts go through the mobile and persistent notification
  hubs, which resolve logical recipients through private bindings.
- **Nightly chain.** Git backup, then a verified protected off-site backup,
  then separate update subflows (host packages, Home Assistant Core, other
  containers, Codex CLI, vendored integrations audited against upstream, device
  firmware). A failure holds later stages; the host is never rebooted; unknown
  update sources fail closed. Details: [Containers](CONTAINERS.en.md#updates-and-rollback).

Across these guides, cloud vehicle/alarm integrations are optional inputs, and
power and host-health features expose only controlled actions and local metrics.

## Historical records

- [Public repository audit](AUDITORIA_SEGURANCA_REPO_PUBLICO.en.md)
- [Git history cleanup handoff](HANDOFF_LIMPEZA_HISTORICO_GIT.en.md)
- [Storage audit — phase 1](operations/storage-audit.en.md)
- Node-RED layout before standardisation (2026-09): [audit](archive/node-red-layout-audit-2026-09.en.md) and [pre-existing blockers](archive/node-red-layout-validation-blockers-2026-09.en.md)
- Local AI benchmarks: [2026-08-16](LOCAL_AI_BENCHMARK_2026-08-16.en.md),
  [high potential](LOCAL_AI_HIGH_POTENTIAL_BENCHMARK_2026-08-24.en.md),
  [quality bake-off](LOCAL_AI_QUALITY_BAKEOFF_2026-08-25.en.md), and
  [restricted pivot](LOCAL_AI_RESTRICTED_PIVOT_2026-08-25.en.md)

These records are sanitized technical cases. They retain the problem, cause,
T0/T+ investigation, fix, validation, and lessons without household chronology,
names, routes, or private identifiers.

## Portfolio

- [Technical portfolio tour — English](ENGINEERING_TOUR.md) ·
  [Português](ENGINEERING_TOUR.pt-BR.md)
- [LinkedIn project — English](portfolio/linkedin-project-en.md) ·
  [Português](portfolio/linkedin-project-pt-BR.md)
- [Technical case study — English](portfolio/technical-case-study-en.md) ·
  [Português](portfolio/technical-case-study-pt-BR.md)
- [Deterministic demo output — English](demo-output.md) ·
  [Português](demo-output.pt-BR.md)

## Maintenance policy

- Brazilian Portuguese remains the primary operating-documentation language;
  the root `README.md` is English so GitHub has an international landing page.
- Every public human document declares its area and strategy in
  [`i18n-manifest.json`](i18n-manifest.json).
- `full pair` documents must change in both languages; `summary pair`,
  `archived`, and `third-party/not-translated` are explicit policies, not
  forgotten translations.
- Port, volume, variable, image, or procedure changes must update both language
  versions in the same change.
- Examples use placeholders or documentation-reserved addresses, never real
  household values.
- `make validate-public` verifies links, required bilingual pairs, public agent
  memory, and mechanically detectable privacy rules.

<!-- mcp-maintenance-docs-index-v1 -->

## Raspberry MCP

The [Raspberry MCP English guide](raspberry-mcp/README.en.md) covers
administration and portability, the remote Claude connector, household tools,
Node-RED administration, notifications, task control, and maintenance records.
The canonical Portuguese guide is [raspberry-mcp/README.md](raspberry-mcp/README.md).
