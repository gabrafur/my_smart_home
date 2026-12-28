# Retomada dos fluxos após falta de energia

[Português (principal)](NODERED_STARTUP_RECOVERY.md) · [English](NODERED_STARTUP_RECOVERY.en.md)

O tab `retomada_servicos` publica a autorização canônica para retomar tarefas
externas. Internet e VPN continuam sendo avaliadas pelos monitores existentes;
o coordenador consome seus estados, sem repetir pings, sondar peers ou tentar
reiniciar a rede. Portão, alarme, iluminação, resfriamento, armazenamento,
watchdogs e os próprios monitores de internet/VPN continuam independentes.

## Política visível

| Parâmetro | Padrão | Limites | Finalidade |
| --- | --- | --- | --- |
| `boot_grace_s` | 180 s | 30–900 s | Tempo mínimo desde o início do coordenador |
| `connection_stable_s` | 120 s | 30–600 s | Internet e VPN continuamente `online` |
| `source_fresh_s` | 120 s | 60–600 s | Validade da publicação dos monitores |
| `release_spacing_s` | 10 s | 1–60 s | Espaçamento entre classes de tarefa na retomada |
| `pending_ttl_s` | 1.800 s | 60–3.600 s | Validade máxima de uma intenção pendente |
| `ha_loading_max_s` | 180 s | 30–900 s | Espera máxima por um Home Assistant conectado que ainda carrega |

Valores inválidos preservam a última política válida. A contagem usa o uptime
monotônico do sistema, pelo módulo nativo `os`, para que o ajuste do relógio
após ligar não elimine a espera. O estado inicial é `waiting_internet` ou
`waiting_vpn`; ambas online iniciam `stabilizing`; os dois prazos cumpridos
produzem `ready`. Nova queda ou fonte sem publicação atual reinicia a espera.
`unknown`, `checking`, `recovering` e mensagens retained não autorizam retomada.
A perda/reconexão MQTT invalida as observações anteriores.

O monitor de internet publica conexão, atributos e classificação a cada ciclo.
As três mensagens usam a mesma saída do nó Function; a regressão percorre essa
saída até o terminal dry-run, evitando que somente a primeira seja entregue.

O contrato fica em `global.startup_readiness_v1`, no store `memoryOnly`, e no
tópico diagnóstico MQTT “nodered/infrastructure/startup/state”. Nenhum consumidor
reconstrói os critérios de saúde da internet ou da VPN. O coordenador não muda
Docker, agendas do host ou serviços de rede.

## Tarefas que aguardam

O inventário executável é `STARTUP_GUARDS`, em
`nodered/tools/install-startup-readiness.mjs`:

- inventário periódico e agenda de updates;
- agenda de revisão documental e backup Git;
- comandos de avaliação do refresh do veículo, antes das decisões de lease,
  backoff e autorização de consulta;
- coleta periódica do monitor Tuya e sondagem passiva RTX;
- resumo diário do Codex.

O subflow `Aguardar internet e VPN estáveis` mantém uma intenção volátil por
chamador, substituída pela observação mais recente. Ao liberar, consome essa
versão uma única vez e retorna ao caminho normal, que reavalia suas condições.
Não guarda comandos físicos de abrir, desarmar, travar ou destravar. Uma
intenção vencida é descartada; agendas e polling posteriores continuam normais.
Um restart perde apenas essas intenções voláteis, não o estado persistente dos
incidentes. Não há promessa de execução retroativa de agendas perdidas enquanto
o servidor esteve desligado.

## Leituras que esperam o Home Assistant

Na partida, o Node-RED conecta antes de o Home Assistant criar as entidades.
As leituras em `STARTUP_HA_GUARDS` esperam apenas por ele, sem depender de
internet ou VPN: contexto de chegadas (30 s), métricas RTX (2 s), coleta de
armazenamento (15 min) e recomposição do histórico. Usam o mesmo subflow com
`STARTUP_NEEDS=home_assistant`: guardam a última intenção, sem espaçamento nem
validade, e liberam assim que o Home Assistant informa `RUNNING`.

- Conectado e ainda carregando: libera após `ha_loading_max_s`.
- Sem conexão: nada é lido. A consulta de estado falha a cada 5 s com
  `NoConnectionError` e alimenta o incidente compartilhado do
  [monitor global](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md), que avisa após a
  confirmação de 60 s. O aviso só chega quando o Home Assistant volta. A espera
  continua e as leituras retomam sozinhas.
- A liberação vale até o Node-RED reiniciar. Um reinício só do Home Assistant
  não bloqueia as leituras, porque os estados continuam em memória.

Os demais tabs foram revisados: políticas, discovery, leitura local de
resultados, histórico de notificações, saúde local e decisões residenciais
iniciam normalmente. Os hubs continuam responsáveis somente pela entrega.
Erros compartilhados HA/MQTT durante a retomada não geram uma rajada por nó;
erros de autenticação e de funções continuam acionáveis. Um status de entidade
ou valor qualquer não encerra mais um incidente de conexão compartilhada:
é necessário um status explícito de conexão.

O worker documental precisa permanecer indisponível ou parado por 60 s antes
de abrir seu incidente. Recuperação ou `unknown` cancela a confirmação pendente;
`unknown` não encerra um incidente já confirmado. Falha de execução continua
imediata. O timer de teste usa uma chave diferente do timer de produção.

## Zigbee

O monitor mede a cobertura da coleta pela sessão MQTT e pelo ciclo local de
10 s. Uma lacuna superior a 30 s nesse ciclo invalida a prova anterior.
O silêncio de `bridge/state` não tem prazo. Uma amostra direta de dispositivo
com qualidade de enlace comprova apenas coleta. A falha da ponte exige
`offline` direto e 30 s de estabilidade. O retorno exige 60 s de coleta
estável e, para uma ponte em falha, `online` direto posterior à queda.
O adaptador usa a hora de recepção MQTT quando não há relógio de origem.
Com sessão limpa, rejeita cópias retidas, dados vencidos e regressões.
O episódio conserva o identificador, as duas durações e o lembrete de 24 h.

Para reproduzir, use o reset de teste, a sequência de rede 2 a 8 e o terminal
de simulação. O teste automatizado do monitor também injeta desconexão,
troca de sessão, retenção e perda de cobertura sem avisos reais.

A rede Zigbee usa sua própria dependência local: 180 s de startup e ponte online
por 60 s antes de iniciar recuperação de rotas ou alertar componentes. Ela não
precisa da WAN ou VPN para funcionar. Disponibilidade de componente agora exige
30 s offline ou 60 s online contínuos; o tick reavalia as observações, sem exigir
outra mensagem para completar a confirmação. Incidentes persistidos sem uma
observação atual não produzem lembretes.

A saída do ciclo de rede alimenta observação, alertas e publicação MQTT.
As três publicações (conexão, atributos e estado) atravessam a mesma saída
Function como uma lista de mensagens; o replay cobre as três até o dry-run.

A entrada `bridge/logging` reconhece `NWK_NO_ROUTE` e `MAC_NO_ACK` em
mensagens `warning`/`error` não retidas, com nome ou IEEE identificável.
Ambos entram no mesmo lifecycle; o erro original é preservado no buffer de
startup, nas tentativas e no alerta. Erros genéricos, mensagens informativas
e retained não autorizam recuperação. Não há comando de ligar/desligar,
reset de fábrica, troca de canal ou restart automático. Alcance insuficiente
ou interferência persistente podem impedir a recuperação por software.

Um `configure` com `status: ok` inicia verificação; não encerra o incidente.
Falhas tardias com a mesma transação continuam válidas. A recuperação exige
300 s sem nova falha e uma publicação de dados do próprio dispositivo após essa
janela. Payload retained, availability e respostas de `networkmap` não são essa
prova. Uma nova falha mantém o incidente e o limite de tentativas. Mesmo após o
esgotamento, duas publicações novas separadas pela janela estável podem comprovar
a recuperação natural do dispositivo, sem iniciar outra tentativa.

A consulta `networkmap` obtém um mapa; não comprova conserto da malha. Cada
transação só pode iniciar um `configure`, mesmo recebendo mapas duplicados.
A reserva de estágio e a persistência usam comparação de versão para impedir
que mensagens concorrentes disparem a mesma tentativa. A agenda mantém cooldown
de 15 min e no máximo três tentativas por incidente. Uma operação sem resposta
permanece reservada: o prazo de observação não cancela trabalho nativo nem
autoriza sobrescrever sua transação ou iniciar outra tentativa. Uma resposta
tardia correlacionada reconcilia a operação; mapa tardio não dispara um novo
`configure`. O próximo retry exige conclusão comprovada e cooldown cumprido.
São emitidos apenas abertura, esgotamento final e recuperação
comprovada; falhas intermediárias permanecem no lifecycle sem novo push.

A recuperação passiva por duas publicações frescas separadas pela janela estável
é independente da conclusão do pedido nativo: ela pode encerrar o incidente de
rádio conservando uma transação desconhecida. Retorno de disponibilidade também
não comprova comandos; o aviso informa quando o incidente de rota permanece aberto.

Incidentes e tentativas sobrevivem a restart. Evidência de comunicação é
volátil e precisa ser renovada; um restart não transforma histórico em prova de
saúde. O flush de contexto persistente conserva a janela residual já documentada
em [Monitoramento de infraestrutura](ZIGBEE_HEALTH_NOTIFICATIONS.md).

## Verificação e operação

`flows:update-global-observer` instala também a política compartilhada e os
chamadores, mantendo cobertura para todos os tabs. O gerador Zigbee preserva
geometria aprovada e nós de outros domínios. Os adaptadores de mutação de rota
e leitura de rede excedem 2.000 caracteres por manterem atômicos a comparação de
versão e a recomposição de histórico; os testes limitam essas duas exceções a
4.000 caracteres e as demais funções Zigbee a 2.000.

No grupo do Home Assistant, acione em ordem reset, carregando, retomada após
lacuna de 180 s e em execução. Só o último chega ao terminal de simulação.
As consultas ocorrem a cada 5 s. Uma lacuna acima de 7 s ou uma resposta sem
estado válido reinicia o prazo de carga. O teste automatizado também cobre
180 s de respostas contínuas sem concluir a carga.

No tab de retomada: reset, internet online, VPN online, renovação das duas
observações em +120 s, offline e unknown. Confira o terminal dry-run. Os testes
reproduzem as decisões reais, incluindo retenção, frescor, reinício, coalescência,
expiração e consumo único, sem publicar prontidão de produção.

No Zigbee: reset, ponte online, testes de comunicação 13 a 19 (13 simula `MAC_NO_ACK`); depois 20 (ainda sem
prova), 21 (dados novos) e 20 novamente. O erro começa após a carência inicial. O botão 13 atravessa o mesmo
normalizador dos logs reais; os botões 15/18 incluem o tópico oficial de
resposta do mapa para exercitar a correlação completa.
Os botões de availability agora também precisam da agenda com o instante de
confirmação. O replay automatizado cobre os limites exatos e oscilações.

Nos caminhos de teste Zigbee, os produtores de `node.status()` permanecem
silenciosos: o evento de status do Node-RED não transporta o marcador da
mensagem original e poderia alterar o contexto do observador de produção.
As respostas sintéticas também declaram `_zigbee_test` antes da normalização,
inclusive quando inválidas. A regressão verifica os 21 pontos de entrada,
ausência de status/avisos sintéticos e de efeitos externos, preservando os
status normais de produção. Isso não comprova recuperação física da malha.

```bash
node nodered/tools/test-startup-readiness.mjs
node nodered/tools/test-zigbee-startup-recovery.mjs
node nodered/tools/test-zigbee-monitor-flow.mjs
node nodered/tools/test-global-flow-observer.mjs
npm --prefix nodered run flows:validate-manual-tests
npm --prefix nodered run flows:validate-observability
npm --prefix nodered run flows:validate-layout
```

Testes de falha das abas afetadas terminam no dry-run global. Não é necessário
enviar push real para validar estas mudanças. Antes de afirmar ativação,
compare a definição em memória pela API do Node-RED e observe os ciclos nativos.
