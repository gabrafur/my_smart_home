"""Measure allocated space in known temporary workspaces outside the checkout."""

import hashlib
import json
import os
import re
import stat
import sys
import time
from datetime import datetime, timezone
from pathlib import Path


VAR_TMP_PREFIXES = ("eva-mcp-release.", "raspberry-vault-reviewed.", "eva-operator-input.")
USER_CACHE_PREFIXES = ("raspberry-claude-publish.",)
MAX_ENTRIES = 50_000
MAX_CANDIDATES = 48
MAX_SECONDS = 5.0
MAX_DEPTH = 32
MAX_REPORT_BYTES = 16_384
REVIEW_BYTES = 500 * 1024**2
DAY = 24 * 3600
MAX_SAMPLE_GAP = DAY + 7 * 3600
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def timestamp(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="seconds")


def mount_targets():
    # Device comparison alone would miss bind mounts on the same filesystem.
    with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as stream:
        return {
            Path(re.sub(r"\\([0-7]{3})", lambda match: chr(int(match[1], 8)), row.split()[4]))
            for row in stream
        }


class Measurement:
    def __init__(self, checkout, *, mounts, deadline, filesystem=Path("/")):
        self.checkout = checkout
        self.filesystem = filesystem
        self.mounts = mounts
        self.device = filesystem.stat().st_dev
        self.filesystem_id = os.statvfs(filesystem).f_fsid
        self.deadline = deadline
        self.entries = 0
        self.candidates = {}
        self.linked_files = set()
        self.incomplete = 0

    def excluded(self, path):
        return path in self.mounts or path.is_relative_to(self.checkout)

    def step(self):
        if self.entries >= MAX_ENTRIES or time.monotonic() >= self.deadline:
            raise TimeoutError("metadata scan limit reached")
        self.entries += 1

    def open_scope(self, path):
        """Open every component without following symlinks or crossing a mount."""
        steps = path.relative_to(self.filesystem).parts
        if ".." in steps or path == self.filesystem:
            raise ValueError("invalid scope")
        current = self.filesystem
        fd = os.open(current, DIRECTORY_FLAGS)
        try:
            for step in steps:
                self.step()
                current /= step
                if self.excluded(current):
                    raise ValueError("excluded scope")
                child_fd = os.open(step, DIRECTORY_FLAGS, dir_fd=fd)
                os.close(fd)
                fd = child_fd
                if os.fstat(fd).st_dev != self.device:
                    raise ValueError("unexpected filesystem")
            return fd
        except Exception:
            os.close(fd)
            raise

    def allocated_tree(self, fd, path, depth=0):
        allocated = os.fstat(fd).st_blocks * 512
        if depth >= MAX_DEPTH:
            self.incomplete += 1
            return allocated
        try:
            with os.scandir(fd) as children:
                for entry in children:
                    self.step()
                    child = path / entry.name
                    if self.excluded(child):
                        self.incomplete += 1
                        continue
                    try:
                        info = entry.stat(follow_symlinks=False)
                        if info.st_dev != self.device:
                            self.incomplete += 1
                        elif stat.S_ISDIR(info.st_mode):
                            allocated += self.allocated_directory_entry(fd, child, info, depth + 1)
                        elif stat.S_ISREG(info.st_mode):
                            key = (info.st_dev, info.st_ino)
                            if info.st_nlink > 1:
                                if key in self.linked_files:
                                    continue
                                self.linked_files.add(key)
                            allocated += info.st_blocks * 512
                    except OSError:
                        self.incomplete += 1
        except OSError:
            self.incomplete += 1
        return allocated

    def allocated_directory_entry(self, fd, child, info, depth):
        with_fd = os.open(child.name, DIRECTORY_FLAGS, dir_fd=fd)
        try:
            actual = os.fstat(with_fd)
            if (actual.st_dev, actual.st_ino) != (info.st_dev, info.st_ino):
                self.incomplete += 1
                return 0
            return self.allocated_tree(with_fd, child, depth)
        finally:
            os.close(with_fd)

    def scan(self, root, prefixes):
        before = self.incomplete
        try:
            fd = self.open_scope(root)
        except FileNotFoundError:
            # An absent directory on the expected filesystem has no candidates.
            return True
        except (ValueError, OSError):
            return False
        try:
            with os.scandir(fd) as entries:
                eligible = []
                for entry in entries:
                    self.step()
                    if entry.name.startswith(prefixes):
                        if len(eligible) == MAX_CANDIDATES:
                            self.incomplete += 1
                            break
                        eligible.append(entry.name)
            for name in sorted(eligible):
                if len(self.candidates) >= MAX_CANDIDATES:
                    return False
                child = root / name
                if self.excluded(child):
                    self.incomplete += 1
                    continue
                try:
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if info.st_dev != self.device:
                        self.incomplete += 1
                    elif stat.S_ISDIR(info.st_mode):
                        # Store only a local comparison key, without a path or a filename.
                        identity = f"{self.filesystem_id}:{info.st_dev}:{info.st_ino}:{info.st_ctime_ns}"
                        key = hashlib.sha256(identity.encode()).hexdigest()[:24]
                        self.candidates[key] = self.allocated_directory_entry(fd, child, info, 0)
                except OSError:
                    self.incomplete += 1
            return self.incomplete == before
        except OSError:
            return False
        finally:
            os.close(fd)


def comparable_history(previous, now):
    try:
        if previous["status"] not in {"clear", "review_suggested"}:
            return None
        observed = datetime.fromisoformat(previous["observed_at"]).timestamp()
        history = previous["history"]
        anchor = datetime.fromisoformat(history["observed_at"]).timestamp()
        candidates = history["candidates"]
        if not anchor <= observed < now or now - observed > MAX_SAMPLE_GAP:
            return None
        if not 0 < len(candidates) <= MAX_CANDIDATES or not all(
            re.fullmatch(r"[0-9a-f]{24}", key) and type(size) is int and 0 <= size < 2**63
            for key, size in candidates.items()
        ):
            return None
        return anchor, history
    except (AttributeError, KeyError, OverflowError, TypeError, ValueError):
        return None


def summarize(candidates, coverage, expected_scopes, previous, now):
    total = sum(candidates.values())
    result = {
        "status": "clear",
        "reason": "no_threshold_hit",
        "observed_at": timestamp(now),
        "allocated_bytes": total,
        "candidate_count": len(candidates),
        "persistent_allocated_bytes": 0,
        "coverage": coverage,
    }
    if tuple(coverage) != tuple(expected_scopes):
        result.update(status="partial", reason="incomplete_scan")
        return result
    if total < REVIEW_BYTES:
        return result

    result["reason"] = "insufficient_history"
    prior = comparable_history(previous, now)
    if prior is not None:
        anchor, history = prior
        persistent = sum(min(size, history["candidates"].get(key, 0)) for key, size in candidates.items())
        if persistent >= REVIEW_BYTES:
            result["history"] = history
            if now - anchor >= DAY:
                result.update(status="review_suggested", reason="persistent_candidates",
                              persistent_allocated_bytes=persistent)
            return result
    result["history"] = {"observed_at": timestamp(now), "candidates": candidates}
    return result


def previous_review(report):
    try:
        fd = os.open(report, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_REPORT_BYTES:
                return None
            payload = json.loads(stream.read(MAX_REPORT_BYTES + 1))
        if payload["schema_version"] == 1:
            return payload.get("external_temporary_review")
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def collect(checkout, scopes, previous, now=None):
    now = time.time() if now is None else now
    try:
        measurement = Measurement(checkout, mounts=mount_targets(),
                                  deadline=time.monotonic() + MAX_SECONDS)
    except (OSError, ValueError, IndexError):
        return summarize({}, [], scopes, None, now)
    coverage = [label for label, (root, prefixes) in scopes.items() if measurement.scan(root, prefixes)]
    return summarize(measurement.candidates, coverage, scopes, previous, now)


if __name__ == "__main__":
    checkout_root, operator_home, previous_report = map(Path, sys.argv[1:])
    scopes = {
        "var_tmp": (Path("/var/tmp"), VAR_TMP_PREFIXES),
        "user_publish_cache": (operator_home / ".cache", USER_CACHE_PREFIXES),
    }
    print(json.dumps(collect(checkout_root, scopes, previous_review(previous_report)), separators=(",", ":")))
