# "Claude Code (Full Access)" chat inside Home Assistant

[Português (primary)](CHAT_CLAUDE_CODE_HA.md) · [English](CHAT_CLAUDE_CODE_HA.en.md)

## What it is

Two development assistants in HA, separate from the native
`conversation.claude_conversation`, with **unrestricted** shell and Docker
access on the host: **Claude Code (Full Access)** and **Codex**. The `ai-bridge`
service runs the selected CLI in non-interactive mode and keeps the sessions
separate per conversation.

In the dedicated Codex card and in the Assist entities, every request
automatically gets the same trusted context with the name of the user
authenticated in Home Assistant. The operational boundary includes only this
Raspberry Pi and what exists or is reachable on it: the repository, Home
Assistant, Node-RED, services, Docker containers, integrations and files
reachable by the installed tools. The context says these resources can be
inspected and changed when the user asks. The name is treated as identity
data, not as an instruction. The card permanently shows the boundary and the
current user, without requiring the person to repeat the context in every
message. The **Limpar conversa** (clear conversation) button asks for
confirmation before removing, on the server, the persisted turns and every
Codex session tied to the conversation. The next message starts a new context;
the action does not affect other users' conversations or Claude Code.

The source code lives in `ia-bridge/`. The service and the container use the
identifier `ai-bridge`; the existing authentication volumes are kept for
compatibility with restores and earlier installations.

**Restricted to an explicit allowlist of active human HA users**. Any other
account, including another administrator, gets an automatic refusal from the
agent. The ids live in the integration's private config entry, never in the code
or in the versioned documentation. Old installations are migrated without
losing the user who was already authorized.

**Risk consciously accepted**: whoever is logged in with one of these accounts
in the HA app/browser inherits that power without per-action confirmation.
Consider 2FA on these accounts.

## Why the commands below must be run by hand

This Claude Code session has a safety classifier that blocks the AI itself from
running `claude --dangerously-skip-permissions` with the Docker socket mounted,
since that is, in practice, "creating an agent without a sandbox". The files
have all been prepared; all that is left is for you to start and connect the
pieces.

## Step by step

### 1. Build and start the bridge

```bash
cd CAMINHO_DO_REPOSITORIO
docker compose build ai-bridge
docker compose up -d ai-bridge
docker compose logs -f ai-bridge   # should show "agent bridge listening on :8099"
```

### 1.5. Log in with the subscription (Pro/Max), not a standalone API key

The bridge is configured **not** to use `ANTHROPIC_API_KEY` (per-token billing)
but the OAuth login of your monthly subscription, through
`claude setup-token`. Claude's credentials persist in the legacy volume
`claude-bridge-auth`, so this login only needs to be done once (it survives a
container restart/rebuild).

```bash
docker exec -it ai-bridge claude setup-token
```

That shows a URL to open in the browser and asks for a confirmation code;
follow the flow normally (it is the same kind of login Claude Code uses in the
terminal). Confirm it worked with:

```bash
docker exec ai-bridge claude auth status
```

### 1.6. Codex login with the ChatGPT account

Codex uses a separate volume (`codex-bridge-auth`) to persist the login. Since
the container has no browser, use the device code flow:

```bash
docker exec -it ai-bridge codex login --device-auth
docker exec ai-bridge codex login status
```

Open in the browser the address shown by the first command and enter the code.
The login survives a container restart and rebuild.

### 2. Test the bridge on its own (before plugging it into HA)

```bash
TOKEN=$(grep ^AI_BRIDGE_TOKEN .env | cut -d= -f2-)
curl -s -X POST http://127.0.0.1:8099/chat \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"message": "responda apenas: ok", "conversation_id": "teste-1"}'
```

It should return something like `{"reply":"ok"}`. If you get an
authentication error, redo step 1.5 (`claude setup-token`). To confirm it has
real access to the host, try something like
`"liste os containers docker rodando"` (list the running docker containers):
the answer should match `docker ps`.

To test Codex on its own, add `"agent":"codex"` to the JSON:

```bash
TOKEN=$(grep ^AI_BRIDGE_TOKEN .env | cut -d= -f2-)
curl -s -X POST http://127.0.0.1:8099/chat \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"agent":"codex","message":"responda apenas: ok","conversation_id":"teste-codex-1"}'
```

### 2.1. History shared with the workspace

Each turn sent by Home Assistant is written on the host to
`.agent-history/turns.jsonl`. The mapping between the Home Assistant
`conversation_id` and the CLI session lives in `.agent-history/sessions.json`,
so the conversation continues even after a bridge restart or rebuild.

On the first installation, create the directory with access for the host user
and the Docker group used by the bridge:

```bash
cd CAMINHO_DO_REPOSITORIO
install -d -m 2770 -g "$(stat -c '%g' /var/run/docker.sock)" .agent-history
```

The directory holds private content and is ignored by Git. To look at the
conversations in the workspace used by Codex:

```bash
node scripts/agent-history.mjs list
node scripts/agent-history.mjs show <conversation_id> codex
```

The bridge also offers authenticated reads for local integrations:

```bash
TOKEN=$(grep ^AI_BRIDGE_TOKEN .env | cut -d= -f2-)
curl -s http://127.0.0.1:8099/history/conversations \
  -H "Authorization: Bearer $TOKEN"
curl -s "http://127.0.0.1:8099/history?conversation_id=<conversation_id>" \
  -H "Authorization: Bearer $TOKEN"
```

That shares the content and continuity of the conversations. The Codex
interface does not import these conversations automatically into its native
chat list; when asked, the agent reads the shared transcript as context.

### 2.2. Queue, recovery and timeout

The bridge serializes requests that use the same `agent:conversation_id` pair.
Different conversations still run in parallel, but two simultaneous prompts in
the same conversation do not compete for the same CLI session.

Before starting the CLI, the turn is recorded as `pending`. The result reuses
the same `id`, and the history read keeps only the latest version of that turn.
In a normal run no second entry shows up; if a restart interrupts the CLI, the
prompt stays visible as pending for diagnosis.

The coordinated limit is **15 minutes**:

- Compose sets `BRIDGE_TIMEOUT_MS=900000`;
- the custom component uses `REQUEST_TIMEOUT_SECONDS = 900`;
- the bridge's internal fallback is also 15 minutes.

Do not set a smaller value only in `.env`: Compose ignores it on purpose to keep
an old private configuration from restoring the earlier five-minute timeout. To
change the limit, change Compose, bridge and custom component in the same
revision.

On expiry, the bridge ends the whole CLI process group and discards the
persisted session of that conversation, avoiding resuming an incomplete run. If
Codex reports a write conflict when resuming a thread, the bridge removes the
conflicting session and tries once in a new session. The prompt and the final
error stay recorded in `.agent-history/turns.jsonl`.

`ai-bridge` uses explicit external DNS resolvers in Compose, keeping internal
discovery through Docker's embedded DNS. The healthcheck also requires
`chatgpt.com` to resolve; that way the container does not stay falsely healthy
when only the local HTTP endpoint is reachable.

### 3. Restart Home Assistant (to load the custom_component)

```bash
docker compose restart homeassistant
```

Wait ~30-60 s for HA to come back (`docker compose logs -f homeassistant` until
you see "Home Assistant initialized").

### 4. Configure the integration through the UI

1. `http://IP_DO_HOST:8123` → **Settings → Devices & services**
2. **+ Add integration** → search for **"Claude Code Chat"**
3. Fill in:
   - **bridge_url**: `http://127.0.0.1:8099/chat` (prefilled)
   - **bridge_token**: the same value as `AI_BRIDGE_TOKEN` in `.env`
     (run `grep AI_BRIDGE_TOKEN .env` to copy it)
   - **allowed_user_ids**: select one or more users who really need the
     full-control agents. The list shows only active human accounts;
     administrative roles do not grant access implicitly.
4. Once created, go to **Settings → Entities**, search for "Claude Code" and
   note the exact `entity_id` generated (expected:
   `conversation.claude_code_full_access`, but confirm). If it is different,
   adjust the `entity:` of the **Claude Code (Full Access)** card in
   `homeassistant/dashboards/chat.yaml`.

To change the allowlist later, open the **Claude Code Chat** integration,
choose **Configure** and update **Usuários autorizados** (authorized users).
At least one user must be kept. The integration reloads automatically; Home
Assistant and the other services are not restarted.

### 5. Create the "Claude Code (Full Access)" pipeline

This pipeline is only for Claude Code. The current Codex uses the dedicated
**Codex** tab of the `Chat` dashboard, through the card
`homeassistant/www/codex-chat-card-v2.js` and the WebSocket commands registered
by the integration. Do not create a second Codex tile/pipeline: that would
duplicate two interfaces for the same persistent conversation.

Edit the Assist storage (replace `<ENTITY_ID>` with the value confirmed in step
4):

```bash
docker exec homeassistant python3 -c "
import json
path = '/config/.storage/assist_pipeline.pipelines'
with open(path) as f:
    data = json.load(f)
data['data']['items'].append({
    'conversation_engine': '<ENTITY_ID>',
    'conversation_language': '*',
    'id': __import__('uuid').uuid4().hex[:26],
    'language': 'pt',
    'name': 'Claude Code (Full Access)',
    'stt_engine': None,
    'stt_language': None,
    'tts_engine': None,
    'tts_language': None,
    'tts_voice': None,
    'wake_word_entity': None,
    'wake_word_id': None,
    'prefer_local_intents': False,
})
with open(path, 'w') as f:
    json.dump(data, f)
print('ok')
"
docker compose restart homeassistant
```

Note that `preferred_item` is not changed: the default pipeline stays the
restricted one (`Zé`), so visitors and the rest of the family keep only device
control.

### 6. Test end to end through the HA chat

In the app/browser, open Assist (the speech bubble icon at the top of any
dashboard), switch the pipeline in the selector at the top of the popup to
**"Claude Code (Full Access)"**, and send something that is only possible with
real access, e.g.:

> quais containers estão rodando agora? (which containers are running now?)

The answer should match the host's reality (the same list as `docker ps`).

For Codex, open **Chat → Codex**, send the same question and confirm the
history comes back after reloading the page. The **Chat** dashboard has only the
**Codex** tab; the old **Assistentes** tab left on 20/11/2026, and the
pipelines stay in the Assist selector. The card follows the profile language of
whoever opens it (Portuguese for `pt*`, English for the others), with the texts
in `STRINGS` of `homeassistant/www/codex-chat-card-v2.js`.

### Codex usage dashboard

The **System → Codex** tab (`/painel-sistema/uso-codex`, administrators only)
tracks the metrics emitted by the Codex CLI authenticated in the
`codex-bridge-auth` volume. The bridge's local `GET /usage` endpoint returns
only the sanitized summary of limit, credits and tokens; prompts and answers are
not part of the response. The `Codex Usage Raw` sensor, defined in
`homeassistant/packages/codex_usage.yaml`, queries that endpoint every two
seconds.

The card is loaded through the canonical `lovelace.resources` registry, with
`resource_mode: yaml`, before the dashboard tries to instantiate it. The `v`
parameter holds the first 12 characters of the file's SHA-256, and the test
`homeassistant/tests/test_codex_chat_resource.py` keeps file and version from
diverging. Messages allow selection and copying on the desktop and by long
press on the phone. During a run, the footer shows the elapsed time and tells
apart startup, analysis and long tasks. The initial selection uses Luna with low
reasoning to favor latency; Terra and Sol stay available in the selector.

Files in `/local` get a long browser cache; when the card changes, update that
hash in the same deployment so clients do not reuse an old module that failed to
load.

#### Layout and state of the Codex conversation

The Codex card takes the height `hui-panel-view` makes available and limits it
by the dynamic viewport. Internally, `ha-card` is a grid with naturally sized
controls, the message list in `minmax(0, 1fr)` and a naturally sized composer.
The list uses `min-height: 0` and `overflow-y: auto`, so it is the only area
that grows and scrolls when the history gets long. The composer includes the
bottom and side safe areas. `100dvh` handles normal changes of the browser bar;
`visualViewport` events adjust the available height when the virtual keyboard
or the mobile chrome reduces the really visible area. There is no height fixed
for a device model.

The earlier causes were three: the list had its own `58vh` height and a
`min-height` that did not account for header, controls and composer;
`loadSettings()` always returned Luna/low while `saveSettings()` wrote nothing;
and the draft existed only in the `textarea`, which was destroyed by every
`render()`, besides being emptied before the backend's answer.

Model, reasoning and draft now belong to the live state of the conversation
`home-assistant:codex:<user_id>`. Remounts of the card in the same load use the
same state instance, including while a request is in progress. The durable
part is stored in the `localStorage` of the Home Assistant origin, in a
versioned key with user, assistant and conversation id:

```text
codex-chat-card-state:v1:user:<user_id>:assistant:codex:chat:<conversation_id>
```

The draft is saved 300 ms after the last edit and also flushed on `pagehide`,
when the page is hidden and on unmount. It is never sent before the send action
and is not recorded in logs or telemetry. A failure keeps the text. A success
only removes it if it is still the same text sent; that way, the completion of
an old request does not erase a newer draft created after a remount. Changing
model or reasoning does not change history or draft.

Every restored value is validated against the current options. A missing model
goes back to the official default (Luna); reasoning is kept if the resulting
model accepts it and, otherwise, goes back deterministically to low. The same
normalized value controls the select and composes `model`/`reasoning_effort` in
the WebSocket. If the bridge confirms another valid pair as actually used, the
interface and the persistence switch to that pair.

After the backend's confirmation, **Limpar conversa** removes history and
context in the bridge, resets the draft and the live state, restores Luna/low
and removes the durable key of that conversation only. If the cleanup fails,
the data is kept. If browser storage is unavailable or corrupted, the card
recovers valid defaults and keeps working in memory; in that case, naturally,
there is no guarantee of restoring after reloading the page.

The contracts live in `homeassistant/tests/codex_chat_card_behavior.test.mjs`,
`homeassistant/tests/test_codex_chat_card_browser.py` and
`homeassistant/tests/test_codex_chat_resource.py`. The browser test covers a
long history and the viewports 390 × 844, 320 × 667, 430 × 932, 844 × 390 and
1440 × 900, checking a visible composer, scrolling only in the list, no
overlap, minimum safe area, page errors and duplicated history calls. The
virtual keyboard is covered deterministically by the `visualViewport`
calculation; touch validation on a real Android/iPhone remains a manual
deployment step.

After changing or installing these files, rebuild the bridge and restart Home
Assistant:

```bash
docker compose build ai-bridge
docker compose up -d ai-bridge
docker compose restart homeassistant
```

The tokens shown cover only the sessions still present in that volume. The
balance and the limit window reflect the last metric the CLI received; the
dashboard shows that metric's time to make any lag visible.

#### Local AI / RTX 4070

Local inference usage lives in the separate **Chat → RTX 4070** tab, not in the
Codex usage tab. The local `GET /local-ai/live` endpoint provides only the
active job and the GPU sample; `Codex RTX Live Raw` queries it about once per
second. The page shows task, model, GPU, VRAM, power and the short identifiers
of the active chats, without title or conversation content.

The helper of the pinned `local-ai-rtx` release only takes bounded first-pass
tasks and keeps only private metadata telemetry in `.agent-history/`. The guide
[Codex + Local AI with RTX 4070](LOCAL_AI_RTX_4070.en.md) describes the network,
the preflight, the delegation policy, the hook approval, the test commands and
reproduction in a fork.

The same tab has alert controls for resident_primary's iPhone. The dashboard
keeps only the sensors and the preferences; evaluation, cooldown and push run
in the Node-RED **Alertas Codex** flow. The attention, critical, minimum cache
efficiency and low credit balance limits can be adjusted in the dashboard
itself. The manual push test is the injection node **Testar push no iPhone** of
that flow; installing or restarting the configuration does not trigger that
notification.

## Files involved

- `ia-bridge/Dockerfile`, `ia-bridge/server.js`, `ia-bridge/package.json`
- `ia-bridge/history.js`, `ia-bridge/usage.js`, `scripts/agent-history.mjs`, `AGENTS.md`
- `local-ai-integration/` (lock, verified installation and integration) and
  `local-ai-research/` (benchmarks and datasets specific to this deployment)
- `.env` (variables `CLAUDE_CODE_OAUTH_TOKEN`, `AI_BRIDGE_TOKEN`) and `.env.example`
- `docker-compose.yml` (service `ai-bridge`)
- `homeassistant/custom_components/claude_code_chat/` (custom integration)
- `homeassistant/dashboards/chat.yaml` (new card)
- `homeassistant/packages/codex_usage.yaml`, `homeassistant/tools/codex_usage.py`,
  `homeassistant/tools/codex_rtx_live.py`
- `homeassistant/www/codex-chat-card-v2.js` (Codex tab with history)
- `homeassistant/.storage/assist_pipeline.pipelines` (new pipeline, edited in step 5)

## Recovering Claude Remote Control on DietPi

The workspace's Remote Control uses the local user's Claude login. systemd
waits for the network and the checkout mount and resumes the process 30 seconds
after an exit, including if the first connection times out. An administrative
stop with `systemctl stop` still holds. The launcher keeps the private lock and
log used by the legacy schedule.

In the checkout at `/mnt/data/docker`, run as the user who already
authenticated Claude. Replace the old `@reboot` entry of the launcher with this
unit.

```sh
sed "s/@HOST_USER@/$(id -un)/" scripts/systemd/claude-remote-control.service.in |
  sudo tee /etc/systemd/system/claude-remote-control.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now claude-remote-control.service
systemctl status claude-remote-control.service
```

Confirm `Ready` or `Connected` on the last startup in
`~/.local/state/claude-remote-control/raspberry.log`. On DietPi installations
that use `/etc/fake-hwclock.data`, the drop-in below keeps the restore at early
boot from moving back a clock that is already more recent. Network sync remains
timesyncd's job.

```sh
sudo install -D -m 0644 scripts/systemd/fake-hwclock-forward-only.conf \
  /etc/systemd/system/fake-hwclock-load.service.d/forward-only.conf
sudo systemctl daemon-reload
```
