# English summaries of the Portuguese guides

[Documentation index](README.en.md) · [Índice em português](README.md)

Brazilian Portuguese is the project's operating language, so most detailed
guides are written in it. This page gives an English reader the essentials of
each one: what it does, the contract it keeps, and how it is tested. Every
section links to the full Portuguese guide, which remains the source of truth;
browser translation works well on those pages because code, entity names, and
commands are left as they are.

Guides that already have a complete English version are not repeated here:
[house alarm](ALARME_CASA_NODERED.en.md),
[garage gate pulse](PORTAO_GARAGEM_BOTAO_PULSO.en.md),
[global failure notifications](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md),
[infrastructure monitoring](ZIGBEE_HEALTH_NOTIFICATIONS.en.md),
[containers and updates](CONTAINERS.en.md), and
[restore contract](RESTORE_CONTRACT.en.md).

Shared pattern: every Node-RED tab below keeps its tunable values in a visible
parameter group with limits (an invalid value is rejected and the last valid
one is kept), separates production from a synthetic `test_mode` only at the
final effect, ends tests at a dry-run terminal (`simulated: true`,
`dispatched: false`), and reports failures to the global observer.

## Security and presence

### Alarm disarm on arrival

The `alarme_desarme_chegada` tab consumes only `security.arrival.v1` arrival
contracts from the location and vehicle flows; it has no GPS logic of its own.
It asks for confirmation through an actionable notification and disarms only
after someone taps *Disarm*. Producers keep a 10-minute dedupe in persistent
storage, so a restart never re-creates a confirmation, and stale or `unknown`
snapshots never count as an arrival.
Full guide: [ALARME_DESARME_CHEGADA_NODERED.md](ALARME_DESARME_CHEGADA_NODERED.md).

### Arrival context and security lighting

Five tabs split responsibilities: people location, vehicle context, the joint
`anyone_away` policy, resident notifications, and the floodlight decision. The
lighting decision never sees trackers, coordinates, or vehicle details; it
receives only the canonical context. Restart, event order, and invalid state
are covered by recovery replays and adversarial cases.
Full guide: [ILUMINACAO_SEGURANCA_NODERED.md](ILUMINACAO_SEGURANCA_NODERED.md).

### Exterior lighting

The `iluminacao_externa` tab switches the exterior lights by manual command,
sunset, and dawn. It does not talk to the alarm, and an outage of Node-RED
during a solar event is never compensated by switching lights on later; a
missed sunset can only be recovered by an explicit actionable notification.
Each command waits at most 60 seconds for a strictly later readback; success,
a valid divergence, or expiry closes the expectation, and late callbacks or
manual changes never reopen old commands.
Since 2026-12-05 the flow also closes a per-lamp result once per command (when
every lamp answered, at the window deadline, or after a restart) from
Zigbee2MQTT reports and logged radio failures, and sends one deduplicated
notice naming the lamp and the cause; the command is never repeated.
Full guide: [ILUMINACAO_EXTERNA_NODERED.md](ILUMINACAO_EXTERNA_NODERED.md).

### Hyundai/Kia vehicle integration

A locally maintained fork of the `kia_uvo` custom integration connects to the
Hyundai Bluelink Brazil API and exposes location, status (engine, doors, fuel),
and controls as Home Assistant entities used by the arrival flows. The guide
records the API changes that broke it over time (obsolete endpoints, a new
status format, an application ID rotated by the vendor) and why each fix was
made, which is useful to anyone running the same integration.
Full guide: [VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md](VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md).

### Vehicle integration safe-update runbook

HACS is never allowed to overwrite the local delta. The upstream base is
pinned in `scripts/kia-uvo-upstream.json`; an unattended worker merges a new
upstream release in a temporary clone and publishes only a candidate branch;
a separate promoter revalidates it on the host, applies it with backup and
rollback, confirms one real polling cycle, and only then commits to `main`.
Audit failures carry a closed set of reason codes, never raw messages or URLs.
Full guide: [VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md](VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md).

## Dashboards and controls

### Dashboards

Dashboards are split by audience, not technology: **Casa** (default, everyone),
the admin-only **Sistema** (health, server, Codex, GPU), vehicle, map, and
chat. Each is written once in Portuguese under `homeassistant/dashboards/`;
`node scripts/dashboard-i18n.mjs` generates the English copies from a phrase
catalogue, and its `--check` mode fails if a copy is stale, still contains
Portuguese, or changes any entity, action, condition, or template logic.
Dashboards only display canonical state; they never recompute decisions.
In Sistema, **Saúde** is the lobby, in order of importance: a conditional
"needs attention" block, server state with the four vital signs, services,
backups, host commands (always confirmed), then Codex and RTX. Each heading
opens its detail tab (Server, Network and backups, Batteries, Codex, RTX), and
each measurement appears once: the current value in the lobby, its history in
the tab. Status colours map one-to-one to producer states. Time follows one
rule: past events relative, future schedules as date and time, durations as
totals, "since when" from the state's own `last_changed`, and null clocks are
hidden instead of rendered as the epoch. The external IP comes from an hourly
`command_line` sensor and stays out of Eva's exposure and the dashboard
projection; phone batteries live in the native Maintenance panel because the
repository is public. On a computer, tall Server, Codex and RTX sections span several grid rows so
short ones pack beside them; the phone order is unchanged.
Full guide: [DASHBOARDS.md](DASHBOARDS.md).

### Power control

Home Assistant scripts restart or shut down the Raspberry Pi (through the
host's systemd D-Bus interface) and a Windows PC (over SSH, with host and user
kept in `secrets.yaml`). Both paths have `--dry-run` and `--check-only` modes
so they can be tested without powering anything off.
Full guide: [CONTROLE_ENERGIA_HOME_ASSISTANT.md](CONTROLE_ENERGIA_HOME_ASSISTANT.md).

### TV Wake-on-LAN

Home Assistant 2026.8 removed the Samsung TV integration's implicit
Wake-on-LAN. The replacement is an explicit automation on the integration's
own `samsungtv.turn_on` trigger that sends a magic packet to a MAC address
kept in `secrets.yaml`, so dashboards, voice assistants, and automations keep
working with `media_player.turn_on`.
Full guide: [WAKE_ON_LAN_TV_SALA.md](WAKE_ON_LAN_TV_SALA.md).

## Notifications and observability

### Notification hubs

Business flows never call phones, Alexa, or persistent notifications directly.
Three hub tabs (mobile, Alexa, Home Assistant persistent) are the only output
boundary. Callers send a message, a logical source, an explicit list of
logical recipients (`resident_primary`, `resident_secondary`), and a profile
(`simple`, `actionable`, `background_command`); the hub resolves recipients
through private bindings and fails closed on an unknown role. The guide also
covers delivery confirmation, a seven-day private history, and the migration
equivalence matrix.
Full guide: [NODERED_NOTIFICATION_HUBS.md](NODERED_NOTIFICATION_HUBS.md).

### Notification standard

Phone and Home Assistant notifications share one layout: "Area: subject"
titles, a severity marker on the phone only (red, orange, green, blue, test),
local time instead of ISO UTC, and Markdown sections with an origin footer in
Home Assistant. Every notification exists in pt-BR and English; each recipient
gets the version in their language (all residents read pt-BR today). New
notifications must send the English translation.
Full guide: [NOTIFICACOES_PADRAO.md](NOTIFICACOES_PADRAO.md).

### VPN health

A host publisher checks the local Tailscale state once a minute and publishes
a sanitized retained report (logical role, state, normalized reason, time)
over MQTT; addresses, host names, and tailnet topology never leave the host.
The `monitoramento_vpn` tab suppresses VPN alerts while the internet monitor
already reports an outage, opens an incident after 120 s of failure, treats a
report older than 180 s as a telemetry incident, sends a recovery after 60 s
of health, and repeats an open incident only after 24 hours. It also warns
before Tailscale keys expire.
The nightly `tailscale` stage in `atualizacoes_diarias` (05:30) upgrades the
Tailscale package on its own, outside the DietPi apt run: a fixed Root helper
keeps the package on hold, installs only a newer candidate, requires the daemon
Running on the new version with the same serve/funnel configuration, and
otherwise reinstalls the previous version.

Full guide: [VPN_HEALTH_NOTIFICATIONS.md](VPN_HEALTH_NOTIFICATIONS.md).

### Raspberry Pi system health

A collector publishes CPU temperature, load, and frequency, memory and swap,
disk, network, uptime, and firmware throttling to the Sistema dashboard's
Server tab. Storage capacity and I/O follow the active system disk, whether
it is an SD card or an SSD. The dashboard also shows the negotiated power
supply limit, power-management chip (PMIC) readings, and kernel events for
the active disk. Missing or stale disk and power readings remain unknown.
A firmware throttling or undervoltage event is a warning only in the hour after
it first appears; after that it stays visible as history until the next reboot,
and an active condition is critical.
A Node-RED tab drives cooling as the CPU warms up. Since 11/12/2026 the Server
tab shows that emergency AC plan as ready, hot, holding the AC, failed or blocked,
with the rule in force, the last peak above its trigger with how long it lasted,
and the last time it took the AC. The guide documents the
reference host (Raspberry Pi 5, Debian 13,
Home Assistant Core in Docker with host networking, no Supervisor) and the
known limits of each metric. Storage Health shows "service running"
(`binary_sensor.nodered_runtime`, from the Node-RED LWT) apart from the latest
run outcome (`sensor.raspberry_pi_storage_health_run`), which Home Assistant
marks unavailable through `expire_after` when the flow stops producing.
The reference host sends an authenticated outbound heartbeat to Healthchecks.
An accepted heartbeat confirms delivery to the provider. The outage and recovery
rules and independent alert delivery still need verification.
Since 12/12/2026 the Server tab also shows the system SSD's NVMe health (temperature,
critical warning, media errors and wear), read every 5 minutes by a read-only root unit; Eva
reads the same values through `ha_states_read`. Guide:
[RASPBERRY_PI_SSD_HEALTH.en.md](RASPBERRY_PI_SSD_HEALTH.en.md).
Full guide: [RASPBERRY_PI_SYSTEM_HEALTH.md](RASPBERRY_PI_SYSTEM_HEALTH.md).

### Codex usage alerts

The `alertas_codex` tab is the only place that decides the level and delivery
of AI-usage alerts (warning at 70 %, critical at 90 %, cache efficiency, extra
credit balance, cooldowns). Home Assistant only produces raw telemetry and
displays the canonical level. The cooldown starts only after Home Assistant
accepts at least one delivery channel; pending deliveries are retried.
Full guide: [CODEX_ALERTAS_NODERED.md](CODEX_ALERTAS_NODERED.md).

## Operations

### Daily Git backup

The `backup_git` tab schedules the repository backup at 01:00 in the Node-RED
container's time zone, as the first stage of the nightly chain. The container
gets no checkout, SSH key, `sudo`, or Docker socket: it only drops a request
file that a minimal host worker picks up and runs with reduced priority. The
helper fetches but never pulls, so a diverged checkout refuses the backup
until a person reconciles it. Success, failure, and deferral are separate,
visible branches with a five-minute retry.
Full guide: [GIT_BACKUP_NODERED.md](GIT_BACKUP_NODERED.md).

### Recorder retention

The `recorder_retention` tab compacts and purges Home Assistant history per
entity: raw samples are kept for 2 days, a compacted series (baseline every
6 h, change thresholds, robust outlier detection by median/MAD) for 30 days.
Purges are rate-limited, and the SQLite repack runs only when enough free pages
exist (at least 256 MiB and 20 %); otherwise the cycle ends as
`repack_skipped` without heavy I/O. The daily run starts after the native
backup window so the two never compete for the Recorder lock.
Full guide: [RECORDER_RETENTION_NODERED.md](RECORDER_RETENTION_NODERED.md).

### Resume after a power loss

The `retomada_servicos` tab publishes one canonical authorization for external
tasks to resume after a boot. It consumes the existing internet and VPN
monitors instead of probing again, requires a boot grace period (180 s) and
both connections stable for 120 s, measured on the monotonic uptime so a clock
jump after boot cannot skip the wait, and releases task classes 10 s apart.
`unknown`, stale, or retained observations never authorize a resume. Safety
flows (gate, alarm, lighting, cooling, watchdogs) do not wait for it.
Full guide: [NODERED_STARTUP_RECOVERY.md](NODERED_STARTUP_RECOVERY.md).

### Node-RED canvas style guide and migration inventory

The style guide is the convention for laying out every canvas: functional
preservation beats aesthetics, reading flows left to right (input →
validation → decision → gate → effect → confirmation), the happy path first,
and only `x`/`y` (and group size) may change in a visual-only refactor, which
`validate-layout-only.mjs` enforces. The inventory records the baseline before
the visual migration (24 tabs, about 1,085 nodes) and where each decision
moved.
Full guides: [CANVAS_STYLE_GUIDE.md](node-red/CANVAS_STYLE_GUIDE.md) and
[NODERED_VISUAL_MIGRATION_INVENTORY.md](NODERED_VISUAL_MIGRATION_INVENTORY.md).

## AI assistants

### Agent chat inside Home Assistant

The optional `ai-bridge` service runs Claude Code or Codex non-interactively
behind two Home Assistant chat assistants, separate from the native
conversation agent, with one session per conversation. The card shows the
signed-in user and the operational boundary (this host and what it can reach).
It has **full shell and Docker access** on the host, so it is meant for an
owner-administered installation, never for guests.
Full guide: [CHAT_CLAUDE_CODE_HA.md](CHAT_CLAUDE_CODE_HA.md).

### Local AI on an RTX GPU

Optional local inference acts as a bounded first pass for Codex: it compresses
large non-sensitive material, classifies failures, and pre-reviews diffs, while
the primary model keeps decisions, security, and final review. The reusable
runtime lives in its own repository and is installed here from a pinned,
checksummed release with rollback; the guide covers network exposure,
telemetry, and how to reproduce it in a fork.
Full guide: [LOCAL_AI_RTX_4070.md](LOCAL_AI_RTX_4070.md).

### Versioned agent memory

Agents (Codex, Claude Code) keep reusable knowledge in `.codex/memories/` as
low-authority notes: code, tests, and current docs always win, and an outdated
note is corrected rather than the system bent to match it. Notes with
evidence record file hashes, so `make validate-public` flags a note whose
source changed; private conversation history is never used as documentation.
Full guide: [MEMORIA_VERSIONADA_AGENTES.md](MEMORIA_VERSIONADA_AGENTES.md).

### Raspberry MCP: architecture, remote connector, and live state

Authority comes only from a root-owned local policy (targets, quotas, expiry,
audit); the AI client and model choose objectives but never widen permissions,
and there is no free shell tool. The optional remote connector lets Claude
reach the server through a public HTTPS edge with OAuth (PKCE, password plus
TOTP, rotating tokens, only hashes stored) that forwards just eleven read-only
tools and never retries a call. `ha_states_read` returns live value, age, and
availability for a fixed list of status entities; alarm, locks, gate, and
location are not reachable. See the [MCP English summary](raspberry-mcp/README.en.md).
Full guides: [architecture](raspberry-mcp/architecture.md),
[remote connector](raspberry-mcp/remote-connector.md), and
[Home Assistant state](raspberry-mcp/reference/home-assistant-states.md).
