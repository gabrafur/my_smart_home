"""Exercise only synthetic inventories, retained diagnostics and logs."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import broker as b

NOW = 1800000000
DEVICE = 'synthetic_router'
ADDRESS = '0x0011223344556677'


class DiagnosticsTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)

    def write(self, relative, data):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data if isinstance(data, str) else json.dumps(data))

    def request(self, name, **args):
        return b.handle({'name': name, 'arguments': {'host': 'raspberry', **args}}, self.root, NOW)

    def registered(self):
        self.write('zigbee2mqtt/configuration.yaml', f"devices:\n  '{ADDRESS}':\n    friendly_name: {DEVICE}\n")
        self.write('zigbee2mqtt/database.db', {'ieeeAddr': ADDRESS, 'type': 'Router',
                   'lastSeen': (NOW - 90) * 1000, 'powerSource': 'DC Source', 'secret': 'fixture-only'})
        self.write('zigbee2mqtt/state.json', {ADDRESS: {'linkquality': 61}})
        self.write(b.ZIGBEE_CONTEXT, {'zigbee_paths_v1': {ADDRESS: {
            'observed_at': (NOW - 120) * 1000, 'path': [ADDRESS, 'private-hop']}}})

    def test_device_confirmed_measurement_and_unknown_availability(self):
        self.registered()
        out = self.request('zigbee_devices_read', device=DEVICE)
        self.assertEqual(out['state'], 'observed')
        row = out['items'][0]
        self.assertEqual(row['map_age_seconds'], 120)
        self.assertEqual(row['availability'], 'unknown')
        self.assertEqual(row['linkquality'], 61)
        self.assertIsNone(row['linkquality_measured_at'])
        self.assertEqual(row['last_seen_at'], b.utc(NOW - 90))
        self.assertNotIn(ADDRESS, json.dumps(out))
        self.assertNotIn('private-hop', json.dumps(out))
        self.assertEqual(self.request('zigbee_devices_read', device='unregistered')['state'], 'refused')
        (self.root / b.ZIGBEE_CONTEXT).unlink()
        self.assertEqual(self.request('zigbee_devices_read')['state'], 'partial')

    def test_hardware_address_used_as_name_stays_private(self):
        self.registered()
        self.write('zigbee2mqtt/configuration.yaml', f"devices:\n  '{ADDRESS}':\n    friendly_name: {ADDRESS}\n")
        row = self.request('zigbee_devices_read')
        self.assertEqual(row['state'], 'empty')
        self.assertNotIn(ADDRESS, json.dumps(row))

    def test_device_logs_filter_exact_name_and_withhold_payload(self):
        self.registered()
        date = b.utc(NOW - 10 - 3 * 3600).replace('T', ' ')[:19]
        path = 'zigbee2mqtt/log/2027-01-15.08-00-00/log.log'
        self.write(path, f"[{date}] error: z2m: '{DEVICE}' MAC_NO_ACK private token\n"
                         f"[{date}] error: z2m: '{DEVICE}_suffix' NWK_NO_ROUTE\n")
        with patch.dict('os.environ', {'ZIGBEE_LOG_TZ': 'America/Sao_Paulo'}):
            out = self.request('zigbee_devices_read', view='logs', device=DEVICE)
        self.assertEqual(out['items'], [{'at': b.utc(NOW - 10), 'code': 'mac_no_ack'}])
        self.assertNotIn('private', json.dumps(out))
        (self.root / path).unlink()
        self.assertEqual(self.request('zigbee_devices_read', view='logs', device=DEVICE)['state'], 'partial')

    def test_zigbee_network_projects_monitor_coordinator_and_log_counts(self):
        self.write(b.ZIGBEE_CONTEXT, {
            'zigbee_network_monitor_state_v1': {'phase': 'online', 'raw_state': 'online', 'incident_open': False,
                                                'last_checked_at': b.utc(NOW - 60), 'last_outage_at': b.utc(NOW - 86400)},
            'zigbee_path_scan': {'status': 'ok', 'at': (NOW - 600) * 1000, 'pending': False, 'transaction': 'private-tx'},
            'zigbee_path_policy_v1': {'scan_interval_min': 60},
            'zigbee_route_incidents_v1': {'a': {'incident_open': True, 'ieee': ADDRESS}, 'b': {'incident_open': False}}})
        self.write('zigbee2mqtt/coordinator_backup.json', '{"network_key": "private-key"}')
        os.utime(self.root / 'zigbee2mqtt/coordinator_backup.json', (NOW - 300, NOW - 300))
        local = lambda seconds: b.utc(seconds - 3 * 3600).replace('T', ' ')[:19]
        self.write('zigbee2mqtt/log/2027-01-15.08-00-00/log.log',
                   f"[{local(NOW - 7200)}] info: \tz2m: zigbee-herdsman started (resumed)\n"
                   f"[{local(NOW - 7200)}] info: \tz2m: Coordinator firmware version: "
                   """'{"meta":{"revision":20261129},"type":"ZStack3x0"}'\n"""
                   f"[{local(NOW - 100)}] error: \tz2m: Failed to execute routing table for 'x'\n"
                   f"[{local(NOW - 90)}] error: \tzh:adapter:zstack: private failure\n"
                   f"[{local(NOW - 80)}] warning: \tz2m: Failed to ping 'x'\n"
                   f"[{local(NOW - 90000)}] error: \tzh:adapter:zstack: too old\n")
        with patch.dict('os.environ', {'ZIGBEE_LOG_TZ': 'America/Sao_Paulo'}):
            out = b.handle({'name': 'infrastructure_observation', 'arguments': {'host': 'raspberry', 'view': 'zigbee_network'}},
                           self.root, NOW)
        self.assertEqual(out['state'], 'observed')
        self.assertEqual(out['network_monitor']['phase'], 'online')
        self.assertEqual(out['path_scan'], {'status': 'ok', 'pending': False, 'at': b.utc(NOW - 600), 'age_seconds': 600,
                                            'producer_interval_seconds': 3600})
        self.assertEqual(out['open_route_incidents'], 1)
        self.assertEqual(out['coordinator'], {'firmware': {'type': 'ZStack3x0', 'revision': 20261129},
                                              'last_backup_at': b.utc(NOW - 300), 'last_backup_age_seconds': 300,
                                              'adapter_errors_24h': 1})
        self.assertEqual(out['zigbee2mqtt']['last_start_at'], b.utc(NOW - 7200))
        self.assertEqual(out['zigbee2mqtt']['log_24h']['errors'], 2)
        self.assertEqual(out['zigbee2mqtt']['log_24h']['network_map_device_failures'], 1)
        text = json.dumps(out)
        for private in ('private', ADDRESS):
            self.assertNotIn(private, text)
        (self.root / b.ZIGBEE_CONTEXT).unlink()
        out = b.handle({'name': 'infrastructure_observation', 'arguments': {'host': 'raspberry', 'view': 'zigbee_network'}}, self.root, NOW)
        self.assertEqual(out['state'], 'partial')
        self.assertIn('nodered_network_monitor', out['sources_missing'])

    def test_flow_inventory_partial_pagination_and_only_closed_codes(self):
        self.assertEqual(self.request('nodered_flow_errors_read')['state'], 'unavailable')
        self.write(b.TABS, [{'type': 'tab', 'id': 'tab_a', 'label': 'First'}, {'type': 'tab', 'id': 'tab_b', 'label': 'Second'}])
        self.assertEqual(self.request('nodered_flow_errors_read')['state'], 'partial')
        self.write(b.INDEX, {'schema_version': 1, 'observed_at': b.utc(NOW), 'records': [{
            'observed_at': b.utc(NOW - 1), 'context': {'flow': 'tab_a'},
            'error': {'reason_codes': ['timeout', 'private_fixture_name'], 'stack': 'private fixture'},
        }]})
        first = self.request('nodered_flow_errors_read', page_size=1)
        self.assertEqual(first['items'][0]['latest_error']['codes'], ['timeout'])
        self.assertNotIn('private', json.dumps(first))
        second = self.request('nodered_flow_errors_read', offset=first['next_offset'],
                              window_end=first['window_end'], expected_digest=first['digest'])
        self.assertEqual(second['items'][0]['error_state'], 'unknown')
        self.assertEqual(self.request('nodered_flow_errors_read', search='missing')['state'], 'empty')
        self.assertEqual(self.request('nodered_flow_errors_read', offset=1)['state'], 'refused')

    def test_flow_errors_attribute_only_unambiguous_retained_notification_identity(self):
        self.write(b.TABS, [
            {'type': 'tab', 'id': 'tab', 'label': 'First'},
            {'type': 'tab', 'id': 'tab_a', 'label': 'Second'},
            {'type': 'function', 'id': 'private.node', 'z': 'tab_a'},
            {'type': 'function', 'id': 'a_b', 'z': 'tab'},
            {'type': 'function', 'id': 'b', 'z': 'tab_a'},
        ])
        matching = hashlib.sha256(b'nodered_observabilidade_global_node_error_tab_a_private_node').hexdigest()
        ambiguous = hashlib.sha256(b'nodered_observabilidade_global_node_error_tab_a_b').hexdigest()
        self.write(b.INDEX, {'schema_version': 1, 'observed_at': b.utc(NOW - 90), 'records': [
            {'notification_id': ambiguous, 'observed_at': b.utc(NOW - 90), 'context': {'flow': None},
             'error': {'reason_codes': ['connection_refused']}},
            {'notification_id': matching, 'observed_at': b.utc(NOW - 120), 'context': {'flow': None},
             'error': {'reason_codes': ['timeout', 'private_reason']}},
        ]})
        result = self.request('nodered_flow_errors_read')
        self.assertEqual(result['age_seconds'], 90)
        self.assertEqual(result['freshness_basis'], 'last_error_index_write_not_heartbeat')
        self.assertEqual(result['items'][0]['error_state'], 'unknown')
        self.assertEqual(result['items'][1]['latest_error'], {'at': b.utc(NOW - 120), 'codes': ['timeout']})
        self.assertNotIn(matching, json.dumps(result))
        self.assertNotIn('private', json.dumps(result))


class AutomationRunTest(DiagnosticsTest):
    """Exterior lighting: deployed targets, last persisted operation, Zigbee2MQTT evidence per target (UTC logs)."""

    def setup_run(self, lines, expected='on', confirmation_failed=False, awaiting=True, trigger=None, issued=NOW - 900):
        node = {'id': b.EXTERIOR_TARGETS_NODE, 'z': b.EXTERIOR_TAB, 'type': 'api-current-state',
                'outputProperties': [{'value': '$entities("switch.lamp_a").state & $entities("switch.lamp_b").state'
                                               ' & $entities("switch.lamp_c").state & $entities("switch.lamp_d").state'}]}
        self.write(b.TABS, [node])
        self.write(b.EXTERIOR_CONTEXT, {'external_pending_v1': {'version': 2, 'expected': expected, 'issued_at': issued * 1000,
                                                                'operation_id': 'op1', **({'trigger': trigger} if trigger else {})},
                                        'external_confirmation_incident_v1': {'operation_id': 'op1', 'failed': confirmation_failed,
                                                                              'incident_open': False, 'awaiting_fresh_report': awaiting}})
        fmt = lambda t: b.dt.datetime.fromtimestamp(t, b.dt.timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
        body = ''.join('[%s] %s\n' % (fmt(issued + offset), text) for offset, text in lines)
        self.write('zigbee2mqtt/log/' + fmt(issued)[:10] + '.00-00-00/log.log', body)
        return issued

    def pub(self, name, state):
        return "info: \tz2m:mqtt: MQTT publish: topic 'zigbee2mqtt/%s', payload '{\"linkquality\":30,\"state\":\"%s\"}'" % (name, state)

    def failed_set(self, name, direction):
        return f"error: z2m: Publish 'set' 'state' to '{name}' failed: ZCL command genOnOff.{direction}() NWK_NO_ROUTE"

    def run_view(self, end=NOW):
        return b.handle({'name': 'infrastructure_observation', 'arguments': {'host': 'raspberry', 'view': 'automation_runs'}},
                        self.root, end)

    def test_device_journal_is_read_only_and_scoped(self):
        issued = self.setup_run([])
        row = dict(state='out_of_service', count=4, limit=4, source='bridge_logging', episode_id='run_lamp_a',
                   last_execution='op1', failure_code='nwk_no_route', entered_at=issued*1000)
        event = dict(id='lamp_a', state='out_of_service', source='bridge_logging', episode_id='run_lamp_a',
                     at=issued*1000, recorded_at=issued*1000)
        book = dict(version=1, devices={'lamp_a': row, 'secret': row}, events=[event, dict(event, id='secret')])
        self.write(b.EXTERIOR_CONTEXT, {'external_service_v1': book})
        service = self.run_view()['target_service']
        self.assertEqual(service['by_target']['lamp_a']['count'], 4)
        self.assertEqual(service['events'][0]['episode_id'], 'run_lamp_a')
        self.assertEqual(service['delivery'], 'not_verified')
        self.assertNotIn('secret', json.dumps(service))
        self.assertEqual(service, self.run_view()['target_service'])
        row.update(state='active', count=0, returned_at=(issued+60)*1000, source='device_announce')
        book['events'].append(dict(event, state='active', source='device_announce',
                                   at=(issued+60)*1000, recorded_at=(issued+60)*1000))
        self.write(b.EXTERIOR_CONTEXT, {'external_service_v1': book})
        returned = self.run_view()['target_service']
        self.assertEqual(returned['by_target']['lamp_a']['count'], 0)
        self.assertEqual([e['state'] for e in returned['events']], ['out_of_service', 'active'])
        self.assertEqual(len({e['notification_object_id'] for e in returned['events']}), 1)

    def test_changed_failed_already_and_missing(self):
        self.setup_run([(-7200, self.pub('lamp_a', 'OFF')), (-7200, self.pub('lamp_b', 'ON')), (-7200, self.pub('lamp_c', 'OFF')),
                        (-7200, self.pub('lamp_d', 'OFF')),
                        (0, self.pub('lamp_a', 'ON')), (0, self.pub('lamp_b', 'ON')),
                        (42, self.failed_set('lamp_c', 'on')),
                        (-30000, self.pub('lamp_a', 'ON')), (-29000, self.pub('lamp_a', 'OFF'))])
        out = self.run_view()
        run = out['runs'][0]
        verdict = {t['device']: (t['verdict'], t['verdict_reason']) for t in run['targets']}
        self.assertEqual(verdict['lamp_a'], ('changed_state', 'device_reported_change_to_expected_within_window'))
        self.assertEqual(verdict['lamp_b'], ('already_expected', 'already_in_expected_state_before_command'))
        self.assertEqual(verdict['lamp_c'], ('failed', 'command_failed_at_radio'))
        self.assertEqual(verdict['lamp_d'], ('insufficient_evidence', 'no_zigbee2mqtt_record_for_target_in_window'))
        self.assertEqual((run['trigger'], run['trigger_reason']), (None, 'not_recorded_by_flow'))
        # The flow had not concluded (still awaiting a fresh report): that is not a success claim to disagree with.
        self.assertEqual(run['flow_outcome'], 'inconclusive_awaiting_fresh_report')
        self.assertEqual(run['flow_outcome_source'], 'external_confirmation_incident_v1')
        self.assertEqual(run['flow_confirmation'], {'failed': False, 'incident_open': False, 'awaiting_fresh_report': True})
        snapshot = run['flow_confirmation_snapshot']
        self.assertEqual((snapshot['role'], snapshot['observed_at'], snapshot['age_seconds']), ('outcome_fallback', None, None))
        self.assertFalse(run['flow_confirmation_disagrees_with_device_evidence'])
        self.assertEqual(out['targets_source'], 'deployed_flow_confirmation_node')

    def test_recorded_trigger_and_concluded_success_against_divergent_device(self):
        lines = [(-60, self.pub('lamp_a', 'OFF')), (2, self.pub('lamp_a', 'OFF'))]
        self.setup_run(lines, awaiting=False, trigger='sunset')
        run = self.run_view()['runs'][0]
        self.assertEqual((run['trigger'], run['trigger_reason'], run['flow_outcome']), ('sunset', 'recorded_by_flow', 'succeeded'))
        self.assertTrue(run['flow_confirmation_disagrees_with_device_evidence'])
        self.setup_run(lines, awaiting=False, trigger='unrecorded')
        run = self.run_view()['runs'][0]
        self.assertEqual((run['trigger'], run['trigger_reason']), (None, 'flow_source_outside_known_triggers'))
        self.setup_run(lines, awaiting=False, trigger='$(reboot)')
        self.assertEqual(self.run_view()['runs'][0]['trigger_reason'], 'not_recorded_by_flow')
        self.setup_run(lines, confirmation_failed=True, awaiting=False, trigger='manual')
        run = self.run_view()['runs'][0]
        self.assertEqual((run['flow_outcome'], run['flow_confirmation_disagrees_with_device_evidence']), ('failed', False))

    def test_concluded_run_is_read_from_the_durable_last_operation(self):
        issued = self.setup_run([(-60, self.pub('lamp_a', 'OFF')), (0, self.pub('lamp_a', 'ON'))], awaiting=False)
        self.write(b.EXTERIOR_CONTEXT, {'external_pending_v1': None,
                                        'external_last_operation_v1': {'version': 1, 'operation_id': 'op1', 'issued_at': issued * 1000,
                                                                       'expected': 'on', 'trigger': 'sunrise'},
                                        'external_confirmation_incident_v1': {'operation_id': 'op1', 'failed': False,
                                                                              'incident_open': False, 'awaiting_fresh_report': False}})
        run = self.run_view()['runs'][0]
        self.assertEqual((run['operation_id'], run['trigger'], run['flow_outcome']), ('op1', 'sunrise', 'succeeded'))
        self.assertEqual({t['device']: t['verdict'] for t in run['targets']}['lamp_a'], 'changed_state')

    def test_flow_closed_per_target_result_is_projected(self):
        issued = self.setup_run([(-60, self.pub('lamp_a', 'OFF')), (0, self.pub('lamp_a', 'ON')),
                                 (3, self.failed_set('lamp_d', 'on'))])
        result = {'version': 1, 'operation_id': 'op1', 'issued_at': issued * 1000, 'expected': 'on', 'trigger': 'sunset',
                  'closed_at': (issued + 4) * 1000, 'close_reason': 'all_targets_concluded', 'outcome': 'target_failure',
                  'command_repeated': False, 'notice': 'failure_notice',
                  'targets': [{'id': 'lamp_a', 'label': 'x', 'verdict': 'confirmed', 'reason': 'zigbee_reported_expected_state_after_command',
                               'failure_code': None},
                              {'id': 'lamp_d', 'label': 'y', 'verdict': 'failed', 'reason': 'command_failed_at_radio',
                               'failure_code': 'nwk_no_route'}]}
        self.write(b.EXTERIOR_CONTEXT, {'external_pending_v1': None, 'external_operation_result_v1': result,
                                        'external_last_operation_v1': {'version': 1, 'operation_id': 'op1', 'issued_at': issued * 1000,
                                                                       'expected': 'on', 'trigger': 'sunset'}})
        run = self.run_view()['runs'][0]
        self.assertEqual(run['flow_outcome'], 'closed_target_failure')
        closed = run['flow_target_result']
        self.assertEqual((closed['close_reason'], closed['notice'], closed['command_repeated'], closed['closed_at']),
                         ('all_targets_concluded', 'failure_notice', False, b.utc(issued + 4)))
        self.assertEqual(closed['targets'][1], {'device': 'lamp_d', 'verdict': 'failed', 'reason': 'command_failed_at_radio',
                                                'failure_code': 'nwk_no_route'})
        self.assertFalse(run['flow_confirmation_disagrees_with_device_evidence'])
        # A closed success that a device contradicts is a disagreement; a result of another operation is ignored.
        result.update(outcome='all_confirmed', notice='none')
        self.write(b.EXTERIOR_CONTEXT, {'external_operation_result_v1': result,
                                        'external_last_operation_v1': {'operation_id': 'op1', 'issued_at': issued * 1000, 'expected': 'on'}})
        run = self.run_view()['runs'][0]
        self.assertEqual((run['flow_outcome'], run['flow_confirmation_disagrees_with_device_evidence']), ('closed_all_confirmed', True))
        # A command issued before the durable record existed survives only in the closed result.
        self.write(b.EXTERIOR_CONTEXT, {'external_pending_v1': None, 'external_operation_result_v1': result})
        run = self.run_view()['runs'][0]
        self.assertEqual((run['operation_id'], run['trigger'], run['flow_outcome']), ('op1', 'sunset', 'closed_all_confirmed'))
        for bad in ({**result, 'operation_id': 'other'}, {**result, 'outcome': '$(x)'},
                    {**result, 'targets': [{'id': 'Lamp A!', 'verdict': 'confirmed'}]}):
            self.write(b.EXTERIOR_CONTEXT, {'external_operation_result_v1': bad,
                                            'external_last_operation_v1': {'operation_id': 'op1', 'issued_at': issued * 1000, 'expected': 'on'}})
            run = self.run_view()['runs'][0]
            self.assertEqual((run['flow_outcome'], run['flow_target_result']), ('not_recorded_for_this_operation', None))

    def test_closed_radio_failure_keeps_earlier_ha_confirmation_as_history(self):
        issued = self.setup_run([(2, self.pub('lamp_a', 'ON')), (3, self.pub('lamp_b', 'ON')), (4, self.pub('lamp_c', 'ON')),
                                 (42, self.failed_set('lamp_d', 'on'))])
        operation = {'operation_id': 'op1', 'issued_at': issued * 1000, 'expected': 'on', 'trigger': 'sunset'}
        flags = {'failed': False, 'incident_open': False, 'awaiting_fresh_report': True}
        confirmation = {**flags, 'operation_id': 'op1', 'observed_at': (issued + 5) * 1000}
        result = {**operation, 'closed_at': (issued + 42) * 1000, 'close_reason': 'all_targets_concluded',
                  'outcome': 'target_failure', 'notice': 'failure_notice', 'command_repeated': False,
                  'targets': [{'id': lamp, 'verdict': 'confirmed'} for lamp in ('lamp_a', 'lamp_b', 'lamp_c')] +
                             [{'id': 'lamp_d', 'verdict': 'failed', 'failure_code': 'nwk_no_route'}]}
        context = {'external_pending_v1': None, 'external_last_operation_v1': operation,
                   'external_confirmation_incident_v1': confirmation, 'external_operation_result_v1': result}
        self.write(b.EXTERIOR_CONTEXT, context)
        run = self.run_view()['runs'][0]
        self.assertEqual(run['flow_outcome'], 'closed_target_failure')
        self.assertIsNone(run['flow_confirmation'])
        self.assertEqual(run['flow_outcome_source'], 'external_operation_result_v1')
        self.assertEqual(run['flow_confirmation_snapshot'], {
            'source': 'external_confirmation_incident_v1', 'scope': 'home_assistant_confirmation', 'role': 'historical',
            'observed_at': b.utc(issued + 5), 'age_seconds': NOW - (issued + 5), **flags,
        })
        closed = run['flow_target_result']
        self.assertEqual(closed['closed_at'], b.utc(issued + 42))
        self.assertEqual([t['verdict'] for t in closed['targets']], ['confirmed', 'confirmed', 'confirmed', 'failed'])
        self.assertEqual(closed['targets'][-1]['failure_code'], 'nwk_no_route')
        self.assertFalse(closed['command_repeated'])
        self.assertFalse(run['flow_confirmation_disagrees_with_device_evidence'])

        for observed_at in ((issued - 1) * 1000, (NOW + 1) * 1000, 'invalid'):
            with self.subTest(observed_at=observed_at):
                confirmation['observed_at'] = observed_at
                self.write(b.EXTERIOR_CONTEXT, context)
                snapshot = self.run_view()['runs'][0]['flow_confirmation_snapshot']
                self.assertEqual((snapshot['observed_at'], snapshot['age_seconds']), (None, None))

        confirmation['operation_id'] = 'other'
        self.write(b.EXTERIOR_CONTEXT, context)
        run = self.run_view()['runs'][0]
        self.assertIsNone(run['flow_confirmation_snapshot'])
        self.assertEqual(run['flow_outcome'], 'closed_target_failure')

    def test_reverted_state_and_unattributed_manual_change(self):
        self.setup_run([(-60, self.pub('lamp_a', 'OFF')), (0, self.pub('lamp_a', 'ON')), (300, self.pub('lamp_a', 'OFF')),
                        (-5000, self.pub('lamp_b', 'OFF')), (-4000, self.pub('lamp_b', 'ON'))])
        out = self.run_view()
        target = out['runs'][0]['targets'][0]
        self.assertEqual((target['verdict'], target['state_after_window'], target['state_change_attribution']),
                         ('changed_state', 'off', 'unproven'))
        self.assertIn({'at': b.utc(NOW - 900 + 300), 'device': 'lamp_a', 'value': 'off'}, out['unattributed_state_changes_24h'])
        self.assertIn({'at': b.utc(NOW - 900 - 4000), 'device': 'lamp_b', 'value': 'on'}, out['unattributed_state_changes_24h'])

    def test_december_12_sunset_and_13_sunrise_report_regressions(self):
        # Keep the sequence and the log's second precision, with synthetic clocks and device names.
        cases = [('2026-12-12T20:00:00.800+00:00', 'sunset', 'on', 'changed_state', 'unproven'),
                 ('2026-12-13T07:00:00.060+00:00', 'sunrise', 'off', 'already_expected', None)]
        lamps = ('lamp_a', 'lamp_b', 'lamp_c')
        for stamp, trigger, expected, verdict, attribution in cases:
            with self.subTest(trigger=trigger):
                issued = b.dt.datetime.fromisoformat(stamp).timestamp()
                lines = [(-6000, self.pub(lamp, 'OFF')) for lamp in (*lamps, 'lamp_d')]
                lines += [(offset, self.pub(lamp, expected.upper())) for lamp, offset in zip(lamps, (0, 0, 1))]
                lines += [(26, self.failed_set('lamp_d', expected))]
                self.setup_run(lines, expected=expected, trigger=trigger, issued=issued)
                run = self.run_view(issued + 900)['runs'][0]
                self.assertEqual((run['trigger'], run['command_evidence']), (trigger, 'zigbee2mqtt_set_receipt_not_logged'))
                self.assertEqual([(t['verdict'], t['state_change_attribution']) for t in run['targets'][:3]],
                                 [(verdict, attribution)] * 3)
                self.assertEqual((run['targets'][3]['verdict'], run['targets'][3]['command_failure']), ('failed', 'nwk_no_route'))

    def test_unknown_order_missing_baseline_and_unrelated_radio_failures(self):
        self.setup_run([(0, self.pub('lamp_a', 'ON')), (15, self.failed_set('lamp_b', 'off')),
                        (0, self.pub('lamp_b', 'OFF')), (61, self.failed_set('lamp_c', 'on')),
                        (0, self.failed_set('lamp_c', 'on')), (15, self.failed_set('lamp_d', 'toggle'))])
        rows = self.run_view()['runs'][0]['targets']
        self.assertEqual(rows[0]['verdict_reason'], 'previous_state_not_in_retained_logs')
        self.assertEqual(rows[1]['verdict_reason'], 'opposite_report_order_unknown')
        self.assertTrue(all(t['verdict'] == 'insufficient_evidence' and t['command_failure'] is None for t in rows))

    def test_no_operation_and_missing_sources(self):
        self.assertEqual(self.run_view()['collection_error'], 'automation_sources_unavailable')
        self.setup_run([])
        self.write(b.EXTERIOR_CONTEXT, {})
        self.assertEqual((self.run_view()['state'], self.run_view()['reason']), ('empty', 'no_persisted_operation'))
        self.assertEqual(self.request('infrastructure_observation', view='automation_runs', extra=1)['state'], 'refused')


class MqttProbeTest(DiagnosticsTest):
    """The isolated MQTT probe result is read as produced; freshness is the producer's valid_until."""

    def result(self, **fields):
        body = {'source': 'mqtt_functional_probe', 'state': 'ok', 'observed_at': NOW - 60, 'valid_until': NOW + 540,
                'cadence_seconds': 300, 'failed_step': None, 'reason': None, 'round_trip_ms': 0.4,
                'isolation': 'device_topic_withheld', **fields}
        self.write('probe.json', body)
        os.chmod(self.root / 'probe.json', 0o644)
        return b.mqtt_probe(self.root / 'probe.json', NOW, owner=os.getuid())

    def test_fresh_ok_stale_failed_and_missing(self):
        out = self.result()
        self.assertEqual((out['state'], out['probe_result'], out['fresh'], out['isolation']), ('observed', 'ok', True, 'device_topic_withheld'))
        stale = self.result(observed_at=NOW - 900, valid_until=NOW - 300)
        self.assertEqual((stale['state'], stale['fresh']), ('stale', False))
        failed = self.result(state='failed', failed_step='connect', reason='connack_refused_5', round_trip_ms=None, isolation='unknown')
        self.assertEqual((failed['probe_result'], failed['failed_step'], failed['reason']), ('failed', 'connect', 'connack_refused_5'))
        odd = self.result(reason='Payload: secret text', isolation='whatever')
        self.assertEqual((odd['reason'], odd['isolation']), (None, 'unknown'))
        self.assertEqual(b.mqtt_probe(self.root / 'missing.json', NOW)['collection_error'], 'mqtt_probe_result_missing')
        os.chmod(self.root / 'probe.json', 0o666)
        with self.assertRaises(ValueError):
            b.mqtt_probe(self.root / 'probe.json', NOW, owner=os.getuid())

    def test_view_accepts_exactly_host_and_view(self):
        self.assertEqual(self.request('infrastructure_observation', view='mqtt_probe', extra=1)['state'], 'refused')
        self.assertIn(self.request('infrastructure_observation', view='mqtt_probe')['state'], ('unknown', 'observed', 'stale'))


class CriticalFlowRecordsTest(DiagnosticsTest):
    """Only closed fields of each flow's persisted decision leave the context file."""

    def test_records_are_projected_and_missing_ones_stay_unknown(self):
        self.write('nodered/context/alarm_house_tab/flow.json', {'alarm_house_state_v1': {
            'version': 1, 'desired': 'arm', 'source': 'home_assistant_event', 'updated_at': (NOW - 600) * 1000, 'pin': 'x'}})
        self.write('nodered/context/29d64664bf8cbde8/flow.json', {'garage_gate_state_v1': {
            'last_pulse_ms': (NOW - 300) * 1000, 'relay_state': 'OFF', 'relay_state_at': (NOW - 299) * 1000, 'user': 'private'}})
        out = self.request('infrastructure_observation', view='critical_flow_records')
        flows = out['flows']
        self.assertEqual((flows['alarm']['desired'], flows['alarm']['decided_ts'], flows['alarm']['source']),
                         ('arm', NOW - 600, 'home_assistant_event'))
        self.assertEqual((flows['garage_gate']['pulse_ts'], flows['garage_gate']['relay_reported_state']), (NOW - 300, 'OFF'))
        self.assertEqual(flows['zigbee_monitor'], {'state': 'unknown', 'collection_error': 'flow_context_unreadable'})
        self.assertNotIn('private', json.dumps(out))
        self.assertNotIn('"pin"', json.dumps(out))
        self.write(b.ZIGBEE_CONTEXT, {'zigbee_network_monitor_state_v1': {
            'phase': 'online', 'incident_open': False, 'last_outage_at': '2026-01-01T00:00:00Z',
            'last_recovery_at': '2026-01-01T00:07:00Z', 'last_outage_duration_s': 420, 'last_notification_at': 'bad'}})
        zigbee = self.request('infrastructure_observation', view='critical_flow_records')['flows']['zigbee_monitor']
        self.assertEqual((zigbee['phase'], zigbee['last_outage_duration_s'], zigbee['last_notification_at']), ('online', 420, None))
        self.assertEqual(zigbee['recovery_ts'] - zigbee['outage_ts'], 420)

    def test_vehicle_attempts_project_identity_sources_result_and_notice_only(self):
        self.write('nodered/context/c22d8b12055e87f7/flow.json', {'vehicle_primary_remote_attempts_v1': {
            'version': 1, 'last_attempt_id': 'nr-abc-0011aabb', 'ha_index': {'lock|requesting|x': 'nr-abc-0011aabb'},
            'attempts': {'nr-abc-0011aabb': {
                'attempt_id': 'nr-abc-0011aabb', 'origin': 'nodered', 'command': 'lock', 'opened_ms': (NOW - 60) * 1000,
                'receipt_ms': (NOW - 35) * 1000, 'binding': 'attempt_lease', 'result': 'failed',
                'sources': {'nodered': {'result': 'failed', 'stage': 'service_call', 'at': '2026-12-17T12:56:25Z',
                                        'reason': 'private provider text'},
                            'home_assistant': {'state': 'failed', 'stage': 'confirmation_result',
                                               'at': '2026-12-17T12:56:25.354+00:00', 'started_at': '2026-12-17T12:56:00+00:00',
                                               'reason': 'private provider text'}},
                'notice': {'state': 'sent_to_hub', 'at': '2026-12-17T12:56:25.400Z', 'trigger_source': 'home_assistant'}},
                'bad id with spaces': {'attempt_id': 'bad id', 'opened_ms': NOW * 1000}}}})
        vehicle = self.request('infrastructure_observation', view='critical_flow_records')['flows']['vehicle_remote_command']
        self.assertEqual(vehicle['state'], 'observed')
        self.assertEqual(vehicle['last_attempt_id'], 'nr-abc-0011aabb')
        [attempt] = vehicle['attempts']
        self.assertEqual((attempt['command_result'], attempt['binding'], attempt['notice_state'], attempt['notice_trigger_source']),
                         ('failed', 'attempt_lease', 'sent_to_hub', 'home_assistant'))
        self.assertEqual((attempt['nodered_receipt']['stage'], attempt['home_assistant_result']['stage']),
                         ('service_call', 'confirmation_result'))
        self.assertNotIn('private', json.dumps(vehicle))
        self.assertNotIn('ha_index', json.dumps(vehicle))


class LocationDecisionTest(DiagnosticsTest):
    def test_location_decision_projects_time_and_source_without_signature_or_state(self):
        self.write(b.PEOPLE_CONTEXT, {'canonical_location_decisions_v1': {
            'resident_primary': {'selected_index': 1, 'updated_at': (NOW - 30) * 1000,
                                 'observed_at': (NOW - 90) * 1000, 'signature': 'private_signature',
                                 'state': 'private_zone', 'reason': 'private_reason'},
            'resident_secondary': {'selected_index': True, 'updated_at': (NOW - 30) * 1000},
        }})
        result = self.request('infrastructure_observation', view='location_decision_records')
        self.assertEqual(result['state'], 'partial')
        self.assertEqual(result['roles']['resident_primary'], {
            'evidence': 'nodered_persistent_context', 'selected_source': 'icloud',
            'decided_at': b.utc(NOW - 30), 'location_observed_at': b.utc(NOW - 90),
            'reason': 'selection_reason_not_persisted',
        })
        self.assertEqual(result['roles']['resident_secondary']['selected_source'], 'unknown')
        self.assertNotIn('private_', json.dumps(result))
        self.assertEqual(self.request('infrastructure_observation', view='location_decision_records',
                                      path='arbitrary')['state'], 'refused')


class RestoreLinkageTest(DiagnosticsTest):
    def test_fingerprints_link_the_restore_test_to_the_backup(self):
        fp, other = 'a' * 64, 'b' * 64
        backup = f'status=success finished_at=2026-01-01T04:02:24.650Z components=13 remote_verified=true bundle_capture_at=2026-01-01T04:01:02Z bundle_sha256={fp}\n'
        self.write(b.OFFSITE_EVIDENCE + 'offsite-backup-last-success', backup)
        self.assertEqual(self.request('infrastructure_observation', view='restore_linkage')['collection_error'], 'restore_test_receipt_missing')
        cases = [('finished_at=2025-12-30T02:39:24+00:00 status=success components=13', 'restore_test_bundle_unidentified'),
                 (f'finished_at=2026-01-01T05:00:00Z status=success components=13 bundle_sha256={fp}', 'restore_test_covers_latest_backup'),
                 (f'finished_at=2026-01-01T05:00:00Z status=success components=13 bundle_sha256={other}', 'restore_test_covers_an_older_bundle'),
                 ('finished_at=2026-01-01T05:00:00Z status=failed error_class=x', 'last_restore_test_failed')]
        for receipt, linkage in cases:
            self.write(b.OFFSITE_EVIDENCE + 'offsite-restore-test-last', receipt + '\n')
            out = self.request('infrastructure_observation', view='restore_linkage')
            self.assertEqual(out['linkage'], linkage, receipt)
        self.assertEqual(out['latest_backup']['bundle_sha256'], fp)
        self.assertIsNone(out['latest_backup']['origin'])
        self.assertIsNone(out['latest_backup']['recorder_included'])
        for origin, recorder, expected in [('recovery', 'true', True), ('daily', 'false', False), ('invalid', 'yes', None)]:
            self.write(b.OFFSITE_EVIDENCE + 'offsite-backup-last-success', f'origin={origin} recorder_included={recorder} ' + backup)
            copy = self.request('infrastructure_observation', view='restore_linkage')['latest_backup']
            self.assertEqual(copy['origin'], origin if origin != 'invalid' else None)
            self.assertIs(copy['recorder_included'], expected)
        self.write(b.OFFSITE_EVIDENCE + 'offsite-backup-last-success', 'status=failed ' + backup)
        self.assertEqual(self.request('infrastructure_observation', view='restore_linkage')['state'], 'unknown')
        self.write(b.OFFSITE_EVIDENCE + 'offsite-backup-last-success', backup)
        self.write(b.OFFSITE_EVIDENCE + 'offsite-restore-test-last', 'status=success bundle_sha256=not-a-digest secret=$(x)\n')
        out = self.request('infrastructure_observation', view='restore_linkage')
        self.assertEqual(out['linkage'], 'restore_test_bundle_unidentified')
        self.assertNotIn('secret', json.dumps(out))
