# Threads da Eva e do proprietário

[Português (principal)](EVA_THREADS.md) · [English](EVA_THREADS.en.md)

A Eva é a assistente do proprietário que opera o Raspberry pelo MCP. Ela é
usada no ChatGPT Dots e no Claude Duet. O provedor preferencial e a
contingência seguem as [regras da Eva](../.codex/instructions/eva-threads.md). Este documento define onde ficam as threads que ela cria, como elas
mantêm acesso à memória do projeto e quanto tempo cada thread é guardada.

Antes de iniciar trabalho proativo, consulte os metadados da origem comum.
Exija uma tarefa já vinculada ou uma reserva exclusiva para o incidente e
sua revisão, compartilhada pelos Dots e pelo Duet. Só quem obteve a reserva
pode criar a tarefa, uma única vez. Com reserva alheia, conflito, resultado
incerto ou ausência dessa garantia, pare e concilie pelo recibo original.
Antes de chamar qualquer ferramenta de status ou resultado, inclusive após
timeout, comprove o vínculo do pedido com o chat ou incidente de origem.
A consulta pode trazer o resumo. Sem essa prova, não faça a chamada.

## Onde ficam as threads da rota Codex

A conta isolada usa duas cópias separadas. Raspberry - Eva usa
`~/projetos/eva` e Raspberry - Codex usa `~/projetos/docker`. Cada cópia
tem suas instruções de projeto. A pasta de produção e o projeto compartilhado
anterior ficam fora do escopo das tarefas.

Confira o ID registrado do projeto, a raiz única, a pasta de trabalho e a
prova de origem antes de agir. Nome duplicado, instalações misturadas ou
divergência exigem revisão. Não associe registros antigos pela contagem.
O vínculo local sozinho não concede comunicação.

Na rota Codex, procure os metadados da tarefa primeiro. Antes de continuar
ou ler conteúdo, confirme o vínculo com o recibo do chat ou com o incidente
operacional autorizado e sua revisão. Continue por codex_task_send apenas
com admissão e prontidão confirmadas. Crie uma única vez por codex_task_create
somente após confirmar ausência. Pare em caso de revogação ou metadados
incompletos. Em `notLoaded`, exija que o MCP confirme a retomada registrada
com nova admissão. Use o ID da tarefa, sem substituí-lo pelo ID da thread. Reconcilie entregas incertas antes de repetir.
Consulte as [instruções da IA hospedeira](raspberry-mcp/prompts/eva-threads.md).

## Configuração compartilhada anterior (desativada, não aplicar)

O Codex tem dois projetos com a mesma raiz, `/mnt/data/docker`:

| Projeto | Conteúdo |
| --- | --- |
| Raspberry — Eva | Threads criadas pela Eva |
| Raspberry — Geral | Threads do proprietário |

Como a raiz é a mesma, a pasta não diz de quem é a thread. Quem decide é o
projeto gravado na criação. A separação é feita pela **origem registrada**:

1. **Classificação do proprietário** (arquivo privado): vale sobre tudo.
2. **Registro do broker**: a thread foi criada por `codex_task_create`, que já
   vincula o projeto Eva e só aceita esse projeto.
3. **Marca de origem**: a primeira linha da primeira mensagem é
   `[origem: eva | host: <ia> | motivo: <curto>]`.

Sem nenhuma dessas provas, a thread é do proprietário. Na prática, as threads
da Eva são as `raspberry-task-…` criadas pelo broker; todas as outras são do
proprietário (regra do proprietário, 17/12/2026). Indícios mais fracos (cliente
remoto do ChatGPT, clientes `raspberry_*`, "Eva" no título) não contam.

### Como o Codex Desktop agrupa threads remotas

O Desktop mantém a lista local de projetos remotos (`remote-projects`) e as
atribuições explícitas (`thread-project-assignments`). Uma thread sem atribuição
aparece no projeto cujo `remotePath` corresponde à pasta registrada pelo
app-server.

Com os dois projetos apontando para `/mnt/data/docker`, uma thread nova sem
atribuição aparecia em ambos. Para separar a listagem no Desktop, mantenha
**Raspberry — Eva** em `/mnt/data/docker` e configure **Raspberry — Geral**
com `/mnt/data/docker/.`. O Desktop distingue os dois caminhos na listagem.
O app-server registra a pasta canônica `/mnt/data/docker` para ambos, e
uma thread iniciada de dentro do Geral no Desktop recebe atribuição explícita.

Após reabrir o Desktop, confira se as atribuições antigas persistem, se uma
thread criada pela Eva aparece em **Raspberry — Eva** após o primeiro turno e
se uma criada pelo Desktop dentro de **Raspberry — Geral** aparece no Geral.
Preserve o backup local do estado do app antes de ajustar os projetos.

Uma thread aberta pelo celular sem atribuição explícita aparece em
**Raspberry — Eva** por correspondência de pasta. Mova-a para
**Raspberry — Geral** no Desktop para gravar a atribuição.

A pasta decide só para threads sem atribuição. Para a listagem não depender
dela, cada thread ativa do Raspberry deve ter atribuição explícita no Desktop,
igual ao projeto registrado no servidor: as da Eva em **Raspberry — Eva**, as
do proprietário e as ainda em revisão em **Raspberry — Geral**. Em 17/12/2026
as 27 threads ativas sem atribuição receberam a atribuição correspondente, com
o app fechado e backup prévio do estado local.

### Regra histórica da rota Codex desativada

- Criar threads somente por `codex_task_create` do MCP do Raspberry. Não abrir
  tarefas pelo Codex nativo do app que a hospeda.
- Se um outro caminho for inevitável, abrir a primeira mensagem com a marca de
  origem acima.
- O texto pronto para colar nas instruções da IA hospedeira está em
  [prompts/eva-threads.md](raspberry-mcp/prompts/eva-threads.md).

### Memória: por que não há subpasta

Toda thread, da Eva ou do proprietário, roda em `/mnt/data/docker`. Assim ela
herda `AGENTS.md`, `CLAUDE.md`, a memória versionada em `.codex/memories/` e o
backlog privado, exatamente como as threads do proprietário. Uma subpasta
própria para a Eva foi avaliada e descartada: a memória automática do Claude
Code é guardada por diretório de trabalho, então a Eva perderia essa memória, e
a política aprovada do broker fixa o diretório `/mnt/data/docker`.

## Organizador

Nos projetos isolados, a classificação usa o registro do proprietário,
a marca de origem ou o nome gerado pelo broker com a origem esperada.
O organizador ignora IDs do registro anterior. Vínculos conflitantes vão
para revisão sem mover, arquivar ou apagar a thread. Antes de arquivar ou
apagar, ele confere novamente o ID, o projeto, a pasta, a persistência e
o estado da thread no servidor. O procedimento de mudança de projeto
abaixo só se aplica à instalação compartilhada.

`scripts/eva-threads.py` lê o estado do Codex e o registro do broker em modo
somente leitura e age pelo app-server do Codex:

| Comando | Efeito |
| --- | --- |
| `report` | Classificação, threads fora do lugar e plano de retenção |
| `review` | Threads que precisam da classificação do proprietário |
| `classify <id> eva\|user` | Grava a classificação do proprietário |
| `reconcile --apply` | Move para o projeto Eva só threads com prova de origem e tira dele as threads classificadas pelo proprietário como dele |
| `retention --apply` | Arquiva e apaga conforme a política (sem `--apply`, só simula) |
| `approve-deletions` | Aprova apagar as threads do proprietário hoje propostas |
| `maintain` | Reconciliação, retenção, relatório e avisos. A aprovação do proprietário continua separada |

O Codex não expõe método público para trocar o projeto de uma thread. O
`reconcile --apply` grava o projeto no banco de estado do Codex com
comparação do valor anterior, depois de salvar um backup do valor antigo. Os
arquivos de conversa não saem do lugar.

Arquivar e apagar passam pelo app-server (`thread/archive`, `thread/delete`),
que remove o arquivo da conversa e o histórico junto. Uma thread ativa no
momento é pulada. No máximo 40 ações por execução; o resto fica para o dia
seguinte. Depois de apagar, `PRAGMA incremental_vacuum` devolve o espaço dos
bancos do Codex, que usam auto-vacuum incremental (sem `VACUUM` completo nem
bloqueio longo do app-server).

O estado privado fica em `.local-secrets/eva-threads/` (modo 700):
classificação do proprietário, aprovações de exclusão, backups das mudanças,
último relatório e plano, lixeira e um registro de cada thread da Eva, mantido
mesmo depois que a thread some.

Instalação do cron: `scripts/install-eva-threads-cron.sh`.

## Política de retenção

Os prazos estão em `scripts/eva-threads.policy.json` (`retention_mode: apply`).

| Tipo | Arquivar | Apagar |
| --- | --- | --- |
| Eva | Nunca | 90 dias sem atividade, depois de destilar |
| Subagentes | Não | 30 dias sem atividade, com o pai também inativo há 30 dias |
| Proprietário | 30 dias sem atividade | Só com aprovação; aos 180 dias vira proposta |

- **Eva nunca é arquivada.** Teste em 29/11/2026: o app-server recusa retomar
  uma thread arquivada ("unarchive it first"), e o broker selado continua as
  tarefas da Eva retomando a thread. Arquivar não libera disco (só move o
  arquivo); quem libera é apagar. A política recusa um prazo de arquivamento
  para a Eva.
- **Destilar** antes de apagar: o registro privado guarda título, projeto,
  datas, o início do pedido e a última resposta do agente. Fatos duráveis vão
  para a memória versionada quando a tarefa termina (`scripts/memory-candidate.mjs`),
  como em qualquer thread. Uma conversa apagada não leva junto o que a Eva aprendeu.
- **Lixeira**: o arquivo da conversa fica 14 dias em
  `.local-secrets/eva-threads/trash/` antes de ser descartado.
- **Proteções**: threads fixadas, citadas no backlog privado, ainda sem
  classificação ou ativas no momento nunca são tocadas.
- **Pressão de disco**: com menos de 15% livre, os prazos de arquivar
  (proprietário) e de apagar subagentes caem pela metade.
- **Propostas ao proprietário**: quando houver threads suas propostas para
  apagar, a Eva recebe um aviso privado para perguntar a você. Se aprovar,
  `approve-deletions`; o aviso some quando não houver mais propostas.

## Aviso à Eva

O `maintain` publica a regra de threads na fila privada de avisos do MCP
(`eva_private_thread_rules`), que chega às interfaces autorizadas a ler essa fila, e a
retira depois de 7 dias. Uma mudança na regra substitui o aviso anterior uma vez e inicia novo prazo de sete dias. Para a regra valer também nas instruções fixas da IA hospedeira,
use o texto de [prompts/eva-threads.md](raspberry-mcp/prompts/eva-threads.md).

## Claude Code

O broker do Codex não cria sessões do Claude Code. Um conector do Duet só
de diagnóstico também não consegue iniciá-las. O Duet requer as quatro
ferramentas de tarefa, novo consentimento e cliente pessoal autorizado no
WSL. Se faltar alguma ferramenta ou o cliente, encerre a rota e avalie a
reserva de conversa conforme as regras da Eva. Sem consentimento, pare.
Antes de continuar, consultar ou devolver conteúdo, confira o vínculo
com o recibo do chat ou o incidente autorizado e sua revisão. Sem chat,
use o histórico privado do incidente e a fila de avisos privados. O relatório do Raspberry só inventaria sessões locais do Claude.

O Claude Code apaga transcrições antigas sozinho
(`cleanupPeriodDays`, padrão de 30 dias). Para seguir a regra de nunca apagar
automaticamente as conversas do proprietário, as configurações do usuário no
host definem `cleanupPeriodDays: 3650`.
