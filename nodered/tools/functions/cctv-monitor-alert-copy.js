// Presentation only: bilingual text and the domain-alert contract for the
// decided event. Times stay ISO for the hub to localize. Audience is the
// owner: a camera outage needs a person on site, Eva cannot fix it.
const a = msg.cctv_alert;
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
const join = (items, and) => items.length < 2 ? items[0]
    : items.slice(0, -1).join(", ") + ` ${and} ` + items[items.length - 1];
const nvr = a.target === "nvr";
const ids = nvr ? [] : Object.keys(a.members).sort();
const first = nvr ? a.since : Math.min(...ids.map((id) => a.members[id]));
const many = ids.length > 1;
const cams = (word) => ids.map((id) => `${word} ${id} (${a.labels[id] ?? id})`);
let pt;
let en;
if (nvr && a.event === "open") {
    pt = ["CFTV: gravador sem resposta", `O gravador das câmeras (NVR) não responde na rede desde ${iso(first)}. O painel Segurança fica sem imagem ao vivo e a gravação pode ter parado. O que fazer: confira se o NVR está ligado e com o cabo de rede conectado.`];
    en = ["CCTV: recorder not responding", `The camera recorder (NVR) has not responded on the network since ${iso(first)}. The Security dashboard has no live video and recording may have stopped. What to do: check that the NVR is powered on and its network cable is connected.`];
} else if (nvr) {
    const minutes = Math.max(1, Math.round((a.recovered_at - first) / 60000));
    pt = ["CFTV: gravador voltou a responder", `O gravador das câmeras (NVR) voltou a responder depois de ${minutes} min sem resposta, desde ${iso(first)}. O painel Segurança volta a mostrar as câmeras.`];
    en = ["CCTV: recorder responding again", `The camera recorder (NVR) is responding again after ${minutes} min without response, since ${iso(first)}. The Security dashboard shows the cameras again.`];
} else if (a.event === "closed") {
    pt = ["CFTV: câmeras voltaram a responder", `Todas as câmeras monitoradas voltaram a responder. O incidente aberto desde ${iso(first)} foi encerrado.`];
    en = ["CCTV: cameras responding again", `Every monitored camera is responding again. The incident open since ${iso(first)} was closed.`];
} else {
    pt = [many ? `CFTV: ${ids.length} câmeras sem resposta` : "CFTV: câmera sem resposta",
        `Sem resposta desde ${iso(first)}: ${join(cams("câmera"), "e")}. O gravador segue respondendo, mas ${many ? "esses canais ficam" : "esse canal fica"} sem imagem ao vivo e ${many ? "podem" : "pode"} não estar gravando. O que fazer: confira a alimentação e o cabo de rede da câmera.`];
    en = [many ? `CCTV: ${ids.length} cameras not responding` : "CCTV: camera not responding",
        `Not responding since ${iso(first)}: ${join(cams("camera"), "and")}. The recorder is still responding, but ${many ? "these channels have" : "this channel has"} no live video and may not be recording. What to do: check the camera's power and network cable.`];
}
const mark = (title) => a.test ? "TESTE — " + title : title;
const open = a.event !== "closed";
const severity = !open ? "resolved" : nvr ? "critical" : "warning";
const body = {
    audience: "owner", severity, title: mark(pt[0]), message: pt[1],
    translations: { en: { title: mark(en[0]), message: en[1] } }
};
return {
    _global_observer_test: a.test, observer_alert: body, alert: body,
    payload: {
        test_mode: a.test, observer_kind: "domain_alert",
        incident_key: nvr ? "cctv_nvr_offline" : "cctv_channels_offline",
        flow_id: "cctv_monitor_tab",
        source_id: nvr ? "cctv_monitor_nvr_lifecycle" : "cctv_monitor_channels_lifecycle",
        reason: a.event, severity,
        mobile_notification: a.event !== "shrunk",
        persistent_notification_operation: open ? "create" : "dismiss",
        source_observed_at: iso(open ? first : (a.recovered_at ?? a.now)),
        source_time_kind: "producer_observation",
        first_detected_at: iso(first), policy_decided_at: iso(a.now)
    }
};
