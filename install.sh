#!/usr/bin/env bash
# Installs Yana with Docker Compose: asks a few questions, writes .env, starts Yana and prints the setup link.
# Run it from Yana's folder:  ./install.sh
set -euo pipefail

# Puts the whole server back from a backup:  ./install.sh restore backups/<date>
if [ "${1:-}" = restore ]; then exec "$(dirname "$0")/scripts/restore.sh" "${2:-}"; fi

cd "$(dirname "$0")"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}
ask() {
  local prompt="$1" default="$2" answer
  read -r -p "$prompt [$default]: " answer || fail "Input ended. Run ./install.sh again in a terminal."
  printf '%s' "${answer:-$default}"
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

say "Yana installer"
say ""

command -v docker >/dev/null 2>&1 || bash scripts/install-docker.sh
command -v curl >/dev/null 2>&1 || fail "Install curl, then run ./install.sh again."
docker info >/dev/null 2>&1 || fail "Docker is not running, or this user cannot use it. Start Docker and try again."
docker compose version >/dev/null 2>&1 || fail "Docker Compose is missing. Install the Docker Compose plugin and try again."
[ -f compose.yaml ] || fail "Run this script from the Yana folder."
[ ! -f .update/step ] || fail "An update did not finish. Go on with it:  ./install.sh update"
[ ! -f .env.restored ] || fail "A restore did not finish. Run it again:  ./install.sh restore <backup folder>"

write_env=yes
if [ -f .env ]; then
  keep="$(ask "Yana is already set up here. Keep the current settings?" "yes")"
  case "$keep" in [Nn]*) write_env=yes ;; *) write_env=no ;; esac
else
  volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-yana}")
  [ -z "$volumes" ] || fail "Found existing Yana volumes. Use the original installation folder and its .env. If lost, recover from a backup on a clean host. Removing volumes permanently deletes data."
fi

if [ "$write_env" = yes ]; then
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
    say "Browser address: $address"
    say "Ports: $port (web), $direct (direct connections). Both are published on all interfaces."
    say "HTTP is unencrypted. Press Ctrl-C now if you need to restrict outside access before starting Yana."
    say "Backups: $PWD/backups"
    change=$(ask "Change these settings?" "no")
    case "$change" in [Yy]*) ;; *) edit=no ;; esac
  fi
  if [ "$edit" = yes ]; then
    old_port="$port"
    port="$(ask "Web port" "${port:-3000}")"
    direct="$(ask "Direct connections port" "${direct:-3443}")"
    for p in "$port" "$direct"; do
      [[ "$p" =~ ^[1-9][0-9]{0,4}$ && $p -le 65535 ]] || fail "Use a port from 1 to 65535."
    done
    [ "$port" != "$direct" ] || fail "Choose different ports for web and direct connections."
    if [ -n "$old_port" ]; then address="${address/%:$old_port/:$port}"; fi
    address="$(ask "Address people open in a browser" "${address:-http://$(local_address):$port}")"
    backups="$(ask "Dedicated folder for backups on this machine" "${backups:-./backups}")"
  fi
  [[ "$address" =~ ^https?://[a-zA-Z0-9._-]+(:[0-9]+)?/?$ || "$address" =~ ^https?://\[[0-9a-fA-F:]+\](:[0-9]+)?/?$ ]] || fail "Enter a browser address such as https://yana.example.org without a path."
  [[ "$backups" != *['"$\:']* && "$backups" != / ]] || fail "Use a dedicated backup folder without quotes, colons, backslashes or dollar signs."
  case "$backups" in
  /* | ./backups) ;;
  *) fail "The backup folder must be a full path that starts with /, or ./backups." ;;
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
  say "Saved the settings in .env."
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
    say "Assistants' computers are on. The first start makes their image ready, which takes about 10 minutes."
  else
    say "Assistants' computers stay off: Docker's socket was not found on this machine."
  fi
fi

# What assistants' computers reach. Asked once; later: sudo ./scripts/restrict-computers.sh on (or off).
restrict=./scripts/restrict-computers.sh
restrict_computers() {
  if ! sudo "$restrict" on quiet; then
    "$restrict" open failed
    say "The block could not be set, so computers reach your private network. Try again later:  sudo $restrict on"
  fi
}
if grep -qE '^COMPUTERS_SECRET=.+' .env; then
  if grep -q '^COMPUTERS_NETWORK=restricted' .env; then
    # A newer version of the rules.
    if ! cmp -s "$restrict" /usr/local/sbin/yana-restrict-computers; then
      say "Updating the rules that keep computers off your private network. This needs sudo."
      sudo "$restrict" on quiet || say "The rules could not be updated. Try again later:  sudo $restrict on"
    fi
  elif ! grep -q '^COMPUTERS_NETWORK=' .env; then
    reason="$("$restrict" check)"
    if [ -n "$reason" ]; then
      "$restrict" open "$reason"
      say "Assistants' computers can reach your private network: this server cannot block it (see Settings, Computers)."
    else
      say ""
      say "Assistants' computers can be kept off this server and its private network (your router, file servers and smart"
      say "home). They still reach the internet. This adds firewall rules and needs sudo."
      block=$(ask "Keep them off the private network?" "yes")
      case "$block" in
      [Nn]*) "$restrict" open chosen ;;
      *) restrict_computers ;;
      esac
    fi
  fi
fi

port="$(grep -E '^YANA_PORT=' .env | cut -d= -f2)"
port="${port:-3000}"

say ""
if grep -q '^x-yana-version:' compose.yaml; then
  get=pull
  say "Downloading and starting Yana. The first time takes a few minutes…"
else
  get=build
  # The debug report names it. Not known without Git.
  YANA_COMMIT="$(git describe --always --dirty --abbrev=8 --exclude '*' 2>/dev/null || true)"
  export YANA_COMMIT
  say "Building and starting Yana. The first time takes a few minutes…"
fi
# The computers' image needs the internet and about 3 GB of disk. When it cannot be built, Yana is still updated, with
# computers off until the next run.
if grep -qE '^COMPOSE_PROFILES=.*computers' .env && ! docker compose "$get" computer-image computers; then
  say ""
  say "The computers' image could not be made ready (see above). Yana starts without computers; run ./install.sh again later."
  export COMPOSE_PROFILES=
fi
docker compose up -d --build || fail "Yana did not start (see above). When it says that a port is in use:
Run ./install.sh again, answer no to keeping the settings, and choose a different web or direct connections port."

# The server runs as user 1000 in its container. Docker makes a new backup folder for root, and without root it maps
# users, so the owner is set from inside.
if ! docker compose exec -T server test -w /data/backups 2>/dev/null; then
  backup_path=$(sed -n 's/^BACKUP_DIR=//p' .env | tail -1 | tr -d '"')
  if [[ ${BACKUP_DIR:-${backup_path:-./backups}} != ./backups ]] ||
    ! docker compose exec -T --user 0 server chown 1000:1000 /data/backups 2>/dev/null; then
    say "Yana cannot write backups. Give the server container's user (1000:1000) write access to the dedicated backup folder. See install.md, step 5."
  fi
fi

say "Waiting for Yana to start…"
for _ in $(seq 1 120); do
  if curl -fsS "http://localhost:$port/api/setup/status" >/dev/null 2>&1; then
    say ""
    if ! docker compose exec -T server yana setup-link; then
      say "Open $(grep -E '^PUBLIC_URL=' .env | cut -d= -f2) and sign in."
    fi
    say "To get a new setup link later:  docker compose exec server yana setup-link"
    exit 0
  fi
  sleep 2
done

fail "Yana did not start. See what happened with:  docker compose logs server"
