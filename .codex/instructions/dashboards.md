# Dashboards

Português primeiro; a versão em inglês segue abaixo e tem o mesmo conteúdo.
Portuguese first; the English version below has the same content.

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

---

# Dashboards (English)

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

