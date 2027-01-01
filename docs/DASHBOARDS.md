# Painéis do Home Assistant

[Português (principal)](DASHBOARDS.md) · [English](DASHBOARDS.en.md)

Os painéis são divididos por público e frequência de uso, não por tecnologia.
As fontes ficam em `homeassistant/dashboards/`. Segurança e Security usam storage. Os demais painéis YAML são registrados em
`lovelace.dashboards` de `homeassistant/configuration.yaml`.

| Painel | Rota | Quem vê | Abas | Arquivo |
| --- | --- | --- | --- | --- |
| Casa | `/painel-casa` (padrão do sistema) | Todos | Início, Ambientes, Alarme e presença, Rotina | `casa.yaml` |
| Home | `/casa-en` | Só administradores | Home, Rooms, Alarm and presence, Routine | `en/casa.yaml` (gerado) |
| Carro | `/creta-viagens` | Todos | Visão geral, Detalhes | `vehicle_primary.yaml` |
| Car | `/creta-en` | Só administradores | Overview, Details | `en/vehicle_primary.yaml` (gerado) |
| Mapa | `/map` (nativo) | Todos | Mapa | `location.yaml`, aplicado por `consolidated_map` |
| Chat | `/chat-assistants` | Todos | Codex | `chat.yaml` |
| Segurança | `/painel-seguranca` | Todos | Visão geral, Portões e acessos, Gravador e canais, Câmeras, Área externa, Área interna, Gravações | `seguranca.yaml` ([câmeras](SEGURANCA_CAMERAS.md)) |
| Security | `/seguranca-en` | Só administradores | Overview, Gates and access, Recorder and channels, Cameras, Street side, Inside the lot, Recordings | `en/seguranca.yaml` (gerado) |
| Energia, Energy | `/house-energy-pt`, `/house-energy` | Todos | Energia, Histórico | `energia.yaml`, `en/energia.yaml` (gerado) |
| System | `/painel-sistema` | Só administradores (`require_admin`) | Health, Server, Network and backups, Batteries, Codex, RTX 4070, Zigbee | `en/sistema.yaml` (gerado de `sistema.yaml`) |

O painel Casa é o padrão do sistema (dado de sistema `frontend` ›
`core.default_panel = painel-casa`). A conta do administrador usa o perfil em
inglês, com padrão pessoal `casa-en` e os painéis em português ocultos na sua
barra lateral; os moradores usam o perfil em português e não veem as cópias em
inglês. Energia, Calendário, Listas, Histórico e Atividade continuam nativos.

## Idiomas

Textos nativos do Home Assistant (estados, menus, diálogos) seguem o idioma do
perfil de cada pessoa. Os textos escritos nos painéis não mudam por usuário no
Lovelace, então cada painel tem uma fonte em português e uma cópia em inglês:

- **Fonte**: `homeassistant/dashboards/*.yaml`, em português. Toda mudança é
  feita aqui.
- **Catálogo**: `homeassistant/dashboards/i18n/en.json` — `exact` para títulos,
  nomes e confirmações; `keep` para o que é igual nos dois idiomas; `phrases`
  para trechos de Markdown/Jinja; `navigation` para apontar links às cópias.
- **Gerador**: `node scripts/dashboard-i18n.mjs` escreve
  `homeassistant/dashboards/en/*.yaml`. `--check` (parte de
  `make validate-homeassistant`) falha se a cópia estiver desatualizada, se
  sobrar texto em português ou se a tradução alterar entidades, ações,
  condições ou a lógica dos templates.
- O cartão de chat do Codex escolhe português ou inglês pelo idioma do perfil.
- Ficam como estão: textos produzidos por sensores e pelo Node-RED, nomes de
  entidades, o painel Mapa (inglês por decisão de projeto) e as frases que a
  Alexa fala.

## Layout obrigatório

Desde 27/12/2026, por decisão do proprietário, todo painel novo ou alterado segue o layout “Casa Vitória”: Sections com até três colunas, cabeçalho e selos, um título por seção, tiles de meia largura para comandos e valores simples, largura cheia para resumos e gráficos, e atenção só quando há algo errado. As regras abaixo são a forma instalada desse layout; a lista para quem altera um painel está em `.codex/instructions/dashboards.md`. O conteúdo fica na página que o proprietário indicou.

## Regras de desenho

Na Home, Segurança tem um cartão por portão, com a situação e o botão Acionar juntos. A situação vem do sensor de contato e o toque nela leva aos detalhes. O botão pede confirmação e diz qual portão. Sem leitura confirmada, o cartão mostra “Sem confirmação”; sem o botão, mostra “Acionamento: Indisponível”. A porta do escritório e o ping do NVR são linhas de situação, sem cara de botão; a porta ganha um cartão âmbar quando não está fechada. O mesmo cartão de portão aparece na aba de segurança da casa e, para o dos carros, em Ambientes. O alarme fica na aba de segurança. Os outros controles ficam nas seções próprias da Home, sem uma seção adicional de atalhos. O aspirador continua em Rotina, com comandos, bateria e modo.

O cartão de portão é o `entities` nativo, porque o `tile` não confirma um botão nem aciona outra entidade. O texto do estado é o do Home Assistant: o contato fora do lugar aparece como “Aberto”, embora ele só prove que o portão não está fechado.

- **Tema `casa`** (`homeassistant/themes/casa.yaml`), modos claro e escuro,
  definido como tema padrão do servidor (`frontend.set_theme`). Azul é a cor
  da interface; latão marca o que está aceso; verde, âmbar e vermelho ficam
  reservados a estados.
- **Layout Sections** com grade nativa: tile de meia largura para comandos,
  largura cheia para clima, aspirador, alarme e listas. No computador, as
  seções altas de Servidor, Codex e RTX ocupam mais de uma linha da grade
  (`row_span`, com `dense_section_placement`), e as curtas encaixam ao lado
  delas em vez de deixar buracos; na RTX, o total acumulado, as amostras da GPU
  e a explicação são seções próprias para caberem sob "Agora". No celular, com
  uma coluna, a ordem não muda. Os valores foram medidos no navegador entre
  1366 e 1920 px; ao incluir ou remover seção nessas abas, meça de novo.
- **Aspirador** repete a tela do aplicativo: mapa dos cômodos, tempo, área,
  bateria, comandos e a área limpa em 7 dias. O mapa é um desenho fixo, sem a
  posição do robô, e o ícone de casa marca a base. A planta não entra no Git:
  cada idioma lê `robot_map.yaml` da própria pasta, com a imagem em
  `data:`. Sem esse arquivo o painel não abre; numa restauração, traga-o do
  backup.
- **Um título por seção** (cartão `heading`); os cartões abaixo não repetem
  título.
- **Nomes curtos no cartão**, sem renomear entidades: Alexa, Node-RED e
  automações continuam vendo os nomes originais.
- **Ação física confirma ou abre o diálogo nativo.** O portão confirma em todos
  os lugares. O alarme abre o teclado que exige código. A trava leva ao painel
  Carro, onde os comandos passam pelo coordenador. Os comandos de reiniciar ou
  desligar o Raspberry e o PC ficam no Sistema e pedem confirmação.
- **Pendências técnicas ficam no Sistema** (seção “Pede atenção”, só visível
  quando há algo errado). O painel Casa mostra estado da casa, não do servidor.
- **Saúde** é o saguão do Sistema: mostra o estado atual e leva às abas de
  detalhe, em ordem de importância. No topo, “Pede atenção” só quando há
  pendência (rotina falhou, fonte, throttling ativo, disco, bateria da chave do
  carro, refletores) e diz desde quando. Depois vêm Servidor (estado e os
  quatro sinais vitais: CPU, temperatura, memória e disco), Serviços, Backups e
  restauração, Comandos, Codex e RTX e Diagnóstico de segurança, lado a lado quando há
  largura e empilhados no celular. O título de cada bloco abre a aba
  correspondente; o cabeçalho mostra alarme e atalho de segurança. Indicadores atuais de conexão,
  Node-RED, backup, cofre e MCP aparecem uma vez, em Saúde. O Node-RED fica
  verde pelo próprio runtime em execução e vermelho só enquanto o watchdog
  mantém o incidente aberto. Quando há aparelho Tuya fora do ar, Serviços ganha
  um bloco âmbar "Aparelhos Tuya fora do ar", no mesmo formato dos outros
  serviços, com a contagem confirmada e desde quando; com o Tuya todo online o
  bloco some. O nome do aparelho e os relógios ficam em Rede e backups. Os
  quatro comandos pedem confirmação.
- **Abas de apoio** trazem o detalhe sem repetir o saguão, com ações e estados
  no topo de cada seção. **Servidor** abre com as rotinas, uma linha por
  rotina: a cor é o resultado da última execução (verde rodou como planejado,
  âmbar pulada, parcial, atrasada ou tentando de novo, vermelho falhou), o tempo
  vem do horário da própria execução e não do `last_changed`, que um reload
  zera, e ao lado ficam o que mudou ou o botão Rodar, que pede confirmação.
  Processamento, memória e armazenamento começam pela
  história dos sinais vitais cujo valor atual está no saguão; seguem energia e
  refrigeração, o ar de emergência (o plano do Node-RED que liga o ar do
  escritório: verde pronto, âmbar CPU acima do gatilho, azul segurando o ar,
  vermelho quando deveria ter agido e não agiu ou falta o ar, a leitura ou o
  Node-RED; abaixo, a regra que vale agora, o último pico acima do gatilho com
  quanto tempo durou e o último acionamento), disco do sistema, uso do disco por categoria, comparações de
  histórico e o diagnóstico das leituras. **Rede e backups** reúne o Tuya (o
  aparelho fora do ar pelo nome), os relógios de quedas e recuperações, a rede
  do Raspberry com IP local e externo, cada unidade dos MCPs e do cofre, os
  backups (uma linha por cópia, com a cor da última tentativa, o horário dela e
  o motivo quando não concluiu, além da agenda e do tamanho do backup do HA; a
  última cópia confirmada só aparece quando a última tentativa não confirmou) e
  as atualizações com o logotipo
  de cada integração. **Baterias** mostra os aparelhos fixos da casa e do carro
  (aos domingos às 10:00 o fluxo `aviso_semanal_baterias` manda um push ao
  celular primário só se algum deles estiver abaixo de 25% ou sem leitura);
  celulares e o resto ficam no painel nativo **Manutenção**, que o título
  “Todos os dispositivos” abre, porque o repositório é público e não guarda
  identificadores pessoais.
- **Indicadores em vez de tabelas no Sistema.** Percentuais usam barra
  (`bar-gauge`), grandezas que variam usam minigráfico (`trend-graph`), e os dois
  ficam em linha, em largura cheia. Meia largura só para valores simples com
  nome curto. Cada gráfico de histórico tem uma unidade só. Tabelas ficam
  restritas ao diagnóstico. A cor segue a família do dado quando está tudo
  normal: azul para processamento, roxo para memória, índigo para
  armazenamento, ciano para rede, rosa para térmico e energia e roxo-escuro para
  IA. Verde, âmbar, vermelho e cinza ficam reservados a estado, e baterias usam
  a cor nativa por carga. Cada cor de estado traduz 1:1 um estado ou
  `binary_sensor` canônico do produtor, com um tile por estado e `visibility`
  mutuamente exclusiva. O painel não calcula limite, frescor nem classificação.
  Medidor sem leitura (crescimento do disco sem histórico, GPU com o PC
  desligado) some em vez de mostrar “indisponível”.
- **Tempo no Sistema.** Evento passado aparece em relativo (“há 2 horas”);
  agenda futura com data e hora (`time_format: datetime`, como o reset semanal
  do Codex e o próximo backup); duração em total (o servidor “ligado há”); e
  “desde quando” vem do `last_changed` do próprio estado, mostrado ao lado do
  estado quando ele sai do normal. Linhas de relógio usam `time_format`, nunca
  data ISO nem UTC cru. Um relógio que o produtor publica como nulo (por
  exemplo, a VPN que nunca caiu) fica oculto por uma linha condicional
  `condition: not` com `state: [null]`, avaliada no servidor; sem isso o
  frontend mostraria a data zero (“há 57 anos”).
- **IP externo** vem de `packages/external_ip.yaml`: um `command_line` que
  consulta um serviço de eco de IP uma vez por hora. É identificador de rede:
  as regras de exposição da Eva escondem toda entidade `_ip_address` e a
  projeção somente leitura do painel o omite.
- **O relé do portão não aparece para ninguém.** `switch.rele_acionador_portao`
  só é pulsado pelo fluxo `garagem` do Node-RED. Ele não entra em nenhum painel
  (teste `test_gate_relay_is_never_shown_on_a_dashboard`), está oculto no
  registro de entidades (`hidden_by: user`, some das páginas automáticas de
  área) e não é exposto ao Assist, então nem a conversa nem a voz o acionam. O
  broker da Eva também o recusa. Quem quer abrir o portão usa
  `button.acionar_portao_da_garagem`, que confirma e passa pelas guardas do
  fluxo. Para reverter: Configurações › Entidades › relé › Visível, e
  Configurações › Assistentes de voz › Expor.
- **Portão de pedestres**: o painel usa `button.acionar_portao_de_pedestres`,
  que a Eva não aciona. Qualquer usuário do HA com controle das entidades, ou
  token dele, pode apertar o botão ou ligar o relé pela API, sem a confirmação do
  cartão. Ocultar não é uma ACL. Antes de implantar, confira se o relé está
  oculto e se relé e botão estão fora do Assist
  ([guia](PORTAO_PEDESTRES_BOTAO.md)).
- **Papéis públicos**: pessoas aparecem pelos trackers de papel
  `device_tracker.resident_*_location`; aparelhos com nome pessoal entram por
  cartão de área, sem citar o `entity_id` no repositório.

## Energia

A página nativa `/energy` é gerada pelo Home Assistant: aceita só fontes de energia e potência, sem cartões, comandos, tensão ou corrente, e o endereço não pode ser substituído. Por isso o medidor tem painel próprio, para todos os usuários: `/house-energy` em inglês e `/house-energy-pt` em português. `homeassistant/www/energy-page-redirect.js` leva o item Energia do menu e todo endereço `/energy` à cópia no idioma do perfil; as cópias ficam fora do menu para não aparecerem duas vezes. `/config/energy` não muda. Para reverter, retire o módulo de `extra_module_url`, mostre os painéis no menu e reinicie o Home Assistant.

- **Energia**: potência agora e média, contador, consumo com os mesmos cartões nativos de `/energy`, uma seção por fase, potência por fase em 24 h, comandos e limites de proteção. “Atenção” só aparece quando o Node-RED ou o medidor acusa algo.
- **Histórico**: energia por fase, potência, corrente, tensão, fator de potência, frequência, temperatura e o registro de comandos, limites e avisos. O Home Assistant guarda os detalhes por 30 dias (`purge_keep_days`) e as estatísticas das medidas por tempo indeterminado; o gráfico de um ano usa as estatísticas.
- **Comandos**: chave geral e zerar pedem confirmação, sem atalho ao segurar ou tocar no ícone. Temporizador e limites abrem o diálogo nativo. Desligar a chave pode deixar a casa sem luz, internet e automações.
- **Consumo** usa a fonte configurada em Configurações › Painéis › Energia.
- **Eva e MCP**: `ha_states_read`, `ha_entities_read` e `ha_history_read` leem o medidor; a chave geral é recusada, limites e zerar são aceitos, e o temporizador não é acionável por ali ([luzes e comandos](raspberry-mcp/reference/household-lights.md)).

## Ar-condicionado do escritório

O ar tem uma seção própria no Início e outra igual em Ambientes › Escritório, sem
depender do diálogo padrão do Home Assistant (pedidos do proprietário em 28 e
29/11/2026):

- o título mostra a temperatura medida no ambiente;
- **cartão principal** (largura cheia): modo e temperatura medida; **tocar liga ou
  desliga** (`climate.toggle`, volta ao último modo) e **segurar** abre o diálogo
  nativo; botões de modo (desligado, frio, desumidificar, ventilar) e temperatura
  alvo com − e +;
- **grade 2×2 de meia largura** logo abaixo: ventilador e swing como listas que
  mostram o valor atual, luz do visor com interruptor e timer para desligar com
  − e +. Todos têm um controle embaixo, então as linhas ficam da mesma altura, e
  nenhum repete o valor numa linha de estado (`hide_state`), porque o próprio
  controle já o mostra (o timer sem programação apareceria como "Unknown").
- no **Início**, a seção ocupa duas colunas no computador (`column_span: 2`): o
  cartão principal fica à esquerda e a grade 2×2 à direita, então a seção fica com
  quase metade da altura e pode ficar ao lado de Segurança. No
  celular o Home Assistant reduz a seção para uma coluna e a ordem não muda.

O teste `test_office_ac_is_fully_controlled_without_the_default_dialog` impede que
algum desses controles suma ou volte a ocupar a largura toda.

## Falar na Alexa

A seção da aba Início tem o campo de texto, o botão **Falar agora** e frases
rápidas ("O jantar está pronto!", "Estou chegando em casa." e "Desce aqui, por
favor."). As frases são afirmações curtas: em 20/11/2026 a Alexa leu a forma
interrogativa "Pode descer aqui, por favor?" como outra frase, embora o hub
tenha registrado o texto exato. Uma frase rápida só preenche o campo; quem fala é sempre o botão. O
botão (`button.ler_mensagem_na_alexa`, pacote `alexa_text_announcements.yaml`)
publica `alexa_text_announcement_requested` e depois limpa o campo, o que
confirma o envio e evita repetir a mensagem anterior. Destino e entrega
continuam no hub `hub_notificacoes_alexa` do Node-RED, que registra cada texto
aceito no histórico de notificações do canal `alexa` (ver
[`NODERED_NOTIFICATION_HUBS.md`](NODERED_NOTIFICATION_HUBS.md)) — é o lugar para conferir o
que foi enviado quando a Alexa disser outra coisa. As frases são as mesmas na
cópia em inglês, porque são o que a Alexa fala em casa.

## Comedouro

Na aba Rotina, **Servir ração** abre o diálogo nativo da entidade
`number.area_de_servico_comedouro_cachorros_manual_feed` (Tuya Local, 1 a 40 porções): escolher a quantidade serve a ração na
hora, sem outra confirmação, como em qualquer controle numérico do HA. Os tiles
ao lado mostram se está servindo e a última porção.

## Contas e preferências

- **Padrão do sistema:** painel Casa (`frontend.system_data` ›
  `core.default_panel = painel-casa`), valendo para quem não escolheu outro.
- **Administrador (perfil em inglês):** padrão pessoal `casa-en`; barra lateral
  com Home, Car, Map, Chat, System, Energy, Calendar, To-do, History,
  Logbook e Media. Overview, Casa e Carro ficam ocultos.
- **Moradores (perfil em português):** Casa, Carro, Mapa, Chat e os painéis
  nativos. Painéis com `require_admin` não aparecem para eles.
- **Tema:** `casa` como padrão do servidor, claro e escuro seguindo o aparelho.
- A conta proprietária criada na instalação não tem senha nem tokens e não pode
  ser excluída pelo Home Assistant; fica como está.

Ordem da barra lateral e painel padrão pessoal são preferências de cada
usuário (Perfil); o administrador não altera as dos outros.

## Testes

`homeassistant/tests/test_casa_dashboard.py` garante que os controles da casa
continuam no painel Casa, que o portão sempre confirma, que alarme e trava não
agem por toque, que o relé do portão não aparece em nenhum painel, que
comandos do servidor só existem no Sistema e que Sistema e cópias em inglês
exigem administrador. `node scripts/dashboard-i18n.mjs --check` (em
`make validate-homeassistant`) garante que as cópias em inglês estão em dia. Os testes de backup, formatação, RTX e Alexa leem
`sistema.yaml` e `casa.yaml`.

## Rollback

Cada mudança é um commit; `git revert` seguido de reinício do Home Assistant
restaura os painéis anteriores. O padrão do sistema volta ao Overview em
Configurações › Painéis, e o tema em Perfil › Tema ou com
`frontend.set_theme` (`name: default`).
