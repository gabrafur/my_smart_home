import json
import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import vault_broker  # noqa: E402
from bw_cli import Bw  # noqa: E402

MASTER = 'correct horse battery staple'
SECRET_MARKERS = ('s3cret-current-pass', 'JBSWY3DPEHPK3PXP', 'OPENSSH PRIVATE KEY', 'other-secret-pass')


def seed_items(host='service.example'):
    return [
        {'id': 'item-alice', 'type': 1, 'name': 'Serviço Teste', 'folderId': None, 'notes': 'nota original',
         'revisionDate': 'rev-a', 'attachments': [{'id': 'att1', 'fileName': 'a.txt'}],
         'fields': [{'name': 'custom', 'value': 'keep-me', 'type': 0, 'linkedId': None}],
         'login': {'username': 'alice', 'password': 's3cret-current-pass', 'totp': 'JBSWY3DPEHPK3PXP',  # PRIVACY_TEST_FIXTURE
                   'uris': [{'match': None, 'uri': 'https://%s/login' % host}]}},
        {'id': 'item-bob', 'type': 1, 'name': 'Serviço Teste', 'folderId': None, 'notes': None,
         'revisionDate': 'rev-b', 'fields': [],
         'login': {'username': 'bob', 'password': 'other-secret-pass', 'totp': None,  # PRIVACY_TEST_FIXTURE
                   'uris': [{'match': None, 'uri': 'https://%s/' % host}]}},
        {'id': 'item-note', 'type': 2, 'name': 'Nota solta', 'folderId': None, 'notes': 'x', 'revisionDate': 'rev-n',
         'fields': []},
    ]


class Env:
    def __init__(self, items=None, extra_config=None):
        self.dir = tempfile.mkdtemp(prefix='vault-test-')
        self.store = os.path.join(self.dir, 'store.json')
        self.fail = os.path.join(self.dir, 'fail.json')
        Path(self.store).write_text(json.dumps({'logged_in': True, 'session': None, 'folders': [],
                                                'items': items if items is not None else seed_items()}))
        self.config = {'bw_command': [sys.executable, '-I', str(HERE / 'fake_bw.py')], 'appdata': self.dir,
                       'ledger': os.path.join(self.dir, 'ledger.json'), 'runtime_dir': self.dir,
                       'idle_lock_seconds': 3600, 'max_session_seconds': 7200}
        self.config.update(extra_config or {})
        bw = Bw(self.config['bw_command'], self.dir, timeout=30,
                base_env={'FAKE_BW_STORE': self.store, 'FAKE_BW_FAIL': self.fail})
        self.broker = vault_broker.Broker(self.config, bw)
        self.broker.log = lambda **_fields: None

    def unlock(self):
        return self.broker.admin({'verb': 'unlock', 'password': MASTER})

    def call(self, tool, **args):
        return self.broker.call(tool, args)

    def state(self):
        return json.loads(Path(self.store).read_text())

    def item(self, item_id):
        return next(i for i in self.state()['items'] if i['id'] == item_id)

    def fail_next(self, kind, seq):
        Path(self.fail).write_text(json.dumps({kind: seq}))
