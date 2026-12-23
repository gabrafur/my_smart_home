const TEST_MODE =
    msg._global_observer_test === true ||
    msg._global_observer_integration_test === true ||
    msg.payload?.test_mode === true;
const HISTORY_KEY = "smlight_history_v1" + (TEST_MODE ? "__test" : "");
const memory = TEST_MODE ? flow : global;
const store = TEST_MODE ? [] : ["memoryOnly"];

if (msg._global_observer_integration_reset === true) {
    if (TEST_MODE) flow.set(HISTORY_KEY, undefined);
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

const requestedAt = Number(msg.payload);
delete msg.config_entries;
msg.payload = { test_mode: TEST_MODE };
msg._global_observer_integration_test = TEST_MODE;

const suppliedNow = Number(msg.observer_now);
const now = TEST_MODE && Number.isFinite(suppliedNow) && suppliedNow > 0
    ? suppliedNow
    : Date.now();
const sent = TEST_MODE ? now : requestedAt;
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
// Silence needs proof that this failure began during this bridge outage. The request to Home Assistant carries
// its time and the mark of the outage known then ("-" is none). If the mark changed before the answer, nobody
// knows on which side the state was read. That, a missed scan, a clock that went back, a scan by a version
// without this history, or a coordinator that was absent, disabled or not alone starts a new history.
// An outage that is not newer than the history is told to the phone.
const outage = TEST_MODE ? bridge?.outage ?? "test" : global.get("zigbee_bridge_outage_v1", "memoryOnly") ?? "-";
const asked = TEST_MODE ? ("_test_asked" in msg ? msg._test_asked : outage) : msg.bridge_outage;
delete msg.bridge_outage;
const coordinators = normalized.filter(e => !e.disabled && e.domain === "smlight");
const only = coordinators.length === 1 ? coordinators[0] : null;
const last = memory.get(HISTORY_KEY, ...store);
// Versions without this history write last_scan_at in every scan; this one removes it.
const scans = flow.get("global_flow_observer_integrations_v1" + (TEST_MODE ? "__test" : ""), ...(TEST_MODE ? [] : ["persistent"]));
const followed = only && asked === outage && scans?.last_scan_at === undefined && last?.id === only.entry_id &&
    [last.born, last.began, last.spent].every(mark => typeof mark === "string") &&
    last.at <= sent && sent <= now && now - last.at <= 90000;
// Outage known when this history, its latest failure and its latest recovery began.
const track = followed ? { ...last, at: sent } : {
    id: only?.entry_id ?? null, at: sent, open: false, born: asked === "test" ? "-" : outage, began: "-", spent: "-"
};
if (failureStates.has(only?.state)) {
    if (!track.open) track.began = outage;
    track.open = true;
} else if (only?.state === "loaded" && track.open) {
    track.open = false;
    track.spent = outage;
}
memory.set(HISTORY_KEY, track, ...store);
const uninterrupted = outage !== "-" && track.born !== outage;
const sameEpisode = uninterrupted && track.began === outage && track.spent !== outage;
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
    if (covered && uninterrupted && !entry.disabled && entry.entry_id === bridge.entry && entry.domain === "smlight" &&
        ((entry.unreachable && sameEpisode) || entry.state === "loaded")) {
        entry.coverage = {
            until: Math.min(bridge.expires, bridge.reminder),
            proof: JSON.stringify([bridge.id, bridge.since, bridge.issued, receipt.accepted, outage])
        };
    }
}
msg._integration_monitor_snapshot = {
    version: 2, observed: now, entries: normalized, status, activeEntries, failingEntries, optionalUnavailable
};
return msg;
