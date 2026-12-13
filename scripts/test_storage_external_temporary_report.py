import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import storage_external_temporary_report as report


class ExternalTemporaryMeasurementTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.checkout = self.root / "checkout"
        self.checkout.mkdir()
        self.scope = self.root / "external"
        self.scope.mkdir()
        self.candidate = self.scope / "eva-mcp-release.vertex"
        self.candidate.mkdir()
        self.file = self.candidate / "file"
        self.file.write_bytes(b"test" * 4096)

    def measurement(self, mounts=()):
        return report.Measurement(
            self.checkout, mounts=set(mounts), deadline=time.monotonic() + 5,
            filesystem=self.root,
        )

    def test_known_roots_use_allocated_bytes_without_following_symlinks(self):
        other = self.checkout / "large"
        other.write_bytes(b"x" * 65536)
        (self.candidate / "outside-link").symlink_to(self.checkout, target_is_directory=True)
        (self.scope / "eva-mcp-release.symlink").symlink_to(self.checkout, target_is_directory=True)
        (self.scope / "unknown-folder").mkdir()
        (self.scope / "unknown-folder" / "unmeasured").write_bytes(b"x" * 65536)
        os.link(self.file, self.candidate / "second-name")
        measurement = self.measurement()

        self.assertTrue(measurement.scan(self.scope, report.VAR_TMP_PREFIXES))
        self.assertEqual(len(measurement.candidates), 1)
        self.assertEqual(sum(measurement.candidates.values()),
                         (self.candidate.stat().st_blocks + self.file.stat().st_blocks) * 512)
        self.assertNotIn("vertex", str(measurement.candidates))

    def test_bind_mount_on_the_same_filesystem_is_excluded(self):
        bound = self.candidate / "bind-mount"
        bound.mkdir()
        (bound / "unmeasured").write_bytes(b"x" * 65536)
        self.assertEqual(bound.stat().st_dev, self.candidate.stat().st_dev)
        measurement = self.measurement({bound})
        self.assertFalse(measurement.scan(self.scope, report.VAR_TMP_PREFIXES))
        self.assertEqual(sum(measurement.candidates.values()),
                         (self.candidate.stat().st_blocks + self.file.stat().st_blocks) * 512)
        self.assertFalse(self.measurement({self.scope}).scan(self.scope, report.VAR_TMP_PREFIXES))

    def test_bound_or_checkout_and_symlinked_scope_are_incomplete(self):
        alias = self.root / "alias"
        alias.symlink_to(self.scope, target_is_directory=True)
        self.assertFalse(self.measurement().scan(alias, report.VAR_TMP_PREFIXES))
        self.assertFalse(self.measurement().scan(self.checkout, report.VAR_TMP_PREFIXES))
        with patch.object(report, "MAX_ENTRIES", 1):
            limited = self.measurement()
            self.assertFalse(limited.scan(self.scope, report.VAR_TMP_PREFIXES))
            self.assertEqual(limited.candidates, {})


class ExternalTemporaryHistoryTest(unittest.TestCase):
    scopes = ["var_tmp", "user_publish_cache"]
    now = 1_800_000_000
    candidates = {"a" * 24: report.REVIEW_BYTES}

    def test_alert_requires_same_footprint_on_two_observations_a_day_apart(self):
        first = report.summarize(self.candidates, self.scopes, self.scopes, None, self.now)
        self.assertEqual(first["reason"], "insufficient_history")
        before = report.summarize(self.candidates, self.scopes, self.scopes, first, self.now + report.DAY - 1)
        self.assertEqual(before["reason"], "insufficient_history")
        confirmed = report.summarize(self.candidates, self.scopes, self.scopes, before, self.now + report.DAY)
        self.assertEqual(confirmed["status"], "review_suggested")
        self.assertEqual(confirmed["reason"], "persistent_candidates")
        self.assertEqual(confirmed["persistent_allocated_bytes"], report.REVIEW_BYTES)

    def test_replaced_or_incomplete_candidates_start_new_history(self):
        first = report.summarize(self.candidates, self.scopes, self.scopes, None, self.now)
        replaced = {"b" * 24: report.REVIEW_BYTES}
        next_day = self.now + report.DAY
        result = report.summarize(replaced, self.scopes, self.scopes, first, next_day)
        self.assertEqual(result["reason"], "insufficient_history")
        partial = report.summarize(self.candidates, self.scopes[:1], self.scopes, first, next_day)
        self.assertEqual(partial["status"], "partial")
        self.assertEqual(partial["allocated_bytes"], report.REVIEW_BYTES)
        self.assertNotIn("history", partial)
        later = report.summarize(self.candidates, self.scopes, self.scopes, partial, next_day + report.DAY)
        self.assertEqual(later["reason"], "insufficient_history")

    def test_old_sample_and_missing_footprint_are_never_confirmation(self):
        first = report.summarize(self.candidates, self.scopes, self.scopes, None, self.now)
        beyond_gap = self.now + report.MAX_SAMPLE_GAP + 1
        stale = report.summarize(self.candidates, self.scopes, self.scopes, first, beyond_gap)
        self.assertEqual(stale["reason"], "insufficient_history")
        empty = report.summarize({}, self.scopes, self.scopes, first, self.now + report.DAY)
        self.assertEqual(empty["reason"], "no_threshold_hit")
        self.assertEqual(empty["candidate_count"], 0)


if __name__ == "__main__":
    unittest.main()
