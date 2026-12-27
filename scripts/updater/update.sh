#!/usr/bin/env bash
# Puts the version of Yana in /release in place of the installed one, or the installed one back when the new one does
# not start. Runs in a container of its own, with Docker's socket and the install folder ($DIR) at the same path as on
# the machine. Each step is written down in $DIR/.update before it starts: after a power cut Docker starts this
# container again, and it goes on. The last line it prints is "RESULT <code>":
#   updated     the new version runs
#   back        the earlier version runs again, with its data
#   failed      going back did not work: .update stays, and starting this container again goes on with it
#   source, version, busy, restore, space, database, download, unfinished    nothing was changed
set -uo pipefail

cd "$DIR" || exit 1
STATE="$DIR/.update"
# How long the new version may take to answer. Its first start may change a large database.
WAIT="${UPDATE_WAIT_SECONDS:-600}"
FILES="compose.yaml install.sh install.md .env.example scripts/restore.sh scripts/restrict-computers.sh scripts/update.sh scripts/install-docker.sh"

say() { printf '%s\n' "$*"; }
# Writes one word of the state, whole and on the disk.
keep() {
  printf '%s\n' "$2" >"$STATE/$1.new" && sync "$STATE/$1.new" && mv "$STATE/$1.new" "$STATE/$1" && sync "$STATE"
}
kept() { cat "$STATE/$1" 2>/dev/null; }
# Without this, Docker starts the container again when it ends.
rest() { docker update --restart=no "$HOSTNAME" >/dev/null; }
finish() {
  # First, so that a start after a power cut only says it again.
  if [ "$1" != unfinished ]; then keep result "$1"; fi
  say "RESULT $1"
  if rest && [ "$1" != unfinished ]; then rm -rf "$STATE"; fi
  case "$1" in updated) exit 0 ;; *) exit 1 ;; esac
}
# Going back did not work now. The state stays, above all the copy of the database.
stuck() {
  say "Going back did not work: $1."
  say "RESULT failed"
  rest
  exit 1
}

version_of() { sed -n 's/^x-yana-version: *//p' "$1" | tr -d '"'; }
sql() { docker compose exec -T postgres psql -qtA -v ON_ERROR_STOP=1 -U yana -d postgres -c "$1"; }
# yes or no; fails when the database does not answer, which must never be taken for a no.
is_there() {
  local found
  found="$(sql "select count(*) from pg_database where datname = '$1'")" || return 1
  case "$found" in 1) echo yes ;; 0) echo no ;; *) return 1 ;; esac
}
# Ends what still works in the database: PostgreSQL goes on with a long change after its server was stopped, and one in
# use cannot be renamed. Tried a few times, since that takes a moment.
rename() {
  local try
  for try in 1 2 3 4 5; do
    sql "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$1'" >/dev/null
    sql "alter database $1 rename to $2" && return
    sleep "$try"
  done
  return 1
}
database() { docker compose up -d --wait postgres >/dev/null; }
# Whether Yana answers with the present files. Only the server counts: a service that ends when its work is done would
# make `--wait` fail.
start() {
  docker compose up -d --remove-orphans && docker compose up -d --wait --wait-timeout "$WAIT" server
}
# A file takes its place at once, whole, and belongs to the folder's owner. `install.sh` may be running: it keeps the old one.
put() {
  mkdir -p "$(dirname "$2")" && cp "$1" "$2.new" && chown --reference="$DIR" "$2.new" && sync "$2.new" && mv "$2.new" "$2"
}
images() { docker compose -f "$1" --project-directory "$DIR" config --images | sort -u; }
# A backup writes in a folder of this name until it is complete. An old one is what a backup left that broke off.
backup_runs() {
  [ -n "$(docker compose exec -T server find /data/backups -path '*/.partial-*' -mmin -10 2>/dev/null | head -1)" ]
}

check() {
  local installed new
  installed="$(version_of compose.yaml)" new="$(version_of /release/compose.yaml)"
  if [ -z "$installed" ]; then
    say "This Yana is built from its source."
    finish source
  fi
  if [ "$installed" = "$new" ] || [ "$(printf '%s\n%s\n' "$installed" "$new" | sort -V | tail -1)" != "$new" ]; then
    say "Yana $installed is installed, which is not older than $new."
    finish version
  fi
  if [ -f .env.restored ] || [ -n "$(docker ps -q --filter name=^yana-restore-)" ]; then
    say "A restore did not finish."
    finish restore
  fi
  if backup_runs; then finish busy; fi
  if ! database || [ "$(is_there yana)" != yes ]; then finish database; fi
  say "Updating Yana $installed to $new."
}
# After the download, which may take some of the same disk.
room() {
  local size free
  size="$(sql "select pg_database_size('yana') / 1024")" &&
    free="$(docker compose exec -T postgres df -Pk /var/lib/postgresql | awk 'NR == 2 { print $4 }')" &&
    [[ "$size" =~ ^[0-9]+$ && "$free" =~ ^[0-9]+$ ]] || finish database
  if [ "$free" -lt $((size + size / 5 + 512 * 1024)) ]; then
    say "There is not enough free disk space for a copy of the database."
    finish space
  fi
}

if [ "$(kept owner)" = "$HOSTNAME" ] && [ -n "$(kept result)$(kept step)" ]; then
  # Docker started this container again.
  result="$(kept result)"
  if [ -n "$result" ]; then finish "$result"; fi
else
  # Another container's update that was cut off after it copied the database. That copy may be old by now.
  case "$(kept result):$(kept step)" in
  :start | :back | :done)
    say "An earlier update was cut off, and its container is gone. If Yana works as it is now, delete the folder"
    say "$STATE and try again."
    finish unfinished
    ;;
  esac
  rm -rf "$STATE"
  mkdir -p "$STATE/old" && keep owner "$HOSTNAME" || {
    say "The Yana folder cannot be written."
    finish space
  }
  check
  keep step download || finish space
fi

while :; do
  case "$(kept step)" in
  download)
    say "Downloading. Yana still works."
    docker compose -f /release/compose.yaml --project-directory "$DIR" pull --quiet || finish download
    room
    if backup_runs; then finish busy; fi
    for file in $FILES; do
      if [ -f "$file" ]; then
        mkdir -p "$STATE/old/$(dirname "$file")" && cp -p "$file" "$STATE/old/$file" && sync "$STATE/old/$file" || finish space
      fi
    done
    keep step copy || finish space
    ;;
  copy)
    say "Stopping Yana and copying its database."
    docker compose stop server
    if database && [ "$(is_there yana)" = yes ] && sql "drop database if exists yana_failed_update" &&
      sql "drop database if exists yana_before_update" &&
      sql "create database yana_before_update template yana strategy file_copy" && keep step start; then
      continue
    fi
    # Not the step `back`: nothing was changed, and a copy that is there now may be an old one.
    say "The database could not be copied. Starting Yana as it was."
    if start; then finish back; else stuck "Yana did not start"; fi
    ;;
  start)
    say "Starting the new version."
    ready=yes
    for file in $FILES; do put "/release/$file" "$file" || ready=no; done
    if [ "$ready" = yes ] && start && keep step done; then continue; fi
    docker compose logs --no-color --tail 30 server
    # Said here: the ./install.sh that follows this log is the earlier version's.
    say "If the direct connections port is in use, wait until rollback finishes, then set a free port"
    say "in .env (for example, YANA_DIRECT_PORT=3444) and update again."
    keep step back || stuck "the Yana folder cannot be written"
    ;;
  back)
    say "The new version did not start. Putting the earlier one back."
    docker compose stop server
    for file in $FILES; do
      if [ -f "$STATE/old/$file" ]; then put "$STATE/old/$file" "$file" || stuck "$file could not be replaced"; fi
    done
    database || stuck "the database did not start"
    # The copy is this update's own. It takes the place of the changed database, which goes last. When this step was cut
    # off after that, there is no copy any more.
    copy="$(is_there yana_before_update)" && live="$(is_there yana)" || stuck "the database did not answer"
    if [ "$copy" = yes ]; then
      if [ "$live" = yes ]; then
        sql "drop database if exists yana_failed_update" && rename yana yana_failed_update ||
          stuck "the database could not be replaced"
      fi
      rename yana_before_update yana || stuck "the database could not be replaced"
    elif [ "$live" = no ]; then
      stuck "there is no database"
    fi
    start || stuck "Yana did not start"
    sql "drop database if exists yana_failed_update"
    finish back
    ;;
  done)
    if database; then sql "drop database if exists yana_before_update"; fi
    # The earlier images, unless a computer still uses one: Docker refuses to remove that.
    if [ -f "$STATE/old/compose.yaml" ]; then
      comm -23 <(images "$STATE/old/compose.yaml") <(images compose.yaml) | xargs -r docker image rm >/dev/null 2>&1
    fi
    finish updated
    ;;
  *) stuck "$STATE is damaged" ;;
  esac
done
