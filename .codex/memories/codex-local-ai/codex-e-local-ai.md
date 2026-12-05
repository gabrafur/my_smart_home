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

<!-- memory-record {"id":"socket-remoto-codex-com-alias","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-05","evidence":[{"file":"scripts/codex-remote-recovery.mjs","sha256":"a5505db3d7b4d3d0513d93334531636bf8a6dbe33b10d5b140cf5e07555598d7"},{"file":"scripts/codex-remote-health-publisher.mjs","sha256":"2d6463ab8a6c3de1e1bfc6e93dcb03fd6adcdd1186d031a39e4c6295d819ebf5"},{"file":"scripts/codex-remote-recovery.test.mjs","sha256":"2f60b123b5d95076ba179520cdae20ed42de812b8db7c643e76db302c07ccd0c"},{"file":"docs/CODEX_REMOTE_RECOVERY.md","sha256":"b0e8cb9d2465d347636941191dc1e18d14b0ae07a4bcb0024e34915f7d7eb405"},{"file":"scripts/codex-remote-activity.mjs","sha256":"f86fe7d8d076761435663e5e75b664c076370f4a3521d09afeb1aff89293626a"},{"file":"scripts/codex-remote-activity.test.mjs","sha256":"cda4966ee65ec17417c617e322b0e56bc9496e41f3a7acf4b0c07fd520dbf990"},{"file":"scripts/codex-cli-idle-update.test.mjs","sha256":"9b2c021c5a7ac9cc80a47a6ef6cb4ec8c9e80eacb6ca520ec2b781b9c92deab7"},{"file":"scripts/update-codex-cli.sh","sha256":"1f68caf472758e2765ff7035d13d916fe8fe57e981d00326777146125650f505"},{"file":"scripts/daily-update-request.test.mjs","sha256":"415784a9797b8d45c3deadef4d6d178d103c5798778b4c6b5200127d05e6afc2"},{"file":"scripts/codex-listener-unknown.test.mjs","sha256":"e75c049ac365387c40f0039ba8e9a245289b59fe4e01bacbbe1b4a367153dd27"},{"file":"scripts/codex-listener-source-refresh.test.mjs","sha256":"0c4d58ca9698e8a9d39e0184d54e56b677f5da46c312d7bade6545001545ec53"},{"file":"nodered/tools/functions/internet-remote-access-report-ingest.js","sha256":"4b242b3e2b6e2f7dbf3be5fc7f299d2046bd52e80b16d42da44cd7165382b876"},{"file":"nodered/tools/functions/internet-remote-access-facts-read.js","sha256":"c5970bad7ac66de717a21d42cc6918bf1b613c8b325790064d9f7adb86b98642"}]} -->
## Socket remoto do Codex com alias

O caminho de controle do App Server pode ser um link simbólico para um socket físico protegido. Sonda e recovery devem resolver o alias e comparar o caminho exato no ss, inclusive para verificar o PID antes de restart explícito. O recovery preserva aliases ativos, deixa o próprio Codex reconciliar sockets obsoletos e passa o caminho configurado ao --listen.

Antes de instalar uma versão nova ou reiniciar o daemon, consulte somente metadados das threads carregadas e de suas metas. Turno ou meta ativa, estado não carregado, escopo incompleto e erro de coleta adiam com código 75. Meta ativa protege também o intervalo entre turnos. Preserve o pedido e o marcador de restart; não reinstale uma versão confirmada por causa de um restart adiado. A leitura é um snapshot, não uma drenagem atômica para novos clientes.

Erro, timeout ou identidade de alias não resolvida na consulta do listener significam unknown, não ausência. Recovery e restart adiam com código 75 sem lançar substituto; falha de observação após SIGTERM também bloqueia novo início. O produtor usa relatório v2 com listener_state e healthy null para unknown. O consumidor do Node-RED não conta essa observação como falha e não pede recovery; legado negativo permanece unknown. Atualize o consumidor antes do produtor, preserve as reservas de trabalho e não provoque interrupção real para testar essa classificação.

O atualizador verifica trabalho ativo antes de consultar o registro de pacotes e mantém uma segunda verificação antes da instalação ou do restart. Código 75 adia sem consulta, instalação ou novo alerta de falha de registro; consulta bem-sucedida posterior não explica uma falha histórica sem stderr preservado.

<!-- /memory-record -->

<!-- memory-record {"id":"identidade-e-telemetria-do-bridge","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-11-22","evidence":[{"file":"ia-bridge/Dockerfile","sha256":"162169e2505b5864e35f4014908fd058586bac3dfc472ef73baa764e5a7a0770"},{"file":"ia-bridge/server.js","sha256":"ead4726bf88b9b580b5ab82dc26cb346d785904a656bf81ebc21f69f895a131b"},{"file":"ia-bridge/server-telemetry.test.js","sha256":"78af75161d420311e41860b2299d10a585c89f4e619075d28f87ae3a3bc574db"},{"file":"ia-bridge/usage.js","sha256":"44a049d03556535b85f983ec86f83f0e4e295538faebda84da8e0cc131d07610"},{"file":"ia-bridge/usage.test.js","sha256":"715d8fa29808129f382ab12c7ffc5131a2fd5ae3fcc9cc39c822348f348f2003"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"0f2e86b78c9c9860eac7bf7fe282ab8932b33c1f0d14fe35b26265f1b75ae7cb"}]} -->
## Identidade e telemetria do bridge

O bridge executa sem root com UID/GID derivados de REPO_UID/REPO_GID para ler por montagem somente leitura as sessões privadas do dono do checkout, inclusive diretórios 0700 e arquivos 0600. Migração de UID exige reconciliar os arquivos do antigo usuário nos volumes de autenticação e no estado do bridge antes da nova imagem; preservar conteúdo, modos e grupos compartilhados. Os endpoints de telemetria serializam respostas antes dos headers HTTP. Fonte sem permissão degrada explicitamente o agregado, publica totais e analytics nulos e preserva dados independentes de conta e Local AI; não deve derrubar o processo, ampliar permissões ou apresentar totais parciais como completos.

<!-- /memory-record -->

<!-- memory-record {"id":"publicacao-rtx-na-retomada-do-windows","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"0f2e86b78c9c9860eac7bf7fe282ab8932b33c1f0d14fe35b26265f1b75ae7cb"},{"file":"local-ai-integration/windows-rtx-portproxy.ps1","sha256":"56ef543ede3a16457ae337aa99347b5a049147dc20f3565cd1e7bfb2b3e45064"},{"file":"local-ai-integration/windows-rtx-portproxy.test.ps1","sha256":"2f580e5f28cc3279d5a67382920e31cc1451cb8d4b753438fd4dbc2d5a5254ca"}]} -->
## Publicação RTX na retomada do Windows

A inicialização nativa da publicação RTX usa a tarefa LocalAiRtxStartupPortproxy em boot, logon e retomada, com espera limitada por rede e API loopback. O hook republica somente a porta restrita já autorizada pelo firewall, com no máximo duas tentativas, sem reiniciar IP Helper ou seus dependentes de VPN. A existência da regra portproxy não comprova listener ativo. Preserve a separação entre esse hook local, o keepalive do WSL e o recovery MCP remoto explícito; sondagens residenciais continuam passivas. Execução manual e teste de listener ausente não comprovam um ciclo real de suspensão ou boot. Consulte docs/LOCAL_AI_RTX_4070.md e os scripts PowerShell de local-ai-integration. Se a regra exata existe sem listener, é preciso remover e recriar somente essa regra; repetir add pode retornar sucesso sem restaurar a escuta. Uma falha de inclusão tenta restaurar a regra original apenas se ela continuar ausente. Os testes simulam esse caso e as falhas de remoção e restauração, sem comandos nativos.

<!-- /memory-record -->

<!-- memory-record {"id":"saida-tap-local-sem-perda","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"scripts/local-ai/compact_output.py","sha256":"a4383e580ae2e630bc4fa9a9dfa5cb140c76bffe1ca4a6b6bb7f224f65ae40c4"},{"file":"scripts/local-ai/run.py","sha256":"385e58e0a9bc34fe7e5c7681a7a3d98ff3913b6fbee6c3db12c7f2d925ac3975"},{"file":"scripts/local-ai/test_compact_output.py","sha256":"11c13477c2089abe4fa47e418873fb41910595007cc188766773473051cd4595"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"0f2e86b78c9c9860eac7bf7fe282ab8932b33c1f0d14fe35b26265f1b75ae7cb"},{"file":"docs/benchmarks/local-context-output/summary.json","sha256":"de691d4e95607ea8fce6bdd4bda641c73ed447b45722f85fb3960f3548cae755"}]} -->
## Saída TAP local sem perda

O formatador de saídas TAP roda antes da fronteira da ferramenta, preserva falhas e linhas desconhecidas literalmente e exige reconstrução byte a byte. Ele cobre saídas de testes sem ativar perfis generativos ou alterar hooks e contabiliza a economia separadamente de GPU, inferência e faturamento. O wrapper Python evita o custo de inicialização de outro Node; comandos pequenos e interativos seguem o caminho usual. A cobertura de hooks aninhados depende do cliente: feedback não prova que o objeto JavaScript foi substituído. Consulte o contrato e o benchmark operacional antes de extrapolar a redução de saídas para a conversa inteira.

<!-- /memory-record -->

<!-- memory-record {"id":"metricas-rtx-calculadas-no-node-red","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"0f2e86b78c9c9860eac7bf7fe282ab8932b33c1f0d14fe35b26265f1b75ae7cb"},{"file":"nodered/tools/functions/rtx-metrics-periods.js","sha256":"52478df1bafdacee062903f6234996fbb039994e24b507188e63c81533c483d3"},{"file":"nodered/tools/test-rtx-metrics-flow.mjs","sha256":"16361c45670246891e59078de5db2ac7ee4d8ea782bbc3d0f9bafb87f673dc9e"},{"file":"homeassistant/tests/test_chat_rtx_dashboard_layout.py","sha256":"4d991e133bd0f694d663f40d4272d14c56be7fbd94577a21914bcf40d989bf0b"}]} -->
## Métricas RTX calculadas no Node-RED

O painel uso-rtx consome o contrato do tab metricas_rtx. O bridge fornece contadores e recibos sanitizados; Node-RED calcula taxas, saldo e classificações de disponibilidade e histórico. Sondas passivas incluem collected_at para não confundir uma leitura repetida com dado antigo. Ausência de amostra não vira zero; contadores Local AI não provam execução exclusiva na GPU. O sensor de atributos é excluído do Recorder, sensores numéricos mantêm séries próprias, e testes atravessam o mesmo cálculo até o gate dry-run anterior ao MQTT. Preserve o legado codex_* para outros consumidores. Os waterfalls de hoje UTC e do total preservado exibem as mesmas 18 etapas em sensores numéricos canônicos. Fidelidade aprovada inclui resultados fiéis sem ganho; redução no total usa saldo / (tokens Codex + saldo), distinta da redução sobre contexto tentado.

<!-- /memory-record -->

<!-- memory-record {"id":"rtx-falha-de-servico-sem-perda-de-telemetria","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-11-20","evidence":[{"file":"homeassistant/tools/codex_rtx_live.py","sha256":"cf5c8831103473a09a036bdc737a1e368bfb5fe75efaf7895ef7e3b615e354c1"},{"file":"nodered/tools/functions/rtx-metrics-normalize.js","sha256":"16c38def300fb3804739d3456c6d6fa34b318227207ba471e85ae34b7b2dc228"},{"file":"docs/LOCAL_AI_RTX_4070.md","sha256":"0f2e86b78c9c9860eac7bf7fe282ab8932b33c1f0d14fe35b26265f1b75ae7cb"}]} -->
## Falha de serviço distinta de ausência de telemetria RTX

O helper RTX ao vivo publica service_unavailable para uma observação recente de indisponibilidade do serviço. O estado unavailable é descartado pela normalização como ausência do transporte e geraria Sem sinal. Preserve error para falha de coleta e stale para uma verificação expirada; não substitua amostras ausentes por zeros. Consulte docs/LOCAL_AI_RTX_4070.md.

<!-- /memory-record -->

<!-- memory-record {"id":"claude-remote-control-supervision","category":"OPERATING_PROCEDURE","kind":"PROJECT_DECISION","last_verified":"2026-12-04","evidence":[{"file":"scripts/systemd/claude-remote-control.service.in","sha256":"3c87b29d198648984894ed69e08afeb6d2ab5ce5f9527322b70efde439d6cf8d"}]} -->
## Recuperação do Claude Remote Control

O systemd supervisiona o Claude Remote Control do workspace com o usuário autenticado. A unidade aguarda a montagem e a rede e retoma o processo após 30 segundos, mesmo quando ele termina com sucesso. A instalação é descrita em `docs/CHAT_CLAUDE_CODE_HA.md`.

<!-- /memory-record -->
