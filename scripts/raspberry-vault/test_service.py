"""Small local web service used to test login, reversible change and rotation.

Accounts live only in memory. Optional MFA asks for a fixed code that the test
types (like an owner relaying a code), never read from the vault.
"""
import html
import json
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs


class State:
    def __init__(self, accounts, mfa_code=None):
        self.accounts = {u: {'password': p, 'newsletter': False} for u, p in accounts.items()}
        self.sessions = {}
        self.pending_mfa = {}
        self.mfa_code = mfa_code
        self.logins = 0
        self.lock = threading.Lock()


PAGE = '<!doctype html><html><head><title>%s</title></head><body><h1>%s</h1>%s</body></html>'


def make_handler(state):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send_page(self, title, body, status=200, cookie=None):
            raw = (PAGE % (title, title, body)).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            if cookie is not None:
                self.send_header('Set-Cookie', 'sid=%s; Path=/; HttpOnly' % cookie)
            self.end_headers()
            self.wfile.write(raw)

        def redirect(self, where, cookie=None):
            self.send_response(303)
            self.send_header('Location', where)
            if cookie is not None:
                self.send_header('Set-Cookie', 'sid=%s; Path=/; HttpOnly' % cookie)
            self.send_header('Content-Length', '0')
            self.end_headers()

        def user(self):
            for part in (self.headers.get('Cookie') or '').split(';'):
                k, _, v = part.strip().partition('=')
                if k == 'sid':
                    return state.sessions.get(v)
            return None

        def form(self):
            n = int(self.headers.get('Content-Length') or 0)
            return {k: v[0] for k, v in parse_qs(self.rfile.read(n).decode()).items()}

        def do_GET(self):
            u = self.user()
            if self.path == '/__state':
                raw = json.dumps(state.accounts).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
            elif self.path == '/login' or not u:
                self.send_page('Entrar', '<form method="post" action="/login">'
                               '<label for="u">Usuário</label><input id="u" name="username" autocomplete="username">'
                               '<label for="p">Senha</label><input id="p" name="password" type="password">'
                               '<button type="submit">Entrar</button></form>')
            elif self.path == '/settings':
                on = state.accounts[u]['newsletter']
                self.send_page('Preferências', '<p id="pref">Newsletter: %s</p><form method="post" action="/settings">'
                               '<input type="hidden" name="newsletter" value="%s">'
                               '<button type="submit">%s</button></form><a href="/password">Trocar senha</a>'
                               % ('ativada' if on else 'desativada', 'off' if on else 'on',
                                  'Desativar newsletter' if on else 'Ativar newsletter'))
            elif self.path == '/password':
                self.send_page('Trocar senha', '<form method="post" action="/password">'
                               '<label for="c">Senha atual</label><input id="c" name="current" type="password">'
                               '<label for="n">Nova senha</label><input id="n" name="new" type="password">'
                               '<label for="r">Repita a nova senha</label><input id="r" name="confirm" type="password">'
                               '<button type="submit">Salvar senha</button></form>')
            else:
                self.send_page('Conta', '<p>Conectado como %s</p><a href="/settings">Preferências</a>' % html.escape(u))

        def do_POST(self):
            f = self.form()
            if self.path == '/login':
                acct = state.accounts.get(f.get('username', ''))
                if not acct or acct['password'] != f.get('password'):
                    return self.send_page('Entrar', '<p>Usuário ou senha inválidos</p><a href="/login">Tentar</a>', 401)
                state.logins += 1
                sid = secrets.token_hex(8)
                if state.mfa_code:
                    state.pending_mfa[sid] = f['username']
                    return self.send_page('Verificação', '<form method="post" action="/mfa">'
                                          '<label for="o">Código</label><input id="o" name="code" '
                                          'autocomplete="one-time-code"><button type="submit">Verificar</button></form>',
                                          cookie=sid)
                state.sessions[sid] = f['username']
                return self.redirect('/', sid)
            if self.path == '/mfa':
                sid = next((v for k, _, v in [p.strip().partition('=') for p in
                                               (self.headers.get('Cookie') or '').split(';')] if k == 'sid'), None)
                if sid in state.pending_mfa and f.get('code') == state.mfa_code:
                    state.sessions[sid] = state.pending_mfa.pop(sid)
                    return self.redirect('/')
                return self.send_page('Verificação', '<p>Código inválido</p>', 401)
            u = self.user()
            if not u:
                return self.redirect('/login')
            if self.path == '/settings':
                state.accounts[u]['newsletter'] = f.get('newsletter') == 'on'
                return self.redirect('/settings')
            if self.path == '/password':
                acct = state.accounts[u]
                if acct['password'] != f.get('current') or not f.get('new') or f.get('new') != f.get('confirm'):
                    return self.send_page('Trocar senha', '<p>Senha não alterada</p>', 400)
                acct['password'] = f['new']
                return self.send_page('Trocar senha', '<p id="ok">Senha alterada</p>')
            self.send_page('Erro', '', 404)
    return Handler


def serve(state, port=0):
    server = ThreadingHTTPServer(('127.0.0.1', port), make_handler(state))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server
