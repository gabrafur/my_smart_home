"""Queue one household router action from Home Assistant (or Node-RED through a Home Assistant script).

Writes /config/.router-requests/<id>.json; a host path unit runs it with the Root-side router broker,
under the same daily budgets, spacing and ledger as Eva's MCP actions. The router credential is never here.
Usage:
  router_request.py <origin> reboot|reconnect_wan
  router_request.py <origin> set_channel <2g|5g> <channel 0=auto> <auto|20|40|80>
  router_request.py <origin> set_guest off
  router_request.py <origin> set_guest on <end, in epoch seconds>
  router_request.py <origin> block_client|unblock_client <client_id>
origin: home_assistant | nodered. Prints {"request_id": ...} or {"error": ...}.
"""
import fcntl
import json
import os
import re
import secrets
import sys
import time
from pathlib import Path

REQUESTS = Path('/config/.router-requests')
CLIENT_ID = re.compile(r'c[0-9a-f]{12}')


def parse(argv):
    if len(argv) < 3 or argv[1] not in ('home_assistant', 'nodered'):
        raise ValueError('origin')
    origin, action, rest = argv[1], argv[2], argv[3:]
    if action in ('reboot', 'reconnect_wan') and not rest:
        return origin, action, {}
    if action == 'set_channel' and len(rest) == 3 and rest[0] in ('2g', '5g') and rest[1].isdigit() \
            and 0 <= int(rest[1]) <= 196 and rest[2] in ('auto', '20', '40', '80') and not (rest[0] == '2g' and rest[2] == '80'):
        return origin, action, {'band': rest[0], 'channel': int(rest[1]), 'width': rest[2]}
    if action in ('block_client', 'unblock_client') and len(rest) == 1 and CLIENT_ID.fullmatch(rest[0]):
        return origin, action, {'client_id': rest[0]}
    if action == 'set_guest' and rest == ['off']:
        return origin, action, {'enabled': False}
    if action == 'set_guest' and len(rest) == 2 and rest[0] == 'on' and re.fullmatch(r'[0-9]{10}', rest[1]):
        return origin, action, {'enabled': True, 'until': int(rest[1])}
    raise ValueError('arguments')


def publish(tmp, target):
    """One order for every origin: the time of each file grows at the moment it enters the queue, never before."""
    with open(REQUESTS.parent / '.router-request.order', 'a+') as order:
        fcntl.flock(order, fcntl.LOCK_EX)
        order.seek(0)
        last = order.read(32).strip()
        turn = max(time.time_ns(), int(last) + 1 if last.isdigit() else 0)
        order.seek(0)
        order.truncate()
        order.write(str(turn))
        order.flush()
        os.utime(tmp, ns=(turn, turn))
        os.replace(tmp, target)


def main(argv):
    try:
        origin, action, params = parse(argv)
    except ValueError as error:
        print(json.dumps({'error': 'request_refused', 'field': str(error)}))
        return 2
    rid = '%s-%d-%s' % ('ha' if origin == 'home_assistant' else 'nr', int(time.time()), secrets.token_hex(4))
    tmp = REQUESTS.parent / ('.router-request-' + rid + '.tmp')  # outside the watched folder
    tmp.write_text(json.dumps({'action': action, 'params': params, 'origin': origin}))
    publish(tmp, REQUESTS / (rid + '.json'))
    print(json.dumps({'request_id': rid}))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
