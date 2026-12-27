"""Owner approval for reviewed administrative changes outside Node-RED flows.

Reuses the installed owner transport and its receipt checks. This program can
ask, wait and apply; it has no way to approve. One sealed plan, one exact
approval, one attempt. No answer, a refusal or any drift means no change.
A plan may carry a precheck, reviewed to only read. It runs as root before the
owner is asked and again before the approval is spent. If it fails, nothing is
installed and the approval stays usable until it expires.
"""
import contextlib
import ctypes
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import signal
import stat
import types
import subprocess
import sys
import time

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
PRECHECK_LIMITS = ['-p', 'RuntimeMaxSec=60', '-p', 'ProtectSystem=strict', '-p', 'ProtectHome=read-only', '-p', 'PrivateTmp=yes',
                   '-p', 'NoNewPrivileges=yes', '-p', 'InaccessiblePaths=-/run/dbus/system_bus_socket -/run/systemd/private']
LEFT = 'admin-approval'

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
    return c.decode(read_regular(path, 262144)[0])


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
    path = Path(text)
    need(type(text) is str and text.isprintable() and path.is_absolute() and str(path) == text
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
    for item in plan['files']:
        path, domain = Path(item['path']), plan['domain']
        need(not CONTROL.search(item['path']) or domain == 'access', 'domain_refused')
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
    if plan['schema'] == 1:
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
    if plan.get('schema') == 2:
        gate = plan['gate_hold']
        ref = gate['engagement'] or digest(plan)
        suffix = f" {GATE_COPY} {gate['driver_sha256'][:12]} / {ref[:12]}."
        return {'pt-BR': 'Executa como administrador a proteção dos dois portões.' + suffix,
                'en': 'Runs the two-gate protection as administrator.' + suffix}
    files = plan['files']
    ordered = sorted(files, key=lambda i: (not CONTROL.search(i['path']), HOUSE in Path(i['path']).parents, i['after'] is not None))
    names = [str(Path(i['path']).relative_to(HOUSE)) if HOUSE in Path(i['path']).parents else i['path'] for i in ordered][:3]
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
    value = {'pt-BR': 'Alcance: ' + text('{} arquivo(s)', ' e mais {}', '{} removido(s)',
                                         'executa programa como administrador', 'altera o controle de aprovação'),
             'en': 'Scope: ' + text('{} file(s)', ' and {} more', '{} removed',
                                    'runs a program as administrator', 'changes the approval control')}
    need(all(len(v) <= 400 for v in value.values()), 'summary_refused')
    return value


def validate(plan):
    need(type(plan) is dict and type(plan.get('schema')) is int and plan['schema'] in (1, 2), 'plan_refused')
    gate_plan = plan['schema'] == 2
    fields = ('schema', 'domain', 'risk', 'reason', 'baseline', 'summary', 'review', 'files', 'scripts')
    extra = ('gate_hold',) if gate_plan else tuple(
        key for key in ('script_targets', 'rollback_flow_sha256') if key in plan)
    exact(plan, fields + extra)
    need(plan['domain'] in DOMAINS and plan['risk'] in ('medium', 'high'), 'plan_refused')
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
    exact(plan['summary'], ('pt-BR', 'en'))
    need(all(type(v) is str and v.isprintable() and 1 <= len(v.strip()) <= len(v) <= 240
             for v in plan['summary'].values()), 'summary_refused')
    review = plan['review']
    exact(review, ('verdict', 'reviewer', 'source', 'sha256'))
    need(review['verdict'] == 'approved' and type(review['reviewer']) is str and review['reviewer'].strip()
         and type(review['source']) is str and NAME.fullmatch(review['source']) and valid_id(review['sha256'], SHA),
         'review_missing')
    files, scripts = plan['files'], plan['scripts']
    need(type(files) is list and len(files) <= 64 and type(scripts) is dict and set(scripts) <= {*SCRIPTS, PRECHECK}
         and (gate_plan or files or 'apply' in scripts), 'plan_refused')
    need(set(scripts) - {PRECHECK} in (set(), {'check'}, set(SCRIPTS)), 'check_and_rollback_required')
    if 'script_targets' in plan:
        paths = plan['script_targets']
        need('apply' in scripts and type(paths) is list and 1 <= len(paths) <= 64
             and all(type(path) is str for path in paths) and len(set(paths)) == len(paths),
             'script_target_scope_invalid')
        for path in paths:
            target(path)
    seen = set()
    for item in files:
        exact(item, ('path', 'before', 'after', 'source'))
        target(item['path'])
        need(item['path'] not in seen, 'target_refused')
        seen.add(item['path'])
        for entry in (item['before'], item['after']):
            need(entry is None or type(entry) is list and len(entry) == 4 and valid_id(entry[0], SHA)
                 and all(type(n) is int and n >= 0 for n in entry[1:]) and entry[1] <= 0o777, 'file_refused')
        need(item['before'] != item['after'] and (item['after'] is None) == (item['source'] is None), 'file_refused')
        need(item['source'] is None or NAME.fullmatch(item['source']), 'file_refused')
    if 'rollback_flow_sha256' in plan:
        graphs = plan['rollback_flow_sha256']
        need(plan['domain'] == 'access' and plan['risk'] == 'high'
             and any(NODERED_SELECTION_CONTROL.search(path) for path in seen)
             and type(graphs) is list and 1 <= len(graphs) <= 2
             and all(valid_id(graph, SHA) for graph in graphs)
             and len(set(graphs)) == len(graphs), 'rollback_flow_scope_invalid')
    for item in scripts.values():
        exact(item, ('source', 'sha256'))
        need(NAME.fullmatch(item['source']) and valid_id(item['sha256'], SHA), 'script_refused')
    need(not gate_plan or review['source'] != GATE_COPY, 'reserved_name')
    coherent(plan)
    # The transport takes one line of up to 4096 bytes.
    need(len(raw([plan['summary'], facts(plan)])) <= 3400, 'summary_refused')
    return plan


def sources(plan):
    return ([(i['source'], i['after'][0]) for i in plan['files'] if i['source']] +
            [(i['source'], i['sha256']) for i in [*plan['scripts'].values(), plan['review']]])


def sealed(folder, name, expected):
    body, _ = read_regular(folder / 'source' / name)
    need(sha(body) == expected, 'source_changed')
    return body


def prepare(folder):
    """Seal a reviewed plan. Changes nothing in the house."""
    folder = Path(folder)
    plan = validate(read_json(folder / 'plan.json'))
    plan_id = digest(plan)[:32]
    base = STATE / plan_id
    if base.exists():
        load(plan_id)
        return plan_id
    driver = gate_driver(plan) if plan['schema'] == 2 else None
    scripts = {i['source'] for i in plan['scripts'].values()}
    temp = STATE / ('.' + secrets.token_hex(8))
    for name in ('', 'backup', 'requests', 'source'):
        (temp / name).mkdir(0o700)
    for name, expected in sources(plan):
        body = sealed(folder, name, expected)
        need(name not in scripts or not LOCKED.search(body), 'script_needs_house_lock')
        if not (temp / 'source' / name).exists():
            write_new(temp / 'source' / name, body)
    if driver is not None:
        write_new(temp / 'source' / GATE_COPY, driver)
    write_new(temp / 'plan.json', raw(plan) + b'\n')
    os.rename(temp, base)
    sync_folder(STATE)
    load(plan_id)
    return plan_id


def load(plan_id):
    need(valid_id(plan_id), 'plan_unknown')
    base = STATE / plan_id
    info = os.lstat(base)
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700, 'state_refused')
    plan = validate(read_json(base / 'plan.json'))
    need(digest(plan)[:32] == plan_id, 'plan_changed')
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
    need(all(live(target(i['path'])) == i['before'] for i in plan['files']), 'baseline_changed')
    need('apply' in plan['scripts'] or not mounted([i['path'] for i in plan['files']]), 'container_mount_needs_script')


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
        yield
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
    """The recorded answer, only to decide what may be asked next. An unreadable
    record of another plan must not close the channel; this plan's own answer is
    read again, strictly, before anything changes."""
    with contextlib.suppress(OSError, ValueError, AttributeError):
        return read_json(c.OWNER_STATE / (request['operation_id'] + '.json')).get('decision')


def declined(base):
    """A refusal is final for the plan, also when nobody was waiting for it."""
    return any(answered(request) == 'declined' for request in requests(base))


def effect(plan):
    if plan.get('schema') == 2:
        # Changing evidence, the binary or the baseline cannot undo a refusal.
        return digest(['gate-hold-v1', plan['gate_hold']['action']])
    # Another precheck does not turn refused content into a new plan.
    return digest([plan['files'], {k: v for k, v in plan['scripts'].items() if k != PRECHECK}])


def channel_requests():
    return [r for folder in STATE.glob('[0-9a-z]*') if (folder / 'requests').is_dir() for r in requests(folder)]


def send(base, domain, risk, summary, binding, scope=None):
    now = time.time()
    sent = channel_requests()
    need(not any(now < r['expires_at'] and answered(r) not in ('approved', 'declined') for r in sent),
         'request_already_active')
    if CHANNEL_DAILY is not None:
        used = sum(now - r['issued_at'] < DAY for r in sent)
        current = read_json(base / 'plan.json') if (base / 'plan.json').exists() else {}
        gate = current.get('gate_hold', {})
        if gate.get('action') == 'engage' or (os.path.lexists(STATE / GATE_MARKER) and gate.get('action') != 'release'):
            need(used + 3 <= CHANNEL_DAILY, 'gate_release_capacity')
        need(used < CHANNEL_DAILY, 'request_limit')
    need(sum(now - r['issued_at'] < DAY for r in requests(base)) < PLAN_DAILY, 'request_limit')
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


def check_declines(base, plan):
    now = time.time()
    for folder in STATE.glob('[0-9a-f]*'):
        if declined(folder) and (folder == base or effect(read_json(folder / 'plan.json')) == effect(plan)
                                 and any(now - r['issued_at'] < DAY for r in requests(folder))):
            raise ValueError('plan_declined')


def check_request_preconditions(base, plan):
    untouched(plan)
    check_dossier_rounds(base, plan)
    check_rollback_flow(plan)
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
        need(not os.path.lexists(base / 'attempt.json'), 'plan_consumed')
        check_declines(base, plan)
        request = reusable_request(base, plan)
        if request:
            path = REQUESTS / (request['operation_id'] + '.json')
            if os.path.lexists(path):
                register_owner_request(request)
            else:
                recover_owner_request(base, plan, request)
            return request
        check_request_preconditions(base, plan)
        return send(base, plan['domain'], level(plan), plan['summary'], binding(plan), facts(plan))


def reusable_request(base, plan):
    expected = digest(binding(plan))
    matching = sorted(requests(base), key=lambda r: r['issued_at'], reverse=True)
    for request in matching:
        now = time.time()
        if (now < request['expires_at'] and request['binding_sha256'] == expected
                and c.read_owner_decision(request, responder(), now) in ('pending', 'approved')):
            return request
    return None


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
            selector['check_administrative_rounds'](authenticated_rounds_only=True)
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
            if now < request['expires_at']:
                decision = c.read_owner_decision(request, responder(), now)
                if decision in ('pending', 'approved') and (
                        conflict is None or request['expires_at'] < conflict['retry_after']):
                    conflict = {'reason': 'dossier_selection_decision_open', 'plan_id': base.name,
                                'operation_id': request['operation_id'], 'retry_after': request['expires_at'],
                                'next_event': 'administrative_applied_declined_or_expired'}
    return conflict


def ready(base, plan, deadline):
    """Nothing is spent yet: give a passing condition a moment, never past the window."""
    check_rollback_flow(plan)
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


def systemd(*args):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          timeout=330, env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C.UTF-8'})


def stopped(base):
    """The unit outlives a killed client, so its end is confirmed, not assumed."""
    for name in SCRIPTS:
        systemd('/usr/bin/systemctl', 'stop', unit(base, name))
        state = systemd('/usr/bin/systemctl', 'is-active', unit(base, name)).stdout.strip()
        need(state in (b'inactive', b'failed', b'unknown'), 'script_still_running')


def execute(base, name, path):
    """Capped, so that a reviewed script cannot take the house down by load."""
    # Even if the client disappears, systemd must not overlap gate operations.
    service = GATE_UNIT if name == 'gate' else unit(base, name)
    # The review guarantees that a precheck only reads. These limits stop direct file
    # writes by mistake; root with the Docker socket could still act on purpose.
    limits = PRECHECK_LIMITS if name == PRECHECK else []
    result = systemd('/usr/bin/systemd-run', '--expand-environment=no', '--quiet', '--wait', '--pipe', '--collect', '--unit', service,
                     '-p', 'CPUQuota=50%', '-p', 'MemoryMax=512M', '-p', 'MemorySwapMax=0', '-p', 'TasksMax=64',
                     '-p', 'IOWeight=20', '-p', 'RuntimeMaxSec=240', '-p', 'TimeoutStopSec=10', *limits,
                     '/bin/bash', '-o', 'pipefail', '-c', '/bin/bash "$1" 2>&1 | /usr/bin/tail -c 16384', name, str(path))
    write_new(base / f'{name}-{secrets.token_hex(4)}.log', result.stdout[-16384:])
    return result.returncode


def script(base, plan, name):
    if name in plan['scripts']:
        item = plan['scripts'][name]
        sealed(base, item['source'], item['sha256'])
        need(execute(base, name, base / 'source' / item['source']) == 0, name + '_failed')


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
    now = [live(target(item['path'])) for item in plan['files']]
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


def restore(base, plan):
    """The reviewed way back. Refuses to overwrite somebody else's change."""
    need(plan['schema'] == 1, 'separate_gate_plan_required')
    gate_check(plan)
    stopped(base)
    check_rollback_flow(plan)
    now = reversible(plan)
    for index, item in reversed(list(enumerate(plan['files']))):
        if now[index] != item['before']:
            body = None if item['before'] is None else read_regular(base / 'backup' / str(index))[0]
            need(body is None or sha(body) == item['before'][0], 'backup_changed')
            place(target(item['path']), body, item['before'], item['after'])
    if (base / 'script-started').exists():
        script(base, plan, 'rollback')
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
        need(not os.path.lexists(base / 'attempt.json'), 'plan_consumed')
        check_dossier_rounds(base, plan)
        with house_lock(deadline), uninterrupted():
            # The decision is read before the precheck and again after it.
            need(c.read_owner_decision(request, responder(), time.time()) == 'approved', 'not_approved')
            need(not (base / 'attempt.json').exists(), 'plan_consumed')
            ready(base, plan, deadline)
            need(time.time() < deadline, 'request_expired')
            need(request['binding_sha256'] == digest(binding(plan)) and request['level'] == level(plan)
                 and request['summary'] == plan['summary'] and request.get('domain') == plan['domain']
                 and request.get('facts') == facts(plan), 'plan_changed')
            need(c.read_owner_decision(request, responder(), time.time()) == 'approved', 'not_approved')
            need(not (base / 'attempt.json').exists(), 'plan_consumed')
            untouched(plan)
            # An unspent approval may be older than a refusal of the same content.
            check_declines(base, plan)
            if CHANNEL_DAILY is not None and plan['schema'] == 2 and plan['gate_hold']['action'] == 'engage':
                # A concurrent request may have used a slot since the phone answered.
                now = time.time()
                need(sum(now - r['issued_at'] < DAY for r in channel_requests()) + 2 <= CHANNEL_DAILY,
                     'gate_release_capacity')
            return commit_stage(base, plan, request)


def commit_stage(base, plan, request, release=None):
    for index, item in enumerate(plan['files']):
        if item['before'] is not None:
            body, _ = read_regular(target(item['path']))
            need(sha(body) == item['before'][0], 'baseline_changed')
            kept = base / 'backup' / str(index)
            kept.unlink(missing_ok=True)
            write_new(kept, body)
    # From here on the approval is spent, whatever happens next.
    write_new(base / 'attempt.json', raw({'operation_id': request['operation_id'], 'at': time.time(), **({'release': release} if release else {})}) + b'\n')
    if plan['schema'] == 2:
        try:
            apply_gate(base, plan)
            result, why = 'applied', None
        except Exception:
            result, why = 'needs_person', 'gate_not_verified'
        write_new(base / 'result.json', raw({'result': result, 'reason': why, 'at': time.time()}) + b'\n')
        return result
    try:
        for item in plan['files']:
            body = None if item['source'] is None else sealed(base, item['source'], item['after'][0])
            place(target(item['path']), body, item['after'], item['before'])
        if 'apply' in plan['scripts']:
            write_new(base / 'script-started', b'')
        script(base, plan, 'apply')
        script(base, plan, 'check')
        result, why = 'applied', None
    except Exception as error:
        why = str(error) if isinstance(error, ValueError) else type(error).__name__
        try:
            restore(base, plan)
            result = 'rolled_back'
        except Exception as second:
            result, why = 'needs_person', why + '; ' + (str(second) if isinstance(second, ValueError)
                                                        else type(second).__name__)
    write_new(base / 'result.json', raw({'result': result, 'reason': why, 'at': time.time()}) + b'\n')
    return result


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


def rollback(plan_id):
    deadline = time.time() + 60
    with exclusive(deadline):
        base, plan = load(plan_id)
        need(plan['schema'] == 1, 'separate_gate_plan_required')
        state = outcome(base)
        need(state in ('applied', 'uncertain', 'needs_person'), 'nothing_to_roll_back')
        # Incomplete attempts already hold the reservation. The rollback must
        # remain available if their partial changes broke the review tooling.
        if state == 'applied':
            check_dossier_rounds(base, plan)
        with house_lock(deadline), uninterrupted():
            gate_check(plan)
            reverse_order(base, plan)
            if state == 'applied':
                need(time.time() - read_json(base / 'attempt.json')['at'] < DAY, 'new_plan_required')
            reversible(plan)
            check_rollback_flow(plan)
            if not (base / 'rollback-started').exists():
                write_new(base / 'rollback-started', b'')
            restore(base, plan)
            write_new(base / 'rollback.json', raw({'at': time.time()}) + b'\n')
    return 'rolled_back'


def outcome(base):
    if (base / 'rollback.json').exists():
        return 'rolled_back'
    if not (base / 'attempt.json').exists():
        return None
    if (base / 'rollback-started').exists():
        return 'uncertain'
    try:
        state = read_json(base / 'result.json')['result']
        return state if state in ('applied', 'rolled_back', 'needs_person') else 'uncertain'
    except (FileNotFoundError, ValueError, KeyError, TypeError):
        return 'uncertain'


def status(plan_id):
    base, _ = load(plan_id)
    state = outcome(base)
    if state == 'uncertain':
        try:
            with exclusive(0):
                return outcome(base)
        except ValueError:
            return 'applying'
    if state:
        return state
    if declined(base):
        return 'declined'
    now = time.time()
    for request in requests(base):
        if now < request['expires_at']:
            if not os.path.lexists(REQUESTS / (request['operation_id'] + '.json')):
                return f"waiting_owner:registration_pending_until_{int(request['expires_at'] + 0.999)}"
            return 'waiting_owner:' + c.read_owner_decision(request, responder(), now)
    return 'prepared'


QUEUE_PROGRAM = Path('/usr/local/lib/raspberry-admin-approval/deployment_queue.py')
QUEUE_ORDER = Path('/usr/local/lib/raspberry-admin-approval/deployment-queue-order.json')


def review_record(path, maximum=262144):
    return c.decode(c.checked_read(path, maximum=maximum))


def optional_record(path, maximum=262144):
    if not os.path.lexists(path):
        return None
    return review_record(path, maximum)


def observe_administrative_queue(job, now):
    base, plan = load(job['plan_id'])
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
        if all(live(target(item['path'])) == item['after'] for item in plan['files']):
            return job.get('resume_state') or 'completed', 'administrative_effect_confirmed'
        return 'reconcile', 'administrative_afterimage_changed'
    if state == 'rolled_back':
        return job.get('resume_state') or 'reconciled', 'administrative_rollback_confirmed'
    if state in ('uncertain', 'needs_person'):
        return 'reconcile', 'administrative_attempt_unresolved'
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
    if affects_dossier_selection(base, plan) or any(
            NODERED_SELECTION_CONTROL.search(path) for path in plan.get('script_targets', ())):
        resources.add('nodered')
    paths = [item['path'] for item in plan['files']] + plan.get('script_targets', [])
    for path in paths:
        if (path not in (str(PROGRAM), str(QUEUE_PROGRAM), str(QUEUE_ORDER), '/usr/local/sbin/raspberry-admin-approval')
                and not NODERED_SELECTION_CONTROL.search(path)):
            resources.add('target:' + sha(path.encode()))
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


def reserve_administrative(plan_id, credentials):
    with exclusive(time.time() + 10):
        base, plan = load(plan_id)
        resources = plan_resources(base, plan)
        with deployment_queue() as queue:
            queue.refresh()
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
            return job, queue.public(job)


def queued_run(plan_id, explicit=False):
    credentials = queue_input() if explicit else None
    job, reply = reserve_administrative(plan_id, credentials)
    if not job:
        return raw(reply).decode()
    try:
        result = run(plan_id)
    except Exception as error:
        with exclusive(time.time() + 10), deployment_queue() as queue:
            current = queue.lookup('id', job['id'])
            reason = safe_queue_reason(error)
            base, _ = load(plan_id)
            no_attempt = not os.path.lexists(base / 'attempt.json')
            no_request = not any(time.time() < r['expires_at'] for r in requests(base))
            if current['state'] == 'admin' and no_attempt and no_request:
                current.pop('plan_id')
                current.pop('resume_state', None)
                state = 'cancelled' if current['auth'] is None else 'claimed'
                queue.update(current, state, 'administrative_request_never_opened')
            queue.refuse(current, reason, 'not_started' if no_attempt else 'unknown')
            queue.refresh()
            reply = {**queue.public(queue.lookup('id', job['id'])), 'plan_id': plan_id}
        raise AdministrativeQueueRefused(reason, reply) from None
    with exclusive(time.time() + 10), deployment_queue() as queue:
        queue.refresh()
        reply = queue.public(queue.lookup('id', job['id']))
    return raw(reply).decode() if explicit else result


def queued_followup(command, plan_id, stage=None):
    with exclusive(time.time() + 10), deployment_queue() as queue:
        queue.refresh()
        base, plan = load(plan_id)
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
        if job is None and not recoverable:
            scope = digest([command, stage, plan_id, digest(plan)])
            job = queue.legacy('followup', scope, resources, retry_without_effect=True)
            if queue.public(job)['position'] != 1:
                return raw(queue.public(job)).decode()
            if job['state'] == 'followup':
                need(job['plan_id'] == child_id and job['followup'] == command, 'queue_operation_changed')
            elif job['state'] in ('offered', 'claimed'):
                queue.claim(job)
                queue.update(job, 'followup', 'administrative_followup_reserved', plan_id=child_id, followup=command)
            else:
                return raw(queue.public(job)).decode()

    try:
        if command == 'rollback':
            result = rollback(plan_id)
        else:
            result = finish_release(plan_id, stage)
    except Exception as error:
        if job is None:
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
    decision = wait(request := ask(plan_id))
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
    actions = {'finish-package': lambda p: queued_followup('finish', p, 'package'),
               'finish-panels': lambda p: queued_followup('finish', p, 'panels'),
               'prepare': prepare, 'run': queued_run, 'run-queued': lambda p: queued_run(p, True),
               'queue': administrative_queue, 'status': status, 'rollback': lambda p: queued_followup('rollback', p),
               'test': transport_test}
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
