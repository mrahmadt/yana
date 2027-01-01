#!/usr/bin/env bash
# Called by install.sh when Docker is missing:
#   check     says why Docker cannot be installed here; nothing when it can
#   install   installs it, without questions; install.sh asked before
set -euo pipefail
umask 022

[[ ${1:-} == check || ${1:-} == install ]] || exit 2
# For `check` the reason is the answer.
fail() {
  if [[ $mode == check ]]; then
    printf '%s\n' "$1"
    exit 0
  fi
  printf '%s\n' "$1" >&2
  exit 1
}
mode=$1

unset ID VERSION_CODENAME UBUNTU_CODENAME
if [[ -r /etc/os-release ]]; then
  . /etc/os-release
fi
case ${ID:-} in
  ubuntu) suite=${UBUNTU_CODENAME:-${VERSION_CODENAME:-}} ;;
  debian) suite=${VERSION_CODENAME:-} ;;
  *) fail "Yana can install it only on Ubuntu and Debian." ;;
esac
[[ -n $suite ]] || fail "Yana cannot install it on this release."

admin=()
if [[ $(id -u) != 0 ]]; then
  command -v sudo >/dev/null || fail "Installing it needs an administrator."
  admin=(sudo)
fi

repo="https://download.docker.com/linux/$ID"
source_file=/etc/apt/sources.list.d/docker.sources
key_file=/etc/apt/keyrings/docker.asc
if [[ -e $source_file || -L $source_file || -e $key_file || -L $key_file ]] ||
  grep -qsF download.docker.com /etc/apt/sources.list /etc/apt/sources.list.d/*.{list,sources}; then
  fail "This machine already has Docker's package source, so install Docker from there."
fi
[[ $mode == install ]] || exit 0
arch=$(dpkg --print-architecture)
if command -v curl >/dev/null; then
  curl -q -fsS "$repo/dists/$suite/Release" >/dev/null || fail "Could not verify the Docker repository for $ID $suite. Check your network and release support."
fi
"${admin[@]}" env DEBIAN_FRONTEND=noninteractive apt-get update
"${admin[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-remove ca-certificates curl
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
"${admin[@]}" env DEBIAN_FRONTEND=noninteractive apt-get update
"${admin[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-remove docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
trap - EXIT
