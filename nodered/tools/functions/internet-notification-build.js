const { required_responses: required, failure_cycles: cycles } = msg.policy;
const targets = msg.internet_targets_total;
if (msg.internet_event === "down") {
    msg.notification = {
        id: "internet_connection_failure",
        title: "Internet indisponível",
        message: `A conexão com a internet foi perdida. Menos de ${required} dos ${targets} destinos responderam em ${cycles} ciclos consecutivos.`,
        severity: "warning",
        translations: { en: {
            title: "Internet: connection unavailable",
            message: `The internet connection was lost. Fewer than ${required} of ${targets} targets responded for ${cycles} consecutive checks.`
        } }
    };
} else if (msg.internet_event === "recovery") {
    const duration = msg.internet_state.last_outage_duration_s;
    const minutes = duration == null ? null : Math.max(1, Math.round(duration / 60));
    const suffix = minutes === null ? "" : ` após ${minutes} minuto(s) de indisponibilidade`;
    const suffixEn = minutes === null ? "" : ` after ${minutes} min of downtime`;
    msg.notification = {
        id: "internet_connection_recovered",
        dismiss_id: "internet_connection_failure",
        title: "Internet restabelecida",
        message: `A conexão com a internet voltou${suffix}.`,
        severity: "resolved",
        translations: { en: {
            title: "Internet: connection restored",
            message: `The internet connection returned${suffixEn}.`
        } }
    };
}
return msg;
