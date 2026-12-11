#!/usr/bin/env node

import assert from "node:assert/strict";
import jsonata from "jsonata";
import fs from "node:fs";

const flowsPath = process.argv[2] ?? new URL("../flows.json", import.meta.url);
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const TAB = "monitoramento_cofre_tab";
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
  "policy_validate", "policy_store", "policy_load", "report_ingest", "facts_read", "failure_update",
  "failing_update", "alert_build", "healthy_update", "recovery_update", "recovery_build", "state_write",
  "publications_build", "test_router",
].map((name) => [name, compile(`vault_monitor_${name}`)]));
f.guard = compile("vault_monitor_notify_guard");
f.dry_run = compile("vault_monitor_dry_run_terminal");
const defaults = { failure_confirm_s: 120, recovery_confirm_s: 60, report_stale_s: 180, reminder_s: 86400 };

assert.equal(byId.get(TAB)?.label, "monitoramento_cofre");
for (const id of [
  "vault_monitor_policy_switch", "vault_monitor_policy_available", "vault_monitor_failing",
  "vault_monitor_failure_confirmed", "vault_monitor_notification_due", "vault_monitor_incident_open",
  "vault_monitor_recovery_confirmed",
]) assert.equal(byId.get(id)?.type, "switch", `decisão visual ausente: ${id}`);

const store = context();
let msg = call(f.policy_validate, { payload: defaults }, store);
assert.equal(msg.policy_valid, true);
call(f.policy_store, msg, store);
for (const invalid of [{ ...defaults, failure_confirm_s: 0 }, { ...defaults, report_stale_s: 901 }, { ...defaults, reminder_s: 299 }]) {
  assert.equal(call(f.policy_validate, { payload: invalid }, store).policy_valid, false);
}

const report = (now, { broker = "active", vault = "unlocked", tunnel = { unit: "inactive", enabled: false }, edge = { unit: "inactive", enabled: false }, failed = 0, lockedBy } = {}) => ({
  _vault_test: true, vault_now: now, payload: {
    schema_version: 1, checked_at: new Date(now).toISOString(), broker: { unit: broker, enabled: true }, tunnel, edge,
    vault: { reachable: broker === "active", state: broker === "active" ? vault : "unknown", reason: null, locked_by: lockedBy, item: "drop" },
    rotations: broker === "active" ? { pending_saved: 0, service_changed_unverified: 0, commit_failed_pending_preserved: failed } : null,
  },
});
// Mirrors the canvas switches: one message per condition, in order.
const catalog = jsonata(byId.get("vault_monitor_notification_catalog").rules[0].to);
async function evaluate(target, now) {
  let current = call(f.policy_load, { _vault_test: true, vault_now: now, payload: { test_mode: true } }, target);
  const [conditions, summary] = call(f.facts_read, current, target);
  const notifications = [];
  for (let item of conditions) {
    if (item.vault.failing) {
      item = call(f.failure_update, item, target);
      if (item.vault.failure_elapsed_s >= item.vault.confirm_s) {
        item = call(f.failing_update, item, target);
        if (item.vault.notification_due) {
          const [note, next] = call(f.alert_build, item, target);
          notifications.push(await catalog.evaluate(note));
          item = next;
        }
      }
    } else if (item.vault.current.incident_open) {
      item = call(f.recovery_update, item, target);
      if (item.vault.recovery_elapsed_s >= item.vault.recovery_s) {
        const [note, next] = call(f.recovery_build, item, target);
        notifications.push(await catalog.evaluate(note));
        item = next;
      }
    } else item = call(f.healthy_update, item, target);
    call(f.state_write, item, target);
  }
  return { notifications, publications: call(f.publications_build, summary, target)[0] };
}
const titles = (result) => result.notifications.map((note) => note.title);

// A vault locked since monitoring began stays silent; the first unlock arms it.
call(f.report_ingest, report(90000, { vault: "locked" }), store);
assert.deepEqual(titles(await evaluate(store, 90000)), []);
call(f.report_ingest, report(100000), store);
let result = await evaluate(store, 100000);
assert.deepEqual(titles(result), []);
assert.deepEqual(result.publications.map((p) => p.payload)[0], "unlocked");
assert.doesNotMatch(JSON.stringify(store.stores.default.get("vault_monitor_report_v1__test")), /drop/, "relatório só guarda fatos conhecidos");

// Broker failure needs 120 s; the session is not judged while the broker is down.
call(f.report_ingest, report(110000, { broker: "failed" }), store);
assert.deepEqual(titles(await evaluate(store, 110000)), []);
assert.deepEqual(titles(await evaluate(store, 229000)), [], "119 s não confirma");
result = await evaluate(store, 231000);
assert.deepEqual(titles(result), ["TESTE — Cofre: serviço fora do ar"]);
assert.match(result.notifications[0].message, /com falha há pelo menos 120 segundos/);
assert.equal(result.notifications[0].severity, "critical");
assert.match(result.notifications[0].translations.en.message, /failing for at least 120 seconds/);
assert.equal(result.publications[0].payload, "broker_down");
assert.deepEqual(titles(await evaluate(store, 232000)), [], "incidente aberto é deduplicado");

// The broker comes back locked: lock notice at once, broker recovery after 60 s.
call(f.report_ingest, report(240000, { vault: "locked" }), store);
result = await evaluate(store, 240000);
assert.deepEqual(titles(result), ["TESTE — Cofre: travado"]);
assert.match(result.notifications[0].message, /raspberry-vault unlock/);
assert.equal(result.notifications[0].id, "vault_session_failure");
call(f.report_ingest, report(245000, { vault: "unauthenticated" }), store);
result = await evaluate(store, 245000);
assert.match(result.notifications[0].message, /desconectada.*raspberry-vault login/, "mudança de motivo avisa de novo");
call(f.report_ingest, report(250000), store);
result = await evaluate(store, 250000);
assert.deepEqual(titles(result), ["TESTE — Cofre: destravado"]);
assert.equal(result.notifications[0].dismiss_id, "vault_session_failure");
result = await evaluate(store, 301000);
assert.deepEqual(titles(result), ["TESTE — Cofre: serviço voltou"]);
assert.equal(result.notifications[0].dismiss_id, "vault_broker_failure");

// A pause from Home Assistant, Eva or Claude says who locked and how to undo it; unlock dismisses it.
call(f.report_ingest, report(302000, { vault: "locked", lockedBy: "home_assistant" }), store);
result = await evaluate(store, 302000);
assert.match(result.notifications[0].message, /travado pelo Home Assistant.*Destravar cofre de senhas/);
assert.equal(result.publications.find((p) => p.topic.endsWith("/attributes")).payload.includes('"locked_by":"home_assistant"'), true);
call(f.report_ingest, report(303000, { vault: "locked", lockedBy: "chatgpt" }), store);
assert.match((await evaluate(store, 303000)).notifications[0].message, /a pedido feito à Eva/);
call(f.report_ingest, report(303500, { vault: "locked", lockedBy: "claude" }), store);
assert.match((await evaluate(store, 303500)).notifications[0].message, /a pedido feito ao Claude/);
call(f.report_ingest, report(304000, { vault: "locked", lockedBy: "intruder" }), store);
assert.match((await evaluate(store, 304000)).notifications[0].message, /sem sessão guardada/, "motivo desconhecido vira trava sem sessão");
call(f.report_ingest, report(305000), store);
assert.deepEqual(titles(await evaluate(store, 305000)), ["TESTE — Cofre: destravado"]);

// Rotation commit failures alert at once, again when the count grows, and clear.
call(f.report_ingest, report(310000, { failed: 1 }), store);
assert.deepEqual(titles(await evaluate(store, 310000)), ["TESTE — Cofre: rotação de senha exige atenção"]);
call(f.report_ingest, report(320000, { failed: 1 }), store);
assert.deepEqual(titles(await evaluate(store, 320000)), []);
call(f.report_ingest, report(330000, { failed: 2 }), store);
assert.match((await evaluate(store, 330000)).notifications[0].message, /^2 rotação/);
call(f.report_ingest, report(340000), store);
assert.deepEqual(titles(await evaluate(store, 340000)), ["TESTE — Cofre: rotação de senha resolvida"]);

// Tunnel only matters once enabled.
call(f.report_ingest, report(350000, { tunnel: { unit: "failed", enabled: true } }), store);
await evaluate(store, 350000);
assert.deepEqual(titles(await evaluate(store, 471000)), ["TESTE — Cofre: túnel do ChatGPT fora do ar"]);

// The Claude connector only matters once enabled; it alerts and recovers on its own.
call(f.report_ingest, report(480000, { tunnel: { unit: "failed", enabled: true }, edge: { unit: "failed", enabled: true } }), store);
await evaluate(store, 480000);
assert.deepEqual(titles(await evaluate(store, 601000)), ["TESTE — Cofre: conector do Claude fora do ar"]);
assert.equal((await evaluate(store, 601000)).publications.find((p) => p.topic.endsWith("/attributes")).payload.includes('"claude_edge":"failed"'), true);
call(f.report_ingest, report(610000, { tunnel: { unit: "failed", enabled: true }, edge: { unit: "active", enabled: true } }), store);
await evaluate(store, 610000);
assert.deepEqual(titles(await evaluate(store, 680000)), ["TESTE — Cofre: conector do Claude restabelecido"]);

// A silent publisher raises the stale notice after stale + confirmation.
const stale = context();
call(f.policy_store, call(f.policy_validate, { payload: defaults }, stale), stale);
call(f.report_ingest, report(100000), stale);
evaluate(stale, 100000);
evaluate(stale, 290000);
result = await evaluate(stale, 410000);
assert.deepEqual(titles(result), ["TESTE — Cofre: monitor sem atualização"]);
assert.equal(result.publications[0].payload, "stale");

// Test messages never leave the tab.
const note = { _vault_test: true, _vault_side_effect: "notification", payload: { test_mode: true, observer_kind: "vault_session_failure" } };
const guarded = call(f.guard, note, store);
assert.equal(guarded[0], null);
assert.equal(guarded[1].payload.dispatched, false);
call(f.dry_run, guarded[1], store);
assert.equal(store.stores.default.get("vault_monitor_last_dry_run_v1").notification_sent, false);
assert.deepEqual(call(f.test_router, { _vault_test: true, _vault_test_kind: "report" }, store)[1], null);

assert.equal(byId.get("vault_monitor_notify_dispatch")?.type, "change");
assert.match(byId.get("vault_monitor_notify_dispatch__mobile_prepare")?.rules?.find((rule) => rule.p === "notification")?.to ?? "",
  /"source":"monitoramento_cofre","recipients":\["resident_primary"\]/);
assert.equal(byId.has("vault_monitor_notify_dispatch__mobile_secondary_prepare"), false);
assert.deepEqual(byId.get("vault_monitor_notify_dispatch__mobile_call")?.links, ["notification_hub_mobile_in"]);
assert.deepEqual(byId.get("vault_monitor_notify_dispatch__persistent_call")?.links, ["notification_hub_persistent_in"]);
assert.deepEqual(byId.get("vault_monitor_notify_dispatch__dismiss_call")?.links, ["notification_hub_persistent_in"]);
assert.equal(byId.get("vault_monitor_health_in")?.topic, "nodered/infrastructure/vault/host-health");
assert.equal(byId.get("vault_monitor_state_out")?.retain, "true");
const discovery = compile("vault_monitor_discovery")({}, context(), nodeMock, Buffer)[0];
const buttons = discovery.filter((entry) => entry.topic.startsWith("homeassistant/button/")).map((entry) => JSON.parse(entry.payload));
assert.deepEqual(buttons.map((b) => [b.default_entity_id, b.command_topic, b.payload_press, b.retain]), [
  ["button.raspberry_vault_lock", "nodered/infrastructure/vault/command", "lock", false],
  ["button.raspberry_vault_unlock", "nodered/infrastructure/vault/command", "unlock", false],
]);
for (const node of flows.filter((entry) => entry.z === TAB && entry.type === "function")) {
  assert.ok(node.func.length < 3000, `JavaScript residual grande: ${node.id} (${node.func.length})`);
  assert.doesNotMatch(node.func, /password|privateKey|BW_SESSION/i, `função não pode tocar segredo: ${node.id}`);
}
console.log("Vault visual flow: policy, baseline, broker, lock change, rotation, tunnel, Claude edge, stale, recovery, dedupe and dry-run passed.");
