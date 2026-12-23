import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const installedFormat = new URL("./notification-format.mjs", import.meta.url);
const { NOTIFICATION_LANGUAGES, notificationFormatBoth } = await import(fs.existsSync(installedFormat)
  ? installedFormat : new URL("../../../nodered/tools/notification-format.mjs", import.meta.url));

export function mobilePayload(notice) {
  if (notice?.audience !== "owner" || !["warning", "critical"].includes(notice?.severity)) {
    throw new Error("archive_notice_refused");
  }
  const facts = notice.facts;
  const pt = (value) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(value);
  const en = (value) => new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(value);
  let title, message, englishTitle, englishMessage;
  switch (notice.kind) {
    case "capacity": {
      const full = notice.severity === "critical";
      const reused = facts.pages >= facts.page_limit && facts.free > 0;
      title = full ? "Eventos: arquivo no limite" : reused ? "Eventos: páginas alocadas no limite" : "Eventos: arquivo perto do limite";
      englishTitle = full ? "Events: archive limit reached" : reused ? "Events: allocated page limit reached" : "Events: archive nearing its limit";
      message = `Arquivo com ${pt(facts.rows)} de ${pt(facts.row_limit)} registros e ${pt(facts.pages)} de ${pt(facts.page_limit)} páginas alocadas, ${pt(facts.used)} em uso. Ao esgotar a capacidade, o serviço pode parar de arquivar e entregar eventos. O que fazer: revisar a capacidade e preservar o histórico.`;
      englishMessage = `The archive has ${en(facts.rows)} of ${en(facts.row_limit)} records and ${en(facts.pages)} of ${en(facts.page_limit)} allocated pages, ${en(facts.used)} in use. When capacity runs out, the service may stop archiving and delivering events. What to do: review capacity and preserve the history.`;
      break;
    }
    case "growth": {
      title = "Eventos: crescimento acima do padrão";
      englishTitle = "Events: growth above baseline";
      const rowData = facts.row_baseline === null ? "" : ` ${pt(facts.recent_rows)} registros em 24 h, ante ${pt(facts.row_baseline)} por dia na mediana de referência.`;
      const rowDataEn = facts.row_baseline === null ? "" : ` ${en(facts.recent_rows)} records in 24 hours, compared with a median of ${en(facts.row_baseline)} per day.`;
      const pageData = facts.page_baseline === null ? "" : ` ${pt(facts.recent_pages)} páginas em 24 h, ante ${pt(facts.page_baseline)} por dia na referência.`;
      const pageDataEn = facts.page_baseline === null ? "" : ` ${en(facts.recent_pages)} pages in 24 hours, compared with ${en(facts.page_baseline)} per day in the baseline.`;
      const reason = facts.burst ? "O volume de 24 h ficou muito acima da referência." : "O crescimento acima do padrão se manteve em duas observações separadas.";
      const reasonEn = facts.burst ? "The 24-hour volume was far above the baseline." : "Above-baseline growth persisted in two separate observations.";
      message = `${reason}${rowData}${pageData} O que fazer: revisar quais fontes aumentaram o volume e a capacidade restante.`;
      englishMessage = `${reasonEn}${rowDataEn}${pageDataEn} What to do: review which sources increased their volume and check remaining capacity.`;
      break;
    }
    case "slow_growth": {
      title = "Eventos: arquivo cresce mais devagar";
      englishTitle = "Events: archive growth slowed";
      message = `O arquivo recebeu ${pt(facts.recent_rows)} registros em 24 h, ante ${pt(facts.row_baseline)} por dia na referência. A redução se manteve em duas observações e pode refletir menor atividade das fontes. O que fazer: comparar o volume na origem e verificar a fila de arquivamento.`;
      englishMessage = `The archive received ${en(facts.recent_rows)} records in 24 hours, compared with ${en(facts.row_baseline)} per day in the baseline. The slowdown persisted in two observations and could reflect quieter sources. What to do: compare source volume and check the archive queue.`;
      break;
    }
    case "stall":
      title = "Eventos: arquivamento parou de avançar";
      englishTitle = "Events: archive stopped advancing";
      message = `O arquivo não avançou por pelo menos 48 h e há ${pt(facts.backlog)} registros antigos elegíveis. O que fazer: verificar o trabalhador de Eventos e o espaço disponível.`;
      englishMessage = `The archive has not advanced for at least 48 hours and ${en(facts.backlog)} old records are eligible. What to do: check the Events worker and available capacity.`;
      break;
    case "regression":
      title = "Eventos: contagem do arquivo caiu";
      englishTitle = "Events: archive record count fell";
      message = `O arquivo caiu de ${pt(facts.prior_peak)} para ${pt(facts.rows)} registros. A queda pode refletir uma intervenção ou perda de histórico. O que fazer: conferir manutenção recente e os recibos do arquivo.`;
      englishMessage = `The archive fell from ${en(facts.prior_peak)} to ${en(facts.rows)} records. This could reflect maintenance or loss of history. What to do: check recent maintenance and archive receipts.`;
      break;
    case "measurement": {
      const replaced = Object.hasOwn(facts, "rows");
      title = replaced ? "Eventos: arquivo mudou" : "Eventos: leitura do arquivo indisponível";
      englishTitle = replaced ? "Events: archive file changed" : "Events: archive readings unavailable";
      message = replaced ? "O monitor detectou outro arquivo SQLite e reiniciou a referência de crescimento. O que fazer: confirmar se houve uma troca planejada do arquivo." : "O monitor não conseguiu medir a capacidade do arquivo em duas verificações. O que fazer: verificar a leitura do SQLite e o serviço de monitoramento.";
      englishMessage = replaced ? "The monitor found a different SQLite file and reset the growth baseline. What to do: confirm whether the file replacement was planned." : "The monitor could not measure archive capacity in two checks. What to do: check SQLite access and the monitoring service.";
      break;
    }
    case "journal_capacity": {
      const full = notice.severity === "critical";
      const gib = (value) => value / 2 ** 30;
      title = full ? "Registros do sistema: cópia parou por falta de espaço" : "Registros do sistema: cópia perto do limite";
      englishTitle = full ? "System records: copy stopped, no space left" : "System records: copy nearing its limit";
      message = `A cópia permanente usa ${pt(gib(facts.used))} de ${pt(gib(facts.limit))} GB. ${full ? "Registros novos não estão sendo guardados e se perdem em poucas horas." : "Ao encher, ela para de guardar registros novos."} A casa e os backups não são afetados. O que fazer: pedir o aumento do limite ou a retirada dos registros mais antigos.`;
      englishMessage = `The permanent copy uses ${en(gib(facts.used))} of ${en(gib(facts.limit))} GB. ${full ? "New records are not being kept and are lost within hours." : "Once full, it stops keeping new records."} The house and the backups are not affected. What to do: ask for a higher limit or for the oldest records to be removed.`;
      break;
    }
    case "journal_stall": {
      const known = Number.isFinite(facts.idle_seconds);
      title = known ? "Registros do sistema: cópia não avança" : "Registros do sistema: situação da cópia desconhecida";
      englishTitle = known ? "System records: copy is not advancing" : "System records: copy status unknown";
      message = `${known ? `A última cópia dos registros do Raspberry foi há ${pt(facts.idle_seconds / 3600)} h.` : "Não foi possível confirmar a última cópia dos registros do Raspberry."} Registros novos podem se perder em poucas horas. O que fazer: verificar o serviço raspberry-journal-archive.`;
      englishMessage = `${known ? `The last copy of the Raspberry records was ${en(facts.idle_seconds / 3600)} h ago.` : "The last copy of the Raspberry records could not be confirmed."} New records may be lost within hours. What to do: check the raspberry-journal-archive service.`;
      break;
    }
    default:
      throw new Error("archive_notice_kind_refused");
  }
  const formatted = notificationFormatBoth({ title, message, severity: notice.severity, channel: "mobile",
    translations: { en: { title: englishTitle, message: englishMessage } } });
  const selected = formatted[NOTIFICATION_LANGUAGES.resident_primary];
  return { role: "mobile_primary", action: "notify_3", data: { title: selected.title, message: selected.message,
    data: { tag: `events_archive_${notice.kind}` } } };
}

async function send(body, token) {
  const payload = JSON.stringify(body);
  return new Promise((resolve) => {
    const request = http.request({ host: "127.0.0.1", port: 8123, path: "/api/services/public_bindings/call",
      method: "POST", timeout: 4000, headers: { Authorization: `Bearer ${token}`,
        "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode >= 200 && response.statusCode < 300 ? 0 : 1));
      response.on("error", () => resolve(1));
    });
    request.on("timeout", () => request.destroy());
    request.on("error", (error) => resolve(error.code === "ECONNREFUSED" ? 2 : 1));
    request.end(payload);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const input = fs.readFileSync(0);
    if (input.length > 4096) throw new Error("archive_notice_over_budget");
    const body = mobilePayload(JSON.parse(input));
    const token = fs.readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY, "ha-token"), "utf8").trim();
    if (!/^[A-Za-z0-9._-]{20,2048}$/.test(token)) throw new Error("archive_credential_unavailable");
    process.exitCode = await send(body, token);
  } catch {
    process.exitCode = 1;
  }
}
