# Painel Câmeras: câmeras ao vivo

[Português (principal)](SEGURANCA_CAMERAS.md) · [English](SEGURANCA_CAMERAS.en.md)

> Instalado em 02/01/2027: telas, cartões e leituras. As partes do Node-RED descritas aqui entram em instalações próprias;
> até lá, os quadros delas mostram que ainda não há leitura.

O painel **Câmeras** (barra lateral, `/house-cameras-pt`) mostra as câmeras
do CFTV ao vivo, pelo NVR. A cópia em inglês, **Cameras**
(`/house-cameras`), é só para administradores, como as demais cópias
(veja [DASHBOARDS.md](DASHBOARDS.md)). A fonte é
`homeassistant/dashboards/seguranca.yaml`. A cópia em inglês é gerada por
`node scripts/dashboard-i18n.mjs`.

## Acessos e estado

Este painel tem só câmeras e gravações. Portões, acessos, alarme e gravador ficam em Casa › Segurança
(`/house-home-pt/security`), para onde o System aponta. Os botões dos portões ficam só no Início. A Home abre sem vídeo. Preserve as duas rotas em storage e a visibilidade existente
de Gravações pelo caminho da vista, mesmo se mudar a ordem. Nunca substitua o painel ativo por uma exportação
YAML sem o filtro de usuários.

Casa e System leem `sensor.security_overview` em MQTT nodered/security/summary com validade de 120 s.
A disponibilidade do rádio é um dado separado do Zigbee2MQTT. No TS0203, rádio online sem valor de contato
significa posição desconhecida. Compare a publicação do dispositivo e o histórico do HA na próxima transição natural.
Só um informe recente do contato no HA permite mostrar fechado ou não fechado. A hora do informe não comprova
a hora da medição física. Não se deduz posição pelo relé, direção de movimento ou abertura completa.
O ping não comprova vídeo nem gravação.

Em `monitoramento_cftv`, confira o grupo 0 antes da ativação. Prazos iniciais sem fechar de 300 s na garagem,
180 s em pedestres e 1800 s no escritório. Informe antigo (mais de 25 h) perde a confirmação. Informe ausente com rádio online
aguarda 1 h. Bateria baixa (sinalização do aparelho ou abaixo de 25%) aguarda 5 min. Retorno em 120 s.
O monitor Zigbee trata a queda do rádio. Uma lacuna acima de 90 s reinicia a contagem. Execute A1 a A11 em ordem e A1 para limpar. Rode
`node nodered/tools/test-cctv-monitor-flow.mjs`. Confira entrega simulada sem MQTT ou push.
Confira estados e histórico separados de `sensor.security_access_*` após a revisão normal de exposição da Eva.
Valide pelo MCP e por recibos independentes antes de afirmar entrega. Para incluir outro acesso, revise fonte,
política, tópico do rádio, estado publicado, nomes, prazos e simulação isolada nos dois idiomas.
Porta principal e porta lateral (600 s) e os dois quartos (0, sem aviso de aberto) já estão na política em
`future_contacts`: entram sozinhos quando o contato existir no HA com o nome previsto ([DASHBOARDS.md](DASHBOARDS.md)).
Mantenha os nomes das câmeras alinhados ao gravador.

## Arquitetura

```text
câmeras ──(ONVIF/RTSP, inalterado)──► NVR ──RTSP──► go2rtc embutido no HA ──WebRTC──► navegador/app
                                       (grava)      (repassa, sem transcodificar)
```

- **Fonte única: o NVR.** O HA lê os canais do gravador e não fala com as
  câmeras. As contas ONVIF que o NVR usa com as câmeras, a gravação contínua,
  o bitrate, o FPS, a resolução e os codecs ficam intactos.
- **go2rtc embutido no HA** (integração `go2rtc`, ativa por `default_config`).
  Ele abre a conexão RTSP só enquanto alguém assiste e compartilha uma
  conexão por canal entre todas as telas abertas. Entrega o vídeo por WebRTC
  ao navegador sem transcodificar. Nenhum contêiner novo foi criado.
- **Entidades Generic Camera**, uma por fluxo:
  - `camera.cftv_NN`: fluxo secundário H.264 (640×360, 10 FPS), usado no
    mosaico;
  - `camera.cftv_NN_hd`: fluxo principal H.265 (2560×1440), usado na vista
    individual. O navegador decodifica o H.265.
  - `NN` é o canal do NVR. O nome visível ("01 Portões Frontais") fica no
    registro de dispositivos e é igual ao rótulo que o NVR grava na imagem.
- **Por que não ONVIF no HA:** a integração ONVIF do HA aceita só perfis
  H.264, então perderia o fluxo principal H.265, e ainda assinaria eventos do
  NVR. Fica para a fase de telemetria.
- **Por que não Frigate agora:** a primeira entrega não depende de detecção.
  Frigate e reconhecimento facial seguem no backlog.

## Credenciais

- O NVR tem um usuário próprio para o HA, com permissão de **visualização ao
  vivo e reprodução** em todos os canais: sem configuração, PTZ, áudio
  bidirecional, exclusão de gravações ou gestão de usuários. O item fica no
  Bitwarden. A reprodução foi acrescentada à mesma conta para a aba
  Gravações, a pedido do proprietário.
- O proprietário digita usuário e senha no formulário da Generic Camera. O
  agente preenche só a URL, sem credencial, e as opções. O HA guarda a
  credencial no próprio armazenamento, fora do Git. URLs RTSP com credencial
  não aparecem em painel, log nem documentação.
- O snapshot CGI do NVR recusa essa conta. As entidades ficam sem
  "Still image URL", e a miniatura sai do próprio fluxo.

## Disposição

As abas de mosaico seguem o desenho dos painéis Casa e Sistema: vista em
seções, título de seção com ícone e cartões com o mesmo espaçamento.
Medida no navegador do PC (viewport CSS). Câmeras, Área interna e vista
individual foram medidas no painel em português com 8 câmeras (22/12/2026);
Área externa e Gravações, que não mudaram com a câmera 08, na cópia em inglês:

| Tela | Câmeras | Área externa | Área interna | Vista individual | Gravações |
|---|---|---|---|---|---|
| 1366×768 | 3 + 5 por fileira, termina em 463 px | 2 colunas, 706 px | 3 + 2, 508 px | 16:9, 681 px | 2:1, 709 px |
| 1440×900 | 3 + 5, 485 px | 2 colunas, 747 px | 3 + 2, 536 px | 16:9, 722 px | 16:9, 820 px |
| 1920×960 | 3 + 5, 618 px | 3 colunas, 404 px | 5 colunas, 286 px | 2:1, 888 px | 9:4, 893 px |
| monitor largo 2048×684 | 3 + 5, 617 px | 3 colunas | 5 colunas | 3:1, 653 px | 7:2, 666 px |

Nenhuma aba rola nessas telas.

- **Câmeras:** título "Área externa" (`mdi:road-variant`) com 01–03 numa
  fileira de 3 e título "Área interna" (`mdi:home-outline`) com 04–08 numa
  fileira de 5. No celular em pé, 1 e 2 colunas.
- **Área externa** e **Área interna:** a mesma seção com mais espaço por
  câmera. Em telas comuns, a externa em 2 colunas (2 + 1) e a interna em 3
  (3 + 2); a partir de 1,9:1 ou com altura até 500 px, uma fileira de 3 ou
  5; uma coluna no celular em pé.
- A seção ocupa no máximo três colunas de seção (cerca de 1.560 px), como
  nos outros painéis. As grades usam `visibility` com media query: a grade
  oculta não é desenhada e não abre vídeo.
- Cada bloco é um `picture-glance`. O nome fica numa faixa fina à esquerda e
  não cobre o rótulo que o NVR grava no canto direito do vídeo. Enquanto o
  vídeo carrega, o nome já identifica o bloco.
- **Tocar** abre a vista individual em HD; a seta volta ao mosaico.
  **Manter pressionado** abre o diálogo nativo já no fluxo HD, com
  picture-in-picture e som.
- **Tela cheia num toque (dono, 30/12/2026).** O botão no canto de cada bloco,
  ou um toque no vídeo da vista individual, abre a tela cheia já com a imagem
  do bloco e troca para o HD quando ele começa. No iPhone, que não oferece
  tela cheia para páginas, o vídeo ocupa a página inteira.
- **Sempre deitada (dono, 02/01/2027).** Com o celular ou o tablet em pé, ou com
  a rotação travada, a tela cheia gira a imagem e os botões em 90 graus: basta
  virar o aparelho para a esquerda, sem destravar a rotação. No computador a
  imagem não gira. O vídeo usa toda a altura, em fundo preto.
- **Portão na câmera da garagem (dono, 31/12/2026).** A página da câmera 07 e a
  tela cheia dela, aberta de qualquer painel, mostram se o portão dos carros
  está aberto ou fechado e o botão **Abrir ou fechar**. Ele aciona o mesmo
  botão do Início, sempre com pergunta, um pedido por confirmação, e avisa se a
  imagem ainda não é ao vivo. O bloco do mosaico fica sem botão, para um toque
  sem querer só abrir a câmera. O relé não aparece em nenhuma tela.
- **Vista individual** e **Gravações** usam `panel`, para o vídeo usar a
  largura toda. A proporção do cartão segue a da tela (16:9 em telas comuns
  até 3:1 ou 4:1 em monitores largos e no celular deitado), e o vídeo fica
  inteiro (`fit_mode: contain`), com faixas laterais quando a tela é mais
  larga que o vídeo.

## Foto enquanto o vídeo abre

Cada câmera mostra a última foto até o vídeo começar, no Início e no painel
Câmeras (dono, 30/12/2026).

- O grupo 7 da aba `monitoramento_cftv` pede `camera.snapshot` do fluxo
  secundário a cada 15 minutos, uma câmera a cada 10 s, só com o NVR
  respondendo. Se uma rodada falhar, a foto seguinte ainda chega a tempo.
- O arquivo é um só por câmera, em `/media/cameras`, dentro do contêiner. Some
  quando o contêiner é recriado, não vai para backup nem para o Git e só abre
  para quem entrou no Home Assistant.
- `custom:camera-still-card` envolve o cartão nativo. A foto traz sempre
  “Foto · há N min” e não aparece com 30 minutos ou mais, pela hora do
  servidor.
- A foto depende do go2rtc. Se `camera_proxy` responder 500, o go2rtc está no
  defeito de partida ([home-assistant/core 196147](https://github.com/home-assistant/core/issues/196147)):
  o grupo 8 da aba o recarrega 60 s após o Home Assistant iniciar. Confira uma
  câmera com resposta 200 antes de aceitar as fotos.
- Grave só o fluxo secundário e não amplie o histórico: isto não é gravação.

## Gravações

A aba **Gravações** volta no tempo pelo próprio NVR, sem cópia no Raspberry.

- `camera.cftv_reproducao` é uma Generic Camera cujo endereço RTSP é um
  modelo: `cam/playback` do NVR, canal escolhido em
  `input_select.cftv_reproducao_camera`, início em
  `input_datetime.cftv_reproducao_inicio` e fim uma hora depois. A
  credencial é a mesma conta do HA, digitada pelo proprietário.
- O título e três blocos (tile) seguem o desenho do painel Casa: **Câmera**
  (lista no próprio bloco), **A partir de** (toque abre o diálogo nativo de
  data e hora) e **Assistir** (toque liga ou desliga o vídeo).
- Um vídeo aberto não muda de horário sozinho. Trocar a câmera recria o
  vídeo na hora; para outro horário, desligue e ligue **Assistir**.
- Testado: 07 às 19:00, 03 às 18:30 e 19:15, 06 às 18:00 e 19:15, em
  2560×1440 H.265 com o horário certo no rótulo do NVR; primeiro quadro em
  cerca de 4 a 5 s.
- Por decisão do proprietário (21/12/2026), veem a aba os administradores e
  uma pessoa autorizada; outras contas, inclusive as acrescentadas depois, não. A
  implantação põe `visible` na vista com esses usuários, lidos da lista do
  HA, nos dois painéis; os ids de conta não vão para o Git. Um administrador
  novo exige nova implantação.
- `visible` só esconde a aba. O HA não tem permissão por entidade: quem
  entra no HA consegue abrir `camera.cftv_reproducao` pela busca ou pelo
  endereço da vista. O controle real é a permissão de reprodução da conta do
  HA no NVR.
- Mudar quem vê as gravações é mudança de acesso (alto risco): exige revisão
  independente, aprovação do proprietário no Home Assistant e segunda
  confirmação.
- A câmera de reprodução não aparece para a Eva (o domínio `camera` fica só
  com estado).

## Implantação

Os painéis estão em **modo storage**. Foram criados pela sessão
administrativa do HA (`lovelace/dashboards/create`) e preenchidos com
`lovelace/config/save` a partir do JSON gerado pela fonte YAML. Esta conta
de agente não grava na configuração de produção do HA. Assim o painel
entrou no ar sem reiniciar o HA.

- Para atualizar: edite `seguranca.yaml`, rode
  `node scripts/dashboard-i18n.mjs` e o teste, e publique o JSON de cada
  idioma com `lovelace/config/save` (`url_path` `house-cameras-pt` e
  `house-cameras`).
- **Não registre** esses `url_path` em `configuration.yaml` enquanto as
  cópias storage existirem: o HA recusaria o painel duplicado. Para migrar
  para YAML, apague antes os dois painéis storage.

## Desempenho

O Raspberry 5 atende a casa. Leituras de 20 s com `/proc`, `ss` e
`/sys/class/net`:

| Situação | CPU go2rtc | Sessões RTSP com o NVR | Rede (entrada) |
|---|---|---|---|
| Painel fechado | 0% | 0 | — |
| Mosaico com 7 canais | ~3% de um núcleo | 7 (uma por canal) | ~1,6 Mbit/s |
| Uma vista HD (H.265 4 MP) | ~2% de um núcleo | 1 | ~9,6 Mbit/s |

- O Início do painel Casa mostra quatro prévias ao vivo (01, 04, 07 e 06) no fluxo secundário. Pela tabela, a carga esperada é
  de cerca de 1 Mbit/s, quatro sessões e quatro `ffmpeg` (~170 MB no total) enquanto a tela estiver aberta, e zero depois. É
  uma estimativa: meça na implantação. Um tablet sempre no Início mantém essa carga.
- Com a página aberta, o go2rtc do HA abre também um `ffmpeg` por canal para
  oferecer áudio Opus. Ele lê o restream local (127.0.0.1), não o NVR, e usa
  cerca de 43 MB e 0,2% de CPU cada. Esse comportamento é do HA e não é
  configurável no go2rtc embutido.
- Ao sair da vista HD, o go2rtc fecha a conexão principal em cerca de 30 s.
  Com o painel fechado, ficam 0 sessões RTSP, nenhum `ffmpeg` e 0% de CPU
  do go2rtc.

### Demora para abrir

Medido em 30/12/2026, no Chrome do PC: mosaico de 12 a 17 s e HD em cerca de
10 s. O caminho rápido (WebRTC) estava recusado em todas as câmeras com
“Stream source is not supported by go2rtc”, e o vídeo caía no HLS.

É um defeito do Home Assistant
([196147](https://github.com/home-assistant/core/issues/196147)): ao subir, ele
lê os formatos do go2rtc antes de o servidor terminar de carregar, e a lista
fica incompleta até a integração ser recarregada. O grupo 8 da aba
`monitoramento_cftv` recarrega só a integração go2rtc 60 s depois que o Home
Assistant sobe e 5 min depois que o Node-RED sobe. Recarregar ainda não foi
testado nesta casa: na implantação, meça antes e depois. Retire o grupo quando
o defeito for corrigido.

## Limitações

- H.265 depende do navegador. Chrome no Windows, Safari e Android com
  decodificação por hardware reproduzem; um navegador sem H.265 mostra erro
  na vista HD, e o mosaico em H.264 continua funcionando.
- O primeiro quadro HD leva de 4,5 a 6 s (medido nos 7 canais), o intervalo
  de quadro-chave do fluxo principal; depois segue a ~20 FPS.
- Áudio: só as câmeras 06 e 07 enviam áudio, e só no fluxo principal. O HA o
  entrega como Opus. Na vista individual o vídeo começa mudo; o diálogo
  (manter pressionado) toca com som. As outras câmeras e o fluxo secundário
  não têm áudio, e a configuração de gravação não foi alterada.

## Eva e MCP

A política de exposição da Eva
(`scripts/raspberry-mcp/eva-exposure/rules.json`) exclui o domínio `camera`
por privacidade de imagem. O broker de estados do MCP publica só o estado das
entidades `camera.*` (`coverage_state_only`). Assim, as 16 entidades entram
na cobertura do MCP sem imagem e sem URL. Nenhuma ferramenta nova foi criada.

## Alertas de falha

As entidades Generic Camera não verificam o NVR sem alguém assistindo e não
ficam indisponíveis quando um canal cai. Por isso a aba `monitoramento_cftv`
do Node-RED (`cctv_monitor_tab`, gerada por
`nodered/tools/install-cctv-monitor-flow.mjs`) usa uma sonda passiva própria e
entrega pelo observador global.

### Sonda passiva

A fonte é a integração nativa **Ping (ICMP)** do Home Assistant:

| Entidade | Alvo | Obrigatória |
| --- | --- | --- |
| `binary_sensor.cftv_nvr_online` | IP do NVR | sim |
| `binary_sensor.cftv_NN_online` | IP da câmera do canal `NN` | não |

- O ICMP não abre RTSP, não acorda o go2rtc, não usa a conta do NVR e não
  muda nada no NVR, nas câmeras, na gravação ou na rede. O endereço fica no
  armazenamento do Home Assistant; nenhum IP, URL RTSP ou credencial entra no
  Git, no fluxo, nos logs ou nos avisos.
- Avaliadas e descartadas: um teste TCP/RTSP na porta 554 exigiria o endereço
  no fluxo e uma conexão ao serviço de vídeo; a saúde do fluxo de cada canal
  (DESCRIBE RTSP ou status de canal do NVR) exige credencial e abre sessão no
  NVR. Nenhuma das duas é passiva o bastante.
- As sondas por canal são opcionais. Elas só fazem sentido se as câmeras
  estiverem na rede da casa; câmeras ligadas na rede PoE interna do NVR não
  respondem ao Ping do Home Assistant. Sem a entidade, o canal fica
  `unknown` e não gera aviso. O ICMP mostra que a câmera está na rede, não que
  o NVR está gravando aquele canal.

- **Tempo de resposta:** a mesma integração mede cada aparelho. O fluxo lê
  `sensor.cftv_<nvr|NN>_round_trip_time_average` e `_packet_loss` e publica em
  `recorder.speeds`: `fast`, `slow` (acima de `ping_slow_ms`, 100 ms), `loss`
  (perda de `ping_loss_pct`, 20%, ou mais), `offline`, `unmeasured` ou
  `unknown`. O cartão `custom:camera-ping-card`, na aba Segurança do Início,
  mostra isso em palavras, um aparelho por linha. Não gera aviso.
- **Para medir:** a integração cria esses sensores desativados. Ative a média e
  a perda de pacotes do NVR, renomeie para `sensor.cftv_nvr_*` e crie uma
  entrada de Ping por câmera, com o endereço que o NVR mostra. Sem isso, a linha
  diz “Ainda sem medição”.

### Decisão

- A cada 30 s a aba relê as sondas no cache do Home Assistant, então um
  reinício ou reconexão nunca a deixa numa leitura antiga.
- `on` = `online`; `off` = `offline` só enquanto o estado ao vivo (não
  retido) do monitor de Internet, com no máximo 180 s, comprova o caminho da
  rede local, para uma falha de rede do Raspberry Pi não parecer queda do NVR.
  Ausente, `unavailable`, `unknown`, rede não confirmada ou Home Assistant
  desconectado = `unknown`. `unknown` nunca abre nem fecha incidente.
- **Contagem:** o tempo só corre com o Home Assistant confirmado e, para
  `offline`, com a rede local também. Se um deles cair, a contagem recomeça.
- **NVR:** `offline` por 180 s abre um incidente crítico; `online` por 120 s o
  encerra com aviso de retorno.
- **Canais:** só são julgados com o NVR confirmado `online` (pré-requisito).
  O tempo sem resposta de um canal conta a partir do mais recente entre a
  mudança dele e o retorno do NVR, para câmeras ainda reiniciando depois de uma
  queda do NVR não gerarem aviso. `offline` por 300 s coloca o canal num
  incidente único dos canais; a entrada
  de outro canal avisa de novo, listando todos; um retorno parcial só atualiza
  o aviso persistente; o último retorno encerra com aviso de retorno. Um canal
  retirado da política sai do incidente sem aviso.
- **Sonda:** se a sonda obrigatória do NVR ficar 6 h sem leitura `on`/`off`
  (entidade ausente, renomeada, presa em `unavailable` ou Home Assistant fora),
  um aviso separado ao proprietário diz que o monitoramento está cego. A
  próxima leitura o remove sem push. Ele nunca abre nem fecha a queda.
- Os prazos e os nomes dos canais ficam no grupo "0. Política visível" da aba;
  um valor fora dos limites é recusado e o último válido continua valendo.
- O ciclo de vida de produção fica no contexto `persistent` e sobrevive a
  reinícios: depois de reiniciar, o Node-RED não repete o alerta nem anuncia
  um retorno falso. O TESTE usa memória separada.

### Avisos

Os avisos vão ao `observabilidade_global` como `domain_alert`, com
`observer_alert.audience: "owner"` (a falha exige alguém no local), texto em
pt-BR e en e a severidade `critical` (NVR), `warning` (canais) ou `resolved`
(retorno). O proprietário recebe push no celular e aviso persistente no Home
Assistant; o retorno remove o aviso persistente.

| Evento | Título (pt-BR) | Título (en) |
| --- | --- | --- |
| NVR sem resposta | `CFTV: gravador sem resposta` | `CCTV: recorder not responding` |
| NVR voltou | `CFTV: gravador voltou a responder` | `CCTV: recorder responding again` |
| Canal sem resposta | `CFTV: câmera sem resposta` / `CFTV: N câmeras sem resposta` | `CCTV: camera not responding` / `CCTV: N cameras not responding` |
| Canais voltaram | `CFTV: câmeras voltaram a responder` | `CCTV: cameras responding again` |
| Sonda do NVR ausente | `CFTV: monitoramento sem sonda` | `CCTV: monitoring probe missing` |

Durante a manutenção noturna, o painel continua recebendo os avisos. Se a
falha terminar antes do envio do primeiro aviso móvel, o celular não recebe
o aviso de retorno. Se apenas algumas câmeras voltarem, o aviso em espera
passa a listar as que continuam indisponíveis. Um incidente já anunciado no
celular mantém o aviso de retorno. Fora da janela, um NVR que oscila além
dos dois prazos de confirmação pode gerar dois avisos por ciclo.

### Ativação

1. O proprietário cria em Configurações → Dispositivos e serviços →
   Adicionar integração → **Ping (ICMP)** uma entrada com o IP do NVR e
   renomeia a entidade para `binary_sensor.cftv_nvr_online`. Opcionalmente,
   faz o mesmo para cada câmera (`binary_sensor.cftv_NN_online`).
2. A aba é implantada pelo plano administrativo do Node-RED, com revisão
   independente e a decisão do proprietário exigida pelo risco.
3. Para um canal novo, acrescente o número em `POLICY_DEFAULTS.channels` de
   `nodered/tools/install-cctv-monitor-flow.mjs`, regenere com
   `npm run flows:update-cctv-monitor` e crie
   `binary_sensor.cftv_NN_online`. A câmera 08 já está na fonte.

### Teste

`TESTE` na aba percorre a mesma classificação, confirmação, dedupe e ciclo de
vida até o dry-run do monitor global, sem push nem aviso persistente.
`node nodered/tools/test-cctv-monitor-flow.mjs` repete o caminho real para
queda, duplicata, `unknown`, reinício, retorno, bloqueio dos canais com o NVR
fora, entrada e saída de canais e o ciclo de produção.

## Reversão

1. Apague os painéis **Segurança** e **Security** em Configurações →
   Painéis.
2. Apague as entradas "Generic Camera" `CFTV NN …` em Configurações →
   Dispositivos e serviços.
3. Para tirar só as gravações, apague a entrada `CFTV Reprodução` e os
   auxiliares `cftv_reproducao_*` e retire a permissão de reprodução da
   conta do HA no NVR.
4. Opcionalmente, remova o usuário de visualização do NVR.
5. Para tirar os alertas, remova a aba `monitoramento_cftv` (nós
   `cctv_monitor_*`) por um plano administrativo do Node-RED e apague as
   entradas **Ping (ICMP)** `cftv_*_online`. Os avisos abertos somem com o
   retorno ou podem ser dispensados no painel.

Nenhuma configuração do NVR, das câmeras, da rede ou da gravação foi
alterada, então não há nada a restaurar nelas.

## Câmeras novas e expansão até 15

A câmera 08, Área Gourmet, entrou na área interna em 22/12/2026. Para cada
canal novo:
1. Crie as entradas Generic Camera do fluxo secundário (`subtype=1`) e do
   principal (`subtype=0`), com a mesma conta.
2. Renomeie para `camera.cftv_NN` e `camera.cftv_NN_hd`.
3. Acrescente o cartão do canal à grade da área dele, a vista individual e
   a opção em `input_select.cftv_reproducao_camera` com o cartão de
   reprodução correspondente. Edite o YAML em português (âncora da grade,
   vista individual e cartão de reprodução) e regenere a cópia em inglês com
   `node scripts/dashboard-i18n.mjs`; os testes conferem nomes, grades e
   vistas.
4. Confirme na conta do HA no NVR a visualização ao vivo e a reprodução no
   canal novo.
5. Inclua o canal nos [alertas de falha](#alertas-de-falha). A 08 está na
   fonte, mas só gera alerta depois que a aba for implantada e a sonda dela
   existir.

Com 9 a 15 canais, o mosaico passa a 4 colunas no computador, 4×4 = 16
espaços.
