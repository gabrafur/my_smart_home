const value = msg.maintenance_policy_candidate;
if (value?.version !== 1 || value?.complete !== true) return null;
flow.set("maintenance_window_policy_v1", value, "persistent");
node.status({ fill: "green", shape: "dot", text: `carência ${value.maintenance_settle_minutes} min; máx. ${value.maintenance_max_minutes} min` });
return null;
