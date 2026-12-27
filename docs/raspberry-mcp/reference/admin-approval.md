# Aprovação administrativa pelo celular

[English](admin-approval.en.md)

Mudanças revisadas fora dos fluxos do Node-RED usam o mesmo canal protegido que
já envia os pedidos do Node-RED ao celular do proprietário. O programa
`raspberry-admin-approval` guarda o plano, pergunta, espera e aplica. Ele não
tem comando para aprovar. Fluxos do Node-RED continuam na
[administração estruturada](nodered-administration.md), com os dois revisores.

## Domínios

O título do aviso identifica o assunto: `backup`, `home-assistant`,
`maintenance`, `diagnostics`, `deployment` ou `access`. O programa recusa um
domínio que não combina com os caminhos: arquivos do sistema não podem aparecer
como backup ou Home Assistant, e o próprio controle de aprovação só muda como
`access`. Pedidos sem domínio são do coordenador do Node-RED e mantêm o texto
anterior. `test` é reservado ao teste do canal.

## Como funciona

1. `prepare PASTA` valida `plan.json`, confere os arquivos de `source/`,
   inclusive o relatório da revisão, e guarda uma cópia privada. Nada muda na
   casa.
2. `run ID` confere o estado atual, roda o `precheck` do plano, se houver, envia
   o aviso, espera até 15 minutos e aplica apenas se o proprietário aprovar. Se
   já existe um pedido aberto ou aprovado e ainda não usado para o mesmo plano,
   `run` o retoma em vez de pedir de novo. Sem resposta, o mesmo aviso volta ao
   celular a cada minuto, porque um toque rápido no iPhone o descarta.
3. `status ID` mostra o estado. Veja [Consultar o estado](#consultar-o-estado).
4. `rollback ID` devolve o conteúdo anterior, se ninguém alterou os arquivos
   depois. Após 24 horas de uma mudança aplicada, é preciso um plano novo.
5. `test medium` ou `test high` envia um pedido identificado como teste, sem
   nenhum plano associado.

O aviso traz a frase do autor e o alcance calculado pelo programa: quantidade e
nomes de arquivos, remoções, execução de programa como administrador e mudança
no controle de aprovação.

## Garantias

- A aprovação vale para o conteúdo exato do plano, inclusive permissões,
  scripts, relatório, texto do aviso e versão do programa.
- Risco médio, com uma confirmação, só existe para texto: `.yaml` em painéis e
  `.md` em `docs`, sem remoção nem troca de permissão, fora dos domínios `access`
  e `deployment`. Todo o resto é alto e mostra o efeito exato, com uma
  confirmação ou recusa autenticada para aquele plano. Pedidos já emitidos
  conservam seu protocolo original de confirmação.
- Somente a conta cadastrada do proprietário decide, com desbloqueio do celular.
  Sem resposta ou com prazo vencido, nada muda. Uma recusa encerra o plano e
  bloqueia por 24 horas outro com o mesmo efeito.
- Só pode haver um pedido administrativo pendente por vez e até três pedidos por
  plano em 24 horas. `CHANNEL_DAILY` definido como `None`, o padrão deste
  repositório, dispensa apenas o teto global. Cada aprovação vale uma vez.
- Uma recusa ao mesmo conteúdo, mesmo em outro plano, vence uma aprovação
  anterior ainda não usada.
- A aplicação usa a trava diária da casa. Cada troca confere o que saiu do lugar;
  se era a mudança de outra pessoa, ela volta e a aplicação para.
- Falha na aplicação ou na conferência restaura o estado anterior. Se isso não
  for possível, o estado é `needs_person`.
- Uma interrupção deixa o estado `uncertain`. O programa nunca repete sozinho.
- Scripts rodam em unidade própria, com limite de CPU, memória, tarefas, E/S e
  tempo. Antes de reverter, o programa confirma que ela parou. O final da saída
  fica no registro privado do plano.

## Conferência prévia

Use `precheck` para as condições que podem falhar por um instante ou que tornam a
instalação inútil: serviços saudáveis, leitura de um aparelho, base da casa. Ele
roda antes do aviso e, depois da aprovação, antes de gastá-la, com novas
tentativas por até 2 minutos e 60 segundos por execução.

- Se falhar antes do aviso, o proprietário não é chamado.
- Se falhar depois da aprovação, nada é instalado e a aprovação continua valendo
  até o fim dos 15 minutos. Corrija a condição e repita `run ID`.
- A falha do `check`, depois de instalar, continua desfazendo a mudança e gasta a
  aprovação. Deixe para o `check` só o que depende da instalação.

O `precheck` roda como administrador antes de qualquer aprovação. A revisão
precisa garantir que ele só lê. Os limites do systemd barram a escrita direta em
arquivos, mas não uma ação deliberada pelo Docker. Ele não é aceito em planos de
bloqueio dos portões nem nas etapas de uma liberação conjunta.

## Publicação do que foi aprovado

Um plano aprovado e `applied` também autoriza publicar no Git o mesmo código, com
testes e documentação. A IA confere o hash instalado e não pergunta de novo no
chat. Recusa, prazo vencido ou `rolled_back` não autorizam. Segredos, trabalho
alheio, force-push e push que dispare outra implantação ficam fora.

## Consultar o estado

`sudo raspberry-admin-approval status ID` só lê e pode ser repetido.

| Resposta | Significado | O que fazer |
| --- | --- | --- |
| `prepared` | Nada foi aplicado e não há pedido aberto. Volta a aparecer quando o prazo vence sem resposta | `run`, se o plano ainda servir |
| `waiting_owner:…` | Há um pedido dentro do prazo. O final mostra a decisão lida, como `pending` | Aguarde. Não envie outro |
| `declined` | O proprietário recusou | Pare. O plano está encerrado |
| `applying` | O programa está trabalhando | Aguarde e consulte de novo |
| `applied` | Aplicado e conferido | Confira o efeito na casa |
| `rolled_back` | O conteúdo anterior voltou | Leia o motivo no registro privado |
| `uncertain` | Houve interrupção e o resultado não foi registrado | Confira os arquivos antes de `rollback` |
| `needs_person` | A volta automática também falhou | Uma pessoa precisa conferir a casa |

`run` termina com `applied`, `rolled_back`, `needs_person`, `declined` ou
`expired`. Se a conexão cair, use `status` primeiro. Com `waiting_owner`, `run`
retoma o mesmo pedido.

## Códigos de recusa

Uma recusa sai como `refused: código`. Estes são os mais comuns:

| Código | Causa e saída |
| --- | --- |
| `plan_refused`, `summary_refused`, `file_refused`, `script_refused`, `review_missing` | O plano tem campo ausente, inválido ou grande demais. Corrija e prepare outro |
| `target_refused`, `domain_refused` | O destino é proibido ou não combina com o domínio. Não contorne |
| `check_and_rollback_required`, `script_needs_house_lock` | Faltam os scripts de conferência e volta, ou um script usa a trava da casa |
| `source_changed`, `plan_changed` | O conteúdo não é mais o revisado. Exige novo plano |
| `precheck_failed` | A conferência prévia falhou. Nada foi instalado e nenhuma aprovação foi gasta. Leia o registro do plano, corrija e repita `run` |
| `baseline_changed` | Um arquivo da casa mudou depois da preparação. Refaça a base |
| `container_mount_needs_script` | O arquivo é montado sozinho num contêiner e o plano não tem `apply` |
| `request_already_active`, `request_limit` | Há outro pedido aberto ou o limite diário acabou. Aguarde |
| `plan_declined`, `plan_consumed` | O plano ou o mesmo efeito foi recusado, ou o plano já foi usado |
| `channel_busy`, `house_busy` | Outra operação usa o canal ou a trava da casa. Consulte `status` antes de tentar de novo |
| `nothing_to_roll_back`, `new_plan_required` | Não há mudança a desfazer, ou já passaram 24 horas |

`push_unavailable: terminal_required` não é recusa: o pedido continua aberto no
terminal do proprietário.

## Limites

- Travas, segredos, gatilhos, bancos, estado do Zigbee2MQTT, `.git`, `.storage`
  e fluxos do Node-RED são recusados como destino. Arquivos com ACL ou atributos
  estendidos também.
- Um arquivo montado sozinho em um contêiner exige `apply` e `check`, porque o
  contêiner continua lendo a versão antiga até ser recriado.
- Um script não pode usar a trava da casa, pois ela já está em uso.
- O script `rollback` pode rodar mais de uma vez e após uma aplicação parcial.
  Escreva-o para tolerar isso.
- Declare o risco de painéis pela regra local em [Risco dos painéis](#risco-dos-painéis). O programa confere caminhos e metadados. A autoria e a
  revisão independente também precisam conferir os efeitos.
- Uma queda durante a troca pode deixar `.<arquivo>.admin-approval-<código>` na
  pasta. O `rollback` o remove quando o conteúdo é o de antes ou o de depois.
- Não deixe processo em segundo plano com a saída aberta: o script esperaria até
  o limite de tempo e falharia.

Um plano que altera modelos de sensores ou recarrega recursos de painel do Home
Assistant usa a [conta de serviço](home-assistant-config.md) em seus scripts.

Se o envio ao celular falhar, o pedido continua aberto.
`sudo /usr/local/sbin/aprovar-nodered` o mostra no terminal autenticado do
proprietário.

## Risco dos painéis

A regra só vale onde o proprietário a adotou em um plano de acesso de risco
alto, com revisão independente e a confirmação do proprietário. Confira o recibo e a
versão instalada do guia. Sem essa prova, mantenha `high` em painéis com ações.

Em um plano `home-assistant` novo que só altera painéis YAML já existentes, use
`medium`. O proprietário confirma uma vez. Mantenha `high` só quando a mudança:

- inclui, altera ou remove um comando **sensível**, sua confirmação ou quem o vê;
- muda a posição de um comando sensível ou aumenta o risco de tocá-lo sem querer;
- deixa dúvida sobre qualquer um desses pontos.

São sensíveis portões, fechadura, alarme, carro, acessos, aprovações, desligar
ou reiniciar equipamentos e serviços, e apagar dados, inclusive quando acionados
por script, cena, automação ou arquivo incluído. Luzes, tomadas comuns, clima e
mídia não são.

A autoria lista no plano todo comando que mudou. A revisão independente confere
essa lista contra os arquivos, compara cada comando sensível com a base e olha a
prévia no celular e no computador. O plano não leva scripts nem cria ou remove
arquivos; assim, o programa também o calcula como `medium`.

Não reclassifique planos anteriores nem reaproveite aprovações. Se o mesmo
dossiê do Node-RED já estiver selecionado e íntegro, dispense a reinstalação.

## Troca de dossiê do Node-RED

Trocar só o dossiê que os revisores leem não pede plano nem aprovação. Use
`ssh raspberry sudo raspberry-nodered-dossier select PERFIL_SHA256 "'Claude Code'" < perfil.tar.gz`.
Sem arquivo (`< /dev/null`), o comando seleciona de novo um dossiê já instalado.
`status` mostra o selecionado e se ele serve ao fluxo atual.

O comando valida o dossiê com os programas instalados e recusa durante rodada
aberta ou implantação sem recibo. Se o plano da rodada ainda estiver válido,
a seleção só segue quando a admissão selada estiver vencida e a validação, o
desafio e as provas de revisão corresponderem. Intenção de implantação, sessão
sem encerramento confirmado ou confirmação pendente mantêm a fila bloqueada.
O seletor confere sob as travas do receptor, conserva os registros e volta à
seleção anterior se a conferência falhar. Em recusa, corrija a causa; não troque
os arquivos por outro meio. Os dois pareceres e a decisão do proprietário sobre
o fluxo continuam obrigatórios. Uma entrega que também instale outros arquivos
segue em um plano conjunto.

Quando a admissão vence sem pedido ao proprietário nem tentativa, a
conferência administrativa registra uma prova protegida antes de mudar a
política. A seleção e a recuperação conferem essa prova contra o plano,
o desafio e as evidências originais. Com tudo confirmado, prossiga sem
esperar o vencimento do plano antigo. A prova não autoriza implantar.
Um pedido anterior ao proprietário continua exigindo a validação completa.

A troca de dossiê usa a mesma trava exclusiva da aprovação administrativa.
Um pedido vigente, pendente ou aprovado e ainda sem tentativa, reserva a
seleção se o plano alterar os controles do Node-RED ou se seus scripts
selados referenciarem o seletor ou o registro da seleção. Plano alheio,
vencimento, recusa ou tentativa consumida não reservam a seleção. A consulta
de status continua disponível. O receptor oficial também confere a reserva
ao iniciar uma rodada, inclusive com o dossiê já selecionado. Se uma rodada
dependente reservar primeiro, o canal administrativo espera antes de avisar
o proprietário. As duas entradas adquirem a trava administrativa antes da
trava do emissor e liberam as travas antes da espera por uma pessoa. Uma
tentativa administrativa interrompida mantém a seleção e as novas rodadas
dependentes bloqueadas até a conciliação. A recusa identifica o plano e o
evento de recuperação, sem atribuir prazo. Use status e rollback para
conciliar aquele plano. Quando o pedido foi gravado antes do envelope do
terminal, repetir o mesmo plano recupera o envelope com o mesmo ID enquanto
a decisão estiver pendente e a base e as precondições continuarem válidas.
Nenhum outro aviso é enviado. O prazo original continua valendo.


## Fila compartilhada

Antes de qualificar um dossiê, registre a intenção no Raspberry com
`raspberry-nodered-dossier queue` e JSON em stdin. O pedido usa `op=enqueue`,
`resource=nodered`, `task`, `key` e `intent_sha256`. Preserve a chave no meio
privado da tarefa. Use `status`, `claim`, `progress` e `cancel` com `id` e
`key`. `progress` exige `profile_sha256`, `baseline_sha256` e
`scope_sha256`. Envie `delegate_pc: true` e o `operation_id` exato para
delegar a revisão protegida ao PC. Para alterar o escopo em um rebase, envie
`prior_scope_sha256` e outro `operation_id`. Somente a seleção verificada
pelo receptor pode renovar a janela da qualificação.
Para selecionar, acrescente o ID ao comando habitual e envie uma primeira
linha JSON com a chave, antes do tar. O cliente tradicional de revisão
recebe o perfil e o escopo verificados, sem receber a chave da fila.

Para um plano administrativo, `raspberry-admin-approval queue ID_DO_PLANO`
deriva os alvos do plano selado. Passe `op=enqueue`, `task` e `key` em stdin.
`run-queued ID_DO_PLANO` recebe `id` e `key` por stdin. Os alvos coincidentes e
os controles compartilhados do Node-RED respeitam a mesma fila. Um plano de
controles do Node-RED pode usar a reserva da tarefa que ainda está
qualificando seu dossiê. A aprovação do proprietário continua vinculada
ao plano exato. `rebase` para um novo ID de plano preserva a posição quando
os recursos são os mesmos e nenhum pedido de aprovação foi aberto.
Os comandos legados também passam pela arbitragem.

O estado e o recibo são consultáveis no mesmo ID. `waiting` informa espera,
`refused` no recibo informa recusa, e `completed` requer comprovação do efeito.
Uma recusa antes da troca pode permitir nova qualificação na mesma reserva.
Uma tentativa com efeito incerto fica em `reconcile` até confirmação ou
reversão. A fila usa as travas já verificadas do controlador e não mantém a
trava durante decisão humana. O estado relativo à fila não concede revisão,
decisão nem permissão de implantação.

A fila autoriza a reserva de rodada pelo desafio selado do receptor. O arquivo
da ponte sem esse vínculo não representa um segundo direito de ocupar a vez.
Para a adoção, mantenha a conferência vigente e reconcilie pontes e rodadas
antigas pelo canal oficial antes de iniciar o plano.

Uma vez explícita do Node-RED autoriza o controlador protegido por uma
delegação separada e curta. Antes da exportação, a tarefa vincula o escopo
qualificado e o ID exato da operação MCP. Export e ready passam provas
restritas, sem enviar a chave da fila ao PC. O receptor confere o escopo no
manifesto verificado. Um escopo novo exige rebase explícito com outro ID de
operação. Clientes antigos podem usar reservas legadas e não consomem
reservas explícitas. O receptor legado vincula o primeiro plano que passa
integralmente pela verificação do dossiê e reaproveita só aquela operação
nas retomadas. Se a ordem de criação não puder ser comprovada, a rodada
fica recusada até conciliação.

A reversão e os estágios de entrega conjunta passam pela mesma fila de
recursos. Um script de aplicação sem declaração revisada de `script_targets`
é tratado como sobreposto a todos os recursos. A declaração integra o
plano selado e deve cobrir todos os efeitos de aplicação e reversão.

## Plano

```json
{
  "schema": 1,
  "domain": "backup",
  "risk": "high",
  "reason": "motivo da mudança",
  "baseline": "revisão publicada e estado conferido",
  "summary": {"pt-BR": "até 240 caracteres", "en": "up to 240 characters"},
  "review": {"verdict": "approved", "reviewer": "revisor", "source": "review.md", "sha256": "…"},
  "files": [{
    "path": "/mnt/data/docker/scripts/exemplo.sh",
    "before": ["sha256", 493, 1000, 1000],
    "after": ["sha256", 493, 1000, 1000],
    "source": "exemplo.sh"
  }],
  "scripts": {"check": {"source": "check.sh", "sha256": "…"}}
}
```

`before` e `after` trazem hash, permissões, dono e grupo em números decimais.
`null` indica arquivo ausente. Um script `apply` exige também `check` e
`rollback`.

Planos de acesso de alto risco que trocam controles do Node-RED podem selar
um ou dois hashes canônicos em `rollback_flow_sha256`. Use a base revisada e,
quando aplicável, o grafo revisado após sua reversão exata. A volta direta
confere o fluxo salvo sob a trava da casa antes de marcar o plano para volta.
A volta direta e a recuperação automática conferem o fluxo antes de restaurar
os arquivos de controle. Se o grafo da ida ainda estiver ativo, mantenha seus
controles e use primeiro a reversão protegida do Node-RED.

## Instalação

A instalação é uma mudança de acesso, de alto risco. Ela troca
`/usr/local/lib/raspberry-nodered-owner/owner_mobile.py`, instala
`/usr/local/lib/raspberry-admin-approval/admin_approval.py` e o comando
`/usr/local/sbin/raspberry-admin-approval`, e cria
`/var/lib/raspberry-admin-approval` com permissão `0700`. Todos pertencem ao
root. Instale o transporte antes do programa, pois a versão anterior recusa
pedidos com domínio. Credenciais, cadastro do proprietário e unidades systemd
não mudam. Para reverter, espere os pedidos abertos vencerem, restaure o `owner_mobile.py` anterior e remova os dois arquivos novos.
