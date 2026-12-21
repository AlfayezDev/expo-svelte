package expo.modules.svelteengine.views

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.SystemClock
import android.view.Choreographer
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.inputmethod.InputMethodManager
import android.widget.OverScroller
import com.swmansion.gesturehandler.core.NativeViewGestureHandler.NativeViewGestureHandlerHook
import expo.modules.svelteengine.BoxStyle
import expo.modules.svelteengine.ListAnchorRules
import expo.modules.svelteengine.Props
import expo.modules.svelteengine.SvelteEngineNative
import expo.modules.svelteengine.ViewProps
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Native anchor-based virtualized list view (`Kind.List = 20`) powered by [ListAnchorRules].
 *
 * Native `(anchorKey, anchorOffsetPx)` layout manager:
 * - Lays out mounted children edge-to-edge around the anchor using their exact Yoga heights.
 * - Preserves `anchorKey` and `anchorOffsetPx` across top prepends (0px jump).
 * - Clamps flings at mounted edges while preserving momentum to resume once JS commits `[reqStart, reqEnd]`.
 * - Integrates with `ScrollDrive`, `KeyboardDrive`, and `DirectEngineCore::getBoundingClientRect`.
 */
class EngineList(context: Context) : EngineView(context), EngineScrollable, NativeViewGestureHandlerHook {
  var native: SvelteEngineNative? = null

  /** Synchronous UI-thread scroll listener for `ScrollDrive` bindings (`scrollX`, `scrollY` px). */
  var driveListener: ((Int, Int) -> Unit)? = null
  /** Synchronous UI-thread scroll listener for `MotionGraph` bindings (`scrollX`, `scrollY` px). */
  var motionScrollListener: ((Int, Int) -> Unit)? = null

  /** Synchronous UI-thread end-visibility watcher for `KeyboardDrive` (`onEndVisible`). */
  var endWatcher: (() -> Unit)? = null

  private val density = resources.displayMetrics.density.let { if (it > 0f) it else 1f }
  private val invDensity = 1f / density
  private val vc = ViewConfiguration.get(context)
  private val touchSlopPx = vc.scaledTouchSlop.toFloat()
  private val minFlingVel = vc.scaledMinimumFlingVelocity.toFloat()
  private val maxFlingVel = vc.scaledMaximumFlingVelocity.toFloat()

  val anchor = ListAnchorRules.AnchorState()

  private var horizontal = false
  private var scrollEnabled = true
  private var showsIndicator = true
  private var keyboardDismiss = false
  private var initialIndexApplied = false

  // Latest layout result metrics (px)
  var currentScrollOffsetPx = 0
    private set
  var currentContentExtentPx = 0
    private set
  var currentIsAtEnd = true
    private set
  val currentScrollXPx: Int get() = if (horizontal) currentScrollOffsetPx else 0
  val currentScrollYPx: Int get() = if (horizontal) 0 else currentScrollOffsetPx

  // Touch & fling state
  private val scroller = OverScroller(context)
  private var dragging = false
  private var flinging = false
  private var flingRunning = false
  private var activePointerId = MotionEvent.INVALID_POINTER_ID
  private var downX = 0f
  private var downY = 0f
  private var lastAxis = 0f
  private var lastScrollerPos = 0
  /** Sticky smoothed travel velocity (px/s) for directional overscan to avoid window oscillation mid-drag and end-of-fling rebalance churn. */
  private var stickyBiasVelocity = 0f
  private var heldEdgeClamp = ListAnchorRules.EDGE_CLAMP_NONE
  private var heldResumeVelocity = 0f
  private var tracker: VelocityTracker? = null

  // Coalesced range dispatch tracking (avoid redundant wakeups when window didn't change)
  private var lastSentReqStart = Int.MIN_VALUE
  private var lastSentReqEnd = Int.MIN_VALUE
  private var lastSentFirstVis = Int.MIN_VALUE
  private var lastSentLastVis = Int.MIN_VALUE
  private var lastSentAtEnd = false
  private var lastSentTotalCount = -1
  private var lastScrollEventMs = 0L

  // Reusable zero-alloc scratch buffers for layout & DirectEngineCore offset sync
  private val mountedScratch = ArrayList<ListAnchorRules.MountedItem>(32)
  private var placedMask = BooleanArray(32)
  private var offsetTags = IntArray(32)
  private var offsetXDp = FloatArray(32)
  private var offsetYDp = FloatArray(32)
  private var layoutDirty = false

  // Minimal translucent Android scrollbar thumb
  private val thumbPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x55888888 }
  private val thumbRect = RectF()
  private var thumbAlpha = 0f
  private val thumbHideRunnable = Runnable {
    thumbAlpha = 0f
    invalidate()
  }

  init {
    hidesOverflow = true
    setWillNotDraw(false)
  }

  private val flingCallback = object : Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      if (!flingRunning) return
      if (!scroller.computeScrollOffset()) {
        flingRunning = false
        if (flinging) {
          flinging = false
          emitScrollLifecycle(4, 0f)
        }
        scheduleThumbFade()
        return
      }
      val cur = if (horizontal) scroller.currX else scroller.currY
      val delta = cur - lastScrollerPos
      lastScrollerPos = cur
      val dirSign = if (scroller.finalY > scroller.startY || scroller.finalX > scroller.startX) 1f else -1f
      val signedVel = scroller.currVelocity * dirSign

      if (delta != 0) {
        val res = performScrollStep(delta, signedVel) ?: return
        if (res.edgeClamp != ListAnchorRules.EDGE_CLAMP_NONE) {
          // Hit the edge of JS's mounted window: pause scroller and save velocity to resume on commit.
          heldEdgeClamp = res.edgeClamp
          heldResumeVelocity = signedVel
          scroller.abortAnimation()
          flingRunning = false
          return
        }
        if (res.consumedDeltaPx == 0) {
          // Reached the true start or true end of the dataset: stop fling cleanly.
          scroller.abortAnimation()
          flingRunning = false
          if (flinging) {
            flinging = false
            emitScrollLifecycle(4, 0f)
          }
          scheduleThumbFade()
          return
        }
      }
      Choreographer.getInstance().postFrameCallback(this)
    }
  }

  fun apply(v: ViewProps, create: Boolean) {
    val prevTotal = anchor.totalCount
    anchor.totalCount = v.listTotalCount
    anchor.estimatedItemPx = max(1, v.listEstimatedItemPx.roundToInt())
    anchor.updatePadStartPx(v.listPadStartPx.roundToInt())
    anchor.padEndPx = v.listPadEndPx.roundToInt()
    anchor.overscan = v.listOverscan
    val flags = v.listFlags
    horizontal = (flags and ListAnchorRules.FLAG_HORIZONTAL) != 0
    anchor.alignToEnd = (flags and ListAnchorRules.FLAG_ALIGN_TO_END) != 0
    showsIndicator = (flags and ListAnchorRules.FLAG_SHOWS_INDICATOR) != 0
    scrollEnabled = (flags and ListAnchorRules.FLAG_SCROLL_ENABLED) != 0
    keyboardDismiss = (flags and ListAnchorRules.FLAG_KEYBOARD_DISMISS) != 0
    overScrollMode = if ((flags and ListAnchorRules.FLAG_OVERSCROLL_NEVER) != 0) OVER_SCROLL_NEVER else OVER_SCROLL_IF_CONTENT_SCROLLS

    if (create) {
      anchor.pinnedToEnd = anchor.alignToEnd
    }
    if ((create || !initialIndexApplied) && v.listInitialIndex >= 0 && v.listInitialIndex < anchor.totalCount) {
      anchor.pendingJumpIndex = v.listInitialIndex
      anchor.pendingJumpAlign = if (anchor.alignToEnd && v.listInitialIndex == anchor.totalCount - 1) 1f else 0f
      initialIndexApplied = true
    }

    if (anchor.totalCount == 0 && prevTotal > 0) {
      anchor.resetForEmpty()
    }
    markLayoutDirty()
  }

  fun markLayoutDirty() {
    layoutDirty = true
  }

  /** Called ONCE per mounting batch after all child inserts/removes/layouts finish. */
  fun onBatchComplete() {
    if (!layoutDirty && !isAttachedToWindow) return
    layoutDirty = false
    relayout(0, stickyBiasVelocity, emitEvents = true)
    maybeResumeHeldFling()
  }

  fun setKeyboardInsetPx(px: Int) {
    val clamped = max(0, px)
    if (anchor.keyboardInsetPx == clamped) return
    anchor.keyboardInsetPx = clamped
    relayout(0, 0f, emitEvents = true)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(node.w, node.h)
    Frames.measureChildren(this)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    layoutDirty = false
    relayout(0, stickyBiasVelocity, emitEvents = true)
  }

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    layoutDirty = true
  }

  override fun onViewRemoved(child: View) {
    super.onViewRemoved(child)
    layoutDirty = true
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    stopFling(emitEnd = false)
    recycleTracker()
    removeCallbacks(thumbHideRunnable)
  }

  override fun dispatchDraw(canvas: Canvas) {
    val saved = canvas.save()
    if (!BoxStyle.clipToPaddingBox(this, node, canvas)) {
      val widths = node.border
      canvas.clipRect(widths[0], widths[1], width - widths[2], height - widths[3])
    }
    super.dispatchDraw(canvas)
    if (showsIndicator && thumbAlpha > 0.01f) {
      drawScrollThumb(canvas)
    }
    canvas.restoreToCount(saved)
  }

  private fun drawScrollThumb(canvas: Canvas) {
    val vp = viewportPx()
    val extent = currentContentExtentPx
    if (vp <= 0 || extent <= vp + 4) return
    val thickness = 3.5f * density
    val margin = 2f * density
    val minLen = 28f * density
    val ratio = vp.toFloat() / extent.toFloat()
    val len = max(minLen, vp * ratio)
    val maxScroll = max(1, extent - vp)
    val frac = (currentScrollOffsetPx.toFloat() / maxScroll.toFloat()).coerceIn(0f, 1f)
    val pos = frac * max(0f, vp - len)
    thumbPaint.alpha = (thumbAlpha * 96f).roundToInt().coerceIn(0, 255)
    if (horizontal) {
      thumbRect.set(pos, height - margin - thickness, pos + len, height - margin)
    } else {
      thumbRect.set(width - margin - thickness, pos, width - margin, pos + len)
    }
    canvas.drawRoundRect(thumbRect, thickness * 0.5f, thickness * 0.5f, thumbPaint)
  }

  private fun awakenThumb() {
    if (!showsIndicator) return
    removeCallbacks(thumbHideRunnable)
    if (thumbAlpha != 1f) {
      thumbAlpha = 1f
      invalidate()
    }
  }

  private fun scheduleThumbFade() {
    if (!showsIndicator || thumbAlpha <= 0f) return
    removeCallbacks(thumbHideRunnable)
    postDelayed(thumbHideRunnable, 450L)
  }

  private fun viewportPx(): Int = if (horizontal) width else height

  private fun relayout(scrollDeltaPx: Int, velocityPxPerSec: Float, emitEvents: Boolean): ListAnchorRules.LayoutResult? {
    val vp = viewportPx()
    if (vp <= 0) return null
    mountedScratch.clear()
    val n = childCount
    for (i in 0 until n) {
      val c = getChildAt(i)
      val st = (c as? EngineNode)?.node ?: continue
      if (!st.hasFrame || c.visibility == View.GONE) continue
      val size = if (horizontal) st.w else st.h
      mountedScratch.add(
        ListAnchorRules.MountedItem(
          slotIndex = i,
          role = st.listRole,
          itemIndex = st.listItemIndex,
          itemKey = st.listItemKey ?: "",
          sizePx = size,
        )
      )
    }

    val res = ListAnchorRules.layout(
      state = anchor,
      viewportPx = vp,
      mounted = mountedScratch,
      scrollDeltaPx = scrollDeltaPx,
      velocityPxPerSec = velocityPxPerSec,
      density = density,
    )

    applyPlacement(n, res)
    currentScrollOffsetPx = res.scrollOffsetPx
    currentContentExtentPx = res.contentExtentPx
    currentIsAtEnd = res.isAtEnd

    // Synchronous UI-thread scroll listeners (ScrollDrive + MotionGraph + KeyboardDrive)
    if (horizontal) {
      driveListener?.invoke(currentScrollOffsetPx, 0)
      motionScrollListener?.invoke(currentScrollOffsetPx, 0)
    } else {
      driveListener?.invoke(0, currentScrollOffsetPx)
      motionScrollListener?.invoke(0, currentScrollOffsetPx)
    }
    endWatcher?.invoke()

    if (emitEvents) {
      emitRangeIfNeeded(res, velocityPxPerSec)
      if (scrollDeltaPx != 0) {
        emitScrollThrottled(velocityPxPerSec)
      }
    }
    return res
  }

  private fun applyPlacement(childCountNow: Int, res: ListAnchorRules.LayoutResult) {
    if (placedMask.size < childCountNow) placedMask = BooleanArray(max(childCountNow, placedMask.size * 2))
    for (i in 0 until childCountNow) placedMask[i] = false

    val placed = res.placed
    val pCount = placed.size
    if (offsetTags.size < pCount) {
      val cap = max(pCount, offsetTags.size * 2)
      offsetTags = IntArray(cap)
      offsetXDp = FloatArray(cap)
      offsetYDp = FloatArray(cap)
    }

    var syncCount = 0
    val exact = MeasureSpec.EXACTLY
    for (k in 0 until pCount) {
      val item = placed[k]
      val idx = item.slotIndex
      if (idx < 0 || idx >= childCountNow) continue
      placedMask[idx] = true
      val c = getChildAt(idx)
      val st = (c as? EngineNode)?.node ?: continue
      val cw = st.w
      val ch = st.h
      val l = if (horizontal) item.startPx else st.l
      val t = if (horizontal) st.t else item.startPx
      val r = l + cw
      val b = t + ch
      if (c.isLayoutRequested || c.measuredWidth != cw || c.measuredHeight != ch) {
        c.measure(MeasureSpec.makeMeasureSpec(cw, exact), MeasureSpec.makeMeasureSpec(ch, exact))
      }
      if (c.left != l || c.top != t || c.right != r || c.bottom != b) {
        c.layout(l, t, r, b)
      }
      if (st.transformed) Props.applyPivot(c, st)
      if (st.tag != 0) {
        offsetTags[syncCount] = st.tag
        offsetXDp[syncCount] = l * invDensity
        offsetYDp[syncCount] = t * invDensity
        syncCount++
      }
    }

    // Move unplaced children (e.g. header when scrolled past top, or rows awaiting unmount) offscreen cleanly.
    for (i in 0 until childCountNow) {
      if (!placedMask[i]) {
        val c = getChildAt(i)
        val st = (c as? EngineNode)?.node ?: continue
        val off = -100000
        if (c.top != off) {
          c.layout(st.l, off, st.l + st.w, off + st.h)
        }
        if (st.tag != 0 && syncCount < offsetTags.size) {
          offsetTags[syncCount] = st.tag
          offsetXDp[syncCount] = st.l * invDensity
          offsetYDp[syncCount] = off * invDensity
          syncCount++
        }
      }
    }

    if (syncCount > 0) {
      native?.updateListItemOffsets(syncCount, offsetTags, offsetXDp, offsetYDp)
    }
    invalidate()
  }

  private fun updateStickyVelocity(deltaPx: Int, rawVelocityPxPerSec: Float) {
    if (deltaPx == 0 && rawVelocityPxPerSec == 0f) return
    val sample = if (rawVelocityPxPerSec != 0f) rawVelocityPxPerSec else deltaPx * 60f
    // Reversing direction flips immediately; same direction preserves peak speed with gentle smoothing so overscan never oscillates mid-gesture.
    stickyBiasVelocity = if ((sample > 0f && stickyBiasVelocity < 0f) || (sample < 0f && stickyBiasVelocity > 0f)) {
      sample
    } else {
      val mag = max(abs(sample), abs(stickyBiasVelocity) * 0.92f)
      if (sample < 0f) -mag else mag
    }
  }

  private fun performScrollStep(deltaPx: Int, velocityPxPerSec: Float): ListAnchorRules.LayoutResult? {
    awakenThumb()
    updateStickyVelocity(deltaPx, velocityPxPerSec)
    return relayout(deltaPx, stickyBiasVelocity, emitEvents = true)
  }

  private fun maybeResumeHeldFling() {
    if (heldEdgeClamp == ListAnchorRules.EDGE_CLAMP_NONE) return
    val vel = heldResumeVelocity
    val prevClamp = heldEdgeClamp
    var minIdx = Int.MAX_VALUE
    var maxIdx = Int.MIN_VALUE
    for (i in 0 until childCount) {
      val st = (getChildAt(i) as? EngineNode)?.node ?: continue
      if (st.listRole == ListAnchorRules.ROLE_ROW && st.listItemIndex >= 0) {
        if (st.listItemIndex < minIdx) minIdx = st.listItemIndex
        if (st.listItemIndex > maxIdx) maxIdx = st.listItemIndex
      }
    }
    val canResume = when (prevClamp) {
      ListAnchorRules.EDGE_CLAMP_TOP_MOUNTED -> minIdx < anchor.anchorIndex || minIdx == 0
      ListAnchorRules.EDGE_CLAMP_BOTTOM_MOUNTED -> maxIdx > anchor.anchorIndex || maxIdx >= anchor.totalCount - 1
      else -> false
    }
    if (!canResume) return
    heldEdgeClamp = ListAnchorRules.EDGE_CLAMP_NONE
    heldResumeVelocity = 0f
    if (abs(vel) >= minFlingVel) {
      startFling(vel)
    } else if (flinging) {
      flinging = false
      emitScrollLifecycle(4, 0f)
      scheduleThumbFade()
    }
  }

  private fun startFling(velocityPxPerSec: Float) {
    scroller.abortAnimation()
    lastScrollerPos = 0
    val vInt = velocityPxPerSec.roundToInt()
    if (horizontal) {
      scroller.fling(0, 0, vInt, 0, -2_000_000, 2_000_000, 0, 0)
    } else {
      scroller.fling(0, 0, 0, vInt, 0, 0, -2_000_000, 2_000_000)
    }
    flinging = true
    emitScrollLifecycle(3, velocityPxPerSec)
    if (!flingRunning) {
      flingRunning = true
      Choreographer.getInstance().postFrameCallback(flingCallback)
    }
  }

  private fun stopFling(emitEnd: Boolean) {
    heldEdgeClamp = ListAnchorRules.EDGE_CLAMP_NONE
    heldResumeVelocity = 0f
    if (flingRunning) {
      flingRunning = false
      Choreographer.getInstance().removeFrameCallback(flingCallback)
    }
    if (!scroller.isFinished) scroller.abortAnimation()
    if (flinging) {
      flinging = false
      if (emitEnd) emitScrollLifecycle(4, 0f)
    }
  }

  override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
    if (!scrollEnabled || node.pointer == 1) return false
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        val caughtFling = flinging || flingRunning
        stopFling(emitEnd = true)
        activePointerId = ev.getPointerId(0)
        downX = ev.x
        downY = ev.y
        lastAxis = if (horizontal) ev.x else ev.y
        dragging = false
        recycleTracker()
        tracker = VelocityTracker.obtain().also { it.addMovement(ev) }
        if (caughtFling) {
          beginDrag(lastAxis)
          return true
        }
        return false
      }
      MotionEvent.ACTION_MOVE -> {
        if (activePointerId == MotionEvent.INVALID_POINTER_ID) return false
        val idx = ev.findPointerIndex(activePointerId)
        if (idx < 0) return false
        tracker?.addMovement(ev)
        val dx = abs(ev.getX(idx) - downX)
        val dy = abs(ev.getY(idx) - downY)
        val main = if (horizontal) dx else dy
        val cross = if (horizontal) dy else dx
        if (main >= touchSlopPx && main > cross) {
          beginDrag(if (horizontal) ev.getX(idx) else ev.getY(idx))
          return true
        }
        return false
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        activePointerId = MotionEvent.INVALID_POINTER_ID
        recycleTracker()
        return false
      }
    }
    return false
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!scrollEnabled) return super.onTouchEvent(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        if (activePointerId == MotionEvent.INVALID_POINTER_ID) {
          stopFling(emitEnd = true)
          activePointerId = event.getPointerId(0)
          downX = event.x
          downY = event.y
          lastAxis = if (horizontal) event.x else event.y
          dragging = false
          recycleTracker()
          tracker = VelocityTracker.obtain().also { it.addMovement(event) }
        }
        return true
      }
      MotionEvent.ACTION_MOVE -> {
        if (activePointerId == MotionEvent.INVALID_POINTER_ID) return false
        val idx = event.findPointerIndex(activePointerId)
        if (idx < 0) return false
        tracker?.addMovement(event)
        val cur = if (horizontal) event.getX(idx) else event.getY(idx)
        if (!dragging) {
          val dx = abs(event.getX(idx) - downX)
          val dy = abs(event.getY(idx) - downY)
          val main = if (horizontal) dx else dy
          val cross = if (horizontal) dy else dx
          if (main >= touchSlopPx && main > cross) {
            beginDrag(cur)
          } else {
            return true
          }
        }
        val delta = (lastAxis - cur).roundToInt()
        if (delta != 0) {
          lastAxis = cur
          performScrollStep(delta, delta * 60f)
        }
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        val cancelled = event.actionMasked == MotionEvent.ACTION_CANCEL
        if (dragging) {
          dragging = false
          var vel = 0f
          tracker?.let { t ->
            t.computeCurrentVelocity(1000, maxFlingVel)
            vel = if (horizontal) -t.getXVelocity(activePointerId) else -t.getYVelocity(activePointerId)
          }
          emitScrollLifecycle(2, vel)
          if (!cancelled && abs(vel) >= minFlingVel) {
            startFling(vel)
          } else {
            scheduleThumbFade()
          }
        }
        activePointerId = MotionEvent.INVALID_POINTER_ID
        recycleTracker()
        return true
      }
    }
    return super.onTouchEvent(event)
  }

  private fun beginDrag(axisPos: Float) {
    dragging = true
    lastAxis = axisPos
    parent?.requestDisallowInterceptTouchEvent(true)
    findEngineRoot()?.cancelActiveTouch()
    EngineSwipeRow.closeActiveExcept(null)
    if (keyboardDismiss) {
      (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)
        ?.hideSoftInputFromWindow(windowToken, 0)
    }
    awakenThumb()
    emitScrollLifecycle(1, 0f)
  }

  private fun emitRangeIfNeeded(res: ListAnchorRules.LayoutResult, velocityPxPerSec: Float) {
    val tag = node.tag
    if (tag == 0) return
    val changed = res.reqStart != lastSentReqStart ||
      res.reqEnd != lastSentReqEnd ||
      res.firstVisibleIndex != lastSentFirstVis ||
      res.lastVisibleIndex != lastSentLastVis ||
      res.isAtEnd != lastSentAtEnd ||
      anchor.totalCount != lastSentTotalCount ||
      res.edgeClamp != ListAnchorRules.EDGE_CLAMP_NONE
    if (!changed) return
    lastSentReqStart = res.reqStart
    lastSentReqEnd = res.reqEnd
    lastSentFirstVis = res.firstVisibleIndex
    lastSentLastVis = res.lastVisibleIndex
    lastSentAtEnd = res.isAtEnd
    lastSentTotalCount = anchor.totalCount
    native?.dispatchListRange(
      tag = tag,
      reqStart = res.reqStart,
      reqEnd = res.reqEnd,
      firstVisible = res.firstVisibleIndex,
      lastVisible = res.lastVisibleIndex,
      scrollOffsetDp = res.scrollOffsetPx * invDensity,
      contentExtentDp = res.contentExtentPx * invDensity,
      viewportDp = viewportPx() * invDensity,
      velocityDpPerSec = velocityPxPerSec * invDensity,
      isAtEnd = res.isAtEnd,
      totalCount = anchor.totalCount,
    )
  }

  private fun emitScrollThrottled(velocityPxPerSec: Float) {
    val now = SystemClock.uptimeMillis()
    if (now - lastScrollEventMs < 16L) return
    lastScrollEventMs = now
    emitScrollLifecycle(0, velocityPxPerSec)
  }

  private fun emitScrollLifecycle(kind: Int, velocityPxPerSec: Float) {
    val tag = node.tag
    val n = native ?: return
    if (tag == 0) return
    val offDp = currentScrollOffsetPx * invDensity
    val extDp = currentContentExtentPx * invDensity
    val wDp = width * invDensity
    val hDp = height * invDensity
    val velDpMs = velocityPxPerSec * invDensity / 1000f
    if (horizontal) {
      n.dispatchScroll(tag, kind, offDp, 0f, extDp, hDp, wDp, hDp, velDpMs, 0f)
    } else {
      n.dispatchScroll(tag, kind, 0f, offDp, wDp, extDp, wDp, hDp, 0f, velDpMs)
    }
  }

  // EngineScrollable & programmatic jump commands

  fun scrollToIndexPx(index: Int, align: Float, animated: Boolean) {
    stopFling(emitEnd = false)
    stickyBiasVelocity = 0f
    if (anchor.totalCount <= 0) return
    val clamped = index.coerceIn(0, anchor.totalCount - 1)
    anchor.pendingJumpIndex = clamped
    anchor.pendingJumpAlign = align.coerceIn(0f, 1f)
    anchor.pinnedToEnd = anchor.alignToEnd && clamped == anchor.totalCount - 1 && align >= 0.9f
    relayout(0, 0f, emitEvents = true)
  }

  override fun scrollToPx(x: Int, y: Int, animated: Boolean) {
    stopFling(emitEnd = false)
    val target = if (horizontal) x else y
    if (target <= 0) {
      scrollToIndexPx(0, 0f, animated)
      return
    }
    val delta = target - currentScrollOffsetPx
    val vp = max(1, viewportPx())
    if (abs(delta) <= vp * 2) {
      performScrollStep(delta, 0f)
      emitScrollLifecycle(0, 0f)
    } else {
      // Far programmatic offset: jump to the estimated index directly.
      val est = max(1, anchor.estimatedItemPx)
      val estIdx = (target / est).coerceIn(0, max(0, anchor.totalCount - 1))
      scrollToIndexPx(estIdx, 0f, animated)
    }
  }

  override fun scrollToEndPx(animated: Boolean) {
    if (anchor.totalCount <= 0) return
    scrollToIndexPx(anchor.totalCount - 1, 1f, animated)
  }

  override fun adjustScrollOffsetPx(dx: Int, dy: Int) {
    val delta = if (horizontal) dx else dy
    if (delta == 0) return
    performScrollStep(delta, 0f)
  }

  // RNGH NativeViewGestureHandlerHook compatibility
  override fun shouldCancelRootViewGestureHandlerIfNecessary() = true
  override fun shouldStopNestedScroll() = true
  override fun shouldClearChildTouchTargets() = true
  override fun sendTouchEvent(view: View?, event: MotionEvent): Boolean = onTouchEvent(event)

  private fun recycleTracker() {
    tracker?.recycle()
    tracker = null
  }
}
