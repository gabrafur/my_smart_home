# Instalação e conexão de clientes MCP

[Português (principal)](installation.md) · [English](installation.en.md)

## Instalação da base e autenticação

Para uma instalação nova, revisar o [instalador da base](../../scripts/raspberry-mcp/install-local.py)
e o [procedimento histórico](reference/read-only-base.md#instalação-administrativa-local).
Ele prepara coletor, isolamento e socket; não instala todas as extensões atuais,
não configura o túnel nem concede o perfil administrativo. Não reaplicar esse
instalador sobre uma instalação ativa. As [fontes exportadas](../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json)
documentam o código sanitizado, sem políticas ou bindings privados.

O [catálogo do leitor Node-RED](reference/nodered-reader-binding.md) inclui
fontes e testes sintéticos separados, além de inventário de arquivos, units,
sockets, permissões e dependências. Seu guia distingue a instalação existente
de uma reinstalação: não distribui políticas privadas nem um instalador
completo desse catálogo. Não executar os módulos exportados como forma de
reconstruir a cadeia privilegiada.

No socket local, a identidade Unix e suas permissões controlam acesso. No túnel
existente, a autenticação pertence ao transporte; uma opção de autenticação MCP
`None` nesse conector não significa endpoint público sem proteção. O gateway
opcional abaixo usa bearer local pré-configurado e não implementa OAuth. Confirmar
o mecanismo realmente aceito pelo cliente antes de provisionar qualquer acesso.

Inserir credenciais diretamente no armazenamento seguro do cliente/transporte.
Usar apenas marcadores como `<TOKEN_DO_CLIENTE>` na documentação; não enviar
tokens pelo chat, argumentos de processo, URL, Git ou logs. O processo MCP e o
cliente não precisam receber credenciais do executor, Docker ou sudo geral.
Preservar as confirmações da interface: elas são independentes dos gates locais.

## Diagnóstico do instalador em uma instalação ativa

Consulte `maintenance_read` com `view=catalog` e percorra as páginas da mesma revisão. Identifique a família e o alvo exatos. Para o provedor de publicação, confira separadamente `configured`, `owner_authorization_active`, `native_admission` e `interface_confirmation`. Um campo `not_evaluated` deixa aquela condição em aberto. Em seguida, confira a operação e a revisão em `maintenance_capabilities` e leia o recibo do pré-voo daquela revisão.

Ao relatar uma recusa, nomeie o componente que a emitiu, o pacote e a etapa. A validade do bootstrap descreve aquela via de atualização. O indicador de habilitação de um provedor descreve sua configuração. A admissão da operação depende também da família, do alvo e das confirmações aplicáveis.

## Núcleo protegido por componente

A instalação atual acrescenta um núcleo Root com perfil inicial
`observacao_host`. Sua admissão foi lida pelo MCP real em
`maintenance_capabilities.evidence.data.protected_component_maintenance`.
O [contrato e o uso](reference/component-repair.md#núcleo-protegido-instalado-com-perfil-inicial-do-host)
separam esse aceite da aplicação, reversão, replay nativo e atuação da Eva.

As [fontes sanitizadas](../../scripts/raspberry-mcp/runtime-source/component-repair/README.md)
não são um instalador: prazos e peer privados estão desarmados. Para outra
instalação, um operador deve produzir e revisar política, perfil, hashes de
fontes/dependências, referência de autorização, identidades, arquivos exatos,
units, limites e reversão. Cada perfil precisa de snapshot **público** coerente
e harness imutável; não copiar configuração residencial ou credenciais para
fixtures. Não copiar concessões, requests, sudoers, recibos ou snapshots do
Raspberry para o repositório ou para outro chatbot.

A implantação usa `/usr/local/lib/raspberry-component-repair` para código e
`/var/lib/raspberry-component-repair` para estado protegido. Código é Root0644;
state/perfis/revisões/requests são Root0700/0600. Harnesses públicos readonly
ficam sob pai privado Root0700. A validação roda separadamente como UID65534,
sem rede, credenciais ou dados privados, com memória/CPU/tempo/temporários
limitados e o mutex canônico de validação. Não habilitar agenda por instalar o
núcleo; a recorrência atual é falsa.

O guard interno não possui credenciais nem endpoint de execução. O unit mantém
capabilities vazias e usa somente um alias readonly do inode do operations lock
em diretório Root0700. Isso permite lstat e correlação com `/proc/locks` sem
abrir o diretório privado de outro UID nem conceder DAC/ptrace amplo. A ativação
deve recusar um runtime directory preexistente e verificar o bind **na unidade
real**, além de owner, modo, peer e flock. Não alterar permissões do lock original.

O SourceWriter precisa das duas pastas pai para rename atômico; seu código
pinado limita os nove nomes permitidos. Preserve essa distinção no plano de
permissões, faça CAS de fontes e runtime e mantenha os recibos anteriores.
Antes de aplicar qualquer pacote, conferir trabalhos/recursos/identidades e
beforeimages. Não repetir initialize, start ou aplicação após resposta incerta.

Essa extensão usa as ferramentas de tarefas existentes e acrescenta somente um
campo de resultado às capacidades; ela não requer novas ferramentas ou Rescan.
Outro chatbot pode consumir o mesmo MCP, mas a rota de tarefas implementada
continua dependente do daemon/adaptador Codex. Nenhum segundo executor é
certificado por esta exportação.

## Diagnóstico com escopo selado e proteção da trava diária

Uma divergência nos pins de dependência ou no escopo nativo de tarefas pode
bloquear o provedor permanente de Observação do host. O derivador
`scripts/raspberry-mcp/component-passive-diagnosis/derive.py` atualiza o provedor
e seu pin em `owner-policy.json` como um par. O peer MCP, a inscrição e o recibo
de ativação continuam obrigatórios. Nesse estado, a leitura exata de diagnóstico
informa `effect_admission: blocked` e o motivo. As demais rotas continuam
sujeitas ao carregador nativo. A mudança preserva o perfil restrito que o
componente exige, mesmo quando o perfil amplo da Eva está disponível.

A unidade `raspberry-daily-maintenance-lock.service` protege a trava diária por
um bind mount do arquivo sobre si mesmo. Instale o helper versionado em
`/usr/local/lib/raspberry-shared-locks/protect-daily-maintenance-lock.py` e
habilite a unidade antes dos consumidores. O helper confere o pin da política
Node-RED e mantém o inode e a contenção existentes. Em Linux com
`open_tree` e `move_mount`, o bind impede hardlinks para nomes irmãos pelo
caminho operacional. Se a identidade divergir, a unidade falha fechada.
Como os sockets administrativos vêm depois dela e todo socket sobe antes de
`basic.target`, a unidade usa `DefaultDependencies=no` e declara as dependências
padrão restantes (`sysinit.target`, `shutdown.target`). Sem isso o
`After=basic.target` implícito fecha um ciclo de ordenação e o systemd descarta
os jobs dos sockets no boot. Confira com `systemd-analyze verify graphical.target`
antes de instalar uma versão nova.
Confira o mountpoint e as leituras administrativas após a instalação.

## Instalar em outro cliente de IA

### Cliente com suporte a stdio no Raspberry

1. Confirmar suporte a MCP stdio e JSON Schema no cliente escolhido.
2. Dar ao processo de conexão uma identidade sem privilégios, autorizada apenas
   a conectar ao grupo do socket `raspberry-mcp`. Não conceder Docker, sudo geral,
   a identidade do tunnel-client ou leitura das suas credenciais.
3. Configurar o processo abaixo como servidor stdio. O formato do invólucro JSON
   depende do cliente; `mcpServers` é uma convenção comum, não uma chave universal.

```json
{
  "mcpServers": {
    "raspberry": {
      "command": "/usr/bin/python3",
      "args": ["-I", "-S", "-B", "/usr/local/lib/raspberry-mcp/relay.py"]
    }
  }
}
```

4. Iniciar `initialize`, enviar `notifications/initialized`, descobrir
   `tools/list` e testar `maintenance_capabilities` com `{"host":"raspberry"}`.
5. Confirmar a identidade autorizada e seguir o
   [aceite do novo cliente](operations.md#aceite-do-novo-cliente) antes de
   confiar correções ao novo cliente.

O relay não é servidor TCP e não recebe host, caminho ou comando do chatbot.
O cliente precisa conseguir iniciar esse processo no Raspberry. O processo de
conexão não precisa de privilégios administrativos; quem aplica a autoridade
aprovada é o executor local por trás do broker.

### Cliente em outra máquina

O socket Unix não é um endereço remoto. Usar um transporte autenticado que leve
o stdio até o relay no Raspberry. Uma implantação por SSH precisa de conta
dedicada, chave mantida exclusivamente no cliente, verificação da chave do host
e comando forçado exclusivamente para o relay, sem terminal, encaminhamentos
ou shell interativo. Não reutilizar a conta com sudo total para essa conexão.
O cadastro de uma nova chave deve ocorrer no servidor por administrador; não
copiar chaves privadas para este projeto ou para o chat.

Não foi instalado nem validado um novo acesso SSH para outro chatbot. O
transporte atual continua sendo o túnel já existente. A autenticação efetiva
desse túnel identifica o proprietário, não uma identidade criptograficamente
exclusiva do cliente MCP autorizado ou de cada chatbot que o proprietário habilitar.

### Cliente hospedado que aceita somente URL HTTP

O túnel OpenAI atual não é, por isso só, um endpoint Streamable HTTP genérico
para outro fornecedor. Não copiar seu endereço privado nem inventar uma URL.
Esse cliente precisará de um gateway MCP autenticado compatível com ele.
O pacote opcional [`portable-http`](../../scripts/raspberry-mcp/portable-http/gateway.py) implementa um gateway local autenticado. A inicialização,listagem das38ferramentas e leitura das capacidades passaram contra o socket real. Ele não foi ativado como serviço permanente e não comprova conexão com um fornecedor externo. O guia de preparação e ativação está abaixo.

Essa implantação deve validar TLS, identidade de acesso, Origin, limites,
revogação e encaminhamento ao mesmo socket sem acesso Docker ou credenciais
do executor. O gateway local usa uma única chave bearer por instância, sem
cadastro ou revogação individual de clientes. Se mais de um cliente compartilhar
a chave, sua rotação revoga todos os portadores. Identidade e revogação por
cliente exigem uma camada adicional revisada e aceita. Não expor o socket ou
um listener sem autenticação na internet.
O suporte de um fornecedor específico só pode ser declarado após teste nesse
cliente. A assinatura, disponibilidade e custo do cliente são independentes
das restrições de custo do executor do Raspberry.

## Preparar o transporte HTTP opcional

Este pacote estende o transporte de uma instalação MCP existente. Não instala
Docker,Codex,túnel,dependências NPM,assinatura ou uma concessão administrativa.
Usa somente a biblioteca padrão Python. Seu próprio processo não recebe sudo
ou acesso Docker. Também cria a chave restrita `/var/lib/raspberry-mcp-edgekey/token`, que só o
[conector remoto](remote-connector.md) usa e que só alcança ferramentas somente leitura. O endereço é fixo `127.0.0.1:8765/mcp` e é somente local;
não é uma URL que outro fornecedor hospedado consiga acessar pela internet.

Arquivos versionados:

- `scripts/raspberry-mcp/portable-http/gateway.py`: transporte;
- `scripts/raspberry-mcp/portable-http/install.py`: preparação root sem ativação;
- `scripts/raspberry-mcp/portable-http/release.json`: hashes dos arquivos;
- `scripts/raspberry-mcp/portable-http/raspberry-mcp-http.service`: unidade;
- `scripts/raspberry-mcp/portable-http/test_gateway.py`: testes isolados.

O administrador deve revisar esses arquivos e o manifesto,conferir o Git HEAD
e copiar o pacote para o staging root antes de executar. A instalação abaixo
cria uma identidade sem login e sem sudo,arquivos root e um token novo local.
A chave não é mostrada no terminal nem no recibo. Uma instalação anterior com
arquivos diferentes é recusada;revisar a atualização antes de substituir.

```sh
sudo /usr/bin/install -d -o root -g root -m 0755 /run/raspberry-mcp-http-review
sudo /usr/bin/install -o root -g root -m 0644 scripts/raspberry-mcp/portable-http/gateway.py scripts/raspberry-mcp/portable-http/install.py scripts/raspberry-mcp/portable-http/release.json scripts/raspberry-mcp/portable-http/raspberry-mcp-http.service /run/raspberry-mcp-http-review/
sudo /usr/bin/python3 -I -S -B /run/raspberry-mcp-http-review/install.py
```

Executar a partir da raiz do checkout revisado. Esses comandos exigem
administração local;nenhum deles solicita que uma senha seja armazenada ou
entregue ao chatbot. O recibo fica em
`/var/lib/raspberry-mcp-http/install.json` e deve indicar
`prepared_not_activated`. Não confundir preparação com serviço em execução.

Se houver necessidade de ativar o cliente local,validar a unidade e depois:

```sh
sudo /usr/bin/systemd-analyze verify /etc/systemd/system/raspberry-mcp-http.service
sudo /usr/bin/systemctl daemon-reload
sudo /usr/bin/systemctl enable --now raspberry-mcp-http.service
sudo /usr/bin/systemctl show raspberry-mcp-http.service --property=ActiveState,SubState,MainPID
```

A unidade exige o socket existente. Um erro de porta ocupada,permissão ou
isolamento deve ser corrigido pela causa;ela não tem reinício automático.
O instalador não executa esses comandos de ativação. Não habilitar dois
listeners sobre a mesma porta.

## Configurar um cliente HTTP compatível

No cliente local,cadastrar transporte Streamable HTTP,endpoint
`http://127.0.0.1:8765/mcp` e cabeçalho `Authorization: Bearer <TOKEN_DO_CLIENTE>`.
O marcador é exemplo,não uma credencial. O token está em
`/var/lib/raspberry-mcp-http/token`,root0440,legível apenas pelo grupo privado
do transporte. O operador deve transferi-lo diretamente ao armazenamento
seguro do cliente,sem chat,repositório,URL ou argumentos de processo.

Este adaptador usa bearer pré-configurado;não implementa um servidor OAuth.
Clientes que exigem descoberta OAuth ou acesso por navegador precisam de uma
camada de autenticação/TLS própria e não estão certificados por esse teste.
Cabeçalhos Origin de navegador são recusados. GET não oferece SSE e retorna405.

O cliente deve negociar `2025-06-18`,enviar Accept com `application/json` e
`text/event-stream`,guardar o `Mcp-Session-Id` devolvido e reenviá-lo com
`MCP-Protocol-Version` nas chamadas seguintes. Notificações retornam202 sem
corpo. Há até duas sessões (uma com a chave completa) para preservar capacidade do túnel existente;
uma sessão inativa por60s é encerrada. Uma nova sessão deve consultar os
mesmos IDs duráveis para recuperar resultados,sem repetir efeitos.

A desconexão ou DELETE encerra o transporte,sem cancelar o trabalho já aceito.
Resposta HTTP504 após encaminhamento significa resultado incerto:reconciliar
os IDs originais. O adaptador nunca tenta novamente automaticamente.

Para desativar somente este transporte:

```sh
sudo /usr/bin/systemctl disable --now raspberry-mcp-http.service
```

Isso preserva o MCP original,seus bancos e o túnel. Não apagar recibos nem
reutilizar IDs. Para rotação de chave, parar este transporte e substituir a chave
local por 32 bytes aleatórios representados por 64 caracteres hexadecimais
minúsculos, seguidos de uma única quebra de linha. Preservar arquivo regular,
proprietário root, grupo privado do transporte, modo 0440 e um único hard link.
Atualizar o armazenamento seguro dos clientes que continuarão autorizados e
iniciar novamente: a chave é lida somente na inicialização. Confirmar a recusa
da chave antiga e a aceitação da nova sem executar operações com efeito.
Remover a chave antiga dos clientes revogados. Não rotacionar a chave do túnel
por engano.

## Validar antes de confiar correções

```sh
./scripts/run-resource-safe.sh python3 -B -m unittest discover -s scripts/raspberry-mcp/portable-http -p 'test_*.py'
```

O teste isolado cobre autenticação,Origin,inicialização,notificação,listagem,
expiração,limites,versão,framing inválido,JSON ambíguo e timeout sem repetição.
Os testes de expiração administrativa adicionais executam o código capturado
com bindings sintéticos e recusam criação/envio/resume após o gate temporal.
No código instalado,uma simulação da falha temporal preservou o hash do banco
e o resultado terminal sem contatar o daemon;isso não é uma observação do
prazo real já transcorrido nem uma alteração do relógio de produção.
O aceite temporário contra o servidor real comprovou descoberta e capacidade
administrativa configurada. O aceite administrativo independente comprovou
UID0 no executor e deduplicação de criação/envio. Nenhum desses resultados
certifica uma nova conta de cliente,proxy externo ou outro chatbot ainda não
conectado. Registrar esse aceite quando o cliente escolhido estiver disponível.
