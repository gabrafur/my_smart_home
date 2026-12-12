const [response, observer] = notificationHubFailure();
if (!observer || flow.get("alexa_connector_incident_v1", "persistent")?.open === true) return [response, null];

observer.observer_alert = { audience: "owner" };
observer.alert = {
    title: "Alexa: falha ao solicitar anúncio",
    message: "O Home Assistant retornou um erro ao solicitar um anúncio. O que fazer: confira Alexa Media Player em Configurações → Dispositivos e serviços e verifique se o alto-falante está online.",
    severity: "warning",
    translations: { en: {
        title: "Alexa: announcement request failed",
        message: "Home Assistant returned an error while requesting an announcement. What to do: check Alexa Media Player under Settings → Devices & services and check that the speaker is online."
    } }
};
return [response, observer];
