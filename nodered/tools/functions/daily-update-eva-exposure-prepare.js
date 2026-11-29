// Pedido da etapa noturna de exposição para a Eva. Só monta o pedido; quem decide o
// que fica exposto é o helper root no host, com as regras versionadas.
const TEST_MODE = msg._daily_update_test === true || msg.payload?.test_mode === true;
msg._daily_update_test = TEST_MODE;
msg.payload = {
    version: 1,
    event: "host_update_stage_requested",
    stage: "eva-exposure",
    source: TEST_MODE ? "manual_test" : (msg.payload?.source ?? "schedule"),
    test_mode: TEST_MODE,
    requested_at: new Date().toISOString()
};
node.status({ fill: TEST_MODE ? "blue" : "green", shape: "dot", text: TEST_MODE ? "TESTE preparado" : "revisão solicitada" });
return msg;
