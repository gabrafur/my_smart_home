"""Copy the default local journal to a bounded private archive on disk."""

import fcntl
import gzip
import json
import os
from pathlib import Path
import shutil
import subprocess


JOURNALCTL = ('/usr/bin/journalctl', '--system', '--quiet', '--no-pager')
EXPORT_FIELDS = '--output-fields=MESSAGE,PRIORITY,_SYSTEMD_UNIT,SYSLOG_IDENTIFIER,_TRANSPORT'
ARCHIVE_LIMIT = 256 * 1024 * 1024
RUN_LIMIT = 8 * 1024 * 1024
SPACE_RESERVE = 128 * 1024
MAX_CURSOR_BYTES = 4096


class BatchTooLarge(Exception):
    pass


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def checkpoint(path):
    cursor = path.read_bytes().strip()
    if not cursor or len(cursor) > MAX_CURSOR_BYTES or len(cursor.splitlines()) != 1:
        raise ValueError('invalid cursor')
    return cursor.decode('ascii')


def retained(cursor):
    result = subprocess.run(
        [*JOURNALCTL, '--output=json', '--output-fields=PRIORITY', '--lines=+1', '--cursor=' + cursor],
        check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5,
    )
    return bool(result.stdout) and json.loads(result.stdout).get('__CURSOR') == cursor


def export_batch(pending, prior, limit, entries):
    cursor_file = pending / 'cursor'
    cursor_file.unlink(missing_ok=True)
    if prior:
        cursor_file.write_text(prior + '\n', encoding='ascii')
    destination = pending / 'journal.export.gz'
    with destination.open('wb') as raw, subprocess.Popen(
        [*JOURNALCTL, '--output=export', EXPORT_FIELDS, '--lines=+' + str(entries), '--cursor-file=' + str(cursor_file)],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    ) as export:
        try:
            length = 0
            with gzip.GzipFile(filename='', fileobj=raw, mode='wb', compresslevel=1, mtime=0) as compressed:
                while data := export.stdout.read1(65536):
                    length += len(data)
                    if length > RUN_LIMIT:
                        raise BatchTooLarge('skipped_entry_over_run_budget')
                    compressed.write(data)
                    if raw.tell() > limit:
                        raise BatchTooLarge('skipped_archive_at_capacity')
            if export.wait() != 0:
                raise RuntimeError('journal export failed')
            if raw.tell() > limit:
                raise BatchTooLarge('skipped_archive_at_capacity')
            if not length:
                return False
            if checkpoint(cursor_file) == prior:
                raise ValueError('cursor did not advance')
            raw.flush()
            os.fdatasync(raw.fileno())
        except BaseException:
            if export.poll() is None:
                export.kill()
            raise
    with cursor_file.open('rb') as handle:
        os.fdatasync(handle.fileno())
    return True


def archive(root):
    with (root / '.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        pending = root / '.pending'
        # A previous interruption can leave only uncommitted staging files here.
        if pending.exists():
            shutil.rmtree(pending)
        captures = sorted(path for path in root.iterdir() if path.name.isdecimal())
        used = root.stat().st_blocks * 512
        for directory in captures:
            used += (directory.stat().st_blocks + sum(path.stat().st_blocks for path in directory.iterdir())) * 512
        limit = min(RUN_LIMIT, ARCHIVE_LIMIT - used - SPACE_RESERVE)
        if limit <= 0:
            return 'skipped_archive_at_capacity'
        prior = checkpoint(captures[-1] / 'cursor') if captures else None
        gap = prior is not None and not retained(prior)
        pending.mkdir(mode=0o700)
        try:
            for entries in (1024, 128, 1):
                try:
                    captured = export_batch(pending, None if gap else prior, limit, entries)
                    break
                except BatchTooLarge as error:
                    reason = str(error)
            else:
                return reason
            if not captured:
                return 'no_new_data_previous_cursor_unavailable' if gap else 'no_new_data'
            gap = gap or (prior is not None and not retained(prior))
            if gap:
                with (pending / 'coverage').open('w', encoding='ascii') as handle:
                    handle.write('previous_cursor_unavailable\n')
                    handle.flush()
                    os.fdatasync(handle.fileno())
            sync_directory(pending)
            # The new cursor becomes visible only with the complete, synced export.
            sequence = int(captures[-1].name) + 1 if captures else 1
            pending.rename(root / f'{sequence:012d}')
            sync_directory(root)
            return 'captured_after_gap' if gap else 'captured'
        finally:
            if pending.exists():
                shutil.rmtree(pending)


def main():
    try:
        state = archive(Path(os.environ['STATE_DIRECTORY']))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, KeyError):
        print('journal_archive=error')
        return 1
    print('journal_archive=' + state)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
