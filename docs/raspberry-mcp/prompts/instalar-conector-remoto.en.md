# Prompt: install the Claude remote connector

[Português (primary)](instalar-conector-remoto.md) · [English](instalar-conector-remoto.en.md)

Reusable prompt for a Claude Code session opened in `/mnt/data/docker`. It was
used on 19/11/2026 and worked end to end; this version adds what was missing in
that run (check Tailscale before asking for action, explain the authenticator,
do not record the tailnet name). The technical guide is
[remote-connector.md](../remote-connector.md). Paste the block below:

````text
Install (or reinstall, or check) the Raspberry MCP remote connector so Claude can use it through a
public URL, following docs/raspberry-mcp/remote-connector.md and docs/raspberry-mcp/installation.md,
from /mnt/data/docker.

Rules: reply in English. Publish only on main, without a pull request. Do not use --no-verify. Do
not run backup, update, a general restart or cleanup. Never trigger the gate, locks or the alarm.
Do not write a password, key, token, authenticator secret, private URL, tailnet name (the .ts.net
suffix), node name or private IPv4 address in the chat, in Git or in logs; when quoting the
connector URL, give it only to me and do not record it in versioned files. Before any new attempt
at an operation, check the result of the original. Each step is idempotent: if it is already done
and checked, say "already done" and move on, without redoing it.

Steps, in order. Stop and ask for my action only where indicated:

1. State. Clean `git pull`; `systemctl is-active raspberry-mcp.socket raspberry-mcp-http raspberry-mcp-edge`;
   existence (without reading the content) of /var/lib/raspberry-mcp-http/token,
   /var/lib/raspberry-mcp-edgekey/token, /var/lib/raspberry-mcp-edge/owner.json and config.json;
   `tailscale funnel status`. Run the tests:
   `python3 -B -m unittest discover -s scripts/raspberry-mcp/portable-http -p 'test_*.py'` and the same
   in scripts/raspberry-mcp/remote-edge; run both build_release.py and confirm that release.json did
   not change (clean git status). If the files installed in /usr/local/lib/raspberry-mcp-* differ from
   the repository's, this is an UPDATE: follow the guide's section "Atualizar uma instalação
   existente" (updating an existing installation).
2. Gateway. If raspberry-mcp-http is not installed and active, prepare and activate it as in the
   section "Preparar o transporte HTTP opcional" (preparing the optional HTTP transport) of
   installation.md (staging in /run, root installer, receipt prepared_not_activated,
   systemd-analyze verify, daemon-reload, enable --now). It creates the edge's restricted key and
   the raspberry-mcp-edgekey group. Check that it listens only on 127.0.0.1:8765. Do not read the
   content of any key.
3. Tailscale. Check first, changing nothing: `tailscale status --json` must have a name in
   Self.CertDomains and the items https and funnel in Self.Capabilities. If it already does, say
   "already enabled" and skip the rest of this step. If something is missing, ask me (or, if the
   Claude in Chrome extension is connected, do it in the browser, but I do the login: you never type
   a password or code): (a) Tailscale admin console → DNS → turn on MagicDNS and "Enable HTTPS";
   (b) Access controls → a nodeAttrs block with the "funnel" attribute for this node (better than for
   every member). Show the exact policy snippet and only save with my approval, because it applies
   to the whole tailnet. Then repeat the check.
4. Edge. Staging in /run/raspberry-mcp-edge-review and
   `sudo /usr/bin/python3 -I -S -B /run/raspberry-mcp-edge-review/install.py`. The receipt must say
   prepared_not_activated. If it refuses because of a different file, it is an update (step 1); do
   not force it.
5. Public URL. Take the node name from `tailscale status --json` (Self.DNSName, without the final
   dot) and run edge_admin.py configure https://<that name>. Do not write the name in versioned
   files.
6. STOP and ask me: I run in my terminal
   `sudo /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp-edge/edge_admin.py set-owner`,
   choose the password (16+ characters) and ENTER THE "Manual key" IN AN AUTHENTICATOR APP (add
   account → enter setup key → time-based); only then does the app show the 6-digit codes. You
   neither see nor keep the password or the key. Remind me of this, because the key alone is not a
   code. Only continue when I confirm. If owner.json already exists and I do not want to change it,
   skip.
7. Activate. systemd-analyze verify, daemon-reload, `enable --now raspberry-mcp-edge.service`. Check
   http://127.0.0.1:8766/.well-known/oauth-authorization-server (200) and that the edge listens only
   on 127.0.0.1:8766. Only then `sudo tailscale funnel --bg 8766`, and check the same route through
   the public URL (200), that POST /mcp without a token returns 401 and that `tailscale funnel
   status` shows only port 8766.
8. STOP and give me, only in the chat, the URL https://<name>/mcp so I can add it in Claude →
   Settings → Connectors → Add custom connector. Say what to expect: the authorization page opens
   with the notice "NUNCA autorizado antes" (never authorized before — normal on first use); I type
   the password and the current authenticator code (only there, never in the chat). A wrong
   password does not lock; five wrong codes with the right password lock for 15 min. If the code is
   refused, suspect the phone clock (automatic time).
9. End-to-end verification, after I confirm the connection: make a service_health call (or another
   connector tool) and check that only the 11 read-only tools appear, without change_apply,
   operation_submit, codex_* or project_*.
10. Record. Update "Resultado da ativação" (activation result) in docs/raspberry-mcp/remote-connector.md
    and its English pair (date, what was tested, what was not), without the tailnet name, commit with
    Conventional Commits in English (check with node scripts/commit-message-check.mjs --subject),
    publish with `python3 scripts/git-publication-evidence.py publish` and then `observe`, and check
    `gh run list --branch main`. If the publish fails because of memory (evidence_changed),
    revalidate the source, rebuild the commit on top of origin/main and publish again; never push
    again without checking the remote.

If any step fails, stop, show the error without secrets and do not repeat it without checking the
state. To undo: `sudo tailscale funnel reset`, `sudo systemctl disable --now raspberry-mcp-edge.service`
and `edge_admin.py revoke-all`.
````
