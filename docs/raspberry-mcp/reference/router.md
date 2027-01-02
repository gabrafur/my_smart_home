# Roteador da casa

[Português (principal)](router.md) · [English](router.en.md)

A Eva (pelo MCP), o Home Assistant e o Node-RED leem e acionam o roteador principal
(TP-Link Archer C6 v4) por um único broker Root. A senha de administrador do roteador
fica só nele. Quem chama recebe visões sanitizadas: nenhum MAC, IP ou chave do Wi-Fi.

O ponto de acesso separado não está coberto, porque é gerenciado pelo app Omada e não tem API. Os aparelhos
Wi-Fi ligados a ele aparecem no roteador como **cabo**, porque o roteador só enxerga o
cabo do AP.

## Por que um broker e não um "SSH"

O Archer C6 não tem SSH, linha de comando, SNMP ou API oficial: só a interface web.
O firmware 1.14.30 usa o protocolo "MER" (`/?code=…&asyn=…`, corpo AES depois de troca
RSA) por HTTPS com renegociação TLS antiga e handshake SHA-1. O broker usa o cliente
C80/C24 da biblioteca `tplinkrouterc6u` 5.40.0 (mesma família de protocolo, código
revisado, hashes fixados em `requirements.lock`). Um adaptador TLS limitado à URL do
roteador está em `mer.py`.

Um repasse genérico da interface entregaria a configuração inteira, inclusive a senha do Wi-Fi. Por
isso o broker oferece leituras fechadas e seis ações. A sexta, `set_guest`, só atende a casa ([Rede de convidados](#rede-de-convidados)).

## Arquitetura

```
Eva (router_read / router_action) ─ MCP ─ /run/raspberry-mcp/router.sock ─┐
Home Assistant ─ scripts roteador_* ─ /config/.router-requests/*.json ─ path unit ─┤ broker.py (usuário raspberry-router)
Node-RED ─ chama os scripts do HA (origem: nodered) ─────────────────────────────┘   │ trava única de sessão
                                                                                      │ login → leituras → logout
timer 5 min ─ broker.py --collect ─ /config/.router-status/snapshot.json ─ sensores roteador_*
```

- Usuário de sistema `raspberry-router`, `StateDirectory=/var/lib/raspberry-router`
  (0700). Lá ficam o retrato do roteador, o registro de aparelhos (com os MACs, para
  bloquear e desbloquear), o histórico de ações e a chave dos pseudônimos.
- A rede do broker só alcança o gateway (`IPAddressAllow` com o endereço gravado pelo
  instalador). O repositório não guarda o IP do roteador.
- O roteador aceita uma sessão de administrador por vez. Todas as sessões do broker
  passam por uma trava, e as leituras reaproveitam o retrato de até 60 s. Se você estiver
  no painel web e o login falhar, a leitura devolve o último retrato com
  `source: stale_cache` e `available: false`.

## Leitura: `router_read`

| `view` | Conteúdo |
| --- | --- |
| `summary` (padrão) | internet (PPPoE, conectada, tempo no ar, contadores), os dois rádios, portas, contagem de clientes, aparelho com sinal mais fraco, controle de acesso |
| `clients` | lista paginada (`page_size` até 50, `offset`/`next_offset`) com filtros `band`, `status` e `search` |
| `client` | um aparelho (`client_id`) e seus eventos online/offline de 7 dias |
| `radios` | por banda: canal configurado × em uso, largura, modo, potência, convidados/IoT |
| `ports` | WAN e LAN1–4 com link, velocidade e duplex |
| `log` | log do roteador com IP e MAC mascarados; horário relativo ao boot do roteador |
| `actions` | ações recentes (origem, resultado, conferência) e orçamento restante |

Cada resposta traz `collection.source` (`live`, `cache` ou `stale_cache`), `observed_at`,
`age_seconds`, `available` e `collection_error`. Os valores são os que o roteador
informou na coleta. O sinal (`signal`) é a média bruta do roteador naquele momento: maior é mais
forte, e a unidade não é documentada (não é dBm; observado de 21 a 63). Ele não tem horário próprio
de medição. O tempo conectado vem do roteador em minutos e é convertido para segundos.

`ports_coverage` informa a cobertura do estado físico das portas. Se a tabela inteira indica
portas desligadas enquanto a WAN está conectada, o broker publica `link: null` nas portas,
com a razão `router_port_table_conflicts_with_wan`. Quando a contradição é só na WAN,
as leituras das outras portas são preservadas. O Home Assistant exibe a contagem como
desconhecida se alguma porta observada tem estado indeterminado.

Por aparelho: nome, `client_id` (pseudônimo estável, HMAC do MAC com chave local),
banda, online, bloqueado, sinal (só Wi-Fi), taxas do enlace, tempo conectado, primeiro e
último avistamento, quedas em 24 h e 7 dias e `status`:
- `new`: visto pela primeira vez há menos de 24 h. O `new_reason` diz se é a primeira
  vez (`first_time_seen`) ou se é um endereço aleatório (`random_address_new_identity`,
  com `identity_uncertain: true`).
- `returning`: aparelho conhecido que voltou depois de cair.
- `known`: aparelho conhecido.

O histórico começa na instalação (`history_since`).

**Presença:** por decisão do proprietário (29/11/2026), a Eva vê todos os aparelhos com
nome, inclusive celulares, e portanto quem está em casa e desde quando. Ver
[Exposição de entidades](../../EXPOSICAO_ENTIDADES_EVA.md#roteador-presença-por-decisão-do-proprietário).

## Ações: `router_action`

Duas fases. `phase=prepare` com `action` e `params` devolve o `action_id`, o impacto em
palavras e a validade (10 min). A Eva mostra o impacto ao proprietário e só depois da
confirmação chama `phase=apply` com o `action_id`.

| Ação | Parâmetros | Conferência | Limite (24 h / espaçamento) |
| --- | --- | --- | --- |
| `reboot` | nenhum | `sent`; vira `confirmed` quando o tempo no ar da internet reinicia depois do envio | 2 / 1 h |
| `reconnect_wan` | nenhum | `wan -linkDown` e `wan -linkUp` (o `linkUp` sempre roda); `confirmed` quando volta conectada com tempo no ar < 120 s | 4 / 10 min |
| `set_channel` | `band` 2g/5g, `channel` (0 = auto), `width` auto/20/40/80 (80 só em 5g) | canal precisa estar na lista do roteador (`wlan channelList`); relê a configuração e o canal em uso | 6 / 5 min |
| `block_client` | `client_id` | lista negra do controle de acesso (`advanced bm -add`); confere a lista | 20 / 10 s |
| `unblock_client` | `client_id` | `advanced bm rule -del`; confere a lista | 20 / 10 s |

- Cada ação é registrada antes do envio, enviada uma vez e conferida. Nunca há
  reenvio automático: depois de `unconfirmed` ou `uncertain`, leia `view=actions`.
- Os limites valem para todas as origens juntas (`mcp`, `home_assistant`, `nodered`).
- Aparelhos protegidos contra bloqueio: o próprio Raspberry (pelos MACs das interfaces) e os
  nomes em `protected_names` (AP, coordenador Zigbee).
- O bloqueio exige o controle de acesso ligado em modo lista negra. O broker nunca liga o
  controle nem troca de modo.
- Uma recusa na conferência (`channel_not_allowed`) não consome orçamento.

## Home Assistant e Node-RED

Pacote [`roteador.yaml`](../../../homeassistant/packages/roteador.yaml):

- Sensores (leem o arquivo de status, nunca o roteador): `sensor.roteador_internet`,
  `sensor.roteador_wi_fi_2_4_ghz_canal`, `sensor.roteador_wi_fi_5_ghz_canal`,
  `sensor.roteador_clientes_conectados` (lista com nome, `client_id`, banda e status),
  `sensor.roteador_portas_com_link` e `sensor.roteador_ultima_acao` (com orçamentos).
  O sinal por aparelho fica fora dos atributos para o recorder gravar só transições. A
  Eva o lê com `router_read`.
- Scripts: `script.roteador_reiniciar`, `script.roteador_reconectar_internet`,
  `script.roteador_mudar_canal` (banda, canal, largura), `script.roteador_bloquear_aparelho`
  e `script.roteador_desbloquear_aparelho` (`client_id`). Eles gravam um pedido em
  `/config/.router-requests/`, e o host o executa em segundos. O resultado aparece em
  `sensor.roteador_ultima_acao` e em `/config/.router-status/results/<id>.json`.
- No Node-RED, chame esses scripts pelo nó de ação do HA com `origem: nodered`. A
  confirmação é do fluxo; os limites e o histórico continuam no host.

As duas pastas ficam fora do Git (`.gitignore`). O retrato é marcado indisponível depois de 15 min sem coleta.
O estado WAN exige uma leitura explícita do firmware. Um campo ausente ou
indeterminado deixa o sensor indisponível. Se o Home Assistant voltar a ler
um retrato ainda válido, `observed_at` continua sendo o horário original da
amostra. O coletor usa esse horário para comprovar frescor, mesmo quando
`written_at` avança. A retomada da coleta, por si só, não comprova reconexão WAN.

## Rede de convidados

O serviço está instalado desde 01/01/2027. O painel, os scripts e o fluxo do Node-RED ainda não. Ligar a rede nunca foi testado no roteador real. O proprietário pediu um botão, a lista
de quem está conectado e uma rede sem senha, por ser temporária.

- O painel chama `script.rede_convidados` com 3, 6 ou 12 horas, ou 0 para desligar. A aba `rede_convidados` do Node-RED guarda a hora
  de desligar, inclusive ao reiniciar, e chama `script.roteador_rede_convidados`.
- O broker escreve só o campo liga/desliga (`bEnable`) das redes de 2,4 e 5 GHz e lê de volta, uma tentativa por banda. Se a leitura não mostrar as duas ligadas, ele tenta
  fechar as duas e informa o estado de cada uma. Fechamento sem prova é tentado de novo a cada coleta, de 5 em 5 min,
  antes de qualquer outra leitura.
- Os pedidos do painel são gravados um por vez e atendidos na ordem em que chegaram. Um desligar não é ultrapassado por um ligar antigo.
- Ligar exige a hora de desligar, de no máximo 12 horas mais 10 minutos de folga; sem ela, o broker recusa. Ligar tem limite de 40 pedidos em 24 h, 20 s entre eles. Desligar
  não tem limite.
- O broker guarda essa hora. Se ela passou há 15 minutos e a rede não aparece desligada nas duas bandas, a coleta seguinte (a cada 5 min) manda desligar. Isso só
  cobre Node-RED ou Home Assistant parados; no dia a dia quem desliga é o Node-RED.
- O Node-RED repete só o desligar: a cada 5 min e, depois de quatro tentativas, a cada hora. Sem confirmação em 15 min, avisa no celular uma vez.
- `sensor.guest_network` tem `on`, `on_no_end`, `off`, `turning_on`, `turning_off`, `stuck_on` ou `no_reading`, com hora de desligar e contagem.
  `on_no_end` é a rede ligada fora do painel. O fluxo não a desliga sozinho.
- A lista de aparelhos fica em `sensor.roteador_rede_de_convidados`. Ela muda a cada 5 min, na coleta do roteador.
- A Eva e o Duet leem estado, hora e contagem, e os aparelhos por `router_read`. Não ligam a rede: `router_action` recusa `set_guest`
  e o serviço de controle nega os dois scripts.

**Antes do primeiro uso**, o proprietário ajusta uma vez no aplicativo ou na página do roteador, nas duas bandas: nome da rede, segurança sem
senha e as opções de convidados verem uns aos outros e acessarem a rede local, as duas **desligadas**. O broker não lê nem muda esses
campos. Confira o isolamento com um celular na rede de convidados: Home Assistant, roteador e câmeras não podem abrir.

Uma rede sem senha aceita quem estiver no alcance e não cifra o Wi-Fi. Por isso ela sempre tem hora para acabar.

**Pontos de acesso Omada.** Ficam de fora, porque o aplicativo não oferece comando à casa. O painel tem um lugar reservado para quando houver
controlador. Antes de ligar a integração, siga o [cuidado com o firmware](../../OMADA_AP_FIRMWARE.md#antes-de-ligar-uma-fonte-da-versão-instalada).
A rede de convidados neles precisa do mesmo isolamento e da mesma hora para desligar.

## Instalar, verificar, reverter

Operador Root [`install.py`](../../../scripts/raspberry-mcp/router/install.py) com
`prepare`, `apply`, `verify`, `upgrade` e `rollback`, uma invocação por verbo:

- O `upgrade` troca broker, rota ou unidades instalados só quando os bytes atuais são de uma
  versão anterior conhecida (`PREVIOUS`; na política, o mesmo conteúdo sem o limite de `set_guest`), guarda a versão antiga e não reinicia nada.

- O `apply` cria o usuário de sistema, o venv em `/usr/local/lib/raspberry-router/venv`
  (só a partir das wheels locais com os hashes do `requirements.lock`), a política com o
  gateway do host, as unidades systemd (socket, timer de 5 min, path de pedidos) e as
  pastas do HA.
- Ele também envolve a rota MCP (`private-content-route.mjs`) por compare-and-swap. O
  frontend carrega a rota por conexão, então nada é reiniciado.
- O `verify` faz uma leitura real e confere o arquivo de status.
- O `rollback` restaura a rota e remove unidades e arquivos. O estado em
  `/var/lib/raspberry-router` fica preservado.

Para tirar o controle com urgência, troque `enabled` para `false` na política instalada:
as ações são recusadas e as leituras continuam. `revoked: true` corta também as leituras.

## Testes

- `scripts/raspberry-mcp/router/test_broker.py`: roteador falso no formato real do
  firmware. Cobre sigilo de MAC, IP e senha, cache, retrato antigo, novo × conhecido ×
  reconexão, paginação, duas fases, validade, orçamento compartilhado, conferência de
  canal, reconexão, bloqueio, protegidos, rede de convidados e pedidos do HA.
- `router/router-route.test.mjs`: argumentos fechados e reply perdido = `uncertain`.
- `homeassistant/tests/test_router_tools.py`: leitor de status e gravador de pedidos.

A sessão real com o roteador só é validada no Pi (`install.py verify`).
