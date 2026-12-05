#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(dirname "$script_dir")
trigger_dir="${DAILY_UPDATE_TRIGGER_DIR:-$repo_root/homeassistant/.daily-update-trigger}"
begin="# BEGIN Smart home Node-RED daily update bridge"
end="# END Smart home Node-RED daily update bridge"
maintenance_lock="$repo_root/.daily-maintenance.lock"
offsite_backup_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.offsite-backup-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh offsite-backup >> $repo_root/.offsite-backup-request.cron.log 2>&1"
dietpi_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.dietpi-update-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh dietpi >> $repo_root/.dietpi-update-request.cron.log 2>&1"
core_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.home-assistant-core-update-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh home-assistant-core >> $repo_root/.home-assistant-core-update-request.cron.log 2>&1"
containers_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.container-update-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh containers >> $repo_root/.container-update-request.cron.log 2>&1"
codex_cli_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.codex-cli-update-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh codex-cli >> $repo_root/.codex-cli-update-request.cron.log 2>&1"
eva_exposure_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.eva-exposure-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh eva-exposure >> $repo_root/.eva-exposure-request.cron.log 2>&1"
codex_models_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.codex-models-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh codex-models >> $repo_root/.codex-models-request.cron.log 2>&1"
tailscale_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.tailscale-update-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh tailscale >> $repo_root/.tailscale-update-request.cron.log 2>&1"
vault_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.raspberry-vault-update-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-update-stage-request.sh raspberry-vault >> $repo_root/.raspberry-vault-update-request.cron.log 2>&1"
dependency_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -n $repo_root/.repository-dependency-update-request-worker.lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-repository-dependency-update-request.sh >> $repo_root/.repository-dependency-update-request.cron.log 2>&1"
hacs_integration_lock="$repo_root/.hacs-integration-update-worker.lock"
# Os três consumidores compartilham a ponte privilegiada. Uma espera limitada
# evita que o vencedor do mesmo minuto faça os demais perderem a execução; um
# trabalho longo continua sendo retomado pelo cron seguinte sem acumular filas.
kia_update_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -w 55 $hacs_integration_lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-kia-uvo-update-request.sh >> $repo_root/.kia-uvo-update-check.cron.log 2>&1"
alexa_media_update_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -w 55 $hacs_integration_lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 $repo_root/scripts/process-alexa-media-update-request.sh >> $repo_root/.alexa-media-update.cron.log 2>&1"
kia_promotion_job="* * * * * /usr/bin/flock -w 55 $maintenance_lock /usr/bin/flock -w 55 $hacs_integration_lock /usr/bin/nice -n 15 /usr/bin/ionice -c 3 /usr/bin/node $repo_root/scripts/promote-kia-uvo-candidate.mjs >> $repo_root/.kia-uvo-promotion.cron.log 2>&1"

if [ "${1:-}" = "--dry-run" ]; then
  printf '%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n' "$begin" "$offsite_backup_job" "$dietpi_job" "$core_job" "$containers_job" "$codex_cli_job" "$eva_exposure_job" "$codex_models_job" "$tailscale_job" "$vault_job" "$dependency_job" "$kia_update_job" "$alexa_media_update_job" "$kia_promotion_job" "$end"
  exit 0
fi
[ "$#" -eq 0 ] || { echo "Usage: $0 [--dry-run]" >&2; exit 64; }

mkdir -p "$trigger_dir"
chmod 2770 "$trigger_dir"
current=$(mktemp)
updated=$(mktemp)
cleanup() { rm -f -- "$current" "$updated"; }
trap cleanup EXIT HUP INT TERM
crontab -l > "$current" 2>/dev/null || true
awk -v begin="$begin" -v end="$end" '
  $0 == begin { skipping = 1; next }
  $0 == end { skipping = 0; next }
  skipping { next }
  /Smart home Docker auto update/ { next }
  /docker-auto-update\.mjs[[:space:]]+daily([[:space:]]|$)/ { next }
  /docker-auto-update\.mjs[[:space:]]+ha-updates([[:space:]]|$)/ { next }
  { print }
' "$current" > "$updated"
{
  printf '%s\n' "$begin"
  printf '%s\n' "$offsite_backup_job"
  printf '%s\n' "$dietpi_job"
  printf '%s\n' "$core_job"
  printf '%s\n' "$containers_job"
  printf '%s\n' "$codex_cli_job"
  printf '%s\n' "$eva_exposure_job"
  printf '%s\n' "$codex_models_job"
  printf '%s\n' "$tailscale_job"
  printf '%s\n' "$vault_job"
  printf '%s\n' "$dependency_job"
  printf '%s\n' "$kia_update_job"
  printf '%s\n' "$alexa_media_update_job"
  printf '%s\n' "$kia_promotion_job"
  printf '%s\n' "$end"
} >> "$updated"
crontab "$updated"
echo "Installed staged Node-RED update bridges and removed direct container and Kia UVO schedules"
