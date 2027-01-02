# Conta de serviço do Home Assistant

[English](home-assistant-config.en.md)

`raspberry-ha-config` faz uma lista curta de mudanças de configuração pela API do
Home Assistant, para que ninguém precise de uma sessão de administrador no
navegador nem da tela "Ações". Ele usa uma conta de serviço, compartilhada pelo
Codex e pelo Claude Code. A fonte está em `scripts/raspberry-mcp/ha-config/`.

## Comandos

Todos exigem root.

| Comando | Efeito | Quando |
| --- | --- | --- |
| `state sensor.NOME` | Lê um sensor | Diagnóstico |
| `template 'TÍTULO'` | Mostra o SHA-256 do modelo de um auxiliar de modelo | Antes e depois de uma mudança |
| `set-template 'TÍTULO' SHA_ANTERIOR ARQUIVO` | Troca o modelo, só se o atual tiver o hash informado | Só em plano aprovado |
| `reload-resources` | Recarrega os recursos dos painéis (cartões) | Só em plano aprovado |
| `reload-templates` | Recarregar **todos** os modelos Jinja personalizados, sem reiniciar o HA | Apenas em `apply` ou `rollback` de plano aprovado |
| `security-views ETAPA ROTA ANTES DEPOIS` | Conferir, inserir ou retirar três abas fixas de Segurança | Só na etapa correspondente do plano administrativo |
| `camera-dashboard ETAPA ROTA SHA` | Conferir, criar ou retirar os dois painéis de câmeras (`house-cameras-pt`, `house-cameras`); o conteúdo vem pela entrada padrão e não pode ter comando de aparelho, salvo o botão confirmado da garagem na tela cheia da câmera | Só na etapa correspondente do plano administrativo |
| `front-page ETAPA CARTAO` | Conferir ou trocar a página inicial da casa do endereço extinto `painel-casa` para `house-home-pt`, e conferir os painéis registrados e o endereço do cartão `house-usage-cards.js` que as telas pedem. Outra página escolhida pelo dono não é trocada, e a volta não restaura o endereço extinto | Só na etapa correspondente do plano administrativo |
| `enroll` | Troca a senha digitada pelo acesso guardado | Só o proprietário, no terminal |

Qualquer outro método ou caminho é recusado antes de sair do programa: nenhum
comando aciona portão, fechadura, script, MQTT ou evento.

O comando de Segurança só aceita na entrada padrão o JSON publicado das três abas iniciais de `painel-seguranca` ou `seguranca-en`. Confere os hashes das configurações completas pelo WebSocket local do Home Assistant, preserva as abas existentes com sua visibilidade e relê após salvar. Evite edições simultâneas. Confira a versão anterior em `precheck` e a nova em `check`. Reverta os painéis antes do programa.

## Regras para o agente

- `set-template` e `reload-resources` só rodam pelos scripts `apply`, `check` e
  `rollback` de um plano aprovado na
  [aprovação administrativa](admin-approval.md). Poder executá-los como root não
  é uma aprovação.
- Escreva no `reason` do plano qual IA agiu. O registro do Home Assistant mostra
  apenas a conta de serviço.
- Liste no plano quais automações e painéis usam o sensor: um modelo alterado
  pode influenciá-los.
- O script `rollback` precisa aceitar os dois modelos, o anterior e o novo,
  porque pode rodar após uma aplicação parcial.
- Nunca use nem indique a tela "Ações" do Home Assistant, nem para teste. Ela age
  na casa na hora, sem pedir confirmação.

## Acesso

O Home Assistant só deixa administradores editarem auxiliares, por isso
essa conta é administradora. Quem obtiver a credencial controla o Home Assistant.
Por isso ela fica em `/etc/raspberry-ha-config/credential.json`, legível só pelo
root, e este programa é o único que a usa. Nunca exiba, copie ou mova o arquivo.

Ao criar a conta, o proprietário escolhe administradora, somente rede local e
senha exclusiva. Depois, no terminal autenticado dele, executa
`sudo /usr/local/sbin/raspberry-ha-config enroll`. A senha é usada uma vez e não
é guardada. Um agente nunca a pede e não consegue cadastrar: sem terminal, a
resposta é `terminal_required`.

## Quando o acesso para de funcionar

O acesso guardado pode ser encerrado no Home Assistant: quando alguém remove a
sessão ou a conta, ou após 90 dias sem uso. O Home Assistant passa a responder
`invalid_grant`, e o programa mostra apenas `refused: home_assistant_400`, porque
o corpo da resposta poderia repetir o que foi enviado.

O mesmo código também aparece quando o Home Assistant recusa um modelo inválido
no `set-template`. Para distinguir, execute `state` em um sensor conhecido:

- `state` também responde `home_assistant_400`: o acesso foi encerrado. É preciso
  cadastrar de novo.
- `state` funciona: o acesso está bom. Revise o modelo.
- `not_enrolled`: não há credencial guardada.
- `home_assistant_unavailable`: o Home Assistant não respondeu. Não recadastre
  por causa disso.

O recadastro exige o proprietário no terminal: confirmar que a conta existe,
remover a credencial antiga e executar `enroll` de novo. Enquanto o arquivo
existir, a resposta é `already_enrolled`. Não repita em ciclo nem troque de conta.
Deixe o plano pronto e diga ao proprietário o que falta.

## Revogação

Trocar a senha não encerra o acesso guardado. Para encerrá-lo, o proprietário
apaga a conta de serviço no Home Assistant, o que corta as duas IAs, e depois se
remove `/etc/raspberry-ha-config`. Remover só o programa não revoga a conta.
