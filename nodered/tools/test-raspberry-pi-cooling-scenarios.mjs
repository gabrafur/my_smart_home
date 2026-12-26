// Runs the real resfriamento_raspberry_pi tab end to end with a virtual clock, Home Assistant and air
// conditioner, so timers, retries, locks and interrupted cycles are exercised without touching the house.
import assert from "node:assert/strict";
import fs from "node:fs";
import jsonata from "jsonata";

const flows = JSON.parse(fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"));
const TAB = "456b32bd5d59b0d6";
const nodes = new Map(flows.filter((node) => node.z === TAB).map((node) => [node.id, node]));
const CPU = "sensor.raspberry_pi_cpu_temperature";
const FLAGS = "sensor.raspberry_pi_throttled_hex";
const AC = "climate.ar_condicionado_escritorio";
const OWNER = "input_boolean.raspberry_pi_emergency_cooling";
const DOOR = "binary_sensor.sensor_porta_escritorio_contact";
const LAST = "sensor.termostatos_ultima_temperatura_ajustada";
const SAVED = "input_text.raspberry_pi_emergency_cooling_previous_climate";
const NOTICES = { adb240fe59ad2ae7: "started", fb7ee906fa3b1033: "recovered", "12141375e10fc751": "failed" };
const UNIT = { milliseconds: 1, ms: 1, seconds: 1000, second: 1000, s: 1000, minutes: 60000, minute: 60000, min: 60000 };
const START = Date.parse("2026-12-24T10:00:00Z");
const expressions = new Map();

class House {
  constructor({ ac = ["off", null, "auto"], cpu = 58, owner = "off", saved = "", flags = "0x0", room = null, door = "off", last = null } = {}) {
    this.now = START;
    this.queue = [];
    this.order = 0;
    this.offline = false; // the air conditioner left the network
    this.ignore = new Set(); // commands accepted but not applied
    this.notices = [];
    this.errors = [];
    this.commands = [];
    this.persistent = new Map();
    this.states = {
      [CPU]: { state: String(cpu), attributes: {} }, [FLAGS]: { state: flags, attributes: {} },
      [OWNER]: { state: owner, attributes: {} }, [SAVED]: { state: saved, attributes: {} },
      [AC]: { state: ac[0], attributes: { temperature: ac[1], fan_mode: ac[2], current_temperature: room } },
      [DOOR]: { state: door, attributes: {} },
    };
    this.target = ac[1] ?? last ?? 23;
    this.states[LAST] = { state: "1", attributes: { temperatures: { [AC]: { temperature: this.target } } } };
    this.start();
  }

  get ac() { const { state, attributes } = this.states[AC]; return [state, attributes.temperature, attributes.fan_mode]; }
  get owned() { return this.states[OWNER].state; }

  // Node-RED (re)start: memory context, timers and messages in flight are lost.
  start() {
    this.queue = [];
    this.memory = new Map();
    this.active = new Map();
    this.timers = new Map();
    for (const node of nodes.values()) {
      if (node.type === "function" && node.initialize) this.code(node.initialize, {}, node);
      if (node.type === "inject" && node.once) this.later(Number(node.onceDelay) * 1000, () => this.emit(node, 0, { payload: this.now }));
      if (node.type === "inject" && node.repeat) this.tick(node);
      if (node.type === "server-state-changed" && node.outputInitially) {
        const entity = node.entities.entity[0];
        this.later(1000, () => this.changed(node, entity, this.states[entity], this.states[entity], true));
      }
    }
  }

  // The interval starts with the flows and does not wait for the previous reading.
  tick(node) {
    this.later(Number(node.repeat) * 1000, () => { this.tick(node); return this.emit(node, 0, {}); });
  }

  later(delay, action) {
    const item = { at: this.now + delay, order: this.order++, action };
    this.queue.push(item);
    return item;
  }

  async run(minutes, onMinute) {
    const end = this.now + minutes * 60000;
    if (onMinute) for (let minute = 1; minute <= minutes; minute++) this.later(minute * 60000, () => onMinute(minute));
    for (;;) {
      this.queue.sort((a, b) => a.at - b.at || a.order - b.order);
      if (!this.queue.length || this.queue[0].at > end) break;
      const item = this.queue.shift();
      this.now = item.at;
      await item.action();
    }
    this.now = end;
  }

  async set(entity, state, attributes) {
    const before = this.states[entity];
    const last_changed = before.state === String(state) ? before.last_changed : new Date(this.now).toISOString();
    this.states[entity] = { state: String(state), attributes: attributes ?? before.attributes, last_changed };
    // The sensor of the last set point follows the air conditioner, as homeassistant/packages/termostatos.yaml does.
    if (entity === AC && Number.isFinite(attributes?.temperature)) this.states[LAST].attributes.temperatures[AC].temperature = attributes.temperature;
    for (const node of nodes.values()) {
      if (node.type === "server-state-changed" && node.entities.entity.includes(entity)) {
        await this.changed(node, entity, before, this.states[entity], false);
      }
    }
  }

  // Same rules as EventsStateController of node-red-contrib-home-assistant-websocket 0.80.3.
  async changed(node, entity, before, after, initial) {
    if ((node.ignoreCurrentStateUnavailable && after.state === "unavailable")
      || (node.ignorePrevStateUnavailable && before.state === "unavailable")) return;
    if (!initial && node.outputOnlyOnStateChange && before.state === after.state) return;
    const hit = node.ifState === "" || (node.ifStateOperator === "gt" ? Number(after.state) > Number(node.ifState)
      : Number(after.state) < Number(node.ifState));
    const wait = Number(node.for || 0) * UNIT[node.forUnits];
    const slot = this.active.get(node.id) ?? {};
    this.active.set(node.id, slot);
    const send = async (output) => {
      const msg = { data: { old_state: before, new_state: after } };
      await this.properties(node, msg, after);
      await this.emit(node, output, msg);
    };
    if (wait > 0) {
      if (before.state === after.state || initial || (node.ifState && hit && slot.on)) return;
      if (!hit) slot.on = false;
    }
    if (node.ifState && !hit) {
      this.cancel(slot.timer);
      return send(1);
    }
    if (!wait) return send(0);
    this.cancel(slot.timer);
    slot.on = true;
    slot.timer = this.later(wait, () => send(0));
  }

  cancel(item) { this.queue = this.queue.filter((other) => other !== item); }

  async properties(node, msg, entity) {
    for (const item of node.outputProperties ?? []) {
      if (item.valueType === "entityState") msg[item.property] = entity.state;
      else if (item.valueType === "entity") msg[item.property] = structuredClone(entity);
      else if (item.valueType === "jsonata") msg[item.property] = await this.jsonata(item.value, msg);
    }
  }

  async jsonata(source, msg) {
    if (!expressions.has(source)) expressions.set(source, jsonata(source));
    const expression = expressions.get(source);
    expression.registerFunction("millis", () => this.now);
    expression.registerFunction("entities", (id) => structuredClone(this.states[id]));
    return expression.evaluate(msg);
  }

  code(source, msg, node) {
    const now = () => this.now;
    class VirtualDate extends Date {
      constructor(...args) { super(...(args.length ? args : [now()])); }
      static now() { return now(); }
    }
    const store = (name) => name === "persistent" ? this.persistent : this.memory;
    const flow = { get: (key, name) => store(name).get(key), set: (key, value, name) => { store(name).set(key, value); } };
    return new Function("msg", "flow", "node", "Date", source)(msg, flow, { warn() {}, status() {}, error: (text) => { this.errors.push(text); } }, VirtualDate);
  }

  async emit(node, output, msg) {
    for (const target of node.wires?.[output] ?? []) await this.receive(nodes.get(target), structuredClone(msg));
  }

  async receive(node, msg) {
    if (!node) return;
    this.steps = this.stamp === this.now ? (this.steps ?? 0) + 1 : 0;
    this.stamp = this.now;
    assert(this.steps < 400, "repetição sem espera");
    if (NOTICES[node.id]) this.notices.push(`${NOTICES[node.id]}:${msg.stop_source ?? msg.start_source ?? msg.failure_reason}`);
    try {
      await this.handle(node, msg);
    } catch (error) {
      if (!error.home) throw error;
      const target = [...nodes.values()].find((item) => item.type === "catch" && item.scope?.includes(node.id));
      assert(target, `${node.id} sem catch`);
      await this.emit(target, 0, { ...msg, error: { message: error.message } });
    }
  }

  async handle(node, msg) {
    switch (node.type) {
      case "function": {
        const result = this.code(node.func, msg, node);
        const outputs = Array.isArray(result) ? result : [result];
        for (const [index, value] of outputs.entries()) if (value) await this.emit(node, index, value);
        return;
      }
      case "link out":
        for (const id of node.links) if (nodes.has(id)) await this.receive(nodes.get(id), structuredClone(msg));
        return;
      case "link in": return this.emit(node, 0, msg);
      case "switch": {
        const value = node.property.split(".").reduce((item, key) => item?.[key], msg);
        const index = node.rules.findIndex((rule) => rule.t === "else" || (rule.t === "true" && value === true)
          || (rule.t === "eq" && value === rule.v) || (rule.t === "neq" && value !== rule.v));
        return index < 0 ? undefined : this.emit(node, index, msg);
      }
      case "change":
        for (const rule of node.rules) {
          if (rule.t === "delete") delete msg[rule.p];
          else {
            const value = { str: () => rule.to, num: () => Number(rule.to), bool: () => rule.to === "true",
              jsonata: () => this.jsonata(rule.to, msg) }[rule.tot];
            assert(value, `${node.id}: ${rule.tot}`);
            if (rule.pt === "flow") this.memory.set(rule.p, await value());
            else msg[rule.p] = await value();
          }
        }
        return this.emit(node, 0, msg);
      case "delay":
        this.later(Number(node.timeout) * UNIT[node.timeoutUnits], () => this.emit(node, 0, msg));
        return;
      case "trigger": {
        const running = this.timers.get(node.id);
        if (msg.reset) { this.cancel(running?.item); this.timers.delete(node.id); return; }
        if (running && !node.extend) return;
        this.cancel(running?.item);
        this.timers.set(node.id, { item: this.later(Number(node.duration) * UNIT[node.units], () => {
          this.timers.delete(node.id);
          return this.emit(node, 0, msg);
        }) });
        return;
      }
      case "api-current-state": {
        const entity = this.states[node.entity_id];
        await this.properties(node, msg, entity);
        if (!node.halt_if) return this.emit(node, 0, msg);
        const hit = { is: () => entity.state === node.halt_if, gt: () => Number(entity.state) > Number(node.halt_if),
          lt: () => Number(entity.state) < Number(node.halt_if) }[node.halt_if_compare]();
        return this.emit(node, hit ? 0 : 1, msg);
      }
      case "api-call-service": {
        const data = node.data ? await this.jsonata(node.data, msg) : {};
        await this.call(node.action, node.entityId[0], data);
        return this.emit(node, 0, msg);
      }
      case "comment": case "debug": case "link call": return;
      default: throw new Error(`tipo sem simulação: ${node.type}`);
    }
  }

  async call(action, entity, data) {
    if (this.down || this.refuse?.has(action)) throw Object.assign(new Error("Home Assistant fora do ar"), { home: true });
    if (action === "input_boolean.turn_on") return this.set(entity, "on");
    if (action === "input_boolean.turn_off") return this.set(entity, "off");
    if (action === "input_text.set_value") return this.set(entity, data.value);
    assert.equal(entity, AC);
    this.commands.push(`${action.split(".")[1]}:${data.hvac_mode ?? ""}${data.temperature ?? ""}${data.fan_mode ?? ""}`);
    if (this.offline) throw Object.assign(new Error("ar fora da rede"), { home: true });
    if (this.ignore.has(action)) return undefined;
    const { state, attributes } = this.states[AC];
    if (action === "climate.set_temperature") {
      if (!(data.temperature >= 16 && data.temperature <= 30)) throw Object.assign(new Error("temperatura recusada"), { home: true });
      this.target = data.temperature;
      return this.set(AC, state, { ...attributes, temperature: data.temperature });
    }
    if (action === "climate.set_fan_mode") return this.set(AC, state, { ...attributes, fan_mode: data.fan_mode });
    if (action === "climate.set_hvac_mode") return this.set(AC, data.hvac_mode, { ...attributes, temperature: data.hvac_mode === "fan_only" ? null : this.target });
    assert.equal(action, "climate.turn_off");
    assert(state === "off" || this.target !== 16, "desligado com o ajuste de emergência na memória");
    return this.set(AC, "off", { ...attributes, temperature: null });
  }

  user(state, temperature, fan) { this.target = temperature ?? this.target; return this.set(AC, state, { temperature, fan_mode: fan, current_temperature: this.states[AC].attributes.current_temperature }); }
  room(temperature) { const { state, attributes } = this.states[AC]; return this.set(AC, state, { ...attributes, current_temperature: temperature }); }
  door(state) { return this.set(DOOR, state); }
  drop() { this.offline = true; return this.set(AC, "unavailable", {}); }
  back(state, temperature, fan, room = null) { this.offline = false; return this.set(AC, state, { temperature, fan_mode: fan, current_temperature: room }); }
}

const EMERGENCY = ["cool", 16, "high"];
const kinds = (house) => house.notices.map((notice) => notice.split(":")[0]);
const flag = (house) => house.set(FLAGS, "0x80000");
const settle = async (options) => { const house = new House(options); await house.run(1); return house; };
let scenarios = 0;
const scenario = async (name, action) => {
  try { await action(); scenarios += 1; } catch (error) { error.message = `${name}: ${error.message}`; throw error; }
};

// The owner's rule for every trigger: at the end the air conditioner is exactly as before.
const BEFORE = [["off", null, "auto"], ["cool", 23, "auto"], ["cool", 16, "high"], ["dry", 24, "low"], ["fan_only", null, "medium"]];
const TRIGGERS = {
  flag, // the CPU stays low all the time, as on 24/12/2026
  peak: async (house) => { await house.set(CPU, 71); house.later(120000, () => house.set(CPU, 58)); },
  threshold: async (house) => { await house.set(CPU, 68); house.later(300000, () => house.set(CPU, 58)); },
};
for (const [trigger, fire] of Object.entries(TRIGGERS)) {
  for (const before of BEFORE) {
    await scenario(`${trigger} com o ar em ${before.join("/")}`, async () => {
      const house = await settle({ ac: before });
      await fire(house);
      await house.run(4);
      assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
      if (trigger !== "threshold") {
        await house.run(5);
        assert.deepEqual(house.ac, EMERGENCY, "tempo mínimo");
      }
      await house.run(20);
      assert.deepEqual([house.ac, house.owned, house.states[SAVED].state], [before, "off", ""]);
      assert.deepEqual(kinds(house), ["started", "recovered"]);
      if (before[0] !== "off") assert(!house.commands.includes("turn_off:"), "nunca desliga um ar que estava ligado");
    });
  }
}

await scenario("flag e pico juntos geram um aviso e um ciclo", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await flag(house);
  await house.set(CPU, 71);
  await house.run(3);
  await house.set(CPU, 58);
  await house.run(30);
  assert.deepEqual([house.ac, house.owned, kinds(house)], [["cool", 23, "auto"], "off", ["started", "recovered"]]);
});

await scenario("limite novo renova o tempo mínimo", async () => {
  const house = await settle();
  await flag(house);
  await house.run(8);
  await house.set(FLAGS, "0x80008");
  await house.run(8);
  assert.deepEqual(house.ac, EMERGENCY, "16 min após o primeiro, 8 após o segundo");
  await house.run(4);
  assert.deepEqual([house.ac, house.owned, kinds(house)], [["off", null, "auto"], "off", ["started", "recovered"]]);
});

await scenario("tentativa antiga por temperatura não desfaz o limite térmico", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  house.ignore.add("climate.set_fan_mode");
  await house.set(CPU, 68);
  await house.run(2.3); // the first start fails its confirmation and waits 60 s
  house.ignore.clear();
  await house.set(CPU, 60);
  await flag(house);
  await house.run(5);
  assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
  await house.run(15);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("limite durante um início que falha e esfria não se perde", async () => {
  const house = await settle();
  house.ignore.add("climate.set_fan_mode");
  await house.set(CPU, 68);
  await house.run(2.05);
  await flag(house); // lock busy
  await house.set(CPU, 60);
  house.ignore.clear();
  await house.run(4);
  assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
  await house.run(15);
  assert.deepEqual([house.ac, house.owned], [["off", null, "auto"], "off"]);
});

await scenario("limite durante a devolução inicia outro ciclo", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await flag(house);
  while (house.memory.get("rpi_emergency_cooling_operation") !== "stop") await house.run(1 / 60);
  await house.set(FLAGS, "0xC0008");
  await house.run(3);
  assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
  await house.run(15);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("início cancelado porque a CPU esfriou devolve o ar", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  house.ignore.add("climate.set_fan_mode");
  await house.set(CPU, 68);
  await house.run(2.3);
  await house.set(CPU, 60);
  await house.run(3);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

for (const minutes of [2, 45]) {
  await scenario(`ar fora da rede por ${minutes} min no meio do início volta ao estado anterior`, async () => {
    const house = await settle({ ac: ["cool", 23, "auto"] });
    house.ignore.add("climate.set_fan_mode");
    await flag(house);
    await house.run(0.2);
    house.ignore.clear();
    await house.drop();
    await house.run(minutes);
    await house.back("cool", 16, "auto");
    await house.run(40);
    assert.deepEqual([house.ac, house.owned, house.states[SAVED].state], [["cool", 23, "auto"], "off", ""]);
  });
}

await scenario("ar fora da rede na devolução é devolvido depois, sem depender da CPU", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await flag(house);
  await house.run(5);
  await house.drop();
  await house.run(60);
  assert(kinds(house).includes("failed"));
  await house.back(...EMERGENCY);
  await house.run(15);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

for (const at of [0.02, 0.05, 0.3, 5, 10.05, 10.1, 10.2]) {
  for (const cpu of [58, 64, 69]) {
    await scenario(`restart do Node-RED ${at} min após o limite, CPU ${cpu}`, async () => {
      const house = await settle({ ac: ["cool", 23, "auto"] });
      await flag(house);
      await house.run(at);
      house.start();
      await house.set(CPU, cpu);
      await house.run(5);
      await house.set(CPU, 58);
      await house.run(30);
      assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
    });
  }
}

for (const captured_at of ["2026-12-01T00:00:00Z", "2026-12-24T09:58:00Z"]) {
  for (const ac of [["cool", 23, "auto"], EMERGENCY]) {
    await scenario(`estado "off" esquecido (${captured_at}) não toca no ar em ${ac.join("/")}`, async () => {
      const house = new House({ ac, saved: JSON.stringify({ state: "off", temperature: null, fan_mode: "auto", captured_at }) });
      await house.run(30);
      assert.deepEqual([house.ac, house.commands], [ac, []]);
      await flag(house);
      await house.run(25);
      assert.deepEqual([house.ac, house.owned], [ac, "off"]);
      assert(!house.commands.includes("turn_off:"));
    });
  }
}

await scenario("sem estado guardado, um ar ligado fica em 23 °C e um desligado continua desligado", async () => {
  for (const [ac, after] of [[EMERGENCY, ["cool", 23, "auto"]], [["off", null, "auto"], ["off", null, "auto"]]]) {
    const house = new House({ ac, owner: "on" });
    await house.run(25);
    assert.deepEqual([house.ac, house.owned], [after, "off"]);
  }
});

await scenario("CPU sem leitura não prende nem solta o ar cedo", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await flag(house);
  await house.run(5);
  await house.set(CPU, "unavailable");
  await house.run(30);
  assert.deepEqual(house.ac, EMERGENCY);
  await house.set(CPU, 57);
  await house.run(25);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("CPU sem leitura na inicialização tenta de novo", async () => {
  const house = new House({ ac: EMERGENCY, owner: "on", cpu: "unavailable",
    saved: JSON.stringify({ state: "cool", temperature: 23, fan_mode: "auto" }) });
  await house.run(1);
  await house.set(CPU, 58);
  await house.run(20);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("helper sem leitura no fim da janela não prende o ar em 16 °C", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await house.run(30, (minute) => house.set(CPU, 57 + minute % 3));
  await flag(house);
  await house.run(9);
  await house.set(OWNER, "unavailable");
  await house.run(3);
  await house.set(OWNER, "on");
  await house.run(12);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("CPU volta a 69 °C com a devolução incompleta: esfria de novo", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await flag(house);
  await house.run(10);
  house.ignore.add("climate.set_fan_mode");
  await house.run(0.3);
  assert.deepEqual([house.ac[1], house.owned], [23, "on"]);
  house.ignore.clear();
  await house.set(CPU, 69);
  await house.run(3);
  assert.deepEqual(house.ac, EMERGENCY);
  await house.set(CPU, 58);
  await house.run(25);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("restart entre a posse e o primeiro comando não esconde o gatilho de 67 °C", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"], cpu: 64, owner: "on",
    saved: JSON.stringify({ state: "cool", temperature: 23, fan_mode: "auto" }) });
  house.persistent.set("rpi_emergency_cooling_incomplete", true);
  await house.set(CPU, 69);
  await house.run(3);
  assert.deepEqual(house.ac, EMERGENCY);
});

for (const restart of [false, true]) {
  await scenario(`limite com o ar fora da rede por 4 min é atendido (restart: ${restart})`, async () => {
    const house = await settle({ ac: ["cool", 23, "auto"] });
    await house.drop();
    await flag(house);
    await house.run(1.5);
    if (restart) house.start();
    await house.run(2.5);
    await house.back("cool", 23, "auto");
    await house.run(3);
    assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
    await house.run(15);
    assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
  });
}

await scenario("ar fora da rede por horas: um aviso, sem insistir para sempre", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await house.drop();
  await flag(house);
  await house.run(180);
  assert(kinds(house).filter((kind) => kind === "failed").length <= 2);
  assert.equal(house.owned, "off");
  await house.back("cool", 23, "auto");
  await house.run(60);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("ajuste que nunca confirma não gera comandos sem fim", async () => {
  const house = await settle({ ac: ["dry", 24, "low"] });
  await flag(house);
  await house.run(5);
  house.ignore.add("climate.set_fan_mode");
  await house.run(60);
  assert.deepEqual([house.ac.slice(0, 2), house.owned], [["dry", 24], "off"]);
  const sent = house.commands.length;
  await house.run(180);
  assert.equal(house.commands.length, sent);
});

// The unit answers but never takes the previous fan back: at most three windows, whatever the reason.
for (const [name, before, fail, cpu] of [
  ["ignorada, CPU tocando 63 °C", ["dry", 24, "low"], "ignore", (minute) => minute % 25 ? 58 : 63],
  ["recusada com erro", ["dry", 24, "low"], "refuse", null],
  ["com 16 °C antes do gatilho", ["cool", 16, "low"], "ignore", null],
]) {
  await scenario(`devolução que não confirma para sozinha: ventilação ${name}`, async () => {
    const house = await settle({ ac: before });
    await flag(house);
    await house.run(5);
    if (fail === "refuse") house.refuse = new Set(["climate.set_fan_mode"]);
    else house.ignore.add("climate.set_fan_mode");
    await house.run(240, cpu ? (minute) => house.set(CPU, cpu(minute)) : undefined);
    assert.equal(house.owned, "off");
    assert.deepEqual(house.ac.slice(0, 2), before.slice(0, 2));
    assert(kinds(house).filter((kind) => kind === "failed").length <= 2);
  });
}

await scenario("Home Assistant cai ao liberar o ar: espera em vez de repetir sem parar", async () => {
  const house = await settle({ ac: ["dry", 24, "low"] });
  await flag(house);
  await house.run(5);
  house.ignore.add("climate.set_fan_mode");
  const call = house.call.bind(house);
  let refused = 0;
  house.call = (action, ...rest) => {
    if (action === "input_boolean.turn_off" && refused < 3) { refused += 1; house.down = true; }
    return call(action, ...rest);
  };
  await house.run(60);
  assert(refused >= 1);
  house.down = false;
  house.call = call;
  await house.run(60);
  assert.deepEqual([house.ac.slice(0, 2), house.owned], [["dry", 24], "off"]);
});

await scenario("vários limites com o ar fora da rede: uma só sequência de tentativas", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await house.drop();
  await house.run(12, (minute) => house.set(FLAGS, minute % 2 ? "0x80008" : "0x80000"));
  await house.back("cool", 23, "auto");
  await house.run(5);
  assert.deepEqual(house.ac, EMERGENCY);
  assert.equal(kinds(house).filter((kind) => kind === "started").length, 1);
  await house.run(20);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("ventilação recusada no início não repete comandos por 30 min", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  house.ignore.add("climate.set_fan_mode");
  await flag(house);
  await house.run(9);
  assert(house.commands.length <= 9, String(house.commands.length));
  await house.run(40);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

await scenario("quem desliga o ar durante a emergência o encontra desligado", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await flag(house);
  await house.run(5);
  await house.user("off", null, "auto");
  await house.run(20);
  assert.deepEqual([house.ac[0], house.owned], ["off", "off"]);
  house.states[LAST].attributes.temperatures[AC].temperature = 16; // left by the emergency
  await house.set(FLAGS, "0x80008");
  await house.run(25);
  assert.deepEqual([house.ac[0], house.target], ["off", 23], "o ajuste de emergência não vira o ajuste anterior");
});

await scenario("tentativa sem leitura da CPU continua", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  house.ignore.add("climate.set_fan_mode");
  await house.set(CPU, 68);
  await house.run(2.3);
  await house.set(CPU, "unavailable");
  house.ignore.clear();
  await house.run(2);
  assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
});

await scenario("Home Assistant fora do ar em qualquer ponto do ciclo", async () => {
  for (const at of [0, 0.05, 1, 9.95, 10.05, 10.15]) {
    const house = await settle({ ac: ["cool", 23, "auto"] });
    if (at) await flag(house);
    await house.run(at);
    house.down = true;
    if (!at) await flag(house);
    await house.run(6);
    house.down = false;
    await house.run(45);
    assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"], String(at));
  }
});

await scenario("sequências aleatórias sempre devolvem o estado anterior", async () => {
  let seed = 20261224;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let round = 0; round < 150; round++) {
    const before = BEFORE[round % BEFORE.length];
    const house = await settle({ ac: before });
    const log = [];
    for (let step = 0; step < 14; step++) {
      const pick = random();
      const action = pick < 0.45 ? "cpu" : pick < 0.6 ? "flag" : pick < 0.72 ? "restart" : pick < 0.86 ? "down" : "up";
      log.push(action);
      if (action === "cpu") await house.set(CPU, Math.round(56 + random() * 17));
      if (action === "flag") await house.set(FLAGS, house.states[FLAGS].state === "0x80008" ? "0x80000" : "0x80008");
      if (action === "restart") house.start();
      if (action === "down") house.down = true;
      if (action === "up") house.down = false;
      await house.run(random() * 6);
    }
    house.down = false;
    await house.set(FLAGS, "0x80000");
    await house.set(CPU, 63);
    await house.run(35);
    await house.set(CPU, 58);
    await house.run(45);
    assert.deepEqual([house.ac, house.owned], [before, "off"], `rodada ${round}: ${log.join(" ")}`);
    if (before[0] !== "off") assert(!house.commands.includes("turn_off:"), `rodada ${round}`);
  }
});

await scenario("subtensão, histórico antigo e CPU normal não ligam o ar", async () => {
  const house = await settle({ flags: "0x80000" });
  await house.set(FLAGS, "0x90001");
  await house.set(CPU, 66);
  await house.run(30);
  assert.deepEqual([house.commands, house.notices], [[], []]);
});

await scenario("CPU oscilando acima de 62 °C mantém o ar e depois o devolve", async () => {
  const house = await settle({ ac: ["cool", 23, "auto"] });
  await flag(house);
  await house.run(40, (minute) => house.set(CPU, minute % 6 ? 60 : 63));
  assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
  await house.set(CPU, 59);
  await house.run(12);
  assert.deepEqual([house.ac, house.owned], [["cool", 23, "auto"], "off"]);
});

// The office rule: hot room, closed door and air conditioner off -> cool at 23 °C; then back to off.
const OFF = ["off", null, "auto"];
const OFFICE = ["cool", 23, "auto"];
const HOT = { ac: OFF, room: 29, last: 25 };
const office = async (options = {}) => { const house = new House({ ...HOT, ...options }); await house.run(13); return house; };

await scenario("escritório quente liga em 23 °C só depois de 10 minutos e devolve desligado com o ajuste anterior", async () => {
  const house = new House(HOT);
  await house.run(10);
  assert.deepEqual([house.ac, house.commands], [OFF, []]);
  await house.run(3);
  assert.deepEqual([house.ac, house.commands], [OFFICE, ["set_hvac_mode:cool", "set_temperature:23"]]);
  await house.room(25.5);
  await house.run(9);
  assert.deepEqual(house.ac, OFFICE, "9 minutos abaixo de 26 °C");
  await house.run(3);
  assert.deepEqual([house.ac, house.target, house.commands.slice(2)], [OFF, 25, ["set_temperature:25", "turn_off:"]]);
  await house.run(60);
  assert.deepEqual([house.commands.length, house.notices, house.errors], [4, [], []]);
});

for (const [name, options] of Object.entries({
  "28 °C exatos": { room: 28 }, "porta aberta": { door: "on" }, "porta sem leitura": { door: "unavailable" },
  "temperatura sem leitura": { room: null }, "ar ligado em 25 °C": { ac: ["cool", 25, "low"] }, "ar já em 23 °C": { ac: OFFICE },
  "ar ventilando": { ac: ["fan_only", null, "medium"] }, "ar sem rede": { ac: ["unavailable", null, null] },
})) {
  await scenario(`escritório: ${name} não gera comando`, async () => {
    const house = await office(options);
    await house.room(options.room === undefined ? 24 : options.room);
    await house.run(40);
    assert.deepEqual([house.commands, house.notices, house.errors], [[], [], []]);
  });
}

await scenario("escritório: oscilação em torno de 28 °C e pausa do Node-RED recomeçam a contagem", async () => {
  const house = new House(HOT);
  for (let round = 0; round < 4; round++) {
    await house.run(8);
    await house.room(28);
    await house.run(2);
    await house.room(29);
  }
  assert.deepEqual(house.commands, []);
  await house.run(8);
  house.queue = [];
  house.now += 20 * 60000;
  house.start();
  await house.run(8);
  assert.deepEqual(house.commands, []);
  await house.run(4);
  assert.deepEqual(house.ac, OFFICE);
});

await scenario("escritório: fechar a porta com a sala já quente liga; abrir por 1 minuto devolve; passar por ela não", async () => {
  const house = await office({ door: "on" });
  assert.deepEqual(house.ac, OFF);
  await house.door("off");
  await house.run(2);
  assert.deepEqual(house.ac, OFFICE);
  await house.door("on");
  await house.run(0.5);
  await house.door("off");
  await house.run(5);
  assert.deepEqual(house.ac, OFFICE);
  await house.door("on");
  await house.run(3);
  assert.deepEqual([house.ac, house.target], [OFF, 25]);
  await house.door("off");
  await house.run(3);
  assert.deepEqual(house.ac, OFF, "descanso do compressor");
  await house.run(5);
  assert.deepEqual(house.ac, OFFICE);
});

for (const [name, state, target, fan] of [["desligou", "off", null, "auto"], ["mudou o ajuste", "cool", 20, "auto"], ["mudou o modo", "dry", 24, "low"]]) {
  await scenario(`escritório: alguém ${name} e a regra solta o controle até o dia seguinte`, async () => {
    const house = await office();
    const count = house.commands.length;
    await house.user(state, target, fan);
    await house.run(5);
    await house.door("on");
    await house.run(60);
    await house.door("off");
    await house.run(60);
    assert.deepEqual([house.ac, house.commands.length, house.errors], [[state, target, fan], count, []]);
    await house.user("off", null, "auto");
    await house.run(24 * 60);
    assert.deepEqual(house.ac, OFFICE);
  });
}

await scenario("escritório: sala fria por 10 minutos encerra a pausa de quem desligou", async () => {
  const house = await office();
  await house.user("off", null, "auto");
  await house.run(3);
  await house.room(25);
  await house.run(12);
  await house.room(29);
  await house.run(12);
  assert.deepEqual(house.ac, OFFICE);
});

for (const [trigger, fire] of Object.entries(TRIGGERS)) {
  await scenario(`emergência (${trigger}) sobre o escritório: usa 16 °C e devolve os 23 °C da regra`, async () => {
    const house = await office();
    await fire(house);
    await house.run(4);
    assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
    await house.run(25);
    assert.deepEqual([house.ac, house.owned], [OFFICE, "off"]);
    await house.room(25);
    await house.run(13);
    assert.deepEqual([house.ac, house.target], [OFF, 25]);
  });

  await scenario(`emergência (${trigger}) com a porta aberta: o ar só desliga depois dela`, async () => {
    const house = await office();
    await fire(house);
    await house.run(4);
    await house.door("on");
    await house.run(3);
    assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
    await house.run(30);
    assert.deepEqual([house.ac, house.owned, house.target], [OFF, "off", 25]);
  });
}

await scenario("emergência em qualquer segundo do início ou da devolução do escritório termina com o ar desligado", async () => {
  for (const phase of ["start", "stop"]) for (let second = 0; second <= 180; second += 5) for (const fire of Object.values(TRIGGERS)) {
    const house = phase === "start" ? new House(HOT) : await office();
    if (phase === "start") await house.run(9.5);
    else { await house.room(25); await house.run(9); }
    await house.run(second / 60);
    await fire(house);
    await house.run(5);
    assert.deepEqual([house.ac.slice(0, 2), house.owned], [["cool", 16], "on"], `${phase} ${second}`);
    await house.room(25);
    await house.run(45);
    assert.deepEqual([house.ac, house.owned, house.target], [OFF, "off", 25], `${phase} ${second}`);
  }
});

await scenario("emergência espera o comando do escritório que ainda está a caminho", async () => {
  for (const fire of Object.values(TRIGGERS)) {
    const house = await office();
    await house.room(25);
    const call = house.call.bind(house);
    // The air conditioner reports the room command 20 s later.
    house.call = async (action, entity, data) => entity === AC && house.owned === "off"
      ? void house.later(20000, () => call(action, entity, data)) : call(action, entity, data);
    while (!house.memory.get("rpi_office_cooling_command_at") || house.now - house.memory.get("rpi_office_cooling_command_at") > 1000) await house.run(1 / 60);
    await fire(house);
    await house.run(4);
    assert.deepEqual([house.ac, house.owned], [EMERGENCY, "on"]);
    await house.run(40);
    assert.deepEqual([house.ac, house.owned], [OFF, "off"]);
  }
});

await scenario("escritório: início não confirmado tenta 3 vezes, registra um erro e não insiste no dia", async () => {
  const house = new House(HOT);
  house.ignore.add("climate.set_hvac_mode");
  await house.run(120);
  assert.deepEqual([house.ac, house.commands.filter((item) => item === "set_hvac_mode:cool").length, house.errors.length], [OFF, 3, 1]);
});

await scenario("escritório: desligamento não confirmado insiste com espera e registra um erro", async () => {
  const house = await office();
  house.ignore.add("climate.turn_off");
  await house.room(25);
  await house.run(60);
  assert.equal(house.errors.length, 1);
  assert(house.commands.filter((item) => item === "turn_off:").length <= 8, "sem repetição rápida");
  house.ignore.clear();
  await house.run(12);
  assert.deepEqual([house.ac, house.target], [OFF, 25]);
});

await scenario("escritório: ajuste recusado no meio do início é completado na nova tentativa", async () => {
  const house = new House(HOT);
  house.refuse = new Set(["climate.set_temperature"]);
  await house.run(11.5);
  house.refuse = new Set();
  await house.run(4);
  assert.deepEqual([house.ac, house.errors], [OFFICE, []]);
});

await scenario("escritório: ar sem rede ou Node-RED reiniciado no meio não perdem a devolução", async () => {
  const offline = await office();
  await offline.drop();
  await offline.run(90);
  await offline.back("cool", 23, "auto", 25);
  await offline.run(13);
  assert.deepEqual([offline.ac, offline.target], [OFF, 25]);
  const restarted = await office();
  restarted.start();
  await restarted.room(25);
  await restarted.run(13);
  assert.deepEqual([restarted.ac, restarted.target], [OFF, 25]);
});

await scenario("escritório: sensor da sala mudo por 1 hora devolve o ar", async () => {
  const house = await office();
  await house.room(null);
  await house.run(58);
  assert.deepEqual(house.ac, OFFICE);
  await house.run(5);
  assert.deepEqual(house.ac, OFF);
});

await scenario("escritório: quem desliga o próprio ar com a sala quente não o vê religar no mesmo dia", async () => {
  const house = await office({ ac: ["cool", 20, "auto"] });
  await house.user("off", null, "auto");
  await house.run(120);
  assert.deepEqual([house.ac, house.commands], [OFF, []]);
  await house.room(25);
  await house.run(12);
  await house.room(29);
  await house.run(12);
  assert.deepEqual(house.ac, OFFICE, "sala fria por 10 minutos encerra a pausa");
});

await scenario("escritório: quem desliga durante a emergência não o vê religar no mesmo dia", async () => {
  const house = await office({ ac: ["cool", 20, "auto"] });
  await flag(house);
  await house.run(5);
  await house.user("off", null, "auto");
  await house.run(90);
  assert.deepEqual([house.ac, house.owned, house.commands.includes("set_temperature:23")], [OFF, "off", false]);
});

await scenario("escritório: quem desliga em qualquer segundo da partida encontra o ar desligado", async () => {
  for (let second = 5; second <= 175; second += 10) {
    const house = new House(HOT);
    for (let step = 0; house.ac[1] !== 23 && step < 1200; step++) await house.run(1 / 60);
    await house.run(second / 60);
    const count = house.commands.length;
    await house.user("off", null, "auto");
    await house.run(120);
    assert.deepEqual([house.ac, house.commands.length, house.errors], [OFF, count, []], `segundo ${second}`);
  }
});

await scenario("escritório: a partida não se repete com a porta aberta", async () => {
  const house = new House(HOT);
  house.ignore.add("climate.set_hvac_mode");
  for (let step = 0; !house.commands.length && step < 1200; step++) await house.run(1 / 60);
  await house.door("on");
  house.ignore.clear();
  await house.run(20);
  assert.deepEqual([house.ac, house.commands.filter((item) => item === "set_hvac_mode:cool").length, house.errors], [OFF, 1, []]);
});

await scenario("escritório: respostas lentas não enviam comando por cima da emergência nem de quem mexeu", async () => {
  // Every command of the rule takes effect at once, but its answer only arrives later.
  const slow = (house, delay) => {
    const handle = house.handle.bind(house);
    house.handle = async (node, msg) => {
      if (!node.id.startsWith("rpi_office_") || node.type !== "api-call-service") return handle(node, msg);
      const { emit } = house;
      house.emit = async (source, output, value) => source.id === node.id ? void house.later(delay, () => emit.call(house, source, output, value)) : emit.call(house, source, output, value);
      try { return await handle(node, msg); } finally { delete house.emit; }
    };
  };
  for (const delay of [20000, 25000, 90000]) for (const phase of ["start", "stop"]) for (const who of ["emergency", "person"]) {
    const house = phase === "start" ? new House(HOT) : await office();
    slow(house, delay);
    const count = house.commands.length;
    if (phase === "stop") await house.room(25);
    for (let second = 0; house.commands.length === count && second < 1200; second++) await house.run(1 / 60);
    const label = `${phase} ${who} ${delay}`;
    if (who === "emergency") {
      await flag(house);
      for (let second = 0; (house.owned !== "on" || house.ac[1] !== 16) && second < 240; second++) await house.run(1 / 60);
      for (let second = 0; second < 180; second++) { await house.run(1 / 60); assert.deepEqual(house.ac.slice(0, 2), ["cool", 16], label); }
      await house.room(25);
      await house.run(45);
      assert.deepEqual([house.ac, house.owned], [OFF, "off"], label);
    } else {
      const choice = phase === "start" ? OFF : ["cool", 20, "auto"];
      await house.user(...choice);
      await house.run(30);
      assert.deepEqual([house.ac, house.commands.length], [choice, count + 1], label);
    }
  }
  for (const delay of [20000, 25000, 90000]) {
    const house = await office();
    slow(house, delay);
    await house.room(25);
    await house.run(20);
    assert.deepEqual([house.ac, house.target, house.errors], [OFF, 25, []], `devolução com resposta em ${delay} ms`);
  }
});

await scenario("escritório: o aparelho religa em 16 °C, sobra da emergência, e ainda vai a 23 °C", async () => {
  const house = new House(HOT);
  house.target = 16;
  house.states[LAST].attributes.temperatures[AC].temperature = 16;
  await house.run(15);
  assert.deepEqual([house.ac, house.errors], [OFFICE, []]);
  await house.room(25);
  await house.run(20);
  assert.deepEqual([house.ac[0], house.target, house.errors], ["off", 23, []]);
});

await scenario("escritório: o aparelho religa em 16 °C com outro ajuste registrado e não fica sem controle", async () => {
  const house = new House(HOT);
  house.target = 16;
  await house.run(15);
  assert.deepEqual([house.ac, house.errors], [OFFICE, []]);
});

for (const room of [25, null]) {
  await scenario(`escritório: partida ignorada não se repete com a sala em ${room}`, async () => {
    const house = new House(HOT);
    house.ignore.add("climate.set_hvac_mode");
    for (let second = 0; !house.commands.length && second < 1200; second++) await house.run(1 / 60);
    const count = house.commands.length;
    house.ignore.clear();
    await house.room(room);
    await house.run(8);
    assert.deepEqual([house.ac.slice(0, 1), house.commands.length, house.errors], [["off"], count, []]);
  });
}

await scenario("escritório: devolução que alterna entre ajustar e desligar registra um erro e espaça os pedidos", async () => {
  const house = await office();
  house.ignore.add("climate.turn_off");
  const count = house.commands.length;
  await house.room(25);
  // After every request to turn off, the device goes back to the setting of the rule.
  for (let minute = 0, seen = count; minute < 80; minute++) {
    await house.run(1);
    if (house.commands.length > seen && house.commands.at(-1).includes("turn_off")) await house.user("cool", 23, "auto");
    seen = house.commands.length;
  }
  assert.equal(house.errors.length, 1);
  assert.ok(house.commands.length - count <= 20, String(house.commands.length - count));
});

await scenario("escritório: 16 °C escolhidos à mão valem depois do ajuste e na devolução", async () => {
  for (const phase of ["start", "stop"]) {
    const house = phase === "start" ? new House(HOT) : await office();
    const step = phase === "start" ? "set_temperature" : "turn_off";
    house.ignore.add(`climate.${step}`);
    if (phase === "stop") await house.room(25);
    for (let second = 0; !house.commands.at(-1)?.startsWith(step) && second < 1500; second++) await house.run(1 / 60);
    house.ignore.clear();
    await house.user("cool", 16, "auto");
    const count = house.commands.length;
    await house.run(30);
    assert.deepEqual([house.ac.slice(0, 2), house.commands.length], [["cool", 16], count], phase);
  }
});

await scenario("escritório: temperatura sem valor finito não liga o ar", async () => {
  const house = new House(HOT);
  await house.room("Infinity");
  await house.run(30);
  assert.deepEqual(house.commands, []);
});

console.log(`Raspberry Pi cooling scenarios: ${scenarios} OK`);
