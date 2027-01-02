"""Size what no running system uses on this host. Read-only: it never removes anything.

Node-RED runs in a container and cannot see these host directories, so this is the
smallest external part: it only lists sizes. Home Assistant shows them and the owner
decides. Names and paths never leave the host; the report has fixed group labels.
"""

import json
import os
import re
import stat
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

DAY = 86_400
REPEAT_AFTER = 20 * 3600
MAX_ENTRIES = 400_000
MAX_SECONDS = 25.0
# Folders that a finished task left behind end in a date (-2212) or in a random suffix (.Ab12Cd34).
WORK = re.compile(r".+(-\d{4}|\.[A-Za-z0-9]{8})")
INSTALL = re.compile(r"raspberry-.+(-20\d{6}(-r\d+)?|[-.][A-Za-z0-9_]{8})")
GROUPS = ("work_folders", "install_leftovers", "download_cache", "trash")


class Limit(Exception):
    """The scan reached its budget."""


class Scan:
    def __init__(self, device, deadline):
        self.device, self.deadline, self.entries, self.complete, self.links = device, deadline, 0, True, set()

    def refuse(self):
        """Something could not be read: the sizes are only part of the truth."""
        self.complete = False

    def tree(self, path):
        """Allocated bytes and newest change below a directory, without following links or mounts."""
        total, newest, pending = 0, 0.0, [path]
        while pending:
            folder = pending.pop()
            try:
                with os.scandir(folder) as entries:
                    for entry in entries:
                        self.entries += 1
                        if self.entries > MAX_ENTRIES or time.monotonic() > self.deadline:
                            raise Limit
                        info = entry.stat(follow_symlinks=False)
                        if info.st_dev != self.device:
                            continue
                        if stat.S_ISDIR(info.st_mode):
                            pending.append(entry.path)
                        elif info.st_nlink > 1:
                            if info.st_ino in self.links:
                                continue
                            self.links.add(info.st_ino)
                        total += info.st_blocks * 512
                        newest = max(newest, info.st_mtime)
            except FileNotFoundError:
                continue
            except OSError:
                self.refuse()
        return total, newest


def folders(root, refused=lambda: None):
    """Folders inside `root`. One that does not exist has none; one that cannot be read calls `refused`."""
    try:
        with os.scandir(root) as entries:
            return sorted((Path(entry.path) for entry in entries if entry.is_dir(follow_symlinks=False)), key=str)
    except (FileNotFoundError, NotADirectoryError):
        return []
    except OSError:
        refused()
        return []


def in_use(refused=lambda: None, proc=Path("/proc"), units=(Path("/etc/systemd/system"), Path("/etc/cron.d"))):
    """Working directories of live processes, and the text of the units that could name a folder."""
    cwds, text = set(), []
    for entry in folders(proc, refused):
        if entry.name.isdigit():
            try:
                cwds.add(os.readlink(entry / "cwd"))
            except (FileNotFoundError, ProcessLookupError):
                pass
            except OSError:
                refused()
    for root in units:
        for folder, _, names in os.walk(root, onerror=lambda error: None if isinstance(error, FileNotFoundError) else refused()):
            for path in (Path(folder, name) for name in names):
                try:
                    if not path.is_file():
                        continue
                    if path.stat().st_size >= 262_144:
                        refused()  # It could name a folder, and nobody read it.
                        continue
                    text.append(path.read_text(encoding="utf-8", errors="replace"))
                except FileNotFoundError:
                    pass
                except OSError:
                    refused()
    return cwds, "\n".join(text)


def collect(root=Path("/"), now=None, usage=None):
    now = time.time() if now is None else now
    scan = Scan(root.stat().st_dev, time.monotonic() + MAX_SECONDS)
    cwds, units = in_use(scan.refuse) if usage is None else usage
    groups = {name: {"count": 0, "bytes": 0} for name in GROUPS}

    def add(name, path, idle_days):
        size, newest = scan.tree(path)
        busy = any(cwd == str(path) or cwd.startswith(f"{path}/") for cwd in cwds) or str(path) in units
        if size and not busy and now - newest >= idle_days * DAY:
            groups[name]["count"] += 1
            groups[name]["bytes"] += size

    try:
        for home in folders(root / "home", scan.refuse):
            for path in folders(home, scan.refuse):
                if not path.name.startswith(".") and WORK.fullmatch(path.name):
                    add("work_folders", path, 7)
            for name, inside in (("download_cache", ".npm/_cacache"), ("trash", ".local/share/Trash/files")):
                target = home / inside
                if target in folders(target.parent, scan.refuse):
                    add(name, target, 0)
        for path in folders(root / "var/lib", scan.refuse):
            if INSTALL.fullmatch(path.name):
                add("install_leftovers", path, 30)
    except Limit:
        scan.complete = False
    return {"observed_at": datetime.fromtimestamp(now, timezone.utc).isoformat(timespec="seconds"),
            "complete": scan.complete, "groups": groups}


def recent(report, now):
    """Yesterday's sizes are good enough: walk the folders once a day, not at every report."""
    try:
        if report.is_symlink():
            return None
        value = json.loads(report.read_text(encoding="utf-8"))["unused_files"]
        age = now - datetime.fromisoformat(value["observed_at"]).timestamp()
        return value if 0 <= age < REPEAT_AFTER and set(value["groups"]) == set(GROUPS) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


if __name__ == "__main__":
    print(json.dumps(recent(Path(sys.argv[1]), time.time()) or collect(), separators=(",", ":")))
