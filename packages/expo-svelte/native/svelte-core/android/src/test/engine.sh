#!/usr/bin/env bash
# Host checks for Android Direct Engine Kotlin rules (no device, no Android SDK).
# C++20 core wire & rules parity (DirectEngineCore, CoreA11yWire, CoreStyleWire, NavBinaryWire,
# MotionGraphCore, GestureArenaCore, ListAnchorCore, SwipeRowCore) runs in `tests/dst/direct/run-core-cpp.sh`.
# Needs kotlinc and java; from any directory. CI: `deploy/scripts/run-ci.sh`.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

rn="$(node -p "require('path').dirname(require.resolve('react-native/package.json', { paths: [process.argv[1]] }))" "$here")"
eng="$here/../main/java/expo/modules/svelteengine"
views="$eng/views"
core="$here/../../../core"

# Accessibility live region & content description hot path.
kotlinc -nowarn "$eng/A11yWire.kt" "$eng/A11yRules.kt" "$eng/A11yLive.kt" \
  "$here/kotlin/expo/modules/svelteengine/A11yLiveCheck.kt" -include-runtime -d "$work/a11y-live-check.jar"
java -cp "$work/a11y-live-check.jar" expo.modules.svelteengine.A11yLiveCheckKt

# Text paint ellipsis & span parity.
kotlinc -nowarn "$eng/TextPaintRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/TextPaintRulesCheck.kt" -include-runtime -d "$work/text-paint-check.jar"
java -cp "$work/text-paint-check.jar" expo.modules.svelteengine.TextPaintRulesCheckKt \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/text/ReactTextView.java" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/text/ReactTextViewManager.kt" \
  "$eng/TextLayouts.kt"

# Header, sheet & stack chrome layout rules.
kotlinc -nowarn "$eng/ChromeRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ChromeRulesCheck.kt" -include-runtime -d "$work/chrome-check.jar"
java -cp "$work/chrome-check.jar" expo.modules.svelteengine.ChromeRulesCheckKt \
  "$views/EngineHeader.kt" "$views/EngineSheet.kt" "$views/EngineStack.kt"

# Causal transaction ordering & hold/release budget.
kotlinc -nowarn "$eng/TransactionOrder.kt" \
  "$here/kotlin/expo/modules/svelteengine/TransactionOrderCheck.kt" -include-runtime -d "$work/transaction-order-check.jar"
java -cp "$work/transaction-order-check.jar" expo.modules.svelteengine.TransactionOrderCheckKt "$eng/MountingManager.kt"

# View capture rules & tmpfile sweep.
kotlinc -nowarn "$eng/CaptureRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/CaptureCheck.kt" -include-runtime -d "$work/capture-check.jar"
java -cp "$work/capture-check.jar" expo.modules.svelteengine.CaptureCheckKt

kotlinc -nowarn "$eng/CaptureFiles.kt" \
  "$here/kotlin/expo/modules/svelteengine/CaptureFilesCheck.kt" -include-runtime -d "$work/capture-files-check.jar"
java -cp "$work/capture-files-check.jar" expo.modules.svelteengine.CaptureFilesCheckKt

# Scroll viewport clip, elevation draw order, zIndex stacking, insets, system bars.
kotlinc -nowarn "$eng/ClipRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ClipRulesCheck.kt" -include-runtime -d "$work/clip-check.jar"
java -cp "$work/clip-check.jar" expo.modules.svelteengine.ClipRulesCheckKt "$views"

kotlinc -nowarn "$here/kotlin/expo/modules/svelteengine/DrawOrderCheck.kt" -include-runtime -d "$work/draw-order-check.jar"
java -cp "$work/draw-order-check.jar" expo.modules.svelteengine.DrawOrderCheckKt \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/view/ReactViewGroup.kt" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/view/CanvasUtil.kt" \
  "$views/EngineView.kt" "$views/CanvasZ.kt"

kotlinc -nowarn "$eng/StackRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/StackRulesCheck.kt" -include-runtime -d "$work/stack-rules-check.jar"
java -cp "$work/stack-rules-check.jar" expo.modules.svelteengine.StackRulesCheckKt "$views/EngineView.kt"

kotlinc -nowarn "$eng/InsetRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/InsetRulesCheck.kt" -include-runtime -d "$work/inset-rules-check.jar"
java -cp "$work/inset-rules-check.jar" expo.modules.svelteengine.InsetRulesCheckKt \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/uimanager/PixelUtil.kt" \
  "$eng/Insets.kt" "$views"

kotlinc -nowarn "$eng/SystemBarsRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/SystemBarsRulesCheck.kt" -include-runtime -d "$work/system-bars-check.jar"
java -cp "$work/system-bars-check.jar" expo.modules.svelteengine.SystemBarsRulesCheckKt

# Nested Text fragment hit-testing & DirectEngineCore tripwires.
kotlinc -nowarn "$eng/TextHitRules.kt" "$eng/TextTransform.kt" \
  "$here/kotlin/expo/modules/svelteengine/TextHitRulesCheck.kt" -include-runtime -d "$work/text-hit-check.jar"
java -cp "$work/text-hit-check.jar" expo.modules.svelteengine.TextHitRulesCheckKt "$here/../main" "$core"

# UI-thread visual deltas, ScrollDrive, EngineAnimator/FLIP, StartupChrome, SheetVelocity,
# ViewportHold, EngineImage LRU, EngineSwipeRow, EngineList, MotionGraph, and EngineGestureHost DST suites.
kotlinc -nowarn "$eng/AnimatedWire.kt" "$eng/InteractiveVisualRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/InteractiveVisualRulesCheck.kt" -include-runtime -d "$work/interactive-visual-check.jar"
java -cp "$work/interactive-visual-check.jar" expo.modules.svelteengine.InteractiveVisualRulesCheckKt "$eng"

kotlinc -nowarn "$eng/ScrollRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ScrollRulesCheck.kt" -include-runtime -d "$work/scroll-rules-check.jar"
java -cp "$work/scroll-rules-check.jar" expo.modules.svelteengine.ScrollRulesCheckKt "$eng"

kotlinc -nowarn "$eng/ScrollRules.kt" "$eng/AnimRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/AnimRulesCheck.kt" -include-runtime -d "$work/anim-rules-check.jar"
java -cp "$work/anim-rules-check.jar" expo.modules.svelteengine.AnimRulesCheckKt "$eng"

kotlinc -nowarn "$eng/StartupChromeRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/StartupChromeRulesCheck.kt" -include-runtime -d "$work/startup-chrome-check.jar"
java -cp "$work/startup-chrome-check.jar" expo.modules.svelteengine.StartupChromeRulesCheckKt "$eng"

kotlinc -nowarn "$eng/SheetVelocity.kt" \
  "$here/kotlin/expo/modules/svelteengine/SheetVelocityCheck.kt" -include-runtime -d "$work/sheet-velocity-check.jar"
java -cp "$work/sheet-velocity-check.jar" expo.modules.svelteengine.SheetVelocityCheckKt "$views/EngineSheet.kt"

kotlinc -nowarn "$eng/ViewportHoldRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ViewportHoldRulesCheck.kt" -include-runtime -d "$work/viewport-hold-check.jar"
java -cp "$work/viewport-hold-check.jar" expo.modules.svelteengine.ViewportHoldRulesCheckKt "$eng"

kotlinc -nowarn "$eng/ImageCacheRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ImageCacheRulesCheck.kt" -include-runtime -d "$work/image-cache-check.jar"
java -cp "$work/image-cache-check.jar" expo.modules.svelteengine.ImageCacheRulesCheckKt "$eng"

kotlinc -nowarn "$eng/SwipeRowRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/SwipeRowRulesCheck.kt" -include-runtime -d "$work/swipe-row-check.jar"
java -cp "$work/swipe-row-check.jar" expo.modules.svelteengine.SwipeRowRulesCheckKt "$eng"

kotlinc -nowarn "$eng/ListAnchorRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ListAnchorRulesCheck.kt" -include-runtime -d "$work/list-anchor-check.jar"
java -cp "$work/list-anchor-check.jar" expo.modules.svelteengine.ListAnchorRulesCheckKt "$eng"

kotlinc -nowarn "$eng/MotionGraphRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/MotionGraphRulesCheck.kt" -include-runtime -d "$work/motion-graph-check.jar"
java -cp "$work/motion-graph-check.jar" expo.modules.svelteengine.MotionGraphRulesCheckKt "$eng"

kotlinc -nowarn "$eng/GestureArenaRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/GestureArenaRulesCheck.kt" -include-runtime -d "$work/gesture-arena-check.jar"
java -cp "$work/gesture-arena-check.jar" expo.modules.svelteengine.GestureArenaRulesCheckKt "$eng"
