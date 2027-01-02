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

## Decisão excepcional após pareceres desfavoráveis

O esquema 3 permite enviar ao proprietário uma entrega de alto risco com três
ou mais pareceres independentes desfavoráveis. O mesmo pedido autenticado no
Home Assistant ou no terminal exige uma confirmação por operação. Ele abre
com um alerta de reprovação, mostra os impedimentos de cada rodada na ordem e
lista o alcance. O canal recebe português e inglês. O aviso curto e a
consulta autenticada da íntegra cobrem excedentes de caracteres ou de
bytes. Uma recusa do proprietário encerra o plano mesmo que todas as
rodadas de revisão estejam completas.

### Contrato para o coordenador protegido no WSL

Use os mesmos campos do esquema 1, com `schema: 3`, `risk: "high"` e esta
estrutura de `review`:

```json
{
  "verdict": "objected",
  "delivery_id": "<32 hex>",
  "author_id": "<32 hex>",
  "rounds": [{
    "round": 1,
    "previous_sha256": null,
    "review_id": "<32 hex>",
    "reviewer_id": "<32 hex>",
    "verdict": "objected",
    "candidate_sha256": "<64 hex>",
    "draft": {"source": "draft-1.json", "sha256": "<64 hex>"},
    "source": "review-1.md",
    "sha256": "<64 hex>",
    "objections": [{"pt-BR": "Impedimento concreto.", "en": "Specific blocker."}]
  }]
}
```

O exemplo mostra a primeira entrada. Inclua todas as rodadas da entrega, em
ordem, com três ou mais entradas. Cada rodada traz ao menos um impedimento,
com textos curtos nos dois idiomas. O aviso comporta até 240 e 400 caracteres
por idioma nos dois campos do canal. O programa inclui os números das rodadas,
todas as objeções, o resumo e os caminhos. Mantenha também todos os pareceres
integrais em `source/`, com nomes distintos e SHA-256 dos bytes originais.
Use referências de revisão e identificadores opacos, estáveis para cada
autoria ou revisor ao longo da entrega. Mantenha o cadastro e os pareceres
reais na área privada do coordenador. Os sumários enviados ao canal devem
conter as objeções concretas sem dados pessoais ou credenciais.
Se o resumo original ocupar espaço demais, inclua `review.owner_summary`
bilíngue e fiel ao efeito. Ele compõe o aviso e o vínculo da decisão sem
alterar o resumo selado das minutas.

- Cada rodada anterior leva a minuta em `draft.source` e o SHA-256 dos
  bytes originais em `draft.sha256`. Preserve a minuta de esquema 1 como
  foi revisada. Sua projeção aceita `review: null` ou o marcador inerte exato
  `{"verdict":"approved","reviewer":"codex gpt-6.2-sol high (casa-revisao)","source":"parecer.md","sha256":"0000000000000000000000000000000000000000000000000000000000000000"}`.
  Esse marcador serve apenas para identificar uma minuta. Cada rodada exige
  o parecer desfavorável original, com seu próprio SHA-256. Para calcular
  `candidate_sha256`, projete a minuta para esquema 3 e retire `review`. Os
  demais campos, inclusive resumo, scripts, ordem dos arrays e metadados,
  seguem idênticos.
  Uma minuta criada diretamente no esquema 3 omite `review` desde o início.
  Quando a candidata permanece igual à última revisada, use `draft: null`
  na última rodada ou anexe a minuta original correspondente. Quando a
  candidata muda, anexe a última minuta original na íntegra e preserve seu
  hash na rodada. Rodadas independentes podem referir a mesma minuta quando
  só a evidência de recuperação evoluiu.
- Em todas as rodadas, `candidate_sha256` é o SHA-256 do JSON canônico de
  `["admin-exception-draft-v1", delivery_id, author_id, minuta_projetada]`.
  Ordene recursivamente as chaves, preserve arrays, use UTF-8 sem escapes
  Unicode e separadores sem espaços. O SHA-256 do arquivo original e o da
  projeção são verificados separadamente. Minutas históricas podem ter
  risco baixo ou médio. Seus bytes e o risco original continuam selados.
  A candidata final exige risco alto e o escopo só pode ser mantido ou
  reduzido entre rodadas, salvo a importação legada descrita abaixo.
- A partir da segunda rodada, `previous_sha256` é o SHA-256 do JSON canônico
  de toda a entrada anterior em `rounds`. Inclua a quarta rodada quando ela
  já existir no histórico. Para novas entregas, encerre na terceira revisão
  e preserve a última rodada vinculada à sua minuta. Preserve
  entrega, autoria e domínio. Cada rodada pode retirar caminhos de arquivos,
  alvos de scripts ou fases. A ampliação ou substituição exige uma cadeia
  para o novo escopo. Na regra geral, a equivalência de caminho é a adição isolada,
  sem scripts, de `/usr/local/lib/pc-install-<sha256>.json`. O sufixo pode
  mudar entre rodadas e continua no digest exato da candidata.
- Na selagem, o controlador exige três negativas distintas. As únicas
  exceções ao formato corrente são históricos legados identificados por
  um vínculo previamente registrado entre entrega, autoria, identificadores
  das revisões e hashes dos originais. Esse vínculo limita a importação
  abaixo. Não abra uma quarta revisão. Os planos já selados e seus recibos
  preservam o formato de leitura.
- Para importar três minutas antigas de implantação sem `script_targets`,
  conserve os três arquivos originais do esquema 1 com o marcador histórico,
  os três pareceres negativos e os identificadores. O controlador usa essas
  minutas somente como prova. Todas precisam ser de `deployment` e risco alto.
  A segunda pode acrescentar um arquivo e a fase `precheck`. A terceira
  conserva os arquivos e as fases da segunda. Use `review.correction` para
  a versão final de esquema 3, com a mesma base da terceira, as quatro fases
  e os alvos reais dos scripts. Cada alvo precisa estar nos arquivos da
  versão final. Confira também o efeito nos serviços. Se algum efeito
  exigir um alvo externo, pare e informe a incompatibilidade. Não invente
  alvos ou pareceres. O coordenador do PC confere o vínculo com os originais
  antes do envio. Mantenha a mesma entrega e encerre na terceira revisão.
- A importação legada se aplica a um histórico existente de exatamente
  quatro negativas, com as quatro minutas originais do esquema 1 seladas e
  com o marcador exato acima. As duas primeiras minutas são evidência
  inerte. Nelas, somente `script_targets` pode registrar um alvo obsoleto
  estritamente abaixo de `/mnt/data/docker/nodered/`, sujeito às demais
  proteções de caminho. Arquivos sob esse diretório, fluxos e alvos do
  autorizador continuam vedados. A segunda minuta pode registrar as ampliações
  históricas. Entre a segunda e a terceira, o controlador aceita redução de
  escopo e considera apenas a troca de `/mnt/data/docker/nodered/mcp-connections`
  por `/mnt/data/docker/homeassistant/.mcp-connections` na comparação de alvos
  de script. Novos arquivos, fases e outros novos alvos continuam impedidos
  após a segunda. A terceira e a quarta têm o mesmo escopo válido sob as
  verificações completas. A candidata final segue essas verificações, os
  filtros de comandos e, se corrigida, a regra de manter ou reduzir o escopo
  com a base revisada. A comparação preserva os caminhos e hashes originais.
  Scripts das minutas históricas ficam apenas referenciados pelos metadados.
- Guarde o parecer completo em UTF-8, com uma linha de veredicto desfavorável
  explícito, como `VEREDITO: DESFAVORÁVEL`, e corpo substantivo. O controlador
  recusa texto vazio, mero carimbo ou veredicto favorável ou ambíguo. O formato
  não comprova autoria ou fidelidade. Nomes em `source/` usam de 1 a 64
  caracteres de `[a-z0-9._-]`, começando com letra minúscula ou algarismo.
- O coordenador protegido confere a autenticidade, a independência dos
  revisores distintos da autoria, a condução das rodadas e a fidelidade e
  completude dos sumários. Também confere que os consumidores dos arquivos
  respeitam o alcance. O controlador confere a estrutura, a distinção dos
  IDs declarados, a sequência, os hashes, os artefatos e a candidata final.
  Os IDs são referências emitidas pelo coordenador. O controlador não
  verifica quem emitiu um parecer nem se um sumário o representa fielmente.
  O ingresso do esquema 3 deve permanecer restrito ao coordenador protegido.
- Após a terceira negativa, aplique os ajustes possíveis, teste e encaminhe
  a candidata exata para aceite pessoal de alto risco no Home Assistant.
  O coordenador preserva as rodadas existentes, inclusive uma quarta
  histórica. `prepare` pode selar a candidata corrigida com a mesma
  cadeia para o mesmo `delivery_id`
  antes de qualquer pedido ou após o vencimento sem tentativa, execução
  ou efeito. Isso inclui pedido aceito que venceu sem ser aplicado. Sob
  a trava do canal, o autorizador preserva o voto autenticado e registra
  seu vínculo no encerramento. Para pedido sem voto, usa gravação
  exclusiva que impede resposta tardia. Recusa, pedido vigente ou
  comprovante sem vínculo verificável impedem a substituição. A nova
  candidata exige seu próprio aceite. Os encerramentos ficam em
  `expired-requests.json` e os IDs superados em `supersedes.json`.
  Preserve todas as rodadas, relatórios e hashes, anexando a minuta da
  antiga última rodada se ela estava no próprio plano. Os planos superados
  continuam legíveis. O controlador recusa reabrir seus pedidos e reutilizar
  pareceres de outra entrega.

### Correções após a última revisão

Se a minuta mudou depois do último parecer, incluindo elevar o risco
de baixo ou médio para alto, use um objeto `review.correction` com quatro
chaves exatas.

- `candidate_sha256` usa a mesma função das rodadas, sobre a minuta final.
  O digest final deve ser diferente do digest da última minuta revisada.
- `changes`, `checks` e `remaining` são textos bilíngues de até 400
  caracteres por idioma. Descreva o que mudou, o que foi verificado e
  o que ficou pendente. Escreva “Nenhuma” e “None” quando aplicável.

A correção mantém ou reduz os alvos e as fases, sem mudar domínio, base
ou imagens anteriores dos arquivos mantidos. Ela preserva dono e grupo
da imagem aprovada na revisão e pode apenas reduzir suas permissões.
A equivalência do marcador versionado do PC continua válida para a
adição isolada no mesmo escopo. O voto e o recibo vinculam a candidata
final. A última rodada preserva a candidata que foi de fato revisada.

| Recusa | Significado |
| --- | --- |
| `exception_review_refused`, `exception_review_duplicate` | Cadeia inválida, incompleta ou com evidência duplicada |
| `exception_candidate_changed`, `exception_scope_changed` | A minuta diverge do hash declarado ou o escopo mudou entre rodadas |
| `exception_delivery_sealed`, `exception_request_conflict` | Já há candidata selada para a entrega ou pedido vigente com alvo em comum |
| `exception_scope_refused`, `exception_notice_too_long` | O plano excede o escopo desta via ou a mensagem excede o canal |

### Consulta antes de decidir

Nos avisos do esquema 3, o alerta termina com “Versão <12 hex>.”. Com
correções, esse identificador vem após “Correções após a última revisão.”
e usa `review.correction.candidate_sha256`. Sem correções, vem do
`candidate_sha256` da última rodada. O aviso completo mostra os textos
integrais de `changes`, `checks` e `remaining` com os rótulos “Ajustes”,
“Testes” e “Riscos”, nessa ordem, entre as objeções e o resumo.

Quando o aviso completo couber, o canal mostra as objeções e os efeitos
diretamente. Se ultrapassar 240 ou 400 caracteres nos campos de um idioma,
ou 3.400 bytes no JSON dos dois idiomas em UTF-8, o aviso curto mantém o
alerta, o efeito, as quantidades de adições, alterações, remoções e alvos
de scripts, e a referência `inspect ID HASH`. Com correções, o campo
`summary` traz o alerta seguido de até 100 caracteres do efeito. O campo
`facts` traz “Ajustes” e “Riscos”, cada um com até 70 caracteres do texto
correspondente, seguidos das quantidades, da orientação de leitura e da
referência. Cada trecho tem os espaços externos removidos e termina com
“…” quando cortado, dentro do limite indicado. Comece os resumos curtos
pelos riscos mais graves. O hash vincula o plano e o conteúdo integral do
aviso. No terminal autorizado, use
`sudo raspberry-admin-approval inspect ID HASH` enquanto o pedido estiver
vigente. O comando emite um desafio de leitura. Decodifique o desafio base64
para um arquivo temporário no terminal pessoal, assine seus bytes com a chave
do proprietário e o namespace SSH `admin-inspect-v1` e cole a assinatura
armorizada codificada em base64. A autenticação de leitura não emite voto.
O comando relê o pedido e mostra a minuta selada, as objeções e todos os
pareceres. Com correções, mostra os campos integrais no plano e a minuta
`last_reviewed_draft` para comparação. A saída exclui conteúdos de arquivos
implantáveis e scripts.
O coordenador deve excluir credenciais e segredos dos pareceres antes de
selá-los.

### Alcance e recuperação

O esquema 3 usa os domínios administrativos e os destinos usuais. Aceita
criação, troca e remoção de arquivos e planos só com scripts, inclusive de
serviço como Dotts e Duet. Um `apply` exige `check`, `rollback` e
`script_targets` com caminhos exatos dos recursos de serviço. O aviso mostra
também esses alvos. A travessia desses caminhos usa a conferência de
diretórios sem seguir links. A regra geral exige que cada alvo existente
seja arquivo regular com um único vínculo. O `precheck` roda somente depois do aceite
autenticado e da conferência de vínculo, prazo, fila e base. Se falhar,
a tentativa de instalação ainda não foi consumida.

O instalador da sonda de conexões declara quatro alvos específicos. Ele
pode criar a pasta imediatamente acima de `probe.py` e `facts.py` em
`/usr/local/lib` após o controlador conferir os diretórios existentes.
Essa pasta deve estar ausente no início e após a reversão. Os dois
programas instalados devem corresponder aos bytes do instalador e aos
hashes do script de conferência selado. Mantenha os quatro alvos no plano. O controlador confere a identidade e
as permissões da pasta das leituras usando o marcador da instalação.
Também confere o próprio link do temporizador e a unidade declarada sem
seguir o link. A troca do destino ou da identidade da pasta interrompe a
operação. Esse contrato não autoriza outros scripts a criar diretórios
intermediários ou usar links.

A via geral recusa alvos protegidos do Node-RED e registros de liberação
conjunta. Somente as operações específicas de sucessão do controlador
e de migração de objeção assinada descritas neste guia podem mudar os
controles correspondentes. Permissões nativas e portões preservam seus
controles. Os dois revisores de fluxos continuam obrigatórios.

Os scripts de serviço usam a unidade administrativa existente com limites de
recursos. Nesta via, os caminhos dos controles ficam somente leitura para
o processo e são retiradas as capacidades de montagem, depuração privilegiada,
módulos e acesso bruto de E/S. A unidade ainda pode acionar serviços
privilegiados. Uma declaração de caminhos e a proteção da unidade não provam
o alcance de ações indiretas por Docker, systemd, programas chamados ou
unidades ativadas. O coordenador protegido tem de conferir o efeito das
quatro fases e dessas delegações. Um script capaz de alterar o controle
de aprovação ou de delegar fora do alcance selado não é admissível por
esta via.

`uncertain` e `needs_person` descrevem incidentes de execução. A aplicação
confere a imagem final dos arquivos depois de `check`. Na volta, o controlador
interrompe as unidades ativas, confere as imagens e backups, repõe os arquivos
e executa o `rollback` selado se a aplicação do script tiver começado. Confira os
efeitos de serviço dentro desse script. Ele precisa tolerar execução parcial
e repetição. Se a volta falhar, a fila conserva apenas os recursos pendentes.
Se um arquivo apresentar uma terceira imagem, inclusive depois de
`applied`, a volta comum preserva essa imagem. Use a correção selada
abaixo. O incidente mantém a reserva dos recursos afetados.

### Migração de objeção assinada do Node-RED

A operação nativa `signed-low-risk-objection-v1` atualiza o encaminhamento
de objeções assinadas de baixo risco. Reserve o recurso `nodered` na fila
administrativa com as revisões de fluxo paradas. Confira as versões do
controlador, do cliente e dos módulos verificadores. O plano de acesso
de alto risco exige as três minutas e pareceres negativos, a correção
final e uma decisão autenticada no Home Assistant para esta migração.

Em `nodered_migration`, declare `kind`, `unit_before_sha256` e
`unit_after_sha256`. O controlador calcula as novas imagens de coordenação,
receptor, seletor e política a partir dos arquivos protegidos instalados.
Na unidade de serviço, muda só a referência da política. Declare a unidade
em `script_targets`. Para cada fase em `precheck`, `apply`, `check` e
`rollback`, anexe `nodered-<fase>.txt` com o nome da operação, um espaço,
a fase e uma quebra de linha LF. Esses marcadores não contêm comandos.
O controlador verifica os bytes das cinco imagens, guarda a base e usa
somente sua implementação interna para instalar e voltar.

Após recarregar a configuração do systemd, o coordenador autenticado
consulta a política uma única vez pelo MCP autorizado em cada janela de
observação. Confira a tentativa, a fase e o prazo no novo registro da
janela. Quando existir o registro de socket correspondente, passe o JSON
exato da resposta pela entrada padrão de
`raspberry-admin-approval attest-mcp ID JANELA`. Use o nome do arquivo da
janela sem a extensão. O controlador vincula o atestado à tentativa, à
instância ativa, a uma conexão e à política esperada. Isso registra apenas
uma observação. Confira o hash do atestado e o recibo.

Se faltar prova ou houver concorrência, suspenda novos envios e consulte
`status` e `receipt` pelo mesmo ID. Se precisar voltar e as imagens ainda
forem reconhecidas, use `rollback ID` pela fila. A janela de volta exige
observação e atestado próprios. Preserve qualquer imagem desconhecida e
pare para conciliação. Não use a recuperação genérica nesta migração nem
repita a aplicação original.

O coordenador autenticado responde pela fidelidade da leitura. O MCP
não assina a resposta. Preserve a janela exclusiva e confronte o hash
da resposta com o comprovante de cada fase. Registre separadamente o
controlador da tentativa e o de uma eventual reversão.

Para um plano aplicado, inicie a volta dentro de 24 horas da tentativa.
Se ela começou a tempo e foi interrompida, confira a marca de início,
o estado da fila e os hashes. Retome a volta pelo mesmo ID com um
observador de recuperação, mesmo se já houver resultado da aplicação.
Aceite só uma nova janela de reversão dessa tentativa. Se a janela de
24 horas terminou sem início ou houver uma terceira imagem, preserve
as evidências e mantenha a fila suspensa. O controlador não oferece
reparo automático nesse caso. Exija um procedimento específico de
recuperação com nova decisão do proprietário antes de qualquer escrita.

Esta operação não altera o grafo. A implantação
de cada fluxo segue a [administração estruturada](nodered-administration.md).

Antes de selar esta migração, confira a recuperação com um controlador
compatível. Assim que o plano é selado, o controlador bloqueia a volta a
uma versão incapaz de lê-lo, inclusive depois de expirar ou reverter o
plano. A reversão da migração e a troca do controlador são operações
separadas.

### Sucessão de arquivos aprovada

Planos posteriores podem trocar arquivos de um pedido excepcional cuja
vaga já foi confirmada como encerrada. O controlador verifica a sucessão
pela sequência exata das imagens, pelos aceites e pelos fechamentos de
fila em ordem. Para cada arquivo divergente, a imagem atual tem de
corresponder à última imagem aprovada. Se faltar uma prova ou houver
conciliação em aberto, o desvio continua pendente. O recibo
`superseded` mostra a cadeia em `successors`. A volta original preserva
a versão sucessora. A troca do controlador respeita a janela de volta.

### Correção de divergência ou reversão persistente

Prepare um novo plano de esquema 1, de alto risco e com parecer independente
favorável. Inclua `recovery: {"plan_sha256": "...", "attempt_sha256": "..."}`.
O primeiro hash é o plano excepcional do incidente. O segundo é o SHA-256
do JSON canônico de seu `attempt.json`, exibido como `attempt_sha256` no
recibo do incidente. O plano de correção só pode repor imagens originais nos
arquivos da tentativa e agir nos alvos de serviço já reservados. Para
cada imagem divergente, sele a imagem observada em `before` e a original
em `after`. O controlador confere a imagem observada novamente antes
da troca. Se ela mudar, é preciso selar e aprovar um novo plano.
O `check` revisado comprova também os efeitos do serviço. Quando as imagens e o
serviço já estiverem restaurados, a correção pode conter apenas esse
`check`. O pedido segue `prepare` e `run` e exige um novo aceite. O original
mantém sua vaga de conciliação, que a correção usa sob as travas. O
autorizador registra o início de cada correção vinculada antes da
pré-checagem. Para prosseguir, ele para e confere as unidades de todas as
fases do incidente e das correções anteriores, inclusive se o processo
que iniciou uma delas caiu. Uma unidade ainda ativa mantém a vaga e
interrompe a correção. Se um recibo antigo já tiver liberado a vaga,
o autorizador recupera a vez pelos mesmos recursos.

Um pedido de correção recusado ou vencido pode ser encerrado sem efeito
para retomar a volta original. Sob as travas, o autorizador comprova
a ausência de início, tentativa e efeito e retira o pedido de circulação.
O histórico conserva o voto e a prova do encerramento. Um pedido ainda
utilizável ou uma execução incerta continua bloqueando a volta comum.
O encerramento não prorroga a janela de reversão original.

Confira `receipt` do incidente e da correção. Com as unidades paradas e
as imagens e efeitos verificados, `reconciliation.json` vincula a correção
confirmada e todas as tentativas abrangidas. Os recibos anteriores retêm
seu resultado original e mostram `reconciled_by` quando cobertos. Uma
interrupção antes desse registro mantém o incidente aberto. Nesse caso,
prepare outra correção favorável vinculada à mesma tentativa, com uma
conferência atual. Para desfazer uma correção já confirmada, use outro
plano revisado e aprovado.

A troca do controlador é conferida também na aplicação e na volta, sob
as duas travas. Uma versão compatível, com o contrato
`CONTINUITY_PROTOCOL` comprovado pela revisão favorável, pode preservar
incidentes do esquema 3. Uma versão anterior incompatível exige resolver
pedidos, reservas, tentativas e janelas de reversão ainda vivas. Uma
liberação conjunta vinculada ao hash do controlador exige terminar as
etapas ou afastar suas dependências pela ordem oficial de volta. A fila
e a guarda de troca usam o mesmo leitor de recibos. Ele confere os campos
do formato instalado, o vínculo da tentativa, os hashes do programa
quando presentes e a ordem dos horários da tentativa, do resultado e da
volta. Isso vale para a volta explícita, que exige um marcador válido
`rollback-started`, para o resultado automático
`rolled_back` e a conciliação firmada por outra correção. Recibo inválido
ou correção sem conciliação mantém a dependência em aberto.

A observação de espaço no script multifase do Duet continua recusada se
menciona o diretório protegido. Uma linha `os.statvfs` no texto de um script
arbitrário não prova que o argumento resolvido e os efeitos daquele
processo se limitam a essa consulta. Use uma observação separada com efeito
somente leitura verificável e submeta os bytes corrigidos à via de revisão
aplicável.

O vínculo nos esquemas 1 e 2 usa os mesmos três elementos da versão
instalada, `[plano, identidades, hash_do_programa]`. Uma etapa de liberação
conjunta já consumida usa o hash do controlador anterior preservado no backup.
Antes de voltar para uma versão que não lê o esquema 3, encerre ou deixe
vencer os pedidos excepcionais e conclua as voltas pendentes. Preserve o
controlador compatível enquanto a janela de volta for necessária. Depois de
um retorno a uma versão anterior, restaure um controlador compatível pela
via com parecer favorável para ler o recibo ou retomar a recuperação. A
adoção inicial depende do controlador já instalado. Se o controlador
em uso recusar o esquema 3 ou a troca excepcional, a candidata permanece
preparada e a implantação para. Código candidato não concede a si mesmo
autorização de entrada.

### Atualização do controlador já instalado

Um controlador que já reconhece esta via aceita apenas um plano de
esquema 3, domínio `access`, risco alto, para trocar exclusivamente
o `PROGRAM` instalado. O arquivo regular permanece `0644 root:root`.
Use `source: "admin_approval.py"`, com `precheck` e `check`, sem
`apply` ou `script_targets`.

Antes do pedido e na gravação, a versão ativa confere o próprio pin,
as imagens e a fonte seladas, o protocolo e a estrutura de continuidade.
Também aplica as travas, a vez na fila, os controles preexistentes e
a guarda de tentativas e liberações em curso. Depois do aceite,
`precheck` e `check` rodam sem privilégios de administrador, em
unidades isoladas. O controlador antigo que está executando realiza
a troca e a conferência. Se a conferência falhar, ele tenta restaurar
o backup conferido pelas regras de reversão.

A checagem de continuidade e compilação lê o candidato sem executá-lo
e não comprova equivalência semântica de código novo. O coordenador
confere o comportamento do sucessor e preserva essa evidência para
a decisão no Home Assistant.

`receipt ID` consulta pedido, tentativa, resultado e reversão sem gravar.
No esquema 3, preserva `review.verdict: "objected"` e o histórico. A tentativa
registra `owner_exception` com os hashes do pedido, candidata e histórico.
O recibo mostra `owner_override: true` somente quando encontra essa decisão
no registro durável de uma tentativa para o pedido exato. `result` informa
se ela foi aplicada, revertida ou ainda exige reconciliação. Uma recusa,
expiração ou aprovação ainda sem tentativa não marca a decisão como consumida.

A operação nativa `sudo-mode` permanece no esquema 1 e exige risco alto,
parecer favorável e aceite autenticado. Valida o único caminho autorizado,
mantém conteúdo e titularidade, muda o modo de 0640 para 0440 e compara a
política efetiva. O recibo registra o hash do controlador e a conferência da
imagem final sem copiar o conteúdo da regra.

### Conferência antes de pedir a troca

Nas trocas do controlador pelo esquema 3, ao chegar a vez da reserva, uma
sonda fixa inicia o Bash isolado sem privilégios. Ela usa as restrições da
troca e exige uma resposta exata em até 15 segundos. Nenhum script do plano
roda nessa etapa. A falha `controller_executor_probe_failed` interrompe o
envio antes de registrar um pedido ou uma tentativa. Confira o serviço antes
de retomar pelo mesmo ID. A retomada de um pedido registrado não repete a
sonda. O controlador instalado conduz a troca. Na primeira atualização de
uma versão sem a sonda, confira a unidade em bancada antes do envio.

Após o aceite, a reserva e o diretório do plano registram cada chamada
de `ready`. Uma chamada pode executar o `precheck` isolado várias vezes.
A prova reúne os hashes de início, término e logs e os vínculos com o
pedido, a reserva, o programa e o plano. A fila preserva um registro
antes de iniciar a unidade.

Se houver interrupção, consulte `status ID`, o recibo e a reserva original.
Com aprovação vigente, só retome pela mesma reserva após conferir a prova,
a imagem e a ausência de unidades em execução. A retomada preserva os
resultados anteriores e confere de novo as condições que podem mudar.
Uma cópia de retorno sem tentativa não justifica `rollback`. Se o prazo
vencer entre a intenção e a tentativa, confira se a fila registrou o
encerramento sem instalação. Uma interrupção sem prova de encerramento
exige conciliação. Depois que
vencerem a reserva e a decisão, a fila só encerra a pré-verificação sem
tentativa se as provas estiverem completas e a base permanecer intacta.
Uma correção elegível preserva o histórico e exige nova decisão.

Se o prazo vencer antes de iniciar a unidade, o controlador guarda o
encerramento sem execução. Uma recusa autenticada de um pedido novo
pode liberar a reserva que ainda não começou. Os registros de chamadas
anteriores permanecem no plano. Se um registro novo perder o vínculo com
a reserva, `status` e `receipt` indicam `reconcile`. Um recibo antigo
sem esses registros continua legível.

Ao atualizar a partir de uma versão que permite pedidos simultâneos em
alvos diferentes, combine uma janela exclusiva com os outros operadores.
Confira a fila e os pedidos aprovados sem tentativa antes da reserva e de
novo antes do envio. Adie a troca se houver outro pedido ativo. Mantenha
a janela até confirmar o resultado pelo ID da troca.

Com `reconcile` ou `precheck_closure_unproven`, preserve os registros do
plano e da fila. Confira a unidade e compare os arquivos com a evidência
original. Se faltarem registros, mantenha o bloqueio para recuperação
administrativa com a prova original. Não recrie recibos, libere a reserva
manualmente ou tente uma instalação diferente.

Uma troca compatível pode prosseguir durante a vigência de uma decisão
já consumida. O controlador confere o aceite autenticado, o vínculo com
a versão que o consumiu e o resultado aplicado da tentativa exata.
Quando a reserva guarda o hash da tentativa, ele precisa conferir.
Se outra versão já sucedeu àquela, exige a prova da sucessão. Uma recusa só
dispensa o pedido em aberto quando for autenticada.

### Unidades isoladas e chamadas negadas

As fases isoladas do sucessor negam chamadas de rede com `SystemCallFilter`.
Sem um erro definido, o systemd encerra o processo na primeira chamada negada.
No ARM64 da casa, o Bash sonda `socket` e `getpeername` ao iniciar e morria
com `SIGSYS` antes do `precheck`. O controlador com esse defeito não conseguia
instalar a própria correção.

O systemd aplica a pasta `raspberry-admin-approval-.service.d` a toda unidade
com esse prefixo, inclusive as criadas por `systemd-run`. O arquivo
`50-denied-call-errno.conf` define `SystemCallErrorNumber=EPERM`. As chamadas
continuam negadas e passam a devolver erro. A lista negada fica no controlador.
Sem filtro, a opção não tem efeito.
O filtro do executor também define `EPERM` para `socket` e `getpeername`.

O arquivo fica em `/etc/systemd/system/raspberry-admin-approval-.service.d/`,
`0644 root:root`, e exige `systemctl daemon-reload`. Entra por um plano próprio
de domínio `access` e risco alto. Mantenha-o instalado enquanto o controlador
em uso ou o da janela de volta não definir o erro no próprio filtro. Para
recuperar um controlador preso nesse ponto:

1. Confirme no registro do kernel `sig=31` e a chamada negada.
2. Instale o ajuste por um plano aprovado e confira a sondagem isolada.
3. Abra uma reserva nova e peça outra decisão para o mesmo plano do sucessor.
   Uma aprovação vencida não vale.

## Instalação

A instalação é uma mudança de acesso, de alto risco. Ela troca
`/usr/local/lib/raspberry-nodered-owner/owner_mobile.py`, instala
`/usr/local/lib/raspberry-admin-approval/admin_approval.py` e o comando
`/usr/local/sbin/raspberry-admin-approval`, e cria
`/var/lib/raspberry-admin-approval` com permissão `0700`. Todos pertencem ao
root. Instale o transporte antes do programa, pois a versão anterior recusa
pedidos com domínio. Credenciais, cadastro do proprietário e unidades systemd
não mudam. Para reverter, espere os pedidos abertos vencerem, restaure o `owner_mobile.py` anterior e remova os dois arquivos novos.
