"""Owner approval for reviewed administrative changes outside Node-RED flows.

Reuses the installed owner transport and its receipt checks. This program can
ask, wait and apply; it has no way to approve. One sealed plan, one exact
approval, one attempt. No answer, a refusal or any drift means no change.
A plan may carry a precheck, reviewed to only read. It runs as root before the
owner is asked and again before the approval is spent. If it fails, nothing is
installed and the approval stays usable until it expires.
"""
import ast
import base64
import contextlib
import ctypes
import fcntl
import grp
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import signal
import sqlite3
import stat
import types
import subprocess
import sys
import tempfile
import time

PROTOCOL = 'casa-admin-protocol-1'
LOADED_PROGRAM_SHA256 = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()

ADMIN = Path('/usr/local/lib/raspberry-nodered-admin')
sys.path.insert(0, str(ADMIN))
import coordination as c  # noqa: E402  Root-owned, sealed by the Node-RED policy.
from engine import SHA, digest, exact, need, raw, valid_id  # noqa: E402

STATE = Path('/var/lib/raspberry-admin-approval')
REQUESTS = Path('/var/lib/raspberry-nodered-admin/owner-requests')
PROC = Path('/proc')
HOUSE = Path('/mnt/data/docker')
HOUSE_LOCK = HOUSE / '.daily-maintenance.lock'
DOMAINS = ('backup', 'home-assistant', 'maintenance', 'diagnostics', 'deployment', 'access')
WAIT = 900
HELD_LOCKS = []
PLAN_DAILY, DAY = 3, 86400
CHANNEL_DAILY = None  # No aggregate quota. The owner still decides each request.
ROOTS = (HOUSE, Path('/usr/local/lib'), Path('/usr/local/sbin'), Path('/etc/systemd/system'))
# Flows have their own API and reviewers. HA storage only changes through HA.
# The rest is credentials, locks, triggers or state written by live services.
REFUSED = re.compile(r'(^|/)(\.git|\.storage|\.cloud|\.ssh|\.local-secrets|\.local-state|\.env[^/]*|'
                     r'secrets?\.yaml|passwd|zigbee2mqtt|flows(_cred)?\.json|[^/]*-trigger|'
                     r'[^/]*\.lock|[^/]*\.db[^/]*)(/|$)|/bindings/private(/|$)')
CONTROL = re.compile(r'raspberry-nodered-(admin|owner)|raspberry-admin-approval|aprovar-nodered')
NODERED_DOSSIER = Path('/usr/local/sbin/raspberry-nodered-dossier')
NODERED_RECEIVER = Path('/usr/local/lib/raspberry-nodered-review/pc/receive.py')
NODERED_TEMPLATE = Path('/etc/systemd/system/raspberry-nodered-admin@.service')
NODERED_MIGRATION = 'signed-low-risk-objection-v1'
NODERED_MCP_PROOF_V1 = 'nodered-mcp-attestation-v1'
NODERED_MCP_PROOF = 'nodered-mcp-attestation-v2'
NODERED_OBSERVE_SECONDS = 16
NODERED_SOCKET = 'raspberry-nodered-admin.socket'
NODERED_INSTANCE = re.compile(r'raspberry-nodered-admin@[0-9]+-[0-9]+-[0-9]+\.service')
NODERED_CGROUPS = Path('/sys/fs/cgroup')
NODERED_SELECTION_CONTROL = re.compile(
    r'^/(?:usr/local/lib|usr/local/sbin|etc/systemd/system)/'
    r'(?:raspberry-nodered-(?:admin|owner|review|dossier|runtime-metadata)'
    r'|aprovar-nodered)(?:[./@-]|$)')
NODERED_SELECTION_REFERENCE = re.compile(
    rb'(?<![a-zA-Z0-9._-])(?:raspberry-nodered-dossier|/var/lib/raspberry-nodered-review-pc/selected\.json)'
    rb'(?![a-zA-Z0-9._-])')
# These wait for the house lock that is held while a script runs.
LOCKED = re.compile(rb'daily-maintenance\.lock|process-git-backup-request|run-daily-host-update|\bflock\b')
NAME = re.compile(r'[a-z0-9][a-z0-9._-]{0,63}')
SCRIPTS = ('apply', 'check', 'rollback')
PRECHECK = 'precheck'
PRECHECK_RETRY, PRECHECK_PAUSE = 120, 10
CONTROLLER_PRECHECK_CLOSED = 'administrative_precheck_closed_without_effect'
PRECHECK_UNPROVEN = 'precheck_closure_unproven'
PRECHECK_RECORD = re.compile(r'precheck-([0-9a-f]{32})-(start|end)\.json')
PRECHECK_LOG = re.compile(r'controller-precheck-[0-9a-f]{8}\.log')
CONTROLLER_PROBE_MARKER = 'controller-executor-bash-ok'
CONTROLLER_PROBE_TIMEOUT = 15
PRECHECK_LIMITS = ['-p', 'RuntimeMaxSec=60', '-p', 'ProtectSystem=strict', '-p', 'ProtectHome=read-only', '-p', 'PrivateTmp=yes',
                   '-p', 'NoNewPrivileges=yes', '-p', 'InaccessiblePaths=-/run/dbus/system_bus_socket -/run/systemd/private']
LEFT = 'admin-approval'
EXCEPTION_SCHEMA = 3
CONTINUITY_PROTOCOL = 'admin-schema3-recovery-v5'
CORRECTION_TEXTS = ('changes', 'checks', 'remaining')
CORRECTION_NOTICE = {'pt-BR': 'Correções após a última revisão.', 'en': 'Changes after the last review.'}
LEGACY_DRAFT_REVIEW = {'verdict': 'approved', 'reviewer': 'codex gpt-6.2-sol high (casa-revisao)',
                       'source': 'parecer.md', 'sha256': '0' * 64}
TERMINAL_PUBLIC_KEY = Path('/etc/raspberry-nodered-owner/terminal.pub')
PC_INSTALL_MARKER = re.compile(r'/usr/local/lib/pc-install-[0-9a-f]{64}\.json')
REVIEW_VERDICT = re.compile(r'(?im)^[ \t#>*_-]*(?:veredito|verdict)[ \t*_]*:[ \t*_]*([^\n]+)$')
SUDO_RULE_PATH_SHA256 = '9a2e11b82ebec2c1314607500d32bf5edd3be5a8454afb29a7d53c2072f5f7f1'
SUDO_MODE_NOTICE = {
    'pt-BR': 'Trocar a permissão de 0640 para 0440 da regra sudo autorizada e conferir a política efetiva.',
    'en': 'Change the authorized sudo rule mode from 0640 to 0440 and verify the effective policy.',
}

# Installed separately by an access plan. A request cannot supply the driver.
GATE_DRIVER = Path('/usr/local/lib/raspberry-admin-approval/gate-hold-v1.sh')
GATE_COPY = 'gate-hold-v1.sh'
GATE_MARKER = '.gate-hold-v1'
GATE_UNIT = 'raspberry-admin-approval-gate-hold-v1.service'
GATE_NOTICE = {
    'engage': {
        'pt-BR': 'Bloquear novos pulsos na garagem e em pedestres durante a manutenção. Manter OFF e leituras. A retirada precisa de outro plano aprovado.',
        'en': 'Block new pulses at both the garage and pedestrian gates for maintenance. Keep OFF and reads available. Removal requires a separate approved plan.',
    },
    'release': {
        'pt-BR': 'Retirar o bloqueio temporário da garagem e de pedestres após verificar os dois relés desligados e a fila vazia. Sem pulso de teste.',
        'en': 'Remove the garage and pedestrian gate maintenance hold after verifying both relays off and the queue empty. No test pulse.',
    },
}


def sha(body):
    return hashlib.sha256(body).hexdigest()


def sync_folder(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def rename(folder, one, two, flags):
    """flags: 1 refuses to replace, 2 exchanges both names."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(folder, os.fsencode(one), folder, os.fsencode(two), flags):
        number = ctypes.get_errno()
        raise OSError(number, os.strerror(number))


def write_new(path, body):
    """Complete or absent, and never over an existing file."""
    temp = path.with_name('.' + secrets.token_hex(16))
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(body)
            stream.flush()
            os.fsync(stream.fileno())
        rename(-100, temp, path, 1)
    finally:
        temp.unlink(missing_ok=True)
    sync_folder(path.parent)


def read_regular(path, maximum=8 * 1024 * 1024, folder=None):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= maximum, 'file_refused')
        # An ACL would be lost, and the group bits would then mean something else.
        need(folder is None or not os.listxattr(stream.fileno()), 'extended_attributes_refused')
        return stream.read(maximum + 1), info


def read_json(path):
    body, _ = read_regular(path, 262144)
    need(len(body) <= 262144, 'file_refused')
    return decode_json(body)


def decode_json(body):
    try:
        return c.decode(body)
    except (RecursionError, UnicodeError):
        raise ValueError('json_refused') from None


@contextlib.contextmanager
def parent(path):
    """Each folder is opened without following links and then used by descriptor."""
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for name in path.parts[1:-1]:
            try:
                child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            except OSError:
                raise ValueError('target_refused') from None
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def entry_at(folder, name):
    """Content and metadata as one value; None when absent."""
    try:
        body, info = read_regular(name, folder=folder)
    except FileNotFoundError:
        return None
    return [sha(body), stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid]


def live(path):
    with parent(path) as folder:
        return entry_at(folder, path.name)


def target(text):
    need(type(text) is str, 'target_refused')
    path = Path(text)
    need(text.isprintable() and path.is_absolute() and str(path) == text
         and '..' not in path.parts and any(root in path.parents for root in ROOTS)
         and not REFUSED.search(text), 'target_refused')
    return path


def level(plan):
    """Declared risk can only raise the computed one."""
    def simple(item):
        path, before, after = Path(item['path']), item['before'], item['after']
        text = (HOUSE / 'homeassistant/dashboards' in path.parents and path.suffix == '.yaml'
                or HOUSE / 'docs' in path.parents and path.suffix == '.md')
        return text and after is not None and (after[1:] == before[1:] if before else after[1] == 0o644)
    medium = (plan['risk'] == 'medium' and plan['domain'] not in ('access', 'deployment')
              and not plan['scripts'] and all(map(simple, plan['files'])))
    return 'medium' if medium else 'high'


def coherent(plan):
    """The title the owner reads must match what is touched."""
    paths = [item['path'] for item in plan['files']]
    if exceptional(plan):
        paths += plan.get('script_targets', [])
    for name in paths:
        path, domain = Path(name), plan['domain']
        need(not CONTROL.search(name) or domain == 'access', 'domain_refused')
        need(HOUSE in path.parents or domain not in ('backup', 'home-assistant'), 'domain_refused')
        need(domain != 'home-assistant' or HOUSE / 'homeassistant' in path.parents, 'domain_refused')


def gate_driver(plan):
    # A pre-existing regular root-only program, never a caller-selected path.
    gate = plan['gate_hold']
    registration = STATE / gate['driver_plan']
    _, record = load(registration.name)
    need(record['schema'] == 1 and not record['scripts'] and
         record['domain'] == 'access' and record['risk'] == 'high' and
         len(record['files']) == 1 and record['files'][0]['path'] == str(GATE_DRIVER) and
         record['files'][0]['after'] == [gate['driver_sha256'], 0o600, 0, 0] and
         outcome(registration) == 'applied', 'gate_driver_refused')
    with parent(GATE_DRIVER) as folder:
        directory = os.fstat(folder)
        need(directory.st_uid == 0 and not directory.st_mode & 0o022, 'gate_driver_refused')
        body, info = read_regular(GATE_DRIVER.name, folder=folder)
    need((info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (0, 0, 0o600)
         and body and sha(body) == plan['gate_hold']['driver_sha256']
         and not LOCKED.search(body), 'gate_driver_refused')
    return body


def gate_check(plan):
    marker = STATE / GATE_MARKER
    if plan['schema'] != 2:
        # Keep the release path intact during a maintenance window.
        if os.path.lexists(marker):
            need(not any(GATE_DRIVER.parent in Path(i['path']).parents or
                         i['path'] == '/usr/local/sbin/raspberry-admin-approval'
                         for i in plan['files']), 'gate_hold_active')
        return
    gate = plan['gate_hold']
    if gate['action'] == 'engage':
        need(not os.path.lexists(marker), 'gate_hold_active')
    else:
        need(os.path.lexists(marker) and read_json(marker) == {
            'engagement': gate['engagement'], 'driver_plan': gate['driver_plan'],
            'driver_sha256': gate['driver_sha256']
        }, 'gate_hold_mismatch')
    gate_driver(plan)


def facts(plan):
    if 'operation' in plan:
        return SUDO_MODE_NOTICE
    if plan.get('schema') == 2:
        gate = plan['gate_hold']
        ref = gate['engagement'] or digest(plan)
        suffix = f" {GATE_COPY} {gate['driver_sha256'][:12]} / {ref[:12]}."
        return {'pt-BR': 'Executa como administrador a proteção dos dois portões.' + suffix,
                'en': 'Runs the two-gate protection as administrator.' + suffix}
    if controller_successor(plan):
        return {'pt-BR': f'Troca apenas o controlador {PROGRAM}. Verificações isoladas após o aceite.',
                'en': f'Replaces only the controller {PROGRAM}. Isolated checks after approval.'}
    files = plan['files']
    ordered = sorted(files, key=lambda i: (not CONTROL.search(i['path']), HOUSE in Path(i['path']).parents, i['after'] is not None))
    names = [str(Path(i['path']).relative_to(HOUSE)) if HOUSE in Path(i['path']).parents else i['path']
             for i in (ordered if exceptional(plan) else ordered[:3])]
    if exceptional(plan):
        targets = plan.get('script_targets', [])
        folders = {}
        for name in names:
            path = Path(name)
            folders.setdefault(str(path.parent), []).append(path.name)
        names = [folder + '/' + ('{' + ', '.join(group) + '}' if len(group) > 1 else group[0])
                 for folder, group in folders.items()]
        return {'pt-BR': 'Alcance: ' + ', '.join(names or ['sem arquivos diretos']) +
                ('. Scripts após aceite (root): ' + ', '.join(targets or ['conferência'])
                 if plan['scripts'] else ''),
                'en': 'Scope: ' + ', '.join(names or ['no direct files']) +
                ('. Scripts after approval (root): ' + ', '.join(targets or ['checks'])
                 if plan['scripts'] else '')}
    more = len(files) - len(names)
    gone = sum(i['after'] is None for i in files)
    control = any(CONTROL.search(i['path']) for i in files)
    def text(count, others, removed, script, own):
        parts = [count.format(len(files)) + (' (' + ', '.join(names) + (others.format(more) if more else '') + ')'
                                             if names else '')]
        parts += [removed.format(gone)] if gone else []
        parts += [script] if plan['scripts'] else []
        parts += [own] if control else []
        return '; '.join(parts) + '.'
    pt, en = 'executa programa como administrador', 'runs a program as administrator'
    value = {'pt-BR': 'Alcance: ' + text('{} arquivo(s)', ' e mais {}', '{} removido(s)',
                                         pt, 'altera o controle de aprovação'),
             'en': 'Scope: ' + text('{} file(s)', ' and {} more', '{} removed',
                                    en, 'changes the approval control')}
    if 'recovery' in plan:
        incident = plan['recovery']['plan_sha256'][:32]
        value['pt-BR'] += f' Recuperação do incidente {incident}.'
        value['en'] += f' Recovery of incident {incident}.'
    need(all(len(v) <= 400 for v in value.values()), 'summary_refused')
    return value


def notice_reference(plan):
    return digest(['admin-owner-notice-v1', plan, facts(plan)])


def notice(plan):
    scope = facts(plan)
    if not exceptional(plan):
        return plan['summary'], scope
    full = exception_notice(plan, scope)
    if len(raw(full)) <= 3400:
        return full
    return exception_notice(plan, scope, compact=True)


def exception_notice(plan, scope, *, compact=False):
    def excerpt(text, limit):
        text = text.strip()
        return text if len(text) <= limit else text[:limit - 1].rstrip() + '…'

    summary, detail = {}, {}
    review = plan['review']
    rounds = review['rounds']
    correction = review.get('correction')
    version = (correction if correction is not None else rounds[-1])['candidate_sha256'][:12]
    for lang, warning in (
            ('pt-BR', f'ATENÇÃO: {len(rounds)} PARECERES DESFAVORÁVEIS. Decisão excepcional.'),
            ('en', f'WARNING: {len(rounds)} UNFAVOURABLE REVIEWS. Exceptional decision.')):
        labels = ('Ajustes', 'Testes', 'Riscos') if lang == 'pt-BR' else ('Changes', 'Checks', 'Risks')
        if correction is not None:
            warning += ' ' + CORRECTION_NOTICE[lang]
        warning += f" {'Versão' if lang == 'pt-BR' else 'Version'} {version}."
        effects = review.get('owner_summary', plan['summary'])[lang]
        entries = [warning]
        for round_ in rounds:
            entries.append(f"[{round_['round']}] " + ' / '.join(o[lang] for o in round_['objections']))
        if correction is not None:
            entries.extend(f'{label} {correction[key][lang]}' for label, key in zip(labels, CORRECTION_TEXTS))
        entries += [effects, scope[lang]]
        # Keep the alert and the objections ahead of the proposed effect.
        # Never discard or truncate a supplied objection to fit the channel.
        message = ' '.join(entries)
        split = message.rfind(' ', len(warning), 241)
        if compact or split <= 0 or len(message) - split - 1 > 400 or not message[split + 1:].strip():
            ref = f'inspect {digest(plan)[:32]} {notice_reference(plan)}'
            added = sum(item['before'] is None for item in plan['files'])
            removed = sum(item['after'] is None for item in plan['files'])
            changed = len(plan['files']) - added - removed
            targets = len(plan.get('script_targets', ()))
            counts = (f'{added} adições, {changed} alterações, {removed} remoções'
                      if lang == 'pt-BR' else f'{added} additions, {changed} changes, {removed} removals')
            if controller_successor(plan):
                counts += ', troca do controlador' if lang == 'pt-BR' else ', controller replacement'
            elif plan['scripts']:
                counts += (f', scripts root com {targets} alvos'
                           if lang == 'pt-BR' else f', root scripts with {targets} targets')
            guidance = 'Leia íntegra antes de decidir' if lang == 'pt-BR' else 'Read full evidence before deciding'
            if correction is not None:
                summary[lang] = f'{warning} {excerpt(effects, 100)}'
                changes = excerpt(correction['changes'][lang], 70)
                remaining = excerpt(correction['remaining'][lang], 70)
                detail[lang] = f'{labels[0]} {changes} {labels[2]} {remaining} ({counts}). {guidance}. {ref}'
                continue
            message = f'{warning} {effects} ({counts}). {guidance}. {ref}'
            # Keep the command and both identifiers in one field.
            split = message.rfind(' ', len(warning), min(241, message.index(ref)))
            need(split > 0, 'exception_notice_too_long')
        summary[lang], detail[lang] = message[:split], message[split + 1:]
    bilingual(summary, 240, 'exception_notice_too_long')
    bilingual(detail, 400, 'exception_notice_too_long')
    return summary, detail


def sudo_rule(path):
    # Pin the installed rule without embedding the local account identifier.
    need(type(path) is str and path.isascii() and sha(path.encode()) == SUDO_RULE_PATH_SHA256,
         'operation_refused')
    rule = Path(path)
    need(re.fullmatch(r'99-[a-z_][a-z0-9_-]*-admin', rule.name), 'operation_refused')
    return rule


def validate_operation(plan):
    operation = plan['operation']
    exact(operation, ('name',), 'operation_refused')
    need(operation['name'] == 'sudo-mode'
         and plan['schema'] == 1 and plan['domain'] == 'access' and plan['risk'] == 'high'
         and plan['scripts'] == {} and not {'script_targets', 'rollback_flow_sha256'} & plan.keys()
         and type(plan['files']) is list, 'operation_refused')
    files = plan['files']
    need(len(files) == 1, 'operation_refused')
    item, = files
    exact(item, ('path', 'source', 'before', 'after'), 'operation_refused')
    before, after = item['before'], item['after']
    need(sudo_rule(item['path']) and item['source'] is None
         and type(before) is list and len(before) == 4 and valid_id(before[0], SHA)
         and before[1:] == [0o640, 0, 0] and after == [before[0], 0o440, 0, 0]
         and all(type(n) is int for n in before[1:] + after[1:]), 'operation_refused')


# Versioned literal edits. Inputs are installed Root-owned images, never plan data.
NODERED_OBJECTION_EDITS = {
    'coordination': (
        (b'\n'
         b"OWNER_SOCKET = '/run/raspberry-nodered-owner.sock'\n",
         b'\n'
         b'def owner_request_level(level, review):\n'
         b'    """Select the existing owner protocol from the local risk and sealed review."""\n'
         b"    effects = review.get('effect_review')\n"
         b"    if level == 'low':\n"
         b"        need(effects == {'device_tests': [], 'startup_effects': [], 'sensitive_effects': []},\n"
         b"             'exact_effect_review_required')\n"
         b'        # The verifier derives this field from signed objections. Use the\n'
         b'        # single-decision protocol while keeping the underlying risk low.\n'
         b"        return 'medium' if 'owner_arbitration' in review else None\n"
         b"    exact(effects, ('device_tests', 'startup_effects', 'sensitive_effects'), 'exact_effect_review_required')\n"
         b"    need(all(type(v) is list and len(v) <= 128 for v in effects.values()) and not effects['device_tests'],\n"
         b"         'device_testing_not_in_administration_scope')\n"
         b"    if effects['sensitive_effects'] or effects['startup_effects'] or review.get('notification_only') is not True:\n"
         b"        return 'high'\n"
         b'    return level\n'
         b'\n'
         b'\n'
         b"OWNER_SOCKET = '/run/raspberry-nodered-owner.sock'\n",),
        (b"        level = local_risk(plan, profile, reviewed_notice=review.get('notification_only'))\n"
         b"        if level == 'low':\n"
         b'            # Exact prior consent is in the protected policy. No client assertion of safety.\n'
         b"            need(review.get('effect_review') == {'device_tests': [], 'startup_effects': [], 'sensitive_effects': []}, 'exact_effect_review_required')\n"
         b'            if binding is not None:\n',
         b"        level = local_risk(plan, profile, reviewed_notice=review.get('notification_only'))\n"
         b'        request_level = owner_request_level(level, review)\n'
         b'        if request_level is None:\n'
         b'            # Exact prior consent is in the protected policy. No client assertion of safety.\n'
         b'            if binding is not None:\n',),
        (b"                    'expires_at': expiry}\n"
         b"        effects = review.get('effect_review')\n"
         b"        exact(effects, ('device_tests', 'startup_effects', 'sensitive_effects'), 'exact_effect_review_required')\n"
         b"        need(all(type(v) is list and len(v) <= 128 for v in effects.values()) and not effects['device_tests'],\n"
         b"             'device_testing_not_in_administration_scope')\n"
         b"        if effects['sensitive_effects'] or effects['startup_effects'] or review.get('notification_only') is not True:\n"
         b"            level = 'high'\n"
         b"        summary = review.get('owner_summary')\n",
         b"                    'expires_at': expiry}\n"
         b"        effects = review['effect_review']\n"
         b"        summary = review.get('owner_summary')\n",),
        (b"                 for v in summary.values()), 'owner_summary_required')\n"
         b"        request = {'operation_id': operation_id, 'level': level, 'summary': summary,\n"
         b"                   'issued_at': review['observed_at'], 'expires_at': expiry - 90,\n"
         b"                   'binding_sha256': digest([bound, review, proof, self.root_policy_sha256, owner_identities()])}\n"
         b"        if level == 'high':\n"
         b"            request['confirmation'] = 'single_v1'\n",
         b"                 for v in summary.values()), 'owner_summary_required')\n"
         b"        request = {'operation_id': operation_id, 'level': request_level, 'summary': summary,\n"
         b"                   'issued_at': review['observed_at'], 'expires_at': expiry - 90,\n"
         b"                   'binding_sha256': digest([bound, review, proof, self.root_policy_sha256, owner_identities()])}\n"
         b"        if request_level == 'high':\n"
         b"            request['confirmation'] = 'single_v1'\n",),
        (b"                need(sealed_json(target) == record, 'owner_response_invalid')\n"
         b"        result = {'risk_level': level, 'decision': decision, 'expires_at': expiry,\n"
         b"                  'respond_before': request['expires_at']}\n",
         b"                need(sealed_json(target) == record, 'owner_response_invalid')\n"
         b"        result = {'risk_level': request_level, 'decision': decision, 'expires_at': expiry,\n"
         b"                  'respond_before': request['expires_at']}\n",),
        (b"            if effects['sensitive_effects']:\n"
         b"                need(level == 'high' and audit.get('steps') == owner_approval_steps(request)\n"
         b"                     and audit.get('request_sha256') == digest(request)\n",
         b"            if effects['sensitive_effects']:\n"
         b"                need(request_level == 'high' and audit.get('steps') == owner_approval_steps(request)\n"
         b"                     and audit.get('request_sha256') == digest(request)\n",),
        (b'            value = self._review(binding)\n'
         b'            self.check_effect_review(binding, value)\n',
         b'            value = self._review(binding)\n'
         b"            need('owner_arbitration' not in value, 'owner_confirmation_missing')\n"
         b'            self.check_effect_review(binding, value)\n',),
    ),
    'receiver': (
        (b'    finally:os.close(fd)\n'
         b'def needs_owner(m,p,co,mod):\n'
         b'    # An objection may proceed only where the coordinator asks the owner: once\n'
         b'    # for medium, twice for high. The summary always counts the objections. It never\n'
         b'    # asks about a pre-authorized (low) plan.\n'
         b"    level=mod.local_risk(p,mod.owner_profile(co.engine_policy),reviewed_notice=m['notification_only'])\n"
         b"    need(level in ('medium','high'))\n"
         b'def close(op,ch,co):\n',
         b'    finally:os.close(fd)\n'
         b'def require_owner_route(m,p,co,mod,review):\n'
         b"    level=mod.local_risk(p,mod.owner_profile(co.engine_policy),reviewed_notice=m['notification_only'])\n"
         b"    need(mod.owner_request_level(level,review) in ('medium','high'))\n"
         b'def close(op,ch,co):\n',),
        (b'    _,actual=r.inspect(key,op);need(r.raw(actual)==r.raw(p))\n'
         b"    if 'owner_arbitration' in e['reviewFields']:needs_owner(m,p,co,mod)\n"
         b'    now=time.time();r.window(p,now)\n',
         b'    _,actual=r.inspect(key,op);need(r.raw(actual)==r.raw(p))\n'
         b"    if 'owner_arbitration' in e['reviewFields']:require_owner_route(m,p,co,mod,e['reviewFields'])\n"
         b'    now=time.time();r.window(p,now)\n',),
    ),
    'selector': (
        (b"validate it here exactly as in a round; both signed verdicts and the owner's answer\n"
         b'are still required for the flow, except the comment-only edits the policy already\n'
         b'preauthorizes. WHO names the AI that acted, since the account is shared. Without an archive, an already installed dossier\n'
         b'is selected again. Nothing installed is ever replaced or removed.\n'
         b'"""\n',
         b"validate it here exactly as in a round; both signed verdicts and the owner's answer\n"
         b'are still required for the flow, except edits without objections that the policy\n'
         b'already preauthorizes. WHO names the AI that acted, since the account is shared.\n'
         b'Without an archive, an already installed dossier is selected again. Nothing\n'
         b'installed is ever replaced or removed.\n'
         b'"""\n',),
        (b'    profile = mod.owner_profile(co.engine_policy)\n'
         b"    level = mod.local_risk(plan, profile, reviewed_notice=admission['notification_only'])\n"
         b"    effects = admission['effect_review']\n"
         b"    if effects['startup_effects'] or effects['sensitive_effects'] or admission['notification_only'] is not True:\n"
         b"        level = 'high'\n"
         b'    request = {\n',
         b'    profile = mod.owner_profile(co.engine_policy)\n'
         b"    risk = mod.local_risk(plan, profile, reviewed_notice=admission['notification_only'])\n"
         b'    level = mod.owner_request_level(risk, admission)\n'
         b'    request = {\n',),
    ),
}


def nodered_migration_files():
    return {'policy': (ADMIN / 'policy.json', 0o600), 'coordination': (ADMIN / 'coordination.py', 0o644),
            'receiver': (NODERED_RECEIVER, 0o600), 'selector': (NODERED_DOSSIER, 0o755)}


def nodered_phase(phase):
    return f'{NODERED_MIGRATION} {phase}\n'.encode()


def validate_nodered_migration_shape(plan, *, history=False):
    expected = {str(path): (path.name, mode) for path, mode in nodered_migration_files().values()}
    need(plan['domain'] == 'access' and plan['risk'] == 'high' and len(plan['files']) == len(expected)
         and {item['path'] for item in plan['files']} == expected.keys()
         and plan.get('script_targets') == [str(NODERED_TEMPLATE)]
         and set(plan['scripts']) == {PRECHECK, *SCRIPTS}, 'nodered_migration_scope')
    for item in plan['files']:
        name, mode = expected[item['path']]
        need(item['source'] == name and item['before'] is not None and item['after'] is not None
             and item['before'][1:] == item['after'][1:] == [mode, 0, 0], 'nodered_migration_scope')
    if history:
        need('nodered_migration' not in plan, 'nodered_migration_scope')
        return
    spec = plan['nodered_migration']
    exact(spec, ('kind', 'unit_before_sha256', 'unit_after_sha256'), 'nodered_migration_scope')
    need(spec['kind'] == NODERED_MIGRATION and valid_id(spec['unit_before_sha256'], SHA)
         and valid_id(spec['unit_after_sha256'], SHA) and spec['unit_before_sha256'] != spec['unit_after_sha256'],
         'nodered_migration_scope')
    for name, reference in plan['scripts'].items():
        need(reference == {'source': f'nodered-{name}.txt', 'sha256': sha(nodered_phase(name))},
             'nodered_migration_phase')


def nodered_migration_images(before):
    """Derive the entire allowed successor from the trusted before images."""
    need(set(before) == {*nodered_migration_files(), 'unit'}, 'nodered_migration_image')
    result = {}
    for role, edits in NODERED_OBJECTION_EDITS.items():
        body = before[role]
        for old, new in edits:
            need(body.count(old) == 1 and new not in body, 'nodered_migration_source_changed')
            body = body.replace(old, new, 1)
        try:
            # Compile only. Never run either a package image or a generated image here.
            compile(body, role, 'exec', dont_inherit=True)
        except (SyntaxError, ValueError, RecursionError):
            raise ValueError('nodered_migration_source_changed') from None
        result[role] = body

    pin = sha(before['coordination'])
    new_pin = sha(result['coordination'])
    policy = decode_json(before['policy'])
    need(type(policy) is dict and type(policy.get('engine')) is dict and type(policy.get('sources')) is dict
         and policy['sources'].get('coordination.py') == pin, 'nodered_migration_policy')
    match = rb'("coordination\.py"\s*:\s*")' + pin.encode() + rb'(")'
    body, count = re.subn(match, lambda m: m[1] + new_pin.encode() + m[2], before['policy'])
    expected = {**policy, 'sources': {**policy['sources'], 'coordination.py': new_pin}}
    need(count == 1 and decode_json(body) == expected, 'nodered_migration_policy')
    result['policy'] = body

    old_policy, new_policy = sha(before['policy']).encode(), sha(body).encode()
    command = f'/usr/bin/python3 -I -S -B {ADMIN / "bootstrap.py"} '.encode()
    unit = before['unit']
    start = b'ExecStart=' + command + old_policy
    need([line for line in unit.splitlines() if re.match(rb'\s*ExecStart\s*=', line)] == [start]
         and unit.count(old_policy) == 1, 'nodered_migration_unit')
    result['unit'] = unit.replace(old_policy, new_policy, 1)
    return result


def nodered_root_image(path, mode):
    body = c.checked_read(path, mode, maximum=1048576)
    with parent(path) as directory:
        actual, info = read_regular(path.name, maximum=1048576, folder=directory)
        need(actual == body and (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (0, 0, mode),
             'nodered_migration_image')
    return actual


def nodered_migration_proof(base, plan, *, backup=False):
    entries = {item['path']: (i, item) for i, item in enumerate(plan['files'])}
    before = {}
    for role, (path, mode) in nodered_migration_files().items():
        index, item = entries[str(path)]
        before[role] = (backup_body(base, index, item['before']) if backup else nodered_root_image(path, mode))
        need(sha(before[role]) == item['before'][0], 'nodered_migration_baseline')
    spec = plan['nodered_migration']
    before['unit'] = (read_regular(base / 'backup' / 'nodered-unit')[0] if backup
                      else nodered_root_image(NODERED_TEMPLATE, 0o644))
    need(sha(before['unit']) == spec['unit_before_sha256'], 'nodered_migration_unit')
    after = nodered_migration_images(before)
    need(sha(after['unit']) == spec['unit_after_sha256'], 'nodered_migration_unit')
    for role, (path, _) in nodered_migration_files().items():
        _, item = entries[str(path)]
        need(after[role] == sealed(base, item['source'], item['after'][0]), 'nodered_migration_image')
    return before, after


def nodered_systemctl(*args, timeout=4):
    result = subprocess.run(['/usr/bin/systemctl', '--no-pager', '--no-ask-password', *args],
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            text=True, timeout=timeout, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, check=True)
    return result.stdout


def nodered_properties(unit, *keys, deadline=None):
    timeout = 4 if deadline is None else min(4, deadline - time.monotonic())
    need(timeout > 0, 'nodered_observation_missing')
    rows = nodered_systemctl('show', '--all', '--property=' + ','.join(keys), '--', unit,
                            timeout=timeout).splitlines()
    parts = [row.split('=', 1) for row in rows]
    need(all(len(pair) == 2 for pair in parts) and len(parts) == len(keys)
         and {pair[0] for pair in parts} == set(keys), 'nodered_manager_unconfirmed')
    return dict(parts)


def nodered_socket_state():
    record = nodered_properties(NODERED_SOCKET, 'Id', 'LoadState', 'ActiveState', 'SubState', 'Accept', 'Listen',
                                'NeedDaemonReload', 'DropInPaths', 'ActiveEnterTimestampMonotonic',
                                'NConnections', 'NAccepted')
    expected = {'Id': NODERED_SOCKET, 'LoadState': 'loaded', 'ActiveState': 'active', 'SubState': 'listening',
                'Accept': 'yes',
                'Listen': '/run/raspberry-mcp/nodered-admin.sock (Stream)', 'NeedDaemonReload': 'no', 'DropInPaths': ''}
    need(all(record[key] == value for key, value in expected.items()) and all(
        re.fullmatch(r'[0-9]{1,20}', record[key]) for key in
        ('NConnections', 'NAccepted', 'ActiveEnterTimestampMonotonic')), 'nodered_socket_unconfirmed')
    return tuple(int(record[key]) for key in ('ActiveEnterTimestampMonotonic', 'NConnections', 'NAccepted'))


def nodered_instance_folder():
    unit = NODERED_TEMPLATE.name.replace('@.', '@policy-observation.', 1)
    record = nodered_properties(unit, 'Slice')
    name = record['Slice']
    need(re.fullmatch(r'system-raspberry(?:[a-z0-9-]|\\x[0-9a-f]{2})*\.slice', name),
         'nodered_instance_unconfirmed')
    top = NODERED_CGROUPS / 'system.slice' / name
    need((NODERED_CGROUPS / 'cgroup.controllers').is_file(), 'nodered_cgroup_unconfirmed')
    return top


def nodered_instances(folder):
    return {path.name for path in folder.glob('raspberry-nodered-admin@*.service')}


def nodered_transition_socket(previous=None):
    state = nodered_socket_state()
    need(previous is None or state == previous, 'nodered_transition_concurrent')
    need(state[0] > 0 and state[1] == 0, 'nodered_socket_busy')
    return state


def nodered_process_start(proc, members, group):
    # Linux proc stat field 22 is the process start time. The comm field
    # can contain spaces and closing parentheses, so split at its last ')'.
    head, close, tail = (proc / 'stat').read_bytes().rpartition(b')')
    fields = tail.split()
    need(close and head.startswith(proc.name.encode() + b' (') and len(fields) > 19
         and re.fullmatch(rb'[1-9][0-9]*', fields[19]) and fields[0] not in (b'Z', b'X')
         and (proc / 'cgroup').read_text().splitlines() == ['0::' + group]
         and proc.name in members.read_text().splitlines(), 'nodered_instance_unconfirmed')
    return fields[19]


def nodered_instance_image(name, folder, pin, *, deadline=None):
    need(NODERED_INSTANCE.fullmatch(name), 'nodered_instance_unconfirmed')
    keys = ('Id', 'MainPID', 'InvocationID', 'ControlGroup', 'ExecStart',
            'NeedDaemonReload', 'FragmentPath', 'DropInPaths', 'ActiveState')
    value = nodered_properties(name, *keys, deadline=deadline)
    group = '/' + str((folder / name).relative_to(NODERED_CGROUPS))
    argv = ['/usr/bin/python3', '-I', '-S', '-B', str(ADMIN / 'bootstrap.py'), pin]
    if value['MainPID'] == '0' and value['ActiveState'] == 'activating':
        return None
    need(value['Id'] == name and value['ControlGroup'] == group and valid_id(value['InvocationID'])
         and re.fullmatch(r'[1-9][0-9]{0,9}', value['MainPID']) and value['ActiveState'] in ('activating', 'active')
         and value['NeedDaemonReload'] == 'no' and value['DropInPaths'] == ''
         and value['FragmentPath'] == str(NODERED_TEMPLATE)
         and [command.strip() for command in re.findall(r'argv\[\]=([^;]+);', value['ExecStart'])] == [' '.join(argv)],
         'nodered_instance_unconfirmed')
    proc = PROC / value['MainPID']
    members = folder / name / 'cgroup.procs'
    start = nodered_process_start(proc, members, group)
    end = min(time.monotonic() + 0.30, deadline if deadline is not None else float('inf'))
    expected = b'\0'.join(word.encode() for word in argv) + b'\0'
    while True:
        need(nodered_process_start(proc, members, group) == start, 'nodered_instance_unconfirmed')
        actual = (proc / 'cmdline').read_bytes()
        left = end - time.monotonic()
        need(left > 0, 'nodered_instance_unconfirmed')
        if actual == expected:
            break
        # systemd can publish the PID before the child enters exec.
        time.sleep(min(0.005, left))
    confirmed = nodered_properties(name, *keys, deadline=deadline)
    need(confirmed['ActiveState'] in ('activating', 'active')
         and all(confirmed[key] == value[key] for key in keys if key != 'ActiveState')
         and nodered_process_start(proc, members, group) == start
         and (proc / 'cmdline').read_bytes() == expected
         and nodered_process_start(proc, members, group) == start
         and (deadline is None or time.monotonic() < deadline), 'nodered_instance_unconfirmed')
    return {'unit': name, 'invocation_id': value['InvocationID'], 'pid': int(value['MainPID'])}


def nodered_policy_response_fields(engine):
    standing = engine.get('standing_maintenance_authorized') is True
    return {'standing_maintenance_authorized': standing, 'standing_maintenance_active': standing,
            'owner_confirmation_enabled': 'owner_confirmation_v1' in engine, 'expires_at': engine.get('expires_at')}


def nodered_observe(base, phase, pin, engine, boot):
    folder = nodered_instance_folder()
    need(not nodered_instances(folder), 'nodered_socket_busy')
    nodered_transition_socket(boot)
    now = time.time()
    attempt = operation_record(base, 'attempt')
    need(attempt is not None, 'nodered_attempt_missing')
    prefix = f'nodered-observe-{phase}-{secrets.token_hex(8)}'
    window = {'phase': phase, 'attempt_sha256': digest(attempt), 'policy_sha256': pin,
              'engine_policy_sha256': digest(engine), 'policy_response': nodered_policy_response_fields(engine),
              'proof': NODERED_MCP_PROOF, 'program_sha256': LOADED_PROGRAM_SHA256,
              'issued_at': now, 'expires_at': now + NODERED_OBSERVE_SECONDS, 'accepted_before': boot[2]}
    end = time.monotonic() + NODERED_OBSERVE_SECONDS
    record_operation(base, prefix, window)
    try:
        nodered_watch_window(base, folder, prefix, window, boot, end)
    finally:
        record_operation(base, prefix + '-closed', {'at': time.time()})
    return prefix


def nodered_watch_window(base, folder, prefix, window, boot, end):
    pin = window['policy_sha256']
    observed = None
    while time.monotonic() < end:
        active = nodered_instances(folder)
        need(len(active) <= 1, 'nodered_observation_concurrent')
        if observed is None and active:
            observed = nodered_instance_image(next(iter(active)), folder, pin, deadline=end)
        elif observed is not None:
            need(not active or active == {observed['unit']}, 'nodered_observation_concurrent')
        if not active:
            stamp, connections, accepted = nodered_socket_state()
            need(stamp == boot[0] and accepted in (boot[2], boot[2] + 1), 'nodered_observation_concurrent')
            if observed is not None and connections == 0 and accepted == boot[2] + 1:
                need(not (PROC / str(observed['pid'])).exists(), 'nodered_instance_still_running')
                need(sha(nodered_root_image(ADMIN / 'policy.json', 0o600)) == pin, 'nodered_migration_policy')
                need(not nodered_instances(folder) and nodered_socket_state() == (stamp, 0, accepted),
                     'nodered_observation_concurrent')
                seen = time.time()
                need(window['issued_at'] <= seen < window['expires_at'] and time.monotonic() < end,
                     'nodered_observation_missing')
                socket_proof = {**observed, 'accepted_after': accepted, 'socket_started': stamp, 'observed_at': seen}
                record_operation(base, prefix + '-socket', socket_proof)
                while time.monotonic() < end and time.time() < window['expires_at']:
                    need(not nodered_instances(folder) and nodered_socket_state() == (stamp, 0, accepted),
                         'nodered_observation_concurrent')
                    attestation = operation_record(base, prefix + '-mcp')
                    if attestation is not None:
                        nodered_check_attestation(attestation, window, socket_proof, base.name, prefix)
                        need(time.monotonic() < end and time.time() < window['expires_at'],
                             'nodered_mcp_attestation_missing')
                        record_operation(base, prefix + '-complete', {**window, **socket_proof,
                                                                     'mcp_sha256': digest(attestation)})
                        return
                    time.sleep(0.03)
                raise ValueError('nodered_mcp_attestation_missing')
        time.sleep(0.015)
    raise ValueError('nodered_observation_missing')


def nodered_coordinator_uid():
    # The privileged entry point trusts the authenticated sudo invocation,
    # not a service's Root UID on its own. The kernel audit UID is optional.
    need(os.getuid() == os.geteuid() == 0, 'root_required')
    uid, gid, user = (os.environ.get(key, '') for key in ('SUDO_UID', 'SUDO_GID', 'SUDO_USER'))
    error = 'nodered_coordinator_login_required'
    need(re.fullmatch(r'[1-9][0-9]{0,9}', uid) and re.fullmatch(r'0|[1-9][0-9]{0,9}', gid)
         and int(uid) < 2**32 - 1 and int(gid) < 2**32 - 1 and user, error)
    try:
        account = pwd.getpwnam(user)
    except (KeyError, OSError, ValueError):
        raise ValueError(error) from None
    need(account.pw_name == user and (account.pw_uid, account.pw_gid) == (int(uid), int(gid)), error)
    try:
        audit_uid = (PROC / 'self/loginuid').read_text().strip()
    except FileNotFoundError:
        audit_uid = '4294967295'
    except OSError:
        raise ValueError(error) from None
    need(audit_uid in (uid, '4294967295'), error)
    return int(uid)


def nodered_checked_mcp_response(response, window, socket_observed_at):
    expected = {'source': 'sealed_nodered_administration_policy', 'age_seconds': 0, 'collection_error': None,
                'host': 'raspberry', 'client_neutral': True, 'policy_sha256': window['engine_policy_sha256'],
                'configured': True, 'activation_confirmed': True, 'revoked': False, 'execution_blocker': None,
                'policy_permission_active': True, 'interface_confirmations_required': True,
                'household_device_testing_authorized': False, 'fresh_native_preflight_required': True,
                'policy_is_not_effect_admission': True, 'allowed_tools': ['nodered_admin_' + tool for tool in
                    ('read', 'prepare', 'validate', 'preflight', 'apply', 'status', 'verify', 'rollback', 'revoke')],
                **window['policy_response']}
    if window['proof'] == NODERED_MCP_PROOF:
        expected.update(authority_revocation_record_present=False,
                        revoked_semantics='explicit_authority_revocation_record_only')
    exact(response, (*expected, 'observed_at'), 'nodered_mcp_response_invalid')
    need(all(type(response[key]) is type(value) and response[key] == value for key, value in expected.items())
         and finite_time(response['observed_at'])
         and window['issued_at'] <= response['observed_at'] <= socket_observed_at
         and (response['expires_at'] is None or (finite_time(response['expires_at'])
                                               and response['expires_at'] > response['observed_at'])),
         'nodered_mcp_response_invalid')
    return {**expected, 'observed_at': response['observed_at']}


def nodered_check_attestation(record, window, socket_proof, plan_id, name):
    exact(record, ('plan_id', 'window', 'window_sha256', 'socket_sha256', 'uid', 'at', 'response',
                   'response_sha256'), 'nodered_mcp_attestation_invalid')
    proof = window['proof']
    need(record['plan_id'] == plan_id and record['window'] == name and record['window_sha256'] == digest(window)
         and record['socket_sha256'] == digest(socket_proof) and proof in (NODERED_MCP_PROOF_V1, NODERED_MCP_PROOF)
         and type(record['uid']) is int and (0 if proof == NODERED_MCP_PROOF_V1 else 1) <= record['uid'] < 2**32 - 1
         and finite_time(record['at']) and socket_proof['observed_at'] <= record['at'] < window['expires_at'],
         'nodered_mcp_attestation_invalid')
    response = nodered_checked_mcp_response(record['response'], window, socket_proof['observed_at'])
    need(record['response_sha256'] == digest(response), 'nodered_mcp_response_invalid')


def nodered_wait_socket_proof(base, name, expires_at):
    end = time.monotonic() + max(0, expires_at - time.time())
    while time.monotonic() < end and time.time() < expires_at:
        need(not os.path.lexists(base / (name + '-closed.json')), 'nodered_mcp_window_invalid')
        socket_proof = operation_record(base, name + '-socket')
        if socket_proof is not None:
            return socket_proof
        time.sleep(0.03)
    raise ValueError('nodered_mcp_socket_proof_pending')


def nodered_attest_mcp(plan_id, name, body):
    uid = nodered_coordinator_uid()
    match = re.fullmatch(r'nodered-observe-(apply|rollback)-[0-9a-f]{16}', name)
    need(match and len(body) <= 8192, 'nodered_mcp_window_invalid')
    base, plan = load(plan_id)
    need('nodered_migration' in plan, 'nodered_mcp_window_invalid')
    check_program_unchanged(plan)
    window = operation_record(base, name)
    attempt = read_attempt(base)
    now = time.time()
    need(window is not None and window['proof'] == NODERED_MCP_PROOF and window['phase'] == match[1]
         and window['attempt_sha256'] == digest(attempt)
         and window.get('program_sha256', attempt['program_sha256']) == LOADED_PROGRAM_SHA256
         and (match[1] == 'rollback' or attempt['program_sha256'] == LOADED_PROGRAM_SHA256)
         and window['issued_at'] <= now < window['expires_at']
         and not os.path.lexists(base / (name + '-complete.json'))
         and not os.path.lexists(base / (name + '-closed.json')), 'nodered_mcp_window_invalid')
    # No administrative lock here: the observer holds it. The write is
    # exclusive to this window and cannot create an approval or an attempt.
    response = nodered_checked_mcp_response(decode_json(body), window, now)
    socket_proof = nodered_wait_socket_proof(base, name, window['expires_at'])
    record = {'plan_id': plan_id, 'window': name, 'window_sha256': digest(window),
              'socket_sha256': digest(socket_proof), 'uid': uid, 'at': time.time(), 'response': response,
              'response_sha256': digest(response)}
    nodered_check_attestation(record, window, socket_proof, plan_id, name)
    need(not os.path.lexists(base / (name + '-closed.json')) and time.time() < window['expires_at'],
         'nodered_mcp_window_invalid')
    try:
        record_operation(base, name + '-mcp', record)
    except FileExistsError:
        raise ValueError('nodered_mcp_attestation_exists') from None
    return raw({'window': name, 'response_sha256': record['response_sha256']}).decode()


def nodered_manager_pin(pin):
    unit = NODERED_TEMPLATE.name.replace('@.', '@policy-observation.', 1)
    record = nodered_properties(unit, 'LoadState', 'ExecStart', 'NeedDaemonReload', 'FragmentPath', 'DropInPaths')
    argv = f'/usr/bin/python3 -I -S -B {ADMIN / "bootstrap.py"} {pin}'
    commands = [command.strip() for command in re.findall(r'argv\[\]=([^;]+);', record.pop('ExecStart'))]
    need(commands == [argv] and record == {'LoadState': 'loaded', 'NeedDaemonReload': 'no',
                                         'FragmentPath': str(NODERED_TEMPLATE), 'DropInPaths': ''},
         'nodered_manager_unconfirmed')


def nodered_quiet():
    journal = c.Journal(c.JOURNAL)
    need(not journal.uncertain_operations(), 'nodered_dispatch_unreconciled')
    now = time.time()
    for envelope in REQUESTS.glob('*.json'):
        # General administrative requests share the channel. Only the flow
        # operations live in the Node-RED journal.
        operation = envelope.stem
        if not valid_id(operation) or not os.path.lexists(c.JOURNAL / operation):
            continue
        plan = journal.read(operation, 'plan.json')
        need(type(plan) is dict and finite_time(plan.get('expires_at'))
             and (plan['expires_at'] <= now or journal.read(operation, 'receipt.json') is not None),
             'nodered_owner_plan_still_live')
    need(nodered_socket_state()[1] == 0 and not nodered_instances(nodered_instance_folder()), 'nodered_socket_busy')


def nodered_verify_phase(images):
    for role, (path, mode) in nodered_migration_files().items():
        need(nodered_root_image(path, mode) == images[role], 'nodered_migration_image')
    need(nodered_root_image(NODERED_TEMPLATE, 0o644) == images['unit'], 'nodered_migration_unit')
    coordinator = c.RootCoordinator()
    pin = sha(images['policy'])
    need(coordinator.root_policy_sha256 == pin and coordinator.execution_blocker() is None,
         'nodered_execution_blocked')
    locks = coordinator.document['shared_locks']
    for name, identity in locks.items():
        info = os.lstat(name)
        need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o002
             and identity == [info.st_dev, info.st_ino, info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)],
             'nodered_migration_lock')
    return pin


def nodered_precheck(base, plan):
    paths = [str(path) for path, _ in nodered_migration_files().values()] + [str(NODERED_TEMPLATE)]
    need(not mounted(paths), 'nodered_migration_mount')
    before, after = nodered_migration_proof(base, plan)
    nodered_quiet()
    nodered_manager_pin(nodered_verify_phase(before))
    check_dossier_rounds(base, plan)
    return before, after


def nodered_reload_and_observe(base, phase, images, boot):
    pin = nodered_verify_phase(images)
    nodered_transition_socket(boot)
    nodered_systemctl('daemon-reload')
    nodered_manager_pin(pin)
    window = nodered_observe(base, phase, pin, decode_json(images['policy'])['engine'], boot)
    nodered_verify_phase(images)
    nodered_manager_pin(pin)
    return window


def nodered_swap_unit(before, after):
    def image(body):
        return [sha(body), 0o644, 0, 0]
    disk = nodered_root_image(NODERED_TEMPLATE, 0o644)
    need(disk in (before, after), 'nodered_migration_unit')
    if disk != after:
        place(NODERED_TEMPLATE, after, image(after), image(before))
    clear(NODERED_TEMPLATE, (image(before), image(after)))


def nodered_owner_accepted(request, now):
    audit = {}
    return c.read_owner_decision(request, responder(), now, audit=audit) == 'approved' and audit.get('channel') == 'ha'


def exceptional(plan):
    return plan.get('schema') == EXCEPTION_SCHEMA


def bilingual(item, limit, reason):
    exact(item, ('pt-BR', 'en'), reason)
    need(all(type(v) is str and v.isprintable() and 1 <= len(v.strip()) <= len(v) <= limit
             for v in item.values()), reason)


def exception_draft(plan):
    return {key: value for key, value in plan.items() if key != 'review'}


def candidate_sha256(review, draft):
    return digest(['admin-exception-draft-v1', review['delivery_id'], review['author_id'], draft])


def exception_scope(plan):
    files = {item['path'] for item in plan['files']}
    if len(files) == 1 and not plan['scripts'] and plan['files'][0]['before'] is None:
        path, = files
        if PC_INSTALL_MARKER.fullmatch(path):
            files = {'/usr/local/lib/pc-install-<sha256>.json'}
    return files, set(plan.get('script_targets', ())), set(plan['scripts'])


def same_or_narrower_scope(previous, current):
    return previous['domain'] == current['domain'] and all(
        new <= old for old, new in zip(exception_scope(previous), exception_scope(current)))


def validate_correction_scope(reviewed, plan):
    need(same_or_narrower_scope(reviewed, plan) and reviewed['baseline'] == plan['baseline'],
         'exception_correction_scope')
    old = {item['path']: item for item in reviewed['files']}
    if len(old) == 1 and len(plan['files']) == 1 and all(
            PC_INSTALL_MARKER.fullmatch(item['path']) for item in [*old.values(), *plan['files']]):
        old = {plan['files'][0]['path']: reviewed['files'][0]}
    for item in plan['files']:
        prior = old.get(item['path'])
        after = item['after']
        need(prior is not None and item['before'] == prior['before']
             and (after is None) == (prior['after'] is None)
             and (after is None or (after[2:] == prior['after'][2:] and not after[1] & ~prior['after'][1])),
             'exception_correction_scope')


def declared_targets(plan):
    return {item['path'] for item in plan['files']} | set(plan.get('script_targets', ()))


def overlaps_targets(one, two):
    return any(a == b or a in b.parents or b in a.parents for a in map(Path, one) for b in map(Path, two))


def validate_exception_scope(plan, *, draft=False, legacy_early_draft=False, migration_history=False,
                             deployment_history=False):
    need((draft or plan['risk'] == 'high') and (deployment_history or 'apply' not in plan['scripts']
         or 'script_targets' in plan), 'exception_scope_refused')
    if migration_history or 'nodered_migration' in plan:
        validate_nodered_migration_shape(plan, history=migration_history)
        return
    if not legacy_early_draft and controller_successor(plan):
        return
    paths = declared_targets(plan)
    protected = exception_protected_paths()
    if legacy_early_draft:
        root = HOUSE / 'nodered'
        node_red_paths = {path for path in paths if overlaps_targets((path,), (root,))}
        need(all(root in Path(path).parents for path in node_red_paths)
             and node_red_paths.isdisjoint(item['path'] for item in plan['files']), 'exception_scope_refused')
        protected -= {str(root)}
    need(not overlaps_targets(paths, protected)
         and not any(CONTROL.search(path) or NODERED_SELECTION_CONTROL.search(path) for path in paths)
         and all(item['source'] != 'release.json' for item in plan['files']), 'exception_scope_refused')


def controller_successor(plan):
    if not exceptional(plan) or plan['domain'] != 'access' or len(plan['files']) != 1:
        return False
    item, = plan['files']
    return (item['path'] == str(PROGRAM) and item['source'] == 'admin_approval.py'
            and item['before'] is not None and item['after'] is not None
            and item['before'][1:] == item['after'][1:] == [0o644, 0, 0]
            and set(plan['scripts']) == {PRECHECK, 'check'} and 'script_targets' not in plan)


def exception_protected_paths():
    return authorizer_targets() | {str(RELEASE_DIR), str(ADMIN), str(NODERED_DOSSIER), str(STATE),
                                   str(REQUESTS), str(c.OWNER_STATE), str(c.POLICY), str(HOUSE / 'nodered'),
                                   '/usr/local/lib/raspberry-nodered-owner', '/etc/raspberry-nodered-owner',
                                   '/var/lib/raspberry-nodered-review-pc'}


def validate_exception_review(plan):
    review = plan['review']
    fields = ('verdict', 'delivery_id', 'author_id', 'rounds')
    if type(review) is dict and 'owner_summary' in review:
        fields += ('owner_summary',)
        bilingual(review['owner_summary'], 240, 'exception_review_refused')
    if type(review) is dict and 'correction' in review:
        fields += ('correction',)
    exact(review, fields, 'exception_review_refused')
    rounds = review['rounds']
    need(review['verdict'] == 'objected' and valid_id(review['delivery_id']) and valid_id(review['author_id'])
         and type(rounds) is list and len(rounds) >= 3, 'exception_review_refused')
    correction = review.get('correction')
    final_sha256 = candidate_sha256(review, exception_draft(plan))
    if 'correction' in review:
        exact(correction, ('candidate_sha256', *CORRECTION_TEXTS), 'exception_correction_refused')
        need(correction['candidate_sha256'] == final_sha256, 'exception_candidate_changed')
        for key in CORRECTION_TEXTS:
            bilingual(correction[key], 400, 'exception_correction_refused')
    reviewers, review_ids, reports = {review['author_id']}, set(), set()
    previous = None
    for number, round_ in enumerate(rounds, 1):
        exact(round_, ('round', 'previous_sha256', 'review_id', 'reviewer_id', 'verdict',
                       'candidate_sha256', 'draft', 'source', 'sha256', 'objections'), 'exception_review_refused')
        need(type(round_['round']) is int and round_['round'] == number
             and round_['previous_sha256'] == previous and round_['verdict'] == 'objected'
             and all(valid_id(round_[k]) for k in ('review_id', 'reviewer_id'))
             and all(valid_id(round_[k], SHA) for k in ('candidate_sha256', 'sha256'))
             and valid_id(round_['source'], NAME), 'exception_review_refused')
        reviewer, review_id, report = (round_[k] for k in ('reviewer_id', 'review_id', 'sha256'))
        need(reviewer not in reviewers and review_id not in review_ids and report not in reports,
             'exception_review_duplicate')
        reviewers.add(reviewer)
        review_ids.add(review_id)
        reports.add(report)
        objections = round_['objections']
        need(type(objections) is list and objections, 'exception_review_refused')
        for objection in objections:
            bilingual(objection, 400, 'exception_review_refused')
        if number == len(rounds):
            if correction is None:
                need(round_['candidate_sha256'] == final_sha256, 'exception_candidate_changed')
            else:
                need(round_['draft'] is not None and round_['candidate_sha256'] != final_sha256,
                     'exception_correction_refused')
        if number != len(rounds) or round_['draft'] is not None:
            exact(round_['draft'], ('source', 'sha256'), 'exception_review_refused')
            need(valid_id(round_['draft']['source'], NAME) and valid_id(round_['draft']['sha256'], SHA),
                 'exception_review_refused')
        previous = digest(round_)


def validate(plan, *, draft=False, legacy_early_draft=False, migration_history=False, deployment_history=False):
    need(type(plan) is dict and type(plan.get('schema')) is int and plan['schema'] in (1, 2, EXCEPTION_SCHEMA),
         'plan_refused')
    exception = exceptional(plan)
    need(not draft or exception, 'exception_scope_refused')
    need(not (legacy_early_draft or migration_history or deployment_history) or draft, 'exception_scope_refused')
    gate_plan = plan['schema'] == 2
    fields = ('schema', 'domain', 'risk', 'reason', 'baseline', 'summary', 'files', 'scripts')
    if not draft:
        fields += ('review',)
    extra = ('gate_hold',) if gate_plan else ()
    if exception and 'script_targets' in plan:
        extra += ('script_targets',)
    elif not exception:
        extra += tuple(key for key in ('script_targets', 'rollback_flow_sha256', 'operation', 'recovery')
                       if key in plan and (not gate_plan or key == 'operation'))
    if exception and not draft and 'nodered_migration' in plan:
        extra += ('nodered_migration',)
    exact(plan, fields + extra)
    if 'operation' in plan:
        validate_operation(plan)
    need(plan['domain'] in DOMAINS and plan['risk'] in (('low', 'medium', 'high') if draft else ('medium', 'high')),
         'plan_refused')
    if gate_plan:
        gate = plan['gate_hold']
        exact(gate, ('action', 'driver_plan', 'driver_sha256', 'baseline_sha256', 'engagement'))
        need(plan['domain'] == 'access' and plan['risk'] == 'high' and
             plan['files'] == [] and plan['scripts'] == {} and
             gate['action'] in ('engage', 'release') and
             valid_id(gate['driver_plan']) and valid_id(gate['driver_sha256'], SHA) and valid_id(gate['baseline_sha256'], SHA) and
             (gate['engagement'] is None if gate['action'] == 'engage' else valid_id(gate['engagement'], SHA)) and
             plan['summary'] == GATE_NOTICE[gate['action']], 'gate_plan_refused')
    need(all(type(plan[k]) is str and 1 <= len(plan[k].strip()) <= 2000 for k in ('reason', 'baseline')), 'plan_refused')
    bilingual(plan['summary'], 240, 'summary_refused')
    if not exception:
        review = plan['review']
        exact(review, ('verdict', 'reviewer', 'source', 'sha256'))
        need(review != LEGACY_DRAFT_REVIEW and review['verdict'] == 'approved'
             and type(review['reviewer']) is str and review['reviewer'].strip()
             and valid_id(review['source'], NAME) and valid_id(review['sha256'], SHA), 'review_missing')
    files, scripts = plan['files'], plan['scripts']
    need(type(files) is list and len(files) <= 64 and type(scripts) is dict and set(scripts) <= {*SCRIPTS, PRECHECK}
         and (gate_plan or files or 'apply' in scripts or 'recovery' in plan), 'plan_refused')
    need(set(scripts) - {PRECHECK} in (set(), {'check'}, set(SCRIPTS)), 'check_and_rollback_required')
    if 'script_targets' in plan:
        paths = plan['script_targets']
        need('apply' in scripts and type(paths) is list and 1 <= len(paths) <= 64
             and all(type(path) is str for path in paths) and len(set(paths)) == len(paths),
             'script_target_scope_invalid')
        for path in paths:
            target(path)
    seen = set()
    for item in (() if 'operation' in plan else files):
        exact(item, ('path', 'before', 'after', 'source'))
        target(item['path'])
        need(item['path'] not in seen, 'target_refused')
        seen.add(item['path'])
        for entry in (item['before'], item['after']):
            need(entry is None or type(entry) is list and len(entry) == 4 and valid_id(entry[0], SHA)
                 and all(type(n) is int and n >= 0 for n in entry[1:]) and entry[1] <= 0o777, 'file_refused')
        need(item['before'] != item['after'] and (item['after'] is None) == (item['source'] is None), 'file_refused')
        need(item['source'] is None or valid_id(item['source'], NAME), 'file_refused')
    if 'rollback_flow_sha256' in plan:
        graphs = plan['rollback_flow_sha256']
        need(plan['domain'] == 'access' and plan['risk'] == 'high'
             and any(NODERED_SELECTION_CONTROL.search(path) for path in seen)
             and type(graphs) is list and 1 <= len(graphs) <= 2
             and all(valid_id(graph, SHA) for graph in graphs)
             and len(set(graphs)) == len(graphs), 'rollback_flow_scope_invalid')
    for item in scripts.values():
        exact(item, ('source', 'sha256'))
        need(valid_id(item['source'], NAME) and valid_id(item['sha256'], SHA), 'script_refused')
    need(not gate_plan or review['source'] != GATE_COPY, 'reserved_name')
    coherent(plan)
    if 'recovery' in plan:
        repair = plan['recovery']
        exact(repair, ('plan_sha256', 'attempt_sha256'), 'recovery_scope')
        need(all(valid_id(value, SHA) for value in repair.values()) and plan['schema'] == 1
             and 'check' in scripts and not {'operation', 'rollback_flow_sha256'} & plan.keys(), 'recovery_scope')
        validate_exception_scope(plan)
    if exception:
        validate_exception_scope(plan, draft=draft, legacy_early_draft=legacy_early_draft,
                                 migration_history=migration_history, deployment_history=deployment_history)
        if draft:
            return plan
        validate_exception_review(plan)
        if 'nodered_migration' in plan:
            review = plan['review']
            need(len(review['rounds']) == 3 and 'correction' in review
                 and all(r['draft'] is not None for r in review['rounds']), 'nodered_migration_history')
    # The transport takes one line of up to 4096 bytes.
    need(len(raw(notice(plan))) <= 3400, 'summary_refused')
    return plan


def sources(plan):
    reviews = ([ref for r in plan['review']['rounds'] for ref in (r, r['draft']) if ref]
               if exceptional(plan) else [plan['review']])
    return ([(i['source'], i['after'][0]) for i in plan['files'] if i['source']] +
            [(i['source'], i['sha256']) for i in [*plan['scripts'].values(), *reviews]])


def sealed(folder, name, expected):
    body, _ = read_regular(folder / 'source' / name)
    need(sha(body) == expected, 'source_changed')
    return body


def validate_legacy_deployment_round(previous, current, index):
    phases = {*SCRIPTS, PRECHECK}
    need(bool(current['files']) and (set(current['scripts']) == phases
         or (index == 0 and set(current['scripts']) == set(SCRIPTS))), 'exception_scope_changed')
    if previous is None:
        return
    old = {item['path']: item['before'] for item in previous['files']}
    new = {item['path']: item['before'] for item in current['files']}
    need(old.keys() <= new.keys() and all(new[path] == entry for path, entry in old.items())
         and len(new) - len(old) <= (1 if index == 1 else 0),
         'exception_scope_changed')


def marked_legacy_originals(originals):
    return all(type(draft) is dict and type(draft.get('schema')) is int
               and draft['schema'] == 1 and draft.get('review') == LEGACY_DRAFT_REVIEW for draft in originals)


def legacy_deployment_history(originals):
    return len(originals) == 3 and marked_legacy_originals(originals) and all(
        draft.get('domain') == 'deployment' and draft.get('risk') == 'high' and 'script_targets' not in draft
        and type(draft.get('scripts')) is dict and 'apply' in draft['scripts'] for draft in originals)


# These are domain-separated hashes of aggregate commitments, not the
# commitments or any of the identifiers used to calculate them.
LEGACY_THREE_PINS = frozenset({'9a4b930f404338257f18e2d9cd3341c26b827781656d6530992ae4affbe38dcc'})
LEGACY_FOUR_PINS = frozenset({
    'abe071533451953d0eb1d386041a4760ebfb3d063c57a4c7822de86a2043567f',
    'bc1c28b7b43123036d25c0cd4c8d5a1ff6e9fbf016c014fea3e510f2c7ec2d7a',
    'f51ab36dfa00162d3f7f7789703aef0e76ad07d929e1926f2a2cd7918895ff70',
    'd0a07c77de2345567d46b4fb46cc40311626494cfefc89904c4144f0d70eeaff',
    '2335028bb4a1c2b6e29e35ab8e13c9120b6f15ab4c0662a3fbd52f5996b49596',
    '5630d9fb53e2c9699ce2dda03942bff775552a416839100ea0380a50545ee3b5',
})
NODERED_MIGRATION_HISTORY_PIN = '0088b730687b39ba4581298a64aeb4de96372d8322fc20153f336f4aaf5d83b5'
NODERED_MIGRATION_PREDECESSOR_PIN = '69e42c4c75e99165772d534f060dc9e39980cec351e77451200bc2f3a35d1762'
NODERED_MIGRATION_IMAGE_PINS = {
    'coordination': 'f4cb6810fbbd4c9d0049495739afb74d604cfc54967da05b24b6bc2a30dd5b62',
    'policy': 'b38bf56294611d9df2a855532df7b7de22fb33bac579aed87ee9934496b62a2a',
    'receiver': 'c3980cf2608e1f42553c886b1e89c6e58e09b5b06f71f0666e4f33b605c8d5c6',
    'selector': '11640aefaece383bf94d5eefb63519d52c329172c7325fd05988f9483cf2cbfb',
    'unit': 'd91366070783bb46f2fa87becdcb1dbbb21cb924b04be91e7dd83e9559d3c658',
}


def legacy_history_pin(review, domain):
    rows = [[r['reviewer_id'], r['review_id'], r['draft']['sha256'], r['sha256']] for r in review['rounds']]
    commitment = digest([domain, review['delivery_id'], review['author_id'], rows])
    return sha(('casa-admin-legacy-history-v1:' + commitment).encode())


def check_legacy_deployment_targets(reviewed, plan):
    previous = {item['path']: item for item in reviewed['files']}
    current = {item['path']: item for item in plan['files']}
    for path in plan['script_targets']:
        if path == '/usr/local/sbin/raspberry-ha-config':
            need(all(item[key] is not None and item[key][1:] == [0o755, 0, 0]
                     for item in (previous[path], current[path]) for key in ('before', 'after')),
                 'exception_legacy_target_refused')
            continue
        image = current[path]['after'] or current[path]['before']
        need(path.rpartition('.')[2].lower() in ('yaml', 'yml', 'json', 'jinja', 'jinja2', 'toml', 'ini', 'conf')
             and image is not None and not image[1] & 0o111, 'exception_legacy_target_refused')


def nodered_admission_pin(kind, value):
    return digest(['casa-admin-native-migration-v1', kind, value])


def check_nodered_migration_admission(plan):
    validate_nodered_migration_shape(plan)
    review = plan['review']
    rounds = review['rounds']
    history = digest([review['delivery_id'], review['author_id'], rounds])
    need(len(rounds) == 3 and 'correction' in review and all(r['draft'] is not None for r in rounds)
         and nodered_admission_pin('history', history) == NODERED_MIGRATION_HISTORY_PIN, 'nodered_migration_history')
    check_program_unchanged(plan)
    reason = plan['reason']
    controllers = {}
    for label in ('controller-effective', 'controller-history'):
        value = re.search(r'(?<![A-Za-z0-9_-])' + label + r'=([a-f0-9]{64})(?![a-f0-9])', reason)
        need(value is not None and reason.count(label + '=') == 1, 'nodered_migration_preconditions')
        controllers[label] = value[1]
    need(controllers['controller-effective'] == LOADED_PROGRAM_SHA256
         and nodered_admission_pin('predecessor', controllers['controller-history']) == NODERED_MIGRATION_PREDECESSOR_PIN,
         'nodered_migration_preconditions')
    entries = {item['path']: item for item in plan['files']}
    for role, (path, mode) in nodered_migration_files().items():
        item = entries[str(path)]
        image = [str(path), item['source'], mode, item['before'][0], item['after'][0]]
        need(nodered_admission_pin('image', image) == NODERED_MIGRATION_IMAGE_PINS[role], 'nodered_migration_image')
    spec = plan['nodered_migration']
    unit = [str(NODERED_TEMPLATE), NODERED_TEMPLATE.name.replace('@.', '-template.', 1), 0o644,
            spec['unit_before_sha256'], spec['unit_after_sha256']]
    need(nodered_admission_pin('image', unit) == NODERED_MIGRATION_IMAGE_PINS['unit'], 'nodered_migration_unit')


def check_exception_sources(folder, plan, *, admitting=False):
    review = plan['review']
    migration = 'nodered_migration' in plan
    drafts = {(r['draft']['source'], r['draft']['sha256']) for r in review['rounds'] if r['draft'] is not None}
    uses = list(sources(plan))
    for round_ in review['rounds']:
        if round_['draft'] is not None:
            uses.remove((round_['draft']['source'], round_['draft']['sha256']))
    names = [name for name, _ in [*uses, *drafts]]
    need(len(names) == len(set(names)), 'exception_source_duplicate')
    originals = []
    for round_ in review['rounds']:
        report = sealed(folder, round_['source'], round_['sha256'])
        validate_exception_report(report)
        ref = round_['draft']
        if ref is None:
            originals.append(exception_draft(plan))
            continue
        body = sealed(folder, ref['source'], ref['sha256'])
        need(len(body) <= 262144, 'exception_review_refused')
        originals.append(decode_json(body))

    legacy_import = len(originals) == 4 and marked_legacy_originals(originals)
    deployment_history = legacy_deployment_history(originals)
    if admitting:
        need(len(originals) in (3, 4), 'exception_review_limit')
        if len(originals) == 4:
            need(all(r['draft'] is not None for r in review['rounds'])
                 and legacy_history_pin(review, 'casa-pc-legacy-fourth-v2') in LEGACY_FOUR_PINS,
                 'exception_legacy_history_unconfirmed')
        if deployment_history:
            need(legacy_history_pin(review, 'casa-pc-legacy-three-v1') in LEGACY_THREE_PINS,
                 'exception_legacy_history_unconfirmed')
    if probe_installation(plan):
        need(legacy_import, 'exception_scope_refused')
        check_probe_unit_sources(folder, plan)
        if admitting:
            probe_program_hashes(folder, plan)
    if legacy_import:
        need(not controller_successor(plan), 'exception_scope_refused')
    if deployment_history:
        files = {item['path'] for item in plan['files']}
        targets = set(plan.get('script_targets', ()))
        need(plan['domain'] == 'deployment' and plan['risk'] == 'high' and not migration
             and 'correction' in review and set(plan['scripts']) == {*SCRIPTS, PRECHECK}
             and targets and targets <= files, 'exception_correction_scope')
    previous = None
    for index, (round_, draft) in enumerate(zip(review['rounds'], originals)):
        if type(draft) is dict and type(draft.get('schema')) is int and draft['schema'] == 1:
            need('review' in draft and draft['review'] in (None, LEGACY_DRAFT_REVIEW), 'exception_review_refused')
            draft = {**exception_draft(draft), 'schema': EXCEPTION_SCHEMA}
        validate(draft, draft=True, legacy_early_draft=legacy_import and index < 2, migration_history=migration,
                 deployment_history=deployment_history)
        need(candidate_sha256(review, draft) == round_['candidate_sha256'], 'exception_candidate_changed')
        if deployment_history:
            validate_legacy_deployment_round(previous, draft, index)
        elif previous is not None:
            if legacy_import and index == 1:
                # The first two sealed drafts are evidence, not admissible candidates.
                need(previous['domain'] == draft['domain'], 'exception_scope_changed')
            else:
                prior_scope = previous
                if legacy_import and index == 2:
                    # Map only the retired telemetry target, only for this comparison.
                    retired = str(HOUSE / 'nodered/mcp-connections')
                    current = str(HOUSE / 'homeassistant/.mcp-connections')
                    prior_scope = {**previous, 'script_targets': [
                        current if path == retired else path for path in previous.get('script_targets', ())]}
                need(same_or_narrower_scope(prior_scope, draft), 'exception_scope_changed')
            if legacy_import and index == 3:
                need(same_or_narrower_scope(draft, previous), 'exception_scope_changed')
        previous = draft
    if 'correction' in review:
        if deployment_history:
            # Compare the declared targets with the last reviewed file scope.
            # The sealed original and its projection remain untouched.
            previous = {**previous, 'script_targets': [item['path'] for item in previous['files']]}
        validate_correction_scope(previous, plan)
        if admitting and deployment_history:
            check_legacy_deployment_targets(previous, plan)
    if migration:
        for phase, ref in plan['scripts'].items():
            need(sealed(folder, ref['source'], ref['sha256']) == nodered_phase(phase), 'nodered_migration_phase')
        if admitting:
            # Shape validation fixes the four phase filenames. The seal
            # also runs the live derivation against these same image pins.
            check_nodered_migration_admission(plan)
        return
    self_update = controller_successor(plan)
    if self_update:
        item, = plan['files']
        validate_successor_source(sealed(folder, item['source'], item['after'][0]))
    for item in plan['scripts'].values():
        body = sealed(folder, item['source'], item['sha256'])
        if not self_update:
            need(not CONTROL.search(body.decode('utf-8', errors='replace'))
                 and not NODERED_SELECTION_REFERENCE.search(body), 'exception_scope_refused')


def validate_exception_report(report):
    need(len(report) <= 262144, 'exception_review_refused')
    try:
        text = report.decode('utf-8-sig')
    except UnicodeError:
        raise ValueError('exception_review_refused') from None
    lines = list(REVIEW_VERDICT.finditer(text))
    need(lines and all(line[1].strip(' \t*_.\r').casefold() in (
        'desfavorável', 'desfavoravel', 'unfavourable', 'unfavorable', 'objected', 'reprovado') for line in lines),
         'exception_review_refused')
    body = REVIEW_VERDICT.sub('', text)
    need(len(re.findall(r'\w+', body)) >= 12
         and sum(len(re.findall(r'\w+', line)) >= 4 for line in body.splitlines()) >= 2,
         'exception_review_refused')


def check_exception_delivery(base, plan):
    review = plan['review']
    ids = {r['review_id'] for r in review['rounds']}
    reports = {r['sha256'] for r in review['rounds']}
    prior = []
    expired = []
    approvals = set()
    for folder in STATE.iterdir():
        if folder == base or not valid_id(folder.name) or not os.path.lexists(folder / 'plan.json'):
            continue
        other = read_json(folder / 'plan.json')
        if not exceptional(other):
            continue
        evidence = validate(other)['review']
        if evidence['delivery_id'] == review['delivery_id']:
            need(extends_history(evidence, review) and outcome(folder) is None
                 and not os.path.lexists(folder / 'script-started'),
                 'exception_delivery_sealed')
            if controller_successor(other) and (controller_precheck_artifacts(folder)
                                               or any({'precheck_runs', 'precheck_closure_sha256',
                                                       'controller_attempt_sha256', 'controller_attempt_expiry'} & row.keys()
                                                      for row in controller_precheck_jobs(folder))
                                               or controller_approved_requests(folder, time.time())):
                approvals.update((folder, op) for op in closed_controller_precheck(folder, other, plan))
            else:
                need(not os.path.lexists(folder / 'precheck-start') and not any(folder.glob('*.log'))
                     and not any((folder / 'backup').iterdir()),
                     'exception_delivery_sealed')
            expired.extend((folder, request) for request in requests(folder))
            prior.append(folder.name)
            continue
        need(not any(r['review_id'] in ids or r['sha256'] in reports for r in evidence['rounds']),
             'exception_review_duplicate')
    return sorted(prior), expired, approvals


def close_expired_requests(expired, *, allow_declined=False, approvals=()):
    if not expired:
        return []
    # Both installed voting routes lock this exact directory before publishing
    # a decision. Their create-only writes cannot replace the expiry receipt.
    with locked(c.OWNER_STATE, time.time() + 10, 'owner_channel_busy', os.O_DIRECTORY):
        info = os.lstat(c.OWNER_STATE)
        need(stat.S_ISDIR(info.st_mode) and info.st_uid == responder()
             and stat.S_IMODE(info.st_mode) == 0o700, 'owner_channel_unconfirmed')
        audit = []
        for folder, request in expired:
            operation = request['operation_id']
            now = time.time()
            need(valid_id(operation) and finite_time(request['issued_at']) and finite_time(request['expires_at'])
                 and request['issued_at'] <= now
                 and request['issued_at'] < request['expires_at'] <= request['issued_at'] + WAIT,
                 'exception_delivery_sealed')
            envelope = REQUESTS / (operation + '.json')
            published = os.path.lexists(envelope)
            if published:
                need(read_json(envelope) == {'uid': responder(), 'request': request}, 'owner_request_envelope_changed')
            witness = REQUESTS.parent / 'terminal-witnesses' / (operation + '.json')
            reply = c.OWNER_STATE / (operation + '.json')
            record = expiry_receipt(request)
            if os.path.lexists(reply) and not expired_without_vote(request):
                last = min(now, math.nextafter(request['expires_at'], -math.inf))
                decision = c.read_owner_decision(request, responder(), last) if published else None
                need((allow_declined and decision == 'declined')
                     or (decision == 'approved' and now >= request['expires_at']), 'exception_delivery_sealed')
                vote = read_json(reply)
                if vote['channel'] == 'terminal':
                    need(os.path.lexists(witness) and c.sealed_json(witness) == vote, 'exception_delivery_sealed')
                else:
                    need(not os.path.lexists(witness), 'exception_delivery_sealed')
                record = {'decision': 'expired_after_approval' if decision == 'approved' else 'declined',
                          'request_sha256': digest(request),
                          ('approval_sha256' if decision == 'approved' else 'decline_sha256'): digest(vote)}
            else:
                need(now >= request['expires_at'] and not os.path.lexists(witness), 'exception_delivery_sealed')
            if (folder, operation) in approvals:
                need(record['decision'] == 'expired_after_approval', 'precheck_closure_unproven')
            audit.append((folder, operation, reply, record))
        for folder, operation, reply, record in audit:
            if record['decision'] != 'expired_without_vote' or allow_declined:
                marker = folder / ('retired-' + operation + '.json')
                if os.path.lexists(marker):
                    need(read_json(marker) == record, 'exception_delivery_sealed')
                else:
                    write_new(marker, raw(record) + b'\n')
            if record['decision'] == 'expired_without_vote' and not os.path.lexists(reply):
                write_new(reply, raw(record) + b'\n')
        return [dict(record, operation_id=operation) for _, operation, _, record in audit]


def expiry_receipt(request):
    return {'decision': 'expired_without_vote', 'request_sha256': digest(request)}


def expired_without_vote(request):
    path = c.OWNER_STATE / (request['operation_id'] + '.json')
    if not os.path.lexists(path):
        return False
    info = os.lstat(path)
    return info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600 and read_json(path) == expiry_receipt(request)


def extends_history(old, new):
    if old['author_id'] != new['author_id'] or len(old['rounds']) > len(new['rounds']):
        return False
    if len(old['rounds']) == len(new['rounds']):
        prior = old.get('correction', old['rounds'][-1])
        if 'correction' not in new or new['correction']['candidate_sha256'] == prior['candidate_sha256']:
            return False
    for previous, current in zip(old['rounds'], new['rounds']):
        excluded = {'previous_sha256'}
        if previous['draft'] is None:
            excluded.add('draft')
        if any(previous[k] != current[k] for k in previous.keys() - excluded):
            return False
    return True


def current_exception(base, plan):
    if exceptional(plan):
        for folder in STATE.iterdir():
            if folder != base and valid_id(folder.name):
                history = optional_record(folder / 'supersedes.json')
                need(history is None or base.name not in history, 'exception_superseded')
        for request in requests(base):
            operation = request['operation_id']
            need(valid_id(operation) and not os.path.lexists(base / ('retired-' + operation + '.json')),
                 'exception_delivery_sealed')


def prepare(folder):
    """Seal a reviewed plan. Changes nothing in the house."""
    folder = Path(folder)
    plan = validate(read_json(folder / 'plan.json'))
    with exclusive(time.time() + 10):
        return seal_plan(folder, plan)


def seal_plan(folder, plan):
    plan_id = digest(plan)[:32]
    base = STATE / plan_id
    if os.path.lexists(base):
        _, stored = load(plan_id)
        need(stored == plan, 'plan_changed')
        return plan_id
    prior, expired, approvals = check_exception_delivery(base, plan) if exceptional(plan) else ([], [], ())
    driver = gate_driver(plan) if plan['schema'] == 2 else None
    scripts = {i['source'] for i in plan['scripts'].values()}
    temp = STATE / ('.' + secrets.token_hex(8))
    temp.mkdir(0o700)
    try:
        for name in ('backup', 'requests', 'source'):
            (temp / name).mkdir(0o700)
        for name, expected in sources(plan):
            body = sealed(folder, name, expected)
            need(name not in scripts or not LOCKED.search(body), 'script_needs_house_lock')
            path = temp / 'source' / name
            if path.exists():
                sealed(temp, name, expected)
            else:
                write_new(path, body)
        if exceptional(plan):
            check_exception_sources(temp, plan, admitting=True)
        if 'nodered_migration' in plan:
            nodered_migration_proof(temp, plan)
        if prior:
            write_new(temp / 'supersedes.json', raw(prior) + b'\n')
        if driver is not None:
            write_new(temp / 'source' / GATE_COPY, driver)
        write_new(temp / 'plan.json', raw(plan) + b'\n')
        closures = close_expired_requests(expired, approvals=approvals)
        if closures:
            write_new(temp / 'expired-requests.json', raw(closures) + b'\n')
        os.rename(temp, base)
        sync_folder(STATE)
    finally:
        if temp.exists():
            shutil.rmtree(temp)
    return plan_id


def load(plan_id):
    need(valid_id(plan_id), 'plan_unknown')
    base = STATE / plan_id
    info = os.lstat(base)
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700, 'state_refused')
    plan = validate(read_json(base / 'plan.json'))
    need(digest(plan)[:32] == plan_id, 'plan_changed')
    if exceptional(plan):
        check_exception_sources(base, plan)
        for item in plan['files']:
            if item['source'] is not None:
                sealed(base, item['source'], item['after'][0])
    else:
        for name, expected in sources(plan):
            sealed(base, name, expected)
    if plan['schema'] == 2:
        sealed(base, GATE_COPY, plan['gate_hold']['driver_sha256'])
    return base, plan


def mounted(paths):
    """Files a container mounts one by one: it would keep reading the old one."""
    found, seen = set(), set()
    for process in PROC.glob('[0-9]*'):
        try:
            space = os.readlink(process / 'ns/mnt')
            if space in seen:
                continue
            seen.add(space)
            rows = (process / 'mountinfo').read_text().splitlines()
        except OSError:
            continue
        for row in rows:
            # A source replaced after the mount is reported as deleted, under
            # the temporary name when this program was the one that replaced it.
            source = row.split(' ')[3].removesuffix('//deleted')
            source = re.sub(r'/\.([^/]+)\.' + LEFT + '-[0-9a-f]{16}$', r'/\1', source)
            found.update(p for p in paths if source != '/' and Path(source).name == Path(p).name and p.endswith(source))
    return found


def untouched(plan):
    gate_check(plan)
    if exceptional(plan):
        check_exception_script_targets(plan)
    need(all(file_image(plan, item) == item['before'] for item in plan['files']), 'baseline_changed')
    need('apply' in plan['scripts'] or not mounted([i['path'] for i in plan['files']]), 'container_mount_needs_script')


PROBE_HOME = Path('/usr/local/lib/raspberry-mcp-probe')
PROBE_UNIT_DIR = Path('/etc/systemd/system')
PROBE_ACCOUNT = 'raspberry-mcp-probe'


def probe_installation(plan):
    timer = PROBE_UNIT_DIR / 'raspberry-mcp-probe.timer'
    status = HOUSE / 'homeassistant/.mcp-connections'
    agenda = PROBE_UNIT_DIR / 'timers.target.wants' / timer.name
    units = {str(timer), str(PROBE_UNIT_DIR / 'raspberry-mcp-probe.service'),
             str(PROBE_UNIT_DIR / 'raspberry-mcp-probe-facts.service')}
    files = {item['path']: item for item in plan['files']}
    review = plan.get('review', {})
    if (not exceptional(plan) or plan['domain'] != 'diagnostics' or plan['risk'] != 'high'
            or review.get('verdict') != 'objected' or len(review.get('rounds', ())) != 4
            or not all(r.get('draft') is not None for r in review['rounds'])
            or set(plan['scripts']) != {PRECHECK, *SCRIPTS}
            or set(plan.get('script_targets', ())) != {str(PROBE_HOME / 'probe.py'), str(PROBE_HOME / 'facts.py'),
                                                     str(status), str(agenda)}
            or files.keys() != units | {str(PROBE_HOME.parent / 'raspberry-throttling/collect.py'),
                                        str(HOUSE / 'scripts/storage_unused_report.py'),
                                        str(HOUSE / 'scripts/storage-maintenance.sh'), str(HOUSE / '.gitignore')}
            or any(files[path]['before'] is not None or files[path]['after'] is None
                   or files[path]['after'][1:] != [0o644, 0, 0] or files[path]['source'] != Path(path).name
                   for path in units)):
        return None
    return status, agenda, files[str(timer)]


def check_probe_unit_sources(folder, plan):
    entries = {item['source']: item for item in plan['files']}

    def directives(name, prefix):
        body = sealed(folder, name, entries[name]['after'][0])
        return [line.strip() for line in body.splitlines() if line.strip().startswith(prefix)]

    for service, program in (('raspberry-mcp-probe.service', 'probe.py'),
                             ('raspberry-mcp-probe-facts.service', 'facts.py')):
        start = f'ExecStart=/usr/bin/python3 -I -S -B {PROBE_HOME / program}'.encode()
        need(directives(service, b'Exec') == [start], 'script_target_scope_invalid')
    timer = 'raspberry-mcp-probe.timer'
    need(directives(timer, b'WantedBy=') == [b'WantedBy=timers.target']
         and directives(timer, b'Unit=') in ([], [b'Unit=raspberry-mcp-probe.service']),
         'script_target_scope_invalid')


def probe_program_hashes(folder, plan):
    def body(phase):
        reference = plan['scripts'][phase]
        return sealed(folder, reference['source'], reference['sha256'])

    checks = re.findall(rb"^sha256sum --check --quiet - <<'SUMS'\n(.*?)^SUMS$", body('check'), re.M | re.S)
    need(len(checks) == 1, 'probe_program_unconfirmed')
    expected = {}
    for row in checks[0].splitlines():
        match = re.fullmatch(rb'([a-f0-9]{64})  ' + re.escape(str(PROBE_HOME).encode()) + rb'/(probe|facts)\.py', row)
        need(match and match[2] not in expected, 'probe_program_unconfirmed')
        expected[match[2]] = match[1].decode()
    need(expected.keys() == {b'probe', b'facts'}, 'probe_program_unconfirmed')
    apply_body = body('apply')
    for name, pin in expected.items():
        tag = name.upper() + b'_SOURCE_END'
        source = re.findall(rb'^cat > "\$LIB/' + name + rb"\.py" + rb'" <<\'' + tag + rb"'\n(.*?)^" + tag + rb'$',
                            apply_body, re.M | re.S)
        need(len(source) == 1 and sha(source[0]) == pin, 'probe_program_unconfirmed')
    return {name.decode() + '.py': pin for name, pin in expected.items()}


@contextlib.contextmanager
def probe_root_directory(path, *, allow_missing_leaf=False):
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open('/', flags)
    try:
        for index, component in enumerate(path.parts):
            if index:
                try:
                    child = os.open(component, flags, dir_fd=fd)
                except FileNotFoundError:
                    need(allow_missing_leaf and index == len(path.parts) - 1, 'script_target_scope_invalid')
                    yield None
                    return
                os.close(fd)
                fd = child
            info = os.fstat(fd)
            need(info.st_uid == info.st_gid == 0 and not info.st_mode & 0o022, 'script_target_scope_invalid')
        yield fd
    finally:
        os.close(fd)


def probe_target_info(folder, name):
    try:
        return os.stat(name, dir_fd=folder, follow_symlinks=False)
    except FileNotFoundError:
        return None


def check_probe_status(parent_fd, status, info, probe_fd):
    need(probe_fd is not None and stat.S_ISDIR(info.st_mode), 'script_target_scope_invalid')
    marker, mark = read_regular('status-folder', maximum=64, folder=probe_fd)
    need(mark.st_uid == mark.st_gid == 0 and stat.S_IMODE(mark.st_mode) in (0o600, 0o644)
         and marker == f'{info.st_dev}:{info.st_ino}\n'.encode(), 'script_target_scope_invalid')
    account = pwd.getpwnam(PROBE_ACCOUNT)
    group = grp.getgrnam(PROBE_ACCOUNT)
    need(account.pw_uid > 0 and group.gr_gid > 0 and account.pw_gid == group.gr_gid,
         'script_target_scope_invalid')
    fd = os.open(status.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
    try:
        opened = os.fstat(fd)
        current = probe_target_info(parent_fd, status.name)
        need(current is not None and os.path.samestat(opened, info) and os.path.samestat(opened, current)
             and (opened.st_uid, opened.st_gid, stat.S_IMODE(opened.st_mode)) == (account.pw_uid, group.gr_gid, 0o750),
             'script_target_scope_invalid')
    finally:
        os.close(fd)


def check_probe_targets(plan, stage, witness, base):
    status, agenda, timer = probe_installation(plan)
    absent = stage in ('before', 'restored')
    complete = stage == 'installed'
    try:
        with probe_root_directory(PROBE_HOME, allow_missing_leaf=True) as lib:
            need(lib is not None or not complete, 'script_target_scope_invalid')
            need(not absent or lib is None, 'script_target_scope_invalid')
            staging = None
            if lib is not None:
                allowed = {'probe.py', 'facts.py', 'status-folder'}
                if not complete:
                    allowed.add('status')  # Staging directory of the reviewed atomic publication.
                need(set(os.listdir(lib)) <= allowed, 'script_target_scope_invalid')
                staging = probe_target_info(lib, 'status')
                need(staging is None or (stat.S_ISDIR(staging.st_mode) and stat.S_IMODE(staging.st_mode) == 0o750),
                     'script_target_scope_invalid')
                pins = probe_program_hashes(base, plan)
                for name in ('probe.py', 'facts.py'):
                    info = probe_target_info(lib, name)
                    need((info is None and not complete) or (info is not None and not absent
                         and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                         and (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (0, 0, 0o644)),
                         'script_target_scope_invalid')
                    if info is not None:
                        body, opened = read_regular(name, folder=lib)
                        need(os.path.samestat(opened, info)
                             and (opened.st_uid, opened.st_gid, stat.S_IMODE(opened.st_mode)) == (0, 0, 0o644)
                             and sha(body) == pins[name], 'probe_program_unconfirmed')
            with parent(status) as folder:
                info = probe_target_info(folder, status.name)
                need((info is not None or not complete) and (info is None or not absent), 'script_target_scope_invalid')
                if info is not None:
                    need(staging is None, 'script_target_scope_invalid')
                    check_probe_status(folder, status, info, lib)

        with probe_root_directory(agenda.parent) as folder:
            info = probe_target_info(folder, agenda.name)
            if info is None:
                need(not complete, 'script_target_scope_invalid')
                return None
            need(not absent and stat.S_ISLNK(info.st_mode) and info.st_uid == info.st_gid == 0 and info.st_nlink == 1,
                 'script_target_scope_invalid')
            link = os.readlink(agenda.name, dir_fd=folder)
            need(link in (timer['path'], '../' + agenda.name), 'script_target_scope_invalid')
            current = [info.st_dev, info.st_ino, info.st_ctime_ns, link]
            need(witness is None or current == witness, 'script_target_scope_invalid')
            with probe_root_directory(PROBE_UNIT_DIR) as units:
                image = entry_at(units, agenda.name)
                need(image == timer['after'] or (stage == 'rollback' and witness == current and image is None),
                     'script_target_scope_invalid')
            final = probe_target_info(folder, agenda.name)
            need(final is not None and [final.st_dev, final.st_ino, final.st_ctime_ns] == current[:3],
                 'script_target_scope_invalid')
            return current
    except (KeyError, OSError):
        raise ValueError('script_target_scope_invalid') from None


def check_exception_script_targets(plan, *, stage='before', witness=None, base=None):
    if probe_installation(plan):
        return check_probe_targets(plan, stage, witness, base if base is not None else STATE / digest(plan)[:32])
    for name in plan.get('script_targets', ()):
        path = target(name)
        with parent(path) as directory:
            try:
                info = os.stat(path.name, dir_fd=directory, follow_symlinks=False)
            except FileNotFoundError:
                continue
            need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'script_target_scope_invalid')


@contextlib.contextmanager
def locked(path, deadline, busy, flags=0):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | flags)
    try:
        info = os.fstat(fd)
        need(flags or stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o002, 'lock_refused')
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                need(time.time() < deadline, busy)
                time.sleep(1)
        HELD_LOCKS.append(fd)
        try:
            yield
        finally:
            HELD_LOCKS.remove(fd)
    finally:
        os.close(fd)


def exclusive(deadline):
    return locked(STATE, deadline, 'channel_busy', os.O_DIRECTORY)


def house_lock(deadline):
    """The lock already shared by backup, updates and the promoter."""
    return locked(HOUSE_LOCK, deadline, 'house_busy')


@contextlib.contextmanager
def uninterrupted():
    """A dropped SSH session must not leave a change half done."""
    previous = {s: signal.signal(s, signal.SIG_IGN) for s in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM)}
    try:
        yield
    finally:
        for number, handler in previous.items():
            signal.signal(number, handler)


def responder():
    return c.owner_profile(c.sealed_json(c.POLICY)['engine'])['responder_uid']


def requests(base):
    return [read_json(p) for p in (base / 'requests').glob('[0-9a-f]*.json')]


def answered(request):
    """The recorded answer for diagnostics."""
    with contextlib.suppress(OSError, ValueError, AttributeError):
        return read_json(c.OWNER_STATE / (request['operation_id'] + '.json')).get('decision')


def registered_owner_decision(base, request, at):
    operation = request['operation_id']
    need(valid_id(operation), 'owner_request_envelope_changed')
    name = operation + '.json'
    uid = responder()
    need(read_json(base / 'requests' / name) == request
         and read_json(REQUESTS / name) == {'uid': uid, 'request': request}, 'owner_request_envelope_changed')
    return c.read_owner_decision(request, uid, at)


def authenticated_owner_decision(base, request, at):
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError, OverflowError, AttributeError):
        return registered_owner_decision(base, request, at)
    return 'pending'


def authenticated_decline(base, request, now):
    with contextlib.suppress(KeyError, TypeError, OverflowError):
        at = min(now, math.nextafter(request['expires_at'], -math.inf))
        return authenticated_owner_decision(base, request, at) == 'declined'
    return False


def declined(base):
    """A refusal is final for the plan, also when nobody was waiting for it."""
    now = time.time()
    return any(authenticated_decline(base, request, now) for request in requests(base))


def effect(plan):
    if plan.get('schema') == 2:
        # Changing evidence, the binary or the baseline cannot undo a refusal.
        return digest(['gate-hold-v1', plan['gate_hold']['action']])
    # Another precheck does not turn refused content into a new plan.
    return digest([plan['files'], {k: v for k, v in plan['scripts'].items() if k != PRECHECK}])


def channel_requests():
    return [r for _, r in located_channel_requests()]


def located_channel_requests():
    return [(folder, r) for folder in STATE.glob('[0-9a-z]*') if (folder / 'requests').is_dir()
            for r in requests(folder)]


def check_channel_slot(base):
    now = time.time()
    sent = located_channel_requests()
    need(not any(now < r['expires_at'] and authenticated_owner_decision(folder, r, now) not in ('approved', 'declined')
                 for folder, r in sent),
         'request_already_active')
    if CHANNEL_DAILY is not None:
        used = sum(now - r['issued_at'] < DAY for _, r in sent)
        current = read_json(base / 'plan.json') if (base / 'plan.json').exists() else {}
        gate = current.get('gate_hold', {})
        if gate.get('action') == 'engage' or (os.path.lexists(STATE / GATE_MARKER) and gate.get('action') != 'release'):
            need(used + 3 <= CHANNEL_DAILY, 'gate_release_capacity')
        need(used < CHANNEL_DAILY, 'request_limit')
    need(sum(now - r['issued_at'] < DAY for r in requests(base)) < PLAN_DAILY, 'request_limit')
    return now


def send(base, domain, risk, summary, binding, scope=None):
    now = check_channel_slot(base)
    request = {'operation_id': secrets.token_hex(16), 'level': risk, 'summary': summary, 'domain': domain,
               'issued_at': now, 'expires_at': now + WAIT, 'binding_sha256': digest(binding)}
    if risk == 'high':
        request['confirmation'] = 'single_v1'
    if scope:
        request['facts'] = scope
    # Recorded before the push: an interruption never sends a second one.
    write_new(base / 'requests' / (request['operation_id'] + '.json'), raw(request) + b'\n')
    register_owner_request(request)
    try:
        c.ask_owner(request)
    except (OSError, ValueError):
        # The same request is still open on the owner's authenticated terminal.
        print('push_unavailable: terminal_required', file=sys.stderr)
    return request


def register_owner_request(request):
    path = REQUESTS / (request['operation_id'] + '.json')
    envelope = {'uid': responder(), 'request': request}
    if os.path.lexists(path):
        need(read_json(path) == envelope, 'owner_request_envelope_changed')
        return False
    c.atomic_create(path, envelope)
    return True


def binding(plan):
    return [plan, c.owner_identities(), sha(Path(__file__).read_bytes())]


def check_program_unchanged(plan):
    try:
        current = Path(__file__).read_bytes()
    except OSError:
        raise ValueError('program_changed') from None
    need(sha(current) == LOADED_PROGRAM_SHA256 and PROTOCOL.encode() in current, 'program_changed')


def overlapping_exception_effect(left, right):
    if not (exceptional(left) or exceptional(right)):
        return False
    for a in left['files']:
        for b in right['files']:
            if a['path'] == b['path'] and (a['after'] == b['after'] or
                                          a['after'] and b['after'] and a['after'][0] == b['after'][0]):
                return True
    for phase in ('apply', 'check'):
        a, b = left['scripts'].get(phase), right['scripts'].get(phase)
        if a and b and a['sha256'] == b['sha256'] and (
                not left.get('script_targets') or not right.get('script_targets')
                or overlaps_targets(left['script_targets'], right['script_targets'])):
            return True
    return False


def check_declines(base, plan):
    now = time.time()
    for folder in STATE.glob('[0-9a-f]*'):
        if not declined(folder):
            continue
        if folder == base:
            raise ValueError('plan_declined')
        if any(now - r['issued_at'] < DAY for r in requests(folder)):
            other = read_json(folder / 'plan.json')
            need(effect(other) != effect(plan) and not overlapping_exception_effect(other, plan), 'plan_declined')


def check_exception_requests(base, plan):
    paths = declared_targets(plan)
    now = time.time()
    for folder in STATE.glob('[0-9a-f]*'):
        if folder == base or os.path.lexists(folder / 'attempt.json'):
            continue
        if any(now < r['expires_at'] and not authenticated_decline(folder, r, now) for r in requests(folder)):
            other = read_json(folder / 'plan.json')
            need(not (exceptional(other) or exceptional(plan))
                 or not overlaps_targets(paths, declared_targets(other)), 'exception_request_conflict')


def check_request_preconditions(base, plan):
    untouched(plan)
    if probe_installation(plan):
        probe_program_hashes(base, plan)
    if 'nodered_migration' not in plan:
        check_dossier_rounds(base, plan)
    check_rollback_flow(plan)
    check_release_children(base, plan)
    check_program_unchanged(plan)
    if 'nodered_migration' in plan:
        with house_lock(time.time() + 10):
            nodered_precheck(base, plan)
    if overlaps_targets(declared_targets(plan), authorizer_targets()):
        with house_lock(time.time() + 10):
            check_controller_transition(base, plan)
    if not exceptional(plan) and 'recovery' not in plan:
        script(base, plan, PRECHECK)


def recover_owner_request(base, plan, request):
    uid = responder()
    now = time.time()
    if now >= request['expires_at'] or c.read_owner_decision(request, uid, now) != 'pending':
        return
    check_request_preconditions(base, plan)
    untouched(plan)
    now = time.time()
    if now < request['expires_at'] and c.read_owner_decision(request, uid, now) == 'pending':
        if register_owner_request(request):
            print('owner_request_recovered: terminal_required', file=sys.stderr)


def ask(plan_id):
    with exclusive(time.time() + 10):
        base, plan = load(plan_id)
        current_exception(base, plan)
        if exceptional(plan):
            need(not any(expired_without_vote(r) for r in requests(base)), 'exception_delivery_sealed')
        check_program_unchanged(plan)
        need(not os.path.lexists(base / 'attempt.json'), 'plan_consumed')
        check_operation_reconciled(base, plan)
        check_declines(base, plan)
        check_exception_requests(base, plan)
        request = reusable_request(base, plan)
        if not request:
            check_channel_slot(base)
            check_request_preconditions(base, plan)
        turn = require_administrative_turn(base, plan)
        if request:
            path = REQUESTS / (request['operation_id'] + '.json')
            if os.path.lexists(path):
                register_owner_request(request)
            else:
                recover_owner_request(base, plan, request)
            return request
        if controller_successor(plan):
            check_controller_executor(base)
            need(time.time() < turn['expires'], 'queue_waiting_for_turn')
        check_program_unchanged(plan)
        summary, scope = notice(plan)
        return send(base, plan['domain'], level(plan), summary, binding(plan), scope)


def reusable_request(base, plan):
    expected = digest(binding(plan))
    matching = sorted(requests(base), key=lambda r: r['issued_at'], reverse=True)
    for request in matching:
        now = time.time()
        if (now < request['expires_at'] and request_matches(plan, request, expected)
                and c.read_owner_decision(request, responder(), now) in ('pending', 'approved')):
            return request
    return None


def request_matches(plan, request, expected):
    summary, scope = notice(plan)
    return (request['binding_sha256'] == expected and request['level'] == level(plan)
            and request['summary'] == summary and request.get('domain') == plan['domain']
            and request.get('facts') == scope
            and (not exceptional(plan) or request.get('confirmation') == 'single_v1'))


def reusable(plan_id):
    base, plan = load(plan_id)
    if os.path.lexists(base / 'attempt.json') or declined(base):
        return None
    return reusable_request(base, plan)


def affects_dossier_selection(base, plan):
    for item in plan['files']:
        path = item['path']
        if (path in (str(PROGRAM), str(QUEUE_PROGRAM), str(QUEUE_ORDER),
                     '/usr/local/sbin/raspberry-admin-approval')
                or NODERED_SELECTION_CONTROL.search(path)
                or (Path(path).parent == RELEASE_DIR and item['source'] == 'release.json')):
            return True
    for item in plan['scripts'].values():
        script = sealed(base, item['source'], item['sha256'])
        if any(NODERED_SELECTION_REFERENCE.search(line) for line in script.splitlines()
               if not line.lstrip().startswith(b'#')):
            return True
    return False


def check_dossier_rounds(base, plan):
    if affects_dossier_selection(base, plan):
        selector = {'__file__': str(NODERED_DOSSIER), '__name__': 'protected_dossier'}
        source = c.checked_read(NODERED_DOSSIER, 0o755)
        exec(compile(source, str(NODERED_DOSSIER), 'exec'), selector)
        try:
            selector['check_administrative_rounds'](authenticated_rounds_only='nodered_migration' not in plan)
        except selector['DossierBusy'] as blocked:
            reason = str(blocked)
            if 'retry_after' in blocked.details:
                reason += f" retry_after={blocked.details['retry_after']}"
            if 'next_event' in blocked.details:
                reason += f" next_event={blocked.details['next_event']}"
            raise ValueError(reason) from None


def dossier_selection_conflict():
    # Call under exclusive() at either entry point. A decision can arrive
    # without this lock, so both pending and approved reserve the same scope.
    conflict = None
    for base in STATE.iterdir():
        if not valid_id(base.name) or not (base / 'requests').is_dir():
            continue
        state = outcome(base)
        if state in ('applied', 'rolled_back'):
            continue
        active = []
        if state is None:
            now = time.time()
            active = [r for r in requests(base) if now < r['expires_at']]
            if not active or declined(base):
                continue
        plan = read_json(base / 'plan.json')
        if not affects_dossier_selection(base, plan):
            continue
        _, plan = load(base.name)
        if state in ('uncertain', 'needs_person'):
            return {'reason': 'dossier_selection_recovery_pending', 'plan_id': base.name,
                    'state': state, 'next_event': 'administrative_status_and_rollback'}
        try:
            check_declines(base, plan)
        except ValueError as error:
            if str(error) != 'plan_declined':
                raise
            continue
        expected = digest(binding(plan))
        scope, risk = facts(plan), level(plan)
        for request in active:
            if (request['binding_sha256'] != expected or request['level'] != risk
                    or request['summary'] != plan['summary'] or request.get('domain') != plan['domain']
                    or request.get('facts') != scope):
                continue
            now = time.time()
            if (now < request['expires_at'] and not authenticated_decline(base, request, now)
                    and (conflict is None or request['expires_at'] < conflict['retry_after'])):
                conflict = {'reason': 'dossier_selection_decision_open', 'plan_id': base.name,
                            'operation_id': request['operation_id'], 'retry_after': request['expires_at'],
                            'next_event': 'administrative_applied_declined_or_expired'}
    return conflict


def ready(base, plan, deadline):
    """Nothing is spent yet: give a passing condition a moment, never past the window."""
    check_rollback_flow(plan)
    if probe_installation(plan):
        probe_program_hashes(base, plan)
    if 'nodered_migration' in plan:
        nodered_precheck(base, plan)
        return
    if PRECHECK not in plan['scripts']:
        return
    limit = min(time.time() + PRECHECK_RETRY, deadline)
    while True:
        try:
            return script(base, plan, PRECHECK)
        except ValueError as error:
            need(str(error) == PRECHECK + '_failed' and time.time() + PRECHECK_PAUSE < limit, str(error))
            time.sleep(PRECHECK_PAUSE)


def wait(request, pause=2):
    uid = responder()
    while time.time() < request['expires_at'] - pause:
        decision = c.read_owner_decision(request, uid, time.time())
        if decision != 'pending':
            return decision
        time.sleep(pause)
    return 'expired'


def unit(base, name):
    return f'raspberry-admin-approval-{base.name[:12]}-{name}.service'


def systemd(*args, timeout=330):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          timeout=timeout, pass_fds=tuple(HELD_LOCKS) if args[0] == '/usr/bin/systemd-run' else (),
                          env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C.UTF-8'})


def stopped(base, *, include_precheck=False):
    """The unit outlives a killed client, so its end is confirmed, not assumed."""
    for name in (*SCRIPTS, PRECHECK) if include_precheck else SCRIPTS:
        systemd('/usr/bin/systemctl', 'stop', unit(base, name))
        state = systemd('/usr/bin/systemctl', 'is-active', unit(base, name)).stdout.strip()
        need(state in (b'inactive', b'failed', b'unknown'), 'script_still_running')


def precheck_units_absent(base):
    # Inspect the manager without stopping anything. A listed unit, pending
    # job or failed query leaves the execution state unconfirmed.
    units = [unit(base, name) for name in (PRECHECK, *SCRIPTS)]
    for args in (('list-units', '--all', '--plain'), ('list-jobs',)):
        result = systemd('/usr/bin/systemctl', *args, '--no-pager', '--no-legend', *units)
        need(result.returncode == 0 and not result.stdout.strip(), 'precheck_units_unconfirmed')


def precheck_artifacts_present(base):
    return any(base.glob('precheck-*')) or any(base.glob('controller-precheck-*.log'))


def controller_precheck_artifacts(base):
    return (precheck_artifacts_present(base) or any(base.glob('*.log'))
            or any((base / 'backup').iterdir()))


def controller_precheck_jobs(base):
    if not os.path.lexists(STATE / '.deployment-queue.sqlite3'):
        return []
    return [row for row in committed_queue_records() if row.get('plan_id') == base.name]


def controller_approved_requests(base, now):
    approved = set()
    for request in requests(base):
        operation = request['operation_id']
        need(valid_id(operation) and finite_time(request['expires_at']), PRECHECK_UNPROVEN)
        name = operation + '.json'
        witness = os.path.lexists(REQUESTS.parent / 'terminal-witnesses' / name)
        if not witness and (not os.path.lexists(c.OWNER_STATE / name) or expired_without_vote(request)):
            continue
        at = min(now, math.nextafter(request['expires_at'], -math.inf))
        decision = registered_owner_decision(base, request, at)
        need(decision in ('approved', 'declined'), PRECHECK_UNPROVEN)
        if decision == 'approved':
            approved.add(operation)
    return approved


def precheck_artifact(path, maximum):
    body, info = read_regular(path, maximum)
    need(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600,
         PRECHECK_UNPROVEN)
    return body


def controller_precheck_history(base, plan, now, *, check_baseline=True):
    reason = PRECHECK_UNPROVEN
    marker = base / 'precheck-start'
    need(controller_successor(plan) and os.path.lexists(marker) and precheck_artifact(marker, 0) == b'', reason)
    item, = plan['files']
    if check_baseline:
        need(file_image(plan, item) == item['before'], 'precheck_baseline_changed')
    ordinary = {'plan.json', 'backup', 'source', 'requests', 'precheck-start',
                'supersedes.json', 'expired-requests.json'}
    names = {path.name for path in base.iterdir()}
    starts, ends, logs = set(), set(), set()
    for name in names - ordinary:
        record = PRECHECK_RECORD.fullmatch(name)
        if record:
            (starts if record[2] == 'start' else ends).add(record[1])
        elif PRECHECK_LOG.fullmatch(name):
            logs.add(name)
        else:
            need(re.fullmatch(r'retired-[0-9a-f]{32}\.json', name), reason)
    need(starts and starts == ends, reason)
    history = []
    seen_logs = set()
    uid = responder()
    plan_sha = digest(plan)
    program = item['before'][0]
    binding_sha = digest([plan, c.owner_identities(), program])
    for run in sorted(starts):
        start = decode_json(precheck_artifact(base / f'precheck-{run}-start.json', 32768))
        end = decode_json(precheck_artifact(base / f'precheck-{run}-end.json', 32768))
        exact(start, ('run_id', 'operation_id', 'request_sha256', 'program_sha256', 'plan_sha256', 'queue_id', 'at'), reason)
        exact(end, ('start_sha256', 'result', 'at', 'logs'), reason)
        operation = start['operation_id']
        need(start['run_id'] == run and valid_id(operation) and valid_id(start['queue_id']) and start['plan_sha256'] == plan_sha
             and start['program_sha256'] == program and end['start_sha256'] == digest(start)
             and finite_time(start['at']) and finite_time(end['at']) and start['at'] <= end['at'] <= now
             and end['result'] in ('passed', 'failed', 'not_started'), reason)
        name = operation + '.json'
        request = read_json(base / 'requests' / name)
        need(request['operation_id'] == operation and digest(request) == start['request_sha256']
             and read_json(REQUESTS / name) == {'uid': uid, 'request': request}
             and finite_time(request['issued_at']) and finite_time(request['expires_at'])
             and request['issued_at'] <= start['at'] < request['expires_at'] - 5
             and request_matches(plan, request, binding_sha)
             and c.read_owner_decision(request, uid, start['at']) == 'approved', reason)
        kept = end['logs']
        need(type(kept) is dict and kept.keys() <= logs - seen_logs, reason)
        if end['result'] == 'not_started':
            need(not kept and end['at'] >= request['expires_at'] - 5, reason)
        else:
            need(kept, reason)
        for log, expected in kept.items():
            need(sha(precheck_artifact(base / log, 16384)) == expected, reason)
        seen_logs.update(kept)
        history.append((start, end, request))
    need(seen_logs == logs, reason)
    return history


def verified_controller_prechecks(base, plan, now, jobs, *, check_baseline=True):
    """Match the complete local history to the reservations that witnessed it."""
    reason = PRECHECK_UNPROVEN
    need(all(('controller_attempt_sha256' in job) == ('controller_attempt_expiry' in job)
             for job in jobs), reason)
    journal = {job['id']: job for job in jobs if
               {'precheck_runs', 'precheck_closure_sha256', 'controller_attempt_expiry'} & job.keys()}
    if not journal and not controller_precheck_artifacts(base):
        return []
    history = controller_precheck_history(base, plan, now, check_baseline=check_baseline)
    need({start['queue_id'] for start, _, _ in history} == journal.keys(), reason)
    backup = base / 'backup'
    need(stat.S_ISDIR(backup.lstat().st_mode), reason)
    names = {path.name for path in backup.iterdir()}
    if names or any('precheck_runs' in job for job in journal.values()):
        need(names == {'0'} and sha(precheck_artifact(backup / '0', 8 * 1024 * 1024))
             == plan['files'][0]['before'][0], reason)
    resources = plan_resources(base, plan)
    for queue_id, job in journal.items():
        runs = queue_precheck_history(queue_id, history)
        need(not job.get('resume_state') and job['intent'] == digest(plan) and job['resources'] == resources
             and all(job['created'] <= start['at'] for start, _, _ in runs), reason)
        if 'precheck_runs' in job:
            need(job['precheck_runs'] == {start['run_id']: {'start_sha256': digest(start), 'end_sha256': digest(end)}
                                         for start, end, _ in runs}, reason)
        if job['state'] == 'expired':
            need(job['events'] and job.get('precheck_closure_sha256') == precheck_closure_digest(job, runs), reason)
            event = job['events'][-1]
            need(event['state'] == 'expired' and event['reason'] == CONTROLLER_PRECHECK_CLOSED
                 and event['effect'] == 'not_started' and finite_time(event['at'])
                 and job['expires'] <= event['at'] <= now
                 and all(max(end['at'], request['expires_at']) <= event['at'] for _, end, request in runs), reason)
            verify_controller_attempt_expiry(job, plan, runs, event['at'])
        else:
            need(job['state'] in ('admin', 'reconcile') and 'precheck_runs' in job
                 and 'precheck_closure_sha256' not in job, reason)
            verify_controller_attempt_expiry(job, plan, runs, now)
    return history


def precheck_closure_digest(job, runs):
    if 'controller_attempt_expiry' in job:
        return digest([runs, job['controller_attempt_expiry']])
    return digest(runs)


def verify_controller_attempt_expiry(job, plan, runs, now):
    if 'controller_attempt_expiry' not in job:
        return
    reason = PRECHECK_UNPROVEN
    proof = job['controller_attempt_expiry']
    exact(proof, ('attempt', 'precheck_run', 'at'), reason)
    attempt = proof['attempt']
    exact(attempt, ('operation_id', 'program_sha256', 'owner_exception', 'at'), reason)
    need(job['controller_attempt_sha256'] == digest(attempt)
         and finite_time(attempt['at']) and finite_time(proof['at']) and proof['at'] <= now, reason)
    need(any(start['run_id'] == proof['precheck_run'] and end['result'] == 'passed'
             and attempt['operation_id'] == request['operation_id']
             and attempt['program_sha256'] == start['program_sha256']
             and attempt['owner_exception'] == exception_acceptance(plan, request)
             and end['at'] <= attempt['at'] < request['expires_at'] - 5 <= proof['at']
             for start, end, request in runs), reason)


@contextlib.contextmanager
def controller_reservation_change(base, plan, reservation):
    # The caller holds the administrative and house locks through ready and commit.
    with deployment_queue() as queue, queue.change():
        job = queue.lookup('id', reservation)
        need(job and job.get('plan_id') == base.name and not job.get('resume_state')
             and job['intent'] == digest(plan) and job['resources'] == plan_resources(base, plan), PRECHECK_UNPROVEN)
        queue.require_turn(job, ('admin',))
        yield job
        queue.store(job)


def record_precheck_run(base, plan, start, end=None):
    # Keep every run beyond the event ring.
    with controller_reservation_change(base, plan, start['queue_id']) as job:
        runs = job.setdefault('precheck_runs', {})
        run = start['run_id']
        opened = {'start_sha256': digest(start), 'end_sha256': None}
        if end is None:
            need(run not in runs, PRECHECK_UNPROVEN)
        else:
            need(runs.get(run) == opened, PRECHECK_UNPROVEN)
            opened['end_sha256'] = digest(end)
        runs[run] = opened


def checked_controller_prechecks(base, plan, request):
    now = time.time()
    history = verified_controller_prechecks(base, plan, now, controller_precheck_jobs(base))
    proven = {previous['operation_id'] for _, _, previous in history}
    need(controller_approved_requests(base, now) <= proven | {request['operation_id']}, PRECHECK_UNPROVEN)
    if history:
        precheck_units_absent(base)
    return history


def controller_precheck(base, plan, request, turn, deadline):
    """Journal a ready call, including all its isolated executions.

    Use status and queue status for the same plan and reservation after an
    interruption. Run (or run-queued with the original credentials) can
    revalidate the precheck while the approval is usable. Before an attempt,
    rollback has no installation to reverse. Missing proof keeps
    the turn in reconciliation and must be recovered from the original records.
    After both windows expire, the queue can close a fully proved precheck
    with the original image still live and all stage units confirmed absent.
    """
    check_program_unchanged(plan)
    need(time.time() < deadline, 'request_expired')
    checked_controller_prechecks(base, plan, request)
    before = set(base.glob('*.log'))
    run = secrets.token_hex(16)
    start = {'run_id': run, 'operation_id': request['operation_id'], 'request_sha256': digest(request),
             'program_sha256': LOADED_PROGRAM_SHA256, 'plan_sha256': digest(plan),
             'queue_id': turn['id'], 'at': time.time()}
    need(start['at'] < deadline, 'request_expired')
    record_precheck_run(base, plan, start)
    if not os.path.lexists(base / 'precheck-start'):
        write_new(base / 'precheck-start', b'')
    backup = base / 'backup' / '0'
    if not os.path.lexists(backup):
        body, _ = read_regular(PROGRAM)
        need(sha(body) == start['program_sha256'], 'precheck_baseline_changed')
        write_new(backup, body)
    record_operation(base, f'precheck-{run}-start', start)
    failure = None
    result = 'passed'
    if time.time() >= deadline:
        # Only this branch can close the run without having called ready.
        failure = ValueError('request_expired')
        result = 'not_started'
    else:
        try:
            ready(base, plan, deadline)
        except ValueError as error:
            if str(error) != PRECHECK + '_failed':
                raise
            failure = error
            result = 'failed'
    check_program_unchanged(plan)
    item, = plan['files']
    need(file_image(plan, item) == item['before'], 'precheck_baseline_changed')
    logs = set(base.glob('*.log')) - before
    need(bool(logs) == (result != 'not_started')
         and all(PRECHECK_LOG.fullmatch(path.name) for path in logs), PRECHECK_UNPROVEN)
    end = {
        'start_sha256': digest(start), 'result': result, 'at': time.time(),
        'logs': {path.name: sha(precheck_artifact(path, 16384)) for path in logs},
    }
    record_operation(base, f'precheck-{run}-end', end)
    record_precheck_run(base, plan, start, end)
    if failure:
        raise failure
    return run


def queue_precheck_history(queue_id, history):
    return [row for row in history if row[0]['queue_id'] == queue_id]


def closed_controller_precheck(base, previous, plan):
    reason = PRECHECK_UNPROVEN
    need(controller_successor(previous) and controller_successor(plan)
         and len(previous['review']['rounds']) == len(plan['review']['rounds']), reason)
    old, = previous['files']
    new, = plan['files']
    need(old['path'] == new['path'] and old['before'] == new['before']
         and previous['baseline'] == plan['baseline'], 'precheck_baseline_changed')
    need(old['after'] != new['after'] or any(previous['scripts'][name]['sha256'] != value['sha256']
             for name, value in plan['scripts'].items()), 'exception_delivery_sealed')
    _, sealed_plan = load(base.name)
    need(previous == sealed_plan and os.path.lexists(STATE / '.deployment-queue.sqlite3'), reason)
    with house_lock(time.time() + 10), deployment_queue() as queue:
        queue.refresh()
        now = time.time()
        jobs = controller_precheck_jobs(base)
        history = verified_controller_prechecks(base, previous, now, jobs)
        need(not any(row.get('plan_id') == base.name for row in queue.active()), reason)
        proven = {request['operation_id'] for _, _, request in history}
        need(proven and controller_approved_requests(base, now) == proven, reason)
        precheck_units_absent(base)
    return proven


def run_script_unit(service, limits, command, **options):
    return systemd('/usr/bin/systemd-run', '--expand-environment=no', '--quiet', '--wait', '--pipe', '--collect', '--unit', service,
                   '-p', 'CPUQuota=50%', '-p', 'MemoryMax=512M', '-p', 'MemorySwapMax=0', '-p', 'TasksMax=64',
                   '-p', 'IOWeight=20', '-p', 'RuntimeMaxSec=240', '-p', 'TimeoutStopSec=10', *limits, *command, **options)


def run_controller_unit(base, phase, credential, **options):
    # Bash probes sockets and stdin at startup. Both calls stay denied.
    limits = ['-p', credential, '-p', 'DynamicUser=yes',
              '-p', 'NoNewPrivileges=yes', '-p', 'CapabilityBoundingSet=',
              '-p', 'ProtectSystem=strict', '-p', 'ProtectHome=yes',
              '-p', 'PrivateTmp=yes', '-p', 'PrivateDevices=yes', '-p', 'PrivateNetwork=yes',
              '-p', 'RestrictNamespaces=yes', '-p', 'ProtectProc=invisible',
              '-p', 'ProtectKernelTunables=yes', '-p', 'ProtectControlGroups=yes',
              '-p', 'SystemCallArchitectures=native',
              '-p', 'SystemCallFilter=~@network-io io_uring_setup socket:EPERM getpeername:EPERM',
              '-p', 'RuntimeMaxSec=60']
    command = ('/bin/bash', '-o', 'pipefail', '-c',
               '/bin/bash "$CREDENTIALS_DIRECTORY/stage.sh" 2>&1 | /usr/bin/tail -c 16384')
    return run_script_unit(unit(base, phase), limits, command, **options)


def check_controller_executor(base):
    credential = f'SetCredential=stage.sh:(( EUID != 0 )) && echo {CONTROLLER_PROBE_MARKER}'
    reason = 'controller_executor_probe_failed'
    try:
        result = run_controller_unit(base, 'executor-probe', credential, timeout=CONTROLLER_PROBE_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError(reason) from None
    need(result.returncode == 0 and result.stdout == (CONTROLLER_PROBE_MARKER + '\n').encode(), reason)


def execute(base, name, path):
    """Capped, so that a reviewed script cannot take the house down by load."""
    phase = name.removeprefix('exception-').removeprefix('controller-')
    if name.startswith('controller-'):
        try:
            result = run_controller_unit(base, phase, f'LoadCredential=stage.sh:{path}')
        except subprocess.TimeoutExpired as error:
            if phase == PRECHECK and error.stdout is not None:
                write_new(base / f'{name}-{secrets.token_hex(4)}.log', error.stdout[-16384:])
            raise
    else:
        # Even if the client disappears, systemd must not overlap gate operations.
        service = GATE_UNIT if phase == 'gate' else unit(base, phase)
        # For other prechecks, these limits guard against accidental direct writes.
        limits = PRECHECK_LIMITS if phase == PRECHECK else []
        command = ('/bin/bash', '-o', 'pipefail', '-c', '/bin/bash "$1" 2>&1 | /usr/bin/tail -c 16384', name, str(path))
        if phase != name:
            readonly = ' '.join('-' + path for path in sorted(exception_protected_paths()))
            limits = [*limits, '-p', f'ReadOnlyPaths={readonly}', '-p',
                      'CapabilityBoundingSet=~CAP_SYS_ADMIN CAP_SYS_PTRACE CAP_SYS_MODULE CAP_SYS_RAWIO']
        result = run_script_unit(service, limits, command)
    write_new(base / f'{name}-{secrets.token_hex(4)}.log', result.stdout[-16384:])
    return result.returncode


def script(base, plan, name):
    need('nodered_migration' not in plan, 'nodered_migration_native_phase')
    if name in plan['scripts']:
        item = plan['scripts'][name]
        body = sealed(base, item['source'], item['sha256'])
        if controller_successor(plan):
            target, = plan['files']
            image = target['before' if name == PRECHECK else 'after']
            need(file_image(plan, target) == image, 'controller_image_changed')
            need(execute(base, 'controller-' + name, base / 'source' / item['source']) == 0, name + '_failed')
            need(file_image(plan, target) == image, 'controller_image_changed')
            return
        protected = exceptional(plan) or 'recovery' in plan
        probe = probe_installation(plan) if exceptional(plan) else None
        if protected:
            need(not CONTROL.search(body.decode('utf-8', errors='replace'))
                 and not NODERED_SELECTION_REFERENCE.search(body),
                 'exception_scope_refused')
            check_program_unchanged(plan)
            if probe and name == 'rollback':
                check_exception_script_targets(plan, stage='rollback', witness=probe_timer_witness(base, plan))
            else:
                check_exception_script_targets(plan, stage='installed' if probe and name == 'check' else 'before')
        execution = 'exception-' + name if protected else name
        status = execute(base, execution, base / 'source' / item['source'])
        if protected:
            check_program_unchanged(plan)
            if probe and name == 'apply':
                check_exception_script_targets(plan, stage='installed' if status == 0 else 'partial')
            elif probe and name == 'rollback':
                check_exception_script_targets(plan, stage='restored' if status == 0 else 'rollback',
                                               witness=probe_timer_witness(base, plan))
            else:
                check_exception_script_targets(plan, stage='installed' if probe and name == 'check' else 'before')
        need(status == 0, name + '_failed')


def operation_command(*args):
    try:
        return subprocess.run(args, env={'LC_ALL': 'C', 'PATH': '/usr/bin:/bin'},
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=8)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError('operation_command_failed') from None


def sudo_policy(rule):
    principal = rule.name.removeprefix('99-').removesuffix('-admin')
    result = operation_command('/usr/bin/sudo', '-n', '-ll', '-U', principal)
    need(result.returncode == 0, 'sudo_policy_unconfirmed')
    return sha(result.stdout)


def change_sudo_mode(rule, expected, entry):
    with parent(rule) as folder:
        fd = os.open(rule.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(fd)
            need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 8 * 1024 * 1024
                 and not os.listxattr(fd), 'sudo_rule_refused')
            before = [sha(stream.read(8 * 1024 * 1024 + 1)), stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid]
            current = os.stat(rule.name, dir_fd=folder, follow_symlinks=False)
            need(before == expected and os.path.samestat(info, current), 'baseline_changed')
            if expected[1] != entry[1]:
                os.fchmod(fd, entry[1])
            os.fsync(fd)
        need(entry_at(folder, rule.name) == entry
             and os.path.samestat(info, os.stat(rule.name, dir_fd=folder, follow_symlinks=False)),
             'readback_failed')


def operation_record(base, name):
    try:
        return read_json(base / (name + '.json'))
    except FileNotFoundError:
        return None


def record_operation(base, name, value):
    write_new(base / (name + '.json'), raw(value) + b'\n')


def file_image(plan, item):
    return live(sudo_rule(item['path']) if 'operation' in plan else target(item['path']))


def matches_afterimage(plan):
    try:
        if probe_installation(plan):
            check_exception_script_targets(plan, stage='installed')
        return all(file_image(plan, item) == item['after'] for item in plan['files']) and (
            'nodered_migration' not in plan or live(NODERED_TEMPLATE) ==
            [plan['nodered_migration']['unit_after_sha256'], 0o644, 0, 0])
    except (OSError, ValueError):
        return False


def apply_sudo_mode(plan):
    item, = plan['files']
    rule = sudo_rule(item['path'])
    policy = sudo_policy(rule)
    change_sudo_mode(rule, item['before'], item['after'])
    need(operation_command('/usr/sbin/visudo', '-c').returncode == 0, 'sudo_policy_invalid')
    need(sudo_policy(rule) == policy, 'sudo_policy_changed')


def place(path, body, entry, expected):
    """Swap in the new version and look at what came out before dropping it."""
    name, temp = path.name, f'.{path.name}.{LEFT}-{secrets.token_hex(8)}'
    with parent(path) as folder:
        disposable = True
        try:
            if entry is not None:
                fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=folder)
                with os.fdopen(fd, 'wb') as stream:
                    stream.write(body)
                    stream.flush()
                    os.fchown(fd, entry[2], entry[3])
                    os.fchmod(fd, entry[1])
                    # A default ACL in the folder would be inherited here.
                    need(not os.listxattr(fd), 'extended_attributes_refused')
                    os.fsync(fd)
            if expected is None:
                try:
                    rename(folder, temp, name, 1)
                except FileExistsError:
                    raise ValueError('baseline_changed') from None
            else:
                disposable = False
                if entry is None:
                    rename(folder, name, temp, 1)
                else:
                    rename(folder, temp, name, 2)
                try:
                    same = entry_at(folder, temp) == expected
                except (OSError, ValueError):
                    same = False
                if not same:
                    # Somebody else's version came out: put it back.
                    if entry is None:
                        rename(folder, temp, name, 1)
                    else:
                        rename(folder, temp, name, 2)
                disposable = True
                need(same, 'baseline_changed')
        finally:
            if disposable:
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(temp, dir_fd=folder)
            os.fsync(folder)
        need(entry_at(folder, name) == entry, 'readback_failed')


def reversible(plan):
    now = [file_image(plan, item) for item in plan['files']]
    need(all(n in (i['before'], i['after']) for n, i in zip(now, plan['files'])), 'baseline_changed')
    return now


def check_rollback_flow(plan):
    if 'rollback_flow_sha256' in plan:
        flow = HOUSE / 'nodered' / 'flows.json'
        with parent(flow) as folder:
            content, _ = read_regular(flow.name, folder=folder)
        graph = c.decode(content)
        need(type(graph) is list and digest(graph) in plan['rollback_flow_sha256'],
             'rollback_flow_changed')


def backup_body(base, index, before):
    if before is None:
        return None
    body, _ = read_regular(base / 'backup' / str(index))
    need(sha(body) == before[0], 'backup_changed')
    return body


def probe_timer_witness(base, plan):
    record = operation_record(base, 'probe-timer-before-restore')
    if record is None:
        return None
    exact(record, ('plan_sha256', 'link'), 'script_target_scope_invalid')
    need(record['plan_sha256'] == digest(plan) and type(record['link']) is list
         and len(record['link']) == 4, 'script_target_scope_invalid')
    return record['link']


def restore(base, plan):
    """The reviewed way back. Refuses to overwrite somebody else's change."""
    need(plan['schema'] != 2, 'separate_gate_plan_required')
    gate_check(plan)
    if 'nodered_migration' in plan:
        before, after = nodered_migration_proof(base, plan, backup=True)
        disk = nodered_root_image(NODERED_TEMPLATE, 0o644)
        need(disk in (before['unit'], after['unit']) and not mounted(
            [item['path'] for item in plan['files']] + [str(NODERED_TEMPLATE)]), 'nodered_migration_unit')
        nodered_quiet()
        now = reversible(plan)
        boot = nodered_transition_socket()
        for index, item in reversed(list(enumerate(plan['files']))):
            if now[index] != item['before']:
                place(target(item['path']), backup_body(base, index, item['before']), item['before'], item['after'])
        nodered_swap_unit(after['unit'], before['unit'])
        window = nodered_reload_and_observe(base, 'rollback', before, boot)
        for item in plan['files']:
            clear(target(item['path']), (item['before'], item['after']))
        return window
    stopped(base, include_precheck=exceptional(plan) or 'recovery' in plan)
    check_rollback_flow(plan)
    now = reversible(plan)
    check_controller_transition(base, plan, reverting=True)
    probe = probe_installation(plan)
    if probe:
        if (base / 'script-started').exists():
            witness = probe_timer_witness(base, plan)
            observed = check_exception_script_targets(plan, stage='rollback', witness=witness)
            if observed is not None and witness is None:
                # The declarative timer is removed before the rollback
                # script. Remember only an exact link to its checked image.
                record_operation(base, 'probe-timer-before-restore', {'plan_sha256': digest(plan), 'link': observed})
        else:
            check_exception_script_targets(plan)
    if 'operation' in plan:
        item, = plan['files']
        change_sudo_mode(sudo_rule(item['path']), now[0], item['before'])
        return
    for index, item in reversed(list(enumerate(plan['files']))):
        if now[index] != item['before']:
            body = backup_body(base, index, item['before'])
            place(target(item['path']), body, item['before'], item['after'])
    if (base / 'script-started').exists():
        script(base, plan, 'rollback')
    if exceptional(plan):
        need(all(file_image(plan, item) == item['before'] for item in plan['files']), 'rollback_readback_failed')
    for item in plan['files']:
        clear(target(item['path']), (item['before'], item['after']))


def clear(path, known):
    """Temporary files of an interrupted swap, unless they hold other work."""
    with parent(path) as folder:
        for name in os.listdir(folder):
            if re.fullmatch(re.escape(f'.{path.name}.{LEFT}-') + '[0-9a-f]{16}', name):
                with contextlib.suppress(OSError, ValueError):
                    if entry_at(folder, name) in known:
                        os.unlink(name, dir_fd=folder)
        os.fsync(folder)


def apply_gate(base, plan):
    # Called under both locks after consuming a verified high-risk decision.
    # The driver reads the sealed plan next to its source, checks the fresh
    # baseline, acts once and verifies its postconditions before returning 0.
    # Never drop a hold on a timeout, rollback or ambiguous execution.
    gate = plan['gate_hold']
    path = STATE / GATE_MARKER
    gate_check(plan)
    need(not os.path.lexists(base / 'gate-result.json'), 'gate_receipt_exists')
    sealed(base, GATE_COPY, gate['driver_sha256'])
    if gate['action'] == 'engage':
        write_new(path, raw({'engagement': digest(plan), 'driver_plan': gate['driver_plan'],
                             'driver_sha256': gate['driver_sha256']}))
    else:
        # Do not race a still-running engagement after an interrupted client.
        state = systemd('/usr/bin/systemctl', 'is-active', GATE_UNIT).stdout.strip()
        need(state in (b'inactive', b'failed', b'unknown'), 'gate_still_running')
    need(execute(base, 'gate', base / 'source' / GATE_COPY) == 0, 'gate_not_verified')
    receipt = read_json(base / 'gate-result.json')
    exact(receipt, ('plan_sha256', 'active', 'both_off', 'drained', 'verified'))
    need(receipt['plan_sha256'] == digest(plan) and receipt['active'] is (gate['action'] == 'engage')
         and all(receipt[k] is True for k in ('both_off', 'drained', 'verified')), 'gate_not_verified')
    if gate['action'] == 'release':
        gate_check(plan)
        path.unlink()
        sync_folder(STATE)


def apply(plan_id, request):
    deadline = request['expires_at'] - 5
    with exclusive(deadline):
        base, plan = load(plan_id)
        current_exception(base, plan)
        check_program_unchanged(plan)
        need(not os.path.lexists(base / 'attempt.json'), 'plan_consumed')
        check_operation_reconciled(base, plan)
        if 'nodered_migration' not in plan:
            check_dossier_rounds(base, plan)
        turn = require_administrative_turn(base, plan)
        with house_lock(deadline), uninterrupted():
            check_program_unchanged(plan)
            need(request_matches(plan, request, digest(binding(plan))), 'plan_changed')
            if exceptional(plan) or 'recovery' in plan:
                operation = request['operation_id']
                need(valid_id(operation) and read_json(base / 'requests' / (operation + '.json')) == request
                     and read_json(REQUESTS / (operation + '.json')) ==
                     {'uid': responder(), 'request': request}, 'owner_request_envelope_changed')
            # The decision is read before the precheck and again after it.
            need(c.read_owner_decision(request, responder(), time.time()) == 'approved', 'not_approved')
            if 'nodered_migration' in plan:
                need(nodered_owner_accepted(request, time.time()), 'nodered_migration_ha_required')
            need(not (base / 'attempt.json').exists(), 'plan_consumed')
            untouched(plan)
            check_declines(base, plan)
            check_exception_requests(base, plan)
            need(time.time() < deadline, 'request_expired')
            if 'recovery' in plan:
                incident, original = recovery_incident(base, plan)
                link = plan['recovery']
                check_recovery_images(original, plan)
                if recorded_outcome(incident) == 'applied':
                    if not os.path.lexists(incident / 'recovery-required.json'):
                        record_operation(incident, 'recovery-required', link)
                    need(read_json(incident / 'recovery-required.json') == link, 'recovery_incident_changed')
                if not os.path.lexists(base / 'recovery-start.json'):
                    record_operation(base, 'recovery-start', link)
                stop_recovery_units(incident, link)
            precheck_run = None
            if controller_successor(plan):
                precheck_run = controller_precheck(base, plan, request, turn, deadline)
            else:
                if exceptional(plan) and PRECHECK in plan['scripts'] and not os.path.lexists(base / 'precheck-start'):
                    write_new(base / 'precheck-start', b'')
                ready(base, plan, deadline)
            need(time.time() < deadline, 'request_expired')
            check_program_unchanged(plan)
            need(request_matches(plan, request, digest(binding(plan))), 'plan_changed')
            need(c.read_owner_decision(request, responder(), time.time()) == 'approved', 'not_approved')
            need(not (base / 'attempt.json').exists(), 'plan_consumed')
            untouched(plan)
            if 'recovery' in plan:
                _, original = recovery_incident(base, plan)
                check_recovery_images(original, plan)
            # An unspent approval may be older than a refusal of the same content.
            check_declines(base, plan)
            check_exception_requests(base, plan)
            check_release_children(base, plan)
            check_controller_transition(base, plan)
            if CHANNEL_DAILY is not None and plan['schema'] == 2 and plan['gate_hold']['action'] == 'engage':
                # A concurrent request may have used a slot since the phone answered.
                now = time.time()
                need(sum(now - r['issued_at'] < DAY for r in channel_requests()) + 2 <= CHANNEL_DAILY,
                     'gate_release_capacity')
            return commit_stage(base, plan, request, precheck_run=precheck_run)


def commit_stage(base, plan, request, release=None, *, precheck_run=None):
    if release:
        need(not exceptional(plan) and 'recovery' not in plan, 'release_scope')
        check_operation_reconciled(base, plan)
        check_controller_transition(base, plan)
    successor = controller_successor(plan)
    if successor:
        turn = require_administrative_turn(base, plan)
        history = checked_controller_prechecks(base, plan, request)
        need(any(start['run_id'] == precheck_run and previous == request and end['result'] == 'passed'
                 for start, end, previous in queue_precheck_history(turn['id'], history)), PRECHECK_UNPROVEN)
        check_operation_reconciled(base, plan)
        check_dossier_rounds(base, plan)
        check_controller_transition(base, plan)
    else:
        for index, item in enumerate(plan['files']):
            if item['before'] is not None and 'operation' not in plan:
                body, _ = read_regular(target(item['path']))
                need(sha(body) == item['before'][0], 'baseline_changed')
                kept = base / 'backup' / str(index)
                kept.unlink(missing_ok=True)
                write_new(kept, body)
    migration = 'nodered_migration' in plan
    derived = {}
    if migration:
        before, after = nodered_precheck(base, plan)
        unit_backup = base / 'backup' / 'nodered-unit'
        unit_backup.unlink(missing_ok=True)
        write_new(unit_backup, before['unit'])
        need(nodered_migration_proof(base, plan, backup=True) == (before, after), 'nodered_migration_baseline')
        derived = {str(path): after[role] for role, (path, _) in nodered_migration_files().items()}
    now = time.time()
    attempt = {'operation_id': request['operation_id'], 'at': now, 'program_sha256': LOADED_PROGRAM_SHA256}
    if not release:
        need(now < request['expires_at'] - 5, 'request_expired')
    if exceptional(plan) or 'recovery' in plan:
        check_program_unchanged(plan)
        need(request_matches(plan, request, digest(binding(plan)))
             and c.read_owner_decision(request, responder(), now) == 'approved', 'not_approved')
    if migration:
        need(nodered_owner_accepted(request, now), 'nodered_migration_ha_required')
    if exceptional(plan):
        attempt['owner_exception'] = exception_acceptance(plan, request)
    if release:
        attempt['release'] = release
    if successor:
        with controller_reservation_change(base, plan, turn['id']) as job:
            need('controller_attempt_sha256' not in job, 'plan_consumed')
            job['controller_attempt_sha256'] = digest(attempt)
        at = time.time()
        if at >= request['expires_at'] - 5:
            # Only this branch can prove the process stopped before writing the attempt.
            with controller_reservation_change(base, plan, turn['id']) as job:
                need(job.get('controller_attempt_sha256') == digest(attempt)
                     and 'controller_attempt_expiry' not in job, PRECHECK_UNPROVEN)
                job['controller_attempt_expiry'] = {'attempt': attempt, 'precheck_run': precheck_run, 'at': at}
            raise ValueError('request_expired')
    # This record spends the approval, whatever happens next.
    record_operation(base, 'attempt', attempt)
    if plan['schema'] == 2:
        try:
            apply_gate(base, plan)
            result, why = 'applied', None
        except Exception:
            result, why = 'needs_person', 'gate_not_verified'
        record_operation(base, 'result', {'result': result, 'reason': why, 'at': time.time(),
                                          'program_sha256': LOADED_PROGRAM_SHA256})
        return result
    window = None
    try:
        if migration:
            boot = nodered_transition_socket()
        if 'operation' in plan:
            apply_sudo_mode(plan)
        else:
            for item in plan['files']:
                if migration:
                    body = derived[item['path']]
                else:
                    body = None if item['source'] is None else sealed(base, item['source'], item['after'][0])
                place(target(item['path']), body, item['after'], item['before'])
        if migration:
            nodered_swap_unit(before['unit'], after['unit'])
            window = nodered_reload_and_observe(base, 'apply', after, boot)
        else:
            if 'apply' in plan['scripts']:
                write_new(base / 'script-started', b'')
            script(base, plan, 'apply')
            script(base, plan, 'check')
        if exceptional(plan):
            need(matches_afterimage(plan), 'readback_failed')
        if 'recovery' in plan:
            incident, original = recovery_incident(base, plan)
            need(matches_afterimage(plan) and original_images_match(original), 'recovery_readback_failed')
        result, why = 'applied', None
    except Exception as error:
        why = str(error) if isinstance(error, ValueError) else type(error).__name__
        window = None
        try:
            window = restore(base, plan)
            result = 'rolled_back'
        except Exception as second:
            result, why = 'needs_person', why + '; ' + (str(second) if isinstance(second, ValueError)
                                                        else type(second).__name__)
    completion = {'result': result, 'reason': why, 'at': time.time(), 'program_sha256': LOADED_PROGRAM_SHA256}
    if migration and window is not None:
        completion['nodered_window'] = window
    record_operation(base, 'result', completion)
    if result == 'applied' and 'recovery' in plan:
        coverage = stop_recovery_units(incident, plan['recovery'])
        need(original_images_match(original), 'recovery_readback_failed')
        record_operation(incident, 'reconciliation', {'at': time.time(), 'recovery_plan_sha256': digest(plan),
                         'recovery_attempt_sha256': digest(attempt), 'corrections': coverage})
    return result


def original_images_match(plan):
    if probe_installation(plan):
        check_exception_script_targets(plan, stage='restored')
    return all(file_image(plan, item) == item['before'] for item in plan['files'])


def check_recovery_images(original, correction):
    if probe_installation(original):
        incident = STATE / digest(original)[:32]
        check_exception_script_targets(original, stage='rollback', witness=probe_timer_witness(incident, original))
    reviewed = {item['path']: item['before'] for item in correction['files']}
    for item in original['files']:
        observed = file_image(original, item)
        if item['path'] in reviewed:
            need(observed == reviewed[item['path']], 'baseline_changed')
        else:
            need(observed == item['before'], 'recovery_image_not_sealed')


def recovery_incident(base, plan):
    link = plan['recovery']
    need(not os.path.lexists(base / 'recovery-retired.json')
         and not any(expired_without_vote(r) or os.path.lexists(base / ('retired-' + r['operation_id'] + '.json'))
                     for r in requests(base)), 'recovery_request_retired')
    incident, original = load(link['plan_sha256'][:32])
    need('nodered_migration' not in original, 'nodered_migration_rollback_required')
    need(exceptional(original) and digest(original) == link['plan_sha256']
         and outcome(incident) in ('needs_person', 'uncertain')
         and not os.path.lexists(incident / 'reconciliation.json'), 'recovery_incident_changed')
    attempt = read_attempt(incident)
    need(digest(attempt) == link['attempt_sha256'] and type(attempt.get('owner_exception')) is dict,
         'recovery_incident_changed')
    marker = incident / 'recovery-required.json'
    need(not os.path.lexists(marker) or read_json(marker) == link, 'recovery_incident_changed')
    images = {item['path']: item['before'] for item in original['files']}
    need(all(item['path'] in images and item['after'] == images[item['path']] for item in plan['files'])
         and set(plan.get('script_targets', ())) <= set(original.get('script_targets', ()))
         and ('apply' not in original['scripts'] or 'check' in plan['scripts']), 'recovery_scope')
    report = sealed(base, plan['review']['source'], plan['review']['sha256'])
    need(report.strip(), 'review_missing')
    return incident, original


def incident_link(base, plan, attempt):
    return {'plan_sha256': digest(plan), 'attempt_sha256': digest(attempt)}


def related_corrections(incident, link):
    coverage = {}
    for folder in STATE.iterdir():
        if folder == incident or not valid_id(folder.name):
            continue
        started = operation_record(folder, 'recovery-start')
        if started is not None and started != link:
            continue
        if started is None and not (os.path.lexists(folder / 'attempt.json') or requests(folder)):
            continue
        plan = read_json(folder / 'plan.json')
        need(type(plan) is dict, 'state_refused')
        if plan.get('recovery') != link:
            need(started is None, 'recovery_scope')
            continue
        need(digest(plan)[:32] == folder.name, 'plan_changed')
        if os.path.lexists(folder / 'recovery-retired.json') and valid_recovery_retirement(folder):
            continue
        attempt = read_attempt(folder) if os.path.lexists(folder / 'attempt.json') else None
        coverage[folder.name] = {'plan_sha256': digest(plan), 'attempt_sha256': digest(attempt) if attempt is not None else None}
    return coverage


def recovery_execution_started(base):
    markers = ('recovery-start.json', 'precheck-start', 'script-started', 'attempt.json',
               'rollback-started', 'rollback.json', 'result.json', 'reconciliation.json')
    return (any(os.path.lexists(base / name) for name in markers)
            or any((base / 'backup').iterdir()) or any(base.glob('*.log')))


def valid_recovery_retirement(base):
    rows = requests(base)
    if recovery_execution_started(base) or read_json(base / 'recovery-retired.json') != sorted({digest(r) for r in rows}):
        return False
    for request in rows:
        op = request['operation_id']
        if not valid_id(op):
            return False
        record = read_json(base / ('retired-' + op + '.json'))
        if record['request_sha256'] != digest(request):
            return False
        decision = record['decision']
        if decision == 'expired_without_vote':
            if not expired_without_vote(request):
                return False
            continue
        vote = read_json(c.OWNER_STATE / (op + '.json'))
        if decision == 'declined' and vote['decision'] == 'declined' and record['decline_sha256'] == digest(vote):
            continue
        if (decision == 'expired_after_approval' and vote['decision'] == 'approved'
                and record['approval_sha256'] == digest(vote)):
            continue
        return False
    return True


def retire_unused_corrections(incident, plan):
    link = incident_link(incident, plan, read_attempt(incident))
    pending = []
    for ident in related_corrections(incident, link):
        folder = STATE / ident
        need(not recovery_execution_started(folder), 'recovery_requires_correction')
        pending.append((folder, requests(folder)))
    close_expired_requests([(folder, request) for folder, rows in pending for request in rows],
                           allow_declined=True)
    for folder, rows in pending:
        write_new(folder / 'recovery-retired.json', raw(sorted({digest(request) for request in rows})) + b'\n')


def stop_recovery_units(incident, link):
    coverage = related_corrections(incident, link)
    stopped(incident, include_precheck=True)
    for ident in sorted(coverage):
        stopped(STATE / ident, include_precheck=True)
    return coverage


# A release is one high-risk administrative request with ordered stages.
# The separate Node-RED owner decision and both reviews remain mandatory.
RELEASE_DIR = Path('/usr/local/lib/raspberry-admin-approval')
PROGRAM = RELEASE_DIR / 'admin_approval.py'


# The owner approves the parent plan, whose digest pins this record. The record
# pins every child manifest, notice, graph, enrolled profile and operation. No
# new program is needed per delivery, and a stage may be absent, never both.
# From the parent decision to the last stage. The flow round in between has its
# own reviews, owner decision and much shorter deadlines.
RELEASE_WINDOW = 4 * 3600
STAGES = {'package': ('pacote', 'package'), 'panels': ('painéis', 'dashboards')}


def check_release_children(base, plan):
    for ref in plan['files']:
        if ref['source'] != 'release.json' or Path(ref['path']).parent != RELEASE_DIR:
            continue
        item = c.decode(sealed(base, ref['source'], ref['after'][0]))
        need(type(item) is dict, 'release_scope')
        for stage in STAGES:
            child = item.get(stage)
            if child is not None:
                need(valid_id(child, SHA), 'release_scope')
                _, candidate = load(child[:32])
                need(digest(candidate) == child and not exceptional(candidate) and 'recovery' not in candidate,
                     'release_scope')


def release_record(parent):
    refs = [f for f in parent['files'] if f['source'] == 'release.json']
    need(len(refs) == 1 and parent['schema'] == 1 and parent['domain'] == 'access'
         and parent['risk'] == 'high', 'release_required')
    ref = refs[0]
    need(ref['before'] is None and ref['after'][1:] == [0o600, 0, 0], 'release_file')
    item = read_json(target(ref['path']))
    exact(item, ('operation', 'policy', 'profile', 'before', 'after', 'package', 'panels', 'summary', 'controller'))
    need(all(f['before'] and f['after'] == [item['controller'], 0o644, 0, 0]
             for f in parent['files'] if f['path'] == str(PROGRAM)), 'release_changed')
    stages = [k for k in STAGES if item[k] is not None]
    need(stages and valid_id(item['operation'])
         and all(valid_id(item[k], SHA) for k in item if k not in ('operation', 'summary') and (k not in STAGES or k in stages))
         and item['before'] != item['after'] and item['package'] != item['panels']
         and ref['path'] == str(RELEASE_DIR / ('release-' + item['operation'] + '.json'))
         and live(target(ref['path'])) == ref['after'] and item['summary'] == parent['summary']
         # The owner reads which exact plans follow, not only that some will.
         and all(f'{STAGES[k][i]} {item[k][:8]}' in item['summary'][lang]
                 for k in stages for i, lang in enumerate(('pt-BR', 'en')))
         and item['controller'] == sha(Path(__file__).read_bytes()), 'release_changed')
    return item


def release_consent(base, parent):
    item = release_record(parent)
    need(outcome(base) == 'applied' and not declined(base), 'release_inactive')
    attempt = read_json(base / 'attempt.json')
    matches = [r for r in requests(base) if r['operation_id'] == attempt['operation_id']]
    need(len(matches) == 1, 'release_request')
    r = matches[0]
    # The bootstrap was approved under the preceding binary. Bind its exact
    # backed-up bytes as well as the reviewed replacement, with no version drift.
    version = item['controller']
    for i, f in enumerate(parent['files']):
        need(live(target(f['path'])) == f['after'], 'release_changed')
        if f['path'] == str(PROGRAM):
            version = sha(read_regular(base / 'backup' / str(i))[0])
            need(version == f['before'][0] and f['after'][0] == item['controller'], 'release_changed')
    now = time.time()
    need(r['level'] == 'high' and r['domain'] == 'access' and r['summary'] == parent['summary']
         and r['facts'] == facts(parent) and r['issued_at'] <= attempt['at'] <= now < attempt['at'] + RELEASE_WINDOW
         and r['binding_sha256'] == digest([parent, c.owner_identities(), version])
         # The decision was consumed by the parent attempt inside its own deadline.
         and c.read_owner_decision(r, responder(), attempt['at']) == 'approved', 'release_not_approved')
    return item, r, attempt['at'] + RELEASE_WINDOW


def deployed(item, earliest):
    op = item['operation']
    receipt = c.sealed_json(c.JOURNAL / op / 'receipt.json')
    admission = c.sealed_json(c.ATTESTATIONS / op / 'admission.json')
    request = c.sealed_json(REQUESTS / (op + '.json'))
    now = time.time()
    need(not c.RootCoordinator().revoked()
         and sha(read_regular(c.POLICY)[0]) == item['policy'] == admission['root_policy_sha256']
         and receipt['operation_id'] == admission['operation_id'] == op
         and receipt['state'] == 'applied' and receipt['collection_error'] is None
         and receipt['action'] == admission['action'] == 'apply' and admission['deploy_type'] == 'nodes'
         and receipt['before_sha256'] == admission['before_sha256'] == item['before']
         and receipt['after_sha256'] == admission['after_sha256'] == item['after']
         and admission['qualification_pack_manifest_sha256'] == item['profile']
         and receipt['plan_sha256'] == admission['plan_sha256']
         and all(receipt[k] is True for k in ('loaded_configuration_verified',
                 'credentials_preservation_verified', 'context_preservation_verified'))
         and earliest <= admission['observed_at'] <= receipt['completed_at'] <= now
         and receipt['completed_at'] < admission['expires_at'],
         'release_flow_unconfirmed')
    r = request['request']
    need(request['uid'] == responder() and r['level'] == 'high' and r['operation_id'] == op
         and r['summary'] == admission['owner_summary']
         # The deployment consumed this decision inside its own deadline. The
         # stages have the parent window, and the live graph is compared below.
         and c.read_owner_decision(r, responder(), min(now, r['expires_at'] - 1)) == 'approved', 'release_flow_unapproved')
    need(digest(c.decode(read_regular(HOUSE / 'nodered/flows.json')[0])) == item['after'], 'release_flow_changed')


def finish_release(plan_id, stage):
    deadline = time.time() + 30
    with exclusive(deadline), house_lock(deadline), uninterrupted():
        base, parent = load(plan_id)
        check_program_unchanged(parent)
        item, request, until = release_consent(base, parent)
        need(stage in STAGES and item[stage] is not None and not os.path.lexists(STATE / GATE_MARKER), 'release_stage')
        children = {}
        for key in (k for k in STAGES if item[k] is not None):
            folder, plan = load(item[key][:32])
            group = HOUSE / 'homeassistant' / ('packages' if key == 'package' else 'dashboards')
            need(digest(plan) == item[key] and plan['schema'] == 1 and plan['risk'] == 'high'
                 and plan['domain'] == 'home-assistant' and plan['files'] and not requests(folder)
                 and all(group in Path(f['path']).parents and f['path'].endswith('.yaml') and f['after']
                         for f in plan['files']) and (not plan['scripts'] if key == 'panels'
                         else set(plan['scripts']) == set(SCRIPTS)), 'release_scope')
            check_declines(folder, plan)
            if key == 'package' and stage == 'panels':
                need(outcome(folder) == 'applied' and read_json(folder / 'attempt.json')['release'] == plan_id
                     and all(live(target(f['path'])) == f['after'] for f in plan['files']), 'release_package')
            else:
                need(not os.path.lexists(folder / 'attempt.json'), 'plan_consumed')
                untouched(plan)
            children[key] = folder, plan
        deployed(item, read_json(base / 'result.json')['at'])
        need(time.time() + 5 < until, 'release_expired')
        folder, plan = children[stage]
        return commit_stage(folder, plan, request, plan_id)


def reverse_order(base, plan):
    child = read_json(base / 'attempt.json').get('release') if (base / 'attempt.json').exists() else None
    if child:
        _, parent = load(child)
        item = release_record(parent)
        if digest(plan) == item['panels']:
            return
        need(digest(plan) == item['package'], 'release_scope')
        later = ['panels']
    elif any(f['source'] == 'release.json' and Path(f['path']).parent == RELEASE_DIR for f in plan['files']):
        # Even a partially completed installation may need to restore the
        # controller when no child stage has yet been attempted.
        item = c.decode(sealed(base, 'release.json', next(
            f['after'][0] for f in plan['files'] if f['source'] == 'release.json')))
        later = ['package', 'panels']
    else:
        return
    for key in (k for k in later if item[k] is not None):
        need(valid_id(item[key], SHA), 'release_scope')
        folder, subplan = load(item[key][:32])
        need(digest(subplan) == item[key] and outcome(folder) in (None, 'rolled_back'), 'rollback_dependents')


def authorizer_targets():
    return {str(PROGRAM), str(QUEUE_PROGRAM), str(QUEUE_ORDER), '/usr/local/sbin/raspberry-admin-approval'}


def supports_continuity(body):
    if body is None:
        return False
    try:
        nodes = ast.parse(body).body
    except (SyntaxError, ValueError, RecursionError):
        return False
    operations = {'load', 'status', 'receipt', 'rollback', 'recovery_incident',
                  'verified_rollback', 'inspect_notice', 'check_controller_transition',
                  'stop_recovery_units', 'read_attempt', 'read_result', 'proved_succession',
                  'valid_recovery_retirement', 'controller_successor', 'validate_correction_scope'}
    definitions = {node.name for node in nodes if isinstance(node, ast.FunctionDef)}
    return operations <= definitions and any(isinstance(node, ast.Assign) and len(node.targets) == 1
               and isinstance(node.targets[0], ast.Name) and node.targets[0].id == 'CONTINUITY_PROTOCOL'
               and isinstance(node.value, ast.Constant) and node.value.value == CONTINUITY_PROTOCOL
               for node in nodes)


def supports_nodered_migration(body):
    return preserves_reader(body, {'NODERED_MIGRATION', 'NODERED_MCP_PROOF', 'NODERED_MCP_PROOF_V1',
                                   'nodered_migration_images',
                                   'nodered_migration_proof', 'nodered_observe', 'nodered_observation_recorded',
                                   'nodered_watch_window', 'nodered_coordinator_uid', 'nodered_check_attestation',
                                   'nodered_policy_response_fields', 'nodered_checked_mcp_response',
                                   'nodered_wait_socket_proof',
                                   'nodered_attest_mcp', 'validate_nodered_migration_shape', 'recovery_incident',
                                   'recorded_outcome', 'outcome', 'receipt', 'status'})


def supports_legacy_deployment(body):
    return preserves_reader(body, {'marked_legacy_originals', 'legacy_deployment_history',
                                   'validate_legacy_deployment_round', 'LEGACY_DRAFT_REVIEW'})


def preserves_reader(body, specific):
    if not supports_continuity(body):
        return False
    names = specific | {'load', 'validate', 'validate_exception_review', 'validate_exception_scope',
                        'validate_correction_scope', 'check_exception_sources', 'read_attempt', 'read_result',
                        'validate_exception_report', 'candidate_sha256', 'same_or_narrower_scope', 'verified_rollback'}

    def definitions(image):
        found = []
        for node in ast.parse(image).body:
            if isinstance(node, ast.FunctionDef) and node.name in names or (
                    isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in names for t in node.targets)):
                found.append(ast.dump(node))
        return sorted(found)

    # Compare the reader bodies and protocol constants without executing a
    # proposed Root program. Ordinary changes outside this contract can pass.
    return definitions(body) == definitions(Path(__file__).read_bytes())


def check_legacy_deployment_dependency(folder, drafts):
    originals = []
    for ref in drafts:
        exact(ref, ('source', 'sha256'), 'controller_plan_unreadable')
        need(valid_id(ref['source'], NAME) and valid_id(ref['sha256'], SHA), 'controller_plan_unreadable')
        body = sealed(folder, ref['source'], ref['sha256'])
        need(len(body) <= 262144, 'controller_plan_unreadable')
        originals.append(decode_json(body))
    need(not legacy_deployment_history(originals), 'controller_legacy_deployment_in_use')


def validate_successor_source(body):
    need(supports_continuity(body), 'controller_incompatible')
    try:
        compile(body, str(PROGRAM), 'exec', dont_inherit=True)
        nodes = ast.parse(body).body
    except (SyntaxError, ValueError, RecursionError):
        raise ValueError('controller_incompatible') from None
    pins = [node.value for node in nodes if isinstance(node, ast.Assign)
            and any(isinstance(key, ast.Name) and key.id == 'PROTOCOL' for key in node.targets)]
    need(len(pins) == 1 and isinstance(pins[0], ast.Constant) and pins[0].value == PROTOCOL,
         'controller_incompatible')


def preserves_authorizer_dependencies(base, plan, reverting):
    launcher = '/usr/local/sbin/raspberry-admin-approval'
    for index, item in enumerate(plan['files']):
        path = target(item['path'])
        entry = item['before' if reverting else 'after']
        if entry is None or entry[2:] != [0, 0]:
            return False
        body = backup_body(base, index, entry) if reverting else sealed(base, item['source'], entry[0])
        if item['path'] == launcher:
            lines = [line.strip() for line in body.splitlines() if line.strip() and not line.lstrip().startswith(b'#')]
            if (entry[1] != 0o755 or not body.startswith(b'#!/bin/sh\n') or lines !=
                    [b'set -eu', f'exec /usr/bin/python3 -I -S -B {PROGRAM} "$@"'.encode()]):
                return False
        elif path == QUEUE_PROGRAM:
            try:
                if entry[1] != 0o644 or ast.dump(ast.parse(body)) != ast.dump(ast.parse(read_regular(path)[0])):
                    return False
            except (OSError, ValueError, SyntaxError, RecursionError):
                return False
        elif path == QUEUE_ORDER:
            # The queue refuses a new configuration pin while any job is
            # live, including this maintenance job's own reservation.
            if entry[1] != 0o600 or decode_json(body) != read_json(path):
                return False
    return True


def applied_request_consumed(base, plan, request, now):
    """Prove that this exact exceptional request was spent on a successful write."""
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError, OverflowError):
        attempt = read_attempt(base)
        operation = attempt['operation_id']
        program = attempt.get('program_sha256')
        if (request['operation_id'] != operation or 'release' in attempt or not valid_id(program, SHA)
                or not all(finite_time(request[key]) for key in ('issued_at', 'expires_at'))
                or not request['issued_at'] <= attempt['at'] < request['expires_at'] - 5
                or os.path.lexists(base / ('retired-' + operation + '.json'))):
            return False
        result = read_result(base, attempt)
        if result['result'] != 'applied' or result['at'] > now or not applied_attempt_agrees(base, attempt):
            return False
        _, sealed_plan = load(base.name)
        # The request was bound to the controller that spent it.
        expected = digest([sealed_plan, c.owner_identities(), program])
        if sealed_plan != plan or not request_matches(sealed_plan, request, expected):
            return False
        return (registered_owner_decision(base, request, attempt['at']) == 'approved'
                and ('nodered_migration' not in plan or nodered_owner_accepted(request, attempt['at'])))
    return False


def applied_attempt_agrees(base, attempt):
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError, AttributeError, sqlite3.Error):
        jobs = controller_precheck_jobs(base)
        journal_fields = {'precheck_runs', 'precheck_closure_sha256', 'controller_attempt_sha256',
                          'controller_attempt_expiry'}
        journaled = (any(journal_fields & job.keys() for job in jobs)
                     or any(PRECHECK_RECORD.fullmatch(path.name) for path in base.glob('precheck-*.json')))
        matching = False
        for job in jobs:
            if (job['state'] == 'expired' and job.get('precheck_closure_sha256') and job.get('events')
                    and job['events'][-1]['reason'] == CONTROLLER_PRECHECK_CLOSED):
                if 'controller_attempt_sha256' in job or 'controller_attempt_expiry' in job:
                    proof = job['controller_attempt_expiry']
                    need(job['controller_attempt_sha256'] == digest(proof['attempt']) != digest(attempt), PRECHECK_UNPROVEN)
                continue
            if not reservation_attempt_matches(job, attempt):
                return False
            if 'controller_attempt_sha256' in job:
                plan = read_json(base / 'plan.json')
                need(not matching and job['state'] in ('admin', 'reconcile', 'completed')
                     and not job.get('followup') and not job.get('resume_state')
                     and job['intent'] == digest(plan) and job['resources'] == plan_resources(base, plan),
                     PRECHECK_UNPROVEN)
                matching = True
        return matching or not journaled
    return False


def check_controller_transition(base, plan, *, reverting=False):
    """Run under the administrative and house locks immediately before a write."""
    paths = declared_targets(plan)
    if not overlaps_targets(paths, authorizer_targets()):
        return
    changes = [(i, f) for i, f in enumerate(plan['files']) if f['path'] == str(PROGRAM)]
    direct_tools = authorizer_targets() - {str(PROGRAM)}
    indirect = overlaps_targets(plan.get('script_targets', ()), authorizer_targets()) or overlaps_targets(
        (item['path'] for item in plan['files']), direct_tools)
    changing = bool(changes) or indirect
    if not changing:
        return
    destination = None
    compatible = False
    migration_compatible = False
    deployment_compatible = False
    if changes:
        index, item = changes[0]
        if controller_successor(plan) and not reverting:
            check_program_unchanged(plan)
            need(item['before'][0] == LOADED_PROGRAM_SHA256 and live(PROGRAM) == item['before'],
                 'controller_image_changed')
        entry = item['before' if reverting else 'after']
        if not indirect and live(PROGRAM) == entry:
            return
        if entry is not None:
            destination = entry[0]
            body = backup_body(base, index, entry) if reverting else sealed(base, item['source'], destination)
            compatible = not indirect and supports_continuity(body)
            migration_compatible = not indirect and supports_nodered_migration(body)
            deployment_compatible = not indirect and supports_legacy_deployment(body)
            if controller_successor(plan) and not reverting:
                validate_successor_source(body)
    elif not plan['scripts'] and paths <= direct_tools and preserves_authorizer_dependencies(base, plan, reverting):
        # Declarative dependency maintenance need not replace the reader.
        try:
            reader, info = read_regular(PROGRAM)
        except OSError:
            pass
        else:
            if (sha(reader) == LOADED_PROGRAM_SHA256
                    and (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (0, 0, 0o644)):
                migration_compatible = supports_nodered_migration(reader)
                deployment_compatible = supports_legacy_deployment(reader)
    now = time.time()
    unreadable = set()
    for folder in STATE.iterdir():
        if folder == base or not valid_id(folder.name):
            continue
        state = outcome(folder)
        live_requests = [r for r in requests(folder) if now < r['expires_at'] and not authenticated_decline(folder, r, now)]
        open_request = bool(live_requests)
        active = state not in (None, 'rolled_back') or open_request
        try:
            other = read_json(folder / 'plan.json')
            need(type(other) is dict, 'controller_plan_unreadable')
        except (OSError, ValueError):
            need(not active, 'controller_plan_unreadable')
            if os.path.lexists(folder / 'source' / f'nodered-{PRECHECK}.txt'):
                need(migration_compatible, 'controller_nodered_migration_in_use')
            unreadable.add(folder.name)
            continue
        if state in ('applied', 'superseded') and exceptional(other):
            if controller_successor(other):
                need(applied_attempt_agrees(folder, read_attempt(folder)), 'controller_exception_in_use')
            if compatible:
                open_request = any(not applied_request_consumed(folder, other, request, now) for request in live_requests)
        if state is None and controller_successor(other) and controller_precheck_holds_turn(folder, other, now):
            # A reader from before the journal must never inherit a live, unproved precheck.
            raise ValueError('controller_exception_in_use')
        if 'nodered_migration' in other:
            # Older programs cannot inspect this sealed plan or its receipt.
            need(migration_compatible, 'controller_nodered_migration_in_use')
            if changes:
                need(not open_request and state not in ('needs_person', 'uncertain'),
                     'controller_nodered_migration_in_use')
        attempt = operation_record(folder, 'attempt') if active else None
        if not deployment_compatible and exceptional(other) and other.get('domain') == 'deployment':
            review = other.get('review', {})
            rounds = review.get('rounds', []) if type(review) is dict else []
            if (type(review) is dict and 'correction' in review and type(rounds) is list and len(rounds) == 3
                    and all(type(r) is dict and r.get('draft') for r in rounds)):
                drafts = [r['draft'] for r in rounds]
                # A sealed import remains addressable after the last attempt:
                # status and receipt still have to read its original drafts.
                check_legacy_deployment_dependency(folder, drafts)
        if not active:
            continue
        if 'recovery' in other and recovery_closed(folder, other):
            continue
        if exceptional(other) or 'recovery' in other:
            if controller_successor(plan) and not reverting:
                need(not open_request and state not in ('needs_person', 'uncertain'),
                     'controller_exception_in_use')
            if not compatible:
                need(not open_request
                     and state not in ('needs_person', 'uncertain')
                     and (state not in ('applied', 'superseded')
                          or finite_time(attempt.get('at')) and now - attempt['at'] >= DAY),
                     'controller_exception_in_use')
        for ref in other['files']:
            if ref['source'] != 'release.json' or Path(ref['path']).parent != RELEASE_DIR:
                continue
            if state == 'rolled_back':
                continue
            record = decode_json(sealed(folder, ref['source'], ref['after'][0]))
            if record['controller'] == destination:
                continue
            need(state == 'applied' and finite_time(attempt.get('at')), 'controller_release_in_use')
            for key in STAGES:
                child = record[key]
                if child is None:
                    continue
                child_folder, child_plan = load(child[:32])
                need(digest(child_plan) == child, 'release_scope')
                child_state = outcome(child_folder)
                if child_state == 'rolled_back':
                    continue
                if child_state == 'applied':
                    stamp = read_json(child_folder / 'attempt.json')['at']
                    need(finite_time(stamp) and now - stamp >= DAY, 'controller_release_in_use')
                else:
                    need(child_state is None and now - attempt['at'] >= RELEASE_WINDOW,
                         'controller_release_in_use')
    if unreadable and os.path.lexists(STATE / '.deployment-queue.sqlite3'):
        for job in committed_queue_records():
            ident = job.get('plan_id')
            if ident in unreadable and job['state'] not in ('completed', 'cancelled', 'expired', 'reconciled'):
                raise ValueError('controller_plan_unreadable')
    if not compatible and os.path.lexists(QUEUE_PROGRAM) and os.path.lexists(QUEUE_ORDER):
        with deployment_queue() as queue:
            queue.refresh()
            for job in queue.active():
                ident = job.get('plan_id')
                if ident is None or ident == base.name:
                    continue
                _, manifest = load(ident)
                need(not exceptional(manifest) and 'recovery' not in manifest, 'controller_exception_in_use')


def finite_time(value):
    return type(value) in (int, float) and 0 <= value < 10**12


def recovery_closed(base, plan):
    link = plan['recovery']
    incident = STATE / link['plan_sha256'][:32]
    proof = operation_record(incident, 'reconciliation')
    return (type(proof) is dict and type(proof.get('corrections')) is dict
            and base.name in proof['corrections'] and 'nodered_migration' not in read_json(incident / 'plan.json')
            and outcome(incident) == 'rolled_back')


def check_operation_reconciled(base, plan, *, reverting=False):
    paths = {item['path'] for item in plan['files']} | set(plan.get('script_targets', ()))
    if not paths & authorizer_targets():
        return
    in_use = False
    for other in STATE.iterdir():
        if other == base or not valid_id(other.name) or not any(
                os.path.lexists(other / name) for name in ('attempt.json', 'rollback-started')):
            continue
        try:
            state = outcome(other)
            if state == 'applied' and not reverting and str(PROGRAM) not in paths:
                continue
            candidate = read_json(other / 'plan.json')
            if type(candidate) is dict:
                if 'operation' not in candidate:
                    continue
                if state == 'applied':
                    in_use = True
                    continue
                if state == 'rolled_back':
                    rollback = other / 'rollback.json'
                    proof = read_json(rollback if os.path.lexists(rollback) else other / 'result.json')
                    when = proof['at']
                    if type(when) in (int, float) and math.isfinite(when):
                        continue
        except (OSError, ValueError, TypeError, KeyError, OverflowError):
            pass  # An attempted plan without readable proof cannot be cleared.
        raise ValueError('operation_unresolved')
    if in_use and str(PROGRAM) in paths:
        index, item = next(((n, f) for n, f in enumerate(plan['files']) if f['path'] == str(PROGRAM)), (None, None))
        need(item is not None, 'operation_in_use')
        if reverting:
            try:
                body = backup_body(base, index, item['before'])
            except (OSError, ValueError):
                raise ValueError('operation_in_use') from None
        else:
            need(item['after'] is not None, 'operation_in_use')
            body = sealed(base, item['source'], item['after'][0])
        need(body is not None and PROTOCOL.encode() in body, 'operation_in_use')


def native_rollback_started(base, attempt):
    record = operation_record(base, 'nodered-rollback-start')
    if record is not None:
        exact(record, ('attempt_sha256', 'at'), 'state_refused')
        need(record['attempt_sha256'] == digest(attempt), 'state_refused')
        start = record['at']
    else:
        try:
            _, info = read_regular(base / 'rollback-started', maximum=0)
        except FileNotFoundError:
            return None
        need(info.st_uid == info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o600, 'state_refused')
        start = max(info.st_mtime_ns, info.st_ctime_ns) / 10**9
    need(finite_time(start) and attempt['at'] <= start <= time.time(), 'state_refused')
    return start


def require_native_rollback_turn(queue, job, base, plan):
    need(job is not None and job.get('plan_id') == base.name and job['resources'] == plan_resources(base, plan)
         and (job.get('followup') == 'rollback' or (job['state'] == 'reconcile' and job.get('followup') is None)),
         'nodered_rollback_reservation_required')
    queue.require_turn(job, ('reconcile', 'followup'))


def rollback(plan_id, *, reservation=None):
    deadline = time.time() + 60
    with exclusive(deadline):
        base, plan = load(plan_id)
        check_program_unchanged(plan)
        need(plan['schema'] != 2, 'separate_gate_plan_required')
        state = outcome(base)
        migration = 'nodered_migration' in plan
        need(state in ('applied', 'uncertain', 'needs_person'), 'nothing_to_roll_back')
        if state == 'applied' and controller_successor(plan):
            need(applied_attempt_agrees(base, read_attempt(base)), 'administrative_attempt_unresolved')
        need('recovery' not in plan or state != 'applied', 'new_plan_required')
        if 'recovery' in plan:
            recovery_incident(base, plan)
        if exceptional(plan):
            need(not os.path.lexists(base / 'rollback.json')
                 and (migration or not os.path.lexists(base / 'reconciliation.json')),
                 'recovery_requires_correction')
        else:
            need(not os.path.lexists(base / 'rollback.json'), 'state_refused')
        # Incomplete attempts already hold the reservation. The rollback must
        # remain available if their partial changes broke the review tooling.
        applied = recorded_outcome(base) == 'applied'
        if migration:
            with contextlib.suppress(OSError, ValueError):
                applied = applied or read_result(base, read_attempt(base))['result'] == 'applied'
        if applied:
            check_operation_reconciled(base, plan, reverting=True)
            if not migration:
                check_dossier_rounds(base, plan)
        with house_lock(deadline), uninterrupted():
            gate_check(plan)
            reverse_order(base, plan)
            check_controller_transition(base, plan, reverting=True)
            attempt = read_attempt(base) if migration else None
            started = native_rollback_started(base, attempt) if migration else None
            if applied:
                original_at = attempt['at'] if migration else read_json(base / 'attempt.json')['at']
                need((started if started is not None else time.time()) - original_at < DAY, 'new_plan_required')
                if migration and state == 'applied':
                    _, after = nodered_migration_proof(base, plan, backup=True)
                    nodered_verify_phase(after)
                    check_dossier_rounds(base, plan)
            reversible(plan)
            check_rollback_flow(plan)
            if migration:
                need(valid_id(reservation), 'nodered_rollback_reservation_required')
                with deployment_queue() as queue:
                    queue.refresh()
                    require_native_rollback_turn(queue, queue.lookup('id', reservation), base, plan)
            if exceptional(plan):
                if migration:
                    # Legacy generic records are evidence only. Stop any
                    # old correction units before the native image checks.
                    for ident in related_corrections(base, incident_link(base, plan, read_attempt(base))):
                        if recovery_execution_started(STATE / ident):
                            stopped(STATE / ident, include_precheck=True)
                else:
                    retire_unused_corrections(base, plan)
            if migration and started is None:
                now = time.time()
                need(not applied or now - attempt['at'] < DAY, 'new_plan_required')
                record_operation(base, 'nodered-rollback-start', {'attempt_sha256': digest(attempt), 'at': now})
            if not (base / 'rollback-started').exists():
                write_new(base / 'rollback-started', b'')
            window = restore(base, plan)
            completion = {'at': time.time()}
            if migration and window is not None:
                completion['nodered_window'] = window
            record_operation(base, 'rollback', completion)
    return 'rolled_back'


def read_attempt(base):
    value = read_json(base / 'attempt.json')
    fields = {'operation_id', 'at'}
    optional = {'program_sha256', 'release', 'owner_exception'}
    need(type(value) is dict and fields <= value.keys() <= fields | optional
         and finite_time(value['at']) and valid_id(value['operation_id'])
         and ('release' not in value or valid_id(value['release']))
         and ('program_sha256' not in value or valid_id(value['program_sha256'], SHA)), 'state_refused')
    plan = read_json(base / 'plan.json')
    need(exceptional(plan) == ('owner_exception' in value), 'state_refused')
    if exceptional(plan):
        request = read_json(base / 'requests' / (value['operation_id'] + '.json'))
        need(digest(plan)[:32] == base.name and request['operation_id'] == value['operation_id']
             and request['issued_at'] <= value['at'] < request['expires_at']
             and value['owner_exception'] == exception_acceptance(plan, request), 'state_refused')
    if 'release' in value:
        parent = read_json(STATE / value['release'] / 'attempt.json')
        need(parent['operation_id'] == value['operation_id'] and finite_time(parent['at'])
             and parent['at'] <= value['at'], 'state_refused')
    return value


def read_result(base, attempt):
    value = read_json(base / 'result.json')
    fields = {'result', 'reason', 'at'}
    need(type(value) is dict and fields <= value.keys() <= fields | {'program_sha256', 'nodered_window'}
         and ('program_sha256' in value) == ('program_sha256' in attempt)
         and value.get('program_sha256') == attempt.get('program_sha256')
         and finite_time(value['at']) and value['at'] >= attempt['at'], 'state_refused')
    state, reason = value['result'], value['reason']
    need((state == 'applied' and reason is None) or
         (state in ('rolled_back', 'needs_person') and type(reason) is str and reason.strip()), 'state_refused')
    return value


def nodered_observation_recorded(base, plan, attempt, phase, at, closing_window=None):
    policy = next(item for item in plan['files'] if item['path'] == str(ADMIN / 'policy.json'))
    pin = policy['after' if phase == 'apply' else 'before'][0]
    engine = decode_json(sealed(base, policy['source'], policy['after'][0]))['engine']
    fields = ('phase', 'attempt_sha256', 'policy_sha256', 'engine_policy_sha256', 'policy_response', 'proof',
              'issued_at', 'expires_at', 'accepted_before')
    for path in base.glob(f'nodered-observe-{phase}-*-complete.json'):
        if not re.fullmatch(rf'nodered-observe-{phase}-[0-9a-f]{{16}}-complete\.json', path.name):
            continue
        name = path.name.removesuffix('-complete.json')
        if closing_window is not None and name != closing_window:
            continue
        value = read_json(path)
        if value.get('proof') not in (NODERED_MCP_PROOF_V1, NODERED_MCP_PROOF):
            continue
        marker = {key: value[key] for key in fields}
        if 'program_sha256' in value:
            if (closing_window is None or not valid_id(value['program_sha256'], SHA)
                    or (phase == 'apply' and value['program_sha256'] != attempt['program_sha256'])):
                continue
            marker['program_sha256'] = value['program_sha256']
        window = read_json(base / (name + '.json'))
        socket_proof = read_json(base / (name + '-socket.json'))
        attestation = read_json(base / (name + '-mcp.json'))
        if (marker == window and marker['phase'] == phase and marker['attempt_sha256'] == digest(attempt)
                and marker['policy_sha256'] == pin and marker['engine_policy_sha256'] == digest(engine)
                and marker['policy_response'] == nodered_policy_response_fields(engine)
                and value == {**window, **socket_proof, 'mcp_sha256': digest(attestation)}
                and all(finite_time(t) for t in
                    (marker['issued_at'], marker['expires_at'], value['observed_at'], at))
                and attempt['at'] <= marker['issued_at'] <= value['observed_at'] <= min(at, marker['expires_at'])
                and type(marker['accepted_before']) is int and marker['accepted_before'] >= 0
                and value['accepted_after'] == marker['accepted_before'] + 1
                and type(value['socket_started']) is int and value['socket_started'] > 0
                and valid_id(value['invocation_id']) and NODERED_INSTANCE.fullmatch(value['unit'])
                and type(value['pid']) is int and value['pid'] > 0 and attestation['at'] <= at):
            nodered_check_attestation(attestation, window, socket_proof, base.name, name)
            return {**value, 'window': name, 'response_sha256': attestation['response_sha256'],
                    'coordinator_uid': attestation['uid'], 'attested_at': attestation['at']}
    return None


def recorded_outcome(base):
    try:
        rollback_file = base / 'rollback.json'
        reconciliation = base / 'reconciliation.json'
        if not os.path.lexists(base / 'attempt.json'):
            markers = (rollback_file, reconciliation, base / 'rollback-started', base / 'nodered-rollback-start.json',
                       base / 'result.json')
            return 'uncertain' if any(os.path.lexists(path) for path in markers) else None
        attempt = read_attempt(base)
        plan = read_json(base / 'plan.json') if 'owner_exception' in attempt else {}
        migration = 'nodered_migration' in plan
        if os.path.lexists(reconciliation) and not migration:
            return 'rolled_back' if verified_rollback(base, attempt, reconciliation) else 'uncertain'
        if os.path.lexists(rollback_file):
            if migration:
                closure = read_json(rollback_file)
                need(nodered_observation_recorded(base, plan, attempt, 'rollback', closure['at'], closure.get('nodered_window')),
                     'nodered_observation_missing')
            return 'rolled_back' if verified_rollback(base, attempt, rollback_file) else 'uncertain'
        if os.path.lexists(base / 'rollback-started') or (migration and (
                os.path.lexists(reconciliation) or os.path.lexists(base / 'nodered-rollback-start.json'))):
            return 'uncertain'
        result = read_result(base, attempt)
        if 'nodered_migration' in plan and result['result'] in ('applied', 'rolled_back'):
            phase = 'apply' if result['result'] == 'applied' else 'rollback'
            need(nodered_observation_recorded(base, plan, attempt, phase, result['at'], result.get('nodered_window')),
                 'nodered_observation_missing')
        return result['result']
    except (OSError, ValueError, KeyError, TypeError, OverflowError):
        return 'uncertain'


def outcome(base):
    state = recorded_outcome(base)
    if state in ('applied', 'rolled_back'):
        try:
            plan = read_json(base / 'plan.json')
            if exceptional(plan):
                if state == 'applied':
                    if os.path.lexists(base / 'recovery-required.json'):
                        return 'needs_person'
                    if not matches_afterimage(plan):
                        if 'nodered_migration' in plan:
                            return 'needs_person'
                        return 'superseded' if proved_succession(base, plan) else 'needs_person'
                if (state == 'rolled_back' and 'nodered_migration' not in plan and not os.path.lexists(base / 'reconciliation.json')
                        and related_corrections(base, incident_link(base, plan, read_attempt(base)))):
                    return 'uncertain'
        except (OSError, ValueError, KeyError, TypeError, OverflowError):
            return 'uncertain'
    return state


def committed_queue_records():
    """Read committed evidence only. A queue refresh may itself be a caller."""
    path = STATE / '.deployment-queue.sqlite3'
    info = os.lstat(path)
    need(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
         and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1, 'queue_store_unprotected')
    with contextlib.closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=0)) as database:
        rows = []
        for state, record in database.execute('SELECT state, record FROM queue'):
            row = decode_json(record)
            need(type(row) is dict and row.get('state') == state, 'queue_receipt_invalid')
            rows.append(row)
    return rows


def queue_completion_records():
    rows = committed_queue_records()
    open_plans = {row.get('plan_id') for row in rows if row['state'] not in ('completed', 'cancelled', 'expired', 'reconciled')}
    return {row['plan_id']: row for row in rows
            if row['state'] == 'completed' and row.get('plan_id') and row['plan_id'] not in open_plans
            and row.get('events') and row['events'][-1]['reason'] == 'administrative_effect_confirmed'
            and row['events'][-1].get('effect') == 'confirmed' and finite_time(row['events'][-1]['at'])}


def reservation_attempt_matches(job, attempt):
    if 'controller_attempt_expiry' in job:
        return False
    if 'controller_attempt_sha256' in job or 'precheck_runs' in job:
        return job.get('controller_attempt_sha256') == digest(attempt)
    return True


def confirmed_image(job, plan, attempt, result, paths):
    return (job and job['intent'] == digest(plan) and result['at'] <= job['events'][-1]['at']
            and reservation_attempt_matches(job, attempt)
            and all('target:' + sha(path.encode()) in job['resources'] for path in paths))


def proved_succession(base, plan):
    """Attribute drift only to a proved chain of already-closed approved writes."""
    try:
        changes = {item['path']: (item['after'], file_image(plan, item)) for item in plan['files']}
        changes = {path: pair for path, pair in changes.items() if pair[0] != pair[1]}
        if not changes:
            return None
        jobs = queue_completion_records()
        original_attempt = read_attempt(base)
        original = read_result(base, original_attempt)
        origin = jobs.get(base.name)
        if not confirmed_image(origin, plan, original_attempt, original, changes):
            return None
        cutoff = origin['events'][-1]['at']
        successors = []
        for folder in STATE.iterdir():
            if folder == base or not valid_id(folder.name) or not os.path.lexists(folder / 'attempt.json'):
                continue
            stamp = None
            with contextlib.suppress(OSError, ValueError, KeyError, TypeError):
                stamp = read_json(folder / 'attempt.json')['at']
            if finite_time(stamp) and stamp < cutoff:
                continue
            candidate = read_json(folder / 'plan.json')
            if not overlaps_targets(declared_targets(candidate), changes):
                continue
            state = recorded_outcome(folder)
            if state == 'rolled_back':
                need(outcome(folder) == 'rolled_back', 'succession_unconfirmed')
                continue
            attempt = read_attempt(folder)
            result = read_result(folder, attempt)
            files = {item['path']: item for item in candidate['files'] if item['path'] in changes}
            touched = {path for path in changes if overlaps_targets(declared_targets(candidate), (path,))}
            closed = jobs.get(folder.name)
            need(state == 'applied' and files.keys() == touched and attempt['at'] >= cutoff
                 and not os.path.lexists(folder / 'recovery-required.json')
                 and 'release' not in attempt and not {'recovery', 'operation'} & candidate.keys()
                 and digest(candidate)[:32] == folder.name
                 and confirmed_image(closed, candidate, attempt, result, files), 'succession_unconfirmed')
            request = read_json(folder / 'requests' / (attempt['operation_id'] + '.json'))
            need(request['operation_id'] == attempt['operation_id']
                 and request_matches(candidate, request, digest([candidate, c.owner_identities(), attempt['program_sha256']]))
                 and registered_owner_decision(folder, request, attempt['at']) == 'approved', 'succession_unconfirmed')
            successors.append((attempt['at'], closed['events'][-1]['at'], folder.name, files))
        chains = {path: [] for path in changes}
        for path, (image, live_image) in changes.items():
            latest = cutoff
            for started, finished, ident, files in sorted(successors, key=lambda row: row[:3]):
                if path not in files:
                    continue
                item = files[path]
                need(latest <= started and item['before'] == image, 'succession_unconfirmed')
                image, latest = item['after'], finished
                chains[path].append(ident)
            need(chains[path] and image == live_image, 'succession_unconfirmed')
        return chains
    except (OSError, ValueError, KeyError, TypeError, AttributeError, sqlite3.Error):
        return None


def verified_rollback(base, attempt, path):
    proof = read_json(path)
    when = proof['at']
    if not (finite_time(when) and finite_time(attempt.get('at')) and attempt['at'] <= when):
        return False
    if path.name == 'rollback.json' and os.path.lexists(base / 'result.json'):
        need(read_result(base, attempt)['at'] <= when, 'state_refused')
    if path.name == 'rollback.json' and (set(proof) == {'at'} or (
            set(proof) == {'at', 'nodered_window'} and 'nodered_migration' in read_json(base / 'plan.json'))):
        marker, info = read_regular(base / 'rollback-started', maximum=0)
        need(not marker and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600, 'state_refused')
        return True
    fields = ('at', 'recovery_plan_sha256', 'recovery_attempt_sha256')
    reconciliation = path.name == 'reconciliation.json'
    exact(proof, fields + (('corrections',) if reconciliation else ()), 'state_refused')
    pin = proof['recovery_plan_sha256']
    need(valid_id(pin, SHA) and valid_id(proof['recovery_attempt_sha256'], SHA), 'state_refused')
    correction = STATE / pin[:32]
    plan = read_json(correction / 'plan.json')
    reviewed_attempt = read_attempt(correction)
    result = read_result(correction, reviewed_attempt)
    link = {'plan_sha256': digest(read_json(base / 'plan.json')), 'attempt_sha256': digest(attempt)}
    if reconciliation:
        coverage = related_corrections(base, link)
        need(proof['corrections'] == coverage and correction.name in coverage, 'state_refused')
    return (digest(plan) == pin and plan.get('recovery') == link and attempt['at'] <= reviewed_attempt['at']
            and digest(reviewed_attempt) == proof['recovery_attempt_sha256']
            and result['result'] == 'applied' and result['at'] <= when)


def status(plan_id):
    base, plan = load(plan_id)
    state = outcome(base)
    if state == 'uncertain':
        try:
            with exclusive(0):
                state = outcome(base)
        except ValueError:
            return 'applying'
    if state:
        if state == 'applied' and ('operation' in plan or exceptional(plan)) and not matches_afterimage(plan):
            return 'needs_person'
        return state
    if declined(base):
        return 'declined'
    now = time.time()
    for request in sorted(requests(base), key=lambda r: r['issued_at'], reverse=True):
        if now < request['expires_at']:
            if not request_matches(plan, request, digest(binding(plan))):
                return f"waiting_owner:stale_until_{math.ceil(request['expires_at'])}"
            if not os.path.lexists(REQUESTS / (request['operation_id'] + '.json')):
                return f"waiting_owner:registration_pending_until_{int(request['expires_at'] + 0.999)}"
            return 'waiting_owner:' + c.read_owner_decision(request, responder(), now)
    return 'prepared'


def controller_needs_reconciliation(base, plan, state):
    if not controller_successor(plan):
        return False
    if state is None:
        return controller_precheck_needs_reconciliation(base, plan, time.time())
    if state in ('applied', 'superseded'):
        with contextlib.suppress(OSError, ValueError, KeyError, TypeError, OverflowError):
            return not applied_attempt_agrees(base, read_attempt(base))
        return True
    return False


def administrative_status(plan_id):
    # Keep status as the reader shared with earlier versions.
    base, plan = load(plan_id)
    state = outcome(base)
    if controller_needs_reconciliation(base, plan, state):
        return 'reconcile'
    if state == 'uncertain':
        try:
            with exclusive(0):
                state = outcome(base)
        except ValueError:
            return 'applying'
    if state:
        if state == 'applied' and ('operation' in plan or exceptional(plan)) and not matches_afterimage(plan):
            return 'needs_person'
        return state
    if declined(base):
        return 'declined'
    now = time.time()
    for request in sorted(requests(base), key=lambda r: r['issued_at'], reverse=True):
        if now < request['expires_at']:
            if not request_matches(plan, request, digest(binding(plan))):
                return f"waiting_owner:stale_until_{math.ceil(request['expires_at'])}"
            if not os.path.lexists(REQUESTS / (request['operation_id'] + '.json')):
                return f"waiting_owner:registration_pending_until_{int(request['expires_at'] + 0.999)}"
            return 'waiting_owner:' + authenticated_owner_decision(base, request, now)
    return 'prepared'


def exception_acceptance(plan, request):
    review = plan['review']
    return {'decision': 'approved', 'kind': 'owner_exception_v1', 'review_verdict': review['verdict'],
            'delivery_id': review['delivery_id'], 'review_sha256': digest(review),
            'candidate_sha256': review.get('correction', review['rounds'][-1])['candidate_sha256'],
            'request_sha256': digest(request)}


def receipt(plan_id):
    base, plan = load(plan_id)
    now = time.time()
    state = outcome(base)
    attempt = result = proof = None
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError, OverflowError):
        attempt = read_attempt(base)
        result = read_result(base, attempt)
    if state == 'rolled_back':
        if 'nodered_migration' in plan:
            proof = operation_record(base, 'rollback')
        else:
            proof = operation_record(base, 'reconciliation') or operation_record(base, 'rollback')
    issued = []
    accepted = None
    for request in sorted(requests(base), key=lambda r: (r['issued_at'], r['operation_id'])):
        decision = None
        with contextlib.suppress(OSError, ValueError, KeyError, TypeError):
            moment = min(now, math.nextafter(request['expires_at'], -math.inf))
            if attempt and attempt.get('operation_id') == request['operation_id']:
                moment = attempt['at']
            decision = ('expired_without_vote' if expired_without_vote(request)
                        else c.read_owner_decision(request, responder(), moment))
        if exceptional(plan) and attempt and attempt.get('operation_id') == request['operation_id']:
            filed = attempt.get('owner_exception')
            at = attempt.get('at')
            if (filed == exception_acceptance(plan, request) and valid_id(attempt.get('program_sha256'), SHA)
                    and type(at) in (int, float) and request['issued_at'] <= at < request['expires_at'] - 5):
                accepted = filed
        issued.append({'id': request['operation_id'], 'issued_at': request['issued_at'],
                       'expires_at': request['expires_at'], 'decision': decision})
    answer = {'plan': plan_id, 'plan_sha256': digest(plan), 'domain': plan['domain'], 'risk': level(plan),
              'operation': plan.get('operation', {}).get('name'), 'program_sha256': (attempt or {}).get('program_sha256'),
              'requests': issued, 'attempt': None if attempt is None else {
                  k: attempt.get(k) for k in ('operation_id', 'at', 'release', 'program_sha256')},
              'result': state, 'reason': (result or {}).get('reason'), 'result_at': (result or {}).get('at'),
              'rollback': proof, 'rollback_started': (base / 'rollback-started').exists(),
              'afterimage': (state == 'applied' and matches_afterimage(plan)
                             if plan['files'] else None)}
    if exceptional(plan):
        answer.update(review=plan['review'], owner_exception=accepted, owner_override=accepted is not None,
                      attempt_sha256=digest(attempt) if attempt else None)
        if state == 'superseded':
            answer['successors'] = proved_succession(base, plan)
    if 'nodered_migration' in plan:
        answer['operation'] = plan['nodered_migration']['kind']
        answer['phase_proofs'] = {}
        if attempt is not None:
            closures = {}
            if result and result['result'] in ('applied', 'rolled_back'):
                closures['apply' if result['result'] == 'applied' else 'rollback'] = result
            if proof:
                closures['rollback'] = proof
            for phase, closure in closures.items():
                with contextlib.suppress(OSError, ValueError, KeyError, TypeError, OverflowError):
                    evidence = nodered_observation_recorded(base, plan, attempt, phase, closure['at'],
                                                          closure.get('nodered_window'))
                    if evidence is not None:
                        answer['phase_proofs'][phase] = evidence
    if 'recovery' in plan and recovery_closed(base, plan):
        incident = STATE / plan['recovery']['plan_sha256'][:32]
        answer['reconciled_by'] = read_json(incident / 'reconciliation.json')['recovery_plan_sha256']
    return raw(answer).decode()


def administrative_receipt(plan_id):
    body = receipt(plan_id)
    base, plan = load(plan_id)
    answer = json.loads(body)
    if controller_needs_reconciliation(base, plan, answer['result']):
        answer['result'] = 'reconcile'
        return raw(answer).decode()
    return body


def inspect_request(plan_id, notice_sha256):
    base, plan = load(plan_id)
    current_exception(base, plan)
    need(exceptional(plan) and valid_id(notice_sha256, SHA) and notice_sha256 == notice_reference(plan),
         'notice_mismatch')
    matches = [r for r in requests(base) if time.time() < r['expires_at']
               and request_matches(plan, r, digest(binding(plan)))
               and os.path.lexists(REQUESTS / (r['operation_id'] + '.json'))
               and read_json(REQUESTS / (r['operation_id'] + '.json')) == {'uid': responder(), 'request': r}]
    need(len(matches) == 1 and not os.path.lexists(base / 'attempt.json'), 'notice_inactive')
    return base, plan, matches[0]


def authenticate_inspection(plan_id, notice_sha256, request):
    need(sys.stdin.isatty() and sys.stdout.isatty(), 'owner_terminal_required')
    key = TERMINAL_PUBLIC_KEY
    mode = stat.S_IMODE(key.lstat().st_mode)
    need(mode in (0o600, 0o644), 'owner_terminal_key_invalid')
    line = c.checked_read(key, mode, maximum=1024).strip()
    need(re.fullmatch(rb'ssh-ed25519 [a-zA-Z0-9+/=]{60,100}( [^\r\n]+)?', line),
         'owner_terminal_key_invalid')
    allowed = b'owner ' + b' '.join(line.split()[:2]) + b'\n'
    need(hmac.compare_digest(sha(allowed), c.owner_identities()['terminal']), 'owner_terminal_key_invalid')
    payload = raw(['admin-inspect-v1', plan_id, notice_sha256, digest(request), secrets.token_hex(32)])
    challenge = base64.b64encode(payload).decode()
    response = input(f'Consulta somente leitura. Desafio para assinatura admin-inspect-v1\n{challenge}\n'
                     'Cole a assinatura em base64 ou pressione Enter para cancelar. ').strip()
    need(0 < len(response) <= 4096, 'owner_inspection_unconfirmed')
    with tempfile.TemporaryDirectory() as directory:
        signers, signature = (Path(directory) / name for name in ('allowed', 'signature'))
        signers.write_bytes(allowed)
        signature.write_bytes(base64.b64decode(response, validate=True))
        result = subprocess.run(['/usr/bin/ssh-keygen', '-Y', 'verify', '-f', str(signers), '-I', 'owner',
                                 '-n', 'admin-inspect-v1', '-s', str(signature)], input=payload,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
        need(result.returncode == 0, 'owner_inspection_unconfirmed')


def inspect_notice(plan_id, notice_sha256):
    _, _, request = inspect_request(plan_id, notice_sha256)
    authenticate_inspection(plan_id, notice_sha256, request)
    with exclusive(time.time() + 10):
        base, plan, current = inspect_request(plan_id, notice_sha256)
        need(current == request, 'notice_inactive')
        reports = [sealed(base, item['source'], item['sha256']).decode('utf-8')
                   for item in plan['review']['rounds']]
        result = {'plan': plan, 'notice_sha256': notice_sha256, 'request': request, 'reports': reports}
        if 'correction' in plan['review']:
            ref = plan['review']['rounds'][-1]['draft']
            result['last_reviewed_draft'] = decode_json(sealed(base, ref['source'], ref['sha256']))
        return json.dumps(result, ensure_ascii=True, indent=2)


QUEUE_PROGRAM = Path('/usr/local/lib/raspberry-admin-approval/deployment_queue.py')
QUEUE_ORDER = Path('/usr/local/lib/raspberry-admin-approval/deployment-queue-order.json')


def review_record(path, maximum=262144):
    return c.decode(c.checked_read(path, maximum=maximum))


def optional_record(path, maximum=262144):
    if not os.path.lexists(path):
        return None
    return review_record(path, maximum)


def controller_precheck_holds_turn(base, plan, now):
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError, OverflowError, AttributeError, sqlite3.Error):
        jobs = controller_precheck_jobs(base)
        history = verified_controller_prechecks(base, plan, now, jobs, check_baseline=False)
        approved = controller_approved_requests(base, now)
        if any(job['state'] in ('admin', 'reconcile') for job in jobs):
            return bool(history or approved or any(job['state'] == 'reconcile' for job in jobs))
        return bool(approved - {request['operation_id'] for _, _, request in history})
    return True


def controller_precheck_needs_reconciliation(base, plan, now):
    try:
        jobs = controller_precheck_jobs(base)
        active = any(job['state'] in ('admin', 'reconcile') and not job.get('followup') for job in jobs)
        history = verified_controller_prechecks(base, plan, now, jobs, check_baseline=active)
        proven = {request['operation_id'] for _, _, request in history}
        unusable = {r['operation_id'] for r in requests(base) if now >= r['expires_at'] - 5}
        approved = controller_approved_requests(base, now)
        return (any(job['state'] == 'reconcile' and not job.get('followup') for job in jobs)
                or bool((approved & unusable) - proven))
    except (OSError, ValueError, KeyError, TypeError, OverflowError, AttributeError, sqlite3.Error):
        return True


def observe_controller_precheck(job, base, plan, now):
    try:
        need(job['state'] in ('admin', 'reconcile') and not job.get('resume_state')
             and job['intent'] == digest(plan) and job['resources'] == plan_resources(base, plan), PRECHECK_UNPROVEN)
        jobs = controller_precheck_jobs(base)
        need(any(row['id'] == job['id'] for row in jobs), PRECHECK_UNPROVEN)
        history = verified_controller_prechecks(base, plan, now, jobs)
        issued = requests(base)
        expired = {r['operation_id'] for r in issued if now >= r['expires_at']}
        unusable = {r['operation_id'] for r in issued if now >= r['expires_at'] - 5}
        approved = controller_approved_requests(base, now)
        proven = {request['operation_id'] for _, _, request in history}
        need((approved & unusable) <= proven, PRECHECK_UNPROVEN)
        runs = queue_precheck_history(job['id'], history)
        if job['state'] == 'admin' and not runs and approved <= proven:
            reserved_at = next((event['at'] for event in reversed(job['events'])
                                if event['state'] == 'admin'
                                and event['reason'] == 'administrative_attempt_reserved'), None)
            if (finite_time(reserved_at)
                    and all(end['at'] <= reserved_at for _, end, _ in history)
                    and all(row['state'] == 'expired' for row in jobs if 'precheck_runs' in row)):
                refused = [r for r in issued if reserved_at <= r['issued_at'] <= now
                           and authenticated_decline(base, r, now)]
                if refused:
                    expected = digest([plan, c.owner_identities(), plan['files'][0]['before'][0]])
                    need(all(request_matches(plan, r, expected) for r in refused), PRECHECK_UNPROVEN)
                    if history:
                        precheck_units_absent(base)
                    return 'cancelled', 'administrative_declined_without_effect'
        if now < job['expires'] or len(expired) != len(issued):
            if 'controller_attempt_expiry' in job:
                return 'reconcile', 'administrative_attempt_unresolved'
            return None
        if history:
            precheck_units_absent(base)
        if runs:
            job['precheck_closure_sha256'] = precheck_closure_digest(job, runs)
            return 'expired', CONTROLLER_PRECHECK_CLOSED
        need((job['state'] != 'reconcile' or history)
             and all(end['at'] <= job['created'] for _, end, _ in history),
             PRECHECK_UNPROVEN)
        return 'expired', 'administrative_window_expired_without_effect'
    except (OSError, ValueError, KeyError, TypeError, OverflowError, AttributeError, sqlite3.Error,
            subprocess.TimeoutExpired):
        return 'reconcile', PRECHECK_UNPROVEN


def observe_administrative_queue(job, now):
    base, plan = load(job['plan_id'])
    if 'controller_attempt_expiry' in job:
        return observe_controller_precheck(job, base, plan, now)
    if 'controller_attempt_sha256' in job or ('precheck_runs' in job and os.path.lexists(base / 'attempt.json')):
        try:
            need(reservation_attempt_matches(job, read_attempt(base)), 'administrative_attempt_unresolved')
        except (OSError, ValueError, KeyError, TypeError, OverflowError):
            return 'reconcile', 'administrative_attempt_unresolved'
    state = outcome(base)
    if job.get('followup') == 'rollback':
        if state == 'rolled_back':
            return 'reconciled', 'administrative_rollback_confirmed'
        if os.path.lexists(base / 'rollback-started') or state in ('uncertain', 'needs_person'):
            return 'reconcile', 'administrative_rollback_unresolved'
        if now >= job['expires']:
            return 'expired', 'rollback_expired_without_attempt'
        return None
    if state == 'applied':
        if controller_successor(plan) and not applied_attempt_agrees(base, read_attempt(base)):
            return 'reconcile', 'administrative_attempt_unresolved'
        matches = (matches_afterimage(plan) if 'operation' in plan or exceptional(plan) else
                   all(live(target(item['path'])) == item['after'] for item in plan['files']))
        if matches:
            return job.get('resume_state') or 'completed', 'administrative_effect_confirmed'
        return 'reconcile', 'administrative_afterimage_changed'
    if state == 'rolled_back':
        return job.get('resume_state') or 'reconciled', 'administrative_rollback_confirmed'
    if state in ('uncertain', 'needs_person'):
        return 'reconcile', 'administrative_attempt_unresolved'
    if controller_successor(plan):
        return observe_controller_precheck(job, base, plan, now)
    if declined(base):
        return job.get('resume_state') or 'cancelled', 'administrative_declined_without_effect'
    if now >= job['expires'] and all(now >= r['expires_at'] for r in requests(base)):
        return job.get('resume_state') or 'expired', 'administrative_window_expired_without_effect'
    return None


def observe_nodered_queue(job, now, issuer_locked=False):
    store = Path('/var/lib/raspberry-nodered-review-pc')
    if job['state'] == 'selecting' or (job['state'] == 'reconcile' and job.get('recovery') == 'selection'):
        if now < job['expires']:
            return None
        selected = review_record(store / 'selected.json')['profile']
        if selected == job['previous_profile']:
            return 'expired', 'selection_never_changed'
        if selected == job['profile']:
            scope = {'__file__': str(NODERED_DOSSIER), '__name__': 'protected_dossier'}
            source = c.checked_read(NODERED_DOSSIER, 0o755)
            exec(compile(source, str(NODERED_DOSSIER), 'exec'), scope)
            manifest, _ = scope['receiver']().profile(selected)
            need({'thread': manifest['author_thread'], 'turn': manifest['author_turn']} == job['author'],
                 'queue_selection_author_changed')
            return 'reconciled', 'selection_verified_without_starting_round'
        return 'reconcile', 'verify_existing_selection'
    challenge = job['challenge']
    bound = optional_record(store / ('inspected-' + challenge))
    if bound is None:
        if optional_record(store / ('used-' + challenge)) is not None:
            return 'reconcile', 'review_operation_unconfirmed'
        if now >= job['ready_until']:
            if now < job['hard_stop'] and job.get('round_retries', 0) < 2:
                return 'selected', 'unbound_round_retired_without_effect'
            return 'expired', 'unbound_round_expired_without_effect'
        return None
    op = bound['operation']
    need(valid_id(op) and bound['challenge'] == challenge and bound['key'] == job['profile'],
         'queue_round_binding_unconfirmed')
    from engine import Journal
    journal = Journal(c.JOURNAL)
    plan = journal.read(op, 'plan.json')
    need(plan and plan['operation_id'] == op and digest(plan) == bound['planHash'], 'queue_round_plan_unconfirmed')
    intent, receipt = journal.read(op, 'intent.json'), journal.read(op, 'receipt.json')
    closed = optional_record(store / ('invalidated-' + challenge))
    if closed:
        need(intent is None and receipt is None and closed.get('operation') == op
             and closed.get('challenge') == challenge and closed.get('bound') == job['profile']
             and closed.get('planHash') == bound['planHash'] and closed.get('admission') is False
             and closed.get('intent') is False and closed.get('receiver') == 'unreserved'
             and closed.get('state') in ('expired_without_admission', 'closed_without_admission')
             and not os.path.lexists(c.STATE / 'attestations' / op)
             and not os.path.lexists(store / ('used-' + challenge)), 'nodered_closure_unconfirmed')
        return 'reconciled', 'nodered_round_closed_without_admission'
    if receipt and receipt.get('state') == 'applied':
        verified = receipt.get('operation_id') == op and receipt.get('plan_sha256') == bound['planHash']
        verified = verified and receipt.get('after_sha256') == plan['after_sha256']
        if verified and all(receipt.get(k) is True for k in ('loaded_configuration_verified',
                         'credentials_preservation_verified', 'context_preservation_verified')):
            return 'completed', 'nodered_effect_confirmed'
        return 'reconcile', 'nodered_receipt_unconfirmed'
    if receipt and receipt.get('state') == 'rejected_without_effect':
        if receipt.get('operation_id') == op and receipt.get('plan_sha256') == bound['planHash']:
            return 'reconciled', 'nodered_rejected_without_effect'
        return 'reconcile', 'nodered_receipt_unconfirmed'
    if intent:
        if journal.reconciled(op, intent, receipt):
            return 'reconciled', 'nodered_attempt_reconciled'
        return 'reconcile', 'nodered_attempt_unresolved'
    if now >= plan['expires_at']:
        return 'expired', 'bound_round_expired_without_attempt'
    admission = optional_record(c.STATE / 'attestations' / op / 'admission.json')
    if admission and type(admission.get('expires_at')) in (int, float) and now >= admission['expires_at']:
        scope = {'__file__': str(NODERED_DOSSIER), '__name__': 'protected_dossier'}
        source = c.checked_read(NODERED_DOSSIER, 0o755)
        exec(compile(source, str(NODERED_DOSSIER), 'exec'), scope)
        receiver = scope['receiver']()
        lock = contextlib.nullcontext() if issuer_locked else scope['issuer_lock'](receiver)
        try:
            with lock:
                bootstrap = receiver.module(receiver.r.POLICY.parent / 'bootstrap.py', receiver.BOOTSTRAP)
                mod = bootstrap.load_verified(receiver.active())['coordination']
                scope['expired_admission'](receiver, mod.RootCoordinator(), mod, store / ('inspected-' + challenge),
                                           c.JOURNAL / op, check_bridge_pending=False)
        except (BlockingIOError, ValueError, FileNotFoundError):
            # Ambiguous evidence keeps the established reservation.
            return None
        return 'expired', 'sealed_admission_expired_without_attempt'
    return None


def observe_deployment_queue(job, now, issuer_locked=False):
    if job.get('plan_id'):
        return observe_administrative_queue(job, now)
    return observe_nodered_queue(job, now, issuer_locked=issuer_locked)


def deployment_queue(*, issuer_locked=False):
    module = types.ModuleType('sealed_deployment_queue')
    module.__file__ = str(QUEUE_PROGRAM)
    exec(compile(c.checked_read(QUEUE_PROGRAM, 0o644), str(QUEUE_PROGRAM), 'exec'), vars(module))
    order = review_record(QUEUE_ORDER)
    return module.Queue(STATE / '.deployment-queue.sqlite3', order,
                        lambda job, now: observe_deployment_queue(job, now, issuer_locked=issuer_locked))


class QueueBlocked(ValueError):
    def __init__(self, receipt):
        super().__init__('queue_waiting_for_turn')
        self.receipt = receipt


class AdministrativeQueueRefused(ValueError):
    def __init__(self, reason, receipt):
        super().__init__(reason)
        self.receipt = receipt


def safe_queue_reason(error):
    return str(error) if isinstance(error, ValueError) and re.fullmatch('[a-z_]+', str(error)) else type(error).__name__


def reserve_nodered_export(queue, profile, credentials):
    queue.refresh()
    if credentials is None:
        job = queue.legacy('nodered', profile, ['nodered'], retry_without_effect=True)
        if queue.public(job)['position'] != 1:
            raise QueueBlocked(queue.public(job))
        queue.claim(job)
        queue.require_turn(job, ('claimed', 'selected', 'round'))
        return job
    need(type(credentials) is dict and set(credentials) == {'id', 'token'}
         and valid_id(credentials['id']) and valid_id(credentials['token'], SHA), 'queue_delegation_invalid')
    job = queue.lookup('id', credentials['id'])
    need(job and job.get('ready_delegation')
         and hmac.compare_digest(job['ready_delegation'], sha(credentials['token'].encode())),
         'queue_delegation_invalid')
    if job['state'] == 'round':
        details = queue.public(job)
        details['no_round_started'] = False
        if not os.path.lexists(Path('/var/lib/raspberry-nodered-review-pc') / ('inspected-' + job['challenge'])):
            details['retry_after'] = job['ready_until']
        raise QueueBlocked(details)
    queue.require_turn(job, ('selected',))
    qualification = job['qualification']
    need(qualification['profile'] == job['profile'] == profile, 'queue_selected_author_changed')
    if job.get('last_challenge') and os.path.lexists(c.JOURNAL / qualification['operation'] / 'plan.json'):
        raise QueueBlocked({**queue.public(job), 'reason': 'queue_rebase_operation_required'})
    return job


def export_nodered_delegation(queue, manifest, profile, credentials, job=None):
    job = job or reserve_nodered_export(queue, profile, credentials)
    if credentials is None:
        if job['state'] == 'claimed':
            queue.update(job, 'selected', 'legacy_profile_verified_for_export', profile=profile,
                         author={'thread': manifest['author_thread'], 'turn': manifest['author_turn']})
        return None
    qualification = job['qualification']
    need(job['resources'] == ['nodered'] and qualification['profile'] == job['profile'] == profile
         and qualification['scope'] == manifest['scope_sha256']
         and job['author'] == {'thread': manifest['author_thread'], 'turn': manifest['author_turn']},
         'queue_selected_author_changed')
    now = time.time()
    active_proof = job.get('ready_proof') is not None and now < job['ready_proof_expires']
    nonce = job['ready_proof_nonce'] if active_proof else secrets.token_hex(32)
    proof_scope = raw(['deployment-queue-ready-v1', job['id'], nonce, qualification])
    proof = hmac.digest(bytes.fromhex(credentials['token']), proof_scope, 'sha256').hex()
    if active_proof:
        need(hmac.compare_digest(job['ready_proof'], sha(proof.encode())), 'queue_delegation_invalid')
    else:
        queue.update(job, 'selected', 'delegated_ready_proof_issued', ready_proof=sha(proof.encode()),
                     ready_proof_nonce=nonce, ready_proof_expires=min(now + 300, job['expires']))
    return {'id': job['id'], 'proof': proof, 'operation_id': qualification['operation']}


def reserve_nodered_round(queue, manifest, request, credentials):
    queue.refresh()
    profile = request['key']
    author = {'thread': manifest['author_thread'], 'turn': manifest['author_turn']}
    challenge = request['record']['challenge']
    need(valid_id(challenge, SHA), 'queue_challenge_invalid')
    if credentials is not None:
        need(type(credentials) is dict and set(credentials) == {'id', 'proof'}
             and valid_id(credentials['id']) and valid_id(credentials['proof'], SHA), 'queue_delegation_invalid')
        job = queue.lookup('id', credentials['id'])
        need(job and job.get('ready_proof')
             and hmac.compare_digest(job['ready_proof'], sha(credentials['proof'].encode())),
             'queue_delegation_invalid')
        need(job['qualification']['scope'] == manifest['scope_sha256']
             and job['qualification']['profile'] == profile, 'queue_qualification_scope_changed')
        if job['state'] != 'round':
            need(time.time() < job['ready_proof_expires'], 'queue_delegation_expired')
    else:
        bound = [row for row in queue.active()
                 if row['resources'] == ['nodered'] and row['auth'] is None
                 and row.get('profile') == profile and row.get('author') == author
                 and row['state'] in ('selected', 'round')]
        need(len(bound) <= 1, 'queue_round_binding_unconfirmed')
        job = bound[0] if bound else queue.legacy('nodered', sha(raw([profile, challenge])), ['nodered'])
    if queue.public(job)['position'] != 1:
        raise QueueBlocked(queue.public(job))
    if job['state'] == 'round':
        need(job['challenge'] == challenge and job['profile'] == profile and job['author'] == author,
             'queue_round_binding_changed')
        return job.get('qualification', {}).get('operation')
    if credentials is None and job['authority'].startswith('legacy-nodered:') and job['state'] == 'offered':
        queue.claim(job)
        queue.update(job, 'selected', 'legacy_selected_profile_verified', profile=profile, author=author)
    queue.require_turn(job, ('selected',))
    need(job['profile'] == profile and job['author'] == author, 'queue_selected_author_changed')
    deadline = (request['record']['assignedAt'] + 300_000) / 1000
    queue.update(job, 'round', 'review_challenge_reserved', challenge=challenge, ready_until=deadline)
    return job.get('qualification', {}).get('operation')


def check_nodered_round(queue, profile, challenge):
    queue.refresh()
    rounds = [job for job in queue.active() if job['state'] == 'round'
              and job['resources'] == ['nodered'] and job.get('challenge') == challenge
              and job.get('profile') == profile]
    need(len(rounds) == 1 and queue.public(rounds[0])['position'] == 1, 'queue_round_not_reserved')


def plan_resources(base, plan):
    resources = set()
    script_targets = plan.get('script_targets', ())
    controls = authorizer_targets()
    if ('operation' in plan or affects_dossier_selection(base, plan) or controls.intersection(script_targets)
            or any(NODERED_SELECTION_CONTROL.search(path) for path in script_targets)):
        resources.add('nodered')
    paths = [item['path'] for item in plan['files']] + list(script_targets)
    for path in paths:
        if path not in controls and not NODERED_SELECTION_CONTROL.search(path):
            resources.add('target:' + sha(path.encode()))
    if controller_successor(plan):
        resources.add('target:' + sha(str(PROGRAM).encode()))
    if not resources or ('apply' in plan['scripts'] and 'script_targets' not in plan):
        resources.add('admin:unspecified')
    return sorted(resources)


def queue_input():
    body = sys.stdin.buffer.read(4097)
    need(0 < len(body) <= 4096, 'queue_request_size')
    request = c.decode(body)
    need(type(request) is dict, 'queue_request_invalid')
    return request


def administrative_queue(plan_id):
    request = queue_input()
    with exclusive(time.time()):
        base, plan = load(plan_id)
        resources = plan_resources(base, plan)
        with deployment_queue() as queue:
            queue.refresh()
            if request['op'] == 'enqueue':
                request = {**request, 'intent_sha256': digest(plan)}
            if request['op'] == 'status' and set(request) == {'op', 'id'}:
                current = queue.lookup('id', request['id'])
                if current and current['authority'].startswith('legacy-followup:'):
                    need(current['auth'] is None and current.get('plan_id') == plan_id, 'queue_credentials_invalid')
                    return raw(queue.public(current)).decode()
            if request['op'] == 'rebase':
                previous = queue.authenticated(request['id'], request['key'])
                need(previous['state'] in ('waiting', 'offered', 'claimed') and 'plan_id' not in previous,
                     'queue_reconciliation_required')
            return raw(queue.command(request, 'admin', digest(plan), resources)).decode()


def reserve_administrative(plan_id, credentials, *, already_locked=False):
    with contextlib.nullcontext() if already_locked else exclusive(time.time() + 10):
        base, plan = load(plan_id)
        check_program_unchanged(plan)
        resources = plan_resources(base, plan)
        with deployment_queue() as queue:
            queue.refresh()
            if already_locked:
                states = ('admin', 'reconcile') if controller_successor(plan) else ('admin',)
                reserved = next((row for row in queue.active() if row['state'] in states and not row.get('followup')
                                 and row.get('plan_id') == plan_id and row['resources'] == resources), None)
                if reserved is not None:
                    reply = queue.public(reserved)
                    return (reserved if reserved['state'] == 'admin' and reply['position'] == 1 else None), reply
            if credentials is None:
                retryable = outcome(base) is None and not declined(base)
                job = queue.legacy('admin', digest(plan), resources, retry_without_effect=retryable)
            else:
                need(set(credentials) == {'id', 'key'}, 'queue_credentials_invalid')
                job = queue.authenticated(credentials['id'], credentials['key'])
            attached = job['authority'].startswith('nodered:') and resources == ['nodered']
            need(attached or (job['resources'] == resources and job['intent'] == digest(plan)), 'queue_scope_changed')
            if job.get('last_admin_plan') == plan_id and outcome(base) is not None:
                return None, queue.public(job)
            if job['state'] == 'admin':
                need(job['plan_id'] == plan_id, 'queue_operation_changed')
                return job, queue.public(job)
            if queue.public(job)['position'] != 1 or job['state'] not in ('offered', 'claimed'):
                return None, queue.public(job)
            queue.claim(job)
            queue.update(job, 'admin', 'administrative_attempt_reserved', plan_id=plan_id,
                         resume_state='claimed' if attached else None)
            if controller_successor(plan):
                queue.refresh()
                job = queue.lookup('id', job['id'])
                if job['state'] != 'admin':
                    return None, queue.public(job)
            return job, queue.public(job)


def require_administrative_turn(base, plan):
    paths = {item['path'] for item in plan['files']} | set(plan.get('script_targets', ()))
    # Legacy recovery can run before the queue has been installed.
    queue_installed = os.path.lexists(QUEUE_PROGRAM) or os.path.lexists(STATE / '.deployment-queue.sqlite3')
    if 'recovery' in plan:
        incident, original = recovery_incident(base, plan)
        check_recovery_images(original, plan)
        with deployment_queue() as queue:
            queue.refresh()
            resources = plan_resources(incident, original)
            jobs = [row for row in queue.active() if row.get('plan_id') == incident.name
                    and row['state'] == 'reconcile']
            if not jobs:
                # A legacy receipt may have released the reservation before a
                # previous correction was stopped. Rejoin the same resources.
                scope = digest(['recover-legacy-closure-v1', plan['recovery']])
                job = queue.legacy('followup', scope, resources, retry_without_effect=True)
                if job['state'] in ('offered', 'claimed') and queue.public(job)['position'] == 1:
                    queue.claim(job)
                    queue.update(job, 'reconcile', 'administrative_recovery_reservation_restored',
                                 plan_id=incident.name, followup='recovery')
                    jobs = [job]
            need(any(row['resources'] == resources and queue.public(row)['position'] == 1
                     for row in jobs), 'recovery_turn_required')
        return
    if exceptional(plan) or 'operation' in plan or (paths & authorizer_targets() and queue_installed):
        job, reply = reserve_administrative(base.name, None, already_locked=True)
        if job is None:
            need(not controller_successor(plan) or reply.get('plan_id') != base.name
                 or reply['state'] != 'reconcile', PRECHECK_UNPROVEN)
            raise QueueBlocked(reply)
        return job


def queued_run(plan_id, explicit=False):
    credentials = queue_input() if explicit else None
    _, plan = load(plan_id)
    if 'recovery' in plan:
        need(not explicit, 'recovery_turn_required')
        result = run(plan_id)
        if result == 'applied':
            with exclusive(time.time() + 10), deployment_queue() as queue:
                queue.refresh()
        return result
    job, reply = reserve_administrative(plan_id, credentials)
    if not job:
        return raw(reply).decode()
    try:
        result = run(plan_id)
    except Exception as error:
        if isinstance(error, ValueError) and str(error) == 'program_changed':
            raise
        with exclusive(time.time() + 10), deployment_queue() as queue:
            current = queue.lookup('id', job['id'])
            reason = safe_queue_reason(error)
            base, plan = load(plan_id)
            no_attempt = not os.path.lexists(base / 'attempt.json')
            now = time.time()
            no_request = not any(now < r['expires_at'] for r in requests(base))
            successor = controller_successor(plan)
            no_effect = no_attempt and not successor
            may_release = not successor
            if no_attempt and successor:
                with contextlib.suppress(OSError, ValueError, KeyError, TypeError, OverflowError, sqlite3.Error,
                                         subprocess.TimeoutExpired):
                    history = verified_controller_prechecks(base, plan, now, controller_precheck_jobs(base))
                    approved = controller_approved_requests(base, now)
                    if history:
                        precheck_units_absent(base)
                    no_effect = approved <= {request['operation_id'] for _, _, request in history}
                    may_release = no_effect and not history
            if current['state'] == 'admin' and no_effect and no_request and may_release:
                current.pop('plan_id')
                current.pop('resume_state', None)
                state = 'cancelled' if current['auth'] is None else 'claimed'
                queue.update(current, state, 'administrative_request_never_opened')
            if current['state'] != 'expired' or not current.get('precheck_closure_sha256'):
                queue.refuse(current, reason, 'not_started' if no_effect else 'unknown')
            queue.refresh()
            reply = {**queue.public(queue.lookup('id', job['id'])), 'plan_id': plan_id}
        raise AdministrativeQueueRefused(reason, reply) from None
    with exclusive(time.time() + 10), deployment_queue() as queue:
        queue.refresh()
        reply = queue.public(queue.lookup('id', job['id']))
    return raw(reply).decode() if explicit else result


def queued_followup(command, plan_id, stage=None):
    with exclusive(time.time() + 10), contextlib.ExitStack() as stack:
        base, plan = load(plan_id)
        if command == 'rollback':
            check_program_unchanged(plan)
            need(outcome(base) != 'superseded', 'nothing_to_roll_back')
        queue = stack.enter_context(deployment_queue())
        queue.refresh()
        if (command == 'rollback' and controller_successor(plan) and not os.path.lexists(base / 'attempt.json')
                and controller_precheck_needs_reconciliation(base, plan, time.time())):
            raise ValueError(PRECHECK_UNPROVEN)
        child_id = plan_id
        if stage is not None:
            record = release_record(plan)
            need(stage in STAGES and record[stage] is not None, 'release_stage')
            child_id = record[stage][:32]
            base, plan = load(child_id)
        resources = plan_resources(base, plan)
        if stage is not None:
            # The release stages also depend on the exact applied Node-RED graph.
            resources = sorted(set(resources) | {'nodered'})

        job = next((row for row in queue.active() if command == 'rollback'
                    and row.get('plan_id') == child_id and row['state'] == 'reconcile'), None)
        recoverable = command == 'rollback' and outcome(base) in ('uncertain', 'needs_person')
        native_rollback = command == 'rollback' and 'nodered_migration' in plan
        if job is None and (not recoverable or native_rollback):
            scope = digest([command, stage, plan_id, digest(plan)])
            job = queue.legacy('followup', scope, resources, retry_without_effect=True)
            if queue.public(job)['position'] != 1:
                return raw(queue.public(job)).decode()
            if job['state'] == 'followup':
                need(job['plan_id'] == child_id and job['followup'] == command, 'queue_operation_changed')
            elif job['state'] in ('offered', 'claimed'):
                queue.claim(job)
                state = 'reconcile' if native_rollback and recoverable else 'followup'
                queue.update(job, state, 'administrative_followup_reserved', plan_id=child_id, followup=command)
            else:
                return raw(queue.public(job)).decode()
        if native_rollback:
            need(child_id == plan_id and job is not None, 'nodered_rollback_reservation_required')
            reply = queue.public(job)
            if reply['position'] != 1:
                return raw(reply).decode()
            require_native_rollback_turn(queue, job, base, plan)

    try:
        if command == 'rollback':
            result = rollback(plan_id, reservation=job['id']) if native_rollback else rollback(plan_id)
        else:
            result = finish_release(plan_id, stage)
    except Exception as error:
        if job is None or (isinstance(error, ValueError) and str(error) == 'program_changed'):
            raise
        reason = safe_queue_reason(error)
        with exclusive(time.time() + 10), deployment_queue() as queue:
            queue.refresh()
            current = queue.lookup('id', job['id'])
            base, _ = load(child_id)
            marker = 'rollback-started' if command == 'rollback' else 'attempt.json'
            no_effect = current['state'] == 'followup' and not os.path.lexists(base / marker)
            if no_effect:
                queue.update(current, 'cancelled', 'followup_refused_without_effect')
            queue.refuse(current, reason, 'not_started' if no_effect else 'unknown')
            reply = queue.public(current)
        raise AdministrativeQueueRefused(reason, reply) from None
    with exclusive(time.time() + 10), deployment_queue() as queue:
        queue.refresh()
    return result


def run(plan_id):
    request = ask(plan_id)
    decision = wait(request)
    if decision == 'declined':
        need(authenticated_decline(STATE / plan_id, request, time.time()), 'owner_response_invalid')
    return apply(plan_id, request) if decision == 'approved' else decision


def transport_test(risk):
    """A labelled question with no plan behind it. Nothing can be applied."""
    need(risk in ('medium', 'high'), 'plan_refused')
    base = STATE / 'tests'
    for folder in (base, base / 'requests'):
        folder.mkdir(0o700, exist_ok=True)
    text = {'pt-BR': 'Teste do canal de aprovação. Nenhuma mudança será feita, qualquer que seja a resposta.',
            'en': 'Approval channel test. Nothing will change, whatever the answer.'}
    with exclusive(time.time() + 10):
        request = send(base, 'test', risk, text, ['transport-test', secrets.token_hex(16)])
    return wait(request)


def main(args):
    os.umask(0o077)
    need(os.geteuid() == 0, 'root_required')
    if len(args) == 3 and args[0] == 'inspect':
        print(inspect_notice(args[1], args[2]))
        return
    if len(args) == 3 and args[0] == 'attest-mcp':
        print(nodered_attest_mcp(args[1], args[2], sys.stdin.buffer.read(8193)))
        return
    actions = {'finish-package': lambda p: queued_followup('finish', p, 'package'),
               'finish-panels': lambda p: queued_followup('finish', p, 'panels'),
               'prepare': prepare, 'run': queued_run, 'run-queued': lambda p: queued_run(p, True),
               'queue': administrative_queue, 'status': administrative_status,
               'rollback': lambda p: queued_followup('rollback', p),
               'receipt': administrative_receipt, 'test': transport_test}
    need(len(args) == 2 and args[0] in actions, 'usage')
    print(actions[args[0]](args[1]))


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except AdministrativeQueueRefused as refusal:
        print(raw({**refusal.receipt, 'refused': str(refusal)}).decode())
        raise SystemExit(1) from None
    except ValueError as refusal:
        raise SystemExit('refused: ' + str(refusal)) from None
