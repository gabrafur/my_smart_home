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
  and clean-room runs go to CI or an isolated machine, whose own limits apply
  there.
- Stop the agent's load and reduce or end subagents if SSH, the dashboard or
  services degrade. Never restart the host or the stack to finish work.
- Do not use `make -j` or test concurrency on this host.
- Disk swap: `.agents/skills/ssd-usb-migration/SKILL.md`.

Persistence and full validation do not authorize sacrificing the house.

## Where to develop

Development lives only in the WSL copy on the owner's PC. The Raspberry
repository holds what runs the house and its daily updates.

- Do not create branches, worktrees, stashes, extra clones, drafts or review
  trees on the Raspberry. There, read, prepare and run approved plans.
- Remove the temporary plan folder from the host when the plan ends.
- Found unfinished work there? Copy it to the WSL repository, check the hashes,
  then remove it. Keep live files, backup references and folders in use.
- Eva's checkout and its task files are day-to-day operation and stay there.
- Eva may proactively handle faults from ChatGPT Dots or Claude Duet.
  Keep evidence and operational receipts on the host. Develop and test fixes
  in WSL. Apply the deployment controls below, verify the result on the host
  and commit only the reviewed change. Verify GitHub and WSL synchronization.
  See `.codex/instructions/eva-threads.md` before routing a repair.
- The PC is off? Wait for it. Day-to-day routines keep running on their own.

## Agent model and effort

For Codex and Claude Code, read `.codex/instructions/codex-general.md` before
launching a new task, author, reviewer or operational verification session.
Explicitly choose proportional model and effort; do not inherit the last UI
selection or default automatically. Keep protected profile and admission
requirements intact.

## Deployments to the home

Classify every agent change to live configuration or code by its effects,
including dashboards in YAML or storage, APIs, browser sessions, SSH and
administrative tools. Development, isolated tests and Git publication alone
remain separate. A push that triggers deployment must satisfy this rule
before it triggers. Access to an administrator session grants no approval.

- Record the target, exact diff, baseline, risk and reason. Obtain independent
  read-only review in another thread with the same resolved model and effort.
  Follow the routing policy to choose this proportional common profile before
  authoring and verify the protected sessions. Preserve all service controls,
  including both Node-RED reviewers.
- Low risk (e.g. reversible wording only) proceeds automatically after review.
  Medium risk (e.g. new live video streams) and high risk (e.g. access changes
  or possible service loss) each require one owner decision in Home Assistant.
  The authenticated owner terminal can record a signed decision for the same
  plan. Apply the stricter applicable classification.
- Stop at three reviews. After three unfavorable reviews, fix what is
  feasible and test the final version. Preserve the original drafts and
  objections. Show corrections, test results and outstanding issues. Submit
  that exact version for one high-risk owner decision in Home Assistant.
  Keep all technical checks and the separate Node-RED process. If the
  installed controller blocks submission, report it and stop deployment.
- Check resource headroom and expected load, preserve a recoverable baseline
  and verify the rollback procedure. Recheck the plan before applying once.
  Read back the result and verify service health, resource use and effects.
  Stop on degradation and follow the reviewed recovery procedure.
- Outside Node-RED flows, use `docs/raspberry-mcp/reference/admin-approval.en.md`.
  `raspberry-ha-config set-template` and `reload-resources` run only through a
  plan approved there; write in its `reason` which AI acted, because the account
  is shared. See `docs/raspberry-mcp/reference/home-assistant-config.en.md`.
- Never use or suggest the "Actions" screen of Home Assistant, not even for a
  test: a wrong selection there acts on the house at once.
- A missing approval channel, rejection, expiration or changed plan stops
  the deployment. Keep development staged and resolve the cause. Never
  switch accounts, formats or tools to evade a control.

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
  Repetições e clean-room vão para CI ou máquina isolada, onde valem os limites
  dela.
- Pare a carga do agente e reduza ou encerre subagentes se SSH, dashboard ou
  serviços degradarem. Nunca reinicie host ou stack para concluir trabalho.
- Não use `make -j` nem concorrência de testes neste host.
- Troca de disco: `.agents/skills/ssd-usb-migration/SKILL.md`.

Persistência e validação completa não autorizam sacrificar a casa.

## Onde desenvolver

O desenvolvimento fica só na cópia do WSL, no PC do proprietário. O repositório
do Raspberry guarda o que faz a casa funcionar e as atualizações do dia a dia.

- Não crie no Raspberry ramos, worktrees, stashes, outros clones, rascunhos nem
  árvores de revisão. Lá, só leia, prepare e execute planos aprovados.
- Remova do host a pasta temporária do plano quando ele terminar.
- Achou trabalho inacabado lá? Copie para o repositório do WSL, confira os
  hashes e só então remova. Preserve arquivos ativos, referências de backup e
  pastas em uso.
- A cópia da Eva e os arquivos de tarefas dela são do dia a dia e ficam lá.
- A Eva pode tratar falhas proativamente pelo ChatGPT Dots ou Claude Duet.
  Mantenha as evidências e os recibos operacionais no host. Desenvolva e
  teste as correções no WSL. Siga os controles de implantação abaixo, confira
  o resultado no host e faça commit só da mudança revisada. Confira a
  sincronização com o GitHub e o WSL. Antes de encaminhar uma correção,
  consulte `.codex/instructions/eva-threads.md`.
- O PC está desligado? Espere. As rotinas do dia a dia continuam sozinhas.

## Modelo e esforço dos agentes

No Codex e no Claude Code, leia `.codex/instructions/codex-general.md` antes
de abrir uma sessão de tarefa, autoria, revisão ou verificação operacional.
Escolha explicitamente modelo e esforço proporcionais; não herde o último
modelo da interface ou o padrão automaticamente. Preserve os requisitos de
perfil protegido e admissão.

## Implantações na casa

Classifique pelos efeitos toda alteração de agente em configuração ou código
de produção, incluindo painéis YAML ou storage, APIs, navegador, SSH e
ferramentas administrativas. Desenvolvimento, testes isolados e publicação
apenas no Git seguem separados. Se o push dispara implantação, aplique esta
regra antes do disparo. Acesso a uma sessão administrativa não dá aprovação.

- Registre destino, diferença exata, base, risco e motivo. Obtenha revisão
  independente somente de leitura em outra thread com o mesmo modelo efetivo
  e esforço. Siga o roteamento para escolher esse perfil comum proporcional
  antes da autoria e confira as sessões protegidas. Preserve todos os controles,
  inclusive os dois revisores do Node-RED.
- Baixo risco (como texto reversível) segue automaticamente após revisão.
  Médio risco (como novas transmissões de vídeo ao vivo) e alto risco (como
  mudança de acessos ou possível indisponibilidade) exigem uma decisão do
  proprietário no Home Assistant. O terminal autenticado pode registrar uma
  decisão assinada para o mesmo plano. Aplique a classificação mais rigorosa
  cabível.
- Encerre a revisão na terceira rodada. Após três negativas, faça os
  ajustes possíveis e teste a versão final. Guarde minutas e objeções
  originais. Mostre as correções, os resultados dos testes e as pendências.
  Envie essa versão exata para uma decisão de alto risco do proprietário
  no Home Assistant. Preserve as verificações técnicas e o processo próprio
  do Node-RED. Se o controlador instalado impedir o envio, informe o
  bloqueio e pare a implantação.
- Confira a folga de recursos e a carga esperada, preserve uma base recuperável
  e verifique o procedimento de reversão. Reconfira o plano antes de aplicar
  uma vez. Releia o resultado e confira saúde, consumo de recursos e efeitos.
  Em caso de degradação, pare e siga o procedimento de recuperação revisado.
- Fora dos fluxos do Node-RED, use `docs/raspberry-mcp/reference/admin-approval.md`.
  `raspberry-ha-config set-template` e `reload-resources` só por plano aprovado
  ali; escreva no `reason` qual IA agiu, porque a conta usada é
  compartilhada. Veja `docs/raspberry-mcp/reference/home-assistant-config.md`.
- Nunca use nem indique a tela "Ações" do Home Assistant, nem para teste: uma
  seleção errada ali age na casa na hora.
- Canal de aprovação ausente, recusa, expiração ou plano alterado impedem a
  implantação. Preserve o trabalho preparado e resolva a causa. Nunca troque
  conta, formato ou ferramenta para contornar um controle.
