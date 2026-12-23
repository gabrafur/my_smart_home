# Monitor do arquivo de Eventos

O timer verifica capacidade e ritmo de crescimento a cada 15 minutos. O
leitor abre somente o SQLite fixo de Eventos, em modo de leitura, e mede
registros do arquivo, páginas alocadas, páginas reutilizáveis e tamanho de
página na mesma transação. Ele também conta, sem ler conteúdo, registros
antigos elegíveis para arquivamento. A projeção exclui itens com recibo de
despacho ou entrega incerta pelo mesmo critério do arquivador. Os limites vêm
das constantes da versão instalada do escritor. `PRAGMA max_page_count` numa
conexão independente não confirma o limite da conexão do escritor.

## Detecção

- Capacidade emite aviso com 80% dos registros ou das páginas ocupadas, se
  restarem até sete dias de capacidade ao ritmo de referência ou se as
  páginas alocadas chegarem ao teto com espaço reutilizável. Registros ou
  páginas ocupadas no teto geram alerta crítico. Retorno a 70% ou menos, sem
  previsão de sete dias nem teto de alocação, precisa de duas leituras.
- A referência de registros é a mediana de sete janelas consecutivas e
  fechadas de 24 horas, anteriores à janela mais recente, com cobertura
  comprovada pelo horário da primeira entrada retida. A referência de
  páginas ocupadas usa três diferenças consecutivas de 24 horas observadas
  pelo monitor. Amostras a mais de 30 minutos do corte deixam a comparação
  de páginas indisponível.
- Crescimento rápido exige pelo menos duas vezes a referência e um aumento
  de no mínimo 24 registros ou 32 páginas por dia. Ele precisa persistir
  por seis horas. Um salto para pelo menos quatro vezes a referência e 160
  registros ou 128 páginas adicionais alerta na própria leitura. A banda de
  recuperação fica em até 1,4 vez a referência ou 12 registros ou 16 páginas
  por dia acima dela, conforme a maior tolerância.
- Crescimento lento usa registros, porque a reutilização de páginas pode
  conter o crescimento físico sem reduzir a ingestão. Com referência de ao
  menos 24 registros/dia, a janela recente precisa cair para no máximo 45%
  da referência e perder ao menos 24 registros/dia por 12 horas. Recuperação
  exige chegar a 65% da referência e ficar a até 12 registros dela pelo lado
  inferior. Um alerta de fila parada exige ao menos um item elegível com
  mais de três dias, 48 horas sem arquivamento e duas leituras confirmando.
- Duas leituras confirmam queda na contagem ou falha de coleta. Uma troca
  do inode recebe aviso próprio e descarta a série de páginas, o pico de
  registros e os incidentes associados ao arquivo anterior. Medição desconhecida
  preserva incidentes abertos e invalida candidatos ainda em confirmação. Uma
  execução acima do orçamento falha sem alterar o SQLite.

## Cópia dos registros do sistema

O mesmo monitor lê o `status.json` da
[cópia dos registros do sistema](../../host-journal-archive/README.md), que termina
com sucesso mesmo quando não guarda nada. Ele avisa com 80% de uso, alerta como
crítico quando a cópia para por falta de espaço e avisa, após duas leituras, se
ela passa mais de uma hora sem avançar ou se a situação não puder ser lida. A
troca do SQLite de Eventos não apaga nem repete esses avisos.

## Operação

O timer e o serviço `raspberry-events-archive-watch` têm estado próprio, em
`/var/lib/raspberry-events-archive-watch/state.json`. O serviço roda como root
com apenas `CAP_DAC_READ_SEARCH`, arquivo de Eventos somente leitura, rede
limitada ao loopback e diretório de estado privado. Assim o UID do escritor
de Eventos não recebe a credencial do Home Assistant. Estado, confirmações,
deduplicação e recibos sobrevivem a reinícios. A saída do journal usa somente
fatos agregados; `systemctl` mostra a última execução e o próximo horário.

O drop-in `mobile-delivery.conf` ativa a notificação nativa com a credencial
local já provisionada. O handler fixo chama apenas `public_bindings.call`,
`mobile_primary/notify_3`. Ele usa o layout e o mapa de idiomas canônicos e
declara o proprietário como destinatário. O monitor grava a intenção antes da
chamada. Recusada a conexão TCP, até três ciclos podem tentar o alerta ainda
vigente. Um envio incerto fica registrado enquanto a ocorrência e sua severidade
estiverem vigentes. O monitor nunca repete essa tentativa. O aceite
significa retorno do serviço no Home Assistant. A notificação móvel não
alimenta o arquivo monitorado, pois não cria aviso persistente nem tarefa.

Instale `watch.py`, `deliver.mjs` e a cópia revisada do formatador canônico
`nodered/tools/notification-format.mjs` em `/usr/local/lib/raspberry-events-archive-watch/`.
Ative o timer após validar a unidade e observe a primeira leitura antes de
instalar o drop-in de entrega. Para desativar, pare e desabilite somente seu
timer; o arquivo de Eventos permanece intacto. A validação sintética usa
`python3 -B -m unittest discover -s scripts/raspberry-mcp/events-archive-watch`
e `node --test scripts/raspberry-mcp/events-archive-watch/deliver.test.mjs`.
Ambos os testes terminam antes de qualquer chamada real ao Home Assistant.
