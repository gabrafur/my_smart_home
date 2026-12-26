# Tarefas e threads Codex pelo MCP do Raspberry

[Português (principal)](task-control.md) · [English](task-control.en.md)

> Referência histórica da etapa ou candidato descrito. O catálogo e a admissão
> vigentes devem ser consultados no [índice operacional](../README.md).

> Este documento acompanha o candidato preservado em `task-control/`, que usa
> `codex_threads_list`. A versão instalada observada em 25/10/2026 usa
> `codex_task_list` e acrescenta a delegação administrativa `eva-admin-`.
> Consulte o [manual atual](../README.md) e a
> [proveniência das fontes ativas](../../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json).
> Não aplicar o manifesto histórico do candidato sobre a política instalada.

O acesso atual à coordenadora usa a referência `coordenacao_meta`. Mesmo com
catálogo antigo, `maintenance_capabilities({"host":"raspberry"})` expõe os
metadados e o resumo sanitizado de trabalho em
`evidence.data.authorized_thread_observations`. Consulte o
[procedimento atual de acesso](task-observation.md#consultar-a-tarefa-coordenadora-pelo-cliente-mcp).
O resumo pode estar desatualizado e não substitui recibos de execução.

Esta extensão fica em `scripts/raspberry-mcp/task-control/`. O catálogo do
cliente só passa a representar esta versão depois de instalar o release.
A presença de descritores não prova execução nem conclusão de uma tarefa.

## Escopo e reconciliação

O broker conserva a validade, boot, identidade do socket, assinatura pessoal,
limites e allowlist da política instalada. Não consulta outros computadores.
A listagem cobre somente as threads da allowlist existente e as identidades
registradas pelo adaptador. A cobertura do host é explicitamente parcial.
Adicionar outras threads exige aprovação específica e outra política; a
listagem não altera o escopo, a validade ou a admissão de envios.

Uma criação com identidade durável confirmada pode estar bloqueada para envio.
`durable_blocked` com `reason=profile_mismatch` significa que o perfil retornado
pelo daemon não corresponde a `workspaceWrite`, sem rede, no projeto fixo.
O adaptador mantém o bloqueio; não modifica o perfil nem recria a thread.
`thread_not_ready` e `profile_unconfirmed` também impedem envio.

A checagem de criação pode usar `thread/resume` para inspecionar o perfil, sem
iniciar um turno. A **listagem** usa exclusivamente `thread/read` e
`thread/turns/list` com `itemsView=notLoaded`, sem resume, criação, nomeação,
envio ou leitura de itens/histórico bruto.

Em `codex_task_send`, use o `task_id` do registro criado pelo adaptador. A
política `blocked_no_resume_profile_proof` descreve a rota de referência de
workspace, identificada pelo UUID nativo compactado sem um registro
correspondente. As referências de workspace continuam sem retomada. O campo
`resume_scope` da tarefa registrada identifica o caminho que exige admissão nova.

Para uma tarefa com vínculo de projeto comprovado, a checagem preliminar lê
identidade durável, projeto e disponibilidade de conta e cota. Depois que a
intenção de envio está registrada, o adaptador verifica a admissão selada e
faz uma única chamada `thread/resume` com o ID exato e `excludeTurns: true`.
A retomada não fornece configuração. Antes de chamar `turn/start`, confere o
perfil efetivo, provedor, conta e cota, projeto, sessão ociosa e, novamente,
admissão. Estado `notLoaded` admite esse caminho quando há metadados nativos
da thread persistida. Falta de metadados ou perda de resposta continua fechando
o envio. O recibo de envio e o de criação vinculam tarefa, thread e turno sem
divulgar a conta.

### Retomada de uma tarefa registrada pela Eva

No projeto Raspberry — Eva, `can_accept_input=false` descreve a prontidão
imediata da thread. A listagem e o status de criação indicam separadamente se
`codex_task_send` pode tentar retomá-la. O catálogo anterior descrevia a
recusa de referências de workspace sem deixar esse escopo claro. O descritor
atual identifica o envio pelo `task_id` do recibo de criação.

| Evidência | Resposta da Eva |
| --- | --- |
| Registro verificado, metadados duráveis, `notLoaded`, `resume_tool=codex_task_send`, `resume_reason=fresh_preflight_required` | Solicitar o envio com o `task_id` da criação e confirmar pela interface. A admissão final ocorre no broker. |
| Referência de workspace descarregada ou vínculo sem prova | Informar o motivo e manter a conversa existente. |
| `thread_busy` | Aguardar o turno em curso. |
| `thread_not_found` | Informar a ausência confirmada para a identidade exata. |
| `registered_thread_metadata_unconfirmed` | A existência não pôde ser comprovada. Não testar a existência por retomada. |
| `registered_history_changed` ou `registered_history_unconfirmed` | A ponte encontrou outro arquivo de histórico ou não conseguiu identificá-lo. Preservar o recibo de recusa. |
| `registered_resume_refused` | O daemon recusou a retomada antes do envio. Registrar a recusa. |
| `registered_resume_unconfirmed`, timeout ou entrega incerta | Observar `codex_task_status(kind=turn)` com o mesmo `operation_id`. Preservar o recibo e o bloqueio de replay. |

A ponte verifica o histórico antes e depois da retomada pelo nome canônico, dispositivo e inode do arquivo regular. Caminhos equivalentes pelo diretório de perfil apontam para o mesmo arquivo. A verificação usa apenas metadados do sistema de arquivos.

**Preparação e publicação.** No checkout de revisão, como usuário sem
privilégios, execute `python3 -B scripts/raspberry-mcp/registered-resume/prepare.py`.
Ele compara as cinco fontes com as bases registradas em `SOURCE-MAP.json` e
confere os hashes dos cinco arquivos nativos. Uma instalação já aplicada devolve
`installed: true`. Uma mistura de versões requer inspeção do recibo. A opção `--output <diretório-novo>`
materializa os cinco arquivos em staging privado fora do repositório.
Os quatro módulos de tarefas preservam os bindings da instalação. No frontend
são substituídas somente as descrições de lista e envio.

Na publicação aprovada, um operador prepara sob `/root` um diretório novo
Root0700. Copia para ele as cinco fontes renderizadas, o `SOURCE-MAP.json` e
`scripts/raspberry-mcp/registered-resume/activate.py`, todos Root0600. No
diretório selado, executa `python3 -I -S -B activate.py plan`, depois `apply`
uma vez e `verify`. O plano inclui beforeimages, política de tarefas, inscrição
do mesmo peer, dependências de reparo e de componente e o pin da unidade
guard. A troca usa a trava diária e as do broker e do atestador. O systemd
recarrega a definição da unidade sem reiniciar serviços. A prova nativa
confere o mesmo peer e a nova política. O instalador histórico desta página
pertence a outra versão.

**Aceite no ChatGPT.** Atualizar o catálogo do conector de projetos e serviços
na Eva e conferir os dois descritores com a nova sessão. Na tarefa dedicada
de teste, guardar o contador de turnos e observar `notLoaded` por inatividade.
Conferir a rota registrada na listagem, enviar uma mensagem inofensiva uma
vez, observar o mesmo ID e reconciliar o hash terminal. Conferir a mesma
tarefa, thread e projeto, uma criação e incremento de exatamente um turno.
Registrar separadamente a resposta sanitizada, quando disponível.

**Reversão.** No mesmo diretório Root, `python3 -I -S -B activate.py rollback` confere por CAS os hashes
instalados e restaura as fontes, a política e as referências anteriores em conjunto.
O atestador revalida o peer para restaurar a prova original. Depois, execute `verify`. Reabrir o catálogo do
cliente e verificar a descrição anterior. Os recibos de teste ficam no ledger.
Em caso de retorno incerto da publicação ou reversão, observar a operação
original antes de qualquer outra tentativa.

`codex_task_status` distingue criação confirmada, envio ausente do registro,
envio aceito, turno `inProgress`, resultados `completed`/`failed`/`interrupted`
e incerteza. `notLoaded` é apenas um estado de carregamento do daemon.
Um envio sem recibo retorna `state=not_recorded` e
`send_state=not_sent_by_adapter`; essa afirmação se limita ao adaptador.
Recibos incertos já registrados nunca são reenviados, inclusive após restart.

Quando não existe recibo, a rota (`scripts/raspberry-mcp/task-absence/`) responde
`state=absent` com `reason=task_not_found` ou `send_not_found`, sem erro MCP; antes
alguns clientes mostravam isso como `INVALID_ARGUMENT`. A ausência cobre só os
recibos retidos do adaptador, não autoriza criar tarefa nem repetir efeito, e
recusas ou incerteza continuam como erro.

Desde 29/11/2026 a mesma rota também traduz recusas de `codex_task_create` e
`codex_task_send` que acontecem antes de qualquer intenção gravada (validação,
`task_key` fora de `^[a-z][a-z0-9-]{2,63}$`, orçamento, espaçamento, pressão de
memória/disco/CPU, tarefa anterior pendente de reconciliação). O cliente recebe
`state=refused` com `reason`, `meaning`, `task_created=false` e
`instruction_sent=false`, em vez de um `INVALID_ARGUMENT` sem causa. Outros códigos,
conflitos e incerteza continuam como erro. Instalação: operador Root
`scripts/raspberry-mcp/task-absence/refusal-upgrade.py` (CAS sobre a v1, `rollback`).

O resultado de uma tarefa (`answer`) só é liberado quando o JSON final passa pelo
filtro do broker. Um link `https://`, IP privado ou segredo em `summary`/`next_step`
retém a resposta inteira (`answer_withheld=true`); por isso as instruções das
threads da Eva (`.codex/instructions/eva-threads.md`) proíbem links nessa resposta.

## Resposta e admissão das tarefas da Eva

As tarefas da Eva passam por `scripts/raspberry-mcp/eva-tasks/server.py`.
`codex_task_status` com `kind=turn` separa três fatos:

- **Conclusão:** `state` diz como o turno terminou.
- **Conteúdo:** `reply.state` é `available`, `withheld` ou `none`, com `reason` nos dois
  últimos. O texto (`summary`, `next_step`) vem com operação, turno, horário, limites e
  `result_hash`, o valor pedido por `codex_task_reconcile`. É igual antes e depois de
  reconciliar e depois do arquivamento.
- **Prova funcional:** `functional_recovery_proven` é sempre `false`. Confira o efeito
  na casa por outra leitura.

`maintenance_capabilities` traz `evidence.data.eva_task_admission`: se `create` e `send`
seriam aceitos agora, os motivos em `blocked_by`, a hora do próximo envio e as operações
pendentes. É só leitura e não autoriza nada. Conta, cota e conversa só são conferidas no
pedido. `unknown` não significa liberado.

O arquivo do repositório usa `${EVA_PROJECT_ID}` no lugar do ID do projeto.

## Vínculo de incidente e diagnóstico de admissão

A exportação atual em `scripts/raspberry-mcp/runtime-source/task-control/`
registra o vínculo autenticado entre objeto, revisão e envio na auditoria do
adaptador. O contexto estruturado preserva objetivo, aceite e evidência da
fonte. Identidade divergente recusa o envio; horário, título ou prefixo do ID
não são prova suficiente para preencher um vínculo histórico ausente.

A listagem e os recibos expõem `incident_binding`. Sem registro anterior,
retornam `unknown` e `no_recorded_binding`; não reescrevem o histórico. A
projeção valida todos os vínculos retidos antes de mostrar o primeiro e o mais
recente. Esse vínculo comprova a origem do pedido, não a causa nem a recuperação
do incidente. Erros de metadados de uma thread ficam separados do erro global
de coleta, preservando sua identidade registrada.

A comunicação distingue `closed_peer_unconfirmed`, `closed_legacy_transport`,
`closed_revoked`, `closed_disabled` e `closed_expired`. Somente a comparação
com um prazo realmente expirado produz o último estado. A abertura do workspace
não concede admissão administrativa; cada efeito continua exigindo seu próprio
preflight e as confirmações da interface aplicáveis.

A instalação desses deltas exige fechar os hashes de fontes, políticas,
enrollment e unidades que os referenciam, com atestação nativa do mesmo peer,
CAS e inversa própria. Não copie esta exportação sanitizada diretamente sobre
o runtime nem fabrique a prova do peer. Em resultado incerto, observe o mesmo
plano e os recibos antes de recuperar ou reverter.

## Ferramentas e esquemas

Os esquemas executáveis completos estão em
[`task-tools.mjs`](../../../scripts/raspberry-mcp/task-control/task-tools.mjs).
Todos os objetos de entrada rejeitam propriedades adicionais. `host` é sempre
`raspberry`; IDs de operação/tarefa são 32 caracteres hexadecimais minúsculos.

| Ferramenta MCP | Campos obrigatórios além de `host` | Efeito |
| --- | --- | --- |
| `codex_threads_list` | `limit`: inteiro 1–50; `cursor`: string opaca até 512 caracteres ou `null` | Somente leitura |
| `codex_task_status` | `kind`: `creation` ou `turn`; `operation_id`: ID | Observação e atualização de recibo |
| `codex_task_create` | `operation_id`: ID; `task_key`: chave; `objective`: texto até 4.000 caracteres; `acceptance`: texto até 1.500 | Criação, sem enviar objetivo |
| `codex_task_send` | `operation_id`: ID; `task_id`: ID; `text`: texto até 6.000 caracteres | Envio sob os gates existentes |
| `codex_task_reconcile` | `operation_id`: ID; `result_hash`: SHA-256 hexadecimal | Reconhecimento de recibo terminal; nunca envia |
| `codex_task_revoke` | Nenhum | Bloqueio de novos envios, preservando recibos |

O cliente conectado pode prefixar esses nomes com o nome do plugin.

Uma primeira página usa:

```json
{"host":"raspberry","limit":20,"cursor":null}
```

A resposta inclui `observed_at`, `collection_error`, `coverage`, `scope`,
`ordering`, `pagination_consistency`, `data`, `next_cursor`, `authorized_count`,
`latest_created_thread_id`, `latest_adapter_created_thread_id`,
`latest_executed_thread_id`, `latest_execution_coverage` e `automatic_retry`.
Horários são segundos Unix; ausência de informação é `null`.

Cada item inclui `thread_id`, `safe_title`, `origin`, `source`, `created_at`,
`last_activity`, `state`, `can_accept_input`, `task_id`, `operation_id`,
`operation_state`, `last_execution`, `observed_at` e `collection_error`.
Threads do adaptador também incluem `creation_state`.
`can_accept_input` descreve a capacidade observada no daemon; não autoriza o
envio pelo adaptador. Cada item declara
`adapter_send_requires_fresh_profile_validation=true`.

Títulos nativos ficam ocultos. Somente rótulos fixos das tarefas do adaptador
podem ser retornados. `open_link=null`: esta integração ainda não fornece ou
valida links de abertura, portanto não declara plataforma compatível.
Nenhuma URL é sintetizada.

Ordenação: atividade decrescente, com desempate por ID crescente. O cursor
vincula o limite da página ao conjunto autorizado. Mudança desse conjunto
invalida o cursor. A paginação é ao vivo, sem snapshot: uma atividade nova
entre páginas pode mudar a posição de uma thread. Falhas mantêm a linha com
estado desconhecido e erro explícito; a atividade pode ser desconhecida.
Uma falha na leitura dos registros retorna `registry_collection_failed` e
`authorized_count=null`, sem tentar descobrir threads fora do escopo.

`last_execution` descreve somente o último turno persistido observado e
contém ID, estado e início. O indicador de última execução compara esses
inícios, não horários de criação nem ausência de carregamento. Sua cobertura
é limitada aos últimos turnos das threads autorizadas, com erro explícito
quando a coleta não foi integral. Envio incerto continua incerto mesmo se
outro turno da thread tiver concluído.

## Instalação e validação

O instalador exige a política e os arquivos base com hashes exatos. Preserva
todos os campos de autorização e atualiza apenas hashes do código desta
extensão. Não altera bancos ou recibos. Cria backup dos arquivos substituídos,
faz releitura e restaura os arquivos se a aplicação falhar. Reinicia somente
`raspberry-mcp-tunnel.service`; o broker continua ativado por socket.

```sh
python3 -B scripts/raspberry-mcp/task-control/install.py --check
sudo python3 -I -S -B scripts/raspberry-mcp/task-control/install.py --apply
```

`--check` não instala. Se a política, boot ou validade mudar, prepare e revise
um novo release; não ajuste os hashes automaticamente para contornar o gate.
O comando root depende de acesso administrativo real ao host. Não é coberto
pelos executores MCP de outras migrações ou pelos antigos helpers selados.

Teste direcionado, também descoberto por `scripts/test-all.mjs`:

```sh
./scripts/run-resource-safe.sh node --test scripts/raspberry-mcp/task-control/task-rpc.test.mjs
```

As regressões cobrem perfil incompatível, confirmação de identidade, criação
incerta, envio incerto após reabrir o banco, turno em andamento e terminal,
paginação, ordenação, threads antigas/novas, `notLoaded`, falhas de coleta,
privacidade e preservação byte a byte dos bancos durante a listagem.
Os testes do instalador usam somente diretórios temporários: verificam
prévia sem escrita, recusa de release alterado e validade expirada,
preservação da autorização e rollback tanto após falha de restart quanto
após uma substituição já efetivada antes de uma falha de sincronização.

Depois da instalação, consulte pelo cliente MCP conectado o recibo de criação,
o envio original e todas as páginas de `codex_threads_list`. Compare com o
daemon e confirme que a listagem não acrescentou tarefas ou envios. Essa
verificação real permanece obrigatória mesmo com todos os testes sintéticos
aprovados. Não envie um turno artificial para comprovar a listagem.

Contrato de leitura do daemon:
[documentação oficial OpenAI](https://learn.chatgpt.com/docs/app-server).

## Política broad do cliente

A política do cliente (`client-policy.json` do observador de tarefas) aceita a
extensão opcional `broad_task_profile`, com contrato exato: perfil
`danger-full-access`, aprovação `on-request` revisada pelo usuário, `cwd` do
projeto, confirmações de interface obrigatórias e sem administração legada. O
worker de eventos broad e o instalador fixo da manutenção
(`validate_client_policy_payload`) aplicam o mesmo contrato. Campos a mais,
escopo diferente ou flags não booleanas são recusados.
`scripts/raspberry-mcp/installer-broad-policy/` deriva essa mudança no instalador
e move só os pinos dele: `owner-policy`, `install-enrollment`, aprovação de
registro de pacotes, `catalogue-manifest` e `bootstrap-manifest`, cujo domínio
está inerte.

A troca da política em uso segue o ciclo nativo do pacote do cliente:

1. Rollback próprio da instalação atual pela Eva, com confirmação de interface.
   Ele devolve a política v1 vencida, que conta como base inativa.
2. Registro com escopo do pacote novo, ajuste do par de hashes do worker no
   `install-enrollment` e seleção do pacote, feitos por operador Root.
3. Instalação nova pela Eva.

Enquanto a base está inativa, a continuação do cliente por eventos fica parada.

O ciclo de vida do cliente marca a operação como `uncertain_observe_only` se
qualquer exceção acontecer depois de os arquivos serem gravados, inclusive ao
confirmar o início dos serviços. Para a instalação, a observação pós-início do
Root resolve esse caso. Para um rollback, nada resolvia, e a operação bloqueava
toda manutenção nova. `scripts/raspberry-mcp/client-rollback-completion/`
corrige o `native_binding.py` em três pontos:

1. O diagnóstico registra também os códigos de reverificação de travas e de
   leitura selada, então a próxima falha mostra a causa real.
2. O status aceita uma prova Root imutável de rollback concluído. Ela fixa os
   bytes dos recibos de ciclo de vida, de arquivos e de referências. O operador
   só a grava depois de conferir, uma vez, que os arquivos e as referências vivas
   correspondem aos recibos e que os três serviços estão ativos.
3. Essa prova também deixa de contar a operação como pendente.

Nada é repetido nem reiniciado.

O gateway da manutenção (`cg_completed`) também aceita essa prova
(`gateway_derive.py`). Sem isso, um rollback comprovado mantinha desligada a
entrega da continuação do cliente (`Root_standing_unconfirmed`), mesmo com a
instalação seguinte concluída.

O worker de Events é uma das quatro fontes gerenciadas do pacote do cliente
(`client_events_worker`, ao lado da política de continuação e das duas
projeções). O gateway só atesta o standing quando os quatro arquivos vivos são
iguais aos `after_sha256` do pacote selecionado e o worker está no allowlist do
enrollment. Instalar outro worker fora desse ciclo de vida fecha o grant:
`cg_state` falha com `grant_managed_four_sources_unconfirmed`, `cg_worker` com
`grant_worker_source_pin`, e `events_status` mostra `Root_standing_unconfirmed`
com `last_dispatch=blocked`. Isso parou a entrega de 30/11 11:08 a 02/12 22:59.
A correção devolveu o worker registrado e moveu o pin da folha do cliente na
política de componente, com a unidade `guard`, reiniciando só
`raspberry-mcp-events`. A rota `delivery_receipt` (ferramenta
`events_delivery_receipt_read`) ficou fora do worker instalado. Para voltar, ela
precisa de um pacote novo registrado e da troca nativa pela Eva, com confirmação
da interface; não copie o worker direto para `/usr/local/lib`.

A causa das trocas incertas em `tunnel_start_pending` era uma corrida. O worker de
eventos é `Type=simple`, e depois do `start` o processo fica cerca de 730 ms como
`(python3)` com UID 0, antes do `exec`. O ciclo de vida lia a identidade do worker
nessa janela e recusava. `scripts/raspberry-mcp/client-worker-start-race/` faz o
`post_start` esperar, com prazo limitado por `maximum_phase_seconds`, só por essas
recusas de pré-`exec`. Qualquer outra recusa continua imediata.

Com o runtime contínuo de componente (fechamento 3a), as units `job` e `validate`
executam `continuity_entry.py <anchor>`. O anchor fixa o escopo da política de
componentes sem as duas folhas que o cliente gerencia (worker e política de reparo).
Por isso `scripts/raspberry-mcp/client-reference-continuity/` faz a recomposição de
referências do cliente manter essas units intactas, em vez de recusá-las. A `guard`
continua sendo repinada.

## Estado da conta Codex

`codex_account_status` (somente leitura) mostra o estado de uso da conta
Codex/ChatGPT que atende `codex_task_create` e `codex_task_send`: plano, se o uso
incluído está liberado, limite atingido, créditos pagos e horário do reset. O
broker (`scripts/raspberry-mcp/codex-account-status/`) roda por pedido como o
dono do app-server e só chama `initialize`, `account/read` e
`account/rateLimits/read`. Não devolve token, e-mail nem identificador da conta.

O `task_control` reduz a recusa da cota (`included_quota_unconfirmed`) ao código
genérico `task_rpc_unconfirmed`, e ele não foi alterado porque está fixado pela
política de tarefas e pelo anchor do componente. Por isso a rota do frontend anexa o
estado da conta a toda falha de `codex_task_create`, `codex_task_send`,
`codex_thread_send` e `codex_repair_submit`. Só atribui
`likely_reason` quando a recusa é a genérica; recusas específicas mantêm o próprio
código. A observação é posterior à recusa e não prova o motivo do backend.

