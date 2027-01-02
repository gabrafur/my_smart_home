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
import subprocess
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
    # Read only, for the check after a restart: the state reader of the AIs does not show these five.
    ('GET', r'/api/states/(climate\.ar_condicionado_quarto_principal|input_boolean\.claude_alertas_iphone'
            r'|button\.acionar_portao_de_pedestres|switch\.rele_acionador_portao|switch\.rele_abertura_portao_pedestre)'),
    ('GET', r'/api/config/config_entries/entry\?domain=template'),
    ('POST', FLOW), ('POST', f'{FLOW}/{ID}'), ('DELETE', f'{FLOW}/{ID}'),
    ('POST', '/api/services/homeassistant/reload_custom_templates'),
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


def call(method, path, body=None, token=None, form=False, seconds=20):
    need(any(method == m and p.fullmatch(path) for m, p in ALLOWED), 'action_not_allowed')
    data = None if body is None else (urllib.parse.urlencode(body) if form else json.dumps(body)).encode()
    headers = {'Content-Type': 'application/x-www-form-urlencoded' if form else 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    try:
        with OPENER.open(urllib.request.Request(BASE + path, data, headers, method=method), timeout=seconds) as answer:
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


def session(seconds=20):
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
                                        'client_id': CLIENT}, form=True, seconds=seconds)['access_token']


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


# Hashes of the three published views in resumo, acessos, gravador order.
# No full dashboard, user list, arbitrary card or WebSocket method from stdin.
SECURITY_VIEWS = {
    'painel-seguranca': '88a52e5c573c3277aa3a79e2d88f16be1f96854e0d67673ada9d8b6a8c045ef0',
    'seguranca-en': '0f108284c2bd8cb33f6876586643d3efacdd62a6971c9abe976f3c4059eab89d',
}

# Use the host's Node WebSocket implementation. Secrets travel only over stdin.
SECURITY_CLIENT = r"""
const {createHash} = require('node:crypto');
const {url_path, before, after, mode, views, auth} = JSON.parse(require('node:fs').readFileSync(0));
const canonical = v => Array.isArray(v) ? v.map(canonical) :
  v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k,canonical(v[k])])) : v;
const digest = v => createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const fail = () => process.exit(1);
const ws = new WebSocket('ws://127.0.0.1:8123/api/websocket');
const send = obj => ws.send(JSON.stringify(obj));
const read = id => send({id, type:'lovelace/config', url_path, force:true});
const target = ['apply','check'].includes(mode) ? after : before;
let stage = 'auth_required';
ws.onerror = ws.onclose = fail;
ws.onmessage = event => {
  const msg = JSON.parse(event.data);
  if (stage === 'auth_required' && msg.type === stage) {
    stage = 'auth_ok';
    return send({type:'auth',access_token:auth});
  }
  if (stage === 'auth_ok' && msg.type === stage) {
    stage = 1;
    return read(stage);
  }
  if (msg.type !== 'result' || msg.success !== true || msg.id !== stage) fail();
  if (stage === 2) {
    stage = 3;
    return read(stage);
  }
  const cfg = msg.result;
  const current = digest(cfg);
  if (current === target) {
    ws.onclose = () => process.exit(0);
    return ws.close();
  }
  if (stage !== 1 || !['apply','rollback'].includes(mode)) fail();
  const adding = mode === 'apply';
  if (current !== (adding ? before : after)) fail();
  const original = adding ? cfg.views : cfg.views.slice(3);
  if (original.some(v => views.some(n => n.path === v.path))) fail();
  if (!adding && digest(cfg.views.slice(0,3)) !== digest(views)) fail();
  const config = {...cfg, views: adding ? [...views,...original] : original};
  if (digest(config) !== target) fail();
  stage = 2;
  send({id:stage, type:'lovelace/config/save', url_path, config});
};
"""


# The two camera dashboards kept in storage. Title, icon and access live here; the views come from the sealed plan.
CAMERA_DASHBOARDS = {
    'house-cameras-pt': {'title': 'Câmeras', 'icon': 'mdi:cctv', 'show_in_sidebar': True, 'require_admin': False},
    'house-cameras': {'title': 'Cameras', 'icon': 'mdi:cctv', 'show_in_sidebar': True, 'require_admin': True},
}
CAMERA_ACTIONS = ('navigate', 'more-info', 'none', 'fire-dom-event', 'toggle')
CAMERA_ENTITY = r'(camera|input_boolean|input_select|input_datetime)\.cftv_[a-z0-9_]+'
CAMERA_GATE = {'button': 'button.acionar_portao_da_garagem', 'sensor': 'sensor.security_access_garage',
               'contact': 'binary_sensor.sensor_portao_garagem_carros_contact'}
CAMERA_CLIENT = r"""
const {createHash} = require('node:crypto');
const {url_path, mode, meta, config, auth} = JSON.parse(require('node:fs').readFileSync(0));
const canonical = v => Array.isArray(v) ? v.map(canonical) :
  v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k,canonical(v[k])])) : v;
const digest = v => createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const need = ok => { if (!ok) process.exit(1); };
const ws = new WebSocket('ws://127.0.0.1:8123/api/websocket');
const waiting = new Map();
let last = 0;
const ask = (type, data = {}) => new Promise(done => {
  const id = ++last;
  waiting.set(id, done);
  ws.send(JSON.stringify({id, type, ...data}));
});
const find = async () => {
  const list = await ask('lovelace/dashboards/list');
  need(list.success);
  return list.result.find(row => row.url_path === url_path);
};
// 'same', 'empty' (created without views) or 'other'.
const views = async () => {
  const read = await ask('lovelace/config', {url_path, force: true});
  if (read.success) return digest(read.result) === digest(config) ? 'same' : 'other';
  need(read.error?.code === 'config_not_found');
  return 'empty';
};
const ours = row => row.mode === 'storage' && Object.keys(meta).every(key => row[key] === meta[key]);
const run = async () => {
  let row = await find();
  if (mode === 'precheck') {
    // Any account lists the dashboards; only an administrator creates them.
    const me = await ask('auth/current_user');
    return need(!row && me.success && me.result.is_admin === true);
  }
  if (mode === 'apply') {
    if (!row) need((await ask('lovelace/dashboards/create', {url_path, mode: 'storage', ...meta})).success);
    row = await find();
    need(row && ours(row));
    const now = await views();
    need(now !== 'other');
    if (now === 'empty') need((await ask('lovelace/config/save', {url_path, config})).success);
  }
  if (mode === 'rollback') {
    if (!row) return;
    need(ours(row) && await views() !== 'other');
    need((await ask('lovelace/dashboards/delete', {dashboard_id: row.id})).success);
    return need(!await find());
  }
  row = await find();
  need(row && ours(row) && await views() === 'same');
};
ws.onerror = ws.onclose = () => process.exit(1);
ws.onmessage = event => {
  const msg = JSON.parse(event.data);
  if (msg.type === 'auth_required') return ws.send(JSON.stringify({type: 'auth', access_token: auth}));
  if (msg.type === 'auth_ok') return run().then(() => process.exit(0), () => process.exit(1));
  need(msg.type === 'result' && waiting.has(msg.id));
  waiting.get(msg.id)(msg);
  waiting.delete(msg.id);
};
"""


def only_shows(node):
    """Camera views may open pages and details and flip the playback helpers, never run a service.

    The one exception is the garage button of camera-still-card, which refuses to exist without its question."""
    if isinstance(node, str) and re.fullmatch(r'[a-z_]+\.[a-z0-9_]+', node):
        return bool(re.fullmatch(CAMERA_ENTITY, node))
    if isinstance(node, list):
        return all(map(only_shows, node))
    if not isinstance(node, dict):
        return True
    if 'gate' in node:
        gate = node['gate']
        if not (node.get('type') == 'custom:camera-still-card' and type(gate) is dict and set(gate) == {*CAMERA_GATE, 'name', 'text'}
                and all(gate[key] == value for key, value in CAMERA_GATE.items())
                and all(type(gate[key]) is str and gate[key] for key in ('name', 'text'))):
            return False
        node = {key: value for key, value in node.items() if key != 'gate'}
    for key, value in node.items():
        if key in ('perform_action', 'service', 'action') and isinstance(value, str) and (
                key != 'action' or value not in CAMERA_ACTIONS):
            return False
        if isinstance(value, dict) and value.get('action') == 'toggle' and not str(node.get('entity')).startswith('input_boolean.cftv_'):
            return False
    return all(map(only_shows, node.values()))


def camera_dashboard(mode, route, expected):
    need(route in CAMERA_DASHBOARDS and mode in ('precheck', 'apply', 'check', 'rollback')
         and re.fullmatch('[0-9a-f]{64}', expected), 'scope_refused')
    group = Path('/proc/self/cgroup').read_text().strip()
    need(re.fullmatch(r'0::/system\.slice/raspberry-admin-approval-[0-9a-f]{12}-(?:exception-)?' + mode + r'\.service', group),
         'admin_plan_required')
    raw = sys.stdin.buffer.read(262145)
    need(len(raw) <= 262144 and hashlib.sha256(raw).hexdigest() == expected, 'views_refused')
    config = json.loads(raw)
    need(type(config) is dict and set(config) == {'title', 'views'} and only_shows(config), 'views_refused')
    data = dict(mode=mode, url_path=route, meta=CAMERA_DASHBOARDS[route], config=config, auth=session(8))
    try:
        proc = subprocess.run(['/usr/bin/node', '--experimental-websocket', '-e', CAMERA_CLIENT],
                              input=json.dumps(data).encode(), stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, cwd='/', env={}, timeout=16)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError('dashboard_unconfirmed') from None
    need(proc.returncode == 0, 'dashboard_unconfirmed')
    return 'verified'


# The page the house opens first. Its old address no longer exists, so there is no way back to it here.
FRONT_PAGE = {'old': 'painel-casa', 'page': 'house-home-pt',
              'pages': ['house-home-pt', 'house-home', 'house-cameras-pt', 'house-cameras']}
CARD_URL = r'/local/house-usage-cards\.js\?v=[0-9a-f]{12}'
FRONT_CLIENT = r"""
const {mode, old, page, pages, card, auth} = JSON.parse(require('node:fs').readFileSync(0));
const need = ok => { if (!ok) process.exit(1); };
const ws = new WebSocket('ws://127.0.0.1:8123/api/websocket');
const waiting = new Map();
let last = 0;
const ask = (type, data = {}) => new Promise(done => {
  const id = ++last;
  waiting.set(id, done);
  ws.send(JSON.stringify({id, type, ...data}));
}).then(msg => { need(msg.success); return msg.result; });
const seen = []; // every value of 'core', in the order Home Assistant saved them
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const run = async () => {
  need((await ask('auth/current_user')).is_admin === true);
  // The screens must already ask for the expected card; only then may the first page change.
  const cards = (await ask('lovelace/resources')).map(row => row.url).filter(url => url.startsWith('/local/house-usage-cards.js'));
  need(cards.length === 1 && cards[0] === card);
  if (mode === 'rollback') return; // a missing dashboard may be the very reason for going back
  const panels = await ask('get_panels');
  need(pages.every(name => Object.hasOwn(panels, name)));
  await ask('frontend/subscribe_system_data', {key: 'core'});
  need(seen.length === 1);
  const current = () => seen[seen.length - 1];
  // Only the removed address is replaced. Home Assistant has no conditional save, but it reports every save in
  // order. If the owner saved something in those milliseconds, their last value stays. What cannot be told apart
  // fails, and nothing is written again over it.
  for (let tries = 0; mode === 'apply' && current()?.default_panel === old; tries++) {
    need(tries < 2);
    const at = seen.length, mine = {...current(), default_panel: page};
    await ask('frontend/set_system_data', {key: 'core', value: mine});
    const after = seen.slice(at), others = after.filter(value => !same(value, mine));
    if (!others.length) { need(after.length === 1); continue; }
    if (!same(current(), mine)) continue; // the owner saved last
    const theirs = others[others.length - 1], back = seen.length;
    need(others.length === 1);
    await ask('frontend/set_system_data', {key: 'core', value: theirs});
    need(seen.length === back + 1 && same(current(), theirs));
  }
  const now = (await ask('frontend/get_system_data', {key: 'core'})).value, chosen = now?.default_panel;
  need(same(now, current()));
  need(chosen === undefined || chosen === null || Object.hasOwn(panels, chosen) || (mode === 'precheck' && chosen === old));
};
ws.onerror = ws.onclose = () => process.exit(1);
ws.onmessage = event => {
  const msg = JSON.parse(event.data);
  if (msg.type === 'auth_required') return ws.send(JSON.stringify({type: 'auth', access_token: auth}));
  if (msg.type === 'auth_ok') return run().then(() => process.exit(0), () => process.exit(1));
  if (msg.type === 'event') return seen.push(msg.event.value);
  need(msg.type === 'result' && waiting.has(msg.id));
  waiting.get(msg.id)(msg);
  waiting.delete(msg.id);
};
"""


def front_page(mode, card):
    need(mode in ('precheck', 'apply', 'check', 'rollback') and re.fullmatch(CARD_URL, card), 'scope_refused')
    group = Path('/proc/self/cgroup').read_text().strip()
    need(re.fullmatch(r'0::/system\.slice/raspberry-admin-approval-[0-9a-f]{12}-(?:exception-)?' + mode + r'\.service', group),
         'admin_plan_required')
    data = dict(mode=mode, card=card, auth=session(8), **FRONT_PAGE)
    try:
        proc = subprocess.run(['/usr/bin/node', '--experimental-websocket', '-e', FRONT_CLIENT],
                              input=json.dumps(data).encode(), stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, cwd='/', env={}, timeout=16)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError('front_page_unconfirmed') from None
    need(proc.returncode == 0, 'front_page_unconfirmed')
    return 'verified'


def reload_templates():
    group = Path('/proc/self/cgroup').read_text().strip()
    need(re.fullmatch(r'0::/system\.slice/raspberry-admin-approval-[0-9a-f]{12}-(apply|rollback)\.service', group),
         'admin_plan_required')
    call('POST', '/api/services/homeassistant/reload_custom_templates', {}, session())
    return 'reloaded'


def security_views(mode, route, before, after):
    need(route in SECURITY_VIEWS and mode in ('precheck', 'apply', 'check', 'rollback')
         and all(re.fullmatch('[0-9a-f]{64}', item) for item in (before, after))
         and before != after, 'scope_refused')
    group = Path('/proc/self/cgroup').read_text().strip()
    need(re.fullmatch(r'0::/system\.slice/raspberry-admin-approval-[0-9a-f]{12}-' + mode + r'\.service', group),
         'admin_plan_required')
    raw = sys.stdin.buffer.read(65537)
    need(len(raw) <= 65536 and sha(raw.decode()) == SECURITY_VIEWS[route], 'views_refused')
    data = dict(mode=mode, url_path=route, before=before, after=after, views=json.loads(raw), auth=session())
    try:
        proc = subprocess.run(['/usr/bin/node', '--experimental-websocket', '-e', SECURITY_CLIENT],
                              input=json.dumps(data).encode(), stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, cwd='/', env={}, timeout=25)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError('dashboard_unconfirmed') from None
    need(proc.returncode == 0, 'dashboard_unconfirmed')
    return 'verified'


def main(args):
    os.umask(0o077)
    need(os.geteuid() == 0, 'root_required')
    actions = {'reload-templates': (0, reload_templates),
               'security-views': (4, security_views), 'camera-dashboard': (3, camera_dashboard), 'front-page': (2, front_page), 'enroll': (0, enroll), 'reload-resources': (0, reload_resources), 'set-template': (3, set_template),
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
