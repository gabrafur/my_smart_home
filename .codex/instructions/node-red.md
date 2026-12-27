# Node-RED contracts / Contratos do Node-RED

<!-- lang: en -->

## Before preparing an administrative change

Before extensive work check author compatibility and both real reviewer
read probes. Use `scripts/flow_precheck.py` for offline diagnostics as in
`docs/TESTING_STRATEGY.en.md`. Confirm the installed policy separately. A
developer checkout cannot prove deployment. Validate the exact active graph,
candidate and recovery, accounting for pre-existing differences.

Read the current policy and runtime through MCP. Compare revision, graph
hash and canonical sources. Check the actual edit and diff bounds, plan
lifetime and availability of an independent reviewer before opening a
short-lived plan. Keep candidate files off live mounts. Split large changes
only at safe boundaries and read the new baseline after each deployment.
When moving a producer from a worker to a flow, test both with the original
worker output. Preserve one producer and one durable claim per operation.

For ordinary Node-RED changes and upgrades, delegate independent reviews
of the candidate and of the administrative controls to separate reviewer
agents, each in its own thread separate from the author, following the
independent review rule in `codex-general.md`. Keep both read-only during
assessment. Resolve findings and request
a fresh review of changed evidence. Before preparing a plan, verify that the
protected reviewer accepts the current policy, revision and evidence profile.
Use the independent delegated executor for ordinary admission when available.
An agent's message cannot serve as a sealed admission. Preserve mandatory
interface confirmations and specific authorization for new sensitive effects.

For protected technical admission, verify the personal project identity on the
Raspberry. Keep validation and both independent reviews in the originating
client. Require protected enrollment for the author and both reviewer roles.
If a role is unavailable, keep the evidence private and resume on the same
provider after enrollment. Each independent reviewer must use the
same resolved model and reasoning effort as the development thread. Choose the
proportional common profile deliberately before starting the authoring thread
under `codex-general.md`. Verify both from the protected session before review.
Never substitute a different profile or infer one from the prompt. For an
ordinary review outside live deployment and protected admission, resolve its
own profile.
Under the enrolled risk policy, low
risk is automatic after technical review. Medium and high risk additionally
require one owner decision in Home Assistant or a signed decision on the
authenticated terminal for the same plan.
Decline, timeout or incomplete evidence blocks execution. Neither the author
nor a reviewer may answer for the owner.

Use `workstation_primary` as the trusted review host. Administrative maintenance on
that PC is allowed. Run authoring and reviewing sessions without access to
the signing keys or authority to modify the broker, grants or each other.
The owner's personal Home Assistant account may send and answer requests.
Keep its dedicated transport token outside agent access. Require an authenticated
mobile action with the owner ID and fresh challenge, or a personally signed
terminal decision. Sending a request never proves consent.
Pin the two role keys, read-only mounts and grant
expiry outside the author account. Require direct final turns, exact evidence,
a single-use challenge and a fresh revocation check at admission. Preserve the
claim on interruption. Reconcile the same ID before any new attempt.
For self-upgrades retain the host receipt across the stop, verify the context
store, modules, image and admin bindings after startup and resume only the
matching pending operation. A changed held package blocks continuation.

For a blocked validation, inspect the reason and status of that operation.
Check the sealed proof for the exact plan, policy and risk. A client can mask
a refusal as `INVALID_ARGUMENT`. Reconcile a timeout before resubmission.
Never create a replacement ID to evade a gate or issue your own approval.
See `docs/raspberry-mcp/reference/nodered-administration.en.md`.

## Published is not deployed

A commit on GitHub, green in CI, changes nothing at home. Close a flow change
only after comparing the active nodes with the published ones, with
`node scripts/flow-delivery-gap.mjs`, and checking the final message or effect.
Report one of these states: developed, tested, published, reviewed, approved,
deployed, validated in operation, waiting for a real event, or blocked. Never
report a later state without proof of the earlier ones. A text correction must
not wait for unrelated deployments: send it in its own batch.

Notices show accumulated time in days, hours and minutes, without zero units.
Test the text that reaches Home Assistant and the phone, in both languages,
because a later node may rewrite it.

## Mandatory organization of Node-RED canvases

Before a Node-RED deploy, commit or push, organize groups and reading
direction; do not overlap nodes/groups or leave nodes outside a group. Also
change the generating source and regenerate `nodered/flows.json`. Run
`npm --prefix nodered run flows:validate-layout` and render/inspect the changed
tabs with `npm --prefix nodered run flows:render -- <tab...>`.
`validate-node-red` includes this gate in `pre-push`; never skip or remove it.

In new or changed tabs, replace with named `link out`/`link in` pairs any wire
that passes over another node/group, crosses several lanes or is longer than
500 px. Place the `link out` next to the source and the `link in` next to the
destination, keeping the reading direction. Use
`npm --prefix nodered run flows:render-strict -- <tab...>` and allow no
regression relative to `nodered/tools/flow-layout-benchmark.json`. The canvases
approved on 2026-08-29 are the initial benchmark; visual inspection remains
mandatory to catch crossings that are not measured geometrically.

Every versioned Node-RED canvas must keep a left margin of at least 64 px
before the first group, using `contexto_vehicle_primary` as the reference.
Run `npm --prefix nodered run flows:apply-left-margin` after regenerating the
flows; `flows:validate-layout` blocks any regression. When fixing a legacy
canvas, shift the whole set to keep spacing, alignment and reading direction;
do not squeeze the groups against the edge.

Fit groups to their content, with visible padding and gutters.
Keep the main path short and left to right; stack alternatives, errors and
terminals. Break wide canvases into rows without reversing wires. Preserve the
approved geometry in `nodered/tools/flow-layout-overrides.json`; it never
replaces wires, functional properties or generators.

## Mandatory testability of Node-RED flows

Every new or materially changed functional tab must plan how it will be tested
without depending on a real occurrence. The versioned policy lives in
`nodered/tools/manual-test-policy.json` and is validated by
`npm --prefix nodered run flows:validate-manual-tests`.

- When there are states relevant to the decision (`on`/`off`, zones,
  availability, armed/disarmed), include manual controls for the nominal and
  negative states, an explicit reset and ordering instructions on the canvas.
- Prefer cumulative synthetic state with `test_mode`, separate context keys and
  logical roles. A test must never overwrite production entities or persistent
  memory.
- The synthetic test must go through the same normalization, decisions, gates,
  dedupe and lifecycle as production, up to the final side-effect boundary. Do
  not end it early at a gate just to avoid the action.
- At the final boundary, production and `test_mode` must be split: production
  goes on to the devices; the test goes to a dry-run terminal that records
  `simulated: true` and `dispatched: false`, without calling a service, MQTT,
  HTTP, `exec`, notification, disarm, opening or any device.
- Only exception: when the user explicitly asks to test the delivery of a
  notification, the push may be the effect under test; it must carry `TESTE` in
  the title and the message, declare `notification_delivery_under_test` in the
  manifest and keep every other device in dry-run.
- For new or materially changed tabs, use the `manual_full_dry_run` strategy in
  the manifest and declare the terminals in `dry_run_terminal_ids`. Legacy
  manual strategies are not a model for new implementations and must be
  migrated when their tab is modified.
- Each tab must declare a strategy in the manifest: safe manual test, manual
  test with an explicit effect, automated replay or not applicable. The last two
  require a justification; unsafe effects must not get a manual button just to
  satisfy the gate.
- Change the generating source, regenerate `nodered/flows.json`, add an
  automated regression and document the manual sequence. Turn confirmed manual
  results into reusable automated cases, without recording private data from
  the residential test.

## Mandatory observability and notification

Every versioned functional tab must take part in the global failure observer.
Node errors, persistent unavailability status and loss of the connection to
Home Assistant or MQTT must converge on the central channel that notifies
`resident_primary` through the logical binding `mobile_primary`. Unavailability
of Node-RED itself must be detected by a native watchdog in Home Assistant,
independent of the observed runtime.

- After creating, removing or materially changing a tab, run
  `npm --prefix nodered run flows:update-global-observer` and regenerate
  `nodered/flows.json`. The generator must stay idempotent.
- Run `npm --prefix nodered run flows:validate-observability`; the gate must
  fail if any tab lacks `catch`, `status`, tab identification and a named route
  to the central monitor. Never exclude a functional tab to make the gate pass.
- The monitor must deduplicate incidents, confirm transient status before the
  push and prevent recursion if the notification channel itself fails. When
  Home Assistant is unavailable, keep `queue: all`; the alert can only be
  delivered when the service returns, and this limitation must stay documented.
- An isolated red status, a domain condition or a service call error do not
  prove that the shared connection is down. Home Assistant and MQTT incidents
  must require explicit disconnection or unavailability text and have a
  regression that prevents a duplicated error alert plus a false global outage.
- Every new or materially changed tab must keep an automated replay of failure
  and unavailability up to the shared dry-run terminal, without producing
  residential effects.
- Every new or changed alert declares its audience by the
  [alert audience](../../docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md#alert-audience)
  rule: Eva only when she fixes it through MCP, with no owner action and no lost
  house function; the owner in any other case or when in doubt. Declare
  `observer_alert.audience` (`"eva"` or `"owner"`) in the producer; escalation
  to the owner after 24 h is mandatory. A new technical tab joins the monitor's
  list only if none of its code failures requires the owner. Requests to Eva go
  through the private queue, never through a persistent Home Assistant
  notification.
- Every new or changed notification (phone or persistent, Node-RED or native
  HA YAML) follows the [notification standard](../../docs/NOTIFICACOES_PADRAO.md):
  title `Area: subject`, body with the fact, the effect and `O que fazer:`
  (`What to do:` in English), no manual emoji (the hub adds the severity
  marker), a declared `severity` and text in pt-BR **and** en
  (`translations.en`). Each recipient gets the language from the
  `NOTIFICATION_LANGUAGES` map; the current residents read pt-BR. When touching
  a producer listed in `NOTIFICATION_TRANSLATION_PENDING_SOURCES`, translate it
  and remove it from the list.
- The canonical inject `TESTE 5: enviar push real` of the
  `observabilidade_global` tab is optional. Use it only when the user asks for
  end-to-end confirmation or when the notification delivery route itself is
  materially changed. Running it is not a requirement for deploying, committing
  or pushing other Node-RED changes. When run, confirm
  `NODERED_GLOBAL_NOTIFICATION_ACCEPTED ... delivery_test=true` in the log and
  ask the user for visual confirmation on the phone. The title and the message
  must contain `TESTE`; do not use individual production nodes for this smoke
  test.

## Canonical boundary of data and decisions

All agents must apply this boundary before creating files, including when
repairing an existing external program. Do not implement flow-capable logic
outside Node-RED, even in an existing worker, cron job or generator. Use
native nodes first. Any unavoidable function must be visible in the editor.
An existing generator may serialize the nodes to keep `flows.json` in sync.
It must never make runtime decisions. A helper requires a documented
technical limitation and must expose only the minimum operation and evidence.
Examples include stopping Node-RED itself, holding an atomic host lock across
that stop, handling privileged credentials, recording durable receipts,
enforcing a Git hook before a push and the native systemd watchdog.
Keep independent safety interlocks. When migrating, verify the handoff and
deduplication before retiring the old path. Never leave two active producers.

Node-RED is the canonical source of the policies and decisions that belong to
automation, but it does not need to replace natural producers of raw facts.
Home Assistant integrations, MQTT, passive sensors and sanitized workers may
produce observations; the canvas must make source selection, validation,
configuration, decision, gates, dedupe, lifecycle, effects and observability
visible. Consumers receive the finished result.

In every new or materially changed tab:

- keep tunable parameters in their own groups, with name, unit, default value,
  purpose, limits and rejection without overwriting the last valid value;
- use a single definition for each rule and route every consumer to the same
  contract through named links or subflows;
- leave JavaScript only for protocol adaptation, structural validation,
  serialization, normalization or calculation that is safer and more readable
  in code;
- keep each function small, single-purpose, without hidden operational
  parameters and without a direct residential side effect; test it in isolation
  and document its justification;
- keep production and `test_mode` on the same path up to the final gate, with
  separate state, dedupe and context keys.

## Canonical update orchestration

Every recurring or detectable update of the house must appear in the
`atualizacoes_diarias` tab; do not create a parallel cron, watcher, dashboard or
JavaScript that installs updates without going through this canvas. Each
surface uses its own visual subflow, even when it shares a privileged bridge:

- DietPi and host packages;
- Home Assistant Core, isolated from the other containers;
- the other container images;
- versioned npm dependencies of the repository, with their own audit, lock
  update and rollback;
- versioned HACS integrations;
- Kia UVO/Hyundai Bluelink with its own staging, overlay, rollback and
  promotion;
- firmware of physical equipment;
- still unknown sources, which must fail closed.

The `update.*` inventory belongs to Home Assistant as a fact producer; the
classification, authorization, dedupe and choice of effect belong to Node-RED.
Integrations present in `homeassistant/custom_components/` may never receive a
generic `update.install`: the update requires an audit against upstream,
preservation of license/provenance, minimal reapplication of the local deltas,
tests and runtime validation. Physical firmware installs the latest version
automatically, with a freshness gate, dedupe, in-progress lock and dry-run;
without per-version approval. The compatible mode `docker-auto-update.mjs daily`
may exist for operational rollback, but the normal schedule must use the
separate visual stages.

## Expected availability of external dependencies

Model `online`, `offline` and `unknown` separately when a responsibility depends
on another machine or service. A passive probe must never wake, restart,
reconfigure or change the dependency. `unknown` cannot be treated as
confirmation of either `online` or `offline`.

A normal domain state must not pretend to be a node error: do not create
`msg.error`, do not call `node.error()` and do not use the `node_error` route to
represent intentionally switched-off equipment, a blocked gate or another
expected condition. When a real degradation needs central coordination,
publish an explicit domain alert, with `observer_kind`, `incident_key`, reason
and severity, directly at the observer's dispatch input.

Dependency alerts must:

- confirm that the prerequisite is available before declaring the dependent
  responsibility unavailable;
- be deduplicated once per incident, with an explicit reset on recovery or on
  the transition that ends the responsibility;
- persist the production lifecycle across restarts and keep tests only in
  separate memory;
- have a replay for online, offline, unknown, duplicate, recovery, restart and
  delivery dry-run.

In the `recuperacao_rtx` tab, a computer that is `offline` is an expected and
silent state; a computer that is `online` with the RTX endpoint unavailable
raises one actionable alert per incident; `unknown` stays diagnostic without an
alert. Recovery stays manual and explicit because it may interfere with the VPN
and the remote environment.

<!-- lang: pt-BR -->

## Antes de preparar uma mudança administrativa

Antes de trabalho extenso confira a compatibilidade da autoria e a leitura
real dos dois revisores. Use `scripts/flow_precheck.py` no diagnóstico local
conforme `docs/ESTRATEGIA_DE_TESTES.md`. Confirme à parte a política instalada.
Uma cópia de desenvolvimento não prova implantação. Valide o grafo ativo, o
candidato e a recuperação exatos, identificando diferenças preexistentes.

Leia pelo MCP a política e o ambiente em execução. Compare revisão, hash do
grafo e fontes canônicas. Confira os limites de edição e de diferenças, a
validade e a disponibilidade de revisor independente antes de abrir um plano
curto. Mantenha candidatos fora dos volumes ativos. Divida mudanças grandes
apenas em etapas seguras e releia a base após cada implantação. Ao transferir
um produtor do worker para o fluxo, teste os dois com a saída original do
worker. Preserve um produtor e uma reserva durável por operação.

Nas mudanças e atualizações comuns do Node-RED, delegue a agentes revisores
independentes a análise do candidato e a dos controles administrativos.
Cada um deve trabalhar em thread própria, separada da autoria, conforme a
regra de revisão independente de `codex-general.md`. Mantenha ambos em
leitura durante a análise. Corrija os problemas e peça
nova revisão das evidências alteradas. Antes de preparar o plano, confira se
o revisor protegido aceita a política, a revisão e o pacote de provas atuais.
Use o executor delegado independente para admissão comum quando disponível.
Uma mensagem de agente não vale como admissão protegida. Preserve as
confirmações obrigatórias da interface e a autorização específica de novos
efeitos sensíveis.

Na admissão técnica protegida, confira no Raspberry a identidade pessoal do
projeto. Mantenha validação e as duas revisões independentes no cliente de
origem. Exija cadastro protegido da autoria e dos dois papéis de revisão.
Se faltar um papel, preserve as evidências privadas e retome no mesmo
provedor após o cadastro. Cada revisor independente deve usar
o mesmo modelo efetivo e esforço de raciocínio da thread de desenvolvimento.
Escolha deliberadamente o perfil comum proporcional antes de iniciar a autoria,
conforme `codex-general.md`. Confira ambos na sessão protegida antes da revisão.
Nunca substitua o perfil nem o deduza pelo prompt. Para revisão comum fora
de implantação na casa e admissão protegida, resolva seu próprio perfil.
Com a política de risco cadastrada, baixo risco
segue automaticamente após a revisão técnica. Médio e alto risco também
exigem decisão do proprietário no Home Assistant ou pelo terminal autenticado
de reserva para o mesmo plano. Cada plano exige uma decisão do proprietário,
assinada quando feita pelo terminal.
Recusa, prazo vencido ou evidência incompleta impedem a execução. Nem a
autoria nem os revisores podem responder pelo proprietário.

Use o `workstation_primary` como servidor de confiança da revisão. A manutenção
administrativa nesse PC é permitida. As sessões de autoria e revisão não
podem acessar chaves de assinatura nem modificar o intermediário, concessões
ou outras sessões. A conta pessoal do proprietário no Home Assistant pode
enviar e responder aos pedidos. Mantenha o token exclusivo do transporte fora
do alcance dos agentes. Exija ação autenticada no celular com ID do proprietário
e desafio novo ou decisão assinada pessoalmente pelo terminal. O envio de um
pedido nunca comprova consentimento.
Fixe as duas chaves de função, os volumes somente
leitura e a validade da concessão fora da conta autora. Exija turnos finais
diretos, evidências exatas, desafio de uso único e nova consulta de revogação
na admissão. Preserve a reserva na interrupção e reconcilie o mesmo ID antes
de nova tentativa. Na atualização do próprio orquestrador, preserve o recibo
do host durante a parada, confira contexto, módulos, imagem e vínculos da
administração após o início e retome somente a operação pendente correspondente.
Mudança de pacote retido bloqueia a continuação.

Se a validação bloquear, consulte o motivo e o estado da mesma operação.
Confira a prova protegida para o plano, a política e o risco exatos. Um
cliente pode mascarar uma recusa com `INVALID_ARGUMENT`. Reconcilie um tempo
esgotado antes de reenviar. Nunca troque o ID para contornar o controle nem
emita a própria aprovação. Consulte
`docs/raspberry-mcp/reference/nodered-administration.md`.

## Publicado não é implantado

Um commit no GitHub, com CI verde, não muda nada na casa. Só encerre uma
mudança de fluxo depois de comparar os nós ativos com os publicados, com
`node scripts/flow-delivery-gap.mjs`, e conferir a mensagem ou o efeito final.
Informe um destes estados: desenvolvido, testado, publicado, revisado,
aprovado, implantado, validado em funcionamento, aguardando evento real ou
bloqueado. Nunca informe um estado posterior sem prova dos anteriores. Correção
de texto não espera implantações sem relação: envie em lote próprio.

Avisos mostram tempo acumulado em dias, horas e minutos, sem unidades zeradas.
Teste o texto que chega ao Home Assistant e ao celular, nos dois idiomas,
porque um nó posterior pode reescrevê-lo.

## Organização obrigatória dos canvases Node-RED

Antes de deploy, commit ou push de Node-RED, organize grupos e direção de
leitura; não sobreponha nós/grupos nem deixe nós fora do grupo. Altere também a
fonte geradora e regenere `nodered/flows.json`. Execute
`npm --prefix nodered run flows:validate-layout` e renderize/inspecione os tabs
alterados com `npm --prefix nodered run flows:render -- <tab...>`.
`validate-node-red` inclui esse gate no `pre-push`; nunca o ignore ou remova.

Em tabs novos ou alterados, substitua por pares nomeados `link out`/`link in`
qualquer ligação que passe por cima de outro nó/grupo, cruze várias trilhas ou
tenha mais de 500 px. Posicione o `link out` junto da origem e o `link in` junto
do destino, mantendo a direção de leitura. Use
`npm --prefix nodered run flows:render-strict -- <tab...>` e não permita piora
em relação a `nodered/tools/flow-layout-benchmark.json`. Os canvases aprovados
em 2026-08-29 são o benchmark inicial; a inspeção visual continua obrigatória
para detectar cruzamentos que não sejam mensurados geometricamente.

Todo canvas Node-RED versionado deve preservar margem esquerda mínima de 64 px
antes do primeiro grupo, usando `contexto_vehicle_primary` como referência.
Execute `npm --prefix nodered run flows:apply-left-margin` depois de regenerar
os flows; `flows:validate-layout` bloqueia qualquer regressão. Ao adequar um
canvas legado, desloque o conjunto inteiro para manter espaçamentos,
alinhamentos e direção de leitura; não comprima os grupos contra a borda.

Ajuste grupos ao conteúdo, com padding e gutters visíveis.
Mantenha o caminho principal curto e da esquerda para a direita; empilhe
alternativas, erros e terminais. Quebre canvases largos em linhas sem inverter
fios. Preserve a geometria aprovada em
`nodered/tools/flow-layout-overrides.json`; ela nunca substitui ligações,
propriedades funcionais nem geradores.

## Testabilidade obrigatória dos fluxos Node-RED

Todo tab funcional novo ou materialmente alterado deve prever como será testado
sem depender de uma ocorrência real. A política versionada fica em
`nodered/tools/manual-test-policy.json` e é validada por
`npm --prefix nodered run flows:validate-manual-tests`.

- Quando houver estados relevantes para a decisão (`on`/`off`, zonas,
  disponibilidade, armado/desarmado), inclua controles manuais para os estados
  nominais e negativos, um reset explícito e instruções de ordem no canvas.
- Prefira estado sintético cumulativo com `test_mode`, chaves de contexto
  separadas e papéis lógicos. O teste nunca deve sobrescrever entidades ou
  memória persistente de produção.
- O teste sintético deve atravessar a mesma normalização, decisões, gates,
  dedupe e lifecycle da produção até a fronteira final de side effects. Não o
  encerre antecipadamente em um gate apenas para evitar a ação.
- Na fronteira final, separe obrigatoriamente produção e `test_mode`: produção
  segue para os dispositivos; teste segue para um terminal dry-run que registra
  `simulated: true` e `dispatched: false`, sem chamar serviço, MQTT, HTTP,
  `exec`, notificação, desarme, abertura ou qualquer dispositivo.
- Exceção somente quando o usuário pedir explicitamente para testar a entrega
  de uma notificação: o push pode ser o efeito sob teste, deve trazer `TESTE`
  no título e na mensagem, declarar `notification_delivery_under_test` no
  manifesto e manter todos os demais dispositivos em dry-run.
- Para tabs novos ou materialmente alterados, use a estratégia
  `manual_full_dry_run` no manifesto e declare os terminais em
  `dry_run_terminal_ids`. Estratégias manuais legadas não são modelo para novas
  implementações e devem ser migradas quando o respectivo tab for modificado.
- Cada tab precisa declarar uma estratégia no manifesto: teste manual seguro,
  teste manual com efeito explícito, replay automatizado ou não aplicável. As
  duas últimas exigem justificativa; efeitos inseguros não devem ganhar um
  botão manual apenas para satisfazer o gate.
- Altere a fonte geradora, regenere `nodered/flows.json`, acrescente regressão
  automatizada e documente a sequência manual. Converta resultados manuais
  confirmados em casos automatizados reutilizáveis, sem registrar dados
  privados do teste residencial.

## Observabilidade e notificação obrigatórias

Todo tab funcional versionado deve participar do observador global de falhas.
Erros de nós, status persistente de indisponibilidade e perda da conexão com o
Home Assistant ou MQTT precisam convergir no canal central que notifica
`resident_primary` pelo binding lógico `mobile_primary`. A indisponibilidade do
próprio Node-RED deve ser detectada por watchdog nativo no Home Assistant,
independente do runtime observado.

- Depois de criar, remover ou alterar materialmente um tab, execute
  `npm --prefix nodered run flows:update-global-observer` e regenere
  `nodered/flows.json`. O gerador deve permanecer idempotente.
- Execute `npm --prefix nodered run flows:validate-observability`; o gate deve
  falhar se qualquer tab não tiver `catch`, `status`, identificação do tab e
  rota nomeada para o monitor central. Nunca exclua um tab funcional para fazer
  o gate passar.
- O monitor deve deduplicar incidentes, confirmar status transitório antes do
  push e impedir recursão se o próprio canal de notificação falhar. Quando o
  Home Assistant estiver indisponível, preserve `queue: all`; o alerta só pode
  ser entregue quando o serviço voltar e essa limitação deve continuar
  documentada.
- Status vermelho isolado, condição de domínio e erro de chamada de serviço não
  provam queda da conexão compartilhada. Incidentes de Home Assistant e MQTT
  devem exigir texto explícito de desconexão ou indisponibilidade e possuir
  regressão que impeça o alerta duplicado de erro mais queda global falsa.
- Todo tab novo ou materialmente alterado deve manter replay automatizado de
  falha e indisponibilidade até o terminal dry-run compartilhado, sem produzir
  efeitos residenciais.
- Todo alerta novo ou alterado declara seu público pela regra de
  [público do alerta](../../docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md#público-do-alerta):
  somente a Eva quando ela corrige pelo MCP, sem ação do proprietário e sem
  função da casa perdida; proprietário em qualquer outro caso ou na dúvida.
  Declare `observer_alert.audience` (`"eva"` ou `"owner"`) no produtor; a
  escalada ao proprietário após 24 h é obrigatória. Uma aba técnica nova entra
  na lista do monitor só se nenhuma falha de código dela exigir o proprietário.
  Pedidos à Eva vão pela fila privada, nunca por notificação persistente do
  Home Assistant.
- Toda notificação nova ou alterada (celular ou persistente, Node-RED ou YAML
  nativo do HA) segue o [padrão de notificações](../../docs/NOTIFICACOES_PADRAO.md):
  título `Área: assunto`, corpo com o fato, o efeito e `O que fazer:`, sem emoji
  manual (o hub põe o marcador de severidade), `severity` declarada e texto em
  pt-BR **e** en (`translations.en`). Cada destinatário recebe o idioma do mapa
  `NOTIFICATION_LANGUAGES`; os moradores atuais leem pt-BR. Ao tocar um produtor
  de `NOTIFICATION_TRANSLATION_PENDING_SOURCES`, traduza-o e remova-o da lista.
- O inject canônico `TESTE 5: enviar push real` do tab
  `observabilidade_global` é opcional. Use-o somente quando o usuário pedir
  confirmação ponta a ponta ou quando a própria rota de entrega de notificações
  for materialmente alterada. Sua execução não é requisito para deploy, commit
  ou push de outras alterações Node-RED. Quando executado, confirme no log
  `NODERED_GLOBAL_NOTIFICATION_ACCEPTED ... delivery_test=true` e solicite ao
  usuário a confirmação visual no celular. O título e a mensagem devem conter
  `TESTE`; não use nós de produção individuais para esse smoke test.

## Fronteira canônica de dados e decisões

Todos os agentes devem aplicar este limite antes de criar arquivos, inclusive
ao corrigir programa externo existente. É proibido implementar fora do
Node-RED lógica possível no fluxo, mesmo em worker, cron ou gerador existente.
Priorize nós nativos. Toda função inevitável deve ficar visível no editor.
O gerador existente pode serializar os nós para sincronizar `flows.json`,
sem tomar decisões em execução. Um auxiliar exige limitação técnica
documentada e deve expor apenas a operação mínima e sua evidência.
Exemplos incluem parar o próprio Node-RED, manter trava atômica durante essa
parada, usar credenciais privilegiadas, gravar recibos duráveis, aplicar o
hook Git antes do envio e manter o watchdog nativo do systemd.
Preserve as proteções independentes. Na migração, verifique a transferência
e a deduplicação antes de retirar o caminho anterior. Nunca deixe dois
produtores ativos.

O Node-RED é a fonte canônica das políticas e decisões que pertencem à
automação, mas não precisa substituir produtores naturais de fatos brutos.
Integrações do Home Assistant, MQTT, sensores passivos e workers sanitizados
podem produzir observações; o canvas deve tornar visíveis a seleção de fonte,
validação, configuração, decisão, gates, dedupe, lifecycle, efeitos e
observabilidade. Consumidores recebem o resultado pronto.

Em todo tab novo ou materialmente alterado:

- mantenha parâmetros ajustáveis em grupos próprios, com nome, unidade, valor
  padrão, finalidade, limites e rejeição sem sobrescrever o último valor válido;
- use uma única definição para cada regra e encaminhe todos os consumidores ao
  mesmo contrato por links ou subflows nomeados;
- deixe JavaScript somente para adaptação de protocolo, validação estrutural,
  serialização, normalização ou cálculo que fique mais seguro e legível em
  código;
- mantenha cada função pequena, de responsabilidade única, sem parâmetros
  operacionais ocultos e sem side effect residencial direto; teste-a
  isoladamente e documente sua justificativa;
- preserve produção e `test_mode` no mesmo caminho até o gate final, com estado,
  dedupe e chaves de contexto separados.

## Orquestração canônica de updates

Toda atualização recorrente ou detectável da residência deve aparecer no tab
`atualizacoes_diarias`; não crie cron, watcher, dashboard ou JavaScript paralelo
que instale updates sem passar por esse canvas. Cada superfície usa um subfluxo
visual próprio, mesmo quando compartilha uma ponte privilegiada:

- DietPi e pacotes do host;
- Home Assistant Core, isolado dos demais containers;
- demais imagens de containers;
- dependências npm versionadas do repositório, com audit, atualização de lock e
  rollback próprios;
- integrações HACS versionadas;
- Kia UVO/Hyundai Bluelink com staging, overlay, rollback e promoção próprios;
- firmware de equipamentos físicos;
- fontes ainda desconhecidas, que devem falhar fechadas.

O inventário `update.*` pertence ao Home Assistant como produtor de fatos; a
classificação, autorização, dedupe e escolha do efeito pertencem ao Node-RED.
Integrações presentes em `homeassistant/custom_components/` nunca podem receber
`update.install` genérico: a atualização exige auditoria contra o upstream,
preservação de licença/proveniência, reaplicação mínima dos deltas locais,
testes e validação do runtime. Firmware físico instala a última versão automaticamente, com gate de
frescor, dedupe, bloqueio em andamento e dry-run; sem aprovação por versão. O modo compatível `docker-auto-update.mjs daily` pode existir
para rollback operacional, mas a agenda normal deve usar as etapas visuais
separadas.

## Disponibilidade esperada de dependências externas

Modele separadamente `online`, `offline` e `unknown` quando uma responsabilidade
depender de outra máquina ou serviço. Uma sonda passiva nunca deve acordar,
reiniciar, reconfigurar ou alterar a dependência. `unknown` não pode ser tratado
como confirmação de `online` nem de `offline`.

Um estado normal do domínio não deve fingir ser erro de nó: não crie
`msg.error`, não invoque `node.error()` e não use a rota `node_error` para
representar equipamento intencionalmente desligado, gate bloqueado ou outra
condição esperada. Quando uma degradação real precisar de coordenação central,
publique um alerta de domínio explícito, com `observer_kind`, `incident_key`,
razão e severidade, diretamente na entrada de dispatch do observador.

Alertas de dependência devem:

- confirmar que o pré-requisito está disponível antes de declarar indisponível
  a responsabilidade dependente;
- ser deduplicados uma vez por incidente, com reset explícito na recuperação ou
  na transição que encerra a responsabilidade;
- persistir o lifecycle de produção através de restart e manter teste apenas em
  memória separada;
- possuir replay para online, offline, unknown, duplicata, recuperação, restart
  e dry-run da entrega.

No tab `recuperacao_rtx`, computador `offline` é estado esperado e silencioso;
computador `online` com endpoint RTX indisponível gera um alerta acionável por
incidente; `unknown` permanece diagnóstico sem alerta. O recovery continua
manual e explícito porque pode interferir na VPN e no ambiente remoto.
