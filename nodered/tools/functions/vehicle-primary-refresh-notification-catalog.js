if (!msg.vehicle_refresh_notice) return msg;
const { failureClass, failedEndpoint, source, tripRefreshFailure, cacheProbeFailure } = msg.vehicle_refresh_notice;
const labels = {
    authentication: ["autenticação", "authentication failed"],
    timeout: ["tempo esgotado", "the request timed out"],
    provider_backoff: ["acesso temporariamente recusado pelo provedor", "the provider temporarily denied access"],
    api_error: ["erro da API", "the API returned an error"]
};
const endpoint = tripRefreshFailure ? "public_bindings.call (daily trips)"
    : cacheProbeFailure ? "kia_uvo.update (cache refresh)" : "public_bindings.call (vehicle wake)";
const alert = {
    severity: "warning",
    title: "Erro ao atualizar veículo",
    message: `Falha de ${labels[failureClass]?.[0] ?? failureClass} no endpoint ${failedEndpoint}, ` +
        `durante “${source}”. As retentativas automáticas permanecem em backoff.`,
    translations: { en: {
        title: "Vehicle: refresh failed",
        message: `The vehicle refresh failed at ${endpoint}: ${labels[failureClass]?.[1] ?? failureClass}. ` +
            "Automatic retries are temporarily delayed."
    } }
};
if (failureClass === "integration_unavailable") {
    alert.title = "Endpoint Bluelink indisponível";
    alert.message = `O endpoint ${failedEndpoint} não está disponível no Home Assistant. ` +
        `A etapa que falhou foi “${source}”. As retentativas automáticas permanecem em backoff.`;
    alert.translations.en = {
        title: "Vehicle: Bluelink endpoint unavailable",
        message: `The ${endpoint} endpoint is unavailable in Home Assistant. Automatic retries are temporarily delayed.`
    };
}
msg.alert = alert;
Object.assign(msg.notification, alert);
return msg;
