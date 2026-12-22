"""Owner approval for reviewed administrative changes outside Node-RED flows.

Reuses the installed owner transport and its receipt checks. This program can
ask, wait and apply; it has no way to approve. One sealed plan, one exact
approval, one attempt. No answer, a refusal or any drift means no change.
"""
import contextlib
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import signal
import stat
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
PLAN_DAILY, CHANNEL_DAILY, DAY = 3, 12, 86400
ROOTS = (HOUSE, Path('/usr/local/lib'), Path('/usr/local/sbin'), Path('/etc/systemd/system'))
# Flows have their own API and reviewers. HA storage only changes through HA.
# The rest is credentials, locks, triggers or state written by live services.
REFUSED = re.compile(r'(^|/)(\.git|\.storage|\.cloud|\.ssh|\.local-secrets|\.local-state|\.env[^/]*|'
                     r'secrets?\.yaml|passwd|zigbee2mqtt|flows(_cred)?\.json|[^/]*-trigger|'
                     r'[^/]*\.lock|[^/]*\.db[^/]*)(/|$)|/bindings/private(/|$)')
CONTROL = re.compile(r'raspberry-nodered-(admin|owner)|raspberry-admin-approval|aprovar-nodered')
# These wait for the house lock that is held while a script runs.
LOCKED = re.compile(rb'daily-maintenance\.lock|process-git-backup-request|run-daily-host-update|\bflock\b')
NAME = re.compile(r'[a-z0-9][a-z0-9._-]{0,63}')
SCRIPTS = ('apply', 'check', 'rollback')
LEFT = 'admin-approval'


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


def facts(plan):
    """Computed scope, shown next to the sentence written by the author."""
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
    exact(plan, ('schema', 'domain', 'risk', 'reason', 'baseline', 'summary', 'review', 'files', 'scripts'))
    need(plan['schema'] == 1 and plan['domain'] in DOMAINS and plan['risk'] in ('medium', 'high'), 'plan_refused')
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
    need(type(files) is list and len(files) <= 64 and type(scripts) is dict and set(scripts) <= set(SCRIPTS)
         and (files or 'apply' in scripts), 'plan_refused')
    need(set(scripts) in (set(), {'check'}, set(SCRIPTS)), 'check_and_rollback_required')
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
    for item in scripts.values():
        exact(item, ('source', 'sha256'))
        need(NAME.fullmatch(item['source']) and valid_id(item['sha256'], SHA), 'script_refused')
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
    scripts = {i['source'] for i in plan['scripts'].values()}
    temp = STATE / ('.' + secrets.token_hex(8))
    for name in ('', 'backup', 'requests', 'source'):
        (temp / name).mkdir(0o700)
    for name, expected in sources(plan):
        body = sealed(folder, name, expected)
        need(name not in scripts or not LOCKED.search(body), 'script_needs_house_lock')
        if not (temp / 'source' / name).exists():
            write_new(temp / 'source' / name, body)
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
    return digest([plan['files'], plan['scripts']])


def send(base, domain, risk, summary, binding, scope=None):
    now = time.time()
    sent = [r for folder in STATE.glob('[0-9a-z]*') if (folder / 'requests').is_dir() for r in requests(folder)]
    need(not any(now < r['expires_at'] and answered(r) not in ('approved', 'declined') for r in sent),
         'request_already_active')
    need(sum(now - r['issued_at'] < DAY for r in sent) < CHANNEL_DAILY
         and sum(now - r['issued_at'] < DAY for r in requests(base)) < PLAN_DAILY, 'request_limit')
    request = {'operation_id': secrets.token_hex(16), 'level': risk, 'summary': summary, 'domain': domain,
               'issued_at': now, 'expires_at': now + WAIT, 'binding_sha256': digest(binding)}
    if scope:
        request['facts'] = scope
    # Recorded before the push: an interruption never sends a second one.
    write_new(base / 'requests' / (request['operation_id'] + '.json'), raw(request) + b'\n')
    c.atomic_create(REQUESTS / (request['operation_id'] + '.json'), {'uid': responder(), 'request': request})
    try:
        c.ask_owner(request)
    except (OSError, ValueError):
        # The same request is still open on the owner's authenticated terminal.
        print('push_unavailable: terminal_required', file=sys.stderr)
    return request


def binding(plan):
    return [plan, c.owner_identities(), sha(Path(__file__).read_bytes())]


def ask(plan_id):
    with exclusive(time.time() + 10):
        base, plan = load(plan_id)
        need(not (base / 'attempt.json').exists(), 'plan_consumed')
        now = time.time()
        for folder in STATE.glob('[0-9a-f]*'):
            if declined(folder) and (folder == base or effect(read_json(folder / 'plan.json')) == effect(plan)
                                     and any(now - r['issued_at'] < DAY for r in requests(folder))):
                raise ValueError('plan_declined')
        untouched(plan)
        return send(base, plan['domain'], level(plan), plan['summary'], binding(plan), facts(plan))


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
    result = systemd('/usr/bin/systemd-run', '--expand-environment=no', '--quiet', '--wait', '--pipe', '--collect', '--unit', unit(base, name),
                     '-p', 'CPUQuota=50%', '-p', 'MemoryMax=512M', '-p', 'MemorySwapMax=0', '-p', 'TasksMax=64',
                     '-p', 'IOWeight=20', '-p', 'RuntimeMaxSec=240', '-p', 'TimeoutStopSec=10',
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


def restore(base, plan):
    """The reviewed way back. Refuses to overwrite somebody else's change."""
    stopped(base)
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


def apply(plan_id, request):
    deadline = request['expires_at'] - 5
    with exclusive(deadline), house_lock(deadline), uninterrupted():
        base, plan = load(plan_id)
        need(request['binding_sha256'] == digest(binding(plan)) and request['level'] == level(plan)
             and request['summary'] == plan['summary'] and request.get('domain') == plan['domain']
             and request.get('facts') == facts(plan), 'plan_changed')
        need(c.read_owner_decision(request, responder(), time.time()) == 'approved', 'not_approved')
        need(not (base / 'attempt.json').exists(), 'plan_consumed')
        untouched(plan)
        for index, item in enumerate(plan['files']):
            if item['before'] is not None:
                body, _ = read_regular(target(item['path']))
                need(sha(body) == item['before'][0], 'baseline_changed')
                kept = base / 'backup' / str(index)
                kept.unlink(missing_ok=True)
                write_new(kept, body)
        # From here on the approval is spent, whatever happens next.
        write_new(base / 'attempt.json', raw({'operation_id': request['operation_id'], 'at': time.time()}) + b'\n')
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


def rollback(plan_id):
    deadline = time.time() + 60
    with exclusive(deadline), house_lock(deadline), uninterrupted():
        base, plan = load(plan_id)
        state = outcome(base)
        need(state in ('applied', 'uncertain', 'needs_person'), 'nothing_to_roll_back')
        # The approval covers the way back while the change is recent.
        need(state != 'applied' or time.time() - read_json(base / 'attempt.json')['at'] < DAY, 'new_plan_required')
        reversible(plan)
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
        return read_json(base / 'result.json')['result']
    except (FileNotFoundError, ValueError):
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
            return 'waiting_owner:' + c.read_owner_decision(request, responder(), now)
    return 'prepared'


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
    actions = {'prepare': prepare, 'run': run, 'status': status, 'rollback': rollback, 'test': transport_test}
    need(len(args) == 2 and args[0] in actions, 'usage')
    print(actions[args[0]](args[1]))


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except ValueError as refusal:
        raise SystemExit('refused: ' + str(refusal)) from None
