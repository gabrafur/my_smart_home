const policy = { version: 1, ...msg.policy_candidate };
flow.set("vault_monitor_policy_v1", policy, "persistent");
node.status({ fill: "green", shape: "dot", text: "política válida" });
return null;
