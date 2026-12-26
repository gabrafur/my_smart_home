"""Synthetic suite for the read-only incident chain broker (stores in the real schema)."""
import json
import os
import sqlite3
import tempfile
import unittest
import zlib

import broker as B

NOW = 1_800_000_000.0
OBJ_A, OBJ_B, OBJ_C = 'a' * 64, 'b' * 64, 'c' * 64
REV_A1 = '1' * 32 + 'f' * 32
OP_A, OP_B, OP_C = 'f' * 32, '2' * 32, '3' * 32


def make_stores(folder, events, tasks, sends, audit):
    ev_path, jb_path = os.path.join(folder, 'events.sqlite3'), os.path.join(folder, 'jobs.sqlite3')
    ev = sqlite3.connect(ev_path)
    ev.execute('CREATE TABLE events(id TEXT PRIMARY KEY, topic TEXT, body TEXT, created REAL)')
    ev.execute('CREATE TABLE event_archive(id TEXT PRIMARY KEY, topic TEXT, body TEXT, created REAL, retired_at REAL, reason TEXT)')
    for n, (table, topic, data, at) in enumerate(events):
        body = json.dumps({'cursor': n, 'eventId': 'e%d' % n, 'name': 'smart_home.observation', 'timestamp': B.iso(at), 'data': data})
        if table == 'events':
            ev.execute('INSERT INTO events VALUES (?,?,?,?)', ('e%d' % n, topic, body, at))
        else:
            ev.execute('INSERT INTO event_archive VALUES (?,?,?,?,?,?)', ('e%d' % n, topic, body, at, at + 1, 'covered_by_summary'))
    ev.commit()
    jb = sqlite3.connect(jb_path)
    jb.execute('CREATE TABLE tasks(id TEXT PRIMARY KEY, task_key TEXT UNIQUE NOT NULL, spec_hash TEXT NOT NULL, thread TEXT UNIQUE,'
               ' state TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL, reconciled REAL)')
    jb.execute('CREATE TABLE sends(id TEXT PRIMARY KEY, task TEXT NOT NULL, input_hash TEXT NOT NULL, state TEXT NOT NULL, turn TEXT,'
               ' created REAL NOT NULL, updated REAL NOT NULL, result TEXT, reconciled REAL)')
    jb.execute('CREATE TABLE audit(seq INTEGER PRIMARY KEY, id TEXT NOT NULL, state TEXT NOT NULL, at REAL NOT NULL)')
    for tid, key, at in tasks:
        jb.execute('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?)', (tid, key, 'h', tid + '-thread', 'ready', at, at, None))
    for sid, tid, at, result in sends:
        jb.execute('INSERT INTO sends VALUES (?,?,?,?,?,?,?,?,?)', (sid, tid, 'h', 'completed', 't', at, at + 60, json.dumps(result), None))
    for sid, state, at in audit:
        jb.execute('INSERT INTO audit(id, state, at) VALUES (?,?,?)', (sid, state, at))
    jb.commit()
    return ev_path, jb_path


def answer(state, summary, next_step='nada'):
    return {'operation_state': 'completed', 'completed_at': NOW - 3000, 'answer_withheld': False,
            'answer': {'operation_id': 'x', 'project': '/mnt/data/docker', 'state': state, 'summary': summary, 'next_step': next_step}}


class ChainTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        events = [
            ('event_archive', 'ha_notification', {'object_id': OBJ_A, 'revision': REV_A1, 'phase': 'added'}, NOW - 4000),
            ('events', 'task_terminal', {'operation_id': OP_A, 'object_id': 'd' * 64, 'terminal_state': 'completed'}, NOW - 2990),
            ('events', 'ha_notification', {'object_id': OBJ_A, 'revision': 'e' * 64, 'phase': 'removed'}, NOW - 2000),
            ('events', 'ha_notification', {'object_id': OBJ_B, 'revision': '9' * 64, 'phase': 'added'}, NOW - 3500),
            ('events', 'ha_notification', {'object_id': OBJ_C, 'revision': '8' * 64, 'phase': 'added'}, NOW - 1000),
        ]
        tasks = [('t1', 'eva-workspace-' + OBJ_A[:32], NOW - 3900), ('t2', 'eva-workspace-' + OBJ_B[:32], NOW - 3400)]
        sends = [(OP_A, 't1', NOW - 3800, answer('complete', 'Causa: disco cheio no backup; Mudou: limpeza de staging antigo. '
                                                             'Evidência: espaço livre 30%. Pendência: nenhuma')),
                 (OP_B, 't2', NOW - 3300, {'operation_state': 'inProgress', 'answer_withheld': True})]
        audit = [(OP_A, 'incident_binding_v1:%s:%s' % (OBJ_A, REV_A1), NOW - 3800)]
        self.ev, self.jb = make_stores(self.tmp.name, events, tasks, sends, audit)

    def read(self, **args):
        return B.handle({'name': B.TOOL, 'arguments': dict(host='raspberry', **args)}, self.ev, (self.jb,), clock=lambda: NOW)

    def chains(self, **args):
        return {c['incident_id']: c for c in self.read(**args)['chains']}

    def test_authenticated_chain_with_labelled_report_and_resolution(self):
        a = self.chains()[OBJ_A]
        send = a['sends'][0]
        self.assertEqual((send['operation_id'], send['link_basis'], send['terminal_state']), (OP_A, 'authenticated_incident_binding', 'completed'))
        rep = send['answer']['report']
        self.assertEqual(rep['format'], 'labelled')
        self.assertEqual((rep['cause'], rep['changed'], rep['evidence'], rep['pending']),
                         ('disco cheio no backup', 'limpeza de staging antigo', 'espaço livre 30%', 'nenhuma'))
        self.assertEqual(a['verification']['state'], 'resolved_after_completion')
        self.assertEqual([p['phase'] for p in a['event']['phases']], ['added', 'removed'])  # archive + live rows

    def test_recipe_link_without_completion_and_open_incident(self):
        b = self.chains()[OBJ_B]
        self.assertEqual(b['sends'][0]['link_basis'], 'identity_recipe_task_only')
        self.assertTrue(b['sends'][0]['answer_withheld'])
        self.assertIsNone(b['sends'][0]['answer'])
        self.assertEqual(b['verification']['state'], 'no_completion_yet')

    def test_notification_without_task_is_counted_not_invented(self):
        r = self.read()
        self.assertNotIn(OBJ_C, {c['incident_id'] for c in r['chains']})
        self.assertEqual((r['total'], r['unlinked_notifications']), (2, 1))

    def test_filters_paging_and_window(self):
        self.assertEqual(list(self.chains(operation_id=OP_A)), [OBJ_A])
        self.assertEqual(list(self.chains(incident_id=OBJ_B)), [OBJ_B])
        page = self.read(page_size=1)
        self.assertEqual((len(page['chains']), page['next_offset']), (1, 1))
        self.assertEqual(self.read(window_hours=24)['window_hours'], 24)

    def test_free_text_and_still_open(self):
        rep = B.report('Investiguei e não achei a causa ainda.')
        self.assertEqual((rep['format'], rep['cause']), ('free_text', None))
        phases = [(NOW - 100, 'added', 'r')]
        self.assertEqual(B.verify(phases, [{'completed_at': B.iso(NOW - 50)}])['state'], 'still_open')
        self.assertEqual(B.verify([(NOW - 100, 'removed', 'r')], [{'completed_at': B.iso(NOW - 50)}])['state'],
                         'resolved_before_completion')

    def test_incident_asked_by_id_without_task_or_outside_the_window(self):
        r = self.read(incident_id=OBJ_C)
        self.assertEqual((r['total'], r['lookup']['result']), (1, 'found_without_task'))
        chain = r['chains'][0]
        self.assertEqual((chain['event']['last_phase'], chain['sends'], chain['verification']['state']), ('added', [], 'no_task_linked'))
        r = self.read(incident_id='7' * 64)
        self.assertEqual((r['total'], r['lookup']['result'], r['lookup']['next_step']), (0, 'not_in_window', 'repeat_with_window_hours_168'))
        self.assertIsNone(self.read(incident_id='7' * 64, window_hours=168)['lookup']['next_step'])
        r = self.read(incident_id=OBJ_A)
        self.assertEqual((r['lookup']['result'], r['unlinked_notifications']), ('found_with_task', 1))

    def test_current_registry_and_its_archive_are_read_too(self):
        folder = os.path.join(self.tmp.name, 'current')
        os.mkdir(folder)
        _, current = make_stores(folder, [], [('t3', 'eva-workspace-' + OBJ_C[:32], NOW - 900)], [(OP_C, 't3', NOW - 900, {'history_archive': True})], [])
        row = {'id': OP_C, 'row': {'result': json.dumps(answer('complete', 'Causa: teste'))},
               'incident_binding': {'object_id': OBJ_C, 'revision': '8' * 64}}
        db = sqlite3.connect(current)
        db.execute('CREATE TABLE history_refs(kind TEXT, id TEXT, version TEXT)')
        db.execute("INSERT INTO history_refs VALUES ('sends', ?, 'v')", (OP_C,))
        db.commit()
        db = sqlite3.connect(os.path.join(folder, 'task-history.sqlite3'))
        db.execute('CREATE TABLE snapshots(kind TEXT, id TEXT, version TEXT, body BLOB)')
        db.execute("INSERT INTO snapshots VALUES ('sends', ?, 'v', ?)", (OP_C, zlib.compress(json.dumps(row).encode())))
        db.commit()
        r = B.handle({'name': B.TOOL, 'arguments': {'host': 'raspberry'}}, self.ev, (self.jb, current), clock=lambda: NOW)
        chains = {c['incident_id']: c for c in r['chains']}
        self.assertEqual(set(chains), {OBJ_A, OBJ_B, OBJ_C})
        send = chains[OBJ_C]['sends'][0]
        self.assertEqual((send['link_basis'], send['answer']['report']['cause']), ('authenticated_incident_binding', 'teste'))

    def test_bad_arguments_and_missing_store(self):
        for args in ({'incident_id': 'x'}, {'operation_id': 'G' * 32}, {'window_hours': 5}, {'page_size': 21}, {'raw': True}):
            self.assertEqual(self.read(**args)['state'], 'refused', args)
        r = B.handle({'name': B.TOOL, 'arguments': {'host': 'raspberry'}}, '/nonexistent/e.sqlite3', (self.jb,), clock=lambda: NOW)
        self.assertEqual((r['state'], r['collection_error']), ('unknown', 'store_unavailable'))

    def test_stores_are_never_written(self):
        before = [os.path.getmtime(p) for p in (self.ev, self.jb)]
        self.read()
        self.assertEqual(before, [os.path.getmtime(p) for p in (self.ev, self.jb)])
        with self.assertRaises(sqlite3.OperationalError):
            B.connect(self.ev).execute('DELETE FROM events')


if __name__ == '__main__':
    unittest.main()
