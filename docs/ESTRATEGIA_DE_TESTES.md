# Estratégia de testes

[Português (principal)](ESTRATEGIA_DE_TESTES.md) · [English](TESTING_STRATEGY.en.md)

## Autoridade e níveis

`make validate-public` é a única verificação pública completa. O Makefile pode
delegar para alvos menores, usados para diagnóstico, mas CI, documentação e
scheduler não mantêm uma segunda lista de cobertura.

As provas nativas de proteção de processos executam em Linux, sem root, e
compilam o fixture C com `cc`, C11 e ligação estática. O host de validação
precisa de compilador e headers/bibliotecas estáticas correspondentes (em
Debian, `gcc` e `libc6-dev`). Um binário pré-compilado só é aceito quando seus
hashes e o hash da fonte forem fornecidos explicitamente pelo ambiente do
teste. A ausência dessa dependência falha a validação; não deve ser mascarada
com skip, remoção do teste ou aprovação da atualização sem publicação.

| Nível | Objetivo | Execução |
| --- | --- | --- |
| Unitário | Funções puras, parsing e regras de falha segura | Node Test Runner e `unittest` |
| Estático | JSON, YAML, shell, Compose, links, assets e sintaxe | checkers rastreados pelo Git |
| Contrato | Manifests, módulos, bindings, memória, privacidade e segurança | schemas e scanners fail-closed |
| Home Assistant | Dashboards, formatação pt-BR, histórico RTX e estimativa do veículo | descoberta por `unittest`, sem carregar runtime residencial |
| Integração sintética | Flows e bridge com dados temporários | agregadores Node-RED e bridge |
| Restore/bootstrap/demo | Recovery, clone novo e cenário lógico | diretórios temporários, sem estado residencial |

## Descoberta e categorias

`npm --prefix nodered run test:all` descobre todo `nodered/tools/test-*.mjs`.
Somente o próprio agregador é excluído. O teste de runtime usa um container
Node-RED temporário, isolado, com flow sintético e sem volumes, credenciais ou
rede da residência. `npm --prefix ia-bridge test` usa a descoberta recursiva do
Node Test Runner para todos os `*.test.js` pertinentes.

A [prévia isolada de prova MQTT](../nodered/tools/previews/zigbee-mqtt-proof/LEIA-ME.md)
exercita a entrega viva e retida do estado Zigbee pelo nó MQTT do Node-RED.
O laboratório manual usa dados sintéticos e registra os alertas em dry-run.

Os testes Node.js de `scripts/` são descobertos recursivamente por
`scripts/test-all.mjs`. Restore, bootstrap e demo são categorias explícitas e
rodam pelos alvos `make restore-test`, `make bootstrap-test` e `make demo-test`.
Os testes públicos independentes de Local AI usam descoberta `test_*.py`.
Os testes em `homeassistant/tests/` usam a mesma descoberta e carregam somente
stubs determinísticos mínimos quando exercitam a integração vendorizada.

## Ciclo curto de desenvolvimento

Use Node 22 e Python 3.13 no PC isolado. Reutilize as dependências locais
enquanto manifestos, arquivos de versões e ambiente coincidirem. Rode
`scripts/run-resource-safe.sh node scripts/affected-tests.mjs --quick` com
caminhos opcionais do repositório para diagnóstico. Ele seleciona documentação,
memória, grafo e disposição, traduções, testes pertinentes do HA, contrato do
backlog e testes diretamente alterados. Confira a lista selecionada. Seleção
vazia termina com código 2. Para o diff final, use `--run` uma vez sem caminhos.
O comando inclui as verificações rápidas, elimina testes duplicados, verifica
a privacidade dos arquivos alterados e confere a memória pública quando muda
uma evidência. O teste Python chamado por outro teste conta uma vez apenas
se o teste externo passar e comprovar descoberta bem-sucedida na mesma
execução, pasta, comando e ambiente. Sem essa prova, a execução direta
continua. Testes isolados ou privilegiados seguem separados. Revalide os fatos afetados antes de atualizar a evidência.
O teste da entrega conjunta usa seu executor canônico mesmo quando selecionado sozinho. Ele executa os casos próprios com arquivos temporários pertencentes ao root. A descoberta comum também rodaria casos herdados com a preparação errada.
Dispense o modo rápido se o diff final já estiver pronto. Entradas amplas, leituras indiretas e lacunas exigem verificação da área.
Execute a validação completa uma vez em cada etapa obrigatória. O publicador
aciona o hook. Se o envio for incerto, use `observe` e confira remoto e CI antes
de qualquer nova tentativa.

Antes de trabalho extenso com fluxos, rode `python3 scripts/flow_precheck.py --profile MODELO/ESFORÇO`
com os valores efetivos. Saída 2 indica perfil ausente ou incompatível.
`BatchLauncher.start_flow(name, check_pair)` seleciona o perfil Sol documentado
somente se disponível e exige sucesso da prova real dos dois papéis fornecida
pelo chamador de confiança antes de criar a thread. Sem promoção automática.
O adaptador opcional exige instalação no lançador. Confira identidades,
permissões, montagens e política atual pelo serviço protegido.

Para grafos locais acrescente `--base ARQUIVO --sha256 HASH_GRAFO_MCP` e,
opcionalmente, `--candidate ARQUIVO --rollback ARQUIVO`. Mantenha capturas
fora do Git. Confira separadamente a revisão atual. O auxiliar verifica o hash
da base, compara com origin/main local, confere ordem e escopo dos nós e roda
os validadores de grafo e disposição em cada projeção em pastas temporárias.
Se a reversão informada divergir da projeção do motor versionado, testa também
essa projeção e termina com código 1, mesmo se o grafo informado passar.
Apenas durante a edição, `--reuse` guarda sucessos estáticos por grafo exato,
base, commits, ferramentas, pacotes e ambiente. Para a evidência final rode
sem reúso. Perfil compatível ou grafo válido não prova disponibilidade real,
recuperação correta, cobertura completa nem autorização. Confira comportamento,
nós preservados, links e efeitos contra o plano revisado antes de iniciar o prazo.

No WSL2 x64 os dois executores usam até quatro processos filhos se houver ao
menos oito CPUs, 8 GiB livres e carga de um minuto abaixo da metade do número
de CPUs. As suítes continuam em sequência. Use `VALIDATION_SERIAL=1` para
diagnóstico em série. Os outros sistemas seguem em série. Uma mudança no
agregador de testes indica o alvo obrigatório da área e evita abrir uma segunda
suíte ampla na seleção de afetados. Confira esses alvos na validação completa.
O pre-push isolado e a CI sempre executam todas as categorias. Nunca considere
uma verificação parcial como evidência completa.

## Matrizes e CI

A matriz core valida somente Home Assistant, Node-RED e Mosquitto. A matriz
full ativa todos os profiles públicos usando `.env.example`. Ambas executam
somente `docker compose ... config --quiet`; nenhum serviço residencial é
iniciado. A CI tem um check canônico, `public-validation / Canonical public
validation`, que chama somente `make validate-public`.

O hook versionado `pre-push`, ativado por `make install-git-hooks`, exige uma
árvore de trabalho limpa e executa esse mesmo alvo canônico antes de permitir
o envio do `HEAD`. Assim, o estado validado localmente corresponde ao commit
enviado, e uma falha bloqueia o push antes de chegar ao GitHub Actions.

O Git abre a conexão SSH antes de rodar o hook, e a validação completa leva
vários minutos em ambiente isolado. Sem keepalive, o remoto derruba a sessão ociosa e
o push termina com saída 141 (SIGPIPE) mesmo com a validação aprovada. O backup
do host e o `scripts/git-publication-evidence.py` já usam
`ServerAliveInterval=30`; para pushes manuais por SSH, configure-o no
`~/.ssh/config` ou com
`git config core.sshCommand 'ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=10'`.
O `make install-git-hooks` avisa quando o remoto SSH não tem keepalive.

No Raspberry, a árvore local enxerga componentes instalados que o GitHub não tem.
Em 17/11 isso deixou o CI vermelho por oito execuções com o pre-push verde.
`scripts/ci-parity-run.sh` roda o mesmo alvo (ou outro comando) com
`/usr/local/lib/raspberry-*` e `/etc/raspberry-*` ocultos num namespace de montagem
privado, com o usuário original; os módulos Node globais do Debian continuam
visíveis, porque o próprio Node e o npm do Debian dependem deles.

## Critério de conclusão e handoff

Cada tarefa deve ter um objetivo e um critério de conclusão declarado. Ao
continuar trabalho de outro executor, confirme projeto, host, branch e SHA
quando houver repositório,
escopo autorizado, estado preexistente a preservar, último resultado validado
e próximo passo. Um resumo de outra tarefa não transfere sua autorização.

Relate as camadas de evidência aplicáveis, sempre com fonte, ambiente, momento
da observação e limite:

| Camada | Prova de conclusão | Se não for verificada |
| --- | --- | --- |
| Configuração/API | Releitura do estado aplicado pela configuração ou API | Informe que só houve escrita ou preparação |
| Código | Testes direcionados e validação pública/CI, conforme o escopo | Liste os checks pendentes; CI não prova produção |
| UI | Conferência visual e da interação afetada | Declare que houve apenas releitura de configuração/API |
| Operação | Saúde e resultado de ciclo real posterior à mudança | Mantenha pendente até o ciclo agendado; não o antecipe para encerrar |

Nem toda camada se aplica a toda tarefa. Não chame uma rotina de concluída em
produção quando somente configuração ou testes foram validados. Informe as
pendências de forma explícita, inclusive quando uma confirmação depende de
acesso, autorização ou evento futuro.

Handoff mínimo: **objetivo; projeto/host; branch/SHA se houver; estado preexistente;
alteração feita; evidência por camada aplicável; pendências e autorizações;
próximo passo verificável**. Use arquivos públicos, resultados de testes/CI,
releitura de API ou estado operacional resumido como fontes. Não inclua
credenciais, eventos, calendários privados, identificadores pessoais nem
conteúdo de runtime privado no handoff ou na memória pública.

## Limites deliberados

A automação nunca testa contra a residência real: não lê secrets, não chama
endpoints domésticos, não envia notificações, não movimenta portão, não muda
alarme, não controla veículo e não inicia a stack. Testes físicos e validação
pós-deploy continuam procedimentos manuais documentados. Antes de um commit,
o índice também pode ser validado com `make validate-staged`. O escape
`--no-verify` do Git existe para recuperação excepcional e não faz parte do
fluxo normal.
