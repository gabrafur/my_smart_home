"""Coordinator for Hyundai / Kia Connect integration."""

from __future__ import annotations

import asyncio
import copy
import datetime as dt
import logging
import math
import re
import threading
import time
import traceback
import types
import uuid
from collections.abc import Callable
from datetime import timedelta
from functools import partial
from statistics import median
from typing import Any, Literal

from homeassistant.config_entries import ConfigEntry
from homeassistant.components.recorder import get_instance, history
from homeassistant.const import (
    CONF_PASSWORD,
    CONF_PIN,
    CONF_REGION,
    CONF_SCAN_INTERVAL,
    CONF_USERNAME,
    UnitOfLength,
)
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed, HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import DistanceConverter
from hyundai_kia_connect_api import (
    ClimateRequestOptions,
    POIInfo,
    ScheduleChargingClimateRequestOptions,
    SVMDetails,
    Token,
    Vehicle,
    VehicleManager,
    WindowRequestOptions,
)
from hyundai_kia_connect_api.const import ORDER_STATUS, WINDOW_STATE
from hyundai_kia_connect_api.exceptions import (
    APIError,
    AuthenticationError,
    RateLimitingError,
    UnsupportedControlError,
)
from hyundai_kia_connect_api.svm_image import render_views
from hyundai_kia_connect_api.utils import parse_datetime
from .const import (
    CONF_BRAND,
    CONF_ENABLE_GEOLOCATION_ENTITY,
    CONF_ENABLE_PUSH,
    CONF_FORCE_REFRESH_INTERVAL,
    CONF_NO_FORCE_REFRESH_HOUR_FINISH,
    CONF_NO_FORCE_REFRESH_HOUR_START,
    CONF_TOKEN,
    CONF_USE_EMAIL_WITH_GEOCODE_API,
    DEFAULT_ENABLE_GEOLOCATION_ENTITY,
    DEFAULT_ENABLE_PUSH,
    DEFAULT_FORCE_REFRESH_INTERVAL,
    DEFAULT_NO_FORCE_REFRESH_HOUR_FINISH,
    DEFAULT_NO_FORCE_REFRESH_HOUR_START,
    DEFAULT_SCAN_INTERVAL,
    DEFAULT_USE_EMAIL_WITH_GEOCODE_API,
    DOMAIN,
    EVENT_BR_API_RETRY,
    PUSH_REFRESH_THROTTLE_S,
    OffPeakChargingMode,
)

_LOGGER = logging.getLogger(__name__)

# Render-invalidation signal for the SVM image entities: sent by
# set_svm_dewarp, consumed in image.py.
SIGNAL_SVM_RENDER = DOMAIN + "_{}_svm_render"


# "check" lets the library pick force or cached, "cached" is the server-side
# cached state, "force" is an explicit fresh read.
PollMode = Literal["check", "cached", "force"]
BR_CURRENT_APPLICATION_ID = "213a491a-0d7c-4d6a-ac03-a2df127d73b0"
BR_CURRENT_USER_AGENT = (
    "Mozilla/5.0 (Linux; Android 4.1.1; Galaxy Nexus Build/JRO03C) "
    "AppleWebKit/535.19 (KHTML, like Gecko) Chrome/18.0.1025.166 "
    "Mobile Safari/535.19_CCS_APP_AOS"
)
BR_DEVICE_REGISTRATION_PATH = "/spa/notifications/register"
BR_CACHE_POLL_INTERVAL_S = 15 * 60
BR_CACHE_RETRY_INTERVAL_S = 60
BR_RATE_LIMIT_BACKOFF_S = (
    15 * 60,
    30 * 60,
    60 * 60,
    2 * 60 * 60,
    4 * 60 * 60,
    6 * 60 * 60,
)
BR_RATE_LIMIT_STORAGE_VERSION = 1
BR_RATE_LIMIT_STORAGE_PREFIX = f"{DOMAIN}.br_rate_limit"
BR_FRESH_DATA_RECHECK_DELAYS_S = (15, 15, 30, 30, 30, 30)
BR_FRESH_DATA_CLOCK_TOLERANCE = timedelta(seconds=60)
TRIP_INFO_BACKGROUND_TIMEOUT_S = 120
TRIP_INFO_RETRY_DELAY_S = 60
TRIP_INFO_MAX_AGE = timedelta(hours=6)
REMOTE_LOCATE_MIN_INTERVAL_S = 60
REMOTE_COMMAND_ERROR_MAX_LENGTH = 280
FUEL_TANK_LITERS = 50.0
MIN_EFFICIENCY_FUEL_PERCENT = 20.0
MAX_EFFICIENCY_FUEL_PERCENT = 80.0
MIN_EFFICIENCY_FUEL_SPAN_PERCENT = 10.0
MIN_EFFICIENCY_SAMPLES = 5
MAX_EFFICIENCY_SAMPLE_GAP = timedelta(minutes=5)
BLUELINK_FUEL_OBSERVATION = "bluelink_fuel_observation"
MIN_PLAUSIBLE_KM_PER_L = 3.0
MAX_PLAUSIBLE_KM_PER_L = 25.0

# Home Assistant recreates the coordinator while retrying a failed config-entry
# setup. Keep provider cooldowns at module scope so a new instance cannot bypass
# a rate limit that the preceding setup attempt already observed.
_BR_RATE_LIMIT_STATE: dict[str, dict[str, float | int]] = {}


class HyundaiKiaConnectDataUpdateCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Class to manage fetching data from the API."""

    def __init__(self, hass: HomeAssistant, config_entry: ConfigEntry) -> None:
        """Initialize."""
        self.platforms: set[str] = set()
        self._action_lock = asyncio.Lock()
        self._svm_details: dict[str, SVMDetails] = {}
        # Per-vehicle SVM fisheye dewarp toggle (local UI state, off by default).
        self._svm_dewarp: dict[str, bool] = {}
        # Rendered SVM views cache: vehicle_id -> ((captured_at, dewarp), views).
        # Invalidated by key change on a new capture or a switch toggle.
        self._svm_views: dict[
            str, tuple[tuple[dt.datetime | None, bool], dict[str, bytes]]
        ] = {}
        self._force_refresh_lock = asyncio.Lock()
        # Vehicles whose last poll failed with a vehicle-scoped API error.
        self._failed_vehicles: set[str] = set()
        # Consecutive failed polls per vehicle (drives the "skip it" hint).
        self._vehicle_failures: dict[str, int] = {}
        self._cache_refresh_lock = asyncio.Lock()
        self._br_rate_limit_key = config_entry.entry_id
        self._br_rate_limit_store = Store(
            hass,
            BR_RATE_LIMIT_STORAGE_VERSION,
            f"{BR_RATE_LIMIT_STORAGE_PREFIX}.{config_entry.entry_id}",
            private=True,
        )
        self._br_fresh_data_recheck_tasks: dict[str, asyncio.Task] = {}
        # The Brazilian API exposes one calendar day per request. Keep the
        # dashboard window separate from vehicle.day_trip_info so that the
        # existing entity continues to mean "today".
        self.recent_trip_info: dict[str, dict[str, Any]] = {}
        self.fuel_efficiency: dict[str, dict[str, Any]] = {}
        self.remote_command_status: dict[str, dict[str, Any]] = {}
        self._last_remote_locate_at: dict[str, dt.datetime] = {}
        self._last_trip_refresh_odometer: dict[str, float] = {}
        self._trip_history_initialized: set[str] = set()
        self._trip_refresh_tasks: dict[str, asyncio.Task] = {}
        self._last_trip_refresh_success_at: dict[str, dt.datetime] = {}
        self.vehicle_manager = VehicleManager(
            region=config_entry.data[CONF_REGION],
            brand=config_entry.data[CONF_BRAND],
            username=config_entry.data[CONF_USERNAME],
            password=config_entry.data[CONF_PASSWORD],
            pin=config_entry.data[CONF_PIN],
            geocode_api_enable=config_entry.options.get(
                CONF_ENABLE_GEOLOCATION_ENTITY, DEFAULT_ENABLE_GEOLOCATION_ENTITY
            ),
            geocode_api_use_email=config_entry.options.get(
                CONF_USE_EMAIL_WITH_GEOCODE_API, DEFAULT_USE_EMAIL_WITH_GEOCODE_API
            ),
            language=hass.config.language,
            token=Token.from_dict(config_entry.data.get(CONF_TOKEN, None))
            if config_entry.data.get(CONF_TOKEN, None)
            else None,
        )
        self._install_br_client_compatibility()
        self.scan_interval: int = (
            config_entry.options.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL) * 60
        )
        self.cache_poll_interval: int = self._cache_poll_interval_seconds(
            self.vehicle_manager.api,
            self.scan_interval,
        )
        self.force_refresh_interval: int = (
            config_entry.options.get(
                CONF_FORCE_REFRESH_INTERVAL, DEFAULT_FORCE_REFRESH_INTERVAL
            )
            * 60
        )
        self.no_force_refresh_hour_start: int = config_entry.options.get(
            CONF_NO_FORCE_REFRESH_HOUR_START, DEFAULT_NO_FORCE_REFRESH_HOUR_START
        )
        self.no_force_refresh_hour_finish: int = config_entry.options.get(
            CONF_NO_FORCE_REFRESH_HOUR_FINISH, DEFAULT_NO_FORCE_REFRESH_HOUR_FINISH
        )
        self.enable_geolocation_entity = config_entry.options.get(
            CONF_ENABLE_GEOLOCATION_ENTITY, DEFAULT_ENABLE_GEOLOCATION_ENTITY
        )
        self.use_email_with_geocode_api = config_entry.options.get(
            CONF_USE_EMAIL_WITH_GEOCODE_API, DEFAULT_USE_EMAIL_WITH_GEOCODE_API
        )
        # Bluelink BR keeps vehicle wake ownership in Node-RED.
        self._push_enabled: bool = (
            type(self.vehicle_manager.api).__name__ != "HyundaiBlueLinkApiBR"
            and config_entry.options.get(CONF_ENABLE_PUSH, DEFAULT_ENABLE_PUSH)
        )
        self._push_stopping = False
        self._push_lifecycle_lock = asyncio.Lock()
        self._push_refresh_task: asyncio.Task | None = None

        super().__init__(
            hass,
            _LOGGER,
            config_entry=config_entry,
            name=DOMAIN,
            # O polling do coordinator publica o cache Bluelink no Home
            # Assistant. Ele nunca agenda um wake real; esse papel pertence ao
            # coordenador persistente do Node-RED.
            update_interval=timedelta(seconds=self.cache_poll_interval),
        )
        _LOGGER.debug(
            "%s - Polling configured: scan_interval=%ds, cache_poll_interval=%ds, "
            "force_refresh_interval=%ds, update_interval=%ds, "
            "no_force_refresh_hours=%d-%d",
            DOMAIN,
            self.scan_interval,
            self.cache_poll_interval,
            self.force_refresh_interval,
            self.cache_poll_interval,
            self.no_force_refresh_hour_start,
            self.no_force_refresh_hour_finish,
        )

    @staticmethod
    def _cache_poll_interval_seconds(api: Any, configured_seconds: int) -> int:
        """Return the bounded cache-only cadence for the Brazilian backend."""
        if type(api).__name__ == "HyundaiBlueLinkApiBR":
            return BR_CACHE_POLL_INTERVAL_S
        return configured_seconds

    async def async_supports_svm(self, vehicle_id: str) -> bool:
        """Return whether the given vehicle supports SVM."""
        vehicle = self.vehicle_manager.vehicles.get(vehicle_id)
        if vehicle is None:
            return False
        return bool(vehicle.supports_svm)

    def svm_dewarp_enabled(self, vehicle_id: str) -> bool:
        """Return the per-vehicle SVM fisheye dewarp preference."""
        return self._svm_dewarp.get(vehicle_id, False)

    def set_svm_dewarp(self, vehicle_id: str, enabled: bool) -> None:
        """Set the per-vehicle SVM fisheye dewarp preference."""
        self._svm_dewarp[vehicle_id] = enabled
        # The render key changes with the toggle, but captured_at does not —
        # without this signal the image proxy keeps serving the pre-toggle
        # image until the next capture.
        async_dispatcher_send(self.hass, SIGNAL_SVM_RENDER.format(vehicle_id))

    def get_cached_svm_details(self, vehicle_id: str) -> SVMDetails | None:
        """Return cached SVM details for a vehicle, or None if not yet fetched."""
        return self._svm_details.get(vehicle_id)

    async def async_get_svm_details(self, vehicle_id: str) -> SVMDetails:
        """Fetch the latest cached SVM image and metadata from the API."""
        details = await self.hass.async_add_executor_job(
            self.vehicle_manager.get_svm_details, vehicle_id
        )
        self._svm_details[vehicle_id] = details
        return details

    async def async_request_svm_capture(self, vehicle_id: str) -> SVMDetails:
        """Trigger a fresh SVM capture and update the cached details."""
        details = await self.hass.async_add_executor_job(
            self.vehicle_manager.request_svm_capture,
            vehicle_id,
            True,
        )
        self._svm_details[vehicle_id] = details
        self.async_set_updated_data(self.data)
        return details

    async def async_get_svm_views(self, vehicle_id: str) -> dict[str, bytes] | None:
        """Return the rendered SVM views as JPEG bytes.

        Rendering is cached for each capture and dewarp preference. It runs in
        an executor because the optional image processing is CPU-bound.
        """
        details = self.get_cached_svm_details(vehicle_id)
        if details is None or not details.image_bytes or not details.image_sizes:
            return None
        key = (details.captured_at, self.svm_dewarp_enabled(vehicle_id))
        cached = self._svm_views.get(vehicle_id)
        if cached is not None and cached[0] == key:
            return cached[1]
        views: dict[str, bytes] = await self.hass.async_add_executor_job(
            partial(render_views, details, dewarp=key[1])
        )
        self._svm_views[vehicle_id] = (key, views)
        return views

    def _br_rate_limit_remaining_seconds(self) -> int:
        """Return the active BR rate-limit delay across process restarts."""
        state = _BR_RATE_LIMIT_STATE.get(
            str(getattr(self, "_br_rate_limit_key", "default")),
            {},
        )
        remaining = max(
            float(state.get("until_monotonic", 0.0)) - time.monotonic(),
            float(state.get("until_epoch", 0.0)) - time.time(),
        )
        return max(0, math.ceil(remaining))

    async def _async_setup(self) -> None:
        """Restore the BR provider backoff before the first API read."""
        if type(self.vehicle_manager.api).__name__ != "HyundaiBlueLinkApiBR":
            return
        store = getattr(self, "_br_rate_limit_store", None)
        if store is None:
            return
        try:
            stored = await store.async_load()
        except Exception:
            _LOGGER.exception("CRETA_RATE_LIMIT_RESTORE_FAILED")
            return
        if not isinstance(stored, dict):
            return
        failures = max(0, int(stored.get("failures", 0)))
        until_epoch = max(0.0, float(stored.get("until_epoch", 0.0)))
        if failures == 0:
            return
        remaining = max(0, math.ceil(until_epoch - time.time()))
        _BR_RATE_LIMIT_STATE[str(self._br_rate_limit_key)] = {
            "failures": failures,
            "until_epoch": until_epoch,
            "until_monotonic": time.monotonic() + remaining,
        }
        HyundaiKiaConnectDataUpdateCoordinator._publish_br_api_retry(
            self,
            remaining,
            status="rate_limited",
        )
        _LOGGER.info(
            "CRETA_RATE_LIMIT_RESTORED consecutive=%d remaining_seconds=%d",
            failures,
            remaining,
        )

    def _persist_br_rate_limit(self, state: dict[str, float | int]) -> None:
        """Queue a private, metadata-only snapshot of the BR backoff."""
        store = getattr(self, "_br_rate_limit_store", None)
        if store is None:
            return
        snapshot = {
            "failures": max(0, int(state.get("failures", 0))),
            "until_epoch": max(0.0, float(state.get("until_epoch", 0.0))),
        }
        store.async_delay_save(lambda: snapshot)

    def _record_br_rate_limit(self) -> int:
        """Advance the bounded BR rate-limit backoff and return its delay."""
        key = str(getattr(self, "_br_rate_limit_key", "default"))
        state = _BR_RATE_LIMIT_STATE.setdefault(key, {})
        failures = int(state.get("failures", 0)) + 1
        delay = BR_RATE_LIMIT_BACKOFF_S[
            min(failures - 1, len(BR_RATE_LIMIT_BACKOFF_S) - 1)
        ]
        state.update(
            failures=failures,
            until_epoch=max(
                float(state.get("until_epoch", 0.0)),
                time.time() + delay,
            ),
            until_monotonic=max(
                float(state.get("until_monotonic", 0.0)),
                time.monotonic() + delay,
            ),
        )
        HyundaiKiaConnectDataUpdateCoordinator._persist_br_rate_limit(self, state)
        _LOGGER.warning(
            "CRETA_RATE_LIMITED consecutive=%d backoff_seconds=%d",
            failures,
            delay,
        )
        remaining = HyundaiKiaConnectDataUpdateCoordinator._br_rate_limit_remaining_seconds(
            self
        )
        HyundaiKiaConnectDataUpdateCoordinator._publish_br_api_retry(
            self,
            remaining,
            status="rate_limited",
        )
        return remaining

    def _publish_br_api_retry(self, remaining: int, *, status: str) -> None:
        """Publish a public deadline that survives a failed config-entry setup."""
        bus = getattr(getattr(self, "hass", None), "bus", None)
        if bus is None:
            return
        retry_at = None
        if remaining > 0:
            retry_at = (
                dt.datetime.now(dt.UTC) + timedelta(seconds=remaining)
            ).isoformat()
        bus.async_fire(
            EVENT_BR_API_RETRY,
            {
                "status": status,
                "retry_at": retry_at,
                "retry_after_seconds": max(0, int(remaining)),
            },
        )

    def _clear_br_rate_limit(self) -> None:
        """Clear BR rate-limit state after a confirmed successful API read."""
        key = str(getattr(self, "_br_rate_limit_key", "default"))
        state = _BR_RATE_LIMIT_STATE.pop(key, {})
        if int(state.get("failures", 0)):
            HyundaiKiaConnectDataUpdateCoordinator._persist_br_rate_limit(
                self,
                {"failures": 0, "until_epoch": 0.0},
            )
            _LOGGER.info("CRETA_RATE_LIMIT_RECOVERED")
            HyundaiKiaConnectDataUpdateCoordinator._publish_br_api_retry(
                self,
                0,
                status="available",
            )

    def _raise_if_br_rate_limited(self) -> None:
        """Reject explicit BR calls while the provider backoff is active."""
        if type(self.vehicle_manager.api).__name__ != "HyundaiBlueLinkApiBR":
            return
        remaining = (
            HyundaiKiaConnectDataUpdateCoordinator._br_rate_limit_remaining_seconds(
                self
            )
        )
        if remaining:
            raise HomeAssistantError(
                f"Bluelink rate limit backoff is active for {remaining} seconds"
            )

    @staticmethod
    def _is_br_provider_denied(err: Exception) -> bool:
        """Return whether the Brazilian provider rejected access with HTTP 403."""
        response = getattr(err, "response", None)
        if getattr(response, "status_code", None) == 403:
            return True
        return bool(re.search(r"\b403\b.*\bForbidden\b", str(err), re.IGNORECASE))

    @staticmethod
    def _is_br_duplicate_request(err: Exception) -> bool:
        """Return whether the BR provider coalesced an already-running wake."""
        response = getattr(err, "response", None)
        if response is not None:
            try:
                payload = response.json()
            except (TypeError, ValueError):
                payload = None
            if isinstance(payload, dict) and str(payload.get("resCode", "")) == "4004":
                return True
        return bool(re.search(r"\bDuplicate request\b", str(err), re.IGNORECASE))

    async def _async_update_data(self) -> dict[str, Any]:
        """Read service cache without competing with a real vehicle wake."""
        if self._force_refresh_lock.locked():
            _LOGGER.debug("CRETA_CACHE_POLL_COALESCED wake_in_progress=true")
            return self.data
        async with self._cache_refresh_lock:
            if self._force_refresh_lock.locked():
                _LOGGER.debug("CRETA_CACHE_POLL_COALESCED wake_in_progress=true")
                return self.data
            return await self._async_update_data_from_cache()

    async def _async_update_data_from_cache(self) -> dict[str, Any]:
        """Update data via library. Called by update_coordinator periodically.

        Allow to update for the first time without further checking
        Allow force update, if time diff between latest update and `now` is greater than force refresh delta
        """
        _LOGGER.debug(
            "%s - _async_update_data called, scan_interval=%ds, force_refresh_interval=%ds",
            DOMAIN,
            self.scan_interval,
            self.force_refresh_interval,
        )
        if type(self.vehicle_manager.api).__name__ == "HyundaiBlueLinkApiBR":
            remaining = (
                HyundaiKiaConnectDataUpdateCoordinator._br_rate_limit_remaining_seconds(
                    self
                )
            )
            if remaining:
                raise UpdateFailed(
                    "Bluelink rate limit backoff is active; cached polling paused",
                    retry_after=remaining,
                )
        try:
            await self.async_check_and_refresh_token()
        except RateLimitingError as err:
            delay = HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
            raise UpdateFailed(
                "Bluelink rate limit reached; cached polling paused",
                retry_after=delay,
            ) from err
        except AuthenticationError as auth_error:
            # The BR backend can invalidate a server-side session or client
            # identifier transiently (observed as 401/4002). Keep the config
            # entry loaded and retry the cache path so entities can recover
            # without a reload; other regions retain the upstream re-auth
            # behavior.
            if type(self.vehicle_manager.api).__name__ == "HyundaiBlueLinkApiBR":
                raise UpdateFailed(
                    "Bluelink authentication session unavailable; will retry",
                    retry_after=BR_CACHE_RETRY_INTERVAL_S,
                ) from auth_error
            raise ConfigEntryAuthFailed(auth_error) from auth_error
        except Exception as err:
            # Transient API errors (e.g. DeviceIDError, ReadTimeoutError) from
            # Kia's EU backend must be surfaced as UpdateFailed rather than
            # propagating as unexpected exceptions.  HA's update coordinator
            # counts unexpected exceptions and cancels the config entry after
            # enough consecutive failures, which makes all entities permanently
            # unavailable until the integration is manually reloaded.
            # Raising UpdateFailed(retry_after=60) keeps entities temporarily
            # unavailable and schedules an automatic retry after 60 seconds
            # instead of waiting for the next full poll interval.
            # See: https://github.com/Hyundai-Kia-Connect/kia_uvo/issues/1538
            raise UpdateFailed(
                f"Token refresh failed, will retry in 60s: {err}",
                retry_after=60,
            ) from err
        self._install_br_parser_compatibility()
        if hasattr(self.vehicle_manager, "vehicles"):
            await HyundaiKiaConnectDataUpdateCoordinator._async_poll_vehicles(
                self, mode="cached"
            )
        else:
            # Keep the cache-only call usable with the narrow manager facade
            # exercised by the local regression contract.
            try:
                await self.hass.async_add_executor_job(
                    self.vehicle_manager.update_all_vehicles_with_cached_state
                )
            except RateLimitingError as err:
                delay = HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(
                    self
                )
                raise UpdateFailed(
                    "Bluelink rate limit reached; cached polling paused",
                    retry_after=delay,
                ) from err
            except Exception as err:
                if (
                    type(self.vehicle_manager.api).__name__ == "HyundaiBlueLinkApiBR"
                    and HyundaiKiaConnectDataUpdateCoordinator._is_br_provider_denied(
                        err
                    )
                ):
                    delay = HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(
                        self
                    )
                    raise UpdateFailed(
                        "Bluelink provider denied cached polling; requests paused",
                        retry_after=delay,
                    ) from err
                _LOGGER.exception("Cached vehicle update failed")
                raise UpdateFailed(
                    "Error reading Hyundai/Kia Connect cached state; will retry",
                    retry_after=BR_CACHE_RETRY_INTERVAL_S,
                ) from err
        HyundaiKiaConnectDataUpdateCoordinator._clear_br_rate_limit(self)

        await self._async_refresh_trip_info_on_new_distance()
        await self._async_save_token()

        return self.data

    async def _async_refresh_trip_info_on_new_distance(self) -> None:
        """Refresh trip history when vehicle telemetry confirms new driving.

        Polling itself must not repeatedly hit the rate-limited /tripinfo
        endpoint. Odometer movement is the authoritative signal that a new
        trip can exist, including trips that do not end at home.
        """
        if (
            type(getattr(self.vehicle_manager, "api", None)).__name__
            == "HyundaiBlueLinkApiBR"
            and HyundaiKiaConnectDataUpdateCoordinator._br_rate_limit_remaining_seconds(
                self
            )
        ):
            return
        for vehicle_id, vehicle in self.vehicle_manager.vehicles.items():
            odometer = getattr(vehicle, "_odometer", None)
            value = odometer[0] if isinstance(odometer, tuple) else odometer
            try:
                current = float(value)
            except (TypeError, ValueError):
                continue
            previous = self._last_trip_refresh_odometer.get(vehicle_id)
            self._last_trip_refresh_odometer[vehicle_id] = current
            if vehicle_id not in self._trip_history_initialized:
                # The coordinator's first refresh runs before Home Assistant
                # creates any Kia entities. The BR /tripinfo endpoint can take
                # minutes or stall independently of vehicle status, so never
                # make entity availability depend on this optional history.
                # Record the odometer baseline and load today/yesterday in a
                # managed background task. Entity setup remains independent
                # from /tripinfo latency, while the dashboard is populated
                # after every integration start.
                self._trip_history_initialized.add(vehicle_id)
                self._schedule_trip_info_refresh(vehicle_id, "startup")
                continue
            moved = previous is not None and current > previous + 0.05
            last_success = self._last_trip_refresh_success_at.get(vehicle_id)
            periodic_due = (
                last_success is None
                or dt_util.utcnow() - last_success >= TRIP_INFO_MAX_AGE
            )
            if not moved and not periodic_due:
                continue
            if moved:
                _LOGGER.info(
                    "CRETA_MOVEMENT_DETECTED odometer_delta_km=%.2f; "
                    "scheduling trip history refresh",
                    current - previous,
                )
            self._schedule_trip_info_refresh(
                vehicle_id,
                "odometer_movement" if moved else "periodic_fallback",
            )

    def _schedule_trip_info_refresh(self, vehicle_id: str, reason: str) -> None:
        """Schedule a deduplicated trip refresh without blocking status data."""
        current = self._trip_refresh_tasks.get(vehicle_id)
        if current is not None and not current.done():
            return
        task = self.hass.async_create_background_task(
            self._async_refresh_trip_info_with_retry(vehicle_id, reason),
            f"kia_uvo trip info refresh ({reason})",
        )
        self._trip_refresh_tasks[vehicle_id] = task

    async def async_cancel_background_tasks(self) -> None:
        """Cancel coordinator-owned work before a config-entry unload."""
        tasks = set(self._trip_refresh_tasks.values()) | set(
            self._br_fresh_data_recheck_tasks.values()
        )
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._trip_refresh_tasks.clear()
        self._br_fresh_data_recheck_tasks.clear()

    async def _async_refresh_trip_info_with_retry(
        self, vehicle_id: str, reason: str
    ) -> None:
        """Refresh trip history in the background with one bounded retry."""
        try:
            for attempt in (1, 2):
                if attempt > 1:
                    await asyncio.sleep(TRIP_INFO_RETRY_DELAY_S)
                try:
                    async with asyncio.timeout(TRIP_INFO_BACKGROUND_TIMEOUT_S):
                        await self.async_refresh_day_trip_info(vehicle_id)
                    self._last_trip_refresh_success_at[vehicle_id] = dt_util.utcnow()
                    _LOGGER.info(
                        "CRETA_TRIP_BACKGROUND_REFRESHED reason=%s attempt=%d",
                        reason,
                        attempt,
                    )
                    return
                except TimeoutError:
                    _LOGGER.warning(
                        "CRETA_TRIP_BACKGROUND_TIMEOUT reason=%s attempt=%d",
                        reason,
                        attempt,
                    )
                except asyncio.CancelledError:
                    raise
                except RateLimitingError:
                    HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(
                        self
                    )
                    _LOGGER.warning(
                        "CRETA_TRIP_BACKGROUND_RATE_LIMITED reason=%s attempt=%d",
                        reason,
                        attempt,
                    )
                    return
                except HomeAssistantError as err:
                    remaining = (
                        HyundaiKiaConnectDataUpdateCoordinator._br_rate_limit_remaining_seconds(
                            self
                        )
                    )
                    if remaining:
                        _LOGGER.warning(
                            "CRETA_TRIP_BACKGROUND_RATE_LIMITED "
                            "reason=%s attempt=%d",
                            reason,
                            attempt,
                        )
                        return
                    _LOGGER.warning(
                        "CRETA_TRIP_BACKGROUND_FAILED reason=%s attempt=%d: %s",
                        reason,
                        attempt,
                        err,
                    )
                except Exception as err:
                    _LOGGER.warning(
                        "CRETA_TRIP_BACKGROUND_FAILED reason=%s attempt=%d: %s",
                        reason,
                        attempt,
                        err,
                    )
        finally:
            self._trip_refresh_tasks.pop(vehicle_id, None)

    async def _async_poll_vehicles(self, *, mode: PollMode) -> None:
        """Poll each vehicle so an API error cannot hide healthy vehicles."""
        failed: set[str] = set()
        auth_failures = 0
        is_br = type(self.vehicle_manager.api).__name__ == "HyundaiBlueLinkApiBR"
        for vehicle_id in list(self.vehicle_manager.vehicles):
            try:
                await self._async_poll_vehicle(vehicle_id, mode=mode)
            except AuthenticationError as err:
                # The token is only repaired (refresh or re-login) by the next
                # cycle's token check, which raises ConfigEntryAuthFailed itself
                # if the credentials are bad.
                auth_failures += 1
                failed.add(vehicle_id)
                self._log_vehicle_failure(vehicle_id, err)
                if auth_failures == len(self.vehicle_manager.vehicles):
                    raise UpdateFailed(
                        f"Authentication failed for every vehicle: {err}"
                    ) from err
            except RateLimitingError as err:
                delay = (
                    HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
                    if is_br
                    else 2 * 60 * 60
                )
                raise UpdateFailed(
                    f"Rate limited by the API: {err}", retry_after=delay
                ) from err
            except APIError as err:
                if is_br and HyundaiKiaConnectDataUpdateCoordinator._is_br_provider_denied(
                    err
                ):
                    delay = HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(
                        self
                    )
                    raise UpdateFailed(
                        "Bluelink provider denied polling; requests paused",
                        retry_after=delay,
                    ) from err
                failed.add(vehicle_id)
                self._log_vehicle_failure(vehicle_id, err)
            except Exception as err:
                _LOGGER.exception("%s - Error communicating with API", DOMAIN)
                raise UpdateFailed(
                    f"Error communicating with API: {err}",
                    retry_after=BR_CACHE_RETRY_INTERVAL_S if is_br else None,
                ) from err
            else:
                self._vehicle_failures.pop(vehicle_id, None)
        self._failed_vehicles = failed

    async def _async_poll_vehicle(
        self, vehicle_id: str, *, mode: PollMode
    ) -> None:
        """Update one vehicle, falling back to cached state after a force error."""
        try:
            if mode == "check":
                await self.hass.async_add_executor_job(
                    self.vehicle_manager.check_and_force_update_vehicle,
                    self.force_refresh_interval,
                    vehicle_id,
                )
            elif mode == "force":
                await self.hass.async_add_executor_job(
                    self.vehicle_manager.force_refresh_vehicle_state, vehicle_id
                )
            else:
                await self.hass.async_add_executor_job(
                    self.vehicle_manager.update_vehicle_with_cached_state, vehicle_id
                )
        except Exception as err:
            if mode == "cached":
                raise
            _LOGGER.warning(
                "%s - Force refresh failed for %s (%s), using cached state: %s",
                DOMAIN,
                self.vehicle_manager.vehicles[vehicle_id].name,
                vehicle_id,
                err,
            )
            await self.hass.async_add_executor_job(
                self.vehicle_manager.update_vehicle_with_cached_state, vehicle_id
            )

    def _log_vehicle_failure(self, vehicle_id: str, err: Exception) -> None:
        """Record and log a vehicle-scoped polling failure."""
        vehicle = self.vehicle_manager.vehicles[vehicle_id]
        failures = self._vehicle_failures.get(vehicle_id, 0) + 1
        self._vehicle_failures[vehicle_id] = failures
        _LOGGER.warning(
            "%s - Failed to update %s (%s): %s: %s",
            DOMAIN,
            vehicle.name,
            vehicle_id,
            type(err).__name__,
            err,
        )
        if failures == 3:
            _LOGGER.warning(
                "%s - Vehicle %s (%s) failed %s polls in a row. If the backend "
                "no longer serves it, disable its device in Home Assistant "
                "to stop polling it.",
                DOMAIN,
                vehicle.name,
                vehicle_id,
                failures,
            )

    def vehicle_available(self, vehicle_id: str) -> bool:
        """Return False if the vehicle's last poll failed."""
        return vehicle_id not in self._failed_vehicles

    async def async_update_all(self) -> None:
        """Update vehicle data without waking the Brazilian provider."""
        HyundaiKiaConnectDataUpdateCoordinator._raise_if_br_rate_limited(self)
        async with self._cache_refresh_lock:
            await self.async_check_and_refresh_token()
            self._install_br_parser_compatibility()
            await self._async_poll_vehicles(mode="cached")
        HyundaiKiaConnectDataUpdateCoordinator._clear_br_rate_limit(self)
        self.async_set_updated_data(self.data)

    async def async_force_update_all(self) -> None:
        """Force refresh vehicle data and update it."""
        HyundaiKiaConnectDataUpdateCoordinator._raise_if_br_rate_limited(self)
        if self._force_refresh_lock.locked():
            raise HomeAssistantError(
                "A vehicle refresh is already in progress; request coalesced"
            )
        async with self._force_refresh_lock:
            async with self._cache_refresh_lock:
                await self.async_check_and_refresh_token()
                self._install_br_parser_compatibility()
                await self._async_poll_vehicles(mode="force")
        HyundaiKiaConnectDataUpdateCoordinator._clear_br_rate_limit(self)
        self.async_set_updated_data(self.data)

    async def async_force_refresh_vehicle(self, vehicle_id: str) -> None:
        """Force refresh a single vehicle's state."""
        HyundaiKiaConnectDataUpdateCoordinator._raise_if_br_rate_limited(self)
        if self._force_refresh_lock.locked():
            raise HomeAssistantError(
                "A vehicle refresh is already in progress; request coalesced"
            )

        async with self._force_refresh_lock:
            api = self.vehicle_manager.api
            try:
                async with self._cache_refresh_lock:
                    await self.async_check_and_refresh_token()
            except RateLimitingError as err:
                HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
                self.async_set_updated_data(self.data)
                raise HomeAssistantError(
                    "Bluelink rate limit reached; vehicle refresh paused"
                ) from err
            except AuthenticationError as err:
                if type(api).__name__ != "HyundaiBlueLinkApiBR":
                    raise
                _LOGGER.warning(
                    "CRETA_REFRESH_AUTH_UNAVAILABLE keeping cached state: %s",
                    err,
                )
                self.async_set_updated_data(self.data)
                raise HomeAssistantError(
                    "Bluelink authentication unavailable; cached state preserved"
                ) from err
            vehicle = self.vehicle_manager.vehicles.get(vehicle_id)
            baseline_updated_at = getattr(vehicle, "last_updated_at", None)
            requested_at = dt.datetime.now(dt.UTC)
            _LOGGER.info("CRETA_REFRESH_REQUESTED source=force_refresh_button")
            try:
                async with self._cache_refresh_lock:
                    await self.hass.async_add_executor_job(
                        self.vehicle_manager.force_refresh_vehicle_state, vehicle_id
                    )
            except Exception as err:
                if isinstance(err, RateLimitingError):
                    HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
                    self.async_set_updated_data(self.data)
                    raise HomeAssistantError(
                        "Bluelink rate limit reached; vehicle refresh paused"
                    ) from err
                if (
                    type(api).__name__ == "HyundaiBlueLinkApiBR"
                    and HyundaiKiaConnectDataUpdateCoordinator._is_br_provider_denied(
                        err
                    )
                ):
                    HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
                    self.async_set_updated_data(self.data)
                    raise HomeAssistantError(
                        "Bluelink provider denied vehicle refresh; requests paused"
                    ) from err
                no_fresh_data = (
                    type(api).__name__ == "HyundaiBlueLinkApiBR"
                    and isinstance(err, APIError)
                    and "did not return fresh data in time" in str(err)
                )
                duplicate_request = (
                    type(api).__name__ == "HyundaiBlueLinkApiBR"
                    and HyundaiKiaConnectDataUpdateCoordinator._is_br_duplicate_request(
                        err
                    )
                )
                try:
                    async with self._cache_refresh_lock:
                        await self.hass.async_add_executor_job(
                            self.vehicle_manager.update_vehicle_with_cached_state,
                            vehicle_id,
                        )
                except RateLimitingError:
                    HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
                    self.async_set_updated_data(self.data)
                    _LOGGER.warning(
                        "CRETA_REFRESH_CACHE_RATE_LIMITED rechecks_cancelled=true"
                    )
                    return
                except Exception:
                    _LOGGER.exception(
                        "Cached vehicle read after force-refresh failure also failed"
                    )
                self.async_set_updated_data(self.data)
                if no_fresh_data or duplicate_request:
                    # The BR wake is asynchronous and this vehicle has been
                    # observed publishing after the request returns. A 4004
                    # means an earlier wake is already running, so it follows
                    # the same bounded /latest recheck path without issuing a
                    # competing wake. Node-RED still requires the semantic
                    # vehicle timestamp before declaring success.
                    self._schedule_br_fresh_data_recheck(
                        vehicle_id,
                        baseline_updated_at,
                        requested_at,
                    )
                    _LOGGER.info(
                        "CRETA_REFRESH_ACCEPTED_PENDING vehicle_id=%s reason=%s; "
                        "scheduled bounded cached rechecks: %s",
                        vehicle_id,
                        "duplicate_request" if duplicate_request else "no_fresh_data",
                        err,
                    )
                    # The command was accepted and its bounded follow-up is
                    # already running. Returning success keeps callers in the
                    # awaiting-evidence state instead of surfacing an expected
                    # asynchronous response as a Home Assistant error.
                    return
                _LOGGER.warning(
                    "CRETA_REFRESH_FAILED vehicle_id=%s; keeping cached state: %s",
                    vehicle_id,
                    err,
                )
                error_summary = (
                    HyundaiKiaConnectDataUpdateCoordinator._remote_command_error_summary(
                        err
                    )
                )
                raise HomeAssistantError(
                    "Vehicle refresh failed at /ccs2/carstatus: "
                    f"{error_summary}"
                ) from err
            self.async_set_updated_data(self.data)

    @staticmethod
    def _br_timestamp_is_fresh(
        current: dt.datetime | None,
        baseline: dt.datetime | None,
        requested_at: dt.datetime,
        observed_at: dt.datetime | None = None,
    ) -> bool:
        """Return whether a BR timestamp proves data from the current wake."""

        def as_utc(value: dt.datetime | None) -> dt.datetime | None:
            if not isinstance(value, dt.datetime):
                return None
            if value.tzinfo is None:
                return value.replace(tzinfo=dt.UTC)
            return value.astimezone(dt.UTC)

        current_utc = as_utc(current)
        baseline_utc = as_utc(baseline)
        requested_utc = as_utc(requested_at)
        observed_utc = as_utc(observed_at) or dt.datetime.now(dt.UTC)
        if current_utc is None or requested_utc is None:
            return False
        return (
            (baseline_utc is None or current_utc > baseline_utc)
            and current_utc >= requested_utc - BR_FRESH_DATA_CLOCK_TOLERANCE
            and current_utc <= observed_utc + BR_FRESH_DATA_CLOCK_TOLERANCE
        )

    @staticmethod
    def _normalize_br_vehicle_timestamp(
        value: dt.datetime | None,
        data_timezone: dt.tzinfo,
        observed_at: dt.datetime | None = None,
    ) -> dt.datetime | None:
        """Correct the intermittent BR three-hour future timestamp."""
        if not isinstance(value, dt.datetime):
            return None
        current_utc = (
            value.replace(tzinfo=dt.UTC)
            if value.tzinfo is None
            else value.astimezone(dt.UTC)
        )
        observed = observed_at or dt.datetime.now(dt.UTC)
        observed_utc = (
            observed.replace(tzinfo=dt.UTC)
            if observed.tzinfo is None
            else observed.astimezone(dt.UTC)
        )
        if current_utc <= observed_utc + BR_FRESH_DATA_CLOCK_TOLERANCE:
            return current_utc

        regional_offset = data_timezone.utcoffset(observed_utc)
        if regional_offset is None or regional_offset >= dt.timedelta(0):
            return None
        corrected_utc = current_utc + regional_offset
        if corrected_utc > observed_utc + BR_FRESH_DATA_CLOCK_TOLERANCE:
            return None
        return corrected_utc

    def _schedule_br_fresh_data_recheck(
        self,
        vehicle_id: str,
        baseline_updated_at: dt.datetime | None,
        requested_at: dt.datetime,
    ) -> None:
        """Schedule bounded cached reads after a slow asynchronous BR wake."""
        current = self._br_fresh_data_recheck_tasks.get(vehicle_id)
        if current is not None and not current.done():
            current.cancel()
        task = self.hass.async_create_background_task(
            self._async_recheck_br_fresh_data(
                vehicle_id,
                baseline_updated_at,
                requested_at,
            ),
            "kia_uvo BR fresh-data recheck",
        )
        self._br_fresh_data_recheck_tasks[vehicle_id] = task

    async def _async_recheck_br_fresh_data(
        self,
        vehicle_id: str,
        baseline_updated_at: dt.datetime | None,
        requested_at: dt.datetime,
    ) -> None:
        """Poll only the cached endpoint until the delayed wake appears."""
        try:
            for attempt, delay_s in enumerate(
                BR_FRESH_DATA_RECHECK_DELAYS_S,
                start=1,
            ):
                await asyncio.sleep(delay_s)
                if self._force_refresh_lock.locked():
                    continue
                if HyundaiKiaConnectDataUpdateCoordinator._br_rate_limit_remaining_seconds(
                    self
                ):
                    _LOGGER.warning(
                        "CRETA_REFRESH_RECHECK_CANCELLED reason=rate_limit_backoff"
                    )
                    return
                try:
                    async with self._cache_refresh_lock:
                        if self._force_refresh_lock.locked():
                            continue
                        await self.async_check_and_refresh_token()
                        await self.hass.async_add_executor_job(
                            self.vehicle_manager.update_vehicle_with_cached_state,
                            vehicle_id,
                        )
                except asyncio.CancelledError:
                    raise
                except RateLimitingError:
                    HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
                    _LOGGER.warning(
                        "CRETA_REFRESH_RECHECK_CANCELLED reason=rate_limited"
                    )
                    return
                except AuthenticationError:
                    _LOGGER.warning(
                        "CRETA_REFRESH_RECHECK_CANCELLED "
                        "reason=authentication_unavailable"
                    )
                    return
                except Exception as err:
                    _LOGGER.warning(
                        "CRETA_REFRESH_RECHECK_FAILED attempt=%d error=%s",
                        attempt,
                        type(err).__name__,
                    )
                    continue

                vehicle = self.vehicle_manager.vehicles.get(vehicle_id)
                current_updated_at = getattr(vehicle, "last_updated_at", None)
                is_fresh = self._br_timestamp_is_fresh(
                    current_updated_at,
                    baseline_updated_at,
                    requested_at,
                )
                # A successful /latest read is observable even when the
                # Bluelink snapshot is still stale. VehicleManager advances
                # last_scanned_at before every cache request, so publish the
                # coordinator data on every successful recheck instead of
                # making the dashboard look as though no retrieve occurred.
                # Freshness still depends exclusively on the semantic vehicle
                # timestamp below; a cache scan never proves wake success.
                self.async_set_updated_data(self.data)
                _LOGGER.debug(
                    "CRETA_REFRESH_RECHECK_CACHE_READ attempt=%d fresh=%s",
                    attempt,
                    is_fresh,
                )
                if not is_fresh:
                    continue
                _LOGGER.info(
                    "CRETA_REFRESH_DELAYED_DATA_RECEIVED attempt=%d",
                    attempt,
                )
                return
            _LOGGER.warning(
                "CRETA_REFRESH_RECHECK_EXHAUSTED no fresh semantic timestamp"
            )
        finally:
            current = self._br_fresh_data_recheck_tasks.get(vehicle_id)
            if current is asyncio.current_task():
                self._br_fresh_data_recheck_tasks.pop(vehicle_id, None)

    async def async_refresh_day_trip_info(self, vehicle_id: str) -> None:
        """Fetch today's trip log and the preceding calendar day.

        This hits a different endpoint (/tripinfo) than the regular status
        poll. The BR backend only ever reports live "engine" state at
        parking events (mirrors the /location/park 400-while-driving
        behavior), so binary_sensor.*_engine's recorder history is a sparse
        reconstruction of whatever moments we happened to poll and can miss
        "on" entirely during a drive. This trip log is the same data the
        Bluelink app's own trip history is built from, so it matches the
        app regardless of polling luck.
        """
        HyundaiKiaConnectDataUpdateCoordinator._raise_if_br_rate_limited(self)
        try:
            await self.async_check_and_refresh_token()
        except RateLimitingError as err:
            HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
            raise HomeAssistantError(
                "Bluelink rate limit reached; trip refresh paused"
            ) from err
        today = dt_util.now().date()
        requested_days = (today, today - dt.timedelta(days=1))
        vehicle = self.vehicle_manager.vehicles[vehicle_id]
        days: list[dict[str, Any]] = []

        for trip_date in requested_days:
            yyyymmdd_string = trip_date.strftime("%Y%m%d")
            # The upstream BR client retains the preceding result when the
            # API returns no trips. Clear it first to avoid displaying stale
            # trips under the other date.
            vehicle.day_trip_info = None
            try:
                await self.hass.async_add_executor_job(
                    self.vehicle_manager.update_day_trip_info,
                    vehicle_id,
                    yyyymmdd_string,
                )
            except RateLimitingError as err:
                HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
                raise HomeAssistantError(
                    "Bluelink rate limit reached; trip refresh paused"
                ) from err
            info = vehicle.day_trip_info
            trips: list[dict[str, Any]] = []
            if info is not None:
                for trip in info.trip_list:
                    start = str(trip.hhmmss or "")
                    drive_time = trip.drive_time
                    idle_time = trip.idle_time
                    duration = (
                        drive_time + idle_time
                        if isinstance(drive_time, (int, float))
                        and isinstance(idle_time, (int, float))
                        else None
                    )
                    end_time = None
                    if len(start) == 6 and duration is not None:
                        try:
                            started_at = dt.datetime.strptime(
                                f"{yyyymmdd_string}{start}", "%Y%m%d%H%M%S"
                            )
                            end_time = (
                                started_at + dt.timedelta(minutes=duration)
                            ).strftime("%H:%M")
                        except ValueError:
                            pass
                    started_at_iso = None
                    if len(start) == 6:
                        try:
                            started_at_iso = dt.datetime.strptime(
                                f"{yyyymmdd_string}{start}", "%Y%m%d%H%M%S"
                            ).isoformat()
                        except ValueError:
                            pass
                    trips.append(
                        {
                            "date": yyyymmdd_string,
                            "start_time": start,
                            "end_time": end_time,
                            "drive_time_min": drive_time,
                            "idle_time_min": idle_time,
                            "duration_min": duration,
                            "distance": trip.distance,
                            "avg_speed": trip.avg_speed,
                            "max_speed": trip.max_speed,
                            "started_at": started_at_iso,
                        }
                    )
            days.append(
                {
                    "date": yyyymmdd_string,
                    "total_distance": info.summary.distance if info and info.summary else 0,
                    "total_drive_time_min": info.summary.drive_time if info and info.summary else 0,
                    "total_idle_time_min": info.summary.idle_time if info and info.summary else 0,
                    "trips": trips,
                }
            )

        self.recent_trip_info[vehicle_id] = {
            "period_start": requested_days[-1].strftime("%Y%m%d"),
            "period_end": requested_days[0].strftime("%Y%m%d"),
            "days": days,
            "trips": sorted(
                (trip for day in days for trip in day["trips"]),
                key=lambda trip: (trip["date"], trip["start_time"]),
                reverse=True,
            ),
            "total_distance": sum(day["total_distance"] or 0 for day in days),
            "total_drive_time_min": sum(day["total_drive_time_min"] or 0 for day in days),
        }
        await self._async_update_fuel_efficiency(vehicle_id)
        # Restore the established contract of sensor.*_day_trip_info after the
        # second request (yesterday): it must continue to represent today.
        await self.hass.async_add_executor_job(
            self.vehicle_manager.update_day_trip_info,
            vehicle_id,
            today.strftime("%Y%m%d"),
        )
        _LOGGER.info(
            "CRETA_TRIP_UPDATED days=%d trips=%d total_distance_km=%.1f",
            len(days),
            len(self.recent_trip_info[vehicle_id]["trips"]),
            self.recent_trip_info[vehicle_id]["total_distance"],
        )
        self.async_set_updated_data(self.data)

    async def _async_update_fuel_efficiency(self, vehicle_id: str) -> None:
        """Estimate km/L from the vehicle's range model over Recorder history.

        Fuel level is an integer, non-linear gauge. A drop around a short trip
        cannot be converted reliably to liters. For Bluelink BR, use only
        pairs captured together in one CCS2 response. Keep the estimate away
        from the tank extremes where reserve/full-gauge behavior is least linear.
        """
        vehicle = self.vehicle_manager.vehicles[vehicle_id]
        registry = er.async_get(self.hass)
        fuel_entity_id = registry.async_get_entity_id(
            "sensor", DOMAIN, f"{DOMAIN}_{vehicle.id}_fuel_level"
        )
        range_entity_id = registry.async_get_entity_id(
            "sensor", DOMAIN, f"{DOMAIN}_{vehicle.id}__fuel_driving_range"
        )
        recent_trip_entity_id = registry.async_get_entity_id(
            "sensor", DOMAIN, f"{DOMAIN}-recent-trip-info-{vehicle.id}"
        )
        is_bluelink_br = type(self.vehicle_manager.api).__name__ == "HyundaiBlueLinkApiBR"
        if not fuel_entity_id or (not is_bluelink_br and not range_entity_id):
            return

        recorder = get_instance(self.hass)
        lookback_days = max(1, recorder.keep_days)
        end = dt_util.utcnow()
        start = end - timedelta(days=lookback_days)
        entity_ids = [fuel_entity_id]
        if not is_bluelink_br:
            entity_ids.append(range_entity_id)
        if recent_trip_entity_id:
            entity_ids.append(recent_trip_entity_id)
        states = await recorder.async_add_executor_job(
            lambda: history.get_significant_states(
                self.hass,
                start,
                entity_ids=entity_ids,
                significant_changes_only=not is_bluelink_br,
                no_attributes=False,
            )
        )

        def numeric(entity_id: str) -> list[tuple[dt.datetime, float]]:
            result = []
            for state in states.get(entity_id, []):
                try:
                    result.append((state.last_updated, float(state.state)))
                except (TypeError, ValueError):
                    continue
            return result

        if is_bluelink_br:
            # The attribute contains both values from one response, even if
            # Recorder writes a different entity later or its value stays fixed.
            samples = {}
            for state in states.get(fuel_entity_id, []):
                if state.last_updated <= start:
                    continue
                captured = state.attributes.get(BLUELINK_FUEL_OBSERVATION)
                if not isinstance(captured, dict):
                    continue
                try:
                    measured_at = dt.datetime.fromisoformat(captured["observed_at"])
                    fuel_percent = float(captured["fuel_percent"])
                    range_km = float(captured["range_km"])
                except (KeyError, TypeError, ValueError):
                    continue
                if measured_at.tzinfo is not None and start <= measured_at <= end:
                    samples[measured_at] = (fuel_percent, range_km)
            pairs = [(at, *values) for at, values in samples.items()]
            fuel_samples_available = range_samples_available = len(pairs)
        else:
            fuel_readings = numeric(fuel_entity_id)
            range_readings = numeric(range_entity_id)
            fuel_samples_available = len(fuel_readings)
            range_samples_available = len(range_readings)
            pairs = []
            for fuel_at, fuel_percent in fuel_readings:
                nearest_range = min(
                    range_readings, key=lambda item: abs(item[0] - fuel_at), default=None
                )
                if nearest_range and abs(nearest_range[0] - fuel_at) <= MAX_EFFICIENCY_SAMPLE_GAP:
                    pairs.append((fuel_at, fuel_percent, nearest_range[1]))
        # /tripinfo returns one day per request and is rate-limited. Each
        # current two-day response is already recorded with full attributes,
        # so merge those retained snapshots instead of issuing one API call
        # per historical day. This automatically follows Recorder retention.
        trips_by_key: dict[tuple[str | None, str | None], dict[str, Any]] = {}
        if recent_trip_entity_id:
            for state in states.get(recent_trip_entity_id, []):
                for trip in state.attributes.get("trips", []):
                    if not isinstance(trip, dict):
                        continue
                    key = (trip.get("date"), trip.get("start_time") or trip.get("started_at"))
                    trips_by_key[key] = dict(trip)
        for trip in self.recent_trip_info[vehicle_id]["trips"]:
            key = (trip.get("date"), trip.get("start_time") or trip.get("started_at"))
            # Keep current objects by reference for the recent-trip sensor.
            # Recorder snapshots remain copied above because they are
            # historical input and must not be mutated.
            trips_by_key[key] = trip
        available_trips = sorted(
            trips_by_key.values(),
            key=lambda trip: (trip.get("date") or "", trip.get("start_time") or ""),
            reverse=True,
        )
        for trip in available_trips:
            # Recorder can retain estimates produced by an older method.
            # Never let those stale values leak back into the dashboard.
            trip.pop("estimated_liters", None)
            trip.pop("estimated_km_per_l", None)
            trip.pop("consumption_source", None)
        observations: list[tuple[dt.datetime, float, float, float]] = []
        for fuel_at, fuel_percent, range_km in pairs:
            if not MIN_EFFICIENCY_FUEL_PERCENT <= fuel_percent <= MAX_EFFICIENCY_FUEL_PERCENT:
                continue
            remaining_liters = fuel_percent * FUEL_TANK_LITERS / 100
            km_per_liter = range_km / remaining_liters
            if not MIN_PLAUSIBLE_KM_PER_L <= km_per_liter <= MAX_PLAUSIBLE_KM_PER_L:
                continue
            observations.append(
                (fuel_at, fuel_percent, range_km, km_per_liter)
            )

        fuel_span = (
            max(item[1] for item in observations) - min(item[1] for item in observations)
            if observations
            else 0.0
        )
        data_sufficient = (
            len(observations) >= MIN_EFFICIENCY_SAMPLES
            and fuel_span >= MIN_EFFICIENCY_FUEL_SPAN_PERCENT
        )
        average = (
            round(median(item[3] for item in observations), 1)
            if data_sufficient
            else None
        )
        modeled_trips: list[tuple[dict[str, Any], float, float]] = []
        if average is not None:
            for trip in self.recent_trip_info[vehicle_id]["trips"]:
                try:
                    distance = float(trip.get("distance") or 0)
                    drive_time = float(trip.get("drive_time_min") or 0)
                    idle_time = float(trip.get("idle_time_min") or 0)
                except (TypeError, ValueError):
                    continue
                total_time = drive_time + idle_time
                if distance <= 0 or drive_time <= 0 or total_time <= 0:
                    continue
                moving_fraction = drive_time / total_time
                modeled_trips.append((trip, distance, moving_fraction))

        # /tripinfo does not report liters. Allocate the fuel implied by the
        # window average across the currently displayed trips according to
        # distance and idle share. The allocation is normalized so their
        # distance-weighted aggregate remains equal to the window estimate.
        if modeled_trips:
            total_distance = sum(item[1] for item in modeled_trips)
            idle_adjusted_distance = sum(
                distance / moving_fraction
                for _trip, distance, moving_fraction in modeled_trips
            )
            moving_efficiency = average * idle_adjusted_distance / total_distance
            for trip, distance, moving_fraction in modeled_trips:
                trip_efficiency = moving_efficiency * moving_fraction
                estimated_liters = distance / trip_efficiency
                trip["estimated_liters"] = round(estimated_liters, 2)
                trip["estimated_km_per_l"] = round(trip_efficiency, 1)
                trip["consumption_source"] = (
                    "modelo calibrado pela média da janela e proporção de marcha lenta"
                )
        recent_info = self.recent_trip_info[vehicle_id]
        available_dates = sorted(
            {
                date
                for date in (
                    *(trip.get("date") for trip in available_trips),
                    recent_info.get("period_start"),
                    recent_info.get("period_end"),
                )
                if date
            }
        )
        self.fuel_efficiency[vehicle_id] = {
            "km_per_l": average,
            "data_sufficient": data_sufficient,
            "tank_liters": FUEL_TANK_LITERS,
            "period_start": available_dates[0] if available_dates else recent_info.get("period_start"),
            "period_end": available_dates[-1] if available_dates else recent_info.get("period_end"),
            "recorder_search_start": start.isoformat(),
            "recorder_search_end": dt_util.utcnow().isoformat(),
            "search_window_days": lookback_days,
            "sample_window_start": (
                min(item[0] for item in observations).isoformat()
                if observations
                else None
            ),
            "sample_window_end": (
                max(item[0] for item in observations).isoformat()
                if observations
                else None
            ),
            "trips_available": len(available_trips),
            "fuel_samples_available": fuel_samples_available,
            "range_samples_available": range_samples_available,
            "samples_used": len(observations),
            "trips_modeled": len(modeled_trips),
            "fuel_span_percent": round(fuel_span, 1),
            "minimum_fuel_percent": MIN_EFFICIENCY_FUEL_PERCENT,
            "maximum_fuel_percent": MAX_EFFICIENCY_FUEL_PERCENT,
            "maximum_sample_gap_minutes": (
                0 if is_bluelink_br else MAX_EFFICIENCY_SAMPLE_GAP.total_seconds() / 60
            ),
            "sample_source": (
                "bluelink_ccs2_snapshot" if is_bluelink_br else "recorder_state_times"
            ),
            "method": (
                "Mediana da autonomia restante ÷ combustível estimado no tanque; "
                "amostras entre 20% e 80%"
            ),
        }
        self.recent_trip_info[vehicle_id]["fuel_efficiency"] = self.fuel_efficiency[vehicle_id]

    def _install_br_client_compatibility(self) -> None:
        """Follow the current Brazilian app device-registration contract.

        The BR backend invalidated the fixed device id used by API 4.26.5
        after the official Android app moved to 1.0.20. Every authenticated
        request then fails with resCode 4002, including the cached status call,
        so all Home Assistant entities become unavailable.

        The current app first registers a local UUID/push token and uses the
        server-issued deviceId on subsequent requests. Intercept only that
        explicit backend response, register once under a lock, update the
        persisted Token object and retry the original request once.
        """
        api = self.vehicle_manager.api
        if type(api).__name__ != "HyundaiBlueLinkApiBR":
            return

        api.ccsp_application_id = BR_CURRENT_APPLICATION_ID
        api.api_headers["User-Agent"] = BR_CURRENT_USER_AGENT
        registration_lock = threading.Lock()
        access_token_refresh_lock = threading.Lock()
        refresh_context = threading.local()
        request_context = threading.local()
        original_request = api.session.request
        original_update_day_trip_info = getattr(api, "update_day_trip_info", None)
        coordinator = self

        # API 4.27.2 moved refresh-token exchange into ApiImplType1, whose
        # generic implementation expects uppercase endpoint attributes and
        # prepends the OAuth token type. HyundaiBlueLinkApiBR still exposes
        # lowercase names and expects the raw token because its authenticated
        # headers add "Bearer" themselves. Bridge that mismatch locally until
        # upstream provides a BR override.
        original_login = getattr(api, "login", None)
        original_refresh_access_token = getattr(api, "refresh_access_token", None)
        refresh_patch_supported = (
            callable(original_login)
            and callable(original_refresh_access_token)
            and hasattr(api, "api_url")
            and hasattr(api, "basic_authorization_header")
            and hasattr(api, "base_url")
        )
        if refresh_patch_supported:
            api.USER_API_URL = api._build_api_url("/user/")
            api.BASIC_AUTHORIZATION = api.basic_authorization_header
            api.BASE_URL = api.base_url

            def _br_refresh_headers(api_self) -> dict[str, str]:
                return {"User-Agent": api_self.api_headers["User-Agent"]}

            api._refresh_access_token_headers = types.MethodType(
                _br_refresh_headers,
                api,
            )

            def _login_without_rate_limit_fallback(api_self, *args, **kwargs):
                del api_self
                rate_limit_message = getattr(
                    refresh_context,
                    "rate_limit_message",
                    None,
                )
                if rate_limit_message:
                    del refresh_context.rate_limit_message
                    raise RateLimitingError(rate_limit_message)
                if (
                    getattr(refresh_context, "refresh_in_progress", False)
                    and len(args) == 3
                    and "otp_handler" not in kwargs
                    and "pin" not in kwargs
                ):
                    username, password, pin = args
                    return original_login(username, password, pin=pin)
                return original_login(*args, **kwargs)

            api.login = types.MethodType(_login_without_rate_limit_fallback, api)

            def _refresh_access_token_br(api_self, token):
                del api_self
                refresh_context.rate_limit_message = None
                refresh_context.refresh_in_progress = True
                try:
                    result = original_refresh_access_token(token)
                finally:
                    refresh_context.refresh_in_progress = False
                access_token = getattr(result, "access_token", None)
                if isinstance(access_token, str) and access_token.startswith("Bearer "):
                    result.access_token = access_token.removeprefix("Bearer ")
                return result

            api.refresh_access_token = types.MethodType(
                _refresh_access_token_br,
                api,
            )

        def _is_invalid_device(response) -> bool:
            if response.status_code not in {400, 401, 403}:
                return False
            try:
                payload = response.json()
            except ValueError:
                return False
            return isinstance(payload, dict) and payload.get("resCode") == "4002"

        def _is_expired_access_token(response, url: str) -> bool:
            """Recognize the BR server-side access-token expiry response."""
            if (
                response.status_code != 401
                or "/user/oauth2/token" in url
                or getattr(refresh_context, "access_token_recovery", False)
            ):
                return False
            try:
                payload = response.json()
            except ValueError:
                return False
            message = str(payload).lower()
            return "token has expired" in message or "token expired" in message

        def _recover_expired_access_token(response, method, url, kwargs):
            """Refresh an unexpectedly expired token and retry one HTTP request."""
            if not _is_expired_access_token(response, url):
                return response

            retry_kwargs = dict(kwargs)
            rejected_headers = dict(retry_kwargs.get("headers") or {})
            rejected_authorization = rejected_headers.get("Authorization")
            with access_token_refresh_lock:
                token = coordinator.vehicle_manager.token
                current_authorization = (
                    f"Bearer {token.access_token}"
                    if token is not None and getattr(token, "access_token", None)
                    else None
                )
                if current_authorization == rejected_authorization:
                    refresh_context.access_token_recovery = True
                    try:
                        refreshed_token = api.refresh_access_token(token)
                    finally:
                        refresh_context.access_token_recovery = False
                    if not getattr(refreshed_token, "access_token", None):
                        raise AuthenticationError(
                            "Brazilian Hyundai token refresh returned no access token"
                        )
                    coordinator.vehicle_manager.token = refreshed_token
                    token = refreshed_token
                    _LOGGER.warning(
                        "CRETA_ACCESS_TOKEN_RECOVERED reason=server_expired; "
                        "retried_request=true"
                    )
                    if hasattr(coordinator, "hass"):
                        coordinator.hass.loop.call_soon_threadsafe(
                            coordinator._save_token_if_changed
                        )

                if token is None or not getattr(token, "access_token", None):
                    raise AuthenticationError(
                        "Brazilian Hyundai access token unavailable after recovery"
                    )

                retry_headers = dict(retry_kwargs.get("headers") or {})
                retry_headers["Authorization"] = f"Bearer {token.access_token}"
                if getattr(token, "device_id", None):
                    retry_headers["ccsp-device-id"] = token.device_id
                retry_kwargs["headers"] = retry_headers
                return original_request(method, url, **retry_kwargs)

        def _refresh_rate_limit_message(response, request_data) -> str | None:
            is_refresh_grant = (
                isinstance(request_data, str)
                and "grant_type=refresh_token" in request_data
            ) or (
                isinstance(request_data, dict)
                and request_data.get("grant_type") == "refresh_token"
            )
            if not is_refresh_grant:
                return None
            try:
                payload = response.json()
            except ValueError:
                return None
            if (
                not isinstance(payload, dict)
                or payload.get("retCode") != "F"
                or payload.get("resCode") != "5091"
            ):
                return None
            return str(payload.get("resMsg") or "Exceeds number of requests")

        def _register_device() -> str:
            headers = dict(api.api_headers)
            headers.update(
                {
                    "Authorization": "",
                    "Stamp": "false",
                    "ccsp-application-id": BR_CURRENT_APPLICATION_ID,
                    "ccsp-device-id": "",
                    "ccsp-service-id": api.ccsp_service_id,
                }
            )
            payload = {
                "uuid": str(uuid.uuid4()),
                "pushRegId": f"dummy-push-{time.time_ns() // 1_000_000}",
                "pushType": "GCM",
            }
            response = original_request(
                "POST",
                api._build_api_url(BR_DEVICE_REGISTRATION_PATH),
                headers=headers,
                json=payload,
            )
            response.raise_for_status()
            result = response.json()
            device_id = (
                result.get("resMsg", {}).get("deviceId")
                if isinstance(result, dict)
                and isinstance(result.get("resMsg"), dict)
                else None
            )
            if (
                not isinstance(result, dict)
                or result.get("retCode") != "S"
                or not device_id
            ):
                raise RuntimeError(
                    "Brazilian Hyundai device registration returned no deviceId"
                )
            return device_id

        def _request_with_device_recovery(session_self, method, url, **kwargs):
            del session_self
            response = original_request(method, url, **kwargs)
            if refresh_patch_supported:
                rate_limit_message = _refresh_rate_limit_message(
                    response,
                    kwargs.get("data"),
                )
                if rate_limit_message:
                    refresh_context.rate_limit_message = rate_limit_message
            response = _recover_expired_access_token(
                response,
                method,
                url,
                kwargs,
            )
            if (
                BR_DEVICE_REGISTRATION_PATH in url
                or not _is_invalid_device(response)
            ):
                final_response = response
            else:
                headers = dict(kwargs.get("headers") or {})
                rejected_device_id = headers.get("ccsp-device-id")
                with registration_lock:
                    token = coordinator.vehicle_manager.token
                    if token is None:
                        final_response = response
                    else:
                        if token.device_id and token.device_id != rejected_device_id:
                            device_id = token.device_id
                        else:
                            device_id = _register_device()
                            token.device_id = device_id
                            _LOGGER.warning(
                                "CRETA_DEVICE_ID_RECOVERED res_code=4002; "
                                "registered current Bluelink client"
                            )
                            if hasattr(coordinator, "hass"):
                                coordinator.hass.loop.call_soon_threadsafe(
                                    coordinator._save_token_if_changed
                                )

                        retry_kwargs = dict(kwargs)
                        headers["ccsp-application-id"] = BR_CURRENT_APPLICATION_ID
                        headers["ccsp-device-id"] = device_id
                        retry_kwargs["headers"] = headers
                        if isinstance(retry_kwargs.get("json"), dict):
                            request_payload = dict(retry_kwargs["json"])
                            for key in ("deviceId", "deviceID"):
                                if key in request_payload:
                                    request_payload[key] = device_id
                            retry_kwargs["json"] = request_payload
                        final_response = original_request(method, url, **retry_kwargs)

            request_context.provider_denied = final_response.status_code == 403

            is_wake_request = (
                str(method).upper() == "GET"
                and url.rstrip("/").endswith("/ccs2/carstatus")
            )
            if not is_wake_request or final_response.status_code >= 400:
                return final_response

            # O endpoint de wake pode responder HTTP 200 com uma falha no
            # envelope Bluelink. O upstream verificava apenas o HTTP e tratava
            # essa rejeição funcional como aceite, levando a 25 segundos de
            # espera e ao diagnóstico enganoso de veículo sem resposta.
            try:
                wake_payload = final_response.json()
            except ValueError as err:
                raise APIError(
                    "Brazilian Hyundai wake endpoint returned invalid JSON"
                ) from err
            ret_code = (
                str(wake_payload.get("retCode", "missing"))[:16]
                if isinstance(wake_payload, dict)
                else "invalid"
            )
            res_code = (
                str(wake_payload.get("resCode", "missing"))[:16]
                if isinstance(wake_payload, dict)
                else "invalid"
            )
            if ret_code != "S" or res_code != "0000":
                raise APIError(
                    "Brazilian Hyundai wake rejected by /ccs2/carstatus "
                    f"(retCode={ret_code}, resCode={res_code})"
                )
            _LOGGER.info(
                "CRETA_WAKE_ACCEPTED endpoint=/ccs2/carstatus res_code=%s",
                res_code,
            )
            return final_response

        api.session.request = types.MethodType(
            _request_with_device_recovery, api.session
        )
        if callable(original_update_day_trip_info):

            def _update_day_trip_info_with_failure_propagation(
                api_self, token, vehicle, yyyymmdd_string
            ):
                del api_self
                request_context.provider_denied = False
                result = original_update_day_trip_info(
                    token,
                    vehicle,
                    yyyymmdd_string,
                )
                if getattr(request_context, "provider_denied", False):
                    raise RateLimitingError(
                        "Bluelink provider denied trip history request (HTTP 403)"
                    )
                return result

            api.update_day_trip_info = types.MethodType(
                _update_day_trip_info_with_failure_propagation,
                api,
            )

    def _install_br_parser_compatibility(self) -> None:
        """Preserve local BR parsing compatibility on top of API 4.26.5.

        API 4.26.5 natively handles the Creta's CCS2 endpoint, parser, wake and
        UTC timestamp. The remaining local workaround is intentionally narrow:
        tolerate the intermittent invalid DTE unit and preserve the historical
        fuel-range entity alias used by this installation.
        """
        api = self.vehicle_manager.api
        if type(api).__name__ != "HyundaiBlueLinkApiBR":
            return
        original = type(api)._update_vehicle_properties_ccs2

        def _parse_ccs2(api_self, vehicle, state):
            parser_state = copy.deepcopy(state)
            previous_updated_at = getattr(vehicle, "last_updated_at", None)
            fuel_system = parser_state.get("Drivetrain", {}).get("FuelSystem", {})
            dte = fuel_system.get("DTE", {})
            if dte.get("Unit") not in (0, 1, None):
                _LOGGER.warning(
                    "CRETA_DATA_ANOMALY invalid_dte_unit=%s normalized_to=km",
                    dte["Unit"],
                )
                dte["Unit"] = 1
            reservation = parser_state.get("Green", {}).get("Reservation", {})
            off_peak = reservation.get("OffPeakTime")
            if off_peak == {"Mode": 1}:
                # BR ICE vehicles expose this reserved stub. Treating it as a
                # real EV schedule creates phantom 00:00 time entities and a
                # warning on every poll in API 4.26.5.
                reservation.pop("OffPeakTime")
            original(api_self, vehicle, parser_state)
            reported_updated_at = getattr(vehicle, "last_updated_at", None)
            normalized_updated_at = self._normalize_br_vehicle_timestamp(
                reported_updated_at,
                api_self.data_timezone,
            )
            if reported_updated_at is None:
                normalized_updated_at = self._normalize_br_vehicle_timestamp(
                    previous_updated_at,
                    api_self.data_timezone,
                )
            elif normalized_updated_at is None:
                normalized_updated_at = self._normalize_br_vehicle_timestamp(
                    previous_updated_at,
                    api_self.data_timezone,
                )
                _LOGGER.warning(
                    "CRETA_DATA_ANOMALY future_vehicle_timestamp_rejected"
                )
            elif normalized_updated_at != reported_updated_at:
                _LOGGER.warning(
                    "CRETA_DATA_ANOMALY future_vehicle_timestamp_corrected"
                )
            # The upstream property setter is monotonic and would retain the
            # already-shifted future value. This compatibility wrapper owns the
            # correction and must therefore replace the parsed backing value.
            vehicle._last_updated_at = normalized_updated_at
            # BR sends Location.TimeStamp in the same UTC wall clock used by
            # Vehicle.Date. ApiImplType1 currently labels the components with
            # the regional timezone, shifting this entity three hours into the
            # future when Home Assistant serializes it as UTC.
            location = parser_state.get("Location", {})
            timestamp = location.get("TimeStamp")
            coordinates = location.get("GeoCoord", {})
            if timestamp and all(
                timestamp.get(key) is not None
                for key in ("Year", "Mon", "Day", "Hour", "Min", "Sec")
            ):
                try:
                    location_updated_at = dt.datetime(
                        year=int(timestamp["Year"]),
                        month=int(timestamp["Mon"]),
                        day=int(timestamp["Day"]),
                        hour=int(timestamp["Hour"]),
                        minute=int(timestamp["Min"]),
                        second=int(timestamp["Sec"]),
                        tzinfo=dt.UTC,
                    )
                    vehicle.location = (
                        coordinates.get("Latitude"),
                        coordinates.get("Longitude"),
                        location_updated_at,
                    )
                except (TypeError, ValueError):
                    _LOGGER.warning(
                        "CRETA_DATA_ANOMALY invalid_location_timestamp"
                    )
            if vehicle.total_driving_range is not None:
                vehicle.fuel_driving_range = (
                    vehicle.total_driving_range,
                    vehicle.total_driving_range_unit,
                )
            # Use the response Date and know that the two inputs were present
            # in this payload. The public range entity keeps its original value.
            vehicle._bluelink_fuel_observation = (
                HyundaiKiaConnectDataUpdateCoordinator._bluelink_fuel_observation(
                    parser_state.get("Date"),
                    fuel_system.get("FuelLevel"),
                    vehicle,
                    api_self.data_timezone,
                )
                if dte.get("Total") is not None
                else None
            )
        api._update_vehicle_properties_ccs2 = types.MethodType(_parse_ccs2, api)

    @staticmethod
    def _bluelink_fuel_observation(
        source_date: str | None,
        fuel_level: Any,
        vehicle: Vehicle,
        data_timezone: dt.tzinfo,
    ) -> dict[str, str | float] | None:
        """Capture one complete CCS2 fuel and range observation."""
        distance = vehicle.total_driving_range
        unit = vehicle.total_driving_range_unit
        if (
            distance is None
            or unit not in ("km", "mi")
            or not isinstance(source_date, str)
            or isinstance(fuel_level, bool)
        ):
            return None
        try:
            measured_at = parse_datetime(source_date, dt.UTC)
            fuel_percent = float(fuel_level)
        except (TypeError, ValueError):
            return None
        measured_at = HyundaiKiaConnectDataUpdateCoordinator._normalize_br_vehicle_timestamp(
            measured_at, data_timezone, dt_util.utcnow()
        )
        if measured_at is None or not 0 <= fuel_percent <= 100 or not math.isfinite(distance):
            return None
        return {
            "observed_at": measured_at.isoformat(),
            "fuel_percent": fuel_percent,
            "range_km": DistanceConverter.convert(distance, unit, UnitOfLength.KILOMETERS),
        }

    async def async_check_and_refresh_token(self) -> None:
        """Refresh token if needed via library."""
        await self.hass.async_add_executor_job(
            self.vehicle_manager.check_and_refresh_token
        )
        await self._async_save_token()
        self._sync_vehicle_enabled_states()

    def _sync_vehicle_enabled_states(self) -> None:
        """Stop polling vehicles whose device the user disabled in HA."""
        assert self.config_entry is not None
        # Import lazily so the coordinator remains loadable in minimal tests.
        from homeassistant.helpers import device_registry as dr

        registry = dr.async_get(self.hass)
        for vehicle_id, vehicle in self.vehicle_manager.vehicles.items():
            identifiers = {(DOMAIN, vehicle_id)}
            if vehicle.VIN:
                identifiers.add((DOMAIN, f"vin:{vehicle.VIN}"))
            devices = registry.async_get_devices(
                identifiers=identifiers, config_entry_id=self.config_entry.entry_id
            )
            if any(device.disabled for device in devices):
                self.vehicle_manager.disable_vehicle(vehicle_id)
            else:
                self.vehicle_manager.enable_vehicle(vehicle_id)

    async def async_await_action_and_refresh(self, vehicle_id, action_id):
        action_status = None
        try:
            await asyncio.sleep(5)
            action_status = await self.hass.async_add_executor_job(
                self.vehicle_manager.check_action_status,
                vehicle_id,
                action_id,
                True,
                60,
            )
        except RateLimitingError:
            HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
            raise
        finally:
            if HyundaiKiaConnectDataUpdateCoordinator._br_rate_limit_remaining_seconds(
                self
            ):
                self.async_set_updated_data(self.data)
            else:
                await self.async_refresh()
        return action_status

    async def async_await_action_and_force_refresh(
        self, vehicle_id: str, action_id: str
    ) -> None:
        """Wait for action then force refresh to get fresh vehicle data.

        Used after setting charge limits because the soft refresh (cmm/gvi)
        does not return targetSOC for some vehicles. A force refresh (rems/rvs)
        ensures the fresh charge limits are read back immediately.

        Uses async_set_updated_data instead of async_refresh to avoid a
        redundant cmm/gvi API call — the force refresh already updates the
        vehicle objects in-place (rems/rvs + cmm/gvi), so we just need to
        notify HA entities to re-read their state.
        """
        confirmation_rate_limited = False
        action_status = None
        try:
            await asyncio.sleep(5)
            action_status = await self.hass.async_add_executor_job(
                self.vehicle_manager.check_action_status,
                vehicle_id,
                action_id,
                True,
                60,
            )
        except RateLimitingError:
            confirmation_rate_limited = True
            HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
            raise
        finally:
            if confirmation_rate_limited:
                _LOGGER.warning(
                    "CRETA_ACTION_CONFIRMATION_RATE_LIMITED "
                    "refresh_suppressed=true"
                )
            else:
                async with self._force_refresh_lock:
                    try:
                        async with self._cache_refresh_lock:
                            await self.hass.async_add_executor_job(
                                self.vehicle_manager.force_refresh_vehicle_state,
                                vehicle_id,
                            )
                    except RateLimitingError:
                        HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(
                            self
                        )
                        _LOGGER.warning(
                            "CRETA_ACTION_CONFIRMATION_RATE_LIMITED "
                            "refresh_suppressed=true"
                        )
                    except Exception:
                        _LOGGER.exception("Force refresh after call failed")
            self.async_set_updated_data(self.data)
        return action_status

    async def _async_send_action(
        self,
        vehicle_id: str,
        action_fn: Callable[[], Any],
        error_label: str,
        *,
        force_refresh: bool = False,
        raise_confirmation_error: bool = False,
        status_command: str | None = None,
    ) -> None:
        """Send a vehicle action, wait for completion, and refresh data.

        Serializes actions with a lock to prevent DuplicateRequestError
        from the Hyundai API when commands overlap. If another action is
        already in progress, raises HomeAssistantError immediately so
        the user gets a clear message instead of a mysterious long wait.
        """
        requested_at = dt_util.utcnow()
        if status_command:
            self._set_remote_command_status(
                vehicle_id,
                "requesting",
                command=status_command,
                requested_at=requested_at.isoformat(),
                submitted_at=None,
                accepted_at=None,
                failed_at=None,
                failure_stage=None,
                error_type=None,
                reason=None,
                result_stage="preflight",
            )
            _LOGGER.info(
                "CRETA_REMOTE_COMMAND_REQUESTED command=%s",
                status_command,
            )

        try:
            HyundaiKiaConnectDataUpdateCoordinator._raise_if_br_rate_limited(self)
        except Exception as err:
            if status_command:
                self._set_remote_command_failure(
                    vehicle_id,
                    status_command,
                    "preflight",
                    err,
                )
            raise
        if self._action_lock.locked():
            _LOGGER.warning(
                "Vehicle action '%s' rejected: another action is already in progress",
                error_label,
            )
            err = HomeAssistantError(
                "Another vehicle action is in progress. "
                "Please wait for it to complete and try again."
            )
            if status_command:
                self._set_remote_command_failure(
                    vehicle_id,
                    status_command,
                    "local_concurrency",
                    err,
                )
            raise err
        async with self._action_lock:
            try:
                await self.async_check_and_refresh_token()
                action_id = await self.hass.async_add_executor_job(action_fn)
            except UnsupportedControlError as err:
                action_error = HomeAssistantError(
                    f"Vehicle does not support this action: {err}"
                )
                if status_command:
                    self._set_remote_command_failure(
                        vehicle_id,
                        status_command,
                        "request",
                        action_error,
                    )
                raise action_error from err
            except RateLimitingError as err:
                HyundaiKiaConnectDataUpdateCoordinator._record_br_rate_limit(self)
                action_error = HomeAssistantError(
                    "Bluelink rate limit reached; vehicle action paused"
                )
                if status_command:
                    self._set_remote_command_failure(
                        vehicle_id,
                        status_command,
                        "request",
                        action_error,
                    )
                raise action_error from err
            except Exception as err:
                provider_reason = self._remote_command_error_summary(err)
                action_error = HomeAssistantError(
                    f"Failed to {error_label}: {provider_reason}"
                )
                if status_command:
                    self._set_remote_command_failure(
                        vehicle_id,
                        status_command,
                        "request",
                        action_error,
                    )
                raise action_error from err

            if status_command:
                self._set_remote_command_status(
                    vehicle_id,
                    "requesting",
                    command=status_command,
                    submitted_at=dt_util.utcnow().isoformat(),
                    failure_stage=None,
                    error_type=None,
                    reason=None,
                    result_stage="awaiting_confirmation",
                )
            try:
                if force_refresh:
                    confirmation_status = (
                        await self.async_await_action_and_force_refresh(
                            vehicle_id, action_id
                        )
                    )
                else:
                    confirmation_status = await self.async_await_action_and_refresh(
                        vehicle_id, action_id
                    )
            except Exception as err:
                _LOGGER.exception(
                    "Action '%s' was sent but confirmation polling failed",
                    error_label,
                )
                if status_command:
                    self._set_remote_command_failure(
                        vehicle_id,
                        status_command,
                        "confirmation",
                        err,
                    )
                if raise_confirmation_error or status_command:
                    raise HomeAssistantError(
                        f"Vehicle accepted the {error_label} request, but "
                        "confirmation polling failed."
                    ) from err
            if (
                status_command
                and confirmation_status is not ORDER_STATUS.SUCCESS
            ):
                provider_status = (
                    confirmation_status.value
                    if isinstance(confirmation_status, ORDER_STATUS)
                    else "UNKNOWN"
                )
                err = HomeAssistantError(
                    "Bluelink returned final command status " + provider_status
                )
                self._set_remote_command_failure(
                    vehicle_id,
                    status_command,
                    "confirmation_result",
                    err,
                )
                raise err
            if status_command:
                self._set_remote_command_status(
                    vehicle_id,
                    "accepted",
                    command=status_command,
                    accepted_at=dt_util.utcnow().isoformat(),
                    failed_at=None,
                    failure_stage=None,
                    error_type=None,
                    reason=None,
                    result_stage="confirmed",
                )
                _LOGGER.info(
                    "CRETA_REMOTE_COMMAND_CONFIRMED command=%s",
                    status_command,
                )
            return action_id

    def _set_remote_command_status(
        self, vehicle_id: str, state: str, **attributes: Any
    ) -> None:
        """Publish non-sensitive feedback for a remote vehicle command."""
        previous = self.remote_command_status.get(vehicle_id, {})
        self.remote_command_status[vehicle_id] = {
            **previous,
            "state": state,
            "updated_at": dt_util.utcnow().isoformat(),
            **attributes,
        }
        self.async_set_updated_data(self.data)

    @staticmethod
    def _remote_command_error_summary(err: Exception) -> str:
        """Return a bounded, non-sensitive reason for UI notifications."""
        value = " ".join(str(err).split()) or type(err).__name__
        response = getattr(err, "response", None)
        if response is not None:
            try:
                payload = response.json()
            except (TypeError, ValueError):
                payload = None
            if isinstance(payload, dict):
                provider_parts = []
                for key in ("retCode", "resCode", "resMsg"):
                    raw = payload.get(key)
                    if isinstance(raw, (str, int, float, bool)):
                        provider_parts.append(f"{key}={raw}")
                if provider_parts:
                    value = f"{value}; provider: {', '.join(provider_parts)}"
        value = re.sub(
            r"\b[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\b",
            "<id>",
            value,
        )
        value = re.sub(r"\b[A-Za-z0-9_-]{48,}\b", "<redacted>", value)
        return value[:REMOTE_COMMAND_ERROR_MAX_LENGTH]

    def _set_remote_command_failure(
        self,
        vehicle_id: str,
        command: str,
        stage: str,
        err: Exception,
    ) -> None:
        """Publish a final failure without exposing provider identifiers."""
        self._set_remote_command_status(
            vehicle_id,
            "failed",
            command=command,
            failed_at=dt_util.utcnow().isoformat(),
            failure_stage=stage,
            error_type=type(err).__name__,
            reason=self._remote_command_error_summary(err),
            result_stage="failed",
        )
        _LOGGER.warning(
            "CRETA_REMOTE_COMMAND_FAILED command=%s stage=%s error_type=%s",
            command,
            stage,
            type(err).__name__,
        )

    async def async_lock_vehicle(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.lock(vehicle_id),
            "lock vehicle",
            status_command="lock",
        )

    async def async_unlock_vehicle(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.unlock(vehicle_id),
            "unlock vehicle",
            status_command="unlock",
        )

    async def async_open_charge_port(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.open_charge_port(vehicle_id),
            "open charge port",
        )

    async def async_close_charge_port(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.close_charge_port(vehicle_id),
            "close charge port",
        )

    async def async_start_climate_default(self, vehicle_id: str) -> None:
        """Start climate with default options (API fills sensible defaults)."""
        await self.async_start_climate(vehicle_id, ClimateRequestOptions())

    async def async_start_climate(
        self, vehicle_id: str, climate_options: ClimateRequestOptions
    ) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.start_climate(vehicle_id, climate_options),
            "start climate",
            status_command="climate_on",
        )

    async def async_stop_climate(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.stop_climate(vehicle_id),
            "stop climate",
            status_command="climate_off",
        )

    async def async_start_charge(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.start_charge(vehicle_id),
            "start charge",
        )

    async def async_stop_charge(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.stop_charge(vehicle_id),
            "stop charge",
        )

    async def async_set_charge_limits(self, vehicle_id: str, ac: int, dc: int) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_charge_limits(vehicle_id, ac, dc),
            "set charge limits",
        )

    async def async_set_charging_current(self, vehicle_id: str, level: int) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_charging_current(vehicle_id, level),
            "set charging current",
        )

    async def async_set_charge_alarm_before(
        self, vehicle_id: str, minutes: int, enabled: bool
    ) -> None:
        """Toggle one charge-complete alarm offset, preserving the others.

        The offsets are independent flags, not a radio preset (kia_uvo#1909);
        an unknown sibling flag (= None) is sent as off.
        """
        vehicle = self.vehicle_manager.vehicles[vehicle_id]
        flags = {
            10: bool(vehicle.ev_charge_complete_alarm_before_10min),
            20: bool(vehicle.ev_charge_complete_alarm_before_20min),
            30: bool(vehicle.ev_charge_complete_alarm_before_30min),
        }
        flags[minutes] = enabled
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_charge_alarm(
                vehicle_id, flags[10], flags[20], flags[30]
            ),
            "set charge alarm",
        )

    async def async_schedule_charging_and_climate(
        self, vehicle_id: str, schedule_options: ScheduleChargingClimateRequestOptions
    ) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.schedule_charging_and_climate(
                vehicle_id, schedule_options
            ),
            "schedule charging and climate",
        )

    def _build_schedule_options_from_vehicle(
        self, vehicle: Vehicle
    ) -> ScheduleChargingClimateRequestOptions:
        """Build schedule options from current vehicle state for partial updates."""
        return ScheduleChargingClimateRequestOptions(
            first_departure=ScheduleChargingClimateRequestOptions.DepartureOptions(
                enabled=vehicle.ev_first_departure_enabled or False,
                days=vehicle.ev_first_departure_days or [0],
                time=vehicle.ev_first_departure_time or dt.time(),
            ),
            second_departure=ScheduleChargingClimateRequestOptions.DepartureOptions(
                enabled=vehicle.ev_second_departure_enabled or False,
                days=vehicle.ev_second_departure_days or [0],
                time=vehicle.ev_second_departure_time or dt.time(),
            ),
            charging_enabled=vehicle.ev_schedule_charge_enabled or False,
            off_peak_start_time=vehicle.ev_off_peak_start_time or dt.time(),
            off_peak_end_time=vehicle.ev_off_peak_end_time or dt.time(),
            off_peak_charge_only_enabled=vehicle.ev_off_peak_charge_only_enabled
            or False,
            climate_enabled=vehicle.ev_first_departure_climate_enabled or False,
            temperature=vehicle.ev_first_departure_climate_temperature or 21.0,
            defrost=vehicle.ev_first_departure_climate_defrost or False,
        )

    async def async_set_schedule_charge_enabled(
        self, vehicle_id: str, enabled: bool
    ) -> None:
        """Toggle scheduled charging on/off."""
        # Charge scope only: any climate field set makes the flat path emit
        # its /hvac request (#2100).
        options = ScheduleChargingClimateRequestOptions(charging_enabled=enabled)
        await self.async_schedule_charging_and_climate(vehicle_id, options)

    async def async_set_off_peak_charge_only_enabled(
        self, vehicle_id: str, enabled: bool
    ) -> None:
        """Toggle off-peak charge only on/off."""
        options = ScheduleChargingClimateRequestOptions(
            off_peak_charge_only_enabled=enabled
        )
        await self.async_schedule_charging_and_climate(vehicle_id, options)

    async def async_set_off_peak_charging(
        self,
        vehicle_id: str,
        *,
        mode: OffPeakChargingMode | None = None,
        start: dt.time | None = None,
        end: dt.time | None = None,
    ) -> None:
        """Set the off-peak charging schedule mode and/or window.

        ``mode`` maps to the (charging_enabled, off_peak_charge_only_enabled)
        pair the API expects: ``OFF`` disables scheduled charging, ``TIME``
        charges only during the off-peak window (time priority), ``TARGET``
        prefers off-peak tariffs but continues past the window to reach the
        target SoC (target priority). ``mode=None`` preserves the current mode
        and only adjusts the window, used by the time entities. Departures
        and climate are sent as None: the library's "leave unchanged" fill
        keeps the flat CCS2 path from emitting its /hvac request, which
        rebuilt from cached defaults turned departure 1 off (#2100).
        """
        vehicle = self.vehicle_manager.vehicles[vehicle_id]
        charging_enabled: bool | None
        off_peak_charge_only: bool | None
        if mode is OffPeakChargingMode.OFF:
            charging_enabled, off_peak_charge_only = False, False
        elif mode is OffPeakChargingMode.TIME:
            charging_enabled, off_peak_charge_only = True, True
        elif mode is OffPeakChargingMode.TARGET:
            charging_enabled, off_peak_charge_only = True, False
        else:
            charging_enabled = vehicle.ev_schedule_charge_enabled
            off_peak_charge_only = vehicle.ev_off_peak_charge_only_enabled
        options = ScheduleChargingClimateRequestOptions(
            first_departure=None,
            second_departure=None,
            charging_enabled=charging_enabled,
            off_peak_start_time=(
                start if start is not None else vehicle.ev_off_peak_start_time
            ),
            off_peak_end_time=(
                end if end is not None else vehicle.ev_off_peak_end_time
            ),
            off_peak_charge_only_enabled=off_peak_charge_only,
        )
        await self.async_schedule_charging_and_climate(vehicle_id, options)

    def _clear_charge_scope(
        self, options: ScheduleChargingClimateRequestOptions
    ) -> None:
        """Release the charge scope so the flat path skips its endpoint."""
        options.charging_enabled = None
        options.off_peak_start_time = None
        options.off_peak_end_time = None
        options.off_peak_charge_only_enabled = None

    async def async_set_departure_enabled(
        self, vehicle_id: str, departure_num: int, enabled: bool
    ) -> None:
        """Toggle a departure schedule on/off."""
        vehicle = self.vehicle_manager.vehicles[vehicle_id]
        options = self._build_schedule_options_from_vehicle(vehicle)
        departure = (
            options.first_departure if departure_num == 1 else options.second_departure
        )
        if departure is not None:
            departure.enabled = enabled
        # reservFlag (charging_enabled) must be 1 for departure slots to take
        # effect. Force it only when enabling from a car-reported off state;
        # otherwise leave the charge scope unchanged: its re-send is rejected
        # as a duplicate before the hvac write lands (#1764).
        if enabled and not vehicle.ev_schedule_charge_enabled:
            options.charging_enabled = True
        else:
            self._clear_charge_scope(options)
        await self.async_schedule_charging_and_climate(vehicle_id, options)

    async def async_set_departure_climate_enabled(
        self, vehicle_id: str, departure_num: int, enabled: bool
    ) -> None:
        """Toggle departure climate on/off."""
        vehicle = self.vehicle_manager.vehicles[vehicle_id]
        options = self._build_schedule_options_from_vehicle(vehicle)
        options.climate_enabled = enabled
        # A climate toggle never changes charging state, and the re-sent
        # charge scope is rejected as a duplicate before the hvac write (#1764).
        self._clear_charge_scope(options)
        await self.async_schedule_charging_and_climate(vehicle_id, options)

    async def async_set_departure_defrost(
        self, vehicle_id: str, departure_num: int, enabled: bool
    ) -> None:
        """Toggle departure defrost on/off."""
        vehicle = self.vehicle_manager.vehicles[vehicle_id]
        options = self._build_schedule_options_from_vehicle(vehicle)
        options.defrost = enabled
        self._clear_charge_scope(options)
        await self.async_schedule_charging_and_climate(vehicle_id, options)

    async def async_start_hazard_lights(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.start_hazard_lights(vehicle_id),
            "start hazard lights",
        )

    async def async_start_hazard_lights_and_horn(self, vehicle_id: str) -> None:
        now = dt_util.utcnow()
        previous = self._last_remote_locate_at.get(vehicle_id)
        if previous and (now - previous).total_seconds() < REMOTE_LOCATE_MIN_INTERVAL_S:
            remaining = max(
                1,
                round(
                    REMOTE_LOCATE_MIN_INTERVAL_S - (now - previous).total_seconds()
                ),
            )
            self._set_remote_command_status(
                vehicle_id,
                "cooldown",
                command="hazard_lights_and_horn",
                duration_seconds=30,
                retry_after_seconds=remaining,
                failure_stage="local_rate_limit",
            )
            _LOGGER.warning(
                "CRETA_REMOTE_LOCATE_FAILED stage=local_rate_limit retry_after_s=%d",
                remaining,
            )
            raise HomeAssistantError(
                f"Vehicle locate was requested recently. Try again in {remaining}s."
            )

        self._last_remote_locate_at[vehicle_id] = now
        self._set_remote_command_status(
            vehicle_id,
            "requesting",
            command="hazard_lights_and_horn",
            duration_seconds=30,
            requested_at=now.isoformat(),
            retry_after_seconds=None,
            failure_stage=None,
        )
        _LOGGER.info("CRETA_REMOTE_LOCATE_REQUESTED command=hazard_lights_and_horn")
        try:
            await self._async_send_action(
                vehicle_id,
                lambda: self.vehicle_manager.start_hazard_lights_and_horn(vehicle_id),
                "start hazard lights and horn",
                raise_confirmation_error=True,
                status_command="hazard_lights_and_horn",
            )
        except Exception:
            _LOGGER.exception(
                "CRETA_REMOTE_LOCATE_FAILED stage=request_or_confirmation"
            )
            raise

        _LOGGER.info("CRETA_REMOTE_LOCATE_ACCEPTED command=hazard_lights_and_horn")

    async def async_start_valet_mode(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.start_valet_mode(vehicle_id),
            "start valet mode",
        )

    async def async_stop_valet_mode(self, vehicle_id: str) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.stop_valet_mode(vehicle_id),
            "stop valet mode",
        )

    async def async_set_v2l_limit(self, vehicle_id: str, limit: int) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_vehicle_to_load_discharge_limit(
                vehicle_id, limit
            ),
            "set V2L limit",
        )

    async def async_set_windows(
        self, vehicle_id: str, windowOptions: WindowRequestOptions
    ) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_windows_state(vehicle_id, windowOptions),
            "set windows",
        )

    async def async_set_navigation(
        self, vehicle_id: str, poi_list: list[POIInfo]
    ) -> None:
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_navigation(vehicle_id, poi_list),
            "set navigation",
        )

    async def async_open_all_windows(self, vehicle_id: str) -> None:
        options = WindowRequestOptions(
            front_left=WINDOW_STATE.OPEN,
            front_right=WINDOW_STATE.OPEN,
            back_left=WINDOW_STATE.OPEN,
            back_right=WINDOW_STATE.OPEN,
        )
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_windows_state(vehicle_id, options),
            "open all windows",
        )

    async def async_close_all_windows(self, vehicle_id: str) -> None:
        options = WindowRequestOptions(
            front_left=WINDOW_STATE.CLOSED,
            front_right=WINDOW_STATE.CLOSED,
            back_left=WINDOW_STATE.CLOSED,
            back_right=WINDOW_STATE.CLOSED,
        )
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_windows_state(vehicle_id, options),
            "close all windows",
        )

    async def async_vent_all_windows(self, vehicle_id: str) -> None:
        options = WindowRequestOptions(
            front_left=WINDOW_STATE.VENTILATION,
            front_right=WINDOW_STATE.VENTILATION,
            back_left=WINDOW_STATE.VENTILATION,
            back_right=WINDOW_STATE.VENTILATION,
        )
        await self._async_send_action(
            vehicle_id,
            lambda: self.vehicle_manager.set_windows_state(vehicle_id, options),
            "vent all windows",
        )

    async def async_start_push(self, vehicle_id: str) -> None:
        """Start push for a vehicle.

        Registered callbacks must be in place before the transport
        connects, so initial events are not missed. The per-car tri-state
        gate lives on VehicleManager.start_push; regions whose API
        implements no push contract skip silently.
        """
        if not self.is_push_enabled:
            return
        async with self._push_lifecycle_lock:
            if self._push_stopping:
                return
            try:
                self.vehicle_manager.set_push_status_callback(self._push_status_callback)
                self.vehicle_manager.set_push_connection_change_callback(
                    self._push_connection_callback
                )
                started = await self.hass.async_add_executor_job(
                    self.vehicle_manager.start_push, vehicle_id
                )
                if started:
                    _LOGGER.debug("%s - Push started for vehicle %s", DOMAIN, vehicle_id)
                else:
                    _LOGGER.debug(
                        "%s - Push not started for %s (per-car or region gate)",
                        DOMAIN,
                        vehicle_id,
                    )
            except NotImplementedError:
                _LOGGER.debug(
                    "%s - Push contract absent on %s, skipping",
                    DOMAIN,
                    type(self.vehicle_manager.api).__name__,
                )
                return
            except Exception as ex:
                _LOGGER.warning("%s - Push start failed for %s: %s", DOMAIN, vehicle_id, ex)

    async def async_stop_push(self) -> None:
        """Stop push and detach both callbacks."""
        if not self.is_push_enabled or self._push_stopping:
            return
        self._push_stopping = True
        async with self._push_lifecycle_lock:
            if self._push_refresh_task is not None and not self._push_refresh_task.done():
                self._push_refresh_task.cancel()
                await asyncio.gather(self._push_refresh_task, return_exceptions=True)
            self.vehicle_manager.set_push_status_callback(None)
            self.vehicle_manager.set_push_connection_change_callback(None)
            try:
                await self.hass.async_add_executor_job(self.vehicle_manager.stop_push)
            except Exception as ex:
                _LOGGER.debug("%s - Push stop error (may be harmless): %s", DOMAIN, ex)

    @property
    def is_push_connected(self) -> bool:
        """Whether the push transport is connected."""
        return bool(self.vehicle_manager.is_push_connected)

    @property
    def is_push_enabled(self) -> bool:
        """Whether push is enabled in options."""
        return self._push_enabled

    def _push_status_callback(self, vehicle_id: str, topic_type: str) -> None:
        """Bridged from the transport thread on CarStatus deliveries.

        Schedules a force refresh (throttled, see _schedule_push_refresh)
        so the status entities update without waiting for the next poll.
        """
        _LOGGER.debug(
            "%s - Push status update for %s, type=%s, scheduling refresh",
            DOMAIN,
            vehicle_id,
            topic_type,
        )
        self.hass.loop.call_soon_threadsafe(self._schedule_push_refresh, vehicle_id)

    def _schedule_push_refresh(self, vehicle_id: str) -> None:
        """Schedule a force refresh for a vehicle on the HA event loop.

        Throttled against the car's own last_scanned_at: bursty CarStatus
        pushes overlapping the poll cycle trigger server-side 400-004
        duplicate-request errors. A skipped refresh is harmless: the
        next push or poll converges state.
        """
        if not self.is_push_enabled or self._push_stopping:
            return
        if self._force_refresh_lock.locked() or (
            self._push_refresh_task is not None and not self._push_refresh_task.done()
        ):
            return
        vehicle = self.vehicle_manager.vehicles.get(vehicle_id)
        if vehicle is None:
            _LOGGER.debug(
                "%s - Push refresh skipped for unknown vehicle %s", DOMAIN, vehicle_id
            )
            return
        if vehicle.last_scanned_at is not None and dt.datetime.now(
            dt.UTC
        ) - vehicle.last_scanned_at < dt.timedelta(seconds=PUSH_REFRESH_THROTTLE_S):
            _LOGGER.debug(
                "%s - Push refresh skipped (throttled, last scan %ss ago)",
                DOMAIN,
                vehicle.last_scanned_at,
            )
            return
        self._push_refresh_task = self.hass.async_create_task(
            self.async_force_refresh_vehicle(vehicle_id)
        )

    def _push_connection_callback(self, connected: bool) -> None:
        """Bridged from the transport thread on connection state changes.

        Schedules a coordinator refresh so the connectivity sensor updates.
        """
        _LOGGER.debug(
            "%s - Push connection state changed: connected=%s", DOMAIN, connected
        )
        self.hass.loop.call_soon_threadsafe(
            self._schedule_connection_refresh,
        )

    def _schedule_connection_refresh(self) -> None:
        """Schedule a coordinator refresh on the HA event loop."""
        if self.is_push_enabled and not self._push_stopping:
            self.hass.async_create_task(self.async_request_refresh())

    async def _async_save_token(self) -> None:
        """Persist the latest token into the config entry."""
        self._save_token_if_changed()

    def _save_token_if_changed(self) -> None:
        """Persist a changed token; must run on the Home Assistant loop."""
        config_entry = self.config_entry
        assert config_entry is not None
        assert self.vehicle_manager.token is not None
        new_token = self.vehicle_manager.token.to_dict()
        # Only update if token actually changed
        if new_token and new_token != config_entry.data.get(CONF_TOKEN):
            updated_data = {**config_entry.data, CONF_TOKEN: new_token}
            self.hass.config_entries.async_update_entry(config_entry, data=updated_data)
