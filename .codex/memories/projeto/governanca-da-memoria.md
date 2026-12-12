<!-- lang: en -->

# Versioned memory governance

Agent memory documents architecture. Current code, configuration, tests,
operational documentation, and architecture decisions take precedence.
When they diverge, update the memory to reflect the current system.

`.codex/memories/` is the only public exception within private `.codex/`
runtime. `MEMORY.md` remains a short compatibility index, and
`.codex/memories/projeto/indice.md` is the canonical index. Every thematic file
must appear in both indexes.

Record only reusable decisions, invariants, recurring risks, recovery
procedures, and reasons for non-obvious behavior. Use logical roles such as
`resident_primary`, `mobile_primary`, `vehicle_primary`, `garage_gate`,
`exterior_light`, and `security_panel`. Keep names, private identifiers,
routines, logs, transcripts, and actual household data out of the memory.

Automatic review uses public sources. When knowledge exists only in private
history, report `knowledge_not_versioned` without reading or copying that
content.

Consult the [operating contract](../../../docs/MEMORIA_VERSIONADA_AGENTES.en.md)
and run `make validate-public` after any change to agent memory or instructions.

<!-- memory-record {"id":"captura-e-revisao-publica","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-05","evidence":[{"file":"ia-bridge/history.js","sha256":"d47565b6015beea1453baad79f8e04fea4626498c4f8fdc99a74cade2f436d02"},{"file":"scripts/ai-context-recovery.mjs","sha256":"930c83d3e6103fe86d5d83ea28c1d586615056d9a2dc14d2ea023ffdd81eabd0"},{"file":"scripts/memory-review.mjs","sha256":"0efffc8a179bc92b2e0b026d0b5bc695e93c520d3c1e5c38376d8b74321a1606"},{"file":"scripts/memory-review.test.mjs","sha256":"21d10a7039c21040dad39ccbc0aa8eab071ac4b14b99d43cf1ce4e595b0ece1c"},{"file":"docs/MEMORIA_VERSIONADA_AGENTES.md","sha256":"5e8e972a895b4cce887bcdf4deec05dffc054475b455302ef149b38cf8a3b225"}]} -->
## Capture and review between tasks

Bridge history is private and does not feed thematic memory automatically.
The restore checker verifies file availability. Use by another session needs
its own evidence. Review hooks require a checkpoint each turn when approved
and active in the client. They read no transcripts. The agent selects verified
public facts. The reconciler updates notes by ID with evidence. Notes citing
the same changed source go into one batch, validated together and written
atomically, without hand-editing markers. Claim automatic capture only after
verifying activation. Weekly review depends on a successful run, so individual
conversations may finish before it updates the memory. See
`docs/MEMORIA_VERSIONADA_AGENTES.en.md` and `docs/CODEX_PROJECT_MEMORY_AUDIT.en.md`.

`UserPromptSubmit` prepares the checkpoint and provides internal
`additionalContext` to guide review before the final answer. `Stop` only
checks the receipt from the same turn and the current fingerprint. It omits
`decision: block` and `reason` to avoid a visible chat prompt. The agent
reviews silently and surfaces real failures. Redelivery preserves the
checkpoint. Review hooks in the client when their definitions change.
Synthetic tests leave activation unverified.

Restrictions on public sources and effects in injected context apply only to
memory review. Authorized operational queries of logs, notification history,
databases, or private configuration still follow the task's applicable rules.
Keep private content out of public files. See
`docs/MEMORIA_VERSIONADA_AGENTES.en.md`.

<!-- /memory-record -->

<!-- lang: pt-BR -->

# Governança da memória versionada

A memória dos agentes é arquitetura documentada, mas nunca supera código,
configuração, testes, documentação operacional ou decisões arquiteturais
vigentes. Quando houver divergência, corrija a memória; não adapte o sistema
apenas para preservar uma anotação antiga.

`.codex/memories/` é a única exceção pública dentro do runtime privado
`.codex/`. `MEMORY.md` permanece como índice de compatibilidade conciso e
`.codex/memories/projeto/indice.md` como índice canônico. Todo arquivo temático
deve aparecer nos dois índices.

Registre somente decisões reutilizáveis, invariantes, riscos recorrentes,
procedimentos de recovery e razões para comportamentos não óbvios. Use papéis
lógicos como `resident_primary`, `mobile_primary`, `vehicle_primary`,
`garage_gate`, `exterior_light` e `security_panel`; não registre nomes,
identificadores privados, rotinas, logs, transcripts ou dados reais da
residência.

Histórico privado não é fonte da revisão automática. Quando o conhecimento só
existir nele, reporte `knowledge_not_versioned` sem ler ou copiar o conteúdo.

Consulte [o contrato operacional](../../../docs/MEMORIA_VERSIONADA_AGENTES.md)
e rode `make validate-public` depois de qualquer mudança na memória ou nas
instruções dos agentes.

<!-- memory-record {"id":"captura-e-revisao-publica-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-05","evidence":[{"file":"ia-bridge/history.js","sha256":"d47565b6015beea1453baad79f8e04fea4626498c4f8fdc99a74cade2f436d02"},{"file":"scripts/ai-context-recovery.mjs","sha256":"930c83d3e6103fe86d5d83ea28c1d586615056d9a2dc14d2ea023ffdd81eabd0"},{"file":"scripts/memory-review.mjs","sha256":"0efffc8a179bc92b2e0b026d0b5bc695e93c520d3c1e5c38376d8b74321a1606"},{"file":"scripts/memory-review.test.mjs","sha256":"21d10a7039c21040dad39ccbc0aa8eab071ac4b14b99d43cf1ce4e595b0ece1c"},{"file":"docs/MEMORIA_VERSIONADA_AGENTES.md","sha256":"5e8e972a895b4cce887bcdf4deec05dffc054475b455302ef149b38cf8a3b225"}]} -->
## Captura e revisão entre tarefas

O histórico do bridge é privado e não alimenta a memória temática por si. O checker de restore comprova disponibilidade de arquivos, não uso por outra sessão. Os hooks de revisão exigem checkpoint por turno quando aprovados e ativos no cliente; não leem transcripts. O agente seleciona fatos públicos verificados e o reconciliador atualiza notas por ID com evidência; notas que citam a mesma fonte alterada vão juntas num lote, validado numa só checagem e gravado tudo ou nada, sem editar marcadores à mão. Sem ativação comprovada, não alegue captura automática. A revisão semanal depende de execução bem-sucedida e não garante atualização após cada conversa. Consulte `docs/MEMORIA_VERSIONADA_AGENTES.md` e `docs/CODEX_PROJECT_MEMORY_AUDIT.md`.

UserPromptSubmit prepara o checkpoint e orienta a revisão antes da resposta final via additionalContext interno. Stop apenas verifica o recibo do mesmo turno e o fingerprint atual, sem decision: block ou reason que gerariam prompt visível no chat. O agente não anuncia a revisão; falhas reais continuam explícitas. Reentrega do evento preserva o checkpoint. Mudança de definição requer revisão dos hooks no cliente; testes sintéticos não comprovam ativação.

As restrições de fontes públicas e de efeitos do contexto injetado são exclusivas da revisão de memória. Elas não bloqueiam consultas operacionais autorizadas a logs, histórico de notificações, bancos de dados ou configuração privada. A tarefa segue suas demais regras, e conteúdo privado não é copiado para arquivos públicos. Consulte `docs/MEMORIA_VERSIONADA_AGENTES.md`.

<!-- /memory-record -->
