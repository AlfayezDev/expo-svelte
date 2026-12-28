#!/usr/bin/env bash
# Compiles the 19 standalone Yoga C++20 sources (from installed react-native/ReactCommon/yoga)
# into a private static archive with hidden visibility + ASan/UBSan for Linux host DST.
# Zero React Native Fabric, Folly, JSI, or JNI headers are included.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../.." && pwd)"
RN_DIR="$(node -p "require('path').dirname(require.resolve('react-native/package.json', { paths: [process.argv[1]] }))" "$PKG")"
YOGA_ROOT="$RN_DIR/ReactCommon/yoga"
MODE="${1:-asan}"
if [ "$MODE" = "--tsan" ]; then
  DEFAULT_CXX="g++"
  DEFAULT_SAN="-fsanitize=thread"
  CACHE_DIR="$PKG/tests/dst/.cache/yoga-tsan"
  ARCHIVE="$CACHE_DIR/libyoga_tsan.a"
elif [ "$MODE" = "--clang-ubsan" ]; then
  DEFAULT_CXX="clang++"
  # Yoga upstream `CalculateLayout.cpp:1609` divides `0.0f / itemsInFlow.size()` on empty `SpaceAround` containers;
  # enable `float-cast-overflow` strictly on Yoga while core TUs also enable `float-divide-by-zero`.
  DEFAULT_SAN="-fsanitize=address,undefined,float-cast-overflow -fno-sanitize-recover=all"
  CACHE_DIR="$PKG/tests/dst/.cache/yoga-clang-ubsan"
  ARCHIVE="$CACHE_DIR/libyoga_clang_ubsan.a"
else
  DEFAULT_CXX="g++"
  DEFAULT_SAN="-fsanitize=address,undefined"
  CACHE_DIR="$PKG/tests/dst/.cache/yoga-asan"
  ARCHIVE="$CACHE_DIR/libyoga_asan.a"
fi
CXX="${CXX:-$DEFAULT_CXX}"
SAN_FLAGS="${SAN_FLAGS:-$DEFAULT_SAN}"
mkdir -p "$CACHE_DIR/obj"
FLAGS_STAMP="$CACHE_DIR/.build-flags"
WANT_STAMP="$CXX | $SAN_FLAGS"

YOGA_SRCS=(
  "$YOGA_ROOT/yoga/YGConfig.cpp"
  "$YOGA_ROOT/yoga/YGEnums.cpp"
  "$YOGA_ROOT/yoga/YGNode.cpp"
  "$YOGA_ROOT/yoga/YGNodeLayout.cpp"
  "$YOGA_ROOT/yoga/YGNodeStyle.cpp"
  "$YOGA_ROOT/yoga/YGPixelGrid.cpp"
  "$YOGA_ROOT/yoga/YGValue.cpp"
  "$YOGA_ROOT/yoga/algorithm/AbsoluteLayout.cpp"
  "$YOGA_ROOT/yoga/algorithm/Baseline.cpp"
  "$YOGA_ROOT/yoga/algorithm/Cache.cpp"
  "$YOGA_ROOT/yoga/algorithm/CalculateLayout.cpp"
  "$YOGA_ROOT/yoga/algorithm/FlexLine.cpp"
  "$YOGA_ROOT/yoga/algorithm/PixelGrid.cpp"
  "$YOGA_ROOT/yoga/config/Config.cpp"
  "$YOGA_ROOT/yoga/debug/AssertFatal.cpp"
  "$YOGA_ROOT/yoga/debug/Log.cpp"
  "$YOGA_ROOT/yoga/event/event.cpp"
  "$YOGA_ROOT/yoga/node/LayoutResults.cpp"
  "$YOGA_ROOT/yoga/node/Node.cpp"
)

NEEDS_BUILD=0
FORCE_OBJS=0
if [ ! -f "$ARCHIVE" ] || [ ! -f "$FLAGS_STAMP" ] || [ "$(cat "$FLAGS_STAMP")" != "$WANT_STAMP" ]; then
  NEEDS_BUILD=1
  FORCE_OBJS=1
else
  for src in "${YOGA_SRCS[@]}"; do
    if [ "$src" -nt "$ARCHIVE" ]; then
      NEEDS_BUILD=1
      break
    fi
  done
fi

if [ "$NEEDS_BUILD" -eq 1 ]; then
  OBJS=()
  for src in "${YOGA_SRCS[@]}"; do
    rel="${src#"$YOGA_ROOT/"}"
    obj="$CACHE_DIR/obj/${rel//\//_}.o"
    OBJS+=("$obj")
    if [ "$FORCE_OBJS" -eq 1 ] || [ ! -f "$obj" ] || [ "$src" -nt "$obj" ]; then
      "$CXX" -std=c++20 -O1 -g -fPIC -fvisibility=hidden -fvisibility-inlines-hidden \
        $SAN_FLAGS \
        -I"$YOGA_ROOT" \
        -c "$src" -o "$obj" &
    fi
  done
  wait
  rm -f "$ARCHIVE"
  ar rcs "$ARCHIVE" "${OBJS[@]}"
  printf '%s' "$WANT_STAMP" > "$FLAGS_STAMP"
fi

echo "$ARCHIVE"
