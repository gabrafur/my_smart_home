#!/usr/bin/env python3
"""Report Git, offsite copy and tested restoration as three separate results.

Read-only producer for the Sistema dashboard (Saúde view). Each result carries the
last attempt, the last confirmation and the age of the data, and the producer
(not the dashboard) classifies freshness. Only fixed fields leave this script:
never paths, request ids, remote names or private manifests.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

CONFIG = Path(__file__).resolve().parents[1]
SOURCES = {
    "git": CONFIG / ".git-backup-trigger" / "result",
    "offsite": CONFIG / ".daily-update-trigger" / "offsite-backup-result",
}
# Both producers run once a night; 26 h leaves room for one late cycle.
FRESH_SECONDS = 26 * 3600
# The isolated restore test runs inside the nightly off-site cycle once every 28 days
# (scripts/offsite-backup.mjs, RESTORE_TEST_INTERVAL_DAYS); four more nights cover failed cycles.
RESTORE_FRESH_SECONDS = (28 + 4) * 86400
STATUSES = {"success", "failed", "blocked", "skipped"}


def parse(text: str) -> dict[str, str]:
    fields: dict[str, str] = {}
    for token in text.split():
        key, sep, value = token.partition("=")
        if sep and key not in fields:
            fields[key] = value
    return fields


def timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.astimezone(timezone.utc) if parsed.tzinfo else None


def read_result(path: Path) -> dict[str, str]:
    with path.open(encoding="utf-8") as file:
        return parse(file.read(8192))


def bundle_digest(receipt: dict[str, str]) -> str | None:
    digest = receipt.get("bundle_sha256", "")
    return digest if len(digest) == 64 and all(c in "0123456789abcdef" for c in digest) else None


def last_offsite_copy(path: Path, now: datetime) -> tuple[datetime | None, datetime | None, str | None]:
    try:
        receipt = read_result(path.with_name("offsite-backup-last-success"))
    except (OSError, UnicodeError):
        return None, None, None
    copied = timestamp(receipt.get("backup_timestamp"))
    verified = timestamp(receipt.get("finished_at"))
    if (receipt.get("status") == "success" and copied and verified and copied <= verified <= now
            and all(receipt.get(key) == "true" for key in ("capture_verified", "remote_verified", "protected"))):
        captured = timestamp(receipt.get("bundle_capture_at"))
        digest = bundle_digest(receipt)
        linked = captured and captured <= copied and receipt.get("components") in {"13", "14"} and digest
        return verified, captured if linked else None, digest if linked else None
    return None, None, None


def result(kind: str, now: datetime) -> dict[str, object]:
    checked = now.isoformat()
    source = (SOURCES["offsite"].with_name("offsite-restore-test-last")
              if kind == "restore" else SOURCES[kind])
    last_copy, captured, latest_bundle = (
        last_offsite_copy(source, now) if kind in {"offsite", "restore"} else (None, None, None)
    )
    last_confirmed = last_copy if kind == "offsite" else None

    def unknown(reason: str) -> dict[str, object]:
        return {"state": "unknown", "reason": reason, "last_attempt_at": None,
                "last_confirmed_at": last_confirmed.isoformat() if last_confirmed else None,
                "age_seconds": None, "freshness": "unknown", "checked_at": checked}

    try:
        fields = read_result(source)
    except FileNotFoundError:
        return unknown("no_restore_evidence" if kind == "restore" else "result_unreadable")
    except (OSError, UnicodeError):
        return unknown("result_unreadable")
    status = fields.get("status", "")
    finished = timestamp(fields.get("finished_at"))
    # Exit 75 keeps the Git request pending. A retry is not a successful copy.
    deferred = (kind == "git" and status == "deferred" and fields.get("exit_code") == "75"
                and fields.get("reason") not in (None, "", "none"))
    if (status not in STATUSES and not deferred) or finished is None or finished > now:
        return unknown("result_invalid")
    # A separate recovery copy has its own receipt. Only a capture begun
    # after the terminal stage is a newer attempt. A late confirmation of
    # the same run must never mask a failure. This view cannot release updates.
    separate = bool(last_confirmed and captured and captured > finished)
    if separate and last_confirmed:
        finished = last_confirmed
    age = int((now - finished).total_seconds())
    verified = (kind != "offsite" or fields.get("remote_verified") == "true")
    if kind == "restore":
        count = fields.get("components", "")
        verified = count.isascii() and count.isdecimal() and len(count) <= 4 and int(count) > 0
    confirmed = finished if separate or (status == "success" and verified) else None
    last_confirmed = max(at for at in (confirmed, last_confirmed) if at) if confirmed or last_confirmed else None
    reason = "verified_separate_copy" if separate else fields.get("reason", "none")
    state = "confirmed" if confirmed else status if status != "success" else "unconfirmed"
    if kind == "restore" and confirmed:
        tested_bundle = bundle_digest(fields)
        if not latest_bundle or not tested_bundle:
            state, reason = "unconfirmed", "restore_bundle_unidentified"
        elif latest_bundle != tested_bundle:
            state, reason = "unconfirmed", "latest_bundle_not_restore_tested"
    if kind == "restore" and status == "failed":
        reason = "isolated_restore_test_failed"
    if not reason.replace("_", "").isalnum():
        reason = "unclassified"
    return {
        "state": state,
        "reason": reason,
        "last_attempt_at": finished.isoformat(),
        "last_confirmed_at": last_confirmed.isoformat() if last_confirmed else None,
        "age_seconds": age,
        "freshness": "fresh" if age <= (RESTORE_FRESH_SECONDS if kind == "restore" else FRESH_SECONDS) else "stale",
        "checked_at": checked,
    }


def main(argv: list[str]) -> int:
    kind = argv[1] if len(argv) > 1 else ""
    if kind not in {"git", "offsite", "restore"}:
        print(json.dumps({"state": "unknown", "reason": "invalid_argument"}))
        return 0
    print(json.dumps(result(kind, datetime.now(timezone.utc)), separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
