# Troca do acesso MQTT

[Português (principal)](MQTT_CREDENTIAL_ROTATION.md) · [English](MQTT_CREDENTIAL_ROTATION.en.md)

`scripts/rotate-mqtt-password.mjs` troca o usuário e a senha do MQTT e o token do
painel do Zigbee2MQTT. O acesso novo convive com o antigo até o fim, então cada
etapa pode ser desfeita. O script nunca mostra senhas nem as passa em argumentos.

É uma mudança de acesso na casa: exige plano, revisão independente e as duas
confirmações descritas no `AGENTS.md`. Não use com operação aberta do Node-RED nem
entre 1h e 6h.

## Quem usa o acesso

| Programa | Onde fica | O que a etapa faz |
| --- | --- | --- |
| Home Assistant | integração MQTT | reconfigura pela API; ele testa o acesso antes de salvar e não reinicia |
| Zigbee2MQTT | `zigbee2mqtt/configuration.yaml` | troca usuário, senha e token do painel; reinicia uma vez, e outra no fim |
| Node-RED | `nodered/flows_cred.json` | troca só a credencial do broker; reinicia uma vez; `flows.json` não muda |
| Publicadores de saúde e ponte do cofre | leem a credencial do Node-RED | nada; a ponte volta sozinha em cerca de 15 s |
| Recuperação e firmware Zigbee | leem a configuração do Zigbee2MQTT | nada |
| Sonda MQTT | usuário próprio | fica como está |

## Etapas

Execute como root na raiz do repositório. Troque `atual` e `novo` pelos nomes dos
usuários; o novo usa letras minúsculas, números e `_`.

```bash
node scripts/rotate-mqtt-password.mjs check atual novo
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs prepare atual novo
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs apply home-assistant
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs apply zigbee2mqtt
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs apply node-red
node scripts/rotate-mqtt-password.mjs status
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs finish
```

1. `check` só lê. Para se os programas usarem usuários ou senhas diferentes ou se
   faltar o arquivo do token do painel.
2. `prepare` guarda cópias em `.local-secrets/mqtt-rotation/` e cria o acesso novo
   com as mesmas permissões do antigo.
3. `apply` só termina quando o programa reconecta ao MQTT com o usuário novo. Uma
   etapa que falhou aparece em `unfinished` no `status` e pode ser repetida. Confira
   o programa antes de seguir; no Zigbee2MQTT, veja se os aparelhos respondem.
4. `status` mostra as sessões ainda abertas com o acesso antigo, mesmo as iniciadas
   antes da troca, e as conexões feitas com ele desde a última etapa.
5. `finish` espera três minutos após a última etapa e confere o acesso real dos três
   programas. No Home Assistant, abre o formulário de reconfiguração e o cancela.
   Só remove o acesso antigo se nenhuma sessão o usar, e prova que o broker o recusa.
   Por último, reinicia o Zigbee2MQTT mais uma vez. O Mosquitto deixa de entregar as
   mensagens retidas de um usuário removido, inclusive os anúncios dos dispositivos.
   Sem esse passo, o próximo reinício do Home Assistant os deixa indisponíveis. O
   Zigbee2MQTT publica de novo os que não encontra; sensores a bateria só mostram
   estado no evento seguinte. `rollback` faz o mesmo ao remover o acesso novo.

As sessões vêm do registro do Mosquitto desde que ele iniciou. O registro guarda até
30 MB. Se o começo já foi descartado, `finish` recusa com `broker_log_incomplete`, sem
supor que ninguém usa o acesso. Se um programa esquecido usou o acesso antigo,
corrija-o. Nos dois casos, refaça a conferência depois do próximo reinício normal do
Mosquitto, que o backup diário já faz e que recomeça essa contagem.

A trava de manutenção, usada em todo comando que altera algo, impede que o backup, as
atualizações e a recuperação do Zigbee ajam no meio da troca. Se `flock` sair sem
mensagem, a trava está ocupada: espere a manutenção terminar.

## Se for interrompido

Ctrl-C ou a queda do SSH só têm efeito com o serviço de volta. Depois de uma queda de
energia, um serviço pode ficar parado: repita o mesmo `apply` ou `finish`, ou use `rollback`, que
religam e esperam os serviços antes de continuar. Se `finish` ainda recusar, repita após 10 segundos. Se `prepare` parar no meio, use
`rollback`; se ele responder `rotation_not_prepared`, nada mudou e basta repetir
`prepare`.

## Voltar atrás

```bash
flock -n .daily-maintenance.lock node scripts/rotate-mqtt-password.mjs rollback
```

`rollback` funciona em qualquer ponto, até depois de `finish`, e pode ser repetido se
parar no meio. Ele devolve o acesso
antigo, restaura cada programa na ordem inversa e remove o novo. Se a troca foi
motivada por exposição, isso reativa o acesso exposto; refaça a troca depois.

Terminada a observação, apague com autorização `.local-secrets/mqtt-rotation/` e o
arquivo de senha do usuário antigo. Backups anteriores guardam o acesso antigo, que
já não funciona. Ao restaurar um deles, faça uma nova troca.

## Chave da rede Zigbee

O script não troca `network_key`. Uma chave nova cria outra rede e obriga a parear
cada aparelho de novo. Quem tem a chave ainda precisa de um rádio perto da casa.
Trate essa troca à parte, com alguém em casa e tempo para refazer os pareamentos.

## Verificação

```bash
node --test scripts/rotate-mqtt-password.test.mjs
```
