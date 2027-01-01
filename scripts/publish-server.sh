#!/usr/bin/env bash
# Publishes a server release that scripts/release.sh left as a draft:  scripts/publish-server.sh <version>
# Then puts its installer in the release `server-latest`, whose address in the README is the same for every version. That
# installer names its version and checksum. When this stops halfway, run it again. Needs `gh`, curl and Docker.
set -euo pipefail

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}
version="${1:-}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Give the version, such as 1.2.0."
repo=mrahmadt/yana
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/signed-out"

gh release download "server-v$version" -R "$repo" --pattern "yana-server-$version.tar.gz" --dir "$tmp"
images="$(tar -xzOf "$tmp/yana-server-$version.tar.gz" yana/compose.yaml | sed -n 's/^ *image: *\(ghcr\.io\/.*\)$/\1/p')"
[ -n "$images" ] || fail "The release names no images."
# A new package on GitHub is private until its owner makes it public, so this asks as people do, without signing in.
for image in $images "ghcr.io/mrahmadt/yana-updater:$version"; do
  docker --config "$tmp/signed-out" manifest inspect "$image" >/dev/null || fail "$image cannot be downloaded. Is its package public?"
done

# Not GitHub's "latest", here and below: that is Desktop's.
gh release edit "server-v$version" -R "$repo" --draft=false --latest=false
curl -q --proto '=https' -fsSL --retry 5 --retry-all-errors \
  "https://github.com/$repo/releases/download/server-v$version/install.sh" -o "$tmp/install.sh"
grep -q "version='$version'" "$tmp/install.sh" || fail "The installer of server-v$version is of another version."

title="Yana Server installer (newest: $version)"
notes="The installer of the newest Yana Server, now [$version](https://github.com/$repo/releases/tag/server-v$version). Its address stays the same."
if gh release view server-latest -R "$repo" >/dev/null 2>&1; then
  gh release upload server-latest -R "$repo" --clobber "$tmp/install.sh"
  gh release edit server-latest -R "$repo" --title "$title" --notes "$notes" --draft=false --latest=false
else
  gh release create server-latest -R "$repo" --target main --title "$title" --notes "$notes" --latest=false "$tmp/install.sh"
fi
curl -q --proto '=https' -fsSL --retry 5 --retry-all-errors \
  "https://github.com/$repo/releases/download/server-latest/install.sh" -o "$tmp/latest.sh"
cmp -s "$tmp/install.sh" "$tmp/latest.sh" || fail "server-latest does not give the new installer yet. Run this again in a few minutes."
printf 'Yana %s is published, and server-latest installs it.\n' "$version"
