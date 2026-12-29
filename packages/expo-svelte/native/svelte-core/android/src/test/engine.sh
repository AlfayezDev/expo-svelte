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

# Header, sheet & stack chrome layout rules + landscape cutout/IME (#204).
kotlinc -nowarn "$eng/ChromeRules.kt" "$eng/InputRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ChromeRulesCheck.kt" -include-runtime -d "$work/chrome-check.jar"
java -cp "$work/chrome-check.jar" expo.modules.svelteengine.ChromeRulesCheckKt \
  "$views/EngineHeader.kt" "$views/EngineSheet.kt" "$views/EngineStack.kt" "$views/EngineInput.kt"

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

# StartupChrome, SheetVelocity, and EngineImage LRU DST suites.
# (MotionGraphCore, KeyframeTrack, FLIP, ScrollSticky/Hide/Threshold, SwipeRowCore,
# ListAnchorCore, GestureArenaCore, and RulesJniPack run in C++20 `tests/dst/direct/run-core-cpp.sh`.)
kotlinc -nowarn "$eng/StartupChromeRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/StartupChromeRulesCheck.kt" -include-runtime -d "$work/startup-chrome-check.jar"
java -cp "$work/startup-chrome-check.jar" expo.modules.svelteengine.StartupChromeRulesCheckKt "$eng"

kotlinc -nowarn "$eng/SheetVelocity.kt" \
  "$here/kotlin/expo/modules/svelteengine/SheetVelocityCheck.kt" -include-runtime -d "$work/sheet-velocity-check.jar"
java -cp "$work/sheet-velocity-check.jar" expo.modules.svelteengine.SheetVelocityCheckKt "$views/EngineSheet.kt"

kotlinc -nowarn "$eng/ImageCacheRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ImageCacheRulesCheck.kt" -include-runtime -d "$work/image-cache-check.jar"
java -cp "$work/image-cache-check.jar" expo.modules.svelteengine.ImageCacheRulesCheckKt "$eng"

# R8 keepnames + Inspect.ownText (#177), EngineStack occlusion (#181), toolbar center 48dp targets (#185), StackRules Wave 2 + TransitionRules + InputRules composing-span + closed-loop back/modal/sheet/layer DST.
kotlinc -nowarn "$eng/StackRules.kt" "$eng/TransitionRules.kt" "$eng/InputRules.kt" "$views/ModalLayout.kt" "$here/kotlin/expo/modules/svelteengine/InspectAndStackCheck.kt" -include-runtime -d "$work/inspect-stack-check.jar"
java -cp "$work/inspect-stack-check.jar" expo.modules.svelteengine.InspectAndStackCheckKt "$here/../.."

# Gesture arena parity, 2-step pinch slop, simultaneous pan/rotation (#176).
kotlinc -nowarn "$here/kotlin/expo/modules/svelteengine/GestureHostRulesCheck.kt" -include-runtime -d "$work/gesture-host-check.jar"
java -cp "$work/gesture-host-check.jar" expo.modules.svelteengine.GestureHostRulesCheckKt "$eng"
