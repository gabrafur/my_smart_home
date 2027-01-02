import hashlib
import contextlib
import http.client
import importlib.util
import json
from pathlib import Path
import socket
import struct
import threading
import time
import unittest
from unittest import mock


spec = importlib.util.spec_from_file_location('portable_gateway', Path(__file__).with_name('gateway.py'))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)
TOKEN = hashlib.sha256(b'synthetic').hexdigest()


class Session:
    def __init__(self):
        self.messages = []
        self.closed = False
        self.fail = False

    def forward(self, q, client=None, started=None):
        self.messages.append(q)
        if self.fail:
            raise TimeoutError('PRIVACY_TEST_FIXTURE')
        if 'id' not in q:
            return None
        result = {'protocolVersion': g.PROTOCOL, 'capabilities': {'tools': {}}} if q['method'] == 'initialize' else {'tools': []}
        return {'jsonrpc': '2.0', 'id': q['id'], 'result': result}

    def close(self):
        self.closed = True


class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.backends = []
        self.now = 100

        def factory(seconds):
            self.assertTrue(0 < seconds <= g.BACKEND_TIMEOUT)
            session = Session()
            self.backends.append(session)
            return session

        self.server = g.Gateway(('127.0.0.1', 0), TOKEN, factory, lambda: self.now)
        self.thread = threading.Thread(target=self.server.serve_forever,
                                       kwargs={'poll_interval': 0.01}, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)

    def request(self, q=None, method='POST', sid=None, headers=None, path='/mcp', raw=None):
        c = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        values = {'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json',
                  'Accept': 'application/json, text/event-stream'}
        if sid:
            values.update({'Mcp-Session-Id': sid, 'MCP-Protocol-Version': g.PROTOCOL})
        if headers:
            values.update(headers)
        c.request(method, path, raw if raw is not None else json.dumps(q or {}), values)
        r = c.getresponse()
        body = r.read()
        result = r.status, dict(r.getheaders()), json.loads(body) if body else None
        c.close()
        return result

    def initialize(self):
        status, headers, _ = self.request({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize',
                                          'params': {'protocolVersion': g.PROTOCOL}})
        self.assertEqual(status, 200)
        return headers['Mcp-Session-Id']

    def test_authentication_and_origin_refuse_before_backend(self):
        for headers in [{'Authorization': 'Bearer rejected'}, {'Origin': 'https://example.com'}]:
            status, _, _ = self.request(headers=headers)
            self.assertIn(status, [401, 403])
        self.assertEqual(self.backends, [])

    def test_initialize_notify_discover_and_delete(self):
        sid = self.initialize()
        self.assertEqual(self.request({'jsonrpc': '2.0', 'method': 'notifications/initialized'}, sid=sid)[0], 202)
        self.assertEqual(self.request({'jsonrpc': '2.0', 'id': 'list', 'method': 'tools/list'}, sid=sid)[0], 200)
        self.assertEqual(self.request(method='GET', sid=sid)[0], 405)
        self.assertEqual(self.request(method='DELETE', sid=sid)[0], 204)
        self.assertTrue(self.backends[0].closed)
        self.assertEqual(len(self.backends[0].messages), 3)

    def test_timeout_never_replays_or_recreates_backend(self):
        sid = self.initialize()
        self.backends[0].fail = True
        q = {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'codex_task_send', 'arguments': {}}}
        self.assertEqual(self.request(q, sid=sid)[0], 504)
        self.assertEqual(self.request(q, sid=sid)[0], 404)
        self.assertEqual(len(self.backends), 1)
        self.assertEqual(len(self.backends[0].messages), 2)

    def test_session_expiry_closes_without_new_backend(self):
        sid = self.initialize()
        self.now += g.SESSION_TTL + 1
        self.assertEqual(self.request({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}, sid=sid)[0], 404)
        self.assertTrue(self.backends[0].closed)
        self.assertEqual(len(self.backends), 1)

    def test_session_limit_and_missing_session(self):
        for _ in range(g.MAX_FULL_SESSIONS):
            self.initialize()
        self.assertEqual(self.request({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': g.PROTOCOL}})[0], 503)
        self.assertEqual(self.request({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})[0], 404)

    def test_edge_reads_in_parallel_and_leaves_connections_for_the_tunnel(self):
        self.server.edge_token = 'e' * 64  # PRIVACY_TEST_FIXTURE
        edge = {'Authorization': 'Bearer ' + 'e' * 64}
        q = {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': g.PROTOCOL}}
        self.assertEqual([self.request(q, headers=edge)[0] for _ in range(3)], [200, 200, 503])
        self.assertEqual(self.request(q)[0], 503)  # The local key obeys the same total.
        self.assertLessEqual(g.MAX_SESSIONS, 4 - 2)  # raspberry-mcp.socket: MaxConnections=4.

    def test_bad_protocol_or_content_type_does_not_forward(self):
        sid = self.initialize()
        q = {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}
        self.assertEqual(self.request(q, sid=sid, headers={'MCP-Protocol-Version': 'future'})[0], 400)
        self.assertEqual(self.request(q, sid=sid, headers={'Content-Type': 'text/plain'})[0], 415)
        self.assertEqual(len(self.backends[0].messages), 1)

    def test_arrays_duplicate_keys_nan_and_oversize_are_refused(self):
        for raw in ['[]', '{"jsonrpc":"2.0","jsonrpc":"2.0","method":"initialize","id":1}',
                    '{"jsonrpc":"2.0","method":"x","id":NaN}']:
            self.assertEqual(self.request(raw=raw)[0], 400)
        # At the limit the body reaches the parser. Above it the gateway
        # must reject the declared length before waiting for a body. Sending
        # unread bytes can reset the loopback connection before we see 413.
        self.assertEqual(self.request(raw='x' * g.MAX_REQUEST)[0], 400)
        status, _, body = self.request(raw=b'', headers={'Content-Length': str(g.MAX_REQUEST + 1)})
        self.assertEqual(status, 413)
        self.assertEqual(body['error'], 'request_too_large')
        self.assertFalse(body['automatic_retry'])
        self.assertEqual(self.backends, [])

    def test_unknown_paths_query_and_public_bind_are_refused(self):
        for path in ['/other', '/mcp?token=redacted']:
            self.assertEqual(self.request(path=path)[0], 404)
        with self.assertRaises(g.TransportError):
            g.Gateway(('0.0.0.0', 0), TOKEN)

    def test_response_loss_does_not_cancel_a_durable_task(self):
        sid = self.initialize()
        self.server.drop(sid)
        self.assertTrue(self.backends[0].closed)
        self.assertEqual([x['method'] for x in self.backends[0].messages], ['initialize'])

    def backend(self, answer):
        """A UnixSession over a real socket pair. `answer` gets the other side and the request."""
        mine, other = socket.socketpair()
        session = g.UnixSession.__new__(g.UnixSession)
        session.socket = mine
        session.seen = []

        def serve():
            with contextlib.suppress(OSError), other, other.makefile('rb') as lines:
                for line in lines:
                    session.seen.append(json.loads(line))
                    answer(other, session.seen[-1])
        threading.Thread(target=serve, daemon=True).start()
        self.addCleanup(session.close)
        return session

    @staticmethod
    def call(name, number=1):
        return {'jsonrpc': '2.0', 'id': number, 'method': 'tools/call', 'params': {'name': name}}

    def test_diagnostic_reads_get_more_time_and_room_but_only_one_attempt(self):
        size = [400000]
        session = self.backend(lambda peer, q: peer.sendall(json.dumps(
            {'jsonrpc': '2.0', 'id': q['id'], 'result': {'text': 'x' * size[0]}}).encode() + b'\n'))
        for number, name in enumerate(['disk_space', 'ha_states_read', 'change_apply'], 1):
            self.assertEqual(len(session.forward(self.call(name, number))['result']['text']), size[0])
        self.assertEqual([g.time_limit(self.call(name)) for name in ('disk_space', 'ha_states_read', 'change_apply')],
                         [g.BACKEND_TIMEOUT, g.DIAGNOSTIC_TIMEOUT, g.BACKEND_TIMEOUT])
        size[0] = g.MAX_RESPONSE
        with self.assertRaises(g.TransportError):
            session.forward(self.call('ha_states_read', 4))
        self.assertEqual(len(session.seen), 4)

    def test_a_slow_answer_cannot_stretch_the_deadline(self):
        def drip(peer, _q):
            for _ in range(200):
                peer.sendall(b' ')
                time.sleep(0.02)
        session, at = self.backend(drip), time.monotonic()
        with mock.patch.object(g, 'BACKEND_TIMEOUT', 0.3), self.assertRaises(TimeoutError):
            session.forward(self.call('disk_space'))
        self.assertLess(time.monotonic() - at, 1)
        # The time already spent in the gateway counts: a late request is not even sent.
        late = self.backend(drip)
        with self.assertRaises(TimeoutError):
            late.forward(self.call('disk_space'), started=time.monotonic() - g.BACKEND_TIMEOUT)
        self.assertEqual(late.seen, [])

    def test_a_read_ends_with_its_client_and_an_action_does_not(self):
        def slow(peer, q):
            time.sleep(0.4)
            peer.sendall(json.dumps({'jsonrpc': '2.0', 'id': q['id'], 'result': {}}).encode() + b'\n')
        for name, finishes in (('disk_space', False), ('change_apply', True)):
            client, far = socket.socketpair()
            with client:
                far.close()
                session, at = self.backend(slow), time.monotonic()
                if finishes:
                    self.assertEqual(session.forward(self.call(name), client)['result'], {})
                else:
                    with self.assertRaisesRegex(g.TransportError, 'client_left'):
                        session.forward(self.call(name), client)
                    self.assertLess(time.monotonic() - at, 0.3)

    def test_who_gave_up_in_line_frees_the_place_and_sends_nothing(self):
        sid, free = self.initialize(), threading.Event()
        holder = self.backends[0]
        forward = holder.forward
        holder.forward = lambda *args: (free.wait(3), forward(*args))[1]
        busy = threading.Thread(target=self.request, args=({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},), kwargs={'sid': sid})
        busy.start()
        time.sleep(0.1)
        body = json.dumps({'jsonrpc': '2.0', 'id': 3, 'method': 'tools/list'})
        with socket.create_connection(self.server.server_address) as quitter:
            quitter.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))  # Aborts instead of closing.
            quitter.sendall((f'POST /mcp HTTP/1.0\r\nAuthorization: Bearer {TOKEN}\r\nContent-Type: application/json\r\n'
                             f'Accept: application/json, text/event-stream\r\nMcp-Session-Id: {sid}\r\n'
                             f'MCP-Protocol-Version: {g.PROTOCOL}\r\nContent-Length: {len(body)}\r\n\r\n{body}').encode())
        free.set()
        busy.join(3)
        self.assertEqual(self.request({'jsonrpc': '2.0', 'id': 4, 'method': 'tools/list'}, sid=sid)[0], 404)
        self.assertEqual([q.get('id') for q in holder.messages], [1, 2])
        self.assertTrue(holder.closed)

    def test_a_closed_write_side_is_not_leaving(self):
        sid = self.initialize()
        for number, name in enumerate(('change_apply', 'disk_space'), 2):
            body = json.dumps({'jsonrpc': '2.0', 'id': number, 'method': 'tools/call', 'params': {'name': name, 'arguments': {}}})
            with socket.create_connection(self.server.server_address, 3) as client:
                client.sendall((f'POST /mcp HTTP/1.0\r\nAuthorization: Bearer {TOKEN}\r\nContent-Type: application/json\r\n'
                                f'Accept: application/json, text/event-stream\r\nMcp-Session-Id: {sid}\r\n'
                                f'MCP-Protocol-Version: {g.PROTOCOL}\r\nContent-Length: {len(body)}\r\n\r\n{body}').encode())
                client.shutdown(socket.SHUT_WR)
                answer = b''.join(iter(lambda: client.recv(4096), b''))
            self.assertIn(b' 200 ', answer[:20])
        self.assertEqual([q['params']['name'] for q in self.backends[0].messages if q['method'] == 'tools/call'], ['change_apply', 'disk_space'])

    def test_a_client_that_does_not_read_the_answer_is_left_behind(self):
        sid = self.initialize()
        self.backends[0].forward = lambda *_: {'jsonrpc': '2.0', 'id': 2, 'result': {'x': 'a' * 30000000}}
        body = json.dumps({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})
        with mock.patch.object(g, 'PEER_TIMEOUT', 0.5), socket.create_connection(self.server.server_address) as stuck:
            stuck.sendall((f'POST /mcp HTTP/1.0\r\nAuthorization: Bearer {TOKEN}\r\nContent-Type: application/json\r\n'
                           f'Accept: application/json, text/event-stream\r\nMcp-Session-Id: {sid}\r\n'
                           f'MCP-Protocol-Version: {g.PROTOCOL}\r\nContent-Length: {len(body)}\r\n\r\n{body}').encode())
            at = time.monotonic()
            self.assertEqual(self.request(path='/other')[0], 404)
            self.assertLess(time.monotonic() - at, 2)

    def test_a_request_that_drips_does_not_hold_the_gateway(self):
        with mock.patch.object(g, 'PEER_TIMEOUT', 0.3), socket.create_connection(self.server.server_address) as slow:
            slow.sendall(b'POST /mcp HTTP/1.0\r\n')

            def drip():
                try:
                    for _ in range(100):
                        slow.sendall(b'X: y\r\n')
                        time.sleep(0.02)
                except OSError:
                    pass
            threading.Thread(target=drip, daemon=True).start()
            at = time.monotonic()
            self.assertEqual(self.request(path='/other')[0], 404)
            self.assertLess(time.monotonic() - at, 1)


if __name__ == '__main__':
    unittest.main()
