"""Portable contract tests plus opt-in integration with the staged host broker."""
import datetime as dt
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import struct
import tempfile
import unittest
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import Mock, patch

import icloud_candidate as c

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent/'icloud-waiting-repair-candidate'


class Review(unittest.TestCase):
    def test_identity(self):
        binding, _ = c.identity(PACKAGE)
        self.assertEqual(c.revision(binding), c.CANDIDATE_REVISION)
        self.assertEqual(binding['source_commit'], c.SOURCE_COMMIT)

    def test_changed_reverse_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)/'package'
            shutil.copytree(PACKAGE, folder)
            (folder/'icloud-reauth-reverse.patch').write_bytes(b'drift')
            with self.assertRaisesRegex(ValueError, 'artifact_changed'):
                c.identity(folder)

    def test_registration_and_seal_are_independent(self):
        binding, bridge = c.identity(PACKAGE)
        contract = {'source_candidate':binding, 'baseline':{'native_bridge.py':bridge['before_sha256']},
                    'candidate':{'files':{'native_bridge.py':bridge['after_sha256']}}}
        self.assertTrue(c.sealed_revision(contract,binding,bridge))
        contract['candidate']['files']['other.py'] = 'different'
        self.assertFalse(c.sealed_revision(contract,binding,bridge))

    def test_preflight(self):
        row = dict(expected_revision=c.CANDIDATE_REVISION,service_identity_matches=True,
                   baseline_matches=True,resource_budget_ready=True,proof_output_available=True,
                   service_state='running',unresolved_operations=0,production_enabled=False)
        self.assertIsNone(c.preflight_failure(row, c.CANDIDATE_REVISION))
        for field,bad in [('unresolved_operations', True), ('baseline_matches', False),
                          ('service_identity_matches', None), ('expected_revision','wrong'),
                          ('proof_output_available',False), ('service_state','unknown')]:
            with self.subTest(field=field):
                self.assertIsNotNone(c.preflight_failure(dict(row, **{field:bad}), c.CANDIDATE_REVISION))


@unittest.skipUnless(os.environ.get('ICLOUD_REVIEW_STAGE'), 'requires a staged operator build')
class BrokerIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        stage = Path(os.environ['ICLOUD_REVIEW_STAGE'])
        sys.path[:0] = [str(stage/'raspberry-mcp'), str(stage/'raspberry-mcp-deploy'),
                        '/usr/local/lib/raspberry-mcp', '/usr/local/lib/raspberry-mcp-deploy']
        import durable_jobs, mcp_deploy_client, review_preview, proof_contract, deploy_daemon
        for module in (durable_jobs,mcp_deploy_client,review_preview,proof_contract,deploy_daemon):
            assert stage in Path(module.__file__).resolve().parents
        cls.jobs=durable_jobs
        cls.client=mcp_deploy_client
        cls.preview=review_preview
        cls.proof=proof_contract
        cls.daemon=deploy_daemon
        cls.stage=stage

    def setUp(self):
        tmp=self.enterContext(tempfile.TemporaryDirectory())
        self.store=self.jobs.Store(tmp)
        self.addCleanup(self.store.close)
        self.enterContext(patch.object(self.client,'release',return_value=({},'a'*64)))

    def submit(self,operation,token, revision=c.CANDIDATE_REVISION):
        return self.store.submit(dict(host='raspberry',operation=operation,expected_revision=revision,
                                      idempotency_key=token*32))['operation_id']

    def run_job(self):
        key,request=self.store.claim()
        self.client.observe(self.store,key,request,dispatch=True)
        return self.store.status(key)

    def test_registration_preview_and_retry(self):
        first=self.submit(self.client.PREVIEW,'1')
        with patch.object(self.client,'rpc', side_effect=AssertionError):
            self.assertEqual(self.run_job()['result']['category'],'candidate_registration_required')
            reg=self.submit(c.REGISTER,'2')
            row=self.run_job()
            self.assertEqual(row['status'],'succeeded')
            self.assertEqual(row['effects'],['job_metadata_only'])
            self.assertEqual(self.submit(c.REGISTER,'2'),reg)
        self.assertEqual(self.store.status(first)['status'],'failed')
        key=self.submit(self.client.PREVIEW,'3')
        with patch.object(self.client,'rpc', return_value={'error':'candidate_preview_pins_missing'}) as rpc:
            row=self.run_job()
            rpc.assert_called_once_with('preview',key,c.CANDIDATE_REVISION)
            self.assertEqual(row['status'],'failed')
            self.assertEqual(row['result']['root_result']['error'],'candidate_preview_pins_missing')
        with self.assertRaisesRegex(ValueError,'deployment_release_changed'):
            self.submit(self.client.DEPLOY,'4')
        with self.assertRaisesRegex(ValueError,'candidate_revision_changed'):
            self.submit(c.REGISTER,'5','b'*64)

    def test_root_preview_reads_only_the_reviewed_baseline(self):
        root=self.stage/'raspberry-mcp-deploy/release'
        engine=SimpleNamespace(lock=nullcontext, pending_count=Mock(return_value=2))
        def read(name,limit):
            return (root/Path(name).name).read_bytes()
        target=Path(self.enterContext(tempfile.TemporaryDirectory()))
        baseline=json.loads((root/'review-baseline.json').read_bytes())
        base=c.identity(PACKAGE)[0]['base_commit']
        for name in baseline:
            path=target/name
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(subprocess.check_output(['git','show',base+':homeassistant/custom_components/icloud/'+name],cwd=HERE))
        self.enterContext(patch.object(self.preview,'TARGET',target))
        with patch.object(self.preview,'public_file',side_effect=read), patch.object(self.preview,'DockerBoundary') as boundary:
            boundary.return_value.inspect.return_value={'state':'running'}
            boundary.return_value.budget.return_value=True
            boundary.return_value.output_available.return_value=False
            row=self.preview.preview(engine)
            engine.pending_count.assert_called_once_with()
            self.assertEqual(row['unresolved_operations'], 2)
            self.assertTrue(row['baseline_matches'])
            self.assertFalse(row['production_enabled'])
            self.assertEqual(c.preflight_failure(row,c.CANDIDATE_REVISION),'proof_output_conflict')
            self.assertEqual([call[0] for call in boundary.return_value.method_calls],
                             ['inspect','budget','output_available'])

    def test_frontend_lists_and_dispatches_registration(self):
        tmp=Path(self.enterContext(tempfile.TemporaryDirectory()))
        for name in ('evidence-server','diagnostics-server','expanded-server','server','core'):
            shutil.copyfile(Path('/var/lib/raspberry-mcp/root/app')/(name+'.mjs'),tmp/(name+'.mjs'))
        shutil.copyfile(self.stage/'app/durable-server.mjs',tmp/'durable-server.mjs')
        script="""
import assert from 'node:assert/strict';
import {route} from './durable-server.mjs';
const base={jsonrpc:'2.0', id:1};
const listed=await route({...base,method:'tools/list'},undefined,()=>{});
const desc=listed.result.tools.find(t=>t.name==='operation_submit');
assert(desc.inputSchema.properties.operation.enum.includes('register_icloud_candidate'));
const args={host:'raspberry',operation:'register_icloud_candidate',idempotency_key:'a'.repeat(32),
            expected_revision:'b'.repeat(64)};
const run=await route({...base,method:'tools/call',params:{name:'operation_submit',arguments:args}},
                      undefined,()=>{},async params=>({received:params.arguments}));
assert.deepEqual(run.result.structuredContent.received,args);
"""
        subprocess.run(['node','--input-type=module','-e',script],cwd=tmp,check=True)

    def test_socket_enforces_preview_only_and_returns_safe_reason(self):
        daemon=self.daemon
        api=Mock()
        api.engine.revision='a'*64
        api.engine.manifest={}
        server=daemon.Server(api)
        def request(action,uid):
            conn=Mock()
            conn.getsockopt.return_value=struct.pack('3i',101,uid,1)
            row=dict(schema_version=1,host='raspberry',action=action,approved_revision=c.CANDIDATE_REVISION,
                     operation_id='9'*32)
            conn.recv.return_value=json.dumps(row).encode()+b'\n'
            server.handle(conn)
            return json.loads(conn.sendall.call_args.args[0])
        with patch.object(self.preview,'preview',side_effect=ValueError('sealed_container_inspection_failed')) as observe:
            uid=daemon.policy.PROMOTER_UID
            self.assertEqual(request('preview',uid),{'error':'sealed_container_inspection_failed'})
            for action in ('deploy','contain','reconcile'):
                self.assertEqual(request(action,uid),{'error':'request_rejected'})
            self.assertEqual(request('preview',uid+1),{'error':'peer_not_authorized'})
            observe.assert_called_once_with(api.engine)
            api.dispatch.assert_not_called()

    def test_v2_activation_proof(self):
        now=dt.datetime.now(dt.timezone.utc)
        stamp=now.isoformat()
        expected=dict(mode='candidate',operation_id='a'*32,release_revision='b'*64,
                      loaded_code_sha256='c'*64,not_before=stamp,proof_schema_version=2)
        proof={k:expected[k] for k in ('operation_id','release_revision','loaded_code_sha256')}
        proof.update(schema_version=2,source='homeassistant.main_process.icloud',observed_at=stamp,
                     published_at=stamp,pid=123,process_start_ticks='19',ha_running=True,
                     phase='entry_waiting_user',manual_auth_guard_loaded=True,coverage=[])
        proc=dict(pid=123,start_ticks='19',is_homeassistant_main=True)
        self.assertTrue(self.proof.verify(proof,expected,proc,now)['verified'])
        for bad in (dict(proof,schema_version=1),dict(proof,native_contract={}),
                    dict(proof,published_at=(now+dt.timedelta(seconds=1)).isoformat()),
                    dict(proof,manual_auth_guard_loaded=False)):
            self.assertFalse(self.proof.verify(bad,expected,proc,now)['verified'])
        self.assertFalse(self.proof.verify(proof,dict(expected,proof_schema_version=1),proc,now)['verified'])
