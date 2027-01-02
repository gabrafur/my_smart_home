import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import storage_unused_report as report

DAY = 86_400


class UnusedFilesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.now = time.time()

    def folder(self, path, days, size=16_384):
        target = self.root / path
        target.mkdir(parents=True)
        file = target / "file"
        file.write_bytes(b"x" * size)
        os.utime(file, (self.now - days * DAY,) * 2)
        return target

    def collect(self, cwds=(), units=""):
        return report.collect(self.root, self.now, (set(cwds), units))

    def counts(self, **usage):
        return {name: group["count"] for name, group in self.collect(**usage)["groups"].items()}

    def test_only_idle_leftovers_with_a_task_suffix_count(self):
        self.folder("home/a/lotes-2612", 8)
        self.folder("home/a/revisao.Ab12Cd34", 9)
        self.folder("home/a/recente-2912", 2)
        self.folder("home/a/projetos", 90)
        self.folder("home/a/fotos da familia", 900)
        self.folder("home/a/.config-2212", 90)
        self.folder("var/lib/raspberry-icloud-20261025-r2", 40)
        self.folder("var/lib/raspberry-procmon-20261220", 10)
        self.folder("var/lib/raspberry-vault", 90)
        self.folder("var/lib/docker", 90)
        self.assertEqual(self.counts(), {"work_folders": 2, "install_leftovers": 1, "download_cache": 0, "trash": 0})

    def test_a_folder_in_use_never_counts(self):
        work = self.folder("home/a/lotes-2612", 30)
        install = self.folder("var/lib/raspberry-x-20261025", 90)
        self.assertEqual(self.counts()["work_folders"], 1)
        self.assertEqual(self.counts(cwds=[f"{work}/sub"])["work_folders"], 0)
        self.assertEqual(self.counts(units=f"ExecStart=/bin/run {install}/start")["install_leftovers"], 0)

    def test_links_are_not_followed_and_nothing_is_changed_or_named(self):
        work = self.folder("home/a/lotes-2612", 30)
        big = self.folder("home/a/privado", 30, 4_000_000)
        (work / "link").symlink_to(big, target_is_directory=True)
        os.utime(work / "link", (self.now - 30 * DAY,) * 2, follow_symlinks=False)
        before = sorted(str(path) for path in self.root.rglob("*"))
        value = self.collect()
        self.assertLess(value["groups"]["work_folders"]["bytes"], 1_000_000)
        self.assertNotIn("lotes", json.dumps(value))
        self.assertEqual(before, sorted(str(path) for path in self.root.rglob("*")))

    def test_what_cannot_be_read_makes_the_report_partial(self):
        self.folder("home/a/lotes-2612", 30)
        self.assertTrue(self.collect()["complete"])
        real = os.scandir
        for blocked in ("home", "home/a", "var/lib", "home/a/.npm", ""):
            def scandir(path, blocked=self.root / blocked):
                if not blocked.name or Path(path) == blocked or blocked == self.root:
                    raise PermissionError
                return real(path)
            with mock.patch.object(report.os, "scandir", scandir):
                self.assertFalse(self.collect()["complete"], blocked)
        refused = []
        with mock.patch.object(report.os, "readlink", side_effect=PermissionError):
            report.in_use(lambda: refused.append(1), units=())
        self.assertTrue(refused)
        units = self.root / "units"
        (units / "x.wants").mkdir(parents=True)

        def walk(path, blocked=units / "x.wants"):
            if Path(path) == blocked:
                raise PermissionError
            return real(path)
        for path, times in ((units, 1), (self.root / "none", 0)):
            refused.clear()
            with mock.patch.object(os, "scandir", walk):
                report.in_use(lambda: refused.append(1), proc=self.root / "none", units=(path,))
            self.assertEqual(len(refused), times)

    def test_a_unit_too_large_to_read_is_a_refusal(self):
        units, refused = self.root / "large-units", []
        units.mkdir()
        (units / "small.service").write_text("ExecStart=/home/x/one")
        (units / "large.service").write_bytes(b"x" * 262_144)
        text = report.in_use(lambda: refused.append(1), proc=self.root / "none", units=(units,))[1]
        self.assertEqual((text, len(refused)), ("ExecStart=/home/x/one", 1))

    def test_the_walk_repeats_once_a_day(self):
        status = self.root / "status.json"
        self.assertIsNone(report.recent(status, self.now))
        value = self.collect()
        status.write_text(json.dumps({"unused_files": value}))
        observed = report.datetime.fromisoformat(value["observed_at"]).timestamp()
        self.assertEqual(report.recent(status, observed + 3600), value)
        self.assertIsNone(report.recent(status, observed + DAY))


if __name__ == "__main__":
    unittest.main()
