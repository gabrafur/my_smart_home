# Containers, dependências e operação

[Português (principal)](CONTAINERS.md) · [English](CONTAINERS.en.md)

Este documento é a referência atual do `docker-compose.yml`. O Compose é a
fonte de verdade para digests e detalhes exatos; este guia explica os motivos,
pré-requisitos e arquivos privados que não podem ser deduzidos apenas do YAML.

## Matriz da stack

| Serviço | Origem | Rede/porta | Persistência | Arquivos privados obrigatórios |
| --- | --- | --- | --- | --- |
| `portainer` | imagem por digest | `${HOST_LAN_IP}:9000` | `./portainer:/data` | volume inteiro para restaurar usuário e estado |
| `mosquitto` | imagem por digest | `${HOST_LAN_IP}:1883` | `./mosquitto/{config,data,log}` | `config/password.txt` |
| `homeassistant` | imagem por digest | `network_mode: host`, UI 8123 | `./homeassistant:/config`, status documental somente leitura | `secrets.yaml`, `.storage/`, bancos opcionais |
| `matter_server` | imagem por digest | `network_mode: host`, WebSocket em `127.0.0.1:5580` | `./matter-server:/data` | volume inteiro da fabric |
| `appdaemon` | imagem por digest | `network_mode: host`, UI somente em `127.0.0.1:5050` | runtime em `./appdaemon`, config em `./templates/appdaemon` | `.local-secrets/appdaemon-secrets.yaml` |
| `nodered` | imagem por digest | `${HOST_LAN_IP}:1880` | `./nodered:/data`, gatilho documental | `flows_cred.json` quando houver credenciais já configuradas |
| `zigbee2mqtt` | imagem por digest | `${HOST_LAN_IP}:8080` | `./zigbee2mqtt:/app/data` | `configuration.yaml`, banco e backup do coordenador |
| `ai-bridge` | build local | somente `127.0.0.1:8099` | volumes de autenticação e workspace | `.env` com token do bridge e, opcionalmente, OAuth |
| `docs-review-scheduler` | worker do mesmo build local do bridge | nenhuma porta publicada | workspace, autenticação Codex e `.local-state/docs-review` | chave SSH de escopo restrito e `known_hosts` fora do Git |
| `kia-uvo-codex-merge` | worker do mesmo build local do bridge | nenhuma porta publicada | checkout somente leitura, autenticação Codex e `.local-state/kia-uvo-merge` | chave SSH de escopo restrito e `known_hosts` fora do Git |

As portas publicadas usam `HOST_LAN_IP`. A ausência da variável faz o bind em
loopback. Home Assistant, AppDaemon e Matter usam rede do host porque dependem
de descoberta local, D-Bus ou acesso direto ao HA.

O frontend do Zigbee2MQTT pode não ter autenticação própria, dependendo do
`configuration.yaml` privado. Binding na LAN não substitui firewall: mantenha
1880, 1883, 8080 e 9000 restritas à LAN/VPN confiável. AppDaemon, o WebSocket
do Matter e o bridge permanecem em loopback.

O `ai-bridge` tem limite de 2 GiB (`mem_limit`), reserva de 256 MiB e
`oom_score_adj: 500`: sob falta de memória o kernel encerra o bridge antes do
Home Assistant, do Node-RED ou do MQTT. Sem limite, ele chegou a 3,7 GiB num
host de 8 GiB sem swap. O bridge lê os limites de uso do Codex por um único
`codex app-server` persistente, reciclado a cada 6 horas com encerramento limpo.
Iniciar um processo a cada 30 segundos relia cerca de 160 MiB de WAL do SQLite
a cada leitura e pressionava o cartão SD.

## Imagens e versões

Todas as imagens externas, inclusive a base do bridge, usam digest. Tags como
`stable` e `latest` aparecem somente na lista de canais consultada por
`scripts/docker-auto-update.mjs`; não são usadas para recriar containers
diretamente.

O bridge usa Node.js 22 Bookworm Slim, inclui Git/SSH/GNU Make para os workers
documental e de merge Kia UVO e fixa as versões do Claude Code e Codex no Dockerfile. Pacotes
Debian continuam vindo do repositório oficial durante o build, portanto o build
é determinístico para as partes críticas, mas não é uma reprodução byte a byte
de um snapshot APT.

### Estado do Matter

O serviço atual é o Python Matter Server 8.1, mantido temporariamente para não
arriscar a fabric existente. O projeto upstream está em modo de manutenção e o
servidor novo é baseado em matter.js. Home Assistant OS é o caminho oficialmente
suportado; o container autogerenciado exige rede IPv6/mDNS correta e é usado
aqui conscientemente.

Não troque a imagem nem apague `matter-server/` como parte de uma atualização
rotineira. Antes da migração:

1. faça backup do volume e do Home Assistant;
2. confirme o procedimento de migração da versão de destino;
3. teste em uma cópia do volume;
4. valide dispositivos Wi-Fi e Thread;
5. mantenha um rollback do volume e do Compose.

## Dependências do host

- Docker Engine 23+ e plugin Compose;
- `/run/dbus` para Bluetooth;
- rede IPv6 e mDNS funcionais para Matter/Thread;
- `/etc/localtime`, `/etc/os-release`, `/proc` e `/sys` para o Home Assistant e
  as métricas do host;
- `/usr/bin/vcgencmd` em Raspberry Pi. Em outro hardware, remova esse bind e
  desabilite os sensores que dependem dele;
- `/var/run/docker.sock` para Portainer e o bridge. Esse socket equivale a
  acesso administrativo ao Docker; não exponha esses serviços publicamente.

O GID do socket varia por host. Preencha `DOCKER_GID` com:

```bash
stat -c '%g' /var/run/docker.sock
```

O Compose adiciona esse grupo ao bridge em runtime. Os workers de documentação
e merge Kia UVO não recebem o socket, descartam todos os grupos suplementares
após um bootstrap curto e assumem
o UID/GID não-root que possui o checkout. Se necessário, cria uma identidade
local sem shell para o OpenSSH resolver esse UID. Nenhum GID fica gravado na
imagem.

## Variáveis por serviço

O Compose não usa mais `env_file` nos containers. Essa decisão impede que um
token de agente seja copiado para o ambiente do Node-RED sem necessidade.

| Variável | Consumidor | Obrigatória |
| --- | --- | --- |
| `TZ` | todos | não; padrão `America/Sao_Paulo` |
| `HOST_LAN_IP` | portas bridged | recomendada; loopback se ausente |
| `NODE_RED_ADMIN_*` | Node-RED | sim para editor protegido |
| `HOME_LAT/LON`, `GATE_LAT/LON` | fluxo de chegada | não; há degradação segura |
| `DOCKER_GID` | bridge | sim para comandos Docker |
| `AI_BRIDGE_TOKEN` | bridge e integração HA | sim para usar o endpoint |
| `CLAUDE_CODE_OAUTH_TOKEN` | CLI Claude no bridge | opcional se autenticado pelo volume |
| `HA_LONG_LIVED_TOKEN` | script no host | opcional; prefira arquivo em `.local-secrets/` |
| `WEEKLY_DOCS_REVIEW_*` | worker documental | branch/timeout têm padrão; caminhos SSH são obrigatórios |
| `KIA_UVO_MERGE_*` | worker de merge Kia UVO | timeout/push têm padrão; reutiliza os caminhos SSH restritos do worker documental |
| `REPO_UID`, `REPO_GID` | workers automatizados | sim; proprietário não-root do checkout |

O `ANTHROPIC_API_KEY` é explicitamente esvaziado dentro do bridge para evitar
que a CLI escolha por acidente a cobrança por API quando a instalação usa OAuth.

O timeout das conversas é de **900 segundos** tanto no bridge quanto no custom
component do Home Assistant. O Compose fixa `BRIDGE_TIMEOUT_MS=900000` para que
um valor antigo no `.env` não reintroduza a janela anterior de cinco minutos.
Se esse limite mudar, atualize os dois lados na mesma alteração.

Requisições da mesma combinação `agent:conversation_id` são serializadas; as
demais continuam paralelas. O bridge persiste o turno como `pending` antes de
iniciar o CLI, encerra o grupo inteiro de processos no timeout e recupera um
conflito de thread do Codex com uma única tentativa em sessão nova. Os detalhes
estão no [guia do bridge](CHAT_CLAUDE_CODE_HA.md).

## Dependências entre serviços

```mermaid
flowchart TD
    MQ[mosquitto] --> Z2M[zigbee2mqtt]
    MQ --> HA[homeassistant]
    MAT[matter_server] --> HA
    MQ --> NR[nodered]
    HA --> NR
    HA --> AD[appdaemon]
    HA --> BR[ai-bridge / integração]
    NR -->|gatilho semanal/manual| SCH[docs-review-scheduler worker]
    SCH --> GIT[remoto Git]
    NR -->|conflito Kia UVO| KIA[kia-uvo-codex-merge worker]
    KIA -->|branch codex/kia-uvo-*| GIT
```

`depends_on` não é health check. Após `docker compose up -d`, Home Assistant e
Node-RED podem levar mais tempo para aceitar conexões. Observe logs e valide as
integrações antes de considerar o deploy concluído.

O Home Assistant usa dois resolvedores DNS públicos explícitos e independentes.
Isso impede que uma recriação feita enquanto o `/etc/resolv.conf` do host está
temporariamente vazio deixe todas as integrações de nuvem indisponíveis. O
health check do container valida tanto DNS quanto a porta local 8123; confira
`docker compose ps homeassistant` e investigue imediatamente qualquer estado
`unhealthy`.

## Build, pull e inicialização

```bash
docker compose config --quiet
docker compose pull
docker compose build --pull ai-bridge
docker compose up -d
docker compose ps
```

O `up -d` padrão não inclui `docs-review-scheduler` nem
`kia-uvo-codex-merge`, que pertencem ao profile opcional `automation`. Ative-os
somente após preparar suas credenciais conforme
o [guia da revisão semanal](REVISAO_DOCUMENTACAO_SEMANAL.md).

O worker Kia UVO recebe do Node-RED apenas uma versão validada, trabalha em
clone descartável, limita alterações ao componente e ao metadado upstream e
pode publicar somente uma branch candidata única `codex/kia-uvo-*`. Ele não
altera `main`, não recebe Docker e não instala ou reinicia o Home Assistant.
Um worker de promoção no host revalida essa candidata e a tag oficial, exige
`main` limpo e atualizado, aplica a integração com backup e rollback, valida
as entidades e a biblioteca e somente depois cria o commit local e envia
`main`. Falhas antes da confirmação preservam a versão anterior; falhas de Git
depois da confirmação deixam um estado retomável sem reinstalar o runtime. Com
o envio de `main` confirmado, o promotor exclui a branch candidata temporária;
se essa limpeza falhar, ela é retomada sem reaplicar a integração.

O Home Assistant recebe `.local-state/docs-review` como somente leitura para
expor o sensor da rotina. Esse status operacional é regenerável, ignorado pelo
Git e não precisa entrar no backup privado.

O build do bridge precisa de internet para APT e npm. O pull precisa alcançar
Docker Hub e GHCR. Em ARM64 e AMD64, o digest de manifesto resolve a variante
correta da plataforma.

## Validação por serviço

```bash
docker compose ps
docker compose logs --tail=100 mosquitto zigbee2mqtt
docker compose logs --tail=100 homeassistant matter_server
docker compose logs --tail=100 nodered appdaemon
docker compose logs --tail=100 portainer ai-bridge
```

- Home Assistant: `http://IP_DO_HOST:8123` e check de configuração dentro do
  container.
- Mosquitto: publicação e assinatura autenticadas em um tópico de teste.
- Zigbee2MQTT: `zigbee2mqtt/bridge/state` retorna `online`.
- Monitoramento de infraestrutura: disponibilidade Zigbee está habilitada e os
  ciclos Zigbee e Internet são validados no Node-RED conforme o
  [guia específico](ZIGBEE_HEALTH_NOTIFICATIONS.md).
- Node-RED: editor exige autenticação e os testes de fluxo passam.
- Matter: integração HA conecta em `ws://127.0.0.1:5580/ws`.
- AppDaemon: log não contém erro de segredo ou carregamento de app.
- Portainer: onboarding ou estado restaurado aparece somente na LAN/VPN.
- Bridge: `GET /health` em loopback e uma chamada autenticada de teste.
- Worker documental: log confirma agenda gerida pelo Node-RED e `--check` confirma árvore limpa,
  branch e autenticação remota; veja a
  [revisão semanal](REVISAO_DOCUMENTACAO_SEMANAL.md).

## Backup e restauração

O Git cobre configuração, não estado. Faça backup privado e criptografado de:

- `.env` e `.local-secrets/`;
- `homeassistant/secrets.yaml`, `.storage/`, banco e backups necessários;
- `nodered/flows_cred.json` e arquivos de autenticação;
- `mosquitto/config/password.txt` e dados persistentes;
- `zigbee2mqtt/configuration.yaml`, `database.db` e
  `coordinator_backup.json`;
- `.local-secrets/appdaemon-secrets.yaml`;
- diretórios `matter-server/` e `portainer/`.
- credencial SSH exclusiva do worker documental, armazenada fora do checkout.

Não coloque esse arquivo de backup no repositório, mesmo criptografado, sem uma
política explícita de chaves e retenção.

A estrutura pública da preparação externa está em
`restore/offsite-backup-policy.example.json`, desativada. A política ativa de
cada instalação fica em `.local-secrets/offsite-backup-policy.json`, ignorada
pelo Git e com permissão 0600. Após configurar e verificar essa política, ela
pode ser inspecionada com
`make offsite-backup-plan` ou medida, sem copiar dados, com
`make offsite-backup-measure`. O Home Assistant usa a integração oficial
OneDrive e sua pasta de aplicativo. Os demais itens usam um conjunto datado
`private-state-v1` dentro de um backup nativo protegido do Home Assistant,
reaproveitando o mesmo escopo `Files.ReadWrite.AppFolder`; `rclone` permanece
somente fallback não configurado. Em 13 de outubro de 2026, o upload protegido
dos 13 componentes, o download, os checksums e a restauração isolada de arquivos
foram verificados. O teste estrutural do Home Assistant também validou arquivo,
registros essenciais e integridade SQLite do Recorder. O banco persistente do
MQTT ficou limitado a presença, checksum e captura consistente com o broker
parado, porque a imagem não fornece `mosquitto_db_dump`. O teste não iniciou
serviços restaurados. Cada grupo que
contém estado em uso preserva a janela de parada do manifesto. Consulte o
[contrato de restore](RESTORE_CONTRACT.md#preparação-de-backup-externo-no-onedrive).

## Atualização e rollback

```bash
node scripts/docker-auto-update.mjs daily --dry-run
sudo scripts/install-dietpi-daily-upgrade-helper.sh
scripts/install-daily-update-nodered-bridge.sh
scripts/install-storage-maintenance-cron.sh
scripts/install-git-backup-nodered-bridge.sh
```

A árvore preparada da aba `atualizacoes_diarias` recebe o sucesso do backup Git,
exige em seguida um recibo de backup externo protegido de todos os componentes da política
(13, ou 14 com os fluxos ativos do Node-RED) e só então executa quatro
subfluxos de host serializados e independentes: `DietPi`, `Home Assistant Core`,
`demais containers` e `Codex CLI`. O primeiro usa o helper root-owned para
`apt-get update`,
`apt-get --with-new-pkgs upgrade` e `/boot/dietpi/dietpi-update 1`. O segundo
resolve somente `ghcr.io/home-assistant/home-assistant:stable` e recria apenas
o serviço `homeassistant` quando o digest muda. O terceiro reconcilia Portainer,
MQTT, Matter, AppDaemon, Node-RED e Zigbee2MQTT e conclui com a manutenção segura
de storage. Não há reboot automático. Os demais containers seguem o Core concluído
e também o Core recusado pela trava de compatibilidade (`unsupported_*`,
`compatibility_unconfirmed`, `compatibility_probe_timeout`), que roda antes de
qualquer mudança no compose ou nos serviços; o aviso de falha continua. Qualquer
outra falha do Core segura os containers.

Os atualizadores da Alexa Media e da Kia UVO param o Home Assistant com prazo de
120 s (`scripts/home-assistant-planned-stop.mjs`). O padrão de 10 s do Docker
encerrava o processo à força antes de o recorder fechar o SQLite. Depois de uma
atualização confirmada, o aviso “Home Assistant iniciado” passa a dizer o motivo
do reinício e quanto a parada levou. O backup externo, a troca de imagens e a
atualização do firmware Zigbee também esperam até 120 s: o Zigbee2MQTT grava o
backup do rádio ao parar (cerca de 24 s, mais quando há módulos sem resposta).

O subfluxo Alexa Media verifica também a memória pública contra os arquivos
candidatos e os metadados da próxima versão, antes de chamar HACS ou parar o
Home Assistant. Uma evidência incompatível retorna `blocked` com motivo
`public_memory_invalid`: o canvas mostra “bloqueada, revisar memória pública/privacidade” e não pede
backup de uma instalação que não ocorreu. Do mesmo modo, os arquivos candidatos passam
pela verificação de privacidade do pre-push antes da instalação: uma versão que
traga imagem ainda não auditada (como os ícones `brand/` da 5.22.0) retorna
`blocked` com motivo `public_privacy_review_required` e os arquivos em
`privacy_findings` no `status.json`, em vez de ser instalada e depois quebrar o
backup Git. Depois de conferir os bytes com a tag oficial, inclua o hash em
`auditedUpstreamImages` de `scripts/privacy-check.mjs`. O worker nunca atualiza fingerprints
para ocultar divergências. Notas sobre contratos duráveis devem referenciar o
código e suas regressões, sem fixar a versão corrente em metadados que mudam a
cada atualização. Após sucesso de instalação, o fluxo solicita o backup Git;
a publicação continua sujeita à validação canônica do backup.


Antes de gerar a cópia, o worker consulta `backup/info`, aguarda `idle` por até
180 segundos e só então envia um único `backup/generate`; inicialização
persistente, outro backup ativo, falha de consulta ou erro de agente encerram o
estágio com diagnóstico específico e mantêm os updates bloqueados.

Captura consistente exige parar sete serviços (cerca de 28 segundos até os
containers voltarem e 53 segundos até a última sonda de prontidão na execução
observada). A cadeia roda às 01:00 no `TZ` do Node-RED, antes das rotinas das
03:00, da janela automática de backup do HA (aproximadamente 04:45 a 05:45) e
da manutenção de storage das 06:23. O limite de 10 minutos e a prioridade para
religar os serviços após falha permanecem. O registro de retenção fica em
`.local-secrets`, privado e gravável, com leitura de compatibilidade de um
registro legado existente.
A retenção aprovada limita somente a série Compose criada pela rotina a 90
cópias ou 90 dias. A poda ocorre exclusivamente após uma nova cópia externa
verificada, preserva a mais nova e exige correspondência exata com o registro
privado de IDs; backups anteriores do HA e outros arquivos nunca são adotados.
A série ativa é estimada em 38,4 GB, sem contar a lixeira. Remoções usam somente
a lixeira do OneDrive, nunca exclusão permanente ou esvaziamento; 30 dias podem
acrescentar temporariamente cerca de 12,8 GB. Na ativação, a quota `deleted` e o
dry-run indicaram zero, e nenhuma cópia foi removida. Sem espaço ou com qualquer
divergência, a etapa falha preservando as cópias e bloqueando os updates.
`.daily-maintenance.lock` impede concorrência entre backup e workers de atualização.

A etapa do Codex CLI roda depois dos containers e antes das dependências npm do
repositório. A ponte do host consulta a versão publicada de `@openai/codex`,
aceita somente uma versão semver válida, instala a versão exata no prefixo
pessoal `.local` e confirma a versão do binário. Se a confirmação falhar, tenta
restaurar a versão anterior. Após uma atualização confirmada, a etapa valida o
dono do socket Unix do App Server, encerra somente esse processo, inicia a nova
versão e confirma que o listener voltou. Um marcador privado mantém o reinício
pendente para a próxima execução caso o handoff falhe; execuções sem versão nova
não interrompem uma sessão saudável. Antes de instalar o binário e novamente
antes de encerrá-lo, a ponte consulta somente metadados de threads carregadas
e o estado de suas metas. Turno ou meta ativa, thread não carregada, paginação
incompleta ou coleta incerta adiam a operação com código 75. O pedido original
fica para retomada; um marcador já existente é preservado. Meta ativa também
protege o intervalo entre turnos. A leitura é um snapshot, não uma operação
atômica de drenagem do daemon. O caminho `test_mode` atravessa preparação,
roteamento e parser, mas termina no dry-run antes de consultar, instalar ou
reiniciar o pacote.

No mesmo tab, um inventário visual consulta todas as entidades `update.*` do
Home Assistant ao subir e, por padrão, a cada 30 minutos. Essas consultas são
somente detecção. Uma execução diária às 03:00, ou o botão manual de produção,
cria uma autorização efêmera que vale apenas para aquele inventário. O
intervalo é um parâmetro visual validado entre 5 e 1.440 minutos e alimenta o
`delay` nativo do loop. Switches nomeados encaminham Core, Alexa Media Player,
Kia UVO/Hyundai Bluelink, demais integrações HACS versionadas, firmware físico
e fontes desconhecidas para subfluxos distintos.

Alexa e Bluelink recebem sempre a versão exata anunciada pela entidade do Home
Assistant. O Alexa resolve a tag e o commit oficiais, compara o componente byte
a byte com a base registrada, aceita apenas deltas locais permitidos ou já
absorvidos pelo upstream, preserva licença e proveniência e só então instala.
Depois da instalação, reaplica o staging validado, reinicia somente o Home
Assistant e confirma versão, entidades registradas, Recorder e estado do
runtime; qualquer falha restaura componente e metadados. O Bluelink passa por
staging e overlay seguros; tanto compatibilidade quanto conflito em uma janela
autorizada solicitam o worker Codex isolado, e o host só promove após backup,
rollback, polling nativo e validação do runtime. Os workers Alexa e Bluelink
compartilham um lock para nunca alterar duas integrações HACS ao mesmo tempo.

As demais integrações versionadas continuam em `audit_only`: não recebem
`update.install` genérico. Firmware físico instala automaticamente a versão mais recente anunciada pela
integração, no canal já configurado. Inventários a cada 30 minutos passam pelos
mesmos gates de candidato recente (40 minutos), instalação em andamento e
dedupe por entidade/versão. O comando não fixa uma versão antiga. Ativar a
automação encerra somente o pedido de aprovação; não comprova instalação.
Falhas continuam no observador global. Fontes desconhecidas falham fechadas. Todo
teste sintético atravessa os mesmos gates e termina em dry-run antes do efeito.

O modo legado `docker-auto-update.mjs ha-updates` foi aposentado porque escondia
classificação e instalação fora do canvas. O instalador remove os antigos crons
diretos e mantém somente workers coalescentes de um minuto para DietPi, Core,
demais containers, Codex CLI, Alexa, análise Bluelink e promoção segura.
O Node-RED acompanha separadamente a candidata do Codex e a promoção segura:
`candidata pronta` nunca significa concluída; somente `completed` confirma que
o runtime do Home Assistant e a `main` foram validados. O host publica para o
Node-RED apenas esse ciclo sanitizado, sem detalhes internos de falha.

O Node-RED não recebe `sudo`, checkout nem socket Docker. O helper instalado em
`/usr/local/sbin` pertence a `root`, e o arquivo de `sudoers` autoriza somente
esse comando exato. `scripts/docker-auto-update.mjs` continua sendo o adaptador
limitado do host e aceita `home-assistant-core` e `containers` como etapas
separadas; `daily` permanece somente para diagnóstico e rollback compatível.
Um novo digest é registrado por backup Git ao final da reconciliação.
Se a validação anterior à recriação falhar, o adaptador restaura somente a
candidata que ele próprio escreveu no Compose, preservando edições concorrentes.
Em uma retomada, compara também os IDs reais das imagens: um digest já escrito
no arquivo não comprova que o container foi atualizado. As instalações npm da
validação e do atualizador usam `umask 022` apenas para pacotes públicos, para
permitir leitura pelos usuários distintos do host e do container; a máscara
privada do chamador é preservada fora dessa instalação.

### Histórico de incidentes da cadeia diária

Registros datados que explicam o comportamento atual descrito acima:

- 14/10/2026, primeira execução agendada: a captura consistente reiniciou o
  Home Assistant e o Backup Manager ainda estava `blocked` quando o worker pediu
  a geração 15 segundos depois. Nenhuma cópia foi criada, a retenção não rodou e
  os updates ficaram bloqueados. Origem da espera por `idle`.
- 14/10/2026: a cadeia passou para 01:00 no `TZ` do Node-RED.
- 15/10/2026, primeiro ciclo automático: o Git concluiu sem mudanças, mas a
  etapa externa falhou na gravação final do registro de retenção porque
  `.local-state` pertence ao root. A cópia remota tinha passado nas checagens;
  não houve recibo final, poda nem updates. Origem do registro em
  `.local-secrets`.
- 09/11 a 17/11/2026: uma trava do iCloud no Core impediu todas as outras
  atualizações. Origem da regra que deixa os demais containers seguirem quando
  a trava de compatibilidade recusa o Core.

### Prontidão e recuperação após recriação

O adaptador aguarda **todos** os serviços recriados antes do backup Git:

- Mosquitto: CONNACK autenticado a partir do container Node-RED, usando as
  credenciais existentes sem publicá-las nem enviar mensagens MQTT.
- Node-RED: HTTP 200 em `/auth/login` no loopback interno e `Started flows`
  posterior ao último stop, nos logs da execução atual.
- Zigbee2MQTT: início concluído nos logs da execução atual e assinatura somente
  leitura de `<base_topic>/bridge/state` com estado `online`.
- Portainer: `GET /api/system/status` na rede Compose existente, com HTTP 200
  e versão válida na resposta JSON. A sonda usa o Node-RED como cliente,
  não autentica nem segue redirects, limita o corpo a 8 KiB e a duração a
  sete segundos. Erro, interrupção, timeout ou resposta inválida bloqueiam
  prontidão. Isso não comprova todos os ambientes gerenciados pelo Portainer.
- Demais serviços, incluindo Home Assistant: healthcheck Docker obrigatório.
  Serviço sem cobertura é bloqueado antes de editar Compose ou recriar containers.

`running` sozinho nunca confirma prontidão. As sondas têm timeout e tentativas
limitadas; não chamam dispositivos. MQTT depende do container Node-RED como
cliente da sonda. Zigbee usa as bibliotecas da imagem e configuração MQTT local;
configurações externas de secrets/TLS que a sonda não interpretar falham fechadas.
Portainer também depende do container Node-RED como cliente HTTP. O endpoint
de status é público na API oficial; a sonda não consulta usuários, stacks ou
credenciais. Logs rotacionados ou sem marcador também falham fechados. Essas verificações
comprovam prontidão de inicialização, não funcionamento de cada automação ou
dispositivo. O healthcheck atual do HA comprova DNS/porta, não toda integração.

A dependência Node-RED `ip-address` está fixada em 10.7.4 para corrigir a
rejeição excessivamente lenta de entradas IPv6 com zona inválida, conforme
o [aviso do mantenedor](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5).
O [recibo de revisão](../scripts/raspberry-mcp/ip-address-security.review.json)
distingue o teste isolado da versão corrigida de seu carregamento pelo
processo Node-RED. Alterar o lock ou instalar arquivos não comprova que um
processo persistente passou a usar a biblioteca nova.

Antes de `compose up`, o adaptador grava um registro privado em
`.local-secrets/docker-update-recovery.json`, com Compose anterior/candidato e
imagens desejadas. Falha ou interrupção mantém o registro e bloqueia novas
reconciliações, inclusive quando o digest já coincide. A falha impede o backup
Git e a limpeza de imagens; não remove volumes nem faz downgrade automático.
O diretório privado pertence ao worker; a pasta compartilhada `.local-state`
não recebe permissões adicionais. Registros antigos nesse local e temporários
interrompidos continuam bloqueando novas tentativas. A gravação usa arquivo
privado, sincronização e troca atômica antes da primeira recriação. Após a
prontidão verificada, um recibo em `.local-secrets/docker-update-history/`
é sincronizado antes de remover o registro ativo. Esse recibo não comprova
restauração de volumes ou funcionamento de todas as integrações.

Recuperação requer revisão humana: identificar o serviço que falhou, conferir
logs privados, imagens e eventual migração de dados; preferir correção compatível
com a imagem nova. Se for necessário voltar, validar primeiro um snapshot
consistente anterior com a imagem correspondente, em destino isolado, segundo
`restore/private-state-manifest.yaml` e [contrato de restore](RESTORE_CONTRACT.md).
Não aplicar imagem antiga sobre volume possivelmente migrado. Somente após
autorizar e verificar a recuperação, arquivar privadamente o registro e removê-lo
para liberar a próxima reconciliação. O registro não é um backup de volumes.

Falhas em `apt`, `dietpi-update`, na ponte ou nos containers chamam `node.error`
com a etapa sanitizada e são entregues a `resident_primary` pelo fluxo
`observabilidade_global`, com a mesma deduplicação de seis horas dos demais
fluxos.

O Node-RED agenda a manutenção preventiva de storage a cada seis horas e cria
uma solicitação coalescente para o host. O instalador de cron mantém somente a
ponte de um minuto que consome essa solicitação com prioridade reduzida; não há
um segundo agendamento preventivo direto no crontab.

Antes de aplicar limpeza manual, consulte a
[auditoria de armazenamento](operations/storage-audit.md) e rode
`scripts/storage-maintenance.sh --dry-run`. A execução sem argumentos nunca
limpa: `--apply` é obrigatório, volumes e dados persistentes não têm ação de
remoção, e categorias de maior risco permanecem somente como relatório.
O `--apply` não solicita confirmação interativa e inclui as allowlists
recorrentes de npm, pip, VSIX, versões obsoletas do VS Code e logs PM2; versões
ativas e as duas versões mais recentes do VS Code são sempre preservadas.

O script descobre o próprio diretório, portanto não depende mais de
`/mnt/data/docker`. Depois do backup diário orquestrado pelo Node-RED, ele
resolve digests, valida Compose e Node-RED e só então recria os serviços; se
houver mudança, faz um novo backup para registrar os digests. Mudanças de banco, fabric ou protocolo
ainda exigem leitura das notas upstream e backup externo.

O instalador de cron acrescenta um bloco idempotente que processa, a cada
minuto, as solicitações do botão **Rodar** de Storage Health. O job usa o alvo
de prioridade reduzida e não concede o socket Docker ao Home Assistant ou ao
Node-RED.

O backup Git diário é agendado na aba `backup_git` do Node-RED. Uma ponte
allowlisted no host processa a solicitação sem expor checkout ou credenciais ao
container; veja [Backup Git no Node-RED](GIT_BACKUP_NODERED.md). Essa aba não
altera os sensores nem os cards da revisão documental semanal.

A revisão documental semanal segue o mesmo princípio de privilégio mínimo: a
aba `revisao_documental_semanal` possui o cron e reage ao `input_button` do
dashboard, mas recebe somente um helper allowlisted e o volume de gatilho. O
worker separado conserva checkout, Codex, SSH, validação e push.

Para rollback, restaure o Compose e os volumes compatíveis. Reverter apenas o
digest pode não funcionar depois que uma aplicação migra seu banco.

## Referências oficiais verificadas

- [Docker Engine no Debian](https://docs.docker.com/engine/install/debian/)
- [Plugin Docker Compose no Linux](https://docs.docker.com/compose/install/linux/)
- [Home Assistant Container no Raspberry Pi](https://www.home-assistant.io/installation/raspberrypi-other/)
- [Integração Matter do Home Assistant](https://www.home-assistant.io/integrations/matter/)
- [Python Matter Server em Docker](https://github.com/matter-js/python-matter-server/blob/main/docs/docker.md)
- [Configuração Zigbee2MQTT](https://www.zigbee2mqtt.io/guide/configuration/)
- [Disponibilidade de dispositivos Zigbee2MQTT](https://www.zigbee2mqtt.io/guide/configuration/device-availability.html)
- [Scheduled tasks do Codex](https://learn.chatgpt.com/docs/automations)
