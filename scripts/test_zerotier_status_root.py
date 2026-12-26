import importlib.util, json, pathlib, types, unittest

SPEC = importlib.util.spec_from_file_location('zt_status', pathlib.Path(__file__).with_name('zerotier-status-root.py'))
helper = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(helper)
NETWORK = {'id': 'private-network', 'name': 'private-name', 'status': 'OK', 'assignedAddresses': ['private-address']}


def runner(info=None, networks=None, active=True, code=0):
    def call(command, timeout=8):
        if 'is-active' in command:
            return types.SimpleNamespace(returncode=0 if active else 3, stdout='')
        value = info if command[-1] == 'info' else networks
        return types.SimpleNamespace(returncode=code, stdout=value if isinstance(value, str) else json.dumps(value))
    return call


class StatusTest(unittest.TestCase):
    def check(self, expected, **kwargs):
        result = helper.summary(runner(**kwargs))
        self.assertEqual({key: result[key] for key in expected}, expected)
        self.assertNotIn('private', json.dumps(result))

    def test_connected(self):
        self.check({'daemon': 'active', 'online': True, 'networks': 1, 'network_state': 'ok'},
                   info={'online': True, 'address': 'private-node'}, networks=[NETWORK])

    def test_worst_network_wins(self):
        self.check({'networks': 2, 'network_state': 'access_denied'}, info={'online': True},
                   networks=[NETWORK, {**NETWORK, 'status': 'ACCESS_DENIED'}])

    def test_no_network_no_address_and_unknown_state(self):
        self.check({'network_state': 'none'}, info={'online': True}, networks=[])
        self.check({'network_state': 'no_address'}, info={'online': True}, networks=[{**NETWORK, 'assignedAddresses': []}])
        self.check({'network_state': 'unknown'}, info={'online': True}, networks=[{**NETWORK, 'status': 'private-new-state'}])

    def test_stopped_and_unreadable(self):
        self.check({'daemon': 'inactive', 'online': False}, active=False)
        self.check({'daemon': 'unreadable'}, info='not json', networks=[])
        self.check({'daemon': 'unreadable'}, info={'online': True}, networks=['x'])
        self.check({'daemon': 'unreadable'}, info={}, networks=[], code=1)


if __name__ == '__main__':
    unittest.main()
