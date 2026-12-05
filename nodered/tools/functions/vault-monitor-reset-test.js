for (const key of ["vault_monitor_report_v1__test", "vault_monitor_state_v1__test"]) flow.set(key, undefined);
flow.set("vault_monitor_last_dry_run_v1", {
    version: 1, reset: true, simulated: true, dispatched: false, events: [], completed_at: Date.now()
});
node.status({ fill: "grey", shape: "ring", text: "estado de teste resetado" });
return null;
