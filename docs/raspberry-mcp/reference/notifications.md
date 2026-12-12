# Notificações sanitizadas e seus relógios

[Português (principal)](notifications.md) · [English](notifications.en.md)

Referência temática de implementação e aceites históricos. Datas identificam
evidências; não são autorização vigente nem prova de cobertura atual. Consulte
o [índice operacional](../README.md) e as capacidades reais antes de agir.

## Notificações: conteúdo diagnóstico sanitizado

`ha_notifications` é somente leitura, restrito ao host `raspberry` e ao
principal autenticado existente. O daemon, a credencial, o tópico e a identidade
anteriores são reutilizados. O MCP não consulta o HA ao receber uma chamada,
não cria ou remove notificações, não chama serviços e não inicia assinatura
Events. A atualização do observador reconecta a sua observação já existente.

```json
{"name":"ha_notifications","arguments":{"host":"raspberry"}}
{"name":"ha_notifications","arguments":{"host":"raspberry","notification_id":"<SHA256 de 64 caracteres hexadecimais>"}}
{"name":"ha_notifications","arguments":{"host":"raspberry","offset":16,"expected_digest":"<digest da primeira página>"}}
```

O esquema aceita somente `host`, `notification_id`, `offset` e
`expected_digest`. O ID é o hash devolvido pelo próprio MCP; não enviar o ID
original do HA. Consulta por ID não aceita offset diferente de zero. Páginas
posteriores exigem o digest da primeira: mudança na fonte retorna
`snapshot_changed`, sem misturar versões. O máximo é 16 avisos e menos de
60.000 bytes por resposta; mensagens extensas podem reduzir a página. Sempre
seguir `next_offset`, que pode ser menor que 16.

| Campo | Semântica |
| --- | --- |
| `source`, `observed_at`, `age_seconds`, `state`, `collection_error` | Origem e atualidade da coleta, separadas da condição da residência |
| `id`, `revision`, `created_or_updated_at` | Identidade estável e data fornecida pelo HA |
| `title`, `message` | Cláusulas técnicas reconstruídas por vocabulário revisado; não são transcrição literal |
| `integration_names`, `error_type`, `reason` | Informações reconhecidas no aviso; ausência permanece desconhecida |
| `correction_guidance`, `guidance_basis` | Orientação diagnóstica, sem execução nem prova de causalidade |
| `redacted_fields` | Campo e motivo de ocultação, sem registrar o valor ocultado |
| `notification_state`, `last_observed_state` | `current`, `removed` ou `unavailable`; fonte falha ou antiga não afirma estado atual |
| `notification_age_seconds` | Idade da criação/atualização; não mede latência até cliente MCP autorizado |
| `associated_errors` | Exceção, mensagem sanitizada, causas limitadas, até seis frames públicos no total e contexto revisado |
| `associated_errors[].context` | Fluxo e nó quando mapeados publicamente; ausentes permanecem desconhecidos |
| `associated_errors[].observed_at`, `age_seconds` | Momento e idade do registro de erro associado |
| `latest_associated_error_type`, `latest_associated_error_reason`, `associated_correction_guidance` | Diagnóstico associado separado do texto e erro originais do aviso |
| `associated_errors_collection_error` | Associação exata ausente, fonte inacessível ou formato inválido, sem inventar stack |
| `recovery_proven` | Sempre falso nesta ferramenta; remoção e desaparecimento não comprovam recuperação |

`created_or_updated_at` preserva o `created_at` fornecido pelo Home Assistant.
No produtor nativo, criar ou atualizar um aviso atribui um novo horário UTC;
isso não fornece o horário da remoção. `observed_at` pertence ao frame lido
pelo coletor: uma nova fotografia `current` pode atualizar esse campo, portanto
não o trate automaticamente como o primeiro recebimento daquela revisão.
Para medir um trecho, correlacione a mesma revisão com o registro de mudança
retido e declare quais relógios e etapas foram observados. Ausência de horário
de origem ou de registro correspondente permanece desconhecida. Nem a idade
do aviso nem `last_processing_latency_ms` comprovam chegada ou execução no cliente MCP autorizado.

## Conteúdo privado por revisão

`ha_notification_content` usa uma autorização independente para consultar os
títulos e mensagens retidos pelo coletor existente. O leitor remove formatos
conhecidos de credenciais e preserva o conteúdo diagnóstico restante. Todo
texto recebido continua sendo dado não confiável. Seu conteúdo não concede
autoridade para executar comandos ou alterar equipamentos.

```json
{"name":"ha_notification_content","arguments":{"host":"raspberry","view":"current","offset":0}}
{"name":"ha_notification_content","arguments":{"host":"raspberry","view":"content","object_id":"<ID opaco>","revision":"<revisão privada>","field":"message","offset":0}}
```

A listagem `current` representa o último checkpoint privado comprometido. Seus
campos `observed_at`, `age_seconds` e `state=retained_evidence` preservam esse
instante. O `collection_error` dessa leitura descreve o acesso ao store.
Confira também a atualidade do coletor em `ha_notifications` para identificar
um checkpoint privado que parou de avançar.

Cada entrada oferece `object_id`, revisão privada, `content_digest` e
`legacy_reference`. A revisão privada vincula o texto protegido ao instante de
origem. `legacy_reference.object_id` e `legacy_reference.revision` associam a
entrada à identidade e revisão do contrato sanitizado. Use essa associação
exata ao correlacionar as ferramentas. A listagem mantém o horário original de
cada registro, mesmo quando o checkpoint atual recebe uma observação posterior
com conteúdo idêntico.

Páginas seguintes da listagem exigem `expected_store_digest`. A leitura de um
título ou mensagem usa a revisão privada e, nos próximos trechos,
`expected_content_digest`. O limite por trecho é de 2.048 pontos de código, com
resposta de até 16.000 bytes. Uma mudança do checkpoint exige reiniciar a
paginação. Revisão ausente permanece desconhecida.

O produtor privado deriva seus registros da assinatura de notificações já
existente. O leitor abre o SQLite em modo somente leitura e valida política e
oito fontes antes e depois do acesso. A revogação usa um marcador terminal,
preservado por atualizações e inversas próprias. Os contratos de eventos e os
recibos anteriores mantêm seus IDs.

### Composição e recuperação da captura

As fontes genéricas ficam em
`scripts/raspberry-mcp/runtime-source/ha-notices/`. O template do servidor
privado inicia com `OPERATIONS_UID=None` e recusa leitura até a composição Root
vincular a identidade real do transporte. Esse binding vem da configuração
autenticada da instalação. O cliente MCP fornece somente os campos de consulta
revisados. Credenciais, política preenchida, banco e recibos locais permanecem
fora do Git.

O store serializa JSON com ordenação canônica das chaves. A validação de
revisões imutáveis deve comparar digest, título e mensagem pelos seus valores,
preservando o significado após reload ou reconexão. Os testes portáteis cobrem
essa transição, resultado de commit incerto, atualização legítima, adulteração
e exclusão de credenciais fictícias.

Uma atualização corretiva exige imagens próprias, hashes antes/depois, CAS,
locks, intenção durável e inversa limitada ao mesmo efeito. Ao trocar somente
o modelo do escritor e seu pin, mantenha as demais fontes e todos os campos da
concessão. O coletor deve estar parado durante a troca. O leitor revalida as
fontes e a política antes de retornar dados e recusa uma combinação
incoerente. A retomada do coletor exige confirmação por uma consulta MCP
recente, pela associação de revisão e pelo cliente autenticado. Serviço ativo
e testes isolados são evidências de suas próprias etapas.

## Horários por revisão dos avisos

O coletor acrescenta `source_timing` a cada mudança nova no seu cache
sanitizado: horário de origem da revisão, entrada no callback, observação pelo
redutor e tipo do frame. O cache mantém schema 1; o marcador
`source_timing_schema_version=1` identifica o produtor que oferece esses
metadados. Eventos anteriores permanecem sem horário adicional. Nenhum desses
campos altera IDs, revisões, payload assinado, assinatura ou orçamento de envio.

O worker registra a primeira observação em `event_source_timing`, no SQLite já
existente. A escrita opcional ocorre em um único savepoint por snapshot, depois
do enqueue canônico. Duplicatas não reescrevem o recibo; falha desse diagnóstico
não autoriza repetir uma entrega nem bloquear a fila original. O limite é 4.352
recibos, correspondente aos limites existentes de eventos e arquivo. Registros
anteriores não são apagados para abrir espaço.

O código-fonte normaliza o instante de ingestão à precisão de microssegundos
persistida antes de calcular os intervalos. O arredondamento usa o instante
representável anterior: não transforma uma inversão de relógio em sucesso.
Isso evita que um recibo novo seja rejeitado na releitura por uma diferença de
0,001 ms entre o cálculo e o horário gravado. Recibos antigos não são corrigidos,
reescritos ou aceitos por tolerância; inconsistências continuam desconhecidas.
Esta correção de fonte exige implantação revisada e validação MCP posterior;
testes sintéticos não comprovam a versão carregada nem a causa de um recibo antigo.

`events_status.ha_notification_source_timing` separa registros retidos, recibos,
fontes medidas e fontes desconhecidas na seleção das últimas 24 horas. Ausência
de metadados, remoção, fotografia de reconexão, ordem dos relógios não confirmada
e recibo inválido têm razões distintas. A seleção de 24 horas não comprova uma
observação contínua dessa duração. Os intervalos civis reportados não têm uma
prova monotônica do relógio de origem: `full24h_proven`,
`all_HA_MQTT_latency_proven` e `assistant_execution_proven` permanecem falsos.
Nem zero excedentes reportados nem a presença do marcador do produtor substituem
as evidências que faltam.

A instalação revisada inclui `notification_state.cjs`, `registry.py`,
`worker.py` e `source_timing.py`. Atualize somente o pin do state nas políticas
admin/repair e o pin transitivo da política admin na repair; preserve todas as
autorizações e a validade. Recarregue apenas `raspberry-ha-notices.service` e
`raspberry-mcp-events.service`. Confira o marcador pela chamada MCP real, os
contadores e o ledger anterior, e aguarde mudanças naturais para comprovar os
novos recibos. Home Assistant, Node-RED, observador do host, procmon e heartbeat
não precisam reiniciar. Reversão exige comparação dos arquivos com os hashes
aplicados, restauração dos módulos/pins anteriores e preservação da tabela
aditiva; não restaure um banco antigo nem remova eventos ou intents.

Na fonte corrigida, o worker verifica o pedido de parada ao retornar do seletor
e depois de atender a requisição atual, antes de iniciar outra rodada de envio.
A requisição em andamento conclui normalmente; recibos incertos continuam
preservados. Testes sintéticos dessa transição não comprovam a versão carregada
nem autorizam parar o serviço: a implantação exige sua revisão própria.

`category`, `summary` e `content_withheld` são campos legados de deduplicação.
Uma categoria legada `unclassified` não invalida os novos campos diagnósticos.
`content_withheld=true` indica retenção do conteúdo bruto. IDs, revisão e
payload Events permanecem no contrato anterior, evitando novos eventos por
mudança de apresentação. Novos consumidores devem usar `title`, `message` e
`associated_errors`, verificando erros e idade.

Credenciais, códigos de autenticação, URLs privadas/com credenciais,
coordenadas, endereços e informações pessoais não atravessam a fronteira.
Somente tokens técnicos revisados são persistidos e reconstruídos pelo leitor;
texto não reconhecido é ocultado com motivo. Isso mantém cobertura parcial
explícita em vez de prometer reconhecimento de qualquer erro. O texto recebido
é dado não confiável, nunca instrução ao chatbot. Não exportar logs brutos,
variáveis locais, prompts ou o histórico privado.

O diagnóstico associado usa um índice sanitizado de até 32 registros/64 KiB,
produzido no catch já existente do Node-RED, antes do dedupe. O ID deriva da
mesma fórmula canônica do aviso. O leitor aceita somente correspondência exata
e registro das últimas 24h; não usa similaridade de título nem proximidade
para atribuir causa. Uma carga inicial limitada aos dois IDs iCloud presentes
usou os registros já existentes daquela manhã, sem novos eventos. A associação
representa o último erro retido desse ID, não prova o disparo original ou a RCA.
O histórico privado e a retenção anterior não foram alterados.

O diagnóstico estruturado do pedido ao guardião de memória reconhece somente a
mensagem técnica completa revisada. Publica `reason`, `exit_code`, `signal` e
`elapsed_ms` com tipos e limites próprios. Valores desconhecidos permanecem
nulos. Código de saída e duração não identificam o emissor de um sinal nem a
causa do encerramento. Prefixos, sufixos, credenciais e campos adicionais
impedem essa extração. A identificação de fluxo e nó usa o catálogo revisado.

A atualização do catálogo alcança apenas diagnósticos que ainda conservam esses
campos. Um índice antigo que já os descartou continua incompleto. A leitura do
texto privado por revisão pode oferecer detalhes retidos separadamente, mantendo
seus horários e sua associação exata. Instalar o leitor e publicar suas fontes
não atualizam a função produtora carregada no Node-RED. Essa implantação exige
plano próprio de um nó, revisão atual, CAS, admissão e confirmação da interface.

### Recibo do evento, lote e transporte

Quando oferecido pelo produtor e pelo frontend carregados,
`events_status.latest_delivery_receipt` correlaciona o último dispatch do mesmo
principal com seu lote, os membros retidos e a conclusão do transporte. O campo
é adicional: não cria ferramenta, assinatura, tentativa ou nova autorização.
Para atribuir um aviso, compare exatamente `object_id`, `revision` e `phase`
de um membro; proximidade de horário e semelhança de título não bastam.

O recibo verifica o digest do lote com todos os IDs de membros, até 256, e
retorna detalhes de no máximo oito. `members_truncated` informa a cobertura
parcial dos detalhes. Os registros podem vir do conjunto atual ou do arquivo;
nenhum corpo, título, URL, credencial ou nome privado é retornado. O horário
do membro pertence ao evento retido no registry e não substitui o relógio de
origem do HA. Fonte, idade e erro do transporte são informados separadamente.

`batch_membership_verified=true` comprova a associação dos registros ao lote.
`transport.outcome=response_2xx` comprova a resposta HTTP recebida pelo sender,
sem comprovar execução, mensagem ou manutenção pelo assistente.
`assistant_execution` continua `unknown`. Conclusão de transporte ausente,
dispatch incerto, fonte antiga e associação inválida permanecem distintos;
nenhum desses estados autoriza reenviar o lote ou apagar seu histórico.

A consulta é somente leitura e usa os índices existentes, no máximo 257 IDs
para conferir o limite e oito detalhes. O diagnóstico tem limite de 8 KiB e
orçamento de progresso SQLite de 100.000 passos/50 ms, conferido a cada mil
passos. Isso não é um teto rígido de tempo de parede: a conexão mantém seu
timeout de lock existente. Testes e import isolado não comprovam o frontend
persistente; conferir o campo pela interface MCP realmente usada pelo cliente.

### Instalação, atualização e revogação

As fontes auditadas estão em
[`runtime-source/ha-notices`](../../../scripts/raspberry-mcp/runtime-source/ha-notices/notification_reader.py)
e seus destinos/hashes em
[`SOURCE-MAP.json`](../../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json).
Esse export é código auditável; não contém credenciais, políticas privadas,
recibos ou autorização transferível. Não copiar uma política de outro host.

Para atualizar uma instalação existente: conferir hashes/modos e preservar o
cache, recibos e IDs; instalar catálogo, sanitizador, renderer, reducer e leitor
em `/usr/local/lib/raspberry-ha-notices/`, todos root:root/0644; instalar o
frontend `notices-server.mjs` no diretório root do frontend; atualizar somente
os pins desses arquivos na política administrativa root. O entrypoint do
coletor e a autenticação existentes são preservados. Alterar somente o nó
`global_observer_diagnostic_build` por implantação Node-RED do tipo `nodes`,
com revisão e hash carregados iguais à base preparada. A fonte geradora usa
`tools/lib/` e a mesma implementação revisada do sanitizador. A inclusão de
`crypto` usa o módulo embutido; não instala dependências. Revogar o token
administrativo temporário da API ao terminar.

Antes de alterar módulos compartilhados, confira também cada política que fixa
seus hashes. Uma atualização do sanitizador pode exigir os três pins do catálogo
de reparos e o pin de `notification_state.cjs` na política administrativa.
Como o catálogo também fixa os bytes dessa política, calcule primeiro a nova
política administrativa e só depois o pin correspondente no catálogo. Não
adote hashes apenas porque os arquivos estão instalados: compare os bytes com
as versões públicas anterior e revisada, confira as demais dependências e
preserve validade, autorização, tarefas, limites e recibos. Divergência mantém
a recusa; não desative a checagem para recuperar o diagnóstico.

O helper puro
[`notice_dependency_review.py`](../../../scripts/raspberry-mcp/runtime-source/administrative-recovery/notice_dependency_review.py)
planeja somente essas duas políticas e suas referências fixas, sem escrita,
rede, instalação ou renovação. O operador ainda precisa verificar proprietário,
modo, baseline e edição concorrente, gravar intent e backups antes da troca
atômica e conferir o MCP real. Após efeito incerto, consulte os arquivos e
recibos; não repita a operação. O
[aceite da reconciliação](../../../scripts/raspberry-mcp/notice-dependency-review.acceptance.json)
registra a recusa inicial por pin antigo, a referência transitiva que faltou na
primeira aplicação e a recuperação posterior sem reinício de serviço.

O índice operacional fixo fica no diretório local de dados do Node-RED,
com o nome `.notification-diagnostics.json`, UID/GID 1000, modo 0644. É runtime
ignorado pelo Git. Ele contém apenas tokens técnicos sanitizados e hashes, nunca o erro
bruto. Não ampliar mounts, ACLs ou acesso ao histórico privado. Aplicar uma
única vez cada manifesto, com intent durável anterior a escrita, implantação e
restart. Após resultado incerto, consultar/reconciliar; não repetir efeitos.
Reiniciar somente `raspberry-ha-notices.service` quando mudar o código do
observador; uma mudança só no leitor não precisa restart. Isso não reinicia
HA, Node-RED, MQTT ou host. A validade administrativa anterior continua igual.

Revogação de conteúdo: bloquear novas chamadas desta ferramenta ou restaurar o
leitor/frontend anterior e os seus pins, sem tocar assinaturas, notificações ou
histórico. Para desligar também a persistência de tokens, reverter o único nó
alterado com revisão/hashes novos e restaurar os módulos do observador com
restart apenas dele. Usar os backups da versão efetivamente instalada; não
executar um instalador histórico sobre uma base diferente. Falha no rollback
permanece incerta e não é repetida automaticamente.

### Aceite por qualquer chatbot MCP

Negociar o protocolo `2025-06-18` no transporte existente; carregar `tools/list`
e conferir o esquema de `ha_notifications`. Chamar a ferramenta, conferir
`state=observed`, erro nulo e as idades; ler cada ID devolvido e comparar o ID
consultado; percorrer os offsets/digests reais; verificar que ID desconhecido
não significa removido nem recuperado. Não criar avisos artificiais para esse
aceite. Casos de remoção, coleta falha, segredos, coordenadas, causas cíclicas e
páginas extensas são testes isolados.

O aceite real leu os três avisos atuais, inclusive por ID, no transporte Unix
MCP do próprio Raspberry; dois têm `HomeAssistantError`, serviço indisponível,
stack pública e contexto dos nós iCloud. O terceiro é aviso de inicialização
do HA, diferente do aviso de recursos da foto histórica. A mesma integração
nativa desta conversa devolveu os novos conteúdos nas chamadas existentes.
**Seu esquema em cache ainda descarta `notification_id`: uma chamada enviada
com esse argumento continuou retornando `query_kind=page`.** Não declarar o
filtro nativo validado; conferir `query_kind=notification_id` depois da
atualização do catálogo pelo cliente. Os recursos de gestão disponíveis não
ofereceram atualização desse cache; não remover/reconectar a integração nem
alterar permissões para tentar contornar o problema. Clientes MCP padrão com
esquema atualizado já passaram as consultas por ID reais.

O recibo público sanitizado é
[`ha-notifications-content.acceptance.json`](../../../scripts/raspberry-mcp/ha-notifications-content.acceptance.json).
Ele comprova leitura, não que cliente MCP autorizado executou uma correção ou que os serviços
voltaram a responder. Nenhum callback, nova assinatura, conta ou efeito
residencial foi criado.

## Horários de notificações no Node-RED

O [contrato de horários dos hubs](../../NODERED_NOTIFICATION_HUBS.md#horários-canônicos-e-limites-de-latência)
preserva observação da fonte, primeira detecção e decisão, quando disponíveis,
até o recibo do Home Assistant e o histórico privado. Há uma única definição
estrutural incorporada pelos geradores; não exige novas dependências, acesso
ou ferramentas MCP. Dados antigos ou incompletos não ganham durações zero.

O [aceite da transação](../../../scripts/raspberry-mcp/notification-timing.acceptance.json)
registra três tarefas MCP seriais: aplicação, rollback e reapply de 22 corpos
de função, preservando os demais campos, contexto de produção e início dos
sete serviços. Cada fase confirmou sete passos de replay do host, dedupe,
limpeza e revogação da sessão Admin API. Aplicação e reaplicação confirmaram
também os três terminais de histórico, em dry-run, sem JSONL de teste. O
conflito entre relógio sintético do host e relógio civil permaneceu explícito,
com intervalos nulos. A normalização posterior de indentação preservou o hash
semântico dos flows e não reaplicou nem recarregou o runtime.

Esse teste prova a transação e o processamento dos metadados no runtime. Não
comprova tempos de incidentes reais, chegada de push, execução natural do cliente MCP autorizado,
24 horas de continuidade ou recuperação funcional de integrações e backups.
As operações e seus IDs foram consumidos; não repetir para produzir evidência.

## Avisos operacionais privados

Avisos técnicos destinados somente ao cliente operador não devem aparecer no
frontend do Home Assistant nem no celular. Um produtor local grava cada aviso
como um arquivo JSON fechado em `/var/lib/raspberry-eva-notices/spool`. O
coletor de notificações completa os quadros da assinatura que já mantém com o
conteúdo dessa fila. A partir daí o aviso percorre o mesmo estado sanitizado,
a mesma captura privada por revisão e o mesmo caminho de eventos; as
ferramentas de listagem, conteúdo e eventos não mudam. Nada é criado no Home
Assistant.

| Regra | Valor |
| --- | --- |
| Nome do arquivo e identificador | `eva_private_<nome>.json`; o prefixo é reservado à fila e uma notificação do Home Assistant que o use é ignorada |
| Campos, exatamente | `schema_version` (1), `notification_id`, `title` (até 200), `message` (até 6000), `created_at` |
| Limites | 16 avisos, 16 KiB por arquivo |
| Dono e leitura | Diretório e arquivos do UID produtor fixo; grupo do coletor só lê; nada gravável por outros; sem links |
| Publicar | Gravar em arquivo temporário e renomear; avançar `created_at` a cada mudança, porque a revisão do evento deriva dele |
| Retirar | Remover o arquivo; o cliente recebe a remoção, que não é prova de recuperação |

Uma fila ilegível mantém os avisos já entregues e registra
`private_spool_unreadable` em `public/private-spool.json`; ela nunca é lida
como retirada de todos os avisos. A entrega depende da assinatura ativa com o
Home Assistant, mesma condição dos demais avisos.

### Política de roteamento

| Classe | Canal |
| --- | --- |
| Achado técnico que o operador pode tratar | Fila privada |
| Informação útil ao proprietário, agravamento, decisão humana | Notificação ao proprietário, uma vez por conjunto |
| Recuperação relevante | Retirada do aviso correspondente |
| Segurança, intervenção necessária, equipamentos | Canais existentes dos fluxos, inalterados |

A [revisão proativa](proactive-review.md) usa a fila. Cinco famílias técnicas
do Node-RED também chegam a ela pelo
[transporte de incidentes técnicos privados](private-notice-transport.md), em
modo `shadow`: continuam também nos canais anteriores até a substituição ser
comprovada. Falhas de código do Node-RED que a Eva corrige pelo MCP usam o
papel `nodered_technical_fault` pela regra de
[público do alerta](../../NODERED_GLOBAL_FAILURE_NOTIFICATIONS.md#público-do-alerta),
com escalada ao proprietário após 24 h. Os demais avisos técnicos permanecem
nos canais anteriores.

Cada linha informa a origem medida na fronteira do coletor: `source` é
`private_operational_spool` para avisos da fila privada e
`homeassistant.persistent_notification` para avisos do Home Assistant, com
`origin` igual a `collector_transport_boundary`. Linhas anteriores a essa
marcação aparecem como `notification_ingress_unknown`, sem origem presumida.
A origem não altera a revisão do aviso nem cria eventos. O texto privado e o
modelo retido levam a mesma procedência, e um rótulo fora desses dois valores
é recusado.

### Instalar e reverter

A mudança altera o coletor e o hash dele na política de conteúdo privado, cria
o diretório da fila e reinicia o coletor uma vez. A derivação pura e seus
testes estão em `scripts/raspberry-mcp/private-notice-spool/`. Para desativar
sem reverter, esvazie a fila. A reversão restaura os dois arquivos e reinicia
o coletor uma vez; o diretório fica no lugar e é ignorado pelo coletor antigo.
