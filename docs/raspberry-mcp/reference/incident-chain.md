# Cadeia de incidente: evento, tarefa, conclusão e verificação

[Português (principal)](incident-chain.md) · [English](incident-chain.en.md)

`incident_chain_read` liga, pelo mesmo ID, o aviso do Home Assistant que originou um
pedido, a tarefa enviada por causa dele, como ela terminou e se o aviso sumiu
depois. Foi pedido pela Eva: `events_status` confirma o recebimento do webhook e
`codex_task_status` mostra a tarefa, mas faltava fechar o ciclo.

## O que a leitura junta

| Parte | Fonte (somente leitura) |
| --- | --- |
| Evento | Registro de eventos do MCP: `ha_notification` com `object_id`, `revision`, fase (`added`, `updated`, `removed`) e horário, incluindo o arquivo de eventos já resumidos |
| Tarefa | Banco do task-control: tarefa, envio (`operation_id`) e auditoria |
| Conclusão | Estado final do envio e a resposta liberada pelo filtro do broker (`state`, `summary`, `next_step`) |
| Verificação | Evento `removed` do mesmo aviso depois da conclusão |

O ID do incidente é o `object_id` de 64 hexadecimais (o mesmo de `ha_notifications` e
`events_status`). O vínculo da tarefa vem, nesta ordem:

1. `authenticated_incident_binding`: o registro `incident_binding_v1:<objeto>:<revisão>` que
   o adaptador grava antes do envio.
2. `identity_recipe`: o envio tem como ID o sufixo de 32 caracteres da revisão, ou a tarefa
   se chama `eva-workspace-<prefixo de 32 do objeto>` (`identity_recipe_task_only`).

## Relatório da resposta

As instruções das threads da Eva (`.codex/instructions/eva-threads.md`) pedem os rótulos
`Causa:`, `Mudou:`, `Evidência:` e `Pendência:` no `summary`. A leitura os separa em
`report.cause`, `changed`, `evidence` e `pending` (`format: labelled`). Um texto sem
rótulos continua disponível inteiro (`format: free_text`). Nada novo sai do banco: a
resposta é a mesma que o filtro do task-control já liberou (sem link, IP ou segredo),
e `answer_withheld` continua indicando quando ela foi retida.

## Verificação

| Estado | Significado |
| --- | --- |
| `resolved_after_completion` | O aviso foi removido depois que a tarefa terminou |
| `resolved_before_completion` | O aviso sumiu antes do fim da tarefa |
| `still_open` | O último evento retido do aviso é `added`/`updated` |
| `no_completion_yet` | Nenhum envio terminou |
| `no_task_linked` | O aviso existe, mas nenhuma tarefa está ligada a ele |
| `unknown` | Não há evento retido do aviso |

O vínculo prova a origem do pedido, não a causa. A remoção do aviso também não é prova
funcional: indica só que a condição monitorada deixou de valer. Avisos sem tarefa são
contados em `unlinked_notifications`, sem inventar vínculo.

## Argumentos e limites

`incident_id` ou `operation_id` filtram. `window_hours` aceita 24, 72 ou 168 (padrão 72).
`offset`/`page_size` vão até 20 cadeias por página.

Com `incident_id`, `lookup.result` responde `found_with_task`, `found_without_task`
ou `not_in_window`. O último vale só para a janela consultada: repita com 168 horas
quando `next_step` pedir.

A leitura cobre o registro atual das tarefas da Eva, o do conector antigo e o arquivo
de cada um, para onde os resultados vão depois de um dia.

O broker roda por conexão com usuário dinâmico e só a capacidade `CAP_DAC_READ_SEARCH`
para abrir os bancos de eventos e de tarefas em modo `ro`. Não tem rede nem escrita e não lê histórico
bruto de thread.

Código em [`scripts/raspberry-mcp/incident-chain/`](../../../scripts/raspberry-mcp/incident-chain/broker.py)
e operador Root `install.py` (`selftest`, `prepare`, `apply`, `verify`, `rollback`; envolve
a rota MCP por compare-and-swap, sem reiniciar nada).
