#!/usr/bin/env node
// Regression for the read-only Omada EAP650 firmware check (docs/OMADA_AP_FIRMWARE.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flows = JSON.parse(fs.readFileSync(path.resolve(process.argv[2] ?? path.join(here, "..", "flows.json")), "utf8"));
const byId = new Map(flows.map((n) => [n.id, n]));
const P = "daily_update_omada_ap_";
const own = flows.filter((n) => n.id.startsWith(P));
const at = (id) => byId.get(P + id);

const memory = new Map();
const flow = {
  get: (k, s) => structuredClone(memory.get(`${s}:${k}`)),
  set: (k, v, s) => memory.set(`${s}:${k}`, structuredClone(v)),
};
const run = (id, msg) => new Function("msg", "flow", "node", at(id).func)(msg, flow, { status() {} });
const page = (...titles) => `<title>EAP650 | Omada Network Support</title><script id="__NUXT_DATA__">${JSON.stringify(titles)}</script>`;
const NOW = Date.parse("2026-12-26T09:40:00Z");
const good = {
  v1: page("EAP650(US)_V1_1.3.11 Build 20260703", "EAP650(US)_V1_1.3.13 Build 20260828"),
  v2: page("EAP650(US)_V2_1.5.0 Build 20260629", "EAP650(US)_V2_1.5.6 Build 20260629"),
  v3: page("EAP650(US)_V3.8_1.5.6 Build 20260629"),
};
// Prepare → parse → join → build, with the reply of each page supplied by the case.
function consult(now, reply, test = false) {
  const [requests] = run("prepare", { monitor_now: now, _msgid: "x", _daily_update_test: test });
  const parsed = requests.map((r) => run("parse", { ...r, responseUrl: r.url, ...reply(r.omada_generation) }).payload);
  const [messages] = run("build", { ...requests[2], payload: parsed });
  const find = (suffix) => messages.find((m) => m.topic.endsWith(suffix)).payload;
  return { messages, requests, state: find("/state"), attributes: JSON.parse(find("/attributes")), config: JSON.parse(find("/config")) };
}
const ok = (pages) => (g) => ({ statusCode: 200, payload: pages[g] });

// Three generations, each with the newest stable release of its own line.
const first = consult(NOW, ok(good));
assert.deepEqual(first.requests.map((r) => r.url), ["v1", "v2", "v3"].map((g) => `https://support.omadanetworks.com/us/product/eap650/${g}/`));
assert.equal(first.attributes.disponivel_v1, "1.3.13 Build 20260828");
assert.equal(first.attributes.disponivel_v2, "1.5.6 Build 20260629");
assert.equal(first.attributes.disponivel_v3, "1.5.6 Build 20260629");
assert.equal(first.attributes.consultado_em, "2026-12-26T09:40:00.000Z");
assert.equal(first.attributes.consulta, "completa");
assert.equal(first.config.default_entity_id, "sensor.ap_eap650_firmware");
// Without an installed reading the state never claims anything else.
assert.equal(first.state, "sem leitura");
assert.equal(first.attributes.versao_instalada, null);
assert.doesNotMatch(JSON.stringify(first.messages), /em dia|atualizad[oa]"/i);

// A failure keeps the last value with its own date, up to 72 h, then shows no reading.
const down = () => ({ statusCode: "ETIMEDOUT", payload: "timeout" });
const later = consult(NOW + 24 * 3600000, down);
assert.equal(later.attributes.disponivel_v3, "1.5.6 Build 20260629");
assert.equal(later.attributes.consultado_em, "2026-12-26T09:40:00.000Z");
assert.equal(later.attributes.consulta, "falhou");
// The date shown is the oldest one on display.
const partial = consult(NOW + 46 * 3600000, (g) => (g === "v1" ? down() : { statusCode: 200, payload: good[g] }));
assert.equal(partial.attributes.consulta, "parcial");
assert.equal(partial.attributes.consultado_em, "2026-12-26T09:40:00.000Z");
assert.equal(partial.attributes.disponivel_v1, "1.3.13 Build 20260828");
assert.equal(consult(NOW + 48 * 3600000, down).attributes.disponivel_v1, null, "no daily attempt can leave a value beyond 72 h");
assert.equal(first.config.expire_after, 90000, "without new publications the sensor expires");
const expired = consult(NOW + 73 * 3600000, (g) => (g === "v1" ? down() : { statusCode: 200, payload: good[g] }));
assert.equal(expired.attributes.disponivel_v1, null);
assert.equal(expired.attributes.disponivel_v3, "1.5.6 Build 20260629");

// Beta, other models, other regions, other generations and changed pages are no reading.
memory.clear();
const odd = consult(NOW, ok({
  v1: page("EAP650(US)_V1_9.9.9 Build 20261201 Beta", "EAP650-Wall(US)_V1_9.9.9 Build 20261201", "EAP650(EU)_V1_9.9.9 Build 20261201"),
  v2: page("EAP650(US)_V3_1.5.6 Build 20260629"),
  v3: "<html>nova página</html>",
}));
assert.deepEqual([odd.attributes.disponivel_v1, odd.attributes.disponivel_v2, odd.attributes.disponivel_v3], [null, null, null]);
assert.equal(odd.attributes.consultado_em, null);

// Another final address or another product is no reading, even with a matching title.
memory.clear();
const moved = consult(NOW, (g) => ({ statusCode: 200, payload: good[g], ...(g === "v1" ? { responseUrl: "https://support.omadanetworks.com/us/" } : g === "v2" ? { payload: good.v2.replace("EAP650 |", "EAP653 |") } : {}) }));
assert.deepEqual([moved.attributes.disponivel_v1, moved.attributes.disponivel_v2, moved.attributes.disponivel_v3], [null, null, "1.5.6 Build 20260629"]);

// The TESTE injects cross the same functions, keep their own state and stop at the dry-run.
memory.clear();
const props = Object.fromEntries(at("test_nominal").props.map((p) => [p.p, p.vt === "json" ? JSON.parse(p.v) : true]));
const [testRequests] = run("prepare", { monitor_now: NOW, ...props });
const testBuilt = run("build", { ...testRequests[0], payload: testRequests.map((r) => run("parse", r).payload) })[0];
assert.ok(testBuilt.every((m) => m._daily_update_test === true));
assert.equal(JSON.parse(testBuilt[1].payload).disponivel_v1, "1.3.13 Build 20260828");
assert.deepEqual([...memory.keys()], ["memoryOnly:omada_ap_official_v1__test"]);
assert.deepEqual(at("source").wires, [[P + "parse"], [P + "fetch"]]);
assert.deepEqual(at("gate").wires, [[P + "dry_out"], [P + "publish"]]);
assert.deepEqual(at("dry_out").links, ["daily_update_dry_run_in"]);
assert.ok(byId.get("daily_update_dry_run_in").links.includes(P + "dry_out"));

// Read-only by construction: one GET, one MQTT state, nothing that installs or calls a service.
assert.equal(at("daily").crontab, "40 06 * * *");
assert.equal(first.requests.every((r) => r.method === "GET"), true);
const allowed = new Set(["group", "comment", "inject", "link in", "link out", "function", "switch", "join", "http request", "mqtt out"]);
for (const n of own) assert.ok(allowed.has(n.type), `${n.id}: ${n.type}`);
assert.equal(own.filter((n) => n.type === "http request").length, 1);
assert.ok(first.messages.every((m) => m.topic.startsWith("smart_home/updates/omada_ap/") || m.topic === "homeassistant/sensor/ap_eap650_firmware/config"));

// The dashboard only reads the published attributes.
const panel = fs.readFileSync(path.join(here, "..", "..", "homeassistant", "dashboards", "sistema.yaml"), "utf8");
const card = panel.slice(panel.indexOf("heading: APs Omada EAP650"), panel.indexOf("heading: Detalhes das leituras"));
for (const key of ["versao_instalada", "disponivel_v1", "disponivel_v2", "disponivel_v3", "consultado_em"]) {
  assert.ok(card.includes(`'${key}'`) && key in first.attributes, key);
}
assert.doesNotMatch(card, /tap_action|button|update\./);
console.log("Omada AP firmware flow: ok");
