// Keep the latest raw probe reading per entity, for this runtime only. A
// restart starts empty and Home Assistant re-sends current states on connect.
// An explicit disconnection drops every reading, so nothing stale counts.
const KEY = "cctv_monitor_observations";
const memo = flow.get(KEY, "memoryOnly") ?? { ha_link: "unknown", entities: {} };
const now = Date.now();
if (msg.status) {
    const text = String(msg.status.text ?? "").toLowerCase();
    const lost = /^(?:home-assistant\.status\.(?:disconnected|error)|disconnected|not connected|connection (?:lost|error|failed|timed out))(?:$|: )/;
    if (!lost.test(text)) return null;
    flow.set(KEY, { ha_link: "lost", ha_link_since: now, entities: {} }, "memoryOnly");
    node.status({ fill: "grey", shape: "ring", text: "CFTV: Home Assistant sem conexão · leituras descartadas" });
    return null;
}
const entityId = String(msg.data?.entity_id ?? msg.topic ?? "");
const match = /^binary_sensor\.cftv_(nvr|\d{2})_online$/.exec(entityId);
if (!match) return null;
const current = msg.data?.new_state;
const since = Date.parse(current?.last_changed);
if (memo.ha_link !== "up") memo.ha_link_since = now;
memo.ha_link = "up";
memo.entities = memo.entities ?? {};
memo.entities[match[1]] = current
    ? { state: String(current.state), since: Number.isFinite(since) ? since : now, seen_at: now }
    : { state: "removed", since: now, seen_at: now };
flow.set(KEY, memo, "memoryOnly");
node.status({ fill: "blue", shape: "dot", text: `CFTV: ${match[1]} = ${memo.entities[match[1]].state}` });
return null;
