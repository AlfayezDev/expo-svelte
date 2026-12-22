#!/usr/bin/env bash
set -euo pipefail

cd /workspace/expo-svelte-ci

if [[ -z "${NPM_TOKEN:-}" ]]; then
  echo "[release] Missing NPM_TOKEN in Dokploy env" >&2
  exit 1
fi

VERSION="$(node -p 'require("./packages/expo-svelte/package.json").version')"
if [[ -z "$VERSION" ]]; then
  echo "[release] Missing version in packages/expo-svelte/package.json" >&2
  exit 1
fi

echo "[release] Verifying CHANGELOG entry for expo-svelte@${VERSION}..."
NOTES="$(bash scripts/release-notes.sh "$VERSION")"
echo "[release] Release notes verified ($(printf '%s\n' "$NOTES" | wc -l) lines)."

EXISTING="$(npm view "expo-svelte@${VERSION}" version 2>/dev/null || true)"
if [[ "$EXISTING" == "$VERSION" ]]; then
  echo "[release] expo-svelte@${VERSION} is already published on npm; nothing to do."
  exit 0
fi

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

NPMRC_TMP="$(mktemp /tmp/npmrc-XXXXXX)"
chmod 600 "$NPMRC_TMP"
printf '//registry.npmjs.org/:_authToken=%s\n' "$NPM_TOKEN" > "$NPMRC_TMP"

TAG="latest"
case "$VERSION" in *-*) TAG="next" ;; esac
echo "[release] Publishing expo-svelte@${VERSION} to npm (tag=${TAG})..."
npm --userconfig "$NPMRC_TMP" publish "$TGZ" --tag "$TAG" --access public

echo "[release] Verifying expo-svelte@${VERSION} is visible on npm registry..."
PUBLISHED=""
for attempt in $(seq 1 18); do
  PUBLISHED="$(npm view "expo-svelte@${VERSION}" version dist.shasum 2>/dev/null || true)"
  if [[ -n "$PUBLISHED" ]]; then
    printf '%s\n' "$PUBLISHED"
    break
  fi
  echo "[release] Registry still indexing expo-svelte@${VERSION} (attempt ${attempt}/18); retrying in 10s..."
  sleep 10
done
if [[ -z "$PUBLISHED" ]]; then
  echo "[release] Timed out waiting for expo-svelte@${VERSION} to appear on npm registry" >&2
  exit 1
fi

echo "[release] Release complete for expo-svelte@${VERSION}."
