#!/usr/bin/python3
"""Bind the already pinned daily lock onto itself without replacing its inode."""
import ctypes
import fcntl
import json
import os
from pathlib import Path
import stat
import subprocess

LOCK = Path('/mnt/data/docker/.daily-maintenance.lock')
POLICY = Path('/usr/local/lib/raspberry-nodered-admin/policy.json')


def identity(info):
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError('expected a regular, single-link lock')
    return [info.st_dev, info.st_ino, info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)]


def protect(path, expected):
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if identity(os.fstat(fd)) != expected or identity(path.lstat()) != expected:
            raise ValueError('daily maintenance lock identity changed')
        if subprocess.run(['/usr/bin/mountpoint', '-q', path], timeout=5).returncode == 0:
            return
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        libc = ctypes.CDLL(None, use_errno=True)
        # OPEN_TREE_CLONE | AT_EMPTY_PATH. Both ends of the bind refer to the
        # checked descriptor, so a path rename cannot substitute another file.
        clone = libc.open_tree(fd, b'', 1 | 0x1000 | os.O_CLOEXEC)
        if clone < 0:
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error))
        try:
            # MOVE_MOUNT_F_EMPTY_PATH | MOVE_MOUNT_T_EMPTY_PATH
            if libc.move_mount(clone, b'', fd, b'', 0x04 | 0x40) < 0:
                error = ctypes.get_errno()
                raise OSError(error, os.strerror(error))
        finally:
            os.close(clone)
        if identity(path.lstat()) != expected:
            raise ValueError('daily maintenance lock path changed during mount')
        subprocess.run(['/usr/bin/mountpoint', '-q', path], check=True, timeout=5)
    finally:
        os.close(fd)


if __name__ == '__main__':
    policy_info = POLICY.lstat()
    if (not stat.S_ISREG(policy_info.st_mode) or policy_info.st_uid != 0
            or policy_info.st_nlink != 1 or stat.S_IMODE(policy_info.st_mode) != 0o600):
        raise ValueError('unexpected daily maintenance lock policy metadata')
    policy = json.loads(POLICY.read_bytes())
    protect(LOCK, policy['shared_locks'][str(LOCK)])
