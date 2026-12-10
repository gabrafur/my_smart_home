"""Regression for the passive host collector (PMIC parsing and kernel storage events)."""
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("collect", HERE / "collect.py")
collect = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collect)

# Shape of a real Raspberry Pi 5 reading (10/12/2026), shortened.
ADC = """ 3V7_WL_SW_A current(0)=0.00780744A
   3V3_SYS_A current(1)=0.14150990A
  VDD_CORE_A current(7)=2.56291000A
   3V3_SYS_V volt(9)=3.33137600V
  VDD_CORE_V volt(15)=0.88053640V
      HDMI_V volt(23)=5.12416000V
     EXT5V_V volt(24)=5.11210000V
      BATT_V volt(25)=0.00000000V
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


if __name__ == "__main__":
    unittest.main()
