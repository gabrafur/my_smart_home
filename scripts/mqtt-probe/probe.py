#!/usr/bin/python3 -I
"""Isolated MQTT functional probe (05/12/2026, owner authorization).

Connects to Mosquitto with its own user, which the broker ACL confines to raspberry-mcp/probe/#, subscribes to a
fresh nonce topic, publishes one QoS 1 message and waits for the broker to deliver it back. It then asks for the
retained Zigbee2MQTT bridge state and expects the broker to refuse or withhold it, which proves the isolation. Nothing else is published or read.
The result is written atomically to /run/raspberry-mqtt-probe/result.json; valid_until (two cadences) is the
producer's own freshness rule. A failure names the step; the probe never retries inside a run.
"""
import json
import os
import secrets
import socket
import struct
import sys
import time

CADENCE = 300
TOPIC_PREFIX = 'raspberry-mcp/probe/'
DEVICE_TOPIC = 'zigbee2mqtt/bridge/state'
ISOLATION_WINDOW = 3.0
OUT = '/run/raspberry-mqtt-probe/result.json'


class Failed(Exception):
    pass


def string(value):
    raw = value.encode()
    return struct.pack('!H', len(raw)) + raw


def packet(kind, body):
    length, encoded = len(body), b''
    while True:
        byte, length = length % 128, length // 128
        encoded += bytes([byte | (0x80 if length else 0)])
        if not length:
            return bytes([kind]) + encoded + body


class Client:
    def __init__(self, host, port, timeout):
        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.buf = b''

    def send(self, data):
        self.sock.sendall(data)

    def read(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise Failed('connection_closed')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def receive(self):
        kind = self.read(1)[0]
        length, shift = 0, 0
        while True:
            byte = self.read(1)[0]
            length += (byte & 0x7F) << shift
            shift += 7
            if not byte & 0x80:
                break
            if shift > 21:
                raise Failed('malformed_length')
        return kind, self.read(length)

    def close(self):
        try:
            self.send(b'\xe0\x00')
        except OSError:
            pass
        self.sock.close()


def run(host, port, user, password, clock=time.time, timeout=5.0):
    nonce = secrets.token_hex(8)
    topic = TOPIC_PREFIX + nonce
    step = 'connect'
    client = None
    try:
        client = Client(host, port, timeout)
        client.send(packet(0x10, string('MQTT') + bytes([4, 0xC2]) + struct.pack('!H', 30)
                           + string('raspberry-mcp-probe-' + nonce[:8]) + string(user) + string(password)))
        kind, body = client.receive()
        if kind != 0x20 or len(body) != 2:
            raise Failed('unexpected_connack')
        if body[1] != 0:
            raise Failed('connack_refused_%d' % body[1])
        step = 'subscribe'
        client.send(packet(0x82, struct.pack('!H', 1) + string(topic) + b'\x01'))
        kind, body = client.receive()
        if kind != 0x90 or body[:2] != struct.pack('!H', 1) or body[2:] not in (b'\x00', b'\x01'):
            raise Failed('probe_topic_subscription_refused')
        step = 'publish'
        payload = json.dumps({'nonce': nonce}).encode()
        started = clock()
        client.send(packet(0x32, string(topic) + struct.pack('!H', 2) + payload))
        acked = delivered = False
        while not (acked and delivered):
            kind, body = client.receive()
            if kind == 0x40 and body == struct.pack('!H', 2):
                acked = True
            elif kind & 0xF0 == 0x30:
                size = struct.unpack('!H', body[:2])[0]
                got_topic = body[2:2 + size].decode()
                rest = body[2 + size:]
                if kind & 0x06:
                    pid, rest = rest[:2], rest[2:]
                    client.send(b'\x40\x02' + pid)
                if got_topic != topic or rest != payload:
                    raise Failed('unexpected_delivery')
                delivered = True
        round_trip = round((clock() - started) * 1000, 1)
        step = 'isolation'
        # Mosquitto 2.1 acknowledges the subscription and enforces the ACL at delivery. The Zigbee2MQTT bridge state
        # is always retained, so any delivery inside the window means the ACL does not confine this user. The
        # payload is discarded unread.
        client.send(packet(0x82, struct.pack('!H', 3) + string(DEVICE_TOPIC) + b'\x00'))
        kind, body = client.receive()
        if kind != 0x90 or body[:2] != struct.pack('!H', 3):
            raise Failed('unexpected_suback')
        isolation = 'device_topic_refused'
        if body[2:] != b'\x80':
            client.sock.settimeout(ISOLATION_WINDOW)
            try:
                while True:
                    kind, _ = client.receive()
                    if kind & 0xF0 == 0x30:
                        isolation = 'device_topic_delivered'
                        break
            except (socket.timeout, TimeoutError):
                isolation = 'device_topic_withheld'
        return {'state': 'ok' if isolation in ('device_topic_refused', 'device_topic_withheld') else 'isolation_not_proven', 'failed_step': None,
                'reason': None, 'round_trip_ms': round_trip, 'isolation': isolation}
    except (Failed, OSError, ValueError, UnicodeDecodeError) as exc:
        reason = str(exc) if isinstance(exc, Failed) else type(exc).__name__.lower()
        return {'state': 'failed', 'failed_step': step, 'reason': reason, 'round_trip_ms': None, 'isolation': 'unknown'}
    finally:
        if client is not None:
            client.close()


def write(result, now):
    body = dict(result, source='mqtt_functional_probe', broker='mosquitto', observed_at=round(now, 3),
                cadence_seconds=CADENCE, valid_until=round(now + 2 * CADENCE, 3))
    tmp = OUT + '.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'w') as handle:
        json.dump(body, handle, sort_keys=True)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(tmp, 0o644)
    os.replace(tmp, OUT)


def main():
    host = os.environ['MQTT_PROBE_HOST']
    credential = os.path.join(os.environ['CREDENTIALS_DIRECTORY'], 'mqtt-probe')
    with open(credential) as handle:
        user, password = handle.read().strip().split(':', 1)
    result = run(host, 1883, user, password)
    write(result, time.time())
    print(json.dumps({'state': result['state'], 'failed_step': result['failed_step'], 'reason': result['reason']}))
    return 0 if result['state'] == 'ok' else 1


if __name__ == '__main__':
    sys.exit(main())
