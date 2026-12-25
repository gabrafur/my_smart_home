// Normaliza o resultado da etapa eva-exposure. A linha do host traz só contagens e
// códigos estáticos; ids de entidades ficam no relatório root-only do host.
const TEST_MODE = msg._daily_update_test === true || msg.payload?.test_mode === true;
const text = String(msg.payload ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 900);
if (!text) return null;
const status = text.match(/\bstatus=(running|success|failed|deferred|unavailable)\b/)?.[1];
const stage = text.match(/\bstage=([a-z-]+)\b/)?.[1] ?? null;
if (!status || stage !== "eva-exposure") {
    if (!TEST_MODE) node.error("host_update_stage_result_unrecognized expected=eva-exposure", msg);
    return null;
}
const number = (key) => {
    const value = text.match(new RegExp("\\b" + key + "=(\\d+)\\b"))?.[1];
    return value === undefined ? null : Number(value);
};
const requestId = text.match(/\brequest_id=([^ ]+)/)?.[1] ?? "unknown";
const reason = text.match(/\breason=([a-z][a-z0-9_]{0,63})(?= |$)/)?.[1] ?? null;
const result = {
    version: 1, stage, request_id: requestId, status,
    started_at: text.split(" ").find(t=>t.startsWith("started_at="))?.slice(11) ?? null,
    finished_at: text.split(" ").find(t=>t.startsWith("finished_at="))?.slice(12) ?? null,
    production: text.split(" ").includes("mode=production"),
    stage_exit: number("stage_exit"),
    exposed: number("exposed"), added: number("added"), removed: number("removed"), excluded: number("excluded"),
    changed: text.match(/\bchanged=(true|false)\b/)?.[1] === "true",
    reason,
    test_mode: TEST_MODE,
    observed_at: Date.now()
};
result.signature = [stage, requestId, status].join(":");
const key = TEST_MODE ? "host_update_eva-exposure_last_result_v1__test" : "host_update_eva-exposure_last_result_v1";
const previous = TEST_MODE ? flow.get(key) : flow.get(key, "persistent");
const repeated = !TEST_MODE && previous?.signature === result.signature;
// Eva notice subscription: count and expiry only, decided at 09:00 by its own routine. A
// result already seen may still give the first reading, always dated by the host. It is
// judged by the time it was first seen: reading it again never makes a refused one valid.
const count = text.match(/\bsubscriptions_active=([^ ]*)/)?.[1];
const finished = Date.parse(result.finished_at ?? "");
const seenAt = repeated && Number.isFinite(previous.observed_at) ? previous.observed_at : result.observed_at;
// Date.parse turns 31 November into 1 December: only an exact UTC time counts.
const dated = Number.isFinite(finished) && finished - seenAt <= 3600000 &&
    new Date(finished).toISOString() === result.finished_at.replace(/(:\d\d)Z$/, "$1.000Z");
if (count !== undefined && !TEST_MODE && (dated || !repeated)) {
    const expires = text.match(/\bsubscription_expires=([^ ]*)/)?.[1] ?? "";
    const observedAt = dated ? Math.min(finished, seenAt) : seenAt;
    const stored = flow.get("eva_subscription_lease_v1", "persistent");
    // A reading that is not newer never replaces the stored one; a stored time ahead of
    // the clock proves nothing and gives way. Without a sound time or count, not checked.
    if (!(stored?.observed_at >= observedAt && stored.observed_at <= result.observed_at)) {
        flow.set("eva_subscription_lease_v1", {
            observed_at: observedAt,
            active: dated && /^\d{1,3}$/.test(count) ? Number(count) : null,
            expires_at: /^\d{1,13}$/.test(expires) && Number(expires) <= 8.64e12 ? Number(expires) * 1000 : null
        }, "persistent");
    }
}
if (repeated) return null;
if (TEST_MODE) flow.set(key, result);
else flow.set(key, result, "persistent");
const failed = ["failed", "unavailable"].includes(status);
node.status({
    fill: failed ? "red" : status === "success" ? "green" : "yellow",
    shape: failed ? "ring" : "dot",
    text: status === "success"
        ? result.exposed + " expostas" + (result.changed ? " (+" + result.added + "/-" + result.removed + ")" : ", sem mudança")
        : status + (reason ? " (" + reason + ")" : "")
});
msg.payload = result;
if (TEST_MODE) return msg;
if (failed) {
    msg.observer_alert = {
        audience: "owner",
        copy_kind: "eva_exposure_update",
        copy_facts: { reason },
        title: "Atualização noturna: exposição para a Eva falhou",
        message: "A revisão noturna das entidades que a Eva pode ler não terminou. Motivo informado: " + (reason ?? "não informado") +
            ". A lista que a Eva já lê continua a mesma. O que fazer: abra a aba atualizacoes_diarias do Node-RED e confira o resultado."
    };
    node.error("host_update_stage_failed stage=eva-exposure request_id=" + requestId + " stage_exit=" + String(result.stage_exit) +
        " reason=" + String(reason ?? "none"), msg);
}
return null;
