#!/usr/bin/env bash
# Host checks of the typed animated path (SPEC.md, "Animated write path"): the C++ encoder against Reanimated-shaped
# command streams, then the Kotlin decoder against the buffers the C++ test verified; and the foreign-view ownership
# rules (SPEC.md, "Foreign views"); what the view-shot capture decides before it draws (CaptureRules); the pointer-events mapping and
# the ids react-native-gesture-handler reads from an engine view, and who may claim a touch (SPEC.md, "Gestures"); the accessibility records,
# C++ encoder against the Kotlin decoder, and the Kotlin tables against React Native's own sources (SPEC.md, "Accessibility props"); the box style records and rules (SPEC.md, "Box styles"). No device, no Android SDK.
# Needs g++ (C++20), kotlinc and java; from any directory. CI: the unit job (qa/ci/host-tools.sh installs the pinned kotlinc). Usage: src/test/engine.sh (or src/test/run.sh for all the host checks)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# React Native's own `componentNameByReactViewName` (a pure function of std::string) is compiled in: the delegate registers foreign names through it.
rn="$(cd "$here" && node -p "require('path').dirname(require.resolve('react-native/package.json', { paths: [process.cwd()] }))")"
g++ -std=c++20 -O1 -Wall -Wextra -Werror -fsanitize=address,undefined -I"$rn/ReactCommon" "$here/cpp/ForeignSplitTest.cpp" "$rn/ReactCommon/react/renderer/componentregistry/componentNameByReactViewName.cpp" -o "$work/foreign-test"
"$work/foreign-test"

g++ -std=c++20 -O1 -Wall -Wextra -Werror -fsanitize=address,undefined "$here/cpp/AnimatedWireTest.cpp" -o "$work/wire-test"
"$work/wire-test" "$work/fixture.tsv"

# The accessibility records: React Native's plain structs (AccessibilityPrimitives.h) are the only header the encoder includes.
rn="$(node -p "require('path').dirname(require.resolve('react-native/package.json', { paths: [process.argv[1]] }))" "$here")"
g++ -std=c++20 -O1 -Wall -Wextra -Werror -fsanitize=address,undefined -I"$rn/ReactCommon" "$here/cpp/A11yWireTest.cpp" -o "$work/a11y-wire-test"
"$work/a11y-wire-test" "$work/a11y.tsv"

kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/A11yWire.kt" \
  "$here/../main/java/expo/modules/svelteengine/A11yRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/A11yRulesCheck.kt" -include-runtime -d "$work/a11y-check.jar"
java -cp "$work/a11y-check.jar" expo.modules.svelteengine.A11yRulesCheckKt "$work/a11y.tsv" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/uimanager/ReactAccessibilityDelegate.kt" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/uimanager/BaseViewManager.java" \
  "$rn/ReactCommon/react/renderer/components/view/AccessibilityPrimitives.h"

# What the accessibility hot path decides without asking Android: when a content description is built again, what an EngineText has told the live regions, the answer read once per frame.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/A11yWire.kt" \
  "$here/../main/java/expo/modules/svelteengine/A11yRules.kt" \
  "$here/../main/java/expo/modules/svelteengine/A11yLive.kt" \
  "$here/kotlin/expo/modules/svelteengine/A11yLiveCheck.kt" -include-runtime -d "$work/a11y-live-check.jar"
java -cp "$work/a11y-live-check.jar" expo.modules.svelteengine.A11yLiveCheckKt

# The box style records: box shadows, the colour of each border side and the border style, the transform origin (SPEC.md, "Box styles"). The C++ encoder, then the Kotlin decoder
# on the buffers it verified, the decisions of StyleRules, what they assume of React Native's own sources (the layers' order, the edges and corners it reads in each direction) and
# the calls the engine's sources make.
g++ -std=c++20 -O1 -Wall -Wextra -Werror -fsanitize=address,undefined "$here/cpp/StyleWireTest.cpp" -o "$work/style-wire-test"
"$work/style-wire-test" "$work/style.tsv"
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/StyleWire.kt" \
  "$here/../main/java/expo/modules/svelteengine/BoxGeometry.kt" \
  "$here/../main/java/expo/modules/svelteengine/StyleRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/StyleRulesCheck.kt" -include-runtime -d "$work/style-check.jar"
java -cp "$work/style-check.jar" expo.modules.svelteengine.StyleRulesCheckKt "$work/style.tsv" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/uimanager" \
  "$rn/ReactCommon/react/renderer/components/view/BaseViewProps.cpp" \
  "$here/../main"

# The code record 44 carries for autoCorrect, from a commit's raw props (create, change, unrelated update, removal).
g++ -std=c++20 -O1 -Wall -Wextra -Werror -fsanitize=address,undefined "$here/cpp/AutoCorrectCodeTest.cpp" -o "$work/autocorrect-test"
"$work/autocorrect-test"

# The text input's autoCorrect tri-state, against React Native's own setAutoCorrect; showSoftInputOnFocus, selection, and the autofill hints against React Native's table;
# onContentSizeChange and onScroll: when a view watches, when a watcher sends, and the events against React Native's watchers.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/InputRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/InputRulesCheck.kt" -include-runtime -d "$work/input-rules-check.jar"
java -cp "$work/input-rules-check.jar" expo.modules.svelteengine.InputRulesCheckKt \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/textinput/ReactTextInputManager.kt" \
  "$here/../main/java/expo/modules/svelteengine/views/EngineInput.kt" \
  "$here/../main/cpp/AutoCorrectCode.h" \
  "$here/../main/java/expo/modules/svelteengine/InputAutofill.kt" \
  "$here/../main/cpp/PropsEncoderViews.cpp" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/textinput/ReactTextContentSizeWatcher.kt" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/textinput/ReactTextScrollWatcher.kt" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/scroll/ScrollEvent.kt" \
  "$here/../main/cpp/InputEvents.cpp" \
  "$here/../main/java/expo/modules/svelteengine/ViewEvents.kt" \
  "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}/platforms/android-36/android.jar" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/textinput/ReactEditText.kt" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/text/TextAttributes.kt" \
  "$rn/ReactAndroid/src/main/jni/react/jni/ScrollEventHelper.cpp"

# Which paint a text is laid out with: a text that can end in an ellipsis keeps its font in spans and the view's paint under it, as React Native's ReactTextView has it.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/TextPaintRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/TextPaintRulesCheck.kt" -include-runtime -d "$work/text-paint-check.jar"
java -cp "$work/text-paint-check.jar" expo.modules.svelteengine.TextPaintRulesCheckKt \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/text/ReactTextView.java" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/text/ReactTextViewManager.kt" \
  "$here/../main/java/expo/modules/svelteengine/TextLayouts.kt"

# What a header and a sheet decide from measurements that are not there yet (the first layout of a screen runs detached): the bar's offset, when a header lays out
# again, when a layout puts a sheet at its rest. The sources of EngineHeader, EngineSheet and EngineStack are read for the calls that use them.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/ChromeRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ChromeRulesCheck.kt" -include-runtime -d "$work/chrome-check.jar"
java -cp "$work/chrome-check.jar" expo.modules.svelteengine.ChromeRulesCheckKt "$here/../main/java/expo/modules/svelteengine/views/EngineHeader.kt" \
  "$here/../main/java/expo/modules/svelteengine/views/EngineSheet.kt" "$here/../main/java/expo/modules/svelteengine/views/EngineStack.kt"

# The transitions between two screens of a stack (SPEC.md, "Navigation"): the default's fade-through, every motion of the table against react-native-screens'
# values, the movement and android_activity's fades against the framework's own files when an Android SDK is there, how the two screens move and fade together
# (a pop that takes over a push before the new screen has faded in brings the screen below back from where the push left it), the strip each one uncovers. The
# sources of EngineScreen and EngineStack are read for the calls that pick the motion and keep the state right when it is cut short.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/TransitionRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/TransitionRulesCheck.kt" -include-runtime -d "$work/transition-check.jar"
java -cp "$work/transition-check.jar" expo.modules.svelteengine.TransitionRulesCheckKt "$here/../main/java/expo/modules/svelteengine/views/EngineScreen.kt" \
  "$here/../main/java/expo/modules/svelteengine/views/EngineStack.kt" "$here/../main/cpp/PropsEncoderNavRecords.h" \
  "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}/platforms/android-36/data/res"

# The order the engine applies Fabric's transactions in (SPEC.md, "Transaction order"): the main thread, asked to apply a transaction, applies the ones the JavaScript
# thread pulled before it first; a message of the main looper applies one, and the one a release posts applies what was held, within a time budget; MountingManager's source is
# read for the one call that applies a batch.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/TransactionOrder.kt" \
  "$here/kotlin/expo/modules/svelteengine/TransactionOrderCheck.kt" -include-runtime -d "$work/transaction-order-check.jar"
java -cp "$work/transaction-order-check.jar" expo.modules.svelteengine.TransactionOrderCheckKt "$here/../main/java/expo/modules/svelteengine/MountingManager.kt"

kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/AnimatedWire.kt" \
  "$here/kotlin/expo/modules/svelteengine/AnimatedWireCheck.kt" -include-runtime -d "$work/check.jar"
java -cp "$work/check.jar" expo.modules.svelteengine.AnimatedWireCheckKt "$work/fixture.tsv"

kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/CaptureRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/CaptureCheck.kt" -include-runtime -d "$work/capture-check.jar"
java -cp "$work/capture-check.jar" expo.modules.svelteengine.CaptureCheckKt

kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/CaptureFiles.kt" \
  "$here/kotlin/expo/modules/svelteengine/CaptureFilesCheck.kt" -include-runtime -d "$work/capture-files-check.jar"
java -cp "$work/capture-files-check.jar" expo.modules.svelteengine.CaptureFilesCheckKt

# RNGH's own Pan source: the distance rule the edge swipe and the sheet's drag are tied to is read from it, not copied.
# The library's copy (vendor/react-native-gesture-handler), which apps link; an installed one only outside the repository's layout.
rngh="$here/../../../../../vendor/react-native-gesture-handler"
[ -d "$rngh/android" ] || rngh="$(node -p "require('path').dirname(require.resolve('react-native-gesture-handler/package.json', { paths: [process.argv[1]] }))" "$here")"
views="$here/../main/java/expo/modules/svelteengine/views"
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/GestureRules.kt" \
  "$here/../main/java/expo/modules/svelteengine/ClaimRules.kt" \
  "$here/../main/java/expo/modules/svelteengine/LabSwitches.kt" \
  "$here/kotlin/com/facebook/react/uimanager/PointerEvents.kt" \
  "$here/kotlin/expo/modules/svelteengine/GestureRulesCheck.kt" -include-runtime -d "$work/rules.jar"
java -cp "$work/rules.jar" expo.modules.svelteengine.GestureRulesCheckKt "$views/HitTest.kt" "$views/EngineRoot.kt" "$views/EngineStack.kt" "$views/EngineSheet.kt" \
  "$rngh/android/src/main/java/com/swmansion/gesturehandler/core/PanGestureHandler.kt" "$here/../main/java/expo/modules/svelteengine/SvelteEngineModule.kt"

# Which foreign views pass a touch on to JavaScript (SPEC.md, "Foreign views"): the rule on its inputs, and the sources of HitTest and EngineForeign for what feeds it and what it decides.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/ForeignTouchRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ForeignTouchRulesCheck.kt" -include-runtime -d "$work/foreign-touch-check.jar"
java -cp "$work/foreign-touch-check.jar" expo.modules.svelteengine.ForeignTouchRulesCheckKt "$views/HitTest.kt" "$views/EngineForeign.kt"

# What clips a scroll view's content to its viewport (SPEC.md, "Scroll viewport clip"): the rectangle from the view's bounds, border and scroll offset, and the sources of
# the engine's scroll views read for the clip they apply around their children's draw.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/ClipRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ClipRulesCheck.kt" -include-runtime -d "$work/clip-check.jar"
java -cp "$work/clip-check.jar" expo.modules.svelteengine.ClipRulesCheckKt "$views"

# The order an elevated child is drawn in: React Native's ReactViewGroup.drawChild brackets it with enableZ, EngineView does the same (the sources are read).
kotlinc -nowarn "$here/kotlin/expo/modules/svelteengine/DrawOrderCheck.kt" -include-runtime -d "$work/draw-order-check.jar"
java -cp "$work/draw-order-check.jar" expo.modules.svelteengine.DrawOrderCheckKt \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/view/ReactViewGroup.kt" \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/views/view/CanvasUtil.kt" \
  "$views/EngineView.kt" "$views/CanvasZ.kt"

# The order siblings are drawn and hit in: zIndex, then insertion order, an elevation orders nothing.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/StackRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/StackRulesCheck.kt" -include-runtime -d "$work/stack-rules-check.jar"
java -cp "$work/stack-rules-check.jar" expo.modules.svelteengine.StackRulesCheckKt "$views/EngineView.kt"

# The insets' dp: the pixels divided by the density as a float, as `PixelUtil.toDIPFromPixel` does, not rounded to two decimals.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/InsetRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/InsetRulesCheck.kt" -include-runtime -d "$work/inset-rules-check.jar"
java -cp "$work/inset-rules-check.jar" expo.modules.svelteengine.InsetRulesCheckKt \
  "$rn/ReactAndroid/src/main/java/com/facebook/react/uimanager/PixelUtil.kt" \
  "$here/../main/java/expo/modules/svelteengine/Insets.kt" \
  "$views"

# What follows the keyboard frame by frame (SPEC.md, "Keyboard motion"): the sticky view's translation, the chat lift's sequence of paddings and scroll targets for always,
# whenAtEnd and never, and the aware scroll's interpolation, with react-native-keyboard-controller's own numbers; the sources of the insets, the commit path and the scroll
# views are read for the calls that bring the frames to them and keep a commit from taking the move away.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/KeyboardRules.kt" "$here/../main/java/expo/modules/svelteengine/KeyboardChannel.kt" "$here/../main/java/expo/modules/svelteengine/views/ModalLayout.kt" \
  "$here/kotlin/expo/modules/svelteengine/KeyboardRulesCheck.kt" -include-runtime -d "$work/keyboard-rules-check.jar"
# The library's copy of Reanimated is read for the states and the dips `useAnimatedKeyboard` is given.
java -cp "$work/keyboard-rules-check.jar" expo.modules.svelteengine.KeyboardRulesCheckKt "$here/../main/java/expo/modules/svelteengine" "$here/../../../../../vendor/react-native-reanimated"

# The default of the status and navigation bars (SPEC.md, "Screen API contract": `auto` follows the system) and that the window is written the first time.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/SystemBarsRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/SystemBarsRulesCheck.kt" -include-runtime -d "$work/system-bars-check.jar"
java -cp "$work/system-bars-check.jar" expo.modules.svelteengine.SystemBarsRulesCheckKt

# Which node a touch on a paragraph belongs to (SPEC.md, "Touches on nested Text"). The record a fragment's state carries (the node, whether it is a link) and the names of the
# nested Text nodes the delegate keeps emitters for: the C++ encoder against React Native's plain structs (AccessibilityPrimitives.h), then the Kotlin decoder against the
# bytes it wrote.
g++ -std=c++20 -O1 -Wall -Wextra -Werror -fsanitize=address,undefined -I"$rn/ReactCommon" "$here/cpp/FragmentWireTest.cpp" -o "$work/fragment-wire-test"
"$work/fragment-wire-test" "$work/fragment.tsv"
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/FragmentWire.kt" \
  "$here/kotlin/expo/modules/svelteengine/FragmentWireCheck.kt" -include-runtime -d "$work/fragment-wire-check.jar"
java -cp "$work/fragment-wire-check.jar" expo.modules.svelteengine.FragmentWireCheckKt "$work/fragment.tsv"

# React Native's `reactTagForTouch` on a grid of characters (left to right, right to left, centred, mixed in direction, ellipsized, several lines) that answers as the layout does,
# the lengths of the transformed fragments, the padding, the links a service lists; and, as tripwires, the sources read for the calls into all of it.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/TextHitRules.kt" \
  "$here/../main/java/expo/modules/svelteengine/TextTransform.kt" \
  "$here/kotlin/expo/modules/svelteengine/TextHitRulesCheck.kt" -include-runtime -d "$work/text-hit-check.jar"
java -cp "$work/text-hit-check.jar" expo.modules.svelteengine.TextHitRulesCheckKt "$here/../main"

# Frame-0 UI-thread interactive visual deltas (`active:`/`focus:`) and base-vs-override composition: unit checks, 2,000-step
# adversarial oracle simulation, and source-level wiring pins across Props, EngineRoot, EngineInput, MountingManager, SvelteEngineModule.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/AnimatedWire.kt" \
  "$here/../main/java/expo/modules/svelteengine/InteractiveVisualRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/InteractiveVisualRulesCheck.kt" -include-runtime -d "$work/interactive-visual-check.jar"
java -cp "$work/interactive-visual-check.jar" expo.modules.svelteengine.InteractiveVisualRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# UI-thread scroll-driven visual rules (`ScrollRules`): piecewise interpolation, premultiplied ARGB color blend,
# sticky pinning, hide-on-scroll hysteresis, threshold debounce, 2,000-step DST, and wiring pins.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/ScrollRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ScrollRulesCheck.kt" -include-runtime -d "$work/scroll-rules-check.jar"
java -cp "$work/scroll-rules-check.jar" expo.modules.svelteengine.ScrollRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# UI-thread native engine animator & single-commit FLIP (`AnimRules`/`AnimTimeline`): keyframe sampling,
# fill modes, cancellation/restoration, mid-flight FLIP continuity, 2,000-step DST, and wiring pins.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/ScrollRules.kt" \
  "$here/../main/java/expo/modules/svelteengine/AnimRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/AnimRulesCheck.kt" -include-runtime -d "$work/anim-rules-check.jar"
java -cp "$work/anim-rules-check.jar" expo.modules.svelteengine.AnimRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# Native first-frame startup chrome shell manifest parsing, clamping, fail-closed rejections, and wiring pins.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/StartupChromeRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/StartupChromeRulesCheck.kt" -include-runtime -d "$work/startup-chrome-check.jar"
java -cp "$work/startup-chrome-check.jar" expo.modules.svelteengine.StartupChromeRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# Android sheet velocity sampling under batched MotionEvents and 240 Hz dense streams.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/SheetVelocity.kt" \
  "$here/kotlin/expo/modules/svelteengine/SheetVelocityCheck.kt" -include-runtime -d "$work/sheet-velocity-check.jar"
java -cp "$work/sheet-velocity-check.jar" expo.modules.svelteengine.SheetVelocityCheckKt "$views/EngineSheet.kt"

# Native ScrollView viewport-hold state machine, bounded timeout DST, and wiring pins.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/ViewportHoldRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ViewportHoldRulesCheck.kt" -include-runtime -d "$work/viewport-hold-check.jar"
java -cp "$work/viewport-hold-check.jar" expo.modules.svelteengine.ViewportHoldRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# Native EngineImage cache rules, SHA-256 disk LRU eviction DST, RGB_565 alpha safety, and wiring pins.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/ImageCacheRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ImageCacheRulesCheck.kt" -include-runtime -d "$work/image-cache-check.jar"
java -cp "$work/image-cache-check.jar" expo.modules.svelteengine.ImageCacheRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# Native EngineSwipeRow physics, hysteresis, 2,000-step DST, and wiring pins.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/SwipeRowRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/SwipeRowRulesCheck.kt" -include-runtime -d "$work/swipe-row-check.jar"
java -cp "$work/swipe-row-check.jar" expo.modules.svelteengine.SwipeRowRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# Native EngineList anchor layout, 0px prepend shift, 0-blank-frame 5,000-step DST, and wiring pins.
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/ListAnchorRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/ListAnchorRulesCheck.kt" -include-runtime -d "$work/list-anchor-check.jar"
java -cp "$work/list-anchor-check.jar" expo.modules.svelteengine.ListAnchorRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# Native UI-thread MotionGraph (springs, timings, beziers, sequences, decay, cycle-checked DAG, 3,000-step DST, wiring pins).
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/MotionGraphRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/MotionGraphRulesCheck.kt" -include-runtime -d "$work/motion-graph-check.jar"
java -cp "$work/motion-graph-check.jar" expo.modules.svelteengine.MotionGraphRulesCheckKt "$here/../main/java/expo/modules/svelteengine"

# Native UI-thread EngineGestureHost arena rules (pan, tap, double-tap, long-press, pinch, 3,000-step DST, wiring pins).
kotlinc -nowarn "$here/../main/java/expo/modules/svelteengine/GestureArenaRules.kt" \
  "$here/kotlin/expo/modules/svelteengine/GestureArenaRulesCheck.kt" -include-runtime -d "$work/gesture-arena-check.jar"
java -cp "$work/gesture-arena-check.jar" expo.modules.svelteengine.GestureArenaRulesCheckKt "$here/../main/java/expo/modules/svelteengine"
