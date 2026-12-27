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
        availability_reason: entry.state === "setup_retry" && (entry.domain === "ipp"
            ? entry.reason === "Invalid response from API: Error occurred while communicating with IPP server."
            : entry.domain === "hp_printer" && entry.error_reason_translation_domain === "hp_printer" &&
                entry.error_reason_translation_key === "update_failed")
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

const requested = Number(msg.payload);
delete msg.config_entries;
msg.payload = { test_mode: TEST_MODE };
msg._global_observer_integration_test = TEST_MODE;

const failureStates = new Set([
    "setup_error",
    "setup_retry",
    "migration_error",
    "failed_unload"
]);
const optionalPrinter = (entry) => entry.state === "setup_retry" &&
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
}
msg._integration_monitor_snapshot = {
    version: 2, requested, entries: normalized, status, activeEntries, failingEntries, optionalUnavailable
};
return msg;
