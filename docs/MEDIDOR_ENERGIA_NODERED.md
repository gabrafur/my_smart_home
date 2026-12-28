# Medidor de energia (Node-RED)

[English](ENERGY_METER_NODERED.en.md)

O fluxo `medidor_energia` confere o medidor geral da casa (KWS-306WF T1, Wi-Fi,
integração Tuya) e publica só o que ele informa de fato.

## O que o medidor entrega

Conferido em 26/12/2026 no banco do Home Assistant:

| Dado | Situação |
| --- | --- |
| Energia acumulada | chega a cada 15 minutos |
| Frequência | chega raramente, em hertz inteiros |
| Potência total | sempre 0; só foi gravada quando o Home Assistant reiniciou ou o medidor reconectou |
| Tensão, corrente, potência e fator de potência por fase | o aparelho mede e o aplicativo mostra; não chegam ao Home Assistant |

A integração lê fases pelos campos `phase_a`, `phase_b` e `phase_c`. O aparelho
não gerou nenhuma entidade deles, embora o aplicativo da Tuya mostre as três
fases. Falta descobrir por que a integração não os recebe. Sem tensão por fase, não há como avisar
variação de tensão nem falta de uma fase.

## O que o fluxo calcula

- **Potência média**: diferença do contador entre leituras, em um trecho de até
  uma hora que termina no último avanço. Não é potência instantânea e fica sem valor depois de um intervalo longo.
- **Canal de potência**: `no_data` quando a potência é 0 e a média chega a
  0,1 kW; abaixo disso, `unknown`.
- **Situação**: `ok`, `late` (mais de 45 min sem avanço), `frozen` (mais de 3 h
  sem avanço, com leituras numéricas por todo esse tempo) ou `offline`.
- **Descontinuidade**: intervalo longo, salto ou contador menor. A energia de um
  intervalo é real, mas o horário dela é desconhecido. Um salto
  grande depois de semanas sem atualizar é registrado assim; o histórico bruto
  não é alterado.

A cada 5 min, o fluxo consulta o contador pela API local do Home Assistant.
A potência e a frequência vêm do cache. A contagem recomeça se a conexão cair
ou se as consultas ficarem mais de 7 min sem leitura. Uma resposta recebida
mais de 30 s após o pedido ou iniciada antes da desconexão não abre nem
encerra um aviso.

## Avisos

`frozen` abre um único aviso ao proprietário e se encerra quando o contador
volta a avançar; um contador zerado ou um salto não encerra. Reinício e reconexão recomeçam
a contagem das 3 h. Sem atualização por 30 min, os sensores ficam indisponíveis.
O medidor desconectado continua com `monitoramento_tuya`.
Desconexão não é tratada como falta de energia.

## Entidades

`sensor.house_energy_meter_average_power`, `sensor.house_energy_meter_last_report`,
`sensor.house_energy_meter_status` (com os detalhes em atributos) e
`sensor.house_energy_meter_power_channel`. O consumo aparece no painel nativo
Energia; leituras, histórico e comandos ficam em [`/house-energy`](DASHBOARDS.md#energia), não no
painel Sistema.

## Parâmetros e teste

Os limites ficam no grupo 0 do fluxo; um valor inválido mantém o último válido.
Use os injects T1 a T10 do grupo 4 em ordem: nada é publicado nem avisado.
`npm --prefix nodered run flows:test-energy-meter` repete os cenários.
