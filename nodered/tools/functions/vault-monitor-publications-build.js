const { report, fresh, test_mode: testMode } = msg.vault;
const state = !fresh ? "stale" : report.broker.unit !== "active" ? "broker_down" : report.vault.state;
const attributes = {
    broker: report?.broker.unit ?? "unknown",
    tunnel: report?.tunnel.enabled ? report.tunnel.unit : "disabled",
    claude_edge: report?.edge?.enabled ? report.edge.unit : "disabled",
    locked_by: report?.vault.locked_by ?? null,
    rotations_pending: report?.rotations?.pending_saved ?? null,
    rotations_unverified: report?.rotations?.service_changed_unverified ?? null,
    rotations_commit_failed: report?.rotations?.commit_failed_pending_preserved ?? null,
    last_checked_at: report?.checked_at ?? null
};
const publications = [
    ["nodered/infrastructure/vault/state", state],
    ["nodered/infrastructure/vault/attributes", JSON.stringify(attributes)]
].map(([topic, payload]) => ({
    _vault_test: testMode, _vault_side_effect: "mqtt",
    _vault_payload_meta: { test_mode: testMode, observer_kind: "vault_mqtt" }, topic, payload
}));
node.status({ fill: state === "unlocked" ? "green" : state === "locked" ? "grey" : "yellow", shape: "dot", text: state });
return [publications];
