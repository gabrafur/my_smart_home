# Automações e interface

## Chegada e iluminação de segurança

Zonas, rastreadores congelados, cooldowns e deduplicação formam um único
contrato de segurança. Antes de mudar esse comportamento, consulte
`docs/ILUMINACAO_SEGURANCA_NODERED.md` e
`docs/SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.md`.

- Saúde da fonte e frescor da posição são sinais diferentes. O binding propaga
  `source_reported_at` através dos aliases e mantém `location_observed_at`
  ligado à evidência de localização, incluindo o timestamp autêntico do iCloud;
  republicação e startup não podem fabricar observação GPS nem heartbeat novo
  do Mobile App. Consulte `public_bindings/location.py` para a validação.
- O refresh dos telefones distingue renovação preventiva por morador de sondas
  ligadas à saída/retorno, mas compartilha dedupe e limites entre os gatilhos.
  Não restaure polling geral ilimitado de 30/60 segundos com base em memória
  antiga. As fontes atuais são
  `nodered/tools/functions/people-refresh-decide.js` e
  `nodered/tools/functions/people-wake-ring-refresh-build.js`.
- Um push aceito não comprova atualização. Se o Mobile App não responder mas o
  iCloud continuar reportando, o painel deve mostrar separadamente a fonte sem
  heartbeat e a posição apenas inalterada; automações de chegada continuam
  exigindo `location_observed_at` fresco.
- Os raios de decisão ficam somente no grupo visual de política do tab
  `localizacao_pessoas`: `home` 100 m e `near_home` 350 m. As zonas HA
  `location_update_ring` (1.500 m), `location_update_notification_ring` (700 m),
  `location_update_inner_ring` (300 m) e `location_update_gate_ring` (160 m,
  centrada no portão, dentro do limite de 180 m do refletor) são
  geofences de transporte para leituras do iOS; não autorizam efeitos. O antigo controle inativo de
  refresh rápido em 2.000 m foi removido. Consulte os caminhos canônicos de
  recovery e sondas antes de mudar a frequência dos pedidos explícitos.
- Quando nenhuma fonte tem posição observada nos últimos 15 min, o tracker
  canônico publica `unavailable` e mantém o último estado bruto apenas como
  diagnóstico, sem republicar coordenadas vencidas como localização atual.
- Uma transição confirmada de qualquer residente de `home` para `near_home` ou
  `not_home` exige `force_refresh` imediato do `vehicle_primary` (wake seguido
  da obtenção de estado novo), com deduplicação e serialização de chamadas.
- Efeitos físicos de chegada exigem um ciclo externo semântico comprovado por
  `not_home` ou outra zona externa. Distância acima do limite casa/fora nunca
  arma a chegada sozinha, nem a própria borda inicial de saída; é necessária
  uma observação externa posterior ou a borda direcional externa `-> near_home`.
  `home -> near_home` é saída e não produz efeitos imediatos. Para residentes,
  ela abre um ciclo local de 90 min restrito à iluminação; depois de um `off`,
  somente um novo `on` com localização atual em `near_home` ou `home` caracteriza
  a volta. Para `vehicle_primary`, o rebote continua sem efeitos.
- O refletor do portão usa somente a aproximação de um morador com localização
  atual de `not_home`/zona externa para `near_home` (ou recovery de ciclo externo
  já armado), inclusive salto direto confirmado para `home`, durante a noite.
  Exige motor `on` atual; `off` vencido e bypass de posse automática não
  autorizam acendimento, inclusive em salto direto para `home`.
  A posição do `vehicle_primary` nunca autoriza o acendimento. Se a integração
  do motor estiver comprovadamente indisponível, o bypass de posse manual pode
  substituir apenas esse gate; ele nunca supera um `off` confiável.
- Se o motor ligar depois da entrada, ou se o bypass se tornar válido durante
  falha comprovada da integração, a autorização reavalia imediatamente o
  morador que ainda esteja armado e atual em `near_home`.
  O evento carrega a própria evidência canônica de `near_home`, evitando corrida
  com a atualização paralela do contexto. Cada `home` de morador agenda sua
  própria leitura extraordinária do veículo 90 s mais tarde, mesmo sem
  lifecycle ativo do refletor; nem `near_home` nem a posição `home` do próprio
  carro iniciam esse prazo.
- O botão técnico que resolve `vehicle_primary.force_refresh` não deve publicar
  estado visível; somente o `input_button` manual entra no coordenador. Isso
  evita que um alvo interno pareça uma segunda rotina de atualização.

## Histórico de notificações

- Os três hubs `hub_notificacoes_moveis`, `hub_notificacoes_alexa` e
  `hub_notificacoes_persistentes_ha` registram cada chamada aceita em JSONL
  privado, em `nodered/notification-history/<canal>/<AAAA-MM-DDTHH>.jsonl`,
  usando UTC. Registram origem lógica, canal, destinatário/target, título,
  conteúdo, operação, perfil e correlação para backtests e incidentes.
- O histórico fica fora do Git e do Recorder. A retenção é de **7 × 24 horas**;
  o próprio canvas dispara purge no startup e a cada 5 minutos, filtrando o
  arquivo da hora de fronteira pelo timestamp. Após parada, retoma no startup.
- `accepted` comprova somente retorno bem-sucedido do serviço; não comprova
  entrega, fala ou leitura. Cada celular tem registro individual, mesmo em
  falha parcial. Background commands e `dismiss` têm operação/perfil próprios.
- Dry-run não grava dados de produção. A escrita não bloqueia o aceite ao
  chamador: falhas seguem o observador e há uma pequena janela de perda em
  encerramento abrupto. Não há reconstrução retroativa de envios antigos.
- Fonte atual: `docs/NODERED_NOTIFICATION_HUBS.md`; retenção e serialização
  verificadas por `nodered/tools/test-notification-history.mjs`. Nunca copie
  conteúdo residencial dos registros para memória pública ou commits.

## Alertas dos fluxos operacionais

- Atualizações diárias, revisão documental semanal e guardião de memória
  notificam no HA persistente e em `resident_primary` somente falhas e ações
  necessárias. Conclusões e intervenções normais permanecem silenciosas.
- Avisos de pendência manual e pressão sem ação segura têm dedupe persistente;
  recuperação remove o aviso no HA sem novo push. `unknown` não encerra um
  incidente confirmado do worker semanal. Testes usam contexto separado e o
  terminal dry-run global.
- Contrato e cenários: `docs/NODERED_NOTIFICATION_HUBS.md` e
  `nodered/tools/test-operational-alerts.mjs`.

## Portão da garagem

O relé Zigbee TS0001 deve receber pulso em software (`ON` seguido de `OFF`).
Não usar `on_time` ou `onWithTimedOff`. Consulte
`docs/PORTAO_GARAGEM_RELE_LOCAL.md` e
`docs/PORTAO_GARAGEM_BOTAO_PULSO.md`.

## Fronteira nativa do Home Assistant

- A lógica residencial comum pertence ao Node-RED, mas automações ligadas ao
  lifecycle/API interna do Home Assistant ou que fornecem um watchdog
  independente podem permanecer nativas.
- O inventário permitido é fechado; verifique `homeassistant/automations.yaml`
  e os blocos `automation:` de `homeassistant/packages/` antes de adicionar ou
  migrar uma entrada.
- O watchdog do relé do portão só pode emitir `OFF`. Mantê-lo fora do runtime
  que produz pulsos é uma defesa em profundidade, não duplicação de lógica.
- Todas as abas funcionais do Node-RED convergem erros e indisponibilidade no
  tab `observabilidade_global`, com dedupe, push para `resident_primary` e
  notificação persistente na aba **Notificações** do Home Assistant. O
  observador agrega quedas de HA/MQTT e suprime por 90 segundos a cascata de
  erros de seus nós após a reconexão, sem silenciar falhas de funções alheias;
  queda compartilhada do HA exige pelo menos dois nós corroborando o estado.
  Falhas nos classificadores centrais do próprio monitor usam um caminho
  interno deduplicado e não recursivo até os mesmos dois canais.
  O Home Assistant observa o tópico MQTT “nodered/status” diretamente para
  detectar a queda do próprio runtime após 90 segundos; esse watchdog permanece
  nativo porque não pode depender do componente que monitora.
- Mudanças Node-RED exigem cobertura pelo gerador/validador global e replay
  dry-run. O smoke test real marcado `TESTE` no canal central é usado somente
  quando solicitado ou quando a própria rota de entrega é alterada. O aceite
  do HA aparece como `NODERED_GLOBAL_NOTIFICATION_ACCEPTED`; apresentação no
  celular continua sendo uma confirmação manual de última milha.
- O tab `monitoramento_vpn` recebe do host somente o estado sanitizado de
  `vpn_primary`. Ele suprime falhas enquanto `monitoramento_internet` não está
  online, confirma queda e recuperação antes de notificar e nunca persiste
  endereços, nomes ou topologia da VPN. O mesmo relatório traz só escopo,
  plataforma e vencimento de cada chave; o tab `atualizacoes_diarias` avisa a
  14, 7, 3, 1 e 0 dias do vencimento. A fonte operacional é
  `docs/VPN_HEALTH_NOTIFICATIONS.md`.

## Alarme e painéis

- A integração Moni Mobile cobre armar, desarmar e ler o estado agregado das
  partições. Ela não expõe entidades individuais de zona. Consulte
  `docs/INTEGRACAO_MONI_MOBILE_INTELBRAS.md`.
- Os painéis Lovelace YAML são declarados em `lovelace.dashboards` dentro de
  `homeassistant/configuration.yaml`; as chaves públicas de dashboard usam
  hífen. Para assistentes e chat, consulte `docs/CHAT_CLAUDE_CODE_HA.md`.

## Chat de agentes no Home Assistant

- Os agentes `Claude Code Chat` e `Codex` têm controle total do host e usam uma
  allowlist explícita de usuários humanos ativos. Cargo administrativo não
  concede acesso implicitamente; identificadores permanecem somente no config
  entry privado da integração.
- Config entries antigos com um único usuário são migrados preservando esse
  acesso. Alterações posteriores na allowlist recarregam apenas a integração.
- Autorização é verificada antes de histórico, limpeza ou envio, e a conversa
  persistente continua separada por agente e usuário autenticado. O bearer
  token local do `ai-bridge` forma uma segunda fronteira independente.
- Card dedicado e entidades do Assist injetam o mesmo contexto confiável: nome
  do usuário autenticado, escopo limitado ao Raspberry Pi e seus recursos
  acessíveis (incluindo Home Assistant, Node-RED, Docker e arquivos), e
  capacidade de alterá-los somente quando o pedido autorizar.
- Fontes atuais: `homeassistant/custom_components/claude_code_chat/` e
  `docs/CHAT_CLAUDE_CODE_HA.md`.

## Padrões Lovelace reutilizáveis

Em views nativas `sections`, um card dentro de um `grid` de duas colunas ocupa
uma célula desse grid. Textos explicativos que precisam preencher a coluna
inteira devem ser cards irmãos do grid na seção, não o último filho ímpar. Isso
preserva a responsividade sem CSS customizado e deve ter teste de regressão do
nível de indentação/layout.

Tabelas Markdown geradas por Jinja precisam manter cabeçalho, separador e linhas
sem linhas vazias entre eles: use controle de whitespace nos blocos do loop,
pois uma quebra vazia encerra a tabela e transforma as linhas seguintes em
texto. Em colunas estreitas, combine campos relacionados na mesma célula com
`<br>` antes de adicionar rolagem horizontal. Valide o template renderizado com
dados sintéticos no ambiente do Home Assistant, além de testar o YAML fonte.

## Preservação dos canvases e regeneração

Canvases podem conter edição manual aprovada. Geradores devem reconciliar os
nós existentes e preservar sua geometria e os pares nomeados já aprovados;
reorganização puramente visual nunca altera IDs, wires nem comportamento.
Routing explícito por links é uma mudança de grafo distinta e exige regressão
de equivalência, incluindo destinos compartilhados. Consulte
`nodered/tools/test-canvas-wire-routing.mjs` e
`nodered/tools/test-flow-generator-stability.mjs`.

O motor ELK existe, mas aceita somente propostas com melhoria mensurável e sem
regressão; caso contrário preserva o baseline. Não aplique seu resultado bruto
sobre canvases manuais. Contrato: `docs/node-red/ELK_LAYOUT_ENGINE.md`.

Snapshots coordenados e eventos de chegada podem chegar em ordens diferentes.
Uma atualização parcial de residente não pode descartar o evento de outro;
confirme o contrato em `nodered/tools/test-arrival-context-flow.mjs` e
`docs/ILUMINACAO_SEGURANCA_NODERED.md` antes de alterar o merge.

<!-- memory-record {"id":"renovacao-gps-e-cadencia-do-veiculo","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-02","evidence":[{"file":"nodered/tools/functions/people-refresh-decide.js","sha256":"77920e3c77009495441a8cf3968a86dca05d5b82567e0066b174d11f668b0f35"},{"file":"nodered/tools/functions/location-policy-validate.js","sha256":"248b89edc59e7bd16c05095a60c7c3af42c88d2ce3e2b0dcedeb950837aa728b"},{"file":"nodered/tools/functions/vehicle-primary-refresh-policy.js","sha256":"3cd79eb01b2164ae26af0f1d3c4179ebed01fa8d360843a4fbacd02282bb6cfb"},{"file":"nodered/tools/functions/vehicle-refresh-facts.js","sha256":"f62a4df41741d431b4a8b4c81c37526240d0203412d9527389350ff696c6be36"},{"file":"nodered/tools/functions/vehicle-primary-provider-backoff-sync.js","sha256":"1893c67c2cd2e84366bae5f4189a85ec5ad6d76bb10b77008668259a064b9cdb"},{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"f8c0917ff5b1a6560556c136b3cd19050ffe5b6fbe3e544d0268c1a3f223c2b1"}]} -->
## Renovação preventiva e limites externos

A localização de cada morador solicita renovação aos 5 min em near_home e aos 10 min nas demais situações; a validade permanece em 15 min. Com ciclo externo armado e posição atual fora de home até people_approach_radius_m (1.500 m), solicita aos people_approach_refresh_seconds (60 s). Proximidade não burla dedupe, tentativas ou backoff. Tick, sondas do anel e vigília de chegada compartilham o coordenador, com até três tentativas a 60 s, diagnóstico silencioso sem push nem aviso persistente por falta de GPS novo, e depois backoff de 30/60/120/240 min. Apenas posição realmente nova e atual confirma sucesso e zera tentativas; aceite de serviço e republicação não bastam. O iOS/iCloud não garante resposta; três pedidos sem callback não comprovam falha de conexão/permissão e podem ocorrer antes de vencer o GPS. Não mascarar dados vencidos. Avisos legados dessa condição são removidos silenciosamente sem declarar recuperação; erros efetivos de serviço/conexão continuam no observador. Parâmetros visíveis ficam em localizacao_pessoas, grupos 0b/0c. Para o veículo, proximidade atual ou retorno armado limitado pela janela canônica mantém 1 min com motor OFF e 5 min com motor ON; ambos os moradores atuais em home encerram essa faixa. A posição do veículo pode acelerar polling, nunca autorizar o refletor. O prazo explícito do provedor prevalece inclusive sobre comandos extraordinários/manuais e mudanças de cadência; liberação antecipada remove somente esse prazo, sem declarar a telemetria recuperada. A leitura extraordinária 90 s após home continua independente do lifecycle do refletor. Antes de afirmar que uma correção está ativa, comparar a definição em memória pela API do Node-RED e observar um ciclo nativo: arquivo ou commit não comprova deploy.

<!-- /memory-record -->

<!-- memory-record {"id":"retomada-internet-vpn-e-estabilidade-zigbee","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/NODERED_STARTUP_RECOVERY.md","sha256":"6b52de3fa60c250d74dc9235fc9dbb8d2e73406e9d7144027d1aa14a03d7c45b"},{"file":"nodered/tools/install-startup-readiness.mjs","sha256":"3880b2e8a232e7d1e4e39a63f697c0898d443f8ed33319c685fecfb66d2b137e"},{"file":"nodered/tools/functions/zigbee-route-state-mutate.js","sha256":"89ebb44b42a4859643f69f0defbf5c24ffcb874e685eee0375805a03d5044d69"},{"file":"nodered/tools/functions/zigbee-route-error-normalize.js","sha256":"6c7725df3313bf2652da5d816c1e71bce10413c5a7035e9c234d4f16961cee79"},{"file":"nodered/tools/test-zigbee-startup-recovery.mjs","sha256":"110faaba37dbff5c51b301c2a27a5c37c0a2daa9a30c326a2ca611e92707776a"},{"file":"nodered/tools/install-zigbee-path-flow.mjs","sha256":"fdbd3a142c034787e4ac15fa71c61506d2aa300968d15801efc215c2c3a69673"},{"file":"nodered/tools/test-zigbee-last-path.mjs","sha256":"bda8f70011707a4a20a61bcd130a596c8e9fe30ee90bc8d8e782dad15ceeddc9"},{"file":"nodered/tools/install-zigbee-monitor-flow.mjs","sha256":"9d90a895b0e5a16ebe7f35ec6f2ceaf7d924f12731f808645a0e51f31d94308d"}]} -->
## Retomada dependente de internet e VPN e estabilidade Zigbee

O tab retomada_servicos consome as classificações canônicas de internet e VPN e libera tarefas externas após 180 s de startup e 120 s contínuos com ambas online. Usa uptime monotônico, rejeita retained como prova, coalesce intenções por chamador e revalida decisões depois da liberação. Monitores de conexão e proteções locais iniciam independentemente. No monitoramento_zigbee, configure ok apenas inicia verificação: recuperação exige dados novos após 300 s sem falha; erros tardios e duplicatas preservam o incidente e o limite de três tentativas. Consulte docs/NODERED_STARTUP_RECOVERY.md para escopo, limites e testes. A entrada bridge/logging reconhece NWK_NO_ROUTE e MAC_NO_ACK com dispositivo identificável e preserva a causa durante startup/retry. O replay manual atravessa o normalizador real e inclui o tópico networkmap nas respostas sintéticas. A recuperação por software não garante corrigir alcance ou interferência persistentes. O ciclo da rede deve alimentar status, alertas e as três publicações MQTT; mensagens de uma única saída Function exigem lista aninhada. O replay completo rejeita saídas desconectadas ou publicação parcial.

Uma operação nativa sem resposta conserva sua transação e bloqueia nova tentativa; timeout de observação não cancela execução. Resposta tardia correlacionada reconcilia o pedido sem encadear configure tardio. Recuperação passiva por duas publicações frescas na janela estável é independente: pode fechar o incidente de rádio mantendo uma operação desconhecida reservada.

Eventos de `node.status()` não preservam o marcador da mensagem original. Nos caminhos sintéticos Zigbee, silencie os produtores de status alcançáveis e marque respostas antes da normalização, preservando os status de produção. A regressão percorre os pontos de entrada manuais e verifica a ausência de efeitos externos; isso não comprova recuperação física.

O monitor guarda caminhos de tabelas ativas de ida ou retorno e vínculos pai explícitos, correlacionados, preserva o histórico diante de mapas incompletos e revalida coordenador, catálogo e idade no canvas. A fila configura intermediários e destino com transações próprias, sem impor rota ou abrir pareamento; offline confirmado usa os mesmos limites. Caminho vencido ou incompatível mantém tentativa direta. O gerador possui somente o tab do monitor e preserva o canvas independente de recuperação do coordenador. O mesmo mapa horário alimenta a cobertura: melhor LQI de cada dispositivo (enlace mais forte em qualquer direção) vira sensor.zigbee_coverage_<nome> e o pior deles vira sensor.zigbee_coverage, publicados retidos por discovery MQTT; mapa sem enlace utilizável não sobrescreve o valor anterior e TESTE termina no dry-run.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-lazy-manager-no-executor","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"homeassistant/custom_components/public_bindings/icloud.py","sha256":"cae02586cb520ef67845a09f175a6044c381ed02e7e4ab487a1bafcfc7fc4721"},{"file":"homeassistant/custom_components/public_bindings/__init__.py","sha256":"ed9e07df80584279bce152d60cdc05c5f3361212650353eb4022936a1ce5b4ea"},{"file":"homeassistant/tests/test_public_bindings_icloud.py","sha256":"8f38c6928351bb49d03787ecd651c2bf5aa15a3276c7d2853eff6c87ecd16a16"},{"file":"nodered/tools/functions/people-refresh-decide.js","sha256":"77920e3c77009495441a8cf3968a86dca05d5b82567e0066b174d11f668b0f35"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"0bb4086a3e9f988e57bd6d21a59b84615824040b7a85fb81b6973e949b7d63ab"},{"file":"docs/PUBLIC_PRIVATE_BOUNDARY.md","sha256":"68c60430af59ec88cbb7a2430d7b4d193aee6e423b210992e27ae3810fe622ca"}]} -->
## Refresh iCloud fora do event loop

O acesso à propriedade api.devices pode executar HTTP antes de retornar o gerenciador. O public_bindings deve resolver essa propriedade e executar refresh(True) juntos no executor do Home Assistant; mover somente o método refresh não elimina o bloqueio. O adaptador mantém falhas explícitas e não altera as políticas de seleção ou frequência do Node-RED. A regressão executa o adaptador real com uma propriedade lazy que rejeita acesso no event loop. Interrupção HTTP comprovada por RemoteDisconnected na cadeia de exceções recebe o código ICLOUD_TRANSPORT_INTERRUPTED, preservando a causa. Sessão válida sem o webservice Find My (PyiCloudServiceNotActivatedException, reconhecida pelo tipo na cadeia) recebe ICLOUD_SERVICE_NOT_ACTIVATED, sem traceback de exceção inesperada. O adaptador não repete chamadas de transporte: o coordenador Node-RED publica refresh_transport_retry_pending segundo seu limite visual. Apenas os nós iCloud conhecidos podem adiar o alerta central com esse código e contrato; esgotamento, ausência do contrato, autenticação e falhas desconhecidas continuam alertáveis. O diagnóstico permanece registrado e aceite do serviço não renova GPS.

A intenção recover_session do canvas autoriza uma recuperação separada após rejeição tipada ou ausência do cliente: renovar a sessão salva, recarregar uma vez a entrada e confirmar acesso ao serviço. Chamadas da mesma entrada rodam uma de cada vez sob o lock e a seguinte usa a entrada já recarregada; uma chamada que chega durante o reload espera em vez de responder provider unavailable. OTP bloqueia a automação. O token nunca sai do Home Assistant e não há fallback de login fora do orçamento persistido.

<!-- /memory-record -->

<!-- memory-record {"id":"historico-detalhado-falhas-node-red","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-12","evidence":[{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"af6a814c56490204ec0a9123fca748f2b4c31dcd26dfa6359ae3974d7a1465b7"},{"file":"nodered/tools/functions/global-flow-observer-diagnostic-build.js","sha256":"7f98b5c56e2fc0c6806d7b169d11b78e656057f23c7ccabbb13ea07a2449e579"},{"file":"nodered/tools/test-failure-diagnostics.mjs","sha256":"809739055a8173c363c09eb6814c7e816b5498e397f439cee7500a5ee78a835d"}]} -->
## Histórico detalhado de falhas Node-RED

O observador global grava diagnóstico privado por ocorrência antes dos gates de notificação, inclusive erros repetidos ou suprimidos. Alertas de domínio e status confirmados entram pelo dispatch. Mensagem, stack, causas encadeadas e campos operacionais explícitos ficam em JSONL fora do Git, com remoção de padrões de credenciais, truncamento declarado e retenção pela política error_retention_days. O resumo de push e o estado de dedupe não substituem esse histórico. Testes usam terminal em memória; falha do escritor segue somente ao log do runtime para evitar recursão. Detalhes nunca recebidos ou já descartados por versões antigas não são reconstruídos.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-status-nativo-home-assistant","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-12","evidence":[{"file":"nodered/tools/functions/global-flow-observer-status-recovery.js","sha256":"6e792b8f5a9399ddfc126939cb1471bb478d01ff835efc6ab31c74c7bd368663"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"0bb4086a3e9f988e57bd6d21a59b84615824040b7a85fb81b6973e949b7d63ab"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"af6a814c56490204ec0a9123fca748f2b4c31dcd26dfa6359ae3974d7a1465b7"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/functions/global-flow-observer-policy-store.js","sha256":"b8ab97d882e1bba6dece5e7ae4b2a0e7fc24fb54ec8fc74b4933645c9e0fe1b6"},{"file":"nodered/tools/functions/global-flow-observer-status-failure.js","sha256":"57396ee52d1adfa24b7dcb27cc74a1199a5b17096860781ec44fa8d167e82320"},{"file":"nodered/tools/functions/vehicle-primary-refresh-error.js","sha256":"cdebc8860c10d477e1790acb8adabe00ba19840ce3d845ddccb9f85d3fae23cf"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"}]} -->
## Recuperação da conexão por status nativo

A fonte de inventário HA do próprio observador encaminha erros e status ao classificador central; NoConnectionError nessa fonte não deve gerar alerta de falha interna. A recuperação encerra o incidente compartilhado e erros de API sem evidência de desconexão continuam alertáveis. O replay cobre queda breve, prolongada e entrega dry-run.

A integração Home Assistant emite as chaves não traduzidas home-assistant.status.connected e home-assistant.status.running. O observador deve reconhecê-las como recuperação explícita e encerrar todas as fontes da conexão compartilhada; ignorá-las mantém incidentes vencidos e lembretes mesmo com a conexão restabelecida. Valores de entidade, sucesso de serviço e connecting não comprovam recuperação. O replay cobre desconexão curta, recuperação e ausência de lembrete após seis horas. Estados de entidade offline/unavailable, inclusive com horário e múltiplas fontes, não comprovam queda compartilhada. A classificação exige o contrato explícito de conexão; carregar a política remove somente evidências legadas desses estados, preservando incidentes reais e MQTT. NoConnectionError, Connection lost e o envelope websocket de resultado com código 3 e Connection lost, emitidos por nó HA, entram na mesma confirmação mesmo antes do status. Timeouts de chamadores gerados dos hubs com contrato de notificação compartilham a carência da conexão; links comuns continuam alertáveis. O tratador do veículo não transforma desconexão do HA em falha do provedor, bypass automático ou segunda emissão de node.error; libera somente a chamada em voo e preserva deadlines e evidência, com estado de teste separado.

<!-- /memory-record -->

<!-- memory-record {"id":"diagnostico-do-guardiao-de-memoria","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/HOST_MEMORY_GUARDIAN.md","sha256":"9063f9e5c38b8fa993bcc39f9a1149bdda03a889e8478f93d386e511ef8a5da4"},{"file":"nodered/tools/functions/host-memory-guardian-request-response-normalize.js","sha256":"200f887f0de213ddda0d845ee245561c117506943c7159e5d06bea8f9d8409de"},{"file":"nodered/tools/functions/host-memory-guardian-result-freshness.js","sha256":"a6295eb3229ffb6d0b5a9509a746966df401c67bb28beb2d4ba2797fde3a2d8a"},{"file":"nodered/tools/install-operational-alerts.mjs","sha256":"1ecca8ec60fac58d2f3e29302c63a66976f2abac587481033b0b35ffd3e58b93"},{"file":"nodered/tools/functions/operational-alert-lifecycle.js","sha256":"d5e613b7db68a5717b8593870e210493a1ce44043c349324f296d04bb6540eb2"},{"file":"nodered/tools/test-host-memory-guardian-flow.mjs","sha256":"24e69b5a74d38173e7bfe41e302098539fa56b6bde5708f1be31af2caec5c88e"},{"file":"nodered/tools/test-operational-alerts.mjs","sha256":"25dddc5d2ed794f83337bca73bc2cef25185a22d6ecac970853fe1e6b613248d"},{"file":"scripts/request-host-memory-guardian.sh","sha256":"27c5776eaab63db081ad941c991ea3616e8fee8e373f64a45351ca941727e8ec"},{"file":"scripts/host-memory-guardian-request.test.mjs","sha256":"1f3daea8cab30a1f4bf9d595e43d77cbd19c26a5e31a33852fda1e594faed647"},{"file":"nodered/tools/install-host-memory-guardian-flow.mjs","sha256":"1952c552ba2dd237b6bba0c97bfff9f76e8a26744a0917b34d838f7c97f795cb"},{"file":"nodered/tools/functions/sd-card-alert-evaluate.js","sha256":"1cf84e2b75feb0b9dc9665caf5cb684ae2954902940dab8202d1409be1694e1a"},{"file":"nodered/tools/test-sd-card-alert-flow.mjs","sha256":"d11e14a5bd56ea33a5434da5151b689fc1e4a447f0a0c3036dd0e13e2751bc50"},{"file":"nodered/tools/functions/operational-alert-adapt.js","sha256":"e0c7c9f3a4d074bcbb0c31a136e973edff9419fb16c8b512a16fee3e4ccea086"}]} -->
## Correlação e lifecycle do guardião de memória

O guardião só avalia em produção resultados cujo request_id pertença aos pedidos aceitos ou coalescidos desde a partida atual do Node-RED. Mantém em memória as oito correlações mais recentes para não perder o resultado final do ciclo anterior; um resultado anterior ao startup ou sem correlação fica em espera e não abre falso stale_result. Falha do worker, limpeza parcial e resultado vencido há mais de 600 s usam incidente explícito com dedupe e recuperação, preservando o ID persistente legado; resultado healthy, reclaimed ou terminated encerra a falha. A primeira recuperação após a migração também remove uma vez um alerta legado que estivesse aberto, sem repetir dismiss nos ciclos seguintes. O diagnóstico local usa warning e não representa condição de domínio como node_error. Para investigar, confira status, reason, request_id e checked_at no resultado sanitizado; nunca copie registros operacionais para a memória pública.

A resposta da ponte preserva razão sanitizada, código de saída e sinal de interrupção. Um ACK textual com rc não zero não admite correlação; saída vazia difere de interrupção e resposta inválida. Não inferir timeout histórico quando o adaptador antigo descartou rc.


O pedido substitui a shell intermediária com exec para que o sinal alcance o helper que possui o lock. HUP, INT e TERM encerram com código não zero e liberam o lock na saída, sem continuar até um aceite. O teste de interrupção exercita essa fronteira; a duração sanitizada ajuda o diagnóstico, mas não comprova por si só a origem de um sinal histórico.

O processador mantém um histórico limitado dos resultados terminais do worker; ele não registra as fases da solicitação do container, então resultado saudável posterior ou remoção de marcador órfão não explicam um SIGTERM anterior.

O SIGTERM de execution_interrupted vem do limite de 15 s do nó exec. As ocorrências observadas coincidiram com travamentos do host inteiro (timer do procmon atrasado, journal sem registros) em cartão SD sem swap; compare o horário com o atraso do timer antes de atribuir a causa ao guardião. O canvas trata até dois desses SIGTERM por hora (≥14 s decorridos) como aviso passageiro sem alerta; o terceiro na hora volta a alertar.

Avisos separados (05/12/2026): um resultado atrasado entre 180 e 600 s fica silencioso; depois disso o aviso se chama "Guardião de memória do host sem resultado" e diz que não indica falta de memória. Falha do worker usa "Falha no guardião de memória do host", e "Memória do servidor exige atenção" fica só para pressão real. Uma trava do disco do sistema pode aparecer primeiro como falta de resultado. A aba alerta_cartao_sd abre o incidente se a leitura que sucede um intervalo de mais de 180 s observado pelo mesmo runtime vier lenta; a reinicialização do Node-RED não conta como trava. O alerta usa o disco informado pelo guardião, com compatibilidade para leituras antigas do SD, e preserva o ID persistente raspberry_pi_cartao_sd_lento para deduplicação e recuperação. Uma leitura sem disco identificado e sem métricas avaliáveis mostra a causa no status do fluxo. Desde 10/12/2026 o guardião liga a base de contadores ao boot e à mídia e diz o motivo em storage_baseline (continuous, first_sample, media_changed, boot_changed, gap, counter_reset); a aba só conta travamento com o mesmo disco e base contínua, então o silêncio antes de uma troca de disco nunca vira travamento do disco novo.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-direta-da-iluminacao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/install-location-lifecycle-flow.mjs","sha256":"ce04411e8f24878e5e7cbb110dc193b7bb57d386fef80c6424de5f56b1ea864f"},{"file":"nodered/tools/functions/people-lifecycle-recovery-build.js","sha256":"a417932e8402862031b3e763d68d99189e6e7886fd66e5935b12f7c721077a87"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/functions/security-light-arrival-facts.js","sha256":"3732a42c6a768b07bb15004789a4859e0a4eabfd0a7c78715578b22fad11cdca"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Recovery direto e ordem dos eventos da iluminação

O produtor deve emitir recovery de iluminação para unknown/unavailable -> home somente com ciclo externo previamente armado, posição atual e sem catch-up tardio; consumir o armado em home e preservar a rota exclusiva de iluminação. O evento leva snapshot canônico com gate_distance_m, revalidado tanto no gate de chegada quanto na fronteira final. Evento parcial legado só completa a distância com cache da mesma observação; dado novo sem distância não herda medida antiga: links independentes podem entregar o evento antes do cache. Cache mais recente e GPS vencido continuam bloqueando. O gate JSONata usa $lookup para selecionar o residente; testar a expressão publicada e o caminho até o terminal dry-run, não apenas eventos montados diretamente no consumidor. A falha persistida de comunicação do motor vale também no gate final, inclusive com bypass de posse manual. Essas regressões comprovam falhas do código, não a causa de um incidente residencial específico.

<!-- /memory-record -->

<!-- memory-record {"id":"ciclo-local-perdido-antes-do-contexto-no-startup","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"nodered/tools/functions/security-light-local-excursion.js","sha256":"485ed84ed5c6e541484b82aa4b73e344d10454f1721aef69dc1fe9d6354549e8"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/functions/people-lifecycle-facts.js","sha256":"6efd07ca976c0ce3bc1e043bf142b0e487eecc25e5e35bcd7ce82164821ae9f2"},{"file":"nodered/tools/functions/people-lifecycle-state-load.js","sha256":"56fbad9850c223014f2ba2a90e8446403449bad48f7c94a56a88d9401e4c2665"},{"file":"nodered/tools/functions/security-light-pending-validate.js","sha256":"478c2377775ba8af0dfcc0aad21ceb33833fe9b70dc4f8f57426473502611026"},{"file":"nodered/tools/functions/security-light-replay-build.js","sha256":"6a8cc5b23318e6467d5c0d1a58ccdb053b0900064564222a8b05a5be47f422c5"},{"file":"nodered/tools/test-security-light-return-recovery.mjs","sha256":"e51c4432d9b74216a621cb05f1d159e96f9308cd6a245607f5017c6369314afd"},{"file":"nodered/tools/functions/security-light-local-gps-evidence.js","sha256":"ee2c623ae48d7045ca2aab81a4533967e40baa1f6b77311fbbcbd5460e7d4915"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Recovery do ciclo local e chegada longa pareada

Startup parcial não encerra passeios locais persistidos: a prova ON/OFF é validada e retida até reencontrar o ciclo canônico com posição atual, respeitando a janela de local_excursion_minutes. OFF durante falha de comunicação não comprova parada. Preparar um candidato não o consome; somente a fronteira final autorizada marca consumed_at. Zona externa ou permanência em home além de primary_home_grace_minutes encerra o passeio e invalida replays. Para saídas externas longas, snapshot home pode transferir o armado para home_arrival_candidates sem emitir chegada; somente evento direcional da mesma observação a recupera dentro de arrival_recovery_minutes, inclusive após restart. Replay pendente reutiliza os gates de motor e não impede retorno local atual de outro residente quando sua própria posição está indisponível. A regressão sintética cobre permutações de startup, cancelamento, isolamento e retornos após horas até o terminal dry-run; não comprova a ordem dos eventos de um incidente residencial específico.

Uma ida/volta GPS significativa também pode provar retorno local sem amostrar a parada: três observações distintas, pico >= movement_threshold_m, progresso radial de ida e volta >= local_return_progress_m e soma das precisões, duração >= external_cycle_confirm_seconds, ON anterior ao pico e ON atual fresco. A prova é por residente/ciclo, persistida e consumida apenas no gate final. Não promove external_cycle_confirmed nem autoriza alarme. O replay manual GPS preserva produção e termina em dry-run; ver docs/ILUMINACAO_SEGURANCA_NODERED.md.

<!-- /memory-record -->

<!-- memory-record {"id":"relatos-periodicos-frescor-iluminacao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"f8c0917ff5b1a6560556c136b3cd19050ffe5b6fbe3e544d0268c1a3f223c2b1"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"}]} -->
## Frescor físico com estado inalterado

O frescor físico da iluminação de segurança deve aceitar relatos MQTT vivos de estado inalterado pelo binding exterior_light.topics.security_state. Eventos de mudança do Home Assistant sozinhos não representam relatos periódicos. Rejeitar retained e mensagens sem estado válido; manter a reconciliação monotônica e a expiração canônica quando cessarem os relatos. O adaptador não cria chegada nem aciona dispositivos.

<!-- /memory-record -->

<!-- memory-record {"id":"adiamento-silencioso-da-promocao-kia","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md","sha256":"508df226cd012daeab60f59ff4cc50b1cd02e4325031ac2d241943950a4ba30d"},{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"4972e05255f7b4842b4deb0146f729e94da6e60b10c797121a1442422a81d12f"},{"file":"nodered/tools/test-daily-host-update-flow.mjs","sha256":"6df1beb2715c8116940cd799f426019c0f30fba88d584c95996ac29b89a10906"},{"file":"scripts/kia-uvo-safe-update.mjs","sha256":"9ac8be65fb78fba43f3775339d9fa1146198a31f21f4c9a465ae232b544ea4b8"},{"file":"scripts/kia-uvo-regression-gate.test.mjs","sha256":"3a12736575b99d8b46cdb65ce112b47233bfb03242fa13c22e9a61227dc5b924"},{"file":"scripts/promote-kia-uvo-candidate.mjs","sha256":"7b6b6b0d27b22ece31cedd25b2d270c55c120174daf88de7f03658ea1843819c"},{"file":"scripts/promote-kia-uvo-candidate.test.mjs","sha256":"33b91918ce17a82e79b2e40203c5256876b10fcf7a385d07822236ac2206a104"},{"file":"nodered/tools/functions/daily-kia-audit-result.js","sha256":"5d84cdcc810cd2caec98a83347d16e2ac820fc3a7bf908bc02bbae9df5d0b17a"},{"file":"scripts/kia-uvo-audit-failure.mjs","sha256":"c928b3add7fba39068589d07e55722b2a89af1b57045987c05e5df3474f455b6"},{"file":"scripts/kia-uvo-audit-lifecycle.test.mjs","sha256":"cb7601cabc8e171b7e2250098128732f1b0f7760dfcb0fe1a06de4a484af76fd"},{"file":"scripts/kia-uvo-audit-result.test.mjs","sha256":"536e962ddcefb6f089ff0b6b15d96de3361c2193e250b474b6dd0d1e22705f9a"},{"file":"scripts/promote-kia-uvo-uncertain-guard.test.mjs","sha256":"fd275bf631e82e5e182cd171cc00e972b0bf3f97c5e56bf84a13021edcebf485"},{"file":"scripts/promote-kia-uvo-stage-evidence.test.mjs","sha256":"72a9dd1b16ffdd4cde1b23f2ebeac28f75392a4241c1f3cb0e98f750f2104855"},{"file":"scripts/integration-repository.mjs","sha256":"f21321d81a5d487aacf1f82ae54d467f06a19dbf80be26c0087671ab97370b31"},{"file":"scripts/integration_repository.py","sha256":"5d7317885f555341672ac62ab5c11c48d9870abaf67ccd2e042cfda507173f94"},{"file":"scripts/integration-repository.test.mjs","sha256":"a145d1145ecf3723fde6ac1660dc519acabd786153bd5c249cb682d7407fe9d3"},{"file":"scripts/integration_repository_test.py","sha256":"3759f6c9bfd57b1eecd673a54d439243273d18e3a687c32c35b248ccd8b20eab"}]} -->
## Adiamento da promoção e publicação automática

A promoção Kia adiada por pré-requisito é estado esperado: o consumidor no canvas de atualizações mantém status amarelo, sem node.error nem push. O horário do polling não identifica incidente. Falhas reais são deduplicadas por estado e versão candidata em contexto persistente; transições e novas candidatas permitem nova avaliação, com dry-run separado. A publicação automática exige checkout limpo e validação pública: evidências de memória sobre outro serviço não devem depender incidentalmente dos digests do Compose inteiro quando Dockerfile, testes e guia já sustentam a nota. O gerador preserva geometria e links aprovados e possui regressão de idempotência. A preparação da candidata executa as regressões locais de consumo e refresh em cópia isolada antes da instalação, sem efeitos externos; falhas abortam a preparação. Se o runtime já foi validado mas ainda não há commit de promoção, a retomada exige caminhos exatos e bytes iguais à candidata, incluindo staged; arquivos removidos no upstream devem estar ausentes e symlinks são rejeitados. Essa retomada preserva o gate de alterações protegidas e não reinstala a integração.

Falha da auditoria é resultado operacional do worker, separado de exceção do parser. O motivo vem de categoria fechada, sem texto ou stack privados; mantém IDs, ausência de repetição de falha consumida e silêncio de seis horas. Encerrar o aviso exige resultado posterior conclusivo com versão e checked_at válidos, posterior à falha e não futuro. Compatibilidade ou conflito da auditoria não comprova instalação nem saúde do veículo. Testes sintéticos alcançam o gate dry-run do observador.

Recibo applying, ilegível ou desconhecido impede nova aplicação. Uma candidata diferente não sobrescreve runtime_applied, applied_pending_git ou main_published; failed permite candidata diferente com etapa e efeito positivamente runtime_not_attempted ou atestado Root temporário da base atual, preservando o recibo histórico e verificando novamente arquivos, registro autoritativo e loader antes de aplicar. Essa classificação descreve a tentativa atual, não prova rollback nem saúde. Stage ausente permanece desconhecido. Falha na validação da retomada Git preserva git_publication_failed.

O adaptador de registros prefere o Marketplace nativo; só permite fallback ao HACS quando o arquivo nativo não existe. Schema inválido, identidade ambígua e instalação não confirmada bloqueiam a operação. O backup guarda somente o registro da integração selecionada. A recuperação exige Home Assistant parado e usa um ambiente descartável da mesma imagem, sem rede ou capabilities; restaura apenas esse registro e conserva as alterações posteriores de outras integrações. Versão própria inesperada, troca de schema e escrita concorrente impedem a restauração. Os testes isolados comprovam essas recusas, conservação e gravação atômica; não constituem prova de um rollback residencial.

<!-- /memory-record -->

<!-- memory-record {"id":"assimetria-off-vencido-no-lifecycle-da-iluminacao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"nodered/tools/functions/security-light-arrival-facts.js","sha256":"3732a42c6a768b07bb15004789a4859e0a4eabfd0a7c78715578b22fad11cdca"},{"file":"nodered/tools/functions/security-light-off-decision.js","sha256":"3f3af38d313eada74564f9ea3ccf54eb4cd181e6b50876e8ee75080edf9068f6"},{"file":"nodered/tools/functions/security-light-turn-off-if-active.js","sha256":"ae156c85acaf0c1506b69d95ae9c96bc5dc993add8de44fbf4b382202570da67"},{"file":"docs/ILUMINACAO_SEGURANCA_NODERED.md","sha256":"f8c0917ff5b1a6560556c136b3cd19050ffe5b6fbe3e544d0268c1a3f223c2b1"},{"file":"nodered/tools/functions/security-light-pending-validate.js","sha256":"478c2377775ba8af0dfcc0aad21ceb33833fe9b70dc4f8f57426473502611026"},{"file":"nodered/tools/functions/security-light-arrival-pending.js","sha256":"6de9f008782df947f1aa6226c772c68228f0e9d14baf9b484fbad869693a14cf"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"},{"file":"nodered/tools/functions/security-light-off-evidence.js","sha256":"bd7e1e37fd45f99195df98e1068368b0255b3cd8c11fa5ff43c0265465296ca2"},{"file":"nodered/tools/test-security-light-off-policy.mjs","sha256":"af57e4090ab10c95cead9b68bac94877280a5a52f2e22509d2cc1001458779ff"}]} -->
## Prova nova do motor e carência no desligamento

OFF antigo não autoriza acendimento nem encerra um ciclo posterior à sua observação. O desligamento exige timestamp do provedor (telemetry_updated_at; engine_updated_at somente na ausência dele), posterior a on_since, dentro da validade canônica e sem falha de comunicação. A primeira prova agenda off_grace_seconds (90 s); a fronteira final revalida ciclo, prazo, prova e estado físico. Duplicatas não prorrogam; ON ou perda da prova cancelam a pendência. Restart reconstrói o prazo; o backstop de 15 min continua independente. Logs distinguem bloqueio, agendamento, solicitação e aceite do serviço; aceite não comprova estado físico. A iluminação usa approach_radius_m (180 m) e gate_distance_m canônico, preservando near_home de 350 m para preparação e home de 100 m. Intenções fora do acesso persistem por morador; uma aproximação concorrente não substitui a outra. Um salto para home só promove a intenção existente após transição confirmada da mesma pessoa, observação atual e posterior à original, preservando o prazo original. Snapshot isolado, GPS vencido e intenção expirada não autorizam a promoção; o acendimento consome as pendências concorrentes. Coordenadas reais e incidentes ficam apenas no runtime privado.
 O gate OFF não depende de vehicle.ready: GPS vencido ou inferência de uso pendente não invalidam prova recente do motor. Validar engine_state_valid, comunicação e timestamp tanto no agendamento quanto na fronteira final; regressões cobrem ready=false sem liberar evidência inválida.

<!-- /memory-record -->

<!-- memory-record {"id":"geofence-interno-e-distancias-ausentes","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-08","evidence":[{"file":"homeassistant/packages/zonas_presenca.yaml","sha256":"3f89b86dc4f1f593aa71c6988e4974b760b39ac97533d01afb53709ec82c5ee3"},{"file":"nodered/tools/functions/people-location-classify-near-home.js","sha256":"468b0790ed4f33734fb953e6be51e52e239d84eb92aac061ee77bd16c1fa452f"},{"file":"nodered/tools/functions/people-lifecycle-normalize.js","sha256":"f296a43120edfb8d401880223711b71e47e364dc30039a53a6bf4b870fef6b4e"},{"file":"nodered/tools/functions/people-lifecycle-facts.js","sha256":"6efd07ca976c0ce3bc1e043bf142b0e487eecc25e5e35bcd7ce82164821ae9f2"},{"file":"nodered/tools/test-canonical-location-flow.mjs","sha256":"17f5fe6ed0fd4575630f10affeb9021b39ec56e832906c0350555c6e5fd63cd9"}]} -->
## Geofence interno e distância desconhecida

O anel técnico interno de 300 m complementa o externo de 1.500 m nos trajetos locais; o anel do portão (160 m, centrado no acesso) pede leitura dentro do limite de 180 m do refletor. O nome bruto da zona não autoriza chegada: a seleção de fonte e o ciclo canônico mantêm os gates de posição atual, direção e ciclo externo. Testes atravessam ambos os moradores até a notificação dry-run e rejeitam saída, GPS ausente, impreciso ou vencido. Distância canônica null convertida com Number() vira zero e pode fabricar current_home; o normalizador preserva valores ausentes, vazios e booleanos como desconhecidos. Coordenada fora de faixa (|lat|>90, |lon|>180) ou (0,0) sem fix também é desconhecida: não gera distância nem é publicada como GPS. Reclassificação de zona, relatório da fonte ou reload de política que reutilize o mesmo location_observed_at é somente contexto: não pode armar saída, chegada, external_since nem passeio local; movimento exige observação física estritamente mais nova. A proteção precisa também preservar como referência direcional o último estado associado a uma observação física nova: se uma reclassificação sem timestamp novo avançar apenas o cache de estado, a observação física seguinte já na mesma zona perde a borda external -> near_home e o retorno pode terminar como external_cycle_not_confirmed. A regressão deve cobrir ciclo externo confirmado, reclassificação sem avanço para near_home, nova observação em near_home e conclusão em home. Não afirmar que a entrega do geofence pelo iOS foi validada por replay sintético; após reload das zonas, a sincronização do app e a passagem física continuam necessárias.

<!-- /memory-record -->

<!-- memory-record {"id":"acendimento-com-confirmacao-atual-do-motor","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/functions/vehicle-lifecycle-normalize.js","sha256":"fc96faaeb52581a649adce15fe9b47faefff3e78bedefc80430b817cd0c6fc4f"},{"file":"nodered/tools/functions/security-light-vehicle-gate.js","sha256":"d0709073765df86103f2313d907cbef547afa4b9f36a97efbefd9088c7ded433"},{"file":"nodered/tools/functions/security-light-mark-active.js","sha256":"fbd39974c264e2afba35d0f7e60c4560cbe79590614571be409f3ec1a094a02b"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"},{"file":"nodered/tools/test-security-light-flow.mjs","sha256":"d05efe347985d5b5f23a5ce20fe26af69e89c3585e8f4272215cdbbb2a09133d"},{"file":"nodered/tools/functions/people-lifecycle-arrival-build.js","sha256":"c6c92b4b01ab100e94f0d9d35c9616c34df3252587438d4522cdd91f298852c3"},{"file":"nodered/tools/functions/people-lifecycle-recovery-build.js","sha256":"a417932e8402862031b3e763d68d99189e6e7886fd66e5935b12f7c721077a87"}]} -->
## Acendimento com prova atual do motor

O acendimento automático exige ON atual, uso confirmado e comunicação saudável. OFF vencido e bypass de posse automática não comprovam retorno de carro. O bypass manual continua restrito à falha de comunicação. A fronteira final revalida o contexto para bloquear OFF, perda de frescor ou falha surgida depois do primeiro gate. O frescor do motor usa o timestamp do provedor quando presente, permitindo confirmação recente de estado inalterado e rejeitando recibo recente com telemetria antiga ou futura. A antecipação depende de localização real; sem atualização intermediária, o aviso mantém a semântica de HOME confirmado, sem inventar aproximação.

<!-- /memory-record -->

<!-- memory-record {"id":"aviso-de-retorno-com-raio-independente","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/functions/people-notification-facts.js","sha256":"7e33c713753b3459c09ebda37ff4734bce2ed3fc96dfdc0ac9332cc13f389ab8"},{"file":"nodered/tools/functions/people-notification-build.js","sha256":"0a8207707a5482575f3fd0c3cb8c422cebe0619198c3158dc0974d79ec99139a"},{"file":"nodered/tools/functions/resident-notifications-state-read.js","sha256":"d10ca52c004333d141895b1ab5d5b0850f552edb2548079db0635b6da76ba526"},{"file":"nodered/tools/test-canonical-location-flow.mjs","sha256":"17f5fe6ed0fd4575630f10affeb9021b39ec56e832906c0350555c6e5fd63cd9"},{"file":"nodered/tools/test-resident-approach-notifications.mjs","sha256":"6c887537867c02867485a7e105cafba3e2f5b760118402947af3a5797a4cc299"}]} -->
## Aviso de retorno antes da iluminação

O aviso usa notification_approach_radius_m (700 m de HOME), separado do near_home e do refletor (180 m do portão). Exige ciclo externo armado, posição anterior fora e observação nova mais próxima dentro do raio, inclusive sem mudança do nome da zona. HOME encerra o ciclo; nova saída cria outra identidade. O contrato notification_only segue apenas ao consumidor de avisos. O fallback canônico de 350 m exige que o mesmo ciclo tenha observado posição fora de notification_approach_radius_m e compartilha notification_cycle_id, com dedupe persistente mesmo após o TTL de eventos legados. Sem saída do raio de aviso, uma passagem interna por near_home não deve consumir a identidade da notificação; HOME confirmado continua como fallback para trajetos curtos. Salto direto para HOME mantém confirmação de permanência; não inventa aviso antecipado. Teste e produção usam memória separada e o teste termina sem dispatch. O anel HA de 700 m incentiva callback; replay não comprova entrega de GPS nem exibição no iOS. A rota de retorno local por motor preserva ON/OFF/ON observado e depende de a parada aparecer na telemetria; a alternativa por ida/volta GPS está descrita em Recovery do ciclo local.

<!-- /memory-record -->

<!-- memory-record {"id":"replays-de-iluminacao-e-evidencia-do-motor-na-volta","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/functions/resident-notifications-state-read.js","sha256":"d10ca52c004333d141895b1ab5d5b0850f552edb2548079db0635b6da76ba526"},{"file":"nodered/tools/functions/resident-notifications-state-write.js","sha256":"474c38592130a326c38e76c7a4233fdf51283fa60eabc9411fe4bfa070ea1c66"},{"file":"nodered/tools/install-security-light-visual-policy.mjs","sha256":"d60cfaa94ac40387aecaa7b00b9cf0e2c3aa572202a751192e44858d1d4c471b"},{"file":"nodered/tools/functions/vehicle-primary-refresh-policy.js","sha256":"3cd79eb01b2164ae26af0f1d3c4179ebed01fa8d360843a4fbacd02282bb6cfb"},{"file":"nodered/tools/functions/arrival-context-home-refresh-due-read.js","sha256":"49a403d7f1a7ccc4af6f42da56a1b9bfbe720436302e66fe5d3ff5248d35c691"},{"file":"nodered/tools/functions/arrival-context-home-refresh-due-select.js","sha256":"efbcb8bb32bc241e268bba5427e6b3b9f28ad8fbae44a2305cf32345cbbf84f5"},{"file":"nodered/tools/test-resident-approach-notifications.mjs","sha256":"6c887537867c02867485a7e105cafba3e2f5b760118402947af3a5797a4cc299"},{"file":"nodered/tools/test-arrival-context-flow.mjs","sha256":"2079b7faabaf78e720f8d61358a7776e37803244c0e945c0472626903351a42d"},{"file":"nodered/tools/test-vehicle-primary-refresh-scheduler.mjs","sha256":"2e737861b820580b310b4aa7aeebf093b9dbc6b8c416c218f24ea7ead27d80b5"},{"file":"nodered/tools/functions/resident-notifications-delivery-ack.js","sha256":"8ffa2bfb6655936f8f8572cf289ca150c40ff58271a8a0051bb2089cabc09345"},{"file":"nodered/tools/functions/resident-notifications-delivery-failure.js","sha256":"fddad64a4ecf9e389332b3ca177a1c11ecaae7fb8ae3559ddb06b8af427dd18e"},{"file":"nodered/tools/install-resident-notifications-flow.mjs","sha256":"e50a859f3c3ef35d4557aecf9f5def93dfa1b7d41ed949f94670c9f0b5f95231"}]} -->
## Replays, reserva atômica e prova do motor no retorno

Replays de iluminação HOME/approach não representam outra chegada e não podem entrar no consumidor de avisos. Apenas local_return atravessa a rota específica, com identidade estável do passeio. Leitura do recibo e reserva precisam ser atômicas; a fronteira final consome cada token uma vez para impedir confirmações concorrentes ou mensagens clonadas. Callbacks de serviço antigos não substituem a reserva de uma viagem nova. A confirmação HOME tolera oscilação por até 10 min, mas continua exigindo 90 s contínuos e localização atual. HOME legado após HOME aceito é deduplicado, preservando nova viagem canônica. Para obter evidência de motor durante paradas próximas, distância atual do morador dentro de people_approach_radius_m mantém polling de 1 min com OFF e 5 min com ON, mesmo fora de near_home; ambos em HOME encerram essa faixa e bloqueio do provedor prevalece. A confirmação extraordinária de HOME não exige ON anterior: OFF desconhecido ou anterior à chegada exige nova consulta. Somente timestamp próprio do motor/provedor, atual, posterior à chegada e sem falha de comunicação dispensa a consulta; updated_at agregado não é prova. Replay não pode fabricar a telemetria que uma consulta adicional teria retornado.

<!-- /memory-record -->

<!-- memory-record {"id":"supressao-de-alertas-dependentes-da-wan","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-12","evidence":[{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"af6a814c56490204ec0a9123fca748f2b4c31dcd26dfa6359ae3974d7a1465b7"},{"file":"nodered/tools/functions/global-flow-observer-normalize.js","sha256":"7fdc85facea6101d246aa8993095d1a47ea21edf66e4b4532130917d60b0a64f"},{"file":"nodered/tools/functions/notification-hub-failure.js","sha256":"b5628a5a844e57dd6953f4ce73bc3a7d723426182b7414da4778ae43f1f758c4"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"0bb4086a3e9f988e57bd6d21a59b84615824040b7a85fb81b6973e949b7d63ab"},{"file":"nodered/tools/test-notification-hubs.mjs","sha256":"a6fb4ed594957984f09e76371d409bb8630abc8c4ba3cab53577bf8b8b39c08e"}]} -->
## Supressão de alertas dependentes da WAN

Uma queda confirmada de internet é o incidente canônico; falhas móveis de entrega durante offline/recovering continuam diagnosticadas e retornam ao chamador, mas não geram um segundo alerta sobre o próprio canal. Estados unknown/checking não comprovam queda e mantêm a falha alertável. Nós Dulo dependentes da WAN só abrem incidente quando a internet está confirmada online; nos demais estados, o observador remove a evidência dependente em vez de duplicar a causa. Replays cobrem online, offline, recovering, checking e unknown sem produzir efeitos reais.

<!-- /memory-record -->

<!-- memory-record {"id":"dismiss-rtx-repetido-sem-incidente","category":"PROJECT_CONVENTION","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/NODERED_NOTIFICATION_HUBS.md","sha256":"c0e54d14357114b1b740bda111ee441c2548c8a0f9b3641107e7bbfe28b4f56f"},{"file":"nodered/tools/functions/local-ai-rtx-alert-build.js","sha256":"52ac23fd4eaffe458e5f7ff1bf65812ae2130a1112b87124928bbad486567844"},{"file":"nodered/tools/install-local-ai-rtx-recovery-flow.mjs","sha256":"b56c251a9e5b734d7f1b40d07516c5ca67768972056b8629e0422688383b5553"},{"file":"nodered/tools/test-local-ai-rtx-recovery-flow.mjs","sha256":"d5cfb1936512ff5bb2f1cbab83fd5d334aaa3d3d5ae0671e61e57a799d3828ee"}]} -->
## Lifecycle do alerta de indisponibilidade da RTX

O alerta de indisponibilidade da RTX registra em contexto persistente quando o incidente de produção foi realmente aberto. Disponibilidade do endpoint ou desligamento esperado do computador encerra a responsabilidade, mas só envia persistent_notification.dismiss quando esse marcador está aberto; o marcador é limpo antes do efeito e ciclos seguintes permanecem silenciosos. A mensagem de fechamento remove reset e rtx_alert_condition antes do gate, para que a limpeza da deduplicação não reinicialize a própria detecção de recuperação. TESTE usa estado separado e nunca fecha incidente de produção.

<!-- /memory-record -->

<!-- memory-record {"id":"desligamento-diario-silencioso-iluminacao-externa","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-12","evidence":[{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"7f453d5f21f9a783585501a10f22186ee5ac27759e025c83d8acda473dff6a33"},{"file":"nodered/tools/install-external-lighting-visual-policy.mjs","sha256":"83b3ce34c3a89b618d901a83220665df39992d9595d0db0ab6f2b1af7674ae78"},{"file":"nodered/tools/test-external-lighting-alarm-flow.mjs","sha256":"9ae850f2ccc39e3e8d4f4dc88c44070bd42fa7b6865a7d6bf68badb5f9967835"},{"file":"nodered/tools/functions/external-lighting-confirmation-message.js","sha256":"2158ff7d35d79e802b5e5e8f05fbe6d0aa7e55f7245f8860f49fb1c0fb232711"},{"file":"nodered/tools/test-external-lighting-matching-state.mjs","sha256":"1690a1a205a0cc0fa834dce86857fc14be53d49c0a4aba1a909c4f79f0e52979"},{"file":"nodered/tools/functions/external-lighting-pending-observation.js","sha256":"5106b2295a891c897b657c14a011eff07d970047566670f7ac1e713225f2423d"},{"file":"nodered/tools/functions/external-lighting-command-allowed.js","sha256":"cd22693f4b02de7aceb1adbd9e2a9fb79b5d3accfbd71dfb13e0a62c6534120e"},{"file":"nodered/tools/test-external-lighting-confirmation-lifecycle.mjs","sha256":"141da4fdc21b3a3d17d8076d709905fa5e39805578f5ed8ac7885931c8fa567d"},{"file":"nodered/tools/functions/external-lighting-target-close.js","sha256":"642aff4615226df2487c4093300d3c0d23b55555653eb407d1e039656d4abeed"},{"file":"nodered/tools/functions/external-lighting-target-evidence.js","sha256":"c7443d4907e775717bb558ac9c9ce4a5a79a6ccc1d9f9717eddeb2df743e9958"},{"file":"nodered/tools/test-external-lighting-target-result.mjs","sha256":"888e1835abcac70b002b9ba80f80b0fe23615319f9c512775175636074f3b095"}]} -->
## Desligamento diário silencioso da iluminação externa

O tab iluminacao_externa envia OFF na transição real de sun.sun para above_horizon, com outputInitially false para que startup ou redeploy durante o dia não simule um novo amanhecer. O comando percorre a disponibilidade Zigbee, distribuição e confirmação canônicas. Sucesso no amanhecer permanece silencioso; falha Zigbee ou luz ainda ligada continua alertável. O replay manual TESTE 5 atravessa o mesmo pipeline até o terminal dry-run, sem MQTT, Alexa ou notificação.

Estados informados que já coincidem com o alvo, mas cuja data é anterior ao comando, não provam falha nem aceite novo. A confirmação permanece unconfirmed e não emite aviso de falha ou recuperação fictícia. Destinos divergentes ou indisponíveis continuam diagnosticáveis sem retry; somente observação posterior válida confirma o comando. Testes preservam a separação entre cenário sintético e pendência de produção.

Aviso de divergência exige estado on/off válido posterior ao comando e oposto
ao alvo. Unknown, unavailable, leitura ausente ou antiga mantêm unconfirmed
sem abrir incidente ou emitir aviso de falha. O estado geral do Zigbee2MQTT
não confirma estado individual. A volta da leitura não converte aviso legado
de indisponibilidade em recuperação. Incidente real por divergência fica
aberto durante intervalo inconclusivo, sem repetir o mesmo aviso; recuperação
exige novo comando confirmado, nunca uma mudança manual posterior.

A expectativa pertence à operação exata e tem janela finita ajustável no canvas, com leitura estritamente posterior à emissão. Sucesso, divergência válida ou expiração encerram a expectativa; callback obsoleto não altera uma operação substituta. Eventos de estado não criam novas intenções nem reabrem comandos antigos. O epoch volátil invalida pendências persistidas após reinício. Alteração manual fora da expectativa vigente não é mismatch de comando anterior. A fonte, os geradores e o replay em dry-run compartilham esse contrato. A expectativa persistida grava trigger (sunset, sunrise ou manual, a partir de msg.source; outra origem vira unrecorded e teste vira test), para a leitura da Eva separar o amanhecer de um comando manual sem deduzir pelo horário. Como a confirmação apaga a expectativa ao concluir, o comando grava também external_last_operation_v1, registro durável para auditoria e fechamento por alvo. O fluxo fecha uma única vez por operação um resultado por lâmpada (external_operation_result_v1) a partir de relatos do Zigbee2MQTT e falhas de set registradas pela ponte, só dentro da janela da operação vigente: quando todos responderam, no prazo ou no primeiro início após restart; operação anterior ao registro durável fecha pela expectativa pendente. Fechar apaga a expectativa, para o fluxo não ficar aguardando confirmação indefinidamente. Falha de rádio gera um único aviso deduplicado pelo canal central, nunca repete o comando, e é dispensada quando um comando posterior é confirmado pelos mesmos alvos.

<!-- /memory-record -->

<!-- memory-record {"id":"recuperacao-de-monitores-apos-reinicio","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-12","evidence":[{"file":"docs/NODERED_NOTIFICATION_HUBS.md","sha256":"c0e54d14357114b1b740bda111ee441c2548c8a0f9b3641107e7bbfe28b4f56f"},{"file":"docs/ZIGBEE_HEALTH_NOTIFICATIONS.md","sha256":"2169840d0dbe46555d82ce9382eccdf7cf7fcc308aea82d011af040401f8806b"},{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"7f453d5f21f9a783585501a10f22186ee5ac27759e025c83d8acda473dff6a33"},{"file":"nodered/tools/test-global-flow-observer.mjs","sha256":"0bb4086a3e9f988e57bd6d21a59b84615824040b7a85fb81b6973e949b7d63ab"},{"file":"nodered/tools/startup-replay-harness.mjs","sha256":"a6bffece8a2ce7c50f9431b47eefe82712eff6e43d8fd71605abde6e0a3701f6"},{"file":"scripts/raspberry-mcp/collector-cadence/60-sampling.conf","sha256":"d372c64c478e57105968ac2480cde56364f1d0a6399f801f65186e62385c6997"},{"file":"scripts/raspberry-mcp/collector-cadence/README.md","sha256":"90eed7f34722235a70f71e4271bea950aa497758d6901f27ad77f732bc6831a1"},{"file":"scripts/raspberry-mcp/basic-snapshot-cadence.acceptance.json","sha256":"92e2c65ea496f14093d1c1aa004e04c1cc7c6dfe8d9666ab6058d5a90dd740d1"}]} -->
## Recuperação de monitores após reinício

Funções de recuperação Zigbee copiam somente estado JSON sem depender de structuredClone global; o sandbox Function não expõe todos os globais do Node.js. Replays de startup devem reproduzir essa fronteira. O acesso remoto exige relatório fresco recebido no runtime e conta cada checked_at uma vez. A recuperação da iluminação usa next_setting em data local futura, nunca last_changed como evidência de pôr do sol. No hub móvel, somente a resposta explícita de serviço public_bindings.call ausente admite retry limitado, porque comprova ausência de execução; falhas ambíguas continuam no tratamento normal. A admissão de erro do observador relê o estado para deduplicar mensagens intercaladas.

Em timers systemd, atribuição vazia de uma diretiva de disparo limpa toda a lista anterior, inclusive o disparo de boot. Overrides de cadência precisam recolocar o disparo inicial depois do reset; uma recorrência relativa sem ativação anterior pode permanecer elapsed com próximo disparo infinito. A parada apenas do timer antes da troca evita dois disparos iniciais por reload e ativação. TimersMonotonic pode repetir a propriedade: preservar todos os valores e confirmar publicações naturais distintas pelo MCP, sem fabricar snapshot ou reiniciar o host. Fonte de backups/logs separada não herda a causa de falha do snapshot básico.

<!-- /memory-record -->

<!-- memory-record {"id":"imagem-canonica-do-auxiliar-de-seguranca","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-03","evidence":[{"file":"scripts/setup-node-red-security.mjs","sha256":"d775dc5f483addbe6483d17d31e48e575b9cd52c7e256d665d115874d8beb665"},{"file":"scripts/storage-maintenance.test.mjs","sha256":"aa73426df8a843fe9f1c952585510cf1ed81554114d6be1d78e573faf6fb4fc3"}]} -->
## Imagem canônica do auxiliar de segurança Node-RED

O auxiliar de segurança resolve a imagem Node-RED diretamente do serviço canônico no Compose, exigindo o repositório esperado e digest SHA-256. Não deve manter uma segunda cópia literal do digest: uma atualização automática do Compose deixaria o auxiliar obsoleto e bloquearia a validação do backup. A regressão cobre o digest atual, mudança para outro digest, ausência, duplicação e referências não fixadas. Não é necessário executar o auxiliar nem alterar credenciais para validar esse contrato.

<!-- /memory-record -->

<!-- memory-record {"id":"input-button-restauracao-sem-intencao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/install-input-button-restoration-guards.mjs","sha256":"6d6ebe60ef8b512d3935dbb85b528e8eded2b4a828ffc77a721b44312dfa486d"},{"file":"nodered/tools/test-input-button-restoration.mjs","sha256":"282c1fc9ca7fd7a8cd3660c94d35c45ee67c33d69ec0917bc7cd9481d91f69b1"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"f2fd7bddeda9ce825c511e6dcf5478d6a83ebe1d358b04f2e2c706e179a65578"}]} -->
## Restauração de input_button não representa intenção

Gatilhos server-state-changed de input_button precisam ignorar old_state nulo e emissão inicial. A criação/restauração da entidade após reinício pode republicar um timestamp antigo; isso não é clique e não autoriza efeitos. Manter ignorePrevStateUnknown=false permite o primeiro clique real de um helper já existente em unknown. O gerador install-input-button-restoration-guards preserva a geometria; o teste test-input-button-restoration usa o controlador nativo e cobre restauração, primeiro clique, duplicata, entidade alheia e desconexão sem serviços reais.

<!-- /memory-record -->

<!-- memory-record {"id":"observacao-host-fatos-e-incidentes","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/HOST_OBSERVER.md","sha256":"df0fee5c7ffa77422b7be7f8ba9955861bd810b1be2ffaf13eb6a40ea56ee57a"},{"file":"nodered/tools/install-host-observer-flow.mjs","sha256":"8046ab857aa0b9a68c33bd1d05b72c385f65fb2bd5851f228680b1a611f18cd5"},{"file":"nodered/tools/test-host-observer.mjs","sha256":"1d657cf523024634cac442d8f781587c4e829f2ab8c5c3b2bf4fea738d097b77"},{"file":"nodered/tools/host-observation-timing.mjs","sha256":"7af7a95b9ac119422424201204405afe5b8de278cee463a76ea078ae4ae8b8ae"},{"file":"nodered/tools/test-passive-host-reasons.mjs","sha256":"984a6cc95c3331f11a6de6369676f9f28df2d0f086ea70d44dabc74198a6ecf0"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/health_summary.py","sha256":"470c130bc22300edb7412e98c6db71d12dd888ff19f82a25a7c39d12d1bb4930"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/test_passive_timing.py","sha256":"1cdd40399050d7d64b41a266cba69e25551db986c44d415833b722e9c42fdfb4"},{"file":"nodered/tools/functions/host-observer-lifecycle.js","sha256":"d1264d5f48bd63b86afe9b47edbf4539fd7b86d07e0718d2dbf6869d1a197894"},{"file":"scripts/host-observation/README.md","sha256":"7b5ecacd6ed5a5717c74ddc5ec21e9244e698d277175bc269d3c7dfbe48b579a"},{"file":"scripts/raspberry-mcp/runtime-source/repair-control/test_health_summary.py","sha256":"2f77b503c64610480ecb250b2a2650e74403a467c5a24134f36aa92e048e192b"}]} -->
## Observação do host e evidência de incidentes

O produtor passivo fornece fatos sanitizados; políticas de validade, thresholds, confirmação, dedupe e recuperação pertencem ao canvas observacao_host. Ausência de coleta é falha de observação, não prova de falha dos serviços. Parada (die/destroy) só confirma após stop_confirm_ms (5 min), pois reinício planejado é rotina; loop de quedas (3 em 15 min) e unhealthy mantêm a confirmação curta de evento. Container start não comprova prontidão; unknown preserva incidentes sem fabricar recuperação. Baseline não reenvia histórico; reconexão sem evento novo não confirma uma transição antiga. Testes usam contexto separado até o gate global dry-run. O operador do Switch para valor ausente é null; isnull não existe no runtime verificado. Replay aproximado não substitui validação do módulo oficial e observação operacional. Intenção de alerta, entrega do canal, execução do assistente e cobertura completa são provas distintas. Por decisão do proprietário (17/11/2026), todo incidente do canvas vai somente à Eva: sem push e sem cópia shadow no HA (payload.shadow_fallback=false); só o escalonamento após o prazo chega ao proprietário.

A medição passiva conta incrementos conhecidos do produtor, inclusive fatos saudáveis, em estado persistente separado das decisões residenciais. Relógios não confirmados mantêm duração desconhecida; épocas preservam contadores anteriores e interrupções inconclusivas. Âncoras horárias limitadas permitem calcular uma janela candidata, sem aceitar 24h por tempo decorrido ou teste sintético. Contagem de sequência não prova ciclos que o produtor deixou de executar. Fontes HA/MQTT, entrega e execução exigem provas próprias. Atualização compatível instala o leitor que aceita metadados opcionais antes do produtor que pode publicar latência nula; reversão respeita a ordem inversa.

O histórico invalid_reason_history guarda contagens fechadas e até 16 observações inválidas após recuperação ou reinício. A migração conserva época e âncoras e mantém causas antigas sem atribuição. covered_total permite retomar após produtor antigo acrescentar contagens: a diferença fica desconhecida, sem causa presumida. A projeção valida totais e omite campos fora do contrato; corrupção não vira histórico limpo nem aceite de 24h.

Após registrar a intenção de notificação, a transição por unknown preserva primeira detecção, origem e horário da notificação até recuperação observada. Somente incidentes ainda não notificados reiniciam a confirmação. Replays cobrem ambos os caminhos até o dry-run compartilhado. A prevenção não reescreve cronologias históricas inválidas nem relaxa a projeção MCP.

A fonte do lifecycle conserva cronologia nativa legada inconsistente em legacy_history_v1, com o original intacto e classificação histórica desconhecida. A quarentena exige papel e schema conhecidos; não emite recuperação nem alerta e não transforma o mesmo evento antigo do cursor em outro incidente. Uma falha posterior ainda passa pela confirmação normal. Schema inesperado ou relógio futuro não é migrado. O MCP projeta o histórico por campos fechados em legacy_incident_observations, mantendo saúde operacional desconhecida; metadados privados, duplicados ou cronologia válida indevidamente arquivada são rejeitados. O replay manual separado e os testes de restart comprovam o contrato da fonte, sem comprovar implantação residencial.

Cinco famílias técnicas do observador (monitor de processos, coleta MCP, heartbeat externo, bridge e leitura do relatório do host) têm destino explícito para a Eva pela outbox privada; a audiência privada não é deduzida de mobile_notification=false. Em shadow a fonte HA anterior continua até a prova substituta; a mudança para exclusive é decisão separada.

<!-- /memory-record -->

<!-- memory-record {"id":"firmware-automatico-na-versao-mais-recente","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-12","evidence":[{"file":"nodered/tools/install-daily-host-update-flow.mjs","sha256":"4972e05255f7b4842b4deb0146f729e94da6e60b10c797121a1442422a81d12f"},{"file":"nodered/tools/install-operational-alerts.mjs","sha256":"1ecca8ec60fac58d2f3e29302c63a66976f2abac587481033b0b35ffd3e58b93"},{"file":"nodered/tools/test-firmware-auto-update.mjs","sha256":"2454e98bf61e50a833bd2c10cc4b343ba8f79d51639866921cee59dcc76ed6d9"},{"file":"nodered/tools/test-operational-alerts.mjs","sha256":"25dddc5d2ed794f83337bca73bc2cef25185a22d6ecac970853fe1e6b613248d"},{"file":"docs/CONTAINERS.md","sha256":"116a190c71142f9786ce80b90b89df5c57700f36e723a7ea4ac42779e100e958"},{"file":"nodered/tools/install-coordinator-firmware-flow.mjs","sha256":"1c5cac79db29b815c80c031d40d491cf674b7887b1021e1379158082c58a6962"},{"file":"scripts/zigbee-firmware-maintenance.mjs","sha256":"b13c610f223d8cc48748bd68e988d56f82c7780f501cbce42a72f08d85b5c7af"},{"file":"scripts/zigbee-firmware-maintenance.test.mjs","sha256":"9e7bcd320544421689013ad2ebba7fc97dc1a775dc6308f96850c393c6b09402"},{"file":"docs/ZIGBEE_COORDINATOR_RECOVERY.md","sha256":"6cc2f2a1af53d69c365c12e52e88bf92e7cb110856c500ca406171511c5bacfa"},{"file":"scripts/zigbee-coordinator-recovery.mjs","sha256":"671d351091e18dd5fed428a14a451ea28df6991f911520d86604b436ae41f645"},{"file":"scripts/zigbee-coordinator-recovery.test.mjs","sha256":"8c5319640173c9883491abb6b771218847ebcb58f052a8031d7dfe43b39f259d"},{"file":"homeassistant/packages/zigbee_coordinator_firmware.yaml","sha256":"c0cec80df9eacae9b463c69fbc69959434a54a6c9dd0ba78e441f31855555b09"},{"file":"homeassistant/dashboards/sistema.yaml","sha256":"c7dfb313f608cd7bad15a836a444dbc3692523307cb55e1dd748686d7e2d210b"},{"file":"scripts/raspberry-mcp/ha-states/policy.json","sha256":"ed9c7af71d04990dbb2c9cbe6026bf26ad786d352c8d7056862863c528419be2"},{"file":"docs/SLZB_COORDINATOR.md","sha256":"b9a515625f4fb2d3446484df8b46237ad8d4b9602a6f69cf5d8b5ee808c11721"}]} -->
## Firmware automático na versão mais recente

O canvas atualizacoes_diarias mantém device_firmware_auto=true. O inventário update.* encaminha firmware comum ao gate comum de candidato recente, versão disponível diferente da instalada e ausência de instalação em andamento. O dedupe separa entidade/versão e os espaços de produção e TESTE. Para equipamentos comuns, update.install recebe somente a entidade: a integração do Home Assistant escolhe sua versão mais recente no canal configurado, sem fixar um alvo antigo. A decisão automática encerra um pedido anterior de aprovação, mas não declara instalação concluída. Falhas reais continuam no observador central. Integrações versionadas preservam a rota dedicada e não recebem instalação genérica por também conter firmware no nome. O teste manual atravessa política, inventário, normalização e gates até dry-run; nunca aciona equipamento.

Coordenadores SMLIGHT usam uma rota própria na mesma janela diária: o inventário HA identifica o destino e o produtor somente de leitura consulta o canal release pelo SDK instalado. A decisão visual exige uma versão estável mais recente, sem downgrade, mesmo quando HA exibe beta ou versão ignorada. O worker serializa a manutenção, valida comunicação e backup, para somente Zigbee2MQTT, solicita firmware, restaura a memória do rádio e exige resposta real antes de confirmar sucesso. Intent persistido e resposta incerta não repetem a gravação; falhas convergem no observador e a recuperação encerra o aviso. Como a gravação passa pelo SDK e não pelo HA, um recibo updated pede homeassistant.update_entity uma vez por pedido; o SLZB fica no canal Release (não Release + Dev), que é o que o HA usa para oferecer atualizações. O painel do SLZB exige login; o SDK usa a credencial guardada pela integração SMLIGHT do HA para aquele host e falha fechado sem ela. O marcador .docker-auto-update.lock só conta como manutenção com PID vivo e menos de 6 h; arquivo vazio ou antigo não bloqueia a recuperação. Os testes sintéticos alcançam o mesmo gate final sem efeitos residenciais.

Pedido sob demanda (05/12/2026): o dono autorizou a Eva a pedir a atualização do coordenador fora da janela pelo input_button.zigbee_coordenador_atualizar_firmware. O grupo daily_update_coordinator_request_group aceita só pressionamento com até 120 s, 10 min entre pedidos, e dispara o mesmo inventário; a autorização coordinator_manual_authorization_v1 vale 40 min e é consumida uma vez por entidade, e todos os gates acima continuam. O botão só existe no HA após recarregar os botões de entrada ou reiniciar o HA; o token da Eva não recarrega YAML.

A imagem revisada de restauração do rádio é fixada por ID imutável e tag local, separada da aplicação. Atualizar Zigbee2MQTT não troca a biblioteca desse helper. Ausência da imagem bloqueia a mudança antes de editar Compose ou recriar serviços; firmware verifica o helper antes de parar o rádio.

No detalhamento Rede e backups do Sistema, vincule o firmware Zigbee ao rádio identificado no registro do Home Assistant, porque o nome legado da entidade também aparece no rádio Z-Wave do mesmo coordenador. A linha de firmware exibe a versão instalada em modo de leitura. O backup do coordenador continua uma evidência separada do estado de atualização.

<!-- /memory-record -->

<!-- memory-record {"id":"tailscale-etapa-propria-com-hold","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-03","evidence":[{"file":"scripts/tailscale-upgrade-root.py","sha256":"af9d58158d0ad9571d369964116ce406f7930308610ede5d555c5340bb507ca0"},{"file":"docs/VPN_HEALTH_NOTIFICATIONS.md","sha256":"d89c5d35c3086457a34b8538f1e1c9791d6e12d08eda690e9fec6c1e2368dbfc"}]} -->
## Tailscale tem etapa própria e fica em hold

O pacote `tailscale` fica em `apt-mark hold` de propósito: a etapa DietPi não o troca. Só a etapa `tailscale` do canvas atualizacoes_diarias atualiza, pelo helper root `smart-home-tailscale-upgrade`. Ela instala só candidata mais nova, exige daemon `Running` na versão nova com a mesma configuração serve/funnel e, se algo faltar, reinstala a versão anterior. Não remova o hold para "destravar" o apt: o upgrade genérico perderia a conferência do acesso remoto.

<!-- /memory-record -->

<!-- memory-record {"id":"storage-severidade-exclusiva-lembrete-diario","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/install-storage-visual-policy.mjs","sha256":"b01ba769a721f9b551b2925561bbdfcd8bdeb73c508a7237e62ca3d362fa8506"},{"file":"nodered/tools/functions/storage-policy-load.js","sha256":"8af471bb822934257672ff8dfec4fe8c96364498b5fb428ccdb6e16e4a772e4a"},{"file":"nodered/tools/test-storage-health-flow.mjs","sha256":"324226ad1215e130cf58ab9413ea2d6ee7b0ef1014ab4336e1cb835ca9718d40"}]} -->
## Armazenamento: severidade exclusiva e lembrete diário

Faixas cumulativas de percentual exigem switch com checkall=false, da maior para a menor: emitir high e warning na mesma leitura pode reabrir escaladas e repetir alertas apesar do cooldown. Capacidade e tendência compartilham o último aceite e intervalo mínimo de 24 horas, preservando agravamento e recuperação imediatos. Migrar política antiga sem apagar estado/horários. Regressão deve conferir o switch real e executar as expressões JSONata; um modelo JavaScript do fluxo com ternários exclusivos não detecta fan-out errado na configuração.

Desde 10/12/2026 a tendência, a cobertura e as categorias usam só amostras do disco do sistema atual (registro `storage_health_disk_v1`), e o aviso de disco lento zera as contagens quando o disco muda e não aceita leitura parcial como normal. Troca de disco nunca deve aparecer como crescimento ou queda de ocupação.

<!-- /memory-record -->

<!-- memory-record {"id":"janela-de-manutencao-no-observador","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-12","evidence":[{"file":"nodered/tools/functions/global-flow-observer-maintenance-gate.js","sha256":"b07edf7a924ad4146cac3581edc5abe4661afddb07c59973d15836faaa703e36"},{"file":"nodered/tools/functions/global-flow-observer-maintenance-classify.js","sha256":"cfb7f468e2c0184459a51a953ad49db2b23a8eaa79d81a44b815de3b26c078a1"},{"file":"nodered/tools/test-maintenance-window-observer.mjs","sha256":"6dc320ec758720cf2f03a33247f249fa7bc6ea1ea9db4e686f2f337411434327"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"af6a814c56490204ec0a9123fca748f2b4c31dcd26dfa6359ae3974d7a1465b7"},{"file":"nodered/tools/functions/global-flow-observer-maintenance-release.js","sha256":"5d9d4f23e867de8fc853a1ad99f895c0408948c2d291358becc0645ef38ec0f4"}]} -->
## Manutenção noturna é contexto do observador

As etapas pesadas do host já são serializadas pelo lock de manutenção diária; a contenção de I/O no cartão SD ocorre com os coletores periódicos do host, então reagendar etapas não evita alertas falsos. O observador global lê somente os marcadores requested/processing e a linha de resultado das etapas pesadas e trata a janela ativa como contexto: alertas com ciclo de vida mantêm histórico e notificação persistente imediatos, o push espera o fim da janela e a recuperação o cancela. Erro de nó transitório sem diagnóstico do produtor não gera push e não consome o dedupe, para que a recorrência após a janela avise. Falha de etapa com prontidão dos serviços principais ok não é urgente: o produtor marca push_timing=morning, a notificação persistente sai na hora e, no horário de silêncio, o push espera o horário matinal parametrizado e sai uma vez; prontidão degradada, não confirmada ou ausente continua imediata. Os demais diagnósticos do produtor, erro não transitório e outros tipos continuam imediatos. Fatos ilegíveis, vencidos ou janela acima da duração máxima liberam os pushes. Ponte encerrada por sinal é classificada como interrupção.

<!-- /memory-record -->

<!-- memory-record {"id":"indicadores-tecnicos-do-painel-sistema","category":"PROJECT_CONVENTION","kind":"PROJECT_DECISION","last_verified":"2026-12-12","evidence":[{"file":"homeassistant/packages/nodered_flow_health.yaml","sha256":"d337c3a45968d7f8ffb1df7647add336f7057ce7123595b11d00b850b364d32b"},{"file":"homeassistant/dashboards/sistema.yaml","sha256":"c7dfb313f608cd7bad15a836a444dbc3692523307cb55e1dd748686d7e2d210b"},{"file":"homeassistant/tests/test_native_automation_boundary.py","sha256":"1614a4a12062519518fb781d0347475d71e2bc07db0db5fd6c0906540635c301"},{"file":"docs/DASHBOARDS.md","sha256":"9266b27d09fa6ce73334b44d93dba9b653d61471d201abbaa32c0427f9f39835"},{"file":"docs/ZIGBEE_HEALTH_NOTIFICATIONS.md","sha256":"2169840d0dbe46555d82ce9382eccdf7cf7fcc308aea82d011af040401f8806b"},{"file":"docs/RASPBERRY_PI_SYSTEM_HEALTH.md","sha256":"b410bcc46990bf80dd743cdf569894657e2b1e53debe40621e99417f76f9c41f"},{"file":"homeassistant/packages/raspberry_pi_system_health.yaml","sha256":"054eea8545a0e2b2f24d5210c561efa27e4e47f821040e4c91d7433df7413450"},{"file":"homeassistant/tools/raspberry_pi_health.py","sha256":"7fdbcb7c24793dc92785b61dd78c830d9eece96597bf4b2b55c34cb0d4a6d432"},{"file":"scripts/host-throttling/collect.py","sha256":"c6a7673486dff166ded7863da0fa4d280dbafda7a322b458171c76c7aaf87a8d"},{"file":"scripts/host-throttling/raspberry-throttling-collect.service","sha256":"9c2d1b47909d06ce7d32df413900a27ac15e5ff351c285abe5a6f8b73d857074"},{"file":"scripts/raspberry-mcp/ha-states/policy.json","sha256":"ed9c7af71d04990dbb2c9cbe6026bf26ad786d352c8d7056862863c528419be2"},{"file":"homeassistant/packages/external_ip.yaml","sha256":"3b3157b74b2cb274e0229db6c3c8ee2b518742cec87fdb033c1e05c62a167086"}]} -->
## Indicadores técnicos do painel Sistema

Em Saúde, mostre uma vez, em ordem de importância, os estados atuais de servidor, conectividade, Node-RED, backups, alarme, MCP e Bitwarden: pendências, servidor, serviços, backups, os quatro comandos do host e PC com confirmação e, por último, Codex e RTX. Cada medida aparece uma vez: o valor atual no saguão e a história na aba de detalhe. Servidor abre com as rotinas e concentra históricos e medições. Rede e backups conserva horários, IP local e externo, evidências de restauração e unidades que sustentam os conectores. Baterias tem aba própria; celulares ficam no painel nativo Manutenção porque o repositório é público. O Node-RED fica verde pelo binary_sensor de runtime (running) e vermelho pelo incidente somente leitura escrito pelo watchdog: um sensor problem desligado fica cinza mesmo com cor. O resumo Tuya mostra só a contagem em Serviços; o nome do aparelho e os relógios ficam em Rede e backups.

Tempo segue uma regra: evento passado em relativo, agenda futura com data e hora, duração em total e desde quando pelo last_changed do estado. O horário de uma execução (rotina, backup) vem do timestamp da própria execução, nunca do last_changed, que um reload do HA zera; a cor é o resultado da última tentativa. Plano automático do Node-RED (o ar de emergência) aparece como status observado de fora pelo pacote do HA, com a regra em vigor, o último pico e o último acionamento; os limites ficam numa macro que o teste do Node-RED compara com a política. Relógio que o produtor publica como nulo fica oculto por condição not com state null, avaliada no servidor; o frontend desenha null como data zero.

A ocupação da swap é uma leitura de capacidade. O alerta usa baixa RAM disponível contínua e PSI corroborado em janela válida no mesmo boot, com baixa confirmada por nova janela. PSI e amostras ausentes preservam a incerteza. O guardião e a retenção removem temporários ou sessões elegíveis, deixando o kernel devolver páginas liberadas. O MCP expõe separadamente as unidades locais de transporte e o estado da sessão do Bitwarden; teste funcional exige uma leitura pelo cliente correspondente.

Use o cabeçalho compacto, os badges nativos da Home e os cartões de uma camada para Saúde. Coloque as pendências antes das seções de serviços e backup para que apareçam na primeira tela do celular. Resultado anterior de backup ou restauração deve aparecer junto da validade publicada pela fonte.

<!-- /memory-record -->

<!-- memory-record {"id":"catalogos-bilingues-dos-produtores-de-notificacao","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/NOTIFICACOES_PADRAO.md","sha256":"068e29c406804a587483c15ad5b1e00734381cbb9e1ac2d06186611e0a91286e"},{"file":"nodered/tools/test-notification-format.mjs","sha256":"c2f3d7338e503b316792092e6c1f1148eca5855bdcc345c0e625975385d30fe1"}]} -->
## Catálogos bilíngues dos produtores de notificação

Os produtores compõem título e mensagem em pt-BR e inglês em passos visuais de apresentação que recebem os fatos das etapas de decisão. Os hubs recebem pt-BR como texto principal, severity e translations.en e escolhem a versão pelo papel do destinatário. Diagnósticos operacionais do catch podem usar copy_kind e copy_facts para o catálogo visual do observador. A macro nativa do Home Assistant é gerada do mesmo mapa, funciona sem o Node-RED e mantém o watchdog independente. Comandos silenciosos, remoções de avisos e anúncios do hub de voz ficam fora desse contrato de texto. O histórico registra translation_missing quando é necessário usar o fallback.

<!-- /memory-record -->

<!-- memory-record {"id":"avisos-de-resultado-da-climatizacao-remota","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-12","evidence":[{"file":"nodered/tools/functions/vehicle-primary-remote-command-monitor.js","sha256":"23ff33fb5a6389829f6d35d751a187e1b77a804417d37c0f00cfe718743ec755"},{"file":"nodered/tools/functions/vehicle-primary-remote-command-dispatch-guard.js","sha256":"9d13bc36dd25586870cc6eb302d18f002045715d079d611e589fc5642f98d0d1"},{"file":"nodered/tools/install-notification-hubs.mjs","sha256":"9ddb8328899bd0c993a268940abf0750aff787bcceb3782db637ef34eafcc6a8"},{"file":"nodered/tools/test-vehicle-primary-dashboard-controls.mjs","sha256":"e960765abf918a8c6b0be38f5b7aa3206657df07a7e262b998c38ebfe900c287"},{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md","sha256":"23d0140881e5e4dbf8d1040e1372d1aaed62730c128098d958a6157906742ffb"}]} -->
## Avisos de resultado da climatização remota

No fluxo revisado, `climate_on` e `climate_off` enviam o resultado móvel aos dois papéis de moradores. A confirmação usa estado final `accepted`, etapa `confirmed` e horário válido do retorno do Bluelink. O estado do motor tem uma leitura e um horário próprios. Falhas preservam o motivo e o aviso persistente do painel. A confirmação segue somente ao celular. Os testes usam o mesmo caminho até o terminal dry-run, sem envio ou comando físico. A implantação e a entrega natural exigem evidência própria.

<!-- /memory-record -->

<!-- memory-record {"id":"anuncios-da-alexa-e-evidencia-por-alvo","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-12","evidence":[{"file":"docs/ILUMINACAO_EXTERNA_NODERED.md","sha256":"7f453d5f21f9a783585501a10f22186ee5ac27759e025c83d8acda473dff6a33"},{"file":"docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md","sha256":"af6a814c56490204ec0a9123fca748f2b4c31dcd26dfa6359ae3974d7a1465b7"},{"file":"nodered/tools/test-external-lighting-target-result.mjs","sha256":"888e1835abcac70b002b9ba80f80b0fe23615319f9c512775175636074f3b095"},{"file":"nodered/tools/test-notification-hubs.mjs","sha256":"a6fb4ed594957984f09e76371d409bb8630abc8c4ba3cab53577bf8b8b39c08e"}]} -->
## Alexa announcements and per-target evidence / Anúncios Alexa e evidência por alvo

**English.** The sunset voice notice comes from the closed per-target lighting result. It states which targets were confirmed and names the failed, opposite, or unconfirmed targets. The dawn operation and closure of a pre-restart operation do not speak. The Alexa hub checks the exact configured voice service and the matching speaker state when identifiable. Two consecutive observations of the same failure open one persistent incident for the owner. An inconclusive observation leaves an open incident in place and confirmed recovery dismisses it. Home Assistant notifications supply the existing MCP observation route. A service acceptance receipt cannot prove audio playback.

**Português.** O aviso de voz no pôr do sol vem do resultado fechado por alvo da iluminação. Ele informa quais alvos confirmaram e cita os que falharam, relataram estado oposto ou ficaram sem confirmação. O comando do amanhecer e o fechamento de operação anterior ao reinício permanecem silenciosos. O hub Alexa consulta o serviço de voz configurado e o estado do alto-falante correspondente quando identificável. Duas observações consecutivas da mesma falha abrem um incidente persistente para o proprietário. Uma observação inconclusiva mantém o incidente aberto e a recuperação confirmada dispensa o aviso. As notificações do Home Assistant alimentam a observação existente no MCP. O aceite do serviço não comprova a reprodução de áudio.

<!-- /memory-record -->
