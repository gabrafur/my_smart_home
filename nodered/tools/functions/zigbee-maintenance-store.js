// Keep only the planned-maintenance flag from the host facts. Missing or
// unreadable facts simply age out: the network decision then ignores them.
let facts = msg.payload;
if (typeof facts === "string") {
    try {
        facts = JSON.parse(facts);
    } catch {
        return null;
    }
}
const observedAt = Number(facts?.observed_at);
if (facts?.schema_version !== 1 || !Number.isFinite(observedAt) || typeof facts.maintenance_active !== "boolean") return null;
flow.set("zigbee_maintenance_window", { active: facts.maintenance_active, observed_at: observedAt }, "memoryOnly");
node.status(facts.maintenance_active
    ? { fill: "yellow", shape: "dot", text: "manutenção do host em andamento" }
    : { fill: "green", shape: "dot", text: "sem manutenção" });
return null;
