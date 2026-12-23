#!/usr/bin/env bash
# Compiles and runs the Layer 3 Real C++20 ASan+UBSan VOPR Fuzzer directly against
# shared C++20 Direct Engine headers (`core/rules/*.h`, `core/NavBinaryWire.h`, `core/CoreStyleWire.h`, `core/CoreA11yWire.h`).
# Caches binary in tests/dst/.cache/.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../../.." && pwd)"
CORE_DIR="$PKG/native/svelte-core/core"
CACHE_DIR="$PKG/tests/dst/.cache"
BIN="$CACHE_DIR/native-vopr-cpp"
mkdir -p "$CACHE_DIR"

INPUTS=(
  "$HERE/vopr_cpp.cpp"
  "$CORE_DIR/WireConstants.h"
  "$CORE_DIR/rules/MotionGraphCore.h"
  "$CORE_DIR/rules/SvelteScreensCore.h"
  "$CORE_DIR/NavBinaryWire.h"
  "$CORE_DIR/CoreStyleWire.h"
  "$CORE_DIR/CoreA11yWire.h"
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
  g++ -std=c++20 -O1 -Wall -Wextra -Werror -fsanitize=address,undefined \
    -I"$CORE_DIR" \
    "$HERE/vopr_cpp.cpp" \
    -o "$BIN"
fi

exec "$BIN" "$@"
