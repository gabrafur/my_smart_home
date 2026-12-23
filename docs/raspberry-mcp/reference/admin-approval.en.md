# Administrative approval on the phone

[Português](admin-approval.md)

Reviewed changes outside Node-RED flows use the same protected channel that
already sends Node-RED requests to the owner's phone. The
`raspberry-admin-approval` program stores the plan, asks, waits and applies. It
has no command to approve. Node-RED flows remain in
[structured administration](nodered-administration.en.md), with both reviewers.

## Domains

The notice title names the subject: `backup`, `home-assistant`, `maintenance`,
`diagnostics`, `deployment` or `access`. The program refuses a domain that does
not match the paths: system files cannot appear as backup or Home Assistant, and
the approval control itself only changes as `access`. Requests without a domain
come from the Node-RED coordinator and keep the previous text. `test` is reserved
for the channel test.

## How it works

1. `prepare FOLDER` validates `plan.json`, checks the files in `source/`,
   including the review report, and keeps a private copy. Nothing changes in the
   house.
2. `run ID` checks the current state, sends the notice, waits up to 15 minutes
   and applies only if the owner approves.
3. `status ID` shows `prepared`, `waiting_owner`, `declined`, `applying`,
   `applied`, `rolled_back`, `needs_person` or `uncertain`.
4. `rollback ID` puts the previous content back, if nobody changed the files
   afterwards. A change applied more than 24 hours ago needs a new plan.
5. `test medium` or `test high` sends a request labelled as a test, with no plan
   attached.

The notice carries the author's sentence and the scope computed by the program:
number and names of files, removals, running a program as administrator and
changes to the approval control.

## Guarantees

- The approval covers the exact plan content, including permissions, scripts,
  report, notice text and program version.
- Medium risk, with one confirmation, exists only for text: `.yaml` in dashboards
  and `.md` in `docs`, with no removal or permission change, outside the `access`
  and `deployment` domains. Everything else is high and needs two confirmations, in two separate notices. "Decline" works on either one.
- Only the owner's enrolled account decides, with the phone unlocked. No answer
  or an expired request means no change. A refusal closes the plan and blocks
  another one with the same effect for 24 hours.
- There is one unanswered request at a time in the whole channel, at most three per
  day for each plan and forty in total. An approval is used once.
- Applying takes the house's daily lock. Each swap checks what came out; if it
  was somebody else's change, it goes back and the change stops.
- A failure while applying or checking restores the previous state. When that is
  not possible, the state is `needs_person`.
- An interruption leaves the `uncertain` state. The program never retries by
  itself.
- Scripts run in their own unit, with CPU, memory, task, I/O and time limits.
  Before going back, the program confirms that the unit stopped. The end of the
  output stays in the plan's private record.

## Limits

- Locks, secrets, triggers, databases, Zigbee2MQTT state, `.git`, `.storage` and
  the Node-RED flows are refused as targets. So are files with ACLs or extended
  attributes.
- A file mounted by itself in a container requires `apply` and `check`, because
  the container keeps reading the old version until it is recreated.
- A script cannot use the house lock, which is already taken.
- The `rollback` script can run more than once and after a partial change. Write
  it to tolerate that.
- A dashboard can hold actions, such as turning a device off. In that case,
  declare the plan as `high`.
- A crash during the swap can leave `.<file>.admin-approval-<code>` in the
  folder. `rollback` removes it when it holds the content from before or after.
- Do not leave a background process with the output open: the script would wait
  until the time limit and fail.

A plan that changes Home Assistant sensor templates or reloads dashboard
resources uses the [service account](home-assistant-config.en.md) in its scripts.

If sending to the phone fails, the request stays open.
`sudo /usr/local/sbin/aprovar-nodered` shows it on the owner's authenticated
terminal.

## Plan

```json
{
  "schema": 1,
  "domain": "backup",
  "risk": "high",
  "reason": "why the change is needed",
  "baseline": "published revision and checked state",
  "summary": {"pt-BR": "até 240 caracteres", "en": "up to 240 characters"},
  "review": {"verdict": "approved", "reviewer": "reviewer", "source": "review.md", "sha256": "…"},
  "files": [{
    "path": "/mnt/data/docker/scripts/example.sh",
    "before": ["sha256", 493, 1000, 1000],
    "after": ["sha256", 493, 1000, 1000],
    "source": "example.sh"
  }],
  "scripts": {"check": {"source": "check.sh", "sha256": "…"}}
}
```

`before` and `after` hold hash, permissions, owner and group as decimal numbers.
`null` means an absent file. An `apply` script also requires `check` and
`rollback`.

## Installation

Installation is a high-risk access change. It replaces
`/usr/local/lib/raspberry-nodered-owner/owner_mobile.py`, installs
`/usr/local/lib/raspberry-admin-approval/admin_approval.py` and the
`/usr/local/sbin/raspberry-admin-approval` command, and creates
`/var/lib/raspberry-admin-approval` with mode `0700`. All belong to root.
Install the transport before the program, because the earlier version refuses
requests with a domain. Credentials, owner enrollment and systemd units do not
change. To revert, wait for open requests to expire, restore the previous `owner_mobile.py` and remove the two new files.
