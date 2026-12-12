# System SSD NVMe health

[Português (principal)](RASPBERRY_PI_SSD_HEALTH.md) · [English](RASPBERRY_PI_SSD_HEALTH.en.md)

Since 12/12/2026 the System dashboard shows the health of the system SSD (Kingston NV3 500 GB in a
USB enclosure with a Realtek RTL9210 bridge, `0bda:9210`). The bridge passes the NVMe SMART/Health
log through `smartctl -d sntrealtek`, which needs `CAP_SYS_RAWIO`; that is why the read does not
fit in the passive collector, which runs with no capability at all.

- **Producer**: root unit `raspberry-ssd-smart.service` + 5-minute timer
  (`scripts/host-ssd-smart/`), confined to `CAP_SYS_RAWIO`, `/dev/sda`, no network and
  `ProtectSystem=strict`. One read-only query
  (`smartctl -j -d sntrealtek -i -H -c -A -l error`, 30 s timeout, `nice`/`ionice`, about
  40 ms); never a self-test, firmware command, write or reset. It reads only when the root disk is
  `sda` behind the RTL9210 bridge; another disk or bridge becomes `unsupported` without a query.
- **File**: `ssd_smart.json` in the host status directory (`.throttling-status`, outside Git), with `attempt` (time, status,
  reason), `sample` (last valid sample, with `measured_at` = when the disk answered),
  `valid_for_seconds` = 600 and the media error trend. Serial number, WWN, EUI-64 and NGUID are
  dropped before writing. A failed read never renews `measured_at`.
- **Classification**: `raspberry_pi_health.py` publishes `system_disk_smart_status` (`ok`,
  `stale`, `failed`, `unsupported`, `missing`), `system_disk_smart_reason` and
  `system_disk_smart_available`. Values only with `ok`; otherwise the entities are unavailable,
  never zero. Neither the dashboard nor the MCP queries the disk.
- **Entities**: `sensor.raspberry_pi_system_disk_smart` (collection state, with reason,
  `measured_at`, `attempt_at` and validity), `sensor.raspberry_pi_system_disk_temperature`
  (NVMe composite temperature; not the CPU or the PMIC; `warning_threshold_c` /
  `critical_threshold_c` when the SSD reports them),
  `binary_sensor.raspberry_pi_system_disk_smart_critical` (a critical warning bit or failed
  SMART), `sensor.raspberry_pi_system_disk_media_errors` (media and data integrity errors, with
  `increased_since_last_valid` and `last_increase_at`; kept apart from USB and kernel errors),
  `sensor.raspberry_pi_system_disk_wear` (Percentage Used: wear, not space used),
  `sensor.raspberry_pi_system_disk_spare` (with `threshold_percent`) and the counters
  `_data_written` (TB), `_power_on_hours` and `_unsafe_shutdowns`. None of them raises a notice.
- **Fields**: those of the NVMe SMART/Health log (log page 02h). libnvme
  (`struct nvme_smart_log`) and smartctl JSON names: `critical_warning`; `temperature`
  (composite; the log holds kelvin and smartctl already gives °C); `avail_spare` =
  `available_spare`; `spare_thresh` = `available_spare_threshold`; `percent_used` =
  `percentage_used`; `data_units_written` (units of 512,000 bytes); `power_on_hours`;
  `unsafe_shutdowns`; `power_cycles`; `media_errors`; `num_err_log_entries`; `warning_temp_time`;
  `critical_comp_time`. The `critical_warning` bits (`enum nvme_smart_crit`) are decoded into the
  critical warning's `flags` attribute: `spare`, `temperature`, `degraded`, `media_read_only`,
  `volatile_memory_backup` and `pmr_read_only`; any bit above 5 becomes `reserved_bits`. The
  thermal thresholds (WCTEMP/CCTEMP) come from Identify Controller, not from this log.
- **Dashboard**: own section "Saúde do SSD (SMART)" / "SSD health (SMART)" on the Server tab,
  beside "System disk" (`row_span: 4`, measured in the browser at 1366, 1440 and 1920 px). In
  view: temperature (with 24 h), the critical warning with its bits, media errors (with the time
  of the last increase, once there is one) and wear; the collection state (its reason only when
  the read is not ok), spare and its threshold, data written, power-on hours and unsafe shutdowns
  are in the "SSD details (SMART)" card. On Health, the critical warning shows under "Needs
  attention" only while it is on.
- **Eva**: the nine entities are in the `ha_states_read` seed with `measured_at`; the broker uses
  that attribute as the measurement time (`age_basis=producer_collected_at`), never Home
  Assistant's last report.

First read (12/12/2026): SMART passed, 40 °C, 0 % wear, spare 100 % (threshold 10 %), 0 media
errors, about 0.11 TB written, 7 unsafe shutdowns, 9 power cycles. Limits of this SSD: it reports
no thermal threshold (WCTEMP/CCTEMP), so the dashboard shows no limit line. Power-on hours (6 h
after two days of continuous use) count only the controller's active time, so they are shown as a
counter, not as wall time. Temperature sensor 2 (46 °C) is not used.

## Install and roll back

Root operator `scripts/host-ssd-smart/install.py` (`prepare`, `apply`, `verify`, `rollback`),
one invocation per verb, with pinned hashes. `apply` installs the collector and both units, runs
the first read and enables the timer; `rollback` disables the timer and removes the files and
`ssd_smart.json`. Regressions: `scripts/host-ssd-smart/test_collect.py`,
`homeassistant/tests/test_system_disk_telemetry.py` (`SsdSmart`) and
`scripts/raspberry-mcp/ha-states/test_broker.py`.

Monitoring overview: [RASPBERRY_PI_SYSTEM_HEALTH.md](RASPBERRY_PI_SYSTEM_HEALTH.md).
