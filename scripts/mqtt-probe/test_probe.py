"""Isolated MQTT probe against a fake broker: success, refused login, isolation not proven, lost delivery."""
import socket
import struct
import threading
import unittest
from pathlib import Path

import probe


def serve(behaviour):
    server = socket.socket(); server.bind(('127.0.0.1', 0)); server.listen(1)

    def handle():
        conn, _ = server.accept()
        client = probe.Client.__new__(probe.Client); client.sock, client.buf = conn, b''
        try:
            while True:
                kind, body = client.receive()
                if kind == 0x10:
                    conn.sendall(b'\x20\x02\x00' + bytes([behaviour.get('connack', 0)]))
                elif kind == 0x82:
                    pid, size = body[:2], struct.unpack('!H', body[2:4])[0]
                    topic = body[4:4 + size].decode()
                    grant = b'\x01' if topic.startswith(probe.TOPIC_PREFIX) else behaviour.get('device_grant', b'\x80')
                    conn.sendall(b'\x90\x03' + pid + grant)
                    if not topic.startswith(probe.TOPIC_PREFIX) and behaviour.get('retained'):
                        conn.sendall(probe.packet(0x31, probe.string(topic) + b'{}'))
                elif kind & 0xF0 == 0x30:
                    size = struct.unpack('!H', body[:2])[0]
                    pid = body[2 + size:4 + size]
                    conn.sendall(b'\x40\x02' + pid)
                    if not behaviour.get('lose'):
                        conn.sendall(probe.packet(0x32, body[:2 + size] + b'\x00\x09' + body[4 + size:]))
                elif kind == 0xE0:
                    break
        except (probe.Failed, OSError):
            pass
        finally:
            conn.close(); server.close()
    threading.Thread(target=handle, daemon=True).start()
    return server.getsockname()[1]


class ProbeTest(unittest.TestCase):
    def check(self, behaviour, timeout=2.0):
        return probe.run('127.0.0.1', serve(behaviour), 'probe', 'secret', timeout=timeout)

    def test_round_trip_and_device_topic_refused(self):
        r = self.check({})
        self.assertEqual((r['state'], r['isolation'], r['failed_step']), ('ok', 'device_topic_refused', None))
        self.assertIsInstance(r['round_trip_ms'], float)

    def test_refused_login_names_the_step(self):
        r = self.check({'connack': 5})
        self.assertEqual((r['state'], r['failed_step'], r['reason']), ('failed', 'connect', 'connack_refused_5'))

    def test_device_topic_delivered_is_not_isolation(self):
        r = self.check({'device_grant': b'\x00', 'retained': True})
        self.assertEqual((r['state'], r['isolation']), ('isolation_not_proven', 'device_topic_delivered'))

    def test_acknowledged_but_withheld_device_topic_is_isolation(self):
        probe.ISOLATION_WINDOW = 0.3
        r = self.check({'device_grant': b'\x00'})
        self.assertEqual((r['state'], r['isolation']), ('ok', 'device_topic_withheld'))

    def test_lost_delivery_fails_at_publish(self):
        r = self.check({'lose': True}, timeout=0.5)
        self.assertEqual((r['state'], r['failed_step']), ('failed', 'publish'))

    def test_unreachable_broker_fails_at_connect(self):
        s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
        r = probe.run('127.0.0.1', port, 'probe', 'secret', timeout=0.5)
        self.assertEqual((r['state'], r['failed_step']), ('failed', 'connect'))


class AclTemplateTest(unittest.TestCase):
    def test_tracked_acl_names_no_account_and_renders_once(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('mqtt_probe_install', Path(__file__).with_name('install.py'))
        install = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(install)
        template = Path(__file__).with_name('acl.txt').read_bytes()
        rendered = install.render_acl(template, 'household_example')
        self.assertIn(b'user household_example\ntopic readwrite #\n', rendered)
        self.assertIn(b'user raspberry_mcp_probe\ntopic readwrite raspberry-mcp/probe/#', rendered)
        for bad in ('', 'a b', 'x\nuser root'):
            with self.assertRaises(SystemExit):
                install.render_acl(template, bad)


if __name__ == '__main__':
    unittest.main()
