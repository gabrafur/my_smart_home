# AI connections monitor

[Versão em português](connection-monitor.md)

> Installed on 2027-01-02: only the probe and its facts file. The flow, the sensors, the notices and the page below come
> with later deployments.

The **AI connections** page (`/house-system/ai-connections`, in System) shows whether Claude, Claude Duet, ChatGPT and
Dots reach the house. The `monitoramento_conexoes_ia` flow decides and notifies; the cards only draw.

## The ways in

| Who | Way | Service on the Raspberry |
| --- | --- | --- |
| ChatGPT and Dots | OpenAI outbound tunnel. No port is open. | `raspberry-mcp-tunnel.service` |
| Claude | Tailscale Funnel, port 443, address `/mcp` | `raspberry-mcp-edge.service` (local 8766) |
| Claude Duet | The same port 443, its own address `/duet/mcp`, with its own tokens | the same edge |
| Vault in ChatGPT | Another outbound tunnel, only for the vault | `raspberry-vault-tunnel.service` |
| Vault in Claude | The same port 443, address `/cofre` | `raspberry-vault-edge.service` (local 8767) |

Claude connectors only reach port 443, so each service has an address and not a public port of its own.
Dots use the plugins of the ChatGPT account. The Raspberry cannot tell them apart.

## What is tested

The program `scripts/raspberry-mcp/connection-probe/probe.py` only collects facts. It is outside Node-RED because the
container cannot reach the MCP socket or the local ports. It runs as its own user and writes no answers, arguments,
addresses or tokens. The only exception is the entity list: only counts and the ids of the ones with a problem are kept.

- **Every minute:** services on, last contact of OpenAI with the tunnel, and the Claude, Duet and vault addresses through
  the internet. Without a token the healthy answer is 401: the address opened and asked for a login.
- **Every 15 minutes:** the function list through both ways and a real call of each chosen read function. A failure
  repeats the test sooner, up to three times. Within one test, a refused read is asked once more after one second.
- **Clients go first:** the MCP socket admits four connections. Before each way, the test checks how many are in use. With
  another client there, or no answer from systemd, that way waits for the next minute and keeps the date of its last test.
  After an hour of waiting it only waits when it would take the last free place. Both ways together take at most 60
  seconds; what there was no time to measure, or was not tested yet, does not count as a failure.
- **Gateway of Claude:** it serves one request at a time. So through it the test only calls functions with a short answer, and
  only while the whole answer still fits. The entity list is read through the ChatGPT way, and the panel uses that reading
  for Duet too, because the source is the same. What was not measured is tried again in the next minute, up to three times.
- **Who reads the result:** only the account of the probe, its group and the administrator, which is how Home Assistant reads it.
- **Private files:** `facts.py` runs in another unit, as administrator but able only to read and without network. It refuses
  links and leaves only the local health address of the tunnels and the hour, function and result of each use.
- **Power of the probe:** the ChatGPT way does not separate reading from acting, so the unit reaches every function. What it
  calls is the fixed list of reads in `probe.py`. The account is locked and not in the groups; only the unit has them.
- **Functions that act** (lights, gate, router, deployment) are only checked in the list. The test never triggers them.
- **Use:** for Claude, Duet and the vault in Claude, the edge call record, with only the function name and the time. For ChatGPT, the counter of each tunnel.

## The three questions

The first card answers, for **ChatGPT Dots** and **Claude Duet**, what the owner wants to know about each one:

| Question | Yes when | Where it comes from |
| --- | --- | --- |
| Is it working? | The service is on and in contact through the internet | Test of every minute |
| Does it reach all it should? | It has every expected function, none failing, and reads the whole entity list | 15-minute test |
| Does it do all you asked? | It has the functions of each request in the table | 15-minute test |

- **What “should” means.** For Dots, every function the house offers. For Duet, the 30 of the
  [connector](remote-connector.en.md). The Duet list and the requests live in the canvas node
  `CONFIG: o que cada IA deve alcançar`. A new request goes there, with Portuguese and English text and the functions it needs.
- **Answered the test** means the function was called and answered. **Available, never triggered by the test** is for what acts on the
  house or writes: the function is in the list but the test never calls it.
- What is missing appears by name in **What is missing**. With Duet off, the count shows the access it would have today.
- Calendar, e-mail, PC and personal routines are outside the house. This test does not reach them and does not answer for them.
- The per-identity function filter of the edge is not measured here: the test reads the list of the gateway that serves Duet.

## Each connector in each application

The **Connectors** card crosses the three connectors with the two applications. Duet does not exist in ChatGPT, and the card says so.

| Connector | ChatGPT | Claude |
| --- | --- | --- |
| Projects and services | Contact of the house tunnel | Address `/mcp` answers and asks for a login |
| Duet | Does not exist | Address `/duet/mcp` answers and asks for a login |
| Vault | Contact of the vault tunnel | Address `/cofre` answers and asks for a login |

**Available** means the house answers that application. The **last use** proves that it really got in. If Claude shows a failing
connector and the card says Available without recent use, the house cannot tell the cause. The `401` only proves that the address
answered an access without a token. The login and the authenticated calls of the application stay out of this test. Start by reconnecting there.

## What Eva reads

Every 15 minutes the test reads the whole **dynamic entity list**, page by page, with `ha_states_read`, through the same
socket that serves ChatGPT. The big number is the total announced by the MCP, the same `exposed` of the
[06:50 review](../EXPOSICAO_ENTIDADES_EVA.en.md). The card answers three questions:

| Step | Question | Problem |
| --- | --- | --- |
| House | Do the entities have a reading? | **Offline** (`unavailable`), **gone from the house** (in the list, absent in Home Assistant), **failed to read** or **late reading** |
| MCP | Were all of them delivered? | Fewer than the total arrived, or the list could not be read |
| Eva | Do ChatGPT and Claude Duet receive it? | The service is down or has no access to the list |

- **Without a value yet** (`unknown`) is normal for buttons, events and sensors waiting for a first value. It is not a problem.
- An offline entity sends no notice here: each device has its own monitor. A list that arrives cut, or does not arrive,
  fails `ha_states_read` in the test and uses the **Function failing** notice.
- **New in the house, not in the list** are added by the next 06:50 review. What the privacy rules exclude is not shown.
- Ordinary Claude does not read this list. Claude Duet reads it only after it is on and has the diagnostic tools; until
  then the card shows **Off** or **No access to the list**.

## Refreshing the tools

The test keeps a fingerprint of the list: names, texts and parameters. When it changes, each service must read the list again.

- **ChatGPT and Dots:** the list only changes when someone presses **Refresh** in the plugin. The tunnel counts that read.
  Until it happens, the page shows **Refresh** and a notice arrives. If the tunnel started before the change, it still
  holds the old list: restart the tunnel before the Refresh ([procedure](../EXPOSICAO_ENTIDADES_EVA.en.md#refresh-the-catalogue-after-changing-a-tool)).
- **Claude and Claude Duet:** the public documentation describes no equivalent button and does not say when the list is
  read again. The edge records when each one read the list. The page shows that time and, if it is before the change,
  suggests opening a new conversation. No phone notice is sent for this.

A change made before the monitor started is not seen. The first list it reads becomes the reference.

## Notices

They go to the primary phone and to the Home Assistant notification centre. The failure must last 2 minutes; the return,
1 minute. The reminder comes after 24 hours. On return the notice leaves the centre.

| Condition | When |
| --- | --- |
| Test stopped | No new facts for 3 minutes |
| House not answering | Neither way delivers the functions |
| ChatGPT or Claude | Service stopped, no contact through the internet, or no functions |
| Vault in ChatGPT or in Claude | The vault is on, the house connector works in the same application and only the vault one lost contact |
| Claude Duet | It was on and was turned off, or its address does not open |
| Function failing | A function that had answered stopped answering |
| Claude Duet with incomplete access | It is on and an expected function or part of the entity list is missing |
| Function missing | It left the list without being accepted on the flow button |
| ChatGPT tools | The list changed and Refresh is pending |

### One cause, one notice

| What went down | Who notifies | What stays only in the card |
| --- | --- | --- |
| House internet | Internet monitor | Every connector |
| Tailscale | VPN monitor, which mentions Claude | The three Claude connectors |
| The whole Claude address | One Claude notice | Duet and vault in Claude |
| Contact with OpenAI | One ChatGPT notice | Vault in ChatGPT |
| Vault service stopped | `monitoramento_cofre` | Vault in both applications |
| A function left the list | Function missing | Incomplete Duet access and ChatGPT Refresh |
| Entity list cut | Function failing | Incomplete Duet access |

The Claude plan limit is notified only by the `uso_claude` flow, because it is the same for Claude and Duet. A Duet that was never on
appears as **Off**, without an alarm.

## Sensors

- `sensor.ai_connections_state`: `ok`, `checking`, `attention`, `failing`, `no_internet`, `no_vpn` or `stale`. Attribute times are
  rounded to 5 minutes to spare the recorder; the state changes at once. The three questions go out in
  `chatgpt_access` and `duet_access` (`full`, `partial` or `unknown`), `chatgpt_missing`, `duet_missing` (missing functions), `asks_total`,
  `chatgpt_can` and `duet_can` (requests served). Without a reading of the test they are `unknown` or empty, never “yes”.
- `sensor.ai_connections_connectors`: `ok`, `failing`, `checking`, `no_internet`, `no_vpn` or `no_reading`. Attributes: `house_chatgpt`,
  `house_claude`, `duet_chatgpt` (always `not_applicable`), `duet_claude`, `vault_chatgpt`, `vault_claude`, the last use of each one
  (`house_claude_used_at` and the other four) and `checked_at`.
- `sensor.ai_connections_functions`: number of functions and the result of each one.
- `sensor.ai_connections_entities`: total of the list. Attributes: `delivery` (`ok`, `partial`, `no_reading` or `stale`),
  `reason`, `tested_at`, `read`, `online`, `offline`, `empty`, `late`, `gone`, `error`, `waiting`, `duet_read` and `duet_complete`. The
  `problems` list (up to 40) is only for the panel; the MCP withholds it.

## Limits

- The test does not enter the Claude or ChatGPT account. A login that expired there only shows as lack of use.
- Claude functions are tested through the local gateway with the restricted read key. The public part is tested up to
  the login request.
- The list test goes up to the local socket. Inside the ChatGPT account, what is measured is the tunnel contact.
- The edge record has a bounded size: the 24-hour count can be lower right after the file rotates.

## Install

Only with an approved plan, in this order:

1. Confirm that the configuration of both tunnels has `health.url_file` at `/run/<service>/health-url`. Without it, the
   ChatGPT contact shows as **not measured**, without a false alarm.
2. Install the probe with `connection-probe/install.py` (`prepare`, `apply`, `verify`; `rollback` undoes it) and check the
   `probe.py --dry-run` rehearsal.
3. Deploy the `monitoramento_conexoes_ia` flow and then the dashboard.
4. Update the household edge so it records the list reads. This is optional: without it, Claude shows **No record**.
5. To see the last use of the vault in Claude, also install the new vault version, which records only the function name and the time. The
   vault service restarts: it is a step of its own, with a higher risk, and at the end check that the vault is still unlocked. Without it, the card shows **no use on record**.

Claude Duet has been on since 2026-12-31. Turning it on is an owner step: `edge_admin.py enable-duet` ([remote connector](remote-connector.en.md)).
