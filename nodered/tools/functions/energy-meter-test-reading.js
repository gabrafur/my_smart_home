// TESTE: one synthetic meter reading. Nothing reads or writes Home Assistant.
if (msg.test_mode !== true) return null;
if (msg.meter_event === "reset") return msg;
msg.meter_raw = { energy: msg.meter_test_energy ?? "unavailable", power: "0.0", frequency: "60.0",
    energy_changed_at: new Date(Number(msg.meter_now)).toISOString() };
return msg;
