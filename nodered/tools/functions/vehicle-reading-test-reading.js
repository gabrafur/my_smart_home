// TESTE: one synthetic car report. Nothing reads or writes Home Assistant.
if (msg.test_mode !== true) return null;
if (msg.reading_event === "reset") return msg;
const now = Number(msg.reading_now);
msg.reading_raw = {
    odometer: msg.reading_test_odometer ?? null,
    fuel: msg.reading_test_fuel ?? null,
    range: msg.reading_test_range ?? null,
    reported_at: now - 60_000,
};
return msg;
