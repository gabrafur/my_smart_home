# Raspberry Pi - System Health

[Português (principal)](RASPBERRY_PI_SYSTEM_HEALTH.md) · [English](RASPBERRY_PI_SYSTEM_HEALTH.en.md)

## Ambiente identificado

- Hardware: Raspberry Pi 5 Model B Rev 1.1
- Sistema operacional do host: Debian GNU/Linux 13 (trixie)
- Instalacao do Home Assistant: Home Assistant Core em Docker, imagem `ghcr.io/home-assistant/home-assistant`, com `network_mode: host`
- Configuracao: `homeassistant/` no checkout, carregada por `/config` no container
- Supervisor: nao identificado; a instalacao atual nao e Home Assistant OS/Supervised
- MQTT: configurado via Mosquitto e integracao MQTT ja registrada
- System Monitor/Glances: nao encontrados em `configuration.yaml`, pacotes ou `core.config_entries`
- Sensores de saude existentes antes desta mudanca: nao havia sensores do host Raspberry Pi; havia apenas scripts de reiniciar/desligar o Raspberry Pi

## Solucao implementada

- Coletor: `homeassistant/tools/raspberry_pi_health.py`
- Pacote Home Assistant: `homeassistant/packages/raspberry_pi_system_health.yaml`
- Dashboard: aba **Servidor** de `homeassistant/dashboards/sistema.yaml` (painel `house-system`, só administradores); resumo na aba **Saúde**
- Registro do dashboard: `homeassistant/configuration.yaml`
- Mounts de host no container: `docker-compose.yml`
- Resfriamento de emergencia: aba `resfriamento_raspberry_pi` em `nodered/flows.json`

O mesmo dashboard também apresenta
`sensor.revisao_semanal_da_documentacao`, alimentado pelo status local e não
sensível do worker `docs-review-scheduler`. O cron e o botão manual pertencem à
aba Node-RED `revisao_documental_semanal`; o `entity_id`, atributos e histórico
do sensor permanecem inalterados. Os detalhes da entidade estão no guia de
[revisão semanal da documentação](REVISAO_DOCUMENTACAO_SEMANAL.md).

O coletor roda a cada 60 segundos via `command_line` e entrega um JSON unico. Os sensores derivados usam `template`, evitando varias chamadas shell separadas.

## Storage Health e manutencao preventiva

### Auditoria end-to-end de 2026-08-25

A auditoria atual, com medidas em bytes, ranking, Docker/containerd, Recorder,
backups, checkout Git, política de retenção e pendências manuais, está em
[`operations/storage-audit.md`](operations/storage-audit.md). Ela substitui os
valores pontuais abaixo como fotografia corrente, mas preserva o diagnóstico de
2026-08-13 como histórico.

A segunda fase, incluindo Cursor/VS Code, caches, PM2, imagens etiquetadas e o
ranking sanitizado do recorder, está em
[`operations/storage-audit-phase-2.md`](operations/storage-audit-phase-2.md).

O script host agora separa as categorias `report`, `logs`, `journald`,
`apt-cache`, `temporary-files`, `docker-images`, `docker-build-cache`,
`docker-tagged-images`, `stopped-containers`, `git`, `project-artifacts`,
`pm2-logs`, `developer-tools`, `user-caches`, `npm-cache`, `python-cache`,
`vscode-versions`, `vscode-cache`, `deleted-open-files`,
`home-assistant-recorder` e `home-assistant-backups`. Dry-run é o padrão; volumes, bancos, contexto e dados
persistentes não têm caminho de remoção. Cada apply grava um JSON não sensível
e ignorado pelo Git, consumido pelo coletor de saúde para expor tamanho lógico
do Docker, logs conhecidos, checkout, ferramentas de desenvolvimento, caches,
PM2, recorder, backups, arquivos apagados abertos, última execução, resultado,
delta líquido e janelas por categoria.

### Temporários fora do repositório

O relatório existente de Storage Health mede blocos alocados no disco do
sistema em áreas temporárias conhecidas de `/var/tmp` e do cache de publicação.
A coleta tem limite de tempo e entradas, ignora links simbólicos e montagens e
publica totais, cobertura e horário. A observação parcial representa um limite
inferior. Diretórios reservados ao root ficam fora da coleta regular.

O painel Servidor e `disk_space` no MCP usam a mesma observação. A revisão é
sugerida quando pelo menos 500 MiB persistem nos mesmos candidatos entre
leituras comparáveis separadas por 24 horas. No alerta crítico de armazenamento,
o Storage Health inclui a orientação de revisão no envio ao celular e na
notificação persistente. A observação vence em sete horas e serve para solicitar
uma leitura direcionada. Qualquer descarte exige uma decisão separada.

### Arquivos que nenhum sistema usa

`scripts/storage_unused_report.py` mede, no máximo uma vez por dia e só lendo,
quatro grupos: pastas de trabalho encerradas em `/home` (7 dias paradas),
sobras de instalação com data em `/var/lib` (30 dias paradas), cache de
downloads do npm e lixeira. Pastas em uso por um processo ou serviço ficam de
fora. É chamado por `scripts/storage-maintenance.sh`, que o Node-RED já aciona;
existe como programa porque o Node-RED não enxerga o disco do host.

O resultado chega em `sensor.raspberry_pi_unused_files`, sem nomes de pastas, e
a aba Discos soma a ele o que o Docker tem sem uso (`custom:unused-files-card`,
“Sem uso, para revisar”). Nada é apagado por ali: cada descarte é um pedido à
parte, conferido antes. Sobras de instalação podem servir para desfazer uma
mudança.

### Diagnostico de 2026-08-13

O salto observado no grafico de aproximadamente 36% para 51% foi correlacionado
com artefatos de desenvolvimento criados entre 8 e 13 de agosto. A medicao antes
da correcao foi:

| Componente | Espaco atual/inicial | Evidencia de crescimento | Diagnostico | Acao |
| --- | ---: | --- | --- | --- |
| Docker build cache | 5,033 GB; 2,159 GB recuperaveis | camadas de 1,11 GB criadas ha 5 dias e varias camadas de 1,1 GB/287 MB criadas ha 2-3 dias | causa raiz principal: builds repetidos das imagens locais sem limite de cache | `docker builder prune` controlado; rotina preventiva com idade minima de 24 h |
| Imagens Docker | 11,53 GB; 1,384 GB inicialmente recuperaveis | imagens intermediarias sem tag, incluindo uma camada unica de 1,115 GB criada ha 2 dias | fator da causa raiz: imagens intermediarias deixadas pelos builds | `docker image prune` somente para dangling; imagens tagged preservadas |
| Ferramentas remotas de IDE em `/home/resident_primary` | 9,32 GB; VS Code Server 5,85 GB e Cursor Server 1,37 GB | novas copias de servidores/extensoes em 7, 11 e 13 de agosto | fator contribuinte fora da stack; versoes antigas podem acumular | somente diagnostico; revisao manual para nao interromper sessoes da IDE |
| Home Assistant | 319 MB | DB 111 MB + WAL ~4 MB; 3 backups diarios totalizando 141 MB | crescimento compativel com Recorder/backups, nao explica o salto | nenhuma exclusao; manter Recorder em 30 dias e acompanhar |
| Node-RED persistente | 151 MB | 91,6 MB de cache npm, 53,4 MB de modulos, 3,9 MB de backups | normal; flows/contexto nao apresentaram crescimento anormal | housekeeping allowlisted para backups antigos e logs npm antigos |
| Zigbee2MQTT / Mosquitto | 573 KB / 418 KB persistentes | Zigbee2MQTT emitiu ~6,4 MB de stdout em 7 dias; demais logs abaixo de 50 KB | nao causaram o salto | rotacao Docker preventiva; manter `info` |
| Journald | volatil; `/var/log` e tmpfs de 50 MB | usuario operacional nao tem permissao para ler o journal global | nao ha evidencia de consumo persistente; cobertura incompleta | revisao manual com `sudo journalctl --disk-usage`; nenhum vacuum automatico |

O `docker system df -v` mostrou volumes locais com apenas 44,73 MB e nenhum
byte recuperavel. Por isso nenhum volume foi removido. Containers escreviam
apenas 125,4 MB em suas camadas gravaveis e nenhum apresentava restart loop.
Os logs JSON estavam sem rotacao, mas a contagem de bytes emitidos demonstrou
que eles nao eram a causa imediata.

Tambem foi encontrado um fator operacional: `scripts/docker-auto-update.mjs`
falhava ao analisar o servico `matter_server` quando havia comentarios antes da
propriedade `image`. Como a limpeza ficava depois dessa etapa, uma falha impedia
o housekeeping. O parser agora delimita os servicos por linhas, e a manutencao
segura roda em `finally` mesmo quando pull, validacao ou recreate falham.

### Remediacao imediata

Foram executados apenas mecanismos oficiais que nao removem volumes nem recursos
em uso:

```text
ANTES
Filesystem: /dev/root em /
Uso: 29.419.827.200 bytes (50%)
Livre: 30.486.360.064 bytes

DEPOIS
Filesystem: /dev/root em /
Uso: 26.145.202.176 bytes (44%)
Livre: 33.760.985.088 bytes

ESPACO RECUPERADO: 3.274.625.024 bytes (3,05 GiB)
```

O total foi 2,159 GB de cache de build e 1,115 GB de imagens dangling. Bancos,
backups, containers, imagens tagged, volumes e caches da IDE foram preservados.

### Flow Storage Health

A aba `Storage Health` em `nodered/flows.json` reutiliza
`sensor.raspberry_pi_storage_usage`, `sensor.raspberry_pi_storage_used` e
`sensor.raspberry_pi_storage_free`. Nao cria copias dessas entidades. Via MQTT
discovery publica somente dados novos:

- `sensor.raspberry_pi_raspberry_storage_status`;
- `sensor.raspberry_pi_raspberry_storage_growth_24h`;
- `sensor.raspberry_pi_raspberry_storage_growth_7d`;
- `sensor.raspberry_pi_storage_history_coverage`;
- `sensor.raspberry_pi_raspberry_storage_last_maintenance`;
- `sensor.raspberry_pi_raspberry_storage_last_reclaimed`.

`Storage Health Last Check` marca cada avaliação válida, normalmente a cada 15
minutos. `Raspberry Storage Last Maintenance` e
`Raspberry Storage Last Reclaimed` mudam somente depois de uma limpeza real no
host, agendada a cada seis horas ou iniciada pelo painel/fluxo diário. As duas
noções não são unificadas porque uma coleta bem-sucedida não prova que houve
limpeza. Os IDs e tópicos anteriores são preservados para não perder histórico.

Desde 10/12/2026 o histórico de ocupação é vinculado ao disco do sistema
(`sensor.raspberry_pi_system_disk`: mídia, dispositivo, modelo e capacidade). O
registro `storage_health_disk_v1` guarda o disco atual, desde quando ele mede e o
disco anterior. As amostras ficam marcadas com o disco; crescimento de 24 h e 7
dias, cobertura e categorias só usam amostras do disco atual, a partir da troca.
O histórico anterior fica preservado até a retenção. Assim a troca do cartão SD
(62,5 GB) pelo SSD (500 GB) não aparece mais como queda de −52,8 pontos, e um
retorno ao SD ou outro disco com o mesmo nome de dispositivo recomeça a medição.
Os atributos `history_disk`, `history_since`, `history_previous_disk`,
`history_previous_until` e `history_reason` (`disk_unidentified`,
`insufficient_coverage_on_current_disk`) explicam o que a tendência cobre.
Os estados de manutenção vêm dos atributos autoritativos
`storage_maintenance_last_at` e `storage_maintenance_last_reclaimed_bytes` do
arquivo de métricas do host. O fluxo os republica em cada leitura e depois da
reavaliação pós-manutenção; não usa o resultado parcial do housekeeping interno
do Node-RED.

O prefixo inicial `raspberry_pi_` e acrescentado pelo Home Assistant ao nome
das entidades MQTT porque elas pertencem ao dispositivo `Raspberry Pi`. O
dashboard usa os IDs efetivamente registrados, evitando cartões de entidade
não encontrada.

Os limites ficam no grupo visual `0. Política visual e MQTT discovery`: normal
abaixo de 70%, warning de 70% a 79,9%, high de 80% a 89,9% e critical a partir
de 90%. A histerese é de 3 pontos percentuais. Alertas repetidos usam cooldown
compartilhado de 24 horas entre capacidade e tendência; falhas de coleta/manutencao usam 6 horas, escaladas alertam
imediatamente e a volta a normal gera notificacao de recuperacao.

Os valores ajustáveis têm unidade, limites e validação no canvas:
thresholds de 1–100% com ordem estrita, histerese de 0–20 pp, cooldowns de
24–48 h para lembretes de capacidade/tendência e 1–48 h nos demais casos, crescimento de 1–50 pp/24 h e 1–80 pp/7 d, amostragem de 1–120 min e
retenção de 2–30 dias. Um candidato inválido não substitui a última política.
Classificação bruta, histerese, recovery, escalada/lembrete, tendência e gate
de autocuidado são decisões nomeadas. O JavaScript remanescente calcula apenas
janelas temporais/crescimento e adapta atributos/tópicos MQTT; os workers
allowlisted continuam atrás da separação produção/dry-run.

Falhas da API, estados ausentes/não numéricos e métricas com mais de 300 segundos
são falhas de leitura. Não alteram a última severidade de capacidade, não entram
no histórico de tendência, não atualizam a última avaliação válida e não
solicitam limpeza. O tópico `smart_home/raspberry/storage/collection_status`,
com discovery próprio, distingue `ok`, `retrying` e `read_error`. O fluxo tenta
ler novamente até três vezes, com intervalo de 60 segundos; depois mantém a
coleta periódica de 15 minutos e alerta sobre a leitura, sem afirmar defeito no
disco. Uma leitura válida invalida timers antigos, limpa alertas de leitura
pendentes e encerra o incidente. Uso alto/crítico só é classificado com métricas
válidas e recentes. Os ajustes aceitam intervalo de retry de 10–600 s, 1–5 novas
tentativas e idade máxima de 60–1.800 s, preservando a última política válida.

### Serviço rodando versus última execução

Serviço de pé e execução bem-sucedida são fatos separados no painel Sistema.
`binary_sensor.nodered_runtime` vem do tópico retido `nodered/status`
(birth/close/LWT), definido em `homeassistant/packages/nodered_flow_health.yaml`,
e diz somente se o runtime do Node-RED está ativo.

O nó `Montar contrato da execução` publica o resultado de cada tentativa em
`sensor.raspberry_pi_storage_health_run`: `succeeded`, `retrying` ou `failed`.
O estado vai em `smart_home/raspberry/storage/run_state` **sem retain**. Os
atributos `last_attempt_at`, `last_success_at`, `consecutive_failures` e
`stale_after_min` são retidos. O discovery define `expire_after` a partir de
`run_stale_after_min`, com padrão de 35 min (duas coletas de 15 min mais
margem), aceitando 20–240 min e nunca menos que duas amostragens.

Se o fluxo parar de produzir, o próprio Home Assistant marca a entidade como
`unavailable`, mesmo com o Node-RED rodando. Nenhum threshold de idade fica no
dashboard. A aba Saúde mostra `Storage Health sem resultado recente ou com
falha` quando o estado é `failed` ou `unavailable`. Logo após reiniciar o HA,
o estado fica `unknown` até a próxima coleta e não aciona esse aviso.
`sensor.raspberry_pi_storage_health_last_run` continua sendo o timestamp retido
da última leitura válida. Em Rotinas, a aba Servidor mostra o horário da última
tentativa (`sensor.raspberry_pi_storage_health_last_attempt`) com a cor do
resultado. Um erro antigo no índice de diagnósticos do Node-RED deve ser
lido junto desse resultado atual, e não como falha vigente.

Leituras feitas logo depois de um reinício conjunto de HA e Node-RED podem
falhar com `Entity could not be found in cache` enquanto o HA ainda carrega as
entidades. O fluxo trata isso como falha de leitura e repete em 60 s, e a
carência de partida do observador global evita push. O erro continua no índice
sanitizado por até 24 h, por isso o resultado da execução fica separado.

Cada condição tem uma única notificação persistente no HA, com ID estável
(`raspberry_storage_alert` para capacidade/tendência e `raspberry_storage_collection`
para falha de leitura): uma nova ocorrência substitui o texto, com o horário, e a
recuperação apenas remove a notificação, sem deixar aviso de "recuperado". O histórico
de cada ocorrência fica no `logbook.log`, associado ao sensor
de status, com a retenção atual do Recorder de 30 dias. O cooldown só é
confirmado após os aceites do celular, da notificação persistente e do Logbook.
O aceite não comprova leitura no celular. Notificação persistente e histórico
são superfícies distintas: dispensar a primeira não remove o registro do
Logbook, sujeito à retenção. Produção/teste se separam antes dos três serviços.

Para replay manual: resetar, executar normalidade/crescimento e usar o controle
de falha de leitura quatro vezes. Ele avança apenas o relógio sintético; as
intenções de retry terminam em dry-run sem timer residencial. Voltar ao controle
normal confirma recuperação. Contexto, MQTT, exec e notificações de produção
permanecem isolados.

Uma amostra compacta é persistida a cada 15 minutos por no máximo oito dias.
Ela permite calcular 24 h e 7 dias sem gravacao por minuto. O alerta de tendencia
dispara a partir de +5 pontos percentuais/24 h ou +10 pontos/7 dias, tambem com
cooldown. Sao aceitas apenas amostras dentro de duas horas da janela desejada;
uma amostra velha nao e usada como se fosse de 24 horas.

Os replays manuais usam chaves `__test` somente em memória e nunca escrevem no
histórico persistente de produção. Entradas legadas sem a origem explícita são
descartadas. Ao iniciar e uma vez por dia, o Node-RED recompõe a série compacta
com estados numéricos reais de `sensor.raspberry_pi_storage_usage` guardados no
Recorder e reavalia as tendências. Valores inválidos, futuros ou fora da
retenção são rejeitados. O sensor `Raspberry Storage History Coverage` mostra
quantas horas reais cobrem a série usada no cálculo.

Se o Recorder ainda não contiver uma amostra próxima de 24 h ou 7 d, a janela
correspondente permanece indisponível. Publicar zero ou extrapolar nesse
intervalo seria um dado falso, por isso a disponibilidade MQTT fica `offline`
até existir cobertura suficiente.

O fluxo também persiste snapshots das categorias Docker, checkout, VS Code,
Recorder, backups operacionais TAR, snapshots manuais de banco, cache npm e
logs. O dashboard separa os dois tipos de backup; snapshots manuais continuam
somente para revisão e nunca entram na exclusão automática. Ao detectar
crescimento acelerado ou uso acima do limite, identifica a maior variação de
24 h, solicita automaticamente
o housekeeping allowlisted, aguarda o worker do host e mede novamente. O
cooldown de seis horas impede limpezas repetidas. O caminho manual de teste usa
`test_mode` até o terminal dry-run e nunca chama exec, MQTT ou notificações.

Enquanto ainda nao houver amostras suficientes, cada sensor de tendencia fica
**indisponivel** por seu topico MQTT de disponibilidade. O fluxo nao publica
`unknown` no topico de estado: esses sensores sao medidas numericas e o Home
Assistant rejeita texto como valor de uma medicao. Quando a janela passa a ter
uma amostra valida, o fluxo publica o numero e marca o sensor como disponivel.

### Frequencias e observabilidade

- health check leve: 15 minutos, usando estados ja coletados pelo Home Assistant;
- housekeeping Node-RED e solicitação da manutenção segura do host: a cada seis
  horas, no minuto 23;
- inspecao profunda restrita a `/data`: domingo as 03:43;
- manutencao host: ao fim da atualizacao diaria de containers, inclusive quando
  uma etapa anterior falha.

Cada manutencao registra inicio, termino, modo, bytes antes/depois, bytes
recuperados e candidatos. Falhas registram a etapa e o codigo, interrompem o
script e geram alerta com cooldown. O dashboard existente ganhou status,
inodes, tendencias, ultima manutencao e espaco recuperado.

O botão **Rodar** ao lado de Storage Health, em Rotinas, pede confirmação e aciona o
helper nativo `input_button.storage_health_manual_run`. O Node-RED reage à
mudança desse helper, executa `/opt/storage-health-maintenance.sh --apply` e
cria uma solicitação coalescente no volume dedicado de triggers, ignorado pelo
Git. Em paralelo, atualiza a leitura dos sensores existentes e a avaliação de
limites/tendência.
O Node-RED continua sem acesso ao socket Docker.

O Node-RED mantém o agendamento preventivo de seis em seis horas. Os pedidos
legados/manual e a observação de saúde continuam somente leitura. Somente o
ramo marcado da agenda solicita a limpeza específica de cache de construção.
O cron existente é transporte: consome os marcadores e não decide o horário.
O marcador separado de cache não é restaurado para repetição automática quando
uma execução termina incerta; o recibo deve ser reconciliado primeiro.

O painel usa o layout nativo responsivo `sections`, com três colunas no desktop
e uma no celular. Os históricos ficam no fim da página, redistribuídos com os
demais grupos de saúde do sistema.

O painel também mostra o tamanho alocado do Recorder, seu percentual sobre o
filesystem e os bytes que o SQLite mantém em páginas livres, recuperáveis por
`repack`. O percentual continua sendo uma entidade numérica com `state_class:
measurement`, gravada pelo Recorder e exibida no histórico de armazenamento de
30 dias. Purge e repack pertencem ao fluxo canônico `recorder_retention`; a
rotina genérica de storage apenas mede o banco e nunca o altera. Depois do
purge, o fluxo só solicita o `repack` quando as páginas livres representam ao
mesmo tempo pelo menos 256 MiB e 20% do banco. Abaixo desses limites ele encerra
o ciclo sem compactação pesada, evitando I/O e indisponibilidades sem ganho
material; os limites ficam visíveis e validados no próprio canvas.

O diagnóstico separa totais de subconjuntos. `Total lógico do Docker` é um
agregado de referência e não deve ser somado às linhas de imagens ou cache. Os
backups não exibem uma terceira linha total: TAR e snapshots de rollback são as
duas parcelas. Imagens sem tag são classificadas pelo produtor como elegíveis,
protegidas por referência versionada ou recentes em carência; o dashboard não
deduz essa política. O cache recuperável é o valor informado pelo Docker e
pode incluir camadas compartilhadas que o prune corretamente preserve.

### SAFE AUTO-MAINTENANCE

O helper interno `/opt/storage-health-maintenance.sh --apply` preserva a
compatibilidade de chamada, mas mantém `cleanup_enabled=false`: somente mede.
O pedido legado do host seleciona `--apply --category report`; não executa as
categorias padrão do script antigo. O botão **Rodar** de Storage Health, os
webhooks e os alertas não passam a autorizar exclusões.

A limpeza recorrente tem caminho separado e explícito no canvas:
`storage_daily_maintenance` → gate de agenda → comando fixo
`request-host-storage-maintenance.sh --daily-build-cache` → marcador próprio →
`docker-build-cache-maintenance.py --daily`. Não recebe comandos ou caminhos
vindos de mensagens. O Node-RED continua sem socket Docker e sem sudo.

O executor do host seleciona exclusivamente registros de cache `regular`,
imutáveis, não compartilhados e não usados, corroborados pela Engine e pelo
buildx. Exige datas exatas de criação/último uso de pelo menos 30 dias; dado
humanizado, desconhecido ou inconsistente não basta. Limites: 32 registros,
2 GB por lote e intervalo de 24 horas. A cada operação preserva a prévia com IDs,
tamanhos e elegibilidade, revalida sob lock, registra intenção durável antes do
efeito e verifica o inventário depois. A exclusão usa filtro ancorado dos IDs
exatos; nunca `prune` genérico, `--all`, imagens, containers ou volumes.

Não existe restauração direta do cache removido. Uma reconstrução exige as
fontes e dependências originais; não é prometida reconstrução idêntica ou offline.
O recibo separa bytes lógicos removidos da variação real do filesystem, que pode
incluir outras atividades. Resultado incerto bloqueia repetição e não pode ser
contornado com uma operação nova.
Recusa do lock antes de entrar no executor retorna código 75 e mantém o mesmo
pedido para o próximo ciclo. Esse caso comprovadamente sem despacho não cria
um bloqueio de reconciliação. Falhas após despacho continuam sem repetição.
O executor espera até 25 segundos pela trava de manutenção, porque os workers
de minuto disputam essa trava no mesmo segundo.

Os códigos de saída do executor formam um contrato com o worker:

| Código | Significado | Efeito no pedido |
| --- | --- | --- |
| 0 | Concluído, sem candidatos ou dentro do intervalo diário | Encerrado |
| 75 | Trava ocupada antes de qualquer consulta | Mesmo pedido no próximo minuto |
| 74 | Recusa comprovadamente anterior ao despacho (inventário indisponível, pressão de recursos, plano vencido) | Encerrado sem repetição; a próxima agenda pede de novo |
| 1 | Há intenção de despacho ou resultado incerto no recibo | Marcador mantido até reconciliação |

A intenção é gravada antes do único despacho permitido. Por isso, um recibo
legível fora dos estados `dispatch_intent` e `uncertain` prova que nada ficou
pendente. `--reconcile` lê somente esse recibo, sem consultar o Docker nem
repetir o pedido. O worker usa essa leitura quando encontra um marcador
`build-cache-processing`: libera o marcador se nada estiver pendente e o
mantém, com saída 75 no solicitante, se o recibo exigir reconciliação. Assim
o aviso de falha de manutenção fica reservado ao caso que realmente pede uma
pessoa.

Um registro de cache só entra no plano quando todos os registros que dependem
dele também entram. O construtor preserva um registro enquanto outro o lista
como pai; selecioná-lo isoladamente despachava uma remoção que não removia nada.

Backups, snapshots, Recorder, credenciais, ferramentas instaladas e imagens de
rollback ficam fora desse caminho. A política de quarentena npm do MCP permanece
separada, com os seus próprios limites e confirmações. Para revogar a nova
rotina, remover a marca de cache do inject agendado e preservar os recibos;
confirmar também que não há marcador/execução já admitida em andamento.

```bash
python3 scripts/docker-build-cache-maintenance.py --dry-run
```

A presença da fonte ou a passagem de testes não comprova instalação nem ciclo
agendado. Verificar o deploy do canvas, o transporte do marcador e o recibo do
executor antes de declarar o caminho completo funcional.

### MANUAL / REQUIRES REVIEW

Continuam deliberadamente manuais:

- remocao de qualquer volume ou container;
- `docker system prune -a`, `docker image prune -a` e qualquer prune com volumes;
- remocao de imagens tagged mantidas para rollback;
- remoção integral de VS Code/Cursor e de extensões que não estejam marcadas
  como obsoletas pelo próprio VS Code;
- disparo avulso de purge/repack do Recorder e alteração da política de
  retenção; o ciclo canônico automático ocorre diariamente às 08:15, depois da
  janela do backup nativo e de sua margem de retry, para evitar disputa pelo
  lock do banco;
- vacuum ou mudanca de retencao do journald;
- limpeza de logs PM2 e caches npm/IDE fora das allowlists do projeto;
- qualquer `du` completo em `/`.

Para troubleshooting, comece por `df -h`, `df -i`, `docker system df -v`,
`docker ps -a`, tamanho dos logs retornados por `docker inspect .LogPath`, banco
e backups do Home Assistant. Com privilegio administrativo, complemente com
`journalctl --disk-usage` e `du -x -d2 /var/lib/docker`. Nunca use a manutencao
manual para mascarar crescimento sem primeiro identificar quando e por que ele
ocorreu.

## Metricas monitoradas

- Pacotes do sistema (30/12/2026): `sensor.raspberry_host_packages` conta as atualizações do apt pendentes, pelos marcadores que o próprio DietPi grava; o coletor do host não executa apt. Sem marcador, o painel diz “Nenhum marcado”, porque o DietPi não prova que contou. Traz também versão do DietPi, reinício pendente e hora da leitura
- Temperatura da CPU por `/sys`
- Uso de CPU por `/proc/stat`
- Load average 1m/5m/15m por `/proc/loadavg`
- Frequencia de CPU por `/sys`, quando disponivel
- RAM total/usada/disponivel por `/proc/meminfo`
- Swap total/usada, quando existir
- Armazenamento usado/livre no volume `/config` (`statvfs`), que fica no sistema
  de arquivos raiz e por isso acompanha o disco em uso
- Disco do sistema (desde 10/12/2026): o disco por trás do mount `/config` no
  `mountinfo` do contêiner, resolvido em `/host/sys/dev/block`. Publica
  `system_disk_media` (`usb_ssd`, `usb_disk`, `sd_card`, `nvme_ssd`, `other`),
  `system_disk_device`, `system_disk_model` e, quando não identifica,
  `system_disk_status=unidentified` com `system_disk_reason`
  (`mountinfo_unreadable`, `config_mount_not_found`, `block_device_unresolved`).
  Entidade `sensor.raspberry_pi_system_disk` (estado = código da mídia ou
  `unidentified`; atributos `device`, `model`, `reason`, `collected_at`)
- Alimentação negociada pelo firmware: `max_current` em
  `/host/sys/firmware/devicetree/base/chosen/power/` (limite negociado em mA, não
  uma medição). `power_supply_status` vale `full` (5000 mA, fonte oficial de
  27 W), `limited` (abaixo disso: portas USB limitadas a 600 mA, o SSD USB não
  deve ser usado) ou `unknown` (`device_tree_power_unavailable`). Também
  `usb_over_current_detected` e `sd_overcurrent_detected`. Entidades
  `sensor.raspberry_pi_power_supply_current` (mA) e
  `binary_sensor.raspberry_pi_power_supply_limited`
- Desempenho do disco do sistema (desde 10/12/2026), pela diferença de
  `/proc/diskstats` entre duas coletas do mesmo disco e do mesmo boot: taxas de
  leitura e escrita, IOPS, latência média por operação concluída e % ocupado
  (`sensor.raspberry_pi_system_disk_*`). `system_disk_io_status` vale `ok`,
  `warming_up` (`first_sample`, `boot_or_disk_changed`, `counter_reset`,
  `sample_gap` acima de 300 s), `failed` (`diskstats_device_missing`) ou
  `unsupported` (`device_unidentified`); fora de `ok` as métricas ficam
  indisponíveis, nunca zero. No SSD USB também a velocidade negociada do link
  (Mbit/s) e os contadores SCSI `ioerr_cnt`/`iotmo_cnt`, que contam todo comando
  recusado pelo dispositivo, inclusive consultas não suportadas de ferramentas
  de diagnóstico; sozinhos não indicam erro de mídia
- PMIC e eventos do kernel, lidos de `/run/raspberry-throttling/status.json`
  (coletor root `raspberry-throttling-collect`, schema 2). PMIC:
  `input_voltage_v` (EXT5V), `pmic_temperature_c` (sensor do próprio PMIC, não a
  CPU) e as correntes e tensões dos rails internos. `pmic_rails_power_w` só
  existe quando todos os rails têm tensão e corrente do mesmo ponto e é a soma
  dos rails internos, não a potência de entrada (não há corrente de entrada).
  Eventos do kernel desde o boot, filtrados pelo disco do sistema e pela porta
  USB dele: resets USB, desconexões, erros de I/O, timeouts e subtensão, cada um
  com `*_last_seconds_ago`. Cada seção tem status `ok`, `missing`, `stale`,
  `failed` ou `unsupported` com a razão. A pressão de memória usa o coletor
  de métricas de um minuto e tem histórico próprio. Um kernel com
  `CONFIG_PSI_DEFAULT_DISABLED=y` pode expor `/proc/pressure/memory` quando
  iniciado com `psi=1`. Se a interface estiver ausente, a pressão medida por
  PSI permanece desconhecida
- Percentual do Recorder (`sensor.raspberry_pi_recorder_storage_usage`): tamanho
  lógico do banco dividido pelo tamanho atual do sistema de arquivos de `/config`.
  Desde 10/12/2026 o numerador é o arquivo vivo `home-assistant_v2.db`
  (`numerator_source: live_database`); só sem ele vem de um snapshot de manutenção
  `current` (`snapshot`). O snapshot tirado ainda no cartão SD não é mais usado
  como numerador. Atributos `snapshot_status` (`current`, `other_disk`, `stale`
  acima de 7 h, `missing`), `snapshot_reason` e `snapshot_at` descrevem o
  snapshot; sem nenhuma das duas fontes o percentual fica indisponível
- Uptime e ultimo boot por `/proc/uptime`
- Interface de rede padrao, estado do link, IP e trafego RX/TX
- `vcgencmd get_throttled`, quando o runtime e o device de firmware estiverem disponiveis no container

### Saúde NVMe do SSD (SMART)

Desde 12/12/2026 o painel Sistema mostra temperatura, aviso crítico, erros de mídia e desgaste do
SSD do sistema, lidos a cada 5 min por uma unidade root somente leitura (`raspberry-ssd-smart`).
A Eva lê os mesmos valores pelo `ha_states_read`. Produtor, campos, painel e limitações:
[RASPBERRY_PI_SSD_HEALTH.md](RASPBERRY_PI_SSD_HEALTH.md)
([English](RASPBERRY_PI_SSD_HEALTH.en.md)).

### Ventoinha conectada à placa

O coletor nativo de um minuto lê o tacômetro da ventoinha do conector FAN,
o PWM e o estágio térmico do kernel. O estágio é comparado com os níveis do
Device Tree do equipamento. O Home Assistant publica RPM, PWM, estágio,
horário da amostra e a classificação do produtor. O card de hardware em
Servidor mostra essas leituras e o painel Saúde usa a mesma classificação
para destacar pendências. A Eva recebe a leitura pelo componente
`board_fan` de `household_status_read` e pode consultar os sensores pelo
`ha_states_read` e as séries numéricas retidas pelo `ha_history_read`.

RPM zero com estágio e PWM em repouso é esperado. Com uma solicitação de
ventilação confirmada, o produtor exige três amostras consecutivas no mesmo
boot, com ao menos 120 segundos de duração, para confirmar ausência de
rotação sob demanda. Lacunas ou reinicialização interrompem a série. Depois
de uma falha confirmada, o repouso ou a perda de leitura mantêm a recuperação
pendente até haver rotação medida sob demanda no mesmo boot. A amostra de
ventoinha vence após 150 segundos. A coleta preserva os controles existentes
de PWM e temperatura.

## Severidade

Os limites foram ajustados para Raspberry Pi 5:

- Temperatura: warning `>= 75 °C por 5 min`; critical `>= 82 °C por 2 min`
- CPU: warning `>= 85% por 10 min`; critical `>= 95% por 15 min`
- Load 5m: warning `>= 1.2x cores por 10 min`; critical `>= 2x cores por 10 min`
- Memoria: warning `>= 80% por 10 min`; critical `>= 90% por 5 min`
- Pressão de memória: reaproveita do [guardião](HOST_MEMORY_GUARDIAN.md) a
  referência de RAM disponível abaixo de **1.536 MiB e 20%**. O aviso exige
  baixa disponibilidade contínua e PSI `some` de pelo menos 0,01% (a menor
  leitura positiva de `avg60`) em oito dos dez últimos intervalos, com pelo
  menos dez minutos válidos. O nível crítico aplica a mesma regra a PSI `full`.
  É uma regra inicial baseada na presença de espera mensurável, sem um limiar
  de gravidade calibrado em porcentagem. Compare sete dias de PSI e paginação,
  incluindo backups, antes de propor outro limiar. A baixa exige 10 minutos
  de amostras novas sem pressão corroborada. Lacunas e troca de boot invalidam
  os deltas e não confirmam baixa. Um novo OOM é evidência separada do observador
  do host. Os identificadores históricos `raspberry_pi_swap_warning` e
  `raspberry_pi_swap_critical` usam agora `rule_id: low_ram_sustained_psi_v1`.
- Ocupação da swap: o percentual e os bytes seguem como informação de
  capacidade no painel. `pswpin`/`pswpout` medem atividade, e o PSI mede espera.
  Com zram sem dispositivo de apoio, a swap ocupa RAM comprimida sem gravações
  no SSD. O guardião e a retenção do sistema recuperam apenas temporários e
  sessões que passam nas regras de elegibilidade. O kernel libera as páginas
  quando os arquivos ou processos de origem as liberam.
- MCP Raspberry Projetos e Serviços: o coletor do host lê os estados das
  quatro unidades fixas de transporte (túnel ChatGPT, edge Claude, HTTP local
  e socket local). Em Saúde aparece o resumo e, em Rede e backups, a leitura
  e o horário de cada rota. Esses estados verificam as unidades do Raspberry.
  Um teste funcional exige uma solicitação pelo cliente correspondente. A
  conta de sistema bloqueada do coletor pode ler propriedades pelo barramento
  local no confinamento existente. A atualização e a reversão do unit usam
  as imagens verificadas em `scripts/host-throttling/install.py`.
- Bitwarden: o painel reaproveita a entidade do monitor do cofre para a
  sessão e as unidades do broker, túnel ChatGPT e edge Claude. A leitura não
  executa login nem abre o cofre. A exposição ao MCP usa somente o estado,
  horários, unidades e contagem de falhas de confirmação de rotação.
- Armazenamento: warning `>= 70% por 5 min`; high `>= 80%` no Node-RED; critical `>= 90% por 2 min`
- Hardware: warning na primeira hora depois que um evento de undervoltage/throttling
  aparece (`throttling_event_recent`); depois disso o evento fica só como histórico no valor hex
  até o próximo boot. Critical enquanto a condição estiver ativa
- Alimentacao: warning se a fonte negociou menos de 5000 mA por 2 min
  (`binary_sensor.raspberry_pi_power_supply_limited`; leitura `unknown` mantém o
  último estado confirmado, nunca encerra o incidente) e warning se houve sobrecorrente
  USB desde o boot (`binary_sensor.raspberry_pi_usb_overcurrent`, aderente até o
  próximo boot, sem recuperação)
- Disco do sistema: critical se houve erro de I/O, timeout ou desconexão na
  última hora, ou dois ou mais resets USB com o último na última hora
  (`binary_sensor.raspberry_pi_system_disk_errors`; quando a fonte do kernel não
  está `ok`, mantém o último estado confirmado)
- PMIC: warning `>= 85 °C por 5 min` (`binary_sensor.raspberry_pi_pmic_temperature_warning`)
- Dados indisponíveis: sem a coleta bruta o `sensor.raspberry_pi_health` continua
  `critical` (nada está sendo monitorado), mas o atributo `classification_reason`
  vale `metrics_unavailable` em vez de `thresholds`, para não confundir com um
  problema de hardware
- Dados parciais (desde 10/12/2026): `normal` exige as fontes de disco
  (`system_disk_status` identified, `system_disk_io_status` ok), fonte de
  alimentação (`power_supply_status` full ou limited), PMIC, kernel e throttling
  lidos. Faltando alguma, sem limite estourado, o estado é `incomplete`,
  `classification_reason` vale `partial_metrics` e `missing_sources` lista cada
  fonte com o status canônico (por exemplo `throttling:host_status_stale`). A
  lista vem da macro `custom_templates/raspberry_health.jinja`
- Leitura vencida ou ausente: os alertas de hardware, fonte, disco e PMIC mantêm
  o último estado confirmado enquanto a fonte não é lida (incidente aberto
  continua aberto; sem estado anterior, ficam indisponíveis). Assim a passagem
  `on → indisponível → on` não repete o aviso, e `on → indisponível → off` não
  vira recuperação: a recuperação só sai de `on → off` com leitura fresca

Todos esses sensores seguem a mesma rota das outras métricas: as automações
`raspberry_pi_health_problem_notification` e `raspberry_pi_health_recovery_notification`
(aviso persistente com id por entidade e push aos dois celulares). No painel
Sistema, desde 10/12/2026 os medidores não têm cores locais: a classificação
vem dos sensores do produtor e de `sensor.raspberry_pi_health` (armazenamento:
política do Node-RED em `sensor.raspberry_pi_raspberry_storage_status`). O painel
mostra `classification_reason`, `missing_sources`, `throttling_status`, a origem
do numerador do Recorder e o motivo da cobertura das tendências
(`history_reason`); a regressão fica em `homeassistant/tests/test_system_disk_telemetry.py`.

Os alertas disparam em transicao para problema e as recuperacoes disparam quando voltam ao normal. Isso evita spam enquanto a condicao permanece ativa.
Na recuperacao, o Home Assistant remove a notificacao persistente do alerta e nao cria outra: o aviso de "recuperado" vai somente aos celulares (regra do proprietario: resolvido nao fica no HA).

## Resfriamento de emergencia

O Node-RED liga `climate.ar_condicionado_escritorio` em modo frio, 16 °C e
ventilacao alta quando `sensor.raspberry_pi_cpu_temperature` permanece acima
de 67 °C por 2 minutos, ou seja, antes do alerta warning de 75 °C e do critical
de 82 °C, em vez de esperar a temperatura critica. No startup,
temperatura e ownership sao reconciliados nos dois sentidos: uma CPU ainda
quente garante o controle de emergencia; se o helper estiver ligado e a CPU ja
estiver abaixo de 62 °C, uma nova janela de normalizacao de 10 minutos e
iniciada. A faixa entre 62 °C e 67 °C e a histerese: nao provoca comandos, para
o ar nao ficar ligando e desligando em torno de um unico valor.

Desde 24/12/2026 há mais dois inícios, porque a janela de 2 minutos não vê um pico
curto. Naquele dia o firmware registrou limite térmico às 10:29 UTC e nenhuma
amostra do sensor da CPU passou de 69 °C:

- **Limite térmico do firmware:** `sensor.raspberry_pi_throttled_hex` mostra um
  limite ativo ou um registro novo. Contam o limite de temperatura (bits 3 e 19) e
  o corte de frequência ou throttling sem subtensão (bits 1, 2, 17 e 18). Subtensão
  sozinha não liga o ar.
- **Pico:** a CPU passa de 70 °C por 5 segundos.

Os dois usam o mesmo caminho: 16 °C (o mínimo do aparelho), modo frio e ventilação
alta. As tentativas continuam mesmo que a CPU já tenha esfriado, e o ar fica ligado
por pelo menos 10 minutos, contados do último limite. Depois vale a regra normal de restauração. Os registros
do firmware só se apagam quando o Raspberry reinicia. Por isso, um segundo pico no
mesmo boot só é percebido se o limite estiver ativo na coleta, feita a cada minuto,
ou se a CPU passar dos limites de temperatura.
Se o ar estiver fora da rede, um limite térmico continua pendente por 30 minutos,
mesmo com um reinício do Node-RED, com uma tentativa por minuto. Sem leitura da CPU,
o ar já ligado pela emergência continua ligado até a leitura voltar.
Um limite que chega durante outra operação do fluxo espera 60 segundos e tenta de
novo, até cinco vezes.

Os limites ficam numa unica definicao,
`nodered/tools/raspberry-pi-cooling-policy.mjs`, aplicada ao tab por
`npm --prefix nodered run flows:update-raspberry-cooling-thresholds` (nos,
classificador de startup e textos das notificacoes, sem mexer no layout). O
teste `flows:test-raspberry-cooling` confere esses limites contra os alertas do
pacote Home Assistant: inicio abaixo do warning, com pelo menos 5 °C de
histerese. Ate 24/12/2026 o inicio era 72 °C e a restauracao, 65 °C. O proprietario
pediu um inicio mais cedo: nos tres dias anteriores a media foi 59 °C, 99% das
amostras ficaram em ate 65 °C, e 67 °C por 2 minutos teria acionado o ar duas
vezes; 72 °C, nenhuma. No mesmo periodo, 93% das amostras ficaram abaixo de 62 °C e
a maior espera por 10 minutos seguidos abaixo disso foi de 144 minutos.

Antes de controlar o equipamento, o fluxo valida que o climate esta disponivel
e salva seu modo, temperatura e ventilacao em
`input_text.raspberry_pi_emergency_cooling_previous_climate`. Com o ar desligado, o
ajuste salvo é o último que `sensor.termostatos_ultima_temperatura_ajustada`
guardou. Só depois disso liga `input_boolean.raspberry_pi_emergency_cooling` e, por
último, envia os comandos. Assim, qualquer falha ou reinício no meio do caminho
deixa o helper ligado e é devolvido pelo mesmo encerramento. Com o helper desligado,
o fluxo não tocou no ar e ignora qualquer estado guardado.

Quando o controle de emergencia comeca, o fluxo preserva o aviso de ID estavel
na central do Home Assistant e envia a mesma mensagem somente ao papel lógico
`resident_primary` pelo hub móvel. Em paralelo, chama o hub Alexa com
`voice_assistant_primary`. Os hubs preservam `queue: all` para aguardar a
reconexão com o Home Assistant sem duplicar a decisão de resfriamento.

Depois de 10 minutos abaixo de 62 °C, o estado anterior e restaurado: se o ar
estava desligado, volta a desligado; se estava em uso, modo HVAC, temperatura e
fan mode sao reaplicados. O fluxo confirma o estado restaurado antes de liberar
o ownership. O snapshot fica no Home Assistant para sobreviver a restart do
Node-RED. Falhas de inicio ou restauracao usam no maximo tres
tentativas, separadas por 60 segundos e precedidas por nova validacao da
temperatura. Depois disso, o fluxo cria uma notificacao persistente de ID estavel,
mantem o ownership e tenta devolver o ar de novo a cada janela de 10 minutos. Se o
ar responder e ja tiver saido dos 16 °C, mas nao confirmar algum ajuste, o fluxo para
depois de tres janelas e avisa.

**O ar que já estava ligado nunca é desligado pelo fluxo.** No fim ele volta ao
estado de antes do gatilho: modo, temperatura e ventilação. Se alguém o
desligar durante a emergência, ele continua desligado (o fluxo não distingue isso de
uma queda de energia do aparelho). Um limite térmico novo ainda o liga de novo. Um ar que estava
desligado recupera o ajuste e a ventilação antes de ser desligado. Se não houver estado guardado no
encerramento, o ar fica ligado em 23 °C, modo automático de ventilação, e o aviso de
recuperação pede para desligá-lo se não for preciso. Essa notificacao vai por push ao celular principal;
o alerta persistente de emergencia e removido e nenhum aviso de normalizacao fica
no Home Assistant.

### Escritório quente: ar preventivo

A mesma aba também cuida da sala, para o Raspberry não trabalhar em ambiente quente.
Uma leitura por minuto do ar, da porta e do helper de emergência decide tudo:

- **Liga** em modo frio, 23 °C, quando a temperatura medida pelo próprio ar fica acima
  de 28 °C por 10 minutos, com a porta fechada e o ar desligado.
- **Devolve** (ajuste anterior e desligado) quando a sala fica abaixo de 26 °C por 10
  minutos ou a porta fica aberta por 1 minuto. Passar pela porta não desliga o ar. Se a
  temperatura ficar 1 hora sem leitura, também devolve.
- **Não interfere** se o ar já estiver ligado. Se alguém desligar o ar ou mudar o modo
  ou a temperatura, a regra solta o controle e só volta a valer no dia seguinte, ou
  depois de a sala ficar 10 minutos abaixo de 26 °C. Vale também para quem desliga um ar
  que ele mesmo tinha ligado. Mudar só a ventilação não conta.
- **A emergência da CPU tem prioridade.** Enquanto ela controla o ar, esta regra só
  observa. No fim, a emergência devolve os 23 °C e a regra decide de novo. Cada uma
  guarda o próprio estado anterior: a da sala fica no contexto persistente
  `rpi_office_cooling_v1`. Um comando da sala enviado há menos de 30 segundos faz a
  emergência esperar 60 segundos, para não guardar um estado que ainda vai mudar.

Entre uma devolução confirmada e a partida seguinte há 5 minutos de descanso. Sai no
máximo um comando por leitura: ligar e ajustar, ou devolver o ajuste e desligar, ficam em
leituras seguidas, e a segunda só age depois de reler o ar, a porta e a emergência. Cada
comando é conferido e repetido até três vezes, com 2 minutos de intervalo. A partida só
se repete, e só ajusta os 23 °C, com a porta fechada e leitura da sala de 26 °C ou mais. Se o ar não confirmar, a falha
aparece no monitor global do Node-RED; a devolução continua sendo pedida a cada 10
minutos. Se o ar perder a conexão e voltar desligado durante a partida, a regra entende
que alguém o desligou e espera o dia seguinte: na dúvida, vale quem desligou. O início e
a devolução normais não geram aviso. Uma pausa de mais de 3 minutos do Node-RED recomeça
a contagem de tempo.

Os limites ficam em `nodered/tools/office-cooling-policy.mjs`, aplicados pelo mesmo
comando `flows:update-raspberry-cooling-thresholds`, e os cenários rodam em
`flows:test-raspberry-cooling`.

### Acompanhamento no painel

Desde 11/12/2026 a aba Servidor do painel Sistema tem o bloco "Ar de emergência",
logo depois de Energia e refrigeração. O pacote de saúde observa o plano de fora,
sem tocar no ar: `sensor.raspberry_pi_emergency_cooling_status` vale `ready`
(pronto, CPU abaixo do gatilho), `hot` (acima do gatilho, ainda dentro da janela
de 2 minutos), `engaged` (o fluxo segura o ar), `not_engaged` ou `not_released`
(a CPU ficou além da janela mais a folga das três tentativas e o fluxo não
assumiu ou não devolveu o ar) e `blocked` (falta o ar, a leitura da CPU, o
helper de ownership ou o Node-RED; o atributo `reason` diz qual). O atributo
`rule` mostra a regra que vale agora: a de início com o ar livre, a de
restauração com o ar controlado. As folgas vêm de
`binary_sensor.raspberry_pi_emergency_cooling_late_start` e `..._late_release`.

Dois registros respondem "deveria ter ligado?": `sensor.raspberry_pi_emergency_cooling_last_peak`
guarda a última vez que a CPU passou do gatilho e quanto tempo ficou acima
(atributo `duration`); `sensor.raspberry_pi_emergency_cooling_last_engaged`, o
último acionamento e quanto tempo o ar ficou controlado. São sensores por
gatilho, sobrevivem a restart e começaram a registrar em 11/12/2026. Um pico
mais curto que a janela não aciona o ar por desenho: o de 10/12/2026 às 23:04,
logo depois de um restart do Home Assistant, ficou cerca de um minuto acima.

Os limites dessa observação ficam em `custom_templates/raspberry_health.jinja`
(`emergency_cooling_policy`); `flows:test-raspberry-cooling` falha se divergirem
de `raspberry-pi-cooling-policy.mjs`. O pacote só lê o estado do ar; nenhuma
ação do Home Assistant o comanda. A aba tem estratégia `automated_only`, sem
botão de teste permanente, e o replay `test-raspberry-pi-cooling-flow.mjs` roda
em toda publicação.

Homologação com o ar real em 11/12/2026, a pedido do proprietário: um operador
root inseriu por instantes um inject temporário com a leitura 73,5 °C
(`start_source=teste_de_homologacao`) na entrada do gatilho. Depois o removeu e
confirmou que o runtime voltou idêntico. Sequência (UTC):

- 16:33:52: leitura simulada;
- 16:33:59: ar em frio, 16 °C, ventilação alta;
- 16:34:09: ownership ligado, push "Origem: teste_de_homologacao";
- 16:34:21: liberação pelo inject de reconciliação do startup;
- 16:44:29: ar de volta ao estado salvo (frio, 23 °C, automático);
- 16:44:39: ownership desligado, push de temperatura normalizada.

"Último acionamento" registrou 16:34, com 10 minutos.

A liberação precisou do inject de reconciliação por um detalhe do nó de estado
com `for` (node-red-contrib-home-assistant-websocket 0.80.3). Depois de disparar,
o nó continua "ativo" e só volta a contar depois de ver um estado fora da
condição. Ele também não inicia a contagem no deploy. Com a CPU real sempre
abaixo de 65 °C (limite daquela data; hoje 62 °C), a janela de 10 minutos não recomeçava sozinha. Num aquecimento
real, a CPU passa acima de 65 °C, o nó é rearmado e a normalização segue
sozinha. Um ensaio sintético futuro deve repetir esse passo de reconciliação.

## Limitacoes conhecidas

### `vcgencmd get_throttled`

O host tem o binario `/usr/bin/vcgencmd`, mas o container do Home Assistant e baseado em Alpine/musl, enquanto o binario do host depende do runtime glibc, e o device de firmware `/dev/vcio` nao esta no container. Nao foi adicionado um `devices:` no `docker-compose.yml`: daria ao HA acesso ao mailbox do firmware e um device inexistente pode impedir o container de subir.

Desde 03/12/2026 a fonte e o coletor passivo do host `scripts/host-throttling/`
(`raspberry-throttling-collect.timer`, a cada minuto). Ele roda `vcgencmd get_throttled`
com usuario dinamico, so com o device `/dev/vcio`, sem rede, e grava
o arquivo `status.json` em `.throttling-status/` do diretorio do Home Assistant (`/config/.throttling-status/` no container).
`raspberry_pi_health.py` usa o `vcgencmd` do container quando funcionar e, senao, esse
arquivo se tiver ate 5 minutos; o atributo `throttling_source` diz qual
(`vcgencmd`, `host_collector`, ou o motivo: `host_status_missing`, `host_status_stale`,
`host_status_invalid`, `host_status_unreadable`). Sem fonte valida o sensor continua
`not_supported`. Desde 10/12/2026 `throttling_status` vale `ok` ou esse motivo, e sem
leitura válida todos os bits `*_now` e `*_occurred` ficam nulos, nunca `false`:
condição não lida não é recuperação. Instalacao: `scripts/host-throttling/install.py` (operador Root, `rollback`).

Use o atributo `collected_at` de `sensor.raspberry_pi_throttled_hex` para medir a
idade da amostra do firmware. O relógio de `sensor.raspberry_pi_metrics_raw`
corresponde ao ciclo que lê a temperatura da CPU. `last_updated` do sensor
projetado pode ficar parado quando a leitura não muda. Uma amostra de firmware
vencida continua visível em `last_observed_hex` para diagnóstico. As flags
atuais ficam desconhecidas e a saúde fica incompleta se nenhuma outra regra
confirmar um alerta. Uma temperatura recente pode ser avaliada pelo seu
próprio limite.

Nos [bits ativos do firmware](https://www.raspberrypi.com/documentation/computers/os.html#get_throttled),
`0x8` indica limite térmico, `0x1` indica subtensão e juntos indicam as duas
condições. `0x2` ou `0x4` sozinhos indicam limitação com causa indeterminada.
O aviso crítico registra a causa, o hexadecimal e o horário da amostra que
disparou o alerta.

Os bits "ocorreu" (16 a 19) são aderentes e só zeram no reboot; o driver
`raspberrypi_hwmon` não limpa o bit 19. Até 11/12/2026, um pico de um minuto no limite
suave de temperatura (`0x80000`) deixava `binary_sensor.raspberry_pi_hardware_warning`
em "Problema" pelo resto do boot. Agora `raspberry_pi_health.py` guarda no arquivo de
estado a primeira vez que vê cada bit no boot atual (`boot_id`) e publica
`throttling_event_first_seen_at` e `throttling_event_recent`. Só um bit visto pela
primeira vez na última hora vira warning. Bit já ligado sem registro do boot atual
(deploy no meio do boot ou estado perdido) só ganha data se o boot tiver menos de uma
hora; caso contrário fica com horário desconhecido e conta só como histórico. Sem
leitura ou sem `boot_id`, `throttling_event_recent` fica nulo e o alerta mantém o último
estado. O aviso de evento recente descreve o histórico, e seu encerramento
informa que passou a janela de atenção de uma hora.

### Raspberry Pi offline

O proprio Home Assistant nao consegue enviar alerta se o Raspberry Pi inteiro cair, porque ele esta executando no mesmo host. Esta solucao detecta reinicio quando o Home Assistant volta e monitora conectividade enquanto esta em execucao.

Para alerta real de indisponibilidade do Raspberry Pi, use um monitor externo,
por exemplo roteador, Uptime Kuma, outro Home Assistant ou outro host pingando
`IP_DO_HOST`.

#### Heartbeat externo (ativo)

Há um heartbeat de saída autenticado para o Healthchecks
(`raspberry-host-heartbeat.timer`, uma tentativa por minuto; emissor e contrato em
`scripts/raspberry-mcp/runtime-source/host-heartbeat/README.md`). HTTP 200 com `OK`
comprova só o aceite pelo provedor. A regra de ausência, a recuperação e o canal de
aviso independente ficam na conta do provedor e não são legíveis daqui: conferi-los
exige acesso de leitura à conta, autorizado pelo responsável. Em 10/12/2026 o lado
local estava ativo (última execução com sucesso) e essa conferência continuava
pendente. A proposta abaixo segue como referência para um monitor na rede local.

#### Proposta de monitor na rede local (não instalado)

Antes de ativar, definir com o responsável um host sempre ligado independente
do Raspberry, o alcance de sua rede e um canal de notificação que não dependa
do Home Assistant, Node-RED ou MQTT residenciais. Reutilizar infraestrutura e
conta existentes. Não abrir portas administrativas, criar credenciais nem
contratar serviço sem aprovação.

Proposta inicial: observar a cada 60 segundos, timeout de 5 segundos e confirmar
indisponibilidade após três falhas consecutivas. Emitir um único aviso por
incidente; confirmar recuperação com duas observações bem-sucedidas e emitir
um único retorno com duração do incidente. Persistir lifecycle no monitor para
evitar duplicatas após restart. Manutenção programada deve ter prazo de expiração.
Falha do próprio monitor/rede é `unknown`, não prova que o Raspberry desligou.

Em rede privada já acessível, usar ICMP ou conexão a um endpoint previamente
autorizado. De fora da rede, preferir heartbeat de saída autenticado, sem nova
porta de entrada; instalação do emissor também exige autorização. Ausência de
heartbeat significa host **ou caminho de rede** indisponível, não distingue
falta de energia de falha de Internet. Monitor no mesmo local não cobre queda
da energia ou Internet de toda a casa; registrar essa limitação na escolha.

O canal independente deve manter fila/retry limitado e marcar envio aceito
separadamente de recebimento humano. Antes de ativar, testar com relógio e
eventos sintéticos: falha transitória, três falhas, duplicata, recuperação,
restart, manutenção, `unknown` e falha do canal. Simulação não deve enviar
notificações reais. Teste de entrega e interrupção real exigem autorização
separada. A presença desta proposta não comprova monitor externo ativo.

### Uma severidade e um lembrete por incidente

A classificação de capacidade usa somente a primeira faixa aplicável, da mais
grave para a mais leve. Um uso acima do limiar alto não pode produzir também
um ramo warning. Capacidade e tendência compartilham o último aceite de
notificação para limitar lembretes a 24 horas; agravamento e recuperação continuam
imediatos. A migração da política anterior preserva horários e incidentes
persistidos, sem reset do cooldown. Falhas de coleta mantêm seu tratamento
próprio. Testes cobrem a configuração real do switch e as expressões JSONata,
além de leituras repetidas, agravamento, recuperação e migração.
