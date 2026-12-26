const diagnosis = msg.zigbee_component_diagnosis;
if (!diagnosis || msg.zigbee_component_event === "recovery") return msg;
const { code, outages_24h: outages, silent, rebooted } = diagnosis;
const text = {
    sinal: [
        `${outages} quedas em 24 h e ${silent} retornos sem o módulo reiniciar. Ele tem energia e perde o sinal Zigbee. O que fazer: reforce a malha; religar não resolve.`,
        `${outages} outages in 24 hours and ${silent} recoveries without rebooting: it has power but loses its Zigbee signal. What to do: Strengthen the Zigbee mesh. Power cycling will not help.`
    ],
    energia: [
        "o módulo reiniciou ao voltar, o que indica falta de energia. O que fazer: confira o interruptor, a tomada ou o disjuntor.",
        "The module rebooted when it came back, indicating a power interruption. What to do: Check the switch, outlet, or breaker."
    ],
    misto: [
        `${rebooted} retorno(s) com reinício e ${silent} sem. O que fazer: verifique energia e malha.`,
        `${rebooted} recoveries involved a reboot and ${silent} did not. What to do: Check power and the Zigbee mesh.`
    ],
    indefinido: [
        "ainda sem retornos suficientes para separar energia de sinal. O que fazer: verifique ambos.",
        "There have been too few recoveries to distinguish a power issue from a signal issue. What to do: Check both."
    ]
}[code];
const { message, translations: { en } } = msg.notification;
const still = msg.zigbee_component_event === "reminder";
const name = `“${msg.zigbee_component}”`;
msg.notification.message = `${message} Diagnóstico: ${text[0]}`;
msg.notification.translations = {
    "pt-BR": { mobile_message: `${name} ${still ? "continua" : "ficou"} indisponível. Diagnóstico: ${text[0]}` },
    en: { ...en, message: `${en.message}\n\nDiagnosis: ${text[1]}`, mobile_message: `${name} ${still ? "is still" : "went"} offline. ${text[1]}` }
};
return msg;
