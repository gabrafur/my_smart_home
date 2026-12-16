# Lembrete noturno para travar o carro

[Português (principal)](LEMBRETE_TRAVAR_CARRO_NODERED.md) · [English](VEHICLE_LOCK_REMINDER_NODERED.en.md)

A aba `lembrete_travar_carro` acompanha o veículo das **21h30 às 08h00**, no
fuso `America/Sao_Paulo`. Se o motor estiver desligado e as portas estiverem
destravadas às 21h30, o hub móvel envia **Carro: portas destravadas** somente
a `resident_primary`. Se o motor estiver ligado, a verificação espera até que
ele desligue. [Contrato do hub móvel](NODERED_NOTIFICATION_HUBS.md#hub-de-notificações-móveis)

Durante a madrugada, cada sequência observada de motor ligado e depois
desligado permite uma nova pergunta. O fluxo avisa se a trava já estiver
destravada quando o motor desligar ou no primeiro destravamento observado
naquela rodada. Leituras desconhecidas, indisponíveis ou ausentes não
autorizam o envio.

A verificação usa os últimos estados que o Bluelink reportou ao Home Assistant
em `binary_sensor.vehicle_primary_engine` e `lock.vehicle_primary_door_lock`,
sem forçar uma consulta ao veículo. O sensor do motor indica o início e o fim
de cada rodada. A trava informa se as portas estão destravadas, independentemente
dos sensores de porta entreaberta. A entrega depende de quando esses estados
chegam ao Home Assistant.

## Como responder

Toque e segure a notificação para ver **Travar** e **Não travar**. Cada pergunta
aceita uma resposta e expira às 08h00 ou assim que o motor ligar novamente.

- **Travar** faz o Node-RED reler o motor e a trava. Se o motor continuar
  desligado e a trava continuar em `unlocked`, ele pressiona
  `input_button.vehicle_primary_lock_now`. O painel do veículo usa o mesmo
  botão. A trilha existente valida disponibilidade e concorrência e acompanha
  o resultado do Bluelink.
  [Comandos remotos do veículo](VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md#dashboard-comandos-e-manutencao-segura-atualizado-em-2026-08-16)
- **Não travar** encerra a pergunta da rodada e deixa a trava como está. Se o
  motor ligar e desligar novamente dentro da janela, o fluxo pode perguntar
  de novo.

## Verificação segura

Na aba `lembrete_travar_carro`, use os controles **TESTE**.

1. Faça o reset. Simule o motor ligado, a trava destravada e a agenda das
   21h30. A verificação fica em espera. Simule o motor desligado e confira a
   notificação simulada, com duas opções e o destinatário primário.
2. Simule **Travar** e confira um único pedido de travamento no terminal
   dry-run. Repita a resposta para conferir que foi consumida.
3. Repita o cenário, escolha **Não travar** e simule o motor ligado e
   desligado novamente. Confira que a nova rodada pode gerar outra pergunta.
4. Para verificar a releitura, simule uma pergunta e depois mude a trava para
   travada ou indisponível antes de escolher **Travar**. O terminal de comando
   fica em silêncio.

Os terminais de teste registram `simulated: true` e `dispatched: false`. O
cenário sintético usa estado próprio e mantém o envio ao celular e o pedido ao
veículo dentro da simulação.

O gerador mantém a configuração da agenda e a validação do horário na mesma
fonte. Após editá-la, regenere o fluxo com
`npm --prefix nodered run flows:update-vehicle-lock-reminder`.

## Como detectar uma interrupção

A aba independente `observabilidade_global` confere às 21h40 se o fluxo
registrou a decisão das 21h30, inclusive quando o carro já estava travado.
Durante a janela noturna, envia a cada cinco minutos uma sonda pelo caminho
de leitura do cache e decisão. A sonda termina antes de alterar a pergunta
ou pedir qualquer comando. Ela comprova que o fluxo responde. A atualização
dos dados pelo Bluelink e a entrega no celular dependem dos respectivos serviços.

Se faltar o registro da agenda ou a sonda ficar mais de dez minutos sem
resposta, o monitor avisa o proprietário e cria um aviso persistente no Home
Assistant. Há um alerta por incidente. O aviso é removido quando as verificações
voltam ao normal ou às 08h00. Se faltar o registro das 21h30, o aviso permanece
até o fim da janela. Se o Home Assistant estiver fora do ar, a entrega aguarda
a reconexão. O próprio Home Assistant vigia a disponibilidade do Node-RED via MQTT.

No MCP, consulte `nodered_flow_errors_read` com `vehicle_lock_reminder_tab`
para verificar a aba e os erros recentes. Consulte `ha_notifications` para
ver o aviso persistente. A ausência de erros registrados, por si só, não
confirma a execução. Para testar, em `observabilidade_global`, use **TESTE**
na ordem **Reset → Sem resposta → Sem resposta → Recuperado**. Apenas a primeira
falha e o encerramento chegam ao terminal simulado.
