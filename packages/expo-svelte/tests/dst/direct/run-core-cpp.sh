#!/usr/bin/env bash
# Compiles and runs the C++20 DirectEngineCore + Standalone Yoga ASan+UBSan+LSan verification suite.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../.." && pwd)"
CORE_DIR="$PKG/native/svelte-core/core"
ANDROID_CPP="$PKG/native/svelte-core/android/src/main/cpp"
IOS_CORE="$PKG/native/svelte-core/ios/screens/Core"
RN_DIR="$(node -p "require('path').dirname(require.resolve('react-native/package.json', { paths: [process.argv[1]] }))" "$PKG")"
YOGA_ROOT="$RN_DIR/ReactCommon/yoga"

YOGA_ARCHIVE="$(bash "$CORE_DIR/build-yoga-host.sh")"
CACHE_DIR="$PKG/tests/dst/.cache/direct-core"
BIN="$CACHE_DIR/direct_core_vopr"
mkdir -p "$CACHE_DIR"

g++ -std=c++20 -O1 -g -pthread -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -I"$CORE_DIR" -I"$YOGA_ROOT" -I"$ANDROID_CPP" -I"$IOS_CORE" \
  "$HERE/direct_core_vopr.cpp" \
  "$CORE_DIR/DirectEngineCore.cpp" \
  "$IOS_CORE/ExpoSvelteID.cpp" \
  "$YOGA_ARCHIVE" \
  -o "$BIN"

# Run all production tests + chaos swarm under strict ASan + UBSan + LSan.
ASAN_OPTIONS=detect_leaks=1 "$BIN" "$@"
# Separately prove leak mutant #10 is caught deterministically.
ASAN_OPTIONS=detect_leaks=0 "$BIN" --mutant10

# Compile & run unified C++20 rules core VOPR (MotionGraph, GestureArena, ListAnchor, SwipeRow).
RULES_BIN="$CACHE_DIR/rules_core_vopr"
g++ -std=c++20 -O1 -g -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -I"$CORE_DIR" \
  "$HERE/rules_core_vopr.cpp" \
  -o "$RULES_BIN"
ASAN_OPTIONS=detect_leaks=1 "$RULES_BIN"

# Compile & run iOS CoreTextMetricsOracle + SimUIKitBackend VOPR (500-seed swarm + iOS Mutants #11-#18).
IOS_SIM_BIN="$CACHE_DIR/sim_uikit_vopr"
g++ -std=c++20 -O1 -g -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -I"$CORE_DIR" -I"$YOGA_ROOT" \
  "$HERE/sim_uikit_vopr.cpp" \
  "$CORE_DIR/DirectEngineCore.cpp" \
  "$YOGA_ARCHIVE" \
  -o "$IOS_SIM_BIN"
ASAN_OPTIONS=detect_leaks=1 "$IOS_SIM_BIN"
