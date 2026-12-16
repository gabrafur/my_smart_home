#!/usr/bin/env node
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { NOTIFICATION_LANGUAGES } from "./notification-format.mjs";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

const TAB = "vehicle_lock_reminder_tab";
const PREFIX = "vehicle_lock_reminder_";
const SERVER = "4126427d5e161a03";
const LOCK = "lock.vehicle_primary_door_lock";
const ENGINE = "binary_sensor.vehicle_primary_engine";
const LOCK_INTENT = "input_button.vehicle_primary_lock_now";
const SCHEDULE = { hour: 21, minute: 30, end: "08:00" };
const localTime = [SCHEDULE.hour, SCHEDULE.minute].map((part) => String(part).padStart(2, "0")).join(":");
const source = (name) => fs.readFileSync(new URL(`./functions/vehicle-lock-reminder-${name}.js`, import.meta.url), "utf8").trimEnd();

export function installVehicleLockReminder(flows) {
  const nodes = [{
    id: TAB, type: "tab", label: "lembrete_travar_carro", disabled: false,
    info: `Verifica a trava às ${localTime} locais e acompanha o motor até ${SCHEDULE.end}. O aviso exige motor desligado e fechadura destravada. Cada novo ciclo observado rearma o aviso. TESTE não envia push nem chama o veículo.`,
    env: [
      { name: "REMINDER_START_TIME", value: localTime, type: "str" },
      { name: "REMINDER_END_TIME", value: SCHEDULE.end, type: "str" },
    ],
  }];
  const groups = new Map();
  const id = (name) => PREFIX + name;
  const group = (key, name, x, y, w, h, z = TAB) => {
    const entry = {
      id: id(key), type: "group", z, name,
      style: { label: true, "label-position": "nw", color: "#1f2937", stroke: "#0f766e" },
      nodes: [], x, y, w, h,
    };
    groups.set(key, entry);
    nodes.push(entry);
  };
  const add = (key, kind, type, name, x, y, targets, config = {}) => {
    const owner = groups.get(kind);
    owner.nodes.push(id(key));
    nodes.push({
      id: id(key), type, z: owner.z, g: owner.id, name, ...config, x, y,
      wires: targets.map((output) => output.map(id)),
    });
  };
  const inject = (key, kind, name, x, y, target, properties, config = {}) =>
    add(key, kind, "inject", name, x, y, [[target]], {
      props: properties, repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", ...config,
    });
  const change = (key, kind, name, x, y, target, rules) =>
    add(key, kind, "change", name, x, y, [[target]], { rules, action: "", property: "", from: "", to: "", reg: false });
  const sw = (key, kind, name, x, y, property, rules, targets, propertyType = "msg") =>
    add(key, kind, "switch", name, x, y, targets, {
      property, propertyType, rules, checkall: "false", repair: false, outputs: rules.length,
    });
  const linkOut = (key, kind, name, x, y, target) =>
    add(key, kind, "link out", name, x, y, [], { mode: "link", links: [id(target)] });
  const linkIn = (key, kind, name, x, y, origins, target) =>
    add(key, kind, "link in", name, x, y, [[target]], { links: origins.map(id) });
  const fn = (key, kind, name, x, y, func, targets) =>
    add(key, kind, "function", name, x, y, targets, {
      func, outputs: Math.max(1, targets.length), timeout: 0, noerr: 0, initialize: "", finalize: "", libs: [],
    });
  const property = (p, v, vt = "str") => ({ p, v, vt });
  const set = (p, to, tot = "str") => ({ t: "set", p, pt: "msg", to, tot });
  const is = (value) => ({ t: "eq", v: value, vt: "str" });

  group("policy", "0. Agenda e mudanças reportadas pelo carro", 64, 20, 915, 165);
  add("policy_notes", "policy", "comment", `Janela noturna • ${localTime} até ${SCHEDULE.end}`, 312, 55, [], {
    info: "A agenda diária usa o fuso local do Node-RED. A janela termina às 08h00, inclusive para responder. Ajuste a agenda na fonte geradora. Cada novo ciclo observado do motor permite outro aviso quando estacionado e destravado.",
  });
  inject("schedule", "policy", `Agenda diária • ${localTime}`, 240, 110, "state_out",
    [property("reminder_event", "schedule"), property("test_mode", "false", "bool")],
    { crontab: `${SCHEDULE.minute} ${SCHEDULE.hour} * * *` });
  add("changes", "policy", "server-state-changed", "Motor ou trava mudou", 245, 150, [["state_out"]], {
    server: SERVER, version: 6, outputs: 1, exposeAsEntityConfig: "",
    entities: { entity: [ENGINE, LOCK], substring: [], regex: [] },
    outputInitially: true, outputOnlyOnStateChange: true, stateType: "str",
    ifState: "", ifStateType: "str", ifStateOperator: "is",
    for: "0", forType: "num", forUnits: "minutes",
    ignorePrevStateNull: false, ignorePrevStateUnknown: false, ignorePrevStateUnavailable: false,
    ignoreCurrentStateUnknown: false, ignoreCurrentStateUnavailable: false,
    outputProperties: [
      { property: "reminder_event", propertyType: "msg", value: "observe", valueType: "str" },
      { property: "test_mode", propertyType: "msg", value: "false", valueType: "bool" },
    ],
  });
  linkOut("state_out", "policy", "Agenda ou mudança → ler carro", 550, 130, "read_in");

  group("read_group", "1. Ler motor e fechadura; revalidar antes de travar", 64, 235, 1510, 165);
  linkIn("read_in", "read_group", "Receber pedido de leitura", 115, 295,
    ["state_out", "reread_out", "watch_probe"], "read");
  add("read", "read_group", "ha-get-entities", "Ler motor e trava no cache do HA", 300, 295, [["snapshot"]], {
    server: SERVER, version: 1, rules: [{
      condition: "state_object", property: "entity_id", logic: "includes", value: [ENGINE, LOCK].join(", "), valueType: "str",
    }],
    outputType: "array", outputEmptyResults: true,
    outputLocationType: "msg", outputLocation: "reminder_entities", outputResultsCount: 1, blockInputOverrides: true,
  });
  change("snapshot", "read_group", "Extrair estado das duas entidades", 610, 295, "phase", [
    set("reminder_reading", `{
      "engine": reminder_entities[entity_id = "${ENGINE}"][0].state,
      "lock": reminder_entities[entity_id = "${LOCK}"][0].state
    }`, "jsonata"),
  ]);
  linkIn("synthetic_in", "read_group", "Receber leitura sintética", 685, 360, ["synthetic_out"], "phase");
  sw("phase", "read_group", "É confirmação?", 885, 295, "reminder_event",
    [is("confirm"), { t: "else" }], [["still_unlocked"], ["check_out"]]);
  sw("still_unlocked", "read_group", "Motor desligado e destravado?", 1170, 270,
    'reminder_reading.engine = "off" and reminder_reading.lock = "unlocked"', [{ t: "true" }],
    [["confirm_out"]], "jsonata");
  linkOut("confirm_out", "read_group", "Confirmou com motor desligado e destravado → efeito", 1440, 270, "confirm_in");
  linkOut("check_out", "read_group", "Estado do carro → decidir aviso", 1140, 345, "check_in");

  group("notice_group", "2. Acompanhar ciclos, correlacionar resposta e avisar", 64, 450, 1410, 260);
  add("answer_event", "notice_group", "server-events", "Resposta da notificação", 210, 555, [["answer_adapter"]], {
    server: SERVER, version: 3, eventType: "mobile_app_notification_action", eventData: "",
    exposeAsEntityConfig: "", waitForRunning: true,
    outputProperties: [{ property: "payload", propertyType: "msg", value: "", valueType: "eventData" }],
  });
  change("answer_adapter", "notice_group", "Extrair ação do celular", 460, 555, "lifecycle",
    [set("reminder_event", "answer"), set("test_mode", "false", "bool"),
      set("reminder_action", "$exists(payload.event.action) ? payload.event.action : payload.action", "jsonata")]);
  linkIn("check_in", "notice_group", "Receber estado do carro", 465, 495, ["check_out"], "lifecycle");
  linkIn("test_lifecycle_in", "notice_group", "Receber escolha ou reset de TESTE", 465, 660, ["test_lifecycle_out"], "lifecycle");
  fn("lifecycle", "notice_group", "Aviso por ciclo e resposta válida", 740, 555, source("lifecycle"), [["notice"], ["reread_gate"]]);

  const labels = NOTIFICATION_LANGUAGES.resident_primary === "en" ? ["Lock", "Don't lock"] : ["Travar", "Não travar"];
  const notification = `{
    "source": "lembrete_travar_carro",
    "recipients": ["resident_primary"],
    "profile": "actionable",
    "title": "Carro: portas destravadas",
    "severity": "warning",
    "test_mode": test_mode,
    "translations": {
      "en": {
        "title": "Car: doors unlocked",
        "message": "The car last reported that its doors were unlocked. What to do: press and hold this notification to choose Lock or Don't lock."
      }
    },
    "data": {
      "tag": "vehicle_lock_reminder",
      "actions": [
        {"action": reminder_token & "_LOCK", "title": ${JSON.stringify(labels[0])}},
        {"action": reminder_token & "_DECLINE", "title": ${JSON.stringify(labels[1])}}
      ]
    }
  }`;
  change("notice", "notice_group", "Montar aviso bilíngue e opções", 1035, 520, "mobile_hub", [
    set("payload", "O último estado informado indica que as portas do carro estão destravadas. O que fazer: toque e segure esta notificação para escolher Travar ou Não travar."),
    set("notification", notification, "jsonata"),
  ]);
  add("mobile_hub", "notice_group", "link call", "Hub móvel → resident_primary", 1325, 520, [[]], {
    linkType: "static", links: ["notification_hub_mobile_in"], timeout: "180",
  });
  sw("reread_gate", "notice_group", "Confirmação de TESTE?", 1045, 610, "test_mode",
    [{ t: "false" }, { t: "true" }], [["reread_out"], ["test_reread_out"]]);
  linkOut("reread_out", "notice_group", "Confirmou → reler fechadura", 1310, 595, "read_in");
  linkOut("test_reread_out", "notice_group", "Confirmou TESTE → reler simulação", 1310, 650, "test_reread_in");

  group("effect_group", "3. Encaminhar a intenção ao comando existente ou ao dry-run", 64, 760, 865, 155);
  linkIn("confirm_in", "effect_group", "Receber confirmação com fechadura destravada", 114, 825, ["confirm_out"], "effect_gate");
  sw("effect_gate", "effect_group", "Comando de produção ou TESTE?", 355, 825, "test_mode",
    [{ t: "false" }, { t: "true" }], [["press"], ["dry_run"]]);
  add("press", "effect_group", "api-call-service", "Pedir TRAVAR pelo controle do carro", 730, 805, [[]], {
    server: SERVER, version: 7, debugenabled: false, action: "input_button.press",
    floorId: [], areaId: [], deviceId: [], entityId: [LOCK_INTENT], labelId: [],
    data: "", dataType: "json", mergeContext: "", mustacheAltTags: false,
    outputProperties: [], queue: "none", blockInputOverrides: true, domain: "input_button", service: "press",
  });
  fn("dry_run", "effect_group", "TESTE: registrar pedido simulado", 730, 865, `flow.set(
    "vehicle_lock_reminder_last_dry_run",
    { action: "lock", simulated: true, dispatched: false },
    "memoryOnly"
);
node.status({ fill: "blue", shape: "dot", text: "travar simulado; nenhum serviço chamado" });
return null;`, [[]]);

  group("test_group", "4. TESTE manual sem notificação ou comando real", 64, 965, 1120, 520);
  add("test_help", "test_group", "comment", "TESTE: reset → estado → agenda → resposta", 345, 1005, [], {
    info: "Relógio sintético fixo em uma noite às 21h30. Reset → Destravado → Agenda → Travar: pedido simulado. Reset → Motor ligado → Destravado → Agenda: sem aviso até Motor desligado. Outro ciclo Motor ligado → Motor desligado rearma. Se Travado ao desligar, Destravado avisa. Não travar encerra a pergunta. Ao confirmar depois de Travado, Indisponível ou Motor ligado, nenhum comando. Repetir resposta também não comanda.",
  });
  const testMode = property("test_mode", "true", "bool");
  const testTime = property("reminder_now", String(Date.parse("2026-08-03T00:30:00Z")), "num");
  for (const [key, label, event, value, valueProperty, y] of [
    ["test_schedule", "TESTE: agenda 21h30", "schedule", null, null, 1060],
    ["test_unlocked", "TESTE: destravado", "observe", "unlocked", "reminder_test_lock", 1105],
    ["test_locked", "TESTE: travado", "observe", "locked", "reminder_test_lock", 1150],
    ["test_unavailable", "TESTE: trava indisponível", "observe", "unavailable", "reminder_test_lock", 1195],
    ["test_engine_on", "TESTE: motor ligado", "observe", "on", "reminder_test_engine", 1240],
    ["test_engine_off", "TESTE: motor desligado", "observe", "off", "reminder_test_engine", 1285],
    ["test_reset", "TESTE: reset", "reset", null, null, 1345],
    ["test_confirm", "TESTE: Travar", "answer", "LOCK", "reminder_choice", 1390],
    ["test_decline", "TESTE: Não travar", "answer", "DECLINE", "reminder_choice", 1435],
  ]) {
    const values = [testMode, testTime, property("reminder_event", event)];
    if (valueProperty) values.push(property(valueProperty, value));
    const target = event === "schedule" || event === "observe" ? "test_reading" : "test_lifecycle_out";
    inject(key, "test_group", label, 240, y, target, values);
  }
  fn("test_reading", "test_group", "Acumular e reler estado sintético", 675, 1165, source("test-reading"), [["synthetic_out"]]);
  linkIn("test_reread_in", "test_group", "Reler estado de TESTE", 465, 1290, ["test_reread_out"], "test_reading");
  linkOut("synthetic_out", "test_group", "Leitura de TESTE → avaliar", 1050, 1165, "synthetic_in");
  linkOut("test_lifecycle_out", "test_group", "Ação de TESTE → lifecycle", 535, 1390, "test_lifecycle_in");

  group("watch_group", "Vigiar o lembrete do carro • sonda a cada 5 min, tolerância de 10 min",
    64, 2990, 1200, 310, "global_flow_observer_tab");
  const tolerance = 10;
  const deadline = new Date(Date.UTC(2000, 0, 1, SCHEDULE.hour, SCHEDULE.minute + tolerance))
    .toISOString().slice(11, 16);
  const policy = [
    property("start", localTime), property("end", SCHEDULE.end), property("deadline", deadline),
    property("limit_ms", String(tolerance * 60000), "num"),
  ];
  inject("watch_tick", "watch_group", "A cada 5 min • janela noturna", 280, 3050, "watch",
    [...policy, property("test_mode", "false", "bool")], { crontab: "*/5 * * * *" });
  for (const [scenario, label, y] of [
    ["reset", "1. Reset", 3110], ["stall", "2. Sem resposta", 3170], ["healthy", "3. Recuperado", 3230],
  ]) {
    inject("watch_" + scenario, "watch_group", "TESTE: " + label, 280, y, "watch",
      [...policy, testMode, property("scenario", scenario)]);
  }
  fn("watch", "watch_group", "Conferir agenda e última resposta", 680, 3140,
    source("watchdog"), [["watch_probe"], ["watch_alert"]]);
  linkOut("watch_probe", "watch_group", "Sonda passiva → leitura do carro", 965, 3090, "read_in");
  add("watch_alert", "watch_group", "link out", "Falha ou encerramento → monitor global",
    965, 3200, [], { mode: "link", links: ["global_observer_alert_to_dispatch_in"] });

  const owned = (node) => node.id.startsWith(PREFIX);
  return reconcileGeneratedFlows(flows, [...flows.filter((node) => !owned(node)), ...nodes], { isOwned: owned });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = process.argv[2] ?? new URL("../flows.json", import.meta.url);
  const output = process.argv[3] ?? input;
  const flows = JSON.parse(fs.readFileSync(input, "utf8"));
  fs.writeFileSync(output, `${JSON.stringify(installVehicleLockReminder(flows), null, 4)}\n`);
}
