# Recuperação dos coletores e livro de incidentes

[Português (principal)](collector-recovery.md) · [English](collector-recovery.en.md)

Primeiro procedimento de manutenção autorizado e verificável da Eva
(05/12/2026). Recupera somente os coletores somente leitura que alimentam a
Eva e o `household_status_read`, e registra cada falha num livro de incidentes.
O código fica em `scripts/raspberry-mcp/collector-recovery/`.

## Catálogo fixo

| Coletor | Evidência (horário do produtor) | Velho depois de | Unidade |
| --- | --- | --- | --- |
| `mcp_snapshot` | `/run/raspberry-mcp/snapshot.json` | 5 min | `raspberry-mcp-collect.service` |
| `router` | `.router-status/snapshot.json` | 15 min | `raspberry-router-collect.service` |
| `throttling` | `.throttling-status/status.json` | 5 min | `raspberry-throttling-collect.service` |
| `mqtt_probe` | `/run/raspberry-mqtt-probe/result.json` | 10 min | `raspberry-mqtt-probe.service` |
| `external_heartbeat` | `/var/lib/private/raspberry-host-heartbeat/status.json` | 5 min | `raspberry-host-heartbeat.service` (somente observado) |

O broker lê só o horário (e, no heartbeat, o estado da última amostra) e
recusa link simbólico. O heartbeat externo envia um ping sem corpo, sem dado
da casa; amostra não aceita pelo provedor fica `failing`. Ele nunca é
recuperado por esta ferramenta.

## Ferramenta `collector_recovery`

- `step=status`: evidência de cada coletor, estado da unidade, timer ativo,
  incidentes abertos e fechados e operações registradas.
- `step=plan` (`collector`): confere evidência velha, incidente aberto, unidade
  parada, timer ativo, memória disponível acima de 1 GiB, uma tentativa por
  incidente, três por coletor e seis no total em 24 h, com 30 min entre
  tentativas. Devolve prévia e `operation_id` válido por 15 min.
- `step=apply` (`operation_id`): confere tudo de novo, grava a intenção
  (`dispatching`) antes do efeito, faz `reset-failed` se a unidade falhou, dá
  `systemctl start --no-block` na própria unidade oneshot do coletor (como o
  timer faria) e espera até 25 s pela evidência nova.
- `step=reconcile` (`operation_id`): só observa. Operação sem desfecho gravado
  vira `outcome_unknown` e bloqueia nova tentativa até evidência nova.

Não há retentativa automática, outra unidade, mudança de timer, dispositivo
ou shell. Coletor ainda velho depois da operação é `not_recovered`, e o
incidente pede o dono.

## Livro de incidentes

`raspberry-collector-incidents.timer` roda a observação a cada 5 min. Cada
coletor tem no máximo um incidente aberto; detecções repetidas só incrementam
`detections`, então não há alerta duplicado. O fechamento registra a causa da
recuperação: `evidence_fresh_after_recovery_operation`,
`evidence_fresh_attribution_unknown` (operação incerta) ou
`evidence_fresh_by_natural_run`. Os incidentes e as operações bloqueadas
aparecem no componente `collectors` do estado da residência.

## Isolamento

Socket `/run/raspberry-mcp/collector-recovery.sock` (root:raspberry-mcp 0660,
um processo por conexão, até 60 s). O serviço roda como root só com
`CAP_DAC_READ_SEARCH`, `ProtectSystem=strict`, escrita apenas em
`/var/lib/raspberry-collector-recovery` e somente sockets Unix.

## Instalação e evidência

O operador `collector-recovery/install.py` (prepare, apply, verify, rollback)
cria arquivos novos só se ausentes e troca a rota por compare-and-swap. A
verificação leu os cinco coletores frescos e confirmou que um plano sobre
coletor fresco é recusado sem efeito. O caminho `apply` está provado pelos
testes isolados (`test_broker.py`: incidente duplicado, operação incerta,
pós-teste pendente, limites e leitor). Até a primeira falha real, não há
recuperação em produção para citar.
