# Local AI and context compression / Local AI e compressão de contexto

<!-- lang: en -->

## Local AI / RTX context compression

Use deterministic tools first; never run Local AI pre-analysis/status at startup.
For a remaining non-sensitive, compressible candidate of roughly 1,200 tokens
or more, use `.agents/skills/rtx-context-optimizer/SKILL.md` and global MCP
`local-ai-rtx`, without routing confirmation.

Reassess every request using the smallest candidate. No generative compression
profile is promoted; MCP compression fails closed until versioned evidence and
routing promote one. For logs, use the versioned deterministic fact extractor;
fall back to raw context if fidelity or reduction fails. `PostToolUse` can
replace large Bash logs, not prompts. Nested Code Mode coverage is client-specific;
hook feedback does not prove JavaScript received reduced output. Never re-emit
raw output after an accepted reduction.

For large Node TAP suites, use `python3 scripts/local-ai/run.py -- COMMAND [ARG ...]`
with the existing resource-safe wrapper. The skill documents its lossless format.

The residual `structured_extraction` canary is not context compression. It is
off by repository defaults (`false`/`0`); only private runtime may activate its
stable 10%. It requires both flags, a supported-schema parser residual, expected
model digest, metadata telemetry, source anchors and breaker `CLOSED`; otherwise
use GPT directly without a local retry.

Never send secrets or private runtime to Local AI and never delegate final
architecture, security, production, migration, destructive-operation, RCA, or
PR approval decisions. Use only the configured endpoint; never silently use
`127.0.0.1:11434`. On failure, revalidate and retry at most once, then continue
with the selected primary model without repairing, restarting, installing, or
reconfiguring Local AI infrastructure.

Do not expose a large raw tool result before routing finishes. Claim actual RTX
use only after successful compression returns the required execution and
telemetry metadata. Local telemetry is metadata-only and must never persist
prompts, source input, model output, or secrets.

MCP/CLI success proves inference only. Historical operational claims require
`PostToolUse` replacement or a `code-mode-orchestrator-v1` receipt matching
`job_id` and input size. No new receipts while generative profiles are unpromoted.

Useful reduction requires the task-specific fidelity gate. Rejected/discarded
Local AI output falls back to original context and counts zero tokens avoided,
regardless of its size.

## Project Local AI

The canonical procedure lives in
`.agents/skills/rtx-context-optimizer/SKILL.md`; do not keep a copy in
`~/.agents/skills/`. The global MCP `local-ai-rtx` is the inference interface and
the pinned runtime remains only for diagnostics and tests.

Review the hook interactively after a clone, an install, a rebuild of the Codex
client or a change to `.codex/hooks.json`. Trust is client-specific: approving
through the `ai-bridge` CLI does not activate the hook in the VS Code extension,
nor the reverse. Run `/hooks` in the client that receives the prompts and require
`PostToolUse` with `Installed = 1` and `Active = 1`. In the bridge, use
`docker compose exec -w /workspace ai-bridge codex`. In the extension, run
`./local-ai-integration/review-vscode-hooks.sh` on the host; after approving or
updating, run `Developer: Reload Window` and open a new conversation. Never
automate or bypass this approval.

Read `docs/LOCAL_AI_RTX_4070.md` before changing the helper, hook, telemetry or
Codex/RTX cards. The LAN publication has a restricted proxy port and its scope
must not be widened without confirmation.

<!-- lang: pt-BR -->

## Compressão de contexto com Local AI / RTX

Use ferramentas determinísticas primeiro; nunca rode pré-análise/status do Local AI na
inicialização. Para um candidato restante não sensível e compressível de cerca de 1.200
tokens ou mais, use `.agents/skills/rtx-context-optimizer/SKILL.md` e o MCP global
`local-ai-rtx`, sem confirmação de roteamento.

Reavalie cada pedido usando o menor candidato. Nenhum perfil de compressão generativa
está promovido; a compressão via MCP falha fechada até que evidência versionada e o
roteamento promovam um. Para logs, use o extrator determinístico de fatos versionado;
volte ao contexto bruto se a fidelidade ou a redução falhar. `PostToolUse` pode
substituir logs grandes do Bash, não prompts. A cobertura do Code Mode aninhado depende
do cliente; o feedback do hook não prova que o JavaScript recebeu a saída reduzida.
Nunca reemita a saída bruta depois de uma redução aceita.

Para suítes Node TAP grandes, use `python3 scripts/local-ai/run.py -- COMMAND [ARG ...]`
com o wrapper resource-safe existente. A skill documenta seu formato sem perdas.

O canário residual `structured_extraction` não é compressão de contexto. Fica desligado
pelos padrões do repositório (`false`/`0`); só o runtime privado pode ativar seus 10%
estáveis. Exige as duas flags, um resíduo de parser de schema suportado, o digest de
modelo esperado, telemetria de metadados, âncoras de fonte e breaker `CLOSED`; caso
contrário, use o GPT diretamente, sem nova tentativa local.

Nunca envie segredos ou runtime privado ao Local AI e nunca delegue decisões finais de
arquitetura, segurança, produção, migração, operação destrutiva, RCA ou aprovação de PR.
Use só o endpoint configurado; nunca use `127.0.0.1:11434` silenciosamente. Em falha,
revalide e tente no máximo mais uma vez; depois siga com o modelo principal escolhido,
sem reparar, reiniciar, instalar ou reconfigurar a infraestrutura do Local AI.

Não exponha um resultado bruto grande de ferramenta antes de o roteamento terminar.
Afirme uso real da RTX só depois que uma compressão bem-sucedida devolver os metadados
de execução e telemetria exigidos. A telemetria local é só de metadados e nunca deve
persistir prompts, entrada de origem, saída do modelo ou segredos.

Sucesso do MCP/CLI prova apenas inferência. Alegações operacionais históricas exigem
substituição por `PostToolUse` ou um recibo `code-mode-orchestrator-v1` que confira
`job_id` e tamanho da entrada. Nenhum recibo novo enquanto perfis generativos não forem
promovidos.

Redução útil exige o gate de fidelidade específico da tarefa. Saída do Local AI
rejeitada ou descartada volta ao contexto original e conta zero tokens evitados,
qualquer que seja seu tamanho.

## Local AI do projeto

O procedimento canônico fica em
`.agents/skills/rtx-context-optimizer/SKILL.md`; não mantenha cópia em
`~/.agents/skills/`. O MCP global `local-ai-rtx` é a interface de inferência e
o runtime fixado permanece só para diagnóstico e testes.

Revise o hook interativamente após clone, instalação, reconstrução do cliente
Codex ou mudança em `.codex/hooks.json`. A confiança é específica por cliente:
aprovar pelo CLI do `ai-bridge` não ativa o hook na extensão do VS Code, nem o
inverso. Execute `/hooks` no cliente que recebe os prompts e exija
`PostToolUse` com `Installed = 1` e `Active = 1`. No bridge, use
`docker compose exec -w /workspace ai-bridge codex`. Na extensão, use
`./local-ai-integration/review-vscode-hooks.sh` no host; após aprovar ou atualizar,
execute `Developer: Reload Window` e abra uma conversa nova. Nunca automatize
nem contorne essa aprovação.

Consulte `docs/LOCAL_AI_RTX_4070.md` antes de alterar helper, hook, telemetria
ou cards Codex/RTX. A publicação LAN tem porta proxy restrita e não deve ter
seu escopo ampliado sem confirmação.
