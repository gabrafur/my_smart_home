# Auditoria do MCP e motivo de `operation_unavailable`

[Português (principal)](audit-resilience.md) · [English](audit-resilience.en.md)

Em 29/11 a Eva leu seis páginas de um painel (`project_read`) e a sétima voltou como
`observation_unconfirmed`. A sétima chamada não chegou ao broker de arquivos: falhou no
frontend, onde o único código possível era `operation_unavailable`. A prova direta se perdeu
porque o journal do namespace `raspberry-mcp` ficava em `/var/log`, que no DietPi é um disco
em RAM truncado a cada hora.

## O que mudou

| Parte | Comportamento |
| --- | --- |
| Journal `raspberry-mcp` | `Storage=volatile` em `/run/log/journal` (até 48 MiB, 7 dias); sai da limpeza horária, ainda some no reboot |
| Linha de auditoria | O stderr do frontend é um socket não bloqueante para o journald. A gravação espera até 1 s quando o socket está cheio e completa escritas parciais |
| Auditoria indisponível | A linha `started` que não grava recusa a chamada com `audit_sink_unavailable` (nenhuma chamada roda sem auditoria); as demais linhas são descartadas e contadas, sem derrubar a conexão |
| `operation_unavailable` restante | Uma tentativa de conexão ao socket de operações separa `operation_broker_unreachable` (sem conexão agora) de `operation_broker_refused` (alcançável: broker ocupado com outra chamada ou recusa sem código). A chamada não é repetida |
| Chamada sobreposta | Falha enquanto outra chamada da mesma conexão está no broker (ele trava sem esperar) vira `operation_broker_busy`: aguarde a outra e chame uma vez. Sobreposição com outra conexão não é visível aqui |
| `operation_status` e `change_validate` | Com `change_id` bem formado, sem sobreposição e broker alcançável, a recusa vira `operation_id_unknown_or_broker_busy`: o registro não existe, expirou (1 h) ou está ilegível, ou outra conexão segurava a trava. Confira o ID e, se estiver certo, chame uma vez. Codificar dentro do broker exigiria refixar a cadeia presa à âncora de continuidade. Desde 03/12/2026 o `operation_status` devolve esse caso como resposta normal (`state=not_found_or_busy`, `absence_proven=false`, `effect=none`), sem `isError`: o ChatGPT troca qualquer erro MCP por um `INVALID_ARGUMENT` sem texto e a Eva não via a causa. `change_validate` continua como erro |
| Cliente fechou antes | Desde 03/12/2026, quando o cliente fecha a conexão antes da resposta, o `EPIPE` (ou `ERR_STREAM_DESTROYED`) no stdout vira a linha de auditoria `outcome=peer_closed` e a instância termina com status 0. Antes, o `maintenance-entry.mjs` selado gravava sem tratar o erro e a instância morria com status 1 (02/12 23:24 UTC, journal `raspberry-mcp`). Outros erros do stdout continuam derrubando a instância |

Os arquivos selados `expanded-server.mjs` e `operations.py` não mudam: a camada nova fica em
`scripts/raspberry-mcp/audit-resilience/availability-route.mjs` e entra no frontend pelo
`private-content-route.mjs`. Conexões novas a usam; uma conexão já aberta mantém o código
anterior até reconectar.

Instalação pelo operador Root `audit-resilience/install.py` (`selftest`, `prepare`, `apply`,
`verify`, `rollback`). O `apply` reinicia só o journald desse namespace (`--relinquish-var` não
aceita namespace); o journald guarda os logs abertos durante o reinício. `verify` lê todas as
páginas de `sistema.yaml` por uma conexão nova e confere as linhas de auditoria no arquivo de `/run`.
