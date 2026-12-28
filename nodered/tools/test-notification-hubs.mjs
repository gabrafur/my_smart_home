import { withNotificationTimingSource } from "./notification-timing.mjs";
import { withNotificationFormatSource } from "./notification-format.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import jsonata from "jsonata";
import { installRtxSafeAvailability } from "./install-rtx-safe-availability.mjs";

import {
  NOTIFICATION_HUBS,
  NOTIFICATION_MIGRATIONS,
  RETIRED_NOTIFICATION_IDS,
  INFRASTRUCTURE_SECONDARY_CALLERS,
  installNotificationHubs,
  restoreGeneratedWireRoutes,
} from "./install-notification-hubs.mjs";

const sourceFlows = JSON.parse(fs.readFileSync(process.env.GLOBAL_OBSERVER_TEST_FLOW ?? new URL("../flows.json", import.meta.url), "utf8"));
const sourceById = new Map(sourceFlows.map((candidate) => [candidate.id, candidate]));
assert.match(sourceById.get("security_visual_notification_catalog")?.func ?? "", /pending/,
  "o catálogo precisa preservar a mensagem de confirmação pendente");
for (const id of ["2818bf202b397612", "light_notify_on_secondary"]) {
  const payloadRule = sourceById.get(id)?.rules?.find((rule) => rule.p === "payload");
  assert.equal(payloadRule?.to, "notification_copy.message", `${id}: a entrega usa o catálogo`);
  const copyRule = sourceById.get(id)?.rules?.find((rule) => rule.p === "notification_copy");
  assert.match(copyRule?.to ?? "", /actuator_confirmation_pending/, `${id}: a confirmação usa o estado final`);
}
const migrated = installNotificationHubs(structuredClone(sourceFlows));
const repeated = installNotificationHubs(structuredClone(migrated));
assert.deepEqual(repeated, migrated, "o gerador dos hubs precisa ser idempotente");
const runtimeRoundTrip = structuredClone(migrated);
for (const candidate of runtimeRoundTrip) {
  if (candidate.type === "group") delete candidate.notification_hub_layout_version;
}
const afterRuntimeRoundTrip = installNotificationHubs(structuredClone(runtimeRoundTrip));
assert.deepEqual(
  afterRuntimeRoundTrip,
  runtimeRoundTrip,
  "a serialização do Node-RED não pode reaplicar deslocamento nem metadado visual dos hubs",
);

const orphanRouteOut = "notification_hub_wire_out_123456789abc";
const orphanRouteIn = "notification_hub_wire_in_123456789abc";
const orphanRouteFixture = [
  { id: "route-tab", type: "tab", label: "route" },
  { id: "route-group", type: "group", z: "route-tab", nodes: [orphanRouteOut, orphanRouteIn, "route-target"] },
  { id: orphanRouteOut, type: "link out", z: "route-tab", g: "route-group", links: [orphanRouteIn], wires: [] },
  { id: orphanRouteIn, type: "link in", z: "route-tab", g: "route-group", links: [orphanRouteOut], wires: [["route-target"]] },
  { id: "route-target", type: "function", z: "route-tab", g: "route-group", wires: [[]] },
];
const restoredOrphanRoute = restoreGeneratedWireRoutes(structuredClone(orphanRouteFixture));
assert.equal(restoredOrphanRoute.some((candidate) => candidate.id === orphanRouteOut), false);
assert.equal(restoredOrphanRoute.some((candidate) => candidate.id === orphanRouteIn), false);
assert.deepEqual(restoredOrphanRoute.find((candidate) => candidate.id === "route-group").nodes, ["route-target"]);

const orphanWithoutTarget = structuredClone(orphanRouteFixture);
orphanWithoutTarget.find((candidate) => candidate.id === orphanRouteIn).wires = [[]];
const restoredOrphanWithoutTarget = restoreGeneratedWireRoutes(orphanWithoutTarget);
assert.equal(restoredOrphanWithoutTarget.some((candidate) => candidate.id === orphanRouteOut), false);
assert.equal(restoredOrphanWithoutTarget.some((candidate) => candidate.id === orphanRouteIn), false);
assert.deepEqual(
  restoredOrphanWithoutTarget.find((candidate) => candidate.id === "route-group").nodes,
  ["route-target"],
);

const byId = new Map(migrated.map((node) => [node.id, node]));
assert.equal(byId.size, migrated.length, "IDs duplicados após instalar os hubs");
// Resolved Codex conditions leave nothing in Home Assistant: forecast and usage
// each keep one notice, the forecast recovery dismisses it, and usage back to
// normal dismisses the usage notice.
{
  const rule = byId.get("codex_alert_persistent").rules.find((entry) => entry.p === "notification");
  const notice = async (kind) => jsonata(rule.to).evaluate({ alert: { kind, title: "t" }, _codex_test: false });
  for (const [kind, id, operation] of [
    ["forecast_warning", "codex_alert_forecast", "create"], ["forecast_critical", "codex_alert_forecast", "create"],
    ["recovery", "codex_alert_forecast", "dismiss"], ["usage_warning", "codex_alert_usage", "create"],
    ["critical", "codex_alert_usage", "create"], ["cache_low", "codex_alert_cache_low", "create"],
  ]) {
    const result = await notice(kind);
    assert.equal(result.notification_id, id, kind);
    assert.equal(result.operation, operation, kind);
  }
  assert.match(byId.get("codex_usage_alert_clear").rules.map((entry) => String(entry.to ?? "")).join("\n"),
    /"operation":"dismiss".*"notification_id":"codex_alert_usage"/);
}
const node = (id) => {
  const value = byId.get(id);
  assert.ok(value, `node ausente: ${id}`);
  return value;
};

for (const [channel, expectedLabel] of [
  ["mobile", "hub_notificacoes_moveis"],
  ["alexa", "hub_notificacoes_alexa"],
  ["persistent", "hub_notificacoes_persistentes_ha"],
]) {
  assert.equal(node(NOTIFICATION_HUBS[channel].tab).type, "tab");
  assert.equal(node(NOTIFICATION_HUBS[channel].tab).label, expectedLabel);
  assert.equal(node(NOTIFICATION_HUBS[channel].input).type, "link in");
}

const expectedEffects = new Map([
  ["notification_hub_mobile_primary_simple", [NOTIFICATION_HUBS.mobile.tab, "public_bindings.call", "all", /"role":"mobile_primary","action":"notify_3"/]],
  ["notification_hub_mobile_secondary_simple", [NOTIFICATION_HUBS.mobile.tab, "public_bindings.call", "all", /"role":"mobile_secondary","action":"notify_2"/]],
  ["notification_hub_mobile_primary_actionable", [NOTIFICATION_HUBS.mobile.tab, "public_bindings.call", "all", /"role":"mobile_primary","action":"notify_actionable"/]],
  ["notification_hub_mobile_secondary_actionable", [NOTIFICATION_HUBS.mobile.tab, "public_bindings.call", "all", /"role":"mobile_secondary","action":"notify_actionable"/]],
  ["notification_hub_mobile_primary_background", [NOTIFICATION_HUBS.mobile.tab, "public_bindings.call", "first", /"role":"mobile_primary","action":"notify_3"/]],
  ["notification_hub_mobile_secondary_background", [NOTIFICATION_HUBS.mobile.tab, "public_bindings.call", "first", /"role":"mobile_secondary","action":"notify_2"/]],
  ["notification_hub_alexa_service", [NOTIFICATION_HUBS.alexa.tab, "public_bindings.call", "all", /"role":"mobile_primary","action":"notify"/]],
  ["notification_hub_alexa_lighting", [NOTIFICATION_HUBS.alexa.tab, "public_bindings.call", "none", /"role":"mobile_primary","action":"notify"/]],
  ["notification_hub_persistent_create_queued", [NOTIFICATION_HUBS.persistent.tab, "persistent_notification.create", "all", /notification_id/]],
  ["notification_hub_persistent_create_immediate", [NOTIFICATION_HUBS.persistent.tab, "persistent_notification.create", "none", /notification_id/]],
  ["notification_hub_persistent_dismiss_queued", [NOTIFICATION_HUBS.persistent.tab, "persistent_notification.dismiss", "all", /notification_id/]],
  ["notification_hub_persistent_dismiss_immediate", [NOTIFICATION_HUBS.persistent.tab, "persistent_notification.dismiss", "none", /notification_id/]],
]);

const notificationEffects = migrated.filter((candidate) => {
  if (candidate.type !== "api-call-service") return false;
  if (String(candidate.action ?? "").startsWith("persistent_notification.")) return true;
  return candidate.action === "public_bindings.call" && /"action":"notify/.test(String(candidate.data ?? ""));
});
assert.deepEqual(
  notificationEffects.map(({ id }) => id).sort(),
  [...expectedEffects.keys()].sort(),
  "toda saída real deve existir exclusivamente dentro dos três hubs",
);
for (const [id, [tab, action, queue, dataPattern]] of expectedEffects) {
  const effect = node(id);
  assert.equal(effect.z, tab, `${id}: tab canônico incorreto`);
  assert.equal(effect.action, action, `${id}: serviço alterado`);
  assert.equal(effect.queue, queue, `${id}: política de fila alterada`);
  assert.match(effect.data, dataPattern, `${id}: binding/metadata incorreto`);
}

const routing = node("notification_hub_alexa_delivery");
assert.equal(routing.property, "notification.source");
assert.deepEqual(routing.rules, [{ t: "eq", v: "iluminacao_externa", vt: "str" }, { t: "else" }]);
assert.deepEqual(routing.wires, [["notification_hub_alexa_lighting"], ["notification_hub_alexa_service"]]);
assert.ok(node("notification_hub_alexa_service_catch").scope.includes("notification_hub_alexa_lighting"));
assert.deepEqual(node("notification_hub_alexa_select_target").wires, [[routing.id]]);
const dashboardAlexaEvent = node("notification_hub_alexa_dashboard_event");
assert.equal(dashboardAlexaEvent.type, "server-events");
assert.equal(dashboardAlexaEvent.eventType, "alexa_text_announcement_requested");
assert.deepEqual(dashboardAlexaEvent.wires, [["notification_hub_alexa_dashboard_request"]]);
assert.deepEqual(
  node("notification_hub_alexa_dashboard_call").links,
  [NOTIFICATION_HUBS.alexa.input],
  "o painel deve atravessar a entrada canônica do hub Alexa",
);

assert.equal(NOTIFICATION_MIGRATIONS.length, 41, "a matriz explícita deve cobrir os 41 efeitos ativos fora do subflow legado");
assert.equal(new Set(NOTIFICATION_MIGRATIONS.map(({ id }) => id)).size, 41);
for (const id of RETIRED_NOTIFICATION_IDS) {
  for (const suffix of ["", "__hub_call", "__hub_result"]) {
    assert.equal(byId.has(id + suffix), false, `não reativar canal removido: ${id + suffix}`);
    assert.equal(sourceById.has(id + suffix), false);
  }
}
for (const migration of NOTIFICATION_MIGRATIONS) {
  const adapter = node(migration.id);
  const call = node(`${migration.id}__hub_call`);
  assert.equal(adapter.type, "change", `${migration.id}: o efeito antigo deve virar adaptador visual`);
  assert.equal(call.type, "link call", `${migration.id}: chamada canônica ausente`);
  assert.deepEqual(call.links, [NOTIFICATION_HUBS[migration.channel].input]);
  const contract = adapter.rules.find((rule) => rule.p === "notification");
  assert.ok(contract, `${migration.id}: contrato msg.notification ausente`);
  assert.match(contract.to, new RegExp(`"source":"${migration.source}"`));
  if (migration.channel === "mobile") {
    if (migration.recipientsExpression) {
      const adapt = jsonata(contract.to);
      const alert = { title: "Carro: resultado", severity: "critical",
        translations: { en: { title: "Car: result", message: "Details" } } };
      for (const [climate, recipients] of [
        [true, ["resident_primary", "resident_secondary"]],
        [false, ["resident_primary"]],
        [undefined, ["resident_primary"]],
      ]) {
        const actual = await adapt.evaluate({ alert, vehicle_command_notice: { climate } });
        assert.deepEqual(actual.recipients, recipients);
        assert.deepEqual(actual.translations, alert.translations);
        assert.equal(actual.severity, alert.severity);
      }
    } else {
      assert.match(contract.to, new RegExp(`"recipients":\\["${migration.recipient}"\\]`));
    }
    assert.doesNotMatch(contract.to, /broadcast|"all"|"both"/i);
  }
  if (migration.channel === "alexa") {
    assert.match(contract.to, /"targets":\["voice_assistant_primary"\]/);
  }
}

for (const callerId of [
  "vpn_monitor_notify_dispatch",
  "vault_monitor_notify_dispatch",
  "internet_notify_down",
  "internet_notify_recovery",
  "zigbee_notify_effect",
  "tuya_notify_effect",
]) {
  assert.equal(node(callerId).type, "change", `${callerId}: subflow monolítico legado ainda presente`);
  const contractGate = node(`${callerId}__contract_gate`);
  assert.equal(contractGate.type, "switch");
  assert.ok(await jsonata(contractGate.property).evaluate({ _notification_hub_shared: { title: "Título", message: "Mensagem", id: "incidente" } }));
  for (const incomplete of [
    { message: "Mensagem", id: "incidente" },
    { title: "Título", id: "incidente" },
    { title: "Título", message: "Mensagem" },
  ]) assert.equal(await jsonata(contractGate.property).evaluate({ _notification_hub_shared: incomplete }), false,
    `${callerId}: contrato incompleto precisa bloquear todos os canais`);
  assert.deepEqual(contractGate.wires[1], [`${callerId}__contract_reject`]);
  const mobileContract = node(`${callerId}__mobile_prepare`).rules.find((rule) => rule.p === "notification").to;
  assert.match(mobileContract, /"recipients":\["resident_primary"\]/);
  if (INFRASTRUCTURE_SECONDARY_CALLERS.includes(callerId)) {
    const mobileSecondaryContract = node(`${callerId}__mobile_secondary_prepare`).rules.find((rule) => rule.p === "notification").to;
    assert.match(mobileSecondaryContract, /"recipients":\["resident_secondary"\]/);
    assert.doesNotMatch(mobileSecondaryContract, /broadcast|"all"|"both"/i);
    assert.deepEqual(node(`${callerId}__mobile_secondary_call`).links, [NOTIFICATION_HUBS.mobile.input]);
  } else {
    assert.equal(byId.has(`${callerId}__mobile_secondary_prepare`), false);
    assert.equal(byId.has(`${callerId}__mobile_secondary_call`), false);
  }
  assert.doesNotMatch(mobileContract, /broadcast|"all"|"both"/i);
  assert.deepEqual(node(`${callerId}__mobile_call`).links, [NOTIFICATION_HUBS.mobile.input]);
  assert.equal(byId.has(`${callerId}__alexa_call`), false);
  assert.deepEqual(node(`${callerId}__persistent_call`).links, [NOTIFICATION_HUBS.persistent.input]);
  assert.deepEqual(node(`${callerId}__dismiss_call`).links, [NOTIFICATION_HUBS.persistent.input]);
}
assert.equal(byId.has("infra_notify_all_mobiles"), false, "subflow monolítico precisa ser removido");
const rejectedInfrastructure = executeFunction("notification-hub-infrastructure-reject.js", { payload: "preservado" });
assert.equal(rejectedInfrastructure.result, null);
assert.match(rejectedInfrastructure.warnings[0], /título, mensagem ou id ausente/);

function assertRestrictedComposition(candidate) {
  const effects = candidate.filter((entry) => entry.type === "api-call-service" &&
    (String(entry.action ?? "").startsWith("persistent_notification.") ||
      (entry.action === "public_bindings.call" && /"action":"notify/.test(String(entry.data ?? "")))));
  assert.deepEqual(effects.map(({ id }) => id).sort(), [...expectedEffects.keys()].sort(),
    "composição restrita não pode acrescentar ou remover efeitos de notificação");
  for (const effect of effects) {
    const [tab, action, queue, dataPattern] = expectedEffects.get(effect.id);
    assert.equal(effect.z, tab);
    assert.equal(effect.action, action);
    assert.equal(effect.queue, queue);
    assert.match(effect.data, dataPattern);
  }
  const logicalGraph = (flows) => restoreGeneratedWireRoutes(structuredClone(flows))
    .map((entry) => {
      if (entry.type === "group" && entry.nodes) entry.nodes.sort();
      return entry;
    }).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(logicalGraph(candidate), logicalGraph(installNotificationHubs(structuredClone(candidate))),
    "reaplicar os hubs não pode alterar funções, gates, destinos ou ordem dos fios");
}

const restrictedComposition = installRtxSafeAvailability(structuredClone(migrated));
assertRestrictedComposition(restrictedComposition);
assert.throws(() => assertRestrictedComposition([...restrictedComposition, {
  id: "synthetic_direct_notice", type: "api-call-service", action: "persistent_notification.create",
}]), assert.AssertionError, "uma saída direta adicional precisa continuar recusada");

for (const filename of [
  "configure-garage-gate-flow.mjs",
  "fix-actionable-notification-bindings.mjs",
  "fix-external-lighting-confirmation.mjs",
  "fix-external-lighting-sunset-recovery.mjs",
  "harden-alarm-arrival-notifications.mjs",
  "install-alarm-arrival-flow.mjs",
  "install-alarm-house-flow.mjs",
  "install-codex-alert-flows.mjs",
  "install-git-backup-flow.mjs",
  "install-internet-monitor-flow.mjs",
  "install-local-ai-rtx-recovery-flow.mjs",
  "install-resident-notifications-flow.mjs",
  "install-storage-health-flow.mjs",
  "install-tuya-monitor-flow.mjs",
  "install-vehicle-primary-dashboard-controls.mjs",
  "install-vault-monitor-flow.mjs",
  "install-vpn-monitor-flow.mjs",
  "install-zigbee-monitor-flow.mjs",
  "migrate-notification-bindings.mjs",
  "update-people-location-selection.mjs",
  "update-resident-approach-notifications.mjs",
  "update-vehicle-primary-manual-engine-tests.mjs",
]) {
  const generator = fs.readFileSync(new URL(filename, import.meta.url), "utf8");
  const finalizesInline = /JSON\.stringify\((?:applyCoolingNoticeCatalogs\()?installNotificationHubs\(/.test(generator);
  const finalizesBeforeReconciliation = /=\s*(?:routeLikeApproved\([^,]+,\s*)?installNotificationHubs\(/.test(generator) &&
    /=\s*reconcileGeneratedFlows\(/.test(generator);
  const finalizesIsolatedTab = /const installed = installNotificationHubs\(/.test(generator) &&
    /structuredClone\(next\.filter/.test(generator);
  const preservesRestrictedComposition = filename === "install-local-ai-rtx-recovery-flow.mjs" &&
    /JSON\.stringify\(installRtxSafeAvailability\(installNotificationHubs\(next\)\), null, 4\)/.test(generator);
  assert.ok(finalizesInline || finalizesBeforeReconciliation || finalizesIsolatedTab || preservesRestrictedComposition,
    `${filename}: gerador pode reintroduzir saída direta sem o finalizador canônico`);
}

// Metadata e contratos de confirmação são literais e precisam atravessar a migração.
const contractText = (id) => node(id).rules.find((rule) => rule.p === "notification").to;
for (const token of ["notification_tag", "confirm_action", "cancel_action", '"Ligar"', '"Não ligar"']) {
  assert.match(contractText("ext_send_recovery_mobile"), new RegExp(token));
}
for (const id of ["3b95712a74512929", "370622ddaaf3fcab"]) {
  for (const token of ["notification_tag", "confirm_action", "cancel_action", "confirm_action_title", "cancel_action_title"]) {
    assert.match(contractText(id), new RegExp(token));
  }
}
for (const id of ["resident_notifications_notify_primary", "resident_notifications_notify_secondary"]) {
  assert.match(contractText(id), /notification_key/);
  assert.match(contractText(id), /"sound":"default"/);
  assert.match(contractText(id), /"interruption-level":"time-sensitive"/);
}
assert.match(contractText("resident_notifications_test_notify_secondary"), /"recipients":\["resident_secondary"\]/);
assert.doesNotMatch(contractText("resident_notifications_test_notify_secondary"), /resident_primary/);
assert.match(contractText("global_observer_notify_primary"), /"recipients":\["resident_primary"\]/);

const functionSources = migrated
  .filter((candidate) => candidate.type === "function" &&
    candidate.id !== "alarm_arrival_test_dry_run_terminal_v1" &&
    !Object.values(NOTIFICATION_HUBS).some(({ tab }) => tab === candidate.z))
  .map((candidate) => String(candidate.func ?? ""))
  .join("\n");
assert.doesNotMatch(functionSources, /persistent_notification\.(?:create|dismiss)|mobile_app|notify_actionable|notify_[23]/,
  "Function Node de negócio não pode esconder uma saída de notificação");

function executeFunction(filename, msg, globalValues = {}, store = new Map()) {
  const code = withNotificationFormatSource(withNotificationTimingSource(fs.readFileSync(new URL(`./functions/${filename}`, import.meta.url), "utf8")));
  const warnings = [];
  const sandbox = {
    msg: structuredClone(msg),
    node: { status() {}, warn: (value) => warnings.push(value), error() {}, log() {} },
    flow: { get: (key, scope) => store.get(scope ? `${scope}:${key}` : key),
      set: (key, value, scope) => store.set(scope ? `${scope}:${key}` : key, value) },
    global: { get: (key) => globalValues[key] },
    Date, Set, Object, Array, String, JSON,
  };
  const result = vm.runInNewContext(`(function () { ${code}\n})()`, sandbox);
  return { result, msg: sandbox.msg, warnings, store };
}

const validMobile = (recipients) => executeFunction("notification-hub-mobile-validate.js", {
  payload: "mensagem",
  notification: { source: "test", recipients, profile: "simple" },
});
for (const recipients of [["resident_primary"], ["resident_secondary"], ["resident_primary", "resident_secondary"]]) {
  const result = validMobile(recipients).result;
  assert.ok(result[0], `contrato válido rejeitado: ${recipients.join(",")}`);
  assert.equal(result[1], null);
}
for (const invalid of [
  { payload: "mensagem", notification: { source: "test", profile: "simple" } },
  { payload: "mensagem", notification: { source: "test", recipients: [], profile: "simple" } },
  { payload: "mensagem", notification: { source: "test", recipients: ["all"], profile: "simple" } },
  { payload: "mensagem", notification: { source: "test", recipients: ["resident_primary", "resident_primary"], profile: "simple" } },
]) {
  const result = executeFunction("notification-hub-mobile-validate.js", invalid).result;
  assert.equal(result[0], null, "contrato móvel inseguro foi aceito");
  assert.ok(result[1], "rejeição móvel precisa ser observável");
}
const background = executeFunction("notification-hub-mobile-validate.js", {
  payload: "request_location_update",
  notification: { source: "test", recipients: ["resident_primary"], profile: "background_command" },
});
assert.ok(background.result[0]);
const forbiddenBackground = executeFunction("notification-hub-mobile-validate.js", {
  payload: "mensagem arbitrária",
  notification: { source: "test", recipients: ["resident_primary"], profile: "background_command" },
});
assert.equal(forbiddenBackground.result[0], null);

const primaryFailureInPair = executeFunction("notification-hub-mobile-leg-failure.js", {
  notification: { recipients: ["resident_primary", "resident_secondary"] },
  _notification_hub_recipient: "resident_primary",
  error: { message: "primary unavailable" },
});
assert.ok(primaryFailureInPair.result[0], "falha no primeiro destinatário deve tentar o segundo");
assert.equal(primaryFailureInPair.result[1], null);
assert.equal(primaryFailureInPair.msg._notification_hub_recipient, "resident_secondary");
assert.equal(primaryFailureInPair.msg._notification_hub_prior_failure, "primary unavailable");
assert.equal(primaryFailureInPair.msg.error, undefined);
const secondaryFailureInPair = executeFunction("notification-hub-mobile-leg-failure.js", {
  notification: { recipients: ["resident_primary", "resident_secondary"] },
  _notification_hub_recipient: "resident_secondary",
  error: { message: "secondary unavailable" },
});
assert.equal(secondaryFailureInPair.result[0], null);
assert.ok(secondaryFailureInPair.result[1], "falha no segundo destinatário deve concluir uma única vez");
assert.deepEqual(node("notification_hub_mobile_service_catch").wires, [["notification_hub_mobile_startup_out"]]);
assert.deepEqual(node("notification_hub_mobile_leg_failure").wires, [["notification_hub_mobile_pair_retry_out"], ["notification_hub_mobile_failure"]]);
assert.equal(node("notification_hub_mobile_after_service").wires.length, 3);

const hubFailure = {
  notification: { source: "monitoramento_internet", operation: "notify" },
  _notification_hub_channel: "mobile",
  _notification_hub_recipient: "resident_secondary",
  error: { message: "mobile push unavailable" },
};
for (const internetState of ["offline", "recovering"]) {
  const failedDuringOutage = executeFunction("notification-hub-failure.js", hubFailure, {
    startup_readiness_v1: { internet_state: internetState },
  });
  assert.ok(failedDuringOutage.result[0], "a falha ainda deve retornar ao chamador");
  assert.equal(failedDuringOutage.result[1], null,
    `internet ${internetState} não deve gerar um segundo alerta móvel`);
}
for (const internetState of ["online", "unknown", "checking"]) {
  const actionableFailure = executeFunction("notification-hub-failure.js", hubFailure, {
    startup_readiness_v1: { internet_state: internetState },
  });
  const notice = actionableFailure.result[1];
  assert.match(notice.alert.message, /não foi confirmado/);
  assert.match(notice.alert.translations.en.message, /not confirmed/);
  assert.equal(notice.observer_alert.audience, "owner");
  assert.ok(actionableFailure.result[1],
    `internet ${internetState} não pode ser tratada como queda confirmada`);
}

const alexaValid = executeFunction("notification-hub-alexa-validate.js", {
  payload: "anúncio",
  notification: { source: "test", targets: ["voice_assistant_primary"], mode: "announce" },
});
assert.ok(alexaValid.result[0]);
const alexaBroadcast = executeFunction("notification-hub-alexa-validate.js", {
  payload: "anúncio",
  notification: { source: "test", targets: ["all"], mode: "announce" },
});
assert.equal(alexaBroadcast.result[0], null);
const alexaTooLong = executeFunction("notification-hub-alexa-validate.js", {
  payload: "x".repeat(256),
  notification: { source: "test", targets: ["voice_assistant_primary"], mode: "announce" },
});
assert.equal(alexaTooLong.result[0], null);

{
  const expectedTarget = { service: "alexa_media_example", entity: "media_player.example" };
  const binding = { roles: { mobile_primary: { services: { notify: { target_service: "notify.alexa_media_example" } } } } };
  const target = executeFunction("notification-hub-alexa-probe-target.js", {}, { publicBindings: binding });
  assert.deepEqual(JSON.parse(JSON.stringify(target.result._alexa_probe)), expectedTarget);
  const registry = node("notification_hub_alexa_probe_registry");
  assert.equal(JSON.parse(registry.data).type, "get_services");
  assert.match(registry.outputProperties[1].value, /\$entities\(_alexa_probe.entity\).state/);
  const inspect = (msg) => executeFunction("notification-hub-alexa-probe-state.js", msg).result;
  const store = new Map();
  const observe = (msg) => executeFunction("notification-hub-alexa-probe-incident.js", inspect(msg), {}, store).result;
  const available = { _alexa_probe: expectedTarget, _alexa_probe_entity_state: "idle",
    _alexa_probe_services: { public_bindings: { call: {} }, notify: { alexa_media_example: {} } } };
  const unavailable = { ...available, _alexa_probe_entity_state: "unavailable" };
  const missing = { ...available, _alexa_probe_services: { public_bindings: { call: {} } } };
  assert.equal(inspect(available).alexa_probe.state, "online");
  assert.equal(inspect(missing).alexa_probe.reason, "notify_service_missing");
  assert.equal(inspect({ ...available, _alexa_probe_entity_state: "unknown" }).alexa_probe.state, "unknown");
  assert.equal(inspect({ ...available, _alexa_probe_services: null }).alexa_probe.state, "unknown");
  assert.equal(observe(unavailable), null);
  assert.equal(observe(missing), null, "two different reasons cannot confirm an incident");
  assert.equal(observe({}), null, "inconclusive HA observation breaks confirmation");
  assert.equal(observe(unavailable), null);
  const incident = observe(unavailable);
  assert.equal(incident.observer_alert.audience, "owner");
  assert.equal(incident.payload.observer_kind, "alexa_connector_unavailable");
  assert.equal(incident.payload.reason, "speaker_unavailable");
  assert.equal(incident.payload.persistent_notification_operation, "create");
  assert.equal(incident.payload.mobile_notification, true);
  assert.match(incident.alert.translations.en.message, /What to do:/);
  assert.doesNotMatch(JSON.stringify(incident), /alexa_media_example|media_player.example/);
  const owner = executeFunction("global-flow-observer-dispatch-guard.js", incident).result;
  assert.ok(owner[0] && owner[1], "owner gets phone and HA persistent notice used by MCP");
  const failCall = (context) => vm.runInNewContext(`(function () { ${node("notification_hub_alexa_failure").func}\n})()`, {
    msg: { _notification_hub_channel: "alexa", error: { message: "synthetic service failure" },
      notification: { source: "test", targets: ["voice_assistant_primary"] } },
    flow: { get: (key, scope) => context.get(`${scope}:${key}`) },
    node: { status() {}, warn() {} },
  });
  assert.match(failCall(new Map())[1].alert.message, /O que fazer:/);
  assert.equal(failCall(store)[0].notification_delivery.status, "failed");
  assert.equal(failCall(store)[1], null, "one owner alert while the known connector incident is open");
  assert.equal(observe(unavailable), null);
  store.delete("memoryOnly:alexa_connector_sample_v1");
  assert.equal(observe({}), null, "restart and inconclusive state do not dismiss");
  assert.equal(observe(unavailable), null);
  assert.equal(observe(unavailable), null, "open incident survives startup");
  const recovery = observe(available);
  assert.equal(recovery.payload.incident_key, incident.payload.incident_key);
  const dismissed = executeFunction("global-flow-observer-dispatch-guard.js", recovery).result;
  assert.equal(owner[1]._observer_persistent_notification_id, dismissed[1]._observer_persistent_notification_id);
  assert.equal(dismissed[1].payload.persistent_notification_operation, "dismiss");
  assert.equal(dismissed[0], null);
  assert.equal(observe(available), null);

  const synthetic = (fixture) => observe({ _alexa_probe_test: true, _alexa_probe_fixture: fixture });
  assert.equal(synthetic("reset"), null);
  assert.equal(synthetic("missing"), null);
  const testIncident = synthetic("missing");
  assert.equal(node("notification_hub_alexa_probe_observer_out").links[0], "global_observer_alert_to_dispatch_in");
  assert.ok(sourceById.get("global_observer_alert_to_dispatch_in").links.includes("notification_hub_alexa_probe_observer_out"));
  const dry = executeFunction("global-flow-observer-dispatch-guard.js", testIncident).result;
  assert.equal(dry[0], null);
  assert.equal(dry[1], null);
  const terminal = executeFunction("global-flow-observer-dry-run.js", dry[2]);
  assert.equal(terminal.store.get("global_flow_observer_last_dry_run_v1").simulated, true);
  assert.equal(terminal.store.get("global_flow_observer_last_dry_run_v1").dispatched, false);
  assert.equal(synthetic("unknown"), null);
  assert.equal(synthetic("missing"), null);
  assert.equal(synthetic("available").payload.persistent_notification_operation, "dismiss");
  assert.equal(store.get("persistent:alexa_connector_incident_v1").open, false);
}

const dashboardAlexa = executeFunction("notification-hub-alexa-dashboard-request.js", {
  payload: { message: "  Olá pela Alexa  ", origin: "manual_test" },
  _notification_hub_dashboard_test: true,
});
assert.equal(dashboardAlexa.result.payload, "Olá pela Alexa");
assert.equal(dashboardAlexa.result.notification.source, "chat_dashboard");
assert.equal(dashboardAlexa.result.notification.mode, "announce");
assert.equal(dashboardAlexa.result.notification.targets[0], "voice_assistant_primary");
assert.equal(dashboardAlexa.result.notification.test_mode, true);
assert.equal(dashboardAlexa.result._notification_hub_dashboard_test, undefined);
const dashboardAlexaHomeAssistantEvent = executeFunction("notification-hub-alexa-dashboard-request.js", {
  payload: {
    event_type: "alexa_text_announcement_requested",
    event: { message: "  Mensagem real do Home Assistant  ", origin: "chat_dashboard" },
    origin: "LOCAL",
  },
});
assert.equal(dashboardAlexaHomeAssistantEvent.result.payload, "Mensagem real do Home Assistant");
assert.equal(dashboardAlexaHomeAssistantEvent.result.notification.source, "chat_dashboard");
assert.equal(dashboardAlexaHomeAssistantEvent.result.notification.test_mode, undefined);
assert.equal(
  dashboardAlexaHomeAssistantEvent.result._notification_hub_context.payload.event_type,
  "alexa_text_announcement_requested",
);
const dashboardAlexaEmpty = executeFunction("notification-hub-alexa-dashboard-request.js", {
  payload: { message: "   " },
});
const rejectedDashboardAlexa = executeFunction(
  "notification-hub-alexa-validate.js",
  dashboardAlexaEmpty.result,
);
assert.equal(rejectedDashboardAlexa.result[0], null);

const persistentCreate = executeFunction("notification-hub-persistent-validate.js", {
  payload: "mensagem",
  notification: { source: "test", operation: "create", delivery: "queued", notification_id: "stable", title: "Título" },
});
assert.ok(persistentCreate.result[0]);
const persistentDismiss = executeFunction("notification-hub-persistent-validate.js", {
  payload: "",
  notification: { source: "test", operation: "dismiss", delivery: "immediate", notification_id: "stable" },
});
assert.ok(persistentDismiss.result[0]);

// O resfriamento conserva apenas o celular principal e o alerta persistente.
assert.match(contractText("rpi_emergency_cooling_push_primary"), /"recipients":\["resident_primary"\]/);
assert.deepEqual(node("349bc099633fee5d__hub_call").links, [NOTIFICATION_HUBS.persistent.input]);

const startupMissing = executeFunction("notification-hub-service-retry.js", {
  error: { message: "HomeAssistantError: Service public_bindings.call not found." },
});
assert.equal(startupMissing.msg.notification_service_missing, true);
assert.equal(startupMissing.msg.notification_service_attempt, 0);
for (const message of ["Timeout", "NoConnectionError", "Service unrelated.call not found."]) {
  assert.equal(executeFunction("notification-hub-service-retry.js", {error:{message}}).msg.notification_service_missing, false);
}
const allowed = jsonata(node("notification_hub_mobile_retry_allowed").property);
assert.equal(await allowed.evaluate({notification_service_missing:true,notification_service_attempt:11}), true);
assert.equal(await allowed.evaluate({notification_service_missing:true,notification_service_attempt:12}), false);
assert.equal(node("notification_hub_mobile_retry_delay").timeout, "5");
// JSONata answers false to any comparison with an absent field, so "delivery_under_test != true" sent
// test_mode messages without the flag to the phones (a TESTE of the weekly battery notice reached the owner
// on 11/12/2026). A TESTE stays a dry-run unless the caller explicitly asks for a real test delivery.
for (const id of ["notification_hub_mobile_test_gate", "notification_hub_mobile_retry_test", "notification_hub_alexa_test_gate"]) {
  const dryRun = jsonata(node(id).property);
  assert.equal(await dryRun.evaluate({ notification: { test_mode: true } }), true, `${id}: TESTE sem flag vira dry-run`);
  assert.equal(await dryRun.evaluate({ notification: { test_mode: true, delivery_under_test: false } }), true, id);
  assert.equal(await dryRun.evaluate({ notification: { test_mode: true, delivery_under_test: true } }), false, `${id}: teste real explícito`);
  assert.equal(await dryRun.evaluate({ notification: { test_mode: false } }), false, `${id}: produção`);
  assert.equal(await dryRun.evaluate({ notification: {} }), false, `${id}: produção sem flag`);
}
console.log(`Notification hubs: ${NOTIFICATION_MIGRATIONS.length} efeitos migrados, ${notificationEffects.length} saídas canônicas, fail-closed validado`);
