"""Host-side scoped reservations. Call inside the administrative directory lock."""
import contextlib
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import time

WAIT = 7200
OFFER = 300
WORK = 900
MAX_PROGRESS = 4
FINAL = ('completed', 'cancelled', 'expired', 'reconciled')
ID = re.compile(r'[a-f0-9]{32}')
HASH = re.compile(r'[a-f0-9]{64}')
RESOURCE = re.compile(r'(?:nodered|admin:unspecified|target:[a-f0-9]{64})')


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def valid(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False)


def exclusive_resources(left, right):
    if 'admin:unspecified' in left or 'admin:unspecified' in right:
        return True
    return bool(set(left).intersection(right))


class Queue:
    def __init__(self, path, priority, observe, clock=time.time):
        self.path = Path(path)
        self.priority = priority
        self.observe = observe
        self.clock = clock
        self.db = None

    def __enter__(self):
        parent = self.path.parent.lstat()
        need(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.geteuid()
             and stat.S_IMODE(parent.st_mode) == 0o700, 'queue_parent_unprotected')
        fd = os.open(self.path, os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_RDWR, 0o600)
        try:
            info = os.fstat(fd)
            need(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                 and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1, 'queue_store_unprotected')
        finally:
            os.close(fd)
        self.db = sqlite3.connect(self.path, isolation_level=None, timeout=0)
        try:
            self.db.execute('PRAGMA synchronous=FULL')
            self.db.execute('CREATE TABLE IF NOT EXISTS queue (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, '
                            'state TEXT, authority TEXT UNIQUE, record TEXT)')
            self.db.execute('CREATE TABLE IF NOT EXISTS policy (pin TEXT PRIMARY KEY)')
            self.initialize()
            return self
        except BaseException:
            self.db.close()
            raise

    def __exit__(self, *_):
        self.db.close()

    @contextlib.contextmanager
    def change(self):
        self.db.execute('BEGIN IMMEDIATE')
        try:
            yield
        except BaseException:
            self.db.rollback()
            raise
        else:
            self.db.commit()

    def initialize(self):
        valid_until = self.priority['booking_seconds']
        pairs = self.priority['preferred']
        need(type(valid_until) is int and 60 <= valid_until <= 1800 and type(pairs) is list, 'queue_order_invalid')
        pin = digest(encode(self.priority))
        now = self.clock()
        with self.change():
            if self.db.execute('SELECT 1 FROM policy WHERE pin=?', (pin,)).fetchone():
                return
            # A new, separately approved order cannot displace live work.
            need(not self.active(), 'queue_order_has_live_work')
            for item in pairs:
                need(set(item) == {'task', 'key_sha256'} and valid(ID, item['task'])
                     and valid(HASH, item['key_sha256']), 'queue_order_invalid')
                authority = self.authority('nodered', item['task'])
                self.create(authority, ['nodered'], item['key_sha256'], None, now,
                            state='booked', expires=now + valid_until)
            self.db.execute('INSERT INTO policy VALUES (?)', (pin,))

    @staticmethod
    def authority(kind, task):
        return kind + ':' + task

    def lookup(self, column, value):
        query = ('SELECT seq, record FROM queue WHERE id=?' if column == 'id' else
                 'SELECT seq, record FROM queue WHERE authority=?')
        found = self.db.execute(query, (value,)).fetchone()
        return {'seq': found[0], **json.loads(found[1])} if found else None

    def active(self):
        rows = self.db.execute('SELECT seq,record FROM queue WHERE state NOT IN (?,?,?,?) ORDER BY seq', FINAL)
        return [{'seq': row[0], **json.loads(row[1])} for row in rows]

    def store(self, job):
        self.db.execute('UPDATE queue SET state=?,record=? WHERE id=?',
                        (job['state'], encode({k: v for k, v in job.items() if k != 'seq'}), job['id']))

    def create(self, authority, resources, key, intent, now, *, state='waiting', expires=None):
        need(resources and len(set(resources)) == len(resources) and all(valid(RESOURCE, r) for r in resources),
             'queue_resource_invalid')
        job = {'id': secrets.token_hex(16), 'authority': authority, 'resources': sorted(resources),
               'auth': key, 'intent': intent, 'state': state, 'created': now, 'expires': expires or now + WAIT,
               'hard_stop': now + WAIT, 'progress': 0, 'events': []}
        self.db.execute('INSERT INTO queue(id,state,authority,record) VALUES (?,?,?,?)',
                        (job['id'], job['state'], authority, encode(job)))
        return self.lookup('id', job['id'])

    def event(self, job, state, reason, now, **details):
        if state in ('completed', 'reconciled', 'cancelled', 'expired'):
            details.setdefault('effect', {'completed': 'confirmed', 'reconciled': 'reconciled',
                                         'cancelled': 'not_started', 'expired': 'not_started'}[state])
        if reason == 'cancelled_after_selection_without_round':
            details['effect'] = 'selection_verified_without_round'
        job['events'] = [*job['events'][-7:], {'state': state, 'reason': reason, 'at': now, **details}]
        self.store(job)

    def change_state(self, job, state, reason, now, **details):
        job['state'] = state
        self.event(job, state, reason, now, **details)

    def refresh(self):
        now = self.clock()
        with self.change():
            for job in self.active():
                if job['state'] in ('admin', 'round', 'selecting', 'reconcile', 'followup'):
                    try:
                        observed = self.observe(job, now)
                    except Exception:
                        # An unconfirmed collector may reserve this scope only.
                        observed = 'reconcile', 'resource_observation_unconfirmed'
                    if observed:
                        state, reason = observed
                        if state != job['state']:
                            details = {}
                            if reason == 'selection_verified_without_starting_round':
                                details['effect'] = 'selection_verified_without_round'
                            if state == 'selected' and reason == 'unbound_round_retired_without_effect':
                                job['round_retries'] = job.get('round_retries', 0) + 1
                                job['last_challenge'] = job.pop('challenge')
                                job['ready_proof'] = None
                                job['ready_proof_expires'] = None
                                job['ready_proof_nonce'] = None
                                job['expires'] = min(now + OFFER, job['hard_stop'])
                            if state == 'claimed' and job.get('plan_id'):
                                job['last_admin_plan'] = job.pop('plan_id')
                                job.pop('resume_state', None)
                                job['expires'] = min(now + WORK, job['hard_stop'])
                                if reason == 'administrative_effect_confirmed':
                                    details['effect'] = 'confirmed'
                                elif reason == 'administrative_rollback_confirmed':
                                    details['effect'] = 'reconciled'
                                else:
                                    details['effect'] = 'not_started'
                            self.change_state(job, state, reason, now, **details)
                    continue
                if now >= job['expires']:
                    if job['state'] == 'selected':
                        self.change_state(job, 'reconciled', 'selection_verified_without_starting_round', now,
                                          effect='selection_verified_without_round')
                    else:
                        self.change_state(job, 'expired', 'lease_expired_without_effect', now)

            preceding = []
            for job in self.active():
                blocked = any(exclusive_resources(row['resources'], job['resources']) for row in preceding)
                if job['state'] == 'waiting' and not blocked:
                    job['expires'] = min(now + OFFER, job['hard_stop'])
                    self.change_state(job, 'offered', 'turn_available', now)
                preceding.append(job)

    def public(self, job):
        preceding = [row for row in self.active() if row['seq'] < job['seq']
                     and exclusive_resources(row['resources'], job['resources'])]
        head = preceding[0] if preceding and job['state'] not in FINAL else job
        names = {
            'booked': 'requested_task_connects_or_reservation_expires', 'waiting': 'previous_reservation_resolves',
            'offered': 'claim_before_expiration', 'claimed': 'qualify_and_select',
            'selected': 'dependent_ready_or_cancel', 'selecting': 'resume_the_same_selection',
            'round': 'dependent_round_receipt_or_safe_expiration', 'admin': 'owner_decision_and_attempt_outcome',
            'followup': 'administrative_stage_or_recovery_receipt',
            'reconcile': 'reconcile_the_exact_attempt', 'completed': 'receipt_available',
            'cancelled': 'receipt_available', 'expired': 'receipt_available', 'reconciled': 'receipt_available',
        }
        response = {'id': job['id'], 'state': job['state'], 'resources': job['resources'],
                    'position': None if job['state'] in FINAL else len(preceding) + 1,
                    'next_event': names[head['state']]}
        if head['state'] not in FINAL and head['state'] not in ('reconcile', 'round', 'admin', 'selecting', 'followup'):
            response['retry_after'] = head['expires']
        if job.get('plan_id'):
            response['plan_id'] = job['plan_id']
        if job['events']:
            response['receipt'] = job['events'][-1]
        return response

    def authenticated(self, identifier, key):
        need(valid(ID, identifier) and valid(HASH, key), 'queue_credentials_invalid')
        job = self.lookup('id', identifier)
        need(job and job['auth'] and hmac.compare_digest(job['auth'], digest(key)), 'queue_credentials_invalid')
        return job

    def enqueue(self, kind, task, key, intent, resources):
        need(valid(ID, task) and valid(HASH, key) and valid(HASH, intent), 'queue_request_invalid')
        authority = self.authority(kind, task)
        now = self.clock()
        with self.change():
            job = self.lookup('authority', authority)
            if job:
                need(job['auth'] and hmac.compare_digest(job['auth'], digest(key)), 'queue_credentials_invalid')
                need(job['intent'] in (None, intent) and job['resources'] == sorted(resources), 'queue_intent_changed')
                if job['intent'] is None:
                    need(job['state'] == 'booked', 'queue_booking_expired')
                    job['intent'] = intent
                    job['expires'] = job['hard_stop']
                    self.change_state(job, 'waiting', 'booked_task_connected', now)
            else:
                job = self.create(authority, resources, digest(key), intent, now)
        self.refresh()
        return self.public(self.lookup('id', job['id']))

    def legacy(self, kind, scope, resources, *, retry_without_effect=False):
        authority = self.authority('legacy-' + kind, scope)
        now = self.clock()
        with self.change():
            job = self.lookup('authority', authority)
            if (job and retry_without_effect and job['state'] in ('cancelled', 'expired', 'reconciled')
                    and job['events'][-1].get('effect') in ('not_started', 'selection_verified_without_round')):
                archived = authority + ':closed:' + job['id']
                job['authority'] = archived
                self.db.execute('UPDATE queue SET authority=? WHERE id=?', (archived, job['id']))
                self.store(job)
                job = None
            if not job:
                job = self.create(authority, resources, None, scope, now)
        self.refresh()
        return self.lookup('id', job['id'])

    def claim(self, job):
        if job['state'] == 'offered':
            now = self.clock()
            self.update(job, 'claimed', 'work_started', expires=min(now + WORK, job['hard_stop']))
        return job

    def require_turn(self, job, states):
        need(job['state'] in states and self.public(job)['position'] == 1, 'queue_waiting_for_turn')

    def progress(self, job, profile, baseline, scope=None, operation=None, *, prior_scope=None, token=None):
        need(all(valid(HASH, value) for value in (profile, baseline, scope)), 'queue_progress_invalid')
        need(operation is None or valid(ID, operation), 'queue_operation_invalid')
        need(token is None or (valid(HASH, token) and operation is not None), 'queue_delegation_invalid')
        self.require_turn(job, ('claimed', 'selected'))
        qualification = {'profile': profile, 'baseline': baseline, 'scope': scope, 'operation': operation}
        before = job.get('qualification')
        if before and scope != before['scope']:
            need(prior_scope == before['scope'], 'queue_scope_rebase_required')
        token_hash = digest(token) if token else None
        if before == qualification and job.get('ready_delegation') == token_hash:
            return token
        if before != qualification:
            need(job['progress'] < MAX_PROGRESS, 'queue_progress_budget_spent')
            if before and before.get('operation') is not None:
                need(operation != before['operation'], 'queue_qualification_new_operation_required')
        self.update(job, job['state'], 'qualification_recorded', progress=job['progress'] + (before != qualification),
                    qualification=qualification, ready_delegation=token_hash,
                    ready_proof=None, ready_proof_expires=None, ready_proof_nonce=None)
        return token

    def selected(self, job, profile):
        renewal_count = job.get('renewals', 0)
        different = job.get('verified_profile') != profile
        expires = job['expires']
        if different and renewal_count < MAX_PROGRESS:
            renewal_count += 1
            expires = min(self.clock() + WORK, job['hard_stop'])
        self.update(job, 'selected', 'selected_profile_verified', recovery=None, verified_profile=profile,
                    renewals=renewal_count, expires=expires)

    def update(self, job, state, reason, **details):
        with self.change():
            job.update(details)
            self.change_state(job, state, reason, self.clock())

    def refuse(self, job, reason, effect):
        with self.change():
            self.event(job, 'refused', reason, self.clock(), effect=effect)

    def command(self, request, kind, intent, resources):
        op = request['op']
        if op == 'enqueue':
            need(set(request) == {'op', 'task', 'key', 'intent_sha256'}, 'queue_request_invalid')
            need(request['intent_sha256'] == intent, 'queue_intent_changed')
            return self.enqueue(kind, request['task'], request['key'], intent, resources)
        if request['op'] == 'status' and set(request) == {'op', 'id'}:
            need(valid(ID, request['id']), 'queue_credentials_invalid')
            job = self.lookup('id', request['id'])
            need(job and job['auth'] is None and job['authority'].startswith('legacy-' + kind + ':')
                 and job['resources'] == sorted(resources) and (kind != 'admin' or job['intent'] == intent),
                 'queue_credentials_invalid')
            return self.public(job)
        fields = {'op', 'id', 'key'}
        if op == 'progress':
            fields |= {'profile_sha256', 'baseline_sha256', 'scope_sha256'}
            fields |= set(request).intersection({'operation_id', 'prior_scope_sha256', 'delegate_pc'})
        need(set(request) == fields and op in ('status', 'claim', 'progress', 'cancel', 'rebase'), 'queue_request_invalid')
        job = self.authenticated(request['id'], request['key'])
        need(job['authority'].startswith(kind + ':') and job['resources'] == sorted(resources), 'queue_scope_changed')
        if op == 'claim' and self.public(job)['position'] == 1:
            self.claim(job)
        delegation = None
        if op == 'progress':
            need(kind == 'nodered', 'queue_progress_invalid')
            delegate = request.get('delegate_pc', False)
            need(type(delegate) is bool, 'queue_delegation_invalid')
            token = None
            if delegate:
                payload = ['deployment-queue-pc-delegation-v1', job['id'], request['profile_sha256'],
                           request['baseline_sha256'], request['scope_sha256'], request.get('operation_id')]
                token = hmac.digest(bytes.fromhex(request['key']), encode(payload).encode(), 'sha256').hex()
            delegation = self.progress(job, request['profile_sha256'], request['baseline_sha256'],
                                       request['scope_sha256'], request.get('operation_id'),
                                       prior_scope=request.get('prior_scope_sha256'), token=token)
        if op == 'cancel':
            self.cancel(job)
        if op == 'rebase':
            need(kind == 'admin' and job['state'] in ('waiting', 'offered', 'claimed'), 'queue_reconciliation_required')
            self.update(job, job['state'], 'administrative_plan_changed', intent=intent)
        result = self.public(self.lookup('id', job['id']))
        if delegation:
            result['delegation_id'] = delegation
        return result

    def cancel(self, job):
        need(job['state'] in ('waiting', 'offered', 'claimed', 'selected', 'cancelled'), 'queue_reconciliation_required')
        if job['state'] == 'selected':
            self.update(job, 'reconciled', 'cancelled_after_selection_without_round')
        elif job['state'] != 'cancelled':
            self.update(job, 'cancelled', 'cancelled_without_application')
        self.refresh()
