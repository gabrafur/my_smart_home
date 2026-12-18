"""Keep a deferred Git backup separate from the update-authorizing daily receipt."""
import fcntl
import os
from pathlib import Path
import re
import subprocess
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ZoneInfo("America/Sao_Paulo")
ID = re.compile(r"[0-9]{8}T[0-9]{6}Z-[0-9]+")
VERIFIED = dict(components="13", recorder_included="true", capture_verified="true", remote_verified="true", protected="true")


def fields(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 4096:
        raise ValueError("receipt unavailable")
    data = {}
    for part in path.read_text().split():
        if part == "host-update":
            continue
        key, sep, value = part.partition("=")
        if not sep or key in data and not (key == "stage" and data[key] == value):
            raise ValueError("ambiguous receipt")
        data[key] = value
    return data


def instant(value):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("invalid timestamp")
    return stamp.astimezone(LOCAL)


def verified(stage, receipt, start, end):
    return (dict(VERIFIED, stage="offsite-backup", stage_exit="0", readiness="ok",
                 mode="production", reason="completed").items() <= stage.items()
            and stage.get("mqtt_coordination") in ("not_installed", "verified")
            and "success_receipt_error" not in stage
            and dict(VERIFIED, status="success").items() <= receipt.items()
            and re.fullmatch("[0-9a-f]{64}", receipt["bundle_sha256"])
            # HA supplies microseconds with an offset. JS records milliseconds in UTC.
            and instant(stage["backup_timestamp"]).isoformat(timespec="milliseconds")
            == instant(receipt["backup_timestamp"]).isoformat(timespec="milliseconds")
            and start <= instant(receipt["bundle_capture_at"]) <= instant(receipt["finished_at"]) <= end)


def reservation(root, day):
    return root / ".local-state/offsite-backup-evidence" / ("git-deferred-" + day.isoformat())


def dependencies_ready(root, now):
    git = root / "homeassistant/.git-backup-trigger"
    daily = root / "homeassistant/.daily-update-trigger"
    if (reservation(root, now.date()).exists() or any((git / name).exists() for name in ("processing", "requested"))
            or any((daily / ("offsite-backup-" + name)).exists() for name in ("processing", "requested"))):
        return False
    result = fields(git / "result")
    stage = fields(daily / "offsite-backup-result")
    completed = instant(result["finished_at"])
    start, end = instant(stage["started_at"]), instant(stage["finished_at"])
    return (dict(status="success", exit_code="0", reason="none").items() <= result.items()
            and ID.fullmatch(result["request_id"]) and ID.fullmatch(stage["request_id"])
            and stage.get("status") == "success" and completed.date() == now.date()
            and completed <= start <= end <= now
            and verified(stage, fields(daily / "offsite-backup-last-success"), start, end))


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def record(path, text):
    with path.open("x") as output:
        output.write(text + "\n")
        output.flush()
        os.fsync(output.fileno())
    sync_dir(path.parent)


def continue_once(root, request, now, run):
    # Only the installed Git worker calls this after a fresh explicit 75.
    if now.hour != 1 or now.minute >= 20 or not ID.fullmatch(request):
        return
    git = root / "homeassistant/.git-backup-trigger"
    daily = root / "homeassistant/.daily-update-trigger"
    claim = reservation(root, now.date())
    window = git / ("daily-window-" + now.date().isoformat())
    if claim.exists() or not window.is_file():
        return
    with (root / ".daily-maintenance.lock").open("a") as maintenance, \
            (root / ".offsite-backup-request-worker.lock").open("a") as worker:
        locks = (maintenance.fileno(), worker.fileno())
        for fd in locks:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        marker = fields(window)
        result = fields(git / "result")
        observed = instant(marker["observed_at"])
        if (marker["request_id"] != request or (git / "processing").read_text().strip() != request
                or observed.date() != now.date() or (observed.hour, observed.minute) != (1, 0)
                or not observed <= instant(result["finished_at"]) <= now
                or (now - instant(result["finished_at"])).total_seconds() > 90
                or not dict(request_id=request, status="deferred", reason="validation_busy",
                            exit_code="75").items() <= result.items()):
            return
        # Never overtake a queued, running, failed or uncertain normal attempt.
        if any((daily / ("offsite-backup-" + name)).exists() for name in ("requested", "processing", "request.lock")):
            return
        if any(daily.glob("offsite-backup-unresolved-*")):
            return
        prior = fields(daily / "offsite-backup-result")
        last = fields(daily / "offsite-backup-last-success")
        if (prior["status"] not in ("success", "failed") or
                any(instant(item["finished_at"]).date() >= now.date() for item in (prior, last))):
            return
        # O_EXCL equivalent for the entire local day. Never remove or retry an
        # intent, even if the child failed, was interrupted or lost its reply.
        claim.mkdir(mode=0o700)
        sync_dir(claim.parent)
        operation = f"continuity-{now.date()}-{request}"
        record(claim / "intent", f"git_request={request} operation={operation} at={now.isoformat()}")
        detail = claim / "detail"
        status = run([str(root / "scripts/run-daily-host-update.sh"), "offsite-backup"],
                     cwd=root, pass_fds=locks, stdout=subprocess.DEVNULL,
                     env=dict(os.environ, DAILY_OPERATION_ID=operation, DAILY_UPDATE_DETAIL_FILE=str(detail))).returncode
        end = datetime.now(LOCAL)
        ok = status == 0 and verified(fields(detail), fields(daily / "offsite-backup-last-success"), now, end)
        outcome = "verified" if ok else "unconfirmed"
        record(claim / "result", f"operation={operation} offsite={outcome} exit_code={status} at={end.isoformat()}")
        print(f"offsite-continuity: {outcome} git=deferred updates=blocked")


def main():
    now = datetime.now(LOCAL)
    if sys.argv[1:] == ["dependencies"]:
        return 0 if dependencies_ready(ROOT, now) else 75
    if len(sys.argv) == 3 and sys.argv[1] == "deferred":
        continue_once(ROOT, sys.argv[2], now, subprocess.run)
        return 0
    return 64


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError):
        print("offsite-continuity: evidence or lock unavailable; inspect existing receipts", file=sys.stderr)
        sys.exit(75)
