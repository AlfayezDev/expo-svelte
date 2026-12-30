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
import expo.modules.svelteengine.BoxStyle
import expo.modules.svelteengine.ListAnchorCoreJni
import expo.modules.svelteengine.Props
import expo.modules.svelteengine.SvelteEngineNative
import expo.modules.svelteengine.VIEW_FLAG_SCROLL_EVENTS
import expo.modules.svelteengine.ViewProps
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Native anchor-based virtualized list view (`Kind.List = 20`) powered by shared C++20
 * `core/rules/ListAnchorCore.h` via [ListAnchorCoreJni].
 *
 * Uses pre-allocated flat primitive JNI buffers so scroll and fling frames perform zero
 * Kotlin/JNI heap allocations while preserving exact `(anchorKey, anchorOffsetPx)` invariance.
 */
class EngineList(context: Context) : EngineView(context), EngineScrollable {
  var native: SvelteEngineNative? = null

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

  private var anchorHandle: Long = ListAnchorCoreJni.create()
  private var totalCount = 0
  private var estimatedItemPx = 96f
  private var alignToEnd = false
  private var keyboardInsetPx = 0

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
  private var lastEdgeClamp = ListAnchorCoreJni.EDGE_CLAMP_NONE
  private var lastConsumedDeltaPx = 0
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
  private var heldEdgeClamp = ListAnchorCoreJni.EDGE_CLAMP_NONE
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

  // Pre-allocated zero-alloc JNI buffers for ListAnchorCore::layout & DirectEngineCore offset sync
  private var mountedInts = IntArray(32 * 3)
  private var mountedKeyHashes = LongArray(32)
  private var mountedSizes = FloatArray(32)
  private val summaryInts = IntArray(ListAnchorCoreJni.SUMMARY_INTS)
  private val summaryFloats = FloatArray(ListAnchorCoreJni.SUMMARY_FLOATS)
  private var placedSlots = IntArray(32)
  private var placedStarts = FloatArray(32)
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

  /** Releases the underlying C++20 `ListAnchorCore` handle when the list view is deleted or torn down. */
  fun destroy() {
    stopFling(emitEnd = false)
    recycleTracker()
    removeCallbacks(thumbHideRunnable)
    val h = anchorHandle
    if (h != 0L) {
      anchorHandle = 0L
      ListAnchorCoreJni.destroy(h)
    }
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
        if (!performScrollStep(delta, signedVel)) return
        if (lastEdgeClamp != ListAnchorCoreJni.EDGE_CLAMP_NONE) {
          // Hit the edge of JS's mounted window: pause scroller and save velocity to resume on commit.
          heldEdgeClamp = lastEdgeClamp
          heldResumeVelocity = signedVel
          scroller.abortAnimation()
          flingRunning = false
          return
        }
        if (lastConsumedDeltaPx == 0) {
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
    val h = anchorHandle
    if (h == 0L) return
    val prevTotal = totalCount
    totalCount = v.listTotalCount
    estimatedItemPx = max(1f, v.listEstimatedItemPx)
    val flags = v.listFlags
    horizontal = (flags and ListAnchorCoreJni.FLAG_HORIZONTAL) != 0
    alignToEnd = (flags and ListAnchorCoreJni.FLAG_ALIGN_TO_END) != 0
    showsIndicator = (flags and ListAnchorCoreJni.FLAG_SHOWS_INDICATOR) != 0
    scrollEnabled = (flags and ListAnchorCoreJni.FLAG_SCROLL_ENABLED) != 0
    keyboardDismiss = (flags and ListAnchorCoreJni.FLAG_KEYBOARD_DISMISS) != 0
    overScrollMode = if ((flags and ListAnchorCoreJni.FLAG_OVERSCROLL_NEVER) != 0) OVER_SCROLL_NEVER else OVER_SCROLL_IF_CONTENT_SCROLLS

    var setJump = false
    var jumpIdx = -1
    var jumpAlign = 0f
    if ((create || !initialIndexApplied) && v.listInitialIndex >= 0 && v.listInitialIndex < totalCount) {
      setJump = true
      jumpIdx = v.listInitialIndex
      jumpAlign = if (alignToEnd && v.listInitialIndex == totalCount - 1) 1f else 0f
      initialIndexApplied = true
    }

    val resetEmpty = totalCount == 0 && prevTotal > 0
    ListAnchorCoreJni.configure(
      handle = h,
      totalCount = totalCount,
      estimatedItemPx = estimatedItemPx,
      padStartPx = v.listPadStartPx,
      padEndPx = v.listPadEndPx,
      overscan = v.listOverscan,
      alignToEnd = alignToEnd,
      resetEmpty = resetEmpty,
      setPinnedToEnd = create,
      pinnedToEnd = alignToEnd,
      setPendingJump = setJump,
      pendingJumpIndex = jumpIdx,
      pendingJumpAlign = jumpAlign,
    )
    markLayoutDirty()
  }

  fun markLayoutDirty() {
    layoutDirty = true
  }

  /** Called ONCE per mounting batch after all child inserts/removes/layouts finish. */
  fun onBatchComplete() {
    if (!isAttachedToWindow) return
    if (layoutDirty) {
      layoutDirty = false
      relayout(0, stickyBiasVelocity, emitEvents = true)
    }
    maybeResumeHeldFling()
  }

  fun setKeyboardInsetPx(px: Int) {
    val h = anchorHandle
    if (h == 0L) return
    val clamped = max(0, px)
    if (keyboardInsetPx == clamped) return
    keyboardInsetPx = clamped
    ListAnchorCoreJni.setKeyboardInset(h, clamped.toFloat())
    relayout(0, 0f, emitEvents = true)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    // applyPlacement() measures only placed rows once on demand; avoid eagerly measuring every child (including unplaced rows) twice.
    setMeasuredDimension(node.w, node.h)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    if (!changed && !layoutDirty) return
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

  override fun drawChild(canvas: Canvas, child: View, drawingTime: Long): Boolean {
    // Hardware RecordingCanvas.quickReject() always returns false; skip unplaced and viewport-culled overscan rows
    // so HWUI only records DisplayLists for rows that actually intersect the list viewport.
    val st = (child as? EngineNode)?.node
    if (st != null && (st.listUnplaced || st.listDrawCulled)) return false
    return super.drawChild(canvas, child, drawingTime)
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

  private fun ensureScratchCapacity(count: Int) {
    if (mountedKeyHashes.size < count) {
      val cap = max(count, mountedKeyHashes.size * 2)
      mountedInts = IntArray(cap * 3)
      mountedKeyHashes = LongArray(cap)
      mountedSizes = FloatArray(cap)
    }
    if (placedSlots.size < count) {
      val cap = max(count, placedSlots.size * 2)
      placedSlots = IntArray(cap)
      placedStarts = FloatArray(cap)
    }
  }

  private fun relayout(scrollDeltaPx: Int, velocityPxPerSec: Float, emitEvents: Boolean): Boolean {
    val h = anchorHandle
    val vp = viewportPx()
    if (h == 0L || vp <= 0) return false
    val n = childCount
    ensureScratchCapacity(max(32, n))

    var mCount = 0
    for (i in 0 until n) {
      val c = getChildAt(i)
      val st = (c as? EngineNode)?.node ?: continue
      if (!st.hasFrame || c.visibility == View.GONE) continue
      val base = mCount * 3
      mountedInts[base] = i
      mountedInts[base + 1] = st.listRole
      mountedInts[base + 2] = st.listItemIndex
      mountedKeyHashes[mCount] = ListAnchorCoreJni.hashItemKey(st.listItemKey)
      mountedSizes[mCount] = (if (horizontal) st.w else st.h).toFloat()
      mCount++
    }

    val placedCount = ListAnchorCoreJni.layout(
      handle = h,
      viewportPx = vp.toFloat(),
      scrollDeltaPx = scrollDeltaPx.toFloat(),
      velocityPxPerSec = velocityPxPerSec,
      density = density,
      mountedCount = mCount,
      mountedInts = mountedInts,
      mountedKeyHashes = mountedKeyHashes,
      mountedSizes = mountedSizes,
      outSummaryInts = summaryInts,
      outSummaryFloats = summaryFloats,
      outPlacedSlots = placedSlots,
      outPlacedStarts = placedStarts,
    )

    applyPlacement(n, placedCount)
    currentScrollOffsetPx = summaryFloats[0].roundToInt()
    currentContentExtentPx = summaryFloats[1].roundToInt()
    lastConsumedDeltaPx = summaryFloats[2].roundToInt()
    val firstVis = summaryInts[1]
    val lastVis = summaryInts[2]
    val reqStart = summaryInts[3]
    val reqEnd = summaryInts[4]
    currentIsAtEnd = summaryInts[5] != 0
    lastEdgeClamp = summaryInts[6]

    // Synchronous UI-thread scroll listeners (MotionGraph + KeyboardDrive)
    if (horizontal) {
      motionScrollListener?.invoke(currentScrollOffsetPx, 0)
    } else {
      motionScrollListener?.invoke(0, currentScrollOffsetPx)
    }
    endWatcher?.invoke()

    if (emitEvents) {
      emitRangeIfNeeded(reqStart, reqEnd, firstVis, lastVis, currentIsAtEnd, lastEdgeClamp, velocityPxPerSec)
      if (scrollDeltaPx != 0) {
        emitScrollThrottled(velocityPxPerSec)
      }
    }
    return true
  }

  private fun applyPlacement(childCountNow: Int, placedCount: Int) {
    if (placedMask.size < childCountNow) placedMask = BooleanArray(max(childCountNow, placedMask.size * 2))
    for (i in 0 until childCountNow) placedMask[i] = false

    val minTagsCap = max(placedCount, childCountNow)
    if (offsetTags.size < minTagsCap) {
      val cap = max(minTagsCap, offsetTags.size * 2)
      offsetTags = IntArray(cap)
      offsetXDp = FloatArray(cap)
      offsetYDp = FloatArray(cap)
    }

    var syncCount = 0
    var needInvalidate = showsIndicator && thumbAlpha > 0.01f
    val exact = MeasureSpec.EXACTLY
    val vpSpan = if (horizontal) width else height
    for (k in 0 until placedCount) {
      val idx = placedSlots[k]
      if (idx < 0 || idx >= childCountNow) continue
      placedMask[idx] = true
      val c = getChildAt(idx)
      val st = (c as? EngineNode)?.node ?: continue
      val cw = st.w
      val ch = st.h
      val startPx = placedStarts[k].roundToInt()
      val l = if (horizontal) startPx else st.l
      val t = if (horizontal) st.t else startPx
      val r = l + cw
      val b = t + ch
      val rowBatchDirty = st.layoutBatchGen != 0
      st.layoutBatchGen = 0
      val wasUnplaced = st.listUnplaced
      val wasDrawCulled = st.listDrawCulled
      st.listUnplaced = false
      val inViewport =
        if (vpSpan <= 0 || st.transformed || st.reanimated != null || c.elevation > 0f) {
          true
        } else if (horizontal) {
          val tx = c.translationX
          (r + tx) > 0f && (l + tx) < vpSpan
        } else {
          val ty = c.translationY
          (b + ty) > 0f && (t + ty) < vpSpan
        }
      st.listDrawCulled = !inViewport
      val visEdgeChanged = wasUnplaced || (wasDrawCulled != st.listDrawCulled)
      val layoutDirty = rowBatchDirty || c.isLayoutRequested || c.measuredWidth != cw || c.measuredHeight != ch
      if (layoutDirty) {
        c.measure(MeasureSpec.makeMeasureSpec(cw, exact), MeasureSpec.makeMeasureSpec(ch, exact))
      }
      if (layoutDirty || c.left != l || c.top != t || c.right != r || c.bottom != b) {
        // Pure scroll translation with unchanged dimensions: use RenderNode offset (like Android RecyclerView)
        // instead of `c.layout()`, avoiding recursive `Frames.layoutChildren()` and child display-list invalidation.
        if (!layoutDirty && (c.right - c.left) == cw && (c.bottom - c.top) == ch) {
          val dx = l - c.left
          val dy = t - c.top
          if (dx != 0) c.offsetLeftAndRight(dx)
          if (dy != 0) c.offsetTopAndBottom(dy)
          if (visEdgeChanged) needInvalidate = true
        } else {
          c.layout(l, t, r, b)
          needInvalidate = true
        }
      } else if (visEdgeChanged) {
        needInvalidate = true
      }
      if (st.transformed) Props.applyPivot(c, st)
      if (st.tag != 0) {
        offsetTags[syncCount] = st.tag
        offsetXDp[syncCount] = l * invDensity
        offsetYDp[syncCount] = t * invDensity
        syncCount++
      }
    }

    // Move unplaced children (e.g. header when scrolled past top, or rows awaiting unmount) offscreen cleanly without recursive child layout.
    for (i in 0 until childCountNow) {
      if (!placedMask[i]) {
        val c = getChildAt(i)
        val st = (c as? EngineNode)?.node ?: continue
        val wasUnplaced = st.listUnplaced
        st.listUnplaced = true
        st.listDrawCulled = false
        if (st.layoutBatchGen != 0) {
          st.layoutBatchGen = 0
          c.requestLayout()
        }
        val off = -100000
        val dx = st.l - c.left
        val dy = off - c.top
        if (dx != 0) c.offsetLeftAndRight(dx)
        if (dy != 0) c.offsetTopAndBottom(dy)
        if (!wasUnplaced) needInvalidate = true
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
    if (needInvalidate) invalidate()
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

  private fun performScrollStep(deltaPx: Int, velocityPxPerSec: Float): Boolean {
    awakenThumb()
    updateStickyVelocity(deltaPx, velocityPxPerSec)
    return relayout(deltaPx, stickyBiasVelocity, emitEvents = true)
  }

  private fun maybeResumeHeldFling() {
    if (heldEdgeClamp == ListAnchorCoreJni.EDGE_CLAMP_NONE) return
    val h = anchorHandle
    if (h == 0L) return
    val vel = heldResumeVelocity
    val prevClamp = heldEdgeClamp
    var minIdx = Int.MAX_VALUE
    var maxIdx = Int.MIN_VALUE
    for (i in 0 until childCount) {
      val st = (getChildAt(i) as? EngineNode)?.node ?: continue
      if (st.listRole == ListAnchorCoreJni.ROLE_ROW && st.listItemIndex >= 0) {
        if (st.listItemIndex < minIdx) minIdx = st.listItemIndex
        if (st.listItemIndex > maxIdx) maxIdx = st.listItemIndex
      }
    }
    val anchorIndex = ListAnchorCoreJni.getAnchorIndex(h)
    val canResume = when (prevClamp) {
      ListAnchorCoreJni.EDGE_CLAMP_TOP_MOUNTED -> minIdx < anchorIndex || minIdx == 0
      ListAnchorCoreJni.EDGE_CLAMP_BOTTOM_MOUNTED -> maxIdx > anchorIndex || maxIdx >= totalCount - 1
      else -> false
    }
    if (!canResume) return
    heldEdgeClamp = ListAnchorCoreJni.EDGE_CLAMP_NONE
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
    heldEdgeClamp = ListAnchorCoreJni.EDGE_CLAMP_NONE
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
    engineRoot()?.cancelActiveTouch()
    EngineSwipeRow.closeActiveExcept(null)
    if (keyboardDismiss) {
      (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)
        ?.hideSoftInputFromWindow(windowToken, 0)
    }
    awakenThumb()
    emitScrollLifecycle(1, 0f)
  }

  private fun emitRangeIfNeeded(
    reqStart: Int,
    reqEnd: Int,
    firstVis: Int,
    lastVis: Int,
    isAtEnd: Boolean,
    edgeClamp: Int,
    velocityPxPerSec: Float,
  ) {
    val tag = node.tag
    if (tag == 0) return
    val changed = reqStart != lastSentReqStart ||
      reqEnd != lastSentReqEnd ||
      firstVis != lastSentFirstVis ||
      lastVis != lastSentLastVis ||
      isAtEnd != lastSentAtEnd ||
      totalCount != lastSentTotalCount ||
      edgeClamp != ListAnchorCoreJni.EDGE_CLAMP_NONE
    if (!changed) return
    lastSentReqStart = reqStart
    lastSentReqEnd = reqEnd
    lastSentFirstVis = firstVis
    lastSentLastVis = lastVis
    lastSentAtEnd = isAtEnd
    lastSentTotalCount = totalCount
    native?.dispatchListRange(
      tag = tag,
      reqStart = reqStart,
      reqEnd = reqEnd,
      firstVisible = firstVis,
      lastVisible = lastVis,
      scrollOffsetDp = currentScrollOffsetPx * invDensity,
      contentExtentDp = currentContentExtentPx * invDensity,
      viewportDp = viewportPx() * invDensity,
      velocityDpPerSec = velocityPxPerSec * invDensity,
      isAtEnd = isAtEnd,
      totalCount = totalCount,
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
    // Keep DirectEngineCore scroll offset synced via leaf-lock without waking JS when no scroll listener is attached.
    if ((node.viewFlags and VIEW_FLAG_SCROLL_EVENTS) == 0) {
      if (horizontal) n.updateScrollState(tag, offDp, 0f) else n.updateScrollState(tag, 0f, offDp)
      return
    }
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
    val h = anchorHandle
    if (h == 0L || totalCount <= 0) return
    val clamped = index.coerceIn(0, totalCount - 1)
    val clampedAlign = align.coerceIn(0f, 1f)
    val pinned = alignToEnd && clamped == totalCount - 1 && clampedAlign >= 0.9f
    ListAnchorCoreJni.setPendingJump(h, clamped, clampedAlign, pinned)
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
      val est = max(1f, estimatedItemPx)
      val estIdx = (target / est).toInt().coerceIn(0, max(0, totalCount - 1))
      scrollToIndexPx(estIdx, 0f, animated)
    }
  }

  override fun scrollToEndPx(animated: Boolean) {
    if (totalCount <= 0) return
    scrollToIndexPx(totalCount - 1, 1f, animated)
  }

  override fun adjustScrollOffsetPx(dx: Int, dy: Int) {
    val delta = if (horizontal) dx else dy
    if (delta == 0) return
    performScrollStep(delta, 0f)
  }

  private fun recycleTracker() {
    tracker?.recycle()
    tracker = null
  }
}
