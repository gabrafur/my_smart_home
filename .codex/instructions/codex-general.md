# Políticas gerais do Codex

After MCP deploys, test the previously blocked capability with Eva; follow `.agents/skills/desktop-browser-maintenance/SKILL.md` for this and authorized browser work.

## Prompt processing and model routing

Execute requests directly without initial confirmation or automatic rewriting.

## Prompt improvement

For explicit prompt improvement, rewriting, structure or copy-safe requests, use
`.agents/skills/prompt-improver/SKILL.md`. Preserve the request's intent, scope,
constraints, technical context, and optionality.

## Chat Title Policy

Only when asked, suggest a specific (not generic) 3–8-word title in the user's
language; never rename the conversation.

## Model Routing Policy

Newest model per category: `docs/CODEX_MODELOS.md`.

Use the cheapest option with a high probability of completing the task correctly, considering deterministic tools, local scripts and local AI/Ollama before model escalation.

### Luna

Use for clear, small or localized changes, mechanical or easily validated
transformations, extraction, simple documentation, boilerplate and tests.
Prefer `low`; `medium` for ordinary bounded work; `high` only with concrete
justification.

### Terra

Use for substantial or multi-file engineering, debugging, implementation plus
tests, refactoring, repository/Git/CI work, infrastructure, integrations,
moderate architecture and PR analysis. Prefer `medium`; `high` for multi-step
debugging or architecture; `xhigh` only if unusually difficult.

### Sol

Use for materially difficult or ambiguous work, unresolved complex debugging,
broad analysis, high-risk migrations, security-sensitive reasoning, complex
architecture, multi-system RCA or demonstrated Terra limitations. Effort:
`medium` if clear, `high` complex, `xhigh` very difficult, `max` exceptional.

Do not select a stronger model merely because a task involves code, a long
prompt, a large repository or many files.

Do not create, repair, install, restart, or reconfigure Ollama infrastructure as part of model routing.

Only exception: the pinned `local-ai-rtx` `recover-endpoint.mjs`, when
machine-private configuration enables it, may send Wake-on-LAN and make at most
two idempotent attempts to start the existing WSL/Ollama service and reconcile
the configured `11435` portproxy, keeping strict SSH host verification and the
firewall scope. Never install, bind a wildcard listener, reboot or run it for
passive health polling; after two failures use the OpenAI fallback, never
manual repeats.

## Confirmation and Continuation Policy

No initial confirmation gate; `continue` is ordinary input unless a risky action independently needs confirmation.

## Conclusao

Siga docs/ESTRATEGIA_DE_TESTES.md.

## Diagnósticos claros

Em diagnósticos do instalador MCP, identifique a família, o alvo, a revisão e a etapa consultada. Verifique o catálogo e a admissão efetiva antes de classificar um serviço como desabilitado. Uma recusa ou validade expirada do bootstrap descreve somente aquela rota. Consulte o [procedimento de diagnóstico](../../docs/raspberry-mcp/installation.md#diagnóstico-do-instalador-em-uma-instalação-ativa).

Respostas MCP e notificações citam a causa concreta (ex.: créditos de IA esgotados e reset), com códigos estáticos, sem dados privados.

## Branch

Em tarefas interativas, trabalhe e publique direto na `main`, sem pull requests.

Publique via `python3 scripts/git-publication-evidence.py publish`, depois
`observe` sem reenviar; CI vermelho em `main` se corrige antes de publicar.
Antes do commit, rode `node scripts/affected-tests.mjs --run`: executa, um por
vez, os testes de qualquer área que leem os arquivos alterados (em 05/12 dois
pushes foram recusados por testes de outra área que liam `AGENTS.md`).

## Commit message policy

Use Conventional Commits in English for every commit created by Codex, following
the style of `fix: make Codex card loading deterministic`:

```text
<type>[(optional-scope)][!]: <imperative description>
```

- Use one of `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`, `build`,
  `perf`, or `revert`.
- Start the description with a lowercase word, use the imperative mood, keep the
  complete subject to at most 72 characters, and do not end it with punctuation.
- Add a lowercase scope only when it makes the affected subsystem materially
  clearer. Use `!` and a `BREAKING CHANGE:` footer for breaking changes.
- Keep the subject focused on one change. Put motivation, migration notes, and
  verification details in the body when they are useful.
- Before committing, run `node scripts/commit-message-check.mjs --subject
  '<subject>'`. After committing, `make validate-commit-message` validates
  `HEAD` and `make validate-public` includes the same check.
- Keep the versioned hooks enabled with `make install-git-hooks`. Never bypass
  the `commit-msg` hook with `--no-verify` for a commit created by Codex.

Do not imitate legacy commit subjects that predate this policy. Automated
commits made by repository scripts must follow the same format.

## Atualizações automáticas de integrações vendorizadas

Quando HACS ou outro atualizador alterar uma integração cujo código está
versionado no repositório, trate a mutação como atualização upstream ainda não
reconciliada; não a reverta silenciosamente nem a publique sem auditoria.

Antes de deploy, commit ou push:

- resolva a tag, o commit e, quando existir, o objeto de tag exatos;
- compare byte a byte o diretório versionado com o upstream e enumere cada
  delta local;
- preserve e valide a licença upstream, notices e documentos de proveniência;
- reaplique deltas locais de forma mínima, com teste de regressão específico;
- não presuma que toda nova classe de entidade expõe atributos de coordenador;
  faça inscrição por capacidade explícita e mantenha entidades com polling
  independente fora do conjunto coordenado;
- valide a configuração do Home Assistant, execute os testes afetados e observe
  ao menos um ciclo nativo de polling sem repetir o erro;
- confirme que registros de entidades e o Recorder foram preservados antes de
  encerrar a tarefa.

Reinicie somente o serviço necessário para carregar a integração. Uma
atualização automática não autoriza reiniciar o host nem remover entidades,
histórico ou estado persistente.

## Idioma da documentação e das regras / Documentation and rule language

Documentação nova ou alterada e regras (módulos de `.codex/instructions/`) ficam em português
e inglês, com o mesmo conteúdo. Documentos em `docs/` usam par completo `X.md` + `X.en.md`
registrado em `docs/i18n-manifest.json` (rode `node scripts/docs-check.mjs`); módulos de
instruções levam as duas versões no mesmo arquivo. Ao tocar num guia que hoje só tem resumo em
inglês, acrescente a versão em inglês da parte alterada ou separe-a num par completo.

New or changed documentation and rules (modules in `.codex/instructions/`) are written in
Portuguese and English with the same content. Documents in `docs/` use a full pair `X.md` +
`X.en.md` registered in `docs/i18n-manifest.json` (run `node scripts/docs-check.mjs`);
instruction modules carry both versions in the same file. When touching a guide that today has
only an English summary, add the English version of the changed part or split it into a full
pair.

