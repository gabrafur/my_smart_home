import configparser, pathlib, unittest

HERE = pathlib.Path(__file__).resolve().parent
UNITS = ("raspberry-mcp-collect", "raspberry-procmon", "raspberry-eva-notice-transport", "raspberry-host-heartbeat")


def service(unit):
    parser = configparser.ConfigParser(strict=True, interpolation=None)
    parser.optionxform = str
    parser.read_string((HERE / f"{unit}.conf").read_text())
    return dict(parser["Service"])


class MaintenanceIoBudget(unittest.TestCase):
    def test_only_startup_budget_and_io_class_change(self):
        for unit in UNITS:
            values = service(unit)
            self.assertEqual(values["TimeoutStartSec"], "45")
            self.assertLessEqual(set(values), {"TimeoutStartSec", "IOSchedulingClass", "IOSchedulingPriority"})

    def test_idle_observers_become_lowest_best_effort(self):
        for unit in ("raspberry-mcp-collect", "raspberry-eva-notice-transport"):
            self.assertEqual(service(unit)["IOSchedulingClass"], "best-effort")
            self.assertEqual(service(unit)["IOSchedulingPriority"], "7")
        for unit in ("raspberry-procmon", "raspberry-host-heartbeat"):
            self.assertNotIn("IOSchedulingClass", service(unit))

    def test_budget_stays_below_the_shortest_timer(self):
        # Timers fire every 50-60 s; the start budget must end before the next cycle.
        for unit in UNITS:
            self.assertLess(int(service(unit)["TimeoutStartSec"]), 50)


if __name__ == "__main__":
    unittest.main()
