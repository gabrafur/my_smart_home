# Plataforma Self-hosted de Smart Home

[English (padrão)](README.md) · [Português](README.pt-BR.md)

[![Validação pública](https://github.com/gabrafur/my_smart_home/actions/workflows/public-validation.yml/badge.svg)](https://github.com/gabrafur/my_smart_home/actions/workflows/public-validation.yml)
[![Última release](https://img.shields.io/github/v/release/gabrafur/my_smart_home?sort=semver)](https://github.com/gabrafur/my_smart_home/releases/latest)
[![Home Assistant](https://img.shields.io/badge/Home%20Assistant-platform-18BCF2?logo=homeassistant&logoColor=white)](https://www.home-assistant.io/)
[![Node--RED](https://img.shields.io/badge/Node--RED-event--driven-8F0000?logo=nodered&logoColor=white)](https://nodered.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](https://docs.docker.com/compose/)
[![Licença: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue)](LICENSE)

Plataforma de automação residencial self-hosted, orientada a eventos e
operada como infraestrutura versionada. Home Assistant, Node-RED e MQTT formam
o core; módulos opcionais adicionam Zigbee, AppDaemon, Matter,
observabilidade e manutenção assistida por agentes. Dois servidores opcionais
do Model Context Protocol (MCP) no Raspberry Pi dão aos assistentes acesso
limitado à operação da casa e ao Bitwarden. O estado da residência fica privado.

![Visão geral da plataforma: entradas, núcleo de automação, o que você recebe, estado privado, backup e restore e os dois MCPs do Raspberry (projetos e serviços, cofre)](docs/assets/smart-home-overview.pt-BR.svg)

[O que acrescenta ao Home Assistant](#o-que-isto-acrescenta-ao-home-assistant) ·
[O que faz](#o-que-faz) · [Como funciona](#como-funciona) ·
[MCPs do Raspberry](#mcps-do-raspberry) ·
[Teste em 5 minutos](#teste-em-5-minutos) ·
[Faça um fork para a sua casa](#faça-um-fork-para-a-sua-casa) ·
[Documentação](docs/README.md) ·
[Tour técnico](docs/ENGINEERING_TOUR.pt-BR.md) ·
[Changelog](docs/CHANGELOG.md)

## Por que este projeto existe

Automação residencial confiável é engenharia de estado, falhas e recuperação —
não apenas comandos de dispositivo. Este projeto torna essas decisões
revisáveis: configuração como código, fluxos event-driven, guards contra estado
stale, observabilidade, CI, restore determinístico e documentação operacional.

O repositório também demonstra como publicar uma plataforma real sem publicar
a casa. IDs físicos, registries, coordenadas, credenciais, mapas e históricos
permanecem privados. O código usa papéis lógicos (`resident_primary`,
`garage_gate`, `security_panel`, …) e fixtures sintéticas; um clone novo
reproduz plataforma, testes e demo, mas nunca a instalação original.

## O que isto acrescenta ao Home Assistant

O Home Assistant já integra os dispositivos, guarda o histórico e roda
automações. Boa parte do que segue é possível numa instalação comum com
disciplina; aqui é o padrão e é garantido por ferramentas e CI.

| Tema | Instalação típica do Home Assistant | Este projeto | Evidência |
| --- | --- | --- | --- |
| Onde ficam as decisões | espalhadas entre automações, scripts, templates e cards | um dono por domínio: produtores informam fatos, uma aba do Node-RED decide, painéis só exibem | [quem decide o quê](#quem-decide-o-quê) |
| Testar uma automação | acionar o dispositivo real ou confiar no check do YAML | toda aba tem um `test_mode` sintético que passa pelos mesmos gates e termina num terminal dry-run; o CI rejeita aba sem estratégia de teste declarada | [política de testes manuais](nodered/tools/manual-test-policy.json), [estratégia](docs/ESTRATEGIA_DE_TESTES.md) |
| Falhas silenciosas | automação com erro fica quieta, a menos que alguém leia o log | um observador global deduplica falhas. A Eva recebe numa fila privada as falhas que pode corrigir. O proprietário recebe alertas da casa, pedidos de ação e alertas da Eva que persistem por 24 horas. O Home Assistant monitora o próprio Node-RED | [público do alerta](docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md#público-do-alerta) |
| Estado stale ou desconhecido | o último valor conhecido costuma ser tratado como verdade | produtores classificam o frescor; `unknown` ou dado velho nunca autoriza efeito (chegada, alarme, retomada após falta de energia) | [retomada após falta de energia](docs/NODERED_STARTUP_RECOVERY.md), [desarme na chegada](docs/ALARME_DESARME_CHEGADA_NODERED.md) |
| Identidade dos dispositivos | entity IDs fixos em cada automação | papéis lógicos resolvidos por bindings privados; papel ausente falha fechado, o que torna o fork portável | [schema de bindings](bindings/public-bindings.schema.json), [modelo de privacidade](docs/PRIVACY_MODEL.md) |
| Atualizações | entidades de update e HACS atualizam no lugar | a cadeia noturna exige backup verificado antes dos subfluxos de atualização. As integrações vendorizadas são auditadas contra o upstream | [updates e rollback](docs/CONTAINERS.md#atualização-e-rollback) |
| Backup e restore | snapshot completo restaurado inteiro | manifesto do estado privado, plano e verificação somente leitura, aplicação aprovada por humano com rollback | [contrato de restore](docs/RESTORE_CONTRACT.md) |
| Configuração como código | muitas vezes editada na UI, Git opcional | tudo versionado; um comando valida configuração, flows, layout, docs e privacidade localmente e no CI | [Makefile](Makefile), [CI](.github/workflows/public-validation.yml) |
| Compartilhar a instalação | publicar a configuração arrisca expor a casa | fronteira público/privado com scanners que nunca ecoam o achado | [fronteira](docs/PUBLIC_PRIVATE_BOUNDARY.md) |
| Assistentes de IA | Assist ou agente LLM sobre entidades expostas | um MCP para diagnósticos e operações autorizadas por política e outro para fluxos do Bitwarden | [MCPs do Raspberry](#mcps-do-raspberry) |

## O que faz

As automações da casa ficam em abas do Node-RED ou pacotes do Home Assistant.
As funções opcionais degradam com segurança se o módulo ou hardware estiver ausente.

| Área | Capacidades | Guias |
| --- | --- | --- |
| Segurança e acesso | alarme da casa, desarme na chegada, portão da garagem como pulso único e limitado (sem inferir posição), iluminação de segurança por contexto de chegada | [alarme](docs/ALARME_CASA_NODERED.md), [desarme na chegada](docs/ALARME_DESARME_CHEGADA_NODERED.md), [portão](docs/PORTAO_GARAGEM_BOTAO_PULSO.md), [iluminação de segurança](docs/ILUMINACAO_SEGURANCA_NODERED.md) |
| Presença e veículo | localização de pessoas, contexto de chegada, notificações de moradores, integração Hyundai/Kia com pipeline de atualização em etapas, quilometragem do carro por mês e ano | [veículo](docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md), [atualização do veículo](docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md), [quilometragem do carro](docs/QUILOMETRAGEM_CARRO_NODERED.md), [reautenticação iCloud](docs/ICLOUD_MANUAL_AUTH.md) |
| Iluminação e energia | iluminação externa com confirmação por lâmpada e avisos de falha deduplicados, controle de energia, Wake-on-LAN da TV, resfriamento do Raspberry Pi | [iluminação externa](docs/ILUMINACAO_EXTERNA_NODERED.md), [energia](docs/CONTROLE_ENERGIA_HOME_ASSISTANT.md), [Wake-on-LAN](docs/WAKE_ON_LAN_TV_SALA.md) |
| Painéis | **Casa** (padrão, todos) e **Sistema** (só administradores), veículo, mapa e chat; cada painel segue o idioma do perfil de quem vê (fonte em português, cópia em inglês gerada) | [painéis](docs/DASHBOARDS.md) |
| Observabilidade | encaminhamento de falhas do Node-RED, hubs de notificação (celular, Alexa, persistente), cobertura Zigbee por dispositivo e recuperação do coordenador, monitores de Tuya/Internet/VPN, disco em uso e I/O, telemetria da fonte e do PMIC, guardião de memória, retomada controlada após falta de energia | [infraestrutura](docs/ZIGBEE_HEALTH_NOTIFICATIONS.md), [falhas globais](docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md), [hubs](docs/NODERED_NOTIFICATION_HUBS.md), [VPN](docs/VPN_HEALTH_NOTIFICATIONS.md), [host](docs/RASPBERRY_PI_SYSTEM_HEALTH.md), [retomada](docs/NODERED_STARTUP_RECOVERY.md) |
| Operação | backup Git e backup externo verificado antes dos updates noturnos, com etapas próprias para Tailscale e Bitwarden CLI do cofre quando habilitados. Retenção do Recorder e revisão semanal da documentação por agente | [backup Git](docs/GIT_BACKUP_NODERED.md), [etapas de atualização](#cadeia-noturna-de-operação), [Recorder](docs/RECORDER_RETENTION_NODERED.md), [revisão semanal](docs/REVISAO_DOCUMENTACAO_SEMANAL.md) |
| Assistentes de IA (opcional) | chat com agentes no Home Assistant (Claude Code/Codex), dois MCPs do Raspberry para operação da casa e cofre Bitwarden, além de Local AI numa GPU RTX | [bridge de agentes](docs/CHAT_CLAUDE_CODE_HA.md), [MCPs do Raspberry](#mcps-do-raspberry), [Local AI](docs/LOCAL_AI_RTX_4070.md) |
| Recuperação | backup/restore por manifesto: plan/verify somente leitura, apply com aprovação humana e rollback | [contrato de restore](docs/RESTORE_CONTRACT.md) |

O host de referência envia um heartbeat externo autenticado. As regras de queda
e recuperação e a entrega independente de alertas pelo provedor ainda precisam
ser verificadas. Veja o [monitoramento do Raspberry Pi](docs/RASPBERRY_PI_SYSTEM_HEALTH.md#heartbeat-externo-ativo).

## Como funciona

### Arquitetura

O core público é Home Assistant ↔ MQTT ↔ Node-RED. Zigbee2MQTT, AppDaemon,
integrações cloud, o bridge de agentes e os dois MCPs do Raspberry são opcionais. A
visão geral acima mantém dispositivos físicos, runtime privado, backup/restore
e a fronteira de agentes separados; o
[diagrama detalhado de arquitetura](docs/assets/smart-home-architecture.svg)
mostra cada dependência. Bindings e estado físico nunca entram
no Git; um bundle privado criptografado só é aplicado depois de `plan`,
`verify` e confirmação humana. Veja a
[fonte Mermaid e reprodução](docs/assets/README.md).

### MCPs do Raspberry

- **Raspberry: projetos e serviços** oferece diagnósticos do host e dos
  serviços, além de operações residenciais e de manutenção autorizadas pela
  política local. Ações residenciais passam por lista de permissões, limites
  de frequência, confirmação e verificação do estado após o comando. O registro
  de incidentes liga o alerta à tarefa, ao resultado e à verificação de
  recuperação. O conector do Claude expõe diagnósticos somente para leitura; o
  conector opcional do Claude Duet lê os mesmos diagnósticos do ChatGPT e não age.
  [Guia do MCP](docs/raspberry-mcp/README.md) ·
  [Conector do Claude](docs/raspberry-mcp/remote-connector.md)
- **Raspberry: cofre** usa o Bitwarden já existente para fazer login no
  navegador, trocar senhas e organizar itens. As credenciais vão direto do
  cofre para o navegador isolado no Raspberry Pi. Senhas, códigos de uso
  único, chaves privadas e cookies ficam fora das respostas ao assistente.
  [Guia do cofre](docs/raspberry-mcp/vault.md)

Cada MCP tem um catálogo próprio de ferramentas e um túnel de saída da OpenAI
para o ChatGPT. Os dois conectores do Claude têm gateways OAuth e logins
separados.

### Quem decide o quê

Produtores informam fatos; o Node-RED é dono das decisões; painéis apenas
exibem resultados. Toda aba funcional pode ser exercitado com um `test_mode`
sintético que atravessa os mesmos gates da produção e termina num terminal
dry-run.

```mermaid
flowchart LR
  subgraph Produtores
    S[Sensores · integrações · MQTT]
  end
  subgraph NR[Aba do Node-RED]
    direction LR
    N[Normaliza e valida] --> P[Parâmetros visíveis]
    P --> D[Decide]
    D --> G[Gates · dedupe · lifecycle]
  end
  S --> N
  G -->|produção| E[Dispositivos e serviços]
  G -->|test_mode| T[Terminal dry-run: simulado, não enviado]
  G --> H[Hubs de notificação]
  NR -. erros e indisponibilidade .-> O[Observador global]
  O -->|alertas ao proprietário| H
  O -->|falhas técnicas que a Eva pode corrigir| Q[Fila privada da Eva]
  Q -. ainda ativa após 24 h .-> H
  C[Painéis] -. leem o estado canônico .-> G
```

### Cadeia noturna de operação

```mermaid
flowchart LR
  A[01:00 backup Git] -->|ok| B[Backup externo protegido e verificado]
  B -->|recibo| U
  subgraph U[Superfícies de update, um subfluxo cada]
    direction TB
    C1[Pacotes do host]
    C2[Home Assistant Core, isolado]
    C3[Demais containers]
    C4[Integrações vendorizadas: auditoria contra upstream]
    C5[Firmware de equipamentos]
    C6[Tailscale]
    C7[Bitwarden CLI do cofre]
  end
  A -. falha bloqueia .-> X[Etapas seguintes retidas e alertadas]
  B -. falha bloqueia .-> X
```

A cadeia mantém o host em execução e compara integrações vendorizadas com o
upstream antes de reaplicar e testar os ajustes locais. A etapa do Tailscale
confere se o daemon voltou e preservou a configuração do Serve/Funnel.
A atualização é revertida se a verificação falhar. As etapas opcionais exigem
o serviço correspondente habilitado. O horário segue o `TZ` do container Node-RED e a cadeia vem
desativada num clone novo. [Atualização dos containers](docs/CONTAINERS.md#atualização-e-rollback) ·
[Verificações do Tailscale](docs/VPN_HEALTH_NOTIFICATIONS.md#atualização-noturna-do-tailscale)

## Teste em 5 minutos

Pré-requisitos: Linux, Git, Node.js 22 ou mais recente, Python 3, GNU Make, Docker Engine e o
plugin Compose. Nada aqui aciona dispositivos reais.

```bash
git clone https://github.com/gabrafur/my_smart_home.git smart-home
cd smart-home
make bootstrap-test
make validate-public
make demo
make demo-test
```

A demo cobre presença lógica, segurança, iluminação, storage e recuperação de
saúde, inclusive deduplicação de alertas, rejeição de evento stale e restart em
memória. A implementação não importa clientes de rede, processo, MQTT ou
controle de dispositivos. Veja [Bootstrap e demo](docs/BOOTSTRAP_DEMO.md) e a
[saída determinística de exemplo](docs/demo-output.pt-BR.md).

### Veja rodando: `make demo-stack`

Com Docker, um comando sobe um Home Assistant sintético (dispositivos da
integração `demo`), Mosquitto e Node-RED em `127.0.0.1`, com os painéis Casa e
Sistema no mesmo estilo dos reais e um fluxo do Node-RED que lê fatos por MQTT,
decide e publica o resultado como dry-run:

```bash
make demo-stack          # mostra usuário e senha da demo; HA na :8124, Node-RED na :1881
make demo-stack-down     # remove os containers e volumes da demo
```

Usa os mesmos digests de imagem da stack real, nunca monta estado privado e
não aciona dispositivo real. Detalhes:
[Bootstrap e demo](docs/BOOTSTRAP_DEMO.md#stack-de-demo-em-docker).

### Galeria de painéis

As ilustrações dos painéis Casa, Sistema e Carro usam dados sintéticos.

![Painel Casa com acesso rápido, climatização e iluminação](docs/assets/generated/dashboard-home.png)

![Painel Sistema com saúde do servidor, serviços e backups](docs/assets/generated/dashboard-system.png)

![Painel Carro com autonomia, localização ocultada e comandos remotos](docs/assets/generated/dashboard-vehicle.png)

## Faça um fork para a sua casa

O repositório foi pensado para fork: a lógica é escrita contra papéis lógicos,
e tudo que identifica uma casa fica em arquivos ignorados pelo Git.

### Requisitos e esforço

- **Host:** uma máquina Linux 64 bits com Docker Engine e o plugin Compose. A
  instalação de referência é um Raspberry Pi 5 com Debian 13 rodando o Home
  Assistant Core em contêiner com rede do host. Não há Home Assistant OS nem
  Supervisor: add-ons são substituídos por contêineres e perfis de módulo; quem
  vem do Home Assistant OS precisa migrar para esse layout.
- **Memória:** os limites do Compose no núcleo são 3 GiB para o Home Assistant,
  1,5 GiB para o Node-RED e 256 MiB para o Mosquitto. Estimativa: 4 GB de RAM
  bastam para o núcleo e 8 GB deixam folga com Zigbee, AppDaemon e os serviços
  de agentes.
- **Conhecimento:** Docker Compose, YAML do Home Assistant, Node-RED e Git. Os
  flows são gerados a partir de fontes versionadas, então mudanças passam pelo
  repositório, não só pelo editor do Node-RED.
- **Esforço (estimativa):** cinco minutos para a demo; de uma tarde a um fim de
  semana para rodar o núcleo com seus dispositivos mapeados em papéis lógicos;
  os módulos opcionais entram um de cada vez depois.

1. **Faça o fork, clone e proteja seus commits.**

   ```bash
   make install-git-hooks
   make validate-public
   ```

2. **Escolha os módulos.** O core é `homeassistant`, `nodered` e `mosquitto`.
   Os módulos opcionais (`zigbee`, `vehicle`, `alarm`, `alexa`, `matter`,
   `portainer`, `appdaemon`, `local-ai`, `agent-bridge`,
   `raspberry-specific`, `automation`) declaram dependências e degradação
   segura em [`modules/features.json`](modules/features.json). Crie os
   templates privados dos que você quer, por exemplo
   `MODULES=core,zigbee,appdaemon make bootstrap`. O bootstrap nunca
   sobrescreve arquivos existentes nem inventa senhas ou coordenadas.
3. **Mapeie seus dispositivos para papéis lógicos.** Copie
   [`bindings/private-bindings.example.json`](bindings/private-bindings.example.json)
   para `bindings/private/private-bindings.json` e aponte cada papel para suas
   entidades, serviços e tópicos MQTT. Valide sem imprimir valores:
   `node scripts/public-bindings-check.mjs --private bindings/private/private-bindings.json`.
   Papel ausente falha fechado, em vez de agir no dispositivo errado.
4. **Preencha seus segredos.** `.env`, `homeassistant/secrets.yaml`, senhas do
   Mosquitto e credenciais do Node-RED
   (`node scripts/setup-node-red-security.mjs`); siga
   [instalação e restauração](docs/INSTALACAO_RESTAURACAO_SMART_HOME.md) passo a
   passo.
5. **Adapte o que é específico desta casa.** Os painéis ficam em
   `homeassistant/dashboards/` (fonte em português mais um catálogo em inglês,
   regenerado por `node scripts/dashboard-i18n.mjs`); limites ajustáveis ficam
   em grupos nomeados de parâmetros dentro de cada aba do Node-RED; integrações
   cloud (veículo, alarme, Alexa, iCloud), a Local AI com RTX e os dois MCPs do
   Raspberry são opcionais.
6. **Suba o core** e depois acrescente perfis de módulos:

   ```bash
   docker compose -f docker-compose.yml -f compose.modules.yml up -d
   docker compose -f docker-compose.yml -f compose.modules.yml --profile zigbee up -d
   ```

7. **Acompanhe as versões, não a `main`.** A `main` recebe commits
   automáticos todos os dias; as versões com tag (`vAAAA.MM.N`) são publicadas
   como Releases no GitHub com notas do [changelog](docs/CHANGELOG.md).
   Atualize seu fork a partir de uma tag de versão.
8. **Confira antes de cada push**: `make privacy-check-staged` e
   `scripts/security-scan.sh --staged`. O hook de pre-push roda a validação
   completa.

O que continua privado no seu fork: `.env`, `.local-secrets/`,
`bindings/private/`, `homeassistant/.storage/`, `homeassistant/secrets.yaml`,
`nodered/flows_cred.json` e os bancos dos serviços. A
[fronteira pública e privada](docs/PUBLIC_PRIVATE_BOUNDARY.md) e o
[modelo de privacidade](docs/PRIVACY_MODEL.md) explicam o contrato completo.

## Destaques de engenharia

| Capacidade | Evidência | Por que importa |
| --- | --- | --- |
| Core modular | [`modules/features.json`](modules/features.json), [`compose.modules.yml`](compose.modules.yml), [teste](scripts/modules-check.mjs) | um clone começa com três serviços e adiciona módulos sem dependências implícitas |
| Flows com recovery | [`flows.json`](nodered/flows.json), [guia visual dos canvases](docs/node-red/CANVAS_STYLE_GUIDE.md), [inventário da migração visual](docs/NODERED_VISUAL_MIGRATION_INVENTORY.md), [replays](nodered/tools/test-security-recovery-flow.mjs), [casos adversariais](nodered/tools/test-security-recovery-adversarial.mjs) | restart, ordem de eventos e estado inválido falham de forma segura |
| Flows testáveis | [política de teste manual](nodered/tools/manual-test-policy.json), [replay do observador global](nodered/tools/test-global-flow-observer.mjs) | toda aba declara como é testado sem ocorrência real nem efeito físico |
| Observabilidade | [monitoramento](docs/ZIGBEE_HEALTH_NOTIFICATIONS.md), [saúde das VPNs](docs/VPN_HEALTH_NOTIFICATIONS.md), [falhas globais do Node-RED](docs/NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md), [alertas Codex](docs/CODEX_ALERTAS_NODERED.md), [saúde do host](docs/RASPBERRY_PI_SYSTEM_HEALTH.md), [testes de runtime](nodered/tools/test-infrastructure-monitoring-runtime.mjs) | falha, recuperação e deduplicação são estados testáveis, não só logs |
| Ferramentas de IA limitadas | [arquitetura de projetos e serviços](docs/raspberry-mcp/architecture.md), [ações da casa](docs/raspberry-mcp/reference/household-lights.md), [estado ao vivo](docs/raspberry-mcp/reference/home-assistant-states.md), [isolamento do cofre](docs/raspberry-mcp/vault.md#separação-de-permissões) | a política local limita as operações da casa, e o broker isolado do cofre controla o uso de credenciais |
| Políticas operacionais | [retenção do Recorder](docs/RECORDER_RETENTION_NODERED.md), [revisão semanal](docs/REVISAO_DOCUMENTACAO_SEMANAL.md), [contrato de restore](docs/RESTORE_CONTRACT.md) | agendas, limites e responsabilidade pela recuperação ficam versionados e revisáveis |
| Fronteira pública/privada | [schema](bindings/public-bindings.schema.json), [modelo](docs/PRIVACY_MODEL.md), [scanner](scripts/privacy-check.mjs) | permite revisar lógica sem expor topologia ou identidades físicas |
| Disaster recovery | [manifesto](restore/private-state-manifest.yaml), [implementação](scripts/restore.mjs), [testes](scripts/restore.test.mjs) | verify é somente leitura; apply valida destino e prepara rollback |
| Validação canônica | [Makefile](Makefile), [CI](.github/workflows/public-validation.yml), [estratégia](docs/ESTRATEGIA_DE_TESTES.md) | o mesmo comando local e remoto cobre configuração, docs, privacidade e runtime |
| Proveniência | [inventário](docs/DEPENDENCY_PROVENANCE.md), [notices](THIRD_PARTY_NOTICES.md) | versões, licenças e deltas locais de integrações vendorizadas ficam explícitos |
| Contexto de agentes | [contrato](docs/MEMORIA_VERSIONADA_AGENTES.md), [recovery](scripts/ai-context-recovery.mjs) | agentes retomam pelo commit e memória pública, nunca por runtime privado automático |

Quer só uma peça, e não a casa inteira? O
[catálogo de componentes reaproveitáveis](docs/REUSABLE_COMPONENTS.md) lista o
que pode ser copiado ou extraído (validador de layout, observador de falhas,
hubs de notificação, bindings, motor de restore, ferramentas MCP limitadas) e
como.

O [tour de engenharia por profundidade](docs/ENGINEERING_TOUR.pt-BR.md) oferece
uma leitura de 30 segundos da arquitetura, uma revisão de cinco minutos sobre
confiabilidade/privacidade e uma inspeção de 15 minutos da implementação.

## Limites de execução

| Área | O que roda | O que não acontece automaticamente |
| --- | --- | --- |
| Demo | eventos lógicos em memória, sem rede/processos/MQTT/dispositivos | nenhum comando físico ou leitura de estado privado |
| Validação | parsers, scanners, testes e container Node-RED isolado com fixtures | não inicia a stack residencial nem restaura backup real |
| Core | Home Assistant, Node-RED e Mosquitto após configuração privada | módulos opcionais não são ativados por inferência |
| Integrações | somente quando módulo, binding, secret e hardware são fornecidos | ausência degrada com segurança; não migra registry |
| Restore | plan/verify somente leitura | apply exige destino, confirmação explícita e presença humana |
| MCP de projetos e serviços | diagnósticos e operações autorizadas pela política local, com verificação do estado após ações residenciais | a lista de ações da casa exclui desligar ou reiniciar o host, administrar o Home Assistant e acionar o relé bruto do portão |
| MCP do cofre | fluxos do Bitwarden mediados pelo broker e pelo navegador isolados | ferramentas da casa e exportação de credenciais ficam fora do seu escopo |
| Agentes/Local AI | opcionais, com contexto público permitido | não recebem segredos nem aprovam produção, segurança ou ações destrutivas |

## Backup e restore

O repositório é a camada pública; o estado necessário para recuperar uma
instalação vive num bundle privado criptografado. Use os alvos `backup-plan`,
`backup-verify`, `restore-plan` e `restore-verify`; `restore-apply` exige token
de confirmação. Contrato completo: [RESTORE_CONTRACT](docs/RESTORE_CONTRACT.md).
O exemplo público da política off-site vem desativado; a política ativa de cada
instalação fica em `.local-secrets/`, ignorada pelo Git. Ao atualizar uma
instalação antiga, copie e confira a política **antes** do `git pull` que
remove o arquivo versionado. Os ensaios registrados verificaram estrutura do
arquivo, checksums e parte da integridade do banco; não iniciaram serviços
restaurados.

## Segurança e privacidade

O scanner não ecoa achados. Vulnerabilidades seguem [SECURITY](SECURITY.md),
nunca uma issue pública. Dependências vendorizadas preservam licenças e avisos
próprios.

## Mapa do repositório

```text
homeassistant/   Configuração, painéis (+ cópias em inglês geradas), pacotes e integrações
nodered/         Flows, settings, ferramentas de layout e replays de runtime
bindings/        Schema público e exemplo sintético
modules/         Grafo de features core/opcionais
restore/         Manifesto e schema do estado privado
scripts/         Bootstrap, demo, restore, scanners e validação
  raspberry-mcp/    MCP de projetos e serviços
  raspberry-vault/  MCP do cofre
ia-bridge/       Bridge opcional de agentes no Home Assistant
docs/            Operação, arquitetura, cases e portfólio bilíngue
.codex/memories/ Memória pública sanitizada dos agentes
```

## Stack

Home Assistant · Node-RED · Mosquitto/MQTT · Zigbee2MQTT · AppDaemon · Matter
Server · Docker Compose · Node.js · Python · YAML/Jinja · GitHub Actions ·
Mermaid · MCP · Codex/Claude/Local AI opcionais.

## Licença e contribuições

O código, a configuração, os fluxos e a documentação originais do projeto
estão sob [GNU GPL v3.0 somente](LICENSE) (`GPL-3.0-only`). Forks são
bem-vindos, assim como contribuições por pull request; veja
[CONTRIBUTING](CONTRIBUTING.md) e o [Código de Conduta](CODE_OF_CONDUCT.md).
Uso privado não obriga publicação. Ao distribuir versão modificada coberta,
forneça aos destinatários o código-fonte correspondente e os avisos exigidos
pela GPL. Componentes vendorizados preservam licenças e autoria próprias; veja
os [avisos de terceiros](THIRD_PARTY_NOTICES.pt-BR.md).

## Aviso legal

Projeto independente de engenharia e portfólio. Não é produto de segurança,
serviço de emergência nem imagem pronta para qualquer residência. Integrações
cloud e marcas pertencem a seus respectivos proprietários. Avalie riscos,
licenças, hardware e regulamentação da sua instalação antes de operar efeitos
físicos.
