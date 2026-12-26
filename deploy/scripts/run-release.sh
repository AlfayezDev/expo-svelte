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

FOREIGN_VERSION="$(node -p 'require("./packages/expo-svelte-foreign/package.json").version')"
if [[ "$FOREIGN_VERSION" != "$VERSION" ]]; then
  echo "[release] @expo-svelte/foreign is at ${FOREIGN_VERSION}, and needs expo-svelte at exactly its own version (${VERSION})" >&2
  exit 1
fi

TMP_ASSETS="$(mktemp -d /tmp/expo-svelte-release-XXXXXX)"
NPMRC_TMP="$(mktemp /tmp/npmrc-XXXXXX)"
trap 'rm -rf "$TMP_ASSETS" "$NPMRC_TMP"' EXIT
chmod 600 "$NPMRC_TMP"
printf '//registry.npmjs.org/:_authToken=%s\n' "$NPM_TOKEN" > "$NPMRC_TMP"

TAG="latest"
case "$VERSION" in *-*) TAG="next" ;; esac

# publish <name> <directory>
publish() {
  local name="$1" dir="$2" tgz published=""
  if [[ "$(npm view "${name}@${VERSION}" version 2>/dev/null || true)" == "$VERSION" ]]; then
    echo "[release] ${name}@${VERSION} is already published on npm; nothing to do."
    return
  fi

  echo "[release] Packing ${dir}..."
  pnpm --dir "$dir" pack --pack-destination "$TMP_ASSETS"
  tgz="${name#@}"
  tgz="$TMP_ASSETS/${tgz//\//-}-${VERSION}.tgz"
  if [[ ! -s "$tgz" ]]; then
    echo "[release] Expected packed tarball at $tgz" >&2
    exit 1
  fi

  echo "[release] Publishing ${name}@${VERSION} to npm (tag=${TAG})..."
  npm --userconfig "$NPMRC_TMP" publish "$tgz" --tag "$TAG" --access public

  echo "[release] Verifying ${name}@${VERSION} is visible on npm registry..."
  for attempt in $(seq 1 90); do
    published="$(npm view "${name}@${VERSION}" version dist.shasum 2>/dev/null || true)"
    if [[ -n "$published" ]]; then
      printf '%s\n' "$published"
      return
    fi
    echo "[release] Registry still indexing ${name}@${VERSION} (attempt ${attempt}/90); retrying in 10s..."
    sleep 10
  done
  echo "[release] Timed out waiting for ${name}@${VERSION} to appear on npm registry" >&2
  exit 1
}

publish expo-svelte packages/expo-svelte
publish @expo-svelte/foreign packages/expo-svelte-foreign

echo "[release] Release complete for ${VERSION}."
