// Normaliza o resultado da etapa tailscale. A linha do host traz só versões do pacote e códigos
// estáticos (estado do daemon, configuração serve/funnel, volta à versão anterior); nenhum peer,
// endereço, chave ou nome de máquina.
const TEST_MODE = msg._daily_update_test === true || msg.payload?.test_mode === true;
const text = String(msg.payload ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 900);
if (!text) return null;
const status = text.match(/\bstatus=(running|success|failed|deferred|unavailable)\b/)?.[1];
const stage = text.match(/\bstage=([a-z-]+)\b/)?.[1] ?? null;
if (!status || stage !== "tailscale") {
    if (!TEST_MODE) node.error("host_update_stage_result_unrecognized expected=tailscale", msg);
    return null;
}
const version = (key) => text.match(new RegExp("\\b" + key + "=([0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,4}(?:[-+~][0-9a-z.+~-]{1,40})?)(?= |$)"))?.[1] ?? null;
const code = (key) => text.match(new RegExp("\\b" + key + "=([a-z][a-z0-9_]{0,63})(?= |$)"))?.[1] ?? null;
const exit = text.match(/\bstage_exit=(\d+)\b/)?.[1];
const requestId = text.match(/\brequest_id=([^ ]+)/)?.[1] ?? "unknown";
const result = {
    version: 1, stage, request_id: requestId, status,
    started_at: text.split(" ").find(t=>t.startsWith("started_at="))?.slice(11) ?? null,
    finished_at: text.split(" ").find(t=>t.startsWith("finished_at="))?.slice(12) ?? null,
    production: text.split(" ").includes("mode=production"),
    stage_exit: exit === undefined ? null : Number(exit),
    outcome: code("tailscale"),
    from: version("from"),
    to: version("to"),
    backend: code("backend"),
    serve: code("serve"),
    rollback: code("rollback"),
    reason: code("reason"),
    test_mode: TEST_MODE,
    observed_at: Date.now()
};
result.signature = [stage, requestId, status].join(":");
const key = TEST_MODE ? "host_update_tailscale_last_result_v1__test" : "host_update_tailscale_last_result_v1";
const previous = TEST_MODE ? flow.get(key) : flow.get(key, "persistent");
if (!TEST_MODE && previous?.signature === result.signature) return null;
if (TEST_MODE) flow.set(key, result);
else flow.set(key, result, "persistent");
const failed = ["failed", "unavailable"].includes(status);
node.status({
    fill: failed ? "red" : status === "success" ? "green" : "yellow",
    shape: failed ? "ring" : "dot",
    text: status === "success"
        ? (result.outcome === "updated" ? "Tailscale " + (result.from ?? "?") + " → " + (result.to ?? "?") : "Tailscale " + (result.from ?? "?") + " atual")
        : status + (result.reason ? " (" + result.reason + ")" : "")
});
msg.payload = result;
if (TEST_MODE) return msg;
if (failed) {
    const restored = result.rollback === "verified" ? " A versão anterior foi reinstalada e o Tailscale voltou a funcionar." :
        result.rollback === "unconfirmed" ? " A volta à versão anterior não foi confirmada: o acesso remoto pode estar fora do ar." :
        " Nada foi trocado.";
    msg.observer_alert = {
        audience: "owner",
        copy_kind: "tailscale_update",
        copy_facts: { version: result.to, reason: result.reason, rollback: result.rollback },
        title: "Atualização noturna: Tailscale " + (result.rollback === "unconfirmed" ? "precisa de atenção" : "não foi atualizado"),
        message: "A atualização noturna do Tailscale " + (result.to ? "para " + result.to + " " : "") + "não terminou. Motivo informado: " +
            (result.reason ?? "não informado") + "." + restored +
            " O que fazer: abra a aba atualizacoes_diarias do Node-RED e confira o resultado."
    };
    node.error("host_update_stage_failed stage=tailscale request_id=" + requestId + " stage_exit=" + String(result.stage_exit) +
        " reason=" + String(result.reason ?? "none") + " rollback=" + String(result.rollback ?? "none"), msg);
}
return null;
