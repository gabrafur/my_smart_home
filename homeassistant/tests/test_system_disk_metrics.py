"""System disk and power supply facts published by raspberry_pi_health.py (SSD migration, 10/12/2026)."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


MODULE_PATH = Path(__file__).parents[1] / "tools" / "raspberry_pi_health.py"
SPEC = importlib.util.spec_from_file_location("raspberry_pi_health_system_disk", MODULE_PATH)
assert SPEC and SPEC.loader
HEALTH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(HEALTH)

CONFIG_LINE = "1132 1123 {dev} /mnt/data/docker/homeassistant /config rw,noatime - ext4 /dev/root rw\n"
USB_SDA2 = "devices/platform/axi/1f00200000.usb/xhci-hcd.0/usb2/2-1/2-1:1.0/host0/target0:0:0/0:0:0:0/block/sda/sda2"
MMC_P2 = "devices/platform/soc/1000fff000.mmc/mmc_host/mmc0/mmc0:aaaa/block/mmcblk0/mmcblk0p2"


class SystemDiskTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.sys = self.root / "sys"
        (self.sys / "dev" / "block").mkdir(parents=True)
        self.mountinfo = self.root / "mountinfo"

    def partition(self, target, major_minor, model_file="model", model="SNV3S500G      ", rotational="0"):
        real = self.sys / target
        real.mkdir(parents=True)
        (real / "partition").write_text("2\n")
        disk = real.parent
        (disk / "device").mkdir()
        (disk / "device" / model_file).write_text(model + "\n")
        (disk / "queue").mkdir()
        (disk / "queue" / "rotational").write_text(rotational + "\n")
        (self.sys / "dev" / "block" / major_minor).symlink_to(real)

    def collect(self):
        with patch.object(HEALTH, "SYS_ROOT", self.sys), patch.object(HEALTH, "MOUNTINFO_PATH", self.mountinfo), \
             patch.object(HEALTH, "CONFIG_PATH", Path("/config")):
            return HEALTH.system_disk_metrics()

    def test_usb_ssd_holding_config_is_the_system_disk(self):
        self.partition(USB_SDA2, "8:2")
        self.mountinfo.write_text("22 1 179:2 / / rw - ext4 /dev/root rw\n" + CONFIG_LINE.format(dev="8:2"))
        self.assertEqual(self.collect(), {
            "system_disk_status": "identified", "system_disk_reason": None, "system_disk_device": "sda",
            "system_disk_media": "usb_ssd", "system_disk_model": "SNV3S500G"})

    def test_rollback_to_the_sd_card_is_reported_as_sd_card(self):
        self.partition(MMC_P2, "179:2", model_file="name", model="SN64G")
        self.mountinfo.write_text(CONFIG_LINE.format(dev="179:2"))
        metrics = self.collect()
        self.assertEqual((metrics["system_disk_device"], metrics["system_disk_media"], metrics["system_disk_model"]),
                         ("mmcblk0", "sd_card", "SN64G"))

    def test_spinning_usb_disk_is_not_called_an_ssd(self):
        self.partition(USB_SDA2, "8:2", rotational="1")
        self.mountinfo.write_text(CONFIG_LINE.format(dev="8:2"))
        self.assertEqual(self.collect()["system_disk_media"], "usb_disk")

    def test_unidentified_disk_carries_the_concrete_reason(self):
        self.assertEqual(self.collect()["system_disk_reason"], "mountinfo_unreadable")
        self.mountinfo.write_text("22 1 179:2 / / rw - ext4 /dev/root rw\n")
        self.assertEqual(self.collect()["system_disk_reason"], "config_mount_not_found")
        self.mountinfo.write_text(CONFIG_LINE.format(dev="8:2"))
        metrics = self.collect()
        self.assertEqual((metrics["system_disk_status"], metrics["system_disk_reason"], metrics["system_disk_device"]),
                         ("unidentified", "block_device_unresolved", None))


class PowerSupplyTests(unittest.TestCase):
    def collect(self, values):
        with tempfile.TemporaryDirectory() as directory:
            power = Path(directory) / "firmware" / "devicetree" / "base" / "chosen" / "power"
            power.mkdir(parents=True)
            for name, value in values.items():
                (power / name).write_bytes(value.to_bytes(4, "big"))
            with patch.object(HEALTH, "SYS_ROOT", Path(directory)):
                return HEALTH.power_supply_metrics()

    def test_official_supply_negotiates_5a(self):
        metrics = self.collect({"max_current": 5000, "usb_over_current_detected": 0, "sd_overcurrent": 0})
        self.assertEqual((metrics["power_supply_status"], metrics["power_supply_reason"]), ("full", None))
        self.assertEqual(metrics["power_supply_max_current_ma"], 5000)

    def test_weak_supply_limits_usb_and_warns(self):
        metrics = self.collect({"max_current": 900})
        self.assertEqual(metrics["power_supply_status"], "limited")
        self.assertEqual(metrics["power_supply_reason"], "supply_below_5a_usb_ports_limited_to_600ma")
        health, issues = HEALTH.health_from(metrics)
        self.assertEqual(health, "warning")
        self.assertIn("power supply negotiated 900 mA (below 5000)", issues)

    def test_missing_device_tree_is_unknown_not_healthy(self):
        metrics = self.collect({})
        self.assertEqual((metrics["power_supply_status"], metrics["power_supply_reason"]),
                         ("unknown", "device_tree_power_unavailable"))
        self.assertIsNone(metrics["power_supply_max_current_ma"])

    def test_over_current_flag_warns(self):
        metrics = self.collect({"max_current": 5000, "usb_over_current_detected": 1})
        self.assertEqual(HEALTH.health_from(metrics)[0], "warning")


if __name__ == "__main__":
    unittest.main()
