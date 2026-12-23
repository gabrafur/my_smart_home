const data = msg._observer_event;
msg.payload = { test_mode: data.test_mode, observer_kind: "node_error",
    flow_id: data.flow_id, source_id: data.source_id,
    failure_class: data.classification, error_key: data.key,
    first_detected_at: new Date(data.now).toISOString(), policy_decided_at: new Date(data.now).toISOString() };
const tailored = msg.observer_alert && typeof msg.observer_alert === "object" ? msg.observer_alert : {};
const title = String(tailored.title ?? "").replace(/[\r\n]+/g, " ").slice(0, 140);
const message = String(tailored.message ?? "").replace(/[\r\n]+/g, " ").slice(0, 600);
msg.payload.producer_diagnosis = Boolean(title && message);
// Producer verdict: a non-urgent failure (services ready) may wait for the morning push.
if (msg.payload.producer_diagnosis && tailored.push_timing === "morning") msg.payload.push_timing = "morning";
msg.alert = title && message ? { title: data.test_mode ? `TESTE — ${title}` : title, message } : {
    title: data.test_mode ? "TESTE — Falha em fluxo Node-RED" : "Falha em fluxo Node-RED",
    message: `Um passo do fluxo “${data.flow_label}” terminou com ${data.classification}: o nó “${data.source_name}” não concluiu o que devia. ` +
        `Onde olhar: aba “${data.flow_label}” do Node-RED, nesse nó. ` +
        `O mesmo erro só será avisado de novo daqui a ${data.policy.reminder_hours} horas.`
};
if (!msg.payload.producer_diagnosis && data.flow_id === "ea0a6aa0d24ff863" &&
    ["people_visual_primary_icloud_update", "people_visual_secondary_icloud_update"].includes(data.source_id)) {
    const primary = data.source_id === "people_visual_primary_icloud_update";
    const prefix = data.test_mode ? "TESTE — " : "";
    msg.alert = {
        title: prefix + "iCloud: falha no perfil " + (primary ? "principal" : "secundário"),
        message: "O iCloud não atualizou a localização. A casa ainda pode usar o aplicativo. O que fazer: se a falha persistir, confira a integração iCloud no Home Assistant.",
        severity: "warning",
        translations: { en: {
            title: prefix + "iCloud: " + (primary ? "primary" : "secondary") + " profile failed",
            message: "iCloud could not refresh the location. The app may still provide it. What to do: if this persists, check the iCloud integration in Home Assistant."
        } }
    };
}
if (msg.payload.producer_diagnosis) {
    msg.alert.severity = tailored.severity;
    msg.alert.translations = tailored.translations;
    msg.alert.copy_kind = tailored.copy_kind;
    msg.alert.copy_facts = tailored.copy_facts;
} else {
    msg.alert.copy_facts = { node: data.source_name, flow: data.flow_label,
        classification: data.classification, reminderHours: data.policy.reminder_hours };
}
// Audience rule (docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md, "Público do alerta").
// Eva only: a software fault she can repair through the MCP, with no owner action and
// no household function lost. Everything else, or any doubt, reaches the owner.
// A producer decides with observer_alert.audience ("eva" | "owner"); without it a
// diagnosed alert belongs to the owner, and an undiagnosed code fault is Eva's only
// inside the technical tabs below. Still failing 24 h later, it reaches the owner.
const EVA_TECHNICAL_TABS = new Set(["daily_host_updates_tab", "host_memory_guardian_tab",
    "local_ai_rtx_recovery_tab", "weekly_docs_review_tab", "codex_alertas_tab",
    "storage_health_tab", "recorder_retention_tab", "git_backup_tab"]);
// Interruptions and unavailability keep their maintenance-aware owner route.
const EVA_CODE_FAULTS = new Set(["erro de execução"]);
const EVA_ESCALATION_MS = 24 * 3600000;
if (![undefined, "eva", "owner"].includes(tailored.audience)) throw Error("observer_alert_audience_invalid");
const evaFixable = tailored.audience === "eva" || (tailored.audience === undefined &&
    !msg.payload.producer_diagnosis && EVA_TECHNICAL_TABS.has(data.flow_id) &&
    EVA_CODE_FAULTS.has(data.classification));
let evaCopy;
if (evaFixable) {
    // Escalated or not, a repeat proves the shared notice is still current (eva-quiet node).
    if (data.state?.errors?.[data.key]) data.state.errors[data.key].eva_technical = true;
    data.state.eva_technical_seen_at = data.now;
    if (data.store) flow.set(data.state_key, data.state, data.store);
    else flow.set(data.state_key, data.state);
    const firstSeen = Number(data.state?.errors?.[data.key]?.first_seen_at ?? data.now);
    const since = new Date(Number.isFinite(firstSeen) ? firstSeen : data.now).toISOString();
    const forEva = (note) => ({ title: msg.alert.title, message: (msg.alert.message +
        ` Para a Eva corrigir pelo MCP: aba ${data.flow_id}, nó ${data.source_id} (${data.source_name}), ` +
        `classe ${data.classification}, visto desde ${since}. ${note}`).slice(0, 1500) });
    const evaRoute = { notification_audience: "eva_private", incident_key: "nodered_technical_fault",
        shadow_fallback: false, mobile_notification: false, persistent_notification_operation: "create" };
    const evaPolicy = { delivery_mode: "exclusive", audit_retention_days: 30, transport_confirm_ms: 120000 };
    if (data.now - firstSeen >= EVA_ESCALATION_MS) {
        // The owner's alert does not pass through Eva's durable queue. Renew her notice there
        // too: its age is what survives a crash and proves the fault stopped (eva-quiet node).
        const renewed = data.state.eva_technical_renewed_at;
        const age = data.now - renewed;
        if (!data.test_mode && !(age >= 0 && age < Number(data.policy.reminder_hours) * 3600000)) {
            data.state.eva_technical_renewed_at = data.now;
            if (data.store) flow.set(data.state_key, data.state, data.store);
            else flow.set(data.state_key, data.state);
            evaCopy = { payload: { ...msg.payload, ...evaRoute }, _eva_policy: evaPolicy,
                alert: forEva("O proprietário também recebe este aviso.") };
        }
        msg.payload.audience_escalated = true;
        msg.alert.message = (msg.alert.message + ` A Eva recebe este erro desde ${since} e ele continua.`).slice(0, 700);
        msg.alert.audience_escalated_since = since;
    } else {
        // Owner's choice (2026-12-23): a daily update fault also shows in the HA panel, no push.
        const h = data.policy.reminder_hours, node = data.source_name, t = data.test_mode ? "TESTE — " : "";
        const panel = tailored.audience === undefined && data.flow_id === "daily_host_updates_tab" ? {
            payload: { ...msg.payload, mobile_notification: false },
            alert: { severity: "warning", title: t + "Atualização diária: erro técnico",
                message: `O passo “${node}” da atualização diária terminou com erro de execução. A Eva já recebeu o erro para corrigir. ` +
                    `Sem push no celular; se ainda ocorrer em 24 h, o aviso chega também ao celular. O que fazer: nada por enquanto. ` +
                    `O mesmo erro só será avisado de novo daqui a ${h} horas.`,
                translations: { en: { title: t + "Daily update: technical error",
                    message: `The “${node}” step of the daily update ended with an execution error. Eva has already received it to fix. ` +
                        `No phone push; if it still occurs after 24 h, the notice also reaches your phone. What to do: nothing for now. ` +
                        `This error will only be reported again after ${h} hours.` } } } } : null;
        Object.assign(msg.payload, evaRoute);
        msg._eva_policy = evaPolicy;
        msg.alert = forEva(panel ? "O proprietário vê só o aviso do Home Assistant, sem push, até 24 h."
            : "Sem aviso ao proprietário enquanto não passar de 24 h.");
        if (panel) return [[msg, panel], null];
    }
}
return evaCopy ? [msg, evaCopy] : msg;
