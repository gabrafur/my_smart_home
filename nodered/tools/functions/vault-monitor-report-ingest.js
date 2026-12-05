const TEST_MODE = msg._vault_test === true || msg.payload?.test_mode === true;
const KEY = TEST_MODE ? "vault_monitor_report_v1__test" : "vault_monitor_report_v1";
const STORE = TEST_MODE ? undefined : "persistent";
const UNIT = ["active", "inactive", "failed", "activating", "deactivating", "reloading", "unknown"];
const VAULT = ["unlocked", "locked", "session_expired", "unauthenticated", "unknown"];
const LOCKERS = ["home_assistant", "chatgpt", "claude", "owner"];
const ROTATION = ["pending_saved", "service_changed_unverified", "commit_failed_pending_preserved"];

let payload = msg.payload;
if (Buffer.isBuffer(payload)) payload = payload.toString("utf8");
if (typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch { node.warn("VAULT_MONITOR_INVALID_REPORT invalid_json"); return null; }
}
if (payload?.schema_version !== 1 || !payload.broker || !payload.tunnel || !payload.vault) {
    node.warn("VAULT_MONITOR_INVALID_REPORT invalid_schema");
    return null;
}
const unit = (value) => ({
    unit: UNIT.includes(value?.unit) ? value.unit : "unknown",
    enabled: value?.enabled === true
});
const counts = payload.rotations && typeof payload.rotations === "object"
    ? Object.fromEntries(ROTATION.map((key) => [key, Number.isInteger(payload.rotations[key]) ? payload.rotations[key] : 0]))
    : null;
const report = {
    schema_version: 1,
    checked_at: String(payload.checked_at ?? "").slice(0, 40),
    received_at: Number(msg.vault_now ?? Date.now()),
    broker: unit(payload.broker),
    tunnel: unit(payload.tunnel),
    edge: unit(payload.edge),  // Claude connector; absent in older reports = disabled
    vault: {
        reachable: payload.vault.reachable === true,
        state: VAULT.includes(payload.vault.state) ? payload.vault.state : "unknown",
        locked_by: LOCKERS.includes(payload.vault.locked_by) ? payload.vault.locked_by : null
    },
    rotations: counts
};
if (STORE) flow.set(KEY, report, STORE);
else flow.set(KEY, report);
msg.payload = { test_mode: TEST_MODE, observer_kind: "vault_report" };
return msg;
