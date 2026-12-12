# Cofre do Raspberry (Bitwarden pelo ChatGPT, pelos Dots e pelo Claude)

[Português (principal)](vault.md) · [English](vault.en.md)

O broker do cofre deixa um cliente online (ChatGPT, Dots e, pelo mesmo plugin, Codex; e o
Claude no app, na web, no celular e no Claude Code, por um conector próprio) pedir em linguagem natural um login, uma alteração num serviço, uma rotação de senha,
um item novo, uma chave SSH ou uma organização de pastas, com o PC desligado. O cofre
continua sendo o Bitwarden atual do proprietário: o Raspberry roda o cliente oficial
`bw` com uma sessão só em memória, sem copiar nem migrar o cofre.

```
Dot / ChatGPT ──> plugin "Raspberry: cofre" ──> túnel OpenAI (saída do Raspberry)
   ──> raspberry-vault-tunnel (usuário próprio) ──> mcp_stdio.py ──> broker.sock
   ──> raspberry-vault-broker (sessão bw em memória, Chromium sem interface, sem LAN)
Claude ──> conector "Raspberry: cofre" ──> Tailscale Funnel 443 /cofre ──> raspberry-vault-edge
   (OAuth próprio: senha + código do autenticador) ──> mcp_stdio.py ──> broker.sock
```

Fontes: `scripts/raspberry-vault/` ([broker](../../scripts/raspberry-vault/vault_broker.py)). Testes:
`node --test scripts/raspberry-vault.test.mjs` (unitários, `bw` simulado) e, com
Chromium, `VAULT_E2E=1 python3 -B -m unittest discover -s scripts/raspberry-vault/tests`.

## Por que não o MCP oficial do Bitwarden

O [`@bitwarden/mcp-server`](https://github.com/bitwarden/mcp-server) é só local (stdio),
o próprio README proíbe expô-lo em rede, exige Node 22 e não lista itens SSH. Além disso,
a ferramenta `get` entrega a senha ao modelo. Aqui o cliente remoto nunca recebe senha,
TOTP, chave privada ou cookie: o broker preenche o campo direto do cofre no navegador
do Raspberry.

## Separação de permissões

- Túnel, plugin, usuário (`raspberry-vault-tunnel`) e serviço separados do MCP residencial.
  O plugin "Raspberry: projetos e serviços" não ganha nenhuma ferramenta do cofre, e o
  cofre não alcança Home Assistant, Node-RED, MQTT, Docker nem tarefas Codex.
- `broker.sock` (0660, grupo `raspberry-vault-client`) e `admin.sock` aceitam somente os
  UIDs configurados (`SO_PEERCRED`). O desbloqueio só existe no `admin.sock`, para o
  proprietário e root.
- O serviço tem `IPAddressDeny` para loopback, LAN, tailnet (100.64/10), link-local e
  multicast. O navegador também recusa esses destinos e esquemas que não sejam `https`.
  Testado em 03/12/2026: LAN e loopback bloqueados, internet pública acessível.
- O Claude usa um edge só do cofre (`raspberry-vault-edge`, usuário, porta 8767, caminho
  `/cofre` no Funnel e login próprios). O edge residencial do Claude continua limitado às 11 ferramentas de
  leitura e não ganha nenhuma ferramenta do cofre. Veja [Claude](#claude).

## Ferramentas

| Grupo | Ferramentas |
| --- | --- |
| Estado e busca (só metadados) | `vault_status`, `vault_search`, `vault_folder_list` |
| Trava | `vault_lock` (só quando o proprietário pede; não existe ferramenta de destravar) |
| Itens | `vault_login_create` (senha gerada no broker), `vault_item_update` (preserva o resto), `vault_ssh_key_create` (devolve só a pública e a impressão digital) |
| Pastas | `vault_folder_ensure`, `vault_folder_rename`, `vault_folder_delete`, `vault_organize_preview`, `vault_organize_apply` |
| Rotação | `vault_rotation_start`, `_status`, `_mark_changed`, `_commit`, `_abort` |
| Navegador do Raspberry | `browser_open`, `browser_snapshot`, `browser_navigate`, `browser_click`, `browser_type`, `browser_press`, `browser_fill_credential`, `browser_close` |

Para apagar uma pasta pessoal, use o ID e o nome exato de uma entrada em
`vault_folder_list.entries` como `folder_id` e `expected_name` em `vault_folder_delete`.
A chamada padrão faz uma prévia. Com `dry_run=false`, o broker apaga a pasta e
confere sua ausência após sincronizar. Os itens da pasta passam a ficar sem pasta.
Se a verificação falhar, `folder_delete_unconfirmed` indica que é preciso consultar
a lista novamente. A exclusão de itens continua indisponível no MCP.

### Itens sem pasta

Use `vault_search({"folder_state":"unfiled"})` para listar os itens ativos com
`folderId` ausente ou nulo. O filtro opcional `type` aceita `login`, `secure_note`,
`card`, `identity`, `ssh_key`, `bank_account`, `drivers_license`, `passport` e `other`. O argumento `folder` procura o nome literal
e devolve `folder_not_found` quando a pasta não existe.

A primeira chamada sincroniza e lê o catálogo completo. Cada item contém apenas
`id`, `name` e `type`. O resultado traz o total exato em `count`, o instante UTC
em `observed_at` e até 25 itens ordenados por nome e ID. `complete: true` indica
cobertura integral do recorte. Enquanto houver `next_cursor`, envie esse valor
como `cursor` para continuar a mesma observação. O broker mantém em memória até
16 observações paginadas por até 15 minutos. Em caso de `cursor_expired`, recomece
pelos filtros. Falhas retornam código de erro e `complete: false`, sem total ou itens.

### Regras que o broker impõe

- **Conta e destino:** `browser_open` exige que o host da URL pertença ao item e aceita
  `expected_username`. Busca com duas contas iguais devolve as duas; o cliente pergunta.
- **Preenchimento:** só em campo `input` da página principal, em `https`, com o host do
  item ou de um provedor listado no campo personalizado `vault_broker_allowed_hosts` do
  item (por exemplo, um domínio de login único legítimo). Senha só em campo do tipo
  `password`; `browser_type` recusa campos de senha.
- **Retorno:** o texto da página volta ao cliente sem valores de campos de senha e com
  qualquer segredo usado na sessão substituído por `[redacted]`.
- **MFA:** o broker não lê OTP. O cliente pede o código ao proprietário e o digita com
  `browser_type` na mesma sessão, que fica aberta 10 min sem uso (máximo 30 min).
  CAPTCHA não é resolvido: o cliente informa e a tarefa para.
- **Sessão do Dot x Raspberry:** o login acontece no Chromium do Raspberry. Uma aba já
  aberta no computador do Dot não fica autenticada; a tarefa recomeça pelo `browser_open`.

### Mudança de pasta pessoal

A prévia fixa a revisão de cada item e a identidade das pastas existentes pelo caminho
completo, incluindo barras e acentos. Ela informa as pastas a criar e vale por 15 minutos.
O apply consome o plano uma vez. Uma pasta existente que desaparece ou é substituída
exige nova prévia. Um item cuja revisão mudou fica como `changed_since_preview`.

O broker envia o item completo com o novo `folderId` pela entrada padrão de `bw edit item`.
Uma falha do CLI pode ocorrer após a gravação. O broker força uma sincronização e compara
a releitura com o item esperado, campo por campo, salvo a revisão gerada pelo servidor.
`moved` e `updated: true` indicam mudança verificada. Um `write_error` junto desse resultado
explica a falha do CLI recuperada por releitura. O mesmo destino dispensa escrita.

Em caso de falha parcial, leia `ok: false` e `details.results`. Cada linha identifica o
item e o estado observado. `original_state_verified` indica que a releitura ainda encontrou
o conteúdo original. `verification_mismatch` indica divergência e `unconfirmed` indica que
a sincronização ou releitura falhou. Os itens seguintes ficam como `not_attempted`.
Revise o estado sincronizado antes de aprovar outra prévia.

### Rotação segura

1. `vault_rotation_start` gera a senha e grava no item um campo oculto `rotation_pending`
   antes de tocar no serviço. Se a gravação falhar, o serviço não é alterado.
2. O cliente faz login (`browser_open` com o `rotation_id`), preenche `password` e
   `new_password` no formulário e chama `vault_rotation_mark_changed`.
3. Abre uma sessão nova com `credential_set=pending` e confirma o login.
4. `vault_rotation_commit` promove a senha (o Bitwarden guarda a anterior no histórico).
   Se essa gravação falhar, o estado vira `commit_failed_pending_preserved`: a senha nova
   continua no campo pendente do cofre e o commit pode ser repetido.

Repetir o mesmo pedido (mesmo `request_id`) devolve a mesma rotação, sem gerar outra
senha. O registro (`/var/lib/raspberry-vault/ledger.json`) guarda só estados e IDs.

## Ativação (ações do proprietário)

O broker já está instalado e ativo; falta o seu login e o túnel/plugin.

1. Login único do broker no Bitwarden (terminal do Raspberry, por SSH):

   ```sh
   raspberry-vault login
   ```

   É o `bw login` interativo. Pode pedir a verificação de novo dispositivo.

2. Desbloquear:

   ```sh
   raspberry-vault unlock
   raspberry-vault status
   ```

3. Criar o túnel do cofre em <https://platform.openai.com/settings/organization/tunnels>
   (nome sugerido `raspberry-vault`) e uma chave de runtime com Tunnels Read + Use.
   Gravar a chave sem passar pelo chat (cole e tecle Ctrl-D):

   ```sh
   sudo install -o root -g root -m 0600 /dev/stdin /etc/raspberry-vault-tunnel/runtime-key
   ```

   Depois copie [`tunnel-config.example.yaml`](../../scripts/raspberry-vault/tunnel-config.example.yaml)
   para `/etc/raspberry-vault-tunnel/config.yaml` (root:raspberry-vault-tunnel, 0640),
   troque `TUNNEL_ID` e ligue:

   ```sh
   sudo systemctl enable --now raspberry-vault-tunnel.service
   ```

4. No ChatGPT: Plugins → adicionar servidor MCP personalizado → túnel `raspberry-vault`,
   autenticação Nenhuma, nome "Raspberry: cofre". Deixe a confirmação antes de escrita
   ligada. Os plugins da conta valem para ChatGPT e Dots.

## Claude

O Claude só aceita conectores remotos por HTTPS público na porta 443 com OAuth (o túnel da OpenAI
não tem endereço público; uma URL com `:8443` dá "Não houve resposta desta URL"), então o cofre
ganhou um edge próprio, separado do edge residencial ([conector remoto](remote-connector.md)):

- [`vault_edge.py`](../../scripts/raspberry-vault/vault_edge.py) reaproveita o código OAuth do
  edge residencial (PKCE, senha + TOTP, limites e bloqueio após erros), instalado como
  `edge_base.py`, mas com estado em `/var/lib/raspberry-vault-edge`, porta 127.0.0.1:8767,
  usuário `raspberry-vault-edge` e o caminho `/cofre` da porta 443 do Funnel, que continua
  servindo o edge residencial em `/`. O Funnel tira o prefixo montado e acrescenta o resto ao
  destino, por isso o instalador monta `/cofre` e também os três endereços de descoberta do OAuth
  com `/cofre` inserido (`/.well-known/oauth-protected-resource/cofre`,
  `/.well-known/oauth-authorization-server/cofre` e `/.well-known/openid-configuration/cofre`);
  o edge reescreve o formulário de autorização para `/cofre/authorize`. Os pedidos MCP vão direto ao
  `mcp_stdio.py` e ao `broker.sock`, com as mesmas ferramentas do plugin do ChatGPT;
  nenhuma destrava o cofre nem devolve senha, TOTP ou chave privada.
- O login é próprio: senha e código do autenticador diferentes dos do edge residencial.
  Trocar a senha (`set-owner`) ou `revoke-all` derruba todos os tokens do Claude.
- O serviço só fala com loopback (`IPAddressDeny=any`, `IPAddressAllow=localhost`) e não lê o
  estado do broker, do edge residencial nem o repositório.

Ativação (proprietário, uma vez):

1. No terminal do Raspberry: `sudo raspberry-vault-edge set-owner`. Escolha uma senha de pelo
   menos 16 caracteres e adicione ao app autenticador o código mostrado (uma vez só).
2. `sudo python3 -I -S -B scripts/raspberry-vault/install.py edge-enable`: grava o endereço,
   liga o serviço e monta `/cofre` no Funnel.
3. No Claude: Configurações → Conectores → Adicionar conector personalizado, nome
   "Raspberry: cofre", URL `https://<nome do Raspberry na tailnet>/cofre/mcp`, método OAuth com registro automático
   (DCR) e sem cabeçalho extra. Autorize com a
   senha e o código do autenticador. O conector vale no app, na web, no celular e no Claude Code.

Desligar só o Claude: `sudo python3 -I -S -B scripts/raspberry-vault/install.py edge-disable`
(desmonta só os caminhos do cofre no Funnel e para o serviço). Esquecer os clientes: `sudo raspberry-vault-edge revoke-all`.

## Sempre destravado, trava sob pedido

O cofre fica destravado para o Raspberry o tempo todo; só trava quando o proprietário pede.

- A senha mestra nunca é gravada. Depois de `raspberry-vault unlock`, o broker guarda só a
  chave de sessão do Bitwarden em `/var/lib/raspberry-vault/session.key` (dono
  `raspberry-vault`, modo 0600) e a recupera ao reiniciar o serviço ou o Raspberry.
- Não há bloqueio por tempo: `/etc/raspberry-vault/broker.json` traz
  `idle_lock_seconds: 0`, `max_session_seconds: 0` e `persist_session: true`; o instalador
  reaplica essa política a cada `upgrade`.
- **Pausa (trava reversível):** a sessão continua guardada, mas o broker recusa os pedidos com
  `vault_locked` e o navegador do Raspberry é fechado. Vem de três lugares, e o estado diz de
  qual (`locked_by`):
  - Eva/ChatGPT: "trave o cofre" → ferramenta `vault_lock` (`chatgpt`). A Eva não destrava;
  - Claude: o mesmo pedido e a mesma ferramenta (`claude`). O broker identifica o Claude pelo
    UID do edge (`claude_uids` em `broker.json`), nunca por um argumento do pedido;
  - Home Assistant: botões "Travar cofre de senhas" e "Destravar cofre de senhas"
    (`button.raspberry_vault_lock`/`button.raspberry_vault_unlock`, `home_assistant`);
  - terminal: `raspberry-vault pause` e `raspberry-vault resume` (`owner`).
- **Trava completa:** `raspberry-vault lock` apaga a chave guardada e roda `bw lock`. A partir
  daí só `raspberry-vault unlock`, com a senha mestra, reabre; o botão do Home Assistant não basta.
- Os botões do Home Assistant publicam `lock`/`unlock` (sem retain) no tópico MQTT
  nodered/infrastructure/vault/command. `raspberry-vault-ha-bridge.service` (usuário 1001,
  grupo docker, só socket Unix) assina esse tópico pelo contêiner `nodered`, chama `pause` ou
  `resume` no `admin.sock` com `by=home_assistant`, aceita no máximo um comando a cada 5 s e
  republica o estado em seguida.

## Chave SSH e token do GitHub do próprio Raspberry

A chave SSH do Raspberry (`~/.ssh/id_ed25519`, usada para o GitHub e para o PC) e o token do
`gh` ficam no cofre, e as ferramentas do dono os buscam lá a cada uso.

- **git e ssh:** `/usr/local/bin/raspberry-vault-ssh` pede a chave ao broker, entrega-a por pipe
  a um `ssh-agent` descartável e conecta por ele; o agente termina com a conexão e a chave não
  toca o disco. Usam o wrapper o `core.sshCommand` do checkout (com `ssh.variant=ssh`),
  `scripts/git-backup.sh`, `scripts/git-publication-evidence.py`,
  `scripts/promote-kia-uvo-candidate.mjs` e `scripts/validate-on-pc.sh`.
- **gh:** `/usr/local/bin/gh` vem antes de `/usr/bin/gh` no PATH e põe o token do cofre em
  `GH_TOKEN` só daquele processo. Um `GH_TOKEN` já definido é respeitado.
- **Quem pode ler:** só o uid do dono, pelo `admin.sock`, e só os itens que o root fixou em
  `/etc/raspberry-vault/broker.json` (`local_secrets`, nomes `github-ssh` e `github-pat`). O
  frontend MCP, a Eva e o ChatGPT não têm esse verbo. Com o cofre pausado ou travado, a leitura
  é recusada.
- **Transição:** enquanto os arquivos antigos existirem, o wrapper avisa e usa
  `~/.ssh/id_ed25519` ou o `hosts.yml` do `gh` quando o cofre não responde. Depois que eles
  forem apagados, o push e o `gh` dependem do cofre destravado; o cofre continua destravado
  depois de reinícios.
- **Importar e fixar** (cofre destravado):

  ```sh
  raspberry-vault import-ssh-key "Raspberry: SSH GitHub e PC" Raspberry < ~/.ssh/id_ed25519
  raspberry-vault import-token "Raspberry: token do gh" USUARIO https://github.com Raspberry
  sudo python3 -I -S -B scripts/raspberry-vault/install.py local-secrets github-ssh=ID github-pat=ID
  ```

  A importação responde só metadados (chave pública e impressão digital) e não duplica item
  com o mesmo nome e pasta.
- **Fora desta migração:** a chave SSH de desligamento do PC usada pelo Home Assistant e a
  cópia da chave montada nos contêineres `docs-review-scheduler` e `kia-uvo-codex-merge`
  (`WEEKLY_DOCS_REVIEW_SSH_KEY`) são lidas por processos sem acesso ao broker; continuam em
  arquivo até haver um caminho próprio para eles.

## Monitoramento e notificações

A aba Node-RED `monitoramento_cofre` acompanha o cofre e avisa pelos mesmos hubs dos
outros monitores de infraestrutura: celular principal e aviso persistente no Home
Assistant, removido quando a condição se resolve.

- **Fonte:** `scripts/raspberry-vault/health-publisher.mjs`, executado a cada minuto pelo
  cron do usuário (instalado com `scripts/raspberry-vault/install-health-publisher-cron.sh`).
  O script lê `systemctl` e o verbo `status` do `admin.sock` e publica, retained, no tópico
  MQTT nodered/infrastructure/vault/host-health. O relatório tem só fatos: estado das três
  unidades (broker, túnel do ChatGPT e edge do Claude), cofre `unlocked`/`locked`/`session_expired`/`unauthenticated` e contagem de
  rotações. Nenhum item, conta, URL ou segredo chega ao Node-RED.
- **Avisos:**

  | Condição | Quando avisa | Retorno |
  | --- | --- | --- |
  | Serviço do cofre parado | 120 s confirmados | 60 s estável |
  | Túnel do cofre parado (só quando habilitado) | 120 s confirmados | 60 s estável |
  | Conector do cofre no Claude parado (só quando habilitado) | 120 s confirmados | 60 s estável |
  | Publicador sem atualizar | relatório com mais de 180 s, mais 120 s | 60 s estável |
  | Rotação que não salvou a senha nova | na hora, e de novo se a contagem subir | na hora |
  | Cofre travado depois de ter sido destravado | na hora, e de novo se o motivo mudar | destrave avisa no celular |

  O bloqueio só avisa depois do primeiro destrave visto pelo monitor; um cofre que
  nunca foi destravado não gera aviso. O aviso diz quem travou (Home Assistant, Eva, Claude ou
  terminal) e como desfazer: pausa volta pelo botão "Destravar cofre de senhas"; trava
  completa, ou reinício sem sessão guardada, só com `raspberry-vault unlock`. O aviso de
  destrave serve também de alerta: se não foi você, use "Travar cofre de senhas" ou
  `raspberry-vault lock`. Incidentes abertos repetem o aviso a cada 24 h, exceto
  o bloqueio, que fica só no aviso persistente.
- **Estado no Home Assistant:** `sensor.raspberry_vault_state` (diagnóstico), com
  `unlocked`, `locked`, `session_expired`, `unauthenticated`, `broker_down` ou `stale`, e o
  atributos `locked_by`, `tunnel` e `claude_edge`. Os dois botões ficam na categoria de configuração do mesmo dispositivo.
- **Tempos e testes:** os quatro tempos ficam no grupo de política da aba (limites
  validados). O grupo TESTE percorre falha, bloqueio, destrave e retorno até o terminal
  dry-run, sem enviar nada; `nodered/tools/test-vault-monitor-flow.mjs` cobre o mesmo
  roteiro. Gerador: `npm --prefix nodered run flows:update-vault-monitor`.

## Atualização noturna

A etapa `raspberry-vault` da aba `atualizacoes_diarias` roda às 05:45 e mantém o Node privado
e o `@bitwarden/cli` do broker atualizados, sem passar pelo `apt` nem pelo `npm` global.

- O Node-RED pede a etapa pela ponte comum (`/opt/request-host-update-stage.sh raspberry-vault`);
  o worker do cron (`scripts/install-daily-update-nodered-bridge.sh`) roda
  `scripts/run-daily-host-update.sh raspberry-vault`, que espera memória livre e chama
  `sudo -n /usr/local/sbin/smart-home-raspberry-vault-upgrade`, cópia instalada pelo
  `install.py` de [`update-root.py`](../../scripts/raspberry-vault/update-root.py).
- O helper só aceita versões publicadas há pelo menos 7 dias e nunca volta versão: Node 22
  pelo índice oficial do nodejs.org, conferido pelo `SHASUMS256.txt`; `@bitwarden/cli` estável
  do registro npm, instalado como `nobody` com `--ignore-scripts`. O CLI aplica pisos
  revisados para as dependências com avisos de segurança e reconstrói a mesma versão se
  a árvore ativa não passar nessa verificação. Cada chamada do `bw` resolve `cli-current`
  para uma árvore versionada e usa essa árvore até terminar. A troca do link é atômica
  e mantém disponíveis as árvores anteriores. O helper exige que o CLI responda com a versão
  esperada e o mesmo estado de bloqueio. Em caso de falha, restaura o link anterior e
  confirma o estado. A atualização do Node mantém a reversão em `.node.prev`.
- O resultado traz só versões e códigos (`vault`, `node_from`, `node_to`, `cli_from`, `cli_to`,
  `check`, `rollback`, `reason`). Versão atual é silenciosa; falha avisa pelo observador
  global, dizendo se a volta foi conferida. O grupo TESTE (T1–T3 e reset) vai até o dry-run;
  `nodered/tools/test-vault-update-flow.mjs` e `scripts/raspberry-vault/tests/test_update_root.py`
  cobrem o mesmo roteiro.

## Desativar

```sh
sudo systemctl disable --now raspberry-vault-tunnel.service   # tira do ChatGPT/Dots
sudo python3 -I -S -B scripts/raspberry-vault/install.py edge-disable   # tira do Claude
raspberry-vault lock                                          # apaga a sessão guardada
raspberry-vault logout                                        # remove o login do Raspberry
sudo systemctl disable --now raspberry-vault-broker.service
sh scripts/raspberry-vault/install-health-publisher-cron.sh --remove   # para o monitor
```

Sem o publicador, a aba avisa "Monitor do cofre sem atualização"; para desligar o
monitoramento também, desative a aba `monitoramento_cofre` no editor do Node-RED.

Remover tudo: `sudo python3 -I -S -B scripts/raspberry-vault/install.py rollback`
(mantém `/var/lib/raspberry-vault` e as contas de serviço; desmonta `/cofre` do Funnel). Desative também o
plugin no ChatGPT e o conector no Claude.

## Pedidos do dia a dia

- "Entre no serviço X com a conta Y e desative a newsletter."
- "Rotacione a senha da conta Y no serviço X; ele aceita só letras e números, até 20."
- "Gere uma senha para um novo login do roteador de testes e salve na pasta Infra."
- "Gere um par de chaves SSH para o projeto X e salve no Bitwarden; me mostre a pública."
- "Organize os itens do provedor Z em Infra e os de banco em Pessoal; me mostre só os duvidosos."
- "O cofre está desbloqueado? Até quando?"

## Estado em 03/12/2026

Instalado e verificado no Raspberry: Node 22.23.5 oficial (SHA-256 conferido),
`@bitwarden/cli` 2026.11.1 (lock em `scripts/raspberry-vault/cli-lock/`), broker ativo,
frontend MCP alcançando o broker como usuário do túnel e Chromium operando dentro do
mesmo sandbox. Testados com `bw` simulado e serviço local: cofre bloqueado e expirado,
conta ambígua, destino errado, LAN bloqueada, login e alteração reversível com leitura,
rotação com falha de gravação depois da troca e recuperação, MFA com código repassado,
criação sem duplicata, organização com prévia e SSH com par conferido.

Dot com o PC desligado, comprovado em 04/12/2026 pelo plugin residencial, que usa o mesmo
tipo de túnel: o PC saiu da tailnet às 23:55 UTC; o Dot informou ter chamado
`service_versions` às 00:31:52 UTC, e o Raspberry registrou essa única chamada pelo túnel às
00:31:53 UTC, com sucesso e o PC ainda offline.

Monitoramento ligado em 05/12/2026: publicador no cron, aba `monitoramento_cofre`
implantada (nodes-only) e sensor no Home Assistant, partindo do cofre bloqueado.

Cofre real testado em 05/12/2026 com itens e pastas "ZZ Teste Cofre Raspberry", removidos
depois pelo verbo administrativo `purge_test_items`. No mesmo dia o cofre passou a ficar
destravado com sessão guardada, ganhou trava pela Eva e pelos botões do Home Assistant, e a
etapa noturna `raspberry-vault` entrou em `atualizacoes_diarias`.

Ainda em 05/12/2026 a chave SSH e o token do `gh` do Raspberry foram importados para a pasta
"Raspberry" do cofre (impressão digital conferida, leitura de volta igual) e fixados pelo root;
`git ls-remote` e `gh api user` funcionaram lendo do cofre sem enxergar os arquivos antigos. Os
botões do Home Assistant travaram e destravaram o cofre de ponta a ponta. Os arquivos antigos
continuam no disco como reserva até o proprietário autorizar a remoção.

À noite de 05/12/2026 o cofre chegou ao ChatGPT e ao Claude. O túnel `raspberry-vault-tunnel`
subiu com a chave de runtime gravada pelo proprietário (root, 0600) e o plugin "Raspberry: cofre"
(conexão por túnel, sem autenticação) respondeu a uma busca só de nomes e pastas. O edge do Claude
entrou primeiro na porta 8443 do Funnel, que o Claude recusou ("Não houve resposta desta URL");
foi movido para `/cofre` na porta 443, com a descoberta OAuth montada no mesmo caminho, e o
proprietário autorizou o conector com a senha e o autenticador próprios. Uma busca pelo Claude
devolveu só nomes e pastas. A trava pedida pelo Claude aparece como `claude` no estado e no aviso
do Node-RED.

Pendente: o roteiro com uma conta de teste externa pedido pelo Dot.
