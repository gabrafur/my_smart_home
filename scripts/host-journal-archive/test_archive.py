import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import archive


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def capture(self, cursor):
        def export(pending, prior, limit, entries):
            (pending / 'journal.export.gz').write_bytes(b'test archive')
            (pending / 'cursor').write_text(cursor + '\n', encoding='ascii')
            return True
        return patch.object(archive, 'export_batch', side_effect=export)

    def test_partial_output_cannot_advance_the_committed_cursor(self):
        with self.capture('cursor-1'):
            self.assertEqual(archive.archive(self.root), 'captured')
        with patch.object(archive, 'retained', return_value=True):
            with patch.object(archive, 'export_batch', side_effect=RuntimeError):
                with self.assertRaises(RuntimeError):
                    archive.archive(self.root)
            (self.root / '.pending').mkdir()
            (self.root / '.pending' / 'cursor').write_text('uncommitted', encoding='ascii')
            with self.capture('cursor-2') as export:
                self.assertEqual(archive.archive(self.root), 'captured')
                self.assertEqual(export.call_args.args[1], 'cursor-1')
        self.assertFalse((self.root / '.pending').exists())
        self.assertEqual(archive.checkpoint(self.root / '000000000001' / 'cursor'), 'cursor-1')
        self.assertEqual(archive.checkpoint(self.root / '000000000002' / 'cursor'), 'cursor-2')

    def test_evicted_cursor_leaves_a_gap_marker_and_preserves_earlier_exports(self):
        with self.capture('cursor-before-reboot'):
            self.assertEqual(archive.archive(self.root), 'captured')
        with patch.object(archive, 'retained', return_value=False), self.capture('cursor-after-reboot') as export:
            self.assertEqual(archive.archive(self.root), 'captured_after_gap')
            self.assertIsNone(export.call_args.args[1])
        self.assertTrue((self.root / '000000000001' / 'journal.export.gz').is_file())
        self.assertEqual((self.root / '000000000002' / 'coverage').read_text(), 'previous_cursor_unavailable\n')

    def test_capacity_preserves_previous_output_without_reading_the_journal(self):
        with self.capture('cursor-1'):
            self.assertEqual(archive.archive(self.root), 'captured')
        with patch.object(archive, 'ARCHIVE_LIMIT', archive.SPACE_RESERVE), patch.object(archive, 'export_batch') as export:
            self.assertEqual(archive.archive(self.root), 'skipped_archive_at_capacity')
            export.assert_not_called()
        self.assertEqual(archive.checkpoint(self.root / '000000000001' / 'cursor'), 'cursor-1')

    def test_used_space_is_counted_once_and_recounted_when_in_doubt(self):
        for number in (1, 2):
            with self.capture(f'cursor-{number}'), patch.object(archive, 'retained', return_value=True):
                archive.archive(self.root)
        status = archive.load_status(self.root)
        self.assertEqual((status['sequence'], status['state'], status['limit']), (2, 'captured', archive.ARCHIVE_LIMIT))
        captures = ['000000000001', '000000000002']
        measured = sum(archive.size(self.root / name) for name in captures)
        self.assertEqual(status['captures_bytes'], measured)
        with patch.object(archive, 'size', side_effect=AssertionError):
            self.assertEqual(archive.occupied(self.root, captures, status), measured)
        older = dict(status, sequence=1, captures_bytes=archive.size(self.root / captures[0]))
        self.assertEqual(archive.occupied(self.root, captures, older), measured)
        for doubtful in ({}, dict(status, sequence=9), dict(status, captures_bytes='1'), dict(status, captures_bytes=-1)):
            self.assertEqual(archive.occupied(self.root, captures, doubtful), measured)
        for damaged in ('', '[]', '{'):
            (self.root / 'status.json').write_text(damaged, encoding='ascii')
            self.assertEqual(archive.load_status(self.root), {})

    def test_full_archive_reports_it_and_keeps_the_last_capture_time(self):
        with self.capture('cursor-1'), patch.object(archive.time, 'time', return_value=1000):
            archive.archive(self.root)
        with patch.object(archive, 'ARCHIVE_LIMIT', archive.SPACE_RESERVE), patch.object(archive.time, 'time', return_value=2000):
            archive.archive(self.root)
        status = json.loads((self.root / 'status.json').read_text())
        self.assertEqual((status['state'], status['at'], status['captured_at'], status['sequence']),
                         ('skipped_archive_at_capacity', 2000, 1000, 1))


if __name__ == '__main__':
    unittest.main()
