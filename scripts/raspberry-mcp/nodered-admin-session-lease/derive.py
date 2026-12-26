"""Pure derivation: one lock lease from login to a verified own-session revoke.

Measured on the installed chain (14/11 to 26/12/2026): an apply takes 20 to 23 s, so the
separate cleanup reserve, which ends 20 s after process start, allowed a single
lock attempt after the operation released the locks. Any other holder at that instant left
the token valid and blocked the channel: 5 of 12 applies and 1 of 16 preflights.

The new sources keep the same lease from before the login until the token is revoked, so
no token exists without the locks its revocation needs. They also check the revocation
with the same token, refuse a standalone preflight before any login when a local gate
fails, and refuse a deploy that no longer fits the 45 s unit before writing its intent.

Edits are anchored: each anchor must occur exactly once, so host-only parts of the
installed files are preserved and an unknown baseline is refused. Then the pins move:

  sources -> administration policy -> unit;  engine -> reviewer -> receiver

The caller owns custody, compare-and-swap baselines and installation.
"""
import hashlib
import json

SOURCES = ('engine.py', 'coordination.py', 'gateway.py', 'fixed_transport.py')
NAMES = SOURCES + ('policy.json', 'unit', 'review.py', 'receive.py')

EDITS = {
    'engine.py': [
        ("('locks', 'revoked', 'validate', 'admit', 'guard')), 'sealed_coordination_unavailable')",
         "('locks', 'revoked', 'validate', 'admit', 'guard', 'deploy_margin')), 'sealed_coordination_unavailable')"),
        ("""    def _preflight(self, plan, approval_id):
        self._policy(effect=True)
""", """    def _local_gates(self, plan):
        # Everything that needs neither a login nor the live flows.
        self._policy(effect=True)
"""),
        ("""        need(validated and validated.get('plan_sha256') == digest(plan), 'validation_required')
        current = snapshot(self.transport.fetch())
        need(current['rev'] == plan['before_revision']
             and digest(current['flows']) == plan['before_sha256'], 'global_compare_swap_conflict')
        attempts = self.journal.attempts(self.clock() - 86400)
        need(len(attempts) < self.policy['maximum_deploys_per_24h'], 'daily_deploy_budget')
        need(not attempts or self.clock() - max(a['attempted_at'] for a in attempts) >= 60, 'deploy_spacing')
""", """        need(validated and validated.get('plan_sha256') == digest(plan), 'validation_required')
        attempts = self.journal.attempts(self.clock() - 86400)
        # No daily ceiling (owner decision, 2026-12-26). The policy keeps the field because reviewer keys are signed over it.
        need(not attempts or self.clock() - max(a['attempted_at'] for a in attempts) >= 60, 'deploy_spacing')

    def precheck(self, operation_id):
        \"\"\"Refuse a hopeless preflight before any session exists. Grants nothing.\"\"\"
        with self.coordination.locks():
            self._local_gates(self._plan(operation_id))

    def _preflight(self, plan, approval_id):
        self._local_gates(plan)
        current = snapshot(self.transport.fetch())
        need(current['rev'] == plan['before_revision']
             and digest(current['flows']) == plan['before_sha256'], 'global_compare_swap_conflict')
"""),
        ("""            preflight = self._preflight(plan, approval_id)
""", """            preflight = self._preflight(plan, approval_id)
            # Before the intent: a refusal here has no effect and spends no attempt.
            need(self.coordination.deploy_margin() is True, 'insufficient_execution_margin')
"""),
    ],
    'coordination.py': [
        ("""PROCESS_STARTED = time.monotonic()
""", """PROCESS_STARTED = time.monotonic()
# Latest start of the only write: after it, the deploy (<=12 s), the reread, the
# guard, the revoke and its check must still fit RuntimeMaxSec=45. A killed unit would
# leave an uncertain deploy and a session without a receipt.
DEPLOY_DISPATCH_DEADLINE_SECONDS = 22.0
"""),
        ("""    @contextlib.contextmanager
    def locks(self, cleanup=False):
        need(cleanup is False or cleanup is True, 'fixed_lock_mode_required')
""", """    @contextlib.contextmanager
    def session_lease(self):
        \"\"\"One lease from before the login until the own token is revoked.

        The operation and the cleanup reuse these descriptors, one at a time, so no
        other holder can take the locks while an own token is valid.
        \"\"\"
        need(getattr(self, '_session_lease', None) is None, 'nested_coordination_refused')
        with self.locks():
            self._session_lease = 'idle'
            try:
                yield
            finally:
                self._session_lease = None

    def deploy_margin(self):
        return time.monotonic() - PROCESS_STARTED <= DEPLOY_DISPATCH_DEADLINE_SECONDS

    @contextlib.contextmanager
    def locks(self, cleanup=False):
        need(cleanup is False or cleanup is True, 'fixed_lock_mode_required')
        if getattr(self, '_session_lease', None) == 'idle':
            need(self.locked and len(self._held_lock_fds) == len(LOCKS), 'current_lock_lease_unavailable')
            self._unchanged()
            self._session_lease, self.last_lock_wait_seconds = 'busy', 0.0
            try:
                yield
            finally:
                self._session_lease = 'idle'
            return
"""),
    ],
    'fixed_transport.py': [
        ("""            except (ValueError, UnicodeError):
                raise Refused('bounded_response_invalid') from None
""", """            except (ValueError, UnicodeError):
                # Node-RED answers 401 in plain text. The status alone is the refusal.
                if response.status != 401:
                    raise Refused('bounded_response_invalid') from None
                data = None
"""),
        ("""        self._login_dispatch_attempted = False

    @property
""", """        self._login_dispatch_attempted = False
        self._revoked_token = None
        self.revoke_error = None

    @property
"""),
        ("""            status, _ = self._request('POST','/auth/revoke', {'token':self._token})
            return 200 <= status < 300
        except (ValueError,OSError):
            return False
        finally:
            self._token = None
            self._scope = None
""", """            status, _ = self._request('POST','/auth/revoke', {'token':self._token})
            if not 200 <= status < 300:
                return False
            self._revoked_token = self._token
            return True
        except (ValueError,OSError) as error:
            self.revoke_error = error
            return False
        finally:
            self._token = None
            self._scope = None

    def verify_revoked(self):
        \"\"\"Present the revoked token once to the same proven backend.

        True: refused (401). False: still accepted. None: no conclusive answer.
        Never resends the revocation.
        \"\"\"
        if self._revoked_token is None:
            return None
        self._token, self._revoked_token = self._revoked_token, None
        try:
            status, _ = self._request('GET','/flows')
        except (ValueError,OSError):
            return None
        finally:
            self._token = None
        return True if status == 401 else False if 200 <= status < 300 else None
"""),
    ],
    'gateway.py': [
        ("""                 'backend_refused', 'dispatch_outcome_unconfirmed')
""", """                 'backend_refused', 'dispatch_outcome_unconfirmed', 'token_still_accepted')
"""),
        ("'owner_summary_required','owner_plan_inactive',",
         "'owner_summary_required','owner_plan_inactive','insufficient_execution_margin',"),
        ("""        self.engine._policy(effect=method == 'apply')
        need(self.sessions is not None, 'session_receipt_adapter_required')
        session = self.sessions.begin(method, args.get('operation_id'))
""", """        need(self.sessions is not None, 'session_receipt_adapter_required')
        with self.coordinator.session_lease():
            self.engine._policy(effect=method == 'apply')
            if method == 'preflight':
                self.engine.precheck(args['operation_id'])
            return self._in_session(method, args)

    def _in_session(self, method, args):
        \"\"\"Runs whole under one lease: no token outlives the locks that revoke it.\"\"\"
        session = self.sessions.begin(method, args.get('operation_id'))
"""),
        ("""        return {**result, 'session_revoked': cleanup,
""", """        view = getattr(self.transport, 'revoke_evidence', None)
        return {**result, 'session_revoked': cleanup,
                'session_absence_verified': type(view) is dict and view.get('absence_verified') is True,
"""),
        ("""        self._http['last_status'] = None
        result = None
        try:
            result = self.client.revoke()
            return result
        finally:
""", """        self._http['last_status'] = None
        result = revoke_status = absence = error = None
        try:
            result = self.client.revoke()
            revoke_status = self._http['last_status']
            error = getattr(self.client, 'revoke_error', None)
            if result is True and had_token:
                absence = self.client.verify_revoked()
                if absence is False:
                    result = False
            return result
        finally:
"""),
        ("""            status = self._http['last_status'] if opened else None
            if not had_token:
                stage = 'no_token'
""", """            status = revoke_status if opened else None
            if not had_token:
                stage = 'no_token'
            elif absence is False:
                stage = 'token_still_accepted'
"""),
        ("""                stage = 'dispatch_outcome_unconfirmed'
            self.revoke_evidence = {'stage': stage, 'http_status': status}
""", """                stage = 'dispatch_outcome_unconfirmed'
            self.revoke_evidence = {'stage': stage, 'http_status': status,
                                    'absence_verified': absence, 'refusal': evidence_reason(error)}
"""),
    ],
}


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(body):
    return hashlib.sha256(body).hexdigest()


def swap(body, old, new, reason):
    need(body.count(old) == 1 and body.count(new) == 0, reason)
    return body.replace(old, new)


def edit(name, body, edits=EDITS):
    text = body.decode()
    for number, (old, new) in enumerate(edits.get(name, ())):
        need(text.count(old) == 1, 'anchor:%s:%d' % (name, number))
        text = text.replace(old, new)
    compile(text, name, 'exec')
    return text.encode()


def repin(before, after_sources):
    """Move only the hashes that depend on the changed sources."""
    after = dict(after_sources)
    policy = json.loads(before['policy.json'])
    body = before['policy.json']
    for name in SOURCES:
        old, new = sha(before[name]), sha(after[name])
        need(policy['sources'][name] == old, 'policy_baseline:' + name)
        if old != new:
            body = swap(body, old.encode(), new.encode(), 'policy_anchor:' + name)
            policy['sources'][name] = new
    need(json.loads(body) == policy, 'policy_changed_beyond_pins')
    after['policy.json'] = body
    after['unit'] = swap(before['unit'], sha(before['policy.json']).encode(), sha(body).encode(), 'unit_anchor')
    review = after.get('review.py', before['review.py'])
    after['review.py'] = swap(review, sha(before['engine.py']).encode(), sha(after['engine.py']).encode(), 'review_anchor')
    receive = after.get('receive.py', before['receive.py'])
    after['receive.py'] = swap(receive, sha(before['review.py']).encode(), sha(after['review.py']).encode(), 'receive_anchor')
    return after


def derive(before, builtins=()):
    """``builtins``: reviewed (old, new) hashes of the two sealed Eva functions in the engine."""
    need(type(before) is dict and set(before) == set(NAMES)
         and all(type(v) is bytes and 0 < len(v) <= 1048576 for v in before.values()), 'fixed_inputs_required')
    after = {name: edit(name, before[name]) for name in SOURCES}
    for old, new in builtins:
        need(all(type(v) is str and len(v) == 64 for v in (old, new)), 'builtin_hash_required')
        after['engine.py'] = swap(after['engine.py'], old.encode(), new.encode(), 'builtin_anchor')
    return repin(before, after)
