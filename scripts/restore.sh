#!/usr/bin/env bash
# Puts the whole server back from a backup. Run it as:  ./install.sh restore backups/<date>
# The backup is loaded beside what is there, and only then takes its place. Works with the bash 3.2 of macOS.
set -euo pipefail

say() { printf '%s\n' "$*"; }
fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

[ -n "${1:-}" ] || fail "Say which backup:  ./install.sh restore backups/<date>"
folder="$(cd "$1" 2>/dev/null && pwd)" || fail "The folder $1 was not found."
cd "$(dirname "$0")/.."
docker compose version >/dev/null 2>&1 || fail "Docker Compose is missing."
docker info >/dev/null 2>&1 || fail "Docker is not running, or this user cannot use it. Start Docker and try again."
[ -f .env ] || fail "Yana is not installed here yet. Run ./install.sh first, then restore."
[ ! -f .update/step ] || fail "An update did not finish. Go on with it first:  ./install.sh update"

# A value of .env; empty when it is not there.
setting() { sed -n "s/^$1=//p" .env | tail -1 | sed 's/^"\(.*\)"$/\1/'; }

# One step, in a container of its own that sees the backup. As root, to read files that were copied here by hand.
container="yana-restore-$$"
step() {
  COMPOSE_PROGRESS=quiet docker compose run --rm --no-deps -T --name "$container" --user 0 -v "$folder:/restore:ro" -e RECOVERY_KEY \
    server yana restore "$1" </dev/null
}

# stage: what an end in the middle has to put right.
stage=nothing
saved=""
finish() {
  local code=$?
  # The terminal may be gone: Yana must start all the same.
  set +e
  trap '' INT TERM HUP PIPE
  if [ "$stage" != nothing ]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
  case "$stage" in
  stopped)
    say ""
    say "The restore did not finish. Nothing was replaced; starting Yana as it was…"
    step discard >/dev/null 2>&1
    docker compose up -d server >/dev/null 2>&1 || say "Yana did not start. Start it with:  ./install.sh"
    ;;
  swapping)
    say ""
    say "The restore did not finish, and Yana stays off. Run the same command again to finish it."
    ;;
  esac
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP

docker compose up -d --wait postgres >/dev/null 2>&1 || fail "The database did not start. See:  docker compose logs postgres"
# Also needed to stop current managed plugins, even when the backup has no computer files.
if grep -qE '^COMPOSE_PROFILES=.*computers' .env; then docker compose up -d computers >/dev/null 2>&1 || true; fi
say "Yana restore"
say ""
step describe
say ""

while :; do
  read -r -s -p "Recovery key (it stays hidden while you type): " RECOVERY_KEY || { say ""; exit 1; }
  say ""
  export RECOVERY_KEY
  code=0
  secrets="$(step check)" || code=$?
  [ "$code" = 0 ] && break
  [ "$code" = 3 ] || exit 1
done

# The new .env: only the two secrets come from the backup. This machine keeps its address, port and database password.
new_env() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in SECRETS_KEY=* | AUTH_SECRET=*) ;; *) printf '%s\n' "$line" ;; esac
  done <.env
  printf '%s\n' "$secrets" | grep -E '^(SECRETS_KEY|AUTH_SECRET)='
}

# An earlier restore that broke off while it changed places: its saved copy is the good one, so none is made now.
unfinished=no
if [ -f .env.restored ] && [[ "$secrets" == *"SWAP_BEGAN=true"* ]]; then unfinished=yes; fi

say ""
say "This replaces everything on this Yana server with the backup:"
say "- Chats, files, people, passwords and settings go back to that time. Newer ones are lost."
say "- So do the files on assistants' computers, when the backup holds them. The computers are stopped"
say "  for that."
say "- Managed plugins are paused. Their local data stays on this machine and is not restored from the backup."
say "- All routines are paused, because some may already have done their work. Each person turns them on again in"
say "  Routines."
say "- Yana is off until it is done: minutes, or hours when there are many files on computers. It needs free space for"
say "  a copy of everything that is here now, and for what the backup holds."
say "- If this backup is from another machine, turn that Yana off. Otherwise both answer."
say ""
read -r -p "Type restore to go on: " answer || true
[ "${answer:-}" = restore ] || { say "Nothing was changed."; exit 0; }
say ""

if [ "$unfinished" = yes ]; then stage=swapping; else stage=stopped; fi
docker compose stop server >/dev/null 2>&1
step stop-computers

if [ "$unfinished" = no ]; then
  printf 'Saving how Yana is now… '
  step clean
  saved="$(step save)"
  say "done"
  backups="$(setting BACKUP_DIR)"
  saved="${backups:-./backups}/$saved"
  say "  (in $saved)"
fi

printf 'Loading the backup… '
paused="$(step load)"
say "done"

printf 'Putting it in place… '
(umask 077 && new_env >.env.restored)
stage=swapping
step swap
mv .env.restored .env
say "done"

# The backup is in place: from here a problem no longer keeps Yana off.
stage=nothing
step clean || say "The old database could not be removed. It only takes space, and the next restore removes it."

printf 'Starting Yana… '
docker compose up -d server >/dev/null 2>&1 || fail "Yana did not start. See:  docker compose logs server"
port="$(setting YANA_PORT)"
for _ in $(seq 1 120); do
  if curl -fsS "http://localhost:${port:-3000}/api/setup/status" >/dev/null 2>&1; then
    say "done"
    say ""
    say "Yana is restored. Open $(setting PUBLIC_URL) and sign in with the password you had at that time."
    if [ "$paused" != 0 ]; then say "Routines are paused. Turn them on again in Routines."; fi
    if [ -n "$saved" ]; then
      say ""
      say "How Yana was before is saved with the same recovery key. To go back to it:"
      say "  ./install.sh restore \"$saved\""
      say "Delete that folder when you no longer need it. Yana does not delete it."
    fi
    exit 0
  fi
  sleep 2
done
fail "Yana did not start. See what happened with:  docker compose logs server"
