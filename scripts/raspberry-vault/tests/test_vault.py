import json
import os
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from helpers import Env, MASTER, SECRET_MARKERS, vault_broker
from pathlib import Path
import mcp_stdio


def leaks(reply):
    text = json.dumps(reply)
    return [m for m in SECRET_MARKERS if m in text]


class LockAndSession(unittest.TestCase):
    def test_locked_vault_refuses_and_unlock_works(self):
        env = Env()
        self.assertEqual(env.call('search', query='serv')['error'], 'vault_locked')
        self.assertEqual(env.broker.admin({'verb': 'unlock', 'password': 'wrong'})['error'], 'unlock_rejected')
        self.assertTrue(env.unlock()['ok'])
        self.assertTrue(env.call('search', query='serv')['ok'])

    def test_idle_session_expires_and_locks(self):
        env = Env(extra_config={'idle_lock_seconds': 1})
        env.unlock()
        time.sleep(1.2)
        reply = env.call('search', query='serv')
        self.assertEqual(reply['error'], 'session_expired')
        self.assertEqual(reply['details']['reason'], 'idle_timeout')
        status = env.call('status')['result']
        self.assertFalse(status['unlocked'])

    def test_owner_lock_closes_session(self):
        env = Env()
        env.unlock()
        env.broker.admin({'verb': 'lock'})
        self.assertEqual(env.call('search')['error'], 'vault_locked')


class LocalSecrets(unittest.TestCase):
    """Owner request 05/12/2026: the Raspberry's SSH key and GitHub token live in the vault and the
    owner's git/ssh and gh read them from there; only root-pinned items, only on the admin socket."""

    TOKEN = 'fake-pat-0123456789'  # PRIVACY_TEST_FIXTURE

    def key(self):
        work = tempfile.mkdtemp(prefix='local-secret-test-')
        subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'raspberry', '-f', work + '/k'], check=True)
        return Path(work, 'k').read_text(), Path(work, 'k.pub').read_text().split()[1]

    def test_import_replies_with_metadata_only_and_is_not_duplicated(self):
        env = Env()
        env.unlock()
        private, public = self.key()
        reply = env.broker.admin({'verb': 'import_secret', 'kind': 'ssh_private_key', 'name': 'GitHub SSH',
                                  'folder': 'Raspberry', 'secret': private})
        self.assertTrue(reply['ok'], reply)
        self.assertEqual(leaks(reply), [])
        self.assertEqual(reply['result']['public_key'].split()[1], public)
        self.assertEqual(reply['result']['verified'], 'read_back_matches')
        stored = env.item(reply['result']['item']['id'])
        self.assertEqual(stored['sshKey']['privateKey'].strip(), private.strip())
        again = env.broker.admin({'verb': 'import_secret', 'kind': 'ssh_private_key', 'name': 'GitHub SSH',
                                  'folder': 'Raspberry', 'secret': private})['result']
        self.assertEqual((again['created'], again['reason'], again['same_secret']), (False, 'already_exists', True))
        token = env.broker.admin({'verb': 'import_secret', 'kind': 'token', 'name': 'GitHub PAT', 'folder': 'Raspberry',
                                  'username': 'owner', 'uri': 'https://github.com', 'secret': self.TOKEN + '\n'})
        self.assertNotIn(self.TOKEN, json.dumps(token))
        self.assertEqual(env.item(token['result']['item']['id'])['login']['password'], self.TOKEN)
        bad = env.broker.admin({'verb': 'import_secret', 'kind': 'ssh_private_key', 'name': 'x', 'secret': 'not a key'})
        self.assertEqual(bad['error'], 'invalid_argument')

    def test_only_pinned_items_are_read_and_never_through_the_client(self):
        env = Env()
        env.unlock()
        private, _ = self.key()
        ssh_id = env.broker.admin({'verb': 'import_secret', 'kind': 'ssh_private_key', 'name': 'GitHub SSH',
                                   'secret': private})['result']['item']['id']
        env.broker.config['local_secrets'] = {'github-ssh': {'item_id': ssh_id, 'kind': 'ssh_private_key'},
                                              'wrong-kind': {'item_id': ssh_id, 'kind': 'token'}}
        self.assertEqual(env.broker.admin({'verb': 'local_secret', 'name': 'github-ssh'})['result']['secret'].strip(),
                         private.strip())
        self.assertEqual(env.broker.admin({'verb': 'local_secret', 'name': 'other'})['error'], 'not_allowlisted')
        self.assertEqual(env.broker.admin({'verb': 'local_secret', 'name': 'wrong-kind'})['error'],
                         'local_secret_unavailable')
        for tool in ('local_secret', 'import_secret'):
            self.assertEqual(env.call(tool, name='github-ssh')['error'], 'unknown_tool')
        env.broker.admin({'verb': 'pause', 'by': 'home_assistant'})
        self.assertEqual(env.broker.admin({'verb': 'local_secret', 'name': 'github-ssh'})['error'], 'vault_locked')


class PersistentSession(unittest.TestCase):
    """Owner decision 05/12/2026: always unlocked, paused only on request (Eva or Home Assistant)."""

    def env(self, **extra):
        return Env(extra_config=dict({'persist_session': True, 'idle_lock_seconds': 0, 'max_session_seconds': 0},
                                     **extra))

    def restart(self, env):
        broker = vault_broker.Broker(env.config, env.broker.vault.bw)
        broker.log = lambda **_fields: None
        broker.restore()
        env.broker = broker
        return broker

    def test_unlock_survives_restart_without_master_password(self):
        env = self.env()
        self.assertTrue(env.unlock()['ok'])
        key_file = Path(env.dir) / 'session.key'
        self.assertEqual(oct(key_file.stat().st_mode & 0o777), '0o600')
        self.assertNotIn(MASTER, key_file.read_text())
        self.restart(env)
        self.assertTrue(env.call('status')['result']['unlocked'])
        self.assertTrue(env.call('search', query='Serviço')['ok'])

    def test_no_automatic_lock_when_limits_are_zero(self):
        env = self.env()
        env.unlock()
        env.broker.session.last_used = env.broker.session.unlocked_at = 1
        env.broker.tick()
        status = env.call('status')['result']
        self.assertTrue(status['unlocked'])
        self.assertIsNone(status['idle_lock_at'])
        self.assertIsNone(status['max_age_lock_at'])

    def test_pause_refuses_requests_and_resume_needs_no_password(self):
        env = self.env()
        env.unlock()
        reply = env.broker.admin({'verb': 'pause', 'by': 'home_assistant'})
        self.assertEqual(reply['result'], {'unlocked': False, 'expired_reason': 'paused',
                                           'locked_by': 'home_assistant', 'resumable': True})
        refused = env.call('search', query='Serviço')
        self.assertEqual((refused['error'], refused['details']), ('vault_locked', {'locked_by': 'home_assistant'}))
        self.restart(env)
        self.assertEqual(env.call('status')['result']['locked_by'], 'home_assistant', 'pause survives a restart')
        self.assertTrue(env.broker.admin({'verb': 'resume', 'by': 'home_assistant'})['result']['unlocked'])
        self.restart(env)
        self.assertTrue(env.call('status')['result']['unlocked'])

    def test_client_can_lock_but_never_unlock(self):
        env = self.env()
        env.unlock()
        self.assertEqual(env.call('lock')['result']['locked_by'], 'chatgpt')
        self.assertFalse(env.call('search')['ok'])
        for tool in ('unlock', 'resume', 'pause'):
            self.assertEqual(env.call(tool)['error'], 'unknown_tool')
        self.assertEqual(env.broker.admin({'verb': 'pause', 'by': 'intruder'})['error'], 'invalid_argument')
        # The caller label comes from the socket peer; anything else is refused, arguments cannot forge it.
        self.assertEqual(env.broker.call('status', {}, 'home_assistant')['error'], 'unknown_tool')
        env.broker.admin({'verb': 'resume', 'by': 'owner'})
        self.assertEqual(env.broker.call('lock', {'_caller': 'owner'}, 'claude')['result']['locked_by'], 'claude')

    def test_full_lock_erases_kept_session(self):
        env = self.env()
        env.unlock()
        env.broker.admin({'verb': 'lock'})
        self.assertFalse((Path(env.dir) / 'session.key').exists())
        self.assertEqual(env.broker.admin({'verb': 'resume', 'by': 'home_assistant'})['error'], 'unlock_required')
        self.restart(env)
        self.assertFalse(env.call('status')['result']['unlocked'])

    def test_rejected_kept_key_is_dropped(self):
        env = self.env()
        env.unlock()
        state = env.state()
        state['session'] = None  # the CLI was locked behind the broker's back
        Path(env.store).write_text(json.dumps(state))
        self.restart(env)
        self.assertFalse(env.call('status')['result']['unlocked'])
        self.assertFalse((Path(env.dir) / 'session.key').exists())

    def test_without_persistence_pause_still_resumes_in_memory(self):
        env = Env()
        env.unlock()
        env.broker.admin({'verb': 'pause', 'by': 'owner'})
        self.assertFalse((Path(env.dir) / 'session.key').exists())
        self.assertTrue(env.broker.admin({'verb': 'resume', 'by': 'owner'})['result']['unlocked'])


class SearchAndBinding(unittest.TestCase):
    def setUp(self):
        self.env = Env()
        self.env.unlock()

    def test_search_returns_metadata_only(self):
        reply = self.env.call('search', host='service.example')
        self.assertEqual(reply['result']['count'], 2)
        self.assertEqual(leaks(reply), [])
        self.assertTrue(all(set(i) == {'id', 'name', 'type'} for i in reply['result']['items']))

    def test_unfiled_snapshot(self):
        env = self.env
        state = env.state()
        folders = [{'id': 'f1', 'name': 'Sem pasta'}, {'id': 'f2', 'name': 'Outra'}]
        items = [dict(id=str(i), type=1+i%9, name='Mesmo', notes='private',
                      **({'folderId': None} if i%2 else {})) for i in reversed(range(57))]
        filed = [dict(id=f['id'], name='Mesmo', type=1, folderId=f['id']) for f in folders]
        def store(rows):
            Path(env.store).write_text(json.dumps(dict(state, items=rows, folders=folders)))
        def search(**args):
            return env.call('search', **args)['result']

        store(filed)
        empty = search(folder_state='unfiled')
        self.assertEqual((empty['items'], empty['count'], empty['complete']), ([], 0, True))
        self.assertIsNotNone(empty['observed_at'])
        self.assertIsNone(empty['next_cursor'])
        self.assertEqual(search(folder='Sem pasta')['items'][0]['id'], 'f1')
        self.assertEqual(env.call('search', folder='ausente')['error'], 'folder_not_found')
        store(items + filed)
        for t, kind in {**vault_broker.ITEM_TYPES, 9: 'other'}.items():
            rows = search(folder_state='unfiled', type=kind)['items']
            self.assertEqual({r['id'] for r in rows}, {i['id'] for i in items if i['type'] == t})
        page = search(folder_state='unfiled')
        observed = page['observed_at']
        cursor = page['next_cursor']
        self.assertEqual(len(page['items']), 25)
        self.assertEqual(env.call('search', type='login', cursor=cursor)['error'], 'cursor_filter_mismatch')
        store(filed)  # changes after observation cannot shift the next pages
        received = []
        while True:
            self.assertEqual((page['observed_at'], page['count'], page['complete']), (observed, 57, True))
            for row in page['items']:
                self.assertEqual(set(row), {'id', 'name', 'type'})
                received.append(row['id'])
            if not page['next_cursor']:
                break
            page = search(cursor=page['next_cursor'])
        self.assertEqual(received, sorted(i['id'] for i in items))
        with patch.object(vault_broker.time, 'monotonic', return_value=time.monotonic()+901):
            self.assertEqual(env.call('search', cursor=cursor)['error'], 'cursor_expired')
        self.assertFalse(any(c[0] in ('edit', 'create', 'delete') for c in env.state()['calls']))

    def test_read_failures_have_no_count_or_items(self):
        self.env.fail_next('sync', [True])
        self.assertEqual(self.env.call('search', folder_state='unfiled')['error'], 'bw_failed')
        bw = self.env.broker.vault.bw
        for malformed in (None, {}, {'data': None}, {'data': [], 'continuationToken': 'more'}, [None]):
            with patch.object(bw, '_run', return_value=malformed):
                reply = self.env.call('search', folder_state='unfiled')
                self.assertEqual(reply['error'], 'bw_invalid_response')
                self.assertNotIn('result', reply)

    def test_ambiguous_account_and_wrong_destination(self):
        v = self.env.broker.vault
        with self.assertRaises(vault_broker.OpError) as ctx:
            v.resolve_login('item-alice', expected_username='bob')
        self.assertEqual(ctx.exception.code, 'account_mismatch')
        with self.assertRaises(vault_broker.OpError) as ctx:
            v.resolve_login('item-alice', expected_host='service.example.evil.test')
        self.assertEqual(ctx.exception.code, 'destination_mismatch')
        self.assertEqual(v.resolve_login('item-alice', 'alice', 'login.service.example')['id'], 'item-alice')

    def test_browser_open_rejects_foreign_host_before_launch(self):
        reply = self.env.call('browser_open', item_id='item-alice', url='https://phish.test/login')
        self.assertEqual(reply['error'], 'destination_mismatch')
        reply = self.env.call('browser_open', item_id='item-alice', url='http://service.example/login')
        self.assertEqual(reply['error'], 'insecure_origin')


class ItemsAndFolders(unittest.TestCase):
    def setUp(self):
        self.env = Env()
        self.env.unlock()

    def test_login_create_is_idempotent_and_hides_password(self):
        args = dict(name='Teste Infra', username='ops', uris=['https://infra.example/'], folder='Infra',
                    password_policy={'length': 20, 'special': False}, request_id='req-1')
        first = self.env.call('login_create', **args)
        self.assertTrue(first['result']['created'])
        self.assertNotIn('password', json.dumps(first['result']['item']).replace('has_password', ''))
        again = self.env.call('login_create', **args)
        self.assertEqual(again['result']['reason'], 'request_already_applied')
        other = self.env.call('login_create', **dict(args, request_id='req-2'))
        self.assertEqual(other['result']['reason'], 'already_exists')
        created = [i for i in self.env.state()['items'] if i['name'] == 'Teste Infra']
        self.assertEqual(len(created), 1)
        pw = created[0]['login']['password']
        self.assertEqual(len(pw), 20)
        self.assertTrue(pw.isalnum())
        self.assertEqual(self.env.call('folder_list')['result']['folders'], ['Infra'])

    def test_item_update_preserves_untouched_fields(self):
        before = self.env.item('item-alice')
        reply = self.env.call('item_update', item_id='item-alice', request_id='u1',
                              changes={'uris_add': ['https://app.service.example/'], 'generate_password': {}})
        self.assertTrue(reply['ok'], reply)
        after = self.env.item('item-alice')
        self.assertNotEqual(after['login']['password'], before['login']['password'])
        for key in ('notes', 'fields', 'attachments', 'name', 'folderId'):
            self.assertEqual(after[key], before[key])
        self.assertEqual(after['login']['totp'], before['login']['totp'])
        self.assertEqual(len(after['login']['uris']), 2)
        self.assertEqual(leaks(reply), [])

    def test_folder_delete_preserves_items_and_binds_id_and_name(self):
        env = self.env
        state = env.state()
        state['folders'] = [{'id': 'one', 'name': 'Sem pasta'}, {'id': 'two', 'name': 'Sem pasta'}]
        state['items'][0]['folderId'] = 'one'
        Path(env.store).write_text(json.dumps(state))
        args = dict(folder_id='one', expected_name='Sem pasta')
        self.assertIn({'id': 'one', 'name': 'Sem pasta'}, env.call('folder_list')['result']['entries'])
        self.assertFalse(env.call('folder_delete', **args)['result']['deleted'])
        self.assertEqual(env.call('folder_delete', **args, dry_run='false')['error'], 'invalid_argument')
        self.assertEqual(env.call('folder_delete', folder_id='one', expected_name='Outro', dry_run=False)['error'],
                         'folder_name_mismatch')
        self.assertFalse(any(cmd[0] == 'delete' for cmd in env.state()['calls']))
        self.assertTrue(env.call('folder_delete', **args, dry_run=False)['result']['deleted'])
        self.assertEqual(env.call('folder_delete', **args, dry_run=False)['error'], 'folder_not_found')
        state['items'][0]['folderId'] = None
        self.assertEqual(env.state()['items'], state['items'])
        self.assertEqual(env.state()['folders'], state['folders'][1:])
        self.assertEqual([cmd for cmd in env.state()['calls'] if cmd[0] == 'delete'], [['delete', 'folder']])

    def test_folder_delete_reports_failed_verification(self):
        env = self.env
        env.call('folder_ensure', name='Teste')
        fid = env.state()['folders'][0]['id']
        env.fail_next('sync', [False, True])
        reply = env.call('folder_delete', folder_id=fid, expected_name='Teste', dry_run=False)
        self.assertEqual(reply['error'], 'folder_delete_unconfirmed')
        self.assertNotIn('result', reply)

    def test_organize_preview_apply_repeat_and_no_deletes(self):
        preview = self.env.call('organize_preview', moves=[{'item_id': 'item-alice', 'folder': 'Pessoal'},
                                                           {'item_id': 'item-note', 'folder': 'Infra'}])['result']
        self.assertEqual(preview['folders_to_create'], ['Infra', 'Pessoal'])
        self.assertEqual(preview['deletes'], 0)
        applied = self.env.call('organize_apply', plan_id=preview['plan_id'])['result']
        self.assertEqual(applied['counts'], {'moved': 2})
        self.assertEqual(self.env.call('organize_apply', plan_id=preview['plan_id'])['error'],
                         'plan_not_found_or_expired')
        again = self.env.call('organize_preview', moves=[{'item_id': 'item-alice', 'folder': 'Pessoal'}])['result']
        self.assertEqual(self.env.call('organize_apply', plan_id=again['plan_id'])['result']['counts'],
                         {'unchanged': 1})
        state = self.env.state()
        self.assertEqual(len(state['items']), 3)
        self.assertEqual(len(state['folders']), 2)
        self.assertEqual(self.env.item('item-alice')['fields'][0]['value'], 'keep-me')

    def test_exact_folder_and_full_item_preservation(self):
        state = self.env.state()
        state['folders'] = [{'id': 'parent', 'name': 'Operações'},
                            {'id': 'child', 'name': 'Operações/São Paulo'},
                            {'id': 'other', 'name': 'São Paulo'}]
        item = state['items'][0]
        item.update(organizationId='fixture-owner', collectionIds=['fixture-collection'],
                    passwordHistory=[{'password': 'old-fixture'}])
        Path(self.env.store).write_text(json.dumps(state))
        original = self.env.broker.vault.item(item['id'])
        for folder, fid in [('Operações/São Paulo', 'child'), ('Operações', 'parent')]:
            reply = self.env.call('item_update', item_id=item['id'], changes={'folder': folder})
            self.assertTrue(reply['result']['updated'])
            fresh = self.env.broker.vault.item(item['id'])
            self.assertTrue(fresh == dict(original, revisionDate=fresh['revisionDate'], folderId=fid))
        noop = self.env.call('item_update', item_id=item['id'], changes={'folder': 'Operações'})
        self.assertFalse(noop['result']['updated'])
        calls = self.env.state()['calls']
        self.assertEqual(calls.count(['edit', 'item']), 2)
        self.assertFalse(any(c[0] in ('move', 'share', 'delete') or 'item-collections' in c for c in calls))
        self.assertEqual([i['id'] for i in self.env.state()['items']], [i['id'] for i in state['items']])

    def test_partial_failure_reports_each_item_and_consumes_plan(self):
        ids = [i['id'] for i in self.env.state()['items']]
        plan = self.env.call('organize_preview', moves=[{'item_id': i, 'folder': 'Raíz'} for i in ids])['result']
        self.env.fail_next('edit', [False, True])
        reply = self.env.call('organize_apply', plan_id=plan['plan_id'])
        details = reply['details']
        self.assertEqual([r['result'] for r in details['results']],
                         ['moved', 'original_state_verified', 'not_attempted'])
        self.assertTrue(details['results'][0]['folder_created'])
        self.assertEqual((details['stage'], details['exit_code'], details['cli_version'], details['error_class']),
                         ('edit_item', 1, '1.2.3', 'bw_failed'))
        self.assertFalse(leaks(reply))
        self.assertNotIn('Simulated server error', json.dumps(reply))
        with patch.object(mcp_stdio, 'broker', return_value=reply):
            report = mcp_stdio.handle({'id': 1, 'method': 'tools/call',
                                       'params': {'name': 'vault_organize_apply'}})['result']
        self.assertFalse(report['isError'])
        self.assertFalse(report['structuredContent']['ok'])
        self.assertEqual(report['structuredContent']['details'], details)
        self.assertEqual(self.env.call('organize_apply', plan_id=plan['plan_id'])['error'],
                         'plan_not_found_or_expired')
        fid = self.env.state()['folders'][0]['id']
        self.assertEqual([self.env.broker.vault.item(i)['folderId'] for i in ids], [fid, None, None])
        self.assertEqual(self.env.state()['calls'].count(['edit', 'item']), 2)

    def test_edit_response_lost_after_commit_and_uncertain_verification(self):
        self.env.fail_next('after_edit', [True])
        reply = self.env.call('item_update', item_id='item-alice', changes={'folder': 'Teste'})
        self.assertEqual(reply['result']['write_error']['error_class'], 'bw_response_type_mismatch')
        self.assertTrue(reply['result']['updated'])
        self.assertEqual(self.env.state()['calls'].count(['edit', 'item']), 1)
        moves = [{'item_id': i, 'folder': 'Teste'} for i in ('item-bob', 'item-note')]
        plan = self.env.call('organize_preview', moves=moves)['result']
        self.env.fail_next('sync', [False, True])
        reply = self.env.call('organize_apply', plan_id=plan['plan_id'])
        self.assertEqual([r['result'] for r in reply['details']['results']], ['unconfirmed', 'not_attempted'])
        self.assertEqual(reply['details']['stage'], 'sync')
        self.assertEqual(self.env.state()['calls'].count(['edit', 'item']), 2)

    def test_folder_change_detects_collateral_field_change_on_readback(self):
        bw = self.env.broker.vault.bw
        edit = bw.edit

        def corrupt_edit(session, kind, iid, obj):
            altered = dict(obj, organizationId='unexpected-owner', collectionIds=['unexpected-collection'])
            return edit(session, kind, iid, altered)

        with patch.object(bw, 'edit', side_effect=corrupt_edit):
            reply = self.env.call('item_update', item_id='item-alice', changes={'folder': 'Teste'})
        self.assertEqual(reply['error'], 'verification_failed')
        self.assertEqual(reply['details'], {'stage': 'verify_item', 'effect': 'verification_mismatch'})
        self.assertEqual(self.env.state()['calls'].count(['edit', 'item']), 1)

    def test_disappeared_replaced_and_expired_destinations(self):
        moves = [{'item_id': 'item-note', 'folder': 'Résumé'}]
        for replacement in ([], [{'id': 'replacement', 'name': 'Résumé'}]):
            self.env.call('folder_ensure', name='Résumé')
            preview = self.env.call('organize_preview', moves=moves)['result']
            state = self.env.state()
            state['folders'] = replacement
            Path(self.env.store).write_text(json.dumps(state))
            reply = self.env.call('organize_apply', plan_id=preview['plan_id'])
            self.assertIn(reply['error'], ('folder_not_found', 'folder_changed_since_preview'))
            self.assertEqual(self.env.state()['folders'], replacement)
        plan = self.env.call('organize_preview', moves=moves)['result']
        self.env.broker.vault.plans[plan['plan_id']]['at'] -= vault_broker.PLAN_TTL
        reply = self.env.call('organize_apply', plan_id=plan['plan_id'])
        self.assertEqual(reply['error'], 'plan_not_found_or_expired')
        self.assertNotIn(['edit', 'item'], self.env.state()['calls'])

    def test_organize_detects_change_after_preview(self):
        preview = self.env.call('organize_preview', moves=[{'item_id': 'item-bob', 'folder': 'Infra'}])['result']
        self.env.call('item_update', item_id='item-bob', request_id='touch', changes={'notes_append': 'x'})
        applied = self.env.call('organize_apply', plan_id=preview['plan_id'])['result']
        self.assertEqual(applied['counts'], {'changed_since_preview': 1})

    def test_folder_rename_idempotent(self):
        self.env.call('folder_ensure', name='Infra')
        self.assertTrue(self.env.call('folder_rename', current_name='Infra', new_name='Infra Casa')['result']['renamed'])
        self.assertEqual(self.env.call('folder_rename', current_name='Infra', new_name='Infra Casa')['result']['reason'],
                         'already_renamed')

    def test_ssh_key_pair_matches_and_is_not_duplicated(self):
        reply = self.env.call('ssh_key_create', name='Projeto X deploy', folder='Infra', request_id='ssh-1')
        self.assertTrue(reply['ok'], reply)
        result = reply['result']
        self.assertTrue(result['public_key'].startswith('ssh-ed25519 '))
        self.assertTrue(result['fingerprint'].startswith('SHA256:'))
        self.assertEqual(leaks(reply), [])
        stored = next(i for i in self.env.state()['items'] if i['type'] == 5)
        self.assertEqual(vault_broker.derive_public(stored['sshKey']['privateKey']), result['public_key'].split()[1])
        with tempfile.NamedTemporaryFile('w', suffix='.pub') as pub:
            pub.write(result['public_key'] + '\n')
            pub.flush()
            fp = subprocess.run(['ssh-keygen', '-l', '-E', 'sha256', '-f', pub.name], capture_output=True,
                                text=True).stdout.split()[1]
        self.assertEqual(fp, result['fingerprint'])
        self.assertEqual(self.env.call('ssh_key_create', name='Projeto X deploy', folder='Infra',
                                       request_id='ssh-1')['result']['reason'], 'request_already_applied')
        self.assertEqual(self.env.call('ssh_key_create', name='Projeto X deploy', folder='Infra',
                                       request_id='ssh-2')['result']['reason'], 'already_exists')
        self.assertEqual(len([i for i in self.env.state()['items'] if i['type'] == 5]), 1)


class TestCleanup(unittest.TestCase):
    def test_purge_only_removes_broker_created_test_items(self):
        from helpers import seed_items
        items = seed_items() + [{'id': 'owner-zz', 'type': 2, 'name': 'ZZ Teste Cofre Raspberry do dono',
                                 'folderId': None, 'notes': None, 'revisionDate': 'r', 'fields': []}]
        env = Env(items)
        env.unlock()
        env.call('login_create', name='ZZ Teste Cofre Raspberry login', username='t', uris=['https://t.example/'],
                 folder='ZZ Teste Cofre Raspberry', request_id='t1')
        env.call('ssh_key_create', name='ZZ Teste Cofre Raspberry ssh', folder='ZZ Teste Cofre Raspberry Infra',
                 request_id='t2')
        env.call('folder_ensure', name='Pessoal')
        self.assertEqual(env.call('purge_test_items')['error'], 'unknown_tool')
        reply = env.broker.admin({'verb': 'purge_test_items'})
        self.assertEqual(reply['result'], {'deleted_items': 2, 'deleted_folders': 2})
        state = env.state()
        self.assertEqual(sorted(i['id'] for i in state['items']), ['item-alice', 'item-bob', 'item-note', 'owner-zz'])
        self.assertEqual([f['name'] for f in state['folders']], ['Pessoal'])


class Rotation(unittest.TestCase):
    def setUp(self):
        self.env = Env()
        self.env.unlock()

    def pending(self):
        return vault_broker.field_value(self.env.item('item-alice'), vault_broker.PENDING_FIELD)

    def test_vault_write_failure_before_service_change_aborts(self):
        self.env.fail_next('edit', [True])
        reply = self.env.call('rotation_start', item_id='item-alice', request_id='r0', expected_username='alice')
        self.assertEqual(reply['result']['state'], 'aborted_vault_write_failed')
        self.assertIsNone(self.pending())
        self.assertEqual(self.env.item('item-alice')['login']['password'], 's3cret-current-pass')

    def test_commit_failure_preserves_new_password_and_retry_recovers(self):
        start = self.env.call('rotation_start', item_id='item-alice', request_id='r1', expected_username='alice')
        rid = start['result']['rotation_id']
        self.assertEqual(start['result']['state'], 'pending_saved')
        new_pw = self.pending()
        self.assertTrue(new_pw)
        self.assertEqual(leaks(start), [])
        self.assertNotIn(new_pw, json.dumps(start))
        # A timeout retry of the same request returns the same rotation, no new password.
        again = self.env.call('rotation_start', item_id='item-alice', request_id='r1')
        self.assertEqual(again['result']['rotation_id'], rid)
        self.assertEqual(self.pending(), new_pw)
        self.assertEqual(self.env.call('rotation_start', item_id='item-alice', request_id='r2')['error'],
                         'rotation_in_progress')
        self.assertEqual(self.env.call('rotation_commit', rotation_id=rid, fresh_login_verified=True)['error'],
                         'rotation_wrong_state')
        self.env.call('rotation_mark_changed', rotation_id=rid)
        self.assertEqual(self.env.call('rotation_commit', rotation_id=rid, fresh_login_verified=False)['error'],
                         'fresh_login_verification_required')
        self.env.fail_next('edit', [True])
        failed = self.env.call('rotation_commit', rotation_id=rid, fresh_login_verified=True)['result']
        self.assertEqual(failed['state'], 'commit_failed_pending_preserved')
        self.assertTrue(failed['vault_has_pending'])
        self.assertEqual(self.pending(), new_pw)
        done = self.env.call('rotation_commit', rotation_id=rid, fresh_login_verified=True)['result']
        self.assertEqual(done['state'], 'committed')
        item = self.env.item('item-alice')
        self.assertEqual(item['login']['password'], new_pw)
        self.assertIsNone(self.pending())
        self.assertEqual(item['fields'], [{'name': 'custom', 'value': 'keep-me', 'type': 0, 'linkedId': None}])
        self.assertEqual(self.env.call('rotation_commit', rotation_id=rid, fresh_login_verified=True)['result']['state'],
                         'committed')

    def test_abort_only_before_service_change(self):
        rid = self.env.call('rotation_start', item_id='item-alice', request_id='r3')['result']['rotation_id']
        self.assertEqual(self.env.call('rotation_abort', rotation_id=rid)['result']['state'], 'aborted')
        self.assertIsNone(self.pending())
        rid = self.env.call('rotation_start', item_id='item-alice', request_id='r4')['result']['rotation_id']
        self.env.call('rotation_mark_changed', rotation_id=rid)
        self.assertEqual(self.env.call('rotation_abort', rotation_id=rid)['error'], 'rotation_wrong_state')

    def test_ledger_has_no_secret(self):
        self.env.call('rotation_start', item_id='item-alice', request_id='r5')
        ledger = open(self.env.config['ledger']).read()
        self.assertNotIn(self.pending(), ledger)
        self.assertEqual([m for m in SECRET_MARKERS if m in ledger], [])


class Transport(unittest.TestCase):
    def test_mcp_frontend_and_peer_check(self):
        env = Env()
        sock_path = os.path.join(env.dir, 'b.sock')
        server = vault_broker.make_server(sock_path, {os.getuid()},
                                          lambda r, uid: env.broker.call(r.get('tool'), r.get('arguments', {})), 0o600)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            listed = mcp_stdio.handle({'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, sock_path)
            names = {t['name'] for t in listed['result']['tools']}
            self.assertIn('browser_fill_credential', names)
            self.assertEqual({n for n in names if 'delete' in n}, {'vault_folder_delete'})
            self.assertFalse(any('get' in n for n in names))
            locked = mcp_stdio.handle({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call',
                                       'params': {'name': 'vault_search', 'arguments': {}}}, sock_path)
            self.assertTrue(locked['result']['isError'])
            self.assertEqual(locked['result']['structuredContent']['error'], 'vault_locked')
            env.unlock()
            ok = mcp_stdio.handle({'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                                   'params': {'name': 'vault_search', 'arguments': {'query': 'serv'}}}, sock_path)
            self.assertFalse(ok['result']['isError'])
            self.assertEqual(leaks(ok), [])
        finally:
            server.shutdown()
        refused_path = os.path.join(env.dir, 'r.sock')
        refused = vault_broker.make_server(refused_path, {os.getuid() + 12345}, lambda r, uid: {'ok': True}, 0o600)
        threading.Thread(target=refused.serve_forever, daemon=True).start()
        try:
            with socket.socket(socket.AF_UNIX) as s:
                s.connect(refused_path)
                try:
                    s.sendall(b'{"tool":"status"}\n')
                    reply = s.recv(100)
                except (ConnectionResetError, BrokenPipeError):
                    # The broker closes a refused peer without reading its request, so the
                    # kernel may report a reset instead of EOF; both carry no reply.
                    reply = b''
                self.assertEqual(reply, b'')
        finally:
            refused.shutdown()


class Release(unittest.TestCase):
    def test_release_manifest_is_current(self):
        import hashlib
        from pathlib import Path
        root = Path(vault_broker.__file__).resolve().parent
        release = json.loads((root / 'release.json').read_text())
        for name, digest in release['files'].items():
            self.assertEqual(hashlib.sha256((root / name).read_bytes()).hexdigest(), digest, name)


class NetworkPolicy(unittest.TestCase):
    def test_private_destinations_blocked(self):
        from cdp_browser import NetworkPolicy as P
        p = P(test_hosts=('127.0.0.1',))
        synthetic = ('http://192.168.0.1/', 'https://10.1.2.3/', 'https://100.100.1.1/', 'https://[::1]/',  # PRIVACY_TEST_FIXTURE
                     'https://localhost/', 'file:///etc/passwd', 'http://example.com/')
        for url in synthetic:
            self.assertFalse(p.allowed(url), url)
        self.assertTrue(p.allowed('http://127.0.0.1:8000/login'))
        self.assertTrue(p.allowed('data:text/plain,x'))


if __name__ == '__main__':
    unittest.main()
