#!/usr/bin/python3 -ISB
"""A short list of Home Assistant configuration changes, through its own API.

The service account must be an administrator, because Home Assistant asks for
one to edit helpers, and an administrator could also open a gate. So its
credential stays with root and this program is its only user: there is no
command here that calls a device, a script or a service chosen by the caller.
Changes run from a plan approved in raspberry-admin-approval.
"""
import contextlib
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = 'http://127.0.0.1:8123'
CLIENT = BASE + '/'
ACCOUNT = 'ia-agent'
CREDENTIAL = Path('/etc/raspberry-ha-config/credential.json')
ID = '[A-Za-z0-9_-]{1,64}'
FLOW = '/api/config/config_entries/options/flow'
# Method and path. Anything else is refused before leaving this program.
ALLOWED = [(method, re.compile(path)) for method, path in (
    ('POST', '/auth/login_flow'), ('POST', f'/auth/login_flow/{ID}'), ('POST', '/auth/token'),
    ('GET', r'/api/states/sensor\.[a-z0-9_]{1,200}'),
    ('GET', r'/api/config/config_entries/entry\?domain=template'),
    ('POST', FLOW), ('POST', f'{FLOW}/{ID}'), ('DELETE', f'{FLOW}/{ID}'),
    ('POST', '/api/services/lovelace/reload_resources'))]
MAXIMUM = 4 * 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)


def need(ok, why):
    if not ok:
        raise ValueError(why)


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def call(method, path, body=None, token=None, form=False):
    need(any(method == m and p.fullmatch(path) for m, p in ALLOWED), 'action_not_allowed')
    data = None if body is None else (urllib.parse.urlencode(body) if form else json.dumps(body)).encode()
    headers = {'Content-Type': 'application/x-www-form-urlencoded' if form else 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    try:
        with OPENER.open(urllib.request.Request(BASE + path, data, headers, method=method), timeout=20) as answer:
            return json.loads(answer.read(MAXIMUM) or b'null')
    except urllib.error.HTTPError as error:
        # The body could repeat what was sent, so only the code is reported.
        raise ValueError(f'home_assistant_{error.code}') from None
    except (OSError, ValueError):
        raise ValueError('home_assistant_unavailable') from None


def enroll():
    """The owner types the password here. It is used once and never stored."""
    need(sys.stdin.isatty(), 'terminal_required')
    need(not CREDENTIAL.exists(), 'already_enrolled')
    password = getpass.getpass(f'Senha do usuario {ACCOUNT}: ')
    flow = call('POST', '/auth/login_flow', {'client_id': CLIENT, 'handler': ['homeassistant', None],
                                             'redirect_uri': CLIENT})
    done = call('POST', '/auth/login_flow/' + flow['flow_id'],
                {'client_id': CLIENT, 'username': ACCOUNT, 'password': password})
    need(done.get('type') == 'create_entry', 'login_refused')
    issued = call('POST', '/auth/token', {'grant_type': 'authorization_code', 'code': done['result'],
                                          'client_id': CLIENT}, form=True)
    entries(issued['access_token'])
    CREDENTIAL.parent.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(CREDENTIAL, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump({'refresh_token': issued['refresh_token']}, stream)
        stream.flush()
        os.fsync(stream.fileno())
    return 'enrolled'


def session():
    try:
        fd = os.open(CREDENTIAL, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        raise ValueError('not_enrolled') from None
    with os.fdopen(fd) as stream:
        info = os.fstat(fd)
        need(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600,
             'credential_exposed')
        refresh = json.load(stream)['refresh_token']
    return call('POST', '/auth/token', {'grant_type': 'refresh_token', 'refresh_token': refresh,
                                        'client_id': CLIENT}, form=True)['access_token']


def entries(token):
    return call('GET', '/api/config/config_entries/entry?domain=template', token=token)


def suggested(schema):
    """The current options, as the form of Home Assistant presents them."""
    found = {}
    for field in schema:
        if 'schema' in field:
            found[field['name']] = suggested(field['schema'])
        elif 'suggested_value' in (field.get('description') or {}):
            found[field['name']] = field['description']['suggested_value']
        elif 'default' in field:
            found[field['name']] = field['default']
    return found


def opened(token, title):
    match = [e for e in entries(token) if e['title'] == title]
    need(len(match) == 1 and match[0]['state'] == 'loaded' and match[0]['supports_options'], 'helper_refused')
    form = call('POST', FLOW, {'handler': match[0]['entry_id']}, token)
    try:
        need(form.get('type') == 'form' and form.get('step_id') == 'sensor', 'helper_refused')
        options = suggested(form['data_schema'])
        need(type(options.get('state')) is str, 'helper_refused')
    except BaseException:
        close(token, form)
        raise
    return form, options


def close(token, form):
    if 'flow_id' in form:
        call('DELETE', f'{FLOW}/{form["flow_id"]}', token=token)


def template(token, title):
    form, options = opened(token, title)
    close(token, form)
    return options


def set_template(title, before, source):
    """Only the state model changes, and only from the reviewed one."""
    model = Path(source).read_text().rstrip()
    need(re.fullmatch('[0-9a-f]{64}', before) and model, 'usage')
    token = session()
    form, options = opened(token, title)
    wanted = dict(options, state=model)
    try:
        need(sha(options['state'].rstrip()) == before, 'baseline_changed')
        result = call('POST', f'{FLOW}/{form["flow_id"]}', wanted, token)
        need(result.get('type') == 'create_entry', 'model_refused')
    except ValueError:
        # An invalid model is answered with an error and leaves the form open.
        with contextlib.suppress(ValueError):
            close(token, form)
        raise
    need(template(token, title) == wanted, 'result_differs')
    return sha(model)


def reload_resources():
    call('POST', '/api/services/lovelace/reload_resources', {}, session())
    return 'reloaded'


def main(args):
    os.umask(0o077)
    need(os.geteuid() == 0, 'root_required')
    actions = {'enroll': (0, enroll), 'reload-resources': (0, reload_resources), 'set-template': (3, set_template),
               'template': (1, lambda title: sha(template(session(), title)['state'].rstrip())),
               'state': (1, lambda name: json.dumps(call('GET', '/api/states/' + name, token=session()),
                                                    ensure_ascii=False))}
    need(args and args[0] in actions and len(args) - 1 == actions[args[0]][0], 'usage')
    print(actions[args[0]][1](*args[1:]))


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except ValueError as refusal:
        raise SystemExit('refused: ' + str(refusal)) from None
