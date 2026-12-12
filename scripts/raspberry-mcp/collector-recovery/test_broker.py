import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('collector_broker', Path(__file__).with_name('broker.py'))
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
H = {'host': 'raspberry'}


class RouterEvidenceTest(unittest.TestCase):
    def test_rewriting_an_old_snapshot_does_not_restore_collection(self):
        now = 1_800_000_000
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'snapshot.json'
            with patch.dict(broker.COLLECTORS['router'], path=str(path)):
                for age, available, expected in ((900, True, 'stale'), (10, False, 'stale'),
                                                 (-1, True, 'unknown'), (10, True, 'fresh')):
                    with self.subTest(age=age, available=available):
                        path.write_text(json.dumps({'written_at': broker.utc(now),
                                                   'observed_at': broker.utc(now - age),
                                                   'available': available}))
                        evidence = broker.read_evidence('router', now)
                        self.assertEqual(evidence['state'], expected)
                        if expected != 'unknown':
                            self.assertEqual(evidence['observed_ts'], now - age)

                for observed in ('2027-01-15T08:00:00', now - 10):
                    with self.subTest(observed=observed):
                        path.write_text(json.dumps({'written_at': broker.utc(now),
                                                   'observed_at': observed, 'available': True}))
                        self.assertEqual(broker.read_evidence('router', now),
                                         {'state': 'unknown', 'reason': 'evidence_timestamp_invalid'})


class FakeHost:
    def __init__(self):
        self.now = 1_800_000_000.0
        self.ages = {name: 10 for name in broker.COLLECTORS}
        self.units = {spec['unit']: {'active_state': 'inactive', 'result': 'success'} for spec in broker.COLLECTORS.values()}
        self.timers_active = True
        self.mem = 4 << 30
        self.started, self.reset = [], []
        self.start_ok = True
        self.on_start = None
        self.tokens = (f'{i:032x}' for i in range(1, 10_000))

    def evidence(self, name, now):
        age = self.ages[name]
        if age is None:
            return {'state': 'stale', 'reason': 'evidence_missing', 'observed_at': None, 'age_seconds': None}
        at = now - age
        state = 'stale' if age > broker.COLLECTORS[name]['stale_after'] else 'fresh'
        return {'state': state, 'reason': None if state == 'fresh' else 'evidence_older_than_stale_after',
                'observed_at': broker.utc(at), 'age_seconds': age, 'observed_ts': at}

    def unit(self, unit):
        return dict(self.units[unit])

    def timer(self, timer):
        return self.timers_active

    def memory(self):
        return self.mem

    def clock(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds

    def reset_failed(self, unit):
        self.reset.append(unit)
        return True

    def start(self, unit):
        self.started.append(unit)
        if self.on_start:
            self.on_start(unit)
        return self.start_ok

    def token(self):
        return next(self.tokens)


class CollectorRecoveryTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.host = FakeHost()
        self.ledger = broker.Ledger(self.dir.name, self.host)

    def tearDown(self):
        self.dir.cleanup()

    def call(self, **args):
        return self.ledger.handle({**H, **args})

    def refused(self, reason, **args):
        with self.assertRaises(broker.Refused) as ctx:
            self.call(**args)
        self.assertEqual(str(ctx.exception), reason)

    def fresh_after_run(self, name):
        def run(unit):
            self.host.ages[name] = 0
        return run

    def test_fresh_collectors_open_no_incident_and_plan_is_refused(self):
        status = self.call(step='status')
        self.assertEqual(status['incidents'], [])
        self.assertEqual({c['collector'] for c in status['collectors']}, set(broker.COLLECTORS))
        self.assertEqual(status['collectors'][0]['unit'], {'active_state': 'inactive', 'result': 'success'})
        self.assertTrue(status['collectors'][0]['timer_active'])
        self.refused('collector_evidence_fresh_no_recovery_needed', step='plan', collector='router')

    def test_repeated_detection_counts_on_one_incident_without_duplicates(self):
        self.host.ages['router'] = 2000
        for _ in range(3):
            self.call(step='status')
            self.host.now += 300
        incidents = self.call(step='status')['incidents']
        self.assertEqual(len(incidents), 1)
        self.assertEqual(incidents[0]['detections'], 4)
        self.assertEqual(incidents[0]['state'], 'open')

    def test_natural_recovery_closes_the_incident_without_an_operation(self):
        self.host.ages['throttling'] = 1000
        self.call(step='status')
        self.host.ages['throttling'] = 5
        incident = self.call(step='status')['incidents'][0]
        self.assertEqual([incident['state'], incident['closure']], ['recovered', 'evidence_fresh_by_natural_run'])
        self.host.ages['throttling'] = 1000
        self.assertEqual(len([i for i in self.call(step='status')['incidents'] if i['state'] == 'open']), 1)

    def test_plan_apply_post_test_and_replay_without_second_start(self):
        self.host.ages['router'] = 2000
        plan = self.call(step='plan', collector='router')
        self.assertEqual(plan['preview']['unit'], 'raspberry-router-collect.service')
        self.assertIn('automatic_retry', plan['preview']['never'])
        self.host.on_start = self.fresh_after_run('router')
        done = self.call(step='apply', operation_id=plan['operation_id'])
        self.assertEqual(done['status'], 'recovered')
        self.assertEqual(self.host.started, ['raspberry-router-collect.service'])
        again = self.call(step='apply', operation_id=plan['operation_id'])
        self.assertTrue(again['replayed'])
        self.assertEqual(len(self.host.started), 1)
        incident = self.call(step='status')['incidents'][0]
        self.assertEqual([incident['state'], incident['closure']], ['recovered', 'evidence_fresh_after_recovery_operation'])

    def test_failed_unit_is_reset_once_and_not_recovered_needs_the_owner(self):
        self.host.ages['mqtt_probe'] = 5000
        self.host.units['raspberry-mqtt-probe.service']['result'] = 'exit-code'
        plan = self.call(step='plan', collector='mqtt_probe')
        self.assertTrue(plan['preview']['reset_failed_first'])
        done = self.call(step='apply', operation_id=plan['operation_id'])
        self.assertEqual(self.host.reset, ['raspberry-mqtt-probe.service'])
        self.assertEqual(done['status'], 'not_recovered')
        self.assertEqual(done['next_step'], 'owner_attention_required_no_further_attempt_for_this_incident')
        self.host.now += 4000
        self.refused('incident_attempt_already_used_owner_attention_required', step='plan', collector='mqtt_probe')

    def test_uncertain_operation_is_never_dispatched_again_and_settles_on_fresh_evidence(self):
        self.host.ages['mcp_snapshot'] = 900
        plan = self.call(step='plan', collector='mcp_snapshot')

        def die(unit):
            raise RuntimeError('broker killed mid dispatch')
        self.host.on_start = die
        with self.assertRaises(RuntimeError):
            self.call(step='apply', operation_id=plan['operation_id'])
        self.host.on_start = None
        self.assertEqual(json.loads((Path(self.dir.name) / 'ledger.json').read_text())['operations'][0]['status'], 'dispatching')
        self.host.now += 4000
        self.refused('uncertain_operation_blocks_new_attempt_reconcile_first', step='plan', collector='mcp_snapshot')
        still = self.call(step='reconcile', operation_id=plan['operation_id'])
        self.assertEqual(still['status'], 'outcome_unknown')
        self.assertFalse(still['automatic_retry'])
        self.assertEqual(len(self.host.started), 1)
        self.host.ages['mcp_snapshot'] = 3
        settled = self.call(step='reconcile', operation_id=plan['operation_id'])
        self.assertEqual(settled['status'], 'settled_evidence_fresh_attribution_unknown')
        incident = self.call(step='status')['incidents'][0]
        self.assertEqual([incident['state'], incident['closure']], ['recovered', 'evidence_fresh_attribution_unknown'])
        self.assertEqual(len(self.host.started), 1)

    def test_post_test_pending_is_settled_by_reconcile_without_restarting(self):
        self.host.ages['router'] = 2000

        def slow(unit):
            self.host.units[unit]['active_state'] = 'activating'
        self.host.on_start = slow
        plan = self.call(step='plan', collector='router')
        pending = self.call(step='apply', operation_id=plan['operation_id'])
        self.assertEqual(pending['status'], 'running_post_test_pending')
        self.host.units['raspberry-router-collect.service']['active_state'] = 'inactive'
        self.host.ages['router'] = 1
        self.assertEqual(self.call(step='reconcile', operation_id=plan['operation_id'])['status'], 'recovered')
        self.assertEqual(len(self.host.started), 1)

    def test_heartbeat_is_observed_only(self):
        self.host.ages['external_heartbeat'] = 1000
        self.call(step='status')
        self.refused('collector_observation_only', step='plan', collector='external_heartbeat')

    def test_limits_spacing_expiry_and_guards(self):
        self.host.ages['router'] = 2000
        self.host.units['raspberry-router-collect.service']['active_state'] = 'activating'
        self.refused('collector_run_in_progress', step='plan', collector='router')
        self.host.units['raspberry-router-collect.service']['active_state'] = 'inactive'
        self.host.timers_active = False
        self.refused('collector_timer_inactive_owner_decision', step='plan', collector='router')
        self.host.timers_active = True
        self.host.mem = 1 << 20
        self.refused('host_memory_below_floor', step='plan', collector='router')
        self.host.mem = 4 << 30
        plan = self.call(step='plan', collector='router')
        self.host.now += broker.PLAN_SECONDS + 1
        self.refused('plan_missing_or_expired', step='apply', operation_id=plan['operation_id'])
        self.refused('collector_not_in_catalogue', step='plan', collector='homeassistant')
        self.refused('collector_recovery_parameters_refused', step='plan', collector='router', unit='x')
        self.refused('collector_recovery_parameters_refused', step='apply', operation_id='../etc')
        # Three recoveries of one collector a day, 30 minutes apart; each one opens and closes its own incident.
        for n in range(3):
            self.host.ages['router'] = 2000
            plan = self.call(step='plan', collector='router')
            self.host.on_start = self.fresh_after_run('router')
            self.assertEqual(self.call(step='apply', operation_id=plan['operation_id'])['status'], 'recovered')
            self.host.on_start = None
            self.host.ages['router'] = 2000
            if n < 2:
                self.refused('minimum_spacing_not_elapsed', step='plan', collector='router')
            self.host.now += broker.SPACING_SECONDS
        self.refused('daily_attempt_limit_reached', step='plan', collector='router')

    def test_evidence_reader_exposes_only_time_and_rejects_symlinks(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'status.json'
            path.write_text(json.dumps({'collected_at': 1_800_000_000.0, 'secret': 'x'}))
            original = broker.COLLECTORS['throttling']['path']
            try:
                broker.COLLECTORS['throttling']['path'] = str(path)
                ev = broker.read_evidence('throttling', 1_800_000_030.0)
                self.assertEqual(ev['state'], 'fresh')
                self.assertNotIn('secret', json.dumps(ev))
                os.symlink(path, Path(d) / 'link')
                broker.COLLECTORS['throttling']['path'] = str(Path(d) / 'link')
                self.assertEqual(broker.read_evidence('throttling', 1_800_000_030.0)['reason'], 'evidence_unreadable')
                broker.COLLECTORS['throttling']['path'] = str(Path(d) / 'missing')
                self.assertEqual(broker.read_evidence('throttling', 1_800_000_030.0)['state'], 'stale')
            finally:
                broker.COLLECTORS['throttling']['path'] = original
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'hb.json'
            path.write_text(json.dumps({'last_sample_observed_at': '2027-01-15T08:00:00+00:00', 'last_sample_state': 'uncertain'}))
            original = broker.COLLECTORS['external_heartbeat']['path']
            try:
                broker.COLLECTORS['external_heartbeat']['path'] = str(path)
                at = broker.parse_time('2027-01-15T08:00:00+00:00')
                ev = broker.read_evidence('external_heartbeat', at + 30)
                self.assertEqual([ev['state'], ev['sample_state']], ['failing', 'uncertain'])
            finally:
                broker.COLLECTORS['external_heartbeat']['path'] = original


if __name__ == '__main__':
    unittest.main()
