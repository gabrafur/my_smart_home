// No source in the house reports the installed version or the hardware generation: the state stays
// "sem leitura", missing readings are null and nothing here compares versions or offers an installation.
// Checked at each daily attempt: 46 h at the start of the query, up to
// 1 h of query and the 25 h expiry of the sensor never pass 72 h.
const KEEP_MS = 46 * 3600000;
const test = msg._daily_update_test === true;
const store = test ? "memoryOnly" : "persistent";
const key = "omada_ap_official_v1" + (test ? "__test" : "");
const now = msg.omada_now;
const known = { ...(flow.get(key, store) ?? {}) };
const missing = [];
for (const { generation, version } of msg.payload) {
    if (version) known[generation] = { version, at: now };
    else missing.push(generation);
}
flow.set(key, known, store);
const shown = {};
for (const generation of ["v1", "v2", "v3"]) {
    const entry = known[generation];
    if (entry && now - entry.at >= 0 && now - entry.at <= KEEP_MS) shown[generation] = entry;
}
const dates = Object.values(shown).map((entry) => entry.at);
const attributes = {
    versao_instalada: null,
    motivo_sem_leitura: "Nenhuma integração da casa lê os APs",
    disponivel_v1: shown.v1?.version ?? null,
    disponivel_v2: shown.v2?.version ?? null,
    disponivel_v3: shown.v3?.version ?? null,
    // The oldest reading on display, so a partly failed query never looks fresher than it is.
    consultado_em: dates.length ? new Date(Math.min(...dates)).toISOString() : null,
    ultima_tentativa: new Date(now).toISOString(),
    consulta: missing.length === 0 ? "completa" : missing.length === msg.payload.length ? "falhou" : "parcial",
    fonte: "support.omadanetworks.com/us/product/eap650"
};
const topic = "smart_home/updates/omada_ap";
node.status(missing.length
    ? { fill: "yellow", shape: "ring", text: `sem versão oficial: ${missing.join(", ")}` }
    : { fill: "green", shape: "dot", text: "versões oficiais lidas" });
const base = { _daily_update_test: test, retain: true };
return [[
    { ...base, topic: "homeassistant/sensor/ap_eap650_firmware/config", payload: JSON.stringify({
        name: "Firmware dos APs EAP650", unique_id: "node_red_ap_eap650_firmware",
        default_entity_id: "sensor.ap_eap650_firmware", icon: "mdi:access-point",
        expire_after: 90000,
        state_topic: `${topic}/state`, json_attributes_topic: `${topic}/attributes`
    }) },
    { ...base, topic: `${topic}/attributes`, payload: JSON.stringify(attributes) },
    { ...base, topic: `${topic}/state`, payload: "sem leitura" }
]];
