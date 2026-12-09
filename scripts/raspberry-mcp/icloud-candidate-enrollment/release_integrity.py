"""Derive the integrity changes for operator review from a fixed staging tree."""
import hashlib
import json
from pathlib import Path

PROGRAM = Path('/usr/local/lib/raspberry-mcp-deploy')
PREFIX = 'raspberry-mcp-deploy/'
CONTRACT = 'release/activation.json'
MANIFEST = 'installed-files.json'


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def canonical(row):
    return json.dumps(row, sort_keys=True, separators=(',', ':')).encode()


def proposal(program, before, after):
    """Describe required changes, retaining the approval boundary and old hashes."""
    manifest_bytes = (program / MANIFEST).read_bytes()
    contract_bytes = (program / CONTRACT).read_bytes()
    installed = json.loads(manifest_bytes)
    contract = json.loads(contract_bytes)
    if installed.get(CONTRACT) != digest(contract_bytes):
        raise ValueError('active_contract_integrity_changed')
    for name, expected in installed.items():
        if digest((program / name).read_bytes()) != expected:
            raise ValueError('installed_program_changed')
    # The installer owns these two documents. Package data cannot supply either.
    if any(PREFIX + name in after for name in (MANIFEST, CONTRACT)):
        raise ValueError('package_contains_control_document')
    module_updates = {}
    program_updates = {}
    existing_drift = []
    for name, new_hash in after.items():
        if name.startswith(PREFIX):
            relative = name[len(PREFIX):]
            if installed.get(relative) != before[name]:
                raise ValueError('package_baseline_differs_from_installed_manifest')
            module_updates[relative] = new_hash
        full = (Path('/var/lib/raspberry-mcp/root') if name.startswith('app/')
                else Path('/usr/local/lib')) / name
        program_updates[str(full)] = new_hash
    for name, expected in contract['program_hashes'].items():
        if digest(Path(name).read_bytes()) != expected:
            existing_drift.append(name)
    # A final activation contract also needs independently reviewed payload and
    # container bindings. A software-only delta is not an activation revision.
    return {'source':'software_integrity_proposal', 'requires_independent_seal':True,
            'active_contract_revision':digest(canonical(contract)),
            'installed_manifest_before_sha256':digest(manifest_bytes),
            'program_hash_updates':program_updates, 'installed_file_hash_updates':module_updates,
            'preexisting_program_hash_drift':sorted(existing_drift)}
