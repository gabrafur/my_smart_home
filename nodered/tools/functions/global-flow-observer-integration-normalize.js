const TEST_MODE =
    msg._global_observer_test === true ||
    msg._global_observer_integration_test === true ||
    msg.payload?.test_mode === true;
const EPISODES_KEY = "global_flow_observer_smlight_episodes_v1" + (TEST_MODE ? "__test" : "");
const store = TEST_MODE ? [] : ["persistent"];

if (msg._global_observer_integration_reset === true) {
    if (TEST_MODE) flow.set(EPISODES_KEY, undefined);
    msg._global_observer_integration_test = TEST_MODE;
    return msg;
}

const entries = Array.isArray(msg.config_entries)
    ? msg.config_entries
    : Array.isArray(msg.payload)
        ? msg.payload
        : null;

if (!entries || entries.length === 0 || entries.length > 1000) {
    node.error(
        "INTEGRATION_MONITOR_INVALID_SNAPSHOT expected_non_empty_config_entries",
        msg
    );
    return null;
}

const normalized = entries
    .filter((entry) => entry && typeof entry === "object")
    .map((entry) => ({
        entry_id: String(entry.entry_id ?? "").slice(0, 80),
        domain: String(entry.domain ?? "").slice(0, 80),
        state: String(entry.state ?? "unknown").toLowerCase().slice(0, 40),
        // Preserve a bounded diagnosis, never the raw API reason (may contain private data).
        availability_reason: entry.domain === "ipp" && entry.state === "setup_retry" &&
            entry.reason === "Invalid response from API: Error occurred while communicating with IPP server."
            ? "optional_printer_unreachable"
            : null,
        // Home Assistant's structured cause. Any other or missing cause stays uncertain.
        unreachable: entry.domain === "smlight" && entry.state === "setup_retry" &&
            entry.error_reason_translation_domain === "smlight" &&
            entry.error_reason_translation_key === "cannot_connect_device",
        disabled: entry.disabled_by !== null && entry.disabled_by !== undefined
    }))
    .filter((entry) => entry.entry_id && entry.domain);

if (normalized.length === 0) {
    node.error(
        "INTEGRATION_MONITOR_INVALID_SNAPSHOT no_valid_config_entries",
        msg
    );
    return null;
}

delete msg.config_entries;
msg.payload = { test_mode: TEST_MODE };
msg._global_observer_integration_test = TEST_MODE;

const suppliedNow = Number(msg.observer_now);
const now = TEST_MODE && Number.isFinite(suppliedNow) && suppliedNow > 0
    ? suppliedNow
    : Date.now();
const failureStates = new Set([
    "setup_error",
    "setup_retry",
    "migration_error",
    "failed_unload"
]);
// A service acceptance covers only the matching outage. Keep the HA record in all cases.
const bridge = TEST_MODE ? msg._test_bridge : global.get("zigbee_bridge_coverage_v1", "memoryOnly");
const receipt = TEST_MODE ? msg._test_receipt : global.get("zigbee_mobile_receipt_v1", "memoryOnly");
const singleCoordinator = normalized.filter(e => !e.disabled && e.domain === "smlight").length === 1;
const binding = TEST_MODE ? bridge?.entry : global.get("publicBindings")?.roles?.zigbee_bridge?.smlight_entry_id;
const covered = binding === bridge?.entry &&
    singleCoordinator && typeof bridge?.entry === "string" && bridge.entry && bridge.entry === receipt?.entry &&
    bridge.id && bridge.id === receipt?.id &&
    Number.isFinite(bridge.since) && bridge.since === receipt.since &&
    Number.isFinite(receipt.accepted) && bridge.issued === receipt.issued && bridge.since <= bridge.issued && bridge.issued <= receipt.accepted && receipt.accepted <= now &&
    bridge.checked <= now && now < bridge.expires && now < bridge.reminder;
// Silence needs proof: this coordinator was active in every scan since before the outage and no
// episode ended in it. An absent or disabled coordinator, and lost, invalid or evicted history,
// starts over at its next active scan, so the phone is told.
const history = flow.get(EPISODES_KEY, ...store) ?? {};
const valid = r => r?.since > 0 && r.since <= now && typeof r.open === "boolean" &&
    (r.ended === null || (r.ended >= r.since && r.ended <= now));
const episodes = {};
for (const { entry_id: id, state } of normalized.filter(e => !e.disabled && e.domain === "smlight")) {
    const past = valid(history[id]) ? history[id] : { since: now, ended: null, open: false };
    if (failureStates.has(state)) episodes[id] = { ...past, open: true };
    else if (past.open && state === "loaded") episodes[id] = { ...past, ended: now, open: false };
    else episodes[id] = past;
}
const kept = Object.fromEntries(Object.entries(episodes)
    .sort(([a, x], [b, y]) => (b === binding) - (a === binding) || y.open - x.open || y.since - x.since).slice(0, 50));
if (JSON.stringify(kept) !== JSON.stringify(history)) flow.set(EPISODES_KEY, kept, ...store);
const followed = episodes[bridge?.entry];
const sameEpisode = followed?.since <= bridge?.since && !(followed.ended !== null && followed.ended >= bridge.since);
const optionalPrinter = (entry) => entry.domain === "ipp" &&
    entry.state === "setup_retry" &&
    entry.availability_reason === "optional_printer_unreachable";

const activeEntries = normalized.filter((entry) => !entry.disabled).length;
const failingEntries = normalized.filter(
    (entry) => !entry.disabled && failureStates.has(entry.state) && !optionalPrinter(entry)
).length;
const optionalUnavailable = normalized.filter(
    (entry) => !entry.disabled && optionalPrinter(entry)
).length;
const formatInteger = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const status = failingEntries > 0
    ? {
        fill: "red",
        shape: "ring",
        text: `${formatInteger.format(failingEntries)} integração(ões) em falha`
    }
    : optionalUnavailable > 0
    ? {
        fill: "yellow", shape: "ring",
        text: `${formatInteger.format(optionalUnavailable)} impressora(s) indisponível(is)`
    }
    : {
        fill: "green",
        shape: "dot",
        text: `${formatInteger.format(activeEntries)} entradas; nenhuma falha`
    };

for (const entry of normalized) {
    entry.failing = failureStates.has(entry.state);
    entry.optional = optionalPrinter(entry);
    if (covered && !entry.disabled && entry.entry_id === bridge.entry && entry.domain === "smlight" &&
        ((entry.unreachable && sameEpisode) || entry.state === "loaded")) {
        entry.coverage = {
            since: bridge.since, until: Math.min(bridge.expires, bridge.reminder),
            proof: JSON.stringify([bridge.id, bridge.since, bridge.issued, receipt.accepted])
        };
    }
}
msg._integration_monitor_snapshot = {
    version: 2, observed: now, entries: normalized, status, activeEntries, failingEntries, optionalUnavailable
};
return msg;
