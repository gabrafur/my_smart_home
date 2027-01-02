"""Regression for the passive host collector, including board FAN observations."""
import importlib.util
import json
import os
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("collect", HERE / "collect.py")
collect = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collect)

# Shape of a real Raspberry Pi 5 reading (10/12/2026), shortened; vcgencmd prints 8 decimals.
ADC = """ 3V7_WL_SW_A current(0)=0.0078A
   3V3_SYS_A current(1)=0.1415A
  VDD_CORE_A current(7)=2.56291A
   3V3_SYS_V volt(9)=3.3313V
  VDD_CORE_V volt(15)=0.88054V
      HDMI_V volt(23)=5.1241V
     EXT5V_V volt(24)=5.1121V
      BATT_V volt(25)=0.0000V
"""


def fake_vcgencmd(outputs):
    return lambda *args: outputs.get(args)


class Pmic(unittest.TestCase):
    def test_rails_input_voltage_and_temperature(self):
        with mock.patch.object(collect, "vcgencmd", fake_vcgencmd({
                ("pmic_read_adc",): ADC, ("measure_temp", "pmic"): "temp=55.9'C\n"})):
            result = collect.pmic()
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["ext5v_v"], 5.1121)
        self.assertEqual(result["temperature_c"], 55.9)
        self.assertEqual(result["rails"]["VDD_CORE"], {"current_a": 2.56291, "voltage_v": 0.88054})
        self.assertNotIn("EXT5V", result["rails"])
        self.assertNotIn("BATT", result["rails"])
        self.assertNotIn("input_power_w", json.dumps(result), "no input current: no input power")

    def test_unavailable_unsupported_and_missing_temperature_are_distinct(self):
        with mock.patch.object(collect, "vcgencmd", fake_vcgencmd({})):
            self.assertEqual(collect.pmic(), {"status": "failed", "reason": "pmic_read_adc_unavailable"})
        with mock.patch.object(collect, "vcgencmd", fake_vcgencmd({("pmic_read_adc",): "error=1\n"})):
            self.assertEqual(collect.pmic()["status"], "unsupported")
        with mock.patch.object(collect, "vcgencmd", fake_vcgencmd({("pmic_read_adc",): ADC})):
            result = collect.pmic()
        self.assertIsNone(result["temperature_c"])
        self.assertEqual(result["temperature_reason"], "measure_temp_pmic_unavailable")


class KernelStorage(unittest.TestCase):
    RECORDS = [
        "6,0,1000000,-;Booting Linux",
        "6,1,2000000,-;usb 2-1: reset SuperSpeed USB device number 2 using xhci-hcd",
        "6,2,2500000,-;usb 1-1: reset full-speed USB device number 3 using xhci-hcd",  # another port (Zigbee)
        "3,3,3000000,-;I/O error, dev sda, sector 2048 op 0x1:(WRITE) flags 0x800 phys_seg 1 prio class 2",
        "3,4,3100000,-;I/O error, dev sdb, sector 1 op 0x0:(READ)",  # another disk
        "4,5,4000000,-;sd 0:0:0:0: [sda] tag#3 uas_eh_abort_handler 0 uas-tag 1 inflight: CMD",
        "2,6,5000000,-;hwmon hwmon1: Undervoltage detected!",
        "6,7,6000000,-;usb 2-1: USB disconnect, device number 2",
    ]

    def run_with(self, records, port="2-1"):
        chunks = [r.encode() for r in records]

        def read(fd, size):
            if not chunks:
                raise BlockingIOError
            return chunks.pop(0)
        with tempfile.NamedTemporaryFile("w", delete=False) as uptime:
            uptime.write("10.00 5.00\n")
        real_open = open
        with mock.patch.object(collect, "system_disk", return_value=("sda", port)), \
                mock.patch.object(collect.os, "open", return_value=99), \
                mock.patch.object(collect.os, "close"), \
                mock.patch.object(collect.os, "read", side_effect=read), \
                mock.patch("builtins.open", lambda p, *a, **k: real_open(uptime.name if p == "/proc/uptime" else p, *a, **k)):
            try:
                return collect.kernel_storage()
            finally:
                os.unlink(uptime.name)

    def test_counts_only_the_system_disk_and_its_port(self):
        result = self.run_with(self.RECORDS)
        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["complete"])
        self.assertEqual(result["counts"], {"io_error": 1, "timeout": 1, "undervoltage": 1,
                                            "usb_reset": 1, "usb_disconnect": 1})
        self.assertEqual(result["last_seconds_ago"]["usb_reset"], 8)
        self.assertEqual(result["last_seconds_ago"]["io_error"], 7)

    def test_wrapped_ring_buffer_is_not_complete(self):
        result = self.run_with(["6,812,9000000,-;usb 2-1: reset SuperSpeed USB device number 2"])
        self.assertFalse(result["complete"])

    def test_disk_without_usb_has_no_usb_counters(self):
        result = self.run_with(self.RECORDS[:1], port=None)
        self.assertNotIn("usb_reset", result["counts"])

    def test_broken_part_never_stops_the_throttling_file(self):
        def boom():
            raise ValueError("x")
        self.assertEqual(collect.section(boom), {"status": "failed", "reason": "ValueError"})


class BoardFan(unittest.TestCase):
    BOOT = "a4ed31df-b808-4738-95e7-6c93bb758784"

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        board = root / "devices/platform/cooling_fan"
        self.hwmon = board / "hwmon/hwmon9"
        self.hwmon.mkdir(parents=True)
        (self.hwmon / "name").write_text("pwmfan\n")
        self.of_node = board / "of_node"
        self.of_node.mkdir()
        (self.of_node / "compatible").write_bytes(b"pwm-fan\0")
        (self.of_node / "cooling-levels").write_bytes(struct.pack(">5I", 0, 75, 125, 175, 250))
        self.thermal = root / "class/thermal/cooling_device7"
        self.thermal.mkdir(parents=True)
        (self.thermal / "type").write_text("pwm-fan\n")
        (self.thermal / "max_state").write_text("4\n")
        self.boot_id = root / "boot_id"
        self.boot_id.write_text(self.BOOT)
        self.target = root / "status.json"
        for key, value in {"SYS": str(root), "BOOT_ID_PATH": self.boot_id, "TARGET": str(self.target)}.items():
            patcher = mock.patch.object(collect, key, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def set_reading(self, rpm, pwm, stage, enable=1):
        for key, value in {"fan1_input": rpm, "pwm1": pwm, "pwm1_enable": enable}.items():
            (self.hwmon / key).write_text(f"{value}\n")
        (self.thermal / "cur_state").write_text(f"{stage}\n")

    def sample(self, uptime):
        with mock.patch.object(collect.time, "time", return_value=2_000_000 + uptime), \
                mock.patch.object(collect.time, "clock_gettime", return_value=uptime):
            reading = collect.board_fan()
        self.target.write_text(json.dumps({"board_fan": reading}))
        return reading

    def test_rotation_and_idle_are_measured_at_verified_stages(self):
        self.set_reading(3600, 125, 2)
        rotation = self.sample(100)
        self.assertEqual((rotation["status"], rotation["reason"], rotation["coverage"]),
                         ("spinning", "fan_rotation_measured", "complete"))
        self.assertEqual((rotation["rpm"], rotation["pwm_raw"], rotation["expected_pwm_raw"]), (3600, 125, 125))
        self.assertEqual((rotation["collected_at"], rotation["boot_at"]), (2_000_100.0, 2_000_000.0))
        self.assertNotIn("demand_without_rpm_seconds", rotation)
        self.set_reading(0, 0, 0)
        idle = self.sample(160)
        self.assertEqual((idle["status"], idle["rpm"]), ("idle", 0))
        self.assertNotIn("_continuity", idle)

    def test_inconsistent_or_missing_source_preserves_unknown(self):
        for pwm, stage, enable in [(125, 1, 1), (75, 1, 0), (0, 2, 1), (300, 2, 1)]:
            self.set_reading(0, pwm, stage, enable)
            sample = self.sample(100)
            self.assertEqual((sample["status"], sample["reason"], sample["coverage"]),
                             ("unknown", "demand_unconfirmed", "partial"))
            self.assertIsNone(sample["valid_samples"])
        (self.hwmon / "fan1_input").unlink()
        self.assertEqual(self.sample(160)["reason"], "tachometer_unavailable")
        (self.of_node / "compatible").write_bytes(b"wrong-driver\0")
        sample = self.sample(220)
        self.assertEqual((sample["status"], sample["coverage"], sample["collected_at"]),
                         ("unknown", "unavailable", 2_000_220.0))

    def test_sustained_requires_three_same_boot_consecutive_samples_and_two_minutes(self):
        self.set_reading(0, 75, 1)
        expected = [(100, "no_rpm_with_demand", 1, 0), (158, "no_rpm_with_demand", 2, 58),
                    (217, "no_rpm_with_demand", 3, 117), (278, "sustained_no_rpm_with_demand", 4, 178)]
        for at, state, count, duration in expected:
            sample = self.sample(at)
            self.assertEqual((sample["status"], sample["valid_samples"], sample["demand_without_rpm_seconds"]),
                             (state, count, duration))
        self.assertEqual(self.sample(400)["valid_samples"], 1, "a gap breaks the run")
        self.set_reading(2377, 75, 1)
        self.sample(460)
        self.set_reading(0, 75, 1)
        self.assertEqual(self.sample(520)["valid_samples"], 1, "measured rotation breaks the run")
        self.boot_id.write_text("d4ed31df-b808-4738-95e7-6c93bb758781")
        self.assertEqual(self.sample(580)["valid_samples"], 1, "even plausible gap cannot cross boots")
        self.boot_id.unlink()
        unread_boot = self.sample(640)
        self.assertEqual(unread_boot["reason"], "zero_rpm_with_demand_boot_unconfirmed")
        self.assertNotIn("demand_without_rpm_seconds", unread_boot)

    def test_ambiguous_cooling_device_never_proves_demand(self):
        duplicate = self.thermal.parent / "cooling_device8"
        duplicate.mkdir()
        (duplicate / "type").write_text("pwm-fan\n")
        self.set_reading(0, 75, 1)
        self.assertEqual(self.sample(100)["status"], "unknown")
        self.set_reading(3400, 75, 1)
        rotating = self.sample(160)
        self.assertEqual((rotating["status"], rotating["coverage"]), ("spinning", "partial"))

    def test_recovery_needs_rotation_under_verified_demand_on_same_boot(self):
        self.set_reading(0, 125, 2)
        for at in (100, 160, 220):
            sample = self.sample(at)
        self.assertTrue(sample["recovery_pending"])
        self.set_reading(0, 0, 0)
        idle = self.sample(280)
        self.assertEqual((idle["status"], idle["demand"], idle["recovery_pending"]), ("idle", "idle", True))
        self.set_reading(1000, 125, 1)
        partial = self.sample(340)
        self.assertEqual((partial["status"], partial["demand"], partial["recovery_pending"]),
                         ("spinning", "unknown", True))
        (self.hwmon / "fan1_input").unlink()
        unavailable = self.sample(400)
        self.assertEqual((unavailable["status"], unavailable["recovery_pending"]), ("unknown", True))
        self.set_reading(1500, 75, 1)
        recovered = self.sample(460)
        self.assertEqual((recovered["status"], recovered["demand"], recovered["recovery_pending"]),
                         ("spinning", "active", False))
        self.set_reading(0, 75, 1)
        for at in (520, 580, 640):
            sample = self.sample(at)
        self.assertTrue(sample["recovery_pending"])
        self.boot_id.write_text("d4ed31df-b808-4738-95e7-6c93bb758781")
        after_boot = self.sample(30)
        self.assertEqual((after_boot["status"], after_boot["valid_samples"], after_boot["recovery_pending"]),
                         ("no_rpm_with_demand", 1, False))


class ProjectsMcp(unittest.TestCase):
    def output(self, states=None, omitted=()):
        states = states or {}
        blocks = []
        for role, unit in collect.PROJECTS_MCP_UNITS.items():
            if role in omitted:
                continue
            active, unit_file = states.get(role, ("active", "enabled"))
            blocks.append(f"Id={unit}\nLoadState=loaded\nActiveState={active}\nUnitFileState={unit_file}\n")
        return "\n".join(blocks).encode("ascii")

    def read(self, output, returncode=0):
        with mock.patch.object(collect.subprocess, "run",
                               return_value=subprocess.CompletedProcess([], returncode, stdout=output)) as run:
            response = collect.projects_mcp()
        expected = ["/usr/bin/systemctl", "--system", "--no-ask-password", "--no-pager", "show",
                    "--property=Id", "--property=LoadState", "--property=ActiveState",
                    "--property=UnitFileState", *collect.PROJECTS_MCP_UNITS.values()]
        run.assert_called_once()
        self.assertEqual(run.call_args.args, (expected,))
        self.assertEqual(run.call_args.kwargs["timeout"], 2)
        self.assertEqual(response["coverage"], "systemd_units_only")
        self.assertRegex(response["collected_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+00:00$")
        return response

    def test_fixed_unit_shape_and_active_transport_units(self):
        response = self.read(self.output())
        self.assertEqual(set(response), {"status", "reason", "collected_at", "coverage", *collect.PROJECTS_MCP_UNITS})
        self.assertEqual(response["status"], "units_active")
        self.assertTrue(all(response[role] == "active" for role in collect.PROJECTS_MCP_UNITS))

    def test_optional_disabled_and_required_failure_are_distinct(self):
        states = {"claude": ("inactive", "disabled"), "local": ("inactive", "masked")}
        disabled = self.read(self.output(states))
        self.assertEqual((disabled["status"], disabled["claude"], disabled["local"]),
                         ("units_active", "disabled", "disabled"))
        states.update(socket=("inactive", "disabled"), chatgpt=("failed", "enabled"))
        failed = self.read(self.output(states))
        self.assertEqual((failed["status"], failed["socket"], failed["chatgpt"]), ("attention", "inactive", "failed"))

    def test_missing_duplicate_unknown_and_oversized_return_partial_coverage(self):
        states = {"local": ("PRIVATE_PAYLOAD", "enabled"), "chatgpt": ("activating", "enabled")}
        output = self.output(states, omitted=("claude",))
        output += b"\n" + self.output(omitted=("claude", "chatgpt", "local"))
        partial = self.read(output, returncode=1)
        self.assertEqual((partial["status"], partial["chatgpt"], partial["claude"], partial["local"], partial["socket"]),
                         ("partial", "activating", "unknown", "unknown", "unknown"))
        self.assertNotIn("PRIVATE_PAYLOAD", json.dumps(partial))
        too_large = self.read(b"a" * (collect.PROJECTS_MCP_OUTPUT_BYTES + 1))
        self.assertEqual(too_large["status"], "partial")
        self.assertTrue(all(too_large[role] == "unknown" for role in collect.PROJECTS_MCP_UNITS))

    def test_systemctl_timeout_does_not_stop_the_collector(self):
        with mock.patch.object(collect.subprocess, "run", side_effect=subprocess.TimeoutExpired("systemctl", 2)):
            response = collect.section(collect.projects_mcp)
        self.assertEqual((response["status"], response["reason"]), ("partial", "unit_state_unconfirmed"))


class HostPackages(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (self.root / "run").mkdir()
        (self.root / "version").write_text("G_DIETPI_VERSION_CORE=10\nG_DIETPI_VERSION_SUB=10\nG_DIETPI_VERSION_RC=2\nG_GITOWNER='PRIVATE'\n")
        for name, value in {"DIETPI_RUN": "run", "DIETPI_VERSION": "version", "REBOOT_REQUIRED": "reboot"}.items():
            self.enterContext(mock.patch.object(collect, name, str(self.root / value)))
        self.enterContext(mock.patch.object(collect.time, "clock_gettime", return_value=86_400))

    def marker(self, text, seconds=3600):
        path, at = self.root / "run/.apt_updates", collect.time.time() - seconds
        path.write_text(text)
        os.utime(path, (at, at))

    def test_waiting_packages_version_and_restart(self):
        self.marker("2\n")
        (self.root / "reboot").touch()
        result = collect.host_packages()
        self.assertEqual((result["status"], result["pending"], result["dietpi"], result["reboot_required"]), ("ok", 2, "10.10.2", True))
        self.assertNotIn("PRIVATE", json.dumps(result))

    def test_no_marker_is_never_a_zero_and_an_old_one_never_gets_younger(self):
        result = collect.host_packages()
        self.assertEqual((result["status"], result["reason"], result["pending"]), ("partial", "package_marker_absent", None))
        self.marker("2\n", 49 * 3600)
        result = collect.host_packages()
        self.assertEqual((result["status"], result["reason"], result["pending"]), ("partial", "package_check_stale", None))

    def test_a_dietpi_version_waiting_hides_the_package_count(self):
        (self.root / "run/.update_available").write_text("10.11.0\n")
        result = collect.host_packages()
        self.assertEqual((result["dietpi_available"], result["pending"], result["reason"]), ("10.11.0", None, "package_count_deferred"))
        # The old marker stays behind when DietPi stops at its own update.
        self.marker("2\n", 49 * 3600)
        result = collect.host_packages()
        self.assertEqual((result["pending"], result["reason"]), (None, "package_count_deferred"))
        self.marker("many", 49 * 3600)
        self.assertEqual(collect.host_packages()["reason"], "package_count_unread")
        # An offer older than the count explains nothing, and a recent count still counts.
        self.marker("2\n", 49 * 3600)
        before = collect.time.time() - 50 * 3600
        os.utime(self.root / "run/.update_available", (before, before))
        self.assertEqual(collect.host_packages()["reason"], "package_check_stale")
        self.marker("2\n")
        self.assertEqual(collect.host_packages()["pending"], 2)
        (self.root / "run/.update_available").unlink()
        self.marker("many")
        self.assertIsNone(collect.host_packages()["pending"])


class UpgradeCollector(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("install_collect", HERE / "install.py")
        cls.install = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.install)

    def test_installer_pins_the_current_files(self):
        for name in self.install.FILES:
            self.install.source(name)

    def test_unit_uses_locked_dedicated_account_with_existing_confinement(self):
        service = (HERE / self.install.SERVICE).read_text()
        for setting in ("User=raspberry-throttling", "Group=raspberry-throttling", "RemoveIPC=yes",
                        "ProtectSystem=strict", "ProtectHome=yes", "PrivateNetwork=yes",
                        "RestrictAddressFamilies=AF_UNIX", "NoNewPrivileges=yes", "SupplementaryGroups=video"):
            self.assertIn("\n" + setting + "\n", service)
        self.assertNotIn("DynamicUser=yes", service)

    def test_account_is_created_locked_without_home_and_requires_private_group(self):
        install = self.install
        account = mock.Mock(pw_uid=995, pw_gid=995, pw_dir="/nonexistent", pw_shell="/usr/sbin/nologin")
        group = mock.Mock(gr_gid=995, gr_mem=[])
        created = subprocess.CompletedProcess([], 0, stdout="")
        locked = subprocess.CompletedProcess([], 0, stdout="raspberry-throttling L")
        with mock.patch.object(install.pwd, "getpwnam", side_effect=[KeyError(), account, account]), \
                mock.patch.object(install.grp, "getgrnam", return_value=group), \
                mock.patch.object(install.os, "getgrouplist", side_effect=[[995], [995, 27]]), \
                mock.patch.object(install, "run", side_effect=[created, locked]) as run:
            install.ensure_account()
            self.assertEqual(run.call_args_list, [
                mock.call("/usr/sbin/useradd", "--system", "--user-group", "--no-create-home", "--no-log-init",
                          "--home-dir", "/nonexistent", "--shell", "/usr/sbin/nologin", install.ACCOUNT),
                mock.call("/usr/bin/passwd", "-S", install.ACCOUNT),
            ])
            with self.assertRaisesRegex(AssertionError, "collector_account_identity_unexpected"):
                install.ensure_account()

    def test_upgrade_and_rollback_compare_both_before_images_and_preserve_timer(self):
        install = self.install
        fan_before = b"# previous verified collector\n"
        candidate = b"# projects MCP collector\n"
        old_service, new_service = b"[Service]\nDynamicUser=yes\n", b"[Service]\nUser=raspberry-throttling\n"
        timer = b"[Timer]\nOnUnitActiveSec=60\n"
        for baseline_collector in (fan_before, candidate):
            with self.subTest(transitional=baseline_collector == candidate), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                staged = root / "staged"
                staged.mkdir()
                expected = {install.COLLECTOR: candidate, install.SERVICE: new_service, install.TIMER: timer}
                before = {install.COLLECTOR: baseline_collector, install.SERVICE: old_service, install.TIMER: timer}
                files = {name: (root / name, install.sha(body)) for name, body in expected.items()}
                for name, (target, _) in files.items():
                    target.write_bytes(before[name])
                    (staged / name).write_bytes(expected[name])
                older = staged / "collect.py.before-projects-mcp"
                older.write_bytes(fan_before)
                baseline_pins = {install.COLLECTOR: {install.sha(fan_before), install.sha(candidate)},
                                 install.SERVICE: {install.sha(old_service)}}
                with mock.patch.object(install, "HERE", staged), mock.patch.object(install, "FILES", files), \
                        mock.patch.object(install, "BASELINE_SHA256", baseline_pins), \
                        mock.patch.object(install, "installed", lambda path: path.read_bytes()), \
                        mock.patch.object(install.os, "geteuid", return_value=0), mock.patch.object(install.os, "chown"), \
                        mock.patch.object(install, "ensure_account") as account, \
                        mock.patch.object(install, "run", return_value=subprocess.CompletedProcess([], 0)) as run:
                    with self.assertRaisesRegex(AssertionError, "missing_rollback_evidence"):
                        install.rollback()
                    self.assertEqual(install.upgrade()["state"], "pending_native_sample")
                    self.assertEqual({name: target.read_bytes() for name, (target, _) in files.items()}, expected)
                    for name, image in install.BEFORE_IMAGES.items():
                        self.assertEqual((staged / image).read_bytes(), before[name])
                    self.assertEqual(older.read_bytes(), fan_before)
                    files[install.SERVICE][0].write_bytes(b"# unrelated service edit")
                    with self.assertRaisesRegex(AssertionError, "compare_changed_"):
                        install.rollback()
                    self.assertEqual(files[install.COLLECTOR][0].read_bytes(), candidate)
                    files[install.SERVICE][0].write_bytes(new_service)
                    self.assertEqual(install.rollback()["state"], "restored_previous_pending_native_sample")
                    self.assertEqual({name: target.read_bytes() for name, (target, _) in files.items()}, before)
                    self.assertEqual(run.call_args_list, [mock.call("/usr/bin/systemctl", "daemon-reload")] * 2)
                    account.assert_called_once()


if __name__ == "__main__":
    unittest.main()
