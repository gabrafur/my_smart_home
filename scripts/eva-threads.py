#!/usr/bin/env python3
"""Keep Eva's agent threads apart from the owner's and report thread retention.

Origin is decided by recorded evidence, never by the thread's working folder:
every thread keeps cwd /mnt/data/docker so it inherits AGENTS.md, CLAUDE.md and
the versioned memory exactly like the owner's own threads.

Evidence, strongest first:
  owner       the owner's explicit classification (private file)
  registry    the Raspberry MCP task broker created the thread
  marker      the first message starts with the provenance line "[origem: eva ...]"
Threads with a weaker hint (ChatGPT remote, raspberry_* clients, "Eva" in the
title) are listed for the owner to confirm and are never moved on a guess.

Commands (all read-only unless --apply is given to reconcile):
  report                 classification, misplaced threads and retention plan
  review                 threads that need the owner's classification
  classify ID eva|user   record the owner's classification
  reconcile [--apply]    move proven Eva threads into the Eva project

Retention is report-only in this version: nothing is archived or deleted.
"""
from __future__ import annotations

import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import sys
import time

ROOT = Path(__file__).resolve().parent.parent
POLICY_PATH = ROOT / 'scripts/eva-threads.policy.json'
DAY_MS = 86_400_000
THREAD_ID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
BROKER_NAME = re.compile(r'^raspberry-task-[0-9a-f]{32}$')
BACKLOG_GLOB = 'eva-maintenance/*/*/BACKLOG.md'


class Refused(Exception):
    pass


def env_path(name: str, default: Path) -> Path:
    value = os.environ.get(name)
    return Path(value) if value else default


def paths() -> dict[str, Path]:
    home = Path.home()
    return {
        'codex_home': env_path('EVA_THREADS_CODEX_HOME', home / '.codex'),
        'claude_projects': env_path('EVA_THREADS_CLAUDE_PROJECTS', home / '.claude/projects'),
        'broker_db': env_path('EVA_THREADS_BROKER_DB',
                              Path('/var/lib/raspberry-mcp-operations/task-control/jobs.sqlite3')),
        'legacy_db': env_path('EVA_THREADS_LEGACY_DB',
                              Path('/var/lib/raspberry-mcp-operations/codex-control/jobs.sqlite3')),
        'state': env_path('EVA_THREADS_STATE', ROOT / '.local-secrets/eva-threads'),
        'local_state': env_path('EVA_THREADS_LOCAL_STATE', ROOT / '.local-state'),
        'disk': env_path('EVA_THREADS_DISK', ROOT),
    }


def load_policy(path: Path = POLICY_PATH) -> dict:
    policy = json.loads(path.read_text(encoding='utf-8'))
    if policy.get('schema') != 'eva-threads-policy-v1':
        raise Refused('policy_schema')
    if policy.get('retention_mode') != 'report':
        raise Refused('retention_mode_must_be_report')
    re.compile(policy['provenance_marker'])
    return policy


def read_only(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=5)
    connection.row_factory = sqlite3.Row
    return connection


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


def owner_classification(p: dict[str, Path]) -> dict[str, str]:
    path = owner_file(p)
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding='utf-8'))
    return {k: v for k, v in data.get('threads', {}).items()
            if THREAD_ID.match(k) and v in ('eva', 'user')}


def backlog_text(p: dict[str, Path]) -> str:
    parts = []
    for path in sorted(p['local_state'].glob(BACKLOG_GLOB)):
        try:
            parts.append(path.read_text(encoding='utf-8', errors='replace'))
        except OSError:
            continue
    return '\n'.join(parts)


def projects(db: sqlite3.Connection, policy: dict) -> dict[str, str]:
    by_name = {row['name']: row['id'] for row in db.execute('select id, name from projects')}
    missing = [n for n in (policy['eva_project'], policy['general_project']) if n not in by_name]
    if missing:
        raise Refused('project_missing:' + ','.join(missing))
    return {'eva': by_name[policy['eva_project']], 'general': by_name[policy['general_project']]}


def is_subagent(source: str | None) -> bool:
    return bool(source) and source.startswith('{"subagent"')


def hint(row: sqlite3.Row, policy: dict) -> str | None:
    originator = row['originator'] or ''
    if originator in policy['review_originators']:
        return 'originator:' + originator
    title = (row['name'] or row['title'] or '')
    if re.search(r'\beva\b', title, re.IGNORECASE):
        return 'title_mentions_eva'
    return None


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
    found = hint(row, ctx['policy'])
    if found:
        return 'review', found
    return 'user', 'default'


def rollout_bytes(path: str | None) -> int:
    """Size of a rollout, following Codex's later compression to .zst."""
    if not path:
        return 0
    for candidate in (Path(path), Path(path + '.zst')):
        try:
            return candidate.stat().st_size
        except OSError:
            continue
    return 0


def disk_free_percent(path: Path) -> float:
    usage = shutil.disk_usage(path)
    return round(100 * usage.free / usage.total, 1)


def retention(row: sqlite3.Row, origin: str, ctx: dict, now_ms: int) -> dict | None:
    """Return the planned action for one thread, or None when it stays as is."""
    rules = ctx['policy']['retention']
    tid = row['id']
    if row['is_pinned'] or tid in ctx['backlog']:
        return None
    factor = ctx['pressure_factor']
    if origin == 'subagent':
        origin_rules = rules['subagent']
    elif origin in ('eva', 'user'):
        origin_rules = rules[origin]
    else:
        return None
    if not row['archived']:
        days = origin_rules.get('archive_after_inactive_days')
        if days is None:
            return None
        idle = (now_ms - (row['updated_at_ms'] or 0)) / DAY_MS
        if idle >= days * factor:
            return {'action': 'archive', 'idle_days': int(idle)}
        return None
    archived_ms = (row['archived_at'] or 0) * 1000
    age = (now_ms - archived_ms) / DAY_MS
    if origin_rules.get('delete_after_archived_days') is not None and age >= origin_rules['delete_after_archived_days']:
        return {'action': 'delete', 'archived_days': int(age),
                'requires': 'distillation' if origin_rules.get('requires_distillation') else None}
    if origin_rules.get('propose_delete_after_archived_days') is not None and \
            age >= origin_rules['propose_delete_after_archived_days']:
        return {'action': 'propose_delete', 'archived_days': int(age), 'requires': 'owner_approval'}
    return None


def collect(p: dict[str, Path], policy: dict, now_ms: int | None = None) -> dict:
    now_ms = now_ms or int(time.time() * 1000)
    state_db = p['codex_home'] / 'state_5.sqlite'
    free = disk_free_percent(p['disk'])
    ctx = {
        'policy': policy,
        'owner': owner_classification(p),
        'registry': registry_threads(p),
        'marker': re.compile(policy['provenance_marker'], re.IGNORECASE),
        'backlog': backlog_text(p),
        'pressure_factor': policy['disk_pressure']['archive_factor']
        if free < policy['disk_pressure']['free_percent_below'] else 1,
    }
    threads = []
    with closing(read_only(state_db)) as db:
        ids = projects(db, policy)
        for row in db.execute('select * from threads order by created_at_ms'):
            origin, evidence = classify(row, ctx)
            if origin == 'eva':
                expected = ids['eva']
            elif origin == 'user':
                expected = ids['general']
            else:
                expected = None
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
                'bytes': rollout_bytes(row['rollout_path']),
                'retention': retention(row, origin, ctx, now_ms),
                'first_message': (row['first_user_message'] or '')[:160].replace('\n', ' '),
            })
    return {'threads': threads, 'project_ids': ids, 'disk_free_percent': free,
            'pressure': ctx['pressure_factor'] != 1, 'now_ms': now_ms}


def claude_inventory(p: dict[str, Path]) -> dict:
    sessions = list(p['claude_projects'].glob('*/*.jsonl')) if p['claude_projects'].exists() else []
    oldest = min((s.stat().st_mtime for s in sessions), default=None)
    return {'sessions': len(sessions), 'bytes': sum(s.stat().st_size for s in sessions),
            'oldest_mtime': datetime.fromtimestamp(oldest, timezone.utc).isoformat() if oldest else None,
            'eva_sessions': 0, 'note': 'Eva creates threads only through the MCP broker (Codex).'}


def summarize(data: dict, p: dict[str, Path]) -> dict:
    threads = data['threads']
    count = lambda pred: sum(1 for t in threads if pred(t))
    misplaced = [t for t in threads if t['origin'] == 'eva' and t['project_id'] != t['expected_project_id']]
    plan: dict[str, dict] = {}
    for t in threads:
        if t['retention']:
            key = f"{t['origin']}:{t['retention']['action']}"
            entry = plan.setdefault(key, {'threads': 0, 'bytes': 0})
            entry['threads'] += 1
            entry['bytes'] += t['bytes']
    codex = p['codex_home']
    sizes = {name: dir_bytes(codex / name) for name in ('sessions', 'archived_sessions')}
    sizes['thread_history_1.sqlite'] = rollout_bytes(str(codex / 'thread_history_1.sqlite'))
    return {
        'schema': 'eva-threads-report-v1',
        'generated_at': datetime.fromtimestamp(data['now_ms'] / 1000, timezone.utc).isoformat(),
        'retention_mode': 'report',
        'disk_free_percent': data['disk_free_percent'], 'disk_pressure': data['pressure'],
        'origins': {o: count(lambda t, o=o: t['origin'] == o) for o in ('eva', 'user', 'review', 'subagent')},
        'evidence': {e: count(lambda t, e=e: t['evidence'] == e and t['origin'] == 'eva')
                     for e in ('owner', 'registry', 'marker', 'broker_name')},
        'misplaced_eva': [{'id': t['id'], 'evidence': t['evidence'], 'project': t['project']} for t in misplaced],
        'needs_review': count(lambda t: t['origin'] == 'review'),
        'retention_plan': plan,
        'codex_bytes': sizes,
        'claude': claude_inventory(p),
    }


def dir_bytes(path: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path, followlinks=True):
        for name in files:
            try:
                total += (Path(root) / name).stat().st_size
            except OSError:
                pass
    return total


def private_write(path: Path, text: str) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    tmp = path.with_name(f'.{path.name}.{os.getpid()}.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        handle.write(text)
    os.replace(tmp, path)


@contextmanager
def state_lock(p: dict[str, Path]):
    p['state'].mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(p['state'] / '.lock', 'w') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def update_ledger(p: dict[str, Path], data: dict) -> None:
    """Keep a compact private record of every Eva thread, even after deletion."""
    path = p['state'] / 'ledger.json'
    ledger = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {'schema': 'eva-threads-ledger-v1', 'threads': {}}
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
        if tid not in seen:
            entry.setdefault('missing_since_ms', data['now_ms'])
    private_write(path, json.dumps(ledger, ensure_ascii=False, indent=1, sort_keys=True) + '\n')


def reconcile(p: dict[str, Path], policy: dict, apply: bool) -> dict:
    data = collect(p, policy)
    moves = [t for t in data['threads'] if t['origin'] == 'eva' and t['project_id'] != t['expected_project_id']]
    result = {'planned': [{'id': t['id'], 'evidence': t['evidence'], 'from': t['project']} for t in moves],
              'moved': [], 'skipped': [], 'applied': apply}
    if not apply:
        return result
    with state_lock(p):
        update_ledger(p, data)
        if not moves:
            return result
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        backup = {'schema': 'eva-threads-move-backup-v1', 'at': stamp,
                  'rows': [{'id': t['id'], 'project_id': t['project_id']} for t in moves]}
        private_write(p['state'] / 'backups' / f'moves-{stamp}.json', json.dumps(backup, indent=1) + '\n')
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


def cmd_classify(p: dict[str, Path], tid: str, origin: str) -> dict:
    if not THREAD_ID.match(tid) or origin not in ('eva', 'user'):
        raise Refused('invalid_classification')
    with state_lock(p):
        path = owner_file(p)
        data = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {
            'schema': 'eva-threads-owner-classification-v1', 'threads': {}}
        data['threads'][tid] = origin
        private_write(path, json.dumps(data, indent=1, sort_keys=True) + '\n')
    return {'id': tid, 'origin': origin}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('report')
    sub.add_parser('review')
    c = sub.add_parser('classify')
    c.add_argument('thread_id')
    c.add_argument('origin', choices=('eva', 'user'))
    r = sub.add_parser('reconcile')
    r.add_argument('--apply', action='store_true')
    args = parser.parse_args(argv)
    p = paths()
    try:
        policy = load_policy()
        if args.command == 'report':
            data = collect(p, policy)
            report = summarize(data, p)
            with state_lock(p):
                private_write(p['state'] / 'report-latest.json', json.dumps(report, indent=1) + '\n')
                private_write(p['state'] / 'retention-plan.json', json.dumps(
                    [{'id': t['id'], 'origin': t['origin'], **t['retention']} for t in data['threads'] if t['retention']],
                    indent=1) + '\n')
            out = report
        elif args.command == 'review':
            data = collect(p, policy)
            out = [{k: t[k] for k in ('id', 'title', 'evidence', 'project', 'archived', 'originator',
                                      'created_at_ms', 'first_message')}
                   for t in data['threads'] if t['origin'] == 'review']
        elif args.command == 'classify':
            out = cmd_classify(p, args.thread_id, args.origin)
        else:
            out = reconcile(p, policy, args.apply)
    except Refused as error:
        print(json.dumps({'status': 'refused', 'reason': str(error)}))
        return 2
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())
