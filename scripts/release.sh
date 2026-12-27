#!/usr/bin/env bash
# Makes a release of the server from the present commit:  scripts/release.sh <file with the release notes>
# The version is that of apps/server/package.json. Images go to $REGISTRY; the release on GitHub stays a draft until
# somebody publishes it there. Needs `docker login` for the registry, and `gh`.
#   ARM64_DOCKER_HOST   the Docker of an ARM machine, such as unix:///tmp/arm.sock; without it, only this machine's kind
#   REGISTRY            another registry (for a try); then nothing is made on GitHub
#   BEFORE              yana-release.json of the release before; without it, that of the newest one on GitHub
set -euo pipefail
# A command that fails inside $(…) ends the release too.
shopt -s inherit_errexit

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}
OFFICIAL=ghcr.io/mrahmadt
registry="${REGISTRY:-$OFFICIAL}"
notes="${1:-}"
[ -f "$notes" ] || fail "Give the file with the release notes."
notes="$(cd "$(dirname "$notes")" && pwd)/$(basename "$notes")"
before="${BEFORE:-}"
if [ -n "$before" ]; then before="$(cd "$(dirname "$before")" && pwd)/$(basename "$before")"; fi
cd "$(dirname "$0")/.."
[ -z "$(git status --porcelain)" ] || fail "Commit the changes first: a release is made from a commit."
version="$(node -p "require('./apps/server/package.json').version")"
if [ "$registry" = "$OFFICIAL" ]; then
  [ -n "${ARM64_DOCKER_HOST:-}" ] || fail "Set ARM64_DOCKER_HOST: a release is for both kinds of machine."
  git fetch --quiet origin main
  git merge-base --is-ancestor HEAD origin/main || fail "Release a commit that is on GitHub's main."
  # On its own line, so that a failure of GitHub ends the release and is not taken for "no releases".
  tags="$(gh api --paginate repos/mrahmadt/yana/releases --jq '.[] | "\(.tag_name) \(.draft)"')"
  if grep -q "^server-v$version " <<<"$tags"; then fail "server-v$version is there already."; fi
fi

out=release
rm -rf "$out"
mkdir -p "$out/yana/scripts"

if [ -z "$before" ] && [ "$registry" = "$OFFICIAL" ]; then
  last="$(sed -n 's/^\(server-v[0-9.]*\) false$/\1/p' <<<"$tags" | sort -V | tail -1)"
  if [ -n "$last" ]; then
    gh release download "$last" --pattern yana-release.json --output "$out/before.json"
    before="$out/before.json"
  fi
fi

arch_of() { DOCKER_HOST="$1" docker version --format '{{.Server.Arch}}'; }
if [ -n "${ARM64_DOCKER_HOST:-}" ] && [ "$(arch_of "${DOCKER_HOST:-}") $(arch_of "$ARM64_DOCKER_HOST")" != "amd64 arm64" ]; then
  fail "This machine must be amd64, and that of ARM64_DOCKER_HOST arm64."
fi

# Builds an image for each kind of machine, joins them under one name, and gives that name with its digest.
image() {
  local name="$registry/$1:$2" host digest tags=()
  shift 2
  for host in "${DOCKER_HOST:-}" ${ARM64_DOCKER_HOST:+"$ARM64_DOCKER_HOST"}; do
    local arch tag
    arch="$(arch_of "$host")"
    tag="$name-$arch"
    DOCKER_HOST="$host" docker build --provenance=false -t "$tag" "$@" >&2
    DOCKER_HOST="$host" docker push "$tag" >&2
    tags+=("$tag")
  done
  docker buildx imagetools create -t "$name" "${tags[@]}" >&2
  digest="$(docker buildx imagetools inspect "$name" --format '{{.Manifest.Digest}}')"
  printf '%s@%s' "${name%:*}" "$digest"
}

server="$(image yana-server "$version" -f apps/server/Dockerfile .)"
computers="$(image yana-computers "$version" -f apps/computers/Dockerfile .)"
# The computers' image is large, and a new one makes every computer again: only when its folder changed.
tree="$(git rev-parse HEAD:apps/computers/image)"
if [ -n "$before" ] && [ "$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).computers.tree' "$before")" = "$tree" ]; then
  computer="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).computers.image' "$before")"
else
  computer="$(image yana-computer "$version" apps/computers/image)"
fi

node scripts/release-files.mjs compose "$version" "$server" "$computers" "$computer" >"$out/yana/compose.yaml"
cp install.sh .env.example docs/install.md LICENSE NOTICE THIRD_PARTY_NOTICES.txt "$out/yana/"
cp scripts/restore.sh scripts/restrict-computers.sh scripts/update.sh scripts/install-docker.sh "$out/yana/scripts/"
rules="$(git rev-parse HEAD:scripts/restrict-computers.sh)"
node scripts/release-files.mjs manifest "$version" "$computer" "$tree" "$rules" ${before:+"$before"} >"$out/yana-release.json"

mkdir "$out/updater"
cp scripts/updater/Dockerfile scripts/updater/update.sh "$out/updater/"
cp -R "$out/yana" "$out/updater/release"
image yana-updater "$version" "$out/updater" >/dev/null
tar --owner=0 --group=0 --numeric-owner -czf "$out/yana-server-$version.tar.gz" -C "$out" yana

if [ "$registry" = "$OFFICIAL" ]; then
  # Not GitHub's "latest": that is Desktop's.
  checksum=$(sha256sum "$out/yana-server-$version.tar.gz")
  sed "s/@VERSION@/$version/g; s/@SHA256@/${checksum%% *}/g" scripts/bootstrap.sh >"$out/install.sh"
  cp "$notes" "$out/notes.md"
  printf '\n\n### Install Yana Server\n\nRun in a private, writable directory on a trusted network (requires Bash, curl and tar):\n\n```bash\ncurl -qfsSL --proto "=https" https://github.com/mrahmadt/yana/releases/download/server-v%s/install.sh | bash\n```\n\nFor manual Docker Compose installation, see `yana/install.md` in the server archive.\n' "$version" >>"$out/notes.md"
  gh release create "server-v$version" --draft --latest=false --target "$(git rev-parse HEAD)" --title "Yana $version" \
    --notes-file "$out/notes.md" "$out/install.sh" "$out/yana-server-$version.tar.gz" "$out/yana-release.json"
fi
printf 'Yana %s is ready in %s/.\n' "$version" "$out"
if [ "$registry" = "$OFFICIAL" ]; then
  printf 'To publish it:  gh release edit server-v%s --draft=false --latest=false\n' "$version"
fi
