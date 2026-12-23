"""Single request over a systemd accepted socket. No caller paths or credentials."""
import json
import hmac
import time
import os
import socket
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backlog as b


def gate(request, policy, uid):
    b.require(uid == policy["peer_uid"] and policy["enabled"] is True, "peer_refused")
    b.require(type(request) is dict and set(request) == {"name", "arguments"})
    name, args = request["name"], request["arguments"]
    b.require(type(args) is dict)
    values = args.copy()
    if name in ("backlog_update", "backlog_history"):
        b.require(policy.get("structured_updates") is True, "policy_refused")
    if name in b.WRITES:
        b.require(policy.get("confirmation") == "conversation_preview_v1", "policy_refused")
        proof = values.pop("confirmation", "")
        b.require(type(proof) is str and (not proof or b.re.fullmatch("[a-f0-9]{64}", proof)))
    b.validate(name, values)


def challenge(key, values, period):
    return hmac.digest(key, b.encode([period, values]), "sha256").hex()


def handle(service, request, key, now):
    if request["name"] not in b.WRITES:
        return service.dispatch("tools/call", request)
    values = request["arguments"].copy()
    proof = values.pop("confirmation", "")
    period = int(now) // 600
    binding = values
    if request["name"] == "backlog_update":
        b.require(hasattr(b, "PRIORITIES"), "update_contract_unavailable")
        # Invalidate previews issued before priority materialization changed the diff.
        binding = ["structured-priority-v2", request["name"], values,
                   b.digest(b.encode(service.reviewed))]
    if proof:
        b.require(any(hmac.compare_digest(proof, challenge(key, binding, i))
                      for i in (period, period-1)), "preview_expired_or_changed")
    result = service.call(request["name"], values, preview=not proof)
    if result.get("state") == "confirmation_required":
        result.update(confirmation=challenge(key, binding, period),
                      expires_at=(period+2)*600,
                      instruction="Show affected IDs, before, after and impacts. Wait for explicit owner approval in a NEW message. Do not call again before approval.")
    return dict(content=[dict(type="text",text=b.encode(result).decode())],
                structuredContent=result,isError="error" in result)


def execute(conn, request):
    policy = json.loads(Path("/etc/raspberry-backlog/policy.json").read_bytes())
    _, uid, _ = struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    gate(request, policy, uid)
    raw = Path("/etc/raspberry-backlog/summaries.json").read_bytes()
    b.require(b.digest(raw) == policy["summaries_hash"], "summary_pin_changed")
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
    root = os.open("/queue", flags)
    private = os.open("/var/lib/raspberry-backlog", flags)
    try:
        info = os.fstat(root)
        b.require([info.st_dev, info.st_ino] == policy["identity"], "binding_changed")
        service = b.Candidate(root, reviewed=json.loads(raw), private=private, target_mode=0o644)
        key = Path("/etc/raspberry-backlog/preview.key").read_bytes()
        b.require(len(key) == 32, "policy_refused")
        return handle(service, request, key, time.time())
    finally:
        os.close(private)
        os.close(root)


def main():
    with socket.socket(fileno=0) as conn:
        conn.settimeout(5)
        try:
            raw = conn.makefile("rb").readline(8193)
            b.require(len(raw) <= 8192 and raw.endswith(b"\n"))
            result = execute(conn, json.loads(raw))
        except Exception as exc:
            reason = str(exc) if isinstance(exc, b.Refused) else "unconfirmed_reconcile_same_id"
            result = {"isError": True, "content": [{"type": "text", "text": reason}],
                      "structuredContent": {"error": reason}}
        conn.sendall(b.encode(result) + b"\n")


if __name__ == "__main__":
    main()
