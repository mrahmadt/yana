#!/usr/bin/env bash
# Exercise the packaged installer with no registry, host firewall or daemon access.
set -euo pipefail
cd "$(dirname "$0")/.."
# The bash 3.2 of macOS takes the first byte of a letter such as … for a part of the name before it: ${name}…
if LC_ALL=C grep -nE '\$[A-Za-z_][A-Za-z0-9_]*['$'\x80''-'$'\xff'']' install.sh scripts/*.sh scripts/updater/*.sh; then exit 1; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'echo "Failed at line $LINENO" >&2; tail -20 "$tmp/out" >&2' ERR
touch "$tmp/out"
export FIXTURE=$tmp
mkdir -p "$tmp"/{bin,yana/scripts,run}
cp install.sh .env.example docs/install.md "$tmp/yana"
cp scripts/install-docker.sh "$tmp/yana/scripts/"
touch "$tmp/yana/extra-file"
node scripts/release-files.mjs compose 1.2.3 test-server test-computers test-computer >"$tmp/yana/compose.yaml"
tar -czf "$tmp/archive" -C "$tmp" yana
cat >"$tmp/bin/docker" <<'EOF'
#!/bin/bash
case "$*" in
  info) [[ -z "${NO_DOCKER:-}" ]] ;;
  "context inspect"*) echo tcp://fixture ;;
  "volume ls"*) echo "${EXISTING:-}" ;;
  "compose exec -T server yana setup-link") echo 'private setup link' ;;
  "compose up"*)
    echo 'a long message of Docker'
    if [[ -n "${BUSY:-}" ]]; then echo 'Bind for 0.0.0.0:3000 failed: port is already allocated'; exit 1; fi
    touch "$FIXTURE/started"
    ;;
esac
EOF
cat >"$tmp/bin/curl" <<'EOF'
#!/bin/bash
case "$*" in
  *localhost*/api/setup/status*) exit 0 ;;
  *github.com/mrahmadt/yana/releases/download/server-v1.2.3/yana-server-1.2.3.tar.gz*) ;;
  *) exit 3 ;;
esac
while [[ $1 != -o ]]; do shift; done
cp "$FIXTURE/archive" "$2"
EOF
cat >"$tmp/bin/ss" <<'EOF'
#!/bin/bash
printf 'LISTEN 0 1 0.0.0.0:3000 0.0.0.0:*\nLISTEN 0 1 *:3443 *:*\n'
EOF
chmod +x "$tmp"/bin/*
export PATH="$tmp/bin:$PATH"
unset DOCKER_HOST
digest=$(sha256sum "$tmp/archive")
sed "s/@VERSION@/1.2.3/g; s/@SHA256@/${digest%% *}/g" scripts/bootstrap.sh >"$tmp/start"
cd "$tmp/run"
if setsid --wait bash ../start </dev/null >../out 2>&1; then exit 1; fi
grep -q 'interactive terminal' ../out
cp "$tmp/archive" "$tmp/good"
echo corrupt >>"$tmp/archive"
if script -qec 'cat ../start | bash' /dev/null >../out 2>&1 <<<""; then exit 1; fi
grep -qi 'checksum' ../out
test ! -e yana
mv "$tmp/good" "$tmp/archive"
if EXISTING=yana_postgres script -qec 'cat ../start | bash' /dev/null >../out 2>&1 <<<""; then exit 1; fi
grep -q 'earlier Yana' ../out
test ! -e yana/.env
test ! -e ../started
test -f yana/extra-file
mv yana stopped
printf 'n\n38100\n38101\nhttps://example.org\n\n' | timeout 10 script -qec 'cat ../start | bash' /dev/null >../out 2>&1
grep -q 'private setup link' ../out
grep -Fxq 'PUBLIC_URL=https://example.org' yana/.env
grep -Fxq 'YANA_PORT=38100' yana/.env
grep -Fxq 'YANA_DIRECT_PORT=38101' yana/.env
cd stopped
if ./install.sh </dev/null >../../out 2>&1; then exit 1; fi
test ! -e .env
cd ..
mv yana custom
mv stopped yana
cd yana
printf '\n' | ./install.sh >../../out 2>&1
grep -q 'private setup link' ../../out
grep -q '^YANA_PORT=3001$' .env
grep -q '^YANA_DIRECT_PORT=3444$' .env
grep -q '^PUBLIC_URL=http://.*:3001$' .env
cp .env ../../saved
if script -qec 'cat ../../start | bash' /dev/null >../../out 2>&1 <<<""; then exit 1; fi
grep -q 'already a yana folder' ../../out
grep -Fq "cd $PWD && ./install.sh" ../../out
printf '\n' | ./install.sh >../../out 2>&1
cmp .env ../../saved
# Docker's messages are in the log only, until something fails; an end always says what to do next.
! grep -q 'a long message' ../../out || exit 1
grep -q 'a long message' install.log
if printf '\n' | BUSY=1 ./install.sh >../../out 2>&1; then exit 1; fi
grep -q 'already allocated' ../../out
grep -q 'What to do next' ../../out
grep -q 'Another program uses a port' ../../out
if DOCKER_HOST=tcp://fixture NO_DOCKER=1 ./install.sh </dev/null >../../out 2>&1; then exit 1; fi
grep -Fq "cd $PWD && ./install.sh" ../../out
printf 'n\n38001\n38002\nhttps://example.org\n/data/backup files\n' | ./install.sh >../../out 2>&1
grep -Fxq 'PUBLIC_URL=https://example.org' .env
grep -Fxq 'BACKUP_DIR="/data/backup files"' .env
grep -Fxq 'YANA_DIRECT_PORT=38002' .env
cmp <(grep -E 'SECRET|PASSWORD|SECRETS_KEY' ../../saved) <(grep -E 'SECRET|PASSWORD|SECRETS_KEY' .env)
echo 'Packaged install checks passed.'
