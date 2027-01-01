# General Codex policies / Políticas gerais do Codex

<!-- lang: en -->

After each change, check its impact on Raspberry MCP. For any affected
capability, verify the deployed state by reading it back through MCP. Test
the same capability with Eva and correlate her response with independent
server receipts. For Node-RED, check session cleanup, the loaded nodes,
recent errors and applicable stall alerts. Distinguish presence from execution
and delivery. Report any missing evidence. Use read-only or dry-run checks
and follow `.agents/skills/desktop-browser-maintenance/SKILL.md` for Eva
and authorized browser work.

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

This policy applies to Codex (including ChatGPT-launched tasks) and Claude
Code. Before starting any task, authoring, independent review or operational
verification thread, choose its model and reasoning effort deliberately from
the current provider catalog, considering evidence scope, complexity, ambiguity
and effects. Use the controls actually supported by the client. In Claude
Code, map the capability tiers below to the available models and supported
effort settings; do not send Codex category names as Claude model IDs.
An explicit user choice takes precedence when compatible with a protected
contract. Never treat the UI's last model, parent's model or a server default
as a routing decision. Astra (or the provider's highest-cost tier) is reserved
for exceptional tasks with a concrete reason.

Either Codex or Claude Code may validate changes, run the required tests and
perform an independent review in a separate read-only thread. Choose based on
access, evidence, cost and risk. Record the commands, results and limitations.
Keep all required checks, approvals and reviewers. Where author and reviewer
must match, select the same model and effort before authoring. A second
provider can supplement that review but cannot replace it.

Resolve both values before the initial inference where supported; record the
role, selected model, effort and concise rationale in the task handoff. Check
the effective values when the client exposes them. If explicit selection or
readback is unavailable, report the limitation and distinguish requested from
effective values; stop when a protected contract requires proof. Do not
invent configuration fields, change a pinned profile on resume/retry, or
bypass independent reviewer, approval or admission controls.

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

### Astra

Use only when an exceptionally difficult task warrants this provider tier
and the lower tiers are demonstrably insufficient or clearly inadequate.
Choose the least supported reasoning effort adequate for the specific task.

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

Carry out routine reversible work within the request, including reads, local
fixes, isolated tests, review and plan preparation. Check blockers early and
continue independent work. Group outstanding owner decisions. Do not ask in
chat for a second copy of a valid decision made through the required channel.
Preserve all required confirmations, their scope and expiry. Finish preparation
before asking anyone to attend a physical test.

On resumption read the latest private handoff, then verify Git, receipts,
pending operations and the current request. Reconcile uncertain effects by ID
before any retry. Record decisions, scope and expiry, changed files, tests,
publication, deployment, blockers and the next safe step at milestones. Group
backlog evidence by milestone, compare with the existing item, skip unchanged
text and follow the official preview, owner approval and readback contract.

## Independent review

Whenever independent review is required, delegate it to an agent in a
different thread from the author. Keep the review read-only and provide
the exact changes, scope and evidence. Resolve objections and return changed
artifacts for review. Use authorized automation first. Involve a person only
for a required decision, trust setup or confirmation that cannot be delegated.
Do not routinely ask the owner to act as reviewer.

For ordinary independent reviews outside deployment and protected admission,
resolve the reviewer profile separately using the routing policy above. When a
protected contract requires model and effort parity (including live deployments),
deliberately select a suitable common profile before starting
the authoring thread, verify the protected sessions and retain exact parity.
Do not silently inherit an arbitrary author profile or weaken the contract.

Separate threads provide independent analysis. For a protected admission,
verify a distinct authenticated reviewer identity and its grant before
opening a timed plan. If unavailable, keep the work staged, report the
missing prerequisite and continue other safe work. A thread ID, chat reply
or shared author account cannot issue that admission.

## Conclusion

Follow `docs/TESTING_STRATEGY.en.md` (`docs/ESTRATEGIA_DE_TESTES.md`).

## Clear diagnostics

In MCP installer diagnostics, identify the family, the target, the revision and
the stage consulted. Check the catalog and the effective admission before
classifying a service as disabled. A refusal or an expired bootstrap validity
describes only that route. See the
[diagnostic procedure](../../docs/raspberry-mcp/installation.md#diagnóstico-do-instalador-em-uma-instalação-ativa).

MCP replies and notifications cite the concrete cause (e.g. AI credits used up
and the reset), with static codes and no private data.

## Owner decision on review objections

Limit each delivery to three review rounds across clients, machines
and subsystems, including changes to the controller. Ask reviewers to
report every necessary correction in each round. Fix and test what is
feasible after each round, including the third. An earlier favorable
review follows the normal process. Preserve the original drafts and
reviews when correcting a delivery or reducing scope.

After three unfavorable reviews, submit the exact final version for
one owner decision in Home Assistant. Explain the changes since the
last review, checks and remaining objections. Never start a fourth
review, reset the count or mistake a technical failure for an objection.
An authenticated acceptance covers deployment and, after installation
and verification, commit and normal push of the same package to main.
A change invalidates the decision. For Git alone, record the owner's
explicit decision on the version and destination. Preserve tests,
privacy, authorship, publication checks and host protection. If the
installed channel blocks submission, report the blocker and keep the
package ready.

## Branches

In interactive tasks, publish directly on `main`, without pull requests. When
another session may share the checkout, develop on your own local branch or
worktree and bring only the finished commits to a clean `main`.

Publish with `python3 scripts/git-publication-evidence.py publish`, then
`observe` without pushing again; a red CI on `main` is fixed before publishing.

When the owner approves a change in Home Assistant and it is applied and
checked, that approval already authorizes publishing the matching code on `main`,
with its tests and documentation, controls included. Do not ask again in the
chat. Confirm the decision and the installed hash through the channel's receipt
or `status`. A refusal, an expired request or `rolled_back` authorizes nothing,
and neither does the approval cover secrets, other people's work, force-push or a
push that triggers another deployment.

On the residential host, delegate that publication to the isolated worker.
Check the clean main checkout, remote base and every outgoing commit. For
an authorized publication, use `nr-publish enqueue publish <full-sha>` once.
Use `nr-publish enqueue check <full-sha>` for a transport check without push.
Follow `nr-publish status <full-sha>` from the same conversation. The worker
requires an active desktop session and runs the canonical publisher with hooks.
Reconcile any claimed or uncertain request with the remote and receipts
before proceeding. Verify remote main and CI independently. Never delegate
personal approval or infer deployment from Git publication.

During iteration use `node scripts/affected-tests.mjs --quick` where supported.
Before committing, run `node scripts/affected-tests.mjs --run` on the final
diff and resolve broad inputs with the relevant area targets. The selector
is heuristic. Include indirect contracts. Group coherent changes and count
the clean pre-push validation for that commit once. Keep required earlier
checks and independent CI. See `docs/TESTING_STRATEGY.en.md`.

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
- Author and commit every agent commit meant for publication with the owner's personal email, set in
  the `user.email` of each checkout. Never use an agent placeholder, a work
  address, a GitHub noreply address or a validation identity. If a checkout does
  not have the address, ask the owner. GitHub Actions bots and disposable
  commits that are never pushed are outside this rule. Before committing, check
  `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT`; before pushing,
  check `git log origin/main..HEAD --format='%h %ae %ce'`. If the address is
  missing or different, stop and fix it before publishing. Keep the literal
  address out of versioned files, because the privacy check refuses it.
- Keep the versioned hooks enabled with `make install-git-hooks`. Never bypass
  the `commit-msg` hook with `--no-verify` for a commit created by Codex.

Do not imitate legacy commit subjects that predate this policy. Automated
commits made by repository scripts must follow the same format.

## Automatic updates of vendored integrations

When HACS or another updater changes an integration whose code is versioned in
the repository, treat the mutation as an upstream update not yet reconciled; do
not silently revert it or publish it without an audit.

Before a deploy, commit or push:

- resolve the exact tag, commit and, when it exists, tag object;
- compare the versioned directory byte by byte with upstream and enumerate each
  local delta;
- preserve and validate the upstream license, notices and provenance documents;
- reapply local deltas minimally, with a specific regression test;
- do not assume that every new entity class exposes coordinator attributes;
  subscribe by explicit capability and keep independently polled entities out
  of the coordinated set;
- validate the Home Assistant configuration, run the affected tests and observe
  at least one native polling cycle without the error repeating;
- confirm that entity registries and the Recorder were preserved before ending
  the task.

Restart only the service needed to load the integration. An automatic update
does not authorize restarting the host or removing entities, history or
persistent state.

## Language of documentation, rules and memory

The project is bilingual (English and Portuguese) so that anyone can use it in
the language they prefer, and agents work in English. Replies to the
household keep the language each person uses.

- Agent files — instruction modules in `.codex/instructions/`, skills in
  `.agents/skills/*/SKILL.md`, memories in `.codex/memories/` and `MEMORY.md` —
  carry the English version first, after `<!-- lang: en -->`, and the same
  content in Portuguese after `<!-- lang: pt-BR -->`. Read and reason from the
  English section; change both sections in the same edit.
- Documents in `docs/` use a full pair `X.md` (Portuguese) + `X.en.md`
  (English) registered in `docs/i18n-manifest.json`, each linking to the other.
  Root documents use `README.md` (English) + `README.pt-BR.md`.
- Never add content in only one language. `node scripts/docs-check.mjs` and
  `node scripts/public-memory-check.mjs` (both in `make validate-public` and in
  `pre-push`) refuse a new Portuguese-only document, an English half written in
  Portuguese, halves of very different size and agent files without both
  sections.
- The documents and memories that predate this rule are listed in
  `legacyPortugueseOnlyDocuments` (`scripts/docs-check.mjs`) and
  `legacyMonolingualAgentFiles` (`scripts/public-memory-check.mjs`). These lists
  only shrink: when you touch a listed file, translate it whole, register it as
  bilingual and remove it from the list. Never add an entry to them.
- Code identifiers, logs and commit messages are in English. Text shown to
  residents (dashboards, notifications) follows the language contract of each
  surface: notifications carry pt-BR and `translations.en`.

<!-- lang: pt-BR -->

Após cada mudança, confira o impacto no MCP Raspberry. Para cada capacidade
afetada, consulte pelo MCP o estado implantado. Teste a mesma capacidade com
a Eva e correlacione a resposta com recibos independentes do servidor. No
Node-RED, confira o encerramento das sessões, os nós carregados, os erros
recentes e os alertas de travamento aplicáveis. Diferencie presença, execução
e entrega. Informe qualquer evidência que faltar. Use consultas ou simulações
sem efeitos e siga `.agents/skills/desktop-browser-maintenance/SKILL.md`
para a Eva e o trabalho autorizado no navegador.

## Processamento de prompts e roteamento de modelo

Execute os pedidos diretamente, sem confirmação inicial nem reescrita automática.

## Melhoria de prompts

Para pedidos explícitos de melhoria, reescrita, estruturação ou versão pronta para copiar de prompts, use
`.agents/skills/prompt-improver/SKILL.md`. Preserve a intenção, o escopo, as
restrições, o contexto técnico e a opcionalidade do pedido.

## Política de títulos de conversa

Só quando pedido, sugira um título específico (não genérico) de 3–8 palavras no
idioma do usuário; nunca renomeie a conversa.

## Política de roteamento de modelos

Modelo mais novo por categoria: `docs/CODEX_MODELOS.md`.

Use a opção mais barata com alta probabilidade de concluir a tarefa corretamente, considerando ferramentas determinísticas, scripts locais e IA local/Ollama antes de escalar o modelo.

Esta política vale para o Codex (inclusive tarefas abertas pelo ChatGPT) e o
Claude Code. Antes de iniciar cada thread de tarefa, autoria, revisão
independente ou verificação operacional, escolha deliberadamente o modelo e
o esforço de raciocínio no catálogo atual do provedor, considerando escopo
das evidências, complexidade, ambiguidade e efeitos. Use os controles de fato
suportados pelo cliente. No Claude Code, associe as categorias de capacidade
abaixo aos modelos e esforços disponíveis; não envie nomes de categorias do
Codex como IDs de modelo do Claude. Uma escolha explícita do usuário prevalece
quando compatível com o contrato protegido. Nunca trate o último modelo da
interface, o modelo da thread pai ou o padrão do servidor como decisão de
roteamento. Reserve Astra (ou a categoria de maior custo do provedor) para
casos excepcionais com motivo concreto.

Tanto o Codex quanto o Claude Code podem validar mudanças, executar os testes
obrigatórios e fazer revisão independente em outra thread somente de leitura.
Escolha conforme acesso, evidências, custo e risco. Registre comandos,
resultados e limitações. Preserve verificações, aprovações e revisores
obrigatórios. Quando houver paridade, escolha o mesmo modelo e esforço para
autoria e revisão antes de iniciar a autoria. Outro provedor pode complementar
essa revisão sem substituí-la.

Resolva os dois valores antes da primeira inferência quando houver suporte;
registre o papel, modelo, esforço e motivo conciso no encaminhamento da tarefa.
Confira os valores efetivos quando o cliente os expuser. Se não houver seleção
explícita ou leitura de retorno, informe a limitação e diferencie valores
solicitados de efetivos; pare quando o contrato protegido exigir prova. Não
invente campos, não mude perfil fixado ao retomar ou repetir e não contorne
controles de revisão independente, aprovação ou admissão.

### Luna

Use para mudanças claras, pequenas ou localizadas, transformações mecânicas ou
fáceis de validar, extração, documentação simples, boilerplate e testes.
Prefira `low`; `medium` para trabalho comum delimitado; `high` só com
justificativa concreta.

### Terra

Use para engenharia substancial ou em vários arquivos, depuração,
implementação com testes, refatoração, trabalho de repositório/Git/CI,
infraestrutura, integrações, arquitetura moderada e análise de PR. Prefira
`medium`; `high` para depuração em várias etapas ou arquitetura; `xhigh` só se
for incomumente difícil.

### Sol

Use para trabalho materialmente difícil ou ambíguo, depuração complexa não
resolvida, análise ampla, migrações de alto risco, raciocínio sensível à
segurança, arquitetura complexa, RCA de vários sistemas ou limitações
demonstradas do Terra. Esforço: `medium` se claro, `high` complexo, `xhigh`
muito difícil, `max` excepcional.

### Astra

Use somente quando uma tarefa excepcionalmente difícil justificar essa
categoria e as inferiores forem comprovadamente insuficientes ou claramente
inadequadas. Escolha o menor esforço suportado e adequado à tarefa específica.

Não escolha um modelo mais forte só porque a tarefa envolve código, um prompt
longo, um repositório grande ou muitos arquivos.

Não crie, repare, instale, reinicie nem reconfigure a infraestrutura do Ollama como parte do roteamento de modelo.

Única exceção: o `recover-endpoint.mjs` fixado do `local-ai-rtx`, quando a
configuração privada da máquina o habilitar, pode enviar Wake-on-LAN e fazer no
máximo duas tentativas idempotentes de iniciar o serviço WSL/Ollama existente e
reconciliar o portproxy `11435` configurado, mantendo a verificação estrita de
host SSH e o escopo do firewall. Nunca instale, abra listener curinga, reinicie
nem o execute para sondagem passiva de saúde; depois de duas falhas use o
fallback da OpenAI, nunca repetições manuais.

## Política de confirmação e continuação

Sem gate de confirmação inicial; `continue` é entrada comum, a menos que uma ação arriscada exija confirmação por si só.

Conduza o trabalho rotineiro e reversível do pedido, incluindo leituras,
correções locais, testes isolados, revisão e preparo do plano. Confira cedo os
bloqueios e avance nas frentes independentes. Agrupe decisões pendentes do
proprietário. Evite repetir no chat uma decisão válida tomada pelo canal
exigido. Preserve as confirmações obrigatórias, escopo e validade. Conclua o
preparo antes de chamar alguém para um teste presencial.

Ao retomar, leia a última passagem privada e confira Git, recibos, operações
pendentes e pedido atual. Reconcilie efeitos incertos pelo ID antes de nova
tentativa. Registre decisões, escopo e validade, arquivos, testes, publicação,
implantação, bloqueios e próximo passo seguro nos marcos. Agrupe as evidências
do backlog por marco, compare com o item existente, dispense texto idêntico
e siga o contrato oficial de prévia, aprovação do proprietário e releitura.

## Revisão independente

Sempre que for necessária revisão independente, delegue-a a um agente em
outra thread, separada da autoria. Mantenha a revisão em modo de leitura e
forneça as alterações exatas, o escopo e as evidências. Resolva objeções e
devolva os artefatos alterados para revisão. Priorize a automação autorizada.
Envolva uma pessoa apenas para decisão, configuração de confiança ou
confirmação obrigatória que não possa ser delegada. Evite recorrer ao
proprietário como revisor de rotina.

Nas revisões independentes comuns fora de implantação e admissão protegida,
resolva o perfil do revisor separadamente pela política acima. Quando um contrato
protegido exigir paridade de modelo e esforço (inclusive em implantações na casa),
escolha deliberadamente um perfil comum adequado antes de iniciar
a thread de autoria, confira as sessões protegidas e mantenha paridade exata.
Não herde silenciosamente um perfil arbitrário nem enfraqueça o contrato.

Threads separadas permitem análise independente. Para admissão protegida,
verifique a identidade autenticada e distinta do revisor e sua autorização
antes de abrir um plano com prazo. Se indisponíveis, mantenha a proposta
preparada, informe o requisito ausente e prossiga com o trabalho seguro.
O identificador da thread, uma mensagem ou a conta compartilhada com a
autoria não permitem emitir essa admissão.

## Conclusão

Siga docs/ESTRATEGIA_DE_TESTES.md.

## Diagnósticos claros

Em diagnósticos do instalador MCP, identifique a família, o alvo, a revisão e a etapa consultada. Verifique o catálogo e a admissão efetiva antes de classificar um serviço como desabilitado. Uma recusa ou validade expirada do bootstrap descreve somente aquela rota. Consulte o [procedimento de diagnóstico](../../docs/raspberry-mcp/installation.md#diagnóstico-do-instalador-em-uma-instalação-ativa).

Respostas MCP e notificações citam a causa concreta (ex.: créditos de IA esgotados e reset), com códigos estáticos, sem dados privados.

## Decisão do proprietário sobre objeções

Limite cada entrega a três rodadas de revisão em qualquer cliente,
máquina e subsistema, inclusive nas mudanças do controlador. Peça aos
revisores que indiquem todas as correções necessárias em cada rodada.
Faça e teste os ajustes possíveis após cada rodada, inclusive a terceira.
Parecer favorável anterior segue o processo normal. Preserve minutas e
pareceres originais ao corrigir ou reduzir o escopo.

Depois de três negativas, envie a versão final exata para uma decisão
do proprietário no Home Assistant. Explique as mudanças desde o último
parecer, os testes e as objeções restantes. Nunca abra uma quarta
revisão, reinicie a contagem ou conte falha técnica como objeção.
O aceite autenticado cobre a implantação e, após aplicação e conferência,
commit e push normal do mesmo pacote na main. Qualquer alteração invalida
o aceite. Para publicação apenas no Git, registre a decisão explícita do
proprietário sobre a versão e o destino. Preserve testes, privacidade,
autoria, controles de publicação e proteção do host. Se o canal instalado
impedir o envio, informe o bloqueio e mantenha o pacote pronto.

## Branch

Em tarefas interativas, publique direto na `main`, sem pull requests. Quando
outra sessão puder usar o mesmo checkout, desenvolva em ramo local ou worktree
próprio e leve só os commits prontos a uma `main` limpa.

Publique via `python3 scripts/git-publication-evidence.py publish`, depois
`observe` sem reenviar; CI vermelho em `main` se corrige antes de publicar.

Quando o proprietário aprova uma mudança no Home Assistant e ela é aplicada e
conferida, isso já autoriza publicar o código correspondente na `main`, com
testes e documentação, inclusive de controles. Não pergunte de novo no chat.
Confirme a decisão e o hash instalado pelo recibo ou `status` do canal. Recusa,
prazo vencido ou `rolled_back` não autorizam nada. A aprovação também não cobre
segredos, trabalho alheio, force-push nem push que dispare outra implantação.

No host residencial, delegue a publicação ao executor isolado. Confira a
main limpa, a base remota e cada commit de saída. Para uma publicação
autorizada, use `nr-publish enqueue publish <sha-completo>` uma vez.
Use `nr-publish enqueue check <sha-completo>` para testar sem push.
Acompanhe com `nr-publish status <sha-completo>` na mesma conversa.
O executor requer sessão aberta no computador e usa o publicador oficial
com hooks. Em caso de reserva ou resultado incerto, confira o remoto e os
recibos antes de prosseguir. Verifique main remota e CI separadamente.
Preserve a aprovação pessoal e confirme a implantação separadamente do Git.

Durante o desenvolvimento use `node scripts/affected-tests.mjs --quick` onde
houver cobertura. Antes do commit, rode `node scripts/affected-tests.mjs --run`
no diff final e cubra entradas amplas pelos alvos das áreas. A seleção é
heurística. Inclua contratos indiretos. Agrupe mudanças coerentes e conte uma
vez a validação limpa do pre-push para aquele commit. Preserve verificações
anteriores obrigatórias e CI independente. Veja `docs/ESTRATEGIA_DE_TESTES.md`.

## Política de mensagens de commit

Use Conventional Commits em inglês em todo commit criado pelo Codex, no estilo de
`fix: make Codex card loading deterministic`:

```text
<type>[(optional-scope)][!]: <imperative description>
```

- Use um de `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`, `build`,
  `perf` ou `revert`.
- Comece a descrição com palavra minúscula, no imperativo, mantenha o assunto
  completo com no máximo 72 caracteres e não o termine com pontuação.
- Acrescente um escopo minúsculo só quando ele deixar o subsistema afetado
  materialmente mais claro. Use `!` e um rodapé `BREAKING CHANGE:` para
  mudanças incompatíveis.
- Mantenha o assunto focado em uma mudança. Coloque motivação, notas de migração
  e detalhes de verificação no corpo quando forem úteis.
- Antes do commit, execute `node scripts/commit-message-check.mjs --subject
  '<subject>'`. Depois do commit, `make validate-commit-message` valida o
  `HEAD` e `make validate-public` inclui a mesma verificação.
- Faça todo commit de agente destinado à publicação com o e-mail pessoal do proprietário como autor e
  committer, definido no `user.email` de cada checkout. Nunca use endereço
  fictício de agente, e-mail de trabalho, endereço noreply do GitHub ou
  identidade de validação. Se o checkout não tiver o endereço, pergunte ao
  proprietário. Bots do GitHub Actions e commits descartáveis, nunca enviados,
  ficam fora desta regra. Antes do
  commit, confira `git var GIT_AUTHOR_IDENT` e `git var GIT_COMMITTER_IDENT`;
  antes do push, confira `git log origin/main..HEAD --format='%h %ae %ce'`. Se
  o endereço faltar ou for outro, pare e corrija antes de publicar. Não escreva
  o endereço em arquivos versionados: a checagem de privacidade o recusa.
- Mantenha os hooks versionados ativos com `make install-git-hooks`. Nunca
  contorne o hook `commit-msg` com `--no-verify` num commit criado pelo Codex.

Não imite assuntos de commit legados anteriores a esta política. Commits
automáticos feitos por scripts do repositório seguem o mesmo formato.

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

## Idioma da documentação, das regras e da memória

O projeto é bilíngue (inglês e português) para que qualquer pessoa o use no
idioma que preferir, e os agentes trabalham em inglês. As respostas aos
moradores mantêm o idioma que cada pessoa usa.

- Arquivos de agentes — módulos de instrução em `.codex/instructions/`, skills
  em `.agents/skills/*/SKILL.md`, memórias em `.codex/memories/` e `MEMORY.md` —
  trazem a versão em inglês primeiro, depois de `<!-- lang: en -->`, e o mesmo
  conteúdo em português depois de `<!-- lang: pt-BR -->`. Leia e raciocine pela
  seção em inglês; altere as duas seções na mesma edição.
- Documentos em `docs/` usam par completo `X.md` (português) + `X.en.md`
  (inglês) registrado em `docs/i18n-manifest.json`, cada um com link para o
  outro. Documentos da raiz usam `README.md` (inglês) + `README.pt-BR.md`.
- Nunca acrescente conteúdo em um só idioma. `node scripts/docs-check.mjs` e
  `node scripts/public-memory-check.mjs` (ambos em `make validate-public` e no
  `pre-push`) recusam documento novo só em português, metade em inglês escrita
  em português, metades de tamanho muito diferente e arquivos de agentes sem as
  duas seções.
- Documentos e memórias anteriores a esta regra estão listados em
  `legacyPortugueseOnlyDocuments` (`scripts/docs-check.mjs`) e
  `legacyMonolingualAgentFiles` (`scripts/public-memory-check.mjs`). Essas listas
  só diminuem: ao tocar um arquivo listado, traduza-o inteiro, registre-o como
  bilíngue e remova-o da lista. Nunca acrescente entradas.
- Identificadores de código, logs e mensagens de commit ficam em inglês. Texto
  exibido aos moradores (dashboards, notificações) segue o contrato de idioma de
  cada superfície: notificações levam pt-BR e `translations.en`.
