# Quilometragem do carro

[Português (principal)](QUILOMETRAGEM_CARRO_NODERED.md) · [English](VEHICLE_MILEAGE_NODERED.en.md)

A aba `quilometragem_carro` do Node-RED (`vehicle_mileage_tab`) calcula os
quilômetros rodados no **mês atual**, no **mês anterior** (e no mesmo período
dele) e no **ano**. A seção **Quilometragem** da visão geral do painel Carro
(em português e em inglês) e o MCP mostram o resultado. O cálculo usa o
hodômetro `sensor.garagem_vehicle_primary_odometer` e nunca pede atualização
ao carro nem envia comando remoto.

## Como o cálculo funciona

- Quilômetros de um período = hodômetro no fim − hodômetro no início.
- Cada mês e o ano começam à meia-noite de Brasília (`America/Sao_Paulo`).
- A leitura do início de um período é a maior leitura informada até aquele
  instante, com no máximo 26 h de diferença. O fluxo pega essa leitura de duas
  fontes e usa a maior:
  - as estatísticas de longo prazo do Recorder do Home Assistant
    (`recorder/statistics_during_period`, linhas diárias do ano e horárias do
    mês anterior);
  - o próprio registro do fluxo, que guarda a maior leitura informada antes de
    cada virada de mês.
- O horário de cada leitura é o do próprio carro
  (`sensor.vehicle_primary_last_updated_at`). Uma leitura de 23h55 que chega
  depois da meia-noite continua no mês em que foi feita.
- O mês atual termina na maior leitura recebida. Quedas de até 5 km em relação
  a essa leitura são ignoradas, porque a nuvem do Bluelink às vezes devolve uma
  amostra antiga (isso aconteceu em 22/10 e 08/12/2026, com cerca de 1 km).
- O histórico é lido no máximo uma vez por hora, pouco depois de o Recorder
  compilar a hora anterior. O cálculo roda a cada mudança do hodômetro ou do
  horário do carro, a cada 15 min e logo depois de qualquer reinício.

### Mesmo período do mês anterior

A comparação usa o mesmo tempo decorrido desde o início do mês anterior. Por
exemplo, em 17/12 às 18h00 a comparação vai de 01/11 00h00 a 17/11 18h00.
Ela só aparece quando o mês anterior tem histórico completo. Se o mesmo
período do mês anterior teve 0 km, a diferença aparece em quilômetros em vez
de porcentagem.

### Histórico parcial ou indisponível

O fluxo não estima nem inventa valores. Quando o histórico não alcança o
início de um período:

- se ele começa dentro do período, os quilômetros contam a partir da primeira
  leitura registrada. O período fica **parcial** e mostra essa data;
- se ele começa depois do período, o valor fica **indisponível**.

Em 17/12/2026 as estatísticas começavam em 19/07/2026. O ano de 2026 aparece
como parcial, contado desde 20/07/2026 (fim do primeiro dia com histórico).
Novembro e dezembro têm histórico completo.

Se o proprietário tiver uma leitura antiga do hodômetro, preencha
`year_baseline_date` (AAAA-MM-DD, horário de Brasília) e `year_baseline_km` no
inject **Aplicar parâmetros** do grupo 0 da aba. O ano passa a contar dessa
leitura e o painel mostra "leitura informada em …". Sem esses campos, nada muda.

## Leituras conferidas

A leitura ao vivo vem de `sensor.vehicle_primary_odometer_checked`, do fluxo
[`leituras_carro`](LEITURAS_CARRO_NODERED.md), que retém um hodômetro que salta
ou recua sem explicação. O histórico de longo prazo continua no sensor bruto,
mas cada linha é conferida com as outras: vale a maior sequência de linhas que
só sobe, e uma linha fora dela, ou que sobe mais rápido que 160 km/h, é
descartada. No histórico real até 18/12/2026, só os recuos de 1 km de 22/10 e
08/12 ficaram de fora.

## O que conta como erro

Somente estas condições abrem um alerta:

| Motivo (`reason`) | Quando | Confirmação |
| --- | --- | --- |
| `odometer_decreased` | o hodômetro informado fica mais de 5 km abaixo da maior leitura | 30 min seguidos |
| `odometer_stale` | o carro não envia uma leitura válida do hodômetro há 24 h | imediata após 24 h |
| `statistics_unavailable` | a leitura do histórico no Home Assistant falha ou não responde | 60 min seguidos |
| `calculation_inconsistent` | uma leitura de início de período fica acima do hodômetro atual | 60 min seguidos |

Carro parado não é erro. O carro continua informando o horário da leitura
mesmo parado (a maior pausa observada em novembro e dezembro foi de 3,6 h, de
madrugada). Por isso o atraso conta o horário informado, não a mudança do
hodômetro. Zero quilômetro no mês, histórico parcial e uma falha isolada da
leitura do histórico também não alertam. Enquanto a leitura falha, um
histórico com menos de 3 h continua em uso.

Os limites são parâmetros visíveis no grupo 0 (horas, km e minutos, com
limites). Um valor fora dos limites é rejeitado e o último valor válido continua.

## Notificações

Um erro confirmado vai ao monitor global como `domain_alert`, com público
`owner`. Ele gera um push para `resident_primary` e uma notificação
persistente no Home Assistant, em português e em inglês, com o título
`Carro: …` e o trecho `O que fazer:`. Cada motivo tem seu incidente
(`vehicle_mileage_<motivo>`) e avisa uma única vez. Quando o erro termina, a
notificação persistente é removida sem push. Não há aviso informativo.

Falhas da leitura do histórico não geram também um alerta genérico de nó: os
dois nós `ha-api` são declarados em `msg._observer_owned`, e a aba cuida desse
aviso.

## Entidades no Home Assistant e no MCP

O fluxo publica por descoberta MQTT, com estado retido e disponibilidade em
`nodered/status`, no dispositivo **Quilometragem do carro**:

| Entidade | Estado |
| --- | --- |
| `sensor.vehicle_primary_mileage_month` | km do mês atual |
| `sensor.vehicle_primary_mileage_previous_month` | km do mês anterior |
| `sensor.vehicle_primary_mileage_same_period` | km do mesmo período do mês anterior |
| `sensor.vehicle_primary_mileage_month_change` | variação do mês, em % |
| `sensor.vehicle_primary_mileage_year` | km do ano |
| `sensor.vehicle_primary_mileage_data_start` | início do histórico usado |
| `sensor.vehicle_primary_mileage_status` | `ok`, `partial`, `waiting` ou `error` |
| `sensor.vehicle_primary_mileage_reason` | motivo do estado |

O sensor de estado traz todos os campos como atributos (coberturas, datas de
início, comparação em km e horário da última leitura). O painel só formata
esses campos. A classificação vem pronta do Node-RED.

No MCP, a revisão noturna de exposição publica essas entidades em
`ha_states_read` para a Eva (ChatGPT) e para o Claude, pela regra padrão de
expor ([exposição de entidades](EXPOSICAO_ENTIDADES_EVA.md)). Cada valor tem
sua própria entidade porque a revisão não repassa atributos de sensores.

## Reinícios e leituras atrasadas

- O estado do fluxo (maior leitura, registros de virada, incidente e saúde do
  histórico) fica na memória persistente. O cache do histórico fica só na
  memória e é lido de novo depois de um reinício.
- Depois de um reinício do Node-RED ou do Home Assistant, o gatilho de estado
  inicial recalcula na hora.
- Uma leitura do histórico sem resposta por 5 min conta como falha.
- Leituras indisponíveis ou inválidas não mudam o cálculo nem renovam o
  horário da última leitura.

## Teste manual

O grupo 4 da aba tem injects `T1` a `T11`, com relógio e histórico sintéticos
(40 km/dia desde 10/06/2026). Siga a ordem do comentário. A publicação vira
um registro simulado (`simulated: true`, `dispatched: false`), e os alertas
chegam ao monitor global em modo TESTE, que os encerra no dry-run. Nenhum
MQTT, serviço ou notificação real é acionado.

A regressão automatizada é `nodered/tools/test-vehicle-mileage-flow.mjs`. O
painel tem `homeassistant/tests/test_vehicle_primary_mileage_dashboard.py`.

## Arquivos

- Gerador: `nodered/tools/install-vehicle-mileage-flow.mjs`
  (`npm --prefix nodered run flows:update-vehicle-mileage`).
- Funções: `nodered/tools/functions/vehicle-mileage-*.js`.
- Painéis: `homeassistant/dashboards/vehicle_primary.yaml` e a cópia gerada
  `homeassistant/dashboards/en/vehicle_primary.yaml`
  (`node scripts/dashboard-i18n.mjs`).

Para desfazer, remova a aba e os nós `vehicle_mileage_*`, a seção do painel e
as configurações retidas `homeassistant/sensor/vehicle_primary_mileage_*/config`
(publicação vazia retida).
