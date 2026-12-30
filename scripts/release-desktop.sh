#!/usr/bin/env bash
# Makes a release of Yana Desktop for macOS and Windows from the present commit:
#   scripts/release-desktop.sh <file with the notes>
# Run it in a Terminal window on a Mac: signing needs the keychain of the person who is signed in. The version is that of
# apps/desktop/package.json. The release on GitHub stays a draft until somebody publishes it there. Needs `gh`, a
# "Developer ID Application" certificate, and Apple's notary password, stored once in the keychain with
#   xcrun notarytool store-credentials yana-notary --apple-id <address> --team-id <team>
# The Windows installer is not signed.
#   DRY_RUN=1   builds, signs and notarizes, and makes nothing on GitHub
set -euo pipefail

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}
[ "$(uname)" = Darwin ] || fail "Run this on a Mac."
notes="${1:-}"
[ -f "$notes" ] || fail "Give the file with the release notes."
notes="$(cd "$(dirname "$notes")" && pwd)/$(basename "$notes")"
cd "$(dirname "$0")/.."
[ -z "$(git status --porcelain)" ] || fail "Commit the changes first: a release is made from a commit."
version="$(node -p "require('./apps/desktop/package.json').version")"
if [ -z "${DRY_RUN:-}" ]; then
  git fetch --quiet origin main
  git merge-base --is-ancestor HEAD origin/main || fail "Release a commit that is on GitHub's main."
  tags="$(gh api --paginate repos/mrahmadt/yana/releases --jq '.[].tag_name')"
  if grep -qx "v$version" <<<"$tags"; then fail "v$version is there already."; fi
fi

pnpm install --frozen-lockfile
pnpm exec turbo run build --filter=@app/desktop
cd apps/desktop
rm -rf release
pnpm exec electron-builder --win --x64 --publish never
APPLE_KEYCHAIN_PROFILE=yana-notary pnpm exec electron-builder --mac --publish never \
  -c.forceCodeSigning=true -c.mac.notarize=true
for app in release/mac*/Yana.app; do
  codesign --verify --deep --strict "$app"
  xcrun stapler validate "$app"
done

if [ -z "${DRY_RUN:-}" ]; then
  # A plain tag: those of the server start with server-. The installed apps read latest-mac.yml (Windows: latest.yml) of the
  # latest release.
  gh release create "v$version" --draft --target "$(git rev-parse HEAD)" --title "Yana Desktop $version" \
    --notes-file "$notes" release/Yana-"$version"-mac-universal.dmg \
    release/Yana-"$version"-mac-{arm64,x64}.zip{,.blockmap} release/latest-mac.yml \
    release/Yana-"$version"-win-x64.exe{,.blockmap} release/latest.yml
  printf 'To publish it:  gh release edit v%s --draft=false --latest\n' "$version"
fi
printf 'Yana Desktop %s is ready in apps/desktop/release/.\n' "$version"
