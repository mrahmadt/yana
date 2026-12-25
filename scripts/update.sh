#!/usr/bin/env bash
# Installs a newer version of Yana. Run it as:  ./install.sh update
# The work is done by the updater of that version (scripts/updater/update.sh), in a container that goes on when this
# terminal closes. When the new version does not start, the present one comes back with its data.
set -euo pipefail

say() { printf '%s\n' "$*"; }
fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

cd "$(dirname "$0")/.."
[ -f .env ] || fail "Yana is not installed here yet. Run ./install.sh first."
grep -q '^x-yana-version:' compose.yaml || fail "This Yana is built from its source. To update it:  git pull && ./install.sh"
[ -n "${SOCKET:-}" ] || fail "Docker's socket was not found on this machine."
setting() { sed -n "s/^$1=//p" .env | tail -1 | sed 's/^"\(.*\)"$/\1/'; }

project="$(setting COMPOSE_PROJECT_NAME)"
updater="${project:-yana}-updater"
# First, since an update that is under way has replaced compose.yaml already.
state="$(docker inspect -f '{{.State.Status}}' "$updater" 2>/dev/null || true)"
if [ -n "$state" ] && { [ "$state" = running ] || [ "$state" = restarting ] || [ -f .update/step ]; }; then
  image="$(docker inspect -f '{{.Config.Image}}' "$updater")"
  version="${image##*:}"
  say "The update to $version is not finished. Going on with it…"
  if [ "$state" = exited ] && [ -n "$(find .update/step -mmin +60 2>/dev/null)" ]; then
    say "It was stopped more than an hour ago. When the new version does not start now, Yana goes back to its data from"
    say "before that update. What was written since is lost."
    read -r -p "Type continue to go on: " answer || true
    [ "${answer:-}" = continue ] || { say "Nothing was changed."; exit 1; }
  fi
  # The same container, which knows its own copy of the database.
  docker update --restart unless-stopped "$updater" >/dev/null
  docker start "$updater" >/dev/null
else
  installed="$(sed -n 's/^x-yana-version: *"\(.*\)"$/\1/p' compose.yaml)"
  version="${1:-}"
  if [ -z "$version" ]; then
    version="$(docker compose exec -T server yana latest-version)" ||
      fail "The newest version could not be found (see above). To install one by its number:  ./install.sh update 1.2.0"
  fi
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "A version looks like 1.2.0."
  if [ "$version" = "$installed" ]; then
    say "Yana $installed is installed already."
    exit 0
  fi
  # From where the installed images came.
  image="$(sed -n 's/^ *image: *\(.*\)\/yana-server@.*$/\1/p' compose.yaml)/yana-updater:$version"
  docker pull --quiet "$image" >/dev/null || fail "Version $version could not be downloaded."
  # The one of the update before, and its image.
  old="$(docker inspect -f '{{.Config.Image}}' "$updater" 2>/dev/null || true)"
  docker rm "$updater" >/dev/null 2>&1 || true
  if [ -n "$old" ] && [ "$old" != "$image" ]; then docker image rm "$old" >/dev/null 2>&1 || true; fi
  folder="$(pwd -P)"
  docker run -d --name "$updater" --restart unless-stopped -e DIR="$folder" -v "$folder:$folder" \
    -v "$SOCKET:/var/run/docker.sock" "$image" >/dev/null
fi

# Docker starts the updater again when it was cut off.
while :; do
  docker logs --follow --since 1s "$updater" 2>&1 | grep -v '^RESULT ' || true
  state="$(docker inspect -f '{{.State.Status}}' "$updater" 2>/dev/null)" ||
    fail "The updater was removed before it finished. Run ./install.sh update again to see what to do."
  # After following it: the line of an earlier run is still in the log.
  if [ "$state" = exited ] || docker logs --tail 1 "$updater" 2>&1 | grep -q '^RESULT '; then break; fi
  sleep 1
done
docker update --restart no "$updater" >/dev/null
result="$(docker logs "$updater" 2>&1 | sed -n 's/^RESULT //p' | tail -1)"
say ""
case "$result" in
updated) say "Yana is updated to $version." ;;
back) fail "The update did not work. The earlier version runs again, with its data. See why:  docker logs $updater" ;;
failed)
  fail "The update did not work, and the earlier version is not back yet. See why:  docker logs $updater
Then run ./install.sh update to go on with it. Do not remove that container or the folder .update: with them Yana gets its data back."
  ;;
unfinished) fail "Nothing was changed. An earlier update was cut off. See what to do:  docker logs $updater" ;;
database) fail "Nothing was changed: the database did not answer. See:  docker compose logs postgres" ;;
space) fail "Nothing was changed: there is not enough free disk space, or the Yana folder cannot be written." ;;
busy) fail "Nothing was changed. Wait until the backup has finished, then try again." ;;
restore) fail "Nothing was changed. A restore did not finish. Run it again:  ./install.sh restore <backup folder>" ;;
download) fail "Nothing was changed: the download failed. Try again later." ;;
source | version) fail "Nothing was changed." ;;
*) fail "The updater was stopped before it finished. To go on with the update, run ./install.sh update again." ;;
esac

restrict=./scripts/restrict-computers.sh
if [ "$(setting COMPUTERS_NETWORK)" = restricted ] && ! cmp -s "$restrict" /usr/local/sbin/yana-restrict-computers; then
  say "Updating the rules that keep computers off your private network. This needs sudo."
  sudo "$restrict" on quiet || say "The rules could not be updated. Try again later:  sudo $restrict on"
fi
