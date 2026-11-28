#!/usr/bin/env node
// Regression for the Zigbee coverage sensor built from the hourly native map.
import assert from "node:assert/strict";
import fs from "node:fs";

const flows = JSON.parse(fs.readFileSync(process.argv[2] ?? new URL("../flows.json", import.meta.url), "utf8"));
const byId = new Map(flows.map((n) => [n.id, n]));
const node = byId.get("zigbee_path_coverage"), publish = byId.get("zigbee_path_coverage_publish");
assert.ok(node && publish, "nós de cobertura ausentes");
for (const n of [node, publish]) assert.ok(n.func.length < 2000, n.id + " precisa ficar pequeno");
assert.deepEqual(byId.get("zigbee_path_map_store").wires[0].sort(), ["zigbee_path_coverage", "zigbee_path_map_out"]);
assert.deepEqual(node.wires, [["zigbee_path_coverage_publish"]]);
assert.deepEqual(publish.wires, [["zigbee_path_coverage_dry"], ["zigbee_path_coverage_out"]]);
assert.deepEqual(byId.get("zigbee_path_coverage_out").links, ["zigbee_discovery_in"]);
assert.ok(byId.get("zigbee_discovery_in").links.includes("zigbee_path_coverage_out"));
assert.ok(byId.get("zigbee_dry_in").links.includes("zigbee_path_coverage_dry"));
assert.equal(byId.get("zigbee_mqtt_publish").retain, "true", "coverage must be retained for HA restarts");

const statuses = [];
const status = { status: (s) => statuses.push(s) };
const run = (msg) => {
  const computed = new Function("msg", "node", node.func)(structuredClone(msg), status);
  return computed === null ? null : new Function("msg", "node", publish.func)(computed, status);
};
const co = "0x00124b0000000001", relay = "0xa4c1380000000002", porch = "0xa4c1380000000003", dark = "0xa4c1380000000004";
const map = {
  nodes: [
    { ieeeAddr: co, type: "Coordinator" },
    { ieeeAddr: relay, type: "Router", friendlyName: "rele_portao" },
    { ieeeAddr: porch, type: "Router", friendlyName: "lampada_varanda" },
    { ieeeAddr: dark, type: "EndDevice", friendlyName: "abajur sala" },
  ],
  links: [
    { source: { ieeeAddr: relay }, target: { ieeeAddr: co }, lqi: 96 },
    { source: { ieeeAddr: co }, target: { ieeeAddr: relay }, lqi: 63 },
    { source: { ieeeAddr: porch }, target: { ieeeAddr: co }, lqi: 1 },
    { source: { ieeeAddr: porch }, target: { ieeeAddr: relay }, lqi: 0 },
    { source: { ieeeAddr: relay }, target: { ieeeAddr: porch }, lqi: 39 },
  ],
};
const base = { zigbee_path_map: map, zigbee_path_nodes: map.nodes, zigbee_path_coordinator: co, monitor_now: Date.UTC(2026, 10, 28, 23) };

const [dry, prod] = run(base);
assert.equal(dry, null);
assert.deepEqual(prod.slice(0, 3).map((m) => m.topic), [
  "homeassistant/sensor/zigbee_coverage/config",
  "nodered/infrastructure/zigbee/coverage/state",
  "nodered/infrastructure/zigbee/coverage/attributes",
]);
// One retained sensor per device, so HA keeps history and Eva can read each.
assert.equal(prod.length, 3 + 2 * 3);
const porchConfig = JSON.parse(prod.find((m) => m.topic === "homeassistant/sensor/zigbee_coverage_lampada_varanda/config").payload);
assert.equal(porchConfig.default_entity_id, "sensor.zigbee_coverage_lampada_varanda");
assert.equal(porchConfig.value_template, "{{ value_json.lqi }}");
assert.deepEqual(JSON.parse(prod.find((m) => m.topic === porchConfig.state_topic).payload), { lqi: 39 });
assert.deepEqual(JSON.parse(prod.find((m) => m.topic === "nodered/infrastructure/zigbee/coverage/device/abajur_sala").payload), { lqi: null },
  "a device without link becomes unknown in HA, not zero");
const config = JSON.parse(prod[0].payload);
assert.equal(config.default_entity_id, "sensor.zigbee_coverage");
assert.equal(config.availability_topic, "nodered/status");
assert.equal(prod[1].payload, "39", "state is the weakest device's best link");
const attrs = JSON.parse(prod[2].payload);
assert.equal(attrs.rele_portao, 96, "best link in either direction");
assert.equal(attrs.lampada_varanda, 39, "a weak direct link does not hide a better neighbor");
assert.equal(attrs.abajur_sala, null, "names are sanitized; no link is null");
assert.equal(attrs.weakest_device, "lampada_varanda");
assert.equal(attrs.devices_without_link, "abajur_sala");
assert.equal(attrs.devices_with_link, 2);
assert.equal(attrs.scanned_at, "2026-11-28T23:00:00.000Z");
for (const value of Object.values(attrs)) assert.ok(value === null || ["string", "number"].includes(typeof value), "Eva's broker reads scalars only");
assert.equal(statuses.length, 1);

// TESTE never reaches MQTT and leaves no node status behind.
const [testDry, testProd] = run({ ...base, _zigbee_test: true });
assert.equal(testProd, null);
assert.equal(testDry.length, 9);
assert.ok(testDry.every((m) => m._zigbee_test === true));
assert.equal(statuses.length, 1, "TESTE does not touch the production status");

// Unusable maps publish nothing (the last retained value stays).
assert.equal(run({ ...base, zigbee_path_map: { links: [] } }), null);
assert.equal(statuses.at(-1).fill, "grey", "unusable map is visible in production");
assert.equal(run({ ...base, zigbee_path_map: { ...map, links: map.links.map((l) => ({ ...l, lqi: 0 })) } }), null);
assert.equal(run({ zigbee_path_map: null }), null);

console.log("Zigbee coverage sensor: best link per device, weakest state, scalar attributes and TESTE isolation passed.");
