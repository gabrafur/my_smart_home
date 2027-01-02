# Portão de pedestres — botão manual

[Português (principal)](PORTAO_PEDESTRES_BOTAO.md) · [English](PORTAO_PEDESTRES_BOTAO.en.md)

**O botão manual usa pulso de 700 ms no Node-RED e desligamento de contingência no Home Assistant.**
A configuração do painel Casa inclui
um botão para pedir um pulso ao relé do portão de pedestres.
Ele segue o padrão do [portão da garagem](PORTAO_GARAGEM_BOTAO_PULSO.md). Nada
abre este portão sozinho: não há agenda, chegada, partida do Node-RED nem
automação que gere o pulso.

## Caminho do pedido

1. O botão Acionar, no cartão do portão, pede confirmação. O resto do cartão só
   mostra a situação do sensor de contato e não aciona.
2. `button.acionar_portao_de_pedestres` emite o evento
   `portao_garagem_pulso_solicitado` com `action: pedestrian_single`, o horário,
   o estado do relé e a indicação de contingência habilitada naquele momento.
3. A aba `garagem` do Node-RED avalia o pedido. Após a liberação, envia
   uma única mensagem `{"state":"ON"}`. O nó de espera dedicado aguarda
   `pulse_ms` (700 ms por padrão) e envia `{"state":"OFF"}` ao mesmo destino.
   O fluxo nunca repete ON nem pede ao firmware Zigbee para controlar o tempo.

A garagem e os pedestres compartilham a entrada do evento e a saída MQTT.
Cada portão tem sua própria espera e seu próprio comando de desligamento.
Um fluxo sem o grupo de pedestres ignora a ação.

## Decisões

| Situação no toque | Resultado |
|---|---|
| Relé desligado, contingência desativada ou configuração divergente | bloqueado, sem pulso |
| Relé desligado, verificações aprovadas e sem pulso nos últimos 5 s | um pulso |
| Outro toque em menos de 5 s | bloqueado, sem publicar nada |
| Pedido com mais de 4 s, sem horário válido ou com horário futuro | ignorado, sem publicar nada |
| Evento ou origem declarada diferente do esperado | bloqueado, sem publicar nada |
| Relé `unavailable`, `unknown` ou sem estado | nenhum pulso e um aviso no HA |
| Relé já ligado em pedido válido fora do bloqueio, com destino confirmado | só `OFF` e um aviso no HA |
| Consulta ao HA sem resposta ou sem confirmação do destino | nenhum comando ao relé e nenhum aviso próprio |

Os valores ficam no nó `Política: pulso 700 ms, bloqueio 5 s, validade 4 s` do
grupo `5. Portão de pedestres`: `pulse_ms` de 100 a 2.000 em passos de 100 ms, `lockout_ms` de 3.000
a 60.000 e `max_request_age_ms` de 1.000 a 10.000, sempre menor que
`lockout_ms`; assim, uma cópia do mesmo pedido nunca gera um segundo pulso. O
tópico do relé vem do binding privado `garage_gate.topics.pedestrian_command`.
Os dois tópicos de comando devem ser válidos e distintos. Os comandos saem sem `retain`
e com QoS 0.

O HA registra o horário quando processa o toque. O Node-RED confere a idade
do pedido na entrada e na decisão, depois da consulta ao HA quando necessária.
O limite de 4 s vale até essa decisão. Se a fila atrasar depois dela, o
comando pode sair mais tarde. Não há nova conferência ao publicar o ON no
MQTT. A contagem também não inclui o tempo até o HA processar o toque.

O bloqueio começa antes do `ON`, fica
em contexto persistente e continua valendo se o relógio recuar. Se o último pulso
foi gravado com o relógio adiantado, o botão só volta quando a hora real passar
desse pulso em 5 s. Reiniciar não resolve.

A validade usa a hora do relógio. Se ele recuar, um evento já vencido e entregue
de novo pode parecer recente quando não houver pulso posterior gravado. O HA não
reenvia eventos, então não há origem conhecida para esse caso.

Só o evento do Home Assistant com `origem: botao_dashboard` pode acionar. As
entradas MQTT do botão físico passam pela mesma aba, mas são recusadas. Quem pode
disparar eventos no HA consegue imitar o botão: a origem não é uma credencial.

Com o relé fora do ar, o próprio botão aparece indisponível. O estado do relé é
o do comando, não o da fechadura: o sensor do portão não comprova o destravamento.

## Botões físicos previstos

O proprietário vai instalar dois botões Zigbee para este portão (30/12/2026). Cada um deve funcionar como o botão da garagem de hoje: um toque simples dá um pulso, sem confirmação. Ainda não existe código para isso: o fluxo só aceita o pedido do painel e recusa entrada MQTT de botão. Depois de parear, crie uma entrada própria para cada botão, com o tópico em binding privado, e leve as duas à mesma decisão, com o bloqueio de 5 s comum ao painel. O botão da garagem nunca pode acionar este portão, nem o contrário. É mudança de acesso, de alto risco: exige os revisores e a decisão do proprietário.

## Permissões

- Quem acessa o painel Casa pode usar o botão, como no portão da garagem.
- A Eva não aciona o relé nem o botão: os dois são negados no código do broker
  ([luzes e ações](raspberry-mcp/reference/household-lights.md)).
- Qualquer usuário do HA com controle das entidades, ou token dele, pode apertar
  o botão ou ligar o relé pela API, sem a confirmação do cartão. Ocultar não é
  uma ACL.
- O bloqueio da Eva não alcança o Assist, o assistente de voz do HA. A exposição
  dos dois precisa ser conferida antes da implantação.

## Pulso por software

O pacote do HA habilita explicitamente o modo por software para o relé de
pedestres e 700 ms pelos atributos `pedestrian_relay` e `software_pulse_ms`
da automação. O botão só fica disponível com a automação habilitada e o
relé em estado conhecido. O evento informa `watchdog_active` como booleano.

Antes de aceitar ON ou OFF corretivo, o Node-RED exige uma nova resposta HTTP
da automação esperada. O ID deve corresponder ao do pacote e o atributo
`pedestrian_relay` deve identificar a entidade `switch.<dispositivo>` do
tópico carregado `zigbee2mqtt/<dispositivo>/set`. Confira a correspondência
no Zigbee2MQTT antes de instalar. A resposta confirma o destino declarado,
sem medir o contato físico.

O ON também exige contingência habilitada e, no modo por software, 700 ms.
O OFF corretivo usa a mesma conferência de destino, inclusive se a
automação estiver desativada. Sem o pacote, sem resposta ou com destino
divergente, o toque não envia OFF corretivo. O OFF agendado por um ON aceito
usa o mesmo tópico confirmado no pulso e não faz outro GET.

O modo por software dispensa o registro de corte físico. Se existir
`roles.garage_gate.pedestrian_cutoff`, os três campos `command_topic`,
`pulse_ms` e `protection` igual a `independent_hardware` precisam corresponder
à instalação. Um registro divergente bloqueia ON. Nunca declare um corte
físico sem medição. Os desligamentos do Node-RED e do HA compartilham MQTT,
Zigbee e o relé. Se ambos falharem, a fechadura pode permanecer energizada.

## Desligamento de contingência no Home Assistant

`portao_pedestre_rele_preso_em_on`, no Home Assistant, envia somente `OFF`. Ela
fica fora do Node-RED porque precisa valer justamente quando ele cai no meio do
pulso.

- Com HA, MQTT e relé respondendo, o `OFF` sai em cerca de 2 s após o HA observar o relé ligado.
- Se o relé seguir ligado, há nova tentativa a cada 10 s. Isso cobre `OFF`
  perdido, automações recarregadas e reinício do HA. O aviso sai uma vez, não a
  cada tentativa; um reinício do HA, ou o relé cair para indisponível e voltar
  ligado, pode repeti-lo.
- Com MQTT, Zigbee ou HA fora, não há garantia por software até o retorno.

## Testes sem efeito

O grupo `6. Testes do portão de pedestres — dry-run` percorre o caminho real até
o último gate, com estado separado. Simula as verificações sem consultar o HA ou exigir vínculo privado. Nenhum efeito sai do teste. Ordem: reset, aceito, repetido em 4.999 ms,
liberado em 5.000 ms, relé indisponível, relé já ligado e pedido velho.

```bash
node nodered/tools/test-pedestrian-gate-flow.mjs
python3 -m unittest homeassistant.tests.test_native_automation_boundary
```

A fonte geradora é `nodered/tools/configure-garage-gate-flow.mjs`.

## Implantação

Submeta o plano
exato aos dois revisores protegidos e à confirmação do proprietário para
alto risco. O resumo em cada idioma deve explicar o ON simples, o risco de a
fechadura permanecer energizada se os dois desligamentos por software
falharem e que um pedido válido
fora do bloqueio, com destino confirmado, pode enviar apenas `OFF` e um aviso
se o relé já estiver ligado.
Explique que outro produtor autorizado no HA pode imitar o evento do painel.
Informe nos resumos se a troca preserva desligamentos pendentes e quais
comandos ficarão indisponíveis, se houver.

A autorização do lote do Node-RED e de sua reversão cobre somente o fluxo.
Aplique os controles próprios para a Eva, vínculos, pacote e painéis conforme
a [aprovação administrativa](raspberry-mcp/reference/admin-approval.md).

1. Confira o bloqueio da Eva e os vínculos privados dos dois relés. Verifique
   no Zigbee2MQTT qual dispositivo recebe cada tópico. O Node-RED lê os vínculos
   ao iniciar. Se estiverem desatualizados, interrompa a implantação.
2. Preserve a base e ensaie a instalação e a reversão separadamente. Para a
   troca seletiva, reproduza a mudança exata em cópia com um pulso em curso.
   Confira a continuidade do temporizador, do caminho de OFF, da saída MQTT e
   do broker, além do OFF correspondente a cada ON. Confira que a nova rota
   de pedestres não emite pulso antes de a contingência do Home Assistant estar
   ativa. A garagem pode permanecer disponível. Um novo pedido pode se perder
   durante a troca do seletor de entrada.
   Confira o estado dos relés antes e depois.
3. Aplique somente o lote revisado do Node-RED. Releia a versão, os nós, o
   estado dos relés e a saúde dos serviços. Mantenha o bloqueio de pedestres.
4. Confira que o relé está oculto e fora do Assist antes de instalar o pacote
   do Home Assistant. Confira que o botão também ficou fora do Assist antes
   de instalar os painéis. Releia a proteção de desligamento do HA e confirme
   que está ativa. Só libere pedestres com essas verificações concluídas,
   modo de pulso e destino conferidos e autorização do plano
   exato. O primeiro pulso na casa exige autorização específica e alguém no portão.

Uma reversão que remove um temporizador pode perder um OFF pendente.
Impeça novos pulsos na rota afetada, preserve OFF, aguarde o fim dos pedidos
e confirme o relé desligado antes de remover esse temporizador. Mantenha
disponíveis as demais rotas quando seus desligamentos estiverem preservados.
Restaure cada componente com a respectiva aprovação. Antes de aplicar o lote
inverso revisado do Node-RED, confirme que a revisão e o hash integral ainda
correspondem ao estado após a implantação. Pare se houver divergência.
Restaure o roteamento anterior dos pedidos e desabilite os nós criados mantendo
os mesmos IDs e dados, a associação aos grupos e os dois lados dos links.
Repor só as listas antigas deixa membros sem grupo ou links assimétricos.
Valide o grafo inverso, a ausência de rota ativa para pedestres, o funcionamento
da garagem, os estados dos dois relés e os serviços antes de liberar o uso.
