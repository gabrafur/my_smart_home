#!/usr/bin/env python3
"""Keep Eva's agent threads apart from the owner's and apply thread retention.

Origin is decided by recorded evidence. On a split checkout, the project
and working folder must agree before a thread is eligible for maintenance.

Evidence, strongest first:
  owner       the owner's explicit classification (private file)
  registry    the Raspberry MCP task broker created the thread
  marker      the first message starts with the provenance line "[origem: eva ...]"
Threads with a weaker hint (ChatGPT remote, raspberry_* clients, "Eva" in the
title) are listed for the owner to confirm and are never moved on a guess.

Retention goes through the Codex app-server (thread/archive, thread/delete),
never by editing files. Eva threads are never archived: the app-server refuses
to resume an archived thread, and the sealed broker continues Eva's tasks by
resuming them. Before a deletion the thread is distilled into the private
ledger and its rollout is kept in a private trash for a few days.

Commands:
  report                    classification, misplaced threads and retention plan
  review                    threads that need the owner's classification
  classify ID eva|user      record the owner's classification
  reconcile [--apply]       move proven Eva threads into the Eva project and
                            owner-classified threads out of it
  retention [--apply]       archive/delete per policy (dry run without --apply)
  approve-deletions         approve the owner's threads currently proposed for deletion
  maintain                  reconcile, retention, report and Eva notices (daily cron)
"""
from __future__ import annotations

import argparse
import base64
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import struct
import sys
import time

ROOT = Path(__file__).resolve().parent.parent
POLICY_PATH = ROOT / 'scripts/eva-threads.policy.json'
DAY_MS = 86_400_000
THREAD_ID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
BROKER_NAME = re.compile(r'^raspberry-task-[0-9a-f]{32}$')
BACKLOG = Path('/srv/smart-home/backlog/BACKLOG.md')
BACKLOG_GLOB = 'eva-maintenance/*/*/BACKLOG.md'
MAX_MESSAGE = 8 * 1024 * 1024


class Refused(Exception):
    pass


def env_path(name: str, default: Path) -> Path:
    value = os.environ.get(name)
    return Path(value) if value else default


def paths() -> dict[str, Path]:
    home = Path.home()
    codex = env_path('EVA_THREADS_CODEX_HOME', home / '.codex')
    return {
        'codex_home': codex,
        'app_server_socket': env_path('EVA_THREADS_APP_SERVER_SOCKET',
                                      codex / 'app-server-control/app-server-control.sock'),
        'claude_projects': env_path('EVA_THREADS_CLAUDE_PROJECTS', home / '.claude/projects'),
        'broker_db': env_path('EVA_THREADS_BROKER_DB',
                              Path('/var/lib/raspberry-mcp-operations/task-control/jobs.sqlite3')),
        'legacy_db': env_path('EVA_THREADS_LEGACY_DB',
                              Path('/var/lib/raspberry-mcp-operations/codex-control/jobs.sqlite3')),
        'state': env_path('EVA_THREADS_STATE', ROOT / '.local-secrets/eva-threads'),
        'backlog': BACKLOG,
        'local_state': env_path('EVA_THREADS_LOCAL_STATE', ROOT / '.local-state'),
        'disk': env_path('EVA_THREADS_DISK', ROOT),
        'spool': env_path('EVA_THREADS_SPOOL', Path('/var/lib/raspberry-eva-notices/spool')),
    }


def load_policy(path: Path = POLICY_PATH) -> dict:
    policy = json.loads(path.read_text(encoding='utf-8'))
    if policy.get('schema') != 'eva-threads-policy-v2':
        raise Refused('policy_schema')
    if policy.get('retention_mode') not in ('report', 'apply'):
        raise Refused('retention_mode')
    if policy['retention']['eva'].get('archive_after_inactive_days') is not None:
        raise Refused('eva_threads_must_not_be_archived')
    re.compile(policy['provenance_marker'])
    return policy


def read_only(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=5)
    connection.row_factory = sqlite3.Row
    return connection


def load_json(path: Path, default: dict) -> dict:
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default


def registry_threads(p: dict[str, Path]) -> set[str]:
    """Threads the MCP broker created. A missing registry is reported, not guessed."""
    found: set[str] = set()
    for key, query in (('broker_db', 'select thread from tasks where thread is not null'),
                       ('legacy_db', "select thread from jobs where thread is not null and intent='create'")):
        if not p[key].exists():
            continue
        with closing(read_only(p[key])) as db:
            try:
                found.update(row[0] for row in db.execute(query))
            except sqlite3.OperationalError:
                continue
    return found


def owner_file(p: dict[str, Path]) -> Path:
    return p['state'] / 'owner-classification.json'


def approvals_file(p: dict[str, Path]) -> Path:
    return p['state'] / 'delete-approvals.json'


def owner_classification(p: dict[str, Path]) -> dict[str, str]:
    data = load_json(owner_file(p), {})
    return {k: v for k, v in data.get('threads', {}).items()
            if THREAD_ID.match(k) and v in ('eva', 'user')}


def delete_approvals(p: dict[str, Path]) -> set[str]:
    return {k for k in load_json(approvals_file(p), {}).get('threads', {}) if THREAD_ID.match(k)}


def backlog_text(p: dict[str, Path]) -> str:
    # Once provisioned, missing or unreadable data must block retention.
    target = p['backlog']
    try:
        target.parent.lstat()
    except FileNotFoundError:
        pass
    else:
        try:
            if target.resolve(strict=True) != target or not target.is_file():
                raise Refused('unsafe_backlog')
            return target.read_text(encoding='utf-8')
        except (OSError, UnicodeError, RuntimeError) as exc:
            raise Refused('unavailable_backlog') from exc
    parts = []
    for path in sorted(p['local_state'].glob(BACKLOG_GLOB)):
        try:
            parts.append(path.read_text(encoding='utf-8', errors='replace'))
        except OSError:
            continue
    return '\n'.join(parts)


def projects(db: sqlite3.Connection, policy: dict, home: Path) -> tuple[dict, dict]:
    rows = list(db.execute('select id, name from projects'))
    isolated = {'eva': 'Raspberry - Eva', 'general': 'Raspberry - Codex'}
    legacy = {'eva': policy['eva_project'], 'general': policy['general_project']}
    relevant = set(isolated.values()) | set(legacy.values())
    matches = [row for row in rows if row['name'] in relevant]
    by_name = {row['name']: row['id'] for row in matches}
    if len(by_name) != len(matches):
        raise Refused('ambiguous_project_name')
    if set(by_name) & set(isolated.values()):
        if set(by_name) != set(isolated.values()):
            raise Refused('incomplete_or_mixed_projects')
        ids = {key: by_name[name] for key, name in isolated.items()}
        roots = {}
        for key, directory in [('eva', 'eva'), ('general', 'docker')]:
            expected = home / 'projetos' / directory
            actual = [r[0] for r in db.execute('select path from project_roots where project_id=?', (ids[key],))]
            if actual != [str(expected)] or not expected.is_dir() or expected.resolve() != expected:
                raise Refused('project_root_mismatch')
            roots[ids[key]] = str(expected)
        return ids, roots
    missing = [n for n in (policy['eva_project'], policy['general_project']) if n not in by_name]
    if missing:
        raise Refused('project_missing:' + ','.join(missing))
    return {key: by_name[name] for key, name in legacy.items()}, {}


def spawn_parents(db: sqlite3.Connection) -> dict[str, str]:
    try:
        return {row[0]: row[1] for row in db.execute('select child_thread_id, parent_thread_id from thread_spawn_edges')}
    except sqlite3.OperationalError:
        return {}


def is_subagent(source: str | None) -> bool:
    return bool(source) and source.startswith('{"subagent"')


def classify(row: sqlite3.Row, ctx: dict) -> tuple[str, str]:
    tid = row['id']
    if is_subagent(row['source']):
        return 'subagent', 'source'
    if tid in ctx['owner']:
        return ctx['owner'][tid], 'owner'
    if tid in ctx['registry']:
        return 'eva', 'registry'
    if ctx['marker'].match(row['first_user_message'] or ''):
        return 'eva', 'marker'
    if BROKER_NAME.match(row['name'] or '') and row['thread_source'] is None:
        return 'eva', 'broker_name'
    # Owner rule (17/12/2026): Eva's threads are the broker's raspberry-task-*
    # threads (or carry another proof above); every other thread is the owner's.
    # Weak hints (ChatGPT client, raspberry_* clients, "Eva" in the title) no
    # longer hold a thread for review.
    return 'user', 'default'


def rollout_file(path: str | None) -> Path | None:
    """The rollout on disk, following Codex's later compression to .zst."""
    if not path:
        return None
    for candidate in (Path(path), Path(path + '.zst')):
        if candidate.is_file():
            return candidate
    return None


def file_bytes(path: Path | None) -> int:
    try:
        return path.stat().st_size if path else 0
    except OSError:
        return 0


def disk_free_percent(path: Path) -> float:
    usage = shutil.disk_usage(path)
    return round(100 * usage.free / usage.total, 1)


def idle_days(updated_at_ms: int | None, now_ms: int) -> float:
    return (now_ms - (updated_at_ms or 0)) / DAY_MS


def retention(row: sqlite3.Row, origin: str, ctx: dict, now_ms: int) -> dict | None:
    """Return the planned action for one thread, or None when it stays as is."""
    rules = ctx['policy']['retention']
    tid = row['id']
    if row['is_pinned'] or tid in ctx['backlog'] or origin == 'review':
        return None
    factor = ctx['pressure_factor']
    idle = idle_days(row['updated_at_ms'], now_ms)
    if origin == 'subagent':
        r = rules['subagent']
        parent = ctx['parents'].get(tid)
        parent_idle = idle_days(ctx['updated'][parent], now_ms) if parent in ctx['updated'] else None
        if idle >= r['delete_after_inactive_days'] * factor and \
                (parent_idle is None or parent_idle >= r['parent_inactive_days']):
            return {'action': 'delete', 'idle_days': int(idle)}
        return None
    if origin == 'eva':
        r = rules['eva']
        if idle >= r['delete_after_inactive_days']:
            return {'action': 'delete', 'idle_days': int(idle), 'distill': True}
        return None
    r = rules['user']
    if not row['archived']:
        if idle >= r['archive_after_inactive_days'] * factor:
            return {'action': 'archive', 'idle_days': int(idle)}
        return None
    if idle >= r['propose_delete_after_inactive_days']:
        if tid in ctx['approvals']:
            return {'action': 'delete', 'idle_days': int(idle), 'approved': True, 'distill': True}
        return {'action': 'propose_delete', 'idle_days': int(idle)}
    return None


def collect(p: dict[str, Path], policy: dict, now_ms: int | None = None) -> dict:
    now_ms = now_ms or int(time.time() * 1000)
    state_db = p['codex_home'] / 'state_5.sqlite'
    free = disk_free_percent(p['disk'])
    ctx = {
        'policy': policy,
        'owner': owner_classification(p),
        'approvals': delete_approvals(p),
        'marker': re.compile(policy['provenance_marker'], re.IGNORECASE),
        'backlog': backlog_text(p),
        'pressure_factor': policy['disk_pressure']['factor']
        if free < policy['disk_pressure']['free_percent_below'] else 1,
    }
    threads = []
    with closing(read_only(state_db)) as db:
        ids, roots = projects(db, policy, p['codex_home'].parent)
        # Imported IDs are new. Never use the personal broker's records as
        # proof of origin or authorization in the isolated account.
        ctx['registry'] = set() if roots else registry_threads(p)
        ctx['parents'] = spawn_parents(db)
        rows = list(db.execute('select * from threads order by created_at_ms'))
        ctx['updated'] = {row['id']: row['updated_at_ms'] for row in rows}
        for row in rows:
            if roots and row['project_id'] not in roots and row['cwd'] not in roots.values():
                continue
            origin, evidence = classify(row, ctx)
            expected = ids['eva'] if origin == 'eva' else ids['general'] if origin == 'user' else None
            if roots and (row['project_id'] not in roots or roots[row['project_id']] != row['cwd']
                          or (expected and expected != row['project_id'])):
                origin, evidence, expected = 'review', 'unconfirmed_split_binding', None
            rollout = rollout_file(row['rollout_path'])
            threads.append({
                'id': row['id'],
                'title': row['name'] or row['title'],
                'origin': origin, 'evidence': evidence,
                'project': 'eva' if row['project_id'] == ids['eva'] else
                           'general' if row['project_id'] == ids['general'] else None,
                'project_id': row['project_id'], 'expected_project_id': expected,
                'archived': bool(row['archived']), 'pinned': bool(row['is_pinned']),
                'originator': row['originator'], 'thread_source': row['thread_source'],
                'created_at_ms': row['created_at_ms'], 'updated_at_ms': row['updated_at_ms'],
                'rollout': str(rollout) if rollout else None,
                'bytes': file_bytes(rollout),
                'retention': retention(row, origin, ctx, now_ms),
                'first_message': (row['first_user_message'] or '')[:300].replace('\n', ' '),
            })
    return {'threads': threads, 'project_ids': ids, 'project_roots': roots, 'disk_free_percent': free,
            'pressure': ctx['pressure_factor'] != 1, 'now_ms': now_ms}


def claude_inventory(p: dict[str, Path]) -> dict:
    sessions = list(p['claude_projects'].glob('*/*.jsonl')) if p['claude_projects'].exists() else []
    oldest = min((s.stat().st_mtime for s in sessions), default=None)
    return {'sessions': len(sessions), 'bytes': sum(s.stat().st_size for s in sessions),
            'oldest_mtime': datetime.fromtimestamp(oldest, timezone.utc).isoformat() if oldest else None,
            'eva_sessions': 0, 'note': 'Eva creates threads only through the MCP broker (Codex).'}


def dir_bytes(path: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path, followlinks=True):
        for name in files:
            try:
                total += (Path(root) / name).stat().st_size
            except OSError:
                pass
    return total


def misplaced_eva(threads: list[dict]) -> list[dict]:
    return [t for t in threads if t['origin'] == 'eva' and t['project_id'] != t['expected_project_id']]


def misplaced_user(threads: list[dict]) -> list[dict]:
    """Owner threads sitting in the Eva project. Only the owner's classification
    moves one; a thread that is the owner's only by default is reported."""
    return [t for t in threads if t['origin'] == 'user' and t['project'] == 'eva']


def summarize(data: dict, p: dict[str, Path], policy: dict) -> dict:
    threads = data['threads']
    count = lambda pred: sum(1 for t in threads if pred(t))
    misplaced = misplaced_eva(threads)
    plan: dict[str, dict] = {}
    for t in threads:
        if t['retention']:
            key = f"{t['origin']}:{t['retention']['action']}"
            entry = plan.setdefault(key, {'threads': 0, 'bytes': 0})
            entry['threads'] += 1
            entry['bytes'] += t['bytes']
    codex = p['codex_home']
    sizes = {name: dir_bytes(codex / name) for name in ('sessions', 'archived_sessions')}
    sizes['thread_history_1.sqlite'] = file_bytes(codex / 'thread_history_1.sqlite')
    return {
        'schema': 'eva-threads-report-v2',
        'generated_at': datetime.fromtimestamp(data['now_ms'] / 1000, timezone.utc).isoformat(),
        'retention_mode': policy['retention_mode'],
        'disk_free_percent': data['disk_free_percent'], 'disk_pressure': data['pressure'],
        'origins': {o: count(lambda t, o=o: t['origin'] == o) for o in ('eva', 'user', 'review', 'subagent')},
        'evidence': {e: count(lambda t, e=e: t['evidence'] == e and t['origin'] == 'eva')
                     for e in ('owner', 'registry', 'marker', 'broker_name')},
        'misplaced_eva': [{'id': t['id'], 'evidence': t['evidence'], 'project': t['project']} for t in misplaced],
        'misplaced_user': [{'id': t['id'], 'evidence': t['evidence'], 'project': t['project']}
                           for t in misplaced_user(threads)],
        'needs_review': count(lambda t: t['origin'] == 'review'),
        'proposed_owner_deletions': count(lambda t: (t['retention'] or {}).get('action') == 'propose_delete'),
        'retention_plan': plan,
        'codex_bytes': sizes,
        'claude': claude_inventory(p),
    }


def private_write(path: Path, text: str) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    tmp = path.with_name(f'.{path.name}.{os.getpid()}.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        handle.write(text)
    os.replace(tmp, path)


def write_json(path: Path, value) -> None:
    private_write(path, json.dumps(value, ensure_ascii=False, indent=1, sort_keys=True) + '\n')


@contextmanager
def state_lock(p: dict[str, Path]):
    """One lock per command; the functions below never take it themselves."""
    p['state'].mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(p['state'] / '.lock', 'w') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def ledger_path(p: dict[str, Path]) -> Path:
    return p['state'] / 'ledger.json'


def update_ledger(p: dict[str, Path], data: dict) -> None:
    """Keep a compact private record of every Eva thread, even after deletion."""
    ledger = load_json(ledger_path(p), {'schema': 'eva-threads-ledger-v1', 'threads': {}, 'deleted': {}})
    ledger.setdefault('deleted', {})
    seen = set()
    for t in data['threads']:
        if t['origin'] != 'eva':
            continue
        seen.add(t['id'])
        entry = ledger['threads'].setdefault(t['id'], {'first_seen_ms': data['now_ms']})
        entry.update({k: t[k] for k in ('title', 'evidence', 'project', 'archived', 'originator',
                                         'created_at_ms', 'updated_at_ms')})
        entry.pop('missing_since_ms', None)
    for tid, entry in ledger['threads'].items():
        if tid not in seen and not entry.get('deleted_at_ms'):
            entry.setdefault('missing_since_ms', data['now_ms'])
    write_json(ledger_path(p), ledger)


def reconcile(p: dict[str, Path], policy: dict, apply: bool) -> dict:
    data = collect(p, policy)
    moves = misplaced_eva(data['threads']) + \
        [t for t in misplaced_user(data['threads']) if t['evidence'] == 'owner']
    result = {'planned': [{'id': t['id'], 'evidence': t['evidence'], 'from': t['project']} for t in moves],
              'moved': [], 'skipped': [], 'applied': apply}
    if not apply:
        return result
    update_ledger(p, data)
    if not moves:
        return result
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    write_json(p['state'] / 'backups' / f'moves-{stamp}.json',
               {'schema': 'eva-threads-move-backup-v1', 'at': stamp,
                'rows': [{'id': t['id'], 'project_id': t['project_id']} for t in moves]})
    # The app-server has no public method to change a thread's project, so the
    # move is a compare-and-set on its state database.
    db = sqlite3.connect(p['codex_home'] / 'state_5.sqlite', timeout=10, isolation_level=None)
    try:
        db.execute('begin immediate')
        for t in moves:
            cursor = db.execute('update threads set project_id=? where id=? and project_id is ?',
                                (t['expected_project_id'], t['id'], t['project_id']))
            (result['moved'] if cursor.rowcount == 1 else result['skipped']).append(t['id'])
        db.execute('commit')
    except Exception:
        db.execute('rollback')
        raise
    finally:
        db.close()
    return result


class AppServer:
    """Minimal JSON-RPC client for the Codex app-server WebSocket on a Unix socket."""

    def __init__(self, path: Path, timeout: float = 20):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(timeout)
        self.sock.connect(str(path))
        self.buffer = b''
        self.next_id = 0
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall(('GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n'
                           f'Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n'
                           'Sec-WebSocket-Version: 13\r\n\r\n').encode())
        while b'\r\n\r\n' not in self.buffer:
            self._fill()
        head, self.buffer = self.buffer.split(b'\r\n\r\n', 1)
        if not head.startswith(b'HTTP/1.1 101'):
            raise Refused('app_server_handshake')
        self.call('initialize', {'clientInfo': {'name': 'raspberry_eva_threads', 'version': '2.0.0'},
                                 'capabilities': {'experimentalApi': True}})
        self._send({'jsonrpc': '2.0', 'method': 'initialized', 'params': {}})

    def _fill(self) -> None:
        chunk = self.sock.recv(65536)
        if not chunk:
            raise Refused('app_server_closed')
        self.buffer += chunk

    def _take(self, n: int) -> bytes:
        while len(self.buffer) < n:
            self._fill()
        out, self.buffer = self.buffer[:n], self.buffer[n:]
        return out

    def _frame(self, opcode: int, data: bytes) -> None:
        n, mask = len(data), os.urandom(4)
        if n < 126:
            head = bytes([0x80 | opcode, 0x80 | n])
        elif n < 65536:
            head = bytes([0x80 | opcode, 0x80 | 126]) + struct.pack('>H', n)
        else:
            head = bytes([0x80 | opcode, 0x80 | 127]) + struct.pack('>Q', n)
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _send(self, value: dict) -> None:
        self._frame(0x1, json.dumps(value).encode())

    def _receive(self) -> dict:
        message = b''
        while True:
            first, second = self._take(2)
            n = second & 0x7f
            if n == 126:
                n = struct.unpack('>H', self._take(2))[0]
            elif n == 127:
                n = struct.unpack('>Q', self._take(8))[0]
            if n > MAX_MESSAGE:
                raise Refused('app_server_message_too_large')
            data = self._take(n)
            opcode = first & 0x0f
            if opcode == 0x9:
                self._frame(0xA, data)
                continue
            if opcode == 0x8:
                raise Refused('app_server_closed')
            if opcode == 0xA:
                continue
            message += data
            if first & 0x80:
                return json.loads(message)

    def call(self, method: str, params: dict) -> dict:
        self.next_id += 1
        request_id = self.next_id
        self._send({'jsonrpc': '2.0', 'id': request_id, 'method': method, 'params': params})
        while True:
            reply = self._receive()
            if reply.get('id') == request_id:
                if 'error' in reply:
                    raise RpcError(reply['error'].get('message', ''))
                return reply.get('result') or {}

    def close(self) -> None:
        self.sock.close()


class RpcError(Exception):
    pass


def last_answer(p: dict[str, Path], tid: str) -> str | None:
    path = p['codex_home'] / 'thread_history_1.sqlite'
    if not path.exists():
        return None
    with closing(read_only(path)) as db:
        try:
            row = db.execute("select item_json from thread_items where thread_id=? and item_type='agentMessage' "
                             'order by rollout_ordinal desc limit 1', (tid,)).fetchone()
        except sqlite3.OperationalError:
            return None
    if not row:
        return None
    return (json.loads(row[0]).get('text') or '')[:1500]


def distill(p: dict[str, Path], ledger: dict, thread: dict, now_ms: int) -> None:
    """Record what a thread was about and how it ended before it is deleted."""
    ledger['deleted'][thread['id']] = {
        'origin': thread['origin'], 'title': thread['title'], 'project': thread['project'],
        'created_at_ms': thread['created_at_ms'], 'updated_at_ms': thread['updated_at_ms'],
        'first_message': thread['first_message'], 'last_answer': last_answer(p, thread['id']),
        'deleted_at_ms': now_ms,
    }
    if thread['id'] in ledger['threads']:
        ledger['threads'][thread['id']]['deleted_at_ms'] = now_ms


def to_trash(p: dict[str, Path], thread: dict, now_ms: int) -> str | None:
    if not thread['rollout']:
        return None
    source = Path(thread['rollout'])
    day = datetime.fromtimestamp(now_ms / 1000, timezone.utc).strftime('%Y%m%d')
    target = p['state'] / 'trash' / day / f"{thread['id']}{''.join(source.suffixes[-2:])}"
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    for parent in (p['state'] / 'trash', target.parent):
        os.chmod(parent, 0o700)
    shutil.copy2(source, target)
    os.chmod(target, 0o600)
    return str(target)


def purge_trash(p: dict[str, Path], keep_days: int, now_ms: int) -> list[str]:
    removed = []
    trash = p['state'] / 'trash'
    if not trash.exists():
        return removed
    for day in sorted(trash.iterdir()):
        try:
            stamp = datetime.strptime(day.name, '%Y%m%d').replace(tzinfo=timezone.utc).timestamp() * 1000
        except ValueError:
            continue
        if now_ms - stamp >= keep_days * DAY_MS:
            shutil.rmtree(day)
            removed.append(day.name)
    return removed


def reclaim(p: dict[str, Path]) -> dict:
    """Return freed pages to the disk; the Codex databases use incremental auto-vacuum."""
    result = {}
    for name in ('state_5.sqlite', 'thread_history_1.sqlite'):
        path = p['codex_home'] / name
        if not path.exists():
            continue
        before = file_bytes(path)
        try:
            with closing(sqlite3.connect(path, timeout=10)) as db:
                if db.execute('pragma auto_vacuum').fetchone()[0] != 2:
                    result[name] = 'not_incremental'
                    continue
                db.execute('pragma incremental_vacuum').fetchall()
            result[name] = before - file_bytes(path)
        except sqlite3.OperationalError as error:
            result[name] = f'busy:{error}'
    return result


def apply_retention(p: dict[str, Path], policy: dict, apply: bool, connect=None) -> dict:
    data = collect(p, policy)
    actions = [t for t in data['threads'] if t['retention'] and t['retention']['action'] in ('archive', 'delete')]
    actions.sort(key=lambda t: (t['retention']['action'] != 'delete', t['updated_at_ms'] or 0))
    limit = policy['limits']['max_actions_per_run']
    result = {'mode': policy['retention_mode'], 'applied': False,
              'planned': {a: sum(1 for t in actions if t['retention']['action'] == a) for a in ('archive', 'delete')},
              'archived': [], 'deleted': [], 'failed': [], 'deferred': max(0, len(actions) - limit)}
    if not apply or policy['retention_mode'] != 'apply':
        return result
    result['applied'] = True
    ledger = load_json(ledger_path(p), {'schema': 'eva-threads-ledger-v1', 'threads': {}, 'deleted': {}})
    ledger.setdefault('deleted', {})
    client = (connect or (lambda: AppServer(p['app_server_socket'])))()
    try:
        for thread in actions[:limit]:
            tid, action = thread['id'], thread['retention']['action']
            try:
                current = client.call('thread/read', {'threadId': tid, 'includeTurns': False}).get('thread')
                if not isinstance(current, dict):
                    result['failed'].append({'id': tid, 'reason': 'thread_unconfirmed'})
                    continue
                if data['project_roots'] and (
                    current.get('id') != tid or current.get('projectId') != thread['project_id']
                    or current.get('cwd') != data['project_roots'][thread['project_id']]
                    or current.get('ephemeral') is not False
                ):
                    result['failed'].append({'id': tid, 'reason': 'project_binding_unconfirmed'})
                    continue
                status = current.get('status')
                status = status.get('type') if isinstance(status, dict) else None
                if status not in ('notLoaded', 'idle'):
                    result['failed'].append({'id': tid, 'reason': f'status_{status}'})
                    continue
                if action == 'archive':
                    client.call('thread/archive', {'threadId': tid})
                    result['archived'].append(tid)
                    continue
                distill(p, ledger, thread, data['now_ms'])
                write_json(ledger_path(p), ledger)
                trash = to_trash(p, thread, data['now_ms'])
                client.call('thread/delete', {'threadId': tid})
                ledger['deleted'][tid]['trash'] = trash
                result['deleted'].append(tid)
            except (RpcError, OSError) as error:
                if action == 'delete' and tid not in result['deleted']:
                    ledger['deleted'].pop(tid, None)
                    ledger['threads'].get(tid, {}).pop('deleted_at_ms', None)
                result['failed'].append({'id': tid, 'reason': type(error).__name__ + ':' + str(error)[:160]})
    finally:
        client.close()
        write_json(ledger_path(p), ledger)
    if result['deleted']:
        result['reclaimed_bytes'] = reclaim(p)
    result['trash_purged'] = purge_trash(p, policy['trash_days'], data['now_ms'])
    return result


RULES_NOTICE = 'eva_private_thread_rules'
PROPOSALS_NOTICE = 'eva_private_thread_deletion_proposals'
RULES_TEXT = (
    'Antes de criar uma tarefa, procure trabalho existente no MCP do Raspberry. '
    'Use só metadados até confirmar o vínculo com o recibo do chat ou o incidente autorizado e sua revisão. '
    'Exija esse vínculo para continuar, consultar conteúdo ou devolver resumo sem dados privados. '
    'Antes de criar por incidente e revisão, exija reserva exclusiva comum aos Dots e ao Duet. '
    'Só o vencedor confirmado pode criar uma vez. Reuse uma tarefa já vinculada. Sem garantia, pare. '
    'Antes de consultar status ou resultado, mesmo após timeout, comprove o vínculo original. '
    'Recusa, revogação ou dúvida não permitem troca de provedor. '
    'Sem chat, registre no histórico privado do incidente e use a fila de avisos operacionais privados. '
    'No Duet, use Claude Code pessoal com consentimento, ferramentas de tarefa e cliente WSL autorizado. '
    'Use duet_task_create, duet_task_continue, duet_task_status e duet_task_result com os recibos originais. '
    'Se faltarem ferramentas ou cliente, encerre a rota e avalie a reserva. Nos Dots, use o Codex. A reserva só vale para conversa, uma vez, com autorização de ambos, '
    'cota esgotada ou indisponibilidade e prova de que o pedido não foi executado. Sem consentimento, pare. '
    'Mantenha o provedor e o perfil de origem para trabalho protegido e os dois revisores do Node-RED. '
    'Regras exclusivas da rota Codex a seguir. '
    'Pare se a consulta for inconclusiva, o envio estiver revogado ou o projeto isolado divergir. '
    'Para um pedido novo sem tarefa existente, use codex_task_create uma única vez. '
    'Não abra tarefas pelo Codex nativo do aplicativo nem peça ao proprietário para colar mensagens. '
    'Continue na mesma tarefa com codex_task_send e o task_id do recibo. Em notLoaded, prossiga '
    'somente se o MCP confirmar a retomada registrada com nova admissão. '
    'Em entrega incerta, exija o vínculo com a origem antes de chamar codex_task_status, que pode devolver o resumo. Sem vínculo, pare. Preserve operation_id e não reenvie. '
    'Se a thread deixou de existir, informe a ausência. Uma substituição exige novo pedido. '
    'Consulte docs/EVA_THREADS.md para a política de retenção.')


def notice_path(p: dict[str, Path], name: str) -> Path:
    return p['spool'] / f'{name}.json'


def publish_notice(p: dict[str, Path], name: str, title: str, message: str, now_ms: int) -> None:
    """Closed JSON notice in the private spool the MCP collector relays to Eva."""
    created = datetime.fromtimestamp(now_ms / 1000, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    body = json.dumps({'schema_version': 1, 'notification_id': name, 'title': title[:200],
                       'message': message[:6000], 'created_at': created}, ensure_ascii=False)
    target = notice_path(p, name)
    tmp = target.with_name(f'.{name}.{os.getpid()}.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
    # The collector reads the spool through its group; a restrictive umask must not hide it.
    os.fchmod(fd, 0o640)
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        handle.write(body)
    os.replace(tmp, target)


def retire_notice(p: dict[str, Path], name: str) -> bool:
    try:
        notice_path(p, name).unlink()
        return True
    except FileNotFoundError:
        return False


def sync_notices(p: dict[str, Path], policy: dict, data: dict) -> dict:
    """Tell Eva the thread rule for a week, and raise owner deletion proposals while any exist."""
    if not p['spool'].is_dir():
        return {'status': 'spool_missing'}
    state_path = p['state'] / 'notices.json'
    state = load_json(state_path, {'schema': 'eva-threads-notices-v1'})
    now_ms, result = data['now_ms'], {}
    rules_hash = hashlib.sha256(RULES_TEXT.encode('utf-8')).hexdigest()
    if 'rules_published_ms' not in state or state.get('rules_hash') != rules_hash:
        publish_notice(p, RULES_NOTICE, 'Regra de threads da Eva no Raspberry', RULES_TEXT, now_ms)
        state['rules_published_ms'] = now_ms
        state['rules_hash'] = rules_hash
        result['rules'] = 'published'
    elif now_ms - state['rules_published_ms'] >= policy['notices']['rules_days'] * DAY_MS:
        result['rules'] = 'retired' if retire_notice(p, RULES_NOTICE) else 'gone'
    proposed = [t for t in data['threads'] if (t['retention'] or {}).get('action') == 'propose_delete']
    if proposed:
        ids = sorted(t['id'] for t in proposed)
        if state.get('proposals') != ids:
            titles = '; '.join((t['title'] or t['id'])[:60] for t in proposed[:20])
            publish_notice(p, PROPOSALS_NOTICE, f'{len(ids)} threads do proprietario propostas para apagar',
                           f'Threads do proprietario arquivadas e sem atividade ha mais de '
                           f"{policy['retention']['user']['propose_delete_after_inactive_days']} dias: {titles}. "
                           'Pergunte ao proprietario. Se ele aprovar, rode no Raspberry '
                           '`python3 -I scripts/eva-threads.py approve-deletions`; a manutencao diaria apaga '
                           'depois de um resumo privado.', now_ms)
            state['proposals'] = ids
        result['proposals'] = len(ids)
    elif state.pop('proposals', None) is not None:
        retire_notice(p, PROPOSALS_NOTICE)
        result['proposals'] = 'retired'
    write_json(state_path, state)
    return result


def cmd_classify(p: dict[str, Path], tid: str, origin: str) -> dict:
    if not THREAD_ID.match(tid) or origin not in ('eva', 'user'):
        raise Refused('invalid_classification')
    data = load_json(owner_file(p), {'schema': 'eva-threads-owner-classification-v1', 'threads': {}})
    data['threads'][tid] = origin
    write_json(owner_file(p), data)
    return {'id': tid, 'origin': origin}


def approve_deletions(p: dict[str, Path], policy: dict) -> dict:
    data = collect(p, policy)
    proposed = [t for t in data['threads'] if (t['retention'] or {}).get('action') == 'propose_delete']
    approvals = load_json(approvals_file(p), {'schema': 'eva-threads-delete-approvals-v1', 'threads': {}})
    for t in proposed:
        approvals['threads'][t['id']] = data['now_ms']
    write_json(approvals_file(p), approvals)
    return {'approved': len(proposed)}


def report(p: dict[str, Path], policy: dict) -> dict:
    data = collect(p, policy)
    summary = summarize(data, p, policy)
    write_json(p['state'] / 'report-latest.json', summary)
    write_json(p['state'] / 'retention-plan.json',
               [{'id': t['id'], 'origin': t['origin'], 'title': t['title'], **t['retention']}
                for t in data['threads'] if t['retention']])
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='command', required=True)
    for name in ('report', 'review', 'approve-deletions', 'maintain'):
        sub.add_parser(name)
    c = sub.add_parser('classify')
    c.add_argument('thread_id')
    c.add_argument('origin', choices=('eva', 'user'))
    for name in ('reconcile', 'retention'):
        sub.add_parser(name).add_argument('--apply', action='store_true')
    args = parser.parse_args(argv)
    p = paths()
    try:
        policy = load_policy()
        with state_lock(p):
            if args.command == 'report':
                out = report(p, policy)
            elif args.command == 'review':
                data = collect(p, policy)
                out = [{k: t[k] for k in ('id', 'title', 'evidence', 'project', 'archived', 'originator',
                                          'created_at_ms', 'first_message')}
                       for t in data['threads'] if t['origin'] == 'review']
            elif args.command == 'classify':
                out = cmd_classify(p, args.thread_id, args.origin)
            elif args.command == 'approve-deletions':
                out = approve_deletions(p, policy)
            elif args.command == 'reconcile':
                out = reconcile(p, policy, args.apply)
            elif args.command == 'retention':
                out = apply_retention(p, policy, args.apply)
            else:
                out = {'reconcile': reconcile(p, policy, True),
                       'retention': apply_retention(p, policy, True)}
                out['report'] = report(p, policy)
                out['notices'] = sync_notices(p, policy, collect(p, policy))
                write_json(p['state'] / 'maintain-last.json', out)
    except Refused as error:
        print(json.dumps({'status': 'refused', 'reason': str(error)}))
        return 2
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())
