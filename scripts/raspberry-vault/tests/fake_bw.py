"""Deterministic stand-in for the Bitwarden CLI used by the tests.

State lives in $FAKE_BW_STORE (JSON). $FAKE_BW_FAIL (JSON file) can inject
failures: {"edit": [true, false]} fails the first edit call and passes the next.
"""
import base64
import json
import os
import sys
import uuid

STORE = os.environ['FAKE_BW_STORE']
MASTER = 'correct horse battery staple'


def load():
    with open(STORE) as f:
        return json.load(f)


def save(state):
    with open(STORE, 'w') as f:
        json.dump(state, f)


def out(success, data=None, message=None, raw=False):
    if raw:
        if success:
            print(data)
            return 0
        print(message, file=sys.stderr)
        return 1
    print(json.dumps({'success': success, 'data': data, 'message': message}))
    return 0 if success else 1


def inject(kind):
    path = os.environ.get('FAKE_BW_FAIL')
    if not path or not os.path.exists(path):
        return False
    with open(path) as f:
        plan = json.load(f)
    seq = plan.get(kind) or []
    if not seq:
        return False
    fail = seq.pop(0)
    with open(path, 'w') as f:
        json.dump(plan, f)
    return fail


def main(argv):
    raw = '--raw' in argv
    args = [a for a in argv if a not in ('--raw', '--response', '--nointeraction')]
    state = load()
    state.setdefault('calls', []).append(args[:2])
    save(state)
    unlocked = state.get('session') and os.environ.get('BW_SESSION') == state['session']
    cmd = args[0]
    if cmd == 'status':
        status = 'unauthenticated' if not state.get('logged_in') else ('unlocked' if unlocked else 'locked')
        return out(True, {'object': 'template', 'template': {'status': status, 'lastSync': None}})
    if cmd == 'unlock':
        if os.environ.get(args[args.index('--passwordenv') + 1]) != MASTER:
            return out(False, message='Invalid master password.', raw=True)
        state['session'] = 'sess-' + uuid.uuid4().hex
        save(state)
        return out(True, state['session'], raw=True)
    if cmd == 'lock':
        state['session'] = None
        save(state)
        return out(True, {'object': 'message'})
    if not state.get('logged_in'):
        return out(False, message='You are not logged in.', raw=raw)
    if not unlocked:
        return out(False, message='Vault is locked.', raw=raw)
    if cmd == 'sync':
        if inject('sync'):
            return out(False, message='Simulated sync failure.')
        return out(True, {'object': 'message'})
    if cmd == 'list':
        rows = state[args[1]]
        if '--search' in args:
            q = args[args.index('--search') + 1].lower()
            rows = [r for r in rows if q in r.get('name', '').lower()]
        return out(True, {'object': 'list', 'data': rows})
    if cmd == 'get' and args[1] == 'item':
        for item in state['items']:
            if item['id'] == args[2]:
                return out(True, item)
        return out(False, message='Not found.')
    if cmd == 'delete':
        table = 'items' if args[1] == 'item' else 'folders'
        before = len(state[table])
        state[table] = [r for r in state[table] if r['id'] != args[2]]
        if args[1] == 'folder':
            for item in state['items']:
                if item.get('folderId') == args[2]:
                    item['folderId'] = None
        save(state)
        return out(len(state[table]) < before, {'object': 'message'}, None if len(state[table]) < before else 'Not found.')
    if cmd in ('create', 'edit'):
        kind = args[1]
        obj = json.loads(base64.b64decode(args[-1]))
        table = 'items' if kind == 'item' else 'folders'
        if cmd == 'edit' and inject('edit'):
            return out(False, message='Simulated server error.')
        if cmd == 'create':
            obj['id'] = str(uuid.uuid4())
            state[table].append(obj)
        else:
            for i, row in enumerate(state[table]):
                if row['id'] == args[2]:
                    obj['id'] = row['id']
                    for keep in ('attachments', 'passwordHistory'):
                        if keep in row:
                            obj[keep] = row[keep]
                    state[table][i] = obj
                    break
            else:
                return out(False, message='Not found.')
        state['rev'] = state.get('rev', 0) + 1
        obj['revisionDate'] = 'rev-%d' % state['rev']
        save(state)
        return out(True, obj)
    return out(False, message='unsupported')


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
