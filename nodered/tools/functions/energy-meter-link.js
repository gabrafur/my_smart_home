// The cache keeps the last number while Home Assistant is away, and the read
// node does not fail. Only this event node shows the drop, in its status.
const KEY = "energy_meter_link_v1";
const text = String(msg.status?.text ?? "").toLowerCase();
let link = null;
if (!msg.status) link = "up";
else if (/^(?:home-assistant\.status\.(?:connecting|disconnected|error)|connecting|disconnected|not connected|connection (?:lost|error|failed|timed out))(?:$|: )/.test(text)) link = "lost";
else if (/^(?:home-assistant\.status\.)?(?:connected|running)$/.test(text)) link = "up";
if (!link) return null;
flow.set(KEY, link, "memoryOnly");
// A drop shorter than one reading must restart the count too.
if (link === "lost") {
    flow.set("energy_meter_watch_v1", null, "memoryOnly");
    flow.set("energy_meter_lost_at", Date.now(), "memoryOnly");
}
node.status({ fill: link === "up" ? "green" : "grey", shape: "dot",
    text: link === "up" ? "Home Assistant conectado" : "Home Assistant sem conexão: contagem reiniciada" });
return null;
