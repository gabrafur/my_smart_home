import ast, importlib.util, json, sys, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('derive', HERE / 'derive.py')
D = importlib.util.module_from_spec(spec); spec.loader.exec_module(D)
CANDIDATE = HERE.parent / 'nodered-admin-candidate'


def undo(name, text):
    for old, new in reversed(D.EDITS[name]):
        assert text.count(new) == 1, name
        text = text.replace(new, old)
    return text.encode()


def baseline(extra=b'\nHOST_ONLY = True\n'):
    """The published sources without the edits, plus a host-only part."""
    before = {n: undo(n, (CANDIDATE / n).read_text()) + extra for n in D.SOURCES}
    before['engine.py'] += b"PIN = '" + b'a' * 64 + b"'\n"
    before['policy.json'] = json.dumps({'sources': {**{n: D.sha(before[n]) for n in D.SOURCES}, 'other.py': 'c' * 64},
                                        'engine': {'maximum_deploys_per_24h': 4}, 'expires_at': 7}).encode()
    before['unit'] = b'ExecStart=/x ' + D.sha(before['policy.json']).encode() + b'\nRuntimeMaxSec=45\n'
    before['review.py'] = b"ENGINE = '" + D.sha(before['engine.py']).encode() + b"'\n"
    before['receive.py'] = b"PIN = '" + D.sha(before['review.py']).encode() + b"'\n"
    return before


class Derive(unittest.TestCase):
    def test_published_sources_are_exactly_the_edits(self):
        before = baseline(b'')
        for name in D.SOURCES:
            source = undo(name, (CANDIDATE / name).read_text())
            self.assertEqual(D.edit(name, source), (CANDIDATE / name).read_bytes())
        self.assertNotIn(b'session_lease', before['coordination.py'])

    def test_chain_moves_only_pins_and_keeps_host_parts(self):
        before = baseline(); after = D.derive(before, [('a' * 64, 'b' * 64)])
        old, new = json.loads(before['policy.json']), json.loads(after['policy.json'])
        self.assertEqual({k: v for k, v in old.items() if k != 'sources'}, {k: v for k, v in new.items() if k != 'sources'})
        self.assertEqual(new['sources'], {**{n: D.sha(after[n]) for n in D.SOURCES}, 'other.py': 'c' * 64})
        self.assertTrue(all(b'HOST_ONLY = True' in after[n] for n in D.SOURCES))
        self.assertIn(b"PIN = '" + b'b' * 64, after['engine.py'])
        self.assertIn(D.sha(after['policy.json']).encode(), after['unit'])
        self.assertIn(b'RuntimeMaxSec=45', after['unit'])
        self.assertIn(D.sha(after['engine.py']).encode(), after['review.py'])
        self.assertIn(D.sha(after['review.py']).encode(), after['receive.py'])

    def test_unknown_or_repeated_or_already_derived_baseline_is_refused(self):
        for change in (lambda b: b.update({'gateway.py': b['gateway.py'].replace(b'session_receipt_adapter_required', b'other')}),
                       lambda b: b.update({'unit': b['unit'] * 2}),
                       lambda b: b.update({'policy.json': b['policy.json'].replace(b'"sources": {"engine.py": "', b'"sources": {"engine.py": "0', 1)}),
                       lambda b: b.pop('unit'), lambda b: b.update(D.derive(b)), lambda b: b.update({'extra': b'x'})):
            before = baseline(); change(before)
            with self.assertRaises(ValueError):
                D.derive(before)
        for pair in (('d' * 64, 'e' * 64), ('a', 'b')):
            with self.assertRaises(ValueError):
                D.derive(baseline(), [pair])


if __name__ == '__main__':
    unittest.main()
