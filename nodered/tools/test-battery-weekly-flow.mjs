#!/usr/bin/env node
// Weekly battery notice (owner backlog F8): Sunday 10:00, one push listing what needs attention, once a week.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import jsonata from "jsonata";

const here = path.dirname(fileURLToPath(import.meta.url));
const flowPath = process.env.BATTERY_WEEKLY_FLOWS ?? path.resolve(here, "..", "flows.json");
const flows = JSON.parse(fs.readFileSync(flowPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const TAB = "battery_weekly_tab";
const get = (id) => { const node = byId.get(id); assert.ok(node, `nó ausente: ${id}`); return node; };

assert.equal(get(TAB).label, "aviso_semanal_baterias");
assert.equal(get("battery_weekly_schedule").crontab, "0 10 * * 0", "domingo às 10h");
assert.deepEqual(get("battery_weekly_schedule").wires, [["battery_weekly_schedule_out"]]);
assert.deepEqual(get("battery_weekly_read").wires, [["battery_weekly_evaluate"]]);
assert.deepEqual(get("battery_weekly_test_in").wires, [["battery_weekly_evaluate"]]);
assert.deepEqual(get("battery_weekly_evaluate").wires, [["battery_weekly_notice_catalog"]]);
assert.deepEqual(get("battery_weekly_notice_catalog").wires, [["battery_weekly_hub_call"]]);
assert.deepEqual(get("battery_weekly_hub_call").links, ["notification_hub_mobile_in"]);
assert.deepEqual(get("battery_weekly_mode").wires, [["battery_weekly_dry_run_terminal"], ["battery_weekly_result"]]);
for (const node of flows.filter((entry) => entry.z === TAB && entry.type !== "group")) {
  assert.ok(node.g, `nó fora de grupo: ${node.id}`);
  assert.notEqual(node.type, "api-call-service", "a aba só notifica pelo hub");
}

// The source reads the same five devices as the Baterias view of the Sistema dashboard.
const dashboard = fs.readFileSync(path.resolve(here, "..", "..", "homeassistant", "dashboards", "sistema.yaml"), "utf8");
const baterias = dashboard.split("    path: batteries\n")[1].split("\n  - title: ")[0];
const card = baterias.split("type: custom:batteries-card\n")[1].split("            elsewhere:\n")[0];
const viewEntities = [...card.matchAll(/^ {14}- entity: (\S+)$/gm)].map((match) => match[1]);
assert.equal(viewEntities.length, 5);
const readEntities = [...get("battery_weekly_read").outputProperties[0].value.matchAll(/\$entities\("([^"]+)"\)/g)].map((match) => match[1]);
assert.deepEqual(readEntities, viewEntities, "a leitura acompanha a aba Baterias");

const plain = (value) => value === undefined || value === null ? value : JSON.parse(JSON.stringify(value));
const makeFlow = () => {
  const stores = { memory: new Map(), persistent: new Map() };
  return {
    stores,
    get: (key, store = "memory") => stores[store].get(key),
    set: (key, value, store = "memory") => { if (value === undefined) stores[store].delete(key); else stores[store].set(key, value); },
  };
};
const run = async (msg, flow, now = "2026-12-13T13:00:00Z") => {
  const status = [];
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return new RealDate(now).getTime(); }
  }
  const result = vm.runInNewContext(`(function(){${get("battery_weekly_evaluate").func}\n})()`, {
    msg, flow, Math, Number, String, Date: FixedDate, node: { status: (value) => status.push(value), warn: () => {} },
  });
  if (result) {
    for (const rule of get("battery_weekly_notice_catalog").rules) {
      if (rule.t === "delete") delete result[rule.p];
      else result[rule.p] = await jsonata(rule.to).evaluate(result);
    }
  }
  return { result: plain(result), status: plain(status) };
};
const entity = (state, lastChanged = "2026-12-03T15:00:00Z") => ({ state, last_changed: lastChanged });
const readings = (overrides = {}) => ({
  gate_button: entity("100"), ir_controller: entity("80"), vacuum: entity("100"), car_12v: entity("61"), car_key: entity("off"),
  ...overrides,
});

// Everything fine: silent, no push.
const flow = makeFlow();
const ok = await run({ battery_readings: readings() }, flow);
assert.equal(ok.result, null);
assert.match(ok.status.at(-1).text, /baterias em dia \(2026-W50\)/);
assert.equal(flow.stores.persistent.size, 0, "semana sem aviso não consome o aviso da semana");

// Low and silent home devices are listed with their level or since when they stopped answering.
const { result: attention } = await run({ battery_readings: readings({ gate_button: entity("18"), ir_controller: entity("unavailable"), vacuum: entity("24.6") }) }, flow);
assert.equal(attention.payload, "Precisam de atenção: Botão do portão: 18%; Controlador IR: sem leitura desde 03/12; Aspirador: 24%. Detalhes na aba Baterias do painel Sistema.");
assert.deepEqual(attention.notification, {
  source: "aviso_semanal_baterias", recipients: ["resident_primary"], profile: "simple", title: "Baterias da semana", test_mode: false,
  severity: "warning",
  translations: { en: {
    title: "Batteries: weekly check",
    message: "Needs attention: Gate button: 18%; IR controller: no reading since 03/12; Vacuum: 24%. Where to look: the Baterias tab on the Sistema dashboard.",
  } },
});
assert.deepEqual(attention._battery_weekly, { test_mode: false, week: "2026-W50", issues: 3 });
assert.equal(flow.stores.persistent.get("battery_weekly_last_week"), "2026-W50");

// One push per ISO week, even if the schedule fires again (restart, manual run).
assert.equal((await run({ battery_readings: readings({ gate_button: entity("10") }) }, flow)).result, null);
assert.ok((await run({ battery_readings: readings({ gate_button: entity("10") }) }, flow, "2026-12-20T13:00:00Z")).result, "semana seguinte avisa de novo");

// The car only counts with a real reading: its cloud goes unavailable while it sleeps.
const carFlow = makeFlow();
assert.equal((await run({ battery_readings: readings({ car_12v: entity("unavailable"), car_key: entity("unknown") }) }, carFlow)).result, null);
const { result: car } = await run({ battery_readings: readings({ car_12v: entity("20"), car_key: entity("on") }) }, carFlow);
assert.equal(car.payload, "Precisam de atenção: Bateria 12 V do carro: 20%; Chave presencial do carro: bateria fraca. Detalhes na aba Baterias do painel Sistema.");
assert.match(car.notification.translations.en.message, /Car 12 V battery: 20%; Car key fob: low battery/);
// A device missing from the readings is a missing reading, never a full battery.
const { result: missing } = await run({ battery_readings: { car_12v: entity("61"), car_key: entity("off") } }, makeFlow());
assert.match(missing.payload, /^Precisam de atenção: Botão do portão: sem leitura; Controlador IR: sem leitura; Aspirador: sem leitura\./);

// TESTE: same evaluation, own week in memory, TESTE in the title and text, and the hub dry-runs it.
const testFlow = makeFlow();
const { result: test } = await run({ test_mode: true, battery_readings: readings({ gate_button: entity("18") }) }, testFlow);
assert.equal(test.notification.test_mode, true);
assert.equal(test.notification.title, "TESTE — Baterias da semana");
assert.match(test.payload, /^\[TESTE\] Precisam de atenção: Botão do portão: 18%/);
assert.match(test.notification.translations.en.title, /^TESTE — /);
assert.match(test.notification.translations.en.message, /^\[TESTE\] Needs attention: Gate button: 18%/);
assert.equal(testFlow.stores.persistent.size, 0, "teste não grava a semana de produção");
assert.equal(testFlow.stores.memory.get("battery_weekly_last_week__test"), "2026-W50");
assert.equal((await run({ test_mode: true, battery_readings: readings({ gate_button: entity("18") }) }, testFlow)).result, null);
assert.equal((await run({ test_mode: true, battery_weekly_reset: true }, testFlow)).result, null);
assert.ok((await run({ test_mode: true, battery_readings: readings({ gate_button: entity("18") }) }, testFlow)).result, "reset libera novo teste");

// The manual tests reach the evaluation through the test link and end in the dry-run terminal.
for (const id of ["battery_weekly_test_reset", "battery_weekly_test_ok", "battery_weekly_test_attention", "battery_weekly_test_car"]) {
  const inject = get(id);
  assert.deepEqual(inject.wires, [["battery_weekly_test_out"]]);
  assert.ok(inject.props.some((prop) => prop.p === "test_mode" && prop.v === "true" && prop.vt === "bool"), `${id} em test_mode`);
}
assert.deepEqual(get("battery_weekly_test_out").links, ["battery_weekly_test_in"]);
const terminal = { _battery_weekly: { week: "2026-W50", issues: 1 }, notification_delivery: { status: "simulated" } };
vm.runInNewContext(`(function(){${get("battery_weekly_dry_run_terminal").func}\n})()`, { msg: terminal, node: { status: () => {} } });
assert.deepEqual(plain(terminal.battery_weekly_dry_run), { simulated: true, dispatched: false, week: "2026-W50", issues: 1, hub_status: "simulated" });

console.log("Aviso semanal de baterias: ok");
