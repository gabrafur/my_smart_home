// Pedido da etapa noturna do Tailscale. Só monta o pedido; a versão candidata, a troca do pacote,
// a conferência do daemon e a volta à versão anterior ficam no helper root do host.
const TEST_MODE = msg._daily_update_test === true || msg.payload?.test_mode === true;
msg._daily_update_test = TEST_MODE;
msg.payload = {
    version: 1,
    event: "host_update_stage_requested",
    stage: "tailscale",
    source: TEST_MODE ? "manual_test" : (msg.payload?.source ?? "schedule"),
    test_mode: TEST_MODE,
    requested_at: new Date().toISOString()
};
node.status({ fill: TEST_MODE ? "blue" : "green", shape: "dot", text: TEST_MODE ? "TESTE preparado" : "atualização solicitada" });
return msg;
