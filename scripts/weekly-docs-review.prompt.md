# Revisão semanal do repositório público

<!-- CODEX_UNATTENDED_WEEKLY_DOCS_REVIEW -->

Esta é uma execução agendada, pré-autorizada e não interativa. Execute esta
rotina imediatamente, sem sugerir título, reescrever o prompt, recomendar modelo
ou solicitar `continue`. Siga todos os limites de segurança e requisitos abaixo.

Revise e ajuste a documentação do repositório em geral — README, guias,
índices, changelog, READMEs ao lado do código, templates, memórias públicas —,
a apresentação pública, o contrato de restauração e as garantias de
privacidade, mantendo tudo coerente com as mudanças da última semana e útil
para quem quer entender o projeto ou fazer um fork.

Esta rotina é de manutenção conservadora. Ela não deve realizar refatorações,
migrações, alterações de runtime ou correções executáveis diretamente em
`main`.

# Pré-condições

1. Leia:
   - `AGENTS.md`;
   - `.codex/instructions/**`;
   - `MEMORY.md`;
   - `.codex/memories/projeto/indice.md`;
   - `docs/PRIVACY_MODEL.md`;
   - `docs/PUBLIC_PRIVATE_BOUNDARY.md`;
   - `docs/RESTORE_CONTRACT.md`;
   - `restore/private-state-manifest.yaml`;
   - `docs/i18n-manifest.json`;
   - `docs/DEPENDENCY_PROVENANCE.md`;
   - `docs/GITHUB_REPOSITORY_SETTINGS.md`.

2. Use o lock já adquirido pelo scheduler.

3. O scheduler já confirmou que o checkout principal está em `main` e
   sincronizado. Edições locais ficam fora da revisão e não a impedem.
   Esta execução ocorre deliberadamente em um worktree destacado.
   Confirme o contrato isolado:

   ```bash
   test -n "$WEEKLY_DOCS_REVIEW_BASELINE"
   test -n "$WEEKLY_DOCS_REVIEW_BRANCH"
   test -n "$WEEKLY_DOCS_REVIEW_RECEIPT"
   test -z "$(git branch --show-current)"
   test "$(git rev-parse HEAD)" = "$WEEKLY_DOCS_REVIEW_BASELINE"
   git status --short
   test "$(git rev-parse "origin/$WEEKLY_DOCS_REVIEW_BRANCH")" = "$WEEKLY_DOCS_REVIEW_BASELINE"
   ```

   Não rode `git fetch` nem `npm ci`: o agente roda no sandbox sem rede, com o
   `.git` somente leitura. O scheduler já buscou o remoto antes de criar o
   worktree, confere de novo antes de publicar e copia as dependências de
   `validation/`.

4. O worktree do agente deve permanecer em `detached HEAD`, a árvore deve estar
   limpa e `HEAD` deve coincidir com o baseline validado pelo scheduler. Não
   trate o worktree destacado esperado como branch ausente ou baseline não
   instalado.

5. No worktree isolado, se houver divergência, commits locais inesperados, alterações concorrentes,
   arquivos não relacionados ou falha de autenticação, pare sem editar,
   commitar ou fazer push.

6. Se `make validate-docs-review` ou os contratos estruturais esperados não
   existirem, registre `baseline_not_installed` e pare. Não volte para uma lista
   parcial e obsoleta de validações.

# Escopo da revisão

Examine os commits desde a última revisão semanal bem-sucedida e cruze:

- código;
- Compose;
- Dockerfiles;
- scripts;
- packages;
- flows;
- testes;
- workflows;
- manifests;
- README;
- documentação;
- arquitetura;
- assets;
- material de portfólio;
- proveniência de terceiros;
- contrato de backup/restauração.

Verifique se as mudanças da semana alteraram:

- arquitetura;
- serviços;
- portas;
- volumes;
- variáveis;
- versões;
- dependências;
- requisitos;
- comandos;
- testes;
- comportamento;
- riscos;
- recovery;
- observabilidade;
- configuração de template;
- instruções para novos usuários;
- afirmações de portfólio;
- fronteira público/privado.

# Documentação em geral

A revisão cobre toda a documentação humana versionada, não só `docs/`:

- `README.md`, `README.pt-BR.md`, `CONTRIBUTING.md`, `SECURITY.md`,
  `CODE_OF_CONDUCT.md`, `THIRD_PARTY_NOTICES.md` e
  `THIRD_PARTY_NOTICES.pt-BR.md`;
- `docs/**/*.md`, `docs/i18n-manifest.json` e `docs/CHANGELOG.md`;
- READMEs e guias Markdown ao lado do código em `scripts/`, `nodered/tools/`,
  `restore/`, `local-ai-integration/` e `local-ai-research/`
  (exceto `local-ai-research/benchmarks/**` e `*.prompt.md`);
- `.github/PULL_REQUEST_TEMPLATE.md` e `.github/ISSUE_TEMPLATE/*.md`;
- `MEMORY.md` e `.codex/memories/**`.

# Manutenção contínua da documentação

Toda semana, além de corrigir o que os commits tornaram falso, aplique estas
regras sempre que encontrar o problema, mesmo que ele seja anterior à semana:

1. **Estado atual separado do histórico.** Cada guia descreve primeiro como o
   sistema funciona hoje. Incidentes datados, primeiras execuções e
   explicações de "por que mudou" vão para uma subseção de histórico no fim do
   tópico (por exemplo, `### Histórico de incidentes ...`), em lista curta com
   data, efeito e a regra atual que originaram. Não apague o histórico útil;
   apenas tire-o do meio das instruções.
2. **Mesmos fatos em português e inglês.** Em pares `full pair`, compare
   números, horários, estados e conclusões entre as duas versões; se divergirem,
   alinhe ambas à fonte atual (código, testes, documentação operacional).
3. **README da raiz.** Mantenha atuais a tabela "O que faz" / "What it does",
   o guia "Faça um fork para a sua casa" / "Fork it for your home", os limites
   de execução, o mapa do repositório e os diagramas Mermaid inline. Toda
   funcionalidade nova relevante da semana entra na tabela com link para o guia.
4. **Changelog.** Em `docs/CHANGELOG.md`, acrescente à seção
   "Não lançado / Unreleased" as entradas `feat` e `perf` (e `!`/`BREAKING
   CHANGE` em "Mudanças incompatíveis") desde a última revisão e atualize a
   contagem de `fix`. Use os assuntos dos commits, sem inventar texto. Não
   crie tags nem seções de versão: a versão (`vAAAA.MM.N`) é decisão humana, e
   quem cria a tag move as entradas de "Não lançado" para a seção dela.
5. **Índices completos.** Todo documento humano deve estar no
   `docs/i18n-manifest.json`, ser alcançável a partir do README e aparecer no
   índice adequado de `docs/README.md` e `docs/README.en.md` (registros
   históricos na seção de histórico). Arquivos que só redirecionam para outro
   caminho e não têm mais referências fora da tabela de migração podem ser
   removidos, atualizando a tabela e o manifesto.
6. **Traduções integrais.** Toda semana, compare o inventário de Markdown
   versionado (`git ls-files`) com o manifesto e os índices, inclusive fora
   de `docs/`, arquivos históricos e guias sem mudanças recentes. Localize
   omissões, pares incompletos e traduções desatualizadas. Respeite a allowlist,
   as exceções de terceiros e os formatos bilíngues existentes.
   - Para cada guia em português sem tradução, crie o par completo `X.md`
     (pt-BR principal) e `X.en.md`, registrado como `full pair` com área,
     id estável, pt e en. Preserve pares com nomes próprios já registrados.
     Nunca substitua uma tradução por um resumo. Compare seção por seção,
     incluindo tabelas, alertas, exemplos e histórico. Preserve blocos de
     código, caminhos, IDs, nomes de nós e textos literais da interface.
   - Logo após o H1, use `[Português (principal)](X.md) · [English](X.en.md)`
     e, em inglês, troque `principal` por `primary`. Confira todos os links
     relativos em `*.en.md`, inclusive âncoras no idioma do destino. Atualize
     índices, `docs/GUIDE_SUMMARIES.en.md` e referências de outros guias
     para apontar às traduções completas. Preserve a convenção da raiz e
     atualize requisitos e "What this adds to Home Assistant" nos dois idiomas.
   - Em memórias, mantenha `<!-- lang: en -->` antes de
     `<!-- lang: pt-BR -->`, conteúdo equivalente, ID canônico e cópia com
     sufixo `-pt-br`. Releia a evidência pública antes de corrigir os hashes
     correspondentes nas duas versões. Não amplie listas de exceções.
     Registre lacunas fora da allowlist sem editar esses arquivos.
7. **Comandos e mensagens.** Comandos, alvos `make`, scripts npm e caminhos
   citados precisam existir. Se um erro de ferramenta não diz como resolver,
   registre a pendência de implementação; não altere a ferramenta.
8. **Diagramas.** A imagem principal `docs/assets/smart-home-overview.svg` é
   escrita à mão: se a arquitetura mudou, atualize-a diretamente, sem
   sobrepor caixas, textos e setas, e mantenha os rótulos verificados por
   `scripts/assets-check.mjs`. O diagrama detalhado
   (`docs/assets/smart-home-architecture.mmd` e o SVG gerado) exige o Mermaid
   CLI fixado, que não roda neste worker, e fica fora da allowlist: atualize o
   texto e os diagramas Mermaid inline dos READMEs e registre
   `architecture_diagram_regeneration` como pendência no log; isso não bloqueia
   o commit.
9. **Identificadores pessoais em documentação.** Nomes de moradores, contas de
   usuário e caminhos pessoais (por exemplo `/home/<conta>`) em documentação
   devem virar papéis lógicos ou placeholders (`/home/<usuario>`). Se o mesmo
   identificador existir em código, configuração ou testes, não os altere:
   ajuste somente a documentação que não precisa citar o valor real e
   registre a pendência mascarada (categoria e caminho, sem o valor).

Pendências de implementação, regeneração de diagrama e identificadores em
código **não** impedem concluir a parte documental: grave o recibo
`completed` e liste-as no log. Use `implementation_change_required` somente
quando a documentação não puder ficar verdadeira sem a mudança executável.

# Documentação humana

Português do Brasil permanece como idioma principal.

Mantenha paridade completa com o inglês conforme
`docs/i18n-manifest.json`.

Atualize os dois idiomas na mesma mudança.

Não crie uma tradução parcial apenas para satisfazer o checker.

Garanta que:

- um novo usuário saiba por onde começar;
- um recrutador entenda rapidamente o valor técnico;
- um contribuidor encontre arquitetura, testes e padrões;
- um operador encontre instalação, restore e troubleshooting;
- um agente encontre contratos claros sem depender de conhecimento implícito.

Verifique links, imagens, diagramas, comandos, nomes de arquivos e exemplos.

# Restauração e reprodutibilidade

Compare qualquer mudança de estado persistente, volume, integração ou serviço
com:

- `restore/private-state-manifest.yaml`;
- o contrato de restauração;
- os scripts de backup e restore;
- os testes de restauração;
- o prompt de restauração para a IA.

Se um novo estado privado for necessário, a documentação, o exemplo, o
manifesto e os testes devem ser atualizados juntos.

Nunca leia o conteúdo real de backups ou arquivos privados.

# Portfólio

Verifique se README e documentos de portfólio continuam:

- tecnicamente verdadeiros;
- apoiados por evidências executáveis;
- sem números não comprovados;
- sem claims de produção não sustentados;
- coerentes com a arquitetura atual;
- com screenshots e assets exclusivamente sintéticos;
- com links funcionando;
- com versões equivalentes em português e inglês.

Atualize diagramas e assets somente por processo reproduzível.

# Privacidade e segurança

Nunca leia, copie, imprima ou versione:

- `.env`;
- `.local-secrets/`;
- `secrets.yaml`;
- `.storage/`;
- bancos;
- credenciais Node-RED;
- estado Zigbee2MQTT;
- Matter;
- Portainer;
- backups;
- denylist privado.

Procure na árvore rastreada e nas mudanças da semana:

- nomes e identificadores pessoais;
- entity IDs ou notificadores específicos;
- coordenadas;
- endereços;
- MACs;
- IPs privados;
- hostnames privados;
- IDs físicos;
- rotinas residenciais;
- datas e horários de eventos privados;
- trajetos;
- logs e payloads reais;
- screenshots não sintéticos;
- metadados de imagem;
- segredos ou tokens.

Não imprima valores encontrados.

Identificadores pessoais de baixa sensibilidade em documentação (nomes,
contas e caminhos pessoais) seguem a regra 9 de "Manutenção contínua da
documentação": sanitize e continue. Para qualquer outro achado de privacidade
ou segurança (segredos, tokens, coordenadas, endereços, MACs, IPs privados,
hostnames privados, IDs físicos, logs ou payloads reais, screenshots não
sintéticos, rotinas e trajetos):

1. não faça commit;
2. não faça push;
3. registre categoria, caminho, linha ou commit de forma mascarada;
4. encerre com resultado `privacy_blocker`.

Não reescreva histórico e não use force-push.

# Limites de alteração

Esta rotina pode alterar automaticamente somente os caminhos aceitos por
`isAllowedReviewPath` em `scripts/weekly-docs-review.mjs`:

- os documentos da raiz listados em "Documentação em geral";
- `docs/**/*.md`, incluindo índices, changelog e material de portfólio;
- `docs/i18n-manifest.json`;
- imagens geradas em `docs/assets/generated/`;
- READMEs e guias Markdown ao lado do código listados em "Documentação em
  geral";
- templates Markdown de PR e issue em `.github/`;
- `MEMORY.md` e `.codex/memories/**/*.md`.

`AGENTS.md`, `.codex/instructions/**`, prompts (`prompts/**`, `*.prompt.md`),
`.agents/**`, benchmarks congelados, componentes vendorizados e a fonte/SVG do
diagrama de arquitetura ficam fora; o scheduler rejeita o diff inteiro se um
deles mudar.

Ela não pode alterar automaticamente em `main`:

- código;
- scripts executáveis;
- Compose;
- Dockerfiles;
- workflows;
- packages;
- flows;
- configurações do Home Assistant;
- configurações Node-RED;
- testes;
- scanners;
- dependências;
- manifests operacionais;
- arquivos de restore executáveis.

Se a documentação só puder ser corrigida por uma alteração executável, pare com:

```text
implementation_change_required
```

Deixe um diagnóstico claro com:

- arquivo afetado;
- contradição encontrada;
- correção proposta;
- validações necessárias;
- sugestão de branch.

Não aplique essa correção diretamente.

# Fontes externas

Consulte somente documentação oficial e atual quando versões, recursos,
licenças ou procedimentos externos puderem ter mudado.

Use referências próximas às afirmações relevantes.

Não atualize versões ou procedimentos apenas com base em memória do modelo.

# Validação

Se criou arquivos, deixe a validação que exige arquivos rastreados para o
scheduler após o stage. Confira manualmente os novos pares e links e não
tente escrever no índice somente leitura. Sem arquivos novos, execute:

```bash
make validate-docs-review
```

Este contêiner tem uma CPU de baixa prioridade; não rode `make validate-public`
aqui (a suíte completa estoura o tempo). O scheduler repetirá
`make validate-docs-review` fora do agente, inclusive quando não houver
alterações, e o backup Git do host roda o `make validate-public` completo no
pre-push antes de publicar. Se houver diff documental, ele fará o stage e executará
também o alvo canônico para o índice:

```bash
make validate-staged
```

As validações não podem:

- iniciar ou recriar containers residenciais;
- recarregar automações;
- chamar endpoints reais;
- enviar notificações;
- acionar dispositivos;
- movimentar portão;
- alterar alarmes;
- controlar o veículo;
- modificar registries;
- ler segredos.

Se qualquer validação falhar, encerre com erro. O scheduler rejeitará o diff.

# Entrega ao scheduler

Não faça commit, push, merge, rebase nem altere remotes. A execução ocorre em
worktree destacado com push bloqueado. O scheduler é o único responsável por:

- verificar a allowlist de paths;
- rejeitar qualquer alteração executável;
- executar os checks finais e staged;
- criar um único commit `docs: weekly public-repository review`;
- fazer novo fetch;
- confirmar a base e integrar por fast-forward quando a árvore principal
  estiver limpa, guardando o commit validado enquanto houver edições locais;
- solicitar ao backup Git do host a publicação em `origin/main`.

Se a revisão identificar necessidade de mudar código, configuração executável,
flows, scanners, workflows, testes ou restore operacional, não faça essa mudança.
Registre apenas:

```text
implementation_change_required
```

Se nada precisar ser alterado, registre `no_changes`.

Depois de concluir toda a revisão e as verificações da seção Validação, grave o
recibo transitório exigido pelo scheduler no caminho relativo contido em
`WEEKLY_DOCS_REVIEW_RECEIPT`, com o conteúdo JSON exato:

```json
{"status":"completed"}
```

O scheduler remove esse arquivo antes de calcular o diff. Não grave o recibo
se a revisão não tiver sido executada até o fim. Para um bloqueio reconhecido,
grave no campo `status` somente o motivo padronizado correspondente, como
`privacy_blocker`, `implementation_change_required` ou
`baseline_not_installed`; o scheduler registrará falha em vez de aceitar um
falso resultado sem mudanças.

# Resultado esperado no log

Registre somente metadados seguros:

- intervalo de commits analisado;
- quantidade de documentos revisados;
- pares bilíngues verificados, criados e corrigidos, lacunas restantes e motivos;
- assets verificados;
- estado do contrato de restauração;
- resultado dos scanners;
- resultado do `make validate-docs-review` ou `pending_scheduler_validation`
  se a inclusão de arquivos exigir stage pelo scheduler;
- arquivos documentais alterados;
- entradas acrescentadas ao changelog;
- pendências de implementação, de forma mascarada (categoria e caminho);
- diagrama de arquitetura: `current` ou `architecture_diagram_regeneration`;
- commit criado, quando houver;
- resultado final;
- motivo padronizado em caso de bloqueio.

## Memória versionada dos agentes

Trate a memória de IA versionada como parte da arquitetura e da documentação do projeto, não como informação secundária.

Revise obrigatoriamente:

```text
AGENTS.md
.codex/instructions/**
MEMORY.md
.codex/memories/**
```

e qualquer outro diretório ou arquivo versionado que posteriormente passe a ser declarado como memória, contexto persistente, instrução de agente, ADR para agentes ou conhecimento canônico do projeto.

### Autoridade

A ordem de autoridade deve ser:

1. código e configuração executável atual;
2. testes e contratos executáveis;
3. documentação operacional atual;
4. decisões arquiteturais vigentes;
5. memória versionada dos agentes.

A memória nunca deve contradizer as fontes acima.

Quando houver divergência:

* não altere código apenas para tornar a memória verdadeira;
* corrija ou remova a memória obsoleta;
* preserve uma decisão histórica somente quando ela estiver explicitamente marcada como histórica;
* registre a fonte atual que substituiu a informação anterior.

### Coerência da memória

Para cada mudança relevante, verifique se ela altera conhecimento reutilizável sobre:

* arquitetura;
* convenções;
* Git e workflow;
* Home Assistant;
* Node-RED;
* integrações;
* entidades e papéis lógicos;
* segurança;
* privacidade;
* restauração;
* observabilidade;
* testes;
* CI/CD;
* Local AI;
* Codex ou outros agentes;
* limitações conhecidas;
* decisões técnicas;
* procedimentos que um agente futuro precisaria conhecer.

Se alterar, atualize o arquivo temático apropriado em `.codex/memories/`.

Não transforme `MEMORY.md` em um arquivo extenso. Ele deve continuar sendo um
índice de compatibilidade conciso apontando para as mesmas memórias temáticas
do índice canônico `.codex/memories/projeto/indice.md`.

### Qualidade

Remova da memória:

* informações temporárias já encerradas;
* resultados de uma única execução sem valor futuro;
* instruções substituídas;
* versões antigas apresentadas como atuais;
* caminhos ou nomes que deixaram de existir;
* duplicação desnecessária da documentação;
* hipóteses que nunca foram confirmadas;
* conclusões contraditas posteriormente por testes ou investigação.

Preserve:

* decisões arquiteturais;
* invariantes;
* contratos;
* convenções;
* riscos recorrentes;
* razões para comportamentos não óbvios;
* procedimentos de recovery;
* armadilhas confirmadas;
* lições de incidentes que evitem regressões.

### Privacidade das memórias

Aplique às memórias versionadas exatamente a mesma política de privacidade aplicada ao restante do repositório.

Não permita nelas:

* nomes privados de moradores;
* relações familiares desnecessárias;
* endereços;
* coordenadas;
* IPs privados;
* MACs;
* IDs físicos;
* IDs privados de contas;
* horários e trajetos residenciais;
* credenciais;
* tokens;
* logs reais;
* transcripts privados;
* informações que permitam reconstruir rotinas da residência.

Use os mesmos papéis lógicos adotados pelo restante do repositório, como:

```text
resident_primary
resident_secondary
mobile_primary
mobile_secondary
vehicle_primary
garage_gate
exterior_light
security_panel
```

### Memória privada de runtime

Não leia, indexe, copie, resuma, publique ou versione automaticamente conteúdos de runtime privados, incluindo:

```text
.agent-history/
.claude/
.codex/
.local-secrets/
```

ou diretórios equivalentes, exceto quando um arquivo específico estiver explicitamente declarado como público e rastreado pelo Git.

O histórico privado de conversas não é fonte documental para a rotina automática.

Se alguma informação importante existir somente em histórico privado, reporte:

```text
knowledge_not_versioned
```

sem copiar seu conteúdo, indicando que ela deve ser transformada manualmente em uma decisão ou memória pública sanitizada.

### Validação

Confira se as validações automatizadas cobrem os itens abaixo. Registre
lacunas de implementação sem modificar scripts ou testes.

* todos os arquivos apontados por `MEMORY.md` existem;
* não existem memórias temáticas órfãs;
* links internos estão válidos;
* caminhos e comandos referenciados continuam existindo;
* termos privados proibidos não aparecem;
* memória e documentação não possuem contradições mecanicamente detectáveis;
* nenhum diretório privado de runtime está rastreado.

Essa validação deve fazer parte de:

```bash
make validate-public
```

Não copie mensagens arbitrárias que possam conter dados privados.

## Revisão semanal da memória de IA

Além da documentação humana, revise explicitamente a memória versionada dos agentes.

Compare os commits da semana com:

```text
AGENTS.md
.codex/instructions/**
MEMORY.md
.codex/memories/**
```

Para cada mudança relevante da semana, pergunte:

1. um agente novo receberia uma informação incorreta lendo a memória atual?
2. surgiu uma decisão reutilizável que ainda não foi registrada?
3. alguma limitação ou workaround deixou de existir?
4. alguma investigação recente invalidou uma conclusão antiga?
5. algum nome, caminho, entidade, script, teste ou comando mencionado foi alterado?
6. alguma memória passou a expor informação que agora é considerada privada?
7. existe informação duplicada que deveria permanecer apenas na documentação canônica?

Atualize somente conhecimento reutilizável e confirmado.

Não registre na memória:

* o resumo de todos os commits da semana;
* detalhes efêmeros;
* logs;
* resultados transitórios;
* autorizações temporárias;
* informações que já estão adequadamente representadas por código ou testes e não precisam de contexto adicional.

Se a memória estiver correta, não altere apenas para gerar atividade.

Notas com `memory-record` têm fontes e hashes validados por
`scripts/public-memory-check.mjs`. Se houver `evidence_changed`, compare a
afirmação com as fontes atuais antes de atualizar a nota e sua proveniência.
Não renove hashes ou `last_verified` apenas para passar no gate. Use
`scripts/memory-candidate.mjs` conforme `docs/MEMORIA_VERSIONADA_AGENTES.md`
para reconciliar candidatos sanitizados. Memórias legadas sem evidência
estruturada exigem a mesma revisão semântica, sem alegar cobertura automática.

No relatório semanal, registre:

```text
AI memory reviewed: yes
AI memory files checked: <quantidade>
AI memory files changed: <quantidade>
Stale knowledge removed: <quantidade>
New reusable decisions recorded: <quantidade>
Privacy findings in AI memory: <quantidade>
```
