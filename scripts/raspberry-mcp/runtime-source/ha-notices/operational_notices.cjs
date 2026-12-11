// HA persistent-notice supplement. Only fixed diagnostic codes leave this parser.
const catalog = require('./operational_notice_templates.json');

const amount = /[0-9]{1,3}(?:[.,][0-9]{1,2})?/.source;
const rate = /[0-9]{1,4}(?:[.,][0-9]{1,2})?/.source;
const fixedGiB = /[0-9]{1,6}\.[0-9]/.source;
const delta = /[+-][0-9]{1,3}\.[0-9]/.source;
const localTime = /(?:0[1-9]|[12][0-9]|3[01])\/(?:0[1-9]|1[0-2])\/[0-9]{4}, (?:[01][0-9]|2[0-3]):[0-5][0-9]/.source;
const growth = '(?:'+delta+' pp em 24 h(?: e '+delta+' pp em 7 dias)?|'+delta+' pp em 7 dias)';
// These labels come from storage-input-normalize.js, not from filesystem paths.
const causeLabels = 'Docker|repositorio|VS Code Server|Recorder|backups operacionais do Home Assistant|snapshots manuais do Home Assistant|cache npm|logs';
const cause = '(?: Causa provável: (?:'+causeLabels+') \\(\\+'+fixedGiB+' GiB em 24 h\\)\\.)?';
const cleanup = /A limpeza segura foi solicitada automaticamente\./.source;
const storage = 'O uso do disco cresceu '+growth+'\\. Uso atual: [0-9]{1,3}\\.[0-9]% \\('+fixedGiB+' GiB livres\\)\\.'+cause+' '+cleanup
  +'\\n\\n\\*\\*Ocorrência:\\*\\* '+localTime+'\\.\\n\\n_Origem: Saúde do armazenamento_';
const storageLegacy = '(?:⚠\\uFE0F? )?Storage crescendo rapidamente: \\+'+amount+' pp/24h, \\+'+amount+' pp/7d\\. Uso atual: '
  +amount+'% \\([0-9]{1,6}(?:[.,][0-9]{1,2})? GiB livres\\)\\. '+cleanup;

const titles = new Map();
function register(title, titleCode, messageCode, body, guidanceCode) {
  titles.set(title, { titleCode, messageCode, body: new RegExp('^'+body+'$'), guidanceCode });
}
for (const [title, body] of [
  ['Raspberry Pi: armazenamento crescendo rápido', storage],
  ['Raspberry Pi - crescimento de storage', storageLegacy]
]) {
  register(title, 'op_storage_growth_title', 'op_storage_growth_requested', body, 'op_check_storage_growth');
}

const forecast = 'Projeção de ritmo: uso atual '+amount+'%, ritmo '+rate+'%/dia e projeção '+amount+'% no reset\\.';
const margin = 'Ritmo atual: '+rate+'%/dia\\. Uso projetado: '+amount+'%\\.';
const recovery = 'O ritmo voltou a ser sustentável até o reset\\. Folga projetada: '+amount+'%\\.';
const codex = [
  ['ritmo pode esgotar o limite', 'forecast_critical', 'forecast_critical', forecast, '(?:⚠\\uFE0F? )?'],
  ['pouca folga até o reset', 'margin_low', 'margin_low_forecast', margin, '(?:⚠\\uFE0F? )?'],
  ['autonomia recuperada', 'margin_recovered', 'margin_recovered_forecast', recovery, '(?:✅ )?'],
];
const codexOrigin = '\\n\\n_Origem: Alertas do Codex_';
for (const [title, titleKey, messageKey, body, legacyMarker] of codex) {
  const titleCode = 'op_codex_'+titleKey+'_title';
  const messageCode = 'op_codex_'+messageKey;
  register('Codex: '+title, titleCode, messageCode, body+codexOrigin, 'op_check_codex_capacity');
  register('Codex — '+title, titleCode, messageCode, legacyMarker+body, 'op_check_codex_capacity');
}

function supplement(diagnostic, title, message) {
  const template = typeof title === 'string' ? titles.get(title.replace(/^TESTE — /, '')) : null;
  if (!template || !Object.hasOwn(catalog.fragments, template.titleCode)) return diagnostic;
  // JavaScript's $ can also match just before a final line terminator.
  const complete = typeof message === 'string' && message.length <= 1024 && template.body.exec(message)?.[0] === message;
  const knownFields = new Set(complete ? ['title', 'message'] : ['title']);
  const result = {
    ...diagnostic,
    title_codes: [template.titleCode],
    redacted_fields: diagnostic.redacted_fields.filter(row =>
      !(knownFields.has(row.field) && row.reason === 'non_allowlisted_text_may_contain_personal_data'))
  };
  if (complete) {
    result.message_codes = [template.messageCode];
    result.guidance_code = template.guidanceCode;
  }
  return result;
}
module.exports = { supplement };
