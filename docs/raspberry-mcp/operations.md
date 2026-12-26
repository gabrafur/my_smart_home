# Coordenação, aplicação e recuperação

[Português (principal)](operations.md) · [English](operations.en.md)

## Ciclo operacional e critérios de conclusão

1. Detectar por produtores e eventos canônicos ou observação MCP. Registrar a
   origem, relógio, frescor, cobertura e identidade do incidente; coleta ausente
   fica `unknown`, sem declarar recuperação.
2. Diagnosticar com `maintenance_capabilities`, `service_health`, diagnósticos e
   referências permitidas. Separar processo ativo, prontidão funcional, backup
   íntegro, restore e execução do cliente; nenhum desses fatos substitui outro.
3. Coordenar uma única operação pelo checkpoint durável: objetivo, critérios,
   escopo, IDs e estado de admissão. Conferir hashes, validade, recursos, quota,
   locks e política vigente antes de admitir o efeito.
4. Preparar a mudança e seu plano de reversão. Percorrer validação e dry-run
   disponíveis para o componente. No Node-RED, o teste percorre as decisões de
   produção até terminal `simulated: true`, `dispatched: false` e mantém estado
   sintético separado. Dry-run não é execução nem aprovação de um plano destrutivo.
5. Aplicar somente o efeito admitido e necessário. Preservar confirmações exigidas
   na interface e gates do servidor. Usar a operação fixa publicada ou o adaptador
   de tarefas aprovado; MCP não oferece shell arbitrário.
6. Observar o mesmo ID até resultado comprovado. Após timeout, consultar status e
   recibos; conservar estado incerto e nunca criar outro ID para repetir o efeito.
7. Verificar o componente por seu mecanismo nativo, além do hash persistido e do
   estado do processo. Se o critério falhar, usar reversão prevista e verificar
   novamente. Restore em ambiente isolado não aceita a produção automaticamente.
8. Registrar resultado e limitações; reconciliar o hash exato apenas quando o
   resultado estiver durável e revisado. `completed` no turno não garante que o
   objetivo esteja `complete` ou que o serviço tenha se recuperado.

O ciclo completo depende de entrega ao cliente, admissão do executor, efeitos
permitidos e verificação funcional. Não há prova global de autonomia somente
porque `service_health`, descoberta ou webhook responderam. Falhas por componente
devem manter a causa e o próximo passo explícitos, sem contornar autorização.

## Boot, expiração e recuperação da ponte

O transporte mantém o limite de 65.536 bytes e serializa a resposta JSON sem
espaços dispensáveis. A compactação não altera os objetos, hashes dos recibos
ou auditoria; a quebra de linha continua delimitando a mensagem. Fontes e
instaladores em `read-catalog-release` têm proveniência histórica: compare o
código atual, os pins vigentes e o pacote revisado antes de reinstalar. Um
manifesto antigo não representa automaticamente uma revisão posterior da fonte.

`control_lease_expired`, `control_socket_changed` e admissão inativa são gates de
segurança. Uma queda de energia pode mudar boot, PID e inode; o socket reaparecer
no mesmo caminho não renova a autorização. Preservar operações, banco, planos e
recibos. Conferir o peer exato e preparar somente a atualização de binding
necessária, para revisão administrativa. A [reconciliação](#reconciliar-control_socket_changed-sem-reiniciar-o-codex)
não modifica prazo ou escopo. Se também houver expiração, reaprovar binding não
renova a lease. Não reiniciar a casa nem desativar o gate para reativar a ponte.

### Vínculo do executor após reinício

Os pedidos da Eva só são aceitos quando o processo que atende o socket do Codex
usa o executável aceito. `raspberry-eva-tasks-peer.timer` confere isso a cada
cinco minutos. Depois de uma atualização do Codex, a conferência aceita o novo
executável só se ele for idêntico ao publicado no npm para a versão instalada.
Na dúvida, mantém o anterior e os pedidos da Eva continuam recusados.

Para diagnosticar, leia `systemctl status raspberry-eva-tasks-peer.timer` e
`sudo journalctl -u raspberry-eva-tasks-peer.service`. `current` e `reenrolled`
indicam executor aceito. `refused` e `failed` trazem o motivo. Em `backoff`, o
motivo está em `last_attempt`, em `/var/lib/raspberry-eva-tasks-peer/status.json`. Uma
falha de rede se resolve numa conferência seguinte. Se o executável divergir do
publicado, não edite o hash aceito: descubra a origem do binário e prepare a
correção para revisão administrativa. A fonte `executor.peer_binding` da
[revisão proativa](reference/proactive-review.md) abre uma recomendação P1
quando a conferência recusa o executor atual ou deixa de rodar por mais de uma
hora. O atestador anterior (`raspberry-task-peer-attest`) está desativado e não
serve para recuperar esse vínculo.

### Temporizadores antigos

Conferido em 24/12/2026. Estes temporizadores ainda têm arquivo no Raspberry, mas
não fazem mais trabalho. Não os reative para resolver uma falha:

| Temporizador | Situação | O que vale hoje |
| --- | --- | --- |
| `raspberry-task-peer-attest` | Desativado | `raspberry-eva-tasks-peer`, para os pedidos da Eva |
| `raspberry-task-peer-reenroll` | Desativado | `raspberry-eva-tasks-peer`, que confere o executável publicado |
| `raspberry-procmon-acceptance` | Ligado, com as oito datas de 25 a 28/10/2026 vencidas | `raspberry-procmon`, na coleta contínua |
| `raspberry-seven-recovery-*-cleanup` | Limpezas de uma recuperação, com data única de 30/10/2026. Uma segue ligada e quatro estão desativadas | Nenhum substituto. O trabalho terminou |

`systemctl list-timers --all` mostra a próxima execução. Um temporizador com
`NEXT` vazio não tem execução futura, mesmo ligado. A remoção dos arquivos exige
plano e aprovação próprios.

### Identidade das travas compartilhadas após reinício

Políticas seladas fixam a identidade (dispositivo, inode, dono, grupo e modo)
das travas compartilhadas. A trava da validação pública era criada em `/tmp`,
um tmpfs: a cada boot ganhava outra identidade e toda leitura ou operação
dependente falhava fechada, com `shared_lock_identity_changed` na
administração Node-RED e `native_observation_unconfirmed` na fase
`shared_locks` do diagnóstico de liberações preparadas.

A administração Node-RED e o binding do leitor também exigem que o arquivo da
trava tenha um único link. Para coordenar uma publicação, use o caminho
canônico da trava. Um hard link criado em outro checkout provoca recusa mesmo
com dispositivo, inode, dono, grupo e modo válidos.

A trava agora é um arquivo persistente em `/var/lib/raspberry-shared-locks`,
vinculado sobre o mesmo caminho por `raspberry-validation-lock.service` antes
do cron. O caminho não muda para nenhum consumidor e a identidade permanece a
mesma entre reinícios. Cada política que fixava a identidade antiga precisa de
uma única troca desse valor; a derivação pura está em
`scripts/raspberry-mcp/shared-lock-identity/`. Para conferir:

```bash
mountpoint /tmp/my-smart-home-public-validation.lock
```

```bash
systemctl is-enabled raspberry-validation-lock.service
```

A trava `diagnostic_startup` (`/run/raspberry-maintenance-startup/diagnostic-startup.lock`)
tinha o mesmo problema: `/run` também é tmpfs, e o `install-enrollment` da
manutenção fixa sua identidade. Depois do boot de 15/11, todo
`maintenance_prepare` e `maintenance_apply` falhava fechado com
`shared_lock_identity_changed`. O gateway mostra apenas
`native_enrollment_or_operation_unconfirmed`. Agora ela é um arquivo persistente
em `/var/lib/raspberry-shared-locks`, vinculado por `raspberry-startup-lock.service`
(`scripts/systemd/`), e o `install-enrollment` passou a fixar as identidades
estáveis das duas travas.

O núcleo da manutenção abre `operations.sqlite3` com `timeout=0` e journal
DELETE. Ler esse banco por fora durante uma operação faz a gravação dela falhar.
Acompanhe operações só por `maintenance_read`. Uma leitura de ID inexistente
também devolvia `unknown`. Agora o gateway responde `state: absent` quando não existe
linha no núcleo nem diário de artefato para o ID. Toda recusa traz `refusal_code`:
o literal estático do erro ou o nome do tipo da exceção, nunca a mensagem
(`scripts/raspberry-mcp/gateway-refusal-codes/`).

Uma liberação preparada que venceu sem iniciar continua fixando a identidade
antiga em seu plano. Seu diagnóstico segue falhando nessa fase; isso descreve
o plano vencido, não o acesso atual. Confirme o acesso pela leitura do
runtime da própria administração.

### Endereço e identidade do contêiner Node-RED

A administração Node-RED fixa o endereço do contêiner na rede Docker, e o
leitor fechado de metadados fixa a identidade exata do contêiner e o rótulo
dos arquivos de composição. Dois eventos quebram essas ligações:

| Evento | Sintoma na leitura do runtime |
| --- | --- |
| Reinício sem endereço estático | `backend_ip_not_local_in_pinned_namespace` |
| Contêiner recriado (imagem nova, rede ou composição alteradas) | `metadata_closed_response_required` |
| Pacote `docker-ce-cli` atualizado (o leitor fixa o SHA-256 de `/usr/bin/docker`) | `metadata_closed_response_required` |
| `nodered/settings.js` alterado (a ativação e a revisão do núcleo fixam o SHA-256) | `runtime_core_or_settings_drift`, depois `isolated_core_context_review_incomplete` |

A mesma mensagem `metadata_closed_response_required` aparece nos dois primeiros casos; diferencie por
`node scripts/proactive-maintenance-review.mjs --dry-run --json` (fonte `nodered.admin_chain_pins`, só booleanos) ou
comparando o ID do contêiner e o hash do binário com os fixados em `reader.py`. Em 19/11/2026 as duas
causas estavam presentes ao mesmo tempo (o Docker foi atualizado em 16/11 e o contêiner recriado em 19/11),
e a leitura só voltou depois de corrigir ambas e de refixar o hash do `settings.js`.

Com os hashes todos corretos, a leitura ainda pode falhar com
`metadata_dependencies_changed_after_peer_start`. O guardião estima a hora de partida do leitor
por `btime` (`/proc/stat`) mais o tempo de vida do processo, e o `btime` de um Raspberry sem relógio
de hardware fica atrasado em dezenas de segundos depois do ajuste de hora. Se os arquivos do leitor
foram instalados poucos segundos antes de ele iniciar (como no refixar de 19/11, 21:34:18 contra
21:34:21), a partida estimada (21:33:37) fica antes da alteração dos arquivos e a leitura é recusada.
Nada precisa ser refixado: `sudo systemctl restart raspberry-nodered-runtime-metadata.service` e
repetir a leitura. Foi o que resolveu em 20/11/2026, e o `nodered_admin_read` voltou a responder.
Depois de qualquer refixar do leitor, reinicie-o uma vez mais, tarde o bastante para a diferença não importar.

A diferença cresce com o tempo. O relógio do Pi adianta cerca de 43 s por dia, e o DietPi
(`CONFIG_NTP_MODE=2`) só sincroniza uma vez por dia, voltando a hora de uma vez. Cada salto desloca o
`btime` para trás na mesma medida. Em 25/11/2026 o leitor foi refixado às 11:36:38 UTC (Docker
atualizado pelo DietPi), reiniciado 3 s depois e a leitura funcionou. O salto de 26/11 às 01:24
(−43 s) bastou para a guarda passar a recusar; a idade do `input_boolean.nodered_runtime_incident`
não tem relação com isso (ele só muda quando há incidente). Corrigido em 26/11 às 22:00 UTC com um
reinício do leitor. Um reinício feito minutos depois do refixar resiste a anos de saltos diários.
Desde 27/11/2026 às 01:46 UTC o DietPi usa `CONFIG_NTP_MODE=4`: o `systemd-timesyncd` fica
ativo e corrige o relógio aos poucos, sem o salto diário de dezenas de segundos. A troca foi
feita com `dietpi-set_software ntpd-mode 4` por operador root aprovado pelo dono, e o reverso é
o mesmo comando com `2`.

O endereço fica estável com uma sobreposição privada da composição,
`docker-compose.override.yml`, fora do Git: ela define a sub-rede da rede
padrão, um intervalo separado para endereços dinâmicos e o endereço fixo do
serviço. O intervalo separado impede que outro contêiner ocupe o endereço
fixo durante a partida. Aplicar a sobreposição recria a rede e reinicia uma
vez os serviços em ponte; os serviços em rede do host não são tocados. Em uma
restauração, recrie a sobreposição antes de subir a stack.

Depois de qualquer recriação do contêiner, refaça o vínculo uma vez: a
derivação pura em `scripts/raspberry-mcp/nodered-container-identity/` troca a
identidade e o rótulo no leitor e na guarda e atualiza somente os hashes que
dependem deles (política e unidade do leitor, política e unidade da
administração). A transação reinicia apenas o leitor de metadados. Confirme
com a leitura do runtime pela própria administração; `collection_error` nulo
é o critério.

Atualizações de imagem do Node-RED recriam o contêiner e exigem esse mesmo
passo antes de a administração voltar a responder. Isso inclui a etapa noturna de contêineres.

Imagem nova do Node-RED é um caso à parte: a ativação fixa o digest da imagem e a versão do núcleo, e a revisão
isolada do núcleo vale para os arquivos de `@node-red/runtime` daquela versão. Em 19/11/2026 a 5.0.10 mudou
arquivos desse pacote (por exemplo `nodes/context/localfilesystem.js`, `Flow.js` e `Subflow.js`), então não basta
trocar os pins: é preciso refazer a revisão isolada para a imagem nova. Até lá o Node-RED fica retido em
`scripts/docker-update-holds.json` (o atualizador ignora os serviços listados ali, em todos os modos). Para liberar,
remova a entrada depois de refazer a revisão e refixar a cadeia; `derive_image()` em
`scripts/raspberry-mcp/nodered-container-identity/derive.py` move os pins de imagem e versão e a cadeia de hashes,
mas não julga se a revisão continua válida (o operador deve provar que o pacote do runtime é idêntico ou ter
evidência nova).

A etapa DietPi usa `repin_docker.py` após a atualização de pacotes pelo APT e após o atualizador do DietPi,
inclusive quando uma falha pode ter deixado uma atualização parcial. Se o SHA-256 do Docker CLI coincide
com o valor fixado no leitor, o helper retorna `aligned`. Se diverge, o helper verifica a integridade de
`docker-ce-cli` com `dpkg -V`, confirma a identidade e a imagem do contêiner em execução e usa
`derive(..., old_docker, new_docker)` para atualizar as seis referências seladas. A transação guarda a
configuração anterior em estado privado e reinicia apenas o leitor de metadados. O resultado `repinned`
exige uma resposta válida do leitor. Uma falha `nodered-docker-cli-repin` deixa a atualização dos hashes
fixados sem confirmação. Valide a leitura pelo MCP com `nodered_admin_read` na visão `runtime`.

O [instalador do atualizador DietPi](../../scripts/install-dietpi-daily-upgrade-helper.sh) instala o helper e a
derivação no diretório fixo do root. Para manutenção direta do pacote, rode o mesmo helper como root sob
`.daily-maintenance.lock`, sem argumentos, e confira a leitura administrativa. Para mudanças de imagem,
identidade ou composição, siga os procedimentos acima.

Para um `settings.js` novo e autorizado pelo proprietário, a ativação
(`native-runtime-activation.json`) e a revisão do núcleo (`core-preservation-review.json`) guardam seu
SHA-256, a política da administração guarda o hash de cada uma e a unidade guarda o hash da política. A troca
é de três arquivos por vez (arquivo, política e unidade), sem reiniciar nada: só `daemon-reload`. Conferir
com `nodered_admin_read` na visão `runtime` (`collection_error` nulo). Cada passo usa um operador Root
revisado, com estado próprio e prova de que o `settings.js` do contêiner é o do disco.

O leitor de diagnóstico legado (`project_files` → `runtime_observation`) tem vínculo próprio, com política,
rede, rótulo e peer de retorno fixados em `/usr/local/lib/raspberry-nodered-binding`. Em 19/11/2026 ele estava
quebrado por causas encadeadas, e o plano do vínculo só devolvia a razão genérica
`binding_operation_unconfirmed_inspect_existing_receipt`. Para ver a razão real, rode o gerenciador como
root num namespace de montagem com o alias do socket do Docker e chame `Manager.inspect()` (somente leitura).
As causas e as correções, todas por operadores Root revisados e sem reiniciar serviço:

| Causa | Correção |
| --- | --- |
| Rede `docker_default` recriada pela sobreposição em 15/11 (ID diferente do aprovado) e rótulo `config_files` com dois arquivos | `network_id` na aprovação e `COMPOSE_LABELS` em `native_manager.py` |
| systemd 257 imprime `IPAddressDeny` como `::/0 0.0.0.0/0` | comparar o conjunto, não a ordem |
| Drop-in `zz-maintenance-startup.conf` da unidade do leitor, recusado como estranho | aceito só com o SHA-256 fixado em `STARTUP_DROPIN_SHA256` |
| Peer de retorno desatualizado (`IPAddressAllow` com o endereço antigo do contêiner) | refeito pelo próprio catálogo (`nodered_plan_reader_binding` e `nodered_apply_reader_binding`) |

O hash de `approval.json` também é fixado como dependência na política do guardião de componentes
(`raspberry-component-repair/policy.json`, cujo hash está em `raspberry-component-guard@.service`). Trocar a
aprovação sem refixar esse hash faz o guardião falhar fechado com `component_scope_reserved_or_unconfirmed`
para qualquer efeito de componente; a causa aparece como `root_dependency_changed` ao chamar o `load()` do
`root_bootstrap.py` em modo de observação. Depois de mudar `approval.json`, refaça esses dois arquivos.
Depois do `apply`, uma leitura nova de `project_files` na categoria `nodered` deve trazer
`runtime_observation` sem erro. O plano vale 900 s e o executor exige carga abaixo do número de núcleos e
2 GiB livres; um plano vencido sem efeito recebe nova prévia com chave nova.

### Histórico de resultados do guardião de memória

O resultado do guardião ocupa um único arquivo, substituído a cada pedido.
Resultados terminais também são acrescentados a `result-history.log`, no mesmo
diretório, limitado às 200 linhas mais recentes e com o código de saída. Uma
execução posterior não apaga mais a evidência de uma falha anterior. Falhas
anteriores a essa retenção não podem ser recuperadas.

### Erros de linha na listagem de tarefas

`collection_error` no topo da listagem indica falha do coletor. Uma thread
registrada cujos metadados do daemon estão indisponíveis aparece em
`row_collection_errors` (contagem, motivos e até oito IDs) e mantém o erro na
própria linha; a identidade e os registros do adaptador continuam listados.
Clientes devem tratar a listagem como completa para localizar trabalho
existente quando `collection_error` é nulo e `registered_identities_listed` é
verdadeiro. A derivação e os testes estão em
[`task-list-row-errors`](../../scripts/raspberry-mcp/task-list-row-errors/README.md).

### Busca exata de tarefa por incidente

`codex_task_find_incident` consulta só o registro do conector antigo, encerrado
em 22/12/2026. Um `absent` dele nada diz sobre tarefas mais novas. Para achar um
incidente use `incident_chain_read` com `incident_id`, que lê os dois registros
([cadeia de incidente](reference/incident-chain.md)).

Use `codex_task_find_incident` com `host=raspberry` e os dois hashes completos
`object_id` e `revision` do aviso. A consulta verifica o vínculo autenticado
dos recibos retidos em `/mnt/data/docker`, incluindo o arquivo histórico do
adaptador. `found` identifica a thread e a operação da revisão. `related`
identifica a thread de outra revisão vinculada ao mesmo objeto. `absent`
confirma a falta de vínculo da revisão no registro consultado. Uma criação
candidata sem vínculo comprovado ou uma falha de leitura permanece `unknown`.
O lookup não inicia, retoma ou envia turnos. Threads sem vínculo ou fora do
registro não podem ser descartadas, e a consulta não autoriza um novo envio.

O campo `new_task_authorized` é sempre `false`: ele diz que a busca em si não
concede nada, e não que criar seja proibido. Depois de um `absent`, quem decide
a criação é `events_status.client_execution_policy`. Com `continuation_ready`
verdadeiro e o fluxo `natural_actionable_ha_notification` na política, o cliente
pode chamar `codex_task_create` com o `task_key` derivado da receita
`identity_recipe` (prefixo `eva-workspace-` mais os 32 primeiros caracteres do
`object_id`). As confirmações na interface e os limites do backend continuam
valendo. Um aviso de dispositivo que não responde (bateria, energia ou sinal
Zigbee, como o abajur em 26/11/2026) não tem correção em código: o reparo é
físico e fica com o proprietário, e uma tarefa nova não o resolve.

`codex_task_status` retorna `task_not_found` somente após consultar o registro
retido. Uma thread observada como `notLoaded` mantém esse estado. Recusas
operacionais nas leituras de tarefas, referências legadas, runtime Node-RED e
fontes públicas voltam em `state`, `reason` e `collection_error`. Solicitações
inválidas, falta de acesso e fontes indisponíveis têm estados distintos. A
validade e o escopo do leitor legado e da administração do Node-RED continuam
sujeitos às respectivas políticas. Uma conexão existente pode manter a versão
antiga do frontend até se reconectar.

### Validações Git e observação passiva do disco do sistema

`backup_results.data.git.validation_receipts` retorna até oito validações
terminais do trecho retido do log do backup. Cada entrada inclui ID de ciclo,
etapa, horário, teste e alvo quando reconhecidos, e código de saída do
`git push` quando registrado. Rótulos de testes vêm de uma lista pública.
Campos sem evidência permanecem nulos. Compare a hora final com o recibo da
etapa Core e seu estado de prontidão antes de atribuir a falha a um serviço.

`host_diagnostics.evidence.system_disk` (schema 1.2.0) diz qual disco está por
trás do `/`: lido de `/proc/self/mountinfo` e `/sys/dev/block`, com
`device`, `kind` (`sd_card`, `usb`, `nvme`, `other`), a causa em `error`
quando não identifica (`root_mount_unreadable`, `root_mount_not_found`,
`root_block_device_unresolved`) e `agrees_with_guardian`, que compara com o
disco da última linha do guardião. Desde 10/12/2026 o esperado é o SSD USB; um
`sd_card` indica que a casa voltou a rodar pelo cartão (rollback).

`host_diagnostics.evidence.sd_latency` expõe até 120 leituras passivas do
guardião, com médias de leitura e escrita por intervalo e percentual de
ocupação do disco do sistema. O nome do campo foi mantido por
compatibilidade; cada leitura traz `device`, `kind` e, se houver,
`storage_error`. Linhas antigas, sem esses campos, são do cartão SD.
`sd_kernel_errors` expõe até 32 erros reconhecidos do disco do sistema no
buffer atual do kernel (`io_error`, `timeout`, `crc_error`, `usb_reset`,
`device_offline`), incluindo as mensagens da porta USB do SSD; se o disco não
for identificado, a causa vem em `collection_error`. Mensagens rotacionadas
ficam fora da cobertura. Nenhuma das leituras escreve no disco para medir
desempenho.

## Manutenção de armazenamento

O [catálogo de armazenamento](../../scripts/raspberry-mcp/runtime-source/storage-maintenance/README.md)
delimita observação, plano, quarentena e recuperação. Sua disponibilidade real
deve ser consultada no MCP. A ativação aprovada desse catálogo não habilita
limpeza ampla, recorrência, expurgo de backups ou alteração de concessões Codex.
Preservar plano apresentado, confirmação da interface, limites persistidos e
reconciliação. A recorrência permanece desativada até política própria aprovada.

Quando houver política aprovada de atuação do cliente por eventos, consulte sua
projeção completa pelo catálogo presente em `disk_space`. A agenda do servidor
e a admissão de execução são estados separados; a [referência do catálogo](../../scripts/raspberry-mcp/runtime-source/storage-maintenance/README.md#política-de-atuação-do-cliente-por-eventos)
descreve identidade, revogação e limites desse contrato.

## Núcleo protegido de execução por componente

Consultar o [perfil e o procedimento por componente](reference/component-repair.md#núcleo-protegido-instalado-com-perfil-inicial-do-host)
antes de criar trabalho. O núcleo instalado não transforma o catálogo de
armazenamento em rotina automática nem habilita todos os componentes do
protótipo. O perfil inicial é somente `observacao_host` e a recorrência segue
desativada. Fonte instalada e `execution_active=true` comprovam admissão da
preparação atual; a aplicação, reversão e execução funcional pelo cliente têm
seus próprios recibos e testes nativos.

O request Root vincula o mesmo envio real usado pelo TaskBudgetPort. Um único
turno admitido pode enfileirar e observar fases fechadas; não criar outro turno
para escapar de uma reserva ou de um resultado incerto. A revisão de fonte e
render pertence ao operador autorizado e não é substituída por uma flag
fornecida pelo chatbot. O resultado terminal deve ser preservado antes do ACK.

### Revogar e desativar com o estado preservado

As concessões mantêm seus próprios prazos e marcadores. Remover a regra
temporária de administração aprovada impede sua nova utilização e a admissão
do componente que a confere; isso não encerra automaticamente processos já
iniciados. Não apagar perfis, banco, reservas ou recibos para representar revogação.

O marcador Root0600 `/var/lib/raspberry-component-repair/revoked` fecha a
inicialização do bootstrap atual, incluindo o guard. **Na implementação atual,
isso também faz os outros dispatches MCP que consultam o guard recusarem novas
mutações.** Parar só `raspberry-component-guard.socket` tem o mesmo efeito de
falhar fechado. Não apresentar esses passos como revogação seletiva do perfil
do host com todas as demais mutações preservadas. Consultas de diagnóstico
continuam disponíveis, com a admissão do núcleo desconhecida/inativa.

Para retirar a integração preservando outros catálogos, preparar reversão
coordenada do broker e seus pins antes de parar o guard, mantendo os flocks e
os beforeimages. A reversão do instalador atual só admite ausência de qualquer
operação de componente registrada. Se houver uma, observar e reconciliar seus
IDs; usar somente sua reversão vinculada quando permitida e preparar um plano
específico de desativação. Não restaurar políticas antigas sobre operações
existentes, matar o Codex ou remover state para fazer o instalador aceitar.

Não criar ou sobrescrever marcador existente sem verificar sua identidade.
Revogar o transporte de um cliente, o catálogo de Storage ou a delegação de
tarefas são operações distintas; uma não deve ser apresentada como prova de
revogação de todas as outras.

## Saúde de armazenamento sem limpeza legada

Os pedidos antigos de Storage Health atualizam somente observações. O
processador `scripts/process-storage-maintenance-request.sh` seleciona
explicitamente `--apply --category report`: nesse ramo, `apply` permite gravar o
pequeno relatório de métricas, sem selecionar qualquer função de limpeza.
Não substituir essa lista por categorias padrão ou `all`.

O script interno `scripts/storage-health-maintenance.sh` mantém compatibilidade
com chamadores antigos que passam `--apply`, mas opera sempre em `dry-run`.
Registra `requested_mode` e `cleanup_enabled=false`, não remove os candidatos e
obtém seus tamanhos por metadados, sem abrir conteúdo. Seu `reclaimed_bytes` é
zero; uma redução de uso causada por outro processo permanece uma observação
separada. Backups, contexto, configurações e credenciais continuam preservados.

Limpeza pelo cliente usa somente o catálogo fechado e a política aprovada,
com plano, quarentena recuperável, limites e confirmação da interface. Nem o
health check nem um webhook acionam a rotina legada de exclusão. Não há uma
nova agenda de limpeza no host. Testes sintéticos de preservação estão em
`scripts/storage-health-observation.test.mjs`; execução natural e verificação
de dados mantêm evidência própria.

O relatório existente também publica metadados Docker para `disk_space`:
quatro agregados e até cinco imagens com identificadores opacos e tamanhos
inspecionados. O produtor usa no máximo três comandos de leitura, 256 linhas
de inventário, 65.536 bytes por comando e prazo de cinco segundos, com até um
segundo adicional para encerrar seu próprio subprocesso. Os agregados seguem
a precisão exibida pelo Docker; a seleção das maiores imagens usa tamanhos
arredondados e informa os bytes exatos dos candidatos inspecionados. Categorias
compartilham dados e não devem ser somadas.

O MCP consome somente o mesmo relatório fixo; seu sandbox continua sem socket
de controle Docker. O relógio da medição é preservado: após cinco minutos o
dado é antigo, e falha de coleta permanece desconhecida, sem virar zero. Uma
falha na lista de imagens preserva os agregados válidos e informa cobertura
parcial. Relatório ausente ou antigo não comprova pane do Docker. Na execução
somente `report`, `last_reclaimed_bytes` é zero; a diferença global do filesystem
fica separada e não comprova limpeza. Os testes correspondentes usam fixtures,
sem consultar o daemon residencial.

## Falha na atualização de dependências Node-RED

O diagnóstico sanitizado reconhece o nó `daily_update_dependency_parse_result`
(Normalizar resultado npm) e o motivo fechado
`repository_dependency_validation_failed` quando o recibo contém exatamente
`reason=nodered_dependency_validation_failed`. Um erro genérico permanece
`repository_dependency_update_failed`. Nome do pacote, identificador do pedido,
texto desconhecido e dados privados não são exportados pelo sanitizador.

Esse motivo localiza a etapa de validação; não identifica uma exceção interna
que não foi registrada. A ausência de campo `rollback` é desconhecida, não
confirma reversão. Reconciliar o recibo original antes de qualquer novo reparo;
não repetir atualização em produção apenas para tentar reproduzir o erro.

Fonte, artefato gerado, funções carregadas e sanitizador instalado são camadas
separadas. Publicar o código não comprova implantação nem correção funcional.
Uma implantação revisada deve preservar todos os demais nós, propriedades,
credenciais e revisão da API, com verificação posterior e reversão própria.
O catálogo e a admissão atuais continuam sendo a autoridade dos efeitos.

## Administração pelo cliente MCP autorizado

As quatro ferramentas principais são:

| Ferramenta | Campos obrigatórios além de `host=raspberry` |
| --- | --- |
| `codex_task_create` | `operation_id`: 32 hex; `task_key`: chave até64 caracteres; `objective`: 1–4000 caracteres; `acceptance`: 1–1500 |
| `codex_task_send` | `operation_id`: 32 hex; `task_id`: ID da criação; `text`: 1–6000 caracteres |
| `codex_task_status` | `operation_id`: ID da criação ou envio; `kind`: `creation` ou `turn` |
| `codex_task_reconcile` | `operation_id`: ID; `result_hash`: SHA-256 exato do resultado persistido |

Para a delegação administrativa, a chave de tarefa começa com **`eva-admin-`**.
O prefixo seleciona o perfil expressamente autorizado na política root, não
um comando ou uma configuração fornecida pelo cliente. A identidade durável
registrada determina o perfil dos envios posteriores. Tarefas comuns preservam
o perfil restrito original; texto de uma tarefa comum não a promove.

O executor lê `AGENTS.md` e o contexto privado vigente em
`.local-state/eva-maintenance/ACTIVE-GOAL.json`, que aponta para o checkpoint
operacional. O operador mantém esse contexto fora do Git, com o escopo atual,
restrições e operações que exigem reconciliação. Ele não concede autoridade:
admissão, identidade, cotas e prazo continuam nas políticas seladas. Contexto
ausente ou contraditório mantém somente observação. Não encaminhar tarefas a
checkpoints históricos ausentes nem congelar uma validade antiga no prompt.
A alteração das instruções exige revisar os hashes transitivos existentes;
não muda o perfil ou dispensa a verificação real de cada efeito.

Procedimento:

1. Registrar objetivo, critérios, chave e IDs distintos de criação/envio no
   checkpoint central **antes** da chamada com efeito.
2. Criar uma vez; guardar o ID de criação e o ID real da thread retornada.
3. Confirmar identidade, durabilidade e prontidão pelo status. Criação não envia
   o objetivo nem comprova inferência. `notLoaded` não significa conclusão.
   `durable_ready` mantém a reserva até o primeiro envio. Não reconhecer uma
   criação saudável: a reconciliação de criação é reservada à ausência
   `missing_before_first_send` comprovada, sem envios anteriores.
4. Enviar uma vez com o ID de envio previamente registrado e `task_id` igual ao
   ID da criação. Instruir correção, validação real e recibo sanitizado.
5. Consultar o mesmo envio até obter estado terminal ou incerteza comprovada.
   Não criar outra tarefa em resposta a timeout de observação.
6. Validar o conteúdo do resultado; turno `completed` pode conter tarefa
   `blocked` ou `progress`. Guardar o resultado e hash no checkpoint.
7. Reconhecer o hash exato com `codex_task_reconcile`. Só então admitir outro
   trabalho serial. Uma repetição idêntica retorna o recibo, não reexecuta.

Limites compartilhados: 48 envios em24h, espaçamento mínimo60s, execução serial,
checagem de recursos e uso somente da assinatura incluída. IDs não são trocados
para escapar de bloqueio, orçamento, falha ou resultado incerto. O limite de
duas submissões do verificador fixo separado não foi zerado nem ampliado.

## Aceite do novo cliente

O primeiro aceite deve ser de leitura: confirmar UID nativo, UID administrativo,
propriedade root das políticas, prazo e orçamento. Não reiniciar serviços,
alterar privilégios ou produzir eventos de teste. A rota administrativa
comprovada nesta instalação usou:

```sh
/usr/bin/id -u
sudo -n -u USUARIO_ADMIN_DELEGADO /usr/bin/sudo -n /usr/bin/id -u
```

`USUARIO_ADMIN_DELEGADO` representa o binding local já autorizado.

Esses comandos pertencem ao executor local, não são ferramentas de shell do
MCP nem devem ser enviados como parâmetros de transporte. Se a autenticação
local não estiver disponível, parar e informar o requisito exato; não capturar
senha nem usar Docker como contorno.

Também testar repetição com os mesmos IDs e parâmetros: deve retornar os
mesmos IDs de thread/turno com `duplicate=true`. Guardar o recibo terminal antes
do reconhecimento. O aceite atual passou por criação, envio, resultado,
reconciliação e duplicatas reais pelo cliente MCP remoto, com uma inferência.

### Aplicação e reversão Node-RED comprovadas

O [recibo sanitizado](../../scripts/raspberry-mcp/nodered-controlled-deployment.acceptance.json)
registra aplicação, reversão e reaplicação por tarefas MCP reais. O pacote altera
seis corpos de Function nodes: quatro adaptadores do observador do host, o
terminal dry-run e dois fragmentos de diagnóstico já publicados que ainda não
estavam carregados. As demais propriedades, ligações e geometria permanecem
iguais. O hash carregado e o persistido foram conferidos em cada fase, com os
horários de início dos sete serviços residenciais preservados.

Cada fase executou reset, baseline, falha, confirmação, repetição para dedupe,
recuperação e limpeza no runtime Node-RED, pelo mesmo caminho de decisões até o
terminal compartilhado. Os recibos correlacionados trazem `simulated: true` e
`dispatched: false`; nenhuma entrega de notificação foi usada como teste.
Isso comprova a transação controlada e o replay nativo. Entrega natural Events,
consumo pelo cliente MCP autorizado, recuperação de integrações e continuidade de 24h exigem suas
próprias evidências.

A rota delegada deve ser explícita no comando selado. UID numérico observado
não comprova, sozinho, autorização para `sudo` direto. A tentativa direta foi
recusada antes do helper; a rota dedicada já aprovada executou o pacote. Não
alterar sudoers ou solicitar senha para corrigir essa diferença de invocação.

Consultar andamento pode preencher o cache de resultado com `inProgress`.
O [gate compartilhado](../../scripts/raspberry-mcp/runtime-source/administrative-recovery/scoped_task_admission.py)
admite essa observação somente para o envio esperado, tarefa/hash/turno exatos,
schema fechado de quatro campos e `completed_at: null`. Resultados terminais,
desconhecidos, malformados, turnos diferentes e outras reservas pendentes
continuam bloqueando. A regressão reproduz a recusa do gate anterior, e os
recibos de reversão/reaplicação confirmam esse caso no runtime. O bundle
original aplicado é preservado; a revisão do protocolo confere seu selo e
payload antes de prosseguir, com novos IDs para envios comprovadamente recusados
antes de qualquer intent. IDs consumidos não são reaproveitados para uma nova ação.

As fontes do [controller fixo](../../scripts/raspberry-mcp/runtime-source/administrative-recovery/apply_nodered_dry_run_receipts.py)
e do [cliente Admin API](../../scripts/raspberry-mcp/runtime-source/administrative-recovery/nodered_receipt_client.cjs)
permitem revisar CAS, intents anteriores a cada POST, barreiras de execução,
limpeza e revogação da sessão opaca. O cliente expõe somente os endpoints
necessários e injects sintéticos nomeados. Esses artefatos descrevem uma
transação consumida; não são um instalador genérico nem autorização para repetir
suas fases ou importar políticas locais de outro servidor.

O resultado da tarefa usa exclusivamente JSON com `operation_id`, `project`,
`state`, `summary` e `next_step`. `state` aceita somente `checkpoint`,
`progress`, `blocked` ou `complete`; `completed` e `failed` são inválidos para
o texto da resposta, mesmo quando aparecem no recibo externo da operação.
Dois JSONs soltos ou saída livre podem produzir
`answer_withheld`. Preserve o recibo terminal e reconcilie seu hash; se precisar
do relato, use um novo envio de checkpoint na mesma tarefa, explicitamente sem
ferramentas ou efeitos e dentro do orçamento. Confirme o relato com o estado do
componente. O leitor legado de threads aceita somente referências registradas;
não ampliar sua allowlist para ler uma tarefa recém-criada.

## Erros, atualização, recuperação e revogação

- `task_rpc_unconfirmed`, `send_unknown` ou `outcome_unknown`: preservar IDs e
  recibos; observar/reconciliar a identidade existente. Não repetir efeitos.
- `not_dispatched`: recusa anterior à chamada de envio; continua exigindo
  tratamento do recibo e do bloqueio. Não equivale a execução bem-sucedida.
- `thread_profile_changed`: a sessão efetiva apresentou uma diferença frente
  ao perfil autorizado para a criação. Preserve a recusa e a identidade da tarefa.
- `thread_profile_unconfirmed`: falta informação sobre o perfil efetivo ou a
  leitura corresponde a outra sessão da mesma thread. O pré-envio confere o
  projeto e a sessão com `thread/read` e `thread/resume` sem overrides de
  configuração. O vínculo persistido confirma a atribuição no momento em que foi
  gravada. Cada envio exige uma prova atual de prontidão e autorização.
- Um pré-envio histórico que deixou a transição do perfil como incerta só deixa
  de bloquear uma nova operação se o recibo da mesma thread comprovar que
  o envio não foi chamado e estiver reconciliado. Um envio com resposta
  incerta continua exigindo consulta pelo mesmo ID.
- Falha de coleta: conservar `unknown`; ausência de dados não prova recuperação.
- Catálogo local diferente do catálogo do chatbot: diagnosticar publicação do
  conector. Reinstalar o servidor ou repetir inferência não resolve esse fato.
- Atualização: comparar hashes atuais e manifestos, preservar bancos/recibos,
  exigir política root e aplicar somente destinos previstos. Não reaplicar
  instaladores históricos sobre a instalação atual. Não reiniciar a casa para
  carregar uma atualização do MCP.
- Recuperação: preservar estado durável e verificar serviços funcionalmente.
  Restore de arquivos não comprova restauração de serviços.
- Revogação de tarefas: `codex_task_revoke` bloqueia novas admissões e conserva
  observação/recibos; não interrompe automaticamente um turno já em execução.
- Revogação da rota administrativa: administrador remove a concessão temporária
  em `/etc/sudoers.d/<CONCESSAO_APROVADA>`, preservando os recibos.
  A remoção não encerra automaticamente processos root já iniciados.
- Revogação de cliente: remover o acesso ao transporte/chave/conta específica;
  não revogar por acidente a assinatura ou o túnel compartilhado de outros
  clientes. A identidade compartilhada atual não oferece revogação por chatbot.

<a id="reconciliar-control_socket_changed-sem-reiniciar-o-codex"></a>

## Reconciliar `control_socket_changed` sem reiniciar o Codex

O adaptador confere o dispositivo/inode do socket e o PID/UID obtidos por
`SO_PEERCRED` antes de cada RPC. Um daemon substituído pode publicar outro
inode no mesmo caminho. O alias continuar válido e o serviço estar online não
atualizam a autorização Root. O cliente abre uma conexão por consulta; esse
caso não exige apagar um cache ou reiniciar o daemon.

Compare o listener publicado no perfil autorizado com a origem do bind mount,
proprietário, modo `0600`, identidade do processo, início do processo e
executável instalado. Leia somente as referências autorizadas, sem retomar
threads. A documentação do
[App Server](https://learn.chatgpt.com/docs/app-server#read-a-stored-thread-without-resuming)
distingue `thread/read` de `thread/resume`: a leitura de metadados não carrega
a thread. `notLoaded` não comprova conclusão nem bloqueio. Conserve separados
o estado atual, o último resultado registrado e falhas de observação.

O helper puro
[`control_binding_review.py`](../../scripts/raspberry-mcp/runtime-source/administrative-recovery/control_binding_review.py)
planeja somente a substituição revisada de PID/inode e seus pins: política
legada, hash dessa política na política de tarefas e hashes das duas no
catálogo de reparos. Ele preserva datas de aprovação, validade, boot, referências,
limites, código e campos futuros. Não descobre sockets, escreve, envia RPC ou
renova autorizações. A aplicação exige pacote Root protegido, prévia contra os
bytes originais, nova conferência do mesmo peer, locks e intent anterior à
troca. Conserve os backups e consulte o estado após perda de retorno; não
repita a aplicação nem reenvie operações incertas.

O [aceite da reconciliação](../../scripts/raspberry-mcp/control-binding-review.acceptance.json)
registra duas rodadas de `status`/`read` nas três referências, paginação completa
do inventário permitido e preservação dos registros de operações. Um registro
antigo sem metadados confirmados permanece desconhecido. A correção desse
vínculo não amplia a concessão nem comprova a execução atual de todas as tarefas.
