"""Protected transport for review decisions. No deploy function or Node-RED credentials.

The observed runtime cannot attest to its own change. Only the fixed, isolated
Home Assistant transport sees the challenges. A push is never a vote.
"""
import asyncio
import fcntl
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import socket
import struct
import sys
import time

STATE = Path('/var/lib/raspberry-nodered-owner')
EVENT = 'mobile_app_notification_action'
URL = 'ws://127.0.0.1:8123/api/websocket'
REMIND = 60  # A quick tap dismisses the notice on the phone, so it comes back until answered.


# A request without a domain comes from the Node-RED coordinator.
DOMAINS = {
    'node-red': ('Node-RED', 'Node-RED'), 'backup': ('Backup', 'Backup'),
    'home-assistant': ('Home Assistant', 'Home Assistant'), 'maintenance': ('Manutenção', 'Maintenance'),
    'diagnostics': ('Diagnóstico', 'Diagnostics'), 'deployment': ('Implantação', 'Deployment'),
    'access': ('Acesso', 'Access'), 'test': ('TESTE', 'TEST'),
}


def check(ok):
    if not ok:
        raise ValueError('unconfirmed_mobile_review')


class RequestExpired(ValueError):
    """A well-formed owner request reached its decision deadline."""


def validate_request(r, now):
    check(set(r) - {'domain', 'facts', 'confirmation'} == {'operation_id', 'level', 'summary', 'issued_at', 'expires_at', 'binding_sha256'})
    check(type(r.get('domain', 'node-red')) is str and r.get('domain', 'node-red') in DOMAINS)
    facts = r.get('facts', {'pt-BR': '-', 'en': '-'})
    check(type(facts) is dict and set(facts) == {'pt-BR', 'en'} and all(
        type(v) is str and v.isprintable() and 1 <= len(v.strip()) <= len(v) <= 400 for v in facts.values()))
    check(re.fullmatch('[a-f0-9]{32}', r['operation_id']) and re.fullmatch('[a-f0-9]{64}', r['binding_sha256']))
    check(r['level'] in ('medium', 'high') and set(r['summary']) == {'pt-BR', 'en'})
    check('confirmation' not in r or (r['level'] == 'high' and r['confirmation'] == 'single_v1'))
    check(all(isinstance(v, str) and v.isprintable() and 1 <= len(v.strip()) <= len(v) <= (1450 if r['level']=='high' and hashlib.sha256(json.dumps([r['summary']['pt-BR'],r['summary']['en']],ensure_ascii=False,separators=(',',':')).encode()).hexdigest()=='3c104aecfe2e674cd0492b3fc272c0e3f5508787ceb12a58d5b5154ce3965edd' else 240)
              for v in r['summary'].values()))
    check(all(type(r[k]) in (int, float) and math.isfinite(r[k]) for k in ('issued_at', 'expires_at')))
    check(r['issued_at'] <= now and r['issued_at'] < r['expires_at'] <= r['issued_at'] + 900)
    if now >= r['expires_at']:
        raise RequestExpired('owner_request_expired')


def prompt(r, final=False):
    pt, en = r['summary']['pt-BR'], r['summary']['en']
    high = r['level'] == 'high'
    ref = r['operation_id'][:8]
    domain = r.get('domain', 'node-red')
    name, name_en = DOMAINS[domain]
    done, done_en = ('', '') if domain == 'test' else ('Revisão técnica concluída. ', 'Technical review complete. ')
    # Computed by the requester's program, not written by the author.
    if 'facts' in r:
        pt, en = pt + ' ' + r['facts']['pt-BR'], en + ' ' + r['facts']['en']
    confirm_effect = high and (final or r.get('confirmation') == 'single_v1')
    label = 'Confirmar efeito' if confirm_effect else 'Revisar' if high else 'Aprovar'
    english = 'Confirm effect' if confirm_effect else 'Review' if high else 'Approve'
    marker = 'alto' if high else 'médio'
    action = 'Confirme o efeito ou recuse.' if confirm_effect else 'Revise ou recuse.' if high else 'Aprove ou recuse.'
    return {
        'audience': 'owner', 'severity': 'critical' if high else 'warning',
        'title': f'{name}: risco {marker} · {ref}',
        'message': f'{done}{pt} O que fazer: {action} Sem resposta, nada muda.',
        'labels': [label, 'Recusar'],
        'translations': {'en': {
            'title': f'{name_en}: {"high" if high else "medium"} risk · {ref}',
            'message': f'{done_en}{en} What to do: {english} or decline. No response means no change.',
            'labels': [english, 'Decline']}}
    }


async def decide(r, owner, language, send, receive, clock=time.time, events=None):
    validate_request(r, clock())
    check(re.fullmatch('[a-f0-9]{32}', owner) and language in ('pt-BR', 'en'))
    refusals = set()
    legacy_high = r['level'] == 'high' and 'confirmation' not in r
    for final in ((False, True) if legacy_high else (False,)):
        validate_request(r, clock())
        buttons = ['NR_' + secrets.token_hex(16) for _ in range(2)]
        # Declining works on either notice: the first may still be on the screen.
        refusals.add(buttons[1])
        notice = prompt(r, final)
        copy = notice if language == 'pt-BR' else notice['translations']['en']
        # The second notice is a new one: with the same tag it would replace the
        # notice just answered, which the phone is dismissing, and could be lost.
        # A reminder keeps the tag and the buttons: it replaces its own notice.
        async def push():
            validate_request(r, clock())
            data = {'tag': 'nr-' + r['operation_id'] + ('-2' if final else ''),
                    'push': {'interruption-level': 'time-sensitive'}, 'ttl': max(1, int(r['expires_at'] - clock())),
                    'actions': [{'action': key, 'title': text, 'authenticationRequired': True,
                                 'destructive': r['level'] == 'high' and (final or not legacy_high) and not i}
                                for i, (key, text) in enumerate(zip(buttons, copy['labels']))]}
            await send({'title': copy['title'], 'message': copy['message'], 'data': data})
        await push()
        remind = time.monotonic() + REMIND
        while True:
            try:
                event = await asyncio.wait_for(receive(), max(0, remind - time.monotonic()))
            except TimeoutError:
                remind = time.monotonic() + REMIND
                try:
                    await push()
                except RequestExpired:
                    raise
                except ValueError:  # A refused reminder never ends the request.
                    pass
                continue
            validate_request(r, clock())
            if (event.get('event_type') != EVENT or event.get('origin') != 'REMOTE' or
                    (event.get('context') or {}).get('user_id') != owner):
                continue
            action = (event.get('data') or {}).get('action')
            if (action in buttons or action in refusals) and events is not None:
                events.append(hashlib.sha256(action.encode()).hexdigest())
            if action in refusals:
                return 'declined'
            if action == buttons[0]:
                break
    return 'approved'


def verify_transport(account, credentials):
    owner = credentials['owner']
    check(re.fullmatch('[a-f0-9]{32}', owner))
    mode = credentials.get('mode', 'separate')
    check(mode in ('personal', 'separate') and re.fullmatch('[a-f0-9]{32}', account['id']))
    check((account['id'] == owner) == (mode == 'personal'))


async def exchange(request, credentials, events):
    import aiohttp
    owner, service = credentials['owner'], credentials['service']
    check(re.fullmatch('mobile_app_[a-z0-9_]{1,100}', service))
    async with aiohttp.ClientSession(trust_env=False) as session:
        async with session.ws_connect(URL, max_msg_size=65536, heartbeat=25) as ws:
            check((await ws.receive_json()).get('type') == 'auth_required')
            await ws.send_json({'type': 'auth', 'access_token': credentials['token']})
            check((await ws.receive_json()).get('type') == 'auth_ok')
            serial = 0
            queued = []
            async def command(kind, **fields):
                nonlocal serial
                serial += 1
                await ws.send_json(dict(fields, id=serial, type=kind))
                while True:
                    reply = await ws.receive_json()
                    if reply.get('type') == 'event':
                        check(reply.get('id') == 2 and len(queued) < 64)
                        queued.append(reply['event'])
                        continue
                    check(reply.get('type') == 'result' and reply.get('id') == serial and reply.get('success') is True)
                    return reply.get('result')
            account = await command('auth/current_user')
            verify_transport(account, credentials)
            await command('subscribe_events', event_type=EVENT)
            async def send(data):
                await command('call_service', domain='notify', service=service, service_data=data)
            async def receive():
                if queued:
                    return queued.pop(0)
                item = await ws.receive_json()
                check(item.get('type') == 'event' and item.get('id') == 2)
                return item['event']
            return await decide(request, owner, credentials['language'], send, receive, events=events)


async def exchange_until_expiry(request, credentials, events):
    remaining = request['expires_at'] - time.time()
    if remaining <= 0:
        return None
    deadline = asyncio.timeout(remaining)
    transport_timeout = None
    try:
        async with deadline:
            try:
                decision = await exchange(request, credentials, events)
            except TimeoutError as error:
                transport_timeout = error
                raise
    except TimeoutError as error:
        # The transport can raise its own timeout while handling cancellation.
        if error is transport_timeout or not deadline.expired():
            raise
        return None
    return None if deadline.expired() else decision


def save(path, record):
    temp = path.with_name('.' + secrets.token_hex(16))
    with temp.open('x', encoding='utf8') as stream:
        os.fchmod(stream.fileno(), 0o600)
        json.dump(record, stream)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        os.link(temp, path)
    finally:
        temp.unlink()
    directory = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def serve():
    os.umask(0o077)
    check(os.geteuid() != 0)
    with socket.socket(fileno=0) as peer:
        check(struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1] == 0)
        peer.settimeout(2)
        line = peer.makefile('rb').readline(4097)
        check(len(line) <= 4096 and line.endswith(b'\n'))
    request = json.loads(line)
    try:
        validate_request(request, time.time())
    except RequestExpired:
        return
    key = request['operation_id']
    binding = hashlib.sha256(line[:-1]).hexdigest()
    # An interruption never causes a new push on a repeated validation.
    save(STATE / (key + '.claim'), {'request_sha256': binding})
    events = []
    credentials = json.loads((Path(os.environ['CREDENTIALS_DIRECTORY']) / 'mobile').read_text())
    try:
        result = asyncio.run(exchange_until_expiry(request, credentials, events))
        if result is not None:
            record_decision(request, result, 'ha', credentials['owner'].encode(), events)
    except RequestExpired:
        # Expiry preserves the claim and leaves the request undecided.
        pass


def decision_record(request, decision, channel=None, identity=None, events=None):
    now = time.time()
    validate_request(request, now)
    check(decision in ('approved', 'declined'))
    body = json.dumps(request, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
    audit = {}
    if channel:
        check(channel in ('ha','terminal') and identity)
        check(events and len(events) == len(set(events)))
        audit = {'events':events,'channel':channel, 'identity_sha256':hashlib.sha256(identity).hexdigest(),
                 'steps':len(events)}
    return {**audit,
        'request_sha256': hashlib.sha256(body).hexdigest(), 'decision': decision, 'answered_at': now}


@contextlib.contextmanager
def decision_lock():
    fd=os.open(STATE,os.O_DIRECTORY|os.O_RDONLY|os.O_NOFOLLOW)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def record_decision(request, decision, channel=None, identity=None, events=None):
    with decision_lock():
        save(STATE / (request['operation_id'] + '.json'), decision_record(request, decision, channel, identity, events))


def terminal_vote(request, ask, events=None):
    validate_request(request, time.time())
    text = prompt(request)
    if request.get('confirmation') == 'single_v1':
        choice = 'Digite SIM para preparar a assinatura de aprovação ou RECUSAR para preparar a de recusa. Enter cancela. '
    else:
        choice = 'Digite SIM para aprovar ou RECUSAR para negar. Enter cancela. '
    answer = ask(text['title'] + '\n' + text['message'] + '\n' + choice).strip().casefold()
    if answer in ('recusar','sim') and events is not None:
        events.append(hashlib.sha256((request['binding_sha256']+answer).encode()).hexdigest())
    if answer == 'recusar':
        return 'declined'
    if answer != 'sim':
        return None
    if request['level'] == 'high' and 'confirmation' not in request:
        code = secrets.token_hex(3)
        if ask('Confirme o efeito digitando ' + code + ' ').strip() != code:
            return None
        if events is not None:
            events.append(hashlib.sha256((request['binding_sha256']+code).encode()).hexdigest())
    return 'approved'


def signed_vote(request, vote, ask, allowed):
    # Only the public verification key resides on this machine. The owner
    # signs the exact decision on a separate terminal outside the agent.
    import base64
    import subprocess
    import tempfile
    validate_request(request, time.time())
    check(vote in ('approved', 'declined'))
    payload = json.dumps({'request': request, 'decision': vote, 'nonce': secrets.token_hex(32)},
                         sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()
    answer = ask('Desafio pessoal para o assinador do proprietário\n' +
                 base64.b64encode(payload).decode() + '\nCole a assinatura ou Enter para cancelar. ').strip()
    if not answer:
        return False
    check(len(answer) <= 4096)
    signature = base64.b64decode(answer, validate=True)
    with tempfile.TemporaryDirectory(dir='/tmp') as folder:
        target = Path(folder) / 'signature'
        target.write_bytes(signature)
        signers = Path(folder) / 'allowed_signers'
        signers.write_bytes(allowed)
        result = subprocess.run(['/usr/bin/ssh-keygen', '-Y', 'verify', '-f', str(signers),
                                '-I', 'owner', '-n', 'raspberry-nodered-owner-v1', '-s', str(target)],
                                input=payload, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                timeout=5, env={'PATH': '/usr/bin:/bin'})
        check(result.returncode == 0)
    validate_request(request, time.time())
    return True


def terminal_key():
    key = Path('/etc/raspberry-nodered-owner/terminal.pub')
    for item in [*key.parents, key]:
        meta = item.lstat()
        check(meta.st_uid == 0 and not meta.st_mode & 0o022 and not item.is_symlink())
    check(key.is_file() and key.stat().st_size <= 1024)
    line = key.read_bytes().strip()
    check(re.fullmatch(rb'ssh-ed25519 [a-zA-Z0-9+/=]{60,100}( [^\r\n]+)?', line))
    return b'owner ' + b' '.join(line.split()[:2]) + b'\n'


def terminal():
    # Only an operator with a separately granted, fixed sudo command can reach this branch.
    check(os.geteuid() == 0 and sys.stdin.isatty() and sys.stdout.isatty())
    folder = Path('/var/lib/raspberry-nodered-admin/owner-requests')
    check(folder.lstat().st_uid == 0 and not folder.is_symlink() and folder.stat().st_mode & 0o777 == 0o700)
    options = []
    for path in sorted(folder.glob('*.json')):
        check(not path.is_symlink() and path.stat().st_uid == 0 and path.stat().st_size <= 32768)
        data = json.loads(path.read_bytes())
        r = data['request']
        if r['expires_at'] <= time.time() or (STATE / path.name).exists():
            continue
        validate_request(r, time.time())
        check(path.stem == r['operation_id'] and data['uid'] == STATE.stat().st_uid and data['uid'] > 0)
        options.append(data)
    if not options:
        print('Sem pedidos pendentes.')
        return
    if len(options) > 1:
        for i, entry in enumerate(options, 1):
            print(i, prompt(entry['request'])['title'], entry['request']['summary']['pt-BR'])
        index = int(input('Número do pedido: ')) - 1
        check(0 <= index < len(options))
    else:
        index = 0
    entry = options[index]
    allowed = terminal_key()
    events = []
    vote = terminal_vote(entry['request'], input, events)
    if vote and signed_vote(entry['request'], vote, input, allowed):
        receipt = decision_record(entry['request'], vote, 'terminal', allowed, events)
        filename = entry['request']['operation_id'] + '.json'
        witness = folder.parent / 'terminal-witnesses'
        check(not witness.is_symlink() and witness.stat().st_uid == 0 and witness.stat().st_mode & 0o777 == 0o700)
        with decision_lock():
            check(not os.path.lexists(STATE / filename))
            save(witness / filename, receipt)
            os.setgroups([])
            os.setgid(STATE.stat().st_gid)
            os.setuid(entry['uid'])
            os.umask(0o077)
            save(STATE / filename, receipt)
        print('Decisão registrada. A implantação exige nova verificação do plano.')
    else:
        print('Sem alteração.')


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['--terminal']:
            terminal()
        else:
            check(len(sys.argv) == 1)
            serve()
    except FileExistsError:
        if os.geteuid() == 0 or sys.argv[1:]:
            raise SystemExit("Pedido já respondido.")
    except Exception:
        raise SystemExit(1) from None
