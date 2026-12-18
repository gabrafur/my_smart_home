"""Frame filter for the private tunnel. Pass unrelated messages through intact."""
import json
import os
import selectors
import socket
import struct
import sys
from pathlib import Path

TOOLS = json.loads(Path(__file__).with_name("descriptors.json").read_bytes())
NAMES = frozenset(t["name"] for t in TOOLS)


def invoke(params):
    raw = json.dumps(params, separators=(",", ":")).encode() + b"\n"
    if len(raw) > 8192:
        raise ValueError()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(8)
        client.connect("/run/raspberry-backlog.sock")
        if struct.unpack("3i", client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1] != 0:
            raise ValueError()
        client.sendall(raw)
        result = client.makefile("rb").readline(131073)
        if not result.endswith(b"\n") or len(result) > 131072:
            raise ValueError()
        return json.loads(result)


def frame(raw, response, pending, broker=invoke):
    try:
        q = json.loads(raw)
    except (ValueError, RecursionError):
        return False, raw
    if not isinstance(q, dict) or type(q.get("id")) not in (int, str):
        return False, raw
    key = q["id"]
    if response:
        if key not in pending:
            return False, raw
        pending.discard(key)
        data = q.get("result")
        if not isinstance(data, dict) or not isinstance(data.get("tools"), list) or data.get("nextCursor"):
            return False, raw
        if any(t.get("name") in NAMES for t in data["tools"]):
            return False, raw
        data["tools"].extend(TOOLS)
    elif q.get("method") == "tools/list":
        if len(pending) >= 64:
            raise ValueError()
        pending.add(key)
        return False, raw
    else:
        p = q.get("params")
        if (q.get("method") != "tools/call" or not isinstance(p, dict)
                or not isinstance(p.get("name"), str) or p["name"] not in NAMES):
            return False, raw
        reply = dict(jsonrpc="2.0", id=key)
        if (q.get("jsonrpc") != "2.0" or set(q) != {"jsonrpc","method","id","params"}
                or set(p) - {"name","arguments","_meta"} or not isinstance(p.get("arguments"), dict)
                or len(raw) > 16384):
            reply["error"] = dict(code=-32602, message="invalid_arguments")
        else:
            try:
                reply["result"] = broker(dict(name=p["name"], arguments=p["arguments"]))
            except (ValueError, OSError, RecursionError):
                reply["error"] = dict(code=-32603, message="unconfirmed_reconcile_same_id")
        q = reply
    return not response, json.dumps(q, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"


def run(connection, ready):
    pending = set()
    buffers = {True:bytearray(), False:bytearray()}
    while True:
        for key, _ in ready.select():
            response = key.fileobj is connection
            chunk = connection.recv(16384) if response else os.read(sys.stdin.fileno(),16384)
            if not chunk:
                if response:
                    return
                connection.shutdown(socket.SHUT_WR)
                ready.unregister(sys.stdin.buffer)
                continue
            buf = buffers[response]
            buf.extend(chunk)
            if len(buf) > 4194304:
                raise ValueError()
            while b"\n" in buf:
                end = buf.index(10)+1
                raw = bytes(buf[:end])
                del buf[:end]
                local, data = frame(raw, response, pending)
                if response or local:
                    sys.stdout.buffer.write(data)
                    sys.stdout.buffer.flush()
                else:
                    connection.sendall(data)
