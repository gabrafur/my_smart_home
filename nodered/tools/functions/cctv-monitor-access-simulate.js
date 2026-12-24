const policy = flow.get("cctv_monitor_policy_v1", "persistent");
if (!policy || msg.test_mode !== true) return null;
const {step, seconds} = msg.payload;
if (step === "reset") {
    flow.set("access_test_v1", {}, "memoryOnly");
    flow.set("access_test_v1_tick", undefined, "memoryOnly");
    flow.set("access_preview", undefined, "memoryOnly");
    return null;
}
const frames = [];
const state = ["on","off","unknown"].includes(step) ? step : "off";
const start = Date.UTC(2026, 0, 1);
const change = state === "off" ? 310 : step === "on" ? 10 : 0;
const end = start + seconds * 1000;
const previous = flow.get("access_test_v1_tick", "memoryOnly") ?? end;
for (let now = Math.min(end, Math.max(start + change * 1000, previous + 30000)); ; now = Math.min(now+30000,end)) {
    const cctv_entities = Object.entries(policy.contacts).flatMap(([role, id]) => [
        {entity_id:"binary_sensor." + id + "_radio", state:step === "radio" && role === "pedestrian" ? "off" : "on"},
        {entity_id:"sensor." + id + "_battery", state:step === "low" && role === "pedestrian" ? "15" : "100"},
        {entity_id:"binary_sensor." + id + "_contact", state:role === "pedestrian" ? state : "off",
         last_changed:new Date(start + (role === "pedestrian" ? change : 0)*1000).toISOString(), last_updated:new Date(now).toISOString()}
    ]);
    frames.push({test_mode:true, cctv_entities, cctv:{test:true, now, ha_link:step === "lost" ? "lost" : "up", policy, nvr:{state:"unknown"}, channels:{}}});
    if (now === end) break;
}
return [frames];
