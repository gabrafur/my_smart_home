"""Directed tests for exceptional administrative decisions, with synthetic evidence."""
import hashlib
import base64
from contextlib import contextmanager, redirect_stdout
import io
from copy import deepcopy
from functools import partial
import json
import math
import os
import signal
from pathlib import Path
import subprocess
import sys
from types import ModuleType, SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import test_admin_approval as fixtures

a = fixtures.a
EXECUTE = a.execute
DRAFT_MARKER = {'verdict': 'approved', 'reviewer': 'codex gpt-6.2-sol high (casa-revisao)',
                'source': 'parecer.md', 'sha256': '0' * 64}


def canonical_hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                     ensure_ascii=False, allow_nan=False).encode()).hexdigest()


class ControllerExecutor(unittest.TestCase):
    def test_both_stages_preserve_the_sandbox_and_do_not_retry_on_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            source = base / 'fixture.sh'
            result = subprocess.CompletedProcess([], 1, b'failed\n')
            for phase in (a.PRECHECK, 'check'):
                with self.subTest(phase=phase), patch.object(a, 'systemd', return_value=result) as run:
                    self.assertEqual(a.execute(base, f'controller-{phase}', source), 1)
                    run.assert_called_once_with(
                        '/usr/bin/systemd-run', '--expand-environment=no', '--quiet', '--wait', '--pipe',
                        '--collect', '--unit', a.unit(base, phase),
                        '-p', 'CPUQuota=50%', '-p', 'MemoryMax=512M', '-p', 'MemorySwapMax=0',
                        '-p', 'TasksMax=64', '-p', 'IOWeight=20', '-p', 'RuntimeMaxSec=240', '-p', 'TimeoutStopSec=10',
                        '-p', f'LoadCredential=stage.sh:{source}', '-p', 'DynamicUser=yes',
                        '-p', 'NoNewPrivileges=yes', '-p', 'CapabilityBoundingSet=', '-p', 'ProtectSystem=strict',
                        '-p', 'ProtectHome=yes', '-p', 'PrivateTmp=yes', '-p', 'PrivateDevices=yes',
                        '-p', 'PrivateNetwork=yes', '-p', 'RestrictNamespaces=yes', '-p', 'ProtectProc=invisible',
                        '-p', 'ProtectKernelTunables=yes', '-p', 'ProtectControlGroups=yes',
                        '-p', 'SystemCallArchitectures=native',
                        '-p', 'SystemCallFilter=~@network-io io_uring_setup socket:EPERM getpeername:EPERM',
                        '-p', 'RuntimeMaxSec=60',
                        '/bin/bash', '-o', 'pipefail', '-c',
                        '/bin/bash "$CREDENTIALS_DIRECTORY/stage.sh" 2>&1 | /usr/bin/tail -c 16384')

    def test_probe_uses_the_same_unit_properties_and_inner_bash_without_a_plan_file(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            result = subprocess.CompletedProcess([], 0, b'controller-executor-bash-ok\n')
            with patch.object(a, 'systemd', return_value=result) as run:
                a.check_controller_executor(base)
                run.assert_called_once()
                probe = run.call_args
                self.assertEqual(list(base.iterdir()), [])
                a.execute(base, 'controller-precheck', base / 'unread.sh')
                stage = run.call_args
            self.assertEqual(probe.kwargs, {'timeout': 15})
            expected = list(stage.args)
            expected[expected.index(a.unit(base, a.PRECHECK))] = a.unit(base, 'executor-probe')
            expected[expected.index(f'LoadCredential=stage.sh:{base / "unread.sh"}')] = (
                'SetCredential=stage.sh:(( EUID != 0 )) && echo controller-executor-bash-ok')
            self.assertEqual(probe.args, tuple(expected))

    @unittest.skipUnless(os.environ.get('ADMIN_APPROVAL_SANDBOX_LAB') == '1', 'requires an offline systemd lab')
    def test_real_unit_denies_socket_and_bash_runs_read_only_check(self):
        self.assertEqual(os.geteuid(), 0, 'requires the system manager in the disposable lab')
        stage = b'''set -eu
/usr/bin/python3 -I -S - <<'PYTHON'
import ctypes
import errno
import os
import signal
import socket

with open('/proc/self/status') as stream:
    status = dict(line.strip().split(':', 1) for line in stream if ':' in line)
assert os.getuid() != 0 and os.geteuid() != 0
assert int(status['CapEff'], 16) == int(status['CapBnd'], 16) == 0
assert int(status['NoNewPrivs']) == 1 and int(status['Seccomp']) == 2
for family in (socket.AF_UNIX, socket.AF_INET, socket.AF_INET6):
    try:
        with socket.socket(family, socket.SOCK_STREAM):
            raise RuntimeError(f'{family.name}: socket opened')
    except OSError as error:
        if error.errno != errno.EPERM:
            raise
print('socket denied with EPERM for AF_UNIX, AF_INET and AF_INET6')

libc = ctypes.CDLL(None, use_errno=True)
assert libc.getpeername(0, None, None) == -1 and ctypes.get_errno() == errno.EPERM
pid = os.fork()
if pid == 0:
    PR_SET_DUMPABLE = 4
    if libc.prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) != 0:
        os._exit(2)
    # An unfiltered connect would reach fd validation and return EBADF.
    ctypes.set_errno(0)
    denied = libc.connect(-1, None, 0) == -1 and ctypes.get_errno() == errno.EPERM
    os._exit(0 if denied else 1)
_, result = os.waitpid(pid, 0)
assert (os.WIFEXITED(result) and os.WEXITSTATUS(result) == 0
        or os.WIFSIGNALED(result) and os.WTERMSIG(result) == signal.SIGSYS)
print('connect denied')
PYTHON
exec /usr/bin/sha256sum "$CREDENTIALS_DIRECTORY/stage.sh"
'''
        with tempfile.TemporaryDirectory(dir='/tmp', prefix='lab-') as directory:
            base = Path(directory)
            source = base / 'fixture.sh'
            source.write_bytes(stage)
            source.chmod(0o600)
            a.check_controller_executor(base)
            self.assertEqual(list(base.iterdir()), [source])
            for phase in (a.PRECHECK, 'check'):
                with self.subTest(phase=phase):
                    name = f'controller-{phase}'
                    result = a.execute(base, name, source)
                    log, = base.glob(f'{name}-*.log')
                    output = log.read_text()
                    self.assertEqual(result, 0, output)
                    denial, connect, verification = output.splitlines()
                    self.assertEqual(denial, 'socket denied with EPERM for AF_UNIX, AF_INET and AF_INET6')
                    self.assertEqual(connect, 'connect denied')
                    self.assertEqual(verification.split('  ', 1)[0], a.sha(stage))
                    self.assertTrue(verification.endswith('/stage.sh'), output)

    @unittest.skipUnless(os.environ.get('ADMIN_APPROVAL_SANDBOX_LAB') == '1', 'requires an offline systemd lab')
    def test_real_successor_cycle_with_synthetic_owner_and_reviews(self):
        self.assertEqual(os.geteuid(), 0)
        self.assertEqual(Path('/proc/1/comm').read_text().strip(), 'systemd')
        self.assertFalse(set(os.listdir('/sys/class/net')) - {'lo'}, 'requires a disconnected VM')
        manager = a.systemd
        lab = ExceptionApproval()
        self.addCleanup(lab.doCleanups)
        # The dynamic user has a private /tmp. Only the synthetic target
        # needs to be readable from both namespaces.
        with patch.object(tempfile, 'tempdir', '/var/lib'):
            lab.setUp()
        signal.alarm(180)
        program, installed, reviewed, final = lab.successor_drafts()
        for folder in (lab.fixture.root, lab.fixture.house, program.parent):
            folder.chmod(0o711)
        with (patch.object(a, 'PROGRAM', program), patch.object(a, 'systemd', wraps=manager) as systemd,
              patch.object(a, 'execute', EXECUTE), patch.object(a, 'PRECHECK_RETRY', 0)):
            # A temporary read-only dependency is missing on the first run.
            dependency = program.parent / 'lab-ready'
            stage = final['scripts']['precheck']
            script = lab.src / stage['source']
            script.write_bytes(script.read_bytes() + f'test -f "{dependency}"\n'.encode())
            stage['sha256'] = a.sha(script.read_bytes())
            ident = lab.prepare(lab.correction(reviewed, final))
            base = a.STATE / ident
            enqueue = {'op': 'enqueue', 'task': 'c' * 32, 'key': 'd' * 64}
            with patch.object(a, 'queue_input', return_value=enqueue):
                ticket = json.loads(a.administrative_queue(ident))
            self.assertFalse(lab.fixture.sent)
            credentials = {'id': ticket['id'], 'key': enqueue['key']}
            service = a.unit(base, 'executor-probe')

            def disconnected_probe(*args, **options):
                self.assertIn(service, args)
                # Submit the fixed unit to the real manager, then lose the client result.
                launch = tuple(arg for arg in args if arg not in ('--wait', '--pipe'))
                manager(*launch, **options).check_returncode()
                raise subprocess.TimeoutExpired(args, options['timeout'])

            with patch.object(a, 'queue_input', return_value=credentials):
                with patch.object(a, 'systemd', side_effect=disconnected_probe):
                    with self.assertRaisesRegex(a.AdministrativeQueueRefused,
                                                'controller_executor_probe_failed') as timeout:
                        a.queued_run(ident, explicit=True)
                self.assertEqual(timeout.exception.receipt['id'], ticket['id'])
                self.assertFalse(a.requests(base) or (base / 'attempt.json').exists())
                for args in (('list-units', '--all', '--plain'), ('list-jobs',)):
                    deadline = a.time.monotonic() + 5
                    while True:
                        listed = manager('/usr/bin/systemctl', *args, '--no-pager', '--no-legend', service,
                                         timeout=4)
                        listed.check_returncode()
                        if not listed.stdout.strip():
                            break
                        self.assertLess(a.time.monotonic(), deadline, listed.stdout)
                        a.time.sleep(0.05)
                with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'precheck_failed') as failed:
                    a.queued_run(ident, explicit=True)
                self.assertEqual(failed.exception.receipt['id'], ticket['id'])
                self.assertEqual(failed.exception.receipt['receipt']['effect'], 'not_started')
                request, = a.requests(base)
                self.assertFalse((base / 'attempt.json').exists())
                self.assertEqual(program.read_bytes(), installed)
                dependency.touch()
                resumed = json.loads(a.queued_run(ident, explicit=True))
            self.assertEqual(resumed['id'], ticket['id'])
            self.assertEqual(resumed['state'], 'completed')
            self.assertEqual(sum(a.unit(base, 'executor-probe') in call.args for call in systemd.call_args_list), 1)
            proof = json.loads(a.receipt(ident))
            self.assertEqual(proof['result'], 'applied')
            self.assertTrue(proof['afterimage'] and proof['owner_override'])
            self.assertEqual(proof['attempt']['operation_id'], request['operation_id'])
            self.assertEqual(len(list(base.glob('precheck-*-end.json'))), 2)
            self.assertEqual(a.requests(base), [request])
            self.assertEqual(len(lab.fixture.sent), 1)
            self.assertEqual(a.sha(program.read_bytes()), final['files'][0]['after'][0])
            self.assertEqual(a.rollback(ident), 'rolled_back')
            self.assertEqual(program.read_bytes(), installed)


class ExceptionApproval(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.Approval()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.addCleanup(self.fixture.tearDown)
        self.package = self.fixture.package
        self.src = self.package / 'source'
        self.path = self.fixture.house / 'docs/guide.md'
        self.path.write_bytes(b'old\n')
        self.order = self.fixture.root / 'order.json'
        self.order.write_bytes(a.raw({'booking_seconds': 60, 'preferred': []}))
        self.enterContext(patch.multiple(a, QUEUE_ORDER=self.order,
                                        QUEUE_PROGRAM=Path(a.__file__).with_name('deployment_queue.py')))
        self.enterContext(patch.object(a.c, 'checked_read',
                                       lambda path, mode=0o600, maximum=262144: path.read_bytes()))

    def build(self, *, rounds=3, delivery='d', evidence=10, check=True, after=b'new\n',
              drafts=None, legacy=False, legacy_review=None):
        (self.src / 'guide.md').write_bytes(after)
        script = b'test -r /mnt/data/docker/docs/guide.md\n'
        (self.src / 'check.sh').write_bytes(script)
        before = a.live(self.path)
        draft = {'schema': 3, 'domain': 'maintenance', 'risk': 'high', 'reason': 'Fixture',
                 'baseline': 'Fixture baseline', 'summary': {'pt-BR': 'Atualiza o guia.', 'en': 'Updates the guide.'},
                 'files': [{'path': str(self.path), 'before': before, 'after': [a.sha(after), *before[1:]],
                            'source': 'guide.md'}],
                 'scripts': {'check': {'source': 'check.sh', 'sha256': a.sha(script)}} if check else {}}
        if drafts is not None:
            rounds = len(drafts)
            draft = drafts[-1]
        review = {'verdict': 'objected', 'author_id': 'a' * 32, 'delivery_id': delivery * 32, 'rounds': []}
        for i in range(rounds):
            candidate = drafts[i] if drafts is not None else draft
            earlier = None
            if drafts is None and i < rounds - 1:
                delta = [{**draft['files'][0], 'after': [a.sha(f'earlier {i}'.encode()), *before[1:]]}]
                candidate = {**draft, 'reason': f'Correction {i}', 'files': delta}
            if i < rounds - 1 or legacy or rounds == 4:
                original = {**candidate, 'schema': 1, 'review': legacy_review} if legacy else candidate
                data = a.raw(original) + b'\n'
                name = f'draft-{i}.json'
                (self.src / name).write_bytes(data)
                earlier = {'source': name, 'sha256': a.sha(data)}
            report = (f'A revisão {evidence} conferiu a candidata da rodada {i + 1}.\n'
                      'A prova de retorno não cobre o estado alterado.\n\n'
                      '**VEREDITO: DESFAVORÁVEL**\n').encode()
            filename = f'report-{i}.md'
            (self.src / filename).write_bytes(report)
            previous = review['rounds'][-1] if i else None
            review['rounds'].append({
                'round': i + 1, 'previous_sha256': canonical_hash(previous) if previous else None,
                'review_id': f'{evidence + i:032x}', 'reviewer_id': f'{100 + i:032x}', 'verdict': 'objected',
                'candidate_sha256': canonical_hash(['admin-exception-draft-v1', review['delivery_id'],
                                                     review['author_id'], candidate]),
                'draft': earlier, 'source': filename, 'sha256': a.sha(report),
                'objections': [{'pt-BR': f'Impedimento {i + 1}.', 'en': f'Blocker {i + 1}.'}],
            })
        return {**draft, 'review': review}

    def prepare(self, plan=None, *, fixture_pins=True):
        if plan is None:
            plan = self.build()
        (self.package / 'plan.json').write_bytes(a.raw(plan))
        review = plan.get('review', {})
        rounds = review.get('rounds', []) if isinstance(review, dict) else []
        if fixture_pins and 'nodered_migration' in plan:
            history = canonical_hash([review['delivery_id'], review['author_id'], rounds])
            pin = canonical_hash(['casa-admin-native-migration-v1', 'history', history])
            with patch.object(a, 'NODERED_MIGRATION_HISTORY_PIN', pin):
                return a.prepare(self.package)
        if fixture_pins and len(rounds) in (3, 4) and all(r.get('draft') for r in rounds):
            domain, key = (('casa-pc-legacy-three-v1', 'LEGACY_THREE_PINS') if len(rounds) == 3 else
                           ('casa-pc-legacy-fourth-v2', 'LEGACY_FOUR_PINS'))
            rows = [[r['reviewer_id'], r['review_id'], r['draft']['sha256'], r['sha256']] for r in rounds]
            commitment = canonical_hash([domain, review['delivery_id'], review['author_id'], rows])
            pin = hashlib.sha256(('casa-admin-legacy-history-v1:' + commitment).encode()).hexdigest()
            with patch.object(a, key, frozenset({pin})):
                return a.prepare(self.package)
        return a.prepare(self.package)

    def correction(self, reviewed, final, *, delivery='d', evidence=10):
        plan = self.build(drafts=[reviewed] * 3, legacy=True, delivery=delivery, evidence=evidence)
        return self.bind_correction(plan, final)

    def bind_correction(self, plan, final):
        review = plan['review']
        review['correction'] = {
            'candidate_sha256': canonical_hash(['admin-exception-draft-v1', review['delivery_id'],
                                                 review['author_id'], final]),
            'changes': {'pt-BR': 'Corrigido.', 'en': 'Fixed.'},
            'checks': {'pt-BR': 'Conferido.', 'en': 'Checked.'},
            'remaining': {'pt-BR': 'Nenhuma.', 'en': 'None.'},
        }
        return {**final, 'review': review}

    def test_correction_binds_final_draft_and_keeps_the_three_original_reports(self):
        reviewed = {**a.exception_draft(self.build(check=False)), 'risk': 'medium'}
        final = {**reviewed, 'risk': 'high'}
        plan = self.correction(reviewed, final)
        ident = self.prepare(plan)
        self.fixture.answer = None
        request = a.ask(ident)
        self.assertEqual(request['level'], 'high')
        self.assertEqual(request['binding_sha256'],
                         canonical_hash([plan, a.c.owner_identities(), a.LOADED_PROGRAM_SHA256]))
        for lang, version_label, labels in (
                ('pt-BR', 'Versão', ('Ajustes', 'Testes', 'Riscos')),
                ('en', 'Version', ('Changes', 'Checks', 'Risks'))):
            text = request['summary'][lang] + ' ' + request['facts'][lang]
            review = plan['review']
            version = review['correction']['candidate_sha256'][:12]
            warning = f'{a.CORRECTION_NOTICE[lang]} {version_label} {version}.'
            ordered = [warning, review['rounds'][-1]['objections'][0][lang],
                       *(f'{label} {review["correction"][key][lang]}'
                         for label, key in zip(labels, ('changes', 'checks', 'remaining'))), final['summary'][lang]]
            self.assertEqual([text.index(item) for item in ordered], sorted(text.index(item) for item in ordered))
            self.assertNotIn(review['rounds'][-1]['candidate_sha256'][:12], text)
        with patch.object(a, 'authenticate_inspection') as authenticate:
            output = json.loads(a.inspect_notice(ident, a.notice_reference(plan)))
            authenticate.assert_called_once_with(ident, a.notice_reference(plan), request)
        self.assertEqual(output['last_reviewed_draft'], {**reviewed, 'schema': 1, 'review': None})
        self.assertEqual(len(output['reports']), 3)
        self.fixture.answer = 'approved'
        self.fixture.push(request)
        self.assertEqual(a.apply(ident, request), 'applied')
        acceptance = json.loads(a.receipt(ident))['owner_exception']
        self.assertEqual(acceptance['candidate_sha256'], plan['review']['correction']['candidate_sha256'])
        self.assertNotEqual(acceptance['candidate_sha256'], plan['review']['rounds'][-1]['candidate_sha256'])

    def test_correction_compact_notice_and_supersession_without_an_extra_round(self):
        reviewed = a.exception_draft(self.build(check=False))
        first = self.prepare(self.build(drafts=[reviewed] * 3, legacy=True))
        final = {**reviewed, 'reason': 'Correction after review'}
        plan = self.correction(reviewed, final)
        plan['review']['correction']['checks'] = {'pt-BR': 'x ' * 190, 'en': 'y ' * 190}
        plan['review']['correction']['remaining'] = {'pt-BR': 'z ' * 190, 'en': 'w ' * 190}
        ident = self.prepare(plan)
        self.assertEqual(a.read_json(a.STATE / ident / 'supersedes.json'), [first])
        with self.assertRaisesRegex(ValueError, 'exception_superseded'):
            a.ask(first)
        request = a.ask(ident)
        for lang in ('pt-BR', 'en'):
            self.assertIn(a.CORRECTION_NOTICE[lang], request['summary'][lang])
            self.assertIn(f'inspect {ident} {a.notice_reference(plan)}', request['facts'][lang])

    def test_compact_correction_parity_with_four_byte_unicode_and_64_long_targets(self):
        glyph = '𠀀'
        draft = self.service_draft()
        draft['script_targets'] = [str(a.HOUSE / 'scripts' / (glyph * 60 + str(i))) for i in range(64)]
        final = {**draft, 'reason': 'Final version', 'summary': dict.fromkeys(('pt-BR', 'en'), glyph * 240)}
        plan = self.correction(draft, final)
        plan['review']['owner_summary'] = {'pt-BR': ' ' + glyph * 98 + ' ' + glyph * 128 + ' ',
                                           'en': glyph * 240}
        correction = plan['review']['correction']
        correction['changes'] = {'pt-BR': ' ' + glyph * 68 + ' ' + glyph * 328 + ' ', 'en': glyph * 400}
        correction['checks'] = dict.fromkeys(('pt-BR', 'en'), 'T' * 400)
        correction['remaining'] = {'pt-BR': glyph * 400, 'en': ' ' + glyph * 70 + ' '}
        ident = self.prepare(plan)
        self.fixture.answer = None
        request = a.ask(ident)
        version = correction['candidate_sha256'][:12]
        ref = f'inspect {ident} {a.notice_reference(plan)}'
        self.assertEqual(request['summary'], {
            'pt-BR': 'ATENÇÃO: 3 PARECERES DESFAVORÁVEIS. Decisão excepcional. Correções após a última revisão. '
                     f'Versão {version}. ' + glyph * 98 + '…',
            'en': 'WARNING: 3 UNFAVOURABLE REVIEWS. Exceptional decision. Changes after the last review. '
                  f'Version {version}. ' + glyph * 99 + '…',
        })
        self.assertEqual(request['facts'], {
            'pt-BR': 'Ajustes ' + glyph * 68 + '… Riscos ' + glyph * 69 + '… '
                     '(0 adições, 0 alterações, 0 remoções, scripts root com 64 alvos). '
                     f'Leia íntegra antes de decidir. {ref}',
            'en': 'Changes ' + glyph * 69 + '… Risks ' + glyph * 70 + ' '
                  '(0 additions, 0 changes, 0 removals, root scripts with 64 targets). '
                  f'Read full evidence before deciding. {ref}',
        })
        self.assertTrue(all(len(text) <= 240 for text in request['summary'].values()))
        self.assertTrue(all(len(text) <= 400 for text in request['facts'].values()))
        self.assertLessEqual(len(a.raw((request['summary'], request['facts']))), 3400)
        with patch.object(a, 'authenticate_inspection'):
            inspected = json.loads(a.inspect_notice(ident, a.notice_reference(plan)))
        self.assertEqual(inspected['plan'], plan)
        self.assertEqual(inspected['last_reviewed_draft'], {**draft, 'schema': 1, 'review': None})
        self.assertEqual(len(inspected['reports']), 3)

    def test_correction_rejects_missing_draft_expanded_scope_new_base_or_permissions(self):
        reviewed = a.exception_draft(self.build(check=False))
        item, = reviewed['files']
        extra = {**item, 'path': str(self.path.with_name('other.md')), 'source': 'other.md'}
        (self.src / 'other.md').write_bytes(b'new\n')
        for final in (
                {**reviewed, 'baseline': 'unreviewed baseline'},
                {**reviewed, 'domain': 'diagnostics'},
                {**reviewed, 'files': [item, extra]},
                {**reviewed, 'files': [{**item, 'before': None}]},
                {**reviewed, 'files': [{**item, 'after': [item['after'][0], 0o777, *item['after'][2:]]}]},
                {**reviewed, 'scripts': {'check': {'source': 'check.sh',
                    'sha256': a.sha(b'test -r /mnt/data/docker/docs/guide.md\n')}}},
        ):
            with self.subTest(final=final), self.assertRaisesRegex(ValueError, 'exception_correction_scope'):
                self.prepare(self.correction(reviewed, final))
        final = {**reviewed, 'reason': 'correction'}
        plan = self.correction(reviewed, final)
        del plan['review']['correction']
        with self.assertRaisesRegex(ValueError, 'exception_candidate_changed'):
            self.prepare(plan)
        plan = self.correction(reviewed, final)
        plan['review']['rounds'][-1]['draft'] = None
        with self.assertRaisesRegex(ValueError, 'exception_correction_refused'):
            self.prepare(plan)
        with self.assertRaisesRegex(ValueError, 'exception_correction_refused'):
            self.prepare(self.correction(reviewed, reviewed))

    def test_correction_may_reduce_scope_and_rotate_the_single_pc_marker(self):
        (self.src / 'pc.json').write_bytes(b'{}')
        draft = a.exception_draft(self.build(check=False))
        marker = {**draft, 'domain': 'access', 'files': [{
            'path': f'/usr/local/lib/pc-install-{1:064x}.json', 'before': None,
            'after': [a.sha(b'{}'), 0o644, *fixtures.ME], 'source': 'pc.json'}]}
        successor = {**marker, 'files': [{**marker['files'][0], 'path': f'/usr/local/lib/pc-install-{2:064x}.json'}]}
        with patch.object(a, 'ROOTS', (*a.ROOTS, Path('/usr/local/lib'))):
            self.prepare(self.correction(marker, successor))
            wider = {**draft, 'files': [*draft['files'],
                                       {**draft['files'][0], 'path': str(self.path.with_name('extra.md'))}]}
            self.prepare(self.correction(wider, draft, delivery='e', evidence=100))

    def successor_drafts(self):
        program = self.fixture.house / 'scripts/admin_approval.py'
        installed = Path(a.__file__).read_bytes()
        program.write_bytes(installed)
        program.chmod(0o644)
        reviewed_body = installed + b'\n# Original review fixture.\n'
        corrected_body = installed + b'\n# Correction fixture.\n'
        (self.src / 'admin_approval.py').write_bytes(corrected_body)
        scripts = {}
        for phase in (a.PRECHECK, 'check'):
            source = f'controller-{phase}.sh'
            body = f'test -r "{program}" # raspberry-admin-approval\n'.encode()
            (self.src / source).write_bytes(body)
            scripts[phase] = {'source': source, 'sha256': a.sha(body)}
        item = {'path': str(program), 'source': 'admin_approval.py', 'before': [a.sha(installed), 0o644, 0, 0],
                'after': [a.sha(reviewed_body), 0o644, 0, 0]}
        reviewed = dict(schema=3, domain='access', risk='high', files=[item], scripts=scripts,
                        reason='Controller fixture', baseline='Fixture baseline',
                        summary={'pt-BR': 'Atualiza o controlador.', 'en': 'Updates the controller.'})
        final = {**reviewed, 'files': [{**item, 'after': [a.sha(corrected_body), 0o644, 0, 0]}]}
        return program, installed, reviewed, final

    def pc_package_and_controller_successor(self):
        program, _, reviewed, final = self.successor_drafts()
        self.enterContext(patch.object(a, 'PROGRAM', program))
        successor = self.prepare(self.correction(reviewed, final))
        marker = self.fixture.house / f'pc-install-{1:064x}.json'
        (self.src / 'pc.json').write_bytes(b'{}')
        draft = {**a.exception_draft(self.build(check=False)), 'domain': 'access', 'files': [
            {'path': str(marker), 'before': None, 'after': [a.sha(b'{}'), 0o644, *fixtures.ME], 'source': 'pc.json'}]}
        final = {**draft, 'reason': 'Corrected package fixture'}
        package = self.prepare(self.correction(draft, final, delivery='b', evidence=40))
        return package, successor, marker

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_controller_successor_can_apply_within_the_spent_pc_request_window(self):
        package, successor, marker = self.pc_package_and_controller_successor()
        request = a.ask(package)
        with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
            a.ask(successor)
        self.assertEqual(a.apply(package, request), 'applied')
        self.assertEqual(marker.read_bytes(), b'{}')
        self.assertEqual(a.status(package), 'applied')
        # A controller check now records its run, output and completion.
        # Use the production executor with only the service manager simulated.
        with (patch.object(a, 'execute', side_effect=EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            successor_request = a.ask(successor)
            self.assertLess(successor_request['issued_at'], request['expires_at'])
            self.assertEqual(a.apply(successor, successor_request), 'applied')
        self.assertEqual(self.fixture.ran[-2:], ['controller-precheck', 'controller-check'])
        self.assertEqual(json.loads(a.receipt(successor))['afterimage'], True)

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_controller_transition_keeps_requests_open_without_matching_applied_proof(self):
        package, successor, marker = self.pc_package_and_controller_successor()
        folder, manifest = a.load(package)
        base, plan = a.load(successor)
        self.fixture.answer = None
        request = a.ask(package)

        def check(*, reverting=False):
            now = a.time.time()
            with a.exclusive(now + 10), a.house_lock(now + 10):
                a.check_controller_transition(base, plan, reverting=reverting)

        def blocked(*, reverting=False):
            with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                check(reverting=reverting)

        blocked()  # Pending.
        self.fixture.answer = 'approved'
        self.fixture.push(request)
        blocked()  # Approved but unspent.
        self.assertEqual(a.apply(package, request), 'applied')
        operation = request['operation_id'] + '.json'
        attempt_path = folder / 'attempt.json'
        result_path = folder / 'result.json'
        decision_path = a.c.OWNER_STATE / operation
        envelope_path = a.REQUESTS / operation
        attempt, result, decision = map(a.read_json, (attempt_path, result_path, decision_path))
        for label, path, record in (
                ('no attempt', attempt_path, None),
                ('no result', result_path, None),
                ('uncertain rollback', folder / 'rollback-started', b''),
                ('failed result', result_path, {**result, 'result': 'needs_person', 'reason': 'fixture failure'}),
                ('future result', result_path, {**result, 'at': request['expires_at']}),
                ('no owner approval', decision_path, None),
                ('failed decision', decision_path, {**decision, 'decision': 'failed'}),
                ('foreign approval', decision_path, {**decision, 'request_sha256': '1' * 64}),
                ('unenrolled owner', decision_path, {**decision, 'identity_sha256': '1' * 64}),
                ('approval after attempt', decision_path, {**decision, 'answered_at': attempt['at'] + 1}),
                ('no registered request', envelope_path, None),
                ('wrong responder', envelope_path, {'uid': a.responder() + 1, 'request': request}),
                ('wrong exception acceptance', attempt_path, {**attempt, 'owner_exception': {}}),
                ('sealed evidence missing', folder / 'source' / manifest['review']['rounds'][0]['source'], None),
                ('afterimage missing', marker, None)):
            with self.subTest(label=label):
                original = path.read_bytes() if path.exists() else None
                mode = None if original is None else path.stat().st_mode & 0o777
                try:
                    if record is None:
                        path.unlink()
                    else:
                        path.write_bytes(record if isinstance(record, bytes) else a.raw(record))
                    blocked()
                finally:
                    if original is None:
                        path.unlink()
                    else:
                        path.write_bytes(original)
                        path.chmod(mode)

        for path, record in ((attempt_path, attempt), (result_path, result)):
            path.write_bytes(a.raw({**record, 'program_sha256': '1' * 64}))
        self.assertEqual(a.outcome(folder), 'applied')
        blocked()  # The recorded controller no longer matches the approved binding.
        for path, record in ((attempt_path, attempt), (result_path, result)):
            path.write_bytes(a.raw(record))

        another = {**request, 'operation_id': '1' * 32}
        other_path = folder / 'requests' / (another['operation_id'] + '.json')
        a.write_new(other_path, a.raw(another))
        blocked()
        self.fixture.push(another)
        blocked()
        (a.c.OWNER_STATE / other_path.name).unlink()
        self.fixture.answer = 'declined'
        self.fixture.push(another)
        blocked()  # A decision without its registered request cannot close the reservation.
        a.register_owner_request(another)
        second_decision = a.c.OWNER_STATE / other_path.name
        genuine = second_decision.read_bytes()
        second_decision.write_bytes(a.raw({**a.read_json(second_decision), 'identity_sha256': '1' * 64}))
        blocked()
        second_decision.write_bytes(genuine)
        check()

        installed = a.PROGRAM.read_bytes()
        item, = plan['files']
        replacement = a.sealed(base, item['source'], item['after'][0])
        a.PROGRAM.write_bytes(replacement)
        backup = base / 'backup/0'
        a.write_new(backup, installed)
        with patch.object(a, 'LOADED_PROGRAM_SHA256', a.sha(replacement)):
            check(reverting=True)
        self.assertLess(a.time.time(), request['expires_at'])

        incompatible = b'# Incompatible backup fixture.\n'
        item['before'][0] = a.sha(incompatible)
        backup.write_bytes(incompatible)
        blocked(reverting=True)
        with patch.object(a.time, 'time', return_value=request['expires_at']):
            blocked(reverting=True)

    def synthetic_controller_images(self, program):
        live = a.live

        def image(path):
            entry = live(path)
            return [*entry[:2], 0, 0] if entry is not None and Path(path) == program else entry

        return patch.multiple(a, PROGRAM=program, live=image)

    def controller_systemd(self, *args, **options):
        if args[0] == '/usr/bin/systemd-run':
            service = args[args.index('--unit') + 1]
            if service.endswith('-executor-probe.service'):
                return subprocess.CompletedProcess(args, 0, b'controller-executor-bash-ok\n')
            phase = service.rsplit('-', 1)[-1].removesuffix('.service')
            self.fixture.ran.append('controller-' + phase)
            return subprocess.CompletedProcess(args, self.fixture.codes.get('controller-' + phase, 0), b'fixture\n')
        if args[1] in ('list-units', 'list-jobs'):
            return subprocess.CompletedProcess(args, 0, b'')
        return self.fixture.systemd(*args)

    def test_executor_probe_requires_the_turn_and_refuses_without_a_request_or_attempt(self):
        program, installed, reviewed, final = self.successor_drafts()
        with self.synthetic_controller_images(program):
            ident = self.prepare(self.correction(reviewed, final))
            base, plan = a.load(ident)
            service = a.unit(base, 'executor-probe')
            with a.deployment_queue() as queue:
                blocker = queue.legacy('followup', '1' * 64, a.plan_resources(base, plan))
            with patch.object(a, 'systemd') as systemd:
                self.assertEqual(json.loads(a.queued_run(ident))['position'], 2)
                systemd.assert_not_called()
            with a.deployment_queue() as queue:
                queue.update(blocker, 'cancelled', 'fixture_turn_released')
                queue.refresh()

            for result in (subprocess.TimeoutExpired(service, 15), OSError('systemd unavailable'),
                           subprocess.CompletedProcess([], 1, b'controller-executor-bash-ok\n'),
                           subprocess.CompletedProcess([], 0, b'other output\n')):
                with self.subTest(result=result):
                    def manager(*args, **options):
                        self.assertIn(service, args)
                        self.assertEqual(options, {'timeout': 15})
                        with a.deployment_queue() as queue:
                            job, = queue.active()
                            self.assertEqual((job['plan_id'], job['state'], queue.public(job)['position']),
                                             (ident, 'admin', 1))
                        self.assertFalse(a.requests(base) or list(a.REQUESTS.iterdir()) or self.fixture.sent)
                        if isinstance(result, Exception):
                            raise result
                        return result

                    with patch.object(a, 'systemd', side_effect=manager) as systemd:
                        with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'controller_executor_probe_failed') as error:
                            a.queued_run(ident)
                        systemd.assert_called_once()
                    self.assertEqual(error.exception.receipt['state'], 'cancelled')
                    self.assertEqual(error.exception.receipt['receipt']['effect'], 'not_started')
                    self.assertFalse(a.requests(base) or list(a.REQUESTS.iterdir()) or self.fixture.sent)
                    self.assertFalse((base / 'attempt.json').exists() or list((base / 'backup').iterdir()))
                    self.assertFalse(a.precheck_artifacts_present(base) or list(base.glob('*.log')) or self.fixture.ran)
                    self.assertEqual(program.read_bytes(), installed)

            self.fixture.answer = None
            with patch.object(a, 'systemd', wraps=self.controller_systemd) as systemd:
                request = a.ask(ident)
                self.assertEqual(a.ask(ident), request)
                systemd.assert_called_once()
            self.assertEqual(self.fixture.sent, [request])
            self.assertFalse(self.fixture.ran)

    def test_closed_controller_precheck_keeps_history_and_requires_a_new_decision(self):
        program, installed, reviewed, final = self.successor_drafts()
        with (self.synthetic_controller_images(program), patch.object(a, 'execute', side_effect=EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd), patch.object(a, 'PRECHECK_RETRY', 0)):
            original = self.correction(reviewed, final)
            ident = self.prepare(original)
            base = a.STATE / ident
            self.fixture.codes['controller-precheck'] = 1
            with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'precheck_failed') as first:
                a.queued_run(ident)
            request, = a.requests(base)
            vote = a.c.OWNER_STATE / (request['operation_id'] + '.json')
            original_vote = vote.read_bytes()
            with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'precheck_failed') as second:
                a.queued_run(ident)
            queue_id = first.exception.receipt['id']
            self.assertEqual(second.exception.receipt['id'], queue_id)
            self.assertEqual(a.requests(base), [request])
            self.assertEqual(len(list(base.glob('precheck-*-end.json'))), 2)
            self.assertEqual(len(self.fixture.sent), 1)
            self.assertFalse((base / 'attempt.json').exists())
            self.assertEqual((base / 'backup/0').read_bytes(), installed)

            next_body = installed + b'\n# Second correction fixture.\n'
            (self.src / 'admin_approval.py').write_bytes(next_body)
            correction = self.bind_correction(deepcopy(original), {**final, 'files': [
                {**final['files'][0], 'after': [a.sha(next_body), 0o644, 0, 0]}]})
            with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                self.prepare(correction)

            with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
                with a.exclusive(a.time.time() + 10), a.deployment_queue() as queue:
                    queue.refresh()
                    terminal = queue.lookup('id', queue_id)
                self.assertEqual(terminal['state'], 'expired')
                self.assertEqual(terminal['events'][-1]['reason'], a.CONTROLLER_PRECHECK_CLOSED)
                self.assertEqual(len(terminal['precheck_runs']), 2)

                # Missing or modified proof cannot be repaired by the absence of attempt.json.
                log = next(base.glob('controller-precheck-*.log'))
                output = log.read_bytes()
                log.write_bytes(b'changed\n')
                with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                    self.prepare(correction)
                log.write_bytes(output)
                unexpected = base / 'check-abcdef12.log'
                unexpected.write_bytes(b'unexpected\n')
                with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                    self.prepare(correction)
                unexpected.unlink()
                # Even an entire removed run with its log changes the committed queue digest.
                proof = next(base.glob('precheck-*-end.json'))
                start = proof.with_name(proof.name.replace('-end.json', '-start.json'))
                paths = [proof, start, *(base / name for name in a.read_json(proof)['logs'])]
                snapshots = {path: path.read_bytes() for path in paths}
                for path in paths:
                    path.unlink()
                self.assertEqual(a.administrative_status(ident), 'reconcile')
                with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                    a.queued_followup('rollback', ident)
                with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                    self.prepare(correction)
                for path, contents in snapshots.items():
                    a.write_new(path, contents)
                paths = [*base.glob('precheck-*'), *base.glob('controller-precheck-*.log')]
                snapshots = {path: path.read_bytes() for path in paths}
                for path in paths:
                    path.unlink()
                with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                    self.prepare(correction)
                for path, contents in snapshots.items():
                    a.write_new(path, contents)
                vote.unlink()
                with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                    self.prepare(correction)
                a.write_new(vote, original_vote)
                changed_base = self.bind_correction(deepcopy(correction), {
                    **a.exception_draft(correction), 'baseline': 'Different baseline'})
                with self.assertRaisesRegex(ValueError, 'precheck_baseline_changed'):
                    self.prepare(changed_base)
                relabelled = self.bind_correction(deepcopy(original), {**final, 'reason': 'Same executable version'})
                with self.assertRaisesRegex(ValueError, 'exception_delivery_sealed'):
                    self.prepare(relabelled)
                program.write_bytes(installed + b'\n# Changed installed baseline.\n')
                with self.assertRaisesRegex(ValueError, 'precheck_baseline_changed'):
                    self.prepare(correction)
                program.write_bytes(installed)

                def active_job(*args):
                    if args[1] == 'list-jobs':
                        return subprocess.CompletedProcess(args, 0, b'1 running precheck\n')
                    return self.controller_systemd(*args)

                with patch.object(a, 'systemd', side_effect=active_job):
                    with self.assertRaisesRegex(ValueError, 'precheck_units_unconfirmed'):
                        self.prepare(correction)
                new_id = self.prepare(correction)
                new_base, new_plan = a.load(new_id)
                self.assertEqual(new_plan['review']['rounds'], original['review']['rounds'])
                self.assertEqual(a.read_json(new_base / 'supersedes.json'), [ident])
                closure, = a.read_json(new_base / 'expired-requests.json')
                self.assertEqual(closure, {'decision': 'expired_after_approval', 'request_sha256': a.digest(request),
                                           'approval_sha256': a.digest(a.read_json(vote)),
                                           'operation_id': request['operation_id']})
                self.assertEqual(vote.read_bytes(), original_vote)
                self.assertEqual(a.read_json(base / 'plan.json'), original)
                self.assertTrue((base / 'precheck-start').exists())
                self.assertFalse((base / 'attempt.json').exists())
                self.assertEqual(program.read_bytes(), installed)
                with self.assertRaisesRegex(ValueError, 'exception_superseded'):
                    a.ask(ident)
                self.fixture.answer = None
                fresh = a.ask(new_id)
                self.assertNotEqual(fresh['operation_id'], request['operation_id'])
                self.assertNotEqual(fresh['binding_sha256'], request['binding_sha256'])
                with self.assertRaisesRegex(ValueError, 'not_approved'):
                    a.apply(new_id, fresh)
            self.assertEqual(self.fixture.ran, ['controller-precheck', 'controller-precheck'])

    def test_legacy_precheck_without_closure_stays_blocked(self):
        program, installed, reviewed, final = self.successor_drafts()
        with (self.synthetic_controller_images(program), patch.object(a, 'execute', side_effect=EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            original = self.correction(reviewed, final)
            ident = self.prepare(original)
            base = a.STATE / ident
            request = a.ask(ident)
            # Older versions kept just the marker and process output.
            a.write_new(base / 'precheck-start', b'')
            a.write_new(base / 'controller-precheck-00000000.log', b'older failure\n')
            with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                a.apply(ident, request)
            next_body = installed + b'\n# Another correction.\n'
            (self.src / 'admin_approval.py').write_bytes(next_body)
            correction = self.bind_correction(deepcopy(original), {**final, 'files': [
                {**final['files'][0], 'after': [a.sha(next_body), 0o644, 0, 0]}]})
            with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
                with self.assertRaisesRegex(ValueError, 'precheck_closure_unproven'):
                    self.prepare(correction)
                with a.deployment_queue() as queue:
                    job, = queue.active()
                    self.assertEqual(job['state'], 'reconcile')
                    self.assertEqual(job['events'][-1]['reason'], 'precheck_closure_unproven')
            self.assertFalse(self.fixture.ran)

    def test_interrupted_controller_precheck_keeps_the_queue_in_reconciliation(self):
        program, installed, reviewed, final = self.successor_drafts()

        def interrupted(*args, **options):
            if args[0] == '/usr/bin/systemd-run' and a.unit(base, a.PRECHECK) in args:
                start, = base.glob('precheck-*-start.json')
                record = a.read_json(start)
                job, = a.controller_precheck_jobs(base)
                self.assertEqual(job['precheck_runs'][record['run_id']],
                                 {'start_sha256': a.digest(record), 'end_sha256': None})
                self.assertEqual((base / 'backup/0').read_bytes(), installed)
                raise subprocess.TimeoutExpired(args, 330, output=b'partial output\n')
            return self.controller_systemd(*args, **options)

        with (self.synthetic_controller_images(program), patch.object(a, 'execute', side_effect=EXECUTE),
              patch.object(a, 'systemd', side_effect=interrupted)):
            ident = self.prepare(self.correction(reviewed, final))
            base = a.STATE / ident
            with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'TimeoutExpired') as error:
                a.queued_run(ident)
            self.assertEqual(error.exception.receipt['state'], 'reconcile')
            self.assertEqual(error.exception.receipt['receipt']['reason'], a.PRECHECK_UNPROVEN)
            self.assertEqual(len(list(base.glob('precheck-*-start.json'))), 1)
            self.assertFalse(list(base.glob('precheck-*-end.json')) or (base / 'attempt.json').exists())
            output, = base.glob('controller-precheck-*.log')
            self.assertEqual(output.read_bytes(), b'partial output\n')
            self.assertEqual(a.administrative_status(ident), 'reconcile')
            # Simulate losing every local artifact while the owner vote is still live.
            held = self.fixture.root / 'missing-precheck-artifacts'
            held.mkdir()
            for path in (*base.glob('precheck-*'), output, base / 'backup/0'):
                path.rename(held / path.name)
            self.assertFalse(a.controller_precheck_artifacts(base))
            request, = a.requests(base)
            with (patch.object(a.time, 'time', return_value=request['expires_at'] + 1),
                  a.exclusive(request['expires_at'] + 10), a.deployment_queue() as queue):
                queue.refresh()
                job = queue.lookup('id', error.exception.receipt['id'])
                self.assertEqual(job['state'], 'reconcile')
                self.assertNotIn('precheck_closure_sha256', job)
            self.assertEqual((held / output.name).read_bytes(), b'partial output\n')
            self.assertEqual((held / '0').read_bytes(), installed)

    def test_precheck_start_survives_interruption_before_any_local_artifact(self):
        program, installed, reviewed, final = self.successor_drafts()
        record_run = a.record_precheck_run

        def interrupted(base, plan, start):
            record_run(base, plan, start)
            raise OSError('interrupted before any local write')

        with (self.synthetic_controller_images(program), patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            original = self.correction(reviewed, final)
            ident = self.prepare(original)
            base = a.STATE / ident
            request = a.ask(ident)
            with patch.object(a, 'record_precheck_run', side_effect=interrupted):
                with self.assertRaisesRegex(OSError, 'interrupted before any local write'):
                    a.apply(ident, request)
            job, = a.controller_precheck_jobs(base)
            self.assertEqual(job['state'], 'admin')
            self.assertEqual(len(job['precheck_runs']), 1)
            self.assertFalse(a.controller_precheck_artifacts(base))
            self.assertEqual(a.administrative_status(ident), 'reconcile')
            with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
                result = json.loads(a.queued_run(ident))
                self.assertEqual((result['id'], result['state']), (job['id'], 'reconcile'))
                replacement = installed + b'\n# Another correction.\n'
                (self.src / 'admin_approval.py').write_bytes(replacement)
                correction = self.bind_correction(deepcopy(original), {**final, 'files': [
                    {**final['files'][0], 'after': [a.sha(replacement), 0o644, 0, 0]}]})
                with self.assertRaisesRegex(ValueError, a.PRECHECK_UNPROVEN):
                    self.prepare(correction)
            self.assertEqual(program.read_bytes(), installed)
            self.assertFalse(self.fixture.ran)

    def test_a_legacy_return_copy_alone_never_releases_an_approved_plan(self):
        program, installed, reviewed, final = self.successor_drafts()
        with (self.synthetic_controller_images(program), patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            ident = self.prepare(self.correction(reviewed, final))
            base = a.STATE / ident
            request = a.ask(ident)
            a.write_new(base / 'backup/0', installed)
            with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
                self.assertEqual(a.administrative_status(ident), 'reconcile')
                result = json.loads(a.queued_run(ident))
                self.assertEqual(result['state'], 'reconcile')
                self.assertEqual(result['receipt']['reason'], a.PRECHECK_UNPROVEN)
                with self.assertRaisesRegex(ValueError, a.PRECHECK_UNPROVEN):
                    a.queued_followup('rollback', ident)
            self.assertEqual((base / 'backup/0').read_bytes(), installed)
            self.assertFalse((base / 'attempt.json').exists() or self.fixture.ran)

    def test_a_lost_expired_run_blocks_the_next_reservation_until_proof_returns(self):
        program, _, reviewed, final = self.successor_drafts()
        with (self.synthetic_controller_images(program), patch.object(a, 'execute', EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd), patch.object(a, 'PRECHECK_RETRY', 0)):
            ident = self.prepare(self.correction(reviewed, final))
            base = a.STATE / ident
            self.fixture.codes['controller-precheck'] = 1
            for _ in range(2):
                with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'precheck_failed'):
                    a.queued_run(ident)
            request, = a.requests(base)
            with (patch.object(a.time, 'time', return_value=request['expires_at'] + 1),
                  a.exclusive(request['expires_at'] + 10), a.deployment_queue() as queue):
                queue.refresh()
                expired, = a.controller_precheck_jobs(base)
                self.assertEqual(expired['state'], 'expired')

            end = next(base.glob('precheck-*-end.json'))
            start = end.with_name(end.name.replace('-end.json', '-start.json'))
            removed = {path: path.read_bytes() for path in (start, end, *(base / p for p in a.read_json(end)['logs']))}
            for path in removed:
                path.unlink()
            with patch.object(a.time, 'time', return_value=request['expires_at'] + 2) as clock:
                reply = json.loads(a.queued_run(ident))
                self.assertNotEqual(reply['id'], expired['id'])
                self.assertEqual(reply['state'], 'reconcile')
                self.assertEqual(a.administrative_status(ident), 'reconcile')
                with a.deployment_queue() as queue:
                    current = queue.lookup('id', reply['id'])
                    self.assertEqual(queue.lookup('id', expired['id'])['precheck_closure_sha256'],
                                     expired['precheck_closure_sha256'])
                for path, body in removed.items():
                    a.write_new(path, body)
                clock.return_value = current['expires'] + 1
                with a.exclusive(clock.return_value + 10), a.deployment_queue() as queue:
                    queue.refresh()
                    self.assertEqual(queue.lookup('id', reply['id'])['state'], 'expired')
            self.assertEqual(self.fixture.sent, [request])
            self.assertEqual(self.fixture.ran, ['controller-precheck', 'controller-precheck'])

    def test_expired_approval_without_ready_stays_in_reconciliation(self):
        program, _, reviewed, final = self.successor_drafts()
        with (self.synthetic_controller_images(program), patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            ident = self.prepare(self.correction(reviewed, final))
            base = a.STATE / ident
            request = a.ask(ident)
            self.assertFalse(a.controller_precheck_artifacts(base))
            with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
                self.assertEqual(a.administrative_status(ident), 'reconcile')
                result = json.loads(a.queued_run(ident))
                self.assertEqual(result['state'], 'reconcile')
                self.assertEqual(result['receipt']['reason'], a.PRECHECK_UNPROVEN)
            self.assertFalse(self.fixture.ran)

    def check_deadline_after_precheck_start(self, *, interrupted):
        program, installed, reviewed, final = self.successor_drafts()
        record_operation = a.record_operation

        def after_start(base, name, record):
            record_operation(base, name, record)
            if name.startswith('precheck-') and name.endswith('-start'):
                clock.return_value = request['expires_at'] - 5
                if interrupted:
                    raise KeyboardInterrupt

        with (self.synthetic_controller_images(program),
              patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            ident = self.prepare(self.correction(reviewed, final))
            base, plan = a.load(ident)
            request = a.ask(ident)
            with (patch.object(a.time, 'time', return_value=a.time.time()) as clock,
                  patch.object(a, 'record_operation', side_effect=after_start),
                  patch.object(a, 'ready') as ready):
                if interrupted:
                    with self.assertRaises(KeyboardInterrupt):
                        a.apply(ident, request)
                else:
                    with self.assertRaisesRegex(ValueError, 'request_expired'):
                        a.apply(ident, request)
                ready.assert_not_called()
                job, = a.controller_precheck_jobs(base)
                with a.exclusive(clock.return_value + 10), a.deployment_queue() as queue:
                    following = queue.enqueue('admin', '9' * 32, '8' * 64, '7' * 64, job['resources'])
                    self.assertEqual((following['state'], following['position']), ('waiting', 2))
                    clock.return_value = max(job['expires'], request['expires_at']) + 1
                    queue.refresh()
                    closed = queue.lookup('id', job['id'])
                    following = queue.public(queue.lookup('id', following['id']))
                if interrupted:
                    self.assertEqual(closed['state'], 'reconcile')
                    self.assertNotIn('precheck_closure_sha256', closed)
                    self.assertFalse(list(base.glob('precheck-*-end.json')))
                    self.assertEqual((following['state'], following['position']), ('waiting', 2))
                    self.assertEqual(a.administrative_status(ident), 'reconcile')
                else:
                    self.assertEqual(closed['state'], 'expired')
                    self.assertEqual((closed['events'][-1]['reason'], closed['events'][-1]['effect']),
                                     (a.CONTROLLER_PRECHECK_CLOSED, 'not_started'))
                    history = a.verified_controller_prechecks(base, plan, clock.return_value, [closed])
                    (_, end, _), = history
                    self.assertEqual((end['result'], end['at'], end['logs']),
                                     ('not_started', request['expires_at'] - 5, {}))
                    self.assertEqual(closed['precheck_closure_sha256'], a.precheck_closure_digest(closed, history))
                    self.assertEqual((following['state'], following['position']), ('offered', 1))
                self.assertFalse((base / 'attempt.json').exists() or list(base.glob('*.log')) or self.fixture.ran)
                self.assertEqual((base / 'backup/0').read_bytes(), installed)
                self.assertEqual(program.read_bytes(), installed)

    def test_expiry_after_precheck_start_closes_without_launching_ready(self):
        self.check_deadline_after_precheck_start(interrupted=False)

    def test_interruption_at_precheck_deadline_leaves_the_turn_in_reconciliation(self):
        self.check_deadline_after_precheck_start(interrupted=True)

    def check_renewed_controller_decline(self, *, linked):
        program, installed, reviewed, final = self.successor_drafts()
        with (self.synthetic_controller_images(program), patch.object(a, 'execute', EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd),
              patch.object(a, 'PRECHECK_RETRY', 0)):
            ident = self.prepare(self.correction(reviewed, final))
            base = a.STATE / ident
            first = a.ask(ident)
            self.fixture.codes['controller-precheck'] = 1
            with self.assertRaisesRegex(ValueError, 'precheck_failed'):
                a.apply(ident, first)
            old, = a.controller_precheck_jobs(base)
            with patch.object(a.time, 'time', return_value=max(first['expires_at'], old['expires']) + 1):
                with a.deployment_queue() as queue:
                    queue.refresh()
                    history = queue.lookup('id', old['id'])
                self.assertEqual(history['state'], 'expired')
                artifacts = {path: path.read_bytes() for path in
                             (*base.glob('precheck-*'), *base.glob('controller-precheck-*.log'))}

                self.fixture.answer = 'declined'
                # The mobile transport captures the real clock at import. Use the
                # same future time as the renewed reservation for this decision.
                with patch.object(fixtures.mobile, 'decide', partial(fixtures.mobile.decide, clock=a.time.time)):
                    second = a.ask(ident)
                self.assertNotEqual(first['operation_id'], second['operation_id'])
                if not linked:
                    vote = a.c.OWNER_STATE / (second['operation_id'] + '.json')
                    vote.write_bytes(a.raw({**a.read_json(vote), 'request_sha256': '0' * 64}))
                with a.deployment_queue() as queue:
                    current, = queue.active()
                    self.assertNotEqual(current['id'], old['id'])
                    self.assertLess(a.time.time(), min(second['expires_at'], current['expires']))
                    following = queue.enqueue('admin', '9' * 32, '8' * 64, '7' * 64, current['resources'])
                    current = queue.lookup('id', current['id'])
                    archived = queue.lookup('id', old['id'])
                    self.assertEqual({**archived, 'authority': history['authority']}, history)
                if linked:
                    self.assertEqual((current['state'], current['events'][-1]['reason']),
                                     ('cancelled', 'administrative_declined_without_effect'))
                    self.assertEqual((following['state'], following['position']), ('offered', 1))
                    self.assertEqual(a.administrative_status(ident), 'declined')
                else:
                    self.assertEqual((current['state'], current['events'][-1]['reason']),
                                     ('reconcile', a.PRECHECK_UNPROVEN))
                    self.assertEqual((following['state'], following['position']), ('waiting', 2))
                    self.assertEqual(a.administrative_status(ident), 'reconcile')
                self.assertEqual({path: path.read_bytes() for path in artifacts}, artifacts)
                self.assertFalse((base / 'attempt.json').exists())
                self.assertEqual(program.read_bytes(), installed)

    def test_authenticated_decline_releases_the_renewed_controller_reservation(self):
        self.check_renewed_controller_decline(linked=True)

    def test_unbound_decline_keeps_the_renewed_controller_reservation_in_reconciliation(self):
        self.check_renewed_controller_decline(linked=False)

    def test_ready_is_revalidated_on_resume_and_preserves_each_run(self):
        program, installed, reviewed, final = self.successor_drafts()
        executions = iter([(1, b'not yet\n'), (0, b'ready\n')])
        dependency = program.parent / 'fixture-ready'
        dependency.touch()
        fixture = final['scripts'][a.PRECHECK]
        path = self.src / fixture['source']
        body = path.read_bytes() + f'test -f "{dependency}"\n'.encode()
        path.write_bytes(body)
        fixture['sha256'] = a.sha(body)
        place = a.place

        def place_fixture(path, body, entry, expected):
            return place(path, body, [*entry[:2], *fixtures.ME], [*expected[:2], *fixtures.ME])

        def manager(*args, **options):
            if args[0] == '/usr/bin/systemd-run' and a.unit(base, a.PRECHECK) in args:
                code, output = next(executions, (0, b'ready again\n') if dependency.exists()
                                    else (1, b'dependency gone\n'))
                return subprocess.CompletedProcess(args, code, output)
            return self.controller_systemd(*args, **options)

        with (self.synthetic_controller_images(program), patch.object(a, 'execute', EXECUTE),
              patch.object(a, 'systemd', side_effect=manager), patch.object(a.time, 'sleep') as pause):
            ident = self.prepare(self.correction(reviewed, final))
            base = a.STATE / ident
            request = a.ask(ident)
            # Interruption after ready is fully witnessed and before the attempt.
            with patch.object(a, 'commit_stage', side_effect=OSError('interrupted before attempt')):
                with self.assertRaisesRegex(OSError, 'interrupted before attempt'):
                    a.apply(ident, request)
            pause.assert_called_once_with(a.PRECHECK_PAUSE)
            history = a.verified_controller_prechecks(base, a.load(ident)[1], a.time.time(),
                                                      a.controller_precheck_jobs(base))
            (start, end, owner), = history
            self.assertEqual(owner, request)
            self.assertEqual(end['result'], 'passed')
            self.assertEqual(set(end['logs'].values()), {a.sha(b'not yet\n'), a.sha(b'ready\n')})
            self.assertEqual((base / 'backup/0').read_bytes(), installed)
            self.assertFalse((base / 'attempt.json').exists())
            self.assertEqual(a.administrative_status(ident), 'waiting_owner:approved')
            dependency.unlink()
            with patch.object(a, 'PRECHECK_RETRY', 0):
                with self.assertRaisesRegex(a.AdministrativeQueueRefused, 'precheck_failed') as failure:
                    a.queued_run(ident)
            self.assertEqual(failure.exception.receipt['id'], start['queue_id'])
            self.assertEqual(failure.exception.receipt['state'], 'admin')
            job, = a.controller_precheck_jobs(base)
            self.assertNotIn('controller_attempt_sha256', job)
            self.assertFalse((base / 'attempt.json').exists())
            self.assertEqual(program.read_bytes(), installed)

            history = a.verified_controller_prechecks(base, a.load(ident)[1], a.time.time(), [job])
            failed, = [row for row in history if row[1]['result'] == 'failed']
            self.assertEqual(set(failed[1]['logs'].values()), {a.sha(b'dependency gone\n')})
            self.assertIn((start, end, owner), history)
            self.assertTrue(all(run['queue_id'] == job['id'] and vote == request for run, _, vote in history))
            dependency.touch()
            with patch.object(a, 'place', place_fixture):
                self.assertEqual(a.queued_run(ident), 'applied')
            self.assertEqual(a.read_attempt(base)['operation_id'], request['operation_id'])
            self.assertEqual(len(list(base.glob('precheck-*-start.json'))), 3)
            self.assertEqual(a.requests(base), [request])
            self.assertEqual(self.fixture.sent, [request])
            job, = a.controller_precheck_jobs(base)
            self.assertEqual(len(job['precheck_runs']), 3)
            for run, outcome, _ in history:
                self.assertEqual(job['precheck_runs'][run['run_id']], {
                    'start_sha256': a.digest(run), 'end_sha256': a.digest(outcome)})

    def test_expiry_after_intent_closes_only_with_complete_evidence(self):
        program, installed, reviewed, final = self.successor_drafts()
        change = a.controller_reservation_change

        @contextmanager
        def expire_after_intent(base, plan, reservation):
            with change(base, plan, reservation) as job:
                had_intent = 'controller_attempt_sha256' in job
                yield job
            if not had_intent and 'controller_attempt_sha256' in job:
                clock.return_value = request['expires_at'] - 5

        with (self.synthetic_controller_images(program), patch.object(a, 'execute', EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            ident = self.prepare(self.correction(reviewed, final))
            base = a.STATE / ident
            request = a.ask(ident)
            with (patch.object(a.time, 'time', return_value=a.time.time()) as clock,
                  patch.object(a, 'controller_reservation_change', expire_after_intent)):
                with self.assertRaisesRegex(ValueError, 'request_expired'):
                    a.apply(ident, request)
                artifacts = {path: path.read_bytes() for path in (
                    base / 'backup/0', *base.glob('precheck-*'), *base.glob('controller-precheck-*.log'),
                    *base.glob('requests/*.json'))}
                self.assertEqual(artifacts[base / 'backup/0'], installed)
                self.assertFalse((base / 'attempt.json').exists() or (base / 'result.json').exists())
                job, = a.controller_precheck_jobs(base)
                proof = job['controller_attempt_expiry']
                self.assertEqual(proof['attempt']['operation_id'], request['operation_id'])
                self.assertEqual(proof['at'], request['expires_at'] - 5)
                self.assertEqual(a.digest(proof['attempt']), job['controller_attempt_sha256'])
                clock.return_value = request['expires_at'] + 1
                with a.exclusive(clock.return_value + 10), a.deployment_queue() as queue:
                    with queue.change():
                        del job['controller_attempt_expiry']
                        queue.store(job)
                    queue.refresh()
                    blocked = queue.lookup('id', job['id'])
                    self.assertEqual(blocked['state'], 'reconcile')
                    with queue.change():
                        blocked['controller_attempt_expiry'] = proof
                        queue.store(blocked)
                    queue.refresh()
                closed, = a.controller_precheck_jobs(base)
                self.assertEqual((closed['id'], closed['state']), (job['id'], 'expired'))
                self.assertEqual((closed['events'][-1]['reason'], closed['events'][-1]['effect']),
                                 (a.CONTROLLER_PRECHECK_CLOSED, 'not_started'))
                self.assertEqual(closed['controller_attempt_expiry'], proof)
                self.assertEqual(closed['controller_attempt_sha256'], job['controller_attempt_sha256'])
                self.assertEqual(closed['precheck_runs'], job['precheck_runs'])
                self.assertEqual({path: path.read_bytes() for path in artifacts}, artifacts)
                self.assertEqual(a.administrative_status(ident), 'prepared')
                self.fixture.answer = None
                renewed = a.ask(ident)
                self.assertNotEqual(renewed['operation_id'], request['operation_id'])
                with a.deployment_queue() as queue:
                    current, = queue.active()
                    self.assertEqual(current['plan_id'], ident)
                    self.assertNotEqual(current['id'], closed['id'])
            self.assertEqual(self.fixture.ran, ['controller-precheck'])
            self.assertEqual(program.read_bytes(), installed)

    def test_interruption_after_intent_keeps_reservation_in_reconciliation_past_expiry(self):
        program, installed, reviewed, final = self.successor_drafts()
        change = a.controller_reservation_change

        @contextmanager
        def interrupted(base, plan, reservation):
            with change(base, plan, reservation) as job:
                yield job
            if 'controller_attempt_sha256' in job:
                raise OSError('interrupted after saving the intent')

        with (self.synthetic_controller_images(program), patch.object(a, 'execute', EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            ident = self.prepare(self.correction(reviewed, final))
            base = a.STATE / ident
            request = a.ask(ident)
            with patch.object(a, 'controller_reservation_change', interrupted):
                with self.assertRaisesRegex(OSError, 'interrupted after saving the intent'):
                    a.apply(ident, request)
            job, = a.controller_precheck_jobs(base)
            self.assertNotIn('controller_attempt_expiry', job)
            self.assertFalse((base / 'attempt.json').exists())
            with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
                self.assertEqual(a.administrative_status(ident), 'reconcile')
                reply = json.loads(a.queued_run(ident))
                self.assertEqual((reply['id'], reply['state']), (job['id'], 'reconcile'))
                self.assertEqual(reply['receipt']['reason'], 'administrative_attempt_unresolved')
                with self.assertRaisesRegex(ValueError, a.PRECHECK_UNPROVEN):
                    a.queued_followup('rollback', ident)
            self.assertEqual(program.read_bytes(), installed)
            self.assertEqual(self.fixture.ran, ['controller-precheck'])

    def test_only_the_authenticated_applied_request_stops_blocking_a_compatible_successor(self):
        ident = self.prepare()
        self.assertEqual(a.queued_run(ident), 'applied')
        self.assertEqual(a.administrative_receipt(ident), a.receipt(ident))
        base = a.STATE / ident
        request, = a.requests(base)
        operation = request['operation_id'] + '.json'
        program, _, reviewed, final = self.successor_drafts()
        with self.synthetic_controller_images(program):
            successor = self.prepare(self.correction(reviewed, final, delivery='e', evidence=30))
            next_base, next_plan = a.load(successor)
            now = a.time.time()
            self.assertLess(now, request['expires_at'])
            with a.exclusive(now + 10), a.house_lock(now + 10):
                # A completed reservation from before the attempt journal is still readable.
                a.check_controller_transition(next_base, next_plan)
                attempt_file = base / 'attempt.json'
                attempt_body = attempt_file.read_bytes()
                attempt = a.read_attempt(base)
                result = a.read_result(base, attempt)
                with a.deployment_queue() as queue, queue.change():
                    job, = a.controller_precheck_jobs(base)
                    self.assertNotIn('controller_attempt_sha256', job)
                    job['controller_attempt_sha256'] = a.digest(attempt)
                    queue.store(job)
                a.check_controller_transition(next_base, next_plan)

                other_at = math.nextafter(attempt['at'], request['expires_at'])
                self.assertLess(attempt['at'], other_at)
                self.assertLess(other_at, request['expires_at'] - 5)
                self.assertLessEqual(other_at, result['at'])
                attempt_file.write_bytes(a.raw({**attempt, 'at': other_at}))
                self.assertEqual(a.outcome(base), 'applied')
                with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                    a.check_controller_transition(next_base, next_plan)
                attempt_file.write_bytes(attempt_body)
                a.check_controller_transition(next_base, next_plan)

                for path, changes in (
                    (a.REQUESTS / operation, {'uid': fixtures.ME[0] + 1}),
                    (a.c.OWNER_STATE / operation, {'identity_sha256': '0' * 64}),
                    (base / 'result.json', {'program_sha256': '0' * 64}),
                ):
                    with self.subTest(artifact=path.name):
                        body = path.read_bytes()
                        path.write_bytes(a.raw({**a.read_json(path), **changes}))
                        with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                            a.check_controller_transition(next_base, next_plan)
                        path.write_bytes(body)
                result_file = base / 'result.json'
                for path in (attempt_file, result_file):
                    path.write_bytes(a.raw({**a.read_json(path), 'program_sha256': '0' * 64}))
                self.assertEqual(a.outcome(base), 'applied')
                with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                    a.check_controller_transition(next_base, next_plan)
                for path in (attempt_file, result_file):
                    path.write_bytes(a.raw({**a.read_json(path), 'program_sha256': a.LOADED_PROGRAM_SHA256}))
                _, plan = a.load(ident)
                summary, facts = a.notice(plan)
                other_request = a.send(base, plan['domain'], a.level(plan), summary, a.binding(plan), facts)
                self.assertNotEqual(other_request['operation_id'], request['operation_id'])
                with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                    a.check_controller_transition(next_base, next_plan)

    def test_controller_acceptance_requires_its_reserved_attempt_and_reports_reconciliation(self):
        program, _, reviewed, final = self.successor_drafts()
        place = a.place

        def place_fixture(path, body, entry, expected):
            return place(path, body, [*entry[:2], *fixtures.ME], [*expected[:2], *fixtures.ME])

        with (self.synthetic_controller_images(program), patch.object(a, 'execute', EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd),
              patch.object(a, 'place', side_effect=place_fixture)):
            ident = self.prepare(self.correction(reviewed, final))
            self.assertEqual(a.queued_run(ident), 'applied')
            base = a.STATE / ident
            job, = a.controller_precheck_jobs(base)
            self.assertEqual(job['state'], 'completed')
            expected = json.loads(a.administrative_receipt(ident))
            self.assertEqual(expected['result'], 'applied')
            self.assertEqual(a.administrative_status(ident), 'applied')
            self.assertIsNotNone(expected['owner_exception'])
            self.assertTrue(expected['afterimage'])

            after = program.read_bytes() + b'\n# Another successor fixture.\n'
            (self.src / 'admin_approval.py').write_bytes(after)
            before = a.live(program)
            draft = {**reviewed, 'files': [{**reviewed['files'][0], 'before': before}]}
            correction = {**final, 'files': [
                {**final['files'][0], 'before': before, 'after': [a.sha(after), *before[1:]]}]}
            with patch.multiple(a, __file__=str(program), LOADED_PROGRAM_SHA256=before[0]):
                next_ident = self.prepare(self.correction(draft, correction, delivery='e', evidence=30))
                next_base, next_plan = a.load(next_ident)
                now = a.time.time()
                with a.exclusive(now + 10), a.house_lock(now + 10), a.deployment_queue() as queue:
                    a.check_controller_transition(next_base, next_plan)
                    for field, value in (('plan_id', None), ('controller_attempt_sha256', '0' * 64)):
                        with self.subTest(field=field):
                            with queue.change():
                                queue.store({**job, field: value})
                            self.assertEqual(a.administrative_status(ident), 'reconcile')
                            self.assertEqual(json.loads(a.administrative_receipt(ident)),
                                             {**expected, 'result': 'reconcile'})
                            with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                                a.check_controller_transition(next_base, next_plan)
                            with queue.change():
                                queue.store(job)
                    a.check_controller_transition(next_base, next_plan)

    def test_public_receipt_reads_0726_controller_records_without_a_journal(self):
        program, installed, reviewed, final = self.successor_drafts()
        with (self.synthetic_controller_images(program),
              patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            ident = self.prepare(self.correction(reviewed, final))
            base, plan = a.load(ident)
            request = a.ask(ident)
            program_sha = a.sha(installed)
            attempt = {'operation_id': request['operation_id'], 'at': a.time.time(),
                       'program_sha256': program_sha, 'owner_exception': a.exception_acceptance(plan, request)}
            # Materialize the pre-journal layout written by 0726 for a successful swap.
            a.write_new(base / 'precheck-start', b'')
            a.write_new(base / 'controller-precheck-01234567.log', b'')
            a.write_new(base / 'backup/0', installed)
            a.record_operation(base, 'attempt', attempt)
            item, = plan['files']
            program.write_bytes(a.sealed(base, item['source'], item['after'][0]))
            a.write_new(base / 'controller-check-01234567.log', b'')
            a.record_operation(base, 'result', {'result': 'applied', 'reason': None,
                                                'at': a.time.time(), 'program_sha256': program_sha})
            with a.deployment_queue() as queue:
                queue.refresh()
                job, = a.controller_precheck_jobs(base)
                self.assertEqual(job['state'], 'completed')
                self.assertNotIn('controller_attempt_sha256', job)
            self.assertEqual(a.administrative_status(ident), 'applied')
            public = a.administrative_receipt(ident)
            self.assertEqual(public, a.receipt(ident))
            self.assertEqual(json.loads(public)['owner_exception'], attempt['owner_exception'])

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_three_successive_controller_swaps_with_original_votes_still_live(self):
        program, installed, reviewed, final = self.successor_drafts()
        swaps = []
        with (patch.multiple(a, PROGRAM=program, __file__=str(program)),
              patch.object(a, 'execute', EXECUTE), patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            for n, delivery in enumerate('def'):
                prior = program.read_bytes()
                destination = installed + f'\n# Successor {n}.\n'.encode()
                (self.src / 'admin_approval.py').write_bytes(destination)
                check_path = self.src / 'controller-check.sh'
                check_path.write_bytes(f'test -r "{program}" # Successor {n}\n'.encode())
                check = {**final['scripts']['check'], 'sha256': a.sha(check_path.read_bytes())}
                scripts = {**final['scripts'], 'check': check}
                before = a.live(program)
                reviewed_file, = reviewed['files']
                draft = {**reviewed, 'scripts': scripts, 'files': [{**reviewed_file, 'before': before}]}
                corrected = {**final, 'scripts': scripts, 'files': [
                    {**reviewed_file, 'before': before, 'after': [a.sha(destination), 0o644, 0, 0]}]}
                with patch.object(a, 'LOADED_PROGRAM_SHA256', a.sha(prior)):
                    ident = self.prepare(self.correction(draft, corrected, delivery=delivery, evidence=10 + 10 * n))
                    if n == 2:
                        first, original, original_request = swaps[0]
                        first_base = a.STATE / first
                        self.assertEqual(a.status(first), 'superseded')
                        self.assertLess(a.time.time(), original_request['expires_at'])
                        second_result = a.STATE / swaps[1][0] / 'result.json'
                        saved = second_result.read_bytes()
                        second_result.write_bytes(a.raw({**a.read_json(second_result), 'program_sha256': '0' * 64}))
                        with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                            a.ask(ident)
                        second_result.write_bytes(saved)

                        self.fixture.answer = None
                        summary, scope = a.notice(original)
                        extra = a.send(first_base, original['domain'], a.level(original), summary, a.binding(original), scope)
                        with self.assertRaisesRegex(ValueError, 'request_already_active'):
                            a.ask(ident)
                        with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                            a.check_controller_transition(*a.load(ident))
                        self.fixture.answer = 'declined'
                        self.fixture.push(extra)
                        vote = a.c.OWNER_STATE / (extra['operation_id'] + '.json')
                        genuine = vote.read_bytes()
                        vote.write_bytes(a.raw({**a.read_json(vote), 'request_sha256': '0' * 64}))
                        with self.assertRaisesRegex(ValueError, 'request_already_active'):
                            a.ask(ident)
                        vote.write_bytes(genuine)
                        self.fixture.answer = 'approved'

                    self.assertEqual(a.queued_run(ident), 'applied')
                    base, plan = a.load(ident)
                    request, = a.requests(base)
                    swaps.append((ident, plan, request))
                    self.assertEqual((base / 'backup/0').read_bytes(), prior)
                    self.assertEqual(program.read_bytes(), destination)

            first, second, third = [ident for ident, _, _ in swaps]
            self.assertTrue(all(a.time.time() < request['expires_at'] for _, _, request in swaps))
            self.assertEqual(json.loads(a.receipt(first))['successors'][str(program)], [second, third])
            self.assertEqual(json.loads(a.receipt(second))['successors'][str(program)], [third])
            with patch.object(a, 'LOADED_PROGRAM_SHA256', a.sha(program.read_bytes())):
                self.assertEqual(a.queued_followup('rollback', third), 'rolled_back')
            self.assertEqual(program.read_bytes(), (a.STATE / third / 'backup/0').read_bytes())
            self.assertEqual(a.status(second), 'applied')
            self.assertEqual(json.loads(a.receipt(first))['successors'][str(program)], [second])

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_previous_controller_reads_after_the_exact_return(self):
        source = os.environ.get('ADMIN_APPROVAL_INSTALLED_FIXTURE')
        if not source:
            self.skipTest('requires the separately supplied installed controller fixture')
        previous_source = Path(source)
        program, _, reviewed, final = self.successor_drafts()
        prior = previous_source.read_bytes()
        program.write_bytes(prior)
        for draft in (reviewed, final):
            draft['files'][0]['before'] = a.live(program)
        with (patch.multiple(a, PROGRAM=program, __file__=str(program), LOADED_PROGRAM_SHA256=a.sha(prior)),
              patch.object(a, 'execute', EXECUTE), patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            ident = self.prepare(self.correction(reviewed, final))
            self.assertEqual(a.queued_run(ident), 'applied')
            with patch.object(a, 'LOADED_PROGRAM_SHA256', a.sha(program.read_bytes())):
                self.assertTrue(a.supports_nodered_migration(prior))
                self.assertEqual(a.queued_followup('rollback', ident), 'rolled_back')
        self.assertEqual(program.read_bytes(), prior)

        previous = ModuleType('previous_controller')
        previous.__file__ = str(program)
        with patch.object(sys, 'path', list(sys.path)):
            exec(compile(program.read_bytes(), str(program), 'exec'), vars(previous))
        with patch.multiple(previous, PROGRAM=program, STATE=a.STATE, REQUESTS=a.REQUESTS, ROOTS=a.ROOTS,
                            QUEUE_PROGRAM=a.QUEUE_PROGRAM, QUEUE_ORDER=a.QUEUE_ORDER, responder=a.responder):
            base, _ = previous.load(ident)
            self.assertEqual(previous.status(ident), 'rolled_back')
            proof = json.loads(previous.receipt(ident))
            attempt = previous.read_attempt(base)
            self.assertEqual(proof['result'], 'rolled_back')
            self.assertEqual(proof['attempt']['operation_id'], attempt['operation_id'])
            self.assertEqual(proof['program_sha256'], a.sha(prior))
            self.assertEqual(previous.backup_body(base, 0, final['files'][0]['before']), prior)
            self.assertTrue(previous.verified_rollback(base, attempt, base / 'rollback.json'))

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_controller_successor_only_runs_isolated_checks_after_approval(self):
        program, installed, reviewed, final = self.successor_drafts()
        with patch.object(a, 'PROGRAM', program):
            ident = self.prepare(self.correction(reviewed, final))
            check = a.STATE / ident / 'source/controller-check.sh'
            original_check = check.read_bytes()
            check.write_bytes(b'false\n')
            with self.assertRaisesRegex(ValueError, 'source_changed'):
                a.ask(ident)
            self.assertFalse(self.fixture.sent)
            check.write_bytes(original_check)
            self.fixture.answer = None
            with (patch.object(a, 'execute', side_effect=EXECUTE),
                  patch.object(a, 'systemd', wraps=self.controller_systemd) as systemd):
                request = a.ask(ident)
                self.assertEqual(self.fixture.ran, [])
                probe = systemd.call_args
                self.assertIn(a.unit(a.STATE / ident, 'executor-probe'), probe.args)
                systemd.assert_called_once()
                self.assertEqual(a.ask(ident), request)
                with self.assertRaisesRegex(ValueError, 'not_approved'):
                    a.apply(ident, request)
                self.assertEqual(systemd.call_args_list, [probe])
                self.fixture.answer = 'approved'
                self.fixture.push(request)
                self.assertEqual(a.apply(ident, request), 'applied')
                runs = [call.args for call in systemd.call_args_list[1:] if call.args[0] == '/usr/bin/systemd-run']
                self.assertEqual(len(runs), 2)
                for args, phase in zip(runs, (a.PRECHECK, 'check')):
                    self.assertIn(a.unit(a.STATE / ident, phase), args)
                    self.assertIn('DynamicUser=yes', args)
                    self.assertIn('ProtectSystem=strict', args)
                    self.assertIn('SystemCallFilter=~@network-io io_uring_setup socket:EPERM getpeername:EPERM', args)
                self.assertEqual(a.sha(program.read_bytes()), final['files'][0]['after'][0])
                self.assertEqual(a.rollback(ident), 'rolled_back')
                self.assertEqual(program.read_bytes(), installed)

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_controller_successor_failed_check_restores_exact_backup(self):
        program, installed, reviewed, final = self.successor_drafts()
        with (patch.object(a, 'PROGRAM', program), patch.object(a, 'execute', side_effect=EXECUTE),
              patch.object(a, 'systemd', side_effect=self.controller_systemd)):
            ident = self.prepare(self.correction(reviewed, final))
            self.fixture.codes['controller-check'] = 1
            self.assertEqual(a.queued_run(ident), 'rolled_back')
            self.assertEqual(program.read_bytes(), installed)
            self.assertEqual(json.loads(a.receipt(ident))['reason'], 'check_failed')

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_controller_successor_cannot_admit_itself_from_another_baseline(self):
        program, _, reviewed, final = self.successor_drafts()
        unrelated = b'previous controller outside the loaded runtime\n'
        program.write_bytes(unrelated)
        for draft in (reviewed, final):
            draft['files'][0]['before'] = [a.sha(unrelated), 0o644, 0, 0]
        with patch.object(a, 'PROGRAM', program):
            ident = self.prepare(self.correction(reviewed, final))
            with self.assertRaisesRegex(ValueError, 'controller_image_changed'):
                a.ask(ident)
        self.assertEqual(program.read_bytes(), unrelated)
        self.assertFalse(self.fixture.sent)

    def test_controller_successor_refuses_wrong_shape_source_or_protocol(self):
        program, installed, reviewed, final = self.successor_drafts()
        with patch.object(a, 'PROGRAM', program):
            item, = final['files']
            for changed in (
                    {**final, 'scripts': {a.PRECHECK: final['scripts'][a.PRECHECK]}},
                    {**final, 'files': [{**item, 'source': 'other.py'}]},
                    {**final, 'files': [{**item, 'after': [item['after'][0], 0o600, 0, 0]}]},
                    {**final, 'files': [item, {**item, 'path': str(self.path)}]},
            ):
                with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, 'exception_scope_refused'):
                    self.prepare(self.correction(reviewed, changed))
            incompatible = installed.replace(a.PROTOCOL.encode(), b'incompatible-protocol', 1)
            (self.src / item['source']).write_bytes(incompatible)
            wrong = {**final, 'files': [{**item, 'after': [a.sha(incompatible), 0o644, 0, 0]}]}
            with self.assertRaisesRegex(ValueError, 'controller_incompatible'):
                self.prepare(self.correction(reviewed, wrong))

    def test_acceptance_spent_once_with_complete_history_and_alert(self):
        plan = self.build()
        ident = self.prepare(plan)
        self.assertEqual(ident, self.prepare(plan))
        request = a.ask(ident)
        self.assertEqual(a.ask(ident), request)
        self.assertEqual(len(self.fixture.sent), 1)
        self.assertEqual(request['level'], 'high')
        self.assertEqual(request['confirmation'], 'single_v1')
        self.assertEqual(request['binding_sha256'],
                         canonical_hash([plan, a.c.owner_identities(), a.LOADED_PROGRAM_SHA256]))
        self.assertEqual((self.path.read_bytes(), self.fixture.ran), (b'old\n', []))
        self.assertFalse(json.loads(a.receipt(ident))['owner_override'])
        prompt = fixtures.mobile.prompt(request)
        for text, alert, blockers, scope in (
                (prompt['message'], 'PARECERES DESFAVORÁVEIS', 'Impedimento', 'Alcance'),
                (prompt['translations']['en']['message'], 'UNFAVOURABLE REVIEWS', 'Blocker', 'Scope')):
            positions = [text.index(alert), *(text.index(f'{blockers} {n}.') for n in range(1, 4)),
                         text.index(scope)]
            self.assertEqual(positions, sorted(positions))
            self.assertIn('docs/guide.md', text)
        version = plan['review']['rounds'][-1]['candidate_sha256'][:12]
        self.assertIn(f'Decisão excepcional. Versão {version}. [1]', prompt['message'])
        self.assertIn(f'Exceptional decision. Version {version}. [1]', prompt['translations']['en']['message'])
        shown = []
        fixtures.mobile.terminal_vote(request, lambda text: shown.append(text) or '')
        self.assertIn('Impedimento 3.', shown[0])
        self.assertEqual(a.apply(ident, request), 'applied')
        self.assertEqual((self.path.read_bytes(), self.fixture.ran), (b'new\n', ['exception-check']))
        receipt = json.loads(a.receipt(ident))
        self.assertTrue(receipt['owner_override'])
        self.assertEqual(receipt['review'], plan['review'])
        self.assertEqual(receipt['owner_exception']['request_sha256'], canonical_hash(request))
        self.assertEqual(receipt['owner_exception']['review_sha256'], canonical_hash(plan['review']))
        with self.assertRaisesRegex(ValueError, 'plan_consumed'):
            a.apply(ident, request)

    def test_requires_three_distinct_reviews_from_non_authors_in_order(self):
        with self.assertRaisesRegex(ValueError, 'exception_review_refused'):
            self.prepare(self.build(rounds=2))
        cases = (
            ('reviewer_id', 'a' * 32, 'exception_review_duplicate'),
            ('reviewer_id', f'{100:032x}', 'exception_review_duplicate'),
            ('review_id', f'{10:032x}', 'exception_review_duplicate'),
            ('round', True, 'exception_review_refused'),
            ('previous_sha256', None, 'exception_review_refused'),
            ('verdict', 'approved', 'exception_review_refused'),
        )
        for field, value, reason in cases:
            with self.subTest(field=field):
                plan = self.build()
                plan['review']['rounds'][1][field] = value
                with self.assertRaisesRegex(ValueError, reason):
                    self.prepare(plan)

    def test_final_draft_covers_effect_summary_and_script(self):
        for key, changed in (
                ('reason', 'different'), ('summary', {'pt-BR': 'Outro.', 'en': 'Different.'}), ('scripts', {})):
            with self.subTest(key=key):
                plan = self.build()
                plan[key] = changed
                with self.assertRaisesRegex(ValueError, 'exception_candidate_changed'):
                    self.prepare(plan)

    def relink(self, rounds):
        for i, round_ in enumerate(rounds):
            round_['previous_sha256'] = canonical_hash(rounds[i - 1]) if i else None

    def test_historical_draft_must_match_delivery_and_scope(self):
        plan = self.build()
        review = plan['review']
        first = review['rounds'][0]
        path = self.src / first['draft']['source']
        draft = json.loads(path.read_bytes())
        draft['files'][0]['path'] = str(self.path.with_name('different.md'))
        path.write_bytes(a.raw(draft))
        first['draft']['sha256'] = a.sha(path.read_bytes())
        self.relink(review['rounds'])
        with self.assertRaisesRegex(ValueError, 'exception_candidate_changed'):
            self.prepare(plan)
        first['candidate_sha256'] = canonical_hash(['admin-exception-draft-v1', review['delivery_id'],
                                                     review['author_id'], draft])
        self.relink(review['rounds'])
        with self.assertRaisesRegex(ValueError, 'exception_scope_changed'):
            self.prepare(plan)

    def test_long_notice_points_to_authenticated_complete_inspection(self):
        plan = self.build()
        for round_ in plan['review']['rounds']:
            round_['objections'][0]['en'] = 'X' * 230
        self.relink(plan['review']['rounds'])
        ident = self.prepare(plan)
        key = self.fixture.root / 'reader'
        subprocess.run(['/usr/bin/ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', key], check=True)
        pub = key.with_suffix('.pub')
        allowed = b'owner ' + b' '.join(pub.read_bytes().split()[:2]) + b'\n'
        identities = {**a.c.owner_identities(), 'terminal': a.sha(allowed)}
        self.fixture.answer = None

        def sign(prompt):
            challenge = base64.b64decode(prompt.splitlines()[1])
            signature = subprocess.run(['/usr/bin/ssh-keygen', '-Y', 'sign', '-n', 'admin-inspect-v1', '-f', key],
                                       input=challenge, capture_output=True, check=True).stdout
            return base64.b64encode(signature).decode()

        with (patch.object(a.c, 'owner_identities', return_value=identities),
              patch.object(a, 'TERMINAL_PUBLIC_KEY', pub), patch.object(a.sys.stdin, 'isatty', return_value=True),
              patch.object(a.sys.stdout, 'isatty', return_value=True), patch('builtins.input', side_effect=sign)):
            request = a.ask(ident)
            reference = a.notice_reference(plan)
            self.assertIn(reference, request['facts']['en'])
            self.assertIn('UNFAVOURABLE REVIEWS', request['summary']['en'])
            with self.assertRaisesRegex(ValueError, 'notice_mismatch'):
                a.inspect_notice(ident, '0' * 64)
            output = json.loads(a.inspect_notice(ident, reference))
            self.assertEqual(output['plan'], plan)
            self.assertEqual(len(output['reports']), 3)
            self.assertFalse((a.STATE / ident / 'attempt.json').exists())

    def test_source_names_and_complete_report_bytes_are_sealed(self):
        plan = self.build()
        first = plan['review']['rounds'][0]
        first.update(source='guide.md', sha256=plan['files'][0]['after'][0])
        self.relink(plan['review']['rounds'])
        with self.assertRaisesRegex(ValueError, 'exception_source_duplicate'):
            self.prepare(plan)
        ident = self.prepare()
        folder = a.STATE / ident / 'source'
        (folder / 'report-1.md').write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, 'source_changed'):
            a.ask(ident)

    def test_same_delivery_and_cross_delivery_evidence_cannot_reopen(self):
        self.prepare()
        for fields, reason in (
                (dict(evidence=30), 'exception_delivery_sealed'),
                (dict(delivery='e'), 'exception_review_duplicate')):
            with self.subTest(fields=fields), self.assertRaisesRegex(ValueError, reason):
                self.prepare(self.build(**fields))

    def test_decline_applies_across_evidence_and_to_a_larger_approved_plan(self):
        first = self.prepare()
        self.fixture.answer = 'declined'
        self.assertEqual(a.queued_run(first), 'declined')
        self.assertFalse(json.loads(a.receipt(first))['owner_override'])
        second_plan = self.build(delivery='e', evidence=40, check=False)
        second = self.prepare(second_plan)
        with self.assertRaisesRegex(ValueError, 'plan_declined'):
            a.ask(second)
        hidden = {**second_plan['files'][0], 'source': 'tool.sh'}
        extra = {**hidden, 'path': str(self.path.with_name('extra.md')), 'before': None}
        approved = self.fixture.plan(files=[extra, hidden])
        with self.assertRaisesRegex(ValueError, 'plan_declined'):
            a.ask(approved)
        self.assertEqual(len(self.fixture.sent), 1)

    def test_overlap_does_not_get_another_live_request(self):
        first = self.prepare()
        got = a.ask(first)
        second = self.prepare(self.build(delivery='e', evidence=40))
        with self.assertRaisesRegex(ValueError, 'exception_request_conflict'):
            a.ask(second)
        self.assertEqual(a.ask(first), got)
        self.assertEqual(len(self.fixture.sent), 1)

    def test_decline_releases_requests_and_reservation_only_with_authenticated_vote(self):
        ident = self.prepare()
        self.fixture.answer = 'declined'
        request = a.ask(ident)
        base = a.STATE / ident
        operation = request['operation_id'] + '.json'
        vote = a.c.OWNER_STATE / operation
        envelope = a.REQUESTS / operation
        saved_vote, saved_envelope = vote.read_bytes(), envelope.read_bytes()
        competitor = self.prepare(self.build(delivery='e', evidence=40, after=b'another image\n'))
        unrelated = self.fixture.plan()
        with a.deployment_queue() as queue:
            reserved, = queue.active()
        for artifact, body, damage, displayed in (
                (vote, saved_vote, a.raw({**a.read_json(vote), 'request_sha256': '0' * 64}),
                 'waiting_owner:pending'),
                (envelope, saved_envelope, None,
                 f"waiting_owner:registration_pending_until_{int(request['expires_at'] + 0.999)}")):
            with self.subTest(artifact=artifact.parent.name):
                if damage is None:
                    artifact.unlink()
                else:
                    artifact.write_bytes(damage)
                try:
                    self.assertFalse(a.declined(base))
                    self.assertEqual(a.administrative_status(ident), displayed)
                    with a.deployment_queue() as queue:
                        queue.refresh()
                        current, = queue.active()
                        self.assertEqual((current['id'], current['state']), (reserved['id'], 'admin'))
                    with self.assertRaisesRegex(ValueError, 'exception_request_conflict'):
                        a.ask(competitor)
                    with self.assertRaisesRegex(ValueError, 'request_already_active'):
                        a.ask(unrelated)
                    self.assertFalse(a.requests(a.STATE / competitor) or a.requests(a.STATE / unrelated))
                    self.assertFalse((base / 'attempt.json').exists())
                    self.assertEqual(self.fixture.sent, [request])
                finally:
                    if artifact.exists():
                        artifact.write_bytes(body)
                    else:
                        a.write_new(artifact, body)

        self.assertEqual(a.administrative_status(ident), 'declined')
        with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
            self.assertTrue(a.declined(base))
        with a.deployment_queue() as queue:
            queue.refresh()
            closed = queue.lookup('id', reserved['id'])
            self.assertEqual((closed['state'], closed['events'][-1]['reason']),
                             ('cancelled', 'administrative_declined_without_effect'))
        self.fixture.answer = None
        with self.assertRaisesRegex(ValueError, 'plan_declined'):
            a.ask(competitor)
        opened = a.ask(unrelated)
        self.assertEqual(self.fixture.sent, [request, opened])

    def test_divergence_and_expiry_never_launch_check(self):
        ident = self.prepare()
        self.fixture.answer = None
        request = a.ask(ident)
        with self.assertRaisesRegex(ValueError, 'not_approved'):
            a.apply(ident, request)
        self.fixture.answer = 'approved'
        self.fixture.push(request)
        with self.assertRaisesRegex(ValueError, 'plan_changed'):
            a.apply(ident, {**request, 'summary': {'pt-BR': 'Outro.', 'en': 'Different.'}})
        self.path.write_bytes(b'concurrent\n')
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.apply(ident, request)
        with patch.object(a.time, 'time', return_value=request['expires_at']):
            with self.assertRaisesRegex(ValueError, 'owner_response_invalid|request_expired'):
                a.apply(ident, request)
        self.assertEqual(self.fixture.ran, [])
        self.assertFalse((a.STATE / ident / 'attempt.json').exists())

    def test_only_the_enrolled_terminal_identity_can_approve(self):
        self.fixture.answer = None
        terminal = b'fictional terminal binding'
        enrolled = {**a.c.owner_identities(), 'terminal': a.sha(terminal)}
        with patch.object(a.c, 'owner_identities', return_value=enrolled):
            ident = self.prepare()
            request = a.ask(ident)
            with patch.object(a, 'binding', return_value=['another controller']):
                self.assertTrue(a.status(ident).startswith('waiting_owner:stale_until_'))
                self.assertIsNone(a.reusable(ident))
            fixtures.mobile.record_decision(request, 'approved', 'terminal', b'unenrolled', ['1' * 64])
            with self.assertRaisesRegex(ValueError, 'owner_response_invalid'):
                a.apply(ident, request)
            (a.c.OWNER_STATE / (request['operation_id'] + '.json')).unlink()
            fixtures.mobile.record_decision(request, 'approved', 'terminal', terminal, ['2' * 64])
            self.assertEqual(a.apply(ident, request), 'applied')
            self.assertTrue(json.loads(a.receipt(ident))['owner_override'])

    def test_check_failure_rolls_back_without_retrying_the_check(self):
        ident = self.prepare()
        self.fixture.codes['exception-check'] = 1
        self.assertEqual(a.queued_run(ident), 'rolled_back')
        self.assertTrue(json.loads(a.receipt(ident))['owner_override'])
        self.assertEqual(self.path.read_bytes(), b'old\n')
        self.assertEqual(self.fixture.ran.count('exception-check'), 1)

    def test_interrupted_rollback_reserves_only_affected_resource(self):
        ident = self.prepare()
        self.fixture.codes['exception-check'] = 1
        self.fixture.hooks['exception-check'] = lambda: self.path.write_bytes(b'concurrent\n')
        self.assertEqual(a.queued_run(ident), 'needs_person')
        self.assertEqual(a.status(ident), 'needs_person')
        with a.deployment_queue() as queue:
            jobs = queue.active()
            self.assertEqual([(job['state'], job['resources']) for job in jobs],
                             [('reconcile', ['target:' + a.sha(str(self.path).encode())])])
        tool = self.path.with_name('controller.py')
        with patch.object(a, 'PROGRAM', tool):
            replacement = Path(a.__file__).read_bytes()
            update = self.fixture.plan(domain='access', files=[{'path': str(tool), 'source': 'tool.sh',
                'before': None, 'after': [a.sha(b'new\n'), 0o644, *fixtures.ME]}])
            with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                a.queued_run(update)
            (self.src / 'compatible.py').write_bytes(replacement)
            update = self.fixture.plan(domain='access', files=[{'path': str(tool), 'source': 'compatible.py',
                'before': None, 'after': [a.sha(replacement), 0o644, *fixtures.ME]}])
            self.assertEqual(a.queued_run(update), 'applied')
            marker = a.STATE / ident / 'rollback.json'
            marker.write_bytes(a.raw({'at': a.time.time()}))
            self.assertEqual(a.status(ident), 'uncertain')
            with a.deployment_queue() as queue:
                queue.refresh()
                self.assertTrue(any(row.get('plan_id') == ident and row['state'] == 'reconcile'
                                    for row in queue.active()))
            with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                a.queued_followup('rollback', update)
            marker.unlink()
        self.path.write_bytes((a.STATE / ident / 'backup/0').read_bytes())
        self.assertEqual(a.queued_followup('rollback', ident), 'rolled_back')
        self.assertEqual(self.fixture.ran.count('exception-check'), 1)
        self.assertEqual(json.loads(a.receipt(ident))['review']['verdict'], 'objected')
        self.assertEqual(a.queued_followup('rollback', update), 'rolled_back')

    def test_missing_result_after_attempt_is_uncertain_and_recoverable(self):
        ident = self.prepare()
        request = a.ask(ident)
        record = a.record_operation

        def cut(base, name, value):
            if name == 'result':
                raise KeyboardInterrupt
            record(base, name, value)

        with patch.object(a, 'record_operation', side_effect=cut), self.assertRaises(KeyboardInterrupt):
            a.apply(ident, request)
        self.assertEqual(a.status(ident), 'uncertain')
        receipt = json.loads(a.receipt(ident))
        self.assertEqual((receipt['result'], receipt['owner_override']), ('uncertain', True))
        self.assertEqual(a.queued_followup('rollback', ident), 'rolled_back')
        self.assertEqual(self.path.read_bytes(), b'old\n')

    def test_protects_control_targets_and_requires_declared_service_scope(self):
        cases = (
            ('operation', {'name': 'sudo-mode'}, 'request_scope_refused'),
            ('script_targets', [str(self.path)], 'script_target_scope_invalid'),
            ('risk', 'medium', 'exception_scope_refused'),
            ('schema', 1, 'request_scope_refused'),
        )
        for key, value, reason in cases:
            plan = self.build()
            plan[key] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, reason):
                self.prepare(plan)
        plan = self.build()
        plan['domain'] = 'access'
        for path in (a.PROGRAM, a.RELEASE_DIR, a.HOUSE / 'nodered/another-file'):
            with self.subTest(path=path), patch.object(a, 'ROOTS', (*a.ROOTS, Path('/usr/local/lib'))):
                plan['files'][0]['path'] = str(path)
                with self.assertRaisesRegex(ValueError, 'exception_scope_refused'):
                    self.prepare(plan)
        for path in (a.PROGRAM, a.RELEASE_DIR, a.HOUSE / 'nodered/another-file'):
            draft = self.service_draft(target=path)
            with self.subTest(script_target=path), patch.object(a, 'ROOTS', (*a.ROOTS, Path('/usr/local/lib'))):
                with self.assertRaisesRegex(ValueError, 'exception_scope_refused'):
                    self.prepare(self.build(drafts=[draft] * 3))
        draft = self.service_draft()
        del draft['script_targets']
        with self.assertRaisesRegex(ValueError, 'exception_scope_refused'):
            self.prepare(self.build(drafts=[draft] * 3))

    def test_node_red_root_successor_cannot_use_generic_exception(self):
        # A sealed package can pin its own Python. That proves integrity,
        # while the generic route still has no authority to install those bytes.
        policy = a.ADMIN / 'policy.json'
        coordination = a.ADMIN / 'coordination.py'
        receiver = Path('/usr/local/lib/raspberry-nodered-review/pc/receive.py')
        selector = Path('/usr/local/sbin/raspberry-nodered-dossier')
        unit = Path('/etc/systemd/system/raspberry-nodered-admin@.service')
        old_code, new_code = b'# baseline fixture\n', b'# successor fixture\n'
        def policy_body(body):
            return a.raw({'sources': {'coordination.py': a.sha(body), 'engine.py': a.sha(b'fixed engine')},
                          'engine': {'fixture': 'unchanged'}})
        entries = []
        for path, mode, before, after in (
                (policy, 0o600, policy_body(old_code), policy_body(new_code)),
                (coordination, 0o644, old_code, new_code),
                (receiver, 0o600, old_code, new_code),
                (selector, 0o755, old_code, new_code)):
            (self.src / path.name).write_bytes(after)
            entries.append({'path': str(path), 'source': path.name, 'before': [a.sha(before), mode, 0, 0],
                            'after': [a.sha(after), mode, 0, 0]})
        draft = self.service_draft(target=unit, files=entries)
        with patch.multiple(a, NODERED_DOSSIER=selector, ROOTS=(*a.ROOTS, Path('/usr/local/lib'),
                                                               Path('/usr/local/sbin'), unit.parent)):
            for reviewed in (draft, {**draft, 'files': []}, {**draft, 'scripts': {}}):
                if not reviewed['scripts']:
                    reviewed.pop('script_targets')
                with self.subTest(files=len(reviewed['files']), scripts=bool(reviewed['scripts'])):
                    final = {**reviewed, 'reason': 'Correção depois da terceira negativa'}
                    with self.assertRaisesRegex(ValueError, 'exception_scope_refused'):
                        self.prepare(self.correction(reviewed, final))
        self.assertEqual(list(a.STATE.iterdir()), [])
        self.assertEqual(list(a.REQUESTS.iterdir()), [])
        self.assertEqual((self.fixture.sent, self.fixture.ran), ([], []))

    def nodered_migration_fixture(self):
        root = self.fixture.house
        self.enterContext(patch.multiple(a, ADMIN=root / 'usr/local/lib/raspberry-nodered-admin',
                                        NODERED_RECEIVER=root / 'usr/local/lib/raspberry-nodered-review/pc/receive.py',
                                        NODERED_DOSSIER=root / 'usr/local/sbin/raspberry-nodered-dossier',
                                        NODERED_TEMPLATE=root / 'etc/systemd/system/raspberry-nodered-admin@.service'))
        # Quoting makes the literal anchors complete synthetic Python inputs.
        before = {role: b"'''\n" + b'\n'.join(old for old, _ in edits) + b"'''\n"
                  for role, edits in a.NODERED_OBJECTION_EDITS.items()}
        before['policy'] = a.raw({'engine': {'strict': True}, 'sources': {'engine.py': a.sha(b'engine'),
                                 'coordination.py': a.sha(before['coordination'])}})
        before['unit'] = (f'[Service]\nExecStart=/usr/bin/python3 -I -S -B {a.ADMIN / "bootstrap.py"} '
                          f'{a.sha(before["policy"])}\n').encode()
        after = a.nodered_migration_images(before)
        entries = []
        image_pins = {}
        for role, (path, mode) in {**a.nodered_migration_files(), 'unit': (a.NODERED_TEMPLATE, 0o644)}.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(before[role])
            path.chmod(mode)
            name = 'raspberry-nodered-admin-template.service' if role == 'unit' else path.name
            image = [str(path), name, mode, a.sha(before[role]), a.sha(after[role])]
            image_pins[role] = canonical_hash(['casa-admin-native-migration-v1', 'image', image])
            if role != 'unit':
                (self.src / path.name).write_bytes(after[role])
                entries.append(dict(path=str(path), source=path.name, before=[a.sha(before[role]), mode, 0, 0],
                                    after=[a.sha(after[role]), mode, 0, 0]))
        draft = self.service_draft(target=a.NODERED_TEMPLATE, files=entries)
        scripts = {}
        for phase in draft['scripts']:
            name = f'nodered-{phase}.txt'
            body = f'signed-low-risk-objection-v1 {phase}\n'.encode()
            (self.src / name).write_bytes(body)
            scripts[phase] = dict(source=name, sha256=a.sha(body))
        predecessor = a.sha(b'fixture predecessor')
        predecessor_pin = canonical_hash(['casa-admin-native-migration-v1', 'predecessor', predecessor])
        self.enterContext(patch.multiple(a, NODERED_MIGRATION_IMAGE_PINS=image_pins,
                                        NODERED_MIGRATION_PREDECESSOR_PIN=predecessor_pin))
        reason = f'Fixture controller-effective={a.LOADED_PROGRAM_SHA256} controller-history={predecessor}'
        final = {**draft, 'reason': reason, 'scripts': scripts, 'nodered_migration': dict(kind='signed-low-risk-objection-v1',
                 unit_before_sha256=a.sha(before['unit']), unit_after_sha256=a.sha(after['unit']))}
        return before, after, draft, final

    def test_nodered_migration_derives_only_literal_changes_and_both_pins(self):
        before, after, _, _ = self.nodered_migration_fixture()
        self.assertEqual(a.nodered_migration_images(before), after)
        rollback = after.copy()
        for role, edits in a.NODERED_OBJECTION_EDITS.items():
            for old, new in reversed(edits):
                self.assertEqual(rollback[role].count(new), 1)
                rollback[role] = rollback[role].replace(new, old, 1)
            self.assertEqual(rollback[role], before[role])
        self.assertEqual(json.loads(after['policy']), {'engine': {'strict': True}, 'sources': {
            'engine.py': a.sha(b'engine'), 'coordination.py': a.sha(after['coordination'])}})
        self.assertEqual(after['unit'], before['unit'].replace(a.sha(before['policy']).encode(),
                                                              a.sha(after['policy']).encode()))
        duplicate = before['receiver'] + a.NODERED_OBJECTION_EDITS['receiver'][0][0]
        for role, bad in (('receiver', duplicate), ('selector', b'different source'),
                          ('policy', b'{"sources":{},"sources":{}}'), ('unit', before['unit'] * 2)):
            with self.subTest(role=role), self.assertRaises(ValueError):
                a.nodered_migration_images({**before, role: bad})

    def test_nodered_witness_requires_same_manager_instance_cgroup_and_process_argv(self):
        root = self.fixture.root / 'cgroup'
        folder = root / 'system.slice' / 'system-raspberry-nodered-admin.slice'
        name = a.NODERED_TEMPLATE.name.replace('@.', '@1-2-3.', 1)
        member = folder / name
        member.mkdir(parents=True)
        (member / 'cgroup.procs').write_text('123\n')
        process = a.PROC / '123'
        process.mkdir()
        group = '/' + str(member.relative_to(root))
        (process / 'cgroup').write_text('0::' + group + '\n')
        def stamp(ticks):
            (process / 'stat').write_text('123 (name with spaces and ) inside) S' + ' 0' * 18 + f' {ticks}\n')

        stamp(100)
        pin = '3' * 64
        argv = ['/usr/bin/python3', '-I', '-S', '-B', str(a.ADMIN / 'bootstrap.py'), pin]
        expected = b'\0'.join(part.encode() for part in argv) + b'\0'
        cmdline = process / 'cmdline'
        cmdline.write_bytes(expected)
        values = {'Id': name, 'MainPID': '123', 'InvocationID': '2' * 32, 'ControlGroup': group,
                  'ExecStart': '{ argv[]=' + ' '.join(argv) + ' ; }', 'NeedDaemonReload': 'no',
                  'FragmentPath': str(a.NODERED_TEMPLATE), 'DropInPaths': '', 'ActiveState': 'active'}
        with patch.multiple(a, NODERED_CGROUPS=root, nodered_properties=lambda *_, **__: values.copy()):
            self.assertEqual(a.nodered_instance_image(name, folder, pin),
                             {'unit': name, 'invocation_id': '2' * 32, 'pid': 123})
            with self.assertRaisesRegex(ValueError, 'nodered_instance_unconfirmed'):
                a.nodered_instance_image(name, folder, '4' * 64)
            cmdline.write_bytes(b'(sd-executor)\0')
            with patch.object(a.time, 'sleep', side_effect=lambda _: cmdline.write_bytes(expected)) as pause:
                self.assertEqual(a.nodered_instance_image(name, folder, pin)['pid'], 123)
                pause.assert_called_once()

            def reused_pid(_):
                stamp(101)
                cmdline.write_bytes(expected)

            cmdline.write_bytes(b'(sd-executor)\0')
            with patch.object(a.time, 'sleep', side_effect=reused_pid), self.assertRaisesRegex(
                    ValueError, 'nodered_instance_unconfirmed'):
                a.nodered_instance_image(name, folder, pin)
            with patch.object(a, 'nodered_properties', side_effect=[values, {**values, 'InvocationID': '3' * 32}]), \
                    self.assertRaisesRegex(ValueError, 'nodered_instance_unconfirmed'):
                a.nodered_instance_image(name, folder, pin)
            cmdline.write_bytes(expected + b'--unexpected\0')
            with self.assertRaisesRegex(ValueError, 'nodered_instance_unconfirmed'):
                a.nodered_instance_image(name, folder, pin, deadline=a.time.monotonic() + 0.03)
            cmdline.write_bytes(expected)
            (process / 'cgroup').write_text('0::/foreign.service\n')
            with self.assertRaisesRegex(ValueError, 'nodered_instance_unconfirmed'):
                a.nodered_instance_image(name, folder, pin)

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_nodered_migration_rejects_non_native_phases_and_a_self_pinned_payload(self):
        _, _, draft, final = self.nodered_migration_fixture()
        with self.assertRaisesRegex(ValueError, 'nodered_migration_phase'):
            self.prepare(self.correction(draft, {**final, 'scripts': draft['scripts']}))
        phase = final['scripts']['apply']
        (self.src / 'alias.txt').write_bytes((self.src / phase['source']).read_bytes())
        scripts = {**final['scripts'], 'apply': {**phase, 'source': 'alias.txt'}}
        with self.assertRaisesRegex(ValueError, 'nodered_migration_phase'):
            self.prepare(self.correction(draft, {**final, 'scripts': scripts}))
        changed = {**final, 'nodered_migration': {**final['nodered_migration'], 'unit_after_sha256': '1' * 64}}
        with self.assertRaisesRegex(ValueError, 'nodered_migration_unit'):
            self.prepare(self.correction(draft, changed))
        body = (self.src / 'receive.py').read_bytes() + b'# unexpected but self-pinned change\n'
        (self.src / 'receive.py').write_bytes(body)
        files = [{**item, 'after': [a.sha(body), *item['after'][1:]]} if item['source'] == 'receive.py' else item
                 for item in final['files']]
        with self.assertRaisesRegex(ValueError, 'nodered_migration_image'):
            self.prepare(self.correction(draft, {**final, 'files': files}))
        self.assertEqual((self.fixture.sent, self.fixture.ran), ([], []))

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_nodered_admission_binds_history_and_controllers_without_changing_reads(self):
        _, _, draft, final = self.nodered_migration_fixture()
        plan = self.correction(draft, final)
        review = plan['review']
        history = canonical_hash([review['delivery_id'], review['author_id'], review['rounds']])
        pin = canonical_hash(['casa-admin-native-migration-v1', 'history', history])
        with patch.object(a, 'NODERED_MIGRATION_HISTORY_PIN', pin):
            altered = self.correction(draft, final, delivery='b', evidence=30)
            a.check_exception_sources(self.package, altered)
            with self.assertRaisesRegex(ValueError, 'nodered_migration_history'):
                self.prepare(altered, fixture_pins=False)

            for reason in (final['reason'].replace(a.LOADED_PROGRAM_SHA256, '1' * 64),
                           final['reason'].split('controller-history=')[0] + 'controller-history=' + '2' * 64,
                           final['reason'] + ' controller-effective=' + a.LOADED_PROGRAM_SHA256):
                with self.subTest(reason=reason):
                    altered = self.correction(draft, {**final, 'reason': reason})
                    a.check_exception_sources(self.package, altered)
                    with self.assertRaisesRegex(ValueError, 'nodered_migration_preconditions'):
                        self.prepare(altered, fixture_pins=False)

            plan = self.correction(draft, final)
            policy = a.ADMIN / 'policy.json'
            original = policy.read_bytes()
            policy.write_bytes(original + b' ')
            with self.assertRaisesRegex(ValueError, 'nodered_migration_baseline'):
                self.prepare(plan, fixture_pins=False)
            policy.write_bytes(original)
            ident = self.prepare(plan, fixture_pins=False)
        self.assertEqual(a.load(ident)[1], plan)
        self.assertEqual(self.prepare(plan, fixture_pins=False), ident)

    def nodered_response(self, window):
        result = {'source': 'sealed_nodered_administration_policy', 'observed_at': window['issued_at'],
                'age_seconds': 0, 'collection_error': None, 'host': 'raspberry', 'client_neutral': True,
                'policy_sha256': window['engine_policy_sha256'], 'configured': True, 'activation_confirmed': True,
                'revoked': False, 'execution_blocker': None, 'policy_permission_active': True,
                'allowed_tools': ['nodered_admin_' + name for name in ('read', 'prepare', 'validate', 'preflight',
                                                                    'apply', 'status', 'verify', 'rollback', 'revoke')],
                'interface_confirmations_required': True, 'household_device_testing_authorized': False,
                'fresh_native_preflight_required': True, 'policy_is_not_effect_admission': True,
                **window['policy_response']}
        if window['proof'] == a.NODERED_MCP_PROOF:
            result.update(authority_revocation_record_present=False,
                          revoked_semantics='explicit_authority_revocation_record_only')
        return result

    def nodered_attest_after_socket(self, base, name, value):
        a.write_new(base / (name + '.json'), a.raw(value) + b'\n')
        if name.endswith('-socket'):
            window_name = name.removesuffix('-socket')
            window = a.operation_record(base, window_name)
            response = self.nodered_response(window)
            login = a.PROC / 'self/loginuid'
            login.parent.mkdir(exist_ok=True)
            login.write_text('4294967295\n')
            account = SimpleNamespace(pw_name='fixture-coordinator', pw_uid=1000, pw_gid=1001)
            sudo = {'SUDO_USER': account.pw_name, 'SUDO_UID': '1000', 'SUDO_GID': '1001'}
            output = io.StringIO()
            with (patch.dict(os.environ, sudo), patch.object(a.pwd, 'getpwnam', return_value=account),
                  patch.object(a.sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(a.raw(response)))),
                  redirect_stdout(output)):
                a.main(['attest-mcp', base.name, window_name])
                self.assertEqual(json.loads(output.getvalue())['response_sha256'], a.digest(response))
                self.assertNotIn(account.pw_name, (base / (window_name + '-mcp.json')).read_text())
                with self.assertRaisesRegex(ValueError, 'nodered_mcp_attestation_exists'):
                    a.nodered_attest_mcp(base.name, window_name, a.raw(response))

    def test_nodered_coordinator_requires_coherent_sudo_identity_even_without_audit(self):
        login = a.PROC / 'self/loginuid'
        login.parent.mkdir()
        account = SimpleNamespace(pw_name='fixture-coordinator', pw_uid=1000, pw_gid=1001)
        sudo = {'SUDO_USER': account.pw_name, 'SUDO_UID': '1000', 'SUDO_GID': '1001'}
        with (patch.multiple(a.os, getuid=lambda: 0, geteuid=lambda: 0),
              patch.object(a.pwd, 'getpwnam', return_value=account), patch.dict(os.environ, sudo, clear=True)):
            for value in ('1000', '4294967295'):
                login.write_text(value + '\n')
                self.assertEqual(a.nodered_coordinator_uid(), 1000)
            login.write_text('1002\n')
            with self.assertRaisesRegex(ValueError, 'nodered_coordinator_login_required'):
                a.nodered_coordinator_uid()
            login.unlink()
            self.assertEqual(a.nodered_coordinator_uid(), 1000)
            with patch.dict(os.environ, {}, clear=True), self.assertRaisesRegex(
                    ValueError, 'nodered_coordinator_login_required'):
                a.nodered_coordinator_uid()
            for invalid in ({'SUDO_UID': '0'}, {'SUDO_UID': '1002'}, {'SUDO_GID': '1000'}, {'SUDO_USER': 'different'}):
                with self.subTest(invalid=invalid), patch.dict(os.environ, invalid), self.assertRaisesRegex(
                        ValueError, 'nodered_coordinator_login_required'):
                    a.nodered_coordinator_uid()
            with patch.object(a.os, 'getuid', return_value=1000), self.assertRaisesRegex(ValueError, 'root_required'):
                a.nodered_coordinator_uid()

    def test_nodered_attester_waits_only_for_socket_proof_in_the_live_window(self):
        name = 'nodered-observe-apply-' + '1' * 16
        record = {'observed_at': a.time.time()}
        with (patch.object(a, 'operation_record', side_effect=[None, record]) as read,
              patch.object(a.time, 'sleep') as pause):
            self.assertEqual(a.nodered_wait_socket_proof(a.STATE, name, a.time.time() + 1), record)
            pause.assert_called_once()
            self.assertEqual(read.call_count, 2)
        with self.assertRaisesRegex(ValueError, 'nodered_mcp_socket_proof_pending'):
            a.nodered_wait_socket_proof(a.STATE, name, a.time.time() - 1)
        (a.STATE / (name + '-closed.json')).touch()
        with self.assertRaisesRegex(ValueError, 'nodered_mcp_window_invalid'):
            a.nodered_wait_socket_proof(a.STATE, name, a.time.time() + 1)

    def test_nodered_socket_alone_cannot_confirm_either_phase(self):
        base = a.STATE / ('1' * 32)
        base.mkdir()
        a.record_operation(base, 'attempt', {'fixture': True})
        instance = {'unit': a.NODERED_TEMPLATE.name.replace('@.', '@1-2-3.', 1),
                    'invocation_id': '2' * 32, 'pid': 123}
        for phase in ('apply', 'rollback'):
            states = iter([(1, 0, 4), (1, 0, 5)])
            active = iter([set(), {instance['unit']}])
            with (self.subTest(phase=phase), patch.multiple(a, NODERED_OBSERVE_SECONDS=0.10,
                                                            nodered_root_image=lambda *_: b'policy'),
                  patch.object(a, 'nodered_instance_folder'), patch.object(a, 'nodered_instance_image', return_value=instance),
                  patch.object(a, 'nodered_socket_state', side_effect=lambda: next(states, (1, 0, 5))),
                  patch.object(a, 'nodered_instances', side_effect=lambda _: next(active, set())),
                  self.assertRaisesRegex(ValueError, 'nodered_mcp_attestation_missing')):
                a.nodered_observe(base, phase, a.sha(b'policy'), {}, (1, 0, 4))
            self.assertTrue(list(base.glob(f'nodered-observe-{phase}-*-socket.json')))
            self.assertFalse(list(base.glob(f'nodered-observe-{phase}-*-complete.json')))

    def test_nodered_attestation_rejects_invalid_mcp_result_and_replay(self):
        now = a.time.time()
        window = {'phase': 'apply', 'proof': a.NODERED_MCP_PROOF, 'engine_policy_sha256': '3' * 64,
                  'policy_response': a.nodered_policy_response_fields({'owner_confirmation_v1': {},
                                                                     'standing_maintenance_authorized': True}),
                  'attempt_sha256': '4' * 64, 'issued_at': now, 'expires_at': now + 16}
        socket_proof = {'invocation_id': '2' * 32, 'observed_at': now + 1}
        response = self.nodered_response(window)
        name = 'nodered-observe-apply-' + '1' * 16
        plan = '1' * 32
        record = {'plan_id': plan, 'window': name, 'window_sha256': a.digest(window),
                  'socket_sha256': a.digest(socket_proof), 'uid': 1000, 'at': now + 2,
                  'response': response, 'response_sha256': a.digest(response)}
        a.nodered_check_attestation(record, window, socket_proof, plan, name)
        for bad in ({'policy_sha256': '0' * 64}, {'collection_error': 'failed'}, {'observed_at': now - 1},
                    {'policy_permission_active': False}, {'authority_revocation_record_present': True},
                    {'revoked_semantics': 'unconfirmed'}, {'unknown_field': 'must not persist'}):
            body = {**response, **bad}
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, 'nodered_mcp_response_invalid'):
                a.nodered_check_attestation({**record, 'response': body, 'response_sha256': a.digest(body)},
                                            window, socket_proof, plan, name)
        for bad in ({'phase': 'rollback'}, {'attempt_sha256': '5' * 64}):
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, 'nodered_mcp_attestation_invalid'):
                a.nodered_check_attestation(record, {**window, **bad}, socket_proof, plan, name)
        with self.assertRaisesRegex(ValueError, 'nodered_mcp_attestation_invalid'):
            a.nodered_check_attestation(record, window, {**socket_proof, 'invocation_id': '3' * 32}, plan, name)
        legacy = {**window, 'proof': a.NODERED_MCP_PROOF_V1}
        historical_response = self.nodered_response(legacy)
        a.nodered_check_attestation({**record, 'uid': 0, 'window_sha256': a.digest(legacy),
                                     'response': historical_response, 'response_sha256': a.digest(historical_response)},
                                    legacy, socket_proof, plan, name)

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_nodered_migration_needs_ha_and_observes_apply_and_rollback(self):
        before, after, draft, final = self.nodered_migration_fixture()
        ident = self.prepare(self.correction(draft, final))
        self.fixture.answer = None
        instance = {'unit': a.NODERED_TEMPLATE.name.replace('@.', '@1-2-3.', 1),
                    'invocation_id': '2' * 32, 'pid': 123}
        states = [(1, 0, 4)] * 3 + [(1, 0, 5)] * 3 + [(1, 0, 5)] + [(1, 0, 5)] * 3 + [(1, 0, 6)] * 3
        active = [set(), {instance['unit']}, set(), set(), set()]
        check = lambda images: a.sha(images['policy'])
        read_decision = a.c.read_owner_decision
        terminal = b'synthetic terminal peer'
        identities = {**a.c.owner_identities(), 'terminal': a.sha(terminal)}

        def decision(request, uid, now, audit=None):
            result = read_decision(request, uid, now)
            if audit is not None and result == 'approved':
                audit.update(a.read_json(a.c.OWNER_STATE / (request['operation_id'] + '.json')))
            return result

        with (patch.multiple(a, check_dossier_rounds=lambda *args: None, nodered_quiet=lambda: None,
                             nodered_manager_pin=lambda pin: None, nodered_verify_phase=check,
                             nodered_systemctl=lambda *_: ''),
              patch.object(a.c, 'owner_identities', return_value=identities),
              patch.object(a.c, 'read_owner_decision', side_effect=decision),
              patch.object(a, 'record_operation', side_effect=self.nodered_attest_after_socket),
              patch.object(a, 'nodered_instance_folder'), patch.object(a, 'nodered_instance_image', return_value=instance),
              patch.object(a, 'nodered_socket_state', side_effect=states),
              patch.object(a, 'nodered_instances', side_effect=active * 2)):
            request = a.ask(ident)
            with self.assertRaisesRegex(ValueError, 'not_approved'):
                a.apply(ident, request)
            fixtures.mobile.record_decision(request, 'approved', 'terminal', terminal, ['8' * 64])
            with self.assertRaisesRegex(ValueError, 'nodered_migration_ha_required'):
                a.apply(ident, request)
            self.assertFalse((a.STATE / ident / 'attempt.json').exists())
            self.assertFalse(self.fixture.ran)
            (a.c.OWNER_STATE / (request['operation_id'] + '.json')).unlink()
            self.fixture.answer = 'approved'
            self.fixture.push(request)
            self.assertEqual(a.apply(ident, request), 'applied')
            base = a.STATE / ident
            self.assertEqual(a.NODERED_TEMPLATE.read_bytes(), after['unit'])
            self.assertEqual(a.status(ident), 'applied')
            attempt = a.read_attempt(base)
            late = attempt['at'] + a.DAY + 10
            with patch.object(a.time, 'time', return_value=late), self.assertRaisesRegex(ValueError, 'new_plan_required'):
                a.rollback(ident)
            self.assertFalse((base / 'rollback-started').exists())
            with patch.object(a, 'restore', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
                a.queued_followup('rollback', ident)
            self.assertEqual(a.NODERED_TEMPLATE.read_bytes(), after['unit'])
            program, _, reviewed, candidate = self.successor_drafts()
            with patch.object(a, 'PROGRAM', program):
                update = self.prepare(self.correction(reviewed, candidate, delivery='e', evidence=30))
                update_base, update_plan = a.load(update)
                with self.assertRaisesRegex(ValueError, 'controller_nodered_migration_in_use'):
                    a.check_controller_transition(update_base, update_plan)
                (update_base / 'backup/0').write_bytes(program.read_bytes())
                program.write_bytes((self.src / 'admin_approval.py').read_bytes())
                with self.assertRaisesRegex(ValueError, 'controller_nodered_migration_in_use'):
                    a.check_controller_transition(update_base, update_plan, reverting=True)
            successor = '7' * 64
            with (patch.object(a.time, 'time', return_value=late),
                  patch.object(a, 'LOADED_PROGRAM_SHA256', successor),
                  patch.object(a, 'check_program_unchanged')):
                with patch.object(a, 'nodered_reload_and_observe', side_effect=KeyboardInterrupt), \
                        self.assertRaises(KeyboardInterrupt):
                    a.queued_followup('rollback', ident)
                self.assertEqual(a.NODERED_TEMPLATE.read_bytes(), before['unit'])
                self.assertEqual(a.status(ident), 'uncertain')
                self.assertEqual(a.queued_followup('rollback', ident), 'rolled_back')
            self.assertEqual(a.NODERED_TEMPLATE.read_bytes(), before['unit'])
            self.assertEqual(a.status(ident), 'rolled_back')
            self.assertEqual(len(list(base.glob('nodered-observe-*-complete.json'))), 2)
            receipt = json.loads(a.receipt(ident))
            self.assertEqual(receipt['operation'], a.NODERED_MIGRATION)
            self.assertEqual(set(receipt['phase_proofs']), {'apply', 'rollback'})
            self.assertEqual(receipt['phase_proofs']['apply']['program_sha256'], attempt['program_sha256'])
            self.assertEqual(receipt['phase_proofs']['rollback']['program_sha256'], successor)
            for phase, proof in receipt['phase_proofs'].items():
                attestation = a.operation_record(base, proof['window'] + '-mcp')
                self.assertEqual(proof['response_sha256'], a.digest(attestation['response']))
                self.assertEqual(proof['phase'], phase)
            closure = base / 'rollback.json'
            proof = a.read_json(closure)
            closure.write_bytes(a.raw({**proof, 'nodered_window': receipt['phase_proofs']['apply']['window']}))
            self.assertEqual(a.status(ident), 'uncertain')
            closure.write_bytes(a.raw(proof))
            self.assertEqual(self.fixture.ran, [])

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_nodered_migration_missing_witness_cannot_close_and_can_retry_return(self):
        before, _, draft, final = self.nodered_migration_fixture()
        ident = self.prepare(self.correction(draft, final))
        instance = {'unit': a.NODERED_TEMPLATE.name.replace('@.', '@1-2-3.', 1),
                    'invocation_id': '2' * 32, 'pid': 123}
        with (patch.multiple(a, check_dossier_rounds=lambda *args: None, nodered_quiet=lambda: None,
                             nodered_manager_pin=lambda pin: None, nodered_verify_phase=lambda images: a.sha(images['policy']),
                             nodered_systemctl=lambda *_: '', nodered_owner_accepted=lambda *_: True),
              patch.object(a, 'nodered_instance_folder'), patch.object(a, 'nodered_instance_image', return_value=instance),
              patch.object(a, 'nodered_socket_state', side_effect=[(1, 0, 2), (1, 0, 3), (1, 0, 3), (1, 0, 4)]),
              patch.object(a, 'nodered_instances', side_effect=[set(), set()] * 2)):
            request = a.ask(ident)
            self.assertEqual(a.apply(ident, request), 'needs_person')
            base = a.STATE / ident
            self.assertEqual(a.NODERED_TEMPLATE.read_bytes(), before['unit'])
            self.assertEqual(a.status(ident), 'needs_person')
            self.assertFalse(list(base.glob('nodered-observe-*-complete.json')))
            with a.deployment_queue() as queue:
                queue.refresh()
                job, = [row for row in queue.active() if row.get('plan_id') == ident]
                self.assertEqual(job['state'], 'reconcile')
            link = a.incident_link(base, a.load(ident)[1], a.read_attempt(base))
            repair = self.fixture.plan(scripts=('check',), files=[], recovery=link)
            sent = len(self.fixture.sent)
            with self.assertRaisesRegex(ValueError, 'nodered_migration_rollback_required'):
                a.ask(repair)
            self.assertEqual(len(self.fixture.sent), sent)
            self.assertFalse(list((a.STATE / repair / 'requests').iterdir()))
            a.record_operation(base, 'reconciliation', {'fixture': 'old generic claim'})
            self.assertEqual(a.status(ident), 'uncertain')
            with (patch.object(a, 'nodered_socket_state', side_effect=[(1, 0, 4)] * 3 + [(1, 0, 5)] * 3),
                  patch.object(a, 'nodered_instances', side_effect=[set(), {instance['unit']}, set(), set(), set()]),
                  patch.object(a, 'record_operation', side_effect=self.nodered_attest_after_socket)):
                self.assertEqual(a.queued_followup('rollback', ident), 'rolled_back')
            self.assertEqual(a.status(ident), 'rolled_back')
            self.assertEqual(a.operation_record(base, 'reconciliation'), {'fixture': 'old generic claim'})
            self.assertEqual(json.loads(a.receipt(ident))['rollback'], a.operation_record(base, 'rollback'))
            self.assertEqual(self.fixture.ran, [])
            with a.deployment_queue() as queue:
                queue.refresh()
                self.assertFalse([row for row in queue.active() if row.get('plan_id') == ident])

    def test_nodered_observation_rejects_socket_changes_across_reload(self):
        base = self.fixture.root
        boot = (1, 0, 4)
        images = {'policy': a.raw({'engine': {}})}
        for changed in ((1, 0, 5), (1, 1, 4), (2, 0, 4)):
            with (self.subTest(changed=changed), patch.multiple(a, nodered_manager_pin=lambda *_: None,
                                                               nodered_verify_phase=lambda _: a.sha(images['policy'])),
                  patch.object(a, 'nodered_systemctl') as systemctl,
                  patch.object(a, 'nodered_instance_folder', return_value=base),
                  patch.object(a, 'nodered_instances', return_value=set()),
                  patch.object(a, 'nodered_socket_state', side_effect=[boot, changed]),
                  self.assertRaisesRegex(ValueError, 'nodered_transition_concurrent')):
                a.nodered_reload_and_observe(base, 'rollback', images, boot)
            systemctl.assert_called_once_with('daemon-reload')
            self.assertFalse(list(base.glob('nodered-observe-*.json')))

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_nodered_connections_between_writes_leave_apply_and_rollback_unconfirmed(self):
        before, _, draft, final = self.nodered_migration_fixture()
        ident = self.prepare(self.correction(draft, final))
        place = a.place
        accepted = 4

        def place_with_connection(path, *args):
            nonlocal accepted
            place(path, *args)
            if path == a.ADMIN / 'policy.json':
                accepted += 1  # The connection completes before the next sampling point.

        with (patch.multiple(a, check_dossier_rounds=lambda *_: None, nodered_quiet=lambda: None,
                             nodered_manager_pin=lambda *_: None, nodered_owner_accepted=lambda *_: True,
                             nodered_socket_state=lambda: (1, 0, accepted),
                             nodered_verify_phase=lambda images: a.sha(images['policy'])),
              patch.object(a, 'nodered_systemctl') as systemctl, patch.object(a, 'place', side_effect=place_with_connection)):
            self.assertEqual(a.queued_run(ident), 'needs_person')
        base = a.STATE / ident
        self.assertEqual(accepted, 6)
        self.assertEqual(a.NODERED_TEMPLATE.read_bytes(), before['unit'])
        self.assertEqual(a.status(ident), 'needs_person')
        self.assertEqual(a.operation_record(base, 'result')['reason'].split('; '), ['nodered_transition_concurrent'] * 2)
        self.assertFalse(list(base.glob('nodered-observe-*-complete.json')))
        systemctl.assert_not_called()
        with a.deployment_queue() as queue:
            queue.refresh()
            job, = [row for row in queue.active() if row.get('plan_id') == ident]
            self.assertEqual(job['state'], 'reconcile')

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_nodered_uncertain_rollback_reacquires_its_exact_queue_turn(self):
        _, _, draft, final = self.nodered_migration_fixture()
        ident = self.prepare(self.correction(draft, final))
        base, plan = a.load(ident)
        with (patch.multiple(a, check_dossier_rounds=lambda *_: None, nodered_quiet=lambda: None,
                             nodered_manager_pin=lambda *_: None, nodered_owner_accepted=lambda *_: True,
                             nodered_socket_state=lambda: (1, 0, 4),
                             nodered_verify_phase=lambda images: a.sha(images['policy'])),
              patch.object(a, 'place', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt)):
            a.queued_run(ident)
        self.assertEqual(a.status(ident), 'uncertain')
        resources = a.plan_resources(base, plan)
        with a.deployment_queue() as queue:
            queue.refresh()
            prior, = [row for row in queue.active() if row.get('plan_id') == ident]
            queue.update(prior, 'reconciled', 'fixture_unbound_incident')
            competitor = queue.legacy('followup', a.sha(b'fixture competitor'), resources)

        with self.assertRaisesRegex(ValueError, 'nodered_rollback_reservation_required'):
            a.rollback(ident)
        with patch.object(a, 'rollback') as rollback:
            waiting = json.loads(a.queued_followup('rollback', ident))
            self.assertEqual((waiting['position'], waiting['state']), (2, 'waiting'))
            rollback.assert_not_called()
        self.assertFalse((base / 'rollback-started').exists())
        with a.deployment_queue() as queue:
            queue.update(competitor, 'cancelled', 'fixture_competitor_finished')

        def interrupted_restore(folder, sealed_plan):
            self.assertEqual((folder, sealed_plan), (base, plan))
            with a.deployment_queue() as queue:
                reservation = queue.lookup('id', waiting['id'])
                self.assertEqual((reservation['plan_id'], reservation['state'], reservation['resources']),
                                 (ident, 'reconcile', resources))
                self.assertEqual(queue.public(reservation)['position'], 1)
            raise KeyboardInterrupt

        with patch.object(a, 'restore', side_effect=interrupted_restore), self.assertRaises(KeyboardInterrupt):
            a.queued_followup('rollback', ident)
        with patch.object(a, 'restore', side_effect=interrupted_restore), self.assertRaises(KeyboardInterrupt):
            a.queued_followup('rollback', ident)
        self.assertEqual(a.status(ident), 'uncertain')

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_nodered_interrupted_swap_never_restores_over_a_third_image(self):
        before, after, draft, final = self.nodered_migration_fixture()
        ident = self.prepare(self.correction(draft, final))
        policy_path = a.ADMIN / 'policy.json'
        place = a.place

        def interrupt(*args):
            place(*args)
            raise KeyboardInterrupt

        with patch.multiple(a, check_dossier_rounds=lambda *_: None, nodered_quiet=lambda: None,
                            nodered_manager_pin=lambda *_: None, nodered_owner_accepted=lambda *_: True,
                            nodered_socket_state=lambda: (1, 0, 4),
                            nodered_verify_phase=lambda images: a.sha(images['policy'])):
            request = a.ask(ident)
            with patch.object(a, 'place', side_effect=interrupt), self.assertRaises(KeyboardInterrupt):
                a.apply(ident, request)
            self.assertEqual(a.status(ident), 'uncertain')
            self.assertEqual(policy_path.read_bytes(), after['policy'])
            self.assertEqual(a.NODERED_TEMPLATE.read_bytes(), before['unit'])
            policy_path.write_bytes(b'third image')
            with self.assertRaisesRegex(ValueError, 'baseline_changed'):
                a.rollback(ident)
            self.assertEqual(policy_path.read_bytes(), b'third image')

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_sealed_nodered_migration_blocks_controller_downgrade(self):
        _, _, draft, final = self.nodered_migration_fixture()
        self.prepare(self.correction(draft, final))
        program, installed, reviewed, successor = self.successor_drafts()
        old = installed.replace(b"NODERED_MIGRATION = 'signed-low-risk-objection-v1'",
                                b"NODERED_MIGRATION = 'unknown'", 1)
        self.assertTrue(a.supports_continuity(old))
        self.assertFalse(a.supports_nodered_migration(old))
        self.assertTrue(a.supports_nodered_migration(installed))
        (self.src / 'admin_approval.py').write_bytes(old)
        item, = successor['files']
        successor['files'] = [{**item, 'after': [a.sha(old), *item['after'][1:]]}]
        with patch.multiple(a, PROGRAM=program, check_dossier_rounds=lambda *args: None):
            ident = self.prepare(self.correction(reviewed, successor, delivery='b', evidence=30))
            with self.assertRaisesRegex(ValueError, 'controller_nodered_migration_in_use'):
                a.ask(ident)
        self.assertEqual((self.fixture.sent, self.fixture.ran), ([], []))

    def test_controller_transition_requires_readable_active_plan_and_keeps_migration_evidence(self):
        program = self.fixture.file
        folder = a.STATE / ('e' * 32)
        folder.mkdir()
        manifest = folder / 'plan.json'
        manifest.write_bytes(b'not JSON')
        with patch.object(a, 'PROGRAM', program):
            base, plan = a.load(self.fixture.plan())
            now = a.time.time()
            with a.exclusive(now + 10), a.house_lock(now + 10):
                a.check_controller_transition(base, plan)
                request = folder / 'requests' / ('1' * 32 + '.json')
                request.parent.mkdir()
                request.write_bytes(a.raw({'expires_at': now + 60, 'operation_id': '1' * 32}))
                with self.assertRaisesRegex(ValueError, 'controller_plan_unreadable'):
                    a.check_controller_transition(base, plan)
                request.unlink()
                (folder / 'attempt.json').write_bytes(b'broken attempt')
                with self.assertRaisesRegex(ValueError, 'controller_plan_unreadable'):
                    a.check_controller_transition(base, plan)
                (folder / 'attempt.json').unlink()
                marker = folder / 'source/nodered-precheck.txt'
                marker.parent.mkdir()
                marker.write_bytes(a.nodered_phase(a.PRECHECK))
                with self.assertRaisesRegex(ValueError, 'controller_nodered_migration_in_use'):
                    a.check_controller_transition(base, plan)
                marker.unlink()
                manifest.write_bytes(a.raw({'nodered_migration': {'kind': a.NODERED_MIGRATION}}))
                with self.assertRaisesRegex(ValueError, 'controller_nodered_migration_in_use'):
                    a.check_controller_transition(base, plan)

    def test_controller_return_preserves_reader_for_live_and_closed_legacy_history(self):
        drafts, final = self.legacy_deployment()
        legacy = self.prepare(self.bind_correction(self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER),
                                                   final))
        program, installed, reviewed, candidate = self.successor_drafts()
        older = installed.replace(b'def validate_legacy_deployment_round(', b'def older_controller_fixture(', 1)
        self.assertTrue(a.supports_continuity(older))
        self.assertFalse(a.supports_legacy_deployment(older))
        for plan in (reviewed, candidate):
            item, = plan['files']
            item['before'] = [a.sha(older), *item['before'][1:]]
        successor_bytes = (self.src / 'admin_approval.py').read_bytes()
        with patch.object(a, 'PROGRAM', program):
            successor = self.prepare(self.correction(reviewed, candidate, delivery='b', evidence=40))
            base, plan = a.load(successor)
            (base / 'backup/0').write_bytes(older)
            program.write_bytes(successor_bytes)

            def check_return():
                now = a.time.time()
                with a.exclusive(now + 10), a.house_lock(now + 10):
                    a.check_controller_transition(base, plan, reverting=True)

            with self.assertRaisesRegex(ValueError, 'controller_legacy_deployment_in_use'):
                check_return()
            reserved, _ = a.reserve_administrative(legacy, None)
            self.assertIsNotNone(reserved)
            with self.assertRaisesRegex(ValueError, 'controller_legacy_deployment_in_use'):
                check_return()
            manifest = a.STATE / legacy / 'plan.json'
            original = manifest.read_bytes()
            manifest.write_bytes(b'not JSON')
            with self.assertRaisesRegex(ValueError, 'controller_plan_unreadable'):
                check_return()
            manifest.write_bytes(original)
            self.fixture.answer = None
            request = a.ask(legacy)
            with self.assertRaisesRegex(ValueError, 'controller_legacy_deployment_in_use'):
                check_return()
            self.fixture.answer = 'approved'
            self.fixture.push(request)
            self.assertEqual(a.apply(legacy, request), 'applied')
            with self.assertRaisesRegex(ValueError, 'controller_legacy_deployment_in_use'):
                check_return()
            self.assertEqual(a.queued_followup('rollback', legacy), 'rolled_back')
            with self.assertRaisesRegex(ValueError, 'controller_legacy_deployment_in_use'):
                check_return()
            (base / 'backup/0').write_bytes(installed)
            plan['files'][0]['before'][0] = a.sha(installed)
            check_return()
            self.assertEqual(a.status(legacy), 'rolled_back')
            self.assertEqual(json.loads(a.receipt(legacy))['result'], 'rolled_back')

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for real file metadata')
    def test_queue_order_maintenance_keeps_the_reader_of_a_sealed_native_migration(self):
        _, _, draft, final = self.nodered_migration_fixture()
        self.prepare(self.correction(draft, final))
        program, installed, _, _ = self.successor_drafts()
        replacement = b'{ "booking_seconds": 60, "preferred": [] }\n'
        (self.src / 'order.json').write_bytes(replacement)
        self.order.chmod(0o600)
        before = a.live(self.order)
        with patch.multiple(a, PROGRAM=program, ROOTS=(*a.ROOTS, self.order.parent),
                            check_dossier_rounds=lambda *_: None):
            ident = self.fixture.plan(domain='access', files=[{
                'path': str(self.order), 'source': 'order.json', 'before': before,
                'after': [a.sha(replacement), *before[1:]]}])
            self.assertEqual(a.queued_run(ident), 'applied')
            self.assertEqual(self.order.read_bytes(), replacement)
            self.assertEqual(program.read_bytes(), installed)

    def test_exception_child_is_refused_before_a_release_parent_request(self):
        child = a.digest(a.load(self.prepare())[1])
        path = self.fixture.house / 'release'
        path.mkdir()
        data = a.raw({'package': child, 'panels': None})
        (self.src / 'release.json').write_bytes(data)
        with patch.object(a, 'RELEASE_DIR', path):
            parent = self.fixture.plan(domain='access', files=[{'path': str(path / 'release.json'),
                'source': 'release.json', 'before': None, 'after': [a.sha(data), 0o600, *fixtures.ME]}])
            with self.assertRaisesRegex(ValueError, 'release_scope'):
                a.ask(parent)
        self.assertEqual(self.fixture.sent, [])

    def test_script_keeps_the_check_unit_and_protects_control_files(self):
        def systemd(*args):
            self.assertIn(a.unit(a.STATE / ident, 'check'), args)
            self.assertIn('CPUQuota=50%', args)
            self.assertTrue(any(arg.startswith('ReadOnlyPaths=') and str(a.PROGRAM) in arg for arg in args))
            self.assertTrue(any(arg.startswith('CapabilityBoundingSet=~CAP_SYS_ADMIN') for arg in args))
            return subprocess.CompletedProcess(args, 0, b'')
        ident = self.prepare()
        with patch.multiple(a, systemd=systemd, execute=fixtures.EXECUTE):
            request = a.ask(ident)
            self.assertFalse((a.STATE / ident / 'attempt.json').exists())
            self.assertEqual(a.apply(ident, request), 'applied')

    def service_draft(self, *, target=None, files=()):
        if target is None:
            target = self.fixture.house / 'connector.service'
        scripts = {}
        for name in (a.PRECHECK, *a.SCRIPTS):
            filename = f'service-{name}.sh'
            body = f'# {name} fixture\nexit 0\n'.encode()
            (self.src / filename).write_bytes(body)
            scripts[name] = dict(source=filename, sha256=a.sha(body))
        return dict(schema=3, domain='access', risk='high', reason='Service fixture',
                    baseline='Service fixture baseline',
                    summary={'pt-BR': 'Atualiza conector.', 'en': 'Updates connector.'},
                    files=list(files), scripts=scripts, script_targets=[str(target)])

    def marked_collector_drafts(self):
        first = self.service_draft(target=a.HOUSE / 'nodered/obsolete-service')
        body = b'fixture configuration\n'
        (self.src / 'collector.conf').write_bytes(body)
        entry = dict(path=str(a.HOUSE / 'docs/collector.conf'), before=None,
                     after=[a.sha(body), 0o644, *fixtures.ME], source='collector.conf')
        old_check = dict(source='obsolete-check.sh', sha256=a.sha(b'historical source not needed'))
        first['scripts']['check'] = old_check
        last = self.service_draft(target=a.HOUSE / 'homeassistant/.mcp-connections', files=[entry])
        service = str(a.HOUSE / 'connector.service')
        last['script_targets'].append(service)
        second = {**last, 'script_targets': [str(a.HOUSE / 'nodered/mcp-connections'), service]}
        return [first, second, last, last]

    def legacy_deployment(self, extension='.yaml', mode=0o644):
        draft = self.service_draft()
        target = self.path.with_suffix(extension)
        target.write_bytes(b'old\n')
        target.chmod(mode)
        before = a.live(target)
        old = {'path': str(target), 'before': before, 'after': [a.sha(b'new\n'), *before[1:]],
               'source': 'guide.md'}
        (self.src / 'layout.conf').write_bytes(b'layout\n')
        added = {'path': str(self.path.with_name('layout.conf')), 'before': None,
                 'after': [a.sha(b'layout\n'), 0o644, *fixtures.ME], 'source': 'layout.conf'}
        draft.pop('script_targets')
        draft.update(domain='deployment', files=[old, added])
        first = {**draft, 'baseline': 'First fixture', 'files': [old], 'scripts': {
            phase: ref for phase, ref in draft['scripts'].items() if phase != a.PRECHECK}}
        second = {**draft, 'baseline': 'Second fixture'}
        final = {**draft, 'files': [old], 'script_targets': [old['path']]}
        return [first, second, draft], final

    def test_three_marked_deployment_drafts_are_evidence_for_corrected_high_risk_request(self):
        drafts, final = self.legacy_deployment()
        plan = self.bind_correction(self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER), final)
        ident = self.prepare(plan)
        base, stored = a.load(ident)
        for ref, original in zip((r['draft'] for r in stored['review']['rounds']), drafts):
            self.assertEqual(a.sealed(base, ref['source'], ref['sha256']),
                             a.raw({**original, 'schema': 1, 'review': DRAFT_MARKER}) + b'\n')
        self.assertFalse((base / 'source/layout.conf').exists())
        self.fixture.answer = None
        request = a.ask(ident)
        self.assertEqual(request['level'], 'high')
        self.assertIn(plan['review']['correction']['candidate_sha256'][:12], request['summary']['pt-BR'])
        with self.assertRaisesRegex(ValueError, 'not_approved'):
            a.apply(ident, request)
        self.assertEqual(self.fixture.ran, [])
        self.fixture.answer = 'approved'
        self.fixture.push(request)
        self.assertEqual(a.apply(ident, request), 'applied')
        self.assertEqual(self.fixture.ran, ['exception-precheck', 'exception-apply', 'exception-check'])

    def test_three_marked_deployment_history_rejects_changes_beyond_the_import_contract(self):
        drafts, final = self.legacy_deployment()
        first, second, last = drafts
        extra = {**second['files'][-1], 'path': str(self.path.with_name('extra.conf'))}
        protected = {**first['files'][0], 'path': str(a.HOUSE / 'nodered/live.conf')}
        changed_base = {**second['files'][0], 'before': [a.sha(b'different'), *second['files'][0]['before'][1:]]}
        for label, history, error in (
                ('too many additions', [first, {**second, 'files': [*second['files'], extra]}, last],
                 'exception_scope_changed'),
                ('missing precheck', [first, {**second, 'scripts': first['scripts']}, last], 'exception_scope_changed'),
                ('third replaces path', [first, second, {**last, 'files': [last['files'][0], extra]}],
                 'exception_scope_changed'),
                ('baseline changes', [first, {**second, 'files': [changed_base, second['files'][1]]}, last],
                 'exception_scope_changed'),
                ('protected file', [{**first, 'files': [protected]}, second, last], 'exception_scope_refused'),
                ('another domain', [{**first, 'domain': 'maintenance'}, second, last], 'exception_scope_refused'),
                ('four rounds', [*drafts, last], 'exception_scope_refused')):
            with self.subTest(case=label), self.assertRaisesRegex(ValueError, error):
                plan = self.build(drafts=history, legacy=True, legacy_review=DRAFT_MARKER)
                self.prepare(self.bind_correction(plan, final))
        for change in ({'baseline': 'Different baseline'}, {'script_targets': [last['files'][1]['path']]},
                       {'scripts': first['scripts']},
                       {'files': [{**final['files'][0], 'after': [a.sha(b'new\n'), 0o777, *fixtures.ME]}]}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'exception_correction_scope'):
                plan = self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER)
                self.prepare(self.bind_correction(plan, {**final, **change}))

        plan = self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER)
        ref = plan['review']['rounds'][0]['draft']
        body = a.raw({**first, 'schema': 1, 'review': None})
        (self.src / ref['source']).write_bytes(body)
        ref['sha256'] = a.sha(body)
        self.relink(plan['review']['rounds'])
        with self.assertRaisesRegex(ValueError, 'exception_scope_refused'):
            self.prepare(self.bind_correction(plan, final))
        plan = self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER)
        final = self.bind_correction(plan, final)
        del final['review']['correction']
        with self.assertRaisesRegex(ValueError, 'exception_candidate_changed'):
            self.prepare(final)
        self.assertEqual((self.fixture.sent, self.fixture.ran), ([], []))

    def test_legacy_deployment_target_policy_applies_only_to_new_seals(self):
        for extension, mode in (('.py', 0o644), ('.yaml', 0o755)):
            with self.subTest(extension=extension, mode=mode):
                drafts, final = self.legacy_deployment(extension, mode)
                plan = self.bind_correction(self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER), final)
                a.validate(plan)
                a.check_exception_sources(self.package, plan)
                with self.assertRaisesRegex(ValueError, 'exception_legacy_target_refused'):
                    self.prepare(plan)

        path = '/usr/local/sbin/raspberry-ha-config'
        root_executable = {'path': path, 'before': ['1' * 64, 0o755, 0, 0], 'after': ['2' * 64, 0o755, 0, 0]}
        prior = {'files': [root_executable]}
        a.check_legacy_deployment_targets(prior, {**prior, 'script_targets': [path]})
        changed = {**root_executable, 'after': ['2' * 64, 0o744, 0, 0]}
        with self.assertRaisesRegex(ValueError, 'exception_legacy_target_refused'):
            a.check_legacy_deployment_targets(prior, {'files': [changed], 'script_targets': [path]})

    def test_legacy_commitments_are_required_only_for_new_seals(self):
        drafts, final = self.legacy_deployment()
        three = self.bind_correction(self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER), final)
        with self.assertRaisesRegex(ValueError, 'exception_legacy_history_unconfirmed'):
            self.prepare(three, fixture_pins=False)
        admitted = self.prepare(three)
        self.assertEqual(a.load(admitted)[1], three)
        self.assertEqual(self.prepare(three, fixture_pins=False), admitted)

        four = self.build(rounds=4, delivery='e', evidence=30)
        with self.assertRaisesRegex(ValueError, 'exception_legacy_history_unconfirmed'):
            self.prepare(four, fixture_pins=False)
        admitted = self.prepare(four)
        self.assertEqual(a.load(admitted)[1], four)
        self.assertEqual(self.prepare(four, fixture_pins=False), admitted)
        five = self.build(rounds=5, delivery='f', evidence=40)
        a.validate(five)
        a.check_exception_sources(self.package, five)
        with self.assertRaisesRegex(ValueError, 'exception_review_limit'):
            self.prepare(five)
        self.assertEqual((self.fixture.sent, self.fixture.ran), ([], []))

    def test_marked_legacy_telemetry_migration_seals_and_preserves_all_four_negatives(self):
        drafts = self.marked_collector_drafts()
        plan = self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER)
        final = {**drafts[-1], 'script_targets': drafts[-1]['script_targets'][:1]}
        plan = self.bind_correction(plan, final)
        ident = self.prepare(plan)
        base, stored = a.load(ident)
        for draft, round_ in zip(drafts, stored['review']['rounds']):
            ref = round_['draft']
            self.assertEqual(a.sealed(base, ref['source'], ref['sha256']),
                             a.raw({**draft, 'schema': 1, 'review': DRAFT_MARKER}) + b'\n')
            report = a.sealed(base, round_['source'], round_['sha256'])
            self.assertIn('VEREDITO: DESFAVORÁVEL'.encode(), report)
        self.assertEqual(a.exception_draft(stored), final)
        self.assertFalse((base / 'source/obsolete-check.sh').exists())
        self.fixture.answer = None
        request = a.ask(ident)
        self.assertEqual(request['level'], 'high')
        self.assertEqual(request['binding_sha256'],
                         canonical_hash([plan, a.c.owner_identities(), a.LOADED_PROGRAM_SHA256]))
        self.assertIn('Impedimento 4.', fixtures.mobile.prompt(request)['message'])
        with self.assertRaisesRegex(ValueError, 'not_approved'):
            a.apply(ident, request)
        self.assertEqual(self.fixture.ran, [])
        collector = Path(final['files'][0]['path'])
        self.assertFalse(collector.exists())
        self.fixture.answer = 'approved'
        self.fixture.push(request)
        self.assertEqual(a.apply(ident, request), 'applied')
        self.assertEqual(collector.read_bytes(), b'fixture configuration\n')
        self.assertEqual(self.fixture.ran, ['exception-precheck', 'exception-apply', 'exception-check'])
        receipt = json.loads(a.receipt(ident))
        self.assertEqual(receipt['review'], stored['review'])
        self.assertEqual(receipt['owner_exception']['review_verdict'], 'objected')

    def test_only_exact_markers_and_four_sealed_drafts_allow_legacy_import(self):
        drafts = self.marked_collector_drafts()
        for mark, history, refusal in (
                (None, drafts, 'exception_scope_refused'),
                (DRAFT_MARKER, drafts[1:], 'exception_scope_refused'),
                ({**DRAFT_MARKER, 'reviewer': DRAFT_MARKER['reviewer'] + '.'}, drafts, 'exception_review_refused')):
            with self.subTest(marker=mark, rounds=len(history)), self.assertRaisesRegex(ValueError, refusal):
                self.prepare(self.build(drafts=history, legacy=True, legacy_review=mark))
        plan = self.build(drafts=drafts, legacy=True, legacy_review=DRAFT_MARKER)
        first = plan['review']['rounds'][0]['draft']
        path = self.src / first['source']
        path.write_bytes(path.read_bytes() + b' ')
        with self.assertRaisesRegex(ValueError, 'source_changed'):
            self.prepare(plan)
        with self.assertRaisesRegex(ValueError, 'review_missing'):
            self.fixture.plan(review=DRAFT_MARKER)

    def test_marked_legacy_telemetry_mapping_is_exact_and_adds_no_other_scope(self):
        first, second, third, fourth = self.marked_collector_drafts()
        retired, service = second['script_targets']
        current = third['script_targets'][0]
        for phase, history in (
                ('other retired target', [first, {**second, 'script_targets': [retired + '-x', service]}, third, fourth]),
                ('other replacement', [first, second, {**third, 'script_targets': [current + '-x', service]}, fourth]),
                ('another new target', [first, second, {**third, 'script_targets': [current, service + '-x']}, fourth]),
                ('new file', [first, {**second, 'files': []}, third, fourth]),
                ('new phase', [first, {**second, 'scripts': {k: v for k, v in second['scripts'].items()
                                                            if k != a.PRECHECK}}, third, fourth]),
                ('fourth drops a target', [first, second, third, {**fourth, 'script_targets': [current]}]),
                ('fourth adds a target', [first, second, third, {**fourth, 'script_targets': [current, service + '-x']}])):
            with self.subTest(phase=phase), self.assertRaisesRegex(ValueError, 'exception_scope_changed'):
                self.prepare(self.build(drafts=history, legacy=True, legacy_review=DRAFT_MARKER))
        plan = self.build(drafts=[first, second, third, fourth], legacy=True, legacy_review=DRAFT_MARKER)
        final = {**fourth, 'script_targets': [current, service + '-x']}
        with self.assertRaisesRegex(ValueError, 'exception_correction_scope'):
            self.prepare(self.bind_correction(plan, final))

    def test_marked_legacy_import_preserves_protected_targets_and_command_filter(self):
        first, second, third, last = self.marked_collector_drafts()
        protected = str(a.HOUSE / 'raspberry-admin-approval/controller.py')
        flow = str(a.HOUSE / 'nodered/flows.json')
        file_in_nodered = {**second['files'][0], 'path': str(a.HOUSE / 'nodered/historical.conf')}
        for phase, history, refusal in (
                ('historical flow', [{**first, 'script_targets': [flow]}, second, third, last], 'target_refused'),
                ('historical file', [first, {**second, 'files': [file_in_nodered]}, third, last], 'exception_scope_refused'),
                ('historical control', [{**first, 'script_targets': [protected]}, second, third, last], 'exception_scope_refused'),
                ('current Node-RED', [first, second, third, {**last, 'script_targets': [second['script_targets'][0]]}],
                 'exception_scope_refused'),
                ('new protected target', [first, second, third, {**last, 'script_targets': [protected]}],
                 'exception_scope_refused')):
            with self.subTest(phase=phase), self.assertRaisesRegex(ValueError, refusal):
                self.prepare(self.build(drafts=history, legacy=True, legacy_review=DRAFT_MARKER))
        bad_script = last['scripts']['apply']
        body = b'flock /tmp/fixture-lock true\n'
        (self.src / bad_script['source']).write_bytes(body)
        bad_script['sha256'] = a.sha(body)
        with self.assertRaisesRegex(ValueError, 'script_needs_house_lock'):
            self.prepare(self.build(drafts=[first, second, third, last], legacy=True, legacy_review=DRAFT_MARKER))
        self.assertEqual(self.fixture.ran, [])

    def probe_fixture(self):
        root = self.fixture.root / 'probe-root'
        root.mkdir(mode=0o755)
        lib = a.PROBE_HOME
        agenda = a.PROBE_UNIT_DIR / 'timers.target.wants/raspberry-mcp-probe.timer'
        status = a.HOUSE / 'homeassistant/.mcp-connections'

        def disk(path):
            return root / path.relative_to('/')

        for path in (lib.parent, agenda.parent, status.parent):
            disk(path).mkdir(parents=True, mode=0o755)
        units = [agenda.parent.parent / name for name in ('raspberry-mcp-probe.timer', 'raspberry-mcp-probe.service',
                                                         'raspberry-mcp-probe-facts.service')]
        other = [lib.parent / 'raspberry-throttling/collect.py', a.HOUSE / 'scripts/storage_unused_report.py',
                 a.HOUSE / 'scripts/storage-maintenance.sh', a.HOUSE / '.gitignore']
        files = [dict(path=str(path), before=None, after=[a.sha(b'[Unit]\n'), 0o644, 0, 0], source=path.name)
                 for path in [*units, *other]]
        plan = self.service_draft(files=files)
        plan.update(domain='diagnostics', script_targets=[str(path) for path in
                    (lib / 'probe.py', lib / 'facts.py', status, agenda)],
                    review={'verdict': 'objected', 'rounds': [{'draft': {'fixture': True}}] * 4})
        apply_body = b''
        check_body = b"sha256sum --check --quiet - <<'SUMS'\n"
        program = b'# inert fixture\n'
        for name in ('probe', 'facts'):
            tag = name.upper() + '_SOURCE_END'
            apply_body += f'cat > "$LIB/{name}.py" <<\'{tag}\'\n'.encode() + program + tag.encode() + b'\n'
            check_body += f'{a.sha(program)}  {lib / (name + ".py")}\n'.encode()
        for phase, body in (('apply', apply_body), ('check', check_body + b'SUMS\n')):
            ref = plan['scripts'][phase]
            (self.src / ref['source']).write_bytes(body)
            ref['sha256'] = a.sha(body)
        original_open = os.open

        def open_at(path, *args, **kwargs):
            return original_open(root if path == '/' else path, *args, **kwargs)

        self.enterContext(patch.object(a.os, 'open', side_effect=open_at))
        self.enterContext(patch.object(a, 'ROOTS', (*a.ROOTS, lib.parent, a.PROBE_UNIT_DIR)))
        return plan, disk, lib, status, agenda

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for file metadata')
    def test_probe_precheck_only_accepts_the_exact_plan_and_absent_safe_parent(self):
        plan, disk, lib, status, agenda = self.probe_fixture()
        a.check_exception_script_targets(plan)
        for path in (lib, status, agenda):
            self.assertFalse(disk(path).exists())
        rounds = plan['review']['rounds']
        for altered in ({'domain': 'deployment'}, {'files': plan['files'][1:]},
                        {'review': {'verdict': 'objected', 'rounds': rounds[:3]}},
                        {'script_targets': [str(lib / 'probe.py')]}):
            with self.subTest(altered=altered.keys()), self.assertRaises(ValueError):
                a.check_exception_script_targets({**plan, **altered})
        disk(lib).symlink_to(disk(lib.parent))
        with self.assertRaises(ValueError):
            a.check_exception_script_targets(plan)
        disk(lib).unlink()
        disk(lib).mkdir(mode=0o755)
        with self.assertRaisesRegex(ValueError, 'script_target_scope_invalid'):
            a.check_exception_script_targets(plan)
        disk(lib).rmdir()
        disk(lib.parent).chmod(0o777)
        with self.assertRaises(ValueError):
            a.check_exception_script_targets(plan)
        disk(lib.parent).chmod(0o755)
        disk(lib.parent).rmdir()
        with self.assertRaises(ValueError):
            a.check_exception_script_targets(plan)

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for file metadata')
    def test_probe_apply_requires_the_after_types_even_when_the_script_succeeds(self):
        plan, _, _, _, _ = self.probe_fixture()
        with patch.multiple(a, sealed=lambda *_: b'true\n', execute=lambda *_: 0):
            a.script(self.package, plan, a.PRECHECK)
            with self.assertRaisesRegex(ValueError, 'script_target_scope_invalid'):
                a.script(self.package, plan, 'apply')

    @unittest.skipUnless(os.getuid() == os.getgid() == 0, 'use a root user namespace for file metadata')
    def test_probe_typed_leaves_and_interrupted_timer_removal(self):
        plan, disk, lib, status, agenda = self.probe_fixture()
        disk(lib).mkdir(mode=0o755)
        for name in ('probe.py', 'facts.py'):
            path = disk(lib / name)
            path.write_bytes(b'# inert fixture\n')
            path.chmod(0o644)
        disk(status).mkdir(mode=0o750)
        disk(status).chmod(0o750)
        inode = disk(status).stat()
        marker = disk(lib / 'status-folder')
        marker.write_text(f'{inode.st_dev}:{inode.st_ino}\n')
        marker.chmod(0o600)
        # Only UID/GID of this synthetic leaf are substituted. All paths,
        # inode identities, links and mode checks use the real filesystem.
        os_stat, os_fstat = os.stat, os.fstat

        def owner(info):
            if not os.path.samestat(info, inode):
                return info
            return SimpleNamespace(**{key: getattr(info, key) for key in ('st_dev', 'st_ino', 'st_mode')},
                                   st_uid=200, st_gid=201)

        timer = disk(agenda.parent.parent / agenda.name)
        timer.write_bytes(b'[Unit]\n')
        timer.chmod(0o644)
        link = disk(agenda)
        link.symlink_to('../' + agenda.name)
        with (patch.object(a.pwd, 'getpwnam', return_value=SimpleNamespace(pw_uid=200, pw_gid=201)),
              patch.object(a.grp, 'getgrnam', return_value=SimpleNamespace(gr_gid=201)),
              patch.object(a.os, 'stat', side_effect=lambda *args, **kwargs: owner(os_stat(*args, **kwargs))),
              patch.object(a.os, 'fstat', side_effect=lambda fd: owner(os_fstat(fd)))):
            def check(stage, witness=None):
                return a.check_exception_script_targets(plan, stage=stage, witness=witness, base=self.package)

            witness = check('installed')
            self.assertEqual(check('rollback'), witness)
            probe = disk(lib / 'probe.py')
            probe.write_bytes(b'# changed, same owner and mode\n')
            with self.assertRaisesRegex(ValueError, 'probe_program_unconfirmed'):
                check('rollback', witness)
            probe.write_bytes(b'# inert fixture\n')
            extra = disk(lib / 'unrelated')
            extra.touch()
            with self.assertRaisesRegex(ValueError, 'script_target_scope_invalid'):
                check('rollback', witness)
            self.assertTrue(extra.exists())
            extra.unlink()
            with self.assertRaises(ValueError):
                a.check_exception_script_targets(plan)
            link.unlink()
            link.symlink_to(agenda.parent.parent / agenda.name)
            witness = check('installed')
            timer.unlink()
            with self.assertRaises(ValueError):
                check('rollback')
            self.assertEqual(check('rollback', witness), witness)
            link.unlink()
            link.symlink_to('/etc/passwd')
            with self.assertRaises(ValueError):
                check('rollback', witness)
            link.unlink()
            marker.unlink()
            with self.assertRaises(ValueError):
                check('rollback', witness)
            disk(status).rmdir()
            for path in disk(lib).iterdir():
                path.unlink()
            disk(lib).rmdir()
            check('restored')

    def test_tunnel_fileless_with_four_original_reviews_and_repeated_drafts(self):
        draft = self.service_draft()
        plan = self.build(drafts=[draft] * 4, legacy=True)
        ident = self.prepare(plan)
        self.fixture.answer = None
        request = a.ask(ident)
        self.assertEqual(a.ask(ident), request)
        self.assertEqual(self.fixture.ran, [])
        self.assertIn('Impedimento 4.', fixtures.mobile.prompt(request)['message'])
        with self.assertRaisesRegex(ValueError, 'not_approved'):
            a.apply(ident, request)
        self.assertEqual(self.fixture.ran, [])
        self.fixture.answer = 'approved'
        self.fixture.push(request)
        self.assertEqual(a.apply(ident, request), 'applied')
        self.assertEqual(self.fixture.ran, ['exception-precheck', 'exception-apply', 'exception-check'])
        self.assertEqual(a.status(ident), 'applied')
        self.assertEqual(a.queued_followup('rollback', ident), 'rolled_back')
        self.assertEqual(self.fixture.ran[-1], 'exception-rollback')

    def test_fourth_review_supersedes_unrequested_third_only(self):
        draft = self.service_draft()
        three = self.prepare(self.build(drafts=[draft] * 3, legacy=True))
        four_plan = self.build(drafts=[draft] * 4, legacy=True)
        four = self.prepare(four_plan)
        self.assertEqual(a.read_json(a.STATE / four / 'supersedes.json'), [three])
        with self.assertRaisesRegex(ValueError, 'exception_superseded'):
            a.ask(three)
        self.fixture.answer = 'declined'
        self.assertEqual(a.queued_run(four), 'declined')
        with self.assertRaisesRegex(ValueError, 'exception_review_limit'):
            self.prepare(self.build(drafts=[draft] * 5, legacy=True))

    def test_expired_unanswered_third_is_retired_before_sealing_fourth(self):
        draft = self.service_draft()
        three = self.prepare(self.build(drafts=[draft] * 3, legacy=True))
        self.fixture.answer = None
        request = a.ask(three)
        answer = fixtures.mobile.decision_record(request, 'declined', 'ha', fixtures.OWNER.encode(), ['4' * 64])
        four_plan = self.build(drafts=[draft] * 4, legacy=True)
        with self.assertRaisesRegex(ValueError, 'exception_delivery_sealed'):
            self.prepare(four_plan)
        reply = a.c.OWNER_STATE / (request['operation_id'] + '.json')
        with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
            four = self.prepare(four_plan)
            self.assertEqual(a.read_json(a.STATE / four / 'supersedes.json'), [three])
            self.assertEqual(a.read_json(reply), a.expiry_receipt(request))
            with self.assertRaises(FileExistsError):
                fixtures.mobile.save(reply, answer)
            with self.assertRaisesRegex(ValueError, 'exception_superseded'):
                a.ask(three)
        self.assertEqual(len(self.fixture.sent), 1)

    def test_expired_vote_and_terminal_witness_each_prevent_supersession(self):
        draft = self.service_draft()
        three = self.prepare(self.build(drafts=[draft] * 3, legacy=True))
        self.fixture.answer = 'declined'
        request = a.ask(three)
        plan = self.build(drafts=[draft] * 4, legacy=True)
        with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
            with self.assertRaisesRegex(ValueError, 'exception_delivery_sealed'):
                self.prepare(plan)
            reply = a.c.OWNER_STATE / (request['operation_id'] + '.json')
            witness = a.REQUESTS.parent / 'terminal-witnesses'
            witness.mkdir(0o700)
            reply.rename(witness / reply.name)
            with self.assertRaisesRegex(ValueError, 'exception_delivery_sealed'):
                self.prepare(plan)

    def test_expired_third_approval_is_retained_and_fourth_needs_its_own_vote(self):
        draft = self.service_draft()
        three = self.prepare(self.build(drafts=[draft] * 3, legacy=True))
        request = a.ask(three)
        vote_path = a.c.OWNER_STATE / (request['operation_id'] + '.json')
        vote = a.read_json(vote_path)
        next_plan = self.build(drafts=[draft] * 4, legacy=True)
        with patch.object(a.time, 'time', return_value=request['expires_at'] + 1):
            vote_path.write_bytes(a.raw({**vote, 'request_sha256': '0' * 64}))
            with self.assertRaisesRegex(ValueError, 'owner_response_invalid'):
                self.prepare(next_plan)
            vote_path.write_bytes(a.raw(vote))
            four = self.prepare(next_plan)
            self.assertEqual(a.read_json(vote_path), vote)
            audit, = a.read_json(a.STATE / four / 'expired-requests.json')
            self.assertEqual(audit['approval_sha256'], a.digest(vote))
            self.assertEqual(audit['decision'], 'expired_after_approval')
            with self.assertRaisesRegex(ValueError, 'exception_superseded'):
                a.apply(three, request)
            self.fixture.answer = None
            new_request = a.ask(four)
            self.assertNotEqual(request['operation_id'], new_request['operation_id'])
            self.assertNotEqual(request['binding_sha256'], new_request['binding_sha256'])
            with self.assertRaisesRegex(ValueError, 'not_approved'):
                a.apply(four, new_request)
        self.assertFalse(self.fixture.ran)

    def test_expired_terminal_approval_requires_its_matching_witness(self):
        draft = self.service_draft()
        ident = self.prepare(self.build(drafts=[draft] * 3, legacy=True))
        self.fixture.answer = None
        identity = b'synthetic owner terminal'
        identities = {**a.c.owner_identities(), 'terminal': a.sha(identity)}
        with patch.object(a.c, 'owner_identities', return_value=identities):
            request = a.ask(ident)
            operation = request['operation_id']
            fixtures.mobile.record_decision(request, 'approved', 'terminal', identity, ['8' * 64])
            witness_dir = a.REQUESTS.parent / 'terminal-witnesses'
            witness_dir.mkdir(0o700)
            vote = a.read_json(a.c.OWNER_STATE / (operation + '.json'))
            plan = self.build(drafts=[draft] * 4, legacy=True)
            with (patch.object(a.time, 'time', return_value=request['expires_at'] + 1),
                  patch.object(a.c, 'sealed_json', side_effect=a.read_json)):
                with self.assertRaisesRegex(ValueError, 'exception_delivery_sealed'):
                    self.prepare(plan)
                a.write_new(witness_dir / (operation + '.json'), a.raw(vote))
                result = self.prepare(plan)
                audit, = a.read_json(a.STATE / result / 'expired-requests.json')
                self.assertEqual(audit['approval_sha256'], a.digest(vote))

    def test_notice_falls_back_when_only_utf8_byte_budget_is_exceeded(self):
        plan = self.build(rounds=4)
        for lang in ('pt-BR', 'en'):
            for review in plan['review']['rounds']:
                review['objections'][0][lang] = ' '.join(['𠀀' * 10] * 10)
        self.relink(plan['review']['rounds'])
        full = a.exception_notice(plan, a.facts(plan))
        self.assertTrue(all(len(full[0][lang]) <= 240 and len(full[1][lang]) <= 400 for lang in full[0]))
        self.assertGreater(len(a.raw(full)), 3400)
        ident = self.prepare(plan)
        request = a.ask(ident)
        self.assertLessEqual(len(a.raw((request['summary'], request['facts']))), 3400)
        self.assertIn(a.notice_reference(plan), request['facts']['en'])
        version = plan['review']['rounds'][-1]['candidate_sha256'][:12]
        for lang, label in (('pt-BR', 'Versão'), ('en', 'Version')):
            self.assertIn(f'{label} {version}. {plan["summary"][lang]}', request['summary'][lang])

    def test_favourably_reviewed_repair_closes_persistent_failure_with_new_acceptance(self):
        draft = self.service_draft()
        original = self.prepare(self.build(drafts=[draft] * 3, legacy=True))
        self.fixture.codes.update({'exception-check': 1, 'exception-rollback': 1})
        self.assertEqual(a.queued_run(original), 'needs_person')
        base, original_plan = a.load(original)
        link = {'plan_sha256': a.digest(original_plan),
                'attempt_sha256': a.digest(a.read_json(base / 'attempt.json'))}
        repair = self.fixture.plan(domain='access', scripts=('apply', 'check', 'rollback'), files=[],
                                   recovery=link, script_targets=draft['script_targets'])
        self.fixture.answer = None
        request = a.ask(repair)
        with self.assertRaisesRegex(ValueError, 'not_approved'):
            a.apply(repair, request)
        self.assertEqual(a.status(original), 'needs_person')
        self.fixture.answer = 'approved'
        self.fixture.push(request)
        self.fixture.codes.update({'exception-check': 0})
        self.assertEqual(a.queued_run(repair), 'applied')
        original_receipt = json.loads(a.receipt(original))
        self.assertEqual(original_receipt['result'], 'rolled_back')
        self.assertEqual(original_receipt['rollback']['recovery_plan_sha256'][:32], repair)
        with a.deployment_queue() as queue:
            self.assertFalse(any(row.get('plan_id') == original for row in queue.active()))

    def test_later_repair_stops_previous_units_even_after_legacy_queue_release(self):
        draft = self.service_draft()
        original = self.prepare(self.build(drafts=[draft] * 3, legacy=True))
        self.fixture.codes.update({'exception-check': 1, 'exception-rollback': 1})
        self.assertEqual(a.queued_run(original), 'needs_person')
        incident, original_plan = a.load(original)
        link = a.incident_link(incident, original_plan, a.read_attempt(incident))

        def repair(reason):
            return self.fixture.plan(domain='access', scripts=('apply', 'check', 'rollback'),
                                     files=[], reason=reason, recovery=link, script_targets=draft['script_targets'])

        first = repair('first repair')
        with patch.dict(self.fixture.hooks, {'exception-apply': lambda: cause_interruption()}):
            def cause_interruption():
                raise KeyboardInterrupt

            with self.assertRaises(KeyboardInterrupt):
                a.queued_run(first)
        self.assertEqual(a.status(first), 'uncertain')
        self.assertEqual(a.read_json(a.STATE / first / 'recovery-start.json'), link)
        a.write_new(incident / 'rollback-started', b'')
        a.record_operation(incident, 'rollback', {'at': a.time.time()})
        with a.deployment_queue() as queue:
            job, = [row for row in queue.active() if row.get('plan_id') == original]
            queue.update(job, 'reconciled', 'legacy_fixture_closed')
        self.assertEqual(a.recorded_outcome(incident), 'rolled_back')
        self.assertEqual(a.status(original), 'uncertain')

        second = repair('second repair')
        first_unit = a.unit(a.STATE / first, 'apply')
        with patch.object(a, 'systemd', side_effect=lambda *args: subprocess.CompletedProcess(args, 0,
                          b'active\n' if args[1:] == ('is-active', first_unit) else b'inactive\n')):
            with self.assertRaisesRegex(ValueError, 'script_still_running'):
                a.queued_run(second)
        self.assertFalse((a.STATE / second / 'attempt.json').exists())
        self.assertFalse((incident / 'reconciliation.json').exists())
        self.fixture.codes['exception-check'] = 0
        with patch.object(a, 'systemd', wraps=self.fixture.systemd) as manager:
            self.assertEqual(a.queued_run(second), 'applied')
            for phase in (a.PRECHECK, *a.SCRIPTS):
                manager.assert_any_call('/usr/bin/systemctl', 'stop', a.unit(a.STATE / first, phase))
        proof = a.read_json(incident / 'reconciliation.json')
        self.assertEqual(set(proof['corrections']), {first, second})
        self.assertEqual(json.loads(a.receipt(first))['reconciled_by'][:32], second)
        self.assertEqual(a.status(original), 'rolled_back')

    def test_rollback_receipts_require_installed_fields_binding_and_chronology(self):
        ident = self.fixture.plan()
        self.assertEqual(a.run(ident), 'applied')
        base, _ = a.load(ident)
        attempt = a.read_attempt(base)
        result = a.read_json(base / 'result.json')
        result_file = base / 'result.json'
        rollback = base / 'rollback.json'
        for bad in (
                {'result': 'rolled_back'},
                {**result, 'result': 'rolled_back', 'reason': 'fixture', 'at': attempt['at'] - 1},
                {**result, 'result': 'rolled_back', 'reason': 'fixture', 'program_sha256': '1' * 64}):
            result_file.write_bytes(a.raw(bad))
            self.assertEqual(a.outcome(base), 'uncertain')
        result_file.write_bytes(a.raw(result))
        rollback.write_bytes(a.raw({'at': result['at'] - 1e-06}))
        self.assertEqual(a.outcome(base), 'uncertain')
        self.assertIsNone(json.loads(a.receipt(ident))['rollback'])
        rollback.write_bytes(a.raw({'at': result['at']}))
        self.assertEqual(a.outcome(base), 'uncertain')
        a.write_new(base / 'rollback-started', b'invalid')
        self.assertEqual(a.outcome(base), 'uncertain')
        (base / 'rollback-started').unlink()
        rollback.unlink()
        self.assertEqual(a.rollback(ident), 'rolled_back')

    def test_applied_drift_requires_a_sealed_image_and_only_one_repair_can_close(self):
        original = self.prepare()
        run = a.run

        def introduce_drift(ident):
            result = run(ident)
            self.path.write_bytes(b'third\n')
            return result

        with patch.object(a, 'run', side_effect=introduce_drift):
            self.assertEqual(a.queued_run(original), 'applied')
        incident, manifest = a.load(original)
        self.assertEqual(a.recorded_outcome(incident), 'applied')
        self.assertEqual(a.status(original), 'needs_person')
        with a.deployment_queue() as queue:
            reservation, = [row for row in queue.active() if row.get('plan_id') == original]
            self.assertEqual(reservation['state'], 'reconcile')
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.queued_followup('rollback', original)
        self.assertFalse((incident / 'rollback-started').exists())
        link = a.incident_link(incident, manifest, a.read_attempt(incident))
        check_only = self.fixture.plan(domain='access', scripts=('check',), files=[], recovery=link)
        with self.assertRaisesRegex(ValueError, 'recovery_image_not_sealed'):
            a.ask(check_only)
        self.assertEqual(self.path.read_bytes(), b'third\n')

        expected = a.live(self.path)
        before = manifest['files'][0]['before']
        (self.src / 'original.md').write_bytes(b'old\n')

        def repair(reason):
            return self.fixture.plan(domain='access', scripts=('check',), recovery=link, reason=reason,
                files=[dict(path=str(self.path), before=expected, after=before, source='original.md')])

        first, second = repair('first correction'), repair('parallel correction')
        first_request, second_request = a.ask(first), a.ask(second)
        self.path.write_bytes(b'fourth\n')
        with self.assertRaisesRegex(ValueError, 'baseline_changed'):
            a.apply(first, first_request)
        self.assertEqual(self.path.read_bytes(), b'fourth\n')
        self.assertFalse((a.STATE / first / 'attempt.json').exists())
        self.path.write_bytes(b'third\n')
        self.assertEqual(a.apply(first, first_request), 'applied')
        with self.assertRaisesRegex(ValueError, 'recovery_incident_changed'):
            a.apply(second, second_request)
        self.assertEqual(self.path.read_bytes(), b'old\n')
        self.assertEqual(a.status(original), 'rolled_back')
        with a.deployment_queue() as queue:
            queue.refresh()
            self.assertEqual(queue.lookup('id', reservation['id'])['state'], 'reconciled')

    def test_proved_successor_chain_preserves_images_and_allows_later_controller_return(self):
        original = self.prepare()
        self.assertEqual(a.queued_run(original), 'applied')

        def successor(body):
            (self.src / 'successor.md').write_bytes(body)
            before = a.live(self.path)
            return self.fixture.plan(domain='maintenance', files=[
                dict(path=str(self.path), before=before, after=[a.sha(body), *before[1:]], source='successor.md')])

        second = successor(b'second\n')
        self.assertEqual(a.queued_run(second), 'applied')
        third = successor(b'third\n')
        self.assertEqual(a.queued_run(third), 'applied')
        receipt = json.loads(a.receipt(original))
        self.assertEqual(receipt['result'], 'superseded')
        self.assertEqual(receipt['successors'][str(self.path)], [second, third])
        with self.assertRaisesRegex(ValueError, 'nothing_to_roll_back'):
            a.rollback(original)
        self.assertEqual(self.path.read_bytes(), b'third\n')

        tool = self.path.with_name('controller-program')
        with patch.object(a, 'PROGRAM', tool):
            update = self.fixture.plan(domain='access', files=[dict(path=str(tool), before=None, source='tool.sh',
                after=[a.sha(b'new\n'), 0o644, *fixtures.ME])])
            base, plan = a.load(update)
            now = a.time.time()
            with a.exclusive(now + 10), a.house_lock(now + 10):
                with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                    a.check_controller_transition(base, plan)
                with patch.object(a.time, 'time', return_value=now + a.DAY + 1):
                    a.check_controller_transition(base, plan)
                    self.path.write_bytes(b'unknown drift\n')
                    self.assertEqual(a.status(original), 'needs_person')
                    with self.assertRaisesRegex(ValueError, 'controller_exception_in_use'):
                        a.check_controller_transition(base, plan)
        self.assertEqual(self.path.read_bytes(), b'unknown drift\n')

    def test_successor_without_completed_queue_proof_is_not_a_succession(self):
        original = self.prepare()
        self.assertEqual(a.queued_run(original), 'applied')
        body = b'third without confirmed queue\n'
        (self.src / 'third.md').write_bytes(body)
        before = a.live(self.path)
        other = self.fixture.plan(domain='maintenance', files=[
            dict(path=str(self.path), before=before, after=[a.sha(body), *before[1:]], source='third.md')])
        self.assertEqual(a.run(other), 'applied')
        self.assertEqual(a.status(original), 'needs_person')
        self.assertNotIn('successors', json.loads(a.receipt(original)))
        self.assertEqual(self.path.read_bytes(), body)

    def test_closed_unused_repair_allows_original_rollback_and_cannot_start_later(self):
        draft = self.service_draft()
        original = self.prepare(self.build(drafts=[draft] * 3, legacy=True))
        self.assertEqual(a.queued_run(original), 'applied')
        self.fixture.codes['exception-rollback'] = 1
        with self.assertRaisesRegex(ValueError, 'rollback_failed'):
            a.queued_followup('rollback', original)
        incident, plan = a.load(original)
        link = a.incident_link(incident, plan, a.read_attempt(incident))
        declined = self.fixture.plan(domain='access', scripts=('check',), files=[], recovery=link)
        self.fixture.answer = 'declined'
        reject = a.ask(declined)

        expired = self.fixture.plan(domain='access', scripts=('check',), files=[], recovery=link,
                                    script_bodies={'check': b'check the current state again\n'},
                                    reason='second correction')
        self.fixture.answer = None
        pending = a.ask(expired)
        with self.assertRaisesRegex(ValueError, 'exception_delivery_sealed'):
            a.queued_followup('rollback', original)

        stopped_at = pending['expires_at'] + 1
        self.fixture.codes['exception-rollback'] = 0
        late = fixtures.mobile.decision_record(pending, 'approved', 'ha', fixtures.OWNER.encode(), ['e' * 64])
        with patch.object(a.time, 'time', return_value=stopped_at):
            self.assertEqual(a.queued_followup('rollback', original), 'rolled_back')
            self.assertEqual(a.answered(reject), 'declined')
            saved = a.c.OWNER_STATE / (pending['operation_id'] + '.json')
            with self.assertRaises(FileExistsError):
                fixtures.mobile.save(saved, late)
            with self.assertRaisesRegex(ValueError, 'recovery_request_retired'):
                a.apply(expired, pending)
        self.assertTrue((a.STATE / declined / 'recovery-retired.json').exists())
        self.assertTrue((a.STATE / expired / 'recovery-retired.json').exists())

    def test_lower_risk_history_stays_sealed_and_final_decision_stays_high(self):
        draft = a.exception_draft(self.build(check=False))
        low = {**draft, 'risk': 'low'}
        medium = {**draft, 'risk': 'medium'}
        with self.assertRaisesRegex(ValueError, 'exception_scope_refused'):
            self.prepare(self.build(drafts=[low, medium, medium], legacy=True))
        entry = {**draft['files'][0], 'path': str(self.path.with_name('extra.md')), 'source': 'extra.md'}
        (self.src / 'extra.md').write_bytes(b'new\n')
        wider = {**draft, 'files': [*draft['files'], entry]}
        with self.assertRaisesRegex(ValueError, 'exception_scope_changed'):
            self.prepare(self.build(drafts=[low, medium, wider], legacy=True))
        ident = self.prepare(self.build(drafts=[low, medium, draft], legacy=True))
        base, plan = a.load(ident)
        for item, historical in zip(plan['review']['rounds'], [low, medium, draft]):
            ref = item['draft']
            body = a.sealed(base, ref['source'], ref['sha256'])
            self.assertEqual(body, a.raw({**historical, 'schema': 1, 'review': None}) + b'\n')
        self.assertEqual(a.ask(ident)['level'], 'high')

    def test_unspent_correction_does_not_extend_the_original_rollback_window(self):
        original = self.prepare()
        self.assertEqual(a.queued_run(original), 'applied')
        base, plan = a.load(original)
        link = a.incident_link(base, plan, a.read_attempt(base))
        self.path.write_bytes(b'observed drift\n')
        observed = a.live(self.path)
        (self.src / 'old.md').write_bytes(b'old\n')
        repair = self.fixture.plan(domain='access', scripts=('check',), recovery=link,
                files=[dict(path=str(self.path), before=observed, after=plan['files'][0]['before'], source='old.md')])
        self.fixture.answer = 'declined'
        a.ask(repair)
        self.path.write_bytes(b'new\n')
        with patch.object(a.time, 'time', return_value=a.read_attempt(base)['at'] + a.DAY + 1):
            with self.assertRaisesRegex(ValueError, 'new_plan_required'):
                a.rollback(original)
        self.assertFalse((base / 'rollback-started').exists())
        self.assertFalse((a.STATE / repair / 'recovery-retired.json').exists())

    def test_legacy_final_bytes_are_bound_and_owner_summary_can_be_shorter(self):
        draft = self.service_draft()
        draft['summary'] = {'pt-BR': 'Texto original. ' * 14, 'en': 'Original summary. ' * 12}
        plan = self.build(drafts=[draft] * 4, legacy=True)
        plan['review']['owner_summary'] = {'pt-BR': 'Atualiza o túnel.', 'en': 'Updates the tunnel.'}
        last = plan['review']['rounds'][-1]
        original = self.src / last['draft']['source']
        altered = {**json.loads(original.read_bytes()), 'reason': 'Different original rationale'}
        original.write_bytes(a.raw(altered))
        last['draft']['sha256'] = a.sha(original.read_bytes())
        with self.assertRaisesRegex(ValueError, 'exception_candidate_changed'):
            self.prepare(plan)
        plan = self.build(drafts=[draft] * 4, legacy=True)
        plan['review']['owner_summary'] = {'pt-BR': 'Atualiza o túnel.', 'en': 'Updates the tunnel.'}
        ident = self.prepare(plan)
        shown = fixtures.mobile.prompt(a.ask(ident))['message']
        self.assertIn('Atualiza o túnel.', shown)
        self.assertIn('Impedimento 4.', shown)
        self.assertEqual(a.load(ident)[1]['summary'], draft['summary'])

    def test_service_precheck_failure_and_persistent_rollback_failure(self):
        ident = self.prepare(self.build(drafts=[self.service_draft()] * 3, legacy=True))
        request = a.ask(ident)
        self.fixture.codes['exception-precheck'] = 1
        with patch.object(a, 'PRECHECK_RETRY', 0), self.assertRaisesRegex(ValueError, 'precheck_failed'):
            a.apply(ident, request)
        self.assertFalse(json.loads(a.receipt(ident))['owner_override'])
        self.fixture.codes.update({'exception-precheck': 0, 'exception-check': 1, 'exception-rollback': 1})
        self.assertEqual(a.apply(ident, request), 'needs_person')
        self.assertEqual(a.status(ident), 'needs_person')
        self.fixture.codes['exception-rollback'] = 0
        self.assertEqual(a.queued_followup('rollback', ident), 'rolled_back')
        self.assertEqual(self.fixture.ran.count('exception-apply'), 1)

    def test_fileless_service_decline_cannot_be_hidden_by_new_review_or_source_name(self):
        draft = self.service_draft()
        first = self.prepare(self.build(drafts=[draft] * 3))
        self.fixture.answer = 'declined'
        self.assertEqual(a.queued_run(first), 'declined')
        apply = draft['scripts']['apply']
        (self.src / 'renamed.sh').write_bytes((self.src / apply['source']).read_bytes())
        amended = {**draft, 'scripts': {**draft['scripts'], 'apply': {**apply, 'source': 'renamed.sh'}}}
        second = self.prepare(self.build(drafts=[amended] * 3, delivery='e', evidence=30))
        with self.assertRaisesRegex(ValueError, 'plan_declined'):
            a.ask(second)
        self.assertEqual(self.fixture.ran, [])

    def test_duet_can_reduce_scope_and_add_or_remove_files(self):
        files = []
        for i in range(6):
            name = f'added-{i}.py'
            path = self.fixture.house / 'service' / name
            path.parent.mkdir(exist_ok=True)
            content = f'fixture {i}\n'.encode()
            (self.src / name).write_bytes(content)
            files.append(dict(path=str(path), before=None, after=[a.sha(content), 0o644, *fixtures.ME], source=name))
        removed = Path(files[0]['path'])
        removed.write_bytes(b'old service file')
        files[0].update(before=a.live(removed), after=None, source=None)
        wider = self.service_draft(files=files)
        narrower = {**wider, 'files': files[:-1]}
        with self.assertRaisesRegex(ValueError, 'exception_scope_changed'):
            self.prepare(self.build(drafts=[narrower, wider, wider], legacy=True))
        ident = self.prepare(self.build(drafts=[wider, wider, narrower], legacy=True))
        self.assertEqual(a.queued_run(ident), 'applied')
        self.assertFalse(removed.exists())
        self.assertTrue(Path(files[1]['path']).exists())
        self.assertEqual(a.queued_followup('rollback', ident), 'rolled_back')
        self.assertEqual(removed.read_bytes(), b'old service file')
        self.assertFalse(Path(files[1]['path']).exists())

    def test_pc_marker_hash_suffix_may_rotate_only_for_a_single_added_file(self):
        (self.src / 'pc.json').write_bytes(b'{}')
        plan = self.build(check=False)
        template = a.exception_draft(plan)
        drafts = [{**template, 'domain': 'access', 'files': [{
            'path': f'/usr/local/lib/pc-install-{n:064x}.json', 'before': None,
            'after': [a.sha(b'{}'), 0o644, *fixtures.ME], 'source': 'pc.json'}]} for n in range(3)]
        with patch.object(a, 'ROOTS', (*a.ROOTS, Path('/usr/local/lib'))):
            ident = self.prepare(self.build(drafts=drafts, legacy=True))
            self.assertEqual(a.load(ident)[1]['files'], drafts[-1]['files'])
            drafts[-1]['files'][0]['path'] = '/usr/local/lib/unrelated.json'
            with self.assertRaisesRegex(ValueError, 'exception_scope_changed'):
                self.prepare(self.build(drafts=drafts, legacy=True, delivery='e', evidence=30))

    def test_refuses_trivial_or_favourable_report_bytes(self):
        for body in (b'', b'This was fabricated.\nVERDICT: objected\n',
                     b'The recovery procedure includes all required checks.\n'
                     b'The deployment scope is bounded and approved.\nVERDICT: approved\n'):
            plan = self.build()
            rounds = plan['review']['rounds']
            (self.src / rounds[0]['source']).write_bytes(body)
            rounds[0]['sha256'] = a.sha(body)
            self.relink(rounds)
            with self.assertRaisesRegex(ValueError, 'exception_review_refused'):
                self.prepare(plan)


if __name__ == '__main__':
    unittest.main()
