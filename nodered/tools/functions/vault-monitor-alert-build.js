const { key, reason, now, test_mode: testMode, current } = msg.vault;
const s = msg.policy.failure_confirm_s;
// Plain pt-BR text; layout and markers come from the hub (docs/NOTIFICACOES_PADRAO.md).
const unit = { inactive: "parado", failed: "com falha", activating: "reiniciando", deactivating: "parando", unknown: "em estado desconhecido" };
const lock = {
    locked: "O cofre está travado sem sessão guardada (trava completa ou reinício sem sessão)",
    session_expired: "A sessão do cofre expirou por inatividade ou por idade máxima",
    unauthenticated: "A conta do Bitwarden foi desconectada do Raspberry",
    paused_home_assistant: "O cofre foi travado pelo Home Assistant",
    paused_chatgpt: "O cofre foi travado a pedido feito à Eva",
    paused_claude: "O cofre foi travado a pedido feito ao Claude",
    paused_owner: "O cofre foi travado pelo terminal do Raspberry"
};
const unlockHint = reason === "unauthenticated" ? "executar raspberry-vault login e depois raspberry-vault unlock no Raspberry"
    : String(reason).startsWith("paused_") ? "usar o botão Destravar cofre de senhas no Home Assistant"
    : "executar raspberry-vault unlock no Raspberry";
const state = unit[reason] ?? unit.unknown;
const text = {
    report: ["Cofre: monitor sem atualização", `O publicador de saúde do cofre não atualiza há pelo menos ${msg.policy.report_stale_s + s} segundos; o estado do cofre não está sendo acompanhado.`],
    broker: ["Cofre: serviço fora do ar", `O serviço do cofre está ${state} há pelo menos ${s} segundos. Pedidos de login, rotação e organização do Bitwarden pelo ChatGPT, Codex, Dot ou Claude vão falhar.`],
    edge: ["Cofre: conector do Claude fora do ar", `O conector do Claude para o cofre está habilitado, mas ${state} há pelo menos ${s} segundos; o Claude não alcança o cofre.`],
    tunnel: ["Cofre: túnel do ChatGPT fora do ar", `O túnel do ChatGPT para o cofre está habilitado, mas ${state} há pelo menos ${s} segundos; o plugin do cofre não responde.`],
    rotation: ["Cofre: rotação de senha exige atenção", `${reason} rotação(ões) não conseguiram salvar a senha nova no Bitwarden. A senha pendente foi preservada no item; peça ao agente o status da rotação antes de tentar de novo.`],
    session: ["Cofre: travado", `${lock[reason] ?? lock.locked}. Pedidos que usam o Bitwarden vão falhar até você ${unlockHint}.`]
}[key];
current.incident_open = true;
current.last_notification_at = now;
current.notified_reason = reason;
const notification = {
    ...msg, _vault_test: testMode, _vault_side_effect: "notification",
    payload: { test_mode: testMode, observer_kind: `vault_${key}_failure` },
    notification: { id: `vault_${key}_failure`, title: testMode ? `TESTE — ${text[0]}` : text[0], message: text[1] }
};
return [notification, msg];
