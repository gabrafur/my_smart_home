#!/usr/bin/env node
// Standard layout and bilingual rule for every notification (docs/NOTIFICACOES_PADRAO.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import jsonata from "jsonata";
import {
  NOTIFICATION_LANGUAGES, NOTIFICATION_SUPPORTED_LANGUAGES, NOTIFICATION_TRANSLATION_PENDING_SOURCES,
  notificationFormatBoth, notificationFormatContent, withNotificationFormatSource,
} from "./notification-format.mjs";
import { withNotificationTimingSource } from "./notification-timing.mjs";
import { nativeNotificationTemplate, nativeNotificationTemplatePath } from "./generate-native-notification-languages.mjs";

const flows = JSON.parse(fs.readFileSync(process.env.NOTIFICATION_FORMAT_TEST_FLOW ?? new URL("../flows.json", import.meta.url), "utf8"));
const mobile = (title, message, extra = {}) => notificationFormatContent({ channel: "mobile", title, message, ...extra });

// Titles: one marker per severity, "Área: assunto", no hand-made emoji or trailing dot.
assert.equal(mobile("Raspberry Pi - storage warning", "x").title, "🟠 Raspberry Pi: storage warning");
assert.equal(mobile("Codex — autonomia recuperada", "x").title, "🟢 Codex: autonomia recuperada");
assert.equal(mobile("Falha na rede Zigbee", "x").title, "🔴 Falha na rede Zigbee");
assert.equal(mobile("Casa inteligente", "x").title, "🔵 Casa inteligente");
assert.equal(mobile("TESTE — Monitor global do Node-RED", "x").title, "🧪 TESTE — Monitor global do Node-RED");
assert.equal(mobile("TESTE — Raspberry Pi - leitura", "x").title, "🧪 TESTE — Raspberry Pi: leitura");
assert.equal(mobile("Qualquer coisa.", "x", { severity: "critical" }).title, "🔴 Qualquer coisa");
assert.equal(mobile("Qualquer coisa", "x", { severity: "high" }).severity, "critical", "existing vocabularies are mapped");
assert.equal(mobile("Codex: ritmo pode esgotar o limite", "x", { severity: "unknown_value" }).severity, "warning");

// Bodies: no leading emoji, capitalized, final punctuation, local time instead of ISO UTC.
const body = mobile("Raspberry Pi: armazenamento", "⚠️ o disco encheu\n\nOcorrência: 2026-12-10T15:04:36.985Z").message;
assert.equal(body, "O disco encheu\n\nOcorrência: 10/12/2026, 12:04.");
assert.match(mobile("x", "Desde 2026-12-10 14:27:46 UTC.").message, /Desde 10\/12\/2026, 11:27\./);

// Persistent: Markdown sections and origin footer in the reader's language.
const persistent = notificationFormatContent({ channel: "persistent", source: "monitoramento_zigbee", title: "Falha na rede Zigbee",
  message: "A rede caiu. O que fazer: verifique a antena." });
assert.equal(persistent.title, "Falha na rede Zigbee", "no marker in HA titles: the MCP reader anchors on them");
assert.equal(persistent.message, "A rede caiu.\n\n**O que fazer:** verifique a antena.\n\n_Origem: Monitor Zigbee_");
assert.equal(notificationFormatContent({ channel: "persistent", title: "TESTE — Falha na rede Zigbee", message: "x" }).title, "TESTE — Falha na rede Zigbee");
const persistentEn = notificationFormatContent({ channel: "persistent", language: "en", source: "monitoramento_zigbee",
  title: "Zigbee network failure", message: "The network is down. What to do: check the antenna." });
assert.equal(persistentEn.message, "The network is down.\n\n**What to do:** check the antenna.\n\n_Source: Zigbee monitor_");
assert.match(notificationFormatContent({ channel: "persistent", language: "en", title: "x", message: "At 2026-12-10T15:04:00Z" }).message, /10\/12\/2026, 12:04/);

// Both languages always exist; without translations.en the Portuguese text is reused and flagged.
const both = notificationFormatBoth({ channel: "mobile", title: "Cofre: travado", message: "O cofre foi travado.",
  translations: { en: { title: "Vault: locked", message: "The vault was locked." } } });
assert.deepEqual(Object.keys(both).sort(), ["en", "pt-BR", "severity", "translation_missing"]);
assert.equal(both["pt-BR"].title, "🟠 Cofre: travado");
assert.equal(both.en.title, "🟠 Vault: locked", "severity comes from the pt-BR title, so both markers agree");
assert.equal(both.translation_missing, false);
const fallback = notificationFormatBoth({ channel: "mobile", title: "Casa inteligente", message: "A pessoa chegou em casa." });
assert.equal(fallback.en.message, fallback["pt-BR"].message);
assert.equal(fallback.translation_missing, true);

// Owner direction (11/12/2026): both current residents read Portuguese; the HA panel too.
assert.deepEqual({ ...NOTIFICATION_LANGUAGES }, { resident_primary: "pt-BR", resident_secondary: "pt-BR", persistent: "pt-BR" });
assert.ok(Object.values(NOTIFICATION_LANGUAGES).every((language) => NOTIFICATION_SUPPORTED_LANGUAGES.includes(language)));
assert.equal(fs.readFileSync(nativeNotificationTemplatePath, "utf8"), nativeNotificationTemplate(),
  "regenerate the Home Assistant template when the notification language map changes");

// The hub validators embed the same formatter and never rewrite background commands.
const run = (file, msg) => {
  const code = withNotificationFormatSource(withNotificationTimingSource(fs.readFileSync(new URL(`./functions/${file}`, import.meta.url), "utf8")));
  return vm.runInNewContext(`(function(msg){${code}\n})(msg)`, { msg, node: { error() {}, warn() {} }, Date, Intl });
};
const sent = run("notification-hub-mobile-validate.js", { payload: "o alarme foi armado", notification: {
  source: "novo_fluxo", recipients: ["resident_primary"], profile: "simple", title: "Alarme - armado",
  translations: { en: { title: "Alarm - armed", message: "the alarm was armed" } } } })[0];
assert.equal(sent._notification_hub_formatted["pt-BR"].title, "🔵 Alarme: armado");
assert.equal(sent._notification_hub_formatted.en.message, "The alarm was armed.");
assert.equal(sent.payload, "o alarme foi armado", "the caller payload is never rewritten");
const command = run("notification-hub-mobile-validate.js", { payload: "request_location_update", notification: {
  source: "localizacao_pessoas", recipients: ["resident_secondary"], profile: "background_command" } })[0];
assert.equal(command._notification_hub_formatted, undefined);
const broken = run("notification-hub-persistent-validate.js", { payload: "Mensagem", notification: { source: "x",
  operation: "create", delivery: "queued", notification_id: "id", title: "Título", translations: { en: { title: 3 } } } });
assert.ok(broken[0], "a malformed translation never blocks an alert");
assert.equal(broken[0]._notification_hub_formatted.translation_missing, true);

// Generated hubs deliver the version in the recipient's language.
const byId = new Map(flows.map((node) => [node.id, node]));
for (const [id, role] of [["notification_hub_mobile_only_primary", "resident_primary"], ["notification_hub_mobile_only_secondary", "resident_secondary"],
  ["notification_hub_mobile_both_primary", "resident_primary"], ["notification_hub_mobile_both_secondary", "resident_secondary"],
  ["notification_hub_persistent_mark_channel", "persistent"]]) {
  const rule = byId.get(id)?.rules?.find((item) => item.p === "_notification_hub_language");
  assert.equal(rule?.to, NOTIFICATION_LANGUAGES[role], `${id} language`);
}
for (const id of ["notification_hub_mobile_primary_simple", "notification_hub_mobile_secondary_simple", "notification_hub_mobile_primary_actionable",
  "notification_hub_mobile_secondary_actionable", "notification_hub_persistent_create_queued", "notification_hub_persistent_create_immediate"]) {
  assert.match(byId.get(id).data, /\$lookup\(_notification_hub_formatted, _notification_hub_language\)/, id);
}

// Bilingual rule: every hub caller forwards translations, except the shrinking legacy list.
const sources = new Map();
for (const node of flows.filter((item) => item.type === "change")) {
  for (const rule of node.rules ?? []) {
    if (rule.p !== "notification" || typeof rule.to !== "string") continue;
    const source = /"source":"([^"]+)"/.exec(rule.to)?.[1];
    if (!source || /"targets"|"operation":"dismiss"|"profile":"background_command"/.test(rule.to)) continue;
    if (!sources.has(source)) sources.set(source, []);
    sources.get(source).push(rule.to.includes('"translations"') && rule.to.includes('"severity"'));
  }
}
for (const [source, forwards] of sources) {
  if (NOTIFICATION_TRANSLATION_PENDING_SOURCES.includes(source)) continue;
  assert.ok(forwards.every(Boolean), `${source} must send translations.en and severity (docs/NOTIFICACOES_PADRAO.md)`);
}
assert.deepEqual(NOTIFICATION_TRANSLATION_PENDING_SOURCES, [], "all residential text sources are bilingual");

// The observer's catalogue preserves the Portuguese diagnosis, and the
// actual adapter and hub keep both copies through validation.
const observerCatalog = "global-flow-observer-notification-copy.js";
const failure = run(observerCatalog, {
  payload: { observer_kind: "node_error" },
  alert: { title: "Falha em fluxo Node-RED", message: "A etapa falhou.",
    copy_facts: { node: "Read state", flow: "Synthetic", classification: "timeout", reminderHours: 6 } },
});
const applyChange = async (id, msg) => {
  for (const rule of byId.get(id).rules) {
    msg[rule.p] = rule.tot === "jsonata" ? await jsonata(rule.to).evaluate(msg) : rule.to;
  }
  return msg;
};
const observed = run("notification-hub-mobile-validate.js",
  await applyChange("global_observer_notify_primary", failure))[0]._notification_hub_formatted;
assert.equal(observed["pt-BR"].message, "A etapa falhou.");
assert.match(observed.en.message, /“Read state” node in “Synthetic” encountered a timeout/);
assert.equal(observed.translation_missing, false);
assert.equal(observed.severity, "critical");
for (const [payload, title, severity] of [
  [{ observer_kind: "notification_hub_failure", notification_channel: "mobile", notification_source: "synthetic" },
    "Notification hub: mobile delivery failed", "critical"],
  [{ observer_kind: "domain_alert", incident_key: "eva_private_transport_unconfirmed" },
    "Eva: private delivery unconfirmed", "warning"],
]) {
  const msg = run(observerCatalog, { payload, alert: { title: "Aviso", message: "Mensagem local." } });
  assert.equal(msg.alert.translations.en.title, title);
  assert.equal(msg.alert.severity, severity);
  assert.equal(msg.alert.message, "Mensagem local.");
}
const deliveryTest = run(observerCatalog, { _observer_delivery_test: true });
const testRequest = await applyChange("global_observer_notify_primary", deliveryTest);
assert.equal(testRequest.notification.delivery_under_test, true);
assert.equal(testRequest.notification.test_mode, true);
assert.match(testRequest.notification.translations.en.title, /^TESTE/);
assert.match(testRequest.notification.translations.en.message, /^TESTE/);
const unmarked = run(observerCatalog, { _observer_delivery_test: true });
unmarked._observer_delivery_copy.translations.en.message = "Delivery check";
const blockedTest = await applyChange("global_observer_notify_primary", unmarked);
assert.equal(run("notification-hub-mobile-validate.js", blockedTest)[0], null);
console.log("Notification format: markers, titles, local time, Markdown, pt-BR/en per recipient and bilingual rule passed.");
