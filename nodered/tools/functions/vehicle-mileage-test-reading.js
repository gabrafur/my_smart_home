// TESTE: synthetic odometer on the same 40 km/day line as the synthetic
// statistics. Nothing reads or writes Home Assistant.
if (msg.test_mode !== true) return null;
if (msg.mileage_event === "reset") return msg;
const START = Date.parse("2026-06-10T03:00:00Z");
const now = Number(msg.mileage_now);
const reportedAt = now - Number(msg.mileage_test_reported_ago_min ?? 10) * 60_000;
const at = Number(msg.mileage_test_odometer_at ?? reportedAt);
const value = Math.round((40000 + 40 * (at - START) / 86_400_000 + Number(msg.mileage_test_delta_km ?? 0)) * 10) / 10;
msg.mileage_raw = {
    odometer: msg.mileage_test_unavailable === true ? "unavailable" : value,
    reported_at: reportedAt,
};
return msg;
