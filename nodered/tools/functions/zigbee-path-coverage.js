// Best link per device (strongest neighbor, either direction); state = weakest.
const map = msg.zigbee_path_map, nodes = msg.zigbee_path_nodes;
const unusable = () => { if (msg._zigbee_test !== true) node.status({ fill: "grey", shape: "ring", text: "mapa sem enlace utilizável; valor anterior mantido" }); return null; };
if (!map || !Array.isArray(map.links) || !Array.isArray(nodes)) return unusable();
const co = String(msg.zigbee_path_coordinator || "").toLowerCase(), best = {};
for (const link of map.links) {
    const q = Number(link?.lqi ?? link?.linkquality);
    if (!Number.isFinite(q) || q <= 0) continue;
    for (const end of [link?.source?.ieeeAddr, link?.target?.ieeeAddr]) {
        const key = String(end || "").toLowerCase();
        if (key && key !== co) best[key] = Math.max(best[key] ?? 0, Math.min(255, Math.round(q)));
    }
}
const devices = {}, without = [];
for (const item of nodes) {
    const key = String(item?.ieeeAddr || "").toLowerCase();
    if (!key || key === co || item?.type === "Coordinator") continue;
    const name = String(item.friendlyName || item.friendly_name || key).toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 64);
    devices[name] = best[key] ?? null;
    if (devices[name] === null) without.push(name);
}
const ranked = Object.entries(devices).filter(([, v]) => v !== null).sort((a, b) => a[1] - b[1]);
if (!ranked.length) return unusable();
msg.zigbee_coverage = {
    state: ranked[0][1], devices: Object.keys(devices),
    attributes: { ...devices, weakest_device: ranked[0][0], devices_with_link: ranked.length,
        devices_without_link: without.join(",") || "nenhum", scanned_at: new Date(Number(msg.monitor_now ?? Date.now())).toISOString() },
};
if (msg._zigbee_test !== true) node.status({ fill: "green", shape: "dot", text: `pior: ${ranked[0][0]} ${ranked[0][1]}` });
return msg;
