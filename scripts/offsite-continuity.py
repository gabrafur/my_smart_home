"""Keep a deferred Git backup separate from the update-authorizing daily receipt."""
import os
from pathlib import Path
import re
import sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ZoneInfo("America/Sao_Paulo")
ID = re.compile(r"[0-9]{8}T[0-9]{6}Z-[0-9]+")
# 13 before the Node-RED flows joined the bundle, 14 after. The coverage itself is
# checked at capture. Stage and receipt must report the same count.
COMPONENTS = ("13", "14")
VERIFIED = dict(recorder_included="true", capture_verified="true", remote_verified="true", protected="true")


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
            and stage.get("components") in COMPONENTS and receipt.get("components") == stage["components"]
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


def admit(root, now):
    # Called only by the locked stage worker. No dispatch, retry or Git mutation.
    daily = root / "homeassistant/.daily-update-trigger"
    git = root / "homeassistant/.git-backup-trigger"
    evidence = root / ".local-state/offsite-backup-evidence"
    # Only the host sees the atomic queue rename and the Git result inode.
    # A result published after the request cannot have caused the request.
    queued = daily / "offsite-backup-processing"
    receipt = git / "result"
    if queued.is_symlink() or not queued.is_file() or queued.stat().st_size > 128:
        raise ValueError("invalid queue entry")
    request = queued.read_text().strip()
    prior_stat = receipt.stat()
    if prior_stat.st_ctime_ns >= queued.stat().st_mtime_ns:
        raise ValueError("Git receipt replaced or order ambiguous")
    result = fields(receipt)
    identity = result["request_id"]
    if not ID.fullmatch(request) or not ID.fullmatch(identity):
        raise ValueError("invalid identity")
    completed = instant(result["finished_at"])
    requested = datetime.strptime(request.split("-", 1)[0], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    start = now.replace(hour=1, minute=0, second=0, microsecond=0)
    # Apply receipt freshness at enqueue time, then bound the cron wait
    # independently. A minute tick plus its 55 s lock wait can exceed 90 s.
    # The request bridge only coalesces while this processing claim exists.
    if (not start <= completed <= requested <= now < start + timedelta(minutes=20)
            or not 0 <= (requested - completed).total_seconds() <= 90
            or not 0 <= (now - requested).total_seconds() <= 120
            or reservation(root, now.date()).exists()
            or any(daily.glob("offsite-backup-unresolved-*"))
            or any((git / k).exists() for k in ("requested", "processing", "copy-requested", "copy-processing"))
            or (daily / "offsite-backup-requested").exists()):
        raise ValueError("conflicting or stale request")
    prior = fields(daily / "offsite-backup-result")
    last = fields(daily / "offsite-backup-last-success")
    closed = prior["status"] in ("success","failed")
    if prior["status"] == "deferred":
        began, ended = instant(prior["started_at"]), instant(prior["finished_at"])
        intent = fields(evidence / ("offsite-stage-" + began.date().isoformat()) / "intent")
        closed = (prior.get("stage") == "offsite-backup" and prior.get("exit_code") == "75"
                  and began <= ended and began.date() == ended.date()
                  and ID.fullmatch(prior["request_id"]) and ID.fullmatch(prior["git_request"])
                  and prior["request_id"] != request and prior["git_request"] != identity
                  and prior["git_status"] in ("success", "deferred")
                  and intent == dict(request_id=prior["request_id"], git_request=prior["git_request"],
                                     status=prior["git_status"]))
    if (not closed or
            any(instant(item["finished_at"]).date() >= now.date() for item in (prior,last))):
        raise ValueError("prior operation")
    normal = dict(status="success",reason="none",exit_code="0").items() <= result.items()
    if not normal and (not dict(status="deferred",reason="validation_busy",exit_code="75").items() <= result.items()
                       or (git / ("held-" + identity)).read_text().strip() != identity):
        raise ValueError("invalid Git evidence")
    current = receipt.stat()
    if (current.st_dev, current.st_ino, current.st_ctime_ns) != (
            prior_stat.st_dev, prior_stat.st_ino, prior_stat.st_ctime_ns):
        raise ValueError("Git receipt changed during admission")
    claim = evidence / ("offsite-stage-" + now.date().isoformat())
    claim.mkdir(mode=0o700)
    sync_dir(evidence)
    record(claim / "intent", f"git_request={identity} request_id={request} status={result['status']}")
    if not normal:
        reservation(root,now.date()).mkdir(mode=0o700)
        sync_dir(evidence)
    print(f"git_request={identity} git_status={result['status']}")


CORE = "home-assistant-core"
PACKAGES = ("dropbear", "dropbear_bin", "bluez", "libtomcrypt1", "docker_ce", "docker_ce_cli",
            "docker_ce_rootless_extras", "containerd_io", "docker_compose_plugin",
            "docker_buildx_plugin", "docker_model_plugin")


def request_time(identity):
    if not ID.fullmatch(identity):
        raise ValueError("invalid request ID")
    return datetime.strptime(identity.split("-", 1)[0], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)


def cycle(root, requested):
    day = requested.astimezone(LOCAL).date()
    return root / ".local-state/offsite-backup-evidence" / ("offsite-stage-" + day.isoformat())


def seal_result(root, stage, identity, line):
    claim = cycle(root, request_time(identity))
    marker = fields(claim / ("core" if stage == CORE else "update"))
    if (marker["core_request" if stage == CORE else "dietpi_request"] != identity
            or not re.fullmatch(r"[A-Za-z0-9_.:=, -]{1,1024}", line)
            or not any(line.startswith(f"host-update stage={stage} status={status} request_id={identity} ")
                       for status in ("success", "deferred", "failed"))):
        raise ValueError("invalid terminal receipt")
    record(claim / (stage + "-result"), line)


def core_parent(daily, claim, intent):
    update = fields(claim / "update")
    if update != dict(request_id=intent["request_id"], dietpi_request=update["dietpi_request"]):
        raise ValueError("unbound DietPi claim")
    parent = update["dietpi_request"]
    seal = claim / "dietpi-result"
    published = daily / "dietpi-result"
    result = fields(seal)
    fields(published)
    if (seal.stat().st_size > 701 or seal.read_bytes() != published.read_bytes()
            or not dict(stage="dietpi", status="success", request_id=parent, offsite_request=intent["request_id"],
                        git_request=intent["git_request"], stage_exit="0", readiness="ok",
                        mode="production").items() <= result.items()
            or "exit_code" in result or "reason" in result
            or result.get("failure_stage") not in ("complete", "none")
            or not re.fullmatch(r"[0-9]+|unknown", result["containers_restarted"])
            or any(result.get("pkg_" + name) not in ("held", "changed", "unchanged") for name in PACKAGES)
            or any((daily / ("dietpi-" + name)).exists() for name in ("requested", "processing"))
            or any(daily.glob("dietpi-unresolved-*"))):
        raise ValueError("missing verified DietPi receipt")
    return parent, instant(result["started_at"]), instant(result["finished_at"])


def reserve_update(root, now, expected, resuming, stage_name="dietpi"):
    # A stale cached acceptance must not start the same stage twice.
    daily = root / "homeassistant/.daily-update-trigger"
    core = stage_name == CORE
    queued = daily / (stage_name + "-processing")
    if queued.is_symlink() or not queued.is_file() or queued.stat().st_size > 128:
        raise ValueError("invalid update claim")
    entry = queued.read_bytes()
    request = entry.removesuffix(b"\n").decode("ascii")
    if request != expected or not ID.fullmatch(request) or entry != (request + "\n").encode("ascii"):
        raise ValueError("invalid update request")
    requested = request_time(request)
    day = requested.astimezone(LOCAL).date()
    claim = cycle(root, requested)
    marker = claim / ("core" if core else "update")
    result = daily / (stage_name + "-result")
    seal = claim / (stage_name + "-result")
    sealed = seal.exists() or seal.is_symlink()
    reserved = marker.exists() or marker.is_symlink()
    if reserved or sealed or result.exists() or result.is_symlink():
        # Either trace can survive alone. Only an exact terminal receipt is
        # reusable. Other evidence of this cycle precludes a second effect.
        try:
            original = fields(marker) if reserved else None
            previous = fields(result)
            previous_day = instant(previous.get("started_at") or previous["finished_at"]).date()
            terminal = (previous["stage"] == stage_name and previous_day == day
                        and ID.fullmatch(previous["request_id"])
                        and previous["status"] in ("success", "failed", "deferred"))
            legacy = not sealed and (original is None or set(original) == {"request_id"})
            if terminal and legacy and not {"git_request", "offsite_request", "dietpi_request"}.intersection(previous):
                if resuming and previous["request_id"] == request:
                    return 76  # Existing legacy terminal for this interrupted claim.
                if core or (reserved and original["request_id"] == fields(claim / "intent")["request_id"]):
                    return 79  # Legacy reservation excludes a new effect, no new binding.
                return 77
        except (OSError, ValueError, KeyError):
            return 77
        try:
            intent = fields(claim / "intent")
        except (FileNotFoundError, ValueError, KeyError):
            return 77 if reserved or previous_day >= day or resuming else 78
        try:
            same_copy = previous.get("offsite_request") == intent["request_id"]
            same_git = previous.get("git_request") == intent["git_request"]
            bound = dict(request_id=intent["request_id"], dietpi_request=previous["request_id"])
            if core:
                bound = dict(request_id=intent["request_id"], git_request=intent["git_request"],
                             dietpi_request=fields(claim / "update")["dietpi_request"],
                             core_request=previous["request_id"])
                if previous.get("dietpi_request") != bound["dietpi_request"] and (reserved or sealed or previous_day >= day):
                    return 77
            if sealed:
                final = fields(seal)
                if (resuming and original == bound and same_copy and same_git and previous["status"] == "running"
                        and previous["stage"] == stage_name and previous["request_id"] == request
                        and final["status"] in ("success", "failed", "deferred")
                        and {k:v for k,v in previous.items() if k != "status"}.items() <= final.items()):
                    # The private terminal survived an interrupted result rename.
                    print(seal.read_text().rstrip("\n"))
                    return 80
                if seal.read_bytes() != result.read_bytes():
                    return 77
            if (terminal and same_copy and same_git and intent["status"] == "success"
                    and ID.fullmatch(intent["request_id"]) and ID.fullmatch(intent["git_request"])
                    and (original is None or original == bound)
                    and instant(previous["started_at"]) <= instant(previous["finished_at"]) <= now):
                return 76
            if reserved or sealed or same_copy or same_git or previous_day >= day:
                return 77
        except (ValueError, KeyError):
            return 77
    if resuming:
        return 77
    # A retained request can still represent an effect. Refuse new work
    # until the earlier operation is reconciled.
    if next(daily.glob(stage_name + "-unresolved-*"), None) is not None:
        return 78
    intent = fields(claim / "intent")
    stage = fields(daily / "offsite-backup-result")
    # Only the consumer sees time spent waiting for the cron tick and lock.
    # Enforce the canvas expiry at the last durable reservation before effects.
    start = now.replace(hour=1, minute=0, second=0, microsecond=0)
    completed = instant(stage["finished_at"])
    deadline = min(start + timedelta(hours=1), completed + timedelta(minutes=10))
    if not start <= instant(stage["started_at"]) < start + timedelta(minutes=20):
        raise ValueError("outside backup admission window")
    binding = f"offsite_request={stage['request_id']} git_request={stage['git_request']}"
    claim_line = f"request_id={stage['request_id']} dietpi_request={request}"
    if core:
        parent, began, ended = core_parent(daily, claim, intent)
        if not completed <= request_time(parent) <= began < deadline or ended < began:
            raise ValueError("invalid DietPi chronology")
        completed = ended
        deadline = min(start + timedelta(hours=2), completed + timedelta(minutes=10))
        binding = f"dietpi_request={parent} " + binding
        claim_line = (f"request_id={stage['request_id']} git_request={stage['git_request']} "
                      f"dietpi_request={parent} core_request={request}")
    if (not completed <= requested <= now < deadline
            or now - requested > timedelta(seconds=120)):
        raise ValueError("expired update admission")
    git = fields(root / "homeassistant/.git-backup-trigger/result")
    if (not dependencies_ready(root, now) or intent["status"] != "success"
            or stage["git_status"] != "success" or stage["request_id"] != intent["request_id"]
            or stage["git_request"] != intent["git_request"] or git["request_id"] != stage["git_request"]):
        raise ValueError("unbound receipt")
    record(marker, claim_line)
    effect_time = datetime.now(LOCAL)
    if not requested <= effect_time < deadline or effect_time - requested > timedelta(seconds=120):
        return 78
    # Private worker envelope, in epoch microseconds. The cycle deadline is
    # exclusive, the queue age of exactly 120 seconds is still admissible.
    lower = int(requested.timestamp()) * 1_000_000
    upper = min(round(deadline.timestamp() * 1_000_000), lower + 120_000_001)
    print(f"admission_from={lower} admission_until={upper} {binding}")
    return 0


def main():
    now = datetime.now(LOCAL)
    if sys.argv[1:] == ["dependencies"]:
        return 0 if dependencies_ready(ROOT, now) else 75
    if len(sys.argv) == 5 and sys.argv[1] == "seal-result" and sys.argv[2] in ("dietpi", CORE):
        seal_result(ROOT, *sys.argv[2:])
        return 0
    if len(sys.argv) == 4 and sys.argv[1] in ("reserve-update", "reserve-core") and sys.argv[3] in ("true", "false"):
        resuming = sys.argv[3] == "true"
        try:
            return reserve_update(ROOT, now, sys.argv[2], resuming, CORE if sys.argv[1] == "reserve-core" else "dietpi")
        except (FileNotFoundError, ValueError, KeyError):
            return 77 if resuming else 78  # A new request failed admission before execution.
    if sys.argv[1:] == ["admit"]:
        admit(ROOT, now)
        return 0
    return 64


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError):
        print("offsite-continuity: evidence or lock unavailable; inspect existing receipts", file=sys.stderr)
        sys.exit(75)
