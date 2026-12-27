"""Local owner-only offline signing helper. Uses the owner's existing dedicated SSH key."""
import base64
import hashlib
import math
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


DOMAINS = {
    'node-red': 'Node-RED', 'backup': 'Backup', 'home-assistant': 'Home Assistant',
    'maintenance': 'Manutenção', 'diagnostics': 'Diagnóstico',
    'deployment': 'Implantação', 'access': 'Acesso', 'test': 'TESTE',
}


def localized(value, maximum):
    return type(value) is dict and set(value) == {'pt-BR', 'en'} and all(
        type(body) is str and 1 <= len(body.strip()) <= len(body) <= maximum and body.isprintable()
        for body in value.values())


def validate_payload(raw, now):
    data = json.loads(raw)
    request = data['request']
    vote = data['decision']
    domain = request.get('domain', 'node-red')
    facts = request.get('facts')
    summary = request['summary']
    level = request['level']
    # Mirror the transport's exception for this exact summary only.
    limit = 240
    if level == 'high' and localized(summary, 1450):
        pair = json.dumps([summary['pt-BR'], summary['en']], ensure_ascii=False, separators=(',', ':')).encode()
        if hashlib.sha256(pair).hexdigest() == '3c104aecfe2e674cd0492b3fc272c0e3f5508787ceb12a58d5b5154ce3965edd':
            limit = 1450
    if not (len(raw) <= 4096 and set(data) == {'decision', 'nonce', 'request'}
            and raw == json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
            and re.fullmatch('[0-9a-f]{64}', data['nonce'])
            and set(request) - {'domain', 'facts', 'confirmation'} ==
                {'operation_id', 'level', 'binding_sha256', 'summary', 'issued_at', 'expires_at'}
            and type(domain) is str and domain in DOMAINS
            and ('facts' not in request or localized(facts, 400))
            and ('confirmation' not in request or (level == 'high' and request['confirmation'] == 'single_v1'))
            and localized(summary, limit)
            and all(type(request[k]) in (int, float) and math.isfinite(request[k])
                    for k in ('issued_at', 'expires_at'))
            and request['issued_at'] <= now < request['expires_at'] <= request['issued_at'] + 900
            and level in ('medium', 'high')
            and re.fullmatch('[0-9a-f]{32}', request['operation_id'])
            and re.fullmatch('[0-9a-f]{64}', request['binding_sha256'])
            and vote in ('approved', 'declined')):
        raise ValueError('Pedido inválido ou vencido.')
    return request, vote


def main():
    if len(sys.argv) != 2 or not sys.stdin.isatty():
        sys.exit('Use python assinar.py CAMINHO_DA_CHAVE_PESSOAL em seu próprio terminal.')
    key = Path(sys.argv[1]).expanduser().resolve(strict=True)
    try:
        raw = base64.b64decode(input('Desafio do Raspberry: ').strip(), validate=True)
        request, vote = validate_payload(raw, time.time())
    except (KeyError, TypeError, ValueError, AttributeError):
        sys.exit('Pedido inválido ou vencido.')

    action = 'APROVAR' if vote == 'approved' else 'RECUSAR'
    print('Área', DOMAINS[request.get('domain', 'node-red')])
    print('Risco', 'alto' if request['level'] == 'high' else 'médio')
    print('Operação', request['operation_id'])
    print('Vínculo', request['binding_sha256'])
    print(request['summary']['pt-BR'])
    if 'facts' in request:
        print(request['facts']['pt-BR'])
    if input('Digite ' + action + ' para assinar. ') != action:
        sys.exit('Cancelado.')
    binary = r'C:\Windows\System32\OpenSSH\ssh-keygen.exe' if os.name == 'nt' else '/usr/bin/ssh-keygen'
    signature = subprocess.run([binary, '-Y', 'sign', '-f', str(key), '-n',
                                'raspberry-nodered-owner-v1'], input=raw, stdout=subprocess.PIPE, check=True)
    print(base64.b64encode(signature.stdout).decode())


if __name__ == '__main__':
    main()
