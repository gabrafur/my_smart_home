"""Synthetic suite for the nightly Eva exposure reconcile (no real household data)."""
import contextlib
import io
import json
import shutil
import sqlite3
import tempfile
import unittest
from pathlib import Path

import reconcile as R

HERE = Path(__file__).resolve().parent
BROKER = HERE.parent / 'ha-states' / 'broker.py'
SEED = HERE.parent / 'ha-states' / 'policy.json'
NOW = 1_800_000_000.0
RECENT = '2027-01-15T07:00:00+00:00'
OLD = '2026-01-01T00:00:00+00:00'


def state(entity_id, value='1', changed=RECENT, **attributes):
    return {'entity_id': entity_id, 'state': value, 'last_changed': changed, 'last_updated': changed, 'attributes': attributes}


def household(extra=()):
    rows = [
        state('sensor.raspberry_pi_health', 'ok', friendly_name='Saúde'),
        state('sensor.example_printer_black_ink', '40', friendly_name='Impressora\ntinta preta', unit_of_measurement='%'),
        state('binary_sensor.vehicle_primary_trunk', 'off'),
        state('sensor.vehicle_primary_fuel_level', '50'),
        state('sensor.creta_fuel_level', '50'),
        state('sensor.creta_front_left_seat', 'off'),
        state('device_tracker.vehicle_primary', 'home'),
        state('device_tracker.example_tracker', 'home'),
        state('sensor.example_tracker_battery', '80'),
        state('sensor.example_iphone_battery_level', '90'),
        state('sensor.example_car_location_last_updated', RECENT),
        state('sensor.garagem_vehicle_primary_recent_trip_info', 'x'),
        state('sensor.vehicle_primary_trips_m00', '3'),
        state('sensor.codex_usage', '10'), state('sensor.claude_tokens_total', '10'),
        state('person.resident_primary', 'home'),
        state('zone.home', '2'),
        state('automation.example', 'on'),
        state('switch.example_light', 'on'),
        state('input_text.example_prompt', 'free'),
        state('calendar.casa', 'off', message='Visita', start_time='2027-01-16 08:00:00', location='Rua Exemplo'),
        state('calendar.example_personal', 'off'),
        state('todo.shopping_list', '2'),
        state('todo.example_personal', '5'),
        state('weather.forecast_home', 'sunny', temperature=25, humidity=80, attribution='met'),
        state('sensor.example_dead', 'unavailable', changed=OLD),
        state('sensor.example_blip', 'unavailable'),
    ]
    rows.extend(extra)
    rows.extend(state('sensor.filler_%03d' % n, str(n)) for n in range(100))
    return rows


class ReconcileTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.policy = self.dir / 'policy.json'
        shutil.copy(SEED, self.policy)
        self.token = self.dir / 'token'
        self.token.write_text('synthetic-token')
        self.options = {'rules': str(HERE / 'rules.json'), 'pinned': str(SEED), 'broker': str(BROKER),
                        'policy': str(self.policy), 'state_dir': str(self.dir / 'state'), 'dry_run': False}

    def tearDown(self):
        shutil.rmtree(self.dir)

    def run_once(self, states, **options):
        return R.run(dict(self.options, **options), NOW, states=states)

    def test_default_is_expose_with_reasons_for_everything_kept_out(self):
        report = self.run_once(household())
        entities = json.loads(self.policy.read_text())['entities']
        for kept in ('sensor.example_printer_black_ink', 'binary_sensor.vehicle_primary_trunk', 'sensor.creta_front_left_seat',
                     'sensor.example_blip', 'calendar.casa', 'todo.shopping_list', 'weather.forecast_home', 'sensor.filler_042'):
            self.assertIn(kept, entities)
        reasons = json.loads((self.dir / 'state' / 'last-run.json').read_text())
        expected = {'sensor.creta_fuel_level': 'duplicate_alias', 'sensor.example_tracker_battery': 'presence',
                    'sensor.example_iphone_battery_level': 'presence', 'sensor.example_car_location_last_updated': 'presence',
                    'sensor.garagem_vehicle_primary_recent_trip_info': 'trip_content', 'sensor.vehicle_primary_trips_m00': 'trip_content', 'sensor.codex_usage': 'telemetry_noise', 'sensor.claude_tokens_total': 'telemetry_noise',
                    'person.resident_primary': 'presence', 'zone.home': 'presence', 'automation.example': 'administration',
                    'switch.example_light': 'controlled_by_ha_entities_read', 'input_text.example_prompt': 'free_text',
                    'calendar.example_personal': 'personal_content', 'todo.example_personal': 'personal_content',
                    'sensor.example_dead': 'stale_unavailable'}
        for entity_id in expected:
            self.assertNotIn(entity_id, entities)
        self.assertEqual(sum(reasons['excluded_by_reason'].values()), report['excluded_by_reason'] and sum(report['excluded_by_reason'].values()))
        self.assertEqual(entities['sensor.example_printer_black_ink']['label'], 'Impressora tinta preta')
        self.assertEqual(entities['weather.forecast_home']['attributes'], ['temperature', 'humidity'])
        self.assertEqual(entities['calendar.casa'], {'label': 'calendar.casa', 'attributes': ['start_time'], 'content': 'calendar_events'})
        self.assertEqual(entities['todo.shopping_list']['content'], 'todo_items')
        # The curated seed keeps its label and attributes.
        self.assertEqual(entities['sensor.raspberry_pi_health']['label'], 'Saúde geral do Raspberry')

    def test_every_exclusion_reason_is_classified(self):
        rules = json.loads((HERE / 'rules.json').read_text())
        broker = R.load_broker(str(BROKER))
        exposed, excluded = R.classify(household(), rules, json.loads(SEED.read_text())['entities'], broker.ENTITY, NOW)
        self.assertEqual(excluded['sensor.creta_fuel_level'], 'duplicate_alias')
        self.assertEqual(excluded['sensor.example_tracker_battery'], 'presence')
        self.assertEqual(excluded['device_tracker.vehicle_primary'], 'presence')
        self.assertNotIn('binary_sensor.vehicle_primary_trunk', excluded)
        self.assertFalse(set(exposed) & set(excluded))

    def test_summary_line_carries_counts_and_static_codes_only(self):
        line = R.summary(self.run_once(household()), 'subscriptions_active=1 subscription_expires=1800086400')
        self.assertRegex(line, r'^exposed=\d+ added=\d+ removed=\d+ excluded=\d+ changed=true rules=[0-9a-f]{12} '
                               r'subscriptions_active=1 subscription_expires=1800086400 '
                               r'excluded_by_reason=[a-z_:0-9,]+$')
        self.assertNotIn('.', line.split('rules=')[0])

    def test_second_run_is_unchanged_and_new_entity_is_added(self):
        self.run_once(household())
        before = self.policy.read_bytes()
        report = self.run_once(household())
        self.assertEqual((report['changed'], report['added'], report['removed']), (False, [], []))
        self.assertEqual(self.policy.read_bytes(), before)
        report = self.run_once(household([state('sensor.example_new_device_temperature', '21')]))
        self.assertEqual((report['changed'], report['added']), (True, ['sensor.example_new_device_temperature']))
        self.assertTrue((self.dir / 'state' / 'previous-policy.json').is_file())

    def test_dry_run_writes_nothing(self):
        before = self.policy.read_bytes()
        report = self.run_once(household(), dry_run=True)
        self.assertTrue(report['changed'])
        self.assertEqual(self.policy.read_bytes(), before)
        self.assertFalse((self.dir / 'state').exists())

    def test_fails_closed_on_incomplete_states_and_mass_removal(self):
        before = self.policy.read_bytes()
        with self.assertRaises(R.Stop) as stop:
            self.run_once(household()[:20])
        self.assertEqual(stop.exception.reason, 'home_assistant_states_incomplete')
        self.assertEqual(self.policy.read_bytes(), before)
        self.run_once(household())
        generated = self.policy.read_bytes()
        shrunk = [s for s in household() if not s['entity_id'].startswith('sensor.filler_')]
        shrunk += [state('sensor.other_%03d' % n) for n in range(100)]
        with self.assertRaises(R.Stop) as stop:
            self.run_once(shrunk)
        self.assertEqual((stop.exception.reason, stop.exception.code), ('mass_removal_guard', 65))
        self.assertEqual(self.policy.read_bytes(), generated)

    def test_unreachable_home_assistant_keeps_policy(self):
        before = self.policy.read_bytes()
        with contextlib.redirect_stdout(io.StringIO()) as printed:
            code = R.main(['--rules', self.options['rules'], '--pinned', self.options['pinned'], '--broker', self.options['broker'],
                           '--policy', str(self.policy), '--state-dir', self.options['state_dir'],
                           '--credential-file', str(self.token), '--ha-url', 'http://127.0.0.1:9',
                           '--events', str(self.dir / 'missing.sqlite3')])
        self.assertEqual(code, 69)
        self.assertEqual(printed.getvalue(), 'exposed=unknown changed=false reason=home_assistant_unreachable '
                                             'subscriptions_active=unknown subscription_expires=unknown\n')
        self.assertFalse((self.dir / 'missing.sqlite3').exists())
        self.assertEqual(self.policy.read_bytes(), before)

    def test_subscription_facts_are_a_count_and_an_expiry_only(self):
        path = self.dir / 'events.sqlite3'
        with contextlib.closing(sqlite3.connect(path)) as db:
            db.execute('CREATE TABLE subscriptions(id TEXT, url TEXT, expires REAL, active INTEGER)')
            rows = [('private-id', 'https://private.example', NOW - 5, 1), ('retired', 'https://private.example', NOW + 900, 0)]
            db.executemany('INSERT INTO subscriptions VALUES(?,?,?,?)', rows)
            db.commit()
            self.assertEqual(R.lease(path, NOW), 'subscriptions_active=0 subscription_expires=none')
            db.execute('INSERT INTO subscriptions VALUES(?,?,?,?)', ('current', 'https://private.example', NOW + 86400.7, 1))
            db.commit()
            before = path.read_bytes()
            self.assertEqual(R.lease(path, NOW), 'subscriptions_active=1 subscription_expires=1800086400')
            self.assertEqual(path.read_bytes(), before)
        self.assertEqual(R.lease(self.dir, NOW), 'subscriptions_active=unknown subscription_expires=unknown')

    def test_rules_keep_presence_and_actuators_out_of_read_domains(self):
        rules = json.loads((HERE / 'rules.json').read_text())
        broker = R.load_broker(str(BROKER))
        self.assertEqual(rules['read_domains'], list(broker.READ_DOMAINS))
        for domain in ('person', 'device_tracker', 'zone', 'lock', 'alarm_control_panel', 'camera'):
            self.assertNotIn(domain, rules['read_domains'])
        self.assertEqual(set(rules['content_allow']), {'calendar.casa', 'todo.shopping_list'})

    def test_dashboard_seeds_allow_only_diagnostic_attributes(self):
        tuya = 'binary_sensor.tuya_devices'
        usb = 'sensor.raspberry_pi_system_disk_usb_resets'
        storage = 'sensor.raspberry_pi_raspberry_storage_status'
        self.run_once(household([state(tuya, 'off', monitored_device_count=7, offline_devices=['private']),
                                 state(usb, '0', device='private', kernel_log_complete=False),
                                 state(storage, 'normal', history_reason='insufficient_coverage_on_current_disk',
                                       history_disk='private', filesystem='private'),
                                 state('sensor.raspberry_pi_metrics_raw', 'normal'),
                                 state('alarm_control_panel.example', 'unknown')]))
        entities = json.loads(self.policy.read_text())['entities']
        self.assertIn('monitored_device_count', entities[tuya]['attributes'])
        self.assertNotIn('offline_devices', entities[tuya]['attributes'])
        self.assertIn('kernel_log_complete', entities[usb]['attributes'])
        self.assertNotIn('device', entities[usb]['attributes'])
        self.assertIn('history_reason', entities[storage]['attributes'])
        self.assertNotIn('history_disk', entities[storage]['attributes'])
        self.assertNotIn('filesystem', entities[storage]['attributes'])
        self.assertNotIn('sensor.raspberry_pi_metrics_raw', entities)
        self.assertNotIn('alarm_control_panel.example', entities)

    def test_new_panels_reach_the_assistants_as_simple_values(self):
        # Owner, 31/12/2026: what the panel shows, the assistants must read and explain. Lists and objects never pass.
        published = {
            'sensor.alexa_health': dict(speak_state='offline', listen_state='online', reason='speaker_unavailable',
                                        announced_at=None, failed_at=None, drops=[{'way': 'speak'}]),
            'sensor.zigbee_devices': dict(total=16, offline=1, routers=8, weak=0, hidden_offline=0, devices=[{'n': 'private'}]),
            'sensor.ai_connections_state': dict(checked_at=None, chatgpt_state='ok', claude_state='ok', duet_state='off', duet={'public': True},
                                                chatgpt_access='full', duet_access='partial', chatgpt_missing=0, duet_missing=19, asks_total=10,
                                                chatgpt_can=10, duet_can=4, asks=[{'pt': 'x'}], access={'chatgpt': {}}),
            'sensor.claude_usage': dict(reason=None, read_at=None, week_used=30, week_available=70, week_resets_at=None, session_used=59, session_resets_at=None, pace_per_day=10,
                                        projected=70, runs_out_at=None, tokens_today=10, tokens_total=4321, days={'values': [1]}),
            'sensor.guest_network': dict(until=None, started_at=None, guests=2, last_command='on', last_command_at=None, result='confirmed'),
            'sensor.ai_connections_connectors': dict(checked_at=None, house_chatgpt='ok', house_claude='ok', duet_chatgpt='not_applicable', duet_claude='ok', vault_chatgpt='ok',
                                                     vault_claude='ok', house_chatgpt_used_at=None, house_claude_used_at=None, duet_claude_used_at=None, vault_chatgpt_used_at=None, vault_claude_used_at=None),
            'sensor.ai_connections_entities': dict(delivery='ok', reason=None, tested_at=None, read=408, online=400, offline=6, empty=2, late=0,
                                                   gone=0, error=0, waiting=1, duet_read=None, problems=[{'id': 'sensor.example', 'kind': 'offline'}])}
        self.run_once(household([state(name, 'x', **attributes) for name, attributes in published.items()]))
        entities = json.loads(self.policy.read_text())['entities']
        for name, attributes in published.items():
            simple = {key for key, value in attributes.items() if not isinstance(value, (list, dict))}
            self.assertEqual(set(entities[name]['attributes']), simple, name)

    def test_the_private_name_of_a_work_computer_never_leaves(self):
        # The name can tell where the owner works; the assistants get the state and the times, never free text.
        own = dict(name='Private name', reason=None, can_wake=True, battery=80, plugged=True, screen=None, last_seen_at=None,
                   last_command='hibernate', last_command_at=None, result='confirmed', result_reason=None)
        self.run_once(household([state('sensor.work_computer_%d' % n, 'on', **own) for n in (1, 2, 3)]))
        entities = json.loads(self.policy.read_text())['entities']
        for n in (1, 2, 3):
            self.assertEqual(set(entities['sensor.work_computer_%d' % n]['attributes']), set(own) - {'name', 'reason', 'result_reason'})
        self.run_once(household([state('sensor.work_computer_%s' % n, 'on', friendly_name='Private name') for n in ('4', '1_2', 'work_pc')]))
        self.assertNotIn('Private name', self.policy.read_text())

    def test_raw_facts_of_the_collectors_stay_out(self):
        self.run_once(household([state('sensor.ai_connections_facts'), state('sensor.claude_usage_facts')]))
        self.assertNotIn('_facts', self.policy.read_text())

    def test_local_meter_is_read_and_the_stuck_cloud_power_is_not(self):
        local = ['sensor.kws_306wf_t1_power', 'sensor.kws_306wf_t1_voltage_a', 'sensor.kws_306wf_t1_total_energy']
        cloud = ['sensor.kws_306wf_t1_total_power', 'sensor.kws_306wf_t1_supply_frequency']
        self.run_once(household([state(e) for e in local + cloud]))
        entities = json.loads(self.policy.read_text())['entities']
        for entity in local:
            self.assertIn(entity, entities)
        for entity in cloud:
            self.assertNotIn(entity, entities)

    def test_guide_in_both_languages_names_every_rule(self):
        rules = json.loads((HERE / 'rules.json').read_text())
        reasons = set(rules['excluded_domains'].values()) | {d['reason'] for d in rules['deny_patterns']} | {
            rules['tracker_siblings']['reason'], 'controlled_by_ha_entities_read', 'domain_not_readable', 'invalid_entity_id',
            'personal_content', 'stale_unavailable'} | {a['reason'] for a in rules['aliases']}
        words = set(rules['read_domains']) | set(rules['content_allow']) | set(rules['excluded_domains'])
        for d in rules['deny_patterns']:
            words |= set(__import__('re').sub(r'[()^$]', '', d['pattern']).split('|'))
        for name in ('EXPOSICAO_ENTIDADES_EVA.md', 'EXPOSICAO_ENTIDADES_EVA.en.md'):
            guide = (HERE.parent.parent.parent / 'docs' / name).read_text()
            for word in sorted(reasons | words):
                self.assertIn('`%s`' % word, guide, '%s missing from %s' % (word, name))
            self.assertIn('%d days' % rules['stale_unavailable_days'] if name.endswith('.en.md') else
                          '%d dias' % rules['stale_unavailable_days'], guide)


if __name__ == '__main__':
    unittest.main()
