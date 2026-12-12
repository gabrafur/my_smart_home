# Contribuindo / Contributing

Este repositório documenta uma plataforma real, mas publica apenas código,
configuração e exemplos sanitizados. Contribuições são bem-vindas quando
preservam essa fronteira. / This repository documents a real platform while
publishing only sanitized code, configuration, and examples. Contributions
are welcome when they preserve that boundary.

## Antes de começar / Before you start

- O trabalho original do projeto está sob [GPL-3.0-only](LICENSE). Preserve
  avisos e licenças de terceiros; não atribua a si ou ao projeto direitos sobre
  código upstream.
- Para contribuir aqui, faça um **fork**, crie uma branch curta e envie um
  pull request. Esse é o fluxo de contribuição ao projeto, não uma condição da
  licença. O mantenedor pode continuar fazendo alterações próprias diretamente
  na `main`; isso não muda o fluxo externo.
- Original project work is under [GPL-3.0-only](LICENSE). Preserve third-party
  licenses, notices, and authorship. Fork this repository, create a focused
  branch, and open a pull request to contribute back. This is the contribution
  workflow, not a license requirement.
- Para adaptar o projeto à sua própria casa (sem contribuir de volta), siga
  [Faça um fork para a sua casa](README.pt-BR.md#faça-um-fork-para-a-sua-casa).
  To adapt the project to your own home without contributing back, follow
  [Fork it for your home](README.md#fork-it-for-your-home).
- Comece pela [discussão bilíngue de primeira contribuição](https://github.com/gabrafur/my_smart_home/discussions/22)
  e pela [lista de tarefas para iniciantes](https://github.com/gabrafur/my_smart_home/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
  Start with the [bilingual first-contribution discussion](https://github.com/gabrafur/my_smart_home/discussions/22)
  and the [good first issues](https://github.com/gabrafur/my_smart_home/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
- Nunca envie credenciais, IPs privados, coordenadas, MACs, nomes de moradores,
  identificadores físicos, logs ou estado real de dispositivos. / Never submit
  credentials, private addresses, coordinates, MACs, resident names, physical
  identifiers, real logs, or device state.

## Ambiente e validação / Environment and validation

Requisitos: Git, Node.js 22 ou mais recente (o Node.js 20 saiu de suporte em
abril de 2026), GNU Make, Docker Engine com Compose e Python 3.
Requirements: Git, Node.js 22 or newer (Node.js 20 reached end of life in
April 2026), GNU Make, Docker Engine with Compose, and Python 3.

```bash
git clone https://github.com/SEU_USUARIO/my_smart_home.git
cd my_smart_home
make install-git-hooks
make bootstrap-test
make validate-public
make demo-test
```

`make install-git-hooks` ativa as proteções locais de mensagem de commit e
validação obrigatória antes de push (e avisa se o SSH do remoto não tiver
keepalive: o pre-push demora e, sem ele, o push cai com SIGPIPE). `make bootstrap` cria somente templates
privados ausentes; revise o plano antes de usá-lo numa instalação. `make demo`
é sintético, em memória e sem I/O real. `make install-git-hooks` enables the
local commit-message and required pre-push validation protections (and warns
when the remote's SSH has no keepalive: pre-push is slow and, without it, the
push drops with SIGPIPE). `make
bootstrap` creates missing private templates only; review its plan before using
it for an installation. `make demo` is synthetic, in-memory, and performs no
real I/O.

## Pull request

1. Mantenha o escopo pequeno e explique o problema, a decisão e a evidência.
2. Escreva toda documentação nova em PT-BR e inglês, como par completo
   registrado em `docs/i18n-manifest.json`; regras, skills e memórias de agentes
   levam inglês primeiro e português depois no mesmo arquivo. Ao tocar um
   documento ainda só em português, traduza-o inteiro. `make validate-public`
   recusa conteúdo em um só idioma.
3. Atualize testes e documentação na mesma mudança quando alterar contratos.
4. Rode `make validate-public`, `scripts/security-scan.sh --staged` e
   `make privacy-check-staged`.
5. Marque claramente integrações opcionais, efeitos externos e passos manuais.

Keep the scope focused; explain the problem, decision, and evidence. Write
every new document in English and Portuguese as a full pair registered in
`docs/i18n-manifest.json`; agent rules, skills and memories carry English first
and Portuguese after in the same file. When touching a document that is still
Portuguese-only, translate it whole; `make validate-public` refuses content in a
single language. Change tests and docs with their contracts, run
the checks above, and label optional integrations, external effects, and human
approval boundaries.

## Mensagens de commit / Commit messages

Use Conventional Commits em inglês, no formato
`<tipo>[(escopo-opcional)][!]: <descrição imperativa>`. O assunto deve começar
com palavra minúscula, ter no máximo 72 caracteres e não terminar com
pontuação. Os tipos aceitos são `feat`, `fix`, `docs`, `test`, `refactor`,
`chore`, `ci`, `build`, `perf` e `revert`. Use escopo minúsculo apenas quando
ele esclarecer o subsistema. Exemplo: `fix: make Codex card loading
deterministic`.

Use English Conventional Commits in the form
`<type>[(optional-scope)][!]: <imperative description>`. Start the subject with
a lowercase word, keep it to 72 characters or fewer, and omit trailing
punctuation. The accepted types are `feat`, `fix`, `docs`, `test`, `refactor`,
`chore`, `ci`, `build`, `perf`, and `revert`. Add a lowercase scope only when
it clarifies the affected subsystem. Example: `fix: make Codex card loading
deterministic`.

Valide uma mensagem antes do commit com / Validate a message before committing
with:

```bash
make install-git-hooks
node scripts/commit-message-check.mjs --subject 'fix: describe the correction'
```

Consulte [a convenção completa](docs/CONVENCAO_COMMITS.md) para tipos, escopos,
breaking changes e exemplos. See [the complete convention](docs/COMMIT_CONVENTION.en.md)
for types, scopes, breaking changes, and examples.

Ao participar, você concorda com o [Código de Conduta](CODE_OF_CONDUCT.md).
Security findings follow [SECURITY.md](SECURITY.md), never a public issue.
