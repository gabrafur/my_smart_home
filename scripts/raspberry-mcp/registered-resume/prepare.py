"""Render the five reviewed sources in memory. Never modify an installed file."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
SOURCES = ROOT / 'scripts/raspberry-mcp/runtime-source'
BASE = '176d04a961942158cc499634e5ec333911beb7ae'
MODULES = ('task-control/task_control.py', 'task-control/task_list.py',
           'task-control/task_store.py', 'task-control/task_rpc.cjs', 'frontend/task-server.mjs')


def digest(body):
    return hashlib.sha256(body).hexdigest()


def render(name, live, candidate):
    if name == 'frontend/task-server.mjs':
        # The installed frontend also has a newer create descriptor.
        lines = live.splitlines(keepends=True)
        for prefix in (b'  send:', b'  list:'):
            indexes = [i for i, line in enumerate(lines) if line.startswith(prefix)]
            replacements = [line for line in candidate.splitlines(keepends=True) if line.startswith(prefix)]
            if len(indexes) != 1 or len(replacements) != 1:
                raise ValueError('descriptor_shape_changed')
            lines[indexes[0]] = replacements[0]
        return b''.join(lines)
    source = SOURCES / name
    before = subprocess.check_output(['git', 'show', BASE + ':' + str(source.relative_to(ROOT))], cwd=ROOT)
    with tempfile.TemporaryDirectory() as temp:
        paths = [Path(temp) / k for k in ('installed', 'base', 'candidate')]
        for path, body in zip(paths, (live, before, candidate)):
            path.write_bytes(body)
        return subprocess.check_output(['git', 'merge-file', '-p', *paths])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, help='new private staging directory outside the checkout')
    args = parser.parse_args()
    manifest = json.loads((SOURCES / 'SOURCE-MAP.json').read_bytes())['files']
    outputs = {}
    installed = []
    for name in MODULES:
        spec = manifest[name]
        live = Path(spec['source']).read_bytes()
        candidate = (SOURCES / name).read_bytes()
        if digest(candidate) != spec['export_sha256']:
            raise ValueError('export_changed: ' + name)
        already_installed = digest(live) == spec['prepared_native_sha256']
        if spec['source_sha256'] != spec['prepared_native_sha256']:
            installed.append(already_installed)
        if not already_installed and digest(live) != spec['source_sha256']:
            raise ValueError('baseline_changed: ' + name)
        result = live if already_installed else render(name, live, candidate)
        if digest(result) != spec['prepared_native_sha256']:
            raise ValueError('render_changed: ' + name)
        outputs[name] = result
    if any(installed) and not all(installed):
        raise ValueError('mixed_release_requires_operator_observation')
    if args.output:
        target = args.output.resolve()
        if target == ROOT or ROOT in target.parents:
            raise ValueError('private_stage_outside_checkout_required')
        target.mkdir(mode=0o700, exist_ok=False)
        for name, body in outputs.items():
            (target / Path(name).name).write_bytes(body)
    print(json.dumps({'rendered': {name: digest(body) for name, body in outputs.items()}, 'installed': all(installed)}))


if __name__ == '__main__':
    main()
