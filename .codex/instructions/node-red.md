# Contratos do Node-RED

## Organização obrigatória dos canvases Node-RED

Antes de deploy, commit ou push de Node-RED, organize grupos e direção de
leitura; não sobreponha nós/grupos nem deixe nós fora do grupo. Altere também a
fonte geradora e regenere `nodered/flows.json`. Execute
`npm --prefix nodered run flows:validate-layout` e renderize/inspecione os tabs
alterados com `npm --prefix nodered run flows:render -- <tab...>`.
`validate-node-red` inclui esse gate no `pre-push`; nunca o ignore ou remova.

Em tabs novos ou alterados, substitua por pares nomeados `link out`/`link in`
qualquer ligação que passe por cima de outro nó/grupo, cruze várias trilhas ou
tenha mais de 500 px. Posicione o `link out` junto da origem e o `link in` junto
do destino, mantendo a direção de leitura. Use
`npm --prefix nodered run flows:render-strict -- <tab...>` e não permita piora
em relação a `nodered/tools/flow-layout-benchmark.json`. Os canvases aprovados
em 2026-08-29 são o benchmark inicial; a inspeção visual continua obrigatória
para detectar cruzamentos que não sejam mensurados geometricamente.

Todo canvas Node-RED versionado deve preservar margem esquerda mínima de 64 px
antes do primeiro grupo, usando `contexto_vehicle_primary` como referência.
Execute `npm --prefix nodered run flows:apply-left-margin` depois de regenerar
os flows; `flows:validate-layout` bloqueia qualquer regressão. Ao adequar um
canvas legado, desloque o conjunto inteiro para manter espaçamentos,
alinhamentos e direção de leitura; não comprima os grupos contra a borda.

Ajuste grupos ao conteúdo, com padding e gutters visíveis.
Mantenha o caminho principal curto e da esquerda para a direita; empilhe
alternativas, erros e terminais. Quebre canvases largos em linhas sem inverter
fios. Preserve a geometria aprovada em
`nodered/tools/flow-layout-overrides.json`; ela nunca substitui ligações,
propriedades funcionais nem geradores.

## Testabilidade obrigatória dos fluxos Node-RED

Todo tab funcional novo ou materialmente alterado deve prever como será testado
sem depender de uma ocorrência real. A política versionada fica em
`nodered/tools/manual-test-policy.json` e é validada por
`npm --prefix nodered run flows:validate-manual-tests`.

- Quando houver estados relevantes para a decisão (`on`/`off`, zonas,
  disponibilidade, armado/desarmado), inclua controles manuais para os estados
  nominais e negativos, um reset explícito e instruções de ordem no canvas.
- Prefira estado sintético cumulativo com `test_mode`, chaves de contexto
  separadas e papéis lógicos. O teste nunca deve sobrescrever entidades ou
  memória persistente de produção.
- O teste sintético deve atravessar a mesma normalização, decisões, gates,
  dedupe e lifecycle da produção até a fronteira final de side effects. Não o
  encerre antecipadamente em um gate apenas para evitar a ação.
- Na fronteira final, separe obrigatoriamente produção e `test_mode`: produção
  segue para os dispositivos; teste segue para um terminal dry-run que registra
  `simulated: true` e `dispatched: false`, sem chamar serviço, MQTT, HTTP,
  `exec`, notificação, desarme, abertura ou qualquer dispositivo.
- Exceção somente quando o usuário pedir explicitamente para testar a entrega
  de uma notificação: o push pode ser o efeito sob teste, deve trazer `TESTE`
  no título e na mensagem, declarar `notification_delivery_under_test` no
  manifesto e manter todos os demais dispositivos em dry-run.
- Para tabs novos ou materialmente alterados, use a estratégia
  `manual_full_dry_run` no manifesto e declare os terminais em
  `dry_run_terminal_ids`. Estratégias manuais legadas não são modelo para novas
  implementações e devem ser migradas quando o respectivo tab for modificado.
- Cada tab precisa declarar uma estratégia no manifesto: teste manual seguro,
  teste manual com efeito explícito, replay automatizado ou não aplicável. As
  duas últimas exigem justificativa; efeitos inseguros não devem ganhar um
  botão manual apenas para satisfazer o gate.
- Altere a fonte geradora, regenere `nodered/flows.json`, acrescente regressão
  automatizada e documente a sequência manual. Converta resultados manuais
  confirmados em casos automatizados reutilizáveis, sem registrar dados
  privados do teste residencial.

## Observabilidade e notificação obrigatórias

Todo tab funcional versionado deve participar do observador global de falhas.
Erros de nós, status persistente de indisponibilidade e perda da conexão com o
Home Assistant ou MQTT precisam convergir no canal central que notifica
`resident_primary` pelo binding lógico `mobile_primary`. A indisponibilidade do
próprio Node-RED deve ser detectada por watchdog nativo no Home Assistant,
independente do runtime observado.

- Depois de criar, remover ou alterar materialmente um tab, execute
  `npm --prefix nodered run flows:update-global-observer` e regenere
  `nodered/flows.json`. O gerador deve permanecer idempotente.
- Execute `npm --prefix nodered run flows:validate-observability`; o gate deve
  falhar se qualquer tab não tiver `catch`, `status`, identificação do tab e
  rota nomeada para o monitor central. Nunca exclua um tab funcional para fazer
  o gate passar.
- O monitor deve deduplicar incidentes, confirmar status transitório antes do
  push e impedir recursão se o próprio canal de notificação falhar. Quando o
  Home Assistant estiver indisponível, preserve `queue: all`; o alerta só pode
  ser entregue quando o serviço voltar e essa limitação deve continuar
  documentada.
- Status vermelho isolado, condição de domínio e erro de chamada de serviço não
  provam queda da conexão compartilhada. Incidentes de Home Assistant e MQTT
  devem exigir texto explícito de desconexão ou indisponibilidade e possuir
  regressão que impeça o alerta duplicado de erro mais queda global falsa.
- Todo tab novo ou materialmente alterado deve manter replay automatizado de
  falha e indisponibilidade até o terminal dry-run compartilhado, sem produzir
  efeitos residenciais.
- Todo alerta novo ou alterado declara seu público pela regra de
  [público do alerta](../../docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md#público-do-alerta):
  somente a Eva quando ela corrige pelo MCP, sem ação do proprietário e sem
  função da casa perdida; proprietário em qualquer outro caso ou na dúvida.
  Declare `observer_alert.audience` (`"eva"` ou `"owner"`) no produtor; a
  escalada ao proprietário após 24 h é obrigatória. Uma aba técnica nova entra
  na lista do monitor só se nenhuma falha de código dela exigir o proprietário.
  Pedidos à Eva vão pela fila privada, nunca por notificação persistente do
  Home Assistant.
- Toda notificação nova ou alterada (celular ou persistente, Node-RED ou YAML
  nativo do HA) segue o [padrão de notificações](../../docs/NOTIFICACOES_PADRAO.md):
  título `Área: assunto`, corpo com o fato, o efeito e `O que fazer:`, sem emoji
  manual (o hub põe o marcador de severidade), `severity` declarada e texto em
  pt-BR **e** en (`translations.en`). Cada destinatário recebe o idioma do mapa
  `NOTIFICATION_LANGUAGES`; os moradores atuais leem pt-BR. Ao tocar um produtor
  de `NOTIFICATION_TRANSLATION_PENDING_SOURCES`, traduza-o e remova-o da lista.
- O inject canônico `TESTE 5: enviar push real` do tab
  `observabilidade_global` é opcional. Use-o somente quando o usuário pedir
  confirmação ponta a ponta ou quando a própria rota de entrega de notificações
  for materialmente alterada. Sua execução não é requisito para deploy, commit
  ou push de outras alterações Node-RED. Quando executado, confirme no log
  `NODERED_GLOBAL_NOTIFICATION_ACCEPTED ... delivery_test=true` e solicite ao
  usuário a confirmação visual no celular. O título e a mensagem devem conter
  `TESTE`; não use nós de produção individuais para esse smoke test.

## Fronteira canônica de dados e decisões

O Node-RED é a fonte canônica das políticas e decisões que pertencem à
automação, mas não precisa substituir produtores naturais de fatos brutos.
Integrações do Home Assistant, MQTT, sensores passivos e workers sanitizados
podem produzir observações; o canvas deve tornar visíveis a seleção de fonte,
validação, configuração, decisão, gates, dedupe, lifecycle, efeitos e
observabilidade. Consumidores recebem o resultado pronto.

Em todo tab novo ou materialmente alterado:

- mantenha parâmetros ajustáveis em grupos próprios, com nome, unidade, valor
  padrão, finalidade, limites e rejeição sem sobrescrever o último valor válido;
- use uma única definição para cada regra e encaminhe todos os consumidores ao
  mesmo contrato por links ou subflows nomeados;
- deixe JavaScript somente para adaptação de protocolo, validação estrutural,
  serialização, normalização ou cálculo que fique mais seguro e legível em
  código;
- mantenha cada função pequena, de responsabilidade única, sem parâmetros
  operacionais ocultos e sem side effect residencial direto; teste-a
  isoladamente e documente sua justificativa;
- preserve produção e `test_mode` no mesmo caminho até o gate final, com estado,
  dedupe e chaves de contexto separados.

## Orquestração canônica de updates

Toda atualização recorrente ou detectável da residência deve aparecer no tab
`atualizacoes_diarias`; não crie cron, watcher, dashboard ou JavaScript paralelo
que instale updates sem passar por esse canvas. Cada superfície usa um subfluxo
visual próprio, mesmo quando compartilha uma ponte privilegiada:

- DietPi e pacotes do host;
- Home Assistant Core, isolado dos demais containers;
- demais imagens de containers;
- dependências npm versionadas do repositório, com audit, atualização de lock e
  rollback próprios;
- integrações HACS versionadas;
- Kia UVO/Hyundai Bluelink com staging, overlay, rollback e promoção próprios;
- firmware de equipamentos físicos;
- fontes ainda desconhecidas, que devem falhar fechadas.

O inventário `update.*` pertence ao Home Assistant como produtor de fatos; a
classificação, autorização, dedupe e escolha do efeito pertencem ao Node-RED.
Integrações presentes em `homeassistant/custom_components/` nunca podem receber
`update.install` genérico: a atualização exige auditoria contra o upstream,
preservação de licença/proveniência, reaplicação mínima dos deltas locais,
testes e validação do runtime. Firmware físico instala a última versão automaticamente, com gate de
frescor, dedupe, bloqueio em andamento e dry-run; sem aprovação por versão. O modo compatível `docker-auto-update.mjs daily` pode existir
para rollback operacional, mas a agenda normal deve usar as etapas visuais
separadas.

## Disponibilidade esperada de dependências externas

Modele separadamente `online`, `offline` e `unknown` quando uma responsabilidade
depender de outra máquina ou serviço. Uma sonda passiva nunca deve acordar,
reiniciar, reconfigurar ou alterar a dependência. `unknown` não pode ser tratado
como confirmação de `online` nem de `offline`.

Um estado normal do domínio não deve fingir ser erro de nó: não crie
`msg.error`, não invoque `node.error()` e não use a rota `node_error` para
representar equipamento intencionalmente desligado, gate bloqueado ou outra
condição esperada. Quando uma degradação real precisar de coordenação central,
publique um alerta de domínio explícito, com `observer_kind`, `incident_key`,
razão e severidade, diretamente na entrada de dispatch do observador.

Alertas de dependência devem:

- confirmar que o pré-requisito está disponível antes de declarar indisponível
  a responsabilidade dependente;
- ser deduplicados uma vez por incidente, com reset explícito na recuperação ou
  na transição que encerra a responsabilidade;
- persistir o lifecycle de produção através de restart e manter teste apenas em
  memória separada;
- possuir replay para online, offline, unknown, duplicata, recuperação, restart
  e dry-run da entrega.

No tab `recuperacao_rtx`, computador `offline` é estado esperado e silencioso;
computador `online` com endpoint RTX indisponível gera um alerta acionável por
incidente; `unknown` permanece diagnóstico sem alerta. O recovery continua
manual e explícito porque pode interferir na VPN e no ambiente remoto.
