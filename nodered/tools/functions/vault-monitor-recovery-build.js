const { key, now, test_mode: testMode, current } = msg.vault;
// Plain pt-BR text; layout and markers come from the hub (docs/NOTIFICACOES_PADRAO.md).
const text = {
    report: ["Cofre: monitor voltou a atualizar", "O publicador de saúde do cofre voltou a enviar o estado."],
    broker: ["Cofre: serviço voltou", "O serviço do cofre voltou a funcionar. Se ele reiniciou, o cofre fica bloqueado até ser destravado."],
    edge: ["Cofre: conector do Claude restabelecido", "O conector do Claude para o cofre voltou a funcionar."],
    tunnel: ["Cofre: túnel do ChatGPT restabelecido", "O túnel do ChatGPT para o cofre voltou a funcionar."],
    rotation: ["Cofre: rotação de senha resolvida", "Não há mais rotação com falha ao salvar no Bitwarden."],
    session: ["Cofre: destravado", "O cofre foi destravado e voltou a aceitar pedidos. Se não foi você, trave pelo Home Assistant ou execute raspberry-vault lock no Raspberry."]
}[key];
current.phase = "healthy";
current.incident_open = false;
current.last_recovery_at = new Date(now).toISOString();
current.last_notification_at = null;
current.notified_reason = null;
current.recovery_started_at = null;
const notification = {
    ...msg, _vault_test: testMode, _vault_side_effect: "notification",
    payload: { test_mode: testMode, observer_kind: `vault_${key}_recovered` },
    notification: {
        id: `vault_${key}_recovered`, dismiss_id: `vault_${key}_failure`,
        title: testMode ? `TESTE — ${text[0]}` : text[0], message: text[1],
        severity: "resolved"
    }
};
return [notification, msg];
