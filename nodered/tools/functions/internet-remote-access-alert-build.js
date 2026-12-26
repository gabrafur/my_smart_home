msg._global_observer_test = msg._internet_test === true;
msg.payload = {
    test_mode: msg._internet_test === true,
    observer_kind: "domain_alert",
    incident_key: "remote_access_ssh_unavailable",
    reason: String(msg.remote_access_state?.reason ?? "ssh_unavailable")
};
msg.alert = {
    severity: "warning",
    translations: { "pt-BR": {
        mobile_message: "A internet está online, mas o acesso SSH ou o App Server do Codex não ficou pronto. A recuperação automática do Codex foi pedida, quando segura. O que fazer: se continuar, confira esses acessos na casa."
    }, en: {
        mobile_message: "The internet is online, but SSH or the Codex App Server did not become ready. Automatic Codex recovery was requested when safe. What to do: if it continues, check both at home.",
        title: "Raspberry Pi: remote access unavailable",
        message: "The internet is online, but SSH or the Codex App Server did not become ready within the configured confirmation period. Automatic Codex recovery was requested when safe. The VPN monitor handles Tailscale separately."
    } },
    title: "Acesso remoto ao Raspberry indisponível",
    message: "A internet está online, mas o acesso SSH ou o App Server do Codex não ficou pronto após a confirmação configurada. A recuperação automática do Codex foi solicitada quando segura. O Tailscale é tratado separadamente no fluxo monitoramento_vpn."
};
delete msg.error;
return msg;
