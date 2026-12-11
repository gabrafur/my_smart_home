"""Exercise repair discovery for a shared account with an uncertain result."""

import asyncio
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import AsyncMock, Mock, PropertyMock, patch

from test_icloud_manual_auth import loaded_adapter, synthetic_hass_entry


def load_location_adapter():
    path = Path(__file__).resolve().parents[1] / "custom_components/public_bindings/icloud.py"
    spec = importlib.util.spec_from_file_location("icloud_location_fixture", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class WaitingLocationRepairTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.env = self.enterContext(loaded_adapter())
        self.sut = self.env.sut
        self.location = load_location_adapter()
        self.enterContext(patch.object(self.sut, "emit_proof", new_callable=AsyncMock))
        self.hass, self.entry = synthetic_hass_entry()
        self.hass.loop = asyncio.get_running_loop()
        self.active = None
        self.created = 0
        self.entry.async_start_reauth.side_effect = self.start_reauth
        self.entry.async_get_active_flows.side_effect = self.active_flows
        self.delete_issue = sys.modules["homeassistant.helpers.issue_registry"].async_delete_issue
        self.expected_stores = {
            f"icloud_manual_reauth.{self.entry.entry_id}":
                {"schema_version": 1, "state": "delivery_unknown"},
            f"icloud_silent_recovery.{self.entry.entry_id}":
                {"schema_version": 1, "primary_attempted": True},
            f"icloud_cached_recovery.{self.entry.entry_id}":
                {"schema_version": 1, "attempted": True},
        }
        # Simulate a loaded account that entered the wait after setup, with no
        # repair started. The production wrapper still owns the gate and form.
        self.hass.stores.update(self.expected_stores)
        store = sys.modules["homeassistant.helpers.storage"].Store
        gate = await self.env.bridge.load_native_gate(
            self.hass, self.entry.entry_id, store, automatic_recovery=True
        )
        self.sut.GATES[self.entry.entry_id] = gate
        data = self.entry.data
        account = self.sut.GuardedAccount(
            self.hass, data["username"], data["password"], store(self.hass, 1, "synthetic"),
            data["with_family"], data["max_interval"], data["gps_accuracy"], self.entry,
        )
        with self.env.bridge.bind_gate(gate):
            account.api = self.sut.GuardedService()
        account.api.challenge = False
        self.entry.runtime_data = account
        self.location_lock = asyncio.Lock()

    def start_reauth(self, hass):
        # Like ConfigEntry.async_start_reauth, the native entry refuses a
        # second flow. The fixture models an active flow without Apple access.
        if self.active is None:
            self.created += 1
            self.active = {
                "handler": "icloud", "flow_id": "synthetic_flow",
                "context": {"entry_id": self.entry.entry_id, "source": "reauth"},
            }

    def active_flows(self, hass, sources):
        return [self.active] if self.active is not None and "reauth" in sources else []

    async def alias_refresh(self):
        # The two location aliases submit against this same native entry.
        with self.assertRaisesRegex(self.env.bridge.ManualActionRequired, "^waiting_for_user$"):
            await self.location.refresh_account_with_recovery(
                self.hass, self.entry, self.location_lock
            )

    async def test_shared_aliases_offer_one_inert_form_and_cancel_does_not_retry(self):
        api = self.entry.runtime_data.api
        provider = Mock(side_effect=AssertionError("find_my_forbidden"))

        def guarded_devices():
            api.authenticate()
            return provider()

        with patch.object(self.sut.GuardedService, "devices", create=True,
                          new_callable=PropertyMock, side_effect=guarded_devices):
            await asyncio.gather(self.alias_refresh(), self.alias_refresh())
            await asyncio.sleep(0)
            self.assertEqual(self.created, 1)
            self.entry.async_start_reauth.assert_called_once_with(self.hass)
            form = self.env.flow()
            form.hass = self.hass
            form._get_reauth_entry = lambda: self.entry
            page = await form.async_step_reauth(self.entry.data)
            self.assertEqual(page["step_id"], "manual_reauth")
            self.assertIn("reconcile_unknown_result", page["data_schema"].schema)
            self.assertEqual((await form.async_step_manual_reauth({}))["errors"]["base"], "delivery_unknown")
            # Native cancellation removes the flow; it never proves a
            # provider or guard transition, and must not trigger another offer.
            self.active = None
            await self.alias_refresh()
            await asyncio.sleep(0)

        provider.assert_not_called()
        self.assertEqual(self.created, 1)
        self.assertEqual((api.primary_calls, api.deliveries, api.metadata_calls), (0, 0, 0))
        self.assertEqual(self.hass.stores, self.expected_stores)
        self.assertFalse(self.sut.finish_recovered_reauth(self.hass, self.entry))
        self.delete_issue.assert_not_called()

    async def test_restart_restores_wait_and_offers_one_repair(self):
        for expected_offers in (1, 2):
            self.sut.GATES.clear()
            self.sut.PHASES.clear()
            self.active = None
            self.assertTrue(await self.sut.async_setup_entry(self.hass, self.entry))
            await asyncio.sleep(0)
            self.assertEqual(self.sut.PHASES[self.entry.entry_id], "entry_waiting_user")
            account = self.entry.runtime_data
            api = account.api
            account.location_session_failure(self.env.bridge.ManualActionRequired("waiting_for_user"))
            await asyncio.sleep(0)
            self.assertEqual((api.primary_calls, api.deliveries, api.metadata_calls), (0, 0, 0))
            self.assertEqual(self.hass.stores, self.expected_stores)
            self.assertEqual(self.created, expected_offers)
            self.assertEqual(self.entry.async_start_reauth.call_count, expected_offers)
        self.delete_issue.assert_not_called()

    async def test_old_or_unconfirmed_account_cannot_offer_or_clear(self):
        account = self.entry.runtime_data
        refusal = self.env.bridge.ManualActionRequired("waiting_for_user")
        self.assertFalse(account.location_session_failure(refusal))
        self.entry.runtime_data = object()
        await asyncio.sleep(0)
        self.entry.async_start_reauth.assert_not_called()
        self.assertFalse(self.sut.finish_recovered_reauth(self.hass, self.entry))
        self.delete_issue.assert_not_called()

    async def test_non_guard_error_does_not_offer_a_repair(self):
        account = self.entry.runtime_data
        account.location_session_failure(RuntimeError("waiting_for_user"))
        account.location_session_failure(self.env.bridge.CachedSessionTransportError("synthetic"))
        await asyncio.sleep(0)
        self.entry.async_start_reauth.assert_not_called()

    async def test_transient_wait_under_lock_does_not_offer_a_repair(self):
        account = self.entry.runtime_data
        gate = account.api.auth_gate
        with gate._lock:
            account.location_session_failure(self.env.bridge.ManualActionRequired("waiting_for_user"))
            await asyncio.sleep(0)
        self.entry.async_start_reauth.assert_not_called()
