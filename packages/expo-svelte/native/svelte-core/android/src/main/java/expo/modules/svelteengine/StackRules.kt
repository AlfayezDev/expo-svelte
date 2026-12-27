package expo.modules.svelteengine

/**
 * The order siblings are drawn and hit in (SPEC.md, "Stacking"): `src/test/run.sh` runs `StackRulesCheck` on a plain JVM. `zIndex` orders them and an elevation orders nothing, as in React
 * Native (`ReactViewGroup` draws in `zIndex` order and brackets an elevated child's draw, `TouchTargetHelper` walks the same order from the top).
 */
object StackRules {
  /** The child indices from the bottom to the top: by `zIndex`, ties in insertion order (a stable sort). The hit order is this one walked from the top. */
  fun order(zIndex: FloatArray): IntArray {
    val ranked = arrayOfNulls<Int>(zIndex.size)
    for (i in ranked.indices) ranked[i] = i
    ranked.sortWith { a, b -> zIndex[a!!].compareTo(zIndex[b!!]) }
    return IntArray(ranked.size) { ranked[it]!! }
  }

  /**
   * Whether `OP_DELETE` must detach [isScreen] immediately instead of waiting for a pop transition: skips removal ONLY
   * when deleting a screen that is actively `leaving` inside an attached `EngineStack` (#192).
   */
  fun shouldDetachOnDelete(
    isScreen: Boolean,
    parentIsStack: Boolean,
    screenLeaving: Boolean,
    stackAttached: Boolean,
  ): Boolean = !(isScreen && parentIsStack && screenLeaving && stackAttached)

  /**
   * Cold-start installation unconditionally resets stale `I18nUtil` RTL overrides so app/OS locale always drives direction (#195).
   */
  fun shouldResetRtlAtColdStart(): Boolean = true

  /**
   * Whether background/low-memory trim at [trimLevel] should release resident/idle GPU layers on a screen (#200).
   */
  fun shouldReleaseLayersOnTrim(
    trimLevel: Int,
    uiHiddenLevel: Int,
    transitioning: Boolean,
    gesturing: Boolean,
    leaving: Boolean,
  ): Boolean = trimLevel >= uiHiddenLevel && !transitioning && !gesturing && !leaving

  /**
   * Whether hiding an `EngineScreen` that owned focus should dismiss the soft keyboard (#201).
   */
  fun shouldHideImeOnScreenHide(
    hadFocusBeforeClear: Boolean,
    activeFocusedIsLiveInput: Boolean,
  ): Boolean = hadFocusBeforeClear && !activeFocusedIsLiveInput

  /**
   * Whether an `EngineScreen` is settled-hidden and safe to defer config/measure/layout work until reveal (#202).
   */
  fun shouldDeferHiddenScreenWork(
    hidden: Boolean,
    transitioning: Boolean,
    gesturing: Boolean,
    leaving: Boolean,
    hasMover: Boolean,
  ): Boolean = hidden && !transitioning && !gesturing && !leaving && !hasMover

  /**
   * Whether an entering veiled fade-through screen should warm its `RenderNode` at `f00` (`shown <= 0f`) beneath the outgoing screen (#111).
   */
  fun shouldWarmFadeThroughAtF00(
    entering: Boolean,
    veiled: Boolean,
    shown: Float,
    underHidden: Boolean,
  ): Boolean = entering && veiled && shown <= 0f && !underHidden
}
