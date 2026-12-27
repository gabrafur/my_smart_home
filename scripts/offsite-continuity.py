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
CONTAINERS = "containers"
CODEX = "codex-cli"
FOLLOWUPS = {CONTAINERS: CORE, CODEX: CONTAINERS}
IMAGES = ("portainer", "mosquitto", "matter_server", "zigbee2mqtt", "appdaemon", "nodered")
IMAGE_OUTCOMES = ("held", "current", "converged")
CORE_GATES = ("unsupported_icloud_core_version", "unsupported_pyicloud_version",
              "compatibility_unconfirmed", "compatibility_probe_timeout")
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
    if stage in FOLLOWUPS:
        marker = fields(claim / stage)
        seen = followup_receipt(line, stage)
        if (seen["request_id"] != identity or seen["finished_at"] is None
                or any(seen[key] != marker[key] for key in ("parent_request", "deadline_ms"))):
            raise ValueError("invalid bound terminal receipt")
        identity_key = "child_request"
    else:
        marker = fields(claim / ("core" if stage == CORE else "update"))
        identity_key = "core_request" if stage == CORE else "dietpi_request"
    if (marker[identity_key] != identity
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


def followup_receipt(line, stage):
    # Codex CLI's detail contains a second status field. Match only the fixed
    # worker envelope so that field cannot substitute for the operation state.
    match = re.fullmatch(
        rf"host-update stage={stage} status=(?P<status>running|success|failed|deferred) "
        rf"request_id=(?P<request_id>{ID.pattern}) started_at=(?P<started_at>[^ ]+)"
        r"(?: finished_at=(?P<finished_at>[^ ]+)(?: exit_code=[1-9][0-9]{0,2})?)?"
        rf"(?: parent_request=(?P<parent_request>{ID.pattern}) deadline_ms=(?P<deadline_ms>[0-9]{{13}}))?"
        r"(?: [A-Za-z0-9_.:=, -]*)?",
        line,
    )
    if not match or len(line) > 1024:
        raise ValueError("invalid follow-up receipt")
    receipt = match.groupdict()
    if (receipt["status"] == "running") != (receipt["finished_at"] is None):
        raise ValueError("invalid follow-up receipt state")
    if (receipt["parent_request"] is None and " parent_request=" in line
            or receipt["deadline_ms"] is None and " deadline_ms=" in line
            or line.count(" parent_request=") > 1 or line.count(" deadline_ms=") > 1):
        raise ValueError("ambiguous follow-up binding")
    return receipt


def read_followup_result(path, stage):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 1025:
        raise ValueError("follow-up receipt is not a bounded regular file")
    glued = path.read_text()
    if not glued.endswith("\n"):
        raise ValueError("incomplete follow-up receipt")
    return glued, followup_receipt(glued[:-1], stage)


def sealed_parent(daily, claim, stage):
    sealed = claim / (stage + "-result")
    published = daily / sealed.name
    proof = fields(sealed)
    fields(published)
    if (sealed.read_bytes() != published.read_bytes()
            or any((daily / (stage + "-" + name)).exists() for name in ("requested", "processing"))
            or any(daily.glob(stage + "-unresolved-*"))):
        raise ValueError("missing exact parent projection")
    return proof


def verified_core(daily, claim, intent, copy, deadline):
    dietpi, began, ended = core_parent(daily, claim, intent)
    core = sealed_parent(daily, claim, CORE)
    identity = core["request_id"]
    marker = fields(claim / "core")
    start, finish = instant(core["started_at"]), instant(core["finished_at"])
    success = (core.get("status") == "success" and core.get("stage_exit") == "0"
               and "exit_code" not in core and "reason" not in core
               and core.get("publication") in (None, "deferred")
               and core.get("image_homeassistant") in IMAGE_OUTCOMES)
    gate = (core.get("status") == "failed" and core.get("reason") in CORE_GATES
            and core.get("stage_exit") == core.get("exit_code")
            and re.fullmatch(r"[1-9][0-9]{0,2}", core.get("stage_exit", ""))
            and int(core["stage_exit"]) <= 255)
    if (not instant(copy["finished_at"]) <= request_time(dietpi) <= began <= ended
            or not ended <= request_time(identity) <= start <= finish
            or not start < min(ended + timedelta(minutes=10), deadline)
            or marker != dict(request_id=intent["request_id"], git_request=intent["git_request"],
                              dietpi_request=dietpi, core_request=identity)
            or not dict(stage=CORE, dietpi_request=dietpi, offsite_request=intent["request_id"],
                        git_request=intent["git_request"], mode="production", readiness="ok").items() <= core.items()
            or not (success or gate)):
        raise ValueError("Core parent not verified")
    return identity, finish


def verified_containers(daily, claim, intent, core, core_finished, cutoff):
    image = sealed_parent(daily, claim, CONTAINERS)
    marker = fields(claim / CONTAINERS)
    identity = image["request_id"]
    started, finished = instant(image["started_at"]), instant(image["finished_at"])
    reserved_until = datetime.fromtimestamp(int(marker["deadline_ms"]) / 1000, timezone.utc)
    if (marker != dict(request_id=intent["request_id"], git_request=intent["git_request"],
                       child_request=identity, parent_request=core, deadline_ms=image["deadline_ms"])
            or not dict(stage=CONTAINERS, status="success", stage_exit="0", mode="production",
                        readiness="ok", parent_request=core).items() <= image.items()
            or "exit_code" in image or "reason" in image
            or image.get("publication") not in (None, "deferred")
            or any(image.get("image_" + service) not in IMAGE_OUTCOMES for service in IMAGES)
            or not core_finished <= request_time(identity) <= started <= finished
            or not started < reserved_until <= min(core_finished + timedelta(minutes=10), cutoff)):
        raise ValueError("containers parent not verified")
    return identity, finished


def present(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    return True


def replay_followup(daily, claim, stage, request, parent, deadline, resuming, now):
    marker = claim / stage
    seal = claim / (stage + "-result")
    published = daily / seal.name
    reserved = present(marker)
    sealed = present(seal)
    previous, projection = None, None
    if present(published):
        try:
            previous, projection = read_followup_result(published, stage)
            if (projection["finished_at"] is not None
                    and not instant(projection["started_at"]) <= instant(projection["finished_at"]) <= now):
                return 77
        except (OSError, ValueError):
            return 77
    if not sealed:
        # A validated processing rename is not a runtime attempt. Absent a
        # claim, this worker cannot have started the effect. Existing receipts
        # for this child or parent keep the resumption ambiguous.
        if reserved or projection and (projection["status"] == "running"
                                       or projection["request_id"] == request
                                       or projection["parent_request"] == parent):
            return 77
        if projection and instant(projection["finished_at"]).date() >= request_time(request).astimezone(LOCAL).date():
            if resuming:
                return 77
            # A legacy containers result or a missing private bound seal can
            # claim this cycle. A CLI manual result before the parent's effect
            # cannot belong to the new bound handoff.
            if (stage != CODEX or projection["parent_request"] is not None
                    or instant(projection["finished_at"]) > request_time(parent)):
                return 79
        return None

    try:
        final, terminal = read_followup_result(seal, stage)
    except (OSError, ValueError):
        return 77
    bound = {"parent_request": parent, "deadline_ms": deadline}
    if terminal["finished_at"] is None or not instant(terminal["started_at"]) <= instant(terminal["finished_at"]) <= now:
        return 77
    if any(terminal[key] != value for key, value in bound.items()):
        return 79
    if reserved:
        recorded = fields(marker)
        if (recorded.get("child_request") != terminal["request_id"]
                or any(recorded.get(key) != value for key, value in bound.items())):
            return 77
    if previous == final:
        return 76
    if (reserved and resuming and terminal["request_id"] == request and projection
            and projection["status"] == "running"
            and all(projection[key] == terminal[key] for key in ("request_id", "started_at", *bound))):
        print(final.rstrip("\n"))
        return 80
    if (projection and projection["request_id"] != terminal["request_id"]
            and projection["finished_at"] is not None
            and instant(projection["started_at"]) >= instant(terminal["finished_at"])):
        return 79  # Preserve a later terminal. The requested bound operation remains sealed.
    return 77


def followup_window(root, daily, claim, stage, requested, parent, expires, now):
    intent = fields(claim / "intent")
    copy = fields(daily / "offsite-backup-result")
    start = requested.astimezone(LOCAL).replace(hour=1, minute=0, second=0, microsecond=0)
    cutoff = start + timedelta(hours=2)
    if (intent.get("status") != "success" or not dependencies_ready(root, now)
            or not start <= instant(copy["started_at"]) < start + timedelta(minutes=20)
            or copy.get("request_id") != intent["request_id"] or copy.get("git_request") != intent["git_request"]
            or copy.get("git_status") != "success"
            or fields(root / "homeassistant/.git-backup-trigger/result")["request_id"] != intent["git_request"]):
        raise ValueError("unbound follow-up cycle")
    core, core_finished = verified_core(daily, claim, intent, copy, cutoff)
    required, finished = (core, core_finished) if stage == CONTAINERS else verified_containers(
        daily, claim, intent, core, core_finished, cutoff)
    deadline = datetime.fromtimestamp(int(expires) / 1000, timezone.utc)
    if (required != parent or not finished <= requested <= now < deadline <= min(cutoff, finished + timedelta(minutes=10))
            or now - requested > timedelta(seconds=120)):
        raise ValueError("expired or unbound follow-up")
    return intent, deadline


def reserve_followup(root, now, expected, resuming, stage):
    daily = root / "homeassistant/.daily-update-trigger"
    queued = daily / (stage + "-processing")
    if queued.is_symlink() or not queued.is_file() or queued.stat().st_size > 128:
        raise ValueError("invalid bound queue entry")
    match = re.fullmatch(rf"({ID.pattern})\nparent_request=({ID.pattern}) deadline_ms=([0-9]{{13}})\n",
                         queued.read_bytes().decode("ascii"))
    if not match or match[1] != expected:
        return 77 if resuming else 78
    identity, parent, expires = match.groups()
    requested = request_time(identity)
    claim = cycle(root, requested)
    previous = replay_followup(daily, claim, stage, identity, parent, expires, resuming, now)
    if previous is not None:
        return previous
    if any(path.name.startswith(stage + "-unresolved-") for path in daily.iterdir()):
        return 77 if resuming else 78
    try:
        intent, deadline = followup_window(root, daily, claim, stage, requested, parent, expires, now)
    except (FileNotFoundError, ValueError, KeyError):
        return 78  # No earlier attempt and insufficient evidence for a new reservation.

    binding = f"parent_request={parent} deadline_ms={expires}"
    record(claim / stage, f"request_id={intent['request_id']} git_request={intent['git_request']} "
           f"child_request={identity} {binding}")
    effect_time = datetime.now(LOCAL)
    if not requested <= effect_time < deadline or effect_time - requested > timedelta(seconds=120):
        return 78
    lower = int(requested.timestamp()) * 1_000_000
    upper = min(int(expires) * 1000, lower + 120_000_001)
    print(f"admission_from={lower} admission_until={upper} {binding}")
    return 0


def main():
    now = datetime.now(LOCAL)
    if sys.argv[1:] == ["dependencies"]:
        return 0 if dependencies_ready(ROOT, now) else 75
    if len(sys.argv) == 5 and sys.argv[1] == "seal-result" and sys.argv[2] in ("dietpi", CORE, *FOLLOWUPS):
        seal_result(ROOT, *sys.argv[2:])
        return 0
    if len(sys.argv) == 4 and sys.argv[1] in ("reserve-update", "reserve-core") and sys.argv[3] in ("true", "false"):
        resuming = sys.argv[3] == "true"
        try:
            return reserve_update(ROOT, now, sys.argv[2], resuming, CORE if sys.argv[1] == "reserve-core" else "dietpi")
        except (FileNotFoundError, ValueError, KeyError):
            return 77 if resuming else 78  # A new request failed admission before execution.
    if len(sys.argv) == 4 and sys.argv[1] in ("reserve-containers", "reserve-codex-cli"):
        resuming = sys.argv[3] == "true"
        try:
            return reserve_followup(ROOT, now, sys.argv[2], resuming, sys.argv[1].removeprefix("reserve-"))
        except (FileNotFoundError, ValueError, KeyError):
            return 77 if resuming else 78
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
