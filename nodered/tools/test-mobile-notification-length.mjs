#!/usr/bin/env node
// Every phone notice fits the phone, in pt-BR and en (docs/NOTIFICACOES_PADRAO.md).
// Runs the real flow nodes of each producer with its longest plausible values and measures
// the text that the delivery node sends. --report lists every length without failing.
// affected-by: nodered/flows.json nodered/tools/functions/ nodered/tools/notification-format.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import jsonata from "jsonata";

const LIMIT = 240;
const REPORT = process.argv.includes("--report");
const flows = JSON.parse(fs.readFileSync(process.env.NOTIFICATION_LENGTH_TEST_FLOW ?? new URL("../flows.json", import.meta.url), "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const label = (node) => byId.get(node.z)?.label ?? node.z;
const NOW = Date.parse("2026-12-30T23:48:00Z"), DAY = 86400000;
const size = (text) => [...text].length;

class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [NOW])); }
  static now() { return NOW; }
}
const context = (values = {}) => ({ get: (key) => values[key], set: (key, value) => { values[key] = value; } });
function runFunction(node, msg, { flow = {}, global = {} } = {}) {
  const logs = [];
  const log = (text) => { logs.push(String(text)); };
  const out = vm.runInNewContext(`(function(){${node.func}\n})()`, { msg, Date: FixedDate, Intl, console,
    node: { status() {}, log, warn: log, error: log }, flow: context(flow), global: context(global),
    context: context({}), env: { get: () => "America/Sao_Paulo" }, RED: { util: { cloneMessage: structuredClone } } });
  return { out, logs };
}
async function runChange(node, msg) {
  for (const rule of node.rules) {
    const keys = rule.p.split(".");
    const parent = keys.slice(0, -1).reduce((value, key) => (value[key] ??= {}), msg);
    if (rule.t === "delete") { delete parent[keys.at(-1)]; continue; }
    parent[keys.at(-1)] = rule.tot === "jsonata" ? await jsonata(rule.to).evaluate(msg) : rule.tot === "json" ? JSON.parse(rule.to)
      : rule.tot === "msg" ? rule.to.split(".").reduce((value, key) => value?.[key], msg) : rule.tot === "bool" ? rule.to === "true" : rule.to;
  }
  return msg;
}
const firstMessage = (out) => [out].flat(3).find((item) => item && typeof item === "object");
// Run the listed nodes in order, as wired in the editor.
async function chain(ids, msg, contexts) {
  for (const id of ids) {
    const node = byId.get(id);
    assert.ok(node, `node ${id} is missing`);
    msg = node.type === "change" ? await runChange(node, msg) : firstMessage(runFunction(node, msg, contexts).out);
    assert.ok(msg, `${id} produced no message`);
  }
  return msg;
}
// Follow the single text path between two nodes, so a new copy step is measured too.
function path(from, to) {
  const ids = [];
  for (let id = from; id !== to;) {
    const node = byId.get(id);
    ids.push(id);
    assert.ok(ids.length < 9 && node?.wires?.[0]?.length, `no text path from ${from} to ${to}`);
    id = node.wires[0][0];
  }
  return ids;
}
const hubSteps = path("notification_hub_mobile_validate", "notification_hub_mobile_test_gate");

const cases = [], covered = new Set();
const add = (name, entry, run, must) => { covered.add(entry); cases.push({ name, entry, run, must }); };
async function deliver(adapters, msg) {
  msg = await chain(adapters, structuredClone(msg));
  const logs = [];
  for (const id of hubSteps) {
    const result = runFunction(byId.get(id), msg);
    logs.push(...result.logs);
    msg = firstMessage(result.out);
    assert.ok(msg?._notification_hub_formatted, "the hub refused the notice");
  }
  assert.equal(msg._notification_hub_formatted.translation_missing, false, "English text missing");
  const texts = {};
  const service = byId.get(msg.notification.profile === "actionable" ? "notification_hub_mobile_primary_actionable" : "notification_hub_mobile_primary_simple");
  for (const language of ["pt-BR", "en"]) {
    texts[language] = (await jsonata(service.data).evaluate({ ...msg, _notification_hub_language: language })).data.message;
  }
  return { texts, trimmed: logs.some((line) => line.startsWith("NOTIFICATION_MOBILE_TRIMMED")) };
}
const direct = (name, adapters, build, must) => add(name, adapters.at(-1), async () => [await deliver(adapters, await build())], must);

// Notices that go through the global observer: immediate, held for the morning, held by maintenance.
const copySteps = path("global_observer_operational_copy", "global_observer_dispatch_guard");
const RETENTION = /retid[ao]|madrugada|manutenção noturna|held (overnight|during)/i;
async function observe(message) {
  const results = [];
  const dismiss = message.payload.persistent_notification_operation === "dismiss";
  for (const mode of dismiss ? ["now"] : ["now", "morning", "maintenance"]) {
    let msg = structuredClone(message);
    if (mode !== "now") {
      const entry = { deferred_at: NOW - 3 * 3600000, payload: msg.payload, alert: msg.alert, ...(mode === "morning" ? { release_at: NOW - 1 } : {}) };
      const released = runFunction(byId.get("global_observer_maintenance_release"), { observer_now: NOW, maintenance_window: { active: false } },
        { flow: { maintenance_deferred_v1: { entries: { one: entry } } } });
      msg = structuredClone(firstMessage(released.out));
    }
    msg = await chain(copySteps, msg);
    const [phone, panelCopy] = runFunction(byId.get("global_observer_dispatch_guard"), msg).out;
    assert.ok(phone, "this notice never reaches the phone");
    const result = await deliver(["global_observer_notify_primary"], phone);
    result.held = mode !== "now";
    if (!dismiss) {
      // Home Assistant keeps the full text, including why the push came late.
      const panel = await chain(["global_observer_notify_persistent", "notification_hub_persistent_validate"], structuredClone(panelCopy));
      result.panel = { "pt-BR": panel._notification_hub_formatted["pt-BR"].message, en: panel._notification_hub_formatted.en.message };
    }
    results.push(result);
  }
  return results;
}
const observed = (name, entry, build, must) => add(name, entry, async () => observe(await build()), must);
const node = async (id, msg, contexts) => structuredClone(await chain([id], msg, contexts));

// --- Observer: failures seen by the monitor itself.
const pushable = flows.filter((item) => ["function", "change", "exec", "api-call-service", "link call", "mqtt out", "file"].includes(item.type) && item.name);
const longest = [...pushable].sort((a, b) => size(b.name) + 2 * size(label(b)) - size(a.name) - 2 * size(label(a)))[0];
const errorAlert = (source, extra = {}, classification = "indisponibilidade", firstSeen = NOW) => node("global_observer_error_alert", {
  ...extra, _observer_event: { test_mode: false, now: NOW, flow_id: source.z, flow_label: label(source), source_id: source.id, source_name: source.name,
    classification, key: "k", policy: { reminder_hours: 48 }, state_key: "s", store: "persistent",
    state: { errors: { k: { first_seen_at: firstSeen } } } } });
const errorEntry = "global_observer_alert_to_dispatch_out";
observed("Falha em fluxo, nó de nome mais longo", errorEntry, () => errorAlert(longest), [/Onde olhar|O que fazer/, /Where to look|What to do/]);
const evaTab = [...pushable].filter((item) => item.z === "daily_host_updates_tab").sort((a, b) => size(b.name) - size(a.name))[0];
observed("Falha técnica escalada ao proprietário após 24 h", errorEntry, () => errorAlert(evaTab, {}, "erro de execução", NOW - 2 * DAY));
for (const role of ["primary", "secondary"]) observed(`iCloud ${role}`, errorEntry, () => errorAlert(byId.get(`people_visual_${role}_icloud_update`)));
for (const kind of ["node", "home_assistant", "mqtt"]) observed(`Nó indisponível: ${kind}`, errorEntry, () => node("global_observer_evaluate_alert", {
  observer_now: NOW, _observer_evaluation: { kind, key: "k", first_seen_at: NOW, policy: { status_confirm_seconds: 3600 },
    sources: [{ source_name: longest.name, flow_label: label(longest) }] } }));
for (const [domain, state, optional] of [["raspberry_pi_power_supply_checker", "migration_error"], ["home_connect_alexa_media", "setup_error", false],
  ["smlight", "setup_retry"], ["ipp", "setup_error"], ["ipp", "setup_retry"]]) {
  for (const reminder of [false, true]) observed(`Integração ${domain} ${state}${optional ? " opcional" : ""}${reminder ? " lembrete" : ""}`, "global_observer_integration_alert_out", async () => {
    const entry = { entry_id: "e", domain, state, failing: true, disabled: false, optional: optional === true, availability_reason: "r" };
    const first = NOW - 47 * DAY - 23 * 3600000 - 59 * 60000;
    return node("global_observer_integration_lifecycle", { payload: {}, _integration_monitor_snapshot: { version: 2, entries: [entry], status: {} } }, { flow: {
      global_observer_policy_v1: { version: 1, complete: true, status_confirm_seconds: 60, reminder_hours: 48 },
      global_flow_observer_integrations_v1: { version: 1, incidents: { e: { entry_id: "e", domain, first_seen_at: first, notified_at: reminder ? NOW - 9 * DAY : null, availability_reason: "r" } } } } });
  });
}
const longSource = "notificacoes_chegadas_residentes";
for (const channel of ["mobile", "persistent"]) observed(`Hub ${channel} falhou`, `notification_hub_${channel}_observer_out`, async () =>
  structuredClone(runFunction(byId.get(`notification_hub_${channel}_failure`), { _notification_hub_channel: channel, notification: { source: longSource }, payload: "x" }).out[1]));
observed("Hub Alexa falhou", "notification_hub_alexa_observer_out", async () =>
  structuredClone(runFunction(byId.get("notification_hub_alexa_failure"), { _notification_hub_channel: "alexa", notification: { source: longSource }, payload: "x" }).out[1]));
for (const reason of ["binding_missing", "notify_service_missing", "speaker_unavailable"]) observed(`Alexa: ${reason}`, "notification_hub_alexa_probe_observer_out", () =>
  node("notification_hub_alexa_probe_incident", { alexa_probe: { state: "offline", reason } },
    { flow: { alexa_connector_sample_v1: { reason, observed_at: NOW - 60000, first_seen_at: NOW - 60000 } } }));
observed("Entrega privada à Eva sem confirmação", "global_observer_eva_private_failure_out", async () => {
  const func = byId.get("global_observer_eva_private_failure").func;
  const alert = vm.runInNewContext(`(${/msg\.alert=(\{title:'Entrega privada à Eva não confirmada'[^}]*\})/.exec(func)[1]})`);
  return { payload: { observer_kind: "domain_alert", incident_key: "eva_private_transport_unconfirmed" }, alert: { ...alert } };
});
add("Erro interno do monitor", "global_observer_internal_mobile_in", async () => {
  const results = [];
  for (const errorMessage of ["Cannot read properties of null (reading 'policy') ".repeat(5).slice(0, 240), "eva_export_contract: action_required_with_long_name", "eva_delivery_test_contract"]) {
    const msg = await node("global_observer_internal_copy", { _observer_internal_notice: { sourceName: "Preservar causa, stack e retorno; remover credenciais e contexto", errorMessage, reminderHours: 48 } });
    const steps = path("global_observer_internal_copy", "global_observer_internal_mobile_out").slice(1);
    results.push(await deliver([...steps, "global_observer_notify_primary"], msg));
  }
  return results;
});

// --- Observer: nightly updates.
const REASON = "compatibility_probe_unsupported_icloud_core"; // longer than every code used today
const daily = [["", "dietpi"], ["core_", "home-assistant-core"], ["containers_", "containers"], ["codex_cli_", "codex-cli"], ["eva_exposure_", "eva-exposure"],
  ["codex_models_", "codex-models"], ["tailscale_", "tailscale"], ["vault_", "raspberry-vault"]];
for (const [prefix, stage] of daily) for (const status of ["failed", "unavailable"]) for (const readiness of ["ok", "unknown", "degraded:home-assistant,nodered,mosquitto,zigbee2mqtt"]) for (const rollback of ["verified", "unconfirmed", ""]) {
  if (rollback && !["tailscale", "raspberry-vault"].includes(stage)) continue;
  if (readiness !== "ok" && !["dietpi", "home-assistant-core", "containers", "codex-cli"].includes(stage)) continue;
  const name = `Atualização ${stage} ${status} ${readiness.split(":")[0]} ${rollback}`.trim();
  const build = () => {
    const parser = byId.get(`daily_update_${prefix}parse_result`);
    const msg = { payload: `host-update stage=${stage} status=${status} request_id=20261230T040000Z-1 to=1.112.13 failure_stage=nodered-docker-cli-repin stage_exit=1 reason=${REASON} readiness=${readiness}${rollback ? " rollback=" + rollback : ""} mode=production` };
    runFunction(parser, msg);
    assert.ok(msg.observer_alert, `${stage} raised no alert`);
    return errorAlert(parser, structuredClone({ observer_alert: msg.observer_alert }), "erro de execução");
  };
  if (stage === "codex-cli" && readiness === "ok") {
    add(name, errorEntry, async () => {
      const message = await chain(copySteps, await build());
      const [phone, panel, dryRun, eva] = runFunction(byId.get("global_observer_dispatch_guard"), message).out;
      assert.deepEqual([phone, panel, dryRun], [null, null, null]);
      assert.equal(eva?.payload?.notification_audience, "eva_private");
      return [];
    });
  } else {
    observed(name, errorEntry, build, [/Motivo: |Motivo informado: |motivo/i, /Reason: /]);
  }
}
for (const check of ["offsite", "dietpi", "core", "containers", "codex_cli"]) observed(`Recibo incompleto: ${check}`, errorEntry, () => {
  const checker = byId.get(`daily_update_check_${check}_check`);
  const literal = checker.func.slice(checker.func.indexOf("msg.observer_alert=") + "msg.observer_alert=".length, checker.func.indexOf('    node.error("daily_update_component'));
  return errorAlert(checker, { observer_alert: structuredClone(vm.runInNewContext(`(${literal.trim().replace(/;$/, "")})`)) }, "erro de execução");
});
const hourly = (func, name) => { const start = func.indexOf(name); return func.slice(start, func.indexOf("\n}\n", start) + 3); };
for (const [scope, platform, shared] of [["host", "linux", false], ["device", "other", false], ["device", "android", false], ["device", "ios", false], ["device", "ios", true]]) for (const days of [-3, 0, 1, 29]) {
  observed(`Chave VPN ${scope} ${platform}${shared ? " compartilhada" : ""} ${days} d`, "daily_update_vpn_key_alert_out", async () => {
    const func = byId.get("daily_update_vpn_key_evaluate").func, expiresAt = NOW + days * DAY + 3600000, entry = { scope, platform, shared };
    const text = vm.runInNewContext(`const DAY=86400000,now=${NOW};${hourly(func, "function dateText")}${/const PLATFORM = \{[\s\S]*?\};/.exec(func)[0]}${hourly(func, "function describe")}describe(${JSON.stringify(entry)},${expiresAt})`, { Date });
    return { payload: { observer_kind: "domain_alert" }, alert: { title: text.title, message: text.message,
      ...(text.translations ? { translations: structuredClone(text.translations) } : {}), copy_kind: "vpn_key_expiry", copy_facts: { now: NOW, expiresAt, ...entry } } };
  });
}
for (const reason of ["connect_timeout", "transport_timeout", "dns_resolution_failed", "connection_failed", "tls_verification_failed", "audit_failed_unclassified", "invalid_request"]) observed(`Auditoria Kia: ${reason}`, "daily_update_kia_audit_alert_out", async () => {
  const func = byId.get("daily_update_kia_parse_result").func;
  const reasons = vm.runInNewContext(`(${/const reasons = (\{[\s\S]*?\});/.exec(func)[1]})`);
  const body = /alert: (\{\s*copy_kind: "kia_audit_failed"[\s\S]*?\n        \})/.exec(func)[1];
  return { payload: { observer_kind: "domain_alert" }, alert: structuredClone(vm.runInNewContext(`(${body})`, { reasons, reason, status: "unavailable" })) };
});
observed("Coordenador sem confirmação", "daily_update_coordinator_alert_out", () => node("daily_update_coordinator_result",
  { payload: { schema_version: 1, events: [{ id: "a", at: NOW, status: "failed", reason: "x" }] } }));
for (const key of ["inactive", "multiple", "unverified", "band"]) observed(`Inscrição da Eva: ${key}`, "daily_update_coordinator_alert_out", async () => {
  const func = byId.get("daily_update_eva_exposure_lease_evaluate").func;
  const copy = vm.runInNewContext(`(function(){const key=${JSON.stringify(key)},daysLeft=29,report={active:12,expires_at:${NOW + 29 * DAY}};${func.slice(func.indexOf("let copy;"), func.indexOf("const mark = "))}return copy;})()`, { Date });
  return { payload: { observer_kind: "domain_alert" }, alert: { severity: copy.severity, title: copy.pt[0], message: copy.pt[1], translations: { en: { title: copy.en[0], message: copy.en[1] } } } };
});
for (const [action, item] of [["hacs", { entity_id: "update.raspberry_pi_power_supply_checker_update" }], ["unknown", { entity_id: "update.raspberry_pi_power_supply_checker_update" }],
  ["firmware", { entity_id: "update.refletor_portao_carros_firmware" }], ["dependency", { package: "node-red-contrib-home-assistant-websocket" }]]) {
  observed(`Atualização exige ação: ${action}`, "operations_daily_alert_out", () =>
    chain([`operations_daily_${action}`, "operations_daily_adapt", "operations_daily_copy", "operations_daily_lifecycle"], { payload: item }).then(structuredClone));
}
for (const payload of [{ reason: "stale_result", available_mib: 12345 }, { status: "cleanup_partial", reason: "temporary_process_scan_unavailable" }, null]) {
  observed(`Guardião de memória: ${payload?.reason ?? "pressão"}`, "operations_memory_alert_out", () =>
    chain([payload ? "operations_memory_failure" : "operations_memory_pressure", "operations_memory_adapt", "operations_memory_copy", "operations_memory_lifecycle"],
      { payload: payload ?? {}, guardian_result_age_seconds: 47 * 86400 + 86340 }).then(structuredClone));
}
for (const kind of ["falha", "indisponível", "parado"]) observed(`Revisão documental: ${kind}`, "weekly_docs_review_alert_out", () =>
  node("weekly_docs_review_track_status", { payload: kind }, { flow: { weekly_docs_review_notification_migration_v2: true } }));
for (const last_reason of ["codex_auth_stale", "provider_usage_limit", "agent_incomplete", "timeout", "unapproved_paths", "validation_failed", "um_codigo_novo_com_ate_quarenta_e_oito_letras_x"]) {
  observed(`Revisão documental falhou: ${last_reason}`, "weekly_docs_review_alert_out", () => node("weekly_docs_review_track_status", { payload: "aguardando",
    data: { attributes: { last_result: "failed", last_started: "2026-12-30T10:00:00Z", last_finished: "2026-12-30T11:00:00Z", last_reason } } },
  { flow: { weekly_docs_review_notification_migration_v2: true } }));
}

// --- Observer: host, network, cameras, lighting, car.
for (const key of ["resource_storage_capacity", "service_home_assistant", "observation_host_report"]) observed(`Host escalado: ${key}`, "host_obs_eva_return_out", async () => {
  const payload = { incident_key: key, host_role: "native_systemd_procmon" };
  const first = await node("host_obs_notification_copy", { payload });
  return node("host_obs_eva_escalate", { payload: { ...payload, owner_escalation: true }, alert: first.alert });
});
observed("Acesso remoto indisponível", "internet_remote_access_alert_out", () => node("internet_remote_alert_build", { remote_access_state: { reason: "ssh_unavailable" } }));
for (const zg_alert_copy of ["network", "backup", "maintenance"]) observed(`Recuperação Zigbee: ${zg_alert_copy}`, "zg_guard_alert_out", async () =>
  ({ payload: { observer_kind: "domain_alert" }, ...await node("zg_alert_catalog", { zg_alert_copy, observer_alert: {} }) }));
const cameras = { "01": "Portão dos carros", "02": "Entrada de pedestres", "03": "Corredor lateral", "04": "Varanda da frente", "05": "Garagem coberta", "06": "Quintal dos fundos", "07": "Área de serviço", "08": "Jardim da piscina" };
for (const [target, count] of [["nvr", 0], ["probe", 0], ["channels", 1], ["channels", 2], ["channels", 8]]) for (const event of ["open", "closed"]) {
  if (target === "probe" && event === "closed") continue; // no push
  observed(`CFTV ${target}${count || ""} ${event}`, "cctv_monitor_alert_out", () => node("cctv_monitor_alert_copy", { cctv_alert: { target, event, since: NOW - 47 * DAY - 86340000, first_since: NOW - 47 * DAY,
    recovered_at: NOW, now: NOW, labels: cameras, members: Object.fromEntries(Object.keys(cameras).slice(0, count).map((id) => [id, 1])) } }));
}
for (const role of ["garage", "pedestrian", "office"]) for (const reason of ["prolonged", "missing", "battery"]) for (const open of [true, false]) {
  observed(`Acesso ${role} ${reason} ${open}`, "cctv_monitor_access_notify", () => node("cctv_monitor_access_copy", { role, reason, open, now: NOW, since: NOW }));
}
const LIGHTS = { lampada_varanda: "varanda", lampadas_garagem: "garagem", refletores_jardim: "jardim", abajour_sala_de_estar: "abajur" };
for (const kind of ["failure", "entered", "returned", "confirmed"]) for (const id of Object.keys(LIGHTS)) {
  observed(`Lâmpada ${id} ${kind}`, "external_confirmation_target_alert_out", () => node("external_confirmation_target_alert_catalog",
    { payload: {}, alert: {}, external_target_notice: { id, label: LIGHTS[id], kind, code: "mac_channel_access_failure" } }));
}
for (const expected of ["on", "off"]) observed(`Iluminação externa: quatro luzes diferentes de ${expected}`, "external_confirmation_incident_out", async () => {
  const issued = NOW - 60000, pending = { version: 2, operation_id: "op", expected, issued_at: issued, verify_after: issued + 1, expires_at: NOW + 60000, runtime_epoch: "epoch" };
  const observations = Object.fromEntries(Object.keys(LIGHTS).map((id) => [id, { state: expected === "on" ? "off" : "on", observed_at: new Date(NOW - 1000).toISOString() }]));
  const out = runFunction(byId.get("ext_build_alexa_message"), { payload: { observations }, expected_state: expected, external_operation_id: "op", external_issued_at: issued,
    external_verify_after: issued + 1, external_expires_at: NOW + 60000 }, { flow: { external_pending_v1: pending, external_confirmation_epoch_v2: "epoch" } }).out;
  return node("external_confirmation_incident_catalog", structuredClone(out[1]));
});
for (const [scheduled, name] of [["", "schedule_missing"], ["2026-12-30", "probe_missing"]]) observed(`Vigia do lembrete: ${name}`, "vehicle_lock_reminder_watch_alert", async () =>
  structuredClone(runFunction(byId.get("vehicle_lock_reminder_watch"), { test_mode: false, start: "20:00", end: "05:00", deadline: "20:10", limit_ms: 1 },
    { global: { vehicle_lock_schedule_night: scheduled } }).out[1]));
for (const error of ["odometer_decreased", "odometer_stale", "statistics_unavailable", "calculation_inconsistent"]) observed(`Quilometragem: ${error}`, "vehicle_mileage_alert_out", async () => {
  const old = NOW - 20 * DAY;
  const mileage = { now: NOW, test: false, periods: { tz: "America/Sao_Paulo" }, policy: { stale_hours: 1, decrease_confirm_minutes: 1, statistics_confirm_minutes: 1, inconsistent_confirm_minutes: 1 },
    state: { latest_report_at: error === "odometer_stale" ? old : NOW, ...(error === "odometer_decreased" ? { decrease: { since: old, value: 153152.6, highest: 153164.7 } } : {}) },
    stats_health: error === "statistics_unavailable" ? { fail_since: old } : {}, result: { odometer_km: 153152.6, inconsistent: error === "calculation_inconsistent" } };
  return structuredClone(runFunction(byId.get("vehicle_mileage_lifecycle"), { mileage }, { flow: { vehicle_mileage_incident_v1: { inconsistent_since: old } } }).out[1][0]);
});
covered.add("vehicle_lock_reminder_watch_alert");
if (byId.has("energy_meter_alert")) observed("Medidor de energia parado", "energy_meter_alert_out", () =>
  node("energy_meter_alert", { payload: { test_mode: false, transition: "open", last_report_at: NOW } }));

// --- Producers that call the mobile hub directly.
for (const reason of ["network_unavailable", "authentication_or_access", "remote_diverged", "validation_node_red_layout", "validation_failed", "security_scan_failed", "remote_operation_failed", "unknown_failure"]) {
  direct(`Backup Git: ${reason}`, ["git_backup_notify_primary"], () => chain(["git_backup_alert_build"], { payload: { reason } }));
}
direct("Backup Git: ponte", ["git_backup_notify_primary"], () => chain(["git_backup_bridge_notice"], {}));
direct("Iluminação externa: ligar agora?", ["ext_send_recovery_mobile"], () => chain(["external_visual_recovery_catalog"], { notification_tag: "t", confirm_action: "a", cancel_action: "b" }));
for (const action of ["arm", "disarm"]) for (const refused of [true, false]) for (const last of [true, false]) {
  direct(`Alarme ${action} ${refused} ${last}`, ["alarm_alert_mobile_prepare"], () => chain(["alarm_alert_catalog"], { alarm_alert: { event: "failure", action, refused, last, attempt: 99, started: NOW, retry_seconds: 300 } }));
}
direct("Alarme resolvido", ["alarm_alert_mobile_prepare"], () => chain(["alarm_alert_catalog"], { alarm_alert: { event: "resolved", action: "disarm", accepted_at: NOW, started: NOW } }));
for (const start_source of ["temperature_threshold", "temperature_peak", "firmware_thermal_limit", "startup_reconciliation"]) {
  direct(`Resfriamento iniciado: ${start_source}`, ["rpi_emergency_cooling_push_primary"], () => chain(["rpi_cooling_notice_started"], { start_source, trigger_temperature: 84.75 }), [/O que fazer/, /What to do/]);
}
for (const stop_source of ["temperature_window", "thermal_limit_window", "startup_reconciliation", "start_cancelled"]) for (const extra of [{ release_partial: true, restore: { state: "off" } }, { release_partial: true, restore: { state: "fan_only" } },
  { left_off: true, restore: { state: "off" } }, { restore: { state: "off" } }, { restore: { state: "heat_cool", temperature: 23.5, fan_mode: "medium_high" } }, { restore: { state: "cool", temperature: 23.5, fan_mode: "medium_high" }, restore_fallback: true }]) {
  direct(`Resfriamento encerrado: ${stop_source} ${JSON.stringify(extra).slice(0, 60)}`, ["a240a1bb42481943"], () => chain(["rpi_cooling_notice_recovered"], { stop_source, trigger_temperature: 61.25, ...extra }));
}
const storage = (kind, extra = {}) => ({ storage: { alert_kind: kind, used: 97.4, free: 1023.9, severity: "critical", growth24h: 12.3, growth7d: 45.6, growth_cause: "snapshots manuais do Home Assistant", growth_cause_bytes: 123.4 * 1073741824, ...extra } });
for (const kind of ["recovery", "capacity", "trend"]) for (const bytes of [undefined, 123456.7 * 1048576]) direct(`Armazenamento ${kind}${bytes ? " com revisão" : ""}`, ["storage_notify"], async () => {
  const built = await chain(["storage_visual_alert_build"], storage(kind));
  return chain(["storage_visual_notification_prepare"], { payload: built.storage.alert_payload, notificationAck: { id: "x", at: NOW }, storage_external_review_bytes: bytes });
});
for (const kind of ["collection_error", "collection_recovery", "maintenance_error"]) direct(`Armazenamento ${kind}`, ["storage_notify"], () =>
  chain(["storage_visual_notification_catalog", "storage_visual_notification_prepare"], { payload: {}, storage_notification_kind: kind, storage_notification_facts: { retries: 12, code: 137 }, notificationAck: { id: kind, at: NOW } }));
for (const failureClass of ["authentication", "timeout", "provider_backoff", "api_error", "integration_unavailable"]) for (const source of ["Atualizar viagens do dia após chegada", "Forçar refresh do vehicle_primary"]) {
  direct(`Carro sem atualização: ${failureClass}`, ["vehicle_primary_refresh_notify_primary_v1"], () => chain(["vehicle_visual_refresh_notification_catalog"],
    { notification: {}, vehicle_refresh_notice: { failureClass, failedEndpoint: "public_bindings.call (viagens do dia)", source, tripRefreshFailure: true } }));
}
const REMOTE_REASON = "The vehicle did not accept the request because the ignition is on or a door is open.";
for (const command of ["unlock", "lock", "climate_on", "climate_off", "hazard_lights_and_horn"]) for (const blockers of [[], ["front_left_door"], ["front_left_door", "front_right_door", "back_left_door", "back_right_door", "trunk", "engine", "lock"]]) for (const reason of ["", REMOTE_REASON]) {
  direct(`Comando do carro ${command} ${blockers.length} ${Boolean(reason)}`, ["vehicle_primary_remote_command_notify_primary_v1"], () => chain(["vehicle_visual_command_notification_catalog"],
    { notification: {}, vehicle_command_notice: { command, climate: command.startsWith("climate"), confirmed: false, reason, blockers, telemetryAgeMinutes: 2 * 1440 + 1439 } }), [/Não foi possível/, /command|could not/i]);
}
for (const command of ["climate_on", "climate_off"]) direct(`Comando do carro confirmado ${command}`, ["vehicle_primary_remote_command_notify_primary_v1"], () =>
  chain(["vehicle_visual_command_notification_catalog"], { vehicle_command_notice: { command, climate: true, confirmed: true } }));
for (const reason of ["authentication_required", "backend_stopped", "backend_unavailable", "status_command_failed", "status_timeout", "invalid_status", "vpn_not_detected", "telemetry_stale", "not_online"]) for (const dismiss_id of [undefined, "x"]) for (const [role, label] of [["vpn_primary", "Tailscale"], ["vpn_backup", "ZeroTier"]]) {
  direct(`VPN ${label} ${reason} ${dismiss_id ? "recuperada" : ""}`, ["vpn_monitor_notify_dispatch", "vpn_monitor_notify_dispatch__mobile_prepare"], () =>
    chain(["vpn_monitor_notification_catalog"], { vpn: { role, current: { label }, failure_reason: reason }, policy: { failure_confirm_s: 3600, recovery_confirm_s: 3600 }, notification: { dismiss_id } }));
}
for (const adapter of ["3b95712a74512929", "370622ddaaf3fcab"]) direct("Alarme: confirmar desarme", [adapter], () => chain(["alarm_arrival_notification_catalog"], { arrival_source: "Residente Com Nome Composto", notification_tag: "t",
  confirm_action: "a", confirm_action_title: "a", cancel_action: "b", cancel_action_title: "b" }));
for (const kind of ["critical", "forecast_critical", "forecast_warning", "recovery", "usage_warning", "cache_low", "credits_low", "daily"]) direct(`Codex ${kind}`, ["codex_alert_push"], () =>
  chain(["codex_build_alert"], { decision: { kind }, policy: { minimum_cache_percent: 75 }, snapshot: { values: Object.fromEntries(["limite_usado", "limite_disponivel", "ritmo_do_limite", "uso_projetado_no_reset", "folga_projetada_no_reset", "eficiencia_de_cache", "creditos_extras"].map((key) => ["sensor.codex_" + key, "1234,56"])) } }));
const DEVICE = "Refletor do jardim perto da piscina";
for (const tuya_event of ["down", "reminder", "recovery"]) direct(`Tuya ${tuya_event}`, ["tuya_notify_effect", "tuya_notify_effect__mobile_prepare"], () =>
  chain(["tuya_device_notification_build"], { tuya_event, tuya_now: NOW, tuya_device: { name: DEVICE, notification_key: "k" }, policy: { failure_confirmation_s: 3600, reminder_interval_h: 168, recovery_confirmation_s: 3600 } }));
for (const pending of [false, true]) for (const adapter of ["2818bf202b397612", "light_notify_on_secondary"]) direct(`Refletor ligado ${pending}`, [adapter], () =>
  chain(["security_visual_notification_catalog"], { _light_availability: { output: 0 }, payload: { actuator_confirmation_pending: pending } }));
for (const reflector_error of ["entidade Zigbee unavailable", "estado físico do refletor está stale", "estado físico não reconciliado"]) for (const adapter of ["04007cc1732f60c9", "light_notify_unavailable_secondary"]) {
  direct(`Refletor com erro: ${reflector_error}`, [adapter], () => chain(["security_visual_notification_catalog"], { _light_availability: { output: 1 }, payload: { reflector_error } }));
}
for (const adapter of ["resident_notifications_notify_primary", "resident_notifications_notify_secondary"]) for (const arrival_stage of ["home", "near"]) for (const notification_key of ["x", "x:short"]) {
  direct(`Chegada ${arrival_stage}`, [adapter], () => chain(["resident_notifications_message_build"], { resident_source: "resident_primary", arrival_stage, notification_key, _location_test: false },
    { global: { publicBindings: { roles: { resident_primary: { source_alias: "residente_com_nome_composto" } } } } }));
}
covered.add("resident_notifications_test_notify_secondary"); // fixed TESTE text, checked with the hub contract
for (const target of ["", "_secondary"]) {
  direct("Internet caiu", ["internet_notify_down", `internet_notify_down__mobile${target}_prepare`], () => chain(["internet_notification_build"], { internet_event: "down", internet_targets_total: 12, policy: { required_responses: 12, failure_cycles: 60 } }));
  direct("Internet voltou", ["internet_notify_recovery", `internet_notify_recovery__mobile${target}_prepare`], () => chain(["internet_notification_build"], { internet_event: "recovery", internet_state: { last_outage_duration_s: 47 * 86400 + 86340 }, policy: {} }));
}
const zigbee = ["zigbee_notify_effect", "zigbee_notify_effect__mobile_prepare"];
for (const zigbee_event of ["network_failure", "network_reminder", "network_recovery"]) for (const kind of ["bridge", "observation"]) for (const loss of [true, false]) direct(`Zigbee ${zigbee_event} ${kind}`, zigbee, () =>
  chain(["zigbee_network_notification_build"], { zigbee_event, zigbee_state: { kind, loss, incident_id: "zbn-20261230-234800-001" }, collection_restored: loss, zigbee_now_iso: new Date(NOW).toISOString(), policy: { recovery_confirmation_s: 3600 } }));
for (const zigbee_component_event of ["down", "recovery", "reminder"]) for (const code of ["sinal", "energia", "misto", "indefinido"]) direct(`Zigbee componente ${zigbee_component_event} ${code}`, zigbee, () =>
  chain(["zigbee_component_notification_build", "zigbee_component_diagnosis_text"], { zigbee_component: DEVICE, zigbee_component_key: "k", zigbee_component_event, zigbee_now: NOW, policy: { reminder_interval_h: 168 },
    zigbee_component_route_context: { state: "pending" }, zigbee_component_diagnosis: { code, outages_24h: 99, silent: 99, rebooted: 99 } }));
for (const zigbee_route_event of ["route_failure", "route_recovery_failed", "route_recovery"]) direct(`Zigbee ${zigbee_route_event}`, zigbee, () =>
  chain(["zigbee_route_notification_build", "zigbee_route_diagnosis_text"], { zigbee_route_event, zigbee_route_device: DEVICE, zigbee_route_key: "k", zigbee_route_now: NOW, policy: { route_recovery_max_attempts: 10, route_stability_s: 3600 },
    zigbee_route_current: { attempts: 10, last_error: "MAC_CHANNEL_ACCESS_FAILURE", path_evidence: { via_names: ["Botão da varanda", "Lâmpadas da garagem", "Refletores do jardim"] }, configure_targets: [DEVICE], configure_index: 0 } }));
const vault = ["vault_monitor_notify_dispatch", "vault_monitor_notify_dispatch__mobile_prepare"];
for (const [key, reasons] of Object.entries({ report: ["stale"], broker: ["inactive", "deactivating", "unknown"], edge: ["unknown"], tunnel: ["unknown"], rotation: ["99"],
  session: ["locked", "session_expired", "unauthenticated", "paused_home_assistant", "paused_chatgpt", "paused_claude", "paused_owner"] })) for (const reason of reasons) for (const dismiss_id of [undefined, "x"]) {
  direct(`Cofre ${key} ${reason} ${dismiss_id ? "resolvido" : ""}`, vault, () => chain(["vault_monitor_notification_catalog"], { vault: { key, reason }, policy: { report_stale_s: 3600, failure_confirm_s: 3600 }, notification: { dismiss_id } }));
}
direct("Baterias da semana", ["battery_weekly_notice_catalog"], async () => ({ _battery_weekly: { test_mode: false }, _battery_weekly_issues: ["gate_button", "ir_controller", "vacuum", "car_12v", "car_key"].map((key) => ({ key, kind: "missing", since: "29/12/2026" })) }));
direct("Carro destravado", ["vehicle_lock_reminder_notice"], async () => ({ test_mode: false, reminder_token: "T" }));

// --- Coverage: a new route to the phone needs a case here.
const NO_PHONE = new Map([
  ["564fdc36031eaef8", "silent command"], ["e0b7c0ecf1d8ee28", "silent command"],
  ["people_visual_refresh_alert_out", "dismiss only"], ["local_ai_rtx_alert_out", "Home Assistant only (mobile_notification false)"],
  ["global_observer_uncorroborated_recovery_out", "dismiss only"], ["global_observer_transient_recovery_out", "dismiss only"],
  ["host_obs_alert_out", "Eva's private queue; escalation is host_obs_eva_return_out"], ["host_obs_eva_delivery_out", "TESTE, Eva's private queue"],
  ["mq_native_test_global_out", "TESTE dry-run"], ["global_observer_maintenance_test_alert_out", "TESTE dry-run"],
  ["global_observer_maintenance_release_out", "every observer case is also measured after release"],
]);
const upstream = (target) => flows.filter((item) => (item.wires ?? []).flat().includes(target)).map((item) => item.id);
const expected = new Set(flows.filter((item) => item.type === "link call" && item.links?.includes("notification_hub_mobile_in")).flatMap((item) => upstream(item.id))
  .concat(flows.filter((item) => item.type === "link out" && item.links?.includes("global_observer_alert_to_dispatch_in")).map((item) => item.id)));
expected.delete("global_observer_notify_primary"); // the observer's own adapter, used by every observed case
const missing = [...expected].filter((id) => !covered.has(id) && !NO_PHONE.has(id));
assert.deepEqual(missing, [], "a route to the phone has no length case");

// The last-resort cut keeps the action even when it sits inside one long sentence.
{
  const hub = byId.get("notification_hub_mobile_fit");
  const long = { message: "Detalhe comprido ".repeat(16) + "O que fazer: confira o disjuntor." };
  const msg = { notification: { source: "teste" }, _notification_hub_formatted: { "pt-BR": long, en: { message: "Long detail ".repeat(22) + "What to do: check the breaker." } } };
  runFunction(hub, msg);
  const cut = msg._notification_hub_formatted;
  assert.match(cut["pt-BR"].message, /O que fazer: confira o disjuntor\.$/);
  assert.match(cut.en.message, /What to do: check the breaker\.$/);
  assert.ok([cut["pt-BR"], cut.en].every(({ message }) => size(message) <= LIMIT));
}
// Every Zigbee diagnosis says what to do in both languages.
for (const code of ["sinal", "energia", "misto", "indefinido"]) for (const event of ["failure", "reminder"]) {
  const msg = { zigbee_component: "Teste", zigbee_component_event: event,
    zigbee_component_diagnosis: { code, outages_24h: 3, silent: 2, rebooted: 1 }, notification: { message: "Queda.", translations: { en: { message: "Down." } } } };
  runFunction(byId.get("zigbee_component_diagnosis_text"), msg);
  const { notification } = msg;
  assert.match(notification.translations["pt-BR"].mobile_message, /O que fazer: /, code);
  assert.match(notification.translations.en.mobile_message, /What to do: /, code);
}

const over = [], problems = [];
const longestBy = {};
for (const item of cases) {
  for (const result of await item.run().catch((error) => { throw new Error(item.name, { cause: error }); })) {
    for (const [index, language] of ["pt-BR", "en"].entries()) {
      const text = result.texts[language];
      const key = `${item.name} | ${language}`;
      if (!longestBy[key] || size(text) > size(longestBy[key].text)) longestBy[key] = { entry: item.entry, text };
      if (size(text) > LIMIT) over.push(`${size(text)} ${key}`);
      if (result.trimmed) problems.push(`${key}: trimmed by the hub; shorten it at the source`);
      if (result.held && RETENTION.test(text)) problems.push(`${key}: explains the overnight hold on the phone`);
      if (result.held && result.panel && !RETENTION.test(result.panel[language])) problems.push(`${key}: Home Assistant lost the reason for the late push`);
      if (item.must && !item.must[index].test(text)) problems.push(`${key}: lost the reason or the first action: ${text}`);
      if (/undefined|\[object|NaN/.test(text)) problems.push(`${key}: broken value: ${text}`);
    }
  }
}
// The hub cuts only a text that no producer shortened, and keeps the reason and the first action.
if (!REPORT) {
  const cut = async (pt, en) => {
    const msg = { payload: pt, notification: { source: "producer", recipients: ["resident_primary"], profile: "simple", severity: "warning", title: "Aviso", translations: { en: { title: "Notice", message: en } } } };
    const result = await deliver([], msg);
    assert.equal(result.trimmed, size(pt) > LIMIT || size(en) > LIMIT);
    for (const text of Object.values(result.texts)) assert.ok(size(text) <= LIMIT, text);
    return result.texts;
  };
  const filler = " Este detalhe comprido não ajuda quem está com o celular na mão.".repeat(4);
  const sentences = await cut(`A bomba parou.${filler} O que fazer: ligue a chave geral. Depois chame o suporte.`, `The pump stopped.${filler} What to do: turn on the main switch.`);
  assert.match(sentences["pt-BR"], /^A bomba parou\. .*O que fazer: ligue a chave geral\. Depois chame o suporte\.$/);
  assert.match(sentences.en, /^The pump stopped\. .*What to do: turn on the main switch\.$/);
  const endless = await cut(`A bomba parou ${"porque sim ".repeat(60)}. O que fazer: ligue ${"a chave ".repeat(60)}.`, `The pump stopped ${"because ".repeat(60)}`);
  assert.match(endless["pt-BR"], /^A bomba parou .*… O que fazer: ligue .*…$/);
  assert.match(endless.en, /^The pump stopped .*because…$/);
  const exact = "A" + "a".repeat(LIMIT - 2) + ".";
  assert.deepEqual(await cut(exact, exact), { "pt-BR": exact, en: exact });
}

if (REPORT) {
  const lengths = Object.entries(longestBy).sort((a, b) => size(b[1].text) - size(a[1].text));
  const names = new Set(lengths.filter(([, value]) => size(value.text) > LIMIT).map(([key]) => key.split(" | ")[0]));
  console.log(JSON.stringify({ limit: LIMIT, notices: cases.length, texts: lengths.length, notices_over: names.size,
    texts_over: lengths.filter(([, value]) => size(value.text) > LIMIT).length, routes_over: [...new Set(lengths.filter(([, value]) => size(value.text) > LIMIT).map(([, value]) => value.entry))].length, routes: covered.size }));
  for (const problem of new Set(problems)) console.log("problem:", problem);
  for (const [key, value] of lengths) console.log(size(value.text), key, process.argv.includes("--text") ? `:: ${value.text}` : "");
} else {
  assert.deepEqual([...new Set(over)], [], `phone text above ${LIMIT} characters`);
  assert.equal([...new Set(problems)].join("\n"), "", "phone text problems");
  console.log(`Mobile notification length passed (${cases.length} notices, ${covered.size} routes, 2 languages, limit ${LIMIT}).`);
}
