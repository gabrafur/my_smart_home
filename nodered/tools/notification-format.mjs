// Canonical layout for every mobile and Home Assistant persistent notification.
// Pure presentation: never changes recipients, IDs, queues, data, actions or
// whether something is delivered. The hubs embed this same function in their
// Function nodes (see withNotificationFormatSource), so no module is loaded at
// runtime. Contract and rationale: docs/NOTIFICACOES_PADRAO.md.

// Language of each delivery target. Every notification exists in pt-BR and en;
// the hub sends the version of the recipient's language. To add a recipient
// who reads English, map its logical role to "en" here and regenerate.
export const NOTIFICATION_LANGUAGES = Object.freeze({
  resident_primary: "pt-BR",
  resident_secondary: "pt-BR",
  persistent: "pt-BR",
});
export const NOTIFICATION_SUPPORTED_LANGUAGES = Object.freeze(["pt-BR", "en"]);

// Producers that existed before the bilingual rule (11/12/2026) and still send
// only pt-BR. The hub falls back to Portuguese for them and records
// translation_missing in the history. This list only shrinks: a new source must
// send translations.en from the start (test-notification-format.mjs enforces it).
export const NOTIFICATION_TRANSLATION_PENDING_SOURCES = Object.freeze([
  "alarme_casa",
  "alarme_desarme_chegada",
  "alerta_cartao_sd",
  "alertas_codex",
  "aviso_semanal_baterias",
  "backup_git",
  "contexto_vehicle_primary",
  "garagem",
  "iluminacao_externa",
  "iluminacao_seguranca",
  "localizacao_pessoas",
  "monitoramento_cofre",
  "monitoramento_internet",
  "monitoramento_tuya",
  "monitoramento_vpn",
  "monitoramento_zigbee",
  "notificacoes_chegadas_residentes",
  "observabilidade_global",
  "resfriamento_raspberry_pi",
  "storage_health",
]);

// Notes on notificationFormatContent (kept outside the body: the hubs embed the
// body and Function nodes have a size budget):
// - leading emoji/markers added by hand are removed; the hub owns the marker;
// - "TESTE — " is the repository test prefix and readers anchor on it: kept;
// - producers use several severity vocabularies; unknown values are inferred;
// - persistent titles get no marker: the HA panel styles notices and the MCP
//   notice reader recognises known notices by the start of the title.
export function notificationFormatContent(input) {
  const en = input?.language === "en", L = en ? 1 : 0;
  const SECTIONS = [["O que fazer", "What to do"], ["Onde olhar", "Where to look"], ["Diagnóstico", "Diagnosis"],
    ["Ocorrência", "Occurred at"], ["Detectado em", "Detected at"], ["Recuperad[oa] em", "Recovered at"], ["Motivo(?: informado)?", "Reason"]].map((pair) => pair[L]);
  const SOURCES = { observabilidade_global: "Monitor do Node-RED|Node-RED monitor", monitoramento_zigbee: "Monitor Zigbee|Zigbee monitor",
    monitoramento_tuya: "Monitor Tuya|Tuya monitor", monitoramento_vpn: "Monitor da VPN|VPN monitor",
    monitoramento_internet: "Monitor da internet|Internet monitor", monitoramento_cofre: "Monitor do cofre|Vault monitor",
    storage_health: "Saúde do armazenamento|Storage health", resfriamento_raspberry_pi: "Resfriamento do Raspberry Pi|Raspberry Pi cooling",
    alertas_codex: "Alertas do Codex|Codex alerts", backup_git: "Backup Git|Git backup", contexto_vehicle_primary: "Carro|Car",
    garagem: "Garagem|Garage", iluminacao_seguranca: "Iluminação de segurança|Security lighting",
    iluminacao_externa: "Iluminação externa|Outdoor lighting", alarme_desarme_chegada: "Alarme|Alarm",
    notificacoes_chegadas_residentes: "Chegadas|Arrivals", aviso_semanal_baterias: "Baterias|Batteries", alerta_cartao_sd: "Saúde do disco|Disk health" };
  const MARK = /^(?:[\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]\uFE0F?\s*)+/u;
  const clean = (text) => String(text ?? "").replace(/\r\n?/g, "\n").split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const cap = (text) => text.replace(/^(\p{Ll})/u, (letter) => letter.toLocaleUpperCase("pt-BR"));
  const local = (iso) => {
    const at = new Date(iso);
    return Number.isFinite(at.getTime()) ? at.toLocaleString(en ? "en-GB" : "pt-BR", { timeZone: "America/Sao_Paulo",
      day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : iso;
  };
  const infer = (title) => {
    const t = title.toLocaleLowerCase("pt-BR");
    if (/recuperad|normalizad|voltou|restabelecid|resolvid|destravad|de volta|concluíd|recovered|restored|back to normal|resolved/.test(t)) return "resolved";
    if (/falha|falhou|fora do ar|emergência|emergencia|sem home assistant|perdeu|parad[oa]\b|failed|failure|down\b|emergency|lost/.test(t)) return "critical";
    if (/indisponível|continua|bloquead|travad|vence|atenção|esgotar|crescimento|alerta|lent[oa]|não confirm|preso|baix[oa]|unavailable|still|locked|expires|attention|warning|growth|slow|low\b|stuck/.test(t)) return "warning";
    return "info";
  };
  let title = clean(input?.title).replace(MARK, "").replace(/\n+/g, " ");
  const test = /^(TESTE?)\s+[-–—:]\s+/.exec(title);
  if (test) title = title.slice(test[0].length);
  title = cap(title.replace(/\s+[-–—]\s+/, ": ").replace(/[.;]+$/, ""));
  if (test) title = `${test[1]} — ${title}`;
  const ALIASES = { critical: "critical", high: "critical", warning: "warning", medium: "warning",
    resolved: "resolved", recovery: "resolved", info: "info", normal: "info", low: "info" };
  const severity = input?.test === true || /\bTESTE?\b/.test(title) ? "test" : ALIASES[input?.severity] ?? infer(title);
  let body = clean(input?.message)
    .replace(/\b(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d))/g, (match) => local(match))
    .replace(/\b(\d{4}-\d\d-\d\d) (\d\d:\d\d(?::\d\d)?) UTC\b/g, (match, date, time) => local(`${date}T${time}Z`));
  body = body.split("\n").map((line) => cap(line.replace(MARK, ""))).join("\n");
  if (body && !/[.!?:…)»"”]$/.test(body)) body += ".";
  if (input?.channel !== "persistent") {
    const marker = { critical: "🔴", warning: "🟠", resolved: "🟢", info: "🔵", test: "🧪" }[severity];
    return { severity, title: title ? `${marker} ${title}` : marker, message: body };
  }
  const paragraphs = body.split(/\n{2,}/).map((paragraph) => paragraph
    .replace(new RegExp(`^(${SECTIONS.join("|")}):`, "u"), (label) => `**${label}**`)
    .replace(new RegExp(` (${SECTIONS.slice(0, 2).join("|")}):`, "gu"), "\n\n**$1:**"));
  const source = typeof input?.source === "string" && input.source ? input.source : null;
  const origin = source ? (SOURCES[source]?.split("|")[L] ?? source) : null;
  return { severity, title, message: paragraphs.join("\n\n") + (origin ? `\n\n_${en ? "Source" : "Origem"}: ${origin}_` : "") };
}

// Builds both language versions from one hub message. Without an English
// translation the Portuguese text is reused and translation_missing is set.
export function notificationFormatBoth(input) {
  const english = input?.translations?.en;
  const pt = notificationFormatContent({ ...input, language: "pt-BR" });
  const en = notificationFormatContent({
    ...input, language: "en", severity: pt.severity === "test" ? input?.severity : pt.severity,
    title: english?.title ?? input?.title, message: english?.message ?? input?.message,
  });
  return { "pt-BR": pt, en, severity: pt.severity, translation_missing: !english };
}

export function withNotificationFormatSource(body) {
  return body.includes("notificationFormatBoth(")
    ? `${notificationFormatContent.toString()}\n${notificationFormatBoth.toString()}\n${body}` : body;
}
