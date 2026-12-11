"""Reviewed native adapters with cached reuse and guarded silent session recovery."""
import asyncio
import logging
from contextlib import contextmanager
from contextvars import ContextVar
import re
from .auth_gate import AuthGate, Outcome, State, diagnostic
from .setup_retry import is_transport_failure

BOUND_GATE = ContextVar('icloud_manual_gate', default=None)
_LOGGER = logging.getLogger(__name__)

class CachedSessionTransportError(ConnectionError):
    """Typed transient failure; no provider/account text and no auth permission."""

class CachedSessionBusyError(RuntimeError):
    """Another guarded operation owns validation; no new request or repair."""

class ManualActionRequired(Exception):
    """Static signal; never contains an account or provider response."""

@contextmanager
def bind_gate(gate):
    token = BOUND_GATE.set(gate)
    try: yield
    finally: BOUND_GATE.reset(token)

async def load_native_gate(hass, entry_id, store_factory, *, automatic_recovery=False):
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', entry_id):
        raise ValueError('invalid_entry_key')
    store = store_factory(hass, 1, 'icloud_manual_reauth.' + entry_id)
    saved = await store.async_load()
    recovery_store = store_factory(hass, 1, 'icloud_silent_recovery.' + entry_id)
    recovery_saved = await recovery_store.async_load()
    cached_store = store_factory(hass, 1, 'icloud_cached_recovery.' + entry_id)
    cached_saved = await cached_store.async_load()
    loop = asyncio.get_running_loop()
    def persist_to(target, row):
        try: current = asyncio.get_running_loop()
        except RuntimeError: current = None
        if current is loop: raise RuntimeError('auth_effect_requires_executor')
        pending = asyncio.run_coroutine_threadsafe(target.async_save(row), loop)
        try: pending.result(timeout=10)
        except BaseException:
            pending.cancel(); raise
    return AuthGate(lambda row: persist_to(store, row), saved,
                    automatic_recovery=automatic_recovery,
                    persist_recovery=lambda row: persist_to(recovery_store, row),
                    recovery_saved=recovery_saved,
                    persist_cached_recovery=lambda row: persist_to(cached_store, row),
                    cached_recovery_saved=cached_saved)

def service_adapter(base, *, transport_errors=(), token_rejected=None, token_challenge=None):
    class GuardedService(base):
        def __init__(self, *args, **kwargs):
            self.auth_gate = BOUND_GATE.get()
            if self.auth_gate is None: raise ManualActionRequired('gate_not_loaded')
            self._explicit_auth = ContextVar('explicit_icloud_auth', default=False)
            self._silent_primary = ContextVar('silent_icloud_primary', default=False)
            self._cached_validation = ContextVar('cached_icloud_validation', default=False)
            self._manual_context_ready = False
            kwargs.update(authenticate=False, pause_2fa=True)
            super().__init__(*args, **kwargs)
            # Native account.setup expects an API object even when reauth is needed.
            try: self.authenticate()
            except ManualActionRequired: pass

        @property
        def requires_2fa(self):
            if self._silent_primary.get():
                # The provider is completing a login under our owned gate.
                # Pending is a durable replay guard, not a provider challenge.
                return super().requires_2fa
            # Makes native setup/update_devices stop before private service access.
            if not self._explicit_auth.get() and not self._cached_validation.get():
                snapshot = self.auth_gate.snapshot_state()
                if snapshot.reason == 'operation_in_progress':
                    raise CachedSessionBusyError('cached_session_operation_in_progress')
                state = snapshot.state
            else:
                # These contexts already own the gate effect; never relock it.
                state = self.auth_gate.state
            return state != State.VALID or super().requires_2fa

        def _validate_token(self):
            if self._explicit_auth.get():
                return super()._validate_token()
            try:
                return super()._validate_token()
            except Exception as exc:
                # The native reuse helper swallows APIResponseException. Convert
                # typed transport before that catch, preserving auth/unknown errors.
                if isinstance(exc, transport_errors) or is_transport_failure(exc):
                    raise CachedSessionTransportError('cached_session_transport_unavailable') from None
                raise

        def authenticate(self, force_refresh=False, service=None, pause_2fa=None):
            if self._explicit_auth.get():
                return super().authenticate(force_refresh=force_refresh, service=service, pause_2fa=True)
            def cached_only():
                token = self._cached_validation.set(True)
                try:
                    try:
                        valid = super(GuardedService, self)._try_reuse_cached_session(False, True)
                        if not valid: return Outcome.EXPIRED
                        if super(GuardedService, self).requires_2fa or super(GuardedService, self).requires_2sa:
                            return Outcome.CHALLENGE
                        super(GuardedService, self)._update_state()
                        return Outcome.VALID
                    except Exception as exc:
                        if isinstance(exc, transport_errors) or is_transport_failure(exc):
                            return Outcome.TRANSPORT
                        raise
                finally:
                    self._cached_validation.reset(token)
            result = self.auth_gate.cached_session(cached_only)
            if (self.auth_gate.automatic_recovery
                    and result.reason != 'operation_in_progress'
                    and result.state in (State.USER, State.PRIMARY)):
                result = self.auth_gate.recover_silently(
                    lambda: self._recover_without_delivery(service))
            if result.reason == 'operation_in_progress':
                raise CachedSessionBusyError('cached_session_operation_in_progress')
            if result.reason == Outcome.TRANSPORT:
                raise CachedSessionTransportError('cached_session_transport_unavailable') from None
            if result.state != State.VALID:
                raise ManualActionRequired(result.reason)

        def _recover_without_delivery(self, service):
            token = self._silent_primary.set(True)
            try:
                try:
                    # force_refresh still tries the expired token first in
                    # pyicloud 2.7.0. Use its normal saved-password SRP path
                    # directly, preserving native trust tokens and cookies.
                    paused_login = super()._srp_authentication(pause_2fa=True)
                    if self._requires_mfa:
                        return Outcome.CHALLENGE
                    if not paused_login:
                        super()._authenticate_with_token(require_trust=False)
                    super()._update_state()
                    if super().requires_2fa or super().requires_2sa:
                        return Outcome.CHALLENGE
                    return Outcome.VALID
                except Exception as exc:
                    if isinstance(exc, transport_errors) or is_transport_failure(exc):
                        return Outcome.TRANSPORT
                    raise
            finally:
                self._silent_primary.reset(token)

        def renew_saved_location_session(self):
            def renew():
                if not self.session.data.get('session_token'):
                    return Outcome.EXPIRED
                try:
                    # The same accountLogin used by manual preparation, without
                    # its credential fallback. Cookies and trust are retained.
                    super(GuardedService, self)._authenticate_with_token(require_trust=False)
                    if super(GuardedService, self).requires_2fa or super(GuardedService, self).requires_2sa:
                        return Outcome.CHALLENGE
                    return Outcome.VALID
                except Exception as exc:
                    if isinstance(exc, transport_errors) or is_transport_failure(exc):
                        return Outcome.TRANSPORT
                    if token_challenge is not None and token_challenge(exc):
                        return Outcome.CHALLENGE
                    if token_rejected is not None and token_rejected(exc):
                        return Outcome.EXPIRED
                    raise
            result = self.auth_gate.renew_saved_session(renew)
            if not result.effect_attempted:
                return result
            if result.reason == Outcome.EXPIRED:
                # The existing separate primary-login budget still applies.
                self.authenticate()
            return self.auth_gate.snapshot_state()

        def _authenticate(self, *args, **kwargs):
            if not (self._explicit_auth.get() or self._silent_primary.get()): raise ManualActionRequired('primary_auth_requires_user')
            return super()._authenticate(*args, **kwargs)

        def _try_service_one_factor_login(self, *args, **kwargs):
            if not (self._explicit_auth.get() or self._silent_primary.get()): return False
            return super()._try_service_one_factor_login(*args, **kwargs)

        def _srp_authentication(self, *args, **kwargs):
            if not (self._explicit_auth.get() or self._silent_primary.get()): raise ManualActionRequired('primary_auth_requires_user')
            return super()._srp_authentication(*args, **kwargs)

        def _authenticate_with_credentials_service(self, *args, **kwargs):
            if not (self._explicit_auth.get() or self._silent_primary.get()): raise ManualActionRequired('primary_auth_requires_user')
            return super()._authenticate_with_credentials_service(*args, **kwargs)

        def _login_with_paused_token(self):
            result = super()._login_with_paused_token()
            if result and super().requires_2fa and not self._auth_data:
                diagnostic('delivery_context', 'paused_token_context_missing')
            return result

        def request_2fa_code(self):
            return False

        def _request_sms_2fa_code(self, *args, **kwargs):
            # Native bridge failures may otherwise trigger a second delivery
            # over SMS. An uncertain prompt must be reconciled first.
            if not self._explicit_auth.get() or getattr(self, '_manual_route', None) != 'sms_route':
                raise ManualActionRequired('delivery_fallback_requires_reconciliation')
            return super()._request_sms_2fa_code(*args, **kwargs)

        def send_verification_code(self, *args, **kwargs):
            return False

        def validate_2fa_code(self, *args, **kwargs):
            if not self._explicit_auth.get(): return False
            return super().validate_2fa_code(*args, **kwargs)

        def validate_verification_code(self, *args, **kwargs):
            if not self._explicit_auth.get(): return False
            return super().validate_verification_code(*args, **kwargs)

        @property
        def native_requires_2fa(self):
            return super().requires_2fa

        @property
        def native_requires_2sa(self):
            return super().requires_2sa

        def _manual(self, callback):
            token = self._explicit_auth.set(True)
            try: return callback()
            finally: self._explicit_auth.reset(token)

        def prepare_manual_session(self):
            def action():
                try:
                    self._manual_context_ready = False
                    self._manual(lambda: super(GuardedService, self).authenticate(force_refresh=True, pause_2fa=True))
                    if super(GuardedService, self).requires_2fa:
                        diagnostic('delivery_context', 'context_loaded' if self._auth_data else 'context_missing')
                        # A successful paused-token login can skip this native
                        # metadata GET. Load fresh options for this explicit
                        # preparation only; this method does not deliver a code.
                        self._auth_data = self._manual(lambda: super(GuardedService, self)._get_mfa_auth_options())
                        route = self._manual_delivery_route()
                        self._manual_route = route
                        diagnostic('delivery_context', route)
                        if route == 'security_key_required': return Outcome.SECURITY_KEY
                        if route == 'context_incomplete': return Outcome.NO_CONTEXT
                        if route == 'delivery_unavailable': return Outcome.NO_ROUTE
                        self._manual_context_ready = True
                        return Outcome.CHALLENGE
                    if super(GuardedService, self).requires_2sa:
                        self._manual_context_ready = True
                        return Outcome.CHALLENGE
                    return Outcome.VALID
                except transport_errors: return Outcome.TRANSPORT
            return self.auth_gate.submit('prepare_session', action, explicit_submission=True)

        def _manual_delivery_route(self):
            if self._auth_data.get('fsaChallenge') or self.security_key_names:
                return 'security_key_required'
            if self._supports_trusted_device_bridge(): return 'trusted_device_route'
            if self._can_request_sms_2fa_code(): return 'sms_route'
            if not self._auth_data: return 'context_incomplete'
            context = self._current_hsa2_boot_context()
            if context.auth_initial_route == 'auth/bridge/step':
                return 'context_incomplete'
            if not (context.auth_initial_route or context.auth_factors
                    or context.phone_number_verification or context.bridge_initiate_data
                    or self._auth_data.get('mode')):
                return 'context_incomplete'
            return 'delivery_unavailable'

        def request_manual_2fa_code(self):
            if not self._manual_context_ready: return self.auth_gate.result('no_active_challenge')
            def action():
                try:
                    if self._manual_delivery_route() != self._manual_route: return Outcome.NO_CONTEXT
                    return Outcome.SENT if self._manual(lambda: super(GuardedService, self).request_2fa_code()) else Outcome.NO_ROUTE
                except transport_errors: return Outcome.TRANSPORT
            return self.auth_gate.submit('request_challenge', action, explicit_submission=True)

        def send_manual_2sa_code(self, device):
            if not self._manual_context_ready: return self.auth_gate.result('no_active_challenge')
            def action():
                try: return Outcome.SENT if self._manual(lambda: super(GuardedService, self).send_verification_code(device)) else Outcome.NO_ROUTE
                except transport_errors: return Outcome.TRANSPORT
            return self.auth_gate.submit('request_challenge', action, explicit_submission=True)

        def verify_manual_2fa_code(self, code):
            if not code: return self.auth_gate.result('empty_code')
            if not self._manual_context_ready: return self.auth_gate.result('no_active_challenge')
            def action():
                try: return Outcome.VALID if self._manual(lambda: super(GuardedService, self).validate_2fa_code(code)) else Outcome.INVALID_CODE
                except transport_errors: return Outcome.TRANSPORT
            return self.auth_gate.submit('verify_code', action, explicit_submission=True)

        def verify_manual_2sa_code(self, device, code):
            if not code: return self.auth_gate.result('empty_code')
            if not self._manual_context_ready: return self.auth_gate.result('no_active_challenge')
            def action():
                try: return Outcome.VALID if self._manual(lambda: super(GuardedService, self).validate_verification_code(device, code)) else Outcome.INVALID_CODE
                except transport_errors: return Outcome.TRANSPORT
            return self.auth_gate.submit('verify_code', action, explicit_submission=True)
    return GuardedService

def account_adapter(base, gates, client_factory, *, auth_required_errors=(),
                    recoverable_session_error=None):
    class GuardedAccount(base):
        def _async_delete_stale_devices(self, reported_device_ids):
            # Core 2026.12.0 removes the devices missing from a complete report,
            # with their entities. An account with Find My answering never has
            # zero devices, so an empty report is incomplete: keep the registry.
            if not reported_device_ids:
                _LOGGER.warning('ICLOUD_DEVICE_REGISTRY_KEPT reason=empty_device_report')
                return None
            return super()._async_delete_stale_devices(reported_device_ids)

        def location_session_requires_otp(self):
            gate = gates[self._config_entry.entry_id]
            return gate.state in (State.READY, State.CODE) or (
                self.api is not None and (self.api.native_requires_2fa or self.api.native_requires_2sa))

        def location_session_failure(self, error):
            if isinstance(error, ManualActionRequired) and error.args == ('waiting_for_user',):
                self.hass.loop.call_soon_threadsafe(self._offer_uncertain_reauth)
            return bool(recoverable_session_error is not None and recoverable_session_error(error))

        def _offer_uncertain_reauth(self):
            """Offer the existing display-only flow once per loaded account."""
            entry = self._config_entry
            gate = gates.get(entry.entry_id)
            if (entry.runtime_data is not self or gate is None
                    or getattr(self.api, 'auth_gate', None) is not gate
                    or getattr(self, '_uncertain_reauth_offered', False)):
                return
            observed = gate.snapshot_state()
            if observed.reason != 'state_observed' or observed.state != State.UNCERTAIN:
                return
            # The HA loop serializes both aliases. Core preserves any native
            # flow already open. Remember the offer so canceling does not
            # reopen it on the next refresh of this same account.
            self._uncertain_reauth_offered = True
            entry.async_start_reauth(self.hass)

        def recover_location_session(self):
            gate = gates[self._config_entry.entry_id]
            if self.location_session_requires_otp():
                self._require_reauth()
                return 'otp_required'
            if not gate.automatic_recovery or gate.state == State.UNCERTAIN:
                return 'unavailable'
            if self.api is None:
                with bind_gate(gate):
                    self.api = client_factory(self._username, self._password,
                        self._icloud_dir.path, with_family=self._with_family)
            try:
                result = self.api.renew_saved_location_session()
            except ManualActionRequired:
                result = gate.snapshot_state()
            if result.reason == 'operation_in_progress':
                return 'busy'
            if self.api.native_requires_2fa or self.api.native_requires_2sa:
                self._require_reauth()
                return 'otp_required'
            if result.reason == 'cached_recovery_not_permitted':
                return 'unavailable'
            return 'session_ready' if result.state == State.VALID else 'unavailable'

        def _ask_to_authenticate(self, err):
            # Native polling catches device-service rejections internally.
            # Recover before it discards the client and opens a password form.
            gate = gates[self._config_entry.entry_id]
            if (self.api is not None and recoverable_session_error is not None
                    and recoverable_session_error(err)):
                admission = gate.prepare_rejected_session()
                if admission.reason == 'operation_in_progress':
                    return
                if admission.reason == 'service_session_rejected':
                    try:
                        self.api.authenticate()
                    except (CachedSessionBusyError, CachedSessionTransportError):
                        return
                    except ManualActionRequired:
                        pass
                    else:
                        if (gate.state == State.VALID
                                and not self.api.native_requires_2fa
                                and not self.api.native_requires_2sa):
                            return
            return super()._ask_to_authenticate(err)

        def _handle_auth_required(self, *, two_factor, keep_session, start_reauth=True):
            # New Core catches provider auth failures inside setup/polling.
            # Persist the challenge before native code can schedule another poll.
            gate = gates[self._config_entry.entry_id]
            gate.record(State.READY if two_factor else State.PRIMARY)
            return super()._handle_auth_required(two_factor=two_factor,
                keep_session=keep_session, start_reauth=start_reauth)

        def setup(self):
            gate = gates[self._config_entry.entry_id]
            snapshot = gate.snapshot_state()
            if snapshot.reason == 'operation_in_progress':
                raise CachedSessionBusyError('cached_session_operation_in_progress')
            can_recover = (gate.automatic_recovery and not gate.primary_attempted
                           and snapshot.state in (State.USER, State.PRIMARY))
            if snapshot.state not in (State.PROBE, State.VALID) and not can_recover:
                with bind_gate(gate):
                    self.api = client_factory(self._username, self._password, self._icloud_dir.path, with_family=self._with_family)
                if snapshot.state == State.UNCERTAIN:
                    self.hass.loop.call_soon_threadsafe(self._offer_uncertain_reauth)
                else:
                    self._require_reauth()
                return
            with bind_gate(gate):
                try:
                    try:
                        return super().setup()
                    except auth_required_errors:
                        # Token validation can succeed while the device service
                        # rejects it. Give that incident the same single saved-
                        # password attempt, then run native setup once more.
                        gate.record(State.USER)
                        if (gate.automatic_recovery and not gate.primary_attempted
                                and self.api is not None):
                            self.api.authenticate()
                            if gate.state == State.VALID:
                                return super().setup()
                        self._require_reauth()
                except auth_required_errors:
                    # A fresh login did not restore service access. Never loop.
                    gate.record(State.PRIMARY)
                    self._require_reauth()
                except ManualActionRequired:
                    self._require_reauth()

        def keep_alive(self, now=None):
            gate = gates[self._config_entry.entry_id]
            if gate.state not in (State.PROBE, State.VALID) and not (
                    gate.automatic_recovery and not gate.primary_attempted
                    and gate.state in (State.USER, State.PRIMARY)): return
            with bind_gate(gate):
                try: return super().keep_alive(now)
                except (CachedSessionTransportError, CachedSessionBusyError):
                    # The next existing native cycle may try cached validation.
                    # Never retry now, update devices, or open a repair here.
                    return
                except ManualActionRequired:
                    if gate.state != State.VALID: self._require_reauth()
    return GuardedAccount

def flow_adapter(base):
    class GuardedFlow(base):
        async def _complete_manual_reauth(self):
            entry = self._get_reauth_entry()
            await self.hass.config_entries.async_reload(entry.entry_id)
            return self.async_abort(reason='reauth_successful')

        async def async_step_reauth(self, entry_data):
            # No authentication or trusted-device lookup merely on opening repair.
            self._existing_entry_data = dict(entry_data)
            self.api = self._get_reauth_entry().runtime_data.api
            return self.async_show_form(step_id='manual_reauth', errors={})

        async def async_step_manual_reauth(self, user_input=None):
            if user_input is None: return self.async_show_form(step_id='manual_reauth', errors={})
            if self.api is None:
                return self.async_show_form(step_id='manual_reauth', errors={'base':'primary_authentication_required'})
            result = await self.hass.async_add_executor_job(self.api.prepare_manual_session)
            if result.reason == Outcome.CHALLENGE:
                if not self.api.native_requires_2fa and self.api.native_requires_2sa:
                    # Only reached after the explicit prepare-session submission.
                    self._trusted_choices = await self.hass.async_add_executor_job(getattr, self.api, 'trusted_devices')
                    return await self.async_step_trusted_device()
                self._manual_code_kind = '2fa'
                return await self._show_verification_code_form({})
            if result.state == State.VALID:
                return await self._complete_manual_reauth()
            return self.async_show_form(step_id='manual_reauth', errors={'base':result.reason})

        async def async_step_trusted_device(self, user_input=None, errors=None):
            if self.api.auth_gate.state != State.READY:
                return self.async_show_form(step_id='manual_reauth', errors={'base': 'no_active_challenge'})
            choices = getattr(self, '_trusted_choices', [])
            if not choices:
                return self.async_show_form(step_id='manual_reauth', errors={'base':'no_active_challenge'})
            labels = {i:device.get('deviceName', 'Trusted device') for i,device in enumerate(choices)}
            if user_input is None: return await self._show_trusted_device_form(labels, errors or {})
            try:
                index = int(user_input['trusted_device'])
                if index < 0 or index >= len(choices): raise ValueError()
            except (KeyError, TypeError, ValueError):
                return await self._show_trusted_device_form(labels, {'base':'invalid_selection'})
            self._trusted_device = choices[index]
            result = await self.hass.async_add_executor_job(self.api.send_manual_2sa_code, self._trusted_device)
            if result.state != State.CODE:
                return self.async_show_form(step_id='manual_reauth', errors={'base': result.reason})
            self._manual_code_kind = '2sa'
            return await self._show_verification_code_form({})

        async def async_step_verification_code(self, user_input=None, errors=None):
            state = self.api.auth_gate.state
            if state not in (State.READY, State.CODE) or not self.api._manual_context_ready:
                reason = 'delivery_unknown' if state == State.UNCERTAIN else 'no_active_challenge'
                return self.async_show_form(step_id='manual_reauth', errors={'base': reason})
            if user_input is None: return await self._show_verification_code_form(errors or {})
            if user_input.get('request_new_code'):
                if state != State.READY:
                    return await self._show_verification_code_form({'base': 'challenge_already_sent'})
                if getattr(self, '_manual_code_kind', '2fa') == '2sa':
                    result = await self.hass.async_add_executor_job(self.api.send_manual_2sa_code, self._trusted_device)
                else:
                    result = await self.hass.async_add_executor_job(self.api.request_manual_2fa_code)
                if result.state != State.CODE:
                    reason = 'delivery_unknown' if result.state == State.UNCERTAIN else result.reason
                    return self.async_show_form(step_id='manual_reauth', errors={'base': reason})
                return await self._show_verification_code_form({})
            if state != State.CODE:
                return await self._show_verification_code_form({'base':'challenge_not_sent'})
            code = user_input.get('verification_code', '')
            if not code: return await self._show_verification_code_form({'base':'empty_code'})
            if getattr(self, '_manual_code_kind', '2fa') == '2sa':
                result = await self.hass.async_add_executor_job(self.api.verify_manual_2sa_code, self._trusted_device, code)
            else:
                result = await self.hass.async_add_executor_job(self.api.verify_manual_2fa_code, code)
            if result.state == State.VALID: return await self._complete_manual_reauth()
            if result.state != State.CODE:
                reason = 'delivery_unknown' if result.state == State.UNCERTAIN else result.reason
                return self.async_show_form(step_id='manual_reauth', errors={'base': reason})
            return await self._show_verification_code_form({'base':result.reason})
    return GuardedFlow
