# Práticas de trabalho

## Comunicação e escopo

- Responda no chat em português brasileiro, salvo pedido contrário. Convenções
  já definidas para código, documentação ou integrações prevalecem.
- Ao adicionar uma integração, automação ou assistente semelhante, mantenha o
  existente. Remoções ou substituições exigem pedido explícito.

## Alterações e documentação

- Toda alteração não trivial em flows, pacotes do Home Assistant, integrações
  ou ferramentas deve atualizar o guia relacionado em `docs/` ou criar um
  novo, seguindo o estilo do repositório.
- Ao alterar a lógica de um nó no Node-RED, atualize também seus nomes,
  comentários e textos no canvas que descrevam esse comportamento.

## Git

- Para alterações acumuladas e independentes, separe commits por assunto e
  revise o índice antes de cada commit.
- Mensagens novas seguem Conventional Commits em inglês, com descrição
  imperativa iniciada em minúscula e assunto de até 72 caracteres; o contrato
  vigente está em `AGENTS.md` e `CONTRIBUTING.md` e é verificado por
  `scripts/commit-message-check.mjs`. Os hooks versionados, ativados por `make
  install-git-hooks`, bloqueiam mensagens manuais inválidas em `commit-msg` e
  executam `make validate-public` com árvore limpa em `pre-push`.
- Imediatamente antes de `git push`, confira `git status` e o histórico recente
  do branch. Se houver commit inesperado, não o publique nem o descarte sem
  confirmar o escopo com o usuário.

## Revisão documental automatizada

- A aba `revisao_documental_semanal` do Node-RED é a fonte única do agendamento
  e do acionamento manual. `scripts/weekly-docs-review.mjs` permanece como
  worker canônico; o prompt instrui o agente, mas o worker conserva a autoridade
  para allowlist, validação, commit e push.
- O escopo da revisão é a documentação em geral (raiz, `docs/`, manifesto
  i18n, changelog, Markdown ao lado do código, templates do GitHub e
  memórias), definido em `isAllowedReviewPath`. Instruções de agente, prompts,
  benchmarks congelados, componentes vendorizados e a fonte/SVG do diagrama
  detalhado de arquitetura ficam fora: o worker não tem o Mermaid CLI fixado.
  A visão geral `docs/assets/smart-home-overview.svg` é escrita à mão e entra. Pendências que
  exigem código são registradas no log sem bloquear a parte documental.
- Na versão atual do CLI, `codex exec --approve-for-me` já usa revisão
  automática com sandbox `workspace-write`. Não combine essa opção com
  `--sandbox`; a regressão fica em `scripts/weekly-docs-review.test.mjs`.
- O checkout do agente é intencionalmente um worktree em `detached HEAD`, preso
  ao baseline validado pelo worker. A conclusão só é aceita com o recibo JSON
  transitório; saída zero sem recibo ou com bloqueio não pode virar
  `no_changes`.
- `remote_authentication_failed` pode mascarar falha de DNS anterior ao SSH.
  Verifique separadamente resolução dentro do contêiner, validade da chave e
  leitura do remoto antes de trocar credenciais.
- Se apenas `docs-review-scheduler` reteve resolvers obsoletos, recrie somente
  esse serviço e confirme DNS, leitura remota e `next_run`; não reinicie a
  stack residencial.

<!-- memory-record {"id":"serializar-worktree-com-promotor-residencial","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-02","evidence":[{"file":"scripts/install-daily-update-nodered-bridge.sh","sha256":"daccd9c1f523e84037ccaa61f226f3052a2b7efe6ed5ea469afb5f631886f90d"},{"file":"scripts/promote-kia-uvo-candidate.mjs","sha256":"328c20637d312042e68c09030b7e62bf600dcbe2f111029c29d6d1c45924f09b"},{"file":"scripts/promote-kia-uvo-candidate.test.mjs","sha256":"33b91918ce17a82e79b2e40203c5256876b10fcf7a385d07822236ac2206a104"},{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"6960b7a3000c2ea875617939fbb42b617513def74e1a2ad797a244a66624bc3a"},{"file":"nodered/tools/test-daily-host-update-flow.mjs","sha256":"96b910753f49997ed38433b515f870eae3b0482082b23d7ba0f3163a88d78b34"},{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"f5c0883e87243a75e75c929b94a6436c10f837f59466ea164fdb847a9238d0c2"},{"file":"scripts/process-git-backup-request.sh","sha256":"f7e17ba33962db854755694ba8ff88c3ab7c1fb3d7b6413b1eabcfc97cc77792"},{"file":"scripts/git-backup-request.test.mjs","sha256":"0d41f325535920a086551d49e2b15336d061d5af47c6298de7f88d0be51be7b9"},{"file":"scripts/weekly-docs-review.mjs","sha256":"7f73fad81c941b768f3a95afd3cdc02710194be1d0bb276ce80a2cca788364cd"},{"file":"scripts/weekly-docs-review.test.mjs","sha256":"39d714c4404a65fc77ed08bae305c910e6fdf040496990cf21fa075ac1ed0701"},{"file":"nodered/tools/install-weekly-docs-review-flow.mjs","sha256":"3ba1f619f44821f6dfa1196342479bfaaf2c97e2eb82dd9e9834bc2ecfa5f0de"},{"file":"docs/REVISAO_DOCUMENTACAO_SEMANAL.md","sha256":"fbb473db99aba61dea7b8864df82d8abf6700feebcfe47f1935c42b7e82eb66d"}]} -->
## Serializar manutenção Git com o promotor residencial

Atualizações, promotor Kia, ponte de backup Git e revisão documental compartilham .daily-maintenance.lock durante toda a transação, incluindo validação e push. Operações interativas que tornem a worktree temporariamente limpa devem respeitar esse mesmo lock: o cron pode interpretar a limpeza como autorização para iniciar uma promoção já aprovada. Restaurar alterações alheias durante a validação do runtime impede o commit da candidata. Se o runtime já foi aplicado, confira os bytes contra a candidata e retome apenas a etapa Git; não reinstale por causa de falha de publicação. Reconcilie alterações já publicadas com origin/main antes de retomar, preservando trabalho concorrente. O promotor preserva applied_pending_git durante outra atualização do host; worktree_changed e main_behind_remote são adiamentos tipados. O tab atualizacoes_diarias recebe códigos enumerados, mostra espera em amarelo e mantém git_publication_failed como falha observável. A regressão usa Git temporário até publicação sem reinstalar; o canvas oferece reset, Git ocupado e conclusão até o terminal dry-run.

A revisão documental usa uma janela separada da manutenção residencial; horários distintos não substituem o lock. Contenção preserva os pedidos de backup e revisão, sem iniciar Git ou Codex antes da liberação. A revisão mantém o pedido no watcher existente até obter o slot. O backup chamado de dentro de um update não readquire o lock: a ponte independente o adquire antes de chamar git-backup.sh, evitando autobloqueio.

<!-- /memory-record -->

<!-- memory-record {"id":"github-actions-e-dependabot-ci","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-11-29","evidence":[{"file":".github/dependabot.yml","sha256":"806f25b8fdc24d6d73daed173dca2b3350d5017103308f8aa557b11ef73783db"},{"file":"docs/GITHUB_REPOSITORY_SETTINGS.md","sha256":"6fa39a5b27658c3ba02f3c13bf6c4d166fd8f35271682eaba3aec5b67b7a3a21"},{"file":"scripts/github-audit-export.test.mjs","sha256":"5d8709076fe520b045c77aae4c200fdffe7cb8fc85ff2f7e2e9b26e29bcb559d"}]} -->
## Atualizações de dependências do CI

Os workflows fixam actions externas pelo SHA completo do upstream com a versão em comentário na mesma linha. O Dependabot propõe PRs semanais para as actions e dependências diretas de validation/ em versões minor e patch. Revise os PRs com Canonical public validation. A exportação de auditoria que grava o identificador na main reage apenas a pushes nessa branch, preservando a revisão de PRs em branches de atualização. A rotina npm do Node-RED continua no tab atualizacoes_diarias.

<!-- /memory-record -->
