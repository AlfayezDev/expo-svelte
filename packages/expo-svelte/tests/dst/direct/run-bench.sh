#!/usr/bin/env bash
# Compiles and runs the Phase 5 SC6 tail-first microbenchmark (`direct_bench.cpp`) with `-O2`.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../.." && pwd)"
CORE_CPP="$PKG/native/svelte-core/core"
RN_DIR="$(node -p "require('path').dirname(require.resolve('react-native/package.json', { paths: [process.argv[1]] }))" "$PKG")"
YOGA_ROOT="$RN_DIR/ReactCommon/yoga"

OUT_DIR="$PKG/tests/dst/.cache/direct-bench"
mkdir -p "$OUT_DIR"

YOGA_LIB="$OUT_DIR/libyoga_o2.a"
if [ ! -f "$YOGA_LIB" ]; then
  OBJS=()
  while IFS= read -r src; do
    obj="$OUT_DIR/$(basename "$src" .cpp)_$(printf '%s' "$src" | md5sum | cut -c1-6).o"
    g++ -std=c++20 -O2 -fexceptions -fvisibility=hidden -fvisibility-inlines-hidden -I"$YOGA_ROOT" -c "$src" -o "$obj"
    OBJS+=("$obj")
  done < <(find "$YOGA_ROOT/yoga" -name '*.cpp' | sort)
  ar rcs "$YOGA_LIB" "${OBJS[@]}"
fi

BIN="$OUT_DIR/direct_bench"
g++ -std=c++20 -O2 -Wall -Wextra -Werror \
  -I"$CORE_CPP" -I"$YOGA_ROOT" \
  "$HERE/direct_bench.cpp" \
  "$CORE_CPP/DirectEngineCore.cpp" \
  "$YOGA_LIB" \
  -o "$BIN"

"$BIN"
