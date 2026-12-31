# Backup Git no Node-RED

[Português (principal)](GIT_BACKUP_NODERED.md) · [English](GIT_BACKUP_NODERED.en.md)

O backup diário do repositório é agendado na aba `backup_git` do Node-RED às
**01:00 no fuso `TZ` configurado para o container**. Na instalação residencial
atual, `TZ=America/Sao_Paulo`, portanto o horário corresponde a 04:00 UTC.
Essa janela foi escolhida para evitar outras rotinas desta casa; quem instalar
o projeto deve conferir os horários de seus próprios backups e updates antes
de habilitar a ponte do host. A instalação residencial carregou esse fluxo em
14/10/2026; a primeira execução automática nessa nova janela ainda precisa ser
observada. Clonar o repositório não instala a ponte nem
autoriza o Git a publicar mudanças automaticamente.

Publicar uma nova `main` não exige atualizar o checkout residencial à mão. O
helper Git faz `fetch`, nunca `pull`: quando o remoto avança, ele adota o
histórico publicado sem tocar nos arquivos ativos, como descrito em
[Release publicada aguardando ativação](#release-publicada-aguardando-ativação).
A ativação na casa continua sendo uma etapa separada e aprovada. Uma migração
que altere a política em `.local-secrets/` ainda exige copiar e conferir a
política antiga **antes da publicação**, seguindo o
[contrato de restore](RESTORE_CONTRACT.md).

O canvas separa visualmente entradas, decisões, efeitos e replay. A resposta
textual do helper é somente normalizada por um adaptador pequeno; nós `switch`
distintos mostram sucesso, falha, adiamento, origem diária/manual e os gates de
`test_mode`. O retry de cinco minutos e as fronteiras do worker, das duas
notificações e das atualizações diárias permanecem visíveis e únicas.

O container não recebe o checkout, credenciais SSH, `sudo` nem o socket Docker.
O flow chama somente `/opt/request-host-git-backup.sh`, que cria uma solicitação
em `homeassistant/.git-backup-trigger/`, montada no container em
`/run/git-backup-trigger`. Um worker mínimo do host consulta essa pasta
a cada minuto e executa `scripts/git-backup.sh` com prioridade reduzida.

O instalador idempotente migra o `crontab`:

```bash
scripts/install-git-backup-nodered-bridge.sh
```

Ele remove entradas que executem diretamente `scripts/git-backup.sh` e mantém
um bloco gerenciado apenas para a ponte. Quando o backup agendado termina com
sucesso, um link nomeado aciona a aba separada `atualizacoes_diarias`. Backup
manual não dispara updates. Se os digests dos containers mudarem, o worker de
updates chama um novo backup ao final para registrar o Compose reconciliado.

O transporte SSH do GitHub mantém a conexão durante os testes do pre-push
com `ServerAliveInterval=30` e `ServerAliveCountMax=10`. A verificação estrita
da chave do host permanece obrigatória; keepalive não repete o push nem
substitui validação ou reconciliação de resultado incerto.

## Operação e diagnóstico

- O botão **Executar backup agora** na aba permite uma solicitação manual.
- Falha definitiva ou timeout sem pedido recuperável envia push para
  `resident_primary`, pelo binding lógico `mobile_primary`, e cria ou atualiza
  o aviso persistente `git_backup_failure` na aba de notificações do Home
  Assistant. O aviso persistente, o aceite da chamada ao serviço móvel e a
  exibição no iPhone são etapas distintas: os dois primeiros não comprovam a
  última. Se o aviso não aparecer, procure recibos de aceite no histórico
  privado sem divulgar seu texto; a ausência de recibo também precisa ser
  investigada. Confira as permissões/canais do app no próprio telefone antes de
  atribuir a falha ao fluxo. Se a validação
  segura estiver sem recursos, a ponte publica `deferred`, mantém o mesmo
  pedido no host e o flow volta a observar o retry após cinco minutos, sem
  alerta falso. Os controles `TESTE` exercitam o pedido ao worker, sucesso,
  falha, adiamento e resposta inválida. Todos percorrem os gates canônicos e
  terminam com `simulated: true` e `dispatched: false`, sem worker, push Git,
  updates nem notificação.
- `.git-backup.log` registra o resultado do script no host.
- `.git-backup-request.cron.log` registra falhas do worker da ponte.
- Falhas de fetch ou push recebem uma razão sanitizada (`network_unavailable`,
  `authentication_or_access`, `remote_diverged`, `validation_failed` ou
  `remote_operation_failed`). A ponte inclui essa razão no resultado entregue
  ao Node-RED e nas notificações, sem persistir a saída bruta do Git.
- A aba não publica nem altera entidades de estado do Home Assistant; somente
  cria o aviso persistente de falha descrito acima.
- Os sensores e cards de **Revisão documental semanal** continuam pertencendo
  exclusivamente a `homeassistant/packages/weekly_documentation_review.yaml` e
  ao status de `scripts/weekly-docs-review.mjs`.

O Git cobre somente os arquivos públicos versionáveis. Ele não substitui o
backup privado e criptografado do estado do Home Assistant, Node-RED, Zigbee,
MQTT, Matter ou das credenciais.

No Raspberry Pi, o backup preserva os commits locais e não publica. O pedido da
ponte termina com sucesso quando o commit está salvo e a única pendência é a
validação em outra máquina: o log registra `publication=pending`, a cópia
externa leva os commits em `unpublished-commits.bundle` e as atualizações do dia
seguem. Sucesso dessa etapa não prova publicação no GitHub. Quem chama o script
sem pedido da ponte, e qualquer outra recusa do guard, ainda recebe
`validation_busy` e saída 75. O hook também bloqueia antes de inspecionar a
árvore de trabalho. Validação integral e publicação exigem executor isolado.
Quando o host registra o bloqueio do Pi para um pedido adiado exato, o diagnóstico
de backup mostra `validation_deferral.data.cause=external_validation_required`.
O código distingue a exigência de executar fora do Pi da disputa por recursos.
Com recibo antigo ou sem correspondência, a causa fica desconhecida.

### Cópia criptografada com publicação adiada

O fluxo agendado `backup_git` reserva o ciclo. Após um adiamento recente
`validation_busy` com código 75, `atualizacoes_diarias` admite uma única
cópia externa e mantém fechadas as etapas de atualização. O host confere
que o recibo Git tinha até 90 segundos no momento de enfileirar. O worker
pode começar em até dois minutos contados da fila, dentro da janela local de
01:00–01:20. O Git mantém a trava diária até atualizar o resultado e o
registro do pedido em processamento. A etapa normal mantém resultado
próprio. Um segundo pedido após a admissão fica retido.

Consulte `.local-state/offsite-backup-evidence/git-deferred-YYYY-MM-DD/`.
Confronte intenção, detalhe e resultado com o recibo de execução
`offsite-backup-last-success` no diretório privado `.daily-update-trigger`
dentro de `homeassistant`. Se faltar
resultado ou houver incerteza, reconcilie a mesma operação sem repeti-la.
A cópia cobre estado privado e registra a revisão Git como metadado.
Commits ainda não publicados vão no próprio pacote. Guarde separadamente os
arquivos locais de proteção.
A instalação de dependências exige recibo Git de sucesso e recibo posterior
de backup externo normal verificado no mesmo dia local.

As atualizações diárias (DietPi, depois Home Assistant Core, depois contêineres) só
começam depois de um backup Git e de um backup externo verificados. Uma
atualização de imagem reescreve o pin do `docker-compose.yml` e registra a
mudança com o próprio backup. Se uma nota de memória citar esse arquivo como
evidência, a validação do push recusa (`evidence_changed`) e a atualização falha.
Foi o que aconteceu com o Core em 14/11 e com os contêineres em 09/11. Por isso
a checagem de memória recusa `docker-compose.yml` e `compose.modules.yml` como
evidência.

Se o `pre-push` encontrar a validação canônica ocupada ou recursos abaixo do
limite seguro, o commit local permanece pendente e o worker retoma a mesma
solicitação nos minutos seguintes. Uma execução sem novas mudanças também
publica commits locais ainda à frente do remoto; isso evita perder um push
adiado e depois bloquear o backup quando `origin/main` avançar.

## Release publicada aguardando ativação

Uma publicação feita em outra máquina não exige realinhar o checkout
residencial. Quando o remoto está à frente, `scripts/git-backup.sh` adota o
histórico publicado: move somente a referência da branch e as entradas do índice
que a release alterou. Nunca grava, remove ou ativa um arquivo na casa.

Todo caminho alterado pela release entra em `.git/backup-release-pending`,
registro privado com o modo e o blob anteriores à release. A cada execução:

- `awaiting_activation`: o arquivo ativo tem o conteúdo anterior, inclusive
  quando uma ativação foi desfeita;
- `live_differs`: o arquivo ativo não tem o conteúdo anterior nem o publicado,
  por exemplo durante a ativação parcial de `nodered/flows.json`;
- ativado: o arquivo ativo ficou igual ao publicado, e as mudanças posteriores
  voltam a entrar no backup. O registro só é apagado quando a release inteira
  está ativa.

Caminhos nos dois primeiros estados ficam fora do stage e são listados em
`.git-backup.log`. Assim o backup não reverte uma release nem publica uma
ativação parcial, e o restante continua. As regras publicadas de `.gitignore`,
do scanner e do escopo já valem junto com as ativas, mesmo antes da ativação. Um
arquivo que a release tirou do Git e passou a ignorar continua na casa e não
volta ao GitHub. Um `.gitignore` em subpasta só passa a valer quando ativado.

Um arquivo em `live_differs` não chega ao GitHub. O backup guarda o histórico
dele em `refs/backup/live`, referência local que nunca é enviada. A cópia externa
também não inclui `nodered/flows.json`, `docker-compose.yml` nem outros arquivos
públicos: nesse período, o conteúdo existe apenas no disco do Raspberry. Após
três dias, a revisão proativa abre um achado P1. Publique o conteúdo ativo ou
conclua a ativação para liberar o caminho.

Capturas automáticas ainda não publicadas são refeitas sobre a release a partir
dos arquivos em disco. O commit anterior continua acessível em
`refs/backup/superseded/<commit>`. Uma adoção interrompida é refeita pela
execução seguinte. O arquivo manual anterior, `.git/backup-release-hold`, é
convertido automaticamente e guardado com o sufixo `.converted`.

Para voltar à versão anterior do script, recoloque também esse arquivo e aponte
a `main` local para o commit anterior sem tocar nos arquivos. Sem isso, o script
antigo publicaria o conteúdo ainda não ativado sobre a release.

Estes casos ainda param o backup e exigem uma pessoa:

- `git_operation_in_progress`: há merge, rebase ou outra operação Git aberta;
- `remote_diverged`: o remoto está à frente e há um commit local que não é
  captura automática, ou que já tinha sido retirado do remoto;
- `backup_release_hold_drift`: o registro é inválido ou sumiu. Não apague o
  registro para contornar, pois ele é o que impede a reversão da release. Se ele
  sumiu, confira com `git status` que nenhum arquivo está atrás da release e só
  então remova `refs/backup/release-pending`. O recovery com árvore aprovada
  também para com esse motivo enquanto houver algo a ativar.

Sem publicação nova no remoto, um commit local de outra pessoa é publicado
normalmente, como antes.

Enquanto houver arquivos pendentes, `git status` mostra diferenças no checkout.
O promotor do Kia, a atualização de dependências, a evidência de publicação e o
`recovery-capture` exigem árvore limpa e adiam. O pacote externo registra a
revisão publicada, que pode estar à frente dos arquivos ativos. Num restore,
confira esse registro antes de tratar a revisão como a que a casa executava.

## Três resultados no painel Sistema

O painel `painel-sistema` mostra três resultados separados: cópia no Git, cópia
externa e restauração testada. A aba **Saúde** (seção "Backups e restauração")
mostra o estado e o frescor. A aba **Rede e backups** mostra uma linha por cópia
com a cor da última tentativa (verde concluída e recente, âmbar atrasada ou não
concluída, vermelho falhou), o horário dela pelos sensores de data
`sensor.backup_{git,offsite,restore}_last_attempt` e o motivo quando não
concluiu. A última cópia confirmada aparece só quando a última tentativa não
confirmou. O
produtor somente leitura é `homeassistant/tools/backup_results_status.py`
(sensores `sensor.backup_result_git`, `sensor.backup_result_offsite` e
`sensor.backup_result_restore`, pacote `homeassistant/packages/backup_results.yaml`).

- O painel mostra o Git como adiado quando o resultado válido traz
  `deferred`, código 75 e motivo. A data do recibo de confirmação se aplica
  apenas à cópia externa.
- Lê os resultados dos produtores e os recibos duráveis da última cópia
  externa verificada e do último teste de restauração. Uma falha posterior
  preserva o horário da cópia já confirmada.
- Uma cópia avulsa verificada só conta como nova tentativa se a captura começou
  após o fim da etapa registrada. O produtor confere horário, hash do pacote,
  quantidade de componentes e recibo remoto protegido. Isso preserva o
  resultado original do worker e não libera a instalação de atualizações.
- Em janela autorizada, o operador pode passar `--test-files` a
  `offsite-backup.mjs daily-cycle` com os locks diário e do worker externo
  e o limitador de recursos. Isso **inicia um novo backup**. Após a verificação
  remota, solicita um teste de arquivos do mesmo pacote, mantém a proteção de
  memória e dispensa a remoção de imagens Docker. Compare os hashes da cópia
  e do teste com `node scripts/offsite-backup.mjs restore-status`. O teste de
  arquivos não inicia serviços nem verifica o Recorder.
- Se o Docker não retornar a linha de inicialização do Zigbee2MQTT, a sonda
  lê trechos limitados do registro aberto pelo processo atual da ponte. O
  arquivo precisa ter sido criado após a partida do contêiner. O MQTT também
  precisa informar que a ponte está online. Um sinal explícito de parada
  continua bloqueando a confirmação.
- `confirmed` exige `status=success`; na cópia externa exige também
  `remote_verified=true`. Sucesso sem essa prova aparece como `unconfirmed`.
- O frescor é classificado pelo produtor; o painel só formata. Git e cópia
  externa ficam `fresh` até 26 horas; o teste de restauração, até 32 dias.
- O resultado de restauração usa o recibo de um `restore-test` em destino
  isolado. Sem recibo, fica `unknown` (`no_restore_evidence`). O ciclo noturno
  da cópia externa roda esse teste sozinho a cada 28 dias, depois da
  verificação remota, sobre o bundle que acabou de capturar. A restauração vai
  para um destino canário no diretório temporário do ciclo e é apagada em
  seguida. Com menos de 3 GiB de memória disponível, o teste espera a próxima
  noite, porque o `/tmp` fica na RAM. Uma falha vira o recibo do próprio teste
  e não derruba o backup; o teste volta a rodar na noite seguinte.
- Idade e instante da leitura ficam fora dos atributos para o recorder gravar
  só transições.
