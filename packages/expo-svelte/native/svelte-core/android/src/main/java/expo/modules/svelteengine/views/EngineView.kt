package expo.modules.svelteengine.views

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.drawable.Animatable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.InputMethodManager
import expo.modules.svelteengine.A11y
import expo.modules.svelteengine.BoxStyle
import expo.modules.svelteengine.A11yRecords
import expo.modules.svelteengine.ForeignSlotView
import expo.modules.svelteengine.Props
import expo.modules.svelteengine.StyleRecords
import expo.modules.svelteengine.BoxDrawable
import expo.modules.svelteengine.ChromeRules
import expo.modules.svelteengine.ClipRules
import expo.modules.svelteengine.PaddingBoxClip
import expo.modules.svelteengine.StackRules
import expo.modules.svelteengine.TextSpec

/**
 * Active UI-thread `MotionGraph` override layer on a Direct Engine view (`NodeState.reanimated`).
 * Persists across concurrent JS commits (`Props.applyCommon` calls [reapply] after updating committed base fields)
 * and restores committed base state on [restore] when the animation detaches.
 */
class DirectReanimatedState {
  var mask = 0
  var opacity = 1f
  var txDp = 0f; var tyDp = 0f; var sx = 1f; var sy = 1f; var rotDeg = 0f
  var originXUnit = 0; var originYUnit = 0; var originX = 0f; var originY = 0f
  var bg = 0
  val radiiDp = floatArrayOf(-1f, -1f, -1f, -1f)
  var borderColor = 0
  var zIndex = 0f
  var pointer = 0
  var textColor = 0
  var leftPx = 0; var topPx = 0; var widthPx = 0; var heightPx = 0
  private var savedInputTextColor = false
  private var baseInputTextColor = 0
  private var baseFragSpec: TextSpec? = null
  private var baseFragColors: IntArray? = null

  internal fun onTextSpecReused(old: TextSpec, next: TextSpec) {
    if (baseFragSpec === old) baseFragSpec = next
  }

  internal fun onInputBaseTextColorCommitted(color: Int) {
    if (mask and MASK_TEXT_COLOR != 0) {
      baseInputTextColor = color
      savedInputTextColor = true
    }
  }

  /** Recomputes effective `st.l/t/r/b` from committed Yoga `baseL/T/R/B` + active layout overrides. */
  fun syncEffectiveLayout(st: NodeState): Boolean {
    val m = mask
    val nl = if (m and MASK_LEFT != 0) leftPx else st.baseL
    val nt = if (m and MASK_TOP != 0) topPx else st.baseT
    val nw = if (m and MASK_WIDTH != 0) widthPx else (st.baseR - st.baseL)
    val nh = if (m and MASK_HEIGHT != 0) heightPx else (st.baseB - st.baseT)
    val nr = nl + nw
    val nb = nt + nh
    val changed = nl != st.l || nt != st.t || nr != st.r || nb != st.b
    st.l = nl; st.t = nt; st.r = nr; st.b = nb
    return changed
  }

  fun applyMask(view: View, st: NodeState, m: Int) {
    val density = view.resources.displayMetrics.density
    if (m and MASK_OPACITY != 0 && view !is EngineScreen && !st.swipeOverridesAlpha) {
      if (view.alpha != opacity) view.alpha = opacity
      if (view is EngineView && view !is EngineTab) view.syncInertFocusability(st.pointer, view.alpha)
    }
    if (m and MASK_ORIGIN != 0) {
      val oxUnit = if (mask and MASK_ORIGIN_X != 0) originXUnit else st.baseOriginXUnit
      val oxVal = if (mask and MASK_ORIGIN_X != 0) {
        if (originXUnit == 1) originX * density else originX
      } else st.baseOriginX
      val oyUnit = if (mask and MASK_ORIGIN_Y != 0) originYUnit else st.baseOriginYUnit
      val oyVal = if (mask and MASK_ORIGIN_Y != 0) {
        if (originYUnit == 1) originY * density else originY
      } else st.baseOriginY
      Props.setOrigin(view, st, oxUnit, oxVal, oyUnit, oyVal)
    }
    if (m and MASK_TRANSFORM != 0 && view !is EngineScreen && !st.swipeOverridesTransform) {
      val effTx = if (mask and MASK_TX != 0) txDp * density else st.baseTx
      val effTy = if (mask and MASK_TY != 0) tyDp * density else st.baseTy
      val effSx = if (mask and MASK_SX != 0) sx else st.baseSx
      val effSy = if (mask and MASK_SY != 0) sy else st.baseSy
      val effRot = if (mask and MASK_ROT != 0) rotDeg else st.baseRot
      Props.setTransform(view, st, effTx, effTy, effSx, effSy, effRot)
    }
    if (m and MASK_BG != 0) Props.writeBackground(view, st, bg)
    if (m and MASK_RADIUS != 0) {
      val tl = if (radiiDp[0] >= 0f) radiiDp[0] * density else st.radii[0]
      val tr = if (radiiDp[1] >= 0f) radiiDp[1] * density else st.radii[1]
      val br = if (radiiDp[2] >= 0f) radiiDp[2] * density else st.radii[2]
      val bl = if (radiiDp[3] >= 0f) radiiDp[3] * density else st.radii[3]
      Props.writeRadii(view, st, tl, tr, br, bl)
    }
    if (m and MASK_BORDER_COLOR != 0) Props.writeBorderColor(view, st, borderColor)
    if (m and MASK_ZINDEX != 0) Props.setStacking(view, st, zIndex, st.baseElevation)
    if (m and MASK_POINTER != 0) {
      st.pointer = pointer
      if (view is EngineView && view !is EngineScreen && view !is EngineTab) view.syncInertFocusability(st.pointer, view.alpha)
    }
    if (m and MASK_TEXT_COLOR != 0) {
      when (view) {
        is EngineInput -> {
          if (!savedInputTextColor) {
            baseInputTextColor = view.currentTextColor
            savedInputTextColor = true
          }
          if (view.currentTextColor != textColor) view.setTextColor(textColor)
        }
        is EngineText -> {
          val spec = view.spec
          val frags = spec?.fragments
          if (spec != null && frags != null && frags.isNotEmpty()) {
            val cols = baseFragColors
            if (baseFragSpec !== spec || cols == null || cols.size != frags.size) {
              baseFragSpec = spec
              baseFragColors = IntArray(frags.size) { frags[it].color }
            }
            var changed = false
            for (i in 0 until frags.size) {
              val f = frags[i]
              if (textColor != f.color) {
                frags[i] = f.restyled(f.size, textColor)
                changed = true
              }
            }
            if (changed) view.invalidateStyleAndRebuild()
          }
        }
      }
    }
  }

  fun reapply(view: View, st: NodeState) {
    if (mask != 0) applyMask(view, st, mask)
  }

  fun restore(view: View, st: NodeState) {
    val m = mask
    mask = 0
    if (m and MASK_OPACITY != 0 && view !is EngineScreen && !st.swipeOverridesAlpha) {
      view.alpha = st.baseOpacity
      if (view is EngineView && view !is EngineTab) view.syncInertFocusability(st.pointer, view.alpha)
    }
    if (m and MASK_ORIGIN != 0) Props.setOrigin(view, st, st.baseOriginXUnit, st.baseOriginX, st.baseOriginYUnit, st.baseOriginY)
    if (m and MASK_TRANSFORM != 0 && view !is EngineScreen && !st.swipeOverridesTransform) {
      Props.setTransform(view, st, st.baseTx, st.baseTy, st.baseSx, st.baseSy, st.baseRot)
    }
    if (m and MASK_BG != 0) Props.writeBackground(view, st, st.baseBg)
    if (m and MASK_RADIUS != 0) Props.writeRadii(view, st, st.baseRadii[0], st.baseRadii[1], st.baseRadii[2], st.baseRadii[3])
    if (m and MASK_BORDER_COLOR != 0) Props.restoreBorderColor(view, st)
    if (m and MASK_ZINDEX != 0) Props.setStacking(view, st, st.baseZIndex, st.baseElevation)
    if (m and MASK_POINTER != 0) {
      st.pointer = st.basePointer
      if (view is EngineView && view !is EngineScreen && view !is EngineTab) view.syncInertFocusability(st.pointer, view.alpha)
    }
    if (m and MASK_TEXT_COLOR != 0) {
      when (view) {
        is EngineInput -> if (savedInputTextColor) {
          view.setTextColor(baseInputTextColor)
          savedInputTextColor = false
        }
        is EngineText -> {
          val spec = view.spec
          val frags = spec?.fragments
          val cols = baseFragColors
          if (spec != null && frags != null && cols != null && cols.size == frags.size) {
            var changed = false
            for (i in 0 until frags.size) {
              val f = frags[i]
              if (f.color != cols[i]) {
                frags[i] = f.restyled(f.size, cols[i])
                changed = true
              }
            }
            if (changed) view.invalidateStyleAndRebuild()
          }
          baseFragSpec = null
          baseFragColors = null
        }
      }
    }
    if (m and MASK_LAYOUT != 0) {
      st.l = st.baseL; st.t = st.baseT; st.r = st.baseR; st.b = st.baseB
      if (st.hasFrame) {
        val parent = view.parent
        when {
          parent is EngineScroll || parent is EngineHScroll -> Frames.layoutContent(parent as ViewGroup)
          parent is EngineList -> {
            val effW = maxOf(0, st.w)
            val effH = maxOf(0, st.h)
            val curL = view.left
            val curT = view.top
            view.measure(View.MeasureSpec.makeMeasureSpec(effW, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(effH, View.MeasureSpec.EXACTLY))
            view.layout(curL, curT, curL + effW, curT + effH)
          }
          else -> Frames.place(view)
        }
        if (view is EngineText) view.rebuild()
        view.invalidateOutline()
        view.invalidate()
      }
    }
  }

  companion object {
    const val MASK_OPACITY = 1 shl 0
    const val MASK_TX = 1 shl 1
    const val MASK_ORIGIN_X = 1 shl 2
    const val MASK_BG = 1 shl 3
    const val MASK_RADIUS = 1 shl 4
    const val MASK_BORDER_COLOR = 1 shl 5
    const val MASK_ZINDEX = 1 shl 6
    const val MASK_POINTER = 1 shl 8
    const val MASK_TEXT_COLOR = 1 shl 10
    const val MASK_LEFT = 1 shl 13
    const val MASK_TOP = 1 shl 14
    const val MASK_WIDTH = 1 shl 15
    const val MASK_HEIGHT = 1 shl 16
    const val MASK_TY = 1 shl 17
    const val MASK_SX = 1 shl 18
    const val MASK_SY = 1 shl 19
    const val MASK_ROT = 1 shl 20
    const val MASK_ORIGIN_Y = 1 shl 21
    const val MASK_TRANSFORM = MASK_TX or MASK_TY or MASK_SX or MASK_SY or MASK_ROT
    const val MASK_ORIGIN = MASK_ORIGIN_X or MASK_ORIGIN_Y
    const val MASK_LAYOUT = MASK_LEFT or MASK_TOP or MASK_WIDTH or MASK_HEIGHT
  }
}

/** Per-view state the mounting layer keeps outside of View ids and tags. */
class NodeState {
  var tag = 0
  var l = 0
  var t = 0
  var r = 0
  var b = 0
  /** Committed Yoga base frame (px) so `MotionGraph` layout overrides survive concurrent commits and restore cleanly. */
  var baseL = 0
  var baseT = 0
  var baseR = 0
  var baseB = 0
  var hasFrame = false
  var padL = 0f
  var padT = 0f
  var padR = 0f
  var padB = 0f
  /** The content of a right-to-left horizontal scroll view (bit 1 of `UPDATE_LAYOUT`'s last int): its start is its right edge. */
  var rtlScrollContent = false

  var pointer = 0
  /** `hitSlop` in px (left, top, right, bottom), null when zero. */
  var hitSlop: FloatArray? = null
  var overflow = 0
  var elevation = 0f
  var zIndex = 0f
  var testID: String? = null
  var role: String? = null
  /** `accessibilityLabel` as the prop gave it (the view's content description may carry more: "busy", the value's text). */
  var label: String? = null
  /** The content description built for [label] and the state and value in [a11y] (`A11y.apply` builds it again only when they change). */
  var description: String? = null
  /** The accessibility records applied (state, value, hint, actions, mode, role), null when none is set: what the delegate publishes. */
  var a11y: A11yRecords? = null
  /** Expanded (2) or collapsed (1) by an accessibility action since the last props: React Native flips the node's expand action until JavaScript answers. */
  var expandedLocal = 0
  var a11yDelegate = false
  var transformed = false

  /** How far the keyboard's followers have moved the view (px, `KeyboardDrive`): added to the translation `Props.setTransform` writes, so a commit does not take it away. */
  var drivenY = 0f
  /** Committed base visual state (Layer 0) so `MotionGraph` composes and restores cleanly without a layout commit. */
  var baseOpacity = 1f
  var baseTx = 0f
  var baseTy = 0f
  var baseSx = 1f
  var baseSy = 1f
  var baseRot = 0f
  var baseOriginXUnit = 0
  var baseOriginX = 0f
  var baseOriginYUnit = 0
  var baseOriginY = 0f
  var baseBg = 0
  val baseRadii = FloatArray(4)
  var baseBorderColor = 0
  var basePointer = 0
  var baseViewFlags = 0
  var baseZIndex = 0f
  var baseElevation = 0f
  /** SwipeRow Layer-1 ownership guards so concurrent Layer-0 prop/layout commits never snap an open row or flash trays. */
  var swipeOverridesTransform = false
  var swipeOverridesAlpha = false
  var swipeOverridesVisibility = false
  /** Active UI-thread `MotionGraph` / transition / FLIP visual overrides (`DirectReanimatedState`). */
  var reanimated: DirectReanimatedState? = null
  var outlineClip = false
  /** Record 15 as applied (Props.applyCommon). */
  var viewFlags = 0

  var drawable: GradientDrawable? = null
  /** Last color and uniform corner radius actually written into [drawable]; persists across [reset] for pool reuse. */
  var drawableBg = 0
  var drawableRadius = 0f
  var bg = 0
  val radii = FloatArray(4)
  val border = FloatArray(4)
  var borderColor = 0

  /** The box style records applied (box shadow, border sides, transform origin), null when the view has none: the origin is where the view pivots (`Props.applyPivot`). */
  var style: StyleRecords? = null

  /** What the last full record held of [style], so a partial write (`setNativeProps`) puts the rest back. */
  fun rememberStyle(from: StyleRecords) {
    val own = style
    if (own == null) {
      if (!from.isEmpty) style = StyleRecords().also { it.copyFrom(from) }
    } else own.copyFrom(from)
  }

  /**
   * React Native's own drawables draw the box (`BoxStyle`), and not the plain [drawable]. What `BoxStyle.apply` last wrote to them (the drawables' own state, which [radii], [border] and
   * [bg] are not once the node is reset for the pool: they are zero then and the drawables keep what they had), to write only what changed. A recycled view keeps its drawables.
   */
  var boxStyle = false
  /** The box is drawn by [BoxDrawable] (`StyleRules.boxKind`): this one. It holds its own state, and a recycled view keeps it like [boxStyle]'s drawables. */
  var engineBox: BoxDrawable? = null
  /** What [engineBox] has besides the node's [radii] and [border]: the colours of the sides and the border style, to ask `StyleRules.boxKind` again when the radii are animated. */
  val engineColors = IntArray(4)
  var engineStyle = 0
  /** What clips a view whose box is React Native's drawables to its padding box, without allocating for each draw (`BoxStyle.clipToPaddingBox`). */
  var boxClip: PaddingBoxClip? = null
  var boxRtl = false
  var boxShadows: IntArray? = null
  var boxBorderStyle = 0
  val boxColors = IntArray(4)
  val boxRadii = FloatArray(4)
  val boxBorder = FloatArray(4)
  var boxBg = 0
  /** An outset shadow is among [boxShadows]: it draws outside the view, so the view's own outline must not clip it. */
  var boxOutset = false
  /** Last applied CSS `filter` wire payload (record 143); null when no filter is active. */
  var appliedFilters: IntArray? = null
  /** Pre-API 31 fallback color-matrix paint when CSS filters are active on a view. */
  var filterLayerPaint: Paint? = null

  /** Direct child metadata for `EngineList` (record 88) and `EngineSwipeRow` (record 90). */
  var listRole = 0
  var listItemIndex = -1
  var listItemKey: String? = null
  var listUnplaced = false
  var listDrawCulled = false
  var swipeRole = 0
  /** Non-negative Direct slot index held while an exiting screen/modal finishes animating before slot reclaim. */
  var exitingSlot = -1
  /** Non-zero batch sequence stamped by `MountingManager.applyLayout` while deferred placement is pending. */
  var layoutBatchGen = 0

  val w get() = r - l
  val h get() = b - t

  /**
   * Back to the state of a new view for [ViewPool]. The background drawable and the a11y delegate stay installed
   * (the delegate reads `testID`, `role` and `a11y` from here, the drawable is rewritten by the next full prop record);
   * `outlineClip` stays because it mirrors the view's own outline provider.
   */
  fun reset() {
    tag = 0
    l = 0; t = 0; r = 0; b = 0
    baseL = 0; baseT = 0; baseR = 0; baseB = 0
    hasFrame = false
    rtlScrollContent = false
    padL = 0f; padT = 0f; padR = 0f; padB = 0f
    pointer = 0
    hitSlop = null
    overflow = 0
    elevation = 0f
    zIndex = 0f
    testID = null
    role = null
    label = null
    description = null
    a11y = null
    expandedLocal = 0
    transformed = false
    drivenY = 0f
    baseOpacity = 1f
    baseTx = 0f; baseTy = 0f; baseSx = 1f; baseSy = 1f; baseRot = 0f
    baseOriginXUnit = 0; baseOriginX = 0f; baseOriginYUnit = 0; baseOriginY = 0f
    baseBg = 0
    baseRadii.fill(0f)
    baseBorderColor = 0
    basePointer = 0
    baseViewFlags = 0
    baseZIndex = 0f
    baseElevation = 0f
    swipeOverridesTransform = false
    swipeOverridesAlpha = false
    swipeOverridesVisibility = false
    reanimated = null
    exitingSlot = -1
    layoutBatchGen = 0
    bg = 0
    radii.fill(0f)
    border.fill(0f)
    borderColor = 0
    style = null
    appliedFilters = null
    filterLayerPaint = null
    listRole = 0
    listItemIndex = -1
    listItemKey = null
    listUnplaced = false
    listDrawCulled = false
    swipeRole = 0
  }
}

/** A view owned by the Direct Engine mounting layer. */
interface EngineNode {
  val node: NodeState
}

/** Frame placement shared by the container views: children sit at the frames Yoga gave them. */
object Frames {
  private val exact = View.MeasureSpec.EXACTLY

  fun place(child: View) {
    val st = (child as EngineNode).node
    if (!st.hasFrame) return
    st.layoutBatchGen = 0
    child.measure(View.MeasureSpec.makeMeasureSpec(st.w, exact), View.MeasureSpec.makeMeasureSpec(st.h, exact))
    child.layout(st.l, st.t, st.r, st.b)
    if (st.transformed) Props.applyPivot(child, st)
  }

  /**
   * Positions a child already measured during its parent's `measureChildren` pass without re-entering
   * `measure()` down the subtree (avoiding O(2^depth) recursive measure passes during `Frames.place`).
   */
  private fun placeLaidOut(child: View, st: NodeState) {
    st.layoutBatchGen = 0
    if (child.measuredWidth != st.w || child.measuredHeight != st.h) {
      child.measure(View.MeasureSpec.makeMeasureSpec(st.w, exact), View.MeasureSpec.makeMeasureSpec(st.h, exact))
    }
    if (child.isLayoutRequested || child.left != st.l || child.top != st.t || child.right != st.r || child.bottom != st.b) {
      child.layout(st.l, st.t, st.r, st.b)
    } else if (child is EngineView) {
      layoutChildren(child)
    }
    if (st.transformed) Props.applyPivot(child, st)
  }

  private val content = IntArray(4)

  /** A scroll view's content child at Yoga's origin for it and the view's padding (`ClipRules.scrollContent`): a no-op where that is where the platform put it. */
  fun layoutContent(parent: ViewGroup) {
    val c = parent.getChildAt(0) ?: return
    val st = (c as? EngineNode)?.node ?: return
    if (!st.hasFrame) return
    ClipRules.scrollContent(st.l, st.t, st.r, st.b, parent.paddingLeft, parent.paddingTop, content)
    if (c.left != content[0] || c.top != content[1] || c.right != content[2] || c.bottom != content[3]) {
      c.measure(View.MeasureSpec.makeMeasureSpec(st.w, exact), View.MeasureSpec.makeMeasureSpec(st.h, exact))
      c.layout(content[0], content[1], content[2], content[3])
    }
    // The pivot follows the size the content has now (`place` does the same): one set at mount, when the content had none, is the top left.
    if (st.transformed) Props.applyPivot(c, st)
  }

  fun measureChildren(parent: ViewGroup) {
    for (i in 0 until parent.childCount) {
      val c = parent.getChildAt(i)
      val st = (c as? EngineNode)?.node ?: continue
      if (!st.hasFrame) continue
      c.measure(View.MeasureSpec.makeMeasureSpec(st.w, exact), View.MeasureSpec.makeMeasureSpec(st.h, exact))
    }
  }

  fun layoutChildren(parent: ViewGroup) {
    for (i in 0 until parent.childCount) {
      val c = parent.getChildAt(i)
      val st = (c as? EngineNode)?.node ?: continue
      if (!st.hasFrame) continue
      if (st.layoutBatchGen != 0 || c.isLayoutRequested || c.left != st.l || c.top != st.t || c.right != st.r || c.bottom != st.b) {
        placeLaidOut(c, st)
      }
    }
  }
}

/**
 * Plain container: no measure of its own, children are laid out by their stored frames.
 *
 * Stacking: siblings draw in `zIndex` order (stable, ties keep insertion order) through `getChildDrawingOrder`;
 * `View.elevation` (px, from the `elevation` prop only) gives a child its shadow and orders nothing ([drawChild]).
 * Hit testing walks the same order top-down, see [HitTest] and [StackRules.order].
 */
open class EngineView(context: Context) : ViewGroup(context), EngineNode {
  override val node = NodeState()

  init {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      defaultFocusHighlightEnabled = false
    }
  }

  /**
   * React Native's rule (`ReactViewGroup.hasOverlappingRendering`): a view's alpha is multiplied into each primitive it
   * draws unless `needsOffscreenAlphaCompositing` asks for an offscreen pass. Android's default (true) makes the
   * renderer promote every view with 0 < alpha < 1 to a hardware layer of its own (`RenderProperties::promotedToLayer`),
   * rebuilt whenever the alpha crosses 1: with 48 fading tiles that was 32–48 layer renders per churn round and the
   * `flush layers` spikes of churn-animated (3.6 % dropped frames on the Samsung A16).
   */
  var offscreenAlpha = false

  override fun hasOverlappingRendering(): Boolean = offscreenAlpha

  /** The center slot of a toolbar (`EngineHeaderSlot` of slot 4) and what it holds are part of the toolbar band: `svelte-toolbar:center` (`A11y.TOOLBAR_ID`). A `testID` is appended by `A11y`'s delegate. */
  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    var view: View? = this
    while (view is EngineView && view !is EngineToolbar) {
      if (view is EngineHeaderSlot && view.toolbar != null) {
        info.viewIdResourceName = "${A11y.TOOLBAR_ID}:center"
        if (this !is EngineHeaderSlot && EngineToolbar.isInteractiveControl(this)) {
          expandToolbarCenterA11yBounds(info, view.toolbar!!)
        }
        return
      }
      view = view.parent as? View
    }
  }

  private fun expandToolbarCenterA11yBounds(info: AccessibilityNodeInfo, bar: EngineToolbar) {
    val rect = Rect()
    @Suppress("DEPRECATION")
    info.getBoundsInScreen(rect)
    if (rect.width() <= 0 || rect.height() <= 0) return
    val minPx = (48f * resources.displayMetrics.density + 0.5f).toInt()
    if (rect.width() >= minPx && rect.height() >= minPx) return
    val barLoc = IntArray(2)
    bar.getLocationOnScreen(barLoc)
    val barL = barLoc[0]
    val barT = barLoc[1] + bar.barRowTop
    val barR = barL + bar.width
    val barB = barT + bar.barRowHeight
    val siblings = EngineToolbar.siblingSides(this)
    val expanded = IntArray(4)
    ChromeRules.expandToolbarTarget(
      rect.left, rect.top, rect.right, rect.bottom,
      barL, barT, barR, barB,
      minPx,
      hasLeftSibling = (siblings and 1) != 0,
      hasRightSibling = (siblings and 2) != 0,
      out = expanded,
    )
    if (expanded[0] != rect.left || expanded[1] != rect.top || expanded[2] != rect.right || expanded[3] != rect.bottom) {
      rect.set(expanded[0], expanded[1], expanded[2], expanded[3])
      @Suppress("DEPRECATION")
      info.setBoundsInScreen(rect)
    }
  }

  /** Children with a non-default zIndex or elevation; 0 means plain insertion order everywhere. */
  private var stacked = 0
  private var orderDirty = true
  private var drawOrder = IntArray(0)
  private var hitOrder = IntArray(0)

  /** True when this container itself consumes `WindowInsets` (`EngineHeader`, `EngineToolbar`, `EngineSheet`, `EngineTabs`, `ModalLayer`). */
  protected open val selfInsetConsumer: Boolean get() = false
  /** Exact count of inset-consuming descendants under this container, maintained on add/remove so `dispatchApplyWindowInsets` prunes 0-consumer subtrees in O(1). */
  internal var insetConsumers = 0
  /** True when this plain container is both `pointerEvents="none"` and `alpha <= 0f` (hidden inert overlay/tab pane). */
  internal var inertSubtree = false
  private var deferredInertMeasure = false
  private var deferredInertLayout = false
  private var deferredInertInsets = false

  internal fun totalInsetConsumers(): Int = (if (selfInsetConsumer) 1 else 0) + insetConsumers

  protected open fun isDeferredHiddenForInsets(): Boolean = inertSubtree
  protected open fun onDeferredInsetsSkipped() {
    if (inertSubtree) deferredInertInsets = true
  }

  override fun dispatchApplyWindowInsets(insets: WindowInsets): WindowInsets {
    if (isDeferredHiddenForInsets()) {
      onDeferredInsetsSkipped()
      return insets
    }
    if (!StackRules.shouldDispatchWindowInsetsToChildren(insetConsumers, false)) {
      return onApplyWindowInsets(insets)
    }
    return super.dispatchApplyWindowInsets(insets)
  }

  private fun adjustInsetConsumers(delta: Int) {
    if (delta == 0) return
    val next = insetConsumers + delta
    insetConsumers = if (next > 0) next else 0
    propagateInsetConsumers(parent, delta)
  }

  internal fun syncInertFocusability(pointerEvents: Int, currentAlpha: Float) {
    val inert = StackRules.isInertSubtree(pointerEvents, currentAlpha)
    if (inert == inertSubtree) return
    inertSubtree = inert
    descendantFocusability = if (inert) FOCUS_BLOCK_DESCENDANTS else FOCUS_AFTER_DESCENDANTS
    // Intentionally keep alpha == 0f inert children referenced by the parent DisplayList (no drawChild skip /
    // parent invalidate): dropping the RenderNode ref triggers HWUI RenderNode::decParentRefCount() == 0, which
    // evicts the entire subtree's DisplayLists and causes 3-15 ms UI-thread re-record spikes on tab switch / pop.
    if (!inert) {
      if (deferredInertInsets) {
        deferredInertInsets = false
        if (isAttachedToWindow) rootWindowInsets?.let { super.dispatchApplyWindowInsets(it) }
      }
      if (deferredInertMeasure || deferredInertLayout) {
        deferredInertMeasure = false
        deferredInertLayout = false
        requestLayout()
      }
    }
    if (inert && hasFocus()) {
      val hadFocus = true
      (findFocus() as? EngineInput)?.blur(hideIme = false)
      clearFocus()
      val hostRoot = engineRoot() ?: rootView
      post {
        val focused = hostRoot?.findFocus()
        var hidden = false
        var p: View? = focused
        while (p != null) {
          if (p is EngineScreen && (p.hidden || p.leaving || p.exited || !p.touchable)) { hidden = true; break }
          if (p is EngineView && p.inertSubtree) { hidden = true; break }
          p = p.parent as? View
        }
        val activeInput = focused is EngineInput && focused.isAttachedToWindow && !hidden
        if (StackRules.shouldHideImeOnScreenHide(hadFocus, activeInput)) {
          val token = windowToken ?: hostRoot?.windowToken
          if (token != null) {
            val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
            imm?.hideSoftInputFromWindow(token, 0)
          }
        }
      }
    }
  }

  internal fun resetPoolTransientState() {
    if (insetConsumers != 0) {
      val prev = insetConsumers
      insetConsumers = 0
      var p = parent
      while (p != null) {
        if (p is EngineView) {
          val next = p.insetConsumers - prev
          p.insetConsumers = if (next > 0) next else 0
        }
        p = p.parent
      }
    }
    if (inertSubtree) {
      inertSubtree = false
      deferredInertMeasure = false
      deferredInertLayout = false
      deferredInertInsets = false
      descendantFocusability = FOCUS_AFTER_DESCENDANTS
    }
  }

  private var suppressingVisibilityInvalidate = false

  override fun onVisibilityAggregated(isVisible: Boolean) {
    val bg = background
    if (bg != null && bg !is Animatable) {
      suppressingVisibilityInvalidate = true
      try {
        super.onVisibilityAggregated(isVisible)
      } finally {
        suppressingVisibilityInvalidate = false
      }
    } else {
      super.onVisibilityAggregated(isVisible)
    }
  }

  override fun invalidateDrawable(dr: Drawable) {
    if (suppressingVisibilityInvalidate && dr === background) return
    super.invalidateDrawable(dr)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(node.w, node.h)
    if (inertSubtree) {
      deferredInertMeasure = true
      return
    }
    deferredInertMeasure = false
    if (visibility != View.GONE) Frames.measureChildren(this)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    if (inertSubtree) {
      deferredInertLayout = true
      return
    }
    deferredInertLayout = false
    if (visibility != View.GONE) Frames.layoutChildren(this)
  }

  // `pointerEvents`: none excludes this view and its entire subtree from Android's native touch dispatch (matching HitTest
  // and ReactViewGroup; otherwise a hidden `pointerEvents="none"` overlay above another screen/tab swallows native EditText
  // and ScrollView touches in `EngineRoot -> super.dispatchTouchEvent`). box-only intercepts before children and consumes;
  // box-none lets children handle touches and returns false on itself.
  override fun dispatchTouchEvent(ev: MotionEvent): Boolean = node.pointer != 1 && super.dispatchTouchEvent(ev)

  override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = node.pointer == 3

  // Like React Native's ReactViewGroup, a touch that lands on a view is consumed so that a scroll ancestor takes the
  // gesture over through onInterceptTouchEvent (and EngineRoot sends cancel). pointerEvents none / box-none views are
  // never touch targets themselves.
  override fun onTouchEvent(event: MotionEvent): Boolean = node.pointer == 0 || node.pointer == 3

  /**
   * `overflow: hidden` as React Native has it (`ReactViewGroup.dispatchDraw`, `clipToPaddingBox`): the canvas is clipped to the padding box, the view's size less its border
   * widths, whatever its children are. Android's own spelling of it, `clipChildren`, cuts each child off at the child's own bounds instead: a child that draws outside its
   * bounds on purpose (react-native-fast-shadow's shadow, a glow, a scaled view) lost the part outside, and a child outside the parent was not clipped at all. The
   * clip does not depend on what the view holds, so a sibling is clipped the same before and after a foreign view mounts next to it. A rounded view also clips to its outline
   * (`Props`, `RoundedOutline`). `clipChildren` stays off for every engine view.
   */
  var hidesOverflow = false
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  /** How the view clips what it draws: `canvas` (overflow hidden, the padding box), `none`. What the lab's `inspect` reports. */
  val clipMode: String get() = if (hidesOverflow) "canvas" else "none"

  /** Subclasses (e.g. `EngineBlur`) draw inside the view's padding-box clip before children draw. */
  protected open fun drawBeforeChildren(canvas: Canvas) {}

  override fun dispatchDraw(canvas: Canvas) {
    if (!hidesOverflow) {
      drawBeforeChildren(canvas)
      super.dispatchDraw(canvas)
      return
    }
    val saved = canvas.save()
    // React Native's own clip, round corners and border widths included (`ReactViewGroup.dispatchDraw`), for a view whose box is its drawables or the engine's.
    if (!BoxStyle.clipToPaddingBox(this, node, canvas)) {
      val widths = node.border
      canvas.clipRect(widths[0], widths[1], width - widths[2], height - widths[3])
    }
    drawBeforeChildren(canvas)
    super.dispatchDraw(canvas)
    canvas.restoreToCount(saved)
  }

  /**
   * `ReactViewGroup.drawChild`: a child with an elevation is drawn with Z ordering on for its own draw only. Left to the platform, the children are drawn in one chunk sorted
   * by Z, and an elevated sibling that comes before another (a menu's plate, which carries the shadow, before the card that clips its contents) is drawn over it.
   */
  override fun drawChild(canvas: Canvas, child: View, drawingTime: Long): Boolean {
    val withZ = child.elevation > 0f
    if (withZ) CanvasZ.enable(canvas, true)
    val drawn = super.drawChild(canvas, child, drawingTime)
    if (withZ) CanvasZ.enable(canvas, false)
    return drawn
  }

  override fun onRtlPropertiesChanged(layoutDirection: Int) {
    super.onRtlPropertiesChanged(layoutDirection)
    BoxStyle.directionChanged(this, node, layoutDirection)
  }

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    orderDirty = true
    if (isStacked(child)) stackingChanged(false, true, countOnly = true)
    val delta = insetCountOf(child)
    if (delta != 0) adjustInsetConsumers(delta)
  }

  override fun onViewRemoved(child: View) {
    super.onViewRemoved(child)
    orderDirty = true
    if (isStacked(child)) stackingChanged(true, false, countOnly = true)
    val delta = insetCountOf(child)
    if (delta != 0) adjustInsetConsumers(-delta)
  }

  override fun removeAllViewsInLayout() {
    val prev = insetConsumers
    super.removeAllViewsInLayout()
    if (prev != 0) {
      insetConsumers = 0
      var p = parent
      while (p != null) {
        if (p is EngineView) {
          val next = p.insetConsumers - prev
          p.insetConsumers = if (next > 0) next else 0
        }
        p = p.parent
      }
    }
  }

  /** A child's zIndex/elevation changed (called by Props for attached children). */
  fun stackingChanged(was: Boolean, now: Boolean, countOnly: Boolean = false) {
    orderDirty = true
    if (was != now) stacked += if (now) 1 else -1
    if (!countOnly) invalidate()
    syncDrawingOrderEnabled()
  }

  protected open fun hasCustomDrawingOrder(): Boolean = stacked > 0

  protected fun syncDrawingOrderEnabled() {
    val enable = hasCustomDrawingOrder()
    if (isChildrenDrawingOrderEnabled != enable) isChildrenDrawingOrderEnabled = enable
  }

  private fun isStacked(c: View): Boolean {
    val st = (c as? EngineNode)?.node ?: return false
    return st.zIndex != 0f || st.elevation != 0f
  }

  private fun sortOrders() {
    val n = childCount
    val order = StackRules.order(FloatArray(n) { (getChildAt(it) as? EngineNode)?.node?.zIndex ?: 0f })
    // The topmost child is the last one drawn: React Native's `TouchTargetHelper` walks the children by `zIndex` too, and an elevation does not move a child over the ones after it.
    drawOrder = order
    hitOrder = order
    orderDirty = false
  }

  override fun getChildDrawingOrder(childCount: Int, drawingPosition: Int): Int {
    if (stacked == 0) return drawingPosition
    if (orderDirty || drawOrder.size != childCount) sortOrders()
    return drawOrder[drawingPosition]
  }

  /** Child index at hit rank [rank] (0 = bottom, childCount - 1 = topmost). */
  fun hitChildIndex(rank: Int): Int {
    if (stacked == 0) return rank
    if (orderDirty || hitOrder.size != childCount) sortOrders()
    return hitOrder[rank]
  }

  companion object {
    private const val MAX_SCROLL_UNWRAP_HOPS = 64

    internal fun insetCountOf(child: View): Int {
      var cur: View? = child
      var hops = 0
      while (cur != null && hops < MAX_SCROLL_UNWRAP_HOPS) {
        when (cur) {
          is EngineView -> return cur.totalInsetConsumers()
          is ForeignSlotView -> return 1
          is EngineScroll, is EngineHScroll -> {
            cur = (cur as ViewGroup).getChildAt(0)
            hops++
          }
          else -> return 0
        }
      }
      return 0
    }

    internal fun propagateInsetConsumers(start: android.view.ViewParent?, delta: Int) {
      if (delta == 0) return
      var p = start
      while (p != null) {
        if (p is EngineView) {
          val next = p.insetConsumers + delta
          p.insetConsumers = if (next > 0) next else 0
        }
        p = p.parent
      }
    }
  }
}
