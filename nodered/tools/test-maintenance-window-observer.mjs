#!/usr/bin/env node
// Replay of the 2026-12-03 nightly maintenance: heavy stages must be context for
// the global observer. Lifecycle alerts that recover inside the window never reach
// the phone; alerts still active after it, producer diagnoses and stale or
// unreadable facts keep pushing.
// Morning deferral uses the container wall clock (America/Sao_Paulo); pin it here.
process.env.TZ = "America/Sao_Paulo";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flows = JSON.parse(fs.readFileSync(path.resolve(here, "..", "flows.json"), "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const node = (id) => {
  const found = byId.get(id);
  assert.ok(found, `nó ausente: ${id}`);
  return found;
};

// Topology: every central alert crosses the gate before the dispatch guard.
const dispatchIn = node("global_observer_alert_to_dispatch_in");
assert.equal(dispatchIn.wires[0][0], "global_observer_maintenance_gate");
assert.deepEqual(node("global_observer_maintenance_gate").wires, [["global_observer_notification_copy_out"]]);
assert.deepEqual(node("global_observer_notification_copy_out").links, ["global_observer_notification_copy_in"]);
assert.deepEqual(node("global_observer_notification_copy_in").wires, [["global_observer_operational_copy"]]);
assert.deepEqual(node("global_observer_operational_copy").wires, [["global_observer_notification_copy"]]);
assert.deepEqual(node("global_observer_notification_copy").wires, [["global_observer_mobile_copy"]]);
assert.deepEqual(node("global_observer_mobile_copy").wires, [["global_observer_dispatch_guard"]]);
for (const id of ["global_observer_maintenance_release_out", "global_observer_maintenance_test_alert_out"]) {
  assert.deepEqual(node(id).links, ["global_observer_alert_to_dispatch_in"]);
  assert.ok(dispatchIn.links.includes(id));
}
const group = node("global_observer_maintenance_group");
for (const id of group.nodes) assert.equal(node(id).g, group.id);
for (const member of flows.filter((n) => n.g === group.id)) {
  // Read-only context: no exec, HTTP, MQTT, HA call or file writer in this group.
  assert.ok(["inject", "function", "link out", "comment"].includes(member.type), `${member.id}: ${member.type}`);
  assert.doesNotMatch(member.func ?? "", /writeFile|unlink|rename|spawn|exec\(/);
}
assert.deepEqual(node("global_observer_maintenance_read").libs, [{ var: "fs", module: "fs" }]);

function context() {
  const values = new Map();
  const key = (name, store) => `${store ?? "default"}:${name}`;
  return {
    get: (name, store) => values.get(key(name, store)),
    set: (name, value, store) => values.set(key(name, store), structuredClone(value)),
    values,
  };
}
function run(id, msg, flow, extra = {}) {
  const events = [];
  const result = vm.runInNewContext(`(function () {\n${node(id).func}\n})()`, {
    msg, flow, global: { get: () => ({ ready: true, internet_state: "online" }) },
    node: { status: (v) => events.push(["status", v]), warn: (v) => events.push(["warn", v]),
      error: (v) => events.push(["error", v]), log: () => {} },
    structuredClone, Date, Math, Number, String, Object, Array, Map, Set, JSON, RegExp, Error, Boolean,
    ...extra,
  });
  return { result, events };
}
const clone = (value) => structuredClone(value);
const T0 = Date.parse("2026-12-03T04:01:00Z");
const at = (minutes) => T0 + minutes * 60000;
const iso = (ms) => new Date(ms).toISOString();

function setup() {
  const flow = context();
  flow.set("global_observer_policy_v1", { version: 1, complete: true, owner: "node_red",
    connection_recovery_grace_seconds: 90, status_confirm_seconds: 60, reminder_hours: 6,
    error_retention_days: 7, ha_corroboration_sources: 2 }, "persistent");
  const [accepted] = run("global_observer_maintenance_policy_validate",
    { topic: "maintenance_settle_minutes", payload: 10 }, flow).result;
  run("global_observer_maintenance_policy_store", accepted, flow);
  const [, rejected] = run("global_observer_maintenance_policy_validate",
    { topic: "maintenance_max_minutes", payload: 5 }, flow).result;
  assert.equal(rejected.maintenance_policy_rejection.preserved, true);
  assert.deepEqual(
    (({ maintenance_settle_minutes, maintenance_max_minutes, maintenance_facts_max_age_seconds }) =>
      ({ maintenance_settle_minutes, maintenance_max_minutes, maintenance_facts_max_age_seconds }))(
      flow.get("maintenance_window_policy_v1", "persistent")),
    { maintenance_settle_minutes: 10, maintenance_max_minutes: 180, maintenance_facts_max_age_seconds: 120 });
  return flow;
}
const stage = (name, state, started, finished) =>
  ({ stage: name, state, started_at: started ?? null, finished_at: finished ?? null });
function tick(flow, now, stages, extra = {}) {
  const msg = { observer_now: now, maintenance_facts: { version: 1, readable: true, observed_at: now, stages }, ...extra };
  const window = run("global_observer_maintenance_classify", msg, flow).result;
  const released = run("global_observer_maintenance_release", window, flow).result;
  return { window: window.maintenance_window, released: released?.[0] ?? [] };
}
// Gate + real dispatch guard: [mobile, persistent, dry-run, eva].
function deliver(flow, msg, now) {
  const gated = run("global_observer_maintenance_gate", { ...clone(msg), observer_now: now }, flow).result;
  if (gated === null) return { gated: null, outputs: [null, null, null, null] };
  const outputs = run("global_observer_dispatch_guard", gated, flow, { msg: gated }).result;
  return { gated, outputs };
}
const evaAlert = { payload: { test_mode: false, observer_kind: "domain_alert",
  incident_key: "eva_private_transport_unconfirmed", mobile_notification: true },
alert: { title: "Entrega privada à Eva não confirmada", message: "x" } };
const evaRecovery = { payload: { test_mode: false, observer_kind: "node_recovery", persistent_incident_kind: "domain_alert",
  persistent_notification_operation: "dismiss", mobile_notification: false, incident_key: "eva_private_transport_unconfirmed" },
alert: { title: "Entrega privada à Eva confirmada", message: "y" } };
const guardianAlert = { payload: { test_mode: false, observer_kind: "action_required",
  incident_key: "host_memory_guardian_tab_host_memory_guardian_effect_error", persistent_notification_operation: "create",
  mobile_notification: true, reason: "stale_result" },
alert: { title: "Memória do servidor exige atenção", message: "z" } };

// Node error through the real normalize → mutate → alert chain.
function nodeError(flow, now, message, observerAlert) {
  const msg = { observer_now: now, error: { message, source: { id: "daily_update_kia_codex_read_complete",
    type: "function", name: "Código da leitura Codex" } },
  _global_observer: { flow_id: "daily_host_updates_tab", flow_label: "atualizacoes_diarias" } };
  if (observerAlert) msg.observer_alert = observerAlert;
  const normalized = run("global_observer_ingest", msg, flow).result;
  normalized._observer_event.now = now;
  const mutated = run("global_observer_error_mutate", normalized, flow).result;
  if (mutated._observer_event.notification_due !== true) return null;
  return run("global_observer_error_alert", mutated, flow).result;
}

{
  // 03/12 replay: offsite 04:01, Core 04:07–04:24, codex-cli 04:35–04:38, deps 04:39–04:41 UTC.
  const flow = setup();
  let state = tick(flow, at(0), [stage("offsite-backup", "running", at(0))]);
  assert.equal(state.window.active, true);
  assert.equal(state.window.opened_at, at(0));
  // Gap between stages is covered by the request marker and the settle period.
  state = tick(flow, at(4), [stage("offsite-backup", "idle", at(0), at(1.5)), stage("dietpi", "idle", at(2), at(3))]);
  assert.equal(state.window.reason, "settling");
  assert.equal(state.window.opened_at, at(0), "a janela contínua preserva a abertura");
  state = tick(flow, at(9), [stage("dietpi", "idle", at(2), at(3)), stage("home-assistant-core", "running", at(6))]);
  assert.equal(state.window.reason, "heavy_stage_busy");

  // 01:10 guardian stale result and 01:12 Eva transport: HA notice now, no push.
  let sent = deliver(flow, guardianAlert, at(9));
  assert.equal(sent.outputs[0], null, "guardião vencido na manutenção não acorda o morador");
  assert.equal(sent.outputs[1].payload.maintenance_deferred, true, "a notificação persistente continua imediata");
  sent = deliver(flow, evaAlert, at(11));
  assert.equal(sent.outputs[0], null);
  assert.ok(sent.outputs[1]);
  // 01:11:50 guardian recovered, 01:23:34 Eva transport recovered: both cancelled.
  sent = deliver(flow, { payload: { ...guardianAlert.payload, persistent_notification_operation: "dismiss", mobile_notification: false },
    alert: guardianAlert.alert }, at(10.8));
  assert.equal(sent.gated.payload.maintenance_deferral_cancelled, true);
  assert.equal(sent.outputs[0], null);
  sent = deliver(flow, evaRecovery, at(22.5));
  assert.equal(sent.gated.payload.maintenance_deferral_cancelled, true);

  // 01:24 Core failed with the producer's own diagnosis: real result, immediate push.
  const core = nodeError(flow, at(23), "host_update_stage_failed stage=home-assistant-core reason=unsupported_icloud_core_version",
    { title: "Atualização noturna: etapa Core falhou", message: "Motivo informado: unsupported_icloud_core_version." });
  assert.equal(core.payload.producer_diagnosis, true);
  sent = deliver(flow, core, at(23));
  assert.ok(sent.outputs[0], "falha real de etapa continua avisando imediatamente");
  assert.notEqual(sent.gated.payload.maintenance_deferred, true);

  // 01:37 passive status reads killed by SIGTERM while codex-cli runs.
  state = tick(flow, at(36), [stage("home-assistant-core", "idle", at(6), at(23)), stage("codex-cli", "running", at(34))]);
  assert.equal(state.window.active, true);
  const sigterm = "daily_update_bridge_exit_failed code=null reason=interrupted signal=SIGTERM";
  const first = nodeError(flow, at(36.3), sigterm);
  assert.equal(first.payload.failure_class, "interrupção");
  assert.match(first.alert.message, /terminou com interrupção/);
  sent = deliver(flow, first, at(36.3));
  assert.equal(sent.outputs[0], null, "leitura passiva interrompida não acorda o morador");
  assert.equal(sent.outputs[1].payload.maintenance_release, "on_recurrence");
  const errorState = flow.get("global_flow_observer_v1", "persistent").errors[first.payload.error_key];
  assert.equal(errorState.notified_at, undefined, "o dedupe não consome o lembrete de 6 h");
  const repeat = nodeError(flow, at(37.3), sigterm);
  assert.ok(repeat, "repetição continua visível ao observador");
  assert.equal(deliver(flow, repeat, at(37.3)).gated, null, "repetição na mesma janela não recria o aviso");

  // 01:38:19 Eva transport again, recovered at 01:38:49.
  assert.equal(deliver(flow, evaAlert, at(37.3)).outputs[0], null);
  deliver(flow, evaRecovery, at(37.8));

  // Deps finish 04:41:08; window closes after the 10 min settle with nothing to release.
  state = tick(flow, at(41), [stage("codex-cli", "idle", at(34), at(37.5)), stage("repository-dependency", "idle", at(38), at(40.1))]);
  assert.equal(state.window.active, true);
  state = tick(flow, at(50.5), [stage("repository-dependency", "idle", at(38), at(40.1))]);
  assert.equal(state.window.active, false);
  assert.deepEqual(state.released, [], "nada recuperado é liberado depois da janela");

  // The same transient error after the window is a real recurrence: push now.
  const after = nodeError(flow, at(52), sigterm);
  assert.ok(after, "recorrência após a janela vence o dedupe");
  assert.ok(deliver(flow, after, at(52)).outputs[0], "recorrência após a janela avisa");
}

{
  // An incident still active when the window ends is delivered once, then flows normally.
  const flow = setup();
  tick(flow, at(0), [stage("home-assistant-core", "running", at(0))]);
  tick(flow, at(5), [stage("home-assistant-core", "running", at(0))]);
  assert.equal(deliver(flow, guardianAlert, at(5)).outputs[0], null);
  let state = tick(flow, at(20), [stage("home-assistant-core", "idle", at(0), at(15))]);
  assert.equal(state.window.active, true);
  assert.deepEqual(state.released, []);
  state = tick(flow, at(26), [stage("home-assistant-core", "idle", at(0), at(15))]);
  assert.equal(state.released.length, 1);
  const released = deliver(flow, state.released[0], at(26));
  assert.ok(released.outputs[0], "condição ainda ativa ao fim da janela vai ao celular");
  assert.equal(released.outputs[0].payload.maintenance_released, true);
  // Only Home Assistant explains why the push came late.
  const explained = run("global_observer_mobile_copy", clone(released.outputs[0]), flow).result.alert;
  assert.match(explained.message, /retido durante a manutenção/);
  assert.equal(explained.translations["pt-BR"].mobile_message, "z");
  assert.deepEqual(tick(flow, at(27), []).released, [], "liberação ocorre uma única vez");
}

{
  // Fail-open: unknown, stale and over-long windows never mute the observer.
  const flow = setup();
  tick(flow, at(0), [stage("containers", "running", at(0))]);
  assert.equal(deliver(flow, evaAlert, at(0) + 121000).outputs[0] !== null, true, "fatos vencidos liberam o push");
  const unknown = run("global_observer_maintenance_classify",
    { observer_now: at(1), maintenance_facts: { version: 1, readable: false, observed_at: at(1), stages: [] } }, flow).result;
  assert.equal(unknown.maintenance_window.active, false);
  assert.equal(unknown.maintenance_window.reason, "facts_unknown");
  assert.ok(deliver(flow, evaAlert, at(1)).outputs[0]);
  // A stuck processing marker expires at the maximum duration.
  tick(flow, at(2), [stage("containers", "running", at(2))]);
  const stuck = tick(flow, at(2 + 181), [stage("containers", "running", at(2))]);
  assert.equal(stuck.window.active, false);
  assert.equal(stuck.window.reason, "max_duration_exceeded");
  assert.equal(tick(flow, at(2 + 200), [stage("containers", "running", at(2))]).window.active, false);
  assert.ok(deliver(flow, evaAlert, at(2 + 200)).outputs[0]);
  // Kinds outside the lifecycle contract and Eva-only audiences are untouched.
  tick(flow, at(500), [stage("dietpi", "running", at(500))]);
  const lighting = { payload: { observer_kind: "external_lighting_confirmation", incident_key: "l" }, alert: { title: "t", message: "m" } };
  assert.ok(deliver(flow, lighting, at(500)).outputs[0]);
  // A daily update code fault reaches Eva and, by the owner's choice, the HA panel without push.
  const [unclassified, ownerPanel] = [nodeError(flow, at(500), "TypeError: cannot read properties of undefined")[0]].flat();
  assert.equal(unclassified.payload.failure_class, "erro de execução");
  const routed = deliver(flow, unclassified, at(500)).outputs;
  assert.equal(routed[0], null);
  assert.equal(routed[1], null);
  assert.equal(routed[3].payload.incident_key, "nodered_technical_fault");
  const shown = deliver(flow, ownerPanel, at(500));
  assert.equal(shown.gated.payload.maintenance_deferred, undefined, "an HA-only notice is not held");
  assert.equal(shown.outputs[0], null, "no push during maintenance either");
  assert.equal(shown.outputs[1].alert.title, "Atualização diária: erro técnico");
  // Light daytime stages are not read at all.
  assert.doesNotMatch(node("global_observer_maintenance_read").func, /"tailscale"|"codex-models"|"eva-exposure"/);
}

{
  // Read-only adapter against the host's exact line format.
  const files = new Map([
    ["home-assistant-core-result", "host-update stage=home-assistant-core status=running request_id=r1 started_at=2026-12-03T04:07:02Z\n"],
    ["containers-result", "host-update stage=containers status=success request_id=r2 started_at=2026-12-03T04:25:01Z finished_at=2026-12-03T04:33:54Z stage=containers stage_exit=0\n"],
    ["codex-cli-requested", ""],
    ["repository-dependency-processing", ""],
  ]);
  const name = (file) => String(file).replace("/run/daily-update-trigger/", "");
  const enoent = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const fakeFs = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 0, O_NONBLOCK: 0 },
    lstatSync: (file) => { if (!files.has(name(file))) throw enoent(); return { isFile: () => true }; },
    openSync: (file) => { if (!files.has(name(file))) throw enoent(); return name(file); },
    fstatSync: (fd) => ({ isFile: () => true, size: files.get(fd).length }),
    readFileSync: (fd) => files.get(fd),
    closeSync: () => {},
  };
  const facts = run("global_observer_maintenance_read", {}, context(), { fs: fakeFs }).result.maintenance_facts;
  const byStage = Object.fromEntries(facts.stages.map((s) => [s.stage, s]));
  assert.equal(facts.readable, true);
  assert.equal(byStage["home-assistant-core"].state, "running");
  assert.equal(byStage["home-assistant-core"].started_at, Date.parse("2026-12-03T04:07:02Z"));
  assert.equal(byStage.containers.state, "idle");
  assert.equal(byStage.containers.finished_at, Date.parse("2026-12-03T04:33:54Z"));
  assert.equal(byStage["codex-cli"].state, "requested");
  assert.equal(byStage["repository-dependency"].state, "running");
  const denied = run("global_observer_maintenance_read", {}, context(),
    { fs: { ...fakeFs, lstatSync: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } } }).result;
  assert.equal(denied.maintenance_facts.readable, false);
  assert.equal(denied.maintenance_facts.reason, "EACCES");
}

{
  // Manual tests M1–M5 cross the real gate and guard to the dry-run, in __test state only.
  const flow = setup();
  const injected = (id) => {
    const msg = {};
    for (const prop of node(id).props) {
      if (prop.p === "payload" && !prop.v) continue;
      msg[prop.p] = prop.vt === "json" ? JSON.parse(prop.v) : prop.vt === "bool" ? prop.v === "true" : prop.v;
    }
    return msg;
  };
  const dryRun = (msg) => {
    const outputs = run("global_observer_dispatch_guard", msg, flow, { msg }).result;
    assert.equal(outputs[0], null);
    assert.equal(outputs[1], null);
    run("global_observer_dry_run_terminal", outputs[2], flow,
      { notificationTimingObservation: () => ({}) });
    return flow.get("global_flow_observer_last_dry_run_v1");
  };
  const busy = run("global_observer_maintenance_classify", injected("global_observer_maintenance_test_busy"), flow).result;
  assert.equal(busy.maintenance_window.active, true);
  const alert = injected("global_observer_maintenance_test_alert");
  const held = run("global_observer_maintenance_gate", alert, flow).result;
  assert.equal(dryRun(held).maintenance_context, "deferred");
  const idle = run("global_observer_maintenance_classify", injected("global_observer_maintenance_test_idle"), flow).result;
  const [released] = run("global_observer_maintenance_release", idle, flow).result;
  const passed = run("global_observer_maintenance_gate", released[0], flow).result;
  const receipt = dryRun(passed);
  assert.equal(receipt.maintenance_context, "released");
  assert.equal(receipt.simulated, true);
  assert.equal(receipt.dispatched, false);
  // M2 → M3 → M5 → M4 releases nothing.
  run("global_observer_maintenance_classify", injected("global_observer_maintenance_test_busy"), flow);
  run("global_observer_maintenance_gate", injected("global_observer_maintenance_test_alert"), flow);
  run("global_observer_maintenance_gate", injected("global_observer_maintenance_test_recovery"), flow);
  const end = run("global_observer_maintenance_classify", injected("global_observer_maintenance_test_idle"), flow).result;
  assert.equal(run("global_observer_maintenance_release", end, flow).result, null);
  // M1 → M6 holds only the push (dry-run) → M7 releases it at the synthetic morning.
  run("global_observer_maintenance_reset_state", {}, flow);
  const night = run("global_observer_maintenance_gate", injected("global_observer_maintenance_test_morning_failure"), flow).result;
  assert.equal(night.payload.maintenance_release, "morning");
  assert.equal(dryRun(night).maintenance_context, "deferred");
  const morning = run("global_observer_maintenance_classify", injected("global_observer_maintenance_test_morning"), flow).result;
  const [due] = run("global_observer_maintenance_release", morning, flow).result;
  assert.equal(due.length, 1);
  const late = run("global_observer_mobile_copy", clone(due[0]), flow).result.alert;
  assert.match(late.message, /retido durante a madrugada/);
  assert.doesNotMatch(late.translations["pt-BR"].mobile_message, /madrugada/);
  const morningReceipt = dryRun(run("global_observer_maintenance_gate", due[0], flow).result);
  assert.equal(morningReceipt.maintenance_context, "released");
  assert.equal(morningReceipt.dispatched, false);
  run("global_observer_maintenance_reset_state", {}, flow);
  assert.equal(flow.get("maintenance_window_v1__test"), undefined);
  for (const key of flow.values.keys()) {
    assert.ok(!key.startsWith("persistent:maintenance_window_v1") && !key.startsWith("persistent:maintenance_deferred_v1"),
      `TESTE gravou estado de produção: ${key}`);
  }
}

{
  // Non-urgent producer failure (services ready): HA notice now, phone push at 07:00 local.
  const flow = setup();
  for (const [topic, payload] of [["quiet_start_hour", 22], ["morning_release_hour", 7]]) {
    const [accepted] = run("global_observer_maintenance_policy_validate", { topic, payload }, flow).result;
    run("global_observer_maintenance_policy_store", accepted, flow);
  }
  const [, badHour] = run("global_observer_maintenance_policy_validate", { topic: "morning_release_hour", payload: 3 }, flow).result;
  assert.equal(badHour.maintenance_policy_rejection.preserved, true);
  tick(flow, at(6), [stage("home-assistant-core", "running", at(6))]);
  const diagnosis = { push_timing: "morning", title: "Atualização noturna: etapa Core falhou",
    message: "Motivo informado: unsupported_icloud_core_version. Prontidão dos serviços principais: ok." };
  const core = nodeError(flow, at(23), "host_update_stage_failed stage=home-assistant-core readiness=ok", diagnosis);
  assert.equal(core.payload.push_timing, "morning");
  let sent = deliver(flow, core, at(23));
  assert.equal(sent.outputs[0], null, "01:24: sem push de madrugada");
  assert.ok(sent.outputs[1], "notificação persistente do HA criada na hora");
  assert.equal(sent.gated.payload.maintenance_release, "morning");
  // The window ends at 01:40 but the morning entry waits for 07:00 local (10:00 UTC).
  let state = tick(flow, at(40), [stage("home-assistant-core", "idle", at(6), at(23))]);
  assert.equal(state.window.active, false);
  assert.deepEqual(state.released, []);
  assert.deepEqual(tick(flow, at(358), []).released, [], "06:59 ainda retido");
  state = tick(flow, at(359), []);
  assert.equal(state.released.length, 1, "07:00 entrega o push");
  sent = deliver(flow, state.released[0], at(359));
  assert.ok(sent.outputs[0], "push matinal entregue");
  assert.match(run("global_observer_mobile_copy", clone(sent.gated), flow).result.alert.message, /retido durante a madrugada/);
  assert.deepEqual(tick(flow, at(360), []).released, [], "uma entrega por incidente");

  // Degraded readiness keeps the push immediate, even at night.
  const urgent = nodeError(flow, at(24), "host_update_stage_failed stage=containers readiness=degraded:mqtt",
    { push_timing: "now", title: "Atualização noturna: etapa containers falhou", message: "Prontidão degradada (mqtt)." });
  assert.equal(urgent.payload.push_timing, undefined);
  assert.ok(deliver(flow, urgent, at(24)).outputs[0]);
  // Daytime (14:00 local) non-urgent failure is not held.
  const day = Date.parse("2026-12-03T17:00:00Z");
  const daytime = nodeError(flow, day, "host_update_stage_failed stage=dietpi readiness=ok",
    { push_timing: "morning", title: "Atualização: etapa DietPi falhou", message: "Prontidão ok." });
  assert.ok(deliver(flow, daytime, day).outputs[0]);
}


// Exercise the CCTV producer, maintenance gate and real dispatch guard together.
function camera(flow, event, ids, minute, target = "channels") {
  const now = at(minute);
  const copy = run("cctv_monitor_alert_copy", { cctv_alert: {
    target, event, now, test: false, first_since: at(0), since: at(0), recovered_at: now,
    labels: { "01": "Alpha", "02": "Beta" }, members: Object.fromEntries(ids.map(id => [id, at(0)]))
  } }, flow).result;
  return deliver(flow, copy, now).outputs;
}
function maintenance(flow) {
  tick(flow, at(0), [stage("home-assistant-core", "running", at(0))]);
}
function settle(flow) {
  tick(flow, at(20), [stage("home-assistant-core", "idle", at(0), at(15))]);
  return tick(flow, at(26), [stage("home-assistant-core", "idle", at(0), at(15))]).released;
}
for (const target of ["nvr", "channels"]) {
  const flow = setup();
  maintenance(flow);
  assert.equal(camera(flow, "open", ["01"], 0, target)[0], null);
  if (target === "channels") assert.equal(camera(flow, "changed", ["01", "02"], 0.5)[0], null);
  const closed = camera(flow, "closed", ["01"], 1, target);
  assert.equal(closed[0], null, "cancelled opening must not send a mobile recovery");
  assert.equal(closed[1].payload.persistent_notification_operation, "dismiss");
  assert.equal(settle(flow).length, 0);
}
{
  const flow = setup();
  maintenance(flow);
  camera(flow, "open", ["01", "02"], 0);
  const reduced = camera(flow, "shrunk", ["02"], 1);
  assert.equal(reduced[0], null);
  assert.ok(reduced[1]);
  const released = settle(flow);
  assert.equal(released.length, 1);
  const mobile = deliver(flow, released[0], at(26)).outputs[0];
  assert.equal(mobile.payload.maintenance_deferred_at, new Date(at(0)).toISOString());
  for (const copy of [mobile.alert, mobile.alert.translations.en]) {
    assert.match(copy.message, /Beta/);
    assert.doesNotMatch(copy.message, /Alpha/);
  }
  assert.ok(camera(flow, "closed", ["02"], 27)[0]);
}
{
  const flow = setup();
  assert.ok(camera(flow, "open", ["01"], -5)[0]);
  maintenance(flow);
  assert.equal(camera(flow, "changed", ["01", "02"], 0)[0], null);
  assert.ok(camera(flow, "closed", ["01", "02"], 1)[0], "a previous mobile opening still needs recovery");
  assert.equal(settle(flow).length, 0);
}
for (const close of [true, false]) {
  const flow = setup();
  maintenance(flow);
  assert.equal(camera(flow, "open", ["01"], 0)[0], null);
  assert.ok(camera(flow, "changed", ["01", "02"], 3)[0], "stale observations fail open");
  if (close) assert.ok(camera(flow, "closed", ["01", "02"], 4)[0]);
  assert.equal(settle(flow).length, 0, "do not send the obsolete opening");
}
console.log("Maintenance window observer replay passed.");

for (const reason of ["prolonged", "missing", "battery"]) {
  const flow = setup();
  maintenance(flow);
  for (const open of [true, false]) {
    const now = at(open ? 0 : 1);
    const copy = run("cctv_monitor_access_copy", {
      role: "pedestrian", reason, open, test:false, now, since:at(0)
    },flow).result;
    const [phone, persistent] = deliver(flow,copy,now).outputs;
    assert.equal(phone,null,"no recovery push for an opening held in maintenance");
    assert.equal(persistent.payload.persistent_notification_operation,open ? "create" : "dismiss");
  }
  assert.equal(settle(flow).length,0);
}
