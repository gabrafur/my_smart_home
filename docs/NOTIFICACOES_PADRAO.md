# Padrão de notificações (celular e Home Assistant)

[Português (principal)](NOTIFICACOES_PADRAO.md) · [English](NOTIFICACOES_PADRAO.en.md)

Regra do proprietário (11/12/2026): notificações do celular e persistentes do
Home Assistant seguem o mesmo padrão de layout e texto, e toda notificação
existe em **português (pt-BR) e inglês (en)**. Cada destinatário recebe a versão
no seu idioma; hoje os dois moradores e o painel do Home Assistant usam pt-BR.

A implementação fica nos hubs do Node-RED
([contrato dos hubs](NODERED_NOTIFICATION_HUBS.md)): o produtor envia texto
simples e o hub aplica o layout. O formatador é uma função pura,
[`notification-format.mjs`](../nodered/tools/notification-format.mjs),
incorporada pelo gerador nos Function nodes de validação dos hubs.

## Layout

| Parte | Celular | Persistente do HA |
| --- | --- | --- |
| Título | `<marcador> Área: assunto` | `Área: assunto` (sem marcador) |
| Corpo | texto corrido, curto | mesmo texto em Markdown: seções em negrito e rodapé `_Origem: …_` |
| Horário | local (`dd/mm/aaaa, HH:MM`, America/Sao_Paulo) | idem |

Marcadores por severidade (somente no celular):

| Marcador | Severidade | Quando |
| --- | --- | --- |
| 🔴 | `critical` | algo parou ou falhou e afeta a casa |
| 🟠 | `warning` | atenção: degradação, lembrete, limite próximo |
| 🟢 | `resolved` | a condição foi resolvida (só celular; no HA o aviso é removido) |
| 🔵 | `info` | informativo, sem ação |
| 🧪 | teste | título com `TESTE` ou `test_mode` |

O título persistente não leva marcador porque o painel do HA já estiliza os
avisos e o leitor de avisos da Eva (MCP) reconhece avisos conhecidos pelo
início exato do título. Pelo mesmo motivo o prefixo `TESTE — ` é preservado.
O rodapé e as seções em negrito vêm depois do início da mensagem e não alteram
esse reconhecimento.

O hub normaliza, sem mudar o sentido: remove emoji manual do início do título
e do corpo, troca o primeiro ` - `/` — ` do título por `: `, tira ponto final
do título, põe maiúscula inicial em cada linha, fecha o corpo com pontuação e
converte horários ISO UTC (`2026-12-10T15:04:36Z`, `… UTC`) para horário local.
No persistente, `O que fazer:` e `Onde olhar:` viram parágrafo próprio em
negrito, assim como rótulos no início de parágrafo (`Ocorrência:`,
`Detectado em`, `Diagnóstico:`, `Motivo:`).

## Como escrever o texto

- **Título:** `Área: assunto`, até ~45 caracteres, frase curta sem ponto
  final. A área é o equipamento ou sistema (`Cofre`, `Raspberry Pi`,
  `Portão da garagem`, `Codex`); o assunto diz o estado (`fora do ar`,
  `travado`, `armazenamento em alerta`).
- **Corpo:** 1) o que aconteceu, com o valor que importa; 2) o efeito na casa,
  se houver; 3) `O que fazer:` com a ação concreta, quando o morador precisa
  agir. Frases completas, com acentos, sem jargão de código quando houver
  palavra comum.
- **Limite do celular:** 240 caracteres no corpo, em cada idioma, com os
  valores mais longos. O celular corta o resto. Deixe o motivo e a primeira
  ação; o texto completo fica no Home Assistant. Se um só texto não servir aos
  dois, envie também `mobile_message`.
- Não escreva emoji, marcador nem horário ISO no texto: o hub cuida disso.
- Horário em texto: prefira deixar o ISO para o hub converter; se formatar no
  produtor, use `dd/mm/aaaa, HH:MM` local.
- Nada de dados privados (nomes reais de pessoas fora dos papéis, endereços,
  coordenadas) — mesma regra da fronteira pública.

## Contrato bilíngue

Campos opcionais de `msg.notification`, aceitos pelos hubs móvel e persistente:

| Campo | Contrato |
| --- | --- |
| `severity` | `critical`, `warning`, `resolved` ou `info`; também aceita os vocabulários existentes (`high`→crítico, `medium`→atenção, `normal`/`low`→informativo, `recovery`→resolvido). Sem valor válido, o hub infere pelo título. |
| `translations.en.title` | título em inglês |
| `translations.en.message` | mensagem em inglês (obrigatória quando `translations` existe) |
| `translations["pt-BR"].mobile_message`, `translations.en.mobile_message` | texto curto só do celular, em cada idioma; sem ele, o celular usa a mensagem completa |

O texto em `msg.payload` e `notification.title` é o pt-BR. O hub gera as duas
versões (`_notification_hub_formatted["pt-BR"]` e `.en`) e o nó de envio de
cada destinatário escolhe a do seu idioma. Sem `translations.en`, a versão em
inglês reutiliza o pt-BR e o histórico registra `translation_missing: true`.
Uma tradução malformada nunca bloqueia o alerta: o hub usa o pt-BR.

Adaptadores cujo título vem de um caminho simples (`alert.title`,
`_notification_hub_shared.title`, `…payload.title`) repassam automaticamente
`translations` e `severity` do mesmo objeto; basta o produtor preenchê-los.

### Idioma de cada destinatário

O mapa fica em `NOTIFICATION_LANGUAGES` de `notification-format.mjs`:

```js
resident_primary: "pt-BR", resident_secondary: "pt-BR", persistent: "pt-BR"
```

Para um novo morador que prefira inglês, mapeie o papel lógico para `"en"`,
regenere com `npm --prefix nodered run flows:update-notification-hubs` e
`node nodered/tools/generate-native-notification-languages.mjs`. Faça o deploy
dos nós afetados e recarregue os templates do Home Assistant.

### Limite no caminho até o celular

- No monitor global, `global_observer_mobile_copy` escolhe o texto curto quando
  o completo não cabe. Também acrescenta, só no Home Assistant, a frase que
  explica a retenção do push na madrugada ou na manutenção.
- No hub, `notification_hub_mobile_fit` é a última proteção. Ele mantém a
  primeira frase do motivo e da ação, corta o resto e registra
  `NOTIFICATION_MOBILE_TRIMMED`. Esse registro indica um texto a encurtar na
  origem.

## Regra para notificações novas

Toda notificação nova ou materialmente alterada:

1. passa pelos hubs (nenhum `notify`/`persistent_notification` direto no
   Node-RED — já validado por `flows:validate`);
2. envia o texto pt-BR **e** `translations.en`, além de `severity`;
3. segue o padrão de título e corpo acima, sem emoji manual;
4. ganha teste: `test-notification-format.mjs` falha se uma `source` nova
   chegar aos hubs sem repassar `translations`.

As notificações nativas em
[`raspberry_pi_system_health.yaml`](../homeassistant/packages/raspberry_pi_system_health.yaml),
[`nodered_flow_health.yaml`](../homeassistant/packages/nodered_flow_health.yaml),
[`portao_garagem.yaml`](../homeassistant/packages/portao_garagem.yaml) e
[`codex_prompt_inbox.yaml`](../homeassistant/packages/codex_prompt_inbox.yaml)
renderizam o título e o corpo pelo papel lógico do destinatário ou pelo
idioma do painel (`persistent`). A macro
[`notification_text`](../homeassistant/custom_templates/notification_languages.jinja)
é gerada pelo mesmo mapa usado nos hubs e roda dentro do Home Assistant. O
watchdog funciona com o Node-RED indisponível. No inbox do Codex, o texto que
a pessoa enviou é preservado como conteúdo do aviso, com título, prioridade
e instruções na língua do painel.

## Catálogos dos produtores

O catálogo de pendências `NOTIFICATION_TRANSLATION_PENDING_SOURCES` está
vazio. Os produtores montam o texto em passos de apresentação, com fatos e
valores das etapas de decisão. Os testes de cada aba e o orçamento global
de Function nodes continuam valendo.

O observador preserva `alert.translations.en` e
`observer_alert.translations.en` dos produtores de domínio. Diagnósticos
operacionais que passam pelo catch levam `copy_kind` e `copy_facts` ao
catálogo visual do observador. O catálogo mantém nomes de nós, códigos de
diagnóstico e outros detalhes técnicos junto da explicação localizada. O
fallback ainda protege o envio quando uma tradução está ausente ou inválida.

O anúncio Alexa de `alarme_casa` pertence ao hub de voz. Os pedidos de
atualização de localização de `localizacao_pessoas` são comandos silenciosos
do Companion App. Anúncios de voz e comandos silenciosos ficam fora do
contrato de textos de celular e HA.

## Testes

```bash
node nodered/tools/test-notification-format.mjs
node nodered/tools/test-notification-hubs.mjs
node nodered/tools/test-notification-history.mjs
node nodered/tools/test-mobile-notification-length.mjs
```

`test-mobile-notification-length.mjs` mede o texto final de cada rota até o
celular e falha acima de 240 caracteres. Rota nova precisa de um caso ali. Os
avisos nativos do Home Assistant são medidos em
`homeassistant/tests/test_native_notice_localization.py`.

`TESTE` dos hubs continua terminando no dry-run, agora com o texto formatado
nas duas línguas; nenhum teste deste padrão envia push real.
