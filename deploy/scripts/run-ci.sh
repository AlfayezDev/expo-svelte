#!/usr/bin/env bash
set -euo pipefail

cd /workspace/expo-svelte-ci
export CI=1
export EXPO_NO_TELEMETRY=1
export ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
export ASAN_OPTIONS="${ASAN_OPTIONS:-detect_leaks=0}"
eval "$(bash apps/qa/qa/ci/host-tools.sh /opt/host-tools)"

echo "=== [1/5] Static checks (Biome, ESLint, svelte-check, tsc) ==="
pnpm exec biome check .
pnpm --dir packages/expo-svelte lint
pnpm --dir packages/expo-svelte typecheck
pnpm --dir apps/qa lint
pnpm --dir apps/qa typecheck
pnpm --dir apps/qa native-qa:typecheck
pnpm --dir apps/example lint
pnpm --dir apps/example typecheck

echo "=== [2/5] Library tests, dist freshness, and showcase tests ==="
bash packages/expo-svelte/tests/dst/direct/build-e2e-workers.sh > /dev/null
# Run Direct Engine E2E DST in its own fresh Bun process so 197 compiler/bundler test files
# do not bloat JSC's heap with ~500ms GC pauses during the 100k-step IPC swarm.
(cd packages/expo-svelte && bun test --timeout 60000 tests/dst/direct)
(cd packages/expo-svelte && mapfile -t OTHER_TESTS < <(find tests -name '*.test.ts' ! -path 'tests/dst/direct/*' | LC_ALL=C sort) && bun test --timeout 60000 "${OTHER_TESTS[@]}")

dist_hash() {
  (cd /workspace/expo-svelte-ci/packages/expo-svelte/dist && find . -type f | LC_ALL=C sort | xargs sha256sum)
}
BEFORE_DIST="$(dist_hash)"
pnpm --dir packages/expo-svelte build
AFTER_DIST="$(dist_hash)"
if [[ "$BEFORE_DIST" != "$AFTER_DIST" ]]; then
  echo "ERROR: packages/expo-svelte/dist is stale; run 'pnpm --dir packages/expo-svelte build' and commit it." >&2
  diff -u <(printf '%s\n' "$BEFORE_DIST") <(printf '%s\n' "$AFTER_DIST") || true
  exit 1
fi
(cd apps/example && pnpm test)

echo "=== [3/5] QA harness tests ==="
(cd apps/qa && bun test --timeout 120000 qa)

echo "=== [4/5] Engine host checks (C++ ASAN/UBSAN + kotlinc + wire codegen) ==="
node packages/expo-svelte/scripts/gen-wire.ts --check
bash packages/expo-svelte/tests/dst/direct/run-core-cpp.sh
bash packages/expo-svelte/native/svelte-core/android/src/test/engine.sh
bash packages/expo-svelte/native/svelte-core/android/src/test/blur.sh
bash packages/expo-svelte/native/svelte-core/android/src/test/push.sh
bash packages/expo-svelte/native/svelte-core/android/src/test/location.sh

echo "=== [5/5] Documentation site build ==="
SITE_URL=https://expo-svelte.alfayez.dev pnpm --dir apps/docs build

echo "ALL EXPO-SVELTE CI CHECKS PASSED!"
