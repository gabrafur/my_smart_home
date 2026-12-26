import { applyOfficeCooling, OFFICE_BUSY, OFFICE_BUSY_MS } from "./office-cooling-policy.mjs";

// Single definition of when the resfriamento_raspberry_pi tab takes over the office air conditioner
// (docs/RASPBERRY_PI_SYSTEM_HEALTH.md, "Resfriamento preventivo"). Every decision node, the startup
// classifier and the notification texts of the tab are generated from these values.
//
// Home Assistant owns the host alerts (homeassistant/packages/raspberry_pi_system_health.yaml):
// warning at 75 °C and critical at 82 °C. Cooling starts well before the warning and restores the previous air conditioner state only well below the start (hysteresis), so the
// air conditioner does not cycle around one value.
//
// 24/12/2026: the firmware recorded its thermal limit while no 60 s sample passed 70 °C. The owner
// asked for an earlier start (it was 72 °C / 65 °C): in three days of samples (mean 59 °C, 99% at or below
// 65 °C) 67 °C for 2 minutes would have started twice and 72 °C never. The
// temperature window alone cannot see a short burst. Two more starts cover it: the firmware flag itself
// and a peak, which does not wait for the 2-minute window. Both are
// "committed": a retry does not depend on the CPU still being hot, and the air conditioner stays on for
// at least stopForMinutes.
export const RPI_COOLING = Object.freeze({
  startAboveCelsius: 67,
  startForMinutes: 2,
  stopBelowCelsius: 62,
  stopForMinutes: 10,
  peakAboveCelsius: 70,
  peakForSeconds: 5,
  alertWarningCelsius: 75,
  alertCriticalCelsius: 82,
  minimumHysteresisCelsius: 5,
});

if (!(RPI_COOLING.startAboveCelsius < RPI_COOLING.alertWarningCelsius
  && RPI_COOLING.stopBelowCelsius <= RPI_COOLING.startAboveCelsius - RPI_COOLING.minimumHysteresisCelsius
  && RPI_COOLING.peakAboveCelsius > RPI_COOLING.startAboveCelsius
  && RPI_COOLING.peakAboveCelsius <= RPI_COOLING.alertWarningCelsius
  && RPI_COOLING.alertWarningCelsius < RPI_COOLING.alertCriticalCelsius)) {
  throw new Error("Raspberry Pi cooling thresholds must start below the warning and keep the hysteresis");
}

// pt-BR text for names and messages; the node operands stay plain numbers.
export const celsiusText = (value) => String(value).replace(".", ",");

const TAB = "456b32bd5d59b0d6";
const NOTICE_GROUP = "f79ed8df25162bcf";
const START_ORIGINS = {
  pt: { temperature_threshold: "temperatura sustentada", temperature_peak: "pico de temperatura",
    firmware_thermal_limit: "limite térmico do firmware", startup_reconciliation: "conferência na inicialização" },
  en: { temperature_threshold: "temperature threshold", temperature_peak: "temperature peak",
    firmware_thermal_limit: "firmware thermal limit", startup_reconciliation: "startup check" },
};
// phone: [pt-BR, en] short text for the push when Home Assistant also shows the full message.
const notice = (title, message, severity, titleEn, messageEn, phone) =>
  `{"title":${JSON.stringify(title)},"message":${message},"severity":"${severity}",
    "translations":{${phone ? `"pt-BR":{"mobile_message":${phone[0]}},` : ""}"en":{"title":${JSON.stringify(titleEn)},"message":${messageEn}${phone ? `,"mobile_message":${phone[1]}` : ""}}}}`;

export function applyCoolingNoticeCatalogs(flows, byId = new Map(flows.map((node) => [node.id, node]))) {
  const normalPt = `abaixo de ${celsiusText(RPI_COOLING.stopBelowCelsius)} °C por ${RPI_COOLING.stopForMinutes} minutos`;
  const normalEn = `below ${RPI_COOLING.stopBelowCelsius} °C for ${RPI_COOLING.stopForMinutes} minutes`;
  const temperature = "$string(trigger_temperature)";
  const numeric = "$contains($string(trigger_temperature), /^-?[0-9]+([.][0-9]+)?$/)";
  const restoredPt = `(release_partial and restore.state = "off" ? "O ar-condicionado não confirmou o desligamento e pode ter ficado ligado. O que fazer: verifique e desligue-o, se não precisar." :
    release_partial ? "O ar-condicionado respondeu, mas não confirmou todos os ajustes de antes. O que fazer: confira o ajuste dele." :
    left_off ? "O ar-condicionado foi desligado por alguém durante o resfriamento e continua desligado." :
    restore_fallback ? "O estado anterior do ar-condicionado não estava disponível, então ele ficou ligado. O que fazer: desligue-o se não precisar." : restore.state = "off" ? "O ar-condicionado foi desligado, como estava antes da emergência." :
    "O estado anterior do ar-condicionado foi restaurado (modo " & restore.state & ", " & $string(restore.temperature) & " °C, ventilação " & $string(restore.fan_mode) & ").")`;
  const restoredEn = `(release_partial and restore.state = "off" ? "The air conditioner did not confirm turning off and may still be on. What to do: check it and turn it off if you do not need it." :
    release_partial ? "The air conditioner answered but did not confirm all its previous settings. What to do: check its settings." :
    left_off ? "Someone turned the air conditioner off during the cooling, and it stays off." :
    restore_fallback ? "The air conditioner's previous settings were unavailable, so it was left on. What to do: turn it off if you do not need it." : restore.state = "off" ? "The air conditioner was turned off, as it was before the emergency." :
    "The air conditioner's previous settings were restored (" & restore.state & " mode, " & $string(restore.temperature) & " °C, fan speed " & $string(restore.fan_mode) & ").")`;
  const startOrigin = (language) => `$lookup(${JSON.stringify(START_ORIGINS[language])}, start_source)`;
  const status = {
    started: notice("Raspberry Pi: resfriamento de emergência",
      `(start_source = "firmware_thermal_limit" ? "O firmware registrou limite térmico." & (${numeric} ? " A CPU está em " & ${temperature} & " °C." : "") :
        "A CPU chegou a " & ${temperature} & " °C.") & " O ar-condicionado do escritório foi ligado em 16 °C, modo frio e ventilação máxima. Origem: " &
        ($exists(${startOrigin("pt")}) ? ${startOrigin("pt")} : start_source) &
        ". O estado anterior volta depois que a CPU ficar ${normalPt}. O que fazer: nada agora; se repetir, verifique a ventoinha e a ventilação do Raspberry Pi."`,
      "critical", "Raspberry Pi: emergency cooling",
      `(start_source = "firmware_thermal_limit" ? "The firmware recorded a thermal limit." & (${numeric} ? " The CPU is at " & ${temperature} & " °C." : "") :
        "The CPU reached " & ${temperature} & " °C.") & " The office air conditioner was set to 16 °C in cooling mode with the fan at maximum speed. Trigger: " &
        ($exists(${startOrigin("en")}) ? ${startOrigin("en")} : start_source) &
        ". The previous settings will be restored after the CPU stays ${normalEn}. What to do: nothing now; if it repeats, check the Raspberry Pi fan and airflow."`,
      [`(start_source = "firmware_thermal_limit" ? "O firmware registrou limite térmico." & (${numeric} ? " A CPU está em " & ${temperature} & " °C." : "") :
        "A CPU chegou a " & ${temperature} & " °C.") & " O ar do escritório foi ligado em 16 °C até a CPU ficar ${normalPt}. O que fazer: nada agora; se repetir, confira a ventoinha do Raspberry Pi."`,
      `(start_source = "firmware_thermal_limit" ? "The firmware recorded a thermal limit." & (${numeric} ? " The CPU is at " & ${temperature} & " °C." : "") :
        "The CPU reached " & ${temperature} & " °C.") & " The office air conditioner is on at 16 °C until the CPU stays ${normalEn}. What to do: nothing now; if it repeats, check the Raspberry Pi fan."`]),
    recovered: notice("Raspberry Pi - temperatura normalizada",
      `(stop_source = "start_cancelled" ? "A CPU esfriou antes de o resfriamento ser confirmado." : stop_source = "temperature_window" ? "A CPU permaneceu ${normalPt}." : "A CPU está abaixo de ${celsiusText(RPI_COOLING.stopBelowCelsius)} °C.") &
        (${numeric} ? " Agora está em " & ${temperature} & " °C. " : " ") & ${restoredPt}`,
      "resolved", "Raspberry Pi: temperature back to normal",
      `(stop_source = "start_cancelled" ? "The CPU cooled down before the cooling was confirmed." : stop_source = "temperature_window" ? "The CPU stayed ${normalEn}." : "The CPU is below ${RPI_COOLING.stopBelowCelsius} °C.") &
        (${numeric} ? " It is now at " & ${temperature} & " °C. " : " ") & ${restoredEn}`),
    failed: notice("Raspberry Pi - falha no resfriamento automático",
      `"Operação " & failure_operation & " falhou após " & $string(attempt) & " tentativa(s): " & failure_reason &
        (${numeric} ? ". Temperatura observada: " & ${temperature} & " °C" : "") & ". Ownership: " & $string(cooling_owner) & ". O que fazer: verifique o Node-RED e climate.ar_condicionado_escritorio."`,
      "critical", "Raspberry Pi: automatic cooling failed",
      `(
        $operation := $lookup({"start":"start cooling","stop":"restore the previous settings","startup":"check the state at startup"}, failure_operation);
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
        " attempt(s). Reason: " & $reason & (${numeric} ? ". Observed temperature: " & ${temperature} & " °C" : "") & ". Cooling control status: " & $string(cooling_owner) & ". What to do: check Node-RED and climate.ar_condicionado_escritorio."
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

// Reads the get_throttled bits: 3/19 soft temperature limit; 1/17 and 2/18 frequency cap and throttling,
// which count as thermal unless undervoltage (0/16) explains them. The "occurred" bits (16-19) stay set
// until the host reboots, so only a bit that was not there in the last reading starts the cooling. A bit
// that disappeared, or the same bits first seen at a later time, mean a new boot: the baseline restarts.
const THERMAL_DECISION = `const KEY = "rpi_thermal_flags_last";
const STORE = "persistent";
const parse = (value) => /^0x[0-9a-f]{1,8}$/i.test(String(value)) ? Number.parseInt(value, 16) : null;
const thermal = (bits, undervoltage) => Boolean(bits & 8) || (Boolean(bits & 6) && !undervoltage);

const flags = parse(msg.payload);
if (flags === null) {
    node.status({ fill: "grey", shape: "ring", text: "sem leitura do firmware" });
    return null;
}
const occurred = (flags >>> 16) & 15;
const seenAt = Date.parse(msg.data?.new_state?.attributes?.event_first_seen_at) || null;
const last = flow.get(KEY, STORE) ?? { flags: parse(msg.data?.old_state?.state), seenAt: null };
flow.set(KEY, { flags, seenAt: seenAt ?? last.seenAt }, STORE);

let known = Number.isInteger(last.flags) ? (last.flags >>> 16) & 15 : occurred;
const rebooted = Boolean(known & ~occurred)
    || (last.flags === flags && last.seenAt !== null && seenAt !== null && seenAt > last.seenAt);
if (rebooted) known = 0;
const fresh = occurred & ~known;
const active = thermal(flags & 15, Boolean(flags & 1));
if (!active && !thermal(fresh, Boolean(occurred & 1))) {
    node.status({ fill: "green", shape: "ring", text: "sem limite térmico novo" });
    return null;
}

node.status({ fill: "red", shape: "dot", text: active ? "limite térmico ativo" : "limite térmico registrado" });
msg.operation = "start";
msg.attempt = 1;
msg.start_source = "firmware_thermal_limit";
msg.start_committed = true;
const temperature = Number.parseFloat(msg.trigger_temperature);
msg.trigger_temperature = Number.isFinite(temperature) ? temperature : null;
return msg;`;

// Single release path. The owner helper is turned on after the previous state is stored and BEFORE the first
// air conditioner command, so every interruption or failure leaves "owner on + stored state" and is released
// by the same stop path. With the owner off nothing was touched and any stored state is ignored: an air
// conditioner that was already on is never turned off from a leftover (owner's rule of 24/12/2026).
const LOCK = '"rpi_emergency_cooling_operation"';
const START_ID = '"rpi_emergency_cooling_start_id"';
const INCOMPLETE = '"rpi_emergency_cooling_incomplete"';
const HOLD = '"rpi_emergency_cooling_hold_until"';
// A thermal limit still waiting for a confirmed start; kept across restarts, dropped after 30 minutes.
const PENDING = '"rpi_thermal_limit_pending"';
const PENDING_MS = 30 * 60000;
const LIMIT_ID = '"rpi_thermal_limit_id"';
const WINDOWS = '"rpi_emergency_cooling_release_windows"';
const FUNCTIONS = {
  "566d191a914b687b": `const temperature = Number.parseFloat(msg.cpu_temperature);
const owner = msg.cooling_owner;

if (!Number.isFinite(temperature) || !["on", "off"].includes(owner)) {
    msg.failure_reason = "leitura da CPU ou do ownership indisponível na inicialização";
    return [null, null, msg];
}

msg.trigger_temperature = temperature;
msg.attempt = 1;
const pending = flow.get(${PENDING}, "persistent");
if (pending && Date.now() - pending.at < ${PENDING_MS}) {
    msg.operation = "start";
    Object.assign(msg, { start_source: pending.source, start_committed: true, limit_at: pending.at });
    return [msg, null, null];
}

if (temperature > ${RPI_COOLING.startAboveCelsius}) {
    msg.operation = "start";
    msg.start_source = "startup_reconciliation";
    return [msg, null, null];
}

if (owner === "on" && temperature < ${RPI_COOLING.stopBelowCelsius}) {
    msg.operation = "stop";
    msg.stop_source = "startup_reconciliation";
    return [null, msg, null];
}

node.status({ fill: "grey", shape: "ring", text: owner === "on" ? "aguardando faixa segura" : "sem ação" });
return null;`,

  "482e20c891bc1dd8": `const owner = msg.cooling_owner;
const committed = msg.start_committed === true;
const attempt = Math.max(1, Number(msg.attempt || 1));
delete msg.lock_held;
if (committed) {
    if (attempt === 1) flow.set(${LIMIT_ID}, msg.limit_id = msg.limit_id || Date.now() + "-" + Math.random());
    if (attempt > 1 && msg.limit_id !== flow.get(${LIMIT_ID})) {
        node.status({ fill: "blue", shape: "ring", text: "um limite mais novo já está em curso" });
        return null;
    }
    msg.limit_at = msg.limit_at || Date.now();
    flow.set(${PENDING}, { at: msg.limit_at, source: msg.start_source }, "persistent");
}

if (!committed && attempt > 1 && msg.start_id && msg.start_id !== flow.get(${START_ID})) {
    node.status({ fill: "blue", shape: "ring", text: "tentativa antiga descartada" });
    return null;
}

if (flow.get(${LOCK})) {
    // Um limite térmico espera a operação em curso; os demais gatilhos já são cobertos por ela.
    msg.busy_waits = Number(msg.busy_waits || 0) + 1;
    node.status({ fill: "grey", shape: "ring", text: "operação já em andamento" });
    return committed && msg.busy_waits <= 5 ? [null, null, msg] : null;
}

if (!["on", "off"].includes(owner)) {
    msg.failure_reason = "helper de ownership em estado " + String(owner || "desconhecido");
    return [null, msg, null];
}

// Um comando da regra do escritório ainda pode chegar ao ar e alterar o estado que seria guardado.
if (Date.now() - Number(flow.get(${OFFICE_BUSY}) || 0) < ${OFFICE_BUSY_MS}) {
    node.status({ fill: "grey", shape: "ring", text: "aguardando comando do escritório" });
    return [null, null, msg];
}

const startup = msg.start_source === "startup_reconciliation";
const incomplete = Boolean(flow.get(${INCOMPLETE}, "persistent"));
if (owner === "on" && attempt === 1 && !startup && !committed && !incomplete) {
    node.status({ fill: "blue", shape: "ring", text: "já controlado pelo fluxo" });
    return null;
}

if (attempt === 1) msg.renewed = owner === "on" && committed && !incomplete;
msg.operation = "start";
msg.start_mode = owner === "on" ? "reconcile" : "acquire";
msg.attempt = attempt;
msg.start_id = msg.start_id || Date.now() + "-" + Math.random();
msg.lock_held = true;
flow.set(${START_ID}, msg.start_id);
flow.set(${LOCK}, "start");
flow.set(${INCOMPLETE}, true, "persistent"); // só a confirmação limpa: até lá um gatilho novo reaplica
node.status({ fill: "yellow", shape: "dot", text: msg.start_mode === "reconcile" ? "reconciliando" : "assumindo controle" });
return [msg, null, null];`,

  b8c032f35ca26623: `const state = msg.climate_state;
const entity = msg.climate_entity;

if (!entity || ["unknown", "unavailable", undefined, null, ""].includes(state)) {
    msg.failure_reason = "climate indisponível (estado " + String(state || "ausente") + ")";
    node.status({ fill: "red", shape: "ring", text: "climate indisponível" });
    return [null, null, msg];
}

if (msg.start_mode !== "acquire") return [null, msg, null];

// Nada foi comandado ainda: o estado de agora é o que deve voltar no fim.
// Desligado, o aparelho não informa o ajuste; vale o último que o Home Assistant guardou.
// 16 °C ali pode ser sobra de uma emergência: nesse caso vale o ajuste do ciclo anterior, ou 23 °C.
const SET_POINT = "rpi_ac_previous_set_point";
const last = Number.parseFloat(msg.last_set?.temperature);
const stored = last > 16 ? last : flow.get(SET_POINT, "persistent") || 23;
const temperature = Number.parseFloat(entity.attributes?.temperature ?? (state === "off" ? stored : null));
if (Number.isFinite(temperature)) flow.set(SET_POINT, temperature, "persistent");
const fanMode = entity.attributes?.fan_mode;
msg.previous_climate = {
    state,
    temperature: Number.isFinite(temperature) ? temperature : null,
    fan_mode: typeof fanMode === "string" && fanMode ? fanMode : null,
    captured_at: new Date().toISOString()
};
return [msg, null, null];`,

  bed05acc4339b69c: `if (msg.start_mode === "acquire") return [msg, null, null, null];
flow.set(${LOCK}, null);
flow.set(${INCOMPLETE}, null, "persistent");
flow.set(${PENDING}, null, "persistent");
flow.set(${WINDOWS}, 0);
delete msg.lock_held;
node.status({ fill: "green", shape: "dot", text: msg.renewed ? "ajuste e tempo mínimo renovados" : "reconciliado" });
return msg.renewed ? [null, null, null, msg] : [null, msg, msg, msg];`,

  "0cca7636547bd45c": `flow.set(${LOCK}, null);
flow.set(${INCOMPLETE}, null, "persistent");
flow.set(${PENDING}, null, "persistent");
flow.set(${WINDOWS}, 0);
delete msg.lock_held;
msg.started_at = new Date().toISOString();
node.status({ fill: "green", shape: "dot", text: "resfriamento controlado" });
return [msg, msg, msg];`,

  "065453aa19652afe": `if (msg.lock_held) flow.set(${LOCK}, null);
delete msg.lock_held;
const operation = msg.operation || "start";
const attempt = Math.max(1, Number(msg.attempt || 1));
const reason = msg.failure_reason || msg.error?.message || "falha desconhecida";
msg.failure_reason = reason;
msg.failure_operation = operation;
node.warn("Resfriamento do Raspberry Pi: " + reason + " (tentativa " + attempt + ")");

// Um limite térmico insiste a cada minuto por 30 minutos; o aviso de falha sai uma vez, na terceira.
// Se o ar já está em frio a 16 °C e só falta a ventilação, não fica repetindo comandos.
const cooling = msg.controlled_climate_state === "cool" && Number(msg.controlled_climate_entity?.attributes?.temperature) === 16;
const insist = msg.start_committed && !cooling && Date.now() - Number(msg.limit_at || 0) < ${PENDING_MS};
if (attempt < 3 || insist) {
    const next = { ...msg, attempt: attempt + 1 };
    delete next.error;
    delete next.failure_reason;
    delete next.controlled_climate_state;
    const notice = attempt === 3 ? { ...msg, attempt } : null;
    return operation === "startup" ? [null, next, null, notice] : [next, null, null, notice];
}

msg.attempt = attempt;
flow.set(${PENDING}, null, "persistent");
if (!msg.start_mode) return [null, null, null, msg];
// O ar pode ter ficado a meio caminho: mantém o ownership e devolve pela janela de encerramento.
flow.set(${INCOMPLETE}, true, "persistent");
return [null, null, { ...msg, start_committed: true }, msg];`,

  "80a75ea8907407b3": `node.status({ fill: "grey", shape: "ring", text: "retry cancelado: CPU normalizou" });
msg.operation = "stop";
msg.stop_source = "start_cancelled";
msg.attempt = 1;
return msg;`,

  aaa9ce1abce5f4a2: `msg.operation = "stop";
msg.attempt = Number(msg.attempt || 1);
msg.stop_source = msg.stop_source || "temperature_window";
const temperature = Number.parseFloat(msg.trigger_temperature ?? msg.payload);
msg.trigger_temperature = Number.isFinite(temperature) ? temperature : null;
for (const key of ["failure_reason", "error", "restore", "climate_state", "climate_entity",
    "restored_climate_state", "restored_climate_entity"]) delete msg[key];
return msg;`,

  "6162b449cc4a318b": `if (Date.now() + 2000 < Number(flow.get(${HOLD}) || 0)) {
    node.status({ fill: "blue", shape: "ring", text: "tempo mínimo após limite térmico" });
    return null;
}
if (flow.get(${LOCK})) {
    node.status({ fill: "grey", shape: "ring", text: "operação já em andamento" });
    return null;
}
flow.set(${LOCK}, "stop");
flow.set(${INCOMPLETE}, true, "persistent");
msg.lock_held = true;
msg.operation = "stop";
msg.attempt = Number(msg.attempt || 1);
return msg;`,

  "3fbbfda5d4519a8a": `const state = msg.climate_state;
if (!msg.climate_entity || ["unknown", "unavailable", undefined, null, ""].includes(state)) {
    msg.failure_reason = "climate indisponível durante encerramento";
    return [null, null, msg];
}
if (["unknown", "unavailable"].includes(msg.stored_snapshot)) {
    msg.failure_reason = "estado anterior indisponível durante encerramento";
    return [null, null, msg];
}

let restore = null;
try { restore = JSON.parse(msg.stored_snapshot); } catch (error) { msg.snapshot_error = error.message; }
delete msg.restore_fallback;
if (typeof restore?.state !== "string" || ["unknown", "unavailable", ""].includes(restore.state)) {
    // Sem estado anterior, nunca desliga nem liga: um ar ligado só sai dos 16 °C.
    restore = state === "off" ? { state: "off", temperature: null, fan_mode: null } : { state: "cool", temperature: 23, fan_mode: "auto" };
    msg.restore_fallback = state !== "off";
    node.warn("Estado anterior ausente ou inválido: o ar fica " + (state === "off" ? "desligado, como está." : "ligado em 23 °C."));
}

// Se alguém desligou o ar durante a emergência, ele continua desligado.
msg.left_off = state === "off" && restore.state !== "off";
if (msg.left_off) restore = { state: "off", temperature: null, fan_mode: null };
msg.restore = restore;
return restore.state === "off" && state === "off" ? [msg, null, null] : [null, msg, null];`,

  "2d4e5f16992b02a3": `const temperature = Number.parseFloat(msg.restore?.temperature);
return Number.isFinite(temperature) ? [msg, null] : [null, msg];`,

  "33cff748799e2546": `flow.set(${LOCK}, null);
flow.set(${INCOMPLETE}, null, "persistent");
flow.set(${HOLD}, null);
flow.set(${WINDOWS}, 0);
delete msg.lock_held;
msg.normalized_at = new Date().toISOString();
node.status({ fill: "green", shape: "dot", text: msg.restore?.state === "off" ? "desligado" : "estado anterior restaurado" });
return [msg, msg, msg, msg];`,

  "3653df579248c807": `if (msg.lock_held) flow.set(${LOCK}, null);
delete msg.lock_held;
const attempt = Math.max(1, Number(msg.attempt || 1));
const reason = msg.failure_reason || msg.error?.message || "falha desconhecida";
msg.failure_reason = reason;
msg.failure_operation = "stop";
node.warn("Encerramento do resfriamento: " + reason + " (tentativa " + attempt + "/3)");

if (attempt < 3) {
    msg.attempt = attempt + 1;
    delete msg.error;
    return [msg, null, null];
}

// Avisa e tenta de novo a cada janela. Se o ar responde e já saiu da emergência, mas não aceita o ajuste
// anterior, para na terceira janela do ciclo. Nada aqui repete sem esperar.
msg.attempt = attempt;
const state = msg.restored_climate_state ?? msg.climate_state;
const now = (msg.restored_climate_entity ?? msg.climate_entity)?.attributes;
const emergency = (mode, temperature) => mode === "cool" && Number(temperature) === 16;
const reachable = Boolean(state) && !["unknown", "unavailable"].includes(state);
const stuck = emergency(state, now?.temperature) && !emergency(msg.restore?.state, msg.restore?.temperature);
if (msg.release_partial || !msg.restore || !reachable || stuck) {
    delete msg.release_partial;
    return [null, msg, null];
}
const windows = Number(flow.get(${WINDOWS}) || 0) + 1;
flow.set(${WINDOWS}, windows);
if (windows < 3) return [null, msg, null];
msg.release_partial = true;
return [null, null, msg];`,

  "030e7e2e244bc035": `if (!Number.isFinite(Number.parseFloat(msg.trigger_temperature))) {
    msg.attempt = 1;
    node.status({ fill: "yellow", shape: "ring", text: "sem leitura da CPU: nova janela" });
    return msg;
}
node.status({ fill: "grey", shape: "ring", text: "saída cancelada: CPU voltou a subir" });
return null;`,
};

const RETRY_DECISION = `if (msg.start_committed) return [msg, null];
// Outro início já assumiu o ar: esta tentativa antiga não pode desfazê-lo.
if (msg.start_id !== flow.get(${START_ID}) || flow.get(${LOCK})) {
    node.status({ fill: "blue", shape: "ring", text: "tentativa antiga descartada" });
    return null;
}
// Sem leitura não dá para dizer que esfriou: mantém a tentativa.
return Number.isFinite(Number.parseFloat(msg.trigger_temperature)) ? [null, msg] : [msg, null];`;

// Room for the ownership node before the commands.
const MOVED = [["8c3d9e9163059731", 2340, 560], ["2e77d30f5abbb9e8", 2640, 560], ["cc598d0965e30fe5", 2860, 560],
  ["a32c4cc997cdaee0", 3120, 560], ["47cae39680ac8969", 3380, 560], ["c57195edaf731fea", 3660, 560],
  ["303ec8403542617c", 3940, 560], ["bed05acc4339b69c", 4210, 560], ["rpi_layout_validation_failure_out", 4115, 640],
  ["aa1a0d2a4b3dfd43", 4390, 660], ["b826f528fd92e2bd", 4390, 700], ["048e2325e2e65944", 4390, 740],
  ["rpi_layout_restore_off_wait_out", 1770, 930], ["58fc2938de8879ce", 3290, 960], ["d4a1580cc965ba33", 3540, 1040],
  ["feff1e28b5cf244b", 3820, 1040], ["ff9a68d5d76c1aab", 4080, 1040], ["rpi_layout_restore_validation_failure_out", 4255, 1090],
  ["b9a3beb0d37aad9a", 4350, 980], ["33cff748799e2546", 4600, 980]];

// Nodes of the former rollback path, replaced by the single release path.
const RETIRED = ["rpi_layout_startup_rollback_in", "6e624c181ac580f8", "9b036ac57fe732eb", "87c69add421941ca",
  "2721ff200d00c0f6", "rpi_layout_cancel_snapshot_clear_out"];

// Adds the firmware-flag and peak starts to the tab. Both enter the existing ownership check, so
// snapshot, confirmation, retries, notices and restoration stay the same single path.
export function applyThermalLimitStarts(flows) {
  const byId = new Map(flows.map((node) => [node.id, node]));
  const GROUP = "rpi_thermal_group";
  const START = "5ae977feca8f9b01";
  const DETECT = "c8f8e5b532232a4f";
  const { peakAboveCelsius, peakForSeconds, stopForMinutes } = RPI_COOLING;
  const put = (node) => {
    const complete = { z: TAB, ...node };
    if (byId.has(node.id)) Object.assign(byId.get(node.id), complete);
    else { flows.push(complete); byId.set(node.id, complete); }
    if (node.g) {
      const members = byId.get(node.g).nodes;
      if (!members.includes(node.id)) members.push(node.id);
    }
  };
  const link = (id, type, name, g, x, y, links, wires = []) =>
    put({ id, type, g, name, ...(type === "link out" ? { mode: "link" } : {}), links, x, y, wires });
  const hot = byId.get("9b0dbe523189f263");
  const cpuState = '$entities("sensor.raspberry_pi_cpu_temperature").state';
  const code = (id, g, name, func, x, y, wires) => put({
    id, type: "function", g, name, func, outputs: wires.length, timeout: 0, noerr: 0,
    initialize: "", finalize: "", libs: [], x, y, wires,
  });
  const change = (id, name, x, y, rules, wires) => put({
    id, type: "change", g: GROUP, name, rules, action: "", property: "", from: "", to: "", reg: false, x, y, wires,
  });
  const set = (p, to, tot, pt = "msg") => ({ t: "set", p, pt, to, tot });

  put({
    id: GROUP, type: "group", name: "1b. Limite térmico do firmware e pico de temperatura",
    style: { ...byId.get(DETECT).style }, nodes: byId.get(GROUP)?.nodes ?? [], x: 2614, y: 39, w: 982, h: 352,
  });
  put({
    ...structuredClone(hot), id: "rpi_thermal_flags", g: GROUP, name: "Limites térmicos do firmware",
    entities: { entity: ["sensor.raspberry_pi_throttled_hex"], substring: [], regex: [] },
    ifState: "", ifStateType: "str", ifStateOperator: "is", for: "0",
    outputInitially: true, outputOnlyOnStateChange: true, outputs: 1,
    ignorePrevStateUnknown: false, ignorePrevStateUnavailable: false,
    outputProperties: [...structuredClone(hot.outputProperties),
      { property: "trigger_temperature", propertyType: "msg", value: cpuState, valueType: "jsonata" }],
    x: 2780, y: 100, wires: [["rpi_thermal_flags_decide"]],
  });
  code("rpi_thermal_flags_decide", GROUP, "Limite térmico novo ou ativo?", THERMAL_DECISION, 3120, 100, [["rpi_thermal_start_out"]]);
  put({
    ...structuredClone(hot), id: "rpi_thermal_peak", g: GROUP,
    name: `Pico: CPU > ${celsiusText(peakAboveCelsius)} °C por ${peakForSeconds} s`,
    ifState: String(peakAboveCelsius), for: String(peakForSeconds), forUnits: "seconds",
    x: 2790, y: 180, wires: [["rpi_thermal_peak_prepare"], []],
  });
  change("rpi_thermal_peak_prepare", "Preparar início por pico", 3110, 180, [
    set("operation", "start", "str"), set("attempt", "1", "num"), set("start_source", "temperature_peak", "str"),
    set("start_committed", "true", "bool"), set("trigger_temperature", "$number(payload)", "jsonata"),
  ], [["rpi_thermal_start_out"]]);
  link("rpi_thermal_start_out", "link out", "Limite térmico → ownership", GROUP, 3395, 140, ["rpi_layout_hot_retry_in"]);

  // Lock busy: wait and reread ownership.
  link("rpi_thermal_busy_in", "link in", "Operação em curso", GROUP, 2665, 240, ["rpi_thermal_busy_out"], [["rpi_thermal_busy_wait"]]);
  put({
    ...structuredClone(byId.get("2715a6cbdf6f5683")), id: "rpi_thermal_busy_wait", g: GROUP, name: "Aguardar operação 60 s",
    x: 2850, y: 240, wires: [["rpi_thermal_busy_retry_out"]],
  });
  link("rpi_thermal_busy_retry_out", "link out", "Reler ownership", GROUP, 3035, 240, ["rpi_layout_hot_retry_in"]);
  link("rpi_thermal_busy_out", "link out", "Limite térmico → aguardar", DETECT, 1285, 60, ["rpi_thermal_busy_in"]);
  const wire = (id, wires) => Object.assign(byId.get(id), { outputs: wires.length, wires });
  const startLock = byId.get("482e20c891bc1dd8");
  wire(startLock.id, [startLock.wires[0], startLock.wires[1], ["rpi_thermal_busy_out"]]);
  startLock.initialize = `flow.set(${LOCK}, null); // o restart interrompe a operação; o ownership a retoma`;

  // Minimum time on: the temperature may already be low when the firmware flag arrives.
  link("rpi_thermal_hold_in", "link in", "Receber início concluído", GROUP, 2665, 300, ["rpi_thermal_hold_out", "rpi_thermal_applied_out", "rpi_layout_failure_rollback_out"], [["rpi_thermal_hold_check"]]);
  put({
    id: "rpi_thermal_hold_check", type: "switch", g: GROUP, name: "Limite térmico?", property: "start_committed",
    propertyType: "msg", rules: [{ t: "true" }], checkall: "false", repair: false, outputs: 1,
    x: 2840, y: 300, wires: [["rpi_thermal_hold_prepare"]],
  });
  change("rpi_thermal_hold_prepare", `Tempo mínimo de ${stopForMinutes} min`, 3110, 300, [
    set("rpi_emergency_cooling_hold_until", `$millis() + ${stopForMinutes * 60000}`, "jsonata", "flow"),
    set("operation", "stop", "str"), set("stop_source", "thermal_limit_window", "str"), set("attempt", "1", "num"),
    ...["previous_climate", "start_committed", "busy_waits", "failure_reason", "error"]
      .map((p) => ({ t: "delete", p, pt: "msg" })),
  ], [["rpi_thermal_window_out"]]);
  link("rpi_thermal_window_out", "link out", "Iniciar janela de encerramento", GROUP, 3395, 300, ["rpi_thermal_window_in"]);
  link("rpi_thermal_window_in", "link in", "Janela após limite térmico", DETECT, 1425, 280, ["rpi_thermal_window_out", "rpi_thermal_window_again_out", "rpi_thermal_window_failed_out", "rpi_thermal_owner_unread_out"], [["a35f9d7d54ac6026"]]);
  byId.get("a35f9d7d54ac6026").extend = true; // a new limit restarts the minimum time
  link("rpi_thermal_window_again_out", "link out", "Sem leitura → nova janela", "4afb66a093b1940d", 1620, 1180, ["rpi_thermal_window_in"]);
  wire("030e7e2e244bc035", [["rpi_thermal_window_again_out"]]);
  link("rpi_thermal_window_failed_out", "link out", "Falha ao devolver → nova janela", "4afb66a093b1940d", 835, 1215, ["rpi_thermal_window_in"]);
  wire("3653df579248c807", [["b69a6887788d1c54"], ["429438d87ff983ef", "rpi_thermal_window_failed_out"], ["rpi_thermal_release_partial_out"]]);
  link("rpi_thermal_release_partial_out", "link out", "Parar de insistir → liberar", "4afb66a093b1940d", 755, 1280, ["rpi_thermal_release_partial_in"]);
  link("rpi_thermal_release_partial_in", "link in", "Liberar sem confirmar tudo", "4afb66a093b1940d", 4200, 930, ["rpi_thermal_release_partial_out"], [["b9a3beb0d37aad9a"]]);
  link("rpi_thermal_hold_out", "link out", "Início concluído → tempo mínimo", START, 4670, 460, ["rpi_thermal_hold_in"]);

  // Retry: a committed start continues even when the CPU already cooled down; an old one never undoes another.
  code("rpi_thermal_retry_check", START, "Manter, descartar ou cancelar?", RETRY_DECISION, 1390, 680,
    [["rpi_thermal_retry_out"], ["80a75ea8907407b3"]]);
  link("rpi_thermal_retry_out", "link out", "Manter tentativa → ownership", START, 1575, 640, ["rpi_layout_hot_retry_in"]);
  byId.get("426ce86b78602275").wires[1] = ["rpi_thermal_retry_check"];
  Object.assign(byId.get("80a75ea8907407b3"), { x: 1700, y: 720 });
  Object.assign(byId.get("rpi_layout_cancel_restore_out"), { x: 1885, y: 720 });

  const finalize = byId.get("0cca7636547bd45c").wires;
  finalize[0] = [...new Set([...finalize[0], "rpi_thermal_hold_out"])];
  const ownership = byId.get("rpi_layout_hot_retry_in");
  ownership.links = [...new Set([...ownership.links, "rpi_thermal_start_out", "rpi_thermal_retry_out", "rpi_thermal_busy_retry_out"])];
  // Ownership first, then the commands; every exit uses the same release path.
  Object.assign(byId.get("a6f0fa154aac7b84"), { name: "Assumir ownership antes de comandar", x: 2110, y: 460 });
  wire("26d9d7195ce14910", [["a6f0fa154aac7b84"]]);
  wire("a6f0fa154aac7b84", [["8c3d9e9163059731"]]);
  link("rpi_thermal_applied_out", "link out", "Reaplicado → tempo mínimo", START, 4390, 780, ["rpi_thermal_hold_in"]);
  const confirmed = byId.get("bed05acc4339b69c").wires;
  wire("bed05acc4339b69c", [["0cca7636547bd45c"], confirmed[1], confirmed[2], ["rpi_thermal_applied_out"]]);
  wire("065453aa19652afe", [["2715a6cbdf6f5683"], ["7a46b455ab19f6f1"], ["rpi_layout_failure_rollback_out"], ["93a520c87fdd951a"]]);
  wire("80a75ea8907407b3", [["rpi_layout_cancel_restore_out"]]);
  wire("ff9a68d5d76c1aab", [["b9a3beb0d37aad9a"], ["rpi_layout_restore_validation_failure_out"]]);
  const reroute = (id, name, target) => {
    Object.assign(byId.get(id), { name, links: [target] });
    const input = byId.get(target);
    input.links = [...new Set([...input.links, id])];
  };
  reroute("rpi_layout_classifier_rollback_out", "Sem leitura → tentar de novo", "rpi_layout_start_failure_in");
  reroute("rpi_layout_failure_rollback_out", "Falha final → janela de encerramento", "rpi_thermal_hold_in");
  reroute("rpi_layout_cancel_restore_out", "Cancelado → devolver o ar", "rpi_layout_stop_prepare_in");
  for (const id of ["338e309762aa7a99", "54b8e92dac5342a4"]) {
    const read = byId.get(id);
    read.outputProperties = read.outputProperties.filter((item) => item.property !== "stored_snapshot");
  }
  for (const [id, func] of Object.entries(FUNCTIONS)) byId.get(id).func = func;
  // The release window starts as soon as the CPU reading comes back.
  Object.assign(byId.get("213e93913539d640"), { ignorePrevStateUnavailable: false, ignorePrevStateUnknown: false });
  byId.get("54b8e92dac5342a4").outputProperties = [
    ...byId.get("54b8e92dac5342a4").outputProperties.filter((item) => item.property !== "last_set"),
    { property: "last_set", propertyType: "msg", valueType: "jsonata",
      value: `$lookup($entities("sensor.termostatos_ultima_temperatura_ajustada").attributes.temperatures, "climate.ar_condicionado_escritorio")` },
  ];
  // An air conditioner that was off gets its set point and fan back first, and is turned off last.
  const mode = 'restore.state = "off" ? "cool" : restore.state';
  byId.get("54e8149a2939446d").data = `{"hvac_mode": ${mode}}`;
  byId.get("abef0869bb9f8954").data = `{"temperature": $number(restore.temperature), "hvac_mode": ${mode}}`;
  const RESTORE = "4afb66a093b1940d";
  put({ id: "rpi_restore_was_off", type: "switch", g: RESTORE, name: "Estava desligado?", property: "restore.state",
    propertyType: "msg", rules: [{ t: "eq", v: "off", vt: "str" }, { t: "else" }], checkall: "false", repair: false,
    outputs: 2, x: 3050, y: 1040, wires: [["58fc2938de8879ce"], ["d4a1580cc965ba33"]] });
  // An unreadable owner helper is not "off": ask again in the next window.
  put({ id: "rpi_thermal_owner_unread", type: "switch", g: RESTORE, name: "Helper sem leitura?", property: "cooling_owner",
    propertyType: "msg", rules: [{ t: "neq", v: "off", vt: "str" }], checkall: "false", repair: false, outputs: 1,
    x: 950, y: 1060, wires: [["rpi_thermal_owner_unread_out"]] });
  link("rpi_thermal_owner_unread_out", "link out", "Sem leitura do helper → nova janela", RESTORE, 1115, 1060, ["rpi_thermal_window_in"]);
  wire("8a59f82d6ce4aadf", [["6162b449cc4a318b"], ["rpi_thermal_owner_unread"]]);
  wire("3fbbfda5d4519a8a", [["rpi_layout_restore_off_wait_out"], ["54e8149a2939446d"], ["rpi_layout_restore_decision_failure_out"]]);
  wire("58fc2938de8879ce", [["d4a1580cc965ba33"]]);
  wire("94cf8f23337b9e97", [["rpi_restore_was_off"]]);
  byId.get("rpi_layout_restore_wait_in").wires = [["rpi_restore_was_off"]];
  const restored = byId.get("ff9a68d5d76c1aab");
  restored.func = restored.func.replace("Number(restore.temperature)", "Number.parseFloat(restore.temperature)");
  for (const [id, x, y] of MOVED) Object.assign(byId.get(id), { x, y });

  const retired = new Set(RETIRED);
  for (const node of flows) {
    for (const key of ["nodes", "links", "scope"]) if (Array.isArray(node[key])) node[key] = node[key].filter((id) => !retired.has(id));
  }
  flows.splice(0, flows.length, ...flows.filter((node) => !retired.has(node.id)));
  return flows;
}

// Updates the threshold checks, the flow functions and bilingual notice catalog.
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
  // The tab description states the same rule; it once kept 81,9 °C / 70 °C after the thresholds moved.
  const tab = byId.get(TAB);
  if (tab?.type !== "tab") throw new Error(`Cooling tab not found: ${TAB}`);
  const startText = /Inicia após [0-9]+ minutos? acima de [0-9]+(?:,[0-9]+)? °C/;
  const stopText = /encerra após [0-9]+ minutos? abaixo de [0-9]+(?:,[0-9]+)? °C/;
  if (!startText.test(tab.info ?? "") || !stopText.test(tab.info)) throw new Error("Cooling tab description rule not found");
  tab.info = tab.info
    .replace(startText, `Inicia após ${startForMinutes} minutos acima de ${celsiusText(hot)} °C`)
    .replace(stopText, `encerra após ${stopForMinutes} minutos abaixo de ${celsiusText(normal)} °C`);
  const peakRule = `; inicia também quando o firmware registra limite térmico ou em pico acima de ${celsiusText(RPI_COOLING.peakAboveCelsius)} °C`;
  tab.info = tab.info.replace(/; inicia também quando o firmware[^;]*(?=;)/, "")
    .replace(/(Inicia após [^;]*)(?=;)/, `$1${peakRule}`);
  applyThermalLimitStarts(flows);
  applyOfficeCooling(flows);
  return installCatalogs ? applyCoolingNoticeCatalogs(flows, byId) : flows;
}
