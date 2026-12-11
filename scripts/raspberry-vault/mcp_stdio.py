"""MCP stdio frontend for the Raspberry vault broker.

Started by the vault tunnel client. It holds no credential and no Bitwarden
session: every call is forwarded to the broker socket, which checks the peer.
"""
import json
import socket
import sys

SOCKET = '/run/raspberry-vault/broker.sock'
PROTOCOL = '2025-06-18'
INSTRUCTIONS = (
    'Credential broker for the owner\'s Bitwarden vault on the Raspberry. No tool returns passwords, '
    'TOTP seeds, private keys or cookies. Workflow for "log into service X with account Y and change Z": '
    'vault_search (by host and username) -> if more than one item matches, ask the owner which one -> '
    'browser_open with item_id, the service login URL and expected_username -> browser_fill_credential '
    'for username and password -> browser_click/press to submit -> perform the change with '
    'browser_click/browser_type -> browser_snapshot to read the final state -> browser_close. '
    'The browser runs on the Raspberry, separate from any browser of the client. '
    'If MFA asks for a code, ask the owner for the code and type it with browser_type; never read OTPs '
    'from the vault. CAPTCHA cannot be solved: report it. Rotation: vault_rotation_start -> browser_open '
    'with the rotation_id, log in, open the change form and fill password (current) and new_password -> vault_rotation_mark_changed -> open a '
    'fresh browser session with credential_set=pending and the rotation_id, log in -> '
    'vault_rotation_commit with fresh_login_verified=true. After a timeout always call '
    'vault_rotation_status before retrying; never start a second rotation for the same request. '
    'Organizing: vault_organize_preview, show ambiguous cases to the owner, then vault_organize_apply. '
    'Use vault_folder_delete only for personal folders the owner explicitly asks to delete. The vault normally stays unlocked. Call vault_lock only when '
    'the owner asks to lock it. If it is locked, tell the owner to unlock it with the "Destravar cofre de '
    'senhas" button in Home Assistant or raspberry-vault unlock in the Raspberry terminal.'
)

S = {'type': 'string'}
POLICY = {'type': 'object', 'description': 'Password rules of the service', 'additionalProperties': False,
          'properties': {'length': {'type': 'integer', 'minimum': 8, 'maximum': 128},
                         'lowercase': {'type': 'boolean'}, 'uppercase': {'type': 'boolean'},
                         'digits': {'type': 'boolean'}, 'special': {'type': 'boolean'},
                         'special_chars': S, 'exclude_chars': S}}
REQ = {'type': 'string', 'description': 'Idempotency key; reuse the same value when retrying the same request'}


def tool(name, desc, props=None, required=(), read_only=False, destructive=False):
    return {'name': name, 'description': desc,
            'inputSchema': {'type': 'object', 'properties': props or {}, 'required': list(required),
                            'additionalProperties': False},
            'annotations': {'readOnlyHint': read_only, 'destructiveHint': destructive, 'openWorldHint': True}}


TOOLS = [
    tool('vault_status', 'Vault lock state and session expiry times.', read_only=True),
    tool('vault_lock', 'Lock the vault now. Use only when the owner asks to lock it. There is no unlock tool: '
         'the owner unlocks from Home Assistant or the Raspberry terminal.'),
    tool('vault_search', 'Find vault items by text, folder, host or type. Use folder_state=unfiled for items without a folder. '
         'Pass next_cursor alone to continue the same observation. Items contain only id, name and type.',
         {'query': S, 'folder': S, 'host': S, 'folder_state': {'enum': ['unfiled'], 'type': 'string'}, 'cursor': S,
          'type': {'type': 'string', 'enum': ['login', 'secure_note', 'card', 'identity', 'ssh_key',
                                             'bank_account', 'drivers_license', 'passport', 'other']}},
         read_only=True),
    tool('vault_folder_list', 'List personal folder names and entries with stable IDs.', read_only=True),
    tool('vault_folder_delete', 'Delete one personal folder by ID and exact name from vault_folder_list. '
         'Items in it become unfiled. Omitting dry_run previews only. Set dry_run=false to delete.',
         {'folder_id': S, 'expected_name': S, 'dry_run': {'type': 'boolean', 'default': True}},
         ['folder_id', 'expected_name'], destructive=True),
    tool('vault_folder_ensure', 'Create a folder if it does not exist.', {'name': S}, ['name']),
    tool('vault_folder_rename', 'Rename a folder.', {'current_name': S, 'new_name': S}, ['current_name', 'new_name']),
    tool('vault_organize_preview', 'Preview moving items into folders. Nothing is changed.',
         {'moves': {'type': 'array', 'maxItems': 200, 'items': {
             'type': 'object', 'properties': {'item_id': S, 'folder': S}, 'required': ['item_id', 'folder'],
             'additionalProperties': False}}}, ['moves'], read_only=True),
    tool('vault_organize_apply', 'Apply a previewed plan and verify each moved item. Never deletes.',
         {'plan_id': S}, ['plan_id']),
    tool('vault_login_create', 'Create a login item with a generated password (the password is not returned).',
         {'name': S, 'username': S, 'uris': {'type': 'array', 'items': S, 'maxItems': 10}, 'folder': S,
          'notes': S, 'password_policy': POLICY, 'request_id': REQ}, ['name', 'uris', 'request_id']),
    tool('vault_item_update', 'Update chosen fields of an item, preserving everything else. '
         'generate_password replaces only the stored value; it does not change the service.',
         {'item_id': S, 'request_id': REQ, 'changes': {
             'type': 'object', 'additionalProperties': False, 'properties': {
                 'name': S, 'username': S, 'uris_add': {'type': 'array', 'items': S}, 'notes_append': S,
                 'folder': S, 'generate_password': POLICY}}}, ['item_id', 'changes', 'request_id']),
    tool('vault_ssh_key_create', 'Generate an Ed25519 key pair, store it as an SSH key item and return the '
         'public key and fingerprint.', {'name': S, 'folder': S, 'comment': S, 'request_id': REQ},
         ['name', 'request_id']),
    tool('vault_rotation_start', 'Generate a new password and save it as pending in the item before the '
         'service is changed.', {'item_id': S, 'expected_username': S, 'password_policy': POLICY,
                                 'request_id': REQ}, ['item_id', 'request_id']),
    tool('vault_rotation_status', 'State of a rotation and the next step.', {'rotation_id': S}, ['rotation_id'],
         read_only=True),
    tool('vault_rotation_mark_changed', 'Record that the service accepted the new password.', {'rotation_id': S},
         ['rotation_id']),
    tool('vault_rotation_commit', 'Promote the pending password after a fresh login succeeded.',
         {'rotation_id': S, 'fresh_login_verified': {'type': 'boolean'}}, ['rotation_id', 'fresh_login_verified']),
    tool('vault_rotation_abort', 'Discard a pending password before the service was changed.',
         {'rotation_id': S}, ['rotation_id']),
    tool('browser_open', 'Open the Raspberry browser on the service URL bound to a login item. The URL host '
         'must belong to the item.', {'item_id': S, 'url': S, 'expected_username': S,
                                      'credential_set': {'type': 'string', 'enum': ['current', 'pending']},
                                      'rotation_id': S}, ['item_id', 'url']),
    tool('browser_snapshot', 'Current page: URL without query, title, text and element refs.',
         {'session_id': S}, ['session_id'], read_only=True),
    tool('browser_navigate', 'Navigate the session to another public https URL.', {'session_id': S, 'url': S},
         ['session_id', 'url']),
    tool('browser_click', 'Click an element ref from the last snapshot.', {'session_id': S, 'ref': S},
         ['session_id', 'ref']),
    tool('browser_type', 'Type non-secret text (or an MFA code given by the owner) into an element.',
         {'session_id': S, 'ref': S, 'text': S}, ['session_id', 'ref', 'text']),
    tool('browser_press', 'Press a key.', {'session_id': S, 'key': {'type': 'string',
                                                                     'enum': ['Enter', 'Tab', 'Escape']}},
         ['session_id', 'key']),
    tool('browser_fill_credential', 'Fill the item username, password or rotation new_password directly from '
         'the vault into a field. Only on the item domain over https.',
         {'session_id': S, 'ref': S, 'credential': {'type': 'string',
                                                     'enum': ['username', 'password', 'new_password']}},
         ['session_id', 'ref', 'credential']),
    tool('browser_close', 'Close the browser session and discard its cookies.', {'session_id': S}, ['session_id']),
]
NAMES = {t['name'] for t in TOOLS}


def broker(name, arguments, path=SOCKET):
    tool_name = name[6:] if name.startswith('vault_') else name
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(240)
        sock.connect(path)
        sock.sendall(json.dumps({'tool': tool_name, 'arguments': arguments}).encode() + b'\n')
        data = b''
        while not data.endswith(b'\n'):
            chunk = sock.recv(65536)
            if not chunk:
                break
            data += chunk
    return json.loads(data)


def handle(msg, path=SOCKET):
    method, ident = msg.get('method'), msg.get('id')
    if ident is None:
        return None
    if method == 'initialize':
        result = {'protocolVersion': PROTOCOL, 'capabilities': {'tools': {'listChanged': False}},
                  'serverInfo': {'name': 'raspberry-vault', 'version': '1.0.0'}, 'instructions': INSTRUCTIONS}
    elif method == 'ping':
        result = {}
    elif method == 'tools/list':
        result = {'tools': TOOLS}
    elif method == 'tools/call':
        params = msg.get('params') or {}
        name, args = params.get('name'), params.get('arguments') or {}
        if name not in NAMES or not isinstance(args, dict):
            return {'jsonrpc': '2.0', 'id': ident, 'error': {'code': -32602, 'message': 'unknown tool'}}
        try:
            reply = broker(name, args, path)
        except (OSError, ValueError):
            reply = {'ok': False, 'error': 'broker_unavailable'}
        body = reply.get('result') if reply.get('ok') else {'error': reply.get('error'),
                                                           'details': reply.get('details') or {}}
        if name == 'vault_search' and not reply.get('ok'):
            body.update(complete=False, observed_at=None)
        # Some MCP clients replace isError responses with a generic INVALID_ARGUMENT.
        # Deliver a reconciled/partial operation report as data with explicit failure status.
        report = (not reply.get('ok') and name in ('vault_organize_apply', 'vault_item_update')
                  and bool({'stage', 'results', 'effect'} & body['details'].keys()))
        if report:
            body['ok'] = False
        result = {'content': [{'type': 'text', 'text': json.dumps(body, ensure_ascii=False)}],
                  'structuredContent': body if isinstance(body, dict) else {'value': body},
                  'isError': not (reply.get('ok') or report)}
    else:
        return {'jsonrpc': '2.0', 'id': ident, 'error': {'code': -32601, 'message': 'method not found'}}
    return {'jsonrpc': '2.0', 'id': ident, 'result': result}


def main():
    for line in sys.stdin:
        if len(line) > 1 << 20:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if not isinstance(msg, dict):
            continue
        reply = handle(msg)
        if reply is not None:
            sys.stdout.write(json.dumps(reply, ensure_ascii=False) + '\n')
            sys.stdout.flush()


if __name__ == '__main__':
    main()
