# Automatic recovery of remote access to Codex

[Português (primary)](CODEX_REMOTE_RECOVERY.md) · [English](CODEX_REMOTE_RECOVERY.en.md)

Remote access to Codex on this host is observed by the `monitoramento_internet`
tab. The `monitoramento_vpn` tab remains solely responsible for Tailscale
health and recovery; the flow described here does not query, restart or
reconfigure the VPN.

## Architecture

1. `scripts/codex-remote-health-publisher.mjs` runs on the host every minute and
   publishes to MQTT a sanitized, retained report about SSH/Dropbear, the Codex
   binary and the App Server control socket.
2. Node-RED receives the report, combines it with the canonical internet state
   and only authorizes recovery when the internet is online, SSH is healthy, the
   binary exists, the App Server is not ready and the cooldown is over.
3. The final effect creates a request in the trigger directory mounted only for
   this operation. The host bridge collects it without giving the container a
   generic shell.
4. `scripts/codex-remote-recovery.mjs` checks the socket again. If it is already
   active, it ends without action; otherwise it starts the Codex App Server,
   which reconciles its own stale sockets. The worker never kills a healthy
   process or restarts the host, SSH or Tailscale.
5. The recovered state closes the persistent incident in the global observer.

The path Codex announces may be a symbolic link to a protected physical socket.
Both the probe and the recovery resolve this link and look for the exact path in
`ss`, including when checking the PID before an explicit restart. Comparing only
the alias or accepting prefixes could declare a healthy server absent. The
recovery does not remove the alias; the `--listen` argument uses the configured
path, also when there is a socket override.

The explicit restart and the scheduled update use `--preflight-restart` to
query the [App Server metadata API](https://learn.chatgpt.com/docs/app-server).
Only `thread/loaded/list`, `thread/read` without history and `thread/goal/get`
are used. An active turn or goal postpones the update before installation; the
same gate is checked before stopping the process. Unknown state, incomplete
pagination and `notLoaded` also postpone, without being read as completion. The
output holds only an enumerated state and reason, with no goals, titles, history
or credentials.

Code 75 means postponed. The worker keeps the request identifier and an already
created restart marker; it does not reinstall an already confirmed version just
because its restart is waiting. The observation is instantaneous and does not
create an atomic lock for new clients. No query starts inference, resumes a
thread or changes the goal.

Production and test go through the same decisions up to the final gate. The
controls `TESTE 7` and `TESTE 8` simulate, respectively, a missing and a
recovered App Server; in test, the request ends in the dry-run and runs nothing
on the host.

## Installation and verification

Install or reconcile the user's two periodic tasks:

```sh
scripts/install-codex-remote-recovery-bridge.sh
```

The installed block also has an `@reboot` line that runs `--recover` right after
boot. It exists because the binding of Eva's task executor pins the App Server
started by cron. If Codex Desktop connects over SSH first, the server is born
inside the Dropbear session, and the proactive review opens the P1
"Vínculo do executor" (executor binding) until an idle restart by cron (the
nightly `codex-cli` stage does this). Because `--recover` only starts the server
when the socket is missing, the line never stops a server in use.

Validate the components without interrupting an active session:

```sh
node scripts/codex-remote-health-publisher.test.mjs
node scripts/codex-remote-recovery.test.mjs
node nodered/tools/test-internet-monitor-flow.mjs nodered/flows.json
npm --prefix nodered run flows:render-strict -- monitoramento_internet_tab
```

A manual request is safe for a smoke test because the worker reads again before
acting. With the App Server active, the expected result contains
`status=healthy action=none reason=app_server_ready`.

## A failed query does not confirm absence

The listener query has three states: `present`, `absent` and `unknown`.
Failure, timeout, signal, invalid output or an error resolving the alias stay
`unknown`. Recovery and restart return `deferred` (code 75), without starting a
replacement process or sending a signal when the initial observation is
uncertain. After an authorized SIGTERM, a query error also prevents starting
another process: only observed absence lets it continue. Uncertainty after the
start is not recorded as a completed recovery.

The health producer uses `schema_version: 2` and reports `listener_state`; in an
unknown state, `healthy` is `null`. Node-RED validates consistency, prevents
recovery and does not count a confirmed failure with that report. A positive
legacy report stays readable; a negative legacy one does not confirm absence,
because the old producer confused an `ss` error with a missing listener.

The alert to the owner requires `remote_access_failure_cycles` = 3 bad reports
in a row (about 3 minutes). With 1 cycle, a slow probe under SD card load (for
example `codex --version` above 10 s) warned the phone and resolved in less than
a minute, with the App Server up the whole time (25/11 and 26/11/2026).

Update the two report consumers in Node-RED first and then the producer. The
tests cover the producer → normalization → decision chain with synthetic reports
and forbid launching/signaling during query failures. There is no need to
restart the App Server to load these scripts; keep the active turn/goal gates
and do not cause an outage to test the fix.


To update only the source of the two consumers and the two report examples,
keeping the geometry and every approved wire, use
`node tools/install-internet-monitor-flow.mjs flows.json flows.json --refresh-remote-report`
inside `nodered`, then validate observability and layout. This mode rejects
missing nodes or examples that are not tests; topology changes go through the
full generator and its visual review.
