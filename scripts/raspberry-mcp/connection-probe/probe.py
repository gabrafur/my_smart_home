#!/usr/bin/python3
"""Test the routes the AI services use to reach the house and write plain facts for Home Assistant and Node-RED.

Why outside Node-RED: its container cannot reach the loopback transports or the MCP Unix socket. This
program only observes. Limits, confirmation, notices and what counts as a failure live in the visual tab
`monitoramento_conexoes_ia`.

Every run (each minute): systemd units, tunnel health and last contact, and the public Claude route,
which must ask for a login. Every 15 minutes, or sooner after a failure or when a service reads the tool list
again: the tool list and its fingerprint, plus a real call of each tool in CALLS. Every other tool is only confirmed in the list and is never called. Answers are
discarded: no result, argument, address, token or identifier is written. The one exception is the entity list the
assistants read (`ha_states_read`): every page is read and only counts and the ids of entities with a problem are kept,
never a value. That list already leaves people, places and addresses out.
"""
from contextlib import contextmanager
import hashlib
from http.client import HTTPConnection, HTTPException
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

TARGET = '/mnt/data/docker/homeassistant/.mcp-connections/status.json'
FACTS = '/run/raspberry-mcp-probe-facts/facts.json'  # written by facts.py, in its own confined unit
MCP_SOCKET = '/run/raspberry-mcp/mcp.sock'
EDGE_KEY = '/var/lib/raspberry-mcp-edgekey/token'
GATEWAY, EDGE = ('127.0.0.1', 8765), 'http://127.0.0.1:8766'
VAULT_EDGE = 'http://127.0.0.1:8767'  # Same public address, mounted at /cofre.
PROTOCOL = '2025-06-18'
FULL_EVERY, RETRY_LIMIT, REREAD_AFTER = 15 * 60, 3, 5 * 60
MAX_RESPONSE = 2 * 1024 * 1024
FULL_BUDGET = 60  # seconds for the whole test, both routes together
CLOSING = 2  # seconds of each route kept to end its session
PAUSE = 1  # seconds before the only second try of a refused read: the service refuses one now and then
# The gateway serves one request at a time and ends each of these within 12 s of receiving it, or as soon as the client
# leaves. A call only starts with room for its whole answer, so the probe never leaves the gateway busy behind it. ha_states_read may hold it for 45 s: only the socket
# route, which has a process of its own, reads the entity list.
GATEWAY_ANSWER = 13
# The socket admits four connections and the ChatGPT tunnel keeps one. While somebody else is there, or systemd does not
# say, each route waits for the next minute; after an hour of waiting it only waits when its own connection would leave
# none free, or while the number is unknown.
SHARED, CROWDED, PATIENCE = 2, 3, 3600
UNITS = {'chatgpt': 'raspberry-mcp-tunnel.service', 'claude': 'raspberry-mcp-edge.service',
         'gateway': 'raspberry-mcp-http.service', 'socket': 'raspberry-mcp.socket',
         'vault_chatgpt': 'raspberry-vault-tunnel.service', 'vault_claude': 'raspberry-vault-edge.service'}
UNIT_STATES = {'active', 'inactive', 'failed', 'activating', 'deactivating', 'reloading'}
HOST = {'host': 'raspberry'}
# Read-only tools with fixed arguments. Anything that acts, costs money, returns private text or needs an
# existing identifier stays out on purpose.
EDGE_CALLS = {
    'service_health': HOST, 'service_versions': HOST, 'disk_space': HOST, 'backup_results': HOST,
    'log_summary': {**HOST, 'service': 'nodered'}, 'maintenance_capabilities': HOST, 'host_diagnostics': HOST,
    'service_diagnostics': {**HOST, 'service': 'homeassistant'}, 'events_status': HOST,
}
CALLS = {
    'project_files': {**HOST, 'category': 'docs', 'offset': 0}, 'ha_lights_read': HOST,
    'ha_actions_read': HOST, 'ha_entities_read': HOST, 'household_status_read': HOST,
    'nodered_flow_errors_read': HOST, 'zigbee_devices_read': HOST, 'router_read': HOST,
    'infrastructure_read': {**HOST, 'view': 'host'}, 'codex_repair_capabilities': HOST,
}
# The ordinary Claude connector. The local key may carry more: the diagnostic tools that only Claude Duet gets.
CLAUDE_TOOLS = frozenset({*EDGE_CALLS, 'operation_status', 'admin_action_status'})
ENTITY_TOOL, ENTITY_PAGE, ENTITY_PAGES, PROBLEMS = 'ha_states_read', 300, 5, 40
# Every name each route has to announce. One that is missing makes the test try again soon, like a call that failed.
EXPECTED = {'claude': CLAUDE_TOOLS, 'chatgpt': frozenset({*CLAUDE_TOOLS, *CALLS, ENTITY_TOOL})}
ENTITY_ID = re.compile(r'[a-z_]{1,32}\.[a-z0-9_]{1,80}')
TOOL_NAME = re.compile(r'[a-z][a-z0-9_]{1,63}')


class ProbeError(Exception):
    """A short fixed code; the text of the other side is never kept."""


@contextmanager
def limit(seconds):
    """An absolute end. The timeout of a socket starts again at every byte, so a slow answer could pass it."""
    def stop(*_args):
        raise ProbeError('no_answer')
    before = signal.signal(signal.SIGALRM, stop)
    signal.setitimer(signal.ITIMER_REAL, max(0.05, seconds))
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, before)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args):
        return None


OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)


def fetch(method, url, timeout=10, limit=1024 * 1024):
    """(status, milliseconds, body); status None when nobody answered."""
    request = urllib.request.Request(url, method=method, data=b'{}' if method == 'POST' else None,
                                     headers={'Content-Type': 'application/json'})
    started = time.monotonic()
    try:
        with OPENER.open(request, timeout=timeout) as reply:
            status, body = reply.status, reply.read(limit)
    except urllib.error.HTTPError as error:
        status, body = error.code, b''
        error.close()
    except (OSError, ValueError, HTTPException):
        return None, None, b''
    return status, round((time.monotonic() - started) * 1000), body


def read_text(path, limit=1024 * 1024):
    try:
        with open(path, 'rb') as source:
            return source.read(limit).decode('utf-8', 'replace')
    except OSError:
        return ''


def units(run=subprocess.run):
    states = dict.fromkeys(UNITS, 'unknown')
    try:
        output = run(['/usr/bin/systemctl', '--no-pager', 'show', '--property=Id,ActiveState', *UNITS.values()],
                     capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return states
    roles = {unit: role for role, unit in UNITS.items()}
    for block in output.split('\n\n'):
        fields = dict(line.split('=', 1) for line in block.splitlines() if '=' in line)
        if fields.get('Id') in roles and fields.get('ActiveState') in UNIT_STATES:
            states[roles[fields['Id']]] = fields['ActiveState']
    return states


def started(unit, run=subprocess.run):
    """Unix time a unit last started. The tunnel keeps the tool list it read at that moment."""
    try:
        value = run(['/usr/bin/systemctl', '--no-pager', '--timestamp=unix', 'show', '--value',
                     '--property=ActiveEnterTimestamp', unit], capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return int(value[1:]) if re.fullmatch(r'@\d{9,11}', value) else None


def metric(text, name, *labels):
    """Sum of one Prometheus counter or gauge, or None when it is absent."""
    found = [line.rsplit(' ', 1)[1] for line in text.splitlines()
             if re.match(re.escape(name) + r'[{ ]', line) and all(label in line for label in labels)]
    try:
        return sum(float(value) for value in found) if found else None
    except ValueError:
        return None


def moved(previous, name, value, now):
    """When a counter last grew; the tunnel restarts it from zero."""
    before = previous.get(name) or {}
    if value is None:
        return before or None
    count, old = int(value), before.get('count')
    grew = old is not None and (count > old or 0 < count < old)
    return {'count': count, 'at': int(now) if grew else before.get('at')}


def tunnel(previous, now, url):
    if not re.fullmatch(r'http://127\.0\.0\.1:\d{1,5}/?', url or ''):
        return {'ready': None, 'reason': 'health_address_missing', 'last_contact_at': None,
                **{key: previous.get(key) for key in ('requests', 'calls', 'lists')}}
    url = url.rstrip('/')
    status, _, _ = fetch('GET', url + '/readyz', 3)
    text = fetch('GET', url + '/metrics', 5)[2].decode('utf-8', 'replace')
    contact = metric(text, 'commands_poll_last_successful_timestamp_seconds')
    calls, lists = (metric(text, 'command_end_to_end_latency_milliseconds_count', f'request_method="{method}"',
                           'latency_type="poll_to_response"') for method in ('tools/call', 'tools/list'))
    return {'ready': status == 200, 'reason': None, 'last_contact_at': int(contact) if contact else None,
            'requests': moved(previous, 'requests', metric(text, 'commands_polled_total'), now),
            'calls': moved(previous, 'calls', calls, now), 'lists': moved(previous, 'lists', lists, now)}


def connections(run=subprocess.run):
    """How many clients the MCP socket has now, or None when systemd does not say."""
    try:
        value = run(['/usr/bin/systemctl', '--no-pager', 'show', '--value', '--property=NConnections', UNITS['socket']],
                    capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return int(value) if value.isdigit() else None


def facts(now, path=FACTS):
    """What facts.py left, while it is recent."""
    try:
        value = json.loads(read_text(path))
        return value if value['schema'] == 1 and 0 <= now - value['at'] <= 300 else {}
    except (ValueError, KeyError, TypeError):
        return {}


def claude_routes(edge=EDGE, vault=VAULT_EDGE):
    """The public address must answer and ask for a login: 401 is the healthy answer without a token."""
    paths = {'claude': '/mcp', 'duet': '/duet/mcp', 'vault': '/cofre/mcp'}  # Funnel strips /cofre.
    inside = {'claude': edge + '/mcp', 'duet': edge + '/duet/mcp', 'vault': vault + '/mcp'}
    local = {name: fetch('POST', url, 5)[0] for name, url in inside.items()}
    try:
        base = json.loads(fetch('GET', edge + '/.well-known/oauth-authorization-server', 5)[2])['issuer']
        valid = urlsplit(base).scheme == 'https' and urlsplit(base).path in ('', '/')
    except (ValueError, KeyError, TypeError):
        valid = False
    routes = {}
    for name, path in paths.items():
        public, ms = None, None
        if valid and local[name] == 401:
            public, ms, _ = fetch('POST', base.rstrip('/') + path, 10)
        routes[name] = {'local': local[name], 'public': public, 'ms': ms}
    return routes


class SocketRoute:
    """The route of the ChatGPT tunnel: one JSON message per line on the Unix socket."""

    def __init__(self, path=MCP_SOCKET):
        self.connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.timeout = 20
        self.connection.settimeout(self.timeout)
        try:
            self.connection.connect(path)
        except OSError:
            self.connection.close()
            raise ProbeError('socket_unavailable')
        self.reader = self.connection.makefile('rb')

    def send(self, message):
        try:
            self.connection.settimeout(self.timeout)
            self.connection.sendall(json.dumps(message, separators=(',', ':')).encode() + b'\n')
            if 'id' not in message:
                return None
            raw = self.reader.readline(MAX_RESPONSE + 1)
        except OSError:
            raise ProbeError('no_answer')
        if not raw.endswith(b'\n'):
            raise ProbeError('closed_without_answer')
        return json.loads(raw)

    def close(self):
        self.reader.close()
        self.connection.close()


class GatewayRoute:
    """The route of Claude after the login: the local gateway with the restricted read-only key."""

    def __init__(self, key, address=GATEWAY):
        self.address, self.session, self.timeout = address, None, 20
        self.headers = {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json',
                        'Accept': 'application/json, text/event-stream'}

    def request(self, method, message=None):
        connection, done = HTTPConnection(*self.address, timeout=self.timeout), False
        try:
            extra = {'Mcp-Session-Id': self.session, 'MCP-Protocol-Version': PROTOCOL} if self.session else {}
            connection.request(method, '/mcp', None if message is None else json.dumps(message),
                               {**self.headers, **extra})
            reply = connection.getresponse()
            body, done = reply.read(MAX_RESPONSE), True
            return reply.status, reply.getheader('Mcp-Session-Id'), body
        except (OSError, HTTPException):
            raise ProbeError('gateway_unavailable')
        finally:
            if not done and connection.sock:
                # Giving up aborts the connection, which tells the gateway to stop waiting for this read.
                connection.sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
            connection.close()

    def send(self, message):
        status, session, body = self.request('POST', message)
        if status == 503 and b'session_limit' in body:
            raise ProbeError('busy')  # Claude is using it right now, which proves the route.
        if status not in (200, 202):
            raise ProbeError({401: 'key_refused', 403: 'tool_refused', 503: 'socket_unavailable',
                              504: 'no_answer'}.get(status, 'unexpected_answer'))
        self.session = session or self.session
        return json.loads(body) if body else None

    def close(self):
        if self.session:
            try:
                self.request('DELETE')
            except ProbeError:
                pass


def kind_of(row):
    """What the assistant gets for one entity. The broker decides `available`; here it only gets a name."""
    if row.get('state') == 'missing':
        return 'gone'
    if row.get('collection_error'):
        return 'error'
    if row.get('available') is True:
        return 'online'
    return {'unavailable': 'offline', 'unknown': 'empty', None: 'empty'}.get(row.get('state'), 'late')


def entity_list(ask):
    """The dynamic list as an assistant receives it, page by page. `complete` means every announced entity arrived
    from one capture. The nightly review can replace the list between two pages, so a changed capture reads again once."""
    facts = {'total': None, 'read': 0, 'complete': False, 'reason': None, 'kinds': {}, 'problems': [], 'waiting': None}
    for _ in range(2):
        rows, offset, capture = {}, 0, None
        for _ in range(ENTITY_PAGES):
            page = ask({**HOST, 'offset': offset, 'page_size': ENTITY_PAGE})
            if page.get('state') != 'observed':
                reason = page.get('collection_error') or page.get('reason')
                return {**facts, 'reason': reason if TOOL_NAME.fullmatch(reason or '') else 'no_reading'}
            if capture not in (None, page['capture_id']):
                break
            capture, facts['total'] = page['capture_id'], int(page['total'])
            rows.update((row['entity_id'], kind_of(row)) for row in page['entities'])
            offset = page.get('next_offset')
            if offset is None:
                break
        if offset is None:
            break
    kinds = {kind: list(rows.values()).count(kind) for kind in ('online', 'offline', 'empty', 'late', 'gone', 'error')}
    complete = offset is None and len(rows) == facts['total'] > 0
    problems = sorted((kind, name) for name, kind in rows.items() if kind not in ('online', 'empty') and ENTITY_ID.fullmatch(name))
    facts.update(read=len(rows), complete=complete, reason=None if complete else 'incomplete', kinds=kinds,
                 problems=[{'id': name, 'kind': kind} for kind, name in problems[:PROBLEMS]])
    # New in the house and still outside the list: the nightly review adds them.
    try:
        facts['waiting'] = int(ask({**HOST, 'view': 'coverage', 'page_size': 1})['totals']['out_of_scope'].get('pending_nightly_review', 0))
    except (ProbeError, ValueError, KeyError, TypeError, AttributeError):
        pass  # Not measured is not zero, and does not undo the list that arrived.
    return facts


def check(open_route, calls, only=None, clock=time.monotonic, budget=FULL_BUDGET, answer=0):
    """Tool names of one route and the result of each allowed call. One attempt each, or two when refused. `only` narrows the names to
    what the service itself gets, when the local key carries more; `wide` keeps the names of all, which Duet gets.
    A read that answers with a refusal is asked once more after PAUSE, when there is time; only the last answer counts.
    `answer` is the longest time the other side may take: nothing starts with less than that left. `partial` means that
    something planned was not measured."""
    ends, route = clock() + budget - CLOSING, None
    result = {'ok': False, 'reason': None, 'names': [], 'print': None, 'calls': {}, 'entities': None, 'wide': [], 'partial': True}

    def send(message):
        left = ends - clock()
        if left <= answer:
            raise ProbeError('out_of_time')
        route.timeout = min(20, max(1, left))
        with limit(min(20, left)):
            return route.send(message)
    try:
        with limit(min(20, budget - CLOSING)):
            route = open_route()
        hello = send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {
            'protocolVersion': PROTOCOL, 'capabilities': {}, 'clientInfo': {'name': 'connection-probe', 'version': '1'}}})
        if 'result' not in hello:
            raise ProbeError('refused_to_start')
        send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
        listed = send({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list', 'params': {}})
        tools = sorted((tool for tool in listed['result']['tools'] if TOOL_NAME.fullmatch(tool['name'])), key=lambda tool: tool['name'])
        reads_entities = any(tool['name'] == ENTITY_TOOL for tool in tools)
        result['wide'] = [tool['name'] for tool in tools if only is not None]
        tools = [tool for tool in tools if only is None or tool['name'] in only]
        result['names'] = sorted({tool['name'] for tool in tools})
        # Name, text and parameters together: any change means the services must read the list again.
        result['print'] = hashlib.sha256(json.dumps(tools, sort_keys=True).encode()).hexdigest()[:16]
        result['ok'] = bool(result['names'])
        for number, name in enumerate(sorted(set(calls) & set(result['names'])), 3):
            if clock() >= ends - answer:
                return result  # The rest keeps no result: not tested is not a failure.
            for identifier in (number, number + 500):
                at = clock()
                try:
                    reply = send({'jsonrpc': '2.0', 'id': identifier, 'method': 'tools/call',
                                  'params': {'name': name, 'arguments': calls[name]}})
                except ProbeError:
                    if clock() >= ends - 1:
                        return result  # The budget cut the wait short, so this answer was not measured.
                    raise
                outcome = reply.get('result')
                good = isinstance(outcome, dict) and outcome.get('isError') is not True
                result['calls'][name] = {'ok': good, 'ms': round((clock() - at) * 1000)}
                if good or clock() + PAUSE >= ends - answer:
                    break
                if identifier == number:
                    time.sleep(PAUSE)
        if reads_entities and only is None:
            if clock() >= ends:
                return result
            numbers, at = iter(range(1000, 2000)), clock()

            def ask(arguments):
                reply = send({'jsonrpc': '2.0', 'id': next(numbers), 'method': 'tools/call',
                              'params': {'name': ENTITY_TOOL, 'arguments': arguments}})
                return reply['result']['structuredContent']
            try:
                result['entities'] = entity_list(ask)
            except (ProbeError, ValueError, KeyError, TypeError, AttributeError):
                if clock() >= ends - 1:
                    return result
                result['entities'] = {'total': None, 'read': 0, 'complete': False, 'reason': 'no_answer', 'kinds': {},
                                      'problems': [], 'waiting': None}
            result['calls'][ENTITY_TOOL] = {'ok': result['entities']['complete'], 'ms': round((clock() - at) * 1000)}
        result['partial'] = False
    except ProbeError as error:
        result.update(ok=False, reason=str(error))
    except (ValueError, KeyError, TypeError, AttributeError):
        result.update(ok=False, reason='unexpected_answer')
    finally:
        if route:
            try:
                with limit(CLOSING):
                    route.close()
            except ProbeError:
                pass  # The other side ends an idle session by itself.
    return result


def crowded(waiting_since, now):
    """Whether the test must give way. Our own last session may take a moment to leave, so it looks up to three times."""
    for turn in range(3):
        if turn:
            time.sleep(1)
        count = connections()
        if count is not None and (count < SHARED or count < CROWDED and now - waiting_since >= PATIENCE):
            return False
    return True


def full_test(previous, now, due, clock=time.monotonic):
    """Test the routes in `due`. Each keeps its own date: what was not tested now stays with the date it had."""
    ends, routes = clock() + FULL_BUDGET, dict(previous.get('routes') or {})
    waiting = {name: at for name, at in (previous.get('waiting') or {}).items() if name not in due}
    # The first of two routes always leaves half of the time.
    for left, name in zip(range(len(due), 0, -1), due):
        since = (previous.get('waiting') or {}).get(name, int(now))
        if crowded(since, now):
            waiting[name] = since
            continue
        budget = (ends - clock()) / left
        if name == 'claude':
            key = read_text(EDGE_KEY, 100).strip()
            route = check(lambda: GatewayRoute(key), EDGE_CALLS, CLAUDE_TOOLS, budget=budget, answer=GATEWAY_ANSWER)
        else:
            route = check(SocketRoute, CALLS, budget=budget)
        if route['reason'] == 'busy':  # Both places of the key are taken: somebody is using it.
            waiting[name] = since
            continue
        failed = not route['ok'] or not all(call['ok'] for call in route['calls'].values()) \
            or not EXPECTED[name] <= set(route['names'])
        again = (routes.get(name) or {}).get('retries', 0) + 1 if failed or route['partial'] else 0
        routes[name] = {**route, 'tested_at': int(now), 'retries': again}
    return {'tested_at': min((route['tested_at'] for route in routes.values()), default=None), 'routes': routes, 'waiting': waiting}


def collect(previous, now, save=lambda value: None):
    """The facts of this minute, with the last full test. They are always saved before a new full test starts, so a slow
    answer never costs the reading; the test then takes at most FULL_BUDGET and is saved with them."""
    tools, own = previous.get('tools') or {'tested_at': None, 'routes': {}, 'waiting': {}}, facts(now)
    use, vault = own.get('use') or {}, own.get('vault_use')  # The vault has its own edge; who logs in there is Claude.
    bridge = tunnel(previous.get('tunnel') or {}, now, own.get('tunnel_url'))

    def due(name):
        route = tools['routes'].get(name)
        if not route:
            return True
        age = now - route['tested_at']
        # A service that just read the list got the present one: test now, so the change is not dated after it.
        reread = ((bridge.get('lists') or {}).get('at') or 0) > route['tested_at'] if name == 'chatgpt' else \
            age >= REREAD_AFTER and any((one['list_at'] or 0) > route['tested_at'] for one in use.values())
        return not 0 <= age < FULL_EVERY - 30 or 0 < route['retries'] < RETRY_LIMIT or reread
    value = {'schema': 1, 'checked_at': int(now), 'units': units(),
             'tunnel': {**bridge, 'started_at': started(UNITS['chatgpt'])},
             'vault_tunnel': tunnel(previous.get('vault_tunnel') or {}, now, own.get('vault_tunnel_url')),
             'claude': claude_routes(), 'use': {**use, **({'vault': vault} if vault else {})}, 'tools': tools}
    wanted = [name for name in ('claude', 'chatgpt') if due(name)]
    if wanted:
        save(value)
        value = {**value, 'tools': full_test(tools, now, wanted)}
    return value


def write(value):
    """Only this account and its group: it has the use of the assistants and the ids of entities with a problem.
    Home Assistant reads it as the administrator of its container."""
    temporary = TARGET + '.tmp'
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o640)
    with os.fdopen(fd, 'w') as output:
        json.dump(value, output, separators=(',', ':'))
    os.replace(temporary, TARGET)


def main(argv=None):
    dry = (sys.argv[1:] if argv is None else argv) == ['--dry-run']
    try:
        previous = json.loads(read_text(TARGET) or '{}')
        previous = previous if isinstance(previous, dict) and previous.get('schema') == 1 else {}
    except ValueError:
        previous = {}
    if dry:
        print(json.dumps(collect({}, time.time()), separators=(',', ':')))
        return 0
    write(collect(previous, time.time(), write))
    return 0


if __name__ == '__main__':
    sys.exit(main())
