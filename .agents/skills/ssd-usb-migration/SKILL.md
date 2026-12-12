---
name: ssd-usb-migration
description: Move the Raspberry Pi 5 system from the SD card to the USB-attached NVMe SSD (enclosure on a blue USB 3 port), keeping the SD card as an untouched rollback copy. Use when the owner asks to migrate to the SSD, swap the SD card, or check the new power supply or enclosure.
---

# SD card to USB SSD migration

The host is the live house. Every step must leave the house running on the SD card
until the single, owner-approved cutover; the SD card is never written after the
final copy, so it stays a consistent rollback. Reply to the owner in pt-BR.

## Fixed facts (re-verify, do not assume)

- Raspberry Pi 5, DietPi on Debian. Root and `/boot/firmware` are `mmcblk0p2`
  and `mmcblk0p1`, mounted by `PARTUUID=` in `/etc/fstab` and in
  `/boot/firmware/cmdline.txt` (`root=PARTUUID=...`). `/mnt/data` lives on root.
- Target hardware: NVMe SSD in a USB 3 enclosure on a blue USB-A port, plus the
  official 27 W power supply. The case has no room for an M.2 HAT.
- Root actions only through the reviewed Root operator convention
  (`run_root.py <name> <sha256> <verb> <seq>`, one invocation per verb and seq,
  never repeating an uncertain result). `run_root.py` stops a verb after 170 s,
  so long work runs in a transient `systemd-run` unit that the operator starts
  and the `status` verb reads.

## Stage 1: preflight (read-only, any time)

Write the operator `ssd-usb-migration-<YYYYMMDD>` with a `prepare` verb that only reads and
reports. Stop and tell the owner the exact blocker if any check fails:

1. Power: `/proc/device-tree/chosen/power/max_current` must be `5000`. A value
   such as `900` means the official 27 W supply is not installed or not
   negotiating; the USB ports are then limited to 600 mA and the SSD must not
   be used. Never work around it with `usb_max_current_enable`.
2. Exactly one new disk with `TRAN=usb` (never `mmcblk*`), size at least twice
   the used space of `/`. Pin it by its `/dev/disk/by-id/usb-*` path and serial;
   every later verb re-checks that identity.
3. Enclosure bridge from `lsusb`: Realtek `0bda:9210`/`0bda:9220` or ASMedia
   `174c:2362` are accepted; JMicron `152d:0583` (JMS583) is refused. The driver
   should be `uas` (`lsusb -t`), with no `reset`/`I/O error` lines for that
   device in `dmesg`.
4. Existing partitions on the SSD: report them; wiping a disk that is not empty
   needs the owner's explicit confirmation in the current conversation.
5. Host: `free -h` with at least 2 GiB available, no daily maintenance,
   publication or validation lock held, no update window running.
6. Bootloader: record `rpi-eeprom-config` (current `BOOT_ORDER`) and the EEPROM
   version. Pi 5 digits: `1` SD, `4` USB mass storage, `6` NVMe, `f` restart.

## Stage 2: first copy (house keeps running on the SD card)

Verb `apply`, after a clean preflight:

1. Partition the pinned SSD with `sfdisk` (DOS label, new random disk id):
   p1 512 MiB type `c`, p2 the rest type `83`. `mkfs.vfat -F 32 -n bootfs` and
   `mkfs.ext4 -L rootfs`. Record the new PARTUUIDs.
2. Mount under `/mnt/ssd-migration/{root,boot}` and start a transient unit
   with `Nice=19` and `IOSchedulingClass=idle`:
   `rsync -aHAXx --numeric-ids --delete / /mnt/ssd-migration/root/` and
   `rsync -rt --delete /boot/firmware/ /mnt/ssd-migration/boot/`.
   `-x` keeps out `/proc`, `/sys`, `/dev`, `/run`, `/tmp`, `/var/log` and zram.
   Log to the private operator directory only.
3. `status` reports the unit state, exit code and the log tail. If SSH,
   Home Assistant or Node-RED degrade during the copy, stop the unit; it can
   be resumed later because rsync is incremental.

This stage changes nothing on the SD card and needs no downtime.

## Stage 3: cutover (only with the owner's explicit go-ahead)

Ask the owner for a time window and tell them the house will be down for a few
minutes. Run the cutover only after they confirm in the current conversation;
record that confirmation in the operator receipt. Verb `upgrade` starts one
transient unit that, in order:

1. stops the writers: `cron`, then `docker.socket` and `docker` (all
   containers stop cleanly);
2. runs the final `rsync` passes of stage 2 (small delta);
3. on the SSD only, rewrites `PARTUUID=` in `etc/fstab` and `root=PARTUUID=` in
   `cmdline.txt` to the new ids, and verifies both by reading them back;
4. sets `BOOT_ORDER=0xf14` (USB first, then SD) with `rpi-eeprom-config
   --apply`;
5. reboots.

If any step before the reboot fails, the unit restarts `docker` and `cron`,
leaves the EEPROM unchanged and records the failure: the house is back on the
SD card exactly as before.

## Stage 4: verify after the reboot

- `findmnt /` and `findmnt /boot/firmware` show the SSD PARTUUIDs; the SD card
  is not mounted.
- All containers are running; Home Assistant, Node-RED, MQTT and the Zigbee
  bridge are healthy; the memory guardian returns fresh results; no new error
  notices.
- `dmesg` has no USB resets or I/O errors for the SSD.
- Then tell the owner to remove the SD card (it is unmounted, no power-off
  needed) and keep it labelled as the rollback copy for 2 to 4 weeks.

## Rollback

- SSD does not boot or the house is not back within 10 minutes: the owner
  unplugs the SSD and power-cycles; the Pi boots the SD card, consistent as of
  the cutover.
- Booted from the SSD but must go back: set `BOOT_ORDER` back to the recorded
  value and reboot with the SD card inserted. Anything written after the
  cutover exists only on the SSD; say so before doing it.

Planned return to the SD card (not rehearsed yet; needs a window, the owner's
authorization and the owner at the Pi to power-cycle or unplug the SSD if the
SD card does not come back):

1. Read-only first: `rpi-eeprom-config` shows `BOOT_ORDER=0xf14` (USB, then
   SD). The original order, recorded before the cutover, is `0xf461` (SD, NVMe,
   USB). Check where the SD card is: on 10/12/2026, after the cutover, it was
   still in the slot and unmounted (`lsblk` lists `mmcblk0` and its two
   partitions with no mount point). If it was removed since, the owner inserts
   it. Confirm it is the labelled rollback copy and still has its own PARTUUIDs
   in `cmdline.txt` and `/etc/fstab`.
2. Preserve what was written since the cutover. With the SD card in the slot
   while the house runs on the SSD, mount its root partition read-write
   under a temporary path, then in the window stop the stack and copy only the
   data trees that changed (`/mnt/data/docker` without `.git` objects already on
   the remote, and the Home Assistant database) with `rsync -aHAX --bwlimit`.
   Never copy the SSD's `/etc/fstab`, `cmdline.txt` or boot partition over the
   SD card's. `sync`, unmount, and keep the SSD untouched as the copy of record.
   If the owner prefers not to copy, say which days of history and backups exist
   only on the SSD.
3. Set `BOOT_ORDER=0xf461` with `rpi-eeprom-config --apply` and an explicit
   config file (the same EEPROM image, no upgrade), power off, unplug the SSD,
   power on.
4. Verify as in Stage 4 with the roles swapped: `/` on `mmcblk0`,
   `sensor.raspberry_pi_system_disk` = `sd_card`, guardian line
   `storage_kind=sd_card`, no new error notices. The storage trend and the slow
   disk counters restart on their own for the SD card.

## After the migration

Since 10/12/2026 the storage monitoring follows the disk behind `/` on its own:
`scripts/host-memory-guardian.mjs` and `scripts/raspberry-mcp/maintenance_evidence.py`
resolve it from `/proc/self/mountinfo` and `/sys/dev/block`, the guardian line
ends with `storage_device=` and `storage_kind=`, and the Node-RED notice is
titled "Disco do sistema do Raspberry Pi lento" (same notification id). Home
Assistant shows the active media in `sensor.raspberry_pi_system_disk`. No code
change is needed for the cutover or a rollback. After the cutover, check that
these all name the SSD, and record the new hardware in project memory.

## Lessons from the 10/12/2026 preparation

- With the `uas` driver, udev reports `ID_BUS=ata`, not `usb`. Pin the disk by
  serial, model, sector count, USB vendor:product and a `/usb` sysfs path.
- The root disk uses `mq-deadline`, which ignores `IOSchedulingClass=idle`.
  Throttle the copy with `rsync --bwlimit` (25 MB/s kept the house responsive)
  and `MemoryHigh=` on the unit.
- `rpi-eeprom-config --apply <file>` without an image flashes the newest
  EEPROM image in the firmware directory, so the cutover can also upgrade the
  bootloader. Tell the owner the version change before the window.

## Lessons from the first day on the SSD (10/12/2026)

- A boot unit ordered `Before=` a socket must not keep the default
  `After=basic.target`: sockets start before `basic.target`, so systemd closes an
  ordering cycle and drops the socket jobs at boot. The daily maintenance lock
  unit now uses `DefaultDependencies=no`. Run `systemd-analyze verify
  graphical.target` for any unit change that touches socket ordering.
- Storage history and the slow disk alert must follow the disk identity. A
  trend that mixed SD and SSD samples showed a false −52.8 pp; the slow disk
  counters could add an SD reading to an SSD one. Both now restart on a disk
  change and keep the old history.
- The maintenance snapshot keeps the old filesystem size until its next run, so
  any share derived from it must divide by the current filesystem size.
- The SCSI `ioerr_cnt` of the SSD counts every command the device rejected,
  including unsupported queries from diagnostic tools. It read 5 on the first
  day with no I/O error, reset or timeout in the kernel log for the disk or its
  USB port. Treat it as a disk fault only when it grows together with kernel
  errors (`binary_sensor.raspberry_pi_system_disk_errors`).
- The enclosure (Realtek bridge) passes NVMe SMART through: `smartctl -d sntrealtek`
  as root reads health, temperature, wear (`percentage_used`), spare and media
  errors. Without root the plain `smartctl` recognises the route and is refused;
  use the reviewed root read, never a write or self-test. First read on
  10/12/2026: passed, 41 °C, 0 % used, 100 % spare, 0 media errors. Since 12/12/2026 the
  root unit `raspberry-ssd-smart` reads it every 5 min for the System panel and Eva
  (docs/RASPBERRY_PI_SYSTEM_HEALTH.md, "Saúde NVMe do SSD").
- The memory guardian ties its counter baseline to the boot (`boot_id`) and the
  medium (device, model, size). The line ends with `storage_baseline=`
  (`continuous`, `first_sample`, `media_changed`, `boot_changed`, `gap`,
  `counter_reset`); without `continuous` there is no latency, and the slow disk
  alert never counts the silence before a disk change as a stall.
- Root gateways pin lock files by `dev` and `ino`, not only by path. The copy
  gives every lock a new identity, so the catalogue gateway refused dispatch
  and Eva's event delivery stopped with `client_standing_unconfirmed` (11/12/2026).
  After the cutover, compare `native.locks` in
  `/etc/raspberry-maintenance/install-enrollment.json` with `stat` of each lock
  (never probe a lock with `flock`). Re-pin only `dev` and `ino` when uid, gid
  and mode still match, with a compare-and-swap write and a kept copy for rollback.
- PMIC telemetry (`vcgencmd pmic_read_adc`) needs `/dev/vcio`; the root
  collector `raspberry-throttling-collect` reads it and the kernel log, and Home
  Assistant reads its status file. There is no input current, so no input power.
