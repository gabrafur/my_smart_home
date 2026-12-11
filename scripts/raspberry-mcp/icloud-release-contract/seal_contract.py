#!/usr/bin/env python3
"""Seal the iCloud deployment contract for the published release.

Verbs: plan, apply <plan_sha256>, verify, rollback, status. Root only.

The contract pins the current Home Assistant container and image, the
published candidate (identical to the live tree, so files stay unchanged), a
containment payload that suspends only iCloud, and a succession link to the
activation nonce issuer that owns the current proof. The daemon patch lets the
coordinator verify that link by the proof and the nonce, and keep predecessors
retired by intact journal links. No service effect is requested here: the
deployment itself still needs the owner's MCP call.
"""
import fcntl, hashlib, json, os, pathlib, shutil, stat, subprocess, sys, tempfile, time

P = pathlib.Path
HERE = P(__file__).resolve().parent
FILES = ('LICENSE.upstream', '__init__.py', 'calendar.py', 'config_flow.py', 'device_owner.py',
         'device_tracker.py', 'icons.json', 'manifest.json', 'manual_auth.py', 'media_source.py',
         'sensor.py', 'services.yaml', 'setup_retry.py', 'strings.json', 'todo.py',
         'translations/en.json', 'translations/pt-BR.json', 'translations/pt.json', 'upstream.json',
         'auth_gate.py', 'native_bridge.py', 'loaded_proof.py', 'manual_flow.py', 'release_identity.py')
CONTAINMENT_OVERRIDES = ('__init__.py', 'config_flow.py')

OPERATION = '5446c14aeacd2fc4fd21f4a260f8f828'
PREDECESSOR = '1a6738be7a5841188646e6cabc0f19a3'
PRIOR = {'release_revision': '605613167ce284a1b66ab94ed7e55d38a7023305686966825a50b6d4cbfafb47',
         'loaded_code_sha256': '9dcc7c9e1d6c197c785b2595d61bf2a62b61c53ef67f97426d53b7d2d6b24460',
         'proof_schema_version': 2}
CANDIDATE = {'release_revision': 'f5f9a5a96afe5662ab06892c50b6386abf652c2ee370579d1cffa8efa62bbee9',
             'loaded_code_sha256': '9dcc7c9e1d6c197c785b2595d61bf2a62b61c53ef67f97426d53b7d2d6b24460',
             'proof_schema_version': 2}
CONTAINMENT = {'release_revision': '72a5f602859093561210a760b50d23ac5fc8763e44ac24e6665613ce185f9484',
               'loaded_code_sha256': 'cdec7ac61220c4afd5a2267b3553164b85561b26cac82766c1b4eb793f3a8775',
               'proof_schema_version': 2}
CONTAINER = 'c90485ebc3962ada0f9fb80b55dd1e29b01844607ac908b15db9a19fcce61ff3'
IMAGE = 'sha256:c9919da0a62f34530d1c640e15c4ec145e86360e22c30d6c55fb59304824f6b6'
OLD_REVISION = '77a240c160ceae2f107b26a24a7f5db89c2eec05105d6ac6f99bfc10ac8223e5'
DAEMON_BEFORE = {'coordinator.py': '118ea1030e0224423b9a3c0847a95b493481489bd4ddb25fc19e4b7f36b27564',
                 'fixed_runtime.py': 'f27b2472767dc8afbf3c0210d98fb7f854ef14c83f9ec70d8c85f20e308eceb6'}
DAEMON_AFTER = {'coordinator.py': '948e8d20b11810ed4561d7e5cabe52a3598d9bd6630373f55974064dbeb44d82',
                'fixed_runtime.py': '2932076dfbc49dde7c3e52893857afa39dde06c7ede1dbfee30b0de1b007e3b6'}
# Retired under the October contract by its verified successor e50f8cfa.
RETIRED = frozenset(('62e82797768c4e66a599430e7530cffe',))
PROGRAM_PATHS = ('/etc/systemd/system/raspberry-mcp-deploy.service', '/etc/systemd/system/raspberry-mcp-deploy.socket',
                 '/usr/local/lib/raspberry-mcp/durable-broker.py', '/usr/local/lib/raspberry-mcp/durable_jobs.py',
                 '/usr/local/lib/raspberry-mcp/mcp_deploy_client.py', '/var/lib/raspberry-mcp/root/app/durable-server.mjs')
BASELINE_PATHS = ('/usr/local/lib/raspberry-mcp/durable-broker.py', '/usr/local/lib/raspberry-mcp/durable_jobs.py',
                  '/var/lib/raspberry-mcp/root/app/durable-server.mjs')


class Host:
    """Fixed production paths; tests replace them with a private tree."""
    def __init__(self, root='/'):
        r = P(root)
        self.program = r / 'usr/local/lib/raspberry-mcp-deploy'
        self.deploy_state = r / 'var/lib/raspberry-mcp-deploy'
        self.target = r / 'mnt/data/docker/homeassistant/custom_components/icloud'
        self.ha = r / 'mnt/data/docker/homeassistant'
        self.lock = r / 'mnt/data/docker/.daily-maintenance.lock'
        self.state = r / 'var/lib/raspberry-icloud-release-contract'
        self.root = r


def sha(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def identity(payload):
    return sha(canonical({n: sha(payload[n]) for n in FILES if n != 'release_identity.py'}))


def identity_source(revision):
    return ('"""Immutable identity of reviewed source payload, excluding this identity file."""\n'
            'BUILD_REVISION = %r\n' % revision).encode()


def regular(path, limit=1048576):
    info = os.lstat(path)
    need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= limit, 'unsafe_file:' + path.name)
    for parent in path.parents:
        need(not parent.is_symlink(), 'symlink_rejected')
    return path.read_bytes()


class Runtime:
    """Effects outside the file rows. Tests use a synthetic runtime."""
    def inspect(self, h):
        out = subprocess.run(['/usr/bin/docker', 'inspect', '--format',
            '{"id":{{json .Id}},"image":{{json .Image}},"running":{{json .State.Running}},'
            '"mount":{{range .Mounts}}{{if eq .Destination "/config"}}{{json .Source}}{{end}}{{end}}}', CONTAINER],
            capture_output=True, text=True, timeout=10, check=True).stdout
        return json.loads(out)

    def service(self, verb):
        subprocess.run(['/usr/bin/systemctl', verb, 'raspberry-mcp-deploy.service'],
                       capture_output=True, timeout=30, check=True)

    def patched(self, h):
        with tempfile.TemporaryDirectory() as work:
            for name in DAEMON_BEFORE:
                shutil.copyfile(h.program / name, P(work) / name)
            subprocess.run(['/usr/bin/git', 'apply', '-p1', str(HERE / 'daemon.patch')], cwd=work,
                           capture_output=True, timeout=30, check=True)
            return {name: (P(work) / name).read_bytes() for name in DAEMON_BEFORE}

    def loaded(self, h, revision):
        """Load the sealed release with the installed daemon code, as its service does."""
        code = ('import json,sys;sys.path.insert(0,%r);import fixed_runtime as f\n'
                'c,_,_=f.load_release();r=f.digest(f.canonical(c));b=f.DockerBoundary(c)\n'
                'print(json.dumps({"revision":r,"enabled":f.effects_enabled(r),"state":b.inspect()["state"],'
                '"output":b.output_available(),"prior":b.prior_proof_matches()}))') % str(h.program)
        out = subprocess.run(['/usr/bin/python3', '-I', '-B', '-c', code], cwd=str(h.program),
                             capture_output=True, text=True, timeout=30, check=True).stdout
        row = json.loads(out)
        return row['revision'] == revision and row['enabled'] is True and row['state'] == 'running' \
            and row['output'] is True and row['prior'] is True


def journal_pending(h):
    import sqlite3
    path = h.deploy_state / 'journal.sqlite3'
    db = sqlite3.connect('file:%s?mode=ro' % path, uri=True, timeout=2)
    try:
        rows = db.execute("SELECT id FROM operations WHERE phase NOT IN ('verified','contained','rejected')").fetchall()
        links = db.execute('SELECT predecessor,successor FROM corrections').fetchall()
        finished = {r[0] for r in db.execute("SELECT id FROM operations WHERE phase IN ('verified','contained')")}
    finally:
        db.close()
    retired = {p for p, s in links if p in RETIRED and s in finished}
    return sorted(r[0] for r in rows if r[0] not in retired)


def prior_proof(h):
    proof = json.loads(regular(h.ha / '.mcp-icloud-proof.json', 8192))
    nonce = json.loads(regular(h.ha / '.mcp-icloud-activation.json', 1024))
    return (proof.get('operation_id') == PREDECESSOR and proof.get('schema_version') == 2
            and all(proof.get(k) == PRIOR[k] for k in ('release_revision', 'loaded_code_sha256'))
            and nonce == {'schema_version': 1, 'operation_id': PREDECESSOR, 'release_revision': PRIOR['release_revision']})


def derive(h, runtime):
    candidate = {n: regular(h.target / n) for n in FILES}
    need(identity(candidate) == CANDIDATE['release_revision'], 'candidate_source_changed')
    need(candidate['release_identity.py'] == identity_source(CANDIDATE['release_revision']), 'release_identity_not_published')
    containment = dict(candidate)
    for name in CONTAINMENT_OVERRIDES:
        containment[name] = regular(HERE / 'containment' / name)
    containment['release_identity.py'] = identity_source(CONTAINMENT['release_revision'])
    need(identity(containment) == CONTAINMENT['release_revision'], 'containment_payload_changed')
    for name, expected in DAEMON_BEFORE.items():
        current = sha(regular(h.program / name))
        need(current in (expected, DAEMON_AFTER[name]), 'daemon_source_changed:' + name)
        need(current == expected, 'daemon_already_patched:' + name)
    daemon = runtime.patched(h)
    need({n: sha(b) for n, b in daemon.items()} == DAEMON_AFTER, 'daemon_patch_result_changed')
    installed_raw = regular(h.program / 'installed-files.json')
    installed = json.loads(installed_raw)
    need(installed.get('release/activation.json') == OLD_REVISION, 'active_contract_changed')
    for name, expected in installed.items():
        need(sha(regular(h.program / name)) == expected, 'installed_program_changed:' + name)
    need(prior_proof(h), 'prior_proof_or_nonce_changed')
    info = runtime.inspect(h)
    need(info == {'id': CONTAINER, 'image': IMAGE, 'running': True, 'mount': str(h.ha)}, 'container_identity_changed')
    need(journal_pending(h) == [], 'unresolved_deploy_operation')
    contract = {
        'host': 'raspberry', 'environment': 'approved_activation',
        'baseline': {n: sha(candidate[n]) for n in FILES},
        'candidate': {'files': {n: sha(candidate[n]) for n in FILES}, 'proof': dict(CANDIDATE)},
        'containment': {'files': {n: sha(containment[n]) for n in FILES}, 'proof': dict(CONTAINMENT)},
        'container_id': CONTAINER, 'image': IMAGE,
        'correction': {'operation_id': OPERATION, 'predecessor_operation_id': PREDECESSOR,
                       'predecessor_source': 'external_activation_nonce', 'prior_proof': dict(PRIOR)},
        'installer_sha256': sha(regular(P(__file__).resolve())),
        'program_hashes': {**{str(h.program / n): DAEMON_AFTER[n] for n in DAEMON_AFTER},
                           **{p: sha(regular(h.root / p.lstrip('/'))) for p in PROGRAM_PATHS}},
        'installation_baselines': {p: sha(regular(h.root / p.lstrip('/'))) for p in BASELINE_PATHS},
    }
    contract_raw = canonical(contract)
    revision = sha(contract_raw)
    after = dict(installed)
    after.update({n: DAEMON_AFTER[n] for n in DAEMON_AFTER})
    after['release/activation.json'] = revision
    for n in FILES:
        after['release/candidate/' + n] = sha(candidate[n])
        after['release/containment/' + n] = sha(containment[n])
    approval = canonical({'schema_version': 1, 'approved_revision': revision})
    rows = [(h.program / 'release/candidate' / n, candidate[n]) for n in FILES]
    rows += [(h.program / 'release/containment' / n, containment[n]) for n in FILES]
    rows += [(h.program / n, daemon[n]) for n in DAEMON_BEFORE]
    rows += [(h.program / 'release/activation.json', contract_raw),
             (h.program / 'installed-files.json', canonical(after)),
             (h.deploy_state / 'approved.json', approval),
             (h.program / 'activation-enabled.json', approval)]
    before = {str(p): sha(regular(p)) for p, _ in rows}
    plan = {'schema_version': 1, 'revision': revision, 'operation_id': OPERATION,
            'rows': [{'path': str(p), 'before': before[str(p)], 'after': sha(b)} for p, b in rows]}
    return plan, rows


def write(path, data):
    info = os.lstat(path)
    fd, tmp = tempfile.mkstemp(prefix='.' + path.name + '.', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as out:
            os.fchmod(out.fileno(), stat.S_IMODE(info.st_mode))
            if os.geteuid() == 0:
                os.fchown(out.fileno(), info.st_uid, info.st_gid)
            out.write(data); out.flush(); os.fsync(out.fileno())
        os.replace(tmp, path)
        folder = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(folder)
        finally:
            os.close(folder)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def save(h, name, value):
    path = h.state / name
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as out:
        out.write(value if isinstance(value, bytes) else json.dumps(value, sort_keys=True).encode())
        out.flush(); os.fsync(out.fileno())


def restore(h, written):
    for row in reversed(written):
        write(P(row['path']), (h.state / 'before' / row['key']).read_bytes())


def apply(h, runtime, approved):
    h.state.mkdir(mode=0o700, exist_ok=True)
    need(not (h.state / 'receipt.json').exists(), 'existing_receipt_observe_only')
    fd = os.open(h.lock, os.O_RDWR | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        plan, rows = derive(h, runtime)
        need(sha(canonical(plan)) == approved, 'plan_changed_since_approval')
        (h.state / 'before').mkdir(mode=0o700, exist_ok=True)
        for index, row in enumerate(plan['rows']):
            row['key'] = '%02d-%s' % (index, P(row['path']).name)
            save(h, 'before/' + row['key'], regular(P(row['path'])))
        receipt = {'state': 'intent', 'plan_sha256': approved, 'revision': plan['revision'],
                   'operation_id': OPERATION, 'rows': plan['rows'], 'at': time.time()}
        save(h, 'receipt.json', receipt)
        runtime.service('stop')
        written = []
        try:
            for row, (path, data) in zip(plan['rows'], rows):
                need(sha(regular(path)) == row['before'], 'concurrent_change:' + path.name)
                write(path, data); written.append(row)
                need(sha(regular(path)) == row['after'], 'write_unconfirmed:' + path.name)
            runtime.service('start')
            need(runtime.loaded(h, plan['revision']), 'sealed_release_not_loadable')
            receipt['state'] = 'applied'
        except Exception as error:
            restore(h, written)
            runtime.service('restart')
            receipt.update(state='restored_after_failure', reason=str(error)[:80])
        save(h, 'receipt.json', receipt)
        return {k: receipt[k] for k in ('state', 'revision', 'operation_id', 'plan_sha256') if k in receipt} | (
            {'reason': receipt['reason']} if 'reason' in receipt else {})
    finally:
        os.close(fd)


def verify(h, runtime):
    receipt = json.loads((h.state / 'receipt.json').read_bytes())
    mismatch = [P(r['path']).name for r in receipt['rows'] if sha(regular(P(r['path']))) != r['after']]
    loaded = not mismatch and runtime.loaded(h, receipt['revision'])
    return {'state': 'verified' if loaded else 'not_verified', 'revision': receipt['revision'], 'mismatch': mismatch}


def rollback(h, runtime):
    receipt = json.loads((h.state / 'receipt.json').read_bytes())
    need(receipt['state'] == 'applied', 'nothing_applied')
    fd = os.open(h.lock, os.O_RDWR | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        need(all(sha(regular(P(r['path']))) == r['after'] for r in receipt['rows']), 'foreign_change_blocks_rollback')
        runtime.service('stop')
        restore(h, receipt['rows'])
        runtime.service('start')
        receipt['state'] = 'rolled_back'
        save(h, 'receipt.json', receipt)
        return {'state': 'rolled_back', 'revision': receipt['revision']}
    finally:
        os.close(fd)


def main(argv, h=None, runtime=None):
    h = h or Host(); runtime = runtime or Runtime()
    if argv == ['plan']:
        plan, _ = derive(h, runtime)
        h.state.mkdir(mode=0o700, exist_ok=True)
        save(h, 'plan.json', plan)
        return {'state': 'planned', 'plan_sha256': sha(canonical(plan)), 'revision': plan['revision'],
                'operation_id': OPERATION, 'targets': len(plan['rows']), 'writes': 0}
    if len(argv) == 2 and argv[0] == 'apply':
        return apply(h, runtime, argv[1])
    if argv == ['verify']:
        return verify(h, runtime)
    if argv == ['rollback']:
        return rollback(h, runtime)
    if argv == ['status']:
        receipt = json.loads((h.state / 'receipt.json').read_bytes())
        return {k: receipt.get(k) for k in ('state', 'revision', 'operation_id', 'plan_sha256', 'reason')}
    raise ValueError('verb_refused')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        need(os.geteuid() == 0, 'root_required')
        print(json.dumps(main(sys.argv[1:])))
    except Exception as error:
        print(json.dumps({'state': 'refused', 'reason': str(error)[:120]}))
        sys.exit(1)
