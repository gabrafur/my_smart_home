const diagnosis = msg.zigbee_component_diagnosis;
if (!diagnosis || msg.zigbee_component_event === "recovery") return msg;
const { code, outages_24h: outages, silent, rebooted } = diagnosis;
const text = {
    sinal: [
        `${outages} quedas em 24 h e ${silent} retornos sem o módulo reiniciar. Isso indica que ele tem energia e perde o sinal Zigbee; religar não resolve, reforce a malha.`,
        `${outages} outages in 24 hours and ${silent} recoveries without rebooting indicate that the module has power but loses its Zigbee signal. What to do: Strengthen the Zigbee mesh. Power cycling will not help.`
    ],
    energia: [
        "o módulo reiniciou ao voltar, o que indica falta de energia (interruptor, tomada ou disjuntor).",
        "The module rebooted when it came back, indicating a power interruption. Check the switch, outlet, or breaker."
    ],
    misto: [
        `${rebooted} retorno(s) com reinício e ${silent} sem. Verifique energia e malha.`,
        `${rebooted} recoveries involved a reboot and ${silent} did not. Check power and the Zigbee mesh.`
    ],
    indefinido: [
        "ainda sem retornos suficientes para separar energia de sinal.",
        "There have been too few recoveries to distinguish a power issue from a signal issue."
    ]
}[code];
msg.notification.message += ` Diagnóstico: ${text[0]}`;
msg.notification.translations.en.message += `\n\nDiagnosis: ${text[1]}`;
return msg;
