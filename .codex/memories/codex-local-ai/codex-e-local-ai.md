<!-- lang: en -->

# Codex and Local AI

The local model provides a bounded, non-authoritative first pass. Use it only
when it materially reduces non-sensitive context. Architecture, security,
production decisions, and irreversible actions remain under primary review.

Since 2026-08-26, the reusable runtime has had its canonical source at
`https://github.com/gabrafur/local-ai-rtx`. This repository keeps only the
integration, policy, dashboards, and deployment-specific research.
`local-ai-integration/local-ai-rtx.lock.json` pins the release, commit, and
SHA-256. The default immutable installation is
`$HOME/.local/share/local-ai-rtx/current`, with previous releases retained for
rollback. The runtime's source lives outside the monorepo.

The restricted pivot on 2026-08-25 left all generative compression profiles
unpromoted. Logs use deterministic facts followed by the primary model. The
only promoted capability is a canary for residual structured extraction,
disabled by default and limited to 10% when enabled. It uses
`qwen2.5-coder:14b`, deterministic parsing first, source-anchored validation,
and direct GPT fallback. Retrieval and reranking remained `NOT_DEMONSTRATED`,
with no operational index. Error similarity was skipped without auto-merging.
The global decision is `CONTINUE_RESTRICTED`.

Subsequent operational activation keeps public defaults at `false/0` and
applies the 10% rollout only through private configuration. The separate
`local_ai_structured_extract` tool requires production mode, a supported v1
schema, an `UNSUPPORTED/AMBIGUOUS` residual, a source without secrets, a pinned
digest, a versioned SHA-256 cohort, metadata-only telemetry, and a `CLOSED`
circuit breaker. Controls and fallback go to GPT without a second local
attempt. Probes stay out of production samples, and rollout never expands
automatically.

Read `docs/LOCAL_AI_RTX_4070.en.md` before changing the helper, hook, telemetry,
or Codex/RTX tabs. LAN publication uses its own restricted proxy port. Confirm
the scope before expanding access.

Mandatory Codex instructions have a single versioned preload source,
`AGENTS.md` at the Git root. The detailed on-demand procedure is in
`.agents/skills/rtx-context-optimizer/SKILL.md`. Link to it from memory to
avoid duplication. The workspace already discovers project instructions
through the repository. Keep copies out of `~/.codex/AGENTS.md` and avoid
mounting the project file as a global bridge instruction.

## Evidence and usage limits

Successful inference only proves that the helper ran. Operational savings
require approved quality and proof of delivery through the canonical transport
for the same job and input size. Discards, benchmarks, and legacy calls without
delivery evidence contribute zero confirmed useful savings. Keep compression
receipt creation disabled until a profile is promoted. Fidelity measures
coverage, and the savings calculation deducts gate costs.

The former extractive log summary promotions are historical. `log_facts.py`
replaced them without inference. Preserve signals and fall back to raw context
when reduction is unsafe. Detailed experimental results belong in
`docs/LOCAL_AI_BENCHMARK_2026-08-16.en.md`,
`docs/LOCAL_AI_HIGH_POTENTIAL_BENCHMARK_2026-08-24.en.md`,
`docs/LOCAL_AI_QUALITY_BAKEOFF_2026-08-25.en.md`, and
`docs/LOCAL_AI_RESTRICTED_PIVOT_2026-08-25.en.md`. Keep offline percentages
out of current operational savings.

## Recovery and persistence

`recover-endpoint.mjs` permits only the bounded MCP recovery described in the
skill. Passive polling never wakes the computer. Recovery in `recuperacao_rtx`
requires explicit manual intent. A computer being offline is expected. An
unavailable endpoint while the computer is online opens a deduplicated,
actionable incident. `unknown` confirms neither state.

Retrieve public memory by index and search, loading only relevant context at
startup. `memory-audit` cannot prove memory capture, and `summarize-memory`
has no write function. The client's native memory generation and retrieval
have separate configuration and do not by themselves synchronize
`.codex/memories/`. Read `docs/MEMORIA_VERSIONADA_AGENTES.en.md` before
claiming learning across sessions.

`atualizacoes_diarias` orchestrates CLI updates. After an update, the
privileged bridge reloads App Server to avoid keeping the old binary running.
The residential stack keeps running. See `scripts/update-codex-cli.sh` and
`scripts/codex-remote-recovery.mjs`.

<!-- memory-record {"id":"socket-remoto-codex-com-alias","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"scripts/codex-remote-recovery.mjs","sha256":"a5505db3d7b4d3d0513d93334531636bf8a6dbe33b10d5b140cf5e07555598d7"},{"file":"scripts/codex-remote-health-publisher.mjs","sha256":"2a5cfaf8105a43c66e005f2dcbaf61ad20fa6de919418b945bf757f642d38039"},{"file":"scripts/codex-remote-recovery.test.mjs","sha256":"2f60b123b5d95076ba179520cdae20ed42de812b8db7c643e76db302c07ccd0c"},{"file":"docs/CODEX_REMOTE_RECOVERY.md","sha256":"4a387e5b230720961b359c7e8f9478f3faf1e6cca699b7b9f6ac57920936bb8c"},{"file":"scripts/codex-remote-activity.mjs","sha256":"61931754950e0fc1e18a7946c7182dbf8c0ad4540a4ca5767630b5d706e842b8"},{"file":"scripts/codex-remote-activity.test.mjs","sha256":"d691637288ec94ef69ba24f001b11ea0f07b570a7ee3dd4eaf3f536fdca07e89"},{"file":"scripts/codex-cli-idle-update.test.mjs","sha256":"9b2c021c5a7ac9cc80a47a6ef6cb4ec8c9e80eacb6ca520ec2b781b9c92deab7"},{"file":"scripts/update-codex-cli.sh","sha256":"1f68caf472758e2765ff7035d13d916fe8fe57e981d00326777146125650f505"},{"file":"scripts/daily-update-request.test.mjs","sha256":"63c7894cebad3b5e3c598f0324b549f409713a7aa36c4cb6f7cc0e60235f512f"},{"file":"scripts/codex-listener-unknown.test.mjs","sha256":"e75c049ac365387c40f0039ba8e9a245289b59fe4e01bacbbe1b4a367153dd27"},{"file":"scripts/codex-listener-source-refresh.test.mjs","sha256":"0c4d58ca9698e8a9d39e0184d54e56b677f5da46c312d7bade6545001545ec53"},{"file":"nodered/tools/functions/internet-remote-access-report-ingest.js","sha256":"4b242b3e2b6e2f7dbf3be5fc7f299d2046bd52e80b16d42da44cd7165382b876"},{"file":"nodered/tools/functions/internet-remote-access-facts-read.js","sha256":"c5970bad7ac66de717a21d42cc6918bf1b613c8b325790064d9f7adb86b98642"}]} -->
## Codex remote socket with an alias

The App Server control path can be a symlink to a protected physical socket.
Probes and recovery must resolve the alias and compare the exact path in
`ss`, including when verifying the PID before an explicit restart. Recovery
preserves active aliases, lets Codex reconcile stale sockets itself, and
passes the configured path to `--listen`.

Before installing a new version or restarting the daemon, query only metadata
for loaded threads and their goals. An active turn or goal, unloaded state,
incomplete scope, or collection error defers the operation with code 75. An
active goal also protects the interval between turns. Preserve the request
and restart marker. Keep an already confirmed version installed when its
restart is deferred. The read is a snapshot and cannot atomically drain new
clients.

Errors, timeouts, and unresolved alias identities yield `unknown` when
checking the listener. Recovery and restart defer with code 75 without starting
a replacement. A failed observation after SIGTERM also blocks startup. The
producer uses a v2 report with `listener_state` and a null `healthy` for
`unknown`. The Node-RED consumer excludes the observation from failure counts
and does not request recovery. Legacy negative readings remain `unknown`.
Update the consumer before the producer, preserve work reservations, and test
this classification without a real interruption.

The updater checks for active work before querying the package registry and
checks again before installation or restart. Code 75 defers without a query,
installation, or new registry failure alert. A successful later query cannot
explain a historical failure without preserved stderr.

Only treat unsupported goals as inapplicable for an idle, ephemeral thread without a persistent path when the goal RPC explicitly reports that exact thread as unsupported. Other errors and identity mismatches remain inconclusive. Continue checking the other threads and the final loaded scope.

Only treat unsupported goals as inapplicable for an idle, ephemeral thread without a persistent path when the goal RPC explicitly reports that exact thread as unsupported. Other errors and identity mismatches remain inconclusive. Continue checking the other threads and the final loaded scope.

Only treat unsupported goals as inapplicable for an idle, ephemeral thread without a persistent path when the goal RPC explicitly reports that exact thread as unsupported. Other errors and identity mismatches remain inconclusive. Continue checking the other threads and the final loaded scope.

<!-- /memory-record -->

<!-- memory-record {"id":"identidade-e-telemetria-do-bridge","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-23","evidence":[{"file":"ia-bridge/Dockerfile","sha256":"95dc1825ac3eb12fd2d66796001ad1ec9d18bed4e991e58e3abc1f5c8462688b"},{"file":"ia-bridge/server.js","sha256":"a4b45ab66975ae84e59e745475a6bb45b523bf07baf31b6b2146e0543d1b79ff"},{"file":"ia-bridge/server-telemetry.test.js","sha256":"78af75161d420311e41860b2299d10a585c89f4e619075d28f87ae3a3bc574db"},{"file":"ia-bridge/usage.js","sha256":"44a049d03556535b85f983ec86f83f0e4e295538faebda84da8e0cc131d07610"},{"file":"ia-bridge/usage.test.js","sha256":"715d8fa29808129f382ab12c7ffc5131a2fd5ae3fcc9cc39c822348f348f2003"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"}]} -->
## Bridge identity and telemetry

The bridge runs as a non-root user with UID/GID derived from REPO_UID/REPO_GID.
It uses a read-only mount to read the checkout owner's private sessions,
including 0700 directories and 0600 files. Before starting a new image with
a changed UID, reconcile the old user's files in authentication volumes and
bridge state while preserving contents, modes, and shared groups. Telemetry
endpoints serialize responses before HTTP headers. A source without read
permission explicitly degrades the aggregate, returns null totals and
analytics, and preserves independent account and Local AI data. Keep the
process running, preserve access boundaries, and present totals as complete
only when all sources were read.

<!-- /memory-record -->

<!-- memory-record {"id":"publicacao-rtx-na-retomada-do-windows","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"},{"file":"local-ai-integration/windows-rtx-portproxy.ps1","sha256":"56ef543ede3a16457ae337aa99347b5a049147dc20f3565cd1e7bfb2b3e45064"},{"file":"local-ai-integration/windows-rtx-portproxy.test.ps1","sha256":"2f580e5f28cc3279d5a67382920e31cc1451cb8d4b753438fd4dbc2d5a5254ca"}]} -->
## RTX publication on Windows resume

Native RTX publication starts through the LocalAiRtxStartupPortproxy task on
boot, sign-in, and resume, with a bounded wait for network and loopback API
availability. The hook republishes only the restricted port already authorized
by the firewall, with at most two attempts. It preserves IP Helper and
dependent VPN service uptime. The presence of a portproxy rule alone cannot
verify an active listener. Keep this local hook, WSL keepalive, and explicit
remote MCP recovery separate. Residential probes remain passive. Observe a
real suspend or boot cycle separately from a manual run or a missing-listener
test. See docs/LOCAL_AI_RTX_4070.en.md and the PowerShell scripts in
local-ai-integration. When the exact rule exists without a listener, remove
and recreate only that rule. Repeating add can report success while leaving
the listener absent. If addition fails, restore the original rule only if
it remains absent. Tests simulate this case and removal and restoration
failures without native commands.

<!-- /memory-record -->

<!-- memory-record {"id":"saida-tap-local-sem-perda","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"scripts/local-ai/compact_output.py","sha256":"a4383e580ae2e630bc4fa9a9dfa5cb140c76bffe1ca4a6b6bb7f224f65ae40c4"},{"file":"scripts/local-ai/run.py","sha256":"385e58e0a9bc34fe7e5c7681a7a3d98ff3913b6fbee6c3db12c7f2d925ac3975"},{"file":"scripts/local-ai/test_compact_output.py","sha256":"11c13477c2089abe4fa47e418873fb41910595007cc188766773473051cd4595"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"},{"file":"docs/benchmarks/local-context-output/summary.json","sha256":"de691d4e95607ea8fce6bdd4bda641c73ed447b45722f85fb3960f3548cae755"}]} -->
## Lossless local TAP output

The TAP formatter runs before output crosses the tool boundary, preserves
failures and unknown lines verbatim, and requires byte-for-byte
reconstruction. It handles test output without activating generative profiles
or changing hooks. Savings are measured separately from GPU, inference, and
billing. The Python wrapper avoids starting another Node process. Small and
interactive commands use the normal path. Nested hook coverage depends on the
client. Feedback alone cannot establish that the JavaScript object was
replaced. Check the contract and operational benchmark before extrapolating
output reduction to a whole conversation.

<!-- /memory-record -->

<!-- memory-record {"id":"metricas-rtx-calculadas-no-node-red","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"},{"file":"nodered/tools/functions/rtx-metrics-periods.js","sha256":"52478df1bafdacee062903f6234996fbb039994e24b507188e63c81533c483d3"},{"file":"nodered/tools/test-rtx-metrics-flow.mjs","sha256":"16361c45670246891e59078de5db2ac7ee4d8ea782bbc3d0f9bafb87f673dc9e"},{"file":"homeassistant/tests/test_chat_rtx_dashboard_layout.py","sha256":"b793ede4e442db81c851576b5a46f08d4f3550dc4139a6b3b881a82c0e07c869"}]} -->
## RTX metrics calculated in Node-RED

The uso-rtx dashboard consumes the metricas_rtx tab's contract. The bridge
provides sanitized counters and receipts. Node-RED computes rates, net savings,
availability classification, and history. Passive probes provide collected_at
to distinguish an unchanged reading from stale data. A missing sample stays
missing. Local AI counters cannot prove exclusive GPU use. Recorder excludes
the attribute sensor, numeric sensors retain their own series, and tests
exercise the real computation up to the dry-run gate before MQTT. Preserve
legacy codex_* entities for other consumers. Today's UTC waterfall and the
preserved total use the same 18 stages in canonical numeric sensors. Approved
fidelity includes faithful results with no gain. Overall reduction uses net
savings / (Codex tokens + net savings), a different denominator from attempted
context.

<!-- /memory-record -->

<!-- memory-record {"id":"rtx-falha-de-servico-sem-perda-de-telemetria","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"homeassistant/tools/codex_rtx_live.py","sha256":"cf5c8831103473a09a036bdc737a1e368bfb5fe75efaf7895ef7e3b615e354c1"},{"file":"nodered/tools/functions/rtx-metrics-normalize.js","sha256":"16c38def300fb3804739d3456c6d6fa34b318227207ba471e85ae34b7b2dc228"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"}]} -->
## RTX service failure and missing telemetry

The live RTX helper emits service_unavailable for a recent observation that
the service is unavailable. Normalization treats unavailable as missing
transport, which displays Sem sinal (No signal). Keep error for collection
failure, stale for an expired check, and missing samples without numerical
values. See docs/LOCAL_AI_RTX_4070.en.md.

<!-- /memory-record -->

<!-- memory-record {"id":"claude-remote-control-supervision","category":"OPERATING_PROCEDURE","kind":"PROJECT_DECISION","last_verified":"2026-12-04","evidence":[{"file":"scripts/systemd/claude-remote-control.service.in","sha256":"3c87b29d198648984894ed69e08afeb6d2ab5ce5f9527322b70efde439d6cf8d"}]} -->
## Claude Remote Control recovery

Systemd supervises the workspace's Claude Remote Control as the authenticated
user. The unit waits for the mount and network and restarts the process after
30 seconds, even after a successful exit. Installation is described in
`docs/CHAT_CLAUDE_CODE_HA.en.md`.

<!-- /memory-record -->

<!-- lang: pt-BR -->

# Codex e Local AI

O modelo local é uma primeira passagem limitada e não autoritativa. Use-o apenas
quando reduzir materialmente contexto não sensível; decisões de arquitetura,
segurança, produção e ações irreversíveis permanecem sob revisão principal.

Desde 26/08/2026, o runtime reutilizável tem código-fonte canônico em
`https://github.com/gabrafur/local-ai-rtx`. Este repositório conserva somente a
integração, a política, os dashboards e a pesquisa específica da implantação.
Release, commit e SHA-256 ficam fixados em
`local-ai-integration/local-ai-rtx.lock.json`; a instalação imutável padrão é
`$HOME/.local/share/local-ai-rtx/current`, com releases anteriores preservadas
para rollback. Não resta uma cópia versionada do runtime no monorepo.

Estado vigente desde o pivot restrito de 25/08/2026: não há perfil generativo
de compressão promovido. Logs usam fatos determinísticos e depois o modelo
principal. A única promoção é a capacidade default-off de canário a 10% para
extração estruturada residual com `qwen2.5-coder:14b`, parser-first, validação
source-anchored e fallback GPT direto. Retrieval/reranking ficou
`NOT_DEMONSTRATED`; não existe índice operacional, e similaridade de erros foi
pulada sem auto-merge. A decisão global é `CONTINUE_RESTRICTED`.

A ativação operacional posterior mantém os defaults públicos em `false/0` e
aplica o rollout de 10% somente por configuração privada. O tool separado
`local_ai_structured_extract` exige modo de produção, schema v1 suportado,
residual `UNSUPPORTED/AMBIGUOUS`, fonte sem segredo, digest congelado, coorte
SHA-256 versionada, telemetria metadata-only e circuit breaker `CLOSED`.
Controles e fallback seguem ao GPT sem segunda tentativa local; probes não
entram na amostra real, e o rollout não avança automaticamente.

Antes de alterar o helper, hook, telemetria ou as abas Codex/RTX, consulte
`docs/LOCAL_AI_RTX_4070.md`. A publicação LAN usa uma porta proxy própria e
restrita; não a amplie sem confirmar o escopo.

As instruções obrigatórias do Codex têm uma única fonte de preload versionada:
`AGENTS.md` no Git root. O procedimento detalhado e acionado sob demanda para
este subsistema fica em
`.agents/skills/rtx-context-optimizer/SKILL.md`; não o duplique como memória.
Não mantenha cópia em `~/.codex/AGENTS.md` nem monte o arquivo do projeto como
instrução global no bridge; o workspace já fornece o mesmo arquivo pelo
mecanismo de descoberta do repositório.

## Evidência e limites de uso

Inferência bem-sucedida não prova que o resultado foi utilizado pelo modelo
principal. Economia operacional exige qualidade aceita e prova de entrega pelo
transporte canônico, vinculada ao mesmo job e tamanho de entrada. Descartes,
benchmarks e legado sem prova de entrega valem zero útil confirmado. Não crie
novos recibos de compressão enquanto os perfis continuarem sem promoção.
A nota de fidelidade não mede economia; os custos do gate também entram no saldo.

As antigas promoções de resumo extrativo de logs são históricas e foram
substituídas por `log_facts.py` sem inferência. Preserve os sinais; se a redução
não for segura, use o original. Métricas detalhadas dos experimentos pertencem
às fontes `docs/LOCAL_AI_BENCHMARK_2026-08-16.md`,
`docs/LOCAL_AI_HIGH_POTENTIAL_BENCHMARK_2026-08-24.md`,
`docs/LOCAL_AI_QUALITY_BAKEOFF_2026-08-25.md` e
`docs/LOCAL_AI_RESTRICTED_PIVOT_2026-08-25.md`; não reutilize percentuais offline
como economia operacional atual.

## Recuperação e persistência

O helper `recover-endpoint.mjs` permite somente a recuperação MCP limitada
prevista na skill. Polling passivo não desperta o computador; no tab
`recuperacao_rtx`, recuperação é intenção manual explícita. Computador offline
é esperado; endpoint indisponível com computador online abre incidente
acionável deduplicado. `unknown` não confirma nenhuma dessas condições.

Memória pública é recuperada por índice e busca, nunca carregada integralmente
no startup. `memory-audit` não prova captura, e `summarize-memory` não é writer.
A geração/consulta de memória nativa do cliente é configuração separada e não
sincroniza, por si, `.codex/memories/`. Consulte
`docs/MEMORIA_VERSIONADA_AGENTES.md` antes de afirmar aprendizado entre sessões.

Atualizações do CLI são orquestradas por `atualizacoes_diarias`; o bridge
privilegiado recarrega o App Server após a atualização para não manter o binário
antigo em execução. Isso não equivale a reiniciar a stack residencial. Fontes:
`scripts/update-codex-cli.sh` e `scripts/codex-remote-recovery.mjs`.

<!-- memory-record {"id":"socket-remoto-codex-com-alias-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"scripts/codex-remote-recovery.mjs","sha256":"a5505db3d7b4d3d0513d93334531636bf8a6dbe33b10d5b140cf5e07555598d7"},{"file":"scripts/codex-remote-health-publisher.mjs","sha256":"2a5cfaf8105a43c66e005f2dcbaf61ad20fa6de919418b945bf757f642d38039"},{"file":"scripts/codex-remote-recovery.test.mjs","sha256":"2f60b123b5d95076ba179520cdae20ed42de812b8db7c643e76db302c07ccd0c"},{"file":"docs/CODEX_REMOTE_RECOVERY.md","sha256":"4a387e5b230720961b359c7e8f9478f3faf1e6cca699b7b9f6ac57920936bb8c"},{"file":"scripts/codex-remote-activity.mjs","sha256":"61931754950e0fc1e18a7946c7182dbf8c0ad4540a4ca5767630b5d706e842b8"},{"file":"scripts/codex-remote-activity.test.mjs","sha256":"d691637288ec94ef69ba24f001b11ea0f07b570a7ee3dd4eaf3f536fdca07e89"},{"file":"scripts/codex-cli-idle-update.test.mjs","sha256":"9b2c021c5a7ac9cc80a47a6ef6cb4ec8c9e80eacb6ca520ec2b781b9c92deab7"},{"file":"scripts/update-codex-cli.sh","sha256":"1f68caf472758e2765ff7035d13d916fe8fe57e981d00326777146125650f505"},{"file":"scripts/daily-update-request.test.mjs","sha256":"63c7894cebad3b5e3c598f0324b549f409713a7aa36c4cb6f7cc0e60235f512f"},{"file":"scripts/codex-listener-unknown.test.mjs","sha256":"e75c049ac365387c40f0039ba8e9a245289b59fe4e01bacbbe1b4a367153dd27"},{"file":"scripts/codex-listener-source-refresh.test.mjs","sha256":"0c4d58ca9698e8a9d39e0184d54e56b677f5da46c312d7bade6545001545ec53"},{"file":"nodered/tools/functions/internet-remote-access-report-ingest.js","sha256":"4b242b3e2b6e2f7dbf3be5fc7f299d2046bd52e80b16d42da44cd7165382b876"},{"file":"nodered/tools/functions/internet-remote-access-facts-read.js","sha256":"c5970bad7ac66de717a21d42cc6918bf1b613c8b325790064d9f7adb86b98642"}]} -->
## Socket remoto do Codex com alias

O caminho de controle do App Server pode ser um link simbólico para um socket físico protegido. Sonda e recovery devem resolver o alias e comparar o caminho exato no ss, inclusive para verificar o PID antes de restart explícito. O recovery preserva aliases ativos, deixa o próprio Codex reconciliar sockets obsoletos e passa o caminho configurado ao --listen.

Antes de instalar uma versão nova ou reiniciar o daemon, consulte somente metadados das threads carregadas e de suas metas. Turno ou meta ativa, estado não carregado, escopo incompleto e erro de coleta adiam com código 75. Meta ativa protege também o intervalo entre turnos. Preserve o pedido e o marcador de restart; não reinstale uma versão confirmada por causa de um restart adiado. A leitura é um snapshot, não uma drenagem atômica para novos clientes.

Erro, timeout ou identidade de alias não resolvida na consulta do listener significam unknown, não ausência. Recovery e restart adiam com código 75 sem lançar substituto; falha de observação após SIGTERM também bloqueia novo início. O produtor usa relatório v2 com listener_state e healthy null para unknown. O consumidor do Node-RED não conta essa observação como falha e não pede recovery; legado negativo permanece unknown. Atualize o consumidor antes do produtor, preserve as reservas de trabalho e não provoque interrupção real para testar essa classificação.

O atualizador verifica trabalho ativo antes de consultar o registro de pacotes e mantém uma segunda verificação antes da instalação ou do restart. Código 75 adia sem consulta, instalação ou novo alerta de falha de registro; consulta bem-sucedida posterior não explica uma falha histórica sem stderr preservado.

Só considere metas inaplicáveis em uma thread ociosa, efêmera e sem caminho persistente quando a consulta de meta declarar explicitamente a falta de suporte para aquela mesma thread. Outros erros e divergências de identidade permanecem inconclusivos. Continue verificando as demais threads e o escopo final.

Só considere metas inaplicáveis em uma thread ociosa, efêmera e sem caminho persistente quando a consulta de meta declarar explicitamente a falta de suporte para aquela mesma thread. Outros erros e divergências de identidade permanecem inconclusivos. Continue verificando as demais threads e o escopo final.

Só considere metas inaplicáveis em uma thread ociosa, efêmera e sem caminho persistente quando a consulta de meta declarar explicitamente a falta de suporte para aquela mesma thread. Outros erros e divergências de identidade permanecem inconclusivos. Continue verificando as demais threads e o escopo final.

<!-- /memory-record -->

<!-- memory-record {"id":"identidade-e-telemetria-do-bridge-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-23","evidence":[{"file":"ia-bridge/Dockerfile","sha256":"95dc1825ac3eb12fd2d66796001ad1ec9d18bed4e991e58e3abc1f5c8462688b"},{"file":"ia-bridge/server.js","sha256":"a4b45ab66975ae84e59e745475a6bb45b523bf07baf31b6b2146e0543d1b79ff"},{"file":"ia-bridge/server-telemetry.test.js","sha256":"78af75161d420311e41860b2299d10a585c89f4e619075d28f87ae3a3bc574db"},{"file":"ia-bridge/usage.js","sha256":"44a049d03556535b85f983ec86f83f0e4e295538faebda84da8e0cc131d07610"},{"file":"ia-bridge/usage.test.js","sha256":"715d8fa29808129f382ab12c7ffc5131a2fd5ae3fcc9cc39c822348f348f2003"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"}]} -->
## Identidade e telemetria do bridge

O bridge executa sem root com UID/GID derivados de REPO_UID/REPO_GID para ler por montagem somente leitura as sessões privadas do dono do checkout, inclusive diretórios 0700 e arquivos 0600. Migração de UID exige reconciliar os arquivos do antigo usuário nos volumes de autenticação e no estado do bridge antes da nova imagem; preservar conteúdo, modos e grupos compartilhados. Os endpoints de telemetria serializam respostas antes dos headers HTTP. Fonte sem permissão degrada explicitamente o agregado, publica totais e analytics nulos e preserva dados independentes de conta e Local AI; não deve derrubar o processo, ampliar permissões ou apresentar totais parciais como completos.

<!-- /memory-record -->

<!-- memory-record {"id":"publicacao-rtx-na-retomada-do-windows-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"},{"file":"local-ai-integration/windows-rtx-portproxy.ps1","sha256":"56ef543ede3a16457ae337aa99347b5a049147dc20f3565cd1e7bfb2b3e45064"},{"file":"local-ai-integration/windows-rtx-portproxy.test.ps1","sha256":"2f580e5f28cc3279d5a67382920e31cc1451cb8d4b753438fd4dbc2d5a5254ca"}]} -->
## Publicação RTX na retomada do Windows

A inicialização nativa da publicação RTX usa a tarefa LocalAiRtxStartupPortproxy em boot, logon e retomada, com espera limitada por rede e API loopback. O hook republica somente a porta restrita já autorizada pelo firewall, com no máximo duas tentativas, sem reiniciar IP Helper ou seus dependentes de VPN. A existência da regra portproxy não comprova listener ativo. Preserve a separação entre esse hook local, o keepalive do WSL e o recovery MCP remoto explícito; sondagens residenciais continuam passivas. Execução manual e teste de listener ausente não comprovam um ciclo real de suspensão ou boot. Consulte docs/LOCAL_AI_RTX_4070.md e os scripts PowerShell de local-ai-integration. Se a regra exata existe sem listener, é preciso remover e recriar somente essa regra; repetir add pode retornar sucesso sem restaurar a escuta. Uma falha de inclusão tenta restaurar a regra original apenas se ela continuar ausente. Os testes simulam esse caso e as falhas de remoção e restauração, sem comandos nativos.

<!-- /memory-record -->

<!-- memory-record {"id":"saida-tap-local-sem-perda-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"scripts/local-ai/compact_output.py","sha256":"a4383e580ae2e630bc4fa9a9dfa5cb140c76bffe1ca4a6b6bb7f224f65ae40c4"},{"file":"scripts/local-ai/run.py","sha256":"385e58e0a9bc34fe7e5c7681a7a3d98ff3913b6fbee6c3db12c7f2d925ac3975"},{"file":"scripts/local-ai/test_compact_output.py","sha256":"11c13477c2089abe4fa47e418873fb41910595007cc188766773473051cd4595"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"},{"file":"docs/benchmarks/local-context-output/summary.json","sha256":"de691d4e95607ea8fce6bdd4bda641c73ed447b45722f85fb3960f3548cae755"}]} -->
## Saída TAP local sem perda

O formatador de saídas TAP roda antes da fronteira da ferramenta, preserva falhas e linhas desconhecidas literalmente e exige reconstrução byte a byte. Ele cobre saídas de testes sem ativar perfis generativos ou alterar hooks e contabiliza a economia separadamente de GPU, inferência e faturamento. O wrapper Python evita o custo de inicialização de outro Node; comandos pequenos e interativos seguem o caminho usual. A cobertura de hooks aninhados depende do cliente: feedback não prova que o objeto JavaScript foi substituído. Consulte o contrato e o benchmark operacional antes de extrapolar a redução de saídas para a conversa inteira.

<!-- /memory-record -->

<!-- memory-record {"id":"metricas-rtx-calculadas-no-node-red-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"},{"file":"nodered/tools/functions/rtx-metrics-periods.js","sha256":"52478df1bafdacee062903f6234996fbb039994e24b507188e63c81533c483d3"},{"file":"nodered/tools/test-rtx-metrics-flow.mjs","sha256":"16361c45670246891e59078de5db2ac7ee4d8ea782bbc3d0f9bafb87f673dc9e"},{"file":"homeassistant/tests/test_chat_rtx_dashboard_layout.py","sha256":"b793ede4e442db81c851576b5a46f08d4f3550dc4139a6b3b881a82c0e07c869"}]} -->
## Métricas RTX calculadas no Node-RED

O painel uso-rtx consome o contrato do tab metricas_rtx. O bridge fornece contadores e recibos sanitizados; Node-RED calcula taxas, saldo e classificações de disponibilidade e histórico. Sondas passivas incluem collected_at para não confundir uma leitura repetida com dado antigo. Ausência de amostra não vira zero; contadores Local AI não provam execução exclusiva na GPU. O sensor de atributos é excluído do Recorder, sensores numéricos mantêm séries próprias, e testes atravessam o mesmo cálculo até o gate dry-run anterior ao MQTT. Preserve o legado codex_* para outros consumidores. Os waterfalls de hoje UTC e do total preservado exibem as mesmas 18 etapas em sensores numéricos canônicos. Fidelidade aprovada inclui resultados fiéis sem ganho; redução no total usa saldo / (tokens Codex + saldo), distinta da redução sobre contexto tentado.

<!-- /memory-record -->

<!-- memory-record {"id":"rtx-falha-de-servico-sem-perda-de-telemetria-pt-br","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"homeassistant/tools/codex_rtx_live.py","sha256":"cf5c8831103473a09a036bdc737a1e368bfb5fe75efaf7895ef7e3b615e354c1"},{"file":"nodered/tools/functions/rtx-metrics-normalize.js","sha256":"16c38def300fb3804739d3456c6d6fa34b318227207ba471e85ae34b7b2dc228"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"4cc54819d7ed9d7b23d9b47cbcb8d8d70b726d810d99f61a8f7761942a95817b"}]} -->
## Falha de serviço distinta de ausência de telemetria RTX

O helper RTX ao vivo publica service_unavailable para uma observação recente de indisponibilidade do serviço. O estado unavailable é descartado pela normalização como ausência do transporte e geraria Sem sinal. Preserve error para falha de coleta e stale para uma verificação expirada; não substitua amostras ausentes por zeros. Consulte docs/LOCAL_AI_RTX_4070.md.

<!-- /memory-record -->

<!-- memory-record {"id":"claude-remote-control-supervision-pt-br","category":"OPERATING_PROCEDURE","kind":"PROJECT_DECISION","last_verified":"2026-12-04","evidence":[{"file":"scripts/systemd/claude-remote-control.service.in","sha256":"3c87b29d198648984894ed69e08afeb6d2ab5ce5f9527322b70efde439d6cf8d"}]} -->
## Recuperação do Claude Remote Control

O systemd supervisiona o Claude Remote Control do workspace com o usuário autenticado. A unidade aguarda a montagem e a rede e retoma o processo após 30 segundos, mesmo quando ele termina com sucesso. A instalação é descrita em `docs/CHAT_CLAUDE_CODE_HA.md`.

<!-- /memory-record -->
