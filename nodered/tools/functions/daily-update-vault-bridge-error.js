// A ponte do host não respondeu: falha real, vai ao observador global pelo catch do tab.
const detail = String(msg.payload ?? "indisponível").replace(/[\r\n]+/g, " ").slice(0, 240);
node.status({ fill: "red", shape: "ring", text: "ponte indisponível" });
node.error("daily_update_bridge_unavailable stage=raspberry-vault detail=" + detail, msg);
return null;
