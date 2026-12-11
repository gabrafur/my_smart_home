const weekly = msg._battery_weekly ?? {};
const status = msg.notification_delivery?.status ?? "unknown";
const accepted = status === "accepted";
node.status({
    fill: accepted ? "green" : "red",
    shape: accepted ? "dot" : "ring",
    text: "aviso " + (weekly.week ?? "?") + " (" + (weekly.issues ?? "?") + " item(ns)) → " + status
});
if (!accepted) node.warn({ battery_weekly: weekly.week ?? null, delivery_status: status });
return null;
