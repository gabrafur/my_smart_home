#!/usr/bin/python3 -ISB
"""Read-only root helper of the VPN health publisher (docs/VPN_HEALTH_NOTIFICATIONS.md).

Installed root-owned at /usr/local/sbin/smart-home-zerotier-status and called through `sudo -n`
with no arguments. zerotier-cli needs the root-only control token, which would also let its holder
join or leave networks, so the publisher receives this sanitized summary instead. Output: one JSON
line with the daemon state, whether the node is online and the worst state among the joined
networks. No network ID, node ID, name, address or peer is printed.
"""
import json, os, subprocess, sys

CLI = '/usr/sbin/zerotier-cli'
# Worst first. Anything the daemon reports outside this list becomes `unknown`.
STATES = ('ACCESS_DENIED', 'NOT_FOUND', 'AUTHENTICATION_REQUIRED', 'PORT_ERROR', 'CLIENT_TOO_OLD', 'REQUESTING_CONFIGURATION', 'OK')


def run(command, timeout=8):
    return subprocess.run(command, capture_output=True, text=True, timeout=timeout,
                          env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'})


def query(runner, topic):
    out = runner([CLI, '-j', topic])
    if out.returncode != 0:
        raise ValueError(topic)
    return json.loads(out.stdout)


def network_state(networks):
    if not networks:
        return 'none'
    found = {str(item.get('status')) for item in networks}
    if found - set(STATES):
        return 'unknown'
    state = next(value for value in STATES if value in found)
    if state == 'OK' and not all(item.get('assignedAddresses') for item in networks):
        return 'no_address'
    return state.lower()


def summary(runner=run):
    result = {'schema_version': 1, 'daemon': 'inactive', 'online': False, 'networks': 0, 'network_state': 'unknown'}
    if runner(['/usr/bin/systemctl', 'is-active', '--quiet', 'zerotier-one']).returncode != 0:
        return result
    result['daemon'] = 'active'
    try:
        info, networks = query(runner, 'info'), query(runner, 'listnetworks')
        if not isinstance(info, dict) or not isinstance(networks, list) or not all(isinstance(item, dict) for item in networks):
            raise ValueError('shape')
    except (ValueError, OSError, subprocess.SubprocessError):
        return {**result, 'daemon': 'unreadable'}
    return {**result, 'online': info.get('online') is True, 'networks': len(networks), 'network_state': network_state(networks)}


def main():
    if os.geteuid() != 0 or len(sys.argv) != 1:
        return 64
    print(json.dumps(summary(), separators=(',', ':')))
    return 0


if __name__ == '__main__':
    sys.exit(main())
