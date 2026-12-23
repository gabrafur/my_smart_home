"""Bounded, independent monitoring of the native Events SQLite archive and of the journal copy."""

import ast
from contextlib import closing
import fcntl
import json
import os
from pathlib import Path
import pwd
import sqlite3
import stat
from statistics import median
import subprocess
import time


EVENTS = Path('/var/lib/raspberry-mcp-events/events.sqlite3')
WRITER = Path('/usr/local/lib/raspberry-mcp-events')
STATE = Path('/var/lib/raspberry-events-archive-watch')
DAY = 86_400
INTERVAL = 900
MAX_STATE_BYTES = 256 * 1024
JOURNAL = Path('/var/lib/raspberry-journal-archive/status.json')
KINDS = ('capacity', 'growth', 'slow_growth', 'stall', 'regression', 'measurement')


def writer_limit(path, name):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1
            or info.st_mode & 0o022 or not 0 < info.st_size <= 128 * 1024):
        raise ValueError('writer_policy_unavailable')
    assignments = [node.value for node in ast.parse(path.read_bytes()).body
                   if isinstance(node, ast.Assign) and len(node.targets) == 1
                   and isinstance(node.targets[0], ast.Name) and node.targets[0].id == name]
    if len(assignments) != 1 or not isinstance(assignments[0], ast.Constant):
        raise ValueError('writer_policy_unavailable')
    value = assignments[0].value
    if type(value) is not int or not 1 <= value <= 131_072:
        raise ValueError('writer_policy_unavailable')
    return value


def collect(db_path, writer, now, owner):
    info = db_path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != owner or info.st_nlink != 1
            or stat.S_IMODE(info.st_mode) != 0o600):
        raise ValueError('archive_source_unsafe')
    # max_page_count is connection-local. A read-only connection returns its own
    # default, so read the fixed policy constants without importing writer code.
    row_limit = writer_limit(writer / 'source_timing.py', 'MAX_ARCHIVE_EVENTS')
    page_limit = writer_limit(writer / 'registry.py', 'MAX_DATABASE_PAGES')
    deadline = time.monotonic() + 0.4
    with closing(sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True, timeout=0.2)) as db:
        db.set_progress_handler(lambda: time.monotonic() > deadline, 1000)
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        rows, stamped, first, last = db.execute('SELECT count(*), count(retired_at), min(retired_at), max(retired_at) FROM event_archive').fetchone()
        pages = db.execute('PRAGMA page_count').fetchone()[0]
        free = db.execute('PRAGMA freelist_count').fetchone()[0]
        page_size = db.execute('PRAGMA page_size').fetchone()[0]
        archived_days = [0] * 8
        for day, count in db.execute('SELECT cast((? - retired_at)/? AS integer), count(*) FROM event_archive '
                                     'WHERE retired_at > ? AND retired_at <= ? GROUP BY 1', (now, DAY, now - 8 * DAY, now)):
            archived_days[day] = count
        backlog = db.execute('''SELECT count(*) FROM events e WHERE created < ?
            AND NOT EXISTS (SELECT 1 FROM dispatch d WHERE d.event=e.id)
            AND NOT EXISTS (SELECT 1 FROM delivery_members m JOIN dispatch d
              ON d.subscription=m.subscription AND d.event=m.batch WHERE m.event=e.id AND d.state='uncertain')''',
                             (now - 3 * DAY,)).fetchone()[0]
    latest = db_path.lstat()
    identity = [info.st_dev, info.st_ino]
    if identity != [latest.st_dev, latest.st_ino] or not (rows == stamped and 0 <= free <= pages and pages > 0
            and page_size in (512, 1024, 2048, 4096, 8192, 16384, 32768, 65536)
            and (rows == 0 or (type(first) in (int, float) and type(last) in (int, float)
                               and 0 < first <= last <= now + 120))):
        raise ValueError('archive_measurement_invalid')
    return dict(at=now, database=identity, rows=rows, row_limit=row_limit, pages=pages, free=free,
                page_limit=page_limit, page_size=page_size, archive_last=last, backlog=backlog,
                recent_rows=archived_days[0], historical_rows=archived_days[1:] if first and first <= now - 8 * DAY else [])


def default_state():
    return dict(schema_version=1, history=[], incidents={}, pending={}, observation=None, row_peak=None, database=None)


def load_state(path):
    try:
        with path.open('rb') as handle:
            data = handle.read(MAX_STATE_BYTES + 1)
    except FileNotFoundError:
        return default_state()
    if len(data) > MAX_STATE_BYTES:
        raise ValueError('archive_watch_state_oversize')
    value = json.loads(data)
    if type(value) is not dict or set(value) != set(default_state()) or value['schema_version'] != 1:
        raise ValueError('archive_watch_state_invalid')
    return value


def store_state(path, value):
    data = json.dumps(value, allow_nan=False, separators=(',', ':')).encode() + b'\n'
    if len(data) > MAX_STATE_BYTES:
        raise ValueError('archive_watch_state_oversize')
    temporary = path.with_suffix('.tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)
    fd = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def page_rate(history, sample):
    points = [sample['pages'] - sample['free']]
    for day in range(1, 5):
        target = sample['at'] - day * DAY
        near = min(history, key=lambda entry: abs(entry[0] - target), default=None)
        if near is None or abs(near[0] - target) > 2 * INTERVAL:
            return None, None
        points.append(near[1])
    recent, *previous = (max(0, first - second) for first, second in zip(points, points[1:]))
    return recent, median(previous)


def conditions(state, sample):
    now = sample['at']
    used = sample['pages'] - sample['free']
    recent_rows = sample['recent_rows']
    row_baseline = median(sample['historical_rows']) if sample['historical_rows'] else None
    recent_pages, page_baseline = page_rate(state['history'], sample)
    row_ratio = sample['rows'] / sample['row_limit']
    page_ratio = used / sample['page_limit']
    near = max(row_ratio, page_ratio)
    free_at_ceiling = sample['pages'] >= sample['page_limit'] and sample['free'] > 0
    growth = (row_baseline is not None and recent_rows >= max(2 * row_baseline, row_baseline + 24)
              or page_baseline is not None and recent_pages >= max(2 * page_baseline, page_baseline + 32))
    burst = (row_baseline is not None and recent_rows >= max(4 * row_baseline, row_baseline + 160)
             or page_baseline is not None and recent_pages >= max(4 * page_baseline, page_baseline + 128))
    opening_facts = state['pending'].get('growth', {}).get('facts', {})
    rows_clear = (opening_facts.get('row_baseline') is None if row_baseline is None
                  else recent_rows <= max(1.4 * row_baseline, row_baseline + 12))
    pages_clear = (opening_facts.get('page_baseline') is None if page_baseline is None
                   else recent_pages <= max(1.4 * page_baseline, page_baseline + 16))
    growth_clear = (row_baseline is not None or page_baseline is not None) and rows_clear and pages_clear
    slow_growth = row_baseline is not None and row_baseline >= 24 and recent_rows <= min(0.45 * row_baseline, row_baseline - 24)
    slow_clear = row_baseline is not None and recent_rows >= max(0.65 * row_baseline, row_baseline - 12)
    before_limit = (row_baseline is not None and row_baseline > 0
                    and sample['row_limit'] - sample['rows'] <= 7 * row_baseline
                    or page_baseline is not None and page_baseline > 0
                    and sample['page_limit'] - used <= 7 * page_baseline)
    data = {key: sample[key] for key in ('rows', 'row_limit', 'pages', 'free', 'page_limit', 'backlog')}
    data.update(recent_rows=recent_rows, row_baseline=row_baseline, used=used, prior_peak=state['row_peak'], burst=burst,
                recent_pages=recent_pages, page_baseline=page_baseline)
    capacity = 2 if near >= 1 else 1 if near >= 0.8 or free_at_ceiling or before_limit else 0
    stall = sample['backlog'] > 0 and (now - (sample['archive_last'] or 0)) >= 2 * DAY
    return data, {
        'capacity': (capacity, near <= 0.7 and not free_at_ceiling and not before_limit, 0),
        'growth': (int(growth), growth_clear, 0 if burst else 6 * 3600),
        'slow_growth': (int(slow_growth), slow_clear, 12 * 3600),
        'stall': (int(stall), not stall, INTERVAL),
        'regression': (int(sample['rows'] < (state['row_peak'] or 0)), sample['rows'] >= (state['row_peak'] or 0), INTERVAL),
        'measurement': (0, True, INTERVAL),
    }


def update_incident(state, name, level, clear, confirmation, now, facts):
    entry = state['incidents'].setdefault(name, dict(level=0, candidate=None, since=now))
    target = level if level > entry['level'] else (0 if clear and not level else None)
    if target == entry['level']:
        target = None
    if target != entry['candidate']:
        entry.update(candidate=target, since=now)
    wait = confirmation if target else INTERVAL
    if target is None or now - entry['since'] < wait:
        return
    entry.update(level=target, candidate=None, since=now)
    state['pending'].pop(name, None)
    if target:
        state['pending'][name] = dict(kind=name, at=now, severity='critical' if target == 2 else 'warning',
                                      audience='owner', facts=facts, delivery='pending', attempts=0)


def evaluate(state, now, sample=None, error=None):
    prior = state['observation']
    if prior and now < prior['at']:
        raise ValueError('archive_watch_clock_regressed')
    if sample is None:
        for name, entry in state['incidents'].items():
            if name in KINDS and name != 'measurement':
                entry.update(candidate=None, since=now)
        state['observation'] = dict(at=now, state='unknown', reason=error, signals={'measurement': 1})
        update_incident(state, 'measurement', 1, False, INTERVAL, now, {})
        return
    identity_changed = state['database'] not in (None, sample['database'])
    if identity_changed:
        # Incidents and queued notices describe the retired database identity.
        state['history'] = []
        state['row_peak'] = None
        for name in KINDS:
            state['incidents'].pop(name, None)
            state['pending'].pop(name, None)
    state['database'] = sample['database']
    facts, decisions = conditions(state, sample)
    if identity_changed:
        decisions['measurement'] = (1, False, 0)
    for name in KINDS:
        update_incident(state, name, *decisions[name], now, facts)
    state['row_peak'] = max(sample['rows'], state['row_peak'] or 0)
    state['history'] = [point for point in state['history'][-768:] if point[0] >= now - 8 * DAY]
    if not state['history'] or now - state['history'][-1][0] >= INTERVAL - 60:
        state['history'].append([now, facts['used']])
    state['observation'] = dict(at=now, state='observed', facts=facts, signals={k: v[0] for k, v in decisions.items()},
                                **{k: sample[k] for k in ('page_size', 'archive_last')})


def journal_status(path, owner=0):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != owner or info.st_nlink != 1
            or info.st_mode & 0o022 or not 0 < info.st_size <= 4096):
        raise ValueError('journal_status_unavailable')
    value = json.loads(path.read_bytes())
    if (type(value) is not dict or type(value.get('state')) is not str
            or any(type(value.get(key)) is not int or value[key] < 0 for key in ('used', 'limit')) or not value['limit']
            or type(value.get('captured_at')) not in (int, type(None))):
        raise ValueError('journal_status_unavailable')
    return value


def evaluate_journal(state, now, status):
    # The copy finishes with success even when it keeps nothing, so systemd shows no failure.
    if status is None:
        facts, capacity, clear, stall = dict(used=None, limit=None, idle_seconds=None), 0, False, True
    else:
        captured_at = status['captured_at']
        full = status['state'] == 'skipped_archive_at_capacity'
        ratio = status['used'] / status['limit']
        capacity, clear = 2 if full else 1 if ratio >= 0.8 else 0, not full and ratio <= 0.7
        stall = not full and (captured_at is None or now - captured_at > 3600)
        facts = dict(used=status['used'], limit=status['limit'],
                     idle_seconds=None if captured_at is None else max(0, now - captured_at))
    update_incident(state, 'journal_capacity', capacity, clear, 0, now, facts)
    update_incident(state, 'journal_stall', int(stall), not stall, INTERVAL, now, facts)
    state['observation']['signals'].update(journal_capacity=capacity, journal_stall=int(stall))
    state['observation']['journal'] = facts


def run():
    path = STATE / 'state.json'
    with (STATE / 'watch.lock').open('ab') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = load_state(path)
        now = int(time.time())
        try:
            sample = collect(EVENTS, WRITER, now, pwd.getpwnam('raspberry-mcp-events').pw_uid)
        except (OSError, ValueError, SyntaxError, sqlite3.Error):
            evaluate(state, now, error='archive_measurement_unavailable')
        else:
            evaluate(state, now, sample)
        try:
            journal = journal_status(JOURNAL)
        except (OSError, ValueError):
            journal = None
        evaluate_journal(state, now, journal)
        store_state(path, state)
        if os.environ.get('ARCHIVE_WATCH_DELIVERY') == 'enabled':
            dispatch(path, state)
        print(json.dumps(dict(observation=state['observation'], incidents={k: v['level'] for k, v in state['incidents'].items()},
                              delivery={k: v['delivery'] for k, v in state['pending'].items()}), allow_nan=False))


def dispatch(path, state):
    # A safety alert never persists a HA notification or creates an Events task.
    # Preserve the intent before calling HA. Lost outcomes never replay.
    for notice in state['pending'].values():
        if notice['delivery'] != 'pending':
            continue
        minimum_level = 2 if notice['severity'] == 'critical' else 1
        if state['observation']['signals'].get(notice['kind'], 0) < minimum_level:
            continue
        notice['delivery'] = 'uncertain'
        notice['attempts'] += 1
        store_state(path, state)
        try:
            result = subprocess.run(['/usr/bin/node', '--jitless', '--no-expose-wasm', str(Path(__file__).with_name('deliver.mjs'))],
                                    input=json.dumps(notice), text=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=6)
        except (OSError, subprocess.TimeoutExpired):
            continue
        if result.returncode == 0:
            notice['delivery'] = 'home_assistant_accepted'
        elif result.returncode == 2 and notice['attempts'] < 3:
            notice['delivery'] = 'pending'
        elif result.returncode == 2:
            notice['delivery'] = 'not_sent'
        store_state(path, state)


if __name__ == '__main__':
    run()
