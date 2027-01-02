"""The probe against small local servers: no real service, credential or tool is touched."""
import importlib.util
import json
import os
from pathlib import Path
import socketserver
import sys
import tempfile
import threading
import types
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import facts  # noqa: E402
import probe  # noqa: E402

spec = importlib.util.spec_from_file_location('gateway', HERE.parent / 'portable-http' / 'gateway.py')
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)
KEY, FULL = 'a' * 64, 'b' * 64
TOOLS = sorted({*probe.EDGE_CALLS, *probe.CALLS, *gateway.EDGE_TOOLS, 'ha_states_read', 'operation_status', 'admin_action_status',
                'ha_light_set', 'change_apply'})
# The exact shape of the real broker, which also decides what is available.
spec = importlib.util.spec_from_file_location('states_broker', HERE.parent / 'ha-states' / 'broker.py')
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
NOW = 1798740000


def house(count=408, **special):
    """A list of `count` entities; `special` gives the state of the first ones, or None when it left the house."""
    ids = [f'sensor.example_{i:03}' for i in range(count)]
    policy = {'schema_version': 2, 'enabled': True, 'revoked': False, 'generated': {'n': count},
              'entities': {name: {'label': 'PRIVATE LABEL', 'attributes': []} for name in ids}}
    states = {**dict.fromkeys(ids, '21.5'), **{f'sensor.example_{key[1:]}': value for key, value in special.items()}}
    at = broker.utc(NOW - 60)
    live = [{'entity_id': name, 'state': value, 'attributes': {}, 'last_changed': at, 'last_updated': at, 'last_reported': at}
            for name, value in states.items() if value is not None]
    return policy, types.SimpleNamespace(states=lambda: live)


def answers(policy, ha, waiting=3):
    def ask(arguments):
        if arguments.get('view') == 'coverage':
            return {'state': 'observed', 'totals': {'out_of_scope': {'pending_nightly_review': waiting, 'presence': 9}}}
        return broker.handle({'name': 'ha_states_read', 'arguments': arguments}, policy, ha, clock=lambda: NOW)
    return ask


class Backend(socketserver.StreamRequestHandler):
    called, broken, house = [], set(), house(3)

    def handle(self):
        for raw in self.rfile:
            q = json.loads(raw)
            if 'id' not in q:
                continue
            result = {'protocolVersion': probe.PROTOCOL}
            if q['method'] == 'tools/list':
                result = {'tools': [{'name': name} for name in TOOLS]}
            elif q['method'] == 'tools/call':
                Backend.called.append(q['params']['name'])
                result = {'content': [{'type': 'text', 'text': 'private answer'}], 'isError': q['params']['name'] in Backend.broken}
                if q['params']['name'] == 'ha_states_read':
                    result['structuredContent'] = answers(*Backend.house)(q['params']['arguments'])
            self.wfile.write(json.dumps({'jsonrpc': '2.0', 'id': q['id'], 'result': result}).encode() + b'\n')
            self.wfile.flush()


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def serve(test, server):
    threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
    test.addCleanup(server.server_close)
    test.addCleanup(server.shutdown)
    return server


def web(test, answers):
    class Handler(BaseHTTPRequestHandler):
        def reply(self):
            status, body = answers.get((self.command, self.path), (404, b''))
            self.send_response(status)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        do_GET = do_POST = reply

        def log_message(self, *_args):
            pass
    return f'http://127.0.0.1:{serve(test, HTTPServer(("127.0.0.1", 0), Handler)).server_port}'


class ProbeTest(unittest.TestCase):
    def setUp(self):
        Backend.called, Backend.broken = [], set()
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.socket = os.path.join(self.folder.name, 'mcp.sock')

    def backend(self):
        serve(self, UnixServer(self.socket, Backend))

    def test_only_listed_read_tools_are_called_and_answers_are_dropped(self):
        self.backend()
        result = probe.check(lambda: probe.SocketRoute(self.socket), probe.CALLS)
        self.assertTrue(result['ok'])
        self.assertEqual(sorted(set(Backend.called)), sorted([*probe.CALLS, 'ha_states_read']))
        self.assertIn('ha_light_set', result['names'])
        self.assertNotIn('private', json.dumps(result))
        catalog = json.loads((HERE.parent / 'portable-http' / 'catalog.template.json').read_text())
        tools = catalog['tools'] if isinstance(catalog, dict) else catalog
        writes = {tool['name'] for tool in tools if not tool['annotations']['readOnlyHint']}
        self.assertFalse(writes & {*probe.CALLS, *probe.EDGE_CALLS})
        self.assertLessEqual(set(probe.EDGE_CALLS), gateway.EDGE_TOOLS)
        self.assertNotRegex(' '.join([*probe.CALLS, *probe.EDGE_CALLS]), r'_(set|run|apply|send|create|call|action|revoke|submit)\b')

    def test_every_entity_of_the_list_is_read_and_only_problems_are_named(self):
        policy, ha = house(408, _000='unavailable', _001='unknown', _002=None, _407='unavailable')
        facts = probe.entity_list(answers(policy, ha))
        self.assertEqual((facts['total'], facts['read'], facts['complete'], facts['reason'], facts['waiting']), (408, 408, True, None, 3))
        self.assertEqual(facts['kinds'], {'online': 404, 'offline': 2, 'empty': 1, 'late': 0, 'gone': 1, 'error': 0})
        self.assertEqual(facts['problems'], [{'id': 'sensor.example_002', 'kind': 'gone'}, {'id': 'sensor.example_000', 'kind': 'offline'},
                                             {'id': 'sensor.example_407', 'kind': 'offline'}])
        self.assertNotRegex(json.dumps(facts), 'PRIVATE|21.5')
        self.assertEqual([probe.kind_of(row) for row in ({'state': '5', 'available': False}, {'state': '5', 'collection_error': 'x'})], ['late', 'error'])

    def test_a_list_that_does_not_arrive_whole_is_not_healthy(self):
        full = answers(*house(408))

        def short(arguments):
            page = full(arguments)
            return page if arguments.get('view') else {**page, 'entities': page['entities'][:-1]}
        facts = probe.entity_list(short)
        self.assertEqual((facts['total'], facts['read'], facts['complete'], facts['reason']), (408, 406, False, 'incomplete'))
        down = probe.entity_list(answers(house()[0], types.SimpleNamespace(states=lambda: 1 / 0)))
        self.assertEqual((down['complete'], down['reason'], down['total']), (False, 'home_assistant_unreachable', None))

        def blind(arguments):
            return {'state': 'unknown'} if arguments.get('view') else full(arguments)
        facts = probe.entity_list(blind)
        self.assertEqual((facts['complete'], facts['waiting']), (True, None))

    def test_a_list_replaced_between_two_pages_is_read_again(self):
        old, new, asked = answers(*house(408)), answers(*house(410)), []

        def ask(arguments):
            asked.append(arguments)
            return (old if len(asked) == 1 else new)(arguments)
        facts = probe.entity_list(ask)
        self.assertEqual((facts['total'], facts['read'], facts['complete']), (410, 410, True))

    def test_the_answer_of_the_list_marks_the_tool(self):
        self.backend()
        result = probe.check(lambda: probe.SocketRoute(self.socket), {})
        self.assertEqual((result['calls']['ha_states_read']['ok'], result['entities']['total']), (True, 3))
        with mock.patch.object(Backend, 'house', (house(3)[0], types.SimpleNamespace(states=lambda: 1 / 0))):
            result = probe.check(lambda: probe.SocketRoute(self.socket), {})
        self.assertEqual((result['ok'], result['calls']['ha_states_read']['ok'], result['entities']['reason']), (True, False, 'home_assistant_unreachable'))
        narrow = probe.check(lambda: probe.SocketRoute(self.socket), {}, probe.CLAUDE_TOOLS)
        self.assertEqual((set(narrow['names']), narrow['calls'], narrow['entities']), (probe.CLAUDE_TOOLS, {}, None))

    def test_a_refused_read_is_asked_once_more_and_the_last_answer_counts(self):
        for refusals, budget, good, asked, slept in ((1, 60, True, 2, 1), (9, 60, False, 2, 1), (0, 60, True, 1, 0), (9, 3, False, 1, 0)):
            sent = []

            class Busy:
                def send(self, message):
                    if message['method'] == 'tools/list':
                        return {'result': {'tools': [{'name': 'disk_space'}]}}
                    if message['method'] == 'tools/call':
                        sent.append(message['id'])
                        return {'result': {'isError': len(sent) <= refusals}}
                    return {'result': {}}

                def close(self):
                    pass
            with mock.patch.object(probe.time, 'sleep') as sleep:
                result = probe.check(Busy, {'disk_space': probe.HOST}, clock=lambda: 0, budget=budget)
            self.assertEqual((result['calls']['disk_space']['ok'], len(sent), len(set(sent)), sleep.call_count, result['partial']),
                             (good, asked, asked, slept, False))

    def test_a_broken_tool_does_not_hide_the_others(self):
        self.backend()
        Backend.broken = {'disk_space'}
        with mock.patch.object(probe, 'PAUSE', 0):
            result = probe.check(lambda: probe.SocketRoute(self.socket), probe.EDGE_CALLS)
        self.assertTrue(result['ok'])
        self.assertEqual([name for name, call in result['calls'].items() if not call['ok']], ['disk_space'])

    def test_claude_route_uses_the_real_gateway_and_frees_its_session(self):
        self.backend()
        with mock.patch.object(gateway, 'UNIX_SOCKET', self.socket):
            server = serve(self, gateway.Gateway(('127.0.0.1', 0), FULL, edge_token=KEY))
            address = ('127.0.0.1', server.server_port)
            result = probe.check(lambda: probe.GatewayRoute(KEY, address), probe.EDGE_CALLS, probe.CLAUDE_TOOLS)
            self.assertTrue(result['ok'], result)
            self.assertEqual(set(result['names']), probe.CLAUDE_TOOLS)
            self.assertEqual(probe.CLAUDE_TOOLS, getattr(gateway, 'BASE_TOOLS', gateway.EDGE_TOOLS))
            self.assertEqual(set(result['wide']), gateway.EDGE_TOOLS)
            # The gateway serves one request at a time, so the long entity list never goes through it.
            self.assertIsNone(result['entities'])
            self.assertNotIn('ha_states_read', Backend.called)
            self.assertFalse({*probe.EDGE_CALLS} & gateway.DIAGNOSTIC_TOOLS)
            self.assertGreater(probe.GATEWAY_ANSWER, gateway.BACKEND_TIMEOUT)
            self.assertEqual(server.sessions, {})
            self.assertEqual(probe.check(lambda: probe.GatewayRoute('c' * 64, address), {})['reason'], 'key_refused')
            held = [probe.GatewayRoute(KEY, address) for _ in range(2)]
            for route in held:
                route.send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': probe.PROTOCOL}})
            self.assertEqual(probe.check(lambda: probe.GatewayRoute(KEY, address), {})['reason'], 'busy')
            for route in held:
                route.close()

    def full(self, previous, now, due, results, count=1):
        with mock.patch.object(probe, 'check', side_effect=results) as check, mock.patch.object(probe, 'read_text', return_value=KEY), \
                mock.patch.object(probe.time, 'sleep'), mock.patch.object(probe, 'connections', side_effect=count if callable(count) else lambda: count):
            return probe.full_test(previous, now, due), check.call_count

    def test_each_route_keeps_the_date_of_its_own_test(self):
        good = {'ok': True, 'reason': None, 'names': sorted(probe.EXPECTED['chatgpt']), 'calls': {}, 'partial': False}
        old = {'routes': {'claude': {**good, 'tested_at': 40, 'retries': 0}, 'chatgpt': {**good, 'tested_at': 50, 'retries': 0}}}
        busy = {'ok': False, 'reason': 'busy', 'names': [], 'calls': {}}
        result, _ = self.full(old, 100, ['claude', 'chatgpt'], [busy, good])
        self.assertEqual(result['routes'], {'claude': old['routes']['claude'], 'chatgpt': {**good, 'tested_at': 100, 'retries': 0}})
        self.assertEqual((result['tested_at'], result['waiting']), (40, {'claude': 100}))
        result, _ = self.full(result, 160, ['claude'], [good])
        self.assertEqual((result['tested_at'], result['waiting'], result['routes']['claude']['tested_at']), (100, {}, 160))
        # In use at the very first test: nothing was measured, so nothing is said.
        result, _ = self.full({}, 100, ['claude', 'chatgpt'], [busy, busy])
        self.assertEqual(result, {'tested_at': None, 'routes': {}, 'waiting': {'claude': 100, 'chatgpt': 100}})
        broken = {**good, 'calls': {'disk_space': {'ok': False}}}
        result, _ = self.full({}, 100, ['claude'], [broken])
        self.assertEqual(self.full(result, 160, ['claude'], [broken])[0]['routes']['claude']['retries'], 2)

    def test_a_call_to_the_gateway_only_starts_with_room_for_its_whole_answer(self):
        clock, started = [0], []

        class Serial:
            timeout = 20

            def send(self, message):
                started.append(clock[0])
                clock[0] += 12  # The slowest answer the gateway allows.
                return {'result': {'tools': [{'name': name} for name in probe.EDGE_CALLS]}}

            def close(self):
                self.closed = clock[0]
        route = Serial()
        result = probe.check(lambda: route, probe.EDGE_CALLS, probe.CLAUDE_TOOLS, clock=lambda: clock[0], budget=62, answer=probe.GATEWAY_ANSWER)
        self.assertLessEqual(max(started) + 12, 60)
        self.assertLessEqual(route.closed, 60)
        self.assertEqual((result['ok'], result['partial'], len(result['calls'])), (True, True, 1))

    def test_what_was_not_measured_is_tried_again_soon_and_only_a_few_times(self):
        cut = {'ok': True, 'reason': None, 'names': sorted(probe.EXPECTED['claude']), 'calls': {}, 'partial': True}
        state = {}
        for now, retries in ((100, 1), (160, 2), (220, 3)):
            state, _ = self.full(state, now, ['claude'], [cut])
            self.assertEqual(state['routes']['claude']['retries'], retries)
        state, _ = self.full(state, 280, ['claude'], [{**cut, 'partial': False}])
        self.assertEqual(state['routes']['claude']['retries'], 0)

    def test_a_function_missing_from_the_list_is_tried_again_soon(self):
        whole = {'ok': True, 'reason': None, 'calls': {}, 'partial': False}
        for name in ('claude', 'chatgpt'):
            for lost in sorted(probe.EXPECTED[name]):
                state, _ = self.full({}, 100, [name], [{**whole, 'names': sorted(probe.EXPECTED[name] - {lost})}])
                self.assertEqual(state['routes'][name]['retries'], 1, lost)
            state, _ = self.full(state, 160, [name], [{**whole, 'names': sorted(probe.EXPECTED[name])}])
            self.assertEqual(state['routes'][name]['retries'], 0)

    def test_unreachable_socket_is_a_fixed_reason(self):
        self.assertEqual(probe.check(lambda: probe.SocketRoute(self.socket), {})['reason'], 'socket_unavailable')

    def test_public_route_is_healthy_when_it_asks_for_a_login(self):
        edge = web(self, {('POST', '/mcp'): (401, b'{}'),
                          ('GET', '/.well-known/oauth-authorization-server'): (200, b'{"issuer":"https://house.test"}')})
        real = probe.fetch
        asked = []

        def fetch(method, url, *rest):
            if url.startswith('https://'):
                asked.append(url)
                return 401, 900, b''
            return real(method, url, *rest)
        with mock.patch.object(probe, 'fetch', fetch):
            routes = probe.claude_routes(edge, edge)
        self.assertEqual(routes, {'claude': {'local': 401, 'public': 401, 'ms': 900}, 'duet': {'local': 404, 'public': None, 'ms': None},
                                  'vault': {'local': 401, 'public': 401, 'ms': 900}})
        self.assertEqual(asked, ['https://house.test/mcp', 'https://house.test/cofre/mcp'])

    def test_tunnel_contact_and_counters(self):
        def lines(polled, calls):
            count = 'command_end_to_end_latency_milliseconds_count{latency_type="%s",request_method="tools/call",tunnel_id="secret"} %d'
            return '\n'.join(['commands_poll_last_successful_timestamp_seconds{scope="x"} 1.7986e+09', f'commands_polled_total{{a="b"}} {polled}',
                              count % ('poll_to_response', calls), count % ('enqueue_to_response', calls),
                              (count % ('poll_to_response', calls - 3)).replace('tools/call', 'tools/list')]).encode()
        answers = {('GET', '/readyz'): (200, b'ready'), ('GET', '/metrics'): (200, lines(10, 4))}
        address = web(self, answers)
        first = probe.tunnel({}, 1000, address)
        self.assertEqual((first['ready'], first['last_contact_at'], first['calls']), (True, 1798600000, {'count': 4, 'at': None}))
        self.assertEqual(first['lists'], {'count': 1, 'at': None})
        answers['GET', '/metrics'] = (200, lines(11, 4))
        second = probe.tunnel(first, 1060, address)
        self.assertEqual((second['requests'], second['calls']['at']), ({'count': 11, 'at': 1060}, None))
        answers['GET', '/metrics'] = (200, lines(2, 1))  # restarted tunnel
        self.assertEqual(probe.tunnel(second, 1120, address)['calls'], {'count': 1, 'at': 1120})
        self.assertNotIn('secret', json.dumps(second))
        for wrong in ('http://example.com', None):
            self.assertEqual(probe.tunnel(second, 1180, wrong)['reason'], 'health_address_missing')

    def test_units_and_connections(self):
        output = 'Id=raspberry-mcp-tunnel.service\nActiveState=active\n\nId=raspberry-mcp.socket\nActiveState=failed\n'
        states = probe.units(lambda *_a, **_k: types.SimpleNamespace(stdout=output))
        self.assertEqual(states, {'chatgpt': 'active', 'claude': 'unknown', 'gateway': 'unknown', 'socket': 'failed',
                                  'vault_chatgpt': 'unknown', 'vault_claude': 'unknown'})
        self.assertEqual([probe.started('x', lambda *_a, **_k: types.SimpleNamespace(stdout=text)) for text in ('@1798600000\n', '\n')],
                         [1798600000, None])
        self.assertEqual([probe.connections(lambda *_a, **_k: types.SimpleNamespace(stdout=text)) for text in ('2\n', '[not set]\n')], [2, None])

    def test_facts_keep_only_the_needed_fields(self):
        state = Path(self.folder.name) / 'state'
        state.mkdir()
        ledger = state / 'calls'
        ledger.write_text('broken\n{"at":1,"identity":"claude","tool":"disk_space","http_status":200}\n'
                          '{"at":2,"identity":"claude","tool":"log_summary","http_status":504}\n{"at":4,"identity":"duet","tool":"tools/list","http_status":200}\n{"at":3,"identity":"x","tool":"a","http_status":200}\n')
        self.assertEqual(facts.ledger(86401, facts.read_private(str(ledger))), {'claude': {'last': {'at': 2, 'tool': 'log_summary', 'ok': False}, 'day': 1, 'list_at': None},
                                                         'duet': {'last': None, 'day': 0, 'list_at': 4}})
        url = state / 'url'
        url.write_text('http://127.0.0.1:4321\n')
        found = facts.collect(86401, {'tunnel_url': str(url), 'vault_tunnel_url': str(ledger), 'use': str(ledger), 'vault_use': str(state / 'none')})
        self.assertEqual((found['tunnel_url'], found['vault_tunnel_url'], found['vault_use']), ('http://127.0.0.1:4321', None, None))
        saved = state / 'facts'
        saved.write_text(json.dumps(found))
        self.assertEqual((probe.facts(86500, saved)['use'], probe.facts(99999, saved), probe.facts(1, state / 'none')), (found['use'], {}, {}))

    def test_facts_refuse_links_and_anything_that_is_not_one_plain_file(self):
        # Root reads folders other services can write in: a link there must never lead to another file.
        state = Path(self.folder.name) / 'state'
        state.mkdir()
        secret = Path(self.folder.name) / 'secret'
        secret.write_text('http://127.0.0.1:1')
        (state / 'soft').symlink_to(secret)
        os.link(secret, state / 'hard')
        os.mkfifo(state / 'pipe')
        (state / 'folder').mkdir()
        (state / 'big').write_text('x' * 201)
        (Path(self.folder.name) / 'linked').symlink_to(state)
        for name in ('soft', 'hard', 'pipe', 'folder', 'big', 'none'):
            self.assertEqual(facts.read_private(str(state / name), 200), '', name)
        (state / 'plain').write_text('ok')
        self.assertEqual((facts.read_private(str(state / 'plain')), facts.read_private(f'{self.folder.name}/linked/plain')), ('ok', ''))

    def test_the_whole_test_has_one_time_limit_and_what_was_not_measured_is_not_a_failure(self):
        clock = [0]

        class Slow:
            timeout, asked = 20, []

            def send(self, message):
                self.asked.append(self.timeout)
                if message['method'] == 'tools/call':
                    clock[0] += self.timeout
                    raise probe.ProbeError('no_answer')
                clock[0] += 5
                return {'result': {'tools': [{'name': name} for name in probe.CALLS]}}

            def close(self):
                pass
        result = probe.check(Slow, probe.CALLS, clock=lambda: clock[0], budget=30)
        self.assertEqual((clock[0], result['ok'], result['reason'], result['calls']), (28, True, None, {}))
        clock[0] = 0
        self.assertEqual(probe.check(Slow, probe.CALLS, clock=lambda: clock[0], budget=60)['reason'], 'no_answer')
        self.assertLessEqual(max(Slow.asked), 20)
        good = {'ok': True, 'reason': None, 'names': sorted(probe.EXPECTED['chatgpt']), 'calls': {}, 'partial': False}
        with mock.patch.object(probe, 'check', return_value=good) as check, mock.patch.object(probe, 'read_text', return_value=KEY), \
                mock.patch.object(probe, 'connections', return_value=1):
            probe.full_test({}, 100, ['claude', 'chatgpt'], clock=mock.Mock(side_effect=[0, 0, 30]))
        self.assertEqual([call.kwargs['budget'] for call in check.call_args_list], [30, 30])

    def test_an_answer_that_drips_cannot_pass_the_limit(self):
        # Each byte renews the timeout of the socket: only an absolute end stops this.
        stop = threading.Event()
        self.addCleanup(stop.set)

        class Drip(socketserver.StreamRequestHandler):
            def handle(self):
                while not stop.wait(0.05):
                    try:
                        self.wfile.write(b' ')
                    except OSError:
                        return
        serve(self, UnixServer(self.socket, Drip))
        at = probe.time.monotonic()
        with mock.patch.object(probe, 'CLOSING', 0.2):
            result = probe.check(lambda: probe.SocketRoute(self.socket), {}, budget=0.7)
        self.assertEqual((result['ok'], result['reason']), (False, 'no_answer'))
        self.assertLess(probe.time.monotonic() - at, 1.5)

        class Stuck:
            def send(self, _message):
                raise probe.ProbeError('no_answer')

            def close(self):
                probe.time.sleep(5)
        at = probe.time.monotonic()
        with mock.patch.object(probe, 'CLOSING', 0.2):
            self.assertEqual(probe.check(Stuck, {}, budget=1)['reason'], 'no_answer')
        self.assertLess(probe.time.monotonic() - at, 1.5)

    def test_the_test_gives_way_to_whoever_uses_the_socket(self):
        good = {'ok': True, 'reason': None, 'names': sorted(probe.EXPECTED['chatgpt']), 'calls': {}, 'partial': False}
        for count, since, runs in ((1, 100, 1), (None, 100, 0), (None, 6000, 0), (2, 100, 0), (2, 6000, 1), (3, 6000, 0), (4, 6000, 0)):
            result, calls = self.full({'waiting': {'claude': 10000 - since}}, 10000, ['claude'], [good], count)
            self.assertEqual((calls, result['waiting']), (runs, {} if runs else {'claude': 10000 - since}), (count, since))
        # The first time nobody waited yet, so it gives way too.
        self.assertEqual(self.full({}, 10000, ['claude'], [good], 2), ({'tested_at': None, 'routes': {}, 'waiting': {'claude': 10000}}, 0))
        # Before each route, not only before the first; and our own last session gets a moment to leave.
        seen = iter([1, 3, 3, 3])
        result, calls = self.full({}, 100, ['claude', 'chatgpt'], [good, good], lambda: next(seen))
        self.assertEqual((calls, list(result['routes']), result['waiting']), (1, ['claude'], {'chatgpt': 100}))
        seen = iter([1, 2, 1])
        self.assertEqual(self.full({}, 100, ['claude', 'chatgpt'], [good, good], lambda: next(seen))[1], 2)

    def test_the_facts_of_the_minute_are_saved_before_any_test(self):
        fixed = {name: mock.Mock(return_value={}) for name in ('units', 'claude_routes', 'started', 'facts')}
        fixed['tunnel'] = lambda previous, *_a: {}
        for previous in ({}, {'tools': {'tested_at': 1, 'waiting': {}, 'routes': {'claude': {'tested_at': 1, 'retries': 0}}}}):
            saved = []
            with mock.patch.multiple(probe, **fixed), mock.patch.object(probe, 'full_test', side_effect=lambda *_a: self.assertEqual(len(saved), 1) or {'new': 1}):
                value = probe.collect(previous, 10000, saved.append)
            self.assertEqual((value['tools'], saved[0]['tools'].get('routes')), ({'new': 1}, (previous.get('tools') or {}).get('routes', {})))

    def test_only_this_account_and_its_group_read_the_result(self):
        target = os.path.join(self.folder.name, 'status.json')
        with mock.patch.object(probe, 'TARGET', target):
            probe.write({'schema': 1})
        self.assertEqual(os.stat(target).st_mode & 0o777 & ~0o640, 0)

    def test_full_test_runs_every_quarter_of_an_hour_and_retries_a_failure_twice(self):
        fixed = {name: mock.Mock(return_value={}) for name in ('units', 'claude_routes', 'started')}
        fixed['tunnel'] = lambda previous, *_a: {'last_contact_at': None, **previous}
        fixed['facts'] = lambda now: {} if now not in (1120, 1400) else {'use': {'claude': {'list_at': 1100}}, 'vault_use': {'list_at': 1300}}
        both = ['claude', 'chatgpt']

        def tools(at, failures=0):
            return {'tested_at': at, 'waiting': {}, 'routes': {name: {'tested_at': at, 'retries': failures} for name in both}}
        with mock.patch.multiple(probe, **fixed), mock.patch.object(probe, 'full_test', return_value={'new': 1}) as full:
            def asked(value, now, **more):
                full.reset_mock()
                result = probe.collect({'tools': value, **more}, now)
                return result, full.call_args.args[2] if full.called else []
            for value, now, names in (({}, 1000, both), (tools(1000), 1060, []), (tools(1000), 1890, both), (tools(1000, 2), 1060, both),
                                      (tools(1000, 3), 1060, []), (tools(1000), 1120, []), (tools(1000), 1400, ['claude']), (tools(5000), 1060, both)):
                self.assertEqual(asked(value, now)[1], names, (value, now))
            mixed = tools(1000)
            mixed['routes']['chatgpt']['retries'] = 1
            self.assertEqual(asked(mixed, 1060)[1], ['chatgpt'])
            # The vault has its own ledger and list: reading it never repeats the test of the house functions.
            result, names = asked(tools(1350), 1400)
            self.assertEqual((result['use'], names), ({'claude': {'list_at': 1100}, 'vault': {'list_at': 1300}}, []))
            result, _ = asked(tools(1350), 1060, vault_tunnel={'calls': {'count': 2, 'at': 9}})
            self.assertEqual(result['vault_tunnel']['calls'], {'count': 2, 'at': 9})
            # Refresh was pressed: test at once, so the change is never dated after it.
            self.assertEqual(asked(tools(1000), 1060, tunnel={'lists': {'count': 2, 'at': 1060}})[1], ['chatgpt'])

    def test_fingerprint_changes_with_the_parameters_and_not_with_the_order(self):
        def listed(tools):
            route = mock.Mock()
            route.send.side_effect = [{'result': {}}, None, {'result': {'tools': tools}}]
            return probe.check(lambda: route, {})['print']
        a, b = {'name': 'aa', 'inputSchema': {}}, {'name': 'bb'}
        self.assertEqual(listed([a, b]), listed([b, a]))
        self.assertNotEqual(listed([a, b]), listed([{**a, 'inputSchema': {'type': 'object'}}, b]))


if __name__ == '__main__':
    unittest.main()
