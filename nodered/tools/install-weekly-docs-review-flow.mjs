#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const sourcePath = path.resolve(process.argv[2] ?? new URL("../flows.json", import.meta.url).pathname);
const outputPath = path.resolve(process.argv[3] ?? `${sourcePath}.new`);
// The Admin API can save JSON without a final LF. Preserve the source
// convention across the generator chain, including in-place writes.
const sourceText = fs.readFileSync(sourcePath, "utf8");
const finalNewline = sourceText.endsWith("\n") ? "\n" : "";
const flows = JSON.parse(sourceText);
const scheduleLabel = "Segunda 05:30 (08:30 UTC)";
const scheduleCron = "30 05 * * 1";
const architectureLabel = "Segunda 05:30 America/Sao_Paulo (08:30 UTC); Node-RED agenda, worker valida/commita/pusha; dashboard preserva status sanitizado";
// A schedule edit must preserve topology installed by the startup/observer layers.
if (process.argv.includes("--schedule-only")) {
  const schedule = flows.find(node => node.id === "weekly_docs_review_schedule");
  const comment = flows.find(node => node.id === "weekly_docs_review_architecture");
  if (!schedule || !comment) throw new Error("weekly review must be installed before updating its schedule");
  Object.assign(schedule, { name: scheduleLabel, crontab: scheduleCron });
  comment.name = architectureLabel;
  fs.writeFileSync(outputPath, `${JSON.stringify(flows, null, 4)}${finalNewline}`);
  console.log(`Updated weekly schedule only in ${outputPath}`);
  process.exit(0);
}


const TAB = "weekly_docs_review_tab";
const PRODUCTION_GROUP = "weekly_docs_review_production_group";
const TEST_GROUP = "weekly_docs_review_test_group";
const SERVER = "4126427d5e161a03";
const ownedIds = new Set([
  TAB,
  PRODUCTION_GROUP,
  TEST_GROUP,
  "weekly_docs_review_architecture",
  "weekly_docs_review_schedule",
  "weekly_docs_review_schedule_out",
  "weekly_docs_review_schedule_in",
  "weekly_docs_review_manual",
  "weekly_docs_review_mark_manual",
  "weekly_docs_review_source_switch",
  "weekly_docs_review_set_payload",
  "weekly_docs_review_invalid_source",
  "weekly_docs_review_test_mode_switch",
  "weekly_docs_review_status_watch",
  "weekly_docs_review_track_status",
  "weekly_docs_review_alert_out",
  "weekly_docs_review_test_worker_status_in",
  "weekly_docs_review_test_request_in",
  "weekly_docs_review_prepare",
  "weekly_docs_review_request",
  "weekly_docs_review_result",
  "weekly_docs_review_result_switch",
  "weekly_docs_review_result_state",
  "weekly_docs_review_invalid_result",
  "weekly_docs_review_error",
  "weekly_docs_review_error_switch",
  "weekly_docs_review_error_test",
  "weekly_docs_review_complete_switch",
  "weekly_docs_review_complete_ok",
  "weekly_docs_review_complete_failed",
  "weekly_docs_review_dry_run_out",
  "weekly_docs_review_error_dry_run_out",
  "weekly_docs_review_test_instructions",
  "weekly_docs_review_test_reset",
  "weekly_docs_review_test_reset_state",
  "weekly_docs_review_test_scheduled",
  "weekly_docs_review_test_manual",
  "weekly_docs_review_test_request_out",
  "weekly_docs_review_test_failure",
  "weekly_docs_review_test_failure_out",
  "weekly_docs_review_test_worker_unavailable",
  "weekly_docs_review_test_worker_recovered",
  "weekly_docs_review_test_run_failed",
  "weekly_docs_review_test_run_failed_out",
  "weekly_docs_review_test_run_recovered",
  "weekly_docs_review_test_run_recovered_out",
  "weekly_docs_review_test_worker_status_out",
  "weekly_docs_review_test_failure_in",
  "weekly_docs_review_dry_run_in",
  "weekly_docs_review_dry_run_terminal",
]);

const functionNode = (id, group, name, func, outputs, x, y, wires) => ({
  id,
  type: "function",
  z: TAB,
  g: group,
  name,
  func,
  outputs,
  timeout: 0,
  noerr: 0,
  initialize: "",
  finalize: "",
  libs: [],
  x,
  y,
  wires,
});

const invalidSource = `node.status({ fill: "red", shape: "ring", text: "origem inválida" });
node.error("weekly_docs_review_invalid_source", msg);
return null;`;

const recordResult = `const text = String(msg.payload ?? "").replace(/[\\r\\n]+/g, " ").trim().slice(0, 300);
const source = text.match(/source=(manual|scheduled)/)?.[1] ?? "unknown";
const pending = /already pending/.test(text);
const accepted = /Documentation review (?:requested|already pending)/.test(text);
msg.weekly_docs_outcome = accepted ? (pending ? "coalesced" : "requested") : "invalid";
msg.weekly_docs_result = {
    version: 1,
    status: msg.weekly_docs_outcome,
    source,
    requested_at: Date.now()
};
return msg;`;

const recordAcceptedResult = `const result = msg.weekly_docs_result;
flow.set("weekly_docs_review_last_request_v1", result, "persistent");
node.status({ fill: result.status === "coalesced" ? "yellow" : "green", shape: result.status === "coalesced" ? "ring" : "dot", text: result.status === "coalesced" ? "solicitação agrupada" : "worker solicitado" });
node.log("weekly_docs_review_request status=" + result.status + " source=" + result.source);
return null;`;

const invalidResult = `node.status({ fill: "red", shape: "ring", text: "resposta não reconhecida" });
node.error("weekly_docs_review_result_unrecognized", msg);
return null;`;

const recordError = `const detail = String(msg.payload ?? msg.error?.message ?? "erro desconhecido").replace(/[\\r\\n]+/g, " ").slice(0, 240);
node.status({ fill: "red", shape: "ring", text: "solicitação falhou" });
node.error("weekly_docs_review_request_failed detail=" + detail, msg);
return null;`;

const recordCompletionOk = `node.status({ fill: "green", shape: "dot", text: "ponte finalizada" });
return null;`;

const recordCompletionFailed = `node.status({ fill: "red", shape: "ring", text: "ponte código " + String(msg.payload?.code ?? msg.payload ?? -1) });
if (msg._weekly_docs_test !== true) node.error("weekly_docs_review_bridge_exit_failed", { _msgid: msg._msgid });
return null;`;

const trackStatus = `const rawState = String(msg.payload ?? "unknown");
const state = rawState === "unavailable" ? "indisponível" : rawState;
const testMode = msg._weekly_docs_test === true;
const store = testMode ? undefined : "persistent";
const colors = { aguardando: "green", executando: "blue", sucesso: "green", falha: "red", ignorado: "yellow", parado: "grey", indisponível: "red" };
node.status({ fill: colors[state] ?? "grey", shape: state === "falha" || state === "indisponível" ? "ring" : "dot", text: "worker: " + state });
const key = testMode ? "weekly_docs_review_worker_incident_v2__test" : "weekly_docs_review_worker_incident_v2";
const legacyMigrationKey = "weekly_docs_review_notification_migration_v2";
const incidentKey = "weekly_docs_review_worker";
const previous = flow.get(key, store);
const output = [];
const envelope = (payload, title, message) => ({
    _global_observer_test: testMode,
    payload: { test_mode: testMode, incident_key: incidentKey, ...payload },
    alert: { title, message, copy_kind: payload.observer_kind }
});
if (["falha", "indisponível", "parado"].includes(state)) {
    if (previous?.active !== true) {
        flow.set(key, { version: 2, active: true, state, observed_at: Date.now() }, store);
        output.push(envelope(
            {
                observer_kind: "weekly_docs_worker_unavailable",
                persistent_notification_operation: "create",
                mobile_notification: true,
                worker_state: state
            },
            testMode ? "TESTE — Revisão documental indisponível" : "Revisão documental indisponível",
            "O worker da revisão documental semanal está " + state + ". O alerta será removido automaticamente quando o serviço voltar."
        ));
    }
} else if (["aguardando", "executando", "sucesso", "ignorado"].includes(state)) {
    if (previous?.active === true) {
        output.push(envelope(
            {
                observer_kind: "weekly_docs_worker_recovery",
                persistent_incident_kind: "weekly_docs_worker_unavailable",
                persistent_notification_operation: "dismiss",
                mobile_notification: false,
                resolution: "recovered",
                worker_state: state
            },
            testMode ? "TESTE — Revisão documental recuperada" : "Revisão documental recuperada",
            "O worker da revisão documental semanal voltou ao estado " + state + "."
        ));
    }
    flow.set(key, undefined, store);

    if (!testMode && flow.get(legacyMigrationKey, "persistent") !== true) {
        flow.set(legacyMigrationKey, true, "persistent");
        output.push({
            payload: {
                test_mode: false,
                observer_kind: "weekly_docs_worker_recovery",
                persistent_incident_kind: "node_error",
                persistent_notification_operation: "dismiss",
                mobile_notification: false,
                incident_key: "weekly_docs_review_tab_weekly_docs_review_track_status",
                resolution: "legacy_notification_migrated"
            },
            alert: {
                copy_kind: "weekly_docs_worker_recovery",
                title: "Revisão documental recuperada",
                message: "O alerta legado do worker foi encerrado."
            }
        });
    }
}
// A failed run is recorded only in last_result: the worker returns to "waiting" at once,
// so the state above never shows it. One alert per failed run (keyed by last_started),
// dismissed by the next successful run. Skipped runs neither alert nor dismiss.
const attributes = msg.data?.attributes ?? {};
const runKey = testMode ? "weekly_docs_review_run_incident_v1__test" : "weekly_docs_review_run_incident_v1";
const run = flow.get(runKey, store);
const lastResult = String(attributes.last_result ?? "");
const lastStarted = String(attributes.last_started ?? "");
// While a run is starting or running, last_started is new but last_result still belongs to
// the previous run: only a result finished at or after last_started is this run's outcome.
const lastFinished = String(attributes.last_finished ?? "");
const finishedThisRun = lastStarted !== "" && lastFinished !== "" && Date.parse(lastFinished) >= Date.parse(lastStarted);
const rawReason = String(attributes.last_reason ?? "");
const reason = /^[a-z][a-z0-9_]{0,47}$/.test(rawReason) ? rawReason : "motivo_nao_informado";
const reasonText = {
    codex_auth_stale: "login do Codex vencido no agendador",
    provider_usage_limit: "créditos do Codex esgotados",
    agent_incomplete: "o agente terminou sem recibo de conclusão",
    timeout: "tempo máximo excedido",
    process_failed: "o agente falhou",
    process_start_failed: "o agente não iniciou",
    unapproved_paths: "o agente alterou arquivos fora da documentação",
    validation_failed: "a validação recusou a alteração"
}[reason] ?? reason;
if (finishedThisRun && lastResult === "failed" && run?.alerted_started !== lastStarted) {
    flow.set(runKey, { version: 1, active: true, alerted_started: lastStarted, reason }, store);
    output.push(envelope(
        {
            observer_kind: "weekly_docs_review_run_failed",
            incident_key: "weekly_docs_review_run",
            persistent_notification_operation: "create",
            mobile_notification: true,
            run_reason: reason
        },
        testMode ? "TESTE — Revisão documental falhou" : "Revisão documental falhou",
        "A revisão documental semanal falhou: " + reasonText + " (" + reason + "). O aviso sai quando uma revisão terminar com sucesso."
    ));
} else if (finishedThisRun && ["success", "no_changes"].includes(lastResult) && run?.active === true) {
    flow.set(runKey, { version: 1, active: false, alerted_started: run.alerted_started }, store);
    output.push(envelope(
        {
            observer_kind: "weekly_docs_review_run_recovery",
            incident_key: "weekly_docs_review_run",
            persistent_incident_kind: "weekly_docs_review_run_failed",
            persistent_notification_operation: "dismiss",
            mobile_notification: false,
            resolution: "recovered"
        },
        testMode ? "TESTE — Revisão documental recuperada" : "Revisão documental recuperada",
        "Uma revisão documental terminou com sucesso."
    ));
}
return output.length ? [output] : null;`;

const resetTest = `flow.set("weekly_docs_review_last_dry_run_v1", {
    version: 1,
    reset: true,
    simulated: true,
    dispatched: false,
    completed_at: Date.now()
});
flow.set("weekly_docs_review_worker_incident_v2__test", undefined);
flow.set("weekly_docs_review_run_incident_v1__test", undefined);
node.status({ fill: "grey", shape: "ring", text: "estado de teste resetado" });
return null;`;

const dryRunTerminal = `const result = {
    version: 1,
    simulated: true,
    dispatched: false,
    external_call_sent: false,
    worker_started: false,
    source: msg._weekly_docs_source ?? msg.payload?.source ?? "unknown",
    status: msg.payload?.status ?? "request_simulated",
    completed_at: Date.now()
};
flow.set("weekly_docs_review_last_dry_run_v1", result);
node.status({ fill: result.status === "failed" ? "yellow" : "green", shape: "dot", text: "TESTE: " + result.status + "; worker bloqueado" });
return null;`;

const productionNodes = [
  "weekly_docs_review_architecture",
  "weekly_docs_review_schedule",
  "weekly_docs_review_schedule_out",
  "weekly_docs_review_schedule_in",
  "weekly_docs_review_manual",
  "weekly_docs_review_mark_manual",
  "weekly_docs_review_source_switch",
  "weekly_docs_review_set_payload",
  "weekly_docs_review_invalid_source",
  "weekly_docs_review_test_mode_switch",
  "weekly_docs_review_status_watch",
  "weekly_docs_review_track_status",
  "weekly_docs_review_alert_out",
  "weekly_docs_review_test_worker_status_in",
  "weekly_docs_review_test_request_in",
  "weekly_docs_review_request",
  "weekly_docs_review_result",
  "weekly_docs_review_result_switch",
  "weekly_docs_review_result_state",
  "weekly_docs_review_invalid_result",
  "weekly_docs_review_error",
  "weekly_docs_review_error_switch",
  "weekly_docs_review_error_test",
  "weekly_docs_review_complete",
  "weekly_docs_review_complete_switch",
  "weekly_docs_review_complete_ok",
  "weekly_docs_review_complete_failed",
  "weekly_docs_review_dry_run_out",
  "weekly_docs_review_error_dry_run_out",
  "weekly_docs_review_test_failure_in",
];
const testNodes = [
  "weekly_docs_review_test_instructions",
  "weekly_docs_review_test_reset",
  "weekly_docs_review_test_reset_state",
  "weekly_docs_review_test_scheduled",
  "weekly_docs_review_test_manual",
  "weekly_docs_review_test_request_out",
  "weekly_docs_review_test_failure",
  "weekly_docs_review_test_failure_out",
  "weekly_docs_review_test_worker_unavailable",
  "weekly_docs_review_test_worker_recovered",
  "weekly_docs_review_test_run_failed",
  "weekly_docs_review_test_run_failed_out",
  "weekly_docs_review_test_run_recovered",
  "weekly_docs_review_test_run_recovered_out",
  "weekly_docs_review_test_worker_status_out",
  "weekly_docs_review_dry_run_in",
  "weekly_docs_review_dry_run_terminal",
];

const nodes = [
  {
    id: TAB,
    type: "tab",
    label: "revisao_documental_semanal",
    disabled: false,
    info: "Node-RED é a fonte única do agendamento e do acionamento manual. O worker isolado conserva Git, Codex, validação e credenciais fora deste container.",
    env: [],
  },
  {
    id: PRODUCTION_GROUP,
    type: "group",
    z: TAB,
    name: "1. Agendamento, painel e ponte para o worker isolado",
    style: { label: true, color: "#4d9a6a" },
    nodes: productionNodes,
    x: 64,
    y: 19,
    w: 2652,
    h: 412,
  },
  {
    id: TEST_GROUP,
    type: "group",
    z: TAB,
    name: "2. Testes manuais completos sem Codex, Git ou push",
    style: { label: true, color: "#7d6ba8" },
    nodes: testNodes,
    x: 84,
    y: 439,
    w: 1502,
    h: 392,
  },
  {
    id: "weekly_docs_review_architecture",
    type: "comment",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: architectureLabel,
    info: "O container Node-RED recebe apenas o diretório de gatilho e um helper allowlisted. Checkout, autenticação Codex, chave SSH e socket Docker não são expostos.",
    x: 780,
    y: 80,
    wires: [],
  },
  {
    id: "weekly_docs_review_schedule",
    type: "inject",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: scheduleLabel,
    props: [
      { p: "payload" },
      { p: "_weekly_docs_source", v: "scheduled", vt: "str" },
    ],
    repeat: "",
    crontab: scheduleCron,
    once: false,
    onceDelay: "0.1",
    topic: "",
    payload: "",
    payloadType: "date",
    x: 240,
    y: 160,
    wires: [["weekly_docs_review_schedule_out"]],
  },
  {
    id: "weekly_docs_review_schedule_out",
    type: "link out",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Agendamento → normalização",
    mode: "link",
    links: ["weekly_docs_review_schedule_in"],
    x: 435,
    y: 140,
    wires: [],
  },
  {
    id: "weekly_docs_review_schedule_in",
    type: "link in",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Receber agendamento",
    links: ["weekly_docs_review_schedule_out"],
    x: 535,
    y: 120,
    wires: [["weekly_docs_review_source_switch"]],
  },
  {
    id: "weekly_docs_review_manual",
    type: "server-state-changed",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Rodar pelo painel HA",
    server: SERVER,
    version: 6,
    outputs: 1,
    exposeAsEntityConfig: "",
    entities: { entity: ["input_button.weekly_documentation_review_run"], substring: [], regex: [] },
    outputInitially: false,
    stateType: "str",
    ifState: "",
    ifStateType: "str",
    ifStateOperator: "is",
    outputOnlyOnStateChange: true,
    for: "0",
    forType: "num",
    forUnits: "minutes",
    ignorePrevStateNull: true,
    ignorePrevStateUnknown: false,
    ignorePrevStateUnavailable: false,
    ignoreCurrentStateUnknown: true,
    ignoreCurrentStateUnavailable: true,
    outputProperties: [],
    x: 230,
    y: 230,
    wires: [["weekly_docs_review_mark_manual"]],
  },
  {
    id: "weekly_docs_review_mark_manual",
    type: "change",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Origem: solicitação manual",
    rules: [{ t: "set", p: "_weekly_docs_source", pt: "msg", to: "manual", tot: "str" }],
    action: "",
    property: "",
    from: "",
    to: "",
    reg: false,
    x: 490,
    y: 230,
    wires: [["weekly_docs_review_source_switch"]],
  },
  {
    id: "weekly_docs_review_status_watch",
    type: "server-state-changed",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Acompanhar status do worker",
    server: SERVER,
    version: 6,
    outputs: 1,
    exposeAsEntityConfig: "",
    entities: { entity: ["sensor.revisao_semanal_da_documentacao"], substring: [], regex: [] },
    outputInitially: true,
    stateType: "str",
    ifState: "",
    ifStateType: "str",
    ifStateOperator: "is",
    outputOnlyOnStateChange: false,
    for: "0",
    forType: "num",
    forUnits: "minutes",
    ignorePrevStateNull: false,
    ignorePrevStateUnknown: false,
    ignorePrevStateUnavailable: false,
    ignoreCurrentStateUnknown: false,
    ignoreCurrentStateUnavailable: false,
    outputProperties: [
      { property: "payload", propertyType: "msg", value: "", valueType: "entityState" },
      { property: "data", propertyType: "msg", value: "", valueType: "entity" },
    ],
    x: 250,
    y: 320,
    wires: [["weekly_docs_review_track_status"]],
  },
  functionNode("weekly_docs_review_track_status", PRODUCTION_GROUP, "Exibir lifecycle do worker", trackStatus, 1, 650, 320, [["weekly_docs_review_alert_out"]]),
  {
    id: "weekly_docs_review_alert_out",
    type: "link out",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Lifecycle do worker → observador global",
    mode: "link",
    links: ["global_observer_alert_to_dispatch_in"],
    x: 825,
    y: 320,
    wires: [],
  },
  {
    id: "weekly_docs_review_test_worker_status_in",
    type: "link in",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Receber lifecycle TESTE",
    links: [
      "weekly_docs_review_test_worker_status_out",
      "weekly_docs_review_test_run_failed_out",
      "weekly_docs_review_test_run_recovered_out",
    ],
    x: 435,
    y: 360,
    wires: [["weekly_docs_review_track_status"]],
  },
  {
    id: "weekly_docs_review_test_request_in",
    type: "link in",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Receber solicitação TESTE",
    links: ["weekly_docs_review_test_request_out"],
    x: 535,
    y: 160,
    wires: [["weekly_docs_review_source_switch"]],
  },
  {
    id: "weekly_docs_review_source_switch",
    type: "switch",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Origem é manual ou agendada?",
    property: "_weekly_docs_source",
    propertyType: "msg",
    rules: [
      { t: "eq", v: "manual", vt: "str" },
      { t: "eq", v: "scheduled", vt: "str" },
      { t: "else" },
    ],
    checkall: "true",
    repair: false,
    outputs: 3,
    x: 760,
    y: 180,
    wires: [["weekly_docs_review_set_payload"], ["weekly_docs_review_set_payload"], ["weekly_docs_review_invalid_source"]],
  },
  {
    id: "weekly_docs_review_set_payload",
    type: "change",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Contrato do helper: payload = origem",
    rules: [{ t: "set", p: "payload", pt: "msg", to: "_weekly_docs_source", tot: "msg" }],
    action: "",
    property: "",
    from: "",
    to: "",
    reg: false,
    x: 1050,
    y: 160,
    wires: [["weekly_docs_review_test_mode_switch"]],
  },
  functionNode("weekly_docs_review_invalid_source", PRODUCTION_GROUP, "Rejeitar origem inválida", invalidSource, 0, 1040, 230, []),
  {
    id: "weekly_docs_review_test_mode_switch",
    type: "switch",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Solicitação é TESTE?",
    property: "_weekly_docs_test",
    propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }],
    checkall: "true",
    repair: false,
    outputs: 2,
    x: 1320,
    y: 160,
    wires: [["weekly_docs_review_dry_run_out"], ["weekly_docs_review_request"]],
  },
  {
    id: "weekly_docs_review_request",
    type: "exec",
    z: TAB,
    g: PRODUCTION_GROUP,
    command: "/opt/request-weekly-docs-review.sh",
    addpay: "payload",
    append: "",
    useSpawn: "false",
    timer: "15",
    winHide: false,
    oldrc: false,
    name: "Solicitar worker isolado",
    x: 1580,
    y: 160,
    wires: [["weekly_docs_review_result"], ["weekly_docs_review_error_switch"], ["weekly_docs_review_complete_switch"]],
  },
  functionNode("weekly_docs_review_result", PRODUCTION_GROUP, "Normalizar resposta textual do helper", recordResult, 1, 1890, 100, [["weekly_docs_review_result_switch"]]),
  {
    id: "weekly_docs_review_result_switch",
    type: "switch",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Helper aceitou, agrupou ou rejeitou?",
    property: "weekly_docs_outcome",
    propertyType: "msg",
    rules: [{ t: "eq", v: "requested", vt: "str" }, { t: "eq", v: "coalesced", vt: "str" }, { t: "else" }],
    checkall: "true",
    repair: false,
    outputs: 3,
    x: 2250,
    y: 100,
    wires: [["weekly_docs_review_result_state"], ["weekly_docs_review_result_state"], ["weekly_docs_review_invalid_result"]],
  },
  functionNode("weekly_docs_review_result_state", PRODUCTION_GROUP, "Persistir solicitação aceita", recordAcceptedResult, 0, 2560, 60, []),
  functionNode("weekly_docs_review_invalid_result", PRODUCTION_GROUP, "Rejeitar resposta desconhecida", invalidResult, 0, 2560, 120, []),
  {
    id: "weekly_docs_review_error_switch",
    type: "switch",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Falha pertence a TESTE?",
    property: "_weekly_docs_test",
    propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }],
    checkall: "true",
    repair: false,
    outputs: 2,
    x: 1930,
    y: 240,
    wires: [["weekly_docs_review_error_test"], ["weekly_docs_review_error"]],
  },
  {
    id: "weekly_docs_review_error_test",
    type: "change",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Marcar falha sintética",
    rules: [
      { t: "set", p: "payload", pt: "msg", to: '{"status":"failed","detail":"synthetic bridge unavailable","source":"synthetic"}', tot: "json" },
    ],
    action: "",
    property: "",
    from: "",
    to: "",
    reg: false,
    x: 2190,
    y: 230,
    wires: [["weekly_docs_review_error_dry_run_out"]],
  },
  functionNode("weekly_docs_review_error", PRODUCTION_GROUP, "Registrar falha real", recordError, 0, 2190, 280, []),
  {
    id: "weekly_docs_review_complete_switch",
    type: "switch",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Código da ponte é zero?",
    property: "$number($exists(payload.code) ? payload.code : payload)",
    propertyType: "jsonata",
    rules: [{ t: "eq", v: "0", vt: "num" }, { t: "else" }],
    checkall: "true",
    repair: false,
    outputs: 2,
    x: 1930,
    y: 350,
    wires: [["weekly_docs_review_complete_ok"], ["weekly_docs_review_complete_failed"]],
  },
  functionNode("weekly_docs_review_complete_ok", PRODUCTION_GROUP, "Ponte finalizada", recordCompletionOk, 0, 2190, 330, []),
  functionNode("weekly_docs_review_complete_failed", PRODUCTION_GROUP, "Ponte terminou com falha", recordCompletionFailed, 0, 2190, 390, []),
  {
    id: "weekly_docs_review_dry_run_out",
    type: "link out",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "TESTE → terminal dry-run",
    mode: "link",
    links: ["weekly_docs_review_dry_run_in"],
    x: 1535,
    y: 230,
    wires: [],
  },
  {
    id: "weekly_docs_review_error_dry_run_out",
    type: "link out",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Falha TESTE → terminal dry-run",
    mode: "link",
    links: ["weekly_docs_review_dry_run_in"],
    x: 2465,
    y: 230,
    wires: [],
  },
  {
    id: "weekly_docs_review_test_failure_in",
    type: "link in",
    z: TAB,
    g: PRODUCTION_GROUP,
    name: "Receber falha TESTE",
    links: ["weekly_docs_review_test_failure_out"],
    x: 1795,
    y: 180,
    wires: [["weekly_docs_review_error_switch"]],
  },
  {
    id: "weekly_docs_review_test_instructions",
    type: "comment",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE: 1) reset 2) solicitação/falha, lifecycle indisponível→recuperado ou revisão falhou→concluída 3) confira os terminais dry-run",
    info: "Os cenários usam a mesma normalização e lifecycle da produção. O helper externo e a entrega central permanecem bloqueados e registram simulated=true/dispatched=false.",
    x: 780,
    y: 480,
    wires: [],
  },
  {
    id: "weekly_docs_review_test_reset",
    type: "inject",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 1: reset",
    props: [{ p: "payload" }],
    repeat: "",
    crontab: "",
    once: false,
    onceDelay: 0.1,
    topic: "",
    payload: "",
    payloadType: "date",
    x: 220,
    y: 540,
    wires: [["weekly_docs_review_test_reset_state"]],
  },
  functionNode("weekly_docs_review_test_reset_state", TEST_GROUP, "Resetar teste", resetTest, 0, 480, 540, []),
  {
    id: "weekly_docs_review_test_scheduled",
    type: "inject",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 2A: agendada",
    props: [
      { p: "_weekly_docs_source", v: "scheduled", vt: "str" },
      { p: "_weekly_docs_test", v: "true", vt: "bool" },
    ],
    repeat: "",
    crontab: "",
    once: false,
    onceDelay: 0.1,
    topic: "",
    payload: "",
    payloadType: "date",
    x: 230,
    y: 600,
    wires: [["weekly_docs_review_test_request_out"]],
  },
  {
    id: "weekly_docs_review_test_manual",
    type: "inject",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 2B: manual",
    props: [
      { p: "_weekly_docs_source", v: "manual", vt: "str" },
      { p: "_weekly_docs_test", v: "true", vt: "bool" },
    ],
    repeat: "",
    crontab: "",
    once: false,
    onceDelay: 0.1,
    topic: "",
    payload: "",
    payloadType: "date",
    x: 220,
    y: 650,
    wires: [["weekly_docs_review_test_request_out"]],
  },
  {
    id: "weekly_docs_review_test_request_out",
    type: "link out",
    z: TAB,
    g: TEST_GROUP,
    name: "Solicitação TESTE → normalização",
    mode: "link",
    links: ["weekly_docs_review_test_request_in"],
    x: 505,
    y: 625,
    wires: [],
  },
  {
    id: "weekly_docs_review_test_failure",
    type: "inject",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 2C: falha da ponte",
    props: [
      { p: "payload", v: "synthetic bridge unavailable", vt: "str" },
      { p: "_weekly_docs_test", v: "true", vt: "bool" },
      { p: "_weekly_docs_source", v: "manual", vt: "str" },
    ],
    repeat: "",
    crontab: "",
    once: false,
    onceDelay: 0.1,
    topic: "",
    payload: "",
    payloadType: "date",
    x: 780,
    y: 620,
    wires: [["weekly_docs_review_test_failure_out"]],
  },
  {
    id: "weekly_docs_review_test_failure_out",
    type: "link out",
    z: TAB,
    g: TEST_GROUP,
    name: "Falha TESTE → handler",
    mode: "link",
    links: ["weekly_docs_review_test_failure_in"],
    x: 1025,
    y: 620,
    wires: [],
  },
  {
    id: "weekly_docs_review_test_worker_unavailable",
    type: "inject",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 3A: worker indisponível",
    props: [
      { p: "payload", v: "indisponível", vt: "str" },
      { p: "_weekly_docs_test", v: "true", vt: "bool" },
    ],
    repeat: "",
    crontab: "",
    once: false,
    onceDelay: 0.1,
    topic: "",
    payload: "",
    payloadType: "date",
    x: 780,
    y: 730,
    wires: [["weekly_docs_review_test_worker_status_out"]],
  },
  {
    id: "weekly_docs_review_test_worker_recovered",
    type: "inject",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 3B: worker recuperado",
    props: [
      { p: "payload", v: "aguardando", vt: "str" },
      { p: "_weekly_docs_test", v: "true", vt: "bool" },
    ],
    repeat: "",
    crontab: "",
    once: false,
    onceDelay: 0.1,
    topic: "",
    payload: "",
    payloadType: "date",
    x: 1080,
    y: 730,
    wires: [["weekly_docs_review_test_worker_status_out"]],
  },
  {
    id: "weekly_docs_review_test_run_failed",
    type: "inject",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 3C: revisão falhou",
    props: [
      { p: "payload", v: "aguardando", vt: "str" },
      { p: "data", v: '{"attributes":{"last_result":"failed","last_started":"2026-01-05T08:30:00.000Z","last_finished":"2026-01-05T08:35:00.000Z","last_reason":"codex_auth_stale"}}', vt: "json" },
      { p: "_weekly_docs_test", v: "true", vt: "bool" },
    ],
    repeat: "",
    crontab: "",
    once: false,
    onceDelay: 0.1,
    topic: "",
    payload: "",
    payloadType: "date",
    x: 780,
    y: 790,
    wires: [["weekly_docs_review_test_run_failed_out"]],
  },
  {
    id: "weekly_docs_review_test_run_failed_out",
    type: "link out",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 3C → lifecycle",
    mode: "link",
    links: ["weekly_docs_review_test_worker_status_in"],
    x: 960,
    y: 790,
    wires: [],
  },
  {
    id: "weekly_docs_review_test_run_recovered",
    type: "inject",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 3D: revisão concluída",
    props: [
      { p: "payload", v: "aguardando", vt: "str" },
      { p: "data", v: '{"attributes":{"last_result":"success","last_started":"2026-01-05T08:30:00.000Z","last_finished":"2026-01-05T08:35:00.000Z","last_reason":""}}', vt: "json" },
      { p: "_weekly_docs_test", v: "true", vt: "bool" },
    ],
    repeat: "",
    crontab: "",
    once: false,
    onceDelay: 0.1,
    topic: "",
    payload: "",
    payloadType: "date",
    x: 1180,
    y: 790,
    wires: [["weekly_docs_review_test_run_recovered_out"]],
  },
  {
    id: "weekly_docs_review_test_run_recovered_out",
    type: "link out",
    z: TAB,
    g: TEST_GROUP,
    name: "TESTE 3D → lifecycle",
    mode: "link",
    links: ["weekly_docs_review_test_worker_status_in"],
    x: 1360,
    y: 790,
    wires: [],
  },
  {
    id: "weekly_docs_review_test_worker_status_out",
    type: "link out",
    z: TAB,
    g: TEST_GROUP,
    name: "Lifecycle TESTE → produção",
    mode: "link",
    links: ["weekly_docs_review_test_worker_status_in"],
    x: 1250,
    y: 730,
    wires: [],
  },
  {
    id: "weekly_docs_review_dry_run_in",
    type: "link in",
    z: TAB,
    g: TEST_GROUP,
    name: "Receber terminal TESTE",
    links: ["weekly_docs_review_dry_run_out", "weekly_docs_review_error_dry_run_out"],
    x: 1175,
    y: 560,
    wires: [["weekly_docs_review_dry_run_terminal"]],
  },
  functionNode("weekly_docs_review_dry_run_terminal", TEST_GROUP, "TESTE FINAL: worker bloqueado", dryRunTerminal, 0, 1420, 560, []),
];

// A nodes-only API deployment may reorder object fields on unrelated tabs.
// Retain that order without reviving removed fields or reordering arrays.
function inSourceOrder(source, value) {
  if (Array.isArray(value)) return value.map((item, i) => inSourceOrder(source?.[i], item));
  if (value === null || typeof value !== "object") return value;
  const keys = new Set([...Object.keys(source ?? {}), ...Object.keys(value)]);
  return Object.fromEntries([...keys].filter(key => Object.hasOwn(value, key))
    .map(key => [key, inSourceOrder(source?.[key], value[key])]));
}

const replacements = new Map(nodes.map((node) => [node.id, node]));
const installed = new Set();
const updated = [];
let lastOwnedIndex = -1;
for (const node of flows) {
  if (!ownedIds.has(node.id)) {
    updated.push(node);
    continue;
  }
  const replacement = replacements.get(node.id);
  if (replacement) {
    updated.push(inSourceOrder(node, replacement));
    installed.add(node.id);
    lastOwnedIndex = updated.length - 1;
  }
}
const missing = nodes.filter((node) => !installed.has(node.id));
updated.splice(lastOwnedIndex + 1, 0, ...missing);
const observerInput = updated.find((node) => node.id === "global_observer_alert_to_dispatch_in");
if (observerInput) {
  const links = [...new Set((observerInput.links ?? []).filter((id) => id !== "weekly_docs_review_alert_out"))];
  const insertion = links.findIndex((id) => id.startsWith("notification_hub_"));
  links.splice(insertion < 0 ? links.length : insertion, 0, "weekly_docs_review_alert_out");
  observerInput.links = links;
}
fs.writeFileSync(outputPath, `${JSON.stringify(updated, null, 4)}${finalNewline}`);
console.log(`Installed ${nodes.length} weekly documentation review nodes in ${outputPath}`);
