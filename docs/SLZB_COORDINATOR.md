# Coordenador SMLIGHT SLZB-MRW10U

O coordenador Zigbee da casa é um SMLIGHT SLZB-MRW10U ligado por cabo de rede.
Ele tem dois rádios: o CC2674P10 (Z-Stack) é o coordenador Zigbee usado pelo
Zigbee2MQTT por socket TCP; o EFR32ZG23 (Z-Wave) não está em uso. Este documento
registra como o aparelho está configurado, por quê, e o que ainda está proposto
para melhorar a cobertura. Atualização de firmware e recuperação do rádio ficam em
[ZIGBEE_COORDINATOR_RECOVERY.md](ZIGBEE_COORDINATOR_RECOVERY.md).

## Configuração aplicada (28/11/2026)

| Ajuste | Valor | Motivo |
| --- | --- | --- |
| Canal de firmware (OTA → `fw_ch`) | **Release** | Em "Release + Dev" a integração do Home Assistant oferecia builds de teste como atualização disponível. O HA consulta o canal escolhido no aparelho. |
| Atualização automática do rádio | Desligada | Quem atualiza é a manutenção protegida (backup, parada do Zigbee2MQTT, restauração verificada). |
| Fuso horário | `<-03>3` (Brasília) | Estava em horário do Leste Europeu; o modo noturno e o horário de verificação OTA usam o relógio do aparelho. |
| Estatísticas ao fabricante | Desligadas | Não há necessidade de telemetria externa. |
| Login do painel web | Ligado | Sem login, qualquer aparelho da rede local podia trocar a configuração ou gravar firmware no coordenador. |
| Lista de IPs do socket Zigbee | Somente o Raspberry Pi | Só o Zigbee2MQTT do Pi pode abrir o socket do coordenador. O painel web continua acessível pela rede local, com login. |
| Senha do Wi-Fi reserva (Fallback AP) | Ligada | Se o cabo de rede cair, o aparelho abre uma rede Wi-Fi própria; antes ela ficava aberta. |
| Servidores de hora | Mantidos | `pool.ntp.org` e `time.google.com`. |

Nenhum desses ajustes reiniciou o aparelho ou derrubou o Zigbee2MQTT.

### Onde ficam as credenciais

- O usuário, a senha do painel e a senha do Wi-Fi reserva ficam somente no host, em
  `.local-secrets/slzb-web-credentials.json` (modo 600, fora do Git).
- A integração SMLIGHT do Home Assistant guarda o mesmo login (foi reautenticada
  após a ativação).
- A manutenção de firmware (`scripts/zigbee-firmware-maintenance.mjs`) roda o SDK
  `pysmlight` dentro do contêiner do HA. Quando o aparelho pede login, ela usa a
  credencial que a integração SMLIGHT guarda para aquele endereço. A senha fica em
  um lugar só e não passa por argumentos nem pela entrada padrão. Sem credencial
  válida, a consulta falha fechada e nenhum firmware é gravado.

Para trocar a senha: altere no painel (Security), atualize o arquivo em
`.local-secrets/` e reautentique a integração SMLIGHT no HA.

## Diagnóstico de cobertura (28/11/2026)

Mapa de rede bruto pedido ao Zigbee2MQTT (`bridge/request/networkmap`, só leitura):

- Rede com 8 dispositivos: 5 roteadores (relés e lâmpadas na tomada) e 3 dispositivos
  a bateria.
- Canal **26**, potência de transmissão **20 dBm** (o máximo do CC2674P10).
- Os roteadores da varanda e do jardim aparecem com LQI 0–1 no enlace direto com o
  coordenador; o relé do portão fica entre 60 e 100 e o refletor do portão dos carros
  passa de 90. Os roteadores mais distantes se apoiam no relé do portão.
- Vários relés Tuya TS0001 não respondem à consulta de tabela de rotas
  ("Failed to execute routing table"). Isso é limitação conhecida desses
  firmwares, não falha do coordenador.
- O controlador de infravermelho dorme e não aparece em nenhum enlace no mapa.

O Node-RED já varre as tabelas de rotas de hora em hora, guarda o histórico de
caminhos (`zigbee_paths_v1`) e usa esses caminhos para reconfigurar os roteadores
quando um dispositivo cai, com limite de tentativas
(ver [ZIGBEE_HEALTH_NOTIFICATIONS.md](ZIGBEE_HEALTH_NOTIFICATIONS.md)).

## Melhorias propostas (dependem de aprovação)

Estas mudanças exigem reinício do Zigbee2MQTT, migração da rede ou credencial nova,
por isso não foram aplicadas.

1. **Sair do canal 26.** Muitos dispositivos (principalmente Tuya/Telink) reduzem a
   potência ou têm sensibilidade pior no canal 26, por limite regulatório. Proposta:
   fazer uma varredura de energia no SLZB durante a janela de manutenção, cruzar com
   os canais do Wi-Fi da casa e migrar para 15, 20 ou 25. O Zigbee2MQTT 2.x anuncia a
   troca de canal à rede; roteadores acompanham, mas aparelhos a bateria podem
   precisar ser pareados de novo.
2. **Mais um roteador no caminho da varanda e do jardim.** Uma tomada Zigbee entre o
   coordenador e essas lâmpadas cria um caminho melhor que o enlace direto de LQI 1.
   Posicionar o SLZB mais alto e longe de metal e do roteador Wi-Fi também ajuda.
3. **Cobertura visível no HA a partir das varreduras que já existem.** O fluxo de
   caminhos já consulta as rotas toda hora; falta guardar o LQI de cada enlace e
   publicar no HA (painel Sistema) o enlace mais fraco por dispositivo. Avisar só
   quando um dispositivo piorar de faixa, seguindo a regra "resolvido some". Assim
   dá para medir o efeito das propostas 1 e 2 em vez de adivinhar.
4. **Login no painel do Zigbee2MQTT (porta 8080).** Hoje o painel web do
   Zigbee2MQTT abre sem senha para qualquer aparelho da rede local e permite
   parear, remover e reconfigurar dispositivos. O Zigbee2MQTT protege o painel
   com `frontend.auth_token`. Como isso cria uma credencial nova e reinicia o
   Zigbee2MQTT, depende de autorização explícita do proprietário.
