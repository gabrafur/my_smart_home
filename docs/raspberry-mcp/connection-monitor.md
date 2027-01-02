# Monitor das conexões de IA

[English version](connection-monitor.en.md)

> Instalado em 02/01/2027: só o verificador e o arquivo de fatos. O fluxo, os sensores, os avisos e a página abaixo vêm
> em implantações seguintes.

A página **Conexões de IA** (`/house-system/ai-connections`, em System) mostra se o Claude, o Claude Duet, o ChatGPT e
os Dots alcançam a casa. O fluxo `monitoramento_conexoes_ia` decide e avisa; os quadros só desenham.

## Os caminhos

| Quem | Caminho | Serviço no Raspberry |
| --- | --- | --- |
| ChatGPT e Dots | Túnel de saída da OpenAI. Nenhuma porta fica aberta. | `raspberry-mcp-tunnel.service` |
| Claude | Tailscale Funnel, porta 443, endereço `/mcp` | `raspberry-mcp-edge.service` (local 8766) |
| Claude Duet | A mesma porta 443, endereço próprio `/duet/mcp`, com tokens próprios | o mesmo edge |
| Cofre no ChatGPT | Outro túnel de saída, só do cofre | `raspberry-vault-tunnel.service` |
| Cofre no Claude | A mesma porta 443, endereço `/cofre` | `raspberry-vault-edge.service` (local 8767) |

Os conectores do Claude só alcançam a porta 443. Por isso cada serviço tem um endereço, e não uma porta pública própria.
Os Dots usam os plugins da conta do ChatGPT. O Raspberry não consegue separar um do outro.

## O que é testado

O programa `scripts/raspberry-mcp/connection-probe/probe.py` só colhe fatos. Ele fica fora do Node-RED porque o contêiner
não alcança o socket do MCP nem as portas locais. Roda com usuário próprio e não grava respostas, argumentos,
endereços nem tokens. A única exceção é a lista de entidades: dela ficam só contagens e os ids das que têm problema.

- **A cada minuto:** serviços ligados, último contato da OpenAI com o túnel e resposta dos endereços do Claude, do Duet e
  do cofre pela internet. Sem token, a resposta saudável é 401: o endereço abriu e pediu login.
- **A cada 15 minutos:** a lista de funções pelos dois caminhos e uma chamada real de cada função de leitura escolhida.
  Uma falha repete o teste antes, até três vezes. Dentro de um teste, a leitura recusada é pedida mais uma vez após um segundo.
- **Vez dos clientes:** o canal MCP aceita quatro conexões. Antes de cada caminho, o teste confere quantas estão em uso. Com
  outro cliente, ou sem resposta do systemd, aquele caminho espera o minuto seguinte e guarda a data do último teste dele.
  Depois de uma hora de espera, só espera se fosse ocupar a última vaga. Os dois caminhos juntos duram no máximo 60
  segundos; o que não deu tempo de medir, ou ainda não foi testado, não conta como falha.
- **Ponte do Claude:** ela atende um pedido por vez. Por isso, por ela o teste só chama funções de resposta curta, e só
  quando ainda cabe a resposta inteira. A lista de entidades é lida pelo caminho do ChatGPT, e o painel usa essa leitura
  também para o Duet, porque a fonte é a mesma. O que ficou sem medir é tentado de novo no minuto seguinte, até três vezes.
- **Quem lê o resultado:** só a conta do verificador, o grupo dela e o administrador, que é como o Home Assistant lê.
- **Arquivos privados:** `facts.py` roda em outra unidade, como administrador mas só com poder de leitura e sem rede. Recusa
  links e deixa só o endereço local de saúde dos túneis e a hora, a função e o resultado de cada uso.
- **Poder do verificador:** o canal do ChatGPT não separa leitura de ação, então a unidade alcança todas as funções. O que
  ela chama é a lista fixa de leituras em `probe.py`. A conta é bloqueada e não pertence aos grupos; só a unidade os tem.
- **Funções que agem** (luzes, portão, roteador, implantação) só são conferidas na lista. O teste nunca as aciona.
- **Uso:** no Claude, no Duet e no cofre do Claude, o registro de chamadas do edge, só com o nome da função e a hora. No ChatGPT, o contador de cada túnel.

## As três perguntas

O primeiro quadro responde, para o **ChatGPT Dots** e o **Claude Duet**, o que o proprietário quer saber de cada um:

| Pergunta | Sim quando | De onde vem |
| --- | --- | --- |
| Está funcionando? | O serviço está ligado e em contato pela internet | Teste de cada minuto |
| Acessa tudo que deveria? | Tem todas as funções esperadas, nenhuma com erro, e lê a lista inteira de entidades | Teste de 15 minutos |
| Faz tudo que você já pediu? | Tem as funções de cada pedido da tabela | Teste de 15 minutos |

- **O que é “deveria”.** Para os Dots, todas as funções que a casa oferece. Para o Duet, as 30 do
  [conector](remote-connector.md#paridade-de-diagnóstico-com-os-dots). A lista do Duet e os pedidos ficam no nó
  `CONFIG: o que cada IA deve alcançar`, no canvas. Pedido novo entra ali, com texto em português e inglês e as funções de que precisa.
- **Respondeu no teste** quer dizer que a função foi chamada e respondeu. **Liberado, sem acionar no teste** vale para o que age na casa
  ou grava: a função está na lista, mas o teste nunca a chama.
- O que falta aparece por nome em **O que falta**. Com o Duet desligado, a conta mostra o acesso que ele teria hoje.
- Agenda, e-mail, PC e rotinas pessoais ficam fora da casa. Este teste não alcança e não responde por eles.
- O filtro de funções que o edge aplica a cada identidade não é medido daqui: o teste lê a lista do gateway que atende o Duet.

## Cada conector em cada aplicativo

O quadro **Conectores** cruza os três conectores com os dois aplicativos. O Duet não existe no ChatGPT, e o quadro diz isso.

| Conector | ChatGPT | Claude |
| --- | --- | --- |
| Projetos e serviços | Contato do túnel da casa | Endereço `/mcp` responde e pede login |
| Duet | Não existe | Endereço `/duet/mcp` responde e pede login |
| Cofre | Contato do túnel do cofre | Endereço `/cofre` responde e pede login |

**Disponível** quer dizer que a casa responde àquele aplicativo. O **último uso** prova que ele de fato entrou. Se o Claude mostrar um
conector com falha e o quadro disser Disponível sem uso recente, a casa não consegue dizer a causa. O `401` prova só que o endereço
respondeu a um acesso sem token. O login e as chamadas autenticadas do aplicativo ficam fora deste teste. Comece por reconectar no aplicativo.

## O que a Eva lê

A cada 15 minutos o teste lê a **lista dinâmica de entidades** inteira, página por página, com `ha_states_read`, pelo
mesmo socket que atende o ChatGPT. O número grande do quadro é o total que o MCP anuncia, o mesmo `exposed` da
[revisão das 06:50](../EXPOSICAO_ENTIDADES_EVA.md). O quadro responde três perguntas:

| Etapa | Pergunta | Problema |
| --- | --- | --- |
| Casa | As entidades têm leitura? | **Fora do ar** (`unavailable`), **sumiu da casa** (na lista, ausente no Home Assistant), **erro na leitura** ou **leitura atrasada** |
| MCP | Todas foram entregues? | Chegaram menos que o total, ou a lista não pôde ser lida |
| Eva | ChatGPT e Claude Duet recebem? | O serviço está fora do ar ou não tem acesso à lista |

- **Sem valor ainda** (`unknown`) é normal em botões, eventos e sensores que esperam o primeiro valor. Não conta como problema.
- Entidade fora do ar não gera aviso aqui: cada aparelho tem o próprio monitor. Uma lista que chega cortada ou não chega
  derruba `ha_states_read` no teste e usa o aviso **Função com falha**.
- **Novas na casa, fora da lista** entram na próxima revisão das 06:50. O que as regras de privacidade excluem não aparece.
- O Claude comum não lê esta lista. O Claude Duet só a lê depois de ligado e com as ferramentas de diagnóstico; antes
  disso o quadro mostra **Desligado** ou **Sem acesso à lista**.

## Atualizar ferramentas

O teste guarda uma impressão da lista: nomes, textos e parâmetros. Quando ela muda, cada serviço precisa ler a lista de novo.

- **ChatGPT e Dots:** a lista só muda quando alguém toca em **Refresh** no plugin. O túnel conta essa leitura. Enquanto
  ela não vem, a página mostra **Atualizar** e chega um aviso. Se o túnel ligou antes da mudança, ele ainda guarda
  a lista antiga: reinicie o túnel antes do Refresh ([procedimento](../EXPOSICAO_ENTIDADES_EVA.md#renovar-o-catálogo-após-mudar-uma-ferramenta)).
- **Claude e Claude Duet:** a documentação pública não descreve um botão equivalente nem diz quando a lista é relida.
  O edge registra quando cada um leu a lista. A página mostra essa hora e, se for anterior à mudança, sugere abrir uma
  conversa nova. Não há aviso no celular para isso.

Uma mudança feita antes de o monitor começar não é vista. A primeira lista lida vira a referência.

## Avisos

Vão para o celular primário e para a central do Home Assistant. A falha precisa durar 2 minutos; o retorno, 1 minuto. O
lembrete vem após 24 horas. No retorno o aviso sai da central.

| Condição | Quando |
| --- | --- |
| Teste parado | Sem fatos novos há 3 minutos |
| Casa não responde | Nenhum dos dois caminhos entrega as funções |
| ChatGPT ou Claude | Serviço parado, sem contato pela internet ou sem funções |
| Cofre no ChatGPT ou no Claude | O cofre está ligado, o conector da casa funciona no mesmo aplicativo e só o do cofre perdeu contato |
| Claude Duet | Estava ligado e foi desligado, ou o endereço dele não abre |
| Função com falha | Uma função que já respondeu parou de responder |
| Claude Duet com acesso incompleto | Está ligado e falta função esperada ou parte da lista de entidades |
| Função sumiu | Saiu da lista sem ter sido aceita no botão do fluxo |
| Ferramentas do ChatGPT | A lista mudou e falta o Refresh |

### Uma causa, um aviso

| O que caiu | Quem avisa | O que fica só no quadro |
| --- | --- | --- |
| Internet da casa | Monitor de internet | Todos os conectores |
| Tailscale | Monitor de VPN, que cita o Claude | Os três conectores do Claude |
| Endereço do Claude inteiro | Um aviso do Claude | Duet e cofre no Claude |
| Contato com a OpenAI | Um aviso do ChatGPT | Cofre no ChatGPT |
| Serviço do cofre parado | `monitoramento_cofre` | Cofre nos dois aplicativos |
| Uma função saiu da lista | Função sumiu | Acesso incompleto do Duet e Refresh do ChatGPT |
| Lista de entidades cortada | Função com falha | Acesso incompleto do Duet |

O limite do plano do Claude avisa só pelo fluxo `uso_claude`, porque é o mesmo para o Claude e o Duet. Um Duet que nunca foi ligado
aparece como **Desligada**, sem alarme.

## Sensores

- `sensor.ai_connections_state`: `ok`, `checking`, `attention`, `failing`, `no_internet`, `no_vpn` ou `stale`. Os horários dos
  atributos são arredondados a 5 minutos para não encher o gravador; o estado muda na hora. As três perguntas saem em
  `chatgpt_access` e `duet_access` (`full`, `partial` ou `unknown`), `chatgpt_missing`, `duet_missing` (funções que faltam), `asks_total`,
  `chatgpt_can` e `duet_can` (pedidos atendidos). Sem leitura do teste, ficam `unknown` ou vazios, nunca “sim”.
- `sensor.ai_connections_connectors`: `ok`, `failing`, `checking`, `no_internet`, `no_vpn` ou `no_reading`. Atributos: `house_chatgpt`,
  `house_claude`, `duet_chatgpt` (sempre `not_applicable`), `duet_claude`, `vault_chatgpt`, `vault_claude`, o último uso de cada um
  (`house_claude_used_at` e os outros quatro) e `checked_at`.
- `sensor.ai_connections_functions`: quantidade de funções e o resultado de cada uma.
- `sensor.ai_connections_entities`: total da lista. Atributos: `delivery` (`ok`, `partial`, `no_reading` ou `stale`),
  `reason`, `tested_at`, `read`, `online`, `offline`, `empty`, `late`, `gone`, `error`, `waiting`, `duet_read` e `duet_complete`. A relação
  `problems` (até 40) serve só ao painel; o MCP não a entrega.

## Limites

- O teste não entra na conta do Claude nem na do ChatGPT. Um login vencido lá dentro só aparece como falta de uso.
- As funções do Claude são testadas pelo gateway local, com a chave restrita de leitura. A parte pública é testada até o
  pedido de login.
- O teste da lista vai até o socket local. Dentro da conta do ChatGPT, o que se mede é o contato do túnel.
- O registro do edge tem tamanho limitado: a contagem de 24 horas pode ficar menor logo após a troca do arquivo.

## Instalar

Só com plano aprovado, nesta ordem:

1. Confirme que as configurações dos dois túneis têm `health.url_file` em `/run/<serviço>/health-url`. Sem isso, o
   contato do ChatGPT aparece como **não medido**, sem alarme falso.
2. Instale o verificador com `connection-probe/install.py` (`prepare`, `apply`, `verify`; `rollback` desfaz) e confira o
   ensaio `probe.py --dry-run`.
3. Implante o fluxo `monitoramento_conexoes_ia` e depois o painel.
4. Atualize o edge residencial para registrar a leitura da lista. É opcional: sem isso, o Claude mostra **Sem registro**.
5. Para ver o último uso do cofre no Claude, instale também a versão nova do cofre, que registra só o nome da função e a hora. O serviço
   do cofre reinicia: é um passo próprio, de risco maior, e no fim confira que o cofre continua destrancado. Sem ele, o quadro mostra **sem registro de uso**.

O Claude Duet está ligado desde 31/12/2026. Ligá-lo é um passo do proprietário: `edge_admin.py enable-duet` ([conector remoto](remote-connector.md)).
