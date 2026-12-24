const {role, reason, test, now, open, since} = msg;
const names = { garage:["Garagem", "Garage"], pedestrian:["Entrada de pedestres","Pedestrian gate"], office:["Escritório","Office"] };
const [pt, en] = names[role];
const [fact, english] = {
    prolonged: ["Contato fora da posição fechada. Não há confirmação de fechamento. O que fazer: confira o acesso no local.", "Contact away from the closed position. Closure is unconfirmed. What to do: check the entrance in person."],
    missing: ["Rádio online sem leitura válida recente. A posição é desconhecida. O que fazer: verifique o sensor e o ímã.", "Radio online without a recent valid report. Position unknown. What to do: check the sensor and magnet."],
    battery: ["Bateria baixa. A leitura pode parar. O que fazer: confira a pilha do sensor.", "Low battery. Reports may stop. What to do: check the sensor battery."]
}[reason];
const mark = test ? "TESTE — " : "";
const severity = open ? "warning" : "resolved";
const body = {
    audience:"owner", severity,
    title:mark + "Acessos: " + pt,
    message:open ? fact : ({prolonged:"Fechamento confirmado.",missing:"Leitura retomada.",battery:"Bateria normalizada."})[reason] + " Aviso encerrado. O que fazer: nenhuma ação necessária.",
    translations:{en:{title:mark + "Access: " + en,
        message:open ? english : ({prolonged:"Closure confirmed.",missing:"Reading restored.",battery:"Battery normal."})[reason] + " Notice closed. What to do: no action needed."}}
};
const stamp = new Date(now).toISOString();
return {
    _global_observer_test:test, observer_alert:body, alert:body,
    payload:{test_mode:test, observer_kind:"domain_alert", incident_key:"access_" + role + "_" + reason,
        flow_id:"cctv_monitor_tab", source_id:"cctv_monitor_access_lifecycle",
        reason:open ? "open" : "closed", access_reason:reason, severity, mobile_notification:true,
        persistent_notification_operation:open ? "create" : "dismiss",
        source_observed_at:stamp, source_time_kind:"producer_observation",
        first_detected_at:new Date(since).toISOString(), policy_decided_at:stamp}
};
