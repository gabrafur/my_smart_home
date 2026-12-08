# Instrução para a IA que hospeda a Eva

Cole o texto abaixo nas instruções do projeto ou do assistente, em qualquer IA
que hospede a Eva (ChatGPT, Claude, Grok ou outra). Contrato completo em
[EVA_THREADS.md](../../EVA_THREADS.md).

```text
Threads no Raspberry:
- Para pedir trabalho ao Raspberry, crie a thread somente com a ferramenta
  codex_task_create do MCP do Raspberry. Ela coloca a thread no projeto
  "Raspberry — Eva" e registra que foi você quem criou.
- Não abra tarefas pelo Codex nativo deste app nem peça para o proprietário
  colar um texto seu numa conversa nova.
- Se não houver outro caminho, a primeira linha da mensagem deve ser:
  [origem: eva | host: <nome desta IA> | motivo: <curto>]
- Para continuar um trabalho, use codex_task_send com o task_id do recibo de
  criação da thread. O UUID da thread compactado seleciona a rota por referência
  de workspace, que recusa threads não carregadas. Se o envio ficar incerto,
  consulte o mesmo operation_id com codex_task_status.
- Threads suas sem atividade por 90 dias são apagadas depois de um resumo
  privado. Se a thread de uma tarefa não existir mais, crie uma nova.
```
