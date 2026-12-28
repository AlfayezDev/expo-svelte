#!/usr/bin/env bash
# Compiles and runs the C++20 DirectEngineCore + Standalone Yoga ASan+UBSan+LSan verification suite.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../.." && pwd)"
CORE_DIR="$PKG/native/svelte-core/core"
RN_DIR="$(node -p "require('path').dirname(require.resolve('react-native/package.json', { paths: [process.argv[1]] }))" "$PKG")"
YOGA_ROOT="$RN_DIR/ReactCommon/yoga"

YOGA_ARCHIVE="$(bash "$CORE_DIR/build-yoga-host.sh")"
CACHE_DIR="$PKG/tests/dst/.cache/direct-core"
BIN="$CACHE_DIR/direct_core_vopr"
mkdir -p "$CACHE_DIR"

g++ -std=c++20 -O1 -g -pthread -Wall -Wextra -Werror \
  -fsanitize=address,undefined \
  -I"$CORE_DIR" -I"$YOGA_ROOT" \
  "$HERE/direct_core_vopr.cpp" \
  "$CORE_DIR/DirectEngineCore.cpp" \
  "$CORE_DIR/CoreProps.cpp" \
  "$CORE_DIR/CoreLayout.cpp" \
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

# Compile & run real ThreadSanitizer (`-fsanitize=thread`) concurrency check (scroll/list/motion telemetry).
YOGA_TSAN_ARCHIVE="$(bash "$CORE_DIR/build-yoga-host.sh" --tsan)"
TSAN_BIN="$CACHE_DIR/direct_core_tsan"
g++ -std=c++20 -O1 -g -pthread -Wall -Wextra -Werror \
  -fsanitize=thread \
  -I"$CORE_DIR" -I"$YOGA_ROOT" \
  "$HERE/direct_core_vopr.cpp" \
  "$CORE_DIR/DirectEngineCore.cpp" \
  "$CORE_DIR/CoreProps.cpp" \
  "$CORE_DIR/CoreLayout.cpp" \
  "$YOGA_TSAN_ARCHIVE" \
  -o "$TSAN_BIN"
"$TSAN_BIN" --tsan

# #205 item 7: GCC -O2 -Wstringop-overflow=2 -Werror compile + run check (including collectDirtyTextWrites & collectTagTextWrites).
RULES_O2_BIN="$CACHE_DIR/rules_core_gcc_o2"
g++ -std=c++20 -O2 -Wall -Wextra -Wstringop-overflow=2 -Werror \
  -fsanitize=address,undefined \
  -I"$CORE_DIR" \
  "$HERE/rules_core_vopr.cpp" \
  -o "$RULES_O2_BIN"
ASAN_OPTIONS=detect_leaks=1 "$RULES_O2_BIN"
echo "PASS  gcc:o2-stringop-overflow (#205 item 7 MotionGraphCore -O2 -Wstringop-overflow=2 -Werror clean)"

# Negative check: unguarded uint8_t len + 1 memcpy exceeding char[96] fails GCC -O2 -Wstringop-overflow=2 -Werror.
if g++ -std=c++20 -O2 -Wall -Wextra -Wstringop-overflow=2 -Werror -fsanitize=address,undefined -x c++ - -c -o /dev/null <<'EOF' 2>/dev/null
#include <cstdint>
#include <cstring>
struct Dst { char utf8[96]; };
uint8_t externFmt(float v, char out[96]);
void unguardedCopy(float v, Dst &dst) {
  char buf[96]{};
  uint8_t len = externFmt(v, buf) | 0x80u;
  std::memcpy(dst.utf8, buf, static_cast<size_t>(len) + 1u);
}
EOF
then
  echo "FAIL: unguarded stringop-overflow negative check unexpectedly compiled"
  exit 1
fi
echo "PASS  gcc:o2-stringop-overflow-mutant (#205 item 7 unguarded memcpy rejected by -Wstringop-overflow=2 -Werror)"

# #199: Clang strict float-UBSan (`float-cast-overflow,float-divide-by-zero`) + ASan + LSan hostile-float fuzzer.
YOGA_CLANG_ARCHIVE="$(bash "$CORE_DIR/build-yoga-host.sh" --clang-ubsan)"
CLANG_SAN="-fsanitize=address,undefined,float-cast-overflow,float-divide-by-zero -fno-sanitize-recover=all"
CLANG_DIRECT_BIN="$CACHE_DIR/direct_core_clang_ubsan"
clang++ -std=c++20 -O1 -g -pthread -Wall -Wextra -Werror \
  $CLANG_SAN \
  -I"$CORE_DIR" -I"$YOGA_ROOT" \
  "$HERE/direct_core_vopr.cpp" \
  "$CORE_DIR/DirectEngineCore.cpp" \
  "$CORE_DIR/CoreProps.cpp" \
  "$CORE_DIR/CoreLayout.cpp" \
  "$YOGA_CLANG_ARCHIVE" \
  -o "$CLANG_DIRECT_BIN"
ASAN_OPTIONS=detect_leaks=1 "$CLANG_DIRECT_BIN" "$@"

CLANG_RULES_BIN="$CACHE_DIR/rules_core_clang_ubsan"
clang++ -std=c++20 -O1 -g -Wall -Wextra -Werror \
  $CLANG_SAN \
  -I"$CORE_DIR" \
  "$HERE/rules_core_vopr.cpp" \
  -o "$CLANG_RULES_BIN"
ASAN_OPTIONS=detect_leaks=1 "$CLANG_RULES_BIN"

# Failing negative/mutation proofs (--mutant-float): unguarded NaN/+Inf/1e30f ingress MUST fail deterministically.
if ASAN_OPTIONS=detect_leaks=0 "$CLANG_DIRECT_BIN" --mutant-float >/dev/null 2>&1; then
  echo "FAIL: direct_core_clang_ubsan --mutant-float unexpectedly passed"
  exit 1
fi
echo "PASS  clang:mutant-float-direct (unguarded NaN/+Inf/1e30f ingress caught deterministically)"

if ASAN_OPTIONS=detect_leaks=0 "$CLANG_RULES_BIN" --mutant-float >/dev/null 2>&1; then
  echo "FAIL: rules_core_clang_ubsan --mutant-float unexpectedly passed"
  exit 1
fi
echo "PASS  clang:mutant-float-rules (unguarded step(NaN) ingress caught deterministically)"
