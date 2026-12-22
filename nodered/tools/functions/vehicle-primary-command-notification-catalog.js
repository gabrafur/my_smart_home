const elapsedText = (total, locale) => {
    const parts = [["day", Math.floor(total / 1440)], ["hour", Math.floor(total / 60) % 24], ["minute", total % 60]]
        .filter(([unit, value]) => value > 0 || (total === 0 && unit === "minute"))
        .map(([unit, value]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value));
    return new Intl.ListFormat(locale, { type: "conjunction" }).format(parts);
};
const { command, climate, confirmed, reason, failureStage, blockers, telemetryAgeMinutes } = msg.vehicle_command_notice;
const test = msg._vehicle_primary_remote_command_test === true;
const prefix = test ? "TESTE — " : "";
if (confirmed) {
    const starting = command === "climate_on";
    msg.alert = {
        severity: "resolved",
        title: prefix + (starting ? "Creta: partida remota confirmada" : "Creta: desligamento remoto confirmado"),
        message: starting
            ? "O Bluelink confirmou a execução do comando remoto para ligar o carro e o ar-condicionado."
            : "O Bluelink confirmou a execução do comando remoto para desligar o carro e o ar-condicionado.",
        translations: { en: {
            title: prefix + (starting ? "Creta: remote start confirmed" : "Creta: remote shutdown confirmed"),
            message: starting
                ? "Bluelink confirmed the remote command to start the car and air conditioning."
                : "Bluelink confirmed the remote command to turn off the car and air conditioning."
        } }
    };
    return msg;
}
const commands = {
    unlock: ["destravar as portas", "unlock the doors"],
    lock: ["travar as portas", "lock the doors"],
    climate_on: ["ligar o carro e o ar-condicionado", "start the car and air conditioning"],
    climate_off: ["desligar o carro e o ar-condicionado", "turn off the car and air conditioning"],
    hazard_lights_and_horn: ["acionar a buzina e as luzes", "sound the horn and flash the lights"]
};
const conditions = {
    front_left_door: ["porta dianteira esquerda aberta", "front left door open"],
    front_right_door: ["porta dianteira direita aberta", "front right door open"],
    back_left_door: ["porta traseira esquerda aberta", "rear left door open"],
    back_right_door: ["porta traseira direita aberta", "rear right door open"],
    trunk: ["porta-malas aberta", "trunk open"],
    engine: ["motor ligado", "engine running"],
    lock: ["portas destravadas", "doors unlocked"]
};
const localReasons = {
    validation: "The command is not recognized by the vehicle policy.",
    preflight_availability: "The Bluelink lock status is unavailable, unknown, or missing.",
    preflight_concurrency: "Another remote command is in progress."
};
const [ptCommand, enCommand] = commands[command] ?? ["executar um comando remoto", "execute the remote command"];
const translatedReason = localReasons[failureStage] ?? (reason === "Falha na chamada do serviço" ? "The service call failed." : reason);
let pt = `Não foi possível ${ptCommand}; o veículo não confirmou a execução.`;
let en = `The vehicle did not confirm the command to ${enCommand}.`;
if (blockers.length) {
    pt += " Possível causa detectada na última telemetria: " + blockers.map((key) => conditions[key][0]).join(", ") + ".";
    en += " Possible cause: " + blockers.map((key) => conditions[key][1]).join(", ") + ".";
    if (telemetryAgeMinutes > 5) {
        pt += ` Essa leitura do veículo tinha ${elapsedText(telemetryAgeMinutes, "pt-BR")} quando a falha foi recebida; confirme fisicamente ou atualize os dados antes de repetir.`;
        en += ` The reading was ${elapsedText(telemetryAgeMinutes, "en")} old. What to do: check the vehicle or refresh its data before retrying.`;
    }
}
if (!blockers.length || (climate && reason)) {
    pt += reason ? ` Motivo informado: ${reason}` : " O Bluelink não informou um motivo adicional.";
    en += translatedReason ? ` Reason: ${translatedReason}` : " Bluelink provided no further details.";
}
if (climate) {
    const endSentence = (text) => /[.!?]$/.test(text) ? text : `${text}.`;
    pt = `${endSentence(pt)} O que fazer: confira a condição informada antes de repetir o comando.`;
    en = `${endSentence(en)} What to do: check the reported condition before retrying the command.`;
}
msg.alert = {
    severity: "critical", title: climate ? `${prefix}Creta: falha no comando remoto`
        : test ? "TESTE — falha no comando do Creta" : "Falha no comando remoto do Creta", message: pt,
    translations: { en: { title: `${prefix}Creta: remote command failed`, message: en } }
};
Object.assign(msg.notification, msg.alert);
return msg;
