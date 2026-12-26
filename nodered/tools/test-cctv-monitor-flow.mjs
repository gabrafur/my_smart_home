#!/usr/bin/env node
// Replays monitoramento_cftv through the real graph, up to the global
// observer's dry-run terminal, without Home Assistant, MQTT or pushes.
// Covers offline, duplicate, unknown, restart, recovery, the local-network
// prerequisite, probe liveness, channel gating and timing, grow/shrink/retire
// of the channel incident and the production lifecycle.
import assert from "node:assert/strict";
import fs from "node:fs";
import { installCctvMonitor, POLICY_DEFAULTS, PROBE_ENTITIES, CONTACT_ENTITIES, PROBE_PATTERN } from "./install-cctv-monitor-flow.mjs";
import { notificationFormatBoth } from "./notification-format.mjs";

const flows = JSON.parse(fs.readFileSync(new URL("../flows.json", import.meta.url), "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const TAB = "cctv_monitor_tab";
const P = "cctv_monitor_";
const node = (key) => {
  const found = byId.get(key.startsWith("global_") ? key : P + key);
  assert.ok(found, "missing node " + key);
  return found;
};

// --- Structure -------------------------------------------------------------
assert.deepEqual(installCctvMonitor(flows), flows, "generator is idempotent and keeps observer coverage");
const source = (name) => fs.readFileSync(new URL(`./functions/cctv-monitor-${name}.js`, import.meta.url), "utf8").trimEnd();
for (const [key, file] of [["policy_store", "policy"], ["observe", "observe"], ["facts", "facts"],
  ["probe_lifecycle", "probe-lifecycle"], ["nvr_lifecycle", "nvr-lifecycle"],
  ["channels_lifecycle", "channels-lifecycle"], ["alert_copy", "alert-copy"], ["test_input", "test-input"]]) {
  assert.equal(node(key).func, source(file), "function source in sync: " + key);
}
const probe = node("probe");
assert.equal(probe.type, "server-state-changed");
assert.deepEqual(probe.entities, { entity: [], substring: [], regex: [PROBE_PATTERN] });
assert.deepEqual(node("probe_status").scope, [P + "probe"], "connection status only from the probe events");
assert.deepEqual(node("tick").wires, [[P + "read"]], "every tick re-reads the HA cache");
assert.equal(node("tick").repeat, "30");
const read = node("read");
assert.equal(read.type, "ha-get-entities");
assert.equal(read.rules[0].logic, "includes");
assert.deepEqual(read.rules[0].value.split(", "), [...PROBE_ENTITIES, ...CONTACT_ENTITIES]);
assert.equal(read.outputEmptyResults, true, "a missing probe still evaluates (unknown)");
assert.equal(node("uplink").type, "mqtt in");
assert.equal(node("uplink").topic, "nodered/infrastructure/internet/state");
assert.deepEqual(JSON.parse(node("policy_apply").props[0].v), POLICY_DEFAULTS);
assert.deepEqual(node("alert_out").links, ["global_observer_alert_to_dispatch_in"]);
assert.deepEqual(node("access_notify").links, ["global_observer_alert_to_dispatch_in"]);
assert.ok(byId.get("global_observer_alert_to_dispatch_in").links.includes(P + "access_notify"));
assert.ok(byId.get("global_observer_alert_to_dispatch_in").links.includes(P + "alert_out"));
assert.ok(byId.has(`global_observer_coverage__${TAB}__catch`) && byId.has(`global_observer_coverage__${TAB}__status`));
const tabNodes = flows.filter((n) => n.z === TAB);
const allowed = new Set(["group", "comment", "inject", "function", "switch", "link in", "link out",
  "server-state-changed", "status", "ha-get-entities", "mqtt in", "catch", "change"]);
assert.deepEqual(tabNodes.filter(n => n.type === "mqtt out").map(n => [n.id,n.topic,n.retain]), [[P+"access_publish","nodered/security/summary","false"]]);
for (const n of tabNodes) assert.ok(n.id === P+"access_publish" || allowed.has(n.type), "no effect node in the tab: " + n.id + "/" + n.type);
assert.ok(!tabNodes.some((n) => /^notification_hub_wire_/.test(n.id)), "no generated shortcut wires");
assert.doesNotMatch(JSON.stringify(tabNodes), /rtsp:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|password|senha/i, "no address, URL or credential");
for (const n of tabNodes.filter((n) => n.type === "function")) {
  assert.ok(n.func.length <= (n.id === P + "alert_copy" ? 7000 : 3000), "small function " + n.id);
  assert.doesNotMatch(n.func, /\brequire\(|structuredClone|global\.get\(|node\.error\(|msg\.error/, "sandbox-only and no fake node error in " + n.id);
  for (const m of n.func.matchAll(/text:\s*[`"]([^`"]*)/g)) {
    assert.doesNotMatch(m[1].toLowerCase(), /^(?:offline|unavailable|indispon|disconnected|sem conexão)|error|failed|falhou|timeout/, "status text " + n.id);
  }
  assert.doesNotMatch(n.func, /fill:\s*"red"/, "no red status in " + n.id);
}
const manual = JSON.parse(fs.readFileSync(new URL("./manual-test-policy.json", import.meta.url), "utf8")).tabs[TAB];
assert.equal(manual.strategy, "manual_full_dry_run");
assert.deepEqual(manual.dry_run_terminal_ids, ["cctv_monitor_access_dry", "global_observer_dry_run_terminal"]);
assert.equal(manual.automated_test, "test-cctv-monitor-flow.mjs");
for (const n of tabNodes.filter((n) => n.type === "inject" && n.id.startsWith(P + "test_"))) {
  assert.ok(manual.evidence_node_ids.includes(n.id), "manual evidence lists " + n.id);
}

// --- Graph replay harness --------------------------------------------------
let clock = Date.parse("2026-12-21T12:00:00Z");
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const contexts = new Map();
let persistentWrites = 0;
const context = (z) => {
  if (!contexts.has(z)) {
    const maps = { default: new Map(), persistent: new Map(), memoryOnly: new Map() };
    contexts.set(z, { maps, get: (k, s = "default") => clone(maps[s].get(k)),
      set: (k, v, s = "default") => { if (z === TAB && s === "persistent") persistentWrites += 1; maps[s].set(k, clone(v)); } });
  }
  return contexts.get(z);
};
const getPath = (obj, path) => path.split(".").reduce((v, k) => v?.[k], obj);
const setPath = (obj, path, value) => {
  const parts = path.split(".");
  let cursor = obj;
  for (const key of parts.slice(0, -1)) cursor = cursor[key] ??= {};
  cursor[parts[parts.length - 1]] = value;
};
let haCache = [];
let dry = [];
let delivered = [];
const run = (start, msg) => {
  const queue = [[start, msg]];
  let visits = 0;
  while (queue.length) {
    assert.ok(++visits < 5000, "bounded replay");
    const [id, input] = queue.shift();
    const n = byId.get(id);
    assert.ok(n, "node exists " + id);
    const send = (targets, value) => { for (const t of targets ?? []) queue.push([t, clone(value)]); };
    if (n.type === "function") {
      if (id === "global_observer_dry_run_terminal") dry.push(clone(input));
      const result = new Function("msg", "flow", "node", "global", "timingClock", "Date", n.func)(
        input, context(n.z), { status() {}, log() {}, warn() {}, error(e) { throw new Error(`${id}: ${e}`); }, done() {} },
        { get() {} }, { performance: { timeOrigin: 1, now: () => 0 } }, Clock);
      if (!result) continue;
      const outputs = Array.isArray(result) ? result : [result];
      outputs.forEach((value, i) => {
        if (id === "global_observer_dispatch_guard" && i < 2 && value) { delivered.push({ channel: i, msg: clone(value) }); return; }
        if (id === "global_observer_dispatch_guard" && i === 3 && value) throw new Error("owner alert routed to Eva");
        for (const message of Array.isArray(value) ? value : [value]) if (message) send(n.wires?.[i], message);
      });
    } else if (n.type === "ha-get-entities") {
      const wanted = new Set(n.rules[0].value.split(", "));
      setPath(input, n.outputLocation, clone(haCache.filter((e) => wanted.has(e.entity_id))));
      send(n.wires[0], input);
    } else if (n.type === "change") {
      for (const rule of n.rules) {
        assert.equal(rule.pt, "msg");
        setPath(input, rule.p, rule.tot === "json" ? JSON.parse(rule.to) : rule.tot === "bool" ? rule.to === "true" : rule.tot === "num" ? Number(rule.to) : rule.to);
      }
      send(n.wires[0], input);
    } else if (n.type === "switch") {
      const value = getPath(input, n.property);
      let matched = false;
      n.rules.forEach((rule, i) => {
        if (matched && n.checkall === "false") return;
        const hit = (rule.t === "else" && !matched) || (rule.t === "true" && value === true) ||
          (rule.t === "false" && value === false) || (rule.t === "eq" && value === rule.v);
        if (hit) { matched = true; send(n.wires[i], input); }
      });
    } else if (n.type === "link out") send(n.links, input);
    else if (n.type === "link in") send(n.wires[0], input);
    else if (n.type === "file" && id === "global_observer_diagnostic_file") continue;
    else if (id === P+"access_publish") {
      assert.equal(input.test_mode,false);
      assert.ok(JSON.parse(input.payload).recorder);
    }
    else throw new Error(`side effect reached ${id}/${n.type}`);
  }
};
const injectMsg = (key) => Object.fromEntries(node(key).props.map(({ p, v, vt }) =>
  [p, vt === "num" ? Number(v) : vt === "bool" ? v === "true" : vt === "json" ? JSON.parse(v) : v]));
const fire = (key) => {
  dry = []; delivered = [];
  for (const target of node(key).wires[0]) run(target, injectMsg(key));
  return dry;
};
const cctv = context(TAB);
const receipt = () => context("global_flow_observer_tab").get("global_flow_observer_last_dry_run_v1");

// --- Policy ----------------------------------------------------------------
fire("policy_apply");
assert.equal(cctv.get("cctv_monitor_policy_v1", "persistent").nvr_offline_confirm_s, 180);
run(P + "policy_store", { payload: { ...POLICY_DEFAULTS, nvr_offline_confirm_s: 5 } });
run(P + "policy_store", { payload: { ...POLICY_DEFAULTS, channels: { "1": "x" } } });
run(P + "policy_store", { payload: { ...POLICY_DEFAULTS, uplink_fresh_s: 5 } });
assert.deepEqual(cctv.get("cctv_monitor_policy_v1", "persistent"), { version: 1, ...POLICY_DEFAULTS }, "rejected policy keeps the last valid one");

// --- Manual TESTE sequence, as on the canvas ---------------------------------
const one = (out, key, operation) => {
  assert.equal(out.length, 1, `exactly one dry-run for ${key}: ${JSON.stringify(out.map((m) => m.payload.incident_key))}`);
  const msg = out[0];
  assert.equal(msg.payload.incident_key, key);
  assert.equal(msg.payload.persistent_notification_operation, operation);
  assert.equal(msg.payload.test_mode, true);
  assert.equal(msg.observer_alert.audience, "owner");
  assert.ok(msg.alert.translations.en.title && msg.alert.translations.en.message, "English copy");
  assert.match(msg.alert.title, /^TESTE — CFTV: /);
  assert.match(msg.alert.translations.en.title, /^TESTE — CCTV: /);
  assert.equal(receipt()?.simulated, true);
  assert.equal(receipt()?.dispatched, false);
  return msg;
};
const t = (seconds) => new Date(clock + seconds * 1000).toISOString().replace(".000Z", "Z");
assert.deepEqual(fire("test_reset"), []);
assert.deepEqual(fire("test_all_online"), []);
assert.deepEqual(fire("test_nvr_offline"), [], "a fresh drop waits for confirmation");
let alert = one(fire("test_nvr_confirm"), "cctv_nvr_offline", "create");
assert.equal(alert.alert.severity, "critical");
assert.equal(alert.payload.mobile_notification, true);
assert.equal(alert.payload.first_detected_at, t(300));
assert.ok(alert.alert.message.includes(`desde ${t(300)}. `) && alert.alert.message.includes("O que fazer:"));
assert.match(alert.alert.translations.en.message, /What to do:/);
assert.deepEqual(fire("test_nvr_duplicate"), [], "one alert per incident");
assert.deepEqual(fire("test_restart"), [], "restart: no reading, no duplicate, no false recovery");
assert.ok(cctv.get("cctv_monitor_test_incidents_v1", "memoryOnly").nvr, "incident survives the restart");
assert.deepEqual(fire("test_probe_unknown"), [], "unknown never confirms either side");
assert.deepEqual(fire("test_nvr_online"), [], "recovery waits for its window");
alert = one(fire("test_nvr_recovery"), "cctv_nvr_offline", "dismiss");
assert.equal(alert.alert.severity, "resolved");
assert.equal(alert.payload.mobile_notification, true, "recovery notice reaches the phone");
assert.match(alert.alert.message, /Ficou 15 minutos sem resposta/);
assert.deepEqual(fire("test_channel_offline"), []);
alert = one(fire("test_channel_confirm"), "cctv_channels_offline", "create");
assert.equal(alert.alert.severity, "warning");
assert.match(alert.alert.message, /câmera 03 \(Rua Visão Direita\).*da câmera\./);
assert.match(alert.alert.translations.en.message, /camera 03 \(Rua Visão Direita\)/);
assert.deepEqual(fire("test_channel_online"), []);
alert = one(fire("test_channel_recovery"), "cctv_channels_offline", "dismiss");
assert.equal(alert.alert.severity, "resolved");
assert.deepEqual(fire("test_ha_lost"), [], "Home Assistant disconnected: everything unknown");
alert = one(fire("test_probe_missing"), "cctv_probe_missing", "create");
assert.equal(alert.alert.severity, "warning");
assert.equal(alert.payload.mobile_notification, true);
assert.match(alert.alert.message, /binary_sensor\.cftv_nvr_online.*O que fazer:/);
alert = one(fire("test_probe_back"), "cctv_probe_missing", "dismiss");
assert.equal(alert.payload.mobile_notification, false, "probe recovery clears the notice without a push");

// --- Automated-only TESTE cases through the same graph ----------------------
const t0 = Date.parse("2026-12-21T15:00:00Z");
const at = (seconds) => new Date(t0 + seconds * 1000).toISOString().replace(".000Z", "Z");
const step = (event, seconds, target, state) => {
  dry = []; delivered = [];
  run(P + "test_input", { test_mode: true, cctv_test_event: event, cctv_now: t0 + seconds * 1000,
    ...(target ? { cctv_test_target: target } : {}), ...(state ? { cctv_test_state: state } : {}) });
  return dry;
};
step("reset", 0);
step("state", 0, "all", "on");
// NVR and a channel drop together: only the NVR alerts; channels wait.
step("state", 10, "nvr", "off");
step("state", 10, "05", "off");
one(step("evaluate", 400), "cctv_nvr_offline", "create");
assert.deepEqual(step("evaluate", 900), [], "channels are not judged while the NVR is down");
assert.equal(cctv.get("cctv_monitor_test_incidents_v1", "memoryOnly").channels, null);
step("state", 1000, "nvr", "on");
one(step("evaluate", 1121), "cctv_nvr_offline", "dismiss");
// Channel 05 stayed off through the outage: its time counts from the NVR's
// return (second 1000), so a camera still booting does not alert at once.
step("state", 1200, "06", "off");
assert.deepEqual(step("evaluate", 1250), [], "channel time starts at the NVR return");
alert = one(step("evaluate", 1301), "cctv_channels_offline", "create");
assert.equal(alert.alert.title, "TESTE — CFTV: câmera sem resposta");
assert.equal(alert.payload.first_detected_at, at(1000));
// A second channel joins: one more push listing both.
alert = one(step("evaluate", 1501), "cctv_channels_offline", "create");
assert.equal(alert.payload.reason, "changed");
assert.equal(alert.payload.mobile_notification, true);
assert.equal(alert.alert.title, "TESTE — CFTV: 2 câmeras sem resposta");
assert.match(alert.alert.message, /câmera 05 \(Lateral Interna\) e câmera 06 \(Fundos\).*das câmeras\./);
assert.match(alert.alert.translations.en.message, /camera 05 \(Lateral Interna\) and camera 06 \(Fundos\).*these cameras\./);
assert.deepEqual(step("evaluate", 1600), [], "no duplicate while the set is unchanged");
// Partial recovery refreshes the notice without a push.
step("state", 1700, "05", "on");
alert = one(step("evaluate", 1821), "cctv_channels_offline", "create");
assert.equal(alert.payload.reason, "shrunk");
assert.equal(alert.payload.mobile_notification, false);
assert.doesNotMatch(alert.alert.message, /câmera 05/);
// Channel probe unknown keeps it in the incident.
step("state", 1900, "06", "unavailable");
assert.deepEqual(step("evaluate", 2500), []);
step("state", 2600, "06", "on");
alert = one(step("evaluate", 2721), "cctv_channels_offline", "dismiss");
assert.doesNotMatch(alert.alert.message, /Todas/, "other channels can still have no reading");
assert.ok(alert.alert.message.includes(`desde ${at(1000)} foi encerrado`), "recovery cites the real incident start");
// Local network not confirmed: an NVR "off" is unknown; the alert waits.
step("uplink", 3000, null, "offline");
step("state", 3010, "nvr", "off");
assert.deepEqual(step("evaluate", 3400), [], "no outage without the local network confirmed");
assert.deepEqual(step("uplink", 3500, null, "online"), [], "an old off waits the whole confirmation once the network is confirmed");
assert.deepEqual(step("evaluate", 3600), []);
step("uplink", 3610, null, "offline");
step("uplink", 3620, null, "online");
assert.deepEqual(step("evaluate", 3700), [], "a prerequisite that drops restarts the count");
alert = one(step("evaluate", 3800), "cctv_nvr_offline", "create");
assert.deepEqual(step("evaluate", 3810), [], "no duplicate once confirmed");
assert.equal(alert.payload.first_detected_at, at(3010));
step("state", 3820, "nvr", "on");
one(step("evaluate", 3941), "cctv_nvr_offline", "dismiss");
// A channel removed from the policy leaves silently, never as "all back".
step("state", 3950, "07", "off");
one(step("evaluate", 4251), "cctv_channels_offline", "create");
const { "07": _removed, ...withoutGarage } = POLICY_DEFAULTS.channels;
run(P + "policy_store", { payload: { ...POLICY_DEFAULTS, channels: withoutGarage } });
alert = one(step("evaluate", 4260), "cctv_channels_offline", "dismiss");
assert.equal(alert.payload.reason, "retired");
assert.equal(alert.payload.mobile_notification, false);
run(P + "policy_store", { payload: POLICY_DEFAULTS });
step("state", 4300, "07", "on");

// --- Production lifecycle ----------------------------------------------------
const state = (key, value, changedAt) => ({ entity_id: `binary_sensor.cftv_${key}_online`, state: value,
  last_changed: new Date(changedAt).toISOString() });
const uplink = (value = "online", retain = false) =>
  run(P + "observe", { topic: "nodered/infrastructure/internet/state", payload: value, retain });
const tick = (when, live = true) => {
  clock = when;
  if (live) uplink();
  dry = []; delivered = [];
  fire("tick");
  return delivered;
};
const base = Date.parse("2026-12-22T01:00:00Z");
const haUp = () => run(P + "observe", { status: { fill: "green", shape: "dot", text: "home-assistant.status.running" } });
// First evaluation after a start: an old "off" in the cache is not an outage yet.
haCache = [state("nvr", "off", base - 9 * 3600e3)];
assert.deepEqual(tick(base - 8 * 3600e3), [], "Home Assistant still unknown");
assert.deepEqual(tick(base - 8 * 3600e3 + 600e3), [], "an unconfirmed Home Assistant never opens an incident");
haUp();
assert.deepEqual(tick(base - 8 * 3600e3 + 630e3), []);
assert.deepEqual(tick(base - 8 * 3600e3 + 780e3), [], "180 s count from the first confirmed reading");
// A drop and return between two evaluations also starts the count again.
run(P + "observe", { status: { fill: "red", shape: "ring", text: "home-assistant.status.disconnected" } });
haUp();
assert.deepEqual(tick(base - 8 * 3600e3 + 811e3), [], "Home Assistant dropped between ticks");
clock += 150e3;
uplink("offline"); uplink();
assert.deepEqual(tick(clock + 40e3), [], "internet dropped between ticks");
clock += 170e3;
assert.deepEqual(tick(clock, false), []);
clock += 15e3; // the last live sample expired 5 s ago; the next one starts a new count
uplink();
assert.deepEqual(tick(clock + 5e3, false), [], "an expired internet sample restarts the count");
assert.deepEqual(tick(clock + 170e3), []);
assert.equal(tick(clock + 11e3).length, 2);
contexts.get(TAB).maps.persistent.delete("cctv_monitor_incidents_v1");
// No probe yet (owner has not created it): silent until the liveness window.
haCache = [];
assert.deepEqual(tick(base), [], "missing probe is unknown and silent");
assert.deepEqual(tick(base + 3 * 3600e3), []);
let sent = tick(base + 6 * 3600e3);
assert.equal(sent.length, 2, "probe-missing warning: phone and HA notice");
assert.equal(sent[0].msg.payload.incident_key, "cctv_probe_missing");
assert.equal(sent[0].msg.payload.test_mode, false);
assert.equal(dry.length, 0, "production never reaches the dry-run");
assert.deepEqual(tick(base + 7 * 3600e3), [], "probe-missing dedupe");
const later = base + 8 * 3600e3;
haCache = [state("nvr", "on", later - 3600e3), ...Object.keys(POLICY_DEFAULTS.channels).map((id) => state(id, "on", later - 3600e3)),
  { entity_id: "binary_sensor.cftv_99_online", state: "off", last_changed: new Date(later).toISOString() }];
sent = tick(later);
assert.equal(sent.length, 1, "probe back: HA notice dismissed, no push");
assert.equal(sent[0].channel, 1);
assert.equal(sent[0].msg.payload.persistent_notification_operation, "dismiss");
// Idle ticks write nothing to persistent storage.
persistentWrites = 0;
tick(later + 30e3); tick(later + 60e3);
assert.equal(persistentWrites, 0, "persistent lifecycle written only on change");
// Outage, duplicate, HA drop, Node-RED restart, unknown, recovery.
haCache[0] = state("nvr", "off", later + 100e3);
assert.deepEqual(tick(later + 200e3), [], "production waits for the confirmation");
sent = tick(later + 281e3);
assert.equal(sent.length, 2);
assert.equal(sent[0].msg.payload.incident_key, "cctv_nvr_offline");
assert.equal(sent[0].msg.alert.title, "CFTV: gravador sem resposta");
assert.ok(cctv.get("cctv_monitor_incidents_v1", "persistent").nvr, "production lifecycle is persistent");
assert.deepEqual(tick(later + 600e3), [], "production dedupe");
run(P + "observe", { status: { fill: "red", shape: "ring", text: "home-assistant.status.disconnected" } });
haCache[0] = state("nvr", "on", later + 650e3); // stale cache must not count while disconnected
assert.deepEqual(tick(later + 900e3), [], "HA disconnected: no recovery from a stale cache");
run(P + "observe", { status: { fill: "green", shape: "dot", text: "home-assistant.status.running" } });
haCache[0] = state("nvr", "off", later + 100e3);
contexts.get(TAB).maps.memoryOnly.clear();
contexts.get(TAB).maps.default.clear();
haUp();
assert.deepEqual(tick(later + 1000e3, false), [], "restart before the live internet state: unknown, silent");
assert.deepEqual(tick(later + 1030e3), [], "no duplicate after the restart");
uplink("online", true);
haCache[0] = { entity_id: "binary_sensor.cftv_nvr_online", state: "unavailable", last_changed: new Date(later + 1040e3).toISOString() };
assert.deepEqual(tick(later + 1100e3), [], "unknown keeps the incident open");
haCache[0] = state("nvr", "on", later + 1150e3);
assert.deepEqual(tick(later + 1200e3), []);
sent = tick(later + 1271e3);
assert.equal(sent.length, 2);
assert.equal(sent[0].msg.payload.persistent_notification_operation, "dismiss");
assert.equal(sent[0].msg.alert.severity, "resolved");
assert.equal(cctv.get("cctv_monitor_incidents_v1", "persistent").nvr, null);
// Retained internet state alone does not confirm the network.
contexts.get(TAB).maps.memoryOnly.clear();
uplink("online", true);
haCache[0] = state("nvr", "off", later + 1300e3);
assert.deepEqual(tick(later + 1600e3, false), [], "retained internet state is not live proof");

// --- Notification standard ---------------------------------------------------
for (const msg of [alert, sent[0].msg]) {
  const formatted = notificationFormatBoth({ title: msg.alert.title, message: msg.alert.message,
    severity: msg.alert.severity, translations: msg.alert.translations });
  for (const lang of ["pt-BR", "en"]) {
    assert.ok(formatted[lang].title.length <= 60, "short title " + formatted[lang].title);
    assert.doesNotMatch(formatted[lang].message, /\d{4}-\d{2}-\d{2}T/, "hub localizes ISO times");
  }
}
for (const copy of [alert.alert, sent[0].msg.alert]) {
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(copy.title + copy.message), "no manual emoji");
  assert.ok(copy.title.replace(/^TESTE — /, "").length <= 45, "title within the standard");
}
assert.doesNotMatch(sent[0].msg.alert.message, /volta a mostrar/, "a ping does not prove video");
console.log("cctv monitor flow: structure, TESTE sequence, prerequisites, probe liveness, channels and production lifecycle ok");

// Access projection and owner notifications use the real dispatch guard.
const preview = () => cctv.get("access_preview","memoryOnly");
const accessBook = () => cctv.get("access_v1","persistent");
const untouched = accessBook();
assert.deepEqual(fire("sample_0"), []);
assert.deepEqual(fire("sample_1"), []);
assert.equal(preview().data.pedestrian.radio,"online");
assert.equal(preview().data.pedestrian.position,"unknown");
assert.equal(preview().data.pedestrian.quality,"missing");
assert.equal(preview().data.garage.position,"closed");
assert.equal(preview().data.office.position,"closed");
assert.deepEqual(fire("sample_2"), []);
assert.equal(preview().data.pedestrian.position,"not_closed");
assert.equal(fire("sample_3").length,1);
assert.equal(receipt().simulated,true);
assert.equal(receipt().dispatched,false);
assert.equal(dry[0].payload.incident_key,"access_pedestrian_prolonged");
assert.deepEqual(fire("sample_4"), []);
assert.deepEqual(fire("sample_5"), []);
assert.equal(fire("sample_6").length,1);
assert.equal(dry[0].payload.persistent_notification_operation,"dismiss");
assert.equal(preview().dispatched,false);
assert.deepEqual(fire("sample_7"),[]);
assert.equal(preview().data.pedestrian.reading,"offline");
assert.deepEqual(fire("sample_8"),[]);
assert.equal(preview().data.pedestrian.reading,"unknown");
assert.equal(fire("sample_9")[0].payload.incident_key,"access_pedestrian_battery");
assert.equal(fire("sample_10")[0].payload.persistent_notification_operation,"dismiss");
assert.deepEqual(accessBook(),untouched);
fire("sample_0");
const accessReplay = (seconds,radio,contact,age=0,battery="100") => {
  const now = base + seconds*1000;
  const stamp = new Date(now-age*1000).toISOString();
  const id = POLICY_DEFAULTS.contacts.office;
  dry = [];
  run(P+"access",{cctv:{test:true,policy:POLICY_DEFAULTS,ha_link:"up",now,nvr:{state:"unknown"},channels:{}},
    cctv_entities:[
      {entity_id:"binary_sensor."+id+"_radio",state:radio},
      {entity_id:"binary_sensor."+id+"_contact",state:contact,last_changed:stamp,last_updated:stamp},
      {entity_id:"sensor."+id+"_battery",state:battery}
    ]});
  return dry.map(m=>m.payload.incident_key);
};
assert.deepEqual(accessReplay(0,"on","off",91000),[]);
assert.equal(preview().data.office.quality,"stale");
assert.equal(preview().data.office.position,"unknown");
assert.deepEqual(accessReplay(3601,"on","unknown"),[], "no alert from dormant contact or a gap");
assert.deepEqual(accessReplay(7500,"on","unknown"),[], "restart the pending timer after a gap");
for (let i=7530;i<11100;i+=30) assert.deepEqual(accessReplay(i,"on","unknown"),[]);
assert.deepEqual(accessReplay(11100,"on","unknown"),["access_office_missing"]);
assert.deepEqual(accessReplay(11130,"off","off"),[]);
assert.equal(preview().data.office.quality,"offline");
assert.deepEqual(accessReplay(11200,"on","off",0,"15"),[]);
assert.deepEqual(accessReplay(11260,"on","off",0,"15"),[]);
assert.deepEqual(accessReplay(11330,"on","off",0,"15"),["access_office_missing"]);
for (const i of [11400,11460]) assert.deepEqual(accessReplay(i,"on","off",0,"15"),[]);
assert.deepEqual(accessReplay(11510,"on","off",0,"15"),["access_office_battery"]);
assert.deepEqual(accessReplay(12400,"on","off",0,"15"),[]);
assert.equal(preview().data.garage.position,"unknown");
assert.deepEqual(accessBook(),untouched);
console.log("Access: independent reports, missing, stale, offline, low battery, dedupe and recovery ok");
