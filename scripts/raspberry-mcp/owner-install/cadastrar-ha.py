"""Interactive root-only enrollment on the Raspberry. Does not authorize any plan."""
import asyncio
import getpass
import json
import os
from pathlib import Path
import re
import sys
import tempfile

DEST = Path('/etc/raspberry-nodered-owner')


class EnrollmentError(ValueError):
    pass


def require(condition, reason='Resposta inesperada do Home Assistant.'):
    if not condition:
        raise EnrollmentError(reason)


def personal_account(account):
    # The operator at the protected terminal designates the individual voter.
    # HA's global owner flag is unrelated to the local deployment role.
    uid, name = account.get('id'), account.get('name')
    require(isinstance(uid, str) and re.fullmatch('[0-9a-f]{32}', uid),
            'O identificador da conta tem formato incompatível. Nada foi salvo.')
    require(isinstance(name, str) and name.strip() and name.isprintable() and len(name) <= 150,
            'Não foi possível identificar o nome da conta pessoal.')
    return uid, name


async def identify(token):
    import aiohttp
    async with aiohttp.ClientSession(trust_env=False) as session:
        async with session.ws_connect('ws://127.0.0.1:8123/api/websocket', max_msg_size=8*1024*1024) as ws:
            require((await ws.receive_json())['type'] == 'auth_required')
            await ws.send_json({'type': 'auth', 'access_token': token})
            require((await ws.receive_json())['type'] == 'auth_ok', 'O Home Assistant recusou o token.')
            async def query(number, kind):
                await ws.send_json({'id': number, 'type': kind})
                reply = await ws.receive_json()
                require(reply['id'] == number and reply['type'] == 'result' and reply['success'] is True)
                return reply['result']
            account = await query(1, 'auth/current_user')
            uid, name = personal_account(account)
            services = await query(2, 'get_services')
            phones = sorted(name for name in services.get('notify', {}) if re.fullmatch('mobile_app_[a-z0-9_]{1,100}', name))
            require(phones, 'Nenhum serviço notify.mobile_app encontrado.')
            return uid, name, phones


def save(folder, config):
    folder.mkdir(mode=0o700, exist_ok=True)
    require(not folder.is_symlink() and folder.is_dir() and folder.stat().st_uid == 0
            and folder.stat().st_mode & 0o777 == 0o700, 'Permissões inválidas na pasta do cadastro.')
    fd, name = tempfile.mkstemp(dir=folder)
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(config, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(name, folder / 'mobile.json')
    finally:
        os.unlink(name)
    directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def main():
    require(os.geteuid() == 0, 'Execute o comando com sudo.')
    require(sys.stdin.isatty() and sys.stdout.isatty(), 'Terminal interativo indisponível. Use ssh -t.')
    require(len(sys.argv) == 1, 'Não passe argumentos ao cadastro.')
    os.umask(0o077)
    require(not os.path.lexists(DEST / 'mobile.json'), 'Já existe um cadastro. Nenhuma alteração.')
    token = getpass.getpass('Token exclusivo criado no perfil pessoal do Home Assistant: ')
    require(token.strip(), 'Token vazio. Cadastro cancelado.')
    owner, name, phones = asyncio.run(asyncio.wait_for(identify(token), 20))
    print('Conta autenticada no Home Assistant:', name, '(ID final ' + owner[-8:] + ')')
    print('Se essa conta não for a sua, pressione Enter para cancelar.')
    for index, phone in enumerate(phones, 1):
        print(index, phone)
    choice = input('Número do celular pessoal: ').strip()
    require(choice in {str(i) for i in range(1, len(phones)+1)}, 'Seleção inválida.')
    choice = int(choice)
    service = phones[choice - 1]
    require(input('Digite SALVAR para vincular ' + name + ' a ' + service + ' como aprovador de implantações: ') == 'SALVAR', 'Cadastro cancelado.')
    save(DEST, dict(mode='personal', token=token, owner=owner, service=service, language='pt-BR'))
    print('Cadastro salvo. Nenhum pedido enviado.')


if __name__ == '__main__':
    try:
        main()
    except EnrollmentError as exc:
        sys.exit(str(exc))
    except (EOFError, KeyboardInterrupt):
        sys.exit('Cadastro cancelado.')
    except TimeoutError:
        sys.exit('O Home Assistant não respondeu a tempo.')
    except Exception as exc:
        sys.exit('Cadastro interrompido (' + type(exc).__name__ + ').')
