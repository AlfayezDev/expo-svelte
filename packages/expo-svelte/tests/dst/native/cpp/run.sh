#!/usr/bin/env bash
# Compiles and runs the Layer 3 Real C++20 ASan+UBSan VOPR & Android<->iOS Differential Fuzzer.
# Directly compiles production C++ headers + ExpoSvelteID.cpp; caches binary in tests/dst/.cache/.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../../.." && pwd)"
ANDROID_CPP="$PKG/native/svelte-core/android/src/main/cpp"
IOS_CORE="$PKG/native/svelte-core/ios/screens/Core"
CACHE_DIR="$PKG/tests/dst/.cache"
BIN="$CACHE_DIR/native-vopr-cpp"
mkdir -p "$CACHE_DIR"

INPUTS=(
  "$HERE/vopr_cpp.cpp"
  "$ANDROID_CPP/ForeignSplit.h"
  "$ANDROID_CPP/AnimatedBridge.h"
  "$ANDROID_CPP/PropsEncoderNavRecords.h"
  "$IOS_CORE/ExpoSvelteID.h"
  "$IOS_CORE/ExpoSvelteID.cpp"
  "$IOS_CORE/SvelteScreensCore.h"
)

NEEDS_BUILD=0
if [ ! -f "$BIN" ]; then
  NEEDS_BUILD=1
else
  for f in "${INPUTS[@]}"; do
    if [ "$f" -nt "$BIN" ]; then
      NEEDS_BUILD=1
      break
    fi
  done
fi

if [ "$NEEDS_BUILD" -eq 1 ]; then
  g++ -std=c++20 -O1 -Wall -Wextra -fsanitize=address,undefined \
    -I"$ANDROID_CPP" -I"$IOS_CORE" \
    "$HERE/vopr_cpp.cpp" "$IOS_CORE/ExpoSvelteID.cpp" \
    -o "$BIN"
fi

exec "$BIN" "$@"
