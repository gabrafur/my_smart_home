# VPN monitoring and notifications

[Português (primary)](VPN_HEALTH_NOTIFICATIONS.md) · [English](VPN_HEALTH_NOTIFICATIONS.en.md)

The `monitoramento_vpn` tab follows the VPNs installed on the residential host
and notifies when a tunnel stops working even with the internet available. There
are two: Tailscale, logical role `vpn_primary`, and ZeroTier, the backup, role
`vpn_backup`. Each has its own incident, notices and sensors.

## Architecture

Node-RED runs in a container and gets no privileged access to the host's VPN
service. The publisher `scripts/vpn-health-publisher.mjs` runs on the host once
a minute, queries only the local state of the VPNs and publishes a sanitized
document to the retained topic
<code>nodered&#47;infrastructure&#47;vpn&#47;host-health</code>.

The report holds only the logical role, VPN type, a boolean state, a normalized
reason and the time, plus the `key_expiry` list described below. Addresses,
host names, users, tags and tailnet topology never go into MQTT, the flows,
public logs or Git. The idempotent installer
`scripts/install-vpn-health-monitor-cron.sh` maintains the `crontab` block and
uses `flock` to prevent overlap.

## Decision and notifications

The tab combines the host report with the retained state produced by the
`monitoramento_internet` tab:

- internet other than `online`: the VPN failure is suppressed, because the
  causal alert already belongs to the internet monitor;
- internet `online` and VPN unavailable for two minutes: opens an incident;
- host report without an update for three minutes: opens a telemetry incident,
  as long as the internet stays online;
- VPN healthy for one minute after an incident: sends the recovery;
- an open incident is deduplicated and only repeats after 24 hours;
- two simultaneous evaluations of the same VPN produce a single notice: each
  notice advances the state revision (`rev`), and an evaluation that began before
  it stops without writing.

These times are defined once in the visual policy group: failure 120 s (limit
1–600), recovery 60 s (1–300), stale report 180 s (30–900) and reminder
86,400 s (300–172,800). An invalid value is rejected without replacing the last
valid policy. Suppression by the internet, report health, confirmation, open
incident, reminder and recovery are named `switch` nodes; the remaining
JavaScript only validates the schema, applies the atomic state mutation or
adapts the three MQTT topics.

Outage and recovery use three independent hubs: a persistent notification in
Home Assistant, two mobile calls with one explicit recipient each and an
announcement on the logical Alexa target. On recovery, the persistent hub only
removes the outage alert; no "recovered" notice stays in Home Assistant. The
state is also published through MQTT Discovery as
`binary_sensor.vpn_primary_connection` and
`sensor.vpn_primary_connection_state`, with the `vpn_backup` equivalents for
ZeroTier. The backup VPN is evaluated only after the first host report that
names it.

## ZeroTier, the backup VPN

ZeroTier gives SSH and Home Assistant a second path when Tailscale fails. The
program reads configuration that comes from an external controller, so it runs
with the least access. The files are in `scripts/zerotier/`:

- `zerotier-one.service` replaces the package unit: its own user, no root, only
  `CAP_NET_ADMIN` and `CAP_NET_RAW`, no access to the house files or the Docker
  socket;
- `firewall.nft` lets only TCP 22 and 8123 through the `zt*` interfaces and
  blocks forwarding. Without this table the program does not start;
- `network.local.conf` (example in `network.local.conf.example`; the real range
  stays on the host) limits addresses and routes from the controller to the
  ZeroTier range. The program rewrites this file and loses the limit, so the
  unit restores it at every start;
- `scripts/zerotier-status-root.py` is the read-only root helper that the
  publisher calls with `sudo -n` and no arguments. It returns only state codes,
  with no network ID, address or name.

The package stays on hold. A new device joins only after the owner checks
**Auth** for the network, on the ZeroTier site. The network ID never goes to
Git.

Regressions: `node nodered/tools/test-vpn-monitor-flow.mjs`,
`node --test scripts/vpn-health-publisher.test.mjs` and
`python3 -m unittest scripts/test_zerotier_status_root.py`.

## Tailscale key expiry

Every device in the tailnet has a key that expires (180 days by default). When
it expires, the device is logged out silently: the server stays up, but the
phone can no longer reach it and the Home Assistant app looks down. On
27/11/2026 this happened to the owner's iPhone.

The publisher includes `key_expiry`: one entry per key with an expiry, holding
only `scope` (`host` for the Raspberry Pi, `device` for the others), `platform`
(`ios`, `android`, `windows`, `macos`, `linux` or `other`), `shared` (a device of
another account with shared access) and `expires_at`. Devices without expiry
(for example, with "Disable key expiry") do not appear.

The routine lives in the `atualizacoes_diarias` tab, group **VPN: validade das
chaves do Tailscale** (Tailscale key validity), generated by
`nodered/tools/install-vpn-key-expiry-flow.mjs` (called by the tab generator):

- the `mqtt in` keeps only the sanitized list in persistent context;
- the evaluation runs every day at 09:00 and 120 s after Node-RED starts;
- the visual parameter warns at 14, 7, 3, 1 and 0 days (`notify_days`) and
  ignores a report older than 48 h (`report_max_age_hours`); report health
  stays with the `monitoramento_vpn` tab;
- each key opens a persistent notice and a push on the primary phone once per
  band, through the global monitor (technical alerts do not go to the
  secondary phone);
- a renewed key, one with expiry disabled or outside the window removes the
  persistent notice, without a push;
- the text says which device (Raspberry Pi, platform or shared), the date, the
  consequence and how to avoid it (`login.tailscale.com` → Machines → Disable
  key expiry, or log in again in the app).

The buttons `TESTE 1` to `TESTE 3` and `RESET` use their own context and end in
the tab's dry-run. Regression: `node nodered/tools/test-vpn-key-expiry-flow.mjs`.

## Nightly Tailscale update

Tailscale carries remote access (SSH, the MCP Funnel and the Home Assistant app
away from home), so it has its own stage in the `atualizacoes_diarias` tab,
group **Tailscale: versão nova, conferência do acesso remoto e volta
automática** (new version, remote access check and automatic rollback),
generated by `nodered/tools/install-tailscale-update-flow.mjs`. It does not
ride along with the DietPi stage's `apt-get upgrade`.

- Every day at 05:30 Node-RED requests the `tailscale` stage through the update
  bridge. The host runs the fixed root helper `smart-home-tailscale-upgrade`
  (`scripts/tailscale-upgrade-root.py`, `sudo -n`, no arguments).
- The helper keeps the `tailscale` package on hold, so the DietPi stage does
  not replace it, and updates only the Tailscale apt list. It only installs when
  the candidate is newer than the installed version.
- Before the swap, it requires `tailscaled` active and the backend `Running`,
  and saves the `serve`/`funnel` configuration. Without that, it refuses
  without changing anything.
- After the swap, it requires within 90 s: an active daemon, backend `Running`,
  the new version and the same `serve`/`funnel` configuration. If anything is
  missing, it reinstalls the previous version and checks again
  (`rollback=verified` or `unconfirmed`).
- The result line carries only versions and static codes, with no peers,
  addresses, keys or machine names. An already current version is silent. A
  failure warns through the global observer; with an unconfirmed rollback, the
  notice says remote access may be down.
- The stage is independent: its failure does not hold back backups or other
  stages.

The buttons `TESTE T1` to `T3` and `RESET` use their own context and end in the
tab's dry-run. Regressions: `node nodered/tools/test-tailscale-update-flow.mjs`,
`python3 -m unittest scripts/test_tailscale_upgrade_root.py` and the
`tailscale` case of `scripts/daily-update-request.test.mjs`. The Tailscale
client on the PC and the phone is still updated by the store or the app itself.

## Existing internet monitor

The `monitoramento_internet` tab stays responsible for general connectivity. It
requires three negative cycles against three independent destinations, opens a
single notification, requires two positive cycles for recovery and keeps the
dedupe after a restart. The isolated regression confirms that outage and
recovery reach the canonical hubs without duplication.

## Safe test

In the `monitoramento_vpn` tab, run in order:

1. `TESTE 1: reset`;
2. `TESTE 2: internet online`;
3. `TESTE 3: VPN offline`;
4. `TESTE 4: avaliar +121 s`;
5. `TESTE 5: VPN online`;
6. `TESTE 6: avaliar +61 s`.

Every effect ends in the shared dry-run with `simulated: true` and
`dispatched: false`. For the negative scenario, use reset, `TESTE 2B: internet
offline`, VPN offline and evaluation: no VPN notification must be created.

Validation and deployment:

```bash
node --test scripts/vpn-health-publisher.test.mjs
node nodered/tools/test-vpn-key-expiry-flow.mjs
npm --prefix nodered run flows:update-vpn-monitor
npm --prefix nodered run flows:update-daily-host-updates
npm --prefix nodered run flows:update-global-observer
npm --prefix nodered run flows:test-vpn-monitor
npm --prefix nodered run flows:validate-layout
npm --prefix nodered run flows:render-strict -- monitoramento_vpn
scripts/install-vpn-health-monitor-cron.sh
node scripts/vpn-health-publisher.mjs --publish
```

An additional VPN requires a sanitized collector in the publisher, a logical
role in the evaluator and its own regressions. Do not reuse real names,
addresses or peers in the versioned configuration.
