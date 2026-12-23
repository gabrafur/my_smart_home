import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import watch


NOW = 1_800_000_000


def sample(now=NOW, **overrides):
    return dict(at=now, database=[1, 2], rows=300, row_limit=1000, pages=100, page_limit=1000,
                free=0, page_size=4096, archive_last=now, backlog=0, recent_rows=20,
                historical_rows=[20] * 7) | overrides


class ArchiveWatchTest(unittest.TestCase):
    def test_warning_critical_and_recovery_are_deduplicated(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(rows=820))
        warning = state['pending']['capacity']
        self.assertEqual(warning['severity'], 'warning')
        watch.evaluate(state, NOW + 900, sample(NOW + 900, rows=850))
        self.assertIs(state['pending']['capacity'], warning)
        watch.evaluate(state, NOW + 1800, sample(NOW + 1800, rows=900, pages=1000))
        self.assertEqual(state['pending']['capacity']['severity'], 'critical')
        for offset in (2700, 3600):
            watch.evaluate(state, NOW + offset, sample(NOW + offset, rows=900, row_limit=2000, page_limit=2000))
        self.assertNotIn('capacity', state['pending'])

    def test_page_ceiling_distinguishes_reusable_freelist(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(pages=1000, free=450))
        warning = state['pending']['capacity']
        self.assertEqual(warning['severity'], 'warning')
        self.assertEqual(warning['facts']['used'], 550)

    def test_growth_requires_two_samples_separated_and_ignores_single_burst(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(recent_rows=90))
        watch.evaluate(state, NOW + 900, sample(NOW + 900, recent_rows=90))
        self.assertNotIn('growth', state['pending'])
        later = NOW + 6 * 3600
        watch.evaluate(state, later, sample(later, recent_rows=90))
        self.assertEqual(state['pending']['growth']['facts']['row_baseline'], 20)

    def test_cap_forecast_and_separate_page_rate(self):
        state = watch.default_state()
        state['history'] = [[NOW - 4 * watch.DAY, 140], [NOW - 3 * watch.DAY, 160],
                            [NOW - 2 * watch.DAY, 180], [NOW - watch.DAY, 200]]
        watch.evaluate(state, NOW, sample(rows=650, historical_rows=[60] * 7, pages=290))
        self.assertEqual(state['pending']['capacity']['severity'], 'warning')
        self.assertEqual(state['observation']['facts']['recent_pages'], 90)
        self.assertEqual(state['observation']['facts']['page_baseline'], 20)

    def test_slow_growth_requires_a_sustained_material_drop(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(recent_rows=5, historical_rows=[60] * 7))
        self.assertNotIn('slow_growth', state['pending'])
        later = NOW + 12 * 3600
        watch.evaluate(state, later, sample(later, recent_rows=5, historical_rows=[60] * 7))
        self.assertIn('slow_growth', state['pending'])
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(recent_rows=0, historical_rows=[20] * 7))
        self.assertIsNone(state['incidents']['slow_growth']['candidate'])

    def test_page_only_growth_clears_when_page_rate_recovers(self):
        state = watch.default_state()
        state['history'] = [[NOW - 4 * watch.DAY, 140], [NOW - 3 * watch.DAY, 160],
                            [NOW - 2 * watch.DAY, 180], [NOW - watch.DAY, 200]]
        watch.evaluate(state, NOW, sample(pages=400, historical_rows=[]))
        self.assertIn('growth', state['pending'])
        for offset in (900, 1800):
            now = NOW + offset
            watch.evaluate(state, now, sample(now, pages=220, historical_rows=[]))
        self.assertNotIn('growth', state['pending'])

    def test_exceptional_burst_warns_from_first_complete_measurement(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(recent_rows=180))
        self.assertTrue(state['pending']['growth']['facts']['burst'])

    def test_unknown_is_not_healthy_or_zero(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(rows=820))
        watch.evaluate(state, NOW + 900, error='archive_measurement_unavailable')
        watch.evaluate(state, NOW + 1800, error='archive_measurement_unavailable')
        self.assertEqual(state['observation']['state'], 'unknown')
        self.assertEqual(state['observation']['signals'], {'measurement': 1})
        self.assertEqual(state['incidents']['capacity']['level'], 1)
        self.assertEqual(state['pending']['measurement']['severity'], 'warning')

    def test_regression_stall_replacement_and_restart(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(rows=450, archive_last=NOW - 3 * watch.DAY))
        self.assertNotIn('stall', state['pending'])
        for offset in (900, 1800):
            state = json.loads(json.dumps(state))
            watch.evaluate(state, NOW + offset, sample(NOW + offset, rows=420, backlog=2, archive_last=NOW - 3 * watch.DAY))
        self.assertEqual(state['pending']['regression']['facts']['prior_peak'], 450)
        self.assertEqual(state['pending']['stall']['facts']['backlog'], 2)
        watch.evaluate(state, NOW + 2700, sample(NOW + 2700, rows=100, database=[1, 3]))
        self.assertEqual(state['row_peak'], 100)
        self.assertEqual(state['pending']['measurement']['facts']['rows'], 100)

    def test_dispatch_persists_uncertain_intent_and_never_retries_crash(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(rows=1235))
        with tempfile.TemporaryDirectory() as directory:
            state_file = Path(directory) / 'state.json'
            def fake_dispatch(*_args, **_kwargs):
                self.assertEqual(watch.load_state(state_file)['pending']['capacity']['delivery'], 'uncertain')
                raise OSError('test')
            with patch.object(watch.subprocess, 'run', side_effect=fake_dispatch) as delivery:
                watch.dispatch(state_file, state)
                watch.dispatch(state_file, watch.load_state(state_file))
            delivery.assert_called_once()

    def test_replacement_recaptures_capacity_and_measurement_alerts(self):
        state = watch.default_state()
        watch.evaluate(state, NOW, sample(rows=820))
        watch.evaluate(state, NOW + 900, error='archive_measurement_unavailable')
        watch.evaluate(state, NOW + 1800, error='archive_measurement_unavailable')
        self.assertEqual(state['pending']['measurement']['facts'], {})

        later = NOW + 2700
        watch.evaluate(state, later, sample(later, database=[1, 3], rows=900))
        for kind in ('capacity', 'measurement'):
            notice = state['pending'][kind]
            self.assertEqual(notice['at'], later)
            self.assertEqual(notice['facts']['rows'], 900)

    def test_collection_reads_totals_freelist_and_eligible_backlog_without_mutation(self):
        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / 'events.sqlite3'
            connection = sqlite3.connect(db_path)
            connection.executescript('''CREATE TABLE event_archive(retired_at REAL);
                CREATE TABLE events(id TEXT, created REAL);
                CREATE TABLE dispatch(subscription TEXT, event TEXT, state TEXT);
                CREATE TABLE delivery_members(subscription TEXT, event TEXT, batch TEXT);
                INSERT INTO dispatch VALUES('sub', 'batch', 'uncertain');
                INSERT INTO delivery_members VALUES('sub', 'blocked', 'batch');''')
            connection.executemany('INSERT INTO events VALUES(?,?)', [('blocked', NOW-4*watch.DAY), ('eligible', NOW-4*watch.DAY)])
            connection.executemany('INSERT INTO event_archive VALUES(?)', [(NOW-9*watch.DAY,), (NOW-20,)])
            connection.commit()
            connection.close()
            db_path.chmod(0o600)
            before = hashlib.sha256(db_path.read_bytes()).digest()
            with patch.object(watch, 'writer_limit', side_effect=[1000, 2000]):
                actual = watch.collect(db_path, db_path.parent, NOW, os.getuid())
            self.assertEqual((actual['rows'], actual['backlog'], actual['recent_rows']), (2, 1, 1))
            self.assertEqual(actual['historical_rows'], [0] * 7)
            self.assertEqual((actual['row_limit'], actual['page_limit']), (1000, 2000))
            self.assertEqual(hashlib.sha256(db_path.read_bytes()).digest(), before)

    def test_journal_copy_warns_before_full_when_full_and_when_stalled(self):
        def journal(**overrides):
            return dict(state='captured', used=100, limit=1000, captured_at=NOW) | overrides
        def fresh():
            state = watch.default_state()
            watch.evaluate(state, NOW, sample())
            return state
        state = fresh()
        watch.evaluate_journal(state, NOW, journal())
        self.assertEqual(state['pending'], {})
        watch.evaluate_journal(state, NOW, journal(used=800))
        self.assertEqual(state['pending']['journal_capacity']['severity'], 'warning')
        watch.evaluate_journal(state, NOW + 7200, journal(used=990, state='skipped_archive_at_capacity'))
        self.assertEqual(state['pending']['journal_capacity']['severity'], 'critical')
        self.assertEqual(state['observation']['signals']['journal_capacity'], 2)
        self.assertNotIn('journal_stall', state['pending'])
        for offset in (8100, 9000):
            watch.evaluate_journal(state, NOW + offset, journal(used=500, captured_at=NOW + offset))
        self.assertNotIn('journal_capacity', state['pending'])
        for status in (journal(captured_at=NOW - 3601), None):
            state = fresh()
            watch.evaluate_journal(state, NOW, status)
            self.assertNotIn('journal_stall', state['pending'])
            watch.evaluate_journal(state, NOW + 900, status)
            self.assertEqual(state['pending']['journal_stall']['severity'], 'warning')

    def test_events_changes_do_not_repeat_or_drop_the_journal_notice(self):
        state = watch.default_state()
        full = dict(state='skipped_archive_at_capacity', used=990, limit=1000, captured_at=NOW)
        watch.evaluate(state, NOW, sample())
        watch.evaluate_journal(state, NOW, full)
        notice = state['pending']['journal_capacity']
        watch.evaluate(state, NOW + 900, sample(NOW + 900, database=[1, 3]))
        watch.evaluate_journal(state, NOW + 900, full)
        watch.evaluate(state, NOW + 1800, error='archive_measurement_unavailable')
        watch.evaluate_journal(state, NOW + 1800, full)
        self.assertIs(state['pending']['journal_capacity'], notice)
        self.assertEqual(state['observation']['signals'], {'measurement': 1, 'journal_capacity': 2, 'journal_stall': 0})

    def test_journal_status_is_validated(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'status.json'
            good = dict(state='captured', used=1, limit=2, captured_at=None)
            path.write_text(json.dumps(good))
            path.chmod(0o600)
            self.assertEqual(watch.journal_status(path, os.getuid()), good)
            for bad in ('', '{', '[]', json.dumps(good | dict(used='1')), json.dumps(good | dict(limit=0)), 'x' * 5000):
                path.write_text(bad)
                with self.assertRaises(ValueError):
                    watch.journal_status(path, os.getuid())


if __name__ == '__main__':
    unittest.main()
