"""Headless Chromium controlled over the DevTools pipe (no network debugging port).

Every page lives in its own disposable browser context. Requests to loopback,
private, link-local, CGNAT/tailnet and multicast addresses are refused here and,
in production, again by the service's IPAddressDeny.
"""
import ipaddress
import json
import os
import queue
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlsplit

BASE_FLAGS = (
    '--headless', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-sync', '--disable-extensions',
    '--disable-component-update', '--disable-default-apps', '--password-store=basic',
    '--use-mock-keychain', '--mute-audio', '--disable-gpu', '--window-size=1280,900',
    '--disable-features=Translate,MediaRouter,AutofillServerCommunication,OptimizationHints',
    '--lang=pt-BR', 'about:blank',
)
KEYS = {'Enter': ('Enter', 13, '\r'), 'Tab': ('Tab', 9, ''), 'Escape': ('Escape', 27, '')}


class BrowserError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def private_address(host):
    try:
        addrs = [ipaddress.ip_address(host.strip('[]'))]
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, None)
        except OSError:
            return True
        addrs = [ipaddress.ip_address(i[4][0].split('%')[0]) for i in infos]
    cgnat = ipaddress.ip_network('100.64.0.0/10')
    return not addrs or any(a.is_private or a.is_loopback or a.is_link_local or a.is_multicast
                            or a.is_reserved or a.is_unspecified or (a.version == 4 and a in cgnat)
                            for a in addrs)


class NetworkPolicy:
    def __init__(self, test_hosts=()):
        self.test_hosts = frozenset(test_hosts)
        self._cache = {}

    def allowed(self, url):
        parts = urlsplit(url)
        if parts.scheme in ('data', 'blob', 'about'):
            return True
        host = parts.hostname or ''
        if host in self.test_hosts and parts.scheme in ('http', 'https'):
            return True
        if parts.scheme not in ('https', 'wss'):
            return False
        if host not in self._cache:
            self._cache[host] = not private_address(host)
        return self._cache[host]


class Chromium:
    def __init__(self, binary, policy, extra_flags=()):
        self.policy = policy
        self.profile = tempfile.mkdtemp(prefix='vault-browser-')
        to_browser_r, self._w = os.pipe()
        self._r, from_browser_w = os.pipe()
        launcher = ('import os,sys;os.dup2(int(sys.argv[1]),3);os.dup2(int(sys.argv[2]),4);'
                    'os.execv(sys.argv[3],sys.argv[3:])')
        args = [sys.executable, '-I', '-S', '-c', launcher, str(to_browser_r), str(from_browser_w),
                binary, '--user-data-dir=' + self.profile, *extra_flags, *BASE_FLAGS]
        self.proc = subprocess.Popen(args, pass_fds=(to_browser_r, from_browser_w),
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL, start_new_session=True)
        os.close(to_browser_r)
        os.close(from_browser_w)
        self._next = 0
        self._lock = threading.Lock()
        self._waiters = {}
        self._handlers = {}
        self._events = queue.Queue()
        self.closed = False
        threading.Thread(target=self._reader, daemon=True).start()
        threading.Thread(target=self._dispatcher, daemon=True).start()
        self.send('Browser.getVersion', timeout=30)

    def _reader(self):
        buf = b''
        while True:
            try:
                chunk = os.read(self._r, 65536)
            except OSError:
                chunk = b''
            if not chunk:
                break
            buf += chunk
            while b'\0' in buf:
                raw, buf = buf.split(b'\0', 1)
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if 'id' in msg:
                    waiter = self._waiters.pop(msg['id'], None)
                    if waiter:
                        waiter[1].update(msg)
                        waiter[0].set()
                else:
                    self._events.put(msg)
        self.closed = True
        for event, _ in list(self._waiters.values()):
            event.set()

    def _dispatcher(self):
        while not self.closed or not self._events.empty():
            try:
                msg = self._events.get(timeout=1)
            except queue.Empty:
                continue
            handler = self._handlers.get((msg.get('sessionId'), msg.get('method')))
            if handler:
                try:
                    handler(msg.get('params', {}))
                except Exception:  # a broken handler must not stop the browser
                    pass

    def on(self, session, method, handler):
        self._handlers[(session, method)] = handler

    def send(self, method, params=None, session=None, timeout=20, wait=True):
        if self.closed:
            raise BrowserError('browser_closed')
        with self._lock:
            self._next += 1
            ident = self._next
            msg = {'id': ident, 'method': method, 'params': params or {}}
            if session:
                msg['sessionId'] = session
            box = (threading.Event(), {})
            if wait:
                self._waiters[ident] = box
            os.write(self._w, json.dumps(msg).encode() + b'\0')
        if not wait:
            return None
        if not box[0].wait(timeout):
            self._waiters.pop(ident, None)
            raise BrowserError('browser_timeout')
        if 'error' in box[1] or 'result' not in box[1]:
            raise BrowserError('browser_command_failed')
        return box[1]['result']

    def close(self):
        try:
            if not self.closed:
                self.send('Browser.close', timeout=5)
        except BrowserError:
            pass
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait(timeout=5)
        for fd in (self._w, self._r):
            try:
                os.close(fd)
            except OSError:
                pass
        shutil.rmtree(self.profile, ignore_errors=True)


SNAPSHOT_JS = r"""
(() => {
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const sel = 'a[href],button,input,select,textarea,[role=button],[role=link],[role=checkbox],[role=switch],[role=tab],[onclick],label[for]';
  let n = 0; const out = [];
  document.querySelectorAll('[data-vault-ref]').forEach(e => e.removeAttribute('data-vault-ref'));
  for (const e of document.querySelectorAll(sel)) {
    if (!vis(e) || out.length >= 150) continue;
    const ref = 'e' + (++n); e.setAttribute('data-vault-ref', ref);
    const type = (e.getAttribute('type') || '').toLowerCase();
    let label = e.getAttribute('aria-label') || e.getAttribute('placeholder') || '';
    if (!label && e.id) { const l = document.querySelector('label[for="' + CSS.escape(e.id) + '"]'); if (l) label = l.innerText; }
    if (!label) label = (e.innerText || e.value && e.tagName !== 'INPUT' && e.value || '').trim();
    const item = {ref, tag: e.tagName.toLowerCase(), label: label.slice(0, 80)};
    if (type) item.type = type;
    if (e.name) item.name = String(e.name).slice(0, 60);
    if (e.tagName === 'INPUT' && type !== 'password' && type !== 'hidden' && !/otp|one-time|totp/i.test(e.autocomplete || ''))
      { if (type === 'checkbox' || type === 'radio') item.checked = e.checked; else if (e.value) item.value = e.value.slice(0, 80); }
    if (e.tagName === 'INPUT' && type === 'password') item.filled = !!e.value;
    if (e.tagName === 'SELECT') item.value = (e.selectedOptions[0] || {}).text || '';
    out.push(item);
  }
  return {url: location.origin + location.pathname, title: document.title.slice(0, 120),
          text: (document.body ? document.body.innerText : '').slice(0, 4000), elements: out};
})()
"""

ELEMENT_JS = r"""
((ref) => { const e = document.querySelector('[data-vault-ref="' + ref + '"]');
  if (!e) return null; e.scrollIntoView({block: 'center'}); const r = e.getBoundingClientRect();
  return {x: r.left + r.width / 2, y: r.top + r.height / 2, tag: e.tagName.toLowerCase(),
          type: (e.getAttribute('type') || '').toLowerCase(), editable: e.isContentEditable}; })
"""


class Page:
    def __init__(self, browser):
        self.browser = browser
        self.context = browser.send('Target.createBrowserContext', {'disposeOnDetach': True})['browserContextId']
        target = browser.send('Target.createTarget', {'url': 'about:blank', 'browserContextId': self.context})
        self.session = browser.send('Target.attachToTarget', {'targetId': target['targetId'],
                                                             'flatten': True})['sessionId']
        self._loaded = threading.Event()
        self.blocked = 0
        browser.on(self.session, 'Page.loadEventFired', lambda _p: self._loaded.set())
        browser.on(self.session, 'Fetch.requestPaused', self._paused)
        browser.on(self.session, 'Page.windowOpen', lambda _p: None)
        for method, params in (('Page.enable', {}), ('Runtime.enable', {}),
                               ('Fetch.enable', {'patterns': [{'urlPattern': '*', 'requestStage': 'Request'}]})):
            browser.send(method, params, self.session)
        browser.send('Browser.setDownloadBehavior', {'behavior': 'deny', 'browserContextId': self.context})

    def _paused(self, params):
        url = params.get('request', {}).get('url', '')
        if self.browser.policy.allowed(url):
            self.browser.send('Fetch.continueRequest', {'requestId': params['requestId']}, self.session, wait=False)
        else:
            self.blocked += 1
            self.browser.send('Fetch.failRequest', {'requestId': params['requestId'],
                                                    'errorReason': 'BlockedByClient'}, self.session, wait=False)

    def _settle(self, navigation_expected, timeout=15):
        if navigation_expected:
            self._loaded.wait(timeout)
        deadline = time.monotonic() + timeout
        time.sleep(0.4)
        while time.monotonic() < deadline:
            state = self.evaluate('document.readyState')
            if state == 'complete':
                break
            time.sleep(0.3)
        time.sleep(0.3)

    def evaluate(self, expression):
        result = self.browser.send('Runtime.evaluate', {'expression': expression, 'returnByValue': True,
                                                        'awaitPromise': True}, self.session)
        if 'exceptionDetails' in result:
            raise BrowserError('page_script_failed')
        return result.get('result', {}).get('value')

    def navigate(self, url):
        if not self.browser.policy.allowed(url):
            raise BrowserError('destination_blocked')
        self._loaded.clear()
        result = self.browser.send('Page.navigate', {'url': url}, self.session, timeout=30)
        if result.get('errorText'):
            raise BrowserError('navigation_failed')
        self._settle(True)

    def location(self):
        return self.evaluate('location.href')

    def snapshot(self):
        return self.evaluate(SNAPSHOT_JS)

    def element(self, ref):
        if not isinstance(ref, str) or not ref.startswith('e') or not ref[1:].isdigit():
            raise BrowserError('invalid_ref')
        info = self.evaluate(ELEMENT_JS + '(%s)' % json.dumps(ref))
        if not info:
            raise BrowserError('element_not_found')
        return info

    def click(self, ref):
        info = self.element(ref)
        self._loaded.clear()
        for kind in ('mouseMoved', 'mousePressed', 'mouseReleased'):
            self.browser.send('Input.dispatchMouseEvent', {'type': kind, 'x': info['x'], 'y': info['y'],
                                                           'button': 'left', 'clickCount': 1}, self.session)
        self._settle(False, timeout=10)

    def insert_text(self, ref, text):
        self.element(ref)
        self.evaluate('(() => { const e = document.querySelector(\'[data-vault-ref="%s"]\'); e.focus();'
                      ' if (e.select) e.select(); })()' % ref)
        self.browser.send('Input.insertText', {'text': text}, self.session)

    def press(self, key):
        if key not in KEYS:
            raise BrowserError('invalid_key')
        name, code, text = KEYS[key]
        self._loaded.clear()
        base = {'key': name, 'code': name, 'windowsVirtualKeyCode': code}
        self.browser.send('Input.dispatchKeyEvent', dict(base, type='keyDown', text=text), self.session)
        self.browser.send('Input.dispatchKeyEvent', dict(base, type='keyUp'), self.session)
        self._settle(False, timeout=10)

    def close(self):
        try:
            self.browser.send('Target.disposeBrowserContext', {'browserContextId': self.context}, timeout=5)
        except BrowserError:
            pass
