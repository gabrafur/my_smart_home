# Arquitetura e autoridade do MCP Raspberry

[Português (principal)](architecture.md) · [English](architecture.en.md)

| Camada | Contrato e limite |
| --- | --- |
| Cliente e modelo de IA | Escolhem objetivos e interpretam respostas; sua identidade não amplia permissões |
| Protocolo MCP | Inicialização, descoberta, JSON Schema e chamadas; não concede autoridade administrativa |
| Transporte | Socket/relay, túnel existente ou gateway opcional; autentica o acesso sem renovar o escopo |
| Política local protegida | Define alvos, bindings, hashes, validade, cotas, gates, revogação e auditoria |
| Adaptador executor | Implementação atual de tarefas via daemon Codex, com identidade e perfil conferidos |
| Produtores e efeitos | Fatos naturais continuam com seus produtores; políticas residenciais pertencem ao Node-RED |

Trocar o cliente ou seu modelo não exige outra concessão Root, novas cotas ou
credenciais do executor. Credenciais de transporte só mudam quando a conexão
escolhida realmente as exigir. Um novo principal exige autorização de acesso ao
transporte, sem herdar poderes de uma conversa. Para substituir o executor,
será necessário implementar um adaptador, preservar idempotência, reconciliação,
perfis, quotas e evidências e obter seu aceite. Essa troca ainda não está entregue.

As observações abaixo descrevem a instalação e seus aceites registrados. O
estado corrente e a admissão devem vir das ferramentas reais. Um serviço saudável
com lease expirada continua sem autorização para executar novos efeitos.

## Autoridade e funcionamento

A autoridade vem exclusivamente da política local aprovada e vigente. O cliente
MCP encaminha objetivos administrativos ao executor local pelas ferramentas
existentes; a documentação, a identidade do cliente e o modelo não concedem acesso. O cliente pode solicitar diagnóstico,
correção de código, implantação revisada e recuperação de serviços dentro da meta;
não fica limitado ao verificador `repair_health_summary`.

Não há ferramenta MCP de shell livre. O executor local tem acesso administrativo
pela conta já autorizada, e a API recebe objetivos, critérios de aceite e IDs,
não comandos ou configurações de privilégio. A propriedade root do código e das
políticas impede que parâmetros de uma chamada ampliem essa autorização.

O aceite real confirmou UID nativo 1001 e UID administrativo 0. Isso prova a
rota de autoridade; não comprova a conclusão de todas as correções futuras nem
a autonomia proativa de ponta a ponta.

Validade, escopo, quota e concessões são consultados na política local protegida.
Instalar ou trocar um cliente/modelo não os renova. Admissão expirada permanece
bloqueada até autorização específica; preservar custos e trabalhos existentes.

A expiração fecha novas criações,envios,preflights e mudanças de perfil.
Consultas das identidades já registradas e reconhecimento de hashes terminais
continuam disponíveis. Essas leituras ainda validam código e políticas root;
uma consulta ao daemon exige o mesmo boot e a identidade de peer aprovada.
Se o peer não puder ser confirmado,um envio em andamento mantém o estado
armazenado com erro de coleta explícito. Isso não o transforma em concluído.
Uma reconciliação de criação que ainda dependa de `resume` permanece bloqueada.
Na listagem,o daemon pode continuar ocioso e capaz de receber entrada enquanto
`adapter_send_admission=closed` e `can_accept_input=false` indicam o bloqueio
real do adaptador. O cursor considera essa mudança de admissão.

## Componentes instalados

As [fontes ativas exportadas](../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json)
permitem auditar as extensões de tarefas,administração,projeções,Events e
instrumentação. O manifesto registra hashes da origem e do arquivo publicado.
As normalizações estão descritas por arquivo no manifesto: identidades privadas
usam marcadores e alguns limites temporais são desarmados com zero. Esse conjunto
é uma captura de fontes com bindings removidos,não um instalador sobre a
política ativa. Políticas,credenciais,bancos e recibos privados não pertencem
ao pacote público. Não copiar esses arquivos diretamente sobre a produção sem
revisar os bindings e atualizar os hashes da política root.

O candidato anterior em `scripts/raspberry-mcp/task-control/` foi preservado.
Ele tem implementação e baseline diferentes,usa `codex_threads_list` e não
deve substituir a versão ativa apenas por estar no mesmo repositório.

| Componente | Local / função |
| --- | --- |
| Frontend MCP | `/var/lib/raspberry-mcp/root/app/`; JSON-RPC e descritores |
| Socket local | `/run/raspberry-mcp/mcp.sock`; acesso por permissões Unix |
| Relay stdio | `/usr/local/lib/raspberry-mcp/relay.py`; destino fixo, sem argumentos |
| Broker de operações | Instâncias `raspberry-mcp-operations@.service` |
| Adaptador de tarefas | `/usr/local/lib/raspberry-task-control/` |
| Observador de resultados | `/usr/local/lib/raspberry-task-terminal-observer/`; consulta limitada de envios registrados, sem enviar ou alterar o ledger |
| Projeções e reparo fixo | `/usr/local/lib/raspberry-repair-control/` |
| Núcleo protegido por componente | `/usr/local/lib/raspberry-component-repair/`; perfil inicial do observador do host, jobs, CAS, validação e recibos |
| Executor de inferência | Daemon Codex existente no Raspberry; assinatura incluída |
| Conta administrativa | binding lógico `executor_admin`; concessão local com validade própria |
| Transporte remoto atual | OpenAI Secure MCP Tunnel; autenticação existente |
| Auditoria durável | Banco de tarefas, recibos e checkpoint central do plano |

O protocolo entre chatbot e MCP é independente do modelo do cliente. O backend
de tarefas desta instalação continua usando o daemon Codex existente. Trocar o
chatbot cliente não troca esse executor nem cria autorização para API paga.
Trocar também o executor requer um adaptador próprio, revisão e aceite; não
está comprovado nesta instalação.

## Observação, eventos e continuação do cliente

O coletor existente pode publicar resultados de tarefas registradas por meio de
um observador fechado. Ele verifica a política e a identidade aprovada do daemon,
consulta no máximo um envio pendente por amostra e entrega somente metadados ao
trabalhador Events. Não cria, retoma, envia ou reconcilia tarefas. O trabalhador
não recebe o socket do daemon nem os dados privados do projeto.

O tópico `task_terminal` exige adesão explícita do cliente e fica separado de
`ha_notification`. A migração preserva histórico, início, vencimento e cotas;
a [referência do protocolo](reference/events-protocol.md#continuação-por-resultados-de-tarefas)
descreve as transições controladas e a preservação de resultados incertos.

A política aprovada de cliente pode permitir triagem de um incidente natural e
acompanhamento de um terminal. `continuation_ready` reúne escopo, frescor e
aprovação; não prova admissão para novo envio, execução do cliente ou reparo.
O cliente verifica o recibo exato e seu hash antes de reconciliar e diferencia
um turno concluído de um resultado funcional ainda bloqueado ou incompleto.
A prova de continuação não substitui a prova de início espontâneo, efeito
admitido e recuperação funcional. O ciclo não usa o navegador de um PC; esse
navegador é somente um meio opcional de configurar e conferir o cliente.

## Pendências que não devem ser ocultadas

As diferenças de catálogo e cobertura registradas em relatos anteriores são
históricas; a descoberta e as capacidades atuais determinam a superfície
disponível. O núcleo por componente usa as ferramentas de tarefas já publicadas,
e seu diagnóstico de admissão foi recebido pelo MCP real. Isso não habilita as
doze ferramentas do protótipo nem outros perfis de reparo. Recorrência no núcleo por componente segue
desativada e o backend de tarefas segue sendo Codex. Políticas de atuação de
um cliente em eventos têm aprovação e admissão próprias; não são uma agenda
de manutenção no host nem habilitam outros perfis.

Arquivo instalado, admissão ativa, teste isolado e hash carregado são provas
distintas de execução no runtime e recuperação. O novo probe específico declara
que não é replay nativo completo. O ciclo proativo da Eva, continuidade de 24h,
PC desligado, backup externo e restauração mantêm seus próprios critérios e
evidências; nenhum é deduzido do núcleo ou do transporte MCP.

## Referências de interoperabilidade

- [MCP: transportes](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [MCP: descoberta e chamada de ferramentas](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)

As referências definem o protocolo; não certificam este servidor ou um cliente
específico. A evidência local e o aceite real determinam o que está comprovado.
