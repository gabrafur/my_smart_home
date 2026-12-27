"""Isolated tests: temporary folders and a stand-in receiver, no root and no house."""
import base64, contextlib, fcntl, hashlib, io, json, os, re, stat, tarfile, tempfile, time, types, unittest
from pathlib import Path

CODE = Path(__file__).with_name('raspberry-nodered-dossier')
NAMES = {'base.json', 'edits.json', 'first.json', 'first.log', 'first.patch'}
sha = lambda b: hashlib.sha256(b).hexdigest()
raw = lambda value: json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()
digest = lambda value: sha(raw(value))
CHECKS = ('syntax', 'graph', 'layout', 'observability', 'isolated_regression',
          'installed_node_types', 'canonical_sources_reconciled')


def archive(files, kind=tarfile.REGTYPE):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode='w:gz') as t:
        for name, data in files:
            info = tarfile.TarInfo(name)
            info.type, info.size = kind, len(data) if kind == tarfile.REGTYPE else 0
            t.addfile(info, io.BytesIO(data))
    return out.getvalue()


class Dossier(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.d = types.ModuleType('dossier')
        exec(compile(CODE.read_bytes(), str(CODE), 'exec'), vars(self.d))
        self.store, self.state, self.profiles, self.link = (root / n for n in ('store', 'state', 'profiles', 'link'))
        for p in (self.store, self.state / 'operations', self.profiles, self.link):
            p.mkdir(parents=True)
        self.d.FLOWS, self.d.JOURNAL = root / 'flows.json', root / 'journal'
        self.d.FLOWS.write_text('"live"')
        self.blocker, self.broken = None, None
        self.operation, self.challenge = '1' * 32, '2' * 64
        self.root_pin = '3' * 64
        self.policy = {'maximum_plan_age_seconds': 3600}
        self.role_map = b'fixture authorization'
        self.anchor = {'enabled': True, 'digest': sha(self.role_map)}
        self.source = root / 'review.py'
        self.source.write_bytes(b'fixture reviewer')
        self.assertion_state = root / 'owner'
        self.assertion_state.mkdir()
        self.owner_reads = []
        self.held = False
        self.selection_blocked = False
        self.admin_lock_held = False
        r = types.SimpleNamespace(PROFILES=self.profiles, STATE=self.state, POLICY=root / 'policy.json',
                                  SOURCE=self.source, FILES=NAMES, CHECKS=CHECKS,
                                  read=lambda p: Path(p).read_bytes(), load=json.loads, raw=raw, protected=lambda _: None,
                                  digest=digest, binding=self.binding, qualify=self.qualify)
        co = types.SimpleNamespace(execution_blocker=lambda: self.blocker, locks=self.locks,
                                   root_policy_sha256=self.root_pin, engine_policy=self.policy)
        mod = types.SimpleNamespace(RootCoordinator=lambda: co, checked_read=self.sealed, decode=json.loads,
                                    finite_scope_deadline=lambda policy, expiry, now: expiry <= now + 900,
                                    OWNER_STATE=self.assertion_state, owner_profile=lambda _: {'responder_uid': 968},
                                    local_risk=lambda *a, **kw: 'high', owner_identities=lambda: {'ha': '5' * 64},
                                    read_owner_decision=lambda request, uid, now: self.owner_reads.append((request, uid, now)))
        boot = types.SimpleNamespace(load_verified=lambda pin: {'coordination': mod})
        self.c = types.SimpleNamespace(STORE=self.store, LINK=str(self.link), BOOTSTRAP='0' * 64, r=r, sha=sha,
                                       active=lambda: self.root_pin, registry=lambda: dict(
                                           anchor=self.anchor, registry=base64.b64encode(self.role_map).decode()),
                                       checkid=self.checkid, present_or_fail=os.path.lexists,
                                       read=lambda p: json.loads(Path(p).read_bytes()),
                                       module=lambda p, pin: boot, profile=self.profile)
        self.old, self.new = self.pack('old'), self.pack('new')
        self.d.install(self.c, self.old[0], dict(self.old[1]))
        self.d.point(self.c, self.old[0])

    def pack(self, tag, before='live'):
        files = [(n, (tag + n).encode()) for n in sorted(NAMES)]
        manifest = json.dumps({'files': {n: sha(b) for n, b in files}, 'tag': tag, 'before_sha256': digest(before),
                               'author_thread': 'synthetic', 'author_turn': 'fixture'}).encode()
        files.append(('manifest.json', manifest))
        return sha(manifest), files

    def qualify(self, key):
        data = (self.profiles / key / 'manifest.json').read_bytes()
        self.d.need(sha(data) == key, 'altered')
        return json.loads(data), None

    def profile(self, key):
        self.d.need(self.selected() == key, 'unselected')
        self.d.need(self.broken != key, 'author_unconfirmed')

    def selected(self):
        return json.loads((self.store / 'selected.json').read_bytes())['profile']

    def check_selection(self):
        if self.selection_blocked:
            return {'reason': 'dossier_selection_decision_open', 'retry_after': 42,
                    'next_event': 'administrative_applied_declined_or_expired'}
        return None

    def select(self, pack, packed=None):
        return self.d.select(self.c, pack[0], 'Claude Code',
                             archive(pack[1]) if packed is None else packed, self.check_selection)

    def refuse(self, why, pack=None, packed=None):
        with self.assertRaisesRegex(ValueError, why):
            self.select(pack or self.new, packed)
        self.assertEqual(self.selected(), self.old[0])
        self.assertEqual([p.name for p in self.profiles.iterdir() if p.name.startswith('.')], [])
        self.assertEqual([p.name for p in self.store.iterdir() if p.name.startswith('.')], [])

    @contextlib.contextmanager
    def locks(self):
        self.assertFalse(self.held)
        self.held = True
        try:
            yield
        finally:
            self.held = False

    def checkid(self, value, length):
        self.d.need(type(value) is str and len(value) == length and re.fullmatch('[a-f0-9]+', value), 'malformed_id')

    def sealed(self, path, mode, maximum):
        self.assertTrue(self.held)
        info = path.lstat()
        self.d.need(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == mode and info.st_nlink == 1
                    and 0 < info.st_size <= maximum, 'unsealed')
        return path.read_bytes()

    def save(self, path, value):
        path.write_bytes(raw(value))
        path.chmod(0o600)

    def binding(self, plan):
        keys = ('operation_id', 'before_revision', 'before_sha256', 'after_sha256', 'action', 'deploy_type', 'policy_sha256')
        return {**{k: plan[k] for k in keys}, 'plan_sha256': digest(plan), 'risk_sha256': digest(plan['risk'])}

    def round(self, expires, *files, invalid=False, created=None):
        op = self.state / 'operations' / self.operation
        op.mkdir()
        plan = dict(operation_id=self.operation, expires_at=expires, created_at=created or expires - 3600,
                    policy_sha256=digest(self.policy), risk={'fixture': True}, before_revision='fixture',
                    before_sha256='7' * 64, after_sha256='8' * 64, action='apply', deploy_type='nodes')
        self.save(op / 'plan.json', plan)
        for f in files:
            self.save(op / f, {})
        self.inspected = self.store / ('inspected-' + self.challenge)
        self.claim = dict(operation=self.operation, challenge=self.challenge, planHash=digest(plan))
        self.save(self.inspected, {**self.claim, 'key': self.old[0]})
        if invalid:
            self.save(self.store / ('invalidated-' + self.challenge), {})
        return op, plan

    def admit(self, *, expired=True, owner=False):
        now = time.time()
        op, plan = self.round(now + 1400, created=now - 1000)
        issued = now - (920 if expired else 840)
        expiry = issued + 900
        fields = {
            'author_profile': {'model': 'fixture', 'effort': 'high'},
            'reviewer_profiles': {role: {'model': 'fixture', 'effort': 'high'} for role in ('flows', 'controls')},
            'owner_summary': {'pt-BR': 'Efeito', 'en': 'Effect'}, 'notification_only': False,
            'effect_review': {'device_tests': [], 'startup_effects': [], 'sensitive_effects': []},
        }
        evidence = {
            'record': {'challenge': self.challenge, 'assignedAt': int(plan['created_at'] * 1000) - 1},
            'plan': {**self.claim, 'canonical': raw(plan).decode(), 'created': int(plan['created_at'] * 1000),
                     'deadline': int(plan['expires_at'] * 1000)},
            'receipts': [{'body': {'verdict': {'role': role}}, 'signature': 'fixture'} for role in ('flows', 'controls')],
            'reviewFields': fields,
        }
        proof = dict(key=self.old[0], evidence=evidence, proofs={})
        self.save(self.store / ('used-' + self.challenge), self.claim)
        self.save(self.store / ('proof-' + self.operation), proof)
        attests = self.state / 'attestations' / self.operation
        attests.mkdir(parents=True)
        binding = self.binding(plan)
        common = {
            **binding, 'root_policy_sha256': self.root_pin,
            'producer': 'sealed_nodered_admin_validator', 'observed_at': issued, 'expires_at': expiry,
            'reviewed_source_sha256': sha(self.source.read_bytes()), 'qualification_pack_manifest_sha256': self.old[0],
            'base_commit': '9' * 40, 'evidence_sha256': digest(proof), 'pc_challenge': self.challenge,
            'pc_enrollment': self.anchor['digest'], 'pc_authority': digest(self.anchor),
        }
        approval = 'a' * 32
        validation = {**common, **dict.fromkeys(CHECKS, True)}
        admission = dict(**common, **fields, approval_id=approval, policy_activation_confirmed=True,
                         interface_confirmation_preserved=True, reviewed_startup_and_sensitive_effects=True,
                         confirmation_evidence='required_at_client_call_not_preconfirmed')
        self.save(attests / 'review-intent.json', {**common, 'approval_id': approval})
        self.save(attests / 'validation.json', validation)
        self.save(attests / 'admission.json', admission)
        if owner:
            path = self.state / 'owner-requests' / (self.operation + '.json')
            path.parent.mkdir()
            request = dict(operation_id=self.operation, level='high', summary=admission['owner_summary'],
                           issued_at=issued, expires_at=expiry - 90, confirmation='single_v1',
                           binding_sha256=digest([binding, admission, validation, self.root_pin, {'ha': '5' * 64}]))
            self.save(path, dict(uid=968, request=request))
        return op, attests

    def test_select_reselect_and_go_back(self):
        self.assertEqual(self.select(self.new), {'selected': self.new[0], 'previous': self.old[0]})
        self.assertEqual(self.selected(), self.new[0])
        self.assertEqual((self.store / 'selected.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual({p.stat().st_mode & 0o777 for p in (self.profiles / self.new[0]).iterdir()}, {0o600})
        self.select(self.new)
        self.select(self.old, b'')
        self.assertEqual(self.selected(), self.old[0])
        self.assertEqual(len((self.d.JOURNAL / 'selections.jsonl').read_text().splitlines()), 2)

    def test_archive_content(self):
        files = self.new[1]
        self.refuse('archive_content', packed=archive(files[1:]))
        self.refuse('archive_content', packed=archive(files + [files[0]]))
        self.refuse('archive_content', packed=archive(files + [('extra', b'x')]))
        self.refuse('archive_content', packed=archive([('../' + n, b) for n, b in files]))
        self.refuse('archive_content', packed=archive(files, tarfile.SYMTYPE))
        self.refuse('archive_key', packed=archive(self.old[1]))
        with self.assertRaises(tarfile.TarError):
            self.select(self.new, b'not an archive')

    def test_damaged_archive_leaves_nothing_behind(self):
        damaged = [(n, b'bad' if n == 'first.log' else b) for n, b in self.new[1]]
        self.refuse('archive_damaged', packed=archive(damaged))
        self.select(self.new)

    def test_unwritable_log_restores_the_selection(self):
        self.d.JOURNAL.write_text('not a folder')
        with self.assertRaises(OSError):
            self.select(self.new)
        self.assertEqual(self.selected(), self.old[0])

    def test_missing_round_record(self):
        self.save(self.store / ('inspected-' + self.challenge), {'operation': self.operation})
        self.refuse('round_record_missing')

    def test_installed_dossier_is_never_replaced(self):
        self.d.install(self.c, self.new[0], dict(self.new[1]))
        (self.profiles / self.new[0] / 'first.log').write_text('other')
        self.refuse('installed_differs')
        self.assertEqual((self.profiles / self.new[0] / 'first.log').read_text(), 'other')

    def test_dossier_for_another_flow(self):
        self.refuse('dossier_for_another_flow', self.pack('stale', 'other'))

    def test_failed_round_validation_restores_the_selection(self):
        self.broken = self.new[0]
        self.refuse('author_unconfirmed')

    def test_blocked_or_pending(self):
        self.blocker = 'session'
        self.refuse('execution_blocked')
        self.blocker = None
        (self.link / 'pending').write_text('x')
        self.refuse('round_pending')

    def test_open_round(self):
        self.round(time.time() + 600)
        self.refuse('round_open')

    def test_unfinished_deployment(self):
        self.round(time.time() - 600, 'intent.json')
        self.refuse('deployment_unfinished')

    def test_finished_expired_or_closed_round(self):
        self.round(time.time() + 600, 'intent.json', 'receipt.json')
        self.select(self.new)

    def test_expired_round(self):
        self.round(time.time() - 600)
        self.select(self.new)

    def test_closed_round(self):
        self.round(time.time() + 600, invalid=True)
        self.select(self.new)

    def test_expired_sealed_admission_releases_only_the_new_selection_path(self):
        _, attests = self.admit(owner=True)
        paths = [self.inspected, *attests.iterdir(), self.store / ('used-' + self.challenge),
                 self.store / ('proof-' + self.operation)]
        before = {path: path.read_bytes() for path in paths}
        with self.assertRaisesRegex(ValueError, 'round_open'):
            self.d.idle(self.c, [self.inspected])
        self.select(self.new)
        self.assertEqual(before, {path: path.read_bytes() for path in paths})
        self.assertEqual(len(self.owner_reads), 1)
        request, uid, checked_at = self.owner_reads[0]
        self.assertEqual(uid, 968)
        self.assertLess(checked_at, request['expires_at'])

    def admin_check(self):
        from unittest.mock import patch
        with patch.object(self.d, 'receiver', return_value=self.c), \
             patch.object(self.d, 'issuer_lock', return_value=contextlib.nullcontext()):
            self.d.check_administrative_rounds(authenticated_rounds_only=True)

    def test_admin_policy_change_and_rollback_before_plan_deadline(self):
        op, attests = self.admit()
        before = {p: p.read_bytes() for p in (*op.iterdir(), *attests.iterdir())}
        self.admin_check()
        witness = self.store / ('expired-unrequested-' + self.challenge)
        inode = witness.stat().st_ino
        self.assertEqual(stat.S_IMODE(witness.stat().st_mode), 0o600)
        self.policy['new_engine_pin'] = '1' * 64
        self.source.write_bytes(b'next version')
        self.admin_check()
        self.assertEqual(self.selected(), self.old[0])
        self.select(self.new)
        self.assertEqual(inode, witness.stat().st_ino)
        self.assertEqual(before, {p: p.read_bytes() for p in (*op.iterdir(), *attests.iterdir())})
        self.assertGreater(json.loads((op / 'plan.json').read_bytes())['expires_at'], time.time())

    def test_witness_never_overrides_activity_or_drift(self):
        op, attests = self.admit()
        self.admin_check()
        for path, code in ((op / 'intent.json', 'deployment_unfinished'),
                           (self.assertion_state / (self.operation + '.json'), 'owner_confirmation_unconfirmed'),
                           (self.state / 'owner-requests' / (self.operation + '.json'), 'historical_expiry_unconfirmed')):
            path.parent.mkdir(exist_ok=True)
            self.save(path, {})
            self.refuse(code)
            path.unlink()
        self.blocker = 'busy'
        self.refuse('execution_blocked')
        self.blocker = None
        for path in [attests / 'validation.json', attests / 'admission.json',
                     attests / 'review-intent.json', self.store / ('proof-' + self.operation),
                     self.store / ('expired-unrequested-' + self.challenge)]:
            original = path.read_bytes()
            self.save(path, dict(json.loads(original), changed=True))
            self.refuse('historical_expiry_unconfirmed')
            path.write_bytes(original)
        path.chmod(0o660)
        self.refuse('unsealed')

    def test_active_or_owner_requested_admission_gets_no_witness(self):
        self.admit(expired=False)
        with self.assertRaisesRegex(ValueError, 'admission_active'):
            self.admin_check()
        self.assertFalse(list(self.store.glob('expired-unrequested-*')))

    def test_owner_history_still_requires_full_validation(self):
        self.admit(owner=True)
        self.admin_check()
        self.assertFalse(list(self.store.glob('expired-unrequested-*')))
        self.policy['new_engine_pin'] = '1' * 64
        self.refuse('sealed_validation_unconfirmed')

    def test_interrupted_expiry_write_fails_closed_and_retries(self):
        from unittest.mock import patch
        self.admit()
        with patch.object(os, 'replace', side_effect=OSError('interrupted')):
            with self.assertRaisesRegex(ValueError, 'sealed_admission_unconfirmed'):
                self.admin_check()
        self.assertFalse(list(self.store.glob('*expiry-*')))
        self.assertFalse(list(self.store.glob('expired-unrequested-*')))
        self.admin_check()
        self.assertEqual(len(list(self.store.glob('expired-unrequested-*'))), 1)

    def test_live_admission_retains_the_round(self):
        self.admit(expired=False)
        self.refuse('admission_active')

    def test_missing_or_unsealed_evidence_stops_selection(self):
        _, attests = self.admit()
        validation = attests / 'validation.json'
        validation.chmod(0o660)
        self.refuse('unsealed')
        validation.chmod(0o600)
        validation.rename(validation.with_suffix('.old'))
        with self.assertRaisesRegex(ValueError, 'sealed_admission_unconfirmed'):
            self.select(self.new)
        self.assertEqual(self.selected(), self.old[0])

    def test_inexact_review_and_challenge_stop_selection(self):
        _, attests = self.admit()
        for name, changes, failure in (
            ('validation.json', {'risk_sha256': 'b' * 64}, 'sealed_validation_unconfirmed'),
            ('admission.json', {'pc_challenge': 'c' * 64}, 'sealed_admission_unconfirmed'),
            ('admission.json', {'interface_confirmation_preserved': False}, 'sealed_admission_unconfirmed'),
            ('admission.json', {'expires_at': time.time() - 2000}, 'admission_expiry_unconfirmed'),
        ):
            with self.subTest(name=name, changes=changes):
                path = attests / name
                original = path.read_bytes()
                self.save(path, dict(json.loads(original), **changes))
                self.refuse(failure)
                path.write_bytes(original)
        self.save(self.store / ('used-' + self.challenge), dict(self.claim, challenge='d' * 64))
        self.refuse('round_binding_unconfirmed')

    def test_unresolved_effect_or_owner_request_stops_selection(self):
        op, _ = self.admit(owner=True)
        self.save(op / 'intent.json', {})
        self.refuse('deployment_unfinished')
        (op / 'intent.json').unlink()
        (self.link / 'pending').touch()
        self.refuse('round_pending')
        (self.link / 'pending').unlink()
        path = self.state / 'owner-requests' / (self.operation + '.json')
        value = json.loads(path.read_bytes())
        value['request']['expires_at'] = time.time() + 1
        self.save(path, value)
        self.refuse('owner_confirmation_unconfirmed')

    def test_guard_checks_pointer_changes_only(self):
        self.selection_blocked = True
        self.refuse('dossier_selection_decision_open')
        self.assertFalse((self.profiles / self.new[0]).exists())
        self.assertEqual(self.select(self.old, b'')['selected'], self.old[0])

    def test_unbound_ready_reserves_scope_until_its_real_deadline(self):
        now = time.time()
        path = self.store / ('ready-' + self.challenge)
        payload = raw({'record': {'challenge': self.challenge, 'assignedAt': int(now * 1000) - 50}})
        record = {'payload': base64.b64encode(payload).decode(), 'digest': sha(payload)}
        self.save(path, record)
        with self.assertRaisesRegex(ValueError, 'dossier_round_reserved'):
            self.d.check_unbound_rounds(self.c, now)
        self.d.check_unbound_rounds(self.c, now + 300)
        self.assertEqual(json.loads(path.read_bytes()), record)

    def test_interrupted_ready_is_not_treated_as_an_expired_reservation(self):
        path = self.store / ('ready-' + self.challenge)
        self.save(path, {'payload': 'eA==', 'digest': '0' * 64})
        with self.assertRaisesRegex(ValueError, 'round_reservation_unconfirmed'):
            self.d.check_unbound_rounds(self.c, time.time())

    def test_cli_acquires_admin_before_issuer_and_holds_both_through_selection(self):
        issuer = self.store / 'issuer.lock'
        @contextlib.contextmanager
        def exclusive(deadline):
            self.assertLessEqual(deadline, time.time())
            with issuer.open('a') as fd:
                issuer.chmod(0o600)
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.admin_lock_held = True
            try:
                yield
            finally:
                self.admin_lock_held = False

        def checked():
            self.assertTrue(self.admin_lock_held)
            with issuer.open('a') as fd:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return self.check_selection()

        controller = self.store / 'admin_approval.py'
        controller.write_bytes(b'fixture')
        self.d.ADMIN_APPROVAL = controller
        loader = self.c.module
        queue = types.ModuleType('queue_fixture')
        source = CODE.parent.parent / 'admin-approval/deployment_queue.py'
        exec(compile(source.read_bytes(), str(source), 'exec'), vars(queue))
        def deployment_queue(*, issuer_locked):
            self.assertTrue(issuer_locked and self.admin_lock_held)
            return queue.Queue(self.store.parent / 'fixture.sqlite3',
                               {'preferred': [], 'booking_seconds': 120}, lambda job, now: None)
        self.c.module = lambda path, pin: types.SimpleNamespace(exclusive=exclusive, dossier_selection_conflict=checked,
                                                              deployment_queue=deployment_queue) if path == controller else loader(path, pin)
        self.d.receiver = lambda: self.c
        def root_stat(fd):
            actual = os.fstat(fd)
            return types.SimpleNamespace(st_uid=0, st_nlink=actual.st_nlink, st_mode=actual.st_mode)
        self.d.os = types.SimpleNamespace(**{**vars(os), 'geteuid': lambda: 0, 'umask': lambda _: None,
                                             'fstat': root_stat})
        self.d.sys = types.SimpleNamespace(flags=types.SimpleNamespace(isolated=True, optimize=False),
                                           stdin=types.SimpleNamespace(isatty=lambda: False, buffer=io.BytesIO(archive(self.new[1]))))
        self.d.signal = types.SimpleNamespace(**{**vars(self.d.signal), 'pthread_sigmask': lambda *_: None})
        self.assertEqual(self.d.main(['select', self.new[0], 'Codex'])['selected'], self.new[0])
        self.assertFalse(self.admin_lock_held)

    def test_response_keeps_deadline_for_round_without_admission(self):
        deadline = time.time() + 600
        self.round(deadline)
        with self.assertRaisesRegex(ValueError, 'round_open') as blocked:
            self.select(self.new)
        self.assertEqual(self.d.response_error(blocked.exception), {
            'refused': 'round_open', 'operation_id': self.operation, 'retry_after': deadline,
            'next_event': 'round_closed_or_plan_expired',
        })

    def test_response_keeps_recovery_event_without_deadline(self):
        conflict = {'reason': 'dossier_selection_recovery_pending', 'plan_id': 'f' * 32,
                    'state': 'uncertain', 'next_event': 'administrative_status_and_rollback'}
        with self.assertRaisesRegex(ValueError, 'dossier_selection_recovery_pending') as blocked:
            self.d.select(self.c, self.new[0], 'Codex', archive(self.new[1]), lambda: conflict)
        details = self.d.response_error(blocked.exception)
        self.assertNotIn('retry_after', details)
        self.assertEqual(details['plan_id'], conflict['plan_id'])
        self.assertEqual(details['next_event'], conflict['next_event'])

    def test_key_format(self):
        with self.assertRaisesRegex(ValueError, 'profile_digest'):
            self.d.select(self.c, '../x', 'Claude Code', b'', self.check_selection)


if __name__ == '__main__':
    unittest.main()
