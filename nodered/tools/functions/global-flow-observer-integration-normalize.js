const TEST_MODE =
    msg._global_observer_test === true ||
    msg._global_observer_integration_test === true ||
    msg.payload?.test_mode === true;

if (msg._global_observer_integration_reset === true) {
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
    if (covered && !entry.disabled && entry.entry_id === bridge.entry && entry.domain === "smlight" && ["setup_retry", "loaded"].includes(entry.state)) {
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
