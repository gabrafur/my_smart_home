# Reautenticação manual do iCloud

[Português (principal)](ICLOUD_MANUAL_AUTH.md) · [English](ICLOUD_MANUAL_AUTH.en.md)

`homeassistant/custom_components/icloud/` adapta a integração nativa, preservando
seu domínio, config entry, serviços, plataformas e armazenamento de sessão em
`/config/.storage/icloud`. Não cria outra conta nem substitui dados do usuário.

Inicialização e polling tentam reutilizar a sessão salva. Quando ela expira ou
aguarda recuperação, a integração pode fazer uma tentativa de login normal com
as credenciais já configuradas, sem solicitar código. A opção da config entry
`automatic_session_recovery` é booleana e tem padrão `true`; `false` mantém a
recuperação somente manual. A tentativa usa diretamente o SRP nativo com a senha
salva, sem repetir primeiro o token expirado. Um desafio identificado nessa
tentativa, resultado desconhecido ou falha de autenticação aguarda o usuário.

O cliente usa `pause_2fa=True` e bloqueia `request_2fa_code()` e fallback SMS
automáticos. Se o login terminar sem desafio adicional, a sessão volta a ser
usada normalmente. Se exigir confirmação adicional, o fluxo aguarda o usuário.
Abrir formulário, restaurar a entrada ou informar código inválido não solicita
outro OTP. Credenciais e códigos não entram nos diagnósticos.

A tentativa silenciosa grava um checkpoint antes do acesso ao provedor. Falha
de transporte ou resposta desconhecida preserva a incerteza através de restart,
sem repetir o login. O estado de autenticação mantém seu formato; um Store
separado `icloud_silent_recovery.<entry_id>` registra somente versão e o booleano
`primary_attempted`. O marcador é gravado antes do efeito. Ele é liberado quando
uma sessão anteriormente válida expira de forma confirmada ou quando o incidente
é encerrado após setup autenticado completo: conta nativa, coordenadores,
plataformas e cache de fotos carregados, sem desafio pendente. Isso também vale
para recuperação pela interface; aceitar apenas o token não libera o marcador.
Falha em qualquer etapa preserva a tentativa consumida. Restaurar o estado ou
reiniciar, por si só, não o libera; rollback preserva os dois arquivos.
O backoff nativo de transporte do cache é
independente dessa tentativa de login.

Falhas tipadas de transporte que chegam ao setup, incluindo DNS, conexão e timeout
encapsulados, viram `ConfigEntryNotReady` para o backoff do Home Assistant. Erros
sem causa de transporte não são classificados pelo texto da mensagem. O retry
não repete login nem autoriza envio de código. Falha ao carregar a proteção persistida
interrompe o setup antes de criar um cliente.

O reparo de autenticação só é encerrado após setup completo, plataformas
carregadas, sessão válida e ausência de desafio. Apenas os fluxos de
reautenticação dessa mesma entrada são encerrados; outros reparos são preservados.

Se o token passar pela validação e o serviço de dispositivos rejeitar a
autenticação durante o setup, a mesma tentativa única com senha salva é usada.
Após sucesso, o setup nativo é repetido uma vez; nova rejeição aguarda o usuário.

Quando for necessário reautenticar:

1. Abra **Configurações → Dispositivos e serviços → Apple iCloud → Reautenticar**.
   Abrir o reparo apenas mostra o formulário.
2. Envie o formulário de reautenticação para preparar a sessão. Essa etapa carrega
   o contexto do desafio, mas não envia código automaticamente.
3. Quando houver um desafio disponível, escolha **Solicitar um novo código de
   verificação** e envie uma única vez. Na modalidade 2SA, selecione explicitamente
   o dispositivo confiável apresentado pelo fluxo.
4. Somente após confirmação do envio, informe o código no formulário correspondente.
   O formulário já não oferece uma nova solicitação durante esse desafio.

Código vazio ou inválido não dispara outro envio. Em timeout ou resultado de
entrega desconhecido, o estado persistido bloqueia repetição, inclusive após
reinício: reconcilie o resultado antes de tentar novamente. Nesse estado o
formulário mostra a confirmação **Conferi: nenhum código de verificação está
pendente**. Marcada e enviada, ela só registra a decisão do proprietário e volta
o portão para aguardar ação, sem contatar a Apple; o envio seguinte é a única
nova tentativa. A recuperação automática continua consumida. Antes de 17/11 não
havia saída desse estado: uma recuperação silenciosa ambígua (02:58) deixou o
formulário bloqueado em definitivo. Formulários antigos
não podem atuar sobre uma entrada que já foi recarregada. Se o provedor exigir
chave de segurança ou não oferecer uma rota compatível, não há garantia de OTP.

O fluxo só conclui a reautenticação depois do reload e da fase `entry_ready`.
Esse estado comprova prontidão local; não comprova sozinho sincronização recente
com a Apple. Sessões e tokens continuam sob armazenamento da biblioteca.

## Reparo manual para uma entrada compartilhada

A [candidata de reautenticação](../scripts/raspberry-mcp/icloud-waiting-repair-candidate/manifest.json) trata a entrada que chega a `waiting_for_user` com `delivery_unknown` e fica sem um formulário acessível. Depois de carregar a correção, o Home Assistant oferece um formulário por entrada iCloud carregada, mesmo quando dois perfis de presença usam a mesma conta. Abrir o formulário não solicita login, código nem posição. Cancelar mantém o bloqueio e as atualizações seguintes dessa entrada não reabrem o formulário.

O pacote no repositório é uma proposta para cadastro. Antes da publicação, confira a base, os hashes dos arquivos e o patch inverso do manifesto. O executor precisa admitir o contêiner e a imagem atuais e reconhecer o formato da prova que o adaptador emite. Valide a revisão cadastrada com `validate_icloud_deployment` e obtenha a confirmação da interface para aplicar. Se o contêiner fixado já foi substituído, a inspeção falha antes da comparação da base. O patch de diagnóstico do MCP dá a essa falha o código `sealed_container_inspection_failed`.

Para o aceite, abra o reparo da entrada em **Configurações → Dispositivos e serviços**, confirme que só há um formulário para a conta e cancele. Verifique que o estado continua bloqueado. Após reautenticar manualmente, compare em cada perfil a hora original da posição do Buscar com a hora anterior. Observe a seleção do iCloud quando o aplicativo perder a elegibilidade em uso normal. A hora de atualização de uma entidade, sozinha, não comprova uma posição nova.

Para reverter, confira os hashes de destino e use a reversão vinculada à mesma publicação pela rota aprovada. Restaure o arquivo do adaptador, preserve os três armazenamentos de autenticação e confira o hash original e a prova do código carregado. O teste acompanha a árvore de fontes. O pacote não instala jobs nem altera o pré-voo diário de compatibilidade da imagem.

## Compatibilidade e manutenção

Compatibilidade revisada para Home Assistant Core 2026.10.1/2026.10.4 com pyicloud 2.7.0 e Core 2026.11.0/2026.11.1/2026.11.2 com pyicloud 2026.10.1 e Core 2026.12.0 com pyicloud 2026.11.1. A revisão instalada deve preservar o par de versões; rollback exige restaurar também o manifesto e o overlay correspondentes.
`manual_auth.ManualOtpService` é um nome de compatibilidade para `GuardedService`;
`config_flow.py` registra `ManualIcloudFlow`, implementado em `manual_flow.py`.
O adaptador substitui a fábrica de cliente em `account` e usa um fluxo local
protegido. Não troca a fábrica global do fluxo nativo. `auth_gate.py` mantém a
política persistida e `native_bridge.py` adapta as interfaces nativas.

As plataformas só são carregadas quando a sessão está pronta. Uma entrada
aguardando ação manual pode ser descarregada sem tentar remover plataformas que
não foram carregadas. As proteções locais não alteram arquivos da imagem nem
outros consumidores de pyicloud.

```sh
scripts/run-resource-safe.sh python3 -m unittest discover -s homeassistant/tests -p 'test_icloud*.py'
```

Os testes carregam o pacote local real com fronteiras HA/pyicloud simuladas e
bloqueiam sockets externos. Exercitam estado persistido, abertura sem efeito,
preparação sem envio, entrega única, código inválido, resultado incerto, wiring e
retry de transporte. `test_icloud_silent_recovery.py` cobre a tentativa com senha,
o marcador através de restart, expiração posterior e rejeição do serviço após
validação do token. Os testes de reparo impedem encerramento antes do setup
completo ou para outra entrada. Rodam no host sem instalar Home Assistant ou pyicloud e não
substituem a compatibilidade nativa: após atualizar versões, valide também na
imagem fixada, isolada, sem rede e sem mounts de dados privados.
A classe `NativeRuntimeContractTest` mantém os casos de compatibilidade real;
ela é pulada somente quando o runtime nativo não está instalado e deve ser
executada na imagem isolada, além dos casos simulados do host.

Recursos de interface e licença têm proveniência em `upstream.json` e
`LICENSE.upstream`. Uma implantação exige conferir hashes, guardar cópias
recuperáveis e reiniciar somente o Home Assistant quando necessário para carregar
o código aprovado. Rollback deve usar o pacote verificado da operação e preservar
`.storage`; não remova a integração como tentativa de renovar autenticação.

## Reinício seguro e botões manuais

Os cinco gatilhos `input_button` do Node-RED usam `ignorePrevStateNull: true`
e `outputInitially: false`. Restaurar uma entidade no início do Home Assistant
produz `old_state: null`; isso não é um clique. `ignorePrevStateUnknown: false`
preserva o primeiro clique real, pois um botão ainda não usado já existe com
estado `unknown`. A restauração nunca deve iniciar lock/unlock, refresh do
veículo, manutenção de armazenamento ou revisão documental.

As fontes geradoras mantêm esse contrato. Para reaplicá-lo sem reorganizar os
canvases, use `node nodered/tools/install-input-button-restoration-guards.mjs`,
seguido dos gates normais de observabilidade e layout. Execute
`node nodered/tools/test-input-button-restoration.mjs` para reproduzir três
restaurações, primeiro clique, duplicata, entidade alheia e desconexão no
controlador nativo instalado, sem chamar serviços nem dispositivos. Os testes
dry-run dos tabs cobrem o restante do caminho de decisão e a fronteira de efeitos.

## Verificação antes de atualizar a imagem

O atualizador executa `scripts/icloud-image-preflight.py` na imagem candidata
fixada por digest, antes de escrever o Compose ou recriar o Home Assistant.
O container transitório não tem rede, privilégios nem configuração residencial;
somente o verificador e `device_owner.py` são montados para leitura. O processo
também fixa limites próprios de memória virtual, CPU, arquivos e duração, pois
este host não oferece controle de memória por cgroup.

Uma versão fora da lista só é admitida quando todos os arquivos nativos do iCloud
(menos traduções) são idênticos, byte a byte, a uma fonte revisada em
`REVIEWED_NATIVE_SOURCES` (Core 2026.11.2 ou 2026.12.0) e o pyicloud é
idêntico ao revisado com essa mesma fonte (`admission=identical_reviewed_source`). O mesmo teste de conteúdo é
repetido no adaptador ao iniciar o Home Assistant. Qualquer arquivo novo, alterado
ou ausente, hash de construtor divergente, versão diferente de pyicloud ou falha
de coleta continua bloqueando a promoção. Não remover a allowlist nem trocar os
hashes revisados para aceitar código novo. O modo dry-run informa `not_checked`
e não inicia container nem comprova compatibilidade. Outros serviços não
precisam desse verificador específico do iCloud.

A revisão de 2026.10.4 comparou os 15 arquivos do diretório iCloud da imagem
com os blobs do commit oficial identificado em `upstream.json`; não houve
mudança nesse diretório desde a base revisada. O hash do construtor permanece
obrigatório. A provenance original de 2026.10.1 e a licença foram preservadas;
`validated_compatibility` registra a nova revisão sem reescrever essa base.

Depois de carregar o código, conferir prova nova do processo HA com nonce e
revisão correspondentes, `ha_running` e `manual_auth_guard_loaded`. Uma prova
anterior ao início do processo não serve. `entry_waiting_user` comprova a espera
protegida, e não sessão Apple pronta: o usuário ainda deve concluir a autenticação
manual no Home Assistant. Não enviar OTP por automação nem apagar `.storage`.
HTTP 200, carregamento do guard e sincronização remota são evidências distintas.


## Transporte da sessão salva e concorrência

A validação de token salvo preserva `probe_cached_session` ou `session_valid`
quando encontra uma falha de transporte tipada, inclusive encapsulada numa
exceção da API. A conversão ocorre antes do catch nativo que apagava essa causa.
Setup usa o backoff existente do HA; keep-alive aguarda seu próximo ciclo, sem
retry imediato. Não há login primário, renovação autenticada ou OTP nesse caminho.

O gate serializa a validação e oferece um snapshot sob lock para outros
consumidores. Uma validação concorrente adia o trabalho em vez de interpretar
o checkpoint temporário como sessão expirada. O contexto da própria validação
e a submissão manual não tentam adquirir novamente o mesmo lock.

Expiração confirmada permite a única tentativa com senha salva descrita acima.
Desafio após essa tentativa, causa desconhecida e entrega incerta continuam
bloqueados. Um estado legado de autenticação primária pode receber essa tentativa
somente se ainda não existir o marcador; códigos já solicitados são preservados. O teste
`test_icloud_cached_transport.py` cobre transporte encapsulado, recuperação no
próximo ciclo, expiração, concorrência e preservação do OTP manual. O modelo do
provider no teste público não substitui o ensaio isolado da biblioteca nativa.
Uma prova de código carregado confirma a versão; não comprova recuperação Apple.

## Adaptação ao Core 2026.11.0

O construtor de dispositivo mantém o hash revisado, mas a conta nativa passou
a tratar erros de autenticação internamente. O overlay persiste o estado de
desafio antes de delegar esse tratamento, impedindo polling/autenticação em
segundo plano enquanto o usuário deve concluir o OTP. A exceção tipada de
transporte do pyicloud continua sendo conectividade, sem consumir uma nova
tentativa de senha. O retorno `None` do unload nativo concluído é aceito;
`False` continua significando falha.

A proveniência registra o commit da tag leve e hashes dos 19 arquivos nativos
comparados à imagem, preservando licença e base histórica. As traduções da
imagem são artefatos gerados; não são apresentadas como blobs dessa tag.
Testes de compatibilidade reais continuam isolados, sem rede ou credenciais
residenciais. A validação de configuração pode usar cópias dos registros em
tmpfs, preservando os originais em somente leitura, pois o Core migra o
formato do registro durante a checagem. Dependências binárias dessa validação
precisam de tmpfs executável próprio; nenhum serviço restaurado é iniciado.

## Compatibilidade Core 2026.11.1

A revisão de 2026.11.1 comparou os 19 arquivos nativos de código e recursos
com o commit oficial registrado em `upstream.json`, sem divergências. Não há
mudanças nesses arquivos nem em `pyicloud/base.py` em relação a 2026.11.0;
seis traduções nativas mudaram. A licença upstream permanece idêntica.
O preflight isolado e os seis testes de contrato nativo passaram na imagem
fixada, sem rede ou configuração residencial. A allowlist continua explícita
e o hash do construtor e a versão de pyicloud continuam obrigatórios.
Essa revisão não comprova atualização nem autenticação em produção.

## Compatibilidade Core 2026.11.2

A atualização diária de 17/11 parou com `unsupported_icloud_core_version`:
a imagem nova trazia o Core 2026.11.2, fora da allowlist. A revisão comparou
os 19 arquivos nativos com o commit oficial da tag (`ff5d56b`), sem
divergências e sem mudanças de código em relação a 2026.11.1; só as traduções
`pt` e `sv` mudaram. Os arquivos do pyicloud 2026.10.1 são idênticos aos da
imagem anterior e a licença upstream não mudou. O preflight isolado, sem rede,
configuração residencial ou autenticação Apple, retornou `compatible` com o
mesmo hash de construtor. A próxima versão continua bloqueada até nova revisão.

Em 24/11 o Core 2026.11.3 parou na mesma trava com código idêntico: só as
traduções `ja`, `nl`, `sk` e `sv` mudaram. Desde então a igualdade de conteúdo
admite esse caso sem edição manual; código diferente exige nova revisão.

## Compatibilidade Core 2026.12.0

A atualização diária de 03/12 parou com `unsupported_icloud_core_version`: a
imagem nova trazia o Core 2026.12.0 com código iCloud diferente e pyicloud
2026.11.1, como o gate exige. Os 19 arquivos nativos coincidem byte a byte com
o commit da tag leve (`7574142`) e a licença upstream não mudou. O pyicloud da
imagem é idêntico ao wheel oficial do PyPI. O hash do construtor não mudou,
então o delta do proprietário continua aplicável sem alteração, e todos os
métodos privados do pyicloud usados pelo overlay continuam presentes.

Mudanças nativas revisadas: o Find My passou a reutilizar a sessão salva antes
de um único login forçado; as duas chamadas passam pelo `authenticate` guardado,
e um teste de contrato nativo prova uma única tentativa com senha salva e
nenhum OTP quando o token novo valida. Se a Apple rejeitar de imediato o
token recém-emitido, isso continua sendo o mesmo incidente: o gate só abre um
novo incidente (e uma nova tentativa com senha) depois que o token da última
recuperação validou ao menos uma vez em ciclo posterior ou que o setup completo
confirmou a conta. Após restart com tentativa aberta, a mesma exigência vale
até a primeira validação. O formato persistido do marcador não mudou.

O Core agora remove do registro os dispositivos que a Apple deixa de informar,
somente após uma lista completa; com o gate pausando o polling,
`update_devices` retorna antes dessa remoção. O overlay ignora a remoção quando
o relatório vem vazio (`ICLOUD_DEVICE_REGISTRY_KEPT reason=empty_device_report`):
uma conta com Find My respondendo nunca tem zero aparelhos. Aparelho ausente de
uma lista não vazia continua sendo removido como no upstream.
Fixes de localização marcados `isOld` e mais velhos que 1,5 × o intervalo
máximo passam a ficar `unknown`.

O manifesto do overlay exigia `pyicloud==2026.10.1`; no Core 2026.12.0 o Home
Assistant reinstalaria essa versão dentro do container. O requisito passou a
ser a faixa `>=2026.10.1,<=2026.11.1`, satisfeita pelas duas imagens revisadas
sem instalação; a exatidão por Core continua no preflight. As fontes revisadas
ficam em `REVIEWED_NATIVE_SOURCES`, cada uma ligada ao seu pyicloud, para que
o 2026.11.3 em execução continue admitido até a troca. O preflight isolado
retornou `compatible` nas duas imagens e 127 testes, incluindo o contrato
nativo real, passaram em ambas sem rede, configuração residencial ou Apple.

## Rejeição de sessão durante polling

O caminho nativo `_ask_to_authenticate` trata rejeições do serviço de
dispositivos dentro do polling. O adaptador intercepta uma sessão rejeitada
confirmada antes de o Core descartar o cliente e abrir o formulário de senha.
Uma sessão antes válida pode usar a tentativa persistida de recuperação com
a senha já configurada. Sucesso mantém o cliente e o agendamento nativo;
uma segunda rejeição não repete o login. Desafios OTP, termos, falhas de
transporte e códigos HTTP sem classificação de autenticação não autorizam
um novo login por esse caminho. Cookies, confiança e o formato dos Stores
são preservados. O teste nativo reproduz a rejeição no `keep_alive` real.

## Recuperação solicitada pelo refresh de localização

Os dois efeitos iCloud do canvas `localizacao_pessoas` enviam
`data.recover_session=true` pelo binding lógico existente. A conta continua
fixada pelo binding privado; a chamada não recebe senha, token ou código.
O Home Assistant só usa essa autorização após rejeição tipada de sessão ou
quando o cliente da conta não existe. Falhas de transporte e erros desconhecidos
não viram permissão de login. As chamadas da mesma entrada rodam uma de cada
vez sob um lock por entrada, e a seguinte reutiliza o cliente que a primeira
recuperação carregou. A chamada com recuperação procura a entrada em qualquer
estado e só a usa depois de obter o lock e encontrá-la carregada. Antes, o Node-RED
pedia o refresh dos dois moradores ao mesmo tempo, e em 27/11/2026 a segunda
chamada chegou enquanto a primeira recarregava a entrada. Ela respondeu
`iCloud location refresh provider is unavailable` e abriu um aviso de falha
de fluxo, embora a renovação tivesse funcionado. Se a entrada continuar
descarregada depois da espera, o código é `ICLOUD_SESSION_RECOVERY_UNAVAILABLE`.

A recuperação renova o token salvo por `accountLogin`, preservando cookies e
confiança. Se o token expirou de fato, continua valendo o orçamento separado
de uma tentativa com a senha salva. Um Store `icloud_cached_recovery` registra
`attempted` antes da renovação: reinício ou resposta incerta não repetem o
efeito. O marcador só é liberado após setup autenticado completo, com plataformas
carregadas. A entrada iCloud é recarregada uma vez e uma leitura posterior do
serviço confirma o resultado; aceitar o token sozinho não comprova recuperação.

Um desafio real retorna `ICLOUD_OTP_REQUIRED`, mantém a espera persistida e
não envia código nem faz novo login. A preparação da tela manual só é reaberta
por envio explícito do formulário; receber ou abrir o aviso não solicita OTP.
O handler Node-RED mostra essa espera, preservando os gates e o dry-run do
fluxo de localização. A correção não simula expiração da conta residencial.
