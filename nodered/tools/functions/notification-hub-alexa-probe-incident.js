const testMode = msg._alexa_probe_test === true;
const key = "alexa_connector_incident_v1" + (testMode ? "__test" : "");
const sampleKey = "alexa_connector_sample_v1" + (testMode ? "__test" : "");
const store = testMode ? "memoryOnly" : "persistent";
if (testMode && msg._alexa_probe_reset === true) {
    flow.set(key, null, store);
    flow.set(sampleKey, null, "memoryOnly");
    node.status({ fill: "blue", shape: "ring", text: "TESTE: incidente reiniciado" });
    return null;
}

const { state, reason } = msg.alexa_probe;
const now = Date.now();
const previous = flow.get(sampleKey, "memoryOnly") ?? {};
const consecutive = state === "offline" && previous.reason === reason && now - previous.observed_at <= 150000;
const open = flow.get(key, store)?.open === true;
const failed = state === "offline" && consecutive;
const recovery = state === "online" && open;
const firstSeen = consecutive ? previous.first_seen_at : now;
flow.set(sampleKey, { reason, observed_at: now, first_seen_at: firstSeen }, "memoryOnly");

if (!testMode && previous.reason !== reason) node.log(`ALEXA_CONNECTOR_HEALTH state=${state} reason=${reason}`);
node.status({ fill: state === "online" ? "green" : failed ? "red" : "yellow", shape: "ring",
    text: `${testMode ? "TESTE: " : ""}${reason}` });
if ((!failed || open) && !recovery) return null;
flow.set(key, { open: !recovery, reason, observed_at: now }, store);

const causes = {
    binding_missing: ["O vínculo de voz no Home Assistant está ausente.", "The Home Assistant voice binding is missing."],
    notify_service_missing: ["O serviço de voz configurado deixou de aparecer no Home Assistant.", "The configured voice service is missing from Home Assistant."],
    speaker_unavailable: ["O alto-falante configurado está indisponível no Home Assistant.", "The configured speaker is unavailable in Home Assistant."]
};
const [pt, en] = causes[reason] ?? ["O conector voltou a ficar disponível no Home Assistant.", "The connector is available again in Home Assistant."];
const prefix = testMode ? "TESTE — " : "";
const kind = "alexa_connector_unavailable";
return {
    _global_observer_test: testMode,
    observer_alert: { audience: "owner" },
    payload: {
        test_mode: testMode, observer_kind: recovery ? "domain_recovery" : kind,
        persistent_incident_kind: kind, incident_key: "voice_assistant_primary", reason,
        persistent_notification_operation: recovery ? "dismiss" : "create", mobile_notification: !recovery,
        first_detected_at: new Date(firstSeen).toISOString(), policy_decided_at: new Date(now).toISOString()
    },
    alert: {
        severity: recovery ? "resolved" : "warning",
        title: prefix + (recovery ? "Alexa: conector disponível" : "Alexa: conector indisponível"),
        message: recovery ? pt : `${pt} Os anúncios podem ficar sem áudio. O que fazer: confira Alexa Media Player em Configurações → Dispositivos e serviços e verifique se o alto-falante está online.`,
        translations: { en: {
            title: prefix + (recovery ? "Alexa: connector available" : "Alexa: connector unavailable"),
            message: recovery ? en : `${en} Announcements may be silent. What to do: check Alexa Media Player under Settings → Devices & services and check that the speaker is online.`
        } }
    }
};
