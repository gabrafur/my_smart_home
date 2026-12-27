# Firmware dos APs Omada EAP650

[Português (principal)](OMADA_AP_FIRMWARE.md) · [English](OMADA_AP_FIRMWARE.en.md)

A aba `atualizacoes_diarias` do Node-RED consulta uma vez por dia as versões que a TP-Link publica
para o EAP650 e publica versão instalada, versões disponíveis e data da consulta em
`sensor.ap_eap650_firmware`. Nenhum painel tem cartão para ele.
É só leitura: nada fala com os APs nem com o controlador, e não existe caminho de instalação.

## Versão instalada: sem leitura

Em 26/12/2026 nenhuma fonte da casa informa a versão instalada. O Home Assistant não tem a
integração Omada, o [roteador](raspberry-mcp/reference/router.md) enxerga só o cabo dos APs, e eles
são administrados pelo app Omada. Também não há leitura da geração do hardware (V1, V2 ou V3).

Por isso o estado é sempre `sem leitura`. O fluxo não compara versões e não declara os APs em dia.
Para saber agora, abra o app Omada, veja versão e hardware do AP e compare com a linha da mesma
geração nos atributos da entidade. A instalação também é feita por lá, por decisão do proprietário.

## Versão disponível

Fonte: `https://support.omadanetworks.com/us/product/eap650/v1/`, `/v2/` e `/v3/`. Cada geração tem
firmware próprio. O fluxo lê os títulos das notas de versão, como
`EAP650(US)_V3_1.5.6 Build 20260629`, e fica com a mais nova da geração. Títulos beta, de outro
modelo ou de outra região são ignorados. A página do Brasil não lista firmware do EAP650, por isso
a consulta usa a região US: confira a região na etiqueta do AP antes de instalar.

- Agenda: 06:40, 180 s depois de o Node-RED subir e pelo botão "Consultar versões agora" do canvas.
- Falha na consulta: o último valor continua, com a data dele, até a primeira consulta que o encontrar com mais de 46 h (até 72 h no total). Depois vira `sem leitura`. Sem publicação nova por 25 h, o sensor fica indisponível.
- Endereço final ou produto diferente do pedido: `sem leitura`.
- Data exibida: a mais antiga entre as versões mostradas.
- Mudança no formato da página: `sem leitura`, sem aviso no celular.

O resultado sai por MQTT Discovery em `sensor.ap_eap650_firmware`. O atributo `consulta` informa
`completa`, `parcial` ou `falhou`.

## Antes de ligar uma fonte da versão instalada

A integração oficial TP-Link Omada do Home Assistant precisa de um controlador Omada e de uma conta
nele. Ela cria entidades `update.*`, e a rotina diária instala sozinha o firmware físico que aparece
nesse inventário. Exclua os APs dessa instalação automática antes de ativar a integração.

## Testes

No canvas: `RESET`, `TESTE A1` (três versões) e `TESTE A2` (site fora do ar). Os dois percorrem o
mesmo caminho e param no dry-run. Regressão automática:
`npm --prefix nodered run flows:test-omada-ap-firmware`.
