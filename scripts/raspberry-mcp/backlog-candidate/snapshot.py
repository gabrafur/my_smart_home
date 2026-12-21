"""Offline recovery archive. Run only from an administrator-reviewed installation.

No service control, caller paths, upload, deletion or privilege delegation.
The OS adapter preserves Unix ownership, ACLs, xattrs and a shared directory lock.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

CONFIG = Path("/etc/raspberry-backlog")
PRIVATE = Path("/var/lib/raspberry-backlog")
LIB = Path("/usr/local/lib/raspberry-backlog")
SYSTEM = Path("/etc/systemd/system")
SERVICE_TEMPLATE = "raspberry-backlog@.service"
BACKUPS = Path("/var/backups")
PERMANENT = Path("/srv/smart-home/backlog")
FIXED = (CONFIG, PRIVATE, LIB, LIB.parent / "raspberry-mcp/relay.py",
         SYSTEM / "raspberry-backlog.socket", SYSTEM / SERVICE_TEMPLATE,
         SYSTEM / "raspberry-mcp-tunnel.service")
ENV = {"PATH": "/usr/bin:/bin", "LC_ALL": "C"}


def check(condition):
    if not condition:
        raise ValueError("snapshot_precondition")


def command(*args, cwd="/"):
    return subprocess.run(args, cwd=cwd, check=True, env=ENV, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout


def queue():
    instance = SERVICE_TEMPLATE.replace("@.", "@probe.")
    bindings = command("/usr/bin/systemctl", "show", instance,
                       "--value", "-p", "BindPaths").decode().split()
    paths = [v.split(":")[0] for v in bindings if v.endswith(":/queue:rbind")]
    check(len(paths) == 1)
    path = Path(paths[0])
    check(path == PERMANENT or re.fullmatch(
        r"/mnt/data/docker/\.local-state/eva-maintenance/[\w.-]+/[\w.-]+", str(path)))
    check(path.resolve(strict=True) == path)
    return path


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inventory(paths):
    result = {}
    for path in paths:
        check(path.resolve(strict=True) == path)
        info = path.lstat()
        if stat.S_ISDIR(info.st_mode):
            result[path] = None
            result.update(inventory(sorted(path.iterdir())))
        else:
            check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
            result[path] = (info.st_dev, info.st_ino, info.st_ctime_ns, info.st_size)
    return result


def capture(paths, output, document, revision):
    members = inventory(paths)
    check(document in members and checksum(document) == revision)
    size = sum(meta[3] for meta in members.values() if meta)
    check(shutil.disk_usage(output).free > 3 * size + 256 * 1024 ** 2)
    archive = output / "recovery.tar"
    options = ["/usr/bin/tar", "--numeric-owner", "--acls", "--xattrs", "--file", str(archive)]
    names = [str(path.relative_to("/")) for path in members]
    command(*options, "--create", "--no-recursion", "--", *names)
    with tarfile.open(archive, "r:") as packed:
        remaining = set(names)
        for member in packed:
            check(member.isdir() or member.isreg())
            remaining.remove(member.name)
        check(not remaining)
    command(*options, "--compare")
    check(members == inventory(paths))
    with tempfile.TemporaryDirectory(dir=output) as restore:
        command(*options, "--extract", "--same-permissions", cwd=restore)
        command(*options, "--compare", cwd=restore)
        for path, meta in members.items():
            if meta:
                copy = Path(restore) / path.relative_to("/")
                check(checksum(copy) == checksum(path))
    check(members == inventory(paths) and checksum(document) == revision)
    manifest = output / "SHA256SUMS"
    acl = output / "queue.acl"
    acl.write_bytes(command("/usr/bin/getfacl", "--absolute-names", str(document.parent), str(document)))
    manifest.write_text("".join(checksum(f) + "  " + f.name + "\n" for f in (archive, acl)))
    command("/usr/bin/sha256sum", "--check", "--strict", "SHA256SUMS", cwd=output)
    for path in (archive, acl, manifest, output, output.parent):
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    return {"revision": revision, "bytes": document.stat().st_size,
            "files": sum(value is not None for value in members.values()),
            "archive_sha256": checksum(archive), "restore_verified": True}


def main():
    check(os.geteuid() == 0 and len(sys.argv) == 2 and re.fullmatch("[a-f0-9]{64}", sys.argv[1]))
    os.umask(0o077)
    check(BACKUPS.resolve(strict=True) == BACKUPS and BACKUPS.stat().st_uid == 0
          and not BACKUPS.stat().st_mode & 0o022)
    path = queue()
    lock = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    info = os.fstat(lock)
    policy = json.loads((CONFIG / "policy.json").read_bytes())
    check([info.st_dev, info.st_ino] == policy["identity"])
    check(checksum(CONFIG / "summaries.json") == policy["summaries_hash"])
    doc = path / "BACKLOG.md"
    check(doc.lstat().st_uid == info.st_uid == PRIVATE.stat().st_uid != 0)
    check(not info.st_mode & 0o022 and stat.S_IMODE(doc.lstat().st_mode) == 0o644)
    check((PRIVATE / "audit.json").is_file() and (CONFIG / "preview.key").stat().st_size == 32)
    paths = [doc, *FIXED]
    for unit in FIXED[-3:]:
        folder = unit.with_name(unit.name + ".d")
        if folder.exists():
            paths.append(folder)
    output = Path(tempfile.mkdtemp(prefix="raspberry-backlog-", dir=BACKUPS))
    result = capture(paths, output, doc, sys.argv[1])
    check(path == queue() and os.path.samestat(info, path.stat()))
    print(json.dumps(dict(result, snapshot=output.name)))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("snapshot_unconfirmed_keep_admission_closed")
