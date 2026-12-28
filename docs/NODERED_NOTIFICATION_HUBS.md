# Hubs canônicos de notificação do Node-RED

[Português (principal)](NODERED_NOTIFICATION_HUBS.md) · [English](NODERED_NOTIFICATION_HUBS.en.md)

Os flows de negócio não chamam celulares, Alexa nem
`persistent_notification` diretamente. A fronteira de saída fica em três tabs
independentes e visualmente explícitos:

- `hub_notificacoes_moveis`;
- `hub_notificacoes_alexa`;
- `hub_notificacoes_persistentes_ha`.

Layout, texto e idioma seguem o [padrão de notificações](NOTIFICACOES_PADRAO.md):
o produtor envia texto simples em pt-BR (e `translations.en`), e os hubs móvel
e persistente aplicam o layout comum e escolhem o idioma de cada destinatário.

Os nomes públicos dos destinatários são papéis lógicos. A resolução para o
serviço ou dispositivo privado continua exclusivamente em `public_bindings`;
nenhum identificador privado novo é gravado em `flows.json`.

## Hub de notificações móveis

Entrada canônica: link call `notification_hub_mobile_in`.

| Campo | Obrigatório | Contrato |
| --- | --- | --- |
| `msg.payload` | sim | mensagem não vazia |
| `msg.notification.source` | sim | origem lógica não vazia |
| `msg.notification.recipients` | sim | lista explícita com `resident_primary`, `resident_secondary` ou ambos |
| `msg.notification.profile` | sim | `simple`, `actionable` ou `background_command` |
| `msg.notification.title` | não | título textual |
| `msg.notification.data` | não | metadata do Companion App preservada sem normalização destrutiva |
| `msg.notification.severity` | não | `critical`, `warning`, `resolved` ou `info` ([padrão](NOTIFICACOES_PADRAO.md)) |
| `msg.notification.translations` | não | `{ "en": { "title", "message" } }`; obrigatório em notificações novas |
| `msg.notification.test_mode` | não | desvia ao terminal dry-run |
| `msg.notification.delivery_under_test` | não | permite somente o smoke test de push já autorizado e identificado como `TESTE` |

O roteamento é fail-closed. Lista ausente, vazia, duplicada, com papel
desconhecido, `all`, `both` ou `broadcast` é rejeitada antes de qualquer
serviço. Não existe destinatário padrão. A rejeição produz
`notification_delivery.status = rejected`, status vermelho no node e o log
sanitizado `NOTIFICATION_HUB_REJECTED`; o conteúdo da mensagem não é incluído
no log.

Perfis:

- `simple`: preserva `mobile_primary/notify_3` ou
  `mobile_secondary/notify_2` e `queue: all`;
- `actionable`: preserva `notify_actionable`, inclusive `tag`, `actions`, URL,
  som, push, nível de interrupção e demais chaves em `notification.data`;
- `background_command`: aceita somente `request_location_update` e
  `clear_notification`, preservando `queue: first`.

Exemplos conceituais de Change Node antes do link call:

```text
msg.payload = "Mensagem"
msg.notification = {
  "source": "meu_fluxo",
  "recipients": ["resident_primary"],
  "profile": "simple",
  "title": "Título"
}
```

Troque a lista por `["resident_secondary"]` para o celular secundário. Para os
dois, a lista deve ser exatamente explícita:

```json
{"recipients":["resident_primary","resident_secondary"]}
```

Nunca omita `recipients` e nunca crie um fallback para todos.

## Hub de notificações Alexa

Entrada canônica: link call `notification_hub_alexa_in`.

| Campo | Obrigatório | Contrato |
| --- | --- | --- |
| `msg.payload` | sim | texto não vazio a anunciar |
| `msg.notification.source` | sim | origem lógica |
| `msg.notification.targets` | sim | lista explícita de targets lógicos |
| `msg.notification.mode` | sim | atualmente `announce` |
| `msg.notification.data` | não | opções adicionais repassadas ao binding atual |

O único target observado na auditoria foi `voice_assistant_primary`, que
preserva exatamente `public_bindings` com papel `mobile_primary` e ação
`notify`. Não há fallback para todas as Alexas. Um target ausente ou
desconhecido é rejeitado sem anúncio.

A origem `iluminacao_externa` usa a saída sem fila. Se a conexão cair, o
resultado da iluminação não será anunciado na volta. As demais origens mantêm
a fila. Confira as duas saídas com `node nodered/tools/test-notification-hubs.mjs`
e use apenas a simulação do hub para testar sem anunciar na casa.

A seção **Falar na Alexa** do painel Casa (`/painel-casa/inicio`) publica o evento
`alexa_text_announcement_requested` com o texto digitado. O adaptador visual no
próprio hub remove espaços das extremidades, limita o contrato a 255 caracteres
e fixa `source=chat_dashboard`, `mode=announce` e o único target permitido,
`voice_assistant_primary`. O dashboard não chama Alexa, `notify` nem
`media_player` diretamente.

```text
msg.payload = "Atenção: evento confirmado"
msg.notification = {
  "source": "meu_fluxo",
  "targets": ["voice_assistant_primary"],
  "mode": "announce"
}
```

## Hub de notificações persistentes do Home Assistant

Entrada canônica: link call `notification_hub_persistent_in`.

| Campo | Obrigatório | Contrato |
| --- | --- | --- |
| `msg.payload` | em `create` | mensagem não vazia |
| `msg.notification.source` | sim | origem lógica |
| `msg.notification.operation` | sim | `create` ou `dismiss` |
| `msg.notification.delivery` | sim | `queued` (`queue: all`) ou `immediate` (`queue: none`) |
| `msg.notification.notification_id` | sim | ID estável, também usado para atualização/substituição e remoção |
| `msg.notification.title` | em `create` | título não vazio |
| `msg.notification.severity` | não | como no hub móvel; no HA não vira marcador |
| `msg.notification.translations` | não | como no hub móvel |

Criar ou atualizar:

```text
msg.payload = "Detalhes do incidente"
msg.notification = {
  "source": "meu_fluxo",
  "operation": "create",
  "delivery": "queued",
  "notification_id": "meu_incidente_estavel",
  "title": "Título"
}
```

Remover usa o mesmo ID:

```text
msg.payload = ""
msg.notification = {
  "source": "meu_fluxo",
  "operation": "dismiss",
  "delivery": "queued",
  "notification_id": "meu_incidente_estavel"
}
```

### Resolvido não fica no Home Assistant

Regra do proprietário (22/11/2026): quando a condição que gerou uma notificação
persistente se resolve, a notificação é removida do Home Assistant. A resolução
faz `dismiss` do alerta original e **não** cria um aviso persistente de
"recuperado"; quando o aviso de retorno for útil, ele vai somente aos celulares
(e à Alexa, se habilitada). Nos monitores de infraestrutura (`monitoramento_vpn`,
`monitoramento_cofre`, `monitoramento_internet`, `monitoramento_zigbee`, `monitoramento_tuya`), o
contrato com `dismiss_id` é a resolução: o gate `Resolução? remove o alerta;
senão cria` envia ao hub somente o `dismiss`. `test-infrastructure-monitoring-flows.mjs`
falha se algum desses monitores voltar a criar persistente numa resolução.
O mesmo vale para `storage_health` (ID estável por condição; recuperação só remove),
`backup_git` (sucesso remove `git_backup_failure`) e `alertas_codex` (previsão e uso
com um ID cada; recuperação da previsão e uso de volta a `normal` removem).

Sem sinal de resolução, a regra do proprietário (23/11/2026) é expirar em 24 h: a aba
`expiracao_notificacoes` lê as persistentes do HA a cada 30 min
(`persistent_notification/get`) e remove pelo hub, uma a cada 2 s, as criadas há mais de
24 h com estes IDs: erro pontual de nó e falha interna do observador global
(`nodered_observabilidade_global_node_error_*`, `..._monitor_internal_error_*`), relé do
portão (`portao_garagem_rele_preso`), comando remoto e atualização bloqueada do veículo
(`vehicle_primary_remote_command_failed`, `vehicle_primary_refresh_blocked`) e avisos do
Codex sem recuperação (`codex_alert_cache_low`, `codex_alert_credits_low`,
`codex_alert_daily`, `codex_alert_test`). A lista é fechada em
`nodered/tools/functions/notification-expiry-select.js`;
`test-notification-expiry-flow.mjs` falha se algum desses IDs ganhar `dismiss` em outro
fluxo (então ele deve sair da expiração).

## Retorno, falha e confirmação móvel

O hub retorna ao link call com `msg.notification_delivery.status` igual a
`accepted`, `failed`, `rejected` ou `simulated`. O payload e o objeto
`notification` que existiam antes do adaptador são restaurados antes do
retorno, para preservar os contratos dos nós de confirmação e retry.

As actions móveis não mudaram. Tokens de confirmação, cancelamento, tags e
chaves de correlação continuam sendo construídos pelo fluxo de negócio e
repassados sem alteração pelo perfil `actionable`. O evento posterior
`mobile_app_notification_action` continua sendo consumido pelos mesmos nós e
com os mesmos tokens.

Falhas reais do serviço retornam ao tratamento local existente e publicam um
alerta sanitizado no observador global. Se a origem já for
`observabilidade_global`, o hub suprime a realimentação para impedir recursão.
Contratos inválidos não usam o observador móvel: são apenas rejeitados, de modo
que destinatário inválido jamais possa produzir outro push.

Durante a inicialização do HA, a resposta explícita
`HomeAssistantError: Service public_bindings.call not found.` permite até 12
novas tentativas, separadas por 5 s, no mesmo destinatário. Só essa resposta
prova que o serviço ainda não executou o efeito; timeout, desconexão e outros
erros não entram nesse retry. O orçamento do link call móvel é 180 s. O
observador ignora o erro intermediário conhecido, mas a exaustão continua no
tratamento normal de falha. A deduplicação do observador consulta o estado
mais recente no momento da admissão, inclusive para eventos intercalados.

Para testar sem push, execute `TESTE: serviço ausente → espera → dry-run` no
grupo de inicialização do hub móvel. Ele usa a normalização, decisão e espera
reais, terminando no gate seguro com `simulated: true` e `dispatched: false`.
O replay automatizado está em `test-notification-startup-replay.mjs`.

Os cinco monitores que antes chamavam o subflow legado de infraestrutura
preservam também seu gate comum: `title`, `message` e `id` precisam estar
presentes antes de qualquer ramificação. Se um deles faltar, mobile, Alexa,
criação persistente e dismiss são todos bloqueados e o descarte é registrado.
Depois desse gate, os dois destinatários móveis seguem por chamadas explícitas
e independentes, conservando o fan-out paralelo anterior.

## Inventário e equivalência da migração

A auditoria de base encontrou 44 nós de efeito direto: 14 para o papel móvel
primário, 8 para o secundário, 4 para Alexa, 12 `create` persistentes e 6
`dismiss` persistentes. Não existia um serviço móvel `all` nem um nó de
broadcast. Quatro avisos de negócio tinham duas saídas paralelas explícitas e
o antigo subflow compartilhado, também com duas saídas explícitas, era usado
por cinco chamadores. Portanto, havia nove rotas lógicas para os dois
residentes. As duas saídas do fluxo de chegadas não formam um broadcast: são
rotas simétricas e exclusivas, escolhidas conforme quem está chegando.

Cada linha abaixo preserva evento, destinatário, conteúdo, fila e metadata. Os
IDs antigos permanecem como Change Nodes adaptadores; o sufixo `__hub_call`
identifica a chamada ao hub.

| Fluxo | Evento / nós antigos | Antes | Depois / equivalência preservada |
| --- | --- | --- | --- |
| `garagem` | `gar_notify_relay_on` | HA persistente, ID `portao_garagem_rele_preso`, queued | adaptador de mesmo ID → hub HA `create/queued`; título e mensagem literais iguais |
| `iluminacao_externa` | `9d81b75a18d482f1` | Alexa no target atual | adaptador → hub Alexa `voice_assistant_primary`; `notify_text` igual |
| `iluminacao_externa` | `ext_send_recovery_mobile` | somente móvel primário, actionable | adaptador → hub móvel somente `resident_primary`; tag e actions `confirm_action`/`cancel_action` iguais |
| `alarme_casa` | `alarm_notify_alexa` | Alexa no target atual | adaptador → hub Alexa; `notify_text` igual |
| `resfriamento_raspberry_pi` | início: `349bc...`, `rpi_emergency_cooling_push_primary`, `rpi_emergency_cooling_alexa_primary` | HA persistente immediate + somente móvel primário + Alexa | celular primário + hub HA; anúncio Alexa desativado na configuração atual |
| `resfriamento_raspberry_pi` | normalização `a240a...` | HA persistente immediate | somente móvel primário (o alerta de emergência é removido por `5dd0...`); snapshot/fallback iguais |
| `resfriamento_raspberry_pi` | falha `ab4f...` | HA persistente immediate | hub HA `create/immediate`; tentativas, razão, temperatura e ID iguais |
| `resfriamento_raspberry_pi` | `5dd0...`, `36968...`, `4b48...` | três dismiss immediate | hub HA `dismiss/immediate`; os três IDs permanecem iguais |
| `storage_health` | `storage_notify`, `storage_notify_secondary`, `storage_notify_persistent` | ambos os celulares + HA persistente queued | celular primário + hub HA com ID estável (`raspberry_storage_alert` ou `raspberry_storage_collection`); a recuperação só faz dismiss; celular secundário desativado |
| `localizacao_pessoas` | `564fd...` | comando `request_location_update` somente ao primário, queue first | hub móvel `background_command`, somente `resident_primary`, queue first |
| `localizacao_pessoas` | `e0b7...` | comando `request_location_update` somente ao secundário, queue first | hub móvel `background_command`, somente `resident_secondary`, queue first |
| `contexto_vehicle_primary` | refresh manual bloqueado | HA persistente immediate | hub HA `create/immediate`; objeto `notification` e ID iguais |
| `contexto_vehicle_primary` | falha de refresh | somente móvel primário + HA persistente queued | hubs móvel/HA independentes; `alert.title`, `alert.message` e ID iguais |
| `contexto_vehicle_primary` | falha de comando remoto | móvel primário + HA persistente queued | ambos os celulares para climatização, móvel primário nos demais comandos; preserva o diagnóstico e a notificação persistente existente |
| `contexto_vehicle_primary` | confirmação final de partida ou desligamento remotos pelo Bluelink | ambos os celulares | aviso móvel deduplicado após confirmação do provedor, sem aviso persistente |
| `contexto_vehicle_primary` | recuperação de refresh | dismiss queued | hub HA `dismiss/queued`; ID igual |
| `iluminacao_seguranca` | refletor ligado | ambos os celulares | duas chamadas explícitas, uma por papel; texto de produção/TESTE igual |
| `iluminacao_seguranca` | refletor indisponível | ambos os celulares | duas chamadas explícitas, uma por papel; motivo e título iguais |
| `alarme_desarme_chegada` | confirmação de chegada | ambos os celulares, actionable | duas chamadas explícitas; tag, actions, títulos e correlação iguais |
| `recuperacao_rtx` | endpoint recuperado | dismiss persistente queued | hub HA `dismiss/queued`; somente se o incidente global foi aberto, uma vez por recuperação, com o mesmo ID |
| `alertas_codex` | alerta aceito | somente móvel primário + HA persistente queued | hubs móvel/HA; previsão e uso usam um ID por condição (`codex_alert_forecast`, `codex_alert_usage`); a recuperação da previsão e o nível de uso voltando a `normal` só fazem dismiss; ack, retry e cooldown iguais |
| `backup_git` | falha final | somente móvel primário + HA persistente queued | hubs móvel/HA; ID `git_backup_failure`, ack e retry iguais; um backup bem-sucedido faz dismiss desse ID |
| `notificacoes_chegadas_residentes` | `resident_secondary` se aproxima | somente móvel primário, actionable e time-sensitive | hub móvel somente `resident_primary`; tag, som, interruption level, dedupe e mensagem iguais |
| `notificacoes_chegadas_residentes` | `resident_primary` se aproxima | somente móvel secundário, actionable e time-sensitive | hub móvel somente `resident_secondary`; tag, som, interruption level, dedupe e mensagem iguais |
| `notificacoes_chegadas_residentes` | smoke test solicitado | somente móvel secundário | hub móvel somente `resident_secondary`, com `delivery_under_test` e conteúdo `TESTE`; nunca inclui o primário |
| `monitoramento_vpn` | queda/retorno confirmados | ambos + Alexa + HA persistente; dismiss na recuperação | celular primário; HA persistente na queda e somente dismiss na recuperação; secundário e Alexa desativados |
| `monitoramento_cofre` | falha confirmada, bloqueio, rotação com falha e retorno | (novo em 05/12/2026) | celular primário; HA persistente na falha e somente dismiss no retorno; secundário e Alexa desativados |
| `monitoramento_internet` | queda confirmada | ambos + Alexa + HA persistente | ambos os celulares + HA persistente; Alexa desativada |
| `monitoramento_internet` | recuperação confirmada | ambos + Alexa + HA persistente + dismiss anterior | ambos os celulares + somente dismiss do alerta de queda; Alexa desativada |
| `monitoramento_zigbee` | queda/retorno/lembrete | ambos + Alexa + HA persistente; dismiss quando informado | celular primário; HA persistente na queda/lembrete e somente dismiss no retorno; secundário e Alexa desativados |
| `monitoramento_tuya` | queda/retorno/lembrete | ambos + Alexa + HA persistente; dismiss quando informado | celular primário; HA persistente na queda/lembrete e somente dismiss no retorno; secundário e Alexa desativados |
| `observabilidade_global` | incidente confirmado | somente móvel primário + HA persistente queued | hubs móvel/HA; smoke test, ack, fila e supressão de recursão preservados |
| `aviso_semanal_baterias` | domingo 10:00, algo abaixo de 25% ou sem leitura | (novo em 11/12/2026) | somente móvel primário, `simple`; um aviso por semana ISO; nada a conferir não envia push; TESTE termina no dry-run do hub |

## Histórico privado de notificações — 7 dias

Cada saída bem-sucedida de serviço nos três hubs também grava uma linha JSONL
em `nodered/notification-history/<canal>/<AAAA-MM-DDTHH>.jsonl` (hora UTC).
O diretório é privado, persistente no volume `/data` e ignorado pelo Git.
Não depende do Recorder nem altera a retenção do Home Assistant.

Cada registro contém `accepted_at`, `source` (fluxo de origem), `channel`,
destinatário/target lógico, operação, perfil, título, mensagem, `data`,
`notification_id`, correlação `_msgid` e indicação de teste real de entrega.
Esse formato permite filtrar e reproduzir incidentes sem recuperar o contexto
inteiro da automação. O conteúdo pode conter dados residenciais: exportações
devem permanecer privadas e ser sanitizadas antes de compartilhar.

`status: accepted` significa que a chamada retornou sem erro, não que o celular
exibiu a mensagem, a Alexa falou ou alguém leu. Em um par de celulares há uma
linha por aceite individual, inclusive se a outra chamada falhar. Rejeições,
erros e chamadas ainda na fila não viram envios aceitos. Comandos de background
e remoções de notificações persistentes são registrados com seu perfil/operação;
podem ser excluídos na análise. Não existe reconstrução retroativa de envios.

O grupo de histórico em cada hub dispara a limpeza no início do fluxo e a cada
5 minutos. A retenção é **7 × 24 horas**: buckets antigos são removidos e o
bucket de fronteira é filtrado pelo timestamp de cada linha, preservando o
instante exato do corte. Um registro vencido pode permanecer até o próximo ciclo
(até 5 minutos enquanto o Node-RED está funcionando); após parada, a limpeza
retoma no startup. O purge não toca o arquivo da hora atual. JSON inválido no
bucket de fronteira preserva o arquivo e sinaliza falha ao observador global.
Falhas de escrita também seguem o catch global do tab, com deduplicação existente.
O aceite ao chamador não aguarda o arquivo, evitando reenviar uma notificação
já aceita por causa de falha de armazenamento. Há uma pequena janela de perda
entre o aceite externo e a escrita local em caso de encerramento abrupto.

Teste manual: em cada hub, acione `TESTE: registro sem escrita`. Ele passa pelo
mesmo serializador e termina em `simulated: true`, `dispatched: false`, sem
escrever no histórico, enviar notificações ou limpar dados reais. Os testes
automatizados de retenção usam exclusivamente diretórios temporários sintéticos:

```bash
node nodered/tools/test-notification-history.mjs
```

Para consultar localmente, use um leitor JSONL nos arquivos do canal desejado e
filtre por `source`, `correlation_id` ou `accepted_at`. O histórico não é publicado
em endpoint HTTP nem no Registro de atividades do Home Assistant.

## Reconciliação das escolhas de entrega

A coluna final da matriz acima representa a configuração atual; a coluna de
origem preserva a comparação histórica da migração. O gerador mantém
explicitamente os canais desativados e os testes rejeitam sua reintrodução.
O pedido de confirmação de recovery da iluminação externa termina no celular,
sem anúncio Alexa adicional; o cancelamento pendente continua chegando ao
trigger por ligação direta. Ajustes feitos no editor devem ser refletidos na
fonte geradora e nos contratos antes da próxima regeneração.

## Falhas e ações necessárias nos fluxos operacionais

`atualizacoes_diarias`, `revisao_documental_semanal` e
`guardiao_memoria_host` usam o observador central, que encaminha alertas ao
hub persistente do Home Assistant e exclusivamente a `resident_primary` pelo
hub móvel. Conclusões bem-sucedidas e intervenções normais não geram avisos.

- **Atualizações:** falhas de execução, inclusive saída não zero das pontes,
  seguem o observador de erros. Decisões canônicas de auditoria HACS,
  classificação de fonte desconhecida, firmware com automação explicitamente
  desabilitada e dependência bloqueada
  geram um aviso por item/versão. A observação de um item já atualizado remove
  seu aviso persistente, sem push de recuperação. A confirmação de atualização
  de uma dependência também encerra sua pendência. Firmware usa automação ligada
  por padrão; essa decisão encerra um pedido antigo de aprovação, sem declarar
  a instalação concluída. Erros reais de instalação continuam observáveis.
- **Revisão semanal:** `falha`, `indisponível`, o estado nativo `unavailable` e
  worker `parado` abrem um incidente. `unknown` não confirma recuperação.
  Estados conhecidos de funcionamento encerram o incidente sem push.
- **Memória:** falhas e limpeza parcial continuam no observador de erros.
  `pressure_no_safe_duplicate`, `pressure_no_safe_candidate` e
  `candidate_active` exigem intervenção e abrem um único incidente persistente.
  Espera por observação ou cooldown permanece silenciosa. Estado saudável ou
  recuperação encerra o aviso sem push.

As decisões continuam nos canvases de origem. O grupo **NOTIFICAÇÕES** adapta
essas decisões e mantém o lifecycle em contexto persistente; polling e restart
não reenviam o mesmo incidente. Testes usam contexto separado. As novas saídas
convergem em `global_observer_alert_to_dispatch_in`, passam pelo gate final e
terminam em `global_observer_dry_run_terminal` quando `test_mode` estiver ativo.

Para testar, use **TESTE 0: reset dos avisos**, execute o inventário sintético
ou **TESTE: pressão sem ação segura**, repita o cenário e depois execute a
recuperação/estado saudável. Confira `simulated: true` e `dispatched: false` no
terminal global. Não há execução de updates, comandos de host ou envio real
nesses testes. `test-operational-alerts.mjs` cobre as duas rotas de entrega,
repetição, restart, recuperação e silêncio; a regeneração aditiva fica em
`install-operational-alerts.mjs`, chamada pelo gerador do observador global.

## Testes e manutenção

Os três tabs têm controles manuais `test_mode` que atravessam o mesmo
validador e terminam em `simulated: true`, `dispatched: false`. Eles nunca
devem ser usados para produzir uma notificação real. Os dois smoke tests reais
preexistentes continuam isolados e exigem `delivery_under_test`.

Os portões de TESTE dos hubs móvel e Alexa usam
`notification.test_mode = true and $not(notification.delivery_under_test = true)`.
Em JSONata, qualquer comparação com campo ausente responde falso, e a forma
anterior (`delivery_under_test != true`) mandava ao celular o TESTE sem a flag.
Em 11/12/2026 isso fez o TESTE do aviso semanal de baterias chegar ao celular
do responsável. `test-notification-hubs.mjs` agora avalia os três portões com
JSONata real: ausente ou `false` dá dry-run, `true` dá teste real explícito.

Comandos estáticos:

```bash
npm --prefix nodered run flows:update-notification-hubs
npm --prefix nodered run flows:test-notification-hubs
npm --prefix nodered run flows:validate
npm --prefix nodered run flows:validate-layout
```

Os geradores que ainda montam uma representação intermediária legada aplicam
`installNotificationHubs()` antes de gravar o arquivo. O validador bloqueia
qualquer `public_bindings.call` com ação `notify*` fora dos hubs móvel/Alexa e
qualquer `persistent_notification.*` fora do hub persistente.

As abas de internet, Zigbee e Tuya só se regeneram pela cadeia canônica
`npm --prefix nodered run flows:update-infrastructure`. Os instaladores de cada
aba recusam rodar sozinhos: até 27/11/2026, rodar só o da Tuya apagava cerca de
180 nós de produção (rotas e fios dos hubs criados por passos posteriores).
A cadeia usa `routeLikeApproved()`: mantém cada par "Encurtar/Continuar" já
aprovado cuja ligação direta continua existindo, não cria par para ligação que
a produção já desenha direta e só roteia ligações novas. `reconcileGeneratedFlows()`
também ignora diferenças apenas de ordem de chaves (regras, estilos). Com o
gerador inalterado, o resultado é byte a byte igual ao `flows.json`, e
`test-infrastructure-monitoring-flows.mjs` exige isso.

As notificações nativas do Home Assistant usam uma
[macro gerada pelo mesmo mapa de idiomas](NOTIFICACOES_PADRAO.md#idioma-de-cada-destinatário).
O watchdog fica em `homeassistant/packages/nodered_flow_health.yaml` e mantém
a capacidade de alertar mesmo com o Node-RED fora do ar.

## Horários canônicos e limites de latência

O campo interno opcional `msg._notification_timing` atravessa os adaptadores de
pedido e os hubs. Seu contrato fechado tem exatamente `version: 1`,
`source_observed_at`, `source_time_kind`, `first_detected_at` e
`policy_decided_at`. Horários são ISO UTC ou nulos. `source_time_kind` distingue
`producer_occurrence`, `producer_observation` e `unknown`: o horário da
observação não estabelece quando a condição começou no equipamento.

O [adaptador puro compartilhado](../nodered/tools/notification-timing.mjs) é
incorporado pelos geradores aos Function nodes, sem módulos extras no runtime.
Ele valida somente a estrutura e a ordem dos relógios. Cada registro JSONL e
recibo do hub contém `timing` com estado `observed`, `partial`, `unknown` ou
`clock_conflict`, motivo e os intervalos numéricos `source_to_detection_ms`,
`detection_to_decision_ms` e `decision_to_accept_ms`. Horários ausentes mantêm
intervalos nulos; dados inválidos não são copiados e não impedem a entrega.
Conflito de ordem preserva os horários válidos, mas mantém os intervalos nulos.
Não interpretar um relógio civil ordenado como prova de ausência de ajuste do
relógio; os valores não são durações monotônicas.

`accepted_at` continua marcando o retorno da chamada ao Home Assistant. Não
comprova chegada ao celular/Alexa, leitura humana ou execução da Eva. A medição
do sender Events é outra etapa e não deve ser somada a estes números para
inventar uma latência ponta a ponta. Registros antigos permanecem intactos,
sem horários retroativos. Não há alteração de destinatários, comandos, filas,
políticas de confirmação, deduplicação ou retry.

Para testes sem efeito, use os controles existentes de falha, confirmação,
saudável e reset de `observacao_host`; o terminal global registra também o
metadado de horário. O relógio sintético pode avançar além do relógio real:
nesse caso `clock_conflict` e durações nulas são o resultado esperado. Nos
três hubs, `TESTE: registro sem escrita` atravessa o serializador até seu
terminal dry-run; sem metadado, o resultado esperado é `unknown`. O replay
MCP revisado fornece horários sintéticos e um identificador opaco aos mesmos
injects de histórico. O terminal emite `NOTIFICATION_HISTORY_TIMING_DRY_RUN`
para correlação, sem arquivo ou contexto persistente de teste. Esse replay
consumido não autoriza sua repetição. Não usar o smoke test de push real para
validar estes metadados.

```bash
node nodered/tools/test-notification-timing.mjs
node nodered/tools/test-notification-history.mjs
```

O [aceite sanitizado](../scripts/raspberry-mcp/notification-timing.acceptance.json)
registra aplicação, reversão e reaplicação pelo MCP, com sete etapas do replay
do host em cada fase e três terminais de histórico nas fases com instrumentação.
Esses resultados provam o caminho sintético e a versão carregada. Medições
de incidentes reais e cobertura completa de 24 horas exigem ciclos naturais.
