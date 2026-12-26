const elapsedText = (total, locale) => {
    const parts = [["day", Math.floor(total / 1440)], ["hour", Math.floor(total / 60) % 24], ["minute", total % 60]]
        .filter(([unit, value]) => value > 0 || (total === 0 && unit === "minute"))
        .map(([unit, value]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value));
    return new Intl.ListFormat(locale, { type: "conjunction" }).format(parts);
};
// Presentation only: bilingual text and the domain-alert contract for the
// decided event. Times stay ISO for the hub to localize. Audience is the
// owner: a camera outage needs a person on site, Eva cannot fix it.
const a = msg.cctv_alert;
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
const join = (items, and) => items.length < 2 ? items[0]
    : items.slice(0, -1).join(", ") + ` ${and} ` + items[items.length - 1];
const ids = a.target === "channels" ? Object.keys(a.members).sort() : [];
const first = a.target === "channels" ? a.first_since : a.since;
const many = ids.length > 1;
const cams = (word) => ids.map((id) => `${word} ${id} (${a.labels[id] ?? id})`);
const open = !["closed", "retired"].includes(a.event);
const key = `${a.target}:${open ? "open" : a.event}`;
const copy = {
    "nvr:open": [["CFTV: gravador sem resposta", `O gravador das câmeras (NVR) não responde na rede desde ${iso(first)}. O painel Segurança fica sem imagem ao vivo e a gravação pode ter parado. O que fazer: confira se o NVR está ligado e com o cabo de rede conectado.`],
        ["CCTV: recorder not responding", `The camera recorder (NVR) has not responded on the network since ${iso(first)}. The Security dashboard has no live video and recording may have stopped. What to do: check that the NVR is powered on and its network cable is connected.`]],
    "nvr:closed": () => {
        const minutes = Math.max(1, Math.round((a.recovered_at - first) / 60000));
        return [["CFTV: gravador voltou a responder", `O gravador das câmeras (NVR) responde de novo. Ficou ${elapsedText(minutes, "pt-BR")} sem resposta, a partir de ${iso(first)}. O painel Segurança volta a mostrar as câmeras.`],
            ["CCTV: recorder responding again", `The camera recorder (NVR) is responding again. It went ${elapsedText(minutes, "en")} without response, starting ${iso(first)}. The Security dashboard shows the cameras again.`]];
    },
    "channels:open": () => [[many ? `CFTV: ${ids.length} câmeras sem resposta` : "CFTV: câmera sem resposta",
        `Sem resposta desde ${iso(first)}: ${join(cams("câmera"), "e")}. O gravador segue respondendo, mas ${many ? "esses canais ficam" : "esse canal fica"} sem imagem ao vivo e ${many ? "podem" : "pode"} não estar gravando. O que fazer: confira a alimentação e o cabo de rede ${many ? "das câmeras" : "da câmera"}.`],
        [many ? `CCTV: ${ids.length} cameras not responding` : "CCTV: camera not responding",
        `Not responding since ${iso(first)}: ${join(cams("camera"), "and")}. The recorder is still responding, but ${many ? "these channels have" : "this channel has"} no live video and may not be recording. What to do: check the power and network cable of ${many ? "these cameras" : "this camera"}.`]],
    "channels:closed": [["CFTV: câmeras voltaram a responder", `Todas as câmeras monitoradas voltaram a responder. O incidente aberto desde ${iso(first)} foi encerrado.`],
        ["CCTV: cameras responding again", `Every monitored camera is responding again. The incident open since ${iso(first)} was closed.`]],
    "channels:retired": [["CFTV: aviso de câmera removido", "O canal saiu da política do monitoramento e o aviso foi removido."],
        ["CCTV: camera notice removed", "The channel left the monitoring policy and the notice was removed."]],
    "probe:open": [["CFTV: monitoramento sem sonda", `O monitoramento das câmeras não recebe leitura do Ping do gravador (binary_sensor.cftv_nvr_online) desde ${iso(first)}. Sem ela, uma queda do NVR não gera aviso. O que fazer: confira no Home Assistant a integração Ping (ICMP) do NVR e o nome da entidade.`],
        ["CCTV: monitoring probe missing", `Camera monitoring has had no reading from the recorder Ping (binary_sensor.cftv_nvr_online) since ${iso(first)}. Without it, an NVR outage raises no notice. What to do: check the NVR Ping (ICMP) integration and the entity name in Home Assistant.`]],
    "probe:closed": [["CFTV: sonda do gravador voltou", "O monitoramento das câmeras voltou a receber a leitura do Ping do gravador."],
        ["CCTV: recorder probe back", "Camera monitoring receives the recorder Ping reading again."]]
}[key];
const [pt, en] = typeof copy === "function" ? copy() : copy;
// Phone text for the copies that do not fit; Home Assistant keeps the full one.
const numbers = (and) => join(ids, and);
const short = {
    "channels:open": [`Sem resposta desde ${iso(first)}: ${many ? "câmeras" : "câmera"} ${numbers("e")}. ${many ? "Podem" : "Pode"} não estar gravando. O que fazer: confira a alimentação e o cabo de rede ${many ? "das câmeras" : "da câmera"}.`,
        `Not responding since ${iso(first)}: ${many ? "cameras" : "camera"} ${numbers("and")}. Recording may have stopped. What to do: check the power and network cable of ${many ? "these cameras" : "this camera"}.`],
    "probe:open": [`Sem leitura do Ping do gravador desde ${iso(first)}: uma queda do NVR não gera aviso. O que fazer: confira a integração Ping (ICMP) do NVR no Home Assistant.`,
        `No reading from the recorder Ping since ${iso(first)}: an NVR outage raises no notice. What to do: check the NVR Ping (ICMP) integration in Home Assistant.`]
}[key];
const mark = (title) => a.test ? "TESTE — " + title : title;
const severity = !open ? "resolved" : a.target === "nvr" ? "critical" : "warning";
const body = {
    audience: "owner", severity, title: mark(pt[0]), message: pt[1],
    translations: { ...(short && { "pt-BR": { mobile_message: short[0] } }),
        en: { title: mark(en[0]), message: en[1], ...(short && { mobile_message: short[1] }) } }
};
const quiet = a.event === "shrunk" || a.event === "retired" || (a.target === "probe" && !open);
return {
    _global_observer_test: a.test, observer_alert: body, alert: body,
    payload: {
        test_mode: a.test, observer_kind: "domain_alert",
        incident_key: { nvr: "cctv_nvr_offline", channels: "cctv_channels_offline", probe: "cctv_probe_missing" }[a.target],
        flow_id: "cctv_monitor_tab", source_id: `cctv_monitor_${a.target}_lifecycle`,
        reason: a.event, severity,
        mobile_notification: !quiet,
        persistent_notification_operation: open ? "create" : "dismiss",
        source_observed_at: iso(open ? first : (a.recovered_at ?? a.now)),
        source_time_kind: "producer_observation",
        first_detected_at: iso(first), policy_decided_at: iso(a.now)
    }
};
