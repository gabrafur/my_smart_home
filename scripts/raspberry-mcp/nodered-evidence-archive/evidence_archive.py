"""Move closed Node-RED administration records out of the bounded active journals.

The coordinator refuses new work at 64 operations, 2048 session files or 1024
peer leases, and nothing ever left those folders. This program only renames
records that can no longer change a decision. It never deletes or rewrites one,
and it holds the coordinator's own locks while it runs.
"""
import contextlib
import ctypes
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import sys
import time

STATE = Path('/var/lib/raspberry-nodered-admin')
ARCHIVE = Path('/var/lib/raspberry-nodered-admin-archive')
REVIEWS = Path('/var/lib/raspberry-nodered-review-pc')
LOCKS = ('/tmp/my-smart-home-public-validation.lock',
         '/mnt/data/docker/.daily-maintenance.lock',
         '/var/lib/raspberry-mcp-operations/lock',
         '/var/lib/raspberry-admin-executor/executor.lock',
         '/var/lib/raspberry-mcp-operations/task-control/coordinator.lock')
DAY = 86400
KEEP = {'operations': DAY, 'sessions': 7 * DAY, 'peer': DAY}
PLACES = {'operations': 'operations', 'sessions': 'sessions', 'peer': 'attestations/peer'}
ID = re.compile(r'[0-9a-f]{32}')
CITED = re.compile(rb'(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])')
LEASE = re.compile(rb'lock_lease_id\\*"\s*:\s*\\*"([0-9a-f]{32})')
# A session without its receipt blocks every operation, so the intent, which is
# what the coordinator looks for, leaves first and returns last.
PARTS = ('intent.json', 'token.json', 'receipt.json')
# The coordinator waits 8 seconds for its locks, so each turn is much shorter.
TURN, TURNS, PAUSE = 2, 30, 3


def need(value, reason):
    if not value:
        raise ValueError(reason)


def private(path, folder=False):
    info = path.lstat()
    kind = stat.S_ISDIR(info.st_mode) if folder else stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    need(kind and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == (0o700 if folder else 0o600),
         'record_refused')
    return info


def read(path, maximum=1 << 20):
    private(path)
    with open(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as stream:
        body = stream.read(maximum + 1)
    need(len(body) <= maximum, 'record_refused')
    return body


@contextlib.contextmanager
def coordinator_locks():
    """All or nothing and without waiting: real work always goes first."""
    held = []
    try:
        for path in LOCKS:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            held.append(fd)
            info = os.fstat(fd)
            need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o002, 'lock_refused')
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ValueError('busy') from None
        yield
    finally:
        for fd in held:
            os.close(fd)


def move(source, target):
    """Same filesystem, and never over an existing record."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(source), -100, os.fsencode(target), 1):
        raise OSError(ctypes.get_errno(), 'move_refused')
    for folder in (target.parent, source.parent):
        fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def newest(folder):
    return max([private(folder, True).st_mtime] + [private(item).st_mtime for item in folder.iterdir()])


def sessions():
    found = {}
    for item in (STATE / 'sessions').iterdir():
        name, _, part = item.name.partition('.')
        need(ID.fullmatch(name) and part in PARTS, 'unexpected_session_entry')
        found.setdefault(name, {})[part] = item
    return found


def cited():
    """Every record outside sessions and peer proofs, by the ids it mentions.

    Two kinds are left out. Each settled session also has a cleanup evidence,
    which would hold it forever. Plans are flow snapshots written before any
    lease exists. Other large files count by their explicit lease key."""
    ids = set()
    for folder, names, files in os.walk(STATE):
        here = Path(folder)
        if here == STATE:
            names[:] = [name for name in names if name not in ('sessions', 'session-cleanup-evidence')]
        if here == STATE / 'attestations':
            names.remove('peer')
        ids.update(names)
        for name in files:
            ids.add(name.partition('.')[0])
            if name == 'plan.json' and here.parent == STATE / 'operations':
                continue
            with open(os.open(here / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
                need(stat.S_ISREG(os.fstat(stream.fileno()).st_mode), 'record_refused')
                body = stream.read()
            found = CITED.findall(body) if len(body) <= 1 << 20 else LEASE.findall(body)
            ids.update(i.decode() for i in found)
    return ids


def settled(parts, limit):
    if not {'intent.json', 'receipt.json'} <= set(parts) or any(private(p).st_mtime > limit for p in parts.values()):
        return False
    receipt = json.loads(read(parts['receipt.json']))
    return (receipt.get('source') == 'own_nodered_admin_session_cleanup'
            and receipt.get('security_cleanup_confirmed') is True)


def reviewed_operations():
    """The dossier selector still needs inspected plans after admission expires."""
    operations = set()
    try:
        private(REVIEWS, True)
    except FileNotFoundError:
        return operations
    for path in REVIEWS.iterdir():
        if not path.name.startswith('inspected-'):
            continue
        record = json.loads(read(path))
        operation = record.get('operation') if isinstance(record, dict) else None
        need(isinstance(operation, str) and ID.fullmatch(operation), 'invalid_inspection')
        operations.add(operation)
    return operations


def plan(now):
    chosen = {}
    drafts = []
    reviewed = reviewed_operations()
    for folder in (STATE / 'operations').iterdir():
        need(ID.fullmatch(folder.name), 'unexpected_journal_entry')
        # Review proofs are stored outside the operation directory.
        if folder.name in reviewed or os.path.lexists(STATE / 'attestations' / folder.name):
            continue
        # An intent, receipt or any other file means that somebody acted on it.
        if [item.name for item in folder.iterdir()] == ['plan.json'] and newest(folder) < now - KEEP['operations']:
            drafts.append(folder.name)
    chosen['operations'] = sorted(drafts)
    known, mentioned = sessions(), cited()
    chosen['sessions'] = sorted(name for name, parts in known.items()
                                if name not in mentioned and settled(parts, now - KEEP['sessions']))
    for name in set(known) - set(chosen['sessions']):
        for part in known[name].values():
            mentioned.update(i.decode() for i in CITED.findall(read(part)))
    chosen['peer'] = []
    for folder in (STATE / PLACES['peer']).iterdir():
        need(ID.fullmatch(folder.name), 'unexpected_peer_entry')
        if folder.name not in mentioned and newest(folder) < now - KEEP['peer']:
            chosen['peer'].append(folder.name)
    chosen['peer'].sort()
    return chosen


def names(kind, name, folder):
    return [f'{name}.{part}' for part in PARTS if (folder / f'{name}.{part}').exists()] if kind == 'sessions' else [name]


def finish_interrupted():
    """The rest of a session whose intent already left."""
    for name, parts in sessions().items():
        if 'intent.json' not in parts and (ARCHIVE / 'sessions' / f'{name}.intent.json').exists():
            for item in names('sessions', name, STATE / 'sessions'):
                move(STATE / 'sessions' / item, ARCHIVE / 'sessions' / item)


def prepare_archive():
    for folder in (ARCHIVE, *(ARCHIVE / kind for kind in PLACES)):
        folder.mkdir(mode=0o700, exist_ok=True)
        private(folder, True)
    need(ARCHIVE.stat().st_dev == STATE.stat().st_dev, 'archive_on_another_filesystem')


def destination(kind, item):
    """An id used again keeps both records."""
    target = ARCHIVE / kind / item
    return target if kind == 'sessions' or not os.path.lexists(target) else ARCHIVE / kind / f'{item}.{time.time_ns()}'


def turn():
    """One short stretch with the locks. Returns what is still selected."""
    with coordinator_locks():
        prepare_archive()
        finish_interrupted()
        chosen, end = plan(time.time()), time.monotonic() + TURN
        moved = {kind: 0 for kind in chosen}
        for kind, found in chosen.items():
            while found and time.monotonic() < end:
                name = found.pop()
                for item in names(kind, name, STATE / PLACES[kind]):
                    move(STATE / PLACES[kind] / item, destination(kind, item))
                moved[kind] += 1
        return moved, report(chosen)


def archive():
    total, left = {kind: 0 for kind in PLACES}, None
    for number in range(TURNS):
        try:
            moved, left = turn()
        except ValueError as refusal:
            if str(refusal) != 'busy':
                raise
            time.sleep(PAUSE)  # A busy turn is only a lost turn.
            continue
        for kind, count in moved.items():
            total[kind] += count
        if not any(row['selected'] for row in left.values()):
            break
        time.sleep(PAUSE)
    need(left, 'busy')
    return {kind: {'moved': total[kind], **left[kind]} for kind in PLACES}


def report(chosen):
    return {kind: {'selected': len(found), 'active': sum(1 for _ in (STATE / PLACES[kind]).iterdir())}
            for kind, found in chosen.items()}


def restore(kind, name):
    need(kind in PLACES and ID.fullmatch(name), 'usage')
    with coordinator_locks():
        found = names(kind, name, ARCHIVE / kind)
        need(found and (ARCHIVE / kind / found[0]).exists(), 'not_archived')
        for item in reversed(found):
            move(ARCHIVE / kind / item, STATE / PLACES[kind] / item)
    return {'restored': len(found)}


def main(args):
    need(os.geteuid() == 0, 'root_required')
    if args == ['archive']:
        return archive()
    if args == ['check']:
        with coordinator_locks():
            return report(plan(time.time()))
    need(len(args) == 3 and args[0] == 'restore', 'usage')
    return restore(*args[1:])


if __name__ == '__main__':
    try:
        print(json.dumps(main(sys.argv[1:])))
    except ValueError as refusal:
        print(json.dumps({'refused': str(refusal)}))
        # The next run repeats a busy one; anything else needs attention.
        raise SystemExit(0 if str(refusal) == 'busy' else 1) from None
