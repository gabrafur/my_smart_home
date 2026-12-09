"""Assemble a private staging directory for review. Never installs or enables it."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from release_integrity import PROGRAM, proposal
from icloud_candidate import CANDIDATE_REVISION, registration_status

HERE = Path(__file__).resolve().parent
LIB = Path('/usr/local/lib')
FRONTEND = Path('/var/lib/raspberry-mcp/root/app/durable-server.mjs')
SOURCES = ('raspberry-mcp/durable_jobs.py', 'raspberry-mcp/mcp_deploy_client.py',
           'raspberry-mcp-deploy/fixed_runtime.py', 'raspberry-mcp-deploy/deploy_daemon.py',
           'raspberry-mcp-deploy/privilege_contract.py', 'raspberry-mcp-deploy/proof_contract.py')
IMAGE = 'sha256:c9919da0a62f34530d1c640e15c4ec145e86360e22c30d6c55fb59304824f6b6'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare(folder, container_id):
    import re
    if os.geteuid() == 0 or not re.fullmatch('[a-f0-9]{64}', container_id):
        raise ValueError('unprivileged_staging_and_full_container_id_required')
    if folder.exists() or folder.is_symlink():
        raise FileExistsError('staging_destination_exists')
    if registration_status() is None:
        raise ValueError('review_artifacts_changed')
    with tempfile.TemporaryDirectory(dir=folder.parent) as work:
        stage = Path(work)/'review'
        stage.mkdir(mode=0o700)
        before = {}
        for name in (*SOURCES, 'app/durable-server.mjs'):
            original = FRONTEND if name.startswith('app/') else LIB/name
            dest = stage/name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(original, dest)
            before[name] = sha(dest)
        # The review is tied to the installed source versions, including unaffected lines.
        if before != json.loads((HERE/'source-hashes.json').read_text()):
            raise ValueError('installed_sources_changed')
        for patch in ('broker.patch', 'frontend.patch'):
            subprocess.run(['git','apply',str(HERE/patch)], cwd=stage, check=True)
            subprocess.run(['git','apply','--reverse','--check',str(HERE/patch)], cwd=stage, check=True)
        (stage/'raspberry-mcp-deploy/release').mkdir()
        for name, target in (
                ('icloud_candidate.py','raspberry-mcp/icloud_candidate.py'),
                ('review_preview.py','raspberry-mcp-deploy/review_preview.py'),
                ('review-baseline.json','raspberry-mcp-deploy/release/review-baseline.json')):
            shutil.copyfile(HERE/name, stage/target)
        pins = {'revision':CANDIDATE_REVISION, 'image':IMAGE, 'container_id':container_id}
        (stage/'raspberry-mcp-deploy/release/waiting-review.json').write_text(json.dumps(pins)+'\n')
        after = {str(p.relative_to(stage)):sha(p) for p in sorted(stage.rglob('*')) if p.is_file()}
        for name in after.keys() - before.keys():
            if os.path.lexists(LIB/name):
                raise ValueError('new_package_target_already_exists')
            before[name] = None
        (stage/'integrity-review.json').write_text(json.dumps(proposal(PROGRAM, before, after), indent=2)+'\n')
        (stage/'review.json').write_text(json.dumps({'scope':'preview_only','before':before,
            'after':after,'activation_enabled':False},indent=2)+'\n')
        stage.rename(folder)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('usage: prepare_review.py NEW_PRIVATE_DIRECTORY REVIEWED_CONTAINER_ID')
    prepare(Path(sys.argv[1]),sys.argv[2])
