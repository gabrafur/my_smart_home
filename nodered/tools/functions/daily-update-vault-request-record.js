// Resposta da ponte ao pedido: aceito ou coalescido com um pedido já pendente.
const text = String(msg.payload ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 400);
const status = text.match(/\bstatus=(accepted|coalesced)\b/)?.[1];
if (!status) {
    node.error("daily_update_request_unrecognized stage=raspberry-vault", msg);
    node.status({ fill: "red", shape: "ring", text: "resposta inválida" });
    return null;
}
node.status({ fill: status === "accepted" ? "green" : "yellow", shape: "dot", text: status === "accepted" ? "solicitação aceita" : "solicitação coalescida" });
return null;
