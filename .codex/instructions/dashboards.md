# Dashboards

<!-- lang: en -->

## Mandatory layout and page

Every new or changed dashboard follows the owner's approved "Casa Vitória" layout. Its rules, as
installed, are in "Design rules" of `docs/DASHBOARDS.en.md`; where a proposal and that document
differ, the document holds the later decision.

- Work only on the page the owner named. If Home Assistant generates that page and it cannot
  receive the content, say so and agree on the destination before creating anything elsewhere.
- Use Sections with up to three columns, a header, badges for the summary and the `casa` theme.
- Give each section one `heading`; the cards below it have no title of their own.
- Use half-width tiles for commands and simple values, and full width for summaries and charts.
  Do not set custom heights.
- Use short Portuguese names on the card, with the generated English copy.
- Write every new page address (dashboard key and view path) in English, in both languages.
- Show an attention section only while something is wrong. Color means state, never decoration.
- A physical action asks for confirmation and says what will happen.
- Prefer native cards and add no frontend dependency without need.
- Deliver everything new with its history on the dashboard, reading through the MCP, documentation
  and memory. Decide for each new actuator whether the MCP may command it; it may by default.

## Number formatting in dashboards

Every number shown to the user in a dashboard follows the pt-BR convention: `.` as
thousands separator and `,` as decimal separator. Keep canonical states as numbers for
calculations, history and automations; never store preformatted values as a sensor state.
Numeric sensors used by native cards must declare a suitable `unit_of_measurement` and
`state_class` so the frontend localizes them. Numbers rendered in Markdown/Jinja must import
and use `custom_templates/formatting.jinja::format_number_ptbr`. When creating or changing a
dashboard, update the regression tests that check this contract.

## Producers, decisions and presentation

Do not force every displayed value to originate in Node-RED. Home Assistant integrations,
MQTT, passive sensors and sanitized workers may remain the producers of the raw facts that
truly belong to them. Operational policies and automation decisions belong to the canonical
Node-RED flow; dashboards and cards are consumers.

In every new or materially changed dashboard or card:

- consume canonical entities, states, reasons and attributes that are already published;
- limit Jinja and JavaScript to formatting, localization, layout, tables, charts, labels
  directly derived from the canonical state, and local interface state;
- an age may be turned into readable text, but its classification as `fresh`, `stale`,
  `available` or equivalent must come ready from the canonical producer, with no local
  threshold;
- do not recompute distance, radius, source selection, availability, stale, threshold,
  cooldown, dedupe, retry, backoff, lifecycle or effect authorization;
- a button may represent an explicit user intent, but Node-RED must validate, decide,
  deduplicate, apply gates and run or simulate the effect;
- custom card JavaScript may keep drafts, visual history, loading and interface preferences,
  but must not implement household policy;
- add a regression that proves the canonical producer exists and rejects reintroducing the
  same decision in the dashboard.

If a displayed value needs operational interpretation, also publish the canonical
classification and reason. Do not hide that interpretation in text, color or an icon computed
only in the frontend.

## Cross-checked readings before indicators

A raw reading from a device or cloud API is not an indicator yet. Before any number, chart,
forecast or statistic uses it, check it against the readings that must agree with it (for the
car: odometer against elapsed time, fuel against distance driven, provider range against
fuel; for history: each row against its neighbours).

- Keep one canonical check per source and route every consumer (dashboard, calculation,
  history, MCP) to its checked values; never re-check, or skip the check, in a consumer.
- A reading that contradicts the others is held and the last coherent value stays published.
  Accept the new value only when several distinct reports confirm it over time, or when the
  owner accepts it explicitly.
- Publish the hold with its reason and the raw value, so the decision is visible.
- History that cannot pass through the check (recorder rows, SQL windows) applies the same
  rule to its own rows and discards isolated spikes and dips.
- A held reading is not an error notification by itself.
- Add a replay of the real failure that motivated the check.

## Section packing on a computer

Every dashboard change that adds, removes, moves or changes the height of a card or section
requires reviewing how the sections pack on a computer. This applies even to one more card in
an existing section.

- Measure the changed tab in the browser at 1366, 1440 and 1920 px. Use the owner's computer
  browser, not batch screenshots on the Raspberry.
- Adjust `row_span` so short sections fit beside long ones, without holes.
- Do not raise a section's `row_span` to fit new content; prefer a section of its own.
- Update the expected values in `homeassistant/tests/test_sistema_desktop_packing.py` (or in
  the dashboard's layout test) and run that test, even when `affected-tests` does not list it.
- Also check the phone order, which does not change.

<!-- lang: pt-BR -->

## Layout e página obrigatórios

Todo painel novo ou alterado segue o layout "Casa Vitória", aprovado pelo proprietário. As regras,
como instaladas, estão em "Regras de desenho" de `docs/DASHBOARDS.md`; quando uma proposta e esse
documento divergem, o documento traz a decisão mais recente.

- Trabalhe só na página que o proprietário indicou. Se o Home Assistant gera essa página e ela não
  aceita o conteúdo, diga isso e combine o destino antes de criar qualquer coisa em outro lugar.
- Use Sections com até três colunas, cabeçalho, selos para o resumo e o tema `casa`.
- Dê a cada seção um `heading`; os cartões abaixo dele não têm título próprio.
- Use tiles de meia largura para comandos e valores simples, e largura cheia para resumos e
  gráficos. Não defina alturas próprias.
- Use nomes curtos em português no cartão, com a cópia em inglês gerada.
- Escreva todo endereço novo de página (chave do painel e `path` da aba) em inglês, nos dois idiomas.
- Mostre uma seção de atenção só enquanto houver algo errado. Cor indica estado, nunca enfeite.
- Ação física pede confirmação e diz o que vai acontecer.
- Prefira cartões nativos e não acrescente dependência de frontend sem necessidade.
- Entregue tudo que for novo com histórico no painel, leitura pelo MCP, documentação e memória.
  Decida, para cada atuador novo, se o MCP pode comandá-lo; por padrão, ele pode.

## Formatação numérica dos dashboards

Todo número apresentado ao usuário em dashboards deve seguir a convenção
pt-BR: `.` como separador de milhar e `,` como separador decimal. Preserve os
estados canônicos como números para cálculos, histórico e automações; não grave
valores pré-formatados como estado de sensor. Sensores numéricos usados por
cards nativos devem declarar `unit_of_measurement` e `state_class` adequados
para que o frontend aplique a localização. Valores numéricos renderizados em
Markdown/Jinja devem importar e usar
`custom_templates/formatting.jinja::format_number_ptbr`. Ao criar ou alterar
um dashboard, atualize os testes de regressão que verificam esse contrato.

## Separação entre produtores, decisões e apresentação

Não force todos os dados exibidos a nascer no Node-RED. Integrações do Home
Assistant, MQTT, sensores passivos e workers sanitizados podem continuar como
produtores dos fatos brutos que realmente lhes pertencem. Políticas e decisões
operacionais de automação pertencem ao fluxo canônico do Node-RED; dashboards
e cards são consumidores.

Em todo dashboard ou card novo ou materialmente alterado:

- consuma entidades, estados, razões e atributos canônicos já publicados;
- limite Jinja e JavaScript a formatação, localização, layout, tabelas, gráficos,
  rótulos diretamente derivados do estado canônico e estado local da interface;
- uma idade pode ser convertida para texto legível, mas sua classificação em
  `fresh`, `stale`, `available` ou equivalente deve vir pronta do produtor
  canônico, sem threshold local;
- não recalcule distância, raio, seleção de fonte, disponibilidade, stale,
  threshold, cooldown, dedupe, retry, backoff, lifecycle ou autorização de
  efeito;
- um botão pode representar uma intenção explícita do usuário, mas o Node-RED
  deve validar, decidir, deduplicar, aplicar gates e executar ou simular o
  efeito;
- JavaScript de custom cards pode manter rascunho, histórico visual, loading e
  preferências de interface, mas não pode implementar política residencial;
- acrescente regressão que prove a existência do produtor canônico e rejeite a
  reintrodução da mesma decisão no dashboard.

Se um valor exibido exigir interpretação operacional, publique também a
classificação e a razão canônicas. Não esconda essa interpretação em texto,
cor ou ícone calculado exclusivamente no frontend.

## Leituras conferidas antes dos indicadores

Uma leitura bruta de um equipamento ou de uma API de nuvem ainda não é indicador. Antes que
qualquer número, gráfico, previsão ou estatística a use, confira-a com as leituras que
precisam concordar com ela (no carro: hodômetro contra o tempo decorrido, combustível contra
a distância rodada, autonomia do provedor contra o combustível; no histórico: cada linha
contra as vizinhas).

- Mantenha uma conferência canônica por fonte e ligue todo consumidor (painel, cálculo,
  histórico, MCP) aos valores conferidos; nunca refaça nem pule a conferência no consumidor.
- Uma leitura que contradiz as outras fica retida e o último valor coerente continua
  publicado. Aceite o valor novo só quando vários relatórios distintos o confirmarem ao longo
  do tempo, ou quando o proprietário o aceitar explicitamente.
- Publique a retenção com o motivo e o valor bruto, para a decisão ficar visível.
- O histórico que não passa pela conferência (linhas do recorder, janelas SQL) aplica a
  mesma regra às próprias linhas e descarta picos e mergulhos isolados.
- Uma leitura retida não é, sozinha, notificação de erro.
- Acrescente um replay da falha real que motivou a conferência.

## Encaixe das seções no computador

Toda mudança em painel que acrescente, remova, mova ou mude a altura de cartão
ou seção exige revisar o encaixe das seções no computador. Isso vale até para um
cartão a mais numa seção existente.

- Meça a aba alterada no navegador a 1366, 1440 e 1920 px. Use o navegador do
  computador do proprietário, não screenshots em lote no Raspberry.
- Ajuste `row_span` para que as seções curtas encaixem ao lado das longas, sem
  buracos.
- Não aumente `row_span` de uma seção para caber conteúdo novo; prefira uma
  seção própria.
- Atualize os valores esperados em
  `homeassistant/tests/test_sistema_desktop_packing.py` (ou no teste de layout
  do painel) e rode esse teste, mesmo que `affected-tests` não o liste.
- Confira também a ordem no celular, que não muda.
