const weekly = msg._battery_weekly ?? {};
msg.battery_weekly_dry_run = {
    simulated: true,
    dispatched: false,
    week: weekly.week ?? null,
    issues: weekly.issues ?? null,
    hub_status: msg.notification_delivery?.status ?? "unknown"
};
node.status({ fill: "blue", shape: "dot", text: "TESTE: " + (weekly.issues ?? "?") + " item(ns) simulado(s), nada enviado" });
return null;
