# Mandatory protection of the residential host / Proteção obrigatória do host residencial

<!-- lang: en -->

This checkout serves the live house. SSH, Home Assistant, Node-RED, MQTT and
the automations take priority over audits, builds and tests.

**Mandatory for every agent, including Codex and Claude Code.** Before
designing or changing automation, read `.codex/instructions/node-red.md`.
Do not create or extend programs, scripts or helper files in Python,
JavaScript, shell or any other language for logic that Node-RED can perform.
Keep decisions, schedules, state, retries and routing visible in the existing
flows. Prefer native nodes. An external helper is allowed only for the
smallest operation Node-RED cannot perform. Document why it is necessary.

- Subagents only for independent fronts, with separate files and coordination
  by the main agent.
- Keep only one heavy validation, NPM install, clean-room run or broad suite
  at a time. Subagents may not start them on their own.
- Before broad validation or delegating load, check `uptime`, `free -h` and
  `df -h /`; do not start with less than 2 GiB available, disk above 85% or
  high pressure.
- Use the canonical target and `scripts/run-resource-safe.sh`, without bypassing
  the lowered CPU and I/O priority.
- Targeted checks first; at most one broad validation per cycle. Repetitions
  and clean-room runs go to CI or an isolated machine.
- Stop the agent's load and reduce or end subagents if SSH, the dashboard or
  services degrade. Never restart the host or the stack to finish work.
- Do not use `make -j` or test concurrency on this host.
- Disk swap: `.agents/skills/ssd-usb-migration/SKILL.md`.

Persistence and full validation do not authorize sacrificing the house.

<!-- lang: pt-BR -->

Este checkout atende a casa ativa. SSH, Home Assistant, Node-RED, MQTT e
as automações têm prioridade sobre auditorias, builds e testes.

**Obrigatório para todos os agentes, inclusive Codex e Claude Code.** Antes
de projetar ou alterar automações, leia `.codex/instructions/node-red.md`.
Não crie nem amplie programas, scripts ou arquivos auxiliares em Python,
JavaScript, shell ou qualquer linguagem para lógica que o Node-RED possa
executar. Mantenha decisões, agendas, estados, tentativas e roteamento
visíveis nos fluxos existentes. Prefira nós nativos. Só se admite auxiliar
externo para a operação mínima que o Node-RED não consegue executar.
Documente por que ele é necessário.

- Subagentes só em frentes independentes, com arquivos separados e
  coordenação do agente principal.
- Mantenha apenas uma validação pesada, instalação NPM, clean-room ou suíte
  ampla por vez. Subagentes não podem iniciá-las independentemente.
- Antes de validar amplamente ou delegar carga, confira `uptime`, `free -h` e
  `df -h /`; não inicie com menos de 2 GiB disponíveis, disco acima de 85% ou
  pressão elevada.
- Use o alvo canônico e `scripts/run-resource-safe.sh`, sem contornar a redução
  de prioridade de CPU e I/O.
- Checks direcionados primeiro; no máximo uma validação ampla por ciclo.
  Repetições e clean-room vão para CI ou máquina isolada.
- Pare a carga do agente e reduza ou encerre subagentes se SSH, dashboard ou
  serviços degradarem. Nunca reinicie host ou stack para concluir trabalho.
- Não use `make -j` nem concorrência de testes neste host.
- Troca de disco: `.agents/skills/ssd-usb-migration/SKILL.md`.

Persistência e validação completa não autorizam sacrificar a casa.
