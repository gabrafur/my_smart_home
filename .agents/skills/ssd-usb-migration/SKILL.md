---
name: ssd-usb-migration
description: Move the Raspberry Pi 5 system from the SD card to the USB-attached NVMe SSD (enclosure on a blue USB 3 port), keeping the SD card as an untouched rollback copy. Use when the owner asks to migrate to the SSD, swap the SD card, or check the new power supply or enclosure.
---

<!-- lang: en -->

# SD card to USB SSD migration

The host is the live house. Every step must leave the house running on the SD card
until the single, owner-approved cutover; the SD card is never written after the
final copy, so it stays a consistent rollback. Reply to the owner in pt-BR.

## Fixed facts (re-verify, do not assume)

- Raspberry Pi 5, DietPi on Debian. Root and `/boot/firmware` are `mmcblk0p2`
  and `mmcblk0p1`, mounted by `PARTUUID=` in `/etc/fstab` and in
  `/boot/firmware/cmdline.txt` (`root=PARTUUID=...`). `/mnt/data` lives on root.
- Target hardware: NVMe SSD in a USB 3 enclosure on a blue USB-A port, plus the
  official 27 W power supply. The case has no room for an M.2 HAT.
- Root actions only through the reviewed Root operator convention
  (`run_root.py <name> <sha256> <verb> <seq>`, one invocation per verb and seq,
  never repeating an uncertain result). `run_root.py` stops a verb after 170 s,
  so long work runs in a transient `systemd-run` unit that the operator starts
  and the `status` verb reads.

## Stage 1: preflight (read-only, any time)

Write the operator `ssd-usb-migration-<YYYYMMDD>` with a `prepare` verb that only reads and
reports. Stop and tell the owner the exact blocker if any check fails:

1. Power: `/proc/device-tree/chosen/power/max_current` must be `5000`. A value
   such as `900` means the official 27 W supply is not installed or not
   negotiating; the USB ports are then limited to 600 mA and the SSD must not
   be used. Never work around it with `usb_max_current_enable`.
2. Exactly one new disk with `TRAN=usb` (never `mmcblk*`), size at least twice
   the used space of `/`. Pin it by its `/dev/disk/by-id/usb-*` path and serial;
   every later verb re-checks that identity.
3. Enclosure bridge from `lsusb`: Realtek `0bda:9210`/`0bda:9220` or ASMedia
   `174c:2362` are accepted; JMicron `152d:0583` (JMS583) is refused. The driver
   should be `uas` (`lsusb -t`), with no `reset`/`I/O error` lines for that
   device in `dmesg`.
4. Existing partitions on the SSD: report them; wiping a disk that is not empty
   needs the owner's explicit confirmation in the current conversation.
5. Host: `free -h` with at least 2 GiB available, no daily maintenance,
   publication or validation lock held, no update window running.
6. Bootloader: record `rpi-eeprom-config` (current `BOOT_ORDER`) and the EEPROM
   version. Pi 5 digits: `1` SD, `4` USB mass storage, `6` NVMe, `f` restart.

## Stage 2: first copy (house keeps running on the SD card)

Verb `apply`, after a clean preflight:

1. Partition the pinned SSD with `sfdisk` (DOS label, new random disk id):
   p1 512 MiB type `c`, p2 the rest type `83`. `mkfs.vfat -F 32 -n bootfs` and
   `mkfs.ext4 -L rootfs`. Record the new PARTUUIDs.
2. Mount under `/mnt/ssd-migration/{root,boot}` and start a transient unit
   with `Nice=19` and `IOSchedulingClass=idle`:
   `rsync -aHAXx --numeric-ids --delete / /mnt/ssd-migration/root/` and
   `rsync -rt --delete /boot/firmware/ /mnt/ssd-migration/boot/`.
   `-x` keeps out `/proc`, `/sys`, `/dev`, `/run`, `/tmp`, `/var/log` and zram.
   Log to the private operator directory only.
3. `status` reports the unit state, exit code and the log tail. If SSH,
   Home Assistant or Node-RED degrade during the copy, stop the unit; it can
   be resumed later because rsync is incremental.

This stage changes nothing on the SD card and needs no downtime.

## Stage 3: cutover (only with the owner's explicit go-ahead)

Ask the owner for a time window and tell them the house will be down for a few
minutes. Run the cutover only after they confirm in the current conversation;
record that confirmation in the operator receipt. Verb `upgrade` starts one
transient unit that, in order:

1. stops the writers: `cron`, then `docker.socket` and `docker` (all
   containers stop cleanly);
2. runs the final `rsync` passes of stage 2 (small delta);
3. on the SSD only, rewrites `PARTUUID=` in `etc/fstab` and `root=PARTUUID=` in
   `cmdline.txt` to the new ids, and verifies both by reading them back;
4. sets `BOOT_ORDER=0xf14` (USB first, then SD) with `rpi-eeprom-config
   --apply`;
5. reboots.

If any step before the reboot fails, the unit restarts `docker` and `cron`,
leaves the EEPROM unchanged and records the failure: the house is back on the
SD card exactly as before.

## Stage 4: verify after the reboot

- `findmnt /` and `findmnt /boot/firmware` show the SSD PARTUUIDs; the SD card
  is not mounted.
- All containers are running; Home Assistant, Node-RED, MQTT and the Zigbee
  bridge are healthy; the memory guardian returns fresh results; no new error
  notices.
- `dmesg` has no USB resets or I/O errors for the SSD.
- Then tell the owner to remove the SD card (it is unmounted, no power-off
  needed) and keep it labelled as the rollback copy for 2 to 4 weeks.

## Rollback

- SSD does not boot or the house is not back within 10 minutes: the owner
  unplugs the SSD and power-cycles; the Pi boots the SD card, consistent as of
  the cutover.
- Booted from the SSD but must go back: set `BOOT_ORDER` back to the recorded
  value and reboot with the SD card inserted. Anything written after the
  cutover exists only on the SSD; say so before doing it.

Planned return to the SD card (not rehearsed yet; needs a window, the owner's
authorization and the owner at the Pi to power-cycle or unplug the SSD if the
SD card does not come back):

1. Read-only first: `rpi-eeprom-config` shows `BOOT_ORDER=0xf14` (USB, then
   SD). The original order, recorded before the cutover, is `0xf461` (SD, NVMe,
   USB). Check where the SD card is: on 10/12/2026, after the cutover, it was
   still in the slot and unmounted (`lsblk` lists `mmcblk0` and its two
   partitions with no mount point). If it was removed since, the owner inserts
   it. Confirm it is the labelled rollback copy and still has its own PARTUUIDs
   in `cmdline.txt` and `/etc/fstab`.
2. Preserve what was written since the cutover. With the SD card in the slot
   while the house runs on the SSD, mount its root partition read-write
   under a temporary path, then in the window stop the stack and copy only the
   data trees that changed (`/mnt/data/docker` without `.git` objects already on
   the remote, and the Home Assistant database) with `rsync -aHAX --bwlimit`.
   Never copy the SSD's `/etc/fstab`, `cmdline.txt` or boot partition over the
   SD card's. `sync`, unmount, and keep the SSD untouched as the copy of record.
   If the owner prefers not to copy, say which days of history and backups exist
   only on the SSD.
3. Set `BOOT_ORDER=0xf461` with `rpi-eeprom-config --apply` and an explicit
   config file (the same EEPROM image, no upgrade), power off, unplug the SSD,
   power on.
4. Verify as in Stage 4 with the roles swapped: `/` on `mmcblk0`,
   `sensor.raspberry_pi_system_disk` = `sd_card`, guardian line
   `storage_kind=sd_card`, no new error notices. The storage trend and the slow
   disk counters restart on their own for the SD card.

## After the migration

Since 10/12/2026 the storage monitoring follows the disk behind `/` on its own:
`scripts/host-memory-guardian.mjs` and `scripts/raspberry-mcp/maintenance_evidence.py`
resolve it from `/proc/self/mountinfo` and `/sys/dev/block`, the guardian line
ends with `storage_device=` and `storage_kind=`, and the Node-RED notice is
titled "Disco do sistema do Raspberry Pi lento" (same notification id). Home
Assistant shows the active media in `sensor.raspberry_pi_system_disk`. No code
change is needed for the cutover or a rollback. After the cutover, check that
these all name the SSD, and record the new hardware in project memory.

## Lessons from the 10/12/2026 preparation

- With the `uas` driver, udev reports `ID_BUS=ata`, not `usb`. Pin the disk by
  serial, model, sector count, USB vendor:product and a `/usb` sysfs path.
- The root disk uses `mq-deadline`, which ignores `IOSchedulingClass=idle`.
  Throttle the copy with `rsync --bwlimit` (25 MB/s kept the house responsive)
  and `MemoryHigh=` on the unit.
- `rpi-eeprom-config --apply <file>` without an image flashes the newest
  EEPROM image in the firmware directory, so the cutover can also upgrade the
  bootloader. Tell the owner the version change before the window.

## Lessons from the first day on the SSD (10/12/2026)

- A boot unit ordered `Before=` a socket must not keep the default
  `After=basic.target`: sockets start before `basic.target`, so systemd closes an
  ordering cycle and drops the socket jobs at boot. The daily maintenance lock
  unit now uses `DefaultDependencies=no`. Run `systemd-analyze verify
  graphical.target` for any unit change that touches socket ordering.
- Storage history and the slow disk alert must follow the disk identity. A
  trend that mixed SD and SSD samples showed a false −52.8 pp; the slow disk
  counters could add an SD reading to an SSD one. Both now restart on a disk
  change and keep the old history.
- The maintenance snapshot keeps the old filesystem size until its next run, so
  any share derived from it must divide by the current filesystem size.
- The SCSI `ioerr_cnt` of the SSD counts every command the device rejected,
  including unsupported queries from diagnostic tools. It read 5 on the first
  day with no I/O error, reset or timeout in the kernel log for the disk or its
  USB port. Treat it as a disk fault only when it grows together with kernel
  errors (`binary_sensor.raspberry_pi_system_disk_errors`).
- The enclosure (Realtek bridge) passes NVMe SMART through: `smartctl -d sntrealtek`
  as root reads health, temperature, wear (`percentage_used`), spare and media
  errors. Without root the plain `smartctl` recognises the route and is refused;
  use the reviewed root read, never a write or self-test. First read on
  10/12/2026: passed, 41 °C, 0 % used, 100 % spare, 0 media errors. Since 12/12/2026 the
  root unit `raspberry-ssd-smart` reads it every 5 min for the System panel and Eva
  (docs/RASPBERRY_PI_SYSTEM_HEALTH.md, "Saúde NVMe do SSD").
- The memory guardian ties its counter baseline to the boot (`boot_id`) and the
  medium (device, model, size). The line ends with `storage_baseline=`
  (`continuous`, `first_sample`, `media_changed`, `boot_changed`, `gap`,
  `counter_reset`); without `continuous` there is no latency, and the slow disk
  alert never counts the silence before a disk change as a stall.
- Root gateways pin lock files by `dev` and `ino`, not only by path. The copy
  gives every lock a new identity, so the catalogue gateway refused dispatch
  and Eva's event delivery stopped with `client_standing_unconfirmed` (11/12/2026).
  After the cutover, compare `native.locks` in
  `/etc/raspberry-maintenance/install-enrollment.json` with `stat` of each lock
  (never probe a lock with `flock`). Re-pin only `dev` and `ino` when uid, gid
  and mode still match, with a compare-and-swap write and a kept copy for rollback.
- PMIC telemetry (`vcgencmd pmic_read_adc`) needs `/dev/vcio`; the root
  collector `raspberry-throttling-collect` reads it and the kernel log, and Home
  Assistant reads its status file. There is no input current, so no input power.

<!-- lang: pt-BR -->

# Migração do cartão SD para o SSD USB

O host é a casa ativa. Cada etapa deve deixar a casa rodando no cartão SD até a
virada única aprovada pelo proprietário; o cartão SD nunca é escrito depois da
cópia final, então continua sendo um rollback consistente. Responda ao
proprietário em pt-BR.

## Fatos fixos (reverifique, não presuma)

- Raspberry Pi 5, DietPi sobre Debian. A raiz e `/boot/firmware` são `mmcblk0p2`
  e `mmcblk0p1`, montadas por `PARTUUID=` em `/etc/fstab` e em
  `/boot/firmware/cmdline.txt` (`root=PARTUUID=...`). `/mnt/data` fica na raiz.
- Hardware de destino: SSD NVMe num gabinete USB 3 numa porta USB-A azul, mais
  a fonte oficial de 27 W. O case não tem espaço para um HAT M.2.
- Ações de root só pela convenção revisada de operador root
  (`run_root.py <name> <sha256> <verb> <seq>`, uma invocação por verbo e seq,
  nunca repetindo um resultado incerto). `run_root.py` interrompe um verbo após
  170 s, então trabalho longo roda numa unidade transitória `systemd-run` que o
  operador inicia e o verbo `status` lê.

## Etapa 1: pré-verificação (só leitura, a qualquer hora)

Escreva o operador `ssd-usb-migration-<YYYYMMDD>` com um verbo `prepare` que só lê e
relata. Pare e diga ao proprietário o bloqueio exato se alguma verificação falhar:

1. Energia: `/proc/device-tree/chosen/power/max_current` deve ser `5000`. Um
   valor como `900` significa que a fonte oficial de 27 W não está instalada ou
   não está negociando; as portas USB ficam então limitadas a 600 mA e o SSD não
   deve ser usado. Nunca contorne isso com `usb_max_current_enable`.
2. Exatamente um disco novo com `TRAN=usb` (nunca `mmcblk*`), com tamanho de
   pelo menos o dobro do espaço usado em `/`. Fixe-o pelo caminho
   `/dev/disk/by-id/usb-*` e pelo número de série; todo verbo seguinte
   reverifica essa identidade.
3. Ponte do gabinete pelo `lsusb`: Realtek `0bda:9210`/`0bda:9220` ou ASMedia
   `174c:2362` são aceitas; JMicron `152d:0583` (JMS583) é recusada. O driver
   deve ser `uas` (`lsusb -t`), sem linhas de `reset`/`I/O error` desse
   dispositivo no `dmesg`.
4. Partições existentes no SSD: relate-as; apagar um disco que não esteja vazio
   exige confirmação explícita do proprietário na conversa atual.
5. Host: `free -h` com pelo menos 2 GiB disponíveis, nenhuma trava de
   manutenção diária, publicação ou validação ativa, nenhuma janela de update
   em execução.
6. Bootloader: registre `rpi-eeprom-config` (`BOOT_ORDER` atual) e a versão da
   EEPROM. Dígitos do Pi 5: `1` SD, `4` armazenamento USB, `6` NVMe, `f`
   reiniciar.

## Etapa 2: primeira cópia (a casa continua rodando no cartão SD)

Verbo `apply`, depois de uma pré-verificação limpa:

1. Particione o SSD fixado com `sfdisk` (rótulo DOS, novo id de disco
   aleatório): p1 com 512 MiB tipo `c`, p2 com o resto tipo `83`.
   `mkfs.vfat -F 32 -n bootfs` e `mkfs.ext4 -L rootfs`. Registre os novos
   PARTUUIDs.
2. Monte em `/mnt/ssd-migration/{root,boot}` e inicie uma unidade transitória
   com `Nice=19` e `IOSchedulingClass=idle`:
   `rsync -aHAXx --numeric-ids --delete / /mnt/ssd-migration/root/` e
   `rsync -rt --delete /boot/firmware/ /mnt/ssd-migration/boot/`.
   `-x` deixa de fora `/proc`, `/sys`, `/dev`, `/run`, `/tmp`, `/var/log` e o zram.
   Registre log só no diretório privado do operador.
3. `status` relata o estado da unidade, o código de saída e o fim do log. Se
   SSH, Home Assistant ou Node-RED degradarem durante a cópia, pare a unidade;
   ela pode ser retomada depois porque o rsync é incremental.

Esta etapa não muda nada no cartão SD e não exige indisponibilidade.

## Etapa 3: virada (só com a autorização explícita do proprietário)

Peça ao proprietário uma janela de horário e avise que a casa ficará fora do ar
por alguns minutos. Faça a virada só depois que ele confirmar na conversa
atual; registre essa confirmação no recibo do operador. O verbo `upgrade` inicia
uma unidade transitória que, em ordem:

1. para os escritores: `cron`, depois `docker.socket` e `docker` (todos os
   containers param de forma limpa);
2. roda as passadas finais de `rsync` da etapa 2 (delta pequeno);
3. só no SSD, reescreve `PARTUUID=` em `etc/fstab` e `root=PARTUUID=` em
   `cmdline.txt` para os novos ids e verifica os dois lendo-os de volta;
4. define `BOOT_ORDER=0xf14` (USB primeiro, depois SD) com `rpi-eeprom-config
   --apply`;
5. reinicia.

Se qualquer passo antes do reboot falhar, a unidade reinicia `docker` e `cron`,
deixa a EEPROM inalterada e registra a falha: a casa volta ao cartão SD
exatamente como antes.

## Etapa 4: verificar depois do reboot

- `findmnt /` e `findmnt /boot/firmware` mostram os PARTUUIDs do SSD; o cartão
  SD não está montado.
- Todos os containers estão rodando; Home Assistant, Node-RED, MQTT e a ponte
  Zigbee estão saudáveis; o guardião de memória devolve resultados recentes;
  nenhum aviso de erro novo.
- O `dmesg` não tem resets USB nem erros de I/O do SSD.
- Então diga ao proprietário para remover o cartão SD (ele está desmontado, não
  é preciso desligar) e guardá-lo etiquetado como cópia de rollback por 2 a 4
  semanas.

## Rollback

- O SSD não dá boot ou a casa não volta em 10 minutos: o proprietário
  desconecta o SSD e religa a energia; o Pi dá boot pelo cartão SD, consistente
  até a virada.
- Deu boot pelo SSD mas é preciso voltar: restaure `BOOT_ORDER` ao valor
  registrado e reinicie com o cartão SD inserido. Tudo o que foi escrito depois
  da virada existe só no SSD; diga isso antes de fazer.

Volta planejada ao cartão SD (ainda não ensaiada; exige uma janela, a
autorização do proprietário e o proprietário junto ao Pi para religar ou
desconectar o SSD se o cartão SD não voltar):

1. Primeiro só leitura: `rpi-eeprom-config` mostra `BOOT_ORDER=0xf14` (USB,
   depois SD). A ordem original, registrada antes da virada, é `0xf461` (SD,
   NVMe, USB). Confira onde está o cartão SD: em 10/12/2026, depois da virada,
   ele ainda estava no slot e desmontado (`lsblk` lista `mmcblk0` e suas duas
   partições sem ponto de montagem). Se ele foi removido desde então, o
   proprietário o insere. Confirme que é a cópia de rollback etiquetada e que
   ainda tem seus próprios PARTUUIDs em `cmdline.txt` e `/etc/fstab`.
2. Preserve o que foi escrito desde a virada. Com o cartão SD no slot enquanto a
   casa roda no SSD, monte a partição raiz dele em leitura e escrita num caminho
   temporário; depois, na janela, pare a stack e copie só as árvores de dados
   que mudaram (`/mnt/data/docker` sem os objetos `.git` que já estão no
   remoto, e o banco do Home Assistant) com `rsync -aHAX --bwlimit`. Nunca
   copie `/etc/fstab`, `cmdline.txt` ou a partição de boot do SSD por cima das do
   cartão SD. `sync`, desmonte e mantenha o SSD intocado como cópia de
   referência. Se o proprietário preferir não copiar, diga quais dias de
   histórico e backups existem só no SSD.
3. Defina `BOOT_ORDER=0xf461` com `rpi-eeprom-config --apply` e um arquivo de
   configuração explícito (a mesma imagem de EEPROM, sem upgrade), desligue,
   desconecte o SSD e ligue.
4. Verifique como na Etapa 4 com os papéis trocados: `/` em `mmcblk0`,
   `sensor.raspberry_pi_system_disk` = `sd_card`, linha do guardião
   `storage_kind=sd_card`, nenhum aviso de erro novo. A tendência de
   armazenamento e os contadores de disco lento recomeçam sozinhos para o
   cartão SD.

## Depois da migração

Desde 10/12/2026 o monitoramento de armazenamento segue sozinho o disco por trás de `/`:
`scripts/host-memory-guardian.mjs` e `scripts/raspberry-mcp/maintenance_evidence.py`
o resolvem a partir de `/proc/self/mountinfo` e `/sys/dev/block`, a linha do guardião
termina com `storage_device=` e `storage_kind=`, e o aviso do Node-RED tem o
título "Disco do sistema do Raspberry Pi lento" (mesmo id de notificação). O Home
Assistant mostra a mídia ativa em `sensor.raspberry_pi_system_disk`. Nenhuma
mudança de código é necessária para a virada ou um rollback. Depois da virada,
confira que todos eles apontam o SSD e registre o novo hardware na memória do
projeto.

## Lições da preparação de 10/12/2026

- Com o driver `uas`, o udev informa `ID_BUS=ata`, não `usb`. Fixe o disco por
  número de série, modelo, quantidade de setores, vendor:product USB e um
  caminho sysfs com `/usb`.
- O disco raiz usa `mq-deadline`, que ignora `IOSchedulingClass=idle`. Limite a
  cópia com `rsync --bwlimit` (25 MB/s manteve a casa responsiva) e
  `MemoryHigh=` na unidade.
- `rpi-eeprom-config --apply <file>` sem imagem grava a imagem de EEPROM mais
  nova do diretório de firmware, então a virada também pode atualizar o
  bootloader. Informe ao proprietário a mudança de versão antes da janela.

## Lições do primeiro dia no SSD (10/12/2026)

- Uma unidade de boot ordenada `Before=` um socket não pode manter o
  `After=basic.target` padrão: sockets iniciam antes de `basic.target`, então o
  systemd fecha um ciclo de ordenação e descarta os jobs do socket no boot. A
  unidade de trava da manutenção diária agora usa `DefaultDependencies=no`. Rode
  `systemd-analyze verify graphical.target` para qualquer mudança de unidade que
  mexa na ordenação de sockets.
- O histórico de armazenamento e o alerta de disco lento devem seguir a
  identidade do disco. Uma tendência que misturou amostras do SD e do SSD
  mostrou um falso −52,8 pp; os contadores de disco lento podiam somar uma
  leitura do SD a uma do SSD. Os dois agora recomeçam numa troca de disco e
  mantêm o histórico antigo.
- O snapshot de manutenção mantém o tamanho antigo do sistema de arquivos até a
  próxima execução, então qualquer fração derivada dele deve dividir pelo
  tamanho atual do sistema de arquivos.
- O `ioerr_cnt` SCSI do SSD conta todo comando que o dispositivo rejeitou,
  inclusive consultas não suportadas de ferramentas de diagnóstico. Ele marcou
  5 no primeiro dia sem nenhum erro de I/O, reset ou timeout no log do kernel
  para o disco ou sua porta USB. Trate-o como falha de disco só quando crescer
  junto com erros do kernel (`binary_sensor.raspberry_pi_system_disk_errors`).
- O gabinete (ponte Realtek) repassa o SMART do NVMe: `smartctl -d sntrealtek`
  como root lê saúde, temperatura, desgaste (`percentage_used`), reserva e erros
  de mídia. Sem root, o `smartctl` simples reconhece a rota e é recusado; use a
  leitura root revisada, nunca escrita nem autoteste. Primeira leitura em
  10/12/2026: aprovado, 41 °C, 0 % usado, 100 % de reserva, 0 erros de mídia.
  Desde 12/12/2026 a unidade root `raspberry-ssd-smart` faz a leitura a cada
  5 min para o painel Sistema e a Eva (docs/RASPBERRY_PI_SYSTEM_HEALTH.md,
  "Saúde NVMe do SSD").
- O guardião de memória amarra a linha de base dos contadores ao boot
  (`boot_id`) e à mídia (dispositivo, modelo, tamanho). A linha termina com
  `storage_baseline=` (`continuous`, `first_sample`, `media_changed`,
  `boot_changed`, `gap`, `counter_reset`); sem `continuous` não há latência, e o
  alerta de disco lento nunca conta o silêncio antes de uma troca de disco como
  travamento.
- Gateways root fixam arquivos de trava por `dev` e `ino`, não só pelo caminho.
  A cópia dá a cada trava uma nova identidade, então o gateway do catálogo
  recusou o despacho e a entrega de eventos da Eva parou com
  `client_standing_unconfirmed` (11/12/2026). Depois da virada, compare
  `native.locks` em `/etc/raspberry-maintenance/install-enrollment.json` com o
  `stat` de cada trava (nunca sonde uma trava com `flock`). Refixe só `dev` e
  `ino` quando uid, gid e modo ainda coincidirem, com escrita compare-and-swap e
  uma cópia guardada para rollback.
- A telemetria do PMIC (`vcgencmd pmic_read_adc`) precisa de `/dev/vcio`; o
  coletor root `raspberry-throttling-collect` a lê junto com o log do kernel, e o
  Home Assistant lê seu arquivo de status. Não há corrente de entrada, então não
  há potência de entrada.
