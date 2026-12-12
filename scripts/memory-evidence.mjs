import crypto from "node:crypto";
import { bilingualMarkers, splitBilingual } from "./language-detect.mjs";

export const digest = (text) => crypto.createHash("sha256").update(text).digest("hex");
const recordPattern = /<!-- memory-record (\{[^\n]+\}) -->\n([\s\S]*?)<!-- \/memory-record -->/g;
const portugueseIdSuffix = "-pt-br";
export const categories = new Set([
  "LONG_LIVED_DECISION", "ARCHITECTURE", "CONSTRAINT", "IMPORTANT_DISCOVERY",
  "OPERATING_PROCEDURE", "KNOWN_FAILURE_MODE", "PROJECT_CONVENTION",
]);

export function records(markdown) {
  const found = [...markdown.matchAll(recordPattern)].map((match) => ({
    metadata: JSON.parse(match[1]), body: match[2], raw: match[0], offset: match.index,
  }));
  if ((markdown.match(/<!-- memory-record /g) || []).length !== found.length ||
      (markdown.match(/<!-- \/memory-record -->/g) || []).length !== found.length) {
    throw new Error("malformed memory record");
  }
  return found;
}

export const VOLATILE_EVIDENCE = new Set(["docker-compose.yml", "compose.modules.yml"]);

function checkRecordPairs({ preamble, en, pt }) {
  if (records(preamble).length) throw new Error("memory records must be inside a language section");
  const english = new Map(records(en).map(({ metadata }) => [metadata.id, metadata]));
  for (const { metadata } of records(pt)) {
    const id = metadata.id.slice(0, -portugueseIdSuffix.length);
    if (!metadata.id.endsWith(portugueseIdSuffix) || !english.has(id)) {
      throw new Error(`${metadata.id}: missing English memory record`);
    }
    const paired = { ...metadata, id };
    const canonical = english.get(id);
    if (Object.keys(paired).length !== Object.keys(canonical).length ||
        Object.keys(canonical).some((key) => JSON.stringify(paired[key]) !== JSON.stringify(canonical[key]))) {
      throw new Error(`${id}: bilingual memory record metadata differ`);
    }
    english.delete(id);
  }
  if (english.size) throw new Error(`${[...english.keys()].join(", ")}: missing Portuguese memory record`);
}

// Fingerprints detect source drift; they do not establish semantic truth.
export function checkEvidence(markdown, readPublic) {
  const errors = [];
  const ids = new Set();
  try {
    for (const { metadata: m, body } of records(markdown)) {
      if (/(?:password|senha|secret|api_key|access_token)\s*[:=]\s*["']?[^\s"'<>]{8,}/i.test(body + JSON.stringify(m))) throw new Error("prohibited credential assignment in memory record");
      if (typeof m.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(m.id) || ids.has(m.id)) throw new Error("invalid or duplicate memory id");
      ids.add(m.id);
      if (!categories.has(m.category) || !["VERIFIED_FACT", "PROJECT_DECISION"].includes(m.kind)) throw new Error("unverified memory kind/category");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(m.last_verified) || !Number.isFinite(Date.parse(m.last_verified)) || new Date(m.last_verified).toISOString().slice(0, 10) !== m.last_verified || !body.trim()) throw new Error("invalid verification date/body");
      if (!Array.isArray(m.evidence) || !m.evidence.length) throw new Error("missing memory evidence");
      for (const e of m.evidence) {
        if (typeof e.file !== "string" || !/^[a-f0-9]{64}$/.test(e.sha256)) throw new Error("invalid evidence reference");
        // Automated update workers rewrite image pins here; a fingerprint would fail every update backup.
        if (VOLATILE_EVIDENCE.has(e.file)) throw new Error(`volatile evidence source ${e.file}; cite a stable source instead`);
        const source = readPublic(e.file);
        if (digest(source) !== e.sha256) errors.push(`${m.id}: evidence_changed; revalidate source ${e.file}`);
      }
    }
    const sections = splitBilingual(markdown);
    if (sections && !sections.error) checkRecordPairs(sections);
  } catch (error) {
    errors.push(error.message);
  }
  return errors;
}

function reconcileSection(markdown, candidate, { refreshDate = false } = {}) {
  const { id, category, kind, last_verified, evidence, title, body } = candidate;
  if (typeof title !== "string" || !title.trim() || /[\r\n<>]/.test(title) || typeof body !== "string" || /<!--|-->/.test(body)) throw new Error("invalid memory text");
  const metadata = { id, category, kind, last_verified, evidence };
  const replacement = `<!-- memory-record ${JSON.stringify(metadata)} -->\n## ${title}\n\n${body.trim()}\n\n<!-- /memory-record -->`;
  const old = records(markdown).find((r) => r.metadata.id === id);
  if (old) {
    // Repeating an unchanged fact does not manufacture a new verification date.
    const previous = { ...old.metadata, last_verified };
    if (!refreshDate && JSON.stringify(previous) === JSON.stringify(metadata) &&
        old.body === `## ${title}\n\n${body.trim()}\n\n`) return markdown;
    return markdown.slice(0, old.offset) + replacement + markdown.slice(old.offset + old.raw.length);
  }
  return `${markdown.trimEnd()}\n\n${replacement}\n`;
}

export function reconcileRecord(markdown, candidate) {
  const sections = splitBilingual(markdown);
  if (!sections) return reconcileSection(markdown, candidate);
  if (sections.error) throw new Error(sections.error);

  const { id, translations } = candidate;
  const portuguese = translations?.["pt-BR"];
  if (typeof id !== "string" || id.endsWith(portugueseIdSuffix)) throw new Error("invalid canonical memory id");
  if (!portuguese) throw new Error("bilingual memory candidate requires translations.pt-BR");
  const translatedCandidate = {
    ...candidate, id: id + portugueseIdSuffix, title: portuguese.title, body: portuguese.body,
  };
  let en = reconcileSection(sections.en, candidate);
  let pt = reconcileSection(sections.pt, translatedCandidate);
  if (en === sections.en && pt === sections.pt) return markdown;
  if (en === sections.en) en = reconcileSection(en, candidate, { refreshDate: true });
  if (pt === sections.pt) pt = reconcileSection(pt, translatedCandidate, { refreshDate: true });
  return `${sections.preamble}${bilingualMarkers.en}${en.trimEnd()}\n\n${bilingualMarkers.pt}${pt}`;
}
