"""Local owner-only offline signing helper. Uses the owner's existing dedicated SSH key."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def main():
    if len(sys.argv) != 2 or not sys.stdin.isatty():
        sys.exit('Use python assinar.py CAMINHO_DA_CHAVE_PESSOAL em seu próprio terminal.')
    key = Path(sys.argv[1]).expanduser().resolve(strict=True)
    raw = base64.b64decode(input('Desafio do Raspberry: ').strip(), validate=True)
    data = json.loads(raw)
    request = data['request']
    vote = data['decision']
    if not (len(raw) <= 4096 and set(data) == {'decision', 'nonce', 'request'}
            and raw == json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
            and re.fullmatch('[0-9a-f]{64}', data['nonce'])
            and set(request) == {'operation_id', 'level', 'binding_sha256', 'summary', 'issued_at', 'expires_at'}
            and set(request['summary']) == {'pt-BR', 'en'}
            and all(1 <= len(v.strip()) <= len(v) <= 240 and v.isprintable() for v in request['summary'].values())
            and request['issued_at'] <= time.time() < request['expires_at'] <= request['issued_at'] + 900
            and request['level'] in ('medium', 'high')
            and re.fullmatch('[0-9a-f]{32}', request['operation_id'])
            and re.fullmatch('[0-9a-f]{64}', request['binding_sha256'])
            and vote in ('approved', 'declined')):
        sys.exit('Pedido inválido ou vencido.')
    action = 'APROVAR' if vote == 'approved' else 'RECUSAR'
    print('Risco', 'alto' if request['level'] == 'high' else 'médio')
    print('Operação', request['operation_id'])
    print('Vínculo', request['binding_sha256'])
    print(request['summary']['pt-BR'])
    if input('Digite ' + action + ' para assinar. ') != action:
        sys.exit('Cancelado.')
    binary = r'C:\Windows\System32\OpenSSH\ssh-keygen.exe' if os.name == 'nt' else '/usr/bin/ssh-keygen'
    signature = subprocess.run([binary, '-Y', 'sign', '-f', str(key), '-n',
                                'raspberry-nodered-owner-v1'], input=raw, stdout=subprocess.PIPE, check=True)
    print(base64.b64encode(signature.stdout).decode())


if __name__ == '__main__':
    main()
