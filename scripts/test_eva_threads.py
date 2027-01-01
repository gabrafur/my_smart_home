import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location('eva_threads', Path(__file__).with_name('eva-threads.py'))
et = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(et)

EVA, GERAL = 'p-eva', 'p-geral'
DAY = 86_400_000
NOW = 2_000_000_000_000


def tid(n):
    return f'00000000-0000-0000-0000-{n:012d}'


class Fixture:
    def __init__(self, root):
        self.root = Path(root)
        self.codex = self.root / 'codex'
        self.codex.mkdir()
        self.state = self.root / 'state'
        self.local_state = self.root / 'local-state'
        db = sqlite3.connect(self.codex / 'state_5.sqlite')
        db.executescript('''
          create table projects(id text primary key, name text);
          create table thread_spawn_edges(parent_thread_id text, child_thread_id text primary key, status text);
          create table threads(id text primary key, rollout_path text, source text, cwd text,
            title text, name text, archived integer, archived_at integer, first_user_message text,
            originator text, thread_source text, project_id text, is_pinned integer default 0,
            created_at_ms integer, updated_at_ms integer);
        ''')
        db.execute("insert into projects values (?, 'Raspberry — Eva'), (?, 'Raspberry — Geral')", (EVA, GERAL))
        db.commit()
        db.close()
        broker = sqlite3.connect(self.root / 'broker.sqlite3')
        broker.execute('create table tasks(id text, thread text)')
        broker.commit()
        broker.close()

    def thread(self, n, **kw):
        row = dict(id=tid(n), rollout_path=None, source='vscode', cwd='/mnt/data/docker', title='t', name=None,
                   archived=0, archived_at=None, first_user_message='oi', originator='Codex Desktop',
                   thread_source='user', project_id=GERAL, is_pinned=0, created_at_ms=NOW, updated_at_ms=NOW)
        row.update(kw)
        db = sqlite3.connect(self.codex / 'state_5.sqlite')
        db.execute(f"insert into threads({','.join(row)}) values ({','.join('?' * len(row))})", tuple(row.values()))
        db.commit()
        db.close()

    def edge(self, parent, child):
        db = sqlite3.connect(self.codex / 'state_5.sqlite')
        db.execute("insert into thread_spawn_edges values (?, ?, 'done')", (tid(parent), tid(child)))
        db.commit()
        db.close()

    def history(self, n, text):
        db = sqlite3.connect(self.codex / 'thread_history_1.sqlite')
        db.execute('create table if not exists thread_items(thread_id, item_type, rollout_ordinal, item_json)')
        db.execute("insert into thread_items values (?, 'agentMessage', 1, ?)", (tid(n), json.dumps({'text': 'velho'})))
        db.execute("insert into thread_items values (?, 'agentMessage', 2, ?)", (tid(n), json.dumps({'text': text})))
        db.commit()
        db.close()

    def broker_thread(self, n):
        db = sqlite3.connect(self.root / 'broker.sqlite3')
        db.execute('insert into tasks values (?, ?)', ('task', tid(n)))
        db.commit()
        db.close()

    def env(self):
        return {'EVA_THREADS_CODEX_HOME': str(self.codex), 'EVA_THREADS_BROKER_DB': str(self.root / 'broker.sqlite3'),
                'EVA_THREADS_LEGACY_DB': str(self.root / 'missing.sqlite3'), 'EVA_THREADS_STATE': str(self.state),
                'EVA_THREADS_LOCAL_STATE': str(self.local_state), 'EVA_THREADS_DISK': str(self.root),
                'EVA_THREADS_CLAUDE_PROJECTS': str(self.root / 'claude'),
                'EVA_THREADS_SPOOL': str(self.root / 'spool')}

    def project_of(self, n):
        db = sqlite3.connect(self.codex / 'state_5.sqlite')
        try:
            return db.execute('select project_id from threads where id=?', (tid(n),)).fetchone()[0]
        finally:
            db.close()


class FakeClient:
    def __init__(self, busy=(), fail=()):
        self.calls, self.busy, self.fail, self.closed = [], set(busy), set(fail), False

    def call(self, method, params):
        self.calls.append((method, params['threadId']))
        if method in self.fail:
            raise et.RpcError('refused')
        if method == 'thread/read':
            return {'thread': {'status': {'type': 'active' if params['threadId'] in self.busy else 'notLoaded'}}}
        return {}

    def close(self):
        self.closed = True


class EvaThreadsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.f = Fixture(self.tmp.name)
        self.patch = mock.patch.dict(os.environ, self.f.env())
        self.patch.start()
        self.enterContext(mock.patch.object(et, 'BACKLOG', self.f.root / 'queue/BACKLOG.md'))
        self.policy = et.load_policy()

    def tearDown(self):
        self.patch.stop()
        self.tmp.cleanup()

    def by_id(self, data):
        return {t['id']: t for t in data['threads']}

    def test_origin_comes_only_from_recorded_evidence(self):
        self.f.thread(1)
        self.f.thread(2)
        self.f.broker_thread(2)
        self.f.thread(3, first_user_message='[origem: eva | host: claude]\nCorrija o fluxo')
        self.f.thread(4, originator='codex_chatgpt_ios_remote')
        self.f.thread(5, source='{"subagent":{"other":"guardian"}}')
        self.f.thread(6, originator='codex_chatgpt_ios_remote')
        et.cmd_classify(et.paths(), tid(6), 'eva')
        self.f.thread(7, name='raspberry-task-' + 'a' * 32, thread_source=None)
        self.f.thread(8, first_user_message='Fale com a [origem: eva] depois')
        got = self.by_id(et.collect(et.paths(), self.policy, NOW))
        self.assertEqual(got[tid(1)]['origin'], 'user')
        self.assertEqual((got[tid(2)]['origin'], got[tid(2)]['evidence']), ('eva', 'registry'))
        self.assertEqual((got[tid(3)]['origin'], got[tid(3)]['evidence']), ('eva', 'marker'))
        self.assertEqual((got[tid(4)]['origin'], got[tid(4)]['evidence']), ('user', 'default'),
                         'a ChatGPT client alone is the owner\'s thread')
        self.assertEqual(got[tid(5)]['origin'], 'subagent')
        self.assertEqual((got[tid(6)]['origin'], got[tid(6)]['evidence']), ('eva', 'owner'))
        self.assertEqual(got[tid(7)]['evidence'], 'broker_name')
        self.assertEqual(got[tid(8)]['origin'], 'user', 'marker must open the first message')

    def test_owner_classification_overrides_registry_and_rejects_bad_input(self):
        self.f.thread(1)
        self.f.broker_thread(1)
        et.cmd_classify(et.paths(), tid(1), 'user')
        self.assertEqual(self.by_id(et.collect(et.paths(), self.policy, NOW))[tid(1)]['origin'], 'user')
        with self.assertRaises(et.Refused):
            et.cmd_classify(et.paths(), 'not-an-id', 'eva')
        with self.assertRaises(et.Refused):
            et.cmd_classify(et.paths(), tid(1), 'robot')
        self.assertEqual(os.stat(self.f.state / 'owner-classification.json').st_mode & 0o777, 0o600)

    def test_reconcile_moves_only_proven_eva_threads_with_backup_and_ledger(self):
        self.f.thread(1, first_user_message='[origem: eva | host: grok] tarefa')
        self.f.thread(2, originator='codex_chatgpt_ios_remote')
        self.f.thread(3)
        self.f.thread(4, project_id=EVA)
        self.f.broker_thread(4)
        dry = et.reconcile(et.paths(), self.policy, apply=False)
        self.assertEqual([m['id'] for m in dry['planned']], [tid(1)])
        self.assertEqual(self.f.project_of(1), GERAL, 'dry run must not write')
        done = et.reconcile(et.paths(), self.policy, apply=True)
        self.assertEqual(done['moved'], [tid(1)])
        self.assertEqual(self.f.project_of(1), EVA)
        self.assertEqual(self.f.project_of(2), GERAL, 'a hint alone never moves a thread')
        backups = list((self.f.state / 'backups').glob('moves-*.json'))
        self.assertEqual(json.loads(backups[0].read_text())['rows'], [{'id': tid(1), 'project_id': GERAL}])
        ledger = json.loads((self.f.state / 'ledger.json').read_text())['threads']
        self.assertEqual(sorted(ledger), [tid(1), tid(4)])
        self.assertEqual(et.reconcile(et.paths(), self.policy, apply=True)['moved'], [], 'idempotent')

    def test_reconcile_moves_owner_classified_threads_out_of_the_eva_project(self):
        self.f.thread(1, project_id=EVA)
        et.cmd_classify(et.paths(), tid(1), 'user')
        self.f.thread(2, project_id=EVA)
        self.f.thread(3, project_id=EVA)
        self.f.broker_thread(3)
        report = et.summarize(et.collect(et.paths(), self.policy, NOW), et.paths(), self.policy)
        self.assertEqual(sorted(m['id'] for m in report['misplaced_user']), [tid(1), tid(2)])
        self.assertEqual(et.reconcile(et.paths(), self.policy, apply=False)['planned'],
                         [{'id': tid(1), 'evidence': 'owner', 'from': 'eva'}])
        done = et.reconcile(et.paths(), self.policy, apply=True)
        self.assertEqual(done['moved'], [tid(1)])
        self.assertEqual(self.f.project_of(1), GERAL)
        self.assertEqual(self.f.project_of(2), EVA, 'owner by default only is reported, never moved')
        self.assertEqual(self.f.project_of(3), EVA)
        self.assertEqual(et.reconcile(et.paths(), self.policy, apply=True)['moved'], [], 'idempotent')

    def test_ledger_keeps_threads_that_disappear(self):
        self.f.thread(1, project_id=EVA)
        self.f.broker_thread(1)
        et.reconcile(et.paths(), self.policy, apply=True)
        db = sqlite3.connect(self.f.codex / 'state_5.sqlite')
        db.execute('delete from threads')
        db.commit()
        db.close()
        et.reconcile(et.paths(), self.policy, apply=True)
        entry = json.loads((self.f.state / 'ledger.json').read_text())['threads'][tid(1)]
        self.assertIn('missing_since_ms', entry)

    def test_retention_plan_by_origin_with_protections(self):
        self.f.thread(1, project_id=EVA, updated_at_ms=NOW - 89 * DAY)
        self.f.broker_thread(1)
        self.f.thread(2, project_id=EVA, updated_at_ms=NOW - 91 * DAY)
        self.f.broker_thread(2)
        self.f.thread(3, updated_at_ms=NOW - 31 * DAY)
        self.f.thread(4, archived=1, updated_at_ms=NOW - 181 * DAY)
        self.f.thread(5, updated_at_ms=NOW - 40 * DAY, is_pinned=1)
        self.f.thread(6, updated_at_ms=NOW - 40 * DAY)
        self.f.thread(7, updated_at_ms=NOW - 20 * DAY)
        self.f.thread(8, source='{"subagent":{"other":"guardian"}}', archived=1, updated_at_ms=NOW - 31 * DAY)
        self.f.thread(9, source='{"subagent":{}}', updated_at_ms=NOW - 31 * DAY)
        self.f.edge(parent=7, child=9)
        self.f.thread(10, originator='codex_chatgpt_ios_remote', updated_at_ms=NOW - 400 * DAY)
        backlog = self.f.local_state / 'eva-maintenance/a/b'
        backlog.mkdir(parents=True)
        (backlog / 'BACKLOG.md').write_text(f'- [ ] retomar {tid(6)}\n')
        got = self.by_id(et.collect(et.paths(), self.policy, NOW))
        plan = {k: (v['retention'] or {}).get('action') for k, v in got.items()}
        self.assertIsNone(plan[tid(1)])
        self.assertEqual(got[tid(2)]['retention'], {'action': 'delete', 'idle_days': 91, 'distill': True},
                         'Eva threads go straight to deletion, never to archive')
        self.assertEqual(plan[tid(3)], 'archive')
        self.assertEqual(plan[tid(4)], 'propose_delete')
        self.assertIsNone(plan[tid(5)], 'pinned threads are never touched')
        self.assertIsNone(plan[tid(6)], 'threads cited in the backlog are never touched')
        self.assertIsNone(plan[tid(7)])
        self.assertEqual(plan[tid(8)], 'delete')
        self.assertIsNone(plan[tid(9)], 'a subagent waits for its parent to go idle')
        self.assertEqual(plan[tid(10)], 'archive', 'without proof of Eva origin it follows the owner policy')

    def test_permanent_queue_precedes_legacy_and_blocks_on_loss(self):
        legacy = self.f.local_state / 'eva-maintenance/a/b'
        legacy.mkdir(parents=True)
        (legacy / 'BACKLOG.md').write_text('old')
        target = et.paths()['backlog']
        target.parent.mkdir()
        with self.assertRaises(et.Refused):
            et.backlog_text(et.paths())
        target.write_text('current')
        self.assertEqual(et.backlog_text(et.paths()), 'current')
        target.unlink()
        target.symlink_to(legacy / 'BACKLOG.md')
        with self.assertRaises(et.Refused):
            et.backlog_text(et.paths())

    def test_owner_approval_turns_a_proposal_into_a_deletion(self):
        self.f.thread(1, archived=1, updated_at_ms=NOW - 200 * DAY)
        with mock.patch.object(et.time, 'time', return_value=NOW / 1000):
            self.assertEqual(et.approve_deletions(et.paths(), self.policy), {'approved': 1})
        got = self.by_id(et.collect(et.paths(), self.policy, NOW))
        self.assertEqual(got[tid(1)]['retention']['action'], 'delete')

    def test_disk_pressure_halves_the_delays(self):
        self.f.thread(1, updated_at_ms=NOW - 20 * DAY)
        with mock.patch.object(et, 'disk_free_percent', return_value=10.0):
            got = self.by_id(et.collect(et.paths(), self.policy, NOW))
        self.assertEqual(got[tid(1)]['retention']['action'], 'archive')

    def test_policy_refuses_archiving_eva_threads(self):
        bad = json.loads(json.dumps(self.policy))
        bad['retention']['eva']['archive_after_inactive_days'] = 7
        path = Path(self.tmp.name) / 'policy.json'
        path.write_text(json.dumps(bad))
        with self.assertRaises(et.Refused):
            et.load_policy(path)

    def test_apply_distills_trashes_deletes_and_archives_through_the_app_server(self):
        rollout = self.f.root / 'rollout-x.jsonl.zst'
        rollout.write_bytes(b'conversa')
        self.f.thread(1, project_id=EVA, updated_at_ms=NOW - 100 * DAY, rollout_path=str(rollout)[:-4],
                      first_user_message='Corrija o fluxo')
        self.f.broker_thread(1)
        self.f.history(1, 'Fluxo corrigido e publicado.')
        self.f.thread(2, updated_at_ms=NOW - 40 * DAY)
        self.f.thread(3, updated_at_ms=NOW - 40 * DAY)
        client = FakeClient(busy={tid(3)})
        with mock.patch.object(et.time, 'time', return_value=NOW / 1000):
            result = et.apply_retention(et.paths(), self.policy, True, connect=lambda: client)
        self.assertEqual(result['deleted'], [tid(1)])
        self.assertEqual(result['archived'], [tid(2)])
        self.assertEqual(result['failed'], [{'id': tid(3), 'reason': 'status_active'}])
        self.assertIn(('thread/delete', tid(1)), client.calls)
        self.assertTrue(client.closed)
        entry = json.loads((self.f.state / 'ledger.json').read_text())['deleted'][tid(1)]
        self.assertEqual(entry['last_answer'], 'Fluxo corrigido e publicado.')
        self.assertEqual(entry['first_message'], 'Corrija o fluxo')
        self.assertEqual(Path(entry['trash']).read_bytes(), b'conversa')
        self.assertEqual(os.stat(entry['trash']).st_mode & 0o777, 0o600)

    def test_a_failed_delete_keeps_no_deletion_record(self):
        self.f.thread(1, project_id=EVA, updated_at_ms=NOW - 100 * DAY)
        self.f.broker_thread(1)
        client = FakeClient(fail={'thread/delete'})
        with mock.patch.object(et.time, 'time', return_value=NOW / 1000):
            result = et.apply_retention(et.paths(), self.policy, True, connect=lambda: client)
        self.assertEqual(result['deleted'], [])
        self.assertEqual(result['failed'][0]['id'], tid(1))
        self.assertEqual(json.loads((self.f.state / 'ledger.json').read_text())['deleted'], {})

    def test_dry_run_and_report_mode_never_touch_the_app_server(self):
        self.f.thread(1, updated_at_ms=NOW - 40 * DAY)
        connect = mock.Mock()
        self.assertFalse(et.apply_retention(et.paths(), self.policy, False, connect=connect)['applied'])
        self.assertFalse(et.apply_retention(et.paths(), {**self.policy, 'retention_mode': 'report'}, True,
                                            connect=connect)['applied'])
        connect.assert_not_called()

    def test_limit_defers_the_rest_and_trash_is_purged_after_its_window(self):
        for n in range(1, 4):
            self.f.thread(n, updated_at_ms=NOW - 40 * DAY)
        old = self.f.state / 'trash' / '19700101'
        old.mkdir(parents=True)
        policy = {**self.policy, 'limits': {'max_actions_per_run': 2}}
        with mock.patch.object(et.time, 'time', return_value=NOW / 1000):
            result = et.apply_retention(et.paths(), policy, True, connect=lambda: FakeClient())
        self.assertEqual((len(result['archived']), result['deferred']), (2, 1))
        self.assertEqual(result['trash_purged'], ['19700101'])

    def test_reclaim_returns_free_pages_of_incremental_databases(self):
        path = self.f.codex / 'thread_history_1.sqlite'
        db = sqlite3.connect(path)
        db.execute('pragma auto_vacuum=2')
        db.execute('vacuum')
        db.execute('create table if not exists blob(x)')
        db.executemany('insert into blob values (?)', [(b'x' * 4000,) for _ in range(300)])
        db.commit()
        db.execute('delete from blob')
        db.commit()
        db.close()
        self.assertGreater(et.reclaim(et.paths())['thread_history_1.sqlite'], 500_000)

    def test_report_is_private(self):
        self.f.thread(1)
        with mock.patch('sys.stdout'):
            self.assertEqual(et.main(['report']), 0)
        self.assertEqual(os.stat(self.f.state).st_mode & 0o777, 0o700)
        self.assertEqual(os.stat(self.f.state / 'report-latest.json').st_mode & 0o777, 0o600)
        self.assertEqual(json.loads((self.f.state / 'report-latest.json').read_text())['retention_mode'], 'apply')

    def test_eva_notices_publish_the_rule_for_a_week_and_follow_proposals(self):
        spool = self.f.root / 'spool'
        self.assertEqual(et.sync_notices(et.paths(), self.policy, et.collect(et.paths(), self.policy, NOW)),
                         {'status': 'spool_missing'})
        spool.mkdir()
        self.f.thread(1, archived=1, updated_at_ms=NOW - 200 * DAY, title='Antiga')
        et.sync_notices(et.paths(), self.policy, et.collect(et.paths(), self.policy, NOW))
        rule = json.loads((spool / 'eva_private_thread_rules.json').read_text())
        self.assertEqual(sorted(rule), ['created_at', 'message', 'notification_id', 'schema_version', 'title'])
        self.assertIn('codex_task_create', rule['message'])
        self.assertIn('codex_task_status', rule['message'])
        notice = rule['message']
        for tool in ('create', 'continue', 'status', 'result'):
            self.assertIn('duet_task_' + tool, notice)
        self.assertLess(notice.index('recibo do chat'), notice.index('duet_task_continue'))
        self.assertLess(notice.index('exclusivas da rota Codex'), notice.index('codex_task_send'))
        self.assertIn('incidente autorizado e sua revisão', notice)
        self.assertNotIn('crie uma nova', rule['message'])
        self.assertLessEqual(len(rule['message']), 6000)
        self.assertEqual(os.stat(spool / 'eva_private_thread_rules.json').st_mode & 0o777, 0o640)
        proposal = json.loads((spool / 'eva_private_thread_deletion_proposals.json').read_text())
        self.assertIn('Antiga', proposal['message'])
        later = NOW + 8 * DAY
        db = sqlite3.connect(self.f.codex / 'state_5.sqlite')
        db.execute('delete from threads')
        db.commit()
        db.close()
        result = et.sync_notices(et.paths(), self.policy, et.collect(et.paths(), self.policy, later))
        self.assertEqual(result, {'rules': 'retired', 'proposals': 'retired'})
        self.assertEqual(list(spool.iterdir()), [], 'a resolved notice is removed, never left behind')

    def test_changed_rule_replaces_old_notice_once_and_keeps_its_own_expiry(self):
        spool = self.f.root / 'spool'
        spool.mkdir()
        paths = et.paths()
        old = {'schema': 'eva-threads-notices-v1', 'rules_published_ms': NOW - DAY}
        et.write_json(paths['state'] / 'notices.json', old)
        def publish(at):
            return et.sync_notices(paths, self.policy, {'now_ms': at, 'threads': []})
        self.assertEqual(publish(NOW)['rules'], 'published')
        self.assertNotIn('rules', publish(NOW + DAY))
        with mock.patch.object(et, 'RULES_TEXT', 'Versão de teste'):
            self.assertEqual(publish(NOW + 2 * DAY)['rules'], 'published')
            self.assertNotIn('rules', publish(NOW + 8 * DAY))
            self.assertEqual(publish(NOW + 9 * DAY)['rules'], 'retired')
            self.assertEqual(publish(NOW + 10 * DAY)['rules'], 'gone')
        self.assertLess(et.RULES_TEXT.index('reserva exclusiva'), et.RULES_TEXT.index('duet_task_create'))
        self.assertIn('antes de chamar codex_task_status', et.RULES_TEXT)

    def split_projects(self):
        roots = {EVA: self.f.root / 'projetos/eva', GERAL: self.f.root / 'projetos/docker'}
        with sqlite3.connect(self.f.codex / 'state_5.sqlite') as db:
            db.execute('create table project_roots(project_id text, path text)')
            for key, name in [(EVA, 'Raspberry - Eva'), (GERAL, 'Raspberry - Codex')]:
                roots[key].mkdir(parents=True)
                db.execute('update projects set name=? where id=?', (name, key))
                db.execute('insert into project_roots values (?,?)', (key, str(roots[key])))
        return roots

    def test_split_retention_rechecks_target_before_acting(self):
        roots = self.split_projects()
        self.f.thread(1, cwd=str(roots[EVA]), project_id=EVA, updated_at_ms=NOW - 100 * DAY,
                      first_user_message='[origem: eva]')
        self.f.thread(2, cwd=str(roots[GERAL]), updated_at_ms=NOW - 40 * DAY)
        client = FakeClient()
        def read(method, params):
            self.assertEqual(method, 'thread/read')
            tid_now = params['threadId']
            return {'thread': {'id': tid_now, 'projectId': GERAL, 'cwd': str(roots[GERAL]),
                               'ephemeral': False, 'status': {'type': 'idle'} if tid_now == tid(1) else {}}}
        client.call = read
        with mock.patch.object(et.time, 'time', return_value=NOW / 1000):
            result = et.apply_retention(et.paths(), self.policy, True, connect=lambda: client)
        self.assertEqual(len(result['failed']), 2)
        self.assertEqual(result['deleted'] + result['archived'], [])

    def test_split_projects_require_matching_roots_and_independent_origin(self):
        roots = self.split_projects()
        self.f.thread(1, cwd=str(roots[EVA]), project_id=EVA, first_user_message='[origem: eva]')
        self.f.thread(2, cwd=str(roots[EVA]), project_id=EVA, updated_at_ms=NOW-200*DAY)
        self.f.thread(3, cwd=str(roots[GERAL]), project_id=EVA, updated_at_ms=NOW-200*DAY)
        self.f.thread(4, cwd=str(roots[GERAL]))
        self.f.thread(5, project_id='other')
        with mock.patch.object(et, 'registry_threads', side_effect=AssertionError('personal registry')):
            data = et.collect(et.paths(), self.policy, NOW)
        rows = self.by_id(data)
        self.assertEqual(rows[tid(1)]['origin'], 'eva')
        for n in (2, 3):
            self.assertEqual(rows[tid(n)]['origin'], 'review')
            self.assertIsNone(rows[tid(n)]['retention'])
        self.assertEqual(rows[tid(4)]['origin'], 'user')
        self.assertNotIn(tid(5), rows)
        with sqlite3.connect(self.f.codex / 'state_5.sqlite') as db:
            db.execute('update project_roots set path=?', (str(roots[GERAL]),))
        with self.assertRaisesRegex(et.Refused, 'project_root_mismatch'):
            et.collect(et.paths(), self.policy, NOW)

    def test_missing_project_is_refused(self):
        db = sqlite3.connect(self.f.codex / 'state_5.sqlite')
        db.execute("delete from projects where name='Raspberry — Eva'")
        db.commit()
        db.close()
        with self.assertRaises(et.Refused):
            et.collect(et.paths(), self.policy, NOW)


if __name__ == '__main__':
    unittest.main()
