# Luzes e ações da casa pelo MCP

[Português (principal)](household-lights.md) · [English](household-lights.en.md)

A Eva lê e aciona um conjunto fixo de luzes da casa por duas ferramentas MCP:

- `ha_lights_read` lista as luzes registradas com o estado atual no Home Assistant
  (`on`, `off`, `unavailable`). Somente leitura.
- `ha_light_set` liga (`on`) ou desliga (`off`) uma luz registrada e depois lê o
  estado real. `state=confirmed` significa que o Home Assistant informa o estado
  pedido. `unconfirmed` (estado não alcançado em 6 s) e `uncertain` (resposta do
  serviço perdida) nunca são reenviados automaticamente; observe com
  `ha_lights_read`.

Alvos registrados (política `/usr/local/lib/raspberry-ha-lights/policy.json`):
`lampadas_garagem`, `lampada_varanda`, `abajour_sala_de_estar`,
`refletores_jardim` e `refletor_portao_carros`. Só entidades `switch`/`light`
podem ser registradas. As ferramentas acima são a v1/v2. A seção "Controle de toda a casa (v4)" abaixo
amplia o alcance: a Eva agora pode comandar qualquer dispositivo da casa.

## Ações da casa (v3, 20/11/2026)

Depois que a Eva não conseguiu desligar o ar-condicionado nem o PC e o proprietário
pediu que ela tivesse também o portão, duas ferramentas passaram a existir, no mesmo
broker, rota e socket:

- `ha_actions_read` lista as ações registradas e se cada uma pode rodar agora.
- `ha_action_run` (`destructiveHint: true`, então o conector pede confirmação) executa
  uma ação: `target` + `action`, nada mais.

| Alvo | Ação | O que o Home Assistant executa | Confirmação |
| --- | --- | --- | --- |
| `ar_condicionado_escritorio` | `on` / `off` | `switch.turn_on/off` em `switch.ar_condicionado_escritorio_power` | estado lido de volta |
| `workstation_primary` | `poweroff` | `script.turn_on` em `script.pc_desligar` | só que o script rodou; o PC não é lido |
| `portao_garagem` | `pulse` | `button.press` em `button.acionar_portao_da_garagem` | só que o botão registrou o pulso |

O serviço fica fixo pelo tipo da ação (`power`, `poweroff`, `pulse`); a política só
nomeia a entidade e o rótulo. Cada tipo tem limite próprio, separado do das luzes:
`power` 20/h e 5 s, `poweroff` 3/h e 30 s, `pulse` 6/h e 20 s. Nenhum é reenviado
automaticamente: `unconfirmed` e `uncertain` pedem observação, não repetição.

O portão não tem sensor de posição. Um pulso executa o próximo passo do ciclo da
central (abrir, parar ou fechar), e o resultado traz `position_unknown`. O botão só
publica o evento; o Node-RED continua dono do pulso físico (OFF → ON → OFF) e das suas
travas, descritas em [PORTAO_GARAGEM_BOTAO_PULSO](../../PORTAO_GARAGEM_BOTAO_PULSO.md).
Ligar o PC não existe (seria Wake-on-LAN, fora do escopo pedido).

## Caminho

```
conector ChatGPT -> túnel -> frontend raspberry-mcp@ (sem rede)
  maintenance-entry.mjs -> private-content-route.mjs -> lights-route.mjs
  -> /run/raspberry-mcp/ha-lights.sock -> raspberry-ha-lights@.service
  -> REST do Home Assistant em localhost
```

- `maintenance-entry.mjs` tem hash fixado pelo portão de interface da manutenção
  e não muda. `private-content-route.mjs` (não fixado) reexporta sua rota
  envolvida por `makeLightsRoute`; `overlay.py` deriva esses bytes da base
  instalada exata.
- O broker roda por pedido como `DynamicUser`, sem capabilities, com acesso IP
  apenas a localhost e `/mnt/data/docker` inacessível. O token do Home Assistant
  chega só por `LoadCredential` e pertence a um usuário dedicado, sem administrador e
  só local (`eva-household-lights`, grupo `system-users`): lê estados e chama
  `turn_on`/`turn_off`, mas não acessa serviços e APIs administrativos. O token
  administrativo de longa duração não é mais usado pelo broker.
- Limites das luzes: 30 comandos por hora e intervalo de 3 s. Cada comando é gravado em
  `/var/lib/raspberry-ha-lights/commands.json` antes do envio (histórico de 24 h).
- `ha_light_set` não é somente leitura, então o conector mantém sua confirmação de
  interface.
- Cada chamada às duas ferramentas entra no log de auditoria do frontend
  (namespace `raspberry-mcp`, campos `tool`, `id` e `success`).
- `maintenance_capabilities` ganha um bloco `household_lights` com as ferramentas
  e os alvos. O `no_actuators` do broker selado de diagnóstico continua valendo
  para as ferramentas de diagnóstico e manutenção e não é reescrito.

## Operação

Fontes e testes ficam em `scripts/raspberry-mcp/ha-lights/` (`test_broker.py`,
`lights-route.test.mjs`). `install.py` é o operador Root, com os verbos
`prepare`, `apply`, `verify` e `rollback`; esse `rollback` restaura a imagem
anterior da rota de conteúdo privado e remove o socket, as units e o broker.
`upgrade.py` troca a rota da v1 pela v2 com compare-and-swap nos bytes exatos da
v1, e seu `rollback` volta para a v1.

Ferramentas novas só aparecem numa nova conexão do frontend. Depois de instalar,
reinicie o túnel (`raspberry-mcp-tunnel.service`) sem operação MCP em andamento
e, se a lista estiver em cache, atualize as ferramentas do conector no ChatGPT.

Para desativar o controle mantendo a leitura, defina `enabled` como false na
política. Qualquer mudança futura em `private-content-route.mjs` precisa manter o
envoltório de iluminação.

A v3 foi instalada pelo operador Root `closure-claude-1720/ha-lights-r3/deploy.py`
(compare-and-swap nos bytes exatos da v2 de `broker.py`, `policy.json` e
`lights-route.mjs`; imagens anteriores em `BEFORE-V2`; `rollback` volta à v2). O broker
roda por conexão, então não reinicia serviço; o frontend carrega a rota nova na
conexão seguinte (reiniciar `raspberry-mcp-tunnel.service`).

## Papel `workstation_primary` (22/11/2026)

O alvo de desligar o PC passou a ser o papel lógico `workstation_primary`; o nome
pessoal anterior saiu da política e da rota rastreadas. Um alias temporário,
privado e opcional pode ser renderizado na instalação para prompts que ainda usem
o nome antigo: a rota o aceita, converte para `workstation_primary` antes do
broker e o lista em `deprecated_action_aliases`. Redeploy, verificação e
remoção do alias estão em [papéis lógicos do host](host-identity-roles.md).

## Controle de toda a casa (v4, 20/11/2026)

O proprietário pediu que a Eva controle tudo que a casa tem (dispositivos, TV e o resto),
porque só ele e quem mora na casa têm acesso a ela. Duas ferramentas, no mesmo broker:

- `ha_entities_read` lista as entidades controláveis (filtro por `domain` e por `search`,
  páginas de até 200 linhas com `offset`/`next_offset`, padrão 100) com estado e os serviços
  aceitos. Desde a v8 (29/11/2026) cada linha traz também `device_class`, `last_changed`,
  `reported_at` e `measured_at`/`age_seconds` com `age_basis` (nulos quando o valor não é
  válido, nunca a hora da consulta). Nos `climate.*`, `current_temperature_measured_at` é
  sempre `null`, porque a integração não dá horário ao atributo. `current_temperature_value_since`
  diz desde quando o valor é o mesmo, pelo histórico do recorder de 24 h; trocar o modo ou o
  ventilador não o zera. Desde 02/12/2026 cada `climate.*` traz `current_temperature_link`, que
  separa `stable_value`, `stale_link` e `unknown` com `certainty`, `basis`, `quiet_seconds` e a
  cadência observada no recorder (`observed_cadence`): só a entidade indisponível prova
  `stale_link`; sem temperatura informada é `unknown`; gravação na última hora é `stable_value`
  alto; silêncio dentro do maior intervalo já visto é médio, até o dobro é baixo, e acima disso
  fica `unknown`, porque o recorder só grava quando algo muda e não prova o enlace com o
  aparelho. `ha_lights_read` ganhou os mesmos campos de frescor, e `ha_actions_read`
  separa `observed_state`, `available`, `command_allowed_now` (com o motivo do bloqueio),
  `position_known` (falso no pulso do portão) e `effect_readback`.
  Para cada `climate.*` (todos os termostatos e ar-condicionados) a linha traz sempre a
  temperatura medida (`current_temperature`) e a ajustada (`temperature`), com `null`
  quando o aparelho não informa, e ainda, se houver, `target_temp_low`/`target_temp_high`
  (faixa), `current_humidity`, `hvac_action`, `fan_mode`, `swing_mode`, `preset_mode` e a
  unidade: só números e palavras curtas, nenhum outro atributo sai (28/11/2026, pedido do
  proprietário).
  Como várias integrações apagam `temperature` quando o aparelho desliga, cada linha traz
  também `last_set_temperature` e `last_set_at` (sempre presentes, `null` se desconhecidos):
  o último ajuste não vazio guardado pelo sensor
  `sensor.termostatos_ultima_temperatura_ajustada` (pacote `homeassistant/packages/termostatos.yaml`,
  atualizado no instante em que um termostato muda, inclusive ao desligar logo depois de
  um ajuste, e a cada minuto; restaurado após reinício; 29/11/2026). Entradas malformadas
  no sensor são ignoradas.
  Desde 04/12/2026 a rota aceita respostas do broker de até 1 MiB. O limite antigo de 32 KiB
  fazia uma página cheia de `ha_entities_read` falhar no conector com
  `lights_response_limit`, embora o broker respondesse.
- `ha_service_call` (`destructiveHint: true`) chama um serviço em uma entidade:
  `domain`, `service`, `entity_id` e `data` opcional.

Alcance (política `generic`, Root): `light`, `switch`, `fan`, `climate`, `media_player`
(inclui a TV Samsung e os Fire TV), `cover`, `vacuum`, `remote`, `button`, `scene`,
`script`, `input_boolean`, `input_button`, `number`, `select`, `lock` e
`alarm_control_panel`, cada um com a lista fechada de serviços. `data` aceita só
campos simples e conhecidos (`brightness_pct`, `temperature`, `hvac_mode`,
`volume_level`, `source`...), sem objetos aninhados.

Negado no código, não na política: `script.raspberry_desligar`,
`script.raspberry_reiniciar`, qualquer entidade terminada em `_restart`/`_reboot`
(a Eva não derruba o próprio Raspberry), e o relé do portão
(`switch.rele_acionador_portao`) e seus scripts, que só o Node-RED aciona, e a janela de pareamento
do Zigbee (`switch.zigbee2mqtt_bridge_permit_join`, decisão do proprietário em 05/12/2026: abri-la
admite aparelhos desconhecidos na malha). Os demais switches do coordenador SMLIGHT, inclusive a
atualização automática, continuam controláveis. O portão abre
somente por `ha_action_run` (`portao_garagem`), com limite próprio. Administração do HA,
`homeassistant.*`, `shell_command` e automações não estão no alcance.

Limites: 120 comandos por hora e 1 s entre eles; `lock` e `alarm_control_panel` têm 10
por hora e 10 s. Cada comando é gravado antes do envio e nunca é reenviado.

Desde a v5 (26/11/2026), o estado é lido de volta (`confirmed`/`unconfirmed`) sempre que o
resultado é previsível: ligar e desligar de luzes, `switch`, `fan`, `input_boolean` e TV
(`media_player`: ligada é `on`, `idle`, `playing`, `paused` ou `buffering`; desligada é `off`
ou `standby`), play/pause/stop, `lock`, abrir e fechar `cover`, `climate.turn_off`,
`climate.set_hvac_mode` (contra o modo pedido), início, pausa e volta à base do aspirador e
armar ou desarmar o alarme. A TV tem 20 s de janela, porque acorda pela rede. Aspirador,
cortina e alarme têm 15 s, e o ar-condicionado 10 s. O painel da Moni sempre informa
`unknown`, então os comandos de alarme voltam `unconfirmed`, que é o resultado honesto.
Volume, fonte, temperatura e o resto retornam `accepted` quando o Home Assistant aceitou o
serviço. Para desfazer o alcance
amplo, remova `generic` da política (as ferramentas respondem `generic_control_not_installed`)
ou volte à v3 com `ha-lights-r4/deploy.py rollback`.
