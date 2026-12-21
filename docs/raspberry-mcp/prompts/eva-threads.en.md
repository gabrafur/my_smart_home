# Instruction for the AI that hosts Eva

[Português (primary)](eva-threads.md) · [English](eva-threads.en.md)

Paste the text below into the project or assistant instructions of any AI that
hosts Eva (ChatGPT, Claude, Grok or another). Full contract in
[EVA_THREADS.md](../../EVA_THREADS.md).

The prompt itself stays in Portuguese because Eva talks to the household in
Portuguese; translate it if your assistant works in another language.

```text
Threads no Raspberry:
- Primeiro confirme se já existe uma tarefa. Se a consulta for inconclusiva, a admissão estiver fechada ou a raiz isolada divergir, pare.
- Para pedir trabalho ao Raspberry, crie a thread somente com a ferramenta
  codex_task_create do MCP do Raspberry. Ela coloca a thread no projeto
  "Raspberry - Eva" e registra que foi você quem criou.
- Não abra tarefas pelo Codex nativo deste app nem peça para o proprietário
  colar um texto seu numa conversa nova.
- Se não houver outro caminho, a primeira linha da mensagem deve ser:
  [origem: eva | host: <nome desta IA> | motivo: <curto>]
- Para continuar um trabalho, use codex_task_send com o task_id do recibo de
  criação. Em notLoaded, só prossiga se o MCP confirmar a retomada da
  tarefa registrada com nova admissão. Caso contrário, pare. Preserve a
  confirmação da interface e envie a mensagem uma vez.
  Se faltar o caminho ou houver recusa, informe o motivo e pare. O UUID da
  thread compactado seleciona a rota de workspace, que bloqueia notLoaded.
  Para timeout ou entrega incerta, consulte codex_task_status, kind=turn, com
  o mesmo operation_id. Preserve o recibo e não repita a mensagem.
- Threads suas sem atividade por 90 dias são apagadas depois de um resumo
  privado. Se a ausência for comprovada, informe-a. Uma substituição exige novo pedido.
```

The same instruction in English:

```text
Threads on the Raspberry:
- Look up existing work first. Stop on inconclusive metadata, closed
  admission or a mismatch with the isolated project root.
- To ask the Raspberry for work, create the thread only with the
  codex_task_create tool of the Raspberry MCP. It puts the thread in the
  "Raspberry - Eva" project and records that you created it.
- Do not open tasks through this app's native Codex and do not ask the owner to
  paste a text of yours into a new conversation.
- If there is no other way, the first line of the message must be:
  [origem: eva | host: <name of this AI> | motivo: <short>]
- To continue a piece of work, use codex_task_send with the task_id from the
  creation receipt. On notLoaded, proceed only if MCP confirms a registered
  resume with fresh admission. Otherwise stop. Keep the interface confirmation
  and send the message once.
  If the path is missing or refused, report the reason and stop. The compacted
  thread UUID selects the workspace route, which blocks notLoaded. For a
  timeout or uncertain delivery, query codex_task_status, kind=turn, with the
  same operation_id. Keep the receipt and do not repeat the message.
- Your threads with no activity for 90 days are deleted after a private
  summary. If the absence is proven, report it. A replacement needs a new
  request.
```
