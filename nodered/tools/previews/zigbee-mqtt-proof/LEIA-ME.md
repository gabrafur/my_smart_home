# Prévia integrada do monitor da ponte Zigbee

[Português (principal)](LEIA-ME.md) · [English](LEIA-ME.en.md)

O canvas exercita o caminho do incidente da ponte no Node-RED 5.0.9. Dois nós
MQTT In nativos recebem o estado e a resposta de saúde no Mosquitto 2.1.4.
O nó Status nativo informa troca de sessão. O último nó registra os avisos
como `simulated: true` e `dispatched: false`.

## Como a prova funciona

- O teste usa MQTT 3.1.1, sessão limpa e QoS 1, como o fluxo atual. O mesmo
  JSON `{"state":"online"}`, publicado para retenção, chega com
  `msg.retain === false` a uma assinatura ativa. A cópia que o broker entrega
  depois de reassinar chega com `msg.retain === true`.
- Só o publicador `bridge` pode escrever os dois tópicos de evidência na ACL
  isolada. Um cliente com outro usuário tentou responder com o identificador
  certo. O Mosquitto não encaminhou o pacote ao fluxo.
- O estado nativo da ponte fornece só `state`. O fluxo usa um pacote vivo
  como candidato. Para comprovar frescor, a resposta `health_check` precisa
  vir da origem autorizada, na mesma sessão, com `retain: false`, resultado
  positivo e o identificador único do desafio dentro de 5 s. O fluxo exige
  uma prova no início e outra após 60 s. Troca de sessão ou novo `offline`
  cancela a confirmação. Retorno sem prova conserva o incidente.
- A resposta atesta que o processo Zigbee2MQTT responde pelo MQTT. O endpoint
  não consulta o rádio. O emulador usa o formato de resposta do Zigbee2MQTT
  2.14.4. A prova de autoria foi verificada para a ACL do laboratório. Antes
  de habilitar esse ramo residencial, é necessário comprovar autoria exclusiva
  nos tópicos usados, ou fornecer uma prova autenticada na origem.

## Replays

O controle sintético usa duas variantes de entrega MQTT para o retorno da
ponte. A variante viva e com provas válidas fecha o incidente. A variante
retida continua aberta. Os valores de `retain` vêm do broker de teste.

O cenário de perda de coleta mantém o incidente aberto quando o retorno é
ambíguo e fecha como observação restabelecida na variante comprovada. O
conjunto também cobre ACL, prazo, nonce, nova sessão, proteção de manutenção,
reclassificação e deduplicação do lembrete.

## Arquivos e execução

- O [gerador](montar.cjs) escreve o JSON do canvas na saída padrão.
- O [replay](testar.cjs) roda o canvas no Node-RED e conduz os cenários com MQTT real.
  O relógio da política avança no teste para verificar os limites sem dormir
  por 60 s ou 24 h. O estado existe apenas na instância descartável.
- O [executor](executar.sh) usa as imagens locais. O Mosquitto tem `--network none`;
  o Node-RED compartilha somente o loopback desse namespace. O script não
  monta diretórios de produção, gera credenciais efêmeras de teste e remove
  as duas instâncias no encerramento. A saída contém um resultado JSON por
  linha.

Execute a partir da raiz do repositório.

```bash
scripts/run-resource-safe.sh bash nodered/tools/previews/zigbee-mqtt-proof/executar.sh
```
