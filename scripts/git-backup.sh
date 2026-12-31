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
# Not --git-path: it resolves a symbolic link and would hide it from the checks.
GIT_PRIVATE_DIR=$(git rev-parse --absolute-git-dir)
RELEASE_HOLD_FILE="$GIT_PRIVATE_DIR/backup-release-hold"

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
  if ! rescan="$(staged_scan 2>&1)"; then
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

# A release reaches the remote before its files are activated in the house, and
# activation has its own approval. Requiring an operator to realign the checkout
# after every publication made the next nightly backup fail (remote_diverged)
# and stopped the external copy and the updates that depend on it.
#
# The backup now adopts the published history by itself. It moves only the
# branch reference and the index entries of the release; no file in the house is
# written. Every path the release changed goes to a private ledger with the
# content it had before. Until the live file has been activated it stays out of
# staging, so the backup can neither revert a release nor publish a partial
# activation. Nothing here activates a release.
RELEASE_LEDGER="$GIT_PRIVATE_DIR/backup-release-pending"
RELEASE_REF=refs/backup/release-pending
LIVE_REF=refs/backup/live
commit_message="chore: create automated smart home backup"
declare -A release_prior=() release_state=()

# "<mode> <blob>" as `git add` would record it, "absent", or "other".
live_entry() {
  local file="$1" blob
  if [[ -L "$file" ]]; then
    blob=$(readlink -n -- "$file" | git hash-object --stdin) || return 1
    printf '120000 %s\n' "$blob"
  elif [[ -f "$file" && -r "$file" ]]; then
    blob=$(git hash-object -- "$file") || return 1
    # Git records the owner bit, whoever runs the backup.
    if (( 8#$(stat -c %a -- "$file") & 8#100 )); then printf '100755 %s\n' "$blob"; else printf '100644 %s\n' "$blob"; fi
  elif [[ -e "$file" ]]; then
    printf 'other\n'
  else
    printf 'absent\n'
  fi
}

published_entry() {
  local entry
  entry=$(GIT_LITERAL_PATHSPECS=1 git ls-tree "$1" -- "$2") || return 1
  if [[ -z "$entry" ]]; then printf 'absent\n'; return 0; fi
  entry=${entry%%$'\t'*}
  printf '%s %s\n' "${entry%% *}" "${entry##* }"
}

valid_release_record() {
  [[ "$1" == absent || "$1" =~ ^(100644|100755|120000)\ [0-9a-f]{40}$ ]] &&
    [[ -n "$2" && "$2" != /* && "/$2/" != */../* && "$2" != *[[:cntrl:]]* ]]
}

load_release_ledger() {
  local line state prior file base release extra
  release_prior=(); release_state=()
  if [[ -L "$RELEASE_LEDGER" || -L "$RELEASE_HOLD_FILE" ]]; then return 1; fi
  if [[ -e "$RELEASE_LEDGER" ]]; then
    [[ -f "$RELEASE_LEDGER" && -r "$RELEASE_LEDGER" ]] || return 1
    {
      IFS= read -r line && [[ "$line" == "release-pending v1" ]] || return 1
      while IFS= read -r line || [[ -n "$line" ]]; do
        state=${line%%$'\t'*}; line=${line#*$'\t'}
        prior=${line%%$'\t'*}; file=${line#*$'\t'}
        [[ "$state" =~ ^(pending|active|differs@[0-9]{1,12})$ ]] || return 1
        valid_release_record "$prior" "$file" && [[ -z "${release_prior[$file]:-}" ]] || return 1
        release_prior["$file"]=$prior; release_state["$file"]=$state
      done
    } < "$RELEASE_LEDGER"
  elif [[ ! -e "$RELEASE_HOLD_FILE" ]] && git show-ref --verify --quiet "$RELEASE_REF"; then
    # Without the ledger, staging would publish the earlier content again.
    return 1
  fi
  # Operator file from the previous format: two published revisions and paths.
  [[ -e "$RELEASE_HOLD_FILE" ]] || return 0
  [[ -f "$RELEASE_HOLD_FILE" && -r "$RELEASE_HOLD_FILE" ]] || return 1
  {
    read -r base release extra || return 1
    [[ "$base" =~ ^[0-9a-f]{40}$ && "$release" =~ ^[0-9a-f]{40}$ && -z "$extra" ]] || return 1
    git merge-base --is-ancestor "$base" "$release" &&
      git merge-base --is-ancestor "$release" "$REMOTE/$BRANCH" || return 1
    while IFS= read -r file || [[ -n "$file" ]]; do
      prior=$(published_entry "$base" "$file") && valid_release_record "$prior" "$file" || return 1
      if [[ -z "${release_prior[$file]:-}" ]]; then release_prior["$file"]=$prior; release_state["$file"]=pending; fi
    done
  } < "$RELEASE_HOLD_FILE"
}

save_release_ledger() {
  local temp file open=0
  for file in "${!release_prior[@]}"; do
    [[ "${release_state[$file]}" == active ]] || open=1
  done
  # An activated path is remembered until the whole release is active, so that
  # undoing its activation is not mistaken for a new change.
  if ((open == 0)); then
    if git show-ref --verify --quiet "$RELEASE_REF"; then git update-ref -d "$RELEASE_REF" || return 1; fi
    rm -f -- "$RELEASE_LEDGER" "$RELEASE_HOLD_FILE"
    return
  fi
  temp=$(mktemp "$RELEASE_LEDGER.XXXXXXXX") || return 1
  {
    printf 'release-pending v1\n'
    for file in "${!release_prior[@]}"; do
      printf '%s\t%s\t%s\n' "${release_state[$file]}" "${release_prior[$file]}" "$file"
    done | LC_ALL=C sort -t $'\t' -k 3
  } > "$temp" && sync -- "$temp" && mv -fT -- "$temp" "$RELEASE_LEDGER" || { rm -f -- "$temp"; return 1; }
  git update-ref "$RELEASE_REF" "refs/remotes/$REMOTE/$BRANCH" || return 1
  # Now fully represented in the ledger. The copy serves a return to the
  # previous script.
  if [[ -e "$RELEASE_HOLD_FILE" ]]; then mv -fT -- "$RELEASE_HOLD_FILE" "$RELEASE_HOLD_FILE.converted"; fi
}

# Reads NUL-separated paths and points only those index entries at a commit. A
# full reset would discard what a person has staged, such as `git rm --cached`
# of a private file.
reset_index_entries() {
  GIT_LITERAL_PATHSPECS=1 git reset --quiet "$1" --pathspec-from-file=- --pathspec-file-nul
}

# Reads NUL-separated paths and prints those ignored by the published rules,
# whatever the file on disk says. A separate empty repository evaluates them, so
# no setting can reach the push or its hook.
ignored_by_release() {
  if [[ ! -d "$release_rules/rules" ]]; then
    git init -q --template= "$release_rules/rules" &&
      { git show HEAD:.gitignore > "$release_rules/rules/.gitignore" 2>/dev/null || :; }
  fi
  sed -z 's|^|./|' | { git -C "$release_rules/rules" check-ignore --no-index --stdin -z || [[ $? -eq 1 ]]; } | sed -z 's|^\./||'
}

git_operation_in_progress() {
  local state
  for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_START rebase-merge rebase-apply sequencer index.lock; do
    [[ ! -e "$GIT_PRIVATE_DIR/$state" ]] || return 0
  done
  return 1
}

adopt_published_release() {
  local old new base commit commits known meta changes file prior
  local -a fields=()
  [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]] || return 1
  [[ "$(git symbolic-ref -q HEAD)" == "refs/heads/$BRANCH" ]] || return 1
  old=$(git rev-parse --verify 'HEAD^{commit}') &&
    new=$(git rev-parse --verify "$REMOTE/$BRANCH^{commit}") &&
    base=$(git merge-base "$old" "$new") || return 1
  # Only this worker's own unpublished snapshots may be replaced. They record
  # files that are still on disk and are captured again below. Any other local
  # commit is somebody's work, and one the remote already had was withdrawn
  # there on purpose. Both still need a person.
  commits=$(git rev-list "$new..$old") && [[ -z "$(git rev-list --min-parents=2 "$new..$old")" ]] || return 1
  if [[ -n "$commits" ]]; then
    while IFS= read -r commit; do
      [[ "$(git log -1 --format=%B "$commit")" == "$commit_message" ]] || return 1
    done <<< "$commits"
    known=$(git log -g --format=%H "refs/remotes/$REMOTE/$BRANCH") || return 1
    [[ -z "$(grep -Fxf <(printf '%s\n' "$commits") <<< "$known")" ]] || return 1
  fi

  load_release_ledger || return 1
  # Through a file, so that a failed listing can never pass as a short one.
  changes=$(mktemp "$RELEASE_LEDGER.changes.XXXXXXXX") || return 1
  if ! git diff-tree -r -z --no-renames --raw --no-abbrev "$base" "$new" > "$changes"; then
    rm -f -- "$changes"
    return 1
  fi
  while IFS= read -r -d '' meta && IFS= read -r -d '' file; do
    read -r -a fields <<< "${meta#:}"
    prior=absent
    [[ "${fields[0]}" == 000000 ]] || prior="${fields[0]} ${fields[2]}"
    valid_release_record "$prior" "$file" || { rm -f -- "$changes"; return 1; }
    # A path still waiting for an earlier release keeps what the house runs.
    if [[ "${release_state[$file]:-active}" == active || "$(live_entry "$file")" == "$prior" ]]; then
      release_prior["$file"]=$prior; release_state["$file"]=pending
    fi
  done < "$changes"
  rm -f -- "$changes"
  # Order matters after an interruption: until the reference moves, the next run
  # repeats all of this. The index comes first, so a commit made by a person in
  # between can never carry a reversal of the release. The replaced snapshots
  # leave the index too: what still belongs there is captured again from disk,
  # now under the published ignore rules.
  save_release_ledger || return 1
  if [[ "$base" != "$old" ]]; then
    git update-ref "refs/backup/superseded/$old" "$old" || return 1
  fi
  # A replaced snapshot's entry that a person changed since then stays as they
  # left it. An empty list must not reach git reset, which would then rebuild
  # the whole index and move the branch.
  changes=$(mktemp "$RELEASE_LEDGER.changes.XXXXXXXX") || return 1
  { git diff-tree -r -z --no-renames --name-only "$base" "$new" &&
      LC_ALL=C comm -z -23 <(git diff-tree -r -z --no-renames --name-only "$base" "$old" | LC_ALL=C sort -z) \
        <(git diff --cached -z --no-renames --name-only "$old" | LC_ALL=C sort -z); } > "$changes" || { rm -f -- "$changes"; return 1; }
  if [[ -s "$changes" ]]; then reset_index_entries "$new" < "$changes" || { rm -f -- "$changes"; return 1; }; fi
  rm -f -- "$changes"
  git update-ref -m "backup: adopt published release" "refs/heads/$BRANCH" "$new" "$old" || return 1
  log "backup adopted published release from=${old:0:12} to=${new:0:12} files_written=0 reason=release_adopted"
}

# Paths whose live content was not activated. Prints them for staging exclusion.
pending_release_paths() {
  [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]] || return 0
  local file head live
  load_release_ledger || return 1
  ((${#release_prior[@]})) || return 0
  # A pending path that somebody staged would revert the release. An activated
  # one is ordinary again and stays as the person left it.
  for file in "${!release_prior[@]}"; do
    [[ "${release_state[$file]}" == active ]] || printf '%s\0' "$file"
  done > "$release_rules/pending"
  if [[ -s "$release_rules/pending" ]]; then reset_index_entries HEAD < "$release_rules/pending" || return 1; fi
  for file in "${!release_prior[@]}"; do
    head=$(published_entry HEAD "$file") && live=$(live_entry "$file") || return 1
    # The release took a private file out of Git; the house keeps its copy.
    if [[ "$head" == absent && "$live" != absent && -n "$(printf '%s\0' "$file" | ignored_by_release | tr -d '\0')" ]]; then
      live=absent
    fi
    if [[ "$live" == "$head" ]]; then
      release_state["$file"]=active
    elif [[ "$live" == "${release_prior[$file]}" ]]; then
      release_state["$file"]=pending
      printf 'awaiting_activation\t%s\n' "$file"
    elif [[ "${release_state[$file]}" != active ]]; then
      # Partial activation or a live edit over a published change.
      [[ "${release_state[$file]}" == differs@* ]] || release_state["$file"]="differs@$(date +%s)"
      printf 'live_differs\t%s\n' "$file"
    fi
  done
  save_release_ledger
}

# Neither the remote nor the external copy has a held file that matches no
# published version. Keep its history in a local reference that is never pushed.
retain_live_versions() {
  local index tree parent commit file count=0 oldest now
  local -a failed=()
  load_release_ledger || return 1
  now=$(date +%s); oldest=$now
  index=$(mktemp "$RELEASE_LEDGER.index.XXXXXXXX") && rm -f -- "$index" || return 1
  GIT_INDEX_FILE=$index git read-tree HEAD || return 1
  for file in "${!release_state[@]}"; do
    [[ "${release_state[$file]}" == differs@* ]] || continue
    GIT_INDEX_FILE=$index GIT_LITERAL_PATHSPECS=1 git add -A -f -- "$file" 2>/dev/null || failed+=("$file")
  done
  # Work in progress in authoring paths belongs to its author, not to the house.
  (export GIT_INDEX_FILE=$index; LOG_FILE=/dev/null; defer_development_paths "$SCOPE_FILE") ||
    { rm -f -- "$index"; return 1; }
  if ((${#failed[@]})); then
    log "backup could not retain ${#failed[@]} live file(s) reason=live_retention_failed"
    printf '  unretained=%s\n' "${failed[@]}" >> "$LOG_FILE"
  fi
  while IFS= read -r -d '' file; do
    # A folder in place of a published file brings names outside the ledger.
    [[ "${release_state[$file]:-}" == differs@* ]] || continue
    count=$((count + 1))
    if ((${release_state[$file]#differs@} < oldest)); then oldest=${release_state[$file]#differs@}; fi
  done < <(GIT_INDEX_FILE=$index git diff --cached --name-only --no-renames -z)
  if ((count)); then
    tree=$(GIT_INDEX_FILE=$index git write-tree) || { rm -f -- "$index"; return 1; }
    parent=$(git rev-parse --verify --quiet "$LIVE_REF^{commit}" || :)
    if [[ -z "$parent" || "$(git rev-parse "$parent^{tree}")" != "$tree" ]]; then
      commit=$(git commit-tree "$tree" ${parent:+-p "$parent"} -m "chore: retain live smart home files") &&
        git update-ref "$LIVE_REF" "$commit" || { rm -f -- "$index"; return 1; }
    fi
    log "backup kept $count live file(s) only on this disk oldest_days=$(((now - oldest) / 86400)) reason=live_differs"
  fi
  rm -f -- "$index"
}

is_pending() {
  printf '%s\n' "$pending_paths" | cut -f 2- | grep -Fx -- "$1" > /dev/null
}

# The release may already have stricter rules than the files on disk. Until they
# are activated, both versions apply to what this backup is about to publish.
staged_scan() {
  local result=0
  bash scripts/security-scan.sh --staged || result=1
  if [[ -e "$release_rules/scan" ]]; then
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.excludesFile GIT_CONFIG_VALUE_0="$release_rules/rules/.gitignore" \
      bash "$release_rules/scan" --staged || result=1
  fi
  return "$result"
}

# After a refusal, leave the index exactly as it was found.
restore_index() {
  cp -- "$release_rules/index" "$GIT_PRIVATE_DIR/index.backup-restore" &&
    mv -fT -- "$GIT_PRIVATE_DIR/index.backup-restore" "$GIT_PRIVATE_DIR/index"
}

# O backup automatico publica o estado escrito pelos servicos em execucao.
# Caminhos de autoria interativa (scripts, documentacao, memoria) pertencem a
# quem os esta editando: capturar um trabalho pela metade fazia a validacao
# canonica reprovar o commit e bloqueava o backup inteiro e as atualizacoes
# que dependem dele. As mudancas nesses caminhos saem apenas do stage; o
# conteudo em disco fica intacto para o autor publicar. Sem arquivo de escopo
# o comportamento anterior e mantido; o job de recovery usa a arvore aprovada.
defer_development_paths() {
  local scope="$1"
  [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" && -r "$scope" ]] || return 0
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
  done < "$scope"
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

  if [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]] && git_operation_in_progress; then
    log "backup stopped: a merge, rebase or another Git operation is open reason=git_operation_in_progress"
    emit_reason "git_operation_in_progress"
    exit 1
  fi

  if ! git merge-base --is-ancestor "$REMOTE/$BRANCH" HEAD && ! adopt_published_release; then
    log "backup failed: local branch is behind or diverged from $REMOTE/$BRANCH reason=remote_diverged"
    emit_reason "remote_diverged"
    exit 1
  fi

  # The approved-tree job stages the whole disk and skips the ledger, so it would
  # publish the previous version of every path still to be activated.
  if [[ -n "${GIT_BACKUP_RECOVERY_JOB:-}" ]] &&
     { [[ -e "$RELEASE_HOLD_FILE" ]] ||
       { [[ -e "$RELEASE_LEDGER" ]] && ! awk -F '\t' 'NR > 1 && $1 != "active" { exit 1 }' "$RELEASE_LEDGER"; }; }; then
    log "backup aborted: recovery would revert a release still to be activated reason=backup_release_hold_drift"
    emit_reason "backup_release_hold_drift"
    exit 1
  fi
  if [[ -n "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then
    /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp/git_recovery.py --guard stage || { emit_reason "unapproved_tree"; exit 1; }
  fi
  starting_head="$(git rev-parse HEAD)"
  created_commit=0
  extra_rules=()
  release_rules=$(mktemp -d)
  trap 'rm -rf -- "$release_rules"' EXIT
  cp -- "$GIT_PRIVATE_DIR/index" "$release_rules/index"
  if ! pending_paths=$(pending_release_paths); then
    log "backup aborted: pending release ledger is invalid reason=backup_release_hold_drift"
    emit_reason "backup_release_hold_drift"
    exit 1
  fi
  if is_pending scripts/security-scan.sh; then git show HEAD:scripts/security-scan.sh > "$release_rules/scan"; fi
  if is_pending scripts/git-backup-scope.conf; then git show HEAD:scripts/git-backup-scope.conf > "$release_rules/scope"; fi
  mapfile -d '' -t add_excludes < <(unreadable_new_path_excludes)
  if [[ -n "$pending_paths" ]]; then
    while IFS= read -r held; do held=${held#*$'\t'}; if git check-ignore -q -- "./$held"; then continue; fi; add_excludes+=(":(exclude,literal)$held"); done <<< "$pending_paths"
    log "backup kept published revision for pending activation reason=backup_release_pending"
    printf '%s\n' "$pending_paths" | LC_ALL=C sort | sed 's/^\([a-z_]*\)\t/  pending=\1 /' >> "$LOG_FILE"
    retain_live_versions || log "backup could not retain live versions reason=live_retention_failed"
  fi
  if is_pending .gitignore; then
    # As a setting instead of one argument per file, which a large folder would
    # overflow. It replaces the user's own ignore file, so that one is included.
    { cat -- "$(git config --path core.excludesFile || printf '%s' "${XDG_CONFIG_HOME:-${HOME:-}/.config}/git/ignore")" 2>/dev/null || :
      printf '\n'; git show HEAD:.gitignore 2>/dev/null || :; } > "$release_rules/excludes"
    extra_rules=(-c core.excludesFile="$release_rules/excludes")
    git "${extra_rules[@]}" ls-files --others --exclude-standard -z | ignored_by_release > "$release_rules/ignored"
    while IFS= read -r -d '' held; do add_excludes+=(":(exclude,literal)$held"); done < "$release_rules/ignored"
  fi
  git ${extra_rules[@]+"${extra_rules[@]}"} add -A -- . "${add_excludes[@]}"
  if ! defer_development_paths "$SCOPE_FILE" || ! defer_development_paths "$release_rules/scope"; then
    restore_index
    emit_reason "backup_scope_invalid"
    exit 1
  fi

  # O scanner canonico valida caminhos proibidos e conteudo sem confundir
  # scripts/testes legitimos que tenham palavras como "credentials" no nome.
  # Sua saida e somente metadado do achado; nenhum valor sensivel vai ao log.
  if ! security_scan="$(staged_scan 2>&1)" &&
     ! exclude_flagged_new_files "$security_scan"; then
    log "backup aborted: staged security scan failed"
    printf '%s\n' "$security_scan" >> "$LOG_FILE"
    if [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then restore_index; fi
    emit_reason "security_scan_failed"
    exit 1
  fi

  if [[ -n "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then
    /usr/bin/python3 -I -S -B /usr/local/lib/raspberry-mcp/git_recovery.py --guard index || { emit_reason "unapproved_tree"; exit 1; }
  fi
  if git diff --cached --quiet; then
    :
  else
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
  if ! guard_output=$("$SCRIPT_DIR/run-resource-safe.sh" --pre-push "$REPO_DIR" 2>&1); then
    if [[ "$guard_output" == 'resource-safe: refusing validation; full validation requires an isolated PC or CI' ]]; then
      log "backup deferred: isolated validation required reason=validation_busy"
      if [[ "${GIT_BACKUP_REQUEST_ID:-}" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9]{1,20}$ ]]; then
        log "backup deferral receipt: cause=external_validation_required request_id=$GIT_BACKUP_REQUEST_ID"
        # This host never publishes. The commit is safe here and the encrypted
        # copy carries it, so the bridge request is complete and the updates do
        # not wait for a PC. Other callers still get 75 and report the deferral.
        if [[ -z "${GIT_BACKUP_RECOVERY_JOB:-}" ]]; then
          log "backup finished: saved locally publication=pending commits=$ahead_count head=$(git rev-parse --short HEAD)"
          printf 'git-backup-publication=pending\n'
          exit 0
        fi
      fi
    else
      log "backup deferred: validation guard unavailable reason=validation_busy"
    fi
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
          git update-ref "refs/heads/$BRANCH" "$starting_head"
          restore_index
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
