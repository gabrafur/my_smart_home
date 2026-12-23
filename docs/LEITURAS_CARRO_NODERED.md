# Leituras conferidas do carro (Node-RED)

[English](VEHICLE_READINGS_NODERED.en.md)

O fluxo `leituras_carro` confere cada relatório do Bluelink antes que qualquer
indicador o use. Hodômetro, combustível e autonomia do provedor precisam fazer
sentido juntos. Uma leitura que contradiz as outras fica retida, e o último
valor coerente continua publicado.

Motivo: em 17/12/2026, com o carro parado, o Bluelink informou 0% de
combustível e 0 km de autonomia por cerca de 15 minutos e depois voltou a 37%.
A autonomia calculada ficou presa em 0 km e a previsão do próximo abastecimento
foi para o mesmo dia.

## O que é conferido

| Leitura | Conferida contra | Retida quando |
| --- | --- | --- |
| Hodômetro | tempo desde o último valor aceito | cai mais de 5 km, ou sobe mais rápido que 160 km/h em média |
| Combustível | distância rodada desde a última mudança aceita | cai 10 pontos ou mais com menos de 1,5 km por ponto (pior que 3 km/L num tanque de 50 L) |
| Combustível (alta) | autonomia do provedor | sobe 10 pontos ou mais e a relação km por ponto muda mais de 1,6 vez, ou falta a autonomia para conferir |
| Autonomia do provedor | combustível aceito | fica fora da faixa física de 3 a 20 km/L, ou a relação km por ponto muda mais de 1,6 vez |

Consumo real e abastecimento real passam na hora: o carro andou o
suficiente, ou a autonomia subiu junto com o tanque.

## Confirmação

Um valor retido só é aceito quando o mesmo valor novo aparece em 3 relatórios
distintos ao longo de pelo menos 45 minutos. Se a leitura volta ao normal antes
disso, a retenção some sem mudar nada. O inject `Aceitar leituras atuais`
aceita na hora o que o carro informa agora.

Uma retenção não é erro e não gera notificação.

## Parâmetros

Ficam no grupo 0 do fluxo, com limites. Um valor inválido é rejeitado e o
último válido continua.

| Parâmetro | Padrão | Faixa |
| --- | --- | --- |
| `drop_points` | 10 | 5–50 |
| `min_km_per_point` | 1,5 | 0,5–5 |
| `max_speed_kmh` | 160 | 80–300 |
| `odometer_tolerance_km` | 5 | 0–50 |
| `min_km_per_liter` / `max_km_per_liter` | 3 / 20 | 1–10 / 10–40 |
| `ratio_tolerance` | 1,6 | 1,1–3 |
| `confirm_minutes` / `confirm_reports` | 45 / 3 | 15–240 / 2–10 |

## Entidades e MCP

| Entidade | Conteúdo |
| --- | --- |
| `sensor.vehicle_primary_fuel_level_checked` | combustível conferido (%) |
| `sensor.vehicle_primary_driving_range_checked` | autonomia do Bluelink conferida (km) |
| `sensor.vehicle_primary_odometer_checked` | hodômetro conferido (km) |
| `sensor.vehicle_primary_reading_check` | `ok`, `holding` ou `waiting`; atributos com valores brutos, retenções, motivos e horários |
| `sensor.vehicle_primary_reading_check_held` | campos retidos agora, ou `none` |

A revisão noturna de exposição leva as entidades novas ao MCP (ChatGPT/Eva e
Claude). Cada valor tem a própria entidade porque o MCP não lê atributos de
sensores.

## Quem usa as leituras conferidas

- Card de autonomia do painel do carro (combustível, autonomia do Bluelink e
  hodômetro) e o gráfico de combustível do histórico, em pt e en.
- O registro de autonomia confere o nível, o horário do provedor e, enquanto o
  SQL indica `insufficient`, o hodômetro. Logo após abastecer, estima com o
  consumo dos tanques anteriores, que vale 30 L. A distância e os litros do
  tanque novo entram desde a primeira leitura, sem queda mínima. Recusa leitura
  fora de 3 a 20 km/L com tolerância de 5 L. Se você trocar de combustível, a
  estimativa se ajusta aos poucos ao longo do tanque. Editar ou recarregar o
  sensor perde o consumo aprendido: a conta recomeça em 7,5 km/L, e a data do
  abastecimento fica no registro até a próxima leitura do carro.
- Fluxo `quilometragem_carro`: a leitura ao vivo vem do hodômetro conferido.

O que não passa pelo portão aplica a mesma regra aos próprios dados:

- A janela SQL da autonomia calculada descarta mergulhos e picos do medidor
  que nenhum trajeto explica. Quando a leitura mais nova cai sem distância, a
  janela fica `unconfirmed` até a próxima.
- O histórico de longo prazo do hodômetro, usado pela quilometragem, vale pela
  maior sequência de linhas que só sobe. Uma linha fora dela, ou que sobe mais
  rápido que 160 km/h, é descartada.

## Reinícios

O estado aceito e as retenções ficam no contexto persistente do Node-RED. Um
reinício confere de novo o relatório atual na partida. O TESTE usa memória
separada e nunca publica no MQTT.

## Teste manual

Use os injects T1 a T9 do grupo 4 em ordem. O resultado aparece no terminal
dry-run:

1. T1 limpa o estado sintético.
2. T2 grava a base coerente.
3. T3 simula a falha de 0%: o valor fica retido. T4 volta ao normal.
4. T5 é consumo real e T6 é abastecimento real; os dois passam na hora.
5. T7 a T9 simulam um salto do hodômetro, confirmado depois de 60 minutos.

O teste automatizado é `npm --prefix nodered run flows:test-vehicle-reading-check`.

## Arquivos

- `nodered/tools/install-vehicle-reading-check-flow.mjs` gera o fluxo.
- `nodered/tools/functions/vehicle-reading-*.js` contém as funções.
- `nodered/tools/test-vehicle-reading-check-flow.mjs` contém o replay.
- `homeassistant/tools/vehicle_primary_bluelink_window.sql`,
  `vehicle_primary_range_snapshot.jinja` e `vehicle_primary_pbev_range.jinja`
  são os consumidores no Home Assistant.

## Reversão

Para voltar o painel às leituras brutas, aponte o card e o gráfico de novo
para as entidades originais. Para voltar o snapshot e a referência PBEV, mude
o combustível de `sensor.vehicle_primary_fuel_level_checked` para
`sensor.vehicle_primary_fuel_level` nos helpers de template. Depois remova a
aba `leituras_carro`.
