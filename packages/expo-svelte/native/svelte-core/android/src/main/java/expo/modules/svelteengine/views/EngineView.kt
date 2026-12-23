package expo.modules.svelteengine.views

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import com.facebook.react.uimanager.PointerEvents
import com.facebook.react.uimanager.ReactPointerEventsView
import expo.modules.svelteengine.A11y
import expo.modules.svelteengine.BoxStyle
import expo.modules.svelteengine.A11yRecords
import expo.modules.svelteengine.GestureRules
import expo.modules.svelteengine.Props
import expo.modules.svelteengine.StyleRecords
import expo.modules.svelteengine.BoxDrawable
import expo.modules.svelteengine.ClipRules
import expo.modules.svelteengine.PaddingBoxClip
import expo.modules.svelteengine.StackRules
import expo.modules.svelteengine.VIEW_FLAG_HARDWARE_TEXTURE

/**
 * Active UI-thread Reanimated / Direct CSS override layer on a Direct Engine view (`NodeState.reanimated`).
 * Persists across concurrent JS commits (`Props.applyCommon` calls [reapply] after updating committed base fields)
 * and restores committed base state cleanly on [restore] when the animation detaches.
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
  var elevationDp = 0f
  var pointer = 0
  var hwTexture = false
  var textColor = 0
  var fontSizeDp = 0f
  var borderWidthDp = 0f
  var leftPx = 0
  var topPx = 0
  var widthPx = 0
  var heightPx = 0
  private var savedBorderWidths = false
  private val baseBorderWidths = FloatArray(4)
  private var savedInputTextColor = false
  private var baseInputTextColor = 0
  private var baseFragSpec: expo.modules.svelteengine.TextSpec? = null
  private var baseFragColors: IntArray? = null
  private var baseFragSizes: FloatArray? = null

  internal fun onTextSpecReused(old: expo.modules.svelteengine.TextSpec, next: expo.modules.svelteengine.TextSpec) {
    if (baseFragSpec === old) baseFragSpec = next
  }

  internal fun onInputBaseTextColorCommitted(color: Int) {
    if (mask and MASK_TEXT_COLOR != 0) {
      baseInputTextColor = color
      savedInputTextColor = true
    }
  }

  fun merge(addMask: Int, floats: FloatArray, ints: IntArray) {
    mask = mask or addMask
    if (addMask and MASK_OPACITY != 0) opacity = floats[0]
    if (addMask and MASK_TX != 0) txDp = floats[1]
    if (addMask and MASK_TY != 0) tyDp = floats[2]
    if (addMask and MASK_SX != 0) sx = floats[3]
    if (addMask and MASK_SY != 0) sy = floats[4]
    if (addMask and MASK_ROT != 0) rotDeg = floats[5]
    if (addMask and MASK_ORIGIN_X != 0) {
      originXUnit = ints[5]; originX = floats[12]
    }
    if (addMask and MASK_ORIGIN_Y != 0) {
      originYUnit = ints[6]; originY = floats[13]
    }
    if (addMask and MASK_BG != 0) bg = ints[0]
    if (addMask and MASK_RADIUS != 0) {
      for (k in 0..3) if (floats[6 + k] >= 0f) radiiDp[k] = floats[6 + k]
    }
    if (addMask and MASK_BORDER_COLOR != 0) borderColor = ints[1]
    if (addMask and MASK_ZINDEX != 0) zIndex = floats[10]
    if (addMask and MASK_ELEVATION != 0) elevationDp = floats[11]
    if (addMask and MASK_POINTER != 0) pointer = ints[2]
    if (addMask and MASK_HW_TEXTURE != 0) hwTexture = ints[3] != 0
    if (addMask and MASK_TEXT_COLOR != 0) textColor = ints[4]
    if (addMask and MASK_FONT_SIZE != 0) fontSizeDp = floats[14]
    if (addMask and MASK_BORDER_WIDTH != 0) borderWidthDp = floats[15]
  }

  fun mergeLayout(addMask: Int, l: Int, t: Int, w: Int, h: Int) {
    mask = mask or (addMask and MASK_LAYOUT)
    if (addMask and MASK_LEFT != 0) leftPx = l
    if (addMask and MASK_TOP != 0) topPx = t
    if (addMask and MASK_WIDTH != 0) widthPx = w
    if (addMask and MASK_HEIGHT != 0) heightPx = h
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
    if (m and MASK_BG != 0) {
      Props.writeBackground(view, st, bg)
    }
    if (m and MASK_RADIUS != 0) {
      val tl = if (radiiDp[0] >= 0f) radiiDp[0] * density else st.radii[0]
      val tr = if (radiiDp[1] >= 0f) radiiDp[1] * density else st.radii[1]
      val br = if (radiiDp[2] >= 0f) radiiDp[2] * density else st.radii[2]
      val bl = if (radiiDp[3] >= 0f) radiiDp[3] * density else st.radii[3]
      Props.writeRadii(view, st, tl, tr, br, bl)
    }
    if (m and MASK_BORDER_COLOR != 0) {
      Props.writeBorderColor(view, st, borderColor)
    }
    if (m and MASK_BORDER_WIDTH != 0) {
      if (!savedBorderWidths) {
        st.border.copyInto(baseBorderWidths)
        savedBorderWidths = true
      }
      val bwPx = (borderWidthDp * density).coerceAtLeast(0f)
      Props.writeBorderWidths(view, st, bwPx, bwPx, bwPx, bwPx)
    }
    if (m and (MASK_ZINDEX or MASK_ELEVATION) != 0) {
      val effZ = if (mask and MASK_ZINDEX != 0) zIndex else st.baseZIndex
      val effE = if (mask and MASK_ELEVATION != 0) elevationDp * density else st.baseElevation
      Props.setStacking(view, st, effZ, effE)
    }
    if (m and MASK_POINTER != 0) {
      st.pointer = pointer
    }
    if (m and MASK_HW_TEXTURE != 0 && view !is EngineScreen && st.filterLayerPaint == null) {
      val type = if (hwTexture) View.LAYER_TYPE_HARDWARE else View.LAYER_TYPE_NONE
      if (view.layerType != type) view.setLayerType(type, null)
    }
    if (m and (MASK_TEXT_COLOR or MASK_FONT_SIZE) != 0) {
      when (view) {
        is EngineInput -> {
          if (m and MASK_TEXT_COLOR != 0) {
            if (!savedInputTextColor) {
              baseInputTextColor = view.currentTextColor
              savedInputTextColor = true
            }
            if (view.currentTextColor != textColor) view.setTextColor(textColor)
          }
        }
        is EngineText -> {
          val spec = view.spec
          val frags = spec?.fragments
          if (spec != null && frags != null && frags.isNotEmpty()) {
            if (baseFragSpec !== spec || baseFragColors == null || baseFragColors!!.size != frags.size) {
              baseFragSpec = spec
              baseFragColors = IntArray(frags.size) { frags[it].color }
              baseFragSizes = FloatArray(frags.size) { frags[it].size }
            }
            var changed = false
            val sizePx = if (mask and MASK_FONT_SIZE != 0) fontSizeDp * density else -1f
            for (i in 0 until frags.size) {
              val f = frags[i]
              val nc = if (mask and MASK_TEXT_COLOR != 0) textColor else f.color
              val ns = if (sizePx > 0f) sizePx else f.size
              if (nc != f.color || ns != f.size) {
                frags[i] = f.restyled(ns, nc)
                changed = true
              }
            }
            if (changed) {
              spec.prepared = null
              view.rebuild()
            }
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
    if (m and MASK_OPACITY != 0 && view !is EngineScreen && !st.swipeOverridesAlpha) view.alpha = st.baseOpacity
    if (m and MASK_ORIGIN != 0) {
      Props.setOrigin(view, st, st.baseOriginXUnit, st.baseOriginX, st.baseOriginYUnit, st.baseOriginY)
    }
    if (m and MASK_TRANSFORM != 0 && view !is EngineScreen && !st.swipeOverridesTransform) {
      Props.setTransform(view, st, st.baseTx, st.baseTy, st.baseSx, st.baseSy, st.baseRot)
    }
    if (m and MASK_BG != 0) Props.writeBackground(view, st, st.baseBg)
    if (m and MASK_RADIUS != 0) Props.writeRadii(view, st, st.baseRadii[0], st.baseRadii[1], st.baseRadii[2], st.baseRadii[3])
    if (m and MASK_BORDER_COLOR != 0) Props.restoreBorderColor(view, st)
    if (m and MASK_BORDER_WIDTH != 0 && savedBorderWidths) {
      Props.writeBorderWidths(view, st, baseBorderWidths[0], baseBorderWidths[1], baseBorderWidths[2], baseBorderWidths[3])
      savedBorderWidths = false
    }
    if (m and (MASK_ZINDEX or MASK_ELEVATION) != 0) Props.setStacking(view, st, st.baseZIndex, st.baseElevation)
    if (m and MASK_POINTER != 0) st.pointer = st.basePointer
    if (m and MASK_HW_TEXTURE != 0 && view !is EngineScreen && st.filterLayerPaint == null) {
      val type = if (st.baseViewFlags and VIEW_FLAG_HARDWARE_TEXTURE != 0) View.LAYER_TYPE_HARDWARE else View.LAYER_TYPE_NONE
      if (view.layerType != type) view.setLayerType(type, null)
    }
    if (m and (MASK_TEXT_COLOR or MASK_FONT_SIZE) != 0) {
      when (view) {
        is EngineInput -> if (savedInputTextColor) {
          view.setTextColor(baseInputTextColor)
          savedInputTextColor = false
        }
        is EngineText -> {
          val spec = view.spec
          val frags = spec?.fragments
          val cols = baseFragColors
          val szs = baseFragSizes
          if (spec != null && frags != null && cols != null && szs != null && cols.size == frags.size) {
            var changed = false
            for (i in 0 until frags.size) {
              val f = frags[i]
              if (f.color != cols[i] || f.size != szs[i]) {
                frags[i] = f.restyled(szs[i], cols[i])
                changed = true
              }
            }
            if (changed) {
              spec.prepared = null
              view.rebuild()
            }
          }
          baseFragSpec = null
          baseFragColors = null
          baseFragSizes = null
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
    const val MASK_ELEVATION = 1 shl 7
    const val MASK_POINTER = 1 shl 8
    const val MASK_HW_TEXTURE = 1 shl 9
    const val MASK_TEXT_COLOR = 1 shl 10
    const val MASK_FONT_SIZE = 1 shl 11
    const val MASK_BORDER_WIDTH = 1 shl 12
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
  var swipeRole = 0
  /** Non-negative Direct slot index held while an exiting screen/modal finishes animating before slot reclaim. */
  var exitingSlot = -1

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
    swipeRole = 0
  }
}

/**
 * A view the mounting layer owns. It is a `ReactPointerEventsView` so that react-native-gesture-handler's orchestrator, which
 * walks the view tree itself and never asks [HitTest], skips what JavaScript's touches skip (SPEC.md, "Gestures", Android
 * contract item 3): a view with `pointerEvents` none or box-only hides its subtree, one with none or box-none is no target.
 */
interface EngineNode : ReactPointerEventsView {
  val node: NodeState

  override val pointerEvents: PointerEvents get() = GestureRules.pointerEvents(node.pointer)
}

/** Frame placement shared by the container views: children sit at the frames Yoga gave them. */
object Frames {
  private val exact = View.MeasureSpec.EXACTLY

  fun place(child: View) {
    val st = (child as EngineNode).node
    if (!st.hasFrame) return
    child.measure(View.MeasureSpec.makeMeasureSpec(st.w, exact), View.MeasureSpec.makeMeasureSpec(st.h, exact))
    child.layout(st.l, st.t, st.r, st.b)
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
      if (c.isLayoutRequested || c.left != st.l || c.top != st.t || c.right != st.r || c.bottom != st.b) place(c)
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
        return
      }
      view = view.parent as? View
    }
  }

  /** Children with a non-default zIndex or elevation; 0 means plain insertion order everywhere. */
  private var stacked = 0
  private var orderDirty = true
  private var drawOrder = IntArray(0)
  private var hitOrder = IntArray(0)

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(node.w, node.h)
    Frames.measureChildren(this)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    Frames.layoutChildren(this)
  }

  // `pointerEvents`: none excludes this view and its entire subtree from Android's native touch dispatch (matching HitTest
  // and ReactViewGroup — otherwise a hidden `pointerEvents="none"` overlay above another screen/tab swallows native EditText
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
  }

  override fun onViewRemoved(child: View) {
    super.onViewRemoved(child)
    orderDirty = true
    if (isStacked(child)) stackingChanged(true, false, countOnly = true)
  }

  /** A child's zIndex/elevation changed (called by Props for attached children). */
  fun stackingChanged(was: Boolean, now: Boolean, countOnly: Boolean = false) {
    orderDirty = true
    if (was != now) stacked += if (now) 1 else -1
    if (!countOnly) invalidate()
    val enable = stacked > 0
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
}
