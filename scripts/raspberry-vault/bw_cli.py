"""Thin wrapper around the official Bitwarden CLI (`bw`).

Secrets only travel through child environment variables or stdin. Errors are
mapped to static codes; CLI stderr is never forwarded to callers or logs.
"""
import base64
import json
import os
import subprocess

ERRORS = (
    ('not logged in', 'vault_unauthenticated'),
    ('you are not logged in', 'vault_unauthenticated'),
    ('vault is locked', 'vault_locked'),
    ('invalid master password', 'unlock_rejected'),
    ('master password is required', 'unlock_rejected'),
    ('session key is invalid', 'session_expired'),
    ('not found', 'item_not_found'),
)


class BwError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def classify(text):
    low = (text or '').lower()
    for needle, code in ERRORS:
        if needle in low:
            return code
    return 'bw_failed'


def encode(obj):
    return base64.b64encode(json.dumps(obj, separators=(',', ':')).encode()).decode()


class Bw:
    def __init__(self, command, appdata, timeout=90, base_env=None):
        self.command = list(command)
        self.appdata = appdata
        self.timeout = timeout
        self.base_env = dict(base_env or {})

    def _env(self, session=None, extra=None):
        env = {'PATH': '/usr/bin:/bin', 'HOME': self.appdata, 'LANG': 'C.UTF-8',
               'BITWARDENCLI_APPDATA_DIR': self.appdata, 'BW_NOINTERACTION': 'true',
               'NODE_OPTIONS': '--max-old-space-size=384'}
        env.update(self.base_env)
        if session:
            env['BW_SESSION'] = session
        if extra:
            env.update(extra)
        return env

    def _run(self, args, session=None, extra_env=None, raw=False):
        flags = ['--nointeraction'] + (['--raw'] if raw else ['--response'])
        try:
            proc = subprocess.run(self.command + list(args) + flags, capture_output=True, text=True,
                                  env=self._env(session, extra_env), timeout=self.timeout,
                                  stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise BwError('bw_timeout') from None
        if raw:
            if proc.returncode != 0:
                raise BwError(classify(proc.stdout + proc.stderr))
            return proc.stdout.strip()
        try:
            reply = json.loads(proc.stdout)
        except ValueError:
            raise BwError(classify(proc.stdout + proc.stderr)) from None
        if not isinstance(reply, dict) or not reply.get('success'):
            raise BwError(classify(str(reply.get('message', '')) if isinstance(reply, dict) else ''))
        return reply.get('data')

    # --- session -----------------------------------------------------------
    def status(self, session=None):
        data = self._run(['status'], session)
        template = data.get('template', data) if isinstance(data, dict) else {}
        return {'status': template.get('status', 'unknown'), 'last_sync': template.get('lastSync')}

    def unlock(self, password):
        var = 'RASPBERRY_VAULT_UNLOCK'
        session = self._run(['unlock', '--passwordenv', var], extra_env={var: password}, raw=True)
        if not session or len(session) < 16 or '\n' in session:
            raise BwError('unlock_rejected')
        return session

    def lock(self):
        self._run(['lock'])

    def sync(self, session, force=False):
        self._run(['sync'] + (['--force'] if force else []), session)

    # --- reads -------------------------------------------------------------
    @staticmethod
    def _list(data):
        if isinstance(data, dict) and not data.get('continuationToken') and isinstance(data.get('data'), list):
            return data['data']
        if isinstance(data, list):
            return data
        raise BwError('bw_invalid_response')

    def list_items(self, session, search=None):
        args = ['list', 'items'] + (['--search', search] if search else [])
        return self._list(self._run(args, session))

    def list_folders(self, session):
        return self._list(self._run(['list', 'folders'], session))

    def get_item(self, session, item_id):
        data = self._run(['get', 'item', item_id], session)
        if not isinstance(data, dict) or data.get('id') != item_id:
            raise BwError('item_not_found')
        return data

    # --- writes ------------------------------------------------------------
    def create(self, session, kind, obj):
        return self._run(['create', kind, encode(obj)], session)

    def edit(self, session, kind, object_id, obj):
        return self._run(['edit', kind, object_id, encode(obj)], session)

    def delete(self, session, kind, object_id, permanent=False):
        self._run(['delete', kind, object_id] + (['--permanent'] if permanent else []), session)

    def generate(self, policy):
        if policy.get('passphrase'):
            args = ['generate', '--passphrase', '--words', str(policy['words']),
                    '--separator', policy['separator']]
            if policy.get('capitalize'):
                args.append('--capitalize')
            if policy.get('include_number'):
                args.append('--includeNumber')
        else:
            args = ['generate', '--length', str(policy['length'])]
            for key, flag in (('uppercase', '-u'), ('lowercase', '-l'), ('number', '-n'), ('special', '-s')):
                if policy.get(key):
                    args.append(flag)
        value = self._run(args, raw=True)
        if not value or '\n' in value:
            raise BwError('generate_failed')
        return value
