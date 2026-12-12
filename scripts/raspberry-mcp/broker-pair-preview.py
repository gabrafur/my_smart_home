#!/usr/bin/env python3
"""Read-only preview for the router and collector-recovery broker revisions.

Run with --rehearse for an isolated replacement and cold rollback using the
reviewed Git before-images and the current candidate bytes. No mode installs
files, starts a unit, calls the router, or writes a production receipt.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
BROKERS = {
    "router": (
        Path("/usr/local/lib/raspberry-router/broker.py"),
        "8519537157d735cfc93182c0ed631e1491dd79de",
        "b750bb8c466d3939dea738997bb8b744b3e268fb0b3b0b34c054883b087bf0ac",
        "5896a1813e531043485cc3d435da6b86fbdc446066dc3240f6c7e1bc7000f0c5",
    ),
    "collector-recovery": (
        Path("/usr/local/lib/raspberry-collector-recovery/broker.py"),
        "436fd7a51a0fb5a9de254cf9eaa1db6fc4fb4299",
        "a18bf9c9fdc12ff4d631da9b259fbefe31011ed4117c7f7f4b222be60ff51a99",
        "8f3e4904ecafba1e7eb70c1461a998e148c5e01cd7fdf52092a434ad26b7057f",
    ),
}
UNITS = {
    "raspberry-router.socket": "active",
    "raspberry-router-collect.timer": "active",
    "raspberry-router-collect.service": "inactive",
    "raspberry-collector-recovery.socket": "active",
    "raspberry-collector-incidents.timer": "active",
    "raspberry-collector-incidents.service": "inactive",
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def source(name):
    return Path("scripts/raspberry-mcp") / name / "broker.py"


def capture(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as file:
        before = os.fstat(file.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size > 1_048_576 or before.st_nlink != 1:
            raise ValueError(f"target must be a regular file with one link: {path}")
        data = file.read(1_048_577)
        after = path.lstat()
        if (before.st_dev, before.st_ino, before.st_ctime_ns) != (
                after.st_dev, after.st_ino, after.st_ctime_ns):
            raise ValueError(f"file changed while reading: {path}")
        attrs = {key: os.getxattr(file.fileno(), key) for key in os.listxattr(file.fileno())}
    return data, (before.st_uid, before.st_gid, stat.S_IMODE(before.st_mode), attrs)


def require_digest(data, expected, name, stage):
    if sha(data) != expected:
        raise ValueError(f"{name}: {stage} hash differs; preserve current file and stop")


def health():
    result = {}
    for unit, expected in UNITS.items():
        output = subprocess.check_output(
            ["systemctl", "show", "-p", "ActiveState", "-p", "Result", unit],
            text=True, timeout=5)
        fields = dict(line.split("=", 1) for line in output.splitlines() if "=" in line)
        result[unit] = fields
        if fields.get("ActiveState") != expected or fields.get("Result") != "success":
            raise ValueError(f"{unit}: unexpected health or active collection; observe again before any effect")
    return result


def candidates():
    files = {}
    for name, (_, _, _, expected) in BROKERS.items():
        data, _ = capture(ROOT / source(name))
        require_digest(data, expected, name, "candidate")
        compile(data, str(source(name)), "exec")
        files[name] = data
    return files


def preview(files):
    targets = []
    for name, (path, _, expected, _) in BROKERS.items():
        if path.parent.resolve() != path.parent:
            raise ValueError(f"{name}: unexpected target directory identity")
        installed, (uid, gid, mode, attrs) = capture(path)
        require_digest(installed, expected, name, "installed")
        targets.append({"component": name, "target": str(path), "uid": uid, "gid": gid,
                        "mode": oct(mode), "extended_attribute_names": sorted(attrs),
                        "before_sha256": sha(installed), "candidate_sha256": sha(files[name]),
                        "rollback_sha256": sha(installed)})
    return {"state": "preview_only", "targets": targets, "health": health(),
            "effect_admission": "external_required", "installed": False}


def rehearse(files):
    with tempfile.TemporaryDirectory(prefix="broker-pair-rehearsal-") as folder:
        workspace = Path(folder)
        samples = {}
        for name, (_, before_ref, before_sha, _) in BROKERS.items():
            before = subprocess.check_output(
                ["git", "show", f"{before_ref}:{source(name)}"], cwd=ROOT, timeout=5)
            require_digest(before, before_sha, name, "Git before-image")
            target = workspace / name
            backup = workspace / f"{name}.before"
            target.write_bytes(before)
            target.chmod(0o640)
            shutil.copy2(target, backup)
            samples[name] = (target, backup, capture(target))

        def swap(rollback=False):
            prepared = []
            for name, (target, backup, (before, metadata)) in samples.items():
                current = files[name] if rollback else before
                if capture(target) != (current, metadata):
                    raise ValueError(f"{name}: concurrent change")
                stage = workspace / f"{name}.staged"
                shutil.copy2(backup, stage)
                if not rollback:
                    stage.write_bytes(files[name])
                expected = before if rollback else files[name]
                if capture(stage) != (expected, metadata):
                    raise ValueError(f"{name}: staged bytes or metadata changed")
                prepared.append((stage, target, current, metadata))
            for stage, target, current, metadata in prepared:
                if capture(target) != (current, metadata):
                    raise ValueError(f"{target.name}: concurrent change before replacement")
                os.replace(stage, target)

        def expect_conflict(rollback):
            first, _, _ = samples["router"]
            second, _, _ = samples["collector-recovery"]
            original = capture(first)
            second.chmod(0o600)
            drift = capture(second)
            try:
                swap(rollback)
            except ValueError as error:
                if str(error) != "collector-recovery: concurrent change":
                    raise
            else:
                raise ValueError("drift did not block replacement")
            if capture(first) != original or capture(second) != drift:
                raise ValueError("drift check changed a fixture")
            second.chmod(0o640)

        expect_conflict(rollback=False)
        swap()
        for name, (target, _, (_, metadata)) in samples.items():
            if capture(target) != (files[name], metadata):
                raise ValueError(f"{name}: candidate verification failed")
        expect_conflict(rollback=True)
        swap(rollback=True)
        for name, (target, _, original) in samples.items():
            if capture(target) != original:
                raise ValueError(f"{name}: cold rollback did not restore the before-image")
    return {"state": "rehearsed", "targets": sorted(files), "cold_rollback": "verified",
            "drift_refused_before_write": ["apply", "rollback"], "installed": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--preview", action="store_true")
    modes.add_argument("--rehearse", action="store_true")
    args = parser.parse_args()
    try:
        files = candidates()
        result = preview(files) if args.preview else rehearse(files)
    except (OSError, ValueError, SyntaxError, subprocess.SubprocessError) as error:
        print(json.dumps({"state": "refused", "reason": str(error), "installed": False}))
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
