// Re-read before writing: one evaluation sends several conditions in a row.
const { store, suffix, key, current } = msg.vault;
const name = `vault_monitor_state_v1${suffix}`;
const states = (store ? flow.get(name, store) : flow.get(name)) ?? {};
states[key] = current;
if (store) flow.set(name, states, store);
else flow.set(name, states);
node.status({ fill: current.incident_open ? "red" : "green", shape: "dot", text: `${key}: ${current.phase}` });
return null;
