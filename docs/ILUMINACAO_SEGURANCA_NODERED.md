# Contexto de chegada e iluminação de segurança no Node-RED

[Português (principal)](ILUMINACAO_SEGURANCA_NODERED.md) · [English](ILUMINACAO_SEGURANCA_NODERED.en.md)

Os flows relacionados ficam em `nodered/flows.json` e são divididos em cinco
abas:

| Flow | Responsabilidade |
| --- | --- |
| `localizacao_pessoas` | Ler e normalizar os trackers de resident_primary e resident_secondary, comprovar um ciclo externo individual, separar visualmente saída de retorno, detectar aproximação/chegada e controlar o refresh dos iPhones. |
| `contexto_vehicle_primary` | Normalizar localização, motor e trava do vehicle_primary, manter `vehicle_primary_in_use`, comprovar o ciclo externo, separar visualmente saída de retorno, detectar chegada, atualizar viagens e controlar o refresh do veículo. |
| `contexto_chegadas` | Sincronizar visualmente os snapshots periódicos e calcular somente a política conjunta `anyone_away`. Não interpreta GPS bruto nem envia notificações entre residentes. |
| `notificacoes_chegadas_residentes` | Consumir a chegada canônica de `localizacao_pessoas` e avisar o outro residente nos estágios `approach` ou `home`, durante as 24 horas do dia e sem recalcular zonas ou lifecycle. |
| `iluminacao_seguranca` | Consumir os contratos de alto nível e decidir ligar/desligar `switch.refletor_portao_carros`, incluindo carência, timeout e anti-religamento. |

Essa separação impede que a iluminação conheça trackers, coordenadas, refresh
da Kia ou detalhes de viagem.

## Arquitetura

```mermaid
flowchart LR
    IP[iPhones / iCloud] --> P[localizacao_pessoas]
    P -->|decisão canônica| N[notificacoes_chegadas_residentes]
    P -->|trackers MQTT canônicos| H[Mapa e painéis do Home Assistant]
    N --> M[push para o outro residente]
    K[Hyundai Bluelink] --> C[contexto_vehicle_primary]
    T[Tick de 30 s] --> O[contexto_chegadas]

    O -->|snapshot request v1| P
    O -->|snapshot request v1| C
    P -->|people-context v1| O
    C -->|vehicle_primary-context v1| O
    O -->|refresh-command v1| P
    O -->|refresh-command v1| C

    P -->|arrival v1| L[iluminacao_seguranca]
    C -->|arrival v1| L
    P -->|people-context v1| L
    C -->|vehicle_primary-context v1| L
    S[sun.sun] --> L
    L --> R[switch.refletor_portao_carros]

    P -->|arrival v1| A[alarme_desarme_chegada]
    C -->|arrival v1| A
```

A comunicação usa `link in`/`link out`. Os links são contratos explícitos; não
há wire direto entre abas, MQTT intermediário, entidade auxiliar ou produtor
oculto em `global context`.

## Contratos entre flows

### `security.people-context.v1`

Produzido somente por `localizacao_pessoas`. Contém:

- `resident_primary` e `resident_secondary` já normalizados;
- `distance_m`, `gate_distance_m`, precisão e validade;
- `current_home` (tracker selecionado e fresco), `primary_home`,
  `any_tracker_home` e tempo do tracker primário em casa;
- `anyone_away`, menor distância observada e armado individual;
- metadados da transição que originou a atualização;
- `updated_at`, `valid`, `ready`, `stale`, `source` e `reason`. Cada pessoa
  também publica `updated_at`, `ready` e `stale`.

### `security.vehicle_primary-context.v1`

Produzido somente por `contexto_vehicle_primary`. Contém:

- distância e validade da localização;
- `home`, `away`, `approaching_home` e `arrived_home`;
- motor, trava e validade desses estados;
- `in_use` (`true`, `false` ou `null` enquanto pendente), `in_use_pending`,
  `in_use_reason`, lifecycle de viagem e armado de chegada;
- `updated_at`, `valid`, `ready`, `stale`, `reason` e `readiness_reason`.

### `security.arrival.v1`

Produzido por `localizacao_pessoas` ou `contexto_vehicle_primary` após validar uma
chegada. Preserva o contrato consumido pelo alarme:

- `source`: `resident_primary`, `resident_secondary` ou `vehicle_primary`;
- `arriving`: lista contendo a origem;
- `arrival_source_type`: `person` ou `vehicle_primary`;
- `arrival_stage`: `approach` ou `home`;
- `arrival_direction: returning` e `external_cycle_confirmed: true`, exigidos
  também pelo gate final da iluminação;
- `event_at`: epoch Unix em milissegundos da observação usada para dedupe.

### Snapshot e refresh

`contexto_chegadas` cria um `refresh_cycle_id`, solicita os dois snapshots e
publica `security.refresh-command.v1` depois que ambos respondem no mesmo
ciclo. `ready: false` não bloqueia o comando: ele o promove a recovery. O
comando inclui `origin`, `reason`, `issued_at` e readiness; isso evita
duplicação e torna loops diagnosticáveis. Cada domínio continua dono de seu
cooldown. Snapshots com `updated_at` anterior ao cache são ignorados.

O canvas é a fonte dos parâmetros ajustáveis desse coordenador: agenda de
30 s, timeout do ciclo em voo de 10 s (limite 1–60 s) e tolerância de timestamp
futuro de 60 s (limite 0–300 s). Um candidato inválido é rejeitado sem substituir
a última política válida. Switches nomeados tornam visíveis a coalescência, a
aceitação monotônica, a espera pelos dois domínios, a precedência da saída de
morador e o motivo final do recovery. As funções remanescentes somente adaptam
contratos ou fazem mutações atômicas de cache; nenhuma contém esses números ou
chama efeitos.

Os controles `TESTE 1: reset coordenado` e `TESTE 2: ciclo recovery` usam
estado sintético separado e percorrem produtores e consumidores reais até as
fronteiras `vehicle_primary_refresh_dry_run_terminal_v1`,
`light_full_dry_run_terminal_v1` e
`resident_notifications_dry_run_terminal`, sempre com `simulated: true` e
`dispatched: false`.

## Entidades

### Pessoas

- `device_tracker.mobile_primary_source_1` e `_source_2`
- `device_tracker.mobile_secondary_source_1` e `_source_2`
- `device_tracker.resident_primary_location` e
  `device_tracker.resident_secondary_location` (resultados MQTT canônicos)
- chamadas ao hub móvel com destinatário explícito, incluindo push e o perfil
  `background_command` para `request_location_update`

A seleção existe somente nos blocos visuais de `localizacao_pessoas` e usa
`location_observed_at`, publicado pelo adapter a partir de
mudanças observáveis de estado, coordenadas ou precisão. Atualizações de
bateria e outros metadados não tornam uma localização fresca. Entre fontes com
coordenadas confiáveis e frescas, vence sempre a mudança de posição mais
recente; a melhor precisão só desempata observações simultâneas. Uma fonte sem
precisão aceitável não vence uma posição alternativa confiável. A decisão de
entrada no anel usa somente a fonte selecionada: um fallback antigo em `home`
não bloqueia uma posição recente em `near_home`.

O grupo `0. Política canônica de localização — edite os números` é a fonte
única dos dois raios de decisão (`home` e `near_home`), além de
freshness, desempate, precisão, movimento e retenção de chegada. Os links
nomeados levam a mesma política às abas de veículo e
iluminação. O Node-RED também publica no Home Assistant a fonte vencedora e os
indicadores já calculados de posição atual, fonte reportando e GPS confiável;
o painel não repete esses cálculos.

### vehicle_primary

- `device_tracker.vehicle_primary`
- `device_tracker.vehicle_primary_location_nodered` (saída canônica para mapa
  e painel)
- `binary_sensor.vehicle_primary_engine`
- `lock.vehicle_primary_door_lock`
- `button.vehicle_primary_force_refresh`
- `button.garagem_vehicle_primary_refresh_trip_info`
- `input_button.vehicle_primary_force_refresh_now` (solicitação manual pelo mesmo
  coordenador; ignora o intervalo local, mas não uma chamada em andamento nem
  o prazo explícito de bloqueio informado pelo provedor)
- `sensor.vehicle_primary_refresh_coordinator` (espelho MQTT do estado/deadlines reais)
- `sensor.vehicle_primary_location_since_nodered` (instante canônico da posição atual)
- entidades do dispositivo atualizadas pelo serviço `homeassistant.update_entity`

### Iluminação

- `sun.sun`
- `switch.refletor_portao_carros`
- notificações dos iPhones dos moradores

## Coordenadas e fallback

`HOME_LAT`, `HOME_LON`, `GATE_LAT` e `GATE_LON` vêm do ambiente do container;
coordenadas privadas nunca são versionadas. O cálculo só aceita GPS com
precisão de até 100 m. Sem coordenada confiável, `home` e `near_home` não
confirmam chegada; `not_home` ainda pode armar o retorno de forma conservadora.
`unknown` e `unavailable` produzem `state_valid: false`. Nenhum desses casos
gera chegada nem limpa o armado anterior.

O alias público `device_tracker.vehicle_primary` preserva os dados nativos do
Home Assistant com `state_mode: passthrough`. O bloco visual `Classificar home
/ near_home` converte coordenadas confiáveis em `home`,
`near_home` ou `not_home` antes do normalizador e do tracker MQTT canônico.
`away` não é estado do tracker; é o booleano derivado no contrato
`security.vehicle_primary-context.v1`, usando primeiro coordenadas confiáveis e
depois `not_home` como fallback. O checker de bindings rejeita
`home_away` em `device_tracker`, pois esse modo apagaria a distinção entre
`near_home` e `not_home`.

## Regras de chegada preservadas

- O bloco `Raio home (m)` classifica casa/fora, mas distância
  sozinha nunca arma nem comprova uma chegada.
- O ciclo de retorno só é armado por uma observação externa separada da própria
  borda de saída, em `not_home` ou outra zona externa ao par
  `home`/`near_home`, ou pela borda direcional externa `-> near_home`. Um único
  salto `home -> not_home -> home` não basta.
- O estado `near_home` é calculado somente pelo Node-RED quando a fonte
  selecionada cruza o raio configurado ao redor da casa ou do portão. A zona
  `zone.location_update_ring`, de 1.500 m,
  `zone.location_update_notification_ring`, de 700 m,
  `zone.location_update_inner_ring`, de 300 m, e
  `zone.location_update_gate_ring`, de 160 m centrada no portão, oferecem
  gatilhos de atualização ao Companion App do iOS. O anel interno cobre
  trajetos que permanecem dentro do externo e fica dentro do `near_home`
  padrão de 350 m. O anel do portão pede uma leitura logo dentro do limite de
  180 m do refletor, faixa que os pedidos de posição de 60 s costumam pular.
  Seus nomes e raios não autorizam efeitos: o Node-RED continua exigindo
  coordenadas confiáveis, atuais, direção de retorno e ciclo externo. `home`
  permanece em 100 m e o refletor usa seu próprio limite ao portão, padrão de
  180 m. O anel deve permanecer pelo menos 15 m dentro desse limite.
  Após recarregar as zonas no Home Assistant, abra o Companion App em cada
  iPhone para sincronizar os geofences. A leitura ao cruzar o anel depende do
  iOS; testes sintéticos comprovam o consumo do evento, não sua entrega física.
  Distâncias canônicas ausentes permanecem desconhecidas na normalização;
  `null`, texto vazio e booleanos não podem virar zero metros e confirmar HOME.
- Se todas as posições disponíveis ultrapassarem a janela de frescor de 15
  minutos, o tracker canônico publica `unavailable` e não repete como atual o
  último `home` ou `near_home`. O diagnóstico preserva o estado bruto, a fonte
  e os horários, mas não republica coordenadas vencidas.
- `home -> near_home` é saída, limpa o armado anterior e nunca é chegada.
- Um rebote posterior `near_home -> home` continua bloqueado enquanto não houver
  ciclo externo confirmado. Pessoas e veículo terminam em blocos visuais
  `BLOQUEADO`, sem iluminação, alarme, notificação ou chamada externa.
- A entrada no raio de aviso de 700 m de HOME, após posição fora dele e ciclo
  externo confirmado, gera `arrival_stage: approach` somente para notificações;
  não consome o armado nem autoriza iluminação. Atualizações de coordenadas
  dentro da mesma zona também são avaliadas.
- Somente depois do ciclo externo, a entrada em `near_home` ou a reavaliação
  dentro do raio configurado da casa/portão pode publicar a chegada e consumir
  o armado (350 m por padrão).
- O bloco `Raio near_home (m)`, dentro do grupo
  `0. Política canônica de localização — edite os números`, guarda o raio em
  metros. Edite o valor do inject, entre 50 e 1.500 m, e faça Deploy para
  aplicá-lo a pessoas, veículo, iluminação e atributos dos painéis.
- `Raio home (m)` controla somente a classificação de casa. O antigo
  parâmetro `Raio refresh rápido (m)` foi removido porque não participava da
  cadência efetiva: o iOS responde aos geofences e às mudanças significativas,
  enquanto pedidos explícitos são reservados ao recovery com limite de duas
  vezes por hora. A validação exige `home < near_home` e rejeita uma combinação
incoerente sem substituir a última política válida.
- Enquanto uma chegada confirmada permanece armada em `near_home`, uma vigília
  individual pede uma atualização extraordinária somente ao iPhone daquele
  morador após 10 minutos. Ela não usa o cooldown genérico de 30 minutos: a
  primeira tentativa é preventiva e a segunda fica reservada para quando motor
  ou bypass se tornarem válidos com a posição vencida. O aceite do push nunca
  vira prova de localização.
- Um tracker primário que já está em casa há mais de 10 min bloqueia o catch-up
  tardio do tracker secundário. Sem `last_changed`, o comportamento permanece
  fail-open para não perder uma chegada real.
- Recovery `unknown`/`unavailable -> near_home` ou `-> home` só alcança a
  iluminação quando recupera um ciclo externo já armado antes da
  indisponibilidade. O retorno direto para `home` exige posição atual e não
  aceita catch-up de uma fonte que já estava em casa além da carência. O
  produtor emite estágio `home`, carrega o snapshot canônico e consome o armado.
- Uma saída curta `home -> near_home` abre um ciclo local por até 90 min, sem
  ser tratada como chegada e sem acender o refletor. O fluxo primeiro confirma
  o `on` da saída; somente um `off` posterior e outro `on`, com a localização
  atual do morador ainda em `near_home` ou já em `home`, autorizam a iluminação.
- Quando a parada não aparece na telemetria, a iluminação aceita como alternativa
  uma ida/volta GPS dentro do mesmo ciclo local. Exige observações distintas de
  saída, afastamento e retorno; pico de distância de HOME de pelo menos
  `movement_threshold_m` (250 m); progresso de ida e volta de pelo menos
  `local_return_progress_m` (50 m, ajustável entre 30 e 250 m no grupo 7),
  também superior ou igual à soma das precisões de cada par; e duração de pelo
  menos `external_cycle_confirm_seconds` (60 s). Não é preciso sair do raio
  de 350 m. O motor precisa ter sido observado ON antes do pico e continuar ON,
  fresco e sem falha de comunicação. Noite, distância ao portão, disponibilidade,
  cooldown e fronteira final continuam obrigatórios. O contrato permanece
  `local_return`, sem fabricar ciclo externo nem desarmar o alarme.
  A prova radial persiste com o ciclo e é consumida somente ao autorizar a luz;
  snapshots repetidos, inválidos ou antigos não constroem um trajeto.
  O campo `local_return_evidence` distingue `gps_round_trip` de
  `engine_stop_restart`.
- O estado persistente do passeio local sobrevive ao startup parcial: a ausência
  inicial do contexto de pessoas não encerra o ciclo. A evidência é limitada pela
  validade configurada e precisa reencontrar o mesmo ciclo canônico e posição
  atual antes de autorizar a luz. Um `off` recebido durante falha de comunicação
  não comprova uma parada. Preparar o retorno não o consome: isso ocorre apenas
  na fronteira final que cria o lifecycle de acendimento.
- O produtor encerra o passeio local ao confirmar zona externa ou permanência em
  `home` além da carência `primary_home_grace_minutes` (10 min por padrão).
  Isso preserva a tolerância à telemetria atrasada sem reutilizar a saída antiga
  quando outro morador ligar o veículo. Replays não sobrevivem ao encerramento,
  substituição ou vencimento do ciclo.
- Se um snapshot `home` chegar antes do evento da mesma observação, guarda-se uma
  candidata limitada por `arrival_recovery_minutes` (15 min), somente quando
  havia saída externa comprovada. O snapshot continua sem emitir chegada e limpa
  o armado. Após restart, apenas a transição direcional para `home` com o mesmo
  timestamp pode recuperar essa candidata; o evento a consome. Uma ausência longa
  não exige passeio local nem sequência recente de motor para comprovar a saída.
- Chegadas pendentes voltam aos gates canônicos de motor, inclusive a contingência
  de `home` com `off` vencido. Uma pendência com localização indisponível de outro
  morador não impede avaliar um retorno local atual.
- A chegada do vehicle_primary atualiza o histórico de viagens do dia; no estágio
  `approach`, também tenta um wake pontual do veículo.
- Atualizações de atributos do tracker também são observadas sem exigir troca
  de zona. Um deslocamento acumulado de pelo menos 250 m (ou maior que a soma
  das precisões GPS) solicita refresh do contexto, mas nunca autoriza sozinho
  a iluminação ou outra ação física.
- Reclassificação de zona, relatório da fonte ou reload de política sem avanço
  de `location_observed_at` pode atualizar a apresentação, mas preserva no
  cache direcional o último estado associado a uma observação física. Assim,
  uma reclassificação para `near_home` não consome a borda real
  `not_home -> near_home` recebida depois com GPS novo.

## Notificações entre residentes

O tab `notificacoes_chegadas_residentes` recebe apenas a transição canônica
`security.arrival.v1` decidida em `localizacao_pessoas`; ele não observa trackers
brutos nem recalcula zonas. Uma chegada confirmada com ciclo externo notifica o
outro residente no estágio `approach`, sem consultar horário, sol ou motor.
O parâmetro `notification_approach_radius_m` fica visível no tab de pessoas:
padrão 700 m de HOME, limites de 350 a 1.500 m, rejeição preserva o último valor
válido. Na volta longa, exige posição anterior fora do raio, nova posição mais próxima dentro
dele e ciclo externo confirmado. O contrato exclusivo do aviso não segue para
a iluminação, que conserva 350 m do portão e os gates de noite e motor ON atual.

Se o GPS pular a amostra de entrada nos 700 m, a chegada canônica em 350 m
continua como fallback somente quando houve posição anterior fora dos 700 m.
Uma passagem de volta pelos 350 m, sozinha, não envia aviso nem consome a
identidade de entrega.

Na volta curta, cujo ponto mais distante ficou entre `near_home_radius_m` (350 m)
e 700 m, o aviso sai quando a pessoa recua `notification_return_progress_m` a
partir desse ponto: padrão 150 m, limites de 50 a 300 m, no grupo `0c`. Esse
ajuste não dispara sozinho: o padrão entra na política na primeira atualização
dela, no máximo no reinício seguinte do Node-RED, e um valor enviado à mão
continua valendo depois de reiniciar. As demais
exigências continuam: ciclo externo confirmado, posição atual, mais próxima que a
anterior e fora de HOME. Ele pode avisar sem que a pessoa entre em casa, quando
ela só se aproxima ou quando uma curva na ida a aproxima de casa. Esse aviso é um
extra, um por ciclo de GPS, que uma posição em HOME encerra, com identidade (sufixo `:short`) e recibo de entrega
próprios: o “chegou” de HOME confirmado, o aviso da volta de além de 700 m e as
novas tentativas deles seguem a regra de sempre. Ele não sai se a
viagem já teve aviso com a mesma identidade, como o de retorno local. Uma posição
nova que encontra outro raio no meio da viagem impede novos avisos curtos até a próxima. O texto
diz que a pessoa está mais perto de casa e que nenhuma ação é necessária. Sem posição
intermediária do GPS, só HOME confirmado avisa a chegada.
A mesma identidade persistente de viagem deduplica 700/350 m mesmo depois de
10 minutos e após restart. A consulta do recibo e a reserva de entrega ocorrem
na mesma operação síncrona. O gate final consome cada reserva uma vez, inclusive
quando a mesma mensagem percorre caminhos concorrentes. Respostas e falhas
atrasadas do serviço não substituem uma reserva de viagem mais recente. Uma
tentativa com evento anterior à viagem pendente ou aceita é descartada. Um HOME legado após
HOME aceito também é deduplicado; uma nova identidade canônica de viagem mantém
a autorização de uma nova chegada curta. Uma nova saída após HOME cria outra identidade.
Um salto direto para HOME mantém a confirmação de permanência por 90 s antes de
“chegou”. A janela de confirmação é de 10 min, com rechecagem a cada 30 s,
para tolerar oscilação HOME/near_home sem reduzir os 90 s contínuos exigidos. A passagem na saída não avisa.

O retorno local `home -> near_home -> home` continua independente dos 700 m:
exige ON na saída, OFF posterior na parada e novo ON, dentro do ciclo de 90 min,
com posição atual. Esses sinais usam a observação da telemetria do provedor,
ou o timestamp do motor quando o provedor não o fornece. Se uma parada rápida
não produzir OFF observado, a volta local não fica comprovada. O evento
`local_return` também alimenta o aviso ao outro residente, com a mesma identidade estável de viagem usada pelo produtor de pessoas. Replays de iluminação nos estágios `home` e `approach` não
entram no consumidor de notificações: são novas tentativas do efeito físico da
mesma chegada, e não outro aviso.

Teste manual sem efeitos: no grupo `3c` de `localizacao_pessoas`, execute RESET,
800 m, aguarde 60 s, 900 m (saída: sem aviso), 650 m (retorno: aviso simulado),
300 m (mesma viagem: sem novo aviso). Para a volta curta, execute RESET, 450 m,
aguarde 60 s, 550 m (sem aviso) e 380 m (aviso simulado). O caminho usa normalização, lifecycle,
gates e o terminal `resident_notifications_dry_run_terminal`; nenhum push ou
dispositivo é acionado. O reset e a memória sintética ficam separados da produção.
A zona HA de 700 m oferece mais um gatilho ao iOS, mas não garante entrega exata
na borda. O replay histórico não simula novos pontos que o telefone não enviou.

No tab `alarme_desarme_chegada`, a confirmação deixou de ser uma função
monolítica. O canvas valida contrato, origem, estágio, direção e ciclo externo;
depois mostra separadamente estado armado, pendência, entrega em voo, cooldown,
token, expiração, cancelamento e confirmação. A política visual concentra
cooldown de 60 s, TTL real de 300 s, janela de entrega de 30 s e TTL de teste de
120 s, todos validados e sem fallback oculto. A pendência real só é promovida
quando o Home Assistant aceita ao menos uma notificação; falha de entrega não
arma cooldown. O teste usa pendência isolada e termina no terminal dry-run sem
enviar notificação nem intenção de desarme.

A política fica no primeiro grupo do canvas: dedupe da entrega de 10 minutos,
idade máxima de 15 minutos, tolerância futura de 60 segundos e retry do serviço
de 60 segundos. Dedupe e idade aceitam de 1 a 60 minutos, a tolerância futura
de 0 a 5 minutos e o retry de 10 a 600 segundos. O bloco de validação rejeita
configurações inválidas sem substituir a última política persistente válida.
Contrato, tipo, direção, ciclo externo, estágio, origem, timestamp, futuro,
stale, reserva, duplicidade, destinatário, retry e produção/teste são decisões
visuais nomeadas. O estado persistente registra somente que o Home Assistant
aceitou a chamada; isso não comprova que o iOS exibiu o aviso. Os pushes reais
pedem som padrão e nível `time-sensitive`, preservando a entrega visível mesmo
com o aplicativo em segundo plano. Uma falha do serviço libera a reserva e
permite no máximo três tentativas.

Os testes sintéticos iniciados em `localizacao_pessoas` também entram nesse tab.
Eles percorrem a mesma validação e o mesmo dedupe usando memória isolada, mas
terminam em `TESTE FINAL: nenhum push enviado`, com `simulated=true` e
`dispatched=false`. Os testes 1–9 do próprio tab também são dry-run. O botão
`TESTE 10` é a única exceção explícita: envia somente um push claramente
marcado `TESTE` ao `mobile_secondary`, para confirmar o canal ponta a ponta,
sem acionar luz, Alexa, alarme ou qualquer outro dispositivo.

O nome exibido na mensagem é resolvido em runtime a partir do `source_alias`
privado do residente. O flow versionado preserva apenas os papéis lógicos; se o
alias estiver ausente ou for inválido, a mensagem falha fechado para o papel sem
persistir dados privados no repositório.

O JavaScript remanescente é limitado à validação estrutural da política,
adaptação do evento, leitura/escrita do lifecycle persistente, composição do
texto com alias privado e registro dos terminais. Thresholds e decisões não
ficam nesses adaptadores.

O bypass do motor segue o mesmo contrato: o canvas mostra separadamente
startup, ativação automática por falha, verificação de posse no recovery,
ativação/desativação manual e rejeição. Assim, a recuperação da API só desliga
um bypass que tenha sido adquirido automaticamente; um `ON` manual é
preservado. O antigo coordenador JavaScript dessa regra foi removido.

Quando um teste de localização também satisfaz as condições de acendimento,
inclusive com atuador `unknown`, `unavailable`, stale ou não reconciliado, o
diagnóstico segue apenas ao terminal dry-run. Refletor, notificações, alarme,
timers e todos os demais dispositivos permanecem sem efeitos.

## Freshness e `vehicle_primary_in_use`

O refletor renova sua observação física também com relatos MQTT vivos `ON` ou
`OFF`, mesmo quando o estado permanece igual. O tópico vem do binding privado
`exterior_light.topics.security_state` (`BINDING_SECURITY_LIGHT_STATE_TOPIC`).
O adaptador `security-light-mqtt-observation.js` rejeita retained, mensagens sem
estado válido e testes sintéticos; encaminha a observação à mesma reconciliação
monotônica usada pelo Home Assistant. Não cria chegada nem liga dispositivos.
Eventos de mudança do Home Assistant continuam fornecendo startup e
indisponibilidade. Sem novos relatos, o frescor expira conforme a política
canônica `physical_fresh_seconds`; não se deve aumentar esse limite para
compensar um observador que escuta somente mudanças entre `on` e `off`.

Regressão: `flows:test-security` mantém `OFF` por vários ciclos de relato,
rejeita cache retained e confirma o bloqueio após cessarem os relatos. Para
verificação operacional, observe passivamente os relatos periódicos e o
contexto de reconciliação; os controles manuais existentes continuam em dry-run.

Freshness é calculada com `last_updated` (ou `last_changed` como fallback),
sempre em epoch Unix UTC, milissegundos:

| Sinal | Janela | Ao expirar |
| --- | ---: | --- |
| trackers de resident_primary e resident_secondary | 15 min | pessoa `stale`, snapshot não ready; nunca vira `false` |
| localização do vehicle_primary | 30 min | localização `stale` não participa do acendimento; chegada de morador continua usando apenas motor/API do carro, nunca sua posição |
| motor | 5 min | o contexto preserva o estado conhecido; a iluminação exige ON atual e pede recuperação quando vencido |
| trava | 5 min | sinal inválido/stale; não confirma destravamento atual |
| snapshots derivados | monotônico por `updated_at` | antigo e futuro >60 s são descartados; conflito no mesmo timestamp preserva o primeiro |

O frescor do motor usa o timestamp da telemetria do provedor quando disponível.
Uma leitura nova pode confirmar ON/OFF inalterado; um recibo de cache recente
não atualiza uma observação antiga. Timestamp futuro permanece inválido.

O estado de uso pertence exclusivamente a `contexto_vehicle_primary`:

- liga quando o motor conhecido é `on`, mesmo que o evento do sensor seja
  antigo, enquanto a comunicação com o Bluelink estiver saudável;
- desliga quando o motor conhecido é `off`, também sem expirar apenas pela
  idade, enquanto a comunicação com o Bluelink estiver saudável;
- após restart, uma viagem persistida só é restaurada como `true` quando a
  localização atual e fresca ainda confirma que o carro está fora;
- sem evidência suficiente publica `in_use: null`, `in_use_pending: true`, e a
  iluminação permanece bloqueada. Nunca converte stale automaticamente em
  `false`.

Mudanças confirmadas de motor são observadas simetricamente: `on` por 5 s e
`off` por 5 s entram imediatamente no normalizador. Isso evita esperar o
próximo snapshot periódico para iniciar ou encerrar o contexto de uso, mantendo
o mesmo filtro contra oscilações nos dois sentidos.

Quando uma chegada `not_home -> near_home` ocorre antes do anoitecer ou antes de
a integração atualizar o motor, `iluminacao_seguranca` preserva a intenção de
aproximação por até `local_excursion_minutes` (90 minutos). Para reexecutá-la,
a mesma pessoa precisa estar em `near_home`, com localização `ready` e atual.
GPS vencido suspende o replay sem apagar a intenção. Uma posição atual fora
de `near_home` e `home`, ou o vencimento do prazo, cancela a pendência.
Uma transição confirmada para `home` pode concluir a mesma chegada na janela
de `arrival_recovery_minutes` (15 minutos), conforme os gates descritos abaixo.
A posição do veículo não mantém a intenção de um morador. Assim, uma entrada
antes do anoitecer pode ser reavaliada quando a luminosidade e a telemetria do
motor convergirem, respeitando a validade da localização e o prazo original.

O replay exige luminosidade ready e `below_horizon`. O gate normal exige
`in_use=true`, motor `on` conhecido e comunicação saudável com o Bluelink. A chave
`switch.garagem_vehicle_primary_bypass_do_motor_para_iluminacao_de_chegada`
oferece uma alternativa somente quando uma tentativa real de wake/API falha;
a idade do evento do motor, isoladamente, não libera o bypass. Quando há falha
real de comunicação, porém, o último `off` deixa de ser prova atual e o bypass
automático pode liberar o refletor; essa prioridade deliberadamente favorece
um possível acendimento antecipado em vez de perder a chegada. O
estado da posição do carro nunca autoriza o acendimento. Em chegadas de
moradores, essa posição é apenas diagnóstica: `ON` conhecido e API saudável
liberam o gate, enquanto `OFF` conhecido e API saudável continuam bloqueando.
O Node-RED liga a chave automaticamente enquanto a API do veículo está em falha
ou backoff. Se ela já estava ligada manualmente, a automação não assume a
posse nem a desliga na recuperação; um `ON` automático só volta para `OFF`
depois que a API confirma recuperação. A intenção só é removida depois que o despacho de acendimento passa
por todos os gates, ou quando uma das condições de cancelamento ocorre.

O gate recebe `context.in_use` e a validade canônica do motor. ON vencido não
autoriza o efeito: a chegada fica pendente até uma confirmação atual, dentro
da janela de recuperação. A posição antiga do carro não invalida, por si só,
um motor atual.

`security.vehicle_primary-context.v1` foi mantido em `v1` após a auditoria dos
consumidores reais do repositório. A ampliação de `in_use` de booleano para
`true | false | null` não é puramente aditiva, mas todos os consumidores estão
no mesmo conjunto de flows e usam comparação estrita com `true`; nenhum
consumidor externo ou legado foi encontrado. `null` bloqueia o gate e não é
interpretado como `false`. Uma fronteira externa futura deverá publicar uma
nova versão em vez de assumir essa compatibilidade interna.

## Acendimento

`iluminacao_seguranca` liga o refletor somente quando todas as condições são
verdadeiras:

1. há um evento `security.arrival.v1` com `arrival_direction: returning` e
   `external_cycle_confirmed: true`;
2. a origem é `resident_primary` ou `resident_secondary`, o estágio é
   `approach`, a transição vem de `not_home` ou outra zona externa para
   `near_home` (ou recupera um ciclo externo já armado), e a localização atual
   da mesma pessoa permanece `ready`, não stale e em `near_home`. Também aceita
   o salto direto de zona externa ou indisponibilidade para `home`, com ciclo
   externo confirmado e posição atual em casa. Evento do carro, saída, rebote
   `near_home -> home` ou evento malformado termina em `BLOQUEADO`;
3. `sun.sun` está `below_horizon`;
4. `vehicle_primary_in_use` é verdadeiro e o motor atual está `on`, **ou** o
   bypass de posse manual está ligado e a comunicação do motor falhou.
   ON vencido, OFF atual ou antigo e bypass de posse automática não autorizam
   o acendimento automático, inclusive no salto direto para HOME. O gate final
   revalida o contexto do motor para rejeitar perda da prova entre os gates;
5. pessoas, sol e estado físico do refletor estão ready/reconciliados; o
   readiness do motor é obrigatório no caminho normal e dispensado apenas pelo
   bypass restrito descrito acima;
6. o refletor físico está `off` e não foi marcado como ativo por chegada;
7. não há supressão pós-desligamento ativa.

Depois de todos os gates, a ação grava no store `persistent` o lifecycle
`security_light_lifecycle_v1`: `active_by_arrival`, `on_since`,
`force_off_at`, dedupe recente e `updated_at`. Eventos barrados por claridade,
readiness ou estado do vehicle_primary não consomem o dedupe do refletor.

A origem do acendimento pode ser somente `resident_primary` ou
`resident_secondary`. Quando o motor atual está `on`, a entrada de qualquer
residente em `near_home` aciona a avaliação independentemente da posição do
veículo. Para residentes, o retorno precisa estar armado por
`not_home` ou outra zona externa. `unknown`/`unavailable` só recuperam um armado
externo já existente; não criam uma chegada. Essas transições de recovery ficam
restritas à iluminação e não são publicadas como chegada geral para o desarme.

A exceção para uma parada próxima também é restrita à iluminação. A borda
`home -> near_home` apenas abre o ciclo local configurável (90 min por padrão).
O fluxo registra o primeiro `on` como partida e só aceita um `off` posterior a
ele; então outro `on` pode representar a volta. Um snapshot `off` enquanto o
carro ainda nem foi ligado não arma o retorno. Assim, a saída inicial não é
confundida com chegada; o segundo `on` reavalia imediatamente a pessoa com
localização atual em `near_home` ou `home`.

O evento de chegada leva também um snapshot mínimo da localização canônica que
o produziu. Se o evento e o contexto percorrerem links diferentes, essa
evidência monotônica impede que o gate ainda leia por alguns milissegundos a
posição anterior e bloqueie uma entrada válida em `near_home`.

O recovery também leva esse snapshot, inclusive ao saltar diretamente para
`home`. A fronteira final de acionamento revalida a mesma evidência; corrigir
apenas o primeiro gate deixava a chegada sujeita à corrida com o cache antigo.
Um cache mais recente prevalece e GPS vencido continua bloqueado. O estado
persistido de falha de comunicação do motor é consultado tanto na reavaliação
quanto no gate de chegada, mesmo quando o bypass já tinha posse manual.

Se o motor muda para `on` depois que o morador já entrou em `near_home`, o evento
confirmado de motor reavalia imediatamente a chegada enquanto o ciclo externo
daquela pessoa continuar armado e a localização ainda estiver atual. Se a
posição já venceu, o fluxo solicita uma leitura nova somente ao telefone dessa
pessoa e aguarda o callback: `near_home` atual permite a reavaliação; `home`,
saída do raio ou nova ausência de localização permanecem bloqueados. Um mero
snapshot repetindo motor `on`, ou um morador em `near_home` sem ciclo externo,
não recria a chegada. A ativação válida do bypass durante falha comprovada da
integração faz a mesma reavaliação, inclusive se a intenção temporária de 15
minutos já tiver expirado.

O estado `sensor.security_light_last_decision` registra no Recorder a última
decisão canônica (`turned_on`, bloqueios por claridade, motor, localização,
direção ou `waiting_location_refresh`) com apenas papéis lógicos e timestamps.
Isso permite backtests futuros sem inferir o motivo a partir do estado físico
do refletor.

Também chama `switch.turn_on`, avisa os moradores e inicia o backstop de 15
minutos.

Se um residente chega ao estágio `home` enquanto o lifecycle do refletor ainda
está ativo, o canvas agenda uma atualização extraordinária do carro para 90
segundos depois dessa confirmação de `home`. O prazo não começa na entrada em
`near_home` nem no acendimento do refletor. Quando vence, a solicitação atravessa
o deadline periódico de 30 minutos e a pausa noturna, mas continua serializada
pelo controle de chamada em andamento. A confirmação de `home` não desliga a
luz diretamente: somente uma observação nova do motor `off`, posterior ao acendimento,
pode iniciar a carência de desligamento antes do backstop de 15 minutos.

O primeiro ciclo que liga o refletor — ou que determinaria o acendimento, mas
encontra o atuador `unknown`, `unavailable`, stale ou não reconciliado — grava
um latch persistente de notificação. Enquanto esse latch estiver ativo, novas
chegadas não repetem avisos de `turn on` nem de “seria ligado”. Uma observação
física confirmada em `off` libera o latch; `on` o mantém mesmo que o Zigbee
fique indisponível logo depois.

## Desligamento e confirmação pós-chegada

| # | Condição | Efeito |
| --- | --- | --- |
| 1 | motor OFF com observação posterior ao acendimento e atual | carência de `off_grace_seconds` (90 s); revalidar antes do efeito |
| 2 | refletor ativo por 15 min | imediato ao vencer o backstop |

Uma transição confirmada de `resident_primary` ou `resident_secondary` para
`home` agenda, em uma pendência independente por morador, `vehicle_refresh_at`
para 90 segundos depois; o estágio
`near_home` não cria esse prazo e a posição `home` do próprio veículo também
não o cria. O agendamento continua válido quando a integração do carro está
indisponível, pois sua finalidade é justamente pedir uma leitura nova. Uma
atualização genérica da trava não ignora o filtro de 5 s. O backstop grava
`force_off_at`. Após desligar, `cooldown_until` bloqueia religamento por cinco
minutos. Os prazos são absolutos e reconstruídos no restart; nenhum depende
exclusivamente de um `delay` residente em memória.

### Aproximação para iluminação e diagnóstico de OFF

`near_home` permanece uma classificação canônica de preparação em 350 m.
O refletor exige a distância canônica ao acesso (`gate_distance_m`) dentro de
`approach_radius_m`: padrão 180 m, ajustável entre 30 e 350 m no grupo de
política da iluminação. Com 350 m, a leitura do anel de 300 m acendia o
refletor em passagens pelo bairro; o histórico privado de 30 dias mostrou
essas passagens entre 205 e 322 m do acesso. O limite de 180 m as exclui e o
anel do portão fornece a leitura da chegada real. Chegada confirmada em `home` continua aceita; seu raio
permanece 100 m. Coordenadas pertencem somente à configuração privada.
A intenção fora do limite permanece pendente e atravessa novamente os mesmos
gates quando a posição muda. Ausência de distância bloqueia a aproximação;
o evento carrega a distância canônica ao portão até a fronteira final.
Eventos legados parciais só podem completar essa distância com um cache da
mesma observação; uma posição nova sem distância não herda a distância antiga.
A fronteira final revalida a posição. O diagnóstico publica
`waiting_approach_distance` quando aguarda o acesso.

Cada morador mantém sua própria intenção persistente em
`security_light_pending_arrivals_v1`; a aproximação de outro morador não a
substitui. O campo singular continua como seleção compatível para o replay.
Se o GPS saltar da aproximação para `home`, a intenção existente só passa à
janela de recuperação após transição HOME confirmada, aceita e da mesma
pessoa, com observação atual e posterior à original. Preserva a prova de
retorno e limita a nova janela ao prazo original. Snapshot isolado, fonte
diferente, posição antiga e intenção expirada não autorizam essa promoção.
O acendimento consome todas as intenções concorrentes do ciclo.

O OFF exige observação posterior a `on_since`, com idade máxima definida em
`vehicle_signal_fresh_minutes`, sem falha de comunicação nem timestamp futuro.
A referência é `telemetry_updated_at` do provedor; na ausência dela, usa-se
`engine_updated_at`. Atualização do contexto, trava ou GPS sozinha não renova
a prova do motor. OFF antigo não autoriza acendimento nem encerra um ciclo
posterior à observação.

O desligamento valida o motor independentemente de `vehicle.ready`: esse
indicador agregado também depende do GPS e da inferência de uso do carro.
GPS vencido ou uso ainda indeterminado não invalidam uma confirmação OFF
recente. Estado de motor desconhecido, comunicação com falha e evidência
antiga continuam bloqueando tanto o agendamento quanto o efeito final.

A primeira prova válida agenda 90 s de carência. Duplicatas não prorrogam o
prazo; motor ON ou perda da prova cancelam a pendência. O prazo é persistido e
reconstruído após restart, com revalidação do ciclo, disponibilidade física e
telemetria no efeito final. O backstop de 15 min permanece independente.
`SECURITY_LIGHT_OFF_BLOCKED`, `SECURITY_LIGHT_OFF_SCHEDULED` e
`SECURITY_LIGHT_OFF_REQUEST` registram motivo, timestamp e idade da evidência;
`SECURITY_LIGHT_OFF_ACCEPTED` registra aceite do serviço, sem confundi-lo com
confirmação física do relé. Não incluem coordenadas.

Teste manual: no grupo **11. Teste OFF isolado**, execute **1: reset**, depois
**2: rejeitar OFF antigo** (não deve agendar OFF), depois **3: OFF novo e
carência**. Aguarde 90 s e verifique `SECURITY_LIGHT_OFF_DRY_RUN`, com
`simulated: true` e `dispatched: false`. Repita o reset ao terminar. Todo o
estado fica em chaves `__test`; não há chamada ao dispositivo. Regressões em
`test-security-light-off-policy.mjs` cobrem prova velha, futura, ausente,
falha de comunicação, cancelamento, duplicata, restart e backstop; o replay
em `test-security-light-flow.mjs` cobre o limite de aproximação, o salto para
HOME e a preservação de intenções simultâneas por morador.

## Refresh

- Tick base: 30 s, com snapshot de pessoas e vehicle_primary.
- iPhones: geofences e mudanças significativas do iOS produzem os eventos
  responsivos. O mesmo coordenador por morador renova preventivamente a posição
  aos 5 min em `near_home` e aos 10 min nas demais situações, inclusive `home`.
  Esses prazos são idades da observação, não timers reiniciados por republicação.
  O veículo fora, sozinho, não solicita localização dos telefones. Os controles
  ficam no grupo `0c. Renovação GPS` e o prazo de aproximação no grupo `0b` de
  `localizacao_pessoas`; a validade continua em 15 min.
  Sem posição nova, são até três pedidos com espaçamento mínimo de 60 s.
  Após a terceira tentativa sem resposta, a ausência de evidência fica somente
  no diagnóstico persistente e no status do nó, sem push nem aviso persistente.
  Pedidos best-effort sem GPS novo não comprovam falha de conexão ou permissão,
  e podem esgotar as tentativas antes de a posição vencer. Avisos antigos dessa
  condição são removidos silenciosamente, sem declarar recuperação do GPS.
  Erros efetivos de serviço e conexão continuam no observador global.
  Uma posição realmente nova e atual zera tentativas e o diagnóstico pendente.
  Aceite do serviço, heartbeat ou posição mais nova porém vencida não são sucesso.
  Depois da rajada, os intervalos crescem de 30 min para 1 h, 2 h e no máximo 4 h,
  evitando sobrecarregar os serviços externos. Nenhuma cadência garante resposta
  do iOS/iCloud; os limites de bateria e entrega continuam existindo.
  A vigília de uma chegada já comprovada também pede renovação: aos 5 minutos em
  `near_home`, ou quando motor/bypass se tornam válidos com posição vencida,
  ela pede atualização ao telefone correspondente. A
  segunda tentativa ocorre após 1 minuto sem posição nova, inclusive com motor
  desligado. Cada observação realmente nova reinicia essa vigília, permitindo
  acompanhar uma parada longa perto de casa. Sem resposta, são no máximo duas
  sondas por observação; ao vencer o frescor, a decisão canônica registra
  `location_refresh_failed` uma vez. Um aceite do serviço ou o mesmo GPS ainda
  dentro dos 15 minutos não conta como callback novo. O refletor continua
  bloqueado com localização vencida.
  Sondas do anel, vigília e tick periódico compartilham o mesmo dedupe e backoff
  antes dos serviços Companion/iCloud; não somam chamadas concorrentes. Testes
  usam memória separada e a remoção de aviso legado termina no dry-run central.
  Para verificar manualmente, use os estados sintéticos e o reset do tab de
  pessoas; para avançar o relógio sem esperar nem alterar produção, execute
  `node nodered/tools/test-people-proactive-refresh.mjs`. O replay cobre as bordas
  de 5/10 min, tentativas silenciosas, recuperação, restart lógico e isolamento.
- `request_location_update` é best-effort: `public_bindings` agenda a
  notificação móvel sem aguardar a conclusão do serviço remoto. O aceite do
  Home Assistant não comprova uma posição nova; o ciclo seguinte reavalia os
  trackers. Desconexão ou timeout transitório atualiza somente o status local,
  sem criar um segundo erro no nó tratador; falhas inesperadas continuam sendo
  notificadas pelo observador a partir do nó de serviço original.
- No iOS, a permissão de localização `Sempre` é necessária, mas não garante
  execução em segundo plano. Quando uma fonte deixa de reportar, atualize e
  abra o Companion App no servidor correto, confirme Localização Precisa,
  Atualização em 2º Plano, Dados Celulares e Notificações, não force o
  encerramento do aplicativo e redefina o Push ID se ele estiver ausente.
  O painel só volta a declarar a fonte saudável após um callback real do
  telefone.
- vehicle_primary: a política fica visível no tab `contexto_vehicle_primary`,
  nos grupos `3. Configuração dos intervalos do veículo` e `4. Política
  visual`. Os seis injects numéricos são a única configuração: 1 min quando
  há aproximação em `near_home` e o motor está `off`, 5 min com motor `on`,
  15 min quando está `not_home`, 30 min
  no ciclo saudável quando ambos estão `home`, início 0h e fim 6h para a pausa
  noturna nessa última condição.
  Para mudar um valor, abra o inject correspondente, altere o número e faça
  Deploy. Essa presença usa a mesma fonte de melhor localização mostrada no
  mapa; divergência de uma fonte não selecionada fica apenas no diagnóstico.
  Uma chegada externa armada em `near_home` não perde a frequência rápida só
  porque o telefone venceu: sua última posição continua sendo intenção de
  refresh, limitada pela janela canônica de 90 min e sem autorizar efeitos.
  O contrato entre abas transporta o horário real de cada morador. A proximidade
  atual do veículo também pode acelerar somente o polling; sua posição não
  autoriza o refletor. Ambos os moradores atuais em `home` encerram essa faixa.
  Motor desconhecido mantém 1 min apenas quando há chegada externa/local armada;
  sem essa confirmação continua com 5 min. Fora desse estado, a recuperação do
  próprio veículo usa o intervalo configurado para fora, inclusive em casa,
  fora dessa pausa noturna; um bloqueio explícito do provedor ainda pode impor
  backoff maior. A troca de cadência nunca encurta esse prazo: inclusive comandos
  extraordinários e manuais aguardam a liberação do provedor. O coordenador,
  o aceite/erro da API e o dashboard não
  recalculam esses números; consomem o resultado e a telemetria desses blocos.
- A transição confirmada de qualquer residente de `home` para `near_home` ou
  `not_home` dispara imediatamente um `force_refresh` do vehicle_primary,
  independentemente do deadline periódico. Esse comando acorda o veículo e
  busca o estado novo para determinar se o morador está usando o carro. Eventos
  repetidos são deduplicados e uma chamada realmente em andamento continua
  serializada.
- A transição confirmada de chegada ao estágio `home`, independentemente do
  lifecycle do refletor, agenda para 90 segundos depois uma atualização
  extraordinária pelo mesmo
  coordenador. Ela atravessa o intervalo normal de 30 minutos e a pausa
  noturna; `near_home` não agenda essa confirmação. O bypass é uma decisão
  visual nomeada no tab de iluminação; não existe agendador JavaScript
  paralelo.
- O Node-RED é o único agendador de wake real. No backend brasileiro, o
  `kia_uvo` no Home Assistant lê somente o cache do Bluelink a cada 15 min;
  esse polling não acorda o carro nem chama o agendador nativo de force
  refresh. Respostas de rate limit ativam backoff progressivo de 15 min a 6 h
  e bloqueiam wakes e releituras adicionais até o prazo vencer.
  Se o provedor informar liberação antecipada, o prazo que ele impôs é retirado;
  a cadência local é reavaliada e a falha de comunicação só é encerrada com
  telemetria nova. Um prazo posterior de outra proteção não é removido.
- Entrada no anel/chegada: a solicitação volta por um par `link out`/`link in`
  ao mesmo coordenador persistente, em vez de chamar o binding diretamente.
- Mudança de zona ou deslocamento GPS significativo: solicita avaliação
  imediata do refresh e marca motor/contexto como potencialmente stale. O wake
  ainda respeita o intervalo vigente de 15 ou 30 min. A posição de referência é persistida somente
  para dedupe; logs registram tipo de movimento e distância arredondada, nunca
  latitude/longitude.
- O heartbeat `source_reported_at` preserva o horário real da fonte através dos
  aliases. Ele diagnostica atividade, mas não renova `location_observed_at` nem
  autoriza chegada usando coordenadas antigas.
- O refresh do vehicle_primary persiste tentativa, próxima tentativa e último sucesso.
  Também persiste `request_in_flight` com lease conservador; o Home Assistant
  mantém um lock adicional no botão privado. Assim, duas entradas simultâneas
  são coalescidas e no máximo uma chamada alcança a API.
  Falhas reais usam 15 min fora da pausa noturna; com ambos em casa, a janela
  00:00–05:59 não produz wake automático. Se uma chamada ficar sem conclusão,
  o fluxo pode reler o cache com `kia_uvo.update`, aguardar 15 s e reavaliar a
  telemetria; cache idêntico não invalida o estado conhecido. Se a integração ainda
  não carregou e o serviço não existe, o fluxo não faz essa chamada: reagenda
  o retry em 15 min e libera a releitura imediatamente quando as entidades
  reaparecem. Sucesso
  limpa tentativas e aplica o mesmo intervalo normal. O contador satura no
  quinto estágio. Não há rajada no restart porque
  `last_request_at` e `next_allowed_at` são persistidos e o piso é reconstruído
  a partir do último despacho e estendido no aceite da chamada. Assim, o prazo
  selecionado começa quando o serviço retorna, sem uma próxima tentativa alguns
  segundos antes do piso interno do backend.
- O clique `Atualizar agora` usa `reason=manual_force` e ignora o deadline
  automatico. O lease do Node-RED e o lock do Home Assistant continuam
  serializando chamadas; depois do aceite manual, a agenda automatica recomeça
  em 15 ou 30 minutos conforme a presença atual. O botão também funciona na
  pausa noturna.
- O retorno de `public_bindings.call` confirma apenas o transporte. O wake só
  tem sucesso quando `sensor.vehicle_primary_last_updated_at` avança além do
  baseline da tentativa. `401 Unauthorized`, timeout e ausência de dados novos
  mantêm backoff; o polling de cache BR continua recuperando autenticação e
  telemetria sem descarregar o config entry.
- `ON`/`OFF` antigos continuam confiáveis apenas enquanto a comunicação com a
  API estiver saudável. `engine_communication_failed` é ativado por falha real
  da chamada, inclusive wake aceito sem telemetria nova, e só é limpo depois de
  avanço semântico confirmado. Durante a falha, o bypass automático pode
  superar um `OFF` antigo para não perder o acendimento de chegada.
- A chamada legada `homeassistant.update_entity` que acompanhava o refresh do
  vehicle_primary continua sincronizando os dois trackers de iPhone, mas agora por um
  contrato explícito `contexto_vehicle_primary -> localizacao_pessoas`; nenhuma entidade
  de pessoa permanece dentro do flow do veículo.

Quando o refresh é motivado por alguém fora, a distância usada para escolher
30 s ou 60 s considera os trackers de pessoas. A presença estacionária dos
dois residentes não é mais confundida com falha de GPS e não cria um loop de
`request_location_update` a cada tick.

## Restart, persistência e readiness

`nodered/settings.js` mantém o store padrão `memoryOnly` e oferece o store
nomeado `persistent` (`localfilesystem`). Somente intenção e histórico limitado
optam por ele; entidades atuais do HA continuam sendo a verdade física. O
inventário completo está em
[`SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.md`](SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.md).
No container, o caminho é explicitamente `/data/context`, coberto pelo volume
`./nodered:/data`; cache e flush de 120 s são declarados no próprio settings.

```mermaid
flowchart TD
    N[Node-RED startup] --> P[Restaurar lifecycle e histórico persistido]
    N --> H[Ler entidades atuais do HA]
    H --> F[Validar freshness e timestamps]
    P --> R[Reconciliar com estado físico]
    F --> R
    R --> C{people + vehicle_primary + sol + refletor ready?}
    C -->|não| B[Bloquear efeitos físicos e aguardar sinais]
    C -->|sim| D[Publicar contexts ready e retomar deadlines]
```

O grupo visual `0. Startup / Reconciliação` consulta
`switch.refletor_portao_carros` no startup e a cada 60 s, além de acompanhar
mudanças físicas:

- físico `off` + lifecycle ativo: corrige o lifecycle, sem enviar serviço;
- físico `on` + lifecycle inativo: presume origem manual/desconhecida e não
  desliga;
- físico `on` + lifecycle válido por chegada: restaura carência e backstop;
- `unknown`/`unavailable`: marca `light_reconciled: false` e bloqueia ligar ou
  desligar.

Uma leitura física precisa ter sido observada nos últimos 2 min. Se um deadline
recuperado vencer durante indisponibilidade, ele é bloqueado e fica elegível
para novo agendamento assim que uma consulta física confiável reconciliar o
estado; o deadline absoluto original não é estendido.

O tick inicial ocorre após 2 s e converge assim que o HA responde. Se HA e
Node-RED reiniciarem juntos, snapshots parciais não liberam side effects. Se
apenas um reiniciar, os eventos `outputInitially` e o ciclo periódico
reconstroem o mesmo estado. Lifecycle corrompido, futuro absurdo ou com mais de
24 h é descartado; cooldown acima de 30 min também é invalidado.

## Fail-safe

- HA, localização, motor, trava, sol ou refletor indisponível: contexto não
  ready; não liga, não desliga e não anuncia uma chegada nova.
- Bluelink indisponível: mantém contexto confirmado apenas para futura
  revalidação e limita retry por backoff.
- Snapshot incompleto/antigo: não sobrescreve snapshot mais novo e não vira
  booleano falso.
- Snapshots com o mesmo timestamp e payload divergente preservam o primeiro e
  geram aviso; um snapshot realmente posterior `ready: false` prevalece para
  derrubar readiness de forma conservadora.
- Refletor ligado manualmente: preservado; somente lifecycle comprovadamente
  criado pela automação permite desligamento automático.
- Viagem ou chegada: dedupe com TTL de 10 min evita replay após restart; dados
  de dedupe não crescem sem limite.

## Organização visual

## Teste manual do motor e da chegada

Na aba `contexto_vehicle_primary`, o grupo de testes manuais mantém um estado
sintético cumulativo e isolado das entidades reais. A sequência recomendada é:

1. `RESETAR testes do vehicle_primary` (o motor sintético volta para `OFF`);
2. selecionar `Motor sintético do vehicle_primary → ON` ou `→ OFF`;
3. executar `vehicle_primary 1/3 → not_home`, `2/3 → near_home` e
   `3/3 → home`.

Na aba `localizacao_pessoas`, a sequência negativa `NEG SAÍDA 1/2:
home → near_home` seguida de `NEG SAÍDA 2/2: near_home → home (rebote)` comprova
que os dois eventos terminam em `BLOQUEADO: saída/rebote (sem efeitos)`. O gate
final de `iluminacao_seguranca` fornece uma segunda defesa visível contra
eventos sem direção de retorno.

Os passos de localização de qualquer residente e do veículo preservam o último
estado de motor escolhido. Assim,
o mesmo cenário exercita o gate `vehicle_primary está em uso?` em
`iluminacao_seguranca`: `ON` produz contexto `in_use=true` com estado conhecido
e mostra `TESTE: vehicle_primary em uso — gate aprovado`; `OFF` produz
`in_use=false` e mantém a chegada pendente enquanto a pessoa sintética
permanecer em `near_home`. Na aba `iluminacao_seguranca`, os controles
`TESTE: bypass ON (isolado)` e `TESTE: bypass OFF (isolado)` exercitam a chave
sem alterar o switch real. O cenário comprova que `ON` antigo não autoriza
iluminação, que somente o bypass de posse manual pode autorizar durante falha
real de comunicação e que `OFF` conhecido bloqueia com API saudável. A mesma chegada pode ser mantida por até 15
minutos e reprocessada quando o sol muda para `below_horizon` ou quando o
Bluelink conclui sua atualização tardia.
O `test_mode` então atravessa disponibilidade do refletor, dedupe e lifecycle
isolado, near_home a `TESTE FINAL: ações simuladas — nenhum dispositivo
acionado`. Esse terminal registra que refletor, dois avisos e backstop seriam
executados, todos com `simulated=true` e `dispatched=false`; nenhum serviço de
dispositivo é chamado.

Quando a sequência de aproximação do veículo solicita wake ou atualização de
viagens, ela também atravessa o coordenador e os guards de despacho. No modo de
teste, ambos terminam em `Terminal dry-run do vehicle_primary`, com
`external_call_sent=false`, `simulated=true` e `dispatched=false`; nem o
binding público nem a API Bluelink são chamados.

A cobertura manual e as exceções de segurança de todos os tabs Node-RED ficam
declaradas em `nodered/tools/manual-test-policy.json`. Um tab novo sem
estratégia, evidência e regressão correspondente falha em `flows:validate`.
Tabs novos ou alterados devem usar `manual_full_dry_run`: o teste percorre o
mesmo caminho lógico da produção e se separa apenas na fronteira final, para um
terminal sem fios de saída que declara `simulated=true` e
`dispatched=false`. Fluxos cujo replay completo não seja seguro permanecem
automatizados e documentam a justificativa, em vez de ganhar um botão físico.

As abas seguem `Eventos -> Normalização -> Contexto -> Decisão -> Ação`.
Saída, retorno aceito, recovery e bloqueio permanecem como caminhos nomeados e
visíveis em blocos; mudanças de regra não devem esconder decisões em ligações
ou consumidores externos. Grupos delimitam cada responsabilidade. `link nodes` são usados somente nas
fronteiras de domínio, no salto entre detecção e ações do vehicle_primary, no timeout e
nos testes manuais. O renderizador estático verifica a geometria:

```bash
cd nodered
FLOW_LAYOUT_DIR=/tmp/security-flow-layouts \
  node tools/render-flow-layout.mjs \
  localizacao_pessoas contexto_vehicle_primary contexto_chegadas iluminacao_seguranca
```

O aceite atual é zero wires acima de 500 px e zero wires voltando da direita
para a esquerda nas quatro abas.

## Validação

Para reproduzir manualmente o recovery direto sem dispositivos, use o reset
dos testes e mantenha motor sintético `OFF`. Execute `not_home`, aguarde a
confirmação externa de 60 s e execute `near_home`. Em seguida use o controle
`resident_primary_invalid_home` (`unknown -> home`) e selecione motor
sintético `ON`: com o ciclo previamente armado e o sol abaixo do horizonte,
o recovery pendente deve terminar em `TESTE FINAL`, com refletor simulado e
`dispatched=false`. Repita após reset, sem armar o ciclo: deve permanecer
bloqueado. Os replays
automatizados cobrem os dois moradores, `unknown` e `unavailable`, consumo do
armado, ordem evento/contexto e a expressão JSONata publicada no canvas.

```bash
cd nodered
npm run flows:validate
npm run flows:test-security
npm run flows:test-alarm-arrival
```

`flows:test-security` executa 85 cenários de regressão, incluindo
estados inválidos, restart, eventos fora de ordem, simultaneidade e falha/sucesso
de refresh, inclusive movimento dentro da mesma zona, simetria de motor
`on`/`off`, replay real de chegada após atraso `off -> on` e preservação de
`home`/`near_home`/`not_home` com `away` derivado, saída com rebote e o gate final
de direção.
`flows:test-security-recovery` acrescenta 48 cenários de restart e recuperação;
`flows:test-security-adversarial`, mais 23 casos adversariais com relógio
controlado para reconciliação e deadlines. São replays offline dos
`function nodes` e uma validação estrutural;
não substitui um teste de campo com os iPhones, o veículo e a API Bluelink.

O replay `node nodered/tools/test-security-light-return-recovery.mjs` cobre 48
cenários sintéticos: seis ordens de startup para ambos os moradores, evidência
inválida, claridade, consumo final, encerramento de ciclo, pendências concorrentes
e retornos após três horas com reinício e motor atual, vencido ou indisponível.
Os casos autorizados atravessam o terminal final com `simulated: true` e
`dispatched: false`; nenhum dispositivo ou notificação é acionado. Use esse replay
para testar reinícios e ordenação sem reiniciar o Node-RED residencial. Os controles
manuais existentes continuam usando reset e contexto sintético separado.

Backtests históricos devem declarar janela, cobertura por fonte e hipóteses
do simulador. Transições GPS não são uma contagem de chegadas físicas; rebotes
durante a saída exigem revisão. Um replay com entradas históricas fixas não
prevê respostas a novos pedidos de GPS ou do veículo, nem atribui comandos
manuais do refletor. Evidências de localização e resultados residenciais
permanecem privados; somente regressões sintéticas são versionadas.

### Renovação durante retorno pelo bairro

Com ciclo externo armado, posição atual fora de HOME e distância dentro de
`people_approach_radius_m` (padrão 1.500 m; limites 350–3.000 m), o coordenador
solicita posição após `people_approach_refresh_seconds` (padrão 60 s; limites
60–300 s). Os controles ficam no grupo 0c de `localizacao_pessoas`. Ausência de
distância válida, morador em HOME ou ciclo não armado mantém a cadência normal.
As sondas compartilham dedupe, três tentativas e backoff com os demais pedidos;
proximidade não remove bloqueios do provedor nem renova artificialmente o GPS.

Isso aumenta as oportunidades de receber posição antes da chegada. Não produz
um aviso antecipado sem observação: saltos diretos para HOME seguem a mensagem
de chegada confirmada. Os avisos são independentes do meio de transporte, e
a aceitação pelo serviço não comprova apresentação no celular.

### Leitura do motor durante paradas próximas

O comando conjunto transporta a distância canônica de cada residente. Uma
posição atual fora de HOME e dentro de `people_approach_radius_m` (1.500 m)
mantém a faixa de leitura do veículo mesmo fora de near_home: 1 min com motor
OFF conhecido, 5 min com motor ON. Ausência de distância, posição vencida ou
indisponível não ativa essa faixa. Ambos em HOME encerram a faixa próxima; o
prazo imposto pelo provedor, a chamada em voo e os limites de retry continuam
prevalecendo. Isso muda a obtenção de evidência, nunca autoriza a iluminação.

A consulta extraordinária 90 s após HOME também ocorre quando o motor está
indisponível ou o OFF é anterior à chegada. Somente OFF atual do provedor
(`telemetry_updated_at`, ou `engine_updated_at` quando ausente), posterior à
chegada e sem falha de comunicação dispensa a consulta. Atualização do envelope
de contexto não renova essa prova. O replay com telemetria histórica não pode
inventar o ON que uma consulta adicional poderia ter obtido.

### Replay seguro de retorno local por GPS

No grupo **12. TESTE GPS local**, execute **1: reset GPS**, **2: saída 140 m**,
**3: afastar 320 m**, **4: voltar 240 m**. Para o negativo, repita reset, saída
 e afastamento, terminando em **NEGATIVO: oscilar 310 m**. Todos os dados ficam
em chaves `__test`; o motor sintético permanece ON sem parada intermediária.
Os gates reais de noite e disponibilidade continuam aplicáveis; quando prontos,
o positivo termina em `light_full_dry_run_terminal_v1`, com `simulated: true`
e `dispatched: false`. O negativo não gera chegada. O teste automatizado
`test-security-light-flow.mjs` cobre ambos os moradores, persistência serializada,
saída, duplicata, GPS vencido/impreciso, motor OFF, ausência de afastamento,
consumo único e os controles manuais até o terminal, sem efeitos residenciais.
