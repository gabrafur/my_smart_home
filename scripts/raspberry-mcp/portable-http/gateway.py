"""Optional loopback MCP transport; forwards to one fixed authenticated Unix scope.

No shell, daemon-control, Docker, credential export, task replay or public bind.
Install separately from the server. Authentication is provisioned by the operator.
"""
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
from pathlib import Path
import re
import resource
import secrets
import select
import socket
import stat
import sys
import time

UNIX_SOCKET = '/run/raspberry-mcp/mcp.sock'
TOKEN_FILE = Path('/var/lib/raspberry-mcp-http/token')
# Optional second key for the public OAuth edge: it can only list and call read-only tools.
EDGE_TOKEN_FILE = Path('/var/lib/raspberry-mcp-edgekey/token')
# The edge narrows it per identity: Claude gets the first group, Claude Duet gets both.
BASE_TOOLS = frozenset({
    'service_health', 'service_versions', 'disk_space', 'backup_results', 'log_summary',
    'maintenance_capabilities', 'host_diagnostics', 'service_diagnostics',
    'operation_status', 'events_status', 'admin_action_status',
})
DIAGNOSTIC_TOOLS = frozenset({
    'codex_account_status', 'events_delivery_receipt_read', 'ha_actions_read', 'ha_entities_read',
    'ha_history_read', 'ha_lights_read', 'ha_notification_content', 'ha_notifications', 'ha_states_read',
    'household_status_read', 'incident_chain_read', 'incident_timeline_read', 'infrastructure_read',
    'maintenance_read', 'nodered_admin_read', 'nodered_admin_status', 'nodered_flow_errors_read',
    'router_read', 'zigbee_devices_read',
})
EDGE_TOOLS = BASE_TOOLS | DIAGNOSTIC_TOOLS
EDGE_METHODS = frozenset({'initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'ping'})
PROTOCOL = '2025-06-18'
MAX_REQUEST = 16384
MAX_RESPONSE = 1048576  # A full page of ha_states_read passes 256 KiB: text and structured copies.
# The gateway serves one request at a time. Each clock starts when it accepts the connection: the wait
# behind another request is not counted, and a read whose client aborted during that wait is dropped.
PEER_TIMEOUT = 3  # To receive a whole request, and again to deliver its whole answer.
BACKEND_TIMEOUT = 12  # Connection to the backend included, whatever the pace of the answer.
DIAGNOSTIC_TIMEOUT = 45  # The routes wait up to 40 s for their source and then answer with the reason.
SESSION_TTL = 60
# One session per key, except the edge: Claude and Claude Duet may read at the same time. The Unix
# listener admits four connections, so two always stay free for the existing tunnel (Eva).
MAX_SESSIONS = 2
MAX_FULL_SESSIONS = 1


class TransportError(Exception):
    pass


def unique_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError('duplicate_json_key')
        value[key] = item
    return value


def read_token(path=TOKEN_FILE):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != 0 or
                stat.S_IMODE(before.st_mode) != 0o440 or before.st_nlink != 1 or
                before.st_size != 65):
            raise TransportError('unsafe_authentication_file')
        value = os.read(fd, 66)
        after = os.fstat(fd)
        if ((before.st_size, before.st_mtime_ns, before.st_ino) !=
                (after.st_size, after.st_mtime_ns, after.st_ino) or
                re.fullmatch(b'[a-f0-9]{64}\n', value) is None):
            raise TransportError('unsafe_authentication_file')
        return value[:-1].decode('ascii')
    finally:
        os.close(fd)


def tool_name(message):
    params = message.get('params')
    name = params.get('name') if isinstance(params, dict) else None
    return name if message.get('method') == 'tools/call' and isinstance(name, str) else None


def time_limit(message):
    return DIAGNOSTIC_TIMEOUT if tool_name(message) in DIAGNOSTIC_TOOLS else BACKEND_TIMEOUT


def may_abandon(message):
    """Only reads end with their client. Anything that may act keeps its connection until the answer or the limit."""
    return message.get('method') != 'tools/call' or tool_name(message) in EDGE_TOOLS


def remaining(ends):
    seconds = ends - time.monotonic()
    if seconds <= 0:
        raise TimeoutError('request_deadline')
    return seconds


def gone(client):
    """Whether the client aborted the connection (reset). A closed write side is not leaving: it may still read."""
    watch = select.poll()
    watch.register(client, 0)  # Only errors and the full end of the connection.
    return bool(watch.poll(0))


class WholeRequest(io.RawIOBase):
    """Reads one request with a single deadline. A socket timeout alone starts again at every byte."""

    def __init__(self, connection, ends):
        self.connection, self.ends = connection, ends

    def readable(self):
        return True

    def readinto(self, buffer):
        self.connection.settimeout(remaining(self.ends))
        return self.connection.recv_into(buffer)


class UnixSession:
    def __init__(self, seconds=BACKEND_TIMEOUT):
        self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.socket.settimeout(seconds)
        try:
            self.socket.connect(UNIX_SOCKET)
        except BaseException:
            self.socket.close()
            raise

    def forward(self, message, client=None, started=None):
        raw = json.dumps(message, separators=(',', ':'), allow_nan=False,
                         ensure_ascii=False).encode()
        if len(raw) > MAX_REQUEST:
            raise TransportError('request_too_large')
        ends = (time.monotonic() if started is None else started) + time_limit(message)
        # Exactly one write attempt. A response timeout is never replayed.
        self.socket.settimeout(remaining(ends))
        self.socket.sendall(raw + b'\n')
        if 'id' not in message:
            return None
        raw = self.line(ends, client if may_abandon(message) else None)
        reply = json.loads(raw)
        if (not isinstance(reply, dict) or reply.get('jsonrpc') != '2.0' or
                reply.get('id') != message['id'] or
                ('result' in reply) == ('error' in reply)):
            raise TransportError('backend_response_unconfirmed')
        return reply

    def line(self, ends, client):
        """One answer, until `ends`. It stops earlier when `client` aborts, so nobody else waits for it."""
        raw = bytearray()
        watch = select.poll()
        watch.register(self.socket, select.POLLIN)
        if client is not None:
            watch.register(client, 0)  # Only errors and the full end of the connection.
        while True:
            ready = {number for number, _event in watch.poll(remaining(ends) * 1000)}
            if self.socket.fileno() not in ready:
                if ready:
                    raise TransportError('client_left')
                continue
            part = self.socket.recv(65536)
            raw += part
            if not part or len(raw) > MAX_RESPONSE or b'\n' in part[:-1]:
                raise TransportError('backend_response_unconfirmed')
            if part.endswith(b'\n'):
                return bytes(raw)

    def close(self):
        self.socket.close()


class Gateway(HTTPServer):
    allow_reuse_address = True  # A restart must not wait a minute for closed connections (TIME-WAIT).

    def __init__(self, address, token, session_factory=UnixSession, clock=time.monotonic,
                 edge_token=None):
        if (address[0] != '127.0.0.1' or re.fullmatch('[a-f0-9]{64}', token) is None or
                (edge_token is not None and (re.fullmatch('[a-f0-9]{64}', edge_token) is None or
                                              edge_token == token))):
            raise TransportError('local_authenticated_transport_required')
        self.token = token
        self.edge_token = edge_token
        self.sessions = {}
        self.session_factory = session_factory
        self.clock = clock
        super().__init__(address, Handler)

    def prune(self):
        now = self.clock()
        for sid, (session, touched, _scope) in list(self.sessions.items()):
            if now - touched > SESSION_TTL:
                self.drop(sid)

    def drop(self, sid):
        item = self.sessions.pop(sid, None)
        if item:
            item[0].close()

    def server_close(self):
        for sid in list(self.sessions):
            self.drop(sid)
        super().server_close()

    def service_actions(self):
        self.prune()  # Idle sessions must release their backend connection, too.

    def handle_error(self, *_args):
        # A malformed/disconnected peer must not produce a traceback or payload.
        pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'
    server_version = 'MCP-local-transport/1'
    sys_version = ''

    def setup(self):
        super().setup()
        self.started = time.monotonic()
        self.rfile.close()
        self.rfile = io.BufferedReader(WholeRequest(self.connection, self.started + PEER_TIMEOUT))

    def log_message(self, *_args):
        # Never emit URLs, auth headers, request data or backend output.
        pass

    def reply(self, status, data=None, sid=None):
        raw = b'' if data is None else json.dumps(data, separators=(',', ':'),
                                                 allow_nan=False).encode()
        ends = time.monotonic() + PEER_TIMEOUT
        self.connection.settimeout(PEER_TIMEOUT)
        self.send_response(status)
        if data is not None:
            self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(raw)))
        if sid:
            self.send_header('Mcp-Session-Id', sid)
        if status == 405:
            self.send_header('Allow', 'POST, DELETE')
        self.end_headers()
        if raw:
            self.connection.settimeout(remaining(ends))
            self.wfile.write(raw)

    def error(self, status, reason):
        self.reply(status, {'error': reason, 'automatic_retry': False})

    def authorized(self):
        if self.path != '/mcp':
            self.error(404, 'endpoint_not_found')
            return False
        # This native-client bridge accepts no browser Origin. A browser gateway
        # requires separately reviewed origin/TLS/OAuth policy.
        if self.headers.get('Origin') is not None:
            self.error(403, 'browser_origin_not_enabled')
            return False
        values = self.headers.get_all('Authorization', [])
        given = values[0].encode() if len(values) == 1 else b''
        full = hmac.compare_digest(given, ('Bearer ' + self.server.token).encode())
        edge = (self.server.edge_token is not None and
                hmac.compare_digest(given, ('Bearer ' + self.server.edge_token).encode()))
        if not (full or edge):
            self.error(401, 'authentication_required')
            return False
        self.scope = 'full' if full else 'edge'
        self.server.prune()
        return True

    def session_id(self):
        values = self.headers.get_all('Mcp-Session-Id', [])
        return values[0] if len(values) == 1 else None

    def existing(self):
        sid = self.session_id()
        if (not isinstance(sid, str) or re.fullmatch('[a-f0-9]{64}', sid) is None or
                sid not in self.server.sessions or self.server.sessions[sid][2] != self.scope):
            self.error(404, 'session_not_found')
            return None
        if self.headers.get('MCP-Protocol-Version') != PROTOCOL:
            self.error(400, 'unsupported_protocol_version')
            return None
        return sid

    def do_GET(self):
        if self.authorized() and self.existing():
            self.reply(405)  # The underlying server has no SSE notification stream.

    def do_DELETE(self):
        if self.authorized():
            sid = self.existing()
            if sid:
                self.server.drop(sid)
                self.reply(204)  # Closing a transport never cancels a durable task.

    def do_POST(self):
        if not self.authorized():
            return
        if (self.headers.get('Transfer-Encoding') is not None or
                len(self.headers.get_all('Content-Length', [])) != 1 or
                not re.fullmatch('[0-9]{1,6}', self.headers.get('Content-Length', ''))):
            self.error(400, 'invalid_framing')
            return
        size = int(self.headers['Content-Length'])
        if not 1 <= size <= MAX_REQUEST:
            self.error(413, 'request_too_large')
            return
        accept = self.headers.get('Accept', '')
        if (self.headers.get_content_type() != 'application/json' or
                'application/json' not in accept or 'text/event-stream' not in accept):
            self.error(415, 'unsupported_content_negotiation')
            return
        try:
            raw = self.rfile.read(size)
            if len(raw) != size:
                raise ValueError()
            q = json.loads(raw, object_pairs_hook=unique_object,
                           parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
            if (not isinstance(q, dict) or q.get('jsonrpc') != '2.0' or
                    not isinstance(q.get('method'), str) or
                    set(q) - {'jsonrpc', 'id', 'method', 'params'} or
                    'id' in q and (type(q['id']) not in (str, int) or
                                   len(str(q['id'])) > 128)):
                raise ValueError()
        except (ValueError, OSError, UnicodeError):
            self.error(400, 'invalid_json_rpc')
            return
        if self.scope == 'edge':
            # The edge key can never reach anything but the read-only allowlist.
            params = q.get('params')
            name = params.get('name') if isinstance(params, dict) else None
            if q['method'] not in EDGE_METHODS or ('id' not in q and not q['method'].startswith('notifications/')):
                self.error(403, 'method_not_enabled_for_this_key')
                return
            if q['method'] == 'tools/call' and (not isinstance(name, str) or name not in EDGE_TOOLS):
                self.error(403, 'tool_not_enabled_for_this_key')
                return
        if may_abandon(q) and gone(self.connection):
            # A read that gave up while waiting in line: nothing is sent, and its session gives the place back.
            # A complete action is always sent once.
            sid = self.session_id()
            if sid in self.server.sessions and self.server.sessions[sid][2] == self.scope:
                self.server.drop(sid)
            return
        created = q['method'] == 'initialize'
        if created:
            params = q.get('params')
            if ('id' not in q or self.headers.get('Mcp-Session-Id') is not None or
                    not isinstance(params, dict) or params.get('protocolVersion') != PROTOCOL):
                self.error(400, 'invalid_initialization')
                return
            scopes = [item[2] for item in self.server.sessions.values()]
            if len(scopes) >= MAX_SESSIONS or self.scope == 'full' and scopes.count('full') >= MAX_FULL_SESSIONS:
                self.error(503, 'session_limit')
                return
            sid = secrets.token_hex(32)
            try:
                session = self.server.session_factory(remaining(self.started + BACKEND_TIMEOUT))
            except (OSError, ValueError, TransportError):
                self.error(503, 'backend_unavailable')
                return
            self.server.sessions[sid] = (session, self.server.clock(), self.scope)
        else:
            sid = self.existing()
            if not sid:
                return
            session = self.server.sessions[sid][0]
        try:
            result = session.forward(q, self.connection, self.started)
            if created and ('error' in result or result.get('result', {}).get('protocolVersion') != PROTOCOL):
                self.server.drop(sid)
                self.reply(400, result)
                return
            if self.scope == 'edge' and q['method'] == 'tools/list' and isinstance(result.get('result'), dict):
                tools = result['result'].get('tools')
                if isinstance(tools, list):
                    result['result']['tools'] = [t for t in tools if isinstance(t, dict) and t.get('name') in EDGE_TOOLS]
            self.server.sessions[sid] = (session, self.server.clock(), self.scope)
        except (OSError, ValueError, TransportError):
            self.server.drop(sid)
            self.error(504, 'backend_response_unconfirmed_reconcile_original_operation')
            return
        try:
            self.reply(202 if result is None else 200, result, sid)
        except (OSError, ValueError):
            self.server.drop(sid)  # No resend after response loss.


def main():
    if sys.argv[1:] or os.geteuid() == 0:
        raise TransportError('fixed_unprivileged_entrypoint_required')
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    resource.setrlimit(resource.RLIMIT_AS, (64 * 1048576, 64 * 1048576))
    try:
        edge_token = read_token(EDGE_TOKEN_FILE)
    except FileNotFoundError:
        edge_token = None  # The public edge is optional.
    with Gateway(('127.0.0.1', 8765), read_token(), edge_token=edge_token) as server:
        server.serve_forever(poll_interval=1)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, TransportError):
        sys.stderr.write('mcp_local_transport_unavailable\n')
        raise SystemExit(1)
