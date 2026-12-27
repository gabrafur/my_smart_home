# Administração geral do Node-RED

[Português (principal)](nodered-administration.md) · [English](nodered-administration.en.md)

O contrato administrativo tem implementação, validação e instalação separadas.
Publicar ou importar o código não ativa acesso: consulte `nodered_admin_read`
com `view=policy` para conhecer a concessão real. As fontes e os templates ficam
em `scripts/raspberry-mcp/nodered-admin-candidate/`, nome preservado por
compatibilidade; o perfil protegido de `observacao_host` permanece separado.

## Como chamar `nodered_admin_read`

Todos os campos são obrigatórios, inclusive os nulos; campo a mais ou a menos é
recusado com `nodered_admin_parameters_refused`. Só existem quatro `view`:
`policy`, `runtime`, `plan_diff` e `node_field` (não há `node` nem `summary`).

| `view` | `operation_id` | `node_id` / `field` | `offset` / `expected_sha256` |
| --- | --- | --- | --- |
| `policy` | `null` | `null` / `null` | `0` / `null` |
| `runtime` | `null` | `null` / `null` | página (≤ 9999); 1ª página `0`/`null`, seguintes com `next_offset` e o SHA do snapshot |
| `plan_diff` | ID exato da operação | `null` / `null` | 1ª página `0`/`null`; seguintes com o SHA do plano |
| `node_field` | `null` | ID do nó / nome do campo | 1ª página `0`/`null`; seguintes com o SHA do nó |

```json
{"host":"raspberry","view":"policy","operation_id":null,"node_id":null,"field":null,"offset":0,"expected_sha256":null}
```

Consulte a política e o ambiente ativo separadamente. Se o ambiente devolver
`metadata_closed_response_required`, confira o contrato da resposta de
metadados. Releia a revisão ativa antes de assumir que uma recusa antiga
continua valendo.

### Antes de preparar o plano

O motor versionado limita o pedido e a diferença resultante separadamente
a 128 entradas e 1 MiB cada. A política selada seleciona 900 ou 3600 segundos para novos planos e reversões.
Uma troca de política invalida planos anteriores. As provas e os desafios pessoais
mantêm prazos próprios mais curtos e a margem de execução de 90 segundos. Antes de
iniciar o prazo, confira a política instalada, a diferença incluindo conexões
e grupos e a disponibilidade do produtor independente de provas. Para mudanças
acopladas, use os recibos originais dos executores nos testes, incluindo
duplicações e adiamentos. Se precisar de vários planos, preserve um único
produtor em cada etapa. Renove a base e a prova após cada alteração. Mantenha
candidatos sem aprovação fora das pastas carregadas pela casa.

## Capacidade e autoridade

A implementação oferece um contrato administrativo único para os fluxos do mesmo
Node-RED: leitura, criação, edição, desativação recuperável, validação, deploy e
reversão. Não exige criar outro contrato de componente para cada função.
A administração pode ser feita por qualquer cliente autorizado; o nome Eva não
é uma identidade de segurança nem uma dependência de modelo.

O acesso atual de diagnóstico e a delegação administrativa não tornam o
catálogo de arquivos um instalador: `new_source_edits` continua desabilitado e
`file_apply`/`file_revert` continuam bloqueados por
`atomic_compare_replace_unavailable`. O perfil inicial protege apenas
`observacao_host`; não será ampliado artificialmente para iluminação.

A ativação exige confirmação específica do proprietário sobre o delta de
segurança. Depois, mudanças ordinárias dentro dessa política podem ser
revisadas e admitidas pelo executor delegado, sem nova concessão por função.
A aprovação da interface do cliente continua obrigatória quando exigida.
Metadados opcionais de transporte MCP (`_meta`) são limitados e descartados
antes da aplicação; não representam concessão, revisão ou aprovação de efeito.
Efeitos novos sobre equipamentos sensíveis precisam de autorização específica;
administração de fluxos não autoriza acionar luzes, portão ou fechaduras como
prova. A análise estática de JavaScript não é uma sandbox nem prova de ausência
de efeitos.

## Operações propostas

| Ferramenta `nodered_admin_*` | Comportamento |
| --- | --- |
| `read` | Páginas de até 16 nós, diff ou campo público revisado em fragmentos de até 8 KiB; snapshot/plano/nó vinculados por hash |
| `prepare` | Cria plano com edição por ID, CAS de nó e do snapshot, beforeimage privada, diff e inventário de efeitos |
| `validate` | Exige provas isoladas de sintaxe, grafo, layout, observabilidade, tipos instalados e fontes canônicas |
| `preflight` | Revalida fontes, política, revisão, locks, recursos, cotas, autorização e guardas; não aplica |
| `apply` | Um único deploy `nodes`, API v2, com revisão opaca obrigatória; recibo durável antes da rede |
| `status` | Consulta o mesmo recibo, inclusive após expiração ou revogação |
| `verify` | Relê configuração e guardas; não converte incerteza em sucesso nem comprova dispositivos |
| `rollback` | Prepara novo plano inverso da própria operação; exige validação e admissão próprias |
| `revoke` | Fecha novas sessões/efeitos, preservando histórico e observação |

A vista `policy` de `read` informa a concessão específica, a validade e a
permissão de manutenção ordinária por eventos, sem ler credenciais. Essa
autorização é separada do monitor antigo e não transforma saúde em execução.

A validação consome um atestado Root vinculado ao hash integral do plano,
à política e ao inventário de efeitos. O produtor revisado reúne os resultados
de sintaxe, grafo, layout, observabilidade, regressão isolada, tipos instalados
e reconciliação das fontes. A admissão acrescenta a revisão de inicialização e
efeitos sensíveis. O identificador dessa admissão referencia esses metadados;
a confirmação exigida pelo cliente ocorre na chamada MCP de aplicação.

### Confirmação do proprietário por risco

A política opcional `owner_confirmation_v1` do motor só entra em vigor após
cadastro protegido. Sem ela permanece a rota anterior. Os revisores independentes
de fluxos e controles usam o modelo efetivo e o esforço da autoria obtidos de
uma leitura protegida. O supervisor passa esse perfil a `startReviewer`.
O emissor confere as duas assinaturas, escopo e concessões atuais sob trava
antes de selar os campos revisados. Todos os níveis exigem validação, revisão
técnica e as confirmações de interface.

* Baixo risco abrange texto de comentários e pares exatos de hashes de grafo
  cadastrados para textos revisados de notificação, sem efeitos de inicialização
  ou sensíveis. Dispensa pedido adicional ao proprietário.
* Médio risco exige escopo revisado exclusivo de notificações e nós elegíveis.
  Escolha Aprovar ou Recusar no celular cadastrado.
* Alto risco inclui reversões, inicialização, efeitos sensíveis e demais mudanças
  fora desse escopo. Confira o efeito exato e escolha Confirmar efeito ou Recusar.

Após o cadastro, se o celular estiver indisponível, execute
`sudo /usr/local/sbin/aprovar-nodered` no terminal do proprietário. Selecione
o pedido se houver vários. Digite SIM ou RECUSAR para preparar a decisão
escolhida e assine com a chave cadastrada. Pedidos de alto risco emitidos antes
da mudança conservam o código adicional. Enter sozinho deixa o pedido
pendente. Vale a primeira decisão entre os canais. A janela encerra 90 segundos antes do primeiro vencimento
de prova ou plano. Repita a validação da mesma operação para consultar a
decisão. Essa consulta nunca implanta a mudança.

A instalação exige administração independente. Reconcilie a versão instalada
com a base real e fixe as novas somas sem substituir proteções específicas do
host. Consulte o [roteiro de cadastro](#cadastro-do-proprietário).

### Cadastro do proprietário

1. Fixe o UID separado do serviço sem login em `engine.owner_confirmation_v1.responder_uid`.
   Inicie `approved_copy_transitions` como lista vazia. Cadastre apenas pares
   SHA-256 revisados [antes, depois]. Instale os modelos revisados de serviço,
   socket e tmpfiles nos respectivos diretórios do systemd. Crie os dois
   diretórios protegidos com tmpfiles antes da ativação do socket.
2. Instale `owner_mobile.py` de propriedade do root em `/usr/local/lib/raspberry-nodered-owner`
   e o comando fixo em `/usr/local/sbin`. Restrinja sudo ao proprietário.
   Exija Python com aiohttp e HA local em loopback. Forneça apenas ao root
   `/etc/raspberry-nodered-owner/mobile.json` com token, owner (ID do usuário HA),
   service (nome mobile_app sem domínio), language (pt-BR ou en) e mode.
   Use personal para a conta pessoal com token exclusivo ou separate para
   transporte separado. Proteja o token dos agentes. Confira no celular os
   eventos remotos com o usuário esperado e uma ação única.
   Instale apenas a chave pública Ed25519 exclusiva do proprietário como
   `terminal.pub` de propriedade do root na mesma pasta. Use `assinar.py` com
   a chave privada no terminal pessoal e devolva somente a assinatura.
   Defina a pasta como root:root com modo 0700 e ambos os arquivos como
   root:root com modo 0600. No modo personal, execute como root o auxiliar
   revisado `vincular-identidades.py` de owner-install para criar ou conferir
   `identities.json`. No modo separate, o administrador deve provisionar e
   verificar as duas referências de identidade por outro meio antes da
   ativação. O auxiliar só atende ao modo personal.
3. Exija que o emissor independente vincule reviewFields ao escopo assinado.
   Confira a política, recusas simuladas e os dois canais antes de habilitar
   efeitos. Revogue a concessão antes da reversão. Preserve todos os recibos.

### Revisão independente antes do plano

Um revisor confere o grafo gerado, os testes isolados, os horários, a
inicialização, os callbacks e os efeitos nos destinos. Outro confere a
política ativa, o executor instalado, as provas e os limites de admissão.
Ambos informam os hashes dos artefatos e as objeções pendentes. Após cada
correção, repita a revisão afetada.

Confira a compatibilidade do revisor antes de iniciar o prazo do plano.
Compare a revisão e o hash do grafo no MCP, a política protegida completa e a
política do motor. Repita após mudar a imagem, a identidade do contêiner ou o
Docker CLI. O revisor reutilizável precisa de um novo pacote de provas quando
o escopo muda. Preserve os anteriores para auditoria. Inclua hashes exatos e
compare presença, tipo JSON e valor dos campos. Em Python um booleano pode
ser igual a um número. Exija a ordem exata do ambiente no grafo planejado e
compare o fonte regenerado por ID único.

Somente o produtor independente autenticado emite a prova temporária para o
plano, a política e os riscos reais. Parecer técnico, pacote correspondente
ou acesso ao terminal por si só não comprovam admissão independente. Aguarde
o produtor antes de abrir o plano. Para mudanças na imagem do Node-RED, faça
também a [revisão do ambiente](../operations.md).

### Limite da revisão delegada

A biblioteca de referência `scripts/raspberry-mcp/delegated-review.mjs` fica
inativa sem produtor administrado em separado. Ela não instala concessões,
não implanta e não possui chave de admissão. O proprietário cadastra duas
chaves públicas Ed25519 distintas para fluxos e controles com política,
validade e revogação. Use o `workstation_primary` como servidor de confiança. Separe a manutenção
administrativa das sessões de autoria e revisão. Mantenha as chaves, concessões
e o controle do intermediário fora dessas sessões. Nunca
cadastre chaves vindas da proposta. Vincule o canal autenticado à chave
cadastrada e mantenha a assinatura fora do ambiente do modelo. Desative
ferramentas que permitam rede, intervenção no turno ou delegação. Forneça
somente arquivos sanitizados e imutáveis chamados patch, candidate, tests,
manifest e effects. Confira a montagem somente leitura e o hash de cada
arquivo na designação e novamente no consumo.

Antes de abrir um plano com prazo ou renovar credenciais de revisão, teste a leitura isolada nos dois papéis com a CLI, os executáveis auxiliares, as permissões, a pasta de trabalho e as montagens de leitura reais. Cada revisor deve usar suas ferramentas para ler cinco arquivos de teste inofensivos e devolver os hashes para conferência independente. Confira a conclusão das ferramentas, a resposta final e a releitura dos itens. A conexão RPC e um parecer simulado são insuficientes para comprovar o acesso aos arquivos. Se faltar um auxiliar, corrija o ambiente primeiro. Preserve qualquer recusa e reconcilie a operação. Nunca use um teste como admissão.

Desde 24/12/2026, esse teste aceita dois perfis: `gpt-6.2-sol/high` e
`gpt-6.3-astra/medium`. Qualquer outro é recusado antes da designação. A autora e
os dois revisores continuam obrigados a usar o mesmo perfil. Aceitar outro modelo
ou esforço exige mudar essa lista, com revisão independente e teste real nos
dois papéis.

### Parecer contrário e decisão do proprietário

A palavra final é do proprietário. Um revisor aprova (`approve`), objeta (`object`)
ou recusa (`reject`):

- **`object`**: toda discordância, inclusive prova ausente ou divergente. A objeção
  fica assinada, nunca vira aprovação e segue para o proprietário decidir uma
  vez no Home Assistant nos riscos médio e alto. Risco alto inclui mudanças
  além de avisos e aquelas com efeito de inicialização ou sensível. No risco
  baixo a objeção para a rodada. Antes do pedido, mostre a ele no chat o texto
  inteiro de cada objeção. O aviso diz quantos revisores são contra.
- **`reject`**: só quando um arquivo não pode ser lido. Encerra a rodada.
- Se o resumo do plano e o alerta não cabem juntos no aviso de 240 caracteres, a
  objeção não é oferecida e a recusa volta a bloquear. Mantenha o resumo curto.

Entrega recusada pelo receptor ou interrompida não trava a fila: `nr-review reconcile`
encerra a rodada se o receptor confirmar que ela nunca foi admitida, guarda as provas e
retira a trava vazia. Para uma rodada admitida, o seletor pode prosseguir com o
plano ainda válido quando a admissão selada estiver vencida, a revisão e a
validação correspondentes estiverem íntegras e não houver intenção de
implantação, sessão sem encerramento confirmado nem confirmação pendente.
Os registros ficam no lugar. Parada antes de haver plano vinculado, ou registro
cortado, ainda exige uma pessoa.

Assinatura, hash, vínculo, prazo ou formato inválido continuam parando a rodada.
Uma mensagem no chat não prova quem a escreveu, por isso a decisão só vale no canal
autenticado. Faça no máximo três revisões por entrega. Se ainda houver discordância,
pare de revisar e leve as objeções ao proprietário.

Uma resposta REJECT sem justificativa bloqueia a implantação mesmo quando todos os arquivos foram lidos. Preserve o parecer original. Registre apenas achados públicos e diferencie erros de ferramenta de uma recusa de conteúdo sem supor sua causa. Inclua valores anteriores suficientes para reconstruir a base, testes com resultados esperados e observados e os caminhos entre nós alterados e efeitos reais. Separe inicialização, callbacks em andamento, ramos existentes e destinos novos. Preserve o inventário canônico de risco. Reconcilie a mesma operação e resolva as objeções antes de submeter evidências atualizadas a nova revisão.

Use `designate` com adaptadores protegidos antes de preparar um plano.
Exija threads novas e exclusivas, registro privado durável e relógio confiável
em milissegundos. A cada leitura, o adaptador deve chamar o inspetor protegido
e devolver o JSON canônico e os hashes. Somente um produtor independente
autorizado pode rever plano e concessões sob trava e emitir admissão protegida.
A biblioteca verifica referências e assinaturas. Os revisores precisam julgar
a suficiência das provas citadas. Bloqueie em caso de dúvida ou demora.
Preserve o caso e reconcilie a mesma operação. Revogue a concessão no produtor,
invalide casos pendentes e use o procedimento de revogação do MCP se já houver
admissão. Após recuperação, cadastre novas chaves e repita a qualificação.
Testes sintéticos não concedem autoridade.

### Como interpretar a validação

Após um pedido válido de `nodered_admin_validate`, um bloqueio conhecido
retorna `state=blocked`, `ok=false`, `validated=false`, `reason` e
`automatic_retry=false`. Confira o estado pelo mesmo `operation_id`.
O código `required_sealed_evidence_unavailable` indica falta de evidência
protegida. Confira se o revisor independente forneceu as provas da operação
e se continuam válidas para o plano, a política e o risco atuais.
O campo `next_step` orienta o diagnóstico. O bloqueio não autoriza implantação.
Pedidos malformados e falhas de transporte continuam como erros.

### Consultar o estado da operação

`nodered_admin_status` recebe `host` e `operation_id` e devolve o recibo
guardado, sem abrir sessão no Node-RED. Funciona também depois da expiração ou
da revogação. Use essa consulta depois de demora ou queda de conexão, antes de
qualquer nova tentativa.

| `state` | Significado |
| --- | --- |
| `prepared` | O plano existe e nenhum deploy foi tentado. Não informa se foi validado ou aprovado |
| `rejected_without_effect` | O Node-RED recusou por conflito de revisão e nada mudou |
| `applied` | O deploy foi conferido na configuração carregada. Não prova o efeito nos aparelhos |
| `uncertain` | O deploy foi tentado e o resultado não foi confirmado. Bloqueia novos efeitos até a reconciliação |

`operation_missing` indica que não há plano com esse identificador. Para
comparar a configuração carregada com o plano, use `nodered_admin_verify`. Ele
não transforma `uncertain` em `applied`.

### Códigos de recusa mais comuns

Em `nodered_admin_validate`, um bloqueio reconhecido traz o código em `reason`.
Nas demais recusas, o código é o texto do erro MCP, que alguns clientes mostram
só como `INVALID_ARGUMENT`. No recibo de um deploy incerto, ele vem em
`collection_error`. Nenhuma recusa é repetida sozinha.

| Código | O que fazer |
| --- | --- |
| `shared_lock_busy` | Outra operação usa as travas. Aguarde e consulte o estado |
| `global_compare_swap_conflict`, `node_compare_swap_conflict` | Os fluxos mudaram depois da leitura. Leia de novo e prepare outro plano |
| `runtime_snapshot_changed` | Os fluxos mudaram entre as páginas da leitura. Recomece da primeira |
| `prepared_plan_expired`, `policy_expired_or_completion_margin` | O prazo acabou ou a margem para concluir é insuficiente |
| `validation_required`, `required_sealed_evidence_unavailable` | Falta validar o plano exato ou falta prova protegida |
| `review_profile_unconfirmed` | Autora e revisores não têm o mesmo perfil registrado |
| `owner_confirmation_missing`, `exact_operation_admission_missing` | Falta a decisão do proprietário ou a admissão desta operação |
| `deploy_spacing` | A última tentativa tem menos de 60 segundos |
| `prior_uncertain_deploy_requires_reconciliation` | Reconcilie o deploy incerto anterior |
| `insufficient_execution_margin` | Passaram mais de 22 dos 45 segundos da unidade antes da escrita. Nada foi enviado e nenhuma tentativa foi gasta. Execute o mesmo plano de novo enquanto ele valer |
| `token_still_accepted` (evidência da sessão) | A revogação respondeu sucesso, mas o Node-RED ainda aceitou o token. O canal fica bloqueado. Inspecione antes de qualquer sessão nova |
| `owned_session_cleanup_unconfirmed` | Uma sessão própria não teve o encerramento comprovado. Veja a [revogação automática](#revogação-automática-do-token-próprio) |
| `unrelated_busy_uncertain_or_unknown_work` | Há outro trabalho em curso ou sem resultado conhecido. Resolva-o antes |
| `transport_outcome_unknown`, `deploy_outcome_unconfirmed` | A resposta se perdeu. Consulte o estado e nunca reenvie |
| `nodered_admin_operation_unconfirmed` | A causa exata não está na lista pública. Investigue no servidor |

A leitura com `view=policy` mostra um bloqueio geral em `execution_blocker`. A
lista de referência é `SAFE_REASONS`, em
`scripts/raspberry-mcp/nodered-admin-candidate/gateway.py`. O executor instalado
reconhece mais códigos, como `operation_missing`, `permission_denied` e
`fixed_operation_timeout`, e considera os reparos de componentes no intervalo de 60 segundos.

## Compatibilidade dos registros de coordenação

O guardião verifica o esquema exato dos bancos de tarefas, reparos e workflows
antes do deploy. Alterações no DDL do produtor devem atualizar o consumidor e
seus hashes na mesma revisão. O teste de conformidade compara o DDL canônico
do store de tarefas com as tabelas e colunas reconhecidas pelo guardião.

Quando o store de tarefas ganha tabelas já presentes no banco instalado, o
guardião instalado precisa ser atualizado antes de qualquer preflight; senão a
recusa é `ledger_schema_tables_unknown`. A derivação pura
`scripts/raspberry-mcp/nodered-guard-ledger-schema/derive.py` acrescenta só as
entradas de tabela ao esquema `task` e move os pinos dependentes: guardião,
política administrativa (hash fixado duas vezes) e unidade modelo. A operação
Root confere antes as colunas do banco real em modo somente leitura e recarrega
apenas as unidades; nenhum serviço é reiniciado. Foi assim que entraram
`history_refs` e `profile_transitions`, criadas pelo perfil amplo de tarefas.
O mesmo vale para o ledger de reparos: `derive_legacy` admite as colunas novas
de `repair_receipts` e a tabela `repair_resume_receipts`, criadas pela retomada
explícita de reparo. Conferir os quatro ledgers do guardião contra o banco real
antes do preflight evita descobrir uma divergência por vez.

O verificador `scripts/raspberry-mcp/nodered-admin-drift/check.py` roda como
Root a cada hora pelo timer `raspberry-nodered-admin-drift`. Ele abre os ledgers
somente para leitura, compara tabelas e colunas com o esquema do guardião,
confere identidade, imagem, rótulo Compose e endereço do contêiner Node-RED
contra os pinos e verifica se a política fixa o hash atual do guardião. O
resultado sanitizado fica em `/var/lib/raspberry-nodered-admin-drift/status.json`:
só nomes de tabelas e estados, nunca linhas ou credenciais. A revisão proativa
lê esse status e recomenda a atualização antes do próximo deploy. Docker
indisponível resulta em `unknown`, nunca em `aligned`. O verificador não altera
a cadeia.

O mesmo status cobre duas falhas que antes só apareciam no deploy seguinte:

- `session_cleanup_pins`: a recuperação nativa de sessões fixa a identidade
  (dispositivo, inode, dono e modo) de cada diretório acima das três fontes de
  autenticação dentro do contêiner. Recriar o contêiner, mesmo com a mesma
  imagem, muda o dispositivo do overlay e o inode da raiz. Sem novo vínculo,
  toda recuperação falha com `runtime_ancestor_identity_changed`. O novo vínculo
  usa `scripts/raspberry-mcp/nodered-admin-cleanup-pins/derive.py`: a política
  muda só nesses pinos, e o operador Root lê as identidades vivas depois de
  conferir os hashes das três fontes.
- `unrevoked_own_sessions`: sessões próprias com revogação não confirmada e
  sem prova de limpeza, entre 30 minutos e 7 dias de idade.

A tabela `result_checkpoints` preserva o hash e o estado terminal de resultados
e a disponibilidade do texto. O guardião reconhece seu esquema e mantém as
projeções existentes de estado e conciliação. As linhas desse checkpoint ficam
fora das consultas de coordenação. As verificações de trabalho em andamento,
resultado incerto e conciliação continuam obrigatórias.

O erro `ledger_schema_tables_unknown` exige comparar os esquemas e as fontes
instaladas. A auditoria deve informar cobertura, erro de coleta, diferenças de
colunas e contagens sanitizadas sob os locks compartilhados. Cada atualização
do guardião precisa fechar as referências da política e da unidade e prever
recuperação de uma publicação parcial em que esses arquivos estejam em versões
diferentes.

## Encerramento da sessão e processos efêmeros

### Revogação automática do token próprio

Cada sessão pega as travas compartilhadas antes do login e mantém o mesmo lease
até o token ser revogado. Assim, uma trava ocupada recusa a operação antes de
existir token, e nenhum outro processo consegue pegar as travas entre o fim da
operação e a revogação. Depois que o Node-RED confirma a revogação, o gateway
apresenta o mesmo token uma vez. A resposta traz `session_absence_verified`:

- `401` prova a ausência: `true`;
- um token aceito nunca conta como encerrado: o recibo fica sem confirmação e o
  canal bloqueia;
- uma conferência inconclusiva mantém a confirmação da revogação e devolve
  `false`. A revogação nunca é reenviada.

O `preflight` avulso passa antes pelas verificações locais, então uma recusa por
política, prazo, validação ou cota não abre sessão. Ele é opcional: o `apply`
repete todas as verificações.

Até esta versão ser instalada, o executor anterior solta as travas antes de
revogar. De 14/11 a 26/12/2026, isso deixou 5 de 12 applies com sessão aberta
(`shared_lock_busy`), todas fechadas depois pelo timer abaixo.

O timer Root `raspberry-nodered-admin-session-cleanup` roda a cada 10 minutos,
no segundo 20 dos minutos 3, 13, 23 e seguintes, e fecha esse caso pela mesma
rota nativa, `RootCoordinator.recover_session_native`:

- trata uma sessão própria por vez, com diário de impressão digital do token, a
  partir de 2 minutos de idade;
- usa uma permissão finita de 15 minutos, uma leitura do armazenamento e uma
  revogação, sem login nem acesso aos fluxos;
- depois de gravada a intenção, nunca repete: um resultado incerto fica para
  inspeção;
- uma recusa antes desse ponto, como lock ocupado ou pinos desatualizados, é
  tentada de novo no máximo três vezes.

A unidade tem 240 segundos para concluir a revogação e verificar a ausência
da sessão antes de registrar a prova final. Se o serviço expirar após a
confirmação HTTP, confira o diário da operação e o índice de provas. Preserve
os recibos e conclua a verificação de ausência pela rota nativa com permissão
válida. Não reenvie uma revogação já confirmada.

Revogar o próprio token só remove acesso. A fonte fica em
`scripts/raspberry-mcp/nodered-admin-session-cleanup/` e é instalada em
`/usr/local/lib/raspberry-nodered-admin-session-cleanup/`. Os registros ficam em
`/var/lib/raspberry-nodered-admin-session-cleanup/`. Se a sessão continuar sem
revogação depois de 30 minutos, o verificador de defasagem passa a acusar.

Os locks compartilhados são adquiridos como um conjunto: a contenção libera
todos os descritores antes de esperar. A operação dispõe de até 8 segundos por
aquisição e 12 segundos acumulados. Dentro de uma sessão, a operação e a
revogação reutilizam o lease já obtido, uma de cada vez, sem nova aquisição. A
reserva separada de até 15 segundos continua para encerramentos fora de sessão.

| Prazo | Valor |
| --- | --- |
| Espera pelas travas | 8 segundos por aquisição, 12 no total |
| Prova passiva do peer | 10 segundos |
| Cada requisição HTTP | 12 segundos |
| Início mais tardio da escrita | 22 segundos após o início do processo |
| Unidade inteira | 45 segundos |
| Plano | até 60 minutos, com margem de 90 segundos para concluir |
| Intervalo entre deploys | 60 segundos, sem limite diário |
| Encerramento automático | a cada 10 minutos, para sessões com mais de 2 minutos |

**Depois de um reinício.** O backup da madrugada reinicia o Node-RED e os pinos
do container são renovados. Isso muda a política: planos preparados antes deixam
de valer, e um inventário de fontes de partida contado antes (por exemplo, 183
de 183) nada prova sobre o container novo: conte de novo. As tentativas das
últimas 24 horas não zeram. Elas vêm do diário e incluem voltas e reparos de
componentes.

A prova passiva admite no máximo duas observações, dentro de 10 segundos,
somente para os três motivos transitórios revisados de leitura de processos e
listener. Não repete HTTP. O timeout HTTP de 12 segundos limita operações
bloqueantes de I/O. A unidade possui limite de execução de 45 segundos.
A espera dos locks, a descoberta de processos, a prova, a comunicação e a
persistência dos recibos precisam caber nesse orçamento. Uma interrupção
exige consultar o mesmo recibo antes de decidir o próximo passo.

O recibo original permanece autoritativo e conserva seu esquema. Um sidecar
somente de acréscimo registra etapa da revogação, status HTTP limitado, espera
do lock e razão sanitizada. Recusa antes da criação da conexão distingue-se de
resposta perdida depois do despacho. A falha desse diagnóstico complementar
nunca impede a gravação do recibo. Nenhum token, corpo HTTP ou credencial é
incluído.

`process_discovery.py` preserva o núcleo público da descoberta revisada:
somente descendentes não selecionados cuja saída o kernel comprove podem ser
desconsiderados. A prova usa pidfd e sinal de saída, ou ausência confirmada
por pidfd e procfs; ENOENT isolado não basta. Erros de permissão continuam
estritos. Init ilegível, dono selecionado alterado, ancestralidade divergente
e dois donos vivos do listener continuam bloqueando. O chamador selado fornece
a âncora e o leitor de metadados revisado; importar esse módulo não autoriza
adotar um processo nem instalar a integração. Os bindings e a composição do
guard instalado permanecem privados; a equivalência desse núcleo não é uma
declaração de igualdade integral entre o runtime e este diretório.

As regressões públicas cobrem filhos próprios vivos, zumbis e recolhidos,
identidade do dono selecionado, contenção sintética, orçamento reservado,
falha antes/depois do despacho e preservação do bloqueio anterior. O aceite
pela Eva exige uma leitura autorizada e o recibo independente de encerramento;
um sucesso sem espera por lock não comprova contenção real.

As entradas não aceitam shell, comandos, caminhos, URLs, credenciais, políticas
ou flags de aprovação. Tipos que oferecem shell, escrita por caminho livre,
instalação de módulos ou novos listeners ficam fora da candidata inicial;
nós existentes fora do diff são preservados. Alterar o JavaScript de uma
função continua sendo uma operação poderosa e exige revisão de efeitos.

## Transporte, executor e proteção de dados

O frontend usa um novo socket AF_UNIX fixo no canal privado existente. Não
amplia a rede pública, não altera autenticação do Node-RED e não transforma o
leitor atual em escritor. O executor é um serviço Root com código,
política e dependências selados, gramática fechada e contenção systemd; não é
uma ferramenta de Root genérico. Essa nova superfície privilegiada é parte
explícita da aprovação de ativação, não um privilégio já concedido à candidata.

A senha existente do Node-RED chega somente por `LoadCredential`, sem token do
Home Assistant. Sessões usam leitura para observar e escrita para aplicar,
com revogação após cada requisição. Uma recusa anterior ao envio só é
classificada como não despachada quando comprovada pelo transporte selado exato;
perda de resposta após o envio continua incerta. O usuário subjacente tem administração
ampla: comprometer o executor ou sua sessão pode comprometer os fluxos. Perda
do recibo de login ou falha de revogação fecha novas sessões; não se afirma
revogação de um token que nunca foi recebido.

O serviço grava apenas seu journal privado, com arquivos Root `0600`, sem
copiar senha ou chave de credenciais para resultados. Configurações privadas
ficam no executor. Campos opacos são preservados por hash; código legível só é
exportado após correspondência exata com fonte pública revisada por um
catálogo Root, sem flag de publicidade fornecida pelo cliente.

A exclusão inicial é lógica: mantém os IDs e desabilita os nós/tabs. Não há
purge, remoção de volumes, redefinição de contexto, troca de chave ou edição
de credenciais. A recuperação exige evidência da versão instalada; contexto
retornado pela API pode estar truncado, e `{}` para nó desabilitado significa
informação desconhecida. Não é prova de contexto vazio nem de igualdade
integral. O guard identifica separadamente a preservação por construção do
Core, o ciphertext de credenciais e os limites da observação.

A prova do backend é produzida inline antes de cada HTTP, sob os locks reais,
vinculada a PID e nascimento, namespace de rede, IP local e socket de escuta
pertencente ao processo. Não há renovador, agenda, prova estática reutilizada ou
aceite automático de identidade nova. Essa observação não afirma autenticação;
a resposta real do endpoint comprova o login separadamente.

Ancestrais dos cinco arquivos fixos têm identidades completas revisadas. Uma
permissão de escrita para grupo só é elegível com GID0 e pin exato; escrita
pública, outro grupo com escrita, symlink ou divergência continuam bloqueados.
O executor não altera permissões do runtime para passar na verificação. Essa
exceção restrita e os pins fazem parte da confirmação específica de ativação.

## Transação e recuperação

Cada plano registra IDs, campos e hashes antes/depois, revisão atual, diff,
origem e cobertura. O array integral preserva ordem, nós e campos não editados.
A revisão da API é **opaca**; SHA-256 é uma identidade de conteúdo separada.
Nunca se omite a revisão para forçar deploy. A API responde conflito quando a
revisão mudou; consulte [GET /flows](https://nodered.org/docs/api/admin/methods/get/flows/)
e [POST /flows](https://nodered.org/docs/api/admin/methods/post/flows/).

Locks compartilhados ficam mantidos durante preflight, intent, deploy,
verificação e recibo. Provas nativas se vinculam à geração imprevisível dos
locks e ao PID atual; uma leitura antiga do ledger não prova exclusão. O
Node-RED editor não participa desses locks, por isso o CAS continua obrigatório.
A comparação de processo preserva nascimento, usuários/grupos, root, namespace
e mountinfo; alternância normal entre `R` e `S` não muda identidade. Ambas
as observações precisam continuar vivas; processos mortos e divergências dos
vínculos continuam recusados.

Um intent ou resultado incerto bloqueia novos efeitos, inclusive com outra
chave. Não há retry, novo deploy ou reversão automática. O recibo incerto
registra em `uncertain_stage` a etapa em que a certeza se perdeu:
`deploy_response`, `loaded_configuration` ou `guard_after`. O texto do erro não
é exportado.

Para sair do bloqueio, existe a reconciliação selada. Um operador Root grava
`reconciliation.json` uma única vez no diário da operação, vinculado aos hashes
exatos do plano, do intent e do recibo. Ele parte de um `nodered_admin_verify`
recente da mesma operação, com a configuração carregada igual à afterimage e o
guarda de credenciais e contexto aprovado. O registro libera novas operações,
mas o recibo continua `uncertain`: não vira `applied` e não habilita reversão
própria. Qualquer divergência de produtor, hash ou guarda mantém o bloqueio. O
primeiro uso foi no deploy `aeb3158a`, cujos nós reiniciaram em 9 segundos
enquanto o recibo perdeu a certeza antes da releitura. A reversão própria
exige revisão e hash integral da configuração posterior ainda iguais; mudanças
posteriores de terceiros impedem sobrescrita. A reversão de criação mantém os nós novos desabilitados, com os mesmos IDs e
dados. Config nodes sem quarentena comprovada não são removidos nem apresentados
como reversão bem-sucedida; não se elimina contexto silenciosamente.

Mesmo `nodes` para e inicia nós alterados. `initialize`, `finalize`, timers,
catch/status, reconexões, mensagens retidas, subflows e dependências de nós de
configuração fazem parte da revisão. Um plano que possa disparar equipamento
sensível não pode ser admitido apenas por um teste de sintaxe bem-sucedido.

## Primeiro reparo: confirmação da iluminação

A correção canônica da iluminação está nos geradores, funções e testes do
Node-RED. `lighting.patch` preserva o artefato de revisão anterior à promoção;
não deve ser reaplicado a fontes já corrigidas. Geração, canvas e testes
continuam disponíveis em cópia pública isolada.
O diagnóstico anterior permanece reconciliado e não é repetido. A associação
entre o defeito sintético e um aviso real continua sem comprovação.

A política canônica usa janela visual de 60 segundos, maior que a acomodação e
limitada a 300 segundos. A confirmação exige operação pendente exata, mesma
emissão e leitura estritamente posterior, dentro da janela. Callback
substituído não altera estado; sucesso, mismatch válido e expiração encerram
a expectativa. Mudança manual posterior não é comparada a comando antigo.
O epoch volátil invalida expectativa persistida após reinício. Expiração é
checada no próximo callback/evento, sem agenda nova; dados antigos ou
inconclusivos não geram mismatch. Recuperação após um mismatch exige novo
comando confirmado, sem atribuí-la a uma mudança manual.

O novo controle de janela tem inicialização de configuração no deploy. Isso
precisa constar no plano concreto, mesmo sem comando residencial. O deploy
pode cancelar timers anteriores dos nós alterados; não reinicia o serviço
Node-RED. O reparo não inclui execução de injects de teste em produção.

## Ativação e aceite

O escopo proposto dura 48 horas a partir da ativação, limitado pelo prazo
administrativo existente, sem renovação automática. Não há limite diário
de deploys, por decisão do proprietário em 26/12/2026. O campo
`maximum_deploys_per_24h` fica na política sem efeito, porque as chaves dos
revisores são assinadas sobre ela. Limites: intervalo de 60 segundos, inclusive
em reversões, plano de até 60 minutos, até 128 nós/1 MiB por mudança, com 10 GiB livres no disco para registrar um plano. O diário não tem teto
de operações nem de tamanho total.
Não há purge automático de beforeimages ou recibos. Provas nativas têm teto adicional de 64 MiB, até 32 gerações de locks por operação; o journal de autenticação admite até 1.023 sessões por concessão, sem apagar recibos para liberar cota.

O [arquivo de registros](evidence-archive.md) move para fora dos diretórios ativos os planos nunca tentados, as sessões encerradas e as provas não citadas. Isso libera a cota ativa e preserva todos os registros.

Antes da instalação, o operador deve fechar o manifesto com hashes exatos,
identidades nativas, recursos, fontes públicas, política, arquivos novos e
reconexão do frontend. O proprietário confirma esse delta. A instalação não
comprova admissão: política, produtor nativo, provas isoladas, guardas e
aprovação da operação precisam estar efetivamente disponíveis.

O aceite exige consulta MCP real, preflight e recibo exatos, releitura da
configuração carregada, guardas e observação de um ciclo natural. Teste
isolado, commit, catálogo visível ou tarefa aceita não provam correção em
produção. Até a ativação confirmada e a admissão concreta, nada é aplicado.

O vencimento ou a revogação da concessão administrativa fecha novos efeitos e
preserva recibos. Não reverte automaticamente fluxos já aplicados.

## Autoridade e bloqueios de execução

Uma política permanente exige `lease_kind=persistent_revocable`,
`standing_maintenance_authorized=true` e `expires_at=null`, além da ativação e
dos limites validados pelo executor. As provas e admissões de cada operação
mantêm prazo finito. A consulta de política usa o mesmo contrato de prazo do
motor. A validação compara cada prova com sua janela finita e com o teto
aplicável à autoridade, incluindo revisão pública e confirmação de efeito
sensível. Políticas finitas conservam o vencimento original.

A implementação de referência do coordenador distingue `authority_revocation_record` de pendências de
instalação, recibo ausente e encerramento de sessão não comprovado. A projeção
MCP correspondente conserva `policy_revoked` para a revogação comprovada e retorna os códigos
específicos revisados para os demais bloqueios. Todos continuam impedindo o
efeito. Adaptadores antigos que oferecem somente `revoked()` mantêm a recusa
com o código `legacy_authority_closed_unclassified`, sem afirmar que existe
um recibo de revogação. Mensagens arbitrárias de exceções permanecem protegidas.

Essa classificação permite que o cliente consulte o recibo e a dependência
corretos. A existência de uma política ativa ainda exige a admissão concreta
da operação e as confirmações obrigatórias da interface.

Confira os hashes e a resposta do executor instalado antes de atribuir essa
classificação ao runtime. A publicação da fonte de referência não instala a
mudança.
