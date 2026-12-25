// Daily decision: warn before the Eva notice subscription lapses, and whenever the
// host does not see exactly one valid subscription. A later valid reading closes it.
const TEST = msg._ha_updates_test === true;
// The VPN routine shares this schedule; its own TESTE carries no lease reading.
if (TEST && msg.eva_lease_report === undefined) return null;
const DAY = 86400000;
const STATE = "eva_subscription_notice_v1";
const read = (key) => TEST ? flow.get(key + "__test") : flow.get(key, "persistent");
const write = (key, value) => TEST ? flow.set(key + "__test", value) : flow.set(key, value, "persistent");

const policy = msg.eva_lease_policy ?? {};
const days = Array.isArray(policy.notify_days)
    ? [...new Set(policy.notify_days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 60))].sort((a, b) => a - b)
    : [];
const maxAgeHours = policy.report_max_age_hours;
if (!days.length || !Number.isInteger(maxAgeHours) || maxAgeHours < 1 || maxAgeHours > 168) {
    node.status({ fill: "red", shape: "ring", text: "política inválida; nada decidido" });
    return null;
}

const now = Number(msg.monitor_now ?? Date.now());
const saved = read(STATE);
const previous = saved !== null && typeof saved === "object" ? saved : {};
// Without a readable last situation, a notice may still be open: only a valid reading settles it.
const known = previous.key === null || /^(inactive|multiple|unverified|band_\d+)$/.test(previous.key ?? "");
const report = TEST ? msg.eva_lease_report : read("eva_subscription_lease_v1");
const maxAge = maxAgeHours * 3600000;
let key = null, waitingSince = null, daysLeft = null, band = null;
if (!Number.isFinite(report?.observed_at) || report.observed_at - now > 300000) {
    // No usable reading (new install, lost state or a time ahead of the clock): allow one
    // full window before warning. An open warning stays; only a valid reading may resolve it.
    const since = previous.waiting_since;
    waitingSince = Number.isInteger(since) && since > 0 && since <= now ? since : now;
    key = now - waitingSince > maxAge ? "unverified" : known ? previous.key : undefined;
} else if (now - report.observed_at > maxAge || !Number.isInteger(report.active) || report.active < 0) key = "unverified";
else if (report.active === 0) key = "inactive";
else if (report.active > 1) key = "multiple";
else if (!Number.isFinite(report.expires_at) || Math.abs(report.expires_at) > 8.64e15) key = "unverified";
else if (report.expires_at <= now) key = "inactive";
else {
    daysLeft = Math.floor((report.expires_at - now) / DAY);
    const limit = days.find((d) => daysLeft <= d);
    if (limit !== undefined) {
        key = "band_" + limit;
        band = { key, expires_at: report.expires_at };
    }
}

// The last announced band outlives other situations, so returning to it never pushes twice.
const repeated = band !== null && previous.band?.key === band.key && previous.band.expires_at === band.expires_at;
write(STATE, { key, waiting_since: waitingSince, band: band ?? previous.band ?? null });
const suffix = TEST ? " (TESTE)" : "";
node.status({
    fill: key ? "yellow" : waitingSince ? "grey" : "green", shape: "dot",
    text: (key ? "aviso: " + key : waitingSince ? "aguardando primeira leitura" : "inscrição válida por " + daysLeft + " dias") + suffix
});
// A new expiry inside the open band is news: announce it, so a push held by maintenance is replaced.
const same = known && previous.key === key;
const redated = same && band !== null && previous.band?.expires_at !== band.expires_at;
if (key === undefined || (same && !redated)) return null;

let copy;
if (key === null) {
    copy = { severity: "resolved", pt: ["Eva: inscrição de avisos regularizada", "A inscrição da Eva nos avisos da casa está válida."],
        en: ["Eva: notice subscription restored", "Eva's subscription to the house notices is valid."] };
} else if (key === "inactive") {
    copy = { severity: "critical", pt: ["Eva: sem inscrição de avisos", "Nenhuma inscrição da Eva está válida, e ela deixou de receber os avisos da casa. O que fazer: peça à Eva para refazer a inscrição nos avisos da casa."],
        en: ["Eva: no notice subscription", "Eva has no valid subscription and no longer receives the house notices. What to do: ask Eva to subscribe to the house notices again."] };
} else if (key === "multiple") {
    copy = { severity: "warning", pt: ["Eva: inscrição de avisos repetida", "Há " + report.active + " inscrições ativas da Eva, e a entrega dos avisos da casa pode parar. O que fazer: peça à Eva para manter só uma inscrição."],
        en: ["Eva: duplicate notice subscription", "Eva has " + report.active + " active subscriptions, and delivery of the house notices may stop. What to do: ask Eva to keep only one subscription."] };
} else if (key === "unverified") {
    copy = { severity: "warning", pt: ["Eva: inscrição não conferida", "O Raspberry Pi não conseguiu conferir a inscrição da Eva nos avisos da casa. O vencimento pode passar sem alerta. O que fazer: confira o resultado da revisão noturna da Eva na aba atualizacoes_diarias do Node-RED."],
        en: ["Eva: subscription not checked", "The Raspberry Pi could not check Eva's subscription to the house notices. It may lapse without warning. What to do: check the nightly Eva review result in the atualizacoes_diarias tab in Node-RED."] };
} else {
    const date = (locale) => new Date(report.expires_at).toLocaleDateString(locale, { timeZone: "America/Sao_Paulo" });
    const pt = daysLeft === 0 ? "vence em menos de 1 dia" : "vence em " + daysLeft + (daysLeft === 1 ? " dia" : " dias");
    const en = daysLeft === 0 ? "expires in less than 1 day" : "expires in " + daysLeft + (daysLeft === 1 ? " day" : " days");
    copy = { severity: "warning", pt: ["Eva: inscrição " + pt, "A inscrição da Eva nos avisos da casa " + pt + " (" + date("pt-BR") + "). Depois disso, ela deixa de receber os avisos. O que fazer: peça à Eva para renovar a inscrição nos avisos da casa."],
        en: ["Eva: subscription " + en, "Eva's subscription to the house notices " + en + " (" + date("en-GB") + "). After that, she stops receiving the notices. What to do: ask Eva to renew her subscription to the house notices."] };
}
const mark = TEST ? "TESTE — " : "";
return {
    ...msg,
    observer_alert: { audience: "owner" },
    payload: {
        observer_kind: key ? "domain_alert" : "domain_recovery",
        persistent_incident_kind: "domain_alert",
        persistent_notification_operation: key ? "create" : "dismiss",
        mobile_notification: key !== null && !repeated,
        incident_key: "eva_notice_subscription",
        test_mode: TEST,
        reason: key ?? "valid",
        source_observed_at: Number.isFinite(report?.observed_at) ? report.observed_at : now,
        source_time_kind: "native",
        policy_decided_at: now
    },
    alert: { severity: copy.severity, title: mark + copy.pt[0], message: copy.pt[1],
        translations: { en: { title: mark + copy.en[0], message: copy.en[1] } } }
};
