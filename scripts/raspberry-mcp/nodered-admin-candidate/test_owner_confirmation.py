"""Isolated approval tests. No network, tokens, admin service or actual device."""
import asyncio
import copy
import io
import os
from pathlib import Path
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import coordination as c
import engine
import owner_mobile as mobile


class OwnerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.owner = 'a' * 32
        self.now = time.time()
        self.pins = {'ha':mobile.hashlib.sha256(self.owner.encode()).hexdigest(), 'terminal':'b'*64}
        self.enterContext(patch.object(c, 'sealed_json', return_value=self.pins))
        self.r = dict(operation_id='1' * 32, level='medium', summary={'pt-BR':'Avisos', 'en':'Alerts'},
                      issued_at=self.now - 1, expires_at=self.now + 120, binding_sha256='a' * 64)

    def mobile(self, answers):
        sent = []
        self.notices = []
        async def send(msg):
            self.notices.append(msg['data'])
            sent.append(msg['data']['actions'])
        async def receive():
            index, identity = answers.pop(0)
            return {'event_type':mobile.EVENT, 'origin':'REMOTE', 'context':{'user_id':identity},
                    'data':{'action':sent[index // 2][index % 2]['action']}}
        result = asyncio.run(mobile.decide(self.r, self.owner, 'pt-BR', send, receive))
        return result, sent

    def test_mobile_identity_and_refusal(self):
        result, sent = self.mobile([(0,'other'), (1,self.owner)])
        self.assertEqual(result, 'declined')
        self.assertTrue(all(x['authenticationRequired'] for x in sent[0]))
        self.assertEqual(self.mobile([(0,self.owner)])[0], 'approved')

    def test_high_requires_new_challenge(self):
        self.r['level'] = 'high'
        result, sent = self.mobile([(0,self.owner),(0,self.owner),(3,self.owner)])
        self.assertEqual(result, 'declined')
        self.assertNotEqual(sent[0][0]['action'], sent[1][0]['action'])
        # The same tag would replace the notice being dismissed.
        self.assertNotEqual(self.notices[0]['tag'], self.notices[1]['tag'])
        self.assertTrue(all(n['push'] == {'interruption-level': 'time-sensitive'} for n in self.notices))
        self.assertEqual(self.mobile([(0,self.owner),(2,self.owner)])[0], 'approved')
        self.assertIsNone(mobile.terminal_vote(self.r, lambda _: 'sim'))
        self.assertEqual(mobile.terminal_vote(self.r, lambda s: s.split()[-1] if 'digitando' in s else 'sim'), 'approved')

    def test_new_high_uses_one_authenticated_action_in_both_languages(self):
        self.r.update(level='high', confirmation='single_v1')
        for language, label in (('pt-BR', 'Confirmar efeito'), ('en', 'Confirm effect')):
            with self.subTest(language=language):
                sent = []
                events = []
                async def send(msg):
                    sent.append(msg)
                async def receive():
                    action = sent[0]['data']['actions'][0]['action']
                    return {'event_type': mobile.EVENT, 'origin': 'REMOTE',
                            'context': {'user_id': self.owner}, 'data': {'action': action}}
                result = asyncio.run(mobile.decide(self.r, self.owner, language, send, receive, events=events))
                self.assertEqual((result, len(sent), len(events)), ('approved', 1, 1))
                button = sent[0]['data']['actions'][0]
                self.assertEqual(button['title'], label)
                self.assertTrue(button['authenticationRequired'] and button['destructive'])
        self.assertEqual(self.mobile([(1, self.owner)])[0], 'declined')
        self.assertEqual(mobile.terminal_vote(self.r, lambda _: 'sim'), 'approved')

    def test_single_receipt_is_exact_and_separate_from_legacy_high(self):
        self.r.update(level='high', confirmation='single_v1')
        event = 'c' * 64
        with patch.object(mobile, 'STATE', self.folder), patch.object(c, 'OWNER_STATE', self.folder):
            mobile.record_decision(self.r, 'approved', 'ha', self.owner.encode(), [event])
            self.assertEqual(c.read_owner_decision(self.r, os.getuid(), self.now + 1), 'approved')
            before_upgrade = {k: v for k, v in self.r.items() if k != 'confirmation'}
            for other in (before_upgrade, dict(self.r, confirmation='unknown'), dict(self.r, level='medium')):
                with self.assertRaisesRegex(ValueError, 'owner_response_invalid'):
                    c.read_owner_decision(other, os.getuid(), self.now + 1)
            with self.assertRaisesRegex(ValueError, 'owner_response_invalid'):
                c.read_owner_decision(self.r, os.getuid(), self.r['expires_at'])
            path = self.folder / (self.r['operation_id'] + '.json')
            path.write_bytes(mobile.json.dumps(
                mobile.decision_record(self.r, 'approved', 'ha', self.owner.encode(), [event, 'd' * 64])
            ).encode())
            with self.assertRaisesRegex(ValueError, 'owner_response_invalid'):
                c.read_owner_decision(self.r, os.getuid(), self.now + 1)

    def test_first_notice_still_declines_but_never_confirms(self):
        self.r['level'] = 'high'
        result, _ = self.mobile([(0,self.owner),(1,self.owner)])
        self.assertEqual(result, 'declined')
        result, sent = self.mobile([(0,self.owner),(0,self.owner),(1,self.owner)])
        self.assertEqual((result, len(sent)), ('declined', 2))

    def test_unanswered_notice_comes_back_with_the_same_buttons(self):
        self.r['level'] = 'high'
        sent, waits = [], []
        async def send(msg):
            sent.append(msg['data'])
            if len(sent) == 2:
                raise ValueError('refused reminder')
        async def receive():
            steps = [n for n in sent if n['tag'] == sent[-1]['tag']]
            if len(steps) < 3:  # Two notices lost to a quick tap.
                waits.append(1)
                await asyncio.sleep(60)
            return {'event_type':mobile.EVENT, 'origin':'REMOTE', 'context':{'user_id':self.owner},
                    'data':{'action':steps[0]['actions'][0]['action']}}
        with patch.object(mobile, 'REMIND', 0.01):
            self.assertEqual(asyncio.run(mobile.decide(self.r, self.owner, 'pt-BR', send, receive)), 'approved')
        self.assertEqual(len(waits), 4)
        for step in (sent[:3], sent[3:]):
            self.assertEqual({(n['tag'], n['actions'][0]['action']) for n in step},
                             {(step[0]['tag'], step[0]['actions'][0]['action'])})
        self.assertNotEqual(sent[0]['tag'], sent[3]['tag'])

    def serve_mobile(self):
        credentials = self.folder / 'mobile'
        credentials.write_text('{}')
        with (
            patch.object(mobile, 'STATE', self.folder),
            patch.dict(os.environ, CREDENTIALS_DIRECTORY=str(self.folder)),
            patch.object(mobile.os, 'geteuid', return_value=1234),
            patch.object(mobile.os, 'umask'),
            patch.object(mobile.time, 'time', return_value=self.now),
            patch.object(mobile, 'socket', MagicMock()) as transport,
        ):
            peer = transport.socket.return_value.__enter__.return_value
            peer.getsockopt.return_value = mobile.struct.pack('3i', 1, 0, 0)
            peer.makefile.return_value = io.BytesIO(mobile.json.dumps(self.r).encode() + b'\n')
            mobile.serve()

    def test_unanswered_request_exits_cleanly_with_claim_and_no_decision(self):
        async def no_answer(request, credentials, events):
            await asyncio.Future()

        self.r['expires_at'] = self.now + 0.01
        with patch.object(mobile, 'exchange', side_effect=no_answer) as exchange:
            self.serve_mobile()
        exchange.assert_awaited_once()
        self.assertTrue((self.folder / (self.r['operation_id'] + '.claim')).exists())
        self.assertFalse((self.folder / (self.r['operation_id'] + '.json')).exists())

    def test_expired_arrival_exits_without_claim_or_transport(self):
        self.r['expires_at'] = self.now
        with patch.object(mobile, 'exchange') as exchange:
            self.serve_mobile()
            self.r['binding_sha256'] = ''
            with self.assertRaisesRegex(ValueError, 'unconfirmed_mobile_review'):
                self.serve_mobile()
        exchange.assert_not_awaited()
        self.assertFalse(list(self.folder.glob(self.r['operation_id'] + '.*')))

    def test_transport_timeout_is_not_owner_deadline(self):
        with patch.object(mobile, 'exchange', side_effect=TimeoutError('transport_timeout')):
            with self.assertRaisesRegex(TimeoutError, 'transport_timeout'):
                asyncio.run(mobile.exchange_until_expiry(self.r, {}, []))

    def test_transport_cleanup_timeout_survives_owner_deadline(self):
        async def cleanup_fails(request, credentials, events):
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                raise TimeoutError('transport_cleanup_timeout') from None

        self.r['expires_at'] = self.now + 0.01
        with (
            patch.object(mobile.time, 'time', return_value=self.now),
            patch.object(mobile, 'exchange', side_effect=cleanup_fails),
        ):
            with self.assertRaisesRegex(TimeoutError, 'transport_cleanup_timeout'):
                asyncio.run(mobile.exchange_until_expiry(self.r, {}, []))

    def test_transport_cannot_return_a_vote_after_deadline_cancellation(self):
        async def late_response(request, credentials, events):
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                return 'approved'

        self.r['expires_at'] = self.now + 0.01
        with (
            patch.object(mobile.time, 'time', return_value=self.now),
            patch.object(mobile, 'exchange', side_effect=late_response),
        ):
            self.assertIsNone(asyncio.run(mobile.exchange_until_expiry(self.r, {}, [])))

    def test_expired_request_cannot_record_vote(self):
        self.r['expires_at'] = self.now
        with patch.object(mobile, 'STATE', self.folder):
            with self.assertRaises(mobile.RequestExpired):
                mobile.record_decision(self.r, 'approved', 'ha', self.owner.encode(), ['c'*64])
        self.assertFalse((self.folder / (self.r['operation_id'] + '.json')).exists())

    def test_first_response_wins(self):
        with patch.object(mobile, 'STATE', self.folder), patch.object(c, 'OWNER_STATE', self.folder):
            self.assertIsNone(mobile.terminal_vote(self.r, lambda _: ''))
            mobile.record_decision(self.r, mobile.terminal_vote(self.r, lambda _: 'recusar'),
                                   'ha', self.owner.encode(), ['c'*64])
            with self.assertRaises(FileExistsError):
                mobile.record_decision(self.r, 'approved')
            self.assertEqual(c.read_owner_decision(self.r, os.getuid(), time.time()), 'declined')
            with self.assertRaises(ValueError):
                c.read_owner_decision(dict(self.r, level='high'), os.getuid(), time.time())
            with self.assertRaises(ValueError):
                mobile.record_decision(dict(self.r, expires_at=self.now), 'approved')

    def test_installed_receipt_identity_and_steps(self):
        self.r['level'] = 'high'
        with patch.object(mobile, 'STATE', self.folder), patch.object(c, 'OWNER_STATE', self.folder):
            events = []
            vote = mobile.terminal_vote(self.r, lambda s: s.split()[-1] if 'digitando' in s else 'sim', events)
            self.pins['terminal'] = mobile.hashlib.sha256(b'fixture').hexdigest()
            mobile.record_decision(self.r, vote, 'terminal', b'fixture', events)
            path = self.folder / (self.r['operation_id'] + '.json')
            record = mobile.json.loads(path.read_bytes())
            self.assertEqual(c.read_owner_decision(self.r, os.getuid(), time.time()), 'approved')
            for bad in (dict(channel='ha'), dict(identity_sha256='f'*64),
                        dict(steps=1,events=events[:1]), dict(events=[events[0]]*2), dict(steps=True)):
                path.write_text(mobile.json.dumps({**record, **bad}))
                with self.assertRaisesRegex(ValueError, 'owner_response_invalid'):
                    c.read_owner_decision(self.r, os.getuid(), time.time())

    def test_risk_and_graph_binding(self):
        before = [{'type':'function','z':'monitoramento_zigbee_tab','id':'fixture','func':'a'}]
        after = [dict(before[0],func='b')]
        pair = list(map(engine.digest,[before,after]))
        plan = dict(action='apply',before_flows=before,after_flows=after,before_sha256=pair[0],
                    after_sha256=pair[1],deleted_logically=[],hard_delete_enabled=False)
        policy = dict(approved_copy_transitions=[])
        self.assertEqual(c.local_risk(plan,policy),'medium')
        policy['approved_copy_transitions'].append(pair)
        self.assertEqual(c.local_risk(plan,policy),'low')
        self.assertEqual(c.local_risk(dict(plan,action='rollback'),policy),'high')
        after[0]['initialize']='start'
        with self.assertRaises(ValueError):
            c.local_risk(plan,policy)
        plan['after_sha256']=engine.digest(after)
        self.assertEqual(c.local_risk(plan,policy),'high')

    def test_long_plan_cannot_extend_validation_or_personal_review(self):
        obj = object.__new__(c.RootCoordinator)
        obj.locked = True
        obj.clock = lambda: self.now
        obj._unchanged = lambda: None
        obj.root_policy_sha256 = 'e' * 64
        op = self.r['operation_id']
        for policy in (dict(expires_at=self.now + 7200),
                       dict(lease_kind='persistent_revocable', expires_at=None,
                            standing_maintenance_authorized=True)):
            obj.engine_policy = dict(policy, maximum_plan_age_seconds=3600)
            for name in ('validation.json', 'admission.json'):
                proof = dict(operation_id=op, producer='sealed_nodered_admin_validator',
                             root_policy_sha256=obj.root_policy_sha256,
                             observed_at=self.now, expires_at=self.now + 900)
                with patch.object(c, 'sealed_json', return_value=proof):
                    self.assertEqual(obj._proof(op, name, 900), proof)
                    proof['expires_at'] = self.now + 901
                    with self.assertRaisesRegex(ValueError, 'attestation_expired'):
                        obj._proof(op, name, 900)

    def test_approval_requires_both_reviews_and_owner(self):
        obj = object.__new__(c.RootCoordinator)
        obj.locked = True
        obj.revoked = lambda:False
        obj.clock = lambda:self.now
        obj.root_policy_sha256='e'*64
        obj.engine_policy = dict(enabled=True,activation_confirmed=True, maximum_plan_age_seconds=3600,
            owner_confirmation_v1=dict(responder_uid=777,approved_copy_transitions=[]))
        initial = [{'type':'function','id':'fixture','z':'monitoramento_zigbee_tab','func':'a'}]
        plan = engine.build_plan(self.r['operation_id'],dict(rev='original',flows=initial),
            [dict(kind='patch',node_id='fixture',expected_node_sha256=engine.digest(initial[0]),
                  set_fields={'func':'b'},unset_fields=[])],engine.digest(obj.engine_policy),self.now,ttl=3600)
        journal=engine.Journal(self.folder)
        op=plan['operation_id']
        space = SimpleNamespace(f_bavail=engine.MIN_FREE_BYTES // 4096, f_frsize=4096)
        with patch.object(engine.os, 'statvfs', return_value=space):
            journal.register(plan)
        journal.write(op,'validation.json',dict(plan_sha256=engine.digest(plan)))
        profile=dict(model='fixture',effort='high')
        review=dict(expires_at=self.now+300,observed_at=self.now,author_profile=profile,
            reviewer_profiles=dict(flows=profile,controls=profile),notification_only=True,
            effect_review=dict(startup_effects=[],sensitive_effects=[],device_tests=[]),
            owner_summary=self.r['summary'],approval_id='d'*32)
        obj._review=lambda _:review
        obj.validate=lambda _:True
        obj._proof=lambda *_:dict(expires_at=self.now+300)
        with patch.object(c,'JOURNAL',self.folder), patch.object(c,'read_owner_decision',return_value='pending') as read:
            self.assertNotIn('approval_id',obj.owner_gate(op))
            read.return_value='declined'
            self.assertNotIn('approval_id',obj.owner_gate(op))
            read.return_value='approved'
            self.assertEqual(obj.owner_gate(op)['risk_level'],'medium')
            self.assertNotIn('confirmation', read.call_args.args[0])
            review['effect_review']['sensitive_effects']=['fixture']
            self.assertEqual(obj.owner_gate(op)['risk_level'],'high')
            self.assertEqual(read.call_args.args[0]['confirmation'], 'single_v1')
            review['reviewer_profiles']['controls']=dict(profile,effort='low')
            with self.assertRaisesRegex(ValueError,'review_profile'):
                obj.owner_gate(op)

    def test_transport_mode_is_explicit(self):
        credentials = {'owner':self.owner}
        account = {'id':self.owner}
        with self.assertRaises(ValueError):
            mobile.verify_transport(account, credentials)
        credentials['mode'] = 'personal'
        mobile.verify_transport(account, credentials)
        with self.assertRaises(ValueError):
            mobile.verify_transport({'id':'c'*32}, credentials)
        with self.assertRaises(ValueError):
            mobile.verify_transport(account, dict(credentials, mode='unknown'))

    def test_signed_terminal(self):
        import base64
        import subprocess
        key = self.folder / 'synthetic'
        subprocess.run(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-f',str(key)], check=True)
        allowed = b'owner ' + key.with_suffix('.pub').read_bytes()
        def respond(prompt):
            body = base64.b64decode(prompt.splitlines()[1])
            signature = subprocess.run(['/usr/bin/ssh-keygen','-Y','sign','-f',str(key),
                '-n','raspberry-nodered-owner-v1'], input=body, capture_output=True, check=True)
            return base64.b64encode(signature.stdout).decode()
        saved = []
        def sign_once(prompt):
            saved.append(respond(prompt))
            return saved[-1]
        self.assertTrue(mobile.signed_vote(self.r, 'approved', sign_once, allowed))
        for decision in ('approved','declined'):
            with self.assertRaises(ValueError):
                mobile.signed_vote(self.r, decision, lambda _:saved[0], allowed)
        self.assertFalse(mobile.signed_vote(self.r, 'approved', lambda _: '', allowed))
        self.r.update(level='high', confirmation='single_v1')
        events = []
        self.assertEqual(mobile.terminal_vote(self.r, lambda _: 'sim', events), 'approved')
        self.assertEqual(len(events), 1)
        self.assertTrue(mobile.signed_vote(self.r, 'approved', respond, allowed))
        with self.assertRaises(ValueError):
            mobile.signed_vote(self.r, 'approved', lambda _: saved[0], allowed)
