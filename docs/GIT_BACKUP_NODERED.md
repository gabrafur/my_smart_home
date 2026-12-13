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

Antes de publicar uma nova `main` deste projeto, coordene a atualização do
checkout residencial. O helper Git faz `fetch`, mas não faz `pull`: quando o
remoto avança, ele recusa o backup por divergência até o checkout ser
atualizado. Para esta migração, copie e confira a política antiga em
`.local-secrets/` **antes da publicação**, seguindo o
[contrato de restore](RESTORE_CONTRACT.md); então publique e atualize o
checkout antes do próximo backup agendado. Se não houver janela para concluir
as duas etapas, adie a publicação.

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

Caminhos de desenvolvimento adiados para o autor não bloqueiam mais o push:
o backup chama o `pre-push` com `GIT_BACKUP_CLEAN_VALIDATION=1`, que valida o
`HEAD` exato num worktree temporário limpo, sob a mesma trava de validação.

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

## Revisão publicada do Home Assistant à espera de ativação

Um script do Home Assistant em `/config` pode rodar assim que seu arquivo no
checkout muda. O YAML e os templates podem continuar carregados da revisão
anterior. Quando a revisão já chegou ao remoto e a ativação exige autorização
separada, reconcilie o histórico Git mantendo os bytes anteriores em produção.
Use a trava de manutenção residencial e preserve as alterações concorrentes.

O arquivo ignorado `.git/backup-release-hold` contém os SHAs
completos dos commits anterior e publicado na primeira linha, separados por
um espaço, seguidos dos caminhos exatos, um por linha. O escopo é de arquivos
rastreados em `homeassistant/packages/`, `homeassistant/custom_templates/`
e `homeassistant/tools/`. Antes do stage, o worker verifica as duas revisões
no histórico publicado, compara os blobs publicados ao `HEAD` e confere se
os arquivos locais correspondem a uma das revisões. Ele exclui apenas os
arquivos cujos bytes ainda correspondem à revisão anterior. Esses bytes
já constam no histórico Git, e a cópia privada captura os arquivos ativos.
Divergências interrompem o backup com `backup_release_hold_drift`. Após uma
ativação autorizada, verifique a produção e remova o arquivo local sob a mesma
trava.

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

- Lê os resultados dos produtores e os recibos duráveis da última cópia
  externa verificada e do último teste de restauração. Uma falha posterior
  preserva o horário da cópia já confirmada.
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
