// Synthetic notification rendering only. No devices or deliveries.
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
const {sanitizeContent} = createRequire(import.meta.url)("./lib/content_sanitizer.cjs");
const render = (name, msg) => new Function("msg", fs.readFileSync(new URL("functions/" + name + ".js", import.meta.url), "utf8"))(msg);
for (const [minutes, pt, en] of [[61, "1 hora e 1 minuto", "1 hour and 1 minute"],
    [1440, "1 dia", "1 day"], [3862, "2 dias, 16 horas e 22 minutos", "2 days, 16 hours, and 22 minutes"]]) {
    const check = item => {
        assert.ok(item.message.includes(pt), item.message);
        assert.ok(item.translations.en.message.includes(en), item.translations.en.message);
    };
    check(render("internet-notification-build", {policy:{}, internet_event:"recovery",
        internet_state:{last_outage_duration_s:minutes * 60}}).notification);
    check(render("operational-alert-copy", {operational_alert:{guardian_notice:{overdue:true, minutes, available:4096}}}).operational_alert);
    check(render("cctv-monitor-alert-copy", {cctv_alert:{target:"nvr", event:"closed", since:0,
        now:minutes * 60000, recovered_at:minutes * 60000, test:true}}).alert);
    const sd = render("sd-card-alert-notification-catalog", {notification:{}, _sd_card_alert:{
        checked_at:"2026-12-22T00:00:00Z", facts:{disk:"cartão SD", kind:"sd_card", stall:minutes * 60, write_ms:100}}});
    check({...sd.notification, message:sd.payload});
    check(render("vehicle-primary-command-notification-catalog", {notification:{}, vehicle_command_notice:{
        command:"lock", blockers:["trunk"], telemetryAgeMinutes:minutes, reason:"test"}}).alert);
    for (const domain of ["smlight","radio_browser","mqtt"]) {
        const label = domain === "radio_browser" ? "Radio Browser" : domain.toUpperCase();
        const alert = {title:"Falha na integração " + label,
            message:`A integração ${label} permanece em setup_retry há ${minutes.toLocaleString("pt-BR")} min. Abra Configurações → Dispositivos e serviços no Home Assistant para consultar ou reautenticar a entrada.`};
        if (domain === "smlight") {
            alert.message = `O Home Assistant tenta conectar ao SMLIGHT há ${minutes.toLocaleString("pt-BR")} min. Confira a rede.`;
            alert.translations = {en:{title:"Zigbee", message:`Home Assistant has been retrying SMLIGHT for ${minutes} min. Check the network.`}};
        }
        const payload = {integration_domain:domain, observer_kind:"integration_failure", integration_state:"setup_retry",
            first_detected_at:new Date(0).toISOString(), policy_decided_at:new Date(minutes * 60000).toISOString()};
        const result = render("global-flow-observer-notification-copy", {alert, payload:structuredClone(payload)});
        check(result.alert);
        assert.deepEqual(result.payload, payload);
        if (domain === "radio_browser") assert.deepEqual(sanitizeContent(alert.title,result.alert.message).reason_codes, ["setup_retry"]);
    }
}
console.log("Notification duration PT/EN passed for 8 scenarios at 3 durations.");

const radioTitle = "Falha persiste na integração Radio Browser";
const reasons = elapsed => sanitizeContent(radioTitle,
    "A integração Radio Browser permanece em setup_retry há " + elapsed +
    ". Abra Configurações → Dispositivos e serviços no Home Assistant para consultar ou reautenticar a entrada.").reason_codes;
for (const duration of ["1.000 dias e 1 minuto", "2 dias e 2 horas", "3.862 min", "1 minuto"]) {
    assert.deepEqual(reasons(duration), ["setup_retry"]);
}
for (const invalid of ["1 dia e 2 dias", "3 minutos e 2 horas", "1 dia, 1 hora", "2 horas e 2 horas"]) {
    assert.notDeepEqual(reasons(invalid), ["setup_retry"]);
}
