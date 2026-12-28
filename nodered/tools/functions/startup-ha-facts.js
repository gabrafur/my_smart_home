const test = msg._startup_test === true;
const key = "startup_ha_connected_at" + (test ? "__test" : "");
const maxSeconds = flow.get("startup_policy_v1", "persistent")?.ha_loading_max_s;
if (!Number.isInteger(maxSeconds)) return null;
const now = Number(msg.startup_now ?? os.uptime() * 1000);
// A missing five-second probe breaks continuity. Allow two seconds for jitter.
const previous = flow.get(key, "memoryOnly");
const gap = now - previous?.at;
const valid = ["STARTING", "RUNNING"].includes(msg.payload?.state) && Number.isFinite(now);
const connectedAt = gap >= 0 && gap <= 7000 ? previous.since : now;
flow.set(key, valid ? { at: now, since: connectedAt } : undefined, "memoryOnly");
if (!valid) return null;
// Entities load after the connection opens; a stuck integration must not hold the reads forever.
const running = msg.payload?.state === "RUNNING";
const ready = running || now - connectedAt >= maxSeconds * 1000;
const reason = running ? "running" : ready ? "loading_timeout" : "loading";
if (!test) node.status({ fill: ready ? "green" : "yellow", shape: ready ? "dot" : "ring", text: reason });
// The configuration reply also carries the house location; keep only the decision.
return { _startup_test: test, payload: reason, startup_ha: { version: 1, ready, reason, ready_since: ready ? now : null } };
