# Revisão semanal da documentação

[Português (principal)](REVISAO_DOCUMENTACAO_SEMANAL.md) · [English](WEEKLY_DOCUMENTATION_REVIEW.en.md)

A aba `revisao_documental_semanal` do Node-RED é a fonte única do agendamento
e do acionamento manual da revisão profunda do repositório. O cron roda toda
segunda-feira às **05:30 em `America/Sao_Paulo`** (08:30 UTC na configuração
canônica). O worker Compose `docs-review-scheduler` não possui timer próprio:
ele mantém o heartbeat/status, consome solicitações do Node-RED e executa o
Codex isolado com as credenciais Git fora do container de automação.

O botão **Rodar** ao lado da revisão documental, em Rotinas na aba Servidor, pressiona
`input_button.weekly_documentation_review_run`. O Node-RED valida a origem e
chama `scripts/request-weekly-docs-review.sh`, montado como somente leitura.
Esse helper cria somente o gatilho compartilhado; execução, lock, allowlist,
validação e commit continuam sob autoridade do worker; o push é do backup Git
do host (ver "Publicação pelo host").

No canvas, a origem manual/agendada, o gate de `test_mode`, a classificação da
resposta como solicitada/agrupada/inválida, o tratamento de falha e o código de
saída são decisões visuais nomeadas. JavaScript permanece apenas para
normalizar a linha textual do helper, persistir o estado sanitizado e adaptar
status do worker.


A revisão foi separada da janela residencial: backup Git às 01:00, com a cadeia
de updates do host após seu sucesso; integrações elegíveis às 03:00; revisão
documental na segunda às 05:30, depois do backup e das atualizações das 03:00 e com a árvore Git normalmente limpa (todos em `America/Sao_Paulo`). O limite normal
do agente é de três horas, deixando margem antes do próximo backup da 01:00.
Horários reduzem sobreposição, mas a exclusão mútua é garantida pelo lock
`.daily-maintenance.lock`, compartilhado com updates e promoção Bluelink.
Backup Git e revisão conservam esse lock até terminar a validação/publicação.
Se estiver ocupado, o backup publica `deferred`/`maintenance_busy` e preserva o
pedido; a revisão permanece aguardando e preserva seu gatilho, sem iniciar Codex.

## Entidade no Home Assistant

O package `homeassistant/packages/weekly_documentation_review.yaml` cria o
sensor, o binary sensor de execução e o `input_button` usado pelo Node-RED. O
dashboard **Raspberry Pi - System Health** mantém o mesmo
`sensor.revisao_semanal_da_documentacao`, seus atributos e o botão **Rodar
revisão agora**. A coleta ocorre a cada 60 segundos. O worker também atualiza
um heartbeat a cada minuto; após três
minutos sem atualização, a entidade muda para `indisponível`.

O flow cria um arquivo de gatilho em um diretório local dedicado, compartilhado
somente com o Node-RED e o worker. O watcher consome o gatilho em até dois
segundos e usa o mesmo preflight para solicitações agendadas e manuais.
Solicitações repetidas são agrupadas, sem iniciar um segundo processo.

| Estado exibido | Significado |
| --- | --- |
| `aguardando` | serviço ativo, esperando `next_run` |
| `executando` | Codex está revisando o repositório |
| `sucesso` | execução manual concluída; no serviço contínuo volta a `aguardando` preservando `last_result` |
| `falha` | processo não iniciou, falhou ou excedeu o timeout |
| `ignorado` | o preflight recusou branch, sincronização ou autenticação |
| `parado` | o worker recebeu sinal de encerramento |
| `indisponível` | o Home Assistant não conseguiu ler o status |

Uma revisão que falha volta logo a `aguardando` e deixa a falha só em
`last_result`. Por isso o tab `revisao_documental_semanal` lê também os
atributos: cada execução com `last_result: failed` gera um aviso (uma vez por
`last_started`) com o motivo padronizado, como `codex_auth_stale` ou
`agent_incomplete`, e a próxima revisão com sucesso o remove. Execuções
ignoradas não avisam nem encerram o aviso. Os injects TESTE 3C/3D simulam a
falha e a recuperação até o terminal dry-run.

Os atributos incluem próxima execução, início e fim anteriores, resultado,
motivo padronizado, commit final e contadores. O arquivo compartilhado
`.local-state/docs-review/status.json` contém somente esses metadados, é
ignorado pelo Git e é montado como somente leitura no Home Assistant. Logs e
mensagens arbitrárias de erro não são copiados para a entidade.

## O que a rotina revisa

O prompt versionado em `scripts/weekly-docs-review.prompt.md` exige:

- comparar os commits novos com código, Compose, scripts e documentação;
- manter português do Brasil como idioma principal e paridade com o inglês;
- remover instruções obsoletas, preencher lacunas de clone/build/restore e
  nunca inserir segredos ou dados físicos da residência;
- consultar fontes oficiais quando versões ou procedimentos puderem ter mudado;
- executar `make validate-docs-review`: documentação, JSON, YAML, scanner de
  segurança, privacidade e memórias públicas; se houver diff documental, o
  scheduler também faz o stage e executa `make validate-staged`;
- revisar o diff final e o conteúdo staged antes do commit canônico
  `docs: weekly public-repository review`;
- não reiniciar a stack residencial, não chamar endpoints, não enviar
  notificações e não acionar dispositivos físicos.

A rotina mantém a documentação em geral, não só `docs/`:

- README da raiz (tabela de funcionalidades, guia de fork, limites de execução
  e diagramas Mermaid inline), `CONTRIBUTING`, `SECURITY`, Código de Conduta e
  avisos de terceiros;
- índices de `docs/`, o `docs/i18n-manifest.json` e o
  [changelog](CHANGELOG.md), acrescentando as entradas `feat`/`perf` e a
  contagem de `fix` do mês;
- READMEs e guias em Markdown ao lado do código (`scripts/`, `nodered/tools/`,
  `restore/`, `local-ai-integration/`, `local-ai-research/`),
  templates de PR/issue e memórias públicas;
- separação entre comportamento atual e histórico datado de incidentes, e a
  mesma informação factual nas versões em português e em inglês;
- comparação semanal do Markdown versionado com o manifesto e os índices,
  incluindo guias históricos e documentos fora do diff semanal. Corrija
  traduções integrais ausentes ou desatualizadas, seletores de idioma, links
  relativos e âncoras traduzidas. Preserve exemplos literais e rótulos da
  interface. Alinhe as duas seções das memórias e confira as evidências antes
  de atualizar os hashes;
- identificadores pessoais em documentação, trocados por papéis lógicos ou
  placeholders.

A allowlist do scheduler (`isAllowedReviewPath` em
`scripts/weekly-docs-review.mjs`) aceita somente esses caminhos. Ficam fora:
código, configuração, flows, testes, workflows, instruções de agente
(`AGENTS.md`, `.codex/instructions/`), prompts, benchmarks congelados,
componentes vendorizados e a fonte/SVG do diagrama detalhado de arquitetura,
que exige o Mermaid CLI fixado e não roda no worker; a visão geral
`docs/assets/smart-home-overview.svg`, escrita à mão, pode ser atualizada. Quando a correção depende desses
arquivos, ou quando um identificador pessoal também existe em código, a rotina
conclui a parte documental e registra a pendência mascarada no log.

Não há commit vazio. Se uma validação falhar, nada é integrado nem publicado.
O agente trabalha deliberadamente em `detached HEAD`, preso ao baseline que o
scheduler já comparou com `origin/main`; ele não deve exigir que esse worktree
temporário esteja na branch `main`. Ao terminar, o agente grava um recibo JSON
transitório. Saída zero sem recibo ou recibo com bloqueio é falha, nunca
`no_changes`. Mesmo com recibo concluído, o scheduler executa novamente
`make validate-docs-review` antes de aceitar tanto `no_changes` quanto um diff
documental; a validação independente prevalece sobre o relato do agente.

### Publicação pelo host

O worker é limitado a uma CPU de baixa prioridade para não disputar recursos com
a casa. Nesse limite a suíte completa (`make validate-public`) estoura o tempo:
em 21/11/2026, 12 de 873 testes, nenhum de documentação, falharam por timeout.
Por isso o worker roda só o subconjunto documental `make validate-docs-review`
(docs, JSON, YAML, scanner de segurança, privacidade e memórias públicas),
integra o commit na `main` por fast-forward e pede um backup Git ao host
(`homeassistant/.git-backup-trigger/requested`, o mesmo pedido do botão do
Node-RED). O backup do host publica, e o pre-push dele roda o
`make validate-public` completo com a CPU do host; se falhar, nada chega ao
remoto e o backup registra o motivo. O status guarda `last_publication`
(`requested`, `already_queued` ou `nightly_backup` quando o pedido não pôde ser
gravado e a publicação fica para o backup noturno).

## Barreiras de segurança

O worker recebe o workspace gravável e credenciais capazes de enviar ao
remoto Git, portanto deve ser tratado como serviço administrativo. Ele não
recebe o socket Docker e não deve ser publicado nem exposto.

As barreiras adicionais são:

- nenhuma porta publicada;
- autenticação Codex e chave SSH montadas como somente leitura na origem e
  copiadas para um diretório temporário privado;
- bootstrap curto como `root`, seguido de execução com o UID/GID não-root que
  possui o checkout e sem grupos suplementares; se esse UID ainda não existir
  na imagem, uma identidade local sem shell é criada apenas no container;
- branch obrigatória, commit sincronizado e autenticação remota verificadas antes
  de iniciar;
- lock compartilhado `.git-backup.lock`, evitando concorrência com os scripts
  de atualização/backup;
- fast-forward obrigatório, sem rebase destrutivo, force push ou reescrita de
  histórico;
- bloqueio de push do agente restrito à URL do remoto real, sem contaminar os
  repositórios sintéticos criados pela validação;
- recibo de conclusão obrigatório e removido antes do cálculo do diff, para
  impedir falso sucesso quando o agente encerra antes de revisar o baseline;
- repetição independente de `make validate-docs-review` pelo scheduler antes de
  aceitar inclusive uma revisão sem alterações, e `make validate-public`
  completo no pre-push do host antes de publicar;
- tempo máximo padrão de três horas; o grupo inteiro de processos é encerrado
  quando o limite é excedido.

A chave SSH precisa ter permissão de push, mas deve ser exclusiva deste
repositório e ter o menor escopo disponível. O sufixo `:ro` no Compose protege
o arquivo original contra escrita pelo container; ele não transforma uma
credencial Git de escrita em credencial de leitura.

## Pré-requisitos e configuração

Antes de ativar:

1. autentique o Codex no `ai-bridge`, de modo que o volume
   `codex-bridge-auth` contenha `auth.json`. O agendador copia o `auth.json`
   atual do volume antes de cada execução, porque o `ai-bridge` renova o login
   e uma cópia antiga falha com `refresh_token_reused`; essa falha aparece como
   `codex_auth_stale`. O agendador nunca renova esse login (renovar trocaria o
   refresh token e derrubaria o do `ai-bridge`);
   o agente roda no sandbox `workspace-write` do Codex (bubblewrap), que só
   escreve no worktree e em `/tmp`, com `approval_policy="never"`: um comando
   recusado pelo sandbox falha em vez de ser escalado. Dentro de `.codex/`, só
   `.codex/memories` fica gravável, para revalidar a evidência da memória
   pública quando um guia muda. O contêiner usa o perfil seccomp
   `ia-bridge/seccomp/docs-review-scheduler.json` (o perfil padrão do Docker
   recusa o user namespace e o kernel do Pi não tem Landlock), roda o
   agendador sem nenhuma capability e esconde `.local-secrets`, `.ssh`, `.env`,
   `homeassistant/secrets.yaml`, `homeassistant/.storage` e
   `nodered/flows_cred.json`. Como o sandbox não tem rede, o agendador copia
   `validation/node_modules` do checkout para o worktree (lockfiles iguais);
2. crie uma chave SSH exclusiva com acesso de push ao repositório remoto;
3. registre a chave pública no provedor Git e mantenha a privada fora do Git;
4. tenha um arquivo `known_hosts` para o host Git;
5. rode o preparador, que preserva valores existentes e preenche UID/GID do
   checkout e caminhos SSH padrão quando encontrados:

```bash
node scripts/setup-node-red-security.mjs
```

Variáveis privadas em `.env`:

| Variável | Padrão | Uso |
| --- | --- | --- |
| `WEEKLY_DOCS_REVIEW_BRANCH` | `main` | branch permitida |
| `WEEKLY_DOCS_REVIEW_REMOTE` | `origin` | remoto usado no preflight e push |
| `WEEKLY_DOCS_REVIEW_TIMEOUT_MS` | `10800000` | limite de execução, em milissegundos |
| `REPO_UID` / `REPO_GID` | proprietário do checkout | identidade não-root de execução |
| `WEEKLY_DOCS_REVIEW_SSH_KEY` | sem padrão útil | caminho absoluto da chave privada |
| `WEEKLY_DOCS_REVIEW_KNOWN_HOSTS` | sem padrão útil | caminho absoluto de `known_hosts` |

Os valores de `.env` e o conteúdo das credenciais nunca devem ser impressos
em logs ou incluídos em chamados de suporte.

## Ativação e validação

```bash
node scripts/weekly-docs-review.mjs --self-test
node --test scripts/weekly-docs-review.test.mjs
npm --prefix nodered run flows:update-weekly-docs-review
npm --prefix nodered run flows:test-weekly-docs-review
npm --prefix nodered run flows:render-strict -- revisao_documental_semanal
docker compose --profile automation build docs-review-scheduler
docker compose --profile automation up -d docs-review-scheduler
docker compose --profile automation logs --tail=50 docs-review-scheduler
```

O log deve mostrar `schedule managed by Node-RED` e a próxima solicitação
esperada em ISO. Confirme também que a aba contém o cron `30 05 * * 1`. Teste o
checkout, a branch e a autenticação Git sem executar uma revisão:

```bash
docker compose --profile automation run --rm docs-review-scheduler \
  node scripts/weekly-docs-review.mjs --check
```

O segundo comando usa somente repositórios Git e remotos bare temporários para
provar allowlist, diff misto, branch incorreta, avanço remoto, falhas de
validação/scanners e ausência de commit vazio; ele nunca envia a um remoto
real. Para solicitar uma execução manual
completa, sabendo que ela pode editar, commitar e enviar mudanças:

```bash
docker compose --profile automation run --rm docs-review-scheduler \
  node scripts/weekly-docs-review.mjs --run-now
```

No canvas, o teste manual seguro segue a ordem: **TESTE 1: reset** e então um
dos cenários **2A agendada**, **2B manual** ou **2C falha da ponte**. Todos
terminam em **TESTE FINAL: worker bloqueado**, com `simulated: true` e
`dispatched: false`; nenhum trigger, Codex, Git, commit ou push é executado.

Para parar ou remover apenas o worker:

```bash
docker compose --profile automation stop docs-review-scheduler
docker compose --profile automation rm -f docs-review-scheduler
```

## Falhas e recuperação

Consulte primeiro:

```bash
docker compose --profile automation ps docs-review-scheduler
docker compose --profile automation logs --tail=200 docs-review-scheduler
git status --short
```

Se o log registrar `make: command not found`, a imagem do worker está antiga.
O `make validate-public` completo continua obrigatório antes de publicar (no
pre-push do host); no worker, use só o alvo `make validate-docs-review`, sem
listas parciais avulsas. Recompile somente `docs-review-scheduler`; a imagem versionada
instala GNU Make junto de Git, SSH, Python, Node e Docker Compose.

Edições locais não impedem a revisão. O worker lê o prompt versionado e
revisa o commit sincronizado em um worktree destacado. Arquivos novos entram
no índice isolado antes da verificação de links rastreados pelo worker. Falha
de autenticação ou branch dessincronizada ainda impede a execução.

Se na entrega houver alterações no índice, fora dele ou arquivos não
rastreados no checkout principal, o worker guarda o commit validado em
`refs/weekly-docs-review/pending` e registra `deferred` / `delivery_pending`
com `last_publication` igual a `pending`. Preserva o índice e os arquivos
locais e não solicita backup. A cada minuto, inclusive após reinício, verifica
se pode retomar a entrega. Sob o lock de manutenção, confere novamente a
branch, o remoto e o commit salvo. Com a mesma base, integra por fast-forward
sem chamar o Codex novamente. Uma base sincronizada nova exige nova revisão.
Só após a integração solicita o backup do host.

O checkout usado pelo serviço deve permanecer em `main`. Em outra branch, a
rotina continua saudável e aguardando, mas o run será registrado como
`skipped`/`unexpected_branch` para não misturar trabalho interativo.

Quando `last_reason` indicar `remote_authentication_failed`, diferencie falha
de DNS de rejeição da chave antes de trocar credenciais. Um contêiner criado
enquanto o host estava sem resolvers externos pode manter um
`/etc/resolv.conf` obsoleto mesmo depois da recuperação do host. Confirme a
resolução do host Git dentro de `docs-review-scheduler` e, se somente esse
contêiner estiver afetado, recrie apenas o worker:

```bash
docker compose --profile automation up -d --no-deps --force-recreate \
  docs-review-scheduler
```

Depois confirme a resolução DNS, uma leitura autenticada do remoto sem push,
o heartbeat e o novo `next_run`. Não reinicie a stack residencial para reparar
o worker.

O agendamento é local e depende de o host Docker e do Node-RED estarem ativos.
O cron versionado no flow mantém o horário auditável; o serviço Compose mantém
somente o ambiente isolado de execução e o prompt versionado.
