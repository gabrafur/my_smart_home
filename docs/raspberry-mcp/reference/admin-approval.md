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
  e `deployment`. Todo o resto é alto e pede duas confirmações, em dois avisos separados. "Recusar" vale em qualquer um deles.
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
- Declare painéis com ações como `high`, salvo a reordenação comprovada pela
  regra local abaixo. O programa confere caminhos e metadados. A autoria e a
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

## Ordem das seções de um painel

A regra só vale onde o proprietário a adotou em um plano de acesso de risco
alto, com revisão independente e as duas confirmações. Confira o recibo e a
versão instalada do guia. Sem essa prova, mantenha `high` em painéis com ações.

Em um novo plano `home-assistant`, use `medium` para mudar **apenas a ordem
de seções inteiras na mesma vista**, se todos os arquivos atenderem às
condições abaixo. O proprietário confirma uma vez. Não reclassifique planos
anteriores nem reaproveite aprovações.

1. Compare os YAML existentes na casa e os candidatos finais pelos hashes do
   plano. Preserve caminhos, proprietários, grupos, permissões e todos os
   testes. Não inclua scripts, outros alvos, criação ou remoção de arquivo.
2. Prove a equivalência do YAML completo, preservando tipos, multiplicidade,
   ordem interna e o restante de cada vista. Só a ordem das seções pode
   mudar. Recuse inclusões, referências indiretas ou interpretação ambígua.
3. Anexe a prova à revisão do plano exato. Confira a prévia no celular e no
   computador, a visibilidade, os comandos implícitos e a posição de cada
   controle sensível. Mantenha `high` se mudar o alcance de um comando físico,
   de acesso ou de segurança, se houver risco adicional de toque acidental,
   efeito operacional ou qualquer dúvida.

Uma mudança de ação, entidade, confirmação ou comportamento continua em
`high`. A seleção de evidências de revisão do Node-RED não faz parte dessa
exceção. Se o mesmo dossiê já estiver selecionado e íntegro, confirme a base e
a política atuais e dispense a reinstalação. As admissões e aprovações do
fluxo continuam obrigatórias.

## Troca de dossiê do Node-RED

Trocar só o dossiê que os revisores leem não pede plano nem aprovação. Use
`ssh raspberry sudo raspberry-nodered-dossier select PERFIL_SHA256 "Claude Code" < perfil.tar.gz`.
Sem arquivo (`< /dev/null`), o comando seleciona de novo um dossiê já instalado.
`status` mostra o selecionado e se ele serve ao fluxo atual.

O comando valida o dossiê com os programas instalados e recusa durante rodada
aberta ou implantação sem recibo. Não substitui nem apaga dossiês e volta à
seleção anterior se a conferência falhar. Em recusa, corrija a causa; não troque
os arquivos por outro meio. Os dois pareceres e a decisão do proprietário sobre
o fluxo continuam obrigatórios. Uma entrega que também instale outros arquivos
segue em um plano conjunto.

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

## Instalação

A instalação é uma mudança de acesso, de alto risco. Ela troca
`/usr/local/lib/raspberry-nodered-owner/owner_mobile.py`, instala
`/usr/local/lib/raspberry-admin-approval/admin_approval.py` e o comando
`/usr/local/sbin/raspberry-admin-approval`, e cria
`/var/lib/raspberry-admin-approval` com permissão `0700`. Todos pertencem ao
root. Instale o transporte antes do programa, pois a versão anterior recusa
pedidos com domínio. Credenciais, cadastro do proprietário e unidades systemd
não mudam. Para reverter, espere os pedidos abertos vencerem, restaure o `owner_mobile.py` anterior e remova os dois arquivos novos.
