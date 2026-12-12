# Unattended weekly documentation review exception / Exceção de revisão documental semanal sem supervisão

<!-- lang: en -->

The versioned prompt `scripts/weekly-docs-review.prompt.md` contains the exact
marker `CODEX_UNATTENDED_WEEKLY_DOCS_REVIEW`. When it appears in the first
request, it is a pre-authorized non-interactive invocation of
`scripts/weekly-docs-review.mjs`: run the prompt and record the result without
interaction. Interactive requests also start immediately, but they do not
inherit any other authorization specific to this weekly review.

<!-- lang: pt-BR -->

O prompt versionado `scripts/weekly-docs-review.prompt.md` contém o marcador
exato `CODEX_UNATTENDED_WEEKLY_DOCS_REVIEW`. Quando ele aparecer na primeira
solicitação, é uma invocação não interativa pré-autorizada de
`scripts/weekly-docs-review.mjs`: execute o prompt e registre o resultado sem
interação. Solicitações interativas também começam imediatamente, mas não
herdam outras autorizações específicas dessa revisão semanal.
