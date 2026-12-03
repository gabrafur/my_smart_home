# Margem de I/O dos observadores do host na manutenção noturna

Na madrugada de 03/12/2026 o pull da imagem do Home Assistant Core e os
reinícios de containers saturaram o cartão SD. `raspberry-mcp-collect`,
`raspberry-procmon`, `raspberry-eva-notice-transport` e
`raspberry-host-heartbeat` falharam 61 vezes com `start operation timed out`.

O escalonador do cartão é `mq-deadline`, que atende primeiro RT e best-effort e
deixa a classe idle por último. O coletor MCP e o transporte da Eva rodavam em
`IOSchedulingClass=idle` e ficavam sem disco enquanto o `dockerd` escrevia.

Cada arquivo deste diretório é instalado como
`/etc/systemd/system/<unidade>.service.d/zz-maintenance-io-budget.conf`
(root:root 0644). O prefixo `zz-` faz o drop-in ser lido por último, depois do
`timeout-budget.conf` existente do heartbeat. Efeito:

- coletor MCP e transporte da Eva: best-effort prioridade 7 (a mais baixa da
  classe) e `TimeoutStartSec=45`;
- procmon e heartbeat: `TimeoutStartSec=45`; classe e prioridade inalteradas.

Os timers (50–60 s) nunca sobrepõem um oneshot em execução, então uma margem
maior reduz disparos durante a saturação em vez de acumulá-los. Deadlines
internos (transporte de 10 s do heartbeat, prazos da fila da Eva) não mudam.
Aplicação: instalar os quatro arquivos e recarregar o gerenciador; não
reiniciar nem disparar os serviços. Reversão: remover somente os arquivos cujo
hash corresponda e recarregar. O observador do Node-RED também trata a janela
de manutenção como contexto (`docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md`).
