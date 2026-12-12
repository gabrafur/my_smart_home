# Host memory guardian

[Português (primary)](HOST_MEMORY_GUARDIAN.md) · [English](HOST_MEMORY_GUARDIAN.en.md)

The Node-RED tab `guardiao_memoria_host` protects the server's availability
without giving the container access to `/proc`, the PID namespace, `sudo` or
the `CAP_KILL` capability. Node-RED requests an evaluation every 60 seconds; a
worker on the host, run as the ordinary user, revalidates every condition before
removing abandoned temporary files or sending any signal.

On the canvas, the active intervals for requests (60 s), reads (30 s), initial
delays (75 s/90 s) and the bridge timeout (15 s) appear in the parameters and
sources group. Results older than 180 seconds are rejected as expired; up to 600
seconds they stay as "late", without a notice (see "Separate notices for memory,
guardian and system disk"). Presence, validity, freshness, duplicates, worker status
and production/test are named `switch` decisions. The signature of the last
result stays persistent to survive a Node-RED restart, while the replay uses an
isolated, volatile key.

## Closed scope

The guardian is not a generic process cleaner. It has two explicitly allowed
surfaces:

- temporary directories created by this repository's versioned tools, according
  to `scripts/temporary-artifact-prefixes.txt`;
- an old VS Code Remote `extensionHost` and its children, like language
  servers, Copilot or Codex started by that session.

A temporary directory is only removed when it has a known prefix, belongs to the
same user as the worker, has not changed for at least two hours, contains no
files of another user or another filesystem and does not appear as the `cwd`,
root or open descriptor of any of the user's processes. Symlinks are never
followed. Each cycle removes at most 1,000 directories and 768 MiB; cleanup is
triggered when available memory drops below 60% or when the candidates add up
to at least 256 MiB. The directory is renamed atomically before removal.

Enumerating `/proc` reads only names, without requesting metadata of entries
that may disappear during the read. The snapshot and the protection of
temporary files use the same limited reader; failures keep the operating
system's code in the sanitized reason, without disclosing paths or arguments.

The initial enumeration of `/proc`, used to prevent removing active temporary
files, accepts at most three attempts with a short, limited wait. That absorbs
transient kernel failures without widening the cleanup's scope; if all three
reads fail, the cycle keeps failing closed and no removal runs.

Home Assistant, Node-RED, Docker, containerd, SSH, MQTT, Zigbee2MQTT, Matter,
Tailscale, systemd and any process of another user are blocked by the denylist
and the UID checks. An essential descendant makes the whole action ineligible.

A tree can only be ended when all these conditions are true:

- the `extensionHost` is disconnected and has existed for at least 30 minutes;
- if there is a connected session, the disconnected candidate is older than the
  newest connected session;
- the old tree uses at least 256 MiB of RSS;
- the same tree stays practically idle for two cycles at least 45 seconds apart;
- there was no other guardian action in the last 15 minutes;
- PID, start time, UID, connection, memory pressure and tree stay the same in a
  revalidation right before the signals.

Ending a disconnected session does not depend on memory pressure: that ensures
closing the only remote window also gives RAM back to the host. Under pressure
(`MemAvailable` below 1,536 MiB **and** 20% of total RAM), the guardian keeps
publishing the diagnostic states even when there is no safe candidate.

Missing or ambiguous data prevents action. A connected session is never a
candidate. The worker sends `SIGTERM` first, waits two seconds and uses
`SIGKILL` only on the same PIDs that still exist with the same start time,
avoiding PID reuse.

## Retention of `/tmp` in RAM

`/tmp` is tmpfs: whatever stays there takes RAM and, under pressure, zram swap.
On 03/12/2026 forgotten agent working copies (without a versioned prefix, out of
the guardian's reach) added up to 1.2 GiB and kept swap critical. The version
`scripts/host-tmp-retention/tmp.conf`, installed in `/etc/tmpfiles.d/tmp.conf`,
reduces the daily cleanup of `systemd-tmpfiles-clean.timer` from 10 to 3 days
without use; `/var/tmp` keeps 30 days. The guardian still handles the known
folders within minutes; retention covers the rest.

## Agent sessions idle for more than 24 h

A separate, explicit check, run in the same round regardless of memory
pressure: agent CLI sessions (Claude Code `ccd-cli`/`claude` and Codex CLI
`codex`) idle for **more than 24 h** are ended so they do not take RAM/swap;
those idle for up to 24 h stay.

- Idleness comes only from metadata, never from content: the open descriptors
  bind the process to the session (`/tmp/claude-<uid>/<project>/<session>/` →
  mtime of `~/.claude/projects/<project>/<session>.jsonl` and of the outputs in
  `tasks/`; `~/.codex/sessions/**/rollout-*.jsonl` → mtime). The most recent
  activity counts.
- Unknown activity (no transcript, no session descriptor, unreadable cgroup)
  keeps the session.
- Never included: `codex app-server`/`mcp-server`, task-control and any process
  in a `raspberry-*` unit or container (Eva), trees with a uid different from the
  guardian's, with an essential process or in `R`/`D` state, processes younger
  than 24 h and the caller's own tree.
- Effect: SIGTERM on the CLI tree with the same wait and SIGKILL as the memory
  path, after revalidating with a new snapshot. Sessions and threads are never
  archived or deleted; the session can be resumed later.
- Limits: at most 2 sessions per round, with its own 15-min cooldown
  (`lastIdleSessionActionAt`), which does not delay an action under memory
  pressure, and it does not act in a round in which the memory path already
  ended something.
- Result: `status=terminated reason=idle_agent_session_24h`, with
  `candidate_pid` of the most idle session, `candidate_mib` summed and
  `terminated` = processes signaled. With `--dry-run` it outputs
  `status=would_terminate` with the same reason.

## Node-RED → host boundary

The container writes only a coalesced marker in
`.local-state/host-memory-guardian/`. The user's cron runs
`scripts/process-host-memory-guardian-request.sh`, which calls
`scripts/host-memory-guardian.mjs` and publishes a sanitized result line.
Commands, environment variables, addresses and conversation content do not go
back to Node-RED.

An empty or invalid answer from the bridge is still a failure, without an
automatic resend. The diagnosis keeps only the classified reason, the exit code,
the process signal and the duration since the request was prepared; it does not
publish stdout, stderr, commands or paths. A textual acceptance with a non-zero
exit code is not accepted as confirmation. A fresh result coming back later
proves only that cycle, without retroactively attributing the cause of an
earlier failure.

The processor keeps the worker's terminal results in `result-history.log`,
limited by default to the last 200 lines (about three hours).
`daily-minimum.log` keeps, for each UTC day of the last 30, the result with the
lowest available memory; it is only rewritten when the day's minimum drops, and
makes it possible to check the peak of the early-morning update window.
`daily-storage.log` keeps slow readings, stalls and worst values by period
and UTC day for the last 30 days. A slow reading means writes above 500 ms or
more than 5 waiting processes. A stall is a slow reading after more than 180 s
between results in the same period. The period combines the observed root disk
and boot identities. The processor writes only a slow reading with a continuous
baseline and a confirmed period. Historical totals without a period remain
unattributed. The [proactive review](raspberry-mcp/reference/proactive-review.en.md)
uses current-period totals and recent readings to compare the last 7 days with
the previous 7. Each reading is counted once.

Per container, `scripts/container-memory-peaks.mjs` (cron every 10 minutes,
installed by `scripts/install-container-memory-peaks-cron.sh`) reads each
container's cgroup v2 `memory.peak` and keeps the highest value of each day, for
30 days, in `.local-state/host-memory-guardian/container-peaks.json`. The kernel
resets that peak when the container restarts, and the nightly updates restart
containers; that is why recording is periodic. It requires the cgroup memory
controller (`cgroup_enable=memory`, active since 17/11/2026). It only reads: it
serves to size per-container limits from real data. On the first read,
`ai-bridge` had a 3.7 GiB peak, above Home Assistant (1.1 GiB). That history
does not record the phases of the request made by the container: the helper
only publishes the marker and returns, without waiting for the worker. So a
healthy worker result does not explain an earlier helper interruption. Removing
an orphan temporary marker also does not prove fixing the origin of a SIGTERM;
that investigation requires evidence of the interrupted request.

The request uses `exec` to replace the intermediate shell with the helper: the
15-second limit then signals the process that holds the lock. The HUP, INT and
TERM handlers end the helper with a non-zero code and release the lock in the
exit handler; an interruption must not continue until it publishes an
acceptance. That fixes the interruption's lifecycle, but a SIGTERM on its own
does not tell a timeout, a deploy and an external signal apart. A duration close
to the limit is additional evidence, not an automatic attribution of cause.
There is no automatic retry.

The request's short lock recovers automatically when it has been orphaned for
more than 120 seconds and there is no pending or in-progress request. That keeps
a container recreation from leaving the guardian permanently `busy`.

Installing the user's bridge:

```bash
scripts/install-host-memory-guardian-bridge.sh
```

After updating `docker-compose.yml`, recreate only the Node-RED service to mount
the two helpers and the exchange directory. Do not restart the whole
residential stack.

## Interruptions from host stalls

The SIGTERM recorded in `execution_interrupted` comes from the 15-second limit
of the `exec` node, not from another process. The request helper is
instantaneous, but the two occurrences observed on 15/11 (around 19:53 and 23:47
UTC) coincided with stalls of the whole host. In that interval the journal had no
records, and the procmon timer, which fires every 50 seconds with 1-second
accuracy, was 7 and 19 seconds late. The system ran from an SD card, without swap
and without PSI in the kernel. The kernel recorded no blocked task (it only
records blocks above 120 seconds), so the likely cause is write contention on
storage during simultaneous heavy work, and not a guardian failure. To check a
new occurrence, compare the notice's time with the delay of the
`raspberry-procmon` timer. An interval without journal records, on its own, does
not prove a stall.

The node `Resposta da ponte inválida` classifies that case. A `SIGTERM` with at
least 14 seconds elapsed, that is, at the `exec` limit, counts as a host stall.
One or two occurrences in the same hour produce only a notice in the Node-RED
log (`host_memory_guardian_request_transient reason=host_stall_timeout`) and a
yellow status, without a phone alert. The third occurrence in the same hour is a
failure again, with the same text
`host_memory_guardian_request_unrecognized reason=execution_interrupted` that the
notice sanitizer already recognizes, and the status becomes "travamentos
recorrentes do host" (recurring host stalls). A signal before the limit or
another signal is still an immediate failure. The count lives in memory
(`memoryOnly`) and starts over on every Node-RED restart. The guardian's next
cycle redoes the check normally. There is no immediate retry.

### SD card history

The stalls of 22/11/2026 (18:02 and 20:23 UTC) repeated the pattern: idle CPU,
free memory and dozens of processes in D state waiting for the SD card, which
answered writes after seconds. Since 23/11 each guardian result also carries
`sd_read_ms` and `sd_write_ms` (average latency per operation in the last
interval), `sd_busy_percent` (time in which `mmcblk0` was busy) and
`blocked_tasks` (processes in D state at the moment of collection). The counters
come from `/proc/diskstats` and the earlier point lives in `state.json`; the
first cycle, a host restart or an interval above 15 minutes record `unknown`.
Since the journal lives in memory, `result-history.log` is the source for
reconstructing a stall afterwards: a missing line marks the minute in which the
guardian itself could not run, and the next line shows the accumulated latency.

#### System disk (since 10/12/2026)

The system may run from the SD card or from the NVMe SSD in a USB enclosure
(swap prepared on 10/12/2026; a rollback goes back to the card). Since
10/12/2026 the guardian no longer pins `mmcblk0`: on each cycle it reads
`/proc/self/mountinfo`, takes the `maj:min` of the current `/`, resolves
`/sys/dev/block/<maj:min>` and, if it is a partition, uses the parent disk. That
disk's counters come from `/proc/diskstats`. The result line keeps the names
`sd_read_ms`, `sd_write_ms` and `sd_busy_percent` for the existing consumers
(Node-RED notice, `daily-storage.log`, MCP), but they measure the system disk,
and the end of the line says which:

- `storage_device=sda storage_kind=usb` on the USB SSD;
- `storage_device=mmcblk0 storage_kind=sd_card` on the SD card;
- `storage_kind=nvme` or `other` for other disks;
- `storage_device=unknown storage_kind=unknown storage_error=<cause>` when
  identification fails. The causes are `root_mount_unreadable`,
  `root_mount_not_found`, `root_block_device_unresolved` and
  `diskstats_device_missing`. The metrics stay `unknown`, never zero.

`state.json` records the counters with the disk, the media
(`<disk>:<model>:<sectors>`) and the kernel's `boot_id`. Since 10/12/2026 only a
continuous baseline (same media, same boot, up to 15 min and no smaller
counter) produces latency; in the other cases the metrics are `unknown` and the
line gives the reason in `storage_baseline=`:

- `continuous`: valid baseline, there is latency;
- `first_sample`: no usable baseline, including state recorded before the field;
- `media_changed`: another disk, or other media with the same name (enclosure
  swapped);
- `boot_changed`: a new boot, even if the counters have already passed the old
  ones;
- `gap`: more than 15 min between reads or the clock going back;
- `counter_reset`: some counter decreased.

Counters of another disk (before the swap or after a rollback) are never
subtracted: the first read after the swap is `unknown`, and the next one already
measures the new disk. To check on the host: `findmnt -no SOURCE /` and
`lsblk -o NAME,TRAN,MODEL` must point at the same disk as the last line of
`result-history.log`.

The Node-RED tab `alerta_cartao_sd` reads the same line every 30 s and evaluates
each new read once. Two reads in a row with `sd_write_ms` above 500 or
`blocked_tasks` above 5 create the persistent notice
`raspberry_pi_cartao_sd_lento` in Home Assistant, through the hub; three normal
reads in a row remove it. Isolated spikes, which show up a few times per hour
(in the 23/11 history, 9 of 200 reads and never two in a row), do not notify.
`unknown` reads neither add to nor reset the count. Since 10/12/2026 a partial
read (no slowness and some metric missing) also does not count as normal: the
node status says "<disco> · leitura parcial, sem contar como normal". A partial
read that already shows slowness still counts as slow. The state keeps the disk
(`previous_disk_id`, `<storage_kind>:<storage_device>`): when the disk changes,
the slow and normal counts start over, so a slow read of the SD card never adds
to one of the SSD. The interval without reads before a swap belongs to the old
disk: slowness right after it only counts as a stall if the disk is the same and
`storage_baseline` is `continuous` (or missing, in old lines). With another
reason, the node status shows it, for example "leitura parcial (novo boot)". The
state lives in persistent context (`sd_card_alert_state_v1`). The `TESTE`
buttons use their own in-memory state and end in the hub's dry-run; the
regression is in `nodered/tools/test-sd-card-alert-flow.mjs`.

### Separate notices for memory, guardian and system disk

On 05/12/2026 the SD card stalled for about 4 minutes. The guardian, which is
what measures the SD, had no result. At 05:03 (local time) the house got
"Memória do servidor exige atenção" (server memory needs attention), even though
memory was healthy (4.6 GiB free). Since then each subject has its own notice:

- **Memória do servidor exige atenção** (server memory needs attention): only
  real memory pressure without a safe action.
- **Falha no guardião de memória do host** (host memory guardian failure):
  worker failed, partial cleanup or a result outside the contract.
- **Guardião de memória do host sem resultado** (host memory guardian without a
  result): the last result is older than 600 s. Between 180 and 600 s the result
  is "late" (node "Atrasado: aguardar sem aviso"), is not evaluated and does not
  notify. The message says for how many minutes the result has been missing,
  that this does not indicate a lack of memory and what the last free memory
  read was. The first valid result removes the notice.
- **Disco do sistema do Raspberry Pi lento** (Raspberry Pi system disk slow;
  `raspberry_pi_cartao_sd_lento`, titled "Cartão SD do Raspberry Pi lento" until
  10/12/2026): besides the two slow reads in a row, a single slow read right
  after an interval of more than 180 s without reads creates the notice right
  away, with the text "O disco do sistema (SSD USB sda) travou: o guardião ficou
  N min sem conseguir medir…" (the system disk stalled: the guardian went N min
  unable to measure). The interval only counts when the same Node-RED runtime saw
  the earlier read (`sd_card_alert_seen_v1`, `memoryOnly`). So a Node-RED
  restart, which also interrupts the reads, does not become a disk stall. The
  text names the read's media and device (`storage_kind`, `storage_device`;
  lines without those fields come from the earlier guardian and count as an SD
  card) and gives an action for the media: on the USB SSD, check cable,
  enclosure, power supply and disk errors in the server diagnosis; on the SD
  card, go back to running from the SSD. The notification ID, the state key, the
  `alerta_cartao_sd` origin, the limits and the hysteresis did not change, so a
  notice active during the disk swap stays a single one and disappears with three
  normal reads of the new disk. An unidentified disk produces no notice: the node
  status shows "métricas do disco indisponíveis: <storage_error>". `TESTE 4`
  reproduces that case in dry-run.

`TESTE 10: resultado atrasado (sem aviso)` replays a 5-minute-old result and ends
in the silent node. The end-to-end regression is in
`nodered/tools/test-operational-alerts.mjs` (late, expired, title and removal)
and in `nodered/tools/test-sd-card-alert-flow.mjs` (replay of 05/12, interval
without slowness and restart).

## Safe tests

In the group `TESTE — pedidos e resultados completos em dry-run`, run in order:

1. `TESTE 1: reset`;
2. `TESTE 2: solicitar limpeza`;
3. `TESTE 3: memória saudável`;
4. `TESTE 4: temporários recuperados`;
5. `TESTE 5: candidato observado`;
6. `TESTE 6: encerramento aprovado`;
7. `TESTE 7: repetir encerramento`, which proves deduplication;
8. `TESTE 8: falha do worker`;
9. `TESTE 9: resultado vencido`;
10. `TESTE 10: resultado atrasado (sem aviso)`.

Every path ends in `TESTE FINAL: sinais bloqueados`, with `simulated: true` and
`dispatched: false`. They create no marker on the host and send no `SIGTERM` or
`SIGKILL`. The canvas regression lives in
`nodered/tools/test-host-memory-guardian-flow.mjs`; the algorithm and the bridge
have fixtures in `scripts/host-memory-guardian.test.mjs` and
`scripts/host-memory-guardian-request.test.mjs`.

The canonical failure alert reports the failure type and the worker's sanitized
reason, telling apart an expired result, a partial cleanup and an invalid
contract. The diagnosis stays in the central deduplication and delivery path.

The tab takes part in the global observer. The first result after a Node-RED
start is only evaluated when the `request_id` matches a request accepted in the
current cycle; earlier results wait and do not become a false `stale_result`. A
worker failure, partial cleanup, unavailable bridge or a result expired for more
than 600 s opens a centralized incident, and the first healthy result explicitly
closes the persistent notification. Recovering temporary files logs
`HOST_MEMORY_GUARDIAN_RECLAIMED`; ending a session logs
`HOST_MEMORY_GUARDIAN_TERMINATED` in the Node-RED log.

The remaining JavaScript in the tab is deliberately small: it adapts the two
text answers, classifies freshness, keeps only the persistent signature, builds
the audit record and records errors/status. The decisions to remove temporary
files or end processes stay in the host worker because they depend on `/proc`,
UID, start time and atomic revalidation; moving them to the container would widen
privileges and reduce safety.

The guardian does not run `drop_caches`, does not create swap, does not restart
services and does not kill arbitrary processes by consumption. Page cache is
already reclaimed by the kernel; those actions would increase latency or put the
home automation at risk without proving that the memory belongs to an abandoned
artifact.
