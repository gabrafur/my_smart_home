// Latest intent only. Business decisions are made downstream again on release.
const test = msg._startup_test === true;
const suffix = test ? "__test" : "";
const now = Number(msg.startup_now ?? os.uptime() * 1000);
if (msg._startup_tick !== true) {
    const revision = Number(flow.get("startup_sequence" + suffix, "memoryOnly") || 0) + 1;
    flow.set("startup_sequence" + suffix, revision, "memoryOnly");
    flow.set("startup_pending" + suffix, { message: msg, created_at: now, revision }, "memoryOnly");
}
const pending = flow.get("startup_pending" + suffix, "memoryOnly");
const needsHa = env.get("STARTUP_NEEDS") === "home_assistant";
const ready = test ? flow.get("startup_test_readiness", "memoryOnly") : global.get(needsHa ? "startup_ha_v1" : "startup_readiness_v1", "memoryOnly");
let policy = global.get("startup_policy_v1", "memoryOnly");
// A startup read is still wanted after a long Home Assistant outage.
if (needsHa && policy) policy = { ...policy, pending_ttl_s: Number.MAX_SAFE_INTEGER };
msg = { _startup_test: test, startup_now: now, pending, readiness: ready, policy,
    startup_order: Number(env.get("STARTUP_ORDER") || 0) };
return msg;
