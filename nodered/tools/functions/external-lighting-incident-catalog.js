if (!msg.alert) return msg;
const labels = { lampada_varanda: "porch light", lampadas_garagem: "garage lights",
    refletores_jardim: "garden floodlights", abajour_sala_de_estar: "living-room lamp" };
const causes = { nwk_no_route: "no Zigbee route", mac_no_ack: "no device response",
    mac_channel_access_failure: "radio channel busy", delivery_failed: "delivery failed", timeout: "timed out" };
const targetNotice = msg.external_target_notice;
const recovered = msg.payload.recovery === true || msg.payload.persistent_notification_operation === "dismiss";
const expected = targetNotice?.expected ?? msg.external_confirmation?.devices[0]?.expected;
const intention = expected === "on" ? "on" : "off";
let title;
let message;
if (recovered) {
    title = "Outdoor lighting: state confirmed";
    message = "All affected devices reported the expected state after the latest command.";
} else if (targetNotice) {
    title = "Outdoor lighting: command unconfirmed";
    const failed = targetNotice.targets.filter((target) => target.verdict === "failed")
        .map((target) => `${labels[target.id]} (${causes[target.failure_code] ?? "unclassified failure"})`);
    const confirmed = targetNotice.targets.filter((target) => target.verdict === "confirmed")
        .map((target) => labels[target.id]);
    message = `No Zigbee confirmation for the command to turn ${intention}: ${failed.join(", ")}.` +
        (confirmed.length ? ` Confirmed: ${confirmed.join(", ")}.` : "") +
        " The command was not repeated. What to do: check the device and its Zigbee route.";
} else {
    title = "Outdoor lighting: unexpected state";
    const mismatch = msg.external_confirmation.devices.filter((device) => device.reason === "mismatch")
        .map((device) => `${labels[device.id]} reported ${device.state} instead of ${device.expected}`);
    message = `The command to turn ${intention} could not be confirmed. ${mismatch.join(". ")}. ` +
        "The command was not repeated. What to do: check the affected device.";
}
if (msg.payload.test_mode === true && msg.alert.title.startsWith("TESTE")) {
    title = "TESTE — " + title;
    message = "TESTE: " + message;
}
msg.alert.severity = recovered ? "resolved" : "warning";
msg.alert.translations = { en: { title, message } };
return msg;
