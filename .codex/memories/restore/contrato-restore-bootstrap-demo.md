<!-- lang: en -->

# Restore, bootstrap, and demo contract

`restore/private-state-manifest.yaml` defines the current contract and
`restore/schema.json` validates it. See `docs/RESTORE_CONTRACT.md` for bundle
format, plan, verify, apply, rollback, and limits.

- Plan and verify leave containers stopped and never read private values for
  display.
- Apply requires explicit confirmation, rejects unsafe destinations, and
  prepares rollback. External agent state requires a separate procedure.
- `make restore-test` uses only a synthetic bundle and temporary destinations.
- `make bootstrap` creates missing private templates without overwriting
  anything and leaves specific credentials and identities for manual setup.
- `modules/features.json` defines `core` as Home Assistant, Node-RED, and
  Mosquitto. The `compose.modules.yml` overlay makes additional services
  selectable while preserving the main Compose file.
- `make demo` runs only logical events in memory, with no network, credentials,
  or device dispatch. The scenario covers arrival coordination, deduplication,
  rejection of stale and out-of-order data, health signals, and synthetic
  context reload after restart. Tests verify the published output.
- `scripts/ai-context-recovery.mjs` verifies AGENTS, indexes, and memories
  against the commit without consulting private runtime. Knowledge present
  only in that runtime is `knowledge_not_versioned`. The result proves that
  files are available. Reading or use by another Codex session needs its own
  evidence. `agent_context_ready` remains as a compatibility field only.

For installation, modules, and the demo, also consult
`docs/INSTALACAO_RESTAURACAO_SMART_HOME.md` and `docs/BOOTSTRAP_DEMO.md`.

## Separate offsite backup with strict Compose retention

Home Assistant uses the official OneDrive integration, scoped to the app
folder with encryption enabled and permanent deletion disabled. Other services'
state forms a dated canonical bundle, captured only in approved downtime
windows and validated against the manifest's dependency closure. The bundle
is included in a native protected, remote-only Home Assistant backup within
`Files.ReadWrite.AppFolder`. `rclone` remains an unconfigured fallback. `sync`
and generic deletion remain prohibited. The routine can remove only its own
Compose series through retention. Agent authentication volumes and SSH identity
require separate approval. Home Assistant can validate connection, availability,
protection, and backup presence via its already authenticated WebSocket API,
using the credential opaquely and publishing only sanitized results. Backup
must fail closed before creation if the destination is unprotected and finishes
only when the same ID appears in OneDrive as `protected: true`. On 2026-10-13,
two local backups were preserved and two remote backups confirmed: the complete
Home Assistant backup and the envelope of 13 components. Both were downloaded
and decrypted. The first passed archive, registry, and SQLite integrity checks.
The second passed checksum and isolated file restore checks. No restored service
was started. The Node-RED routine blocks updates without that receipt. The first
scheduled run, on 2026-10-14, failed before the offsite copy because Home
Assistant's Backup Manager was still `blocked` after consistent capture. It
created no new copy and ran no retention or updates. The worker now waits up to
180 seconds for `backup/info` to report `idle`, before one `backup/generate`.
Versioned configuration moves the chain to 01:00 in Node-RED's `TZ` (BRT in
this installation), ahead of the 03:00 routines, Home Assistant's automatic
window at about 04:45–05:45, and 06:23 storage maintenance. It keeps the
10-minute limit. The flow loaded on 2026-10-14. The first automatic cycle in
that window had yet to be observed. Approved retention caps the daily Compose
series at 90 copies or 90 days and runs only after verification of a new offsite
copy. Eligible IDs must come from the routine and appear in its private record.
Older Home Assistant backups and other files stay outside the scope. Retention
preserves the newest copy and moves removals only to the OneDrive recycle bin.
Permanent deletion and emptying the bin are prohibited. The activation dry-run
had zero candidates and zero removals. The active series is estimated at
38.4 GB excluding the recycle bin. Thirty days in the bin can temporarily add
12.8 GB. Insufficient quota or a discrepancy must preserve copies and block
updates. The emergency kit and password are stored outside the destination.

<!-- memory-record {"id":"ensaio-neutro-nao-comprova-recuperacao-de-servicos","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"restore/service-recovery-contract.mjs","sha256":"6a5b1d2809373e65a553fcd35338004aec609055bb84ecf274c383d4ff5d4558"},{"file":"scripts/service-recovery-isolation-probe.mjs","sha256":"0716e957312e8dd3add37bf2b1213acc7e84a9a011c548d990c33174f9cad35e"},{"file":"scripts/service-recovery-contract.test.mjs","sha256":"7aee0ee9dbf78c0af9e7a18cf994c69e05b9c08914af2b8437c15118be3afcf3"},{"file":"restore/service-recovery-isolation.acceptance.json","sha256":"5b32e4c8a022eda4bb2d3a171232b9eeb52a94ec7b8540d96d4db4ba3cd1af73"},{"file":"docs/RESTORE_CONTRACT.md","sha256":"b94747eacbdb4fe8b9b25e159bc7f6126eb7be63fd65228ef840d4fcd2792ebe"},{"file":"restore/process-boundary.c","sha256":"51e6723fb8560d2d237a5e50674f65e41d6e1bd84ec104fbada35a9a3c849a8d"},{"file":"restore/fixtures/process-boundary-probe.py","sha256":"67ecbf691ac368360edaae2c98b74d8218ea4608af69a8bb6c7a8f148816b3e8"},{"file":"scripts/service-recovery-process-boundary.test.mjs","sha256":"289b23b8759a7fd15d4f490509630412a883aaee2f01fe41d8b25c508a8299a1"},{"file":"restore/PROCESS_BOUNDARY.md","sha256":"6fbc1acdcf465d16c8a4f6af1cfff29b5a7090a607e2fac3659ce33a900c5c7f"},{"file":"restore/process-boundary.acceptance.json","sha256":"eb5b20c8b3114360dee613b7c5200ed638c2b4b437f1f677f9f13b1aa81288ab"},{"file":"restore/guest_archive.py","sha256":"0f6a1e566f3a4152286ac10d4cfb4000988e1a7fb962dacca04d2d3c98a74a53"},{"file":"restore/test_guest_archive.py","sha256":"2f7af5153b02d279d6abcea19b682b1af9050e2cf443cce5a68cab8ac6903524"},{"file":"scripts/guest-archive.test.mjs","sha256":"5a1a4f3b50136128bd63adbf6e3ef2a9a3f6a4080bea7ff8d4ace526292b1568"},{"file":"scripts/restore.mjs","sha256":"b8a4995f0169e9e613b5f56d4373b5b0823cd82adb1be77588c0986ff0531515"},{"file":"scripts/restore.test.mjs","sha256":"458c3cbe93c3d1750125b32bc7882d32a7613b25c54e7a7eb51dbcb17c7c3d70"},{"file":"restore/qemu_io.py","sha256":"72216dd4f968528cc755e439c6824b885a09f9f760367fcce4b9da301d4065a7"},{"file":"restore/test_qemu_io.py","sha256":"2a0cb4f5ac20e51d3105ffbe2be26518dcd5a4b95b9c705616ac0aa6235c91ac"},{"file":"scripts/service-recovery-qemu-io.test.mjs","sha256":"099fb75e11e51ac49a25c9db74ca7cc7da0b34b7827aeb9e4d633fa5c46d7520"},{"file":"docs/RESTORE_CONTRACT.en.md","sha256":"0e68a703982d8b6c4cf9cc8f5d90cb84ce1a65c61c93bf49e76e862c420e3dfc"}]} -->
## Separate evidence for neutral isolation and restored-service readiness

The readiness contract preserves the canonical criteria for the seven services.
Its pure evaluator receives observations. Collection and recovery proof come
from separate steps. The neutral exercise runs only two fixed Python programs,
with no backup, mounts, or devices, in a namespace with no routes and with
loopback communication. Sanitized acceptance records actual evidence and
cleanup, with zero restored services. The default backend requires a memory
cgroup. `python_rlimit_as` is an explicit preparation limited to the fixed
program, with a verified hard limit and rejection of oversized allocations.
It has no automatic fallback and does not extend to restored applications. The
Docker CLI rejects `ulimit as`. The caller must seal the sources, verify
authority and resources, and persist exclusive intents. Uncertain effects block
replay. A consumed key, physical radio, and functional restore still need their
respective scopes and evidence.

The C test helper requires a user without capabilities, adds seccomp, and
limits address space per thread group. VM profiles add a separate PID1
supervisor with its own cap and a monotonic watchdog. Only one host child may
run the emulator. The explicit exercise with public software confirmed OOM in
the guest cgroup, native limits for both processes, and cleanup without KVM.
This demonstrates resource controls. Application recovery and TCG guest
security require separate proof, including review of external containment. The
single-process option cannot represent applications with children. Application
sizing, additional backup or key access, and the radio remain pending. Directly
executed ELF loaders need execute permission. Limit readers tolerate trailing
spaces, and Unix sockets require short paths tied to their own directory.

The guest archive parser keeps the Compose bundle and complete Home Assistant
snapshot in separate destinations. It requires identity records and a nonempty
Recorder in the Home Assistant snapshot. Nested backups participate in
authenticated reading and are left unextracted. The parser rejects links,
special objects, sparse files, duplicates, unsafe paths, and expansion beyond
the limits. Sealing requires securetar v3 and consumption of the entire tail.
Failure quarantines output without starting services or authorizing replay.
Private archive authentication and actual recovery require evidence beyond
synthetic tests.

For highly compressed gzip members, use incremental decompression with
`gzip.GzipFile` before tar streaming and an adapter with bounded cryptographic
buffering. `tarfile`'s internal gzip streaming reads can repeatedly copy large
expanded buffers when skipping members. The parser verifies the gzip CRC and
trailer, then drains the same buffer to the authenticated end before sealing.
The optimization preserves consumed scopes and VM limits.

In the isolated guest, `restorePlan` and `applyRestore` accept programmatic
`targetFacts` with complete identity obtained independently and sealed by the
launcher. The architecture must match the process. A known revision and a
nonempty digest map covering every registered service are required. This mode
runs without local Git or Compose. Differences still block apply, with no
bypass and with the same confirmation, manifest, coverage, free space, and
rollback requirements. Derive target identity independently of the backup.

The pure `qemu_io` adapter restricts only the known slot of the finite disk to
one I/O thread and two precreated workers. It requires the existing sandbox with
`spawn=deny` and rejects a duplicate slot, different path, or existing profile.
The launcher remains responsible for running the VM, granting access, sealing
sources and images, checking containment, and recording each operation. Argument
tests leave functional recovery unverified.

<!-- /memory-record -->

<!-- memory-record {"id":"retencao-de-rollback-com-prova-remota","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"scripts/rollback_cloud_policy.py","sha256":"1a598271a6bce3a6b0279e32a41aa81a4c23b63acb5bfdf3a2144bed13379602"},{"file":"scripts/rollback_cloud_cycle.py","sha256":"fcb62552b4375c771ac68671e22633720654a9da2877002567ab607f0ee8cafa"},{"file":"scripts/rollback_cloud_local.py","sha256":"fd750c4073e4762185f8c269b9caf8c38854644f9eaa34c0cf29b03450c1f06a"},{"file":"scripts/rollback_cloud_daily.py","sha256":"4234f88f6f792a71d99562ef2f75cfff61c9f869a53cb990681031b0b96aedfa"},{"file":"scripts/offsite-backup.mjs","sha256":"8a7c01dff4b7442b626a3c279b033a21424243676c695908b074675b08c2bcf1"},{"file":"docs/RESTORE_CONTRACT.md","sha256":"b94747eacbdb4fe8b9b25e159bc7f6126eb7be63fd65228ef840d4fcd2792ebe"}]} -->
## Rollback retention requires remote evidence for each image

Offsite backup continuation uses stable operations per image ID, locks from the
existing cycle, and durable receipts. Eligibility protects running and stopped
containers, Compose, versioned references, and restore images. Removal requires
an intact exported archive, validated manifest and blobs, a full OneDrive
download with matching SHA256, and a fresh read of references. An uncertain
outcome requires observing that same operation.

The policy caps each 24-hour period at two images and 2 GiB compressed, with RAM
and load gates. Temporary local staging requires 6 GiB free and maintains a
4 GiB floor. Cleanup requires a durable record of image removal and verification
of the staging file's identity and hash. Desktop transport loads only for the
explicitly enabled alternative. Preview queries inventory without exporting,
sending, or removing images. Scheduled execution and functional recovery each
have their own receipts.

<!-- /memory-record -->

<!-- memory-record {"id":"backup-externo-reconcilia-recibo-exato-do-ha","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-28","evidence":[{"file":"scripts/offsite-backup.mjs","sha256":"8a7c01dff4b7442b626a3c279b033a21424243676c695908b074675b08c2bcf1"},{"file":"scripts/offsite-backup.test.mjs","sha256":"92a22edb1139338bd1c0d3c55f7f798b0fdc407122a7ce4c2eb7a701d01538aa"},{"file":"scripts/offsite-command-result.test.mjs","sha256":"9b9115e58b3e4fbec9a660fc3b3482f534f46a9dc058860cdd3d8997c4e591f9"},{"file":"homeassistant/tools/backup_results_status.py","sha256":"1588b976537d97c043411aa87fbb0a4ea8266cbdb505c974867507014e5b6207"},{"file":"homeassistant/tests/test_backup_results_status.py","sha256":"20f611c2777c446c3f9d0c61e9f9f05e65270645e3845cf768300a6da7d012ec"}]} -->
## Verifying the offsite backup receipt

The worker sends `backup/generate` once. `backup/info` exposes Backup Manager's
latest global event without a job ID. Two consecutive reads end the wait with
`backup_receipt_missing_after_failure` when neither has an agent error, the
manager is `idle`, generation recently failed, and the requested ID is absent.
A valid receipt for the exact ID and protected agent takes precedence. The
reason leaves the internal failure stage unknown. To distinguish archiving from
upload failure, correlate the receipt time with the Home Assistant log.
Without a verified receipt, retention and updates stay blocked.

The last attempt and last protected copy have separate receipts. A retention
failure after remote proof preserves the confirmed copy and blocks daily
continuation. The restore-test receipt covers files in an isolated destination.
Functional recovery requires its own evidence. Since 2026-12-11 the nightly
cycle runs the test independently every 28 days, immediately after remote
proof, with at least 3 GiB of available memory. The test cannot fail the backup.
Backup status treats a restore receipt as fresh for 32 days.

The operator can request the isolated file test in an authorized cycle with `--test-files`. Compare the two bundle digests. The status producer recognizes a separate verified copy if its capture began after the last worker result. This preserves the actual worker receipt and keeps the update gate independent.

The daily wrapper requires Recorder coverage before stopping services. Require the exact protected remote receipt with database inclusion. Only compare the daily result to its own release receipt. The MCP observation can refer to a special capture. Read origin and coverage separately and keep missing legacy fields unknown.

The dashboard producer compares the last successful restore test with the digest of the latest verified scheduled copy. A different or unidentified digest keeps coverage unconfirmed and retains the test timestamp from that receipt. The MCP also observes separate recovery captures.

<!-- /memory-record -->

<!-- memory-record {"id":"backup-compose-avulso-e-recibo","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2027-01-02","evidence":[{"file":"scripts/run-daily-host-update.sh","sha256":"7bfbcc635ca1506da05a3067750d5755435f986ae6f5bfa9885bd846e0bd7cb0"},{"file":"scripts/offsite-backup.mjs","sha256":"8a7c01dff4b7442b626a3c279b033a21424243676c695908b074675b08c2bcf1"},{"file":"scripts/rollback_cloud_locks.py","sha256":"8e29515ba8f6b25c26b2e3b21a572e9401b8cbee83bfdb79f8d8fd52ad340603"},{"file":"scripts/process-update-stage-request.sh","sha256":"832526bf896497cbc0e25e475361f90d54d8ea4d6fe0a59d601629bac5529e1e"},{"file":"scripts/prevention.test.mjs","sha256":"98ac7e2337313c58f7a743d8d0a28ebb033ea9c0e26c405f41e59bbc79971195"},{"file":"scripts/maintenance-evidence.mjs","sha256":"c24d3393741f9ca06a57503c03302008d66b9ed50e157824194ac1ecbc4ea5e8"},{"file":"scripts/request-host-git-backup.sh","sha256":"36de2d5ded395c185814cd28b42c8069a1348e1f859c75c93c7a831a3b1bf1e1"},{"file":"scripts/process-git-backup-request.sh","sha256":"e1798d86a3f8c425ac891bf0b84b233608cdb6a885558a3e84b57715c6502b15"},{"file":"scripts/process-repository-dependency-update-request.sh","sha256":"bbc64010ecec51dc3d2cd8ca5e874bc54063831adea47c7e9a053ad230994162"},{"file":"docs/GIT_BACKUP_NODERED.en.md","sha256":"7a51c231ae8f4dfb26ea55cd49f9a563ec8385c63d290fa016e824046c957ba2"},{"file":"scripts/offsite-continuity.py","sha256":"b85c73a9c3a01e00cc8ebf26e05870ba2a691df28a31dc87ccf4375d955127cb"},{"file":"scripts/offsite-continuity.test.mjs","sha256":"fb163b997b653076b1ada78854f5ffaf92cbff1ba810e8601a6706f53446fde0"}]} -->
## Standalone Compose backup under the daily lock

With the approved pause and active offsite policy, the standalone
`scripts/run-daily-host-update.sh offsite-backup` stage runs under the existing
daily lock and resource protection. It captures consistent state and waits for
readiness before remote generation. It writes the receipt for the new protected
copy. The scheduled Node-RED result has its own chronology. Compose retention
checks eligibility without pruning. Image removal requires the exact scheduled
worker caller and refuses standalone execution, preserving images. Confirm the
new copy using the receipt and the correct agent's observation. The restore-status projection keeps remote verification, file restore and isolated startup separate by bundle fingerprint. Without a matching Recorder the file restore remains valid but full recovery is unproven. A planned stop requires an operation-bound return receipt.

The operator-only `recovery-capture` command uses the existing locks and an exclusive operation ID for a coordinated capture with the Recorder. It binds the verified native copy to the Compose bundle hash and records reconciliation after an uncertain upload. The regular daily series and the restore receipts keep their own scope.

After acquiring both locks, recovery-capture checks tracked changes with git status --porcelain --untracked-files=no before creating the operation directory or writing intent. A dirty tracked checkout can therefore explain a refusal with no new receipt. Reconcile tracked work first and preserve untracked files separately.

A fresh validation_busy deferral with exit 75 linked to the daily bridge window can admit one standalone encrypted copy under both locks. The intent in the local offsite evidence directory precedes the attempt. Reconcile it without retrying if the outcome is unknown. This copy leaves Git deferred and cannot authorize updates. Repository dependencies require ordered, current Git and normal offsite success receipts. The private bundle records the repository revision as metadata. Preserve unpublished commits and protection files separately.

With the coordinator recovery unit installed, the host checks the daily lock
and waits up to one minute for an admitted Zigbee operation to finish before
stopping MQTT and Node-RED. Unconfirmed readiness blocks the stop. The host
must retain exclusion while Node-RED itself is stopped.

The private policy decides whether the active Node-RED flows join the copy: 13
components without `nodered_flows`, 14 with it. Restore writes them to private
staging, never over the versioned `flows.json`. Consumers of the count include
`atualizacoes_diarias`, `offsite-continuity.py` and `backup_results_status.py`.
The administrative approval channel refuses `.local-secrets`, so the policy
change is a separate owner step.

The automatic DietPi worker requires linked receipts. It admits the request within ten minutes of the verified copy and before 02:00 local time. An unresolved earlier effect blocks a new execution and preserves its record. The automatic Core stage requires the bound DietPi receipt and refuses admission after ten minutes from its completion or at 03:00 local time. The Core receipt can be replayed until the container gate consumes it, within ten minutes of its completion and before 03:00 local time.

Containers and Codex CLI require the preceding sealed receipt and a bounded request. A missing queue acknowledgement can reuse the same ID for up to 120 seconds within the original deadline. An interrupted host reservation without a terminal receipt prevents execution again.

If the image stage reports `validation_busy` after readiness, check the Docker recovery record and the image receipt on descriptor 3 before retrying. The worker requires a converged image, a matching local Compose commit ahead of the remote tracking branch and evidence that validation requires another machine before accepting `publication=deferred`. Verify publication separately. A later storage cleanup failure still stops the cycle.

<!-- /memory-record -->

<!-- lang: pt-BR -->

# Contrato de restore, bootstrap e demo

O contrato vigente está em `restore/private-state-manifest.yaml`, validado por
`restore/schema.json`; formato de bundle, plan/verify/apply, rollback e limites
estão em `docs/RESTORE_CONTRACT.md`.

- Plan e verify nunca iniciam containers nem leem valores privados para exibir.
- Apply exige confirmação explícita, rejeita destinos perigosos e prepara
  rollback; estado externo de agentes requer procedimento separado.
- `make restore-test` usa somente bundle e destinos temporários sintéticos.
- `make bootstrap` cria templates privados ausentes, nunca sobrescreve e deixa
  credenciais/identidades específicas como gaps manuais.
- `modules/features.json` define `core` como Home Assistant, Node-RED e
  Mosquitto; o overlay `compose.modules.yml` torna serviços adicionais
  selecionáveis sem mudar o Compose principal.
- `make demo` executa somente eventos lógicos em memória, sem rede, credenciais
  ou despacho para dispositivos; o cenário cobre coordenação de chegada,
  deduplicação, descarte stale/out-of-order, sinais de saúde e reload sintético
  de contexto após restart. A saída publicada é verificada pelos testes.
- `scripts/ai-context-recovery.mjs` verifica AGENTS, índices e memórias contra o
  commit sem consultar runtime privado. Conhecimento existente apenas nesse
  runtime é `knowledge_not_versioned`. O resultado prova disponibilidade de
  arquivos, não leitura ou uso por outra sessão Codex; `agent_context_ready`
  permanece somente como campo de compatibilidade.

Para instalação, módulos e demo, consulte também
`docs/INSTALACAO_RESTAURACAO_SMART_HOME.md` e `docs/BOOTSTRAP_DEMO.md`.

<!-- memory-record
id: backup-externo-separado-no-onedrive
category: ARCHITECTURE
kind: PROJECT_DECISION
last_verified: 2026-10-14
evidence:
  - restore/offsite-backup-policy.json@sha256:987b046edffaef4b312865e9a8da5166704a432d2fcb92aea80d1a5951c629aa
  - scripts/offsite-backup.mjs@sha256:53d171b5cf0307d85b73b4905445564dcd3f598cb26f1faff542779252348017
  - docs/RESTORE_CONTRACT.md@sha256:a51cd15e8d104af774adac19e4454113bcc0ca31f4022379183df16678b4b4d8
-->
## Backup externo separado com retenção Compose estrita

O Home Assistant usa a integração oficial do OneDrive, limitada à pasta do
aplicativo, com criptografia habilitada e exclusão permanente desabilitada. O
estado dos demais serviços forma um bundle canônico datado, capturado somente
nas janelas de parada aprovadas, validado contra o fechamento de dependências do
manifesto e incluído em um backup nativo protegido e remoto-only do HA, sem
ampliar o escopo `Files.ReadWrite.AppFolder`. `rclone` permanece fallback não
configurado; `sync` e exclusão genérica continuam proibidos. A única remoção
automática permitida é a retenção da série Compose criada pela rotina. Volumes de
autenticação de agentes e identidade SSH exigem aprovação separada. O HA pode
validar conexão, disponibilidade, proteção e presença do backup pela API
WebSocket já autenticada, consumindo a credencial de forma opaca e publicando
somente resultado sanitizado. O backup deve falhar fechado antes da criação se
o destino estiver sem proteção e só termina quando o mesmo identificador
aparecer no OneDrive como `protected: true`. Em 2026-10-13 foram preservados dois
backups locais e confirmados dois remotos: o completo do HA e o envelope dos 13
componentes. Ambos foram baixados e descriptografados; o primeiro passou por
validação de arquivo, registros e integridade SQLite, e o segundo por checksums e
restore de arquivos isolado. Nenhum serviço restaurado foi iniciado. A rotina
Node-RED bloqueia updates sem esse recibo. A primeira execução agendada, em 14
de outubro de 2026, falhou antes da cópia externa porque o Backup Manager do HA
ainda estava `blocked` após a captura consistente; não houve nova cópia,
retenção ou updates. O worker agora espera `backup/info` informar `idle` por até
180 segundos antes de um único `backup/generate`. A configuração versionada
move a cadeia para 01:00 no `TZ` do Node-RED (BRT nesta instalação), antes das
rotinas das 03:00, da janela automática
do HA de aproximadamente 04:45 a 05:45 e da manutenção de storage das 06:23,
mantendo o limite de 10 minutos. O fluxo foi carregado em 14/10/2026; o primeiro
ciclo automático nessa janela ainda não foi observado. A retenção aprovada limita a série
diária Compose a 90 cópias ou 90 dias, só depois de uma nova cópia externa
verificada. Apenas IDs criados pela rotina e presentes no registro privado podem
ser candidatos; backups anteriores do HA e outros arquivos ficam fora. A cópia
mais nova é preservada, e remoções vão somente para a lixeira do OneDrive, com
exclusão permanente e esvaziamento proibidos. A ativação teve dry-run com zero
candidatos e zero remoções. A série ativa é estimada em 38,4 GB, sem lixeira;
30 dias nela podem acrescentar temporariamente 12,8 GB. Quota insuficiente ou
divergência deve preservar cópias e bloquear os updates. Kit de emergência e
senha ficam guardados fora do destino.

<!-- memory-record {"id":"ensaio-neutro-nao-comprova-recuperacao-de-servicos-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"restore/service-recovery-contract.mjs","sha256":"6a5b1d2809373e65a553fcd35338004aec609055bb84ecf274c383d4ff5d4558"},{"file":"scripts/service-recovery-isolation-probe.mjs","sha256":"0716e957312e8dd3add37bf2b1213acc7e84a9a011c548d990c33174f9cad35e"},{"file":"scripts/service-recovery-contract.test.mjs","sha256":"7aee0ee9dbf78c0af9e7a18cf994c69e05b9c08914af2b8437c15118be3afcf3"},{"file":"restore/service-recovery-isolation.acceptance.json","sha256":"5b32e4c8a022eda4bb2d3a171232b9eeb52a94ec7b8540d96d4db4ba3cd1af73"},{"file":"docs/RESTORE_CONTRACT.md","sha256":"b94747eacbdb4fe8b9b25e159bc7f6126eb7be63fd65228ef840d4fcd2792ebe"},{"file":"restore/process-boundary.c","sha256":"51e6723fb8560d2d237a5e50674f65e41d6e1bd84ec104fbada35a9a3c849a8d"},{"file":"restore/fixtures/process-boundary-probe.py","sha256":"67ecbf691ac368360edaae2c98b74d8218ea4608af69a8bb6c7a8f148816b3e8"},{"file":"scripts/service-recovery-process-boundary.test.mjs","sha256":"289b23b8759a7fd15d4f490509630412a883aaee2f01fe41d8b25c508a8299a1"},{"file":"restore/PROCESS_BOUNDARY.md","sha256":"6fbc1acdcf465d16c8a4f6af1cfff29b5a7090a607e2fac3659ce33a900c5c7f"},{"file":"restore/process-boundary.acceptance.json","sha256":"eb5b20c8b3114360dee613b7c5200ed638c2b4b437f1f677f9f13b1aa81288ab"},{"file":"restore/guest_archive.py","sha256":"0f6a1e566f3a4152286ac10d4cfb4000988e1a7fb962dacca04d2d3c98a74a53"},{"file":"restore/test_guest_archive.py","sha256":"2f7af5153b02d279d6abcea19b682b1af9050e2cf443cce5a68cab8ac6903524"},{"file":"scripts/guest-archive.test.mjs","sha256":"5a1a4f3b50136128bd63adbf6e3ef2a9a3f6a4080bea7ff8d4ace526292b1568"},{"file":"scripts/restore.mjs","sha256":"b8a4995f0169e9e613b5f56d4373b5b0823cd82adb1be77588c0986ff0531515"},{"file":"scripts/restore.test.mjs","sha256":"458c3cbe93c3d1750125b32bc7882d32a7613b25c54e7a7eb51dbcb17c7c3d70"},{"file":"restore/qemu_io.py","sha256":"72216dd4f968528cc755e439c6824b885a09f9f760367fcce4b9da301d4065a7"},{"file":"restore/test_qemu_io.py","sha256":"2a0cb4f5ac20e51d3105ffbe2be26518dcd5a4b95b9c705616ac0aa6235c91ac"},{"file":"scripts/service-recovery-qemu-io.test.mjs","sha256":"099fb75e11e51ac49a25c9db74ca7cc7da0b34b7827aeb9e4d633fa5c46d7520"},{"file":"docs/RESTORE_CONTRACT.en.md","sha256":"0e68a703982d8b6c4cf9cc8f5d90cb84ce1a65c61c93bf49e76e862c420e3dfc"}]} -->
## Isolamento neutro e prontidão restaurada têm evidências separadas

O contrato de prontidão preserva os critérios canônicos dos sete serviços; seu avaliador puro recebe observações e não coleta nem comprova recuperação. O ensaio neutro executa somente dois programas Python fixos, sem backup, mounts ou dispositivos, em namespace sem rotas e com comunicação por loopback. O aceite sanitizado registra prova e limpeza reais, com zero serviços restaurados. O backend padrão exige cgroup de memória; python_rlimit_as é uma preparação explícita limitada ao programa fixo, com limite hard verificado e rejeição de alocação maior, sem fallback automático nem extensão para aplicações restauradas. A CLI Docker rejeita ulimit as. O chamador deve selar fontes, conferir autoridade e recursos e persistir intents exclusivos; efeitos incertos não são repetidos. Chave consumida, rádio físico e restauração funcional continuam exigindo os respectivos escopos e provas.

O auxiliar C de testes exige usuário sem capabilities, acrescenta seccomp e limita AS por grupo de threads. Perfis de VM acrescentam um supervisor PID1 separado, com teto próprio e watchdog monotônico; apenas um filho host pode executar o emulador. O ensaio explícito com software público comprovou OOM no cgroup do guest, limites nativos dos dois processos e limpeza sem KVM. Isso é prova de recursos, não de recuperação das aplicações ou de segurança do guest TCG; a contenção externa precisa de revisão própria. A alternativa de processo único não representa aplicações com filhos. Dimensionamento das aplicações, acesso adicional a backup/chave e rádio continuam pendentes. Carregadores ELF executados diretamente precisam de permissão de execução; leitores de limites toleram espaços finais, e sockets Unix exigem caminhos curtos ligados ao diretório próprio.

O parser de arquivos para o guest mantém bundle Compose e snapshot HA completo em destinos distintos. Exige registros de identidade e Recorder não vazio no snapshot HA; backups aninhados participam da leitura autenticada, mas não são extraídos. Rejeita links, objetos especiais, sparse files, duplicatas, caminhos inseguros e limites de expansão. O selo exige securetar v3 e consumo integral da cauda; falha deixa saída em quarentena, sem executar serviços ou autorizar repetição. Testes sintéticos não comprovam a autenticação dos arquivos privados nem a recuperação real.


Para membros gzip muito comprimidos, use descompressão incremental com gzip.GzipFile antes do tar streaming e um adaptador com buffer criptográfico limitado. A leitura gzip streaming interna de tarfile pode copiar repetidamente grandes buffers expandidos ao ignorar membros. O parser valida CRC/trailer gzip e drena o mesmo buffer até o fim autenticado antes do selo; a otimização não renova escopos consumidos nem altera limites da VM.

No guest isolado, restorePlan e applyRestore aceitam targetFacts programático com identidade completa obtida independentemente e selada pelo launcher. A arquitetura precisa coincidir com o processo; revisão conhecida e mapa não vazio de digests são obrigatórios, incluindo cada serviço registrado. Nesse modo não há Git nem Compose local; diferenças continuam bloqueando apply, sem override e sem alterar confirmação, manifesto, cobertura, espaço ou rollback. Não derive identidade de destino do próprio backup.

O adaptador puro qemu_io limita somente o slot conhecido do disco finito a um I/O thread e dois workers precriados. Exige o sandbox existente com spawn=deny e rejeita slot duplicado, outro caminho ou perfil prévio. Não executa VM nem concede acesso; o launcher continua responsável por selar fontes e imagens, conferir a contenção e registrar cada operação. Testes de argumentos não comprovam recuperação funcional.

<!-- /memory-record -->

<!-- memory-record {"id":"retencao-de-rollback-com-prova-remota-pt-br","category":"ARCHITECTURE","kind":"VERIFIED_FACT","last_verified":"2026-12-18","evidence":[{"file":"scripts/rollback_cloud_policy.py","sha256":"1a598271a6bce3a6b0279e32a41aa81a4c23b63acb5bfdf3a2144bed13379602"},{"file":"scripts/rollback_cloud_cycle.py","sha256":"fcb62552b4375c771ac68671e22633720654a9da2877002567ab607f0ee8cafa"},{"file":"scripts/rollback_cloud_local.py","sha256":"fd750c4073e4762185f8c269b9caf8c38854644f9eaa34c0cf29b03450c1f06a"},{"file":"scripts/rollback_cloud_daily.py","sha256":"4234f88f6f792a71d99562ef2f75cfff61c9f869a53cb990681031b0b96aedfa"},{"file":"scripts/offsite-backup.mjs","sha256":"8a7c01dff4b7442b626a3c279b033a21424243676c695908b074675b08c2bcf1"},{"file":"docs/RESTORE_CONTRACT.md","sha256":"b94747eacbdb4fe8b9b25e159bc7f6126eb7be63fd65228ef840d4fcd2792ebe"}]} -->
## Retenção de rollback exige prova remota por imagem

A continuação do backup offsite usa operações estáveis por image ID, locks do ciclo existente e recibos duráveis. A elegibilidade protege contêineres ativos e parados, Compose, referências versionadas e imagens de restauração. A retirada requer arquivo exportado íntegro, manifesto e blobs validados, download OneDrive integral com SHA256 coincidente e releitura das referências. Resultado incerto exige observar a mesma operação.

A política fixa duas imagens e 2 GiB comprimidos por 24 horas, com gates de RAM e carga. O staging local transitório exige 6 GiB livres e conserva piso de 4 GiB. Sua limpeza exige retirada da imagem registrada duravelmente e identidade/hash do arquivo próprio. O transporte do desktop é carregado apenas na alternativa explicitamente habilitada. O modo de prévia consulta o inventário sem exportar, enviar ou retirar. A execução agendada e a recuperação funcional têm recibos próprios.

<!-- /memory-record -->

<!-- memory-record {"id":"backup-externo-reconcilia-recibo-exato-do-ha-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2026-12-28","evidence":[{"file":"scripts/offsite-backup.mjs","sha256":"8a7c01dff4b7442b626a3c279b033a21424243676c695908b074675b08c2bcf1"},{"file":"scripts/offsite-backup.test.mjs","sha256":"92a22edb1139338bd1c0d3c55f7f798b0fdc407122a7ce4c2eb7a701d01538aa"},{"file":"scripts/offsite-command-result.test.mjs","sha256":"9b9115e58b3e4fbec9a660fc3b3482f534f46a9dc058860cdd3d8997c4e591f9"},{"file":"homeassistant/tools/backup_results_status.py","sha256":"1588b976537d97c043411aa87fbb0a4ea8266cbdb505c974867507014e5b6207"},{"file":"homeassistant/tests/test_backup_results_status.py","sha256":"20f611c2777c446c3f9d0c61e9f9f05e65270645e3845cf768300a6da7d012ec"}]} -->
## Verificação do recibo do backup externo

O worker emite um único backup/generate. A consulta backup/info expõe o último evento global do Backup Manager sem ID do job. Duas leituras consecutivas, sem erro de agente, com o gerenciador idle, falha recente de geração e ausência do ID solicitado encerram a espera com backup_receipt_missing_after_failure. Um recibo válido do ID exato e do agente protegido tem precedência. O motivo não identifica a etapa interna da falha. Para distinguir falha de arquivamento e de envio, correlacione o horário do recibo com o log do Home Assistant. Sem recibo verificado, retenção e atualizações permanecem bloqueadas.

A última tentativa e a última cópia protegida têm recibos separados. Uma falha de retenção após a prova remota mantém a cópia confirmada e bloqueia a continuação diária. O recibo de teste de restauração cobre arquivos em destino isolado. A recuperação funcional exige prova própria. Desde 11/12/2026 o ciclo noturno roda esse teste sozinho a cada 28 dias, logo após a prova remota, com piso de 3 GiB de memória disponível e sem nunca falhar o backup; o status dos backups considera o recibo de restauração fresco por 32 dias.

O operador pode solicitar o teste isolado de arquivos em um ciclo autorizado com `--test-files`. Compare os hashes dos dois pacotes. O produtor de estado reconhece uma cópia avulsa verificada se a captura começou após o último resultado do worker. Isso preserva o recibo real do worker e mantém independente a autorização das atualizações.

O produtor do painel compara o último teste bem-sucedido de restauração com o hash da última cópia verificada da rotina. Um hash diferente ou ausente deixa a cobertura sem confirmação e preserva a data do teste daquele recibo. O MCP também observa capturas de recuperação separadas.

A cópia diária exige cobertura do Recorder antes de parar serviços. Confira o recibo remoto protegido exato com banco incluído. Compare o resultado diário apenas com seu próprio recibo de liberação. A observação do MCP pode se referir a uma captura especial. Leia origem e cobertura separadamente e trate campos antigos ausentes como desconhecidos.

<!-- /memory-record -->

<!-- memory-record {"id":"backup-compose-avulso-e-recibo-pt-br","category":"OPERATING_PROCEDURE","kind":"VERIFIED_FACT","last_verified":"2027-01-02","evidence":[{"file":"scripts/run-daily-host-update.sh","sha256":"7bfbcc635ca1506da05a3067750d5755435f986ae6f5bfa9885bd846e0bd7cb0"},{"file":"scripts/offsite-backup.mjs","sha256":"8a7c01dff4b7442b626a3c279b033a21424243676c695908b074675b08c2bcf1"},{"file":"scripts/rollback_cloud_locks.py","sha256":"8e29515ba8f6b25c26b2e3b21a572e9401b8cbee83bfdb79f8d8fd52ad340603"},{"file":"scripts/process-update-stage-request.sh","sha256":"832526bf896497cbc0e25e475361f90d54d8ea4d6fe0a59d601629bac5529e1e"},{"file":"scripts/prevention.test.mjs","sha256":"98ac7e2337313c58f7a743d8d0a28ebb033ea9c0e26c405f41e59bbc79971195"},{"file":"scripts/maintenance-evidence.mjs","sha256":"c24d3393741f9ca06a57503c03302008d66b9ed50e157824194ac1ecbc4ea5e8"},{"file":"scripts/request-host-git-backup.sh","sha256":"36de2d5ded395c185814cd28b42c8069a1348e1f859c75c93c7a831a3b1bf1e1"},{"file":"scripts/process-git-backup-request.sh","sha256":"e1798d86a3f8c425ac891bf0b84b233608cdb6a885558a3e84b57715c6502b15"},{"file":"scripts/process-repository-dependency-update-request.sh","sha256":"bbc64010ecec51dc3d2cd8ca5e874bc54063831adea47c7e9a053ad230994162"},{"file":"docs/GIT_BACKUP_NODERED.en.md","sha256":"7a51c231ae8f4dfb26ea55cd49f9a563ec8385c63d290fa016e824046c957ba2"},{"file":"scripts/offsite-continuity.py","sha256":"b85c73a9c3a01e00cc8ebf26e05870ba2a691df28a31dc87ccf4375d955127cb"},{"file":"scripts/offsite-continuity.test.mjs","sha256":"fb163b997b653076b1ada78854f5ffaf92cbff1ba810e8601a6706f53446fde0"}]} -->
## Backup Compose avulso com o lock diário

Com a pausa aprovada e a política offsite ativa, a etapa isolada `scripts/run-daily-host-update.sh offsite-backup` sob o lock diário existente e a proteção de recursos executa a captura consistente e aguarda a prontidão antes da geração remota. Ela grava o recibo da nova cópia protegida. O resultado agendado do Node-RED tem cronologia própria. A retenção Compose observa elegibilidade sem podar. A retirada de imagens exige o chamador exato do worker agendado e recusa a execução avulsa, preservando as imagens. Confira o recibo e a leitura do agente correto para confirmar a nova cópia. A projeção restore-status separa verificação externa, restauração dos arquivos e inicialização isolada pelo hash do pacote. Sem Recorder vinculado, a restauração dos arquivos continua válida e a recuperação completa fica sem prova. Uma parada planejada exige recibo de retorno vinculado à operação.

O comando `recovery-capture`, restrito ao operador, usa os locks existentes e um ID de operação exclusivo para a captura coordenada com Recorder. Ele vincula a cópia nativa verificada ao hash do bundle Compose e registra a necessidade de conciliação após um upload incerto. A série diária e os recibos de restauração preservam seu próprio escopo.

Depois de obter os dois bloqueios, recovery-capture verifica as alterações rastreadas com git status --porcelain --untracked-files=no antes de criar o diretório da operação ou registrar a intenção. Alterações rastreadas podem explicar uma recusa sem recibo novo. Reconcilie primeiro o trabalho rastreado e preserve os arquivos não rastreados separadamente.

Um adiamento recente por validation_busy com saída 75 vinculado à janela diária da ponte pode admitir uma cópia avulsa criptografada sob as duas travas. A intenção no diretório local de evidências precede a tentativa. Se o resultado for incerto, reconcilie sem repetir. A cópia mantém o Git adiado e não autoriza atualizações. Dependências do repositório exigem recibos atuais e ordenados de sucesso Git e de backup externo normal. O pacote privado registra a revisão como metadado. Preserve separadamente commits inéditos e arquivos de proteção.

Com a unidade de recuperação do coordenador instalada, o host confere a trava
diária e aguarda até um minuto pelo fim de uma operação Zigbee já admitida
antes de parar MQTT e Node-RED. Sem confirmação, a parada é bloqueada. O host
precisa manter a exclusão enquanto o próprio Node-RED estiver parado.

A política privada decide se os fluxos ativos do Node-RED entram na cópia: 13
componentes sem `nodered_flows`, 14 com ele. A restauração os grava numa área
privada, nunca sobre o `flows.json` versionado. Quem confere a contagem inclui
`atualizacoes_diarias`, `offsite-continuity.py` e `backup_results_status.py`.
O canal de aprovação administrativa recusa `.local-secrets`, então a mudança da
política é uma etapa separada do proprietário.

O worker automático do DietPi exige recibos vinculados. Ele admite o pedido em até dez minutos após a cópia verificada e antes das 02h locais. Um efeito anterior inconclusivo bloqueia nova execução e preserva seu registro. A etapa automática do Core exige o recibo vinculado do DietPi e recusa a admissão após dez minutos da conclusão ou às 03h locais. O recibo do Core pode ser relido até o gate de containers consumi-lo, em até dez minutos da conclusão e antes das 03h locais.

Containers e Codex CLI exigem o recibo selado da etapa anterior e um pedido com prazo. Se o aceite se perder, o mesmo ID pode ser retomado por até 120 segundos dentro do prazo original. Uma reserva interrompida no host sem recibo terminal impede nova execução.

Se a etapa de imagens indicar `validation_busy` após confirmar a prontidão, confira o registro de recuperação do Docker e o recibo de imagens no descritor 3 antes de repetir. Para aceitar o adiamento, a rotina exige uma imagem convergida, os arquivos Compose no commit local à frente da referência remota e prova de que a validação exige outra máquina. O recibo registra `publication=deferred`. Confira a publicação separadamente. Falha posterior na limpeza do armazenamento ainda interrompe o ciclo.

<!-- /memory-record -->
