package expo.modules.svelteengine.views

import android.content.Context
import android.view.Choreographer
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import expo.modules.svelteengine.ClaimRules
import expo.modules.svelteengine.Props
import expo.modules.svelteengine.SvelteEngineNative
import expo.modules.svelteengine.SwipeRowCoreJni
import expo.modules.svelteengine.ViewProps
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.max

/**
 * Native UI-thread swipeable list row (`Kind.SwipeRow = 21`) powered by shared C++20
 * `core/rules/SwipeRowCore.h` via [SwipeRowCoreJni].
 *
 * Runs touch arbitration, critically-damped `Choreographer` spring physics, arm/disarm
 * haptics, sibling auto-close, and `DirectEventRing` callbacks on the UI thread with
 * zero per-frame Kotlin/JNI allocations.
 */
class EngineSwipeRow(context: Context) : EngineView(context), NativeClaim {
  var native: SvelteEngineNative? = null

  private val density = resources.displayMetrics.density.let { if (it > 0f) it else 1f }
  private val touchSlopPx = max(ViewConfiguration.get(context).scaledTouchSlop.toFloat(), 10f * density)
  private val failVerticalPx = 12f * density
  private val failOppositePx = 14f * density
  private val maxVelocityPx = ViewConfiguration.get(context).scaledMaximumFlingVelocity.toFloat()

  // Configured props (all lengths in px)
  private var mode = SwipeRowCoreJni.MODE_TRAY
  private var swipeEnabled = true
  private var leftWidthPx = 0f
  private var rightWidthPx = 0f
  private var armPx = 0f
  private var hysteresisPx = 12f * density
  private var pullDir = -1
  private var linearEndPx = 56f * density
  private var maxPullPx = 76f * density
  private var pullArmPx = 50f * density
  private var pullDisarmPx = 42f * density
  private var reduceMotion = false
  private var resetKey: String? = null

  // Cached child roles
  private var contentView: View? = null
  private var leftTrayView: View? = null
  private var rightTrayView: View? = null
  private var pullBadgeView: View? = null

  // Live physics & gesture state
  private var offsetPx = 0f
  private var velocityPx = 0f
  private var targetPx = 0f
  private var latchedSide = 0
  private var armedSide = 0
  private var armedPopScale = 1f

  private var dragging = false
  private var rejected = false
  private var tapToCloseArmed = false
  private var activePointerId = MotionEvent.INVALID_POINTER_ID
  private var downX = 0f
  private var downY = 0f
  private var dragStartOffsetPx = 0f
  private var tracker: VelocityTracker? = null

  private var springRunning = false
  private var lastFrameNanos = 0L

  // Pre-allocated zero-alloc JNI out-buffers
  private val releaseInts = IntArray(2)
  private val springFloats = FloatArray(2)
  private val badgeFloats = FloatArray(4)

  private val frameCallback = object : Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      if (!springRunning) return
      val dtSec = if (lastFrameNanos == 0L) 1f / 60f else ((frameTimeNanos - lastFrameNanos) * 1e-9f).coerceIn(0f, 0.05f)
      lastFrameNanos = frameTimeNanos

      val stiffness = if (mode == SwipeRowCoreJni.MODE_PULL) SwipeRowCoreJni.PULL_SPRING_STIFFNESS else SwipeRowCoreJni.SPRING_STIFFNESS
      val damping = if (mode == SwipeRowCoreJni.MODE_PULL) SwipeRowCoreJni.PULL_SPRING_DAMPING else SwipeRowCoreJni.SPRING_DAMPING
      val settled = SwipeRowCoreJni.stepSpring(offsetPx, velocityPx, targetPx, dtSec, stiffness, damping, springFloats)
      offsetPx = springFloats[0]
      velocityPx = springFloats[1]
      if (armedPopScale != 1f) {
        armedPopScale = SwipeRowCoreJni.stepPopScale(armedPopScale, dtSec)
      }
      applyVisuals()

      if (settled && abs(armedPopScale - 1f) < 0.004f) {
        springRunning = false
        armedPopScale = 1f
        offsetPx = targetPx
        velocityPx = 0f
        applyVisuals()
      } else {
        Choreographer.getInstance().postFrameCallback(this)
      }
    }
  }

  fun apply(v: ViewProps) {
    val keyChanged = SwipeRowCoreJni.shouldResetOnKey(resetKey, v.swipeResetKey)
    resetKey = v.swipeResetKey
    mode = v.swipeMode
    swipeEnabled = v.swipeEnabled
    leftWidthPx = v.swipeLeftWidthPx
    rightWidthPx = v.swipeRightWidthPx
    armPx = v.swipeArmPx
    hysteresisPx = v.swipeHysteresisPx
    pullDir = v.swipePullDir
    linearEndPx = v.swipeLinearEndPx
    maxPullPx = v.swipeMaxPullPx
    pullArmPx = v.swipePullArmPx
    pullDisarmPx = v.swipePullDisarmPx
    reduceMotion = v.swipeReduceMotion

    if (keyChanged || !swipeEnabled) {
      snapClosedImmediate()
    } else {
      syncRoles()
      applyVisuals()
    }
  }

  fun close(animated: Boolean = true) {
    if (offsetPx == 0f && latchedSide == 0 && !springRunning) return
    val wasOpen = latchedSide != 0
    latchedSide = 0
    armedSide = 0
    clearActiveIfSelf()
    if (!animated || reduceMotion) {
      stopSpring()
      offsetPx = 0f
      velocityPx = 0f
      targetPx = 0f
      applyVisuals()
    } else {
      animateTo(0f, 0f)
    }
    if (wasOpen) emitSwipe(SwipeRowCoreJni.EVENT_CLOSED, 0)
  }

  private fun snapClosedImmediate() {
    stopSpring()
    recycleTracker()
    dragging = false
    rejected = false
    tapToCloseArmed = false
    activePointerId = MotionEvent.INVALID_POINTER_ID
    offsetPx = 0f
    velocityPx = 0f
    targetPx = 0f
    latchedSide = 0
    armedSide = 0
    armedPopScale = 1f
    clearActiveIfSelf()
    syncRoles()
    applyVisuals()
  }

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    syncRoles()
    applyVisuals()
  }

  override fun onViewRemoved(child: View) {
    super.onViewRemoved(child)
    (child as? EngineNode)?.node?.let { st ->
      val hadTx = st.swipeOverridesTransform
      val hadAlpha = st.swipeOverridesAlpha
      val hadVis = st.swipeOverridesVisibility
      st.swipeOverridesTransform = false
      st.swipeOverridesAlpha = false
      st.swipeOverridesVisibility = false
      if (hadTx) Props.setTransform(child, st, st.baseTx, st.baseTy, st.baseSx, st.baseSy, st.baseRot)
      if (hadAlpha) child.alpha = st.baseOpacity
      if (hadVis && child.visibility != View.VISIBLE) child.visibility = View.VISIBLE
      if (hadTx || hadAlpha) st.reanimated?.reapply(child, st)
    }
    syncRoles()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    stopSpring()
    recycleTracker()
    clearActiveIfSelf()
  }

  fun syncRoles() {
    var content: View? = null
    var leftTray: View? = null
    var rightTray: View? = null
    var badge: View? = null
    for (i in 0 until childCount) {
      val c = getChildAt(i)
      val st = (c as? EngineNode)?.node
      st?.let {
        it.swipeOverridesTransform = false
        it.swipeOverridesAlpha = false
        it.swipeOverridesVisibility = false
      }
      val role = st?.swipeRole ?: SwipeRowCoreJni.ROLE_CONTENT
      when (role) {
        SwipeRowCoreJni.ROLE_LEFT_TRAY -> leftTray = c
        SwipeRowCoreJni.ROLE_RIGHT_TRAY -> rightTray = c
        SwipeRowCoreJni.ROLE_PULL_BADGE -> badge = c
        else -> content = c
      }
    }
    contentView = content
    leftTrayView = leftTray
    rightTrayView = rightTray
    pullBadgeView = badge
  }

  private fun applyVisuals() {
    val content = contentView
    if (content != null) {
      val st = (content as? EngineNode)?.node
      val active = offsetPx != 0f
      if (active) {
        if (st != null) st.swipeOverridesTransform = true
        if (content.translationX != offsetPx) {
          content.translationX = offsetPx
          if (st != null) st.transformed = true
        }
      } else if (st != null) {
        val wasOverriding = st.swipeOverridesTransform
        st.swipeOverridesTransform = false
        if (wasOverriding || content.translationX != st.baseTx) {
          Props.setTransform(content, st, st.baseTx, st.baseTy, st.baseSx, st.baseSy, st.baseRot)
          st.reanimated?.let { rs ->
            if (rs.mask and DirectReanimatedState.MASK_TRANSFORM != 0) {
              rs.applyMask(content, st, DirectReanimatedState.MASK_TRANSFORM)
            }
          }
        }
      } else if (content.translationX != 0f) {
        content.translationX = 0f
      }
    }

    if (mode == SwipeRowCoreJni.MODE_PULL) {
      val badge = pullBadgeView
      if (badge != null) {
        SwipeRowCoreJni.pullBadgeVisual(
          offset = offsetPx,
          pullDir = pullDir,
          pullArm = pullArmPx,
          maxPull = maxPullPx,
          density = density,
          reduceMotion = reduceMotion,
          armedPopScale = armedPopScale,
          outFloats = badgeFloats,
        )
        val opacity = badgeFloats[0]
        val scale = badgeFloats[1]
        val nudgePx = badgeFloats[2]
        val rotationDeg = badgeFloats[3]
        val wantVis = if (opacity > 0.01f) View.VISIBLE else View.INVISIBLE
        val bst = (badge as? EngineNode)?.node
        if (bst != null) {
          bst.swipeOverridesVisibility = true
          bst.swipeOverridesAlpha = true
          bst.swipeOverridesTransform = true
          expo.modules.svelteengine.Props.applyPivot(badge, bst)
          bst.transformed = scale != 1f || nudgePx != 0f || rotationDeg != 0f
        }
        if (badge.visibility != wantVis) badge.visibility = wantVis
        badge.alpha = opacity
        badge.scaleX = scale
        badge.scaleY = scale
        badge.translationX = nudgePx
        badge.rotation = rotationDeg
      }
      leftTrayView?.let {
        (it as? EngineNode)?.node?.swipeOverridesVisibility = true
        if (it.visibility != View.INVISIBLE) it.visibility = View.INVISIBLE
      }
      rightTrayView?.let {
        (it as? EngineNode)?.node?.swipeOverridesVisibility = true
        if (it.visibility != View.INVISIBLE) it.visibility = View.INVISIBLE
      }
      return
    }

    // MODE_TRAY
    leftTrayView?.let { tray ->
      val a = if (offsetPx > 0.5f) SwipeRowCoreJni.trayAlpha(offsetPx, leftWidthPx) else 0f
      val want = if (a > 0.01f) View.VISIBLE else View.INVISIBLE
      (tray as? EngineNode)?.node?.let {
        it.swipeOverridesVisibility = true
        it.swipeOverridesAlpha = true
      }
      if (tray.visibility != want) tray.visibility = want
      if (tray.alpha != a) tray.alpha = a
    }
    rightTrayView?.let { tray ->
      val a = if (offsetPx < -0.5f) SwipeRowCoreJni.trayAlpha(-offsetPx, rightWidthPx) else 0f
      val want = if (a > 0.01f) View.VISIBLE else View.INVISIBLE
      (tray as? EngineNode)?.node?.let {
        it.swipeOverridesVisibility = true
        it.swipeOverridesAlpha = true
      }
      if (tray.visibility != want) tray.visibility = want
      if (tray.alpha != a) tray.alpha = a
    }
  }

  private fun isPointInOpenTray(x: Float): Boolean {
    if (latchedSide == 1 && leftWidthPx > 0.5f && x <= leftWidthPx) return true
    if (latchedSide == -1 && rightWidthPx > 0.5f && x >= width - rightWidthPx) return true
    return false
  }

  private fun rawX(ev: MotionEvent, index: Int): Float = ev.rawX + (ev.getX(index) - ev.getX(0))

  private fun rawY(ev: MotionEvent, index: Int): Float = ev.rawY + (ev.getY(index) - ev.getY(0))

  private fun rawXAt(ev: MotionEvent, index: Int, sample: Int): Float =
    rawX(ev, index) - ClaimRules.travelSince(sample, ev.historySize, ev.getX(index)) { ev.getHistoricalX(index, it) }

  override fun claims(dx: Float, dy: Float): Boolean {
    if (!swipeEnabled || node.pointer == 1 || dragging || rejected) return false
    return SwipeRowCoreJni.shouldIntercept(
      dx = dx,
      dy = dy,
      touchSlop = touchSlopPx,
      failVertical = failVerticalPx,
      failOpposite = failOppositePx,
      enabled = swipeEnabled,
      mode = mode,
      leftWidth = leftWidthPx,
      rightWidth = rightWidthPx,
      latchedSide = latchedSide,
      pullDir = pullDir,
    ) == SwipeRowCoreJni.INTERCEPT_CLAIM
  }

  override fun claim(ev: MotionEvent, sample: Int) {
    val idx = if (activePointerId != MotionEvent.INVALID_POINTER_ID) ev.findPointerIndex(activePointerId) else 0
    val safeIdx = if (idx >= 0) idx else 0
    if (activePointerId == MotionEvent.INVALID_POINTER_ID) activePointerId = ev.getPointerId(safeIdx)
    beginDrag(rawXAt(ev, safeIdx, sample))
    if (tracker == null) tracker = VelocityTracker.obtain()
    tracker?.addMovement(ev)
  }

  override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
    if (!swipeEnabled || node.pointer == 1) return false
    // A horizontal drag claimed via NativeClaim before gesture handlers saw the move: intercept immediately so Android cancels children and routes MOVE/UP to onTouchEvent.
    if (dragging && ev.actionMasked != MotionEvent.ACTION_DOWN) return true
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        activePointerId = ev.getPointerId(0)
        downX = ev.rawX
        downY = ev.rawY
        dragStartOffsetPx = offsetPx
        dragging = false
        rejected = false
        tapToCloseArmed = (mode == SwipeRowCoreJni.MODE_TRAY && latchedSide != 0 && !isPointInOpenTray(ev.x))
        if (tapToCloseArmed) {
          // Cancel Pressable and RNGH handlers immediately on DOWN so tapping the slid-away foreground closes the tray without opening the row.
          parent?.requestDisallowInterceptTouchEvent(true)
          findEngineRoot()?.cancelActiveTouch()
        }
        recycleTracker()
        tracker = VelocityTracker.obtain().also { it.addMovement(ev) }
        return tapToCloseArmed
      }
      MotionEvent.ACTION_MOVE -> {
        if (rejected || activePointerId == MotionEvent.INVALID_POINTER_ID) return false
        val idx = ev.findPointerIndex(activePointerId)
        if (idx < 0) return false
        tracker?.addMovement(ev)
        val dx = rawX(ev, idx) - downX
        val dy = rawY(ev, idx) - downY
        val decision = SwipeRowCoreJni.shouldIntercept(
          dx = dx,
          dy = dy,
          touchSlop = touchSlopPx,
          failVertical = failVerticalPx,
          failOpposite = failOppositePx,
          enabled = swipeEnabled,
          mode = mode,
          leftWidth = leftWidthPx,
          rightWidth = rightWidthPx,
          latchedSide = latchedSide,
          pullDir = pullDir,
        )
        when (decision) {
          SwipeRowCoreJni.INTERCEPT_CLAIM -> {
            beginDrag(rawX(ev, idx))
            return true
          }
          SwipeRowCoreJni.INTERCEPT_REJECT -> {
            rejected = true
            tapToCloseArmed = false
            return false
          }
        }
        return false
      }
      MotionEvent.ACTION_UP -> {
        val shouldTapClose = tapToCloseArmed && !dragging
        tapToCloseArmed = false
        activePointerId = MotionEvent.INVALID_POINTER_ID
        recycleTracker()
        if (shouldTapClose) {
          findEngineRoot()?.cancelActiveTouch()
          close(animated = true)
          return true
        }
        return false
      }
      MotionEvent.ACTION_CANCEL -> {
        tapToCloseArmed = false
        activePointerId = MotionEvent.INVALID_POINTER_ID
        recycleTracker()
        return false
      }
    }
    return false
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!swipeEnabled) return super.onTouchEvent(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> return true
      MotionEvent.ACTION_MOVE -> {
        if (activePointerId == MotionEvent.INVALID_POINTER_ID) return false
        val idx = event.findPointerIndex(activePointerId)
        if (idx < 0) return false
        tracker?.addMovement(event)
        val curX = rawX(event, idx)
        val dx = curX - downX
        if (!dragging) {
          val dy = rawY(event, idx) - downY
          if (SwipeRowCoreJni.shouldIntercept(
              dx, dy, touchSlopPx, failVerticalPx, failOppositePx, swipeEnabled,
              mode, leftWidthPx, rightWidthPx, latchedSide, pullDir,
            ) == SwipeRowCoreJni.INTERCEPT_CLAIM
          ) {
            beginDrag(curX)
          } else {
            return true
          }
        }
        val maxDrag = max(max(leftWidthPx, rightWidthPx), width.toFloat() * 0.85f)
        offsetPx = SwipeRowCoreJni.dragOffset(
          start = dragStartOffsetPx,
          dx = curX - downX,
          mode = mode,
          leftWidth = leftWidthPx,
          rightWidth = rightWidthPx,
          maxDrag = maxDrag,
          pullDir = pullDir,
          linearEnd = linearEndPx,
          maxPull = maxPullPx,
          density = density,
        )
        val nextArmed = SwipeRowCoreJni.updateArmState(
          offset = offsetPx,
          prevArmed = armedSide,
          mode = mode,
          leftWidth = leftWidthPx,
          rightWidth = rightWidthPx,
          arm = armPx,
          hysteresis = hysteresisPx,
          pullDir = pullDir,
          pullArm = pullArmPx,
          pullDisarm = pullDisarmPx,
        )
        if (nextArmed != armedSide) {
          armedSide = nextArmed
          if (nextArmed != 0) {
            performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            if (mode == SwipeRowCoreJni.MODE_PULL && !reduceMotion) {
              armedPopScale = 1.18f
            }
            emitSwipe(if (nextArmed > 0) SwipeRowCoreJni.EVENT_ARM_LEFT else SwipeRowCoreJni.EVENT_ARM_RIGHT, nextArmed)
          } else {
            emitSwipe(SwipeRowCoreJni.EVENT_DISARM, 0)
          }
        }
        applyVisuals()
        return true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        val cancelled = event.actionMasked == MotionEvent.ACTION_CANCEL
        if (dragging) {
          finishDrag(cancelled)
        } else if (tapToCloseArmed && !cancelled) {
          tapToCloseArmed = false
          findEngineRoot()?.cancelActiveTouch()
          close(animated = true)
        }
        activePointerId = MotionEvent.INVALID_POINTER_ID
        recycleTracker()
        return true
      }
    }
    return super.onTouchEvent(event)
  }

  private fun beginDrag(curX: Float) {
    stopSpring()
    dragging = true
    tapToCloseArmed = false
    downX = curX
    dragStartOffsetPx = offsetPx
    parent?.requestDisallowInterceptTouchEvent(true)
    findEngineRoot()?.cancelActiveTouch()
    if (mode == SwipeRowCoreJni.MODE_TRAY) {
      closeActiveExcept(this)
    }
    emitSwipe(SwipeRowCoreJni.EVENT_DRAG_START, 0)
  }

  private fun finishDrag(cancelled: Boolean) {
    dragging = false
    var vx = 0f
    tracker?.let { t ->
      t.computeCurrentVelocity(1000, maxVelocityPx)
      vx = t.getXVelocity(activePointerId)
    }
    val nextTargetPx = SwipeRowCoreJni.resolveRelease(
      offset = offsetPx,
      velPxPerSec = vx,
      density = density,
      mode = mode,
      leftWidth = leftWidthPx,
      rightWidth = rightWidthPx,
      armedSide = armedSide,
      pullDir = pullDir,
      cancelled = cancelled,
      outInts = releaseInts,
    )
    val nextLatchedSide = releaseInts[0]
    val actionSide = releaseInts[1]
    val prevLatched = latchedSide
    latchedSide = nextLatchedSide
    armedSide = 0

    if (mode == SwipeRowCoreJni.MODE_TRAY) {
      if (latchedSide != 0) setActive(this) else clearActiveIfSelf()
    }

    if (reduceMotion) {
      offsetPx = nextTargetPx
      velocityPx = 0f
      targetPx = nextTargetPx
      armedPopScale = 1f
      applyVisuals()
    } else {
      animateTo(nextTargetPx, vx)
    }

    if (actionSide != 0) {
      emitSwipe(
        if (actionSide > 0) SwipeRowCoreJni.EVENT_ACTION_LEFT else SwipeRowCoreJni.EVENT_ACTION_RIGHT,
        actionSide,
      )
    } else if (latchedSide != prevLatched) {
      when (latchedSide) {
        1 -> emitSwipe(SwipeRowCoreJni.EVENT_OPEN_LEFT, 1)
        -1 -> emitSwipe(SwipeRowCoreJni.EVENT_OPEN_RIGHT, -1)
        else -> emitSwipe(SwipeRowCoreJni.EVENT_CLOSED, 0)
      }
    }
    emitSwipe(SwipeRowCoreJni.EVENT_DRAG_END, latchedSide)
  }

  private fun animateTo(target: Float, initialVel: Float) {
    targetPx = target
    velocityPx = initialVel
    if (!springRunning) {
      springRunning = true
      lastFrameNanos = 0L
      Choreographer.getInstance().postFrameCallback(frameCallback)
    }
  }

  private fun stopSpring() {
    if (springRunning) {
      springRunning = false
      Choreographer.getInstance().removeFrameCallback(frameCallback)
    }
  }

  private fun recycleTracker() {
    tracker?.recycle()
    tracker = null
  }

  private fun emitSwipe(eventCode: Int, side: Int) {
    val tag = node.tag
    if (tag != 0) native?.dispatchSwipeEvent(tag, eventCode, side)
  }

  private fun clearActiveIfSelf() {
    if (activeOpenRow?.get() === this) activeOpenRow = null
  }

  companion object {
    private var activeOpenRow: WeakReference<EngineSwipeRow>? = null

    fun setActive(row: EngineSwipeRow) {
      val prev = activeOpenRow?.get()
      if (prev != null && prev !== row) prev.close(animated = true)
      activeOpenRow = WeakReference(row)
    }

    fun closeActiveExcept(row: EngineSwipeRow?) {
      val prev = activeOpenRow?.get()
      if (prev != null && prev !== row) {
        activeOpenRow = null
        prev.close(animated = true)
      }
    }
  }
}
