# Contrato determinístico de backup e restauração

[English](RESTORE_CONTRACT.en.md)

## Autoridade e limites

`restore/private-state-manifest.yaml` é a autoridade versionada sobre o estado
privado necessário para reconstruir a instalação. O arquivo usa o subconjunto
JSON compatível com YAML 1.2 para permitir parsing determinístico com Node.js
puro. Ele é validado por `restore/schema.json`.

O manifesto não contém valores privados. Para cada item ele registra nome
lógico, componente, módulo, origem/destino relativos ou externos, obrigação,
criticidade, owner, grupo, permissões, modo de consistência, serviços que
precisariam estar parados, dependências, ordem, comportamento de instalação
nova/restauração, checksum, validação e política Git.

O Git continua sendo a autoridade para código/configuração pública; o bundle
privado é externo, criptografado e nunca deve ficar no checkout. Os comandos
desta etapa não criam backup a partir do runtime nem iniciam containers.

## Estrutura do bundle

```text
bundle-externo/
├── bundle.json
├── manifest.yaml
├── checksums.json
└── components/
    └── <logical_name>/
        └── payload
```

Se `bundle.json` tiver `unpublished_commits`, o pacote traz commits que ainda não
estavam no GitHub. Num clone da `main` pública, confira o SHA-256 informado e
rode `git fetch CAMINHO/unpublished-commits.bundle HEAD`. O commit obtido em
`FETCH_HEAD` deve ser igual a `repository_commit`.

`bundle.json`, validado por `restore/bundle.schema.json`, registra:

- versão do schema;
- commit e branch/release do repositório;
- criação UTC e arquitetura;
- versões de componentes e digests de imagens quando conhecidos;
- módulos habilitados e componentes incluídos;
- checksum do manifesto e referência a `checksums.json`;
- estado de verificação e método de criptografia externa.

Ele nunca registra chave de criptografia, senha, segredo ou token.
`checksums.json` usa SHA-256 por arquivo e preserva somente metadados necessários
à validação/aplicação. O diretório inteiro deve receber criptografia autenticada
antes de armazenamento ou transporte fora do host.

## Componentes e consistência

O manifesto separa o núcleo obrigatório de estado condicionado a módulos. O
núcleo inclui configuração privada, bindings, secrets/estado do Home Assistant,
credenciais do Node-RED e credenciais do Mosquitto. Banco do Recorder, contexto
Node-RED e persistência MQTT podem ser recriados, mas são preservados quando
necessários ao objetivo de recovery.

Zigbee exige que configuração, banco e backup do coordenador pertençam ao mesmo
snapshot parado. Matter e Portainer são diretórios indivisíveis. Volumes de
autenticação de agentes e identidade SSH são estado externo: aparecem no plano,
mas exigem procedimento separado e aprovação específica; a engine não os copia
silenciosamente.

`service_must_be_stopped` é requisito do plano, não autorização para parar um
serviço. A coordenação operacional ocorre fora destes comandos.

## Comandos sem escrita

```bash
make backup-plan
make backup-verify BACKUP_DIR=/caminho/externo
make restore-plan BACKUP_DIR=/caminho/externo
make restore-verify BACKUP_DIR=/caminho/externo
```

`backup-plan` não lê conteúdo privado nem copia dados. Ele mostra somente nomes
lógicos/mascarados, dependências, consistência, ordem e serviços envolvidos; o
tamanho fica como dependente da instalação porque o runtime não é inspecionado.

Os comandos `*-verify` validam schemas, checksum do manifesto, checksums de
payload, contagem de bytes, presença dos componentes obrigatórios, módulos,
estrutura e ausência de symlinks. `restore-plan` adiciona commit, arquitetura,
digests, espaço disponível, owner/grupo/permissões e conflitos de destino.

## Apply e rollback

`restore-apply` não faz parte do fluxo automático. Ele exige:

```bash
make restore-apply \
  BACKUP_DIR=/caminho/externo \
  DESTINATION=/destino/revisado \
  CONFIRM=RESTORE_PRIVATE_STATE
```

A engine sempre recusa `/`, o diretório home, a raiz do repositório e ancestrais
do repositório. Somente canários sob o diretório temporário são allowlisted.
Outro destino exige adicionalmente:

```text
ALLOW_NON_CANARY=I_UNDERSTAND_NON_CANARY_DESTINATION
```

Isso não substitui aprovação humana. Antes da primeira cópia, a engine verifica
bundle, compatibilidade e espaço. Cada conflito recebe snapshot em área de
rollback; no primeiro erro, itens já tocados voltam ao estado anterior. Logs e
saída contêm apenas metadados e nomes lógicos.

## Teste sintético

```bash
make restore-test
```

O teste cria bundle e destino exclusivamente em diretórios temporários. Ele
prova schema, ordem, checksums, permissões, restauração, rejeição de checksum
incorreto, componente obrigatório ausente, contrato de destino alterado,
destinos perigosos e rollback após falha injetada. Nenhum caminho residencial é
lido ou modificado.

## Recuperação do contexto da IA

Depois de infraestrutura e configuração validadas:

```bash
node scripts/ai-context-recovery.mjs --commit <commit-restaurado>
```

O checker confirma o commit, `AGENTS.md`, `MEMORY.md`, índice canônico e somente
as memórias temáticas selecionadas (por padrão, `restore`). Outros temas podem
ser passados por `--topics tema-1,tema-2`. Ele nunca lê `.agent-history/`, `.claude/`,
runtime privado de `.codex/` ou `.local-secrets/`. Conhecimento necessário que
exista somente ali deve ser reportado como `knowledge_not_versioned`.

O prompt coordenador é `prompts/restore-smart-home.prompt.md`. A sequência é:

```text
infraestrutura restaurada
→ configuração validada
→ commit identificado
→ arquivos de instruções e índices lidos pelo checker
→ arquivos de memória selecionados disponíveis no commit
→ recuperação e uso pelo agente ainda dependem da nova sessão
```

## CLI de agente

No ambiente em que este contrato foi validado, `codex`, `claude`, `openai` e
`chatgpt` não estavam instalados como comandos. Por isso o projeto não publica
uma flag não verificada. Use a interface oficial disponível e envie exatamente:

```text
Leia e execute integralmente prompts/restore-smart-home.prompt.md
```

Quando uma CLI for instalada, valide `--help` e `--version` no próprio ambiente
antes de documentar uma invocação de uma linha. Nunca passe secrets em argv.

## Limitações

- O backup externo real e a restauração estrutural isolada foram executados;
  serviços restaurados não foram iniciados e dispositivos não foram testados.
- A primeira execução agendada, em 14 de outubro de 2026, falhou antes de criar
  uma nova cópia externa: a captura consistente reiniciou o Home Assistant e o
  pedido `backup/generate`, feito 15 segundos depois, encontrou o Backup Manager
  ainda em `blocked` durante a inicialização. Nenhuma cópia Compose nova foi
  criada, nenhuma retenção ocorreu e nenhum update foi liberado. O worker agora
  consulta `backup/info` e aguarda `idle` por até 180 segundos, falhando fechado
  com diagnóstico específico se a inicialização não terminar, se outro backup
  continuar ativo, se a consulta falhar ou se houver erro de agente. Há somente
  um pedido de geração depois da prontidão.
- A configuração versionada transfere a cadeia Git -> backup externo verificado
  -> updates para 01:00 no `TZ` do Node-RED (BRT nesta instalação), mantendo o
  limite de 10 minutos da captura. A janela
  antecede as rotinas das 03:00 e o backup automático do HA entre aproximadamente
  04:45 e 05:45 e a manutenção de storage das 06:23. O fluxo foi carregado no
  Node-RED em 14/10/2026. Não foi executado ciclo manual para validar a correção;
  o primeiro ciclo automático nessa janela e a retenção integrada ainda não
  foram observados em produção.
- Volumes de autenticação dos agentes e identidade SSH continuam fora do bundle
  padrão e exigem procedimento separado.
- Compatibilidade marcada como diferente exige revisão; não há migração
  automática de banco, registry, fabric ou rede Zigbee.

## Identidade do destino em um guest isolado

As APIs programáticas `restorePlan` e `applyRestore` aceitam `targetFacts`
opcional com exatamente `repository_commit`, `architecture` e
`container_image_digests`. O launcher confiável deve obter esses fatos da
revisão pública e das imagens verificadas que realmente compõem o destino,
selando-os antes de admitir o backup. Nunca use os metadados do próprio backup
como identidade independente do destino.

Nesse modo, o planner não invoca Git nem lê o Compose local. Exige commit
conhecido, arquitetura igual à do processo e mapa não vazio de digests; campos
ausentes, desconhecidos, adicionais ou getters são rejeitados. Todo serviço
registrado no backup precisa ter identidade no mapa. Revisão, arquitetura ou
digest incompatível continuam impedindo `applyRestore`. Não existe opção para
ignorar diferenças. Checksums, manifesto canônico, cobertura, espaço, destino,
confirmações e rollback continuam obrigatórios. Sem `targetFacts`, a API e a
CLI mantêm o comportamento anterior.

## Evidência necessária para recuperação real

Um backup Git ou arquivo local do Home Assistant não comprova backup privado
fora do host. Verificar separadamente localização independente, data UTC da
cópia concluída, criptografia autenticada, disponibilidade da chave por canal
separado, cobertura de cada item do manifesto e recibo do último restore.
Metadados `protected`/senha configurada não provam decriptação bem-sucedida nem
integridade da cópia externa. Arquivo `.tar` do HA não é automaticamente bundle
`private-state-v1` e não cobre volumes dos demais containers.

Plano para ensaio real, sujeito a autorização antes de transferir dados:

1. Identificar backup externo e chave sem imprimi-los; mapear lacunas contra o
   manifesto, incluindo Recorder, credenciais/contexto Node-RED, MQTT, conjunto
   Zigbee, Matter e volumes externos. Não produzir snapshot inconsistente dos
   bancos em uso; qualquer parada exige janela aprovada.
2. Aprovar destino descartável fora da produção, com espaço e permissões
   restritas, sem rede residencial/Internet, USB, serial, Bluetooth, host network
   ou socket Docker da produção. Isolar antes de decriptar/copiar. Não ligar
   controladores restaurados a dispositivos reais.
3. Verificar decriptação e integridade no destino. Se o formato for nativo HA,
   validar por seu procedimento compatível e preparar, separadamente, a cobertura
   dos demais itens; não renomear o arquivo para fingir compatibilidade.
4. Para bundle compatível, executar `backup-verify`, `restore-plan` e
   `restore-verify`; revisar commit, digests, cobertura, espaço e conflitos.
   Executar `restore-apply` somente com autorização explícita para esse destino.
5. Validar bancos/registries e pares de credenciais offline. Inicialização de
   serviços, se necessária, somente no isolamento aprovado; não executar Compose
   residencial sem remover capacidades, rede e dispositivos físicos.
6. Registrar privadamente data, cobertura, checksums, resultado e limitações;
   publicar somente conclusão sanitizada. Definir descarte seguro das cópias de
   ensaio. Sucesso sintético e existência do arquivo nunca substituem esse recibo.

## Prontidão dos serviços e ensaio neutro de isolamento

O parser [`guest_archive.py`](../restore/guest_archive.py) prepara separadamente
o bundle Compose e o snapshot completo do Home Assistant no filesystem finito
do guest. O snapshot HA exige Recorder não vazio e os registros de identidade;
backups aninhados não são extraídos, mas continuam na leitura autenticada.
Links, objetos especiais, sparse files, caminhos inseguros, duplicatas e limites
de expansão são rejeitados. Um selo só é escrito após consumir toda a cauda do
stream securetar v3. Saída parcial de falha fica em quarentena até a limpeza
da operação isolada; não autoriza execução nem repetição automática.

O leitor usa buffer limitado para o stream criptográfico e `gzip.GzipFile` para
descompressão incremental. Isso evita cópias repetidas de grandes buffers ao
ignorar membros muito comprimidos no modo gzip streaming de `tarfile`. O CRC e
o trailer gzip também são conferidos antes do selo; o consumo integral da
cauda autenticada continua obrigatório, inclusive dos bytes antecipados pelo
buffer. Essa preparação não amplia os limites nem a autorização do chamador.

O adaptador puro [`qemu_io.py`](../restore/qemu_io.py) permite limitar o disco
finito conhecido a um I/O thread com exatamente dois workers precriados. Ele
altera somente o slot `/disk/data.raw` esperado, exige o sandbox existente com
`spawn=deny` e rejeita outro caminho, slot duplicado ou perfil já instalado.
Isso reduz a reserva potencial de stacks de workers sem relaxar o sandbox.
O módulo não executa QEMU nem verifica a contenção: o launcher continua
responsável por selar o código, imagens e identidades, conferir os limites
nativos, mounts e processos e registrar cada execução. Os testes desse
adaptador verificam argumentos; não comprovam prontidão de serviços.

Esse módulo não lê chaves do host, transfere arquivos ou concede acesso a VM,
rede ou rádio. Seus testes usam arquivos sintéticos e não comprovam restauração
privada. O chamador ainda precisa verificar o bundle canônico, as identidades
entre snapshots e a prontidão real de cada serviço nos critérios abaixo.

O contrato em [`restore/service-recovery-contract.mjs`](../restore/service-recovery-contract.mjs)
mantém os sete papéis e os critérios de `offsite-backup.mjs::serviceReady`:

| Serviço | Evidência adicional a processo em execução, sem restart |
| --- | --- |
| Home Assistant | Healthcheck nativo saudável |
| Node-RED | Novo `Started flows` e HTTP 200 em `/auth/login` |
| Mosquitto | Conexão MQTT autenticada com credenciais restauradas |
| Portainer | TCP 9000 |
| AppDaemon | TCP 5050 |
| Matter Server | TCP 5580 |
| Zigbee2MQTT | Novo `Zigbee2MQTT started!` e bridge MQTT `online` |

Essas observações devem vir dos processos restaurados. O avaliador puro não as
coleta e não comprova recuperação por receber valores booleanos. O planejamento
exige decriptação autenticada do HA com Recorder, bundle Compose canônico,
verificação das identidades entre as superfícies e os escopos específicos de
chave e coordenador. Aprovação e verificação de arquivos não são recibo de
recuperação funcional.

[`service-recovery-isolation-probe.mjs`](../scripts/service-recovery-isolation-probe.mjs)
executa somente dois programas Python fixos, sem dados restaurados. Um container
usa `network none`; o outro compartilha exclusivamente esse namespace. O ensaio
verifica loopback, ausência de rotas, aliases dos sete papéis, capabilities
zeradas, `no-new-privileges`, CPU de 0,05 e limite de 16 processos por container.
Não admite mounts, dispositivos, portas publicadas, imagem com volumes declarados
ou download de imagem. A raiz é somente leitura e cada programa expira em
120 segundos. Criação e limpeza usam intents exclusivos, identidade exata e
inventário para confirmar ausência; resultado incerto exige reconciliação.

O backend padrão exige cgroup de memória de 64 MiB. Quando esse controlador não
existe, o ensaio pode ser preparado separadamente com `python_rlimit_as`: o
primeiro comando do programa fixo reduz os limites soft/hard de `RLIMIT_AS` a
64 MiB, antes dos demais imports. O processo verifica o limite e rejeita uma
alocação maior. Esse modo exige conferir o programa e o entrypoint exatos e
restringe somente os programas Python do ensaio; não limita containers de
aplicações restauradas. Não há seleção automática de backend. A CLI Docker
não aceita `--ulimit as`; não use essa opção como garantia.

O módulo não instala executor nem concede acesso root: o chamador revisado deve
validar autorização vigente, selar fontes, adquirir locks, conferir recursos e
persistir recibos. O [aceite sanitizado](../restore/service-recovery-isolation.acceptance.json)
registra a prova neutra e limpeza reais. Nenhum dos sete serviços restaurados foi
iniciado. O ensaio não autoriza nova leitura de chave, transferência, acesso a
rádio, parada residencial ou operação após expirar a autoridade.

A [fronteira de processos dos ensaios](../restore/PROCESS_BOUNDARY.md) possui
provas nativas separadas de limites, watchdog e OOM no guest. Seu
[aceite de recursos](../restore/process-boundary.acceptance.json) usa somente
software público, sem chave, backup, dispositivo físico ou aplicação restaurada.
Ele não substitui os sete aceites funcionais nem autoriza acesso adicional.
TCG não é tratado como garantia de segurança de guest; a contenção externa
continua exigindo revisão própria antes de admitir dados privados.

## Preparação de backup externo no OneDrive

O exemplo público desativado fica em
`restore/offsite-backup-policy.example.json` e classifica os 20 itens do
manifesto em três superfícies. A política efetiva de cada instalação fica em
`.local-secrets/offsite-backup-policy.json`, ignorada pelo Git e com modo 0600.
Sem ativação explícita e comprovantes de verificação, o ciclo falha fechado.
Os comandos `plan` e
`measure` não copiam conteúdo privado; somente o ciclo agendado realiza a captura
aprovada:

Antes de `git pull` ou `make bootstrap` numa instalação que ainda usa o antigo
arquivo versionado, copie sua política **no checkout antigo**, sem sobrescrever
um destino existente:

```bash
set -eu
test -f restore/offsite-backup-policy.json
test ! -L restore/offsite-backup-policy.json
install -d -m 700 .local-secrets
test ! -L .local-secrets
if test -e .local-secrets/offsite-backup-policy.json; then
  cmp restore/offsite-backup-policy.json .local-secrets/offsite-backup-policy.json
else
  install -m 600 restore/offsite-backup-policy.json .local-secrets/offsite-backup-policy.json
fi
test ! -L .local-secrets/offsite-backup-policy.json
test "$(stat -c %a .local-secrets/offsite-backup-policy.json)" = 600
cmp restore/offsite-backup-policy.json .local-secrets/offsite-backup-policy.json
```

O procedimento é idempotente e não substitui uma política privada divergente.
Confirme a cópia antes de aplicar a atualização; após ela,
`node scripts/migrate-offsite-policy.mjs` verifica o destino sem alterá-lo.
Um clone novo recebe
o exemplo desativado no bootstrap e não tem autorização de upload. A remoção
do arquivo versionado não apaga suas versões antigas do histórico Git; avalie
o histórico antes de publicar uma distribuição nova.

- Home Assistant: integração oficial **OneDrive** para `secrets.yaml`,
  `.storage` e Recorder. Ela pede `Files.ReadWrite.AppFolder`, `offline_access`
  e `openid`, grava somente na pasta de aplicativo e mantém criptografia de
  backup habilitada. A opção **Delete files permanently** deve continuar
  desligada. Backups completos do HA não pertencem à retenção Compose.
- Demais serviços Compose: conjunto datado derivado dos nomes lógicos do
  `private-state-v1`, capturado por grupos consistentes. Cada grupo com
  `service_must_be_stopped` exige janela aprovada; a janela diária descrita
  abaixo fornece essa autorização, com teto de 10 minutos. Depois da captura e
  verificação, o conjunto é incluído em um
  backup nativo protegido do Home Assistant, remoto apenas, com o banco do Recorder, usando o
  mesmo agente OneDrive e sem ampliar escopos.
- Volumes de autenticação dos agentes e identidade SSH: exportação e restore
  separados, com aprovação específica; não entram no bundle padrão.

Ative `compose_bundle.homeassistant_wrapper.include_database` na política
privada antes do ciclo diário. Sem essa autorização a captura para antes de
interromper serviços. Exija o recibo remoto exato com banco incluído. Os
registros antigos cobrem apenas cópias sem banco. A retenção funciona em
observação. A captura especial atualiza a observação do MCP com origem
`recovery` e preserva o resultado regular. A falha de restauração substitui
o resultado observado do teste. Compare os hashes dos pacotes antes de afirmar
cobertura. A verificação dos arquivos não comprova o início dos serviços.

Os comandos abaixo são somente leitura. `measure` percorre metadados de tamanho,
não imprime caminhos privados e marca componentes ausentes ou ilegíveis:

```bash
make offsite-backup-plan
make offsite-backup-measure
node scripts/offsite-backup.mjs retention-dry-run
make offsite-backup-verify BACKUP_DIR=/caminho/do/bundle-compose
```

O verificador exige que o bundle contenha exatamente todo o subconjunto Compose
aprovado. O manifesto embarcado inclui também o fechamento de dependências que
será satisfeito pela superfície HA separada, e cada item conserva byte a byte o
contrato canônico; um manifesto parcial autocriado pelo backup não pode autorizar
a si próprio.

O transporte principal não instala `rclone`, não cria outro OAuth e permanece no
escopo `Files.ReadWrite.AppFolder` já concedido ao Home Assistant. A action
genérica `onedrive.upload` foi rejeitada porque não oferece download suportado
para o roundtrip. `rclone` permanece fallback não configurado e só pode ser
considerado com autorização separada; `sync`, exclusão genérica e escopos
`Files.ReadWrite.All`/`Sites.Read.All` continuam proibidos. A única remoção
automática permitida é a retenção estrita da série Compose descrita abaixo.

`restic` sobre backend rclone permanece apenas alternativa se quota, tamanho ou
janela de upload tornarem bundles datados inviáveis. Ele reduz repetição entre
snapshots, mas acrescenta um repositório próprio: restore passa a exigir restic,
rclone, senha do repositório e configuração de acesso compatíveis. Não habilitar
essa dependência enquanto bundles simples forem pequenos e verificáveis.

O kit de emergência e a senha do backup do HA precisam permanecer fora do host
e do OneDrive protegido por eles. Perder a chave impede decriptar backups
compatíveis antigos. Nunca guardar esse material dentro do próprio bundle.

### Fluxos ativos do Node-RED na cópia

`nodered_flows` copia o `nodered/flows.json` ativo. O arquivo versionado pode
ser diferente do grafo instalado, então só o Git não recupera a casa. A captura
acontece com o Node-RED parado, junto de `nodered_credentials` e
`nodered_context`.

A política privada decide quando ele entra. Enquanto `compose_bundle.coverage`
não lista `nodered_flows`, o ciclo mantém os 13 componentes anteriores. Quando
lista, o bundle tem 14. O `last_verified_external_backup` registrado não é
reescrito: a política declara a diferença em
`compose_bundle.added_since_last_verified: ["nodered_flows"]`. Qualquer outro
nome, ou uma contagem que não feche, interrompe o ciclo. Remova esse campo
quando um novo teste manual de ida e volta registrar 14 componentes.

Ative nesta ordem. Cada etapa mantém o ciclo da noite funcionando:

1. O Node-RED aceita 13 ou 14 componentes em `atualizacoes_diarias`.
2. Os arquivos do host: `offsite-backup.mjs`, o manifesto,
   `offsite-continuity.py` e `backup_results_status.py`. A cópia segue com 13.
3. A política privada. A próxima cópia tem 14.

Para voltar, desfaça na ordem inversa. Guarde a política anterior: um bundle é
conferido pela cobertura com que foi capturado, então um bundle antigo de 13
componentes precisa da política de 13.

A restauração grava `.local-state/nodered-flows-restored/flows.json` e nunca
substitui o `nodered/flows.json` versionado. Para recuperar o grafo exato, pare
o Node-RED, compare os dois arquivos, copie o restaurado sobre
`nodered/flows.json` com o mesmo dono e modo e inicie com as credenciais do
mesmo bundle.

### Ponto exato de ação do responsável

Antes de qualquer transferência, confirmar cobertura, conta Microsoft pessoal,
pasta dedicada do bundle, quota e janela de parada. Em 13 de outubro de 2026,
às 12:12 BRT, uma consulta autenticada à API WebSocket do HA, sem exibir tokens,
chaves ou identificadores da conta, confirmou uma única integração pessoal
OneDrive carregada, sem reparo pendente, e seu agente de backup alcançável. O
destino não estava selecionado no agendamento e estava inicialmente como **não
protegido**. A API suportada alterou apenas `protected` para `true`; comparação
antes/depois confirmou que agenda, seleção automática e retenção não mudaram.

Às 12:15 BRT, uma cópia manual exclusiva para esse destino terminou e foi
relistada pelo próprio agente OneDrive com 549.232.640 bytes, `protected: true`,
configuração do Home Assistant e banco de dados incluídos. Os dois backups
locais anteriores permaneceram presentes.

Às 13:14 BRT, um segundo backup remoto protegido incorporou o bundle consistente
dos 13 componentes Compose. O agente registrou 426.147.840 bytes, sem banco de
dados e sem nova cópia local. O roundtrip baixou 426.137.600 bytes descriptografados,
validou 218 arquivos/3.199.322 bytes por checksum e restaurou os 13 componentes
somente em diretório temporário. O backup completo anterior também foi baixado:
549.222.400 bytes descriptografados, arquivo interno seguro, registros essenciais
válidos e `PRAGMA integrity_check = ok` no Recorder restaurado. Produção não foi
alterada e nenhum serviço restaurado foi iniciado; portanto o recibo prova
recuperação estrutural/de arquivos, não funcionamento residencial.

O banco persistente do MQTT ficou limitado a presença, checksum e captura
consistente com o broker parado, porque a imagem em execução não fornece
`mosquitto_db_dump`; ele não recebeu uma validação semântica independente.

Os dois backups locais e os dois remotos do ensaio foram preservados. O próximo
limite seguro é guardar o kit de emergência fora do host/OneDrive. A árvore do
Node-RED bloqueia updates até receber recibo completo. A tentativa agendada de
14 de outubro de 2026 falhou antes do backup externo porque o Backup Manager
permaneceu `blocked` durante a inicialização do HA; não houve nova cópia,
retenção nem updates. O worker agora espera `backup/info` informar `idle` por
até 180 segundos antes de emitir um único `backup/generate`. A configuração
versionada move a cadeia para 01:00 no `TZ` do Node-RED (BRT nesta instalação),
com interrupção esperada de
aproximadamente 90 s, limite de 10 minutos e prioridade absoluta para religar
os serviços em caso de falha. O horário antecede as rotinas das 03:00, a janela
automática do HA de aproximadamente 04:45 a 05:45 e a manutenção de storage das
06:23. O gatilho das 01:00 no `TZ` do Node-RED foi carregado em 14/10/2026;
o primeiro ciclo automático nessa janela ainda não foi observado. Falta de quota ou de
prontidão deve falhar fechada, preservar as cópias existentes e bloquear os
updates seguintes.

A revisão somente de metadados das 14:30 BRT encontrou 769.658.139.443 bytes
livres de 1.104.880.336.896 bytes, com dois backups protegidos ocupando
975.380.480 bytes e quota `deleted` igual a zero. Às 14:43 BRT foi aprovada a
política de manter no máximo 90 backups Compose diários ou
90 dias, o que ocorrer primeiro, limitada exclusivamente à série diária Compose.
Com 426.147.840 bytes medidos por ciclo, 90 cópias ocupam 38.353.305.600 bytes;
somadas a um backup completo de referência do Home Assistant, a estimativa é
38.902.538.240 bytes, cerca de 5,05% do espaço livre atual. Esse total ativo não
inclui a lixeira: até 30 dias de remoções podem acrescentar temporariamente
12.784.435.200 bytes, levando o cenário combinado a 51.686.973.440 bytes, ou
6,72% do espaço livre medido.

A rotina só registra IDs criados por ela após verificar nome, data, estrutura,
agente único OneDrive, proteção e tamanho. A poda exige esse registro privado e
uma nova cópia externa totalmente verificada; se o registro faltar ou divergir,
falha fechada. Backups anteriores do HA, nomes apenas parecidos e quaisquer
outros arquivos nunca são adotados. A cópia verificada mais nova é sempre
preservada. A API do HA move somente candidatos elegíveis para a lixeira do
OneDrive; exclusão permanente e esvaziamento da lixeira são proibidos e a opção
de runtime é conferida antes de cada ciclo. A simulação de ativação encontrou
zero candidatos e executou zero remoções; nenhuma cópia foi apagada nessa
ativação.

## Retenção local com rollback verificado na nuvem

A etapa existente de backup externo do Node-RED executa a continuação
`scripts/rollback_cloud_daily.py` após concluir o backup diário. A política
privada fica em `.local-secrets/rollback-cloud-daily.json`, com proprietário do
executor, modo `0600`, hashes das fontes, ativação e revogação. O relatório do
backup publica `rollback_state`, `rollback_retired` e `rollback_reason`.

A seleção considera até 32 imagens Docker sem tags, com idade mínima de 24
horas. Contêineres ativos e parados, Compose, referências versionadas e imagens
registradas de restauração protegem seus respectivos IDs. Uma referência do
Compose fixada por digest continua protegida pelo próprio digest quando um pull
posterior move a tag e a imagem em uso fica sem nome (no armazenamento
containerd, o ID é o digest); referência por tag que não resolve ainda bloqueia
o ciclo. Falhas de leitura do Docker aparecem como `rollback_reason=docker_read_failed`,
não como `unexpected_failure_inspect_receipt`. Uma recuperação
Docker pendente suspende a retirada. O limite móvel é de duas imagens e 2 GiB
comprimidos por 24 horas. O executor adia o trabalho com menos de 2 GiB de RAM
disponíveis ou carga de um minuto acima de quatro.

Com pelo menos 6 GiB livres, o arquivo comprimido usa armazenamento temporário
próprio no host, mantendo piso de 4 GiB durante a escrita. O transporte privado
existente do PC pode servir de alternativa quando habilitado. A operação local
funciona sem a configuração ou conexão do PC. A validação do arquivo confere
manifesto, configuração, arquitetura e hashes dos blobs. O SDK OneDrive já
instalado usa a credencial interna com `Files.ReadWrite.AppFolder`. O arquivo
remoto é baixado integralmente e seu SHA256 é comparado ao arquivo exportado.

A retirada exige identidade revalidada, proteção das referências, locks,
recibo durável e correspondência das provas do arquivo e da nuvem. Cada imagem
tem operação estável. Um resultado incerto exige observar o mesmo recibo. O
arquivo temporário local só é retirado depois da confirmação remota e do
registro durável da retirada da imagem. A restauração consiste em obter o
arquivo exato, conferir SHA256 e carregá-lo no Docker. A validação do arquivo
comprova integridade do material de rollback. O funcionamento de um serviço
restaurado exige sua própria verificação.

O destino padrão dos backups nativos é configurado separadamente no Backup
Manager. A política operacional seleciona somente o agente OneDrive protegido.
A mudança de destino usa a API nativa e registra os valores anteriores e
posteriores, preservando os demais campos. `--dry-run` da continuação mostra
inventário, proteção e limites, com zero exportações, uploads ou retiradas. A
primeira execução agendada deve ser verificada pelo seu próprio recibo.

### Preparação em um fork

O modo local requer Docker Compose, Python 3, Node.js e a integração oficial
OneDrive configurada no Home Assistant, com pasta de backup disponível,
credencial AppFolder e espaço remoto. O destino e a autenticação pertencem à
instalação de quem fez o fork. O modelo de política contém somente limites,
identidades protegidas opcionais e hashes do código público.

Em um clone novo, prepare o modelo privado desativado e confira a prévia.

```bash
(
  set -C
  umask 077
  mkdir -p .local-secrets
  python3 -I -S -B scripts/rollback_cloud_daily.py --policy-template \
    > .local-secrets/rollback-cloud-daily.json
)
python3 -I -S -B scripts/rollback_cloud_daily.py --dry-run
```

Revise os limites, `protected_image_ids` e o escopo do executor antes de definir
`enabled` como `true`. `revoked: true` fecha o acesso dessa política. A opção
`allow_existing_pc_fallback` começa em `false`. Sua habilitação exige os bindings
do transporte privado existente, seu hash e a distribuição WSL já em execução.
A rota local usa exclusivamente os arquivos temporários e a integração do
próprio host. Logs operacionais, recibos privados, backups, tokens e dados de
contas ficam nos diretórios privados da instalação.

As regressões Python entram na validação canônica por
`scripts/rollback-cloud-maintenance.test.mjs`. Os testes usam arquivos e
backends fictícios. A prévia instalada e o recibo da execução diária têm
propósitos de verificação próprios.
