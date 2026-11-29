"""Transport to the household TP-Link router (Archer C6 v4, firmware 1.14.x) for the router broker.

The firmware speaks TP-Link's "MER" web protocol (`/?code=<op>&asyn=<n>`, AES body after an RSA key
exchange) over HTTPS that still needs OpenSSL legacy renegotiation and a SHA-1 handshake. Login and
encryption come from the pinned `tplinkrouterc6u` library (C80/C24 client, the same protocol family);
this module only adds the TLS adapter scoped to the one router URL and the small, typed operations the
broker uses. Nothing here decides whether an operation is allowed: broker.py does that.

Op codes (from the router's own web UI): 2 read blocks, 1 write blocks, 0 instruction, 6 reboot, 11 logout.
"""
import re
import ssl
import urllib.parse
import warnings

warnings.filterwarnings('ignore', module='urllib3')

READ, WRITE, INSTR, REBOOT = 2, 1, 0, 6
BLOCK = re.compile(r'[0-9]{1,3}\|[0-9],[0-9],[0-9]')
OK = '00000'


class RouterError(Exception):
    """Static reason codes only; never carries router text or credentials."""


def legacy_tls_adapter():
    """requests adapter for the router's TLS; requests is imported only for a real session."""
    from requests.adapters import HTTPAdapter

    class LegacyTLS(HTTPAdapter):
        def init_poolmanager(self, *args, **kwargs):
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            ctx.options |= getattr(ssl, 'OP_LEGACY_SERVER_CONNECT', 0)
            ctx.set_ciphers('DEFAULT:@SECLEVEL=0')  # the router signs its handshake with SHA-1
            ctx.check_hostname = False  # self-signed LAN certificate; the URL is fixed by the Root policy
            ctx.verify_mode = ssl.CERT_NONE
            kwargs['ssl_context'] = ctx
            return super().init_poolmanager(*args, **kwargs)

    return LegacyTLS()


def parse_blocks(text):
    """MER response -> {block_id: [line, ...]} without the status line."""
    out, current = {}, None
    for line in (text or '').split('\r\n'):
        if line.startswith('id '):
            current = line[3:].strip()
            out[current] = []
        elif current is not None and line and line != OK:
            out[current].append(line)
    return out


def fields(lines):
    """Flat block: `key value` -> {key: value} (url-decoded)."""
    out = {}
    for line in lines:
        key, _, value = line.partition(' ')
        if key:
            out[key] = urllib.parse.unquote(value)
    return out


def table(lines):
    """Indexed block: `key index value` -> [{key: value}, ...] ordered by index."""
    rows = {}
    for line in lines:
        parts = line.split(' ', 2)
        if len(parts) >= 2 and parts[1].isdigit():
            rows.setdefault(int(parts[1]), {})[parts[0]] = urllib.parse.unquote(parts[2] if len(parts) == 3 else '')
    return [rows[i] for i in sorted(rows)]


def instr_value(text):
    """Instruction reply: status line then one payload line."""
    lines = [x for x in (text or '').split('\r\n') if x]
    if not lines or lines[0] != OK:
        raise RouterError('instruction_refused')
    return ' '.join(lines[1:])


class Session:
    """One authenticated router session: use as a context manager so logout always runs."""

    def __init__(self, url, username, password, timeout=12, client_factory=None):
        if client_factory is None:
            from tplinkrouterc6u.client.c80 import TplinkC80Router as client_factory
        self.url = url.rstrip('/')
        self.client = client_factory(self.url, password, username, None, False, timeout)
        session = getattr(self.client, '_session', None)
        if session is not None:
            session.mount(self.url + '/', legacy_tls_adapter())
            session.verify = False
            session.headers['Referer'] = self.url + '/'
        self.logged = False

    def __enter__(self):
        try:
            self.client.authorize()
        except Exception:
            raise RouterError('router_login_failed') from None
        self.logged = True
        return self

    def __exit__(self, *exc):
        if self.logged:
            try:
                self.client.logout()
            except Exception:
                pass
            self.logged = False

    def _post(self, text, code, asyn):
        try:
            reply = self.client._post_data(text, code=code, asyn=asyn)
        except Exception:
            raise RouterError('router_unreachable') from None
        if not isinstance(reply, str) or not reply.startswith('0000'):
            raise RouterError('router_reply_invalid')
        return reply

    def read(self, blocks):
        for block in blocks:
            if not BLOCK.fullmatch(block):
                raise RouterError('block_refused')
        reply = self._post('#'.join(blocks), READ, 1)
        if not reply.startswith(OK):
            raise RouterError('router_read_refused')
        return parse_blocks(reply)

    def instr(self, text):
        return instr_value(self._post(text, INSTR, 0))

    def write(self, block, values):
        if not BLOCK.fullmatch(block) or not values:
            raise RouterError('block_refused')
        body = 'id %s\r\n' % block + '\r\n'.join('%s %s' % (k, v) for k, v in values.items())
        if not self._post(body, WRITE, 0).startswith(OK):
            raise RouterError('router_write_refused')

    def reboot(self):
        try:
            self.client.request(REBOOT, 1, True)
        except Exception:
            raise RouterError('reboot_send_uncertain') from None
        self.logged = False  # the router drops the session while it restarts
