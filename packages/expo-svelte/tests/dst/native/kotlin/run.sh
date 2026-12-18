#!/usr/bin/env bash
# Compiles and runs the Layer 2 Real Kotlin JVM VOPR Fuzzer directly against production `.kt` files.
# Caches the compiled JAR in tests/dst/.cache/ and recompiles only when any source file is newer.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../../.." && pwd)"
MAIN="$PKG/native/svelte-core/android/src/main/java/expo/modules"
CACHE_DIR="$PKG/tests/dst/.cache"
JAR="$CACHE_DIR/kotlin-vopr.jar"
mkdir -p "$CACHE_DIR"

GRADLE_CACHE="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1"
OKHTTP="${OKHTTP_JAR:-$(find "$GRADLE_CACHE/com.squareup.okhttp3/okhttp" -name 'okhttp-*.jar' ! -name '*-sources.jar' 2>/dev/null | head -n 1)}"
OKIO="${OKIO_JAR:-$(find "$GRADLE_CACHE/com.squareup.okio/okio" -name 'okio-jvm-*.jar' ! -name '*-sources.jar' 2>/dev/null | head -n 1)}"
JSON_JAR="${ORG_JSON_JAR:-$(find "$GRADLE_CACHE/org.json/json" -name 'json-*.jar' ! -name '*-sources.jar' 2>/dev/null | head -n 1)}"
ANDROID_JAR="${ANDROID_JAR:-${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/sdk}}/platforms/android-36/android.jar}"
if [ ! -f "$ANDROID_JAR" ]; then
  ANDROID_JAR="$(bash "$PKG/tests/dst/direct/stubs/build-stub.sh")"
fi

if [ -z "$OKHTTP" ] || [ -z "$OKIO" ] || [ -z "$JSON_JAR" ] || [ ! -f "$ANDROID_JAR" ]; then
  echo "kotlin-vopr: missing host JAR(s): okhttp='$OKHTTP' okio='$OKIO' json='$JSON_JAR' android='$ANDROID_JAR'" >&2
  exit 2
fi

SOURCES=(
  # Production Kotlin files under direct VOPR fuzzing (ZERO copies / ZERO mirrors!)
  "$MAIN/svelteengine/TransactionOrder.kt"
  "$MAIN/svelteengine/AnimRules.kt"
  "$MAIN/svelteengine/ScrollRules.kt"
  "$MAIN/svelteengine/ViewportHoldRules.kt"
  "$MAIN/svelteengine/AnimatedWire.kt"
  "$MAIN/svelteengine/InteractiveVisualRules.kt"
  "$MAIN/svelteengine/A11yRules.kt"
  "$MAIN/svelteengine/A11yWire.kt"
  "$MAIN/svelteengine/StyleWire.kt"
  "$MAIN/svelteengine/StartupChromeRules.kt"
  "$MAIN/svelteupdates/UpdatesConfig.kt"
  "$MAIN/svelteupdates/UpdateStore.kt"
  "$MAIN/sveltecore/FetchTypes.kt"
  "$MAIN/sveltecore/Utf8.kt"
  "$MAIN/sveltecore/LocalFiles.kt"
  "$MAIN/sveltecore/TempFiles.kt"
  "$MAIN/sveltecore/BlobData.kt"
  "$MAIN/sveltecore/BodyBuffer.kt"
  "$MAIN/sveltecore/WebSocketRules.kt"
  "$MAIN/sveltecore/WebSocketClient.kt"
  "$MAIN/sveltepush/PushMessage.kt"
  "$MAIN/sveltepush/PushMapping.kt"
  "$MAIN/sveltepush/PushEvents.kt"
  "$MAIN/sveltepush/PushWaits.kt"
  "$MAIN/sveltepush/PushTaps.kt"
  # Layer 2 VOPR drivers
  "$HERE/DstKernel.kt"
  "$HERE/EngineVopr.kt"
  "$HERE/UpdatesVopr.kt"
  "$HERE/CoreNetVopr.kt"
  "$HERE/PushVopr.kt"
)

NEEDS_BUILD=0
if [ ! -f "$JAR" ]; then
  NEEDS_BUILD=1
else
  for f in "${SOURCES[@]}"; do
    if [ "$f" -nt "$JAR" ]; then
      NEEDS_BUILD=1
      break
    fi
  done
fi

if [ "$NEEDS_BUILD" -eq 1 ]; then
  kotlinc -nowarn -cp "$OKHTTP:$OKIO:$JSON_JAR:$ANDROID_JAR" "${SOURCES[@]}" -include-runtime -d "$JAR"
fi

# Note: android.jar is compile-only (stub methods throw); runtime classpath only includes real JVM JARs!
exec java -cp "$JAR:$OKHTTP:$OKIO:$JSON_JAR" expo.modules.sveltedst.DstKernelKt "$@"
