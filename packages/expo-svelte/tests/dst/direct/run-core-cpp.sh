#!/usr/bin/env bash
# Compiles and runs the Phase 1 C++20 DirectEngineCore + Standalone Yoga ASan+UBSan+LSan verification suite:
#   - All 19 view kinds + wire & topology checks
#   - 600-spec 3-way NavBinaryWire <-> PropsEncoderNavRecords.h <-> iOS ExpoSvelteID.cpp differential parity
#   - 125+ multi-DPR / RTL / Text / Input / Modal / Switch / Spinner / Image / Scroll / Atom layout parity cases
#   - 100,000-op generational NodeArena chaos swarm (2x bit-exact digest, delayed reclaim, 0 Yoga leaks)
#   - 4/4 C++ core anti-theatre mutation proofs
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

g++ -std=c++20 -O1 -g -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -I"$CORE_DIR" -I"$YOGA_ROOT" -I"$ANDROID_CPP" -I"$IOS_CORE" \
  "$HERE/direct_core_vopr.cpp" \
  "$CORE_DIR/DirectEngineCore.cpp" \
  "$CORE_DIR/DirectCoreCAPI.cpp" \
  "$IOS_CORE/ExpoSvelteID.cpp" \
  "$YOGA_ARCHIVE" \
  -o "$BIN"

# Run all production tests + 100k-op chaos swarm under strict ASan + UBSan + LSan (0 leaked bytes!).
ASAN_OPTIONS=detect_leaks=1 "$BIN" "$@"
# Separately prove leak mutant #10 is caught deterministically.
ASAN_OPTIONS=detect_leaks=0 "$BIN" --mutant10
