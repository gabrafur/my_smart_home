"""Read-only incident chain for Eva: event -> task -> completion -> verification under one incident ID.

One request per socket connection (systemd Accept=yes). Opens two existing stores read-only and never
writes, retries or sends anything:
  - the MCP event registry (Home Assistant notification events: object_id, revision, phase, time; task
    terminal events), retained rows and the archive;
  - the task-control job store (tasks, sends, audit with the authenticated incident binding, results).

Link basis, strongest first: `authenticated_incident_binding` (audit row incident_binding_v1:<object>:<revision>
written by the adapter before the send), then `identity_recipe` (task_key eva-workspace-<object prefix 32>, send id =
revision suffix 32). Verification is passive: the notification's `removed` event after the task completed means the
condition resolved after the work; it does not prove the task caused it.

The task answer is the one the task-control filter already released (no links, IPs or secrets). Its summary is split
into cause / changed / evidence / pending when it uses the labels from .codex/instructions/eva-threads.md.
"""
import datetime
import json
import re
import sqlite3
import sys
import time

EVENTS_DB = '/var/lib/raspberry-mcp-events/events.sqlite3'
JOBS_DB = '/var/lib/raspberry-mcp-operations/task-control/jobs.sqlite3'
TOOL = 'incident_chain_read'
OBJECT = re.compile(r'[0-9a-f]{64}')
OPERATION = re.compile(r'[0-9a-f]{32}')
WINDOWS = (24, 72, 168)
MAX_PAGE = 20
TASK_PREFIX = 'eva-workspace-'
BINDING = re.compile(r'incident_binding_v1:([0-9a-f]{64}):([0-9a-f]{64})')
# Labels of the task summary (pt-BR and en); value runs until the next label.
LABELS = {'cause': r'causa|cause', 'changed': r'mudou|mudan[çc]a|changed?', 'evidence': r'evid[êe]ncia|evidence',
          'pending': r'pend[êe]ncia|pending'}
LABEL_RE = re.compile(r'(?i)\b(%s)\s*:' % '|'.join(LABELS.values()))
TEXT_LIMIT = 1200


class Refused(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Refused(reason)


def iso(ts):
    return None if ts is None else datetime.datetime.fromtimestamp(float(ts), datetime.timezone.utc).isoformat(timespec='seconds')


def stamp(value):
    """Event `timestamp` (ISO or epoch) -> epoch seconds."""
    if isinstance(value, (int, float)):
        return float(value) / (1000 if value > 1e11 else 1)
    if isinstance(value, str):
        try:
            parsed = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
            return parsed.timestamp() if parsed.tzinfo else None
        except ValueError:
            return float(value) if re.fullmatch(r'\d{9,13}(\.\d+)?', value) else None
    return None


def connect(path):
    db = sqlite3.connect('file:%s?mode=ro' % path, uri=True, timeout=3)
    db.execute('PRAGMA query_only=1')
    return db


def report(summary):
    """Split a labelled summary into fields; unlabelled text stays whole as free text."""
    if not isinstance(summary, str) or not summary.strip():
        return {'format': 'absent', 'cause': None, 'changed': None, 'evidence': None, 'pending': None}
    text = summary[:TEXT_LIMIT]
    marks = list(LABEL_RE.finditer(text))
    out = {'format': 'labelled' if marks else 'free_text', 'cause': None, 'changed': None, 'evidence': None, 'pending': None}
    for i, mark in enumerate(marks):
        key = next(k for k, pattern in LABELS.items() if re.fullmatch(pattern, mark.group(1), re.I))
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        value = text[mark.end():end].strip(' ;.\n\t') or None
        out[key] = value if out[key] is None else out[key]
    return out


# ---------------------------------------------------------------- loading

def load_events(db, since):
    """object_id -> {'phases': [(at, phase, revision)], ...}; terminal events by operation_id."""
    objects, terminals = {}, {}
    for table in ('events', 'event_archive'):
        for topic, body, created in db.execute('SELECT topic, body, created FROM %s WHERE created >= ? '
                                               "AND topic IN ('ha_notification','task_terminal')" % table, (since,)):
            try:
                envelope = json.loads(body)
                data = envelope.get('data') or {}
            except (ValueError, AttributeError):
                continue
            at = stamp(envelope.get('timestamp')) or created
            if topic == 'ha_notification' and OBJECT.fullmatch(str(data.get('object_id', ''))):
                objects.setdefault(data['object_id'], []).append((at, str(data.get('phase'))[:16], str(data.get('revision', ''))))
            elif topic == 'task_terminal' and OPERATION.fullmatch(str(data.get('operation_id', ''))):
                terminals[data['operation_id']] = {'terminal_state': str(data.get('terminal_state'))[:32], 'at': at}
    for rows in objects.values():
        rows.sort()
    return objects, terminals


def load_jobs(db, since):
    tasks = {tid: {'task_key': key, 'created': created} for tid, key, created in
             db.execute('SELECT id, task_key, created FROM tasks WHERE updated >= ? OR created >= ?', (since, since))}
    sends = {}
    for sid, task, state, created, updated, result in db.execute(
            'SELECT id, task, state, created, updated, result FROM sends WHERE updated >= ? OR created >= ?', (since, since)):
        try:
            value = json.loads(result) if result else {}
        except ValueError:
            value = {}
        sends[sid] = {'task': task, 'state': state, 'created': created, 'updated': updated,
                      'result': value if isinstance(value, dict) else {}}
    bindings = {}
    for sid, state in db.execute("SELECT id, state FROM audit WHERE state LIKE 'incident_binding_v1:%'"):
        match = BINDING.fullmatch(state)
        if match:
            bindings[sid] = (match.group(1), match.group(2))
    return tasks, sends, bindings


# ---------------------------------------------------------------- joining

def link(objects, tasks, sends, bindings):
    """object_id -> [(send_id, basis)] using the authenticated binding first, then the identity recipe."""
    chains = {}
    for sid, (obj, revision) in bindings.items():
        if sid in sends:
            chains.setdefault(obj, {})[sid] = ('authenticated_incident_binding', revision)
    by_prefix = {obj[:32]: obj for obj in objects}
    revisions = {rev[-32:]: (obj, rev) for obj, rows in objects.items() for _, _, rev in rows if len(rev) >= 32}
    for sid, send in sends.items():
        if any(sid in v for v in chains.values()):
            continue
        task = tasks.get(send['task'])
        if sid in revisions:
            obj, rev = revisions[sid]
            chains.setdefault(obj, {})[sid] = ('identity_recipe', rev)
        elif task and task['task_key'].startswith(TASK_PREFIX) and task['task_key'][len(TASK_PREFIX):] in by_prefix:
            chains.setdefault(by_prefix[task['task_key'][len(TASK_PREFIX):]], {})[sid] = ('identity_recipe_task_only', None)
    return chains


def send_row(sid, basis, revision, send, task, terminal):
    result = send['result']
    answer = result.get('answer') if isinstance(result.get('answer'), dict) else None
    completed = result.get('completed_at')
    return {'operation_id': sid, 'link_basis': basis, 'revision_matched': revision is not None,
            'task_kind': 'eva_workspace' if task and task['task_key'].startswith(TASK_PREFIX) else 'other',
            'sent_at': iso(send['created']), 'send_state': send['state'],
            'terminal_state': (terminal or {}).get('terminal_state') or result.get('operation_state'),
            'completed_at': iso(completed) if isinstance(completed, (int, float)) else None,
            'answer_withheld': result.get('answer_withheld') if isinstance(result.get('answer_withheld'), bool) else None,
            'answer': None if not answer else {'state': str(answer.get('state'))[:32],
                                               'summary': str(answer.get('summary') or '')[:TEXT_LIMIT] or None,
                                               'next_step': str(answer.get('next_step') or '')[:300] or None,
                                               'report': report(answer.get('summary'))}}


def verify(phases, sends):
    """Passive: did the notification go away after the last completion?"""
    removed = [at for at, phase, _ in phases if phase == 'removed']
    last_phase = phases[-1][1] if phases else None
    done = [s for s in sends if s['completed_at']]
    if not done:
        return {'state': 'no_completion_yet', 'at': None, 'basis': 'task_not_completed'}
    completed = max(stamp(s['completed_at']) for s in done)
    after = [at for at in removed if at >= completed]
    if after and last_phase == 'removed':
        return {'state': 'resolved_after_completion', 'at': iso(min(after)), 'basis': 'ha_notification_removed_event'}
    if removed and last_phase == 'removed':
        return {'state': 'resolved_before_completion', 'at': iso(max(removed)), 'basis': 'ha_notification_removed_event'}
    if last_phase in ('added', 'updated'):
        return {'state': 'still_open', 'at': iso(phases[-1][0]), 'basis': 'last_retained_notification_event'}
    return {'state': 'unknown', 'at': None, 'basis': 'no_retained_notification_event'}


def build(objects, terminals, tasks, sends, bindings):
    out = []
    for obj, linked in link(objects, tasks, sends, bindings).items():
        phases = objects.get(obj, [])
        rows = [send_row(sid, basis, rev, sends[sid], tasks.get(sends[sid]['task']), terminals.get(sid))
                for sid, (basis, rev) in sorted(linked.items(), key=lambda kv: sends[kv[0]]['created'])]
        last = rows[-1] if rows else {}
        out.append({
            'incident_id': obj,
            'event': {'first_seen_at': iso(phases[0][0]) if phases else None, 'last_phase': phases[-1][1] if phases else None,
                      'last_event_at': iso(phases[-1][0]) if phases else None,
                      'phases': [{'phase': p, 'at': iso(at), 'revision': rev[:16] or None} for at, p, rev in phases[-20:]],
                      'retained': bool(phases)},
            'sends': rows,
            'outcome': {'task_state': last.get('terminal_state'), 'answer_state': (last.get('answer') or {}).get('state'),
                        'report': (last.get('answer') or {}).get('report')},
            'verification': verify(phases, rows),
            'sort_at': max([sends[s]['updated'] for s in linked] + [phases[-1][0] if phases else 0]),
        })
    out.sort(key=lambda c: -c['sort_at'])
    for c in out:
        c.pop('sort_at')
    return out


def handle(request, events_db=EVENTS_DB, jobs_db=JOBS_DB, clock=time.time):
    now = clock()
    base = {'source': 'read_only_event_registry_and_task_store', 'observed_at': iso(now), 'automatic_retry': False,
            'coverage': ['retained_events_and_archive_only', 'link_proves_origin_not_cause',
                         'verification_is_notification_removal_not_functional_proof', 'answer_is_the_released_task_reply']}
    try:
        need(type(request) is dict and set(request) == {'name', 'arguments'} and request['name'] == TOOL, 'request_refused')
        args = request['arguments']
        need(type(args) is dict and args.get('host') == 'raspberry'
             and set(args) <= {'host', 'incident_id', 'operation_id', 'window_hours', 'offset', 'page_size'}, 'parameters_refused')
        need(args.get('incident_id') is None or (type(args['incident_id']) is str and OBJECT.fullmatch(args['incident_id'])), 'parameters_refused')
        need(args.get('operation_id') is None or (type(args['operation_id']) is str and OPERATION.fullmatch(args['operation_id'])), 'parameters_refused')
        need(args.get('window_hours') is None or args['window_hours'] in WINDOWS, 'parameters_refused')
        need(args.get('offset') is None or (type(args['offset']) is int and 0 <= args['offset'] <= 1000), 'parameters_refused')
        need(args.get('page_size') is None or (type(args['page_size']) is int and 1 <= args['page_size'] <= MAX_PAGE), 'parameters_refused')
    except Refused as error:
        return dict(base, state='refused', reason=str(error))
    hours = args.get('window_hours') or 72
    since = now - hours * 3600
    try:
        ev, jb = connect(events_db), connect(jobs_db)
        objects, terminals = load_events(ev, since)
        tasks, sends, bindings = load_jobs(jb, since)
    except sqlite3.Error:
        return dict(base, state='unknown', collection_error='store_unavailable', window_hours=hours)
    chains = build(objects, terminals, tasks, sends, bindings)
    if args.get('incident_id'):
        chains = [c for c in chains if c['incident_id'] == args['incident_id']]
    if args.get('operation_id'):
        chains = [c for c in chains if any(s['operation_id'] == args['operation_id'] for s in c['sends'])]
    offset, size = args.get('offset') or 0, args.get('page_size') or 10
    page = chains[offset:offset + size]
    return dict(base, state='observed', window_hours=hours, total=len(chains), offset=offset,
                next_offset=offset + size if offset + size < len(chains) else None, chains=page,
                unlinked_notifications=sum(1 for o in objects if o not in {c['incident_id'] for c in chains}))


def main():
    raw = sys.stdin.buffer.readline(4097)
    try:
        need(0 < len(raw) <= 4096 and raw.endswith(b'\n'), 'request_refused')
        result = handle(json.loads(raw))
    except (Refused, ValueError) as error:
        result = {'state': 'refused', 'reason': str(error) if isinstance(error, Refused) else 'request_refused', 'automatic_retry': False}
    except Exception:
        result = {'state': 'unknown', 'collection_error': 'broker_failure', 'automatic_retry': False}
    sys.stdout.write(json.dumps(result, sort_keys=True, ensure_ascii=False) + '\n')
    sys.stdout.flush()


if __name__ == '__main__':
    main()
