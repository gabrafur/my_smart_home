from contextlib import closing
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('observer', Path(__file__).with_name('observer.py'))
o = importlib.util.module_from_spec(spec)
spec.loader.exec_module(o)


class ObserverTests(unittest.TestCase):
    def test_scheduled_jobs_reports_clock_times_and_ignores_unregistered_units(self):
        feed = ('Mon 2026-11-30 07:12:34 UTC 2min Mon 2026-11-30 07:07:34 UTC 2min ago '
                'raspberry-router-collect.timer raspberry-router-collect.service\n'
                'Sun 2026-11-29 16:20:02 UTC 2h - - private.timer private.service\n'
                '- - Mon 2026-11-30 07:06:00 UTC 3min ago raspberry-mcp-collect.timer raspberry-mcp-collect.service')
        result = o.scheduled_jobs(run=lambda *args, **kwargs: SimpleNamespace(stdout=feed))
        self.assertEqual(result['state'], 'partial')
        self.assertEqual(result['items'][0]['next_trigger_at'], '2026-11-30T07:12:34+00:00')
        self.assertIsNone(result['items'][1]['next_trigger_at'])
        self.assertEqual(result['items'][1]['last_trigger_at'], '2026-11-30T07:06:00+00:00')
        self.assertNotIn('private', json.dumps(result))

    def test_recorder_index_projects_two_starts_and_only_public_host_load_metadata(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/'recorder.sqlite3'
            with closing(sqlite3.connect(path)) as db:
                db.executescript("""
                    CREATE TABLE recorder_runs(start TEXT, end TEXT);
                    CREATE INDEX ix_recorder_runs_start_end ON recorder_runs(start, end);
                    INSERT INTO recorder_runs VALUES ('2026-01-01 04:00:01.123', NULL);
                    INSERT INTO recorder_runs VALUES ('2026-01-01 06:00:02.456', NULL);
                    CREATE TABLE states_meta(metadata_id INTEGER, entity_id TEXT);
                    INSERT INTO states_meta VALUES (1, 'sensor.raspberry_pi_load_1m'), (2, 'private_entity');
                    CREATE TABLE states(metadata_id INTEGER, last_updated_ts REAL, value TEXT);
                    CREATE INDEX ix_states_metadata_id_last_updated_ts ON states (metadata_id, last_updated_ts);
                    INSERT INTO states VALUES (1, 1000, 'private_value'), (2, 500, 'different_private_value');
                """)
                db.commit()
            result = o.recorder_projection(1767250800, path)
            self.assertEqual(result['state'], 'observed')
            self.assertEqual(len(result['items']), 2)
            self.assertEqual(result['oldest_host_load_record_at'], o.iso(1000))
            self.assertNotIn('private', json.dumps(result))

    def test_backup_correlation_requires_matching_verified_fingerprint(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            remote = root/'offsite-backup-last-success'
            restore = root/'offsite-restore-test-last'
            common = 'status=success components=13 finished_at=2026-11-30T06:30:00Z bundle_capture_at=2026-11-30T04:02:00Z '
            remote.write_text(common + 'backup_timestamp=2026-11-30T05:00:00Z capture_verified=true remote_verified=true protected=true bundle_sha256='+'a'*64)
            restore.write_text(common)
            self.assertEqual(o.backup_projection(1796022000, root)['state'], 'unknown')
            restore.write_text(common+'bundle_sha256='+'a'*64)
            result = o.backup_projection(1796022000, root)
            self.assertEqual(result['state'], 'same_bundle')
            self.assertFalse(result['exact_remote_download_restoration_proven'])
            restore.write_text(common+'bundle_sha256='+'b'*64)
            self.assertEqual(o.backup_projection(1796022000, root)['state'], 'different_bundle')

    def docker(self, **changes):
        row = {'Type': 'container', 'Action': 'health_status: unhealthy',
            'timeNano': int(1000 * 1e9), 'Actor': {'ID': 'opaque', 'Attributes': {
                'com.docker.compose.project': 'docker', 'com.docker.compose.service': 'nodered',
                'name': 'nodered', 'private': 'withheld'}}}
        row.update(changes)
        return row

    def journal(self, **changes):
        row = {'UNIT': 'raspberry-procmon.service',
            'MESSAGE_ID': 'be02cf6855d2428ba40df7e9d022f03d',
            '__REALTIME_TIMESTAMP': str(int(1000 * 1e6)), '__CURSOR': 'opaque',
            'MESSAGE': 'withheld', 'PRIVATE': 'withheld'}
        row.update(changes)
        return row

    def test_docker_projection_and_stable_deduplication(self):
        row = o.docker_event(self.docker(), 1000.1)
        self.assertEqual(row['service'], 'nodered')
        self.assertEqual(row['action'], 'health_status: unhealthy')
        self.assertAlmostEqual(row['source_to_observer_ms'], 100, places=3)
        self.assertNotIn('withheld', json.dumps(row))
        self.assertNotIn('name',row)
        self.assertEqual(row['id'], o.docker_event(self.docker(), 1000.2)['id'])

    def test_other_projects_services_actions_and_types_are_ignored(self):
        for field, value in [('com.docker.compose.project', 'other'),
                             ('com.docker.compose.service', 'private')]:
            row = self.docker(); row['Actor']['Attributes'][field] = value
            self.assertIsNone(o.docker_event(row, 1000))
        for row in [self.docker(Type='network'), self.docker(Action='exec_start'), {}, None]:
            self.assertIsNone(o.docker_event(row, 1000))

    def test_inherited_compose_labels_cannot_impersonate_a_canonical_container(self):
        for service in ['nodered','ai-bridge','homeassistant']:
            for name in ['isolated-worker-fixture', 'nodered-test', '/nodered', '', None]:
                row=self.docker();row['Actor']['Attributes'].update(name=name,**{'com.docker.compose.service':service})
                with self.subTest(service=service,name=name):self.assertIsNone(o.docker_event(row,1000))
        row=self.docker();del row['Actor']['Attributes']['name']
        self.assertIsNone(o.docker_event(row,1000))

    def test_all_canonical_names_still_accept_real_lifecycle_and_health_events(self):
        for service in o.SERVICES:
            for action in o.DOCKER_ACTIONS:
                row=self.docker(Action=action);row['Actor']['Attributes'].update(name=service,**{'com.docker.compose.service':service})
                with self.subTest(service=service,action=action):
                    result=o.docker_event(row,1000)
                    self.assertEqual(result['service'],service);self.assertEqual(result['action'],action)

    def test_missing_or_conflicting_source_times_do_not_measure_success(self):
        for value in [None, True, '1000', -1]:
            self.assertIsNone(o.docker_event(self.docker(timeNano=value), 1000))
        for now in [900, 1100]:
            with self.assertRaises(ValueError):
                o.docker_event(self.docker(), now)
            with self.assertRaises(ValueError):
                o.journal_event(self.journal(), now)

    def test_journal_reads_projected_unit_metadata_not_messages(self):
        row = o.journal_event(self.journal(), 1000.2)
        self.assertEqual(row['service'], 'procmon')
        self.assertEqual(row['action'], 'failed')
        self.assertNotIn('withheld', json.dumps(row))
        self.assertNotIn('opaque', json.dumps(row))
        self.assertIsNone(o.journal_event(self.journal(UNIT='other.service'), 1000))
        self.assertIsNone(o.journal_event(self.journal(MESSAGE_ID='unknown'), 1000))

    def test_initial_state_and_channel_failure_remain_unknown(self):
        state = o.State()
        self.assertEqual(state.sequence, 0)
        self.assertEqual(len(state.events), 0)
        self.assertTrue(all(x['state'] == 'unknown' for x in state.sources.values()))
        state.health('docker', 'unknown', 'stream_unavailable_or_invalid')
        self.assertEqual(state.sequence, 0)

    def test_event_ring_is_bounded_and_eviction_is_explicit(self):
        state = o.State()
        row = o.docker_event(self.docker(), 1000)
        state.add(row); state.add(row)
        self.assertEqual(state.sequence, 1)
        for index in range(80):
            state.add({**row, 'id': str(index)})
        self.assertEqual(len(state.events), 64)
        self.assertEqual(state.dropped, 17)
        self.assertEqual(state.sequence, 81)

    def test_failed_resource_read_does_not_become_zero_or_kill_event_collection(self):
        with patch.object(o.Path, 'read_text', side_effect=PermissionError()):
            row, ticks = o.resource_sample()
        self.assertIsNone(ticks)
        self.assertIsNone(row['data']['memory_available_bytes'])
        self.assertIsNone(row['data']['cpu_busy_percent'])
        self.assertIn('memory_available_bytes', row['collection_errors'])


if __name__ == '__main__':
    unittest.main()
