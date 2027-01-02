"""Router status reader and request writer for Home Assistant (no router access here)."""

from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'tools' / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


STATUS = load('router_status')
REQUEST = load('router_request')


def snapshot(observed):
    return {'schema': 'router_status_v1', 'observed_at': observed.isoformat(), 'available': True, 'firmware': '1.14.30',
            'wan': {'connected': True, 'link_type': 'pppoe', 'uptime_seconds': 100, 'pppoe_failed_dials': 0},
            'radios': {'2g': {'channel_in_use': 1, 'channel_configured': 'auto', 'width_configured': 'auto', 'enabled': True},
                       '5g': {'channel_in_use': 153, 'channel_configured': 'auto', 'width_configured': 'auto', 'enabled': True}},
            'ports': [{'port': 'wan', 'link': True, 'speed_mbps': 1000, 'duplex': 'full'}, {'port': 'lan2', 'link': False}],
            'clients': [{'name': 'TV', 'client_id': 'c000000000001', 'band': '2g', 'online': True, 'signal': 21, 'status': 'known'},
                        {'name': 'Note', 'client_id': 'c000000000002', 'band': '5g', 'online': True, 'signal': 51, 'status': 'new'},
                        {'name': 'Old', 'client_id': 'c000000000003', 'band': None, 'online': False, 'blocked': True}],
            'recent_actions': [{'action': 'reboot', 'outcome': 'sent', 'origin': 'mcp'}], 'budgets': {}}


class RouterStatusTest(unittest.TestCase):
    def test_views(self):
        data = snapshot(datetime.now(timezone.utc))
        self.assertEqual(STATUS.render('internet', data)['state'], 'conectada')
        self.assertEqual(STATUS.render('wifi_5g', data)['state'], 153)
        clients = STATUS.render('clients', data)
        self.assertEqual(clients['state'], 2)
        self.assertEqual(clients['weakest_name'], 'TV')
        self.assertEqual(clients['new_24h'], 1)
        self.assertEqual(clients['blocked'], 1)
        self.assertNotIn('signal', clients['clients'][0])
        ports = STATUS.render('ports', data)
        self.assertEqual((ports['state'], ports['wan'], ports['lan2']), (1, '1000 Mbps full', 'sem link'))
        self.assertEqual(STATUS.render('actions', data)['state'], 'sent')

    def test_guest_view_never_turns_a_missing_reading_into_off(self):
        data = snapshot(datetime.now(timezone.utc))
        self.assertEqual(STATUS.render('guest', data)['state'], 'unavailable')
        for on_2g, on_5g, state in ((False, False, 'off'), (True, True, 'on'), (False, True, 'on'), (False, None, 'unavailable')):
            data['radios']['2g']['guest_enabled'], data['radios']['5g']['guest_enabled'] = on_2g, on_5g
            self.assertEqual(STATUS.render('guest', data)['state'], state)
        data['clients'] += [{'name': 'Visita', 'client_id': 'c000000000004', 'band': 'guest_5g', 'online': True, 'status': 'new'},
                            {'name': 'Foi', 'client_id': 'c000000000005', 'band': None, 'online': False}]
        guest = STATUS.render('guest', data)
        self.assertEqual((guest['count'], guest['guests']), (1, [{'name': 'Visita', 'band': 'guest_5g', 'status': 'new'}]))
        data['radios']['2g']['guest_enabled'] = True
        data['observed_at'] = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
        self.assertEqual(STATUS.render('guest', data)['state'], 'unavailable')

    def test_old_or_missing_file_is_unavailable(self):
        old = snapshot(datetime.now(timezone.utc) - timedelta(hours=1))
        self.assertEqual(STATUS.render('internet', old)['state'], 'unavailable')
        self.assertFalse(STATUS.render('clients', old)['available'])
        self.assertEqual(STATUS.render('internet', {})['state'], 'unavailable')

    def test_wan_requires_an_explicit_boolean_and_a_valid_sample_time(self):
        now = datetime.now(timezone.utc)
        for wan in (None, {}, 'invalid', {'connected': None}, {'connected': 0}, {'connected': '1'}):
            with self.subTest(wan=wan):
                result = STATUS.render('internet', dict(snapshot(now), wan=wan))
                self.assertEqual((result['state'], result['available']), ('unavailable', False))

        for observed in (now.replace(tzinfo=None), now + timedelta(minutes=1), now - timedelta(seconds=900)):
            with self.subTest(observed=observed):
                result = STATUS.render('internet', snapshot(observed))
                self.assertEqual((result['state'], result['available']), ('unavailable', False))

        data = snapshot(now)
        data['wan']['connected'] = False
        data['written_at'] = (now + timedelta(minutes=1)).isoformat()
        result = STATUS.render('internet', data)
        self.assertEqual((result['state'], result['available'], result['observed_at']),
                         ('desconectada', True, now.isoformat()))

    def test_unknown_port_coverage_does_not_report_zero_or_disconnected(self):
        data = snapshot(datetime.now(timezone.utc))
        data['ports'] = [{'port': 'wan', 'link': None}, {'port': 'lan2', 'link': None}]
        data['ports_coverage'] = {'state': 'unknown', 'reason': 'router_port_table_conflicts_with_wan'}
        self.assertEqual(STATUS.render('internet', data)['state'], 'conectada')
        ports = STATUS.render('ports', data)
        self.assertEqual((ports['state'], ports['wan'], ports['lan2']), ('unknown', 'desconhecido', 'desconhecido'))


class RouterRequestTest(unittest.TestCase):
    def test_valid_and_refused_arguments(self):
        self.assertEqual(REQUEST.parse(['x', 'nodered', 'set_channel', '5g', '149', '80'])[2], {'band': '5g', 'channel': 149, 'width': '80'})
        self.assertEqual(REQUEST.parse(['x', 'nodered', 'set_guest', 'off'])[2], {'enabled': False})
        self.assertEqual(REQUEST.parse(['x', 'nodered', 'set_guest', 'on', '1800000000'])[2], {'enabled': True, 'until': 1800000000})
        for argv in (['x', 'nodered', 'set_guest', 'on'], ['x', 'nodered', 'set_guest', 'on', '0'], ['x', 'nodered', 'set_guest', 'off', '1800000000'],
                     ['x', 'nodered', 'set_guest', 'open'], ['x', 'nodered', 'set_guest'], ['x', 'mcp', 'reboot'], ['x', 'home_assistant', 'reboot', 'now'], ['x', 'home_assistant', 'set_channel', '2g', '6', '80'],
                     ['x', 'home_assistant', 'block_client', 'AA-BB-CC-DD-EE-FF'], ['x', 'home_assistant', 'factory_reset']):
            with self.assertRaises(ValueError):
                REQUEST.parse(argv)

    def test_every_origin_shares_one_order_even_when_the_clock_goes_back(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name) / 'requests'
            folder.mkdir()
            with mock.patch.object(REQUEST, 'REQUESTS', folder), mock.patch('builtins.print'):
                for now, argv in ((300, ['x', 'home_assistant', 'set_guest', 'on', '1900000000']), (100, ['x', 'nodered', 'set_guest', 'off'])):
                    with mock.patch.object(REQUEST.time, 'time_ns', return_value=now):
                        self.assertEqual(REQUEST.main(argv), 0)
            asked = [json.loads(path.read_text())['params']['enabled'] for path in sorted(folder.iterdir(), key=lambda path: path.stat().st_mtime_ns)]
            self.assertEqual(asked, [True, False])

    def test_writes_one_request_file_atomically(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / '.router-requests'
            folder.mkdir()
            with mock.patch.object(REQUEST, 'REQUESTS', folder), mock.patch('builtins.print'):
                self.assertEqual(REQUEST.main(['x', 'home_assistant', 'block_client', 'c0123456789ab']), 0)
            files = list(folder.iterdir())
            self.assertEqual(len(files), 1)
            self.assertEqual(json.loads(files[0].read_text()), {'action': 'block_client', 'params': {'client_id': 'c0123456789ab'},
                                                                'origin': 'home_assistant'})
            self.assertEqual([p.name for p in Path(tmp).iterdir() if p.name.endswith('.tmp')], [])


if __name__ == '__main__':
    unittest.main()
