"""Root operator: reviewed iCloud package plus a same-scope continuity anchor reseal.

The reviewed frontend (`durable-server.mjs`) is pinned by the task and repair
policies; the task policy is a non-leaf dependency of the standing continuity
anchor. This operator moves the whole pin chain in one transaction:

  package (11 files + startup inventory) -> task policy -> repair policy ->
  component policy -> guard unit -> anchor -> activation, owner policy,
  ingress, ingress receipt -> job and validate units.

The anchor keeps its scope (capability, component, principal, capacity,
delegation, review rules). Only `dependencies`, `policy_sha256` and
`native_task_binding.policy_scope_sha256` move. Besides the frontend chain the
reseal carries the reviewed task-control drift installed on 07/12 and 08/12
(eva-profile, eva-mcp-release, registered-resume catalog and history), pinned
below at both ends. Anything else that drifted refuses the plan.

Verbs:
  plan <request>               derive every row, write the private candidate,
                               print the plan digest for owner approval.
  apply <request> <plan_sha>   re-derive under the operations lock; refuse
                               unless identical to the approved plan; write with
                               CAS; daemon-reload; validate natively; restore
                               every own row on failure.
  verify | rollback | status   on the private receipt.
No service is restarted. The deploy activation contract is never written.
"""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install_review as ir  # noqa: E402

need, Refused, sha = ir.need, ir.Refused, ir.sha

TASK = '/usr/local/lib/raspberry-task-control/'
COMPONENT_LIB = '/usr/local/lib/raspberry-component-repair/'
CONTINUITY = '/var/lib/raspberry-component-repair/standing-continuity/'
FRONTEND = ir.DESTINATIONS['icloud_frontend']
TASK_POLICY = TASK + 'policy.json'
V2_POLICY = TASK + 'task-policy-v2.json'
REPAIR_POLICY = '/usr/local/lib/raspberry-repair-control/policy.json'
COMPONENT_POLICY = COMPONENT_LIB + 'policy.json'
GUARD = '/etc/systemd/system/raspberry-component-guard@.service'
JOB = '/etc/systemd/system/raspberry-component-job@.service'
VALIDATE = '/etc/systemd/system/raspberry-component-validate@.service'
ANCHOR = CONTINUITY + 'enrollment.json'
ACTIVATION = CONTINUITY + 'activation.json'
INGRESS_ACTIVATION = CONTINUITY + 'ingress-activation.json'
OWNER_POLICY = '/etc/raspberry-maintenance/owner-policy.json'
INGRESS = '/etc/raspberry-maintenance/component-standing-ingress.json'
OPERATIONS_LOCK = '/var/lib/raspberry-mcp-operations/lock'
STATE = Path('/var/lib/raspberry-anchor-reseal-icloud')

# Reviewed baseline: the anchor sealed on 30/11 by the same-scope precedent.
ANCHOR_BEFORE = 'df70c2fe2a95b706a0d207e586c41e05bb8a104679ffda5b9b4d6b810e24769a'
# Native task scope: anchor-era value and the value after the four reviewed
# installations (chain proven from their private before/after images).
V2_SCOPE_BEFORE = 'aab84a91f6c908f7f9fc7c4386401d5c06c940eb0b27771547b56c76050a7a06'
V2_SCOPE_REVIEWED = '76f37908d1c0ca3095fd93cf926b34bc57cab6b742c2a6d2fa4f840da9777d9a'
# Anchor dependency -> (anchor pin, reviewed live hash = SOURCE-MAP prepared_native_sha256).
REVIEWED_DRIFT = {
    TASK + 'task_control.py': ('de57e93c460747f54a7af398ff5b5aa739bdf79502dde0d6295603d60f0ba348',
                               '7c0b611cb0d2a2af8679bcf3850c22a8940ec55c250758742795b712213448f5'),
    TASK + 'task_list.py': ('09cc0d2c66b9ec899978c91d26f700820974f3eb73d558e1c0a76ff87e5744e8',
                            '9cc88f60cb64f249daa9b5fa5654c74ba06b5144122295c5a9ca4f3a0bb96b33'),
    TASK + 'task_rpc.cjs': ('5cd78bf797a71009de359b11b2a4d42084c4d9cff1ee56071983c533625f160d',
                            '1d54ec24d540ddaddc066d31e4daab09e6312bf9004dc6b33e6acf33b9f6968a'),
    TASK + 'task_store.py': ('ea32bf99adb2a516810327d9681815045c366f87d34972e0d9436fb277157174',
                             '96229690a0b91186556b1ce335f5d9fcf26f2b19870709a6954d3c887e791292'),
}
RESEALED_PINS = frozenset({(TASK_POLICY, 'icloud_frontend'), (REPAIR_POLICY, 'icloud_frontend')})
UNITS = (GUARD, JOB, VALIDATE)


def ser(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def native_scope(policy):
    return sha(ser({k: v for k, v in policy.items() if k != 'enabled'}))


def repin(raw, pairs):
    """Replace each old digest exactly once; bytes otherwise untouched."""
    for old, new in pairs:
        need(raw.count(old.encode()) == 1, 'expected_dependency_pin_changed')
        raw = raw.replace(old.encode(), new.encode())
    return raw


def same_except(before, after, section, keys):
    a, b = json.loads(before), json.loads(after)
    need({k: v for k, v in a.items() if k != section} == {k: v for k, v in b.items() if k != section},
         'policy_outside_review')
    moved = {k for k in set(a[section]) | set(b[section]) if a[section].get(k) != b[section].get(k)}
    need(moved == set(keys), 'policy_outside_review')


def production_loader():
    return runpy.run_path(COMPONENT_LIB + 'continuity_entry.py', run_name='anchor_reseal')


def derive(host, loader, request, now, activation=None):
    """Every row as {path: (before, after)}; read-only."""
    anchor = host.read(ANCHOR)
    need(anchor is not None and sha(anchor) == ANCHOR_BEFORE, 'anchor_not_reviewed_baseline')
    a = json.loads(anchor)
    need(a['enabled'] is True and not os.path.lexists(host.path(CONTINUITY + 'revoked.json')),
         'standing_revoked_or_disabled')
    need(not any(os.scandir(host.path(CONTINUITY + 'operations'))), 'existing_operation_requires_review')
    p, blobs, before, manifest_raw, manifest_after, _ = ir.prepare(host, request, now, RESEALED_PINS)
    fe = next(f for f in p['files'] if f['slot'] == 'icloud_frontend')
    old_fe, new_fe = fe['before_sha256'], fe['after_sha256']

    leaves = set(loader['CLIENT_LEAVES'])
    for path, pin in a['dependencies'].items():
        if path in leaves or path.startswith('/usr/bin/') or path == TASK_POLICY:
            continue
        live = sha(host.read(path) or b'')
        if path in REVIEWED_DRIFT:
            need((pin, live) == REVIEWED_DRIFT[path], 'reviewed_drift_changed')
        else:
            need(live == pin, 'unreviewed_anchor_drift')
    need(sha(host.read(TASK_POLICY)) == a['dependencies'][TASK_POLICY], 'task_policy_not_anchor_baseline')
    v2 = json.loads(host.read(V2_POLICY))
    need(a['native_task_binding']['policy_scope_sha256'] == V2_SCOPE_BEFORE
         and native_scope(v2) == V2_SCOPE_REVIEWED, 'native_task_scope_not_reviewed')

    component = host.read(COMPONENT_POLICY)
    cj = json.loads(component)
    prior = {**cj, 'dependencies': {k: (v if k in leaves else a['dependencies'].get(k, v))
                                    for k, v in cj['dependencies'].items()}}
    need(loader['policy_scope'](prior) == a['policy_sha256'], 'component_policy_outside_review')
    for path, (_, live) in REVIEWED_DRIFT.items():
        need(cj['dependencies'].get(path, live) == live, 'component_pin_differs_from_reviewed_drift')

    rows = {}
    for f in p['files']:
        rows[ir.DESTINATIONS[f['slot']]] = (before[f['slot']], blobs[f['slot']])
    rows[ir.MANIFEST] = (manifest_raw, manifest_after)

    tp = host.read(TASK_POLICY)
    tp2 = repin(tp, [(old_fe, new_fe)])
    same_except(tp, tp2, 'dependencies', {FRONTEND})
    rp = host.read(REPAIR_POLICY)
    rp2 = repin(rp, [(old_fe, new_fe), (sha(tp), sha(tp2))])
    same_except(rp, rp2, 'dependencies', {FRONTEND, TASK_POLICY})
    cp2 = repin(component, [(sha(tp), sha(tp2)), (sha(rp), sha(rp2))])
    same_except(component, cp2, 'dependencies', {TASK_POLICY, REPAIR_POLICY})
    gu = host.read(GUARD)
    rows.update({TASK_POLICY: (tp, tp2), REPAIR_POLICY: (rp, rp2), COMPONENT_POLICY: (component, cp2),
                 GUARD: (gu, repin(gu, [(sha(component), sha(cp2))]))})

    moved = {**{k: live for k, (_, live) in REVIEWED_DRIFT.items()}, TASK_POLICY: sha(tp2)}
    new = {**a, 'dependencies': {**a['dependencies'], **moved},
           'policy_sha256': loader['policy_scope'](json.loads(cp2)),
           'native_task_binding': {**a['native_task_binding'], 'policy_scope_sha256': native_scope(v2)}}
    need(ser(a) + b'\n' == anchor, 'anchor_serialization_changed')
    anchor2 = ser(new) + b'\n'
    rows[ANCHOR] = (anchor, anchor2)

    act = host.read(ACTIVATION)
    aj = json.loads(act)
    need(aj['enrollment_sha256'] == ANCHOR_BEFORE and aj['native_operator_authenticated'] is True,
         'old_activation_unconfirmed')
    review = sha(ser({'previous_scope': ANCHOR_BEFORE, 're_enrolled_scope': sha(anchor2),
                      'reviewed_dependencies': sorted(moved), 'package_manifest_sha256': p['manifest_sha256'],
                      'preserves_authority': True}))
    if activation is None:
        activation = ser({**aj, 'enrollment_sha256': sha(anchor2), 'activated_at': now,
                          'operation_id': uuid.uuid4().hex, 'reviewed_bundle_sha256': review}) + b'\n'
    cj2 = json.loads(activation)
    need(set(cj2) == set(aj) and cj2['enrollment_sha256'] == sha(anchor2)
         and cj2['reviewed_bundle_sha256'] == review and cj2['schema'] == aj['schema']
         and cj2['native_operator_authenticated'] is True, 'candidate_activation_outside_review')
    rows[ACTIVATION] = (act, activation)

    owner, ingress, active = host.read(OWNER_POLICY), host.read(INGRESS), host.read(INGRESS_ACTIVATION)
    oj, ij, xj = json.loads(owner), json.loads(ingress), json.loads(active)
    reference = oj['component_standing_provider']
    need(ij['reference'] == reference and reference['enrollment_sha256'] == ANCHOR_BEFORE,
         'gateway_reference_seen_different')
    old_ref = ser(reference)
    need(xj['reference_sha256'] == sha(old_ref), 'gateway_ingress_receipt_changed')
    desired = {**reference, 'enrollment_sha256': sha(anchor2)}
    owner2 = repin(owner, [(ANCHOR_BEFORE, sha(anchor2))])
    ingress2 = repin(ingress, [(ANCHOR_BEFORE, sha(anchor2))])
    active2 = repin(active, [(sha(old_ref), sha(ser(desired)))])
    need(json.loads(owner2) == {**oj, 'component_standing_provider': desired}, 'owner_policy_outside_review')
    need(json.loads(ingress2) == {**ij, 'reference': desired}, 'ingress_outside_review')
    need(json.loads(active2) == {**xj, 'reference_sha256': sha(ser(desired))}, 'ingress_receipt_outside_review')
    rows.update({OWNER_POLICY: (owner, owner2), INGRESS: (ingress, ingress2), INGRESS_ACTIVATION: (active, active2)})
    for unit in (JOB, VALIDATE):
        body = host.read(unit)
        rows[unit] = (body, repin(body, [(ANCHOR_BEFORE, sha(anchor2))]))
    return p, rows


def summary(p, rows):
    return {'package_id': p['package_id'], 'manifest_sha256': p['manifest_sha256'],
            'rows': [{'path': k, 'before': None if b is None else sha(b), 'after': sha(x)}
                     for k, (b, x) in rows.items()]}


def pins_hold(host, rows, leaves):
    """The pins this transaction moved must match the bytes now on disk.

    Client leaves take their pin from the component policy, as the loader does.
    """
    bad = []
    for policy in (TASK_POLICY, REPAIR_POLICY, COMPONENT_POLICY):
        deps = json.loads(host.read(policy))['dependencies']
        for path in rows:
            if path in deps and sha(host.read(path) or b'') != deps[path]:
                bad.append(policy + ':' + path)
    anchor = json.loads(host.read(ANCHOR))
    for path in rows:
        if path in anchor['dependencies'] and path not in leaves \
                and sha(host.read(path) or b'') != anchor['dependencies'][path]:
            bad.append('anchor:' + path)
    manifest = json.loads(host.read(ir.MANIFEST))
    for rel, expected in manifest.items():
        if sha(host.read(ir.DEPLOY + '/' + rel) or b'') != expected:
            bad.append('startup_inventory:' + rel)
    return bad


class Runtime:
    """Production side effects; tests replace them."""

    def __init__(self, host):
        self.host = host

    def operator(self):
        runpy.run_path(COMPONENT_LIB + 'operator_identity.py')['native_local_operator']()

    @contextlib.contextmanager
    def lock(self):
        fd = os.open(OPERATIONS_LOCK, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            need(os.fstat(fd).st_nlink == 1, 'operations_lock_identity_changed')
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Refused('operations_lock_busy')
            yield
        finally:
            os.close(fd)

    def reload(self):
        subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], check=True, timeout=30)

    def native_validate(self, anchor_body):
        loader = production_loader()
        loader['load'](sha(anchor_body))
        capacity, proposals = sys.modules['continuity_capacity'], sys.modules['continuity_proposals']
        capacity.RootCustody(sha(anchor_body), anchor_body, proposals.ROOT, proposals.STATE).require_activation()


class Operator:
    def __init__(self, host, loader, runtime):
        self.host, self.loader, self.runtime = host, loader, runtime

    def state(self, name, value=None, mode='json'):
        p = self.host.state / name
        if value is None:
            if not p.exists():
                return None
            return json.loads(p.read_bytes()) if mode == 'json' else p.read_bytes()
        tmp = p.with_name('.' + name + '.tmp')
        with open(tmp, 'wb') as h:
            h.write(ser(value) if mode == 'json' else value)
            h.flush()
            os.fsync(h.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, p)

    def plan(self, request, now):
        need(self.state('receipt.json') is None, 'existing_receipt_observe_only')
        self.runtime.operator()
        p, rows = derive(self.host, self.loader, request, now)
        self.state('candidate-activation.json', rows[ACTIVATION][1], mode='raw')
        record = summary(p, rows)
        digest = sha(ser(record))
        self.state('plan.json', dict(record, plan_sha256=digest, planned_at=now))
        return {'state': 'planned', 'plan_sha256': digest, 'anchor_after': sha(rows[ANCHOR][1]),
                'targets': len(rows), 'writes_outside_private_state': 0, 'automatic_retry': False}

    def apply(self, request, approved, now):
        need(self.state('receipt.json') is None, 'existing_receipt_observe_only')
        planned = self.state('plan.json')
        need(planned is not None and planned['plan_sha256'] == approved, 'plan_not_approved')
        self.runtime.operator()
        with self.runtime.lock():
            p, rows = derive(self.host, self.loader, request, now,
                             self.state('candidate-activation.json', mode='raw'))
            need(sha(ser(summary(p, rows))) == approved, 'plan_changed_since_approval')
            receipt = {'state': 'intent', 'plan_sha256': approved, 'started_at': now, 'written': [],
                       'rows': [{'path': k, 'before': None if b is None else b.hex(), 'after': sha(x)}
                                for k, (b, x) in rows.items()]}
            self.state('receipt.json', receipt)
            try:
                for path, (before, after) in rows.items():
                    current = self.host.read(path)
                    need(current == before, 'per_row_CAS_changed')
                    self.host.write(path, after)
                    receipt['written'].append(path)
                    self.state('receipt.json', receipt)
                self.runtime.reload()
                bad = pins_hold(self.host, rows, self.loader['CLIENT_LEAVES'])
                need(not bad, 'moved_pin_mismatch')
                self.runtime.native_validate(rows[ANCHOR][1])
                receipt.update(state='applied', completed_at=time.time(), anchor_after=sha(rows[ANCHOR][1]))
            except Exception as error:
                receipt.update(state='stopped_partial',
                               reason=error.args[0] if isinstance(error, Refused) else type(error).__name__)
                self.state('receipt.json', receipt)
                undo = self.rollback()
                receipt = self.state('receipt.json')
                receipt.update(state='stopped_partial', own_rollback=undo['state'])
            self.state('receipt.json', receipt)
        return self.public(receipt)

    def verify(self):
        receipt = self.state('receipt.json')
        need(receipt is not None, 'no_receipt')
        rows = {r['path']: r for r in receipt['rows']}
        mismatch = [k for k, r in rows.items() if sha(self.host.read(k) or b'') != r['after']]
        if not mismatch:
            mismatch = pins_hold(self.host, rows, self.loader['CLIENT_LEAVES'])
        if not mismatch:
            try:
                self.runtime.native_validate(self.host.read(ANCHOR))
            except Exception as error:
                mismatch.append('native_load:' + (error.args[0] if error.args else type(error).__name__))
        return {'state': 'verified' if not mismatch else 'not_verified', 'mismatch': mismatch}

    def rollback(self):
        receipt = self.state('receipt.json')
        need(receipt is not None and receipt['state'] in ('intent', 'applied', 'stopped_partial')
             and 'own_rollback' not in receipt, 'nothing_to_roll_back')
        written = set(receipt['written'])
        blockers = []
        for row in reversed(receipt['rows']):
            if row['path'] not in written:
                continue
            current = self.host.read(row['path'])
            if current is None or sha(current) != row['after']:
                blockers.append(row['path'])  # foreign change: never overwrite it
                continue
            if row['before'] is None:
                self.host.remove(row['path'])
            else:
                self.host.write(row['path'], bytes.fromhex(row['before']))
        if written & set(UNITS):
            self.runtime.reload()
        receipt.update(state='rolled_back' if not blockers else 'rollback_blocked_foreign_change',
                       rollback_blockers=blockers, rolled_back_at=time.time())
        self.state('receipt.json', receipt)
        return {'state': receipt['state'], 'blockers': blockers}

    def status(self):
        receipt = self.state('receipt.json')
        planned = self.state('plan.json')
        return {'plan_sha256': planned and planned['plan_sha256'],
                'receipt': receipt and self.public(receipt)}

    @staticmethod
    def public(receipt):
        out = {k: v for k, v in receipt.items() if k != 'rows'}
        out['rows'] = [{'path': r['path'], 'after': r['after']} for r in receipt.get('rows', [])]
        return out


def main(argv, operator=None, now=None):
    verb = argv[0] if argv else ''
    need(verb in ('plan', 'apply', 'verify', 'rollback', 'status'), 'verb_refused')
    now = time.time() if now is None else now
    if operator is None:
        need(os.geteuid() == 0, 'root_required')
        if verb == 'plan' and not STATE.exists():
            STATE.mkdir(mode=0o700)
        host = ir.Host('/', STATE, runtime=True)
        operator = Operator(host, production_loader(), Runtime(host))
    try:
        if verb == 'plan':
            need(len(argv) == 2, 'request_folder_required')
            return operator.plan(argv[1], now)
        if verb == 'apply':
            need(len(argv) == 3, 'request_and_plan_required')
            return operator.apply(argv[1], argv[2], now)
        return {'verify': operator.verify, 'rollback': operator.rollback, 'status': operator.status}[verb]()
    except Refused as error:
        out = {'state': 'refused', 'reason': error.args[0], 'automatic_retry': False}
        if len(error.args) > 1:
            out['pinned_by'] = error.args[1]
        return out


if __name__ == '__main__':
    os.umask(0o077)
    print(json.dumps(main(sys.argv[1:]), sort_keys=True))
