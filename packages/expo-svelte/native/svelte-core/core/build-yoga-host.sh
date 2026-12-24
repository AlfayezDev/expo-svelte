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
  SAN_FLAGS="-fsanitize=thread"
  CACHE_DIR="$PKG/tests/dst/.cache/yoga-tsan"
  ARCHIVE="$CACHE_DIR/libyoga_tsan.a"
else
  SAN_FLAGS="-fsanitize=address,undefined"
  CACHE_DIR="$PKG/tests/dst/.cache/yoga-asan"
  ARCHIVE="$CACHE_DIR/libyoga_asan.a"
fi
mkdir -p "$CACHE_DIR/obj"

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
if [ ! -f "$ARCHIVE" ]; then
  NEEDS_BUILD=1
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
    if [ ! -f "$obj" ] || [ "$src" -nt "$obj" ]; then
      g++ -std=c++20 -O1 -g -fPIC -fvisibility=hidden -fvisibility-inlines-hidden \
        $SAN_FLAGS \
        -I"$YOGA_ROOT" \
        -c "$src" -o "$obj" &
    fi
  done
  wait
  rm -f "$ARCHIVE"
  ar rcs "$ARCHIVE" "${OBJS[@]}"
fi

echo "$ARCHIVE"
