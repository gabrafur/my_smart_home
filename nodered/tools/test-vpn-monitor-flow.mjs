#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";

const flowsPath = process.argv[2] ?? new URL("../flows.json", import.meta.url);
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const tabNodes = flows.filter((node) => node.z === "monitoramento_vpn_tab");
const compile = (id) => {
  const node = byId.get(id);
  assert.equal(node?.type, "function", `function ausente: ${id}`);
  return new Function("msg", "flow", "node", "Buffer", node.func);
};
function context() {
  const stores = { default: new Map(), persistent: new Map() };
  return {
    stores,
    get(key, store = "default") { return stores[store].get(key); },
    set(key, value, store = "default") { stores[store].set(key, structuredClone(value)); },
  };
}
const nodeMock = { status() {}, log() {}, warn() {}, error() {} };
const call = (fn, msg, flow) => fn(msg, flow, nodeMock, Buffer);
const f = Object.fromEntries([
  "policy_validate", "policy_store", "policy_load", "report_ingest", "internet_ingest", "facts_read",
  "suppress", "failure_update", "offline_update", "down_build", "online_update", "recovery_update",
  "recovery_build", "notification_catalog", "state_write", "publications_build", "discovery"
].map((name) => [name, compile(`vpn_monitor_${name}`)]));
f.guard = compile("vpn_monitor_notify_guard");
f.dry_run = compile("vpn_monitor_dry_run_terminal");
const defaults = { failure_confirm_s: 120, recovery_confirm_s: 60, report_stale_s: 180, reminder_s: 86400 };

for (const id of [
  "vpn_monitor_policy_switch", "vpn_monitor_policy_available", "vpn_monitor_internet_online",
  "vpn_monitor_healthy", "vpn_monitor_failure_confirmed", "vpn_monitor_notification_due",
  "vpn_monitor_incident_open", "vpn_monitor_recovery_confirmed",
]) assert.equal(byId.get(id)?.type, "switch", `decisão visual ausente: ${id}`);

const store = context();
let msg = call(f.policy_validate, { payload: defaults }, store);
assert.equal(msg.policy_valid, true);
call(f.policy_store, msg, store);
assert.deepEqual(call(f.policy_load, {}, store).policy, { version: 1, ...defaults });
for (const invalid of [
  { ...defaults, failure_confirm_s: 0 }, { ...defaults, failure_confirm_s: 601 },
  { ...defaults, recovery_confirm_s: 0 }, { ...defaults, recovery_confirm_s: 301 },
  { ...defaults, report_stale_s: 29 }, { ...defaults, report_stale_s: 901 },
  { ...defaults, reminder_s: 299 }, { ...defaults, reminder_s: 172801 },
]) assert.equal(call(f.policy_validate, { payload: invalid }, store).policy_valid, false);
assert.equal(call(f.policy_validate, { payload: { failure_confirm_s: 1, recovery_confirm_s: 1, report_stale_s: 30, reminder_s: 300 } }, store).policy_valid, true);
assert.equal(call(f.policy_validate, { payload: { failure_confirm_s: 600, recovery_confirm_s: 300, report_stale_s: 900, reminder_s: 172800 } }, store).policy_valid, true);
assert.deepEqual(call(f.policy_load, {}, store).policy, { version: 1, ...defaults }, "inválido não substitui política");

const internet = (phase, now) => ({ _vpn_test: true, vpn_now: now, payload: phase });
const report = (healthy, now, reason = healthy ? "running" : "backend_stopped") => ({
  _vpn_test: true, vpn_now: now, payload: {
    schema_version: 1, checked_at: new Date(now).toISOString(),
    vpns: [{ role: "vpn_primary", kind: "tailscale", installed: true, healthy, reason, checked_at: new Date(now).toISOString() }],
  },
});
// One cycle for every VPN, in the order the flow sends them.
function cycle(target, now) {
  const loaded = call(f.policy_load, { _vpn_test: true, vpn_now: now, payload: { test_mode: true } }, target);
  return call(f.facts_read, loaded, target)[0].map((message) => evaluateOne(message, target));
}
function evaluate(target, now) {
  const results = cycle(target, now);
  assert.equal(results.length, 1, "sem relato do host, a VPN reserva não aparece");
  return results[0];
}
function evaluateOne(current, target) {
  let notification = null;
  if (!current.vpn.internet_online) current = call(f.suppress, current, target);
  else if (!current.vpn.healthy) {
    current = call(f.failure_update, current, target);
    if (current.vpn.failure_elapsed_s >= current.policy.failure_confirm_s) {
      current = call(f.offline_update, current, target);
      if (current.vpn.notification_due) {
        const outputs = call(f.down_build, current, target);
        notification = call(f.notification_catalog, outputs[0], target);
        current = outputs[1];
      }
    }
  } else if (current.vpn.current.incident_open) {
    current = call(f.recovery_update, current, target);
    if (current.vpn.recovery_elapsed_s >= current.policy.recovery_confirm_s) {
      const outputs = call(f.recovery_build, current, target);
      notification = call(f.notification_catalog, outputs[0], target);
      current = outputs[1];
    }
  } else current = call(f.online_update, current, target);
  current = call(f.state_write, current, target);
  const publications = call(f.publications_build, current, target)[0];
  return { current, notification, publications };
}

call(f.internet_ingest, internet("online", 100000), store);
call(f.report_ingest, report(false, 100000), store);
assert.equal(evaluate(store, 100000).notification, null);
assert.equal(evaluate(store, 219000).notification, null, "119 s não confirma");
let result = evaluate(store, 220000);
assert.match(result.notification.notification.title, /TESTE.*Tailscale.*indisponível/);
assert.equal(result.notification.notification.severity, "warning");
assert.match(result.notification.notification.translations.en.message, /for at least 120 seconds: the service is stopped\. .+ What to do: /);
assert.equal(result.publications.length, 3);
assert.equal(evaluate(store, 221000).notification, null, "incidente aberto é deduplicado");
let guarded = call(f.guard, result.notification, store);
assert.equal(guarded[0], null);
assert.equal(guarded[1].payload.dispatched, false);
call(f.dry_run, guarded[1], store);
assert.equal(store.stores.default.get("vpn_monitor_last_dry_run_v1").notification_sent, false);

call(f.report_ingest, report(true, 230000), store);
assert.equal(evaluate(store, 230000).notification, null);
result = evaluate(store, 290000);
assert.match(result.notification.notification.title, /TESTE.*recuperada/);
assert.equal(result.notification.notification.severity, "resolved");
assert.match(result.notification.notification.translations.en.title, /^TESTE — Tailscale VPN: restored$/);

const suppressed = context();
call(f.policy_store, call(f.policy_validate, { payload: defaults }, suppressed), suppressed);
call(f.internet_ingest, internet("offline", 100000), suppressed);
call(f.report_ingest, report(false, 100000), suppressed);
assert.equal(evaluate(suppressed, 400000).notification, null);
assert.equal(suppressed.stores.default.get("vpn_monitor_state_v1__test").vpn_primary.phase, "suppressed_internet");

const stale = context();
call(f.policy_store, call(f.policy_validate, { payload: defaults }, stale), stale);
call(f.internet_ingest, internet("online", 100000), stale);
call(f.report_ingest, report(true, 100000), stale);
evaluate(stale, 400000);
result = evaluate(stale, 520000);
assert.match(result.notification.notification.message, /o host deixou de informar/);

// Backup VPN: own incident, own identifiers, never mixed with Tailscale.
const both = (primary, backup, now) => {
  const message = report(primary, now);
  message.payload.vpns.push({ role: "vpn_backup", kind: "zerotier", installed: true, healthy: backup,
    reason: backup ? "running" : "backend_stopped", checked_at: new Date(now).toISOString() });
  return message;
};
const pair = context();
call(f.policy_store, call(f.policy_validate, { payload: defaults }, pair), pair);
call(f.internet_ingest, internet("online", 100000), pair);
call(f.report_ingest, both(true, false, 100000), pair);
assert.deepEqual(cycle(pair, 100000).map((entry) => entry.notification), [null, null]);
let [main, backup] = cycle(pair, 220000);
assert.equal(main.notification, null, "queda do ZeroTier não abre incidente do Tailscale");
assert.match(backup.notification.notification.title, /TESTE.*ZeroTier.*indisponível/);
assert.match(backup.notification.notification.message, /O acesso reserva pode falhar\. O que fazer: confira o ZeroTier/);
assert.match(backup.notification.notification.translations.en.message, /Backup access may fail\. What to do: check ZeroTier/);
assert.match(JSON.stringify(backup.notification), /vpn_vpn_backup_failure/);
assert.doesNotMatch(JSON.stringify(backup.notification.notification), /vpn_vpn_primary_failure/);
assert.deepEqual(backup.publications.map((entry) => entry.topic.split("/").slice(-2).join("/")).sort(),
  ["vpn_backup/attributes", "vpn_backup/connection", "vpn_backup/state"]);
let saved = pair.stores.default.get("vpn_monitor_state_v1__test");
assert.deepEqual([saved.vpn_primary.phase, saved.vpn_backup.phase], ["online", "offline"], "um estado não apaga o outro");
call(f.report_ingest, both(false, true, 230000), pair);
cycle(pair, 230000);
[main, backup] = cycle(pair, 350000);
assert.match(main.notification.notification.title, /Tailscale.*indisponível/);
assert.match(backup.notification.notification.title, /ZeroTier.*recuperada/);
assert.match(JSON.stringify(backup.notification), /vpn_vpn_backup_failure/, "a recuperação encerra o aviso da própria VPN");
call(f.report_ingest, report(true, 360000), pair);
assert.equal(cycle(pair, 360000).length, 2, "ZeroTier que some do relato continua acompanhado");
assert.equal(cycle(pair, 360000)[1].current.vpn.failure_reason, "vpn_not_detected");
const discovery = call(f.discovery, {}, pair)[0];
assert.deepEqual(discovery.map((entry) => JSON.parse(entry.payload).default_entity_id), [
  "binary_sensor.vpn_primary_connection", "sensor.vpn_primary_connection_state",
  "binary_sensor.vpn_backup_connection", "sensor.vpn_backup_connection_state",
]);
for (const id of ["vpn_monitor_test_backup_down", "vpn_monitor_test_backup_up"]) {
  assert.ok(byId.get(id).props.some((prop) => prop.p === "_vpn_test" && prop.v === "true"));
  assert.deepEqual(byId.get(id).wires, [["vpn_monitor_test_backup_out"]]);
}
assert.deepEqual(byId.get("vpn_monitor_test_backup_out").links, ["vpn_monitor_test_report_in"]);

// Overlapping evaluations: only the first one announces and writes; the other stops.
for (const [phase, healthy, build] of [["queda", false, "down_build"], ["volta", true, "recovery_build"]]) {
  const race = context();
  call(f.policy_store, call(f.policy_validate, { payload: defaults }, race), race);
  call(f.internet_ingest, internet("online", 100000), race);
  call(f.report_ingest, both(true, false, 100000), race);
  cycle(race, 100000);
  if (healthy) {
    cycle(race, 220000);
    call(f.report_ingest, both(true, true, 230000), race);
    cycle(race, 230000);
  }
  const now = healthy ? 300000 : 220000;
  const start = () => {
    const loaded = call(f.policy_load, { _vpn_test: true, vpn_now: now, payload: { test_mode: true } }, race);
    const message = call(f.facts_read, loaded, race)[0][1];
    return healthy ? call(f.recovery_update, message, race) : call(f.offline_update, call(f.failure_update, message, race), race);
  };
  const [first, second] = [start(), start()];
  const announced = call(f[build], first, race);
  assert.equal(announced[0].payload.vpn_role, "vpn_backup", phase);
  assert.equal(call(f[build], second, race), null, `${phase}: a segunda avaliação não avisa`);
  assert.equal(call(f.state_write, structuredClone(second), race), null, `${phase}: a segunda não sobrescreve`);
  assert.ok(call(f.state_write, announced[1], race));
  assert.equal(race.stores.default.get("vpn_monitor_state_v1__test").vpn_backup.incident_open, !healthy);
}
// A routine check that ends first must not cancel the notice decided beside it.
{
  const race = context();
  call(f.policy_store, call(f.policy_validate, { payload: defaults }, race), race);
  call(f.internet_ingest, internet("online", 100000), race);
  call(f.report_ingest, both(true, false, 100000), race);
  cycle(race, 100000);
  const read = (now) => call(f.failure_update, call(f.facts_read, call(f.policy_load, { _vpn_test: true, vpn_now: now, payload: { test_mode: true } }, race), race)[0][1], race);
  const [check, confirmed] = [read(219999), read(220000)];
  assert.ok(call(f.state_write, check, race));
  const announced = call(f.down_build, call(f.offline_update, confirmed, race), race);
  assert.equal(announced[0].notification.id, "vpn_vpn_backup_failure");
  assert.equal(call(f.state_write, structuredClone(check), race), null, "a checagem antiga não apaga o incidente");
  assert.ok(call(f.state_write, announced[1], race));
  assert.equal(race.stores.default.get("vpn_monitor_state_v1__test").vpn_backup.incident_open, true);
}
// A message of the previous version, caught by the swap, changes nothing and keeps the right name.
const older = () => ({ policy: defaults, vpn: { test_mode: true, suffix: "__test", now: 1, current: { phase: "offline" }, report: {}, internet: {} } });
const before = structuredClone(pair.stores.default.get("vpn_monitor_state_v1__test"));
for (const name of ["down_build", "recovery_build", "state_write", "publications_build"]) assert.equal(call(f[name], older(), pair), null, name);
assert.deepEqual(pair.stores.default.get("vpn_monitor_state_v1__test"), before);
assert.match(call(f.notification_catalog, { ...older(), notification: {} }, pair).notification.title, /^VPN Tailscale: indisponível$/);
// Status: silent in TESTE, one line for every VPN in production.
const shown = [];
const live = context();
live.set("vpn_monitor_state_v1", { vpn_primary: { phase: "online", label: "Tailscale" }, vpn_backup: { phase: "offline", label: "ZeroTier" } }, "persistent");
const status = (testMode) => f.publications_build({ vpn: { role: "vpn_backup", test_mode: testMode, suffix: testMode ? "__test" : "", store: testMode ? undefined : "persistent",
  current: { phase: "offline" }, report: {}, internet: {} } }, live, { status: (value) => shown.push(value) }, Buffer);
status(true);
assert.deepEqual(shown, []);
status(false);
assert.deepEqual(shown, [{ fill: "red", shape: "ring", text: "Tailscale: online · ZeroTier: offline" }]);

assert.equal(byId.get("vpn_monitor_notify_dispatch")?.type, "change");
assert.match(byId.get("vpn_monitor_notify_dispatch__mobile_prepare")?.rules?.find((rule) => rule.p === "notification")?.to ?? "", /"recipients":\["resident_primary"\]/);
assert.equal(byId.has("vpn_monitor_notify_dispatch__mobile_secondary_prepare"), false);
assert.deepEqual(byId.get("vpn_monitor_notify_dispatch__mobile_call")?.links, ["notification_hub_mobile_in"]);
assert.equal(byId.has("vpn_monitor_notify_dispatch__mobile_secondary_call"), false);
assert.equal(byId.has("vpn_monitor_notify_dispatch__alexa_call"), false);
assert.deepEqual(byId.get("vpn_monitor_notify_dispatch__persistent_call")?.links, ["notification_hub_persistent_in"]);
assert.equal(byId.get("vpn_monitor_state_out")?.retain, "true");
assert.equal(byId.get("vpn_monitor_health_in")?.topic, "nodered/infrastructure/vpn/host-health");
assert.equal(byId.get("vpn_monitor_internet_in")?.topic, "nodered/infrastructure/internet/state");
for (const node of tabNodes.filter((entry) => entry.type === "function" && entry.id !== "vpn_monitor_discovery")) {
  assert.ok(node.func.length < 2000, `JavaScript residual grande: ${node.id} (${node.func.length})`);
}
console.log("VPN visual flow: policy bounds, suppression, failure, recovery, dedupe, backup VPN, overlap, version swap and dry-run passed.");
