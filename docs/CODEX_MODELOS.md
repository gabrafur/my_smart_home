# Modelos do Codex: sempre o mais novo da categoria

[Português (principal)](CODEX_MODELOS.md) · [English](CODEX_MODELOS.en.md)

Os modelos do Codex são escolhidos por **categoria** (Luna, Terra, Sol, Astra), não por
versão fixa. A regra é usar sempre o modelo mais novo da categoria escolhida. Uma etapa
noturna em `atualizacoes_diarias` mantém isso atualizado sem intervenção.

## Escolha explícita em tarefas e revisões

A política canônica em [codex-general.md](../.codex/instructions/codex-general.md)
vale no Codex e no Claude Code. Antes da primeira inferência, escolha o modelo
mais econômico e o esforço proporcional ao papel (tarefa, autoria, revisão
ou verificação), com base no catálogo e nos controles suportados pelo cliente.
Não herde automaticamente a última escolha da interface; Astra e a categoria
mais cara do Claude são excepcionais. Registre o perfil solicitado e confira
o efetivo. Revise de forma independente com perfil próprio, salvo quando o
contrato protegido exigir paridade: nesse caso, escolha previamente o perfil
comum adequado e mantenha a verificação selada.

Tanto o Codex quanto o Claude Code podem validar mudanças, executar os testes
obrigatórios e fazer revisão independente em outra thread somente de leitura.
Escolha conforme acesso, evidências, custo e risco. Registre comandos,
resultados e limitações. Preserve verificações, aprovações e revisores
obrigatórios. Quando houver paridade, escolha o mesmo modelo e esforço para
autoria e revisão antes de iniciar a autoria. Outro provedor pode complementar
essa revisão sem substituí-la.

O cartão do Home Assistant começa no modo automático. A categoria e o esforço
manuais valem para um envio bem-sucedido. Recarregar restaura só o rascunho.
A ponte consulta o catálogo visível do Codex e escolhe a versão compatível mais
recente da família. Antes de enviar ao Claude Code, consulta o catálogo do
cliente e resolve Haiku para tarefas simples (low) ou Sonnet para engenharia
e revisão (medium) e alto risco (high). Se o perfil não estiver disponível,
a ponte interrompe o envio. A versão resolvida e o esforço ficam fixos na
sessão. A resposta separa o pedido dos valores
observados. Dados ausentes ficam nulos. As chaves de sessão separam perfis.
As regras em `ia-bridge/model-routing.js` estimam a complexidade pelo texto.
Não concedem autoridade nem selecionam Astra ou Opus. Casos excepcionais
exigem escolha deliberada com motivo técnico em um cliente compatível.

Para o executor isolado da Eva, rode
`python3 scripts/raspberry-mcp/eva-routing/build.py BASE OUTPUT` em um PC
isolado, com o par exato de fontes revisadas em cópia offline e um novo
diretório de saída. O gerador confere os dois hashes de entrada. Preserve a
exportação histórica do runtime. Submeta os três arquivos a revisão independente
e use a aprovação administrativa com base recuperável, decisão autenticada do
proprietário e leitura de retorno. Publicar no Git não instala o executor nem
reconstrói a ponte.

Antes da criação, o executor consulta `model/list` e avalia objetivo e critérios
de aceite. Grava a escolha na auditoria antes de `thread/start`. Compare
`requested_profile` e `start_profile_verified` na mesma operação. Abrir a thread
não executa inferência. O vínculo de projeto pode estar confirmado mesmo sem
confirmação do perfil. A retomada registrada precisa corresponder ao perfil
fixado antes de cada `turn/start` explícito. Confira os metadados do turno
correspondente para provar execução. Preserve retomadas anteriores e reconcilie
resultados incertos sem repetir operações.

## Lotes locais de desenvolvimento

Os dois lançadores locais usam [BatchLauncher](../scripts/codex_batch.py).
O adaptador local confiável fornece o método RPC autenticado e a raiz do projeto.
Mantenha o socket, as credenciais e os recibos de sessão em ambiente privado.
Ao recriar um lançador, instale o módulo revisado ao lado do adaptador, confira
o hash com o commit publicado e preserve as verificações de conexão existentes.
Publicar o commit por si só não atualiza uma instalação privada.

| Escolha na criação | Trabalho | Família e esforço |
| --- | --- | --- |
| `simple`, `verify` | Tarefa pequena ou verificação delimitada | Luna / low |
| `batch` (padrão), `review` | Engenharia ou revisão comum | Terra / medium |
| `complex` | Complexidade ou risco alto | Sol / high |
| `--match AUTHOR_ID` | Paridade protegida | Modelo e esforço exatos da autoria |

Passe o nome e as opções para `BatchLauncher(call, cwd).start(name, options)`.
O lançador consulta todas as páginas do catálogo, escolhe o modelo visível
compatível mais recente, confere a resposta de criação e relê a thread. Guarde
o ID, caminho, modelo e esforço retornados. Se a abertura for incerta, reconcilie
o ID antes de repetir. Use `turn(thread_id, text)` para verificar o perfil
vinculado na retomada e enviar explicitamente os dois valores. Uma divergência
impede o envio do turno.

Em trabalho protegido, escolha o perfil comum antes de iniciar a autoria.
Crie outra thread para revisão com `--match`. Preserve os controles de somente
leitura, os revisores e as aprovações exigidas. A opção só iguala o perfil.
Reserve `--keep-protected` (`keep_protected=True`) para continuar o mesmo
trabalho protegido já vinculado ao Astra. Um lote novo exige nova seleção.
Para investigar uso inesperado do Astra, confira o lançador de origem, o recibo
de criação e os metadados do turno. O cliente pode sobrepor o padrão do projeto.
Execute `node --test scripts/codex-batch.test.mjs` para testar o contrato offline.

## Etapa noturna `codex-models`

Às 06:55 o canvas pede a etapa ao host pela ponte de atualizações. O host roda
`scripts/codex-models.mjs refresh`, que:

1. lê o catálogo oficial pelo Codex CLI instalado (`codex debug models`);
2. considera só modelos listados (`visibility: list`) e liberados na API, com nome
   `gpt-<versão>[.<sub>]-<categoria>`;
3. escolhe o mais novo de cada categoria e grava
   `.local-state/codex-models/current.json` (local, fora do Git);
4. avança o `model` padrão de `~/.codex/config.toml` somente dentro da mesma categoria e
   somente para versão mais nova;
5. chama, por `sudo -n` sem argumentos, o helper root
   `/usr/local/sbin/smart-home-codex-model-reconcile` (fonte em
   `scripts/codex-model-reconcile-root.py`).

Catálogo indisponível, inválido ou sem Luna, Terra ou Sol falha fechado. Nesse caso nada é
gravado e os modelos em uso continuam os mesmos. O canvas recebe só nomes de modelos e
códigos estáticos, como
`sol=gpt-6.2-sol config=config_current maintenance=updated reason=none`. Falha real vai ao
observador global.

## Manutenção com acesso total (perfil selado)

O perfil de retomada da manutenção fica em
`/usr/local/lib/raspberry-repair-control/policy.json`. Ele é preso por hash na política de
componentes e no `ExecStart` de `raspberry-component-guard@.service`. O código selado
(`repair_control.py`, `repair_rpc.cjs`) aceita o modelo como dado. Só um nome da categoria
**Sol** é admitido, e a retomada continua exigindo leitura exata do modelo aplicado.

O helper root é o único escritor automático desse campo. Ele:

- aceita `current.json` só como arquivo regular do usuário do repositório, sem escrita de
  grupo/outros e com tamanho limitado;
- exige categoria Sol com raciocínio `high` e nunca faz downgrade (mesma versão:
  `maintenance=current`);
- espera, sem gravar nada, enquanto houver retomada não verificada ou o coordenador de
  tarefas estiver ocupado. A etapa termina com `maintenance=refused` e a próxima noite tenta
  de novo;
- recusa uma cadeia de hashes que já não confere (`custody_chain_drift`);
- regrava, em ordem e de forma atômica, a política de reparo, o pin da política de
  componentes e o literal da unit. Relê cada passo, restaura todos os bytes originais em
  qualquer falha e roda `systemctl daemon-reload`.

Em 2026-12-02 a manutenção passou de `gpt-6.1-sol` para `gpt-6.2-sol` por esse caminho
automático, após o release root `codex-model-r1`.

## Consumidores

- A revisão semanal consulta `codex debug models` na própria conta do agendador.
  Em cada execução considera a versão mais nova de cada família listada para a API,
  com esforço `medium` e sem indicação de descontinuação. Prioriza Luna, depois Terra,
  e reserva Sol para quando nenhum dos dois atende. Essa ordem estima o menor custo
  porque o catálogo não informa preços por token. Uma recusa explícita do provedor
  encerra a execução. A versão recusada fica registrada enquanto continuar elegível
  no catálogo. Na próxima execução o worker pode usar outra família ou uma versão nova.
  Sem candidato, o agente não inicia. No ambiente do worker,
  `node scripts/weekly-docs-review.mjs --check-model` informa apenas a seleção local.
- O worker de merge Kia UVO usa `newestModel("terra", <pin revisado>)`.
- Roteamento de modelos para agentes: `.codex/instructions/codex-general.md`, por categoria.
- `node scripts/codex-models.mjs newest <categoria>` imprime o modelo atual da categoria.

## Teste e validação

No canvas: RESET → TESTE M1 (pedido) → M2 (manutenção avança) → M3 (catálogo
indisponível). Todos chegam ao dry-run sem chamar a ponte.

```sh
node --test scripts/codex-models.test.mjs
python3 -m unittest scripts/test_codex_model_reconcile_root.py
node --test --test-concurrency=1 scripts/daily-update-request.test.mjs
node nodered/tools/test-codex-models-flow.mjs
node scripts/codex-models.mjs refresh --dry-run
```
