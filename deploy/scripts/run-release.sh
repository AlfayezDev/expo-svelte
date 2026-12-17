#!/usr/bin/env bash
set -euo pipefail

cd /workspace/expo-svelte-ci
VERSION="$(node -p 'require("./packages/expo-svelte/package.json").version')"
if [[ -z "$VERSION" ]]; then
  echo "[release] Missing version in packages/expo-svelte/package.json" >&2
  exit 1
fi

echo "[release] Verifying CHANGELOG entry for expo-svelte@${VERSION}..."
NOTES="$(bash scripts/release-notes.sh "$VERSION")"
echo "[release] Release notes verified ($(printf '%s\n' "$NOTES" | wc -l) lines)."

TMP_ASSETS="$(mktemp -d /tmp/expo-svelte-release-XXXXXX)"
NPMRC_TMP=""
cleanup() {
  rm -rf "$TMP_ASSETS"
  if [[ -n "$NPMRC_TMP" ]]; then
    rm -f "$NPMRC_TMP"
  fi
}
trap cleanup EXIT

echo "[release] Packing packages/expo-svelte..."
pnpm --dir packages/expo-svelte pack --pack-destination "$TMP_ASSETS"
TGZ="$TMP_ASSETS/expo-svelte-${VERSION}.tgz"
if [[ ! -s "$TGZ" ]]; then
  echo "[release] Expected packed tarball at $TGZ" >&2
  exit 1
fi
SHA="$(sha256sum "$TGZ" | awk '{print $1}')"

if [[ -d /releases ]]; then
  cp "$TGZ" "/releases/expo-svelte-${VERSION}.tgz"
  (cd /releases && sha256sum -- *.tgz > SHA256SUMS)
  node -e '
    const fs = require("fs");
    fs.writeFileSync("/releases/latest.json", JSON.stringify({
      version: process.argv[1],
      filename: `expo-svelte-${process.argv[1]}.tgz`,
      sha256: process.argv[2],
      url: `https://expo-svelte.alfayez.dev/releases/expo-svelte-${process.argv[1]}.tgz`,
      publishedAt: new Date().toISOString(),
    }, null, 2) + "\n");
  ' "$VERSION" "$SHA"
  echo "[release] Hosted tarball live at https://expo-svelte.alfayez.dev/releases/expo-svelte-${VERSION}.tgz (sha256=${SHA:0:12})"
fi

if [[ -n "${NPM_TOKEN:-}" ]]; then
  EXISTING="$(npm view "expo-svelte@${VERSION}" version 2>/dev/null || true)"
  if [[ "$EXISTING" == "$VERSION" ]]; then
    echo "[release] expo-svelte@${VERSION} is already on npm, skipping npm publish."
  else
    NPMRC_TMP="$(mktemp /tmp/npmrc-XXXXXX)"
    chmod 600 "$NPMRC_TMP"
    printf '//registry.npmjs.org/:_authToken=%s\n' "$NPM_TOKEN" > "$NPMRC_TMP"
    TAG="latest"
    case "$VERSION" in *-*) TAG="next" ;; esac
    echo "[release] Publishing expo-svelte@${VERSION} to npm (tag=${TAG})..."
    npm --userconfig "$NPMRC_TMP" publish "$TGZ" --tag "$TAG" --access public
    npm view "expo-svelte@${VERSION}" version dist.shasum
  fi
else
  echo "[release] NPM_TOKEN not set in Dokploy env — skipped npm publish (self-hosted tarball is published)."
fi

echo "[release] Release complete for expo-svelte@${VERSION}."
