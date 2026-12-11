const reasons = {
    authentication_required: ["a VPN requer nova autenticação", "the VPN requires sign-in again"],
    backend_stopped: ["o serviço da VPN está parado", "the VPN service is stopped"],
    backend_unavailable: ["o backend da VPN não está operacional", "the VPN backend is unavailable"],
    status_command_failed: ["a consulta local de estado falhou", "the local status check failed"],
    status_timeout: ["a consulta local de estado excedeu o tempo limite", "the local status check timed out"],
    invalid_status: ["o serviço retornou estado inválido", "the service returned an invalid status"],
    vpn_not_detected: ["a VPN instalada não foi detectada pelo publicador", "the reporter did not detect the installed VPN"],
    telemetry_stale: ["o monitor do host deixou de atualizar o estado", "the host monitor stopped reporting status"],
    not_online: ["a VPN não está conectada", "the VPN is disconnected"]
};
const prefix = msg._vpn_test ? "TESTE — " : "";
const [reason, reasonEn] = reasons[msg.vpn.failure_reason] ?? reasons.not_online;
const { failure_confirm_s: down, recovery_confirm_s: up } = msg.policy;
const [severity, title, message, titleEn, messageEn] = msg.notification.dismiss_id
    ? ["resolved", "VPN Tailscale recuperada", `A VPN Tailscale voltou a ficar online e permaneceu estável por ${up} segundos.`,
        "Tailscale VPN: restored", `The Tailscale VPN is back online and stayed stable for ${up} seconds.`]
    : ["warning", "VPN Tailscale indisponível", `A internet está disponível, mas a VPN Tailscale permanece fora do ar há pelo menos ${down} segundos: ${reason}.`,
        "Tailscale VPN: unavailable", `The internet is online, but the Tailscale VPN has been down for at least ${down} seconds: ${reasonEn}.`];
Object.assign(msg.notification, {
    title: prefix + title, message, severity,
    translations: { en: { title: prefix + titleEn, message: messageEn } }
});
return msg;
