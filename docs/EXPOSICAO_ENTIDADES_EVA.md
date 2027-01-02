# Exposição de entidades para a Eva

[Português (principal)](EXPOSICAO_ENTIDADES_EVA.md) · [English](EXPOSICAO_ENTIDADES_EVA.en.md)

A Eva lê o estado da casa pela ferramenta MCP `ha_states_read` e aciona dispositivos por
`ha_entities_read`/`ha_service_call` ([luzes e ações da casa](raspberry-mcp/reference/household-lights.md)).
Este guia define **o que ela pode ler** e como essa lista se mantém atualizada sozinha.

## Regra padrão: expor

Toda entidade de um domínio legível é exposta, **exceto** as que uma regra mantém fora. Uma
entidade nova no Home Assistant (dispositivo, integração ou sensor) entra na lista da Eva na
próxima revisão noturna, sem mudança no repositório.

As regras executáveis estão em
[`scripts/raspberry-mcp/eva-exposure/rules.json`](../scripts/raspberry-mcp/eva-exposure/rules.json).
Esse arquivo é a parte deste documento que a revisão noturna executa. Um teste
(`test_reconcile.py`) falha se um motivo, domínio ou lista permitida existir em um e faltar
neste guia ou na versão em inglês.

### Domínios legíveis

`sensor`, `binary_sensor`, `input_boolean`, `update`, `weather`, `sun`, `input_number`,
`input_select`, `input_datetime`, `calendar`, `todo` e `event`.

Os domínios acionáveis (luz, switch, ar, TV, cortina, aspirador, fechadura, alarme...) já
aparecem com estado em `ha_entities_read`. Por isso, na revisão de leitura ficam com o motivo
`controlled_by_ha_entities_read`.

Exceção só de leitura: lâmpadas e interruptores Zigbee (`light`/`switch` ligados a um aparelho
do Zigbee2MQTT no registro) podem ser lidos por ID exato em `ha_states_read`, com a hora do
último contato de rádio do aparelho. Nunca entram na política nem nas listagens; ver
[estado do Home Assistant v4](raspberry-mcp/reference/home-assistant-states.md).

Para ver o que fica fora, entidade por entidade e com o motivo, use
`ha_states_read view=coverage` ([v5](raspberry-mcp/reference/home-assistant-states.md)).
A visão só conta e explica: não expõe nada que estas regras retêm.

### Conteúdo com texto

Agenda e listas trazem texto livre. Só duas são expostas, e a revisão não acrescenta outras:

- `calendar.casa`: com `entity_id`, a Eva recebe os eventos dos próximos 14 dias, só com título,
  início e fim. Local e descrição nunca saem.
- `todo.shopping_list`: com `entity_id`, a Eva recebe os itens em aberto (título, status e
  prazo).

### O que fica fora e por quê

| Motivo | O que cobre |
| --- | --- |
| `presence` | `person`, `device_tracker`, `zone`; sensores de celulares, relógios e fones (`iphone`, `ipad`, `airpods`, `apple_watch`, `watch_`, `_phone`, `pixel`, `galaxy`, `mobile_app`); localização, distância e direção (`_location`, `_geocoded`, `_distance`, `_latitude`, `_longitude`, `_direction_of_travel`, `_zone`); qualquer sensor do mesmo aparelho de um `device_tracker`, exceto o veículo (`vehicle_primary`) |
| `personal_content` | Calendários e listas fora das duas acima |
| `trip_content` | Resumos de viagem do carro (`_trip_info`, `_trips_m`), que podem trazer lugares |
| `physical_identifier` | Chassi, número de série e MAC (`vehicle_identification_number`, `_serial_number`, `_mac_address`) |
| `private_name` | Computador de trabalho fora dos três curados (`work_computer`): o nome pode dizer onde o proprietário trabalha |
| `network_identifier` | Endereço IP (`_ip_address`) |
| `raw_internal` | Métricas brutas e códigos IR aprendidos (`_metrics_raw`, `_raw`, `_ir_code`, e os fatos brutos dos coletores, que o Node-RED resume: `ai_connections_facts`, `claude_usage_facts`) |
| `telemetry_noise` | Telemetria interna do Codex e da RTX (`codex_`, `rtx_`); a conta do Codex tem ferramenta própria. Cópias numéricas do uso do Claude (`claude_week_`, `claude_session_`, `claude_tokens_`): a Eva lê tudo em `sensor.claude_usage` |
| `cloud_duplicate` | Leituras antigas do medidor de energia pela nuvem (`kws_306wf_t1_total_power`, `kws_306wf_t1_supply_frequency`): a potência fica em 0 com a casa consumindo. A Eva lê as do medidor local |
| `duplicate_alias` | Entidade com nome antigo do carro quando existe a mesma com o papel `vehicle_primary` |
| `stale_unavailable` | Indisponível há mais de 7 dias (integração morta) |
| `controlled_by_ha_entities_read` | Domínios acionáveis, lidos pela ferramenta de controle |
| `administration` | Automações (`automation`) |
| `side_effect` | `notify` e `tts`: chamar é agir |
| `assistant_internal` | `conversation`, `ai_task`, `stt`, `wake_word` |
| `free_text` | `text` e `input_text` |
| `raw_device_protocol` | `infrared` |
| `image_privacy` | `camera` e `image` |
| `domain_not_readable` | Qualquer outro domínio, até ganhar uma regra |
| `invalid_entity_id` | Id fora do padrão aceito pelo broker |

Além das regras, o broker tem um piso no código: só os domínios legíveis acima passam. Uma
política com pessoa, rastreador, fechadura ou alarme é recusada inteira.

### Semente curada

[`scripts/raspberry-mcp/ha-states/policy.json`](../scripts/raspberry-mcp/ha-states/policy.json)
continua valendo como semente: as entidades dela mantêm o rótulo e os atributos curados
(resultados de backup, rede Zigbee, cobertura Zigbee, versões de firmware...). As demais usam o
`friendly_name` como rótulo e os atributos permitidos do domínio (por exemplo temperatura e
umidade do tempo, versões das atualizações).

## O que todo item novo precisa entregar

Decisão do proprietário, 31/12/2026: o que a casa mostra, o ChatGPT Dots (Eva) e o Claude Duet também
precisam ler e explicar certo. Um item com aparelho, painel, fluxo ou aviso só termina quando:

1. **Estado.** O produtor publica uma entidade com estado próprio, que diferencia normal, problema e sem
   leitura. Sem leitura nunca vira normal.
2. **Motivo e hora.** Motivo, contagens e horários saem como atributos simples: texto curto, número ou
   data. Listas e objetos servem só ao painel, porque a leitura do MCP não os entrega.
3. **Rótulo.** Se o estado sozinho não basta, a entidade entra na semente curada com nome em português e
   até 12 atributos. Nome de pessoa, lugar, IP e identificador ficam fora.
4. **Comando.** Atuador novo tem decisão escrita: se o MCP pode acionar, com qual confirmação e qual
   conferência depois. Relé de portão nunca.
5. **Prova.** Com o caso normal, o de problema e o sem leitura, a resposta da Eva e a do Duet batem com o
   painel, com valor, motivo e hora. Item sem parte nova para ler registra isso na evidência.
6. **Registro.** Guia, memória e, quando a capacidade é nova, os dois READMEs mudam juntos, em português e
   inglês.

O Duet só cumpre a prova depois da [paridade de diagnóstico](raspberry-mcp/remote-connector.md#paridade-de-diagnóstico-com-os-dots).
Até lá, confira com a Eva e deixe a parte do Duet como pendente, sem dar o item por concluído.

## Roteador: presença por decisão do proprietário

A regra `presence` acima continua valendo para as entidades do Home Assistant. A ferramenta
própria do roteador (`router_read`, [referência](raspberry-mcp/reference/router.md)) é uma
exceção autorizada pelo proprietário em 29/11/2026: a lista de clientes mostra todos os
aparelhos com nome, inclusive celulares, relógios e tablets. Com isso a Eva sabe quem está
conectado em casa e desde quando.

MAC e IP continuam fora (`client_id` é um pseudônimo). Os sensores `sensor.roteador_*` do
Home Assistant entram na revisão noturna como qualquer sensor.

## Manutenção, prova e firmware do coordenador (05/12/2026)

- Leituras novas em `infrastructure_read`: `mqtt_probe` (teste funcional isolado do MQTT),
  `flow_proofs` (alarme, aviso do portão e monitor Zigbee contra o Recorder) e
  `restore_linkage` (impressão digital do backup contra a do teste de restauração). Nenhuma
  expõe imagem, credencial ou conteúdo de mensagem.
- `collector_recovery` é a única manutenção autônoma: recupera coletores somente leitura com
  plano, limites e pós-teste ([referência](raspberry-mcp/reference/collector-recovery.md)).
- Firmware do coordenador Zigbee: o proprietário autorizou a Eva a pedir a atualização pelo botão
  `input_button.zigbee_coordenador_atualizar_firmware` (pacote
  `homeassistant/packages/zigbee_coordinator_firmware.yaml`). O botão só registra o pedido: o
  fluxo `atualizacoes_diarias` do Node-RED decide, com os mesmos gates de frescor, dedupe e
  bloqueio do firmware automático, e a autorização vale uma vez por 40 min.
- A ação do PC passou a se chamar `workstation_primary` (papel lógico, sem alias).

## Revisão noturna

```
atualizacoes_diarias (Node-RED, 06:50)
  -> /opt/request-host-update-stage.sh eva-exposure
  -> cron do host: process-update-stage-request.sh eva-exposure (lock de manutenção)
  -> run-daily-host-update.sh eva-exposure
  -> sudo -n /usr/local/sbin/smart-home-eva-exposure-reconcile   (sem argumentos)
  -> /usr/local/lib/raspberry-eva-exposure/reconcile.py + rules.json + pinned.json
  -> /usr/local/lib/raspberry-ha-states/policy.json   (só se mudou)
```

- Lê todos os estados do Home Assistant uma vez, aplica as regras e valida a política gerada
  com o próprio broker antes de gravar.
- **Falha fechada**: Home Assistant fora do ar, menos de 100 estados, política inválida ou
  remoção em massa (mais de 40 entidades e mais de 30% da lista) mantêm a política anterior
  e a etapa falha com um motivo estático.
- O Node-RED recebe uma linha com contagens e motivos
  (`exposed=… added=… removed=… excluded=… changed=… excluded_by_reason=…`), mais os dois
  dados da [inscrição de avisos](#vencimento-da-inscrição-de-avisos). Os ids
  adicionados e removidos ficam só em `/var/lib/raspberry-eva-exposure/last-run.json`
  (root, 0600), com a política anterior em `previous-policy.json`.
- Falha gera o alerta da aba (observador global). Sucesso só atualiza o status do nó.
- O broker relê a política a cada pedido e a rota MCP não tem lista fixa. Por isso nada é
  reiniciado.

### Vencimento da inscrição de avisos

A Eva só recebe os avisos da casa enquanto tem uma inscrição válida. A mesma linha noturna
traz `subscriptions_active` (quantas inscrições valem agora) e `subscription_expires` (o
vencimento mais próximo, em segundos Unix). Não traz id, endereço nem segredo. O Node-RED não
lê esse banco, que pertence ao serviço de eventos. Por isso o helper do host lê só esses dois dados.

Às 09:00 e ao subir, junto da validade das chaves da VPN, a aba `atualizacoes_diarias` decide:

| Situação | Aviso ao proprietário |
| --- | --- |
| Faltam 30, 14, 7, 3, 1 ou 0 dias | uma vez por faixa e data; voltar à mesma faixa com a mesma data repõe o aviso sem push |
| Nenhuma inscrição válida | uma vez, severidade crítica |
| Mais de uma inscrição válida | uma vez |
| Dado ausente ou com mais de 36 h | uma vez |
| Inscrição voltou a ficar válida | remove o aviso, sem push |

As faixas e o limite de 36 h ficam no nó `PARÂMETRO` do grupo. O fluxo só avisa: não renova
nem altera a inscrição. O alerta não prova que a Eva recebeu ou processou os avisos.

Teste: use o RESET e depois L1 a L5 no grupo de testes da inscrição. L1 não gera aviso:
com o estado de TESTE limpo, só pede a remoção de um aviso aberto. L1 a L5 chegam ao dry-run compartilhado, sem push.

Ao instalar, atualize primeiro o helper do host e depois o fluxo. Sem a primeira leitura, o
fluxo espera 36 h antes de avisar. Se a leitura guardada se perder ou estiver à
frente do relógio, um aviso aberto continua. Depois de 36 h ele passa a “inscrição não
conferida”, e só uma leitura válida o remove. Num host que já tem a revisão noturna, o `install.py`
recusa a instalação por cima: a troca do `reconcile.py` exige um plano administrativo próprio.

### Testar e operar

- **TESTE E1/E2/E3** (grupo de testes do subfluxo): pedido, resultado com 3 novas expostas e
  Home Assistant fora do ar seguem até o dry-run compartilhado, sem chamar o host.
- **Revisar exposição agora**: roda a etapa real fora do horário.
- No host, sem gravar nada: `sudo -n /usr/local/sbin/smart-home-eva-exposure-reconcile --dry-run`.
- Regressões: `scripts/raspberry-mcp/eva-exposure/test_reconcile.py`,
  `scripts/raspberry-mcp/ha-states/test_broker.py`, `states-route.test.mjs`,
  `scripts/daily-update-request.test.mjs`, `nodered/tools/test-eva-exposure-flow.mjs` e
  `nodered/tools/test-eva-lease-flow.mjs`.

### Mudar uma regra

Edite `rules.json` e este guia (nas duas línguas) e rode os testes. Depois reinstale pelo
operador root `scripts/raspberry-mcp/eva-exposure/install.py`: as regras instaladas são cópias
root, e a revisão noturna nunca lê o repositório. Para tirar algo da Eva com urgência, a
política aceita `enabled: false`; a próxima revisão preserva esse valor.

### Instalar e reverter

Operador root `scripts/raspberry-mcp/eva-exposure/install.py` (`selftest`, `prepare`,
`apply`, `verify`, `rollback`), uma invocação por verbo, com hashes fixados e
compare-and-swap nos bytes v1 do broker e da rota. `rollback` restaura broker, rota e política
v1 e remove helper, regra do sudo e arquivos novos. A ponte do cron é reinstalada com
`scripts/install-daily-update-nodered-bridge.sh`.

## Renovar o catálogo após mudar uma ferramenta

A revisão noturna muda quais entidades a política admite. A adição de uma entidade
elegível passa a valer no pedido seguinte. Já as definições das ferramentas e dos
parâmetros são carregadas na abertura da conexão do frontend MCP. Uma conexão
persistente anterior ao deploy pode continuar anunciando o esquema antigo enquanto
o broker atualizado já devolve novos campos. Atualizar a lista no plugin, recarregar
o navegador ou usar **Reboot** na Eva pode deixar essa conexão do túnel em uso.

1. Compare o catálogo de uma conexão MCP nova (`tools/list`) com o que a Eva
   oferece. Confira o horário de início do túnel e de sua conexão com o frontend
   em relação ao deploy.
2. Se a conexão antiga persistir, com autorização explícita do proprietário e
   sem operação MCP em andamento, reinicie somente `raspberry-mcp-tunnel.service`.
   Confirme que o frontend aceitou uma conexão nova com o catálogo esperado.
3. Use **Refresh tools** nas configurações do plugin instalado. Peça à Eva uma
   chamada real e somente leitura da capacidade que faltava. Para validar a
   paginação de `ha_states_read`, peça a segunda página com o cursor retornado e
   confirme que as duas páginas têm o mesmo `capture_id`.

Se a nova chamada chegar ao broker e retornar indisponibilidade, investigue o
código de falha da fonte. A presença da ferramenta no catálogo comprova o
esquema disponível; a leitura real confirma o acesso e a cobertura informada.
