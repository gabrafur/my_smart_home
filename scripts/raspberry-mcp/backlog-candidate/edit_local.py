"""Local editor save filter. Never installed in the MCP or exposed as a tool."""
import fcntl
import os
import sys

import backlog as b


def save(root, expected, data, mode=0o644):
    b.require(b.re.fullmatch(b.HASH, expected), "invalid_revision")
    b.require(0 < len(data) <= b.MAX_BYTES and b"\x00" not in data, "invalid_document")
    data.decode("utf-8")
    lock = os.open(".", os.O_DIRECTORY, dir_fd=root)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        old = b.read_file(root, b.TARGET, mode=mode)
        b.require(b.digest(old[0]) == expected, "conflict")
        if old[0] != data:
            b.publish(root, b.TARGET, data, old, mode=mode)
        b.require(b.read_file(root, b.TARGET, mode=mode)[0] == data, "readback_failed")
        return b.digest(data)
    finally:
        os.close(lock)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Run in the backlog directory: edit_local.py ORIGINAL_SHA256 < revised.md")
    try:
        print(save(None,
                   sys.argv[1], sys.stdin.buffer.read(b.MAX_BYTES + 1)))
    except BlockingIOError:
        sys.exit("busy")
    except b.Refused as exc:
        sys.exit(str(exc))
    except (OSError, ValueError):
        sys.exit("verify_current_revision")
