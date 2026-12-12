---
name: prompt-improver
description: Rewrite and strengthen user-supplied prompts while preserving intent, scope, and technical context. Use only when the user explicitly asks to improve, rewrite, structure, clarify, or make a prompt copy-safe for another Codex or ChatGPT conversation; do not trigger for ordinary task execution.
---

<!-- lang: en -->

# Improve the prompt

Rewrite the original request without executing it. Preserve its intent, scope,
constraints, supplied technical context, and optionality.

Clarify only what materially improves execution, such as:

- objective and expected result;
- current and desired behavior;
- investigation expectations;
- scope and constraints;
- acceptance criteria and validation;
- regression, safety, rollback, and documentation expectations;
- expected final report.

Do not invent repository structure, filenames, entity IDs, branches, APIs,
services, credentials, architecture, business rules, tools, infrastructure, or
technical requirements. Do not convert optional ideas into requirements or
arbitrarily expand the task. Correct terminology when useful without changing
meaning. Improve an already precise request lightly.

For debugging or investigation, prefer this execution flow when applicable:

1. understand the implementation and architecture;
2. confirm or reproduce the behavior;
3. trace the relevant data or execution path;
4. identify the root cause;
5. implement the smallest reliable correction;
6. validate the correction;
7. check regressions;
8. document findings and changes.

For infrastructure, Home Assistant, Node-RED, data engineering, CI/CD, Git,
integrations, networking, containers, operating systems, or production-adjacent
work, require understanding the current architecture before modification,
root-cause fixes, reuse of existing conventions, incremental and reversible
changes, preservation of existing behavior, end-to-end validation when
practical, and safer alternatives to destructive operations.

# Produce copy-safe output

Return the improved prompt inside exactly one outer fenced code block. Put the
actual Markdown source inside the fence so headings, lists, indentation, inline
code, paths, commands, URLs, and meaningful blank lines remain directly
copyable.

Do not use a blockquote as the outer container. Do not split the prompt across
multiple outer fences. Keep commentary, model recommendations, and notes outside
the fence unless they intentionally belong to the task specification.

Choose an outer fence longer than every consecutive backtick sequence inside
the prompt:

```text
outer fence length = longest internal backtick sequence + at least one
```

Prefer four backticks when the prompt contains ordinary three-backtick code
blocks; use five when it contains four consecutive backticks.

# Structure substantial engineering prompts

Use only the sections that clarify the task. Typical sections are:

- `# Objective`
- `# Context`
- `# Current Behavior`
- `# Desired Behavior`
- `# Investigation`
- `# Implementation Requirements`
- `# Validation`
- `# Regression Checks`
- `# Git / Delivery Requirements`
- `# Documentation`
- `# Final Report`

Keep simple prompts compact. Make substantial prompts detailed enough to serve
as the execution specification without reinterpretation.

<!-- lang: pt-BR -->

# Melhorar o prompt

Reescreva o pedido original sem executá-lo. Preserve sua intenção, escopo,
restrições, contexto técnico fornecido e opcionalidade.

Esclareça só o que melhora materialmente a execução, como:

- objetivo e resultado esperado;
- comportamento atual e desejado;
- expectativas de investigação;
- escopo e restrições;
- critérios de aceite e validação;
- expectativas de regressão, segurança, rollback e documentação;
- relatório final esperado.

Não invente estrutura de repositório, nomes de arquivo, IDs de entidade,
branches, APIs, serviços, credenciais, arquitetura, regras de negócio,
ferramentas, infraestrutura ou requisitos técnicos. Não transforme ideias
opcionais em requisitos nem amplie a tarefa arbitrariamente. Corrija a
terminologia quando útil, sem mudar o sentido. Melhore levemente um pedido que
já é preciso.

Para depuração ou investigação, prefira este fluxo de execução quando couber:

1. entender a implementação e a arquitetura;
2. confirmar ou reproduzir o comportamento;
3. rastrear o caminho relevante de dados ou de execução;
4. identificar a causa raiz;
5. implementar a menor correção confiável;
6. validar a correção;
7. verificar regressões;
8. documentar descobertas e mudanças.

Para infraestrutura, Home Assistant, Node-RED, engenharia de dados, CI/CD, Git,
integrações, redes, containers, sistemas operacionais ou trabalho próximo de
produção, exija entender a arquitetura atual antes de modificar, correções na
causa raiz, reuso das convenções existentes, mudanças incrementais e
reversíveis, preservação do comportamento existente, validação ponta a ponta
quando viável e alternativas mais seguras a operações destrutivas.

# Produzir saída segura para copiar

Devolva o prompt melhorado dentro de exatamente um bloco de código cercado
externo. Coloque o código-fonte Markdown real dentro da cerca para que títulos,
listas, indentação, código inline, caminhos, comandos, URLs e linhas em branco
significativas continuem copiáveis diretamente.

Não use citação (blockquote) como contêiner externo. Não divida o prompt em
várias cercas externas. Mantenha comentários, recomendações de modelo e notas
fora da cerca, a menos que pertençam de propósito à especificação da tarefa.

Escolha uma cerca externa mais longa que qualquer sequência consecutiva de
crases dentro do prompt:

```text
tamanho da cerca externa = maior sequência interna de crases + pelo menos uma
```

Prefira quatro crases quando o prompt tiver blocos de código comuns de três
crases; use cinco quando tiver quatro crases consecutivas.

# Estruturar prompts de engenharia substanciais

Use só as seções que esclarecem a tarefa. Seções típicas são:

- `# Objective`
- `# Context`
- `# Current Behavior`
- `# Desired Behavior`
- `# Investigation`
- `# Implementation Requirements`
- `# Validation`
- `# Regression Checks`
- `# Git / Delivery Requirements`
- `# Documentation`
- `# Final Report`

Mantenha prompts simples compactos. Deixe prompts substanciais detalhados o
bastante para servirem de especificação de execução sem reinterpretação.
