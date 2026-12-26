# Documentação

[Português (principal)](README.md) · [English](README.en.md)

Este índice separa os documentos de referência atual dos registros históricos.
Os nomes de entidades e dispositivos encontrados nos guias de funcionalidades
são identificadores da configuração versionada; endereços, credenciais,
coordenadas, MACs e identificadores físicos reais devem aparecer somente como
placeholders.

## Comece aqui

| Documento | Quando usar | Inglês |
| --- | --- | --- |
| [Resumos em inglês dos guias](GUIDE_SUMMARIES.en.md) | Para quem não lê português: o que cada guia só em português faz, seu contrato e como é testado | é o próprio resumo |
| [Tour técnico de portfólio](ENGINEERING_TOUR.pt-BR.md) | Caminhos de evidência para 30 segundos, 5 minutos e 15 minutos | [English](ENGINEERING_TOUR.md) |
| [Componentes reaproveitáveis](REUSABLE_COMPONENTS.md) | Peças que podem ser usadas em outros projetos, dependências e como extraí-las | [English](REUSABLE_COMPONENTS.en.md) |
| [Changelog](CHANGELOG.md) | Novidades e desempenho por mês, a partir dos commits | bilíngue no mesmo arquivo |
| [Instalação e restauração](INSTALACAO_RESTAURACAO_SMART_HOME.md) | Clone novo, recuperação ou migração de host | [English](INSTALLATION_RESTORE.en.md) |
| [Contrato determinístico de restore](RESTORE_CONTRACT.md) | Manifesto, bundle, plan/verify/apply e contexto da IA | [English](RESTORE_CONTRACT.en.md) |
| [Bootstrap, módulos e demo](BOOTSTRAP_DEMO.md) | Clone mínimo, features opcionais e cenário sintético | [English](BOOTSTRAP_DEMO.en.md) |
| [Containers](CONTAINERS.md) | Imagens, portas, volumes, dependências e operação | [English](CONTAINERS.en.md) |
| [Revisão semanal da documentação](REVISAO_DOCUMENTACAO_SEMANAL.md) | Agendamento, escopo, credenciais e recuperação | [English](WEEKLY_DOCUMENTATION_REVIEW.en.md) |
| [Fronteira das automações nativas](AUTOMACOES_NATIVAS_HOME_ASSISTANT.md) | Critérios para manter automações no Home Assistant ou migrá-las ao Node-RED | [English](HOME_ASSISTANT_NATIVE_AUTOMATIONS.en.md) |
| [Auditoria de segurança](AUDITORIA_SEGURANCA_REPO_PUBLICO.md) | Publicação, rotação e histórico Git | resumo no [índice em inglês](README.en.md) |
| [Bluetooth e Matter](BLUETOOTH_MATTER.md) | D-Bus, rede do host e comissionamento | resumo no [guia de containers em inglês](CONTAINERS.en.md) |
| [Saúde do Raspberry Pi](RASPBERRY_PI_SYSTEM_HEALTH.md) | Métricas e alertas do host | resumo no [índice em inglês](README.en.md) |
| [Painéis do Home Assistant](DASHBOARDS.md) | Casa, Sistema, Creta, Mapa e Chat: público, abas e regras de desenho | resumo no [índice em inglês](README.en.md) |
| [Guardião de memória do host](HOST_MEMORY_GUARDIAN.md) | Alívio conservador de memória para sessões remotas abandonadas | resumo no [índice em inglês](README.en.md) |
| [Auditoria de armazenamento — fase 2](operations/storage-audit-phase-2.md) | Limpeza de ferramentas de desenvolvimento, caches, PM2, Docker e análise do recorder | resumo no [índice em inglês](README.en.md) |
| [Monitoramento de infraestrutura](ZIGBEE_HEALTH_NOTIFICATIONS.md) | Queda e recuperação de Zigbee, Tuya e Internet no Node-RED | [English](ZIGBEE_HEALTH_NOTIFICATIONS.en.md) |
| [Recuperação do coordenador Zigbee](ZIGBEE_COORDINATOR_RECOVERY.md) | Backup validado, reconexão limitada e preservação da última cópia boa | [English summary](ZIGBEE_HEALTH_NOTIFICATIONS.en.md) |
| [APs Omada EAP650](OMADA_AP_FIRMWARE.md) | Versões oficiais, falta de leitura da instalada e consulta diária só leitura | [English](OMADA_AP_FIRMWARE.en.md) |
| [Coordenador SLZB](SLZB_COORDINATOR.md) | Configuração aplicada, credenciais, diagnóstico de cobertura e melhorias propostas | [English summary](ZIGBEE_HEALTH_NOTIFICATIONS.en.md) |
| [Recuperação do acesso remoto ao Codex](CODEX_REMOTE_RECOVERY.md) | Detecção de SSH/App Server, recuperação automática idempotente e separação do Tailscale | Português |
| [Exposição de entidades para a Eva](EXPOSICAO_ENTIDADES_EVA.md) | Padrão é expor; regras de exclusão, revisão noturna em atualizacoes_diarias e falha fechada | [English](EXPOSICAO_ENTIDADES_EVA.en.md) |
| [Modelos do Codex](CODEX_MODELOS.md) | Sempre o mais novo da categoria; etapa noturna em atualizacoes_diarias e perfil selado da manutenção | [English](CODEX_MODELOS.en.md) |
| [MCP Raspberry: administração e portabilidade](raspberry-mcp/README.md) | Autoridade delegada, catálogo, instalação, conexão com outros clientes e revogação | resumo no índice em inglês |
| [Troca do acesso MQTT](MQTT_CREDENTIAL_ROTATION.md) | Etapas, volta e quem usa o acesso | [English](MQTT_CREDENTIAL_ROTATION.en.md) |
| [Observação nativa MQTT](MQTT_SOURCE_OBSERVER.md) | Candidato desligado por padrão: metadados, política visual, build, autorização e recuperação | resumo no índice em inglês |
| [Notificações globais de falha do Node-RED](NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md) | Erros de fluxos, indisponibilidade do runtime e teste obrigatório de entrega ao celular | Resumo em inglês abaixo |
| [Hubs canônicos de notificação](NODERED_NOTIFICATION_HUBS.md) | Contratos móveis, Alexa e HA persistente, destinatários fail-closed e matriz de equivalência | Resumo em inglês abaixo |
| [Padrão de notificações](NOTIFICACOES_PADRAO.md) | Layout comum de celular e HA, marcadores de severidade, pt-BR/en por destinatário e regra para novas notificações | Resumo em inglês abaixo |
| [Motor de layout ELK do Node-RED](node-red/ELK_LAYOUT_ENGINE.md) | Dry-run, allowlist visual, métricas, idempotência e rollback seguro | Resumo em inglês abaixo |
| [Monitoramento e notificações das VPNs](VPN_HEALTH_NOTIFICATIONS.md) | Estado sanitizado do host, correlação com queda da internet e alertas deduplicados | Resumo em inglês abaixo |
| [Bridge no Home Assistant](CHAT_CLAUDE_CODE_HA.md) | Claude Code/Codex na interface | resumo no [guia de containers em inglês](CONTAINERS.en.md) |
| [Codex + Local AI com RTX 4070](LOCAL_AI_RTX_4070.md) | Inferência local, rede, telemetria e reprodução em fork | guia detalhado em português |
| [Integração da release Local AI RTX](../local-ai-integration/README.md) | Lock, checksum, instalação imutável e rollback | resumo em inglês |
| [Pesquisa Local AI da implantação](../local-ai-research/README.md) | Datasets, harnesses e limites dos benchmarks históricos | resumo em inglês |
| [Memória versionada dos agentes](MEMORIA_VERSIONADA_AGENTES.md) | Autoridade, privacidade, manutenção e validação da memória de IA | guia detalhado em português |
| [Auditoria da memória do Codex](CODEX_PROJECT_MEMORY_AUDIT.md) | Captura, recuperação, evidências e revisão obrigatória por tarefa | Resumo no índice em inglês |
| [Modelo de privacidade](PRIVACY_MODEL.md) | Papéis públicos, sanitização, scanner e memória pública | [English](PRIVACY_MODEL.en.md) |
| [Fronteira pública e privada](PUBLIC_PRIVATE_BOUNDARY.md) | Bindings, bootstrap, degradação segura e compatibilidade | [English](PUBLIC_PRIVATE_BOUNDARY.en.md) |
| [Estratégia de testes](ESTRATEGIA_DE_TESTES.md) | Níveis, descoberta, CI e limites sem residência real | [English](TESTING_STRATEGY.en.md) |
| [Proveniência de dependências](DEPENDENCY_PROVENANCE.md) | Código vendorizado, licenças, deltas, locks e digests | [English](DEPENDENCY_PROVENANCE.en.md) |
| [Decisão de licenciamento](LICENSING_DECISION.pt-BR.md) | Inventário first-party/vendorizado, opções e contradição do template | [English](LICENSING_DECISION.md) |
| [Configuração do GitHub](GITHUB_REPOSITORY_SETTINGS.md) | Estado observado, template, ruleset e checklist manual | [English](GITHUB_REPOSITORY_SETTINGS.en.md) |
| [Convenção de commits](CONVENCAO_COMMITS.md) | Formato, tipos, escopos, breaking changes e validação | [English](COMMIT_CONVENTION.en.md) |
| [Ativos de documentação](assets/README.md) | Fonte Mermaid, SVG, social preview e reprodução | [English](assets/README.en.md) |

## Operação do Node-RED

- [Backup Git diário](GIT_BACKUP_NODERED.md) — primeira etapa da cadeia noturna
- [Retenção do Recorder](RECORDER_RETENTION_NODERED.md) — compactação e purga seletiva do histórico
- [Retomada após falta de energia](NODERED_STARTUP_RECOVERY.md) — autorização canônica para retomar tarefas externas
- [Alertas Codex canônicos](CODEX_ALERTAS_NODERED.md) — nível e entrega dos alertas de uso do Codex
- [Guia visual dos canvases](node-red/CANVAS_STYLE_GUIDE.md) e [inventário da migração visual](NODERED_VISUAL_MIGRATION_INVENTORY.md)
- [Reautenticação manual do iCloud](ICLOUD_MANUAL_AUTH.md) · [English](ICLOUD_MANUAL_AUTH.en.md)
- [Reparo e aceite da entrada iCloud compartilhada](ICLOUD_WAITING_REPAIR.md) · [English](ICLOUD_WAITING_REPAIR.en.md)

## Funcionalidades

- [Iluminação externa no Node-RED](ILUMINACAO_EXTERNA_NODERED.md)
- [Alarme da casa no Node-RED](ALARME_CASA_NODERED.md)
- [Contexto de chegada e iluminação de segurança no Node-RED](ILUMINACAO_SEGURANCA_NODERED.md)
- [Inventário de estado e recovery dos flows de segurança](SECURITY_CONTEXT_RECOVERY_STATE_INVENTORY.md)
- [Desarme do alarme na chegada](ALARME_DESARME_CHEGADA_NODERED.md)
- [Integração Moni Mobile / Intelbras](INTEGRACAO_MONI_MOBILE_INTELBRAS.md)
- [Integração Hyundai/Kia](VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md)
- [Lembrete noturno para travar o carro](LEMBRETE_TRAVAR_CARRO_NODERED.md) · [English](VEHICLE_LOCK_REMINDER_NODERED.en.md)
- [Quilometragem do carro (mês, mês anterior e ano)](QUILOMETRAGEM_CARRO_NODERED.md) · [English](VEHICLE_MILEAGE_NODERED.en.md)
- [Leituras conferidas do carro (hodômetro, combustível e autonomia)](LEITURAS_CARRO_NODERED.md) · [English](VEHICLE_READINGS_NODERED.en.md)
- [Medidor de energia da casa](MEDIDOR_ENERGIA_NODERED.md) · [English](ENERGY_METER_NODERED.en.md)
- [Runbook de atualização Hyundai/Kia](VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md)
- [Portão: relé local](PORTAO_GARAGEM_RELE_LOCAL.md)
- [Portão: botão de pulso](PORTAO_GARAGEM_BOTAO_PULSO.md)
- [Portão de pedestres: botão manual](PORTAO_PEDESTRES_BOTAO.md)
- [Controle de energia](CONTROLE_ENERGIA_HOME_ASSISTANT.md)
- [Wake-on-LAN da TV](WAKE_ON_LAN_TV_SALA.md)

## Registros históricos

- [Auditoria do repositório público](AUDITORIA_SEGURANCA_REPO_PUBLICO.md)
- [Handoff da limpeza do histórico](HANDOFF_LIMPEZA_HISTORICO_GIT.md)
- [Auditoria de armazenamento — fase 1](operations/storage-audit.md)
- Layout do Node-RED antes da padronização (2026-09): [auditoria](archive/node-red-layout-audit-2026-09.md) e [bloqueios preexistentes](archive/node-red-layout-validation-blockers-2026-09.md)
- Benchmarks de Local AI: [2026-08-16](LOCAL_AI_BENCHMARK_2026-08-16.md),
  [alto potencial](LOCAL_AI_HIGH_POTENTIAL_BENCHMARK_2026-08-24.md),
  [bake-off de qualidade](LOCAL_AI_QUALITY_BAKEOFF_2026-08-25.md) e
  [pivô restrito](LOCAL_AI_RESTRICTED_PIVOT_2026-08-25.md)

Esses arquivos foram reescritos como cases técnicos sanitizados. Preservam
problema, causa, investigação T0/T+, correção, validação e lições, sem
cronologia residencial, nomes, rotas ou identificadores privados.

## Portfólio

- [Tour técnico de portfólio — PT-BR](ENGINEERING_TOUR.pt-BR.md) ·
  [English](ENGINEERING_TOUR.md)
- [Projeto para LinkedIn — PT-BR](portfolio/linkedin-project-pt-BR.md) ·
  [English](portfolio/linkedin-project-en.md)
- [Case técnico — PT-BR](portfolio/technical-case-study-pt-BR.md) ·
  [English](portfolio/technical-case-study-en.md)
- [Saída determinística da demo — PT-BR](demo-output.pt-BR.md) ·
  [English](demo-output.md)

## Política de manutenção

- Português do Brasil continua como idioma principal da documentação
  operacional; o `README.md` da raiz é inglês para que o GitHub tenha uma
  landing page internacional.
- Todo documento humano público declara área e estratégia no
  [`i18n-manifest.json`](i18n-manifest.json).
- Documentos `full pair` precisam ser atualizados nos dois idiomas na mesma
  mudança; `summary pair`, `archived` e `third-party/not-translated` são
  exceções explícitas, não traduções esquecidas.
- Mudanças de porta, volume, variável, imagem ou procedimento devem atualizar
  as duas versões do guia correspondente na mesma alteração.
- Exemplos usam `IP_DO_HOST`, `IP_DO_COORDENADOR`, `USUARIO_MQTT` ou endereços
  reservados para documentação; nunca valores reais da residência.
- Links, pares bilíngues, memória pública e privacidade mecanicamente
  verificável fazem parte de `make validate-public`.


<!-- mcp-maintenance-docs-index-v1 -->

## Manutenção do MCP Raspberry

Diagnósticos, evidências e limites das operações:

- [Evidências da etapa 2](raspberry-mcp/maintenance/evidence-stage2.md)
- [Matriz de manutenção](raspberry-mcp/maintenance/matrix.md)
- [Etapa 1 da manutenção](raspberry-mcp/maintenance/stage1.md)
- [Propostas de operação](raspberry-mcp/maintenance/proposals.md)
