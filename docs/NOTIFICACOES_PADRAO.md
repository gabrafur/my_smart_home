# Padrão de notificações (celular e Home Assistant)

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
regenere com `npm --prefix nodered run flows:update-notification-hubs` e faça o
deploy. Nenhum produtor muda.

## Regra para notificações novas

Toda notificação nova ou materialmente alterada:

1. passa pelos hubs (nenhum `notify`/`persistent_notification` direto no
   Node-RED — já validado por `flows:validate`);
2. envia o texto pt-BR **e** `translations.en`, além de `severity`;
3. segue o padrão de título e corpo acima, sem emoji manual;
4. ganha teste: `test-notification-format.mjs` falha se uma `source` nova
   chegar aos hubs sem repassar `translations`.

Notificações nativas do Home Assistant (YAML: watchdog do Node-RED, saúde do
Raspberry Pi, portão, inbox do Codex) não passam pelos hubs e aplicam o mesmo
padrão à mão: marcador no título só no celular, título `Área: assunto`,
`**O que fazer:**` e rodapé `_Origem: …_` no persistente. Elas ainda são só
pt-BR; quando o primeiro morador em inglês existir, devem ganhar a versão en
pelo mesmo mapa de idiomas.

## Produtores ainda só em pt-BR

Os produtores anteriores a esta regra estão em
`NOTIFICATION_TRANSLATION_PENDING_SOURCES` (`notification-format.mjs`). O layout
padrão já vale para todos; falta escrever a versão en de cada texto. A lista só
diminui: ao traduzir um produtor, remova-o da lista. Os nós de texto têm limite
de tamanho nos testes de cada aba (JS pequeno), então textos bilíngues grandes
devem ficar num catálogo próprio no canvas, não dentro da função de decisão.

## Testes

```bash
node nodered/tools/test-notification-format.mjs
node nodered/tools/test-notification-hubs.mjs
node nodered/tools/test-notification-history.mjs
```

`TESTE` dos hubs continua terminando no dry-run, agora com o texto formatado
nas duas línguas; nenhum teste deste padrão envia push real.
