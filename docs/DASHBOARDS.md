# Painéis do Home Assistant

[Português (principal)](DASHBOARDS.md) · [English](DASHBOARDS.en.md)

> Instalado em 02/01/2027: telas, cartões e leituras. As partes do Node-RED descritas aqui entram em instalações próprias;
> até lá, os quadros delas mostram que ainda não há leitura.

Os painéis são divididos por público e frequência de uso, não por tecnologia.
As fontes ficam em `homeassistant/dashboards/`. Câmeras e Cameras usam storage. Os demais painéis YAML são registrados em
`lovelace.dashboards` de `homeassistant/configuration.yaml`.

| Painel | Rota | Quem vê | Abas | Arquivo |
| --- | --- | --- | --- | --- |
| Casa | `/house-home-pt` (padrão do sistema) | Todos | Início, Cômodos e rotina, Jardins e área gourmet, Segurança | `casa.yaml` |
| Home | `/house-home` | Só administradores | Home, Rooms and routine, Gardens and gourmet area, Security | `en/casa.yaml` (gerado) |
| Carro | `/house-car-pt` | Todos | Visão geral, Combustível, Detalhes | `vehicle_primary.yaml` |
| Car | `/house-car` | Só administradores | Overview, Fuel, Details | `en/vehicle_primary.yaml` (gerado) |
| Mapa | `/map` (nativo) | Todos | Mapa | `location.yaml`, aplicado por `consolidated_map` |
| Chat | `/chat-assistants` | Todos | Codex | `chat.yaml` |
| Câmeras | `/house-cameras-pt` | Todos | Câmeras, Área externa, Área interna, Gravações | `seguranca.yaml` ([câmeras](SEGURANCA_CAMERAS.md)) |
| Cameras | `/house-cameras` | Só administradores | Cameras, Street side, Inside the lot, Recordings | `en/seguranca.yaml` (gerado) |
| Energia, Energy | `/house-energy-pt`, `/house-energy` | Todos | Energia, Histórico; página Chave geral e proteção | `energia.yaml`, `en/energia.yaml` (gerado) |
| System | `/house-system` | Só administradores (`require_admin`) | Health, Server, Disks, Network and backups, Batteries, Codex, RTX 4070, Zigbee | `en/sistema.yaml` (gerado de `sistema.yaml`) |

O painel Casa é o padrão do sistema (dado de sistema `frontend` ›
`core.default_panel = house-home-pt`). A conta do administrador usa o perfil em
inglês, com padrão pessoal `house-home` e os painéis em português ocultos na sua
barra lateral; os moradores usam o perfil em português e não veem as cópias em
inglês. Uma conta que ainda guarda os endereços antigos é corrigida uma vez, pela
própria sessão, ao abrir qualquer painel (`moveAccountPages`, em
`house-usage-cards.js`); as outras escolhas dela ficam.

**Endereços.** Desde 27/12/2026, por decisão do proprietário, os endereços são sempre em inglês, nos
dois idiomas. A cópia em português termina em `-pt` e usa os mesmos caminhos de aba. O teste
`test_addresses_are_english_and_every_internal_link_resolves` barra endereço em português e link
quebrado. Trocar uma chave deixa o endereço antigo em 404: favoritos e atalhos precisam ser refeitos.

**Barra lateral.** A ordem é Casa, Carro, Câmeras, Mapa, Chat, System, Energia, Calendário e, só na conta do
proprietário, Listas, que hoje é o caminho para a lista do backlog. O
Histórico nativo fica oculto; o item Energia nativo continua e abre a página da casa. É preferência de cada conta (`frontend/set_user_data`,
chave `sidebar`), não do YAML: ajuste nas duas contas depois de mudar uma chave.

**Calendário.** Só `calendar.casa` fica ativo. As entidades dos outros calendários são desativadas no
registro, o que para a sincronização e pode ser desfeito; as integrações continuam, porque a do iCloud
também fornece localização.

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

## Layout protegido

O proprietário aprovou este layout em 30/12/2026 e pediu que ele não seja desfeito. `homeassistant/dashboards/layout.json` guarda, por página, as abas e as seções em ordem, os endereços e os espaços reservados. `homeassistant/tests/test_approved_layout.py` compara os painéis com esse contrato e roda em `make validate-homeassistant`, na validação obrigatória antes de publicar.

- Só altere o contrato quando o proprietário pedir uma mudança de layout, e diga isso no commit. Um teste vermelho aqui não se resolve ajustando o contrato ao painel.
- Cartão novo dentro de uma seção existente não exige mexer no contrato, menos no Início, que tem a quantidade fixada. Seção ou aba nova só entra por um espaço reservado ou por pedido do proprietário.
- Painel novo também falha no teste: `configuration.yaml` e a pasta `dashboards/` só podem ter os do contrato.
- Todo plano que implanta painel roda esse teste sobre os arquivos que vão para a casa e anexa o resultado. Se o plano altera `layout.json`, é no mínimo de médio risco: o motivo cita o pedido do proprietário e só segue com a decisão dele.
- Em conflito de merge ou em trabalho feito sobre base antiga, prevalecem este layout e o contrato.
- Os painéis de câmeras são instalados em modo storage. Antes de alterá-los, compare as abas do painel ativo com o contrato; o teste não vê edição feita direto no Home Assistant.
- A ordem da barra lateral é preferência de cada conta e também fica fora do teste.

### O que fazer quando chega algo novo

Vale para aparelho, integração, leitura, automação ou função nova. Siga a ordem e pare na primeira que servir:

1. **Espaço reservado.** Se o item está na lista abaixo, troque o quadro “A construir” pelos cartões.
2. **Área automática.** Sensor Zigbee dos tipos previstos aparece sozinho. Só confira o nome e o lugar.
3. **Seção existente.** Use a tabela. Ela vem de `placement` em `layout.json`, e o teste confere que cada destino existe.
4. **Nada serve.** Não crie seção, aba nem painel. Mostre ao proprietário uma imagem com a proposta de lugar e espere a escolha dele. Depois registre no contrato e na tabela, para o próximo caso igual já ter lugar.

| O que chegou | Onde | Como |
| --- | --- | --- |
| Sensor Zigbee de presença ou movimento | `/house-home-pt/security` | Entra sozinho em Presença |
| Sensor Zigbee de fumaça, gás, vazamento ou vibração | `/house-home-pt/security` | Entra sozinho em Fumaça, gás e vazamento |
| Sensor Zigbee de porta ou janela | `/house-home-pt/security` | Os cinco previstos entram no lugar com o nome; outro nome entra em Outras portas e janelas |
| Sensor Zigbee de temperatura, umidade, luz ou ar | `/house-home-pt/rooms` | Entra sozinho em Ambiente |
| Sensor Zigbee de terra | `/house-home-pt/garden`, “Terra dos jardins” | Entra sozinho, com umidade, temperatura e luz do mesmo aparelho |
| Irrigador ou válvula de água | `/house-home-pt/garden`, “Irrigação” | Nos espaços reservados, com confirmação; dias, horários e decisão ficam no Node-RED |
| Luz do jardim ou da área gourmet | `/house-home-pt/garden`, “Luzes dos jardins”, “Luzes da área gourmet” | Entra sozinha pela área dela; relé e tomada precisam da etiqueta Painel dos cômodos |
| Aparelho Zigbee de qualquer tipo | `/house-system/zigbee`, “Aparelhos da rede” ou “Mapa da rede” | Entra sozinho na lista e no mapa; relé de portão só na contagem |
| Bateria de aparelho Zigbee | `/house-system/batteries` | Entra sozinha em Outros sensores Zigbee |
| Luz, ar, ventilador, TV ou outro aparelho de um cômodo | `/house-home-pt/rooms`, “Escritório”, “Quarto principal”, “Salas”, “Garagem e área externa” | Entra sozinho no cômodo da área dele; cômodo novo ganha o próprio nome no fim da aba |
| Relé, tomada ou interruptor de um cômodo | `/house-home-pt/rooms`, “Escritório”, “Quarto principal”, “Salas”, “Garagem e área externa” | Entra sozinho depois da etiqueta Painel dos cômodos; nunca a relé de portão |
| TV, som ou outro aparelho da sala | `/house-home-pt/rooms`, “Salas” | No espaço reservado de TV e som |
| Ar-condicionado no Início | `/house-home-pt/home`, “Ar-condicionado” | Só com pedido do proprietário, no mesmo cartão dos outros |
| Portão, fechadura ou botão de acesso | `/house-home-pt/security`, “Portas, portões e janelas” | No acesso que ele comanda; relé nunca aparece |
| Alarme, sirene, fumaça ou luz de alarme | `/house-home-pt/security`, “Alarme” | Em Acionar o alarme, com confirmação, e na linha do Início; quem dispara é o Node-RED |
| Câmera | `/house-cameras-pt/cameras`, “Área externa”, “Área interna” | Cartão com última foto e tela cheia, mais uma página própria |
| Aspirador ou comedouro | `/house-home-pt/rooms`, “Aspirador”, “Comedouro dos cachorros” | Função nova entra na seção do aparelho |
| Agenda ou evento da casa | `/house-home-pt/rooms`, “Agenda da casa” | No calendário Casa |
| Leitura ou comando do carro | `/house-car-pt/overview`, “Estado”, “Quilometragem”, “Ações e alertas” | Estado e comando na visão geral; comparações em Combustível; viagens com mapa e histórico em Detalhes |
| Medida de energia | `/house-energy-pt/energy`, “Agora”, “Consumo”, “Comparação das fases”, “Medidor” | Valor atual aqui; histórico na aba Histórico |
| Comando que corta a energia | `/house-energy-pt/protection`, “Chave geral”, “Limites de proteção” | Só na página separada, com confirmação |
| Pessoa ou localização | `/map`, “Live locations”, “Who is where” | No mapa e na lista ao lado |
| Serviço, integração ou conexão | `/house-system/health`, “Serviços” | Um tile com o estado; detalhes em Rede e backups |
| Conexão ou aparelho da Alexa | `/house-system/network-backups`, “Alexa” | Alto-falante entra sozinho na contagem; o tile de Serviços leva até lá |
| Rede de convidados | `/house-system/network-backups`, “Rede de convidados” | Sempre com hora para desligar; quem decide e confirma é o Node-RED |
| Conexão do Claude ou do ChatGPT | `/house-system/ai-connections`, “O que a Eva lê”, “Conectores”, “Funções” | O teste decide no Node-RED; o quadro só mostra |
| Atualização ou versão | `/house-system/updates`, “Atualizações” | Uma linha com situação, versão e hora |
| Backup ou restauração | `/house-system/network-backups`, “Backups” | Resultado e hora da última execução |
| Leitura ou rotina do Raspberry | `/house-system/server`, “Processamento”, “Memória”, “Rotinas” | Leitura de disco vai para a aba Discos |
| Uso do Claude | `/house-system/claude`, “Limite oficial do plano”, “Alertas” | O limite vale para a conta toda; os tokens são só deste servidor |
| Computador de trabalho | `/house-system/computers`, “Computadores de trabalho” | Na lista privada do Node-RED, até três; o quadro mostra sozinho |
| Uso do Codex ou da RTX | `/house-system/codex`, “Limite oficial do plano”, “Alertas” | A RTX tem aba própria |
| Aviso de algo errado ou fora do normal | `/house-home-pt/home` | Selo ao lado da saudação, só enquanto durar |

- **Cômodos.** Quem decide o cômodo é a área do aparelho no Home Assistant. Ao parear, dê o nome e a área; `custom:new-in-room-card` coloca o tile nativo na seção certa (os dois relés dos portões nunca entram) de Cômodos. Relé e tomada também podem ser de portão, por isso só aparecem com a etiqueta “Painel dos cômodos” na entidade. Sem etiqueta ou sem área, só o administrador vê um aviso, sem nome nem botão. Quando o aparelho ganhar cartão próprio, ponha a entidade em `exclude` para não repetir; o teste cobra.
- O Início não cresce sozinho: `home_cards` fixa quantos cartões cada seção dele tem. O padrão é entrar na aba do assunto; subir para o Início é escolha do proprietário.
- Antes de acrescentar, procure se a informação já aparece em outra aba. Se aparece, melhore a que existe.
- Se a seção ficar comprida, passe o que é menos usado para os detalhes do aparelho ou para uma página aberta por botão. Não aumente a tela.
- Aparelho que saiu da casa sai do painel e, se era o único do tipo, o lugar volta a ser quadro reservado.
- Toda entrada nova traz nome nos dois idiomas, medida do encaixe em 1366, 1440 e 1920 px, conferência no celular, histórico, leitura pelo MCP e documentação.
- Serviço, conexão ou bateria nova também ganha o aviso do Início, só enquanto houver problema.
- A entrega só termina quando os assistentes leem e explicam o que é novo: siga [o que todo item novo precisa entregar](EXPOSICAO_ENTIDADES_EVA.md#o-que-todo-item-novo-precisa-entregar).

### Espaços reservados

Cada item do backlog que terá tela já tem lugar, e o painel mostra ali um quadro tracejado “A construir” (“To be constructed”) com o que vai entrar (pedido do proprietário, 30/12/2026). O cartão é `custom:reserved-place-card`, logo abaixo do comentário `# Espaço reservado: <nome>`. Ao desenvolver, troque o quadro pelos cartões, retire o item de `reserved` e, se for seção, acrescente o título em `pages`. Não crie cartão de controle antes de a entidade existir.

| Espaço | O que entra | Onde | Conteúdo |
| --- | --- | --- | --- |
| `botao-garagem-novo` | Novo botão da garagem | `/house-home-pt/security`, dentro de “Portas, portões e janelas” | Um toque aciona o portão, como o botão de hoje; aqui ficam a bateria e o sinal |
| `botoes-pedestres` | Dois botões do portão de pedestres | `/house-home-pt/security`, dentro de “Portas, portões e janelas” | Um toque abre o portão, como o botão da garagem de hoje; aqui ficam a bateria e o sinal de cada um |
| `modo-ausencia` | Modo de ausência | `/house-home-pt/security`, dentro de “Alarme” | Estado e botão com confirmação |
| `alarme-inicio` | Sirene, luzes e fumaça | `/house-home-pt/home`, dentro de “Segurança” | Acionar na hora, com confirmação; parar aparece enquanto algo estiver ligado |
| `alarme-acionar` | Acionar o alarme | `/house-home-pt/security`, dentro de “Alarme” | Sirene, luzes e fumaça, na hora ou pelos sensores, sempre com confirmação |
| `alarme-externo` | Alarme com sensores e sirene | `/house-home-pt/security`, dentro de “Alarme” | Sensores e câmeras que vão disparar o alarme; mostra qual deles disparou |
| `aspirador-agenda` | Agenda do aspirador | `/house-home-pt/rooms`, dentro de “Aspirador” | Próxima limpeza e última limpeza |
| `explicacoes` | Por que aconteceu | `/house-home-pt/rooms`, seção depois de “Comedouro dos cachorros” | Últimas decisões das automações, em uma lista curta |
| `refletor-saida` | Refletor na saída | `/house-home-pt/rooms`, dentro de “Garagem e área externa” | Fica ligado até o portão confirmar que fechou |
| `tv-som` | TV e som | `/house-home-pt/rooms`, dentro de “Salas” | Controles da TV e da soundbar, e desligamento automático |
| `gravacao-canais` | Gravação por canal | `/house-home-pt/security`, seção depois de “Gravador” | Cada canal: gravando ou não, e há quanto tempo |
| `carro-agenda` | Agenda do carro | `/house-car-pt/overview`, dentro de “Último estacionamento e viagens” | Climatização com agenda, recarga e aviso de chuva |
| `cameras-novas` | Câmeras 09 a 15 | `/house-cameras-pt/cameras`, seção depois de “Área externa” | Uma página por câmera e um cartão na área externa ou interna |
| `consumo-anormal` | Consumo fora do normal | `/house-energy-pt/energy`, seção depois de “Potência por fase por hora · 24 h” | Aviso por fase quando o Node-RED acusar; vai para Atenção, no topo |
| `nobreak` | Nobreak | `/house-system/batteries`, dentro de “Nobreak” | Aparece aqui sozinho quando o nobreak for ligado ao Raspberry por USB |
| `quedas` | Quedas e retorno | `/house-energy-pt/energy`, seção depois de “Potência por fase por hora · 24 h” | Última queda, retorno e duração |
| `quedas-historico` | Quedas e retornos · 30 dias | `/house-energy-pt/history`, seção depois de “Temperatura do medidor por hora · 3 dias” | Linha do tempo das quedas |
| `firmware-rede` | Firmware da rede e das câmeras | `/house-system/updates`, dentro de “Atualizações” | Roteador, switches, pontos de acesso e câmeras: situação e versão |
| `convidados-omada` | Convidados nos pontos de acesso | `/house-system/network-backups`, dentro de “Rede de convidados” | A mesma rede nos pontos de acesso Omada, quando houver controlador |
| `assistente-titular` | Assistente titular | `/house-system/ai-connections`, dentro de “MCPs e cofre” | Quem está no comando e o sinal de vida |
| `religar-raspberry` | Religamento remoto | `/house-system/server`, dentro de “Rotinas” | Último religamento e situação do acionador |
| `backlog` | Backlog | `/house-system/backlog`, última aba | Todos os itens, com estado, prioridade e busca, só para leitura |
| `reconhecimento` | Reconhecimento nas câmeras | `/house-home-pt/security`, seção depois de “Gravador” | Quem apareceu, em qual câmera e quando |
| `notebooks` | Energia dos notebooks | `/house-system/health`, dentro de “Comandos” | Suspender, hibernar e acordar, com confirmação |
| `jardim-terra` | Terra dos jardins | `/house-home-pt/garden`, dentro de “Terra dos jardins” | Umidade, temperatura e luz de cada jardim aparecem aqui sozinhas ao parear o sensor |
| `irrigacao-comando` | Regar agora | `/house-home-pt/garden`, dentro de “Irrigação” | Ligar e parar cada jardim, com tempo de rega e confirmação; mostra a última rega |
| `irrigacao-agenda` | Dias e horários | `/house-home-pt/garden`, dentro de “Irrigação” | Dias da semana, horário e tempo de rega de cada jardim; mostra a próxima |
| `irrigacao-sensores` | Rega pela terra | `/house-home-pt/garden`, dentro de “Irrigação” | Rega quando a terra secar, pula se estiver úmida ou for chover, e diz o motivo |
| `luzes-gourmet` | Luzes da área gourmet | `/house-home-pt/garden`, dentro de “Luzes da área gourmet” | Aparecem aqui sozinhas quando a luz estiver na Área gourmet do Home Assistant |

**Áreas automáticas.** Sensor Zigbee novo não exige mexer no painel. `custom:new-sensors-card` mostra sozinho, com o tile nativo, todo sensor de um tipo (`device_class`) que venha do Zigbee2MQTT: **Presença**, com a luminosidade do mesmo aparelho ao lado e os horários de três dias; **Fumaça, gás e vazamento**; **Outras portas e janelas** (Segurança); **Ambiente** (Cômodos); **Outros sensores Zigbee** (Baterias). Sem sensor, o lugar mostra o quadro “A construir”. No Início, **Alerta na casa** e **Bateria baixa** só aparecem quando um desses sensores acusa. O nome vem do aparelho no Home Assistant, então dê o nome certo ao parear. O cartão só lê `sensor` e `binary_sensor`: relé, sirene, luz ou outro comando nunca aparece sozinho e precisa de cartão próprio, com confirmação.

**Portas, portões e janelas.** `custom:openings-card` mostra cada abertura com um desenho e uma palavra, a hora da última mudança, a pilha e o sinal. Âmbar é aberto; cinza é sem confirmação. O Node-RED (`monitoramento_cftv`) decide a posição e os avisos. A porta e a janela do quarto principal já têm sensor (31/12/2026): `sensor_porta_quarto_principal` e `sensor_janela_quarto_principal`. Três lugares esperam os que vão chegar. Ao parear, use este nome no Zigbee2MQTT e o lugar se completa sozinho, com histórico e avisos: `sensor_porta_principal`, `sensor_porta_lateral`, `sensor_porta_quarto_secundario`. Dê também a área do cômodo ao aparelho. Um sensor com outro nome ainda aparece em **Outras portas e janelas**, sem o aviso de aberto há tempo demais, e também conta no resumo do topo: janela aberta nunca fica escondida atrás de “Tudo fechado”. Essa frase só aparece com leitura de todos os lugares; enquanto faltar sensor, o topo diz “Fechado onde há sensor” e nomeia os que faltam. No outro quarto, se houver sensor na porta e na janela, o nome previsto fica com a porta; dê à janela um nome próprio, a área do quarto e o tipo “Janela”.

**Acionar o alarme.** Pedido do proprietário (31/12/2026): sirene, luzes e fumaça acionadas na hora, no Início e em Segurança, sempre com confirmação. `custom:alarm-actions-card` só chama botões que o Node-RED oferecer (`button.alarme_externo_sirene`, `_luzes`, `_fumaca`, `_parar` e `_testar`), o interruptor do disparo automático (`switch.alarme_externo_automatico`) e lê `sensor.alarme_externo`, cujo atributo `active` lista o que está ligado (`siren`, `lights`, `smoke`). Nada disso existe ainda: cada botão mostra “A construir” e não envia nada até a entidade existir. O primeiro toque abre a pergunta, que vence em dez segundos; toque duplo não confirma. “Parar tudo” aparece enquanto algo estiver ligado ou sem leitura. O disparo automático sem leitura mostra “sem confirmação” e não aceita toque. No Node-RED ficam o tempo máximo de cada aparelho, a parada em falha ou reinício e a recusa da fumaça com gente em casa. Fumaça só com equipamento certificado, instalado por profissional.

**Alarme com sensores e sirene.** Fontes previstas pelo proprietário (31/12/2026): os oito contatos de portas, portões e janelas, mais todo sensor de porta ou janela instalado depois, que entra sozinho na conta, cinco sensores de presença humana com luminosidade (jardim, garagem e área gourmet) e as câmeras. `custom:alarm-sources-card`, no espaço `alarme-externo`, mostra quantas fontes de cada tipo já respondem e só lê. A decisão de disparar é do Node-RED. Câmera respondendo na rede não prova que ela detecta pessoas: a detecção precisa ser ligada e testada antes de valer para o alarme.

**Portas e ar-condicionado.** `custom:climate-doors-card`, em Ar-condicionado, no Início, diz por cômodo se o ar pode ser ligado, pela posição que o Node-RED publica em `sensor.security_overview`. Todo outro sensor Zigbee de porta ou janela da mesma área também conta. No quarto principal contam a porta e a janela. O texto só fala do que tem sensor: com sensor só na porta, diz “porta fechada”. Sem sensor ou sem confirmação, não diz que pode. Só informa: não liga, não desliga e não bloqueia. Quarto secundário e Sala aparecem quando houver um ar na área; a Sala usa a porta principal e a lateral.

**Aviso do ar do quarto principal.** A aba `aviso_ar_quarto` do Node-RED avisa no celular do proprietário e na Alexa quando o ar é ligado com a porta ou a janela aberta, ou quando uma delas fica aberta por 2 minutos com o ar ligado. É um aviso por episódio: fechar tudo ou desligar rearma. Sensor sem leitura avisa só no celular, na hora de ligar. O aviso nunca liga, desliga ou bloqueia o ar. O aparelho recebe infravermelho e não responde: ligado é o último comando enviado pela casa, por até 12 horas, e o controle remoto não é visto. Prazos no grupo 0 da aba.

**Nobreak.** `custom:ups-card` acha sozinho as leituras da integração oficial Network UPS Tools (plataforma `nut`) pelo tipo, sem nome fixo: estado, carga, autonomia, tensão de entrada e de saída, uso, saúde e tensão da bateria. O Home Assistant cria desligadas a autonomia, a potência, a tensão da bateria, o último teste e a data da bateria; habilite essas entidades no aparelho. O que o modelo não informa fica com traço. O servidor NUT no Raspberry e o desligamento seguro ainda serão feitos.

O firmware da rede só entra com a confirmação do proprietário: a seção dos pontos de acesso saiu do System a pedido dele em 27/12/2026, e o espaço prevê uma linha por aparelho, não a seção antiga. Item sem tela, como avisos, voz e rotinas internas, não reserva espaço.

## Regras de desenho

**Cada coisa tem um lugar só (dono, 27/12/2026).** O Início comanda e resume; as outras abas mostram o que o Início não mostra. O teste `test_casa_dashboard.py` recusa um portão, um ar ou uma luz repetida entre as abas.

**Início.** A página começa pela saudação e pelos indicadores: moradores, alarme, tempo, carro e consumo sempre visíveis. Aspirador (limpando, voltando, em pausa ou com erro) e evento da agenda da casa só aparecem quando há o que mostrar. Ao lado deles, um aviso aparece enquanto algo está fora do normal, falhou ou espera atualização: internet, automações, Zigbee, Tailscale, ZeroTier, Raspberry Pi, disco, medidor, acessos sem confirmação, aparelhos Tuya e Zigbee, refletores, Alexa, roteador, gravador, disco não identificado e verificação do disco, MCP, cofre, backup do Home Assistant, cópias e teste de restauração, revisão semanal, limite do Codex, RTX sem resposta, combustível, pneus, baterias até 25%, atualização que falhou, reinício pendente e atualizações (azul). O computador desligado é normal e não gera aviso. Todo serviço da aba Saúde e toda bateria de porta ou janela têm aviso no Início; `test_approved_layout.py` falha se um ficar sem. O aviso diz desde quando e reaproveita a classificação dos sensores que já existem. Tocar abre o detalhe; segurar abre a página, e as do Sistema são só do administrador. Cada portão tem um cartão com o contato, o tempo desde a última mudança e o botão **Acionar**, sempre com confirmação que diz qual portão. Este é o único lugar com os botões. Sem leitura confirmada, a linha mostra “sem leitura” e o botão continua. Essa linha usa condição `template`, porque uma condição `state` sobre um sensor que não existe esconderia o portão.

**Câmeras e carro no Início (dono, 30/12/2026).** A ordem é Segurança, Carro, Câmeras, Ar-condicionado, Cômodos e Falar na Alexa. As câmeras ocupam uma coluna comum: quatro prévias ao vivo (01, 04, 07 e 06) no fluxo secundário. Tocar abre a página da câmera, o botão no canto abre a tela cheia e o título abre todas. A tela cheia da garagem tem o botão do portão dos carros, com confirmação. Enquanto o vídeo não começa, aparece a última foto, com até 30 minutos ([câmeras](SEGURANCA_CAMERAS.md#foto-enquanto-o-vídeo-abre)). O bloco Carro tem Travar portas e Ligar carro + ar com a mesma ação e a mesma confirmação do painel Carro; com o ar remoto ligado, o botão vira Desligar.

**Cômodos e rotina.** No Início, **Cômodos** é o menu: tocar no nome abre esta aba e tocar no ícone liga ou desliga a luz. A aba reúne o que antes ficava em Cômodos, em Rotina e nas páginas por cômodo: ajustes do ar do escritório, quarto, salas, garagem e área externa, aspirador, comedouro e agenda. As listas do Home Assistant não aparecem nos painéis (decisão do proprietário, 30/12/2026); nenhuma lista foi apagada.

**Jardins e área gourmet.** Aba pedida pelo proprietário em 31/12/2026. `custom:garden-soil-card` mostra cada sensor Zigbee de terra, reconhecido pela umidade numérica (`device_class: moisture`): umidade em desenho e palavra, curva de até sete dias, temperatura, luz e pilha do mesmo aparelho. Essas leituras não aparecem em **Ambiente** nem em **Fumaça, gás e vazamento**; a pilha continua em Baterias. Os limites `dry: 30` e `wet: 70` só escolhem a palavra e são provisórios: cada sensor e cada planta pedem ajuste. A irrigação é espaço reservado: dias da semana, horários, tempo máximo e a decisão pela terra ficam no Node-RED, com a água fechada em caso de falha. As luzes dos jardins e da área gourmet ficam em quadros separados, pela área do aparelho: `jardim` (ou nome que comece assim, como `jardim_dos_fundos`) e `area_gourmet`. O refletor do jardim saiu de Cômodos para não repetir.

**Áreas novas.** Pedido do proprietário em 31/12/2026: **Externo** (`externo`), para o que fica do lado de fora da casa, e **Área Gourmet** (`area_gourmet`). As duas já existem (conferido em 01/01/2027), nos andares Garagem e Andar Térreo do cadastro. O que estiver em Externo entra em “Garagem e área externa”, em Cômodos; jardim e varanda continuam nas áreas deles. O identificador nasce do nome na criação e não muda depois; se já existir outro, ajuste o painel, não crie uma área repetida.

**Segurança.** Primeiro as portas, portões e janelas, com situação, última mudança, pilha e sinal; depois o alarme, o gravador, as áreas automáticas e as aberturas de três dias. Cada portão tem o atalho da câmera dele. Rádio fora do ar e violação só aparecem quando acontecem. O alarme pode ser acionado aqui e no Início. Não há comando de portão, presença, luz de cômodo nem carro nesta aba. As páginas por cômodo e a página Acessos deixaram de existir. As abas Visão geral, Portões e acessos e Gravador, publicadas no painel antigo em 28/12/2026, foram reunidas aqui: rádio e violação continuam cobertos pelos avisos, e as aberturas ficam na linha do tempo.

No gravador, só aparecem as câmeras que não responderam. Sem nenhum dado de ping, uma linha avisa isso, sem listar as oito câmeras.

A luz de chegada aparece em Saúde › Diagnóstico de segurança em palavras (macro `light_decision` de `security.jinja`); um código que o painel não conhece vira “Resultado não reconhecido”. Código novo no fluxo exige texto novo na macro, e o teste cobra.

O texto do estado do portão é o do Home Assistant: o contato fora do lugar aparece como “Aberto”, embora ele só prove que o portão não está fechado.

- **Tema `casa`** (`homeassistant/themes/casa.yaml`), modos claro e escuro,
  definido como tema padrão do servidor (`frontend.set_theme`). Azul é a cor
  da interface; latão marca o que está aceso; verde, âmbar e vermelho ficam
  reservados a estados.
- **Layout Sections** com grade nativa: tile de meia largura para comandos,
  largura cheia para clima, aspirador, alarme e agenda. No computador, as
  seções altas de Servidor, Codex e RTX ocupam mais de uma linha da grade
  (`row_span`, com `dense_section_placement`), e as curtas encaixam ao lado
  delas em vez de deixar buracos; na RTX, o total acumulado, as amostras da GPU
  e a explicação são seções próprias para caberem sob "Agora". No celular, com
  uma coluna, a ordem não muda. Os valores foram medidos no navegador entre
  1366 e 1920 px; ao incluir ou remover seção nessas abas, meça de novo.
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
  carro, refletores) e diz desde quando. Depois vêm Serviços (internet, Node-RED,
  Tailscale e ZeroTier lado a lado, Zigbee), Servidor (estado e os quatro sinais
  vitais), Backups e restauração, Diagnóstico de segurança, Claude, Codex e RTX e Comandos, lado a lado quando há
  largura e empilhados no celular. O título de cada bloco abre a aba
  correspondente; o cabeçalho mostra o atalho de segurança. Indicadores atuais de conexão,
  Node-RED, backup, cofre e MCP aparecem uma vez, em Saúde. O Node-RED fica
  verde pelo próprio runtime em execução e vermelho só enquanto o watchdog
  mantém o incidente aberto. Quando há aparelho Tuya fora do ar, Serviços ganha
  um bloco âmbar "Aparelhos Tuya fora do ar", no mesmo formato dos outros
  serviços, com a contagem confirmada e desde quando; com o Tuya todo online o
  bloco some. O nome do aparelho e os relógios ficam em Rede e backups. Os
  quatro comandos pedem confirmação.
- **Abas de apoio** trazem o detalhe sem repetir o saguão, com ações e estados
  no topo de cada seção. **Servidor** abre com energia e refrigeração, processamento e memória; as rotinas têm uma linha por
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
  histórico e o diagnóstico das leituras, em palavras (veja abaixo). **Servidor** tem a seção **Revisão semanal** (rodou ou não, por quê, oportunidades, o que mudou) e **Discos** tem **Sem uso, para revisar** (tamanho por grupo; nada é apagado ali). **Rede e backups** mostra sempre Tailscale e ZeroTier no topo, ao lado de internet, Zigbee, gravador e aparelhos novos em 24 h, e **Roteador e Wi-Fi** em `custom:router-card` (aparelhos por caminho, canais e portas, só leitura), e reúne o Tuya (o
  aparelho fora do ar pelo nome), os relógios de quedas e recuperações, a rede
  do Raspberry com IP local e externo, os
  backups (uma linha por cópia, com a cor da última tentativa, o horário dela e
  o motivo quando não concluiu, além da agenda e do tamanho do backup do HA; a
  última cópia confirmada só aparece quando a última tentativa não confirmou) e
  as atualizações com o logotipo
  de cada integração. **Conexões de IA** mostra se Claude, Claude Duet, ChatGPT e Dots alcançam a casa, por onde, quanto usaram, se a lista de ferramentas está em dia, quantas entidades a Eva lê e quais têm problema, cada função e as quedas recentes, em `custom:ai-connections-card`, e reúne cada unidade dos MCPs e do cofre ([como funciona](raspberry-mcp/connection-monitor.md)). **Baterias** abre com o nobreak e mostra os aparelhos fixos da casa e do carro em `custom:batteries-card`, com a queda de 30 dias de cada pilha
  (aos domingos às 10:00 o fluxo `aviso_semanal_baterias` manda um push ao
  celular primário só se algum deles estiver abaixo de 25% ou sem leitura);
  as pilhas de portas e portões ficam em Segurança, com um resumo aqui; celulares
  e o resto ficam no painel nativo **Manutenção**, que o atalho no fim abre, porque o repositório é público e não guarda
  identificadores pessoais.
- **Sistema com menos texto (27/12/2026).** A aba **Discos** reúne armazenamento, disco do
  sistema, SMART e uso por categoria. Gráficos de histórico usam `statistics-graph` por hora ou
  por dia, porque a leitura bruta de 24 h virava um borrão. O que só serve para diagnóstico fica
  em páginas abertas por botão: Histórico e leituras, Leituras dos monitores (com os relógios de
  quedas) e Como ler estes números (explicações de Codex e RTX).
- **Atualizações em aba própria (dono, 30/12/2026).** `/house-system/updates` reúne tudo em três grupos: Servidor (pacotes do
  apt, DietPi, rotinas e programas), Casa (Home Assistant, contêineres e integrações) e Rede e aparelhos. Cada linha de
  `custom:update-list-card` mostra situação, versão instalada e hora da verificação. Um pacote retido de propósito aparece como
  “Versão fixada”. O que não tem leitura fica escrito como tal; roteador, switches e câmeras têm quadro reservado.
- **Diagnóstico das leituras em palavras (27/12/2026).** A página Histórico e leituras do System traduz os códigos dos
  sensores com `custom_templates/diagnostics.jinja`. Um código sem tradução aparece como veio, para nada ficar escondido;
  leitura ausente mostra “—”, nunca um sinal verde. “Desde o boot” vem do mesmo código hexadecimal do `vcgencmd`.
  A idade das leituras usa a macro `age` de `formatting.jinja`, porque `relative_time()` só responde em inglês.
- **Uso do Claude (dono, 31/12/2026).** A aba Claude repete a ordem da aba Codex com `custom:claude-usage-card`: limite da semana e da
  sessão de 5 horas, tendência, avisos e tokens por dia. O selo do Início aparece só acima de 90% na semana.
- **As três perguntas de cada IA (dono, 31/12/2026).** O primeiro quadro de Conexões de IA diz, para ChatGPT Dots e Claude Duet, se
  funciona, se acessa tudo que deveria e se faz tudo que já foi pedido ([o que conta](raspberry-mcp/connection-monitor.md#as-três-perguntas)).
- **Conectores por aplicativo (dono, 31/12/2026).** O quadro Conectores mostra Projetos e serviços, Duet e Cofre no ChatGPT e no Claude, com o
  último uso. Uma causa gera um aviso só ([quem avisa](raspberry-mcp/connection-monitor.md#uma-causa-um-aviso)).
- **Computadores (dono, 31/12/2026).** Só do proprietário: liga, escurece ou acende a tela, hiberna e desliga os computadores de trabalho em
  `custom:work-computers-card`. Hibernar e desligar pedem confirmação.
- **Rede de convidados (dono, 31/12/2026).** Em Rede e backups, `custom:guest-network-card` liga a rede sem senha por 3, 6 ou 12 horas, mostra o
  tempo que falta e os aparelhos conectados. Ligar pede confirmação ([como funciona](raspberry-mcp/reference/router.md#rede-de-convidados)).
- **Ordem do Sistema (dono, 30/12/2026).** As abas e as seções seguem a importância para o monitoramento: Saúde, Servidor,
  Discos, Rede e backups, Zigbee, Baterias, Claude, Codex, Computadores e RTX. O que falha primeiro e derruba mais coisas vem antes.
- **Zigbee (30/12/2026).** Rede e coordenador, o sinal de cada aparelho agora comparado com a média dele em 7 dias, com a
  curva e o menor valor (quem mais caiu vem primeiro), e as quedas da rede por dia e hora. Os relés dos portões ficam de
  fora de propósito: não aparecem em painel nenhum.
- **Zigbee, números, mapa e registro (dono, 31/12/2026).** `custom:zigbee-card` tem quatro vistas: números da rede como no
  Zigbee2MQTT, mapa, lista com a última mensagem de cada aparelho e registro. A aba `painel_zigbee` do Node-RED só escuta o MQTT
  e publica em lotes: números e lista a cada 5 minutos, ou em até 1 minuto quando um aparelho cai ou volta; registro em até
  1 minuto para aviso ou erro e a cada 5 para o resto; mapa a cada varredura, de hora em hora. Nenhum pedido novo vai à rede.
  O mapa liga cada ponto pelo sinal mais forte medido, que pode não ser a rota do momento. Relé de portão entra na contagem;
  no mapa é “Repetidor” e no registro é “aparelho fora da lista”.
- **Alexa (dono, 31/12/2026).** `custom:alexa-card`, em Rede e backups, mostra se a casa fala (Alexa Media Player), se ouve
  (DuloNode, dos comandos de voz) e se a conta Amazon está conectada, com o último aviso, os alto-falantes e as quedas. A aba
  `saude_alexa` do Node-RED junta o que o hub de avisos já mede; o cartão nunca faz a Alexa falar. “Aceito pela Alexa” não prova que o som saiu.
- **Ligado, aberto ou fora do ar (dono, 30/12/2026).** Use `custom:day-times-card`, não a faixa contínua do `history-graph`: uma
  linha por dia, de 0 a 24 h, com a contagem do dia e os horários escritos. Até cinco aparelhos por gráfico.
- **Mês a mês (dono, 30/12/2026).** `custom:month-comparison-card` compara o mês até hoje, o anterior até o mesmo dia e a média
  dos últimos seis meses, em energia e no carro. O Node-RED calcula; o cartão só desenha. No carro são quatro: quilômetros,
  km/L, autonomia e tanque, na página **Combustível**, que abre com o tanque agora e os últimos 30 dias. A Visão geral do carro
  fica como está, sem as comparações.
- **Histórico do carro.** Quilômetros por dia em `custom:daily-distance-card`, com a média e os 30 dias anteriores, combustível por hora, bateria de 12 V por dia em escala fixa de 0 a
  100% e o motor ligado em 7 dias.
- **Uma cor por assunto nos gráficos, e não tudo azul (proprietário, 31/12/2026).** Azul `#2a78d6`: distância e processamento. Âmbar `#c98500`: energia, combustível e swap. Rosa `#d0457f`: temperatura e km por litro. Violeta `#7a6bd8`: memória, bateria 12 V e IA. Verde-azulado `#1596a6`: disco, autonomia, frequência e sinal. Laranja `#d9622b`: motor ligado. As fases A, B e C são sempre azul, âmbar e rosa; total e valor de costume ficam em cinza. A paleta foi conferida para daltonismo e contraste no claro e no escuro. Nos cartões próprios, use `color: <nome>`; no gráfico nativo, `color` com o código em cada entidade.
- **Indicadores em vez de tabelas no Sistema.** Percentuais usam barra
  (`bar-gauge`), grandezas que variam usam minigráfico (`trend-graph`), e os dois
  ficam em linha, em largura cheia. Meia largura só para valores simples com
  nome curto. Cada gráfico de histórico tem uma unidade só. Tabelas ficam
  restritas ao diagnóstico. A cor segue a família do dado quando está tudo
  normal: azul para processamento, roxo para memória, verde-azulado para
  armazenamento, ciano para rede, rosa para térmico e energia e roxo-escuro para
  IA. Verde, âmbar, vermelho e cinza ficam reservados a estado, e baterias usam
  verde-azulado quando têm carga e âmbar quando estão baixas. Cada cor de estado traduz 1:1 um estado ou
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

- **Energia**: abertura com a potência agora dividida por fase, a curva de 24 horas, o consumo de hoje, a média da última hora e o pico; depois o mês, o dia contra a média, consumo com os mesmos cartões nativos de `/energy`, comparação das fases (tensão, corrente, fator e energia), contador e potência por fase por hora. “Atenção” só aparece quando o Node-RED ou o medidor acusa algo.
- **Este mês, o anterior e a média de 6**: três curvas acumuladas dia a dia, a diferença para cada uma, a previsão e o total de cada mês. O cálculo é do Node-RED; enquanto faltam dias medidos, a página diz quantos há.
- **Chave geral e proteção**: página aberta por botão, com chave geral, temporizador, zerar e limites. Fica fora da aba principal para ninguém cortar a luz sem querer.
- **Histórico**: consumo por dia, energia por fase, médias por hora de potência, corrente, tensão, fator de potência, frequência, temperatura e o registro de comandos, limites e avisos. O Home Assistant guarda os detalhes por 30 dias (`purge_keep_days`) e as estatísticas das medidas por tempo indeterminado; o gráfico de um ano usa as estatísticas.
- **Comandos**: chave geral e zerar pedem confirmação, sem atalho ao segurar ou tocar no ícone. Temporizador e limites abrem o diálogo nativo. Desligar a chave pode deixar a casa sem luz, internet e automações.
- **Consumo** usa a fonte configurada em Configurações › Painéis › Energia.
- **Eva e MCP**: `ha_states_read`, `ha_entities_read` e `ha_history_read` leem o medidor; a chave geral é recusada, limites e zerar são aceitos, e o temporizador não é acionável por ali ([luzes e comandos](raspberry-mcp/reference/household-lights.md)).

## Mapa

`location.yaml` tem uma vista só, exigida por `consolidated_map`: o mapa em dois terços da largura, “Who is where” com um tile por morador e para o carro, a fonte em uso com os raios do Node-RED e a tabela de saúde das fontes, com relato e posição separados. O painel não decide nada: frescor, fonte e raios vêm prontos do Node-RED.

## Ar-condicionado

O Início tem uma seção única com os dois aparelhos, no mesmo desenho: modo e temperatura alvo com − e +. Tocar no cartão abre Cômodos e rotina e tocar no ícone liga ou desliga. Modo e temperatura ficam só no Início.

- **Escritório:** a aba Cômodos e rotina tem ventilador, swing, luz do visor e timer, em grade 2×2, sem depender do diálogo padrão. Nenhum repete o valor numa linha de estado (`hide_state`).
- **Quarto principal:** `climate.ar_condicionado_quarto_principal` é um termostato MQTT (`packages/ar_quarto_principal.yaml`) que publica em `home/bedroom/ac/intent`, a mesma entrada que o fluxo do Node-RED já usa para o infravermelho. Ele mostra o **último comando enviado**, não o estado do aparelho: não vê o controle remoto nem percebe emissor fora do ar, e fica desconhecido depois de reiniciar o Home Assistant até o próximo comando. Os botões `button.ar_condicionado_quarto_principal_*`, criados por descoberta MQTT para os assistentes, usam o mesmo tópico: um toque neles também atualiza o termostato. Eles não aparecem no painel.

O teste `test_office_ac_is_fully_controlled_without_the_default_dialog` impede que
algum desses controles suma ou volte a ocupar a largura toda.

## Falar na Alexa

A seção da aba Início tem o campo de texto, o botão **Falar agora** e frases
rápidas. São seis: Comida pronta, Estou chegando, Desce aqui, Hora de sair,
Chegou entrega e Me liga. As frases são afirmações curtas: em 20/11/2026 a Alexa leu a forma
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

Na aba Cômodos e rotina, o `custom:feeder-card` mostra a próxima refeição, o plano de refeições e o que foi servido em três dias. No topo ficam os dois cachorros da casa em desenho vetorial, sem foto no arquivo; sem conexão, o desenho perde a cor.
**Servir** começa em 1 porção e pede um segundo toque (“Confirmar”) em até 6 segundos; só então grava em
`number.area_de_servico_comedouro_cachorros_manual_feed`. O plano vem de `text.comedouro_cachorros_meal_plan`, desabilitado pela
integração até a implantação, e é só leitura: os horários mudam no aplicativo Tuya. Porções iguais seguidas contam uma vez, porque
o aparelho só avisa quando a quantidade muda.

## Aspirador

O `custom:vacuum-card` usa só comandos nativos: limpar tudo, pausar, limpar onde ele está, parar, voltar à base, localizar, sucção,
água, não perturbe e volume da voz. Cômodos em ordem, ponto, área e novo mapeamento ainda não funcionam: a integração não
entrega o mapa vivo nem os números dos cômodos.

Abaixo fica o mapa dos cômodos, um desenho fixo, sem a posição do robô; o ícone de casa marca a base. A planta não entra no Git:
cada idioma lê `robot_map.yaml` da própria pasta, com a imagem em `data:`. Sem esse arquivo o painel não abre; numa restauração,
traga-o do backup.

## Contas e preferências

- **Padrão do sistema:** painel Casa (`frontend.system_data` ›
  `core.default_panel = house-home-pt`), valendo para quem não escolheu outro.
- **Administrador (perfil em inglês):** padrão pessoal `house-home`; barra lateral
  na ordem de “Barra lateral”, acima. Overview, os painéis em português, History
  e os demais nativos fora dessa lista ficam ocultos.
- **Moradores (perfil em português):** Casa, Carro, Câmeras, Mapa, Chat, Energia e Calendário. Painéis com `require_admin` não aparecem para eles.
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
