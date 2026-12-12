# Integrações e operação

## Veículo principal / Kia UVO

A integração local de `vehicle_primary`, o intervalo de wake/refresh e as
entidades de viagens são intencionais. Confirme os IDs atuais na configuração
antes de conectá-los a uma automação e consulte
`docs/VEHICLE_PRIMARY_KIA_UVO_INTEGRATION.md` para versões e detalhes de implementação
vigentes.

Wakes manuais e automáticos compartilham o mesmo coordenador e o piso definido
no código; não crie timers paralelos. Movimento significativo pode solicitar
refresh, mas nunca serve sozinho como evidência para ações físicas.

O Node-RED é o único agendador de wakes reais do `vehicle_primary`. O
coordinator `kia_uvo` do Home Assistant continua consultando o cache a cada 15
minutos para publicar as entidades, mas não executa force refresh periódico.
O backend brasileiro aplica backoff progressivo de 15 minutos a 6 horas quando
retorna rate limit; durante esse prazo, polling, wakes e releituras tardias não
fazem novas chamadas. O estado é compartilhado entre recriações do coordinator
durante retry de setup, para que uma nova instância não burle o prazo. O
dashboard e as automações continuam tratando a idade da telemetria como
evidência obrigatória, sem promover cache antigo a estado atual.
Uma recusa HTTP 403 também entra nesse mesmo backoff em todos os endpoints. O
histórico opcional de viagens deve propagar a recusa mesmo que a biblioteca de
upstream a registre e retorne normalmente; republicações internas nunca podem
reabrir a mesma etapa de chegada nem formar um ciclo de chamadas.
O Node-RED sincroniza o deadline publicado pelo Home Assistant inclusive após
restart e liga automaticamente o bypass restrito do motor durante a queda da
API. A recuperação desliga somente uma ativação pertencente à automação; uma
escolha manual já ligada permanece ligada.
Na biblioteca 4.27.2, o refresh token genérico não conhece os atributos e o
formato de bearer do cliente BR. A camada local adapta esse contrato e impede
que um `5091` no refresh dispare login completo na mesma tentativa.
Agendamento, manual, recovery, chegada e movimento convergem no estado
persistente do Node-RED. O ciclo saudável usa 30 minutos quando ambos os
residentes estão em casa e 15 minutos quando algum deles está fora ou near_home.
Uma falha confirmada também usa recuperação a cada 15 minutos, mesmo com ambos
em casa; isso é exceção de recovery, não política normal de presença. Com ambos
em casa, wakes automáticos ficam suspensos entre 00:00 e 05:59. O comando manual
pode antecipar cooldown e pausa noturna, mas nunca atravessa uma chamada em voo.

O retorno de `public_bindings.call` prova somente que o Home Assistant aceitou
a chamada. Um wake só é confirmado quando o timestamp semântico do veículo
avança depois da solicitação e dentro da janela causal de 20 minutos. O instante
da última consulta ao cache não é essa evidência. Dados passivos posteriores
continuam válidos para estacionamento e telemetria, porém não podem transformar
um wake antigo ou falho em sucesso nem deixar o card verde. O dashboard deve
mostrar separadamente há quanto tempo o último wake foi solicitado e quanto
falta para o próximo ciclo ou retry. O alerta de ausência de dados ancora-se no
início contínuo dessa espera: uma segunda transição de morador ou uma nova
tentativa não pode substituir tempo decorrido por contagem de tentativas nem
antecipar a mensagem de 20 minutos.

No backend brasileiro, o wake chama `/ccs2/carstatus` e a telemetria vem depois
de `/latest`. HTTP 200 sozinho não prova aceite: o envelope precisa conter
`retCode=S` e `resCode=0000`. A publicação pode demorar mais que a espera inicial
de 25 segundos; nesse caso, seis rechecks limitados ao cache cobrem os 150
segundos seguintes, renovam autenticação antes de cada leitura e não emitem
outro wake. Ao descarregar a entrada da integração, tarefas pendentes de recheck
e histórico precisam ser canceladas para a instância antiga não continuar
consultando em paralelo.

Falhas do refresh notificam `mobile_primary` e o painel de notificações do Home
Assistant com classe, endpoint e etapa. A deduplicação usa classe mais endpoint:
repetições idênticas são silenciadas, mas uma mudança real gera novo aviso. O
sucesso semântico limpa os detalhes antigos e remove a notificação persistente.
`integration_unavailable` significa especificamente que o serviço
`kia_uvo.update` não existe porque a entrada da integração não carregou; dados
stale, readiness incompleto e wake aceito sem telemetria nova não provam essa
classe de falha.

Atualizações usam `scripts/kia-uvo-safe-update.mjs`: `check` prepara e verifica
a nova versão em staging. O ciclo autorizado do Node-RED pode encaminhar uma
candidata mesclada e auditada ao promotor; a instalação exige checkout limpo,
backup, preservação dos deltas locais, validação de runtime e rollback.
O leitor compartilhado prefere o cadastro Marketplace nativo e só recorre ao
HACS quando o arquivo nativo está ausente. O instalador legado permanece
bloqueado para cadastro nativo até revisão do rollback compartilhado; corrigir
a leitura não comprova auditoria completa nem autoriza repetir recibos falhos.
Veja o [runbook de atualização](../../../docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md).

## Moni Mobile / security_panel

O código da integração Moni Mobile tem fonte canônica no repositório público
[`gabrafur/moni_mobile_home_assistant`](https://github.com/gabrafur/moni_mobile_home_assistant),
sob licença MIT, com cabeçalhos SPDX nos fontes Python. Este monorepo mantém o
package YAML e o helper operacional, mas o diretório de runtime da integração é
instalado pelo HACS e ignorado pelo Git; não reintroduza uma cópia rastreada que
possa divergir. O guia vigente é
[`docs/INTEGRACAO_MONI_MOBILE_INTELBRAS.md`](../../../docs/INTEGRACAO_MONI_MOBILE_INTELBRAS.md).

A extração preservou o schema YAML e o `unique_id` baseado no endpoint para não
duplicar a entidade existente. O código de comando deve permanecer texto para
preservar zeros à esquerda. No protocolo legado observado, a autenticação do
comando usa esse código; usuário e senha continuam no contrato de configuração,
mas não são transmitidos pelo estágio atualmente implementado. Confirme o
código vigente antes de ampliar ou remover esses campos.

O cliente TCP é síncrono por intenção e deve continuar em jobs do executor. O
wire protocol exige AES-ECB com chave fixa e token novo de dois bytes por
conexão; nunca registre credenciais, tokens ou payloads descriptografados, pois
eles podem conter eventos e zonas privadas. A leitura de estado reconhece os
bytes de partição observados e possui fallback textual; uma resposta válida que
não corresponda a esses formatos resulta em `unknown`. Depois de um comando
aceito, a entidade publica estado otimista e o polling posterior o reconcilia.

Distribuições devem passar testes unitários, hassfest e HACS Action sem checks
ignorados antes de uma release. Desde Home Assistant 2026.3, custom integrations
novas distribuem ícones em `custom_components/<domain>/brand/`; não abra PR em
`home-assistant/brands/custom_integrations`, que se tornou legado. Smoke tests
de atualização não incluem armar ou desarmar o `security_panel` sem autorização
explícita para a ação física.

## MQTT

Não altere credenciais manualmente em consumidores individuais. Use
`scripts/rotate-mqtt-password.mjs` e siga
`docs/INSTALACAO_RESTAURACAO_SMART_HOME.md` para sincronizar os serviços sem
expor segredos.

## Armazenamento do host

- Medir novamente antes de atribuir crescimento a Docker: tamanhos lógicos,
  camadas compartilhadas e variação do filesystem não são a mesma medida.
- Pedidos legados de Storage Health e o botão manual continuam somente
  observação; não selecionar categorias padrão do script legado para limpá-los.
- A agenda Node-RED possui rota explícita separada para cache de construção:
  registros privados, imutáveis, não usados há 30 dias, corroborados por duas
  fontes locais; até 32 registros/2 GB e um despacho por 24 horas. Usar somente IDs
  exatos. Imagens de rollback, volumes, backups e bancos ficam fora do escopo.
- Preservar prévia/recibo; resultado incerto exige reconciliação e nunca novo
  envio. A poda pode preservar parte das entradas por dependências: seleção
  lógica não é promessa de bytes físicos recuperados. Não repetir imediatamente.
- Contenção do lock anterior à entrada no executor de cache retorna 75 e adia
  o mesmo pedido. Não confundir essa recusa sem despacho com resultado incerto;
  este último conserva o marcador bloqueado para reconciliação, sem replay.
- Fonte operacional: `docs/RASPBERRY_PI_SYSTEM_HEALTH.md`. Testes e instalação
  precisam ser comprovados separadamente do primeiro ciclo da agenda.

## Bluetooth, Matter e energia

Mudanças de Bluetooth, Matter, D-Bus ou controle de energia devem seguir
`docs/BLUETOOTH_MATTER.md` e `docs/CONTROLE_ENERGIA_HOME_ASSISTANT.md`.
Confirme qualquer ampliação de privilégio, acesso ao host ou ação física.

<!-- memory-record {"id":"permissoes-npm-e-retomada-de-imagens","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"Makefile","sha256":"77cde5f481880c5980034a3ea5b2b2bfd40223bcf3e912a756971e7c8d688438"},{"file":"scripts/docker-auto-update.mjs","sha256":"aafebc3288fa885448a0ec690ac6250e737c6ba29c90f7824d39bda58d8e417c"},{"file":"scripts/docker-auto-update.test.mjs","sha256":"9442b0d7583fe6a487082736a8399f95f1652b6be0c5856e740dcc64ccecef5d"},{"file":"scripts/update-repository-dependency.mjs","sha256":"c6362b185cfbece506857ea37182d872a9f088771b2fe6ee0902da58d6da6ce6"},{"file":"scripts/repository-dependency-update.test.mjs","sha256":"273b99f51b757cb2bdb6b31b6beb7f9f83dce6219813f8e9d4133cb2348f7e62"},{"file":"docs/CONTAINERS.md","sha256":"116a190c71142f9786ce80b90b89df5c57700f36e723a7ea4ac42779e100e958"},{"file":"scripts/docker-update-recovery.mjs","sha256":"13f033adbb46f0e7bedbea8947031fba819fd7ef9292763006e3069c7ad5610c"},{"file":"scripts/docker-update-recovery.test.mjs","sha256":"deae763f743f075a1aace8788bec8088684574b2371e1def32dc8708c7541e38"},{"file":"scripts/container-readiness.mjs","sha256":"c178cd4ff73f20b6d9e189996a62b3bf69d0c52afd00ce7123b5982ce5eb630a"},{"file":"scripts/portainer-readiness.test.mjs","sha256":"5c20ad6f666c1c1ae57603c99fefa60bb763fb56aa9c43cc37432c03bf1b14de"}]} -->
## Permissões npm e retomada de imagens

Instalações de pacotes públicos precisam manter leitura entre os usuários distintos do host e do Node-RED. Os alvos de validação e o instalador de dependências fixam umask 022 durante npm ci; o instalador restaura a máscara privada do chamador mesmo se falhar. Uma validação de imagens que falha antes de recriar o serviço deve restaurar somente a candidata Compose que escreveu, preservando edições concorrentes. Na retomada, compare o ID da imagem realmente usada pelo container com o ID desejado, mesmo quando o digest do Compose já coincide com o canal: arquivo atualizado não comprova deploy.

Após recriação, todos os serviços alterados precisam confirmar prontidão antes do backup Git. Falha ou interrupção mantém registro privado de recuperação e bloqueia novas reconciliações até revisão humana; não fazer downgrade automático sobre dados possivelmente migrados nem limpar imagens em uma tentativa falha. Serviços sem sonda ou healthcheck são bloqueados antes da recriação. O worker roda sem privilégio: gates que dependem de estado privado do root (como o runtime revisado de restauração Zigbee) devem consultar uma projeção legível, aqui a tag Docker, e falhar com motivo estático; ler o pin 0700 diretamente produziu EACCES e `reason=unclassified`. O registro de recuperação não substitui snapshot consistente do estado privado.

O registro de recuperação usa a pasta privada do worker e mantém o bloqueio para registros legados ou temporários interrompidos. Após prontidão, sincroniza um recibo privado antes de remover o registro ativo; não amplia permissões da pasta compartilhada.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-otp-somente-manual","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"homeassistant/custom_components/icloud/manual_auth.py","sha256":"a8c7100346d79a46d68b06819829999b1dca034c3113e882e57e8483ef875d2f"},{"file":"homeassistant/custom_components/icloud/config_flow.py","sha256":"b2e91c19a3f5ebbb1a0d792b74dba8eaa3c1fa8264b311cd9ca539819e9753dc"},{"file":"homeassistant/tests/test_icloud_manual_auth.py","sha256":"45ee7330688031a186f50ee5997e40e0f9199d668a48712d59dd398e481e13c6"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"f2fd7bddeda9ce825c511e6dcf5478d6a83ebe1d358b04f2e2c706e179a65578"},{"file":"homeassistant/tests/test_icloud_silent_recovery.py","sha256":"a4f886c95782b44afabd6d5c009b580145454de9faf9a42b10488860f5af07e7"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/__init__.py","sha256":"a6bd4bfa538f034b4d9ced253680a9484e62489bfc84e7bc3e683674592df3fd"}]} -->
## iCloud com OTP somente por ação manual

A adaptação local preserva domínio, config entry e sessão nativos. Uma expiração confirmada permite uma tentativa de SRP nativo com a senha configurada e pause_2fa=True. Um Store separado grava primary_attempted antes do efeito; reinício isolado não o libera. Expiração confirmada de uma sessão antes válida, cujo token da última recuperação já validou em ciclo posterior, ou setup autenticado completo encerra o incidente recuperado; token rejeitado logo após a emissão continua no mesmo incidente e não gera segundo login; aceitar somente o token ou falhar durante o carregamento não libera o marcador. O fallback request_2fa_code e SMS automáticos são bloqueados mesmo quando chamados pela biblioteca. Desafio após a tentativa aguarda a interface do HA; solicitar código continua exigindo ação explícita. Abrir reparo ou informar OTP inválido não envia outro código. Não apagar .storage nem confiança salva. O reparo só é encerrado após setup completo, plataformas carregadas e ausência de desafio, limitado à mesma entrada. Revalidar o contrato na imagem Core/pyicloud candidata.

No polling, uma rejeição confirmada do serviço de dispositivos é interceptada antes do formulário nativo de senha. A tentativa persistida usa a credencial já configurada e preserva o cliente quando recupera; nova rejeição não repete o login. Desafio OTP, termos e transporte não autorizam essa tentativa. A regressão executa o keep_alive nativo isolado, sem rede. No Core 2026.12.1, a nova tentativa nativa do setup cria um serviço substituto que também passa pelo gate e não repete o login com senha.

O refresh de localização pode autorizar uma renovação do token salvo, com intent separado persistido antes do efeito. Resposta incerta ou OTP conhecido suspendem a renovação; o marcador só é liberado após setup autenticado completo. Preparar a tela de um desafio ainda não entregue exige envio explícito do formulário e não solicita código automaticamente.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-retry-de-transporte-no-setup","category":"LONG_LIVED_DECISION","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"homeassistant/custom_components/icloud/__init__.py","sha256":"a6bd4bfa538f034b4d9ced253680a9484e62489bfc84e7bc3e683674592df3fd"},{"file":"homeassistant/custom_components/icloud/setup_retry.py","sha256":"b7cf4c5b39f2e0eeeb483c557486bea3cb46bed8d445abe76575dda125381e8e"},{"file":"homeassistant/tests/test_icloud_manual_auth.py","sha256":"45ee7330688031a186f50ee5997e40e0f9199d668a48712d59dd398e481e13c6"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"f2fd7bddeda9ce825c511e6dcf5478d6a83ebe1d358b04f2e2c706e179a65578"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/native_bridge.py","sha256":"e5df0aa18ee10899b30952897e0bb4e5a2f337a38a04934fb2590a793d366e9e"},{"file":"homeassistant/tests/test_icloud_cached_transport.py","sha256":"8afe9be6fcfd7c094eaa3a03d00a8152ce72d47afea32fe4d7f345efe3b71868"}]} -->
## Retry de transporte no setup do iCloud

Causas tipadas de DNS, conexão e timeout, inclusive encapsuladas pelo pyicloud, viram ConfigEntryNotReady no setup e usam o backoff nativo. A validação do token intercepta transporte antes do catch da biblioteca e preserva PROBE/VALID; contenção adia trabalho, sem confundir checkpoint temporário com expiração. Keep-alive aguarda o próximo ciclo. Esse caminho de transporte não autoriza login primário ou OTP. Expiração confirmada usa a tentativa com senha salva documentada; desconhecido, entrega incerta e desafio após tentativa não recebem repetição automática. Testar concorrência, persistência antes do efeito, reinício e ausência de OTP.

<!-- /memory-record -->

<!-- memory-record {"id":"alexa-kids-polling-compartilhado","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-04","evidence":[{"file":"scripts/alexa-media-safe-update.mjs","sha256":"f5ed69e59e219b18891f0e80a5fb8a153b5f5260b324522508d655b94d74ab92"},{"file":"homeassistant/tests/test_alexa_media_amazon_kids.py","sha256":"6d35f9cdb25c1642d4ec78acea533a9e51e9b020b7d8f6068d5c8a54437c4f28"},{"file":"docs/DEPENDENCY_PROVENANCE.md","sha256":"822cd490b81f516d84213cc17a80b9cab189315ecd455413a6a3c66bca903c43"},{"file":"scripts/integration-repository.mjs","sha256":"f21321d81a5d487aacf1f82ae54d467f06a19dbf80be26c0087671ab97370b31"},{"file":"scripts/integration_repository.py","sha256":"5d7317885f555341672ac62ab5c11c48d9870abaf67ccd2e042cfda507173f94"},{"file":"scripts/integration-repository.test.mjs","sha256":"a145d1145ecf3723fde6ac1660dc519acabd786153bd5c249cb682d7407fe9d3"},{"file":"scripts/integration_repository_test.py","sha256":"3759f6c9bfd57b1eecd673a54d439243273d18e3a687c32c35b248ccd8b20eab"}]} -->
## Amazon Kids e o coordenador Alexa

AmazonKidsState mantém estado compartilhado por conta e agenda polling a cada cinco minutos para sensor, switch e select. AmazonKidsSensor lê esse estado, desativa polling individual, não define alexa_entity_id e registra callback com remoção automática. A inclusão dos sensores binários no coordenador geral exige alexa_entity_id disponível e entidade habilitada. O contrato do atualizador exige preservar a licença upstream como LICENSE.upstream, verificar sua integridade e registrar versão, commit e objeto de tag no manifesto de proveniência. Essas exigências não comprovam que o checkout ou runtime estejam reconciliados. Antes da instalação, o atualizador roda o teste de regressão do Amazon Kids contra o candidato (falha: candidate_amazon_kids_behavior_test_failed) e verifica a memória pública contra o staging e os próximos metadados; esta memória cita esse teste, e não os arquivos do upstream, para que uma versão nova sem mudança de comportamento não bloqueie. A versão declarada pertence ao manifesto, não a esta nota. async_start agenda a consulta em segundo plano e retorna sem aguardar a rede; plataformas posteriores inicializam apenas dispositivos com estado desconhecido e revalidam a seleção sob o lock. async_stop cancela o timer e as tarefas pendentes dessa instância. Os testes atravessam async_refresh real com APIs simuladas e comprovam timer único, ausência de nova consulta de estados conhecidos, inicialização de novos alvos, concorrência, inicialização sem aguardar a rede e cancelamento no unload; um mock da função inteira não verifica esses contratos.

O adaptador de registros prefere o Marketplace nativo; só permite fallback ao HACS quando o arquivo nativo não existe. Schema inválido, identidade ambígua e instalação não confirmada bloqueiam a operação. O backup guarda somente o registro da integração selecionada. A recuperação exige Home Assistant parado e usa um ambiente descartável da mesma imagem, sem rede ou capabilities; restaura apenas esse registro e conserva as alterações posteriores de outras integrações. Versão própria inesperada, troca de schema e escrita concorrente impedem a restauração. Os testes isolados comprovam essas recusas, conservação e gravação atômica; não constituem prova de um rollback residencial.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-compatibilidade-antes-da-imagem","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"homeassistant/custom_components/icloud/device_owner.py","sha256":"61780530d6c801609d4705150636f9262c764a9acfc31a2cfac3079f2c547624"},{"file":"homeassistant/custom_components/icloud/upstream.json","sha256":"a39ae0bc3a2af31cc3d69a7cc132090ec83b89d7d614bca2d01dae5a7da44542"},{"file":"scripts/custom-integration-compatibility.mjs","sha256":"50c2fc2a70d15f4caf9b41e3f45d1ab2124fe518a9b7eeea370db5aa2075b38e"},{"file":"scripts/icloud-image-preflight.py","sha256":"aa13167c23936defb89fdad07460249cd38600d2fa7ecaa74b0b209a602c29aa"},{"file":"scripts/custom-integration-compatibility.test.mjs","sha256":"9ce569cc70da59087e632fb00271f8c75e17815cdca4606939a4d843c9172cdf"},{"file":"docs/ICLOUD_MANUAL_AUTH.md","sha256":"f2fd7bddeda9ce825c511e6dcf5478d6a83ebe1d358b04f2e2c706e179a65578"}]} -->
## Compatibilidade iCloud antes de promover imagem

O adaptador iCloud exige allowlist de versões Core e hash do construtor nativo. Antes de promover imagem, o atualizador testa compatibilidade e pyicloud isolados, sem configuração residencial; versão desconhecida bloqueia a promoção, salvo quando todos os arquivos nativos do iCloud (menos traduções) são idênticos a uma fonte em REVIEWED_NATIVE_SOURCES e o pyicloud é idêntico ao revisado com essa fonte, e dry-run retorna not_checked. O manifesto do overlay usa uma faixa de pyicloud que cobre só as versões revisadas, porque o Core reinstala no container um requisito exato não satisfeito; a exatidão por Core fica no preflight. O verificador fixa limites próprios quando cgroup de memória está ausente. Após restart, a prova exige nonce e revisão atuais e HA em execução. entry_waiting_user informa setup incompleto: não prova necessidade de OTP, recuperação Apple ou sincronização. O guard admite a tentativa normal com senha configurada quando permitida; OTP permanece manual. Preservar upstream, licença, confiança e validated_compatibility.

<!-- /memory-record -->

<!-- memory-record {"id":"kia-restored-baseline-after-uncertain-promotion","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-11","evidence":[{"file":"scripts/kia-uvo-baseline-reconciliation.mjs","sha256":"a5052cf3053754cece559f777a6c46bfdab5d399c15a2698ebbaa208148f2b46"},{"file":"docs/VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.md","sha256":"dbca2545130a5507eaf2775720bcd6ae7c69f5ed83dfa917fec3945a1846888c"},{"file":"scripts/kia-uvo-baseline-reconciliation.test.mjs","sha256":"f02e5c215979d6ca0cf29ee0ff51d049807f94ed38d05bba3066ea3322f920a8"}]} -->
## Base restaurada após promoção Kia incerta

Uma promoção failed sem efeito conhecido não comprova rollback. Uma candidata diferente pode seguir somente com atestado Root temporário do estado atual, arquivo histórico exato do recibo e nova verificação de arquivos, cadastro da integração e loader antes de aplicar. O atestado não altera o resultado histórico, não libera applying/publicação/cleanup pendentes e não repete a candidata terminal. Adiamentos anteriores à nova aplicação preservam o recibo antigo. A instalação continua no promotor normal com backup e rollback; cadastro Marketplace nativo exige um adaptador de instalação revisado e não reutiliza o rollback HACS legado. O inventário inclui todos os arquivos upstream, inclusive ícones com @2x no nome, sem omitir branding; mantém limites de tamanho, identidade estável e rejeição de links e nomes inseguros.

<!-- /memory-record -->

<!-- memory-record {"id":"heartbeat-deadline-e-registro-duravel","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-11-08","evidence":[{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/README.md","sha256":"ba16546dab4be6a63d69f2f90cd104a44f97db8bfad23e47399588c72e0305c7"},{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/webhook.py","sha256":"73322b6321338ab1e1736396df406a84ba7fd41fc37a9fb169ad327bb544c6a2"},{"file":"scripts/raspberry-mcp/runtime-source/host-heartbeat/history.py","sha256":"721b3621f01152f4fa396c2025076a34630294375e1606f976d0166f7413b7da"}]} -->
## Heartbeat: deadline e registro durável

O deadline do transporte não inclui toda a inicialização e persistência do processo. A unidade precisa de margem finita para registrar o resultado; o drop-in documentado limita a execução a 30 segundos e mantém transporte em 10 segundos, quota de CPU e ausência de retry. Timeout do gerenciador pode deixar intent incerto sem categoria: não atribuir automaticamente falha de rede nem repetir esse envio. Novos ciclos agendados são observações distintas. Resultado HTTP aceito comprova somente aceite pelo provedor; serviço oneshot inativo entre ciclos não é queda. Mudança de margem não comprova causa raiz ou eliminação de recorrência.

<!-- /memory-record -->

<!-- memory-record {"id":"zigbee-backup-nao-comprova-queda","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/install-zigbee-recovery-flow.mjs","sha256":"49fcd1d19ccc36d0ec6918bebae4a600bd453da668dd43da3882fd95d70c91d0"},{"file":"nodered/tools/test-zigbee-coordinator-recovery.mjs","sha256":"4594eddc3a0efb6119e83da04397b0346f5bdc5284eac4a989f1f6d583cee4a4"}]} -->
## Falha de cópia Zigbee não comprova queda da rede

Uma recusa de snapshot por snapshot_not_healthy ou maintenance_active, sem queda, banco vazio ou erro de rádio, permanece diagnóstico local e preserva a última cópia boa. Falha inesperada da cópia tem alerta próprio; o alerta de queda exige fatos da rede. Os gates de recuperação e a persistência dos recibos não são relaxados. A deduplicação do alerta usa chave persistente separada da contagem de falha, pois branches com mensagens clonadas podem sobrescrever o estado compartilhado. O reset sintético limpa somente as duas chaves de teste; replay nunca grava pedido residencial.

<!-- /memory-record -->

<!-- memory-record {"id":"icloud-recuperacao-autorizada-no-refresh","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"nodered/tools/install-people-location-refresh.mjs","sha256":"b308e823d6dd2939cbc3c704131c0c03916452c9bc7751a8a50e22eebe8261b8"},{"file":"homeassistant/custom_components/icloud/auth_gate.py","sha256":"a8a695fe94faaf0ddc4178ad0e05f014734f4417cdbc8f99b9ff81579da1e516"},{"file":"homeassistant/custom_components/icloud/native_bridge.py","sha256":"e5df0aa18ee10899b30952897e0bb4e5a2f337a38a04934fb2590a793d366e9e"},{"file":"homeassistant/custom_components/icloud/manual_flow.py","sha256":"63bce8023abb5d3ee6e0f5091c3b0f34f56d4d58a79a2016dcade81b4e55605f"},{"file":"homeassistant/custom_components/public_bindings/icloud.py","sha256":"cae02586cb520ef67845a09f175a6044c381ed02e7e4ab487a1bafcfc7fc4721"},{"file":"homeassistant/tests/test_icloud_saved_session_recovery.py","sha256":"ab073a22fa3bd85400b581a0cc2f295f3e83ea63784b2ac1231ada18aca73ae4"},{"file":"homeassistant/tests/test_public_bindings_icloud_recovery.py","sha256":"bb77db3e4e0698b584b83d2dc1808bb8022c08f436dc3c1369edee3cbd7d4607"}]} -->
## Recuperação iCloud autorizada pelo refresh de localização

O canvas envia recover_session=true somente nos efeitos iCloud das duas funções lógicas de morador, após os gates normais e fora do dry-run. O binding fixa a conta e remove a intenção antes da chamada downstream. A recuperação renova o token salvo e recarrega a entrada uma vez; falta de token usa somente o orçamento separado existente para senha salva. Um Store adicional com attempted é persistido antes da renovação e permanece consumido em resposta incerta ou reinício. Setup autenticado completo pode liberá-lo. Um desafio conhecido retorna ICLOUD_OTP_REQUIRED sem envio de código; a interface manual só prepara o desafio por envio explícito do formulário. Lock por entrada evita dois moradores renovarem a mesma sessão em paralelo. Testes isolados comprovam token aceito sem senha/OTP, espera persistente por código, rejeição posterior e ausência de replay.

<!-- /memory-record -->

<!-- memory-record {"id":"executor-peer-origem-de-inicializacao","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-08","evidence":[{"file":"scripts/raspberry-mcp/task-list-row-errors/derive.py","sha256":"2819c4f451d682bdb3a184d2553a489e48c398b6d9707f89b3302fbb685bfecf"},{"file":"scripts/raspberry-mcp/task-list-row-errors/test_derive.py","sha256":"ca7f68f56e5b535a1530dbea001bc430635efc61588a0a119bdf1d88339d1411"},{"file":"scripts/raspberry-mcp/runtime-source/task-control/task_control.py","sha256":"725ad9ee3d7fbea6decd4585505d90b6ca9b5d33605b5303dca7d6ba006c85db"},{"file":"scripts/raspberry-mcp/runtime-source/task-control/test_admission_projection.py","sha256":"c4eb001e7154f4327e7eac4b9afaa13d316bda35a27ffa30aeb7425f59e883f5"}]} -->
## Vínculo do executor de tarefas e erros de linha

A inscrição do executor de tarefas fixa a unidade que o iniciou. Depois de um reinício, se o executor subir por outra origem, o atestador não emite a prova do boot: a política persistente continua válida, mas criação, envio e metadados ficam fechados e a listagem distingue `closed_peer_unconfirmed` de `closed_expired`. A projeção também separa transporte legado, revogação e desativação; não inferir expiração a partir da ausência de prova do peer. Comparar a unidade do processo com a inscrição antes de qualquer renovação. Uma única thread registrada sem metadados do daemon não torna a listagem incompleta: o erro global reflete só o coletor e as lacunas ficam em `row_collection_errors`. Trocar um módulo do adaptador exige repinar política, inscrição e prova na mesma transação, com o mesmo peer observado.

Quando um grant v2 de tarefas selado por Root está instalado, ele substitui a política legada sem herdar o prazo dela; arquivo v2 inválido ou marcador divergente fecha a rota em vez de voltar à antiga.

<!-- /memory-record -->

<!-- memory-record {"id":"revisao-proativa-e-backup-com-trabalho-em-andamento","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-10","evidence":[{"file":"scripts/proactive-maintenance-review.policy.json","sha256":"b877840756e989d32b81596c1875059f6549b29dddf77fa30e2caebc203a04c1"},{"file":"scripts/git-backup-scope.conf","sha256":"ae7994c0a31b198ced0e9af5b9da789c7ba4347aaa69fb3bf9d997436dc56623"},{"file":"scripts/git-backup-scope.test.mjs","sha256":"bb68f4396ebb7a4307312342c1d77edd4c8e19a38e30e1b8b8489250b5e9a7ed"},{"file":"docs/raspberry-mcp/reference/notifications.md","sha256":"55eb72543fb1567e3fb410b110cd488fa024b67be44264854a266a9c8bc179d9"},{"file":"scripts/proactive-maintenance-review.mjs","sha256":"71558711958cbb9e40a6b5e0002513a22f8e48c0294233f5058def8aace52c3e"},{"file":"scripts/limits-headroom.mjs","sha256":"e661589bb094af1150408ee776996d487891de408527810d167849d7a5b7223b"}]} -->
## Revisão proativa e backup com trabalho em andamento

A revisão proativa de manutenção é agendada pela política versionada, grava recomendações deduplicadas em registro privado e anuncia mudanças por um aviso privado de ID estável, gravado na fila de avisos operacionais que o coletor de notificações lê. O aviso percorre o caminho de eventos existente e é lido pelas ferramentas de notificações, mas não existe no Home Assistant: não aparece no frontend nem gera push. O proprietário só é avisado, em notificação separada e sem repetição, quando um achado de prioridade listada passa do prazo sem solução ou quando alguém pede uma decisão humana. Somente ações do catálogo da política são automáticas. O backup noturno publica o estado escrito pelos serviços: mudanças em caminhos de autoria interativa listados no arquivo de escopo saem apenas da preparação do commit e ficam intactas para o autor publicar, e um backup só com mudanças adiadas termina com sucesso. Arquivos novos reprovados pelo scanner também ficam fora; achado em arquivo rastreado dentro do escopo continua abortando. Desde 05/12/2026 a revisão também lê a corrente negociada pela fonte, subtensão e erros de disco ou USB do kernel, a tendência semanal de lentidão do disco, o sinal Zigbee por módulo e a folga dos limites de tamanho que recusam publicação; como P2 e P3 nunca chegam sozinhos ao proprietário, aos domingos às 9 h de Brasília ela publica um resumo semanal com as pendências e os quase problemas da semana. Os testes de contexto de chegada e localização canônica ficam no escopo de autoria para que o backup não separe suas mudanças dos hashes de evidência.

<!-- /memory-record -->

<!-- memory-record {"id":"fragilidades-apos-reinicio-e-marcadores-presos","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-05","evidence":[{"file":"scripts/systemd/raspberry-startup-lock.service","sha256":"1d44724086ee70773603d8d43fd8ebbb10b395d032f0cc65926c8e8669361ef3"},{"file":"scripts/raspberry-mcp/shared-lock-identity/derive.py","sha256":"402022a3d1274f3c0f44eb71b007139dc446e8327a3ea8a8b14c690136ff2729"},{"file":"scripts/docker-build-cache-maintenance.py","sha256":"6a59ad612a60077af86e25ba62d82e4a217409acf8bc8e94bed2904432d7ec7f"},{"file":"scripts/process-storage-maintenance-request.sh","sha256":"251c08505c9c38669fd720a2fd3559268bf3509edc312958c112186590a6207b"},{"file":"scripts/process-host-memory-guardian-request.sh","sha256":"4f5bdc384140699d6df2f8a22fcea857698ca73f6ba3998e68de1e7267a0a2ce"},{"file":"scripts/raspberry-mcp/nodered-container-identity/derive.py","sha256":"c01054689a999c51f24610d229a5486cd751a96560f6bc21e70792eb4c10dcdd"}]} -->
## Fragilidades após reinício e marcadores presos

Políticas seladas fixam a identidade das travas compartilhadas. Uma trava criada em tmpfs muda de identidade a cada boot e faz as leituras dependentes falharem fechadas com erro de identidade de trava; a trava da validação pública passou a ser um arquivo persistente vinculado sobre o mesmo caminho no boot, e cada política precisa de uma única troca do valor fixado. A administração Node-RED também fixa o endereço do contêiner, estabilizado por uma sobreposição privada da composição com endereço estático, e a identidade exata do contêiner: qualquer recriação, inclusive atualização de imagem, exige refazer esse vínculo uma vez antes de a administração voltar a responder. A recriação também invalida os pinos de diretório da limpeza nativa de sessões (`session_cleanup_recovery`); o verificador de defasagem horário acusa os dois casos. A revogação do token no fim de um apply pode ser recusada por lock ocupado: o timer Root de limpeza de sessão própria a fecha pela rota nativa em até 10 minutos. Um deploy incerto bloqueia novos efeitos até uma reconciliação selada pelo Root, que não promove o recibo. Um diagnóstico de liberação preparada que venceu sem iniciar descreve o plano vencido, não o acesso atual. No worker de armazenamento, um marcador de processamento só é alarme enquanto o recibo durável indicar despacho possível: recusa anterior ao despacho encerra o pedido sem repetição e a reconciliação somente leitura libera marcador sem pendência. O guardião de memória mantém histórico limitado dos resultados terminais porque o resultado único é sobrescrito a cada pedido. A trava de inicialização do diagnóstico em `/run` também trocava de identidade a cada boot e bloqueava todo plano e aplicação da manutenção, sob o erro genérico do gateway; ela agora também é persistente e vinculada. O banco do núcleo da manutenção não tolera leitores externos durante uma operação, e uma leitura de ID inexistente devolve `unknown`. Ele também conta por dia as leituras de disco lento e as travas, gravando só quando uma leitura é lenta.

<!-- /memory-record -->

<!-- memory-record {"id":"luzes-da-casa-pelo-mcp","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-05","evidence":[{"file":"scripts/raspberry-mcp/ha-lights/broker.py","sha256":"54831be484c60c2b54898fe8cecc0d15b336f51e621baa58d75420e3f20ba0ef"},{"file":"scripts/raspberry-mcp/ha-lights/policy.json","sha256":"96865b2780477fb186046b6dff543c7784cda6b6f273812149d77064bfdf4c33"},{"file":"scripts/raspberry-mcp/ha-lights/lights-route.mjs","sha256":"774dc4f68fedb2d7c337c86b487d515ce6ed5e25f2b38420c07ff6474a4559ee"},{"file":"scripts/raspberry-mcp/ha-lights/overlay.py","sha256":"990ff744a2dc9628737624ff7a6d2d2cb55a02531898c3b6d265d540734522f5"},{"file":"docs/raspberry-mcp/reference/household-lights.md","sha256":"f4b8dc2efe5bced5c1143cca5d890c76276e5970985bac2fac06487fd89b110e"}]} -->
## Luzes da casa pelo MCP

A Eva controla toda a casa pelo broker da política Root (desde 20/11/2026, a pedido do proprietário): `ha_lights_read`/`ha_light_set` para as luzes registradas, `ha_actions_read`/`ha_action_run` para ar-condicionado, desligar o PC e um pulso do portão, e `ha_entities_read`/`ha_service_call` para os demais dispositivos (TV, clima, cortinas, aspirador, travas...) dentro de uma lista fechada de domínios e serviços. Cada linha de `climate.*` em `ha_entities_read` traz sempre a temperatura medida (`current_temperature`) e a ajustada (`temperature`), `null` quando o aparelho não informa, a última ajustada guardada pelo sensor `sensor.termostatos_ultima_temperatura_ajustada` (`last_set_temperature`, útil com o aparelho desligado) e poucas leituras curtas. Negados no código: desligar ou reiniciar o próprio Raspberry e o relé do portão, que só o Node-RED aciona. Cada comando é registrado antes do envio, limitado por hora e seguido de leitura do estado real no Home Assistant. Resultado não confirmado ou incerto nunca é reenviado. Administração do HA e automações ficam fora. O broker usa o token de um usuário HA dedicado, sem administrador e só local; serviços e APIs administrativos são recusados. A entrada do frontend é fixada pelo portão de interface da manutenção, por isso a rota entra pelo módulo de conteúdo privado; ferramentas novas só aparecem após nova conexão do túnel. Desde 02/12/2026 cada `climate.*` traz também `current_temperature_link` (`stable_value`, `stale_link` ou `unknown`, com certeza e cadência do recorder): o recorder só grava quando algo muda, então só a entidade indisponível prova enlace quebrado. A rota aceita respostas do broker de até 1 MiB desde 04/12/2026; com o limite antigo de 32 KiB uma página cheia de ha_entities_read falhava no conector com lights_response_limit, embora o broker respondesse. Desde 05/12/2026 a janela de pareamento do Zigbee (switch.zigbee2mqtt_bridge_permit_join) é negada no código do broker, por decisão do proprietário; os demais switches do coordenador SMLIGHT, inclusive a atualização automática, continuam controláveis.

<!-- /memory-record -->

<!-- memory-record {"id":"root-helper-preserva-modo-das-politicas","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-08","evidence":[{"file":"scripts/codex-model-reconcile-root.py","sha256":"afa89a01efed09c95aa285835498c4d5a93513b4cca9ce7f42483c4da8d459f5"},{"file":"scripts/codex-models.test.mjs","sha256":"523e2aa2b3efd4eaa2c43012b3dbc375156699f9537b13eadfad43eb575e6e83"},{"file":"docs/raspberry-mcp/reference/task-control.md","sha256":"40387aea9136b048bef16b537457b05b76e6b479fb0b81e24fcb2ed1ddb52e52"}]} -->
## Modo das políticas seladas e worker de eventos

Helpers Root que reescrevem políticas seladas precisam preservar o modo original com `fchmod`: `os.open(..., mode)` sob `sudo` aplica a umask 027 e grava 0640. O leitor da política de reparo exige exatamente 0644; sem isso `maintenance_capabilities` e `codex_repair_*` aparecem apenas como recusa genérica do broker. O worker de eventos é uma das quatro fontes gerenciadas do pacote cliente: instalá-lo fora do ciclo de pacote registrado revoga a continuidade do cliente e bloqueia toda entrega de eventos à Eva; uma rota nova do worker exige novo pacote registrado e cutover pela Eva.

<!-- /memory-record -->

<!-- memory-record {"id":"ancora-de-continuidade-fixa-politica-de-tarefas","category":"CONSTRAINT","kind":"VERIFIED_FACT","last_verified":"2026-12-02","evidence":[{"file":"docs/raspberry-mcp/reference/component-repair.md","sha256":"ffeb02fbb399986518c17cccd567ebe994232f54855e98ab8f0c6a204c7241f7"},{"file":"scripts/raspberry-mcp/maintenance_diagnostics.py","sha256":"cdaf8d6ba3d2c932dc78dacbbf52b7e5ccc9e3e004857bb5baa7a6545f2103ca"},{"file":"scripts/raspberry-mcp/core.mjs","sha256":"f3e476b7e4027c68b4e987d12798c93714033e34e46fa33d2dfe13c9863f69d2"}]} -->
## Lista de serviços do diagnóstico presa à âncora

A política de tarefas fixa os hashes de `core.mjs`, `diagnostics-server.mjs`, `evidence-server.mjs` e `maintenance_diagnostics.py`, e a âncora de continuidade fixa a política de tarefas; só o worker de eventos e a política de reparo são folhas de cliente que podem ser refixadas. Ampliar os serviços de `service_diagnostics` ou `log_summary` exige novo enrollment aprovado da âncora; não contorne com uma rota externa não fixada. `operations.SERVICES` também governa o restart e não deve receber serviços somente de leitura.

<!-- /memory-record -->

<!-- memory-record {"id":"margem-de-io-na-manutencao-do-cartao-sd","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-03","evidence":[{"file":"scripts/raspberry-mcp/maintenance-io-budget/README.md","sha256":"72075e1f2b369cb2dfd514287d46f4151e86c9b062be861ce1663c3a41c6372d"},{"file":"scripts/raspberry-mcp/maintenance-io-budget/test_maintenance_io_budget.py","sha256":"629a61e4082cca0f660e9b83f7f8ec0ba45efd2b2685da5e9e966e4e11bfeeaa"},{"file":"homeassistant/tests/test_command_line_maintenance_headroom.py","sha256":"aee4616ec9eae246715401de85ac266e77814e936de86af8efc2b6a79dbcbaa2"}]} -->
## Margem de I/O dos coletores durante a manutenção no cartão SD

O escalonador do cartão SD é mq-deadline, que atende RT e best-effort antes da classe idle. Durante pull de imagem e reinício de containers, oneshots periódicos do host em IOSchedulingClass=idle e helpers command_line do Home Assistant ficam parados na partida do interpretador por um a dois minutos. Os coletores do host usam drop-ins versionados zz-maintenance-io-budget.conf (best-effort prioridade 7 para os que eram idle e TimeoutStartSec=45), instalados com daemon-reload sem reiniciar serviços. Cada command_line do Home Assistant declara command_timeout explícito de pelo menos 8 s, e 20 s quando o intervalo é de 30 s ou mais; o prazo de rede continua dentro de cada helper e o Home Assistant não sobrepõe execuções da mesma entidade.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-no-claude-pela-porta-443","category":"IMPORTANT_DISCOVERY","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"scripts/raspberry-vault/vault_edge.py","sha256":"a3eb13c795fd1153ad0871009c6c1bc133c50cbcb1b15f0c2fa91076d06cccde"},{"file":"scripts/raspberry-vault/install.py","sha256":"c4911484216d573541a1aa64aaab660040145ee518bad7539683c40911e77003"},{"file":"scripts/raspberry-vault/tests/test_vault_edge.py","sha256":"0c52319838f6c7bc7066219f8c3cc73a49252c8de80d07b6ffe9c9dff6c1553a"},{"file":"scripts/raspberry-vault/vault_broker.py","sha256":"ae980e2ac1fb5e44923c98f12025fafbb3c06d15d050a842761b18e4ff750939"},{"file":"docs/raspberry-mcp/vault.md","sha256":"e563672e7855208b30e3801b588c17fc10782fef884c151a467027a4ec604309"}]} -->
## Cofre do Raspberry no Claude pela porta 443

O cofre do Raspberry (Bitwarden) chega ao ChatGPT pelo túnel da OpenAI e ao Claude por um edge OAuth próprio, nunca pelo edge residencial, que continua só com ferramentas de leitura. Conectores personalizados do Claude só alcançam a porta 443: uma URL com outra porta (8443) dá "Não houve resposta desta URL". Como a 443 do Funnel já serve o edge residencial em /, o edge do cofre fica no caminho /cofre. O Funnel tira o prefixo montado e acrescenta o resto ao destino, então também são montados os três endereços de descoberta OAuth com /cofre inserido (oauth-protected-resource, oauth-authorization-server e openid-configuration), e o edge reescreve a ação do formulário de autorização para /cofre/authorize; sem isso o login cairia no edge residencial. O edge tem usuário, porta, armazenamento de tokens e senha com autenticador próprios, e reaproveita o código OAuth residencial como cópia instalada, refeita a cada upgrade do cofre. O broker distingue o túnel do ChatGPT e o edge do Claude pelo UID do socket (claude_uids), nunca por argumento do pedido, para registrar quem travou o cofre. Toda integração nova de assistente deve ter o caminho do Claude planejado desde o início.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-reconciliacao-de-pasta","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"docs/raspberry-mcp/vault.md","sha256":"e563672e7855208b30e3801b588c17fc10782fef884c151a467027a4ec604309"}]} -->
## Reconciliação de uma mudança de pasta pessoal

Uma edição de pasta pessoal pode chegar ao servidor antes de o CLI falhar ao interpretar a resposta. Uma leitura do cache pode então mostrar a pasta anterior. O broker força a sincronização e compara o item completo com a mudança aprovada antes de declarar sucesso. Um plano consumido exige nova prévia para continuar após falha parcial. A exclusão de pasta pessoal usa o ID e o nome exato, preserva os itens e depende da ausência do ID após sincronização para confirmar o efeito.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-busca-sem-pasta","category":"CONSTRAINT","kind":"PROJECT_DECISION","last_verified":"2026-12-11","evidence":[{"file":"docs/raspberry-mcp/vault.md","sha256":"e563672e7855208b30e3801b588c17fc10782fef884c151a467027a4ec604309"}]} -->
## Cobertura da busca de itens sem pasta

O broker identifica itens sem pasta pelo folderId ausente ou nulo. A primeira página depende de sincronização e leitura integral bem-sucedidas. As continuações usam a mesma observação em memória, mesmo após mudanças no cofre. Falhas de coleta ou expiração do cursor não produzem contagem zero.

<!-- /memory-record -->

<!-- memory-record {"id":"cofre-cli-troca-atomica-de-geracao","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"scripts/raspberry-vault/update-root.py","sha256":"304b00286a8730cb0876ebc0060ec5643b53f0a028ef03ec901dd3b059dfda8c"},{"file":"scripts/raspberry-vault/install.py","sha256":"c4911484216d573541a1aa64aaab660040145ee518bad7539683c40911e77003"},{"file":"scripts/raspberry-vault/tests/test_update_root.py","sha256":"f25651be43c153f48150a7c01644676ab7ea3332ee26e661a0289ec575975863"},{"file":"docs/raspberry-mcp/vault.md","sha256":"e563672e7855208b30e3801b588c17fc10782fef884c151a467027a4ec604309"}]} -->
## Atualização do CLI do cofre por geração

O atualizador do CLI aplica os pisos revisados de dependência e pode reconstruir a mesma versão do CLI. Cada chamada resolve o ponteiro `cli-current` para uma geração estável antes de abrir o CLI. A troca usa um link atômico e preserva as árvores anteriores. Falha na verificação de versão ou de estado de bloqueio restaura o ponteiro anterior e confirma a volta, sem reiniciar o broker.

<!-- /memory-record -->

<!-- memory-record {"id":"roteador-leitura-fisica-indeterminada","category":"KNOWN_FAILURE_MODE","kind":"VERIFIED_FACT","last_verified":"2026-12-11","evidence":[{"file":"scripts/raspberry-mcp/router/broker.py","sha256":"b750bb8c466d3939dea738997bb8b744b3e268fb0b3b0b34c054883b087bf0ac"},{"file":"scripts/raspberry-mcp/router/test_broker.py","sha256":"f4700aae39ace605ce49b42aa50b4833810ade272ab89843f4c439939058a53b"},{"file":"homeassistant/tools/router_status.py","sha256":"5dea43fa2240fe66907feca1e58866b2cfc17adfb4965436bf5da6984b290d27"},{"file":"docs/raspberry-mcp/reference/router.md","sha256":"0f49fb89b2b363ebd9514c207880a1e0e350cc275154096335d81ff113b39973"}]} -->
## Contradição na tabela de portas do roteador

Quando a tabela física indica todas as portas desligadas durante uma sessão WAN conectada, o broker retorna estados de link desconhecidos e explica a contradição em `ports_coverage`. Se a divergência se limitar à WAN, ele conserva as observações das demais portas. O Home Assistant usa estado desconhecido para a contagem física enquanto houver uma porta indeterminada.

<!-- /memory-record -->
