# Observação de incidentes no Raspberry

[Português (principal)](incident-observation.md) · [English](incident-observation.en.md)

O catálogo efetivo vem de `tools/list` de uma conexão nova. Confira a publicação
no conector usado para a chamada. A tabela histórica de manutenção e o estado
de admissão de operações têm finalidades próprias. Uma ferramenta listada pode
devolver dados parciais, recusa ou ausência de fonte.

## Linha do tempo

`incident_timeline_read` recebe `host: raspberry`, `window_end` em UTC e
`window_minutes` de 15, 60 ou 240. O fim da janela deve estar nas últimas 24
horas. A resposta ordena os horários informados pelas fontes, com cobertura por
origem:

| Fonte | Evidência | Limite |
| --- | --- | --- |
| Home Assistant Recorder | Inícios retidos no índice de ciclos | Um início do Recorder tem sua própria hora e não atribui causa |
| Node-RED | Primeira página de grupos classificados do log na janela | Grupos restantes, amostra e linhas sem classificação declarados |
| Zigbee | Horários e contagens de quedas retidas | Sem nomes de dispositivos, duração de observação completa ou diagnóstico de RF |
| Host | Eventos Docker e systemd no anel, amostra recente de recursos | Evicções, estado dos streams e estabilidade de relógio declarados |
| Backups | Última cópia protegida verificada e último teste isolado | Cada etapa tem seu horário, com vínculo por impressão digital quando disponível |

A cronologia não estima causa a partir da proximidade. Os logs de um
contêiner recriado podem perder eventos anteriores. O anel do observador é
volátil. O Recorder fornece os próprios horários, inclusive quando uma
transição mais antiga já saiu do anel. `log_summary` assume `offset: 0` na
primeira página e mantém as âncoras de paginação nas demais.

`ha_history_read.interval_coverage` explicita o início e o fim consultados,
o trecho anterior ao primeiro estado retornado e eventuais linhas inválidas.
Os intervalos refletem a continuidade de estado inferida do registro. As
durações de estado observado, indisponível, desconhecido e oculto continuam
separadas. Para a métrica de carga do Raspberry, a resposta pode incluir o
registro mais antigo confirmado pelo índice do Recorder, com carimbo da
verificação. A API de período não fornece a data mais antiga retida para as
demais entidades. Uma lacuna sem recibo de remoção não recebe causa presumida.

## Leituras de infraestrutura

| `infrastructure_read.view` | Evidência |
| --- | --- |
| `host` | Horário do produtor, métricas observadas, relógio e cobertura do anel |
| `scheduled_jobs` | Último disparo e próximo horário dos timers systemd revisados. O último disparo não comprova sucesso |
| `nodered_comparison` | SHA-256 canônico carregado e salvo. O cálculo inclui a ordem dos nós na lista. `different` pede investigação da configuração e, por si só, não comprova mudança funcional. A resposta indica `not_comparable` se o runtime não responder ou a fonte salva mudar durante a leitura |
| `recorder_cycle` | Último ciclo do fluxo com marcador persistente e resultado da checagem da fila. Um repack enfileirado ainda precisa de confirmação própria |
| `nodered_simulation` | Cenários sintéticos `queue_ready`, `queue_pending`, `metrics_missing` e `below_threshold`. O resultado passa pelo gate real do Recorder com contexto isolado e `dispatched: false` |
| `storage_trends` | Até 48 amostras recentes de swap e o histórico limitado de latência do SD produzido pelo guardião existente |
| `backup_lineage` | Hora da captura, verificação remota e restauração isolada. O vínculo exige impressão digital nos dois recibos |
| `eap650` | Código `no_authorized_passive_omada_source` enquanto não houver fonte específica e autorizada do ponto de acesso |
| `automation_runs` | Última execução persistida da iluminação externa, com veredito por alvo a partir dos logs do Zigbee2MQTT (ver abaixo) |
| `mqtt_probe` | Último teste funcional isolado do Mosquitto (ver abaixo), com frescura decidida pelo produtor |
| `flow_proofs` | Mesmo modelo de prova da iluminação aplicado ao alarme, ao aviso do portão e ao monitor Zigbee (ver abaixo) |
| `location_reserve` | Disponibilidade, relógios, frescor e decisão de localização para dois papéis anônimos |
| `restore_linkage` | Impressão digital (`bundle_sha256`) do último backup offsite protegido contra a do bundle usado no último teste de restauração isolada |

A comparação do Node-RED usa o arquivo salvo no volume canônico. A simulação
cobre somente o gate de repack da retenção. Usa entradas sintéticas fixas, não
abre conexões nem escreve estado de runtime. As ferramentas Zigbee continuam
passivas. O valor de sinal armazenado não ganha data a partir do horário de outro
evento. Bateria em cache, incidentes de rota e quedas informam observações
independentes. Nenhum deles identifica por si só a causa de um dispositivo offline.

`events_delivery_receipt_read` recebe a referência opaca `batch_id` obtida em
`events_status` para a mesma identidade autenticada. A busca indexada
confirma os membros retidos e o resultado do transporte. Um webhook aceito
deixa o processamento e o resultado do assistente desconhecidos até haver
recibos independentes correlacionáveis. A exibição em Recentes exige leitura
da interface Desktop e não é inferida de registros de tarefa ou do vínculo
ao projeto.

O worker do pacote cliente registrado não tem o método `delivery_receipt` e responde
`event_request_refused`. Nesse caso a rota usa o `latest_delivery_receipt` do `status` do mesmo worker
(mesma consulta do registry) e acrescenta `served_from_latest_status_receipt` à cobertura. Um `batch_id`
que não é o lote mais recente volta como `delivery_receipt_batch_not_latest`. A busca por lotes antigos
volta quando um pacote cliente novo trouxer o método (ver `task-control.md`).

### Reserva de localização (`location_reserve`)

`infrastructure_read` aceita `{"host":"raspberry","view":"location_reserve"}`.
O broker consulta somente seis aliases fixos do Home Assistant. Ele devolve
`resident_primary` e `resident_secondary`, cada um com `companion_app` e `icloud`.
O catálogo genérico de estados e histórico segue com o mesmo escopo.

- `location_observed_at` é o relógio da observação. No iCloud, o binding usa o
  carimbo de Buscar quando disponível e pode conservar uma observação anterior.
  No App, o relógio é a mudança da posição observada pelo HA, que pode ser uma
  estimativa e não equivale a um carimbo GPS entregue pelo aparelho.
- `source_reported_at` é o relato da fonte preservado no binding. As idades são
  calculadas separadamente. Uma republicação poderá avançar a hora do relato ou
  da publicação no HA. A idade da posição usa sempre `location_observed_at`.
- Os limites vêm da publicação canônica do Node-RED. A elegibilidade diagnóstica
  usa disponibilidade, idade dos dois relógios e qualidade da posição. Para
  associar o indicador de qualidade às posições lidas, os dois relógios precisam
  coincidir à precisão de milissegundos usada pelo Node-RED. Lacunas retornam
  `unknown` com código estático. Esse diagnóstico preserva a seleção existente.
- `decision` é a publicação canônica observada no HA, com fonte, motivo e
  `reported_at` fornecido pelo HA. `gps_position_published` distingue uma posição
  GPS utilizável de um estado canônico que o Node-RED marcou como atual.
  `last_persisted_decision` vem diretamente do contexto do Node-RED e contém a
  hora da última decisão gravada, que pode mudar antes ou depois do registro do
  HA. Esse contexto guarda fonte e posição, sem guardar o motivo. A leitura não
  combina os horários das duas evidências como se fossem o mesmo evento.

`localizacao_pessoas` ranqueia as duas fontes por frescor, qualidade, horário e
precisão. Em empate completo, o App vem primeiro. Um iCloud fresco pode vencer
mesmo com o App fresco. O publicador marca a saída indisponível se a candidata
escolhida estiver vencida ou indisponível, embora a decisão ainda possa manter
o rótulo da fonte. `contexto_chegadas` rejeita snapshots de contexto mais antigos
que seu cache. O seletor anterior pode escolher uma observação mais antiga;
em `localizacao_pessoas`, esse recuo não avança a referência de chegada.

**Aceite isolado.** Execute `node nodered/tools/test-canonical-location-flow.mjs`
e `node nodered/tools/test-arrival-context-flow.mjs`. Ambos exercitam as
funções publicadas em memória, sem broker MQTT nem serviços do HA. Os testes dos
brokers usam somente dados sintéticos.

**Aceite com a view implantada.** Confirme a opção em `tools/list` numa conexão
nova do conector aprovado. Registre uma leitura passiva de referência e aguarde
o ciclo natural. Uma nova posição iCloud exige `location_observed_at` posterior
à referência e ao início do aceite, com `source_reported_at` compatível. Em
caso de reinício ou dúvida sobre a origem do relógio, confirme o binding no HA
e aguarde outro avanço passivo. Uma decisão real de troca exige uma publicação
canônica ou decisão persistida escolhendo iCloud. Para comprovar entrega de GPS
pela rota canônica, confira também `gps_position_published` na publicação.

**Implantação e reversão.** A view usa a rota de infraestrutura e os dois
brokers já isolados. A publicação requer uma rota aprovada para esses três
arquivos e para a atualização do esquema do conector, caso ele mantenha um
catálogo fixo. A rota selada de atualização do adaptador iCloud tem outro
escopo. Antes de uma implantação aprovada, registre hashes e cópias dos três
arquivos instalados e do esquema do conector. Para reverter, confira os hashes
da candidata instalada, restaure essas versões pela mesma rota e releia
`tools/list` e uma vista existente. Se houver divergência, preserve as alterações
concorrentes e resolva o conflito antes de restaurar.

### Execuções da iluminação externa (`automation_runs`, 04/12/2026)

Pedido do proprietário: provar se o fluxo acionou as lâmpadas certas, sem acionar nada para
testar. A leitura só usa arquivos já gravados: o contexto persistente do Node-RED (último
`pending` e a confirmação do fluxo), os alvos do nó de conferência no `flows.json` implantado
e os logs rotacionados do Zigbee2MQTT. Nenhum comando sai.

- A execução traz `operation_id`, `issued_at`, `expected` e `observation_complete` (falso
  até 10 min depois do comando). Desde 05/12/2026 o fluxo grava `trigger` (`sunset`, `sunrise`
  ou `manual`) e a leitura devolve `trigger_reason: recorded_by_flow`. Execuções anteriores, ou
  com origem fora dessa lista, ficam com `trigger: null` (`not_recorded_by_flow` ou
  `flow_source_outside_known_triggers`); a leitura nunca deduz o gatilho do horário.
- `command_evidence` vale `zigbee2mqtt_set_receipt_not_logged`. O Zigbee2MQTT não registra
  cada `set` aceito, e nenhum relato analisado contém o identificador da operação do fluxo.
- O campo `verdict` usa quatro resultados por alvo.
  - `changed_state` registra uma transição nos relatos, com o estado esperado como último
    relato da janela de 60 s. `state_change_attribution` fica `unproven` mesmo quando o
    fluxo registrou a leitura do estado esperado.
  - `already_expected` indica que o alvo já relatava o estado esperado e repetiu esse
    estado durante a janela. `previous_basis` informa que o relato anterior pode vir de
    cache republicado.
  - `failed` indica falha de rádio para a mesma direção (`on` ou `off`) sem relato final
    do estado esperado, ou que o último relato da janela estava no estado oposto.
  - `insufficient_evidence` indica relato anterior ou da janela ausente, ou que o relato
    oposto tem ordem indeterminada em relação à emissão.
  O log tem precisão de segundos. `reported_at` no mesmo segundo da emissão não
  estabelece a ordem dos eventos. `state_after_window` guarda o último relato entre 60 s
  e 10 min como observação posterior, sem determinar o veredito da operação.
- Enquanto a operação não tiver resultado por alvo, `flow_confirmation` reflete a captura
  da confirmação do Home Assistant (`failed`, `incident_open`, `awaiting_fresh_report`).
  `failed` e `incident_open` descrevem a política de divergência de estado informado ao Home Assistant.
  Nesse caso, `flow_outcome` pode ser `succeeded`, `failed`,
  `inconclusive_awaiting_fresh_report` (a expectativa ficou aberta, o que não é sucesso),
  `not_recorded_for_this_operation` ou `unknown`. `flow_confirmation_disagrees_with_device_evidence`
  só fica verdadeiro quando o fluxo concluiu sucesso e algum alvo tem veredito `failed`.
- `flow_confirmation_snapshot` conserva a captura da mesma operação, com `source`,
  `scope: home_assistant_confirmation`, `observed_at` do produtor e `age_seconds` na leitura.
  Se o registro antigo não tiver um horário válido, os dois campos de tempo ficam nulos.
  `role` é `outcome_fallback` enquanto a captura é a fonte do resumo e `historical` quando
  há resultado fechado. Nesse último caso `flow_confirmation` fica nulo.
- Desde 05/12/2026 o próprio fluxo fecha um resultado por lâmpada (`external_operation_result_v1`)
  e a leitura o projeta em `flow_target_result`, com vocabulário fechado: `outcome`
  (`target_failure`, `target_mismatch`, `all_confirmed`, `active_confirmed`, `partial_evidence`), `close_reason`
  (`all_targets_concluded`, `deadline`, `runtime_restarted`), `closed_at`, `notice`
  (`none`, `failure_notice`, `out_of_service`, `duplicate_of_open_incident`, `dismissed_after_targets_confirmed`),
  `command_repeated` (sempre falso) e, por alvo, `verdict` (`confirmed`, `failed`, `mismatch`,
  `no_report`), `reason` e `failure_code` (`nwk_no_route`, `mac_no_ack`, …). Com resultado fechado,
  `flow_outcome` passa a `closed_<outcome>`. `flow_outcome_source` identifica a fonte usada
  (`external_operation_result_v1`, `external_confirmation_incident_v1` ou nulo sem registro).
  Um `closed_all_confirmed` contrariado por um alvo com `failed` acende
  `flow_confirmation_disagrees_with_device_evidence`. Resultado de outra operação
  ou fora do vocabulário é ignorado.
- Em `infrastructure_read`, use `host=raspberry`, `view=automation_runs` e opcionalmente
  `target=<dispositivo>` para obter o registro e os eventos de um alvo. Sem filtro,
  `target_service.by_target` e `target_service.events` projetam `external_service_v1`
  do Node-RED. Registro ausente significa desconhecido. O MCP nunca conta falhas.
  `flow_target_result.summary` separa ativos, confirmados, falhas novas e alvos
  fora de serviço. O veredito bruto preserva a causa de rádio.
- Confira entrada e retorno pelo ID do episódio no fluxo e depois na resposta do MCP.
  Em separado, correlacione atualização ou remoção do aviso do HA com o lote nativo
  `ha_notification` por `events_delivery_receipt_read`. A remoção não comprova retorno.
  Sem recibo correspondente, a entrega permanece pendente.
- `unattributed_state_changes_24h` guarda mudanças dos alvos fora da janela de confirmação,
  sem causa presumida.
- Retenção: só a última operação. O fluxo apaga a expectativa (`external_pending_v1`) assim que
  conclui; desde 05/12/2026 o comando grava também `external_last_operation_v1` (operação,
  horário, estado esperado e gatilho), que a confirmação não lê nem apaga. A leitura usa o mais
  recente entre esse registro, a expectativa e o resultado fechado (que guarda a operação mesmo
  quando o comando é anterior ao registro durável). Execuções antigas não são reconstruídas.

### Teste funcional do MQTT (`mqtt_probe`, 05/12/2026)

`raspberry-mqtt-probe.timer` roda `scripts/mqtt-probe/` com um usuário próprio
do broker, confinado pela ACL (`mosquitto/config/acl.txt`) aos tópicos de prova.
Cada execução conecta, publica e recebe com QoS 1 e confirma que um tópico de
dispositivo é negado a esse usuário. O resultado (`ok`, `failed` com o passo,
`isolation_not_proven`) e o horário ficam em `/run/raspberry-mqtt-probe/`. Em
`household_status_read`, o `mosquitto` passa a `running_functional_probe_ok`
com certeza alta; falha é `critical`, resultado velho ou isolamento não provado
é `attention`. Sem o probe, volta à leitura só do contêiner.

### Prova dos fluxos críticos (`flow_proofs`, 05/12/2026)

A visão `critical_flow_records` do broker de diagnóstico projeta, com campos
fechados, a última decisão que cada fluxo persistiu no contexto do Node-RED:
estado desejado do alarme, pulso do relé do portão, queda e recuperação do
monitor Zigbee. A ferramenta interna e não listada `ha_flow_evidence_read` do
broker de estados lê as transições do Recorder numa janela fixa em torno dessa
âncora (painel de segurança -120/+900 s, relé do portão -30/+60 s, ponte
Zigbee2MQTT -900/+120 s), com vocabulário fechado.

| Fluxo | Confirmado quando | Limite |
| --- | --- | --- |
| Alarme | O painel termina a janela no estado decidido | Estado já igual antes da decisão é `panel_already_in_desired_state`; mudou depois é não atribuído |
| Portão | O relé liga entre -2 s e +10 s do pulso e desliga em seguida | Sem sensor de posição, a abertura do portão não é provável (`not_observable_no_position_sensor`) |
| Monitor Zigbee | A ponte cai na janela da queda e volta, depois dessa queda, perto da recuperação | Proximidade no tempo não é causa (`time_proximity_is_not_causation`) |

A mesma visão também devolve `vehicle_remote_command`: as dez tentativas de
comando remoto do veículo mais recentes, cada uma com `attempt_id`, origem,
comando, vínculo, `command_result`, o recibo do Node-RED e o resultado do Home
Assistant (só etapa e horários, sem texto de motivo) e o estado do aviso
(`none`, `sent_to_hub`, `dry_run`) com a fonte que o disparou. É um registro,
não uma prova do Recorder.

Âncora mais velha que os 7 dias do Recorder vira `insufficient_evidence` com
`decision_older_than_recorder_window_7d`. Nada é acionado para testar; a prova
usa a próxima execução natural.

### Vínculo entre backup e teste de restauração (`restore_linkage`, 05/12/2026)

Lê os recibos projetados 0644 de `.local-state/offsite-backup-evidence/` com
uma lista fechada de chaves. `restore_test_covers_latest_backup` exige o mesmo
`bundle_sha256` nos dois; `restore_test_covers_an_older_bundle`,
`restore_test_bundle_unidentified` (recibo anterior ao registro da impressão
digital) e `last_restore_test_failed` são os demais resultados. O motivo entra
em `offsite_backup` do estado da residência sem mudar o estado do backup.
Restauração isolada de arquivos não é recuperação completa.

## Estado da residência por componente

`household_status_read` (02/12/2026) compõe, numa só leitura, as ferramentas
somente leitura já existentes: `service_health`, `host_diagnostics`,
`ha_states_read`, `backup_results`, `events_status` e `zigbee_devices_read`.
Cada componente (`host`, `homeassistant`, `nodered`, `mosquitto`, `zigbee2mqtt`, `zigbee_coordinator`, `router`,
`git_backup`, `offsite_backup`, `assistant_events`, `zigbee`, `zigbee_routers`, `collectors`) traz `state`
(`ok`, `attention`, `critical` ou `unknown`), `reasons`, `certainty`,
`source`, `observed_at`/`age_seconds` e `dependencies`; `overall` é o pior
estado e `cause_inferred` é sempre falso.

A rota não cria limites próprios. O host usa os sensores
`binary_sensor.raspberry_pi_*_warning`/`_critical` do pacote
`raspberry_pi_system_health` do Home Assistant, inclusive subtensão e
throttling (`hardware`), e traz `sensor.raspberry_pi_throttled_hex` quando o
`vcgencmd` não está disponível ao broker sem privilégios. Se nenhuma das duas
fontes tem os bits (`throttled_hex` = `not_supported`), os sensores
`hardware` ficam fora da conta, a razão `throttling_not_observable` aparece e a
certeza cai para média: `off` sem bits não prova ausência de throttling. Os backups usam a
frescura por cadência do produtor de `backup_results`. Fonte ilegível fica
`unknown`, nunca `ok`. Um serviço `running` sem healthcheck é `ok` com
certeza média.

O broker de operações trava sem esperar. Se o cliente faz outra chamada em
paralelo (a Eva faz isso), uma fonte volta `operation_unavailable`; a rota
espera 1,5 s e lê essa fonte mais uma vez, só leitura (`sources_retried_once`).
Fonte que continua ilegível aparece em `sources_unavailable` com um código
estático. Sem `host_diagnostics`, o host traz a razão
`host_diagnostics_<código>`, fatos vazios e certeza no máximo média (03/12/2026).

### Zigbee2MQTT, coordenador e roteador (03/12/2026)

Três componentes novos seguem a mesma regra: cada decisão fica com o seu
produtor.

- `zigbee2mqtt`: o estado de conexão MQTT da ponte
  (`binary_sensor.zigbee2mqtt_bridge_connection_state`) e a fase da rede do
  monitor Zigbee do Node-RED. Ponte desconectada ou fase `offline` é `critical`;
  incidente de rede aberto é `attention`. Sem o monitor, a ponte conectada
  fica `ok` com certeza média. Os fatos trazem versão, último início, fase,
  última queda/recuperação, incidentes de rota abertos e contagens do log das
  últimas 24 h.
- `zigbee_coordinator`: o scan de caminhos que o Node-RED faz a cada hora
  responde se o coordenador está atendendo. O scan precisa estar `ok` e com
  idade até duas vezes o intervalo da política do produtor
  (`zigbee_path_policy_v1.scan_interval_min`). Erros do adaptador no log das
  últimas 24 h dão `attention`. Os fatos trazem o firmware lido no último
  início e o horário do último backup do coordenador. Do backup só se lê o
  mtime, porque o arquivo guarda a chave da rede.
- `router`: `sensor.roteador_internet` (`conectada` → `ok`, `desconectada` →
  `critical`). A frescura é decidida por `router_status.py`: arquivo velho
  vira `unavailable`, que aqui é `unknown`. Canais Wi-Fi, portas com link e
  clientes entram como fatos.

- `zigbee_routers`: os roteadores da malha Zigbee (dispositivos `Router` do
  `zigbee_devices_read`), com a disponibilidade do próprio Zigbee2MQTT. Algum
  offline → `attention` (`routers_offline`, com os nomes); todos online → `ok`;
  nenhum roteador lido ou disponibilidade desconhecida → `unknown`. Até o
  teste EVA-MCP-20261203-D as contagens ficavam dentro do componente `zigbee`
  e a Eva não as reconheceu como status do roteador.

- `collectors` (05/12/2026): a frescura de cada coletor que alimenta estas
  leituras, os incidentes de manutenção abertos e as operações de recuperação
  que aguardam o dono, lidos do livro de incidentes de `collector_recovery`
  (ver `collector-recovery.md`).

Os detalhes vêm de
`infrastructure_read view=zigbee_network`, a visão interna `zigbee_network` do
broker de diagnóstico. Ela não envia comando ao Zigbee2MQTT e não expõe
endereço de dispositivo.

## Implantação e verificação

O observador existente faz a consulta indexada do Recorder com conexão somente
leitura. Em caso de índice ausente, deadline ou fonte inacessível, a observação
permanece desconhecida. A consulta e o inventário fixo de timers rodam em
cadência limitada. O backup mantém o recibo privado e publica somente campos
aprovados de verificação em `.local-state/offsite-backup-evidence`, com o
diretório de propriedade do produtor. Recibos antigos sem impressão digital
podem estabelecer horários, mas não identificam a cópia restaurada.

Instale a rota e os módulos de leitura junto da cadeia MCP existente, sem
copiar os manifestos, permissões ou credenciais do Raspberry. Mudanças em
dependências seladas exigem atualização dos pins correspondentes, preservando
a identidade, o escopo e os recibos. Após a publicação dos arquivos, confira
a leitura do socket e, separadamente, atualize o catálogo no cliente Eva e
confirme a execução pelo recibo do servidor.
