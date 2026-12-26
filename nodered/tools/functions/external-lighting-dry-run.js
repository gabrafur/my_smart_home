const result = { version: 1, simulated: true, dispatched: false,
    mqtt_sent: false, alexa_called: false, mobile_notification_sent: false,
    reason: msg.external_voice_request ? "voice_announcement" : msg.external_sunset_result ? "sunset_announcement" : msg.zigbee_error ? "zigbee_offline"
        : msg.external_lighting_recovery_candidate ? "recovery_prompt" : "command_confirmed",
    completed_at: Date.now() };
if (msg.external_sunset_result) {
    result.outcome = msg.external_sunset_result.outcome;
    result.announcement = msg.notify_text;
}
flow.set("external_lighting_last_dry_run_v1", result);
node.status({ fill: "blue", shape: "dot", text: `TESTE: ${result.reason}; nenhum efeito` });
return null;
