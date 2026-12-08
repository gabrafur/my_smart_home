"""Synthetic binding fixtures for separate admission scopes; no live policy."""
import json
import unittest
from test_expired_observation import task_list, test_listing

class SeparateScopeTests(unittest.TestCase):
    def setUp(self):
        self.f=test_listing.ListingTests(); self.f.setUp()
        self.f.store.db.execute('UPDATE tasks SET task_key=? WHERE id=?',('eva-admin-example',test_listing.TASK_A))
        self.f.store.db.execute('UPDATE tasks SET state=? WHERE id=?',('created',test_listing.TASK_B))

    def tearDown(self):self.f.tearDown()

    def collect(self, **kwargs):
        return task_list.collect({'host':'raspberry','page_size':16,'cursor':None},self.f.tasks,self.f.invoke,test_listing.NOW,**kwargs)

    def test_administrative_closure_preserves_workspace_scope(self):
        page=self.collect(administrative_closed=True,legacy_send_closed=False)
        rows={r['thread_id']:r for r in page['threads']}
        self.assertTrue(page['administrative_admission_closed']);self.assertFalse(page['workspace_admission_closed'])
        self.assertEqual(rows[test_listing.A]['send_scope'],'administrative');self.assertEqual(rows[test_listing.A]['adapter_send_admission'],'closed')
        self.assertEqual(rows[test_listing.B]['send_scope'],'workspace');self.assertEqual(rows[test_listing.B]['adapter_send_admission'],'fresh_preflight_required')

    def test_legacy_closed_does_not_close_workspace_or_admin(self):
        page=self.collect(administrative_closed=False,legacy_send_closed=True)
        rows={r['thread_id']:r for r in page['threads']}
        self.assertTrue(page['legacy_reference_send_closed']);self.assertFalse(page['administrative_admission_closed'])
        self.assertTrue(all(r['adapter_send_admission']=='closed' for r in rows.values() if r['send_scope']=='legacy_reference'))
        self.assertEqual(rows[test_listing.A]['adapter_send_admission'],'fresh_preflight_required')

    def test_registered_resume_is_conditional_on_binding_metadata_and_admission(self):
        thread = test_listing.B
        def observe(state='notLoaded', **changes):
            def invoke(q):
                rows = self.f.invoke(q)['rows']
                for row in rows:
                    if row['thread_id'] == thread:
                        row.update(status=state, project_matches=True, model_provider='openai', **changes)
                return {'rows': rows}
            page = task_list.collect({'host':'raspberry','page_size':16,'cursor':None},
                                     self.f.tasks, invoke, test_listing.NOW)
            return next(row for row in page['threads'] if row['thread_id'] == thread)
        self.assertEqual(observe()['resume_reason'], 'project_binding_unconfirmed')
        self.f.store.db.execute('INSERT INTO creation_results VALUES(?,?)', ('binding:'+test_listing.TASK_B,
            json.dumps({'binding':'eva_project_v1', 'project_id':'fixture', 'project_name':'Raspberry — Eva',
                        'project_root':'/mnt/data/docker', 'verified':1, 'verified_at':test_listing.NOW})))
        row = observe()
        self.assertFalse(row['can_accept_input'])
        self.assertEqual(row['resume_tool'], 'codex_task_send')
        self.assertEqual(row['resume_reason'], 'fresh_preflight_required')
        self.assertEqual(observe('active')['resume_reason'], 'thread_busy')
        missing = observe(collection_error='thread_not_loaded_metadata_unavailable')
        self.assertIsNone(missing['resume_tool'])
        self.assertEqual(missing['resume_reason'], 'registered_thread_metadata_unconfirmed')
        denied = next(r for r in self.collect(admission_closed=True)['threads'] if r['thread_id'] == thread)
        self.assertIsNone(denied['resume_tool'])
        self.assertEqual(denied['resume_reason'], 'task_admission_closed')
        self.f.store.db.execute('UPDATE sends SET task=?, state=?, reconciled=0 WHERE id=?',
                                (test_listing.TASK_B,'send_unknown',test_listing.SEND))
        uncertain = observe()
        self.assertIsNone(uncertain['resume_tool'])
        self.assertEqual(uncertain['resume_reason'], 'observe_same_operation_id')

if __name__=='__main__':unittest.main()
