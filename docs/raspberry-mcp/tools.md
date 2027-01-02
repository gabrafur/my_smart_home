# Descoberta, ferramentas e esquemas

[Português (principal)](tools.md) · [English](tools.en.md)

O contrato adicional `operating_policy_v1`, quando carregado na instalação,
descreve os próximos passos pelas ferramentas existentes. Cada ação distingue
`ready`, `blocked`, `unsupported` e `requires_confirmation`, com razão e origem
da decisão. O campo informa admissão, validade, orçamento compartilhado,
operações pendentes e confirmações de armazenamento separadamente. Não cria
autoridade, scheduler ou ferramenta de shell. Ausência ou falha desse campo
não pode ser substituída por uma conclusão baseada apenas em `tools/list`.

A versão de fonte e seus testes não comprovam que um frontend persistente já
carregou o código. Confirme a resposta MCP real, nas representações estruturada
e textual, preservando os gates e as confirmações do cliente. O contrato usa
papéis e estados independentes do modelo; os nomes `codex_task_*` identificam
somente o backend de tarefas implementado atualmente.

### Admissões independentes

Uma janela normal de projeto pode estar ativa enquanto a administração está
vencida. Use `authority.workspace_admission_active`, `workspace_expires_at` e as
ações `prepare_workspace_task`/`execute_existing_workspace_task` para o perfil
existente de workspace, sem rede ou sudo. A disponibilidade desse perfil não
renova `authority.admission_active` nem `administrative_expires_at`, não libera o
prefixo administrativo e não autoriza modificar arquivos protegidos. O envio
legado às referências existentes também pode continuar desabilitado por
`codex_thread_control.send_enabled=false`, com leitura de metadados disponível.

Todos esses caminhos continuam sujeitos a orçamento compartilhado, espaçamento,
revogação, identidade, validade e reconciliação de operações. Armazenamento tem
admissão própria e mantém as confirmações da interface. Na listagem histórica de
tarefas, `administrative_admission_closed` pode refletir somente o fechamento do
transporte geral; ele não substitui a decisão específica de administração nem
prova autorização de um envio. `notLoaded` continua sem indicar conclusão.

`tools/list` no servidor e no conector efetivamente usado é a fonte do catálogo
atual. A tabela abaixo é uma captura histórica, com 38 nomes; não promete que
um intermediário publique todos nem exclui extensões posteriores. Compare também
`maintenance_capabilities` antes de planejar um efeito. Nomes, disponibilidade,
anotações e argumentos não podem ser inferidos só pelo título de uma ferramenta.

Os argumentos seguem JSON Schema fechado. Referências e enums autorizados são
emitidos pelo servidor; placeholders documentais não são IDs executáveis.
Preservar `readOnlyHint`, `destructiveHint`, `idempotentHint` e `openWorldHint`
na passagem pelo transporte. Essas anotações orientam o cliente, enquanto a
autorização continua sendo validada pelo broker. Uma ferramenta idempotente pode
deixar resultado incerto: consultar o mesmo ID, sem repetir a ação com nova chave.

O [catálogo documental sanitizado](../../scripts/raspberry-mcp/portable-http/catalog.template.json)
e as [fontes exportadas](../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json)
permitem revisar a implementação. Catálogos de candidato e cópias exportadas
não comprovam a versão carregada, a admissão ou a execução real.

### Motivos de recusa nas leituras de observação

`project_read`, `nodered_admin_read`, `codex_task_status`, `codex_thread_read`/`status` e
`codex_task_find_incident` devolvem o motivo classificado quando ele é conhecido
(`reason_class: classified`). Um código estático novo (`palavra_palavra`, até 64 caracteres)
passa como está (`unclassified_code`). Só texto livre, como uma mensagem de exceção, um caminho
ou um valor, continua oculto como `observation_unconfirmed` (`withheld_free_text`).

## Observação de incidentes

A [referência de observação](reference/incident-observation.md) descreve a linha
do tempo, a cobertura de histórico, o diagnóstico de infraestrutura e o recibo
por lote de Events. Cada leitura informa a fonte e as evidências disponíveis.

## Protocolo e descoberta

O aceite de cliente independente negociou MCP `2025-06-18`, inicialização e
listagem de 38 ferramentas no socket real. O `serverInfo` ainda usa o nome
histórico `raspberry-readonly` e versão `0.1.0`; isso não descreve a autoridade
atual das extensões. Consultar os descritores e capacidades reais.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"cliente-mcp","version":"1.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"maintenance_capabilities","arguments":{"host":"raspberry"}}}
```

Cada mensagem stdio ocupa uma linha JSON; saída de diagnóstico não pode ser
misturada ao stdout do protocolo. Nomes podem receber prefixo do conector no
cliente. Usar os nomes devolvidos por ele, sem presumir que um nome instalado
no servidor já foi publicado pelo intermediário.

Os esquemas completos,com identidades específicas substituídas por marcadores, estão em
[`catalog.template.json`](../../scripts/raspberry-mcp/portable-http/catalog.template.json).
O arquivo é um modelo documental;os marcadores não são IDs executáveis. Para outra instalação, exportar novamente `tools/list`:
IDs de threads, allowlists, revisões e políticas são específicos do servidor.
Não preencher enums autorizados com IDs inventados. Os objetos de argumentos
rejeitam propriedades extras.

## Comparar as ferramentas dos Dots e do Duet

Em 02/01/2027 o conector de projetos e serviços do ChatGPT mostrava 77 nomes.
Além dos 70 da captura abaixo, havia seis ferramentas do backlog e
`collector_recovery`. O backlog é privado e recuperar o coletor é uma operação
administrativa. Nenhuma das sete integra as 30 leituras do Duet.

Para conferir outra captura, exporte só os nomes desse conector, sem o prefixo
do aplicativo, em um vetor JSON de strings. Na raiz do repositório, execute

```sh
python3 -B scripts/raspberry-mcp/remote-edge/test_parity.py --dots-stdin < nomes.json
```

O teste recusa nomes novos, ausentes ou duplicados. Sem a opção, confere
apenas as fontes do repositório. Para comparar o conteúdo, use os mesmos
argumentos e confira origem, instante de observação, cobertura, erro de coleta
e valores nos dois aplicativos. Veja o [conector remoto](remote-connector.md).

## Índice completo do catálogo capturado

Os detalhes de tipos,limites e enums ficam no modelo de esquemas mencionado acima. Esta tabela lista todos os campos obrigatórios do catálogo local capturado,sem copiar identidades privadas para os exemplos.

Conferido contra o `tools/list` real da conexão da Eva em 02/12/2026 (70 ferramentas). As quatro
`admin_action_*` publicam esquemas por variante, sem `required` no nível de cima; os campos listados são os
exigidos em cada variante. As rotas de leitura (`ha_*`, `zigbee_devices_read`, `nodered_flow_errors_read`,
`incident_*`, `infrastructure_read`, `events_delivery_receipt_read` e `household_status_read`) entram no
catálogo pelas rotas do frontend, não pelo modelo de esquemas.

| Ferramenta | Campos obrigatórios |
| --- | --- |
| `service_health` | `host` |
| `service_versions` | `host` |
| `disk_space` | `host` |
| `backup_results` | `host` |
| `log_summary` | `host`, `service` |
| `project_files` | `host`, `category`, `offset` |
| `project_read` | `host`, `file_id`, `offset` |
| `project_prepare_edit` | `host`, `file_id`, `expected_sha256`, `old_text`, `new_text` |
| `service_prepare_restart` | `host`, `service` |
| `change_apply` | `host`, `change_id` |
| `change_revert` | `host`, `change_id` |
| `maintenance_capabilities` | `host` |
| `host_diagnostics` | `host` |
| `service_diagnostics` | `host`, `service` |
| `operation_status` | `host`, `change_id` |
| `change_validate` | `host`, `change_id` |
| `operation_submit` | `host`, `operation`, `idempotency_key`, `expected_revision` |
| `ha_notifications` | `host`; opcionais `notification_id`, `offset`, `expected_digest` |
| `events_status` | `host` |
| `codex_thread_read` | `host`, `thread_id` |
| `codex_thread_status` | `host`, `thread_id` |
| `codex_thread_send` | `host`, `thread_id`, `operation_id`, `intent` |
| `admin_action_apply` | `host`, `action`, `idempotency_key` |
| `admin_action_status` | `host`, `action`, `idempotency_key` |
| `admin_action_reconcile` | `host`, `action`, `idempotency_key` |
| `admin_action_revoke` | `host`, `action`, `idempotency_key` |
| `codex_task_create` | `host`, `operation_id`, `task_key`, `objective`, `acceptance` |
| `codex_task_send` | `host`, `operation_id`, `task_id`, `text` |
| `codex_task_status` | `host`, `operation_id`, `kind` |
| `codex_task_find_incident` | `host`, `object_id`, `revision` |
| `codex_task_reconcile` | `host`, `operation_id`, `result_hash` |
| `codex_task_revoke` | `host` |
| `codex_task_list` | `host`, `page_size`, `cursor` |
| `codex_repair_submit` | `host`, `operation_id`, `task` |
| `codex_repair_status` | `host`, `operation_id` |
| `codex_repair_result` | `host`, `operation_id` |
| `codex_repair_reconcile` | `host`, `operation_id`, `result_hash` |
| `codex_repair_revoke` | `host` |
| `codex_repair_capabilities` | `host` |
| `codex_account_status` | `host` |
| `events_delivery_receipt_read` | `host`, `batch_id` |
| `ha_action_run` | `host`, `action`, `target` |
| `ha_actions_read` | `host` |
| `ha_entities_read` | `host` |
| `ha_history_read` | `host`, `entity_id` |
| `ha_light_set` | `host`, `state`, `target` |
| `ha_lights_read` | `host` |
| `ha_notification_content` | `host` |
| `ha_service_call` | `host`, `domain`, `entity_id`, `service` |
| `ha_states_read` | `host` |
| `household_status_read` | `host` |
| `incident_chain_read` | `host` |
| `incident_timeline_read` | `host`, `window_end`, `window_minutes` |
| `infrastructure_read` | `host`, `view` |
| `maintenance_apply` | `host`, `expected_plan_sha256`, `operation_id` |
| `maintenance_prepare` | `host`, `expected_plan_sha256`, `new_operation_id`, `operation_id`, `operation_kind`, `phase`, `target_id` |
| `maintenance_read` | `host`, `incident`, `operation_id`, `target_id`, `view` |
| `nodered_admin_apply` | `host`, `approval_id`, `operation_id`, `plan_sha256` |
| `nodered_admin_preflight` | `host`, `approval_id`, `operation_id` |
| `nodered_admin_prepare` | `host`, `edits`, `expected_revision`, `expected_sha256`, `operation_id` |
| `nodered_admin_read` | `host`, `expected_sha256`, `field`, `node_id`, `offset`, `operation_id`, `view` |
| `nodered_admin_revoke` | `host`, `operation_id` |
| `nodered_admin_rollback` | `host`, `operation_id`, `rollback_operation_id` |
| `nodered_admin_status` | `host`, `operation_id` |
| `nodered_admin_validate` | `host`, `operation_id` |
| `nodered_admin_verify` | `host`, `operation_id` |
| `nodered_flow_errors_read` | `host` |
| `router_action` | `host`, `phase` |
| `router_read` | `host` |
| `zigbee_devices_read` | `host` |

Para o binding do leitor Node-RED, `admin_action_apply`, `admin_action_status` e `admin_action_reconcile` aceitam as ações fechadas `nodered_plan_reader_binding`, `nodered_apply_reader_binding`, `nodered_plan_restore_reader_binding` e `nodered_restore_reader_binding`. `admin_action_revoke` aceita exclusivamente `nodered_revoke_reader_binding` nessa família; essa ação não é aceita pelos outros três métodos. O marcador de revogação fecha novas admissões e preserva ledger, histórico e cotas. A política separada de eventos do cliente e sua elegibilidade constam na [referência do leitor](reference/nodered-reader-binding.md#eventos-do-cliente-e-elegibilidade); sua descoberta não comprova execução do cliente nem substitui confirmação da interface ou gates do executor.

`events_status` pode incluir `latest_delivery_receipt`, sem argumento novo.
O campo liga o lote aos IDs/revisões dos eventos retidos e ao recibo HTTP;
retorna até oito detalhes e declara truncamento. A associação e o aceite HTTP
não comprovam execução do assistente. Consulte a
[semântica dos recibos](reference/notifications.md#recibo-do-evento-lote-e-transporte)
antes de atribuir entrega, perda ou recuperação.


### Histórico e diagnóstico de dispositivos e fluxos

- `ha_history_read` consulta até sete dias das transições retidas pelo
  Recorder para um sensor ou helper numérico/binário já exposto à Eva.
  Os valores são numéricos ou `on`/`off`. A resposta explicita transições
  desconhecidas, indisponibilidade, duração e lacunas de cobertura. Uma
  amostra inicial no limite da janela indica o valor àquela altura. Do
  medidor de energia, lê também a chave, o temporizador, os limites e os
  botões de zerar, que não são sensores.
- `zigbee_devices_read` lista os dispositivos registrados ou consulta um
  nome exato. Expõe, quando presentes, tipo, alimentação, disponibilidade
  registrada pelo monitor, horário do último pacote persistido e último
  caminho e horário do mapa. O LQI é o valor em cache e tem horário de
  medição desconhecido. O monitor preserva quedas de até 24 horas. Área
  e contagem de sete dias ficam desconhecidas sem produtor que as comprove.
  `view=logs` exige um dispositivo e projeta apenas horários e códigos
  dos logs rotativos recentes.
- `nodered_flow_errors_read` lista abas do inventário e permite filtrar pelo
  ID ou pelo rótulo. A observação do erro usa o índice sanitizado do
  observador global, limitado aos registros recentes que ainda estão nele.
  Se o índice omitir a aba, a ferramenta pode vinculá-la pelo identificador
  exato da notificação e pelo inventário de nós, desde que a associação seja
  única. O horário da fonte indica a última gravação do índice de erros.
  Ausência de registro deixa o estado do erro desconhecido.

Para continuar uma paginação, reenvie `window_end`, `next_offset` como
`offset`, o `digest` como `expected_digest` e os filtros originais. Se a
fonte mudou, comece pela primeira página. As ferramentas não disparam
nova varredura Zigbee nem acionam dispositivos.
