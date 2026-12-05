"""Claude edge of the vault: OAuth from the household edge, MCP answered by the vault frontend."""
import http.client
import json
import os
import tempfile
import threading
import unittest
from urllib.parse import urlencode

from helpers import Env
import mcp_stdio
import vault_broker
import vault_edge

BASE = 'https://vault.example.ts.net/cofre'


class BrokerSocket:
    """The broker's own client socket over the fake bw, with this test's uid as the Claude edge's."""

    def __init__(self, env):
        self.path = os.path.join(tempfile.mkdtemp(prefix='vault-edge-sock-'), 'broker.sock')
        claude = {os.getuid()}
        self.server = vault_broker.make_server(
            self.path, {os.getuid()},
            lambda r, uid: env.broker.call(r.get('tool'), r.get('arguments', {}),
                                           'claude' if uid in claude else 'chatgpt'), 0o600)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class VaultEdge(unittest.TestCase):
    def setUp(self):
        self.env = Env()
        self.env.unlock()
        self.sock = BrokerSocket(self.env)
        vault_edge.VaultHandler.broker_socket = self.sock.path
        owner = {'salt': '00' * 16, 'hash': '00' * 32, 'totp': 'A' * 32}
        self.server = vault_edge.edge.Edge(('127.0.0.1', 0), BASE, owner, 'no-gateway', vault_edge.edge.Store(None))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.token = self.server.store.issue('client-test')['access_token']

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.sock.close()
        vault_edge.VaultHandler.broker_socket = mcp_stdio.SOCKET

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=30)
        try:
            raw = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
            connection.request(method, path, raw, dict({'Content-Type': 'application/json'}, **(headers or {})))
            response = connection.getresponse()
            data = response.read()
            return response.status, data, response.getheader('Mcp-Session-Id')
        finally:
            connection.close()

    def rpc(self, method, params=None, rid=1, sid=None):
        headers = {'Authorization': 'Bearer ' + self.token}
        if sid:
            headers['Mcp-Session-Id'] = sid
        q = {'jsonrpc': '2.0', 'method': method, 'params': params or {}}
        if rid is not None:
            q['id'] = rid
        status, data, new_sid = self.request('POST', '/mcp', q, headers)
        return status, (json.loads(data) if data else None), new_sid

    def test_vault_tools_through_oauth_only(self):
        self.assertEqual(self.request('POST', '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'})[0], 401)
        status, reply, sid = self.rpc('initialize', {'protocolVersion': '2025-06-18'})
        self.assertEqual((status, reply['result']['serverInfo']['name']), (200, 'raspberry-vault'))
        self.assertRegex(sid, '^[a-f0-9]{64}$')
        self.assertEqual(self.rpc('notifications/initialized', rid=None, sid=sid)[:2], (202, None))
        names = {t['name'] for t in self.rpc('tools/list', sid=sid)[1]['result']['tools']}
        self.assertEqual(names, mcp_stdio.NAMES)
        status, reply, _ = self.rpc('tools/call', {'name': 'vault_search', 'arguments': {'query': 'Serviço'}}, sid=sid)
        self.assertFalse(reply['result']['isError'])
        self.assertNotIn('s3cret-current-pass', json.dumps(reply))
        for name in ('unlock', 'vault_unlock', 'local_secret', 'service_health'):
            error = self.rpc('tools/call', {'name': name, 'arguments': {}}, sid=sid)[1]['error']
            self.assertEqual(error['message'], 'tool_not_enabled_remotely')

    def test_lock_from_claude_and_refusal_while_paused(self):
        forged = {'name': 'vault_lock', 'arguments': {'_caller': 'home_assistant'}}
        reply = self.rpc('tools/call', forged)[1]['result']
        self.assertEqual(reply['structuredContent']['locked_by'], 'claude')
        refused = self.rpc('tools/call', {'name': 'vault_search', 'arguments': {}})[1]['result']
        self.assertTrue(refused['isError'])
        self.assertEqual(refused['structuredContent']['error'], 'vault_locked')

    def test_oauth_metadata_and_authorize_page_name_the_vault(self):
        status, data, _ = self.request('GET', '/.well-known/oauth-protected-resource')
        self.assertEqual(json.loads(data)['resource'], BASE + '/mcp')
        status, data, _ = self.request('POST', '/register',
                                       {'redirect_uris': ['https://claude.ai/api/mcp/auth_callback']})
        client = json.loads(data)['client_id']
        query = urlencode({'client_id': client, 'redirect_uri': 'https://claude.ai/api/mcp/auth_callback',
                           'response_type': 'code', 'code_challenge_method': 'S256', 'code_challenge': 'a' * 43,
                           'state': 's'})
        status, page, _ = self.request('GET', '/authorize?' + query)
        self.assertEqual(status, 200)
        self.assertIn(b'cofre do Raspberry', page)
        self.assertIn(b'sem nunca devolver senhas', page)
        # Funnel strips /cofre, so the form must post back under the mount, not to the household edge.
        self.assertIn(b'action="/cofre/authorize"', page)
        self.assertNotIn(b'action="/authorize"', page)
        self.assertNotIn(b'Somente leitura de diagnosticos', page)

    def test_household_edge_module_is_untouched(self):
        import importlib.util
        from pathlib import Path
        path = Path(vault_edge.__file__).resolve().parent.parent / 'raspberry-mcp' / 'remote-edge' / 'edge.py'
        spec = importlib.util.spec_from_file_location('household_edge_check', path)
        household = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(household)
        self.assertIn('service_health', household.ALLOWED_TOOLS)
        self.assertNotIn('vault_search', household.ALLOWED_TOOLS)
        self.assertEqual(household.PORT, 8766)


if __name__ == '__main__':
    unittest.main()
