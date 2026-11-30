# Configuração recomendada do repositório GitHub

[Português (principal)](GITHUB_REPOSITORY_SETTINGS.md) · [English](GITHUB_REPOSITORY_SETTINGS.en.md)

A tabela registra o estado observado pela API do GitHub em 2026-08-24.
Confira as configurações atuais no GitHub antes de aplicar recomendações.

## Estado observado e recomendado

| Área | Estado observado | Estado recomendado | Motivo |
| --- | --- | --- | --- |
| Template repository | **habilitado** na auditoria anterior | revisar após publicar GPL-3.0-only | este patch não alterou a configuração remota |
| Proteção/ruleset da `main` | sem proteção e sem ruleset | criar ruleset ativo para `main` | impede force-push e deleção acidentais |
| Pull request obrigatório | não exigido | exigir para colaboradores; manter bypass explícito do proprietário se o workflow pessoal direto continuar | contribuições externas passam por revisão sem alterar o fluxo autorizado do dono |
| Check obrigatório | nenhum | exigir **Canonical public validation** após confirmar o nome exibido num PR | alinha merge com `make validate-public` |
| Histórico linear | não exigido | exigir | simplifica auditoria e restore por commit |
| Force-push/deleção | permitidos pela ausência de regra | bloquear | protege histórico e branch padrão |
| Estratégias de merge | merge commit, squash e rebase habilitados | manter **squash**; desabilitar merge commit; rebase é opcional | reduz combinações e mantém histórico coeso |
| Delete branch on merge | desabilitado | habilitar | remove branches de contribuição já integradas |
| Private vulnerability reporting | habilitado | manter | dá canal privado compatível com `SECURITY.md` |
| Actions | habilitado; todas as actions permitidas; pin por SHA não exigido na auditoria anterior | fixar workflows por SHA completo e exigir a regra no GitHub | reduz risco de supply chain |
| Permissão padrão do workflow | `contents: read`; workflow não aprova PR | manter | aplica menor privilégio |
| Dependabot alerts/security updates | habilitados | manter e usar a configuração semanal de dependências do CI abaixo | identifica vulnerabilidades nos locks |
| Secret scanning/push protection | ambos habilitados | manter; avaliar padrões não-provider e validity checks se úteis | complementa os scanners locais |
| Topics | 9 topics coerentes | manter; considerar `self-hosted`, `observability`, `disaster-recovery`, `mcp`, `home-automation` | melhora descoberta sem claims falsos |
| Description | preenchida e coerente | manter | descreve stack e caráter event-driven |
| Homepage | vazia | opcional: documentação publicada, se existir | não inventar site inexistente |
| Social preview | não verificado via API | enviar `docs/assets/github-social-preview.png` | identidade visual sintética e legível |
| Releases | tags CalVer `vAAAA.MM.N`; `.github/workflows/release.yml` publica cada tag com a seção do [changelog](CHANGELOG.md) | criar a tag num commit da `main` quando um conjunto relevante estiver validado; forks acompanham as Releases | dá aos forks um ponto estável sem cadência artificial |
| Wiki | habilitada | desabilitar | documentação versionada em `docs/` é a fonte de verdade |
| Projects | habilitado | desabilitar enquanto não houver uso público | reduz superfícies vazias |
| Discussions | desabilitado | ativar com categoria Q&A quando o proprietário se comprometer a responder dúvidas de forks; até lá, manter desligado | dá aos forks onde perguntar sem abrir issue, mas canal sem resposta atrapalha mais que ajuda |
| Issues | habilitado | manter | templates sanitizados orientam reports |

## Atualizações de dependências do CI

Os workflows fixam cada action externa pelo SHA completo de um commit do
upstream. O comentário com a versão na mesma linha permite ao Dependabot
atualizar também a referência legível. Mantenha a opção **Require actions to
be pinned to a full-length commit SHA** em Settings → Actions → General.

O [Dependabot](../.github/dependabot.yml) propõe atualizações semanais das
actions e das dependências diretas de `validation/` (minor e patch). Revise
o diff e o check **Canonical public validation** antes de aceitar. Examine em
especial as notas de release quando uma action mudar de major. A exportação
que grava o identificador de auditoria na `main` executa somente em pushes
nessa branch. O Node-RED continua responsável pela atualização das dependências de runtime por meio de
`atualizacoes_diarias`.

## Ruleset sugerido para `main`

1. Target: default branch, enforcement **Active**.
2. Bloquear deleção e force-push; exigir histórico linear.
3. Exigir pull request para participantes externos e pelo menos uma aprovação
   quando houver outro revisor disponível.
4. Exigir resolução de conversas e branch atualizada antes do merge.
5. Exigir o check `Canonical public validation` sem aceitar status antigo.
6. Se o proprietário mantiver push direto, configurar bypass apenas para ele,
   nunca para GitHub Apps genéricos ou todos os administradores.

O bypass é uma decisão operacional explícita, não uma alegação de que a branch
está integralmente protegida. O CI roda em todo push na `main` e em todo pull
request (sobre o resultado do merge); um branch sem PR só é validado pelo
`pre-push` local ou por execução manual (`workflow_dispatch`).

## Template versus fork

O proprietário escolheu [GPL-3.0-only](LICENSING_DECISION.pt-BR.md) para o
trabalho original. O controle **Use this template** foi observado habilitado;
este patch não verificou nem alterou a configuração remota.

Um **fork** é apropriado para propor mudanças de volta ao repositório. Preserve
exemplos sintéticos, trabalhe em branch e abra PR conforme
[CONTRIBUTING](../CONTRIBUTING.md). Se usar o template, valide o caminho sem
inserir dados reais:

```bash
git clone URL_DO_NOVO_REPOSITORIO smart-home
cd smart-home
make bootstrap-test
make validate-public
make demo
make demo-test
```

`make bootstrap` é o próximo passo deliberado: cria somente templates privados
ausentes e nunca torna o clone uma réplica da residência original.

## Checklist manual na interface

- [ ] Revisar a configuração de **Template repository** após publicar a licença.
- [ ] Settings → Rules → criar e ativar o ruleset acima.
- [ ] Settings → General → ajustar merge e **Automatically delete head branches**.
- [ ] Settings → Security → manter private vulnerability reporting, Dependabot
  alerts/security updates, secret scanning e push protection habilitados.
- [ ] Settings → Actions → General → conferir exigência de SHA completo e
  manter permissões de workflow somente leitura.
- [ ] About → enviar o social preview, revisar topics, descrição e homepage.
- [ ] Desabilitar Wiki/Projects se continuarem sem uso; decidir sobre Discussions (acima).
- [ ] Para publicar uma versão: na `main`, mova as entradas de *Não lançado*
  do [changelog](CHANGELOG.md) para uma seção `vAAAA.MM.N` e envie essa tag
  (ou crie a Release com essa tag nova na interface do GitHub); o workflow de
  release preenche as notas a partir do changelog.
- [ ] Manter algumas issues abertas com o rótulo `good first issue`, cada uma com escopo, arquivos e como validar.

Não habilite um required check antes de ele aparecer num pull request, pois um
nome incorreto pode bloquear todos os merges.
