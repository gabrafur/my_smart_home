#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installNotificationHubs, routeLikeApproved } from "./install-notification-hubs.mjs";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const outputPath = path.resolve(process.argv[3] ?? sourcePath);
const functionsDir = path.join(here, "functions");
const originalFlows = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
const TAB = "git_backup_tab";
const SERVER = "4126427d5e161a03";
const preservedVisualRouteIds = new Set([
  "notification_hub_wire_out_14efb6fdc717",
  "notification_hub_wire_in_14efb6fdc717",
  "notification_hub_wire_out_7bea3bdee049",
  "notification_hub_wire_in_7bea3bdee049",
  "notification_hub_wire_out_7b0d29c68a9f",
  "notification_hub_wire_in_7b0d29c68a9f",
  "notification_hub_wire_out_e8b646d9c5f3",
  "notification_hub_wire_in_e8b646d9c5f3",
]);
const source = (name) => fs.readFileSync(path.join(functionsDir, name), "utf8").replace(/\r\n/g, "\n").trimEnd();
const generatedNotificationRoute = (node) => node.z === TAB &&
  /^notification_hub_wire_(?:out|in)_[a-f0-9]{12}$/.test(node.id);
const coreOwned = (node) => node.id === TAB || node.id.startsWith("git_backup_");
const owned = (node) => coreOwned(node) || generatedNotificationRoute(node);
const removed = new Set(originalFlows.filter(coreOwned).map((node) => node.id));
const next = structuredClone(originalFlows.filter((node) => !coreOwned(node)));
for (const node of next) {
  if (generatedNotificationRoute(node)) continue;
  for (const field of ["nodes", "scope", "links"]) {
    if (Array.isArray(node[field])) node[field] = node[field].filter((id) =>
      !removed.has(id) ||
      (field === "links" && node.id === "daily_update_offsite_git_in" && ["git_backup_daily_update_out","git_backup_copy_out"].includes(id)) ||
      (field === "links" && node.id === "daily_update_dependency_backup_out" && id === "git_backup_request_in") ||
      (field === "links" && node.id === "daily_update_alexa_media_backup_out" && id === "git_backup_request_in")
    );
  }
  if (Array.isArray(node.wires)) node.wires = node.wires.map((wire) => Array.isArray(wire) ? wire.filter((id) => !removed.has(id)) : wire);
}

const nodes = [];
const add = (node) => { nodes.push(node); return node.id; };
const group = (id, name, x, y, w, h, stroke, fill) => add({
  id, type: "group", z: TAB, name,
  style: { label: true, "label-position": "nw", color: "#1f2937", stroke, "stroke-opacity": "1", fill, "fill-opacity": "0.35" },
  nodes: [], x, y, w, h,
});
const groups = {
  input: group("git_backup_input_group", "0. Entradas, agenda e pedido", 64, 20, 620, 390, "#2563eb", "#dbeafe"),
  decision: group("git_backup_decision_group", "1. Normalização e decisões visuais", 720, 20, 1140, 430, "#0f766e", "#ccfbf1"),
  effect: group("git_backup_effect_group", "2. Efeitos isolados, retry e confirmação", 1900, 20, 1260, 480, "#dc2626", "#fee2e2"),
  test: group("git_backup_test_group", "3. Replay manual completo — dry-run", 64, 540, 2400, 400, "#0891b2", "#cffafe"),
  health: group("git_backup_health_group", "4. Registro sanitizado dos ciclos", 3820, 590, 1160, 220, "#64748b", "#e2e8f0"),
};
const grouped = (g, node) => { add(node); nodes.find((entry) => entry.id === g).nodes.push(node.id); return node.id; };
const fn = (id, g, name, file, outputs, x, y, wires) => grouped(g, {
  id, type: "function", z: TAB, g, name, func: source(file), outputs,
  timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires,
});
const terminal = (id, g, name, status, x, y) => grouped(g, {
  id, type: "function", z: TAB, g, name,
  func: `node.status(${JSON.stringify(status)});\nreturn null;`, outputs: 0,
  timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [], x, y, wires: [],
});
const inject = (id, g, name, props, x, y, wires, extra = {}) => grouped(g, {
  id, type: "inject", z: TAB, g, name, props, repeat: "", crontab: "", once: false,
  onceDelay: 0.1, topic: "", payload: "", payloadType: "date", x, y, wires, ...extra,
});
const sw = (id, g, name, property, propertyType, rules, x, y, wires) => grouped(g, {
  id, type: "switch", z: TAB, g, name, property, propertyType, rules,
  checkall: "true", repair: false, outputs: rules.length, x, y, wires,
});
const linkOut = (id, g, name, targets, x, y) => grouped(g, {
  id, type: "link out", z: TAB, g, name, mode: "link", links: Array.isArray(targets) ? targets : [targets], x, y, wires: [],
});
const linkIn = (id, g, name, origins, destination, x, y) => grouped(g, {
  id, type: "link in", z: TAB, g, name, links: Array.isArray(origins) ? origins : [origins], x, y, wires: [[destination]],
});
const failureTitle = "Falha no backup Git";
const failureTitleEn = "Git backup: failed";
const failureDetails = {
  network_unavailable: ["A conexão com o GitHub estava indisponível.", "The connection to GitHub was unavailable."],
  authentication_or_access: ["O GitHub recusou a autenticação ou o acesso ao repositório.", "GitHub rejected authentication or access to the repository."],
  remote_diverged: ["A branch local divergiu da branch remota.", "The local and remote branches have diverged."],
  validation_node_red_layout: ["A organização visual obrigatória dos fluxos do Node-RED falhou.", "The required Node-RED flow layout check failed."],
  validation_failed: ["A validação obrigatória anterior ao push falhou.", "A required check failed before the push."],
  security_scan_failed: ["A verificação de segurança bloqueou o commit.", "The security check blocked the commit."],
  remote_operation_failed: ["A operação remota do Git falhou sem uma categoria mais específica.", "The remote Git operation failed without a more specific reason."],
  unknown_failure: ["O worker terminou com uma falha não classificada.", "The backup worker stopped with an unclassified error."],
};
const alertCatalog = (id, g, name, expression, x, y, target) => ({
  id, type: "change", z: TAB, g, name,
  rules: [{ t: "set", p: "alert", pt: "msg", to: expression, tot: "jsonata" }],
  action: "", property: "", from: "", to: "", reg: false,
  x, y, wires: [[target]],
});
const buildFailure = `(
  $details := ${JSON.stringify(failureDetails)};
  $reason := payload.reason ? $lookup($details, payload.reason) : $details.unknown_failure;
  $text := $exists($reason) ? $reason : $details.unknown_failure;
  {
    "title": "${failureTitle}",
    "message": $text[0] & " O commit local foi preservado; verifique o fluxo backup_git e o log seguro do host.",
    "severity": "critical",
    "translations": { "en": {
      "title": "${failureTitleEn}",
      "message": $text[1] & " The local commit was preserved. What to do: check the backup_git flow and the secure log on the host."
    } }
  }
)`;
const buildBridgeFailure = JSON.stringify({
  title: failureTitle,
  message: "A solicitação de backup não terminou no prazo ou o worker do host ficou indisponível. Verifique o fluxo backup_git e o log seguro do host.",
  severity: "critical",
  translations: { en: {
    title: failureTitleEn,
    message: "The backup request timed out or the backup worker on the host was unavailable. What to do: check the backup_git flow and the secure log on the host.",
  } },
});

add({ id: TAB, type: "tab", label: "backup_git", disabled: false, info: "Node-RED agenda e decide; o helper allowlisted executa Git/SSH no host. Testes percorrem as mesmas decisões e terminam antes de qualquer efeito.", env: [] });
grouped(groups.input, {
  id: "git_backup_architecture", type: "comment", z: TAB, g: groups.input,
  name: "01:00 no fuso TZ do Node-RED. Worker e credenciais ficam fora do Node-RED.",
  info: "Uma nova tentativa após cinco minutos só é permitida se a trava impediu a execução. Backup manual não inicia atualizações diárias.", x: 350, y: 60, wires: [],
});
inject("git_backup_schedule", groups.input, "Agenda: diariamente 01:00 (TZ do Node-RED)", [
  { p: "payload" }, { p: "topic", v: "scheduled", vt: "str" }, {p:"git_slot",vt:"date"},
], 250, 130, [["notification_hub_wire_out_14efb6fdc717"]], { crontab: "0 1 * * *" });
inject("git_backup_manual", groups.input, "Pedido manual: executar backup agora", [
  { p: "payload" }, { p: "topic", v: "manual", vt: "str" },
], 250, 200, [["git_backup_request_out"]]);
linkIn("git_backup_retry_in", groups.input, "Receber observação após retry", "git_backup_retry_out", "git_backup_request_out", 160, 280);
linkOut("git_backup_request_out", groups.input, "Pedido → gate do worker", "git_backup_request_in", 540, 180);

linkIn("git_backup_request_in", groups.decision, "Receber pedido", ["git_backup_request_out", "daily_update_dependency_backup_out", "daily_update_alexa_media_backup_out"], "git_backup_request_gate", 770, 90);
sw("git_backup_request_gate", groups.decision, "Pedido é TESTE?", "_git_backup_test", "msg", [
  { t: "true" }, { t: "else" },
], 970, 90, [["git_backup_request_dry_out"], ["git_backup_worker_out"]]);
linkOut("git_backup_request_dry_out", groups.decision, "Pedido TESTE → dry-run", "git_backup_dry_in", 1180, 70);
linkOut("git_backup_worker_out", groups.decision, "Produção → worker allowlisted", "git_backup_worker_in", 1180, 110);
linkIn("git_backup_result_in", groups.decision, "Receber resultado real ou sintético", ["git_backup_result_out", "git_backup_test_result_out"], "git_backup_result", 770, 220);
fn("git_backup_result", groups.decision, "Normalizar resposta textual", "git-backup-result-normalize.js", 1, 980, 220, [["git_backup_status_switch", "git_backup_health_out"]]);
linkOut("git_backup_health_out", groups.decision, "Resultado → registro sanitizado", "git_backup_health_in", 1200, 350);
sw("git_backup_status_switch", groups.decision, "Resultado: sucesso, falha ou adiado?", "git_backup_status", "msg", [
  { t: "eq", v: "success", vt: "str" }, { t: "eq", v: "failed", vt: "str" },
  { t: "eq", v: "deferred", vt: "str" }, { t: "else" },
], 1350, 280, [["git_backup_success_origin", "git_backup_failure_clear"], ["git_backup_alert_build"], ["git_backup_hold_out"], ["git_backup_invalid_gate"]]);
// A successful backup resolves an earlier failure: remove its persistent notice.
grouped(groups.decision, {
  id: "git_backup_failure_clear", type: "api-call-service", z: TAB, g: groups.decision,
  name: "EFEITO: remover falha resolvida", server: SERVER, version: 7, debugenabled: false, action: "persistent_notification.dismiss",
  floorId: [], areaId: [], deviceId: [], entityId: [], labelId: [], data: '{"notification_id":"git_backup_failure"}',
  dataType: "jsonata", mergeContext: "", mustacheAltTags: false, outputProperties: [], queue: "all", blockInputOverrides: true,
  domain: "persistent_notification", service: "dismiss", x: 1480, y: 190, wires: [[]],
});
sw("git_backup_success_origin", groups.decision, "Sucesso veio da agenda diária?", "topic", "msg", [
  { t: "eq", v: "scheduled", vt: "str" }, { t: "else" },
], 1430, 140, [["git_backup_normal_out"], ["git_backup_manual_success"]]);
sw("git_backup_success_gate", groups.decision, "Atualização posterior é TESTE?", "_git_backup_test", "msg", [
  { t: "true" }, { t: "else" },
], 1640, 90, [["git_backup_dry_out"], ["git_backup_mark_daily_success"]]);
grouped(groups.decision, {
  id: "git_backup_mark_daily_success", type: "change", z: TAB, g: groups.decision,
  name: "Marcar sucesso diário", rules: [
    { t: "set", p: "payload.event", pt: "msg", to: "git_backup_completed", tot: "str" },
    { t: "set", p: "payload.status", pt: "msg", to: "success", tot: "str" },
  ], action: "", property: "", from: "", to: "", reg: false, x: 1660, y: 50,
  wires: [["git_backup_daily_update_out"]],
});
terminal("git_backup_manual_success", groups.decision, "Sucesso manual — encerrar sem updates", { fill: "green", shape: "dot", text: "backup manual concluído" }, 1730, 170);
grouped(groups.decision, alertCatalog("git_backup_alert_build", groups.decision, "Falha do backup · PT / EN", buildFailure, 1695, 303, "git_backup_failure_gate"));
sw("git_backup_failure_gate", groups.decision, "Notificação de falha é TESTE?", "_git_backup_test", "msg", [
  { t: "true" }, { t: "else" },
], 1946, 280, [["git_backup_dry_out"], ["git_backup_notification_out"]]);
sw("git_backup_deferred_gate", groups.decision, "Retry adiado é TESTE?", "_git_backup_test", "msg", [
  { t: "true" }, { t: "else" },
], 1733, 373, [["notification_hub_wire_out_7b0d29c68a9f"], ["git_backup_retry_effect_out"]]);
sw("git_backup_invalid_gate", groups.decision, "Resposta inválida pertence a TESTE?", "_git_backup_test", "msg", [
  { t: "true" }, { t: "else" },
], 1705, 503, [["notification_hub_wire_out_e8b646d9c5f3"], ["git_backup_invalid_result"]]);
fn("git_backup_invalid_result", groups.decision, "Rejeitar resposta não reconhecida", "git-backup-invalid-result.js", 0, 2085, 503, []);
linkOut("git_backup_notification_out", groups.decision, "Falha real → notificações", "git_backup_notification_in", 2110, 303);
linkOut("git_backup_retry_effect_out", groups.decision, "Adiado real → retry", "git_backup_retry_effect_in", 1740, 330);
linkOut("git_backup_daily_update_out", groups.decision, "Sucesso diário → backup externo", "daily_update_offsite_git_in", 1840, 50);
linkOut("git_backup_dry_out", groups.decision, "TESTE → terminal dry-run", "git_backup_dry_in", 2280, 323);

linkIn("git_backup_worker_in", groups.effect, "Receber pedido de produção", "git_backup_worker_out", "git_backup_request", 1950, 100);
grouped(groups.effect, {
  id: "git_backup_request", type: "exec", z: TAB, g: groups.effect,
  command: "/usr/bin/env GIT_BACKUP_REQUEST_TIMEOUT_SECONDS=600 /opt/request-host-git-backup.sh", addpay: "", append: "", useSpawn: "false", timer: "660", winHide: false, oldrc: false,
  name: "EFEITO: solicitar backup ao host", x: 2210, y: 100,
  wires: [["git_backup_result_out"], ["git_backup_error"], ["git_backup_complete"]],
});
linkOut("git_backup_result_out", groups.effect, "Resultado do worker → decisões", "git_backup_result_in", 2480, 80);
fn("git_backup_error", groups.effect, "Normalizar erro da ponte", "git-backup-error-build.js", 1, 2480, 150, [["git_backup_notification_direct"]]);
linkOut("git_backup_notification_direct", groups.effect, "Erro da ponte → notificações", "git_backup_notification_in", 2740, 150);
sw("git_backup_complete", groups.effect, "Código da ponte é zero?", "$number($exists(payload.code) ? payload.code : payload)", "jsonata", [
  { t: "eq", v: "0", vt: "num" }, { t: "else" },
], 2480, 220, [["git_backup_complete_ok"], ["git_backup_complete_failed"]]);
terminal("git_backup_complete_ok", groups.effect, "Worker finalizado", { fill: "green", shape: "dot", text: "worker finalizado" }, 2740, 200);
terminal("git_backup_complete_failed", groups.effect, "Worker terminou com falha", { fill: "red", shape: "ring", text: "worker falhou" }, 2740, 250);
grouped(groups.effect, {
  id: "git_backup_notification_in", type: "link in", z: TAB, g: groups.effect,
  name: "Receber alerta canônico", links: ["git_backup_notification_out", "git_backup_notification_direct"],
  x: 1950, y: 340, wires: [["git_backup_notify_primary", "git_backup_notify_persistent"]],
});
grouped(groups.effect, {
  id: "git_backup_notify_primary", type: "api-call-service", z: TAB, g: groups.effect,
  name: "EFEITO: avisar resident_primary", server: SERVER, version: 7, debugenabled: false, action: "public_bindings.call",
  floorId: [], areaId: [], deviceId: [], entityId: [], labelId: [], data: '{"role":"mobile_primary","action":"notify_3","data":{"title":alert.title,"message":alert.message}}',
  dataType: "jsonata", mergeContext: "", mustacheAltTags: false, outputProperties: [], queue: "all", blockInputOverrides: true,
  domain: "public_bindings", service: "call", x: 2250, y: 320, wires: [[]],
});
grouped(groups.effect, {
  id: "git_backup_notify_persistent", type: "api-call-service", z: TAB, g: groups.effect,
  name: "EFEITO: registrar aviso persistente", server: SERVER, version: 7, debugenabled: false, action: "persistent_notification.create",
  floorId: [], areaId: [], deviceId: [], entityId: [], labelId: [], data: '{"title":alert.title,"message":alert.message,"notification_id":"git_backup_failure"}',
  dataType: "jsonata", mergeContext: "", mustacheAltTags: false, outputProperties: [], queue: "all", blockInputOverrides: true,
  domain: "persistent_notification", service: "create", x: 2280, y: 370, wires: [[]],
});
linkIn("git_backup_retry_effect_in", groups.effect, "Receber retry permitido", "git_backup_retry_effect_out", "git_backup_retry_delay", 1950, 430);
grouped(groups.effect, {
  id: "git_backup_retry_delay", type: "delay", z: TAB, g: groups.effect,
  name: "POLÍTICA: aguardar 5 min para observar retry", pauseType: "delay", timeout: "5", timeoutUnits: "minutes",
  rate: "1", nbRateUnits: "1", rateUnits: "second", randomFirst: "1", randomLast: "5", randomUnits: "seconds",
  drop: false, allowrate: false, outputs: 1, x: 2250, y: 430, wires: [["git_backup_retry_out"]],
});
linkOut("git_backup_retry_out", groups.effect, "Retry → novo pedido", "git_backup_retry_in", 2510, 430);

linkIn("git_backup_health_in", groups.health, "Receber resultado para registro", "git_backup_health_out", "git_backup_health_project", 3860, 670);
fn("git_backup_health_project", groups.health, "Projetar metadados de backup", "git-backup-health-project.js", 1, 4160, 670, [["git_backup_health_file"]]);
grouped(groups.health, {
  id: "git_backup_health_file", type: "file", z: TAB, g: groups.health,
  name: "EFEITO: gravar snapshot sanitizado", filename: "/data/.git-backup-health.json", filenameType: "str",
  appendNewline: true, createDir: false, overwriteFile: "true", encoding: "utf8",
  x: 4640, y: 670, wires: [[]],
});

grouped(groups.test, {
  id: "git_backup_test_instructions", type: "comment", z: TAB, g: groups.test,
  name: "Ordem: reset → pedido → sucesso/falha/adiado/inválido. Worker, push e avisos permanecem bloqueados.",
  info: "O pedido sintético prova o gate antes do worker. Os resultados sintéticos percorrem o parser e todas as decisões até as fronteiras de efeito.", x: 900, y: 580, wires: [],
});
inject("git_backup_test_reset", groups.test, "TESTE 1: reset", [{ p: "payload" }], 170, 660, [["git_backup_test_reset_state"]]);
fn("git_backup_test_reset_state", groups.test, "Resetar estado sintético", "git-backup-reset-test.js", 0, 410, 660, []);
inject("git_backup_test_request", groups.test, "TESTE 2: pedido ao worker", [
  { p: "_git_backup_test", v: "true", vt: "bool" }, { p: "topic", v: "scheduled", vt: "str" },
  { p: "payload", v: "request_simulated", vt: "str" },
], 200, 730, [["git_backup_test_request_out"]]);
linkOut("git_backup_test_request_out", groups.test, "Pedido TESTE → gate real", "git_backup_test_request_in", 480, 730);
linkIn("git_backup_test_request_in", groups.decision, "Receber pedido TESTE", "git_backup_test_request_out", "git_backup_request_gate", 770, 150);
const testResult = (id, name, status, topic, x, y) => inject(id, groups.test, name, [
  { p: "payload", v: `git-backup status=${status} reason=${status==="deferred"?"maintenance_busy":"none"} exit_code=${status==="success"?0:status==="deferred"?75:1} request_id=20260101T040000Z-41 finished_at=synthetic`, vt: "str" },
  { p: "_git_backup_test", v: "true", vt: "bool" }, { p: "topic", v: topic, vt: "str" },{p:"git_slot",vt:"date"},
], x, y, [["git_backup_test_result_out"]]);
testResult("git_backup_test_success", "TESTE 3A: sucesso agendado", "success", "scheduled", 200, 840);
testResult("git_backup_test_failure", "TESTE 3B: falha", "failed", "manual", 200, 900);
testResult("git_backup_test_deferred", "TESTE 3C: adiado", "deferred", "scheduled", 200, 960);
inject("git_backup_test_invalid", groups.test, "TESTE 3D: resposta inválida", [
  { p: "payload", v: "synthetic invalid result", vt: "str" }, { p: "_git_backup_test", v: "true", vt: "bool" },
], 520, 1020, [["git_backup_test_result_out"]]);
linkOut("git_backup_test_result_out", groups.test, "Resultado TESTE → parser real", "git_backup_result_in", 680, 930);
linkIn("git_backup_dry_in", groups.test, "Receber efeito TESTE", ["git_backup_dry_out", "git_backup_request_dry_out"], "git_backup_dry_run_terminal", 1060, 730);
fn("git_backup_dry_run_terminal", groups.test, "TESTE FINAL: nenhum efeito enviado", "git-backup-dry-run.js", 0, 1340, 730, []);

const continuityStart = nodes.length;
const limitsGroup = group("git_backup_parameter_group","6. Parâmetros de admissão · limites máximos em ms",64,1960,1140,170,"#2563eb","#dbeafe");
const copy = group("git_backup_continuity_group", "5. Cópia externa independente · sem publicação ou updates", 64, 1380, 2520, 520, "#0f766e", "#ccfbf1");
linkOut("git_backup_hold_out", groups.decision, "Adiado → classificar", "git_backup_hold_in", 1550, 330);
linkIn("git_backup_other_in", groups.decision, "Outros adiamentos", "git_backup_other_out", "git_backup_deferred_gate", 1580, 379);
linkOut("git_backup_normal_out", groups.decision, "Sucesso → reserva", "git_backup_normal_in", 1900, 238);
linkIn("git_backup_confirm_in", groups.decision, "Reserva normal", "git_backup_confirm_out", "git_backup_success_gate", 1910, 149);
linkIn("git_backup_hold_in", copy, "Adiamento Git", "git_backup_hold_out", "git_backup_busy", 115, 1450);
sw("git_backup_busy", copy, "Validação ocupada?", "payload.reason", "msg",
  [{t:"eq",v:"validation_busy",vt:"str"},{t:"else"}], 290,1450,[["git_backup_code"],["git_backup_retry_limit"]]);
grouped(copy,{id:"git_backup_retry_limit",type:"function",z:TAB,g:copy,name:"Só trava · uma tentativa",outputs:1,
  x:295,y:1540,wires:[["git_backup_other_out"]],timeout:0,noerr:0,initialize:"",finalize:"",libs:[],func:`if (msg.payload.reason !== "maintenance_busy" || msg.payload.bridge_deferred !== true || msg.git_retried) {
    node.status({fill:"yellow",shape:"ring",text:"Reconciliar Git · sem repetição"});
    if (!msg._git_backup_test) node.error("git_backup_deferred_unresolved",msg);
    return null;
}
msg.git_retried = true;
return msg;`});
linkOut("git_backup_other_out",copy,"Trava → aguardar","git_backup_other_in",475,1540);
sw("git_backup_code",copy,"Adiamento válido?","payload.bridge_deferred","msg",[{t:"true"},{t:"else"}],
  535,1450,[["git_backup_scheduled_only"],["git_backup_reject"]]);
sw("git_backup_scheduled_only",copy,"Origem agendada?","payload.origin","msg",[{t:"eq",v:"scheduled",vt:"str"},{t:"else"}],
  755,1450,[["git_backup_limits_out"],["git_backup_reject"]]);
terminal("git_backup_reject",copy,"Sem autorização de cópia",{fill:"yellow",shape:"ring",text:"Git adiado"},735,1510);
linkIn("git_backup_normal_in",copy,"Sucesso agendado","git_backup_normal_out","git_backup_limits_out",915,1510);
linkOut("git_backup_limits_out",copy,"Consultar limites","git_backup_params_in",970,1450);
linkIn("git_backup_params_in",limitsGroup,"Pedido","git_backup_limits_out","git_backup_limits",135,2040);
linkOut("git_backup_params_out",limitsGroup,"Validar ciclo","git_backup_limits_in",570,2040);
linkIn("git_backup_limits_in",copy,"Limites","git_backup_params_out","git_backup_cycle",1115,1450);
grouped(limitsGroup,{id:"git_backup_limits",type:"change",z:TAB,g:limitsGroup,name:"Janela 20 min · recibo 90 s",
  rules:[{t:"set",p:"copy_limits",pt:"msg",to:'{"window":1200000,"fresh":90000}',tot:"json"}],
  x:355,y:2040,wires:[["git_backup_params_out"]]});
grouped(copy,{id:"git_backup_cycle",type:"function",z:TAB,g:copy,name:"Validar ciclo e reservar uma vez",outputs:1,
  x:1360,y:1450,timeout:0,noerr:0,initialize:"",finalize:"",libs:[],wires:[["git_backup_copy_only"]],
  func:String.raw`const test = msg._git_backup_test === true;
const p = msg.payload, now = Date.now(), firedAt = msg.git_slot;
const limits = msg.copy_limits;
if (!Number.isSafeInteger(firedAt) || !limits) return null;
const day = new Date(firedAt-10800000).toJSON()?.slice(0,10);
const start = test ? new Date(firedAt).setMinutes(0,0,0) : Date.parse(day+"T01:00:00-03:00");
const scheduled = test || (firedAt >= start && firedAt < start+60000 && now < start+limits.window);
const stamp = test ? now : Date.parse(p.finished_at);
const valid = Number.isInteger(limits.window) && limits.window > 0 && limits.window <= 1200000 &&
    Number.isInteger(limits.fresh) && limits.fresh > 0 && limits.fresh <= 90000;
if (!scheduled || !valid || !day || !Number.isFinite(stamp) || firedAt > now ||
    now-firedAt >= limits.window || stamp < firedAt-999 || stamp > now || now-stamp >= limits.fresh ||
    p.origin !== "scheduled" || !/^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(p.request_id) ||
    !(p.status === "success" || (p.status === "deferred" && p.reason === "validation_busy" && p.bridge_deferred === true))) {
    node.status({fill:"yellow",shape:"ring",text:"origem, prazo ou ID inválido"});
    if (!test) node.error("git_backup_invalid_cycle",msg);
    return null;
}
const key = test ? "copy_cycle_test" : "copy_cycle";
const store = test ? "memoryOnly" : "persistent";
const previous = flow.get(key,store);
if (previous && previous.day >= day) {
    node.status({fill:"yellow",shape:"ring",text:"ciclo já reservado"}); return null;
}
msg.copy_only = p.status === "deferred";
msg.git_deadline = Math.min(start+limits.window,stamp+limits.fresh);
if (!test) msg.git_slot = start;
flow.set(key,{day,at:now,window:limits.window,request_id:p.request_id,copy_only:msg.copy_only},store);
node.status({fill:"blue",shape:"dot",text:day});
return msg;`});
sw("git_backup_copy_only",copy,"Somente cópia?","copy_only","msg",[{t:"true"},{t:"false"}],
  1630,1450,[["git_backup_copy_test"],["git_backup_confirm_out"]]);
linkOut("git_backup_confirm_out",copy,"Normal → atualização","git_backup_confirm_in",1790,1510);
sw("git_backup_copy_test",copy,"TESTE sem efeito?","_git_backup_test","msg",[{t:"true"},{t:"else"}],
  1870,1450,[["git_backup_copy_dry"],["git_backup_copy_id"]]);
linkOut("git_backup_copy_dry",copy,"Simulação → terminal","git_backup_dry_in",2020,1510);
nodes.find(n=>n.id==="git_backup_dry_in").links.push("git_backup_copy_dry");
grouped(copy,{id:"git_backup_copy_id",type:"change",z:TAB,g:copy,name:"Git adiado · só cópia",
  rules:[{t:"set",p:"payload.event",pt:"msg",to:"git_backup_deferred_copy",tot:"str"}],
  x:2110,y:1450,wires:[["git_backup_copy_out"]]});
linkOut("git_backup_copy_out",copy,"Somente cópia → ponte diária","daily_update_offsite_git_in",2320,1450);
inject("git_backup_copy_replay",copy,"TESTE 4 · 75 agendado",[
  {p:"payload",v:"git-backup status=deferred reason=validation_busy exit_code=75 request_id=20260101T040000Z-42 finished_at=synthetic",vt:"str"},
  {p:"topic",v:"scheduled",vt:"str"},{p:"git_slot",vt:"date"},{p:"_git_backup_test",v:"true",vt:"bool"}
],260,1800,[["git_backup_copy_replay_out"]]);
linkOut("git_backup_copy_replay_out",copy,"TESTE → parser","git_backup_result_in",460,1800);
nodes.find(n=>n.id==="git_backup_result_in").links.push("git_backup_copy_replay_out");
grouped(copy,{id:"git_backup_copy_help",type:"comment",z:TAB,g:copy,name:"Reset 1 → TESTE 4 duas vezes",
  info:"Primeira execução termina no dry-run. A repetição para na reserva. Reset limpa só a simulação. A cópia nunca dispara updates.",x:720,y:1800,wires:[]});
next.push(...nodes);
const dailyUpdateInput = next.find((node) => node.id === "daily_update_offsite_git_in");
if (dailyUpdateInput && Array.isArray(dailyUpdateInput.links) && !dailyUpdateInput.links.includes("git_backup_daily_update_out")) {
  dailyUpdateInput.links.push("git_backup_daily_update_out");
}
if (dailyUpdateInput && !dailyUpdateInput.links.includes("git_backup_copy_out")) dailyUpdateInput.links.push("git_backup_copy_out");
const dependencyBackupOutput = next.find((node) => node.id === "daily_update_dependency_backup_out");
if (dependencyBackupOutput && Array.isArray(dependencyBackupOutput.links) && !dependencyBackupOutput.links.includes("git_backup_request_in")) {
  dependencyBackupOutput.links.push("git_backup_request_in");
}
const alexaMediaBackupOutput = next.find((node) => node.id === "daily_update_alexa_media_backup_out");
if (alexaMediaBackupOutput && Array.isArray(alexaMediaBackupOutput.links) && !alexaMediaBackupOutput.links.includes("git_backup_request_in")) {
  alexaMediaBackupOutput.links.push("git_backup_request_in");
}
const positions = new Map(nodes.slice(continuityStart).map(({id,x,y,w,h})=>[id,w ? {x,y,w,h} : {x,y}]));
const expanded = installNotificationHubs(next, {routeWires:false});
for (const node of expanded) if (positions.has(node.id)) Object.assign(node, positions.get(node.id));
const desired = routeLikeApproved(originalFlows, expanded);
const desiredById = new Map(desired.map((node) => [node.id, node]));
// Insert into the approved effect lane after the hubs expand the legacy layout.
const bridgeNotice = alertCatalog("git_backup_bridge_notice", groups.effect, "Ponte · PT / EN", buildBridgeFailure, 2740, 700, "git_backup_notification_direct");
desired.push(bridgeNotice);
desiredById.get(groups.effect).nodes.push(bridgeNotice.id);
desiredById.get("git_backup_error").wires = [[bridgeNotice.id]];
for (const id of preservedVisualRouteIds) {
  if (!desiredById.has(id)) {
    const current = originalFlows.find((node) => node.id === id);
    if (!current) throw new Error(`Rota visual obrigatória ausente: ${id}`);
    const preserved = structuredClone(current);
    desired.push(preserved);
    desiredById.set(id, preserved);
  }
  const route = desiredById.get(id);
  const group = desiredById.get(route.g);
  if (group?.type === "group" && !group.nodes.includes(id)) group.nodes.push(id);
}
desiredById.get("git_backup_schedule").wires = [["notification_hub_wire_out_14efb6fdc717"]];
desiredById.get("git_backup_deferred_gate").wires[0] = ["notification_hub_wire_out_7b0d29c68a9f"];
desiredById.get("git_backup_invalid_gate").wires[0] = ["notification_hub_wire_out_e8b646d9c5f3"];
desiredById.get("notification_hub_wire_out_14efb6fdc717").name =
  "Encurtar: Agenda: diariamente 01:00 (TZ do Node-RED)";
const linkedConsumers = new Set([
  "daily_update_offsite_git_in",
  "daily_update_dependency_backup_out",
  "daily_update_alexa_media_backup_out",
]);
const reconciled = reconcileGeneratedFlows(originalFlows, desired, {
  isOwned: owned,
  shouldUpdate: (node) => owned(node) || generatedNotificationRoute(node)
    || linkedConsumers.has(node.id),
});
const catalogIndex = reconciled.findIndex((node) => node.id === "git_backup_alert_build");
const { x, y } = reconciled[catalogIndex];
reconciled[catalogIndex] = { ...desiredById.get("git_backup_alert_build"), x, y };
fs.writeFileSync(outputPath, `${JSON.stringify(reconciled, null, 4)}\n`);
console.log(`Fluxo visual de backup Git instalado em ${outputPath}`);
