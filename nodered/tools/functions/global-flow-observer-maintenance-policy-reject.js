node.warn("maintenance_policy_rejected parameter=" + String(msg.maintenance_policy_rejection?.parameter));
node.status({ fill: "yellow", shape: "ring", text: "valor rejeitado; política anterior mantida" });
return null;
