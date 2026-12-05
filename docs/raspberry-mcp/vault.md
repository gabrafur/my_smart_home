# Cofre do Raspberry (Bitwarden pelo ChatGPT e pelos Dots)

O broker do cofre deixa um cliente online (ChatGPT, Dots e, pelo mesmo plugin, Codex)
pedir em linguagem natural um login, uma alteração num serviço, uma rotação de senha,
um item novo, uma chave SSH ou uma organização de pastas, com o PC desligado. O cofre
continua sendo o Bitwarden atual do proprietário: o Raspberry roda o cliente oficial
`bw` com uma sessão só em memória, sem copiar nem migrar o cofre.

```
Dot / ChatGPT ──> plugin "Raspberry: cofre" ──> túnel OpenAI (saída do Raspberry)
   ──> raspberry-vault-tunnel (usuário próprio) ──> mcp_stdio.py ──> broker.sock
   ──> raspberry-vault-broker (sessão bw em memória, Chromium sem interface, sem LAN)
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
- O Claude não recebe o cofre: o edge OAuth continua limitado às 11 ferramentas de leitura.

## Ferramentas

| Grupo | Ferramentas |
| --- | --- |
| Estado e busca (só metadados) | `vault_status`, `vault_search`, `vault_folder_list` |
| Itens | `vault_login_create` (senha gerada no broker), `vault_item_update` (preserva o resto), `vault_ssh_key_create` (devolve só a pública e a impressão digital) |
| Pastas | `vault_folder_ensure`, `vault_folder_rename`, `vault_organize_preview`, `vault_organize_apply` |
| Rotação | `vault_rotation_start`, `_status`, `_mark_changed`, `_commit`, `_abort` |
| Navegador do Raspberry | `browser_open`, `browser_snapshot`, `browser_navigate`, `browser_click`, `browser_type`, `browser_press`, `browser_fill_credential`, `browser_close` |

Não há ferramenta de exclusão, de leitura de senha, de TOTP ou de exportação.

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

## Desbloqueio, expiração e reinício

- A chave de sessão fica só na memória do broker. A senha mestra não é gravada.
- Bloqueia sozinho após 12 h sem uso ou 7 dias desde o desbloqueio
  (`/etc/raspberry-vault/broker.json`). Depois disso o cliente recebe `session_expired`.
- Reinício do serviço ou do Raspberry deixa o cofre bloqueado até novo
  `raspberry-vault unlock`. Isso não depende do PC: basta um SSH pelo celular na tailnet.
- `raspberry-vault lock` bloqueia na hora e fecha as sessões do navegador.

## Monitoramento e notificações

A aba Node-RED `monitoramento_cofre` acompanha o cofre e avisa pelos mesmos hubs dos
outros monitores de infraestrutura: celular principal e aviso persistente no Home
Assistant, removido quando a condição se resolve.

- **Fonte:** `scripts/raspberry-vault/health-publisher.mjs`, executado a cada minuto pelo
  cron do usuário (instalado com `scripts/raspberry-vault/install-health-publisher-cron.sh`).
  O script lê `systemctl` e o verbo `status` do `admin.sock` e publica, retained, no tópico
  MQTT nodered/infrastructure/vault/host-health. O relatório tem só fatos: estado das duas
  unidades, cofre `unlocked`/`locked`/`session_expired`/`unauthenticated` e contagem de
  rotações. Nenhum item, conta, URL ou segredo chega ao Node-RED.
- **Avisos:**

  | Condição | Quando avisa | Retorno |
  | --- | --- | --- |
  | Serviço do cofre parado | 120 s confirmados | 60 s estável |
  | Túnel do cofre parado (só quando habilitado) | 120 s confirmados | 60 s estável |
  | Publicador sem atualizar | relatório com mais de 180 s, mais 120 s | 60 s estável |
  | Rotação que não salvou a senha nova | na hora, e de novo se a contagem subir | na hora |
  | Cofre bloqueado depois de ter sido destravado | na hora, e de novo se o motivo mudar | destrave avisa no celular |

  O bloqueio só avisa depois do primeiro destrave visto pelo monitor; um cofre que
  nunca foi destravado não gera aviso. Um reinício do serviço deixa o cofre bloqueado
  e avisa, porque os pedidos pelo ChatGPT, Codex ou Dot vão falhar até o novo
  `raspberry-vault unlock`. O aviso de destrave serve também de alerta: se não foi você,
  execute `raspberry-vault lock`. Incidentes abertos repetem o aviso a cada 24 h, exceto
  o bloqueio, que fica só no aviso persistente.
- **Estado no Home Assistant:** `sensor.raspberry_vault_state` (diagnóstico), com
  `unlocked`, `locked`, `session_expired`, `unauthenticated`, `broker_down` ou `stale`.
- **Tempos e testes:** os quatro tempos ficam no grupo de política da aba (limites
  validados). O grupo TESTE percorre falha, bloqueio, destrave e retorno até o terminal
  dry-run, sem enviar nada; `nodered/tools/test-vault-monitor-flow.mjs` cobre o mesmo
  roteiro. Gerador: `npm --prefix nodered run flows:update-vault-monitor`.

## Desativar

```sh
sudo systemctl disable --now raspberry-vault-tunnel.service   # tira do ChatGPT/Dots
raspberry-vault lock
raspberry-vault logout                                        # remove o login do Raspberry
sudo systemctl disable --now raspberry-vault-broker.service
sh scripts/raspberry-vault/install-health-publisher-cron.sh --remove   # para o monitor
```

Sem o publicador, a aba avisa "Monitor do cofre sem atualização"; para desligar o
monitoramento também, desative a aba `monitoramento_cofre` no editor do Node-RED.

Remover tudo: `sudo python3 -I -S -B scripts/raspberry-vault/install.py rollback`
(mantém `/var/lib/raspberry-vault` e as contas de serviço). Desative também o plugin no ChatGPT.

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

Pendente: desbloqueio do cofre real, túnel e plugin do cofre, e o mesmo roteiro contra o
cofre real e uma conta de teste externa, pedido pelo Dot.
