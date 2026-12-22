#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
REMOTE="${GIT_BACKUP_REMOTE:-origin}"
BRANCH="${GIT_BACKUP_BRANCH:-$(git -C "$REPO_DIR" branch --show-current)}"
BRANCH="${BRANCH:-main}"
SSH_KEY="${GIT_BACKUP_SSH_KEY:-}"
LOG_FILE="$REPO_DIR/.git-backup.log"
LOCK_FILE="$REPO_DIR/.git-backup.lock"
SCOPE_FILE="${GIT_BACKUP_SCOPE_FILE:-$SCRIPT_DIR/git-backup-scope.conf}"

log() {
  printf '[%s] %s\n' "$(date -Is)" "$*" >> "$LOG_FILE"
}

# Toda saída por erro de comando precisa deixar rastro no log privado: com
# set -e, uma falha do git (por exemplo, código 128 ao ler um arquivo) encerrava
# o backup sem nenhuma linha depois de "backup started", e o recibo só dizia
# unknown_failure.
trap 'rc=$?; log "backup failed: command exited with status $rc at line $LINENO reason=unknown_failure"' ERR

emit_reason() {
  printf 'git-backup-reason=%s\n' "$1"
}

record_publication_evidence() {
  # Observation failure never repeats or changes the result of a completed push.
  if [[ "$REMOTE" == origin && "$BRANCH" == main ]]; then
    python3 "$SCRIPT_DIR/git-publication-evidence.py" worker >> "$LOG_FILE" 2>&1 || :
  fi
}

classify_remote_error() {
  local output="$1"
  case "$output" in
    *"Connection timed out"*|*"Could not resolve hostname"*|*"Could not resolve host"*|*"Network is unreachable"*|*"Connection refused"*)
      printf '%s\n' "network_unavailable"
      ;;
    *"Permission denied"*|*"Could not read from remote repository"*|*"Authentication failed"*)
      printf '%s\n' "authentication_or_access"
      ;;
    *"non-fast-forward"*|*"fetch first"*|*"behind or diverged"*)
      printf '%s\n' "remote_diverged"
      ;;
    *"Node-RED canvas validation failed:"*|*"Visual quality violation detected"*)
      printf '%s\n' "validation_node_red_layout"
      ;;
    *"pre-push:"*|*"validate-public"*|*"make: ***"*|*"hook declined"*)
      printf '%s\n' "validation_failed"
      ;;
    *)
      printf '%s\n' "remote_operation_failed"
      ;;
  esac
}

retain_push_diagnostics() {
  # Long TAP suites can finish hundreds of lines after the failed test. Keep
  # bounded failure context as well as the tail; this is a private log, not a
  # public diagnostic or evidence that the failing check has recovered.
  printf '%s\n' "$1" | awk '
    /^[[:space:]]*not ok [0-9]+([[:space:]]|$)/ {
      if (remaining == 0 && blocks < 4) {
        print "git-backup: retained TAP failure context"
        remaining = 48
        blocks++
      }
    }
    remaining > 0 { print substr($0, 1, 2000); remaining-- }
  '
  printf '%s\n' "$1" | tail -n 160
}

cd "$REPO_DIR"
RELEASE_HOLD_FILE=$(git rev-parse --path-format=absolute --git-path backup-release-hold)

# A operadora residencial bloqueia a porta SSH 22, mas permite o endpoint
# oficial do GitHub na 443. HostKeyAlias mantém a validação presa à chave já
# aprovada para github.com; nunca aceite uma chave nova durante um backup.
remote_url="$(git remote get-url "$REMOTE" 2>/dev/null || true)"
if [[ "$remote_url" == *github.com* && "$remote_url" != http://* && "$remote_url" != https://* ]]; then
  ssh_identity=""
  if [[ -n "$SSH_KEY" ]]; then
    ssh_identity="-i \"$SSH_KEY\" -o IdentitiesOnly=yes"
  fi
  # Without an explicit key the GitHub key comes from the Raspberry vault (docs/raspberry-mcp/vault.md).
  ssh_program=ssh
  if [[ -z "$SSH_KEY" && -x /usr/local/bin/raspberry-vault-ssh ]]; then
    ssh_program=/usr/local/bin/raspberry-vault-ssh
    export GIT_SSH_VARIANT=ssh
  fi
  export GIT_SSH_COMMAND="$ssh_program $ssh_identity -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o BatchMode=yes -o StrictHostKeyChecking=yes -o Hostname=ssh.github.com -o HostKeyAlias=github.com -o Port=443"
elif [[ -n "$SSH_KEY" ]]; then
  export GIT_SSH_COMMAND="ssh -i \"$SSH_KEY\" -o IdentitiesOnly=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=10 -o BatchMode=yes -o StrictHostKeyChecking=yes"
fi

# Trabalho interativo em andamento pode deixar arquivos novos, ainda nao
# rastreados, que o scanner reprova. Eles nunca devem ser publicados, mas
# tambem nao devem impedir o backup do restante. Quando todos os achados sao de
# arquivos recem-adicionados ao indice, retire somente esses arquivos do stage
# (o conteudo em disco fica intacto) e repita o scan. Achado em arquivo ja
# rastreado, em job de recovery ou em formato desconhecido continua abortando.
exclude_flagged_new_files() {
  local scan_output="$1" flagged added file rescan
  [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]] || return 1
  flagged=$(printf '%s\n' "$scan_output" |
    sed -n 's/.*rule=[^ ]* file=\(.*\) line=[0-9][0-9]* category=.*/\1/p' | sort -u)
  [[ -n "$flagged" ]] || return 1
  # Todo achado precisa ter sido interpretado; qualquer outro tipo aborta.
  [[ "$(printf '%s\n' "$scan_output" | grep -c 'category=')" -eq \
     "$(printf '%s\n' "$scan_output" | grep -c 'rule=[^ ]* file=.* line=[0-9][0-9]* category=')" ]] || return 1
  added=$(git diff --cached --name-only --diff-filter=A)
  while IFS= read -r file; do
    printf '%s\n' "$added" | grep -Fxq -- "$file" || return 1
  done <<< "$flagged"
  while IFS= read -r file; do
    git reset --quiet -- "$file"
  done <<< "$flagged"
  if ! rescan="$(bash scripts/security-scan.sh --staged 2>&1)"; then
    security_scan="$rescan"
    return 1
  fi
  log "backup excluded $(printf '%s\n' "$flagged" | wc -l | tr -d ' ') flagged new file(s) from staging reason=security_scan_excluded_new_files"
  printf '%s\n' "$scan_output" | grep 'category=' >> "$LOG_FILE"
  return 0
}

# Arquivo novo que este usuario nao consegue ler (por exemplo, o temporario de
# uma escrita atomica deixado por um processo root) fazia `git add -A` abortar
# com codigo 128 e derrubava o backup inteiro e as atualizacoes que dependem
# dele. Esse arquivo nao pode ser publicado de qualquer forma: fica fora do
# stage, com o caminho no log privado. Arquivo rastreado ilegivel e o job de
# recovery continuam abortando.
unreadable_new_path_excludes() {
  [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]] || return 0
  local path
  local -a unreadable=()
  while IFS= read -r -d '' path; do
    [[ -r "$path" ]] || unreadable+=("$path")
  done < <(git ls-files --others --exclude-standard -z)
  ((${#unreadable[@]})) || return 0
  log "backup left ${#unreadable[@]} unreadable new path(s) out of staging reason=unreadable_new_files"
  printf '  unreadable=%s\n' "${unreadable[@]}" >> "$LOG_FILE"
  printf ':(exclude,literal)%s\0' "${unreadable[@]}"
}

# A published release can precede activation of files read directly by Home
# Assistant. An operator can record the two published revisions and exact
# paths. Leave only the proven prior bytes out of staging while the release
# is pending. Changed bytes, revisions or paths require review before backup.
pending_release_paths() {
  [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]] || return 0
  [[ ! -L "$RELEASE_HOLD_FILE" ]] || return 1
  [[ -e "$RELEASE_HOLD_FILE" ]] || return 0
  [[ -f "$RELEASE_HOLD_FILE" && -r "$RELEASE_HOLD_FILE" ]] || return 1
  local base release extra file before published tracked current resolved mode_changes
  local -A seen=()
  local -a held=()
  {
    read -r base release extra || return 1
    [[ "$base" =~ ^[0-9a-f]{40}$ && "$release" =~ ^[0-9a-f]{40}$ && -z "$extra" ]] || return 1
    [[ "$base" != "$release" ]] || return 1
    git merge-base --is-ancestor "$base" "$release" &&
      git merge-base --is-ancestor "$release" "$REMOTE/$BRANCH" || return 1
    while IFS= read -r file || [[ -n "$file" ]]; do
      [[ "$file" != *..* && "$file" != *//* && ! -L "$file" ]] || return 1
      case "$file" in
        homeassistant/configuration.yaml|homeassistant/www/vehicle-range-card.js) ;;
        nodered/flows.json|nodered/package.json|homeassistant/dashboards/i18n/en.json|homeassistant/dashboards/seguranca.yaml|homeassistant/dashboards/en/seguranca.yaml) ;;
        *) [[ "$file" =~ ^homeassistant/(custom_templates|packages|tools)/[A-Za-z0-9_./-]+$ ]] || return 1 ;;
      esac
      [[ -z "${seen[$file]:-}" ]] || return 1
      seen["$file"]=1
      resolved=$(realpath -m -- "$file") && [[ "$resolved" == "$REPO_DIR/$file" ]] || return 1
      published=$(git ls-tree "$release" -- "$file") || return 1
      tracked=$(git ls-tree HEAD -- "$file") || return 1
      [[ "$tracked" == "$published" ]] || return 1
      if [[ "$published" != "100644 blob "* ]]; then
        [[ "$file" == homeassistant/tools/* && "$published" == "100755 blob "* && -x "$file" ]] || return 1
      fi
      git diff --cached --quiet -- "$file" || return 1
      before=$(git ls-tree "$base" -- "$file") || return 1
      if [[ -z "$before" ]]; then
        case "$file" in
          homeassistant/dashboards/seguranca.yaml|homeassistant/dashboards/en/seguranca.yaml) ;;
          *) return 1 ;;
        esac
        if [[ ! -e "$file" ]]; then
          [[ -d "$(dirname "$file")" && -x "$(dirname "$file")" ]] || return 1
          held+=("$file")
          continue
        fi
        before=absent
      else
        [[ "${before%% *}" == "${published%% *}" ]] || return 1
        before=$(git rev-parse --verify "$base:$file") || return 1
      fi
      published=$(git rev-parse --verify "$release:$file") || return 1
      [[ "$before" != "$published" && -f "$file" ]] || return 1
      current=$(git hash-object --no-filters -- "$file") || return 1
      mode_changes=$(git diff --summary -- "$file") && [[ -z "$mode_changes" ]] || return 1
      case "$current" in
        "$before") held+=("$file") ;;
        "$published") ;;
        *) return 1 ;;
      esac
    done
  } < "$RELEASE_HOLD_FILE"
  ((${#seen[@]} > 0)) || return 1
  if ((${#held[@]})); then printf '%s\n' "${held[@]}"; fi
}

# O backup automatico publica o estado escrito pelos servicos em execucao.
# Caminhos de autoria interativa (scripts, documentacao, memoria) pertencem a
# quem os esta editando: capturar um trabalho pela metade fazia a validacao
# canonica reprovar o commit e bloqueava o backup inteiro e as atualizacoes
# que dependem dele. As mudancas nesses caminhos saem apenas do stage; o
# conteudo em disco fica intacto para o autor publicar. Sem arquivo de escopo
# o comportamento anterior e mantido; o job de recovery usa a arvore aprovada.
defer_development_paths() {
  [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" && -r "$SCOPE_FILE" ]] || return 0
  local -a defer=() keep=() staged=()
  local kind value extra
  while read -r kind value extra || [[ -n "$kind" ]]; do
    case "$kind" in
      ''|'#'*) continue ;;
    esac
    if [[ -n "$extra" || -z "$value" || "$value" == /* || "$value" == *..* || "$value" == *[:\*\?\[]* ]]; then
      log "backup aborted: invalid scope rule reason=backup_scope_invalid"
      return 1
    fi
    case "$kind" in
      defer) defer+=("$value") ;;
      keep) keep+=(":(exclude)$value") ;;
      *) log "backup aborted: invalid scope rule reason=backup_scope_invalid"; return 1 ;;
    esac
  done < "$SCOPE_FILE"
  ((${#defer[@]})) || return 0
  # --no-renames keeps both sides of a rename inside the same decision.
  mapfile -d '' -t staged < <(git diff --cached --name-only --no-renames -z -- "${defer[@]}" "${keep[@]}")
  ((${#staged[@]})) || return 0
  git reset --quiet -- "${staged[@]}"
  log "backup left ${#staged[@]} development path(s) to their author reason=development_paths_deferred"
  printf '  deferred=%s\n' "${staged[@]}" >> "$LOG_FILE"
}

{
  flock -n 9 || {
    log "backup skipped: another git backup is already running"
    if [[ -n "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then emit_reason "maintenance_busy"; exit 75; fi
    exit 0
  }

  log "backup started"

  if ! fetch_output=$(git fetch "$REMOTE" "$BRANCH" --quiet 2>&1); then
    failure_reason=$(classify_remote_error "$fetch_output")
    log "backup failed: could not fetch $REMOTE/$BRANCH reason=$failure_reason"
    emit_reason "$failure_reason"
    exit 1
  fi

  if ! git merge-base --is-ancestor "$REMOTE/$BRANCH" HEAD; then
    log "backup failed: local branch is behind or diverged from $REMOTE/$BRANCH reason=remote_diverged"
    emit_reason "remote_diverged"
    exit 1
  fi

  if [[ -n "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then
    /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp/git_recovery.py --guard stage || { emit_reason "unapproved_tree"; exit 1; }
  fi
  starting_head="$(git rev-parse HEAD)"
  created_commit=0
  if ! pending_paths=$(pending_release_paths); then
    log "backup aborted: published release before images need review reason=backup_release_hold_drift"
    emit_reason "backup_release_hold_drift"
    exit 1
  fi
  mapfile -d '' -t add_excludes < <(unreadable_new_path_excludes)
  if [[ -n "$pending_paths" ]]; then
    while IFS= read -r held; do add_excludes+=(":(exclude,literal)$held"); done <<< "$pending_paths"
    log "backup kept published revision for pending activation reason=backup_release_pending"
    printf '%s\n' "$pending_paths" | sed 's/^/  pending=/' >> "$LOG_FILE"
  fi
  git add -A -- . "${add_excludes[@]}"
  if ! defer_development_paths; then
    git reset --quiet
    emit_reason "backup_scope_invalid"
    exit 1
  fi

  # O scanner canonico valida caminhos proibidos e conteudo sem confundir
  # scripts/testes legitimos que tenham palavras como "credentials" no nome.
  # Sua saida e somente metadado do achado; nenhum valor sensivel vai ao log.
  if ! security_scan="$(bash scripts/security-scan.sh --staged 2>&1)" &&
     ! exclude_flagged_new_files "$security_scan"; then
    log "backup aborted: staged security scan failed"
    printf '%s\n' "$security_scan" >> "$LOG_FILE"
    if [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then git reset --quiet; fi
    emit_reason "security_scan_failed"
    exit 1
  fi

  if [[ -n "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then
    /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp/git_recovery.py --guard index || { emit_reason "unapproved_tree"; exit 1; }
  fi
  if git diff --cached --quiet; then
    :
  else
    commit_message="chore: create automated smart home backup"
    git commit -m "$commit_message" --quiet
    created_commit=1
  fi

  ahead_count=$(git rev-list --count "$REMOTE/$BRANCH..HEAD")
  if [ "$ahead_count" -eq 0 ]; then
    log "backup finished: no changes"
    record_publication_evidence
    exit 0
  fi

  # Keep the local commit. Without full external evidence, defer before
  # contacting the push endpoint, even when Git would skip a missing hook.
  if ! "$SCRIPT_DIR/run-resource-safe.sh" --pre-push "$REPO_DIR"; then
    log "backup deferred: external validation required or guard unavailable reason=validation_busy"
    emit_reason "validation_busy"
    exit 75
  fi
  push_ref="$BRANCH"
  if [[ -n "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then
    approved_head=$(/usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp/git_recovery.py --guard push) || { emit_reason "unapproved_tree"; exit 1; }
    [[ "$approved_head" =~ ^[a-f0-9]{40}$ ]] || exit 1
    push_ref="$approved_head:refs/heads/$BRANCH"
  fi
  if push_output=$(env -u GIT_BACKUP_RECOVERY_JOB GIT_BACKUP_CLEAN_VALIDATION=1 git push "$REMOTE" "$push_ref" --quiet 2>&1); then
    log "backup validation receipt: stage=git_push exit_code=0"
  else
    push_exit=$?
    # Keep the actual failed check in this private operational log; a generic
    # validation_failed code alone cannot diagnose or prevent recurrence.
    retain_push_diagnostics "$push_output" >> "$LOG_FILE"
    log "backup validation receipt: stage=git_push exit_code=$push_exit"
    case "$push_output" in
      *"resource-safe: another broad validation is already running"*|\
      *"resource-safe: refusing validation"*)
        log "backup deferred: canonical validation resources are busy reason=validation_busy"
        emit_reason "validation_busy"
        exit 75
        ;;
      *)
        failure_reason=$(classify_remote_error "$push_output")
        if [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" && "$created_commit" -eq 1 &&
              ("$failure_reason" == "validation_node_red_layout" || "$failure_reason" == "validation_failed") ]]; then
          git reset --mixed --quiet "$starting_head"
          log "backup restored worktree after validation rejected the new commit"
        fi
        log "backup failed: could not push $REMOTE/$BRANCH reason=$failure_reason"
        emit_reason "$failure_reason"
        exit 1
        ;;
    esac
  fi

  log "backup finished: pushed $(git rev-parse --short HEAD)"
  record_publication_evidence
} 9>"$LOCK_FILE"
