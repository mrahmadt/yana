#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Keep system commands out of PATH, even when the test runs as root.
cat >"$tmp/fake" <<'FAKE'
#!/bin/bash
set -eu
cmd=${0##*/}
echo "$cmd $*" >>"$LOG"
case "$cmd" in
  id) echo "$TEST_UID" ;;
  sudo) exec "$@" ;;
  dpkg) echo arm64 ;;
  tee) while IFS= read -r line; do echo "$line" >>"$LOG"; done ;;
  curl)
    [[ $FAIL != curl ]] || exit 1
    [[ $FAIL != invalid-key ]] || exit 0
    echo '-----BEGIN PGP PUBLIC KEY BLOCK-----'
    ;;
  apt-get)
    echo "mask $(umask)" >>"$LOG"
    [[ $FAIL != packages || $* != *docker-ce* ]] && [[ $FAIL != apt-get ]]
    ;;
  docker) [[ $cmd != "$FAIL" ]] ;;
  install|chmod|rm) ;;
  *) exit 99 ;;
esac
FAKE
chmod +x "$tmp/fake"
for cmd in id sudo dpkg tee curl apt-get docker install chmod rm; do
  ln -s fake "$tmp/$cmd"
done

export LOG="$tmp/log"
trap 'echo "Failed at line $LINENO" >&2; cat "$tmp/output" "$LOG" >&2' ERR
touch "$tmp/output" "$LOG"
test -f install-docker.sh
ln -s "$(command -v grep)" "$tmp/grep"
mkdir -p "$tmp/apt/sources.list.d"
sed "s|/etc/os-release|$tmp/os-release|g; s|/etc/apt|$tmp/apt|g" install-docker.sh >"$tmp/helper"
umask 077

run() {
  local expected=$1 input=$2 status=0
  : >"$LOG"
  printf '%s' "$input" | PATH="$tmp" TEST_UID="${3:-1000}" FAIL="${4:-}" \
    /bin/bash "$tmp/helper" >"$tmp/output" 2>&1 || status=$?
  if [[ $expected == success ]]; then
    (( status == 0 ))
  else
    (( status != 0 ))
  fi
}

echo 'ID=fedora' >"$tmp/os-release"
run failure $'yes\n'
grep -q 'Ubuntu.*Debian' "$tmp/output"
! grep -Eq '^(sudo|apt-get|curl|install|tee) ' "$LOG" || exit 1

printf 'ID=ubuntu\nUBUNTU_CODENAME=noble\n' >"$tmp/os-release"
for answer in '' $'\n' $'n\n' $'maybe\n'; do
  run failure "$answer"
  grep -Fq '[y/N]' "$tmp/output"
  ! grep -Eq '^(sudo|apt-get|curl|install|tee) ' "$LOG" || exit 1
done

run success $'YES\n'
grep -q '^sudo apt-get update' "$LOG"
grep -q '^curl .*https://download.docker.com/linux/ubuntu/gpg' "$LOG"
grep -Fxq 'URIs: https://download.docker.com/linux/ubuntu' "$LOG"
grep -Fxq 'Suites: noble' "$LOG"
grep -Fxq 'Architectures: arm64' "$LOG"
grep -Fxq "Signed-By: $tmp/apt/keyrings/docker.asc" "$LOG"
grep -q '^apt-get .*--no-remove .*docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin' "$LOG"
grep -Fxq 'docker info' "$LOG"
! grep -Eq '^sudo (docker|usermod|adduser|gpasswd) ' "$LOG" || exit 1

printf 'ID=debian\nVERSION_CODENAME=bookworm\n' >"$tmp/os-release"
run success $'y\n' 0
grep -Fxq 'URIs: https://download.docker.com/linux/debian' "$LOG"
grep -Fxq 'Suites: bookworm' "$LOG"
! grep -q '^sudo ' "$LOG" || exit 1

for failure in apt-get curl invalid-key; do
  run failure $'y\n' 1000 "$failure"
  ! grep -Eq 'docker.asc|docker.sources|docker-ce' "$LOG" || exit 1
done
run failure $'y\n' 1000 docker
grep -q 'root-level' "$tmp/output"
grep -q 'docker info' "$tmp/output"
grep -Fq 'sudo usermod -aG docker' "$tmp/output"
grep -Fxq 'mask 0022' "$LOG"
! grep -q '^rm ' "$LOG" || exit 1
run failure $'y\n' 1000 packages
grep -q '^rm .*docker.sources.*docker.asc' "$LOG"
echo 'deb https://download.docker.com/linux/debian bookworm stable' >"$tmp/apt/sources.list.d/docker.list"
run failure $'y\n'
! grep -Eq '^(sudo|tee|rm|apt-get) ' "$LOG" || exit 1
echo 'Docker installer checks passed.'
