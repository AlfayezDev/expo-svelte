#!/usr/bin/env bash
# Builds both persistent E2E DST workers into tests/dst/.cache/direct-e2e/:
#   1. direct_core_worker: C++20 DirectEngineCore + Standalone Yoga under ASan+UBSan+LSan (-Wall -Wextra -Werror)
#   2. direct-e2e-kotlin.jar: Pure JVM Kotlin MountingManagerCore + TransactionOrder + SimViewBackend (no android.jar)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../.." && pwd)"
CORE_CPP="$PKG/native/svelte-core/core"
KT_MAIN="$PKG/native/svelte-core/android/src/main/java/expo/modules/svelteengine"
RN_DIR="$(node -p "require('path').dirname(require.resolve('react-native/package.json', { paths: [process.argv[1]] }))" "$PKG")"
YOGA_ROOT="$RN_DIR/ReactCommon/yoga"

OUT_DIR="$PKG/tests/dst/.cache/direct-e2e"
mkdir -p "$OUT_DIR"

CPP_BIN="$OUT_DIR/direct_core_worker"
KT_JAR="$OUT_DIR/direct-e2e-kotlin.jar"

YOGA_ARCHIVE="$(bash "$CORE_CPP/build-yoga-host.sh")"

CPP_INPUTS=(
  "$HERE/direct_core_worker.cpp"
  "$CORE_CPP/WireConstants.h"
  "$CORE_CPP/CoreStyleWire.h"
  "$CORE_CPP/CoreA11yWire.h"
  "$CORE_CPP/NodeArena.h"
  "$CORE_CPP/StyleAtomPool.h"
  "$CORE_CPP/NavBinaryWire.h"
  "$CORE_CPP/TextMeasurer.h"
  "$CORE_CPP/DirectEngineCore.h"
  "$CORE_CPP/CoreInternal.h"
  "$CORE_CPP/DirectEngineCore.cpp"
  "$CORE_CPP/CoreProps.cpp"
  "$CORE_CPP/CoreLayout.cpp"
  "$YOGA_ARCHIVE"
)

NEED_CPP=0
if [ ! -f "$CPP_BIN" ]; then
  NEED_CPP=1
else
  for f in "${CPP_INPUTS[@]}"; do
    if [ "$f" -nt "$CPP_BIN" ]; then NEED_CPP=1; break; fi
  done
fi

if [ "$NEED_CPP" -eq 1 ]; then
  g++ -std=c++20 -O1 -g -Wall -Wextra -Werror -fsanitize=address,undefined \
    -I"$CORE_CPP" -I"$YOGA_ROOT" \
    "$HERE/direct_core_worker.cpp" \
    "$CORE_CPP/DirectEngineCore.cpp" \
    "$CORE_CPP/CoreProps.cpp" \
    "$CORE_CPP/CoreLayout.cpp" \
    "$YOGA_ARCHIVE" \
    -o "$CPP_BIN"
fi

KT_INPUTS=(
  "$KT_MAIN/TransactionOrder.kt"
  "$KT_MAIN/core/DirectHandle.kt"
  "$HERE/ViewBackend.kt"
  "$HERE/MountingManagerCore.kt"
  "$HERE/SimViewBackend.kt"
  "$HERE/DirectE2eWorker.kt"
)

NEED_KT=0
if [ ! -f "$KT_JAR" ]; then
  NEED_KT=1
else
  for f in "${KT_INPUTS[@]}"; do
    if [ "$f" -nt "$KT_JAR" ]; then NEED_KT=1; break; fi
  done
fi

if [ "$NEED_KT" -eq 1 ]; then
  kotlinc -nowarn "${KT_INPUTS[@]}" -include-runtime -d "$KT_JAR"
fi

echo "$CPP_BIN|$KT_JAR"
