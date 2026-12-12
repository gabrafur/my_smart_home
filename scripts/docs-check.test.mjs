import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkDocumentation, mermaidBlockIssues } from "./docs-check.mjs";

function fixture(t) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "docs-check-"));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const files = {
    "README.md": "# Project\n\n[Português](README.pt-BR.md)\n\n[Docs](docs/README.en.md)\n",
    "README.pt-BR.md": "# Projeto\n\n[English](README.md)\n\n[Docs](docs/README.md)\n",
    "docs/README.md": "# Documentação\n\n[English](README.en.md)\n\n[Guia](GUIDE.md#seção-válida)\n",
    "docs/README.en.md": "# Documentation\n\n[Português](README.md)\n\n[Guide](GUIDE.en.md#valid-section)\n",
    "docs/GUIDE.md": "# Guia\n\n[English](GUIDE.en.md)\n\n## Seção válida\n",
    "docs/GUIDE.en.md": "# Guide\n\n[Português](GUIDE.md)\n\n## Valid section\n",
    "docs/i18n-manifest.json": JSON.stringify({
      schema_version: 2,
      primary_language: "pt-BR",
      github_landing_language: "en",
      areas: ["overview", "getting-started"],
      strategies: ["full pair", "summary pair", "third-party/not-translated", "archived"],
      documents: [
        { id: "root-readme", area: "overview", strategy: "full pair", pt: "README.pt-BR.md", en: "README.md" },
        { id: "docs-index", area: "overview", strategy: "full pair", pt: "docs/README.md", en: "docs/README.en.md" },
        { id: "guide", area: "getting-started", strategy: "full pair", pt: "docs/GUIDE.md", en: "docs/GUIDE.en.md" },
      ],
    }),
    "docker-compose.yml": "services:\n  core:\n    image: example.invalid/core\n",
    "Makefile": "validate-public:\n\t@true\n",
  };
  for (const [file, content] of Object.entries(files)) {
    const absolute = path.join(repoRoot, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  }
  return { repoRoot, trackedFiles: Object.keys(files), legacyPortugueseOnly: new Set() };
}

test("accepts a recursive, bilingual and reachable documentation graph", (t) => {
  const input = fixture(t);
  const result = checkDocumentation(input);
  assert.deepEqual(result.errors, []);
  assert.equal(result.stats.markdownFiles, 6);
  assert.equal(result.stats.pairs, 3);
});

test("rejects broken anchors and orphaned recursive documents", (t) => {
  const input = fixture(t);
  fs.appendFileSync(path.join(input.repoRoot, "docs/README.md"), "\n[Broken](GUIDE.md#missing)\n");
  fs.writeFileSync(path.join(input.repoRoot, "docs/ORPHAN.md"), "# Órfão\n");
  input.trackedFiles.push("docs/ORPHAN.md");
  const result = checkDocumentation(input);
  assert.ok(result.errors.some((error) => error.includes("missing Markdown anchor")));
  assert.ok(result.errors.some((error) => error.includes("docs/ORPHAN.md: orphaned")));
});

test("an untracked link target cannot satisfy public documentation", (t) => {
  const input = fixture(t);
  fs.writeFileSync(path.join(input.repoRoot, "docs/UNTRACKED.md"), "# Untracked\n");
  fs.appendFileSync(path.join(input.repoRoot, "docs/README.md"), "\n[Untracked](UNTRACKED.md)\n");
  const result = checkDocumentation(input);
  assert.ok(result.errors.some((error) => error.includes("broken or untracked relative link")));
});

test("accepts documented private runtime paths that must remain untracked", (t) => {
  const input = fixture(t);
  fs.appendFileSync(
    path.join(input.repoRoot, "docs/GUIDE.md"),
    "\nRequests use `homeassistant/.git-backup-trigger/` at runtime.\n",
  );
  const result = checkDocumentation(input);
  assert.deepEqual(result.errors, []);
});

test("requires every public human document to declare an i18n strategy", (t) => {
  const input = fixture(t);
  fs.writeFileSync(path.join(input.repoRoot, "docs/UNCLASSIFIED.md"), "# Unclassified\n");
  fs.appendFileSync(path.join(input.repoRoot, "docs/README.md"), "\n[New](UNCLASSIFIED.md)\n");
  input.trackedFiles.push("docs/UNCLASSIFIED.md");
  const result = checkDocumentation(input);
  assert.ok(result.errors.some((error) => error.includes("human documentation is not classified")));
});

test("validates cited Make and npm commands", (t) => {
  const input = fixture(t);
  fs.appendFileSync(
    path.join(input.repoRoot, "docs/GUIDE.md"),
    "\nRun `make missing-target` and `npm --prefix tool run missing`.\n",
  );
  const result = checkDocumentation(input);
  assert.ok(result.errors.some((error) => error.includes("unknown Make target")));
  assert.ok(result.errors.some((error) => error.includes("unknown npm package prefix")));
});

test("allows historical source paths only in documents declared archived", (t) => {
  const input = fixture(t);
  const archive = "docs/ARCHIVE.md";
  fs.writeFileSync(path.join(input.repoRoot, archive), "# Archive\n\nHistorical source path: `scripts/local-ai/runtime.py`.\n");
  fs.appendFileSync(path.join(input.repoRoot, "docs/README.md"), "\n[Archive](ARCHIVE.md)\n");
  input.trackedFiles.push(archive);
  const manifestPath = path.join(input.repoRoot, "docs/i18n-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.documents.push({ path: archive, area: "getting-started", strategy: "archived", language: "en" });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  assert.deepEqual(checkDocumentation(input).errors, []);

  manifest.documents.at(-1).strategy = "summary pair";
  manifest.documents.at(-1).summary = "docs/README.md";
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.ok(checkDocumentation(input).errors.some((error) => error.includes("referenced path is missing")));
});

test("flags Mermaid blocks GitHub cannot render", () => {
  const valid = "# Doc\n\n```mermaid\n---\nconfig:\n  layout: elk\n---\nflowchart LR\n  subgraph A[Box]\n    x --> y\n  end\n```\n";
  assert.deepEqual(mermaidBlockIssues(valid), []);
  const unknown = "```mermaid\nflowchar LR\n  a --> b\n```\n";
  assert.match(mermaidBlockIssues(unknown)[0].message, /known diagram type/);
  const unbalanced = "```mermaid\nflowchart TB\n  subgraph A\n  a --> b\n```\n";
  assert.match(mermaidBlockIssues(unbalanced)[0].message, /1 subgraph\(s\) and 0 end/);
  const extraEnd = "```mermaid\nflowchart TB\n  a --> b\n  end\n```\n";
  assert.equal(mermaidBlockIssues(extraEnd).length, 1);
});

test("reports a broken Mermaid block with its document and line", (t) => {
  const input = fixture(t);
  fs.appendFileSync(path.join(input.repoRoot, "docs/GUIDE.md"), "\n```mermaid\nflowchart LR\n  subgraph A\n```\n");
  const result = checkDocumentation(input);
  assert.ok(result.errors.some((error) => /^docs\/GUIDE\.md:\d+: Mermaid flowchart has 1 subgraph/.test(error)));
});

test("the English landing page links only to documents with an English version", (t) => {
  const input = fixture(t);
  const manifestPath = path.join(input.repoRoot, "docs/i18n-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.documents.push(
    { path: "docs/ONLY_PT.md", area: "getting-started", strategy: "summary pair", language: "pt-BR", summary: "docs/SUMMARIES.en.md" },
    { path: "docs/SUMMARIES.en.md", area: "getting-started", strategy: "summary pair", language: "en", summary: "docs/ONLY_PT.md" },
  );
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.writeFileSync(path.join(input.repoRoot, "docs/ONLY_PT.md"), "# Só português\n\n[Resumo](SUMMARIES.en.md)\n");
  fs.writeFileSync(path.join(input.repoRoot, "docs/SUMMARIES.en.md"), "# Summaries\n\n## Only PT\n\n[Full guide](ONLY_PT.md)\n");
  input.trackedFiles.push("docs/ONLY_PT.md", "docs/SUMMARIES.en.md");
  input.legacyPortugueseOnly = new Set(["docs/ONLY_PT.md"]);
  fs.appendFileSync(path.join(input.repoRoot, "README.md"), "\n[Guide](docs/ONLY_PT.md)\n");
  let result = checkDocumentation(input);
  assert.ok(result.errors.some((error) => error.startsWith("README.md:") && error.includes("without an English version: docs/ONLY_PT.md")));

  const readme = fs.readFileSync(path.join(input.repoRoot, "README.md"), "utf8");
  fs.writeFileSync(path.join(input.repoRoot, "README.md"), readme.replace("docs/ONLY_PT.md", "docs/SUMMARIES.en.md#only-pt"));
  result = checkDocumentation(input);
  assert.deepEqual(result.errors, []);
});

test("refuses a new Portuguese-only document and keeps the legacy list shrinking", (t) => {
  const input = fixture(t);
  const manifestPath = path.join(input.repoRoot, "docs/i18n-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.documents.push(
    { path: "docs/NOVO.md", area: "getting-started", strategy: "summary pair", language: "pt-BR", summary: "docs/README.en.md" },
  );
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.writeFileSync(path.join(input.repoRoot, "docs/NOVO.md"), "# Novo\n\n[English](README.en.md)\n");
  input.trackedFiles.push("docs/NOVO.md");
  fs.appendFileSync(path.join(input.repoRoot, "docs/README.md"), "\n[Novo](NOVO.md)\n");
  assert.ok(checkDocumentation(input).errors.some((error) => error.startsWith("docs/NOVO.md: new Portuguese-only document")));

  input.legacyPortugueseOnly = new Set(["docs/NOVO.md"]);
  assert.deepEqual(checkDocumentation(input).errors, []);

  input.legacyPortugueseOnly = new Set(["docs/NOVO.md", "docs/GUIDE.md"]);
  const errors = checkDocumentation(input).errors;
  assert.ok(errors.some((error) => error.startsWith("docs/GUIDE.md: now has an English pair")));
  assert.ok(errors.some((error) => error.startsWith("docs/GUIDE.md: listed in legacyPortugueseOnlyDocuments")));
});

test("refuses an English pair written in Portuguese or reduced to a stub", (t) => {
  const input = fixture(t);
  const portuguese = "# Guia\n\n[Português](GUIDE.md)\n\n## Valid section\n\nEste guia explica como a casa funciona quando o alarme está armado e o portão não fecha. "
    + "Para cada evento, o fluxo deve registrar a causa e não repetir a notificação que já foi enviada para o celular da casa.\n";
  fs.writeFileSync(path.join(input.repoRoot, "docs/GUIDE.en.md"), portuguese);
  fs.writeFileSync(path.join(input.repoRoot, "docs/GUIDE.md"), portuguese.replace("[Português](GUIDE.md)", "[English](GUIDE.en.md)").replace("Valid section", "Seção válida"));
  assert.ok(checkDocumentation(input).errors.some((error) => error === "docs/GUIDE.en.md: English pair is written in Portuguese"));

  fs.writeFileSync(path.join(input.repoRoot, "docs/GUIDE.en.md"), "# Guide\n\n[Português](GUIDE.md)\n\n## Valid section\n\nTo do.\n");
  assert.ok(checkDocumentation(input).errors.some((error) => error.startsWith("docs/GUIDE.md: pair sizes differ too much")));
});
