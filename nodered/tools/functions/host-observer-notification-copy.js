const data = msg.payload;
const kind = data.incident_key.split("_", 1)[0];
const labelPt = `${{ resource: "recurso", observation: "observação" }[kind] ?? "serviço"} ${data.host_role}`;
const labelEn = `${{ resource: "resource", observation: "observation" }[kind] ?? "service"} ${data.host_role}`;
const failureEn = `A condition requiring attention was confirmed for ${labelEn}. ` +
    "Eva can use the MCP to check the cause and the next steps. This notice confirms the observation only.";

if (data.owner_escalation === true) {
    const original = msg.alert;
    const previousEn = original.translations?.en?.message ??
        (data.host_role ? failureEn : "Review the pending incident with Eva.");
    msg.alert = {
        title: "Incidente técnico ainda sem solução",
        message: "A Eva recebeu este incidente, mas ele continua pendente além do prazo configurado. " + original.message,
        severity: "warning",
        translations: { en: {
            title: "Host: technical incident still open",
            message: "Eva received this incident, and it remains open beyond the configured deadline. " + previousEn,
        } },
    };
    msg.observer_alert = { audience: "owner" };
    return msg;
}

const recovery = data.persistent_notification_operation === "dismiss";
const prefix = data.test_mode === true ? "TESTE — " : "";
msg.alert = {
    title: prefix + (recovery ? "Observação recuperada" : "Servidor exige atenção"),
    message: recovery ? `A observação de ${labelPt} voltou ao estado esperado. O incidente anterior foi encerrado.` :
        `Foi confirmada uma condição de atenção em ${labelPt}. A Eva pode consultar o MCP para verificar a causa e os próximos passos. ` +
        "Este aviso não comprova uma ação do assistente ou a saúde de todos os serviços.",
    severity: recovery ? "resolved" : "warning",
    translations: { en: {
        title: prefix + (recovery ? "Host: observation recovered" : "Host: attention required"),
        message: recovery ? `The observation for ${labelEn} returned to the expected state. The previous incident is closed.` : failureEn,
    } },
};
msg.observer_alert = { audience: "eva" };
return msg;
