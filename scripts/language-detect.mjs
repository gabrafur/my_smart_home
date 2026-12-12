// Deterministic English/Portuguese detector for the repository's bilingual contract.
//
// It counts common function words in prose only: fenced code, inline code, link targets, HTML comments and URLs are
// removed first, so identifiers, commands and paths do not vote. The result is good enough to tell an English
// document from a Portuguese one; it is not a general language identifier.

const englishWords = new Set([
  "the", "and", "of", "to", "is", "are", "with", "for", "this", "that", "when", "only", "not", "must", "from",
  "be", "it", "or", "an", "by", "as", "on", "which", "before", "after", "never", "each", "its", "into", "use",
  "than", "does", "do", "should", "can", "if", "has", "have", "there", "these", "those", "without", "while",
]);
const portugueseWords = new Set([
  "o", "os", "as", "um", "uma", "de", "do", "da", "dos", "das", "e", "que", "para", "com", "não", "é", "são",
  "no", "na", "nos", "nas", "em", "ao", "pelo", "pela", "quando", "antes", "depois", "nunca", "cada", "sem",
  "também", "só", "deve", "ser", "está", "ou", "se", "mas", "mais", "seu", "sua", "como", "este", "esta",
]);

export function proseOf(text) {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\]\([^)]*\)/g, "] ")
    .replace(/https?:\/\/\S+/g, " ");
}

export function languageScores(text) {
  let en = 0;
  let pt = 0;
  for (const word of proseOf(text).toLocaleLowerCase("pt-BR").match(/[\p{L}]+/gu) ?? []) {
    if (englishWords.has(word)) en += 1;
    if (portugueseWords.has(word)) pt += 1;
  }
  return { en, pt };
}

// Returns "en", "pt-BR" or "unknown" (too little prose to decide). A side must lead by a clear margin.
export function detectLanguage(text, { minimumVotes = 12 } = {}) {
  const { en, pt } = languageScores(text);
  if (en + pt < minimumVotes) return "unknown";
  if (en >= pt * 2) return "en";
  if (pt >= en * 2) return "pt-BR";
  return "unknown";
}

// Bilingual single files used for agent rules, skills and memories:
//   <!-- lang: en -->     English version (first, read by agents)
//   <!-- lang: pt-BR -->  Portuguese version with the same content
export const bilingualMarkers = { en: "<!-- lang: en -->", pt: "<!-- lang: pt-BR -->" };

// Markers count only on a line of their own, so prose may quote them.
function markerOffsets(content, marker) {
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...content.matchAll(new RegExp(`^${escaped}[ \\t]*$`, "gm"))].map((match) => match.index);
}

export function splitBilingual(content) {
  const enOffsets = markerOffsets(content, bilingualMarkers.en);
  const ptOffsets = markerOffsets(content, bilingualMarkers.pt);
  if (!enOffsets.length || !ptOffsets.length) return null;
  if (enOffsets.length > 1 || ptOffsets.length > 1) return { error: "repeated language marker" };
  const [enAt] = enOffsets;
  const [ptAt] = ptOffsets;
  if (enAt > ptAt) return { error: "English section must come before the Portuguese section" };
  return {
    preamble: content.slice(0, enAt),
    en: content.slice(enAt + bilingualMarkers.en.length, ptAt),
    pt: content.slice(ptAt + bilingualMarkers.pt.length),
  };
}

// Errors for a file that must carry the same content in English and Portuguese.
export function bilingualFileErrors(file, content, { minimumRatio = 0.55 } = {}) {
  const parts = splitBilingual(content);
  if (!parts) return [`${file}: must contain an English section (${bilingualMarkers.en}) followed by a Portuguese section (${bilingualMarkers.pt})`];
  if (parts.error) return [`${file}: ${parts.error}`];
  const errors = [];
  const enLanguage = detectLanguage(parts.en);
  const ptLanguage = detectLanguage(parts.pt);
  if (enLanguage === "pt-BR") errors.push(`${file}: English section is written in Portuguese`);
  if (ptLanguage === "en") errors.push(`${file}: Portuguese section is written in English`);
  const enSize = proseOf(parts.en).trim().length;
  const ptSize = proseOf(parts.pt).trim().length;
  if (Math.min(enSize, ptSize) < Math.max(enSize, ptSize) * minimumRatio) {
    errors.push(`${file}: English (${enSize} chars) and Portuguese (${ptSize} chars) sections differ too much in size; translate the whole content`);
  }
  return errors;
}
