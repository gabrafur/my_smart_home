// Read again before writing: the other VPN is evaluated in the same cycle.
const { role, current, store, suffix } = msg.vpn;
const key = `vpn_monitor_state_v1${suffix}`;
const states = { ...((store ? flow.get(key, store) : flow.get(key)) ?? {}), [role]: current };
if (store) flow.set(key, states, store);
else flow.set(key, states);
return msg;
