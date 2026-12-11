"""Raspberry vault broker: keeps the Bitwarden session in memory and performs
narrow, audited credential operations. No operation returns a secret.

Two Unix sockets, both checked with SO_PEERCRED:
  client socket: operations requested through the MCP frontend (tunnel user);
  admin socket:  unlock/lock/status for the owner terminal, plus the local secrets that the owner's
                 own git/ssh and gh read from the vault (only items pinned by root in broker.json).
"""
import hashlib
import json
import os
import secrets
import shutil
import socket
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bw_cli import Bw, BwError  # noqa: E402
import cdp_browser  # noqa: E402

ITEM_TYPES = {1: 'login', 2: 'secure_note', 3: 'card', 4: 'identity', 5: 'ssh_key',
              6: 'bank_account', 7: 'drivers_license', 8: 'passport'}
ALLOWED_HOSTS_FIELD = 'vault_broker_allowed_hosts'
PENDING_FIELD = 'rotation_pending'
PENDING_ID_FIELD = 'rotation_pending_id'
SPECIAL_DEFAULT = '!@#$%^&*-_=+?'
MAX_SEARCH = 25
TEST_PREFIX = 'ZZ Teste Cofre Raspberry'
MAX_MOVES = 200
PLAN_TTL = 900
# Owner terminal only: kinds of existing secrets that can be imported and read back locally.
LOCAL_KINDS = {'ssh_private_key': 5, 'token': 1}
MAX_SECRET = 16384


class OpError(Exception):
    def __init__(self, code, **details):
        super().__init__(code)
        self.code = code
        self.details = details


def now():
    return time.time()


def iso(ts):
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(ts)) if ts else None


def need_str(value, name, limit=200, empty=False):
    if not isinstance(value, str) or len(value) > limit or (not empty and not value.strip()) \
            or any(ord(c) < 32 for c in value):
        raise OpError('invalid_argument', field=name)
    return value


def norm_host(host):
    host = (host or '').lower().rstrip('.')
    return host[4:] if host.startswith('www.') else host


def uri_host(uri):
    if not isinstance(uri, str) or not uri:
        return ''
    if '://' not in uri:
        uri = 'https://' + uri
    try:
        return norm_host(urlsplit(uri).hostname)
    except ValueError:
        return ''


def host_matches(host, allowed):
    host = norm_host(host)
    return any(host == a or host.endswith('.' + a) for a in allowed if a)


def generate_password(policy):
    policy = policy or {}
    length = policy.get('length', 24)
    if not isinstance(length, int) or not 8 <= length <= 128:
        raise OpError('invalid_argument', field='policy.length')
    special = policy.get('special_chars', SPECIAL_DEFAULT)
    need_str(special, 'policy.special_chars', 64, empty=True)
    exclude = set(policy.get('exclude_chars', '') or '')
    classes = []
    for key, chars in (('lowercase', 'abcdefghijkmnopqrstuvwxyz'), ('uppercase', 'ABCDEFGHJKLMNPQRSTUVWXYZ'),
                       ('digits', '23456789'), ('special', special)):
        if policy.get(key, True):
            chars = ''.join(c for c in chars if c not in exclude)
            if chars:
                classes.append(chars)
    if not classes or len(classes) > length:
        raise OpError('invalid_argument', field='policy')
    rng = secrets.SystemRandom()
    chars = [rng.choice(c) for c in classes]
    alphabet = ''.join(classes)
    chars += [rng.choice(alphabet) for _ in range(length - len(chars))]
    rng.shuffle(chars)
    return ''.join(chars)


def field_value(item, name):
    for f in item.get('fields') or []:
        if f.get('name') == name:
            return f.get('value')
    return None


def without_fields(item, names):
    item['fields'] = [f for f in (item.get('fields') or []) if f.get('name') not in names]
    return item


def allowed_hosts(item):
    hosts = [uri_host(u.get('uri')) for u in (item.get('login') or {}).get('uris') or []]
    extra = field_value(item, ALLOWED_HOSTS_FIELD) or ''
    hosts += [norm_host(h.strip()) for h in extra.split(',')]
    return sorted({h for h in hosts if h})


class Ledger:
    """Idempotency and rotation records. Never stores secrets."""

    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.Lock()
        try:
            self.data = json.loads(self.path.read_text())
        except (OSError, ValueError):
            self.data = {'requests': {}, 'rotations': {}}

    def save(self):
        tmp = self.path.with_suffix('.tmp')
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'w') as out:
            json.dump(self.data, out, sort_keys=True)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, self.path)

    def request(self, key):
        return self.data['requests'].get(key)

    def record(self, key, value):
        with self.lock:
            self.data['requests'][key] = dict(value, at=iso(now()))
            self.save()

    def rotation(self, rid):
        return self.data['rotations'].get(rid)

    def set_rotation(self, rid, **changes):
        with self.lock:
            rec = self.data['rotations'].setdefault(rid, {})
            rec.update(changes, updated_at=iso(now()))
            self.save()
            return dict(rec)


PAUSERS = ('home_assistant', 'chatgpt', 'claude', 'owner')
# Client socket callers, told apart by SO_PEERCRED: the ChatGPT tunnel or the Claude edge.
CALLERS = ('chatgpt', 'claude')


class SessionStore:
    """Keeps the Bitwarden session key across restarts when the owner chose "never lock" (05/12/2026).

    Only the session key is kept, never the master password. The file is 0600 and owned by the broker
    account, next to the CLI data it unlocks. A pause marker keeps a paused vault paused after a restart.
    """

    def __init__(self, directory):
        self.key_path = Path(directory) / 'session.key'
        self.pause_path = Path(directory) / 'paused.json'

    @staticmethod
    def _write(path, text):
        tmp = path.with_name('.' + path.name + '.tmp')
        if tmp.exists():
            tmp.unlink()
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)

    def save_key(self, key):
        self._write(self.key_path, key)

    def load_key(self):
        try:
            key = self.key_path.read_text().strip()
        except OSError:
            return None
        return key if len(key) >= 16 and '\n' not in key else None

    def has_key(self):
        return self.key_path.exists()

    def drop_key(self):
        self.key_path.unlink(missing_ok=True)

    def pause(self, by):
        self._write(self.pause_path, json.dumps({'by': by, 'at': iso(now())}))

    def paused(self):
        try:
            data = json.loads(self.pause_path.read_text())
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) and data.get('by') in PAUSERS else None

    def unpause(self):
        self.pause_path.unlink(missing_ok=True)


class Session:
    """idle/absolute of 0 disable the automatic lock (owner decision of 05/12/2026)."""

    def __init__(self, idle, absolute):
        self.generation = 0
        self.idle, self.absolute = idle, absolute
        self.key = None
        self.unlocked_at = self.last_used = 0
        self.expired_reason = None
        self.locked_by = None
        self.resumable = False
        self.lock = threading.Lock()

    def set(self, key):
        with self.lock:
            self.generation += 1
            self.key, self.unlocked_at, self.last_used, self.expired_reason = key, now(), now(), None
            self.locked_by, self.resumable = None, False

    def clear(self, reason=None, by=None, resumable=False):
        with self.lock:
            self.generation += 1
            self.key = None
            self.expired_reason = reason
            self.locked_by, self.resumable = by, resumable

    def expired(self):
        t = now()
        if self.key and self.idle and t - self.last_used > self.idle:
            return 'idle_timeout'
        if self.key and self.absolute and t - self.unlocked_at > self.absolute:
            return 'max_age'
        return None

    def use(self):
        reason = self.expired()
        if reason:
            self.clear(reason)
        if not self.key:
            if self.expired_reason == 'paused':
                raise OpError('vault_locked', locked_by=self.locked_by)
            raise OpError('session_expired' if self.expired_reason else 'vault_locked',
                          reason=self.expired_reason)
        self.last_used = now()
        return self.key

    def describe(self):
        if not self.key:
            out = {'unlocked': False, 'expired_reason': self.expired_reason}
            if self.locked_by:
                out.update(locked_by=self.locked_by, resumable=self.resumable)
            return out
        return {'unlocked': True, 'unlocked_at': iso(self.unlocked_at),
                'idle_lock_at': iso(self.last_used + self.idle) if self.idle else None,
                'max_age_lock_at': iso(self.unlocked_at + self.absolute) if self.absolute else None}


class Vault:
    def __init__(self, bw, ledger, session):
        self.bw, self.ledger, self.session = bw, ledger, session
        self.search_snapshots = []
        self.plans = {}
        self.op_lock = threading.RLock()

    # --- helpers -------------------------------------------------------------
    def _call(self, fn, *args):
        key = self.session.use()
        try:
            return fn(key, *args)
        except BwError as exc:
            if exc.code in ('vault_locked', 'session_expired', 'vault_unauthenticated'):
                self.session.clear(exc.code)
            raise OpError(exc.code, **exc.details) from None

    def folders(self):
        return {f['id']: f['name'] for f in self._call(self.bw.list_folders) if f.get('id')}

    def folder_id(self, name, create=False):
        need_str(name, 'folder', 120)
        matches = [fid for fid, fname in self.folders().items() if fname == name]
        if len(matches) > 1:
            raise OpError('folder_ambiguous', stage='resolve_folder')
        if matches:
            return matches[0], False
        if not create:
            raise OpError('folder_not_found', stage='resolve_folder')
        created = self._call(self.bw.create, 'folder', {'name': name})
        if not isinstance(created, dict) or not created.get('id') or created.get('name') != name:
            raise OpError('verification_failed', stage='create_folder', folder_effect='unconfirmed')
        return created['id'], True

    def item(self, item_id):
        need_str(item_id, 'item_id', 64)
        return self._call(self.bw.get_item, item_id)

    def edit_item(self, item):
        self._call(self.bw.edit, 'item', item['id'], item)
        return self.item(item['id'])

    def change_folder(self, item, fid):
        """The CLI may fail after the server committed. Reconcile without another write."""
        expected = dict(item, folderId=fid)
        write_error = None
        try:
            self._call(self.bw.edit, 'item', item['id'], expected)
        except OpError as exc:
            write_error = exc
        try:
            self._call(self.bw.sync, True)
            after = self.item(item['id'])
        except OpError as exc:
            exc.details.update(effect='unconfirmed')
            if exc.details.get('stage') == 'read_item':
                exc.details['stage'] = 'verify_read'
            if write_error:
                exc.details['write_error'] = write_error.details
            raise

        def content(row):
            return {k: v for k, v in row.items() if k != 'revisionDate'}

        if content(after) != content(expected):
            effect = 'original_state_verified' if content(after) == content(item) else 'verification_mismatch'
            if write_error:
                write_error.details['effect'] = effect
                raise write_error
            raise OpError('verification_failed', stage='verify_item', effect=effect)
        return after, write_error.details if write_error else None

    def meta(self, item, folders):
        login = item.get('login') or {}
        out = {'id': item.get('id'), 'name': item.get('name'), 'type': ITEM_TYPES.get(item.get('type'), 'other'),
               'folder': folders.get(item.get('folderId')), 'revision': item.get('revisionDate')}
        if item.get('type') == 1:
            out.update(username=login.get('username'), hosts=allowed_hosts(item),
                       has_password=bool(login.get('password')), has_totp=bool(login.get('totp')),
                       rotation_pending=field_value(item, PENDING_ID_FIELD) is not None)
        if item.get('type') == 5:
            out['fingerprint'] = (item.get('sshKey') or {}).get('keyFingerprint')
        out['field_names'] = sorted({f.get('name') for f in item.get('fields') or [] if f.get('name')}
                                    - {PENDING_FIELD, PENDING_ID_FIELD})
        out['attachments'] = len(item.get('attachments') or [])
        return out

    def _idempotent(self, request_id, op):
        if request_id is None:
            return None
        need_str(request_id, 'request_id', 80)
        rec = self.ledger.request(request_id)
        if rec and rec.get('op') != op:
            raise OpError('request_id_reused')
        return rec

    # --- status / search -----------------------------------------------------
    def status(self):
        out = self.session.describe()
        key = self.session.key if self.session.key and not self.session.expired() else None
        cached = getattr(self, '_bw_status', None)
        if cached and cached[0] == bool(key) and now() - cached[1] < 300:
            out['bw'] = cached[2]
        else:
            try:
                out['bw'] = self.bw.status(key)['status']
            except BwError as exc:
                out['bw'] = exc.code
            self._bw_status = (bool(key), now(), out['bw'])
        states = [r.get('state') for r in self.ledger.data['rotations'].values()]
        out['rotations'] = {s: states.count(s) for s in ('pending_saved', 'service_changed_unverified',
                                                          'commit_failed_pending_preserved')}
        return out

    def search(self, query=None, folder=None, host=None, item_type=None, folder_state=None,
               cursor=None, caller=None):
        filters = (query, folder, host, item_type, folder_state)
        if folder_state not in (None, 'unfiled') or (folder_state and folder is not None):
            raise OpError('invalid_argument', field='folder_state')
        if item_type is not None and item_type not in (*ITEM_TYPES.values(), 'other'):
            raise OpError('invalid_argument', field='type')
        with self.op_lock:
            self.session.use()
            session_id = self.session.generation
            self.search_snapshots = [s for s in self.search_snapshots
                                     if s['expires'] > time.monotonic() and s['session'] == session_id]
            offset = 0
            if cursor is not None:
                need_str(cursor, 'cursor', 100)
                for snap in self.search_snapshots:
                    if snap['caller'] == caller and cursor in snap['offsets']:
                        if any(f is not None for f in filters) and filters != snap['filters']:
                            raise OpError('cursor_filter_mismatch')
                        offset = snap['offsets'][cursor]
                        break
                else:
                    raise OpError('cursor_expired')
            else:
                rows = self._search_rows(query, folder, host, item_type, folder_state)
                if self.session.generation != session_id:
                    raise OpError('session_expired')
                cursors = {i: secrets.token_urlsafe(24) for i in range(MAX_SEARCH, len(rows), MAX_SEARCH)}
                snap = dict(rows=rows, observed_at=iso(now()), session=session_id, caller=caller,
                            expires=time.monotonic() + 900, filters=filters, cursors=cursors,
                            offsets={token: i for i, token in cursors.items()})
                if cursors:
                    self.search_snapshots = self.search_snapshots[-15:] + [snap]
            rows = snap['rows']
            end = offset + MAX_SEARCH
            return {'items': rows[offset:end], 'count': len(rows), 'truncated': end < len(rows),
                    'next_cursor': snap['cursors'].get(end), 'complete': True, 'observed_at': snap['observed_at']}

    def _search_rows(self, query, folder, host, item_type, folder_state):
        q = need_str(query, 'query', 120).casefold() if query is not None else None
        if host is not None:
            need_str(host, 'host', 253)
        self._call(self.bw.sync, True)
        folders = self.folders() if folder is not None or (q and not folder_state) else {}
        if folder is not None and folder not in folders.values():
            raise OpError('folder_not_found')
        rows, seen = [], set()
        for item in self._call(self.bw.list_items):
            if (not isinstance(item, dict) or not isinstance(item.get('id'), str) or not item['id']
                    or item['id'] in seen or not isinstance(item.get('name'), str)
                    or type(item.get('type')) is not int):
                raise OpError('bw_invalid_response')
            seen.add(item['id'])
            kind = ITEM_TYPES.get(item['type'], 'other')
            fid = item.get('folderId')
            if folder_state and fid is not None:
                continue
            if item_type and item_type != kind:
                continue
            folder_name = folders.get(fid)
            if folder is not None and folder_name != folder:
                continue
            hosts = allowed_hosts(item) if host or q else []
            if host and not host_matches(host, hosts):
                continue
            if q:
                username = (item.get('login') or {}).get('username')
                if not any(q in v.casefold() for v in [item['name'], username, folder_name, *hosts] if v):
                    continue
            rows.append({'id': item['id'], 'type': kind, 'name': item['name']})
        return sorted(rows, key=lambda row: (row['name'].casefold(), row['id']))

    def resolve_login(self, item_id, expected_username=None, expected_host=None):
        item = self.item(item_id)
        if item.get('type') != 1:
            raise OpError('not_a_login')
        login = item.get('login') or {}
        if expected_username is not None and (login.get('username') or '') != expected_username:
            raise OpError('account_mismatch')
        if expected_host is not None and not host_matches(expected_host, allowed_hosts(item)):
            raise OpError('destination_mismatch')
        return item

    # --- folders ---------------------------------------------------------------
    def folder_list(self):
        entries = sorted(self.folders().items(), key=lambda entry: (entry[1], entry[0]))
        return {'folders': [name for _, name in entries],
                'entries': [{'id': fid, 'name': name} for fid, name in entries]}

    def folder_delete(self, folder_id, expected_name, dry_run=True):
        need_str(folder_id, 'folder_id', 64)
        if not isinstance(expected_name, str) or not expected_name:
            raise OpError('invalid_argument', field='expected_name')
        if type(dry_run) is not bool:
            raise OpError('invalid_argument', field='dry_run')
        with self.op_lock:
            self._call(self.bw.sync, True)
            folders = self.folders()
            if folder_id not in folders:
                raise OpError('folder_not_found')
            if folders[folder_id] != expected_name:
                raise OpError('folder_name_mismatch')
            if dry_run:
                return {'dry_run': True, 'deleted': False, 'folder_id': folder_id}
            write_error = None
            try:
                self._call(self.bw.delete, 'folder', folder_id)
            except OpError as exc:
                write_error = exc.code
            try:
                self._call(self.bw.sync, True)
                remaining = self.folders()
            except OpError as exc:
                raise OpError('folder_delete_unconfirmed', cause=exc.code) from None
            if folder_id in remaining:
                raise OpError('folder_not_deleted', cause=write_error or 'verification_failed')
            result = {'deleted': True, 'folder_id': folder_id}
            if write_error:
                result['write_error'] = write_error
            return result

    def folder_ensure(self, name):
        with self.op_lock:
            fid, created = self.folder_id(name, create=True)
            return {'folder': name, 'created': created}

    def folder_rename(self, current, new):
        with self.op_lock:
            need_str(new, 'new_name', 120)
            names = self.folders()
            if new in names.values():
                if current not in names.values():
                    return {'renamed': False, 'reason': 'already_renamed', 'folder': new}
                raise OpError('folder_exists', folder=new)
            fid, _ = self.folder_id(current)
            self._call(self.bw.edit, 'folder', fid, {'name': new})
            if self.folders().get(fid) != new:
                raise OpError('verification_failed')
            return {'renamed': True, 'folder': new}

    def organize_preview(self, moves):
        if not isinstance(moves, list) or not 0 < len(moves) <= MAX_MOVES:
            raise OpError('invalid_argument', field='moves')
        self._call(self.bw.sync, True)
        folders = self.folders()
        by_id = {i['id']: i for i in self._call(self.bw.list_items, None)}
        plan, missing, new_folders = [], [], set()
        for move in moves:
            item_id = need_str(move.get('item_id') if isinstance(move, dict) else None, 'item_id', 64)
            target = need_str(move.get('folder'), 'folder', 120)
            item = by_id.get(item_id)
            if not item:
                missing.append(item_id)
                continue
            if target not in folders.values():
                new_folders.add(target)
            plan.append({'item_id': item_id, 'name': item.get('name'), 'from': folders.get(item.get('folderId')),
                         'to': target, 'revision': item.get('revisionDate'),
                         'unchanged': folders.get(item.get('folderId')) == target})
        if missing:
            raise OpError('items_not_found', item_ids=missing)
        plan_id = secrets.token_hex(12)
        targets = {name: [fid for fid, path in folders.items() if path == name]
                   for name in {move['to'] for move in plan}}
        if any(len(ids) > 1 for ids in targets.values()):
            raise OpError('folder_ambiguous', stage='resolve_folder')
        with self.op_lock:
            self.plans = {k: v for k, v in self.plans.items() if now() - v['at'] < PLAN_TTL}
            self.plans[plan_id] = {'at': now(), 'moves': plan, 'targets': targets}
        return {'plan_id': plan_id, 'expires_in_seconds': PLAN_TTL, 'folders_to_create': sorted(new_folders),
                'moves': plan, 'deletes': 0}

    def organize_apply(self, plan_id):
        with self.op_lock:
            plan = self.plans.pop(need_str(plan_id, 'plan_id', 64), None)
            if not plan or now() - plan['at'] >= PLAN_TTL:
                raise OpError('plan_not_found_or_expired')
            try:
                self._call(self.bw.sync, True)
            except OpError as exc:
                exc.details['results'] = [{'item_id': m['item_id'], 'result': 'not_attempted'}
                                          for m in plan['moves']]
                raise
            results = []
            for index, move in enumerate(plan['moves']):
                row = {'item_id': move['item_id']}
                try:
                    item = self.item(move['item_id'])
                    if item.get('revisionDate') != move['revision']:
                        results.append(dict(row, result='changed_since_preview'))
                        continue
                    approved = plan['targets'][move['to']]
                    fid, created = self.folder_id(move['to'], create=not approved)
                    if approved and fid != approved[0]:
                        raise OpError('folder_changed_since_preview', stage='resolve_folder')
                    plan['targets'][move['to']] = [fid]
                    if created:
                        row['folder_created'] = True
                    if item.get('folderId') == fid:
                        row['result'] = 'unchanged'
                    else:
                        _, diagnostic = self.change_folder(item, fid)
                        row['result'] = 'moved'
                        if diagnostic:
                            row['write_error'] = diagnostic
                except OpError as exc:
                    if exc.details.get('stage') == 'create_folder':
                        row['folder_effect'] = 'unconfirmed'
                    row['result'] = exc.details.get('effect', 'not_attempted')
                    results.append(row)
                    results.extend({'item_id': m['item_id'], 'result': 'not_attempted'}
                                   for m in plan['moves'][index + 1:])
                    exc.details['results'] = results
                    raise
                results.append(row)
            counts = {}
            for r in results:
                counts[r['result']] = counts.get(r['result'], 0) + 1
            return {'results': results, 'counts': counts}

    # --- items -------------------------------------------------------------------
    def login_create(self, name, username, uris, folder=None, notes=None, policy=None, request_id=None):
        with self.op_lock:
            rec = self._idempotent(request_id, 'login_create')
            if rec:
                return {'created': False, 'reason': 'request_already_applied',
                        'item': self.meta(self.item(rec['item_id']), self.folders())}
            need_str(name, 'name', 200)
            need_str(username, 'username', 200, empty=True)
            if not isinstance(uris, list) or not uris or len(uris) > 10:
                raise OpError('invalid_argument', field='uris')
            hosts = [uri_host(need_str(u, 'uris', 500)) for u in uris]
            if not all(hosts):
                raise OpError('invalid_argument', field='uris')
            folders = self.folders()
            for item in self._call(self.bw.list_items, None):
                login = item.get('login') or {}
                if item.get('type') == 1 and item.get('name') == name and (login.get('username') or '') == username \
                        and set(hosts) & set(allowed_hosts(item)):
                    return {'created': False, 'reason': 'already_exists', 'item': self.meta(item, folders)}
            fid = self.folder_id(folder, create=True)[0] if folder else None
            new = {'type': 1, 'name': name, 'folderId': fid, 'notes': notes, 'favorite': False, 'fields': [],
                   'reprompt': 0, 'organizationId': None, 'collectionIds': None,
                   'login': {'username': username, 'password': generate_password(policy), 'totp': None,
                             'uris': [{'match': None, 'uri': u} for u in uris]}}
            created = self._call(self.bw.create, 'item', new)
            item = self.item(created['id'])
            if (item.get('login') or {}).get('password') != new['login']['password']:
                raise OpError('verification_failed', item_id=created['id'])
            if request_id:
                self.ledger.record(request_id, {'op': 'login_create', 'item_id': created['id']})
            return {'created': True, 'item': self.meta(item, self.folders())}

    def item_update(self, item_id, changes, request_id=None):
        with self.op_lock:
            rec = self._idempotent(request_id, 'item_update')
            if rec:
                return {'updated': False, 'reason': 'request_already_applied',
                        'item': self.meta(self.item(rec['item_id']), self.folders())}
            if not isinstance(changes, dict) or not changes or set(changes) - {
                    'name', 'username', 'uris_add', 'notes_append', 'folder', 'generate_password'}:
                raise OpError('invalid_argument', field='changes')
            if 'folder' in changes:
                self._call(self.bw.sync, True)
            item = self.item(item_id)
            if set(changes) == {'folder'}:
                fid, _ = self.folder_id(changes['folder'], create=True)
                changed = item.get('folderId') != fid
                after, diagnostic = self.change_folder(item, fid) if changed else (item, None)
                if request_id:
                    self.ledger.record(request_id, {'op': 'item_update', 'item_id': item_id})
                result = {'updated': changed, 'item': self.meta(after, {fid: changes['folder']})}
                if diagnostic:
                    result['write_error'] = diagnostic
                return result
            login = item.get('login')
            if 'name' in changes:
                item['name'] = need_str(changes['name'], 'name')
            if 'folder' in changes:
                item['folderId'] = self.folder_id(changes['folder'], create=True)[0]
            if 'notes_append' in changes:
                extra = need_str(changes['notes_append'], 'notes_append', 2000)
                item['notes'] = ((item.get('notes') or '') + '\n' + extra).strip()
            if {'username', 'uris_add', 'generate_password'} & set(changes):
                if item.get('type') != 1 or login is None:
                    raise OpError('not_a_login')
                if 'username' in changes:
                    login['username'] = need_str(changes['username'], 'username', empty=True)
                if 'uris_add' in changes:
                    current = {u.get('uri') for u in login.get('uris') or []}
                    for u in changes['uris_add'] or []:
                        if not uri_host(need_str(u, 'uris_add', 500)):
                            raise OpError('invalid_argument', field='uris_add')
                        if u not in current:
                            login.setdefault('uris', []).append({'match': None, 'uri': u})
                if 'generate_password' in changes:
                    if field_value(item, PENDING_ID_FIELD) is not None:
                        raise OpError('rotation_in_progress')
                    login['password'] = generate_password(changes['generate_password'])
            expected = json.loads(json.dumps(item))
            after = self.edit_item(item)
            for key in ('name', 'folderId', 'notes', 'fields'):
                if after.get(key) != expected.get(key):
                    raise OpError('verification_failed', item_id=item_id)
            if login is not None and after.get('login', {}).get('password') != login.get('password'):
                raise OpError('verification_failed', item_id=item_id)
            if request_id:
                self.ledger.record(request_id, {'op': 'item_update', 'item_id': item_id})
            return {'updated': True, 'item': self.meta(after, self.folders())}

    def ssh_key_create(self, name, folder=None, comment=None, request_id=None, runtime_dir=None):
        with self.op_lock:
            rec = self._idempotent(request_id, 'ssh_key_create')
            if rec:
                item = self.item(rec['item_id'])
                return {'created': False, 'reason': 'request_already_applied', 'item': self.meta(item, self.folders()),
                        'public_key': (item.get('sshKey') or {}).get('publicKey')}
            need_str(name, 'name')
            comment = need_str(comment, 'comment', 120) if comment else name
            folders = self.folders()
            fid_existing = next((k for k, v in folders.items() if v == folder), None) if folder else None
            for item in self._call(self.bw.list_items, None):
                if item.get('type') == 5 and item.get('name') == name and item.get('folderId') == fid_existing:
                    return {'created': False, 'reason': 'already_exists', 'item': self.meta(item, folders),
                            'public_key': (item.get('sshKey') or {}).get('publicKey')}
            work = tempfile.mkdtemp(prefix='sshgen-', dir=runtime_dir)
            try:
                path = os.path.join(work, 'key')
                subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', path],
                               check=True, capture_output=True, timeout=30)
                private = Path(path).read_text()
                public = Path(path + '.pub').read_text().strip()
                fingerprint = subprocess.run(['ssh-keygen', '-l', '-E', 'sha256', '-f', path + '.pub'], check=True,
                                             capture_output=True, text=True, timeout=30).stdout.split()[1]
            finally:
                shutil.rmtree(work, ignore_errors=True)
            fid = self.folder_id(folder, create=True)[0] if folder else None
            new = {'type': 5, 'name': name, 'folderId': fid, 'notes': None, 'favorite': False, 'fields': [],
                   'reprompt': 0, 'organizationId': None, 'collectionIds': None,
                   'sshKey': {'privateKey': private, 'publicKey': public, 'keyFingerprint': fingerprint}}
            created = self._call(self.bw.create, 'item', new)
            stored = self.item(created['id'])
            if derive_public(stored.get('sshKey', {}).get('privateKey'), runtime_dir) != public.split()[1]:
                raise OpError('verification_failed', item_id=created['id'])
            if request_id:
                self.ledger.record(request_id, {'op': 'ssh_key_create', 'item_id': created['id']})
            return {'created': True, 'item': self.meta(stored, self.folders()), 'public_key': public,
                    'fingerprint': fingerprint, 'verified': 'private_key_derives_public_key'}

    # --- local secrets (admin socket only) -------------------------------------------
    @staticmethod
    def _local_value(item, kind):
        if item.get('type') != LOCAL_KINDS[kind]:
            return None
        if kind == 'ssh_private_key':
            return (item.get('sshKey') or {}).get('privateKey')
        return (item.get('login') or {}).get('password')

    def import_secret(self, kind, name, secret, folder=None, username=None, uri=None, runtime_dir=None):
        """Store a key or token the owner already has as a new item; replies with metadata only."""
        if kind not in LOCAL_KINDS:
            raise OpError('invalid_argument', field='kind')
        need_str(name, 'name')
        if not isinstance(secret, str) or not secret.strip() or len(secret) > MAX_SECRET:
            raise OpError('invalid_argument', field='secret')
        with self.op_lock:
            folders = self.folders()
            fid_existing = next((k for k, v in folders.items() if v == folder), None) if folder else None
            for item in self._call(self.bw.list_items, None):
                if item.get('type') == LOCAL_KINDS[kind] and item.get('name') == name and item.get('folderId') == fid_existing:
                    same = (self._local_value(item, kind) or '').strip() == secret.strip()
                    return {'created': False, 'reason': 'already_exists', 'same_secret': same,
                            'item': self.meta(item, folders)}
            out = {}
            if kind == 'ssh_private_key':
                public, fingerprint = ssh_public(secret, runtime_dir)
                if not public:
                    raise OpError('invalid_argument', field='secret')
                body = {'sshKey': {'privateKey': secret.strip() + '\n', 'publicKey': public, 'keyFingerprint': fingerprint}}
                out.update(public_key=public, fingerprint=fingerprint)
            else:
                need_str(username, 'username')
                if uri is not None:
                    need_str(uri, 'uri', 300)
                body = {'login': {'username': username, 'password': secret.strip(), 'totp': None,
                                  'uris': [{'uri': uri, 'match': None}] if uri else []}}
            fid = self.folder_id(folder, create=True)[0] if folder else None
            new = dict({'type': LOCAL_KINDS[kind], 'name': name, 'folderId': fid, 'notes': None, 'favorite': False,
                        'fields': [], 'reprompt': 0, 'organizationId': None, 'collectionIds': None}, **body)
            created = self._call(self.bw.create, 'item', new)
            stored = self.item(created['id'])
            if (self._local_value(stored, kind) or '').strip() != secret.strip():
                raise OpError('verification_failed', item_id=created['id'])
            return dict(out, created=True, item=self.meta(stored, self.folders()), verified='read_back_matches')

    def local_secret(self, item_id, kind):
        if kind not in LOCAL_KINDS:
            raise OpError('invalid_argument', field='kind')
        value = self._local_value(self.item(item_id), kind)
        if not value:
            raise OpError('local_secret_unavailable')
        return value

    # --- rotation ----------------------------------------------------------------
    def rotation_start(self, item_id, request_id, policy=None, expected_username=None):
        with self.op_lock:
            need_str(request_id, 'request_id', 80)
            rid = 'rot_' + hashlib.sha256(('%s|%s' % (item_id, request_id)).encode()).hexdigest()[:16]
            rec = self.ledger.rotation(rid)
            if rec:
                return self.rotation_status(rid)
            item = self.resolve_login(item_id, expected_username)
            other = field_value(item, PENDING_ID_FIELD)
            if other:
                raise OpError('rotation_in_progress', rotation_id=other)
            self.ledger.set_rotation(rid, item_id=item_id, state='starting')
            item = without_fields(item, {PENDING_FIELD, PENDING_ID_FIELD})
            item['fields'] += [{'name': PENDING_FIELD, 'value': generate_password(policy), 'type': 1, 'linkedId': None},
                               {'name': PENDING_ID_FIELD, 'value': rid, 'type': 0, 'linkedId': None}]
            failure = 'verification_failed'
            try:
                after = self.edit_item(item)
            except OpError as exc:
                after = None
                failure = exc.code
            if after is None or field_value(after, PENDING_ID_FIELD) != rid:
                # Re-read: a timed out edit may still have been applied.
                try:
                    after = self.item(item_id)
                except OpError:
                    after = None
                if after is None or field_value(after, PENDING_ID_FIELD) != rid:
                    self.ledger.set_rotation(rid, state='aborted_vault_write_failed')
                    return dict(self.rotation_status(rid), error=failure)
            self.ledger.set_rotation(rid, state='pending_saved')
            return self.rotation_status(rid)

    def rotation_status(self, rid):
        need_str(rid, 'rotation_id', 40)
        rec = self.ledger.rotation(rid)
        if not rec:
            raise OpError('rotation_not_found')
        out = {'rotation_id': rid, 'item_id': rec['item_id'], 'state': rec['state'], 'updated_at': rec.get('updated_at')}
        try:
            item = self.item(rec['item_id'])
            out['vault_has_pending'] = field_value(item, PENDING_ID_FIELD) == rid
        except OpError as exc:
            out['vault_check'] = exc.code
        out['next'] = {
            'pending_saved': 'fill current and new password in the service, then call vault_rotation_mark_changed',
            'service_changed_unverified': 'verify a fresh login with credential=pending, then vault_rotation_commit',
            'commit_failed_pending_preserved': 'new password is safe in the pending field; retry vault_rotation_commit',
            'committed': 'done', 'aborted': 'done', 'aborted_vault_write_failed': 'service untouched; may start again',
        }.get(rec['state'], 'check')
        return out

    def rotation_mark_changed(self, rid):
        with self.op_lock:
            rec = self.ledger.rotation(need_str(rid, 'rotation_id', 40))
            if not rec:
                raise OpError('rotation_not_found')
            if rec['state'] == 'pending_saved':
                self.ledger.set_rotation(rid, state='service_changed_unverified')
            return self.rotation_status(rid)

    def rotation_commit(self, rid, verified):
        with self.op_lock:
            rec = self.ledger.rotation(need_str(rid, 'rotation_id', 40))
            if not rec:
                raise OpError('rotation_not_found')
            if rec['state'] == 'committed':
                return self.rotation_status(rid)
            if rec['state'] not in ('service_changed_unverified', 'commit_failed_pending_preserved'):
                raise OpError('rotation_wrong_state', state=rec['state'])
            if verified is not True:
                raise OpError('fresh_login_verification_required')
            item = self.item(rec['item_id'])
            pending = field_value(item, PENDING_FIELD)
            if field_value(item, PENDING_ID_FIELD) != rid or not pending:
                if field_value(item, PENDING_ID_FIELD) is None:
                    self.ledger.set_rotation(rid, state='committed')
                    return self.rotation_status(rid)
                raise OpError('rotation_conflict')
            item['login']['password'] = pending
            item = without_fields(item, {PENDING_FIELD, PENDING_ID_FIELD})
            try:
                after = self.edit_item(item)
                ok = after['login'].get('password') == pending and field_value(after, PENDING_ID_FIELD) is None
            except OpError:
                ok = False
            if not ok:
                try:
                    current = self.item(rec['item_id'])
                    ok = current['login'].get('password') == pending and field_value(current, PENDING_ID_FIELD) is None
                except OpError:
                    ok = False
            self.ledger.set_rotation(rid, state='committed' if ok else 'commit_failed_pending_preserved')
            return self.rotation_status(rid)

    def rotation_abort(self, rid):
        with self.op_lock:
            rec = self.ledger.rotation(need_str(rid, 'rotation_id', 40))
            if not rec:
                raise OpError('rotation_not_found')
            if rec['state'] != 'pending_saved':
                raise OpError('rotation_wrong_state', state=rec['state'])
            item = self.item(rec['item_id'])
            if field_value(item, PENDING_ID_FIELD) == rid:
                self.edit_item(without_fields(item, {PENDING_FIELD, PENDING_ID_FIELD}))
            self.ledger.set_rotation(rid, state='aborted')
            return self.rotation_status(rid)

    def purge_test_items(self):
        """Owner-only cleanup: permanently delete items this broker created whose name has the
        test prefix, then empty test-prefixed folders. Never reachable from the MCP frontend."""
        with self.op_lock:
            created = {r.get('item_id') for r in self.ledger.data['requests'].values()}
            items = folders = 0
            for item in self._call(self.bw.list_items, None):
                if (item.get('name') or '').startswith(TEST_PREFIX) and item.get('id') in created:
                    self._call(self.bw.delete, 'item', item['id'], True)
                    items += 1
            used = {i.get('folderId') for i in self._call(self.bw.list_items, None)}
            for fid, name in self.folders().items():
                if name.startswith(TEST_PREFIX) and fid not in used:
                    self._call(self.bw.delete, 'folder', fid)
                    folders += 1
            return {'deleted_items': items, 'deleted_folders': folders}

    def secret_for(self, item_id, kind, rotation_id=None):
        item = self.item(item_id)
        login = item.get('login') or {}
        if kind == 'username':
            return login.get('username') or '', item
        if kind == 'password':
            return login.get('password') or '', item
        if kind == 'pending_password':
            if not rotation_id or field_value(item, PENDING_ID_FIELD) != rotation_id:
                raise OpError('no_pending_rotation')
            return field_value(item, PENDING_FIELD) or '', item
        raise OpError('invalid_argument', field='credential')


def derive_public(private, runtime_dir=None):
    if not private:
        return None
    work = tempfile.mkdtemp(prefix='sshchk-', dir=runtime_dir)
    try:
        path = os.path.join(work, 'key')
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as out:
            out.write(private if private.endswith('\n') else private + '\n')
        proc = subprocess.run(['ssh-keygen', '-y', '-f', path], capture_output=True, text=True, timeout=30)
        parts = proc.stdout.split()
        return parts[1] if proc.returncode == 0 and len(parts) >= 2 else None
    finally:
        shutil.rmtree(work, ignore_errors=True)


def ssh_public(private, runtime_dir=None):
    """Public key line and SHA256 fingerprint derived from a private key, or (None, None)."""
    if not private:
        return None, None
    work = tempfile.mkdtemp(prefix='sshpub-', dir=runtime_dir)
    try:
        path = os.path.join(work, 'key')
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as out:
            out.write(private.strip() + '\n')
        proc = subprocess.run(['ssh-keygen', '-y', '-f', path], capture_output=True, text=True, timeout=30)
        parts = proc.stdout.split()
        if proc.returncode != 0 or len(parts) < 2:
            return None, None
        public = ' '.join(parts[:2])
        Path(path + '.pub').write_text(public + '\n')
        listed = subprocess.run(['ssh-keygen', '-l', '-E', 'sha256', '-f', path + '.pub'], capture_output=True,
                                text=True, timeout=30).stdout.split()
        return public, (listed[1] if len(listed) > 1 else None)
    finally:
        shutil.rmtree(work, ignore_errors=True)


class BrowserSession:
    def __init__(self, sid, item_id, hosts, page, rotation_id, credential_set):
        self.sid, self.item_id, self.hosts, self.page = sid, item_id, hosts, page
        self.rotation_id, self.credential_set = rotation_id, credential_set
        self.created = self.used = now()
        self.secrets = set()


class Browsers:
    def __init__(self, vault, config):
        self.vault = vault
        self.binary = config.get('chromium', '/usr/bin/chromium')
        self.flags = tuple(config.get('chromium_flags', ()))
        self.test_hosts = tuple(config.get('insecure_test_hosts', ()))
        self.policy = cdp_browser.NetworkPolicy(self.test_hosts)
        self.idle = config.get('browser_idle_seconds', 600)
        self.max_age = config.get('browser_max_seconds', 1800)
        self.max_sessions = config.get('browser_max_sessions', 2)
        self.sessions = {}
        self.chromium = None
        self.lock = threading.RLock()

    def _browser(self):
        if self.chromium is None or self.chromium.closed:
            self.chromium = cdp_browser.Chromium(self.binary, self.policy, self.flags)
        return self.chromium

    def reap(self):
        with self.lock:
            for sid, s in list(self.sessions.items()):
                if now() - s.used > self.idle or now() - s.created > self.max_age:
                    self.close(sid)
            if not self.sessions and self.chromium is not None:
                self.chromium.close()
                self.chromium = None

    def get(self, sid):
        s = self.sessions.get(need_str(sid, 'session_id', 40))
        if not s:
            raise OpError('browser_session_not_found_or_expired')
        s.used = now()
        return s

    def _secure_origin(self, s):
        parts = urlsplit(s.page.location())
        host = parts.hostname or ''
        if parts.scheme != 'https' and host not in self.test_hosts:
            raise OpError('insecure_origin')
        if not host_matches(host, s.hosts):
            raise OpError('destination_mismatch', host=host)
        return host

    def _view(self, s):
        snap = s.page.snapshot() or {}
        text = json.dumps(snap)
        for secret in s.secrets:
            if secret and len(secret) >= 4:
                text = text.replace(json.dumps(secret)[1:-1], '[redacted]')
        snap = json.loads(text)
        snap['session_id'] = s.sid
        if s.page.blocked:
            snap['blocked_requests'] = s.page.blocked
        return snap

    def open(self, item_id, url, expected_username=None, credential_set='current', rotation_id=None):
        with self.lock:
            self.reap()
            if len(self.sessions) >= self.max_sessions:
                raise OpError('too_many_browser_sessions')
            need_str(url, 'url', 2000)
            parts = urlsplit(url)
            if parts.scheme != 'https' and parts.hostname not in self.test_hosts:
                raise OpError('insecure_origin')
            item = self.vault.resolve_login(item_id, expected_username, parts.hostname)
            if credential_set not in ('current', 'pending'):
                raise OpError('invalid_argument', field='credential_set')
            if (credential_set == 'pending' or rotation_id) and field_value(item, PENDING_ID_FIELD) != rotation_id:
                raise OpError('no_pending_rotation')
            try:
                page = cdp_browser.Page(self._browser())
                page.navigate(url)
            except cdp_browser.BrowserError as exc:
                raise OpError(exc.code) from None
            sid = 'bs_' + secrets.token_hex(8)
            s = BrowserSession(sid, item_id, allowed_hosts(item), page, rotation_id, credential_set)
            self.sessions[sid] = s
            return self._view(s)

    def act(self, sid, action, **kw):
        with self.lock:
            s = self.get(sid)
            try:
                if action == 'snapshot':
                    pass
                elif action == 'navigate':
                    url = need_str(kw.get('url'), 'url', 2000)
                    if urlsplit(url).scheme not in ('https', 'http'):
                        raise OpError('invalid_argument', field='url')
                    s.page.navigate(url)
                elif action == 'click':
                    s.page.click(kw.get('ref'))
                elif action == 'type':
                    info = s.page.element(kw.get('ref'))
                    if info.get('type') == 'password':
                        raise OpError('use_fill_credential_for_password_fields')
                    s.page.insert_text(kw.get('ref'), need_str(kw.get('text'), 'text', 500, empty=True))
                elif action == 'press':
                    s.page.press(kw.get('key'))
                elif action == 'fill':
                    self._fill(s, kw.get('ref'), kw.get('credential'))
                else:
                    raise OpError('invalid_argument', field='action')
            except cdp_browser.BrowserError as exc:
                raise OpError(exc.code) from None
            return self._view(s)

    def _fill(self, s, ref, credential):
        self._secure_origin(s)
        info = s.page.element(ref)
        if info.get('tag') != 'input':
            raise OpError('not_an_input')
        if credential == 'username':
            value, _ = self.vault.secret_for(s.item_id, 'username')
        elif credential in ('password', 'new_password'):
            if info.get('type') != 'password':
                raise OpError('not_a_password_field')
            if credential == 'new_password' or s.credential_set == 'pending':
                value, _ = self.vault.secret_for(s.item_id, 'pending_password', s.rotation_id)
            else:
                value, _ = self.vault.secret_for(s.item_id, 'password')
            s.secrets.add(value)
        else:
            raise OpError('invalid_argument', field='credential')
        if not value:
            raise OpError('credential_empty')
        s.page.insert_text(ref, value)

    def close(self, sid):
        with self.lock:
            s = self.sessions.pop(sid, None)
            if s:
                s.page.close()
            return {'closed': bool(s)}


TOOLS = {
    'status': lambda b, a: b.vault.status(),
    'search': lambda b, a: b.vault.search(a.get('query'), a.get('folder'), a.get('host'), a.get('type'),
                                          a.get('folder_state'), a.get('cursor'), a['_caller']),
    'folder_list': lambda b, a: b.vault.folder_list(),
    'folder_delete': lambda b, a: b.vault.folder_delete(a.get('folder_id'), a.get('expected_name'),
                                                        a.get('dry_run', True)),
    'folder_ensure': lambda b, a: b.vault.folder_ensure(a.get('name')),
    'folder_rename': lambda b, a: b.vault.folder_rename(a.get('current_name'), a.get('new_name')),
    'organize_preview': lambda b, a: b.vault.organize_preview(a.get('moves')),
    'organize_apply': lambda b, a: b.vault.organize_apply(a.get('plan_id')),
    'login_create': lambda b, a: b.vault.login_create(a.get('name'), a.get('username', ''), a.get('uris'),
                                                      a.get('folder'), a.get('notes'), a.get('password_policy'),
                                                      a.get('request_id')),
    'item_update': lambda b, a: b.vault.item_update(a.get('item_id'), a.get('changes'), a.get('request_id')),
    'ssh_key_create': lambda b, a: b.vault.ssh_key_create(a.get('name'), a.get('folder'), a.get('comment'),
                                                          a.get('request_id'), b.runtime_dir),
    'rotation_start': lambda b, a: b.vault.rotation_start(a.get('item_id'), a.get('request_id'),
                                                          a.get('password_policy'), a.get('expected_username')),
    'rotation_status': lambda b, a: b.vault.rotation_status(a.get('rotation_id')),
    'rotation_mark_changed': lambda b, a: b.vault.rotation_mark_changed(a.get('rotation_id')),
    'rotation_commit': lambda b, a: b.vault.rotation_commit(a.get('rotation_id'), a.get('fresh_login_verified')),
    'rotation_abort': lambda b, a: b.vault.rotation_abort(a.get('rotation_id')),
    'browser_open': lambda b, a: b.browsers.open(a.get('item_id'), a.get('url'), a.get('expected_username'),
                                                 a.get('credential_set', 'current'), a.get('rotation_id')),
    'browser_snapshot': lambda b, a: b.browsers.act(a.get('session_id'), 'snapshot'),
    'browser_navigate': lambda b, a: b.browsers.act(a.get('session_id'), 'navigate', url=a.get('url')),
    'browser_click': lambda b, a: b.browsers.act(a.get('session_id'), 'click', ref=a.get('ref')),
    'browser_type': lambda b, a: b.browsers.act(a.get('session_id'), 'type', ref=a.get('ref'), text=a.get('text')),
    'browser_press': lambda b, a: b.browsers.act(a.get('session_id'), 'press', key=a.get('key')),
    'browser_fill_credential': lambda b, a: b.browsers.act(a.get('session_id'), 'fill', ref=a.get('ref'),
                                                           credential=a.get('credential')),
    'browser_close': lambda b, a: b.browsers.close(a.get('session_id')),
    # Locking is always allowed to the client (the owner asking Eva or Claude); unlocking never is.
    'lock': lambda b, a: b.pause(a.get('_caller', 'chatgpt')),
}


class Broker:
    def __init__(self, config, bw=None):
        self.config = config
        self.runtime_dir = config.get('runtime_dir')
        self.session = Session(config.get('idle_lock_seconds', 43200), config.get('max_session_seconds', 604800))
        self.vault = Vault(bw or Bw(config['bw_command'], config['appdata']), Ledger(config['ledger']), self.session)
        self.browsers = Browsers(self.vault, config)
        self.store = (SessionStore(config.get('session_dir') or Path(config['ledger']).parent)
                      if config.get('persist_session') else None)
        self.parked = None  # key kept in memory while paused, also without persistence

    def _valid(self, key):
        try:
            return self.vault.bw.status(key)['status'] == 'unlocked'
        except BwError:
            return False

    def _close_browsers(self):
        with self.browsers.lock:
            for sid in list(self.browsers.sessions):
                self.browsers.close(sid)

    def restore(self):
        """At start: stay paused if paused, otherwise reopen the kept session without the master password."""
        if not self.store:
            return
        paused = self.store.paused()
        key = self.store.load_key()
        if paused:
            self.session.clear('paused', paused['by'], resumable=key is not None)
            self.log(event='restore', state='paused', by=paused['by'])
            return
        if key and self._valid(key):
            self.session.set(key)
            self.log(event='restore', state='unlocked')
        elif key:
            self.store.drop_key()
            self.log(event='restore', state='key_rejected')

    def pause(self, by):
        """Soft lock: refuse every request until resume; keeps the key so Home Assistant can unlock."""
        if by not in PAUSERS:
            raise OpError('invalid_argument', field='by')
        key = self.session.key or self.parked or (self.store.load_key() if self.store else None)
        self.parked = key
        self.session.clear('paused', by, resumable=key is not None)
        if self.store:
            self.store.pause(by)
        self._close_browsers()
        self.log(event='pause', by=by)
        return self.session.describe()

    def resume(self, by):
        if by not in PAUSERS:
            raise OpError('invalid_argument', field='by')
        if self.session.key and not self.session.expired():
            return self.session.describe()
        key = self.parked or (self.store.load_key() if self.store else None)
        if not key or not self._valid(key):
            if self.store:
                self.store.drop_key()
            self.parked = None
            self.log(event='resume', by=by, ok=False)
            raise OpError('unlock_required')
        self.session.set(key)
        self.parked = None
        if self.store:
            self.store.unpause()
        self.log(event='resume', by=by, ok=True)
        return self.session.describe()

    def log(self, **fields):
        print(json.dumps(dict(fields, time=iso(now())), sort_keys=True), flush=True)

    def call(self, tool, args, caller='chatgpt'):
        if tool not in TOOLS or not isinstance(args, dict) or caller not in CALLERS:
            return {'ok': False, 'error': 'unknown_tool'}
        try:
            # The caller comes from the socket peer, never from the request arguments.
            result = TOOLS[tool](self, dict(args, _caller=caller))
            reply = {'ok': True, 'result': result}
        except OpError as exc:
            reply = {'ok': False, 'error': exc.code, 'details': exc.details}
        except Exception:  # never leak internals
            reply = {'ok': False, 'error': 'internal_error'}
        if tool in ('organize_apply', 'item_update'):
            report = reply.get('details') or reply.get('result') or {}
            for row in [report, *report.get('results', [])]:
                diagnostic = row.get('write_error') or row
                if 'error_class' in diagnostic:
                    self.log(**{k: diagnostic.get(k) for k in ('stage', 'cli_version', 'exit_code', 'error_class')})
        self.log(event='call', tool=tool, caller=caller, ok=reply['ok'], error=reply.get('error'))
        return reply

    def admin(self, request):
        verb = request.get('verb')
        if verb == 'status':
            return {'ok': True, 'result': self.vault.status()}
        if verb == 'lock':
            # Full lock: the kept key is erased and only the master password opens the vault again.
            self.session.clear()
            self.parked = None
            if self.store:
                self.store.drop_key()
                self.store.unpause()
            try:
                self.vault.bw.lock()
            except BwError:
                pass
            self._close_browsers()
            self.log(event='lock')
            return {'ok': True, 'result': {'unlocked': False}}
        if verb in ('pause', 'resume'):
            try:
                result = (self.pause if verb == 'pause' else self.resume)(request.get('by', 'owner'))
            except OpError as exc:
                return {'ok': False, 'error': exc.code}
            return {'ok': True, 'result': result}
        if verb == 'unlock':
            password = request.get('password')
            if not isinstance(password, str) or not password:
                return {'ok': False, 'error': 'invalid_argument'}
            try:
                self.session.set(self.vault.bw.unlock(password))
                self.parked = None
                if self.store:
                    self.store.save_key(self.session.key)
                    self.store.unpause()
                self.vault.bw.sync(self.session.key)
            except BwError as exc:
                self.log(event='unlock', ok=False, error=exc.code)
                return {'ok': False, 'error': exc.code}
            finally:
                password = None
            self.log(event='unlock', ok=True)
            return {'ok': True, 'result': self.session.describe()}
        if verb == 'import_secret':
            try:
                result = self.vault.import_secret(request.get('kind'), request.get('name'), request.get('secret'),
                                                  request.get('folder'), request.get('username'), request.get('uri'),
                                                  self.runtime_dir)
            except OpError as exc:
                return {'ok': False, 'error': exc.code}
            finally:
                request.pop('secret', None)
            self.log(event='import_secret', kind=request.get('kind'), created=result['created'])
            return {'ok': True, 'result': result}
        if verb == 'local_secret':
            # Only items root pinned in broker.json (local_secrets); a paused or locked vault refuses.
            name = request.get('name')
            entry = (self.config.get('local_secrets') or {}).get(name) if isinstance(name, str) else None
            if not isinstance(entry, dict):
                return {'ok': False, 'error': 'not_allowlisted'}
            try:
                value = self.vault.local_secret(entry.get('item_id'), entry.get('kind'))
            except OpError as exc:
                self.log(event='local_secret', name=name, ok=False, error=exc.code)
                return {'ok': False, 'error': exc.code}
            self.log(event='local_secret', name=name, ok=True)
            return {'ok': True, 'result': {'secret': value}}
        if verb == 'purge_test_items':
            try:
                result = self.vault.purge_test_items()
            except OpError as exc:
                return {'ok': False, 'error': exc.code}
            self.log(event='purge_test_items', **result)
            return {'ok': True, 'result': result}
        return {'ok': False, 'error': 'unknown_verb'}

    def tick(self):
        reason = self.session.expired()
        if reason:
            self.session.clear(reason)
            self.parked = None
            if self.store:
                self.store.drop_key()
            try:
                self.vault.bw.lock()
            except BwError:
                pass
            self.log(event='auto_lock', reason=reason)
        self.browsers.reap()


def peer_uid(sock):
    creds = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i'))
    return struct.unpack('3i', creds)[1]


def make_server(path, allowed_uids, handler, mode, group=None):
    if os.path.lexists(path):
        os.unlink(path)

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            uid = peer_uid(self.connection)
            if uid not in allowed_uids:
                return
            self.connection.settimeout(300)
            line = self.rfile.readline(1 << 20)
            try:
                request = json.loads(line)
                reply = handler(request, uid) if isinstance(request, dict) else {'ok': False, 'error': 'bad_request'}
            except ValueError:
                reply = {'ok': False, 'error': 'bad_request'}
            self.wfile.write(json.dumps(reply).encode() + b'\n')

    class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
        daemon_threads = True

    server = Server(path, Handler)
    if group is not None:
        os.chown(path, -1, group)
    os.chmod(path, mode)
    return server


def main():
    config = json.loads(Path(sys.argv[1] if len(sys.argv) > 1 else '/etc/raspberry-vault/broker.json').read_text())
    broker = Broker(config)
    broker.restore()
    run = Path(config['socket_dir'])
    claude = set(config.get('claude_uids', ()))
    client = make_server(str(run / 'broker.sock'), set(config['client_uids']),
                         lambda r, uid: broker.call(r.get('tool'), r.get('arguments', {}),
                                                    'claude' if uid in claude else 'chatgpt'), 0o660,
                         config.get('client_gid'))
    # Any local user may connect; SO_PEERCRED admits only the configured owner/root uids.
    admin = make_server(str(run / 'admin.sock'), set(config['admin_uids']), lambda r, uid: broker.admin(r), 0o666)
    for server in (client, admin):
        threading.Thread(target=server.serve_forever, daemon=True).start()
    broker.log(event='started')
    while True:
        time.sleep(30)
        broker.tick()


if __name__ == '__main__':
    main()
