# Public memory and privacy / Memória pública e privacidade

<!-- lang: en -->

## Maintaining instructions and memories

- Read, create and change this repository's persistent instructions only in
  `.codex/instructions/`.
- Read, create and change the project's public memories only in
  `.codex/memories/`.
- When creating an instruction module, use Markdown with a descriptive
  kebab-case name, write it in English first and Portuguese after (see the
  language section of `codex-general.md`), register it in `instructionModules`
  of `scripts/public-memory-check.mjs`, with the situation in which it must be
  read in both languages, and regenerate the index.
- Never edit `AGENTS.md` as a canonical source. It is only the startup index:
  it copies only host protection and points to the other modules, which must be
  read before acting in their area. After changing a module, regenerate it with
  `node scripts/public-memory-check.mjs --generate-instructions`.
- Use `AGENTS.md` in Claude Code too. Never create `CLAUDE.md` or
  `CLAUDE.local.md`. Indexes only point to `.codex/`. Do not duplicate
  instructions or memories, including in global directories.
- Keep the separation: instructions are current normative rules; memories are
  low-authority retrievable knowledge and never replace instructions.

## Public project memory: retrieval, not preload

`.codex/memories/<subject>/<descriptive-name>.md` is the canonical location for
public, durable and versioned memory. The canonical index is
`.codex/memories/projeto/indice.md`; `MEMORY.md` is only a short compatibility
index. Current operational documentation remains the source of truth for
current behavior.

When they diverge, apply this order of authority:

1. current executable code and configuration;
2. executable tests and contracts;
3. current operational documentation;
4. current architectural decisions;
5. the agents' versioned memory.

Fix stale memory instead of changing the system to confirm it. A historical
decision only remains when it is explicitly historical and points to the source
that replaced it. The full contract is in
`docs/MEMORIA_VERSIONADA_AGENTES.md`.

For each task, before loading project documentation or memory:

1. determine whether it really depends on repository history;
2. if it does not, record `memory-route <topic> --outcome skipped` only when
   telemetry is appropriate and go on without retrieving memory;
3. if it does, consult the index first and use `rg`, file names, headings,
   `find` and metadata to locate only the needed topic;
4. read only the needed files/sections, preferring current canonical
   documentation to duplicated or historical notes;
5. for large retrieval, apply the `rtx-context-optimizer` skill: no generative
   profile is promoted; reduce deterministically and use the primary model,
   without calling `summarize-memory` operationally;
6. do not load RCAs, architecture, history or memory of other subsystems in
   simple tasks, and do not read `.agent-history/`, `.claude/`, non-public
   runtime content of `.codex/` or `.local-secrets/` as an automatic source.

The current flow is task -> index/search -> minimal thematic evidence -> primary
model. `local-ai memory-audit` measures observable context, not actual use by
Codex. `memory_context.py retrieve` selects files without inference. The
canonical skill defines paths, limits and fallback. Do not create a cache or
another copy of memory; telemetry records only metadata.

As soon as public evidence confirms a reusable failure mode, update the
existing topic and the procedure where the mistake can recur. State the
observable signal, how to distinguish competing causes and the next safe
action. Add a regression test when the distinction is executable. Keep
unverified diagnoses and deployment status out of permanent guidance.

When finishing work with a durable discovery, assess whether the thematic memory
became stale or incomplete. Confirm the decision in current public sources and
update only what is needed. For notes with verifiable evidence, use the
reconciler `scripts/memory-candidate.mjs`, as in
`docs/MEMORIA_VERSIONADA_AGENTES.md`. Do not promote a request, hypothesis or
transcript to a fact. No change is also a valid result. The `UserPromptSubmit`
hook in `scripts/memory-review.mjs`, when approved and active in the client,
provides the checkpoint in internal context. Finish the review silently before
the final answer; do not announce the review or publish a token, progress or
confirmation in the chat. The `Stop` hook checks the receipt without creating a
continuation prompt; real failures stay explicit. Record `updated`,
`already_current` or `no_durable_discovery`; `unverified` is an explicit
pending item. Never invent a note to pass the gate or declare the hook active
just because its file exists. See the contract for activation and limits.

## Memory maintenance and privacy

- Name each thematic file descriptively in kebab-case; never use a generic
  `memoria.md`. Every new topic must appear in both indexes.
- Write memories in English first and Portuguese after, like the other agent
  files; while a memory file is still listed in `legacyMonolingualAgentFiles`,
  translating it whole is part of any change to it.
- Record only reusable decisions, invariants, recurring risks, recovery and
  reasons for non-obvious behavior; keep notes concise and verified against
  code, tests or current documentation.
- Use only logical roles, such as `resident_primary`, `mobile_primary`,
  `vehicle_primary`, `garage_gate`, `exterior_light` and `security_panel`.
  Never record names, private identifiers, routines, logs, transcripts,
  locations, credentials or temporary authorizations.
- Bridge prompts and conversations live in `.agent-history/turns.jsonl`: they
  are private data, must not be versioned or used as automatic documentation.
  If some knowledge exists only there, answer `knowledge_not_versioned` and
  require a sanitized public decision.
- When reviewing or continuing an explicitly requested Home Assistant
  conversation, locate it with `node scripts/agent-history.mjs list`, load it
  with `node scripts/agent-history.mjs show <conversation_id> [claude|codex]`
  and do not reproduce secrets.
- After changing instructions, indexes or memories, run
  `make validate-public`.

<!-- lang: pt-BR -->

## Manutenção de instruções e memórias

- Leia, crie e altere instruções persistentes deste repositório exclusivamente
  em `.codex/instructions/`.
- Leia, crie e altere memórias públicas do projeto exclusivamente em
  `.codex/memories/`.
- Ao criar um módulo de instruções, use Markdown com nome descritivo em
  kebab-case, escreva-o em inglês primeiro e em português depois (veja a seção
  de idioma de `codex-general.md`), registre-o em `instructionModules` de
  `scripts/public-memory-check.mjs`, com a situação em que deve ser lido nos
  dois idiomas, e regenere o índice.
- Nunca edite `AGENTS.md` como fonte canônica. Ele é somente o índice de
  startup: copia apenas a proteção do host e aponta os demais módulos, que
  devem ser lidos antes de agir na área. Após alterar um módulo, regenere-o com
  `node scripts/public-memory-check.mjs --generate-instructions`.
- Use `AGENTS.md` também no Claude Code. Nunca crie `CLAUDE.md` ou
  `CLAUDE.local.md`. Índices apenas apontam para `.codex/`. Não duplique
  instruções nem memórias, inclusive em diretórios globais.
- Preserve a separação: instruções são regras normativas atuais; memórias são
  conhecimento recuperável de baixa autoridade e nunca substituem instruções.

## Memória pública do projeto: retrieval, não preload

`.codex/memories/<assunto>/<nome-descritivo>.md` é o local canônico para
memória pública, durável e versionada. O índice canônico é
`.codex/memories/projeto/indice.md`; `MEMORY.md` é somente um índice curto de
compatibilidade. Documentação operacional atual continua sendo a fonte de
verdade para comportamento corrente.

Ao haver divergência, aplique esta ordem de autoridade:

1. código e configuração executável atual;
2. testes e contratos executáveis;
3. documentação operacional atual;
4. decisões arquiteturais vigentes;
5. memória versionada dos agentes.

Corrija memória obsoleta em vez de mudar o sistema para confirmá-la. Uma
decisão histórica só permanece quando é explicitamente histórica e aponta para
a fonte que a substituiu. O contrato completo está em
`docs/MEMORIA_VERSIONADA_AGENTES.md`.

Para cada tarefa, antes de carregar documentação ou memória de projeto:

1. determine se ela realmente depende de histórico do repositório;
2. se não depender, registre `memory-route <topico> --outcome skipped` somente
   quando a telemetria for apropriada e siga sem recuperar memória;
3. se depender, consulte primeiro o índice e use `rg`, nomes de arquivo,
   headings, `find` e metadados para localizar somente o tema necessário;
4. leia apenas os arquivos/seções necessários, preferindo a documentação
   canônica atual a notas duplicadas ou históricas;
5. para recuperação grande, aplique a skill `rtx-context-optimizer`: nenhum
   perfil generativo está promovido; reduza deterministicamente e use o modelo
   principal, sem chamar `summarize-memory` operacionalmente;
6. não carregue RCAs, arquitetura, histórico ou memória de outros subsistemas
   em tarefas simples e não leia `.agent-history/`, `.claude/`, conteúdo de
   runtime não público de `.codex/` ou `.local-secrets/` como fonte automática.

O fluxo vigente é tarefa -> índice/busca -> evidência temática mínima -> modelo
principal. `local-ai memory-audit` mede contexto observável, não uso efetivo pelo
Codex. `memory_context.py retrieve` seleciona arquivos sem inferência. A skill
canônica define caminhos, limites e fallback. Não crie cache ou outra cópia de
memória; telemetria registra somente metadados.

Assim que fontes públicas confirmarem uma falha recorrente, atualize o tema
existente e o procedimento em que o erro pode se repetir. Registre o sinal
observável, como distinguir causas possíveis e a próxima ação segura. Inclua
um teste de regressão quando a distinção puder ser verificada por código.
Mantenha diagnósticos incertos e o estado da implantação fora das orientações
permanentes.

Ao concluir trabalho com descoberta durável, avalie se a memória temática ficou
obsoleta ou incompleta. Confirme a decisão em fontes públicas atuais e atualize
somente o necessário. Para notas com evidência verificável, use o reconciliador
`scripts/memory-candidate.mjs`, conforme `docs/MEMORIA_VERSIONADA_AGENTES.md`.
Não promova pedido, hipótese ou transcrição a fato. Ausência de mudança também
é resultado válido. O hook `UserPromptSubmit` em `scripts/memory-review.mjs`,
quando aprovado e ativo no cliente, fornece o checkpoint em contexto interno.
Conclua a revisão silenciosamente antes da resposta final; não anuncie a revisão
nem publique token, progresso ou confirmação no chat. O hook `Stop` verifica o
recibo sem criar prompt de continuação; falhas reais permanecem explícitas.
Registre `updated`,
`already_current` ou `no_durable_discovery`; `unverified` é pendência explícita.
Nunca invente uma nota para passar no gate nem declare o hook ativo só porque
seu arquivo existe. Consulte o contrato para ativação e limites.

## Manutenção de memória e privacidade

- Nomeie cada arquivo temático de modo descritivo em kebab-case; nunca use
  `memoria.md` genérico. Todo novo tema deve constar nos dois índices.
- Escreva memórias em inglês primeiro e em português depois, como os demais
  arquivos de agentes; enquanto um arquivo de memória ainda constar em
  `legacyMonolingualAgentFiles`, traduzi-lo inteiro faz parte de qualquer
  mudança nele.
- Registre somente decisões reutilizáveis, invariantes, riscos recorrentes,
  recovery e razões para comportamento não óbvio; mantenha notas concisas e
  verificadas contra código, testes ou documentação atual.
- Use somente papéis lógicos, como `resident_primary`, `mobile_primary`,
  `vehicle_primary`, `garage_gate`, `exterior_light` e `security_panel`.
  Nunca registre nomes, identificadores privados, rotinas, logs, transcripts,
  localizações, credenciais ou autorizações temporárias.
- Prompts e conversas do bridge ficam em `.agent-history/turns.jsonl`: são
  dados privados, não devem ser versionados nem usados como documentação
  automática. Se um conhecimento só existir ali, responda
  `knowledge_not_versioned` e exija uma decisão pública sanitizada.
- Ao revisar ou continuar uma conversa Home Assistant explicitamente pedida,
  localize-a com `node scripts/agent-history.mjs list`, carregue-a com
  `node scripts/agent-history.mjs show <conversation_id> [claude|codex]` e não
  reproduza segredos.
- Após alterar instruções, índices ou memórias, execute
  `make validate-public`.
