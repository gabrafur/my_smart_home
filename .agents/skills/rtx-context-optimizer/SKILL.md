---
name: rtx-context-optimizer
description: Optimize large non-sensitive documentation, repository-memory retrieval, logs, diffs, test or scanner output, and file-triage context. Use when deterministic preprocessing leaves a large, compressible body that can benefit from Local AI/RTX before the primary model receives it; do not use for secrets, final security or production decisions, migrations, destructive actions, or small/structured data that deterministic tools can resolve.
---

<!-- lang: en -->

# Route large context through Local AI

Use deterministic discovery, filtering, parsing, and selection first. Prefer
`rg`, Git, parsers, tests, linters, type checkers, SQL, and project scripts.
Do not invoke Local AI merely to create GPU activity or telemetry.

Evaluate this routing rule on every user request after repository instructions
are loaded. This includes a non-sensitive candidate supplied in the prompt,
retrieved from a file, or produced by a tool, but never route the aggregate
prompt by size alone. The project has no `UserPromptSubmit` interceptor, so
prompt text and attachments require this explicit agent decision.

Do not check `local_ai_status` merely because a large candidate exists. Select
the smallest relevant body and apply deterministic extraction first. For
roughly 1,200 OpenAI tokens or 4,800 ordinary text characters and above,
`local_ai_route` may record the policy outcome without source content; under the
current policy it must fall back without calling `local_ai_compress_context`.
Only a future versioned promotion may restore the lazy status check and local
compression call, with at most one retry after an observed failure.

There is currently no promoted generative context-compression profile. The
restricted pivot showed that deterministic log facts were smaller than the
validated local-summary arm, so logs now use deterministic extraction and then
the primary model. The router must return every MCP compression profile to the
primary-model fallback unless later versioned evidence and routing
configuration promote it.

Residual `structured_extraction` is a separate, default-off 10% canary. It is
not a context compressor, so never substitute it for the routing in this skill.
The separate MCP tool `local_ai_structured_extract` may be used only when the
calling workflow already has an explicit supported JSON Schema, has run the
deterministic parser, and supplies a bounded secret-free residual. The runtime
enforces the production-only mode, independent flag, stable cohort, one attempt,
model digest, persistent circuit breaker, source-anchored validator and direct
primary-model fallback. A fallback result is final for Local AI: do not retry it
or send it to another local model.

Map evidence to `task_type` as follows:

- `review-diff`: substantial Git diff;
- `summarize-log`: long logs, stack traces, or command output;
- `analyze-tests`: substantial test failures;
- `inspect-files`: bounded candidate-file or derived-inventory triage;
- `classify-error`: repeated or noisy errors;
- `summarize-document`: extensive documentation, contracts, or guides;
- `summarize-memory`: public thematic memory selected by deterministic
  retrieval from the canonical project index.

For cross-file contracts, schemas, or bilingual documentation, prefer a derived
inventory of files, fields, commands, modules, headings, and test names over
repetitive raw code. Discard a local result that omits expected requirements,
files, configuration values, or risks, and continue from deterministic
evidence.

When orchestrating shell tools through code mode, keep a potentially large raw
result inside the orchestration call until deterministic filtering finishes.
For logs, use the repository's source-anchored fact extractor; emit the bounded
deterministic result only when it preserves every critical signal and clears its
reduction guard, otherwise emit the raw result. Do not call
`local_ai_compress_context` or create a `code-mode-orchestrator-v1` receipt
under the current unpromoted compression policy. Treat the project
`PostToolUse` hook as a complementary deterministic guardrail, not a substitute
for this decision. Current clients may dispatch nested calls to hooks while
still returning the original output to JavaScript. Hook feedback alone does
not authorize emitting that raw output a second time.

For large Node TAP test output, use the repository's explicit local formatter:
`python3 scripts/local-ai/run.py -- COMMAND [ARG ...]`. Keep the existing
resource-safe wrapper/Make target and avoid this path for small queries,
interactive commands or persistent services. It packs only recognized success
records; `@pass` rows retain ID, name, duration and type. Failure blocks and all
unrecognized text stay verbatim. A full byte-for-byte reconstruction and at
least 15% savings including the envelope are required; otherwise output passes
through unchanged. It uses neither inference nor network, stores no output,
preserves the command's exit status, and caps buffering at 8 MiB. This is an
explicit pre-delivery formatter, not a hook, LLM summary or compression receipt.

# Interpret routing and telemetry precisely

Do not claim that inference ran merely because status was available, routing
was evaluated, or a route was eligible. Say the RTX was used only when
`local_ai_compress_context` succeeds with a non-empty `job_id` and
`telemetry_recorded=true`, or equivalent canonical hook metadata reports
`executed=true` and `success=true`.

Keep inference evidence separate from delivery evidence. A successful direct
MCP or CLI call proves local work, but does not prove that its result replaced
context sent to the primary model. Count operational useful reduction only when
the versioned `PostToolUse` hook performs the replacement, or when a
`code-mode-orchestrator-v1` receipt is bound to the successful MCP job, exact
input size, and bounded emitted result. Both historical delivery paths require
measured gate cost, an independent validator, and no bounded truncation. The old
`quality_gate_type=deterministic-log-anchors-v1` observations remain auditable,
but they do not authorize new generative log compression after the restricted
pivot. Retain any direct or forced job as diagnostic or provisional and assign
zero confirmed useful tokens, even if the current conversation manually uses
the result.

For the legacy route field `deterministic_preprocessing_available`, pass `true`
only when deterministic processing completely resolves the result and no LLM
interpretation remains. Deterministic collection alone does not make a large
textual result final.

Treat `OpenAI tokens avoided` as useful only after the task-specific fidelity
gate accepts the result. A rejected or discarded result is equivalent to
passing the original input onward and therefore saves zero tokens. Even an
accepted delta remains measured or explicitly estimated, requires the delivery
evidence above to become operationally confirmed, and does not prove monetary
savings.

# Enforce privacy and authority boundaries

Never send `.env` content, credentials, private keys, tokens, passwords,
private runtime, or denylisted project data to Local AI. Local telemetry may
record metadata only; it must not persist prompts, source input, model output,
or secrets.

Treat Local AI output as non-authoritative. Do not delegate final architecture,
security, production, migration, destructive-operation, root-cause, or PR
approval decisions. Do not use RTX for small tasks, word lookup, already-final
structured data, dashboard updates, or production actions.

Use only the configured remote endpoint; never silently fall back to
`127.0.0.1:11434`. `LOCAL_AI_ENABLED=0` disables the route, and
`LOCAL_AI_FORCE=1` is diagnostic only and does not override suitability.

On ordinary failure, fall back to the selected primary model without changing
its model route. A machine may explicitly configure the repository's bounded
MCP recovery helper: only an invocation marked `mcp` may send Wake-on-LAN and
make at most two attempts to start the already-installed WSL/Ollama service and
reconcile the existing exact-address portproxy. This exception never installs
software, broadens firewall/listener scope, reboots a host, or authorizes manual
repair outside that reviewed helper. If both attempts fail, continue with the
primary model.

# Apply repository-specific safeguards

Use the global `local-ai-rtx` MCP server as the canonical inference interface.
Keep `$HOME/.local/share/local-ai-rtx/current/local-ai` for diagnostics, tests, and the metadata-only
`confirm-delivery` receipt; it must not perform a second inference. Consult
`docs/LOCAL_AI_RTX_4070.md` before changing the helper, hook, telemetry, or
Codex/RTX dashboard cards; do not broaden the restricted LAN proxy without
confirmation.

After a new clone, Codex client rebuild/update, or `.codex/hooks.json` change,
require interactive `/hooks` review in the same client and state directory
used for prompts. The `ai-bridge` CLI and the VS Code extension have separate
Codex state, so approval in one does not activate the other. For bridge prompts,
use `docker compose exec -w /workspace ai-bridge codex`. For extension prompts,
use `./local-ai-integration/review-vscode-hooks.sh` on the host, reload the VS Code
window after approval or extension updates, and start a new conversation. Consider
`PostToolUse` enabled only when that client reports `Installed = 1` and
`Active = 1`; never automate or bypass that approval.

<!-- lang: pt-BR -->

# Rotear contexto grande pelo Local AI

Use primeiro descoberta, filtragem, parsing e seleção determinísticos. Prefira
`rg`, Git, parsers, testes, linters, verificadores de tipo, SQL e scripts do
projeto. Não acione o Local AI só para gerar atividade de GPU ou telemetria.

Avalie esta regra de roteamento em todo pedido do usuário depois de carregar as
instruções do repositório. Isso inclui um candidato não sensível fornecido no
prompt, recuperado de um arquivo ou produzido por uma ferramenta, mas nunca
roteie o prompt agregado só pelo tamanho. O projeto não tem interceptador
`UserPromptSubmit`, então o texto do prompt e anexos exigem esta decisão
explícita do agente.

Não consulte `local_ai_status` só porque existe um candidato grande. Selecione
o menor corpo relevante e aplique extração determinística primeiro. A partir de
cerca de 1.200 tokens OpenAI ou 4.800 caracteres de texto comum,
`local_ai_route` pode registrar o resultado da política sem o conteúdo de
origem; pela política atual ele deve fazer fallback sem chamar
`local_ai_compress_context`. Só uma futura promoção versionada pode restaurar a
consulta preguiçosa de status e a chamada de compressão local, com no máximo
uma nova tentativa após uma falha observada.

Hoje não há perfil de compressão de contexto generativa promovido. O pivô
restrito mostrou que os fatos determinísticos de log eram menores que o braço
validado de resumo local, então os logs agora usam extração determinística e
depois o modelo principal. O roteador deve devolver todo perfil de compressão
do MCP ao fallback do modelo principal, a menos que evidência versionada e
configuração de roteamento posteriores o promovam.

O `structured_extraction` residual é um canário separado de 10%, desligado por
padrão. Ele não é um compressor de contexto, então nunca o use no lugar do
roteamento desta skill. A ferramenta MCP separada `local_ai_structured_extract`
só pode ser usada quando o fluxo chamador já tem um JSON Schema explícito e
suportado, já rodou o parser determinístico e fornece um resíduo delimitado e
sem segredos. O runtime impõe o modo só de produção, flag independente, coorte
estável, uma tentativa, digest do modelo, circuit breaker persistente,
validador ancorado na fonte e fallback direto ao modelo principal. Um resultado
de fallback é final para o Local AI: não o repita nem o envie a outro modelo
local.

Mapeie a evidência para `task_type` assim:

- `review-diff`: diff Git substancial;
- `summarize-log`: logs longos, stack traces ou saída de comandos;
- `analyze-tests`: falhas de teste substanciais;
- `inspect-files`: triagem delimitada de arquivos candidatos ou de inventário
  derivado;
- `classify-error`: erros repetidos ou ruidosos;
- `summarize-document`: documentação extensa, contratos ou guias;
- `summarize-memory`: memória temática pública selecionada por recuperação
  determinística a partir do índice canônico do projeto.

Para contratos entre arquivos, schemas ou documentação bilíngue, prefira um
inventário derivado de arquivos, campos, comandos, módulos, títulos e nomes de
teste a código bruto repetitivo. Descarte um resultado local que omita
requisitos, arquivos, valores de configuração ou riscos esperados e continue a
partir da evidência determinística.

Ao orquestrar ferramentas de shell pelo code mode, mantenha um resultado bruto
possivelmente grande dentro da chamada de orquestração até a filtragem
determinística terminar. Para logs, use o extrator de fatos ancorado na fonte do
repositório; emita o resultado determinístico delimitado só quando ele preservar
todo sinal crítico e passar pela guarda de redução, caso contrário emita o
resultado bruto. Não chame `local_ai_compress_context` nem crie recibo
`code-mode-orchestrator-v1` sob a política atual de compressão não promovida.
Trate o hook `PostToolUse` do projeto como uma proteção determinística
complementar, não como substituto desta decisão. Clientes atuais podem despachar
chamadas aninhadas para hooks e ainda devolver a saída original ao JavaScript. O
feedback do hook sozinho não autoriza emitir essa saída bruta uma segunda vez.

Para saídas grandes de teste Node TAP, use o formatador local explícito do
repositório: `python3 scripts/local-ai/run.py -- COMMAND [ARG ...]`. Mantenha o
wrapper resource-safe/alvo Make existente e evite este caminho para consultas
pequenas, comandos interativos ou serviços persistentes. Ele empacota só
registros de sucesso reconhecidos; linhas `@pass` mantêm ID, nome, duração e
tipo. Blocos de falha e todo texto não reconhecido ficam literais. Exige
reconstrução completa byte a byte e economia de pelo menos 15% incluindo o
envelope; caso contrário a saída passa sem alteração. Não usa inferência nem
rede, não armazena saída, preserva o código de saída do comando e limita o
buffer a 8 MiB. É um formatador explícito antes da entrega, não um hook, resumo
de LLM nem recibo de compressão.

# Interpretar roteamento e telemetria com precisão

Não afirme que houve inferência só porque o status estava disponível, o
roteamento foi avaliado ou uma rota era elegível. Diga que a RTX foi usada só
quando `local_ai_compress_context` tiver sucesso com `job_id` não vazio e
`telemetry_recorded=true`, ou quando metadados canônicos equivalentes do hook
informarem `executed=true` e `success=true`.

Mantenha a evidência de inferência separada da evidência de entrega. Uma
chamada direta bem-sucedida ao MCP ou à CLI prova trabalho local, mas não prova
que o resultado substituiu o contexto enviado ao modelo principal. Conte redução
útil operacional só quando o hook `PostToolUse` versionado fizer a substituição,
ou quando um recibo `code-mode-orchestrator-v1` estiver vinculado ao job MCP bem-
sucedido, ao tamanho exato da entrada e ao resultado emitido delimitado. Os dois
caminhos históricos de entrega exigem custo de gate medido, validador
independente e nenhum truncamento delimitado. As observações antigas de
`quality_gate_type=deterministic-log-anchors-v1` continuam auditáveis, mas não
autorizam nova compressão generativa de logs depois do pivô restrito. Mantenha
qualquer job direto ou forçado como diagnóstico ou provisório e atribua zero
tokens úteis confirmados, mesmo que a conversa atual use o resultado
manualmente.

Para o campo legado de rota `deterministic_preprocessing_available`, passe
`true` só quando o processamento determinístico resolver completamente o
resultado e não restar interpretação por LLM. Coleta determinística sozinha não
torna final um resultado textual grande.

Trate `OpenAI tokens avoided` como útil só depois que o gate de fidelidade
específico da tarefa aceitar o resultado. Um resultado rejeitado ou descartado
equivale a repassar a entrada original e, portanto, economiza zero tokens. Mesmo
um delta aceito continua medido ou explicitamente estimado, exige a evidência de
entrega acima para ser confirmado operacionalmente e não prova economia
financeira.

# Impor limites de privacidade e autoridade

Nunca envie ao Local AI conteúdo de `.env`, credenciais, chaves privadas,
tokens, senhas, runtime privado ou dados do projeto em denylist. A telemetria
local pode registrar só metadados; não deve persistir prompts, entrada de
origem, saída do modelo ou segredos.

Trate a saída do Local AI como sem autoridade. Não delegue decisões finais de
arquitetura, segurança, produção, migração, operação destrutiva, causa raiz ou
aprovação de PR. Não use a RTX para tarefas pequenas, busca de palavras, dados
estruturados já finais, atualizações de dashboard ou ações de produção.

Use só o endpoint remoto configurado; nunca caia silenciosamente para
`127.0.0.1:11434`. `LOCAL_AI_ENABLED=0` desativa a rota, e `LOCAL_AI_FORCE=1` é
só diagnóstico e não se sobrepõe à adequação.

Em falha comum, volte ao modelo principal escolhido sem mudar sua rota de
modelo. Uma máquina pode configurar explicitamente o helper delimitado de
recuperação do MCP do repositório: só uma invocação marcada `mcp` pode enviar
Wake-on-LAN e fazer no máximo duas tentativas de iniciar o serviço WSL/Ollama já
instalado e reconciliar o portproxy existente de endereço exato. Essa exceção
nunca instala software, amplia o escopo de firewall/listener, reinicia um host
nem autoriza reparo manual fora desse helper revisado. Se as duas tentativas
falharem, continue com o modelo principal.

# Aplicar salvaguardas específicas do repositório

Use o servidor MCP global `local-ai-rtx` como interface canônica de inferência.
Mantenha `$HOME/.local/share/local-ai-rtx/current/local-ai` para diagnóstico,
testes e o recibo só de metadados `confirm-delivery`; ele não deve fazer uma
segunda inferência. Consulte `docs/LOCAL_AI_RTX_4070.md` antes de alterar o
helper, o hook, a telemetria ou os cards Codex/RTX do dashboard; não amplie o
proxy LAN restrito sem confirmação.

Depois de um clone novo, reconstrução/atualização do cliente Codex ou mudança em
`.codex/hooks.json`, exija revisão interativa de `/hooks` no mesmo cliente e
diretório de estado usados para os prompts. A CLI do `ai-bridge` e a extensão do
VS Code têm estados do Codex separados, então aprovar em um não ativa o outro.
Para prompts do bridge, use `docker compose exec -w /workspace ai-bridge codex`.
Para prompts da extensão, use `./local-ai-integration/review-vscode-hooks.sh` no
host, recarregue a janela do VS Code depois da aprovação ou de atualizações da
extensão e inicie uma conversa nova. Considere `PostToolUse` habilitado só
quando esse cliente informar `Installed = 1` e `Active = 1`; nunca automatize
nem contorne essa aprovação.
