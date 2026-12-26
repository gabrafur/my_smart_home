const reasons = {
  authentication_required: ["falta autorizar de novo", "sign in again"],
  backend_stopped: ["o serviço está parado", "the service is stopped"],
  backend_unavailable: ["o serviço não responde", "the service does not respond"],
  status_command_failed: ["a consulta falhou", "the check failed"],
  status_timeout: ["a consulta demorou demais", "the check timed out"],
  invalid_status: ["o estado recebido é inválido", "the status is invalid"],
  vpn_not_detected: ["o host não a detectou", "the host did not detect it"],
  telemetry_stale: ["o host deixou de informar", "the host stopped reporting"],
  not_online: ["ela não está conectada", "it is disconnected"]
};
const prefix = msg._vpn_test ? "TESTE — " : "";
const [reason, reasonEn] = reasons[msg.vpn.failure_reason] ?? reasons.not_online;
const { role, current: { label = "Tailscale" } } = msg.vpn;
const [effect, effectEn] = role === "vpn_backup"
  ? ["O acesso reserva pode falhar.", "Backup access may fail."]
  : ["O acesso de fora de casa pode falhar.", "Remote access may fail."];
const { failure_confirm_s: down, recovery_confirm_s: up } = msg.policy;
const [severity, status, message, statusEn, messageEn] = msg.notification.dismiss_id
  ? ["resolved", "recuperada", `Ela está estável há ${up} segundos. O que fazer: nenhuma ação é necessária.`,
    "restored", `It has been stable for ${up} seconds. What to do: no action is needed.`]
  : ["warning", "indisponível", `Há internet, mas o monitor não confirma a VPN há pelo menos ${down} segundos: ${reason}. ${effect} O que fazer: confira o ${label} no Raspberry Pi.`,
    "unavailable", `Internet is online, but the monitor has not confirmed the VPN for at least ${down} seconds: ${reasonEn}. ${effectEn} What to do: check ${label} on the Raspberry Pi.`];
Object.assign(msg.notification, {
  title: `${prefix}VPN ${label}: ${status}`, message, severity,
  translations: { en: { title: `${prefix}${label} VPN: ${statusEn}`, message: messageEn } }
});
return msg;
