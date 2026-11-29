# Threads da Eva e do proprietário

A Eva é a assistente do proprietário que opera o Raspberry pelo MCP. Ela é
hospedada hoje no ChatGPT, mas a IA hospedeira pode mudar (Claude, Grok ou
outra). Este documento define onde ficam as threads que ela cria, como elas
mantêm acesso à memória do projeto e quanto tempo cada thread é guardada.

## Onde cada thread fica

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

Sem nenhuma dessas provas, a thread é do proprietário. Indícios mais fracos
(cliente remoto do ChatGPT, clientes `raspberry_*`, "Eva" no título) só põem a
thread numa lista de revisão; nada é movido por suposição.

## Regra para a Eva, em qualquer IA hospedeira

- Criar threads somente por `codex_task_create` do MCP do Raspberry. Não abrir
  tarefas pelo Codex nativo do app que a hospeda.
- Se um outro caminho for inevitável, abrir a primeira mensagem com a marca de
  origem acima.
- O texto pronto para colar nas instruções da IA hospedeira está em
  [prompts/eva-threads.md](raspberry-mcp/prompts/eva-threads.md).

## Memória: por que não há subpasta

Toda thread, da Eva ou do proprietário, roda em `/mnt/data/docker`. Assim ela
herda `AGENTS.md`, `CLAUDE.md`, a memória versionada em `.codex/memories/` e o
backlog privado, exatamente como as threads do proprietário. Uma subpasta
própria para a Eva foi avaliada e descartada: a memória automática do Claude
Code é guardada por diretório de trabalho, então a Eva perderia essa memória, e
a política aprovada do broker fixa o diretório `/mnt/data/docker`.

## Organizador

`scripts/eva-threads.py` lê o estado do Codex e o registro do broker em modo
somente leitura:

| Comando | Efeito |
| --- | --- |
| `report` | Classificação, threads fora do lugar e plano de retenção |
| `review` | Threads que precisam da classificação do proprietário |
| `classify <id> eva\|user` | Grava a classificação do proprietário |
| `reconcile --apply` | Move para o projeto Eva só threads com prova de origem |

O Codex não expõe método público para trocar o projeto de uma thread. O
`reconcile --apply` grava o projeto no banco de estado do Codex com
comparação do valor anterior, depois de salvar um backup do valor antigo. Os
arquivos de conversa não saem do lugar.

O estado privado fica em `.local-secrets/eva-threads/` (modo 700):
classificação do proprietário, backups das mudanças, último relatório, plano de
retenção e um registro de cada thread da Eva (título, datas, projeto), que é
mantido mesmo depois que a thread some.

Agendamento: cron do host, diariamente, roda `reconcile --apply` e depois
`report` (`scripts/install-eva-threads-cron.sh`).

## Política de retenção

Os prazos estão em `scripts/eva-threads.policy.json`.

| Tipo | Arquivar | Descartar |
| --- | --- | --- |
| Eva | 14 dias sem atividade | 90 dias depois de arquivada, só depois de destilar |
| Subagentes | 14 dias sem atividade | 30 dias depois de arquivada |
| Proprietário | 30 dias sem atividade | Nunca automático; aos 180 dias arquivada vira proposta |

- Nunca entram no plano: threads fixadas e threads citadas no backlog privado.
- Pressão de disco: com menos de 15% livre, os prazos de arquivamento caem pela
  metade. O descarte continua exigindo destilação.
- Destilar é guardar o essencial antes de apagar: o registro privado já guarda
  título, datas e projeto, e fatos duráveis vão para a memória versionada com
  `scripts/memory-candidate.mjs`. Uma conversa apagada não leva junto o que a
  Eva aprendeu.

### Modo atual: só relatório

A política está em `retention_mode: report`, e o organizador recusa qualquer
outro valor. Ele calcula o plano, mas não arquiva nem apaga nada. Antes de
ativar a execução, falta:

1. acompanhar o relatório por duas semanas;
2. confirmar que o broker consegue retomar uma tarefa da Eva arquivada (ou
   desarquivá-la antes), porque `codex_task_send` continua threads existentes;
3. arquivar e apagar pelo app-server do Codex (`thread/archive`,
   `thread/delete`), nunca apagando arquivos à mão, e rodar `VACUUM` depois.

## Claude Code

A Eva não cria sessões do Claude Code hoje: mesmo hospedada no Claude, ela usa
o mesmo MCP e o mesmo broker do Codex. O relatório inclui só um inventário das
sessões do Claude. Atenção: o Claude Code apaga transcrições antigas sozinho
(`cleanupPeriodDays`, padrão de 30 dias); para seguir a regra de nunca apagar
automaticamente as threads do proprietário, esse valor precisa ser definido
nas configurações do usuário.
