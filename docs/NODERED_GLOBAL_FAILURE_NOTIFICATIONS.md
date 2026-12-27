# Notificações globais de falha do Node-RED

[Português (principal)](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md) · [English](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.en.md)

O tab `observabilidade_global` centraliza falhas de todas as abas funcionais do
Node-RED. Cada incidente de produção chama o hub móvel somente para
`resident_primary` e o hub persistente com um ID estável. Os detalhes de
`mobile_primary/notify_3` e `persistent_notification.create` ficam restritos
aos [hubs canônicos](NODERED_NOTIFICATION_HUBS.md).

## Cobertura

O gerador `nodered/tools/install-global-flow-observer.mjs` acrescenta a cada
aba um grupo isolado com:

1. `catch` de todos os erros, inclusive os já tratados localmente;
2. `status` de todos os nós da aba;
3. identificação do tab de origem;
4. `link out` nomeado para o monitor central.

Erros emitidos com `node.error` alertam imediatamente. A mesma assinatura é
silenciada por seis horas para evitar tempestade. Para nós do Home Assistant e
MQTT, erros individuais também são suprimidos enquanto a conexão compartilhada
está indisponível e por 90 segundos depois da reconexão. Assim, as leituras de
startup de várias abas não produzem uma rajada para o mesmo restart. A
[retomada compartilhada](NODERED_STARTUP_RECOVERY.md) também mantém esses erros
transitórios suprimidos enquanto internet/VPN ainda não estabilizaram; erros de
autenticação continuam imediatos; erros de
funções não relacionados continuam alertando imediatamente. Somente textos
explícitos de conexão perdida, indisponibilidade ou reconexão pendente podem
abrir um incidente compartilhado; cor vermelha, condição de domínio e erro de
uma chamada de serviço não significam que a conexão inteira caiu. Status de
entidades como `offline : <horário>` ou `unavailable : <horário>` também não
comprovam queda, mesmo quando aparecem em vários nós. O adaptador aceita o
contrato explícito de conexão, incluindo `home-assistant.status.disconnected`
e `home-assistant.status.error`. Ao carregar a política, remove apenas essas
evidências antigas de estados de entidades, preservando falhas reais e MQTT;
a avaliação normal encerra o incidente que perdeu corroboração. Uma chamada HA
com `NoConnectionError`, `Connection lost` ou o envelope websocket de resultado
com código 3 e mensagem `Connection lost` também alimenta essa confirmação,
mesmo quando chega antes do status de desconexão. Timeout genérico e falha de
serviço não bastam. O timeout do refresh e da releitura de cache do veículo
pertence ao lifecycle dele, que tenta de novo, avisa uma vez e remove o aviso
quando chega telemetria nova; o observador não o duplica. Um
fluxo que é dono do aviso de um nó declara o ID em `msg._observer_owned`; os
demais nós continuam alertáveis. Chamadores gerados dos hubs, identificados pelo contrato de
notificação, compartilham a carência do HA para evitar cascata enquanto a fila
aguarda reconexão; um link call comum continua alertável. O refresh do veículo
preserva evidência e deadlines nessa desconexão, sem ativar bypass, criar falha
da API do provedor ou duplicar o erro no tratador. Status de
indisponibilidade do DuloNode continuam considerando também erro e timeout. A
condição precisa permanecer por um minuto antes do push, mas somente quando a
internet canônica está confirmada `online`. Em `offline`, `recovering`,
`checking` ou `unknown`, o status do DuloNode é consequência ou diagnóstico da
dependência externa e não abre um segundo incidente. Status visuais de
funções de domínio não abrem alerta global, pois seus incidentes já pertencem
ao monitor específico. A queda compartilhada do Home Assistant exige
corroboração simultânea de pelo menos dois nós; um único nó com domínio ou
entidade indisponível não representa o servidor inteiro. Conexões do Home
Assistant e MQTT são agregadas, evitando um push para cada nó quando a
dependência compartilhada cai. O primeiro sinal explícito de conexão
restabelecida encerra todas as fontes da mesma conexão compartilhada e libera
o alerta do próximo incidente após a carência de reconexão. O adaptador também
reconhece as chaves nativas `home-assistant.status.connected` e
`home-assistant.status.running`, emitidas sem tradução pela integração.
`connecting`, sucesso de serviço e valores de entidades não comprovam recuperação. Se o incidente já
havia sido notificado, o monitor remove silenciosamente a notificação
persistente correspondente, sem gerar um push adicional de recuperação.

O monitor não inclui o próprio tab na captura universal. A falha do nó que
envia o push ou cria a notificação persistente possui um `catch` específico que
apenas registra o problema, sem realimentar o canal e criar recursão. Cada
notificação persistente usa um identificador estável por incidente, de modo que
uma repetição atualiza o alerta existente em vez de criar cópias.

Os três nós centrais do próprio monitor — classificação, confirmação temporal e
separação de efeitos — possuem um `catch` interno dedicado. Esse caminho ignora
o processador que falhou, aplica deduplicação de seis horas e chama diretamente
os dois canais de entrega. O manipulador interno e os terminais de log ficam
fora do seu próprio escopo para impedir realimentação recursiva.

Quando o hub móvel falha durante uma queda de internet já confirmada ou ainda
em recuperação, a falha continua registrada no histórico privado e retorna ao
chamador, mas não gera outro push nem outra notificação persistente sobre o
próprio canal. Estados `unknown` e `checking` não são tratados como confirmação
de queda e preservam o alerta de entrega.

## Disponibilidade do conector Alexa

O tab `hub_notificacoes_alexa` consulta a disponibilidade de
`voice_assistant_primary` a cada 60 s, mesmo quando nenhum fluxo solicita um
anúncio. Uma leitura bem-sucedida da lista de serviços do Home Assistant
permite conferir a ação exata configurada no binding privado. Quando a ação
corresponde a um `media_player` identificável, o monitor também usa a
disponibilidade informada pela entidade. A sondagem é passiva. Uma leitura
inconclusiva fica como diagnóstico e não confirma queda nem recuperação.

Duas observações consecutivas com o mesmo motivo de indisponibilidade
confirmam o incidente `alexa_connector_unavailable`. O observador registra o
motivo, encaminha um push ao proprietário e cria uma notificação persistente
no Home Assistant. O estado do incidente é persistente e evita repetir o push
a cada consulta ou redeploy. Uma nova observação saudável remove o aviso
existente sem outro push. O MCP pode consultar o aviso pelo
[`ha_notifications`](raspberry-mcp/reference/notifications.md) e a assinatura
[Events](raspberry-mcp/reference/events-and-host-observation.md) existente
pode encaminhar as revisões do aviso.

Falhas reportadas ao executar a ação Alexa também passam pelo observador com
orientação para verificar o conector. O recibo `accepted` registra que a ação
voltou sem erro no Home Assistant. A confirmação da fala no aparelho exige
observação separada.

No grupo de teste do hub Alexa, faça o reset e injete o mesmo cenário de
indisponibilidade duas vezes. Confira um único incidente no terminal do
observador. Repita a falha para verificar a deduplicação. Injete uma leitura
inconclusiva para verificar que o incidente permanece aberto e depois injete a
recuperação para conferir a remoção simulada. Os resultados têm
`simulated: true` e `dispatched: false`.

## Público do alerta

Cada alerta tem um público: o proprietário (painel do Home Assistant e celular)
ou somente a Eva (fila privada lida pelo MCP, sem nada no Home Assistant). A
regra vale para todo alerta novo ou alterado:

| Situação | Público |
| --- | --- |
| Falha de software que a Eva corrige pelo MCP (tarefa Codex ou ferramenta de manutenção), sem ação do proprietário e sem função da casa perdida | Somente a Eva |
| Exige ação do proprietário: conta, senha, 2FA, energia, troca física, compra ou decisão | Proprietário |
| Importante para entender o que acontece na casa: dispositivo, segurança, presença, energia, internet, função perdida | Proprietário |
| Dúvida | Proprietário |
| Alerta da Eva ainda ativo 24 h depois | Proprietário, com a frase de escalonamento |

O monitor aplica a regra em `global_observer_error_alert`:

1. O produtor declara `observer_alert.audience` (`"eva"` ou `"owner"`);
   qualquer outro valor é recusado.
2. Sem declaração, um alerta com diagnóstico do produtor (`title` e
   `message`) é do proprietário.
3. Sem diagnóstico, um erro de execução de código (classe `erro de execução`)
   numa aba técnica é da Eva. As abas técnicas são `daily_host_updates_tab`,
   `host_memory_guardian_tab`, `local_ai_rtx_recovery_tab`,
   `weekly_docs_review_tab`, `codex_alertas_tab`, `storage_health_tab`,
   `recorder_retention_tab` e `git_backup_tab`. Interrupção, timeout e
   indisponibilidade seguem o caminho do proprietário, que já conhece a
   janela de manutenção.
4. Exceção escolhida pelo proprietário em 23/12/2026: um erro de execução sem
   diagnóstico em `daily_host_updates_tab` vai para a Eva e também cria um
   aviso no painel do Home Assistant, sem push no celular. O aviso
   “Atualização diária: erro técnico” sai em pt-BR e en, sem IDs internos, e
   não é retido na janela de manutenção. Se o erro ainda ocorrer 24 h depois,
   segue o escalonamento normal, com push e painel. Confira a função de
   alerta implantada antes de contar com essa rota.
5. O restante é do proprietário.

Um alerta da Eva usa o papel privado `nodered_technical_fault`: sem push, sem
notificação persistente e com aba, nó, classe e início no texto. Cada lembrete
gera uma revisão nova na fila. Depois que a falha chega ao proprietário, o aviso da Eva
é renovado no máximo uma vez por intervalo de lembrete. O aviso sai da fila sozinho quando nenhuma falha
técnica se repete durante a retenção de erros (7 dias por padrão), com até
quatro dias de margem para o maior intervalo de lembrete permitido. A própria fila
confere a data do último aviso, então uma queda que perca o registro do erro não
antecipa a retirada. Se a falha voltar depois, é um incidente novo. A retirada
significa “não se repetiu”, não “foi corrigido”: a causa continua no
histórico privado. Se o mesmo erro ainda ocorrer 24 h depois do
primeiro registro, o lembrete segue para o proprietário pelos dois canais. Na
atualização noturna, a etapa Codex CLI com serviços prontos, os modelos do
Codex e a exposição de entidades para a Eva declaram `audience: "eva"`; Core,
containers, DietPi e as demais etapas continuam com o proprietário. Erros do
iCloud (`ICLOUD_SERVICE_NOT_ACTIVATED`) exigem a conta do proprietário e ficam
com ele.

Para pedir algo à Eva fora de um alerta, publique um aviso na fila privada
([avisos operacionais privados](raspberry-mcp/reference/notifications.md#avisos-operacionais-privados));
nunca crie uma notificação persistente do Home Assistant para ela.

## Histórico detalhado das causas

O histórico privado em `/data/failure-history/`, dentro do Node-RED, é a fonte de diagnóstico das
novas falhas. Cada erro recebido por catch gera uma linha JSONL antes dos gates
de notificação, inclusive duplicatas e erros suprimidos durante a retomada.
Erros internos do monitor e da entrega também entram nesse registro. Alertas de
domínio e indisponibilidades confirmadas são registrados na entrada do dispatch;
a entrega do mesmo erro não cria uma segunda cópia.

Cada registro preserva horário, origem, ID de correlação, mensagem completa até
o limite estrutural, código, stack trace e causas encadeadas, quando fornecidos
pelo produtor. `reason`, `status`, `request_id`, `exit_code`, `signal`, `stdout`
e `stderr` são preservados quando presentes no retorno ou no contrato explícito
`msg.observer_diagnostic`. Status confirmados incluem os textos originais dos
nós que corroboraram a indisponibilidade. O resumo enviado ao celular continua
separado do diagnóstico.

O adaptador remove padrões de credenciais dos textos e não serializa o `msg`
inteiro. Campos individuais têm limite de 20.000 caracteres e cadeias de causa
têm limite de oito níveis; `truncated_fields` declara qualquer corte. Campos que
o produtor não informou ficam ausentes ou `null`, sem inventar causa. Registros
antigos que já perderam detalhes não podem ser reconstruídos por esta mudança.

O diretório tem permissão `0700` e está fora do Git. Arquivos por hora são
anexados pelo nó File, independentemente do flush do contexto, e permanecem
após restart. A política visual `error_retention_days` controla a retenção
(sete dias por padrão, limites de 1–30 dias); a limpeza diária opera somente
sobre os arquivos vencidos. O histórico contém dados operacionais privados e
não deve ser copiado para documentação ou memória pública.

Os testes manuais existentes também percorrem o gravador, mas terminam em
`global_observer_diagnostic_dry`, sem arquivo ou notificação de produção. Use
reset → erro (repita para testar dedupe) → indisponibilidade → avaliação e
confira o registro simulado. Falha no gravador ou na limpeza segue ao log do
runtime com os marcadores `NODERED_FAILURE_HISTORY_WRITE_FAILED` ou
`NODERED_FAILURE_HISTORY_PURGE_FAILED`, sem recursão. Quando houver investigação,
filtre os arquivos JSONL por `recorded_at`, `source_id` ou `incident_key`.

`test-failure-diagnostics.mjs` cobre causas encadeadas, credenciais, truncamento
explícito, erros suprimidos, duplicatas, status, domínio, dry-run, leitura após
restart e retenção. A serialização permanece em um adaptador próprio para
manter a política de notificação independente do armazenamento.

A fonte `FONTE: entradas do Home Assistant` encaminha erros e status de conexão
ao classificador central, com a mesma confirmação, recuperação e dedupe dos
demais consumidores HA. `NoConnectionError` nessa consulta não representa
falha interna do monitor. Erros de API sem evidência de desconexão continuam
alertáveis; falhas nos classificadores preservam a rota interna sem recursão.

## Janela de manutenção pesada

Etapas noturnas de I/O pesado no cartão SD (`offsite-backup`, `dietpi`,
`home-assistant-core`, `containers`, `codex-cli` e `repository-dependency`)
são contexto para o observador, não veredito. O grupo
`global_observer_maintenance_group` lê, somente leitura, os marcadores
`-requested`/`-processing` e a linha `-result` (`status=running`,
`started_at`, `finished_at`) publicados pela ponte do host e classifica a
janela a cada 30 s. A janela fica ativa enquanto há etapa pesada solicitada ou
em execução e durante a carência após a última conclusão.

O gate `global_observer_maintenance_gate`, antes de
`global_observer_dispatch_guard`, aplica a janela somente ao push do celular:

- `domain_alert`, `action_required`, indisponibilidade confirmada,
  `vpn_unavailable` e `weekly_docs_worker_unavailable` continuam no histórico e
  na notificação persistente do HA imediatamente; o push fica retido. Se a
  recuperação (ou `dismiss`) do mesmo incidente chegar dentro da janela, o push
  é cancelado; caso contrário, sai uma única vez ao fim da janela. Só o texto do
  Home Assistant explica que o push foi retido durante a manutenção.
- `node_error` transitório (`timeout`, `interrupção` — ponte encerrada por
  `SIGTERM`/`SIGKILL` — ou `indisponibilidade`) sem diagnóstico próprio do
  produtor fica só no HA e no histórico; o dedupe não consome o lembrete, então
  a mesma falha repetida depois da janela avisa imediatamente.
- Falha de etapa do `atualizacoes_diarias` com prontidão dos serviços
  principais `ok` não é urgente: o produtor marca `push_timing=morning`, a
  notificação persistente do HA sai na hora e, entre o início do silêncio
  (22 h) e o horário matinal (7 h), o push espera até esse horário e sai uma
  única vez. Só o texto do Home Assistant explica a retenção. Prontidão degradada, não
  confirmada ou ausente continua com push imediato, assim como a mesma falha
  fora do silêncio.
- Demais falhas com diagnóstico do produtor, erro não transitório, outros tipos
  e a audiência privada da Eva não mudam.

Fail-open: fatos ilegíveis, fatos mais antigos que o limite, política ausente
ou janela acima da duração máxima liberam os pushes. Parâmetros visuais no
próprio grupo: carência 10 min [0..60], duração máxima 180 min [30..360] e
validade dos fatos 120 s [60..600], início do silêncio 22 h [18..23] e push
matinal 7 h [5..11]. Teste manual: M1 reset → M2 etapa em curso → M3 alerta
(dry-run retido) → M4 fim da janela (dry-run liberado); com M5 entre M3 e M4
nada é liberado. M1 → M6 (falha não urgente: só HA) → M7 (manhã sintética:
push em dry-run). O replay automatizado da madrugada de
03/12/2026 fica em `nodered/tools/test-maintenance-window-observer.mjs`.

## Auditoria de cobertura

O validador exige, para cada tab funcional, um `catch` universal com erros já
tratados incluídos e um `status` universal, ambos ligados ao monitor central.
Isso cobre exceções e `node.error`, falhas reportadas pelos nós, timeout e os
estados explícitos de indisponibilidade do Home Assistant, MQTT e DuloNode.
Também são validados separadamente os dois canais de entrega e o caminho interno
do próprio monitor. A queda completa do runtime continua coberta pelo watchdog
nativo no Home Assistant, pois um Node-RED parado não consegue observar a si
mesmo.

Nós de configuração sem execução própria não emitem erro ou status diretamente;
suas falhas aparecem nos nós consumidores observados. Condições de domínio que
não geram erro nem status precisam continuar sendo modeladas pelos monitores
funcionais específicos, para não transformar estados legítimos em falsos
incidentes globais.

## Indisponibilidade dos runtimes

As chamadas ao Home Assistant usam `queue: all`. Se a conexão local com o HA
cair, o Node-RED conserva a chamada e tenta entregá-la quando a conexão voltar.
Não existe push via Home Assistant enquanto o próprio Home Assistant está fora
do ar.

O Node-RED publica `online`/`offline` retained em `nodered/status` usando birth,
close e LWT do MQTT. O package nativo
`homeassistant/packages/nodered_flow_health.yaml` observa esse tópico fora do
Node-RED. Após 90 segundos offline, o Home Assistant cria uma notificação
persistente e envia push ao `resident_primary`; no retorno, encerra o incidente
e envia a recuperação. Um deploy curto não abre incidente.

Se Node-RED e Home Assistant estiverem indisponíveis ao mesmo tempo, nenhum dos
dois pode produzir um push naquele instante. Quando o HA voltar enquanto o LWT
retained ainda estiver `offline`, ele detecta e alerta. Se ambos voltarem antes
de qualquer observador externo registrar a queda, o intervalo não pode ser
reconstruído com garantia; monitoramento fora do host é necessário para cobrir
esse caso extremo.

## Testes

No tab `observabilidade_global`:

1. use `TESTE 1: reset`;
2. use `TESTE 2: erro de nó` e confira o terminal dry-run;
3. use `TESTE 3: indisponível`;
4. use `TESTE 4: avaliar após 1 min` e confira o terminal dry-run;
5. opcionalmente, use `TESTE 5: enviar push real` para o smoke test do canal
   central quando for necessária confirmação ponta a ponta.

Os quatro primeiros passos nunca chamam o Home Assistant. O quinto é a exceção
explícita `notification_delivery_under_test`: envia um único push com `TESTE`
no título e na mensagem, sem executar qualquer outro efeito residencial. O log
`NODERED_GLOBAL_NOTIFICATION_ACCEPTED ... delivery_test=true` confirma que o
Home Assistant aceitou a chamada; a confirmação visual no celular valida a
última milha. O smoke test não cria uma notificação persistente. Esse teste não
é requisito para deploy, commit ou push de alterações Node-RED que não
modifiquem materialmente a rota de notificações.

Validação canônica:

```bash
npm --prefix nodered run flows:update-global-observer
npm --prefix nodered run flows:validate-observability
npm --prefix nodered run flows:test-global-observer
npm --prefix nodered run flows:validate-layout
npm --prefix nodered run flows:render-strict -- observabilidade_global
```

## Evidência de detecção, decisão e aceite

O produtor do host preserva a primeira observação usada na abertura do
incidente e sua primeira detecção enquanto aguarda a confirmação. Amostras
posteriores não substituem esses horários. Se um incidente legado não possuía
o horário da fonte, ele permanece desconhecido. Uma nova responsabilidade
após `unknown` começa com a observação nova, conforme o lifecycle existente.

Erros de nós, confirmação de status e inventário de integrações publicam os
horários de detecção e decisão disponíveis. Eles não inventam um horário de
ocorrência no equipamento. A rota interna que evita recursão também publica
seus horários próprios. O gate final transporta somente os campos canônicos
para produção e dry-run. Domínios que ainda não publicam horários continuam
com observação parcial ou desconhecida; não inferir cobertura universal.

O [contrato dos hubs](NODERED_NOTIFICATION_HUBS.md#horários-canônicos-e-limites-de-latência)
documenta a validação, os intervalos e os limites. A classificação e os gates
das falhas permanecem no produtor canônico; os números de horário não mudam
confirmação, dedupe, lifecycle ou escolha do efeito. Nenhum incidente artificial
ou notificação real é necessário para validar a instrumentação.

## SMLIGHT durante a queda da ponte Zigbee

Quando o Home Assistant já aceitou enviar ao celular do proprietário o aviso da
queda da ponte, a falha do mesmo coordenador fica só no Home Assistant, sem um
segundo push. O aceite não confirma a chegada ao aparelho. O silêncio dura
apenas enquanto a evidência daquela queda está válida; depois, uma falha ainda
ativa alerta. Vale só para `setup_retry` com a causa estruturada `smlight` /
`cannot_connect_device`: autenticação, outra causa ou causa ausente alertam.
O episódio termina quando o coordenador volta, é desativado ou some. Uma falha
posterior na mesma queda é um episódio novo e também alerta. Só há
silêncio se o coordenador esteve ativo em todas as leituras feitas desde antes
da queda; reinício, mais de 90 s sem ler, leitura feita por outra versão (volta e
reaplicação), resposta lenta do Home Assistant ou histórico inválido alerta. A cada
leitura, o Node-RED faz um segundo pedido só para acompanhar o coordenador, com a
marca da queda e a contagem dos ciclos de 10 s. A ordem vem deles, não do relógio.
Uma falha vista menos de 30 s depois da queda também alerta. Limite: uma falha
iniciada até cerca de 30 s antes da queda, sem ter sido lida, ainda pode ficar só
no Home Assistant. Só o primeiro aviso pode ficar fora do celular:
lembretes sempre saem. Se uma versão anterior voltar, ela avisa na leitura seguinte. A causa bruta não é
guardada nem publicada.

O Node-RED grava o contexto em disco a cada 120 s. Uma queda de energia logo
depois de um push pode repeti-lo na volta; vale para qualquer aviso. Aqui o
aviso repetido é preferível à falta dele.

## Impressora opcional indisponível

`ipp` em `setup_retry` com a razão exata de falha de comunicação, ou `hp_printer`
em `setup_retry` com a chave `update_failed` da própria integração, recebe
`optional_printer_unreachable`: diagnóstico de disponibilidade desconhecida,
sem push recorrente nem recomendação de reautenticação. A mensagem persistente
explica que a impressora pode estar desligada e preserva a chave anterior.
A razão bruta não é publicada. Retorno dessa condição também é silencioso;
autenticação, configuração, migração, motivo ausente e outras integrações
continuam alertando normalmente. A decisão pertence ao normalizador e lifecycle
do observador Node-RED; teste isolado: `test-ipp-optional-availability.mjs`.
