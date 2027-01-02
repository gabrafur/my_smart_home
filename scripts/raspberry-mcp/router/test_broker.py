"""Regression tests for the household router broker (fake router in the real MER reply format)."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import broker
import mer

MAC_TV, MAC_PHONE, MAC_PI, MAC_RANDOM = 'A0-D0-5B-00-00-01', '64-41-E6-00-00-02', '2C-CF-67-00-00-03', '82-B5-4E-00-00-04'


def policy(tmp):
    return {'schema': 'router_policy_v1', 'enabled': True, 'revoked': False, 'router_url': 'https://203.0.113.1',
            'protected_names': ['RaspberryPi'],
            'limits': {'reboot': {'per_24h': 2, 'spacing_seconds': 3600}, 'reconnect_wan': {'per_24h': 4, 'spacing_seconds': 600},
                       'set_channel': {'per_24h': 6, 'spacing_seconds': 300}, 'block_client': {'per_24h': 20, 'spacing_seconds': 10},
                       'unblock_client': {'per_24h': 20, 'spacing_seconds': 10}, 'set_guest': {'per_24h': 40, 'spacing_seconds': 20}},
            'home_assistant': {'status_dir': str(tmp / 'status'), 'requests_dir': str(tmp / 'requests')}}


class FakeRouter:
    """In-memory router state; renders blocks like firmware 1.14.30."""

    def __init__(self):
        self.logins = self.logouts = 0
        self.wan_up, self.uptime_cs = '1', 28122780
        self.channel = {'2g': 0, '5g': 0}
        self.width = {'2g': 0, '5g': 0}
        self.auto = {'2g': 1, '5g': 153}
        self.blacklist = set()
        self.clients = [
            {'mac': MAC_TV, 'name': 'TV Sala', 'type': '1', 'online': '1', 'aveRssi': '21', 'txRate': '65', 'rxRate': '72', 'duration': '10'},
            {'mac': MAC_PHONE, 'name': 'iPhone', 'type': '3', 'online': '1', 'aveRssi': '51', 'txRate': '702', 'rxRate': '585', 'duration': '1'},
            {'mac': MAC_PI, 'name': 'RaspberryPi', 'type': '0', 'online': '1', 'aveRssi': '0', 'duration': '1000'},
            {'mac': MAC_RANDOM, 'name': 'Desconhecido', 'type': '0', 'online': '0', 'aveRssi': '0'},
        ]
        self.guest = {'33|1,2,0': '0', '33|2,2,0': '0'}
        self.guest_stuck = False
        self.guest_fails = set()  # (block, value) writes that raise
        self.guest_unreadable = None
        self.clock, self.slow_read, self.slow_write = None, 0, 0
        self.sent = []
        self.login_fails = False

    def block_lines(self, block):
        if block == '0|1,0,0':
            return ['softVer 1.14.30%20Build%20250729', 'hardVer Archer%20C6%204.0']
        if block == '22|1,0,0':
            return ['linkType 2', 'enable 1']
        if block == '23|1,0,0':
            return ['status %s' % self.wan_up, 'upTime %d' % self.uptime_cs, 'inRates 100', 'outRates 50', 'inPkts 5', 'outPkts 6', 'ip 1.2.3.4']
        if block == '27|1,0,0':
            return ['dialMode 0', 'ncTimes 0']
        if block.startswith('32|'):
            band = '2g' if block == '32|1,0,0' else '5g'
            return ['bEnabled 1', 'uChannel %d' % self.channel[band], 'uChannelWidth %d' % self.width[band], 'uBgnMode 5', 'uPower 1', 'cPassWD secret']
        if block in ('33|1,1,0', '33|2,1,0'):
            return ['bEnable 1', 'cSsid Mordor', 'cPskSecret secret', 'bMumimo 1']
        if block in self.guest:
            if block == self.guest_unreadable:
                return ['cSsid Visitas']
            return ['bEnable ' + self.guest[block], 'cSsid Visitas', 'cPskSecret secret']
        if block.startswith('33|'):
            return ['bEnable 0']
        if block == '54|1,0,0':
            return ['enable 0']
        if block == '58|1,0,0':
            return ['ctrlEnable 1', 'isWhiteList 0', 'guestNotInCtrl 0']
        if block == '60|1,0,0':
            return ['alive 0 1', 'mode 0 3', 'nameId 0 4', 'alive 1 1', 'mode 1 5', 'nameId 1 0', 'alive 2 0', 'mode 2 0', 'nameId 2 1']
        if block == '13|1,0,0':
            out = []
            for i, c in enumerate(self.clients):
                row = dict(c, blocked='1' if c['mac'] in self.blacklist else '0', ip='203.0.113.%d' % (i + 2))
                out += ['%s %d %s' % (k, i, v) for k, v in row.items()]
            return out
        if block == '2|1,0,0':
            return ['num 2', 'days 0 9', 'hours 0 1', 'mins 0 2', 'secs 0 3', 'level 0 2', 'msg 0 %5Bdhcps%5DSend%20ACK%20to%20203.0.113.5',
                    'days 1 9', 'hours 1 1', 'mins 1 2', 'secs 1 4', 'level 1 3', 'msg 1 lease%20' + MAC_TV]
        raise mer.RouterError('router_read_refused')


class FakeSession:
    def __init__(self, fake):
        self.fake = fake

    def __enter__(self):
        if self.fake.login_fails:
            raise mer.RouterError('router_login_failed')
        self.fake.logins += 1
        return self

    def __exit__(self, *exc):
        self.fake.logouts += 1

    def read(self, blocks):
        if self.fake.slow_read:
            self.fake.clock.t += self.fake.slow_read
        return {b: self.fake.block_lines(b) for b in blocks}

    def instr(self, text):
        self.fake.sent.append(text)
        if text.startswith('wlan autoChannel '):
            return str(self.fake.auto[text.split()[-1]])
        if text.startswith('wlan channelList 2g'):
            return '0 1 2 3 4 5 6 7 8 9 10 11 12 13'
        if text.startswith('wlan channelList 5g'):
            return '0 36 40 44 48 149 153 157 161'
        if text == 'wan -linkDown':
            self.fake.wan_up = '0'
            return ''
        if text == 'wan -linkUp':
            self.fake.wan_up, self.fake.uptime_cs = '1', 500
            return ''
        if text.startswith('advanced bm -add list:black'):
            self.fake.blacklist.add(text.split('mac:')[1].strip())
            return ''
        if text.startswith('advanced bm rule -del list:black'):
            self.fake.blacklist.discard(text.split('mac:')[1].strip())
            return ''
        if text == 'advanced bm -list black':
            return ' '.join(self.fake.blacklist)
        raise mer.RouterError('instruction_refused')

    def write(self, block, values):
        self.fake.sent.append((block, dict(values)))
        if self.fake.slow_write:
            self.fake.clock.t += self.fake.slow_write
        if block in self.fake.guest:
            if (block, values['bEnable']) in self.fake.guest_fails:
                raise mer.RouterError('router_write_refused')
            if not (self.fake.guest_stuck and block == '33|2,2,0'):
                self.fake.guest[block] = str(values['bEnable'])
            return
        band = '2g' if block == '32|1,0,0' else '5g'
        self.fake.channel[band] = values['uChannel']
        self.fake.width[band] = values['uChannelWidth']

    def reboot(self):
        self.fake.sent.append('reboot')


class Clock:
    def __init__(self, t=1_800_000_000.0):
        self.t = t

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


class BrokerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        (self.tmp / 'state').mkdir()
        (self.tmp / 'status').mkdir()
        (self.tmp / 'requests').mkdir()
        self.policy = policy(self.tmp)
        self.fake = FakeRouter()
        self.router = broker.Router(self.policy, ('admin', 'pw'), session_factory=lambda *a: FakeSession(self.fake))
        self.store = broker.Store(self.tmp / 'state')
        self.clock = self.fake.clock = Clock()
        patcher = mock.patch.object(broker, 'own_macs', return_value={MAC_PI})
        patcher.start()
        self.addCleanup(patcher.stop)

    def call(self, name, **args):
        return broker.handle({'name': name, 'arguments': dict(host='raspberry', **args)}, self.policy, self.router, self.store,
                             self.clock, self.clock.sleep)

    def clients(self, **kw):
        return {c['name']: c for c in self.call('router_read', view='clients', **kw)['clients']}

    def test_summary_separates_configured_and_in_use_channel(self):
        r = self.call('router_read')
        self.assertEqual(r['state'], 'observed')
        self.assertEqual(r['collection']['source'], 'live')
        self.assertTrue(r['collection']['available'])
        self.assertEqual(r['radios']['2g']['channel_configured'], 'auto')
        self.assertEqual(r['radios']['2g']['channel_in_use'], 1)
        self.assertEqual(r['radios']['5g']['channel_in_use'], 153)
        self.assertEqual(r['wan']['link_type'], 'pppoe')
        self.assertEqual(r['wan']['uptime_seconds'], 281227)
        self.assertEqual([p['port'] for p in r['ports']], ['wan', 'lan1', 'lan2'])
        self.assertEqual(r['ports'][0]['speed_mbps'], 100)
        self.assertIsNone(r['ports'][2]['speed_mbps'])
        self.assertEqual(r['ports_coverage'], {'state': 'observed', 'reason': None})
        self.assertEqual(r['clients']['online'], 3)
        self.assertEqual(self.fake.logins, self.fake.logouts)

    def test_connected_wan_refutes_all_down_ports_in_cached_snapshot_and_ha(self):
        self.call('router_read')
        snap = self.store.load('snapshot.json', {})
        snap['ports'] = [dict(port=port, link=False, speed_mbps=None, duplex=None)
                         for port in broker.PORT_NAMES.values()]
        self.store.save('snapshot.json', snap)
        coverage = {'state': 'unknown', 'reason': 'router_port_table_conflicts_with_wan'}

        for view in ('summary', 'ports'):
            result = self.call('router_read', view=view)
            self.assertEqual(result['collection']['source'], 'cache')
            self.assertEqual(result['ports_coverage'], coverage)
            self.assertEqual([row['link'] for row in result['ports']], [None] * 5)
        broker.write_status(self.policy, self.store, self.clock)
        status = json.loads((self.tmp / 'status' / 'snapshot.json').read_text())
        self.assertTrue(status['wan']['connected'])
        self.assertEqual(status['ports_coverage'], coverage)
        self.assertEqual([row['link'] for row in status['ports']], [None] * 5)

    def test_wan_conflict_preserves_a_reported_lan_link(self):
        block = ['alive 0 0', 'mode 0 0', 'nameId 0 4', 'alive 1 1', 'mode 1 5', 'nameId 1 0']
        snap = broker.parse_snapshot({'23|1,0,0': ['status 1'], '60|1,0,0': block}, {}, b'test', self.clock())
        result = broker.public_ports(snap)
        self.assertEqual(result['ports_coverage']['state'], 'partial')
        self.assertIsNone(result['ports'][0]['link'])
        self.assertEqual(result['ports'][1]['speed_mbps'], 1000)

    def test_no_secret_mac_or_ip_leaves_the_broker(self):
        text = json.dumps([self.call('router_read'), self.call('router_read', view='clients'), self.call('router_read', view='log')])
        for leak in ('secret', MAC_TV, MAC_PHONE, '203.0.113.', '1.2.3.4'):
            self.assertNotIn(leak, text)
        log = self.call('router_read', view='log')['log']
        self.assertIn('[ip]', log[0]['message'])
        self.assertIn('[mac]', log[1]['message'])

    def test_cache_avoids_a_second_login(self):
        self.call('router_read')
        self.clock.t += 30
        r = self.call('router_read', view='clients')
        self.assertEqual(r['collection']['source'], 'cache')
        self.assertEqual(r['collection']['age_seconds'], 30)
        self.assertEqual(self.fake.logins, 1)
        self.clock.t += 61
        self.assertEqual(self.call('router_read')['collection']['source'], 'live')

    def test_unreachable_router_returns_stale_cache_marked_unavailable(self):
        self.call('router_read')
        self.clock.t += 120
        self.fake.login_fails = True
        r = self.call('router_read')
        self.assertEqual(r['collection']['source'], 'stale_cache')
        self.assertFalse(r['collection']['available'])
        self.assertEqual(r['collection']['collection_error'], 'router_login_failed')
        self.assertEqual(r['collection']['age_seconds'], 120)

    def test_signal_only_for_online_wifi_and_new_reason(self):
        c = self.clients()
        self.assertEqual(c['TV Sala']['signal'], 21)
        self.assertEqual(c['TV Sala']['signal_basis'], 'router_raw_average_higher_is_stronger_unit_undocumented')
        self.assertIsNone(c['RaspberryPi']['signal'])
        self.assertEqual(c['TV Sala']['connected_seconds'], 600)  # router reports minutes
        self.assertEqual(c['TV Sala']['status'], 'new')
        self.assertEqual(c['TV Sala']['new_reason'], 'first_time_seen')
        self.assertTrue(c['Desconhecido']['identity_uncertain'])
        self.assertEqual(c['Desconhecido']['new_reason'], 'random_address_new_identity')
        self.assertFalse(c['Desconhecido']['online'])

    def test_known_client_reconnect_is_returning_not_new(self):
        self.call('router_read')
        self.clock.t += 2 * 86400
        self.fake.clients[1]['online'] = '0'
        self.call('router_read')
        self.clock.t += 600
        self.fake.clients[1]['online'] = '1'
        c = self.clients()
        self.assertEqual(c['iPhone']['status'], 'returning')
        self.assertEqual(c['iPhone']['drops_24h'], 1)
        self.assertEqual(c['TV Sala']['status'], 'known')
        cid = c['iPhone']['client_id']
        events = self.call('router_read', view='client', client_id=cid)['events']
        self.assertEqual([e['event'] for e in events], ['offline', 'online'])

    def test_pagination_and_filters(self):
        page = self.call('router_read', view='clients', page_size=2)
        self.assertEqual(page['total'], 4)
        self.assertEqual(len(page['clients']), 2)
        self.assertEqual(page['next_offset'], 2)
        self.assertEqual(page['clients'][0]['online'], True)
        self.assertEqual(self.call('router_read', view='clients', offset=2, page_size=2)['next_offset'], None)
        self.assertEqual(list(self.clients(band='5g')), ['iPhone'])
        self.assertEqual(list(self.clients(search='tv')), ['TV Sala'])

    def test_two_phase_channel_change_confirms_by_readback(self):
        prep = self.call('router_action', phase='prepare', action='set_channel', params={'band': '2g', 'channel': 6, 'width': '20'})
        self.assertEqual(prep['state'], 'prepared')
        self.assertIn('canal 6', prep['impact'])
        self.assertEqual(self.fake.channel['2g'], 0)
        done = self.call('router_action', phase='apply', action_id=prep['action_id'])
        self.assertEqual(done['state'], 'confirmed')
        self.assertEqual(self.fake.channel['2g'], 6)
        self.assertEqual(self.fake.width['2g'], 1)
        again = self.call('router_action', phase='apply', action_id=prep['action_id'])
        self.assertEqual(again['reason'], 'action_id_unknown_or_expired')

    def test_channel_not_in_router_list_is_refused_and_not_budgeted(self):
        prep = self.call('router_action', phase='prepare', action='set_channel', params={'band': '5g', 'channel': 100, 'width': '80'})
        done = self.call('router_action', phase='apply', action_id=prep['action_id'])
        self.assertEqual(done['state'], 'refused')
        self.assertEqual(done['note'], 'channel_not_allowed')
        self.assertEqual(self.fake.channel['5g'], 0)
        bad = self.call('router_action', phase='prepare', action='set_channel', params={'band': '2g', 'channel': 6, 'width': '80'})
        self.assertEqual(bad['reason'], 'width_not_supported_on_band')

    def test_prepared_action_expires(self):
        prep = self.call('router_action', phase='prepare', action='reboot', params={})
        self.clock.t += 601
        self.assertEqual(self.call('router_action', phase='apply', action_id=prep['action_id'])['reason'], 'action_id_unknown_or_expired')
        self.assertNotIn('reboot', self.fake.sent)

    def test_reboot_budget_spacing_and_later_confirmation(self):
        prep = self.call('router_action', phase='prepare', action='reboot', params={})
        done = self.call('router_action', phase='apply', action_id=prep['action_id'])
        self.assertEqual(done['state'], 'sent')
        self.assertEqual(self.call('router_action', phase='prepare', action='reboot', params={})['reason'], 'minimum_spacing')
        self.clock.t += 120
        self.fake.uptime_cs = 6000  # WAN up for 60 s: the router restarted after the command
        self.call('router_read')
        recent = self.call('router_read', view='actions')['recent']
        self.assertEqual(recent[0]['outcome'], 'confirmed')
        self.assertEqual(self.call('router_read', view='actions')['budgets']['reboot']['remaining_24h'], 1)

    def test_reconnect_wan_brings_link_back(self):
        prep = self.call('router_action', phase='prepare', action='reconnect_wan', params={})
        done = self.call('router_action', phase='apply', action_id=prep['action_id'])
        self.assertEqual(done['state'], 'confirmed')
        self.assertEqual([x for x in self.fake.sent if str(x).startswith('wan ')], ['wan -linkDown', 'wan -linkUp'])

    def test_block_and_unblock_with_protected_devices(self):
        c = self.clients()
        prep = self.call('router_action', phase='prepare', action='block_client', params={'client_id': c['TV Sala']['client_id']})
        self.assertIn('TV Sala', prep['impact'])
        self.assertEqual(self.call('router_action', phase='apply', action_id=prep['action_id'])['state'], 'confirmed')
        self.assertIn(MAC_TV, self.fake.blacklist)
        self.clock.t += 61
        self.assertTrue(self.clients()['TV Sala']['blocked'])
        self.clock.t += 20
        prep = self.call('router_action', phase='prepare', action='unblock_client', params={'client_id': c['TV Sala']['client_id']})
        self.assertEqual(self.call('router_action', phase='apply', action_id=prep['action_id'])['state'], 'confirmed')
        self.assertNotIn(MAC_TV, self.fake.blacklist)
        for name in ('RaspberryPi',):
            r = self.call('router_action', phase='prepare', action='block_client', params={'client_id': c[name]['client_id']})
            self.assertEqual(r['reason'], 'client_protected')

    def test_block_refused_when_access_control_is_not_blacklist(self):
        c = self.clients()
        snap = self.store.load('snapshot.json', None)
        snap['access_control'] = {'enabled': True, 'mode': 'white'}
        self.store.save('snapshot.json', snap)
        r = self.call('router_action', phase='prepare', action='block_client', params={'client_id': c['TV Sala']['client_id']})
        self.assertEqual(r['reason'], 'access_control_not_blacklist')

    def request(self, name, **params):
        (self.tmp / 'requests' / (name + '.json')).write_text(json.dumps({'action': 'set_guest', 'params': params, 'origin': 'nodered'}))
        broker.run_requests(self.policy, self.router, self.store, self.clock, self.clock.sleep)
        return json.loads((self.tmp / 'status' / 'results' / (name + '.json')).read_text())

    def test_guest_network_changes_only_the_switch_and_reads_both_bands(self):
        done = self.request('nr-guest-on', enabled=True, until=int(self.clock.t) + 3600)
        self.assertEqual((done['outcome'], done['readback']), ('confirmed', {'2g': True, '5g': True}))
        self.assertEqual(self.fake.sent, [('33|1,2,0', {'bEnable': 1}), ('33|2,2,0', {'bEnable': 1})])
        self.assertTrue(self.call('router_read', view='radios')['radios']['5g']['guest_enabled'])
        self.assertEqual(self.request('nr-guest-soon', enabled=True, until=int(self.clock.t) + 3600)['note'], 'minimum_spacing')
        self.fake.guest_stuck = True
        half = self.request('nr-guest-off', enabled=False)
        self.assertEqual((half['outcome'], half['readback']), ('unconfirmed', {'2g': False, '5g': True}))

    def test_guest_network_refuses_other_values_and_the_assistants(self):
        for name, params in (('nr-guest-bad1', {'enabled': 1}), ('nr-guest-bad2', {}), ('nr-guest-bad3', {'enabled': True, 'ssid': 'x'}),
                             ('nr-guest-bad4', {'enabled': True}), ('nr-guest-bad5', {'enabled': True, 'until': int(self.clock.t)}),
                             ('nr-guest-bad6', {'enabled': True, 'until': int(self.clock.t) + 13 * 3600}), ('nr-guest-bad7', {'enabled': False, 'until': 0})):
            self.assertEqual(self.request(name, **params)['outcome'], 'refused')
        refused = self.call('router_action', phase='prepare', action='set_guest', params={'enabled': True})
        self.assertEqual((refused['state'], refused['reason']), ('refused', 'parameters_refused'))
        self.assertEqual(self.fake.sent, [])

    def test_guest_network_can_always_be_turned_off(self):
        for i in range(40):
            self.assertEqual(self.request('nr-guest-on-%02d' % i, enabled=True, until=int(self.clock.t) + 3600)['outcome'], 'confirmed')
            self.clock.t += 20
        self.assertEqual(self.request('nr-guest-over', enabled=True, until=int(self.clock.t) + 3600)['note'], 'daily_action_limit')
        for i in range(3):
            self.assertEqual(self.request('nr-guest-off-%d' % i, enabled=False)['outcome'], 'confirmed')

    def test_guest_network_failure_on_one_band(self):
        g2, g5 = '33|1,2,0', '33|2,2,0'
        self.fake.guest_fails = {(g5, 1)}
        half = self.request('nr-guest-half', enabled=True, until=int(self.clock.t) + 3600)
        self.assertEqual((half['outcome'], half['readback'], half['note']), ('uncertain', {'2g': False, '5g': False}, 'write_failed:5g;closed_again'))
        self.fake.guest, self.fake.guest_fails = {g2: '1', g5: '1'}, {(g2, 0)}
        half = self.request('nr-guest-half2', enabled=False)
        self.assertEqual((half['outcome'], half['readback']), ('uncertain', {'2g': True, '5g': False}))
        self.fake.guest_fails, self.fake.guest_unreadable = set(), g5
        half = self.request('nr-guest-half3', enabled=False)
        self.assertEqual((half['outcome'], half['readback']), ('unconfirmed', {'2g': False, '5g': None}))
        self.assertIsNone(self.call('router_read', view='radios')['radios']['5g']['guest_enabled'])
        # Both writes accepted, but only one band really opens: close both and report them.
        self.fake.guest, self.fake.guest_unreadable, self.fake.guest_stuck = {g2: '0', g5: '0'}, None, True
        half = self.request('nr-guest-half4', enabled=True, until=int(self.clock.t) + 3600)
        self.assertEqual((half['outcome'], half['readback'], half['note']), ('unconfirmed', {'2g': False, '5g': False}, 'not_on_both_bands;closed_again'))

    def test_guest_network_never_opens_after_its_end(self):
        self.fake.slow_read = 30
        late = self.request('nr-guest-late', enabled=True, until=int(self.clock.t) + 20)
        self.assertEqual((late['outcome'], late['note'], self.fake.sent), ('refused', 'guest_end_refused', []))
        self.fake.slow_read, self.fake.slow_write = 0, 30
        late = self.request('nr-guest-late2', enabled=True, until=int(self.clock.t) + 20)
        self.assertEqual((late['outcome'], late['readback']), ('uncertain', {'2g': False, '5g': False}))
        self.assertNotIn(('33|2,2,0', {'bEnable': 1}), self.fake.sent)

    def test_an_end_that_passes_during_the_writes_closes_the_network(self):
        self.fake.slow_write = 15  # both writes start in time; the end passes before the reading
        late = self.request('nr-guest-late', enabled=True, until=int(self.clock.t) + 25)
        self.assertEqual((late['outcome'], late['readback'], late['note']), ('unconfirmed', {'2g': False, '5g': False}, 'end_passed;closed_again'))

    def test_a_closing_that_was_not_proved_is_tried_again_by_the_next_collection(self):
        g2, g5 = '33|1,2,0', '33|2,2,0'
        collect = lambda: broker.close_expired_guest(self.policy, self.router, self.store, self.clock, self.clock.sleep)
        self.fake.guest_fails = {(g5, 1), (g2, 0)}
        half = self.request('nr-guest-half', enabled=True, until=int(self.clock.t) + 43200)
        self.assertEqual((half['readback'], half['note']), ({'2g': True, '5g': False}, 'write_failed:5g;close_failed:2g;still_open_or_unread'))
        broker.snapshot(self.router, self.store, self.clock, max_age=0)
        broker.write_status(self.policy, self.store, self.clock)
        self.assertIsNone(json.loads((self.tmp / 'status' / 'snapshot.json').read_text())['guest_until'])
        self.clock.t += 300
        self.assertEqual(collect()['outcome'], 'uncertain')
        self.fake.guest_fails = set()
        self.clock.t += 300
        self.assertEqual((collect()['outcome'], self.fake.guest[g2]), ('confirmed', '0'))
        self.clock.t += 300
        self.assertIsNone(collect())
        self.assertIsNone(self.store.load('guest.json', 'absent'))

        class Crash(Exception):
            pass
        with mock.patch.object(broker, 'switch_guest', side_effect=Crash), self.assertRaises(Crash):
            self.request('nr-guest-crash', enabled=True, until=int(self.clock.t) + 3600)
        self.assertTrue(self.store.load('guest.json', None)['closing'])

    def test_a_success_told_too_late_is_a_closing(self):
        for late_step in ('save', 'logout'):
            with self.subTest(late_step):
                self.fake.sent.clear()
                end, passed = int(self.clock.t) + 60, []
                save, leave = broker.Store.save, FakeSession.__exit__

                def slow_save(store, name, value):
                    save(store, name, value)
                    if late_step == 'save' and name == 'guest.json' and value and not value['closing']:
                        self.clock.t = end + 1

                def slow_exit(session, *exc):
                    leave(session, *exc)
                    if late_step == 'logout' and not passed:
                        passed.append(True)
                        self.clock.t = end + 1
                with mock.patch.object(broker.Store, 'save', slow_save), mock.patch.object(FakeSession, '__exit__', slow_exit):
                    row = self.request('nr-guest-late-' + late_step, enabled=True, until=end)
                self.assertEqual((row['outcome'], row['readback'], row['note']), ('unconfirmed', {'2g': False, '5g': False}, 'end_passed;closed_again'))
                self.assertIsNone(self.store.load('guest.json', 'absent'))
                self.clock.t += 60

    def test_a_pending_closing_comes_before_the_slow_general_reading(self):
        self.fake.guest.update({'33|1,2,0': '1'})
        self.store.save('guest.json', {'until': int(self.clock.t) + 3600, 'at': self.clock.t, 'closing': True})
        self.fake.slow_read = self.fake.slow_write = 11
        start, order = self.clock.t, []
        real = broker.snapshot
        with mock.patch.object(broker, 'snapshot', lambda *a, **k: (order.append(self.clock.t - start), real(*a, **k))[1]):
            broker.collect(self.policy, self.router, self.store, self.clock, self.clock.sleep)
        self.assertLess(order[0], 80)
        self.assertEqual(self.fake.guest, {'33|1,2,0': '0', '33|2,2,0': '0'})
        self.assertIsNone(self.store.load('guest.json', 'absent'))

    def test_a_network_turned_off_in_the_router_app_ends_the_kept_hour(self):
        self.request('nr-guest-on', enabled=True, until=int(self.clock.t) + 3600)
        self.fake.guest.update({'33|1,2,0': '0', '33|2,2,0': '0'})
        self.clock.t += 60
        broker.collect(self.policy, self.router, self.store, self.clock, self.clock.sleep)
        self.assertIsNone(self.store.load('guest.json', 'absent'))

    def test_the_session_lock_needs_no_writing(self):
        path = self.store.path('session.lock')
        path.touch()
        path.chmod(0o400)
        with broker.Lock(self.store, wait=0), self.assertRaises(broker.Refused):
            broker.Lock(self.store, wait=0).__enter__()

    def test_requests_run_in_the_order_they_were_asked(self):
        import os
        for name, when, params in (('home_assistant-a', 2, {'enabled': False}), ('nodered-b', 1, {'enabled': True, 'until': int(self.clock.t) + 3600})):
            path = self.tmp / 'requests' / (name + '.json')
            path.write_text(json.dumps({'action': 'set_guest', 'params': params, 'origin': 'nodered'}))
            os.utime(path, ns=(when, when))
        broker.run_requests(self.policy, self.router, self.store, self.clock, self.clock.sleep)
        self.assertEqual(self.fake.guest, {'33|1,2,0': '0', '33|2,2,0': '0'})

    def test_closing_many_times_keeps_the_limit_of_openings(self):
        now = self.clock.t
        opened = [{'id': 'on%d' % i, 'at': now - 3600, 'action': 'set_guest', 'params': {'enabled': True}, 'outcome': 'confirmed'} for i in range(40)]
        closed = [{'id': 'off%d' % i, 'at': now - 60, 'action': 'set_guest', 'params': {'enabled': False}, 'outcome': 'confirmed'} for i in range(1500)]
        self.store.save('ledger.json', opened + closed)
        self.request('nr-guest-off', enabled=False)
        self.assertEqual(len(self.store.load('ledger.json', [])), 1040)
        self.assertEqual(self.request('nr-guest-over', enabled=True, until=int(now) + 3600)['note'], 'daily_action_limit')

    def test_cleaning_an_old_end_never_loses_a_new_one(self):
        self.store.save('guest.json', {'until': 1, 'at': 1, 'closing': False})
        entered, real = [], broker.Lock

        class Seen(real):
            def __enter__(inner):
                entered.append(self.store.load('guest.json', None))
                if len(entered) == 1:  # an opening finished just before the collector got the lock
                    self.store.save('guest.json', {'until': int(self.clock.t) + 3600, 'at': self.clock.t, 'closing': False})
                return super().__enter__()

        with mock.patch.object(broker, 'Lock', Seen):
            self.assertIsNone(broker.close_expired_guest(self.policy, self.router, self.store, self.clock, self.clock.sleep))
        self.assertEqual(self.store.load('guest.json', None)['until'], int(self.clock.t) + 3600)

    def test_collector_closes_a_network_whose_end_is_long_past(self):
        close = lambda: broker.close_expired_guest(self.policy, self.router, self.store, self.clock, self.clock.sleep)
        read = lambda: broker.snapshot(self.router, self.store, self.clock, max_age=0)
        self.assertIsNone(close())
        end = int(self.clock.t) + 3600
        self.request('nr-guest-on', enabled=True, until=end)
        self.clock.t = end + broker.GUEST_GRACE - 1
        read()
        self.assertIsNone(close())
        self.clock.t += 2
        self.assertEqual((close()['origin'], self.fake.guest), ('guest_end', {'33|1,2,0': '0', '33|2,2,0': '0'}))
        self.clock.t += 60
        read()
        self.assertIsNone(close())
        self.assertIsNone(self.store.load('guest.json', 'absent'))
        self.fake.guest['33|1,2,0'] = '1'  # opened by the owner in the router app: no kept end, left alone
        self.clock.t += 99999
        read()
        self.assertIsNone(close())

    def test_apply_refuses_an_action_the_assistants_may_not_prepare(self):
        action_id = 'a' + '0' * 24
        self.store.save('pending.json', {action_id: {'at': self.clock.t, 'action': 'set_guest', 'params': {'enabled': False}}})
        self.assertEqual(self.call('router_action', phase='apply', action_id=action_id)['reason'], 'action_refused')
        self.assertEqual(self.fake.sent, [])

    def test_revoked_policy_blocks_actions(self):
        self.policy['enabled'] = False
        r = self.call('router_action', phase='prepare', action='reboot', params={})
        self.assertEqual(r['reason'], 'router_control_disabled')

    def test_bad_arguments_are_refused(self):
        for name, args in (('router_read', {'view': 'raw'}), ('router_read', {'page_size': 500}), ('router_read', {'mac': MAC_TV}),
                           ('router_action', {'phase': 'apply', 'action_id': 'x'}),
                           ('router_action', {'phase': 'prepare', 'action': 'factory_reset'}),
                           ('router_action', {'phase': 'prepare', 'action': 'reboot', 'params': {'now': True}})):
            self.assertEqual(self.call(name, **args)['state'], 'refused', (name, args))

    def test_home_assistant_request_runs_once_and_writes_status(self):
        self.call('router_read')
        (self.tmp / 'requests' / 'ha-0001-reconnect.json').write_text(json.dumps({'action': 'reconnect_wan', 'params': {}, 'origin': 'home_assistant'}))
        (self.tmp / 'requests' / 'bad name.json').write_text('{}')
        (self.tmp / 'requests' / 'ha-0002-forged.json').write_text(json.dumps({'action': 'reboot', 'origin': 'mcp'}))
        self.assertEqual(broker.run_requests(self.policy, self.router, self.store, self.clock, self.clock.sleep), 3)
        self.assertEqual(list((self.tmp / 'requests').iterdir()), [])
        ok = json.loads((self.tmp / 'status' / 'results' / 'ha-0001-reconnect.json').read_text())
        self.assertEqual(ok['outcome'], 'confirmed')
        self.assertEqual(ok['origin'], 'home_assistant')
        forged = json.loads((self.tmp / 'status' / 'results' / 'ha-0002-forged.json').read_text())
        self.assertEqual(forged['outcome'], 'refused')
        self.assertNotIn('reboot', self.fake.sent)
        broker.write_status(self.policy, self.store, self.clock)
        status = json.loads((self.tmp / 'status' / 'snapshot.json').read_text())
        self.assertTrue(status['available'])
        self.assertEqual(status['recent_actions'][0]['action'], 'reconnect_wan')
        self.assertNotIn(MAC_TV, json.dumps(status))
        # MCP prepare budget is shared with Home Assistant requests
        self.assertEqual(self.call('router_action', phase='prepare', action='reconnect_wan', params={})['reason'], 'minimum_spacing')

    def test_status_file_marks_old_snapshot_unavailable(self):
        self.call('router_read')
        self.clock.t += 1000
        broker.write_status(self.policy, self.store, self.clock)
        self.assertFalse(json.loads((self.tmp / 'status' / 'snapshot.json').read_text())['available'])

    def test_policy_template_shape(self):
        text = (Path(broker.__file__).parent / 'policy.template.json').read_text().replace('@ROUTER_GATEWAY@', '203.0.113.1')
        path = self.tmp / 'p.json'
        path.write_text(text)
        p = broker.load_policy(path)
        self.assertEqual(set(p['limits']), set(broker.ACTIONS))


class MerParsingTest(unittest.TestCase):
    def test_wan_requires_explicit_status(self):
        for raw, expected in (([], None), (['status '], None), (['status 2'], None),
                              (['status 0'], False), (['status 1'], True)):
            with self.subTest(raw=raw):
                snap = broker.parse_snapshot({'23|1,0,0': raw}, {}, b'test', 1_800_000_000)
                self.assertIs(snap['wan']['connected'], expected)

    def test_blocks_fields_and_tables(self):
        text = '00000\r\nid 23|1,0,0\r\nstatus 1\r\nupTime 100\r\nid 60|1,0,0\r\nalive 0 1\r\nmode 0 5\r\nnameId 0 4\r\n'
        blocks = mer.parse_blocks(text)
        self.assertEqual(mer.fields(blocks['23|1,0,0']), {'status': '1', 'upTime': '100'})
        self.assertEqual(mer.table(blocks['60|1,0,0']), [{'alive': '1', 'mode': '5', 'nameId': '4'}])
        self.assertEqual(mer.instr_value('00000\r\n0 1 2 3\r\n'), '0 1 2 3')
        with self.assertRaises(mer.RouterError):
            mer.instr_value('00005\r\n')


if __name__ == '__main__':
    unittest.main()
