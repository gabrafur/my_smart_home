const role = msg.resident_source;
const alias = global.get("publicBindings")?.roles?.[role]?.source_alias;
const words = (typeof alias === "string" ? alias : "").split(/[\s_-]+/u).filter(Boolean);
const name = /^[\p{L}\p{M}.'’ ]+$/u.test(words.join(" "))
    ? words.map(w => w[0].toLocaleUpperCase("pt-BR") + w.slice(1)).join(" ")
    : role;
const testMode = msg._location_test === true;
const atHome = msg.arrival_stage === "home";
const short = msg.notification_key?.endsWith(":short");
const prefix = (testMode ? "[TESTE] " : "") + name;
const [pt, en] = atHome ? [" chegou em casa.", " arrived home."] : short
    ? [" está mais perto de casa. O que fazer: nenhuma ação necessária.",
        " is closer to home. What to do: no action needed."]
    : [" está chegando em casa.", " is approaching home."];
msg.notification_copy = {
    title: short ? "Chegadas: aproximação de casa" : "Casa inteligente",
    message: prefix + pt,
    severity: "info",
    translations: { en: {
        title: atHome ? "Arrivals: home" : "Arrivals: approaching home",
        message: prefix + en
    } }
};

msg.payload = {
    contract: "security.resident-approach-notification.v1",
    kind: "resident_approach_notification",
    source: role,
    recipient: msg.resident_recipient,
    notification_key: msg.notification_key,
    event_at: msg.event_at,
    arrival_stage: msg.arrival_stage,
    message: prefix + pt,
    test_mode: testMode,
    simulated: testMode,
    dispatched: false
};
return msg;
