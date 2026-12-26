"""Status replies and admission of the Eva task service, on the exported task_store and temporary registries."""
import json, os, sys, tempfile, time, types, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / 'runtime-source' / 'task-control')]
sys.modules['peer'] = types.SimpleNamespace(connect_peer=None)  # no Codex in these tests
import server as s
from task_store import Store, fingerprint

OP, TASK, TURN = 'a' * 32, 'b' * 32, '0' * 8 + '-0000-0000-0000-' + '0' * 12
ANSWER = {'operation_id': OP, 'project': '/home/codex/projetos/eva', 'state': 'complete',
          'summary': 'Causa: teste. Mudou: nada. Evidência: leitura. Pendência: nenhuma.', 'next_step': 'nenhum'}


def result(**changes):
    return {'operation_state': 'completed', 'turn_id': TURN, 'started_at': 1797990000, 'completed_at': 1797990060,
            'answer': ANSWER, 'answer_withheld': False, **changes}


class Base(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'tasks.sqlite'
        self.db = Store(self.path)
        self.addCleanup(self.db.close)
        self.keep = s.invoke, s.blocks, s.policy
        self.addCleanup(lambda: (setattr(s, 'invoke', self.keep[0]), setattr(s, 'blocks', self.keep[1]), setattr(s, 'policy', self.keep[2])))
        s.invoke = lambda q, *_: self.fail('no call to Codex expected')

    def task(self, op=TASK, state='created', reconciled=1):
        at = time.time() - 500
        self.db.db.execute('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?)', (op, 'eva-workspace-' + op[:8], 'c' * 64, op + '-t', state, at, at, reconciled))

    def send(self, op=OP, state='completed', value=None, reconciled=0, age=300, turn=TURN):
        at = time.time() - age
        self.db.db.execute('INSERT INTO sends VALUES(?,?,?,?,?,?,?,?,?)', (op, TASK, 'c' * 64, state, turn, at, at, json.dumps(value) if value else None, reconciled))

    def ask(self, action='status', **arguments):
        arguments = arguments or {'kind': 'turn', 'operation_id': OP}
        return s.dispatch(self.db, {'name': 'codex_task_' + action, 'arguments': {'host': 'raspberry', **arguments}})


class Reply(Base):
    def test_text_bound_to_operation_and_turn_before_and_after_reconciling(self):
        self.task(); self.send(state='accepted')
        s.invoke = lambda q, *_: result()
        before = self.ask()
        reply = before['reply']
        self.assertEqual((before['state'], reply['state'], reply['task_state'], reply['summary']), ('completed', 'available', 'complete', ANSWER['summary']))
        self.assertEqual((reply['operation_id'], reply['turn_id'], reply['finished_at']), (OP, TURN, '2026-12-23T01:41:00+00:00'))
        self.assertEqual(reply['result_hash'], fingerprint(result()))
        self.assertIs(reply['functional_recovery_proven'], False)
        s.invoke = lambda q, *_: self.fail('a recorded ending is not asked again')
        self.assertTrue(self.ask('reconcile', operation_id=OP, result_hash=reply['result_hash'])['reconciled'])
        self.assertEqual(self.ask()['reply'], reply)

    def test_text_survives_the_archive(self):
        self.task(); self.send(value=result(), age=3 * 86400)
        first = self.ask()['reply']
        self.ask('reconcile', operation_id=OP, result_hash=first['result_hash'])
        self.db.db.execute('UPDATE sends SET updated=created')
        self.db.archive_terminal_history()
        self.assertEqual(self.db.db.execute('SELECT result FROM sends').fetchone()[0], '{"history_archive":true}')
        self.assertEqual(self.ask()['reply'], first)

    def test_missing_withheld_or_foreign_text_is_never_shown(self):
        self.task()
        other = {**ANSWER, 'operation_id': 'f' * 32}
        for n, (state, value, expected) in enumerate((
                ('completed', {'operation_state': 'completed', 'turn_id': TURN, 'answer_withheld': True}, ('withheld', 'format_or_privacy_filter')),
                ('completed', result(answer=other), ('withheld', 'reply_not_bound_to_operation')),
                ('completed', result(turn_id='x'), ('withheld', 'reply_not_bound_to_operation')),
                ('failed', {'operation_state': 'failed', 'turn_id': TURN}, ('none', 'turn_ended_without_final_reply')),
                ('not_dispatched', {'operation_state': 'not_dispatched', 'reason': 'thread_busy'}, ('none', 'thread_busy')))):
            op = '%032x' % n
            if isinstance(value.get('answer'), dict) and expected[1].startswith('reply') and value['turn_id'] == 'x':
                value = {**value, 'answer': {**ANSWER, 'operation_id': op}}
            self.send(op, state, value)
            reply = self.ask(kind='turn', operation_id=op)['reply']
            self.assertEqual((reply['state'], reply['reason']), expected)
            self.assertNotIn('summary', reply)

    def test_running_or_uncertain_turn_has_no_reply(self):
        self.task(); self.send(state='send_unknown', turn=None)
        answer = self.ask()
        self.assertNotIn('reply', answer)
        self.assertTrue(answer['reconciliation_required'])


class Admission(Base):
    def setUp(self):
        super().setUp()
        s.blocks = lambda count=0, latest=None: ['rate_limited'] if latest and time.time() - latest < s.SPACING else []

    def read(self):
        before = self.path.read_bytes()
        value = s.admission(self.path)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertIs(value['grants_permission'], False)
        return value

    def test_open_when_nothing_is_pending(self):
        self.task(); self.send(value=result(), reconciled=1)
        value = self.read()
        self.assertEqual((value['create'], value['send']['open'], value['pending_operation_ids'], value['next_send_at']),
                         ({'open': True, 'blocked_by': []}, True, [], None))
        self.assertEqual(value['sends_last_24h'], 1)

    def test_every_block_agrees_with_the_real_refusal(self):
        create = {'operation_id': 'd' * 32, 'task_key': 'eva-workspace-nova', 'objective': 'o', 'acceptance': 'a'}
        for prepare, code in ((lambda: self.task(reconciled=0), 'created_task_reserved'),
                              (lambda: self.task(state='create_unknown', reconciled=0), 'prior_task_requires_reconciliation'),
                              (lambda: (self.task(), self.send(value=result())), 'result_requires_central_reconciliation')):
            self.db.db.execute('DELETE FROM tasks'); self.db.db.execute('DELETE FROM sends')
            prepare()
            self.assertIn(code, self.read()['create']['blocked_by'])
            self.assertIn(code, s.BEFORE_INTENT)
            with self.assertRaisesRegex(ValueError, code):
                self.db.create(create, s.invoke, lambda: None)

    def test_a_new_task_waits_for_its_own_instruction(self):
        self.task(reconciled=0)
        value = self.read()
        self.assertEqual((value['send']['open'], value['send']['only_for_task_id'], value['pending_operation_ids']), (True, TASK, [TASK]))

    def test_spacing_says_when(self):
        self.task(); self.send(value=result(), reconciled=1, age=10)
        value = self.read()
        self.assertEqual(value['send']['blocked_by'], ['rate_limited'])
        self.assertTrue(value['create']['open'])
        self.assertIsNotNone(value['next_send_at'])


class Gates(unittest.TestCase):
    def test_first_block_is_still_the_refusal(self):
        keep = s.blocks
        try:
            s.blocks = lambda *_: ['access_closed', 'resources_busy']
            with self.assertRaisesRegex(ValueError, '^access_closed$'):
                s.admit()
            s.blocks = lambda *_: []
            s.admit()
        finally:
            s.blocks = keep


if __name__ == '__main__':
    unittest.main()
