// Código de saída do exec da ponte; falha fora do TESTE vai ao observador global.
const result = msg.payload;
const rawCode = result && typeof result === "object" ? result.code : result;
const code = typeof rawCode === "number" && Number.isInteger(rawCode) ? rawCode : null;
const signal = ["SIGTERM", "SIGKILL", "SIGINT"].includes(result?.signal) ? result.signal : "none";
const reason = code !== null ? "exit_status" : signal !== "none" ? "interrupted" :
    ["ETIMEDOUT", "ENOENT", "EACCES", "EAGAIN", "ENOMEM"].includes(rawCode) ? rawCode : "unknown_result";
if (code !== 0 || signal !== "none") {
    node.status({ fill: "red", shape: "ring", text: "ponte " + reason + " código " + String(code) });
    if (msg._daily_update_test !== true) node.error("daily_update_bridge_exit_failed stage=raspberry-vault code=" + String(code) + " reason=" + reason + " signal=" + signal, { _msgid: msg._msgid });
}
return null;
