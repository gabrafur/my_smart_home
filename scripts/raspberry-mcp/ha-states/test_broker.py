"""Synthetic suite for the read-only Home Assistant state broker."""
import json
import unittest
from pathlib import Path

import broker as B

POLICY = B.load_policy(str(Path(__file__).with_name('policy.json')))
NOW = 1_800_000_000.0
ISO = '2026-01-15T08:00:00+00:00'


class FakeHA:
    def __init__(self, rows=None, fail=()):
        self.rows, self.fail, self.calls = rows or {}, set(fail), []

    def state(self, entity_id):
        self.calls.append(entity_id)
        if entity_id in self.fail:
            raise OSError('down')
        return self.rows.get(entity_id)

    def states(self):
        self.calls.append('*')
        if self.fail:
            raise OSError('down')
        return [dict(row, entity_id=key) for key, row in self.rows.items()]

    def history(self, entity_id, start, end):
        self.calls.append(('history', entity_id, start, end))
        if entity_id in self.fail:
            raise OSError('private endpoint')
        return self.rows.get(('history', entity_id), [])

    def calendar_events(self, entity_id, start, end):
        self.calls.append(('calendar', entity_id))
        return self.rows.get(('calendar', entity_id))

    def todo_items(self, entity_id):
        self.calls.append(('todo', entity_id))
        return self.rows.get(('todo', entity_id))


def req(**args):
    return {'name': 'ha_states_read', 'arguments': {'host': 'raspberry', **args}}


class LocationEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.role = 'resident_primary'
        self.canonical = 'device_tracker.resident_primary_location'
        self.app = 'device_tracker.mobile_primary_source_1'
        self.icloud = 'device_tracker.mobile_primary_source_2'
        self.request = {'name': B.LOCATION_EVIDENCE_TOOL, 'arguments': {'host': 'raspberry'}}
        self.ha = FakeHA()

    def tracker(self, observed, reported, state='private_zone'):
        return {'state': state, 'last_updated': B.utc(NOW), 'attributes': {
            'location_observed_at': B.utc(observed), 'source_reported_at': B.utc(reported),
            'binding_role': self.role, 'latitude': '12.34', 'longitude': '-45.67', 'friendly_name': 'private_name'}}

    def evidence(self):
        return B.handle(self.request, POLICY, self.ha, clock=lambda: NOW)

    def test_observed_decision_and_republished_icloud_fix_keep_separate_clocks(self):
        original = NOW - 901
        self.ha.rows[self.icloud] = self.tracker(original, NOW - 5)
        self.ha.rows[self.app] = self.tracker(NOW - 102.1234, NOW - 102.1234)
        canonical = self.tracker(NOW - 103, NOW - 102)
        canonical['attributes'].update(decision_owner='node_red', selection_policy_version=1,
            selected_location_source='Home Assistant App', selection_reason='first_source',
            source_type='gps', location_fresh=True, location_fresh_minutes=15, source_report_fresh_minutes=75,
            location_sources=[{'name': 'Home Assistant App', 'reliable_coordinates': True,
                               'location_observed_at': B.utc(NOW - 102.124), 'last_updated': B.utc(NOW - 102.124)}])
        self.ha.rows[self.canonical] = canonical
        result = self.evidence()
        self.assertEqual(result['state'], 'partial')
        row = result['roles'][self.role]
        self.assertEqual(row['decision']['selected_source'], 'companion_app')
        self.assertEqual(row['decision']['evidence'], 'nodered_publication_observed_in_ha')
        self.assertTrue(row['decision']['gps_position_published'])
        self.assertEqual(row['sources']['companion_app']['eligibility'], 'eligible')
        icloud = row['sources']['icloud']
        self.assertEqual(icloud['eligibility_reason'], 'position_expired')
        self.assertEqual((icloud['position_age_seconds'], icloud['source_report_age_seconds']), (901, 5))
        self.ha.rows[self.icloud]['attributes']['source_reported_at'] = B.utc(NOW)
        again = self.evidence()['roles'][self.role]['sources']['icloud']
        self.assertEqual(again['position_age_seconds'], icloud['position_age_seconds'])
        self.assertEqual(again['source_report_age_seconds'], 0)
        private = ('private_zone', 'private_name', '12.34', '-45.67', 'device_tracker.', self.icloud)
        for value in private:
            self.assertNotIn(value, json.dumps(result))

    def test_unknown_timestamp_does_not_fall_back_to_ha_report_and_missing_state_stays_unknown(self):
        self.ha.rows[self.icloud] = self.tracker(0, NOW)
        row = self.evidence()['roles'][self.role]
        self.assertIsNone(row['sources']['icloud']['location_observed_at'])
        self.assertEqual(row['sources']['icloud']['eligibility_reason'], 'position_timestamp_unconfirmed')
        self.assertEqual(row['sources']['companion_app']['availability'], 'unknown')
        self.assertEqual(row['decision']['evidence'], 'unknown')
        self.ha.rows[self.icloud]['state'] = 'unavailable'
        self.assertEqual(self.evidence()['roles'][self.role]['sources']['icloud']['eligibility_reason'], 'source_unavailable')

    def test_closed_request_and_generic_routes_keep_their_boundaries(self):
        blocked = {**self.request, 'arguments': {'host': 'raspberry', 'entity_id': self.icloud}}
        self.assertEqual(B.handle(blocked, POLICY, self.ha)['state'], 'refused')
        self.assertEqual(B.handle(self.request, {**POLICY, 'revoked': True}, self.ha)['state'], 'refused')
        self.assertEqual(B.handle(req(entity_id=self.icloud), POLICY, self.ha)['state'], 'refused')
        self.assertFalse(self.ha.calls)


class BrokerTests(unittest.TestCase):
    def test_policy_has_no_actuating_or_presence_domains(self):
        for entity_id in POLICY['entities']:
            self.assertRegex(entity_id, B.ENTITY.pattern)
            self.assertNotIn(entity_id.split('.')[0], ('alarm_control_panel', 'lock', 'switch', 'cover', 'person', 'device_tracker'))

    def test_live_value_with_measurement_time_age_and_availability(self):
        ha = FakeHA({'sensor.raspberry_pi_load_5m': {'state': '1.42', 'attributes': {'unit_of_measurement': 'load', 'friendly_name': 'x'},
                     'last_changed': ISO, 'last_updated': ISO, 'last_reported': '2026-01-15T08:00:30+00:00'}})
        out = B.handle(req(entity_id='sensor.raspberry_pi_load_5m'), POLICY, ha,
                       clock=lambda: B.stamp('2026-01-15T08:01:00+00:00'))
        row = out['entities'][0]
        self.assertEqual((out['state'], row['state'], row['unit'], row['available']), ('observed', '1.42', 'load', True))
        self.assertEqual((row['measured_at'], row['age_seconds']), ('2026-01-15T08:00:30+00:00', 30))
        self.assertEqual(row['attributes'], {})
        self.assertEqual(ha.calls, ['sensor.raspberry_pi_load_5m'])

    def test_unavailable_and_missing_are_not_available(self):
        ha = FakeHA({'sensor.controlador_ir_battery': {'state': 'unavailable', 'attributes': {}, 'last_updated': ISO}})
        rows = {r['entity_id']: r for r in B.handle(req(), POLICY, ha, clock=lambda: NOW)['entities']}
        self.assertFalse(rows['sensor.controlador_ir_battery']['available'])
        self.assertEqual(rows['sensor.raspberry_pi_health']['state'], 'missing')
        self.assertFalse(rows['sensor.raspberry_pi_health']['available'])
        self.assertEqual(len(rows), len(POLICY['entities']))
        self.assertEqual(ha.calls, ['*'])

    def test_only_listed_short_attributes_leave(self):
        ha = FakeHA({'sensor.backup_result_git': {'state': 'confirmed', 'last_updated': ISO, 'attributes': {
            'freshness': 'fresh', 'reason': 'none', 'last_attempt_at': ISO, 'last_confirmed_at': None,
            'private_note': 'Rua Exemplo 123', 'friendly_name': 'Backup'}},
            'update.alexa_media_player_update': {'state': 'off', 'last_updated': ISO, 'attributes': {
                'installed_version': 'v5.20.0', 'latest_version': 'release notes with <html> and a long free text ' * 3}}})
        rows = {r['entity_id']: r for r in B.handle(req(), POLICY, ha, clock=lambda: NOW)['entities']}
        self.assertEqual(rows['sensor.backup_result_git']['attributes'],
                         {'reason': 'none', 'freshness': 'fresh', 'last_attempt_at': ISO, 'last_confirmed_at': None})
        self.assertNotIn('Rua', json.dumps(rows))
        self.assertEqual(rows['update.alexa_media_player_update']['attributes']['latest_version'], '[withheld]')

    def test_free_text_state_is_withheld(self):
        ha = FakeHA({'sensor.raspberry_pi_health': {'state': 'Contato: fulano@example.com', 'attributes': {}, 'last_updated': ISO}})
        row = B.handle(req(entity_id='sensor.raspberry_pi_health'), POLICY, ha, clock=lambda: NOW)['entities'][0]
        self.assertEqual(row['state'], '[withheld]')

    def test_unregistered_entities_and_extra_arguments_are_refused_without_reading(self):
        ha = FakeHA()
        for request in (req(entity_id='alarm_control_panel.security_panel'), req(entity_id='lock.vehicle_primary_door_lock'),
                        req(service='turn_on'), {'name': 'ha_light_set', 'arguments': {'host': 'raspberry'}},
                        {'name': 'ha_states_read', 'arguments': {'host': 'other'}}, {'name': 'ha_states_read'}):
            self.assertEqual(B.handle(request, POLICY, ha, clock=lambda: NOW)['state'], 'refused')
        self.assertEqual(ha.calls, [])

    def test_revoked_policy_refuses(self):
        policy = dict(POLICY, revoked=True)
        out = B.handle(req(), policy, FakeHA(), clock=lambda: NOW)
        self.assertEqual((out['state'], out['reason']), ('refused', 'state_reading_disabled'))

    def test_home_assistant_down_is_unknown_not_a_value(self):
        ha = FakeHA(fail=POLICY['entities'])
        out = B.handle(req(), POLICY, ha, clock=lambda: NOW)
        self.assertEqual((out['state'], out['collection_error'], out['entities']), ('unknown', 'home_assistant_unreachable', []))
        out = B.handle(req(entity_id='sensor.raspberry_pi_health'), POLICY, ha, clock=lambda: NOW)
        self.assertEqual((out['state'], out['entities'][0]['collection_error']), ('unknown', 'home_assistant_unreachable'))

    def test_client_has_no_actuating_service_path(self):
        self.assertFalse(any(hasattr(B.HomeAssistant, name) for name in ('switch', 'call_service', 'post', '_request')))
        source = Path(B.__file__).read_text()
        # The only service path is the fixed, read-only todo/get_items with return_response.
        self.assertEqual(sorted(set(__import__('re').findall(r"/api/services/[a-z_/]+", source))), ['/api/services/todo/get_items'])
        with self.assertRaises(B.Refused):
            B.HomeAssistant('t').todo_items('lock.front_door')

    def test_policy_validation_rejects_wider_domains(self):
        path = Path(self.id().replace('.', '_') + '.json')
        try:
            bad = json.loads(Path(__file__).with_name('policy.json').read_text())
            bad['entities']['lock.front_door'] = {'label': 'x', 'attributes': []}
            path.write_text(json.dumps(bad))
            with self.assertRaises(B.Refused):
                B.load_policy(str(path))
        finally:
            path.unlink(missing_ok=True)


def v2_policy(extra=None, count=0):
    entities = {'calendar.casa': {'label': 'Casa', 'attributes': ['start_time'], 'content': 'calendar_events'},
                'todo.shopping_list': {'label': 'Lista de compras', 'attributes': [], 'content': 'todo_items'},
                'weather.forecast_home': {'label': 'Previsão', 'attributes': ['temperature', 'humidity']}}
    for n in range(count):
        entities['sensor.bulk_%03d' % n] = {'label': 'Bulk %d' % n, 'attributes': []}
    entities.update(extra or {})
    return {'schema': 'ha_states_policy_v2', 'enabled': True, 'revoked': False,
            'generated': {'by': 'test', 'exposed': len(entities)}, 'entities': entities}


class GeneratedPolicyTests(unittest.TestCase):
    def test_v2_policy_validates_and_refuses_presence_and_wrong_content(self):
        path = Path(self.id().replace('.', '_') + '.json')
        try:
            path.write_text(json.dumps(v2_policy(count=300)))
            self.assertEqual(len(B.load_policy(str(path))['entities']), 303)
            for bad in ({'person.example_resident': {'label': 'x', 'attributes': []}},
                        {'device_tracker.example_tracker': {'label': 'x', 'attributes': []}},
                        {'sensor.x': {'label': 'x', 'attributes': [], 'content': 'todo_items'}}):
                path.write_text(json.dumps(v2_policy(bad)))
                with self.assertRaises(B.Refused):
                    B.load_policy(str(path))
        finally:
            path.unlink(missing_ok=True)

    def test_listing_filters_by_domain_and_search_and_caps_rows(self):
        policy = v2_policy(count=200)
        rows = {'weather.forecast_home': {'state': 'sunny', 'last_updated': ISO, 'attributes': {
            'temperature': 25.3, 'humidity': 91, 'attribution': 'free text that never leaves'}}}
        ha = FakeHA(rows)
        out = B.handle(req(domain='weather'), policy, ha, clock=lambda: NOW)
        self.assertEqual((out['total'], out['truncated']), (1, False))
        self.assertEqual(out['entities'][0]['attributes'], {'temperature': 25.3, 'humidity': 91})
        self.assertNotIn('free text', json.dumps(out))
        out = B.handle(req(), policy, ha, clock=lambda: NOW)
        self.assertEqual((out['total'], out['truncated'], len(out['entities'])), (203, True, B.MAX_ROWS))
        self.assertEqual(out['domains'], {'calendar': 1, 'todo': 1, 'weather': 1, 'sensor': 200})
        out = B.handle(req(search='Bulk_019'), policy, ha, clock=lambda: NOW)
        self.assertEqual([r['entity_id'] for r in out['entities']], ['sensor.bulk_019'])
        self.assertEqual(ha.calls, ['*', '*', '*'])
        for bad in (req(domain='person'), req(search='<script>'), req(search='x' * 41)):
            self.assertEqual(B.handle(bad, policy, ha, clock=lambda: NOW)['state'], 'refused')

    def test_calendar_content_is_summary_and_time_only(self):
        ha = FakeHA({'calendar.casa': {'state': 'off', 'last_updated': ISO, 'attributes': {
            'start_time': '2026-11-30 08:00:00', 'location': 'Rua Exemplo 123', 'description': 'long'}},
            ('calendar', 'calendar.casa'): [{'summary': 'Visita\ntécnica', 'start': {'dateTime': '2026-11-30T08:00:00-03:00'},
                                            'end': {'dateTime': '2026-11-30T09:00:00-03:00'}, 'location': 'Rua Exemplo 123',
                                            'description': 'Detalhes privados'}]})
        out = B.handle(req(entity_id='calendar.casa'), v2_policy(), ha, clock=lambda: NOW)
        row = out['entities'][0]
        listed = row['content']['events']
        self.assertEqual(listed, [{'summary': 'Visita técnica', 'start': '2026-11-30T08:00:00-03:00',
                                   'end': '2026-11-30T09:00:00-03:00'}])
        self.assertNotIn('Rua', json.dumps(out))
        self.assertNotIn('privados', json.dumps(out))

    def test_todo_items_of_the_allowed_list(self):
        ha = FakeHA({'todo.shopping_list': {'state': '2', 'last_updated': ISO, 'attributes': {}},
                     ('todo', 'todo.shopping_list'): {'service_response': {'todo.shopping_list': {'items': [
                         {'summary': 'Leite', 'status': 'needs_action', 'uid': 'a'}, {'summary': 'Café', 'status': 'needs_action'}]}}}})
        out = B.handle(req(entity_id='todo.shopping_list'), v2_policy(), ha, clock=lambda: NOW)
        self.assertEqual([i['summary'] for i in out['entities'][0]['content']['items']], ['Leite', 'Café'])
        self.assertNotIn('uid', json.dumps(out))
        out = B.handle(req(entity_id='weather.forecast_home'), v2_policy(), ha, clock=lambda: NOW)
        self.assertNotIn('content', out['entities'][0])





class FreshnessAndPagingTests(unittest.TestCase):
    """Eva's acceptance cases: report time vs valid measurement, device_class meaning, one-capture paging."""

    def test_unknown_report_keeps_report_time_but_has_no_measurement_age(self):
        policy = v2_policy({'sensor.backup_result_restore': {'label': 'Restore', 'attributes': []}})
        ha = FakeHA({'sensor.backup_result_restore': {'state': 'unknown', 'attributes': {},
                     'last_changed': ISO, 'last_updated': ISO, 'last_reported': '2026-01-15T08:00:30+00:00'}})
        row = B.handle(req(entity_id='sensor.backup_result_restore'), policy, ha,
                       clock=lambda: B.stamp('2026-01-15T08:01:00+00:00'))['entities'][0]
        self.assertFalse(row['available'])
        self.assertEqual((row['reported_at'], row['report_age_seconds']), ('2026-01-15T08:00:30+00:00', 30))
        self.assertEqual((row['measured_at'], row['age_seconds'], row['age_basis']), (None, None, 'no_valid_value'))

    def test_repeated_report_without_change_keeps_age_low(self):
        policy = v2_policy({'sensor.office_temp': {'label': 'T', 'attributes': []}})
        ha = FakeHA({'sensor.office_temp': {'state': '27', 'attributes': {}, 'last_changed': '2026-01-15T06:00:00+00:00',
                     'last_updated': '2026-01-15T06:00:00+00:00', 'last_reported': '2026-01-15T08:00:50+00:00'}})
        row = B.handle(req(entity_id='sensor.office_temp'), policy, ha, clock=lambda: B.stamp('2026-01-15T08:01:00+00:00'))['entities'][0]
        self.assertEqual((row['age_seconds'], row['age_basis'], row['last_changed']),
                         (10, 'home_assistant_last_report', '2026-01-15T06:00:00+00:00'))

    def test_throttling_reads_use_firmware_clock_and_keep_stale_value_as_history(self):
        mask = B.THROTTLING_ENTITY
        critical = 'binary_sensor.raspberry_pi_hardware_critical'
        cpu = 'sensor.raspberry_pi_cpu_temperature'
        measured = B.utc(NOW - 39600)
        reported = B.utc(NOW - 7)
        ha = FakeHA({
            mask: {'state': '0x80000', 'last_reported': reported, 'attributes': {
                'collected_at': measured, 'throttling_status': 'ok', 'active_cause': 'none', 'under_voltage_now': False,
                'last_observed_hex': 'invalid', 'unlisted_detail': 'internal detail'}},
            critical: {'state': 'off', 'last_reported': reported, 'attributes': {
                'device_class': 'problem', 'collected_at': measured, 'reading_status': 'ok'}},
            cpu: {'state': '60.6', 'last_reported': reported, 'attributes': {'unit_of_measurement': '°C'}},
        })
        rows = B.handle(req(entity_ids=[mask, critical, cpu]), POLICY, ha, clock=lambda: NOW)['entities']
        by_id = {row['entity_id']: row for row in rows}
        self.assertEqual((by_id[cpu]['state'], by_id[cpu]['age_seconds']), ('60.6', 7))
        for entity in (mask, critical):
            row = by_id[entity]
            self.assertEqual((row['state'], row['available'], row['meaning'], row['measured_at'], row['age_seconds']),
                             ('unknown', False, None, None, None))
            self.assertEqual((row['reported_at'], row['collection_error']), (reported, 'firmware_sample_stale'))
            self.assertEqual(set(row['attributes']), set(POLICY['entities'][entity]['attributes']))
            self.assertNotIn('collected_at', row['attributes'])
        self.assertEqual(by_id[mask]['last_observation'], {'value': '0x80000', 'measured_at': measured})
        self.assertFalse({'active_cause', 'last_observed_hex', 'unlisted_detail'} & by_id[mask]['attributes'].keys())
        self.assertIsNone(by_id[mask]['attributes']['under_voltage_now'])
        self.assertEqual(by_id[critical]['last_home_assistant_state'], 'off')

        ha.rows[mask].update(state='not_supported')
        ha.rows[mask]['attributes'].update(throttling_status='host_status_stale', last_observed_hex='0x80000')
        stale = B.handle(req(entity_id=mask), POLICY, ha, clock=lambda: NOW)['entities'][0]
        self.assertEqual((stale['state'], stale['last_observation']),
                         ('unknown', {'value': '0x80000', 'measured_at': measured}))

        ha.rows[critical]['state'] = 'on'
        held = B.handle(req(entity_id=critical), POLICY, ha, clock=lambda: NOW)['entities'][0]
        self.assertEqual((held['state'], held['meaning'], held['last_home_assistant_state']),
                         ('unknown', None, 'on'))

    def test_fresh_throttling_remains_available_with_independent_report_clock(self):
        mask = B.THROTTLING_ENTITY
        measured = B.utc(NOW - 40)
        reported = B.utc(NOW - 5)
        ha = FakeHA({mask: {'state': '0x8', 'last_reported': reported, 'attributes': {
            'collected_at': measured, 'throttling_status': 'ok', 'active_cause': 'thermal',
            'soft_temperature_limit_now': True}}})
        row = B.handle(req(entity_id=mask), POLICY, ha, clock=lambda: NOW)['entities'][0]
        self.assertEqual((row['state'], row['measured_at'], row['age_seconds'], row['age_basis']),
                         ('0x8', measured, 40, 'producer_collected_at'))
        self.assertEqual((row['reported_at'], row['report_age_seconds'], row['attributes']['soft_temperature_limit_now']),
                         (reported, 5, True))
        self.assertEqual(row['last_observation'], {'value': '0x8', 'measured_at': measured})
        self.assertEqual(set(row['attributes']), set(POLICY['entities'][mask]['attributes']))
        for clock in (None, B.utc(NOW + 1)):
            ha.rows[mask]['attributes']['collected_at'] = clock
            row = B.handle(req(entity_id=mask), POLICY, ha, clock=lambda: NOW)['entities'][0]
            self.assertEqual((row['state'], row['measured_at'], row['collection_error']),
                             ('unknown', None, 'firmware_sample_time_unconfirmed'))

    def test_wan_uses_snapshot_time_across_ha_reports_and_read_modes(self):
        entity = 'sensor.roteador_internet'
        other = 'sensor.office_temp'
        policy = v2_policy({entity: {'label': 'WAN', 'attributes': []}, other: {'label': 'T', 'attributes': []}})
        measured, reported = B.utc(NOW - 240), B.utc(NOW - 47)
        raw = {'state': 'conectada', 'last_reported': reported,
               'attributes': {'observed_at': measured, 'firmware': 'private'}}
        ha = FakeHA({entity: raw, other: dict(raw, state='27')})
        first = B.handle(req(entity_id=entity), policy, ha, clock=lambda: NOW)['entities'][0]
        self.assertEqual((first['state'], first['measured_at'], first['age_seconds'], first['age_basis']),
                         ('conectada', measured, 240, 'producer_collected_at'))
        self.assertEqual((first['reported_at'], first['report_age_seconds'], first['attributes']), (reported, 47, {}))

        new_report = B.utc(NOW - 1)
        raw['last_reported'] = new_report
        rows = B.handle(req(entity_ids=[entity, other]), policy, ha, clock=lambda: NOW)['entities']
        rows = {row['entity_id']: row for row in rows}
        repeated = rows[entity]
        self.assertEqual((repeated['state'], repeated['measured_at'], repeated['age_seconds']),
                         ('conectada', measured, 240))
        self.assertEqual((repeated['reported_at'], repeated['report_age_seconds']), (new_report, 1))
        self.assertEqual((rows[other]['measured_at'], rows[other]['age_basis']), (reported, 'home_assistant_last_report'))

        disconnected_at = B.utc(NOW - 20)
        raw.update(state='desconectada', attributes={'observed_at': disconnected_at})
        disconnected = B.handle(req(entity_id=entity), policy, ha, clock=lambda: NOW)['entities'][0]
        self.assertEqual((disconnected['state'], disconnected['measured_at'], disconnected['age_seconds']),
                         ('desconectada', disconnected_at, 20))

    def test_wan_never_uses_ha_report_as_a_missing_or_invalid_sample(self):
        entity = 'sensor.roteador_internet'
        policy = v2_policy({entity: {'label': 'WAN', 'attributes': []}})
        reported = B.utc(NOW - 1)
        for state, attributes in (('conectada', {}), ('conectada', {'observed_at': 'invalid'}),
                                  ('conectada', {'observed_at': '2026-01-15T08:00:00'}),
                                  ('desconectada', {'observed_at': B.utc(NOW + 1)}),
                                  ('indeterminada', {'observed_at': B.utc(NOW - 60)}),
                                  ('unavailable', {'observed_at': B.utc(NOW - 60)})):
            with self.subTest(state=state, attributes=attributes):
                ha = FakeHA({entity: {'state': state, 'last_reported': reported, 'attributes': attributes}})
                row = B.handle(req(entity_id=entity), policy, ha, clock=lambda: NOW)['entities'][0]
                self.assertEqual((row['measured_at'], row['age_seconds'], row['age_basis']),
                                 (None, None, 'producer_sample_time_unconfirmed'))
                self.assertFalse(row['available'])
                self.assertEqual((row['reported_at'], row['report_age_seconds']), (reported, 1))

    def test_lock_binary_sensor_meaning(self):
        policy = v2_policy({'binary_sensor.car_locked': {'label': 'Car', 'attributes': []},
                            'binary_sensor.front_door': {'label': 'Door', 'attributes': []}})
        ha = FakeHA({'binary_sensor.car_locked': {'state': 'on', 'attributes': {'device_class': 'lock'}, 'last_updated': ISO},
                     'binary_sensor.front_door': {'state': 'off', 'attributes': {'device_class': 'door'}, 'last_updated': ISO}})
        rows = {r['entity_id']: r for r in B.handle(req(domain='binary_sensor'), policy, ha, clock=lambda: NOW)['entities']}
        self.assertEqual((rows['binary_sensor.car_locked']['device_class'], rows['binary_sensor.car_locked']['meaning']), ('lock', 'unlocked'))
        self.assertEqual(rows['binary_sensor.front_door']['meaning'], 'closed')

    def test_paging_one_capture_and_exact_ids(self):
        policy = v2_policy(count=244)
        ha = FakeHA({})
        first = B.handle(req(page_size=100), policy, ha, clock=lambda: NOW)
        self.assertEqual((len(first['entities']), first['next_offset'], first['truncated']), (100, 100, True))
        last = B.handle(req(offset=200, page_size=100), policy, ha, clock=lambda: NOW)
        self.assertEqual((len(last['entities']), last['next_offset'], last['truncated']), (47, None, False))
        self.assertEqual(first['capture_id'], last['capture_id'])
        whole = B.handle(req(page_size=B.MAX_PAGE), policy, ha, clock=lambda: NOW)
        self.assertEqual((len(whole['entities']), whole['truncated']), (247, False))
        exact = B.handle(req(entity_ids=['sensor.bulk_010', 'sensor.bulk_002']), policy, ha, clock=lambda: NOW)
        self.assertEqual([r['entity_id'] for r in exact['entities']], ['sensor.bulk_002', 'sensor.bulk_010'])
        for bad in (req(page_size=301), req(offset=-1), req(entity_ids=['person.resident_primary']), req(entity_ids=[]),
                    req(entity_ids=['sensor.bulk_001', 'sensor.bulk_001'])):
            self.assertEqual(B.handle(bad, policy, ha, clock=lambda: NOW)['state'], 'refused', bad)


class HistoryTests(unittest.TestCase):
    entity = 'sensor.raspberry_pi_load_5m'

    def read(self, ha, **args):
        request = {'name': 'ha_history_read',
                   'arguments': {'host': 'raspberry', 'entity_id': self.entity, **args}}
        return B.handle(request, POLICY, ha, lambda: NOW)

    def test_history_privacy_duration_and_pagination(self):
        start = NOW - 7 * 86400
        rows = [
            {'state': '1.5', 'last_changed': B.utc(start)},
            {'state': 'unavailable', 'last_changed': B.utc(NOW - 60)},
            {'state': 'sensitive household value', 'last_changed': B.utc(NOW - 30)},
        ]
        ha = FakeHA({('history', self.entity): [rows]})
        first = self.read(ha, page_size=2)
        self.assertTrue(first['interval_coverage']['coverage_complete'])
        self.assertEqual(first['unavailable_transitions'], 1)
        self.assertEqual(first['duration_seconds']['unavailable'], 30)
        self.assertEqual(first['transitions'][0]['source_timestamp'], None)
        self.assertEqual(first['transitions'][0]['time_basis'], 'window_boundary')
        self.assertEqual(first['next_offset'], 2)
        next_args = {'offset': first['next_offset'], 'window_end': first['window_end'],
                     'expected_digest': first['digest']}
        second = self.read(ha, **next_args)
        self.assertEqual(second['interval_coverage'], first['interval_coverage'])
        self.assertEqual(second['transitions'][0]['state'], 'withheld')
        self.assertNotIn('sensitive', json.dumps(second))
        rows.pop()
        self.assertEqual(self.read(ha, **next_args)['reason'], 'history_window_changed_restart_pagination')

    def test_house_meter_commands_and_limits_have_readable_past(self):
        for entity, raw in (('switch.kws_306wf_t1', 'on'), ('time.kws_306wf_t1_timer', '00:30:00'),
                            ('button.kws_306wf_t1_clear_energy', B.utc(NOW - 60)), ('number.kws_306wf_t1_over_power', '18.0')):
            self.assertNotIn(entity, POLICY['entities'])
            out = self.read(FakeHA({('history', entity): [[{'state': raw, 'last_changed': B.utc(NOW - 60)}]]}), entity_id=entity)
            self.assertEqual(out['transitions'][0]['state'], 'observed', entity)
        self.assertEqual(B.history_value('late', 'sensor.house_energy_meter_status'), ('observed', 'late'))
        self.assertEqual(B.history_value('late', self.entity), ('withheld', None))
        for entity in ('switch.rele_acionador_portao', 'switch.kws_306wf_t1_panel'):
            self.assertEqual(self.read(FakeHA({}), entity_id=entity)['reason'], 'entity_not_registered')

    def test_history_empty_partial_unavailable_and_refusal(self):
        empty = self.read(FakeHA())
        self.assertEqual(empty['state'], 'empty')
        self.assertEqual(empty['interval_coverage']['uncovered_intervals'][0]['reason'],
                         'no_retained_transition_or_initial_state')
        broken = self.read(FakeHA(fail=[self.entity]))
        self.assertEqual(broken['collection_error'], 'recorder_unavailable')
        incomplete = self.read(FakeHA({('history', self.entity): [[{}, {'state': 'unknown',
                           'last_changed': B.utc(NOW - 3600)}]]}))
        self.assertEqual(incomplete['state'], 'partial')
        self.assertIsNone(incomplete['duration_seconds']['unknown'])
        ha = FakeHA()
        self.assertEqual(self.read(ha, entity_id='sensor.unregistered')['reason'], 'entity_not_registered')
        self.assertEqual(self.read(ha, offset=1)['reason'], 'page_anchor_required')
        self.assertEqual(ha.calls, [])

    def test_short_history_window_keeps_anchor_and_bounds(self):
        ha = FakeHA()
        result = self.read(ha, window_minutes=30)
        self.assertEqual(result['window_start'], B.utc(NOW - 1800))
        self.assertEqual(result['window_end'], B.utc(NOW))
        self.assertEqual(result['no_coverage_seconds'], 1800)
        ha.calls.clear()
        self.assertEqual(self.read(ha, window_minutes=10)['reason'], 'parameters_refused')
        self.assertEqual(self.read(ha, window_minutes=30, days=1)['reason'], 'parameters_refused')
        self.assertEqual(ha.calls, [])

    def test_pressure_threshold_scalar_admission_is_exact(self):
        entity = 'binary_sensor.raspberry_pi_cpu_warning'
        rule = POLICY['entities'][entity]
        raw = {'state': 'off', 'attributes': {'threshold': '>= 85 % for 10 min'}}
        self.assertEqual(B.row_from(entity, rule, raw, NOW)['attributes']['threshold'], '>= 85 % for 10 min')
        self.assertEqual(B.row_from('binary_sensor.example', rule, raw, NOW)['attributes']['threshold'], '[withheld]')
        raw['attributes']['threshold'] += ' > private'
        self.assertEqual(B.row_from(entity, rule, raw, NOW)['attributes']['threshold'], '[withheld]')

    def test_memory_pressure_rule_admits_only_the_exact_threshold_and_keeps_native_sample_time(self):
        warning = 'binary_sensor.raspberry_pi_swap_warning'
        critical = 'binary_sensor.raspberry_pi_swap_critical'
        raw = {'state': 'off', 'attributes': {'rule_id': 'low_ram_sustained_psi_v1',
               'threshold': 'RAM < 1536 MiB and < 20% with PSI some over 10 min'}}
        self.assertEqual(B.row_from(warning, POLICY['entities'][warning], raw, NOW)['attributes'], raw['attributes'])
        self.assertEqual(B.row_from(critical, POLICY['entities'][critical], raw, NOW)['attributes']['threshold'], '[withheld]')
        raw['attributes']['rule_id'] = 'legacy_occupancy'
        self.assertEqual(B.row_from(warning, POLICY['entities'][warning], raw, NOW)['attributes']['threshold'], '[withheld]')

        summary = 'sensor.raspberry_pi_memory_pressure'
        policy = POLICY['entities'][summary]
        collected, reported = B.utc(NOW - 40), B.utc(NOW - 1)
        raw = {'state': 'observed', 'last_reported': reported, 'attributes': {'collected_at': collected,
               'psi_some_percent': 0.0007, 'oom_kills_window': 0, 'private': 'private payload'}}
        row = B.row_from(summary, policy, raw, NOW)
        self.assertEqual((row['measured_at'], row['reported_at'], row['age_seconds'], row['age_basis']),
                         (collected, reported, 40, 'producer_collected_at'))
        self.assertEqual((row['attributes']['psi_some_percent'], row['attributes']['oom_kills_window']), (0.0007, 0))
        self.assertNotIn('private', row['attributes'])
        raw['attributes']['collected_at'] = B.utc(NOW + 1)
        self.assertIsNone(B.row_from(summary, policy, raw, NOW)['measured_at'])

    def test_ssd_health_age_is_the_disk_sample_time(self):
        entity = 'sensor.raspberry_pi_system_disk_temperature'
        rule = POLICY['entities'][entity]
        measured, reported = B.utc(NOW - 240), B.utc(NOW - 5)
        raw = {'state': '40', 'last_reported': reported, 'attributes': {
            'measured_at': measured, 'source': 'smartctl_nvme_sntrealtek', 'unit_of_measurement': '\u00b0C',
            'warning_threshold_c': None, 'serial': 'private'}}
        row = B.row_from(entity, rule, raw, NOW)
        self.assertEqual((row['state'], row['unit'], row['available'], row['measured_at'], row['age_seconds'],
                          row['age_basis']), ('40', '\u00b0C', True, measured, 240, 'producer_collected_at'))
        self.assertNotIn('serial', row['attributes'])
        stale = B.row_from(entity, rule, {'state': 'unavailable', 'last_reported': reported, 'attributes': {}}, NOW)
        self.assertEqual((stale['available'], stale['measured_at'], stale['age_seconds']), (False, None, None))
        for name in B.SSD_SMART_ENTITIES:
            self.assertIn('measured_at', POLICY['entities'][name]['attributes'], name)
            self.assertEqual(B.PRODUCER_CLOCKS[name], 'measured_at')

    def test_history_prefix_proves_only_first_returned_transition(self):
        first = B.utc(NOW - 3600)
        result = self.read(FakeHA({('history', self.entity): [[{'state': '1', 'last_changed': first}]]}))
        intervals = result['interval_coverage']
        self.assertEqual(intervals['covered_intervals'], [{'start': first, 'end': B.utc(NOW)}])
        self.assertEqual(intervals['uncovered_intervals'][0]['end'], first)
        self.assertIsNone(intervals['oldest_retained_record_at'])
        self.assertIsNone(intervals['retention_cause'])


class FakeZigbee:
    def __init__(self, bindings=None, contacts=None, fail=False):
        self._b, self._c, self.fail = bindings or {}, contacts or {}, fail

    def bindings(self):
        if self.fail is True:
            raise OSError('registry')
        return self._b

    def contacts(self):
        if self.fail == 'database':
            raise OSError('database')
        return self._c


class ZigbeeActuatorTests(unittest.TestCase):
    IEEE = '0xa4c138483adc374d'
    ID = 'switch.lampada_varanda'

    def zigbee(self, seen_ago=60, **kw):
        return FakeZigbee({self.ID: self.IEEE, 'light.sala': '0xa4c1380000000001'},
                          {self.IEEE: {'last_seen': None if seen_ago is None else NOW - seen_ago, 'type': 'Router'}}, **kw)

    def ha(self, state='on', changed_ago=300, reported_ago=None):
        changed = B.utc(NOW - changed_ago)
        reported = B.utc(NOW - (changed_ago if reported_ago is None else reported_ago))
        return FakeHA({self.ID: {'state': state, 'attributes': {'friendly_name': 'Lâmpada varanda'},
                                 'last_changed': changed, 'last_updated': changed, 'last_reported': reported}})

    def read(self, ha, zigbee, **args):
        return B.handle(req(**args), POLICY, ha, clock=lambda: NOW, zigbee=zigbee)

    def test_recent_device_contact_after_change_is_the_measurement(self):
        out = self.read(self.ha(), self.zigbee(), entity_id=self.ID)
        row = out['entities'][0]
        self.assertEqual((out['state'], row['state'], row['available'], row['label']), ('observed', 'on', True, 'Lâmpada varanda'))
        self.assertEqual((row['origin'], row['confirmation'], row['confirmation_reason']),
                         ('zigbee2mqtt_device_last_seen', 'device_contact_recent', None))
        self.assertEqual((row['measured_at'], row['age_seconds']), (B.utc(NOW - 60), 60))
        self.assertEqual((row['reported_at'], row['report_age_seconds']), (B.utc(NOW - 300), 300))

    def test_home_assistant_report_alone_is_never_physical_confirmation(self):
        # A republished cache moves last_reported to now; the device itself was last heard before the change.
        row = self.read(self.ha(changed_ago=300, reported_ago=1), self.zigbee(seen_ago=900), entity_id=self.ID)['entities'][0]
        self.assertEqual((row['confirmation'], row['confirmation_reason']), ('not_confirmed', 'no_device_contact_since_state_change'))
        self.assertIsNone(row['measured_at'])
        self.assertIsNone(row['age_seconds'])
        self.assertEqual(row['report_age_seconds'], 1)
        self.assertEqual(row['device_last_seen_age_seconds'], 900)

    def test_stale_missing_and_unavailable_give_explicit_reasons(self):
        cases = [(self.ha(changed_ago=9000), self.zigbee(seen_ago=B.DEVICE_CONTACT_MAX_AGE + 1), 'device_contact_stale'),
                 (self.ha(), self.zigbee(seen_ago=None), 'device_last_seen_missing'),
                 (self.ha(state='unavailable'), self.zigbee(), 'device_unavailable'),
                 (FakeHA(), self.zigbee(), 'entity_missing_in_home_assistant'),
                 (self.ha(), self.zigbee(fail='database'), 'zigbee_database_unavailable')]
        for ha, zigbee, reason in cases:
            row = self.read(ha, zigbee, entity_id=self.ID)['entities'][0]
            self.assertEqual((row['confirmation'], row['confirmation_reason']), ('not_confirmed', reason), reason)
            self.assertIsNone(row['measured_at'], reason)

    def test_only_registered_zigbee_ids_and_never_listed(self):
        ha = self.ha()
        self.assertEqual(self.read(ha, self.zigbee(), entity_id='switch.not_zigbee')['reason'], 'entity_not_registered')
        self.assertEqual(self.read(ha, self.zigbee(), entity_id='switch.rele_acionador_portao')['reason'], 'zigbee_actuator_denied')
        self.assertEqual(self.read(ha, self.zigbee(fail=True), entity_id=self.ID)['reason'], 'zigbee_registry_unavailable')
        for args in ({'domain': 'switch'}, {'domain': 'light'}, {'entity_id': 'lock.front'}, {'entity_id': 'cover.garage'}):
            self.assertEqual(self.read(ha, self.zigbee(), **args)['state'], 'refused', args)
        self.assertEqual(self.read(ha, self.zigbee(), entity_ids=[self.ID], search='x')['reason'], 'parameters_refused')
        self.assertEqual(ha.calls, [])
        listing = self.read(FakeHA(), self.zigbee())
        self.assertFalse(any(r['entity_id'].startswith(('switch.', 'light.')) for r in listing['entities']))

    def test_exact_ids_mix_policy_entities_and_actuators(self):
        ha = self.ha()
        ha.rows['sensor.raspberry_pi_load_5m'] = {'state': '1', 'attributes': {}, 'last_updated': ISO}
        out = self.read(ha, self.zigbee(), entity_ids=[self.ID, 'sensor.raspberry_pi_load_5m'])
        rows = {r['entity_id']: r for r in out['entities']}
        self.assertEqual(rows[self.ID]['confirmation'], 'device_contact_recent')
        self.assertNotIn('origin', rows['sensor.raspberry_pi_load_5m'])
        self.assertIsNone(out['collection_error'])

    def test_registry_and_database_parsers_project_only_bindings(self):
        import tempfile, os
        with tempfile.TemporaryDirectory() as folder:
            registry, database = os.path.join(folder, 'r'), os.path.join(folder, 'd')
            with open(registry, 'w') as h:
                json.dump({'data': {'entities': [
                    {'entity_id': self.ID, 'platform': 'mqtt', 'unique_id': self.IEEE + '_switch_zigbee2mqtt', 'disabled_by': None},
                    {'entity_id': 'switch.l1', 'platform': 'mqtt', 'unique_id': self.IEEE + '_switch_l1_zigbee2mqtt', 'disabled_by': None},
                    {'entity_id': 'switch.off', 'platform': 'mqtt', 'unique_id': self.IEEE + '_switch_zigbee2mqtt', 'disabled_by': 'user'},
                    {'entity_id': 'switch.bridge', 'platform': 'mqtt', 'unique_id': 'bridge_0x00124b0033caebcc_permit_join_zigbee2mqtt', 'disabled_by': None},
                    {'entity_id': 'switch.tuya', 'platform': 'tuya', 'unique_id': self.IEEE + '_switch_zigbee2mqtt', 'disabled_by': None},
                    {'entity_id': 'sensor.x', 'platform': 'mqtt', 'unique_id': self.IEEE + '_linkquality_zigbee2mqtt', 'disabled_by': None}]}}, h)
            with open(database, 'w') as h:
                h.write(json.dumps({'ieeeAddr': self.IEEE, 'type': 'Router', 'lastSeen': 1_800_000_000_000, 'networkKey': 'x'}) + '\n')
            sources = B.ZigbeeSources(registry, database)
            self.assertEqual(sources.bindings(), {self.ID: self.IEEE, 'switch.l1': self.IEEE})
            self.assertEqual(sources.contacts(), {self.IEEE: {'last_seen': 1_800_000_000.0, 'type': 'Router'}})



class FakeCoverage:
    def __init__(self, fail=False):
        self.fail = fail

    def load(self):
        if self.fail:
            raise OSError('sources')
        import importlib.util
        spec = importlib.util.spec_from_file_location('rec', str(Path(__file__).parent.parent / 'eva-exposure' / 'reconcile.py'))
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        rules = json.loads((Path(__file__).parent.parent / 'eva-exposure' / 'rules.json').read_text())
        entries = {
            'sensor.raspberry_pi_load_5m': {'entity_id': 'sensor.raspberry_pi_load_5m', 'platform': 'command_line', 'area_id': None, 'device_id': 'd1'},
            'switch.lampada_varanda': {'entity_id': 'switch.lampada_varanda', 'platform': 'mqtt', 'unique_id': '0xa4c138483adc374d_switch_zigbee2mqtt', 'device_id': 'd2'},
            'climate.sala': {'entity_id': 'climate.sala', 'platform': 'lg_thinq', 'device_id': 'd3'},
            'camera.portao': {'entity_id': 'camera.portao', 'platform': 'tuya'},
            'device_tracker.mobile_primary': {'entity_id': 'device_tracker.mobile_primary', 'platform': 'mobile_app'},
            'switch.rele_acionador_portao': {'entity_id': 'switch.rele_acionador_portao', 'platform': 'mqtt', 'unique_id': '0xa4c13858e319be0e_switch_zigbee2mqtt'},
            'sensor.old_disabled': {'entity_id': 'sensor.old_disabled', 'platform': 'template', 'disabled_by': 'user'},
            'sensor.phone_battery': {'entity_id': 'sensor.phone_battery', 'platform': 'mobile_app', 'disabled_by': 'integration'},
        }
        return {'entries': entries, 'device_area': {'d2': 'varanda', 'd3': 'living_room'}, 'area_ids': {'varanda', 'living_room'},
                'rules': rules, 'pinned': {}, 'classify': module.classify, 'generic': {'light', 'switch', 'climate'},
                'denied': {'switch.rele_acionador_portao'}, 'denied_suffix': ('_restart',)}


class CoverageTests(unittest.TestCase):
    def ha(self):
        fresh, old = B.utc(NOW - 60), B.utc(NOW - 3 * 86400)
        return FakeHA({
            'sensor.raspberry_pi_load_5m': {'state': '1', 'attributes': {}, 'last_updated': fresh, 'last_reported': fresh},
            'sensor.raspberry_pi_health': {'state': 'ok', 'attributes': {}, 'last_updated': old, 'last_reported': old},
            'switch.lampada_varanda': {'state': 'on', 'attributes': {}, 'last_updated': fresh},
            'climate.sala': {'state': 'unavailable', 'attributes': {}, 'last_updated': fresh},
            'camera.portao': {'state': 'idle', 'attributes': {'access_token': 'synthetic', 'entity_picture': '/api/x?token=secret'}, 'last_updated': fresh},
            'device_tracker.mobile_primary': {'state': 'home', 'attributes': {}, 'last_updated': fresh},
            'switch.rele_acionador_portao': {'state': 'off', 'attributes': {}, 'last_updated': fresh}})

    def read(self, sources=None, **args):
        zigbee = FakeZigbee({'switch.lampada_varanda': '0xa4c138483adc374d'})
        return B.handle(req(view='coverage', **args), POLICY, self.ha(), clock=lambda: NOW, zigbee=zigbee,
                        sources=sources or FakeCoverage())

    def test_paths_status_and_reasons(self):
        out = self.read(page_size=300)
        rows = {r['entity_id']: r for r in out['items']}
        self.assertEqual((rows['sensor.raspberry_pi_load_5m']['read_path'], rows['sensor.raspberry_pi_load_5m']['status']), ('ha_states_read', 'observed'))
        self.assertEqual(rows['sensor.raspberry_pi_health']['status'], 'no_recent_report')
        self.assertEqual((rows['switch.lampada_varanda']['read_path'], rows['switch.lampada_varanda']['area']), ('ha_states_read_by_exact_id', 'varanda'))
        self.assertEqual(rows['switch.lampada_varanda']['dependencies'], ['homeassistant', 'mosquitto', 'zigbee2mqtt', 'zigbee_coordinator'])
        self.assertEqual((rows['climate.sala']['read_path'], rows['climate.sala']['status']), ('ha_entities_read', 'unavailable'))
        self.assertEqual((rows['switch.rele_acionador_portao']['status'], rows['switch.rele_acionador_portao']['reason']), ('out_of_scope', 'control_denied_entity'))
        self.assertEqual(out['by_domain']['device_tracker']['out_of_scope'], {'presence': 1})
        self.assertEqual(out['withheld_ids'], 2)
        self.assertNotIn('phone_battery', json.dumps(out))
        self.assertNotIn('device_tracker.mobile_primary', json.dumps(out))
        self.assertEqual(out['by_integration']['zigbee2mqtt']['total'], 2)
        self.assertEqual(out['totals']['total'], 9)
        self.assertEqual((rows['sensor.old_disabled']['status'], rows['sensor.old_disabled']['reason']), ('out_of_scope', 'disabled_in_home_assistant'))

    def test_private_names_stay_out_with_or_without_a_live_state(self):
        curated = ['sensor.work_computer_%d' % n for n in (1, 2, 3)]
        private = ['sensor.work_computer_example_company', 'sensor.work_computer_4', 'switch.work_computer_example_company',
                   'update.work_computer_example_company']
        sources, ha = FakeCoverage().load(), self.ha()
        sources['pinned'] = dict.fromkeys(curated, {'label': 'x', 'attributes': []})
        for entity in curated + private + ['sensor.work_computer_registry_only', 'sensor.work_computer_disabled', 'sensor.registry_only']:
            sources['entries'][entity] = {'entity_id': entity, 'platform': 'mqtt', 'disabled_by': 'user' if 'disabled' in entity else None}
        for entity in private + curated[:2]:
            ha.rows[entity] = {'state': 'Example Company', 'attributes': {'device_class': 'example_company'}, 'last_updated': B.utc(NOW)}
        class Sources:
            def load(self):
                return sources
        out = B.handle(req(view='coverage', page_size=300), POLICY, ha, clock=lambda: NOW, zigbee=FakeZigbee({}), sources=Sources())
        rows = {r['entity_id']: r for r in out['items']}
        self.assertEqual(sorted(i for i in rows if 'work_computer' in i), curated)
        self.assertEqual(rows['sensor.registry_only']['reason'], 'not_in_live_states')
        self.assertNotIn('example_company', json.dumps(out).lower().replace(' ', '_'))
        self.assertEqual(out['withheld_ids'], 8)
        # Neither the installed rules nor the curated list are needed to hide them.
        sources['rules'] = dict(sources['rules'], deny_patterns=[d for d in sources['rules']['deny_patterns'] if d['reason'] != 'private_name'])
        for pinned in (sources['pinned'], {}):
            sources['pinned'] = pinned
            out = B.handle(req(view='coverage', page_size=300), POLICY, ha, clock=lambda: NOW, zigbee=FakeZigbee({}), sources=Sources())
            self.assertEqual(sorted(r['entity_id'] for r in out['items'] if 'work_computer' in (r['entity_id'] or '')), curated)
            self.assertNotIn('example_company', json.dumps(out).lower().replace(' ', '_'))
        # A policy that already carries such an id does not serve it, and the curated label is always the fixed one.
        rule = {'label': 'Example Company', 'attributes': ['name', 'example_company', 'battery']}
        policy = dict(POLICY, entities=dict(POLICY['entities'], **{e: rule for e in private + curated}))
        for args in ({}, {'search': 'work_computer'}, {'search': 'company'}, {'domain': 'sensor'}, {'domain': 'update'}, {'view': 'coverage'}, {'entity_ids': curated}):
            out = B.handle(req(**args), policy, ha, clock=lambda: NOW, zigbee=FakeZigbee({}), sources=Sources())
            self.assertEqual(out['state'], 'observed')
            self.assertNotIn('example_company', json.dumps(out).lower().replace(' ', '_'), args)
        self.assertEqual([r['label'] for r in B.handle(req(entity_ids=curated), policy, ha, clock=lambda: NOW, zigbee=FakeZigbee({}))['entities']],
                         ['Computador de trabalho %d' % n for n in (1, 2, 3)])
        for entity in private:
            out = B.handle(req(entity_id=entity), policy, ha, clock=lambda: NOW, zigbee=FakeZigbee({entity: {}}))
            self.assertEqual((out['state'], out['reason']), ('refused', 'entity_not_registered'))
            out = B.history_view({'host': 'raspberry', 'entity_id': entity}, B.public_policy(policy), ha, NOW)
            self.assertEqual((out['state'], out['reason']), ('refused', 'entity_not_registered'))

    def test_private_registry_ids_stay_hidden_in_every_read_path(self):
        private = ['switch.example_mac_address', 'switch.example_phone', 'camera.example_phone', 'light.example_phone']
        sources = FakeCoverage().load()
        sources['entries'] = {name: {'entity_id': name, 'platform': 'mobile_app' if name.endswith('_phone') else 'mqtt'}
                              for name in [*private, 'switch.public_plug', 'camera.public_yard']}

        class Sources:
            def load(self):
                return sources
        policy = dict(POLICY, entities={})
        for radio in ({}, {name: '0xa4c138483adc374d' for name in [*private, 'switch.public_plug']}):
            out = B.handle(req(view='coverage', page_size=300), policy, FakeHA({}), clock=lambda: NOW, zigbee=FakeZigbee(radio), sources=Sources())
            self.assertEqual({row['entity_id'] for row in out['items']} - {None}, {'switch.public_plug', 'camera.public_yard'})
            self.assertEqual(out['withheld_ids'], len(private), out)
            self.assertNotIn('example', json.dumps(out))

    def test_both_times_inside_a_work_computer_are_rewritten(self):
        entity = 'sensor.work_computer_1'
        policy = dict(POLICY, entities={entity: {'label': 'x', 'attributes': ['last_seen_at', 'last_command_at']}})
        for odd in ('2026-12-31T10:00:00' '.1Z', '2026-12-31T10:00:00' '.100Z', '2026-12-31T10:00:00' '.100000Z'):
            rows = {entity: {'state': 'on', 'attributes': {'last_seen_at': odd, 'last_command_at': odd}}}
            for args in ({'entity_id': entity}, {'domain': 'sensor'}):
                text = json.dumps(B.handle(req(**args), policy, FakeHA(rows), clock=lambda: NOW, zigbee=FakeZigbee({}), sources=FakeCoverage()))
                self.assertEqual(text.count('2026-12-31T10:00:00' '.100000+00:00'), 2, text)
                self.assertNotIn(odd, text)

    def test_times_of_a_work_computer_are_rewritten(self):
        entity = 'sensor.work_computer_1'
        odd = '2026-12-31X10:00:00' '.1234567+00:00'
        self.assertIsNotNone(B.stamp(odd))
        policy = dict(POLICY, entities={entity: {'label': 'x', 'attributes': ['last_seen_at']}})
        rows = {entity: {'state': 'on', 'attributes': {'last_seen_at': '2026-99-31T10:00:00Z'}, 'last_changed': odd, 'last_updated': odd, 'last_reported': odd}}
        sources = FakeCoverage().load()
        sources['pinned'] = policy['entities']
        class Sources:
            def load(self):
                return sources
        for args in ({'entity_id': entity}, {'domain': 'sensor'}, {'view': 'coverage'}):
            out = json.dumps(B.handle(req(**args), policy, FakeHA(rows), clock=lambda: NOW, zigbee=FakeZigbee({}), sources=Sources()))
            self.assertNotIn('31X10', out)
            self.assertNotIn('1234567', out)
            self.assertNotIn('2026-99', out)
            self.assertIn('2026-12-31T10:00:00' '.123456+00:00', out)

    def test_history_of_a_work_computer_has_only_foreseen_states(self):
        entity = 'sensor.work_computer_1'
        self.assertEqual([B.history_value(v, entity) for v in ('on', 'hibernating', 'unavailable', 'unknown')],
                         [('observed', 'on'), ('observed', 'hibernating'), ('unavailable', None), ('unknown', None)])
        for value in ('7', 'Example Company', 'missing', '2026-12-31T10:00:00Z'):
            self.assertEqual(B.history_value(value, entity), ('withheld', None))

    def test_coverage_reads_the_curated_entities_of_the_installed_file(self):
        import tempfile
        from pathlib import Path
        here = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            for file, key in (('e', 'entities'), ('d', 'devices'), ('a', 'areas')):
                (root / file).write_text(json.dumps({'data': {key: []}}))
            for file in ('reconcile.py', 'rules.json'):
                (root / file).write_bytes((here / 'eva-exposure' / file).read_bytes())
            (root / 'pinned.json').write_bytes((here / 'ha-states/policy.json').read_bytes())
            pinned = B.CoverageSources(root / 'e', root / 'd', root / 'a', name, str(here / 'ha-lights')).load()['pinned']
        curated = json.loads((here / 'ha-states/policy.json').read_text())['entities']
        self.assertEqual(set(pinned), set(curated))
        self.assertIn('sensor.raspberry_pi_load_5m', pinned)

    def test_work_computers_only_answer_with_foreseen_values(self):
        entity = 'sensor.work_computer_1'
        good = {'can_wake': True, 'battery': 80, 'plugged': False, 'screen': 'off', 'last_seen_at': '2026-12-31T10:00:00' '.000Z',
                'last_command': 'hibernate', 'last_command_at': '2026-12-31T10:00:00Z', 'result': 'confirmed'}
        policy = dict(POLICY, entities={entity: {'label': 'Computador de trabalho 1', 'attributes': list(good)}})
        def read(state, attributes, **args):
            rows = {entity: {'state': state, 'attributes': attributes, 'last_updated': B.utc(NOW), 'last_reported': B.utc(NOW)}}
            return B.handle(req(**(args or {'entity_id': entity})), policy, FakeHA(rows), clock=lambda: NOW, zigbee=FakeZigbee({}),
                            sources=FakeCoverage())
        for state in ('on', 'off', 'hibernating', 'not_answering', 'not_registered'):
            row = read(state, good)['entities'][0]
            self.assertEqual((row['state'], row['attributes'], row['available']), (state, dict(good, last_seen_at='2026-12-31T10:00:00+00:00', last_command_at='2026-12-31T10:00:00+00:00'), True))
        bad = 'Example Company'
        leaks = [dict.fromkeys([*good, 'name', 'device_class', 'unit_of_measurement'], value)
                 for value in (bad, 'example_company', [bad], {'x': bad}, 101, True)]
        for attributes in leaks:
            for args in ({}, {'entity_ids': [entity]}, {'domain': 'sensor'}, {'view': 'coverage'}):
                out = read('example_company', attributes, **args)
                self.assertNotIn('company', json.dumps(out).lower(), args)
                if 'view' not in args:
                    self.assertEqual(out['entities'][0]['state'], 'unknown')

    def test_camera_health_state_only_never_tokens(self):
        out = self.read(domain='camera')
        self.assertEqual([(r['entity_id'], r['read_path'], r['state']) for r in out['items']], [('camera.portao', 'coverage_state_only', 'idle')])
        self.assertNotIn('secret', json.dumps(out))

    def test_filters_paging_and_refusals(self):
        page = self.read(status='out_of_scope', page_size=1)
        self.assertEqual((page['total_items'], len(page['items']), page['next_offset']), (2, 1, 1))
        self.assertEqual(self.read(page_size=2)['capture_id'], self.read(page_size=2, offset=2)['capture_id'])
        for args in ({'status': 'bad'}, {'entity_id': 'sensor.raspberry_pi_load_5m'}, {'domain': 'Bad!'}):
            self.assertEqual(self.read(**args)['state'], 'refused', args)
        self.assertEqual(B.handle(req(status='observed'), POLICY, FakeHA(), clock=lambda: NOW)['state'], 'refused')
        self.assertEqual(self.read(sources=FakeCoverage(fail=True))['collection_error'], 'coverage_sources_unavailable')


if __name__ == '__main__':
    unittest.main()


class FlowEvidenceTests(unittest.TestCase):
    """Internal Recorder windows for flow_proofs: three fixed entities, anchored windows, closed vocabularies."""

    def call(self, ha, anchors, policy=POLICY, **extra):
        return B.handle({'name': 'ha_flow_evidence_read', 'arguments': {'host': 'raspberry', 'anchors': anchors, **extra}},
                        policy, ha, clock=lambda: NOW)

    def test_windows_states_and_refusals(self):
        iso = B.utc
        ha = FakeHA({('history', 'alarm_control_panel.security_panel'): [[
            {'last_changed': iso(NOW - 800), 'state': 'disarmed'}, {'last_changed': iso(NOW - 590), 'state': 'arming'},
            {'last_changed': iso(NOW - 530), 'state': 'armed_away'}, {'last_changed': iso(NOW - 500), 'state': 'Code 1234'}]]})
        out = self.call(ha, {'alarm': NOW - 600})
        rows = out['evidence']['alarm']['transitions']
        self.assertEqual([r['state'] for r in rows], ['disarmed', 'arming', 'armed_away', 'withheld'])
        self.assertEqual(rows[0]['time_basis'], 'window_boundary')
        self.assertNotIn('1234', json.dumps(out))
        self.assertEqual(ha.calls[0][1:], ('alarm_control_panel.security_panel', iso(NOW - 720), iso(NOW)))
        for bad in ({'lock': NOW}, {'alarm': NOW - 9 * 86400}, {'alarm': 'yesterday'}, {}):
            self.assertEqual(self.call(FakeHA(), bad)['reason'], 'parameters_refused')
        self.assertEqual(self.call(FakeHA(), {'alarm': NOW}, entity_id='x')['reason'], 'parameters_refused')
        self.assertEqual(self.call(FakeHA(), {'alarm': NOW}, policy=dict(POLICY, revoked=True))['reason'], 'state_reading_disabled')
        down = self.call(FakeHA(fail={'switch.rele_acionador_portao'}), {'garage_relay': NOW - 100})
        self.assertEqual(down['evidence']['garage_relay']['collection_error'], 'recorder_unavailable')
