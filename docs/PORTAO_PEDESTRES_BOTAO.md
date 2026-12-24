# Portão de pedestres — botão manual

[Português (principal)](PORTAO_PEDESTRES_BOTAO.md) · [English](PORTAO_PEDESTRES_BOTAO.en.md)

O painel Casa tem um botão que pede um pulso ao relé do portão de pedestres.
Ele segue o padrão do [portão da garagem](PORTAO_GARAGEM_BOTAO_PULSO.md). Nada
abre este portão sozinho: não há agenda, chegada, partida do Node-RED nem
automação que gere o pulso.

## Caminho do pedido

1. O botão Acionar, no cartão do portão, pede confirmação. O resto do cartão só
   mostra a situação do sensor de contato e não aciona.
2. `button.acionar_portao_de_pedestres` emite o evento
   `portao_garagem_pulso_solicitado` com `action: pedestrian_single`, o horário e
   o estado do relé naquele momento.
3. A aba `garagem` do Node-RED decide e, se aceitar, publica
   `ON → 700 ms → OFF` uma única vez. Não existe retry de `ON`.

O evento é o mesmo da garagem, com outra ação. Um fluxo sem o grupo de
pedestres trata a ação como desconhecida e não move portão nenhum. A entrada do
evento, a saída MQTT, a espera e o adaptador de `OFF` são os nós que já serviam
a garagem; o adaptador escolhe o tópico pelo relé do pedido e, sem o tópico de
pedestres, falha fechado.

## Decisões

| Situação no toque | Resultado |
|---|---|
| Relé desligado, sem pulso nos últimos 5 s | um pulso |
| Outro toque em menos de 5 s | bloqueado, sem publicar nada |
| Pedido com mais de 4 s, sem horário válido ou com horário futuro | ignorado, sem publicar nada |
| Pedido que não veio do botão do painel | bloqueado, sem publicar nada |
| Relé `unavailable`, `unknown` ou sem estado | nenhum pulso e um aviso no HA |
| Relé já ligado | só `OFF` e um aviso no HA |

Os valores ficam no nó `Política: pulso 700 ms, bloqueio 5 s, validade 4 s` do
grupo `5. Portão de pedestres`: `pulse_ms` de 100 a 2.000, `lockout_ms` de 3.000
a 60.000 e `max_request_age_ms` de 1.000 a 10.000, sempre menor que
`lockout_ms`; assim, uma cópia do mesmo pedido nunca gera um segundo pulso. O
tópico do relé vem do binding privado `garage_gate.topics.pedestrian_command`.
Valor inválido ou binding ausente recusa o pedido. Os comandos saem sem `retain`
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
o do comando, não o da fechadura: não há sensor que mostre se o portão abriu.

## Permissões

- Quem acessa o painel Casa pode usar o botão, como no portão da garagem.
- A Eva não aciona o relé nem o botão: os dois são negados no código do broker
  ([luzes e ações](raspberry-mcp/reference/household-lights.md)).
- Qualquer usuário do HA com controle das entidades, ou token dele, pode apertar
  o botão ou ligar o relé pela API, sem a confirmação do cartão. Ocultar não é
  uma ACL.
- O bloqueio da Eva não alcança o Assist, o assistente de voz do HA. A exposição
  dos dois precisa ser conferida antes da implantação.

## Proteção independente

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
o último gate, com estado separado, mesmo sem o binding privado. Ordem: reset, aceito, repetido em 4.999 ms,
liberado em 5.000 ms, relé indisponível, relé já ligado e pedido velho.

```bash
node nodered/tools/test-pedestrian-gate-flow.mjs
python3 -m unittest homeassistant.tests.test_native_automation_boundary
```

A fonte geradora é `nodered/tools/configure-garage-gate-flow.mjs`.

## Implantação

Ordem obrigatória: bloqueio da Eva, binding privado, fluxo do Node-RED, package do
Home Assistant e, por último, painéis. Assim o botão nunca existe antes do
bloqueio. O Node-RED só lê o binding novo ao iniciar; sem ele, nada é publicado.

Antes do package do Home Assistant, confirme em Configurações que o relé está
oculto e que ele não está exposto ao Assist. Assim que o package criar o botão,
antes dos painéis, confirme que o botão também não está exposto.

Antes do primeiro pulso, confirme no Zigbee2MQTT que o nome do relé é o do
binding. A largura de 700 ms e a reação da fechadura só se confirmam com
alguém no portão e autorização específica.

Para voltar: tire o botão dos painéis e o package, e restaure os três nós
alterados da garagem por um lote inverso. Os nós de pedestres ficam sem entrada.
