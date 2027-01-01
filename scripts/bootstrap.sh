#!/usr/bin/env bash
# The release script fills in the version and checksum. Read the whole function before running it.
install_yana() {
  set -euo pipefail
  local version='@VERSION@' checksum='@SHA256@' folder stage actual
  if [[ ! -t 0 ]]; then
    if ! { true </dev/tty; } 2>/dev/null; then
      echo "Run the installer in an interactive terminal. For SSH, connect with ssh -t." >&2
      exit 1
    fi
    exec </dev/tty
  fi
  if [[ -e yana || -L yana || -f compose.yaml && -f install.sh ]]; then
    if [[ -e yana || -L yana ]]; then folder=$PWD/yana; else folder=$PWD; fi
    printf 'There is already a yana folder here.\n\nWhat to do next:\n\n' >&2
    printf '  To go on with an installation that stopped:  cd %q && ./install.sh\n\n' "$folder" >&2
    exit 1
  fi
  umask 077
  stage=$(mktemp -d ./.yana-install.XXXXXXXX)
  trap 'rm -rf "$stage"' EXIT
  echo "Installing Yana Server $version in $PWD/yana"
  curl -q --proto '=https' -fsSL "https://github.com/mrahmadt/yana/releases/download/server-v$version/yana-server-$version.tar.gz" -o "$stage/server.tar.gz"
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum "$stage/server.tar.gz")
  else
    actual=$(shasum -a 256 "$stage/server.tar.gz")
  fi
  if [[ ${actual%% *} != "$checksum" ]]; then
    echo "The Yana Server archive failed its checksum. Download it again." >&2
    exit 1
  fi
  tar -xzf "$stage/server.tar.gz" -C "$stage"
  mv "$stage/yana" yana
  rm -rf "$stage"
  trap - EXIT
  exec bash yana/install.sh
}
install_yana
