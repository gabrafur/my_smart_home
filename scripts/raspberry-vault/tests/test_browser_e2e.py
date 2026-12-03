"""End-to-end with real headless Chromium, the local test service and the fake CLI.

Run explicitly: VAULT_E2E=1 python3 -B -m unittest test_browser_e2e
"""
import json
import os
import shutil
import unittest
import urllib.request

from helpers import Env, SECRET_MARKERS
import test_service

SYNTHETIC_LAN_URL = 'http://192.168.0.1/'  # synthetic private address, must be blocked  # PRIVACY_TEST_FIXTURE
CHROMIUM = shutil.which('chromium') or '/usr/bin/chromium'


def find(snap, **match):
    for e in snap['elements']:
        if all(e.get(k) == v for k, v in match.items()):
            return e['ref']
    raise AssertionError('element not found: %r in %r' % (match, [e for e in snap['elements']]))


@unittest.skipUnless(os.environ.get('VAULT_E2E') == '1' and os.path.exists(CHROMIUM), 'set VAULT_E2E=1')
class BrowserFlow(unittest.TestCase):
    def setUp(self):
        self.service_state = test_service.State({'alice': 's3cret-current-pass', 'bob': 'other-secret-pass'})
        self.server = test_service.serve(self.service_state)
        self.base = 'http://127.0.0.1:%d' % self.server.server_address[1]
        items = [{'id': 'item-alice', 'type': 1, 'name': 'Serviço Teste', 'folderId': None, 'notes': None,
                  'revisionDate': 'rev-a', 'fields': [],
                  'login': {'username': 'alice', 'password': 's3cret-current-pass', 'totp': None,  # PRIVACY_TEST_FIXTURE
                            'uris': [{'match': None, 'uri': self.base + '/login'}]}}]
        self.env = Env(items, {'chromium': CHROMIUM, 'insecure_test_hosts': ['127.0.0.1', 'localhost']})
        self.env.unlock()
        self.calls = []

    def tearDown(self):
        for sid in list(self.env.broker.browsers.sessions):
            self.env.broker.browsers.close(sid)
        self.env.broker.browsers.reap()
        self.server.shutdown()
        for reply in self.calls:
            text = json.dumps(reply)
            self.assertEqual([m for m in SECRET_MARKERS if m in text], [])
            for acct in self.service_state.accounts.values():
                self.assertNotIn(acct['password'], text)

    def call(self, tool, **args):
        reply = self.env.call(tool, **args)
        self.calls.append(reply)
        self.assertTrue(reply['ok'], reply)
        return reply['result']

    def login(self, credential_set='current', rotation_id=None):
        snap = self.call('browser_open', item_id='item-alice', url=self.base + '/login', expected_username='alice',
                         credential_set=credential_set, rotation_id=rotation_id)
        sid = snap['session_id']
        self.call('browser_fill_credential', session_id=sid, ref=find(snap, name='username'), credential='username')
        snap = self.call('browser_fill_credential', session_id=sid, ref=find(snap, name='password'),
                         credential='password')
        self.assertTrue(next(e for e in snap['elements'] if e.get('name') == 'password')['filled'])
        snap = self.call('browser_click', session_id=sid, ref=find(snap, tag='button'))
        return sid, snap

    def test_login_reversible_change_and_readback(self):
        sid, snap = self.login()
        self.assertIn('Conectado como alice', snap['text'])
        snap = self.call('browser_navigate', session_id=sid, url=self.base + '/settings')
        self.assertIn('Newsletter: desativada', snap['text'])
        snap = self.call('browser_click', session_id=sid, ref=find(snap, label='Ativar newsletter'))
        self.assertIn('Newsletter: ativada', snap['text'])
        self.assertTrue(self.service_state.accounts['alice']['newsletter'])
        snap = self.call('browser_click', session_id=sid, ref=find(snap, label='Desativar newsletter'))
        self.assertIn('Newsletter: desativada', snap['text'])
        self.assertFalse(self.service_state.accounts['alice']['newsletter'])
        self.assertEqual(self.call('browser_close', session_id=sid), {'closed': True})

    def test_rotation_with_vault_failure_after_service_change(self):
        rid = self.call('rotation_start', item_id='item-alice', request_id='e2e-rot',
                        expected_username='alice', password_policy={'length': 22})['rotation_id']
        sid, snap = self.login(rotation_id=rid)
        snap = self.call('browser_navigate', session_id=sid, url=self.base + '/password')
        self.call('browser_fill_credential', session_id=sid, ref=find(snap, name='current'), credential='password')
        self.call('browser_fill_credential', session_id=sid, ref=find(snap, name='new'), credential='new_password')
        snap = self.call('browser_fill_credential', session_id=sid, ref=find(snap, name='confirm'),
                         credential='new_password')
        snap = self.call('browser_click', session_id=sid, ref=find(snap, tag='button'))
        self.assertIn('Senha alterada', snap['text'])
        self.call('browser_close', session_id=sid)
        self.assertEqual(self.call('rotation_mark_changed', rotation_id=rid)['state'], 'service_changed_unverified')
        # Fresh session with the pending password proves the service accepted it.
        sid, snap = self.login('pending', rid)
        self.assertIn('Conectado como alice', snap['text'])
        self.call('browser_close', session_id=sid)
        self.env.fail_next('edit', [True])
        failed = self.call('rotation_commit', rotation_id=rid, fresh_login_verified=True)
        self.assertEqual(failed['state'], 'commit_failed_pending_preserved')
        self.assertTrue(failed['vault_has_pending'])
        self.assertEqual(self.call('rotation_commit', rotation_id=rid, fresh_login_verified=True)['state'], 'committed')
        self.assertEqual(self.env.item('item-alice')['login']['password'],
                         self.service_state.accounts['alice']['password'])
        sid, snap = self.login()
        self.assertIn('Conectado como alice', snap['text'])

    def test_wrong_origin_and_private_network_blocked(self):
        snap = self.call('browser_open', item_id='item-alice', url=self.base + '/login')
        sid = snap['session_id']
        other = 'http://localhost:%d/login' % self.server.server_address[1]
        snap = self.call('browser_navigate', session_id=sid, url=other)
        reply = self.env.call('browser_fill_credential', session_id=sid, ref=find(snap, name='password'),
                              credential='password')
        self.assertEqual(reply['error'], 'destination_mismatch')
        self.assertEqual(self.env.call('browser_navigate', session_id=sid, url=SYNTHETIC_LAN_URL)['error'],
                         'destination_blocked')
        self.assertEqual(self.env.call('browser_type', session_id=sid, ref=find(snap, name='password'),
                                       text='x')['error'], 'use_fill_credential_for_password_fields')

    def test_mfa_code_relayed_by_owner(self):
        self.service_state.mfa_code = '424242'
        sid, snap = self.login()
        self.assertIn('Verificação', snap['title'])
        snap = self.call('browser_type', session_id=sid, ref=find(snap, name='code'), text='424242')
        snap = self.call('browser_click', session_id=sid, ref=find(snap, tag='button'))
        self.assertIn('Conectado como alice', snap['text'])

    def test_locked_vault_blocks_fill_but_not_close(self):
        snap = self.call('browser_open', item_id='item-alice', url=self.base + '/login')
        self.env.broker.session.clear('idle_timeout')
        reply = self.env.call('browser_fill_credential', session_id=snap['session_id'],
                              ref=find(snap, name='password'), credential='password')
        self.assertEqual(reply['error'], 'session_expired')
        with urllib.request.urlopen(self.base + '/__state') as r:
            self.assertFalse(json.loads(r.read())['alice']['newsletter'])


if __name__ == '__main__':
    unittest.main()
