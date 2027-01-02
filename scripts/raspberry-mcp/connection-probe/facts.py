#!/usr/bin/python3
"""Read four private files of other services and keep only the fields the connection probe needs.

Runs as root, in its own confined unit without network, because those folders are private. Each source is opened
without following links and must be one small regular file of the folder's own service. The result has the two
loopback health addresses and the use of each assistant: hour, tool name and whether it worked. Nothing else leaves.
"""
import json
import os
import re
import stat
import sys
import time

TARGET = '/run/raspberry-mcp-probe-facts/facts.json'
SOURCES = {'tunnel_url': '/run/raspberry-mcp-tunnel/health-url', 'vault_tunnel_url': '/run/raspberry-vault-tunnel/health-url',
           'use': '/var/lib/raspberry-mcp-edge/state/calls.jsonl', 'vault_use': '/var/lib/raspberry-vault-edge/state/calls.jsonl'}
MAX_BYTES = 1024 * 1024
ADDRESS = re.compile(r'http://127\.0\.0\.1:\d{1,5}/?')
TOOL_NAME = re.compile(r'[a-z][a-z0-9_]{1,63}')


def read_private(path, limit=MAX_BYTES):
    """Text of the file, or '' when it is missing or is anything else than one plain file of that folder."""
    folder = file = None
    try:
        folder = os.open(os.path.dirname(path), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        file = os.open(os.path.basename(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=folder)
        info = os.fstat(file)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit \
                or info.st_uid not in (0, os.fstat(folder).st_uid):
            return ''
        with os.fdopen(os.dup(file), 'rb') as source:
            return source.read(limit).decode('utf-8', 'replace')
    except OSError:
        return ''
    finally:
        for fd in (file, folder):
            if fd is not None:
                os.close(fd)


def address(text):
    return text.strip() if ADDRESS.fullmatch(text.strip()) else None


def ledger(now, text):
    """Use of each Claude identity, from the ledger the edge keeps (no arguments, no answers): last call,
    calls in 24 hours and last time it read the tool list."""
    found = {}
    for line in text.splitlines():
        try:
            row = json.loads(line)
            if row['identity'] not in ('claude', 'duet'):
                continue
            own, at, ok = found.setdefault(row['identity'], {'last': None, 'day': 0, 'list_at': None}), int(row['at']), row['http_status'] == 200
            if row['tool'] == 'tools/list':
                own['list_at'] = at if ok else own['list_at']
            elif TOOL_NAME.fullmatch(row['tool']):
                own['last'] = {'at': at, 'tool': row['tool'], 'ok': ok}
                own['day'] += now - at < 86400
        except (ValueError, TypeError, KeyError):
            continue
    return found


def collect(now, sources=SOURCES):
    text = {name: read_private(path, 200 if name.endswith('_url') else MAX_BYTES) for name, path in sources.items()}
    return {'schema': 1, 'at': int(now), 'tunnel_url': address(text['tunnel_url']), 'vault_tunnel_url': address(text['vault_tunnel_url']),
            'use': ledger(now, text['use']), 'vault_use': ledger(now, text['vault_use']).get('claude')}


def main():
    os.umask(0o027)
    temporary = TARGET + '.tmp'
    with open(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o640), 'w') as output:
        json.dump(collect(time.time()), output, separators=(',', ':'))
    os.replace(temporary, TARGET)
    return 0


if __name__ == '__main__':
    sys.exit(main())
