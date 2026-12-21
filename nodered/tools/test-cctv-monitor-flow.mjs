#!/usr/bin/env node
// Replays monitoramento_cftv through the real graph, up to the global
// observer's dry-run terminal, without Home Assistant, MQTT or pushes.
// Covers offline, duplicate, unknown, restart, recovery, channel gating,
// grow/shrink of the channel incident and the production lifecycle.
import assert from "node:assert/strict";
import fs from "node:fs";
import { installCctvMonitor, POLICY_DEFAULTS, PROBE_PATTERN } from "./install-cctv-monitor-flow.mjs";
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
  ["nvr_lifecycle", "nvr-lifecycle"], ["channels_lifecycle", "channels-lifecycle"],
  ["alert_copy", "alert-copy"], ["test_input", "test-input"]]) {
  assert.equal(node(key).func, source(file), "function source in sync: " + key);
}
const probe = node("probe");
assert.equal(probe.type, "server-state-changed");
assert.deepEqual(probe.entities, { entity: [], substring: [], regex: [PROBE_PATTERN] });
assert.equal(probe.outputInitially, true, "a reconnect or restart re-reads the probes");
assert.deepEqual(node("probe_status").scope, [P + "probe"], "connection status only from the probe");
assert.equal(node("tick").repeat, "30");
assert.deepEqual(JSON.parse(node("policy_apply").props[0].v), POLICY_DEFAULTS);
assert.deepEqual(node("alert_out").links, ["global_observer_alert_to_dispatch_in"]);
assert.ok(byId.get("global_observer_alert_to_dispatch_in").links.includes(P + "alert_out"));
assert.ok(byId.has(`global_observer_coverage__${TAB}__catch`) && byId.has(`global_observer_coverage__${TAB}__status`));
const tabNodes = flows.filter((n) => n.z === TAB);
const allowed = new Set(["group", "comment", "inject", "function", "switch", "link in", "link out", "server-state-changed", "status", "catch", "change"]);
for (const n of tabNodes) assert.ok(allowed.has(n.type), "no effect node in the tab: " + n.id + "/" + n.type);
const serialized = JSON.stringify(tabNodes);
assert.doesNotMatch(serialized, /rtsp:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|password|senha/i, "no address, URL or credential");
for (const n of tabNodes.filter((n) => n.type === "function")) {
  assert.ok(n.func.length <= 4000, "small function " + n.id);
  assert.doesNotMatch(n.func, /\brequire\(|structuredClone|global\.get\(|node\.error\(|msg\.error/, "sandbox-only and no fake node error in " + n.id);
  // Status text must never look like a node failure to the global observer.
  for (const m of n.func.matchAll(/text:\s*[`"]([^`"]*)/g)) {
    assert.doesNotMatch(m[1].toLowerCase(), /^(?:offline|unavailable|indispon|disconnected|sem conexão)|error|failed|falhou|timeout/, "status text " + n.id);
  }
  assert.doesNotMatch(n.func, /fill:\s*"red"/, "no red status in " + n.id);
}
const manual = JSON.parse(fs.readFileSync(new URL("./manual-test-policy.json", import.meta.url), "utf8")).tabs[TAB];
assert.equal(manual.strategy, "manual_full_dry_run");
assert.deepEqual(manual.dry_run_terminal_ids, ["global_observer_dry_run_terminal"]);
assert.equal(manual.automated_test, "test-cctv-monitor-flow.mjs");

// --- Graph replay harness --------------------------------------------------
let clock = Date.parse("2026-12-21T12:00:00Z");
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const contexts = new Map();
const context = (z) => {
  if (!contexts.has(z)) {
    const maps = { default: new Map(), persistent: new Map(), memoryOnly: new Map() };
    contexts.set(z, { maps, get: (k, s = "default") => clone(maps[s].get(k)), set: (k, v, s = "default") => maps[s].set(k, clone(v)) });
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
let dry = [];
let delivered = [];
let diagnostics = [];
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
    else if (n.type === "file" && id === "global_observer_diagnostic_file") diagnostics.push(clone(input));
    else throw new Error(`side effect reached ${id}/${n.type}`);
  }
};
const injectMsg = (key) => Object.fromEntries(node(key).props.map(({ p, v, vt }) =>
  [p, vt === "num" ? Number(v) : vt === "bool" ? v === "true" : vt === "json" ? JSON.parse(v) : v]));
const fire = (key) => {
  dry = []; delivered = [];
  const n = node(key);
  for (const target of n.wires[0]) run(target, injectMsg(key));
  return dry;
};
const cctv = context(TAB);

// --- Policy ----------------------------------------------------------------
fire("policy_apply");
assert.equal(cctv.get("cctv_monitor_policy_v1", "persistent").nvr_offline_confirm_s, 180);
run(P + "policy_store", { payload: { ...POLICY_DEFAULTS, nvr_offline_confirm_s: 5 } });
run(P + "policy_store", { payload: { ...POLICY_DEFAULTS, channels: { "1": "x" } } });
assert.deepEqual(cctv.get("cctv_monitor_policy_v1", "persistent"), { version: 1, ...POLICY_DEFAULTS }, "rejected policy keeps the last valid one");

// --- Manual TESTE sequence, as on the canvas ---------------------------------
const one = (out, key, operation) => {
  assert.equal(out.length, 1, "exactly one dry-run for " + key);
  const msg = out[0];
  assert.equal(msg.payload.incident_key, key);
  assert.equal(msg.payload.persistent_notification_operation, operation);
  assert.equal(msg.payload.test_mode, true);
  assert.equal(msg.observer_alert.audience, "owner");
  assert.ok(msg.alert.translations.en.title && msg.alert.translations.en.message, "English copy");
  assert.match(msg.alert.title, /^TESTE — CFTV: /);
  assert.match(msg.alert.translations.en.title, /^TESTE — CCTV: /);
  const receipt = context("global_flow_observer_tab").get("global_flow_observer_last_dry_run_v1");
  assert.equal(receipt?.simulated, true);
  assert.equal(receipt?.dispatched, false);
  return msg;
};
assert.deepEqual(fire("test_reset"), []);
assert.deepEqual(fire("test_all_online"), []);
assert.deepEqual(fire("test_nvr_offline"), [], "a fresh drop waits for confirmation");
let alert = one(fire("test_nvr_confirm"), "cctv_nvr_offline", "create");
assert.equal(alert.alert.severity, "critical");
assert.equal(alert.payload.mobile_notification, true);
const nvrDropAt = new Date(clock + 300e3).toISOString().replace(".000Z", "Z"); // T3, synthetic
assert.equal(alert.payload.first_detected_at, nvrDropAt);
assert.ok(alert.alert.message.includes(`desde ${nvrDropAt}. `) && alert.alert.message.includes("O que fazer:"));
assert.match(alert.alert.translations.en.message, /What to do:/);
assert.deepEqual(fire("test_nvr_duplicate"), [], "one alert per incident");
assert.deepEqual(fire("test_restart"), [], "restart: no reading, no duplicate, no false recovery");
assert.ok(cctv.get("cctv_monitor_test_incidents_v1", "memoryOnly").nvr, "incident survives the restart");
assert.deepEqual(fire("test_probe_unknown"), [], "unknown never confirms either side");
assert.deepEqual(fire("test_nvr_online"), [], "recovery waits for its window");
alert = one(fire("test_nvr_recovery"), "cctv_nvr_offline", "dismiss");
assert.equal(alert.alert.severity, "resolved");
assert.equal(alert.payload.mobile_notification, true, "recovery notice reaches the phone");
assert.match(alert.alert.message, /depois de 15 min sem resposta/);
assert.deepEqual(fire("test_channel_offline"), []);
alert = one(fire("test_channel_confirm"), "cctv_channels_offline", "create");
assert.equal(alert.alert.severity, "warning");
assert.match(alert.alert.message, /câmera 03 \(Rua Visão Direita\)/);
assert.match(alert.alert.translations.en.message, /camera 03 \(Rua Visão Direita\)/);
assert.deepEqual(fire("test_channel_online"), []);
alert = one(fire("test_channel_recovery"), "cctv_channels_offline", "dismiss");
assert.equal(alert.alert.severity, "resolved");
assert.deepEqual(fire("test_ha_lost"), [], "Home Assistant disconnected: everything unknown");

// --- Automated-only TESTE cases through the same graph ----------------------
const t0 = Date.parse("2026-12-21T15:00:00Z");
const step = (event, seconds, target, state) => {
  dry = []; delivered = [];
  run(P + "test_input", { test_mode: true, cctv_test_event: event, cctv_now: t0 + seconds * 1000,
    ...(target ? { cctv_test_target: target, cctv_test_state: state } : {}) });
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
// The NVR closes; in the same evaluation channel 05, offline since second 10
// on its own probe, is judged for the first time and opens its incident.
const both = step("evaluate", 1121);
assert.deepEqual(both.map((m) => [m.payload.incident_key, m.payload.persistent_notification_operation]),
  [["cctv_nvr_offline", "dismiss"], ["cctv_channels_offline", "create"]]);
alert = both[1];
assert.equal(alert.alert.title, "TESTE — CFTV: câmera sem resposta");
assert.deepEqual(step("evaluate", 1150), []);
// A second channel joins: one more push listing both.
step("state", 1200, "06", "off");
alert = one(step("evaluate", 1501), "cctv_channels_offline", "create");
assert.equal(alert.payload.reason, "changed");
assert.equal(alert.payload.mobile_notification, true);
assert.equal(alert.alert.title, "TESTE — CFTV: 2 câmeras sem resposta");
assert.match(alert.alert.message, /câmera 05 \(Lateral Interna\) e câmera 06 \(Fundos\)/);
assert.match(alert.alert.translations.en.message, /camera 05 \(Lateral Interna\) and camera 06 \(Fundos\)/);
assert.deepEqual(step("evaluate", 1600), [], "no duplicate while the set is unchanged");
// Partial recovery refreshes the notice without a push.
step("state", 1700, "05", "on");
alert = one(step("evaluate", 1821), "cctv_channels_offline", "create");
assert.equal(alert.payload.reason, "shrunk");
assert.equal(alert.payload.mobile_notification, false);
assert.match(alert.alert.message, /câmera 06 \(Fundos\)/);
assert.doesNotMatch(alert.alert.message, /câmera 05/);
// Channel probe unknown keeps it in the incident.
step("state", 1900, "06", "unavailable");
assert.deepEqual(step("evaluate", 2500), []);
step("state", 2600, "06", "on");
one(step("evaluate", 2721), "cctv_channels_offline", "dismiss");

// --- Production lifecycle: offline, duplicate, unknown, restart, recovery ----
const observe = (key, state, changedAt) => {
  run(P + "observe", { topic: `binary_sensor.cftv_${key}_online`, payload: state,
    data: { entity_id: `binary_sensor.cftv_${key}_online`, new_state: { state, last_changed: new Date(changedAt).toISOString() } } });
};
const tick = (at) => { clock = at; dry = []; delivered = []; diagnostics = []; fire("tick"); return delivered; };
const base = Date.parse("2026-12-22T01:00:00Z");
clock = base;
assert.deepEqual(tick(base), [], "no probe entity yet: unknown, silent");
observe("nvr", "on", base - 3600e3);
for (const id of Object.keys(POLICY_DEFAULTS.channels)) observe(id, "on", base - 3600e3);
observe("99", "off", base - 3600e3); // a probe outside the policy is ignored
assert.deepEqual(tick(base + 30e3), []);
observe("nvr", "off", base + 60e3);
assert.deepEqual(tick(base + 200e3), [], "production waits for the confirmation too");
let sent = tick(base + 241e3);
assert.equal(sent.length, 2, "phone and Home Assistant notice");
assert.deepEqual(sent.map((d) => d.channel).sort(), [0, 1]);
assert.equal(sent[0].msg.payload.test_mode, false);
assert.equal(sent[0].msg.payload.incident_key, "cctv_nvr_offline");
assert.equal(sent[0].msg.alert.title, "CFTV: gravador sem resposta");
assert.equal(dry.length, 0, "production never reaches the dry-run");
assert.ok(cctv.get("cctv_monitor_incidents_v1", "persistent").nvr, "production lifecycle is persistent");
assert.equal(cctv.get("cctv_monitor_test_incidents_v1", "memoryOnly").nvr, null, "TESTE state untouched");
assert.deepEqual(tick(base + 600e3), [], "production dedupe");
// Home Assistant drops: readings are discarded and nothing changes.
run(P + "observe", { status: { fill: "red", shape: "ring", text: "home-assistant.status.disconnected" } });
assert.deepEqual(tick(base + 700e3), []);
assert.equal(cctv.get("cctv_monitor_observations", "memoryOnly").ha_link, "lost");
// Node-RED restart: memory is gone, the persistent incident stays.
contexts.get(TAB).maps.memoryOnly.clear();
contexts.get(TAB).maps.default.clear();
assert.deepEqual(tick(base + 800e3), [], "restart without readings is silent");
observe("nvr", "off", base + 60e3); // re-sent on connect, still offline
assert.deepEqual(tick(base + 830e3), [], "no duplicate after the restart");
observe("nvr", "unavailable", base + 840e3);
assert.deepEqual(tick(base + 900e3), [], "unknown keeps the incident open");
observe("nvr", "on", base + 950e3);
assert.deepEqual(tick(base + 1000e3), []);
sent = tick(base + 1071e3);
assert.equal(sent.length, 2);
assert.equal(sent[0].msg.payload.persistent_notification_operation, "dismiss");
assert.equal(sent[0].msg.alert.severity, "resolved");
assert.equal(cctv.get("cctv_monitor_incidents_v1", "persistent").nvr, null);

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
console.log("cctv monitor flow: structure, TESTE sequence, gating, grow/shrink and production lifecycle ok");
