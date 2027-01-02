"""Git, offsite copy and tested restoration stay three separate results."""

from __future__ import annotations

import importlib.util
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).parents[1]
SCRIPT = ROOT / "tools" / "backup_results_status.py"
SPEC = importlib.util.spec_from_file_location("backup_results_status", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)
NOW = datetime(2026, 11, 20, 12, tzinfo=timezone.utc)


class BackupResultsStatusTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.git = base / "git"
        self.offsite = base / "offsite"
        self.original = dict(MODULE.SOURCES)
        MODULE.SOURCES.update(git=self.git, offsite=self.offsite)

    def tearDown(self) -> None:
        MODULE.SOURCES.clear()
        MODULE.SOURCES.update(self.original)
        self.tmp.cleanup()

    def test_git_success_is_confirmed_with_age_and_freshness(self) -> None:
        self.git.write_text("request_id=x\nstatus=success\nexit_code=0\nreason=none\nfinished_at=2026-11-20T04:00:06Z\n")
        row = MODULE.result("git", NOW)
        self.assertEqual(row["state"], "confirmed")
        self.assertEqual(row["last_attempt_at"], row["last_confirmed_at"])
        self.assertEqual(row["age_seconds"], 8 * 3600 - 6)
        self.assertEqual(row["freshness"], "fresh")
        self.assertNotIn("request_id", row)

    def test_git_deferral_is_a_dated_attempt_only(self):
        receipt = "status=deferred exit_code=75 reason=validation_busy finished_at=2026-11-20T04:00:06Z"
        self.git.write_text(receipt)
        row = MODULE.result("git", NOW)
        self.assertEqual((row["state"], row["reason"], row["last_confirmed_at"]), ("deferred", "validation_busy", None))
        self.assertEqual(row["age_seconds"], 8 * 3600 - 6)
        self.offsite.write_text(receipt)
        self.assertEqual(MODULE.result("offsite", NOW)["state"], "unknown")
        for invalid in (receipt.replace("75", "0"), receipt.replace("validation_busy", "none")):
            self.git.write_text(invalid)
            self.assertEqual(MODULE.result("git", NOW)["state"], "unknown")

    def test_deferral_is_visible_and_localized(self):
        try:
            import jinja2
        except ImportError:
            self.skipTest("Requires the Home Assistant template dependencies")
        env = jinja2.Environment(loader=jinja2.FileSystemLoader(ROOT / "custom_templates"),
                                 undefined=jinja2.StrictUndefined)
        env.globals.update(is_state=lambda entity, _: not entity.endswith("_git"),
                           state_attr=lambda *_: "validation_busy")
        render = env.get_template("backup.jinja").module.backup_notes
        for lang, title, reason in (("pt_backup", "Cópia no GitHub · adiada", "Aguardando validação"),
                                    ("en", "GitHub copy · deferred", "Waiting for validation")):
            text = render(lang)
            self.assertEqual(text.strip(), "**GitHub** · " + reason)
            dashboard = (ROOT / "dashboards" / ("en" if lang == "en" else "") / "sistema.yaml").read_text()
            self.assertIn(title, dashboard)
            self.assertIn(f"backup_notes('{lang}')", dashboard)
            self.assertEqual(dashboard.count("- deferred"), 3)
            self.assertEqual(dashboard.count("state: deferred"), 1)
            self.assertNotIn("name: VPN", dashboard)
            self.assertEqual(dashboard.count("name: Tailscale ·"), 4)
            self.assertEqual(dashboard.count("name: ZeroTier ·"), 4)

    def test_failure_keeps_attempt_without_inventing_a_confirmation(self) -> None:
        self.git.write_text("status=failed\nreason=validation_failed\nfinished_at=2026-11-18T04:00:06Z\n")
        row = MODULE.result("git", NOW)
        self.assertEqual((row["state"], row["reason"], row["last_confirmed_at"]), ("failed", "validation_failed", None))
        self.assertEqual(row["freshness"], "stale")

    def test_offsite_needs_remote_verification_to_count_as_confirmed(self) -> None:
        line = "host-update stage=offsite-backup status=success finished_at=2026-11-20T04:02:35Z reason=completed remote_verified={}"
        self.offsite.write_text(line.format("true"))
        self.assertEqual(MODULE.result("offsite", NOW)["state"], "confirmed")
        self.offsite.write_text(line.format("false"))
        row = MODULE.result("offsite", NOW)
        self.assertEqual((row["state"], row["last_confirmed_at"]), ("unconfirmed", None))

    def test_restore_is_unknown_never_implied_by_backup_success(self) -> None:
        self.git.write_text("status=success\nfinished_at=2026-11-20T04:00:06Z\n")
        row = MODULE.result("restore", NOW)
        self.assertEqual((row["state"], row["reason"], row["freshness"]), ("unknown", "no_restore_evidence", "unknown"))

    def test_restore_test_follows_its_monthly_cadence_not_the_nightly_window(self) -> None:
        # 11/12/2026: the nightly cycle runs the isolated restore test every 28 days; 26 h kept it amber.
        receipt = self.offsite.with_name("offsite-restore-test-last")
        receipt.write_text(f"finished_at={(NOW - timedelta(days=31)).isoformat()} status=success components=13")
        row = MODULE.result("restore", NOW)
        self.assertEqual((row["state"], row["reason"], row["freshness"]),
                         ("unconfirmed", "restore_bundle_unidentified", "fresh"))
        self.assertEqual(row["last_confirmed_at"], (NOW - timedelta(days=31)).isoformat())
        receipt.write_text(f"finished_at={(NOW - timedelta(days=33)).isoformat()} status=success components=13")
        self.assertEqual(MODULE.result("restore", NOW)["freshness"], "stale")
        self.git.write_text(f"status=success\nfinished_at={(NOW - timedelta(days=2)).isoformat()}\n")
        self.assertEqual(MODULE.result("git", NOW)["freshness"], "stale")

    def test_offsite_failure_keeps_the_previous_verified_copy(self) -> None:
        self.offsite.write_text("status=failed reason=authentication_or_access finished_at=2026-11-20T05:00:00Z")
        self.offsite.with_name("offsite-backup-last-success").write_text(
            "status=success finished_at=2026-11-19T05:00:00Z backup_timestamp=2026-11-19T04:58:00Z "
            "capture_verified=true remote_verified=true protected=true"
        )
        row = MODULE.result("offsite", NOW)
        self.assertEqual(row["state"], "failed")
        self.assertEqual(row["last_confirmed_at"], "2026-11-19T05:00:00+00:00")

    def test_newer_independent_copy_preserves_the_failed_worker_receipt(self) -> None:
        failed = "status=failed finished_at=2026-11-20T04:13:58Z reason=unknown_failure"
        self.offsite.write_text(failed)
        receipt = self.offsite.with_name("offsite-backup-last-success")
        proof = ("status=success finished_at=2026-11-20T10:44:01Z backup_timestamp=2026-11-20T10:43:36Z "
                 "capture_verified=true remote_verified=true protected=true components=13 "
                 "bundle_capture_at=2026-11-20T10:42:32Z bundle_sha256=" + "a" * 64)
        receipt.write_text(proof)
        row = MODULE.result("offsite", NOW)
        self.assertEqual((row["state"], row["reason"]), ("confirmed", "verified_separate_copy"))
        self.assertEqual(row["last_attempt_at"], row["last_confirmed_at"])
        self.assertEqual(self.offsite.read_text(), failed)
        receipt.write_text(proof.replace("components=13", "components=14"))
        self.assertEqual(MODULE.result("offsite", NOW)["reason"], "verified_separate_copy")
        for invalid in (proof.replace("10:42", "04:01"), proof.replace("10:42", "10:44"),
                        proof.replace("13 ", "12 "), proof[:-1], proof.replace("protected=true", "protected=false")):
            receipt.write_text(invalid)
            self.assertEqual(MODULE.result("offsite", NOW)["state"], "failed")

    def test_restore_uses_only_the_last_explicit_test(self) -> None:
        receipt = self.offsite.with_name("offsite-restore-test-last")
        receipt.write_text("status=success components=13 finished_at=2026-11-20T05:00:00Z")
        self.assertEqual(MODULE.result("restore", NOW)["state"], "unconfirmed")
        receipt.write_text("status=failed error_class=eacces finished_at=2026-11-20T06:00:00Z")
        row = MODULE.result("restore", NOW)
        self.assertEqual(row["state"], "failed")
        self.assertEqual(row["reason"], "isolated_restore_test_failed")
        self.assertIsNone(row["last_confirmed_at"])

    def test_restore_confirms_only_the_latest_verified_bundle(self):
        self.offsite.with_name("offsite-backup-last-success").write_text(
            "status=success finished_at=2026-11-20T05:00:00Z backup_timestamp=2026-11-20T04:59:00Z "
            "bundle_capture_at=2026-11-20T04:58:00Z components=13 "
            "capture_verified=true remote_verified=true protected=true bundle_sha256=" + "a" * 64
        )
        test = self.offsite.with_name("offsite-restore-test-last")
        receipt = "status=success components=13 finished_at=2026-11-20T06:00:00Z bundle_sha256="
        test.write_text(receipt + "a" * 64)
        self.assertEqual(MODULE.result("restore", NOW)["state"], "confirmed")
        test.write_text(receipt + "b" * 64)
        row = MODULE.result("restore", NOW)
        self.assertEqual((row["state"], row["reason"]), ("unconfirmed", "latest_bundle_not_restore_tested"))
        self.assertEqual(row["last_confirmed_at"], "2026-11-20T06:00:00+00:00")
        self.assertNotIn("bundle_sha256", row)

    def test_dashboard_distinguishes_scheduled_copy_and_last_successful_test(self):
        for lang, copy_status, last_test in (
            ("pt_backup", "Cópia da rotina · restauração sem confirmação", "Último teste bem-sucedido"),
            ("en", "Scheduled backup · restore unconfirmed", "Last successful restore test"),
        ):
            dashboard = (ROOT / "dashboards" / ("en" if lang == "en" else "") / "sistema.yaml").read_text()
            self.assertIn(copy_status, dashboard)
            self.assertIn(last_test, dashboard)
            self.assertIn(f"backup_notes('{lang}')", dashboard)

    def test_missing_invalid_or_future_results_are_unknown(self) -> None:
        self.assertEqual(MODULE.result("git", NOW)["reason"], "result_unreadable")
        self.git.write_text("status=success\nfinished_at=not-a-date\n")
        self.assertEqual(MODULE.result("git", NOW)["reason"], "result_invalid")
        self.git.write_text(f"status=success\nfinished_at={(NOW + timedelta(minutes=5)).isoformat()}\n")
        self.assertEqual(MODULE.result("git", NOW)["state"], "unknown")

    def test_package_and_dashboard_consume_the_producer_without_local_thresholds(self) -> None:
        package = (ROOT / "packages" / "backup_results.yaml").read_text()
        self.assertEqual(re.findall(r"unique_id: (\S+)", package),
                         ["backup_result_git", "backup_result_offsite", "backup_result_restore",
                          "backup_git_last_attempt", "backup_offsite_last_attempt", "backup_restore_last_attempt"])
        attributes = re.findall(r"^        - (\S+)$", package, re.M)
        self.assertEqual(attributes.count("freshness"), 3)
        self.assertEqual(attributes.count("last_confirmed_at"), 3)
        # Per-poll values would write a recorder row every 5 min.
        self.assertNotIn("age_seconds", attributes)
        self.assertNotIn("checked_at", attributes)
        dashboard = (ROOT / "dashboards" / "sistema.yaml").read_text()
        for entity in ("sensor.backup_result_git", "sensor.backup_result_offsite", "sensor.backup_result_restore"):
            self.assertIn(entity, dashboard)
        self.assertNotIn("93600", dashboard)
        self.assertNotIn("FRESH", dashboard)

    def test_network_tab_colours_each_copy_by_its_last_attempt(self) -> None:
        # 11/12/2026: one row per copy coloured by the producer's result and freshness, dated by the
        # attempt's own timestamp (a reload resets last_changed), with the reason when it did not complete.
        dashboard = (ROOT / "dashboards" / "sistema.yaml").read_text()
        details = dashboard.split("    path: network-backups\n", 1)[1].split("    path: batteries\n", 1)[0]
        backups = details.split("            heading: Backups\n", 1)[1].split("      - type: grid", 1)[0]
        self.assertNotIn("last_changed", backups)
        self.assertNotIn("attribute: freshness\n                name:", backups)
        for kind in ("git", "offsite", "restore"):
            with self.subTest(kind=kind):
                blocks = re.findall(rf"- type: tile\n\s+entity: sensor\.backup_{kind}_last_attempt\n[\s\S]*?(?=\n {{10}}- |\Z)", backups)
                self.assertEqual({re.search(r"color: (\w+)", b).group(1) for b in blocks}, {"green", "amber", "red", "grey"})
                self.assertRegex(backups, rf"entity: sensor\.backup_result_{kind}\n\s+state: failed")
                self.assertRegex(backups, rf"entity: sensor\.backup_result_{kind}\n\s+attribute: freshness\n\s+state: fresh")
        self.assertRegex(backups, r"entity: event\.backup_automatic_backup\n\s+attribute: event_type\n\s+state: failed")
        # The Network tab only reads: running a backup stays in Home Assistant's own Backup page.
        self.assertNotIn("perform_action", backups)


if __name__ == "__main__":
    unittest.main()
