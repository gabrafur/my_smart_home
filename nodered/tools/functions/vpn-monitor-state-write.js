const { role, current, store, suffix } = msg.vpn;
// The revision advances only when a notice is built. An evaluation that began before that notice,
// or a message of an older version, stops here; the next cycle evaluates again.
const key = `vpn_monitor_state_v1${suffix}`;
const states = (store ? flow.get(key, store) : flow.get(key)) ?? {};
if (!role || (states[role]?.rev ?? 0) !== msg.vpn.rev) return null;
current.rev = msg.vpn.rev;
const next = { ...states, [role]: current };
if (store) flow.set(key, next, store);
else flow.set(key, next);
return msg;
