# MCP Raspberry

[Português (principal)](README.md) · [English](README.en.md)

O MCP expõe observações e operações delimitadas do servidor residencial. O
cliente de IA pode mudar; a autoridade continua na política local, com os mesmos
alvos, cotas, identidades, validade e registros duráveis. Esta documentação não
renova concessões nem certifica a execução de um cliente recém-conectado.

| Necessidade | Documento canônico |
| --- | --- |
| Entender fronteiras, dependências e portabilidade real | [Arquitetura e autoridade](architecture.md) |
| Instalar a base ou conectar outro cliente, sem expor credenciais | [Instalação e conexão](installation.md) |
| Usar o Bitwarden pelo ChatGPT/Dots/Claude sem expor senhas (login, rotação, itens, SSH, pastas) | [Cofre do Raspberry](vault.md) |
| Ver se o Claude e o ChatGPT alcançam a casa | [Monitor das conexões de IA](connection-monitor.md) |
| Conectar o Claude (app/web) por URL pública com OAuth | [Conector remoto do Claude](remote-connector.md) e [prompt de instalação](prompts/instalar-conector-remoto.md) |
| Separar as threads da Eva das do proprietário e reter threads | [Threads da Eva](../EVA_THREADS.md) e [instrução para a IA hospedeira](prompts/eva-threads.md) |
| Descobrir ferramentas e validar argumentos | [Ferramentas e esquemas](tools.md) |
| Detectar, diagnosticar, corrigir, reverter e verificar | [Operação e recuperação](operations.md) |
| Entender mudanças de caminhos e preservação das evidências | [Migração documental](migration.md) |

As referências são organizadas por função: [base de leitura](reference/read-only-base.md),
[tarefas](reference/task-control.md) (com a [reinscrição do Codex após atualização](reference/codex-peer-reenrollment.md)), [papéis lógicos do host](reference/host-identity-roles.md), [observação da coordenadora](reference/task-observation.md),
[Git e workers](reference/git-and-workers.md), [observação do host](reference/events-and-host-observation.md),
[protocolo Events](reference/events-protocol.md), [notificações](reference/notifications.md),
[reparo por componente](reference/component-repair.md),
[revisão proativa](reference/proactive-review.md),
[recuperação dos coletores e livro de incidentes](reference/collector-recovery.md),
[vínculo do leitor Node-RED](reference/nodered-reader-binding.md), [backup](reference/backup-verification.md)
e [continuidade](reference/continuity.md). As [etapas de manutenção](maintenance/matrix.md),
[primeira entrega](maintenance/stage1.md), [evidências posteriores](maintenance/evidence-stage2.md)
e [propostas](maintenance/proposals.md) registram escopos históricos; propostas
não habilitam ferramentas.

A [cadeia de incidente](reference/incident-chain.md) (`incident_chain_read`) liga, pelo mesmo
ID, o aviso do Home Assistant, a tarefa enviada, como ela terminou (com causa, mudança,
evidência e pendência quando a resposta usa esses rótulos) e se o aviso sumiu depois.

A [auditoria do MCP](reference/audit-resilience.md) fica em `/run` (fora da limpeza horária do
DietPi), e um `operation_unavailable` agora sai como `audit_sink_unavailable`,
`operation_broker_unreachable` ou `operation_broker_refused`.

O [roteador da casa](reference/router.md) tem broker próprio: `router_read` lê internet,
rádios (canal configurado × em uso), portas e aparelhos (com sinal, novo × conhecido,
quedas) e `router_action` reinicia, reconecta a internet, muda canal ou bloqueia um
aparelho em duas fases (prepara, o proprietário confirma, aplica), com limites diários
compartilhados com o Home Assistant e o Node-RED.

A [comunicação com threads existentes](reference/workspace-communication.md)
é uma admissão separada nas ferramentas atuais, sem criar threads substitutas
ou mudar o perfil da destinatária. Sua validade e disponibilidade são informadas
por `codex_task_list`; um catálogo atualizado não concede essa autorização.

As [luzes e ações da casa](reference/household-lights.md) usam o mesmo broker:
`ha_lights_read`/`ha_light_set` leem e acionam as luzes registradas na política,
com leitura do estado real depois do comando; `ha_actions_read`/`ha_action_run`
executam ações registradas (ar-condicionado, desligamento do PC e pulso do
portão com limite próprio e posição desconhecida); `ha_entities_read`/
`ha_service_call` alcançam os demais domínios da casa por lista fechada de
serviços, com confirmação no conector, limites por domínio e sem reenvio
automático. Scripts que desligam ou reiniciam o Raspberry, administração do
Home Assistant e o relé bruto do portão são negados no código.

O [estado do Home Assistant](reference/home-assistant-states.md) de toda entidade exposta
à Eva é lido ao vivo por `ha_states_read`, somente leitura, com valor, horário da medição,
idade e disponibilidade. A lista é revista toda noite com padrão expor
([exposição de entidades para a Eva](../EXPOSICAO_ENTIDADES_EVA.md)); presença, conteúdo
pessoal, identificadores, alarme, fechaduras e portão ficam fora.

A [proposta de administração geral do Node-RED](reference/nodered-administration.md)
separa o grafo, a revisão de efeitos e a admissão de deploy. O código candidato
permanece fechado e não instalado até confirmação específica; não amplia o
perfil protegido `observacao_host` nem autoriza testes com equipamentos.

O [arquivo de registros do Node-RED](reference/evidence-archive.md) mantém os
registros administrativos dentro dos limites sem apagar evidências.

A [aprovação administrativa pelo celular](reference/admin-approval.md) leva ao
proprietário mudanças revisadas de backup, Home Assistant, manutenção,
diagnóstico, implantação e acesso, e aplica somente o plano aprovado.

O [núcleo protegido por componente](reference/component-repair.md#núcleo-protegido-instalado-com-perfil-inicial-do-host)
já expõe admissão real pelo MCP para o perfil inicial `observacao_host`, usando
as ferramentas de tarefas existentes. Outros perfis, recorrência, replay nativo
completo e execução proativa da Eva continuam sendo aceites separados.

O transporte MCP e a identidade do cliente são separados do executor. O backend
de tarefas implementado continua sendo o daemon Codex; não há segundo backend
de execução aceito. As ferramentas `codex_*` e o prefixo legado `eva-admin-`
permanecem por compatibilidade, sem exigir uma persona ou modelo no cliente.
O gateway HTTP opcional é local e não certifica acesso por qualquer fornecedor.

Descoberta, saúde, webhook aceito e conclusão de turno são evidências diferentes.
O ciclo autônomo completo exige correlação do incidente, execução admitida,
recibo e verificação funcional do componente. Consulte as capacidades e o estado
reais: disponibilidade do MCP não comprova que a ponte de execução esteja admitindo
trabalho. Resultados de restore isolado e aceites de produção também são distintos.

## Capacidades e limites

O [cofre do Raspberry](vault.md) é um broker, túnel e plugin ChatGPT separados para
o cofre Bitwarden existente do proprietário, com conector próprio no Claude: uma
segunda borda OAuth (`raspberry-vault-edge` no caminho `/cofre` da mesma porta 443
do Funnel, com frase-senha e autenticador próprios) que envia o MCP direto ao
frontend do cofre, à parte da borda somente leitura da casa. Ele roda a CLI oficial
`bw` e fica desbloqueado: só a chave de sessão (nunca a senha mestra) fica num
arquivo 0600 para que reinícios a retomem, e ele só bloqueia a pedido, pela Eva ou
pelo Claude (`vault_lock`), pelos botões do Home Assistant ou pelo terminal.
Preenche credenciais do cofre direto num Chromium headless no Raspberry que não
alcança a LAN, e nunca devolve senhas, TOTP, chaves privadas ou cookies. A rotação
grava a senha nova como pendente antes de mudar o serviço, então uma falha de
escrita no cofre continua recuperável. Não tem acesso às ferramentas da casa. A aba
`monitoramento_cofre` do Node-RED o acompanha por um relatório sanitizado por
minuto e avisa pelos hubs comuns quando o serviço ou o túnel para, uma rotação não
consegue gravar ou o cofre bloqueia depois de um desbloqueio. A etapa noturna
`raspberry-vault` de `atualizacoes_diarias` (05:45) leva o Node 22 privado e o
`@bitwarden/cli` a versões com pelo menos 7 dias e devolve a árvore anterior se o
`bw` deixar de responder da mesma forma. A chave SSH do GitHub e o token `gh` do
próprio Raspberry também ficam no cofre: `raspberry-vault-ssh` (o ssh do git)
carrega a chave num ssh-agent descartável por conexão e o wrapper `gh` passa o
token só para esse processo, lendo apenas os itens que o root fixou no broker.json
pelo socket administrativo exclusivo do proprietário.

## Diagnóstico de um provedor de manutenção instalado

Leia todas as páginas de `maintenance_read` com `view=catalog` na mesma revisão do
registro. Confira a família e o alvo exatos. Para um provedor de release, examine
separadamente `configured`, `owner_authorization_active`, `native_admission` e
`interface_confirmation`. Um valor `not_evaluated` deixa essa condição em aberto.
Confira a operação e a revisão em `maintenance_capabilities` e depois examine o
recibo de preflight dessa revisão.

Informe o componente, o pacote e a etapa que emitiram uma recusa. Um prazo do
bootstrap descreve aquela rota de atualização. A flag de habilitação de um provedor
descreve sua configuração. A admissão também depende da família, do alvo e das
confirmações aplicáveis.
