// Single definition of when the resfriamento_raspberry_pi tab takes over the office air conditioner
// (docs/RASPBERRY_PI_SYSTEM_HEALTH.md, "Resfriamento preventivo"). Every decision node, the startup
// classifier and the notification texts of the tab are generated from these values.
//
// Home Assistant owns the host alerts (homeassistant/packages/raspberry_pi_system_health.yaml):
// warning at 75 °C and critical at 82 °C. Cooling starts close to the warning, not at the critical
// level, and restores the previous air conditioner state only well below the start (hysteresis), so the
// air conditioner does not cycle around one value.
export const RPI_COOLING = Object.freeze({
  startAboveCelsius: 72,
  startForMinutes: 2,
  stopBelowCelsius: 65,
  stopForMinutes: 10,
  alertWarningCelsius: 75,
  alertCriticalCelsius: 82,
  minimumHysteresisCelsius: 5,
});

if (!(RPI_COOLING.startAboveCelsius < RPI_COOLING.alertWarningCelsius
  && RPI_COOLING.stopBelowCelsius <= RPI_COOLING.startAboveCelsius - RPI_COOLING.minimumHysteresisCelsius
  && RPI_COOLING.alertWarningCelsius < RPI_COOLING.alertCriticalCelsius)) {
  throw new Error("Raspberry Pi cooling thresholds must start below the warning and keep the hysteresis");
}

// pt-BR text for names and messages; the node operands stay plain numbers.
export const celsiusText = (value) => String(value).replace(".", ",");

const TAB = "456b32bd5d59b0d6";
const NOTICE_GROUP = "f79ed8df25162bcf";
const notice = (title, message, severity, titleEn, messageEn) =>
  `{"title":${JSON.stringify(title)},"message":${message},"severity":"${severity}",
    "translations":{"en":{"title":${JSON.stringify(titleEn)},"message":${messageEn}}}}`;

export function applyCoolingNoticeCatalogs(flows, byId = new Map(flows.map((node) => [node.id, node]))) {
  const normalPt = `abaixo de ${celsiusText(RPI_COOLING.stopBelowCelsius)} °C por ${RPI_COOLING.stopForMinutes} minutos`;
  const normalEn = `below ${RPI_COOLING.stopBelowCelsius} °C for ${RPI_COOLING.stopForMinutes} minutes`;
  const temperature = "$string(trigger_temperature)";
  const restoredPt = `(restore.state = "off" ? "O ar-condicionado foi desligado, como estava antes da emergência." :
    "O estado anterior do ar-condicionado foi restaurado (modo " & restore.state & ", " & $string(restore.temperature) & " °C, ventilação " & $string(restore.fan_mode) & ").") &
    (restore_fallback ? " O snapshot estava indisponível; foi aplicado o fallback seguro de desligamento." : "")`;
  const restoredEn = `(restore.state = "off" ? "The air conditioner was turned off, as it was before the emergency." :
    "The air conditioner's previous settings were restored (" & restore.state & " mode, " & $string(restore.temperature) & " °C, fan speed " & $string(restore.fan_mode) & ").") &
    (restore_fallback ? " The previous settings were unavailable, so the air conditioner was turned off as a precaution." : "")`;
  const stopOriginEn = `$lookup({"temperature_window":"sustained lower temperature",
    "startup_reconciliation":"startup check","startup_incomplete_acquisition":"incomplete start detected at startup"}, stop_source)`;
  const status = {
    started: notice("Raspberry Pi - resfriamento de emergencia",
      `"A CPU chegou a " & ${temperature} & " °C. O ar-condicionado do escritorio foi controlado em 16 °C, modo frio e ventilacao maxima. Origem: " &
        start_source & ". Ele sera restaurado depois que a CPU permanecer ${normalPt}."`,
      "critical", "Raspberry Pi: emergency cooling",
      `"The CPU reached " & ${temperature} & " °C. The office air conditioner was set to 16 °C in cooling mode with the fan at maximum speed. Trigger: " &
        (start_source = "startup_reconciliation" ? "startup check" : "temperature threshold") & ". The previous settings will be restored after the CPU stays ${normalEn}."`),
    recovered: notice("Raspberry Pi - temperatura normalizada",
      `"A CPU permaneceu ${normalPt} e esta em " & ${temperature} & " °C. " & ${restoredPt} & " Origem: " & stop_source & "."`,
      "resolved", "Raspberry Pi: temperature back to normal",
      `"The CPU stayed ${normalEn} and is now at " & ${temperature} & " °C. " & ${restoredEn} &
        ($exists(${stopOriginEn}) ? " Trigger: " & ${stopOriginEn} & "." : "")`),
    failed: notice("Raspberry Pi - falha no resfriamento automático",
      `"Operação " & failure_operation & " falhou após " & $string(attempt) & " tentativa(s): " & failure_reason &
        ". Temperatura observada: " & ${temperature} & " °C. Ownership: " & $string(cooling_owner) & ". Verifique o Node-RED e climate.ar_condicionado_escritorio."`,
      "critical", "Raspberry Pi: automatic cooling failed",
      `(
        $operation := $lookup({"start":"start cooling","stop":"restore the previous settings","rollback":"undo the cooling changes"}, failure_operation);
        $known := $lookup({
          "climate indisponível durante rollback": "The air conditioner was unavailable during rollback",
          "climate indisponível durante encerramento": "The air conditioner was unavailable when cooling stopped",
          "snapshot inválido para rollback": "The previous settings could not be used for rollback",
          "climate indisponível ao confirmar restauração": "The air conditioner was unavailable when checking the restored settings",
          "falha desconhecida": "Unknown failure"
        }, failure_reason);
        $reason := $exists($known) ? $known :
          $contains(failure_reason, "helper de ownership em estado") ? $replace(failure_reason, "helper de ownership em estado ", "Unexpected cooling control status: ") :
          $contains(failure_reason, "climate indisponível (estado ") ? $replace(failure_reason, "climate indisponível (estado ", "The air conditioner was unavailable (state: ") :
          $contains(failure_reason, "climate não confirmou cool/16 °C/high") ? $replace(failure_reason, "climate não confirmou cool/16 °C/high", "The air conditioner did not confirm cool/16 °C/high") :
          $replace(failure_reason, "climate não confirmou o estado anterior", "The air conditioner did not confirm its previous settings");
        "Could not " & ($exists($operation) ? $operation : $string(failure_operation)) & " after " & $string(attempt) &
        " attempt(s). Reason: " & $reason & ". Observed temperature: " & ${temperature} &
        " °C. Cooling control status: " & $string(cooling_owner) & ". What to do: check Node-RED and climate.ar_condicionado_escritorio."
      )`),
  };
  const group = byId.get(NOTICE_GROUP);
  for (const [kind, inputId, inputX, catalogX, targets] of [
    ["started", "adb240fe59ad2ae7", 1010, 1095, ["349bc099633fee5d", "rpi_emergency_cooling_push_primary"]],
    ["recovered", "fb7ee906fa3b1033", 2450, 2550, ["a240a1bb42481943"]],
    ["failed", "12141375e10fc751", 3900, 3980, ["ab4f85af1ed94f86"]],
  ]) {
    const id = `rpi_cooling_notice_${kind}`;
    const input = byId.get(inputId);
    const node = {
      id, type: "change", z: TAB, g: NOTICE_GROUP, name: "PT / EN",
      rules: [{ t: "set", p: "cooling_notice", pt: "msg", to: status[kind], tot: "jsonata" }],
      action: "", property: "", from: "", to: "", reg: false,
      x: catalogX, y: 1440, wires: [targets],
    };
    if (byId.has(id)) Object.assign(byId.get(id), node);
    else flows.push(node);
    if (!group.nodes.includes(id)) group.nodes.push(id);
    Object.assign(input, { x: inputX, wires: [[id]] });
  }
  return flows;
}

// Updates the threshold checks, startup classifier and bilingual notice catalog.
export function applyRaspberryPiCoolingThresholds(flows, { installCatalogs = true } = {}) {
  const byId = new Map(flows.map((node) => [node.id, node]));
  const need = (id, type) => {
    const node = byId.get(id);
    if (node?.type !== type || node.z !== TAB) throw new Error(`Cooling node not found: ${id}`);
    return node;
  };
  const { startAboveCelsius: hot, startForMinutes, stopBelowCelsius: normal, stopForMinutes } = RPI_COOLING;
  Object.assign(need("9b0dbe523189f263", "server-state-changed"), {
    name: `CPU > ${celsiusText(hot)} °C por ${startForMinutes} min`, ifState: String(hot), for: String(startForMinutes),
  });
  Object.assign(need("426ce86b78602275", "api-current-state"), { name: `CPU ainda > ${celsiusText(hot)} °C?`, halt_if: String(hot) });
  Object.assign(need("213e93913539d640", "server-state-changed"), {
    name: `CPU < ${celsiusText(normal)} °C por ${stopForMinutes} min`, ifState: String(normal), for: String(stopForMinutes),
  });
  Object.assign(need("c1b98e075390aee0", "api-current-state"), { name: `Confirmar CPU ainda < ${celsiusText(normal)} °C`, halt_if: String(normal) });
  const classifier = need("566d191a914b687b", "function");
  const code = classifier.func
    .replace(/temperature > [0-9]+(?:\.[0-9]+)?\)/g, `temperature > ${hot})`)
    .replace(/temperature < [0-9]+(?:\.[0-9]+)?( &&|\))/g, `temperature < ${normal}$1`);
  if ((code.match(new RegExp(`temperature > ${hot}\\)`, "g")) ?? []).length !== 1
    || (code.match(new RegExp(`temperature < ${normal}[ )]`, "g")) ?? []).length !== 2) {
    throw new Error("Startup classifier thresholds not found");
  }
  classifier.func = code;
  // The tab description states the same rule; it once kept 81,9 °C / 70 °C after the thresholds moved.
  const tab = byId.get(TAB);
  if (tab?.type !== "tab") throw new Error(`Cooling tab not found: ${TAB}`);
  const startText = /Inicia após [0-9]+ minutos? acima de [0-9]+(?:,[0-9]+)? °C/;
  const stopText = /encerra após [0-9]+ minutos? abaixo de [0-9]+(?:,[0-9]+)? °C/;
  if (!startText.test(tab.info ?? "") || !stopText.test(tab.info)) throw new Error("Cooling tab description rule not found");
  tab.info = tab.info
    .replace(startText, `Inicia após ${startForMinutes} minutos acima de ${celsiusText(hot)} °C`)
    .replace(stopText, `encerra após ${stopForMinutes} minutos abaixo de ${celsiusText(normal)} °C`);
  return installCatalogs ? applyCoolingNoticeCatalogs(flows, byId) : flows;
}
