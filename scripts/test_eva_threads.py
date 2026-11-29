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

    def broker_thread(self, n):
        db = sqlite3.connect(self.root / 'broker.sqlite3')
        db.execute('insert into tasks values (?, ?)', ('task', tid(n)))
        db.commit()
        db.close()

    def env(self):
        return {'EVA_THREADS_CODEX_HOME': str(self.codex), 'EVA_THREADS_BROKER_DB': str(self.root / 'broker.sqlite3'),
                'EVA_THREADS_LEGACY_DB': str(self.root / 'missing.sqlite3'), 'EVA_THREADS_STATE': str(self.state),
                'EVA_THREADS_LOCAL_STATE': str(self.local_state), 'EVA_THREADS_DISK': str(self.root),
                'EVA_THREADS_CLAUDE_PROJECTS': str(self.root / 'claude')}

    def project_of(self, n):
        db = sqlite3.connect(self.codex / 'state_5.sqlite')
        try:
            return db.execute('select project_id from threads where id=?', (tid(n),)).fetchone()[0]
        finally:
            db.close()


class EvaThreadsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.f = Fixture(self.tmp.name)
        self.patch = mock.patch.dict(os.environ, self.f.env())
        self.patch.start()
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
        self.assertEqual(got[tid(4)]['origin'], 'review')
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
        old = NOW - 40 * DAY
        self.f.thread(1, project_id=EVA, updated_at_ms=NOW - 15 * DAY)
        self.f.broker_thread(1)
        self.f.thread(2, project_id=EVA, archived=1, archived_at=(NOW - 91 * DAY) // 1000)
        self.f.broker_thread(2)
        self.f.thread(3, updated_at_ms=old)
        self.f.thread(4, archived=1, archived_at=(NOW - 181 * DAY) // 1000)
        self.f.thread(5, updated_at_ms=old, is_pinned=1)
        self.f.thread(6, updated_at_ms=old)
        self.f.thread(7, updated_at_ms=NOW - 20 * DAY)
        self.f.thread(8, source='{"subagent":{"other":"guardian"}}', archived=1, archived_at=(NOW - 31 * DAY) // 1000)
        backlog = self.f.local_state / 'eva-maintenance/a/b'
        backlog.mkdir(parents=True)
        (backlog / 'BACKLOG.md').write_text(f'- [ ] retomar {tid(6)}\n')
        got = self.by_id(et.collect(et.paths(), self.policy, NOW))
        plan = {k: (v['retention'] or {}).get('action') for k, v in got.items()}
        self.assertEqual(plan[tid(1)], 'archive')
        self.assertEqual(got[tid(2)]['retention'], {'action': 'delete', 'archived_days': 91, 'requires': 'distillation'})
        self.assertEqual(plan[tid(3)], 'archive')
        self.assertEqual(got[tid(4)]['retention']['action'], 'propose_delete')
        self.assertIsNone(plan[tid(5)], 'pinned threads are never touched')
        self.assertIsNone(plan[tid(6)], 'threads cited in the backlog are never touched')
        self.assertIsNone(plan[tid(7)])
        self.assertEqual(plan[tid(8)], 'delete')

    def test_disk_pressure_halves_archive_delay(self):
        self.f.thread(1, updated_at_ms=NOW - 20 * DAY)
        with mock.patch.object(et, 'disk_free_percent', return_value=10.0):
            got = self.by_id(et.collect(et.paths(), self.policy, NOW))
        self.assertEqual(got[tid(1)]['retention']['action'], 'archive')

    def test_report_is_private_and_retention_stays_report_only(self):
        self.f.thread(1)
        with mock.patch('sys.stdout'):
            self.assertEqual(et.main(['report']), 0)
        self.assertEqual(os.stat(self.f.state).st_mode & 0o777, 0o700)
        self.assertEqual(os.stat(self.f.state / 'report-latest.json').st_mode & 0o777, 0o600)
        report = json.loads((self.f.state / 'report-latest.json').read_text())
        self.assertEqual(report['retention_mode'], 'report')
        tmp_policy = Path(self.tmp.name) / 'policy.json'
        tmp_policy.write_text(json.dumps({**self.policy, 'retention_mode': 'apply'}))
        with self.assertRaises(et.Refused):
            et.load_policy(tmp_policy)

    def test_missing_project_is_refused(self):
        db = sqlite3.connect(self.f.codex / 'state_5.sqlite')
        db.execute("delete from projects where name='Raspberry — Eva'")
        db.commit()
        db.close()
        with self.assertRaises(et.Refused):
            et.collect(et.paths(), self.policy, NOW)


if __name__ == '__main__':
    unittest.main()
