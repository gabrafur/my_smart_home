"""OAuth edge that lets Claude (app, web, phone, Claude Code) use the Raspberry vault.

Claude only accepts remote MCP servers at a public HTTPS URL on port 443 with OAuth, so the vault gets
its own edge behind Tailscale Funnel at the path /cofre of the same 443 address (the household edge keeps
/), separate from the household edge: own owner passphrase and TOTP, own token store, own system account
and port. Funnel strips the /cofre mount, so the routes here stay /mcp, /authorize and so on; the only
absolute path the base code writes (the authorize form action) is rewritten under the mount. The OAuth, PKCE, TOTP, rate limits and lockout
are the household edge's code (edge_base.py is an installed copy of
scripts/raspberry-mcp/remote-edge/edge.py); only the backend differs: MCP requests go straight to
the vault frontend (mcp_stdio), which speaks to the broker socket like the ChatGPT tunnel does. The
vault tools never return passwords, TOTP codes or private keys, and none of them unlocks the vault.
"""
import importlib.util
import os
import resource
import secrets
import sys
import threading
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def _load_base():
    """A private instance of the household edge module, so patching it here never touches another user."""
    for candidate in (HERE / 'edge_base.py', HERE.parent / 'raspberry-mcp' / 'remote-edge' / 'edge.py'):
        if candidate.exists():
            spec = importlib.util.spec_from_file_location('vault_edge_base', candidate)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    raise ImportError('edge_base_missing')


edge = _load_base()
import mcp_stdio  # noqa: E402

STATE_DIR = Path('/var/lib/raspberry-vault-edge')
PORT = 8767
TITLE = (b'Autorizar acesso ao Raspberry', b'Autorizar acesso ao cofre do Raspberry')
SCOPE = (b'Somente leitura de diagnosticos. Confirme que e voce.',
         b'Cofre de senhas (Bitwarden): entrar em servicos, rotacionar e organizar, sem nunca '
         b'devolver senhas. Confirme que e voce.')

edge.CONFIG_FILE = STATE_DIR / 'config.json'
edge.OWNER_FILE = STATE_DIR / 'owner.json'
edge.STORE_FILE = STATE_DIR / 'state' / 'store.json'
edge.PORT = PORT
edge.ALLOWED_TOOLS = frozenset(mcp_stdio.NAMES)


class VaultHandler(edge.Handler):
    server_version = 'vault-edge/1'
    broker_socket = mcp_stdio.SOCKET

    def send(self, status, body=b'', ctype='application/json', headers=None):
        if isinstance(body, bytes) and ctype.startswith('text/html'):
            mount = urlsplit(self.server.base_url).path.encode()
            body = (body.replace(*TITLE).replace(*SCOPE)
                    .replace(b'<title>Autorizar MCP</title>', b'<title>Autorizar cofre</title>')
                    .replace(b'action="/authorize"', b'action="' + mount + b'/authorize"'))
        super().send(status, body, ctype, headers)

    def forward(self, q, sid, method):
        """Answered here through the vault frontend; one attempt, never replayed."""
        if 'id' not in q:
            return 202, None, None
        try:
            reply = mcp_stdio.handle(q, self.broker_socket)
        except (OSError, ValueError):
            return 504, {'error': 'backend_response_unconfirmed_reconcile_original_operation',
                         'automatic_retry': False}, None
        return 200, reply, secrets.token_hex(32) if method == 'initialize' else sid


edge.Handler = VaultHandler  # Edge() serves this handler class


def main():
    if sys.argv[1:] or os.geteuid() == 0:
        raise ValueError('fixed_unprivileged_entrypoint_required')
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    threading.stack_size(256 * 1024)
    config = edge.read_private_json(edge.CONFIG_FILE)
    owner = edge.read_private_json(edge.OWNER_FILE)
    # No gateway behind this edge: the token argument is unused by VaultHandler.forward.
    with edge.Edge(('127.0.0.1', PORT), config['public_base_url'], owner, 'no-gateway',
                   edge.Store(edge.STORE_FILE)) as server:
        server.serve_forever(poll_interval=1)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError):
        sys.stderr.write('vault_edge_unavailable\n')
        raise SystemExit(1)
