// Preventive cooling of the office, on the same tab as the emergency cooling of the Raspberry Pi
// (docs/RASPBERRY_PI_SYSTEM_HEALTH.md). One reading per minute decides everything, so a restart loses no timer.
// The emergency always wins: while it owns the air conditioner this rule only watches, and the two keep
// separate stored states.
export const OFFICE_COOLING = Object.freeze({
  startAboveCelsius: 28,
  stopBelowCelsius: 26,
  forMinutes: 10,
  setPointCelsius: 23,
  doorOpenMinutes: 1, // passing through the door does not cycle the compressor
  restMinutes: 5, // compressor rest between two starts of this rule
  unreadableMinutes: 60,
});

const TAB = "456b32bd5d59b0d6";
const GROUP = "rpi_office_group";
const AC = "climate.ar_condicionado_escritorio";
// Read by the emergency start lock: a command of this rule may still be on its way to the air conditioner.
export const OFFICE_BUSY = '"rpi_office_cooling_command_at"';
export const OFFICE_BUSY_MS = 30000;
const R = OFFICE_COOLING;

const DECISION = `const KEY = "rpi_office_cooling_v1";
const STORE = "persistent";
const MINUTE = 60000;
const now = Date.now();
const s = { ...(flow.get(KEY, STORE) ?? {}) };
const mode = msg.office_ac?.state;
const attributes = msg.office_ac?.attributes ?? {};
const target = Number.parseFloat(attributes.temperature);
const measured = Number.parseFloat(attributes.current_temperature);
const room = Number.isFinite(measured) ? measured : NaN;
const known = Boolean(mode) && !["unknown", "unavailable"].includes(mode);

// Uma pausa longa (Node-RED ou Home Assistant fora) recomeça a contagem.
if (now - Number(s.tick || 0) > 3 * MINUTE) s.hot = s.cool = s.open = s.blind = s.changed = null;
s.tick = now;
const since = (key, active) => { s[key] = active ? s[key] ?? now : null; };
const lasted = (key, minutes) => Boolean(s[key]) && now - s[key] >= minutes * MINUTE - 5000;
since("hot", known && room > ${R.startAboveCelsius});
since("cool", known && room < ${R.stopBelowCelsius});
since("open", msg.office_door === "on");
since("blind", !known || !Number.isFinite(room));
const today = new Date(now).toDateString();
if (s.manual !== today || lasted("cool", ${R.forMinutes})) s.manual = null;
const previousMode = s.mode;

const finish = (text, output = null, color = "grey") => {
    flow.set(KEY, s, STORE);
    if (output !== null) flow.set(${OFFICE_BUSY}, now);
    node.status({ fill: color, shape: s.phase ? "dot" : "ring", text });
    const out = [null, null, null, null];
    if (output !== null) out[output] = { office_previous: s.previous };
    return out;
};
const leave = (text) => {
    s.phase = s.changed = null;
    s.manual = today;
    return finish(text, null, "blue");
};
// Um comando por leitura: o seguinte só sai depois de reler o ar, a porta e a emergência.
const COMMANDS = ["cool", "target", "restore", "off"];
const command = (step, attempt = 1) => {
    Object.assign(s, { phase: ["cool", "target"].includes(step) ? "start" : "stop", step, attempt, at: now, changed: null, interrupted: null });
    return finish(s.phase === "start" ? "ligando em ${R.setPointCelsius} °C" : "devolvendo o ar", COMMANDS.indexOf(step), "yellow");
};
const release = (text) => {
    s.phase = s.step = null;
    s.released = now;
    return finish(text, null, "green");
};
const giveBack = () => mode === "off" ? release("devolvido: desligado") : command(target === s.previous ? "off" : "restore");

// A emergência da CPU tem prioridade: aqui só se observa.
if (msg.cooling_owner !== "off" || flow.get("rpi_emergency_cooling_operation")) {
    s.changed = null;
    s.interrupted = true;
    return finish("emergência da CPU no controle", null, "red");
}
if (known) s.mode = mode;
const ours = mode === "cool" && target === ${R.setPointCelsius};
// Entre os dois comandos o ar está em frio com o ajuste anterior ou com aquele em que o aparelho religou.
// Ele pode religar nos 16 °C da emergência mesmo com outro ajuste registrado: só vale na resposta ao comando de ligar.
if (s.phase === "start" && s.step === "cool" && mode === "cool" && target === 16) s.resume = 16;
const halfway = mode === "cool" && (target === s.previous || target === s.resume);
// Sala fria, sem leitura ou porta aberta: a partida não insiste nem ajusta.
const wanted = msg.office_door === "off" && room >= ${R.stopBelowCelsius};

if (!s.phase) {
    // Alguém desligou o próprio ar: a sala quente não o religa no mesmo dia.
    if (mode === "off" && previousMode && previousMode !== "off") s.manual = today;
    if (!lasted("hot", ${R.forMinutes})) return finish("temperatura normal", null, "green");
    if (mode !== "off") return finish("ar já ligado: sem ação");
    if (s.manual) return finish("alguém mexeu no ar hoje: sem ação", null, "blue");
    if (msg.office_door !== "off") return finish("porta aberta ou sem leitura");
    if (now - Number(s.released || 0) < ${R.restMinutes} * MINUTE) return finish("descanso do compressor");
    const last = Number.parseFloat(msg.last_set?.temperature);
    // 16 °C pode ser sobra de uma emergência.
    s.previous = last > 16 && last <= 30 ? last : ${R.setPointCelsius};
    s.resume = last;
    return command("cool");
}

if (!known) return finish("ar sem resposta: aguardando", null, "red");
const waited = now - s.at;

if (s.phase === "start") {
    if (ours) s.phase = "on";
    else if (mode !== "off" && !halfway) return leave("alguém mexeu no ar: controle solto");
    // O estado mudou depois do comando e o ar está desligado, sem emergência no meio: na dúvida, vale quem desligou.
    else if (mode === "off" && !s.interrupted && Date.parse(msg.office_ac.last_changed) >= s.at) return leave("alguém desligou o ar: controle solto");
    else if (!wanted && (halfway || waited >= 2 * MINUTE - 5000)) return giveBack();
    else if (halfway && s.step === "cool") return command("target");
    else if (waited < 2 * MINUTE - 5000) return finish("confirmando", null, "yellow");
    else if (s.attempt < 3) return command(halfway ? "target" : "cool", s.attempt + 1);
    else {
        node.error("O ar do escritório não confirmou frio a ${R.setPointCelsius} °C após 3 tentativas.", msg);
        s.manual = today;
        return giveBack();
    }
}

if (s.phase === "on") {
    if (!ours) {
        s.changed = s.changed ?? now;
        return lasted("changed", 1) ? leave("alguém mexeu no ar: controle solto") : finish("ajuste diferente: conferindo", null, "yellow");
    }
    s.changed = null;
    if (lasted("cool", ${R.forMinutes}) || lasted("open", ${R.doorOpenMinutes}) || lasted("blind", ${R.unreadableMinutes})) return giveBack();
    return finish("resfriando o escritório", null, "green");
}

if (mode === "off") return release("devolvido: desligado");
if (!ours && !halfway) return leave("alguém mexeu no ar: controle solto");
// O ajuste anterior foi confirmado: falta só desligar.
if (s.step === "restore" && target === s.previous) return command("off", s.attempt);
if (waited < (s.attempt < 3 ? 2 : 10) * MINUTE - 5000) return finish("confirmando", null, "yellow");
if (s.attempt === 3) node.error("O ar do escritório não confirmou a devolução após 3 tentativas. Nova tentativa a cada 10 minutos.", msg);
return command(target === s.previous ? "off" : "restore", s.attempt + 1);`;

export function applyOfficeCooling(flows) {
  const byId = new Map(flows.map((node) => [node.id, node]));
  const members = [];
  const put = (node) => {
    const complete = { z: TAB, g: GROUP, ...node };
    if (byId.has(node.id)) Object.assign(byId.get(node.id), complete);
    else { flows.push(complete); byId.set(node.id, complete); }
    members.push(node.id);
  };
  const property = (name, value) => ({ property: name, propertyType: "msg", value, valueType: "jsonata" });
  const service = (id, name, like, action, data, x, y, wires) => put({
    ...structuredClone(byId.get(like)), id, g: GROUP, name, action, data, x, y, wires,
  });
  const group = {
    id: GROUP, type: "group", z: TAB, name: "5. Escritório quente: ar preventivo (a emergência da CPU tem prioridade)",
    style: { ...byId.get("rpi_thermal_group").style }, nodes: members, x: 64, y: 1539, w: 1422, h: 222,
  };
  if (byId.has(GROUP)) Object.assign(byId.get(GROUP), group);
  else { flows.push(group); byId.set(GROUP, group); }
  put({ id: "rpi_office_tick", type: "inject", name: "Conferir a cada minuto", props: [], repeat: "60", crontab: "",
    once: false, onceDelay: "0.5", topic: "", x: 200, y: 1620, wires: [["rpi_office_read"]] });
  put({ ...structuredClone(byId.get("c57195edaf731fea")), id: "rpi_office_read", g: GROUP, name: "Ler ar, porta e emergência",
    outputProperties: [
      { property: "office_ac", propertyType: "msg", value: "", valueType: "entity" },
      property("office_door", '$entities("binary_sensor.sensor_porta_escritorio_contact").state'),
      property("cooling_owner", '$entities("input_boolean.raspberry_pi_emergency_cooling").state'),
      property("last_set", `$lookup($entities("sensor.termostatos_ultima_temperatura_ajustada").attributes.temperatures, "${AC}")`),
    ], x: 480, y: 1620, wires: [["rpi_office_decide"]] });
  put({ id: "rpi_office_decide", type: "function",
    name: `> ${R.startAboveCelsius} °C por ${R.forMinutes} min liga; < ${R.stopBelowCelsius} °C ou porta aberta devolve`,
    func: DECISION, outputs: 4, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x: 860, y: 1620,
    wires: [["rpi_office_cool"], ["rpi_office_target"], ["rpi_office_restore"], ["rpi_office_off"]] });
  service("rpi_office_cool", "Ligar em modo frio", "2e77d30f5abbb9e8", "climate.set_hvac_mode", '{"hvac_mode":"cool"}', 1330, 1580, [[]]);
  service("rpi_office_target", `Ajustar ${R.setPointCelsius} °C`, "cc598d0965e30fe5", "climate.set_temperature", `{"temperature":${R.setPointCelsius}}`, 1330, 1620, [[]]);
  service("rpi_office_restore", "Devolver ajuste anterior", "abef0869bb9f8954", "climate.set_temperature", '{"temperature":office_previous}', 1330, 1660, [[]]);
  service("rpi_office_off", "Desligar, como estava", "58fc2938de8879ce", "climate.turn_off", byId.get("58fc2938de8879ce").data, 1330, 1700, [[]]);
  put({ id: "rpi_office_catch", type: "catch", name: "Comando recusado", scope: ["rpi_office_cool", "rpi_office_target", "rpi_office_restore", "rpi_office_off"],
    uncaught: false, x: 180, y: 1720, wires: [["rpi_office_refused"]] });
  put({ id: "rpi_office_refused", type: "function", name: "Registrar: a próxima leitura tenta de novo",
    func: 'node.warn("Ar do escritório: " + (msg.error?.message ?? "comando recusado"));\nnode.status({ fill: "red", shape: "ring", text: "comando recusado: nova tentativa em até 2 min" });\nreturn null;',
    outputs: 1, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x: 480, y: 1720, wires: [[]] });
  group.nodes = members;
  byId.get(GROUP).nodes = members;
  const tab = byId.get(TAB);
  const rule = ` Escritório: acima de ${R.startAboveCelsius} graus por ${R.forMinutes} minutos, com a porta fechada e o ar desligado, liga em ${R.setPointCelsius} graus; devolve abaixo de ${R.stopBelowCelsius} graus por ${R.forMinutes} minutos ou com a porta aberta.`;
  tab.info = tab.info.replace(/ Escritório: .*$/, "") + rule;
  return flows;
}
