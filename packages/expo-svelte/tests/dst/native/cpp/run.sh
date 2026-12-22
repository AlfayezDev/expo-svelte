#!/usr/bin/env bash
# Compiles and runs the Layer 3 Real C++20 ASan+UBSan VOPR against Direct Engine production C++ headers.
# Caches binary in tests/dst/.cache/.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../../.." && pwd)"
CORE_CPP="$PKG/native/svelte-core/core"
CORE_RULES="$CORE_CPP/rules"
CACHE_DIR="$PKG/tests/dst/.cache"
BIN="$CACHE_DIR/native-vopr-cpp"
mkdir -p "$CACHE_DIR"

INPUTS=(
  "$HERE/vopr_cpp.cpp"
  "$CORE_CPP/WireConstants.h"
  "$CORE_CPP/NavBinaryWire.h"
  "$CORE_RULES/SvelteScreensCore.h"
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
    -I"$CORE_CPP" -I"$CORE_RULES" \
    "$HERE/vopr_cpp.cpp" \
    -o "$BIN"
fi

exec "$BIN" "$@"
