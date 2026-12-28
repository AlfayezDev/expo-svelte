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
   * Whether `OP_DELETE` on a non-screen descendant should call `parent.removeView(view)`:
   * - Returns `false` when an ancestor `EngineScreen` is actively `leaving` on an attached `EngineStack`
   *   (keeps the exiting screen intact during its pop animation; `ViewPool`/held views reclaim after detach).
   * - Returns `false` when the view is already detached from the window and belongs to a dead/deleted
   *   parent or an already-detached `leaving`/`exited` screen (eliminates O(K²) `removeView` storms on
   *   large screen teardowns; `ViewPool.reset` detaches only the <=512 views it recycles).
   */
  fun shouldDetachDescendantOnDelete(
    attachedToWindow: Boolean,
    ancestorScreenLeavingAttached: Boolean,
    parentAlreadyDeleted: Boolean,
    ancestorScreenDeadDetached: Boolean,
  ): Boolean {
    if (attachedToWindow && ancestorScreenLeavingAttached) return false
    if (!attachedToWindow && (parentAlreadyDeleted || ancestorScreenDeadDetached)) return false
    return true
  }

  /** Whether a sheet scrim tap or drag-dismiss may dismiss its owning sheet. */
  fun canDismissSheet(
    isTop: Boolean,
    isLeaving: Boolean,
    dismissible: Boolean,
    canDismissStack: Boolean,
  ): Boolean = isTop && !isLeaving && dismissible && canDismissStack

  /** Whether an `EngineHeader`'s `searchBack` callback should intercept Back presses. */
  fun shouldEnableSearchBack(
    searchActive: Boolean,
    attached: Boolean,
    headerActive: Boolean,
  ): Boolean = searchActive && attached && headerActive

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

  /**
   * Whether `EngineStack`'s `OnBackPressedCallback` must stay enabled: either the stack has a dismissible top screen
   * (`canDismiss`), or an earlier dismissal/exit is still leaving (`hasPendingDismissal && isActive`), so a second
   * back gesture during the exit transition or JS commit round-trip is absorbed rather than falling through to
   * `ReactActivity` and finishing the Activity.
   */
  fun shouldEnableBackCallback(
    canDismiss: Boolean,
    hasPendingDismissal: Boolean,
    isActive: Boolean,
  ): Boolean = canDismiss || (hasPendingDismissal && isActive)
}
