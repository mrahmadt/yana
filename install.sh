#!/usr/bin/env bash
# Installs Yana with Docker Compose: asks a few questions, writes .env, starts Yana and prints the setup link.
# Run it from Yana's folder:  ./install.sh
set -euo pipefail

# Puts the whole server back from a backup:  ./install.sh restore backups/<date>
if [ "${1:-}" = restore ]; then exec "$(dirname "$0")/scripts/restore.sh" "${2:-}"; fi

cd "$(dirname "$0")"

log="$PWD/install.log"
# What a person types to run this again from any folder.
again="cd $(printf '%q' "$PWD") && ./install.sh"
bold="" plain=""
if [ -t 1 ]; then bold=$'\033[1m' plain=$'\033[0m'; fi

say() { printf '%s\n' "$*"; }
heading() { printf '\n%s%s%s\n' "$bold" "$*" "$plain"; }
# Ends with what is wrong, then what to do about it, one line for each further argument.
stop() {
  {
    printf '\n%s%s%s\n\nWhat to do next:\n\n' "$bold" "$1" "$plain"
    shift
    printf '  %s\n' "$@"
    printf '\n'
  } >&2
  exit 1
}
ask() {
  local prompt="$1" default="$2" answer
  read -r -p "  $prompt [$default]: " answer || stop "The installer needs your answers." "Run it in a terminal:  $again"
  printf '%s' "${answer:-$default}"
}
# Enter says yes.
yes() {
  local answer
  read -r -p "  $1 [Y/n] " answer || stop "The installer needs your answers." "Run it in a terminal:  $again"
  case "$answer" in [Nn]*) return 1 ;; esac
}
# Runs something long with its output in install.log. A dot every ten seconds shows that it goes on.
dots=""
trap 'if [ -n "$dots" ]; then kill "$dots" 2>/dev/null || true; fi' EXIT
# Docker answers Ctrl-C with an ordinary failure, after which this script would go on.
trap 'exit 130' INT
quiet() {
  local result=0
  printf '  %s…' "$1"
  shift
  while sleep 10 >/dev/null 2>&1; do printf .; done &
  dots=$!
  "$@" >>"$log" 2>&1 </dev/null || result=$?
  kill "$dots" 2>/dev/null || true
  wait "$dots" 2>/dev/null || true
  dots=""
  if [ "$result" = 0 ]; then say " done"; else say " failed"; fi
  return "$result"
}
show_log() {
  printf '\nThe last messages (all of them are in %s):\n\n' "$log" >&2
  # Without the progress of downloads.
  { grep -vE ' (Waiting|Downloading|Extracting|Pulling|Download complete|Pull complete|Verifying)' "$log" || true; } |
    uniq | tail -n 15 | sed 's/^/  | /' >&2
}
random() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand "-$1" "$2"
  elif [ "$1" = hex ]; then
    head -c "$2" /dev/urandom | od -An -tx1 | tr -d ' \n'
  else
    head -c "$2" /dev/urandom | base64 | tr -d '\n'
  fi
}
local_address() {
  local ip=""
  if command -v ipconfig >/dev/null 2>&1; then ip="$(ipconfig getifaddr en0 2>/dev/null || true)"; fi
  if [ -z "$ip" ] && command -v hostname >/dev/null 2>&1; then ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"; fi
  printf '%s' "${ip:-localhost}"
}
# Suggest free host ports on a new installation. Compose checks again when binding them.
available_port() {
  local candidate="$1"
  while grep -qx "$candidate" <<<"$listening" || [[ $candidate == "${2:-}" ]]; do
    ((candidate+=1))
  done
  printf '%s' "$candidate"
}
# The path of Docker's socket on this machine.
docker_socket() {
  local host
  # Docker Desktop shares its socket with containers at the usual path, whatever the context says.
  if [[ "$(docker info --format '{{.OperatingSystem}}' 2>/dev/null || true)" == *"Docker Desktop"* ]]; then
    printf '/var/run/docker.sock'
    return
  fi
  host="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)}"
  case "$host" in
  unix://*) printf '%s' "${host#unix://}" ;;
  "") [ -S /var/run/docker.sock ] && printf '/var/run/docker.sock' ;;
  esac
}

# Installs a newer version, the newest one unless a number is given:  ./install.sh update [1.2.0]
if [ "${1:-}" = update ]; then SOCKET="$(docker_socket || true)" exec ./scripts/update.sh "${2:-}"; fi

[ -f compose.yaml ] || stop "This is not the Yana folder." "Run install.sh from the folder that has compose.yaml."
[ ! -f .update/step ] || stop "An update did not finish." "Go on with it:  $again update"
[ ! -f .env.restored ] || stop "A restore did not finish." "Run it again:  $again restore <backup folder>"

# Set when this script started itself again, below.
docker_access="${YANA_DOCKER_ACCESS:-}"
if [ -z "$docker_access" ]; then
  (umask 077 && : >"$log")
  heading "Step 1 of 3: Docker"
fi
if ! command -v docker >/dev/null 2>&1; then
  reason="$(bash scripts/install-docker.sh check)"
  [ -z "$reason" ] || stop "Yana runs in Docker, which is not on this machine yet. $reason" \
    "1. Install Docker Engine with Docker Compose:  https://docs.docker.com/engine/install/" "2. Run:  $again"
  say "  Yana runs in Docker, which is not on this machine yet."
  say "  Yana can install it from Docker's official packages. You may be asked for your password."
  yes "Install Docker now?" || stop "Yana needs Docker." \
    "1. Install Docker Engine with Docker Compose:  https://docs.docker.com/engine/install/" "2. Run:  $again"
  # Not `sudo -v`: it can want a password where commands need none, as on many cloud servers.
  if [ "$(id -u)" != 0 ]; then sudo true || stop "Docker was not installed: this needs an administrator." "Run it with an account that can use sudo:  $again"; fi
  if ! quiet "Installing Docker, this takes a few minutes" bash scripts/install-docker.sh install; then
    show_log
    stop "Docker could not be installed." "1. Solve the problem above, or install Docker yourself:  https://docs.docker.com/engine/install/" "2. Run:  $again"
  fi
fi
command -v curl >/dev/null 2>&1 || stop "curl is missing on this machine." "1. Install curl." "2. Run:  $again"
if ! docker info >/dev/null 2>&1; then
  me="$(id -un)"
  # Docker lets in the members of the group `docker`.
  if [ -z "$docker_access${DOCKER_HOST:-}" ] && [ -S /var/run/docker.sock ] && [ ! -w /var/run/docker.sock ] &&
    command -v sudo >/dev/null 2>&1 && getent group docker >/dev/null 2>&1; then
    if ! grep -qw docker <<<"$(id -nG "$me")"; then
      say ""
      say "  Your account ($me) needs permission to use Docker."
      say "  This gives it full control of this machine, like an administrator."
      yes "Allow it?" || stop "Yana needs an account that can use Docker." "To allow it after all, run this and answer y:  $again"
      sudo usermod -aG docker "$me" || stop "Your account could not get the permission." \
        "1. Ask an administrator to run:  sudo usermod -aG docker $me" "2. Sign out of this machine and sign in again." "3. Run:  $again"
    fi
    # The permission counts from the next sign-in. sudo reads it now, so the installer goes on by itself.
    sudo -u "$me" true || stop "Your account can use Docker from your next sign-in." "1. Sign out of this machine and sign in again." "2. Run:  $again"
    exec sudo -u "$me" env YANA_DOCKER_ACCESS=new bash ./install.sh
  fi
  stop "Docker does not answer." "1. Start Docker. On Linux:  sudo systemctl start docker    On a Mac: open Docker Desktop." \
    "2. Check that your account can use it:  docker info" "3. Run:  $again"
fi
docker compose version >/dev/null 2>&1 || stop "Docker Compose is missing." "1. Install its plugin:  https://docs.docker.com/compose/install/linux/" "2. Run:  $again"
say "  Docker is ready."

heading "Step 2 of 3: Settings"
write_env=yes
if [ -f .env ]; then
  say "  Yana is already set up here."
  if yes "Keep the current settings?"; then write_env=no; fi
else
  volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-yana}")
  [ -z "$volumes" ] || stop "Docker still has the data of an earlier Yana, but this folder has no settings for it." \
    "Run install.sh in the folder of that Yana, which has the file .env." \
    "If that folder is lost, put Yana back from a backup on another machine." \
    "Do not remove Docker's volumes: that deletes the data for good."
fi

if [ "$write_env" = yes ]; then
  invalid() { stop "$1" "Run:  $again"; }
  # The present answers are offered again.
  kept() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | sed 's/^"\(.*\)"$/\1/' || true; }
  name="$(kept SERVER_NAME)" port="$(kept YANA_PORT)" address="$(kept PUBLIC_URL)" backups="$(kept BACKUP_DIR)"
  direct="$(kept YANA_DIRECT_PORT)"
  edit=yes
  if [ ! -f .env ]; then
    listening=""
    if command -v ss >/dev/null; then
      listening=$(ss -H -ltn | awk '{sub(/^.*:/, "", $4); print $4}')
    elif command -v lsof >/dev/null; then
      listening=$(lsof -nP -iTCP -sTCP:LISTEN -Fn | sed -n 's/^n.*://p' || true)
    fi
    port=$(available_port 3000)
    direct=$(available_port 3443 "$port")
    address="http://$(local_address):$port"
    backups=./backups
    say "  Address  $address"
    say "  Backups  $PWD/backups"
    say ""
    say "  This address is not encrypted. Keep ports $port and $direct closed to the internet."
    if yes "Use these settings?"; then edit=no; fi
  fi
  if [ "$edit" = yes ]; then
    old_port="$port"
    port="$(ask "Web port" "${port:-3000}")"
    direct="$(ask "Direct connections port" "${direct:-3443}")"
    for p in "$port" "$direct"; do
      [[ "$p" =~ ^[1-9][0-9]{0,4}$ && $p -le 65535 ]] || invalid "Use a port from 1 to 65535."
    done
    [ "$port" != "$direct" ] || invalid "Choose different ports for web and direct connections."
    if [ -n "$old_port" ]; then address="${address/%:$old_port/:$port}"; fi
    address="$(ask "Address people open in a browser" "${address:-http://$(local_address):$port}")"
    backups="$(ask "Dedicated folder for backups on this machine" "${backups:-./backups}")"
  fi
  [[ "$address" =~ ^https?://[a-zA-Z0-9._-]+(:[0-9]+)?/?$ || "$address" =~ ^https?://\[[0-9a-fA-F:]+\](:[0-9]+)?/?$ ]] || invalid "Enter a browser address such as https://yana.example.org without a path."
  [[ "$backups" != *['"$\:']* && "$backups" != / ]] || invalid "Use a dedicated backup folder without quotes, colons, backslashes or dollar signs."
  case "$backups" in
  /* | ./backups) ;;
  *) invalid "The backup folder must be a full path that starts with /, or ./backups." ;;
  esac

  # Every other setting stays, above all the secrets: with new ones Yana could not open its database.
  if [ -f .env ]; then
    rest="$(grep -vE '^(SERVER_NAME|PUBLIC_URL|YANA_PORT|YANA_DIRECT_PORT|BACKUP_DIR)=' .env)"
  else
    rest="# Written by ./install.sh. Keep this file private: it holds the secrets of this server.
EXTRA_ORIGINS=
POSTGRES_PASSWORD=$(random hex 24)
AUTH_SECRET=$(random base64 48)
SECRETS_KEY=$(random base64 32)"
  fi
  umask 077
  cat >.env.new <<EOF
$rest
SERVER_NAME="${name:-Yana}"
PUBLIC_URL=$address
YANA_PORT=$port
YANA_DIRECT_PORT=$direct
BACKUP_DIR="$backups"
EOF
  mv .env.new .env
fi

# Assistants' computers: the computer service needs the path of Docker's socket on this machine and a secret of its
# own. Added to an existing .env too; settings already there are kept.
if ! grep -qE '^COMPUTERS_SECRET=.+' .env; then
  socket="$(docker_socket || true)"
  if [ -n "$socket" ]; then
    {
      printf '\n# Assistants computers (added by ./install.sh).\n'
      printf 'COMPOSE_PROFILES=computers\n'
      printf 'DOCKER_SOCKET=%s\n' "$socket"
      printf 'COMPUTERS_SECRET=%s\n' "$(random hex 32)"
    } >>.env
  else
    say "  Assistants' computers stay off: Docker's socket was not found on this machine."
  fi
fi

# What assistants' computers reach. Asked once; later: sudo ./scripts/restrict-computers.sh on (or off).
restrict=./scripts/restrict-computers.sh
restrict_computers() {
  if sudo "$restrict" on quiet >/dev/null; then
    say "  Done."
  else
    "$restrict" open failed
    say "  This did not work, so computers can reach your network. Try again later:  sudo $restrict on"
  fi
}
if grep -qE '^COMPUTERS_SECRET=.+' .env; then
  if grep -q '^COMPUTERS_NETWORK=restricted' .env; then
    # A newer version of the rules.
    if ! cmp -s "$restrict" /usr/local/sbin/yana-restrict-computers; then
      say "  Updating the rules that keep assistants' computers away from your network. You may be asked for your password."
      sudo "$restrict" on quiet >/dev/null || say "  This did not work. Try again later:  sudo $restrict on"
    fi
  elif ! grep -q '^COMPUTERS_NETWORK=' .env; then
    reason="$("$restrict" check)"
    if [ -n "$reason" ]; then
      "$restrict" open "$reason"
      say "  Assistants' computers can reach your network: this machine cannot block it (see Settings, Computers)."
    else
      say ""
      say "  Yana can keep assistants' computers away from your network: your router, file servers and smart home."
      say "  They still reach the internet. You may be asked for your password."
      if yes "Keep them away? (recommended)"; then restrict_computers; else "$restrict" open chosen; fi
    fi
  fi
fi

port="$(grep -E '^YANA_PORT=' .env | cut -d= -f2)"
port="${port:-3000}"

heading "Step 3 of 3: Download and start"
say "  The first time can take 10 minutes or more."
if grep -q '^x-yana-version:' compose.yaml; then
  get=pull label="Downloading"
else
  get=build label="Building"
  # The debug report names it. Not known without Git.
  YANA_COMMIT="$(git describe --always --dirty --abbrev=8 --exclude '*' 2>/dev/null || true)"
  export YANA_COMMIT
fi
# The computers' image needs the internet and about 3 GB of disk. When it cannot be built, Yana is still updated, with
# computers off until the next run.
# A connection that breaks off is common in a download this large. A second try goes on with what is there.
computers_ready() {
  docker compose "$get" computer-image computers || docker compose "$get" computer-image computers
}
if grep -qE '^COMPOSE_PROFILES=.*computers' .env && ! quiet "$label assistants' computers" computers_ready; then
  show_log
  say ""
  say "  Yana starts without assistants' computers. To turn them on, run this later:  $again"
  export COMPOSE_PROFILES=
fi
if ! quiet "$label Yana" docker compose up -d --build; then
  show_log
  if grep -qE 'port is already allocated|address already in use|ports are not available' "$log"; then
    stop "Another program uses a port that Yana needs." "1. Run:  $again" "2. At \"Keep the current settings?\" answer n, then enter another port."
  fi
  stop "Yana did not start." "1. Solve the problem above." "2. Run:  $again"
fi

# The server runs as user 1000 in its container. Docker makes a new backup folder for root, and without root it maps
# users, so the owner is set from inside.
if ! docker compose exec -T server test -w /data/backups 2>/dev/null; then
  backup_path=$(sed -n 's/^BACKUP_DIR=//p' .env | tail -1 | tr -d '"')
  if [[ ${BACKUP_DIR:-${backup_path:-./backups}} != ./backups ]] ||
    ! docker compose exec -T --user 0 server chown 1000:1000 /data/backups 2>/dev/null; then
    say "  Yana cannot write backups. Give user 1000:1000 write access to the backup folder. See install.md, step 5."
  fi
fi

answers() {
  for _ in $(seq 1 120); do
    if curl -fsS "http://localhost:$port/api/setup/status" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
if ! quiet "Starting" answers; then
  docker compose logs --tail 15 server >&2 || true
  stop "Yana did not start." "1. See what happened:  cd $(printf '%q' "$PWD") && docker compose logs server" "2. Try again:  $again"
fi

heading "Yana is ready."
say ""
if docker compose exec -T server yana setup-link; then
  say "For a new link later:  cd $(printf '%q' "$PWD") && docker compose exec server yana setup-link"
  if [ -n "$docker_access" ]; then say "Before that, sign out of this machine and sign in again once, so that your account can use Docker."; fi
else
  say "Open $(grep -E '^PUBLIC_URL=' .env | cut -d= -f2) and sign in."
fi
