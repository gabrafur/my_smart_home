// Pedido da etapa noturna dos modelos Codex. Só monta o pedido; o modelo mais novo de cada
// categoria vem do catálogo oficial no host, e o helper root só avança a manutenção dentro do Sol.
const TEST_MODE = msg._daily_update_test === true || msg.payload?.test_mode === true;
msg._daily_update_test = TEST_MODE;
msg.payload = {
    version: 1,
    event: "host_update_stage_requested",
    stage: "codex-models",
    source: TEST_MODE ? "manual_test" : (msg.payload?.source ?? "schedule"),
    test_mode: TEST_MODE,
    requested_at: new Date().toISOString()
};
node.status({ fill: TEST_MODE ? "blue" : "green", shape: "dot", text: TEST_MODE ? "TESTE preparado" : "consulta solicitada" });
return msg;
