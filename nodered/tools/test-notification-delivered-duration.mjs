// Final text delivered to Home Assistant and to phones, after every node that
// could still rewrite it. Synthetic replay of the versioned graph: no device,
// broker or delivery is reached.
import assert from "node:assert/strict";
import vm from "node:vm";
import jsonata from "jsonata";
import {harness, flows} from "./startup-replay-harness.mjs";

const HOUR = 3600000, START = Date.UTC(2026, 11, 19, 12);
// A run of three or more digits before a unit is an accumulated total.
const ACCUMULATED = /\b\d[\d.,]{2,}\s*(?:min\b|minutos?\b|minutes?\b|s\b|seg\b|segundos?\b|seconds?\b)|\b0 (?:dias?|horas?|minutos?|days?|hours?|minutes?)\b|minuto\(s\)/i;
const text = (sent, language) => sent.filter(e => e.language === language).map(e => e.data.message ? e.data : e.data.data).filter(d => d?.message);

async function deliver(steps) {
    const sent = [], reader = {};
    const h = harness({language: () => reader.language, effect: (node, data, msg) => sent.push({id: node.id, action: node.action, data, language: msg._notification_hub_language})});
    await steps(h, reader);
    return {sent, h};
}
// The same hub entry is replayed in both languages: residents may read either.
const inBoth = async (h, reader, id, msg) => {
    for (const language of ["pt-BR", "en"]) {
        reader.language = language;
        await h.run(id, msg);
    }
};
function check(sent, pt, en, label) {
    for (const [language, expected] of [["pt-BR", pt], ["en", en]]) {
        const found = text(sent, language);
        assert.ok(found.length, `${label}: nothing delivered in ${language}`);
        for (const data of found) {
            assert.ok(data.message.includes(expected), `${label} (${language}): ${data.message}`);
            assert.doesNotMatch(`${data.title} ${data.message}`, ACCUMULATED, label);
        }
    }
}

const durations = [[30, "30 minutos", "30 minutes"], [61, "1 hora e 1 minuto", "1 hour and 1 minute"],
    [125, "2 horas e 5 minutos", "2 hours and 5 minutes"], [1440, "1 dia", "1 day"],
    [3862, "2 dias, 16 horas e 22 minutos", "2 days, 16 hours, and 22 minutes"],
    [4583, "3 dias, 4 horas e 23 minutos", "3 days, 4 hours, and 23 minutes"]];
const examples = [];

// Integrations, printer included: first alert, reminder and recovery.
for (const [minutes, pt, en] of durations) {
    for (const [domain, reason, push] of [["ipp", null, true], ["ipp", "optional_printer_unreachable", false], ["radio_browser", null, true]]) {
        for (const reminder of [false, true]) {
            const optional = reason !== null, label = domain === "ipp" ? "IPP" : "Radio Browser";
            const msg = {payload: {observer_kind: optional ? "integration_optional_unavailable" : "integration_failure",
                persistent_incident_kind: "integration_failure", first_detected_at: new Date(START).toISOString(),
                policy_decided_at: new Date(START + minutes * 60000).toISOString(), incident_key: "config_entry_synthetic",
                integration_domain: domain, integration_state: "setup_retry", integration_reminder: reminder,
                availability_reason: reason, persistent_notification_operation: "create", mobile_notification: push},
            alert: optional ? {title: "Impressora IPP indisponível", message: "Não foi possível comunicar com a impressora IPP. Estado de diagnóstico: setup_retry."}
                : {title: `Falha${reminder ? " persiste" : ""} na integração ${label}`,
                    message: `A integração ${label} permanece em setup_retry há ${minutes.toLocaleString("pt-BR")} min. Abra Configurações → Dispositivos e serviços no Home Assistant para consultar ou reautenticar a entrada.`}};
            const {sent} = await deliver((h, reader) => inBoth(h, reader, "global_observer_notification_copy_in", msg));
            check(sent, pt, en, `${domain} ${minutes} reminder=${reminder} optional=${optional}`);
            const ids = new Set(sent.filter(e => e.action === "persistent_notification.create").map(e => e.data.notification_id));
            assert.equal(ids.size, 1, "one incident keeps one persistent notice");
            assert.equal(sent.some(e => e.action !== "persistent_notification.create"), push, "push only when the producer asked for it");
            assert.equal(sent.length, push ? 4 : 2, "one delivery per channel and language");
            assert.equal(text(sent, "pt-BR").length, push ? 2 : 1, "the text of every delivery is checked");
            if (minutes === 4583 && reminder && push && domain === "ipp") examples.push(...text(sent, "pt-BR").slice(0, 2), ...text(sent, "en").slice(0, 1));
        }
    }
}
const recovered = await deliver((h, reader) => inBoth(h, reader, "global_observer_notification_copy_in", {payload: {observer_kind: "integration_recovery",
    persistent_incident_kind: "integration_failure", incident_key: "config_entry_synthetic", integration_domain: "ipp",
    first_detected_at: new Date(START).toISOString(), policy_decided_at: new Date(START).toISOString(),
    persistent_notification_operation: "dismiss", mobile_notification: true},
alert: {title: "Integração IPP recuperada", message: "A integração IPP voltou ao estado loaded. O incidente anterior foi encerrado."}}));
assert.ok(recovered.sent.some(e => e.action === "persistent_notification.dismiss"));
for (const {data} of recovered.sent) assert.doesNotMatch(JSON.stringify(data), ACCUMULATED);

for (const example of examples) console.log(JSON.stringify(example));
// The catalog fills in a missing severity and never replaces a declared one.
for (const severity of [undefined, "warning", "critical"]) {
    const out = vm.runInNewContext(`(() => {${flows.find(n => n.id === "global_observer_notification_copy").func}\n})()`, {node: {warn() {}, error() {}, status() {}}, msg: {
        payload: {observer_kind: "integration_failure", integration_domain: "ipp", integration_state: "setup_retry",
            first_detected_at: new Date(START).toISOString(), policy_decided_at: new Date(START + 30 * 60000).toISOString()},
        alert: {title: "Falha na integração IPP", message: "A integração IPP permanece em setup_retry há 30 min.", ...(severity ? {severity} : {})}}});
    assert.ok(out.alert.translations.en.message.includes("30 minutes"));
    assert.equal(out.alert.severity, severity ?? "critical");
}
// The printer text never decides for another producer: its alert keeps its own
// severity (absent included), its languages and the copy chosen for its incident.
const catalog = (alert, payload = {}) => vm.runInNewContext(`(() => {${flows.find(n => n.id === "global_observer_notification_copy").func}\n})()`,
    {node: {warn() {}, error() {}, status() {}}, msg: {payload: {observer_kind: "integration_failure", integration_domain: "ipp",
        integration_state: "setup_retry", incident_key: "config_entry_synthetic", first_detected_at: new Date(START).toISOString(),
        policy_decided_at: new Date(START + 30 * 60000).toISOString(), ...payload}, alert: {title: "Falha", message: "x", ...alert}}}).alert;
const plain = value => JSON.parse(JSON.stringify(value));
for (const severity of [undefined, "info", "warning", "critical", "resolved"]) {
    const own = severity ? {severity} : {};
    for (const translations of [undefined, {es: {title: "Z", message: "z"}}]) {
        const foreign = {copy_kind: "foreign", ...own, ...(translations ? {translations} : {})};
        assert.deepEqual(plain(catalog(foreign)), {title: "Falha", message: "x", ...foreign});
    }
    const unconfirmed = catalog(own, {incident_key: "eva_private_transport_unconfirmed"});
    assert.equal(unconfirmed.severity, "warning");
    assert.equal(unconfirmed.title, "Falha");
    assert.equal(unconfirmed.translations.en.title, "Eva: private delivery unconfirmed");
}
// Manual vehicle refresh held by its cooldown: the wait can reach hours.
const held = jsonata(flows.find(n => n.id === "vehicle_visual_blocked_notification_catalog").rules[0].to);
for (const [seconds, pt, en] of [[45, "45 segundos", "45 seconds"], [61, "2 minutos", "2 minutes"], [3660, "1 hora e 1 minuto", "1 hour and 1 minute"],
    [86400, "1 dia", "1 day"], [231720, "2 dias, 16 horas e 22 minutos", "2 days, 16 hours and 22 minutes"]]) {
    const copy = await held.evaluate({notification: {id: "synthetic"}, vehicle_notification_wait_s: seconds});
    assert.ok(copy.message.endsWith(`; reavaliar em ${pt}.`), copy.message);
    assert.ok(copy.translations.en.message.endsWith(` Check again in ${en}.`), copy.translations.en.message);
}
assert.doesNotMatch((await held.evaluate({notification: {id: "synthetic"}})).message, /reavaliar|undefined|null/);

console.log(`Delivered durations PT/EN passed for ${durations.length} durations, alerts, reminders and recovery.`);

// Other notices with accumulated time. Each enters its own flow at the text
// catalog; the hub contract is applied to whatever that flow hands over.
const others = {
    internet_notification_build: m => ({policy: {}, internet_event: "recovery", internet_state: {last_outage_duration_s: m * 60}}),
    operations_memory_copy: m => ({operational_alert: {guardian_notice: {overdue: true, minutes: m, available: 4096}}}),
    sd_card_alert_notification_catalog: m => ({notification: {}, _sd_card_alert: {checked_at: "2026-12-22T00:00:00Z",
        facts: {disk: "cartão SD", kind: "sd_card", stall: m * 60, write_ms: 100}}}),
    vehicle_visual_command_notification_catalog: m => ({notification: {}, vehicle_command_notice: {command: "lock",
        blockers: ["trunk"], telemetryAgeMinutes: m, reason: "test"}})
};
const nodes = new Map(flows.map(n => [n.id, n]));
for (const [id, input] of Object.entries(others)) for (const [minutes, pt, en] of durations) {
    const out = new Function("msg", nodes.get(id).func)(input(minutes));
    const copy = out.operational_alert ?? out.alert ?? out.notification, body = copy.message ?? out.payload;
    for (const [entry, extra] of [["notification_hub_persistent_in", {operation: "create", delivery: "queued", notification_id: "synthetic"}],
        ["notification_hub_mobile_in", {recipients: ["resident_primary"], profile: "simple"}]]) {
        // The disk notice stays in Home Assistant; its full text does not fit the phone.
        if (id === "sd_card_alert_notification_catalog" && entry === "notification_hub_mobile_in") continue;
        const {sent} = await deliver((h, reader) => inBoth(h, reader, entry, {payload: body, notification: {source: "synthetic",
            title: copy.title, translations: copy.translations, severity: copy.severity, ...extra}}));
        // The phone shows only the largest unit in the car command notice.
        const short = id === "vehicle_visual_command_notification_catalog" && entry === "notification_hub_mobile_in";
        const shown = value => short ? value.split(/,| e | and /)[0] : value;
        check(sent, shown(pt), shown(en), `${id} ${minutes} ${entry}`);
        assert.equal(sent.length, 2);
    }
}
console.log(`Other delivered notices passed: ${Object.keys(others).length} catalogs, both channels and languages.`);
