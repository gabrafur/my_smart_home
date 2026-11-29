# Estado do Home Assistant pelo MCP (somente leitura)

A Eva lê o valor **ao vivo** de um conjunto fixo de entidades de status do Home
Assistant pela ferramenta `ha_states_read`, sem navegador, sem senha e sem
depender de nenhum computador ligado. Ela fecha a lacuna entre ler a
configuração de um painel (YAML pelo catálogo) e saber o valor medido agora.

Cada linha traz `state`, `unit`, `last_changed`, `last_updated`,
`last_reported`, `measured_at` (o último relato do sensor, mesmo sem mudança de
valor), `age_seconds`, `available` (falso para `unavailable`, `unknown` ou
entidade ausente) e `collection_error`. Sem `entity_id` lista todas; com um
`entity_id` registrado lê só ela.

A idade de um `input_boolean` mede desde a última mudança, não a última
medição. `input_boolean.nodered_runtime_incident` só muda quando o Node-RED
cai ou volta (automação do `nodered/status` no MQTT). Por isso `off` com
dias de idade significa "nenhum incidente desde então", e não um dado velho.
A prova de que os fluxos estão rodando agora é `nodered_admin_read` com
`view=runtime` e `collection_error` nulo.

## v3: frescor honesto, significado e páginas (29/11/2026)

Pedido da Eva: separar a hora da consulta, a do último reporte e a da medição válida.

- `reported_at`/`report_age_seconds`: quando o Home Assistant recebeu a entidade pela última
  vez (`last_reported`, ou `last_updated`), mesmo que o valor seja `unknown`.
- `measured_at`/`age_seconds` só existem quando o valor é válido. Com `unknown`,
  `unavailable` ou entidade ausente, ficam `null` e `age_basis` vale `no_valid_value`.
  A hora da consulta (`observed_at`) nunca substitui a medição.
- `age_basis: home_assistant_last_report` indica que a idade vem do último reporte (sensores
  que reportam sem mudar o valor continuam com idade baixa). `last_changed` mostra desde
  quando o valor é o mesmo.
- `device_class` em toda linha e, em `binary_sensor`, `meaning` com o que `on`/`off`
  significa no Home Assistant. Exemplos: `lock` `on` = `unlocked`; `door`/`window` `on` = `open`;
  `connectivity` `on` = `connected`.
- Páginas: `page_size` (padrão 150, até 300; uma página de 300 cobre todo o conjunto
  exposto numa captura só), `offset`/`next_offset` e `capture_id` (muda se o conjunto ou o
  filtro mudar entre páginas). `entity_ids` lê até 50 entidades exatas.
- A semente curada passou a expor o diagnóstico do coordenador de atualização do Creta
  (`sensor.vehicle_primary_refresh_coordinator`): saúde, etapa e classe da falha, último
  pedido e sucesso, próxima tentativa e idade do cache e dos dados.

## v2: lista revista toda noite (29/11/2026)

Desde a v2, a política não é mais uma lista fixa de 23 entidades: a etapa `eva-exposure` da
atualização noturna a regenera com padrão expor, e as regras ficam em
[exposição de entidades para a Eva](../../EXPOSICAO_ENTIDADES_EVA.md). Mudanças na v2:

- Domínios legíveis: `sensor`, `binary_sensor`, `input_boolean`, `update`, `weather`, `sun`,
  `input_number`, `input_select`, `input_datetime`, `calendar`, `todo` e `event`. Pessoa,
  rastreador, zona, fechadura, alarme e câmera continuam recusados no código.
- A rota não tem lista fixa (`entity_id` segue o padrão de domínio). Sem `entity_id`, a
  listagem lê todos os estados numa chamada, aceita os filtros `domain` e `search` e traz
  até 150 linhas, com `total`, `truncated` e a contagem por domínio.
- Com `entity_id`, `calendar.casa` traz os eventos dos próximos 14 dias (título, início e fim;
  sem local nem descrição) e `todo.shopping_list` os itens em aberto. A lista vem do único POST
  do broker, o `todo/get_items` somente leitura.
- Valores curtos aceitam letras acentuadas e listas pequenas (por exemplo as opções de um
  `input_select`).

O texto abaixo descreve a v1 e continua valendo para formato das linhas, atributos e
credencial.

## O que pode ser lido (v1)

A política do root (`/usr/local/lib/raspberry-ha-states/policy.json`, fonte em
`scripts/raspberry-mcp/ha-states/policy.json`) lista as entidades da aba
**Saúde** do painel Sistema: saúde, carga, memória, disco, temperatura e uptime do
Raspberry; internet, VPN, Zigbee e Tuya; incidente do Node-RED; os três
resultados de cópia (Git, externa, restauração testada) e os backups do HA;
atualizações pendentes; baterias.

- Só os domínios `sensor`, `binary_sensor`, `input_boolean` e `update` podem
  ser registrados. Alarme, fechaduras, portão, pessoas e localização ficam
  fora: além de acionáveis, o estado deles revela quem está em casa.
- Atributos só saem quando a política os lista para a entidade (por exemplo,
  `freshness` e `last_confirmed_at` dos resultados de cópia; versões das
  atualizações; `unstable_components` da rede Zigbee), e só como valores curtos de máquina. Texto livre vira
  `[withheld]`; `friendly_name` e demais atributos nunca saem.
- O broker só faz `GET /api/states/<entidade>`; não existe caminho para
  chamar serviço. Usa o token do usuário não administrador do Home Assistant
  já usado pelas luzes, entregue pelo systemd (`LoadCredential`).

## Caminho

```
conector -> frontend raspberry-mcp@ -> maintenance-entry.mjs
  -> private-content-route.mjs (v4) -> states-route.mjs
  -> /run/raspberry-mcp/ha-states.sock -> raspberry-ha-states@.service
  -> REST do Home Assistant em localhost
```

`private-content-route.mjs` passa da v3 (luzes + conta do Codex) para a v4, que
envolve também a rota de estado. `maintenance-entry.mjs`, com hash fixado, não
muda, e nenhum serviço é reiniciado: o frontend carrega a rota a cada conexão.

## Instalar, conferir e reverter

Operador root revisado `scripts/raspberry-mcp/ha-states/install.py`
(`prepare`, `apply`, `verify`, `rollback`), uma invocação por verbo e sem
repetição automática. `prepare` exige os bytes exatos da rota v3; `apply` guarda
esses bytes ao lado do operador; `verify` confere arquivos, rota v4, socket e
uma leitura real da carga de 5 minutos. `rollback` desativa o socket, restaura
a v3 e remove os arquivos novos.

Testes: `scripts/raspberry-mcp/ha-states/test_broker.py` (política sem domínios
acionáveis, valor com horário e idade, indisponível, atributos e texto livre
retidos, recusa de entidade não registrada sem ler nada, Home Assistant fora do
ar) e `states-route.test.mjs` (lista igual à política, recusas), executados por
`scripts/raspberry-mcp/ha-states.test.mjs`.
