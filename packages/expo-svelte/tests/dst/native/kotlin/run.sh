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
find_cached_jar() {
  local dir="$1"
  local pattern="$2"
  if [ ! -d "$dir" ]; then return 0; fi
  find "$dir" -name "$pattern" ! -name '*-sources.jar' 2>/dev/null | head -n 1 || true
}
OKHTTP="${OKHTTP_JAR:-$(find_cached_jar "$GRADLE_CACHE/com.squareup.okhttp3/okhttp" 'okhttp-*.jar')}"
OKIO="${OKIO_JAR:-$(find_cached_jar "$GRADLE_CACHE/com.squareup.okio/okio-jvm" 'okio-jvm-*.jar')}"
if [ -z "$OKIO" ]; then
  OKIO="$(find_cached_jar "$GRADLE_CACHE/com.squareup.okio/okio" 'okio-jvm-*.jar')"
fi
JSON_JAR="${ORG_JSON_JAR:-$(find_cached_jar "$GRADLE_CACHE/org.json/json" 'json-*.jar')}"
build_android_stub() {
  local stub_jar="$CACHE_DIR/android-stub.jar"
  if [ -f "$stub_jar" ]; then echo "$stub_jar"; return 0; fi
  local src="$CACHE_DIR/android-stub-src"
  local cls="$CACHE_DIR/android-stub-classes"
  rm -rf "$src" "$cls"
  mkdir -p "$src/android/os" "$src/android/content/pm" "$cls"
  cat > "$src/android/os/Bundle.java" <<'EOF'
package android.os;
import java.util.HashMap;
import java.util.Map;
public class Bundle {
  private final Map<String, Object> map = new HashMap<>();
  public String getString(String key) { Object v = map.get(key); return v instanceof String ? (String) v : null; }
  public boolean getBoolean(String key, boolean def) { Object v = map.get(key); return v instanceof Boolean ? (Boolean) v : def; }
  public void putString(String key, String val) { map.put(key, val); }
  public void putBoolean(String key, boolean val) { map.put(key, val); }
}
EOF
  cat > "$src/android/content/pm/ApplicationInfo.java" <<'EOF'
package android.content.pm;
import android.os.Bundle;
public class ApplicationInfo { public Bundle metaData; }
EOF
  cat > "$src/android/content/pm/PackageManager.java" <<'EOF'
package android.content.pm;
public abstract class PackageManager {
  public static final int GET_META_DATA = 128;
  public static class NameNotFoundException extends Exception {}
  public abstract ApplicationInfo getApplicationInfo(String packageName, int flags) throws NameNotFoundException;
}
EOF
  cat > "$src/android/content/Context.java" <<'EOF'
package android.content;
import android.content.pm.PackageManager;
public abstract class Context {
  public abstract PackageManager getPackageManager();
  public abstract String getPackageName();
}
EOF
  javac -d "$cls" \
    "$src/android/os/Bundle.java" \
    "$src/android/content/pm/ApplicationInfo.java" \
    "$src/android/content/pm/PackageManager.java" \
    "$src/android/content/Context.java"
  jar cf "$stub_jar" -C "$cls" .
  echo "$stub_jar"
}
ANDROID_JAR="${ANDROID_JAR:-${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/sdk}}/platforms/android-36/android.jar}"
if [ ! -f "$ANDROID_JAR" ]; then
  ANDROID_JAR="$(build_android_stub)"
fi

if [ -z "$OKHTTP" ] || [ -z "$OKIO" ] || [ -z "$JSON_JAR" ] || [ ! -f "$ANDROID_JAR" ]; then
  echo "kotlin-vopr: missing host JAR(s): okhttp='$OKHTTP' okio='$OKIO' json='$JSON_JAR' android='$ANDROID_JAR'" >&2
  exit 2
fi

SOURCES=(
  # Production Kotlin files under direct VOPR fuzzing
  "$MAIN/svelteengine/TransactionOrder.kt"
  "$MAIN/svelteengine/AnimRules.kt"
  "$MAIN/svelteengine/ScrollRules.kt"
  "$MAIN/svelteengine/ViewportHoldRules.kt"
  "$MAIN/svelteengine/AnimatedWire.kt"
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

# Note: android.jar is compile-only (stub methods throw); runtime classpath only includes real JVM JARs.
exec java -cp "$JAR:$OKHTTP:$OKIO:$JSON_JAR" expo.modules.sveltedst.DstKernelKt "$@"
