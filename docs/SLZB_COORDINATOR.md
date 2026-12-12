# Coordenador SMLIGHT SLZB-MRW10U

[Português (principal)](SLZB_COORDINATOR.md) · [English](SLZB_COORDINATOR.en.md)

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

## Melhorias executadas e decisões (28–29/11/2026)

### Canal: fica no 26

Antes de trocar, a varredura Wi-Fi feita pelo próprio SLZB (o ESP32 do aparelho,
no local do coordenador, sem mexer no rádio Zigbee) encontrou 7 redes, todas nos
canais Wi-Fi 1, 2, 5 e 6. Nada nos canais 9 a 13. O canal Zigbee 26 (2480 MHz)
já está numa faixa limpa, então mudar para 25 ou 20 não reduziria interferência.
O ganho possível (alguns chips limitam a potência no canal 26) é incerto, e o risco
é concreto: aparelhos a bateria podem precisar ser pareados de novo depois de uma
migração. Decisão: **manter o canal 26**. Se um dia aparecer Wi-Fi nos canais 11–13
perto do coordenador, refazer a varredura antes de decidir.

### Cobertura por dispositivo no Home Assistant

O fluxo de caminhos do `monitoramento_zigbee` já pede o mapa de rede de hora em hora.
Agora ele também publica, por descoberta MQTT retida:

- `sensor.zigbee_coverage_<dispositivo>`: o melhor LQI daquele dispositivo (o enlace
  mais forte com qualquer vizinho, em qualquer direção). Sem enlace no mapa (por
  exemplo, sem energia ou dormindo) fica `unknown`, nunca zero.
- `sensor.zigbee_coverage`: o pior desses valores, com os atributos
  `weakest_device`, `devices_with_link`, `devices_without_link` e `scanned_at`.

Um mapa sem enlace utilizável não sobrescreve o último valor. O TESTE do canvas
termina no dry-run. Não há alerta por queda de LQI: o valor oscila naturalmente e
uma queda real já é alertada pelo monitor de disponibilidade. Os sensores servem
para comparar antes e depois de mudanças físicas, como a proposta abaixo.

Primeira leitura (29/11, 12:19 UTC): pior ponto `refletores_jardim` (42),
`lampada_varanda` 51, controlador IR 51, demais entre 118 e 206.

### Login no painel do Zigbee2MQTT

O painel web (porta 8080) exige o token configurado em `frontend.auth_token`. O
token fica em `.local-secrets/zigbee2mqtt-frontend-token.txt` (modo 600) e na
configuração do Zigbee2MQTT, que não é versionada. A conexão sem token é recusada
(código 4401). A cópia da configuração anterior ficou em
`/var/lib/zigbee-coordinator-recovery/` (somente root). A troca reiniciou o
Zigbee2MQTT uma vez, sob a trava de manutenção diária; a rede voltou com o mesmo
coordenador (`resumed`) e todos os dispositivos com energia online.

### O que continua físico

**Mais um roteador no caminho da varanda e do jardim.** Uma tomada Zigbee entre o
coordenador e essas lâmpadas cria um caminho melhor que os enlaces atuais.
Posicionar o SLZB mais alto e longe de metal e do roteador Wi-Fi também ajuda. Os
sensores de cobertura mostram se a mudança funcionou.

## Queda de energia

O que mantém a rede sem precisar parear dispositivos de novo:

- **Rádio:** o CC2674P10 guarda rede, chaves e contador de quadros na memória
  interna do SLZB, que não se perde sem energia.
- **Identidade fixa:** canal, PAN ID, PAN ID estendido e chave de rede estão na
  configuração do Zigbee2MQTT. Ele não forma uma rede nova por conta própria; se a
  memória do rádio vier vazia, restaura do `coordinator_backup.json`.
- **Backups:** o Zigbee2MQTT regrava o backup do coordenador a cada ~15 minutos; o
  adaptador de recuperação guarda uma cópia validada (`last-good.json`) com todos os
  dispositivos; o banco `database.db` é gravado de forma atômica (arquivo temporário
  e renomeação). O backup externo diário leva tudo para fora do Pi.
- **Volta da energia:** roteadores guardam os dados da rede e reentram sozinhos;
  dispositivos a bateria voltam a se associar a um roteador vizinho. Se o Pi subir
  antes do SLZB, o contêiner tem `restart: always` e o adaptador de recuperação
  reconecta com tentativas limitadas.
- **Evidência real:** a gravação do firmware do núcleo em 28/11 reiniciou o SLZB; a
  rede voltou confirmada, sem pareamento.

Limites: um corte pode corromper o cartão SD do Pi (os backups cobrem a restauração,
mas um nobreak para Pi, SLZB e roteador elimina esse risco) e alguns aparelhos Tuya
voltam ao modo de pareamento depois de várias quedas seguidas em poucos segundos.

## Marcadores de manutenção

O adaptador de recuperação considera manutenção em andamento quando há uma trava
diária ou de backup ocupada, um firmware em gravação, uma restauração do rádio ou o
marcador `.docker-auto-update.lock`. Esse marcador só conta quando contém o PID de
um processo vivo e tem menos de 6 horas, a mesma regra do próprio atualizador. Em
28/11 um arquivo vazio criado por engano (`flock -n` cria o arquivo) deixou a
manutenção marcada como ativa por ~12 horas e bloqueou as varreduras de rota e a
recuperação. Para verificar travas, use `ls`, `stat` ou `/proc/locks`, nunca
`flock` num arquivo que talvez não exista.

## Para a Eva

As entidades do SLZB, do Zigbee2MQTT e de cobertura ficam disponíveis para a Eva pela
ferramenta somente leitura `ha_states_read`, cuja lista de entidades é mantida pela
política de exposição do MCP.
