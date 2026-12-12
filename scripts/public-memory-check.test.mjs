import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkPublicMemory, instructionModules, renderAgentInstructions } from "./public-memory-check.mjs";

function createFixture() {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "public-memory-check-"));
  const files = {
    "AGENTS.md": "generated below\n",
    ".codex/instructions/codex-general.md": `# Geral

\`.agents/skills/prompt-improver/SKILL.md\`
\`.agents/skills/desktop-browser-maintenance/SKILL.md\`
`,
    ".codex/instructions/dashboards.md": "# Dashboards\n",
    ".codex/instructions/eva-threads.md": "# Threads da Eva\n",
    ".codex/instructions/host-safety.md": "# Host\n\nNunca use `make -j`.\n`.agents/skills/ssd-usb-migration/SKILL.md`\n",
    ".codex/instructions/local-ai.md": `# Local AI

\`.agents/skills/rtx-context-optimizer/SKILL.md\`
`,
    ".codex/instructions/kia-uvo-codex-merge.md": "# Merge Kia UVO\n",
    ".codex/instructions/node-red.md": "# Node-RED\n",
    ".codex/instructions/project-memory.md": `# Memória

\`.codex/memories/<assunto>/<nome-descritivo>.md\`

1. código e configuração executável atual;
2. testes e contratos executáveis;
3. documentação operacional atual;
4. decisões arquiteturais vigentes;
5. memória versionada dos agentes.
`,
    ".codex/instructions/weekly-docs-review.md": "# Revisão semanal\n",
    "MEMORY.md": `# Índice

Fonte: \`.codex/memories/projeto/indice.md\`.

- [Tópico](.codex/memories/topico/topico.md)
- [Governança](.codex/memories/governanca/governanca-da-memoria.md)
`,
    ".codex/memories/projeto/indice.md": `# Índice canônico

- [Tópico](../topico/topico.md)
- [Governança](../governanca/governanca-da-memoria.md)
`,
    ".codex/memories/topico/topico.md": `# Tópico

Consulte [a fonte](../../../docs/FONTE.md).
`,
    ".codex/memories/governanca/governanca-da-memoria.md": `# Governança

Consulte [o guia](../../../docs/MEMORIA_VERSIONADA_AGENTES.md) e rode \`make validate-public\`.
`,
    "docs/FONTE.md": "# Fonte\n",
    "docs/MEMORIA_VERSIONADA_AGENTES.md": "# Governança da memória\n",
    ".agents/skills/prompt-improver/SKILL.md": "---\nname: prompt-improver\ndescription: Improve prompts.\n---\n",
    ".agents/skills/rtx-context-optimizer/SKILL.md": "---\nname: rtx-context-optimizer\ndescription: Optimize context.\n---\n",
    ".agents/skills/desktop-browser-maintenance/SKILL.md": "---\nname: desktop-browser-maintenance\ndescription: Test desktop browser maintenance.\n---\n",
    ".agents/skills/ssd-usb-migration/SKILL.md": "---\nname: ssd-usb-migration\ndescription: Test the system disk migration.\n---\n",
    "scripts/weekly-docs-review.prompt.md": `# Revisão

## Memória versionada dos agentes

Consulte \`.codex/instructions/**\`.
Consulte \`.codex/memories/projeto/indice.md\`.
Revise \`.codex/memories/**\`.
`,
    "scripts/public-memory-check.mjs": "// fixture\n",
    "Makefile": `validate-public:
\tnode scripts/public-memory-check.mjs
`,
  };
  for (const [file, content] of Object.entries(files)) {
    const absolute = path.join(repoRoot, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  }
  fs.writeFileSync(path.join(repoRoot, "AGENTS.md"), renderAgentInstructions(repoRoot));
  // The fixture is about the memory graph, not language: its short agent files count as legacy monolingual ones.
  const agentFile = (file) => file === "MEMORY.md" || file.endsWith("/SKILL.md")
    || /^\.codex\/(?:instructions|memories)\/.+\.md$/.test(file);
  return { repoRoot, trackedFiles: Object.keys(files), legacyMonolingual: new Set(Object.keys(files).filter(agentFile)) };
}

test("AGENTS.md is an index: only host safety is copied, every other module is linked", () => {
  const fixture = createFixture();
  const agents = fs.readFileSync(path.join(fixture.repoRoot, "AGENTS.md"), "utf8");
  assert.ok(agents.includes("Nunca use `make -j`."), "host safety stays preloaded");
  for (const { file, preload } of instructionModules.filter((module) => !module.preload)) {
    assert.equal(preload, undefined);
    assert.ok(agents.includes(`](${file}): read `), `module indexed with when to read: ${file}`);
    assert.match(agents, new RegExp(`\\]\\(${file.replaceAll(".", "\\.")}\\): read [^\\n]+\\. Leia `), `module indexed in Portuguese too: ${file}`);
  }
  assert.ok(!agents.includes("`.agents/skills/rtx-context-optimizer/SKILL.md`"), "on-demand module bodies are not inlined");
});

test("accepts a coherent public memory graph", () => {
  const fixture = createFixture();
  const result = checkPublicMemory(fixture);
  assert.deepEqual(result.errors, []);
  assert.equal(result.stats.thematicMemories, 2);
  assert.equal(result.stats.instructionFiles, 9);
});

test("reports an orphaned thematic memory", () => {
  const fixture = createFixture();
  const orphan = ".codex/memories/orfa/memoria-orfa.md";
  const absolute = path.join(fixture.repoRoot, orphan);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, "# Órfã\n");
  fixture.trackedFiles.push(orphan);

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes(`${orphan}: orphaned from MEMORY.md`)));
  assert.ok(result.errors.some((error) => error.includes(`orphaned from .codex/memories/projeto/indice.md`)));
});

test("reports broken links without reading an untracked target", () => {
  const fixture = createFixture();
  fs.writeFileSync(
    path.join(fixture.repoRoot, ".codex/memories/topico/topico.md"),
    "# Tópico\n\n[Ausente](../../../docs/AUSENTE.md)\n",
  );

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes("broken or untracked relative link")));
});

test("an untracked file cannot satisfy the public memory graph", () => {
  const fixture = createFixture();
  const untracked = ".codex/memories/untracked/untracked-topic.md";
  const absolute = path.join(fixture.repoRoot, untracked);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, "# Present only in the worktree\n");
  fs.appendFileSync(
    path.join(fixture.repoRoot, "MEMORY.md"),
    `\n- [Untracked](.codex/memories/untracked/untracked-topic.md)\n`,
  );

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes("broken or untracked relative link")));
  assert.ok(result.errors.some((error) => error.includes("points to unknown thematic memory")));
});

test("rejects tracked Claude instruction files and private runtime paths", () => {
  const fixture = createFixture();
  fixture.trackedFiles.push(
    "CLAUDE.md",
    "docs/claude.md",
    "docs/CLAUDE.local.md",
    ".agent-history/turns.jsonl",
    ".agents/runtime-state.json",
    ".agents/skills/other-skill/SKILL.md",
    ".agents/skills/prompt-improver/SKILL.md",
    ".agents/skills/prompt-improver/agents/openai.yaml",
    ".agents/skills/prompt-improver/references/unapproved.md",
    ".agents/skills/rtx-context-optimizer/SKILL.md",
    ".agents/skills/rtx-context-optimizer/agents/openai.yaml",
    ".codex/hooks.json",
    ".codex/session-state.json",
  );

  const result = checkPublicMemory(fixture);
  for (const file of ["CLAUDE.md", "docs/claude.md", "docs/CLAUDE.local.md"]) {
    assert.ok(result.errors.includes(`${file}: Claude Code must use the repository AGENTS.md`));
  }
  assert.ok(result.errors.some((error) => error.startsWith(".agent-history/turns.jsonl:")));
  assert.ok(result.errors.some((error) => error.startsWith(".agents/runtime-state.json:")));
  assert.ok(result.errors.some((error) => error.startsWith(".agents/skills/other-skill/SKILL.md:")));
  assert.ok(result.errors.some((error) => error.startsWith(".agents/skills/prompt-improver/references/unapproved.md:")));
  assert.ok(result.errors.every((error) => !error.startsWith(".agents/skills/prompt-improver/SKILL.md:")));
  assert.ok(result.errors.every((error) => !error.startsWith(".agents/skills/prompt-improver/agents/openai.yaml:")));
  assert.ok(result.errors.every((error) => !error.startsWith(".agents/skills/rtx-context-optimizer/SKILL.md:")));
  assert.ok(result.errors.every((error) => !error.startsWith(".agents/skills/rtx-context-optimizer/agents/openai.yaml:")));
  assert.ok(result.errors.every((error) => !error.startsWith(".codex/hooks.json:")));
  assert.ok(result.errors.some((error) => error.startsWith(".codex/session-state.json:")));
});

test("reports private-data patterns without echoing their value", () => {
  const fixture = createFixture();
  const privateValue = ["192", "168", "44", "10"].join(".");
  fs.writeFileSync(
    path.join(fixture.repoRoot, ".codex/memories/topico/topico.md"),
    `# Tópico\n\nEndpoint privado: ${privateValue}\n`,
  );

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes("prohibited private-data pattern: private-ipv4")));
  assert.ok(result.errors.every((error) => !error.includes(privateValue)));
});

test("reports duplicate instruction headings and the obsolete memory glob", () => {
  const fixture = createFixture();
  fs.writeFileSync(
    path.join(fixture.repoRoot, "scripts/weekly-docs-review.prompt.md"),
    `# Revisão

## Memória versionada dos agentes

memories/**

## Memória versionada dos agentes
`,
  );

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes("duplicate level-two heading")));
  assert.ok(result.errors.some((error) => error.includes("canonical memory glob is missing")));
  assert.ok(result.errors.some((error) => error.includes("canonical instruction glob is missing")));
  assert.ok(result.errors.some((error) => error.includes("obsolete memory glob")));
});

test("rejects oversized preload and missing canonical skill references", () => {
  const fixture = createFixture();
  const agentsPath = path.join(fixture.repoRoot, "AGENTS.md");
  const generalPath = path.join(fixture.repoRoot, ".codex/instructions/codex-general.md");
  const general = fs.readFileSync(generalPath, "utf8")
    .replace(".agents/skills/prompt-improver/SKILL.md", "prompt skill removed");
  fs.writeFileSync(generalPath, general);
  fs.appendFileSync(agentsPath, `\n${"x".repeat(33_000)}\n`);

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes("instruction preload exceeds")));
  assert.ok(result.errors.some((error) => error.includes("prompt-improver/SKILL.md")));
});

test("rejects a stale generated instruction aggregate", () => {
  const fixture = createFixture();
  const agentsPath = path.join(fixture.repoRoot, "AGENTS.md");
  fs.appendFileSync(agentsPath, "\nstale manual edit\n");

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes("generated instruction aggregate is stale")));
});

test("rejects a weekly prompt that treats MEMORY.md as canonical", () => {
  const fixture = createFixture();
  fs.appendFileSync(
    path.join(fixture.repoRoot, "scripts/weekly-docs-review.prompt.md"),
    "\nMEMORY.md é o índice canônico.\n",
  );

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes("compatibility index")));
});

test("rejects mounting repository AGENTS.md as a global Codex instruction", () => {
  const fixture = createFixture();
  const compose = "services:\n  bridge:\n    volumes:\n      - ./AGENTS.md:/home/node/.codex/AGENTS.md:ro\n";
  fs.writeFileSync(path.join(fixture.repoRoot, "docker-compose.yml"), compose);
  fixture.trackedFiles.push("docker-compose.yml");

  const result = checkPublicMemory(fixture);
  assert.ok(result.errors.some((error) => error.includes("must not be mounted")));
});

test("agent files carry English first and the same content in Portuguese", () => {
  const fixture = createFixture();
  const file = ".codex/instructions/eva-threads.md";
  fixture.legacyMonolingual.delete(file);
  let errors = checkPublicMemory(fixture).errors;
  assert.ok(errors.some((error) => error.startsWith(`${file}: must contain an English section`)));

  const english = "Eva creates threads only through the task tool and never in a subfolder. When the thread ends, the summary "
    + "must name the cause, what changed and the evidence, and it must not contain a URL, an IP or a secret.";
  const portuguese = "A Eva cria threads só pela ferramenta de tarefas e nunca em uma subpasta. Quando a thread termina, o resumo "
    + "deve citar a causa, o que mudou e a evidência, e não pode conter URL, IP ou segredo.";
  const write = (content) => fs.writeFileSync(path.join(fixture.repoRoot, file), content);
  write(`# Threads da Eva\n\n<!-- lang: en -->\n\n${english}\n\n<!-- lang: pt-BR -->\n\n${portuguese}\n`);
  assert.deepEqual(checkPublicMemory(fixture).errors, []);

  write(`# Eva\n\n<!-- lang: pt-BR -->\n\n${portuguese}\n\n<!-- lang: en -->\n\n${english}\n`);
  assert.ok(checkPublicMemory(fixture).errors.includes(`${file}: English section must come before the Portuguese section`));

  write(`# Eva\n\n<!-- lang: en -->\n\n${portuguese}\n\n<!-- lang: pt-BR -->\n\n${portuguese}\n`);
  assert.ok(checkPublicMemory(fixture).errors.includes(`${file}: English section is written in Portuguese`));

  write(`# Eva\n\n<!-- lang: en -->\n\nTo do.\n\n<!-- lang: pt-BR -->\n\n${portuguese}\n`);
  assert.ok(checkPublicMemory(fixture).errors.some((error) => error.startsWith(`${file}: English (`)));

  write(`# Threads da Eva\n\n<!-- lang: en -->\n\n${english}\n\n<!-- lang: pt-BR -->\n\n${portuguese}\n`);
  fixture.legacyMonolingual.add(file);
  errors = checkPublicMemory(fixture).errors;
  assert.ok(errors.includes(`${file}: is bilingual now; remove it from legacyMonolingualAgentFiles in scripts/public-memory-check.mjs`));
});
