# Iluminacao externa (Node-RED)

[Português (principal)](ILUMINACAO_EXTERNA_NODERED.md) · [English](ILUMINACAO_EXTERNA_NODERED.en.md)

Flow `iluminacao_externa` (`nodered/flows.json`, tab
`ce258dec9814b96b`). Esta aba controla somente as luzes e nao consulta nem
recebe eventos do Moni Mobile. O flow `alarme_casa` tambem nao envia comandos
para a iluminacao.

## Confirmação por operação

A política canônica limita a confirmação a uma janela explícita de 60 s e ao
comando vigente. Sucesso, divergência válida ou expiração encerram a expectativa;
callbacks antigos e mudanças manuais posteriores não reabrem comandos passados.
A confirmação exige leitura estritamente posterior à emissão. Esses contratos
são verificáveis pelos testes de lifecycle; publicar arquivos não comprova deploy.
A implantação precisa de releitura da API, e o funcionamento residencial exige
observação natural, sem acionar equipamentos apenas para produzir evidência.

A expectativa persistida (`external_pending_v1`) grava também `trigger`: `sunset`,
`sunrise` ou `manual`, a partir de `msg.source`; outra origem vira `unrecorded` e um
comando de teste vira `test` (05/12/2026). Como a confirmação apaga a expectativa ao
concluir, o comando grava também `external_last_operation_v1` (teste em
`external_last_operation_v1__test`, só em memória), um registro usado no fechamento da rodada. A Eva lê esses campos em
`infrastructure_read view=automation_runs`
([observação de incidentes](raspberry-mcp/reference/incident-observation.md)), que julga cada
lâmpada pelos logs do Zigbee2MQTT sem acionar nada. Regressão:
`test-external-lighting-confirmation-lifecycle.mjs`.

## Resultado por lâmpada e aviso de falha (05/12/2026)

O grupo 4 do canvas fecha, uma única vez por operação, o diagnóstico de cada alvo
(`external_operation_result_v1`). Fatos aceitos, só da operação vigente e dentro da sua
janela de 60 s: relato de estado `zigbee2mqtt/<alvo>` (mensagens retidas são ignoradas) e
`Publish 'set' 'state' to '<alvo>' failed` em `zigbee2mqtt/bridge/logging`, com a causa
(`nwk_no_route`, `mac_no_ack`, `mac_channel_access_failure`, `delivery_failed`, `timeout`).
Leituras frescas do Home Assistant gravadas pela confirmação completam os alvos sem relato
Zigbee. Por alvo: `confirmed`, `failed`, `mismatch` ou `no_report`.

O resultado fecha quando todos os alvos responderam (`all_targets_concluded`), no fim da
janela (`deadline`, atraso agendado pelo comando aceito) ou, 30 s após um início do Node-RED,
para operação de runtime anterior (`runtime_restarted`). Fechar apaga a expectativa
pendente (`external_confirmation_expectation_v2` fica `closed_by_target_result`), então o
fluxo não fica "aguardando confirmação" indefinidamente. Operações anteriores ao registro
durável são fechadas a partir de `external_pending_v1`.

### Avisos por dispositivo

O Node-RED grava a sequência de cada alvo em `external_service_v1` no contexto
persistente do fluxo. O gerador lê os gatilhos solares habilitados. Com amanhecer
e pôr do sol, a quarta falha substitui o aviso comum. Com um gatilho, vale a
terceira. Sem agenda, o limite fica desconhecido. Conta uma execução por data
local e gatilho. Reenvios, comandos manuais, fechamentos após reinício e mensagens
retidas não avançam a sequência. Uma rodada confirmada zera a sequência.

A ponte precisa estar online e a janela deve ter coleta contínua com evidência
MQTT nova. Contam falha de rádio classificada ou silêncio até o prazo. Divergência
de estado e lacuna de coleta não contam. O último aviso fica no Home Assistant
até novo contato Zigbee. O monitor continua registrando incidentes de rota e
disponibilidade, suspendendo avisos repetidos só daquele alvo. Outros dispositivos,
ponte e segurança mantêm alertas independentes. Nenhum comando é repetido.

Um anúncio novo do dispositivo sem retenção ou um relato de rádio com qualidade
de sinal e `last_seen` posterior encerra o episódio. Remover o aviso, atualizar
a disponibilidade ou ler o cache não basta. O fluxo dispensa o aviso e envia
uma mensagem de retorno. O próximo comando natural verifica o estado da luz.
O histórico guarda as últimas 32 rodadas e 32 transições separadamente. O
contexto grava em disco a cada 120 segundos. Uma queda abrupta de energia pode
perder gravações recentes.

Para o replay isolado, use TESTE 1, quatro pares de TESTE 8 e 9 e depois TESTE 10.
Os três relatos externos e uma falha de rota percorrem as mesmas decisões
com chaves de teste e saídas simuladas. Consulte os ativos confirmados, falhas
novas e alvos fora de serviço em `external_operation_result_v1.summary`.
Veja `test-external-lighting-target-result.mjs` e a
[verificação de leitura e entrega](raspberry-mcp/reference/incident-observation.md).

## Objetivo

Controlar `switch.lampada_varanda`, `switch.lampadas_garagem` e
`switch.refletores_jardim`, além de `switch.abajour_sala_de_estar`, por comando
manual, por do sol e amanhecer. Uma
queda do Node-RED durante o evento solar nunca e compensada com uma ligacao
automatica.

## Entradas e conexoes entre flows

- O `DuloNodeHub` fica na aba `integracoes_compartilhadas`, independente dos
  flows consumidores.
- `light_dulo_hub_link_out` -> `light_dulo_hub_link_in` encaminha as mensagens
  do hub ao device "Iluminacao Externa" nesta aba.
- `alarm_dulo_hub_link_out` -> `alarm_dulo_hub_link_in` encaminha as mensagens
  do mesmo hub somente ao device "Alarme Casa", na aba `alarme_casa`. Nao ha
  link entre essa aba e a iluminacao.
- `mobile_app_notification_action` recebe a resposta da notificacao acionavel
  usada apenas para recuperar um por do sol perdido.

## Logica

1. Um comando manual ON/OFF ou uma transicao real de `sun.sun` para
   `below_horizon` prepara o payload para os quatro destinos Zigbee2MQTT. Os
   dois nodes solares informam a posicao do sol na partida do Node-RED e a cada
   atualizacao de `sun.sun`. `O sol mudou mesmo?` compara com a ultima posicao vista desde que
   o Node-RED iniciou: posicao igual nao aciona as luzes, e um por do sol ou
   amanhecer ocorrido durante o reinicio do Home Assistant aciona na
   primeira atualizacao depois da volta, a cada 2 minutos perto do horizonte. A memoria nao sobrevive ao Node-RED: iniciar ou redeployar a noite nao
   equivale a um novo por do sol, e a recuperacao pergunta no celular. A regressao fica em
   `nodered/tools/test-external-lighting-sun-restart.mjs`.
2. Uma transicao real de `sun.sun` para `above_horizon` prepara diariamente um
   comando OFF com origem `sunrise`, que percorre a mesma disponibilidade,
   distribuicao e confirmacao dos comandos manuais. Esse node tambem usa
   `outputInitially: false`, portanto um redeploy durante o dia nao simula um
   novo amanhecer. O sucesso e silencioso para nao gerar anuncio diario na
   Alexa; a falha Zigbee segue a política por alvo. Uma divergência nova continua gerando alerta.
3. Quinze segundos depois do boot, o fluxo verifica `sun.sun`. Se ja estiver
   abaixo do horizonte e `next_setting` apontar para uma data local futura, prepara
   uma pergunta com token unico. A notificacao do celular oferece `Ligar` e
   `Nao ligar`; a Alexa faz a mesma pergunta e orienta responder pelo celular.
   A madrugada anterior ao proximo por do sol nao gera pergunta. `last_changed`
   nao comprova o horario astronomico, pois pode mudar ao reiniciar o HA.
4. A pergunta e registrada no context store `persistent` somente depois que o
   Home Assistant aceita a notificacao. Ela e deduplicada por data e expira ao
   mudar o dia. Uma resposta `Ligar` ainda revalida que o sol esta abaixo do
   horizonte antes de seguir. Nenhuma resposta da Alexa aciona cargas.
5. `Bloquear se rede Zigbee offline` consulta o estado mantido a partir de
   `zigbee2mqtt/bridge/state` e da conexao do broker MQTT. Se a bridge ou o
   broker estiver offline, nenhum comando e publicado, nenhuma repeticao e
   criada e a Alexa informa a falha.
6. Quando a rede esta disponivel, `Distribuir para topicos Zigbee2MQTT`
   publica em:
   - `zigbee2mqtt/example_exterior_light_1/set`;
   - `zigbee2mqtt/example_exterior_light_2/set`;
   - `zigbee2mqtt/example_exterior_light_3/set`;
   - `zigbee2mqtt/example_exterior_light_4/set`.
7. `Confirmar somente o comando mais recente` aguarda cinco segundos. Um novo
   comando substitui a expectativa anterior. Cada callback precisa corresponder
   ao `operation_id`, instante de emissão e limites da expectativa atual. O trigger
   usa escopos separados para produção e teste; um teste não cancela o timer real.
   A política visual propõe `confirmation_window_seconds = 60`, valor inteiro
   entre `confirmation_settle_seconds + 1` e 300 s, contado desde a emissão.
   Esse prazo é independente do TTL da pergunta de recuperação do pôr do sol.
8. `Confirmar estados no Home Assistant` lê os quatro destinos. Confirmação do
   comando exige observação válida estritamente posterior à intenção, recebida
   dentro da janela vigente. Timestamp igual ao comando permanece inconclusivo. Um estado `on` que
   permaneceu `on`, com data anterior ao comando, não comprova falha nem um novo
   aceite do comando. Nesse ramo, a confirmação continua `unconfirmed`.
9. Somente uma leitura válida posterior ao comando, com `on` ou `off` oposto
   ao esperado, gera aviso de divergência. `unknown`, `unavailable`, ausência ou
   data antiga permanecem `unconfirmed`, sem aviso de falha e sem repetir o
   comando. O estado geral do Zigbee2MQTT não confirma o estado individual de
   uma lâmpada. A indisponibilidade de leitura não abre incidente nem gera uma
   recuperação quando a leitura volta. Dentro da janela, dados inconclusivos
   mantêm a expectativa pendente e silenciosa. Uma divergência nova válida encerra
   essa expectativa e abre ou mantém o incidente real, sem repetir o comando.
   Confirmação integral também encerra a expectativa. O vencimento encerra a
   expectativa sem classificar falha física ou recuperação. O anúncio do pôr
   do sol usa o resultado por lâmpada descrito em [Avisos](#avisos).
   Após qualquer encerramento, mudanças manuais e callbacks antigos são ignorados.
   Uma recuperação de incidente anterior exige uma nova intenção explícita e
   observações novas de todos os destinos; não atribui uma mudança manual ao
   comando antigo. Avisos legados de indisponibilidade ou estados antigos não
   viram recuperações fictícias.
10. O registro pendente inclui versão, token, limites absolutos e epoch volátil do
    runtime. Após restart, a ausência do epoch impede adotar uma expectativa
    persistida. Não se reconstrói o vínculo a partir de horário, estado ou aviso.
    A limpeza do registro expirado/inválido ocorre no próximo callback ou evento;
    não há timer nem agenda nova de expiração. O gate do prazo é autoritativo mesmo
    se o registro ainda estiver no armazenamento. O último encerramento é guardado
    em `external_confirmation_expectation_v2`, separado no estado sintético.

## Avisos

Os avisos desta aba chamam o hub Alexa com o target lógico
`voice_assistant_primary`. Somente o hub conhece a ação allowlisted
`mobile_primary/notify`. O flow `alarme_casa` possui seu próprio adaptador para
o mesmo hub, evitando fios diretos entre fluxos de negócio.

Ao anoitecer, o resultado fechado por lâmpada prepara um único anúncio para o
comando de ligar. Se todos os destinos confirmaram, o fluxo solicita a mensagem
habitual. Se algum destino ficou sem confirmação, a mensagem descreve o
resultado observado e termina com os nomes das lâmpadas sem confirmação. O
aviso de falha Zigbee continua seguindo o observador global. O encerramento
do comando de desligar ao amanhecer não gera esse anúncio.

### Pedido pela Alexa

Quando o pedido de ligar ou desligar chega pela Alexa, o mesmo resultado por
lâmpada é falado nos dois sentidos, a qualquer hora, sem horário de silêncio. Só
há "foi ligada" ou "foi desligada" se todas as lâmpadas confirmaram. Senão, a fala
confirma as que responderam e cita as que falharam, informaram o estado contrário,
ficaram sem resposta ou estão fora de serviço. A fala sai quando todas concluem ou
no fim da janela de 60 s. Uma falha de rádio costuma levar perto de 30 s.

O fluxo reconhece o pedido pela diretiva `PowerController` do DuloNode e grava
`voice_request` na operação. Os botões do editor passam pelos mesmos nós sem essa
marca e ficam em silêncio. Tocar no dispositivo no aplicativo Alexa ou usá-lo em
uma rotina da Alexa gera a mesma diretiva e também fala. A diretiva não identifica
o aparelho Echo, então a resposta sai sempre no destino `voice_assistant_primary`.
Um pedido repetido substitui o anterior e só o último fala. Um reinício do
Node-RED durante a janela encerra o pedido sem fala. Com a rede Zigbee fora, vale
o aviso imediato de comando não executado.

No canvas, use `TESTE 1` e `TESTE 11`. Aguarde o prazo para a confirmação completa
ou acione o `TESTE 9` em seguida para a falha parcial. O texto fica em
`external_lighting_last_dry_run_v1`, sem Alexa nem MQTT.

A disponibilidade do canal Alexa é monitorada pelo próprio hub. Veja
[Disponibilidade do conector Alexa](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md#disponibilidade-do-conector-alexa).

## Historico relevante

- 2026-08-11: o flow foi separado de `alarme_casa`; a comunicacao entre as
  abas passou a usar links explicitos.
- 2026-08-11: adicionados bloqueio por bridge/broker Zigbee offline, aviso da
  Alexa sem retry, confirmacao apenas do comando mais recente e verificacao de
  que o alarme esta desarmado antes de ligar no por do sol.
- 2026-08-17: a inicializacao passou a reavaliar o estado atual do sol, e o
  DuloNodeHub recebeu retry exponencial para falhas transitorias de DNS no boot.
- 2026-08-19: removido todo acoplamento com o Moni Mobile. A reavaliacao
  automatica no boot foi substituida por confirmacao no celular, anunciada
  tambem na Alexa, somente na mesma data local do por do sol perdido.
- 2026-12-26: a confirmação do pedido pela Alexa passou a usar o resultado por
  lâmpada. Antes exigia leitura nova das quatro lâmpadas no Home Assistant e
  ficava muda com uma delas fora da rede ou quando o resultado fechava primeiro.
- 2026-10-07: adicionado desligamento diario no amanhecer pelo mesmo pipeline
  canonico dos comandos manuais, com cobertura automatizada e teste dry-run.

## Testes e manutencao

```bash
cd nodered
npm run flows:validate
npm run flows:test-external-lighting
npm run flows:test-alarm-house
```

No grupo de testes do canvas, execute `TESTE 1: reset` e depois
`TESTE 5: amanhecer`. O terminal deve registrar `simulated: true` e
`dispatched: false`, sem publicar MQTT nem chamar Alexa ou notificacao.

Depois de alterar a fonte geradora, regenere o flow e valide o diff. Para uma
mudança de função, faça deploy somente dos nós alterados, com revisão da versão
carregada e releitura posterior. Não é necessário reiniciar o container nem
acionar luzes para testar a classificação. A regressão sintética específica é
`node --test tools/test-external-lighting-matching-state.mjs` dentro de `nodered`.

## Validação isolada desta proposta

Os replays em `test-external-lighting-confirmation-lifecycle.mjs` cobrem os oito
casos de contrato (sucesso, mismatch, expiração, substituição, ação manual após
conclusão, ação manual após expiração, leituras inválidas/antigas/iguais e limites
de política), além de restart, estado legado e isolamento produção/teste. Nenhum
replay chama dispositivos, API de escrita, MQTT ou notificação residencial.

No canvas, reset seguido dos testes nominais e negativos atravessa a mesma
classificação. `TESTE 6` injeta uma divergência fresca; `TESTE 7` injeta estado
unknown. Ambos preservam `test_mode` até o gate final. Silêncio no ramo unknown
é resultado esperado, não comprovação de funcionamento físico.

Deploy apenas dos campos revisados pode parar/inicializar os nós modificados,
embora não reinicie o serviço Node-RED. Callbacks anteriores podem sobreviver:
a correção não depende de `initialize`/`finalize` para cancelá-los e revalida o
token atual no consumidor. É necessário carregar e conferir a política de janela
antes de tratar novos comandos como admitidos; política ausente falha fechada.
Este pacote não repete comandos existentes, não aciona iluminação no boot e não
associa retroativamente notificações reais ao defeito sintético.
