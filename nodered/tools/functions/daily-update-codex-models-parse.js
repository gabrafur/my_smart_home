// Normaliza o resultado da etapa codex-models. A linha do host traz só nomes de modelos
// do catálogo oficial e códigos estáticos; nenhuma credencial ou caminho privado.
const TEST_MODE = msg._daily_update_test === true || msg.payload?.test_mode === true;
const text = String(msg.payload ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 900);
if (!text) return null;
const status = text.match(/\bstatus=(running|success|failed|deferred|unavailable)\b/)?.[1];
const stage = text.match(/\bstage=([a-z-]+)\b/)?.[1] ?? null;
if (!status || stage !== "codex-models") {
    if (!TEST_MODE) node.error("host_update_stage_result_unrecognized expected=codex-models", msg);
    return null;
}
const slug = (key) => text.match(new RegExp("\\b" + key + "=(gpt-[0-9]{1,3}(?:\\.[0-9]{1,3})?-[a-z]{2,16})(?= |$)"))?.[1] ?? null;
const code = (key) => text.match(new RegExp("\\b" + key + "=([a-z][a-z0-9_]{0,63})(?= |$)"))?.[1] ?? null;
const exit = text.match(/\bstage_exit=(\d+)\b/)?.[1];
const requestId = text.match(/\brequest_id=([^ ]+)/)?.[1] ?? "unknown";
const result = {
    version: 1, stage, request_id: requestId, status,
    started_at: text.split(" ").find(t=>t.startsWith("started_at="))?.slice(11) ?? null,
    finished_at: text.split(" ").find(t=>t.startsWith("finished_at="))?.slice(12) ?? null,
    production: text.split(" ").includes("mode=production"),
    stage_exit: exit === undefined ? null : Number(exit),
    newest: { luna: slug("luna"), terra: slug("terra"), sol: slug("sol"), astra: slug("astra") },
    config: code("config"),
    maintenance: code("maintenance"),
    maintenance_model: slug("maintenance_model"),
    reason: code("reason"),
    test_mode: TEST_MODE,
    observed_at: Date.now()
};
result.signature = [stage, requestId, status].join(":");
const key = TEST_MODE ? "host_update_codex-models_last_result_v1__test" : "host_update_codex-models_last_result_v1";
const previous = TEST_MODE ? flow.get(key) : flow.get(key, "persistent");
if (!TEST_MODE && previous?.signature === result.signature) return null;
if (TEST_MODE) flow.set(key, result);
else flow.set(key, result, "persistent");
const failed = ["failed", "unavailable"].includes(status);
// Manutenção ocupada é estado esperado: a etapa termina e a próxima noite tenta de novo.
const waiting = status === "success" && result.maintenance === "refused";
const maintenanceText = { updated: "manutenção → " + (result.maintenance_model ?? "?"), current: "manutenção atual", refused: "manutenção adiada (" + (result.reason ?? "?") + ")" };
node.status({
    fill: failed ? "red" : waiting ? "yellow" : status === "success" ? "green" : "yellow",
    shape: failed ? "ring" : "dot",
    text: status === "success"
        ? "Sol " + (result.newest.sol ?? "?") + " · " + (maintenanceText[result.maintenance] ?? "manutenção ?")
        : status + (result.reason ? " (" + result.reason + ")" : "")
});
msg.payload = result;
if (TEST_MODE) return msg;
if (failed) {
    msg.observer_alert = {
        audience: "owner",
        copy_kind: "codex_models_update",
        copy_facts: { reason: result.reason },
        title: "Atualização noturna: modelos do Codex falharam",
        message: "A consulta noturna do modelo mais novo de cada categoria do Codex não terminou. Motivo informado: " + (result.reason ?? "não informado") +
            ". Os modelos em uso continuam os mesmos. O que fazer: abra a aba atualizacoes_diarias do Node-RED e confira o resultado."
    };
    node.error("host_update_stage_failed stage=codex-models request_id=" + requestId + " stage_exit=" + String(result.stage_exit) +
        " reason=" + String(result.reason ?? "none"), msg);
}
return null;
