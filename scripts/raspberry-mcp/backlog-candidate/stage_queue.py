"""Offline owner-side copy only. No policy change, admission or deletion."""
from collections import Counter
import fcntl
import json
import os
from pathlib import Path
import stat
import sys

import backlog as b

DESTINATION = Path("/srv/smart-home/backlog")
CONFIG = Path("/etc/raspberry-backlog")
PRIVATE = Path("/var/lib/raspberry-backlog")


def stage(source, destination, private, policy, summaries, expected):
    # The caller must already have drained the socket and paused local editors.
    src, dst = os.fstat(source), os.fstat(destination)
    b.require(policy["identity"] == [src.st_dev, src.st_ino], "binding_changed")
    b.require(b.digest(summaries) == policy["summaries_hash"], "summary_pin_changed")
    b.require(not os.path.samestat(src, dst) and not os.path.samestat(dst, os.fstat(private)),
              "destination_alias")
    for fd in (source, destination):
        b.Candidate(fd, private=private, target_mode=0o644)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    b.require(stat.S_IMODE(os.fstat(destination).st_mode) == 0o700
              and not os.listdir(destination), "destination_not_empty_or_private")
    original = b.read_file(source, b.TARGET, mode=0o644)
    data = original[0]
    b.require(b.digest(data) == expected and data, "conflict")
    journal = b.read_file(private, b.LEDGER, b.JOURNAL_LIMIT)
    rows = json.loads(journal[0])
    b.require(isinstance(rows, list) and all(isinstance(r, dict) for r in rows))
    receipts = [r for r in rows if "operation_id" in r]
    writes = {r["operation_id"]: r for r in receipts}
    b.require(len(writes) == len(receipts), "invalid_journal")
    for oid, row in writes.items():
        b.require(b.re.fullmatch(b.ID, oid) and row["state"] == "committed", "pending_operation")
        b.require(b.digest(b.backup_bytes(private, oid + ".bak")) == row["before"], "backup_invalid")
    reviewed = json.loads(summaries)

    def inventory(raw):
        return [(i["item_id"], i["state"]) for i in b.entries(raw.decode(), writes, reviewed)]

    before = inventory(data)
    b.require(before, "empty_inventory")
    name = "migration-" + expected + ".bak"
    # A prior run may have stopped after the backup was made durable.
    # Reuse only an exact single-link owner copy. Never replace a collision.
    try:
        backup = b.read_file(private, name)
    except FileNotFoundError:
        b.publish(private, name, data)
        backup = b.read_file(private, name)
    b.require(backup[0] == data, "backup_invalid")
    b.require(b.read_file(source, b.TARGET, mode=0o644) == original, "conflict")
    b.publish(destination, b.TARGET, data, mode=0o644)
    copied = b.read_file(destination, b.TARGET, mode=0o644)[0]
    b.require(copied == data and inventory(copied) == before, "readback_failed")
    b.require(b.read_file(source, b.TARGET, mode=0o644) == original
              and b.read_file(private, b.LEDGER, b.JOURNAL_LIMIT) == journal, "conflict")
    b.require(b.read_file(private, name) == backup, "backup_changed")
    b.require(os.listdir(destination) == [b.TARGET], "destination_changed")
    return dict(before=expected, after=b.digest(copied), bytes=len(data),
                states=Counter(state for _, state in before), receipts=len(writes),
                identity=[dst.st_dev, dst.st_ino])


def main():
    b.require(len(sys.argv) == 2 and os.geteuid() != 0, "run_as_owner_with_revision")
    b.require(DESTINATION.resolve(strict=True) == DESTINATION, "unsafe_destination")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    # Hold both locks until process exit.
    result = stage(os.open(".", flags), os.open(DESTINATION, flags),
                   os.open(PRIVATE, flags), json.loads((CONFIG / "policy.json").read_bytes()),
                   (CONFIG / "summaries.json").read_bytes(), sys.argv[1])
    current = DESTINATION.stat(follow_symlinks=False)
    b.require([current.st_dev, current.st_ino] == result["identity"]
              and DESTINATION.resolve(strict=True) == DESTINATION, "destination_changed")
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except b.Refused as exc:
        sys.exit(str(exc))
    except Exception:
        sys.exit("staging_unconfirmed_inspect_private_snapshot")
