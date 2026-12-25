#!/usr/bin/env bash
# Puts the version of Yana in /release in place of the installed one, or the installed one back when the new one does
# not start. Runs in a container of its own, with Docker's socket and the install folder ($DIR) at the same path as on
# the machine. Each step is written down before it starts: after a power cut Docker starts this container again, and it
# goes on. The last line it prints is "RESULT <code>": updated, back, failed (neither version starts), or why nothing was
# changed: source, version, busy, restore, space, download.
set -uo pipefail

cd "$DIR" || exit 1
STATE="$DIR/.update"
# How long the new version may take to answer. Its first start may change a large database.
WAIT="${UPDATE_WAIT_SECONDS:-600}"
FILES="compose.yaml install.sh .env.example scripts/restore.sh scripts/restrict-computers.sh scripts/update.sh"

say() { printf '%s\n' "$*"; }
finish() {
  rm -rf "$STATE"
  say "RESULT $1"
  # Else Docker starts it again.
  docker update --restart=no "$HOSTNAME" >/dev/null
  case "$1" in updated) exit 0 ;; *) exit 1 ;; esac
}
step() {
  printf '%s\n' "$1" >"$STATE/step.new"
  sync "$STATE/step.new"
  mv "$STATE/step.new" "$STATE/step"
}
version_of() { sed -n 's/^x-yana-version: *//p' "$1" | tr -d '"'; }
sql() { docker compose exec -T postgres psql -qtA -v ON_ERROR_STOP=1 -U yana -d postgres -c "$1"; }
has_copy() { [ "$(sql "select 1 from pg_database where datname = 'yana_before_update'")" = 1 ]; }
database() { docker compose up -d --wait postgres >/dev/null; }
# A file takes its place at once, whole, and belongs to the folder's owner. `install.sh` may be running: it keeps the old one.
put() {
  mkdir -p "$(dirname "$2")"
  cp "$1" "$2.new" && chown --reference="$DIR" "$2.new" && mv "$2.new" "$2"
}
images() { docker compose -f "$1" --project-directory "$DIR" config --images | sort -u; }

check() {
  local installed new size free
  installed="$(version_of compose.yaml)" new="$(version_of /release/compose.yaml)"
  [ -n "$installed" ] || { say "This Yana is built from its source."; finish source; }
  if [ "$installed" = "$new" ] || [ "$(printf '%s\n%s\n' "$installed" "$new" | sort -V | tail -1)" != "$new" ]; then
    say "Yana $installed is installed, which is not older than $new."
    finish version
  fi
  if [ -f .env.restored ] || [ -n "$(docker ps -q --filter name=^yana-restore-)" ]; then
    say "A restore did not finish."
    finish restore
  fi
  if docker compose exec -T server sh -c 'ls -d /data/backups/.partial-*' >/dev/null 2>&1; then
    say "A backup runs now."
    finish busy
  fi
  database || finish failed
  size="$(sql "select pg_database_size('yana') / 1024")"
  free="$(docker compose exec -T postgres df -Pk /var/lib/postgresql | awk 'NR == 2 { print $4 }')"
  if [ "$free" -lt $((size + size / 5 + 512 * 1024)) ]; then
    say "There is not enough free disk space for a copy of the database."
    finish space
  fi
  say "Updating Yana $installed to $new."
}

if [ ! -f "$STATE/step" ]; then
  rm -rf "$STATE"
  mkdir -p "$STATE/old"
  check
  step download
fi

while :; do
  case "$(cat "$STATE/step")" in
  download)
    say "Downloading. Yana still works."
    docker compose -f /release/compose.yaml --project-directory "$DIR" pull --quiet || finish download
    for file in $FILES; do
      if [ -f "$file" ]; then mkdir -p "$STATE/old/$(dirname "$file")" && cp -p "$file" "$STATE/old/$file"; fi
    done
    step copy
    ;;
  copy)
    say "Stopping Yana and copying its database."
    docker compose stop server
    if database && sql "drop database if exists yana_before_update" &&
      sql "create database yana_before_update template yana"; then
      step start
    else
      # Not `back`: a copy that is there now may be an old one, which must never take the place of the database.
      say "The database could not be copied. Starting Yana as it was."
      if docker compose up -d --wait --wait-timeout "$WAIT"; then finish back; else finish failed; fi
    fi
    ;;
  start)
    say "Starting the new version."
    for file in $FILES; do put "/release/$file" "$file"; done
    if docker compose up -d --remove-orphans --wait --wait-timeout "$WAIT"; then
      step done
    else
      docker compose logs --no-color --tail 30 server
      step back
    fi
    ;;
  back)
    say "The new version did not start. Putting the earlier one back."
    docker compose stop server
    for file in $FILES; do if [ -f "$STATE/old/$file" ]; then put "$STATE/old/$file" "$file"; fi; done
    # The copy was made just before. Without it, this step ran before and the database is back already.
    if ! database; then finish failed; fi
    if has_copy; then
      sql "drop database if exists yana with (force)" &&
        sql "alter database yana_before_update rename to yana" || finish failed
    fi
    if docker compose up -d --remove-orphans --wait --wait-timeout "$WAIT"; then finish back; else finish failed; fi
    ;;
  done)
    if database; then sql "drop database if exists yana_before_update"; fi
    # The earlier images, unless a computer still uses one: Docker refuses to remove that.
    if [ -f "$STATE/old/compose.yaml" ]; then
      comm -23 <(images "$STATE/old/compose.yaml") <(images compose.yaml) | xargs -r docker image rm >/dev/null 2>&1
    fi
    finish updated
    ;;
  *) finish failed ;;
  esac
done
