# Self-hosted Smart Home Platform

[English (default)](README.md) · [Português](README.pt-BR.md)

[![Public validation](https://github.com/gabrafur/my_smart_home/actions/workflows/public-validation.yml/badge.svg)](https://github.com/gabrafur/my_smart_home/actions/workflows/public-validation.yml)
[![Latest release](https://img.shields.io/github/v/release/gabrafur/my_smart_home?sort=semver)](https://github.com/gabrafur/my_smart_home/releases/latest)
[![Home Assistant](https://img.shields.io/badge/Home%20Assistant-platform-18BCF2?logo=homeassistant&logoColor=white)](https://www.home-assistant.io/)
[![Node--RED](https://img.shields.io/badge/Node--RED-event--driven-8F0000?logo=nodered&logoColor=white)](https://nodered.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](https://docs.docker.com/compose/)
[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue)](LICENSE)

A self-hosted, event-driven home-automation platform operated as versioned
infrastructure. Home Assistant, Node-RED, and MQTT form the core; optional
modules add Zigbee, AppDaemon, Matter, observability, and agent-assisted
maintenance. Two optional Model Context Protocol (MCP) servers on the
Raspberry Pi give assistants scoped access to home operations and Bitwarden.
Household state stays private.

![Platform overview: inputs, the automation core, what you get, private state, backup and restore, and the two Raspberry MCPs (Projects and Services, Vault)](docs/assets/smart-home-overview.svg)

[What it adds to Home Assistant](#what-this-adds-to-home-assistant) ·
[What it does](#what-it-does) · [How it works](#how-it-works) ·
[Raspberry MCPs](#raspberry-mcps) ·
[Try it in five minutes](#try-it-in-five-minutes) ·
[Fork it for your home](#fork-it-for-your-home) ·
[Documentation](docs/README.en.md) ·
[Engineering tour](docs/ENGINEERING_TOUR.md) ·
[Changelog](docs/CHANGELOG.md)

## Why this project exists

Reliable home automation is state, failure, and recovery engineering—not just
device commands. This project makes those decisions reviewable through
configuration as code, event-driven flows, stale-state guards, observability,
CI, deterministic restore, and operational documentation.

It also demonstrates how to publish a real platform without publishing the
household. Physical IDs, registries, coordinates, credentials, maps, and
history remain private. Public code uses logical roles (`resident_primary`,
`garage_gate`, `security_panel`, …) and synthetic fixtures; a fresh clone
reproduces the platform, tests, and demo, never the original install.

## What this adds to Home Assistant

Home Assistant already integrates the devices, stores history, and runs
automations. Much of what follows is possible in a plain installation with
enough discipline; here it is the default and is enforced by tooling and CI.

| Concern | Typical Home Assistant setup | This project | Evidence |
| --- | --- | --- | --- |
| Where decisions live | spread across automations, scripts, templates, and dashboard cards | one owner per domain: producers report facts, a Node-RED tab decides, dashboards only display | [who decides what](#who-decides-what) |
| Testing an automation | trigger the real device, or trust the YAML check | every tab has a synthetic `test_mode` that crosses the same gates and ends at a dry-run terminal; CI rejects a tab without a declared test strategy | [manual-test policy](nodered/tools/manual-test-policy.json), [strategy](docs/TESTING_STRATEGY.en.md) |
| Silent failures | an automation that errors stays quiet unless you read the log | a global observer deduplicates failures. Eva gets a private queue for faults she can resolve. The owner gets household alerts, requests for action, and Eva's unresolved alerts after 24 hours. Home Assistant watches Node-RED itself | [alert audience](docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md#alert-audience) |
| Stale or unknown state | the last known value is often treated as the truth | producers classify freshness; `unknown` or stale data never authorizes an effect (arrival, alarm, resume after a power loss) | [resume after a power loss](docs/NODERED_STARTUP_RECOVERY.en.md), [arrival disarm](docs/ALARME_DESARME_CHEGADA_NODERED.en.md) |
| Device identity | entity IDs hard-coded in every automation | logical roles resolved by private bindings; a missing role fails closed, which is what makes a fork portable | [bindings schema](bindings/public-bindings.schema.json), [privacy model](docs/PRIVACY_MODEL.en.md) |
| Updates | update entities and HACS update in place | the nightly chain requires a verified backup before the update subflows. Vendored integrations are audited against upstream | [updates and rollback](docs/CONTAINERS.en.md#updates-and-rollback) |
| Backup and restore | a full snapshot restored as a whole | a manifest of private state, read-only plan and verify, human-approved apply with rollback | [restore contract](docs/RESTORE_CONTRACT.en.md) |
| Configuration as code | often edited in the UI, Git optional | everything versioned; one command validates configuration, flows, layout, docs, and privacy locally and in CI | [Makefile](Makefile), [CI](.github/workflows/public-validation.yml) |
| Sharing the setup | publishing a config risks leaking the household | public/private boundary with scanners that never echo a finding | [boundary](docs/PUBLIC_PRIVATE_BOUNDARY.en.md) |
| AI assistants | Assist or an LLM agent over exposed entities | one MCP for diagnostics and policy-scoped operations, and a separate MCP for Bitwarden workflows | [Raspberry MCPs](#raspberry-mcps) |

## What it does

Home automations live in Node-RED tabs or Home Assistant packages. Optional
capabilities degrade safely when their module or hardware is absent.

| Area | Capabilities | Guides |
| --- | --- | --- |
| Security and access | house alarm, alarm disarm on arrival, garage gate as a single bounded pulse (position never inferred), arrival-context security lighting | [alarm](docs/ALARME_CASA_NODERED.en.md), [arrival disarm](docs/ALARME_DESARME_CHEGADA_NODERED.en.md), [gate](docs/PORTAO_GARAGEM_BOTAO_PULSO.en.md), [security lighting](docs/GUIDE_SUMMARIES.en.md#arrival-context-and-security-lighting) |
| Presence and vehicle | person location, arrival context, resident notifications, Hyundai/Kia vehicle integration with a staged update pipeline, monthly and yearly car mileage | [vehicle](docs/GUIDE_SUMMARIES.en.md#hyundaikia-vehicle-integration), [vehicle updates](docs/GUIDE_SUMMARIES.en.md#vehicle-integration-safe-update-runbook), [car mileage](docs/VEHICLE_MILEAGE_NODERED.en.md), [iCloud re-auth](docs/ICLOUD_MANUAL_AUTH.en.md) |
| Lighting and energy | exterior lighting with per-lamp confirmation and deduplicated failure alerts, power controls, TV Wake-on-LAN, Raspberry Pi cooling | [exterior lighting](docs/ILUMINACAO_EXTERNA_NODERED.en.md), [power](docs/CONTROLE_ENERGIA_HOME_ASSISTANT.en.md), [Wake-on-LAN](docs/WAKE_ON_LAN_TV_SALA.en.md) |
| Dashboards | **Casa** (default, everyone) and admin-only **Sistema**, vehicle, map, and chat; each dashboard follows the viewer's profile language (Portuguese source, generated English copy) | [dashboards](docs/GUIDE_SUMMARIES.en.md#dashboards) |
| Observability | Node-RED failure routing, mobile/Alexa/persistent notification hubs, Zigbee coverage per device and coordinator recovery, Tuya/Internet/VPN monitors, active system disk and I/O, power supply and PMIC telemetry, memory guardian, controlled recovery after power loss | [infrastructure](docs/ZIGBEE_HEALTH_NOTIFICATIONS.en.md), [global failures](docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md), [hubs](docs/GUIDE_SUMMARIES.en.md#notification-hubs), [VPN](docs/VPN_HEALTH_NOTIFICATIONS.en.md), [host](docs/GUIDE_SUMMARIES.en.md#raspberry-pi-system-health), [startup](docs/NODERED_STARTUP_RECOVERY.en.md) |
| Operations | nightly Git and verified off-site backups before updates, with dedicated stages for Tailscale and the Vault's Bitwarden CLI when enabled. Recorder retention and weekly agent documentation review | [Git backup](docs/GIT_BACKUP_NODERED.en.md), [update stages](#nightly-operations-chain), [recorder](docs/RECORDER_RETENTION_NODERED.en.md), [weekly review](docs/WEEKLY_DOCUMENTATION_REVIEW.en.md) |
| AI assistants (optional) | Home Assistant agent chat (Claude Code/Codex), two Raspberry MCPs for home operations and the Bitwarden vault, and Local AI on an RTX GPU | [agent bridge](docs/GUIDE_SUMMARIES.en.md#agent-chat-inside-home-assistant), [Raspberry MCPs](#raspberry-mcps), [Local AI](docs/GUIDE_SUMMARIES.en.md#local-ai-on-an-rtx-gpu) |
| Recovery | manifest-driven backup/restore: read-only plan/verify, human-approved apply with rollback | [restore contract](docs/RESTORE_CONTRACT.en.md) |

The reference host sends an authenticated external heartbeat. The provider's
outage and recovery rules and independent alert delivery still need verification.
See [Raspberry Pi system health](docs/GUIDE_SUMMARIES.en.md#raspberry-pi-system-health).

## How it works

### Architecture

The public core is Home Assistant ↔ MQTT ↔ Node-RED. Zigbee2MQTT, AppDaemon,
cloud-backed integrations, the agent bridge, and both Raspberry MCPs are optional.
The overview above keeps physical devices, private runtime, backup/restore, and
the agent boundary distinct; the
[detailed architecture diagram](docs/assets/smart-home-architecture.svg) shows
every dependency arrow. Bindings and physical state never enter
Git; an encrypted private bundle is applied only after plan, verify, and human
confirmation. See the [Mermaid source and reproduction](docs/assets/README.en.md).

### Raspberry MCPs

- **Raspberry Projects and Services** (`Raspberry: projetos e serviços`)
  provides diagnostics for the host and its services, plus household and
  maintenance operations allowed by local policy. Household actions use an
  allowlist, rate limits, confirmation, and readback. Incident records link
  notifications to maintenance tasks, outcomes, and recovery checks. The
  Claude connector exposes a read-only diagnostics catalog; the optional Claude
  Duet connector reads the same diagnostics as ChatGPT and cannot act.
  [MCP guide](docs/raspberry-mcp/README.en.md) ·
  [Claude connector](docs/raspberry-mcp/remote-connector.en.md)
- **Raspberry Vault** (`Raspberry: cofre`) uses the owner's existing Bitwarden
  vault for browser sign-ins, password rotation, and item organization.
  Credentials go directly from the vault into the isolated browser on the
  Raspberry Pi. Passwords, one-time codes, private keys, and cookies stay
  outside the assistant's tool responses.
  [Vault overview](docs/raspberry-mcp/README.en.md#capabilities-and-limits)

Each MCP has a separate tool catalog and its own outbound OpenAI tunnel for
ChatGPT. The two Claude connectors use separate OAuth gateways and sign-ins.

### Who decides what

Producers report facts; Node-RED owns the decisions; dashboards only display
results. Every functional tab can be exercised with a synthetic `test_mode`
that crosses the same gates as production and stops at a dry-run terminal.

```mermaid
flowchart LR
  subgraph Producers
    S[Sensors · integrations · MQTT]
  end
  subgraph NR[Node-RED tab]
    direction LR
    N[Normalize and validate] --> P[Visible parameters]
    P --> D[Decide]
    D --> G[Gates · dedupe · lifecycle]
  end
  S --> N
  G -->|production| E[Devices and services]
  G -->|test_mode| T[Dry-run terminal: simulated, not dispatched]
  G --> H[Notification hubs]
  NR -. errors and unavailability .-> O[Global observer]
  O -->|owner alerts| H
  O -->|technical faults Eva can resolve| Q[Eva's private queue]
  Q -. still active after 24 h .-> H
  C[Dashboards] -. read canonical state .-> G
```

### Nightly operations chain

```mermaid
flowchart LR
  A[01:00 Git backup] -->|ok| B[Protected off-site backup, verified]
  B -->|receipt| U
  subgraph U[Update surfaces, one subflow each]
    direction TB
    C1[Host packages]
    C2[Home Assistant Core, isolated]
    C3[Other containers]
    C4[Vendored integrations: audit vs upstream]
    C5[Device firmware]
    C6[Tailscale]
    C7[Bitwarden CLI for the Vault]
  end
  A -. failure blocks .-> X[Later stages held and alerted]
  B -. failure blocks .-> X
```

The chain keeps the host running and compares vendored integrations with
upstream before reapplying and testing local changes. The Tailscale stage
checks that the daemon is running and preserved its Serve/Funnel configuration.
It rolls back if verification fails. Optional stages require the corresponding
service to be enabled. The schedule follows the Node-RED container's `TZ`, and a
fresh clone leaves the chain disabled. [Container updates](docs/CONTAINERS.en.md#updates-and-rollback) ·
[Tailscale checks](docs/VPN_HEALTH_NOTIFICATIONS.en.md#nightly-tailscale-update)

## Try it in five minutes

Prerequisites: Linux, Git, Node.js 22 or newer, Python 3, GNU Make, Docker Engine, and
the Compose plugin. Nothing here touches real devices.

```bash
git clone https://github.com/gabrafur/my_smart_home.git smart-home
cd smart-home
make bootstrap-test
make validate-public
make demo
make demo-test
```

The demo covers logical presence, security, lighting, storage, and health
recovery, including alert deduplication, stale-event rejection, and an
in-memory restart. Its implementation imports no network, process, MQTT, or
device-control client. See [Bootstrap and demo](docs/BOOTSTRAP_DEMO.en.md) and
the [deterministic example output](docs/demo-output.md).

### See it running: `make demo-stack`

With Docker, one command starts a synthetic Home Assistant (built-in `demo`
devices), Mosquitto, and Node-RED on `127.0.0.1`, with the Casa and Sistema
dashboards in the same style as the real ones and a Node-RED flow that reads
facts over MQTT, decides, and publishes the result as a dry-run:

```bash
make demo-stack          # prints the demo user and password; HA on :8124, Node-RED on :1881
make demo-stack-down     # removes the demo containers and volumes
```

It uses the same image digests as the real stack, never mounts private state,
and drives no real device. Details:
[Bootstrap and demo](docs/BOOTSTRAP_DEMO.en.md#demo-stack-in-docker).

### Dashboard gallery

The Home, System, and Car dashboard illustrations use synthetic data.

![Casa dashboard with quick access, climate, and lighting controls](docs/assets/generated/dashboard-home.png)

![Sistema dashboard with server health, services, and backups](docs/assets/generated/dashboard-system.png)

![Car dashboard with driving range, location placeholder, and remote controls](docs/assets/generated/dashboard-vehicle.png)

## Fork it for your home

The repository is designed to be forked: logic is written against logical
roles, and everything that identifies a house lives in Git-ignored files.

### Requirements and effort

- **Host:** a 64-bit Linux machine with Docker Engine and the Compose plugin.
  The reference installation is a Raspberry Pi 5 on Debian 13 running Home
  Assistant Core as a container with host networking. There is no Home
  Assistant OS or Supervisor, so add-ons are replaced by containers and
  module profiles; moving from Home Assistant OS means migrating to this
  layout.
- **Memory:** the Compose limits for the core are 3 GiB for Home Assistant,
  1.5 GiB for Node-RED, and 256 MiB for Mosquitto. As an estimate, 4 GB of RAM
  is enough for the core and 8 GB is comfortable with Zigbee, AppDaemon, and
  the agent services.
- **Skills:** Docker Compose, Home Assistant YAML, Node-RED, and Git. The
  flows are generated from versioned sources, so changes go through the
  repository rather than the Node-RED editor alone.
- **Effort (estimate):** five minutes for the demo; an afternoon to a weekend
  to run the core with your own devices mapped to logical roles; the optional
  modules are added one at a time afterwards.

1. **Fork, clone, and protect your commits.**

   ```bash
   make install-git-hooks
   make validate-public
   ```

2. **Pick modules.** The core is `homeassistant`, `nodered`, and `mosquitto`.
   Optional modules (`zigbee`, `vehicle`, `alarm`, `alexa`, `matter`,
   `portainer`, `appdaemon`, `local-ai`, `agent-bridge`,
   `raspberry-specific`, `automation`) are declared with dependencies and safe
   degradation in [`modules/features.json`](modules/features.json). Create
   private templates for the ones you want, for example
   `MODULES=core,zigbee,appdaemon make bootstrap`. Bootstrap never overwrites
   existing files and never invents passwords or coordinates.
3. **Map your devices to logical roles.** Copy
   [`bindings/private-bindings.example.json`](bindings/private-bindings.example.json)
   to `bindings/private/private-bindings.json` and point each role at your own
   entities, services, and MQTT topics. Validate without printing values:
   `node scripts/public-bindings-check.mjs --private bindings/private/private-bindings.json`.
   A missing role fails closed instead of acting on the wrong device.
4. **Fill your secrets.** `.env`, `homeassistant/secrets.yaml`, Mosquitto
   passwords, and Node-RED credentials
   (`node scripts/setup-node-red-security.mjs`); follow
   [installation and restore](docs/INSTALLATION_RESTORE.en.md) step by step.
5. **Adapt what is specific to this house.** Dashboards live in
   `homeassistant/dashboards/` (Portuguese source plus an English catalogue,
   regenerated by `node scripts/dashboard-i18n.mjs`); tunable thresholds sit in
   named parameter groups inside each Node-RED tab; cloud integrations
   (vehicle, alarm, Alexa, iCloud), RTX Local AI, and both Raspberry MCPs are
   optional.
6. **Start the core**, then add module profiles:

   ```bash
   docker compose -f docker-compose.yml -f compose.modules.yml up -d
   docker compose -f docker-compose.yml -f compose.modules.yml --profile zigbee up -d
   ```

7. **Follow releases, not `main`.** `main` receives automated commits every
   day; tagged versions (`vYYYY.MM.N`) are published as GitHub Releases with
   notes from the [changelog](docs/CHANGELOG.md). Rebase or merge your fork
   onto a release tag.
8. **Check before every push**: `make privacy-check-staged` and
   `scripts/security-scan.sh --staged`. The pre-push hook runs the full
   validation.

What stays private in your fork: `.env`, `.local-secrets/`,
`bindings/private/`, `homeassistant/.storage/`, `homeassistant/secrets.yaml`,
`nodered/flows_cred.json`, and service databases. The
[public/private boundary](docs/PUBLIC_PRIVATE_BOUNDARY.en.md) and
[privacy model](docs/PRIVACY_MODEL.en.md) explain the full contract.

## Engineering highlights

| Capability | Evidence | Why it matters |
| --- | --- | --- |
| Modular core | [`modules/features.json`](modules/features.json), [`compose.modules.yml`](compose.modules.yml), [check](scripts/modules-check.mjs) | a clone starts with three services and expands without implicit dependencies |
| Recoverable flows | [`flows.json`](nodered/flows.json), [canvas style guide](docs/node-red/CANVAS_STYLE_GUIDE.en.md), [replays](nodered/tools/test-security-recovery-flow.mjs), [adversarial cases](nodered/tools/test-security-recovery-adversarial.mjs) | restarts, event order, and invalid state fail safely |
| Testable flows | [manual-test policy](nodered/tools/manual-test-policy.json), [global observer replay](nodered/tools/test-global-flow-observer.mjs) | every tab declares how it is tested without a real occurrence or physical effect |
| Observability | [monitoring](docs/ZIGBEE_HEALTH_NOTIFICATIONS.en.md), [VPN health](docs/VPN_HEALTH_NOTIFICATIONS.en.md), [global Node-RED failures](docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md), [Codex alerts](docs/CODEX_ALERTAS_NODERED.en.md), [host health](docs/GUIDE_SUMMARIES.en.md#raspberry-pi-system-health), [runtime tests](nodered/tools/test-infrastructure-monitoring-runtime.mjs) | outage, recovery, and deduplication are testable states, not only logs |
| Bounded AI tools | [Projects and Services architecture](docs/raspberry-mcp/architecture.en.md), [live state](docs/raspberry-mcp/reference/home-assistant-states.en.md), [household actions](docs/raspberry-mcp/reference/household-lights.en.md), [Vault overview](docs/raspberry-mcp/README.en.md#capabilities-and-limits) | local policy limits household operations, and the isolated vault broker handles credential use |
| Operational policies | [recorder retention](docs/RECORDER_RETENTION_NODERED.en.md), [weekly review](docs/WEEKLY_DOCUMENTATION_REVIEW.en.md), [restore contract](docs/RESTORE_CONTRACT.en.md) | schedules, thresholds, and recovery ownership stay versioned and reviewable |
| Public/private boundary | [schema](bindings/public-bindings.schema.json), [model](docs/PRIVACY_MODEL.en.md), [scanner](scripts/privacy-check.mjs) | logic remains reviewable without exposing topology or physical identities |
| Disaster recovery | [manifest](restore/private-state-manifest.yaml), [implementation](scripts/restore.mjs), [tests](scripts/restore.test.mjs) | verify is read-only; apply validates its destination and prepares rollback |
| Canonical validation | [Makefile](Makefile), [CI](.github/workflows/public-validation.yml), [strategy](docs/TESTING_STRATEGY.en.md) | one local/remote command covers configuration, docs, privacy, and runtime |
| Provenance | [inventory](docs/DEPENDENCY_PROVENANCE.en.md), [notices](THIRD_PARTY_NOTICES.md) | vendored versions, licenses, and local deltas are explicit |
| Agent context | [contract](docs/GUIDE_SUMMARIES.en.md#versioned-agent-memory), [recovery](scripts/ai-context-recovery.mjs) | agents resume from commit and public memory, never automatic private runtime |

Want one piece rather than the whole house? The
[reusable components catalogue](docs/REUSABLE_COMPONENTS.en.md) lists what can
be copied or extracted (layout validator, failure observer, notification hubs,
bindings, restore engine, scoped MCP tools) and how.

The [staged engineering tour](docs/ENGINEERING_TOUR.md) offers a 30-second
architecture scan, a five-minute reliability/privacy review, and a 15-minute
implementation walkthrough.

## Execution boundaries

| Area | What runs | What never happens automatically |
| --- | --- | --- |
| Demo | in-memory logical events, no network/process/MQTT/device clients | no physical command or private-state read |
| Validation | parsers, scanners, tests, and an isolated Node-RED container with fixtures | it does not start the household stack or restore a real backup |
| Core | Home Assistant, Node-RED, and Mosquitto after private setup | optional modules are never inferred or enabled |
| Integrations | only with the selected module, binding, secret, and hardware | absence degrades safely; registries are not migrated |
| Restore | read-only plan/verify | apply needs a destination, explicit token, and human presence |
| Projects and Services MCP | diagnostics and operations admitted by local policy, with readback for household actions | the household action allowlist excludes host shutdown or reboot, Home Assistant administration, and the raw gate relay |
| Vault MCP | Bitwarden workflows mediated by the isolated broker and browser | household tools and credential export are outside its scope |
| Agents/Local AI | optional, allowed to process bounded public context | no secrets, production approval, security decision, or destructive authority |

## Backup and restore

The repository is the public layer; installation recovery state belongs in an
encrypted private bundle. Use `backup-plan`, `backup-verify`, `restore-plan`,
and `restore-verify`; `restore-apply` requires a confirmation token. Full
contract: [RESTORE_CONTRACT](docs/RESTORE_CONTRACT.en.md).
The public off-site policy is a disabled example; an installation's active
policy belongs in the Git-ignored `.local-secrets/` directory. When updating an
older installation, copy and verify its former tracked policy **before** pulling
the version that removes it. The recorded restore drills checked archive
structure, checksums, and selected database integrity; they did not start
restored services.

## Security and privacy

Scanners never echo a finding's value. Report vulnerabilities through
[SECURITY](SECURITY.md), never a public issue. Vendored dependencies retain
their own licenses and notices.

## Repository map

```text
homeassistant/   Configuration, dashboards (+ generated English copies), packages, integrations
nodered/         Flows, settings, layout tools, and runtime replays
bindings/        Public schema and synthetic example
modules/         Core/optional feature graph
restore/         Private-state manifest and schema
scripts/         Bootstrap, demo, restore, scanners, and validation
  raspberry-mcp/    Projects and Services MCP
  raspberry-vault/  Vault MCP
ia-bridge/       Optional Home Assistant agent bridge
docs/            Operations, architecture, cases, bilingual portfolio
.codex/memories/ Sanitized public agent memory
```

## Stack

Home Assistant · Node-RED · Mosquitto/MQTT · Zigbee2MQTT · AppDaemon · Matter
Server · Docker Compose · Node.js · Python · YAML/Jinja · GitHub Actions ·
Mermaid · MCP · optional Codex/Claude/Local AI.

## License and contributions

Original project code, configuration, flows, and documentation are licensed
under [GNU GPL v3.0 only](LICENSE) (`GPL-3.0-only`). Forks are welcome, and so
are contributions back through pull requests; see
[CONTRIBUTING](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).
Private use does not require publication. If you distribute a covered modified
version, provide its corresponding source and required notices to recipients
under the GPL. Vendored components retain their own licenses and authorship;
see [third-party notices](THIRD_PARTY_NOTICES.md).

## Disclaimer

This is an independent engineering portfolio project. It is not a security
product, emergency service, or ready-made image for every household. Cloud
integrations and trademarks belong to their owners. Assess licensing, hardware,
risk, and local regulation before operating physical effects.
