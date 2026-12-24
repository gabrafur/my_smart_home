# Portão de pedestres — botão manual

[Português (principal)](PORTAO_PEDESTRES_BOTAO.md) · [English](PORTAO_PEDESTRES_BOTAO.en.md)

**O ON simples fica bloqueado até a comprovação de um corte físico independente.**
A configuração do painel Casa inclui
um botão para pedir um pulso ao relé do portão de pedestres.
Ele segue o padrão do [portão da garagem](PORTAO_GARAGEM_BOTAO_PULSO.md). Nada
abre este portão sozinho: não há agenda, chegada, partida do Node-RED nem
automação que gere o pulso.

## Caminho do pedido

1. O botão Acionar, no cartão do portão, pede confirmação. O resto do cartão só
   mostra a situação do sensor de contato e não aciona.
2. `button.acionar_portao_de_pedestres` emite o evento
   `portao_garagem_pulso_solicitado` com `action: pedestrian_single`, o horário e
   o estado do relé naquele momento.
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
| Relé desligado, corte local sem comprovação para a duração configurada | bloqueado, sem pulso |
| Relé desligado, corte comprovado e sem pulso nos últimos 5 s | um pulso |
| Outro toque em menos de 5 s | bloqueado, sem publicar nada |
| Pedido com mais de 4 s, sem horário válido ou com horário futuro | ignorado, sem publicar nada |
| Evento ou origem declarada diferente do esperado | bloqueado, sem publicar nada |
| Relé `unavailable`, `unknown` ou sem estado | nenhum pulso e um aviso no HA |
| Relé já ligado em pedido válido fora do bloqueio de repetição | só `OFF` e um aviso no HA |

Os valores ficam no nó `Política: pulso 700 ms, bloqueio 5 s, validade 4 s` do
grupo `5. Portão de pedestres`: `pulse_ms` de 100 a 2.000 em passos de 100 ms, `lockout_ms` de 3.000
a 60.000 e `max_request_age_ms` de 1.000 a 10.000, sempre menor que
`lockout_ms`; assim, uma cópia do mesmo pedido nunca gera um segundo pulso. O
tópico do relé vem do binding privado `garage_gate.topics.pedestrian_command`.
Os dois tópicos de comando devem ser válidos e distintos. Os comandos saem sem `retain`
e com QoS 0.

O horário é gravado quando o HA processa o toque. A validade impede que um
atraso depois disso, na entrega do evento ou no Node-RED, abra o portão tarde.
Ela não cobre um travamento do HA antes de processar o toque.

A validade é conferida de novo na decisão. O bloqueio começa antes do `ON`, fica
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

## Permissões

- Quem acessa o painel Casa pode usar o botão, como no portão da garagem.
- A Eva não aciona o relé nem o botão: os dois são negados no código do broker
  ([luzes e ações](raspberry-mcp/reference/household-lights.md)).
- Qualquer usuário do HA com controle das entidades, ou token dele, pode apertar
  o botão ou ligar o relé pela API, sem a confirmação do cartão. Ocultar não é
  uma ACL.
- O bloqueio da Eva não alcança o Assist, o assistente de voz do HA. A exposição
  dos dois precisa ser conferida antes da implantação.

## Comprovação do desligamento local

A espera controla o intervalo entre os comandos. Uma falha no controlador,
na rede ou no relé pode impedir a abertura do contato. Quando o relé alimenta
a fechadura diretamente, perder o OFF pode deixá-la energizada. Mantenha ON
bloqueado até que um dispositivo físico independente da rede limite a
alimentação mesmo se o relé permanecer ligado.

Em ensaio autorizado, um profissional habilitado deve verificar o corte com a fechadura
isolada e uma carga de teste adequada. Use o mesmo ON simples e o mesmo caminho
de envio, sem depender de segunda mensagem. Verifique que a carga permanece
desenergizada após o corte enquanto ON persistir. Registre equipamento, firmware,
destino, duração do pulso e interrupção medida na carga. Um ensaio anterior
com comando temporizado, o valor de um temporizador ou o estado MQTT não bastam.

Só depois do ensaio o proprietário registra `command_topic`, `pulse_ms` inteiro
e `protection` igual a `independent_hardware` em
`roles.garage_gate.pedestrian_cutoff` nos vínculos privados. O exemplo público
não contém a liberação. Registros antigos de dois campos mantêm o bloqueio.
O tópico e a duração devem coincidir exatamente. O fluxo ignora alegações no
evento e mantém o OFF corretivo quando o relé já está ligado. Remova o registro
e repita o ensaio e a revisão antes de trocar equipamento, fiação, firmware,
conversor, vínculo ou tempo. O tópico sozinho não identifica trocas de equipamento.

## Desligamento de contingência no Home Assistant

`portao_pedestre_rele_preso_em_on`, no Home Assistant, envia somente `OFF`. Ela
fica fora do Node-RED porque precisa valer justamente quando ele cai no meio do
pulso.

- Com HA, MQTT e relé respondendo, o `OFF` sai em cerca de 5 s.
- Se o relé seguir ligado, há nova tentativa a cada minuto. Isso cobre `OFF`
  perdido, automações recarregadas e reinício do HA. O aviso sai uma vez, não a
  cada tentativa; um reinício do HA, ou o relé cair para indisponível e voltar
  ligado, pode repeti-lo.
- Com MQTT, Zigbee ou HA fora, não há garantia por software até o retorno.

## Testes sem efeito

O grupo `6. Testes do portão de pedestres — dry-run` percorre o caminho real até
o último gate, com estado separado. Simula o corte comprovado mesmo sem o binding privado. Nenhum efeito sai do teste. Ordem: reset, aceito, repetido em 4.999 ms,
liberado em 5.000 ms, relé indisponível, relé já ligado e pedido velho.

```bash
node nodered/tools/test-pedestrian-gate-flow.mjs
python3 -m unittest homeassistant.tests.test_native_automation_boundary
```

A fonte geradora é `nodered/tools/configure-garage-gate-flow.mjs`.

## Implantação

Mantenha a instalação bloqueada até comprovar o corte local. Submeta o plano
exato aos dois revisores protegidos e às duas confirmações do proprietário para
alto risco. Os dois resumos ao proprietário devem explicar o ON simples e a dependência
do corte físico independente. Ambos devem dizer que um pedido válido
fora do bloqueio pode enviar apenas `OFF` e um aviso se o relé já estiver ligado.
Explique que outro produtor autorizado no HA pode imitar o evento do painel.
Inclua nos dois resumos o bloqueio temporário de novos pulsos nos dois portões,
preservando `OFF`, a espera dos desligamentos e a verificação antes de liberar o uso.

A autorização do lote do Node-RED e de sua reversão cobre somente o fluxo.
Aplique os controles próprios para a Eva, vínculos, pacote e painéis conforme
a [aprovação administrativa](raspberry-mcp/reference/admin-approval.md).

1. Confira o bloqueio da Eva e os vínculos privados dos dois relés. Verifique
   no Zigbee2MQTT qual dispositivo recebe cada tópico. O Node-RED lê os vínculos
   ao iniciar. Se estiverem desatualizados, interrompa a implantação.
2. Preserve a versão ativa e valide a reversão. Pelo procedimento aprovado,
   impeça novos pulsos de todas as origens, mantendo os desligamentos habilitados.
   Aguarde o fim de qualquer pulso e confirme que não há desligamento pendente
   e que ambos os relés estão desligados por leitura atual. Se faltar essa
   proteção ou a leitura for incerta, pare.
3. Aplique somente o lote revisado do Node-RED. Releia a versão, os nós, o
   estado dos relés e a saúde dos serviços. Mantenha o bloqueio de pedestres.
4. Confira que o relé está oculto e fora do Assist antes de instalar o pacote
   do Home Assistant. Confira que o botão também ficou fora do Assist antes
   de instalar os painéis. Releia a proteção de desligamento do HA e confirme
   que está ativa. Só libere pedestres com essas verificações concluídas,
   comprovação do corte local para a instalação atual e autorização do plano
   exato. O primeiro pulso na casa exige autorização específica e alguém no portão.

Para reverter, bloqueie novos pulsos, aguarde e confirme os desligamentos como
no passo 2. Mantenha os novos pulsos bloqueados durante a reversão.
Restaure cada componente com a respectiva aprovação. Antes de aplicar o lote
inverso revisado do Node-RED, confirme que a revisão e o hash integral ainda
correspondem ao estado após a implantação. Pare se houver divergência.
Restaure o roteamento anterior dos pedidos e desabilite os nós criados mantendo
os mesmos IDs e dados, a associação aos grupos e os dois lados dos links.
Repor só as listas antigas deixa membros sem grupo ou links assimétricos.
Valide o grafo inverso, a ausência de rota ativa para pedestres, o funcionamento
da garagem, os estados dos dois relés e os serviços antes de liberar o uso.
