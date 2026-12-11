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
const NORMAL_TEXT = /abaixo de [0-9]+(?:,[0-9]+)? °C por [0-9]+ minutos/g;
// Hub adapters (notification hubs) whose texts state the restore condition.
export const RPI_COOLING_TEXT_NODES = Object.freeze(["349bc099633fee5d", "a240a1bb42481943", "rpi_emergency_cooling_push_primary"]);

// Rewrites, in place, every node of the tab that compares the CPU temperature, the startup classifier and the
// texts that state the restore condition. Positions, wiring and every other property stay as approved.
export function applyRaspberryPiCoolingThresholds(flows) {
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
  const restoreText = `abaixo de ${celsiusText(normal)} °C por ${stopForMinutes} minutos`;
  for (const id of RPI_COOLING_TEXT_NODES) {
    const node = byId.get(id);
    if (!node || node.z !== TAB) throw new Error(`Cooling notification not found: ${id}`);
    const before = JSON.stringify(node);
    if (!NORMAL_TEXT.test(before)) throw new Error(`Cooling restore text not found: ${id}`);
    NORMAL_TEXT.lastIndex = 0;
    Object.assign(node, JSON.parse(before.replace(NORMAL_TEXT, restoreText)));
  }
  return flows;
}
