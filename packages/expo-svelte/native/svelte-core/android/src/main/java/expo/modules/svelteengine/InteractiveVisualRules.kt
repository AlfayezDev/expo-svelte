package expo.modules.svelteengine

/**
 * Pure deterministic state machine for frame-0 UI-thread interactive visual states (`active:`, `focus:`, `focus+active`).
 *
 * No Android imports on purpose so `InteractiveVisualRulesCheck.kt` can run exhaustive unit and seeded adversarial
 * oracle simulations on a plain JVM (`src/test/engine.sh`).
 *
 * Invariants:
 * 1. Base visual props committed by Fabric (`Props.applyCommon`) or `flushVisualBatch` always update `base` first;
 *    an active press or focus override continues to win over `base` on every field in the active delta's `mask`,
 *    while non-overridden fields reflect the new `base` immediately.
 * 2. Releasing press, blurring focus, cancelling on scroll/gesture takeover, or becoming disabled restores every
 *    previously overridden field to the *latest* `base` value (never a stale pre-press snapshot).
 * 3. Precedence matches `host.ts` `resolveStateStyles` (CSS cascade):
 *    `disabled` -> no native override (disabled style is committed as base);
 *    else `focused && pressed && focusActive != null` -> `focusActive`;
 *    else `focused && focus != null` -> `focus`;
 *    else `pressed && active != null` -> `active`;
 *    else `null` (pure `base`).
 */
object InteractiveVisualRules {
  const val MASK_BG = 1 shl 0
  const val MASK_OPACITY = 1 shl 1
  const val MASK_RADIUS = 1 shl 2
  const val MASK_BORDER_COLOR = 1 shl 3
  const val MASK_TRANSFORM = 1 shl 4
  const val MASK_Z_INDEX = 1 shl 5
  const val MASK_ELEVATION = 1 shl 6
  const val MASK_TEXT_COLOR = 1 shl 7

  /** Default press retention slop (dp), matching React Native `Pressability`'s `DEFAULT_PRESS_RECT_OFFSETS`. */
  const val DEFAULT_RETENTION_DP = 20f

  /** Whether touch coordinates ([localX], [localY]) in view px remain inside the press retention rect. */
  fun isInsideRetention(localX: Float, localY: Float, widthPx: Float, heightPx: Float, retentionPx: Float): Boolean {
    if (widthPx <= 0f || heightPx <= 0f) return false
    return localX >= -retentionPx && localX <= widthPx + retentionPx &&
      localY >= -retentionPx && localY <= heightPx + retentionPx
  }

  /**
   * Decodes a single state's visual delta buffer `[recordCount, id, payload...]` into [out].
   * Returns false without mutating [out] when the wire buffer is malformed, truncated, or contains unknown ids.
   */
  fun decodeDelta(ints: IntArray?, out: VisualSnapshot): Boolean {
    if (ints == null || ints.isEmpty()) return false
    val count = ints[0]
    if (count < 0) return false
    val scratch = VisualSnapshot()
    val end = AnimatedWire.decodeRecords(ints, 1, count, scratch, ints.size)
    if (end != ints.size) return false
    out.copyFrom(scratch)
    return true
  }
}

/**
 * Snapshot of all visual properties covered by `AnimatedWire` (lengths in dp, colors as signed ARGB ints).
 * Used both for a view's latest committed `base` values and for each state's override delta (`mask` tells which fields
 * a delta overrides). Implements [AnimatedWire.Target] so deltas decode with zero extra wire code.
 */
class VisualSnapshot : AnimatedWire.Target {
  var mask: Int = 0
  var bg: Int = 0
  var opacity: Float = 1f
  val radii = FloatArray(4)
  var borderColor: Int = 0
  var tx: Float = 0f
  var ty: Float = 0f
  var sx: Float = 1f
  var sy: Float = 1f
  var rot: Float = 0f
  var zIndex: Float = 0f
  var elevation: Float = 0f
  var textColor: Int = 0

  fun clear() {
    mask = 0
    bg = 0
    opacity = 1f
    radii.fill(0f)
    borderColor = 0
    tx = 0f; ty = 0f; sx = 1f; sy = 1f; rot = 0f
    zIndex = 0f; elevation = 0f
    textColor = 0
  }

  fun copyFrom(other: VisualSnapshot) {
    mask = other.mask
    bg = other.bg
    opacity = other.opacity
    other.radii.copyInto(radii)
    borderColor = other.borderColor
    tx = other.tx; ty = other.ty; sx = other.sx; sy = other.sy; rot = other.rot
    zIndex = other.zIndex; elevation = other.elevation
    textColor = other.textColor
  }

  override fun background(color: Int) {
    bg = color
    mask = mask or InteractiveVisualRules.MASK_BG
  }

  override fun opacity(value: Float) {
    opacity = value
    mask = mask or InteractiveVisualRules.MASK_OPACITY
  }

  override fun radius(topLeft: Float, topRight: Float, bottomRight: Float, bottomLeft: Float) {
    radii[0] = topLeft; radii[1] = topRight; radii[2] = bottomRight; radii[3] = bottomLeft
    mask = mask or InteractiveVisualRules.MASK_RADIUS
  }

  override fun borderColor(color: Int) {
    borderColor = color
    mask = mask or InteractiveVisualRules.MASK_BORDER_COLOR
  }

  override fun transform(tx: Float, ty: Float, sx: Float, sy: Float, rotation: Float) {
    this.tx = tx; this.ty = ty; this.sx = sx; this.sy = sy; this.rot = rotation
    mask = mask or InteractiveVisualRules.MASK_TRANSFORM
  }

  override fun stacking(zIndex: Float, elevation: Float) {
    if (!zIndex.isNaN()) {
      this.zIndex = zIndex
      mask = mask or InteractiveVisualRules.MASK_Z_INDEX
    }
    if (!elevation.isNaN()) {
      this.elevation = elevation
      mask = mask or InteractiveVisualRules.MASK_ELEVATION
    }
  }

  override fun textColor(color: Int) {
    textColor = color
    mask = mask or InteractiveVisualRules.MASK_TEXT_COLOR
  }
}

/**
 * Per-view interactive visual state attached to `NodeState.interactive` only for views that actually have native
 * `active:` or `focus:` visual deltas.
 */
class InteractiveVisualState {
  val base = VisualSnapshot()
  var active: VisualSnapshot? = null
    private set
  var focus: VisualSnapshot? = null
    private set
  var focusActive: VisualSnapshot? = null
    private set

  var pressed: Boolean = false
    private set
  var focused: Boolean = false
    private set
  var disabled: Boolean = false
    private set

  /** Fields currently drawn from an override delta (non-zero iff an override is active on the view). */
  var appliedOverrideMask: Int = 0
    private set

  val hasActive: Boolean get() = active != null || focusActive != null
  val hasFocus: Boolean get() = focus != null || focusActive != null
  val isEmpty: Boolean get() = active == null && focus == null && focusActive == null

  /** Updates the registered state deltas and disabled flag. Returns the bitmask of fields that must be re-applied. */
  fun configure(activeDelta: VisualSnapshot?, focusDelta: VisualSnapshot?, focusActiveDelta: VisualSnapshot?, disabled: Boolean): Int {
    val prevMask = appliedOverrideMask
    active = activeDelta
    focus = focusDelta
    focusActive = focusActiveDelta
    this.disabled = disabled
    if (disabled || !hasActive) pressed = false
    return computeDirtyMask(prevMask)
  }

  /** Transitions pressed state; returns the bitmask of fields that must be written to the view (0 = no-op). */
  fun setPressed(next: Boolean): Int {
    val effective = next && !disabled && hasActive
    if (pressed == effective) return 0
    val prevMask = appliedOverrideMask
    pressed = effective
    return computeDirtyMask(prevMask)
  }

  /** Transitions focused state; returns the bitmask of fields that must be written to the view (0 = no-op). */
  fun setFocused(next: Boolean): Int {
    if (focused == next) return 0
    val prevMask = appliedOverrideMask
    focused = next
    return computeDirtyMask(prevMask)
  }

  /** Currently selected override delta following CSS precedence, or null when idle/disabled. */
  fun selectDelta(): VisualSnapshot? {
    if (disabled) return null
    if (focused && pressed && focusActive != null) return focusActive
    if (focused && focus != null) return focus
    if (pressed && active != null) return active
    return null
  }

  /**
   * Computes effective values for every bit in [fieldsMask] (override wins when present in [selectDelta], else [base])
   * into [out], and records the currently applied override mask.
   */
  fun resolve(fieldsMask: Int, out: VisualSnapshot): Int {
    val delta = selectDelta()
    val dMask = delta?.mask ?: 0
    appliedOverrideMask = dMask
    out.mask = fieldsMask
    if (fieldsMask == 0) return 0
    if (fieldsMask and InteractiveVisualRules.MASK_BG != 0) {
      out.bg = if (dMask and InteractiveVisualRules.MASK_BG != 0) delta!!.bg else base.bg
    }
    if (fieldsMask and InteractiveVisualRules.MASK_OPACITY != 0) {
      out.opacity = if (dMask and InteractiveVisualRules.MASK_OPACITY != 0) delta!!.opacity else base.opacity
    }
    if (fieldsMask and InteractiveVisualRules.MASK_RADIUS != 0) {
      val src = if (dMask and InteractiveVisualRules.MASK_RADIUS != 0) delta!!.radii else base.radii
      src.copyInto(out.radii)
    }
    if (fieldsMask and InteractiveVisualRules.MASK_BORDER_COLOR != 0) {
      out.borderColor = if (dMask and InteractiveVisualRules.MASK_BORDER_COLOR != 0) delta!!.borderColor else base.borderColor
    }
    if (fieldsMask and InteractiveVisualRules.MASK_TRANSFORM != 0) {
      if (dMask and InteractiveVisualRules.MASK_TRANSFORM != 0) {
        out.tx = delta!!.tx; out.ty = delta.ty; out.sx = delta.sx; out.sy = delta.sy; out.rot = delta.rot
      } else {
        out.tx = base.tx; out.ty = base.ty; out.sx = base.sx; out.sy = base.sy; out.rot = base.rot
      }
    }
    if (fieldsMask and InteractiveVisualRules.MASK_Z_INDEX != 0) {
      out.zIndex = if (dMask and InteractiveVisualRules.MASK_Z_INDEX != 0) delta!!.zIndex else base.zIndex
    }
    if (fieldsMask and InteractiveVisualRules.MASK_ELEVATION != 0) {
      out.elevation = if (dMask and InteractiveVisualRules.MASK_ELEVATION != 0) delta!!.elevation else base.elevation
    }
    if (fieldsMask and InteractiveVisualRules.MASK_TEXT_COLOR != 0) {
      out.textColor = if (dMask and InteractiveVisualRules.MASK_TEXT_COLOR != 0) delta!!.textColor else base.textColor
    }
    return fieldsMask
  }

  /** Whether [fieldBit] is currently controlled by an active press/focus override (base writes must not clobber it). */
  fun isOverridden(fieldBit: Int): Boolean {
    val delta = selectDelta() ?: return false
    return (delta.mask and fieldBit) != 0
  }

  private fun computeDirtyMask(prevMask: Int): Int {
    val nextMask = selectDelta()?.mask ?: 0
    return prevMask or nextMask
  }
}
