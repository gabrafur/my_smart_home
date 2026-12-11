const { command, reason, failureStage, blockers, telemetryAgeMinutes } = msg.vehicle_command_notice;
const test = msg._vehicle_primary_remote_command_test === true;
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
let pt = `Não foi possível ${ptCommand}; o veículo não confirmou a execução.`;
let en = `The vehicle did not confirm the command to ${enCommand}.`;
if (blockers.length) {
    pt += " Possível causa detectada na última telemetria: " + blockers.map((key) => conditions[key][0]).join(", ") + ".";
    en += " Possible cause: " + blockers.map((key) => conditions[key][1]).join(", ") + ".";
    if (telemetryAgeMinutes > 5) {
        const ptMinutes = new Intl.NumberFormat("pt-BR").format(telemetryAgeMinutes);
        const enMinutes = new Intl.NumberFormat("en").format(telemetryAgeMinutes);
        pt += ` Essa leitura do veículo tinha ${ptMinutes} min quando a falha foi recebida; confirme fisicamente ou atualize os dados antes de repetir.`;
        en += ` The reading was ${enMinutes} minutes old. What to do: check the vehicle or refresh its data before retrying.`;
    }
} else {
    pt += reason ? ` Motivo informado: ${reason}` : " O Bluelink não informou um motivo adicional.";
    const translatedReason = localReasons[failureStage] ?? (reason === "Falha na chamada do serviço" ? "The service call failed." : reason);
    en += translatedReason ? ` Reason: ${translatedReason}` : " Bluelink provided no further details.";
}
msg.alert = {
    severity: "critical", title: test ? "TESTE — falha no comando do Creta" : "Falha no comando remoto do Creta", message: pt,
    translations: { en: { title: `${test ? "TESTE — " : ""}Creta: remote command failed`, message: en } }
};
Object.assign(msg.notification, msg.alert);
return msg;
