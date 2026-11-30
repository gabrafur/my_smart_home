"""Exercise only synthetic inventories, retained diagnostics and logs."""
import json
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
