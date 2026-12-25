"""Offline development diagnostics. No credentials, network, admission or deployment."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile

from codex_batch import FLOW_PROFILES

ROOT = Path(__file__).resolve().parents[1]
VALIDATORS = ("validate-flows.mjs", "validate-flow-layout.mjs")
INPUTS = ("package.json", "package-lock.json", "tools/flow-layout-validator.mjs",
          *("tools/" + name for name in VALIDATORS))
# Advisory mirror of the documented pair test, never an authorization source.
PROFILES = tuple("/".join(p) for p in FLOW_PROFILES)


def raw(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_graph(file):
    if file.stat().st_size > 32 * 1024 * 1024:
        raise ValueError("graph_too_large")
    nodes = json.loads(file.read_bytes())
    if not isinstance(nodes, list) or not nodes or len(nodes) > 10000 or any(
            not isinstance(n, dict) or not isinstance(n.get("id"), str) or not n["id"]
            or not isinstance(n.get("type"), str) or not n["type"] or not isinstance(n.get("z", ""), str) for n in nodes):
        raise ValueError("invalid_graph")
    if len({n["id"] for n in nodes}) != len(nodes):
        raise ValueError("duplicate_id")
    return nodes


def delta(before, after):
    old = {n["id"]: n for n in before}
    if list(old) != [n["id"] for n in after[:len(old)]]:
        raise ValueError("removed_or_reordered_nodes")
    touched = {n["id"] for n in after if raw(old.get(n["id"])) != raw(n)}
    if not 0 < len(touched) <= 128:
        raise ValueError("empty_or_oversized_delta")
    return touched


def recovery(base, candidate, rollback):
    touched = delta(base, candidate)
    restored = delta(candidate, rollback)
    if restored - touched or len(rollback) != len(candidate):
        raise ValueError("rollback_outside_delta")
    # Mirror the versioned engine's reverse projection only, never its admission.
    native = base.copy()
    for n in candidate[len(base):]:
        if n.get("type") != "tab" and not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}", n.get("z") or ""):
            raise ValueError("configuration_node_quarantine_unavailable")
        field = "disabled" if n.get("type") == "tab" else "d"
        native.append({**n, field: True})
    differences = sum(raw(x) != raw(y) for x, y in zip(native, rollback))
    return native, dict(changed=len(touched), rollback_changes=len(restored),
                        quarantined_in_native=len(native)-len(base), native_rollback_match=not differences,
                        residual_nodes=differences, rollback_semantics="unverified")


def runtime():
    # PATH may point to a cwd-dependent launcher. Resolve it in the checkout.
    return subprocess.check_output(["node", "-p", "process.execPath"], cwd=ROOT,
                                   timeout=10, text=True).strip()


def validate(graph, sources, node, context, reuse):
    # Cache only these self-contained, offline validators. No imports from
    # node_modules. Never consulted by Make, protected review, hooks or CI.
    key = digest(raw([context, digest(graph), {k: digest(v) for k, v in sources.items()}]))
    if reuse:
        folder = Path.home() / ".cache" / "smart-home-flow-check"
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        if folder.is_symlink() or folder.stat().st_uid != os.getuid() or folder.stat().st_mode & 0o077:
            raise ValueError("unsafe_cache")
        marker = folder / key
        if marker.is_file() and not marker.is_symlink() and marker.read_bytes() == b"graph-layout-v1":
            return "reused"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "tools").mkdir()
        (root / "flows.json").write_bytes(graph)
        for name, content in sources.items():
            (root / name).write_bytes(content)
        failed = []
        for name in VALIDATORS:
            result = subprocess.run([node, "tools/" + name], cwd=root, env={"LANG": "C"},
                                    capture_output=True, timeout=45)
            if result.returncode:
                failed.append(name)
        if failed:
            return "failed:" + ",".join(failed)
    if reuse:
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as f:
            f.write(b"graph-layout-v1")
        os.replace(f.name, marker)
    return "checked"


def run(args):
    print(json.dumps(dict(documented_profile=args.profile in PROFILES, pair="unverified",
                          preferred=PROFILES[0], admission=False)), flush=True)
    if args.base is None:
        return 0 if args.profile in PROFILES else 2
    base = read_graph(args.base)
    snapshot = raw(base)
    if digest(snapshot) != args.sha256:
        raise ValueError("snapshot_mismatch")
    node = runtime()
    git = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD"], cwd=ROOT, timeout=10).decode().strip()
    gap = json.loads(subprocess.run([node, "scripts/flow-delivery-gap.mjs", "--snapshot-stdin", "--summary"],
                                   cwd=ROOT, input=snapshot, env={"LANG":"C", "PATH":os.environ["PATH"]}, capture_output=True, check=True, timeout=30).stdout)
    print(json.dumps(gap))
    sources = {name: (ROOT / "nodered" / name).read_bytes() for name in INPUTS}
    context = [git, gap["commit"], args.sha256, sys.version, sys.platform, os.uname().machine,
               digest(Path(__file__).read_bytes()), node, subprocess.check_output([node, "--version"], text=True).strip(),
               digest(Path(node).read_bytes()) if args.reuse else None]
    graphs = {"base": snapshot}
    mismatch = False
    if args.candidate:
        candidate = read_graph(args.candidate)
        rollback = read_graph(args.rollback)
        native, summary = recovery(base, candidate, rollback)
        print(json.dumps(summary))
        mismatch = not summary["native_rollback_match"]
        if mismatch:
            graphs["native"] = raw(native)
        graphs.update(candidate=raw(candidate), rollback=raw(rollback))
    results = {k: validate(v, sources, node, context, args.reuse) for k, v in graphs.items()}
    print(json.dumps(results))
    if mismatch or any(v.startswith("failed") for v in results.values()):
        return 1
    return 0 if args.profile in PROFILES else 2


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", help="model/effort read from the author session")
    parser.add_argument("--base", type=Path)
    parser.add_argument("--sha256", help="current MCP graph hash")
    parser.add_argument("--candidate", type=Path)
    parser.add_argument("--rollback", type=Path)
    parser.add_argument("--reuse", action="store_true")
    args = parser.parse_args()
    if bool(args.base) != bool(args.sha256) or bool(args.candidate) != bool(args.rollback) or (
            args.candidate and not args.base):
        parser.error("pair --base with --sha256 and provide both projections or neither")
    try:
        sys.exit(run(args))
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        # Never log source, node values, validator output or private paths.
        sys.exit(str(error) if type(error) is ValueError and str(error).isidentifier() else "precheck_failed")
