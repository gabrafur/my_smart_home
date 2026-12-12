const testMode = msg._alexa_probe_test === true;
if (testMode && msg._alexa_probe_fixture === "reset") return { _alexa_probe_test: true, _alexa_probe_reset: true };

// Synthetic samples use the same classification as the Home Assistant response.
const fixture = msg._alexa_probe_fixture;
const service = testMode ? "alexa_media_example" : msg._alexa_probe?.service;
const services = testMode ? (fixture === "unknown" ? null : {
    public_bindings: { call: {} }, notify: fixture === "missing" ? {} : { [service]: {} }
}) : msg._alexa_probe_services;
const entityRequired = testMode || Boolean(msg._alexa_probe?.entity);
const entityState = testMode ? (fixture === "unavailable" ? "unavailable" : "standing_by") : msg._alexa_probe_entity_state;

let state = "unknown";
let reason = "ha_registry_unconfirmed";
if (services?.public_bindings?.call) {
    if (!service) {
        state = "offline";
        reason = "binding_missing";
    } else if (!Object.hasOwn(services.notify ?? {}, service)) {
        state = "offline";
        reason = "notify_service_missing";
    } else if (entityRequired && entityState === "unavailable") {
        state = "offline";
        reason = "speaker_unavailable";
    } else if (!entityRequired || (typeof entityState === "string" && entityState !== "unknown" && entityState.length > 0)) {
        state = "online";
        reason = "connector_available";
    } else {
        reason = "speaker_state_unconfirmed";
    }
}
return { _alexa_probe_test: testMode, alexa_probe: { state, reason } };
