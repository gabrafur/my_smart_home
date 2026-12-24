// One beat for each 10 s tick, and the beat that first saw the current bridge outage. No clock is used.
if (!msg.zigbee_watch_tick || msg._zigbee_test) return null;
const key = "zigbee_beat_v1", mem = "memoryOnly";
const last = global.get(key, mem), outage = global.get("zigbee_bridge_outage_v1", mem) ?? "-";
const count = (last?.count || 0) + 1;
global.set(key, { count, outage, since: last?.outage === outage ? last.since : count }, mem);
return null;
