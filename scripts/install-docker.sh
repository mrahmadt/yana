#!/usr/bin/env bash
# Called by install.sh with terminal input when Docker is missing.
set -euo pipefail
umask 022

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

unset ID VERSION_CODENAME UBUNTU_CODENAME
if [[ -r /etc/os-release ]]; then
  . /etc/os-release
fi
case ${ID:-} in
  ubuntu) suite=${UBUNTU_CODENAME:-${VERSION_CODENAME:-}} ;;
  debian) suite=${VERSION_CODENAME:-} ;;
  *) fail "Yana can install Docker only on Ubuntu and Debian. Install Docker Engine and Compose, then run ./install.sh again." ;;
esac
[[ -n $suite ]] || fail "Cannot identify the release. Install Docker Engine and Compose, then run ./install.sh again."

admin=()
if [[ $(id -u) != 0 ]]; then
  command -v sudo >/dev/null || fail "Ask an administrator to install Docker Engine and Compose, then run ./install.sh again."
  admin=(sudo)
fi

printf '%s\n' "Docker is missing. With administrator privileges, Yana can install curl and CA certificates," \
  "add Docker's official signing key and APT repository, and install Docker Engine, Buildx and Compose." \
  "The Docker service may start automatically. Yana will not change your group membership." >&2
printf 'Install Docker now? [y/N] ' >&2
read -r answer || fail "Docker installation cancelled."
case ${answer,,} in
  y|yes) ;;
  *) fail "Docker installation cancelled." ;;
esac

repo="https://download.docker.com/linux/$ID"
source_file=/etc/apt/sources.list.d/docker.sources
key_file=/etc/apt/keyrings/docker.asc
if [[ -e $source_file || -L $source_file || -e $key_file || -L $key_file ]] ||
  grep -qsF download.docker.com /etc/apt/sources.list /etc/apt/sources.list.d/*.{list,sources}; then
  fail "Found an existing Docker repository or signing key. Install Docker using your existing configuration, then run ./install.sh again."
fi
arch=$(dpkg --print-architecture)
if command -v curl >/dev/null; then
  curl -q -fsS "$repo/dists/$suite/Release" >/dev/null || fail "Could not verify the Docker repository for $ID $suite. Check your network and release support."
fi
"${admin[@]}" apt-get update
"${admin[@]}" apt-get install -y --no-remove ca-certificates curl
key=$(curl -q -fsS "$repo/gpg")
[[ $key == '-----BEGIN PGP PUBLIC KEY BLOCK-----'* ]] || fail "Could not download Docker's signing key."
"${admin[@]}" install -m 0755 -d /etc/apt/keyrings
trap '"${admin[@]}" rm -f "$source_file" "$key_file"' EXIT
"${admin[@]}" tee "$key_file" >/dev/null <<<"$key"
"${admin[@]}" tee "$source_file" >/dev/null <<EOF
Types: deb
URIs: $repo
Suites: $suite
Components: stable
Architectures: $arch
Signed-By: $key_file
EOF
"${admin[@]}" chmod 0644 "$key_file" "$source_file"
"${admin[@]}" apt-get update
"${admin[@]}" apt-get install -y --no-remove docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
trap - EXIT

if ! docker info >/dev/null; then
  [[ $(id -u) != 0 ]] || fail "Docker was installed. Check that its service is running, then run ./install.sh again."
  fail "Docker was installed, but this account cannot reach it. Check that the Docker service is running.
The docker group grants root-level privileges. If you accept this for your account, run:
  sudo usermod -aG docker \"\$USER\"
Then sign out and back in.
Once 'docker info' works for this account, run ./install.sh again."
fi
