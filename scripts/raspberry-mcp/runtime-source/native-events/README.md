# Events nativos com resumos de estado

Referência da ampliação de capacidade do produtor nativo. As projeções do
cliente são candidatas que ainda exigem revisão sobre a base instalada.
O snapshot exclui banco, callback, chaves,
assinaturas, políticas privadas ou autorização de implantação. O catálogo e os
parâmetros MCP existentes não mudam; `events_status` recebe host raspberry.
Não execute o worker ou transporte para testar a instalação: aguarde o ciclo
natural e preserve o intervalo mínimo de 600s. A política atual
`grouped_minimum_spacing_v2` deriva o teto de 144 tentativas por janela móvel
de 24h dessa cadência, substituindo o limite local anterior de seis. Tentativas
históricas, inclusive incertas, continuam contadas; não há reset nem replay.
Cada tentativa pode conter até oito grupos. A mudança não renova a inscrição,
não aciona modelo/API paga e não altera o heartbeat externo do Healthchecks.

`notification_summary_v1` agrupa todas as revisões elegíveis por notificação,
até oito notificações por tentativa. Estado atual vem do snapshot fresco;
notificações atuais e mudanças mais recentes precedem remoções antigas.
Remoção não é recuperação. Falta de evidência continua unknown. O envelope
usa ID determinístico; eventos e IDs originais, membros, transições e intent
ficam vinculados no ledger. Intent e membros são atômicos antes do transporte.
Resposta incerta exclui todos os membros de reenvio; uma revisão nova é outro
fato, não retry da tentativa antiga. Não exporta título/mensagem nesse resumo.

Registros que saem da janela elegível vão para arquivo com motivo explícito.
A revisão amplia os tetos de 4.096 para 16.384 registros arquivados e páginas
SQLite (64 MiB com páginas de 4 KiB), preservando os 256 registros da
fila ativa e a cadência de ingestão e entrega. Arquivo cheio ou teto SQLite
atingido falha fechado. O histórico, os IDs, os membros dos lotes e os intents
incertos permanecem no banco. Retenção de arquivo não autoriza replay.

`events_status` informa delivery_summary_version, delivery_queue e
delivery_opportunity: eventos elegíveis/grupos/revisões agrupáveis, idade,
arquivo, batches/membros duráveis, bloqueio, próximo slot e compatibilidade
com a validade da assinatura. Oportunidade não é promessa de entrega.
`maintenance_capabilities.evidence.data.events.current_observation.delivery.summary`
contém projeção fechada dos mesmos agregados. Erro de coleta não vira fila vazia.
Aceite do webhook e execução do assistente continuam provas distintas.
`archived_event_records` e `archive_reasons` continuam restritos a notificações
do HA. `total_archived_event_records` cobre o arquivo compartilhado pelos dois
tópicos e acompanha `history_archive_limit`. As projeções ainda aceitam status
do produtor anterior com o limite de 4.096 e sem o campo novo.

O [monitor de capacidade e crescimento](../../events-archive-watch/README.md)
lê o SQLite fora do worker. Ele compara a ocupação de registros e páginas
com os tetos e acompanha o ritmo linear de referência. O alerta móvel ao
proprietário usa o canal nativo do Home Assistant e state durável separado,
inclusive quando o despacho de Eventos estiver bloqueado pelo arquivo cheio.

Atualização exige comparar bases, instalar código root:root/0644 e atualizar
somente os pins correspondentes pela cadeia existente, sem trocar autenticação,
IDs, orçamento, prazo ou políticas de segurança. O serviço Events precisa
recarregar os módulos. Frontend MCP persistente também pode manter um import
ESM antigo: testar a chamada real e, se necessário, reconectar somente o túnel
existente com mesma configuração. Não reiniciar serviços domésticos para isso.
O worker mantém a conexão SQLite e os módulos carregados desde o início do
processo. A unidade Events precisa ser reiniciada para carregar a revisão.
`events_status` lê a fila diretamente do worker. Durante o intervalo entre
a ativação do teto e a atualização das projeções gerenciadas, o resumo de
`maintenance_capabilities` fica desconhecido. Mantenha a atualização das
projeções no ciclo do pacote do cliente, com a confirmação da interface.
Aplique somente a mudança de capacidade sobre a revisão instalada de cada
projeção para preservar os seus deltas.
Alterar o limite em uma conexão SQLite avulsa não muda a conexão
do worker. Depois de superar o teto anterior, a base antiga pode recusar
novos registros. Preserve o banco e os recibos ao preparar qualquer reversão.

Reversão para código anterior ao suporte a resumos preserva banco e membros e
deixa Events parado: esse código não conhece os membros e pode causar replay.
A retomada exige revisão de compatibilidade. A observação de transporte admite
reversão somente à base imediata que já suporta resumos: as tabelas originais
não mudam, e a tabela adicional permanece. Essa compatibilidade foi validada
com reversão/reaplicação pelo MCP; não vale para qualquer versão anterior. Não reaplicar manifestos de base antiga sobre
políticas atualizadas nem substituir arquivos que outra operação modificou.

Os testes Python e os testes de projeção são sintéticos: não enviam webhook,
criam assinatura real, executam assistente ou comandam dispositivo. Participam
da validação pública. Instalação, leitura MCP, entrega natural e execução do
assistente exigem evidências separadas; testes ou catálogo não as substituem.

`webhook_transport_timing` informa a conclusão em relógio civil e a duração
monotônica somente da chamada ao sender, em milissegundos. Exclui fila,
persistência, decisão e processamento pelo assistente. A tabela opcional
`transport_observations` referencia intents existentes e não muda elegibilidade
ou orçamento; a primeira observação é imutável. Erros da coleta mantêm envio
e recibos existentes, com diagnóstico explícito. Sem registro anterior,
`completed_at` e `sender_duration_ms` permanecem nulos; não inferir zero nem
preencher horários antigos. Retenção acompanha dispatch; recibos incertos
continuam preservados.

Uma entrega natural gerou a primeira observação, preservada através de rollback
e reapply. O [aceite sanitizado](../../event-transport-timing.acceptance.json)
registra limites e falhas de confirmação. Serviço systemd ativo pode anteceder
a criação da tabela/socket: aguardar prontidão antes da fotografia final.
Conferir a chamada MCP real depois da fase. Uma confirmação perdida exige
reconciliação somente leitura ligada ao intent original, sem repetir o efeito.
