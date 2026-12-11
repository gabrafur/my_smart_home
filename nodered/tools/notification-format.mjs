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

export function notificationFormatContent(input) {
  const MARKERS = { critical: "🔴", warning: "🟠", resolved: "🟢", info: "🔵", test: "🧪" };
  const en = input?.language === "en";
  const LABELS = en
    ? { origin: "Source", sections: ["What to do", "Where to look", "Diagnosis", "Occurred at", "Detected at", "Recovered at", "Reason"] }
    : { origin: "Origem", sections: ["O que fazer", "Onde olhar", "Diagnóstico", "Ocorrência", "Detectado em", "Recuperad[oa] em", "Motivo(?: informado)?"] };
  const SOURCES = {
    observabilidade_global: ["Monitor do Node-RED", "Node-RED monitor"],
    monitoramento_zigbee: ["Monitor Zigbee", "Zigbee monitor"],
    monitoramento_tuya: ["Monitor Tuya", "Tuya monitor"],
    monitoramento_vpn: ["Monitor da VPN", "VPN monitor"],
    monitoramento_internet: ["Monitor da internet", "Internet monitor"],
    monitoramento_cofre: ["Monitor do cofre", "Vault monitor"],
    storage_health: ["Saúde do armazenamento", "Storage health"],
    resfriamento_raspberry_pi: ["Resfriamento do Raspberry Pi", "Raspberry Pi cooling"],
    alertas_codex: ["Alertas do Codex", "Codex alerts"],
    backup_git: ["Backup Git", "Git backup"],
    contexto_vehicle_primary: ["Carro", "Car"],
    garagem: ["Garagem", "Garage"],
    iluminacao_seguranca: ["Iluminação de segurança", "Security lighting"],
    iluminacao_externa: ["Iluminação externa", "Outdoor lighting"],
    alarme_desarme_chegada: ["Alarme", "Alarm"],
    notificacoes_chegadas_residentes: ["Chegadas", "Arrivals"],
    aviso_semanal_baterias: ["Baterias", "Batteries"],
    alerta_cartao_sd: ["Saúde do disco", "Disk health"],
  };
  // Leading emoji/markers the producers used to add by hand; the hub owns them now.
  const LEADING_MARK = /^(?:[\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]\uFE0F?\s*)+/u;
  const clean = (text) => String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const capitalize = (text) => text.replace(/^(\p{Ll})/u, (letter) => letter.toLocaleUpperCase("pt-BR"));
  const localTime = (iso) => {
    const at = new Date(iso);
    if (!Number.isFinite(at.getTime())) return iso;
    return at.toLocaleString(en ? "en-GB" : "pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit",
      year: "numeric", hour: "2-digit", minute: "2-digit" });
  };
  const localizeTimes = (text) => text
    .replace(/\b(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d))/g, (match) => localTime(match))
    .replace(/\b(\d{4}-\d\d-\d\d) (\d\d:\d\d(?::\d\d)?) UTC\b/g, (match, date, time) => localTime(`${date}T${time}Z`));
  const inferSeverity = (title) => {
    const t = title.toLocaleLowerCase("pt-BR");
    if (/recuperad|normalizad|voltou|restabelecid|resolvid|destravad|de volta|concluíd|recovered|restored|back to normal|resolved/.test(t)) return "resolved";
    if (/falha|falhou|fora do ar|emergência|emergencia|sem home assistant|perdeu|parad[oa]\b|failed|failure|down\b|emergency|lost/.test(t)) return "critical";
    if (/indisponível|continua|bloquead|travad|vence|atenção|esgotar|crescimento|alerta|lent[oa]|não confirm|preso|baix[oa]|unavailable|still|locked|expires|attention|warning|growth|slow|low\b|stuck/.test(t)) return "warning";
    return "info";
  };

  const channel = input?.channel === "persistent" ? "persistent" : "mobile";
  let title = clean(input?.title).replace(LEADING_MARK, "").replace(/\n+/g, " ");
  // "TESTE — " is the repository's test prefix and readers anchor on it: keep it.
  const testPrefix = /^(TESTE?)\s+[-–—:]\s+/.exec(title);
  if (testPrefix) title = title.slice(testPrefix[0].length);
  title = capitalize(title.replace(/\s+[-–—]\s+/, ": ").replace(/[.;]+$/, ""));
  if (testPrefix) title = `${testPrefix[1]} — ${title}`;
  const isTest = input?.test === true || /\bTESTE?\b/.test(title);
  // Producers already use several severity vocabularies; unknown values fall back to inference.
  const SEVERITY_ALIASES = { critical: "critical", high: "critical", warning: "warning", medium: "warning",
    resolved: "resolved", recovery: "resolved", info: "info", normal: "info", low: "info" };
  const declared = SEVERITY_ALIASES[input?.severity] ?? null;
  const severity = isTest ? "test" : declared ?? inferSeverity(title);

  let body = localizeTimes(clean(input?.message));
  body = body.split("\n").map((line) => capitalize(line.replace(LEADING_MARK, ""))).join("\n");
  if (body && !/[.!?:…)»"”]$/.test(body)) body += ".";

  if (channel === "mobile") {
    const marker = MARKERS[severity];
    return { severity, title: title ? `${marker} ${title}` : marker, message: body };
  }

  // Persistent: no marker in the title. The HA panel styles notices itself and
  // the MCP notice reader recognises known notices by the start of the title.

  // Persistent: same text, laid out in Markdown for the HA panel.
  const sections = LABELS.sections.join("|");
  const paragraphs = body.split(/\n{2,}/).map((paragraph) => paragraph
    .replace(new RegExp(`^(${sections}):`, "u"), (label) => `**${label}**`)
    .replace(new RegExp(` (${LABELS.sections.slice(0, 2).join("|")}):`, "gu"), "\n\n**$1:**"));
  const source = typeof input?.source === "string" && input.source ? input.source : null;
  const origin = source ? (SOURCES[source]?.[en ? 1 : 0] ?? source) : null;
  const footer = origin ? `\n\n_${LABELS.origin}: ${origin}_` : "";
  return { severity, title, message: `${paragraphs.join("\n\n")}${footer}` };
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
