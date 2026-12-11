#!/usr/bin/env node
// Visual monitor for the Raspberry password vault broker (docs/raspberry-mcp/vault.md).
// Input: the sanitized retained report from scripts/raspberry-vault/health-publisher.mjs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VAULT_NOTIFICATION_EXPRESSION } from "./vault-notification-catalog.mjs";
import { installNotificationHubs, routeLikeApproved } from "./install-notification-hubs.mjs";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const outputPath = path.resolve(process.argv[3] ?? sourcePath);
const functionsDir = path.join(here, "functions");
const TAB = "monitoramento_cofre_tab";
const BROKER = "721c47f31046b8bc";
const flows = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
const approved = structuredClone(flows);
const notifyIn = approved.find((node) => node.id === "vault_monitor_notify_in");
const notifyGuard = approved.find((node) => node.id === "vault_monitor_notify_guard");
if (notifyIn && notifyGuard) notifyGuard.x = Math.max(notifyGuard.x, notifyIn.x + 300);
const source = (name) => fs.readFileSync(path.join(functionsDir, name), "utf8").trimEnd();
if (!flows.some((node) => node.id === BROKER && node.type === "mqtt-broker")) throw new Error(`mqtt-broker obrigatório ausente: ${BROKER}`);
const removed = new Set(flows.filter((node) => node.id === TAB || node.z === TAB || node.id.startsWith("vault_monitor_")).map((node) => node.id));
const next = flows.filter((node) => !removed.has(node.id));
for (const node of next) {
  for (const field of ["nodes", "scope", "links"]) if (Array.isArray(node[field])) node[field] = node[field].filter((id) => !removed.has(id));
  if (Array.isArray(node.wires)) node.wires = node.wires.map((wire) => Array.isArray(wire) ? wire.filter((id) => !removed.has(id)) : wire);
}
const nodes = [];
const add = (node) => { nodes.push(node); return node.id; };
const group = (id, name, x, y, w, h, stroke, fill) => add({ id, type: "group", z: TAB, name,
  style: { label: true, "label-position": "nw", color: "#1f2937", stroke, fill, "fill-opacity": "0.35" }, nodes: [], x, y, w, h });
const groups = {
  policy: group("vault_monitor_policy_group", "0. Política ajustável e validada", 64, 20, 1000, 300, "#2563eb", "#dbeafe"),
  input: group("vault_monitor_input_group", "1. Relatório sanitizado do cofre", 1100, 20, 1150, 300, "#7c3aed", "#ede9fe"),
  decision: group("vault_monitor_decision_group", "2. Condições, confirmação, dedupe e recovery", 2290, 20, 3250, 700, "#0f766e", "#ccfbf1"),
  notify: group("vault_monitor_notify_group", "3. Efeito de notificação", 5580, 20, 1050, 400, "#b45309", "#ffedd5"),
  publish: group("vault_monitor_publish_group", "4. MQTT Discovery e estado", 5580, 460, 1050, 380, "#15803d", "#dcfce7"),
  test: group("vault_monitor_test_group", "5. TESTE — caminho completo em dry-run", 64, 880, 2200, 420, "#0891b2", "#cffafe"),
};
const grouped = (g, node) => { add(node); nodes.find((entry) => entry.id === g).nodes.push(node.id); return node.id; };
const fn = (id, g, name, file, outputs, x, y, wires) => grouped(g, { id, type: "function", z: TAB, g, name,
  func: source(file), outputs, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires });
const inject = (id, g, name, props, x, y, wires, extra = {}) => grouped(g, { id, type: "inject", z: TAB, g, name,
  props, repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date", x, y, wires, ...extra });
const sw = (id, g, name, property, propertyType, rules, x, y, wires) => grouped(g, { id, type: "switch", z: TAB, g, name,
  property, propertyType, rules, checkall: "true", repair: false, outputs: rules.length, x, y, wires });
const linkOut = (id, g, name, targets, x, y) => grouped(g, { id, type: "link out", z: TAB, g, name,
  mode: "link", links: Array.isArray(targets) ? targets : [targets], x, y, wires: [] });
const linkIn = (id, g, name, origins, destination, x, y) => grouped(g, { id, type: "link in", z: TAB, g, name,
  links: Array.isArray(origins) ? origins : [origins], x, y, wires: [[destination]] });
const terminal = (id, g, name, status, x, y) => grouped(g, { id, type: "function", z: TAB, g, name,
  func: `node.status(${JSON.stringify(status)});\nreturn null;`, outputs: 0, timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires: [] });

add({ id: TAB, type: "tab", label: "monitoramento_cofre", disabled: false,
  info: "Cofre de senhas do Raspberry (docs/raspberry-mcp/vault.md). O publicador do host envia só fatos sanitizados: estado dos serviços, bloqueio do cofre e contagem de rotações. Nenhum item, conta ou segredo chega ao Node-RED. Cada condição tem confirmação, dedupe, lembrete e recovery visíveis; o aviso persistente some quando a condição se resolve.", env: [] });

const policy = { failure_confirm_s: 120, recovery_confirm_s: 60, report_stale_s: 180, reminder_s: 86400 };
grouped(groups.policy, { id: "vault_monitor_policy_note", type: "comment", z: TAB, g: groups.policy,
  name: "Padrões: falha 120 s; recovery 60 s; relatório stale 180 s; lembrete 86.400 s.",
  info: "Limites: falha 1–600 s; recovery 1–300 s; stale 30–900 s; lembrete 300–172.800 s. Inválido preserva a última política. Bloqueio do cofre e rotação com falha avisam sem esperar confirmação.", x: 520, y: 60, wires: [] });
inject("vault_monitor_policy_default", groups.policy, "CONFIG: aplicar política visual", [{ p: "payload", v: JSON.stringify(policy), vt: "json" }], 190, 130, [["vault_monitor_policy_validate"]], { once: true, onceDelay: "1" });
fn("vault_monitor_policy_validate", groups.policy, "Validar segundos e limites", "vault-monitor-policy-validate.js", 1, 440, 130, [["vault_monitor_policy_switch"]]);
sw("vault_monitor_policy_switch", groups.policy, "Configuração é válida?", "policy_valid", "msg", [{ t: "true" }, { t: "else" }], 680, 130, [["vault_monitor_policy_store"], ["vault_monitor_policy_reject"]]);
fn("vault_monitor_policy_store", groups.policy, "Guardar última política válida", "vault-monitor-policy-store.js", 0, 930, 100, []);
fn("vault_monitor_policy_reject", groups.policy, "Rejeitar sem substituir", "vault-monitor-policy-reject.js", 0, 930, 170, []);

grouped(groups.input, { id: "vault_monitor_health_in", type: "mqtt in", z: TAB, g: groups.input, name: "Saúde sanitizada do cofre",
  topic: "nodered/infrastructure/vault/host-health", qos: "1", datatype: "auto-detect", broker: BROKER, nl: false, rap: true, rh: 0,
  inputs: 0, x: 1210, y: 100, wires: [["vault_monitor_report_ingest"]] });
linkIn("vault_monitor_test_report_in", groups.input, "Receber relatório TESTE", "vault_monitor_test_report_out", "vault_monitor_report_ingest", 1160, 160);
fn("vault_monitor_report_ingest", groups.input, "Validar e guardar relatório", "vault-monitor-report-ingest.js", 1, 1490, 120, [["vault_monitor_report_eval_out"]]);
linkOut("vault_monitor_report_eval_out", groups.input, "Relatório → decisão", "vault_monitor_evaluate_in", 1760, 120);
inject("vault_monitor_tick", groups.input, "POLÍTICA: avaliar a cada 30 s", [{ p: "payload" }], 1250, 250, [["vault_monitor_tick_out"]], { repeat: "30", once: true, onceDelay: "10" });
linkOut("vault_monitor_tick_out", groups.input, "Agenda → decisão", "vault_monitor_evaluate_in", 1760, 250);

const stateOrigins = [];
const statePath = (id, name, x, y) => { stateOrigins.push(id); linkOut(id, groups.decision, name, "vault_monitor_state_in", x, y); };
linkIn("vault_monitor_evaluate_in", groups.decision, "Receber relatório, agenda ou TESTE", ["vault_monitor_report_eval_out", "vault_monitor_tick_out", "vault_monitor_test_evaluate_out"], "vault_monitor_policy_load", 2340, 350);
fn("vault_monitor_policy_load", groups.decision, "Carregar política canônica", "vault-monitor-policy-load.js", 1, 2530, 350, [["vault_monitor_policy_available"]]);
sw("vault_monitor_policy_available", groups.decision, "Existe política válida?", "policy_available", "msg", [{ t: "true" }, { t: "else" }], 2770, 350, [["vault_monitor_facts_read"], ["vault_monitor_policy_missing"]]);
terminal("vault_monitor_policy_missing", groups.decision, "Falha fechada sem política", { fill: "red", shape: "ring", text: "política ausente" }, 3010, 260);
fn("vault_monitor_facts_read", groups.decision, "Uma mensagem por condição + resumo", "vault-monitor-facts-read.js", 2, 3040, 350, [["vault_monitor_failing"], ["vault_monitor_summary_out"]]);
linkOut("vault_monitor_summary_out", groups.decision, "Resumo → publicação canônica", "vault_monitor_publish_in", 3300, 660);
sw("vault_monitor_failing", groups.decision, "Condição está falhando?", "vault.failing", "msg", [{ t: "true" }, { t: "else" }], 3300, 350, [["vault_monitor_failure_update"], ["vault_monitor_incident_open"]]);
fn("vault_monitor_failure_update", groups.decision, "Marcar início da falha", "vault-monitor-failure-update.js", 1, 3560, 230, [["vault_monitor_failure_confirmed"]]);
sw("vault_monitor_failure_confirmed", groups.decision, "Falha atingiu a confirmação?", "vault.failure_elapsed_s >= vault.confirm_s", "jsonata", [{ t: "true" }, { t: "else" }], 3830, 230, [["vault_monitor_failing_update"], ["vault_monitor_failure_wait_out"]]);
statePath("vault_monitor_failure_wait_out", "Confirmação pendente → persistir", 4120, 160);
fn("vault_monitor_failing_update", groups.decision, "Confirmar falha, mudança e lembrete", "vault-monitor-failing-update.js", 1, 4120, 270, [["vault_monitor_notification_due"]]);
sw("vault_monitor_notification_due", groups.decision, "Alerta novo, mudança ou lembrete?", "vault.notification_due", "msg", [{ t: "true" }, { t: "else" }], 4400, 270, [["vault_monitor_alert_build"], ["vault_monitor_dedupe_out"]]);
statePath("vault_monitor_dedupe_out", "Incidente deduplicado → persistir", 4690, 200);
fn("vault_monitor_alert_build", groups.decision, "Abrir incidente da condição", "vault-monitor-alert-build.js", 2, 4690, 300, [["vault_monitor_alert_notify_out"], ["vault_monitor_alert_state_out"]]);
linkOut("vault_monitor_alert_notify_out", groups.decision, "Alerta → efeito", "vault_monitor_notify_in", 4950, 270);
statePath("vault_monitor_alert_state_out", "Alerta → persistir", 4950, 330);
sw("vault_monitor_incident_open", groups.decision, "Existe incidente aberto?", "vault.current.incident_open", "msg", [{ t: "true" }, { t: "else" }], 3560, 470, [["vault_monitor_recovery_update"], ["vault_monitor_healthy_update"]]);
fn("vault_monitor_healthy_update", groups.decision, "Manter saudável sem incidente", "vault-monitor-healthy-update.js", 1, 3830, 560, [["vault_monitor_healthy_state_out"]]);
statePath("vault_monitor_healthy_state_out", "Saudável → persistir", 4120, 560);
fn("vault_monitor_recovery_update", groups.decision, "Marcar início do recovery", "vault-monitor-recovery-update.js", 1, 3830, 450, [["vault_monitor_recovery_confirmed"]]);
sw("vault_monitor_recovery_confirmed", groups.decision, "Recovery atingiu a confirmação?", "vault.recovery_elapsed_s >= vault.recovery_s", "jsonata", [{ t: "true" }, { t: "else" }], 4120, 450, [["vault_monitor_recovery_build"], ["vault_monitor_recovery_wait_out"]]);
statePath("vault_monitor_recovery_wait_out", "Recovery pendente → persistir", 4400, 520);
fn("vault_monitor_recovery_build", groups.decision, "Fechar incidente da condição", "vault-monitor-recovery-build.js", 2, 4400, 440, [["vault_monitor_recovery_notify_out"], ["vault_monitor_recovery_state_out"]]);
linkOut("vault_monitor_recovery_notify_out", groups.decision, "Recovery → efeito", "vault_monitor_notify_in", 4690, 430);
statePath("vault_monitor_recovery_state_out", "Recovery → persistir", 4690, 480);
linkIn("vault_monitor_state_in", groups.decision, "Receber mutação decidida", stateOrigins, "vault_monitor_state_write", 5050, 620);
fn("vault_monitor_state_write", groups.decision, "Persistir estado por condição", "vault-monitor-state-write.js", 0, 5300, 620, []);

linkIn("vault_monitor_notify_in", groups.notify, "Receber alerta ou recovery", ["vault_monitor_alert_notify_out", "vault_monitor_recovery_notify_out"], "vault_monitor_notification_catalog", 5630, 230);
grouped(groups.notify, { id: "vault_monitor_notification_catalog", type: "change", z: TAB, g: groups.notify,
  name: "Catálogo PT/EN", rules: [{ t: "set", p: "notification", pt: "msg", to: VAULT_NOTIFICATION_EXPRESSION, tot: "jsonata" }],
  x: notifyIn ? notifyIn.x + 130 : 5760, y: notifyIn?.y ?? 230, wires: [["vault_monitor_notify_guard"]] });
fn("vault_monitor_notify_guard", groups.notify, "Produção ou TESTE?", "vault-monitor-side-effect-guard.js", 2, 5970, 230, [["vault_monitor_notify_dispatch"], ["vault_monitor_dry_out"]]);
grouped(groups.notify, { id: "vault_monitor_notify_dispatch", type: "change", z: TAB, g: groups.notify, name: "Solicitar canais canônicos", rules: [], action: "", property: "", from: "", to: "", reg: false, x: 6190, y: 200, wires: [] });
linkOut("vault_monitor_dry_out", groups.notify, "Notificação TESTE → dry-run", "vault_monitor_dry_in", 6190, 340);

linkIn("vault_monitor_publish_in", groups.publish, "Receber resumo decidido", "vault_monitor_summary_out", "vault_monitor_publications_build", 5630, 570);
fn("vault_monitor_publications_build", groups.publish, "Adaptar dois tópicos canônicos", "vault-monitor-publications-build.js", 1, 5880, 570, [["vault_monitor_mqtt_guard"]]);
fn("vault_monitor_mqtt_guard", groups.publish, "Produção ou TESTE?", "vault-monitor-side-effect-guard.js", 2, 6140, 570, [["vault_monitor_state_out"], ["vault_monitor_publish_dry_out"]]);
grouped(groups.publish, { id: "vault_monitor_state_out", type: "mqtt out", z: TAB, g: groups.publish, name: "Publicar estado retained", topic: "", qos: "1", retain: "true", respTopic: "", contentType: "", userProps: "", correl: "", expiry: "", broker: BROKER, x: 6440, y: 530, wires: [] });
linkOut("vault_monitor_publish_dry_out", groups.publish, "MQTT TESTE → dry-run", "vault_monitor_dry_in", 6440, 610);
inject("vault_monitor_discovery_tick", groups.publish, "Discovery no startup", [{ p: "payload" }], 5730, 730, [["vault_monitor_discovery"]], { once: true, onceDelay: "5" });
fn("vault_monitor_discovery", groups.publish, "Criar sensor diagnóstico", "vault-monitor-discovery.js", 1, 6010, 730, [["vault_monitor_discovery_out"]]);
grouped(groups.publish, { id: "vault_monitor_discovery_out", type: "mqtt out", z: TAB, g: groups.publish, name: "Publicar discovery retained", topic: "", qos: "1", retain: "true", respTopic: "", contentType: "", userProps: "", correl: "", expiry: "", broker: BROKER, x: 6440, y: 730, wires: [] });

grouped(groups.test, { id: "vault_monitor_test_instructions", type: "comment", z: TAB, g: groups.test,
  name: "Ordem: reset → destravado → serviço com falha → +121 s → bloqueado → destravado e serviço ativo → +61 s.",
  info: "Entradas sintéticas percorrem a política real e terminam no dry-run; nenhuma notificação ou publicação MQTT é enviada.", x: 1000, y: 920, wires: [] });
inject("vault_monitor_test_reset", groups.test, "TESTE 1: reset", [{ p: "payload" }], 180, 990, [["vault_monitor_test_reset_state"]]);
fn("vault_monitor_test_reset_state", groups.test, "Resetar estado sintético", "vault-monitor-reset-test.js", 1, 440, 990, []);
const at = (ms) => new Date(ms).toISOString();
const report = (ms, brokerUnit, vaultState) => JSON.stringify({ schema_version: 1, checked_at: at(ms),
  broker: { unit: brokerUnit, enabled: true }, tunnel: { unit: "inactive", enabled: false },
  vault: { reachable: brokerUnit === "active", state: brokerUnit === "active" ? vaultState : "unknown", reason: null },
  rotations: brokerUnit === "active" ? { pending_saved: 0, service_changed_unverified: 0, commit_failed_pending_preserved: 0 } : null });
const testProps = (kind, now, payload, vt = "str") => [{ p: "_vault_test", v: "true", vt: "bool" }, { p: "_vault_test_kind", v: kind, vt: "str" }, { p: "vault_now", v: String(now), vt: "num" }, { p: "payload", v: payload, vt }];
inject("vault_monitor_test_unlocked", groups.test, "TESTE 2: cofre destravado", testProps("report", 100000, report(100000, "active", "unlocked"), "json"), 210, 1050, [["vault_monitor_test_router"]]);
inject("vault_monitor_test_broker_failed", groups.test, "TESTE 3: serviço com falha", testProps("report", 110000, report(110000, "failed"), "json"), 210, 1090, [["vault_monitor_test_router"]]);
inject("vault_monitor_test_confirm_down", groups.test, "TESTE 4: avaliar +121 s", testProps("evaluate", 231000, ""), 210, 1130, [["vault_monitor_test_router"]]);
inject("vault_monitor_test_locked", groups.test, "TESTE 5: serviço volta bloqueado", testProps("report", 240000, report(240000, "active", "locked"), "json"), 210, 1170, [["vault_monitor_test_router"]]);
inject("vault_monitor_test_unlocked_again", groups.test, "TESTE 6: destravado de novo", testProps("report", 250000, report(250000, "active", "unlocked"), "json"), 210, 1210, [["vault_monitor_test_router"]]);
inject("vault_monitor_test_confirm_up", groups.test, "TESTE 7: avaliar +61 s", testProps("evaluate", 302000, ""), 210, 1250, [["vault_monitor_test_router"]]);
fn("vault_monitor_test_router", groups.test, "Rotear estado sintético", "vault-monitor-test-router.js", 2, 520, 1140, [["vault_monitor_test_report_out"], ["vault_monitor_test_evaluate_out"]]);
linkOut("vault_monitor_test_report_out", groups.test, "Relatório TESTE → normalização", "vault_monitor_test_report_in", 800, 1110);
linkOut("vault_monitor_test_evaluate_out", groups.test, "Agenda TESTE → decisão", "vault_monitor_evaluate_in", 800, 1180);
linkIn("vault_monitor_dry_in", groups.test, "Receber efeitos TESTE", ["vault_monitor_dry_out", "vault_monitor_publish_dry_out"], "vault_monitor_dry_run_terminal", 1500, 1140);
fn("vault_monitor_dry_run_terminal", groups.test, "TESTE FINAL: nenhum efeito enviado", "vault-monitor-dry-run.js", 1, 1770, 1140, []);

next.push(...nodes);
const configured = installNotificationHubs(next, { routeWires: false });
const routed = routeLikeApproved(approved, configured);
const managed = (node) => removed.has(node.id) || node.id === TAB || node.z === TAB;
const result = reconcileGeneratedFlows(approved, routed, { isOwned: managed, shouldUpdate: managed });
fs.writeFileSync(outputPath, `${JSON.stringify(result, null, 4)}\n`);
console.log(`Vault monitor visual flow installed in ${outputPath}`);
