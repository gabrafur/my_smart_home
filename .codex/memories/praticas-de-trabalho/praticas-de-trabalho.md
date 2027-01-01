<!-- lang: en -->

# Working practices

## Communication and scope

- Reply in Brazilian Portuguese unless the user asks for another language.
  Established conventions for code, documentation, and integrations take
  precedence.
- When adding a similar integration, automation, or assistant, keep the
  existing one. Removal or replacement requires an explicit request.

## Eva and the production checkout

The residential checkout serves the live home and daily updates. A published
HEAD can coexist with different working files. Compare the working tree,
the installed components and the published commit independently. Preserve
operational state and isolate development in WSL. See the
[Eva contract](../../instructions/eva-threads.md) for repairs, routing and
verification of publication.

## Changes and documentation

- Every nontrivial change to flows, Home Assistant packages, integrations, or
  tools must update the related guide in `docs/` or add one in the repository's
  style.
- When changing a Node-RED node's logic, also update its names, comments, and
  canvas text describing that behavior.

## Git

- Group independent accumulated changes into commits by topic and review
  the index before each commit.
- New commit messages use English Conventional Commits, with a lowercase
  imperative description and a subject of at most 72 characters. The current
  contract is in `AGENTS.md` and `CONTRIBUTING.md` and checked by
  `scripts/commit-message-check.mjs`. Enable the versioned hooks with
  `make install-git-hooks`. The `commit-msg` hook blocks invalid manual
  messages, and `pre-push` runs `make validate-public` on a clean tree.
- Immediately before `git push`, check `git status` and the branch's recent
  history. If an unexpected commit appears, confirm scope with the user
  before publishing or discarding it.
- Agent commits always use the owner's personal email; the rule and its checks
  are in `.codex/instructions/codex-general.md`. Commits showing an agent
  placeholder or a work address usually mean that checkout has another
  `user.email`, because each clone has its own setting. A script may also force
  the identity with `-c user.email` or `GIT_AUTHOR_*` and `GIT_COMMITTER_*`
  variables. Find which one applies and fix it at the source. Correcting a
  published commit replaces history and needs the owner's explicit
  authorization. Realign every clone, including the residential one, in the
  same operation; otherwise its backup stops with `remote_diverged`.

## Automated documentation review

- The `revisao_documental_semanal` Node-RED tab owns scheduling and manual
  triggering. `scripts/weekly-docs-review.mjs` remains the canonical worker.
  The prompt instructs the agent, and the worker retains authority over the
  allowlist, validation and commit. Host Git backup publishes after integration.
  A dirty primary checkout defers only delivery. The worker retains the
  validated commit in `refs/weekly-docs-review/pending` and resumes under
  the maintenance lock. A changed synchronized base requires a new review.
- `isAllowedReviewPath` defines the documentation scope, covering the root,
  `docs/`, i18n manifest, changelog, Markdown next to code, GitHub templates,
  and memories. Agent instructions, prompts, frozen benchmarks, vendored
  components, and the detailed architecture diagram source and SVG are
  excluded. The worker lacks the pinned Mermaid CLI. The hand-written
  `docs/assets/smart-home-overview.svg` overview is included. The worker logs
  items requiring code without blocking documentation work.
- The agent uses `workspace-write` with `approval_policy="never"`. Commands
  denied by the sandbox fail without escalation.
- The agent's checkout is a detached HEAD worktree pinned to the worker's
  verified baseline. Completion requires the transient JSON receipt. An exit
  code of zero without the receipt, or with a blocker, cannot yield
  `no_changes`.
- `remote_authentication_failed` can mask a DNS failure before SSH. Before
  changing credentials, check container DNS, key validity, and remote read
  access separately.
- If only `docs-review-scheduler` retained stale resolvers, recreate only that
  service and verify DNS, remote reads, and `next_run`. Keep the residential
  stack running.

<!-- memory-record {"id":"serializar-worktree-com-promotor-residencial","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2027-01-01","evidence":[{"file":".githooks/pre-push","sha256":"64fffd1ef1f11adc5c66874add686f6dbfa839b57f0d08c953b22dcb20bcc6b2"},{"file":"docs/GIT_BACKUP_NODERED.en.md","sha256":"7a51c231ae8f4dfb26ea55cd49f9a563ec8385c63d290fa016e824046c957ba2"},{"file":"docs/REVISAO_DOCUMENTACAO_SEMANAL.md","sha256":"b298b64ab5d5910d57d5ad3cb9c9fd30be7e598a333af07e77d9a5e52da864ac"},{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"a53eb45fa1ac4deaadbe2a659d187befaaccefe78264801364269ba7d8452a61"},{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"aefcf76f4567495a3d712b935765e12f7acf9e11c430ad0bdfc51da7898608f4"},{"file":"nodered/tools/install-weekly-docs-review-flow.mjs","sha256":"5322a5db0431db64650ebf689a911a65951fb9637499c3ef40dc7e8b67ba832e"},{"file":"nodered/tools/test-daily-host-update-flow.mjs","sha256":"28c0e7eaf86483d8eb1df0f5343be20715072d5191ae8a5beb904fadef862608"},{"file":"scripts/git-backup-request.test.mjs","sha256":"4a509d0210f2ca3ee5c42c9ee9954d80bc0efe4c096db6d056e5c707368c8a38"},{"file":"scripts/git-publication-evidence.py","sha256":"7f14b399aba3247e98d32bc21ad4d365a6f6c62f75abc1a3e8cd9aeb558cd1a6"},{"file":"scripts/install-daily-update-nodered-bridge.sh","sha256":"6ad69c1ec4dd5c0bcf75d060c46b3d8d6644c1b8f019aff1fdc4f46c3c637d8d"},{"file":"scripts/process-git-backup-request.sh","sha256":"e1798d86a3f8c425ac891bf0b84b233608cdb6a885558a3e84b57715c6502b15"},{"file":"scripts/promote-kia-uvo-candidate.mjs","sha256":"40c2807ff53c54023b598417a8f0a0839ea7a325978eea3e0c959a9fb2217687"},{"file":"scripts/promote-kia-uvo-candidate.test.mjs","sha256":"82c88861dbb2102287046041bbbd7b47f252b4c771989b374d09f4f643396aad"},{"file":"scripts/weekly-docs-review.mjs","sha256":"26da653150a7f51b4df71ea08eda947a1ce5fd49dab6ea9a06254a40a918ea45"},{"file":"scripts/weekly-docs-review.test.mjs","sha256":"7e214b6af045d9fd7387aab526f147ec36e18f5d637b0529fa0d85bedc297db2"},{"file":"scripts/run-resource-safe.sh","sha256":"6676e8ffb13e10ca38208b4d37cecd59f18f44f0dcc5d354d9ce7fc195fb96dc"},{"file":"Makefile","sha256":"d0d99cf1c5b3b87cad3ce2db3bfe01c9a9035c0aa1dffc4449d952de6e9def38"},{"file":"scripts/validate-on-pc.sh","sha256":"664e4f12f33a422722e571f9e055e758e5fc3656c96c0766e7cc282b230d3919"}]} -->
## Serialize Git maintenance with the residential promoter

Updates, the Kia promoter, the Git backup bridge, and documentation review
hold .daily-maintenance.lock throughout the transaction, including validation
and push. Interactive work that leaves the worktree temporarily clean must
respect the same lock because cron can treat a clean tree as authorization to
start an already approved promotion. Restoring another session's changes
during runtime validation prevents the candidate commit. If the runtime is
already applied, compare its bytes to the candidate and resume only the Git
step. A publication failure alone needs no reinstallation. Reconcile changes
already published with origin/main before resuming while preserving concurrent
work. The promoter preserves applied_pending_git during other host updates.
working_tree_changed and main_behind_remote are typed deferrals. The
atualizacoes_diarias tab receives enumerated codes, shows waiting in yellow,
and keeps git_publication_failed observable as a failure. The regression uses
temporary Git repositories through publication without reinstalling. The canvas
offers reset, Git busy, and completion controls through the dry-run terminal.

Documentation review uses a separate window from residential maintenance.
Both windows still require the lock. On contention, backup and review requests
remain pending, without starting Git or Codex until release. Review keeps its
request in the existing watcher until a slot is available. A backup called
from within an update already holds the lock. The independent bridge acquires
it before calling git-backup.sh to avoid self-deadlock.

A clean publication clone has its own local lock file. Coordinate its canonical publisher and pre-push validation with the residential checkout's maintenance lock. A remote receipt proves publication only. The next scheduled backup aligns the residential Git history by itself, while the live files still require their own approved activation.

Weekly documentation review selects the newest eligible model from the worker catalog in order of preference: Luna, Terra, then Sol. A structured provider refusal excludes that version on later runs while it remains listed and eligible. Local selection alone does not prove remote acceptance. Never retry a refused review with another model in the same run.

On Raspberry Pi, pre-push always stops before Git status and worktree creation, including automated backups. Full validation requires an isolated PC or CI. The PC runner returns 4 for partial checks or listed UID failures and 3 for unavailability. It fetches only the pinned public iCloud commit at depth one on the runner and checks its identity before validation.

<!-- /memory-record -->

<!-- memory-record {"id":"github-actions-e-dependabot-ci","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-11-29","evidence":[{"file":".github/dependabot.yml","sha256":"806f25b8fdc24d6d73daed173dca2b3350d5017103308f8aa557b11ef73783db"},{"file":"docs/GITHUB_REPOSITORY_SETTINGS.md","sha256":"6fa39a5b27658c3ba02f3c13bf6c4d166fd8f35271682eaba3aec5b67b7a3a21"},{"file":"scripts/github-audit-export.test.mjs","sha256":"5d8709076fe520b045c77aae4c200fdffe7cb8fc85ff2f7e2e9b26e29bcb559d"}]} -->
## CI dependency updates

Workflows pin external actions to the full upstream SHA with a version comment
on the same line. Dependabot proposes weekly PRs for actions and direct
minor and patch dependencies in validation/. Review these PRs with Canonical
public validation. The audit export that records the ID on main reacts only
to pushes on that branch, preserving PR review on update branches. The
Node-RED npm routine remains in atualizacoes_diarias.

<!-- /memory-record -->

<!-- memory-record {"id":"mantenedor-e-assistentes","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-12-09","evidence":[{"file":".github/CODEOWNERS","sha256":"5fe9b73058786f408ec464265f649446ec908c8d6ca5b1d672012be3c47583d1"},{"file":"CONTRIBUTING.md","sha256":"158f5c0a01193cc1859bcba57375bfedd42c9ac5885a4b547316ddd3adc58856"},{"file":"docs/MEMORIA_VERSIONADA_AGENTES.md","sha256":"5e8e972a895b4cce887bcdf4deec05dffc054475b455302ef149b38cf8a3b225"}]} -->
## Repository maintainer

The owner of my_smart_home maintains the project and uses Codex and Claude Code
to help with maintenance. When the owner requests work on this repository,
discuss maintenance decisions directly with them.

<!-- /memory-record -->

<!-- memory-record {"id":"publicacao-por-commit","category":"OPERATING_PROCEDURE","kind":"PROJECT_DECISION","last_verified":"2027-01-01","evidence":[{"file":".codex/instructions/codex-general.md","sha256":"69c34cc234bf3da251dc3434f664aa718dbef99d12f80875954ca0fb8a8ac805"},{"file":"scripts/git-publication-evidence.py","sha256":"7f14b399aba3247e98d32bc21ad4d365a6f6c62f75abc1a3e8cd9aeb558cd1a6"}]} -->
## Publish an explicit commit from one conversation

Use the isolated publication queue for authorized commits on clean main. A transport check never pushes. A claim only confirms collection. Check the receipt, remote main and CI before reporting success. Resolve uncertain delivery before requesting more work. Keep personal deployment decisions separate.

<!-- /memory-record -->

<!-- memory-record {"id":"explicit-agent-model-routing","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2027-01-01","evidence":[{"file":".codex/instructions/codex-general.md","sha256":"69c34cc234bf3da251dc3434f664aa718dbef99d12f80875954ca0fb8a8ac805"},{"file":".codex/instructions/node-red.md","sha256":"8b77251be84d5d0448a8a5db474d72b69862ee9afd2aa5d88b6e7ef59e81c26c"},{"file":"docs/CODEX_MODELOS.en.md","sha256":"5a3fa48f90af9e897ead2791fb55a46bc988d782fcb6a3d95749b9032e89f9fd"},{"file":"scripts/codex_batch.py","sha256":"4e459043f49967e5f17e4fb107b4eb4e5baab7cde6a206fc43cfa62c13f63a70"}]} -->
## Choose proportional agent profiles

Local development launchers share `scripts/codex_batch.py`. Check the launch receipt and turn metadata when a project default appears ineffective. Choose simple or verify for Luna/low, batch or review for Terra/medium and complex for Sol/high. Use `--match` for protected parity and reserve `--keep-protected` for existing protected Astra work. Reinstall the reviewed module when rebuilding a private launcher.

Validation can run in Codex or Claude Code. Record which client ran which checks and preserve the required independent review, profile parity and approval channels.

Codex and Claude Code share the canonical routing policy in AGENTS.md and `.codex/instructions/codex-general.md`. Choose the model and effort per task or reviewer before launch rather than inheriting the last selection. A protected parity contract remains binding and requires the common profile to be resolved before authoring. An unsupported launcher or missing effective readback is a limitation, not proof of routing. For Eva, verify the reviewed executor release, creation receipt and matching turn metadata separately.

For new flow work the optional start_flow path checks a documented profile and asks the trusted caller for a real pair probe before opening a thread. Confirm installation separately. An offline graph comparison requires a snapshot matching the current MCP hash. Worktree equality alone is inconclusive.

<!-- /memory-record -->

<!-- lang: pt-BR -->

# Práticas de trabalho

## Comunicação e escopo

- Responda no chat em português brasileiro, salvo pedido contrário. Convenções
  já definidas para código, documentação ou integrações prevalecem.
- Ao adicionar uma integração, automação ou assistente semelhante, mantenha o
  existente. Remoções ou substituições exigem pedido explícito.

## Eva e a cópia de produção

A cópia residencial atende a casa e as atualizações diárias. Pode haver
diferenças nos arquivos mesmo com o HEAD publicado. Compare separadamente a
árvore de trabalho, os componentes instalados e o commit publicado. Preserve o
estado operacional e isole o desenvolvimento no WSL. Consulte o
[contrato da Eva](../../instructions/eva-threads.md) para correções,
encaminhamento e conferência da publicação.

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
- Commits de agentes usam sempre o e-mail pessoal do proprietário; a regra e as
  conferências estão em `.codex/instructions/codex-general.md`. Commit com
  endereço fictício de agente ou de trabalho em geral indica outro `user.email`
  naquele checkout, pois cada clone tem sua configuração. Um script também pode
  forçar a identidade com `-c user.email` ou variáveis `GIT_AUTHOR_*` e
  `GIT_COMMITTER_*`. Descubra qual é o caso e corrija na origem. Corrigir
  commit já publicado troca o histórico e exige autorização explícita do
  proprietário. Realinhe todos os clones, inclusive o residencial, na mesma
  operação; senão o backup dele para com `remote_diverged`.

## Revisão documental automatizada

- A aba `revisao_documental_semanal` do Node-RED é a fonte única do agendamento
  e do acionamento manual. `scripts/weekly-docs-review.mjs` permanece como
  worker canônico; o prompt instrui o agente, mas o worker conserva a autoridade
  para allowlist, validação e commit. O backup Git do host publica após a
  integração. Alterações locais adiam apenas a entrega. O worker preserva o
  commit validado em `refs/weekly-docs-review/pending` e retoma sob o lock de
  manutenção. Uma base sincronizada diferente exige nova revisão.
- O escopo da revisão é a documentação em geral (raiz, `docs/`, manifesto
  i18n, changelog, Markdown ao lado do código, templates do GitHub e
  memórias), definido em `isAllowedReviewPath`. Instruções de agente, prompts,
  benchmarks congelados, componentes vendorizados e a fonte/SVG do diagrama
  detalhado de arquitetura ficam fora: o worker não tem o Mermaid CLI fixado.
  A visão geral `docs/assets/smart-home-overview.svg` é escrita à mão e entra. Pendências que
  exigem código são registradas no log sem bloquear a parte documental.
- O agente usa `workspace-write` com `approval_policy="never"`. Comandos
  recusados pelo sandbox falham sem escalonamento.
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

<!-- memory-record {"id":"serializar-worktree-com-promotor-residencial-pt-br","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2027-01-01","evidence":[{"file":".githooks/pre-push","sha256":"64fffd1ef1f11adc5c66874add686f6dbfa839b57f0d08c953b22dcb20bcc6b2"},{"file":"docs/GIT_BACKUP_NODERED.en.md","sha256":"7a51c231ae8f4dfb26ea55cd49f9a563ec8385c63d290fa016e824046c957ba2"},{"file":"docs/REVISAO_DOCUMENTACAO_SEMANAL.md","sha256":"b298b64ab5d5910d57d5ad3cb9c9fd30be7e598a333af07e77d9a5e52da864ac"},{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"a53eb45fa1ac4deaadbe2a659d187befaaccefe78264801364269ba7d8452a61"},{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"aefcf76f4567495a3d712b935765e12f7acf9e11c430ad0bdfc51da7898608f4"},{"file":"nodered/tools/install-weekly-docs-review-flow.mjs","sha256":"5322a5db0431db64650ebf689a911a65951fb9637499c3ef40dc7e8b67ba832e"},{"file":"nodered/tools/test-daily-host-update-flow.mjs","sha256":"28c0e7eaf86483d8eb1df0f5343be20715072d5191ae8a5beb904fadef862608"},{"file":"scripts/git-backup-request.test.mjs","sha256":"4a509d0210f2ca3ee5c42c9ee9954d80bc0efe4c096db6d056e5c707368c8a38"},{"file":"scripts/git-publication-evidence.py","sha256":"7f14b399aba3247e98d32bc21ad4d365a6f6c62f75abc1a3e8cd9aeb558cd1a6"},{"file":"scripts/install-daily-update-nodered-bridge.sh","sha256":"6ad69c1ec4dd5c0bcf75d060c46b3d8d6644c1b8f019aff1fdc4f46c3c637d8d"},{"file":"scripts/process-git-backup-request.sh","sha256":"e1798d86a3f8c425ac891bf0b84b233608cdb6a885558a3e84b57715c6502b15"},{"file":"scripts/promote-kia-uvo-candidate.mjs","sha256":"40c2807ff53c54023b598417a8f0a0839ea7a325978eea3e0c959a9fb2217687"},{"file":"scripts/promote-kia-uvo-candidate.test.mjs","sha256":"82c88861dbb2102287046041bbbd7b47f252b4c771989b374d09f4f643396aad"},{"file":"scripts/weekly-docs-review.mjs","sha256":"26da653150a7f51b4df71ea08eda947a1ce5fd49dab6ea9a06254a40a918ea45"},{"file":"scripts/weekly-docs-review.test.mjs","sha256":"7e214b6af045d9fd7387aab526f147ec36e18f5d637b0529fa0d85bedc297db2"},{"file":"scripts/run-resource-safe.sh","sha256":"6676e8ffb13e10ca38208b4d37cecd59f18f44f0dcc5d354d9ce7fc195fb96dc"},{"file":"Makefile","sha256":"d0d99cf1c5b3b87cad3ce2db3bfe01c9a9035c0aa1dffc4449d952de6e9def38"},{"file":"scripts/validate-on-pc.sh","sha256":"664e4f12f33a422722e571f9e055e758e5fc3656c96c0766e7cc282b230d3919"}]} -->
## Serializar manutenção Git com o promotor residencial

Atualizações, promotor Kia, ponte de backup Git e revisão documental compartilham .daily-maintenance.lock durante toda a transação, incluindo validação e push. Operações interativas que tornem a worktree temporariamente limpa devem respeitar esse mesmo lock: o cron pode interpretar a limpeza como autorização para iniciar uma promoção já aprovada. Restaurar alterações alheias durante a validação do runtime impede o commit da candidata. Se o runtime já foi aplicado, confira os bytes contra a candidata e retome apenas a etapa Git; não reinstale por causa de falha de publicação. Reconcilie alterações já publicadas com origin/main antes de retomar, preservando trabalho concorrente. O promotor preserva applied_pending_git durante outra atualização do host; working_tree_changed e main_behind_remote são adiamentos tipados. O tab atualizacoes_diarias recebe códigos enumerados, mostra espera em amarelo e mantém git_publication_failed como falha observável. A regressão usa Git temporário até publicação sem reinstalar; o canvas oferece reset, Git ocupado e conclusão até o terminal dry-run.

A revisão documental usa uma janela separada da manutenção residencial; horários distintos não substituem o lock. Contenção preserva os pedidos de backup e revisão, sem iniciar Git ou Codex antes da liberação. A revisão mantém o pedido no watcher existente até obter o slot. O backup chamado de dentro de um update não readquire o lock: a ponte independente o adquire antes de chamar git-backup.sh, evitando autobloqueio.

Um clone limpo de publicação tem seu próprio arquivo de lock. Coordene seu publicador canônico e a validação pre-push com a trava de manutenção do checkout residencial. O recibo remoto comprova somente a publicação. O próximo backup agendado alinha sozinho o histórico Git residencial, e os arquivos ativos continuam a exigir ativação própria e aprovada.

A revisão semanal da documentação seleciona a versão compatível mais recente no catálogo do worker, por ordem de preferência entre Luna, Terra e Sol. Uma recusa estruturada do provedor exclui a versão nas execuções seguintes enquanto ela continuar listada e elegível. A seleção local por si só não comprova aceitação remota. Não repita uma revisão recusada com outro modelo na mesma execução.

No Raspberry Pi, o pre-push sempre para antes de git status e da criação da árvore temporária, inclusive no backup automático. A validação integral requer PC isolado ou CI. O script do PC retorna 4 para verificações parciais ou falhas de UID listadas e 3 para indisponibilidade. Ele busca apenas o commit público fixado do iCloud com profundidade um no executor e confere sua identidade antes da validação.

<!-- /memory-record -->

<!-- memory-record {"id":"github-actions-e-dependabot-ci-pt-br","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-11-29","evidence":[{"file":".github/dependabot.yml","sha256":"806f25b8fdc24d6d73daed173dca2b3350d5017103308f8aa557b11ef73783db"},{"file":"docs/GITHUB_REPOSITORY_SETTINGS.md","sha256":"6fa39a5b27658c3ba02f3c13bf6c4d166fd8f35271682eaba3aec5b67b7a3a21"},{"file":"scripts/github-audit-export.test.mjs","sha256":"5d8709076fe520b045c77aae4c200fdffe7cb8fc85ff2f7e2e9b26e29bcb559d"}]} -->
## Atualizações de dependências do CI

Os workflows fixam actions externas pelo SHA completo do upstream com a versão em comentário na mesma linha. O Dependabot propõe PRs semanais para as actions e dependências diretas de validation/ em versões minor e patch. Revise os PRs com Canonical public validation. A exportação de auditoria que grava o identificador na main reage apenas a pushes nessa branch, preservando a revisão de PRs em branches de atualização. A rotina npm do Node-RED continua no tab atualizacoes_diarias.

<!-- /memory-record -->

<!-- memory-record {"id":"mantenedor-e-assistentes-pt-br","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-12-09","evidence":[{"file":".github/CODEOWNERS","sha256":"5fe9b73058786f408ec464265f649446ec908c8d6ca5b1d672012be3c47583d1"},{"file":"CONTRIBUTING.md","sha256":"158f5c0a01193cc1859bcba57375bfedd42c9ac5885a4b547316ddd3adc58856"},{"file":"docs/MEMORIA_VERSIONADA_AGENTES.md","sha256":"5e8e972a895b4cce887bcdf4deec05dffc054475b455302ef149b38cf8a3b225"}]} -->
## Quem mantém o repositório

O proprietário do my_smart_home é o mantenedor do projeto e usa o Codex e o Claude Code para auxiliá-lo na manutenção. Quando ele solicita trabalho no próprio repositório, trate as decisões de manutenção diretamente com ele.

<!-- /memory-record -->

<!-- memory-record {"id":"publicacao-por-commit-pt-br","category":"OPERATING_PROCEDURE","kind":"PROJECT_DECISION","last_verified":"2027-01-01","evidence":[{"file":".codex/instructions/codex-general.md","sha256":"69c34cc234bf3da251dc3434f664aa718dbef99d12f80875954ca0fb8a8ac805"},{"file":"scripts/git-publication-evidence.py","sha256":"7f14b399aba3247e98d32bc21ad4d365a6f6c62f75abc1a3e8cd9aeb558cd1a6"}]} -->
## Publicar um commit explícito em uma conversa

Use a fila de publicação isolada para commits autorizados na main limpa. O teste de transporte não faz push. A reserva confirma apenas a coleta. Confira o recibo, a main remota e a CI antes de informar sucesso. Resolva entregas incertas antes de solicitar novo trabalho. Preserve as decisões pessoais de implantação.

<!-- /memory-record -->

<!-- memory-record {"id":"explicit-agent-model-routing-pt-br","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2027-01-01","evidence":[{"file":".codex/instructions/codex-general.md","sha256":"69c34cc234bf3da251dc3434f664aa718dbef99d12f80875954ca0fb8a8ac805"},{"file":".codex/instructions/node-red.md","sha256":"8b77251be84d5d0448a8a5db474d72b69862ee9afd2aa5d88b6e7ef59e81c26c"},{"file":"docs/CODEX_MODELOS.en.md","sha256":"5a3fa48f90af9e897ead2791fb55a46bc988d782fcb6a3d95749b9032e89f9fd"},{"file":"scripts/codex_batch.py","sha256":"4e459043f49967e5f17e4fb107b4eb4e5baab7cde6a206fc43cfa62c13f63a70"}]} -->
## Escolher perfis proporcionais de agentes

Os lançadores locais de desenvolvimento compartilham `scripts/codex_batch.py`. Confira o recibo de criação e os metadados do turno se o padrão do projeto parecer ineficaz. Escolha simple ou verify para Luna/low, batch ou review para Terra/medium e complex para Sol/high. Use `--match` para paridade protegida e reserve `--keep-protected` para trabalho protegido já vinculado ao Astra. Reinstale o módulo revisado ao recriar um lançador privado.

A validação pode ocorrer no Codex ou no Claude Code. Registre qual cliente executou cada verificação e preserve a revisão independente obrigatória, a paridade de perfis e os canais de aprovação.

Codex e Claude Code compartilham a política canônica de roteamento em AGENTS.md e `.codex/instructions/codex-general.md`. Escolha modelo e esforço por tarefa ou revisor antes de iniciar, sem herdar a última seleção. O contrato de paridade protegida continua obrigatório e exige escolher o perfil comum antes da autoria. Um lançador sem suporte ou a falta de leitura efetiva são limitações, não provas de roteamento. Para a Eva, confira separadamente a versão revisada do executor, o recibo de criação e os metadados do turno correspondente.

Em trabalhos novos de fluxos, o caminho opcional start_flow confere um perfil documentado e exige do chamador de confiança a prova real do par antes de abrir uma thread. Confira a instalação à parte. A comparação local de grafo exige captura com o hash atual do MCP. A igualdade da cópia de trabalho é inconclusiva.

<!-- /memory-record -->
