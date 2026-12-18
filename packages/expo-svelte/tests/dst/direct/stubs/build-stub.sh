#!/usr/bin/env bash
# Compiles the minimal compile-only Android stub JAR into tests/dst/.cache/android-stub.jar
# so host JVM Kotlin DST never silently skips when an Android SDK platform JAR is absent.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "$HERE/../../../.." && pwd)"
CACHE_DIR="$PKG/tests/dst/.cache"
OUT_JAR="$CACHE_DIR/android-stub.jar"
CLASSES_DIR="$CACHE_DIR/android-stub-classes"
mkdir -p "$CACHE_DIR"

SRCS=(
  "$HERE/android/os/Bundle.java"
  "$HERE/android/content/pm/ApplicationInfo.java"
  "$HERE/android/content/pm/PackageManager.java"
  "$HERE/android/content/Context.java"
)

NEEDS_BUILD=0
if [ ! -f "$OUT_JAR" ]; then
  NEEDS_BUILD=1
else
  for f in "${SRCS[@]}"; do
    if [ "$f" -nt "$OUT_JAR" ]; then
      NEEDS_BUILD=1
      break
    fi
  done
fi

if [ "$NEEDS_BUILD" -eq 1 ]; then
  rm -rf "$CLASSES_DIR"
  mkdir -p "$CLASSES_DIR"
  javac -d "$CLASSES_DIR" "${SRCS[@]}"
  jar cf "$OUT_JAR" -C "$CLASSES_DIR" .
fi

echo "$OUT_JAR"
